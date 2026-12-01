import { query, transacao } from "@/lib/db";
import { buildZodSchema } from "@/lib/forms/buildZodSchema";
import { getFormularioPublicado } from "@/lib/forms/repo";
import { camposDeDados } from "@/lib/forms/tipos";
import { enviarNotificacaoTicket } from "@/lib/email";
import { registrarFalha } from "@/lib/falhas";

export type ResultadoCriacao =
  | {
      ok: true;
      status: number;
      data: { id: string; protocolo: string; emailEnviado: boolean; destinatarios: string };
    }
  | { ok: false; status: number; error: string; issues?: { path: (string | number)[]; message: string }[] };

type SlaRow = { tempo_primeira_resposta_min: number; tempo_resolucao_min: number; prioridade: number };
type InsRow = { id: string; ano: string };

/** Quem abre o chamado, sempre tirado da sessão (nunca do corpo do pedido). */
export type Solicitante = { nome: string | null; email: string | null; usuarioId: string | null };

/** Campos do formulário que identificam o solicitante: o valor vem da sessão. */
export const CAMPOS_DO_SOLICITANTE = { nome: "solicitanteNome", email: "solicitanteEmail" } as const;

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Cria um ticket genérico: valida o corpo contra a definição publicada do formulário,
 * grava em tickets.tickets (com snapshot de SLA), registra o histórico inicial e
 * notifica os responsáveis (best-effort). Reutilizado pela rota genérica e pelo shim do DHO.
 *
 * Quem pode abrir é decidido antes, em `abrirChamado` (lib/tickets/servico.ts). Os campos de
 * solicitante do formulário recebem nome e e-mail da sessão; o que vier no corpo é ignorado.
 */
export async function criarTicket(
  setorSlug: string,
  formSlug: string,
  body: unknown,
  solicitante: Solicitante,
): Promise<ResultadoCriacao> {
  const form = await getFormularioPublicado(setorSlug, formSlug);
  if (!form) {
    return { ok: false, status: 404, error: "Formulário não encontrado." };
  }
  if (form.formularioId == null || form.versaoId == null || form.setorId == null) {
    return {
      ok: false,
      status: 503,
      error:
        "Formulário ainda não publicado no banco. Configure DATABASE_URL e rode `npm run migrate` + `npm run seed`.",
    };
  }

  const campos = camposDeDados(form.def);
  const ids = new Set(campos.map((c) => c.id));
  // Solicitante da sessão por cima do que veio no corpo, antes de validar.
  const entrada = ehObjeto(body) ? { ...body } : body;
  if (ehObjeto(entrada)) {
    if (ids.has(CAMPOS_DO_SOLICITANTE.nome)) entrada[CAMPOS_DO_SOLICITANTE.nome] = solicitante.nome ?? "";
    if (ids.has(CAMPOS_DO_SOLICITANTE.email)) entrada[CAMPOS_DO_SOLICITANTE.email] = solicitante.email ?? "";
  }

  const parsed = buildZodSchema(form.def).safeParse(entrada);
  if (!parsed.success) {
    return {
      ok: false,
      status: 422,
      error: "Há campos inválidos na solicitação.",
      issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
    };
  }
  // Só os campos de dados do formulário são gravados; chave desconhecida no corpo não entra.
  const respostas: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data)) if (ids.has(k)) respostas[k] = v;

  const titulo = form.def.campoTitulo ? String(respostas[form.def.campoTitulo] ?? "") : null;
  const solicitanteNome = solicitante.nome || null;
  const solicitanteEmail = solicitante.email || null;

  let protocolo: string;
  let ticketId: string;
  try {
    // Snapshot do SLA padrão do formulário (tipo NULL).
    const sla = (
      await query<SlaRow>(
        `SELECT tempo_primeira_resposta_min, tempo_resolucao_min, prioridade
           FROM tickets.sla_config
          WHERE formulario_id = $1 AND tipo IS NULL AND ativo
          ORDER BY prioridade DESC
          LIMIT 1`,
        [form.formularioId],
      )
    )[0];

    // Ticket, protocolo e histórico inicial juntos: ou entram os três, ou nenhum.
    const gravado = await transacao(async (c) => {
      const ins = (
        await c.query<InsRow>(
          `INSERT INTO tickets.tickets (
             formulario_id, formulario_versao_id, setor_id, titulo, respostas,
             solicitante_usuario_id, solicitante_nome, solicitante_email,
             prioridade, sla_resposta_meta_min, sla_resolucao_meta_min
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11)
           RETURNING id, to_char(created_at, 'YYYY') AS ano`,
          [
            form.formularioId,
            form.versaoId,
            form.setorId,
            titulo,
            JSON.stringify(respostas),
            solicitante.usuarioId,
            solicitanteNome,
            solicitanteEmail,
            sla?.prioridade ?? 0,
            sla?.tempo_primeira_resposta_min ?? null,
            sla?.tempo_resolucao_min ?? null,
          ],
        )
      ).rows[0];

      const prot = `${form.prefixo}-${ins.ano}-${String(ins.id).padStart(5, "0")}`;
      await c.query(`UPDATE tickets.tickets SET protocolo = $1 WHERE id = $2`, [prot, ins.id]);
      await c.query(
        `INSERT INTO tickets.ticket_historico (ticket_id, para_status, autor_id, autor_nome, comentario)
         VALUES ($1, 'aberto', $2, $3, 'Ticket aberto')`,
        [ins.id, solicitante.usuarioId, solicitanteNome],
      );
      return { id: ins.id, protocolo: prot };
    });
    protocolo = gravado.protocolo;
    ticketId = gravado.id;
  } catch (err) {
    registrarFalha("criarTicket", err);
    return {
      ok: false,
      status: 500,
      error:
        "Não foi possível registrar a solicitação. Verifique a conexão com o banco (DATABASE_URL) e a migração.",
    };
  }

  // E-mail fora da transação (best-effort: falha aqui não desfaz o chamado).
  let email: { enviado: boolean; destinatarios: string };
  try {
    email = await enviarNotificacaoTicket(form.def, respostas, protocolo);
  } catch (err) {
    registrarFalha("criarTicket.email", err);
    email = { enviado: false, destinatarios: "" };
  }
  return {
    ok: true,
    status: 201,
    data: {
      id: ticketId,
      protocolo,
      emailEnviado: email.enviado,
      destinatarios: email.destinatarios,
    },
  };
}
