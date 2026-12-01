import type { PoolClient, QueryResultRow } from "pg";
import { getPool, temBanco } from "@/lib/db";
import { ConsultaIndisponivel } from "./erros";

/**
 * Acesso ao banco das consultas de serviço: sempre numa transação READ ONLY,
 * com prazo para conectar e para cada comando. Mesmo que um erro de código
 * tentasse escrever, o Postgres recusaria dentro desta transação.
 */

const PRAZO_CONEXAO_MS = 5_000;
const PRAZO_COMANDO_MS = 10_000;

export type Leitor = <T extends QueryResultRow>(sql: string, parametros: readonly unknown[]) => Promise<T[]>;

async function conectarComPrazo(): Promise<PoolClient> {
  const tentativa = getPool().connect();
  let expirou = false;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<never>((_, rejeitar) => {
    relogio = setTimeout(() => {
      expirou = true;
      rejeitar(new ConsultaIndisponivel());
    }, PRAZO_CONEXAO_MS);
  });
  try {
    return await Promise.race([tentativa, prazo]);
  } catch (erro) {
    // A conexão pode chegar depois do prazo: devolve ao pool para não vazar.
    if (expirou) tentativa.then((c) => c.release(), () => undefined);
    throw erro;
  } finally {
    clearTimeout(relogio);
  }
}

export async function emLeitura<T>(trabalho: (ler: Leitor) => Promise<T>): Promise<T> {
  if (!temBanco()) throw new ConsultaIndisponivel();
  const cliente = await conectarComPrazo();
  let conexaoQuebrada: Error | undefined;
  try {
    await cliente.query("BEGIN TRANSACTION READ ONLY");
    await cliente.query(`SET LOCAL statement_timeout = ${PRAZO_COMANDO_MS}`);
    const ler: Leitor = async <R extends QueryResultRow>(sql: string, parametros: readonly unknown[]) =>
      (await cliente.query<R>(sql, [...parametros])).rows;
    const resultado = await trabalho(ler);
    await cliente.query("COMMIT");
    return resultado;
  } catch (erro) {
    try {
      await cliente.query("ROLLBACK");
    } catch (falha) {
      conexaoQuebrada = falha instanceof Error ? falha : new Error("rollback falhou");
    }
    throw erro;
  } finally {
    // Com a conexão quebrada, o pool descarta o cliente em vez de reaproveitar.
    cliente.release(conexaoQuebrada);
  }
}
