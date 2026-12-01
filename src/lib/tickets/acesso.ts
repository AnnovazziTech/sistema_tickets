// Regras de acesso aos chamados, num lugar só. Funções puras (sem banco e sem HTTP):
// as telas, as rotas e o serviço decidem sempre por aqui.
//
//   Abrir:  logado; ADMIN em qualquer setor; os demais no próprio setor, ou em qualquer
//           um quando não têm setor mapeado na plataforma (regra que a tela já tinha).
//   Gerir (status, comentário, assumir): ADMIN em qualquer chamado; GESTOR só nos
//           chamados do próprio setor; os demais, nenhum.
//   Ler:    quem pode gerir, mais a pessoa que abriu o chamado (pelo e-mail da sessão).
//   Fila:   o mesmo recorte da leitura.
import type { Papel } from "@/lib/auth/resolverPapel";

/** O que as regras precisam saber de quem pede (vem de `escopoAtual`). */
export type Quem = {
  logado: boolean;
  admin: boolean;
  papel: Papel | null;
  setorSlug: string | null;
  /** Em minúsculas. */
  email: string | null;
};

/** O que as regras precisam saber do chamado. */
export type AlvoChamado = {
  setorSlug: string | null;
  solicitanteEmail: string | null;
};

export function podeAbrirNoSetor(quem: Quem, setorSlug: string): boolean {
  if (!quem.logado) return false;
  if (quem.admin) return true;
  return quem.setorSlug === null || quem.setorSlug === setorSlug;
}

/** GESTOR com setor mapeado: o único papel, além do ADMIN, que gere chamados. */
export function ehGestorDeSetor(quem: Quem): boolean {
  return quem.logado && quem.papel === "GESTOR" && quem.setorSlug !== null;
}

export function podeGerir(quem: Quem, alvo: AlvoChamado): boolean {
  if (!quem.logado) return false;
  if (quem.admin) return true;
  return ehGestorDeSetor(quem) && alvo.setorSlug !== null && quem.setorSlug === alvo.setorSlug;
}

export function abriuOChamado(quem: Quem, alvo: AlvoChamado): boolean {
  if (!quem.logado || !quem.email || !alvo.solicitanteEmail) return false;
  return quem.email === alvo.solicitanteEmail.trim().toLowerCase();
}

export function podeLer(quem: Quem, alvo: AlvoChamado): boolean {
  return podeGerir(quem, alvo) || abriuOChamado(quem, alvo);
}

/** Recorte da fila (/tickets): o mesmo conjunto que a pessoa pode ler. */
export type RecorteDaFila =
  | { tipo: "todos"; setorSlug: string | null }
  | { tipo: "setorEProprios"; setorSlug: string; email: string | null }
  | { tipo: "proprios"; email: string }
  | { tipo: "nenhum" };

export function recorteDaFila(quem: Quem, setorPedido: string | null): RecorteDaFila {
  if (!quem.logado) return { tipo: "nenhum" };
  if (quem.admin) return { tipo: "todos", setorSlug: setorPedido };
  if (ehGestorDeSetor(quem) && quem.setorSlug !== null) {
    return { tipo: "setorEProprios", setorSlug: quem.setorSlug, email: quem.email };
  }
  if (quem.email) return { tipo: "proprios", email: quem.email };
  return { tipo: "nenhum" };
}
