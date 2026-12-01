/**
 * Chave de serviço só de leitura: a parte comum ao proxy e às rotas de
 * /api/consulta.
 *
 * Aqui não entra segredo nem consulta ao banco. A conferência da chave, em
 * tempo constante, fica em servico-leitura-chave.ts.
 *
 * A chave existe para outro sistema da casa (o Cérebro FAJ) consultar o
 * andamento dos chamados sem usar a sessão de uma pessoa. Ela só alcança as
 * rotas de ROTAS_DO_SERVICO, só com GET, e essas rotas só devolvem números
 * agregados e uma lista de chamados em aberto sem pessoa: nenhum nome, e-mail,
 * título, resposta de formulário, comentário, histórico ou anexo. Quem incluir
 * uma rota nova aqui tem que conferir isso antes.
 */

export const PREFIXO_CHAVE_SERVICO = "tickets_sl_";

/**
 * Formato aceito para a chave configurada: o prefixo e mais 29 caracteres ou
 * mais, só letras, números, "_" e "-". Ou seja, 40 caracteres no mínimo.
 */
export const FORMATO_CHAVE_SERVICO = /^tickets_sl_[A-Za-z0-9_-]{29,}$/;

/** Valor do campo `origem` nos logs de quem apresenta a chave. */
export const ORIGEM_SERVICO = "cerebro";

/**
 * Lista fechada do que a chave alcança: padrão da rota no App Router, igual ao
 * caminho da pasta em src/app. Fora dela a resposta é 403 FORA_DO_ESCOPO, mesmo
 * sendo GET; qualquer escrita é 403 SOMENTE_LEITURA.
 */
export const ROTAS_DO_SERVICO = [
  { metodo: "GET", padrao: "/api/consulta/chamados/resumo" },
  { metodo: "GET", padrao: "/api/consulta/chamados/por-mes" },
  { metodo: "GET", padrao: "/api/consulta/chamados/abertos" },
] as const;

export type PadraoDeConsulta = (typeof ROTAS_DO_SERVICO)[number]["padrao"];

export type CodigoRecusaServico = "SOMENTE_LEITURA" | "FORA_DO_ESCOPO" | "NAO_AUTORIZADO";

export const RECUSAS_DO_SERVICO: Readonly<
  Record<CodigoRecusaServico, { status: number; mensagem: string }>
> = {
  SOMENTE_LEITURA: { status: 403, mensagem: "Esta chave só permite consulta" },
  FORA_DO_ESCOPO: { status: 403, mensagem: "Esta chave não alcança esta consulta" },
  NAO_AUTORIZADO: { status: 401, mensagem: "Chave de serviço ausente ou inválida" },
};

/** Corpo padrão de recusa. Nunca leva dado além do código e da mensagem. */
export function corpoDaRecusa(codigo: CodigoRecusaServico) {
  return {
    success: false as const,
    error: { code: codigo, message: RECUSAS_DO_SERVICO[codigo].mensagem },
  };
}

/** Token do cabeçalho Authorization no esquema Bearer, ou null. */
export function tokenBearer(cabecalho: string | null): string | null {
  if (!cabecalho) return null;
  const casado = /^Bearer +(\S+) *$/i.exec(cabecalho);
  return casado ? casado[1] : null;
}

/**
 * Diz só se o token tem a forma de uma chave de serviço. Não confere o valor:
 * serve para recusar, nunca para liberar.
 */
export function temFormaDeChaveDeServico(token: string | null): boolean {
  return token !== null && token.startsWith(PREFIXO_CHAVE_SERVICO);
}

export function metodoDeLeitura(metodo: string): boolean {
  return metodo === "GET" || metodo === "HEAD";
}

/**
 * Para o proxy: a rota da lista que o caminho bruto alcançaria, ou null.
 * O caminho bruto só serve para recusar; quem libera é a rota que executa,
 * pelo padrão dela (rotaDoServicoPeloPadrao).
 */
export function rotaDoServicoPeloCaminho(metodo: string, caminho: string): PadraoDeConsulta | null {
  if (!metodoDeLeitura(metodo)) return null;
  const rota = ROTAS_DO_SERVICO.find((r) => r.padrao === caminho);
  return rota ? rota.padrao : null;
}

/**
 * Para a rota: confere o padrão declarado pela rota que está executando. O que
 * decide é a rota que de fato roda; outro jeito de escrever o endereço só pode
 * cair em recusa.
 */
export function rotaDoServicoPeloPadrao(metodo: string, padrao: string): PadraoDeConsulta | null {
  // O Next atende HEAD pela rota GET, e a resposta sai sem corpo.
  const metodoDaRota = metodo === "HEAD" ? "GET" : metodo;
  const rota = ROTAS_DO_SERVICO.find((r) => r.metodo === metodoDaRota && r.padrao === padrao);
  return rota ? rota.padrao : null;
}
