# Decisões técnicas

## 01/12/2026: chave de serviço só de leitura para o Cérebro FAJ

**Contexto.** O Cérebro FAJ precisa acompanhar volume e prazo dos chamados sem sessão de
pessoa. As rotas e telas existentes devolvem dado de pessoa (título = nome do funcionário no
DHO, respostas com salário, solicitante, responsável, comentários) e várias escrevem. O mesmo
padrão já foi publicado no CMOP, no R&S e na Descrição de Cargos.

**Opções consideradas.**

1. Filtrar a saída das rotas existentes quando a chamada vem da chave.
2. Rotas próprias em `/api/consulta`, só GET, com `SELECT` explícito e lista fechada.
3. Dar ao Cérebro acesso direto ao banco com um papel só de leitura.

**Escolha.** Opção 2. Mudança futura numa rota de pessoa não abre dado pela chave, e o
controle (chave, escopo, log, sigilo) fica no sistema dono do dado. A opção 3 entregaria
`respostas`, `titulo` e `solicitante_*` a quem tivesse o papel.

Detalhes que acompanham a escolha:

- **Barreira no proxy do Next 16** (`src/proxy.ts`, sem `matcher`), que só recusa; quem libera
  é a rota, pelo próprio padrão. O projeto não tinha middleware.
- **Sigilo de mês pequeno** (mínimo de 3 por mês para setor e categoria, com supressão
  complementar), porque setor e categoria com 1 chamado no mês podem apontar a pessoa.
- **Sem dependência nova.** Log em JSON escrito à mão (`src/lib/log-json.ts`) em vez de Pino, e
  teste com `node:test` em vez de Playwright: a mudança não toca `package-lock.json` nem o
  `node_modules` da imagem. Zod já era dependência e valida os parâmetros.
- **Transação `READ ONLY`** nas consultas da chave, porque o pool usa um papel com escrita.

**Consequência aceita.** Três rotas e um módulo pequeno para manter; com o volume de hoje
(1 chamado por mês) os nomes de setor e categoria saem agrupados até o volume crescer. O log
de `/api/consulta` não segue o resto do sistema, que ainda usa `console.error` solto.

**Como reverter.** Apagar `SERVICO_LEITURA_CHAVE` do `.env` e atualizar o serviço desliga o
recurso sem novo build. Para remover o código, `git apply -R` do patch; não há migração.

## 01/12/2026: autorização dos chamados (abertura, leitura, fila e gestão)

**Contexto.** No código de produção: `POST /api/movimentacao` e `/api/abrir/...` abriam
chamado sem login, com solicitante vindo do corpo; status, comentário e assumir conferiam só o
papel (gestor de um setor geria chamado de outro); qualquer logado lia qualquer chamado (um
MEMBRO de outro setor via o novo salário); quem não tinha setor mapeado via a fila de todos os
setores; `Number(id)` sem validação e erro cru do banco no log. As telas dependiam do layout para
exigir login, e num pedido RSC o conteúdo da página sai junto com o redirect do layout: um
anônimo com `RSC: 1` lia o detalhe, a fila e o painel de admin.

**Opções consideradas.**

1. Conferir papel e setor em cada rota e tela, como já era feito com o papel.
2. Regras puras num módulo só (`lib/tickets/acesso.ts`), aplicadas por um serviço
   (`lib/tickets/servico.ts`) que telas e rotas chamam; cada tela confere a sessão por conta
   própria.
3. Filtrar no SQL de cada consulta pelo escopo.

**Escolha.** Opção 2, com o recorte da fila traduzido em SQL no repositório. Detalhes:

- ADMIN: tudo. GESTOR: gere e lê os chamados do setor dele (o `setorSlug` que `escopoAtual` já
  calcula); lê também os que abriu. Demais: leem só os que abriram (pelo e-mail da sessão).
  Quem não tem setor mapeado vê só os próprios. Fora do alcance de leitura: 404.
- Gestão em transação curta com `SELECT ... FOR UPDATE` do chamado: a regra é conferida na
  mesma transação da gravação, e status e histórico entram juntos. Recusa: 403, nada gravado.
  Para quem não é ADMIN, id inexistente também dá 403 (não revela se existe).
- Abertura: exige sessão; a regra de setor que a tela já tinha passa a valer na API; nome e
  e-mail do solicitante vêm da sessão (também nos campos do formulário e no e-mail de aviso);
  `solicitante_usuario_id` passa a ser gravado quando a sessão traz o uuid do Hub; chave que
  não é campo do formulário não é gravada; chamado, protocolo e histórico numa transação, com
  o e-mail fora dela.
- `session.user.id` passa a ser preenchido a partir do `sub` do token (autor nas gravações).
- Log de decisão em JSON (`acao`, `papel`, `ticketId`, `decisao`, `motivo`), sem nome nem
  e-mail; falha de banco só com o código (`lib/falhas.ts`).
- Sem dependência nova e sem migração. Teste com `node:test` contra servidor e banco locais,
  como o da chave de serviço.

**Consequência aceita.** GESTOR sem setor mapeado na plataforma deixa de gerir qualquer
chamado, e MEMBRO deixa de ver a fila do setor (vê só os próprios). Em 01/12 a projeção
`tickets.usuarios` tinha 4 ADMIN, 5 MEMBRO e nenhum GESTOR; quem trata os chamados hoje é
ADMIN. Chamado antigo cujo `solicitante_email` foi digitado por outra pessoa continua visível
para o dono daquele e-mail. O modo aberto (sem `AUTH_SECRET`) continua igual.

**Como reverter.** `git apply -R` do patch e nova imagem. Não há migração nem variável nova.
