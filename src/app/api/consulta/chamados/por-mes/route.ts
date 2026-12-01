import { recusarEscrita, rotaDeConsulta } from "@/lib/consulta/http";
import { esquemaPeriodo, lerParametros } from "@/lib/consulta/parametros";
import { porMes } from "@/lib/consulta/servico";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Só para a chave de serviço. Totais e prazos mês a mês, sem pessoa. */
const PADRAO = "/api/consulta/chamados/por-mes";

export const GET = rotaDeConsulta(PADRAO, (url, agora) => porMes(lerParametros(url, esquemaPeriodo), agora));
export const POST = recusarEscrita(PADRAO);
export const PUT = recusarEscrita(PADRAO);
export const PATCH = recusarEscrita(PADRAO);
export const DELETE = recusarEscrita(PADRAO);
