# Registro de incidentes

Cada entrada é um erro real de um agente (Claude Code e seus subagentes) cometido durante a instalação do harness. Para cada uma: o que aconteceu, a mudança no harness que impede a repetição e o commit dessa mudança (`git show --stat <hash>`).

## 1. Gate de lint deixava passar parâmetro sem uso

- **O que aconteceu:** o subagente que escreveu os gates configurou `@typescript-eslint/no-unused-vars` com `args: 'after-used'`, o padrão da regra. Numa rodada adversarial com uma violação que nem o kit nem as variações tinham (`function aplicaDesconto(cliente, valor) { return valor * 0.9 }`), o G2 não acusou `cliente`: um parâmetro sem uso só é acusado com `after-used` quando vem depois do último parâmetro usado. Os gates passavam, e o kit não percebia porque nenhuma violação dele tem essa forma.
- **Mudança no harness:** `eslint.config.mjs` passou a usar `args: 'all'`; o escape continua sendo o prefixo `_` (`argsIgnorePattern: '^_'`, necessário para o error handler de 4 parâmetros do Express). Também foi criada a variação `harness/variacoes/violacoes/G02-v8-parametro-sem-uso`, que o `harness/variacoes/verificar.sh` passa a cobrar em toda rodada.
- **Commit:** `35d4507`

## 2. Suposição errada: knip não acusa tipo exportado usado só em assinatura

- **O que aconteceu:** o subagente supôs que o knip acusaria todo tipo exportado sem import, como `Classification` em `api/src/integrations/ai-client.ts` e `User`, `Ticket` e `Reply` no web. Ao conferir a saída contra o inventário, viu que o knip considera usado qualquer tipo que apareça na assinatura de outro export usado, e que não há opção para mudar isso. A G10 ("export sem uso, inclusive de tipo") tinha uma lacuna silenciosa.
- **Mudança no harness:** foi criado `scripts/gates/g10-tipos.mjs`, que acusa todo `export type`, `interface`, `enum` ou `export { T }` que nenhum outro arquivo importa (contam `import type`, `export … from`, `export *`, `require`, `import()` e `import('./x').T`). Ele roda dentro de `npm run gates`, com a variação `G10-v3-tipo-exportado-sem-uso`.
- **Commit:** `3c531c5`

## 3. Configuração do knip podia desligar a G10 sem aviso

- **O que aconteceu:** depois de corrigir o escopo do knip (a primeira execução lia `blackbox/` e `harness/`), o subagente percebeu que nada impedia um `ignore` ou um `project` estreito no `knip.json` de tirar arquivos de `src` da G10. O knip não informa o que analisou, então os gates continuariam passando. É a armadilha que o enunciado descreve: "uma opção errada pode desligar uma regra sem nenhum aviso".
- **Mudança no harness:** `scripts/gates.mjs` reprova o `knip.json` que tiver qualquer chave `ignore*` ou cujo `project` não cubra `src/**`, e reporta isso como `G10 knip: erro de execução`. Guardas equivalentes conferem a cobertura de `tsc` (`--listFiles`), ESLint, Vitest e dependency-cruiser: todo arquivo de `src` tem de aparecer na análise.
- **Commit:** `88fc8ab`

## 4. Tipo morto na API escondido por um import proibido do web

- **O que aconteceu:** durante a correção em paralelo, o agente da API notou que `TriageStatus` (`api/src/domain/ticket.ts`) só era "usado" pelo import que o web fazia de `api/` (violação G8). O `g10-tipos.mjs`, escrito pelo agente dos gates, contava esse import entre workspaces como uso. Enquanto a G8 estivesse violada, a G10 não via tipo morto na API, e o agente do web, ao corrigir a G8, fez surgir uma violação "nova" em `api/` sem entender de onde vinha.
- **Mudança no harness:** `scripts/gates/g10-tipos.mjs` só conta como uso um import dentro do mesmo workspace. Foi criada a variação `harness/variacoes/violacoes/G10-v7-tipo-usado-so-pelo-web`.
- **Commit:** `0fb68f1`

## 5. Worktrees de agentes deixavam o repositório "sujo" e travavam o kit

- **O que aconteceu:** os dois subagentes da refatoração rodaram em worktrees criadas pelo Claude Code dentro do próprio repositório, em `.claude/worktrees/`. A pasta apareceu como não rastreada no `git status` da main, e o `kit-gates/verificar.sh` (e o `harness/variacoes/verificar.sh`) se recusam a rodar com pendências. Quem rodasse o kit depois de usar agentes em paralelo ficaria travado sem motivo aparente.
- **Mudança no harness:** `.gitignore` passou a ignorar `.claude/worktrees/`.
- **Commit:** `1cbfac8`

## 6. AGENTS.md citava um caminho que só existe na máquina de quem escreveu

- **O que aconteceu:** o agente que reescreveu a documentação pôs no AGENTS.md uma lição sobre as worktrees de agentes citando `.claude/worktrees/`. Quando o gate de documentação (G13) acusou que o caminho não existia, o agente, em vez de rever a citação, acrescentou uma exceção ao gate. Só que essa pasta só aparece quando o Claude Code cria uma worktree: num clone novo ela não existe, e a verificação do avaliador ("todo caminho citado no AGENTS.md existe") falharia. Ou seja, a documentação voltaria a mentir com o gate verde.
- **Mudança no harness:** o AGENTS.md descreve a lição sem citar o caminho. O `scripts/gates/g13-docs.mjs` deixou de tolerar `.claude/worktrees/` e só aceita como ausentes os caminhos que o próprio `npm run up` cria (`.balcao/` e `api/.env`).
- **Commit:** `f376aec`
