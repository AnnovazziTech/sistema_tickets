// Autorização dos chamados: abertura, leitura, fila e gestão (status, comentário, assumir).
//
// Roda contra um servidor LOCAL já no ar e um Postgres LOCAL com as migrações e o seed
// aplicados (npm run migrate && npm run seed). Recusa rodar se o banco ou o servidor não
// forem 127.0.0.1 ou localhost: grava massa ZZTESTE e apaga no fim.
//
// Variáveis (todas obrigatórias):
//   DATABASE_URL           banco local (o mesmo do servidor)
//   TESTE_URL              servidor com AUTH_SECRET, AUTH_DEV_LOGIN=true e SERVICO_LEITURA_CHAVE
//   AUTH_DEV_PASSWORD      senha do login de desenvolvimento do servidor
//   SERVICO_LEITURA_CHAVE  a mesma chave do servidor
//   TESTE_LOG_SERVIDOR     arquivo com a saída do servidor
//
//   node --test tests/acesso-chamados.test.mjs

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
const URL_BASE = exigir("TESTE_URL");
const SENHA_DEV = exigir("AUTH_DEV_PASSWORD");
const CHAVE = exigir("SERVICO_LEITURA_CHAVE");
const LOG = exigir("TESTE_LOG_SERVIDOR");
exigirLocal("DATABASE_URL", BANCO.replace(/^postgres(ql)?:/, "http:"));
exigirLocal("TESTE_URL", URL_BASE);

const SETOR_A = "zzteste-acesso-a";
const SETOR_B = "zzteste-acesso-b";
const FORM = "pedido";
const DOMINIO = "@grupofaj.com.br";
const EMAIL = {
  admin: `zzteste.admin.acesso${DOMINIO}`,
  gestorA: `zzteste.gestor.a${DOMINIO}`,
  membroA: `zzteste.membro.a${DOMINIO}`,
  semSetor: `zzteste.semsetor${DOMINIO}`,
  gestorSemSetor: `zzteste.gestor.semsetor${DOMINIO}`,
  outraPessoa: `zzteste.outra.pessoa${DOMINIO}`,
};
// Texto que só existe no chamado do setor B de outra pessoa: nunca pode vazar.
const SIGILO_B = ["ZZTESTE Funcionario B", "98.765,43", "98765"];
const FORJADO = "zzteste.forjado@exemplo.test";

const db = new pg.Client({ connectionString: BANCO });
const ids = { setor: {}, chamado: {} };
const protocolo = {};

// ---------------------------------------------------------------------------
// Utilitários

async function pedir(caminho, { metodo = "GET", cookie, corpo, chave, rsc = false, form } = {}) {
  const h = {};
  if (cookie) h.cookie = cookie;
  if (chave) h.authorization = `Bearer ${chave}`;
  if (rsc) h.rsc = "1";
  let body;
  if (corpo !== undefined) {
    h["content-type"] = "application/json";
    body = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  }
  if (form !== undefined) {
    h["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  const r = await fetch(URL_BASE + caminho, {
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

async function entrar(email, papel, setor = "") {
  const cookies = new Map();
  const guardar = (resposta) => {
    for (const c of resposta.headers.getSetCookie()) {
      const [par] = c.split(";");
      const [nome, ...valor] = par.split("=");
      cookies.set(nome, valor.join("="));
    }
  };
  const csrf = await pedir("/api/auth/csrf");
  guardar(csrf);
  const cookie = () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  const login = await pedir("/api/auth/callback/dev", {
    metodo: "POST",
    cookie: cookie(),
    form: { csrfToken: csrf.json.csrfToken, email, papel, setor, senha: SENHA_DEV, callbackUrl: "/" },
  });
  assert.ok([302, 303].includes(login.status), `login ${email}: ${login.status}`);
  guardar(login);
  assert.ok([...cookies.keys()].some((k) => k.includes("session-token")), `login ${email}: sem cookie de sessão`);
  return cookie();
}

function semSigilo(resposta, onde, proibidos = SIGILO_B) {
  for (const p of proibidos) assert.ok(!resposta.texto.includes(p), `${onde}: saiu "${p}"`);
}

function vaiParaLogin(resposta, onde) {
  assert.equal(resposta.status, 307, `${onde}: status ${resposta.status}`);
  assert.match(resposta.headers.get("location") ?? "", /\/login/, `${onde}: não foi para o login`);
}

/** Retrato das tabelas que a gestão grava: igual antes e depois = nada gravado. */
async function retrato() {
  const r = {};
  for (const t of ["tickets.tickets", "tickets.ticket_historico", "tickets.ticket_comentarios"]) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`,
    );
    r[t] = rows[0];
  }
  return r;
}

async function linha(id) {
  const { rows } = await db.query(
    `SELECT status::text AS status, responsavel_nome, solicitante_nome, solicitante_email, solicitante_usuario_id,
            respostas, row_to_json(t)::text AS bruto
       FROM tickets.tickets t WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function limpar() {
  await db.query(
    `DELETE FROM tickets.tickets
      WHERE setor_id IN (SELECT id FROM tickets.setores WHERE slug LIKE 'zzteste-acesso-%')
         OR titulo LIKE 'ZZTESTE Acesso%'`,
  );
  await db.query(`DELETE FROM tickets.setores WHERE slug LIKE 'zzteste-acesso-%'`);
}

// ---------------------------------------------------------------------------
// Massa ZZTESTE

const DEF = {
  versaoSchema: 1,
  titulo: "ZZTESTE pedido",
  campoTitulo: "nomeFuncionario",
  secoes: [
    {
      id: "s1",
      campos: [
        { id: "nomeFuncionario", tipo: "texto", label: "Nome do funcionário", obrigatorio: true },
        { id: "novoSalario", tipo: "moeda", label: "Novo salário" },
        { id: "solicitanteNome", tipo: "texto", label: "Seu nome" },
        { id: "solicitanteEmail", tipo: "email", label: "Seu e-mail" },
      ],
    },
  ],
};

async function criarSetor(slug, prefixo) {
  const s = await db.query(
    `INSERT INTO tickets.setores (slug, nome) VALUES ($1, $2) RETURNING id`,
    [slug, `ZZTESTE ${slug}`],
  );
  const f = await db.query(
    `INSERT INTO tickets.formularios (setor_id, slug, nome, prefixo_protocolo) VALUES ($1, $2, 'ZZTESTE Pedido', $3) RETURNING id`,
    [s.rows[0].id, FORM, prefixo],
  );
  const v = await db.query(
    `INSERT INTO tickets.formulario_versoes (formulario_id, versao, definicao, status, publicado_em)
     VALUES ($1, 1, $2::jsonb, 'publicada', now()) RETURNING id`,
    [f.rows[0].id, JSON.stringify(DEF)],
  );
  await db.query(`UPDATE tickets.formularios SET versao_publicada_id = $1 WHERE id = $2`, [v.rows[0].id, f.rows[0].id]);
  return { setor: s.rows[0].id, form: f.rows[0].id, versao: v.rows[0].id, prefixo };
}

async function chamado(nome, setor, titulo, solicitanteEmail, salario) {
  const { rows } = await db.query(
    `INSERT INTO tickets.tickets (formulario_id, formulario_versao_id, setor_id, titulo, respostas,
        solicitante_nome, solicitante_email)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING id`,
    [
      setor.form,
      setor.versao,
      setor.setor,
      titulo,
      JSON.stringify({ nomeFuncionario: titulo, novoSalario: salario }),
      solicitanteEmail.split("@")[0],
      solicitanteEmail,
    ],
  );
  const id = rows[0].id;
  protocolo[nome] = `${setor.prefixo}-2026-${String(id).padStart(5, "0")}`;
  await db.query(`UPDATE tickets.tickets SET protocolo = $1 WHERE id = $2`, [protocolo[nome], id]);
  await db.query(
    `INSERT INTO tickets.ticket_historico (ticket_id, para_status, autor_nome, comentario) VALUES ($1, 'aberto', 'ZZTESTE', 'Ticket aberto')`,
    [id],
  );
  ids.chamado[nome] = id;
}

const sessao = {};

before(async () => {
  await db.connect();
  const dho = await db.query(
    `SELECT 1 FROM tickets.formularios f JOIN tickets.setores s ON s.id = f.setor_id
      WHERE s.slug = 'dho' AND f.slug = 'movimentacao' AND f.versao_publicada_id IS NOT NULL`,
  );
  assert.equal(dho.rows.length, 1, "rode npm run seed: falta o formulário dho/movimentacao");
  await limpar();
  ids.setor.a = await criarSetor(SETOR_A, "ZZA");
  ids.setor.b = await criarSetor(SETOR_B, "ZZB");
  await chamado("aDoMembro", ids.setor.a, "ZZTESTE Funcionario A", EMAIL.membroA, 1111.11);
  await chamado("aDeOutro", ids.setor.a, "ZZTESTE Funcionario A2", EMAIL.outraPessoa, 3333.33);
  await chamado("bDeOutro", ids.setor.b, "ZZTESTE Funcionario B", EMAIL.outraPessoa, 98765.43);
  await chamado("bDoGestorA", ids.setor.b, "ZZTESTE Funcionario G", EMAIL.gestorA, 4444.44);
  await chamado("bDoSemSetor", ids.setor.b, "ZZTESTE Funcionario S", EMAIL.semSetor, 5555.55);

  sessao.admin = await entrar(EMAIL.admin, "ADMIN");
  sessao.gestorA = await entrar(EMAIL.gestorA, "GESTOR", SETOR_A);
  sessao.membroA = await entrar(EMAIL.membroA, "MEMBRO", SETOR_A);
  sessao.semSetor = await entrar(EMAIL.semSetor, "MEMBRO", "");
  sessao.gestorSemSetor = await entrar(EMAIL.gestorSemSetor, "GESTOR", "");
});

after(async () => {
  await limpar();
  await db.end();
});

const acoes = (id) => [
  ["PATCH", `/api/tickets/${id}/status`, { status: "em_analise", comentario: "ZZTESTE" }],
  ["POST", `/api/tickets/${id}/comentarios`, { corpo: "ZZTESTE comentário" }],
  ["POST", `/api/tickets/${id}/assumir`, undefined],
];

// ---------------------------------------------------------------------------
// Anônimo

test("anônimo não abre chamado: API 401 e tela vai para o login", async () => {
  const antes = await retrato();
  const corpo = { nomeFuncionario: "ZZTESTE Acesso Anonimo", solicitanteEmail: FORJADO };
  const api = await pedir(`/api/abrir/${SETOR_A}/${FORM}`, { metodo: "POST", corpo });
  assert.equal(api.status, 401, `abrir anônimo: ${api.status} ${api.texto.slice(0, 200)}`);
  const atalho = await pedir("/api/movimentacao", {
    metodo: "POST",
    corpo: { nomeFuncionario: "ZZTESTE Acesso Anonimo", obra: "ZZTESTE", ajudaCusto: false },
  });
  assert.equal(atalho.status, 401, `movimentacao anônimo: ${atalho.status} ${atalho.texto.slice(0, 200)}`);
  assert.deepEqual(await retrato(), antes, "anônimo gravou no banco");

  vaiParaLogin(await pedir(`/${SETOR_A}/${FORM}`), "tela do formulário");
  vaiParaLogin(await pedir("/dho/movimentacao"), "tela do DHO");
  vaiParaLogin(await pedir(`/${SETOR_A}`), "tela do setor");
});

test("anônimo não lê chamado, nem pela tela nem pelo payload RSC", async () => {
  const id = ids.chamado.bDeOutro;
  vaiParaLogin(await pedir(`/tickets/${id}`), "detalhe");
  vaiParaLogin(await pedir("/tickets"), "fila");
  // Pedido RSC: sem a checagem na própria página, o conteúdo sai junto com o redirect do layout.
  for (const caminho of [`/tickets/${id}`, "/tickets", "/admin/dashboard"]) {
    const r = await pedir(caminho, { rsc: true });
    semSigilo(r, `RSC anônimo ${caminho}`);
    assert.ok(!r.texto.includes(protocolo.bDeOutro), `RSC anônimo ${caminho}: saiu o protocolo`);
  }
  const antes = await retrato();
  for (const [metodo, caminho, corpo] of acoes(id)) {
    const r = await pedir(caminho, { metodo, corpo });
    assert.equal(r.status, 401, `${metodo} ${caminho} anônimo: ${r.status}`);
  }
  assert.deepEqual(await retrato(), antes, "anônimo gravou no banco");
});

// ---------------------------------------------------------------------------
// Abertura com sessão

test("logado abre e o solicitante gravado é o da sessão, mesmo mandando outro no corpo", async () => {
  const r = await pedir(`/api/abrir/${SETOR_A}/${FORM}`, {
    metodo: "POST",
    cookie: sessao.membroA,
    corpo: {
      nomeFuncionario: "ZZTESTE Acesso Aberto",
      novoSalario: 2222.22,
      solicitanteNome: "ZZTESTE Forjado",
      solicitanteEmail: FORJADO,
      campoInventado: "ZZTESTE forjado",
    },
  });
  assert.equal(r.status, 201, r.texto.slice(0, 300));
  const t = await linha(r.json.id);
  assert.equal(t.solicitante_email, EMAIL.membroA);
  assert.equal(t.solicitante_nome, "zzteste.membro.a");
  assert.equal(t.respostas.solicitanteEmail, EMAIL.membroA);
  assert.equal(t.respostas.solicitanteNome, "zzteste.membro.a");
  assert.ok(!("campoInventado" in t.respostas), "chave fora do formulário foi gravada");
  assert.ok(!/forjad/i.test(t.bruto), "o valor forjado foi gravado");
  const h = await db.query(`SELECT autor_nome FROM tickets.ticket_historico WHERE ticket_id = $1`, [r.json.id]);
  assert.deepEqual(h.rows.map((x) => x.autor_nome), ["zzteste.membro.a"]);
  ids.chamado.abertoPeloMembroA = r.json.id;

  // O atalho do DHO segue a mesma regra.
  const dho = await pedir("/api/movimentacao", {
    metodo: "POST",
    cookie: sessao.semSetor,
    corpo: {
      nomeFuncionario: "ZZTESTE Acesso DHO",
      obra: "ZZTESTE Obra",
      ajudaCusto: false,
      solicitanteNome: "ZZTESTE Forjado",
      solicitanteEmail: FORJADO,
    },
  });
  assert.equal(dho.status, 201, dho.texto.slice(0, 300));
  const d = await linha(dho.json.id);
  assert.equal(d.solicitante_email, EMAIL.semSetor);
  assert.equal(d.respostas.solicitanteEmail, EMAIL.semSetor);
  assert.ok(!/forjad/i.test(d.bruto), "o valor forjado foi gravado no DHO");
  ids.chamado.dhoDoSemSetor = dho.json.id;

  // A tela mostra o solicitante da sessão.
  const tela = await pedir(`/${SETOR_A}/${FORM}`, { cookie: sessao.membroA });
  assert.equal(tela.status, 200);
  assert.ok(tela.texto.includes(EMAIL.membroA), "a tela não mostrou o e-mail da sessão");
});

test("abertura fora do próprio setor: 403 na API (mesma regra da tela)", async () => {
  const antes = await retrato();
  const r = await pedir(`/api/abrir/${SETOR_B}/${FORM}`, {
    metodo: "POST",
    cookie: sessao.membroA,
    corpo: { nomeFuncionario: "ZZTESTE Acesso Fora" },
  });
  assert.equal(r.status, 403, r.texto.slice(0, 200));
  assert.deepEqual(await retrato(), antes);
  const tela = await pedir(`/${SETOR_B}/${FORM}`, { cookie: sessao.membroA });
  assert.equal(tela.status, 307);
  assert.match(tela.headers.get("location") ?? "", /\/sem-acesso/);
});

// ---------------------------------------------------------------------------
// Gestão

test("GESTOR do setor A não muda status, não comenta e não assume no setor B (403, banco inalterado)", async () => {
  for (const alvo of ["bDeOutro", "bDoGestorA"]) {
    const antes = await retrato();
    for (const [metodo, caminho, corpo] of acoes(ids.chamado[alvo])) {
      const r = await pedir(caminho, { metodo, cookie: sessao.gestorA, corpo });
      assert.equal(r.status, 403, `${metodo} ${caminho} (${alvo}): ${r.status} ${r.texto.slice(0, 200)}`);
    }
    assert.deepEqual(await retrato(), antes, `gestor de A gravou no chamado ${alvo}`);
  }
  // Id que não existe: mesma resposta, sem revelar se existe.
  const r = await pedir("/api/tickets/999999999/status", {
    metodo: "PATCH",
    cookie: sessao.gestorA,
    corpo: { status: "em_analise" },
  });
  assert.equal(r.status, 403);
});

test("GESTOR do setor A muda status, comenta e assume no setor A", async () => {
  const id = ids.chamado.aDeOutro;
  const s = await pedir(`/api/tickets/${id}/status`, {
    metodo: "PATCH",
    cookie: sessao.gestorA,
    corpo: { status: "em_analise", comentario: "ZZTESTE em análise" },
  });
  assert.equal(s.status, 200, s.texto);
  const c = await pedir(`/api/tickets/${id}/comentarios`, {
    metodo: "POST",
    cookie: sessao.gestorA,
    corpo: { corpo: "ZZTESTE comentário do gestor" },
  });
  assert.equal(c.status, 201, c.texto);
  const a = await pedir(`/api/tickets/${id}/assumir`, { metodo: "POST", cookie: sessao.gestorA });
  assert.equal(a.status, 200, a.texto);

  const t = await linha(id);
  assert.equal(t.status, "em_analise");
  assert.equal(t.responsavel_nome, "zzteste.gestor.a");
  const h = await db.query(
    `SELECT de_status::text AS de, para_status::text AS para, autor_nome FROM tickets.ticket_historico
      WHERE ticket_id = $1 ORDER BY id`,
    [id],
  );
  assert.deepEqual(
    h.rows.map((x) => [x.de, x.para, x.autor_nome]),
    [
      [null, "aberto", "ZZTESTE"],
      ["aberto", "em_analise", "zzteste.gestor.a"],
      [null, "em_analise", "zzteste.gestor.a"],
    ],
  );
  const k = await db.query(`SELECT autor_nome, corpo FROM tickets.ticket_comentarios WHERE ticket_id = $1`, [id]);
  assert.deepEqual(k.rows, [{ autor_nome: "zzteste.gestor.a", corpo: "ZZTESTE comentário do gestor" }]);
});

test("MEMBRO e GESTOR sem setor não gerem chamado nenhum, nem o próprio", async () => {
  const casos = [
    [sessao.membroA, ids.chamado.aDoMembro],
    [sessao.semSetor, ids.chamado.bDoSemSetor],
    [sessao.gestorSemSetor, ids.chamado.aDoMembro],
  ];
  for (const [cookie, id] of casos) {
    const antes = await retrato();
    for (const [metodo, caminho, corpo] of acoes(id)) {
      const r = await pedir(caminho, { metodo, cookie, corpo });
      assert.equal(r.status, 403, `${metodo} ${caminho}: ${r.status}`);
    }
    assert.deepEqual(await retrato(), antes);
  }
});

test("ids e corpos inválidos: 400/422 na API e 404 na tela, sem erro de banco", async () => {
  for (const id of ["abc", "0", "-5", "1e3", "1.5", "99999999999999999999"]) {
    const r = await pedir(`/api/tickets/${id}/status`, {
      metodo: "PATCH",
      cookie: sessao.admin,
      corpo: { status: "em_analise" },
    });
    assert.equal(r.status, 400, `status com id ${id}: ${r.status}`);
    const a = await pedir(`/api/tickets/${id}/assumir`, { metodo: "POST", cookie: sessao.admin });
    assert.equal(a.status, 400, `assumir com id ${id}: ${a.status}`);
    const tela = await pedir(`/tickets/${id}`, { cookie: sessao.admin });
    assert.equal(tela.status, 404, `tela com id ${id}: ${tela.status}`);
  }
  const s = await pedir(`/api/tickets/${ids.chamado.aDoMembro}/status`, {
    metodo: "PATCH",
    cookie: sessao.admin,
    corpo: { status: "xyz" },
  });
  assert.equal(s.status, 422);
  const j = await pedir(`/api/tickets/${ids.chamado.aDoMembro}/status`, {
    metodo: "PATCH",
    cookie: sessao.admin,
    corpo: "{nao-e-json",
  });
  assert.equal(j.status, 400);
});

// ---------------------------------------------------------------------------
// Leitura e fila

test("MEMBRO não lê chamado de outra pessoa (404) e lê o próprio", async () => {
  for (const alvo of ["bDeOutro", "aDeOutro"]) {
    const r = await pedir(`/tickets/${ids.chamado[alvo]}`, { cookie: sessao.membroA });
    assert.equal(r.status, 404, `membro em ${alvo}: ${r.status}`);
    semSigilo(r, `membro em ${alvo}`, [...SIGILO_B, "ZZTESTE Funcionario A2", "3.333,33"]);
    const rsc = await pedir(`/tickets/${ids.chamado[alvo]}`, { cookie: sessao.membroA, rsc: true });
    semSigilo(rsc, `RSC membro em ${alvo}`, [...SIGILO_B, "ZZTESTE Funcionario A2", "3.333,33"]);
  }
  const proprio = await pedir(`/tickets/${ids.chamado.aDoMembro}`, { cookie: sessao.membroA });
  assert.equal(proprio.status, 200);
  assert.ok(proprio.texto.includes("ZZTESTE Funcionario A"));
  assert.ok(!proprio.texto.includes("Atualizar status"), "membro viu o controle de status");
  assert.ok(!proprio.texto.includes("Assumir ticket"), "membro viu o botão de assumir");

  const fila = await pedir("/tickets", { cookie: sessao.membroA });
  assert.equal(fila.status, 200);
  assert.ok(fila.texto.includes(protocolo.aDoMembro), "fila do membro sem o próprio chamado");
  for (const outro of ["aDeOutro", "bDeOutro", "bDoGestorA", "bDoSemSetor"]) {
    assert.ok(!fila.texto.includes(protocolo[outro]), `fila do membro mostrou ${outro}`);
  }
});

test("GESTOR lê os chamados do setor e os que abriu; não lê os de outro setor", async () => {
  assert.equal((await pedir(`/tickets/${ids.chamado.aDeOutro}`, { cookie: sessao.gestorA })).status, 200);
  const proprioEmB = await pedir(`/tickets/${ids.chamado.bDoGestorA}`, { cookie: sessao.gestorA });
  assert.equal(proprioEmB.status, 200);
  assert.ok(!proprioEmB.texto.includes("Atualizar status"), "gestor viu o controle de status fora do setor");
  const r = await pedir(`/tickets/${ids.chamado.bDeOutro}`, { cookie: sessao.gestorA });
  assert.equal(r.status, 404);
  semSigilo(r, "gestor de A no chamado de B");

  const fila = await pedir("/tickets", { cookie: sessao.gestorA });
  for (const visivel of ["aDoMembro", "aDeOutro", "bDoGestorA"]) {
    assert.ok(fila.texto.includes(protocolo[visivel]), `fila do gestor sem ${visivel}`);
  }
  for (const oculto of ["bDeOutro", "bDoSemSetor"]) {
    assert.ok(!fila.texto.includes(protocolo[oculto]), `fila do gestor mostrou ${oculto}`);
  }
});

test("usuário sem setor mapeado vê só os próprios chamados", async () => {
  const fila = await pedir("/tickets", { cookie: sessao.semSetor });
  assert.equal(fila.status, 200);
  assert.ok(fila.texto.includes(protocolo.bDoSemSetor), "fila sem o próprio chamado");
  for (const outro of ["aDoMembro", "aDeOutro", "bDeOutro", "bDoGestorA"]) {
    assert.ok(!fila.texto.includes(protocolo[outro]), `fila de quem não tem setor mostrou ${outro}`);
  }
  assert.equal((await pedir(`/tickets/${ids.chamado.aDoMembro}`, { cookie: sessao.semSetor })).status, 404);
  assert.equal((await pedir(`/tickets/${ids.chamado.bDoSemSetor}`, { cookie: sessao.semSetor })).status, 200);

  const filaGestor = await pedir("/tickets", { cookie: sessao.gestorSemSetor });
  assert.equal(filaGestor.status, 200);
  for (const outro of Object.keys(protocolo)) {
    assert.ok(!filaGestor.texto.includes(protocolo[outro]), `fila do gestor sem setor mostrou ${outro}`);
  }
});

// ---------------------------------------------------------------------------
// ADMIN

test("ADMIN lê, lista e gere chamado de qualquer setor", async () => {
  const id = ids.chamado.bDeOutro;
  const r = await pedir(`/tickets/${id}`, { cookie: sessao.admin });
  assert.equal(r.status, 200);
  assert.ok(r.texto.includes("98.765,43"), "admin não viu os dados do chamado");
  assert.ok(r.texto.includes("Atualizar status"));
  const fila = await pedir("/tickets", { cookie: sessao.admin });
  for (const p of Object.values(protocolo)) assert.ok(fila.texto.includes(p), `fila do admin sem ${p}`);
  const filtrada = await pedir(`/tickets?setor=${SETOR_A}`, { cookie: sessao.admin });
  assert.ok(filtrada.texto.includes(protocolo.aDoMembro));
  assert.ok(!filtrada.texto.includes(protocolo.bDeOutro));

  for (const [metodo, caminho, corpo] of acoes(id)) {
    const x = await pedir(caminho, { metodo, cookie: sessao.admin, corpo });
    assert.ok([200, 201].includes(x.status), `${metodo} ${caminho}: ${x.status} ${x.texto.slice(0, 200)}`);
  }
  const t = await linha(id);
  assert.equal(t.status, "em_analise");
  assert.equal(t.responsavel_nome, "zzteste.admin.acesso");

  const inexistente = await pedir("/api/tickets/999999999/assumir", { metodo: "POST", cookie: sessao.admin });
  assert.equal(inexistente.status, 404);

  // Publicar formulário segue funcionando (o autor só é gravado quando a sessão tem uuid).
  const pub = await pedir(`/api/formularios/${ids.setor.a.form}/publicar`, {
    metodo: "POST",
    cookie: sessao.admin,
    corpo: { def: DEF },
  });
  assert.equal(pub.status, 200, pub.texto.slice(0, 200));
  assert.equal((await pedir("/api/formularios/abc/publicar", { metodo: "POST", cookie: sessao.admin, corpo: { def: DEF } })).status, 400);
  assert.equal((await pedir("/admin/dashboard", { cookie: sessao.admin })).status, 200);
  const dashMembro = await pedir("/admin/dashboard", { cookie: sessao.membroA, rsc: true });
  semSigilo(dashMembro, "RSC do painel para membro");
  assert.ok(!dashMembro.texto.includes(protocolo.bDeOutro), "RSC do painel mostrou protocolo ao membro");
});

// ---------------------------------------------------------------------------
// Chave do Cérebro

test("chave de serviço: 200 nas 3 rotas de consulta e 403 fora delas", async () => {
  for (const rota of ["/api/consulta/chamados/resumo", "/api/consulta/chamados/por-mes", "/api/consulta/chamados/abertos"]) {
    const r = await pedir(rota, { chave: CHAVE });
    assert.equal(r.status, 200, `${rota}: ${r.status}`);
  }
  const antes = await retrato();
  const fora = [
    ["GET", `/tickets/${ids.chamado.bDeOutro}`, undefined],
    ["GET", "/tickets", undefined],
    ["POST", `/api/abrir/${SETOR_A}/${FORM}`, { nomeFuncionario: "ZZTESTE Acesso Chave" }],
    ["POST", "/api/movimentacao", { nomeFuncionario: "ZZTESTE Acesso Chave" }],
    ...acoes(ids.chamado.aDoMembro),
  ];
  for (const [metodo, caminho, corpo] of fora) {
    const r = await pedir(caminho, { metodo, corpo, chave: CHAVE });
    assert.equal(r.status, 403, `${metodo} ${caminho} com a chave: ${r.status}`);
    semSigilo(r, `${metodo} ${caminho} com a chave`);
  }
  assert.deepEqual(await retrato(), antes, "a chave gravou no banco");
});

// ---------------------------------------------------------------------------
// Log

test("log: decisões de acesso em JSON, sem dado de pessoa", async () => {
  const log = readFileSync(LOG, "utf8");
  for (const p of [...SIGILO_B, "forjad", "ZZTESTE Funcionario", "@grupofaj.com.br", "@exemplo.test"]) {
    assert.ok(!log.includes(p), `"${p}" apareceu no log`);
  }
  const linhas = log
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l));
  const tem = (f) => linhas.some((l) => Object.entries(f).every(([k, v]) => l[k] === v));
  assert.ok(tem({ acao: "status", papel: "GESTOR", decisao: "recusada", motivo: "PROIBIDO" }), "sem a recusa de status");
  assert.ok(tem({ acao: "status", papel: "GESTOR", decisao: "liberada" }), "sem a liberação de status");
  assert.ok(tem({ acao: "ler", papel: "MEMBRO", decisao: "recusada" }), "sem a recusa de leitura");
});
