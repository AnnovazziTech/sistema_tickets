/**
 * Log estruturado em uma linha JSON por evento, na saída padrão, de onde o
 * Loki coleta. Mesmos campos do pino dos outros sistemas (level, time, app,
 * msg), sem dependência nova.
 *
 * Nunca passar aqui chave, token, nome, e-mail ou texto escrito por pessoa:
 * só identificadores técnicos, método, rota e decisão.
 */
const NIVEIS = { info: 30, warn: 40, error: 50 } as const;

export type NivelDeLog = keyof typeof NIVEIS;
export type CamposDeLog = Readonly<Record<string, string | number | boolean | null>>;

export function registrar(nivel: NivelDeLog, campos: CamposDeLog, mensagem: string): void {
  const linha = JSON.stringify({
    level: NIVEIS[nivel],
    time: new Date().toISOString(),
    app: "tickets",
    ...campos,
    msg: mensagem,
  });
  if (nivel === "error") console.error(linha);
  else console.log(linha);
}
