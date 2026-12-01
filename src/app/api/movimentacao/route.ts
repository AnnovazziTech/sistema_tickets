import { responderAbertura } from "@/lib/tickets/http";

// Shim de compatibilidade: a antiga rota do DHO agora delega ao pipeline genérico.
// Mesmas regras da rota genérica: exige login e grava o solicitante da sessão.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return responderAbertura(req, "dho", "movimentacao");
}
