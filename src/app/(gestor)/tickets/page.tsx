import Link from "next/link";
import { Ticket } from "lucide-react";
import { Card, PageHeader } from "@/components/ui";
import { listarFila } from "@/lib/tickets/servico";
import { STATUS_VALIDOS, rotuloStatus, tomStatus, type StatusTicket } from "@/lib/tickets/status";
import { escopoDaTela } from "@/lib/auth/sessao";
import { lerSlugDeRota } from "@/lib/parametros-rota";

export const dynamic = "force-dynamic";

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; setor?: string }>;
}) {
  const busca = await searchParams;
  const escopo = await escopoDaTela("/tickets");

  // Filtros só com valor conhecido; o resto é ignorado.
  const status = STATUS_VALIDOS.includes(busca.status as StatusTicket) ? (busca.status as StatusTicket) : null;
  const setor = typeof busca.setor === "string" ? lerSlugDeRota(busca.setor) : null;

  // ADMIN: todos (com filtro de setor opcional); GESTOR: o próprio setor e os que abriu;
  // os demais, inclusive quem não tem setor mapeado: só os que abriram.
  const tickets = await listarFila(escopo, { setorSlug: escopo.admin ? setor : null, status });
  const gestorDeSetor = escopo.papel === "GESTOR" && !!escopo.setorSlug;

  const filtro = (label: string, valor: string | null) => {
    const params = new URLSearchParams();
    if (valor) params.set("status", valor);
    if (escopo.admin && setor) params.set("setor", setor);
    const qs = params.toString();
    const ativo = (status ?? "") === (valor ?? "");
    return (
      <Link
        key={label}
        href={`/tickets${qs ? `?${qs}` : ""}`}
        className={`rounded-full px-3 py-1 text-xs font-semibold ${
          ativo ? "bg-faj-azul text-white" : "bg-faj-bg-suave text-faj-texto-dim hover:bg-faj-border"
        }`}
      >
        {label}
      </Link>
    );
  };

  return (
    <div>
      <PageHeader
        titulo="Tickets"
        subtitulo={
          escopo.admin
            ? "Todos os setores."
            : gestorDeSetor
              ? `Setor: ${escopo.setorSlug} e os tickets que você abriu.`
              : "Tickets que você abriu."
        }
        icone={Ticket}
      />

      <div className="mb-4 flex flex-wrap gap-1.5">
        {filtro("Todos", null)}
        {STATUS_VALIDOS.map((s) => filtro(rotuloStatus(s), s))}
      </div>

      <Card titulo={`${tickets.length} ticket(s)`}>
        {tickets.length === 0 ? (
          <p className="text-sm text-faj-texto-dim">Nenhum ticket encontrado com este filtro.</p>
        ) : (
          <ul className="divide-y divide-faj-border">
            {tickets.map((t) => (
              <li key={t.id} className="flex items-center gap-2 py-2 text-sm">
                <Link href={`/tickets/${t.id}`} className="font-mono text-xs font-semibold text-faj-azul hover:underline">
                  {t.protocolo ?? `#${t.id}`}
                </Link>
                <span className="truncate text-faj-texto">{t.titulo ?? "—"}</span>
                <span className="text-xs text-faj-texto-muted">{t.setorNome}</span>
                <span className="ml-auto text-xs text-faj-texto-muted">{t.dataAbertura}</span>
                {t.slaEstourado && (
                  <span className="rounded-full bg-faj-erro/10 px-2 py-0.5 text-[10px] font-semibold text-faj-erro">
                    SLA
                  </span>
                )}
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${tomStatus(t.status)}`}>
                  {rotuloStatus(t.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
