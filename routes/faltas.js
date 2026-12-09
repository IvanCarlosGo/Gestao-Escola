const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { ORIGENS_FALTA, agruparLotes } = require('../config/faltas');
const { receberFicheiro, guardarFicheiro, apagarFicheiro, enviarFicheiro } = require('../config/ficheiros');

const DISCIPLINAS_SUBQ = `(SELECT GROUP_CONCAT(d.nome ORDER BY d.nome SEPARATOR ', ')
   FROM professor_disciplinas pd JOIN disciplinas d ON d.id = pd.disciplina_id
   WHERE pd.professor_id = p.id) AS disciplinas`;

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const receberAnexo = receberFicheiro('anexos', 'anexo');
const naoEncontrado = (res) => res.status(404).render('404', { pageTitle: 'Não encontrado', activePage: '' });

async function listaProfessores(escolaId) {
  const [professores] = await pool.query(
    `SELECT p.id, p.nome, p.ativo, ${DISCIPLINAS_SUBQ} FROM professores p WHERE p.escola_id = ? ORDER BY p.nome ASC`,
    [escolaId]
  );
  return professores;
}

// A falta e as linhas a que uma alteração se aplica: a própria, ou todo o lote (coordenação/convocatória)
async function alvoDaFalta(id, escolaId) {
  const [[falta]] = await pool.query('SELECT * FROM faltas WHERE id = ? AND escola_id = ?', [id, escolaId]);
  if (!falta) return null;
  const alvo = falta.lote
    ? { where: 'lote = ? AND escola_id = ?', params: [falta.lote, escolaId] }
    : { where: 'id = ? AND escola_id = ?', params: [falta.id, escolaId] };
  const [[{ tempos }]] = await pool.query(`SELECT COUNT(*) AS tempos FROM faltas WHERE ${alvo.where}`, alvo.params);
  return { falta: { ...falta, tempos }, ...alvo };
}

// Apaga o ficheiro do anexo quando já nenhuma falta o usa
async function limparAnexo(nome) {
  if (!nome) return;
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM faltas WHERE anexo = ?', [nome]);
  if (!n) await apagarFicheiro('anexos', nome);
}

// Nome original do ficheiro (o multer lê-o como latin1; os browsers enviam UTF-8)
const nomeOriginal = (ficheiro) => Buffer.from(ficheiro.originalname || 'anexo', 'latin1').toString('utf8').slice(0, 255);

// LISTAR + FILTROS (Histórico de Faltas)
router.get('/', async (req, res, next) => {
  try {
    const { professor_id, status, tipo, origem, data_inicio, data_fim } = req.query;

    let sql = `
      SELECT f.*, p.nome AS professor_nome, p.foto AS professor_foto, ${DISCIPLINAS_SUBQ}
      FROM faltas f
      JOIN professores p ON p.id = f.professor_id
      WHERE f.escola_id = ?
    `;
    const params = [req.escolaId];

    if (professor_id) {
      sql += ' AND f.professor_id = ? ';
      params.push(professor_id);
    }
    if (status === 'justificada') {
      sql += ' AND f.justificada = 1 ';
    } else if (status === 'injustificada') {
      sql += ' AND f.justificada = 0 ';
    }
    if (tipo) {
      sql += ' AND f.tipo = ? ';
      params.push(tipo);
    }
    if (origem) {
      sql += ' AND f.origem = ? ';
      params.push(origem);
    }
    if (data_inicio) {
      sql += ' AND f.data_falta >= ? ';
      params.push(data_inicio);
    }
    if (data_fim) {
      sql += ' AND f.data_falta <= ? ';
      params.push(data_fim);
    }

    sql += ' ORDER BY f.data_falta DESC, f.id DESC';

    const [linhas] = await pool.query(sql, params);
    const faltas = agruparLotes(linhas);
    const [professores] = await pool.query('SELECT id, nome FROM professores WHERE escola_id = ? ORDER BY nome ASC', [req.escolaId]);

    res.render('faltas/list', {
      pageTitle: 'Registos de Faltas',
      activePage: 'historico',
      faltas,
      totalTempos: linhas.length,
      professores,
      filtros: { professor_id, status, tipo, origem, data_inicio, data_fim },
      success: req.query.success,
      error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Adicionar falta (secretaria): a uma aula, coordenação ou convocatória ----------

async function renderNova(req, res, falta, error) {
  res.render('faltas/nova', {
    pageTitle: 'Registar Falta',
    activePage: 'historico',
    falta,
    professores: await listaProfessores(req.escolaId),
    error
  });
}

router.get('/nova', async (req, res, next) => {
  try {
    await renderNova(req, res, {
      professor_id: req.query.professor_id || '',
      origem: ORIGENS_FALTA[req.query.origem] ? req.query.origem : 'aula',
      data_falta: new Date().toLocaleDateString('sv-SE')
    }, null);
  } catch (err) {
    next(err);
  }
});

router.post('/', receberAnexo, async (req, res, next) => {
  try {
    const { professor_id, data_falta, origem, motivo, observacoes, justificada } = req.body;
    const horaInicio = HORA.test(req.body.hora_inicio || '') ? req.body.hora_inicio : null;
    const horaFim = HORA.test(req.body.hora_fim || '') ? req.body.hora_fim : null;
    const voltar = (msg) => renderNova(req, res, req.body, msg);

    if (req.erroUpload) return voltar(req.erroUpload);
    const [[professor]] = professor_id
      ? await pool.query('SELECT id, nome FROM professores WHERE id = ? AND escola_id = ?', [professor_id, req.escolaId])
      : [[null]];
    if (!professor) return voltar('Escolha o professor.');
    if (!DATA.test(String(data_falta || ''))) return voltar('Indique a data da falta.');
    const deAula = origem === 'aula';
    const cfg = deAula ? { nome: 'Aula', tempos: 1 } : ORIGENS_FALTA[origem];
    if (!cfg) return voltar('Escolha o tipo de falta.');
    if (deAula && horaInicio && horaFim && horaFim <= horaInicio) return voltar('A hora de fim tem de ser depois da hora de início.');

    // Evita registos repetidos: a mesma coordenação/convocatória no dia, ou a mesma aula (mesma hora)
    const [[repetida]] = deAula
      ? await pool.query(
        `SELECT id FROM faltas WHERE escola_id = ? AND professor_id = ? AND data_falta = ? AND origem = 'aula'
           AND tipo = 'falta' AND hora_inicio <=> ? LIMIT 1`,
        [req.escolaId, professor.id, data_falta, horaInicio]
      )
      : await pool.query(
        'SELECT id FROM faltas WHERE escola_id = ? AND professor_id = ? AND data_falta = ? AND origem = ? LIMIT 1',
        [req.escolaId, professor.id, data_falta, origem]
      );
    if (repetida) {
      return voltar(deAula
        ? `Já existe uma falta registada para ${professor.nome} nesse dia${horaInicio ? ' a essa hora' : ' (sem hora indicada)'}.`
        : `Já existe uma falta de ${cfg.nome.toLowerCase()} registada para ${professor.nome} nesse dia.`);
    }

    let anexo = null;
    if (req.file) {
      const guardado = await guardarFicheiro('anexos', req.escolaId, req.file);
      if (guardado.erro) return voltar(guardado.erro);
      anexo = { nome: guardado.nome, original: nomeOriginal(req.file) };
    }

    // Uma linha por tempo (a regra "cada falta é um tempo" mantém-se em todos os totais e relatórios);
    // os tempos de uma coordenação/convocatória partilham o mesmo lote
    const lote = deAula ? null : crypto.randomBytes(12).toString('hex');
    const linhas = Array.from({ length: cfg.tempos }, () => [
      req.escolaId, professor.id, data_falta, deAula ? horaInicio : null, deAula ? horaFim : null, 'falta', origem, lote,
      motivo || null, justificada ? 1 : 0, observacoes ? String(observacoes).slice(0, 2000) : null,
      anexo && anexo.nome, anexo && anexo.original
    ]);
    await pool.query(
      `INSERT INTO faltas (escola_id, professor_id, data_falta, hora_inicio, hora_fim, tipo, origem, lote, motivo, justificada, observacoes, anexo, anexo_nome)
       VALUES ?`,
      [linhas]
    );

    const msg = deAula
      ? `Falta registada: ${professor.nome}.`
      : `Falta de ${cfg.nome.toLowerCase()} registada: ${professor.nome}, ${cfg.tempos} tempos.`;
    res.redirect(`/faltas?success=${encodeURIComponent(msg)}`);
  } catch (err) {
    next(err);
  }
});

// ---------- Anexo da justificação ----------

router.get('/:id/anexo', async (req, res, next) => {
  try {
    const [[falta]] = await pool.query(
      'SELECT anexo, anexo_nome FROM faltas WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]
    );
    if (!falta || !falta.anexo) return naoEncontrado(res);
    enviarFicheiro(res, 'anexos', falta.anexo, falta.anexo_nome);
  } catch (err) {
    next(err);
  }
});

// FORMULÁRIO EDITAR
async function renderEditar(req, res, falta, error) {
  res.render('faltas/form', {
    pageTitle: 'Editar Falta',
    activePage: 'historico',
    falta,
    professores: await listaProfessores(req.escolaId),
    error
  });
}

router.get('/:id/editar', async (req, res, next) => {
  try {
    const alvo = await alvoDaFalta(req.params.id, req.escolaId);
    if (!alvo) return naoEncontrado(res);
    await renderEditar(req, res, alvo.falta, null);
  } catch (err) {
    next(err);
  }
});

// ATUALIZAR (com anexo opcional; numa coordenação/convocatória aplica-se a todos os tempos)
router.put('/:id', receberAnexo, async (req, res, next) => {
  try {
    const alvo = await alvoDaFalta(req.params.id, req.escolaId);
    if (!alvo) return naoEncontrado(res);
    const { falta } = alvo;

    const {
      professor_id, data_falta, hora_inicio, hora_fim,
      tipo, motivo, justificada, substituto, observacoes, remover_anexo
    } = req.body;
    // Ao voltar ao formulário com erro, mantém o que foi escrito e os dados que não vêm no formulário
    const voltar = (msg) => renderEditar(req, res, {
      ...falta, ...req.body, justificada: justificada ? 1 : 0
    }, msg);

    if (req.erroUpload) return voltar(req.erroUpload);

    // O professor tem de ser da mesma escola
    const [[professorValido]] = professor_id
      ? await pool.query('SELECT id FROM professores WHERE id = ? AND escola_id = ?', [professor_id, req.escolaId])
      : [[null]];
    if (!professorValido || !data_falta) return voltar('Professor e data da falta são obrigatórios.');

    // Anexo: novo ficheiro substitui o anterior; "remover" apaga-o
    let anexo = { nome: falta.anexo, original: falta.anexo_nome };
    if (req.file) {
      const guardado = await guardarFicheiro('anexos', req.escolaId, req.file);
      if (guardado.erro) return voltar(guardado.erro);
      anexo = { nome: guardado.nome, original: nomeOriginal(req.file) };
    } else if (remover_anexo) {
      anexo = { nome: null, original: null };
    }

    const comuns = [
      professor_id, data_falta, motivo || null, justificada ? 1 : 0,
      observacoes || null, anexo.nome, anexo.original
    ];
    if (falta.lote) {
      await pool.query(
        `UPDATE faltas SET professor_id = ?, data_falta = ?, motivo = ?, justificada = ?, observacoes = ?, anexo = ?, anexo_nome = ?
         WHERE ${alvo.where}`,
        [...comuns, ...alvo.params]
      );
    } else {
      await pool.query(
        `UPDATE faltas SET professor_id = ?, data_falta = ?, motivo = ?, justificada = ?, observacoes = ?, anexo = ?, anexo_nome = ?,
          hora_inicio = ?, hora_fim = ?, tipo = ?, substituto = ?
         WHERE ${alvo.where}`,
        [...comuns, hora_inicio || null, hora_fim || null, tipo || 'falta', substituto || null, ...alvo.params]
      );
    }

    if (falta.anexo && falta.anexo !== anexo.nome) await limparAnexo(falta.anexo);

    res.redirect('/faltas?success=Falta atualizada com sucesso.');
  } catch (err) {
    next(err);
  }
});

// ALTERNAR JUSTIFICADA (ação rápida; numa coordenação/convocatória vale para todos os tempos)
router.post('/:id/justificar', async (req, res, next) => {
  try {
    const alvo = await alvoDaFalta(req.params.id, req.escolaId);
    if (alvo) {
      await pool.query(`UPDATE faltas SET justificada = ? WHERE ${alvo.where}`, [alvo.falta.justificada ? 0 : 1, ...alvo.params]);
    }
    res.redirect(req.get('Referrer') || '/faltas');
  } catch (err) {
    next(err);
  }
});

// ELIMINAR (numa coordenação/convocatória elimina todos os tempos)
router.delete('/:id', async (req, res, next) => {
  try {
    const alvo = await alvoDaFalta(req.params.id, req.escolaId);
    if (alvo) {
      await pool.query(`DELETE FROM faltas WHERE ${alvo.where}`, alvo.params);
      await limparAnexo(alvo.falta.anexo);
    }
    res.redirect('/faltas?success=Falta eliminada.');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
