# Chave de serviço só de leitura

Permite que outro sistema da casa (hoje, o Cérebro FAJ) acompanhe o volume e os prazos dos
chamados sem usar a sessão de uma pessoa. Aqui ele aparece sempre como um único chamador
(`origem: "cerebro"` no log), nunca como pessoa.

## Como funciona

- Variável `SERVICO_LEITURA_CHAVE` no `.env` do servidor. Vazia ou ausente: recurso desligado.
  Formato obrigatório: `tickets_sl_` seguido de 29 caracteres ou mais (letras, números, `_`
  ou `-`), 40 no mínimo. Valor fora do formato não liga nada: o recurso fica desligado, o log
  registra o erro uma vez por processo (sem o valor), logo no primeiro pedido que o servidor
  atende (o healthcheck já conta), e o sistema continua no ar.
- O chamador manda `Authorization: Bearer <chave>`.
- A chave só alcança as três rotas abaixo, só com GET (e HEAD). Qualquer escrita, em qualquer
  caminho, recebe 403 `SOMENTE_LEITURA`. Qualquer outro caminho, inclusive as telas, o
  NextAuth, o login pelo Hub (`/api/auth/sso/callback`), o `/api/health` e os arquivos
  estáticos, recebe 403 `FORA_DO_ESCOPO`, sem dado.
- Chave ausente ou errada numa rota da lista: 401 `NAO_AUTORIZADO`.
- A chave nunca vira sessão. As rotas da lista não leem cookie nem chamam o NextAuth: sessão
  de pessoa sem a chave recebe 401. Em `sessaoAtual`, `ehAdmin` e `escopoAtual`, um pedido com
  a chave é tratado como pedido sem sessão e nunca como admin, nem no modo aberto sem
  `AUTH_SECRET`. A chave nunca alcança mais do que um pedido anônimo.
- Comparação em tempo constante (SHA-256 e `timingSafeEqual`).
- Consulta ao banco em transação `READ ONLY`, com prazo de 5 s para conectar e 10 s por
  comando.
- Log em JSON, uma linha por decisão, com `origem: "cerebro"`, `metodo`, `rota` e `decisao`
  (`liberada`, `recusada` com `motivo`, ou `erro`). Nunca a chave, nunca dado de pessoa.

Três barreiras, da mais externa para a mais interna:

1. `src/proxy.ts` → `src/lib/servico-leitura-borda.ts`: sem conhecer o segredo, recusa
   escrita e caminho fora da lista para todo token com a forma `tickets_sl_…`. Roda em todo
   caminho (sem `matcher`).
2. `src/lib/consulta/http.ts` → `autorizarServico` (`src/lib/servico-leitura.ts`), chamado
   por cada rota de `/api/consulta`: confere a chave e o padrão da rota que está executando (a
   pasta em `src/app`, não a URL recebida). As escritas exportadas por essas rotas respondem
   `SOMENTE_LEITURA` mesmo que o pedido passe do proxy.
3. `src/lib/auth/sessao.ts`: `sessaoAtual`, `ehAdmin` e `escopoAtual` tratam o pedido com a
   chave como pedido sem sessão.

A lista fechada fica em `src/lib/servico-leitura-rotas.ts` (`ROTAS_DO_SERVICO`). Rota nova
nessa lista só depois de conferir que ela não devolve dado de pessoa.

## Rotas

Base: `https://tickets.grupofaj.com.br/api`. Resposta: `{ success, data, paginacao? }`.
Erro: `{ success: false, error: { code, message } }`.

| Caminho | O que traz |
|---|---|
| `/consulta/chamados/resumo` | totais do período (pelo mês de abertura) e as mesmas contas por status, setor responsável, categoria e prioridade; mais a situação de agora (todos os chamados em aberto, atrasados, sem prazo, por status) |
| `/consulta/chamados/por-mes` | as mesmas contas mês a mês, com as quebras por status, setor, categoria e prioridade de cada mês |
| `/consulta/chamados/abertos` | chamados em aberto, do mais antigo para o mais novo: número, protocolo, categoria, setor responsável, status, prioridade, datas (só o dia) e situação de prazo |

Parâmetros (lista fechada por rota; desconhecido, repetido ou fora do formato: 400
`PARAMETRO_INVALIDO`, sem ecoar o valor):

- `resumo` e `por-mes`: `de` e `ate` no formato `AAAA-MM`. Padrão: os últimos 12 meses até
  o mês corrente. No máximo 24 meses por pedido.
- `abertos`: `pagina` (padrão 1), `porPagina` (padrão 50, máximo 200), `status` (`aberto`,
  `em_analise`, `aguardando_solicitante`, `aprovado`) e `situacaoPrazo` (`no_prazo`,
  `atrasado`, `sem_prazo`).

Indicadores de cada grupo: `total`, `emAberto`, `fechados`, `atrasados`,
`atrasadosPrimeiraResposta`, `atrasadosAtendimento`, `semPrazo`,
`tempoMedioPrimeiraRespostaMin`, `tempoMedioAtendimentoMin`, `pctPrimeiraRespostaNoPrazo`,
`pctAtendimentoNoPrazo`.

Definições (as mesmas da tela de gestão):

- Mês = mês de abertura do chamado, no horário de Brasília.
- Fechado = `concluido`, `reprovado` ou `cancelado`; o resto é "em aberto".
- Prazo = metas gravadas no chamado ao abrir (`sla_resposta_meta_min` e
  `sla_resolucao_meta_min`), em minutos corridos.
- Tempo de atendimento = da abertura ao fechamento, só para fechados.
- Atrasado = em aberto com a meta de 1ª resposta vencida sem resposta, ou com a meta de
  atendimento vencida.
- % no prazo = no prazo ÷ (no prazo + fora do prazo), contando como "fora" também o chamado
  em aberto com a meta já vencida. Sem base, o valor é `null`.

## O que nunca sai

Nenhum nome, e-mail ou identificador de solicitante, atendente ou responsável; nenhum título
(no formulário do DHO o título é o nome do funcionário); nenhuma resposta de formulário
(salário, cargo, observações); nenhum comentário, histórico ou anexo; nada da projeção
`tickets.usuarios`. As consultas leem só id, protocolo, setor, formulário, status, prioridade,
datas e metas (`src/lib/consulta/repositorio.ts`).

## Sigilo de mês pequeno

Chamado ao RH/DP fala de pessoa. Mesmo sem nome, "1 chamado de licença em junho" pode apontar
quem foi. Por isso, em cada mês:

1. O setor responsável só aparece pelo nome com pelo menos **3** chamados no mês; abaixo
   disso entra em "Outros setores". O setor passa pela regra porque um setor com um formulário
   só equivale à própria categoria.
2. Dentro de um setor que apareceu, a categoria (o formulário) só aparece pelo nome com pelo
   menos 3 chamados no mês; abaixo disso entra em "Outras categorias" daquele setor.
3. O grupo "Outros"/"Outras" do mês precisa juntar pelo menos dois nomes e 3 chamados; se não
   juntar, o menor nome visível do mesmo nível também é agrupado. Sem isso, total do mês menos
   os nomes visíveis revelaria o único nome escondido.

Os totais não mudam. As somas de período são feitas sobre essas células mensais já agrupadas,
então pedir períodos diferentes não recupera um número escondido por subtração. Na lista de
abertos, setor e categoria seguem o rótulo do mês de abertura do chamado, e o protocolo (cujo
prefixo indica o formulário, como `MOV-`) só sai quando a categoria pôde aparecer; senão sai
`null` e fica o `numero`.

Em 01/12/2026 a base de produção tinha 2 chamados, cada um num mês e num formulário
diferente. Com a regra, os dois aparecem hoje como "Outros setores / Outras categorias", e os
nomes passam a aparecer conforme o volume chegar a 3 por mês. O mínimo fica em
`MINIMO_POR_MES` (`src/lib/consulta/sigilo.ts`); mudar o número é decisão do RH/DP.

## Ligar, trocar e revogar

Gerar no servidor, direto no `.env`, sem passar pelo terminal de ninguém (sem aspas: o Swarm
lê o `env_file` literalmente):

```bash
cd /root/tickets
printf '\nSERVICO_LEITURA_CHAVE=tickets_sl_%s\n' "$(openssl rand -hex 32)" >> .env
chmod 600 .env
```

Depois, publicar como de costume (build da imagem e atualização do serviço, ver
`docs/DEPLOY.md`). Trocar: substituir a linha e atualizar o serviço. Revogar: apagar a linha
e atualizar o serviço. Nenhuma sessão de pessoa é afetada. Incluir também a linha
`SERVICO_LEITURA_CHAVE=` (sem valor) no `.env.example`.

## Testes

`tests/consulta-servico.test.mjs` (`npm run test:consulta`), só com `node:test`, `fetch` e
`pg`, contra servidores e Postgres **locais** (recusa rodar se o banco ou os servidores não
forem `127.0.0.1`/`localhost`). Grava massa ZZTESTE com nome, e-mail, salário, CPF e texto de
propósito, varre todas as respostas e apaga a massa no fim. As variáveis estão no cabeçalho do
arquivo: um servidor com a chave, `AUTH_SECRET` e `AUTH_DEV_LOGIN=true`; um sem a chave; um
com a chave fora do formato; e os arquivos de log do primeiro e do terceiro.
