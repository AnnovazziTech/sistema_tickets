import { NextResponse } from "next/server";
import { escopoAtual } from "@/lib/auth/sessao";
import { registrarFalha } from "@/lib/falhas";
import { lerIdDeRota } from "@/lib/parametros-rota";
import { idInvalido, respostaDaGestao, respostaDeFalha } from "@/lib/tickets/http";
import { assumirChamado } from "@/lib/tickets/servico";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Assume o chamado. ADMIN em qualquer chamado; GESTOR só nos do próprio setor. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const escopo = await escopoAtual();
  if (!escopo.logado) return respostaDeFalha("NAO_AUTENTICADO");

  const id = lerIdDeRota((await params).id);
  if (id === null) return idInvalido();

  try {
    return respostaDaGestao(await assumirChamado(escopo, id), 200);
  } catch (err) {
    registrarFalha("POST /api/tickets/[id]/assumir", err);
    return NextResponse.json({ error: "Falha ao assumir." }, { status: 503 });
  }
}
