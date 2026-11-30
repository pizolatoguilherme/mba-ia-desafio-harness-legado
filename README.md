# Balcão

Central de chamados. Clientes abrem chamados, uma IA faz a triagem (categoria e prioridade) em segundo plano, atendentes assumem, respondem e resolvem, e o admin acompanha as estatísticas.

- `api/`: API em Express + Prisma + Postgres e o worker de triagem (processo separado).
- `web/`: front em React + Vite.
- `blackbox/`: testes caixa-preta da API (o contrato HTTP).

Este repositório tem um harness para agentes de código: um comando sobe tudo por cópia (cada clone ou worktree com portas, banco, anexos e worker próprios), um comando de gates barra as regras de arquitetura, um hook roda os gates antes de cada commit, e o [AGENTS.md](AGENTS.md) é a porta de entrada dos agentes.

## Como rodar

### Pré-requisitos

- Linux ou macOS (no Windows, use o WSL).
- Docker com `docker compose` v2 (o daemon rodando).
- Git, com identidade configurada para commitar (`git config user.name` e `git config user.email`).
- Node.js LTS 22 ou mais novo (com npm).

Não precisa instalar Postgres nem copiar `.env`: o Postgres roda em container e o `api/.env` é gerado.

### Comandos

Na raiz do repositório:

```bash
npm run up                     # sobe banco, API, worker e front desta cópia
npm run down                   # derruba o que a subida desta cópia iniciou (o banco fica)
npm run down -- --volumes      # derruba e apaga o banco desta cópia
npm run gates                  # roda todos os gates (G1 a G13)
npm run gates -- --only G1,G2  # só alguns gates
```

`npm run up` funciona a partir de um clone limpo, sem nenhum outro passo: instala as dependências com `npm ci`, gera o `api/.env`, sobe um Postgres só desta cópia, cria a base de testes, roda as migrations e a seed, inicia API, worker e front, espera tudo responder e ativa o hook de pre-commit. Pode ser rodado de novo sem derrubar: mantém o que está no ar, reinicia o que mudou e não duplica a seed.

### O que a subida informa

Exemplo real da saída (só o diretório home foi trocado por `/home/voce`):

```
Balcão: subindo a cópia desafio-09-1b628b
  pasta: /home/voce/projetos/mba/desafio-09

> portas: API 4000, front 5173, banco 5432
> api/.env gerado
> Postgres da cópia: projeto compose balcao-desafio-09-1b628b, porta 127.0.0.1:5432
> prisma migrate deploy
> seed
> processos: API iniciado (pid 724258), worker iniciado (pid 724259), front iniciado (pid 724260)

Balcão no ar (cópia desafio-09-1b628b)
  API:       http://localhost:4000   (saúde: http://localhost:4000/api/health)
  Front:     http://localhost:5173
  Banco:     Postgres 16 local desta cópia (docker compose -p balcao-desafio-09-1b628b)
             127.0.0.1:5432/balcao  usuário balcao, senha balcao
             testes de integração: 127.0.0.1:5432/balcao_test
  Anexos:    /home/voce/projetos/mba/desafio-09/.balcao/uploads
  Logs:      /home/voce/projetos/mba/desafio-09/.balcao/logs  (api.log, worker.log, web.log, setup.log)
  IA:        fake
  Caixa-preta: cd blackbox && npm ci && API_URL=http://localhost:4000 npm test
  Derrubar:  npm run down   (com o banco junto: npm run down -- --volumes)
```

Ou seja: os endereços da API e do front, o banco (porta, base e projeto compose), a pasta de anexos e a de logs **desta cópia**. Na primeira subida aparecem também as linhas de `npm ci` e `prisma generate`. Uma segunda cópia ao mesmo tempo recebe as próximas portas livres (ex.: API 4001, front 5174, banco 5433) e as próprias pastas.

### Duas cópias ao mesmo tempo

```bash
git worktree add ../copia-b
cd ../copia-b
npm run up
```

Cada cópia tem o seu id (nome da pasta + hash do caminho), as suas portas, o seu Postgres, a sua pasta de anexos e o seu worker; o front de cada uma fala com a API da mesma cópia. `npm run down` numa cópia não afeta a outra.

### Problemas comuns

- **`o Docker não está disponível`**: inicie o Docker (no WSL, o Docker Desktop com a integração do WSL ligada) e rode de novo.
- **Algo não respondeu**: a subida mostra o final do log que falhou; os logs completos ficam em `.balcao/logs/`. Corrija e rode `npm run up` de novo (não precisa derrubar).
- **Chamado parado em "Em triagem"**: veja `.balcao/logs/worker.log`; `npm run up` sobe de novo o worker que tiver morrido.
- **Começar do zero**: `npm run down -- --volumes` e `npm run up`.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

A IA roda em modo fake por padrão (`AI_MODE=fake`): classifica por palavras-chave e não precisa de chave. O modo `openai` (com `OPENAI_API_KEY` no `api/.env`) continua compilando, mas não é usado por nenhum teste.

## Gates

`npm run gates` roda todas as verificações em paralelo, sem parar na primeira falha, e termina com a lista de violações, uma por linha, com o ID da regra e o arquivo (e o nome da dependência, no caso de dependência sem uso):

```
G4 api/src/http/routes/stats.ts — importa api/src/repositories/stats-repository.ts
G10 web/package.json axios — dependencies sem uso
```

Sai com código diferente de zero se qualquer regra falhar. Detalhe de cada regra, das guardas de cobertura e de como os imports só de tipo são contados: [docs/harness.md](docs/harness.md).

### Regras

| ID | Regra | Ferramenta | Config |
|---|---|---|---|
| G1 | Zero erro de tipo em `api/` e `web/` | `tsc --noEmit` | `api/tsconfig.json`, `web/tsconfig.json` |
| G2 | Lint sem erro nem warning em `api/` e `web/` (variável, import e parâmetro sem uso, `any` explícito; supressões não valem) | ESLint 9 + typescript-eslint | `eslint.config.mjs` |
| G3 | Testes unitários da API (`api/src/**/*.test.ts`) rodam e passam | Vitest | `api/vitest.config.mts` |
| G4 | `api/src/http/` não importa `@prisma/client` nem `api/src/repositories/` | dependency-cruiser | `.dependency-cruiser.cjs` |
| G5 | `process.env` só em `api/src/config/`; `import.meta.env` só em `web/src/config/` | script com o compilador TypeScript | `scripts/gates/g5-env.mjs` |
| G6 | `api/src/services/` não importa `express`, `multer` nem `api/src/http/` (inclusive só de tipo) | dependency-cruiser | `.dependency-cruiser.cjs` |
| G7 | `openai` só em `api/src/integrations/` | dependency-cruiser | `.dependency-cruiser.cjs` |
| G8 | `web/` não importa nada de `api/` (inclusive só de tipo) | dependency-cruiser | `.dependency-cruiser.cjs` |
| G9 | Nenhum import circular em `api/src/` nem em `web/src/` | dependency-cruiser | `.dependency-cruiser.cjs` |
| G10 | Nenhum arquivo, export (inclusive de tipo) ou dependência sem uso em `api/` e `web/` | knip + script para export de tipo | `knip.json`, `scripts/gates/g10-tipos.mjs` |
| G11 *(própria)* | Sem endereço fixo (`localhost`, `127.x`, `/tmp`, URL com porta, porta 3000/4000/5173/5432) fora de `api/src/config/` e `web/src/config/` | script com o compilador TypeScript | `scripts/gates/g11-enderecos.mjs` |
| G12 *(própria)* | `@prisma/client` e a instância `api/src/repositories/prisma.ts` só dentro de `api/src/repositories/` | dependency-cruiser | `.dependency-cruiser.cjs` |
| G13 *(própria)* | A documentação para agentes não mente: `AGENTS.md` com até 60 linhas, todo caminho e `npm run` citados existem, `CLAUDE.md` aponta para o `AGENTS.md` | script | `scripts/gates/g13-docs.mjs` |

A motivação de cada regra própria está em [harness/regras-proprias/README.md](harness/regras-proprias/README.md).

**Hook.** `.githooks/pre-commit` roda G1, G2, G4 a G9 e G11 a G13 antes de cada commit e bloqueia o commit se algum falhar. Ele é ativado pelo `npm run up` (`git config core.hooksPath .githooks`), sem passo extra. G3 e G10 ficam só no `npm run gates`, para não travar trabalho em andamento.

### Testar os gates (kit e variações)

Com o `git status` limpo e as dependências instaladas (depois de um `npm run up`):

```bash
bash kit-gates/verificar.sh . "npm run gates"                 # kit oficial: 19 violações de G1 a G10
bash harness/variacoes/verificar.sh . "npm run gates"         # 57 variações nossas de G1 a G10
bash kit-gates/verificar.sh . "npm run gates" G4              # só as de uma regra
```

Cada um planta uma violação por vez, roda os gates, confere a linha com o ID e o arquivo e desfaz. Termina com `Resultado: todas as violacoes foram barradas.`. As opções e os resultados possíveis estão em [kit-gates/README.md](kit-gates/README.md).

### Exemplos de violação das regras próprias

Todos de uma vez (G11, G12 e G13), com o `git status` limpo:

```bash
bash harness/regras-proprias/verificar.sh . "npm run gates"
bash harness/regras-proprias/verificar.sh . "npm run gates" G13   # só os de uma regra
```

À mão, um de cada regra:

```bash
# G11 e G12: arquivos no formato do kit (.modelo). Copiar, rodar os gates (falham), apagar.
cp harness/regras-proprias/violacoes/G11-b-tmp-no-servico/arquivos/api/src/services/exportacao-service.ts.modelo api/src/services/exportacao-service.ts
npm run gates     # lista final: G11 api/src/services/exportacao-service.ts — caminho absoluto em /tmp ...
rm api/src/services/exportacao-service.ts

cp harness/regras-proprias/violacoes/G12-a-prisma-no-job/arquivos/api/src/jobs/limpeza-worker.ts.modelo api/src/jobs/limpeza-worker.ts
npm run gates     # lista final: G12 api/src/jobs/limpeza-worker.ts — importa ...
rm api/src/jobs/limpeza-worker.ts

# G13: patches na documentação. Aplicar, rodar os gates (falham), reverter.
git apply harness/regras-proprias/patches/G13-a-comando-e-caminho-inexistentes.patch && npm run gates; git apply -R harness/regras-proprias/patches/G13-a-comando-e-caminho-inexistentes.patch
```

A lista dos exemplos e o que cada um planta estão em [harness/regras-proprias/README.md](harness/regras-proprias/README.md).

## Decisões

### Como as cópias foram isoladas

- **Identidade por pasta.** Cada cópia (clone ou worktree) é identificada pelo caminho absoluto da raiz: `<pasta>-<hash>`. Nada depende de nome fixo.
- **Postgres por cópia.** `docker compose -p balcao-<id>`: container e volume próprios, publicado só em `127.0.0.1` numa porta livre (`BALCAO_DB_PORT` no `docker-compose.yml`). A base `balcao_test` dos testes de integração fica no mesmo Postgres da cópia.
- **Portas livres reaproveitadas.** API a partir de 4000, front a partir de 5173, banco a partir de 5432 (a 3000 é pulada). A cópia guarda as portas em `.balcao/state.json` e as reaproveita na próxima subida enquanto estiverem livres ou forem dela.
- **Anexos, logs e estado em `.balcao/`** de cada cópia (ignorado pelo Git), em vez de `/tmp/balcao/uploads` compartilhado.
- **`.env` gerado.** O `api/.env` é escrito a cada subida com o banco, a porta, a pasta de anexos e o CORS da cópia; os outros valores (`JWT_SECRET`, `AI_MODE`...) são preservados.
- **CORS e `VITE_API_URL` por cópia.** A origem liberada no CORS vem de `CORS_ORIGIN` (antes fixa em `http://localhost:5173`), e o front recebe `VITE_API_URL` com a API da própria cópia: o front de uma cópia nunca fala com a API da outra.
- **Seed idempotente.** Upsert das contas e criação dos chamados de exemplo só se faltarem: a subida pode rodar quantas vezes for preciso.
- **Processos donos.** O down só mata o que o `state.json` da cópia registrou e cuja linha de comando cita a pasta dela; nada de `kill -9` em porta.

### Como as violações que já existiam foram corrigidas

Os gates foram escritos primeiro; a saída deles na `main` (59 violações de G2, G4 a G10, guardada em `harness/gates-linha-de-base.txt`) foi a lista de trabalho. Nada foi suprimido nem excluído da verificação:

- **Composição fora de `http/`** (G4): `api/src/composition.ts` instancia repositories e services; `createApp(services)` e cada rota recebem services. Health, stats, `/me` e a sugestão de resposta ganharam service e repositório próprios.
- **`AppError` em `domain/`** (G6): o erro de aplicação saiu de `http/errors.ts` para `api/src/domain/errors.ts`, com o mesmo status, código e mensagem; o `errorHandler` o traduz.
- **Config centralizada** (G5, G11): todo `process.env` em `api/src/config/env.ts`, com `DATABASE_URL` lida só ao criar o `PrismaClient` (lazy), para os testes unitários rodarem sem banco; no front, `web/src/config/env.ts`.
- **Services sem Express** (G6): o `AttachmentService` recebe o usuário e um objeto de arquivo simples, não o `Request`; os testes de services não importam mais `http/`.
- **OpenAI em `integrations/`** (G7): a chamada que estava na rota de sugestão foi para `api/src/integrations/ai-client.ts`.
- **Ciclo quebrado** (G9): `formatTicketRef` saiu de `ticket-service.ts` para `services/ticket-ref.ts`.
- **Código morto removido** (G10): `utils/legacy-sla.ts`, `lodash` na API, `axios` no front, exports sem uso; `any` trocados por tipos (G2), `req.user` tipado por `currentUser(req)`.
- **Front com `config/` e `domain/` próprios** (G5, G8): os tipos do chamado foram repetidos em `web/src/domain/ticket.ts` em vez de importados de `api/`.

O comportamento HTTP foi conferido pela suíte caixa-preta do repositório base (51 testes) e pelo snapshot de 277 casos em `harness/contrato/` (todas as rotas e erros, comparados com a API original): idêntico.

### O que mudou na documentação para agentes

- O `CLAUDE.md` antigo mentia: mandava rodar um script `migrate` que não existe, citava pastas que não existem (`controllers/`, `middlewares/`, `tests/`, `store/`), mandava usar `any`, axios e `kill -9` na porta, e proibia teste dentro de `src/`. Agora ele só aponta para o `AGENTS.md`.
- O [AGENTS.md](AGENTS.md) é um índice de até 60 linhas (subir, derrubar, gates, contas, regras de camada, o que fazer quando um gate falha, lições dos incidentes) que aponta para o detalhe em [docs/harness.md](docs/harness.md), [docs/arquitetura.md](docs/arquitetura.md) e `harness/`.
- A regra própria **G13** faz a documentação reprovar os gates quando mente: `AGENTS.md` acima de 60 linhas, caminho citado que não existe, `npm run` de script inexistente (no `AGENTS.md` ou neste README) ou `CLAUDE.md` sem apontar para o `AGENTS.md`. Ela também roda no hook.

## Testes

Cada comando abaixo parte da raiz do repositório, com a cópia no ar (`npm run up`).

**Unitários** da API, ao lado do código (`api/src/**/*.test.ts`), sem banco. São os que o gate G3 roda:

```bash
cd api && npm test
```

**Integração** da API (`api/test/integration/`), na base `balcao_test` da cópia, que o up cria e migra (o Vitest lê `DATABASE_URL_TEST` do `api/.env`):

```bash
cd api && npm run test:integration
```

**Caixa-preta** (`blackbox/`), com API e worker no ar. Use o endereço da API que a subida imprimiu (a linha `Caixa-preta:` da saída já traz o comando pronto):

```bash
cd blackbox && npm ci && API_URL=http://localhost:4000 npm test
```

O snapshot do contrato HTTP (`harness/contrato/snapshot.mjs`) compara as respostas da API com as da API original; veja [harness/contrato/README.md](harness/contrato/README.md).

## Registro de incidentes

Os erros reais dos agentes durante a instalação do harness e a mudança no harness que impede cada um de se repetir: [docs/incidentes.md](docs/incidentes.md).
