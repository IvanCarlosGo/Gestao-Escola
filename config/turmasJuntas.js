// Turmas juntas: uma aula dada a várias turmas ao mesmo tempo (ex.: o 11º CR e o 11º EE juntos em Ed. Física).
// É UMA aula (uma linha em horarios, conta uma vez para o professor e para as faltas):
// a turma principal fica em horarios.turma_id e as outras em horario_turmas_juntas.
const { pool } = require('./db');

// Expressão SQL com o nome de todas as turmas da aula ("11º CR + 11º EE"); precisa do JOIN turmas t
const sqlNomeTurmas = (h = 'h', t = 't') => `CONCAT_WS(' + ', ${t}.nome, (
  SELECT GROUP_CONCAT(tj.nome ORDER BY tj.nome SEPARATOR ' + ')
  FROM horario_turmas_juntas hj JOIN turmas tj ON tj.id = hj.turma_id WHERE hj.horario_id = ${h}.id))`;

// Condição SQL "a aula é desta turma" (principal ou junta); usa o id da turma duas vezes
const sqlDaTurma = (h = 'h') => `(${h}.turma_id = ? OR ${h}.id IN (SELECT horario_id FROM horario_turmas_juntas WHERE turma_id = ?))`;

// { horarioId: [turmaId, …] } com as turmas juntas (sem a principal) das aulas dadas
async function juntasDe(horarioIds, db = pool) {
  const mapa = new Map();
  if (!horarioIds.length) return mapa;
  const [linhas] = await db.query(
    'SELECT hj.horario_id, hj.turma_id, t.nome FROM horario_turmas_juntas hj JOIN turmas t ON t.id = hj.turma_id WHERE hj.horario_id IN (?) ORDER BY t.nome',
    [horarioIds]
  );
  linhas.forEach((l) => mapa.set(l.horario_id, [...(mapa.get(l.horario_id) || []), { id: l.turma_id, nome: l.nome }]));
  return mapa;
}

// Troca as turmas juntas de uma aula (sem repetir a principal)
async function guardarJuntas(db, horarioId, turmaPrincipal, turmaIds) {
  const ids = [...new Set((turmaIds || []).map(Number).filter((id) => id && id !== Number(turmaPrincipal)))];
  await db.query('DELETE FROM horario_turmas_juntas WHERE horario_id = ?', [horarioId]);
  if (ids.length) await db.query('INSERT INTO horario_turmas_juntas (horario_id, turma_id) VALUES ?', [ids.map((id) => [horarioId, id])]);
}

module.exports = { sqlNomeTurmas, sqlDaTurma, juntasDe, guardarJuntas };
