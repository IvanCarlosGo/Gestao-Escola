const express = require('express');
const path = require('path');
const PDFDocument = require('pdfkit');
const router = express.Router();
const { pool } = require('../config/db');
const { temaDaCor, COR_PADRAO } = require('../config/cores');
const { MARCA } = require('../config/marca');
const { diasDeFalta, nomeOrigem, ORIGENS_FALTA } = require('../config/faltas');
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

// Filtros partilhados pelo PDF e pelo CSV — os mesmos dos Registos de Faltas (período, professor, tipo, origem, estado);
// soFaltas deixa os atrasos de fora
async function obterFaltasFiltradas(escolaId, query, { soFaltas = false } = {}) {
  const { data_inicio, data_fim, professor_id, tipo } = query;
  const estado = query.estado || query.status;
  const origem = origemRelatorio(query);
  let where = ' WHERE f.escola_id = ? ';
  const params = [escolaId];
  if (soFaltas) where += " AND f.tipo = 'falta' ";
  else if (tipo === 'falta' || tipo === 'atraso') { where += ' AND f.tipo = ? '; params.push(tipo); }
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

// A página de relatórios passou para os Registos de Faltas (os mesmos filtros, com Exportar)
router.get('/', (req, res) => res.redirect('/faltas'));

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

// ---------- EXPORTAR PDF: "Mapa de faltas" mensal (o modelo em papel da escola) ----------
// A4 na horizontal; uma linha por professor, uma coluna por dia do mês com os tempos de falta,
// e à direita os totais do ano letivo por categoria. Os atrasos não entram.

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const NOMES_DIA = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const semAcentos = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Colunas do total do ano (como no mapa em papel). A categoria vem do motivo e de a falta estar justificada:
// Licença disciplinar conta sempre como tal; sem justificação -> Não justificadas;
// Doença/Consulta médica -> Por doença; Serviço oficial/Formação -> Serv. oficial; outras justificadas -> art. 13
const CATEGORIAS = [
  { chave: 'justificada', titulo: 'Justificadas (art. 13)' },
  { chave: 'doenca', titulo: 'Por doença' },
  { chave: 'servico', titulo: 'Serv. oficial' },
  { chave: 'disciplinar', titulo: 'Lic. disciplinar' },
  { chave: 'naoJustificada', titulo: 'Não justificadas' }
];
function categoriaDaFalta(f) {
  const motivo = semAcentos(f.motivo);
  if (motivo === 'licenca disciplinar') return 'disciplinar';
  if (!f.justificada) return 'naoJustificada';
  if (motivo === 'doenca' || motivo === 'consulta medica') return 'doenca';
  if (motivo === 'servico oficial' || motivo === 'formacao') return 'servico';
  return 'justificada';
}

// Meses do mapa: os do período filtrado (até 12), ou o mês atual
function mesesDoPeriodo(query) {
  const hoje = new Date().toLocaleDateString('sv-SE');
  const ini = DATA_ISO.test(query.data_inicio || '') ? query.data_inicio : null;
  const fim = DATA_ISO.test(query.data_fim || '') ? query.data_fim : null;
  const de = ini || fim || hoje;
  let ate = fim || (ini && hoje >= ini ? hoje : de);
  if (ate < de) ate = de;
  const meses = [];
  let [a, m] = de.split('-').map(Number);
  const [aFim, mFim] = ate.split('-').map(Number);
  while ((a < aFim || (a === aFim && m <= mFim)) && meses.length < 12) {
    meses.push({ ano: a, mes: m - 1 });
    m += 1;
    if (m > 12) { m = 1; a += 1; }
  }
  return meses;
}

const p2 = (n) => String(n).padStart(2, '0');
const inicioAnoLetivo = ({ ano, mes }) => `${mes >= 8 ? ano : ano - 1}-09-01`;
const fimDoMes = ({ ano, mes }) => `${ano}-${p2(mes + 1)}-${p2(new Date(ano, mes + 1, 0).getDate())}`;

router.get('/exportar.pdf', async (req, res, next) => {
  try {
    const meses = mesesDoPeriodo(req.query);
    const origem = origemRelatorio(req.query);

    // Faltas desde o início do ano letivo do primeiro mês até ao fim do último (para os totais do ano)
    let where = "WHERE f.escola_id = ? AND f.tipo = 'falta' AND f.data_falta BETWEEN ? AND ?";
    const params = [req.escolaId, inicioAnoLetivo(meses[0]), fimDoMes(meses[meses.length - 1])];
    if (req.query.professor_id) { where += ' AND f.professor_id = ?'; params.push(req.query.professor_id); }
    if (origem) { where += ' AND f.origem = ?'; params.push(origem); }
    const [faltas] = await pool.query(`SELECT f.professor_id, f.data_falta, f.motivo, f.justificada FROM faltas f ${where}`, params);
    faltas.forEach((f) => { f.iso = isoData(f.data_falta); f.categoria = categoriaDaFalta(f); });

    let sqlProf = 'SELECT id, nome, ativo FROM professores WHERE escola_id = ?';
    const paramsProf = [req.escolaId];
    if (req.query.professor_id) { sqlProf += ' AND id = ?'; paramsProf.push(req.query.professor_id); }
    const [professores] = await pool.query(sqlProf, paramsProf);
    ordenarPorNome(professores);

    const FINAL = versaoRelatorio(req.query) === 'final';
    const NOME_ESCOLA = res.locals.escola.nome;
    const LOGO = ficheiroLogo(res.locals.escola.logo);
    const COR = temaDaCor(res.locals.escola.cor) ? res.locals.escola.cor : COR_PADRAO;
    const EMITIDO = dataPt(new Date().toLocaleDateString('sv-SE'));
    const titulo = (m) => `Mapa de faltas — ${MESES[m.mes]} ${m.ano}`;

    const doc = new PDFDocument({
      size: 'A4', layout: 'landscape', margin: 22, bufferPages: true,
      info: { Title: meses.length === 1 ? titulo(meses[0]) : 'Mapa de faltas', Author: NOME_ESCOLA }
    });
    const nomeFicheiro = meses.length === 1
      ? `mapa_faltas_${meses[0].ano}-${p2(meses[0].mes + 1)}`
      : `mapa_faltas_${meses[0].ano}-${p2(meses[0].mes + 1)}_a_${meses[meses.length - 1].ano}-${p2(meses[meses.length - 1].mes + 1)}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nomeFicheiro}_${FINAL ? 'final' : 'provisorio'}.pdf"`);
    doc.pipe(res);

    const TEXTO = '#111827';
    const CINZA = '#6b7280';
    const LINHA = '#4b5563';
    const VERDE = '#e6efdc';
    const SABADO = '#eef0f3';
    const DOMINGO = '#c9ccd1';
    const esq = doc.page.margins.left;
    const largura = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const ALT_LINHA = 10.4;
    const rodapeY = () => doc.page.height - doc.page.margins.bottom - 9;

    // Texto que cabe na largura (reduz a letra e, no limite, corta com "…")
    function textoNaCelula(texto, x, y, w, h, { tamanho = 6.5, fonte = 'Helvetica', align = 'center', cor = TEXTO, min = 5 } = {}) {
      let t = String(texto);
      let tam = tamanho;
      doc.font(fonte);
      while (tam > min && doc.fontSize(tam).widthOfString(t) > w - 3) tam -= 0.25;
      doc.fontSize(tam);
      while (t.length > 1 && doc.widthOfString(t) > w - 3) t = t.slice(0, -2) + '…';
      doc.fillColor(cor).text(t, x + 1.5, y + (h - tam) / 2 + 0.6, { width: w - 3, align, lineBreak: false });
    }
    // Texto na vertical (de baixo para cima), centrado na coluna
    function textoVertical(texto, x, y, w, h, tam = 5.8) {
      doc.save();
      doc.rotate(-90, { origin: [x + w / 2, y + h] });
      doc.font('Helvetica').fontSize(tam).fillColor(TEXTO)
        .text(texto, x + w / 2 + 2, y + h - tam / 2 - 0.6, { width: h - 4, align: 'left', lineBreak: false });
      doc.restore();
    }
    // Fundo das partes coloridas: só a cor; a grelha da tabela é desenhada por cima, contínua
    const fundoQuadriculado = (x, y, w, h, cor) => doc.rect(x, y, w, h).fill(cor);
    const linhaH = (x1, x2, y, w = 0.4) => doc.moveTo(x1, y).lineTo(x2, y).strokeColor(LINHA).lineWidth(w).stroke();
    const linhaV = (x, y1, y2, w = 0.4) => doc.moveTo(x, y1).lineTo(x, y2).strokeColor(LINHA).lineWidth(w).stroke();

    meses.forEach((m, indiceMes) => {
      if (indiceMes > 0) doc.addPage();
      const nDias = new Date(m.ano, m.mes + 1, 0).getDate();
      const prefixoMes = `${m.ano}-${p2(m.mes + 1)}-`;
      const inicioAno = inicioAnoLetivo(m);
      const fimMes = fimDoMes(m);

      // Por professor: tempos em cada dia do mês e totais do ano letivo (até ao fim deste mês) por categoria
      const dados = new Map();
      faltas.forEach((f) => {
        if (f.iso < inicioAno || f.iso > fimMes) return;
        if (!dados.has(f.professor_id)) dados.set(f.professor_id, { dias: new Map(), cat: {} });
        const d = dados.get(f.professor_id);
        d.cat[f.categoria] = (d.cat[f.categoria] || 0) + 1;
        if (f.iso.startsWith(prefixoMes)) {
          const dia = Number(f.iso.slice(8, 10));
          d.dias.set(dia, (d.dias.get(dia) || 0) + 1);
        }
      });
      const linhas = professores.filter((p) => p.ativo || dados.has(p.id));

      // Colunas: Nº · Nome · dias · categorias do ano · Art. 150º · Art. 151º · Total tempos · Total geral
      const W_NUM = 16;
      const W_DIA = 12.6;
      const W_CAT = 31;
      const W_FIM = 25;
      const extras = ['Artº 150º', 'Artº 151º', 'Total tempos', 'Total geral'];
      const W_NOME = largura - W_NUM - nDias * W_DIA - CATEGORIAS.length * W_CAT - extras.length * W_FIM;
      const xNum = esq;
      const xNome = xNum + W_NUM;
      const xDias = xNome + W_NOME;
      const xCat = xDias + nDias * W_DIA;
      const xFim = xCat + CATEGORIAS.length * W_CAT;
      const xDir = esq + largura;
      const fimDeSemana = (dia) => new Date(m.ano, m.mes, dia).getDay();

      const H_GRUPO = 9;
      const H_ROT = 50;
      const H_NUM = 10;

      // Título e cabeçalho da tabela (repetidos em cada página)
      function cabecalho() {
        let y = doc.page.margins.top;
        if (LOGO) { try { doc.image(LOGO, esq, y, { fit: [26, 26] }); } catch { /* logótipo inválido: ignora */ } }
        const xTexto = LOGO ? esq + 32 : esq;
        doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(10).text(NOME_ESCOLA, xTexto, y + 2, { width: largura / 2, lineBreak: false });
        doc.fillColor(CINZA).font('Helvetica').fontSize(7.5)
          .text(`Ano letivo ${inicioAno.slice(0, 4)}/${Number(inicioAno.slice(0, 4)) + 1} · ${FINAL ? 'Versão final' : 'Versão provisória'}`, xTexto, y + 15, { width: largura / 2, lineBreak: false });
        doc.fillColor(TEXTO).font('Helvetica').fontSize(15)
          .text(titulo(m), esq + largura / 2, y + 4, { width: largura / 2, align: 'right', lineBreak: false });
        doc.moveTo(esq + largura - 120, y + 23).lineTo(xDir, y + 23).strokeColor(COR).lineWidth(1.5).stroke();

        y += 34;
        const yRot = y + H_GRUPO;
        const yNum = yRot + H_ROT;
        const yBase = yNum + H_NUM;

        // Fundos: categorias a verde, fins de semana a cinzento
        fundoQuadriculado(xCat, y, CATEGORIAS.length * W_CAT, yBase - y, VERDE);
        for (let dia = 1; dia <= nDias; dia++) {
          const ds = fimDeSemana(dia);
          if (ds === 0 || ds === 6) fundoQuadriculado(xDias + (dia - 1) * W_DIA, y, W_DIA, yBase - y, ds === 0 ? DOMINGO : SABADO);
        }

        // Rótulos
        textoNaCelula('Nº', xNum, y, W_NUM, yBase - y, { fonte: 'Helvetica-Bold', tamanho: 7 });
        textoNaCelula('Nome', xNome, y, W_NOME, yBase - y, { fonte: 'Helvetica-Bold', tamanho: 8 });
        textoNaCelula('Nº total de faltas no ano letivo', xCat, y, CATEGORIAS.length * W_CAT, H_GRUPO, { tamanho: 5.8, cor: '#374151' });
        for (let dia = 1; dia <= nDias; dia++) {
          const x = xDias + (dia - 1) * W_DIA;
          textoVertical(NOMES_DIA[fimDeSemana(dia)], x, yRot, W_DIA, H_ROT, 5.3);
          textoNaCelula(String(dia), x, yNum, W_DIA, H_NUM, { tamanho: 6.5, fonte: 'Helvetica-Bold' });
        }
        CATEGORIAS.forEach((c, i) => textoVertical(c.titulo, xCat + i * W_CAT, yRot, W_CAT, H_ROT + H_NUM, 6));
        extras.forEach((t, i) => textoVertical(t, xFim + i * W_FIM, yRot, W_FIM, H_ROT + H_NUM, 6));

        // Grelha do cabeçalho
        linhaH(esq, xDir, y, 0.8);
        linhaH(xCat, xFim, yRot);
        linhaH(xDias, xCat, yNum);
        linhaH(esq, xDir, yBase, 1.2);
        [xNum, xNome, xDias, xCat, xFim, xDir].forEach((x) => linhaV(x, y, yBase, 0.8));
        for (let dia = 1; dia < nDias; dia++) linhaV(xDias + dia * W_DIA, y, yBase);
        for (let i = 1; i < CATEGORIAS.length; i++) linhaV(xCat + i * W_CAT, yRot, yBase);
        for (let i = 1; i < extras.length; i++) linhaV(xFim + i * W_FIM, y, yBase);
        return yBase;
      }

      let y = cabecalho();
      let yTopo = y;
      if (!linhas.length) {
        doc.fillColor(CINZA).font('Helvetica-Oblique').fontSize(9).text('Sem professores para os filtros escolhidos.', esq + 4, y + 8);
      }
      linhas.forEach((p, i) => {
        if (y + ALT_LINHA > rodapeY() - 6) {
          doc.addPage();
          y = cabecalho();
          yTopo = y;
        }
        const d = dados.get(p.id) || { dias: new Map(), cat: {} };
        // Fundos da linha
        fundoQuadriculado(xCat, y, CATEGORIAS.length * W_CAT, ALT_LINHA, VERDE);
        for (let dia = 1; dia <= nDias; dia++) {
          const ds = fimDeSemana(dia);
          if (ds === 0 || ds === 6) fundoQuadriculado(xDias + (dia - 1) * W_DIA, y, W_DIA, ALT_LINHA, ds === 0 ? DOMINGO : SABADO);
        }
        // Conteúdo
        textoNaCelula(String(i + 1), xNum, y, W_NUM, ALT_LINHA, { tamanho: 6.5 });
        textoNaCelula(p.nome + (p.ativo ? '' : ' (inativo)'), xNome, y, W_NOME, ALT_LINHA, { tamanho: 7.2, align: 'left', min: 5.5 });
        d.dias.forEach((n, dia) => textoNaCelula(String(n), xDias + (dia - 1) * W_DIA, y, W_DIA, ALT_LINHA, { tamanho: 7 }));
        CATEGORIAS.forEach((c, k) => {
          if (d.cat[c.chave]) textoNaCelula(`${d.cat[c.chave]}t`, xCat + k * W_CAT, y, W_CAT, ALT_LINHA, { tamanho: 7 });
        });
        // Total tempos: as faltas que descontam (não justificadas + licença disciplinar); Total geral: em dias (5 tempos = 1 dia)
        const descontam = (d.cat.naoJustificada || 0) + (d.cat.disciplinar || 0);
        if (descontam) textoNaCelula(`${descontam}t`, xFim + 2 * W_FIM, y, W_FIM, ALT_LINHA, { tamanho: 7, fonte: 'Helvetica-Bold' });
        if (diasDeFalta(descontam)) textoNaCelula(`${diasDeFalta(descontam)}d`, xFim + 3 * W_FIM, y, W_FIM, ALT_LINHA, { tamanho: 7, fonte: 'Helvetica-Bold', cor: '#b91c1c' });

        // Grelha da linha
        // A linha de cima é redesenhada: o fundo desta linha tapava metade da linha anterior
        linhaH(esq, xDir, y, y === yTopo ? 1.2 : 0.5);
        linhaH(esq, xDir, y + ALT_LINHA, 0.5);
        [xNum, xNome, xDias, xCat, xFim, xDir].forEach((x) => linhaV(x, y, y + ALT_LINHA, 0.8));
        for (let dia = 1; dia < nDias; dia++) linhaV(xDias + dia * W_DIA, y, y + ALT_LINHA, 0.5);
        for (let k = 1; k < CATEGORIAS.length; k++) linhaV(xCat + k * W_CAT, y, y + ALT_LINHA, 0.5);
        for (let k = 1; k < extras.length; k++) linhaV(xFim + k * W_FIM, y, y + ALT_LINHA, 0.5);
        y += ALT_LINHA;
      });

      // Versão final: assinaturas no fim de cada mapa
      if (FINAL) {
        let yA = y + 34;
        if (yA + 20 > rodapeY() - 4) { doc.addPage(); yA = doc.page.margins.top + 40; }
        const wA = 190;
        [[esq + 40, 'Os Serviços Administrativos'], [xDir - 40 - wA, 'O(A) Diretor(a)']].forEach(([x, rotulo]) => {
          doc.moveTo(x, yA).lineTo(x + wA, yA).strokeColor(CINZA).lineWidth(0.6).stroke();
          doc.fillColor(CINZA).font('Helvetica').fontSize(8).text(rotulo, x, yA + 4, { width: wA, align: 'center', lineBreak: false });
        });
      }
    });

    // Rodapé (legenda e páginas) e marca de água na versão provisória
    const paginas = doc.bufferedPageRange();
    for (let i = 0; i < paginas.count; i++) {
      doc.switchToPage(i);
      if (!FINAL) {
        const cy = doc.page.height / 2;
        doc.save();
        doc.rotate(-25, { origin: [doc.page.width / 2, cy] });
        doc.fillColor('#dc2626').fillOpacity(0.06).font('Helvetica-Bold').fontSize(110)
          .text('PROVISÓRIO', 0, cy - 55, { width: doc.page.width, align: 'center', lineBreak: false });
        doc.restore();
      }
      // O rodapé fica dentro da margem de baixo: sem margem, o pdfkit não o ignora
      const margemBaixo = doc.page.margins.bottom;
      const yRodape = rodapeY();
      doc.page.margins.bottom = 0;
      doc.fillColor(CINZA).fillOpacity(1).font('Helvetica').fontSize(6.5)
        .text(`Nos dias: nº de tempos de falta. t = tempos; d = dias (5 tempos = 1 dia). Totais do ano letivo até ao fim do mês. Total tempos = não justificadas + licença disciplinar. Atrasos não incluídos.`,
          esq, yRodape, { width: largura * 0.72, lineBreak: false })
        .text(`Emitido em ${EMITIDO} · ${MARCA.nome} · Página ${i + 1} de ${paginas.count}`, esq + largura * 0.72, yRodape, { width: largura * 0.28, align: 'right', lineBreak: false });
      doc.page.margins.bottom = margemBaixo;
    }

    doc.end();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
