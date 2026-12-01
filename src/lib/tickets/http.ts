// Borda HTTP das rotas de chamado: valida a entrada, chama o serviço e traduz o resultado
// em status HTTP. As regras de acesso ficam em acesso.ts / servico.ts.
import { NextResponse } from "next/server";
import { escopoAtual } from "@/lib/auth/sessao";
import { lerSlugDeRota } from "@/lib/parametros-rota";
import { abrirChamado, type FalhaDeAcesso, type ResultadoGestao } from "./servico";

const MENSAGEM: Record<FalhaDeAcesso, { status: number; error: string }> = {
  NAO_AUTENTICADO: { status: 401, error: "Faça login pelo Hub de Acesso para continuar." },
  PROIBIDO: { status: 403, error: "Acesso restrito." },
  NAO_ENCONTRADO: { status: 404, error: "Ticket não encontrado." },
};

export function respostaDeFalha(falha: FalhaDeAcesso): NextResponse {
  const m = MENSAGEM[falha];
  return NextResponse.json({ error: m.error }, { status: m.status });
}

export function respostaDaGestao(r: ResultadoGestao, statusOk: number): NextResponse {
  return r.ok ? NextResponse.json({ ok: true }, { status: statusOk }) : respostaDeFalha(r.falha);
}

export function idInvalido(): NextResponse {
  return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
}

/** Lê o corpo JSON; `ok: false` quando não é JSON válido. */
export async function lerCorpoJson(req: Request): Promise<{ ok: true; valor: unknown } | { ok: false }> {
  try {
    return { ok: true, valor: await req.json() };
  } catch {
    return { ok: false };
  }
}

/**
 * POST de abertura de chamado (rota genérica e o atalho do DHO). Exige sessão: anônimo
 * recebe 401 antes de qualquer leitura do corpo.
 */
export async function responderAbertura(req: Request, setorBruto: string, formBruto: string): Promise<NextResponse> {
  const escopo = await escopoAtual();
  if (!escopo.logado) return respostaDeFalha("NAO_AUTENTICADO");

  const setorSlug = lerSlugDeRota(setorBruto);
  const formSlug = lerSlugDeRota(formBruto);
  if (!setorSlug || !formSlug) {
    return NextResponse.json({ error: "Formulário não encontrado." }, { status: 404 });
  }

  const corpo = await lerCorpoJson(req);
  if (!corpo.ok) return NextResponse.json({ error: "Corpo da requisição inválido." }, { status: 400 });

  const r = await abrirChamado(escopo, setorSlug, formSlug, corpo.valor);
  if (!r.ok) return NextResponse.json({ error: r.error, issues: r.issues }, { status: r.status });
  return NextResponse.json(r.data, { status: r.status });
}
