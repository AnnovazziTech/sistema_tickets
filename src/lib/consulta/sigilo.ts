/**
 * Sigilo de mês pequeno.
 *
 * Chamado ao RH/DP fala de pessoa. Mesmo sem nome, "1 chamado de <assunto> em
 * junho" pode apontar quem foi, se o assunto for específico e o mês tiver
 * pouco movimento. Por isso, dentro de cada mês (de abertura, em Brasília):
 *
 * 1. O setor responsável só aparece pelo nome se teve pelo menos
 *    MINIMO_POR_MES chamados no mês. Abaixo disso entra em "Outros setores".
 *    O setor também passa pela regra porque um setor com um formulário só
 *    equivale à própria categoria.
 * 2. Dentro de um setor que apareceu, a categoria (o formulário) só aparece
 *    pelo nome com pelo menos MINIMO_POR_MES chamados no mês; abaixo disso
 *    entra em "Outras categorias" daquele setor.
 * 3. Supressão complementar: o grupo "Outros"/"Outras" de um mês precisa
 *    juntar pelo menos dois nomes e MINIMO_POR_MES chamados. Se não juntar,
 *    o menor nome visível do mesmo nível também é agrupado, até fechar a
 *    conta. Sem isso, total do mês menos os nomes visíveis revelaria o número
 *    do único nome escondido.
 *
 * Toda soma de período é feita sobre estas células mensais já agrupadas, então
 * consultar períodos diferentes não permite recuperar um número escondido por
 * subtração. A lista de chamados em aberto usa o mesmo rótulo do mês de
 * abertura de cada chamado, e só mostra o protocolo (cujo prefixo indica o
 * formulário) quando a categoria pôde aparecer.
 */

export const MINIMO_POR_MES = 3;
export const ROTULO_OUTROS_SETORES = "Outros setores";
export const ROTULO_OUTRAS_CATEGORIAS = "Outras categorias";

export interface ContagemDoMes {
  setorId: string;
  setorNome: string;
  categoriaId: string;
  categoriaNome: string;
  total: number;
}

export interface Rotulo {
  /** Chave estável para somar meses: id quando visível, marcador quando agrupado. */
  setorChave: string;
  setor: string;
  categoriaChave: string;
  categoria: string;
  categoriaVisivel: boolean;
}

interface Grupo {
  chave: string;
  total: number;
}

function soma(grupos: readonly Grupo[]): number {
  return grupos.reduce((acc, g) => acc + g.total, 0);
}

/** Separa visíveis e agrupados, aplicando o mínimo e a supressão complementar. */
function separar<T extends Grupo>(grupos: readonly T[], minimo: number): { visiveis: T[]; agrupados: T[] } {
  const visiveis = grupos.filter((g) => g.total >= minimo);
  const agrupados = grupos.filter((g) => g.total > 0 && g.total < minimo);
  while (
    agrupados.length > 0 &&
    (agrupados.length < 2 || soma(agrupados) < minimo) &&
    visiveis.length > 0
  ) {
    visiveis.sort((a, b) => a.total - b.total || a.chave.localeCompare(b.chave));
    const menor = visiveis.shift();
    if (menor) agrupados.push(menor);
  }
  return { visiveis, agrupados };
}

export function chaveDaContagem(setorId: string, categoriaId: string): string {
  return `${setorId}|${categoriaId}`;
}

/**
 * Rótulos de um mês. Recebe as contagens de todos os chamados abertos no mês
 * (qualquer status) por setor e categoria; devolve o rótulo de cada par.
 */
export function rotulosDoMes(
  contagens: readonly ContagemDoMes[],
  minimo: number = MINIMO_POR_MES,
): Map<string, Rotulo> {
  type Setor = Grupo & { nome: string; categorias: Map<string, Grupo & { nome: string }> };
  const setores = new Map<string, Setor>();
  for (const c of contagens) {
    let setor = setores.get(c.setorId);
    if (!setor) {
      setor = { chave: c.setorId, nome: c.setorNome, total: 0, categorias: new Map() };
      setores.set(c.setorId, setor);
    }
    setor.total += c.total;
    const categoria = setor.categorias.get(c.categoriaId) ?? { chave: c.categoriaId, nome: c.categoriaNome, total: 0 };
    categoria.total += c.total;
    setor.categorias.set(c.categoriaId, categoria);
  }

  const rotulos = new Map<string, Rotulo>();
  const { visiveis: setoresVisiveis } = separar([...setores.values()], minimo);
  const visivel = new Set(setoresVisiveis.map((s) => s.chave));

  for (const setor of setores.values()) {
    if (!visivel.has(setor.chave)) {
      for (const categoria of setor.categorias.values()) {
        rotulos.set(chaveDaContagem(setor.chave, categoria.chave), {
          setorChave: "~outros",
          setor: ROTULO_OUTROS_SETORES,
          categoriaChave: "~outros|~outras",
          categoria: ROTULO_OUTRAS_CATEGORIAS,
          categoriaVisivel: false,
        });
      }
      continue;
    }
    const { visiveis: categoriasVisiveis } = separar([...setor.categorias.values()], minimo);
    const categoriaVisivel = new Set(categoriasVisiveis.map((c) => c.chave));
    for (const categoria of setor.categorias.values()) {
      const mostra = categoriaVisivel.has(categoria.chave);
      rotulos.set(chaveDaContagem(setor.chave, categoria.chave), {
        setorChave: setor.chave,
        setor: setor.nome,
        categoriaChave: mostra ? `${setor.chave}|${categoria.chave}` : `${setor.chave}|~outras`,
        categoria: mostra ? categoria.nome : ROTULO_OUTRAS_CATEGORIAS,
        categoriaVisivel: mostra,
      });
    }
  }
  return rotulos;
}
