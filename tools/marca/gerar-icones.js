#!/usr/bin/env node
// Gera todos os ícones e imagens de abertura da marca Assídua (site, painel e app móvel)
// a partir da geometria de public/img/marca/simbolo.svg — sem dependências externas.
//
//   node tools/marca/gerar-icones.js [pasta-da-app]
//
// A pasta da app móvel é, por omissão, ../gestao_escolar_app (ao lado deste repositório).
// Se mudar o símbolo ou as cores, altere-os aqui, em simbolo.svg, em config/marca.js e em
// lib/config/marca.dart / lib/shared/widgets/marca.dart (app) e volte a correr o script.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { MARCA } = require('../../config/marca');

const RAIZ = path.join(__dirname, '..', '..');
const APP = path.resolve(process.argv[2] || path.join(RAIZ, '..', 'gestao_escolar_app'));

// ---------------------------------------------------------------- geometria (grelha 100×100)
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const AZUL = hex(MARCA.cores.azul);
const SOL = hex(MARCA.cores.sol);
const BRANCO = [255, 255, 255];

const sdCirculo = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r;
function sdSegmento(ax, ay, bx, by, r) {
  return (x, y) => {
    const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
    const h = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - dx * h, py - dy * h) - r;
  };
}
function sdQuadrado(r) {
  // Quadrado 0..100 com cantos arredondados de raio r
  return (x, y) => {
    const qx = Math.abs(x - 50) - (50 - r), qy = Math.abs(y - 50) - (50 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
}
const uniao = (...fs) => (x, y) => Math.min(...fs.map((f) => f(x, y)));

const QUADRADO = { cor: AZUL, sd: sdQuadrado(24) };
const PONTO = { cor: SOL, sd: sdCirculo(45, 33, 9) }; // a cabeça ("presente!")
const VISTO = { cor: BRANCO, sd: uniao(sdSegmento(27, 51, 43, 67, 5.5), sdSegmento(43, 67, 72, 42, 5.5)) };

// ---------------------------------------------------------------- variantes
// escala: quantas vezes a grelha 100×100 cabe na imagem (1 = ocupa tudo); fundo: cor sólida ou null
const VARIANTES = {
  icone: { camadas: [QUADRADO, PONTO, VISTO], escala: 1, fundo: null }, // quadrado arredondado
  iconeMac: { camadas: [QUADRADO, PONTO, VISTO], escala: 0.8, fundo: null }, // com margem (grelha do macOS)
  cheio: { camadas: [PONTO, VISTO], escala: 1, fundo: AZUL }, // azul até às margens (iOS, "maskable")
  frente: { camadas: [PONTO, VISTO], escala: 0.92, fundo: null }, // camada da frente do ícone adaptável Android
  simbolo: { camadas: [PONTO, VISTO], escala: 1, fundo: null }, // só o desenho (ecrã de abertura, sobre azul)
  abertura12: { camadas: [PONTO, VISTO], escala: 0.55, fundo: null } // abertura do Android 12+ (máscara circular)
};

function desenhar(tamanho, variante) {
  const { camadas, escala, fundo } = VARIANTES[variante];
  const k = (tamanho / 100) * escala; // píxeis por unidade da grelha
  const desvio = (tamanho - 100 * k) / 2;
  const px = new Float64Array(tamanho * tamanho * 4); // RGBA pré-multiplicado, 0..1
  for (let j = 0; j < tamanho; j++) {
    for (let i = 0; i < tamanho; i++) {
      const o = (j * tamanho + i) * 4;
      let [r, g, b, a] = fundo ? [fundo[0] / 255, fundo[1] / 255, fundo[2] / 255, 1] : [0, 0, 0, 0];
      const x = (i + 0.5 - desvio) / k, y = (j + 0.5 - desvio) / k;
      for (const c of camadas) {
        const cob = Math.max(0, Math.min(1, 0.5 - c.sd(x, y) * k)); // antisserrilhado pela distância
        if (!cob) continue;
        r = c.cor[0] / 255 * cob + r * (1 - cob);
        g = c.cor[1] / 255 * cob + g * (1 - cob);
        b = c.cor[2] / 255 * cob + b * (1 - cob);
        a = cob + a * (1 - cob);
      }
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
    }
  }
  return px;
}

// ---------------------------------------------------------------- PNG e ICO
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function bloco(tipo, dados) {
  const t = Buffer.from(tipo);
  const len = Buffer.alloc(4); len.writeUInt32BE(dados.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, dados])));
  return Buffer.concat([len, t, dados, crc]);
}
// semAlfa: o iOS recusa ícones com canal alfa
function png(tamanho, variante, { semAlfa = false } = {}) {
  const px = desenhar(tamanho, variante);
  const canais = semAlfa ? 3 : 4;
  const linhas = Buffer.alloc(tamanho * (tamanho * canais + 1));
  for (let j = 0; j < tamanho; j++) {
    const base = j * (tamanho * canais + 1); // byte 0 da linha: filtro 0
    for (let i = 0; i < tamanho; i++) {
      const o = (j * tamanho + i) * 4, d = base + 1 + i * canais;
      const a = px[o + 3];
      for (let c = 0; c < 3; c++) linhas[d + c] = Math.round((a && !semAlfa ? px[o + c] / a : px[o + c]) * 255);
      if (!semAlfa) linhas[d + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(tamanho, 0); ihdr.writeUInt32BE(tamanho, 4);
  ihdr[8] = 8; ihdr[9] = semAlfa ? 2 : 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(linhas, { level: 9 })), bloco('IEND', Buffer.alloc(0))
  ]);
}
function ico(tamanhos, variante) {
  const imagens = tamanhos.map((t) => png(t, variante));
  const cab = Buffer.alloc(6 + 16 * imagens.length);
  cab.writeUInt16LE(0, 0); cab.writeUInt16LE(1, 2); cab.writeUInt16LE(imagens.length, 4);
  let desvio = cab.length;
  imagens.forEach((img, n) => {
    const e = 6 + 16 * n, t = tamanhos[n];
    cab[e] = t >= 256 ? 0 : t; cab[e + 1] = t >= 256 ? 0 : t;
    cab.writeUInt16LE(1, e + 4); cab.writeUInt16LE(32, e + 6);
    cab.writeUInt32LE(img.length, e + 8); cab.writeUInt32LE(desvio, e + 12);
    desvio += img.length;
  });
  return Buffer.concat([cab, ...imagens]);
}

// ---------------------------------------------------------------- escrita
let total = 0;
function gravar(ficheiro, dados) {
  fs.mkdirSync(path.dirname(ficheiro), { recursive: true });
  fs.writeFileSync(ficheiro, dados);
  total++;
}

// Site da escola e painel da plataforma
const PUB = path.join(RAIZ, 'public');
gravar(path.join(PUB, 'favicon.ico'), ico([16, 32, 48, 256], 'icone'));
gravar(path.join(PUB, 'img', 'marca', 'simbolo-180.png'), png(180, 'cheio', { semAlfa: true })); // apple-touch-icon
for (const t of [32, 192, 512]) gravar(path.join(PUB, 'img', 'marca', `simbolo-${t}.png`), png(t, 'icone'));
gravar(path.join(PUB, 'img', 'marca', 'simbolo-maskable-512.png'), png(512, 'cheio'));

if (!fs.existsSync(path.join(APP, 'pubspec.yaml'))) {
  console.log(`${total} ficheiros do site gerados. App móvel não encontrada em ${APP} — ignorada.`);
  process.exit(0);
}

// Android: ícone clássico, ícone adaptável (frente + fundo azul) e imagens de abertura
const RES = path.join(APP, 'android', 'app', 'src', 'main', 'res');
const DENSIDADES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, f] of Object.entries(DENSIDADES)) {
  gravar(path.join(RES, `mipmap-${d}`, 'ic_launcher.png'), png(48 * f, 'icone'));
  gravar(path.join(RES, `mipmap-${d}`, 'ic_launcher_foreground.png'), png(108 * f, 'frente'));
  gravar(path.join(RES, `drawable-${d}`, 'abertura.png'), png(144 * f, 'simbolo')); // Android ≤ 11
  gravar(path.join(RES, `drawable-${d}`, 'abertura_android12.png'), png(288 * f, 'abertura12')); // Android 12+
}

// iOS: ícones (sem alfa, o sistema arredonda os cantos) e imagem de abertura
const IOS = path.join(APP, 'ios', 'Runner', 'Assets.xcassets');
for (const f of fs.readdirSync(path.join(IOS, 'AppIcon.appiconset'))) {
  const m = /^Icon-App-([\d.]+)x[\d.]+@(\d)x\.png$/.exec(f);
  if (m) gravar(path.join(IOS, 'AppIcon.appiconset', f), png(Math.round(m[1] * m[2]), 'cheio', { semAlfa: true }));
}
for (const [f, s] of [['LaunchImage.png', 1], ['LaunchImage@2x.png', 2], ['LaunchImage@3x.png', 3]]) {
  gravar(path.join(IOS, 'LaunchImage.imageset', f), png(144 * s, 'simbolo'));
}

// macOS, Windows e web
for (const t of [16, 32, 64, 128, 256, 512, 1024]) {
  gravar(path.join(APP, 'macos', 'Runner', 'Assets.xcassets', 'AppIcon.appiconset', `app_icon_${t}.png`), png(t, 'iconeMac'));
}
gravar(path.join(APP, 'windows', 'runner', 'resources', 'app_icon.ico'), ico([16, 24, 32, 48, 64, 256], 'icone'));
gravar(path.join(APP, 'web', 'favicon.png'), png(32, 'icone'));
for (const t of [192, 512]) {
  gravar(path.join(APP, 'web', 'icons', `Icon-${t}.png`), png(t, 'icone'));
  gravar(path.join(APP, 'web', 'icons', `Icon-maskable-${t}.png`), png(t, 'cheio'));
}

console.log(`${total} ficheiros gerados (site + app em ${APP}).`);
