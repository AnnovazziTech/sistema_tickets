import { z } from "zod";

// Validação dos segmentos dinâmicos das rotas ([id], [setorSlug], [formSlug]).

/** Id numérico positivo (bigserial), sem sinal, sem zero à esquerda, sem notação científica. */
const IdDeRota = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/)
  .transform((v) => Number(v));

/** Slug como o builder gera: minúsculas, dígitos e hífen. */
const SlugDeRota = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** Devolve o id ou null quando o segmento não é um id válido. */
export function lerIdDeRota(bruto: string): number | null {
  const r = IdDeRota.safeParse(bruto);
  return r.success ? r.data : null;
}

/** Devolve o slug ou null quando o segmento não é um slug válido. */
export function lerSlugDeRota(bruto: string): string | null {
  const r = SlugDeRota.safeParse(bruto);
  return r.success ? r.data : null;
}
