const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const {
  PERFIS_WEB, verificarPalavraPasse, hashPalavraPasse, validarNovaPalavraPasse, criarSessao, terminarSessao,
  bloqueado, registarFalha, limparFalhas, CAMINHO_MUDAR_PALAVRA_PASSE, entrarComCodigo, sairDaPlataforma
} = require('../config/auth');

// Só aceita destinos internos depois do login (evita redirecionar para outro site)
const destinoSeguro = (next) => (typeof next === 'string' && /^\/(?!\/)/.test(next) ? next : '/');

router.get('/login', (req, res) => {
  if (req.utilizador) return res.redirect('/');
  res.render('login', { pageTitle: 'Entrar', email: '', next: destinoSeguro(req.query.next), error: null });
});

router.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const palavraPasse = String(req.body.palavra_passe || '');
    const destino = destinoSeguro(req.body.next);
    const chave = `${req.ip}|${email}`;
    const voltar = (error) => res.status(401).render('login', { pageTitle: 'Entrar', email, next: destino, error });

    const minutos = bloqueado(chave);
    if (minutos) return voltar(`Demasiadas tentativas falhadas. Tente novamente dentro de ${minutos} min.`);

    const [[utilizador]] = await pool.query(
      `SELECT u.id, u.palavra_passe, u.perfil, e.ativo AS escola_ativa
       FROM utilizadores u JOIN escolas e ON e.id = u.escola_id
       WHERE u.email = ? AND u.ativo = 1`, [email]
    );

    if (!utilizador || !verificarPalavraPasse(palavraPasse, utilizador.palavra_passe)) {
      registarFalha(chave);
      return voltar('Email ou palavra-passe incorretos.');
    }
    // Só depois de a palavra-passe estar certa, para não revelar que contas existem
    if (!utilizador.escola_ativa) return voltar('O acesso da sua escola está suspenso. Contacte o administrador da plataforma.');
    if (!PERFIS_WEB.includes(utilizador.perfil)) {
      return voltar('As contas de Contínuo usam apenas a aplicação móvel para registar faltas.');
    }

    limparFalhas(chave);
    criarSessao(res, utilizador.id);
    res.redirect(destino);
  } catch (err) {
    next(err);
  }
});

// MUDAR A PALAVRA-PASSE NO PRIMEIRO ACESSO (conta nova ou palavra-passe redefinida por outra pessoa)
const renderMudar = (res, error) => res.render('mudar-palavra-passe', { pageTitle: 'Escolher palavra-passe', error });

router.get(CAMINHO_MUDAR_PALAVRA_PASSE, (req, res) => {
  if (!req.utilizador) return res.redirect('/login');
  if (!req.utilizador.mudar_palavra_passe) return res.redirect('/');
  renderMudar(res, null);
});

router.post(CAMINHO_MUDAR_PALAVRA_PASSE, async (req, res, next) => {
  try {
    if (!req.utilizador) return res.redirect('/login');
    const nova = String(req.body.nova || '');
    const erro = validarNovaPalavraPasse(nova) || (nova !== req.body.confirmar ? 'A confirmação não coincide com a nova palavra-passe.' : null);
    if (erro) return renderMudar(res.status(400), erro);

    const [[conta]] = await pool.query('SELECT palavra_passe FROM utilizadores WHERE id = ?', [req.utilizador.id]);
    if (conta && verificarPalavraPasse(nova, conta.palavra_passe)) {
      return renderMudar(res.status(400), 'Escolha uma palavra-passe diferente da que lhe foi dada.');
    }
    await pool.query('UPDATE utilizadores SET palavra_passe = ?, mudar_palavra_passe = 0 WHERE id = ?', [hashPalavraPasse(nova), req.utilizador.id]);
    res.redirect(`/?success=${encodeURIComponent('Palavra-passe guardada. Bem-vindo!')}`);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const painel = await sairDaPlataforma(req, res);
    if (painel) return res.redirect(painel);
    terminarSessao(res);
    res.redirect('/login');
  } catch (err) {
    next(err);
  }
});

// ENTRAR A PARTIR DO PAINEL DA PLATAFORMA ("Gerir escola"): código de uso único, válido 2 minutos
router.get('/plataforma/entrar', async (req, res, next) => {
  try {
    if (!(await entrarComCodigo(res, req.query.codigo))) {
      return res.status(403).render('login', {
        pageTitle: 'Entrar', email: '', next: '/',
        error: 'Este acesso da plataforma já foi usado ou expirou. Volte ao painel e carregue outra vez em Gerir escola.'
      });
    }
    res.clearCookie('ano_letivo', { path: '/' }); // o ano consultado era de outra escola
    res.redirect('/');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
