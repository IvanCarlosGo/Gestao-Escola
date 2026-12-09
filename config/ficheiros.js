// Ficheiros carregados no site: anexos das justificações de faltas e fotografias dos professores.
// Ficam fora de public/ (em uploads/) e só são servidos por rotas que exigem sessão e verificam a escola.
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const multer = require('multer');

const PASTA_UPLOADS = path.join(__dirname, '..', 'uploads');

// Confirma pelo conteúdo (não pelo nome nem pelo tipo enviado pelo browser) que é mesmo o ficheiro indicado
const FORMATOS = {
  pdf: { mime: 'application/pdf', ok: (b) => b.slice(0, 5).toString('latin1') === '%PDF-' },
  png: { mime: 'image/png', ok: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { mime: 'image/jpeg', ok: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  webp: { mime: 'image/webp', ok: (b) => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' }
};

const TIPOS = {
  anexos: { pasta: 'anexos', formatos: ['pdf', 'jpg', 'png', 'webp'], maxBytes: 5 * 1024 * 1024, descricao: 'PDF, JPG, PNG ou WEBP' },
  professores: { pasta: 'professores', formatos: ['jpg', 'png', 'webp'], maxBytes: 2 * 1024 * 1024, descricao: 'JPG, PNG ou WEBP' }
};

const NOME_VALIDO = /^\d+-[a-f0-9]{24}\.(pdf|png|jpg|webp)$/;

function detetarFormato(bytes, permitidos) {
  return permitidos.find((f) => FORMATOS[f].ok(bytes)) || null;
}

// Middleware: recebe um ficheiro (campo "campo") em memória; erros de tamanho ficam em req.erroUpload
function receberFicheiro(tipo, campo) {
  const { maxBytes } = TIPOS[tipo];
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes, files: 1 } });
  return (req, res, next) => {
    upload.single(campo)(req, res, (err) => {
      if (err) {
        req.erroUpload = err.code === 'LIMIT_FILE_SIZE'
          ? `O ficheiro tem mais de ${Math.round(maxBytes / 1024 / 1024)} MB.`
          : 'Não foi possível receber o ficheiro.';
      }
      next();
    });
  };
}

// Valida e grava o ficheiro recebido pelo multer. Devolve { nome } (nome guardado) ou { erro }.
async function guardarFicheiro(tipo, escolaId, ficheiro) {
  const cfg = TIPOS[tipo];
  if (!ficheiro || !ficheiro.buffer || !ficheiro.size) return { erro: 'O ficheiro está vazio.' };
  if (ficheiro.size > cfg.maxBytes) return { erro: `O ficheiro tem mais de ${Math.round(cfg.maxBytes / 1024 / 1024)} MB.` };
  const formato = detetarFormato(ficheiro.buffer, cfg.formatos);
  if (!formato) return { erro: `Formato não suportado: use ${cfg.descricao}.` };

  const pasta = path.join(PASTA_UPLOADS, cfg.pasta);
  await fs.mkdir(pasta, { recursive: true });
  const nome = `${Number(escolaId)}-${crypto.randomBytes(12).toString('hex')}.${formato}`;
  await fs.writeFile(path.join(pasta, nome), ficheiro.buffer);
  return { nome };
}

// Caminho absoluto de um ficheiro guardado (null se o nome não for um dos nossos)
function caminhoFicheiro(tipo, nome) {
  if (!nome || !NOME_VALIDO.test(nome)) return null;
  return path.join(PASTA_UPLOADS, TIPOS[tipo].pasta, nome);
}

async function apagarFicheiro(tipo, nome) {
  const caminho = caminhoFicheiro(tipo, nome);
  if (caminho) await fs.unlink(caminho).catch(() => {});
}

// Envia o ficheiro ao browser (inline: abre no separador); nomeOriginal é o nome mostrado ao descarregar
function enviarFicheiro(res, tipo, nome, nomeOriginal) {
  const caminho = caminhoFicheiro(tipo, nome);
  if (!caminho) return res.status(404).end();
  const formato = path.extname(nome).slice(1);
  res.set({
    'Content-Type': FORMATOS[formato].mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
    // Impede que um PDF aberto no browser corra scripts com a sessão do site
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
  });
  if (nomeOriginal) {
    const seguro = String(nomeOriginal).replace(/[^\w.\- À-ÿ]/g, '_');
    res.set('Content-Disposition', `inline; filename="${seguro.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(seguro)}`);
  }
  return res.sendFile(caminho, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

module.exports = { TIPOS, receberFicheiro, guardarFicheiro, apagarFicheiro, enviarFicheiro };
