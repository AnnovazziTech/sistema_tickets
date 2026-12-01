import { registrar } from "@/lib/log-json";

/**
 * Código de uma falha, sem a mensagem. O erro do Postgres traz na mensagem e no `detail`
 * valores gravados (nome, e-mail, salário) e trechos de SQL; por isso só sai o código
 * (SQLSTATE, ou o código do Node como ECONNREFUSED) ou o tipo do erro.
 */
export function codigoDaFalha(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const codigo = (err as { code: unknown }).code;
    if (typeof codigo === "string" && /^[A-Za-z0-9_]{1,40}$/.test(codigo)) return codigo;
  }
  if (err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name)) return err.name;
  return "desconhecido";
}

/** Registra a falha em JSON, só com onde aconteceu e o código. Nunca o erro cru. */
export function registrarFalha(onde: string, err: unknown): void {
  registrar("error", { onde, codigo: codigoDaFalha(err) }, "falha");
}
