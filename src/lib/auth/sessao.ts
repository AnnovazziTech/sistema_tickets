import { auth } from "@/auth";
import { headers } from "next/headers";
import type { Session } from "next-auth";
import { registrar } from "@/lib/log-json";
import { ORIGEM_SERVICO, temFormaDeChaveDeServico, tokenBearer } from "@/lib/servico-leitura-rotas";

/** Auth só é aplicada quando configurada (AUTH_SECRET presente). Sem isso, app aberto (dev). */
export function authAtivo(): boolean {
  return !!process.env.AUTH_SECRET;
}

/**
 * True se o pedido traz um token com a forma da chave de serviço só de leitura.
 * Esse pedido nunca vira sessão de pessoa nem ganha o acesso do modo aberto:
 * o proxy já o recusa fora de /api/consulta, e isto garante o mesmo resultado
 * se ele chegar aqui por outro caminho.
 */
async function pedidoComChaveDeServico(): Promise<boolean> {
  const cabecalhos = await headers();
  if (!temFormaDeChaveDeServico(tokenBearer(cabecalhos.get("authorization")))) return false;
  registrar(
    "warn",
    { origem: ORIGEM_SERVICO, rota: "(rota de pessoa)", decisao: "recusada", motivo: "FORA_DO_ESCOPO" },
    "chave de serviço recusada",
  );
  return true;
}

/** Sessão atual, ou null se auth desativada/erro. Nunca lança. */
export async function sessaoAtual(): Promise<Session | null> {
  if (!authAtivo()) return null;
  if (await pedidoComChaveDeServico()) return null;
  try {
    return await auth();
  } catch {
    return null;
  }
}

/** True se o usuário é ADMIN — ou se a auth está desativada (modo dev liberado). */
export async function ehAdmin(): Promise<boolean> {
  if (!authAtivo()) return !(await pedidoComChaveDeServico());
  const s = await sessaoAtual();
  return s?.user?.papel === "ADMIN";
}

export type Escopo = { logado: boolean; admin: boolean; setorSlug: string | null; nome: string | null };

/**
 * Escopo de visão do usuário atual. Sem auth (dev): admin liberado, sem restrição de setor.
 * Com auth: ADMIN vê tudo; demais são restritos ao próprio setor (setorSlug).
 */
export async function escopoAtual(): Promise<Escopo> {
  if (!authAtivo()) {
    if (await pedidoComChaveDeServico()) return { logado: false, admin: false, setorSlug: null, nome: null };
    return { logado: true, admin: true, setorSlug: null, nome: null };
  }
  const s = await sessaoAtual();
  return {
    logado: !!s,
    admin: s?.user?.papel === "ADMIN",
    setorSlug: s?.user?.setorSlug ?? null,
    nome: s?.user?.name ?? null,
  };
}
