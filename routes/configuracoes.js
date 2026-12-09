const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { verificarPalavraPasse, hashPalavraPasse, validarNovaPalavraPasse } = require('../config/auth');
const {
  MODELOS_HORARIO, MODELO_PADRAO, TEMPOS_PADRAO, INICIO_TARDE, modeloDosTempos, validarTempos, temposDaEscola, aulasForaDosTempos
} = require('../config/horarioSlots');
const { apagarFicheiro } = require('../config/ficheiros');

// FORMATAR DADOS (teste e validação): o que pode ser apagado e o que cada opção arrasta.
// Utilizadores, dados da escola e tempos do horário nunca são apagados.
const PARTES_FORMATAR = {
  faltas: 'Faltas e anexos',
  horarios: 'Horários (aulas)',
  professores: 'Professores e fotografias (apaga também as suas faltas e horários)',
  turmas: 'Turmas e disciplinas (apaga também os horários)'
};

async function contarDados(escolaId) {
  const [[c]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM faltas WHERE escola_id = ?) AS faltas,
            (SELECT COUNT(*) FROM horarios WHERE escola_id = ?) AS horarios,
            (SELECT COUNT(*) FROM professores WHERE escola_id = ?) AS professores,
            (SELECT COUNT(*) FROM turmas WHERE escola_id = ?) AS turmas,
            (SELECT COUNT(*) FROM disciplinas WHERE escola_id = ?) AS disciplinas`,
    Array(5).fill(escolaId)
  );
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Number(v)]));
}

async function renderDefinicoes(req, res, extra = {}) {
  const tempos = await temposDaEscola(req.escolaId);
  const contagem = req.utilizador.perfil === 'admin' ? await contarDados(req.escolaId) : null;
  res.render('configuracoes', {
    pageTitle: 'Definições',
    activePage: 'configuracoes',
    fusoHorario: process.env.TZ || 'UTC',
    tempos,
    // Modelo em uso (praia, geral) ou null quando os tempos foram personalizados
    modeloAtual: extra.temposEnviados ? null : modeloDosTempos(tempos),
    modelosHorario: MODELOS_HORARIO,
    modeloPadrao: MODELO_PADRAO,
    inicioTarde: INICIO_TARDE,
    contagem,
    partesFormatar: PARTES_FORMATAR,
    success: null,
    error: null,
    ...extra
  });
}

router.get('/', async (req, res, next) => {
  try {
    await renderDefinicoes(req, res, { success: req.query.success || null, aviso: req.query.aviso || null });
  } catch (err) {
    next(err);
  }
});

// TEMPOS DO HORÁRIO DA ESCOLA (só Administrador: ver config/auth.js)
// Campos repetidos inicio[], fim[], tipo[] (aula|intervalo); "repor" volta ao horário padrão
router.post('/tempos', async (req, res, next) => {
  try {
    const lista = (v) => (v === undefined ? [] : [].concat(v));
    let tempos = null;
    if (!req.body.repor) {
      const inicios = lista(req.body.inicio);
      const fins = lista(req.body.fim);
      const tipos = lista(req.body.tipo);
      const linhas = inicios
        .map((inicio, i) => ({ inicio, fim: fins[i], intervalo: tipos[i] === 'intervalo' }))
        .filter((t) => String(t.inicio || '').trim() || String(t.fim || '').trim()); // linhas vazias ignoradas
      const validacao = validarTempos(linhas);
      if (validacao.erro) {
        return await renderDefinicoes(req, res.status(400), { error: `Horário não guardado: ${validacao.erro}`, temposEnviados: linhas });
      }
      tempos = validacao.tempos;
    }

    await pool.query('UPDATE escolas SET tempos = ? WHERE id = ?', [tempos ? JSON.stringify(tempos) : null, req.escolaId]);

    // Aulas já registadas que deixam de coincidir com os tempos
    const [aulas] = await pool.query('SELECT hora_inicio, hora_fim FROM horarios WHERE escola_id = ?', [req.escolaId]);
    const fora = aulasForaDosTempos(aulas, tempos || TEMPOS_PADRAO).length;
    const modelo = modeloDosTempos(tempos || TEMPOS_PADRAO);
    const query = new URLSearchParams({
      success: `Horário da escola guardado: ${modelo ? MODELOS_HORARIO[modelo].nome : 'personalizado'}.`
    });
    if (fora) {
      query.set('aviso', `${fora} ${fora === 1 ? 'aula do horário não coincide' : 'aulas do horário não coincidem'} com estes tempos e podem não aparecer na grelha. Ajuste-as em Horários.`);
    }
    res.redirect(`/configuracoes?${query}#horario-escola`);
  } catch (err) {
    next(err);
  }
});

// ALTERAR A PRÓPRIA PALAVRA-PASSE
router.post('/palavra-passe', async (req, res, next) => {
  try {
    const { atual, nova, confirmar } = req.body;
    const [[conta]] = await pool.query('SELECT palavra_passe FROM utilizadores WHERE id = ?', [req.utilizador.id]);

    if (!conta || !verificarPalavraPasse(atual, conta.palavra_passe)) {
      return renderDefinicoes(req, res.status(400), { error: 'A palavra-passe atual está incorreta.' });
    }
    const erro = validarNovaPalavraPasse(nova) || (nova !== confirmar ? 'A confirmação não coincide com a nova palavra-passe.' : null);
    if (erro) return renderDefinicoes(req, res.status(400), { error: erro });

    await pool.query('UPDATE utilizadores SET palavra_passe = ? WHERE id = ?', [hashPalavraPasse(nova), req.utilizador.id]);
    res.redirect(`/configuracoes?success=${encodeURIComponent('Palavra-passe alterada com sucesso.')}`);
  } catch (err) {
    next(err);
  }
});

// FORMATAR DADOS DA ESCOLA (só Administrador: POST fora da lista da secretaria em config/auth.js)
// Exige escrever FORMATAR. Tudo numa transação; os ficheiros só são apagados depois do COMMIT.
router.post('/formatar', async (req, res, next) => {
  const partes = new Set([].concat(req.body.partes || []).filter((p) => p in PARTES_FORMATAR));
  if (String(req.body.confirmacao || '').trim().toUpperCase() !== 'FORMATAR') {
    return renderDefinicoes(req, res.status(400), { error: 'Para formatar, escreva FORMATAR na caixa de confirmação.' });
  }
  if (!partes.size) {
    return renderDefinicoes(req, res.status(400), { error: 'Escolha pelo menos um tipo de dados a apagar.' });
  }
  // Professores arrastam faltas e horários; turmas/disciplinas arrastam horários (ON DELETE CASCADE)
  if (partes.has('professores')) { partes.add('faltas'); partes.add('horarios'); }
  if (partes.has('turmas')) partes.add('horarios');

  const escolaId = req.escolaId;
  const conn = await pool.getConnection();
  let anexos = [];
  let fotos = [];
  try {
    const antes = await contarDados(escolaId);
    await conn.beginTransaction();
    if (partes.has('faltas')) {
      [anexos] = await conn.query('SELECT DISTINCT anexo FROM faltas WHERE escola_id = ? AND anexo IS NOT NULL', [escolaId]);
      await conn.query('DELETE FROM faltas WHERE escola_id = ?', [escolaId]);
    }
    if (partes.has('horarios')) await conn.query('DELETE FROM horarios WHERE escola_id = ?', [escolaId]);
    if (partes.has('professores')) {
      [fotos] = await conn.query('SELECT foto FROM professores WHERE escola_id = ? AND foto IS NOT NULL', [escolaId]);
      await conn.query('DELETE FROM professores WHERE escola_id = ?', [escolaId]);
    }
    if (partes.has('turmas')) {
      await conn.query('DELETE FROM turmas WHERE escola_id = ?', [escolaId]);
      await conn.query('DELETE FROM disciplinas WHERE escola_id = ?', [escolaId]);
    }
    await conn.commit();

    for (const { anexo } of anexos) await apagarFicheiro('anexos', anexo);
    for (const { foto } of fotos) await apagarFicheiro('professores', foto);

    const depois = await contarDados(escolaId);
    const nomes = { professores: 'professores', horarios: 'aulas', faltas: 'faltas', turmas: 'turmas', disciplinas: 'disciplinas' };
    const resumo = Object.keys(nomes)
      .map((k) => [k, antes[k] - depois[k]])
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${nomes[k]}`);
    const msg = resumo.length ? `Dados formatados. Apagado: ${resumo.join(', ')}.` : 'Não havia dados para apagar.';
    console.log(`[formatar] escola ${escolaId} por utilizador ${req.utilizador.id}: ${resumo.join(', ') || 'nada'}`);
    res.redirect(`/configuracoes?${new URLSearchParams({ success: msg })}#formatar`);
  } catch (err) {
    await conn.rollback().catch(() => {});
    next(err);
  } finally {
    conn.release();
  }
});

module.exports = router;
