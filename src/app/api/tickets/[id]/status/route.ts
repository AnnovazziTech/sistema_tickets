import { NextResponse } from "next/server";
import { z } from "zod";
import { escopoAtual } from "@/lib/auth/sessao";
import { registrarFalha } from "@/lib/falhas";
import { lerIdDeRota } from "@/lib/parametros-rota";
import { idInvalido, lerCorpoJson, respostaDaGestao, respostaDeFalha } from "@/lib/tickets/http";
import { mudarStatusDoChamado } from "@/lib/tickets/servico";
import { STATUS_VALIDOS, type StatusTicket } from "@/lib/tickets/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Corpo = z.object({
  status: z.enum(STATUS_VALIDOS as [StatusTicket, ...StatusTicket[]]),
  comentario: z.string().max(4000).nullish(),
});

/** Troca o status. ADMIN em qualquer chamado; GESTOR só nos do próprio setor. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const escopo = await escopoAtual();
  if (!escopo.logado) return respostaDeFalha("NAO_AUTENTICADO");

  const id = lerIdDeRota((await params).id);
  if (id === null) return idInvalido();

  const bruto = await lerCorpoJson(req);
  if (!bruto.ok) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  const corpo = Corpo.safeParse(bruto.valor);
  if (!corpo.success) return NextResponse.json({ error: "Status inválido." }, { status: 422 });

  try {
    const r = await mudarStatusDoChamado(escopo, id, corpo.data.status, corpo.data.comentario?.trim() || null);
    return respostaDaGestao(r, 200);
  } catch (err) {
    registrarFalha("PATCH /api/tickets/[id]/status", err);
    return NextResponse.json({ error: "Falha ao atualizar o status." }, { status: 503 });
  }
}
