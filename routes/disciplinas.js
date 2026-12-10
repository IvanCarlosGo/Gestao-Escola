const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');

// A lista das disciplinas está na página "Turmas e disciplinas"
router.get('/', (req, res) => res.redirect('/turmas#disciplinas'));

// FORMULÁRIO NOVA
router.get('/novo', (req, res) => {
  res.render('disciplinas/form', {
    pageTitle: 'Nova Disciplina',
    activePage: 'turmas',
    disciplina: {},
    error: null
  });
});

// CRIAR
router.post('/', async (req, res, next) => {
  try {
    const { nome } = req.body;
    if (!nome) {
      return res.render('disciplinas/form', {
        pageTitle: 'Nova Disciplina',
        activePage: 'turmas',
        disciplina: req.body,
        error: 'O nome da disciplina é obrigatório.'
      });
    }
    await pool.query('INSERT INTO disciplinas (escola_id, nome) VALUES (?, ?)', [req.escolaId, nome]);
    res.redirect('/turmas?success=Disciplina criada com sucesso.');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.render('disciplinas/form', {
        pageTitle: 'Nova Disciplina',
        activePage: 'turmas',
        disciplina: req.body,
        error: 'Já existe uma disciplina com esse nome.'
      });
    }
    next(err);
  }
});

// FORMULÁRIO EDITAR
router.get('/:id/editar', async (req, res, next) => {
  try {
    const [[disciplina]] = await pool.query('SELECT * FROM disciplinas WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]);
    if (!disciplina) return res.status(404).render('404', { pageTitle: 'Não encontrado', activePage: '' });
    res.render('disciplinas/form', {
      pageTitle: 'Editar Disciplina',
      activePage: 'turmas',
      disciplina,
      error: null
    });
  } catch (err) {
    next(err);
  }
});

// ATUALIZAR
router.put('/:id', async (req, res, next) => {
  try {
    const { nome } = req.body;
    if (!nome) {
      return res.render('disciplinas/form', {
        pageTitle: 'Editar Disciplina',
        activePage: 'turmas',
        disciplina: { ...req.body, id: req.params.id },
        error: 'O nome da disciplina é obrigatório.'
      });
    }
    await pool.query('UPDATE disciplinas SET nome = ? WHERE id = ? AND escola_id = ?', [nome, req.params.id, req.escolaId]);
    res.redirect('/turmas?success=Disciplina atualizada com sucesso.');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.render('disciplinas/form', {
        pageTitle: 'Editar Disciplina',
        activePage: 'turmas',
        disciplina: { ...req.body, id: req.params.id },
        error: 'Já existe uma disciplina com esse nome.'
      });
    }
    next(err);
  }
});

// ELIMINAR
router.delete('/:id', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM disciplinas WHERE id = ? AND escola_id = ?', [req.params.id, req.escolaId]);
    res.redirect('/turmas?success=Disciplina eliminada.');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
