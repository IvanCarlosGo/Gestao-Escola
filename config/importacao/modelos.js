// Ficheiros-modelo (.xlsx) para importar professores e horários, já com as listas da escola
const ExcelJS = require('exceljs');
const { DIAS_SEMANA, letivos, temposDaEscola } = require('../horarioSlots');
const { catalogoEscola } = require('./comum');
const { COR_PADRAO } = require('../cores');
const { MARCA } = require('../marca');
const { pool } = require('../db');

const LINHAS_COM_LISTAS = 1000;

function estilizarCabecalho(folha, cor) {
  const argb = `FF${cor.replace('#', '')}`;
  const linha = folha.getRow(1);
  linha.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  linha.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
  linha.height = 22;
  linha.alignment = { vertical: 'middle' };
  folha.views = [{ state: 'frozen', ySplit: 1 }];
}

function folhaInstrucoes(wb, titulo, linhas) {
  const f = wb.addWorksheet('Instruções');
  f.columns = [{ width: 110 }];
  f.addRow([titulo]).font = { bold: true, size: 14 };
  f.addRow([]);
  linhas.forEach((t) => {
    const r = f.addRow([t]);
    r.alignment = { wrapText: true };
    if (t.startsWith('•') === false && t.endsWith(':')) r.font = { bold: true };
  });
  return f;
}

// Folha "Listas" com os nomes atuais da escola; devolve o intervalo de cada coluna para as listas pendentes
function folhaListas(wb, colunas) {
  const f = wb.addWorksheet('Listas');
  const intervalos = {};
  colunas.forEach(({ titulo, valores }, i) => {
    const letra = String.fromCharCode(65 + i);
    f.getColumn(i + 1).width = 34;
    f.getCell(`${letra}1`).value = titulo;
    valores.forEach((v, j) => { f.getCell(`${letra}${j + 2}`).value = v; });
    if (valores.length) intervalos[titulo] = `Listas!$${letra}$2:$${letra}$${valores.length + 1}`;
  });
  estilizarCabecalho(f, '#6B7280');
  return intervalos;
}

// Lista pendente numa coluna; "livre" permite escrever valores fora da lista (ex.: uma turma nova)
function listaPendente(folha, coluna, formula, { livre = false, titulo = '', erro = '' } = {}) {
  folha.dataValidations.add(`${coluna}2:${coluna}${LINHAS_COM_LISTAS}`, {
    type: 'list',
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: !livre,
    errorStyle: 'stop',
    errorTitle: titulo,
    error: erro
  });
}

// ---------- Modelo de horários em grelha (um bloco por professor, como o horário impresso da escola) ----------

const COLUNAS_GRELHA = ['Horas', '2ª Feira', '3ª Feira', '4ª Feira', '5ª Feira', '6ª Feira'];
const LINHAS_DISCIPLINAS = 3;
const MAX_BLOCOS = 300;
const semZero = (h) => h.replace(/^0/, ''); // "07:30" -> "7:30", como no horário impresso
const borda = { style: 'thin', color: { argb: 'FF1D4ED8' } };
const bordas = { top: borda, left: borda, bottom: borda, right: borda };
const preencher = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

// Escreve um bloco a partir da linha `r` e devolve a linha seguinte livre
function blocoHorario(f, r, { escola, professor, anoLetivo, tempos }) {
  const unir = (linha, de, ate) => f.mergeCells(linha, de, linha, ate);
  const celula = (linha, col, valor, estilo = {}) => {
    const c = f.getCell(linha, col);
    c.value = valor;
    Object.assign(c, estilo);
    return c;
  };
  const negrito = { font: { bold: true } };

  unir(r, 1, 6); celula(r, 1, escola, { font: { bold: true, size: 13 }, alignment: { horizontal: 'center' } });
  unir(r + 1, 1, 6); celula(r + 1, 1, 'Horário do(a) Professor(a)', { font: { bold: true, size: 10 }, alignment: { horizontal: 'center' } });

  // Cabeçalho do professor (o nome é o único campo obrigatório: é por ele que o horário é atribuído)
  let l = r + 2;
  celula(l, 1, 'Professor', negrito);
  unir(l, 2, 4); celula(l, 2, professor || '', { font: { bold: true }, alignment: { horizontal: 'center' }, fill: preencher('FFFEF9C3') });
  celula(l, 5, 'Ano letivo', negrito); celula(l, 6, anoLetivo, negrito);
  l++;
  celula(l, 1, 'Carga letiva', negrito); celula(l, 4, 'Período:', negrito); celula(l, 5, 'Carga não letiva', negrito);
  l++;
  unir(l, 1, 2); celula(l, 1, 'Redução da Carga Horária', negrito); celula(l, 5, 'Coordenação', negrito);
  l++;
  unir(l, 1, 6); celula(l, 1, 'Outras atribuições', { font: { bold: true }, alignment: { horizontal: 'center' } });
  l++;
  unir(l, 1, 2); celula(l, 1, 'Coordenador(a)', negrito); unir(l, 3, 6);
  l++;
  unir(l, 1, 2); celula(l, 1, 'Diretor(a) de turma:', negrito);
  l++;
  unir(l, 1, 3); celula(l, 1, 'Disciplinas', { font: { bold: true }, alignment: { horizontal: 'center' } });
  celula(l, 4, 'Nível', negrito); celula(l, 5, 'Turmas', negrito);
  l++;
  for (let i = 0; i < LINHAS_DISCIPLINAS; i++, l++) unir(l, 1, 3);
  for (let linha = r + 2; linha < l; linha++) for (let c = 1; c <= 6; c++) f.getCell(linha, c).border = bordas;

  // Grelha: horas nas linhas, dias nas colunas
  COLUNAS_GRELHA.forEach((t, i) => celula(l, i + 1, t, {
    font: { bold: true, color: { argb: 'FF1E3A8A' } }, alignment: { horizontal: 'center' }, fill: preencher('FFFFCC99'), border: bordas
  }));
  l++;
  tempos.forEach((t) => {
    if (t.intervalo) {
      unir(l, 1, 6);
      celula(l, 1, '', { fill: preencher('FF86D67A'), border: bordas });
      f.getRow(l).height = 8;
    } else {
      celula(l, 1, `${semZero(t.inicio)}-${semZero(t.fim)}`, { font: { bold: true, size: 9 }, alignment: { horizontal: 'center' }, fill: preencher('FFCCFFFF'), border: bordas });
      for (let c = 2; c <= 6; c++) celula(l, c, null, { font: { size: 9 }, alignment: { horizontal: 'center', shrinkToFit: true }, border: bordas });
    }
    l++;
  });
  unir(l, 1, 6);
  celula(l, 1, 'Observações:', { font: { bold: true }, alignment: { vertical: 'top' }, border: bordas });
  f.getRow(l).height = 30;
  return l + 3; // duas linhas em branco entre horários
}

async function gerarModeloGrelha(escolaId, corEscola) {
  const cat = await catalogoEscola(escolaId);
  const tempos = await temposDaEscola(escolaId);
  const [[escola]] = await pool.query('SELECT nome FROM escolas WHERE id = ?', [escolaId]);
  const ordenar = (arr) => [...arr].sort((a, b) => a.localeCompare(b, 'pt'));
  const agora = new Date();
  const ano = agora.getMonth() >= 6 ? agora.getFullYear() : agora.getFullYear() - 1; // o ano letivo começa no verão
  const anoLetivo = `${ano}/${ano + 1}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = MARCA.nome;
  const f = wb.addWorksheet('Horários', { pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  f.columns = [{ width: 13 }, { width: 24 }, { width: 24 }, { width: 24 }, { width: 24 }, { width: 24 }];

  // Um bloco por professor ativo (com o nome já escrito); sem professores, 3 blocos em branco
  const nomes = ordenar(cat.professores.map((p) => p.nome)).slice(0, MAX_BLOCOS);
  let linha = 1;
  (nomes.length ? nomes : ['', '', '']).forEach((professor) => {
    linha = blocoHorario(f, linha, { escola: escola ? escola.nome : '', professor, anoLetivo, tempos });
  });

  folhaInstrucoes(wb, 'Importar horários (um horário por professor)', [
    'Preencha a folha "Horários": cada bloco é o horário de um professor, igual ao horário impresso da escola.',
    nomes.length
      ? 'Já há um bloco para cada professor da escola. Para mais professores, copie um bloco inteiro (do título às Observações) para baixo.'
      : 'Escreva o nome do professor no campo "Professor" de cada bloco. Para mais professores, copie um bloco inteiro (do título às Observações) para baixo.',
    '',
    'Em cada aula escreva: turma - disciplina - sala',
    '• Exemplo: 10º ASBD1 - ICS - S19 (a sala é opcional: 10º ASBD1 - ICS).',
    '• Uma aula de 2 tempos: escreva o mesmo texto nos 2 tempos seguidos.',
    '• Coord, DT, Manutenção PC e outras notas podem ficar no horário: aparecem na pré-visualização, mas não são importadas como aulas.',
    '',
    'Regras:',
    '• O nome do professor é obrigatório (campo "Professor"). Os outros campos do cabeçalho são só informativos.',
    '• Não altere as horas nem os dias da grelha: as horas são os tempos da escola (Definições).',
    `• Tempos da escola: ${letivos(tempos).map((t) => `${t.inicio}–${t.fim}`).join(', ')}.`,
    '• Também pode carregar o PDF deste horário (exportado do Excel/Word); fotografias e digitalizações não servem.',
    '',
    'Dicas:',
    '• Veja na folha "Listas" os nomes das turmas e disciplinas que já existem na escola.',
    '• Professores, turmas e disciplinas que ainda não existem podem ser criados durante a importação.',
    '• Antes de gravar, o site mostra uma pré-visualização com as aulas de cada professor e os erros encontrados.'
  ]);
  folhaListas(wb, [
    { titulo: 'Turmas da escola', valores: ordenar(cat.turmas.map((t) => t.nome)) },
    { titulo: 'Disciplinas da escola', valores: ordenar(cat.disciplinas.map((d) => d.nome)) }
  ]);
  return wb;
}

async function gerarModelo(escolaId, tipo, corEscola) {
  if (tipo === 'horarios') return gerarModeloGrelha(escolaId, corEscola);
  const cor = corEscola || COR_PADRAO;
  const cat = await catalogoEscola(escolaId);
  const SLOTS_LETIVOS = letivos(await temposDaEscola(escolaId));
  const ordenar = (arr) => [...arr].sort((a, b) => a.localeCompare(b, 'pt'));
  const wb = new ExcelJS.Workbook();
  wb.creator = MARCA.nome;

  if (tipo === 'professores') {
    const f = wb.addWorksheet('Professores');
    f.columns = [
      { header: 'Nome *', key: 'nome', width: 34 },
      { header: 'Email', key: 'email', width: 32 },
      { header: 'Telefone', key: 'telefone', width: 16 },
      { header: 'Disciplinas', key: 'disciplinas', width: 38 },
      { header: 'Turmas', key: 'turmas', width: 30 }
    ];
    estilizarCabecalho(f, cor);
    f.getColumn('telefone').numFmt = '@';

    folhaInstrucoes(wb, 'Importar professores', [
      'Preencha a folha "Professores": uma linha por professor. Só o nome é obrigatório.',
      '',
      'Colunas:',
      '• Nome — nome completo do professor.',
      '• Email e Telefone — opcionais.',
      '• Disciplinas — uma ou mais, separadas por vírgulas. Ex.: Matemática, Física',
      '• Turmas — uma ou mais, separadas por vírgulas. Ex.: 10ºA, 10ºB, 11º ASIBD1',
      '',
      'Dicas:',
      '• Veja na folha "Listas" os nomes das disciplinas e turmas que já existem na escola.',
      '• Disciplinas e turmas que ainda não existem podem ser criadas automaticamente durante a importação.',
      '• Se um professor já existir (mesmo email, ou mesmo nome), não é duplicado: só lhe são acrescentadas as disciplinas e turmas novas.',
      '• Antes de gravar, o site mostra uma pré-visualização com os erros de cada linha.'
    ]);
    folhaListas(wb, [
      { titulo: 'Disciplinas da escola', valores: ordenar(cat.disciplinas.map((d) => d.nome)) },
      { titulo: 'Turmas da escola', valores: ordenar(cat.turmas.map((t) => t.nome)) }
    ]);
  } else {
    // Modelo em lista (uma linha por aula): continua a ser aceite na importação
    const f = wb.addWorksheet('Horários');
    f.columns = [
      { header: 'Turma *', key: 'turma', width: 16 },
      { header: 'Dia *', key: 'dia', width: 14 },
      { header: 'Início *', key: 'inicio', width: 10 },
      { header: 'Fim', key: 'fim', width: 10 },
      { header: 'Disciplina *', key: 'disciplina', width: 28 },
      { header: 'Professor *', key: 'professor', width: 32 },
      { header: 'Sala', key: 'sala', width: 14 }
    ];
    estilizarCabecalho(f, cor);
    f.getColumn('inicio').numFmt = '@';
    f.getColumn('fim').numFmt = '@';

    folhaInstrucoes(wb, 'Importar horários', [
      'Preencha a folha "Horários": uma linha por aula (um bloco, ou vários blocos seguidos).',
      '',
      'Colunas:',
      '• Turma — ex.: 10ºA ou 11º ASIBD1.',
      '• Dia — Segunda a Sexta (escolha na lista).',
      `• Início — hora de início, ex.: 07:30. Blocos da escola: ${SLOTS_LETIVOS.map((s) => `${s.inicio}–${s.fim}`).join(', ')}.`,
      '• Fim — opcional: se ficar vazio, a aula ocupa um bloco. Para uma aula de 2 blocos, indique o fim do 2.º bloco.',
      '• Disciplina e Professor — escolha na lista ou escreva o nome. Se houver dois professores com o mesmo nome, use o email.',
      '• Sala — opcional.',
      '',
      'Dicas:',
      '• Importe primeiro os professores (modelo de professores) e depois os horários.',
      '• O site verifica conflitos: a mesma turma, professor ou sala em duas aulas ao mesmo tempo.',
      '• Pode escolher "substituir o horário das turmas do ficheiro" para refazer o horário de uma turma do zero.',
      '• Antes de gravar, o site mostra uma pré-visualização com os erros de cada linha.'
    ]);
    const intervalos = folhaListas(wb, [
      { titulo: 'Turmas da escola', valores: ordenar(cat.turmas.map((t) => t.nome)) },
      { titulo: 'Disciplinas da escola', valores: ordenar(cat.disciplinas.map((d) => d.nome)) },
      { titulo: 'Professores da escola', valores: ordenar(cat.professores.map((p) => p.nome)) }
    ]);

    listaPendente(f, 'B', `"${DIAS_SEMANA.map((d) => d.label.replace('-feira', '')).join(',')}"`,
      { titulo: 'Dia inválido', erro: 'Escolha um dia de Segunda a Sexta.' });
    listaPendente(f, 'C', `"${SLOTS_LETIVOS.map((s) => s.inicio).join(',')}"`, { livre: true });
    listaPendente(f, 'D', `"${[...new Set(SLOTS_LETIVOS.map((s) => s.fim))].join(',')}"`, { livre: true });
    if (intervalos['Turmas da escola']) listaPendente(f, 'A', intervalos['Turmas da escola'], { livre: true });
    if (intervalos['Disciplinas da escola']) listaPendente(f, 'E', intervalos['Disciplinas da escola'], { livre: true });
    if (intervalos['Professores da escola']) listaPendente(f, 'F', intervalos['Professores da escola'], { livre: true });
  }

  // Ordem das folhas: dados (a preencher), Instruções, Listas
  return wb;
}

module.exports = { gerarModelo };
