const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { DIAS_SEMANA, labelDia, montarGrelha, temposDaEscola } = require('../config/horarioSlots');
const { partesTurma } = require('../config/ui');
const { sqlNomeTurmas, sqlDaTurma, juntasDe, guardarJuntas } = require('../config/turmasJuntas');
const { normalizarSala } = require('../config/salas');

const hhmm = (hora) => String(hora || '').slice(0, 5);

// Volta à grelha de onde veio o pedido: a da turma (/horarios) ou a do perfil do professor (campo "redirect")
function redirectGrelha(req, res, turmaId, chave, mensagem) {
  const destino = req.body && typeof req.body.redirect === 'string' && /^\/(?!\/)/.test(req.body.redirect)
    ? req.body.redirect
    : null;
  const [caminho, qs] = (destino || '/horarios').split('?');
  const query = new URLSearchParams(qs || '');
  if (!destino && turmaId) query.set('turma_id', turmaId);
  query.set(chave, mensagem);
  res.redirect(`${caminho}?${query.toString()}`);
}

// Turmas de uma aula vindas do formulário: a principal (turma_id) e as juntas ("turmas_juntas", várias)
function turmasDoPedido(body) {
  const juntas = [].concat(body.turmas_juntas || []).map(Number).filter(Boolean);
  return [...new Set([Number(body.turma_id), ...juntas].filter(Boolean))];
}

// Devolve uma mensagem de erro se a aula colidir com outra da turma (de qualquer das turmas juntas), do professor ou da sala
// Mesma turma e mesma disciplina com outro professor é co-docência (aula partilhada): permitido
async function verificarConflitos(escolaId, { id, professor_id, disciplina_id, dia_semana, hora_inicio, hora_fim, sala }, turmaIds) {
  const [sobrepostas] = await pool.query(
    `SELECT h.*, p.nome AS professor_nome, d.nome AS disciplina_nome, ${sqlNomeTurmas()} AS turma_nome
     FROM horarios h
     JOIN professores p ON p.id = h.professor_id
     JOIN disciplinas d ON d.id = h.disciplina_id
     JOIN turmas t ON t.id = h.turma_id
     WHERE h.escola_id = ? AND h.dia_semana = ? AND h.hora_inicio < ? AND h.hora_fim > ? AND h.id <> ?
       AND t.ano_letivo_id = (SELECT ano_letivo_id FROM turmas WHERE id = ?)`,
    [escolaId, dia_semana, hora_fim, hora_inicio, id || 0, turmaIds[0]]
  );
  const juntas = await juntasDe(sobrepostas.map((h) => h.id));
  const ids = turmaIds.map(String);

  const intervalo = (h) => `${hhmm(h.hora_inicio)}–${hhmm(h.hora_fim)}`;
  // Partilham alunos: alguma turma em comum (a principal ou uma junta)
  const cruza = (h) => [h.turma_id, ...(juntas.get(h.id) || []).map((t) => t.id)].some((t) => ids.includes(String(t)));
  const mesmaAula = (h) => cruza(h) && String(h.disciplina_id) === String(disciplina_id);
  const daTurma = sobrepostas.find((h) => cruza(h) && !mesmaAula(h));
  if (daTurma) {
    return `O ${daTurma.turma_nome} já tem ${daTurma.disciplina_nome} (${daTurma.professor_nome}) das ${intervalo(daTurma)}.`;
  }

  const doProfessor = sobrepostas.find((h) => String(h.professor_id) === String(professor_id));
  if (doProfessor) {
    return `${doProfessor.professor_nome} já tem aula no ${doProfessor.turma_nome} das ${intervalo(doProfessor)}. Se é a mesma aula dada a várias turmas, junte as turmas nessa aula ("Juntar com outras turmas").`;
  }

  const salaNorm = normalizarSala(sala).toLowerCase();
  if (salaNorm) {
    const daSala = sobrepostas.find((h) => normalizarSala(h.sala).toLowerCase() === salaNorm && !mesmaAula(h));
    if (daSala) {
      return `A ${daSala.sala} já está ocupada pelo ${daSala.turma_nome} das ${intervalo(daSala)}.`;
    }
  }

  return null;
}

// Professor, disciplina e turma têm de pertencer à escola de quem guarda a aula
async function daEscola(escolaId, { professor_id, disciplina_id }, turmaIds) {
  const [[r]] = await pool.query(
    `SELECT
      (SELECT COUNT(*) FROM professores WHERE id = ? AND escola_id = ?) AS p,
      (SELECT COUNT(*) FROM disciplinas WHERE id = ? AND escola_id = ?) AS d,
      (SELECT COUNT(*) FROM turmas WHERE id IN (?) AND escola_id = ?) AS t,
      (SELECT COUNT(DISTINCT ano_letivo_id) FROM turmas WHERE id IN (?)) AS anos`,
    [professor_id, escolaId, disciplina_id, escolaId, turmaIds, escolaId, turmaIds]
  );
  return r.p > 0 && r.d > 0 && r.t === turmaIds.length && r.anos === 1;
}

// Liga o professor à disciplina e às turmas da aula (para o preenchimento automático da grelha)
async function ligarProfessor(professorId, disciplinaId, turmaIds) {
  await pool.query('INSERT IGNORE INTO professor_disciplinas (professor_id, disciplina_id) VALUES (?, ?)', [professorId, disciplinaId]);
  await pool.query('INSERT IGNORE INTO professor_turmas (professor_id, turma_id) VALUES ?', [turmaIds.map((t) => [professorId, t])]);
}

function validarAula(body) {
  const { professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim } = body;
  if (!professor_id || !disciplina_id || !turma_id || !dia_semana || !hora_inicio || !hora_fim) {
    return 'Preencha a disciplina, o professor e o horário da aula.';
  }
  if (!DIAS_SEMANA.some((d) => d.key === dia_semana)) return 'Dia da semana inválido.';
  if (hhmm(hora_fim) <= hhmm(hora_inicio)) return 'A hora de fim tem de ser depois da hora de início.';
  return null;
}

// GRELHA SEMANAL DA TURMA
router.get('/', async (req, res, next) => {
  try {
    const [turmas] = await pool.query(
      `SELECT t.id, t.nome, t.ano_letivo,
        (SELECT COUNT(*) FROM horarios h WHERE h.turma_id = t.id
          OR h.id IN (SELECT horario_id FROM horario_turmas_juntas WHERE turma_id = t.id)) AS total_aulas
       FROM turmas t WHERE t.escola_id = ? AND t.ano_letivo_id = ? ORDER BY t.nome ASC`,
      [req.escolaId, req.anoLetivoId]
    );

    // Seletor em dois passos: Ano -> Turma (turmas com nome fora do formato ficam em "Outras")
    turmas.forEach((t) => {
      const { ano, letra } = partesTurma(t.nome);
      t.ano = ano || 'outras';
      t.letra = letra || t.nome;
    });
    turmas.sort((a, b) => (Number(a.ano) || 99) - (Number(b.ano) || 99) || a.letra.localeCompare(b.letra));
    const anos = [...new Set(turmas.map((t) => t.ano))];

    const turma = turmas.find((t) => String(t.id) === String(req.query.turma_id)) || turmas[0] || null;

    let aulas = [];
    let professoresTurma = [];
    if (turma) {
      [aulas] = await pool.query(
        `SELECT h.*, p.nome AS professor_nome, d.nome AS disciplina_nome, t.nome AS turma_principal
         FROM horarios h
         JOIN professores p ON p.id = h.professor_id
         JOIN disciplinas d ON d.id = h.disciplina_id
         JOIN turmas t ON t.id = h.turma_id
         WHERE ${sqlDaTurma()}
         ORDER BY h.hora_inicio ASC`,
        [turma.id, turma.id]
      );
      // Aulas juntas: as outras turmas que têm a mesma aula (ex.: na grelha do 11º CR, "com 11º EE")
      const juntas = await juntasDe(aulas.map((a) => a.id));
      aulas.forEach((a) => {
        const todas = [{ id: a.turma_id, nome: a.turma_principal }, ...(juntas.get(a.id) || [])];
        a.turmas = todas;
        a.turma_nome = todas.map((t) => t.nome).join(' + ');
        a.juntasCom = todas.filter((t) => t.id !== turma.id);
      });

      [professoresTurma] = await pool.query(
        `SELECT p.id, p.nome, p.foto,
          (SELECT GROUP_CONCAT(d.nome ORDER BY d.nome SEPARATOR ', ')
             FROM professor_disciplinas pd JOIN disciplinas d ON d.id = pd.disciplina_id
             WHERE pd.professor_id = p.id) AS disciplinas,
          (SELECT COUNT(*) FROM horarios h WHERE h.professor_id = p.id AND ${sqlDaTurma()}) AS aulas_turma
         FROM professores p
         WHERE p.ativo = 1 AND p.escola_id = ? AND (
           EXISTS (SELECT 1 FROM professor_turmas pt WHERE pt.professor_id = p.id AND pt.turma_id = ?)
           OR EXISTS (SELECT 1 FROM horarios h WHERE h.professor_id = p.id AND ${sqlDaTurma()}))
         ORDER BY p.nome ASC`,
        [turma.id, turma.id, req.escolaId, turma.id, turma.id, turma.id]
      );
    }

    const tempos = await temposDaEscola(req.escolaId);
    const { grelha, blocosOcupados, totalBlocos } = montarGrelha(aulas, tempos);

    // Disciplinas e professores para o modal: quem dá cada disciplina, e quem está ligado à turma
    const [disciplinas] = await pool.query('SELECT id, nome FROM disciplinas WHERE escola_id = ? ORDER BY nome ASC', [req.escolaId]);
    const [professores] = await pool.query('SELECT id, nome FROM professores WHERE escola_id = ? AND ativo = 1 ORDER BY nome ASC', [req.escolaId]);
    const [ligacoes] = await pool.query(
      `SELECT pd.disciplina_id, pd.professor_id
       FROM professor_disciplinas pd JOIN professores p ON p.id = pd.professor_id AND p.ativo = 1
       WHERE p.escola_id = ?`,
      [req.escolaId]
    );
    const idsTurma = professoresTurma.map((p) => p.id);

    const opcoes = {
      disciplinas: disciplinas.map((d) => {
        const profs = ligacoes.filter((l) => l.disciplina_id === d.id).map((l) => l.professor_id);
        return {
          id: d.id,
          nome: d.nome,
          professores: profs,
          principal: profs.some((id) => idsTurma.includes(id))
        };
      }),
      professores,
      professoresTurma: idsTurma,
      turmas: turmas.map((t) => ({ id: t.id, nome: t.nome }))
    };

    res.render('horarios/list', {
      pageTitle: 'Horários',
      activePage: 'horarios',
      turmas,
      anos,
      turma,
      grelha,
      slots: tempos,
      diasSemana: DIAS_SEMANA,
      professoresTurma,
      resumo: { totalAulas: aulas.length, blocosOcupados, totalBlocos },
      opcoes,
      success: req.query.success,
      error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

// CRIAR AULA
router.post('/', async (req, res, next) => {
  try {
    const { professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim, sala } = req.body;

    const invalido = validarAula(req.body);
    if (invalido) return redirectGrelha(req, res, turma_id, 'error', invalido);


    const turmaIds = turmasDoPedido(req.body);
    if (!(await daEscola(req.escolaId, req.body, turmaIds))) {
      return redirectGrelha(req, res, turma_id, 'error', 'Professor, disciplina ou turma inválidos.');
    }

    const conflito = await verificarConflitos(req.escolaId, req.body, turmaIds);
    if (conflito) return redirectGrelha(req, res, turma_id, 'error', `Não foi possível guardar: ${conflito}`);

    const [r] = await pool.query(
      `INSERT INTO horarios (escola_id, professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim, sala)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.escolaId, professor_id, disciplina_id, turmaIds[0], dia_semana, hora_inicio, hora_fim, sala ? normalizarSala(sala) || null : null]
    );
    await guardarJuntas(pool, r.insertId, turmaIds[0], turmaIds);
    await ligarProfessor(professor_id, disciplina_id, turmaIds);

    redirectGrelha(req, res, turma_id, 'success', `Aula adicionada: ${labelDia(dia_semana)}, ${hhmm(hora_inicio)}–${hhmm(hora_fim)}.`);
  } catch (err) {
    next(err);
  }
});

// ATUALIZAR AULA
router.put('/:id', async (req, res, next) => {
  try {
    const { professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim, sala } = req.body;

    const invalido = validarAula(req.body);
    if (invalido) return redirectGrelha(req, res, turma_id, 'error', invalido);


    const [[atual]] = await pool.query('SELECT turma_id FROM horarios WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]);
    if (!atual) return redirectGrelha(req, res, turma_id, 'error', 'Aula não encontrada.');

    const turmaIds = turmasDoPedido(req.body);
    if (!(await daEscola(req.escolaId, req.body, turmaIds))) {
      return redirectGrelha(req, res, turma_id, 'error', 'Professor, disciplina ou turma inválidos.');
    }

    const conflito = await verificarConflitos(req.escolaId, { ...req.body, id: req.params.id }, turmaIds);
    if (conflito) return redirectGrelha(req, res, turma_id, 'error', `Não foi possível guardar: ${conflito}`);

    // A turma principal mantém-se se continuar na aula (pode estar a ser editada na grelha de uma turma junta)
    const principal = turmaIds.includes(atual.turma_id) ? atual.turma_id : turmaIds[0];
    await pool.query(
      `UPDATE horarios SET professor_id = ?, disciplina_id = ?, turma_id = ?, dia_semana = ?,
        hora_inicio = ?, hora_fim = ?, sala = ? WHERE id = ? AND escola_id = ?`,
      [professor_id, disciplina_id, principal, dia_semana, hora_inicio, hora_fim, sala ? normalizarSala(sala) || null : null, req.params.id, req.escolaId]
    );
    await guardarJuntas(pool, req.params.id, principal, turmaIds);
    await ligarProfessor(professor_id, disciplina_id, turmaIds);

    redirectGrelha(req, res, turma_id, 'success', 'Aula atualizada.');
  } catch (err) {
    next(err);
  }
});

// ELIMINAR AULA
router.delete('/:id', async (req, res, next) => {
  try {
    const [[aula]] = await pool.query('SELECT turma_id FROM horarios WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]);
    await pool.query('DELETE FROM horarios WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]);
    redirectGrelha(req, res, aula && aula.turma_id, 'success', 'Aula eliminada.');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
