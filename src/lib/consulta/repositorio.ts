import { FECHADOS, type StatusTicket } from "@/lib/tickets/status";
import type { Leitor } from "./leitura-db";
import type { SituacaoDePrazo } from "./parametros";

/**
 * Consultas de serviço sobre tickets.tickets.
 *
 * Regra deste arquivo: só sai do banco o que não identifica pessoa. As colunas
 * lidas são id, protocolo, setor_id, formulario_id, status, prioridade, datas e
 * metas de prazo, mais o nome do setor e o nome do formulário (categoria).
 * Nunca entram aqui: titulo (é o nome do funcionário no DHO), respostas,
 * solicitante_*, responsavel_*, ticket_comentarios, ticket_historico,
 * tickets.usuarios nem a definição do formulário.
 *
 * Todo instante é contado no horário de Brasília. "Fechado" é a mesma lista
 * de status fechados da aplicação (concluido, reprovado, cancelado).
 */

const FUSO = "America/Sao_Paulo";

/**
 * Colunas derivadas por chamado, usadas por todas as consultas.
 * $1 = status fechados (text[]), $2 = agora (timestamptz).
 */
const DERIVADAS = `
    t.id::text                                   AS id,
    t.setor_id::text                             AS setor_id,
    s.nome                                       AS setor_nome,
    t.formulario_id::text                        AS categoria_id,
    f.nome                                       AS categoria_nome,
    t.status::text                               AS status,
    t.prioridade                                 AS prioridade,
    t.data_abertura                              AS data_abertura,
    t.data_primeira_resposta                     AS data_primeira_resposta,
    t.sla_resposta_meta_min                      AS meta_resposta,
    t.sla_resolucao_meta_min                     AS meta_atendimento,
    (t.status::text <> ALL($1::text[]))          AS aberto,
    CASE WHEN t.data_primeira_resposta IS NOT NULL
         THEN EXTRACT(EPOCH FROM (t.data_primeira_resposta - t.data_abertura)) / 60 END AS min_resposta,
    CASE WHEN t.status::text = ANY($1::text[]) AND t.data_fechamento IS NOT NULL
         THEN EXTRACT(EPOCH FROM (t.data_fechamento - t.data_abertura)) / 60 END       AS min_atendimento,
    EXTRACT(EPOCH FROM ($2::timestamptz - t.data_abertura)) / 60                       AS min_decorridos
`;

const ORIGEM = `
  FROM tickets.tickets t
  JOIN tickets.setores s     ON s.id = t.setor_id
  JOIN tickets.formularios f ON f.id = t.formulario_id
`;

/** Atrasos de chamado em aberto, sobre as colunas de DERIVADAS. */
const ATRASO_RESPOSTA = `(aberto AND meta_resposta IS NOT NULL AND min_resposta IS NULL AND min_decorridos > meta_resposta)`;
const ATRASO_ATENDIMENTO = `(aberto AND meta_atendimento IS NOT NULL AND min_decorridos > meta_atendimento)`;
const SEM_PRAZO = `(aberto AND meta_resposta IS NULL AND meta_atendimento IS NULL)`;

const SOMAS = `
    count(*)::int                                                     AS total,
    count(*) FILTER (WHERE aberto)::int                               AS em_aberto,
    count(*) FILTER (WHERE NOT aberto)::int                           AS fechados,
    count(min_resposta)::int                                          AS com_resposta,
    COALESCE(sum(min_resposta), 0)::float8                            AS soma_min_resposta,
    count(min_atendimento)::int                                       AS com_atendimento,
    COALESCE(sum(min_atendimento), 0)::float8                         AS soma_min_atendimento,
    count(*) FILTER (WHERE meta_resposta IS NOT NULL AND min_resposta IS NOT NULL
                       AND min_resposta <= meta_resposta)::int        AS resposta_no_prazo,
    count(*) FILTER (WHERE meta_resposta IS NOT NULL
                       AND ((min_resposta IS NOT NULL AND min_resposta > meta_resposta)
                            OR ${ATRASO_RESPOSTA}))::int              AS resposta_fora_prazo,
    count(*) FILTER (WHERE meta_atendimento IS NOT NULL AND min_atendimento IS NOT NULL
                       AND min_atendimento <= meta_atendimento)::int  AS atendimento_no_prazo,
    count(*) FILTER (WHERE meta_atendimento IS NOT NULL
                       AND ((min_atendimento IS NOT NULL AND min_atendimento > meta_atendimento)
                            OR ${ATRASO_ATENDIMENTO}))::int           AS atendimento_fora_prazo,
    count(*) FILTER (WHERE ${ATRASO_RESPOSTA})::int                   AS atrasados_resposta,
    count(*) FILTER (WHERE ${ATRASO_ATENDIMENTO})::int                AS atrasados_atendimento,
    count(*) FILTER (WHERE ${ATRASO_RESPOSTA} OR ${ATRASO_ATENDIMENTO})::int AS atrasados,
    count(*) FILTER (WHERE ${SEM_PRAZO})::int                         AS sem_prazo
`;

/** Somas aditivas de um grupo de chamados; o serviço combina e tira médias. */
export interface Somas {
  total: number;
  em_aberto: number;
  fechados: number;
  com_resposta: number;
  soma_min_resposta: number;
  com_atendimento: number;
  soma_min_atendimento: number;
  resposta_no_prazo: number;
  resposta_fora_prazo: number;
  atendimento_no_prazo: number;
  atendimento_fora_prazo: number;
  atrasados_resposta: number;
  atrasados_atendimento: number;
  atrasados: number;
  sem_prazo: number;
}

export interface Celula extends Somas {
  mes: string;
  setor_id: string;
  setor_nome: string;
  categoria_id: string;
  categoria_nome: string;
  status: StatusTicket;
  prioridade: number;
}

/**
 * Chamados abertos (pelo mês de abertura, em Brasília) entre `inicio` e
 * `fimExclusivo`, somados por mês, setor, categoria, status e prioridade.
 */
export async function celulasDoPeriodo(
  ler: Leitor,
  inicio: string,
  fimExclusivo: string,
  agora: Date,
): Promise<Celula[]> {
  return ler<Celula>(
    `WITH base AS (
       SELECT ${DERIVADAS},
              to_char(date_trunc('month', t.data_abertura AT TIME ZONE '${FUSO}'), 'YYYY-MM') AS mes
       ${ORIGEM}
       WHERE t.data_abertura >= ($3::date::timestamp AT TIME ZONE '${FUSO}')
         AND t.data_abertura <  ($4::date::timestamp AT TIME ZONE '${FUSO}')
     )
     SELECT mes, setor_id, setor_nome, categoria_id, categoria_nome, status, prioridade, ${SOMAS}
       FROM base
      GROUP BY mes, setor_id, setor_nome, categoria_id, categoria_nome, status, prioridade`,
    [FECHADOS, agora.toISOString(), inicio, fimExclusivo],
  );
}

export interface SituacaoPorStatus extends Somas {
  status: StatusTicket;
}

/** Todos os chamados em aberto agora, de qualquer mês, somados por status. */
export async function situacaoAtualPorStatus(ler: Leitor, agora: Date): Promise<SituacaoPorStatus[]> {
  return ler<SituacaoPorStatus>(
    `WITH base AS (SELECT ${DERIVADAS} ${ORIGEM})
     SELECT status, ${SOMAS}
       FROM base
      WHERE aberto
      GROUP BY status`,
    [FECHADOS, agora.toISOString()],
  );
}

export interface FiltroDeAbertos {
  status: StatusTicket | null;
  situacaoPrazo: SituacaoDePrazo | null;
}

export interface LinhaDeAberto {
  id: string;
  protocolo: string | null;
  setor_id: string;
  setor_nome: string;
  categoria_id: string;
  categoria_nome: string;
  status: StatusTicket;
  prioridade: number;
  mes: string;
  aberto_em: string;
  dias_em_aberto: number;
  primeira_resposta_em: string | null;
  prazo_primeira_resposta: string | null;
  prazo_atendimento: string | null;
  atraso_resposta: boolean;
  atraso_atendimento: boolean;
  situacao_prazo: SituacaoDePrazo;
}

const ABERTOS = `
  WITH base AS (SELECT ${DERIVADAS}, t.protocolo AS protocolo ${ORIGEM}),
  abertos AS (
    SELECT base.*,
           ${ATRASO_RESPOSTA}    AS atraso_resposta,
           ${ATRASO_ATENDIMENTO} AS atraso_atendimento,
           CASE WHEN ${ATRASO_RESPOSTA} OR ${ATRASO_ATENDIMENTO} THEN 'atrasado'
                WHEN ${SEM_PRAZO} THEN 'sem_prazo'
                ELSE 'no_prazo' END AS situacao_prazo
      FROM base
     WHERE aberto
  )
`;

const FILTRO_ABERTOS = `
  WHERE ($3::text IS NULL OR status = $3::text)
    AND ($4::text IS NULL OR situacao_prazo = $4::text)
`;

export async function contarAbertos(ler: Leitor, filtro: FiltroDeAbertos, agora: Date): Promise<number> {
  const linhas = await ler<{ total: number }>(
    `${ABERTOS} SELECT count(*)::int AS total FROM abertos ${FILTRO_ABERTOS}`,
    [FECHADOS, agora.toISOString(), filtro.status, filtro.situacaoPrazo],
  );
  return linhas[0]?.total ?? 0;
}

/** Datas saem só com o dia (sem hora), no horário de Brasília. */
export async function listarAbertos(
  ler: Leitor,
  filtro: FiltroDeAbertos,
  agora: Date,
  limite: number,
  deslocamento: number,
): Promise<LinhaDeAberto[]> {
  return ler<LinhaDeAberto>(
    `${ABERTOS}
     SELECT id, protocolo, setor_id, setor_nome, categoria_id, categoria_nome, status, prioridade,
            to_char(data_abertura AT TIME ZONE '${FUSO}', 'YYYY-MM')    AS mes,
            to_char(data_abertura AT TIME ZONE '${FUSO}', 'YYYY-MM-DD') AS aberto_em,
            floor(min_decorridos / 1440)::int                          AS dias_em_aberto,
            to_char(data_primeira_resposta AT TIME ZONE '${FUSO}', 'YYYY-MM-DD') AS primeira_resposta_em,
            CASE WHEN meta_resposta IS NOT NULL THEN
              to_char((data_abertura + make_interval(mins => meta_resposta)) AT TIME ZONE '${FUSO}', 'YYYY-MM-DD')
            END AS prazo_primeira_resposta,
            CASE WHEN meta_atendimento IS NOT NULL THEN
              to_char((data_abertura + make_interval(mins => meta_atendimento)) AT TIME ZONE '${FUSO}', 'YYYY-MM-DD')
            END AS prazo_atendimento,
            atraso_resposta, atraso_atendimento, situacao_prazo
       FROM abertos
       ${FILTRO_ABERTOS}
      ORDER BY data_abertura ASC, id::bigint ASC
      LIMIT $5 OFFSET $6`,
    [FECHADOS, agora.toISOString(), filtro.status, filtro.situacaoPrazo, limite, deslocamento],
  );
}
