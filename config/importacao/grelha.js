// Horário em grelha, por professor (PDF ou Excel): horas nas linhas, dias nas colunas e,
// em cada célula, "10º ASBD1 - ICS - S19" (turma - disciplina - sala).
// Converte a grelha nas mesmas linhas da importação em lista { turma, dia, inicio, fim, disciplina, professor, sala }.
const ExcelJS = require('exceljs');
const { chave, limpo } = require('./comum');

const DIAS = { 2: 'segunda', 3: 'terca', 4: 'quarta', 5: 'quinta', 6: 'sexta' };
const NOMES_DIA = { segunda: 'Segunda', terca: 'Terça', quarta: 'Quarta', quinta: 'Quinta', sexta: 'Sexta' };
const INICIO_TARDE = '13:00';
// Até 15 min entre tempos é a mudança de sala (a aula continua); 20 min ou mais é um intervalo (ex: 10:20–10:40)
const SALTO_MAXIMO = 15;

const p2 = (n) => String(n).padStart(2, '0');
const minutos = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));

// "2ª Feira", "Segunda-feira", "Seg", "3ª" -> "segunda", "terca", ...
function diaDoCabecalho(texto) {
  const k = chave(texto).replace(/\s+/g, ' ').trim();
  const num = /^([2-6])\s*(?:a|ª|º|o)?\.?\s*(?:-?\s*feira)?$/.exec(k);
  if (num) return DIAS[num[1]];
  const m = /^(segunda|terca|quarta|quinta|sexta)(?:\s*-?\s*feira)?$/.exec(k) || /^(seg|ter|qua|qui|sex)\.?$/.exec(k);
  if (!m) return null;
  return Object.values(DIAS).find((d) => d.startsWith(m[1].slice(0, 3)));
}

// "7:30-8:20", "07h30 – 08h20" -> { inicio: "07:30", fim: "08:20" }
function horasDoRotulo(texto) {
  const m = /^(\d{1,2})\s*[:hH.]\s*(\d{2})\s*(?:-|–|—|a|às|as)\s*(\d{1,2})\s*[:hH.]\s*(\d{2})$/.exec(limpo(texto));
  if (!m || Number(m[1]) > 23 || Number(m[3]) > 23) return null;
  const inicio = `${p2(Number(m[1]))}:${m[2]}`;
  const fim = `${p2(Number(m[3]))}:${m[4]}`;
  return fim > inicio ? { inicio, fim } : null;
}

// "11º ASBD1 - IR/MMSI - S19" -> { turma: "11º ASBD1", disciplina: "IR/MMSI", sala: "S19" }; outra coisa -> null
function aulaDaCelula(texto) {
  const t = limpo(texto).replace(/\s*[–—]\s*/g, ' - ');
  const partes = t.split(/\s+-\s+/).map((p) => p.trim()).filter(Boolean);
  if (partes.length < 2 || partes.length > 3) return null;
  if (!/^\d{1,2}\s*(?:º|°|ª|o|\.º)?\s*\S+/i.test(partes[0])) return null; // a turma começa pelo ano
  return { turma: partes[0], disciplina: partes[1], sala: partes[2] || '' };
}

// Nome do professor no cabeçalho: o texto a seguir a "Professor" (na mesma linha ou numa vizinha)
function professorDoCabecalho(celulas) {
  const rotulo = celulas.find((c) => /^professor(?:\(a\))?\s*:?$/i.test(limpo(c.texto)) || /^professor(?:\(a\))?\s*:\s*\S/i.test(limpo(c.texto)));
  if (!rotulo) return '';
  const emLinha = /^professor(?:\(a\))?\s*:\s*(.+)$/i.exec(limpo(rotulo.texto));
  if (emLinha) return emLinha[1];
  const pareceNome = (t) => /^[A-Za-zÀ-ÿ'’-]+(?:\s+[A-Za-zÀ-ÿ'’-]+)+$/.test(t) && !/hor[aá]rio|professor|ano letivo|carga|per[ií]odo/i.test(t);
  const candidatos = celulas
    .filter((c) => c !== rotulo && c.x > rotulo.x && Math.abs(c.y - rotulo.y) <= rotulo.altura * 2.5 && pareceNome(limpo(c.texto)))
    .sort((a, b) => Math.abs(a.y - rotulo.y) - Math.abs(b.y - rotulo.y));
  return candidatos.length ? limpo(candidatos[0].texto) : '';
}

// Grelha (células com posição) -> linhas da importação. `celulas`: [{ texto, x, y, altura }], com y a crescer para baixo.
function interpretarGrelha(celulas, { pagina = 1 } = {}) {
  const cabecalhos = celulas.map((c) => ({ ...c, dia: diaDoCabecalho(c.texto) })).filter((c) => c.dia);
  const rotulos = celulas.map((c) => ({ ...c, horas: horasDoRotulo(c.texto) })).filter((c) => c.horas);
  // Linha dos dias: a que tem mais dias diferentes
  const porLinha = new Map();
  cabecalhos.forEach((c) => {
    const k = [...porLinha.keys()].find((y) => Math.abs(y - c.y) <= c.altura) ?? c.y;
    porLinha.set(k, [...(porLinha.get(k) || []), c]);
  });
  const linhaDias = [...porLinha.values()].sort((a, b) => new Set(b.map((c) => c.dia)).size - new Set(a.map((c) => c.dia)).size)[0] || [];
  const dias = [...new Map(linhaDias.map((c) => [c.dia, c])).values()].sort((a, b) => a.x - b.x);
  if (dias.length < 2 || rotulos.length < 2) return null;

  // Colunas: cada célula vai para o dia mais próximo; linhas: para a hora mais próxima
  rotulos.sort((a, b) => a.y - b.y);
  const xHoras = Math.max(...rotulos.map((r) => r.x));
  const meio = (a, b) => (a + b) / 2;
  const limitesDia = dias.map((d, i) => ({
    dia: d.dia,
    de: i ? meio(dias[i - 1].x, d.x) : -Infinity,
    ate: i < dias.length - 1 ? meio(d.x, dias[i + 1].x) : Infinity
  }));
  const altura = Math.min(...rotulos.slice(1).map((r, i) => r.y - rotulos[i].y).filter((d) => d > 0), Infinity);
  const tolerancia = Number.isFinite(altura) ? altura * 0.75 : 20;

  const ocupadas = new Map(); // "dia|indiceHora" -> textos
  celulas.forEach((c) => {
    if (c.x <= xHoras || horasDoRotulo(c.texto) || diaDoCabecalho(c.texto)) return;
    const coluna = limitesDia.find((l) => c.x >= l.de && c.x < l.ate);
    let melhor = -1;
    rotulos.forEach((r, i) => {
      if (Math.abs(r.y - c.y) <= tolerancia && (melhor < 0 || Math.abs(r.y - c.y) < Math.abs(rotulos[melhor].y - c.y))) melhor = i;
    });
    if (!coluna || melhor < 0) return;
    const k = `${coluna.dia}|${melhor}`;
    ocupadas.set(k, [...(ocupadas.get(k) || []), c]);
  });

  const texto = (k) => (ocupadas.get(k) || []).sort((a, b) => a.y - b.y || a.x - b.x).map((c) => limpo(c.texto)).join(' ').trim();
  const linhas = [];
  const ignoradas = [];
  for (const { dia } of dias) {
    let atual = null;
    rotulos.forEach((r, i) => {
      const t = texto(`${dia}|${i}`);
      const aula = t ? aulaDaCelula(t) : null;
      if (t && !aula) ignoradas.push(`${t} (${NOMES_DIA[dia]} ${r.horas.inicio})`);
      // Mesma aula no tempo seguinte (sem intervalo grande nem mudança de turno): a aula continua
      const continua = aula && atual && chave(atual.texto) === chave(t)
        && minutos(r.horas.inicio) - minutos(atual.fim) <= SALTO_MAXIMO
        && (atual.inicio < INICIO_TARDE) === (r.horas.inicio < INICIO_TARDE);
      if (continua) { atual.fim = r.horas.fim; return; }
      if (atual) linhas.push(atual);
      atual = aula ? { ...aula, texto: t, dia, inicio: r.horas.inicio, fim: r.horas.fim } : null;
    });
    if (atual) linhas.push(atual);
  }
  return { linhas, ignoradas, professor: professorDoCabecalho(celulas), pagina };
}

// ---------- PDF ----------

async function celulasDoPdf(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0
  }).promise;
  const paginas = [];
  for (let n = 1; n <= Math.min(doc.numPages, 100); n++) {
    const pagina = await doc.getPage(n);
    const { height } = pagina.getViewport({ scale: 1 });
    const { items } = await pagina.getTextContent();
    // Junta pedaços de texto da mesma linha que estão colados (o PDF parte o texto em vários itens)
    const brutos = items
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({ texto: it.str, x: it.transform[4], fim: it.transform[4] + it.width, y: height - it.transform[5], altura: Math.abs(it.transform[3]) || it.height || 10 }))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const celulas = [];
    brutos.forEach((it) => {
      const ultima = celulas[celulas.length - 1];
      if (ultima && Math.abs(ultima.y - it.y) <= it.altura * 0.4 && it.x - ultima.fim <= it.altura * 0.6) {
        ultima.texto += (it.x - ultima.fim > it.altura * 0.15 ? ' ' : '') + it.texto;
        ultima.fim = it.x + (it.fim - it.x);
      } else celulas.push({ ...it });
    });
    // Posição de referência de cada célula: o centro horizontal
    paginas.push(celulas.map((c) => ({ texto: c.texto, x: (c.x + c.fim) / 2, y: c.y, altura: c.altura })));
  }
  await doc.destroy();
  return paginas;
}

// ---------- Excel ----------

async function celulasDoXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb.worksheets.map((folha) => {
    const celulas = [];
    folha.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        // Células unidas: o texto está na principal. Uma aula de 2 tempos unida na vertical conta em cada tempo;
        // na horizontal (ex: um título por cima de várias colunas) só conta uma vez
        if (cell.isMerged && cell.master !== cell && cell.master.col !== cell.col) return;
        const v = cell.isMerged ? cell.master.value : cell.value;
        const texto = v && typeof v === 'object'
          ? (Array.isArray(v.richText) ? v.richText.map((p) => p.text).join('') : (v.text ?? v.result ?? ''))
          : (v ?? '');
        if (limpo(texto)) celulas.push({ texto: String(texto), x: c * 10, y: r * 10, altura: 10 });
      });
    });
    return celulas;
  });
}

// Lê um horário em grelha: devolve { linhas, avisos, professores } ou { erro }; null se não for uma grelha
async function lerGrelha(ficheiro, { professor: professorEscolhido = '' } = {}) {
  const nome = String(ficheiro.originalname || '').toLowerCase();
  let paginas;
  if (nome.endsWith('.pdf')) {
    try {
      paginas = await celulasDoPdf(ficheiro.buffer);
    } catch (err) {
      return { erro: 'Não foi possível ler o PDF. Confirme que o ficheiro não está danificado nem protegido por palavra-passe.' };
    }
    if (!paginas.some((p) => p.length)) {
      return { erro: 'O PDF não tem texto (parece uma fotografia ou digitalização). Use o PDF exportado do Word/Excel, ou o ficheiro Excel.' };
    }
  } else if (nome.endsWith('.xlsx')) {
    paginas = await celulasDoXlsx(ficheiro.buffer);
  } else {
    return null;
  }

  const grelhas = paginas.map((celulas, i) => interpretarGrelha(celulas, { pagina: i + 1 })).filter(Boolean);
  if (!grelhas.length) {
    return nome.endsWith('.pdf')
      ? { erro: 'Não encontrei um horário no PDF: são precisos os dias (2ª Feira… 6ª Feira, ou Segunda… Sexta) numa linha e as horas (ex.: 7:30-8:20) numa coluna.' }
      : null; // Excel sem grelha: é o modelo em lista
  }

  const avisos = [];
  const professores = [];
  const linhas = [];
  grelhas.forEach((g) => {
    const professor = limpo(professorEscolhido) || g.professor;
    const onde = grelhas.length > 1 ? ` (página ${g.pagina})` : '';
    if (professor) professores.push(professor + onde);
    else avisos.push(`Não encontrei o nome do professor${onde}: escolha-o em "Professor do horário" e carregue o ficheiro outra vez.`);
    if (g.ignoradas.length) avisos.push(`Células que não são aulas, ignoradas${onde}: ${g.ignoradas.join('; ')}.`);
    g.linhas.forEach((l) => linhas.push({
      linha: linhas.length + 1,
      turma: l.turma,
      dia: NOMES_DIA[l.dia],
      inicio: l.inicio,
      fim: l.fim,
      disciplina: l.disciplina,
      professor,
      sala: l.sala
    }));
  });
  if (!linhas.length) return { erro: 'Encontrei a grelha do horário, mas nenhuma aula no formato "10º ASBD1 - ICS - S19" (turma - disciplina - sala).' };
  return { linhas, avisos, professores };
}

module.exports = { lerGrelha, interpretarGrelha, aulaDaCelula, horasDoRotulo, diaDoCabecalho };
