# Harness do Balcão: ambiente, gates e hook

Detalhe do que o [AGENTS.md](../AGENTS.md) resume. Para a visão de quem só quer rodar, veja o [README](../README.md).

## Ambiente por cópia (`npm run up` / `npm run down`)

Código: `scripts/up.mjs`, `scripts/down.mjs` e `scripts/lib/` (sem dependências: só módulos do Node).

**Identidade.** A cópia é a pasta raiz do repositório (`git rev-parse --show-toplevel`; fora do Git, a pasta que contém `scripts/`). O id é `<nome-da-pasta>-<6 hex do sha256 do caminho absoluto>`, por exemplo `desafio-09-1b628b`. Duas worktrees nunca têm o mesmo id, mesmo com o mesmo nome de pasta (`scripts/lib/context.mjs`).

**Estado.** Tudo que é da cópia fica em `.balcao/` (no `.gitignore`):

| Caminho | Conteúdo |
|---|---|
| `.balcao/state.json` | portas, pids e hashes de config dos processos, URLs, id e projeto compose |
| `.balcao/uploads/` | anexos (`UPLOAD_DIR` do `api/.env`) |
| `.balcao/logs/` | `api.log`, `worker.log`, `web.log`, `setup.log` (npm ci, prisma, seed) |

Um `state.json` copiado de outra pasta (ex.: `cp -r`) é descartado: só as portas são aproveitadas como preferência.

**Portas.** API a partir de 4000, front a partir de 5173, banco a partir de 5432 (a 3000 é pulada). Uma porta é livre quando nada escuta nem aceita bind em 127.0.0.1, ::1 e nos curingas, e nenhum container a publica (`scripts/lib/ports.mjs`, só com o módulo `net`). Na subida seguinte, a cópia reaproveita as portas anteriores se continuam livres ou são dela.

**Banco.** Cada cópia sobe o seu Postgres 16 com `docker compose -p balcao-<id>` (container e volume próprios), publicado em `127.0.0.1:<porta>` (`BALCAO_DB_PORT` no `docker-compose.yml`). O up cria também a base `balcao_test` (testes de integração) e roda `prisma migrate deploy` nas duas.

**`api/.env`.** Gerado a cada subida. Endereços (`DATABASE_URL`, `DATABASE_URL_TEST`, `UPLOAD_DIR`, `PORT`, `CORS_ORIGIN`) são sempre regravados; os demais (`JWT_SECRET`, `AI_MODE`, `OPENAI_API_KEY`, `TRIAGE_INTERVAL_MS`) mantêm o valor que já estiver lá. O front recebe `VITE_API_URL` com a API da própria cópia, e a API libera no CORS só o front da própria cópia.

**Seed.** `api/prisma/seed.ts` é idempotente: faz upsert das três contas e só cria os chamados de exemplo se faltarem. O up roda a seed em toda subida.

**Processos.** API (`tsx watch`), worker e front (Vite com `--strictPort`) sobem destacados, como líderes de grupo, com o binário local da cópia; o pid só é considerado "desta cópia" se a linha de comando cita o `node_modules` dela (`isOurs` em `scripts/lib/proc.mjs`). Rodar o up de novo mantém o que está vivo e saudável, reinicia o que mudou de config e sobe o que morreu. O up espera `/api/health` com banco ok e o front responder; se algo falha, mostra o final do log.

**Dependências.** O up roda `npm ci` (nunca `npm install`) na raiz, em `api/` e em `web/` só quando o `package-lock.json` mudou ou falta `node_modules`, e `prisma generate` quando o schema ou o lock mudou.

**Derrubar.** `npm run down` encerra o grupo de cada processo do `state.json` (se ainda for desta cópia) e faz `docker compose -p balcao-<id> down`; `npm run down -- --volumes` apaga também o volume do banco. Não toca em outra cópia.

## Gates (`npm run gates`)

Orquestrador: `scripts/gates.mjs`. Roda as verificações em paralelo, nunca para na primeira falha, imprime um resumo por ferramenta, o detalhe (arquivo:linha e mensagem) e a lista final, uma linha por violação:

```
G4 api/src/http/routes/stats.ts — importa api/src/repositories/stats-repository.ts
G10 web/package.json axios — dependencies sem uso
```

Sai 0 só sem violações. Crash ou config inválida de uma ferramenta também reprova (`G<n> <ferramenta>: erro de execução`). `npm run gates -- --only G1,G2` roda só as verificações dessas regras. Se faltar `node_modules`, roda `npm ci` antes; se faltar o Prisma Client, `prisma generate`.

| ID | Ferramenta | Config |
|---|---|---|
| G1 | `tsc --noEmit` em `api/` e em `web/` | `api/tsconfig.json`, `web/tsconfig.json` |
| G2 | ESLint 9 + typescript-eslint, `--max-warnings 0` | `eslint.config.mjs` |
| G3 | Vitest de `api/` | `api/vitest.config.mts` |
| G4, G6, G7, G8, G9, G12 | dependency-cruiser | `.dependency-cruiser.cjs` (o nome de cada regra começa com o ID) |
| G5 | `scripts/gates/g5-env.mjs` (AST do compilador TypeScript) | o próprio script |
| G10 | knip + `scripts/gates/g10-tipos.mjs` (export de tipo sem uso) | `knip.json` |
| G11 | `scripts/gates/g11-enderecos.mjs` (AST) | o próprio script |
| G13 | `scripts/gates/g13-docs.mjs` | o próprio script |

**Import só de tipo (G6, G8, G12).** O dependency-cruiser roda com `tsPreCompilationDeps: true` e `parser: 'tsc'`: vê `import type`, `import { type X }`, `export type ... from`, `require`, `import()` dinâmico, `import x = require()` e tipos `import('pkg').T`. Sem essa opção, imports só de tipo somem da análise sem aviso. Import relativo que não resolve (alvo inexistente) é reavaliado pelo `gates.mjs` com o caminho normalizado contra as mesmas regras.

**Guardas de cobertura.** Uma opção errada pode desligar uma regra sem aviso; por isso o `gates.mjs` reprova quando: algum `.ts/.tsx` de `src` fica fora do programa do `tsc` (`--listFiles`); o ESLint não analisou algum arquivo de `api/src` ou `web/src`; algum `api/src/**/*.test.ts` não rodou no Vitest (e, se o Vitest falha sem arquivo falho no relatório, como num erro não tratado que escapa do teste, roda cada arquivo sozinho para acusar o culpado); o dependency-cruiser não viu algum arquivo de `src`; o `knip.json` sai do formato esperado: chave fora da lista (`ignore*`, config de plugin), `include`/`exclude` que tire um tipo de problema da G10 (files, dependencies, exports, types, nsExports, nsTypes, enumMembers, duplicates…) ou `rules` que desligue algum, `entry` de `api`/`web` diferente da lista fixada em `scripts/gates.mjs` (`KNIP_ENTRIES`; um `src/**` faria todo arquivo parecer usado) ou `project` que não cubra `src/**` ou tenha negação (`G10 knip: erro de execução — <motivo>`). Supressões não funcionam: `noInlineConfig` ignora `eslint-disable` (e o aviso reprova) e `ban-ts-comment` proíbe `@ts-ignore`, `@ts-expect-error` e `@ts-nocheck`.

**G13 (documentação).** `AGENTS.md` com no máximo 60 linhas; todo caminho entre crases ou em link no `AGENTS.md` existe (placeholders `<...>` e globs tolerados; `.balcao/` e `api/.env` só existem depois do `npm run up`); links do `README.md` e do `CLAUDE.md` existem; todo `npm run <script>`, `npm test` e `npm start` do `AGENTS.md` e do `README.md` existe no `package.json` da pasta onde roda. A pasta é a raiz, salvo um `cd <pasta>` antes na mesma linha ou no mesmo bloco de código: escreva `cd api && npm run seed`, não "dentro de api/, `npm run seed`".

## Testar os gates

Com `git status` limpo e dependências instaladas:

```bash
bash kit-gates/verificar.sh . "npm run gates"                   # kit oficial: 19 violações de G1-G10
bash harness/variacoes/verificar.sh . "npm run gates"           # 58 variações nossas de G1-G10
bash harness/regras-proprias/verificar.sh . "npm run gates"     # exemplos de G11, G12 e G13
bash kit-gates/verificar.sh . "npm run gates" G4                # só uma regra
```

Todos terminam com `Resultado: todas as violacoes foram barradas.`. O formato dos exemplos (`manifesto` com `regra=`/`cita=` e `arquivos/**/*.modelo`) está em [kit-gates/README.md](../kit-gates/README.md); os da G13 são patches (`harness/regras-proprias/patches/`), explicados em [harness/regras-proprias/README.md](../harness/regras-proprias/README.md). Rode os três sempre que mexer em config de gate ou num script de `scripts/gates/`.

`harness/gates-linha-de-base.txt` guarda a saída dos gates na `main` antes da correção (a lista de trabalho). `harness/contrato/` tem o snapshot HTTP da API original (277 casos) para provar que a refatoração não mudou respostas.

## Hook pre-commit

`.githooks/pre-commit` (POSIX sh), ativado pelo `npm run up` com `git config core.hooksPath .githooks` (vale para as worktrees do repositório). Acha um Node ≥ 22 (o do `PATH` ou o mais novo de nvm, volta ou homebrew), roda `scripts/gates.mjs --only G1,G2,G4,G5,G6,G7,G8,G9,G11,G12,G13` sobre a árvore de trabalho e bloqueia o commit se algum falhar. G3 (testes) e G10 (código morto) ficam fora do hook para não travar trabalho em andamento; rode `npm run gates` antes de entregar.
