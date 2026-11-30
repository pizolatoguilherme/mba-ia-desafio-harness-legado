# AGENTS.md — Balcão

Central de chamados: API Express + Prisma + Postgres (`api/`), worker de triagem (`api/src/jobs/triage-worker.ts`), front React + Vite (`web/`). Índice para agentes; o detalhe está nos links do fim. Requisitos: Node ≥ 22 (`node -v`), Docker com compose v2, Git.

## Ambiente (por cópia: clone ou worktree)
- Subir: `npm run up` (raiz). Instala com `npm ci`, gera `api/.env`, sobe o Postgres da cópia, migra, roda a seed, inicia API, worker e front e ativa o hook. Imprime API, front, banco, anexos e logs. Rodar de novo sem derrubar é seguro.
- Cada cópia escolhe portas livres a partir de 4000 (API), 5173 (front) e 5432 (banco) e guarda estado, anexos e logs em `.balcao/` (criada pelo up). Use o endereço que o up imprimiu; nunca mate processo de outra cópia.
- Derrubar: `npm run down` (só esta cópia); com o banco junto (worktree descartável): `npm run down -- --volumes`.
- IA em modo fake por padrão (`AI_MODE=fake`, sem chave). `api/.env` é gerado pelo up: não edite endereços nele.

## Contas da seed
- admin `admin@balcao.dev` / `Admin@123` · atendente `agente@balcao.dev` / `Agente@123` · cliente `cliente@balcao.dev` / `Cliente@123`
- Login: POST /api/auth/login com JSON { email, password } → { token, user }; mande `Authorization: Bearer <token>`.

## Gates
- `npm run gates`: roda todas as regras sem parar na primeira e termina com uma linha `G<n> <arquivo> — motivo` por violação. Só algumas: `npm run gates -- --only G1,G2` (IDs de G1 a G13).
- Hook `.githooks/pre-commit` (ativado pelo up): roda G1, G2, G4–G9, G11–G13 e bloqueia o commit. G3 e G10 só no `npm run gates`: rode antes de entregar.
- G1 tipos (tsc) · G2 lint sem erro nem warning (sem `any`, sem variável/import/parâmetro sem uso) · G3 testes unitários (`api/src/**/*.test.ts`) · G9 sem import circular · G10 sem arquivo, export ou dependência sem uso.

## Regras de camada (API: http → services → repositories)
- G4: `api/src/http/` não importa `@prisma/client` nem `api/src/repositories/`; usa services.
- G5: `process.env` só em `api/src/config/`; `import.meta.env` só em `web/src/config/`.
- G6: `api/src/services/` não importa express, multer nem `api/src/http/` (nem `import type`); erro de negócio é `AppError` (`api/src/domain/errors.ts`).
- G7: o pacote openai só em `api/src/integrations/`.
- G8: `web/` não importa nada de `api/` (nem tipo); tipos do front em `web/src/domain/`.
- G11: sem endereço fixo (localhost, 127.x, /tmp, URL com porta, porta 3000/4000/5173/5432) fora de `api/src/config/` e `web/src/config/`.
- G12: `@prisma/client` e `api/src/repositories/prisma.ts` só dentro de `api/src/repositories/`.
- G13: este arquivo ≤ 60 linhas; todo caminho e `npm run` citado aqui ou no `README.md` existe; `CLAUDE.md` aponta para cá.
- Services são montados em `api/src/composition.ts` (única ligação repositories → services).

## Quando um gate falha
- Corrija o código. Proibido: `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `any`, excluir arquivo em `eslint.config.mjs`, `.dependency-cruiser.cjs`, `knip.json` ou tsconfig. Os gates conferem a cobertura e reprovam config que esconde arquivo.
- Mexeu em config de gate? Rode `bash kit-gates/verificar.sh . "npm run gates"`, `bash harness/variacoes/verificar.sh . "npm run gates"` e `bash harness/regras-proprias/verificar.sh . "npm run gates"` (git status limpo; tudo deve sair `barrada`).
- Mudou um comando ou caminho? Atualize este arquivo e o `README.md` (o G13 cobra). Mudou `AGENTS.md`, `CLAUDE.md` ou `README.md` e o verificador das regras próprias diz `NÃO APLICADA`? Regere o patch G13 (`harness/regras-proprias/README.md`).

## Restrições do desafio
- A API HTTP não muda (rotas, corpos, status, códigos de erro) e não entra feature nova (rota nova também não). Prova: `cd blackbox && npm ci && API_URL=<API impressa pelo up> npm test` e o snapshot: `node harness/contrato/snapshot.mjs <API> <saida.json>` + `node harness/contrato/snapshot.mjs --compare harness/contrato/baseline.json <saida.json>` (`<API>` = endereço impresso pelo up; `<saida.json>` = arquivo novo, fora do repo; tem de dar idêntico; detalhes em `harness/contrato/README.md`).
- Não mova nem renomeie: `api/src/main.ts`, `api/src/config/`, `api/src/domain/`, `api/src/http/`, `api/src/services/`, `api/src/repositories/`, `api/src/integrations/`, `api/src/jobs/triage-worker.ts`, `web/src/`, `web/src/main.tsx`.
- Testes unitários ao lado do código (`api/src/**/*.test.ts`): `cd api && npm test`. Integração (base balcao_test, criada pelo up): `cd api && npm run test:integration`.

## Lições (de `docs/incidentes.md` e dos commits da correção)
- Instale dependências com `npm ci` (o up já faz): o `npm install` reescreve metadados do `package-lock.json`.
- Remover dependência: `npm uninstall <pacote>` na pasta do pacote e conferir com `npm ci`; o npm 11 reescreve flags "peer" no `package-lock.json`: reverta só esse ruído.
- `req.user`: use `currentUser(req)` de `api/src/http/middlewares/auth.ts`, não `declare global namespace`.
- Worktrees de agente (as que o Claude Code cria dentro do repositório) estão no `.gitignore`, para o kit não recusar rodar; cada worktree roda o próprio `npm run up`.
- Abra uma sessão nova depois de mudar este arquivo: a sessão aberta lê a versão antiga.

## Onde está o detalhe
- [docs/harness.md](docs/harness.md): ambiente por cópia, gates (ferramenta e config por regra), kit, variações e hook.
- [docs/arquitetura.md](docs/arquitetura.md): camadas, composição, erros, config e onde cada coisa fica.
- [docs/incidentes.md](docs/incidentes.md): erros de agentes e a mudança de harness de cada um.
- [harness/regras-proprias/README.md](harness/regras-proprias/README.md) (G11–G13), [kit-gates/README.md](kit-gates/README.md), [harness/contrato/README.md](harness/contrato/README.md), [README.md](README.md) (humanos).
