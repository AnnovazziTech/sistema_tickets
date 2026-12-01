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
