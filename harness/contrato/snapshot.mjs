#!/usr/bin/env node
// Snapshot do contrato HTTP da API do Balcão.
//
//   node harness/contrato/snapshot.mjs <API_URL> <saida.json>
//   node harness/contrato/snapshot.mjs --compare <a.json> <b.json>
//
// Node 24 puro (fetch/FormData/Blob globais), sem dependências.
// Exercita todas as rotas e caminhos de erro e grava um snapshot
// determinístico: ids, datas, tokens e dados gerados viram placeholders
// estáveis; estrutura, ordem de chaves e valores fixos são preservados.

import fs from 'node:fs'
import crypto from 'node:crypto'

const SNAPSHOT_VERSION = 1

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  console.error('uso: node harness/contrato/snapshot.mjs <API_URL> <saida.json>')
  console.error('     node harness/contrato/snapshot.mjs --compare <a.json> <b.json>')
  process.exit(2)
}

// ---------------------------------------------------------------------------
// Normalização
// ---------------------------------------------------------------------------

// Token único da execução: entra em e-mails, nomes, títulos e conteúdos
// gerados e vira "<run>" no snapshot. Só minúsculas/dígitos, porque a API
// normaliza e-mail para minúsculas.
const RUN = `snap${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const CUID_RE = /\bc[a-z0-9]{24}\b/g
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g
const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g
const ZERO_UUID = '00000000-0000-0000-0000-000000000000'

const labels = new Map() // id -> rótulo estável ("ticket:lifecycle-1")
const labelNames = new Set()
const anonymous = new Map() // id sem rótulo -> "<uuid:N>" (ordem de aparição)

function label(id, name) {
  if (typeof id !== 'string' || !id) throw new Error(`id inválido para o rótulo ${name}: ${id}`)
  id = id.toLowerCase()
  if (labels.has(id)) {
    if (labels.get(id) !== `<${name}>`) throw new Error(`id ${id} já rotulado como ${labels.get(id)}`)
    return
  }
  if (labelNames.has(name)) throw new Error(`rótulo repetido: ${name}`)
  labelNames.add(name)
  labels.set(id, `<${name}>`)
  if (name.startsWith('ticket:')) unsettled.add(id)
}

// Chamados criados cuja triagem ainda não foi observada como concluída.
// Antes de gravar leituras que incluem esses chamados, settle() espera o
// worker terminar — senão category/priority/triageStatus variam de uma
// execução para outra conforme o tempo do worker.
const unsettled = new Set()
let settleToken = null

async function settle(timeoutMs = 60000) {
  const start = Date.now()
  while (unsettled.size) {
    for (const id of [...unsettled]) {
      const res = await call(null, 'GET', `/api/tickets/${id}`, { token: settleToken, expect: 200 })
      if (res.body.triageStatus !== 'pending') unsettled.delete(id)
    }
    if (!unsettled.size) break
    if (Date.now() - start > timeoutMs) throw new Error(`${unsettled.size} chamados continuam em triagem (o worker está no ar?)`)
    await sleep(300)
  }
}

function idPlaceholder(id) {
  const key = id.toLowerCase()
  if (key === ZERO_UUID) return '<uuid:zero>'
  if (labels.has(key)) return labels.get(key)
  if (!anonymous.has(key)) anonymous.set(key, `<uuid:${anonymous.size + 1}>`)
  return anonymous.get(key)
}

function normalizeString(s) {
  return s
    .split(RUN)
    .join('<run>')
    .replace(JWT_RE, '<jwt>')
    .replace(ISO_RE, '<date>')
    .replace(UUID_RE, (m) => idPlaceholder(m))
    .replace(CUID_RE, (m) => idPlaceholder(m))
}

function normalize(value) {
  if (typeof value === 'string') return normalizeString(value)
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[normalizeString(k)] = normalize(v)
    return out
  }
  return value
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

let API = ''
const raw = [] // casos gravados (normalizados no fim, quando todos os rótulos existem)
const caseNames = new Set()

const RECORDED_HEADERS = [
  'content-type',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-allow-credentials',
  'vary',
  'content-disposition',
  'x-powered-by',
]

/**
 * Faz uma requisição. Com `name`, grava o caso no snapshot.
 * opts: token, json, rawBody, contentType, form, headers, summarize(body)->obj,
 *       expect (status esperado — só para passos de preparação), binary.
 */
async function call(name, method, path, opts = {}) {
  const headers = { ...(opts.headers || {}) }
  if (opts.token !== undefined) headers.Authorization = `Bearer ${opts.token}`
  if (opts.authorization !== undefined) headers.Authorization = opts.authorization
  let body
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.json)
  } else if (opts.rawBody !== undefined) {
    if (opts.contentType) headers['Content-Type'] = opts.contentType
    body = opts.rawBody
  } else if (opts.form) {
    body = opts.form
  }

  const res = await fetch(`${API}${path}`, { method, headers, body, redirect: 'manual' })
  const buf = Buffer.from(await res.arrayBuffer())
  const contentType = res.headers.get('content-type')
  let parsed = null
  let isJson = false
  if (buf.length && contentType && contentType.includes('application/json')) {
    try {
      parsed = JSON.parse(buf.toString('utf8'))
      isJson = true
    } catch {
      parsed = null
    }
  }

  const result = { status: res.status, headers: res.headers, body: parsed, buf, contentType }

  if (opts.expect !== undefined && res.status !== opts.expect) {
    throw new Error(
      `${method} ${path} (${name || 'preparação'}): esperava ${opts.expect}, veio ${res.status} ${buf.toString('utf8').slice(0, 300)}`,
    )
  }

  if (name) {
    if (caseNames.has(name)) throw new Error(`caso repetido: ${name}`)
    caseNames.add(name)
    const recordedHeaders = {}
    for (const h of RECORDED_HEADERS) {
      const v = res.headers.get(h)
      if (v !== null) recordedHeaders[h] = v
    }
    if (opts.binary) recordedHeaders['content-length'] = res.headers.get('content-length')
    const entry = { name, method, path, status: res.status, contentType, headers: recordedHeaders }
    if (opts.summarize && isJson) {
      entry.bodySummary = opts.summarize(parsed)
    } else if (isJson) {
      entry.body = parsed
    } else if (buf.length === 0) {
      entry.body = null
    } else if (opts.binary === 'hex') {
      entry.bodyHex = buf.toString('hex')
      entry.bodyBytes = buf.length
    } else {
      entry.bodyText = buf.toString('utf8')
      entry.bodyBytes = buf.length
    }
    raw.push(entry)
  }
  return result
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Pausa curta entre criações para que createdAt (precisão de ms) nunca empate
// e a ordenação da API seja determinística.
const tick = () => sleep(8)

// ---------------------------------------------------------------------------
// Utilitários de cenário
// ---------------------------------------------------------------------------

const SEED = {
  admin: { email: 'admin@balcao.dev', password: 'Admin@123' },
  agent: { email: 'agente@balcao.dev', password: 'Agente@123' },
  customer: { email: 'cliente@balcao.dev', password: 'Cliente@123' },
}

async function login(email, password) {
  const res = await call(null, 'POST', '/api/auth/login', { json: { email, password }, expect: 200 })
  return res.body
}

async function newCustomer(key, name) {
  const email = `${RUN}-${key}@teste.dev`
  const password = 'senha-forte-123'
  const reg = await call(null, 'POST', '/api/auth/register', {
    json: { name: name || `Cliente ${key} ${RUN}`, email, password },
    expect: 201,
  })
  label(reg.body.id, `user:${key}`)
  const session = await login(email, password)
  return { ...session, email, password }
}

let ticketSeq = 0
async function createTicket(token, key, title, description = 'Descrição gerada pelo snapshot de contrato') {
  await tick()
  const res = await call(null, 'POST', '/api/tickets', {
    token,
    json: { title: title || `Chamado ${key} ${RUN}`, description },
    expect: 201,
  })
  label(res.body.id, `ticket:${key}`)
  ticketSeq++
  return res.body
}

async function waitForTriage(token, id, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const res = await call(null, 'GET', `/api/tickets/${id}`, { token, expect: 200 })
    if (res.body.triageStatus !== 'pending') return res.body
    await sleep(300)
  }
  throw new Error(`chamado ${id} continua em triagem depois de ${timeoutMs}ms (o worker está no ar?)`)
}

function b64url(input) {
  return Buffer.from(input).toString('base64url')
}

function forgeJwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify(payload))
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${sig}`
}

function fileForm(bytes, type, filename, field = 'file') {
  const form = new FormData()
  form.append(field, new Blob([bytes], { type }), filename)
  return form
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)

// Resumo de listagens globais (atendente/admin/cliente da seed): o conteúdo
// depende do estado do banco, então grava só a forma e as invariantes.
function summarizeGlobalList(expectedStatus) {
  return (body) => {
    const items = Array.isArray(body.items) ? body.items : []
    const keyOrders = [...new Set(items.map((t) => Object.keys(t).join(',')))]
    const dates = items.map((t) => t.createdAt)
    return {
      keys: Object.keys(body),
      page: body.page,
      pageSize: body.pageSize,
      totalType: typeof body.total,
      totalAtLeastItems: typeof body.total === 'number' && body.total >= items.length,
      itemsIsArray: Array.isArray(body.items),
      itemsAtMostPageSize: items.length <= body.pageSize,
      itemKeyOrders: keyOrders,
      sortedByCreatedAtDesc: dates.every((d, i) => i === 0 || dates[i - 1] >= d),
      ...(expectedStatus ? { allItemsHaveStatus: items.every((t) => t.status === expectedStatus) ? expectedStatus : 'NAO' } : {}),
    }
  }
}

function summarizeStats(body) {
  const shape = {}
  for (const [group, counts] of Object.entries(body)) {
    shape[group] = {}
    for (const [k, v] of Object.entries(counts)) shape[group][k] = Number.isInteger(v) && v >= 0 ? '<int>' : v
  }
  return {
    shape,
    totalsMatch:
      sum(body.byStatus) === sum(body.byCategory) && sum(body.byStatus) === sum(body.byPriority),
  }
}

function statsDelta(before, after) {
  const d = {}
  for (const group of Object.keys(after)) {
    d[group] = {}
    for (const k of Object.keys(after[group])) d[group][k] = after[group][k] - (before[group]?.[k] ?? 0)
  }
  return d
}

// ---------------------------------------------------------------------------
// Cenários
// ---------------------------------------------------------------------------

async function run(apiUrl, outFile) {
  API = apiUrl
  const health = await fetch(`${API}/api/health`).catch((err) => {
    throw new Error(`API não responde em ${API}: ${err.message}`)
  })
  if (health.status !== 200) throw new Error(`health respondeu ${health.status}`)

  const jwtSecret = process.env.JWT_SECRET || 'dev-secret'

  // ---------------- contas ----------------
  const admin = await login(SEED.admin.email, SEED.admin.password)
  const agent = await login(SEED.agent.email, SEED.agent.password)
  const seedCustomer = await login(SEED.customer.email, SEED.customer.password)
  label(admin.user.id, 'user:admin')
  label(agent.user.id, 'user:agent')
  label(seedCustomer.user.id, 'user:seed-customer')
  settleToken = admin.token

  // ---------------- stats: delta controlado (primeiro, antes de criar o resto) ----------------
  {
    const c = await newCustomer('stats', `Cliente stats ${RUN}`)
    const before = (await call(null, 'GET', '/api/stats', { token: admin.token, expect: 200 })).body
    const billing = await createTicket(c.token, 'stats-billing', `Boleto vencido ${RUN}`, 'Meu boleto venceu ontem, como pago?')
    const failing = await createTicket(c.token, 'stats-falha', `Erro [falha-ia] ${RUN}`, 'Descrição qualquer do chamado')
    await waitForTriage(c.token, billing.id)
    await waitForTriage(c.token, failing.id)
    await call(null, 'POST', `/api/tickets/${billing.id}/assign`, { token: agent.token, expect: 200 })
    await call(null, 'POST', `/api/tickets/${billing.id}/resolve`, { token: agent.token, expect: 200 })
    let after
    await call('stats.admin.after-controlled-flow', 'GET', '/api/stats', {
      token: admin.token,
      summarize: (b) => {
        after = b
        const d = statsDelta(before, b)
        return {
          ...summarizeStats(b),
          // status não depende do worker; categoria/prioridade só pela soma
          deltaByStatus: d.byStatus,
          deltaTotalByCategory: sum(d.byCategory),
          deltaTotalByPriority: sum(d.byPriority),
          billingIncreased: d.byCategory.billing >= 1,
          untriagedAtLeastOne: b.byCategory.untriaged >= 1 && b.byPriority.untriaged >= 1,
        }
      },
    })
    void after
  }

  // ---------------- health / 404 / CORS ----------------
  await call('health.get', 'GET', '/api/health')
  await call('health.post-sem-rota', 'POST', '/api/health', { json: {} })
  await call('health.trailing-slash', 'GET', '/api/health/')
  await call('notfound.raiz', 'GET', '/')
  await call('notfound.api-inexistente', 'GET', '/api/nao-existe')
  await call('notfound.api-inexistente-post', 'POST', '/api/nao-existe', { json: { a: 1 } })
  await call('notfound.auth-subrota', 'GET', '/api/auth/nada')
  await call('notfound.auth-register-get', 'GET', '/api/auth/register')
  await call('notfound.stats-subrota-sem-token', 'GET', '/api/stats/extra')
  await call('notfound.attachments-sem-download-sem-token', 'GET', `/api/attachments/${ZERO_UUID}`)
  await call('notfound.tickets-subrota-sem-token', 'GET', '/api/tickets/x/y/z')
  await call('notfound.tickets-subrota-com-token', 'GET', '/api/tickets/x/y/z', { token: agent.token })
  await call('notfound.tickets-delete-com-token', 'DELETE', `/api/tickets/${ZERO_UUID}`, { token: admin.token })
  await call('notfound.tickets-get-assign-com-token', 'GET', `/api/tickets/${ZERO_UUID}/assign`, { token: admin.token })

  await call('cors.get-origin-front', 'GET', '/api/health', { headers: { Origin: 'http://localhost:5173' } })
  await call('cors.get-origin-outra', 'GET', '/api/health', { headers: { Origin: 'http://evil.example' } })
  await call('cors.preflight-tickets', 'OPTIONS', '/api/tickets', {
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  })
  await call('cors.erro-401-com-origin', 'GET', '/api/tickets', { headers: { Origin: 'http://localhost:5173' } })
  await call('cors.erro-404-com-origin', 'GET', '/api/nao-existe', { headers: { Origin: 'http://localhost:5173' } })

  // ---------------- cadastro ----------------
  {
    const email = `${RUN}-reg@teste.dev`
    const r = await call('auth.register.ok', 'POST', '/api/auth/register', {
      json: { name: `Novo Cliente ${RUN}`, email, password: '12345678' },
    })
    label(r.body.id, 'user:reg')
    await call('auth.register.email-repetido', 'POST', '/api/auth/register', {
      json: { name: 'Outro', email, password: '12345678' },
    })
    await call('auth.register.email-repetido-maiusculas-espacos', 'POST', '/api/auth/register', {
      json: { name: 'Outro', email: `  ${email.toUpperCase()}  `, password: '12345678' },
    })
    // senha errada também é testada antes de checar duplicidade? (validação vem antes)
    await call('auth.register.email-repetido-senha-curta', 'POST', '/api/auth/register', {
      json: { name: 'Outro', email, password: '123' },
    })

    const r2 = await call('auth.register.normaliza-nome-email-ignora-role', 'POST', '/api/auth/register', {
      json: { name: `   Nome Com Espacos ${RUN}   `, email: `  ${RUN}-UPPER@Teste.DEV `, password: 'abcdefgh', role: 'admin', extra: 1 },
    })
    label(r2.body.id, 'user:upper')
    await call('auth.login.email-maiusculo-espacos', 'POST', '/api/auth/login', {
      json: { email: `  ${RUN}-upper@TESTE.dev  `, password: 'abcdefgh' },
    })
    await call('auth.login.senha-com-espacos-nao-trima', 'POST', '/api/auth/login', {
      json: { email: `${RUN}-upper@teste.dev`, password: ' abcdefgh ' },
    })
  }
  const regCases = [
    ['vazio', {}],
    ['sem-nome', { email: `${RUN}-x1@teste.dev`, password: '12345678' }],
    ['nome-vazio', { name: '', email: `${RUN}-x2@teste.dev`, password: '12345678' }],
    ['nome-so-espacos', { name: '   ', email: `${RUN}-x3@teste.dev`, password: '12345678' }],
    ['nome-numero', { name: 123, email: `${RUN}-x4@teste.dev`, password: '12345678' }],
    ['nome-null', { name: null, email: `${RUN}-x5@teste.dev`, password: '12345678' }],
    ['sem-email', { name: 'A', password: '12345678' }],
    ['email-invalido', { name: 'A', email: 'nao-e-email', password: '12345678' }],
    ['email-numero', { name: 'A', email: 42, password: '12345678' }],
    ['sem-senha', { name: 'A', email: `${RUN}-x6@teste.dev` }],
    ['senha-curta', { name: 'A', email: `${RUN}-x7@teste.dev`, password: '1234567' }],
    ['senha-numero', { name: 'A', email: `${RUN}-x8@teste.dev`, password: 12345678 }],
    ['nome-e-email-invalidos', { name: '', email: 'x', password: '1' }],
  ]
  for (const [k, json] of regCases) await call(`auth.register.invalido.${k}`, 'POST', '/api/auth/register', { json })
  await call('auth.register.corpo-array', 'POST', '/api/auth/register', { json: [] })
  await call('auth.register.corpo-string-json', 'POST', '/api/auth/register', { json: 'texto' })
  await call('auth.register.corpo-null-json', 'POST', '/api/auth/register', { rawBody: 'null', contentType: 'application/json' })
  await call('auth.register.json-malformado', 'POST', '/api/auth/register', { rawBody: '{"name":', contentType: 'application/json' })
  await call('auth.register.content-type-texto', 'POST', '/api/auth/register', {
    rawBody: JSON.stringify({ name: 'A', email: `${RUN}-x9@teste.dev`, password: '12345678' }),
    contentType: 'text/plain',
  })
  await call('auth.register.sem-corpo', 'POST', '/api/auth/register')
  {
    const r = await call('auth.register.senha-8-exatos', 'POST', '/api/auth/register', {
      json: { name: 'Oito', email: `${RUN}-oito@teste.dev`, password: '8chars!!' },
    })
    label(r.body.id, 'user:oito')
  }

  // ---------------- login ----------------
  for (const who of ['admin', 'agent', 'customer']) {
    await call(`auth.login.seed-${who}`, 'POST', '/api/auth/login', { json: SEED[who] })
  }
  await call('auth.login.senha-errada', 'POST', '/api/auth/login', { json: { email: SEED.customer.email, password: 'errada-123' } })
  await call('auth.login.email-inexistente', 'POST', '/api/auth/login', { json: { email: `${RUN}-nada@teste.dev`, password: '12345678' } })
  await call('auth.login.email-invalido-formato', 'POST', '/api/auth/login', { json: { email: 'nao-e-email', password: '12345678' } })
  await call('auth.login.senha-vazia', 'POST', '/api/auth/login', { json: { email: SEED.customer.email, password: '' } })
  await call('auth.login.vazio', 'POST', '/api/auth/login', { json: {} })
  await call('auth.login.sem-senha', 'POST', '/api/auth/login', { json: { email: SEED.customer.email } })
  await call('auth.login.sem-email', 'POST', '/api/auth/login', { json: { password: 'x' } })
  await call('auth.login.email-numero', 'POST', '/api/auth/login', { json: { email: 1, password: 'x' } })
  await call('auth.login.senha-numero', 'POST', '/api/auth/login', { json: { email: SEED.customer.email, password: 123 } })
  await call('auth.login.json-malformado', 'POST', '/api/auth/login', { rawBody: '{', contentType: 'application/json' })
  await call('auth.login.sem-corpo', 'POST', '/api/auth/login')

  // ---------------- /me e autenticação ----------------
  await call('auth.me.agent', 'GET', '/api/auth/me', { token: agent.token })
  await call('auth.me.admin', 'GET', '/api/auth/me', { token: admin.token })
  await call('auth.me.seed-customer', 'GET', '/api/auth/me', { token: seedCustomer.token })
  await call('auth.me.sem-token', 'GET', '/api/auth/me')
  await call('auth.me.token-invalido', 'GET', '/api/auth/me', { token: 'nao-e-um-jwt' })
  await call('auth.me.bearer-vazio', 'GET', '/api/auth/me', { authorization: 'Bearer ' })
  await call('auth.me.bearer-minusculo', 'GET', '/api/auth/me', { authorization: `bearer ${agent.token}` })
  await call('auth.me.esquema-basic', 'GET', '/api/auth/me', { authorization: 'Basic YTpi' })
  await call('auth.me.token-sem-bearer', 'GET', '/api/auth/me', { authorization: agent.token })
  await call('auth.me.assinatura-adulterada', 'GET', '/api/auth/me', { token: agent.token.slice(0, -3) + 'abc' })
  await call('auth.me.token-segredo-errado', 'GET', '/api/auth/me', {
    token: forgeJwt({ sub: agent.user.id, role: 'agent', iat: 1700000000 }, 'segredo-errado'),
  })
  const now = Math.floor(Date.now() / 1000)
  await call('auth.me.token-expirado', 'GET', '/api/auth/me', {
    token: forgeJwt({ sub: agent.user.id, role: 'agent', iat: now - 7200, exp: now - 3600 }, jwtSecret),
  })
  const ghostAdmin = forgeJwt({ sub: ZERO_UUID, role: 'admin', iat: now }, jwtSecret)
  await call('auth.me.token-valido-usuario-inexistente', 'GET', '/api/auth/me', { token: ghostAdmin })

  // ---------------- stats ----------------
  await call('stats.sem-token', 'GET', '/api/stats')
  await call('stats.token-invalido', 'GET', '/api/stats', { token: 'xpto' })
  await call('stats.agent-403', 'GET', '/api/stats', { token: agent.token })
  await call('stats.customer-403', 'GET', '/api/stats', { token: seedCustomer.token })
  await call('stats.admin', 'GET', '/api/stats', { token: admin.token, summarize: summarizeStats })
  // o papel vem do token, não do banco: token admin de usuário inexistente acessa stats
  await call('stats.token-admin-usuario-inexistente', 'GET', '/api/stats', { token: ghostAdmin, summarize: summarizeStats })
  await call('stats.token-papel-desconhecido', 'GET', '/api/stats', {
    token: forgeJwt({ sub: agent.user.id, role: 'superuser', iat: now }, jwtSecret),
  })

  // ---------------- criação de chamado ----------------
  const ca = await newCustomer('a')
  const cb = await newCustomer('b')
  const intruder = await newCustomer('intruso')

  await call('tickets.create.sem-token', 'POST', '/api/tickets', { json: { title: 'Título válido', description: 'Descrição válida longa' } })
  await call('tickets.create.token-invalido', 'POST', '/api/tickets', { token: 'abc', json: {} })
  await tick()
  {
    const r = await call('tickets.create.ok', 'POST', '/api/tickets', {
      token: ca.token,
      json: { title: `Primeiro ${RUN}`, description: 'Descrição com mais de dez caracteres' },
    })
    label(r.body.id, 'ticket:a1')
  }
  await tick()
  {
    const r = await call('tickets.create.trim-e-campos-extras', 'POST', '/api/tickets', {
      token: ca.token,
      json: {
        title: `   Segundo ${RUN}   `,
        description: '   Descrição com espaços nas pontas   ',
        status: 'resolved',
        category: 'billing',
        priority: 'urgent',
        customerId: ZERO_UUID,
        assigneeId: agent.user.id,
      },
    })
    label(r.body.id, 'ticket:a2')
  }
  await tick()
  {
    const r = await call('tickets.create.limites-3-e-10', 'POST', '/api/tickets', {
      token: cb.token,
      json: { title: 'abc', description: '0123456789' },
    })
    label(r.body.id, 'ticket:b1')
  }
  await tick()
  {
    const r = await call('tickets.create.limites-120-e-5000', 'POST', '/api/tickets', {
      token: cb.token,
      json: { title: `${RUN}`.padEnd(120, 't'), description: 'd'.repeat(5000) },
    })
    label(r.body.id, 'ticket:b2')
  }
  await call('tickets.create.agent-403', 'POST', '/api/tickets', {
    token: agent.token,
    json: { title: 'Título válido', description: 'Descrição com mais de dez caracteres' },
  })
  await call('tickets.create.admin-403', 'POST', '/api/tickets', {
    token: admin.token,
    json: { title: 'Título válido', description: 'Descrição com mais de dez caracteres' },
  })
  await call('tickets.create.agent-corpo-invalido-403-antes-de-422', 'POST', '/api/tickets', { token: agent.token, json: {} })
  const desc = 'Descrição com mais de dez caracteres'
  const createInvalid = [
    ['titulo-curto', { title: 'ab', description: desc }],
    ['titulo-curto-apos-trim', { title: '  ab  ', description: desc }],
    ['titulo-121', { title: 'x'.repeat(121), description: desc }],
    ['descricao-curta', { title: 'Título válido', description: 'curta' }],
    ['descricao-curta-apos-trim', { title: 'Título válido', description: '   123456789   ' }],
    ['descricao-5001', { title: 'Título válido', description: 'x'.repeat(5001) }],
    ['vazio', {}],
    ['sem-titulo', { description: desc }],
    ['sem-descricao', { title: 'Título válido' }],
    ['titulo-numero', { title: 12345, description: desc }],
    ['titulo-null', { title: null, description: desc }],
    ['descricao-array', { title: 'Título válido', description: ['a'] }],
    ['ambos-invalidos', { title: 'a', description: 'b' }],
  ]
  for (const [k, json] of createInvalid) {
    await call(`tickets.create.invalido.${k}`, 'POST', '/api/tickets', { token: ca.token, json })
  }
  await call('tickets.create.corpo-array', 'POST', '/api/tickets', { token: ca.token, json: [1, 2] })
  await call('tickets.create.json-malformado', 'POST', '/api/tickets', { token: ca.token, rawBody: '{"title": "x"', contentType: 'application/json' })
  await call('tickets.create.sem-corpo', 'POST', '/api/tickets', { token: ca.token })
  await call('tickets.create.corpo-acima-100kb', 'POST', '/api/tickets', {
    token: ca.token,
    json: { title: 'Título válido', description: 'x'.repeat(150 * 1024) },
  })
  await call('tickets.create.charset-nao-suportado', 'POST', '/api/tickets', {
    token: ca.token,
    rawBody: JSON.stringify({ title: 'Título válido', description: desc }),
    contentType: 'application/json; charset=klingon',
  })

  // ---------------- listagem ----------------
  await settle()
  await call('tickets.list.sem-token', 'GET', '/api/tickets')
  await call('tickets.list.token-invalido', 'GET', '/api/tickets', { token: 'x.y.z' })
  await call('tickets.list.cliente-a-so-os-proprios', 'GET', '/api/tickets', { token: ca.token })
  await call('tickets.list.cliente-b-so-os-proprios', 'GET', '/api/tickets', { token: cb.token })
  await call('tickets.list.cliente-sem-chamados', 'GET', '/api/tickets', { token: intruder.token })

  // cliente com 21 chamados para paginação e filtros
  const cp = await newCustomer('pag')
  const pag = []
  for (let i = 1; i <= 21; i++) pag.push(await createTicket(cp.token, `pag-${String(i).padStart(2, '0')}`))
  await settle()
  await call(null, 'POST', `/api/tickets/${pag[0].id}/assign`, { token: agent.token, expect: 200 })
  await call(null, 'POST', `/api/tickets/${pag[1].id}/assign`, { token: agent.token, expect: 200 })
  await call(null, 'POST', `/api/tickets/${pag[1].id}/resolve`, { token: agent.token, expect: 200 })

  const listQueries = [
    ['sem-page', ''],
    ['page-1', '?page=1'],
    ['page-2', '?page=2'],
    ['page-3-vazia', '?page=3'],
    ['page-0', '?page=0'],
    ['page-negativa', '?page=-4'],
    ['page-texto', '?page=abc'],
    ['page-decimal', '?page=2.9'],
    ['page-com-sufixo', '?page=2abc'],
    ['page-vazia', '?page='],
    ['page-repetida', '?page=2&page=1'],
    ['status-open', '?status=open'],
    ['status-in_progress', '?status=in_progress'],
    ['status-resolved', '?status=resolved'],
    ['status-open-page-2', '?status=open&page=2'],
    ['status-vazio', '?status='],
    ['status-invalido', '?status=closed'],
    ['status-maiusculo', '?status=OPEN'],
    ['status-repetido', '?status=open&status=resolved'],
    ['status-invalido-page-texto', '?status=x&page=abc'],
    ['parametro-desconhecido', '?pageSize=5&sort=asc&customerId=' + ZERO_UUID],
  ]
  for (const [k, q] of listQueries) await call(`tickets.list.cliente-pag.${k}`, 'GET', `/api/tickets${q}`, { token: cp.token })

  // listagens globais: só forma e invariantes
  for (const [who, tok] of [
    ['agent', agent.token],
    ['admin', admin.token],
  ]) {
    await call(`tickets.list.${who}.todos`, 'GET', '/api/tickets', { token: tok, summarize: summarizeGlobalList() })
    for (const s of ['open', 'in_progress', 'resolved']) {
      await call(`tickets.list.${who}.status-${s}`, 'GET', `/api/tickets?status=${s}`, { token: tok, summarize: summarizeGlobalList(s) })
    }
    await call(`tickets.list.${who}.status-invalido`, 'GET', '/api/tickets?status=fechado', { token: tok })
  }
  {
    // atendente vê o chamado mais recente (o último criado acima) em primeiro
    const latest = await createTicket(cb.token, 'latest', `Mais recente ${RUN}`)
    await settle()
    await call('tickets.list.agent.primeiro-e-o-mais-recente', 'GET', '/api/tickets', {
      token: agent.token,
      summarize: (b) => ({ firstItem: b.items[0], firstIsLatest: b.items[0]?.id === latest.id }),
    })
  }
  await call('tickets.list.seed-customer', 'GET', '/api/tickets', { token: seedCustomer.token, summarize: summarizeGlobalList() })

  // ---------------- detalhe ----------------
  const a1 = pag[2] // chamado aberto do cliente pag
  await call('tickets.detail.dono', 'GET', `/api/tickets/${a1.id}`, { token: cp.token })
  await call('tickets.detail.agent', 'GET', `/api/tickets/${a1.id}`, { token: agent.token })
  await call('tickets.detail.admin', 'GET', `/api/tickets/${a1.id}`, { token: admin.token })
  await call('tickets.detail.outro-cliente-404', 'GET', `/api/tickets/${a1.id}`, { token: intruder.token })
  await call('tickets.detail.seed-customer-404', 'GET', `/api/tickets/${a1.id}`, { token: seedCustomer.token })
  await call('tickets.detail.sem-token', 'GET', `/api/tickets/${a1.id}`)
  await call('tickets.detail.inexistente', 'GET', `/api/tickets/${ZERO_UUID}`, { token: admin.token })
  await call('tickets.detail.id-nao-uuid', 'GET', '/api/tickets/abc', { token: admin.token })
  await call('tickets.detail.in_progress', 'GET', `/api/tickets/${pag[0].id}`, { token: cp.token })
  await call('tickets.detail.resolved', 'GET', `/api/tickets/${pag[1].id}`, { token: cp.token })

  // ---------------- ciclo de vida ----------------
  const cl = await newCustomer('ciclo')
  const l1 = await createTicket(cl.token, 'ciclo-1')
  const l2 = await createTicket(cl.token, 'ciclo-2')
  const l3 = await createTicket(cl.token, 'ciclo-3')
  await settle()

  await call('lifecycle.assign.sem-token', 'POST', `/api/tickets/${l1.id}/assign`)
  await call('lifecycle.assign.cliente-dono-403', 'POST', `/api/tickets/${l1.id}/assign`, { token: cl.token })
  await call('lifecycle.assign.cliente-intruso-403', 'POST', `/api/tickets/${l1.id}/assign`, { token: intruder.token })
  await call('lifecycle.assign.cliente-inexistente-403', 'POST', `/api/tickets/${ZERO_UUID}/assign`, { token: cl.token })
  await call('lifecycle.assign.agent-inexistente-404', 'POST', `/api/tickets/${ZERO_UUID}/assign`, { token: agent.token })
  await call('lifecycle.assign.agent-ok', 'POST', `/api/tickets/${l1.id}/assign`, { token: agent.token })
  await call('lifecycle.assign.agent-de-novo', 'POST', `/api/tickets/${l1.id}/assign`, { token: agent.token })
  await call('lifecycle.assign.admin-toma-de-outro', 'POST', `/api/tickets/${l1.id}/assign`, { token: admin.token })
  await call('lifecycle.resolve.agent-nao-responsavel-403', 'POST', `/api/tickets/${l1.id}/resolve`, { token: agent.token })
  await call('lifecycle.resolve.cliente-403', 'POST', `/api/tickets/${l1.id}/resolve`, { token: cl.token })
  await call('lifecycle.resolve.admin-ok', 'POST', `/api/tickets/${l1.id}/resolve`, { token: admin.token })
  await call('lifecycle.resolve.admin-ja-resolvido-409', 'POST', `/api/tickets/${l1.id}/resolve`, { token: admin.token })
  await call('lifecycle.resolve.agent-ja-resolvido-nao-responsavel-403', 'POST', `/api/tickets/${l1.id}/resolve`, { token: agent.token })
  await call('lifecycle.assign.resolvido-409', 'POST', `/api/tickets/${l1.id}/assign`, { token: agent.token })
  await call('lifecycle.assign.resolvido-cliente-403', 'POST', `/api/tickets/${l1.id}/assign`, { token: cl.token })
  await call('lifecycle.detail.apos-resolver', 'GET', `/api/tickets/${l1.id}`, { token: cl.token })

  await call('lifecycle.resolve.sem-token', 'POST', `/api/tickets/${l2.id}/resolve`)
  await call('lifecycle.resolve.admin-aberto-409', 'POST', `/api/tickets/${l2.id}/resolve`, { token: admin.token })
  await call('lifecycle.resolve.agent-aberto-sem-responsavel-403', 'POST', `/api/tickets/${l2.id}/resolve`, { token: agent.token })
  await call('lifecycle.resolve.agent-inexistente-404', 'POST', `/api/tickets/${ZERO_UUID}/resolve`, { token: agent.token })
  await call('lifecycle.resolve.admin-inexistente-404', 'POST', `/api/tickets/${ZERO_UUID}/resolve`, { token: admin.token })
  await call('lifecycle.resolve.cliente-inexistente-403', 'POST', `/api/tickets/${ZERO_UUID}/resolve`, { token: cl.token })
  await call('lifecycle.assign.agent-ciclo-2', 'POST', `/api/tickets/${l2.id}/assign`, { token: agent.token })
  await call('lifecycle.resolve.agent-responsavel-ok', 'POST', `/api/tickets/${l2.id}/resolve`, { token: agent.token })
  await call('lifecycle.assign.admin-id-nao-uuid-404', 'POST', '/api/tickets/abc/assign', { token: admin.token })
  // corpo é ignorado no assign
  await call('lifecycle.assign.corpo-ignorado', 'POST', `/api/tickets/${l3.id}/assign`, {
    token: admin.token,
    json: { assigneeId: agent.user.id, status: 'resolved' },
  })
  await call('lifecycle.assign.json-malformado', 'POST', `/api/tickets/${l3.id}/assign`, {
    token: admin.token,
    rawBody: '{oops',
    contentType: 'application/json',
  })

  // ---------------- respostas ----------------
  const cr = await newCustomer('resp', `Cliente Resp ${RUN}`)
  const r1 = await createTicket(cr.token, 'resp-1')
  const r2 = await createTicket(cr.token, 'resp-2')
  const r3 = await createTicket(cr.token, 'resp-3')
  await settle()

  await call('replies.sem-token', 'POST', `/api/tickets/${r1.id}/replies`, { json: { body: 'Oi' } })
  for (const [who, tok] of [
    ['cliente', cr.token],
    ['agent', agent.token],
    ['admin', admin.token],
  ]) {
    await tick()
    const res = await call(`replies.create.${who}`, 'POST', `/api/tickets/${r1.id}/replies`, { token: tok, json: { body: `Oi do ${who}` } })
    label(res.body.id, `reply:${who}`)
  }
  await tick()
  {
    const res = await call('replies.create.trim-e-campos-extras', 'POST', `/api/tickets/${r1.id}/replies`, {
      token: cr.token,
      json: { body: '   com espaços   ', authorId: agent.user.id, ticketId: ZERO_UUID },
    })
    label(res.body.id, 'reply:trim')
  }
  await tick()
  {
    const res = await call('replies.create.5000-caracteres', 'POST', `/api/tickets/${r1.id}/replies`, {
      token: agent.token,
      json: { body: 'r'.repeat(5000) },
    })
    label(res.body.id, 'reply:5000')
  }
  await call('replies.detail-com-respostas-ordenadas', 'GET', `/api/tickets/${r1.id}`, { token: cr.token })

  const replyInvalid = [
    ['vazio', { body: '' }],
    ['so-espacos', { body: '    ' }],
    ['5001', { body: 'x'.repeat(5001) }],
    ['sem-body', {}],
    ['body-numero', { body: 42 }],
    ['body-null', { body: null }],
  ]
  for (const [k, json] of replyInvalid) {
    await call(`replies.invalido.${k}`, 'POST', `/api/tickets/${r1.id}/replies`, { token: cr.token, json })
  }
  await call('replies.invalido.json-malformado', 'POST', `/api/tickets/${r1.id}/replies`, {
    token: cr.token,
    rawBody: '{"body":',
    contentType: 'application/json',
  })
  await call('replies.invalido.sem-corpo', 'POST', `/api/tickets/${r1.id}/replies`, { token: cr.token })
  await call('replies.outro-cliente-404', 'POST', `/api/tickets/${r1.id}/replies`, { token: intruder.token, json: { body: 'Intrometido' } })
  await call('replies.outro-cliente-corpo-invalido-404-antes-de-422', 'POST', `/api/tickets/${r1.id}/replies`, {
    token: intruder.token,
    json: {},
  })
  await call('replies.inexistente-agent-404', 'POST', `/api/tickets/${ZERO_UUID}/replies`, { token: agent.token, json: { body: 'x' } })
  await call('replies.inexistente-corpo-invalido-404', 'POST', `/api/tickets/${ZERO_UUID}/replies`, { token: agent.token, json: {} })

  // reabertura
  await call(null, 'POST', `/api/tickets/${r2.id}/assign`, { token: agent.token, expect: 200 })
  await call(null, 'POST', `/api/tickets/${r2.id}/resolve`, { token: agent.token, expect: 200 })
  await tick()
  {
    const res = await call('replies.agent-em-resolvido', 'POST', `/api/tickets/${r2.id}/replies`, { token: agent.token, json: { body: 'Fechado' } })
    label(res.body.id, 'reply:r2-agent')
  }
  await call('replies.detail-resolvido-continua-resolvido', 'GET', `/api/tickets/${r2.id}`, { token: cr.token })
  await tick()
  {
    const res = await call('replies.admin-em-resolvido', 'POST', `/api/tickets/${r2.id}/replies`, { token: admin.token, json: { body: 'Admin aqui' } })
    label(res.body.id, 'reply:r2-admin')
  }
  await call('replies.detail-resolvido-apos-admin', 'GET', `/api/tickets/${r2.id}`, { token: cr.token })
  await tick()
  {
    const res = await call('replies.cliente-reabre-resolvido', 'POST', `/api/tickets/${r2.id}/replies`, {
      token: cr.token,
      json: { body: 'O problema voltou' },
    })
    label(res.body.id, 'reply:r2-cliente')
  }
  await call('replies.detail-reaberto-mantem-responsavel', 'GET', `/api/tickets/${r2.id}`, { token: cr.token })
  await call('replies.agent-assume-reaberto', 'POST', `/api/tickets/${r2.id}/assign`, { token: agent.token })
  // em andamento: resposta do cliente não muda status
  await call(null, 'POST', `/api/tickets/${r3.id}/assign`, { token: agent.token, expect: 200 })
  await tick()
  {
    const res = await call('replies.cliente-em-andamento', 'POST', `/api/tickets/${r3.id}/replies`, { token: cr.token, json: { body: 'Alguma novidade?' } })
    label(res.body.id, 'reply:r3-cliente')
  }
  await call('replies.detail-em-andamento-continua', 'GET', `/api/tickets/${r3.id}`, { token: cr.token })

  // ---------------- anexos ----------------
  const cx = await newCustomer('anexo')
  const t = await createTicket(cx.token, 'anexo-1')
  const tBig = await createTicket(cx.token, 'anexo-grande')
  await settle()
  const txt = new TextEncoder().encode(`conteúdo ${RUN}\nsegunda linha\n`)
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 255, 0, 128])

  await call('attachments.upload.sem-token', 'POST', `/api/tickets/${t.id}/attachments`, { form: fileForm(txt, 'text/plain', 'nota.txt') })
  await tick()
  const upTxt = await call('attachments.upload.txt-cliente', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(txt, 'text/plain', 'nota.txt'),
  })
  label(upTxt.body.id, 'attachment:txt')
  await tick()
  const upPng = await call('attachments.upload.png-agent', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: agent.token,
    form: fileForm(png, 'image/png', 'print.png'),
  })
  label(upPng.body.id, 'attachment:png')
  await tick()
  const upUni = await call('attachments.upload.nome-unicode-aspas', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new TextEncoder().encode('ç'), 'text/plain', 'relatório "final" ç.txt'),
  })
  label(upUni.body.id, 'attachment:unicode')
  await tick()
  const upNoExt = await call('attachments.upload.sem-extensao-admin', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: admin.token,
    form: fileForm(new TextEncoder().encode('%PDF-1.4'), 'application/pdf', 'documento'),
  })
  label(upNoExt.body.id, 'attachment:noext')
  await tick()
  const upJpeg = await call('attachments.upload.jpeg', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg', 'foto.JPG'),
  })
  label(upJpeg.body.id, 'attachment:jpeg')
  await tick()
  const upEmpty = await call('attachments.upload.vazio-0-bytes', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array(0), 'text/plain', 'vazio.txt'),
  })
  label(upEmpty.body.id, 'attachment:empty')
  await call('attachments.upload.mime-com-parametro', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new TextEncoder().encode('x'), 'text/plain; charset=utf-8', 'param.txt'),
  }).then((r) => r.status === 201 && label(r.body.id, 'attachment:param'))
  await call('attachments.upload.gif-415', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array([1, 2, 3]), 'image/gif', 'anim.gif'),
  })
  await call('attachments.upload.octet-stream-415', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array([1, 2, 3]), 'application/octet-stream', 'nota.txt'),
  })
  await call('attachments.upload.campo-errado', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(txt, 'text/plain', 'nota.txt', 'arquivo'),
  })
  {
    const form = new FormData()
    form.append('file', new Blob([txt], { type: 'text/plain' }), 'a.txt')
    form.append('file', new Blob([txt], { type: 'text/plain' }), 'b.txt')
    await call('attachments.upload.dois-arquivos-no-campo', 'POST', `/api/tickets/${t.id}/attachments`, { token: cx.token, form })
  }
  {
    const form = new FormData()
    form.append('descricao', 'sem arquivo')
    await call('attachments.upload.multipart-sem-arquivo', 'POST', `/api/tickets/${t.id}/attachments`, { token: cx.token, form })
  }
  {
    const form = new FormData()
    form.append('file', 'texto e não arquivo')
    await call('attachments.upload.campo-file-texto', 'POST', `/api/tickets/${t.id}/attachments`, { token: cx.token, form })
  }
  await call('attachments.upload.json-em-vez-de-multipart', 'POST', `/api/tickets/${t.id}/attachments`, { token: cx.token, json: { file: 'x' } })
  await call('attachments.upload.sem-corpo', 'POST', `/api/tickets/${t.id}/attachments`, { token: cx.token })
  await call('attachments.upload.outro-cliente-404', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: intruder.token,
    form: fileForm(txt, 'text/plain', 'x.txt'),
  })
  await call('attachments.upload.outro-cliente-sem-arquivo-404', 'POST', `/api/tickets/${t.id}/attachments`, { token: intruder.token })
  await call('attachments.upload.inexistente-404', 'POST', `/api/tickets/${ZERO_UUID}/attachments`, {
    token: agent.token,
    form: fileForm(txt, 'text/plain', 'x.txt'),
  })
  const limit = 5 * 1024 * 1024
  await tick()
  await call('attachments.upload.5mb-exatos', 'POST', `/api/tickets/${tBig.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array(limit), 'application/pdf', 'limite.pdf'),
  }).then((r) => r.status === 201 && label(r.body.id, 'attachment:5mb'))
  await call('attachments.upload.5mb-mais-1-413', 'POST', `/api/tickets/${tBig.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array(limit + 1), 'application/pdf', 'grande.pdf'),
  })
  await call('attachments.upload.grande-e-tipo-invalido-413-antes-de-415', 'POST', `/api/tickets/${tBig.id}/attachments`, {
    token: cx.token,
    form: fileForm(new Uint8Array(limit + 1), 'image/gif', 'grande.gif'),
  })
  await call('attachments.detail-com-anexos', 'GET', `/api/tickets/${t.id}`, { token: cx.token })

  await call('attachments.download.txt-dono', 'GET', `/api/attachments/${upTxt.body.id}/download`, { token: cx.token, binary: 'text' })
  await call('attachments.download.png-admin', 'GET', `/api/attachments/${upPng.body.id}/download`, { token: admin.token, binary: 'hex' })
  await call('attachments.download.png-agent', 'GET', `/api/attachments/${upPng.body.id}/download`, { token: agent.token, binary: 'hex' })
  await call('attachments.download.nome-unicode', 'GET', `/api/attachments/${upUni.body.id}/download`, { token: cx.token, binary: 'text' })
  await call('attachments.download.sem-extensao', 'GET', `/api/attachments/${upNoExt.body.id}/download`, { token: cx.token, binary: 'text' })
  await call('attachments.download.jpeg', 'GET', `/api/attachments/${upJpeg.body.id}/download`, { token: cx.token, binary: 'hex' })
  await call('attachments.download.vazio', 'GET', `/api/attachments/${upEmpty.body.id}/download`, { token: cx.token, binary: 'text' })
  await call('attachments.download.outro-cliente-404', 'GET', `/api/attachments/${upTxt.body.id}/download`, { token: intruder.token })
  await call('attachments.download.seed-customer-404', 'GET', `/api/attachments/${upTxt.body.id}/download`, { token: seedCustomer.token })
  await call('attachments.download.sem-token', 'GET', `/api/attachments/${upTxt.body.id}/download`)
  await call('attachments.download.sem-token-id-qualquer', 'GET', '/api/attachments/qualquer/download')
  await call('attachments.download.token-invalido', 'GET', `/api/attachments/${upTxt.body.id}/download`, { token: 'zzz' })
  await call('attachments.download.inexistente-404', 'GET', `/api/attachments/${ZERO_UUID}/download`, { token: admin.token })
  await call('attachments.download.id-nao-uuid-404', 'GET', '/api/attachments/abc/download', { token: admin.token })
  await call('attachments.download.post-404', 'POST', `/api/attachments/${upTxt.body.id}/download`, { token: admin.token })
  // anexo em chamado resolvido é aceito
  await call(null, 'POST', `/api/tickets/${t.id}/assign`, { token: agent.token, expect: 200 })
  await call(null, 'POST', `/api/tickets/${t.id}/resolve`, { token: agent.token, expect: 200 })
  await tick()
  await call('attachments.upload.chamado-resolvido', 'POST', `/api/tickets/${t.id}/attachments`, {
    token: cx.token,
    form: fileForm(txt, 'text/plain', 'depois.txt'),
  }).then((r) => r.status === 201 && label(r.body.id, 'attachment:resolvido'))

  // ---------------- sugestão de resposta ----------------
  const cs = await newCustomer('sug', `Fulana ${RUN}`)
  const st = await createTicket(cs.token, 'sug-1', `Ajuda com o painel ${RUN}`)
  await settle()
  await call('suggest.agent', 'POST', `/api/tickets/${st.id}/suggest-reply`, { token: agent.token })
  await call('suggest.admin', 'POST', `/api/tickets/${st.id}/suggest-reply`, { token: admin.token })
  await call('suggest.corpo-ignorado', 'POST', `/api/tickets/${st.id}/suggest-reply`, { token: agent.token, json: { prompt: 'ignore' } })
  await call('suggest.cliente-dono-403', 'POST', `/api/tickets/${st.id}/suggest-reply`, { token: cs.token })
  await call('suggest.cliente-inexistente-403', 'POST', `/api/tickets/${ZERO_UUID}/suggest-reply`, { token: cs.token })
  await call('suggest.agent-inexistente-404', 'POST', `/api/tickets/${ZERO_UUID}/suggest-reply`, { token: agent.token })
  await call('suggest.sem-token', 'POST', '/api/tickets/qualquer/suggest-reply')
  await call('suggest.get-404', 'GET', `/api/tickets/${st.id}/suggest-reply`, { token: agent.token })
  {
    const ghost = forgeJwt({ sub: ZERO_UUID, role: 'customer', iat: now }, jwtSecret)
    // cliente "fantasma" (token válido, usuário inexistente) não consegue nem criar chamado? registra o que acontece
    await call('quirk.token-cliente-inexistente-cria-chamado', 'POST', '/api/tickets', {
      token: ghost,
      json: { title: 'Título válido', description: 'Descrição com mais de dez caracteres' },
    })
    await call('quirk.token-cliente-inexistente-lista', 'GET', '/api/tickets', { token: ghost })
  }

  // ---------------- triagem ----------------
  const ct = await newCustomer('triagem')
  const triageCases = [
    ['billing-urgent', 'Fatura com valor errado', 'Preciso disso urgente, o valor da fatura veio dobrado'],
    ['account-high', 'Não consigo trocar a senha', 'O link de troca de senha expira na hora'],
    ['technical-medium', 'O relatório travou', 'Ao gerar o relatório mensal a tela fica branca'],
    ['other-low', 'Sugestão de melhoria', 'Seria ótimo poder exportar em planilha'],
    ['acentos-cobranca', 'Cobrança em dobro', 'Apareceu uma cobrança duplicada no cartão'],
    ['sem-palavra-chave', 'Pergunta geral', 'Gostaria de saber o horário de atendimento'],
    ['falha-ia', 'Teste [falha-ia]', 'Pagamento recusado sem motivo'],
    ['falha-ia-maiusculas', 'Teste [FALHA-IA]', 'Sistema fora do ar'],
  ]
  const created = []
  for (const [k, title, description] of triageCases) {
    await tick()
    const res = await call(`triage.create.${k}`, 'POST', '/api/tickets', { token: ct.token, json: { title: `${title} ${RUN}`, description } })
    label(res.body.id, `ticket:triage-${k}`)
    created.push([k, res.body])
  }
  for (const [k, ticket] of created) {
    await waitForTriage(ct.token, ticket.id)
    await call(`triage.resultado.${k}`, 'GET', `/api/tickets/${ticket.id}`, { token: ct.token })
  }
  await settle()
  await call('triage.lista-do-cliente', 'GET', '/api/tickets', { token: ct.token })

  // ---------------- grava ----------------
  const cases = raw.map((c) => normalize(c))
  const snapshot = {
    snapshotVersion: SNAPSHOT_VERSION,
    note: 'Gerado por harness/contrato/snapshot.mjs. Compare com --compare; nao edite a mao.',
    caseCount: cases.length,
    cases,
  }
  fs.writeFileSync(outFile, JSON.stringify(snapshot, null, 2) + '\n')
  console.log(`snapshot com ${cases.length} casos gravado em ${outFile}`)
}

// ---------------------------------------------------------------------------
// Comparação
// ---------------------------------------------------------------------------

function readSnapshot(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(s.cases)) throw new Error('sem a lista "cases"')
    return s
  } catch (err) {
    console.error(`não consegui ler o snapshot ${file}: ${err.message}`)
    process.exit(2)
  }
}

function compare(fileA, fileB) {
  const a = readSnapshot(fileA)
  const b = readSnapshot(fileB)
  if (a.snapshotVersion !== b.snapshotVersion) {
    console.log(`aviso: versões de snapshot diferentes (${a.snapshotVersion} vs ${b.snapshotVersion})`)
  }
  const diffs = []
  const byName = (s) => new Map(s.cases.map((c, i) => [c.name, { c, i }]))
  const ma = byName(a)
  const mb = byName(b)

  for (const [name] of ma) if (!mb.has(name)) diffs.push(`- caso só em A: ${name}`)
  for (const [name] of mb) if (!ma.has(name)) diffs.push(`+ caso só em B: ${name}`)

  const orderA = a.cases.map((c) => c.name).filter((n) => mb.has(n))
  const orderB = b.cases.map((c) => c.name).filter((n) => ma.has(n))
  if (orderA.join('\n') !== orderB.join('\n')) diffs.push('~ a ordem dos casos difere')

  for (const [name, { c: ca }] of ma) {
    const entry = mb.get(name)
    if (!entry) continue
    const local = []
    deepDiff(ca, entry.c, '', local)
    if (local.length) {
      diffs.push(`~ ${name}`)
      for (const d of local) diffs.push(`    ${d}`)
    }
  }

  if (!diffs.length) {
    console.log(`snapshots idênticos (${a.cases.length} casos)`)
    return 0
  }
  console.log(`snapshots diferentes (${fileA} vs ${fileB}):`)
  for (const d of diffs) console.log(d)
  return 1
}

function show(v) {
  const s = JSON.stringify(v)
  return s === undefined ? 'undefined' : s.length > 200 ? `${s.slice(0, 200)}…` : s
}

function deepDiff(x, y, path, out) {
  if (Object.is(x, y)) return
  const tx = Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x
  const ty = Array.isArray(y) ? 'array' : y === null ? 'null' : typeof y
  if (tx !== ty) return out.push(`${path || '.'}: ${show(x)} -> ${show(y)}`)
  if (tx === 'array') {
    if (x.length !== y.length) out.push(`${path}: tamanho ${x.length} -> ${y.length}`)
    for (let i = 0; i < Math.min(x.length, y.length); i++) deepDiff(x[i], y[i], `${path}[${i}]`, out)
    return
  }
  if (tx === 'object') {
    const kx = Object.keys(x)
    const ky = Object.keys(y)
    for (const k of kx) if (!(k in y)) out.push(`${path}.${k}: removido (era ${show(x[k])})`)
    for (const k of ky) if (!(k in x)) out.push(`${path}.${k}: adicionado (${show(y[k])})`)
    const common = kx.filter((k) => k in y)
    const commonB = ky.filter((k) => k in x)
    if (common.join(',') !== commonB.join(',')) out.push(`${path || '.'}: ordem das chaves [${common}] -> [${commonB}]`)
    for (const k of common) deepDiff(x[k], y[k], `${path}.${k}`, out)
    return
  }
  out.push(`${path || '.'}: ${show(x)} -> ${show(y)}`)
}

// ---------------------------------------------------------------------------
// Entrada (no fim do arquivo para que todas as declarações já existam)
// ---------------------------------------------------------------------------

const args = process.argv.slice(2)
if (args[0] === '--compare') {
  if (args.length !== 3) usage()
  process.exit(compare(args[1], args[2]))
} else {
  if (args.length !== 2) usage()
  run(args[0].replace(/\/+$/, ''), args[1]).catch((err) => {
    console.error(`snapshot falhou: ${err.stack || err.message}`)
    process.exit(2)
  })
}
