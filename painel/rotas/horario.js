// Horário de uma escola, no painel da plataforma: os tempos das aulas (só se alteram aqui)
// e a importação de horários (Excel/PDF, com pré-visualização), para um ano letivo à escolha.
// Reaproveita a lógica do site: config/horarioSlots.js e routes/importar.js.
const express = require('express');
const router = express.Router();
const { pool } = require('../../config/db');
const {
  MODELOS_HORARIO, MODELO_PADRAO, INICIO_TARDE, modeloDosTempos, temposDaEscola, guardarTemposDoFormulario
} = require('../../config/horarioSlots');
const { anoEmVigor, anoDaEscola, anosDaEscola } = require('../../config/anosLetivos');
const { gerarModelo } = require('../../config/importacao/modelos');
const { receberFicheiro, construirPrevia, confirmarImportacao } = require('../../routes/importar');

const naoEncontrada = (res) => res.status(404).render('404', { pageTitle: 'Não encontrada', activePage: 'escolas' });
const base = (escola) => `/escolas/${escola.id}/horario`;

// Carrega a escola (req.escolaId) e o ano letivo pedido (?ano= ou campo ano_letivo_id; por omissão o em vigor)
async function carregarEscola(req, res, next) {
  try {
    const [[escola]] = await pool.query('SELECT id, nome, sigla, cor, logo, ativo FROM escolas WHERE id = ?', [req.params.id]);
    if (!escola) return naoEncontrada(res);
    req.escola = escola;
    req.escolaId = escola.id;
    const pedido = (req.body && req.body.ano_letivo_id) || req.query.ano;
    const emVigor = await anoEmVigor(escola.id);
    const ano = (pedido && await anoDaEscola(escola.id, pedido)) || emVigor;
    req.anoLetivo = { ...ano, em_vigor: ano.id === emVigor.id };
    req.anoLetivoId = ano.id;
    next();
  } catch (err) {
    next(err);
  }
}

async function renderHorario(req, res, extra = {}) {
  const escola = req.escola;
  const tempos = await temposDaEscola(escola.id);
  const [professores] = await pool.query('SELECT id, nome FROM professores WHERE escola_id = ? AND ativo = 1 ORDER BY nome', [escola.id]);
  res.render('escolas/horario', {
    pageTitle: `Horário · ${escola.nome}`,
    activePage: 'escolas',
    escola,
    anos: await anosDaEscola(escola.id),
    anoLetivo: req.anoLetivo,
    professores,
    // Tempos das aulas (partial views/partials/tempos-escola.ejs)
    tempos,
    modeloAtual: extra.temposEnviados ? null : modeloDosTempos(tempos),
    modelosHorario: MODELOS_HORARIO,
    modeloPadrao: MODELO_PADRAO,
    inicioTarde: INICIO_TARDE,
    success: req.query.success || null,
    aviso: req.query.aviso || null,
    error: req.query.error || null,
    ...extra
  });
}

router.get('/:id/horario', carregarEscola, async (req, res, next) => {
  try {
    await renderHorario(req, res);
  } catch (err) {
    next(err);
  }
});

// TEMPOS DAS AULAS
router.post('/:id/horario/tempos', carregarEscola, async (req, res, next) => {
  try {
    const r = await guardarTemposDoFormulario(req.escolaId, req.body);
    if (r.erro) return await renderHorario(req, res.status(400), { error: r.erro, temposEnviados: r.linhas });
    const query = new URLSearchParams({ ano: req.anoLetivoId, success: r.success });
    if (r.aviso) query.set('aviso', r.aviso);
    res.redirect(`${base(req.escola)}?${query}#horario-escola`);
  } catch (err) {
    next(err);
  }
});

// IMPORTAR HORÁRIOS: modelo, pré-visualização e confirmação (só horários)
router.get('/:id/horario/importar/modelo/horarios', carregarEscola, async (req, res, next) => {
  try {
    const wb = await gerarModelo(req.escolaId, 'horarios', req.escola.cor, req.anoLetivoId);
    const sigla = String(req.escola.sigla || 'escola').replace(/[^\w-]+/g, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="modelo_horarios_${sigla}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
});

// O ficheiro chega em multipart: carregarEscola corre depois do multer, para ler o ano_letivo_id do formulário
router.post('/:id/horario/importar/:tipo(horarios)/previa', receberFicheiro, carregarEscola, async (req, res, next) => {
  try {
    const previa = await construirPrevia('horarios', req);
    if (previa.erro) return await renderHorario(req, res.status(400), { error: previa.erro });
    res.render('escolas/horario-previa', {
      pageTitle: `Pré-visualização · Horários de ${req.escola.sigla || req.escola.nome}`,
      activePage: 'escolas',
      escola: req.escola,
      anoLetivo: req.anoLetivo,
      ...previa
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/horario/importar/:tipo(horarios)/confirmar', carregarEscola, async (req, res, next) => {
  try {
    const r = await confirmarImportacao('horarios', req);
    if (r.erro) return await renderHorario(req, res.status(400), { error: r.erro });
    res.redirect(`${base(req.escola)}?${new URLSearchParams({ ano: req.anoLetivoId, success: r.mensagem })}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
