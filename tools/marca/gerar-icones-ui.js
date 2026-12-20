#!/usr/bin/env node
// Gera public/css/icones.css: o conjunto de ícones da interface do Assíduo (site e painel).
//
//   node tools/marca/gerar-icones-ui.js
//
// Linguagem visual (a mesma do símbolo da marca): grelha 24×24, traço de 2 com pontas e
// cantos arredondados e, sempre que faz sentido, um "ponto" cheio — a cabeça da pessoa do
// símbolo. Cada ícone tem duas camadas:
//   m — o desenho principal, na cor do texto (currentColor);
//   a — o acento (o ponto, o visto, o destaque), na cor de --ico-acento (por omissão a mesma).
// No HTML: <i class="ico ico-calendar"></i>. Para dar cor ao acento num contexto:
//   .algum-sitio { --ico-acento: var(--marca-sol); }
// Para acrescentar um ícone: junte-o a ICONES, corra o script e use a classe ico-<nome>.
const fs = require('fs');
const path = require('path');

const SAIDA = path.join(__dirname, '..', '..', 'public', 'css', 'icones.css');

// ---------------------------------------------------------------- peças reutilizáveis
const p = (...ds) => ds.map((d) => `<path d='${d}'/>`).join('');
const ponto = (cx, cy, r) => `<circle cx='${cx}' cy='${cy}' r='${r}' fill='%23000' stroke='none'/>`;
const circ = (cx, cy, r) => `<circle cx='${cx}' cy='${cy}' r='${r}'/>`;
const ret = (x, y, w, h, rx) => `<rect x='${x}' y='${y}' width='${w}' height='${h}' rx='${rx}'/>`;
const cheio = (d) => `<path d='${d}' fill='%23000' stroke='none'/>`;

// Pessoas: o corpo é traço, a cabeça é o ponto da marca
const corpo = 'M4.8 20.2c0-3.7 3.2-6.2 7.2-6.2s7.2 2.5 7.2 6.2';
const cabeca = ponto(12, 7.8, 3.7);
const corpoEsq = 'M2.8 20c0-3.3 2.7-5.6 6.2-5.6s6.2 2.3 6.2 5.6';
const cabecaEsq = ponto(9, 8.2, 3.3);

// Documento com o canto dobrado
const folha = p('M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z', 'M14 3.5V8h4.5');

// Calendário
const calendario = ret(3.5, 5, 17, 15.5, 2.6) + p('M3.5 10h17', 'M8 2.8v4.2', 'M16 2.8v4.2');

// Círculo dos avisos
const aro = circ(12, 12, 8.8);

// Roda dentada calculada (8 dentes)
function rodaDentada() {
  const pts = [];
  const rad = (g) => (g * Math.PI) / 180;
  for (let i = 0; i < 8; i++) {
    const c = i * 45;
    for (const [ang, r] of [[c - 15, 6.9], [c - 8, 9.3], [c + 8, 9.3], [c + 15, 6.9]]) {
      pts.push(`${(12 + r * Math.cos(rad(ang))).toFixed(2)} ${(12 + r * Math.sin(rad(ang))).toFixed(2)}`);
    }
  }
  return `M${pts.join('L')}z`;
}

// ---------------------------------------------------------------- o conjunto
const ICONES = {
  // Navegação
  house: { m: p('M3.5 10.5 12 3.8l8.5 6.7', 'M5.8 9v10a1.2 1.2 0 0 0 1.2 1.2h10a1.2 1.2 0 0 0 1.2-1.2V9'), a: ponto(12, 14.6, 2.3) },
  'user-group': { m: p(corpoEsq, 'M15.6 4.9a3 3 0 0 1 0 5.6', 'M17.6 14.6c2.2.6 3.6 2.6 3.6 5.4'), a: cabecaEsq },
  users: { m: p(corpoEsq, 'M15.6 4.9a3 3 0 0 1 0 5.6', 'M17.6 14.6c2.2.6 3.6 2.6 3.6 5.4'), a: cabecaEsq },
  'people-group': {
    m: p('M7.5 19.8c0-2.8 2-4.6 4.5-4.6s4.5 1.8 4.5 4.6', 'M2.5 18.2c0-2.1 1.3-3.5 3.1-3.7', 'M21.5 18.2c0-2.1-1.3-3.5-3.1-3.7') + circ(5.6, 9.4, 1.9) + circ(18.4, 9.4, 1.9),
    a: ponto(12, 8.2, 3)
  },
  clock: { m: aro + p('M12 7.2V12l3.2 2.1'), a: ponto(12, 12, 1.6) },
  'clock-rotate-left': { m: p('M3.6 12.6A8.5 8.5 0 1 0 6 6.1', 'M3.4 3.9v4.4h4.4', 'M12 8v4.3l2.9 1.8'), a: ponto(12, 12.3, 1.5) },
  calendar: { m: calendario, a: ponto(15.6, 15.3, 1.9) },
  'calendar-check': { m: calendario, a: p('M8.6 15.2l2.4 2.4 4.4-4.5') },
  'calendar-xmark': { m: calendario, a: p('M9.6 13.2l4.8 4.8', 'M14.4 13.2l-4.8 4.8') },
  'file-import': { m: p('M9 20.5h8.5A1.5 1.5 0 0 0 19 19V8.5l-5-5H8.5A1.5 1.5 0 0 0 7 5v4.5', 'M14 3.5v5h5', 'M3 14.5h8.5'), a: p('M8.5 11.5l3 3-3 3') },
  'file-export': { m: p('M17 9.5V8.5l-5-5H6.5A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 17 19v-2.5', 'M12 3.5v5h5', 'M10.5 13H20'), a: p('M17.5 10l3 3-3 3') },
  'user-shield': { m: p('M2.8 20c0-3.3 2.7-5.6 6.2-5.6 1.1 0 2.1.2 3 .6', 'M17.8 12.2l3.7 1.4v2.9c0 2.3-1.6 3.8-3.7 4.5-2.1-.7-3.7-2.2-3.7-4.5v-2.9z'), a: cabecaEsq },
  gear: { m: p(rodaDentada()), a: ponto(12, 12, 2.8) },
  bars: { m: p('M4 6.5h16', 'M4 12h16', 'M4 17.5h11'), a: ponto(19, 17.5, 1.5) },
  bell: { m: p('M6 16.5V11a6 6 0 0 1 9.4-4.9', 'M18 11v5.5l1.5 2h-15L6 16.5', 'M10 21h4'), a: ponto(18.2, 6.2, 2.4) },

  // Pessoas
  user: { m: p(corpo), a: cabeca },
  'user-plus': { m: p(corpoEsq, 'M18.5 7.5v6', 'M15.5 10.5h6'), a: cabecaEsq },
  'user-check': { m: p(corpoEsq), a: cabecaEsq + p('M15.6 10.6l2 2 3.8-3.9') },
  'user-slash': { m: p(corpo, 'M3.5 3.5l17 17'), a: cabeca },
  'user-tie': { m: p(corpo, 'M10.3 14.2 12 17.6l1.7-3.4'), a: cabeca },
  'chalkboard-user': { m: p('M9.5 3.8h9.7a1.3 1.3 0 0 1 1.3 1.3v8.4a1.3 1.3 0 0 1-1.3 1.3H13', 'M13 8.5h4.5', 'M2.5 20.2c0-2.9 2-5 4.6-5s4.6 2.1 4.6 5'), a: ponto(7.1, 9.6, 2.9) },
  'graduation-cap': { m: p('M2.5 9.2 12 4.8l9.5 4.4-9.5 4.4z', 'M6.5 11.2v4.6c0 1.6 2.5 3 5.5 3s5.5-1.4 5.5-3v-4.6', 'M21.5 9.2v5'), a: ponto(21.5, 16.5, 1.6) },

  // Lugares
  school: { m: p('M3 20.5h18', 'M5 20.5V12l7-4.5 7 4.5v8.5', 'M12 7.5V2.8h3.6', 'M10 20.5v-3.3a2 2 0 0 1 4 0v3.3'), a: ponto(12, 12.4, 1.8) },
  building: { m: p('M3 20.5h18', 'M5.5 20.5V5A1.5 1.5 0 0 1 7 3.5h10A1.5 1.5 0 0 1 18.5 5v15.5', 'M10.5 20.5V17h3v3.5'), a: ponto(9.5, 8, 1.1) + ponto(14.5, 8, 1.1) + ponto(9.5, 12.5, 1.1) + ponto(14.5, 12.5, 1.1) },
  'door-open': { m: p('M3.5 20.5h17', 'M6.5 20.5V5A1.5 1.5 0 0 1 8 3.5h8A1.5 1.5 0 0 1 17.5 5v15.5'), a: ponto(14.3, 12.3, 1.4) },

  // Estados e avisos
  'circle-check': { m: aro, a: p('M8.2 12.3l2.6 2.6 5-5.1') },
  'circle-exclamation': { m: aro + p('M12 7.5v5.2'), a: ponto(12, 16.2, 1.35) },
  'circle-info': { m: aro + p('M12 11v5.5'), a: ponto(12, 7.9, 1.35) },
  'triangle-exclamation': { m: p('M10.3 4.2a2 2 0 0 1 3.4 0l7.6 13.2a2 2 0 0 1-1.7 3H4.4a2 2 0 0 1-1.7-3z', 'M12 9.3v4.6'), a: ponto(12, 17, 1.3) },
  check: { m: p('M5 12.5l4.5 4.5L19 7.5') },
  xmark: { m: p('M6 6l12 12', 'M18 6 6 18') },
  lightbulb: { m: p('M9.2 18v-1.4c0-1-.5-1.9-1.2-2.6A6 6 0 1 1 16 14c-.7.7-1.2 1.6-1.2 2.6V18z', 'M10 21.2h4'), a: ponto(12, 9.4, 1.8) },

  // Ações
  plus: { m: p('M12 5v14', 'M5 12h14') },
  pen: { m: p('M15.6 4.6a2.1 2.1 0 0 1 3 0l.8.8a2.1 2.1 0 0 1 0 3L9 19.2l-4.6 1 1-4.6z', 'M13.8 6.4l3.8 3.8') },
  'trash-can': { m: p('M4 6.5h16', 'M9.2 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h3a1.3 1.3 0 0 1 1.3 1.3v1.7', 'M6 6.5l.9 12.6a1.6 1.6 0 0 0 1.6 1.5h7a1.6 1.6 0 0 0 1.6-1.5L18 6.5', 'M10 10.5v6', 'M14 10.5v6') },
  trash: { m: p('M4 6.5h16', 'M9.2 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h3a1.3 1.3 0 0 1 1.3 1.3v1.7', 'M6 6.5l.9 12.6a1.6 1.6 0 0 0 1.6 1.5h7a1.6 1.6 0 0 0 1.6-1.5L18 6.5', 'M10 10.5v6', 'M14 10.5v6') },
  'floppy-disk': { m: p('M5 3.5h11.2l4.3 4.3V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5z', 'M7.5 3.5V8h7V3.5'), a: ponto(12, 14.6, 2.6) },
  'magnifying-glass': { m: circ(10.8, 10.8, 6.6) + p('M15.6 15.6l4.9 4.9') },
  'magnifying-glass-plus': { m: circ(10.8, 10.8, 6.6) + p('M15.6 15.6l4.9 4.9'), a: p('M10.8 8v5.6', 'M8 10.8h5.6') },
  filter: { m: p('M3.5 5h17l-6.5 7.6v5.6l-4 2.3v-7.9z') },
  eraser: { m: p('M8.5 20.5h11', 'M4.6 15.2 13.8 6a2 2 0 0 1 2.8 0l2.6 2.6a2 2 0 0 1 0 2.8L11 19.6a3 3 0 0 1-4.2 0l-2.2-2.2a1.5 1.5 0 0 1 0-2.2z'), a: p('M9.3 10.5l5.4 5.4') },
  'rotate-left': { m: p('M4.5 12a7.5 7.5 0 1 0 2.2-5.3', 'M4.5 3.8v4.6h4.6') },
  'arrows-rotate': { m: p('M4.5 12a7.5 7.5 0 0 1 13.3-4.8', 'M19.5 3.8v4.4h-4.4', 'M19.5 12a7.5 7.5 0 0 1-13.3 4.8', 'M4.5 20.2v-4.4h4.4') },
  link: { m: p('M10 14a4 4 0 0 0 5.7 0l3.2-3.2a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3.2 3.2a4 4 0 0 0 5.7 5.7l1-1') },
  paperclip: { m: p('M20 11.3l-7.9 7.9a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6') },
  paste: { m: p('M8.5 5H7a1.5 1.5 0 0 0-1.5 1.5V19A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V6.5A1.5 1.5 0 0 0 17 5h-1.5', 'M9 12h6', 'M9 15.5h4') + ret(8.5, 3, 7, 4, 1.2) },
  print: { m: p('M7 9V3.5h10V9', 'M7 17.5H5A1.5 1.5 0 0 1 3.5 16v-5.5A1.5 1.5 0 0 1 5 9h14a1.5 1.5 0 0 1 1.5 1.5V16a1.5 1.5 0 0 1-1.5 1.5h-2', 'M7 14h10v6.5H7z'), a: ponto(17.2, 12, 1.1) },
  'cloud-arrow-up': { m: p('M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5 3.8 3.8 0 0 1-.5 7.5'), a: p('M12 20.5v-7', 'M9 16l3-3 3 3') },
  'right-to-bracket': { m: p('M14.5 3.5H18A1.5 1.5 0 0 1 19.5 5v14a1.5 1.5 0 0 1-1.5 1.5h-3.5', 'M3.5 12H14'), a: p('M10.5 8l4 4-4 4') },
  'arrow-right-from-bracket': { m: p('M9.5 20.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5h3.5', 'M10 12h10'), a: p('M16.5 8l4 4-4 4') },
  pause: { m: p('M9 5.5v13', 'M15 5.5v13') },
  play: { m: p('M7.5 5.2v13.6L18.5 12z') },
  'ellipsis-vertical': { m: ponto(12, 5.5, 1.7) + ponto(12, 12, 1.7) + ponto(12, 18.5, 1.7) },

  // Setas
  'arrow-right': { m: p('M4.5 12h15', 'M13.5 6l6 6-6 6') },
  'arrow-left': { m: p('M19.5 12h-15', 'M10.5 6l-6 6 6 6') },
  'arrow-down': { m: p('M12 4.5v15', 'M6 13.5l6 6 6-6') },
  'arrow-turn-up': { m: p('M5 20h6a4 4 0 0 0 4-4V5', 'M10.5 9.5 15 5l4.5 4.5') },
  'chevron-down': { m: p('M6 9.5l6 6 6-6') },
  'chevron-right': { m: p('M9.5 6l6 6-6 6') },
  'chevron-left': { m: p('M14.5 6l-6 6 6 6') },

  // Ficheiros e dados
  'file-lines': { m: folha + p('M9 12.5h6', 'M9 16h4') },
  'file-excel': { m: folha, a: p('M9.3 11.8l5.4 5.4', 'M14.7 11.8l-5.4 5.4') },
  'file-pdf': { m: folha, a: cheio('M9 11.5h6a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-3.5a1 1 0 0 1 1-1z') },
  'table-cells': { m: ret(3.5, 4, 17, 16, 2.2) + p('M3.5 9.5h17', 'M3.5 15h17', 'M9.5 4v16') },
  'chart-pie': { m: p('M20.5 13.5A8.5 8.5 0 1 1 10.5 3.6'), a: cheio('M13.5 2.8a8 8 0 0 1 7.7 7.7h-7.7z') },
  percent: { m: p('M19 5 5 19') + circ(7, 7, 2.4) + circ(17, 17, 2.4) },
  'book-open': { m: p('M12 6.5C10.3 5.2 7.5 4.5 3.5 4.8v13.5c4-.3 6.8.4 8.5 1.7 1.7-1.3 4.5-2 8.5-1.7V4.8c-4-.3-6.8.4-8.5 1.7z', 'M12 6.5V20') },
  book: { m: p('M5.5 18.5V5.5a2 2 0 0 1 2-2h11v14h-11a2 2 0 0 0 0 4h11'), a: p('M9.5 8h5') },
  image: { m: ret(3.5, 4.5, 17, 15, 2.2) + p('M3.5 16.5l5-5 4 4 2.5-2.5 5.5 5.5'), a: ponto(15.5, 9, 1.8) },

  // Contas e contactos
  key: { m: circ(7.8, 16.2, 4.2) + p('M10.8 13.2 19.5 4.5', 'M16.8 7.2l2.5 2.5', 'M14.4 9.6l2 2'), a: ponto(7.8, 16.2, 1.4) },
  lock: { m: ret(4.5, 10.5, 15, 10, 2.2) + p('M8 10.5V7.5a4 4 0 0 1 8 0v3'), a: ponto(12, 15.5, 1.8) },
  eye: { m: p('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z'), a: ponto(12, 12, 3) },
  'shield-halved': { m: p('M12 3l7.5 2.8v5.6c0 4.6-3.1 7.9-7.5 9.6-4.4-1.7-7.5-5-7.5-9.6V5.8z'), a: cheio('M12 3v18c-4.4-1.7-7.5-5-7.5-9.6V5.8z') },
  'mobile-screen': { m: ret(6.5, 2.5, 11, 19, 2.6), a: ponto(12, 17.8, 1.3) },
  phone: { m: p('M5 4h3.3l1.7 4.3-2.1 1.4a10.5 10.5 0 0 0 5.4 5.4l1.4-2.1L19 14.7V18a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z') },
  envelope: { m: ret(3, 5.5, 18, 13, 2.2) + p('M3.5 7.2l8.5 6 8.5-6') },
  compass: { m: aro, a: cheio('M15.5 8.5l-2 5-5 2 2-5z') }
};

// ---------------------------------------------------------------- CSS
const svg = (corpo) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E${corpo
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')}%3C/svg%3E")`;

const linhas = [
  '/* Gerado por tools/marca/gerar-icones-ui.js — não editar à mão. */',
  '/* Ícones da interface do Assíduo: <i class="ico ico-nome"></i>. O desenho segue a cor do',
  '   texto; o acento (ponto, visto, destaque) segue --ico-acento, que por omissão é a mesma. */',
  '.ico {',
  '  display: inline-block;',
  '  position: relative;',
  '  width: 1em;',
  '  height: 1em;',
  '  flex-shrink: 0;',
  '  vertical-align: -0.14em;',
  '  font-style: normal;',
  '}',
  '.ico::before, .ico::after {',
  '  position: absolute;',
  '  inset: 0;',
  '  -webkit-mask: var(--ico-m) center / contain no-repeat;',
  '  mask: var(--ico-m) center / contain no-repeat;',
  '}',
  ".ico::before { content: ''; background: currentColor; }",
  '.ico::after {',
  '  background: var(--ico-acento, currentColor);',
  '  -webkit-mask-image: var(--ico-a);',
  '  mask-image: var(--ico-a);',
  '}',
  '.ico-rodar-90 { transform: rotate(90deg); }',
  ''
];

for (const [nome, { m, a }] of Object.entries(ICONES)) {
  const regras = [`--ico-m: ${svg(m)};`];
  if (a) regras.push(`--ico-a: ${svg(a)};`);
  linhas.push(`.ico-${nome} { ${regras.join(' ')} }`);
  if (a) linhas.push(`.ico-${nome}::after { content: ''; }`);
}

fs.writeFileSync(SAIDA, linhas.join('\n') + '\n');
console.log(`${Object.keys(ICONES).length} ícones gravados em ${path.relative(process.cwd(), SAIDA)}`);
