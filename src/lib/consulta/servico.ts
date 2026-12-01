import { rotuloStatus, type StatusTicket } from "@/lib/tickets/status";
import { emLeitura } from "./leitura-db";
import {
  POR_PAGINA_PADRAO,
  intervaloDeMeses,
  resolverPeriodo,
  type Periodo,
  type SituacaoDePrazo,
} from "./parametros";
import {
  celulasDoPeriodo,
  contarAbertos,
  listarAbertos,
  situacaoAtualPorStatus,
  type Celula,
  type Somas,
} from "./repositorio";
import {
  MINIMO_POR_MES,
  ROTULO_OUTRAS_CATEGORIAS,
  ROTULO_OUTROS_SETORES,
  chaveDaContagem,
  rotulosDoMes,
  type ContagemDoMes,
  type Rotulo,
} from "./sigilo";

/**
 * Regras das consultas de serviço. Nada aqui lê ou devolve dado de pessoa:
 * só contagens, prazos e rótulos de setor e categoria já passados pelo sigilo
 * de mês pequeno (sigilo.ts).
 */

// ---------------------------------------------------------------------------
// Indicadores

export interface Indicadores {
  /** Chamados abertos no período (pelo mês de abertura). */
  total: number;
  /** Desses, quantos seguem em aberto hoje. */
  emAberto: number;
  fechados: number;
  /** Em aberto com prazo vencido (1ª resposta ou atendimento). */
  atrasados: number;
  atrasadosPrimeiraResposta: number;
  atrasadosAtendimento: number;
  /** Em aberto sem meta de prazo configurada. */
  semPrazo: number;
  tempoMedioPrimeiraRespostaMin: number | null;
  tempoMedioAtendimentoMin: number | null;
  /** % no prazo entre os que já têm resultado (respondidos, ou vencidos sem resposta). */
  pctPrimeiraRespostaNoPrazo: number | null;
  /** % no prazo entre os que já têm resultado (fechados, ou em aberto já vencidos). */
  pctAtendimentoNoPrazo: number | null;
}

const SOMAS_ZERADAS: Somas = {
  total: 0,
  em_aberto: 0,
  fechados: 0,
  com_resposta: 0,
  soma_min_resposta: 0,
  com_atendimento: 0,
  soma_min_atendimento: 0,
  resposta_no_prazo: 0,
  resposta_fora_prazo: 0,
  atendimento_no_prazo: 0,
  atendimento_fora_prazo: 0,
  atrasados_resposta: 0,
  atrasados_atendimento: 0,
  atrasados: 0,
  sem_prazo: 0,
};

const CAMPOS_SOMADOS = Object.keys(SOMAS_ZERADAS) as (keyof Somas)[];

function acumular(destino: Somas, origem: Somas): void {
  for (const campo of CAMPOS_SOMADOS) destino[campo] += Number(origem[campo]);
}

function media(somaMin: number, quantidade: number): number | null {
  return quantidade > 0 ? Math.round(somaMin / quantidade) : null;
}

function percentual(noPrazo: number, foraPrazo: number): number | null {
  const base = noPrazo + foraPrazo;
  return base > 0 ? Math.round((noPrazo / base) * 1000) / 10 : null;
}

function indicadores(s: Somas): Indicadores {
  return {
    total: s.total,
    emAberto: s.em_aberto,
    fechados: s.fechados,
    atrasados: s.atrasados,
    atrasadosPrimeiraResposta: s.atrasados_resposta,
    atrasadosAtendimento: s.atrasados_atendimento,
    semPrazo: s.sem_prazo,
    tempoMedioPrimeiraRespostaMin: media(s.soma_min_resposta, s.com_resposta),
    tempoMedioAtendimentoMin: media(s.soma_min_atendimento, s.com_atendimento),
    pctPrimeiraRespostaNoPrazo: percentual(s.resposta_no_prazo, s.resposta_fora_prazo),
    pctAtendimentoNoPrazo: percentual(s.atendimento_no_prazo, s.atendimento_fora_prazo),
  };
}

/** Soma por chave, guardando o rótulo de saída de cada chave. */
class Agrupador<R> {
  private readonly grupos = new Map<string, { rotulo: R; somas: Somas }>();

  somar(chave: string, rotulo: R, somas: Somas): void {
    let grupo = this.grupos.get(chave);
    if (!grupo) {
      grupo = { rotulo, somas: { ...SOMAS_ZERADAS } };
      this.grupos.set(chave, grupo);
    }
    acumular(grupo.somas, somas);
  }

  /** Maior total primeiro; grupos "Outros"/"Outras" (chave com ~) por último. */
  saida(): (R & Indicadores)[] {
    return [...this.grupos.entries()]
      .sort(([ca, a], [cb, b]) => {
        const agrupadoA = ca.includes("~") ? 1 : 0;
        const agrupadoB = cb.includes("~") ? 1 : 0;
        return agrupadoA - agrupadoB || b.somas.total - a.somas.total || ca.localeCompare(cb);
      })
      .map(([, g]) => ({ ...g.rotulo, ...indicadores(g.somas) }));
  }
}

// ---------------------------------------------------------------------------
// Rótulos por mês

function rotulosPorMes(celulas: readonly Celula[]): Map<string, Map<string, Rotulo>> {
  const contagens = new Map<string, Map<string, ContagemDoMes>>();
  for (const c of celulas) {
    let doMes = contagens.get(c.mes);
    if (!doMes) {
      doMes = new Map();
      contagens.set(c.mes, doMes);
    }
    const chave = chaveDaContagem(c.setor_id, c.categoria_id);
    const atual = doMes.get(chave);
    if (atual) atual.total += c.total;
    else
      doMes.set(chave, {
        setorId: c.setor_id,
        setorNome: c.setor_nome,
        categoriaId: c.categoria_id,
        categoriaNome: c.categoria_nome,
        total: c.total,
      });
  }
  const resultado = new Map<string, Map<string, Rotulo>>();
  for (const [mes, doMes] of contagens) resultado.set(mes, rotulosDoMes([...doMes.values()]));
  return resultado;
}

function rotuloDaCelula(rotulos: Map<string, Map<string, Rotulo>>, mes: string, setorId: string, categoriaId: string): Rotulo {
  const rotulo = rotulos.get(mes)?.get(chaveDaContagem(setorId, categoriaId));
  // Sem rótulo calculado, agrupa: nunca mostra nome por omissão.
  return (
    rotulo ?? {
      setorChave: "~outros",
      setor: ROTULO_OUTROS_SETORES,
      categoriaChave: "~outros|~outras",
      categoria: ROTULO_OUTRAS_CATEGORIAS,
      categoriaVisivel: false,
    }
  );
}

interface Quebras {
  porStatus: ({ status: StatusTicket; statusRotulo: string } & Indicadores)[];
  porSetor: ({ setor: string } & Indicadores)[];
  porCategoria: ({ setor: string; categoria: string } & Indicadores)[];
  porPrioridade: ({ prioridade: number } & Indicadores)[];
}

function quebrar(
  celulas: readonly Celula[],
  rotulos: Map<string, Map<string, Rotulo>>,
): { totais: Indicadores } & Quebras {
  const total: Somas = { ...SOMAS_ZERADAS };
  const porStatus = new Agrupador<{ status: StatusTicket; statusRotulo: string }>();
  const porSetor = new Agrupador<{ setor: string }>();
  const porCategoria = new Agrupador<{ setor: string; categoria: string }>();
  const porPrioridade = new Agrupador<{ prioridade: number }>();
  for (const c of celulas) {
    const r = rotuloDaCelula(rotulos, c.mes, c.setor_id, c.categoria_id);
    acumular(total, c);
    porStatus.somar(c.status, { status: c.status, statusRotulo: rotuloStatus(c.status) }, c);
    porSetor.somar(r.setorChave, { setor: r.setor }, c);
    porCategoria.somar(r.categoriaChave, { setor: r.setor, categoria: r.categoria }, c);
    porPrioridade.somar(String(c.prioridade), { prioridade: c.prioridade }, c);
  }
  return {
    totais: indicadores(total),
    porStatus: porStatus.saida(),
    porSetor: porSetor.saida(),
    porCategoria: porCategoria.saida(),
    porPrioridade: porPrioridade.saida(),
  };
}

const REGRA_DE_SIGILO = {
  minimoPorMes: MINIMO_POR_MES,
  descricao:
    `Setor e categoria só aparecem pelo nome quando o mês teve pelo menos ${MINIMO_POR_MES} chamados ` +
    `daquele setor ou categoria; abaixo disso entram em "${ROTULO_OUTROS_SETORES}" ou "${ROTULO_OUTRAS_CATEGORIAS}". ` +
    "Os totais não mudam.",
} as const;

function descreverPeriodo(p: Periodo) {
  return { de: p.de, ate: p.ate, referencia: "mês de abertura do chamado, horário de Brasília" };
}

// ---------------------------------------------------------------------------
// Consultas

export async function resumo(entrada: { de?: string; ate?: string }, agora: Date) {
  const periodo = resolverPeriodo(entrada, agora);
  const { celulas, situacao } = await emLeitura(async (ler) => ({
    celulas: await celulasDoPeriodo(ler, periodo.inicio, periodo.fimExclusivo, agora),
    situacao: await situacaoAtualPorStatus(ler, agora),
  }));

  const somasAgora: Somas = { ...SOMAS_ZERADAS };
  for (const s of situacao) acumular(somasAgora, s);

  return {
    data: {
      periodo: descreverPeriodo(periodo),
      geradoEm: agora.toISOString(),
      regraDeSigilo: REGRA_DE_SIGILO,
      ...quebrar(celulas, rotulosPorMes(celulas)),
      situacaoAtual: {
        descricao: "Todos os chamados em aberto agora, de qualquer mês de abertura.",
        emAberto: somasAgora.em_aberto,
        atrasados: somasAgora.atrasados,
        atrasadosPrimeiraResposta: somasAgora.atrasados_resposta,
        atrasadosAtendimento: somasAgora.atrasados_atendimento,
        semPrazo: somasAgora.sem_prazo,
        porStatus: situacao
          .map((s) => ({
            status: s.status,
            statusRotulo: rotuloStatus(s.status),
            emAberto: s.em_aberto,
            atrasados: s.atrasados,
          }))
          .sort((a, b) => b.emAberto - a.emAberto || a.status.localeCompare(b.status)),
      },
    },
  };
}

export async function porMes(entrada: { de?: string; ate?: string }, agora: Date) {
  const periodo = resolverPeriodo(entrada, agora);
  const celulas = await emLeitura((ler) => celulasDoPeriodo(ler, periodo.inicio, periodo.fimExclusivo, agora));
  const rotulos = rotulosPorMes(celulas);

  const porMesDeAbertura = new Map<string, Celula[]>();
  for (const c of celulas) {
    const lista = porMesDeAbertura.get(c.mes) ?? [];
    lista.push(c);
    porMesDeAbertura.set(c.mes, lista);
  }

  return {
    data: {
      periodo: descreverPeriodo(periodo),
      geradoEm: agora.toISOString(),
      regraDeSigilo: REGRA_DE_SIGILO,
      meses: periodo.meses.map((mes) => {
        const { totais, ...quebras } = quebrar(porMesDeAbertura.get(mes) ?? [], rotulos);
        return { mes, ...totais, ...quebras };
      }),
    },
  };
}

export interface ChamadoEmAberto {
  /** Número interno do chamado (o mesmo dos 5 dígitos finais do protocolo). */
  numero: number;
  /** Protocolo completo; null quando a categoria está agrupada (o prefixo a revelaria). */
  protocolo: string | null;
  categoria: string;
  setor: string;
  status: StatusTicket;
  statusRotulo: string;
  prioridade: number;
  abertoEm: string;
  diasEmAberto: number;
  primeiraRespostaEm: string | null;
  prazoPrimeiraResposta: string | null;
  prazoAtendimento: string | null;
  situacaoPrazo: SituacaoDePrazo;
  atrasadoPrimeiraResposta: boolean;
  atrasadoAtendimento: boolean;
}

export async function abertos(
  entrada: { pagina?: number; porPagina?: number; status?: StatusTicket; situacaoPrazo?: SituacaoDePrazo },
  agora: Date,
) {
  const pagina = entrada.pagina ?? 1;
  const porPagina = entrada.porPagina ?? POR_PAGINA_PADRAO;
  const filtro = { status: entrada.status ?? null, situacaoPrazo: entrada.situacaoPrazo ?? null };

  const { total, linhas, celulas } = await emLeitura(async (ler) => {
    const totalDeAbertos = await contarAbertos(ler, filtro, agora);
    const linhasDaPagina = await listarAbertos(ler, filtro, agora, porPagina, (pagina - 1) * porPagina);
    // Rótulos do mês de abertura de cada chamado, contando todos os chamados
    // daquele mês (qualquer status), como nas consultas agregadas.
    const meses = [...new Set(linhasDaPagina.map((l) => l.mes))].sort();
    const celulasDosMeses =
      meses.length > 0
        ? await (async () => {
            const p = intervaloDeMeses(meses[0], meses[meses.length - 1]);
            return celulasDoPeriodo(ler, p.inicio, p.fimExclusivo, agora);
          })()
        : [];
    return { total: totalDeAbertos, linhas: linhasDaPagina, celulas: celulasDosMeses };
  });

  const rotulos = rotulosPorMes(celulas);
  const data: ChamadoEmAberto[] = linhas.map((l) => {
    const r = rotuloDaCelula(rotulos, l.mes, l.setor_id, l.categoria_id);
    return {
      numero: Number(l.id),
      protocolo: r.categoriaVisivel ? l.protocolo : null,
      categoria: r.categoria,
      setor: r.setor,
      status: l.status,
      statusRotulo: rotuloStatus(l.status),
      prioridade: l.prioridade,
      abertoEm: l.aberto_em,
      diasEmAberto: l.dias_em_aberto,
      primeiraRespostaEm: l.primeira_resposta_em,
      prazoPrimeiraResposta: l.prazo_primeira_resposta,
      prazoAtendimento: l.prazo_atendimento,
      situacaoPrazo: l.situacao_prazo,
      atrasadoPrimeiraResposta: l.atraso_resposta,
      atrasadoAtendimento: l.atraso_atendimento,
    };
  });

  return {
    data,
    paginacao: { pagina, porPagina, total, totalPaginas: Math.ceil(total / porPagina) },
  };
}
