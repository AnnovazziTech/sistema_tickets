import { NextResponse, type NextRequest } from "next/server";
import { recusarChaveDeServicoNaBorda } from "./lib/servico-leitura-borda";

/**
 * Proxy (antigo middleware) do Next 16.
 *
 * Hoje só faz uma coisa: barrar a chave de serviço só de leitura fora da lista
 * fechada de /api/consulta e em qualquer escrita. Pedido sem a chave segue
 * exatamente como antes; a autenticação de pessoa continua nas páginas e nas
 * rotas.
 *
 * Sem `matcher` de propósito: roda em todo caminho (telas, /api, NextAuth,
 * arquivos estáticos e Server Actions), para que nenhum caminho fique de fora
 * da recusa. O custo para pedido comum é ler um cabeçalho.
 */
export function proxy(req: NextRequest) {
  const recusa = recusarChaveDeServicoNaBorda(req);
  if (recusa) return recusa;
  return NextResponse.next();
}
