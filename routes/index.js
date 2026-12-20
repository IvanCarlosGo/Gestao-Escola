const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { diasUteisMes, ordenarPorNome } = require('../config/ui');
const { percentagemAssiduidade, agruparLotes } = require('../config/faltas');
const { labelDia } = require('../config/horarioSlots');
const { aulasAgora, calcularProgresso } = require('../config/aulas');
const { blocoDaSala, blocosDasAulas } = require('../config/salas');
const { anoDaEscola, verAno } = require('../config/anosLetivos');

const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

// ESCOLHER O ANO LETIVO A CONSULTAR (no site; não muda o ano em vigor). ?id=…&voltar=/caminho
router.get('/ano-letivo', async (req, res, next) => {
  try {
    const ano = await anoDaEscola(req.escolaId, req.query.id);
    if (ano) verAno(res, ano.id, res.locals.anoEmVigor.id);
    const voltar = typeof req.query.voltar === 'string' && /^\/(?!\/)/.test(req.query.voltar) ? req.query.voltar : '/';
    res.redirect(voltar);
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const escolaId = req.escolaId;
    const [[{ totalProfessores }]] = await pool.query(
      'SELECT COUNT(*) AS totalProfessores FROM professores WHERE escola_id = ? AND ativo = 1', [escolaId]
    );

    const [[{ totalFaltasMes }]] = await pool.query(
      `SELECT COUNT(*) AS totalFaltasMes FROM faltas
       WHERE escola_id = ? AND tipo = 'falta' AND MONTH(data_falta) = MONTH(CURDATE()) AND YEAR(data_falta) = YEAR(CURDATE())`,
      [escolaId]
    );

    const [ultimasFaltas] = await pool.query(
      `SELECT f.id, f.data_falta, f.motivo, f.tipo, f.origem, f.lote, f.justificada,
         p.id AS professor_id, p.nome AS professor_nome, p.foto AS professor_foto
       FROM faltas f
       JOIN professores p ON p.id = f.professor_id
       WHERE f.escola_id = ?
       ORDER BY f.data_falta DESC, f.id DESC
       LIMIT 30`,
      [escolaId]
    );
    // Os tempos de uma coordenação/convocatória contam como um só registo recente
    const faltasRecentes = agruparLotes(ultimasFaltas).slice(0, 5);

    const [porMes] = await pool.query(
      `SELECT MONTH(data_falta) AS mes, COUNT(*) AS total
       FROM faltas
       WHERE escola_id = ? AND tipo = 'falta' AND YEAR(data_falta) = YEAR(CURDATE())
       GROUP BY mes`,
      [escolaId]
    );

    // Janeiro até ao mês atual, com zeros nos meses sem faltas
    const mesAtual = new Date().getMonth() + 1;
    const faltasPorMes = MESES_CURTOS.slice(0, mesAtual).map((label, i) => {
      const linha = porMes.find((r) => Number(r.mes) === i + 1);
      return { mes: label, total: linha ? Number(linha.total) : 0 };
    });

    // Assiduidade do mês: 1 - dias de falta (5 faltas = 1 dia) / (professores ativos × dias úteis do mês)
    const diasPossiveis = totalProfessores * diasUteisMes();
    const taxaAssiduidade = percentagemAssiduidade(totalFaltasMes, diasPossiveis).toFixed(1);

    // Professores com aula a decorrer neste momento, segundo o horário
    const agora = new Date();
    const atual = await aulasAgora(escolaId, agora);
    const { aulas, proximaAula, diaKey: diaAtualKey, hora: horaAtual } = atual;

    calcularProgresso(aulas, agora);
    // Bloco de cada sala ("S3B1" -> "Bloco 1"), para o filtro por bloco
    aulas.forEach((a) => { a.bloco = blocoDaSala(a.sala); });

    // Nomes dos professores sempre por ordem alfabética
    ordenarPorNome(aulas, 'professor_nome');
    ordenarPorNome(faltasRecentes, 'professor_nome');

    res.render('dashboard', {
      pageTitle: 'Dashboard',
      activePage: 'dashboard',
      stats: { totalProfessores, totalFaltasMes, taxaAssiduidade },
      faltasRecentes,
      faltasPorMes,
      aulasAgora: aulas,
      blocos: blocosDasAulas(aulas),
      haSemBloco: aulas.some((a) => !a.bloco),
      proximaAula,
      momentoAtual: diaAtualKey ? `${labelDia(diaAtualKey)}, ${horaAtual.slice(0, 5)}` : 'Fim de semana — sem aulas',
      success: req.query.success
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
