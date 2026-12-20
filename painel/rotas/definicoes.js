// Definições de uma escola, só no painel da plataforma: anos letivos e formatar dados.
// (Os tempos das aulas ficam na página Horário; no site, o administrador da escola só muda a sua palavra-passe.)
const express = require('express');
const router = express.Router();
const { pool } = require('../../config/db');
const { validarAno, sugerirProximo, anosDaEscola, anoDaEscola, criarAno } = require('../../config/anosLetivos');
const { PARTES_FORMATAR, contarDados, formatarDados } = require('../../config/formatar');

const naoEncontrada = (res) => res.status(404).render('404', { pageTitle: 'Não encontrada', activePage: 'escolas' });
const base = (escola) => `/escolas/${escola.id}/definicoes`;

async function carregarEscola(req, res, next) {
  try {
    const [[escola]] = await pool.query('SELECT id, nome, sigla, cor, logo, ativo FROM escolas WHERE id = ?', [req.params.id]);
    if (!escola) return naoEncontrada(res);
    req.escola = escola;
    next();
  } catch (err) {
    next(err);
  }
}

async function renderDefinicoes(req, res, extra = {}) {
  const escola = req.escola;
  const anos = await anosDaEscola(escola.id);
  res.render('escolas/definicoes', {
    pageTitle: `Definições · ${escola.nome}`,
    activePage: 'escolas',
    escola,
    anos,
    novoAno: extra.novoAno || sugerirProximo(anos),
    contagem: await contarDados(escola.id),
    partesFormatar: PARTES_FORMATAR,
    success: req.query.success || null,
    error: req.query.error || null,
    ...extra
  });
}

const voltar = (req, res, chave, msg, ancora) =>
  res.redirect(`${base(req.escola)}?${new URLSearchParams({ [chave]: msg })}#${ancora}`);

router.get('/:id/definicoes', carregarEscola, async (req, res, next) => {
  try {
    await renderDefinicoes(req, res);
  } catch (err) {
    next(err);
  }
});

// ANOS LETIVOS
// Criar, opcionalmente copiando as turmas (e o horário) de outro ano, e opcionalmente pô-lo logo em vigor
router.post('/:id/definicoes/anos-letivos', carregarEscola, async (req, res, next) => {
  const novoAno = { nome: String(req.body.nome || '').trim(), inicio: req.body.inicio, fim: req.body.fim };
  try {
    const erro = validarAno(novoAno);
    if (erro) return await renderDefinicoes(req, res.status(400), { error: erro, novoAno });

    const escolaId = req.escola.id;
    const origem = req.body.copiar_de ? await anoDaEscola(escolaId, req.body.copiar_de) : null;
    const comHorario = req.body.copiar_horario === '1';
    const r = await criarAno(escolaId, novoAno, { copiarDe: origem && origem.id, copiarHorario: comHorario });
    if (req.body.em_vigor === '1') await pool.query('UPDATE escolas SET ano_letivo_id = ? WHERE id = ?', [r.id, escolaId]);

    const copiado = origem ? ` Copiado de ${origem.nome}: ${r.turmas} turma(s)${comHorario ? ` e ${r.aulas} aula(s)` : ''}.` : '';
    voltar(req, res, 'success', `Ano letivo ${novoAno.nome} criado${req.body.em_vigor === '1' ? ' e em vigor' : ''}.${copiado}`, 'anos-letivos');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return renderDefinicoes(req, res.status(400), { error: `O ano letivo ${novoAno.nome} já existe.`, novoAno });
    next(err);
  }
});

// Pôr em vigor: passa a ser o ano da app móvel, das aulas a decorrer e o que o site mostra por omissão
router.post('/:id/definicoes/anos-letivos/:ano/vigor', carregarEscola, async (req, res, next) => {
  try {
    const ano = await anoDaEscola(req.escola.id, req.params.ano);
    if (!ano) return voltar(req, res, 'error', 'Ano letivo não encontrado.', 'anos-letivos');
    await pool.query('UPDATE escolas SET ano_letivo_id = ? WHERE id = ?', [ano.id, req.escola.id]);
    voltar(req, res, 'success', `${ano.nome} é agora o ano letivo em vigor.`, 'anos-letivos');
  } catch (err) {
    next(err);
  }
});

// Alterar as datas
router.put('/:id/definicoes/anos-letivos/:ano', carregarEscola, async (req, res, next) => {
  try {
    const ano = await anoDaEscola(req.escola.id, req.params.ano);
    if (!ano) return voltar(req, res, 'error', 'Ano letivo não encontrado.', 'anos-letivos');
    const erro = validarAno({ nome: ano.nome, inicio: req.body.inicio, fim: req.body.fim });
    if (erro) return voltar(req, res, 'error', erro, 'anos-letivos');
    await pool.query('UPDATE anos_letivos SET inicio = ?, fim = ? WHERE id = ?', [req.body.inicio, req.body.fim, ano.id]);
    voltar(req, res, 'success', `Datas de ${ano.nome} atualizadas.`, 'anos-letivos');
  } catch (err) {
    next(err);
  }
});

// Eliminar: só um ano sem turmas e que não esteja em vigor
router.delete('/:id/definicoes/anos-letivos/:ano', carregarEscola, async (req, res, next) => {
  try {
    const anos = await anosDaEscola(req.escola.id);
    const ano = anos.find((a) => String(a.id) === String(req.params.ano));
    if (!ano) return voltar(req, res, 'error', 'Ano letivo não encontrado.', 'anos-letivos');
    if (ano.em_vigor) return voltar(req, res, 'error', 'Não pode eliminar o ano letivo em vigor.', 'anos-letivos');
    if (ano.turmas > 0) return voltar(req, res, 'error', `${ano.nome} tem turmas: só se pode eliminar um ano sem turmas.`, 'anos-letivos');
    await pool.query('DELETE FROM anos_letivos WHERE id = ? AND escola_id = ?', [ano.id, req.escola.id]);
    voltar(req, res, 'success', `Ano letivo ${ano.nome} eliminado.`, 'anos-letivos');
  } catch (err) {
    next(err);
  }
});

// FORMATAR DADOS (testes e validação)
router.post('/:id/definicoes/formatar', carregarEscola, async (req, res, next) => {
  try {
    const r = await formatarDados(req.escola.id, { partes: req.body.partes, confirmacao: req.body.confirmacao });
    if (r.erro) return await renderDefinicoes(req, res.status(400), { error: r.erro });
    console.log(`[formatar] escola ${req.escola.id} por ${req.admin.email} (plataforma): ${r.resumo}`);
    voltar(req, res, 'success', r.mensagem, 'formatar');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
