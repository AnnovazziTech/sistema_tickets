/**
 * Roda uma vez quando o Next inicializa o servidor (no standalone, ao atender
 * o primeiro pedido; o healthcheck do contêiner já provoca isso). Lê a
 * configuração da chave de serviço só de leitura para que um valor fora do
 * formato apareça no log logo (uma vez, sem o valor), e não só na primeira
 * consulta do Cérebro.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { lerConfiguracaoDaChave } = await import("./lib/servico-leitura-chave");
    lerConfiguracaoDaChave();
  }
}
