// Horário em grelha, por professor (PDF ou Excel): horas nas linhas, dias nas colunas e,
// em cada célula, "10º ASBD1 - ICS - S19" (turma - disciplina - sala).
// Uma página (ou folha) pode ter vários horários, um por professor (campo "Professor" no cabeçalho de cada um).
// Células que não são aulas (Coord, DT, Manutenção PC…) são "outras atividades": mostradas, mas não importadas.
// Converte a grelha nas mesmas linhas da importação em lista { turma, dia, inicio, fim, disciplina, professor, sala }.
const ExcelJS = require('exceljs');
const { MAX_LINHAS, chave, limpo } = require('./comum');
const { ehSala, normalizarSala } = require('../salas');
const { partesTurma, nomeTurma } = require('../ui');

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

// Separador entre turma, disciplina e sala: um hífen com espaço de pelo menos um dos lados
// ("A - B", "A -B", "A- B"); "Físico-Química" (sem espaços) não é cortado
const SEPARADOR = /\s+[-–—]\s*|\s*[-–—]\s+/;

// "11º ASBD1 - IR/MMSI - S19" -> { turma: "11º ASBD1", disciplina: "IR/MMSI", sala: "S19" }
// "11º ASBD1 -TIC - S19"      -> { turma: "11º ASBD1", disciplina: "TIC", sala: "S19" }
// "12º ASBD1 - S1B1"          -> { turma: "12º ASBD1", disciplina: "", sala: "S1B1" } (disciplina deduzida do cabeçalho)
// A sala reconhece-se pela forma (S19, S3B1, Sala 3), em qualquer posição depois da turma. Outra coisa -> null
function aulaDaCelula(texto) {
  const partes = limpo(texto).split(SEPARADOR).map((p) => p.trim()).filter(Boolean);
  if (partes.length < 2 || partes.length > 3) return null;
  if (!/^\d{1,2}\s*(?:º|°|ª|o|\.º)?\s*\S+/i.test(partes[0])) return null; // a turma começa pelo ano
  const [turma, ...resto] = partes;
  const salas = resto.filter(ehSala);
  const outras = resto.filter((p) => !ehSala(p));
  if (salas.length > 1 || outras.length > 1) return null;
  return { turma, disciplina: outras[0] || '', sala: salas.length ? normalizarSala(salas[0]) : '' };
}

// Tabela "Disciplinas | Nível | Turmas | (horas)" do cabeçalho de um horário:
//   "Desenvolvimento Aplicativo Web | 12º | ASBD1,ASBD2,ASBD3 | DAW - 150h"
// -> [{ disciplina: "DAW", nome: "Desenvolvimento Aplicativo Web", turmas: ["12º ASBD1", "12º ASBD2", "12º ASBD3"] }]
// A sigla vem da coluna das horas ("GR - 60h;Pro - 60h" -> "GR/Pro"); sem ela usa-se o nome.
// Serve para as células que só têm turma e sala ("12º ASBD1 - S1B1").
function disciplinasDoCabecalho(celulas, yGrelha) {
  const rotulo = (re) => celulas.find((c) => re.test(limpo(c.texto)) && c.y < yGrelha);
  const titulo = rotulo(/^disciplinas?$/i);
  const nivel = rotulo(/^n[ií]vel$/i);
  if (!titulo || !nivel) return [];
  const linhas = [];
  celulas
    .filter((c) => c.y > titulo.y + titulo.altura * 0.5 && c.y < yGrelha - titulo.altura * 0.5)
    .sort((a, b) => a.y - b.y)
    .forEach((c) => {
      const linha = linhas.find((l) => Math.abs(l.y - c.y) <= c.altura * 0.6);
      if (linha) linha.celulas.push(c); else linhas.push({ y: c.y, celulas: [c] });
    });
  const limiteNome = (titulo.x + nivel.x) / 2;
  return linhas.map(({ celulas: cs }) => {
    let nome = '';
    let ano = null;
    let turmas = [];
    let siglas = [];
    cs.sort((a, b) => a.x - b.x).forEach((c) => {
      const t = limpo(c.texto);
      if (/\d+\s*h\b/i.test(t)) {
        siglas = t.split(';').map((p) => (/^(.+?)\s*-\s*\d+\s*h/i.exec(p.trim()) || [])[1]).filter(Boolean).map((s) => s.trim());
      } else if (/^\d{1,2}\s*(?:º|°|ª|o)?\s*(?:ano)?$/i.test(t)) {
        ano = t.match(/\d{1,2}/)[0];
      } else if (c.x < limiteNome) {
        nome = nome ? `${nome} ${t}` : t;
      } else {
        turmas = t.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
      }
    });
    const disciplina = siglas.length ? siglas.join('/') : nome;
    return {
      disciplina,
      nome,
      turmas: turmas.map((t) => (/^\d/.test(t) ? t : ano ? nomeTurma(ano, t) : t)).map(chave)
    };
  }).filter((d) => d.disciplina);
}

// Turma escrita na célula -> chave comparável com as do cabeçalho ("12ºASBD1" == "12º ASBD1")
function chaveTurmaCelula(turma) {
  const { ano, letra } = partesTurma(String(turma).replace(/\.º|º\.|ª/g, 'º'));
  return chave(ano ? nomeTurma(ano, letra) : turma);
}

// Célula com o rótulo "Professor" (ou "Professor: Nome") do cabeçalho de um horário
const ehRotuloProfessor = (c) => /^professor(?:\(a\))?\s*:?$/i.test(limpo(c.texto)) || /^professor(?:\(a\))?\s*:\s*\S/i.test(limpo(c.texto));

// Vários horários na mesma página/folha: corta-a por cada rótulo "Professor".
// O corte fica umas linhas acima do rótulo, para o título ("Escola…", "Horário do(a) Professor(a)") ir com o seu horário.
function separarHorarios(celulas) {
  const rotulos = celulas.filter(ehRotuloProfessor).sort((a, b) => a.y - b.y);
  if (rotulos.length < 2) return [celulas];
  const cortes = rotulos.map((r, i) => (i ? r.y - r.altura * 2.5 : -Infinity));
  return cortes
    .map((de, i) => celulas.filter((c) => c.y >= de && (i === cortes.length - 1 || c.y < cortes[i + 1])))
    .filter((bloco) => bloco.length);
}

// Nome do professor no cabeçalho: o texto a seguir a "Professor" (na mesma linha ou numa vizinha)
function professorDoCabecalho(celulas) {
  const rotulo = celulas.find(ehRotuloProfessor);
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
  const outras = []; // { texto, dia, inicio, fim }: Coord, DT, Manutenção PC…
  for (const { dia } of dias) {
    let atual = null;
    const fechar = () => { if (atual) (atual.aula ? linhas : outras).push(atual); };
    rotulos.forEach((r, i) => {
      const t = texto(`${dia}|${i}`);
      const aula = t ? aulaDaCelula(t) : null;
      // Mesma aula (ou atividade) no tempo seguinte, sem intervalo grande nem mudança de turno: continua
      const continua = t && atual && chave(atual.texto) === chave(t)
        && minutos(r.horas.inicio) - minutos(atual.fim) <= SALTO_MAXIMO
        && (atual.inicio < INICIO_TARDE) === (r.horas.inicio < INICIO_TARDE);
      if (continua) { atual.fim = r.horas.fim; return; }
      fechar();
      atual = t ? { ...(aula || {}), aula: Boolean(aula), texto: t, dia, inicio: r.horas.inicio, fim: r.horas.fim } : null;
    });
    fechar();
  }

  // Aulas sem disciplina na célula ("12º ASBD1 - S1B1"): a disciplina do cabeçalho que tem essa turma,
  // ou a única disciplina do professor
  const disciplinas = disciplinasDoCabecalho(celulas, Math.min(...dias.map((d) => d.y)));
  linhas.forEach((l) => {
    if (l.disciplina) return;
    const daTurma = disciplinas.filter((d) => d.turmas.includes(chaveTurmaCelula(l.turma)));
    const escolhida = daTurma.length === 1 ? daTurma[0] : disciplinas.length === 1 ? disciplinas[0] : null;
    if (escolhida) { l.disciplina = escolhida.disciplina; l.deduzida = true; }
  });

  const tempos = rotulos.map((r) => r.horas);
  return { linhas, outras, tempos, disciplinas, professor: professorDoCabecalho(celulas), pagina };
}

// Número de tempos (linhas da grelha) entre o início e o fim de uma aula
const temposEntre = (tempos, inicio, fim) => tempos.filter((t) => t.inicio >= inicio && t.fim <= fim).length || 1;

// Tempos do dia tal como estão no ficheiro (linhas de horas da grelha), com os intervalos:
// um salto de 20 min ou mais no mesmo turno (ex.: 10:20–10:40) é um intervalo; o almoço (mudança de turno) não conta
function temposDoFicheiro(grelhas) {
  const porInicio = new Map();
  grelhas.forEach((g) => g.tempos.forEach((t) => porInicio.set(t.inicio, t)));
  const aulas = [...porInicio.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
  const tempos = [];
  aulas.forEach((t, i) => {
    const ant = aulas[i - 1];
    if (ant && minutos(t.inicio) - minutos(ant.fim) > SALTO_MAXIMO && (ant.inicio < INICIO_TARDE) === (t.inicio < INICIO_TARDE)) {
      tempos.push({ inicio: ant.fim, fim: t.inicio, intervalo: true });
    }
    tempos.push({ inicio: t.inicio, fim: t.fim });
  });
  return tempos;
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
      .sort((a, b) => a.y - b.y);
    // Agrupa por linha (o y pode variar umas décimas na mesma linha) e ordena cada linha da esquerda para a direita;
    // sem isto, "13:00-13:50" podia vir depois da célula ao lado e ser colado a ela
    const linhasTexto = [];
    brutos.forEach((it) => {
      const linha = linhasTexto[linhasTexto.length - 1];
      if (linha && Math.abs(linha[0].y - it.y) <= it.altura * 0.4) linha.push(it);
      else linhasTexto.push([it]);
    });
    const celulas = [];
    linhasTexto.flatMap((l) => l.sort((a, b) => a.x - b.x)).forEach((it) => {
      const ultima = celulas[celulas.length - 1];
      const distancia = ultima ? it.x - ultima.fim : Infinity;
      // Só junta pedaços realmente seguidos (sem sobreposição grande nem espaço de outra coluna)
      if (ultima && Math.abs(ultima.y - it.y) <= it.altura * 0.4 && distancia >= -it.altura * 0.3 && distancia <= it.altura * 0.6) {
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

// Grelhas de um ficheiro: { grelhas, paginas } ou { erro }; null se não for PDF/Excel em grelha
async function grelhasDoFicheiro(ficheiro) {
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

  const grelhas = paginas
    .flatMap((celulas, i) => separarHorarios(celulas).map((bloco) => interpretarGrelha(bloco, { pagina: i + 1 })))
    .filter(Boolean);
  if (!grelhas.length) {
    return nome.endsWith('.pdf')
      ? { erro: 'Não encontrei um horário no PDF: são precisos os dias (2ª Feira… 6ª Feira, ou Segunda… Sexta) numa linha e as horas (ex.: 7:30-8:20) numa coluna.' }
      : null; // Excel sem grelha: é o modelo em lista
  }
  return { grelhas, paginas: paginas.length };
}

// Lê um ou vários horários em grelha (PDF/Excel) e junta-os: devolve { linhas, avisos, professores, tempos } ou { erro };
// null se for um único Excel que não está em grelha (é o modelo em lista)
async function lerGrelha(ficheiros, { professor: professorEscolhido = '' } = {}) {
  const lista = Array.isArray(ficheiros) ? ficheiros : [ficheiros];
  const varios = lista.length > 1;
  const avisos = [];
  const grelhas = []; // cada uma com { ficheiro, multiplasPaginas }
  let primeiroErro = null;
  for (const ficheiro of lista) {
    const r = await grelhasDoFicheiro(ficheiro);
    if (!varios && (!r || r.erro)) return r;
    if (!r || r.erro) {
      // Com vários ficheiros, um ficheiro mau não estraga os outros: fica de fora, com aviso
      const motivo = r ? r.erro : 'não é um horário em grelha (use um ficheiro de cada vez para o modelo em lista).';
      avisos.push(`${ficheiro.originalname}: ficou de fora — ${motivo}`);
      primeiroErro = primeiroErro || `${ficheiro.originalname}: ${motivo}`;
      continue;
    }
    r.grelhas.forEach((g) => grelhas.push({ ...g, ficheiro: ficheiro.originalname, multiplasPaginas: r.paginas > 1 }));
  }
  if (!grelhas.length) return { erro: primeiroErro || 'Não encontrei nenhum horário nos ficheiros.' };

  const professores = []; // { nome, ficheiro, pagina, aulas, tempos, outras: ['Coord (Quarta 10:40–12:30)', …] }
  const linhas = [];
  const escolhido = limpo(professorEscolhido);
  grelhas.forEach((g) => {
    // O professor escolhido no formulário só manda quando há um único horário;
    // com vários, só preenche os horários sem nome
    const professor = (grelhas.length === 1 && escolhido) || g.professor || escolhido;
    const partes = [varios && g.ficheiro, g.multiplasPaginas && `página ${g.pagina}`].filter(Boolean);
    const onde = partes.length ? ` (${partes.join(', ')})` : '';
    if (!professor) avisos.push(`Não encontrei o nome do professor de um horário${onde}: escolha-o em "Professor do horário" e carregue o ficheiro outra vez.`);
    professores.push({
      nome: professor || '(sem nome)',
      ficheiro: varios ? g.ficheiro : '',
      pagina: g.pagina,
      aulas: g.linhas.length,
      tempos: g.linhas.reduce((n, l) => n + temposEntre(g.tempos, l.inicio, l.fim), 0),
      outras: g.outras.map((o) => `${o.texto} (${NOMES_DIA[o.dia]} ${o.inicio}–${o.fim})`)
    });
    // Células só com turma e sala: disciplina deduzida do cabeçalho, ou em falta
    const deduzidas = g.linhas.filter((l) => l.deduzida);
    const semDisciplina = g.linhas.filter((l) => !l.disciplina);
    const quem = professor || 'um horário sem nome';
    if (deduzidas.length) {
      const nomes = [...new Set(deduzidas.map((l) => l.disciplina))].join(', ');
      avisos.push(`${quem}${onde}: ${deduzidas.length} aula(s) só com turma e sala; a disciplina (${nomes}) foi tirada da tabela "Disciplinas" do cabeçalho.`);
    }
    if (semDisciplina.length) {
      avisos.push(`${quem}${onde}: ${semDisciplina.length} aula(s) sem disciplina (ex.: "${semDisciplina[0].texto}") e não foi possível deduzi-la do cabeçalho. Escreva a disciplina na célula (turma - disciplina - sala).`);
    }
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
  if (linhas.length > MAX_LINHAS) return { erro: `Os ficheiros têm ${linhas.length} aulas; o máximo por importação é ${MAX_LINHAS}. Importe-os em várias vezes.` };
  return { linhas, avisos, professores, tempos: temposDoFicheiro(grelhas) };
}

module.exports = { lerGrelha, interpretarGrelha, separarHorarios, celulasDoPdf, aulaDaCelula, horasDoRotulo, diaDoCabecalho };
