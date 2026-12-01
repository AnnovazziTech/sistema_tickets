// Serviço dos chamados: aplica as regras de `acesso.ts` antes de ler ou gravar. Telas e
// rotas chamam daqui; nenhuma decide acesso por conta própria.
import type { PoolClient } from "pg";
import type { Escopo } from "@/lib/auth/sessao";
import { transacao } from "@/lib/db";
import { registrar } from "@/lib/log-json";
import { criarTicket, type ResultadoCriacao } from "./criarTicket";
import { ehGestorDeSetor, podeAbrirNoSetor, podeGerir, podeLer, recorteDaFila } from "./acesso";
import {
  getTicket,
  gravarComentario,
  gravarResponsavel,
  gravarStatus,
  listarTickets,
  travarChamado,
  type Autor,
  type ChamadoTravado,
  type TicketDetalhe,
  type TicketLinha,
} from "./ticketRepo";
import type { StatusTicket } from "./status";

export type FalhaDeAcesso = "NAO_AUTENTICADO" | "PROIBIDO" | "NAO_ENCONTRADO";
export type ResultadoGestao = { ok: true } | { ok: false; falha: FalhaDeAcesso };

function autorDe(escopo: Escopo, nomePadrao: string | null = null): Autor {
  return { id: escopo.usuarioId, nome: escopo.nome ?? nomePadrao };
}

function decisao(
  nivel: "info" | "warn",
  acao: string,
  escopo: Escopo,
  extra: Record<string, string | number | null>,
): void {
  // Sem nome, e-mail ou conteúdo: só a ação, o papel, o id técnico e a decisão.
  registrar(nivel, { acao, papel: escopo.papel, ...extra }, "decisão de acesso a chamado");
}

// ---------------------------------------------------------------------------
// Leitura

/** Chamado que `escopo` pode ler, ou null (inexistente e sem permissão dão o mesmo null). */
export async function lerChamado(
  escopo: Escopo,
  id: number,
): Promise<{ chamado: TicketDetalhe; podeGerir: boolean } | null> {
  if (!escopo.logado) return null;
  const chamado = await getTicket(id);
  if (!chamado) return null;
  if (!podeLer(escopo, chamado)) {
    decisao("warn", "ler", escopo, { ticketId: id, decisao: "recusada", motivo: "FORA_DO_ALCANCE" });
    return null;
  }
  return { chamado, podeGerir: podeGerir(escopo, chamado) };
}

/** Fila de chamados no recorte de quem pede. */
export async function listarFila(
  escopo: Escopo,
  filtros: { setorSlug: string | null; status: StatusTicket | null },
): Promise<TicketLinha[]> {
  return listarTickets({ recorte: recorteDaFila(escopo, filtros.setorSlug), status: filtros.status });
}

// ---------------------------------------------------------------------------
// Gestão (status, comentário, assumir)

async function gerir(
  escopo: Escopo,
  id: number,
  acao: string,
  gravar: (c: PoolClient, chamado: ChamadoTravado) => Promise<void>,
): Promise<ResultadoGestao> {
  if (!escopo.logado) return { ok: false, falha: "NAO_AUTENTICADO" };
  // Quem não é ADMIN nem GESTOR com setor não gere chamado nenhum: recusa sem ir ao banco.
  if (!escopo.admin && !ehGestorDeSetor(escopo)) {
    decisao("warn", acao, escopo, { ticketId: id, decisao: "recusada", motivo: "PAPEL" });
    return { ok: false, falha: "PROIBIDO" };
  }
  const r = await transacao(async (c): Promise<ResultadoGestao> => {
    const chamado = await travarChamado(c, id);
    // Para quem não é ADMIN, inexistente e fora do setor dão a mesma resposta.
    if (!chamado) return { ok: false, falha: escopo.admin ? "NAO_ENCONTRADO" : "PROIBIDO" };
    if (!podeGerir(escopo, chamado)) return { ok: false, falha: "PROIBIDO" };
    await gravar(c, chamado);
    return { ok: true };
  });
  if (r.ok) decisao("info", acao, escopo, { ticketId: id, decisao: "liberada" });
  else decisao("warn", acao, escopo, { ticketId: id, decisao: "recusada", motivo: r.falha });
  return r;
}

export function mudarStatusDoChamado(
  escopo: Escopo,
  id: number,
  novo: StatusTicket,
  comentario: string | null,
): Promise<ResultadoGestao> {
  return gerir(escopo, id, "status", (c, chamado) => gravarStatus(c, chamado, novo, comentario, autorDe(escopo)));
}

export function comentarNoChamado(escopo: Escopo, id: number, corpo: string): Promise<ResultadoGestao> {
  return gerir(escopo, id, "comentar", (c, chamado) => gravarComentario(c, chamado, corpo, autorDe(escopo)));
}

export function assumirChamado(escopo: Escopo, id: number): Promise<ResultadoGestao> {
  return gerir(escopo, id, "assumir", (c, chamado) =>
    gravarResponsavel(c, chamado, autorDe(escopo, "Responsável")),
  );
}

// ---------------------------------------------------------------------------
// Abertura

/**
 * Abre um chamado em nome de quem está logado. O solicitante gravado é sempre o da sessão;
 * nome e e-mail que venham no corpo são ignorados.
 */
export async function abrirChamado(
  escopo: Escopo,
  setorSlug: string,
  formSlug: string,
  corpo: unknown,
): Promise<ResultadoCriacao> {
  if (!escopo.logado) {
    return { ok: false, status: 401, error: "Faça login pelo Hub de Acesso para abrir um chamado." };
  }
  if (!podeAbrirNoSetor(escopo, setorSlug)) {
    decisao("warn", "abrir", escopo, { decisao: "recusada", motivo: "FORA_DO_SETOR" });
    return { ok: false, status: 403, error: "Acesso restrito." };
  }
  const r = await criarTicket(setorSlug, formSlug, corpo, {
    nome: escopo.nome,
    email: escopo.email,
    usuarioId: escopo.usuarioId,
  });
  if (r.ok) decisao("info", "abrir", escopo, { ticketId: Number(r.data.id), decisao: "liberada" });
  return r;
}
