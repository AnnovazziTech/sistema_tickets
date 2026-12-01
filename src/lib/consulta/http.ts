import { NextResponse } from "next/server";
import { registrar } from "@/lib/log-json";
import { SEM_CACHE, autorizarServico } from "@/lib/servico-leitura";
import { ORIGEM_SERVICO, corpoDaRecusa, type PadraoDeConsulta } from "@/lib/servico-leitura-rotas";
import { ErroDeConsulta } from "./erros";

/**
 * Borda HTTP das consultas de serviço: confere a chave, chama o serviço e
 * devolve `{ success, data, paginacao? }`. Erro sai com código próprio e
 * mensagem fixa, sem stack, SQL ou detalhe do banco.
 */

export interface Paginacao {
  pagina: number;
  porPagina: number;
  total: number;
  totalPaginas: number;
}

type Execucao = (url: URL, agora: Date) => Promise<{ data: unknown; paginacao?: Paginacao }>;

/** Falha de conexão, de recurso ou de prazo do banco: indisponível, não erro interno. */
function ehIndisponibilidade(erro: unknown): boolean {
  if (typeof erro !== "object" || erro === null || !("code" in erro)) return false;
  const codigo = (erro as { code: unknown }).code;
  if (typeof codigo !== "string") return false;
  return /^E[A-Z]+$/.test(codigo) || /^(08|53|57)/.test(codigo);
}

function responderErro(erro: unknown, metodo: string, padrao: PadraoDeConsulta): NextResponse {
  if (erro instanceof ErroDeConsulta) {
    registrar(
      erro.status >= 500 ? "error" : "warn",
      { origem: ORIGEM_SERVICO, metodo, rota: padrao, decisao: "recusada", motivo: erro.codigo },
      "consulta de serviço não concluída",
    );
    return NextResponse.json(
      { success: false, error: { code: erro.codigo, message: erro.message } },
      { status: erro.status, headers: SEM_CACHE },
    );
  }
  const indisponivel = ehIndisponibilidade(erro);
  const codigoDoBanco =
    typeof erro === "object" && erro !== null && "code" in erro && typeof (erro as { code: unknown }).code === "string"
      ? (erro as { code: string }).code
      : null;
  registrar(
    "error",
    {
      origem: ORIGEM_SERVICO,
      metodo,
      rota: padrao,
      decisao: "erro",
      erro: erro instanceof Error ? erro.name : "desconhecido",
      codigo: codigoDoBanco,
    },
    "falha na consulta de serviço",
  );
  return indisponivel
    ? NextResponse.json(
        { success: false, error: { code: "INDISPONIVEL", message: "Consulta indisponível no momento" } },
        { status: 503, headers: SEM_CACHE },
      )
    : NextResponse.json(
        { success: false, error: { code: "ERRO_INTERNO", message: "Não foi possível concluir a consulta" } },
        { status: 500, headers: SEM_CACHE },
      );
}

/** Handler GET de uma rota de consulta. */
export function rotaDeConsulta(padrao: PadraoDeConsulta, executar: Execucao) {
  return async function consultar(req: Request): Promise<NextResponse> {
    const recusa = autorizarServico(req, padrao);
    if (recusa) return recusa;
    try {
      const corpo = await executar(new URL(req.url), new Date());
      return NextResponse.json({ success: true, ...corpo }, { headers: SEM_CACHE });
    } catch (erro) {
      return responderErro(erro, req.method, padrao);
    }
  };
}

/**
 * Handler das escritas numa rota de consulta: 401 sem a chave certa, 403
 * SOMENTE_LEITURA com ela. O proxy já recusa antes; isto vale mesmo que o
 * pedido chegue aqui por outro caminho.
 */
export function recusarEscrita(padrao: PadraoDeConsulta) {
  return async function escrever(req: Request): Promise<NextResponse> {
    return (
      autorizarServico(req, padrao) ??
      NextResponse.json(corpoDaRecusa("SOMENTE_LEITURA"), { status: 403, headers: SEM_CACHE })
    );
  };
}
