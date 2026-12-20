// Importação de horários: análise (pré-visualização) e gravação
const { DIAS_SEMANA, labelDia, letivos, temposDaEscola } = require('../horarioSlots');
const { normalizarSala } = require('../salas');
const { guardarJuntas } = require('../turmasJuntas');
const {
  EMAIL_VALIDO, chave, limpo, catalogoEscola, criarResolvedores, criarGarantidores, emTransacao, contarEstados
} = require('./comum');

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const hhmm = (h) => String(h || '').slice(0, 5);

// "Segunda-feira", "segunda", "seg", "2ª", "2" -> "segunda"
function normalizarDia(texto) {
  // "2ª", "2a", "2." -> "2" (só depois de um número; "qua" não pode perder o "a")
  const k = chave(texto).replace(/-?feira/, '').trim().replace(/^(\d)\s*[ªºa.]$/, '$1');
  const porNumero = { 2: 'segunda', 3: 'terca', 4: 'quarta', 5: 'quinta', 6: 'sexta' };
  if (porNumero[k]) return porNumero[k];
  const dia = DIAS_SEMANA.find((d) => k.length >= 3 && d.key.startsWith(k.slice(0, 3)));
  return dia ? dia.key : null;
}

async function analisarHorarios(escolaId, linhas, opcoes) {
  const cat = await catalogoEscola(escolaId, opcoes && opcoes.anoLetivoId);
  const SLOTS_LETIVOS = letivos(await temposDaEscola(escolaId));
  const resolver = criarResolvedores(cat, opcoes);

  const profPorEmail = new Map(cat.professores.filter((p) => p.email).map((p) => [p.email.toLowerCase(), p]));
  const profPorNome = new Map();
  cat.professores.forEach((p) => profPorNome.set(chave(p.nome), [...(profPorNome.get(chave(p.nome)) || []), p]));

  // "Ivan Carlos Andrade Tavares Gonçalves" -> "ivan|goncalves" (primeiro e último nome)
  const pontas = (nome) => {
    const p = chave(nome).split(' ').filter(Boolean);
    return p.length >= 2 ? `${p[0]}|${p[p.length - 1]}` : null;
  };

  const professoresEmFalta = new Set(); // nomes do ficheiro sem professor na escola (sem "criar professores")
  function professor(texto, erros, avisos = []) {
    const t = limpo(texto);
    if (EMAIL_VALIDO.test(t)) {
      const p = profPorEmail.get(t.toLowerCase());
      if (p) return { id: p.id, nome: p.nome };
    } else {
      const mesmos = profPorNome.get(chave(t)) || [];
      if (mesmos.length === 1) return { id: mesmos[0].id, nome: mesmos[0].nome };
      if (mesmos.length > 1) {
        erros.push(`Há ${mesmos.length} professores chamados "${t}": escreva o email do professor em vez do nome.`);
        return null;
      }
      // Nome completo no ficheiro e abreviado na escola (ou vice-versa): mesmo primeiro e último nome
      const k = pontas(t);
      const parecidos = k ? cat.professores.filter((p) => pontas(p.nome) === k) : [];
      if (parecidos.length === 1) {
        avisos.push(`"${t}" foi associado ao professor ${parecidos[0].nome} (mesmo primeiro e último nome).`);
        return { id: parecidos[0].id, nome: parecidos[0].nome };
      }
    }
    if (opcoes.criarProfessores && !EMAIL_VALIDO.test(t)) return { nova: true, nome: t };
    if (!EMAIL_VALIDO.test(t)) professoresEmFalta.add(t);
    erros.push(`O professor "${t}" não existe. Importe primeiro os professores ou ative "Criar professores em falta".`);
    return null;
  }

  // 1.ª passagem: interpretar cada linha
  const resolvidas = linhas.map((l) => {
    const erros = [];
    const avisos = [];
    ['turma', 'dia', 'inicio', 'disciplina', 'professor'].forEach((c) => {
      if (!limpo(l[c])) erros.push(`Falta ${({ turma: 'a turma', dia: 'o dia', inicio: 'a hora de início', disciplina: 'a disciplina', professor: 'o professor' })[c]}.`);
    });
    if (erros.length) return { l, erros, avisos };

    // "11º CR+EE": aula junta das turmas 11º CR e 11º EE (uma só aula, com as duas turmas)
    const turmas = resolver.turmas(l.turma, erros);
    const turma = turmas && turmas[0];
    const disciplina = resolver.disciplina(l.disciplina, erros);
    const prof = professor(l.professor, erros, avisos);
    const dia = normalizarDia(l.dia);
    if (!dia) erros.push(`Dia "${l.dia}" inválido (use segunda a sexta).`);

    const inicio = l.inicio;
    let fim = l.fim;
    if (!HORA.test(inicio)) erros.push(`Hora de início "${inicio}" inválida (use HH:MM, por exemplo 08:15).`);
    const bloco = SLOTS_LETIVOS.find((s) => s.inicio === inicio);
    if (!fim && bloco) fim = bloco.fim;
    if (!fim) {
      if (HORA.test(inicio)) erros.push('Falta a hora de fim (o início não coincide com um bloco do horário).');
    }
    else if (!HORA.test(fim)) erros.push(`Hora de fim "${fim}" inválida (use HH:MM).`);
    else if (HORA.test(inicio) && fim <= inicio) erros.push('A hora de fim tem de ser depois da hora de início.');
    if (HORA.test(inicio) && !bloco) avisos.push(`${inicio} não coincide com o início de um bloco da grelha: a aula pode não aparecer na grelha.`);

    return { l, erros, avisos, turma, turmas, disciplina, prof, dia, inicio, fim, sala: normalizarSala(l.sala) };
  });

  // Substituir: apaga o horário atual das turmas (já existentes) que vêm no ficheiro
  const turmasSubstituir = new Set(
    opcoes.substituir ? resolvidas.filter((r) => !r.erros.length).flatMap((r) => r.turmas.filter((t) => t.id).map((t) => t.id)) : []
  );
  // Aulas atuais a apagar: as que têm alguma dessas turmas (principal ou junta)
  const aSubstituir = (h) => h.turma_ids.some((id) => turmasSubstituir.has(id));

  // Ocupações atuais (menos as das turmas a substituir), para detetar conflitos
  const refId = (ref) => (ref.id ? `id:${ref.id}` : `novo:${chave(ref.nome)}`);
  const ocupacoes = cat.horarios
    .filter((h) => !aSubstituir(h))
    .map((h) => ({
      turmas: h.turma_ids.map((id) => `id:${id}`), prof: `id:${h.professor_id}`, disc: `id:${h.disciplina_id}`,
      sala: chave(normalizarSala(h.sala)), dia: h.dia_semana, inicio: hhmm(h.hora_inicio), fim: hhmm(h.hora_fim),
      onde: 'no horário atual', turmaNome: h.turma_nome, profNome: h.professor_nome, discNome: h.disciplina_nome
    }));

  // 2.ª passagem: conflitos com o horário atual e com as linhas anteriores do ficheiro
  const resultado = resolvidas.map((r) => {
    const base = { linha: r.l.linha, dados: r.l, erros: r.erros, avisos: r.avisos };
    if (r.erros.length) return { ...base, estado: 'erro' };

    const nomeTurmas = r.turmas.map((t) => t.nome).join(' + ');
    const aula = {
      turmas: r.turmas.map(refId), prof: refId(r.prof), disc: refId(r.disciplina), sala: chave(r.sala),
      dia: r.dia, inicio: r.inicio, fim: r.fim,
      onde: `na linha ${r.l.linha}`, turmaNome: nomeTurmas, profNome: r.prof.nome, discNome: r.disciplina.nome
    };
    const descricao = `${labelDia(r.dia)} ${r.inicio}–${r.fim} · ${r.disciplina.nome} · ${r.prof.nome}${r.sala ? ' · ' + r.sala : ''}`;
    const sobrepostas = ocupacoes.filter((o) => o.dia === aula.dia && o.inicio < aula.fim && o.fim > aula.inicio);
    const intervalo = (o) => `${o.inicio}–${o.fim}`;

    const mesmasTurmas = (o) => o.turmas.length === aula.turmas.length && o.turmas.every((t) => aula.turmas.includes(t));
    // Partilham alunos: alguma turma em comum (ex.: "11º CR+EE" choca com as aulas do 11º CR)
    const cruza = (o) => o.turmas.some((t) => aula.turmas.includes(t));
    const igual = sobrepostas.find((o) => mesmasTurmas(o) && o.prof === aula.prof && o.disc === aula.disc
      && o.inicio === aula.inicio && o.fim === aula.fim);
    if (igual) return { ...base, estado: 'ignorada', descricao: `Já existe ${igual.onde}.` };

    // Mesma turma e mesma disciplina com outro professor ao mesmo tempo: co-docência (aula partilhada), não é conflito
    const mesmaAula = (o) => cruza(o) && o.disc === aula.disc;
    const partilhada = sobrepostas.find((o) => mesmaAula(o) && o.prof !== aula.prof);
    const daTurma = sobrepostas.find((o) => cruza(o) && !mesmaAula(o));
    const doProf = sobrepostas.find((o) => o.prof === aula.prof);
    // Sala ocupada por outra aula: só aviso (o horário oficial da escola é que manda)
    const daSala = aula.sala ? sobrepostas.find((o) => o.sala === aula.sala && !mesmaAula(o)) : null;
    // Linhas que só falham por chocarem com aulas já gravadas: resolvem-se substituindo o horário dessas turmas
    if ([daTurma, doProf].some((o) => o && o.onde === 'no horário atual')) {
      r.conflitoComAtual = { turmas: [daTurma, doProf].filter((o) => o && o.onde === 'no horário atual').map((o) => o.turmaNome) };
    }
    if (daTurma) r.erros.push(`Conflito: o ${daTurma.turmaNome} já tem ${daTurma.discNome} (${daTurma.profNome}) das ${intervalo(daTurma)} ${daTurma.onde}.`);
    if (doProf) r.erros.push(`Conflito: ${doProf.profNome} já tem aula no ${doProf.turmaNome} das ${intervalo(doProf)} ${doProf.onde}.`);
    if (partilhada) r.avisos.push(`Aula partilhada com ${partilhada.profNome} (co-docência: mesma turma e disciplina, ${intervalo(partilhada)} ${partilhada.onde}).`);
    if (daSala) r.avisos.push(`A ${r.sala} também tem o ${daSala.turmaNome} das ${intervalo(daSala)} ${daSala.onde}.`);
    if (r.erros.length) return { ...base, estado: 'erro', descricao, conflitoComAtual: r.conflitoComAtual };

    ocupacoes.push(aula);
    return {
      ...base,
      estado: 'novo',
      turmaNome: nomeTurmas,
      descricao,
      plano: { turma: r.turma, juntas: r.turmas.slice(1), disciplina: r.disciplina, professor: r.prof, dia: r.dia, inicio: r.inicio, fim: r.fim, sala: r.sala }
    };
  });

  const validas = resultado.filter((x) => x.plano);
  // Nomes novos sem repetições (maiúsculas/acentos diferentes contam como o mesmo, tal como ao gravar)
  const refsDe = (campo) => validas.flatMap((x) => (campo === 'turma' ? [x.plano.turma, ...x.plano.juntas] : [x.plano[campo]]));
  const novas = (campo) => [...new Map(refsDe(campo).filter((x) => x.nova).map((x) => [chave(x.nome), x.nome])).values()];
  const aApagar = cat.horarios.filter(aSubstituir);

  return {
    anoLetivo: cat.anoLetivo,
    linhas: resultado,
    turmasSubstituir: [...turmasSubstituir],
    aulasApagar: aApagar.map((h) => h.id),
    resumo: {
      ...contarEstados(resultado),
      novasDisciplinas: novas('disciplina'),
      novasTurmas: novas('turma'),
      novosProfessores: novas('professor'),
      professoresEmFalta: [...professoresEmFalta],
      aulasApagar: aApagar.length,
      turmasApagar: [...new Set(aApagar.map((h) => h.turma_nome))],
      // Linhas em conflito com o horário já gravado (sem a opção "substituir")
      conflitosComAtual: resultado.filter((x) => x.conflitoComAtual).length,
      turmasComConflito: [...new Set(resultado.flatMap((x) => (x.conflitoComAtual ? x.conflitoComAtual.turmas : [])))]
    }
  };
}

async function gravarHorarios(escolaId, analise) {
  const contagem = { aulas: 0, apagadas: 0, disciplinasCriadas: 0, turmasCriadas: 0, professoresCriados: 0 };

  await emTransacao(async (conn) => {
    const garantir = criarGarantidores(conn, escolaId, contagem, analise.anoLetivo);
    const profsCriados = new Map();
    const garantirProfessor = async (ref) => {
      if (ref.id) return ref.id;
      const k = chave(ref.nome);
      if (!profsCriados.has(k)) {
        const [r] = await conn.query('INSERT INTO professores (escola_id, nome, ativo) VALUES (?, ?, 1)', [escolaId, ref.nome]);
        profsCriados.set(k, r.insertId);
        contagem.professoresCriados++;
      }
      return profsCriados.get(k);
    };

    if (analise.aulasApagar.length) {
      const [r] = await conn.query('DELETE FROM horarios WHERE escola_id = ? AND id IN (?)', [escolaId, analise.aulasApagar]);
      contagem.apagadas = r.affectedRows;
    }

    for (const { plano } of analise.linhas.filter((x) => x.plano)) {
      const turmaId = await garantir.turma(plano.turma);
      const juntasIds = [];
      for (const t of plano.juntas) juntasIds.push(await garantir.turma(t));
      const disciplinaId = await garantir.disciplina(plano.disciplina);
      const professorId = await garantirProfessor(plano.professor);
      const [aula] = await conn.query(
        `INSERT INTO horarios (escola_id, professor_id, disciplina_id, turma_id, dia_semana, hora_inicio, hora_fim, sala)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [escolaId, professorId, disciplinaId, turmaId, plano.dia, plano.inicio, plano.fim, plano.sala || null]
      );
      // Aula junta: uma só aula, com as outras turmas ligadas
      if (juntasIds.length) await guardarJuntas(conn, aula.insertId, turmaId, juntasIds);
      // Liga o professor à disciplina e às turmas (assim o preenchimento automático da grelha funciona)
      await conn.query('INSERT IGNORE INTO professor_disciplinas (professor_id, disciplina_id) VALUES (?, ?)', [professorId, disciplinaId]);
      for (const id of [turmaId, ...juntasIds]) {
        await conn.query('INSERT IGNORE INTO professor_turmas (professor_id, turma_id) VALUES (?, ?)', [professorId, id]);
      }
      contagem.aulas++;
    }
  });

  return contagem;
}

module.exports = { analisarHorarios, gravarHorarios, normalizarDia };
