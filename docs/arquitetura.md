# Arquitetura do Balcão

Onde cada coisa fica e por quê. As regras que os gates cobram estão resumidas no [AGENTS.md](../AGENTS.md); ferramenta e config de cada uma, em [docs/harness.md](harness.md).

## API (`api/src/`)

Fluxo de uma requisição: `http/` (rota) → `services/` (regra de negócio) → `repositories/` (Prisma) → Postgres.

| Pasta / arquivo | Papel | Pode importar | Não pode importar |
|---|---|---|---|
| `main.ts` | entrada da API: `createApp(services).listen(env.port)` | `composition.ts`, `http/`, `config/` | |
| `composition.ts` | raiz de composição: instancia repositories e services e os liga | tudo de `api/src` | |
| `config/env.ts` | único leitor de `process.env` (G5) e único lugar com endereço padrão (G11) | `zod` | |
| `domain/` | tipos de domínio (`ticket.ts`, `user.ts`) e `AppError` (`errors.ts`) | nada de camada | |
| `http/` | app Express (`app.ts`), rotas (`routes/`), middlewares (`middlewares/auth.ts`), `errorHandler` (`errors.ts`) | `services/`, `domain/`, `config/` | Prisma, `repositories/` (G4) |
| `services/` | regras de negócio, recebem repositórios pelo construtor | `repositories/` (tipos das interfaces), `domain/`, `integrations/` | express, multer, `http/` (G6); Prisma (G12) |
| `repositories/` | acesso a dados; `prisma.ts` cria o único `PrismaClient` | `@prisma/client`, `config/`, `domain/` | |
| `integrations/ai-client.ts` | cliente de IA: modo fake (palavras-chave) e openai | `openai` (só aqui, G7), `config/` | |
| `jobs/triage-worker.ts` | entrada do worker, processo separado; usa o `triageService` da composição | `composition.ts`, `config/` | Prisma direto (G12) |

**Composição.** `api/src/composition.ts` é o único lugar que liga repositories a services. O `http/app.ts` exporta `createApp(services)` e cada rota é uma fábrica que recebe os services de que precisa (ex.: `ticketRoutes(tickets, attachments, suggestions)`). Para criar uma rota nova: service em `services/`, repositório (se precisar de banco) em `repositories/`, instância em `composition.ts`, fábrica de rota em `http/routes/` registrada no `createApp`. Para acrescentar uma rota a um recurso que já existe, use o router dele (ex.: `http/routes/tickets.ts`, que já aplica `requireAuth`) e estenda o service e o repositório do recurso (ex.: um método novo em `reply-repository.ts`, na interface e na classe Prisma). Tipo de resposta: deixe o TypeScript inferir ou declare sem `export`; tipo exportado que só um arquivo usa é acusado pela G10.

**Erros.** Um service lança `new AppError(status, codigo, mensagem)` (`api/src/domain/errors.ts`) sem conhecer o Express. O `errorHandler` de `api/src/http/errors.ts` traduz em `{ "error": codigo, "message": mensagem }` com o status; também trata `MulterError` (422) e JSON inválido (400); o resto vira 500 `internal_error`. Rotas assíncronas passam por `asyncHandler`.

**Usuário autenticado.** `requireAuth` (em `api/src/http/middlewares/auth.ts`) valida o JWT e grava o usuário na requisição; a rota lê com `currentUser(req)`, tipado, sem `any` e sem `declare global`. O service recebe um `CurrentUser` (de `domain/`), nunca o `Request`. Upload: a rota repassa `req.file` como um objeto simples (`originalname`, `mimetype`, `size`, `buffer`) para o `AttachmentService`.

**Config.** `api/src/config/env.ts` valida o que é exigido no import (`NODE_ENV`, `CORS_ORIGIN`) e expõe `env` (porta, segredo do JWT, pasta de anexos, intervalo do worker). `DATABASE_URL` só é exigida por `databaseUrl()`, chamada ao criar o `PrismaClient`: por isso os testes unitários rodam sem banco. `AI_MODE` e `OPENAI_API_KEY` são lidos a cada chamada (`aiMode()`, `openaiApiKey()`). Os valores vêm do `api/.env`, gerado por cópia pelo `npm run up`.

**Testes.** Unitários ao lado do código (`api/src/**/*.test.ts`, Vitest, sem banco; G3). Integração em `api/test/integration/`, contra a base `balcao_test` (`DATABASE_URL_TEST`). Caixa-preta em `blackbox/`, contra a API no ar (`API_URL`).

## Front (`web/src/`)

| Pasta / arquivo | Papel |
|---|---|
| `main.tsx` | entrada (rotas do React Router) |
| `config/env.ts` | único leitor de `import.meta.env` (G5): `API_URL` vem de `VITE_API_URL`, que o up preenche com a API da cópia |
| `domain/ticket.ts` | tipos de domínio do front (status, categoria, prioridade, triagem), repetidos de propósito: o front não importa nada de `api/` (G8) |
| `api/` | clientes HTTP (`fetch`, sem axios) que usam `API_URL` |
| `pages/`, `components/`, `utils/` | telas, componentes e formatação |

## Fora de `src`

- `api/prisma/`: schema, migrations e seed idempotente.
- `scripts/`: ambiente (`up.mjs`, `down.mjs`, `lib/`) e gates (`gates.mjs`, `gates/`).
- `harness/`: snapshot do contrato HTTP, variações e regras próprias para testar os gates.
- `kit-gates/`: kit oficial que testa os gates (não editar).
- `blackbox/`: suíte caixa-preta da API (o contrato).
