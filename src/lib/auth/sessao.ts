import { auth } from "@/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Session } from "next-auth";
import type { Papel } from "@/lib/auth/resolverPapel";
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

export type Escopo = {
  logado: boolean;
  admin: boolean;
  papel: Papel | null;
  setorSlug: string | null;
  nome: string | null;
  /** E-mail da sessão, em minúsculas: é por ele que a pessoa enxerga os chamados que abriu. */
  email: string | null;
  /** Id do usuário no diretório corporativo (uuid), quando a sessão veio do Hub. */
  usuarioId: string | null;
};

const SEM_SESSAO: Escopo = {
  logado: false,
  admin: false,
  papel: null,
  setorSlug: null,
  nome: null,
  email: null,
  usuarioId: null,
};

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Escopo de visão do usuário atual. Sem auth (dev): admin liberado, sem restrição de setor.
 * Com auth: ADMIN vê tudo; demais são restritos ao próprio setor (setorSlug).
 * As regras de cada ação ficam em `lib/tickets/acesso.ts`.
 */
export async function escopoAtual(): Promise<Escopo> {
  if (!authAtivo()) {
    if (await pedidoComChaveDeServico()) return SEM_SESSAO;
    return { ...SEM_SESSAO, logado: true, admin: true, papel: "ADMIN" };
  }
  const s = await sessaoAtual();
  if (!s?.user) return SEM_SESSAO;
  const email = typeof s.user.email === "string" ? s.user.email.trim().toLowerCase() : "";
  const id = s.user.id;
  return {
    logado: true,
    admin: s.user.papel === "ADMIN",
    papel: s.user.papel ?? "MEMBRO",
    setorSlug: s.user.setorSlug ?? null,
    nome: s.user.name ?? null,
    email: email || null,
    usuarioId: typeof id === "string" && RE_UUID.test(id) ? id : null,
  };
}

/**
 * Para telas: sem sessão, manda para o login (que leva ao Hub de Acesso) com o caminho de
 * volta. Cada tela chama isto por conta própria, sem depender do layout.
 */
export async function escopoDaTela(caminhoDeVolta: string): Promise<Escopo> {
  const escopo = await escopoAtual();
  if (!escopo.logado) {
    const volta = caminhoDeVolta.startsWith("/") && !caminhoDeVolta.startsWith("//") ? caminhoDeVolta : "/";
    redirect(`/login?callbackUrl=${encodeURIComponent(volta)}`);
  }
  return escopo;
}

/**
 * Para telas de administração: sem sessão vai ao login; sem papel ADMIN vai a /sem-acesso.
 * Cada página chama por conta própria: o layout de /admin não protege a página sozinho
 * (layout e página são renderizados em paralelo e o conteúdo da página sai no payload).
 */
export async function escopoDeAdmin(caminhoDeVolta: string): Promise<Escopo> {
  const escopo = await escopoDaTela(caminhoDeVolta);
  if (!escopo.admin) redirect("/sem-acesso");
  return escopo;
}
