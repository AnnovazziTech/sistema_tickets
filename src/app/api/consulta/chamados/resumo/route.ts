import { recusarEscrita, rotaDeConsulta } from "@/lib/consulta/http";
import { esquemaPeriodo, lerParametros } from "@/lib/consulta/parametros";
import { resumo } from "@/lib/consulta/servico";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Só para a chave de serviço. Totais e prazos do período, sem pessoa. */
const PADRAO = "/api/consulta/chamados/resumo";

export const GET = rotaDeConsulta(PADRAO, (url, agora) => resumo(lerParametros(url, esquemaPeriodo), agora));
export const POST = recusarEscrita(PADRAO);
export const PUT = recusarEscrita(PADRAO);
export const PATCH = recusarEscrita(PADRAO);
export const DELETE = recusarEscrita(PADRAO);
