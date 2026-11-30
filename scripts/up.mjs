#!/usr/bin/env node
// npm run up: sobe o Balcão desta cópia (Postgres próprio, API, worker e front)
// com portas livres, banco migrado e seed carregada. Pode rodar de novo sem
// derrubar: mantém o que está no ar e reinicia só o que mudou ou morreu.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { baseEnv, getContext, isGitRepo } from './lib/context.mjs'
import { readState, writeState } from './lib/state.mjs'
import { isPortFree, pickPort } from './lib/ports.mjs'
import { binScript, isAlive, isOurs, killGroup, npmCommand, runLogged, spawnDetached, StepError, tail } from './lib/proc.mjs'
import { compose, dockerAvailable, dockerPublishedPorts, ownDbPort } from './lib/docker.mjs'
import { apiHealthy, answers, probe, waitFor } from './lib/http.mjs'

const ctx = getContext()
const setupLog = path.join(ctx.logsDir, 'setup.log')
const DB = { user: 'balcao', password: 'balcao', name: 'balcao', test: 'balcao_test', host: '127.0.0.1' }
const SERVICES = {
  api: { dir: ctx.apiDir, log: path.join(ctx.logsDir, 'api.log') },
  worker: { dir: ctx.apiDir, log: path.join(ctx.logsDir, 'worker.log') },
  web: { dir: ctx.webDir, log: path.join(ctx.logsDir, 'web.log') },
}
const ownMarker = (name) => path.join(SERVICES[name].dir, 'node_modules')
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const step = (msg) => console.log(`> ${msg}`)
const rel = (p) => path.relative(ctx.root, p) || '.'

const state = readState(ctx)
state.ports ||= {}
state.pids ||= {}
state.hashes ||= {}
const save = () => writeState(ctx, state)
const alive = {}

async function stop(name) {
  const pid = state.pids[name]
  if (pid && isOurs(pid, ownMarker(name))) await killGroup(pid)
  delete state.pids[name]
  delete state.hashes[name]
  alive[name] = false
  save()
}

// ---------------------------------------------------------------------------
// api/.env
// ---------------------------------------------------------------------------

function parseEnv(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/)
    if (m) out[m[1]] = m[2]
  }
  return out
}

const quote = (v) => (/[\s#"']/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v)

function writeApiEnv({ apiPort, webPort, dbPort }) {
  let current = {}
  try {
    current = parseEnv(fs.readFileSync(ctx.envFile, 'utf8'))
  } catch {
    current = {}
  }
  const dbUrl = (name) => `postgresql://${DB.user}:${DB.password}@${DB.host}:${dbPort}/${name}`
  // Endereços desta cópia: sempre regravados.
  const managed = {
    DATABASE_URL: dbUrl(DB.name),
    DATABASE_URL_TEST: dbUrl(DB.test),
    UPLOAD_DIR: quote(ctx.uploadsDir),
    PORT: String(apiPort),
    CORS_ORIGIN: `http://localhost:${webPort}`,
  }
  // Preferências: o valor que já estiver no .env é mantido.
  const defaults = { JWT_SECRET: 'dev-secret', AI_MODE: 'fake', OPENAI_API_KEY: '', TRIAGE_INTERVAL_MS: '2000' }
  const merged = { ...defaults, ...current, ...managed }
  const order = ['DATABASE_URL', 'DATABASE_URL_TEST', 'JWT_SECRET', 'AI_MODE', 'OPENAI_API_KEY', 'UPLOAD_DIR', 'PORT', 'TRIAGE_INTERVAL_MS', 'CORS_ORIGIN']
  const keys = [...order, ...Object.keys(merged).filter((k) => !order.includes(k))]
  const text =
    '# Gerado por `npm run up` (scripts/up.mjs) para esta cópia. Os endereços\n' +
    '# (banco, porta, anexos, CORS) são regravados a cada subida; os demais valores são mantidos.\n' +
    keys.map((k) => `${k}=${merged[k]}`).join('\n') +
    '\n'
  fs.writeFileSync(ctx.envFile, text)
  return { text, vars: merged, dbUrl }
}

// ---------------------------------------------------------------------------
// Dependências e Prisma
// ---------------------------------------------------------------------------

const installMarker = (dir) => path.join(dir, 'node_modules', '.balcao-install-hash')
const lockHash = (dir) => sha(fs.readFileSync(path.join(dir, 'package-lock.json')))

function needsInstall(dir) {
  if (!fs.existsSync(path.join(dir, 'package-lock.json'))) return false
  try {
    return fs.readFileSync(installMarker(dir), 'utf8').trim() !== lockHash(dir)
  } catch {
    return true
  }
}

function npmCi(dir) {
  const npm = npmCommand()
  step(`npm ci em ${rel(dir)} (package-lock.json novo ou node_modules ausente)`)
  runLogged({ cmd: npm.cmd, args: [...npm.prefix, 'ci', '--no-audit', '--no-fund'], cwd: dir, env: baseEnv(), logFile: setupLog, title: `npm ci (${rel(dir)})` })
  fs.writeFileSync(installMarker(dir), lockHash(dir) + '\n')
}

const prismaMarker = () => path.join(ctx.apiDir, 'node_modules', '.balcao-prisma-hash')
const prismaHash = () => sha(fs.readFileSync(path.join(ctx.apiDir, 'prisma', 'schema.prisma')) + lockHash(ctx.apiDir))

function needsGenerate() {
  if (!fs.existsSync(path.join(ctx.apiDir, 'node_modules', '.prisma', 'client', 'index.js'))) return true
  try {
    return fs.readFileSync(prismaMarker(), 'utf8').trim() !== prismaHash()
  } catch {
    return true
  }
}

function prisma(args, databaseUrl, title) {
  runLogged({
    cmd: process.execPath,
    args: [binScript(ctx.apiDir, 'prisma'), ...args],
    cwd: ctx.apiDir,
    env: baseEnv({ DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' }),
    logFile: setupLog,
    title,
  })
}

// ---------------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------------

function startDb(dbPort) {
  step(`Postgres da cópia: projeto compose ${ctx.project}, porta 127.0.0.1:${dbPort}`)
  const res = compose(ctx, dbPort, ['up', '-d', '--wait', '--wait-timeout', '180', 'db'], { stdio: ['ignore', 'pipe', 'pipe'] })
  fs.appendFileSync(setupLog, `\n===== ${new Date().toISOString()} docker compose up\n${res.stdout || ''}${res.stderr || ''}`)
  if (res.error || res.status !== 0) throw new StepError('docker compose up falhou', setupLog)
}

function ensureTestDb(dbPort) {
  const psql = (sql) =>
    compose(ctx, dbPort, ['exec', '-T', 'db', 'psql', '-U', DB.user, '-d', DB.name, '-tAc', sql], { stdio: ['ignore', 'pipe', 'pipe'] })
  const res = psql(`SELECT 1 FROM pg_database WHERE datname = '${DB.test}'`)
  if (res.status !== 0) throw new StepError(`não foi possível consultar o Postgres: ${res.stderr}`, setupLog)
  if (res.stdout.trim() === '1') return
  const created = psql(`CREATE DATABASE ${DB.test}`)
  if (created.status !== 0) throw new StepError(`não foi possível criar ${DB.test}: ${created.stderr}`, setupLog)
}

// ---------------------------------------------------------------------------
// Subida
// ---------------------------------------------------------------------------

async function main() {
  console.log(`Balcão: subindo a cópia ${ctx.id}\n  pasta: ${ctx.root}\n`)
  // Hook pre-commit versionado (.githooks/pre-commit: gates de tipo, lint e camadas).
  // Primeiro passo, para valer mesmo se a subida falhar adiante. A config é do
  // repositório, então vale também para as worktrees (cada uma usa o .githooks dela).
  if (isGitRepo(ctx.root)) spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: ctx.root, stdio: 'ignore' })
  const dockerErr = dockerAvailable()
  if (dockerErr) throw new Error(dockerErr)
  fs.mkdirSync(ctx.logsDir, { recursive: true })
  fs.mkdirSync(ctx.uploadsDir, { recursive: true })

  // 1. O que desta cópia ainda está vivo e respondendo.
  for (const name of Object.keys(SERVICES)) {
    const pid = state.pids[name]
    alive[name] = Boolean(pid) && isOurs(pid, ownMarker(name))
    if (!alive[name]) {
      delete state.pids[name]
      delete state.hashes[name]
    }
  }
  if (alive.api && !(await probe(`http://localhost:${state.ports.api}/api/health`))) await stop('api')
  if (alive.web && !(await probe(`http://localhost:${state.ports.web}/`))) await stop('web')

  // 2. Portas: reaproveita as da última subida se continuam livres ou são desta cópia.
  const busy = dockerPublishedPorts()
  const dbOwned = ownDbPort(ctx)
  if (dbOwned) busy.delete(dbOwned)
  const taken = new Set()
  const choose = async (name, start, owned) => {
    const prev = state.ports[name] ?? owned
    let port
    if (prev && !taken.has(prev) && (prev === owned || (await isPortFree(prev, busy)))) port = prev
    else port = await pickPort(start, taken, busy)
    taken.add(port)
    state.ports[name] = port
    return port
  }
  const dbPort = await choose('db', 5432, dbOwned)
  const apiPort = await choose('api', 4000, alive.api ? state.ports.api : null)
  const webPort = await choose('web', 5173, alive.web ? state.ports.web : null)
  const urls = { api: `http://localhost:${apiPort}`, web: `http://localhost:${webPort}` }
  state.urls = urls
  state.uploadsDir = ctx.uploadsDir
  state.logsDir = ctx.logsDir
  save()
  step(`portas: API ${apiPort}, front ${webPort}, banco ${dbPort}`)

  // 3. api/.env desta cópia.
  const env = writeApiEnv({ apiPort, webPort, dbPort })
  step(`api/.env gerado`)

  // 4. Banco.
  startDb(dbPort)
  ensureTestDb(dbPort)

  // 5. Dependências (só quando o lockfile mudou ou falta node_modules).
  const toInstall = [ctx.root, ctx.apiDir, ctx.webDir].filter(needsInstall)
  if (toInstall.includes(ctx.apiDir)) {
    await stop('api')
    await stop('worker')
  }
  if (toInstall.includes(ctx.webDir)) await stop('web')
  for (const dir of toInstall) npmCi(dir)

  // 6. Prisma: client, migrations (base principal e de testes) e seed idempotente.
  if (needsGenerate()) {
    await stop('api')
    await stop('worker')
    step('prisma generate')
    prisma(['generate'], env.dbUrl(DB.name), 'prisma generate')
    fs.writeFileSync(prismaMarker(), prismaHash() + '\n')
  }
  step('prisma migrate deploy')
  prisma(['migrate', 'deploy'], env.dbUrl(DB.name), 'prisma migrate deploy')
  prisma(['migrate', 'deploy'], env.dbUrl(DB.test), `prisma migrate deploy (${DB.test})`)

  const tsx = binScript(ctx.apiDir, 'tsx')
  const envKeys = Object.keys(env.vars)
  const apiEnv = baseEnv({}, envKeys) // sem sombra: o api/.env manda
  step('seed')
  runLogged({ cmd: process.execPath, args: [tsx, '--env-file=.env', 'prisma/seed.ts'], cwd: ctx.apiDir, env: apiEnv, logFile: setupLog, title: 'seed' })

  // 7. Processos.
  const vite = binScript(ctx.webDir, 'vite')
  const specs = {
    api: { args: [tsx, 'watch', '--clear-screen=false', '--env-file=.env', 'src/main.ts'], cwd: ctx.apiDir, env: apiEnv, extra: env.text },
    worker: { args: [tsx, '--env-file=.env', 'src/jobs/triage-worker.ts'], cwd: ctx.apiDir, env: apiEnv, extra: env.text },
    web: { args: [vite, '--port', String(webPort), '--strictPort'], cwd: ctx.webDir, env: baseEnv({ VITE_API_URL: urls.api }), extra: urls.api },
  }
  const report = {}
  for (const name of ['api', 'worker', 'web']) {
    const spec = specs[name]
    const hash = sha(JSON.stringify([process.execPath, spec.args, spec.cwd, spec.extra]))
    if (alive[name] && state.hashes[name] === hash) {
      report[name] = 'mantido'
      continue
    }
    report[name] = alive[name] ? 'reiniciado' : 'iniciado'
    if (alive[name]) await stop(name)
    state.pids[name] = spawnDetached({ cmd: process.execPath, args: spec.args, cwd: spec.cwd, env: spec.env, logFile: SERVICES[name].log })
    state.hashes[name] = hash
    save()
  }
  step(`processos: API ${report.api} (pid ${state.pids.api}), worker ${report.worker} (pid ${state.pids.worker}), front ${report.web} (pid ${state.pids.web})`)

  // 8. Espera tudo responder.
  if (!(await waitFor(`${urls.api}/api/health`, { check: apiHealthy, timeoutMs: 60000, pid: state.pids.api }))) {
    throw new StepError(`a API não respondeu em ${urls.api}/api/health com db ok`, SERVICES.api.log)
  }
  if (!isAlive(state.pids.worker)) throw new StepError('o worker de triagem parou', SERVICES.worker.log)
  if (!(await waitFor(`${urls.web}/`, { check: answers, timeoutMs: 60000, pid: state.pids.web }))) {
    throw new StepError(`o front não respondeu em ${urls.web}`, SERVICES.web.log)
  }

  const ai = (env.vars.AI_MODE || 'fake').replace(/^"|"$/g, '')
  console.log(`
Balcão no ar (cópia ${ctx.id})
  API:       ${urls.api}   (saúde: ${urls.api}/api/health)
  Front:     ${urls.web}
  Banco:     Postgres 16 local desta cópia (docker compose -p ${ctx.project})
             ${DB.host}:${dbPort}/${DB.name}  usuário ${DB.user}, senha ${DB.password}
             testes de integração: ${DB.host}:${dbPort}/${DB.test}
  Anexos:    ${ctx.uploadsDir}
  Logs:      ${ctx.logsDir}  (api.log, worker.log, web.log, setup.log)
  IA:        ${ai}
  Caixa-preta: cd blackbox && npm ci && API_URL=${urls.api} npm test
  Derrubar:  npm run down   (com o banco junto: npm run down -- --volumes)`)
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    try {
      save()
    } catch {
      // estado é melhor-esforço aqui
    }
    console.error(`\nERRO: ${err.message}`)
    if (err.logFile) console.error(`\n--- final de ${err.logFile} ---\n${tail(err.logFile, 40)}\n---`)
    console.error('\nO que já subiu continua registrado em .balcao/state.json; `npm run down` derruba.')
    process.exit(1)
  })
