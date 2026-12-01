import { recusarEscrita, rotaDeConsulta } from "@/lib/consulta/http";
import { esquemaAbertos, lerParametros } from "@/lib/consulta/parametros";
import { abertos } from "@/lib/consulta/servico";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Só para a chave de serviço. Chamados em aberto, sem pessoa, paginados. */
const PADRAO = "/api/consulta/chamados/abertos";

export const GET = rotaDeConsulta(PADRAO, (url, agora) => abertos(lerParametros(url, esquemaAbertos), agora));
export const POST = recusarEscrita(PADRAO);
export const PUT = recusarEscrita(PADRAO);
export const PATCH = recusarEscrita(PADRAO);
export const DELETE = recusarEscrita(PADRAO);
