import { notFound, redirect } from "next/navigation";
import { FormRenderer } from "@/components/renderer/FormRenderer";
import { getCatalogos } from "@/lib/catalogos";
import { getFormularioPublicado } from "@/lib/forms/repo";
import type { FormDef } from "@/lib/forms/tipos";
import { escopoDaTela, type Escopo } from "@/lib/auth/sessao";
import { lerSlugDeRota } from "@/lib/parametros-rota";
import { podeAbrirNoSetor } from "@/lib/tickets/acesso";
import { CAMPOS_DO_SOLICITANTE } from "@/lib/tickets/criarTicket";

export const dynamic = "force-dynamic";

/** Os campos de solicitante mostram nome e e-mail da sessão, só para leitura. */
function comSolicitanteDaSessao(def: FormDef, escopo: Escopo): FormDef {
  const valor = new Map<string, string | null>([
    [CAMPOS_DO_SOLICITANTE.nome, escopo.nome],
    [CAMPOS_DO_SOLICITANTE.email, escopo.email],
  ]);
  return {
    ...def,
    secoes: def.secoes.map((secao) => ({
      ...secao,
      campos: secao.campos.map((campo) =>
        valor.has(campo.id)
          ? {
              ...campo,
              tipo: "somenteLeitura",
              conteudo: valor.get(campo.id) ?? "—",
              obrigatorio: false,
              obrigatorioQuando: undefined,
              dica: "Preenchido pelo seu login.",
            }
          : campo,
      ),
    })),
  };
}

export default async function FormularioPage({
  params,
}: {
  params: Promise<{ setorSlug: string; formSlug: string }>;
}) {
  const brutos = await params;
  const setorSlug = lerSlugDeRota(brutos.setorSlug);
  const formSlug = lerSlugDeRota(brutos.formSlug);
  if (!setorSlug || !formSlug) notFound();

  // Exige login (a tela confere por conta própria, sem depender do layout).
  const escopo = await escopoDaTela(`/${setorSlug}/${formSlug}`);
  // Gestor/membro só abre formulário do próprio setor (mesma regra da API).
  if (!podeAbrirNoSetor(escopo, setorSlug)) redirect("/sem-acesso");

  const form = await getFormularioPublicado(setorSlug, formSlug);
  if (!form) notFound();

  const catalogos = await getCatalogos();
  return (
    <FormRenderer
      def={comSolicitanteDaSessao(form.def, escopo)}
      catalogos={catalogos}
      action={`/api/abrir/${setorSlug}/${formSlug}`}
    />
  );
}
