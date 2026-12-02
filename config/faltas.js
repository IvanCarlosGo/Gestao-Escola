// Regra da escola: cada falta é um tempo letivo; 5 faltas equivalem a 1 dia de falta.
// Só contam os registos do tipo 'falta' (os atrasos não entram na conta).
// Usado no site (res.locals), nos relatórios e na assiduidade.
const FALTAS_POR_DIA = 5;

// Dias completos de falta: 7 faltas -> 1
const diasDeFalta = (faltas) => Math.floor((Number(faltas) || 0) / FALTAS_POR_DIA);

// Faltas que sobram depois dos dias completos: 7 faltas -> 2
const faltasRestantes = (faltas) => (Number(faltas) || 0) % FALTAS_POR_DIA;

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// Equivalência em texto: 3 -> "3 faltas"; 5 -> "1 dia"; 7 -> "1 dia e 2 faltas"; 0 -> "0 faltas"
function equivalenciaDias(faltas) {
  const dias = diasDeFalta(faltas);
  const resto = faltasRestantes(faltas);
  if (!dias) return plural(resto, 'falta', 'faltas');
  return resto ? `${plural(dias, 'dia', 'dias')} e ${plural(resto, 'falta', 'faltas')}` : plural(dias, 'dia', 'dias');
}

// Assiduidade (%) num período: 1 - dias de falta / dias possíveis (fração de dia incluída)
function percentagemAssiduidade(faltas, diasPossiveis) {
  if (!diasPossiveis) return 100;
  return Math.max(0, (1 - (Number(faltas) || 0) / FALTAS_POR_DIA / diasPossiveis) * 100);
}

module.exports = { FALTAS_POR_DIA, diasDeFalta, faltasRestantes, equivalenciaDias, percentagemAssiduidade };
