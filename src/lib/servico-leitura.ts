import { NextResponse } from "next/server";
import { registrar } from "./log-json";
import { conferirChaveDeServico } from "./servico-leitura-chave";
import {
  ORIGEM_SERVICO,
  RECUSAS_DO_SERVICO,
  corpoDaRecusa,
  metodoDeLeitura,
  rotaDoServicoPeloPadrao,
  tokenBearer,
  type CodigoRecusaServico,
  type PadraoDeConsulta,
} from "./servico-leitura-rotas";

/**
 * Porta de entrada das rotas de /api/consulta (segunda barreira; a primeira é
 * o proxy).
 *
 * Quem apresenta a chave não vira usuário nem sessão: estas rotas não leem
 * cookie nem chamam o NextAuth. Sem a chave certa, a resposta é 401, mesmo que
 * o pedido traga a sessão válida de uma pessoa.
 */

export const SEM_CACHE = { "Cache-Control": "no-store" } as const;

function responderRecusa(codigo: CodigoRecusaServico): NextResponse {
  return NextResponse.json(corpoDaRecusa(codigo), {
    status: RECUSAS_DO_SERVICO[codigo].status,
    headers: SEM_CACHE,
  });
}

/**
 * Devolve a resposta de recusa, ou null quando a consulta pode seguir.
 * `padrao` é o padrão da própria rota (o caminho da pasta em src/app).
 */
export function autorizarServico(req: Request, padrao: PadraoDeConsulta): NextResponse | null {
  const metodo = req.method;
  const token = tokenBearer(req.headers.get("authorization"));

  if (token === null || !conferirChaveDeServico(token)) {
    registrar(
      "warn",
      {
        origem: ORIGEM_SERVICO,
        metodo,
        rota: padrao,
        decisao: "recusada",
        motivo: token === null ? "SEM_CHAVE" : "CHAVE_INVALIDA",
      },
      "consulta de serviço recusada",
    );
    return responderRecusa("NAO_AUTORIZADO");
  }

  let codigo: CodigoRecusaServico | null = null;
  if (!metodoDeLeitura(metodo)) {
    codigo = "SOMENTE_LEITURA";
  } else if (rotaDoServicoPeloPadrao(metodo, padrao) === null) {
    codigo = "FORA_DO_ESCOPO";
  }
  if (codigo !== null) {
    registrar(
      "warn",
      { origem: ORIGEM_SERVICO, metodo, rota: padrao, decisao: "recusada", motivo: codigo },
      "chave de serviço recusada",
    );
    return responderRecusa(codigo);
  }

  registrar(
    "info",
    { origem: ORIGEM_SERVICO, metodo, rota: padrao, decisao: "liberada" },
    "chave de serviço: consulta liberada",
  );
  return null;
}
