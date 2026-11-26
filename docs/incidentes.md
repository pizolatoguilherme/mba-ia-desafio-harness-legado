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
