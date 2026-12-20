// Anos letivos de cada escola. Cada ano tem as suas turmas (turmas.ano_letivo_id) e, através delas, o seu
// horário: uma aula pertence ao ano da sua turma principal. Professores, disciplinas e faltas são da escola.
// O ano "em vigor" (escolas.ano_letivo_id) é o que a app móvel e as aulas a decorrer usam; no site, cada
// pessoa pode consultar outro ano (cookie, ver middleware em baixo).
const { pool } = require('./db');
const { anoLetivoAtual } = require('./ui');

const NOME_VALIDO = /^(\d{4})\/(\d{4})$/;
const COOKIE_ANO = 'ano_letivo';
const DATA = /^\d{4}-\d{2}-\d{2}$/;

const dataIso = (d) => (d instanceof Date ? d.toLocaleDateString('sv-SE') : String(d || '').slice(0, 10));

// Datas por omissão de um ano "2026/2027": 1 de setembro a 31 de julho
function datasPorOmissao(nome) {
  const [, a, b] = NOME_VALIDO.exec(nome) || [];
  return a ? { inicio: `${a}-09-01`, fim: `${b}-07-31` } : { inicio: null, fim: null };
}

function validarAno({ nome, inicio, fim }) {
  const m = NOME_VALIDO.exec(String(nome || '').trim());
  if (!m) return 'Indique o ano letivo no formato 2026/2027.';
  if (Number(m[2]) !== Number(m[1]) + 1) return 'O ano letivo tem de ser de dois anos seguidos (ex: 2026/2027).';
  if (!DATA.test(inicio || '') || !DATA.test(fim || '')) return 'Indique as datas de início e de fim.';
  if (fim <= inicio) return 'A data de fim tem de ser depois da de início.';
  return null;
}

// Ano seguinte ao mais recente (ou o ano em curso, se ainda não houver nenhum)
function sugerirProximo(anos) {
  const nomes = anos.map((a) => a.nome).filter((n) => NOME_VALIDO.test(n)).sort();
  const ultimo = nomes[nomes.length - 1];
  const nome = ultimo ? `${Number(ultimo.slice(5))}/${Number(ultimo.slice(5)) + 1}` : anoLetivoAtual();
  return { nome, ...datasPorOmissao(nome) };
}

const normalizar = (a) => (a ? { ...a, inicio: dataIso(a.inicio), fim: dataIso(a.fim) } : null);

// Cria (se faltar) um ano com este nome e devolve o id
async function garantirAno(conn, escolaId, nome) {
  const [[existe]] = await conn.query('SELECT id FROM anos_letivos WHERE escola_id = ? AND nome = ?', [escolaId, nome]);
  if (existe) return existe.id;
  const { inicio, fim } = datasPorOmissao(nome);
  const [r] = await conn.query('INSERT INTO anos_letivos (escola_id, nome, inicio, fim) VALUES (?, ?, ?, ?)', [escolaId, nome, inicio, fim]);
  return r.insertId;
}

// Ano em vigor da escola. Uma escola sem nenhum (acabada de criar) fica com o ano em curso.
async function anoEmVigor(escolaId) {
  const [[ano]] = await pool.query(
    'SELECT a.* FROM escolas e JOIN anos_letivos a ON a.id = e.ano_letivo_id WHERE e.id = ?', [escolaId]
  );
  if (ano) return normalizar(ano);
  const [[recente]] = await pool.query('SELECT id FROM anos_letivos WHERE escola_id = ? ORDER BY nome DESC LIMIT 1', [escolaId]);
  const id = recente ? recente.id : await garantirAno(pool, escolaId, anoLetivoAtual());
  await pool.query('UPDATE escolas SET ano_letivo_id = ? WHERE id = ?', [id, escolaId]);
  const [[novo]] = await pool.query('SELECT * FROM anos_letivos WHERE id = ?', [id]);
  return normalizar(novo);
}

async function anoDaEscola(escolaId, id) {
  const [[ano]] = await pool.query('SELECT * FROM anos_letivos WHERE id = ? AND escola_id = ?', [id || 0, escolaId]);
  return normalizar(ano);
}

// Ano a que pertence uma data (ex: o dia de uma falta); sem nenhum, o ano em vigor
async function anoDaData(escolaId, data) {
  const [[ano]] = await pool.query(
    'SELECT * FROM anos_letivos WHERE escola_id = ? AND ? BETWEEN inicio AND fim ORDER BY nome DESC LIMIT 1', [escolaId, data]
  );
  return ano ? normalizar(ano) : anoEmVigor(escolaId);
}

// Todos os anos, do mais recente para o mais antigo, com o número de turmas e de aulas
async function anosDaEscola(escolaId) {
  const [anos] = await pool.query(
    `SELECT a.*, (e.ano_letivo_id = a.id) AS em_vigor,
       (SELECT COUNT(*) FROM turmas t WHERE t.ano_letivo_id = a.id) AS turmas,
       (SELECT COUNT(*) FROM horarios h JOIN turmas t ON t.id = h.turma_id WHERE t.ano_letivo_id = a.id) AS aulas
     FROM anos_letivos a JOIN escolas e ON e.id = a.escola_id
     WHERE a.escola_id = ? ORDER BY a.nome DESC`, [escolaId]
  );
  return anos.map((a) => ({ ...normalizar(a), em_vigor: Boolean(a.em_vigor), turmas: Number(a.turmas), aulas: Number(a.aulas) }));
}

// Cria um ano letivo; opcionalmente copia as turmas (e o horário) de outro ano da escola
async function criarAno(escolaId, { nome, inicio, fim }, { copiarDe = null, copiarHorario = false } = {}) {
  const conn = await pool.getConnection();
  const contagem = { turmas: 0, aulas: 0 };
  try {
    await conn.beginTransaction();
    const [r] = await conn.query('INSERT INTO anos_letivos (escola_id, nome, inicio, fim) VALUES (?, ?, ?, ?)', [escolaId, nome, inicio, fim]);
    const anoId = r.insertId;

    if (copiarDe) {
      const [turmas] = await conn.query('SELECT id, nome FROM turmas WHERE escola_id = ? AND ano_letivo_id = ?', [escolaId, copiarDe]);
      const novaDe = new Map();
      for (const t of turmas) {
        const [nova] = await conn.query('INSERT INTO turmas (escola_id, nome, ano_letivo, ano_letivo_id) VALUES (?, ?, ?, ?)', [escolaId, t.nome, nome, anoId]);
        novaDe.set(t.id, nova.insertId);
        contagem.turmas++;
      }

      if (copiarHorario && turmas.length) {
        const ids = [...novaDe.keys()];
        const [aulas] = await conn.query('SELECT * FROM horarios WHERE escola_id = ? AND turma_id IN (?)', [escolaId, ids]);
        const [juntas] = aulas.length
          ? await conn.query('SELECT horario_id, turma_id FROM horario_turmas_juntas WHERE horario_id IN (?)', [aulas.map((a) => a.id)])
          : [[]];
        for (const a of aulas) {
          const [nova] = await conn.query(
            `INSERT INTO horarios (escola_id, professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim, sala)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [escolaId, a.professor_id, a.disciplina_id, novaDe.get(a.turma_id), a.dia_semana, a.hora_inicio, a.hora_fim, a.sala]
          );
          const outras = juntas.filter((j) => j.horario_id === a.id && novaDe.has(j.turma_id)).map((j) => [nova.insertId, novaDe.get(j.turma_id)]);
          if (outras.length) await conn.query('INSERT IGNORE INTO horario_turmas_juntas (horario_id, turma_id) VALUES ?', [outras]);
          contagem.aulas++;
        }
      }

      if (turmas.length) {
        // Os professores ficam ligados às turmas novas, como estavam às antigas
        await conn.query(
          `INSERT IGNORE INTO professor_turmas (professor_id, turma_id)
           SELECT DISTINCT pt.professor_id, t2.id FROM professor_turmas pt
           JOIN turmas t1 ON t1.id = pt.turma_id AND t1.ano_letivo_id = ?
           JOIN turmas t2 ON t2.escola_id = t1.escola_id AND t2.nome = t1.nome AND t2.ano_letivo_id = ?`,
          [copiarDe, anoId]
        );
      }
    }
    await conn.commit();
    return { id: anoId, ...contagem };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// Middleware do site: req.anoLetivo é o ano que a pessoa está a ver (o em vigor, se não escolheu outro)
async function carregarAnoLetivo(req, res, next) {
  try {
    if (!req.escolaId) return next();
    const emVigor = await anoEmVigor(req.escolaId);
    const escolhido = Number(lerCookie(req, COOKIE_ANO)) || null;
    const ano = (escolhido && escolhido !== emVigor.id && await anoDaEscola(req.escolaId, escolhido)) || emVigor;
    req.anoLetivo = { ...ano, em_vigor: ano.id === emVigor.id };
    req.anoLetivoId = ano.id;
    res.locals.anoLetivo = req.anoLetivo;
    res.locals.anoEmVigor = emVigor;
    const [anos] = await pool.query('SELECT id, nome FROM anos_letivos WHERE escola_id = ? ORDER BY nome DESC', [req.escolaId]);
    res.locals.anosLetivos = anos;
    next();
  } catch (err) {
    next(err);
  }
}

function lerCookie(req, nome) {
  const par = String(req.headers.cookie || '').split(';').map((p) => p.trim()).find((p) => p.startsWith(`${nome}=`));
  return par ? decodeURIComponent(par.slice(nome.length + 1)) : null;
}

// Escolher o ano a consultar no site (o em vigor apaga a escolha)
function verAno(res, id, emVigorId) {
  if (!id || id === emVigorId) return res.clearCookie(COOKIE_ANO, { path: '/' });
  res.cookie(COOKIE_ANO, String(id), { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 180 * 24 * 60 * 60 * 1000 });
}

module.exports = {
  NOME_VALIDO, datasPorOmissao, validarAno, sugerirProximo, garantirAno,
  anoEmVigor, anoDaEscola, anoDaData, anosDaEscola, criarAno, carregarAnoLetivo, verAno
};
