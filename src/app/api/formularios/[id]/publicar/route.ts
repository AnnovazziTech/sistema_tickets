import { NextResponse } from "next/server";
import { ehAdmin, escopoAtual } from "@/lib/auth/sessao";
import { publicar } from "@/lib/forms/builderRepo";
import { registrarFalha } from "@/lib/falhas";
import { lerIdDeRota } from "@/lib/parametros-rota";
import type { FormDef } from "@/lib/forms/tipos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await ehAdmin())) return NextResponse.json({ error: "Acesso restrito." }, { status: 403 });
  const id = lerIdDeRota((await params).id);
  if (id === null) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });

  let body: { def?: FormDef };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  if (!body.def) return NextResponse.json({ error: "Definição ausente." }, { status: 422 });

  // Só o uuid do diretório (login pelo Hub); o login de desenvolvimento não tem uuid.
  const autorId = (await escopoAtual()).usuarioId;

  try {
    const versaoId = await publicar(id, body.def, autorId);
    return NextResponse.json({ versaoId, publicado: true });
  } catch (err) {
    registrarFalha("POST /api/formularios/[id]/publicar", err);
    return NextResponse.json({ error: "Não foi possível publicar." }, { status: 503 });
  }
}
