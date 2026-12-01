import { NextResponse } from "next/server";
import { z } from "zod";
import { escopoAtual } from "@/lib/auth/sessao";
import { registrarFalha } from "@/lib/falhas";
import { lerIdDeRota } from "@/lib/parametros-rota";
import { idInvalido, lerCorpoJson, respostaDaGestao, respostaDeFalha } from "@/lib/tickets/http";
import { comentarNoChamado } from "@/lib/tickets/servico";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Corpo = z.object({ corpo: z.string().trim().min(1).max(4000) });

/** Comenta no chamado. ADMIN em qualquer chamado; GESTOR só nos do próprio setor. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const escopo = await escopoAtual();
  if (!escopo.logado) return respostaDeFalha("NAO_AUTENTICADO");

  const id = lerIdDeRota((await params).id);
  if (id === null) return idInvalido();

  const bruto = await lerCorpoJson(req);
  if (!bruto.ok) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  const corpo = Corpo.safeParse(bruto.valor);
  if (!corpo.success) return NextResponse.json({ error: "Comentário vazio ou longo demais." }, { status: 422 });

  try {
    return respostaDaGestao(await comentarNoChamado(escopo, id, corpo.data.corpo), 201);
  } catch (err) {
    registrarFalha("POST /api/tickets/[id]/comentarios", err);
    return NextResponse.json({ error: "Falha ao comentar." }, { status: 503 });
  }
}
