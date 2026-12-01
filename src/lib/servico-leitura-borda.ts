import { NextResponse, type NextRequest } from "next/server";
import { registrar } from "./log-json";
import {
  ORIGEM_SERVICO,
  RECUSAS_DO_SERVICO,
  corpoDaRecusa,
  metodoDeLeitura,
  rotaDoServicoPeloCaminho,
  temFormaDeChaveDeServico,
  tokenBearer,
  type CodigoRecusaServico,
} from "./servico-leitura-rotas";

/**
 * Primeira barreira da chave de serviço, no proxy.
 *
 * Roda antes de qualquer rota e não conhece o segredo: olha só se o pedido
 * traz um token com a forma de chave de serviço. Se traz, recusa escrita
 * (SOMENTE_LEITURA) e qualquer caminho fora da lista (FORA_DO_ESCOPO), seja a
 * chave certa ou não. Assim as telas, as rotas de pessoa, o NextAuth, o login
 * pelo Hub e o /api/health nunca recebem a chave. Pedido sem esse token segue
 * exatamente como antes.
 *
 * Esta barreira só recusa. Quem libera é a rota de /api/consulta, que confere
 * a chave em tempo constante e o padrão da rota que executa.
 */
export function recusarChaveDeServicoNaBorda(req: NextRequest): NextResponse | null {
  const token = tokenBearer(req.headers.get("authorization"));
  if (!temFormaDeChaveDeServico(token)) return null;

  const metodo = req.method;
  let codigo: CodigoRecusaServico | null = null;
  if (!metodoDeLeitura(metodo)) {
    codigo = "SOMENTE_LEITURA";
  } else if (rotaDoServicoPeloCaminho(metodo, req.nextUrl.pathname) === null) {
    codigo = "FORA_DO_ESCOPO";
  }
  if (codigo === null) return null;

  registrar(
    "warn",
    { origem: ORIGEM_SERVICO, metodo, rota: req.nextUrl.pathname, decisao: "recusada", motivo: codigo },
    "chave de serviço recusada",
  );
  return NextResponse.json(corpoDaRecusa(codigo), {
    status: RECUSAS_DO_SERVICO[codigo].status,
    headers: { "Cache-Control": "no-store" },
  });
}
