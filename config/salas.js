// Salas e blocos. Nas escolas a sala escreve-se "S3B1" (sala 3 do bloco 1); salas sem bloco: "S19", "S25".
// Aceita variações ao ler ficheiros: "s3b1", "S3 B1", "Sala 3 Bloco 1", "Sala 19".
const SALA = /^s(?:ala)?\.?\s*(\d{1,3})\s*(?:[-/]?\s*b(?:loco)?\.?\s*(\d{1,2}))?$/i;

// O texto é uma sala? ("S3B1", "S19", "Sala 3") — usado para não confundir salas com disciplinas
const ehSala = (texto) => SALA.test(String(texto || '').trim());

// "s3 b1" -> "S3B1"; "Sala 19" -> "S19"; outros nomes (ex: "WebLab", "Pavilhão") ficam como estão
function normalizarSala(texto) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  const m = SALA.exec(t);
  if (!m) return t;
  return `S${Number(m[1])}${m[2] ? `B${Number(m[2])}` : ''}`;
}

// "S3B1" -> "Bloco 1"; sala sem bloco (ou sem sala) -> null
function blocoDaSala(sala) {
  const m = SALA.exec(String(sala || '').trim());
  return m && m[2] ? `Bloco ${Number(m[2])}` : null;
}

// Blocos presentes numa lista de aulas, por ordem (Bloco 1, Bloco 2, …)
function blocosDasAulas(aulas) {
  return [...new Set(aulas.map((a) => blocoDaSala(a.sala)).filter(Boolean))]
    .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
}

module.exports = { ehSala, normalizarSala, blocoDaSala, blocosDasAulas };
