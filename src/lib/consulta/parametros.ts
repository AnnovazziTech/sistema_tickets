import { z } from "zod";
import { FECHADOS, STATUS_VALIDOS, type StatusTicket } from "@/lib/tickets/status";
import { ParametroInvalido } from "./erros";

/**
 * Entrada das consultas de serviço: lista fechada de parâmetros por rota.
 * Parâmetro desconhecido, repetido ou fora do formato é 400, sem ecoar o valor.
 */

/** Maior período aceito num pedido, em meses. */
export const MESES_NO_MAXIMO = 24;
/** Período padrão quando o chamador não informa: os últimos 12 meses. */
export const MESES_POR_PADRAO = 12;
export const POR_PAGINA_PADRAO = 50;
export const POR_PAGINA_MAXIMO = 200;

export const STATUS_EM_ABERTO = STATUS_VALIDOS.filter((s) => !FECHADOS.includes(s)) as [
  StatusTicket,
  ...StatusTicket[],
];

export const SITUACOES_DE_PRAZO = ["no_prazo", "atrasado", "sem_prazo"] as const;
export type SituacaoDePrazo = (typeof SITUACOES_DE_PRAZO)[number];

const mes = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

function inteiro(minimo: number, maximo: number) {
  return z
    .string()
    .regex(/^[1-9]\d{0,5}$/)
    .transform(Number)
    .refine((n) => n >= minimo && n <= maximo);
}

export const esquemaPeriodo = z.object({ de: mes.optional(), ate: mes.optional() }).strict();

export const esquemaAbertos = z
  .object({
    pagina: inteiro(1, 100_000).optional(),
    porPagina: inteiro(1, POR_PAGINA_MAXIMO).optional(),
    status: z.enum(STATUS_EM_ABERTO).optional(),
    situacaoPrazo: z.enum(SITUACOES_DE_PRAZO).optional(),
  })
  .strict();

export function lerParametros<S extends z.AnyZodObject>(url: URL, esquema: S): z.infer<S> {
  const aceitos = Object.keys(esquema.shape);
  const bruto: Record<string, string> = {};
  for (const nome of new Set(url.searchParams.keys())) {
    const valores = url.searchParams.getAll(nome);
    if (valores.length !== 1) throw new ParametroInvalido(aceitos);
    bruto[nome] = valores[0];
  }
  const lido = esquema.safeParse(bruto);
  if (!lido.success) throw new ParametroInvalido(aceitos);
  return lido.data;
}

// ---------------------------------------------------------------------------
// Período em meses de calendário, no horário de Brasília.

function indiceDoMes(texto: string): number {
  const [ano, mesDoAno] = texto.split("-").map(Number);
  return ano * 12 + (mesDoAno - 1);
}

function textoDoMes(indice: number): string {
  const ano = Math.floor(indice / 12);
  const mesDoAno = (indice % 12) + 1;
  return `${ano}-${String(mesDoAno).padStart(2, "0")}`;
}

export function mesEmBrasilia(instante: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(instante);
  const ano = partes.find((p) => p.type === "year")?.value ?? "1970";
  const mesDoAno = partes.find((p) => p.type === "month")?.value ?? "01";
  return `${ano}-${mesDoAno}`;
}

export interface Periodo {
  de: string;
  ate: string;
  meses: string[];
  /** Primeiro dia do mês `de` (AAAA-MM-01), em Brasília. */
  inicio: string;
  /** Primeiro dia do mês seguinte a `ate`, em Brasília (limite exclusivo). */
  fimExclusivo: string;
}

export function intervaloDeMeses(de: string, ate: string): Periodo {
  const a = indiceDoMes(de);
  const b = indiceDoMes(ate);
  const meses: string[] = [];
  for (let i = a; i <= b; i++) meses.push(textoDoMes(i));
  return { de, ate, meses, inicio: `${de}-01`, fimExclusivo: `${textoDoMes(b + 1)}-01` };
}

export function resolverPeriodo(
  entrada: { de?: string; ate?: string },
  agora: Date,
): Periodo {
  const ate = entrada.ate ?? mesEmBrasilia(agora);
  const de = entrada.de ?? textoDoMes(indiceDoMes(ate) - (MESES_POR_PADRAO - 1));
  const extensao = indiceDoMes(ate) - indiceDoMes(de) + 1;
  if (extensao < 1 || extensao > MESES_NO_MAXIMO) throw new ParametroInvalido(["de", "ate"]);
  return intervaloDeMeses(de, ate);
}
