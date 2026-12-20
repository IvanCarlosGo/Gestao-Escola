// Migrações executadas no arranque (idempotentes: só aplicam o que ainda falta).
// Multi-escola: cada tabela de dados passa a ter escola_id; os dados existentes ficam na primeira escola.
// As escolas criam-se no painel da plataforma; numa instalação nova não há nenhuma.
const { pool } = require('./db');

const TABELAS_DA_ESCOLA = ['professores', 'turmas', 'disciplinas', 'horarios', 'faltas', 'utilizadores'];

async function colunaExiste(tabela, coluna) {
  const [[r]] = await pool.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`, [tabela, coluna]
  );
  return r.n > 0;
}

async function indiceExiste(tabela, indice) {
  const [[r]] = await pool.query(
    `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`, [tabela, indice]
  );
  return r.n > 0;
}

// Troca um índice único global (ex: turmas.nome) por um único por escola (escola_id, nome)
async function unicoPorEscola(tabela, indiceAntigo, coluna) {
  const novo = `uq_${tabela}_escola_${coluna}`;
  if (await indiceExiste(tabela, novo)) return;
  await pool.query(`ALTER TABLE ${tabela} ADD UNIQUE KEY ${novo} (escola_id, ${coluna})`);
  if (await indiceExiste(tabela, indiceAntigo)) await pool.query(`ALTER TABLE ${tabela} DROP INDEX ${indiceAntigo}`);
}

// O site e o painel arrancam ao mesmo tempo: um bloqueio no MySQL garante que só um migra de cada vez
async function migrar() {
  const ligacao = await pool.getConnection();
  try {
    const [[{ ok }]] = await ligacao.query("SELECT GET_LOCK('assiduo_migracoes', 60) AS ok");
    if (!ok) throw new Error('Não foi possível obter o bloqueio das migrações.');
    await aplicarMigracoes();
  } finally {
    await ligacao.query("SELECT RELEASE_LOCK('assiduo_migracoes')").catch(() => {});
    ligacao.release();
  }
}

async function aplicarMigracoes() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS escolas (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(150) NOT NULL,
      sigla VARCHAR(30),
      logo VARCHAR(255),
      ativo TINYINT(1) NOT NULL DEFAULT 1,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Dados de uma instalação antiga (anterior ao multi-escola) precisam de uma escola onde ficar
  let comDadosAntigos = false;
  for (const tabela of TABELAS_DA_ESCOLA) {
    if (tabela === 'utilizadores' || await colunaExiste(tabela, 'escola_id')) continue;
    const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM ${tabela}`);
    if (n > 0) comDadosAntigos = true;
  }
  const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM escolas');
  if (total === 0 && comDadosAntigos) {
    await pool.query("INSERT INTO escolas (nome, sigla) VALUES ('Escola', NULL)");
    console.log('[migração] Escola criada para os dados existentes (mude o nome no painel da plataforma)');
  }
  const [[primeira]] = await pool.query('SELECT MIN(id) AS id FROM escolas');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS utilizadores (
      id INT AUTO_INCREMENT PRIMARY KEY,
      escola_id INT NOT NULL,
      nome VARCHAR(100) NOT NULL,
      email VARCHAR(150) NOT NULL UNIQUE,
      palavra_passe VARCHAR(255) NOT NULL,
      perfil ENUM('admin','secretaria','continuo') NOT NULL DEFAULT 'secretaria',
      ativo TINYINT(1) NOT NULL DEFAULT 1,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_utilizadores_escola (escola_id),
      CONSTRAINT fk_utilizadores_escola FOREIGN KEY (escola_id) REFERENCES escolas(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // escola_id em cada tabela; os registos existentes ficam na primeira escola
  for (const tabela of TABELAS_DA_ESCOLA) {
    if (await colunaExiste(tabela, 'escola_id')) continue;
    // Tabela vazia (instalação nova): não há registos a atribuir a nenhuma escola
    const porOmissao = primeira.id ? ` DEFAULT ${Number(primeira.id)}` : '';
    await pool.query(
      `ALTER TABLE ${tabela}
         ADD COLUMN escola_id INT NOT NULL${porOmissao} AFTER id,
         ADD INDEX idx_${tabela}_escola (escola_id),
         ADD CONSTRAINT fk_${tabela}_escola FOREIGN KEY (escola_id) REFERENCES escolas(id)`
    );
    // Sem valor por omissão: um INSERT sem escola_id falha em vez de ir parar à escola errada
    await pool.query(`ALTER TABLE ${tabela} ALTER COLUMN escola_id DROP DEFAULT`);
    console.log(`[migração] ${tabela}: escola_id adicionado`);
  }

  // Cor da escola (tema do site da escola); NULL = cor por omissão
  if (!(await colunaExiste('escolas', 'cor'))) {
    await pool.query('ALTER TABLE escolas ADD COLUMN cor VARCHAR(7) NULL AFTER logo');
    console.log('[migração] escolas: coluna cor adicionada');
  }

  // Tempos do horário diário da escola (JSON); NULL = horário padrão (config/horarioSlots.js)
  if (!(await colunaExiste('escolas', 'tempos'))) {
    await pool.query('ALTER TABLE escolas ADD COLUMN tempos TEXT NULL AFTER cor');
    console.log('[migração] escolas: coluna tempos adicionada');
  }

  // Com anos letivos, o nome da turma é único por ano (ver migrarAnosLetivos)
  if (!(await indiceExiste('turmas', 'uq_turmas_ano_nome'))) await unicoPorEscola('turmas', 'nome', 'nome');
  await unicoPorEscola('disciplinas', 'nome', 'nome');
  await unicoPorEscola('professores', 'email', 'email');

  await pool.query(
    "ALTER TABLE utilizadores MODIFY perfil ENUM('admin','secretaria','continuo') NOT NULL DEFAULT 'secretaria'"
  );

  // Faltas registadas pela secretaria fora das aulas: coordenação (2 tempos) e convocatória (1 dia).
  // Cada tempo continua a ser uma linha; as linhas do mesmo registo partilham o mesmo "lote".
  if (!(await colunaExiste('faltas', 'origem'))) {
    await pool.query(
      "ALTER TABLE faltas ADD COLUMN origem ENUM('aula','coordenacao','convocatoria') NOT NULL DEFAULT 'aula' AFTER tipo"
    );
    console.log('[migração] faltas: coluna origem adicionada');
  }
  if (!(await colunaExiste('faltas', 'lote'))) {
    await pool.query('ALTER TABLE faltas ADD COLUMN lote CHAR(24) NULL AFTER origem, ADD INDEX idx_faltas_lote (lote)');
    console.log('[migração] faltas: coluna lote adicionada');
  }

  // Anexo da justificação (ficheiro em uploads/anexos) e o nome original para o mostrar
  if (!(await colunaExiste('faltas', 'anexo'))) {
    await pool.query(
      'ALTER TABLE faltas ADD COLUMN anexo VARCHAR(64) NULL AFTER observacoes, ADD COLUMN anexo_nome VARCHAR(255) NULL AFTER anexo'
    );
    console.log('[migração] faltas: colunas do anexo adicionadas');
  }

  // Quem registou a falta (site ou app). O nome fica guardado para continuar visível se a conta for apagada.
  // Só aparece no site (lista e edição de faltas), nunca nos relatórios exportados.
  if (!(await colunaExiste('faltas', 'registado_por'))) {
    await pool.query(
      'ALTER TABLE faltas ADD COLUMN registado_por INT NULL AFTER anexo_nome, ADD COLUMN registado_por_nome VARCHAR(100) NULL AFTER registado_por'
    );
    console.log('[migração] faltas: colunas de quem registou adicionadas');
  }

  // Palavra-passe definida por outra pessoa (conta nova ou redefinida): o utilizador tem de a mudar ao entrar.
  // As contas que já existiam ficam como estão (0).
  if (!(await colunaExiste('utilizadores', 'mudar_palavra_passe'))) {
    await pool.query('ALTER TABLE utilizadores ADD COLUMN mudar_palavra_passe TINYINT(1) NOT NULL DEFAULT 0 AFTER palavra_passe');
    console.log('[migração] utilizadores: coluna mudar_palavra_passe adicionada');
  }

  // Fotografia do professor (ficheiro em uploads/professores)
  if (!(await colunaExiste('professores', 'foto'))) {
    await pool.query('ALTER TABLE professores ADD COLUMN foto VARCHAR(64) NULL AFTER telefone');
    console.log('[migração] professores: coluna foto adicionada');
  }

  // Contas do painel da plataforma (dono do projeto), separadas dos utilizadores das escolas
  await pool.query(`
    CREATE TABLE IF NOT EXISTS plataforma_admins (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(100) NOT NULL,
      email VARCHAR(150) NOT NULL UNIQUE,
      palavra_passe VARCHAR(255) NOT NULL,
      ativo TINYINT(1) NOT NULL DEFAULT 1,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Acessos do painel ao site de uma escola ("Gerir escola"): o painel cria a linha com um código de uso único
  // (guardado só o hash); o site troca-o por uma sessão própria, que fica ligada a esta linha até sair
  await pool.query(`
    CREATE TABLE IF NOT EXISTS acessos_plataforma (
      id INT AUTO_INCREMENT PRIMARY KEY,
      admin_id INT NOT NULL,
      escola_id INT NOT NULL,
      codigo_hash CHAR(64) NOT NULL UNIQUE,
      voltar_url VARCHAR(255) NOT NULL,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      entrar_ate DATETIME NOT NULL,
      usado_em DATETIME NULL,
      terminado_em DATETIME NULL,
      FOREIGN KEY (admin_id) REFERENCES plataforma_admins(id) ON DELETE CASCADE,
      FOREIGN KEY (escola_id) REFERENCES escolas(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Turmas juntas: uma aula dada a várias turmas ao mesmo tempo é UMA aula (conta uma vez para o professor),
  // com a turma principal em horarios.turma_id e as outras aqui
  await pool.query(`
    CREATE TABLE IF NOT EXISTS horario_turmas_juntas (
      horario_id INT NOT NULL,
      turma_id INT NOT NULL,
      PRIMARY KEY (horario_id, turma_id),
      KEY idx_htj_turma (turma_id),
      CONSTRAINT fk_htj_horario FOREIGN KEY (horario_id) REFERENCES horarios(id) ON DELETE CASCADE,
      CONSTRAINT fk_htj_turma FOREIGN KEY (turma_id) REFERENCES turmas(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await migrarAnosLetivos();
  await separarTurmasJuntas();
}

// Anos letivos: cada turma (e, através dela, cada aula) passa a pertencer a um ano da escola.
// Os anos nascem do texto que as turmas já tinham (turmas.ano_letivo); o mais recente fica em vigor.
async function migrarAnosLetivos() {
  const { anoLetivoAtual } = require('./ui');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS anos_letivos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      escola_id INT NOT NULL,
      nome VARCHAR(9) NOT NULL,
      inicio DATE NOT NULL,
      fim DATE NOT NULL,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_anos_letivos_escola_nome (escola_id, nome),
      CONSTRAINT fk_anos_letivos_escola FOREIGN KEY (escola_id) REFERENCES escolas(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  if (!(await colunaExiste('escolas', 'ano_letivo_id'))) {
    await pool.query('ALTER TABLE escolas ADD COLUMN ano_letivo_id INT NULL AFTER tempos');
    console.log('[migração] escolas: coluna ano_letivo_id adicionada');
  }
  if (await colunaExiste('turmas', 'ano_letivo_id')) return;

  await pool.query('ALTER TABLE turmas ADD COLUMN ano_letivo_id INT NULL AFTER ano_letivo');
  const atual = anoLetivoAtual();
  const valido = (n) => (/^\d{4}\/\d{4}$/.test(String(n || '')) ? n : atual);
  const [linhas] = await pool.query('SELECT DISTINCT escola_id, ano_letivo FROM turmas');
  for (const { escola_id: escolaId, ano_letivo: texto } of linhas) {
    const nome = valido(texto);
    const [a, b] = nome.split('/');
    await pool.query('INSERT IGNORE INTO anos_letivos (escola_id, nome, inicio, fim) VALUES (?, ?, ?, ?)', [escolaId, nome, `${a}-09-01`, `${b}-07-31`]);
    await pool.query(
      `UPDATE turmas t JOIN anos_letivos a ON a.escola_id = t.escola_id AND a.nome = ?
       SET t.ano_letivo_id = a.id, t.ano_letivo = a.nome
       WHERE t.escola_id = ? AND t.ano_letivo_id IS NULL AND t.ano_letivo <=> ?`, [nome, escolaId, texto]
    );
  }
  // Ano em vigor: o mais recente de cada escola (escolas sem turmas ficam com o ano em curso, ao primeiro acesso)
  await pool.query(
    `UPDATE escolas e SET e.ano_letivo_id = (SELECT a.id FROM anos_letivos a WHERE a.escola_id = e.id ORDER BY a.nome DESC LIMIT 1)
     WHERE e.ano_letivo_id IS NULL`
  );
  await pool.query(
    `ALTER TABLE turmas MODIFY ano_letivo_id INT NOT NULL,
       ADD CONSTRAINT fk_turmas_ano_letivo FOREIGN KEY (ano_letivo_id) REFERENCES anos_letivos(id),
       ADD UNIQUE KEY uq_turmas_ano_nome (escola_id, ano_letivo_id, nome)`
  );
  if (await indiceExiste('turmas', 'uq_turmas_escola_nome')) await pool.query('ALTER TABLE turmas DROP INDEX uq_turmas_escola_nome');
  console.log(`[migração] anos letivos criados; turmas ligadas ao seu ano (${linhas.length} grupo(s))`);
}

// Antes, "11º CR+EE" era guardada como uma turma própria. Passa a ser as turmas 11º CR e 11º EE:
// cada aula fica na primeira, com as outras em horario_turmas_juntas, e a turma "CR+EE" desaparece
async function separarTurmasJuntas() {
  const { componentesTurma, ehTurmaJunta } = require('./ui');
  const { chave } = require('./importacao/comum');
  const [turmas] = await pool.query("SELECT id, escola_id, nome, ano_letivo, ano_letivo_id FROM turmas WHERE nome LIKE '%+%'");
  const juntas = turmas.filter((t) => ehTurmaJunta(t.nome));
  if (!juntas.length) return;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const junta of juntas) {
      // Turmas que a compõem (criadas se ainda não existirem)
      const ids = [];
      for (const nome of componentesTurma(junta.nome)) {
        const [mesmas] = await conn.query('SELECT id, nome FROM turmas WHERE escola_id = ? AND ano_letivo_id = ?', [junta.escola_id, junta.ano_letivo_id]);
        const existente = mesmas.find((t) => chave(t.nome) === chave(nome));
        if (existente) ids.push(existente.id);
        else {
          const [r] = await conn.query('INSERT INTO turmas (escola_id, nome, ano_letivo, ano_letivo_id) VALUES (?, ?, ?, ?)', [junta.escola_id, nome, junta.ano_letivo, junta.ano_letivo_id]);
          ids.push(r.insertId);
        }
      }
      const [principal, ...outras] = ids;
      const [aulas] = await conn.query('SELECT id FROM horarios WHERE turma_id = ?', [junta.id]);
      for (const a of aulas) {
        await conn.query('UPDATE horarios SET turma_id = ? WHERE id = ?', [principal, a.id]);
        if (outras.length) await conn.query('INSERT IGNORE INTO horario_turmas_juntas (horario_id, turma_id) VALUES ?', [outras.map((t) => [a.id, t])]);
      }
      // Os professores ligados à turma junta ficam ligados a cada uma das turmas
      const [profs] = await conn.query('SELECT professor_id FROM professor_turmas WHERE turma_id = ?', [junta.id]);
      if (profs.length) {
        await conn.query('INSERT IGNORE INTO professor_turmas (professor_id, turma_id) VALUES ?', [profs.flatMap((p) => ids.map((t) => [p.professor_id, t]))]);
      }
      await conn.query('DELETE FROM horario_turmas_juntas WHERE turma_id = ?', [junta.id]);
      await conn.query('DELETE FROM turmas WHERE id = ?', [junta.id]);
      console.log(`[migração] turma junta "${junta.nome}" separada (${aulas.length} aula(s))`);
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { migrar };
