# Regras próprias (G11 e G12)

Além das invariantes G1 a G10 do enunciado, `npm run gates` barra duas regras que saíram do que encontramos no Balcão. Elas aparecem no resumo e na lista final como `G11 <arquivo>` / `G12 <arquivo>` e podem ser rodadas sozinhas: `npm run gates -- --only G11,G12`.

| ID | Regra | Ferramenta |
|---|---|---|
| G11 | Sem endereço fixo fora de config: em `api/src/` e `web/src/`, fora de `api/src/config/` e `web/src/config/`, nenhum literal com `localhost`, `127.x.x.x`, `0.0.0.0`, `[::1]`, caminho absoluto em `/tmp`, URL com porta (`http://host:4000`) ou `host:porta` conhecida, nem porta 3000/4000/5173/5432 usada como porta (`listen(4000)`, `port: 5173`, `PORT \|\| 4000`). | `scripts/gates/g11-enderecos.mjs` (API do compilador TypeScript: comentário não conta; `setInterval(f, 3000)` não é porta) |
| G12 | Prisma só na camada de repositórios: nada em `api/src/` fora de `api/src/repositories/` importa `@prisma/client` (subpaths e `.prisma/client` inclusive, também `import type`, `require` e `import()`) nem a instância `api/src/repositories/prisma.ts`. | regras `G12-*` do `.dependency-cruiser.cjs` |

## Motivação

- **G11.** O Balcão achava que era a única cópia no mundo: CORS fixo em `http://localhost:5173`, fallback `http://localhost:4000` repetido em três arquivos do front, anexos em `/tmp/balcao/uploads`, porta 4000 no `main.ts`. Era isso que impedia duas worktrees de rodar juntas: as duas disputavam a porta, a pasta de anexos e o front de uma falava com a API da outra. Endereço entra só pela config (`api/src/config/`, `web/src/config/`), que o `npm run up` preenche por cópia (`api/.env` e `VITE_API_URL`). Um endereço fixo em qualquer outro lugar volta a amarrar as cópias.
- **G12.** O worker criava o próprio `new PrismaClient` lendo `process.env`, e services e rotas falavam com o banco por fora da camada. Com o ORM espalhado, cada processo (API, worker) ou cópia podia apontar para um banco diferente sem passar pela config, e nenhuma regra de camada valia. A G4 só protege `api/src/http/`; a G12 fecha o resto de `api/src/` (services, domain, jobs, integrations, a raiz). O único jeito de chegar ao banco é por um repositório, que usa o cliente de `api/src/repositories/prisma.ts`, criado com a `DATABASE_URL` da config.

## Exemplos de violação

Ficam em `violacoes/`, no formato do `kit-gates/`: cada pasta tem um `manifesto` (`regra=` com o ID e `cita=` com o arquivo que deve aparecer na lista final) e os arquivos em `arquivos/`, com o caminho do repositório e a extensão `.modelo` (para nenhuma ferramenta analisá-los enquanto estão guardados).

| Exemplo | Arquivo plantado | O erro |
|---|---|---|
| `G11-a-fetch-localhost-no-front` | `web/src/pages/RelatorioPage.tsx` | `fetch('http://localhost:4000/api/stats')` |
| `G11-b-tmp-no-servico` | `api/src/services/exportacao-service.ts` | `const dir = '/tmp/balcao/exportacoes'` |
| `G11-c-porta-fixa-no-job` | `api/src/jobs/painel-worker.ts` | `servidor.listen(3000)` |
| `G11-d-origem-em-template-na-rota` | `api/src/http/origem-dev.ts` | `` `http://127.0.0.1:${portaDoFront}` `` com `portaDoFront = 5173` |
| `G12-a-prisma-no-job` | `api/src/jobs/limpeza-worker.ts` | `import { PrismaClient } from '@prisma/client'` |
| `G12-b-tipo-prisma-no-servico` | `api/src/services/resumo-service.ts` | `import type { Ticket } from '@prisma/client'` |
| `G12-c-require-no-domain` | `api/src/domain/valor.ts` | `require('@prisma/client')` |
| `G12-d-cliente-do-repositorio-no-servico` | `api/src/services/contagem-service.ts` | `import { prisma } from '../repositories/prisma'` |

Como todo arquivo novo sem import também é "arquivo sem uso", cada rodada cita também a G10 (e a `G12-c`, a G2 pelo `require`): é o sinal de que os gates não pararam na primeira falha.

### Aplicar todos de uma vez

Com o `git status` limpo e as dependências instaladas (`npm run up` ou `npm ci` na raiz, em `api/` e em `web/`):

```bash
bash harness/regras-proprias/verificar.sh . "npm run gates"
bash harness/regras-proprias/verificar.sh . "npm run gates" G12   # só os de uma regra
```

O verificador é uma cópia do `kit-gates/verificar.sh`: roda os gates sem violação (linha de base), aplica cada exemplo, roda os gates, confere se a lista final tem uma linha com o ID e o arquivo e desfaz. Termina com `Resultado: todas as violacoes foram barradas.` quando tudo saiu `barrada`.

### Aplicar um exemplo à mão

Copie o `.modelo` sem a extensão para o caminho correspondente, rode os gates e apague:

```bash
cp harness/regras-proprias/violacoes/G12-a-prisma-no-job/arquivos/api/src/jobs/limpeza-worker.ts.modelo \
   api/src/jobs/limpeza-worker.ts
npm run gates        # falha; a lista final traz "G12 api/src/jobs/limpeza-worker.ts — importa ..."
rm api/src/jobs/limpeza-worker.ts
```
