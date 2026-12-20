// Importação de professores e horários a partir de Excel/CSV (ou lista colada), com pré-visualização.
// Só para o Administrador da escola (garantido por verificarPermissao).
const express = require('express');
const multer = require('multer');
const router = express.Router();
const { lerFicheiro, lerTexto, mapearLinhas, sanitizarLinhas } = require('../config/importacao/leitura');
const { analisarProfessores, gravarProfessores } = require('../config/importacao/professores');
const { analisarHorarios, gravarHorarios } = require('../config/importacao/horarios');
const { gerarModelo } = require('../config/importacao/modelos');
const { lerGrelha } = require('../config/importacao/grelha');
const { pool } = require('../config/db');
const { validarTempos, temposDaEscola, letivos } = require('../config/horarioSlots');

// Tempos letivos como texto comparável ("07:30-08:20 08:30-09:20 …")
const assinaturaTempos = (tempos) => letivos(tempos).map((t) => `${t.inicio}-${t.fim}`).join(' ');

// Informação da leitura de um horário em grelha (vai e volta na pré-visualização num campo escondido).
// Só é mostrada (escapada na vista), mas mesmo assim é limitada e validada.
function lerInfoLeitura(json) {
  try {
    const l = JSON.parse(String(json || ''));
    const texto = (v) => String(v ?? '').slice(0, 300);
    const validacao = validarTempos(Array.isArray(l.tempos) ? l.tempos.slice(0, 30) : []);
    return {
      avisos: (Array.isArray(l.avisos) ? l.avisos : []).slice(0, 50).map(texto),
      professores: (Array.isArray(l.professores) ? l.professores : []).slice(0, 200).map((p) => ({
        nome: texto(p && p.nome),
        ficheiro: texto(p && p.ficheiro),
        pagina: Number(p && p.pagina) || 1,
        aulas: Number(p && p.aulas) || 0,
        tempos: Number(p && p.tempos) || 0,
        outras: (Array.isArray(p && p.outras) ? p.outras : []).slice(0, 30).map(texto)
      })),
      tempos: validacao.tempos || null
    };
  } catch {
    return null;
  }
}

// Acrescenta à leitura a comparação entre os tempos do ficheiro e os da escola
async function compararTempos(escolaId, leitura) {
  if (!leitura || !leitura.tempos) return leitura;
  const daEscola = await temposDaEscola(escolaId);
  const diferentes = assinaturaTempos(leitura.tempos) !== assinaturaTempos(daEscola);
  return { ...leitura, temposDiferentes: diferentes, temposEscola: letivos(daEscola) };
}

const TIPOS = {
  professores: { analisar: analisarProfessores, gravar: gravarProfessores, titulo: 'Professores', destino: '/professores' },
  horarios: { analisar: analisarHorarios, gravar: gravarHorarios, titulo: 'Horários', destino: '/horarios' }
};

// Os horários aceitam vários ficheiros de uma vez (ex.: um PDF por professor)
const MAX_FICHEIROS = 30;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: MAX_FICHEIROS } });

// Nome original do ficheiro (o multer lê-o como latin1; os browsers enviam UTF-8)
const nomeOriginal = (f) => Buffer.from(f.originalname, 'latin1').toString('utf8');

// Recebe o(s) ficheiro(s) sem rebentar a página quando são grandes demais.
// req.files fica com todos os ficheiros não vazios; req.file com o primeiro
function receberFicheiro(req, res, next) {
  const max = req.params.tipo === 'horarios' ? MAX_FICHEIROS : 1;
  upload.array('ficheiro', max)(req, res, (err) => {
    if (err) {
      req.erroUpload = err.code === 'LIMIT_FILE_SIZE' ? 'Um dos ficheiros tem mais de 5 MB.'
        : (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') ? `No máximo ${max} ficheiro(s) de cada vez.`
          : 'Não foi possível receber o ficheiro.';
    }
    req.files = (req.files || []).filter((f) => f.size).map((f) => ({ ...f, originalname: nomeOriginal(f) }));
    req.file = req.files[0];
    next();
  });
}

// Opções da importação; as turmas e as aulas vão para o ano letivo que se está a ver
const opcoesDoPedido = ({ body, anoLetivoId }) => ({
  criarEmFalta: body.criar_em_falta === '1',
  criarProfessores: body.criar_professores === '1',
  substituir: body.substituir === '1',
  anoLetivoId
});

async function renderInicio(res, extra = {}) {
  // Professores da escola, para escolher o dono de um horário em grelha (PDF/Excel por professor)
  const [professores] = await pool.query(
    'SELECT id, nome FROM professores WHERE escola_id = ? AND ativo = 1 ORDER BY nome', [res.locals.escola.id]
  );
  res.render('importar/index', {
    pageTitle: 'Importar dados',
    activePage: 'importar',
    professores,
    success: null,
    error: null,
    ...extra
  });
}

router.get('/', async (req, res, next) => {
  try {
    await renderInicio(res, { success: req.query.success || null });
  } catch (err) {
    next(err);
  }
});

// MODELOS .xlsx (já com as disciplinas, turmas e professores da escola).
// "horarios" é o horário em grelha por professor
const MODELOS = ['professores', 'horarios'];
router.get('/modelo/:tipo', async (req, res, next) => {
  try {
    if (!MODELOS.includes(req.params.tipo)) return res.status(404).render('404', { pageTitle: 'Não encontrado', activePage: '' });
    const wb = await gerarModelo(req.escolaId, req.params.tipo, res.locals.escola.cor, req.anoLetivoId);
    const sigla = String(res.locals.escola.sigla || 'escola').replace(/[^\w-]+/g, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="modelo_${req.params.tipo}_${sigla}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
});

// PRÉ-VISUALIZAÇÃO (partilhada com o painel): lê o ficheiro (ou a lista colada) e analisa cada linha.
// Usa req.files/req.file (receberFicheiro), req.body, req.escolaId e req.anoLetivoId.
// Devolve { erro } ou os dados para a vista da pré-visualização (sem pageTitle/activePage).
async function construirPrevia(tipo, req) {
  const def = TIPOS[tipo];
  if (req.erroUpload) return { erro: req.erroUpload };

  let tabela;
  let origem;

  // Horário em grelha por professor (PDF, ou Excel nesse formato)
  if (tipo === 'horarios' && req.file && req.file.size) {
    let professor = '';
    if (req.body.professor_id) {
      const [[p]] = await pool.query('SELECT nome, email FROM professores WHERE id = ? AND escola_id = ?', [req.body.professor_id, req.escolaId]);
      if (p) professor = p.email || p.nome;
    }
    const grelha = await lerGrelha(req.files, { professor });
    if (grelha && grelha.erro) return { erro: grelha.erro };
    if (grelha) {
      const opcoes = opcoesDoPedido(req);
      return {
        tipo,
        origem: req.files.length > 1
          ? `${req.files.length} ficheiros: ${req.files.map((f) => f.originalname).join(', ')}`.slice(0, 200)
          : req.file.originalname,
        opcoes,
        leitura: await compararTempos(req.escolaId, { avisos: grelha.avisos, professores: grelha.professores, tempos: grelha.tempos }),
        analise: await def.analisar(req.escolaId, grelha.linhas, opcoes),
        dados: JSON.stringify(grelha.linhas)
      };
    }
  }

  if (req.file && req.file.size) {
    const lido = await lerFicheiro(req.file, tipo);
    if (lido.erro) return { erro: lido.erro };
    tabela = lido.tabela;
    origem = req.file.originalname;
  } else if (req.body.dados) {
    // Voltar a analisar as linhas já lidas (ex: ligar "substituir" a partir da pré-visualização)
    const linhas = sanitizarLinhas(tipo, req.body.dados);
    if (!linhas || !linhas.length) return { erro: 'Os dados da importação perderam-se. Carregue o ficheiro outra vez.' };
    const opcoes = opcoesDoPedido(req);
    let info = tipo === 'horarios' ? lerInfoLeitura(req.body.leitura) : null;
    let temposAplicados = false;
    // "Usar os tempos do ficheiro": grava-os como horário da escola e volta a analisar.
    // Só no painel da plataforma (req.admin): no site, os tempos das aulas não se alteram.
    if (info && info.tempos && req.body.aplicar_tempos === '1' && req.admin) {
      await pool.query('UPDATE escolas SET tempos = ? WHERE id = ?', [JSON.stringify(info.tempos), req.escolaId]);
      temposAplicados = true;
    }
    info = await compararTempos(req.escolaId, info);
    return {
      tipo,
      origem: String(req.body.origem || 'Ficheiro').slice(0, 200),
      opcoes,
      leitura: info,
      temposAplicados,
      analise: await def.analisar(req.escolaId, linhas, opcoes),
      dados: JSON.stringify(linhas)
    };
  } else if (tipo === 'professores' && String(req.body.texto || '').trim()) {
    tabela = lerTexto(req.body.texto);
    origem = 'Lista colada';
  } else {
    return { erro: 'Escolha um ficheiro (ou cole uma lista) antes de continuar.' };
  }

  const { linhas, erro } = mapearLinhas(tipo, tabela, { colado: origem === 'Lista colada' });
  if (erro) return { erro };
  if (!linhas.length) return { erro: 'Não encontrei linhas com dados. Confirme que preencheu a folha certa do modelo.' };

  const opcoes = opcoesDoPedido(req);
  return { tipo, origem, opcoes, analise: await def.analisar(req.escolaId, linhas, opcoes), dados: JSON.stringify(linhas) };
}

// CONFIRMAR (partilhada com o painel): volta a analisar (os dados podem ter mudado entretanto) e grava tudo
// numa transação. Devolve { erro } ou { mensagem }
async function confirmarImportacao(tipo, req) {
  const def = TIPOS[tipo];
  const linhas = sanitizarLinhas(tipo, req.body.dados);
  if (!linhas || !linhas.length) return { erro: 'Os dados da importação perderam-se. Carregue o ficheiro outra vez.' };

  const analise = await def.analisar(req.escolaId, linhas, opcoesDoPedido(req));
  if (!analise.resumo.validas) return { erro: 'Não há linhas válidas para importar.' };

  const c = await def.gravar(req.escolaId, analise);
  const partes = tipo === 'professores'
    ? [`${c.criados} professor(es) criado(s)`, c.atualizados && `${c.atualizados} atualizado(s)`]
    : [`${c.aulas} aula(s) importada(s)`, c.apagadas && `${c.apagadas} aula(s) antiga(s) substituída(s)`, c.professoresCriados && `${c.professoresCriados} professor(es) criado(s)`];
  partes.push(c.disciplinasCriadas && `${c.disciplinasCriadas} disciplina(s) nova(s)`, c.turmasCriadas && `${c.turmasCriadas} turma(s) nova(s)`);

  const ignoradas = analise.resumo.erro + analise.resumo.ignorada;
  return { mensagem: `Importação concluída: ${partes.filter(Boolean).join(', ')}.${ignoradas ? ` ${ignoradas} linha(s) não importada(s).` : ''}` };
}

router.post('/:tipo/previa', receberFicheiro, async (req, res, next) => {
  try {
    const def = TIPOS[req.params.tipo];
    if (!def) return res.status(404).render('404', { pageTitle: 'Não encontrado', activePage: '' });
    const previa = await construirPrevia(req.params.tipo, req);
    if (previa.erro) return await renderInicio(res.status(400), { error: previa.erro });
    res.render('importar/previa', { pageTitle: `Pré-visualização · ${def.titulo}`, activePage: 'importar', ...previa });
  } catch (err) {
    next(err);
  }
});

router.post('/:tipo/confirmar', async (req, res, next) => {
  try {
    const def = TIPOS[req.params.tipo];
    if (!def) return res.status(404).render('404', { pageTitle: 'Não encontrado', activePage: '' });
    const r = await confirmarImportacao(req.params.tipo, req);
    if (r.erro) return await renderInicio(res.status(400), { error: r.erro });
    res.redirect(`${def.destino}?success=${encodeURIComponent(r.mensagem)}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.receberFicheiro = receberFicheiro;
module.exports.construirPrevia = construirPrevia;
module.exports.confirmarImportacao = confirmarImportacao;
