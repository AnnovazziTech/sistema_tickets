import { createHash, timingSafeEqual } from "node:crypto";
import { registrar } from "./log-json";
import { FORMATO_CHAVE_SERVICO, PREFIXO_CHAVE_SERVICO } from "./servico-leitura-rotas";

/**
 * Configuração e conferência da chave de serviço (só no servidor Node).
 *
 * Desligada por padrão. Só vale quando SERVICO_LEITURA_CHAVE está definida no
 * ambiente do processo, no formato `tickets_sl_` + 29 caracteres ou mais.
 * Valor fora do formato não liga nada: o recurso fica desligado, o erro vai
 * para o log uma vez (sem o valor) e o sistema continua no ar. Para revogar,
 * troca-se ou apaga-se a variável e reinicia-se o serviço; nenhuma sessão de
 * pessoa é afetada.
 */

type ConfiguracaoDaChave =
  | { estado: "desligada" }
  | { estado: "invalida" }
  | { estado: "ligada"; resumo: Buffer };

// Guardada no processo, e não no módulo, para valer uma vez só mesmo que o
// Next carregue este arquivo em mais de um pacote (rotas e instrumentation).
declare global {
  // eslint-disable-next-line no-var
  var __ticketsChaveDeServico: ConfiguracaoDaChave | undefined;
}

function resumo(valor: string): Buffer {
  return createHash("sha256").update(valor, "utf8").digest();
}

export function lerConfiguracaoDaChave(): ConfiguracaoDaChave["estado"] {
  const existente = globalThis.__ticketsChaveDeServico;
  if (existente) return existente.estado;

  const valor = process.env.SERVICO_LEITURA_CHAVE ?? "";
  let configuracao: ConfiguracaoDaChave;
  if (valor === "") {
    configuracao = { estado: "desligada" };
  } else if (!FORMATO_CHAVE_SERVICO.test(valor)) {
    registrar(
      "error",
      { variavel: "SERVICO_LEITURA_CHAVE", decisao: "desligada" },
      `chave de serviço fora do formato (${PREFIXO_CHAVE_SERVICO} e 40 caracteres ou mais): recurso desligado`,
    );
    configuracao = { estado: "invalida" };
  } else {
    configuracao = { estado: "ligada", resumo: resumo(valor) };
  }
  globalThis.__ticketsChaveDeServico = configuracao;
  return configuracao.estado;
}

/**
 * Compara pelo resumo SHA-256, para que o tempo de resposta não dependa de
 * quantos caracteres do começo da chave o chamador acertou.
 */
export function conferirChaveDeServico(token: string): boolean {
  lerConfiguracaoDaChave();
  const atual = globalThis.__ticketsChaveDeServico;
  if (!atual || atual.estado !== "ligada") return false;
  if (!token.startsWith(PREFIXO_CHAVE_SERVICO)) return false;
  return timingSafeEqual(resumo(token), atual.resumo);
}
