// Definições no site da escola: só a própria palavra-passe.
// Anos letivos, tempos das aulas e formatar dados são do painel da plataforma (painel/rotas/definicoes.js e horario.js).
const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { verificarPalavraPasse, hashPalavraPasse, validarNovaPalavraPasse } = require('../config/auth');

function renderDefinicoes(req, res, extra = {}) {
  res.render('configuracoes', {
    pageTitle: 'Definições',
    activePage: 'configuracoes',
    success: null,
    error: null,
    ...extra
  });
}

router.get('/', (req, res) => {
  renderDefinicoes(req, res, { success: req.query.success || null, error: req.query.error || null });
});

// ALTERAR A PRÓPRIA PALAVRA-PASSE
router.post('/palavra-passe', async (req, res, next) => {
  try {
    if (req.utilizador.plataforma) return res.redirect(`/configuracoes?error=${encodeURIComponent('A conta da plataforma gere-se no painel.')}`);
    const { atual, nova, confirmar } = req.body;
    const [[conta]] = await pool.query('SELECT palavra_passe FROM utilizadores WHERE id = ?', [req.utilizador.id]);

    if (!conta || !verificarPalavraPasse(atual, conta.palavra_passe)) {
      return renderDefinicoes(req, res.status(400), { error: 'A palavra-passe atual está incorreta.' });
    }
    const erro = validarNovaPalavraPasse(nova) || (nova !== confirmar ? 'A confirmação não coincide com a nova palavra-passe.' : null);
    if (erro) return renderDefinicoes(req, res.status(400), { error: erro });

    await pool.query('UPDATE utilizadores SET palavra_passe = ?, mudar_palavra_passe = 0 WHERE id = ?', [hashPalavraPasse(nova), req.utilizador.id]);
    res.redirect(`/configuracoes?success=${encodeURIComponent('Palavra-passe alterada com sucesso.')}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
