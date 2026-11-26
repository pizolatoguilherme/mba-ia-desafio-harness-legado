# Snapshot do contrato HTTP

`snapshot.mjs` exercita a API do Balcão de fora, por HTTP. Cobre todas as rotas e os caminhos de erro: 401, 403, 404, 409, 413, 415, 422, 400 e os 500 que existem hoje. Também cobre o ciclo do chamado, a paginação, os filtros, os anexos, a sugestão de resposta, a triagem do worker e o CORS. O resultado é gravado num JSON determinístico que serve para provar que uma refatoração não mudou nenhum comportamento HTTP.

`baseline.json` é o snapshot da API **original**, antes da refatoração. Não edite esse arquivo à mão.

## Pré-requisitos

- Node 24 (`. ~/.nvm/nvm.sh`). O script não tem dependências.
- API, worker de triagem e seed no ar, com a IA em modo fake (`AI_MODE=fake`).
- `JWT_SECRET` no ambiente igual ao da API. Sem ele, o script usa `dev-secret`, o mesmo do `.env.example`. O segredo serve para forjar um token expirado e um de usuário inexistente.
- Não rode o script ao mesmo tempo que a suíte `blackbox/`, porque o delta de stats conta chamados do banco inteiro.

## Rodar

```bash
node harness/contrato/snapshot.mjs http://localhost:4000 /tmp/depois.json
```

Cada execução cria usuários e chamados novos, com um prefixo único por execução, e por isso não depende do estado do banco. Uma execução leva cerca de 20 s, porque espera o worker terminar a triagem. Ela também envia um anexo de 5 MB.

## Comparar

```bash
node harness/contrato/snapshot.mjs --compare harness/contrato/baseline.json /tmp/depois.json
```

Códigos de saída: 0 quando os snapshots são idênticos, 1 quando há diferença (cada caso divergente é listado com o caminho do campo, o valor antigo e o novo) e 2 em caso de erro de uso ou de leitura.

## O que o snapshot guarda

Para cada caso, o snapshot guarda o nome, o método, o path, o status, o content-type, alguns headers (CORS, `vary`, `content-disposition` e `x-powered-by`) e o corpo.

Na normalização, o script troca por placeholders estáveis apenas o que muda de uma execução para outra:

- ids: `<ticket:ciclo-1>`, `<user:agent>`, `<attachment:txt>`, `<uuid:N>` e `<uuid:zero>`;
- datas: `<date>`;
- JWT: `<jwt>`;
- prefixo da execução: `<run>`.

Todo o resto fica como a API respondeu: estrutura, ordem de chaves e de itens, mensagens e códigos de erro, status, categorias e prioridades.

O conteúdo das listagens globais (atendente, admin e cliente da seed) e os números de `/api/stats` dependem do banco. Por isso esses casos ficam em `bodySummary`, que guarda a forma da resposta e as invariantes, como a ordem por data, o filtro de status e a coerência dos totais. Também guardam deltas de um fluxo controlado.

Se a API mudar de propósito (o que não deveria acontecer numa refatoração), gere um novo baseline e revise o diff no Git.
