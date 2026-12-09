const express = require('express');
const path = require('path');
const PDFDocument = require('pdfkit');
const router = express.Router();
const { pool } = require('../config/db');
const { temaDaCor, COR_PADRAO } = require('../config/cores');
const { MARCA } = require('../config/marca');
const { diasDeFalta, equivalenciaDias, nomeOrigem, ORIGENS_FALTA } = require('../config/faltas');
const { ordenarPorNome } = require('../config/ui');

const PASTA_PUBLICA = path.join(__dirname, '..', 'public');

// Logótipo da escola (caminho em /img/...) convertido para ficheiro local; null se não houver ou for inválido
function ficheiroLogo(logo) {
  if (!logo || !/^\/img\/[\w./-]+$/.test(logo) || logo.includes('..')) return null;
  return path.join(PASTA_PUBLICA, logo);
}

// Data da BD (Date ou texto) em AAAA-MM-DD, sem desvios de fuso
const isoData = (d) => (d instanceof Date
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  : String(d).slice(0, 10));

const dataPt = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');

// Filtros partilhados pelo PDF e pelo CSV (período, professor, estado); soFaltas deixa os atrasos de fora
async function obterFaltasFiltradas(escolaId, query, { soFaltas = false } = {}) {
  const { data_inicio, data_fim, professor_id, estado } = query;
  const origem = origemRelatorio(query);
  let where = ' WHERE f.escola_id = ? ';
  const params = [escolaId];
  if (soFaltas) where += " AND f.tipo = 'falta' ";
  if (data_inicio) { where += ' AND f.data_falta >= ? '; params.push(data_inicio); }
  if (data_fim) { where += ' AND f.data_falta <= ? '; params.push(data_fim); }
  if (professor_id) { where += ' AND f.professor_id = ? '; params.push(professor_id); }
  if (origem) { where += ' AND f.origem = ? '; params.push(origem); }
  if (estado === 'justificada') where += ' AND f.justificada = 1 ';
  if (estado === 'injustificada') where += ' AND f.justificada = 0 ';

  const [faltas] = await pool.query(
    `SELECT f.*, p.nome AS professor
     FROM faltas f
     JOIN professores p ON p.id = f.professor_id
     ${where}
     ORDER BY f.data_falta DESC, p.nome ASC`,
    params
  );

  return { faltas };
}

// Versão do relatório: provisório (pode ainda mudar: justificações pendentes) ou final (para arquivo/assinatura)
const versaoRelatorio = (query) => (query.versao === 'final' ? 'final' : 'provisorio');

// Faltas incluídas: todas (null), só às aulas ou só de coordenação/convocatória
const origemRelatorio = (query) => (query.origem === 'aula' || ORIGENS_FALTA[query.origem] ? query.origem : null);
const SUBTITULO_ORIGEM = { aula: 'Faltas às aulas', coordenacao: 'Faltas à coordenação', convocatoria: 'Faltas a convocatórias' };

function sufixoFicheiro(query) {
  const partes = [query.data_inicio, query.data_fim].filter(Boolean);
  const origem = origemRelatorio(query);
  return `_${versaoRelatorio(query)}${origem ? `_${origem}` : ''}${partes.length ? `_${partes.join('_a_')}` : ''}`;
}

router.get('/', async (req, res, next) => {
  try {
    const e = req.escolaId;
    const [[resumo]] = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM professores WHERE escola_id = ? AND ativo = 1) AS totalProfessores,
        (SELECT COUNT(*) FROM turmas WHERE escola_id = ?) AS totalTurmas,
        (SELECT COUNT(*) FROM disciplinas WHERE escola_id = ?) AS totalDisciplinas,
        (SELECT COUNT(*) FROM faltas WHERE escola_id = ? AND tipo = 'falta') AS totalFaltas,
        (SELECT COUNT(*) FROM faltas WHERE escola_id = ? AND tipo = 'falta' AND justificada = 1) AS totalJustificadas,
        (SELECT COUNT(*) FROM faltas WHERE escola_id = ? AND tipo = 'falta' AND YEAR(data_falta) = YEAR(CURDATE())) AS totalFaltasAno
    `, [e, e, e, e, e, e]);

    const [porDisciplina] = await pool.query(`
      SELECT d.nome, COUNT(f.id) AS total
      FROM disciplinas d
      LEFT JOIN professor_disciplinas pd ON pd.disciplina_id = d.id
      LEFT JOIN faltas f ON f.professor_id = pd.professor_id
      WHERE d.escola_id = ?
      GROUP BY d.id
      ORDER BY total DESC
      LIMIT 8
    `, [e]);

    const [professores] = await pool.query('SELECT id, nome FROM professores WHERE escola_id = ? ORDER BY nome ASC', [e]);

    const taxaJustificacao = resumo.totalFaltas > 0
      ? Math.round((resumo.totalJustificadas / resumo.totalFaltas) * 100)
      : 0;

    res.render('relatorios', {
      pageTitle: 'Relatórios',
      activePage: 'relatorios',
      resumo,
      porDisciplina,
      professores,
      taxaJustificacao
    });
  } catch (err) {
    next(err);
  }
});

// EXPORTAR CSV (abre no Excel: separador ";" e BOM UTF-8 para os acentos)
router.get('/exportar.csv', async (req, res, next) => {
  try {
    const { faltas } = await obterFaltasFiltradas(req.escolaId, req.query);

    const celula = (valor) => {
      const texto = String(valor ?? '').replace(/\r?\n/g, ' ');
      return /[";]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
    };

    // O motivo (e as observações, que costumam descrevê-lo) não entram no relatório
    const linhas = [
      ['Data', 'Professor', 'Tipo', 'Origem', 'Início', 'Fim', 'Estado', 'Substituto'],
      ...faltas.map((f) => [
        dataPt(f.data_falta),
        f.professor,
        f.tipo === 'atraso' ? 'Atraso' : 'Falta',
        nomeOrigem(f.origem),
        f.hora_inicio ? f.hora_inicio.slice(0, 5) : '',
        f.hora_fim ? f.hora_fim.slice(0, 5) : '',
        f.justificada ? 'Justificada' : 'Não justificada',
        f.substituto
      ])
    ].map((linha) => linha.map(celula).join(';'));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio_faltas${sufixoFicheiro(req.query)}.csv"`);
    res.send('﻿' + linhas.join('\r\n'));
  } catch (err) {
    next(err);
  }
});

// EXPORTAR PDF — relatório limpo: todos os professores, as datas em que faltaram,
// o total de faltas e a equivalência em dias (5 faltas = 1 dia). Os atrasos não entram.
router.get('/exportar.pdf', async (req, res, next) => {
  try {
    const { faltas } = await obterFaltasFiltradas(req.escolaId, req.query, { soFaltas: true });

    // Todos os professores ativos (ou só o escolhido) + inativos que tenham faltas no período
    let sqlProf = 'SELECT id, nome, ativo FROM professores WHERE escola_id = ?';
    const paramsProf = [req.escolaId];
    if (req.query.professor_id) { sqlProf += ' AND id = ?'; paramsProf.push(req.query.professor_id); }
    const [professores] = await pool.query(`${sqlProf} ORDER BY nome ASC`, paramsProf);

    // professor_id -> Map(data ISO -> nº de faltas nesse dia)
    const porProfessor = new Map();
    faltas.forEach((f) => {
      const dia = isoData(f.data_falta);
      if (!porProfessor.has(f.professor_id)) porProfessor.set(f.professor_id, new Map());
      const dias = porProfessor.get(f.professor_id);
      dias.set(dia, (dias.get(dia) || 0) + 1);
    });

    // Datas em dd/mm, ou dd/mm/aa se as faltas atravessarem mais de um ano
    const anos = new Set(faltas.map((f) => isoData(f.data_falta).slice(0, 4)));
    const fmtDia = (iso) => {
      const [a, m, d] = iso.split('-');
      return anos.size > 1 ? `${d}/${m}/${a.slice(2)}` : `${d}/${m}`;
    };

    ordenarPorNome(professores); // ordem alfabética
    const linhas = professores
      .filter((p) => p.ativo || porProfessor.has(p.id))
      .map((p) => {
        const dias = [...(porProfessor.get(p.id) || new Map()).entries()].sort(([a], [b]) => a.localeCompare(b));
        const total = dias.reduce((s, [, n]) => s + n, 0);
        return {
          nome: p.nome,
          datas: dias.map(([iso, n]) => (n > 1 ? `${fmtDia(iso)} (${n})` : fmtDia(iso))).join(', '),
          total
        };
      });

    const { data_inicio, data_fim } = req.query;
    const periodo = data_inicio || data_fim
      ? `${data_inicio ? dataPt(data_inicio) : 'Início'} a ${data_fim ? dataPt(data_fim) : 'hoje'}`
      : 'Todas as datas';

    const FINAL = versaoRelatorio(req.query) === 'final';
    const TITULO = FINAL ? 'Relatório Final de Faltas' : 'Relatório Provisório de Faltas';
    const EMITIDO = dataPt(new Date().toLocaleDateString('sv-SE'));

    const NOME_ESCOLA = res.locals.escola.nome;
    const LOGO = ficheiroLogo(res.locals.escola.logo);
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: TITULO, Author: NOME_ESCOLA } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio_faltas${sufixoFicheiro(req.query)}.pdf"`);
    doc.pipe(res);

    const COR = temaDaCor(res.locals.escola.cor) ? res.locals.escola.cor : COR_PADRAO; // cor da escola
    const TEXTO = '#1f2937';
    const CINZA = '#6b7280';
    const CLARO = '#9ca3af';
    const LINHA = '#e5e7eb';
    const esq = doc.page.margins.left;
    const largura = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const limiteInferior = () => doc.page.height - doc.page.margins.bottom - 30;

    // Cabeçalho: logótipo, título e escola à esquerda; período das faltas à direita
    let xTitulo = esq;
    if (LOGO) {
      try { doc.image(LOGO, esq, 38, { fit: [44, 44] }); xTitulo = esq + 56; } catch (e) { /* logótipo ilegível: segue sem ele */ }
    }
    doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(16).text(TITULO, xTitulo, 42);
    const origem = origemRelatorio(req.query);
    doc.fillColor(CINZA).font('Helvetica').fontSize(10)
      .text(NOME_ESCOLA, xTitulo, 62, { width: largura - (xTitulo - esq) - 150, height: 13, ellipsis: true });
    if (origem) {
      doc.fillColor(COR).font('Helvetica-Bold').fontSize(9)
        .text(SUBTITULO_ORIGEM[origem], xTitulo, 76, { width: largura - (xTitulo - esq) - 150, lineBreak: false });
    }
    doc.fillColor(CLARO).font('Helvetica').fontSize(8.5).text('Período', esq, 46, { width: largura, align: 'right' });
    doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(10).text(periodo, esq, 60, { width: largura, align: 'right' });
    doc.moveTo(esq, 92).lineTo(esq + largura, 92).strokeColor(COR).lineWidth(1.2).stroke();

    doc.y = 108;
    if (!FINAL) {
      doc.fillColor('#b45309').font('Helvetica-Oblique').fontSize(8.5)
        .text('Documento provisório: os dados podem ainda ser alterados (ex: justificações pendentes).', esq, 100, { width: largura });
      doc.y = 120;
    }

    // Tabela
    const colunas = [
      { titulo: 'Professor', largura: 150 },
      { titulo: 'Datas das faltas', largura: largura - 150 - 48 - 92 },
      { titulo: 'Faltas', largura: 48, align: 'right' },
      { titulo: 'Equivale a', largura: 92, align: 'right' }
    ];
    const cabecalho = () => {
      const y = doc.y;
      let x = esq;
      colunas.forEach((c) => {
        doc.fillColor(CINZA).font('Helvetica-Bold').fontSize(8)
          .text(c.titulo.toUpperCase(), x + 4, y, { width: c.largura - 8, align: c.align || 'left', characterSpacing: 0.4 });
        x += c.largura;
      });
      doc.moveTo(esq, y + 14).lineTo(esq + largura, y + 14).strokeColor(TEXTO).lineWidth(0.8).stroke();
      doc.y = y + 20;
    };
    cabecalho();

    if (!linhas.length) {
      doc.fillColor(CINZA).font('Helvetica-Oblique').fontSize(9).text('Sem professores para os filtros escolhidos.', esq + 4, doc.y + 4);
    }

    linhas.forEach((l) => {
      const celulas = [
        { texto: l.nome, cor: TEXTO, fonte: 'Helvetica' },
        { texto: l.total ? l.datas : '—', cor: l.total ? TEXTO : CLARO, fonte: 'Helvetica' },
        { texto: String(l.total), cor: l.total ? TEXTO : CLARO, fonte: l.total ? 'Helvetica-Bold' : 'Helvetica' },
        { texto: diasDeFalta(l.total) ? equivalenciaDias(l.total) : '—', cor: diasDeFalta(l.total) ? '#b91c1c' : CLARO, fonte: 'Helvetica' }
      ];
      doc.fontSize(9);
      const altura = Math.max(...colunas.map((c, i) => {
        doc.font(celulas[i].fonte);
        return doc.heightOfString(celulas[i].texto, { width: c.largura - 8 });
      })) + 10;
      if (doc.y + altura > limiteInferior()) { doc.addPage(); doc.y = doc.page.margins.top; cabecalho(); }
      const y = doc.y;
      let x = esq;
      colunas.forEach((c, i) => {
        doc.fillColor(celulas[i].cor).font(celulas[i].fonte).fontSize(9)
          .text(celulas[i].texto, x + 4, y + 5, { width: c.largura - 8, align: c.align || 'left' });
        x += c.largura;
      });
      doc.moveTo(esq, y + altura).lineTo(esq + largura, y + altura).strokeColor(LINHA).lineWidth(0.5).stroke();
      doc.y = y + altura;
    });

    // Relatório final: data de emissão e espaço para as assinaturas
    if (FINAL) {
      let y = doc.y + 30;
      if (y + 90 > limiteInferior()) { doc.addPage(); y = doc.page.margins.top + 10; }
      doc.fillColor(CINZA).font('Helvetica').fontSize(9).text(`Emitido em ${EMITIDO}`, esq, y, { width: largura });
      const yAssinatura = y + 60;
      const larguraAssinatura = 200;
      [[esq, 'Os Serviços Administrativos'], [esq + largura - larguraAssinatura, 'O(A) Diretor(a)']].forEach(([x, rotulo]) => {
        doc.moveTo(x, yAssinatura).lineTo(x + larguraAssinatura, yAssinatura).strokeColor(CINZA).lineWidth(0.6).stroke();
        doc.fillColor(CINZA).font('Helvetica').fontSize(8.5)
          .text(rotulo, x, yAssinatura + 5, { width: larguraAssinatura, align: 'center' });
      });
    }

    // Rodapé com numeração de páginas (e marca de água no provisório)
    const paginas = doc.bufferedPageRange();
    for (let i = 0; i < paginas.count; i++) {
      doc.switchToPage(i);
      if (!FINAL) {
        const centroY = doc.page.height / 2;
        doc.save();
        doc.rotate(-35, { origin: [doc.page.width / 2, centroY] });
        doc.fillColor('#dc2626').fillOpacity(0.07).font('Helvetica-Bold').fontSize(90)
          .text('PROVISÓRIO', 0, centroY - 45, { width: doc.page.width, align: 'center', lineBreak: false });
        doc.restore();
      }
      const yRodape = doc.page.height - doc.page.margins.bottom - 12;
      doc.fillColor(CLARO).fillOpacity(1).font('Helvetica').fontSize(7.5)
        .text(`${NOME_ESCOLA} · ${FINAL ? 'Final' : 'Provisório'} · emitido em ${EMITIDO} · ${MARCA.nome}`, esq, yRodape, { width: largura * 0.7, lineBreak: false })
        .text(`Página ${i + 1} de ${paginas.count}`, esq + largura * 0.7, yRodape, { width: largura * 0.3, align: 'right', lineBreak: false });
    }

    doc.end();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
