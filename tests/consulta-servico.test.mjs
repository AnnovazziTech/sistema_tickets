// Chave de serviço só de leitura (/api/consulta): teste de ponta a ponta.
//
// Roda contra servidores LOCAIS já no ar e um Postgres LOCAL com as migrações
// aplicadas. Recusa rodar se o banco ou os servidores não forem 127.0.0.1 ou
// localhost: este teste grava massa ZZTESTE e apaga no fim.
//
// Variáveis (todas obrigatórias):
//   DATABASE_URL                     banco local (o mesmo do servidor principal)
//   TESTE_URL                        servidor com SERVICO_LEITURA_CHAVE, AUTH_SECRET e AUTH_DEV_LOGIN=true
//   SERVICO_LEITURA_CHAVE            a mesma chave do servidor principal
//   AUTH_DEV_PASSWORD                senha do login de desenvolvimento do servidor principal
//   TESTE_LOG_SERVIDOR               arquivo com a saída do servidor principal
//   TESTE_URL_SEM_CHAVE              servidor sem SERVICO_LEITURA_CHAVE
//   TESTE_URL_CHAVE_FORA_DO_FORMATO  servidor com SERVICO_LEITURA_CHAVE fora do formato
//   TESTE_CHAVE_FORA_DO_FORMATO      o valor configurado nesse servidor
//   TESTE_LOG_FORA_DO_FORMATO        arquivo com a saída desse servidor
//
//   node --test tests/consulta-servico.test.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";

function exigir(nome) {
  const valor = process.env[nome];
  if (!valor) throw new Error(`variável ${nome} não definida (ver cabeçalho do teste)`);
  return valor;
}

function exigirLocal(nome, endereco) {
  const host = new URL(endereco).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`${nome} precisa apontar para 127.0.0.1 ou localhost; este teste grava massa ZZTESTE`);
  }
}

const BANCO = exigir("DATABASE_URL");
const URL_A = exigir("TESTE_URL");
const CHAVE = exigir("SERVICO_LEITURA_CHAVE");
const SENHA_DEV = exigir("AUTH_DEV_PASSWORD");
const LOG_A = exigir("TESTE_LOG_SERVIDOR");
const URL_SEM_CHAVE = exigir("TESTE_URL_SEM_CHAVE");
const URL_FORA_DO_FORMATO = exigir("TESTE_URL_CHAVE_FORA_DO_FORMATO");
const CHAVE_FORA_DO_FORMATO = exigir("TESTE_CHAVE_FORA_DO_FORMATO");
const LOG_FORA_DO_FORMATO = exigir("TESTE_LOG_FORA_DO_FORMATO");
exigirLocal("DATABASE_URL", BANCO.replace(/^postgres(ql)?:/, "http:"));
for (const [nome, u] of [
  ["TESTE_URL", URL_A],
  ["TESTE_URL_SEM_CHAVE", URL_SEM_CHAVE],
  ["TESTE_URL_CHAVE_FORA_DO_FORMATO", URL_FORA_DO_FORMATO],
]) exigirLocal(nome, u);

const ROTAS = ["/api/consulta/chamados/resumo", "/api/consulta/chamados/por-mes", "/api/consulta/chamados/abertos"];

// Texto que nunca pode sair por /api/consulta: dado de pessoa da massa, nomes
// de setor/categoria que só existem em meses pequenos e prefixos de protocolo
// dessas categorias.
const PROIBIDOS = [
  "Pessoa Sigilosa",
  "Gestor Sigiloso",
  "Atendente Sigiloso",
  "confidencial",
  "exemplo.test",
  "98765",
  "123.456.789",
  "Licença Sigilosa",
  "ZZTESTE Vale",
  "ZZTESTE Férias",
  "ZZTESTE Benefícios",
  "ZZTESTE Saúde Ocupacional",
  "ZZSIG",
  "ZZFER",
  "ZZVAL",
];
// "respostas" é o campo das respostas do formulário; "primeiraResposta" (prazo) é permitido.
const CHAVES_PROIBIDAS = /titulo|respostas|solicit|responsav|coment|e-?mail|nome|autor|anexo|histor|cpf|salari|usuario|definic|corpo/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;

const db = new pg.Client({ connectionString: BANCO });
const ids = { setor: {}, form: {}, chamado: {} };
const sensiveisDaChave = [CHAVE, CHAVE.slice("tickets_sl_".length)];

// ---------------------------------------------------------------------------
// Utilitários

async function pedir(base, caminho, { metodo = "GET", chave, autorizacao, cabecalhos = {}, corpo, cookie, form } = {}) {
  const h = { ...cabecalhos };
  if (chave !== undefined) h.authorization = `Bearer ${chave}`;
  if (autorizacao !== undefined) h.authorization = autorizacao;
  if (cookie) h.cookie = cookie;
  let body;
  if (corpo !== undefined) {
    h["content-type"] = "application/json";
    body = JSON.stringify(corpo);
  }
  if (form !== undefined) {
    h["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  const r = await fetch(base + caminho, {
    method: metodo,
    headers: h,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(90_000),
  });
  const texto = await r.text();
  let json = null;
  try {
    json = JSON.parse(texto);
  } catch {
    json = null;
  }
  return { status: r.status, texto, json, headers: r.headers };
}

function varrer(resposta, onde) {
  for (const p of PROIBIDOS) assert.ok(!resposta.texto.includes(p), `${onde}: saiu "${p}"`);
  assert.ok(!EMAIL.test(resposta.texto), `${onde}: saiu um e-mail`);
  const visitar = (valor, caminho) => {
    if (Array.isArray(valor)) valor.forEach((v, i) => visitar(v, `${caminho}[${i}]`));
    else if (valor && typeof valor === "object") {
      for (const [k, v] of Object.entries(valor)) {
        assert.ok(!CHAVES_PROIBIDAS.test(k), `${onde}: campo proibido ${caminho}.${k}`);
        visitar(v, `${caminho}.${k}`);
      }
    }
  };
  visitar(resposta.json, "corpo");
}

function recusa(resposta, status, codigo, onde) {
  assert.equal(resposta.status, status, `${onde}: status ${resposta.status} ${resposta.texto.slice(0, 200)}`);
  assert.deepEqual(Object.keys(resposta.json ?? {}).sort(), ["error", "success"], `${onde}: corpo de recusa com campo a mais`);
  assert.equal(resposta.json.success, false, onde);
  assert.equal(resposta.json.error.code, codigo, onde);
}

async function retrato() {
  const tabelas = [
    "tickets.setores",
    "tickets.formularios",
    "tickets.formulario_versoes",
    "tickets.sla_config",
    "tickets.tickets",
    "tickets.ticket_historico",
    "tickets.ticket_comentarios",
    "tickets.usuarios",
    "dho.movimentacao",
  ];
  const r = {};
  for (const t of tabelas) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`,
    );
    r[t] = rows[0];
  }
  return r;
}

async function limpar() {
  await db.query(`DELETE FROM tickets.tickets WHERE setor_id IN (SELECT id FROM tickets.setores WHERE slug LIKE 'zzteste-%')`);
  await db.query(`DELETE FROM tickets.setores WHERE slug LIKE 'zzteste-%'`);
  await db.query(`DELETE FROM tickets.usuarios WHERE email LIKE 'zzteste%'`);
}

// ---------------------------------------------------------------------------
// Massa ZZTESTE

const DEF = {
  versaoSchema: 1,
  titulo: "ZZTESTE formulário",
  campoTitulo: "nomeFuncionario",
  secoes: [
    {
      id: "s1",
      campos: [
        { id: "nomeFuncionario", tipo: "texto", label: "Nome" },
        { id: "novoSalario", tipo: "moeda", label: "Novo salário" },
        { id: "observacoes", tipo: "textarea", label: "Observações" },
      ],
    },
  ],
};

let sequencia = 0;
async function chamado(setor, form, abertura, { status = "concluido", resp = null, fech = null, metaResp = null, metaAtend = null } = {}) {
  sequencia += 1;
  const n = sequencia;
  const { rows } = await db.query(
    `INSERT INTO tickets.tickets (formulario_id, formulario_versao_id, setor_id, titulo, respostas,
        solicitante_usuario_id, solicitante_nome, solicitante_email,
        responsavel_usuario_id, responsavel_nome,
        status, prioridade, data_abertura, data_primeira_resposta, data_fechamento,
        sla_resposta_meta_min, sla_resolucao_meta_min, duracao_minutos)
     VALUES ($1, $2, $3, $4, $5::jsonb, gen_random_uuid(), $6, $7, gen_random_uuid(), 'ZZTESTE Atendente Sigiloso',
        $8::tickets.ticket_status, 0, $9::timestamptz,
        CASE WHEN $10::int IS NULL THEN NULL ELSE $9::timestamptz + make_interval(mins => $10::int) END,
        CASE WHEN $11::int IS NULL THEN NULL ELSE $9::timestamptz + make_interval(mins => $11::int) END,
        $12::int, $13::int, $11::int)
     RETURNING id`,
    [
      ids.form[form].id,
      ids.form[form].versao,
      ids.setor[setor],
      `ZZTESTE Pessoa Sigilosa ${n}`,
      JSON.stringify({
        nomeFuncionario: `ZZTESTE Pessoa Sigilosa ${n}`,
        novoSalario: 98765.43,
        observacoes: `ZZTESTE texto confidencial ${n}, CPF 123.456.789-09`,
      }),
      `ZZTESTE Gestor Sigiloso ${n}`,
      `zzteste.gestor.${n}@exemplo.test`,
      status,
      abertura,
      resp,
      fech,
      metaResp,
      metaAtend,
    ],
  );
  const id = rows[0].id;
  const ano = abertura.slice(0, 4);
  const protocolo = `${ids.form[form].prefixo}-${ano}-${String(id).padStart(5, "0")}`;
  await db.query(`UPDATE tickets.tickets SET protocolo = $1 WHERE id = $2`, [protocolo, id]);
  await db.query(
    `INSERT INTO tickets.ticket_historico (ticket_id, para_status, autor_nome, comentario)
     VALUES ($1, 'aberto', $2, $3)`,
    [id, `ZZTESTE Gestor Sigiloso ${n}`, `ZZTESTE histórico confidencial ${n}`],
  );
  await db.query(
    `INSERT INTO tickets.ticket_comentarios (ticket_id, autor_nome, corpo, anexos)
     VALUES ($1, 'ZZTESTE Atendente Sigiloso', $2, $3::jsonb)`,
    [id, `ZZTESTE comentário confidencial ${n}`, JSON.stringify([{ nome: `zzteste-atestado-${n}.pdf` }])],
  );
  return { id: Number(id), protocolo };
}

const ENORME = 100_000_000; // meta que nunca vence: chamado "no prazo"

before(async () => {
  await db.connect();
  await limpar();

  const setores = [
    ["dho", "ZZTESTE Gente e Gestão"],
    ["dp", "ZZTESTE Departamento Pessoal"],
    ["beneficios", "ZZTESTE Benefícios"],
    ["saude", "ZZTESTE Saúde Ocupacional"],
  ];
  for (const [slug, nome] of setores) {
    const { rows } = await db.query(
      `INSERT INTO tickets.setores (slug, nome) VALUES ($1, $2) RETURNING id`,
      [`zzteste-${slug}`, nome],
    );
    ids.setor[slug] = rows[0].id;
  }
  const forms = [
    ["mov", "dho", "ZZTESTE Movimentação", "ZZMOV"],
    ["fer", "dho", "ZZTESTE Férias", "ZZFER"],
    ["fol", "dp", "ZZTESTE Folha", "ZZFOL"],
    ["res", "dp", "ZZTESTE Rescisão", "ZZRES"],
    ["val", "beneficios", "ZZTESTE Vale", "ZZVAL"],
    ["sig", "saude", "ZZTESTE Licença Sigilosa", "ZZSIG"],
  ];
  for (const [chave, setor, nome, prefixo] of forms) {
    const f = await db.query(
      `INSERT INTO tickets.formularios (setor_id, slug, nome, prefixo_protocolo) VALUES ($1, $2, $3, $4) RETURNING id`,
      [ids.setor[setor], `zzteste-${chave}`, nome, prefixo],
    );
    const v = await db.query(
      `INSERT INTO tickets.formulario_versoes (formulario_id, versao, definicao, status, publicado_em)
       VALUES ($1, 1, $2::jsonb, 'publicada', now()) RETURNING id`,
      [f.rows[0].id, JSON.stringify(DEF)],
    );
    await db.query(`UPDATE tickets.formularios SET versao_publicada_id = $1 WHERE id = $2`, [v.rows[0].id, f.rows[0].id]);
    ids.form[chave] = { id: f.rows[0].id, versao: v.rows[0].id, prefixo };
  }
  await db.query(
    `INSERT INTO tickets.usuarios (id, email, nome, papel) VALUES (gen_random_uuid(), 'zzteste.pessoa@exemplo.test', 'ZZTESTE Pessoa Sigilosa', 'GESTOR')`,
  );

  const fechado = { status: "concluido", resp: 60, fech: 120 };
  const emAbertoNoPrazo = (status) => ({ status, resp: status === "aberto" ? null : 60, metaResp: ENORME, metaAtend: ENORME });
  const dia = (mes, d, h = 10) => `2024-${mes}-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00-03:00`;

  // Jan/2024: dho 6 (mov 5 + fer 1), dp 7 (fol 3 + res 4), beneficios 1, saude 1.
  ids.chamado.janMovAberto = await chamado("dho", "mov", dia("01", 2), emAbertoNoPrazo("aprovado"));
  for (let i = 0; i < 4; i++) await chamado("dho", "mov", dia("01", 3 + i), fechado);
  await chamado("dho", "fer", dia("01", 8), fechado);
  for (let i = 0; i < 3; i++) await chamado("dp", "fol", dia("01", 9 + i), fechado);
  for (let i = 0; i < 4; i++) await chamado("dp", "res", dia("01", 12 + i), fechado);
  await chamado("beneficios", "val", dia("01", 17), fechado);
  ids.chamado.janSigAberto = await chamado("saude", "sig", dia("01", 18), emAbertoNoPrazo("aguardando_solicitante"));

  // Fev/2024: dho 6 (mov 5 + fer 1), dp 4 (fol 4).
  for (let i = 0; i < 5; i++) await chamado("dho", "mov", dia("02", 2 + i), fechado);
  ids.chamado.fevFerAberto = await chamado("dho", "fer", dia("02", 8), emAbertoNoPrazo("aberto"));
  for (let i = 0; i < 4; i++) await chamado("dp", "fol", dia("02", 9 + i), fechado);

  // Mar/2024: dho 3 (mov), dp 3 (fol), com prazos para conferir as contas.
  const meta = { metaResp: 60, metaAtend: 600 };
  await chamado("dho", "mov", dia("03", 10, 9), { status: "concluido", resp: 30, fech: 300, ...meta });
  await chamado("dho", "mov", dia("03", 10, 10), { status: "concluido", resp: 120, fech: 900, ...meta });
  await chamado("dho", "mov", dia("03", 10, 11), { status: "cancelado", resp: 60, fech: 600, ...meta });
  ids.chamado.marEmAnalise = await chamado("dp", "fol", dia("03", 11, 9), { status: "em_analise", resp: 10, ...meta });
  ids.chamado.marAtrasado = await chamado("dp", "fol", dia("03", 11, 10), { status: "aberto", ...meta });
  ids.chamado.marSemPrazo = await chamado("dp", "fol", dia("03", 11, 11), { status: "aberto" });

  // Jun/2023: um chamado em aberto, usado no teste de sessão de pessoa.
  ids.chamado.sessao = await chamado("dho", "mov", "2023-06-15T10:00:00-03:00", emAbertoNoPrazo("aberto"));
});

after(async () => {
  await limpar();
  await db.end();
});

const comChave = (caminho, extra = {}) => pedir(URL_A, caminho, { chave: CHAVE, ...extra });

// ---------------------------------------------------------------------------
// Rotas da lista, com a chave

test("resumo do período: totais, quebras e sigilo de mês pequeno", async () => {
  const r = await comChave("/api/consulta/chamados/resumo?de=2024-01&ate=2024-03");
  assert.equal(r.status, 200, r.texto);
  varrer(r, "resumo");
  assert.equal(r.headers.get("cache-control"), "no-store");
  const d = r.json.data;
  assert.deepEqual(d.periodo.de, "2024-01");
  assert.equal(d.totais.total, 31);
  assert.equal(d.regraDeSigilo.minimoPorMes, 3);

  const setor = Object.fromEntries(d.porSetor.map((s) => [s.setor, s.total]));
  assert.deepEqual(setor, {
    "ZZTESTE Departamento Pessoal": 14,
    "ZZTESTE Gente e Gestão": 9,
    "Outros setores": 8,
  });
  const cat = Object.fromEntries(d.porCategoria.map((c) => [`${c.setor} / ${c.categoria}`, c.total]));
  assert.deepEqual(cat, {
    "ZZTESTE Departamento Pessoal / ZZTESTE Folha": 10,
    "ZZTESTE Departamento Pessoal / ZZTESTE Rescisão": 4,
    "ZZTESTE Gente e Gestão / ZZTESTE Movimentação": 3,
    "ZZTESTE Gente e Gestão / Outras categorias": 6,
    "Outros setores / Outras categorias": 8,
  });
  const status = Object.fromEntries(d.porStatus.map((s) => [s.status, s.total]));
  assert.deepEqual(status, { concluido: 24, cancelado: 1, em_analise: 1, aberto: 3, aguardando_solicitante: 1, aprovado: 1 });
  assert.deepEqual(d.porPrioridade.map((p) => [p.prioridade, p.total]), [[0, 31]]);

  assert.equal(d.situacaoAtual.emAberto, 7);
  assert.equal(d.situacaoAtual.atrasados, 2);
  assert.equal(d.situacaoAtual.semPrazo, 1);
});

test("resumo de um mês: tempos médios e % no prazo", async () => {
  const r = await comChave("/api/consulta/chamados/resumo?de=2024-03&ate=2024-03");
  assert.equal(r.status, 200, r.texto);
  varrer(r, "resumo março");
  const t = r.json.data.totais;
  assert.deepEqual(
    {
      total: t.total,
      emAberto: t.emAberto,
      fechados: t.fechados,
      atrasados: t.atrasados,
      atrasadosPrimeiraResposta: t.atrasadosPrimeiraResposta,
      atrasadosAtendimento: t.atrasadosAtendimento,
      semPrazo: t.semPrazo,
      tempoMedioPrimeiraRespostaMin: t.tempoMedioPrimeiraRespostaMin,
      tempoMedioAtendimentoMin: t.tempoMedioAtendimentoMin,
      pctPrimeiraRespostaNoPrazo: t.pctPrimeiraRespostaNoPrazo,
      pctAtendimentoNoPrazo: t.pctAtendimentoNoPrazo,
    },
    {
      total: 6,
      emAberto: 3,
      fechados: 3,
      atrasados: 2,
      atrasadosPrimeiraResposta: 1,
      atrasadosAtendimento: 2,
      semPrazo: 1,
      tempoMedioPrimeiraRespostaMin: 55,
      tempoMedioAtendimentoMin: 600,
      pctPrimeiraRespostaNoPrazo: 60,
      pctAtendimentoNoPrazo: 40,
    },
  );
  const dp = r.json.data.porSetor.find((s) => s.setor === "ZZTESTE Departamento Pessoal");
  assert.equal(dp.tempoMedioPrimeiraRespostaMin, 10);
  assert.equal(dp.tempoMedioAtendimentoMin, null);
  assert.equal(dp.pctPrimeiraRespostaNoPrazo, 50);
  assert.equal(dp.pctAtendimentoNoPrazo, 0);
  const dho = r.json.data.porSetor.find((s) => s.setor === "ZZTESTE Gente e Gestão");
  assert.equal(dho.tempoMedioPrimeiraRespostaMin, 70);
  assert.equal(dho.pctAtendimentoNoPrazo, 66.7);
});

test("por mês: cada mês com o seu agrupamento", async () => {
  const r = await comChave("/api/consulta/chamados/por-mes?de=2024-01&ate=2024-04");
  assert.equal(r.status, 200, r.texto);
  varrer(r, "por-mes");
  const meses = Object.fromEntries(r.json.data.meses.map((m) => [m.mes, m]));
  assert.deepEqual(Object.keys(meses), ["2024-01", "2024-02", "2024-03", "2024-04"]);
  assert.equal(meses["2024-04"].total, 0);

  const cat = (m) => Object.fromEntries(meses[m].porCategoria.map((c) => [`${c.setor} / ${c.categoria}`, c.total]));
  const set = (m) => Object.fromEntries(meses[m].porSetor.map((s) => [s.setor, s.total]));
  // Jan: dho (6) entra em "Outros setores" junto com os dois setores de 1 chamado.
  assert.deepEqual(set("2024-01"), { "ZZTESTE Departamento Pessoal": 7, "Outros setores": 8 });
  assert.deepEqual(cat("2024-01"), {
    "ZZTESTE Departamento Pessoal / ZZTESTE Rescisão": 4,
    "ZZTESTE Departamento Pessoal / ZZTESTE Folha": 3,
    "Outros setores / Outras categorias": 8,
  });
  // Fev: Férias (1) não fica sozinha em "Outras": Movimentação (5) vai junto.
  assert.deepEqual(set("2024-02"), { "ZZTESTE Gente e Gestão": 6, "ZZTESTE Departamento Pessoal": 4 });
  assert.deepEqual(cat("2024-02"), {
    "ZZTESTE Departamento Pessoal / ZZTESTE Folha": 4,
    "ZZTESTE Gente e Gestão / Outras categorias": 6,
  });
  assert.deepEqual(cat("2024-03"), {
    "ZZTESTE Gente e Gestão / ZZTESTE Movimentação": 3,
    "ZZTESTE Departamento Pessoal / ZZTESTE Folha": 3,
  });
});

test("abertos: lista sem pessoa, rótulos do mês e protocolo só com categoria visível", async () => {
  const r = await comChave("/api/consulta/chamados/abertos");
  assert.equal(r.status, 200, r.texto);
  varrer(r, "abertos");
  assert.deepEqual(r.json.paginacao, { pagina: 1, porPagina: 50, total: 7, totalPaginas: 1 });
  const porNumero = Object.fromEntries(r.json.data.map((c) => [c.numero, c]));
  assert.deepEqual(
    Object.keys(r.json.data[0]).sort(),
    [
      "abertoEm",
      "atrasadoAtendimento",
      "atrasadoPrimeiraResposta",
      "categoria",
      "diasEmAberto",
      "numero",
      "prazoAtendimento",
      "prazoPrimeiraResposta",
      "primeiraRespostaEm",
      "prioridade",
      "protocolo",
      "setor",
      "situacaoPrazo",
      "status",
      "statusRotulo",
    ],
  );

  const sig = porNumero[ids.chamado.janSigAberto.id];
  assert.deepEqual(
    [sig.setor, sig.categoria, sig.protocolo, sig.status, sig.situacaoPrazo, sig.abertoEm],
    ["Outros setores", "Outras categorias", null, "aguardando_solicitante", "no_prazo", "2024-01-18"],
  );
  const fer = porNumero[ids.chamado.fevFerAberto.id];
  assert.deepEqual([fer.setor, fer.categoria, fer.protocolo], ["ZZTESTE Gente e Gestão", "Outras categorias", null]);

  const atrasado = porNumero[ids.chamado.marAtrasado.id];
  assert.equal(atrasado.setor, "ZZTESTE Departamento Pessoal");
  assert.equal(atrasado.categoria, "ZZTESTE Folha");
  assert.equal(atrasado.protocolo, ids.chamado.marAtrasado.protocolo);
  assert.equal(atrasado.situacaoPrazo, "atrasado");
  assert.equal(atrasado.atrasadoPrimeiraResposta, true);
  assert.equal(atrasado.atrasadoAtendimento, true);
  assert.equal(atrasado.primeiraRespostaEm, null);
  assert.equal(atrasado.prazoPrimeiraResposta, "2024-03-11");
  assert.ok(atrasado.diasEmAberto > 300);

  const analise = porNumero[ids.chamado.marEmAnalise.id];
  assert.deepEqual(
    [analise.situacaoPrazo, analise.atrasadoPrimeiraResposta, analise.atrasadoAtendimento, analise.primeiraRespostaEm],
    ["atrasado", false, true, "2024-03-11"],
  );
  const sem = porNumero[ids.chamado.marSemPrazo.id];
  assert.deepEqual([sem.situacaoPrazo, sem.prazoPrimeiraResposta, sem.prazoAtendimento], ["sem_prazo", null, null]);

  // Mais antigo primeiro.
  assert.equal(r.json.data[0].numero, ids.chamado.sessao.id);
});

test("abertos: filtros e paginação", async () => {
  const atrasados = await comChave("/api/consulta/chamados/abertos?situacaoPrazo=atrasado");
  assert.deepEqual(
    atrasados.json.data.map((c) => c.numero).sort((a, b) => a - b),
    [ids.chamado.marEmAnalise.id, ids.chamado.marAtrasado.id].sort((a, b) => a - b),
  );
  const semPrazo = await comChave("/api/consulta/chamados/abertos?situacaoPrazo=sem_prazo");
  assert.deepEqual(semPrazo.json.data.map((c) => c.numero), [ids.chamado.marSemPrazo.id]);
  const emAnalise = await comChave("/api/consulta/chamados/abertos?status=em_analise");
  assert.deepEqual(emAnalise.json.data.map((c) => c.numero), [ids.chamado.marEmAnalise.id]);

  const vistos = [];
  for (let pagina = 1; pagina <= 4; pagina++) {
    const p = await comChave(`/api/consulta/chamados/abertos?porPagina=2&pagina=${pagina}`);
    assert.equal(p.status, 200);
    varrer(p, `abertos página ${pagina}`);
    assert.deepEqual(p.json.paginacao, { pagina, porPagina: 2, total: 7, totalPaginas: 4 });
    vistos.push(...p.json.data.map((c) => c.numero));
  }
  assert.equal(new Set(vistos).size, 7);
});

test("período padrão e HEAD também passam pela varredura", async () => {
  for (const rota of ROTAS) {
    const r = await comChave(rota);
    assert.equal(r.status, 200, `${rota}: ${r.texto.slice(0, 200)}`);
    varrer(r, rota);
    const h = await comChave(rota, { metodo: "HEAD" });
    assert.equal(h.status, 200, `HEAD ${rota}`);
    assert.equal(h.texto, "");
  }
});

test("parâmetro desconhecido, repetido ou fora do formato: 400 sem ecoar o valor", async () => {
  const casos = [
    "/api/consulta/chamados/resumo?de=2024-05&ate=2024-01",
    "/api/consulta/chamados/resumo?de=2020-01&ate=2024-01",
    "/api/consulta/chamados/resumo?de=2024-13",
    "/api/consulta/chamados/resumo?de=zz-eco-teste",
    "/api/consulta/chamados/resumo?setor=zz-eco-teste",
    "/api/consulta/chamados/por-mes?de=2024-01&de=2024-02",
    "/api/consulta/chamados/abertos?pagina=0",
    "/api/consulta/chamados/abertos?pagina=1.5",
    "/api/consulta/chamados/abertos?porPagina=201",
    "/api/consulta/chamados/abertos?status=concluido",
    "/api/consulta/chamados/abertos?situacaoPrazo=zz-eco-teste",
    "/api/consulta/chamados/abertos?categoria=1",
  ];
  for (const caso of casos) {
    const r = await comChave(caso);
    recusa(r, 400, "PARAMETRO_INVALIDO", caso);
    assert.ok(!r.texto.includes("zz-eco-teste"), `${caso}: ecoou o valor`);
  }
});

// ---------------------------------------------------------------------------
// Fora da lista, escrita e chave errada

test("mais de 20 caminhos fora da lista: 403 FORA_DO_ESCOPO, sem dado", async () => {
  const t = ids.chamado.sessao.id;
  const f = ids.form.mov.id;
  const caminhos = [
    "/",
    "/login",
    "/sem-acesso",
    "/tickets",
    `/tickets/${t}`,
    "/zzteste-dho",
    "/zzteste-dho/zzteste-mov",
    "/admin/dashboard",
    "/admin/setores",
    "/admin/builder",
    `/admin/builder/${f}`,
    "/api/health",
    "/api/auth/session",
    "/api/auth/csrf",
    "/api/auth/providers",
    "/api/auth/signin",
    "/api/auth/sso/callback?token=zz",
    "/api/setores",
    "/api/formularios",
    "/api/movimentacao",
    `/api/tickets/${t}/status`,
    "/api/consulta",
    "/api/consulta/chamados",
    "/api/consulta/chamados/resumo/extra",
    "/api/consulta/chamados/RESUMO",
    "/api/consulta/chamados/abertos/1",
    "/api/consulta/chamados/resumo.json",
    "/api/consulta/setores",
    "/favicon.ico",
    "/_next/static/chunks/zzteste.js",
  ];
  assert.ok(caminhos.length > 20);
  for (const caminho of caminhos) {
    const r = await comChave(caminho);
    recusa(r, 403, "FORA_DO_ESCOPO", caminho);
    assert.equal(r.headers.get("set-cookie"), null, `${caminho}: criou cookie`);
  }
});

test("escrita com a chave em várias rotas: 403 SOMENTE_LEITURA e banco inalterado", async () => {
  const antes = await retrato();
  const t = ids.chamado.sessao.id;
  const f = ids.form.mov.id;
  const escritas = [
    ["POST", "/api/abrir/zzteste-dho/zzteste-mov", { nomeFuncionario: "ZZTESTE Pessoa Sigilosa X" }],
    ["POST", "/api/movimentacao", { nomeFuncionario: "ZZTESTE Pessoa Sigilosa X" }],
    ["POST", "/api/setores", { slug: "zzteste-novo", nome: "ZZTESTE novo" }],
    ["POST", "/api/formularios", { setorId: ids.setor.dho, slug: "zzteste-novo", nome: "x", prefixo: "ZZN" }],
    ["PUT", `/api/formularios/${f}`, { def: DEF }],
    ["POST", `/api/formularios/${f}/publicar`, { def: DEF }],
    ["PATCH", `/api/tickets/${t}/status`, { status: "concluido" }],
    ["POST", `/api/tickets/${t}/comentarios`, { corpo: "ZZTESTE" }],
    ["POST", `/api/tickets/${t}/assumir`, {}],
    ["POST", "/api/consulta/chamados/resumo", {}],
    ["PUT", "/api/consulta/chamados/por-mes", {}],
    ["PATCH", "/api/consulta/chamados/abertos", {}],
    ["DELETE", "/api/consulta/chamados/abertos", undefined],
    ["POST", "/api/auth/callback/dev", undefined],
    ["POST", "/api/auth/signout", undefined],
    ["POST", "/", {}],
    ["OPTIONS", "/api/consulta/chamados/resumo", undefined],
  ];
  for (const [metodo, caminho, corpo] of escritas) {
    const r = await comChave(caminho, { metodo, corpo });
    recusa(r, 403, "SOMENTE_LEITURA", `${metodo} ${caminho}`);
  }
  assert.deepEqual(await retrato(), antes, "o banco mudou depois das escritas com a chave");
});

test("sem chave, chave errada ou sem prefixo: 401 nas rotas da lista", async () => {
  const semPrefixo = CHAVE.slice("tickets_sl_".length);
  const tentativas = [
    ["sem cabeçalho", {}],
    ["chave errada", { chave: `tickets_sl_${"0".repeat(64)}` }],
    ["sem prefixo", { chave: semPrefixo }],
    ["outro prefixo", { chave: `cargos_sl_${semPrefixo}` }],
    ["prefixo em maiúsculas", { chave: `TICKETS_SL_${semPrefixo}` }],
    ["um caractere a mais", { chave: `${CHAVE}x` }],
    ["um caractere a menos", { chave: CHAVE.slice(0, -1) }],
    ["esquema Basic", { autorizacao: `Basic ${Buffer.from(CHAVE).toString("base64")}` }],
    ["cabeçalho X-Api-Key", { cabecalhos: { "x-api-key": CHAVE } }],
    ["Bearer vazio", { autorizacao: "Bearer " }],
  ];
  for (const rota of ROTAS) {
    for (const [nome, extra] of tentativas) {
      const r = await pedir(URL_A, rota, extra);
      recusa(r, 401, "NAO_AUTORIZADO", `${rota} (${nome})`);
    }
    const naUrl = await pedir(URL_A, `${rota}?chave=${encodeURIComponent(CHAVE)}`);
    recusa(naUrl, 401, "NAO_AUTORIZADO", `${rota} (chave na URL)`);
  }
});

test("servidor sem a variável: recurso desligado, resto no ar", async () => {
  for (const rota of ROTAS) recusa(await pedir(URL_SEM_CHAVE, rota, { chave: CHAVE }), 401, "NAO_AUTORIZADO", rota);
  recusa(await pedir(URL_SEM_CHAVE, "/api/setores", { chave: CHAVE }), 403, "FORA_DO_ESCOPO", "setores");
  recusa(await pedir(URL_SEM_CHAVE, "/api/setores", { metodo: "POST", chave: CHAVE, corpo: {} }), 403, "SOMENTE_LEITURA", "POST");
  const saude = await pedir(URL_SEM_CHAVE, "/api/health");
  assert.equal(saude.status, 200);
});

test("valor fora do formato: desligado, erro no log uma vez e sem o valor", async () => {
  for (let i = 0; i < 3; i++) {
    for (const rota of ROTAS) {
      recusa(await pedir(URL_FORA_DO_FORMATO, rota, { chave: CHAVE_FORA_DO_FORMATO }), 401, "NAO_AUTORIZADO", rota);
    }
  }
  assert.equal((await pedir(URL_FORA_DO_FORMATO, "/api/health")).status, 200);
  const log = readFileSync(LOG_FORA_DO_FORMATO, "utf8");
  const erros = log.split("\n").filter((l) => l.includes("chave de serviço fora do formato"));
  assert.equal(erros.length, 1, `esperava 1 linha de erro, vieram ${erros.length}`);
  assert.equal(JSON.parse(erros[0]).level, 50);
  assert.ok(!log.includes(CHAVE_FORA_DO_FORMATO), "o valor configurado apareceu no log");
});

// ---------------------------------------------------------------------------
// Sessão de pessoa

async function entrar(papel) {
  const csrf = await pedir(URL_A, "/api/auth/csrf");
  const cookies = new Map();
  const guardar = (resposta) => {
    for (const c of resposta.headers.getSetCookie()) {
      const [par] = c.split(";");
      const [nome, ...valor] = par.split("=");
      cookies.set(nome, valor.join("="));
    }
  };
  guardar(csrf);
  const cookie = () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  const login = await pedir(URL_A, "/api/auth/callback/dev", {
    metodo: "POST",
    cookie: cookie(),
    form: {
      csrfToken: csrf.json.csrfToken,
      email: `zzteste.${papel.toLowerCase()}@grupofaj.com.br`,
      papel,
      setor: "",
      senha: SENHA_DEV,
      callbackUrl: "/",
    },
  });
  assert.ok([302, 303].includes(login.status), `login ${papel}: ${login.status}`);
  guardar(login);
  assert.ok([...cookies.keys()].some((k) => k.includes("session-token")), `login ${papel}: sem cookie de sessão`);
  return cookie();
}

test("sessão de pessoa funciona como antes e não abre /api/consulta", async () => {
  // Sem sessão: como antes.
  const anonimoTela = await pedir(URL_A, "/tickets");
  assert.equal(anonimoTela.status, 307);
  assert.match(anonimoTela.headers.get("location") ?? "", /\/login/);
  const anonimoApi = await pedir(URL_A, "/api/setores");
  assert.equal(anonimoApi.status, 403);
  assert.equal(anonimoApi.json.error, "Acesso restrito.");

  const admin = await entrar("ADMIN");
  const sessao = await pedir(URL_A, "/api/auth/session", { cookie: admin });
  assert.equal(sessao.json.user.papel, "ADMIN");
  const fila = await pedir(URL_A, "/tickets", { cookie: admin });
  assert.equal(fila.status, 200);
  assert.ok(fila.texto.includes(ids.chamado.sessao.protocolo), "a fila de tickets não mostrou o chamado");
  const detalhe = await pedir(URL_A, `/tickets/${ids.chamado.sessao.id}`, { cookie: admin });
  assert.equal(detalhe.status, 200);
  assert.ok(detalhe.texto.includes("ZZTESTE Pessoa Sigilosa"), "a tela de detalhe deixou de mostrar o pedido");
  assert.equal((await pedir(URL_A, "/admin/dashboard", { cookie: admin })).status, 200);
  const setores = await pedir(URL_A, "/api/setores", { cookie: admin });
  assert.equal(setores.status, 200);
  assert.ok(Array.isArray(setores.json.setores));
  const mudou = await pedir(URL_A, `/api/tickets/${ids.chamado.sessao.id}/status`, {
    metodo: "PATCH",
    cookie: admin,
    corpo: { status: "em_analise" },
  });
  assert.equal(mudou.status, 200, mudou.texto);
  const { rows } = await db.query(`SELECT status::text AS s FROM tickets.tickets WHERE id = $1`, [ids.chamado.sessao.id]);
  assert.equal(rows[0].s, "em_analise");

  // A sessão de pessoa não abre as rotas da chave.
  for (const rota of ROTAS) recusa(await pedir(URL_A, rota, { cookie: admin }), 401, "NAO_AUTORIZADO", `${rota} com sessão`);
  // Sessão + chave numa rota de pessoa: a chave manda, e é recusada.
  recusa(await pedir(URL_A, "/api/setores", { cookie: admin, chave: CHAVE }), 403, "FORA_DO_ESCOPO", "setores com sessão e chave");
  recusa(await pedir(URL_A, "/tickets", { cookie: admin, chave: CHAVE }), 403, "FORA_DO_ESCOPO", "tela com sessão e chave");

  const gestor = await entrar("GESTOR");
  const restrito = await pedir(URL_A, "/admin/dashboard", { cookie: gestor });
  assert.equal(restrito.status, 307);
  assert.match(restrito.headers.get("location") ?? "", /\/sem-acesso/);
});

// ---------------------------------------------------------------------------
// Log

test("log: decisões em JSON com origem cerebro, sem chave e sem dado de pessoa", async () => {
  const log = readFileSync(LOG_A, "utf8");
  for (const s of sensiveisDaChave) assert.ok(!log.includes(s), "a chave apareceu no log");
  for (const p of ["Pessoa Sigilosa", "Gestor Sigiloso", "Atendente Sigiloso", "confidencial", "exemplo.test"]) {
    assert.ok(!log.includes(p), `"${p}" apareceu no log`);
  }
  const decisoes = log
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l))
    .filter((l) => l.origem === "cerebro");
  const tem = (filtro) => decisoes.some((l) => Object.entries(filtro).every(([k, v]) => l[k] === v));
  assert.ok(tem({ metodo: "GET", rota: "/api/consulta/chamados/resumo", decisao: "liberada" }));
  assert.ok(tem({ metodo: "GET", rota: "/api/health", decisao: "recusada", motivo: "FORA_DO_ESCOPO" }));
  assert.ok(tem({ metodo: "PATCH", decisao: "recusada", motivo: "SOMENTE_LEITURA" }));
  assert.ok(tem({ rota: "/api/consulta/chamados/abertos", decisao: "recusada", motivo: "CHAVE_INVALIDA" }));
  assert.ok(tem({ rota: "/api/consulta/chamados/abertos", decisao: "recusada", motivo: "SEM_CHAVE" }));
  for (const l of decisoes) {
    assert.equal(typeof l.decisao, "string");
    assert.equal(typeof l.rota, "string");
  }
});
