import { notFound } from "next/navigation";
import { FormBuilder } from "@/components/builder/FormBuilder";
import { getFormularioParaEdicao } from "@/lib/forms/builderRepo";
import { SEED_DHO } from "@/lib/forms/seedDho";
import { lerIdDeRota } from "@/lib/parametros-rota";
import { escopoDeAdmin } from "@/lib/auth/sessao";

export const dynamic = "force-dynamic";

export default async function EditorPage({ params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  await escopoDeAdmin("/admin/builder");

  // Demonstração sem banco: edita o seed do DHO (não persiste).
  if (formId === "demo") {
    return (
      <FormBuilder
        formularioId={null}
        nome={SEED_DHO.formulario.nome}
        setorNome={SEED_DHO.setor.nome}
        defInicial={SEED_DHO.definicao}
      />
    );
  }

  const id = lerIdDeRota(formId);
  if (id === null) notFound();
  const f = await getFormularioParaEdicao(id);
  if (!f) notFound();

  return (
    <FormBuilder
      formularioId={f.id}
      nome={f.nome}
      setorNome={f.setorNome}
      defInicial={f.def}
    />
  );
}
