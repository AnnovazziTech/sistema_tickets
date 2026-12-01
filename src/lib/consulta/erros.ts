/**
 * Falhas das consultas de serviço, cada uma com o código HTTP certo.
 * A mensagem é fixa: nunca ecoa o que o chamador mandou, nem detalhe de banco.
 */
export type CodigoErroConsulta = "PARAMETRO_INVALIDO" | "INDISPONIVEL" | "ERRO_INTERNO";

export class ErroDeConsulta extends Error {
  constructor(
    readonly codigo: CodigoErroConsulta,
    readonly status: number,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = "ErroDeConsulta";
  }
}

export class ParametroInvalido extends ErroDeConsulta {
  constructor(aceitos: readonly string[]) {
    super(
      "PARAMETRO_INVALIDO",
      400,
      aceitos.length > 0
        ? `Parâmetro desconhecido, repetido ou fora do formato. Aceitos: ${aceitos.join(", ")}`
        : "Esta consulta não aceita parâmetros",
    );
  }
}

export class ConsultaIndisponivel extends ErroDeConsulta {
  constructor() {
    super("INDISPONIVEL", 503, "Consulta indisponível no momento");
  }
}
