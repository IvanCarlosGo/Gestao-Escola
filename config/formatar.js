// FORMATAR DADOS de uma escola (testes e validação), feito no painel da plataforma.
// Utilizadores, dados da escola, anos letivos e tempos do horário nunca são apagados.
const { pool } = require('./db');
const { apagarFicheiro } = require('./ficheiros');

// O que pode ser apagado e o que cada opção arrasta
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

// Exige a palavra FORMATAR. Tudo numa transação; os ficheiros só são apagados depois do COMMIT.
// Devolve { erro } ou { mensagem, resumo }.
async function formatarDados(escolaId, { partes: pedidas, confirmacao }) {
  const partes = new Set([].concat(pedidas || []).filter((p) => p in PARTES_FORMATAR));
  if (String(confirmacao || '').trim().toUpperCase() !== 'FORMATAR') {
    return { erro: 'Para formatar, escreva FORMATAR na caixa de confirmação.' };
  }
  if (!partes.size) return { erro: 'Escolha pelo menos um tipo de dados a apagar.' };
  // Professores arrastam faltas e horários; turmas/disciplinas arrastam horários (ON DELETE CASCADE)
  if (partes.has('professores')) { partes.add('faltas'); partes.add('horarios'); }
  if (partes.has('turmas')) partes.add('horarios');

  const antes = await contarDados(escolaId);
  const conn = await pool.getConnection();
  let anexos = [];
  let fotos = [];
  try {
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
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  for (const { anexo } of anexos) await apagarFicheiro('anexos', anexo);
  for (const { foto } of fotos) await apagarFicheiro('professores', foto);

  const depois = await contarDados(escolaId);
  const nomes = { professores: 'professores', horarios: 'aulas', faltas: 'faltas', turmas: 'turmas', disciplinas: 'disciplinas' };
  const resumo = Object.keys(nomes)
    .map((k) => [k, antes[k] - depois[k]])
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${nomes[k]}`);
  return {
    resumo: resumo.join(', ') || 'nada',
    mensagem: resumo.length ? `Dados formatados. Apagado: ${resumo.join(', ')}.` : 'Não havia dados para apagar.'
  };
}

module.exports = { PARTES_FORMATAR, contarDados, formatarDados };
