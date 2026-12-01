import { responderAbertura } from "@/lib/tickets/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Abre um chamado. Exige login (Hub); o solicitante gravado é o da sessão. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ setorSlug: string; formSlug: string }> },
) {
  const { setorSlug, formSlug } = await params;
  return responderAbertura(req, setorSlug, formSlug);
}
