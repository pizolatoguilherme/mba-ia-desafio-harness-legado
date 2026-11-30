#!/usr/bin/env node
// npm run gates [-- --only G1,G2]: roda TODAS as verificações (em paralelo, sem
// parar na primeira falha) e termina com a lista de violações, uma por linha:
//   G<n> <arquivo relativo à raiz> [detalhe]
//   G10 <pacote>/package.json <dependência>
// Sai 0 só se nenhuma verificação falhou. Erro de execução de uma ferramenta
// (crash, config inválida, ferramenta ausente) também reprova:
//   G<n> <ferramenta>: erro de execução
//
// Regras e ferramentas (detalhe em cada config):
//   G1  tsc --noEmit (typescript de api/ e de web/, com os tsconfig deles)
//   G2  eslint (eslint.config.mjs)
//   G3  vitest de api/ (api/src/**/*.test.ts)
//   G4 G6 G7 G8 G9 G12  dependency-cruiser (.dependency-cruiser.cjs)
//   G5  scripts/gates/g5-env.mjs (API do compilador TypeScript)
//   G10 knip (knip.json) + scripts/gates/g10-tipos.mjs (export de tipo sem uso)
// Regras próprias (motivação e exemplos em harness/regras-proprias/):
//   G11 scripts/gates/g11-enderecos.mjs: sem endereço fixo (localhost, /tmp,
//       URL com porta, porta 3000/4000/5173/5432) fora de api/src/config e web/src/config
//   G12 dependency-cruiser: @prisma/client só em api/src/repositories/
//   G13 scripts/gates/g13-docs.mjs: a documentação para agentes não mente
//       (AGENTS.md <= 60 linhas, caminhos e `npm run` citados existem,
//       CLAUDE.md aponta para o AGENTS.md)
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const API = path.join(ROOT, 'api')
const WEB = path.join(ROOT, 'web')
const requireRoot = createRequire(path.join(ROOT, 'package.json'))
const ALL_RULES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13']
const SRC_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const TS_EXTS = ['.ts', '.tsx', '.mts', '.cts']
const TIMEOUT_MS = 180_000

const toPosix = (p) => p.split(path.sep).join('/')
const relRoot = (abs) => toPosix(path.relative(ROOT, abs))
// caminho relativo a uma pasta (ex.: saída do tsc em api/) -> relativo à raiz
const fromDir = (dir, p) => relRoot(path.resolve(dir, p))
const ruleNum = (r) => Number(r.slice(1))

// ---------------------------------------------------------------------------
// Argumentos
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  let only = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    let val = null
    if (a === '--only') val = argv[++i] ?? ''
    else if (a.startsWith('--only=')) val = a.slice('--only='.length)
    else if (a === '-h' || a === '--help') {
      console.log('Uso: npm run gates [-- --only G1,G2,...]')
      process.exit(0)
    } else {
      console.error(`Argumento desconhecido: ${a}\nUso: npm run gates [-- --only G1,G2,...]`)
      process.exit(2)
    }
    if (val !== null) {
      const ids = val
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .map((s) => (/^G0\d$/.test(s) ? 'G' + s.slice(2) : s))
      const bad = ids.filter((s) => !ALL_RULES.includes(s))
      if (bad.length || ids.length === 0) {
        console.error(`--only inválido: ${val} (use IDs entre ${ALL_RULES.join(', ')})`)
        process.exit(2)
      }
      only = new Set([...(only ?? []), ...ids])
    }
  }
  return { only: only ?? new Set(ALL_RULES) }
}

// ---------------------------------------------------------------------------
// Preparação: dependências instaladas e Prisma Client gerado
// ---------------------------------------------------------------------------

function childEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^npm_/i.test(k) || k === 'INIT_CWD') continue
    env[k] = v
  }
  return { ...env, NO_COLOR: '1', FORCE_COLOR: '0', CI: env.CI ?? '', ...extra }
}

function prepare() {
  const npmCli = process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath) ? process.env.npm_execpath : null
  for (const dir of [ROOT, API, WEB]) {
    if (fs.existsSync(path.join(dir, 'node_modules'))) continue
    if (!fs.existsSync(path.join(dir, 'package-lock.json'))) continue
    console.log(`> ${relRoot(dir) || '.'}: node_modules ausente, rodando npm ci...`)
    const cmd = npmCli ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const args = [...(npmCli ? [npmCli] : []), 'ci', '--no-audit', '--no-fund']
    const res = spawnSync(cmd, args, { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'], env: childEnv() })
    if (res.status !== 0) console.log(`> npm ci em ${relRoot(dir) || '.'} falhou (código ${res.status}); as verificações vão acusar o que faltar.`)
  }
  // O tsc da API precisa dos tipos gerados do Prisma (npm 11 não roda o postinstall).
  const prismaBin = path.join(API, 'node_modules', 'prisma', 'build', 'index.js')
  const generated = path.join(API, 'node_modules', '.prisma', 'client', 'index.d.ts')
  if (!fs.existsSync(generated) && fs.existsSync(prismaBin)) {
    console.log('> api: Prisma Client ausente, rodando prisma generate...')
    const res = spawnSync(process.execPath, [prismaBin, 'generate'], {
      cwd: API,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv({ CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' }),
      encoding: 'utf8',
    })
    if (res.status !== 0) console.log(`> prisma generate falhou (código ${res.status}):\n${(res.stderr || res.stdout || '').trim()}`)
  }
}

// ---------------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------------

function run(cmd, args, { cwd = ROOT, env = {} } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(cmd, args, { cwd, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ code: -1, stdout, stderr: String(err), ms: 0, spawnError: err })
      return
    }
    const timer = setTimeout(() => {
      stderr += `\n(tempo esgotado após ${TIMEOUT_MS / 1000}s)`
      child.kill('SIGKILL')
    }, TIMEOUT_MS)
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: stderr + String(err), ms: Date.now() - started, spawnError: err })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code: code ?? (signal ? 128 : -1), stdout, stderr, ms: Date.now() - started })
    })
  })
}

function listFiles(relDir, exts) {
  const out = []
  const walk = (abs) => {
    let entries
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist') continue
      const p = path.join(abs, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && exts.some((x) => e.name.endsWith(x))) out.push(relRoot(p))
    }
  }
  walk(path.join(ROOT, relDir))
  return out.sort()
}

function binOf(pkgDir, pkgName, binName) {
  const pj = path.join(pkgDir, 'node_modules', pkgName, 'package.json')
  if (!fs.existsSync(pj)) return null
  const meta = JSON.parse(fs.readFileSync(pj, 'utf8'))
  const bin = typeof meta.bin === 'string' ? meta.bin : meta.bin?.[binName ?? pkgName]
  return bin ? path.join(pkgDir, 'node_modules', pkgName, bin) : null
}

const tail = (text, n = 15) => text.trim().split(/\r?\n/).slice(-n).join('\n')
const missingTool = (what, where) => `${what} não encontrado em ${where}/node_modules (rode npm ci em ${where})`

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Verificações. Cada uma devolve { violations, errors, details }.
//   violation: { rule, file, key?, detail }  (key separa linhas na mesma regra/arquivo, ex.: export do G10)
//   errors: mensagens de erro de execução (a verificação falha)
// ---------------------------------------------------------------------------

async function checkTsc(label, dir) {
  const result = { violations: [], errors: [], details: [] }
  const tsc = binOf(dir, 'typescript', 'tsc')
  if (!tsc) return { ...result, errors: [missingTool('typescript', relRoot(dir))] }
  const res = await run(process.execPath, [tsc, '--noEmit', '--pretty', 'false', '--listFiles', '-p', 'tsconfig.json'], { cwd: dir })
  const listed = new Set()
  const diagRe = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/
  const globalRe = /^(error|warning) (TS\d+): (.*)$/
  let lastDiag = null
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const m = line.match(diagRe)
    if (m) {
      const file = fromDir(dir, m[1])
      lastDiag = { rule: 'G1', file, detail: `${m[5]} linha ${m[2]}` }
      result.violations.push(lastDiag)
      result.details.push(`${file}:${m[2]}:${m[3]} ${m[5]} ${m[6]}`)
      continue
    }
    const g = line.match(globalRe)
    if (g) {
      result.errors.push(`${g[2]} ${g[3]}`)
      continue
    }
    if (path.isAbsolute(line.trim()) && fs.existsSync(line.trim())) {
      listed.add(relRoot(line.trim()))
      lastDiag = null
      continue
    }
    if (lastDiag && /^\s/.test(line)) result.details.push(`    ${line.trim()}`)
  }
  if (res.code !== 0 && result.violations.length === 0 && result.errors.length === 0) {
    result.errors.push(`tsc saiu com código ${res.code} sem diagnóstico: ${tail(res.stderr || res.stdout)}`)
  }
  // Cobertura: todo .ts/.tsx/.mts/.cts de <pkg>/src precisa estar no programa do tsc.
  if (res.code === 0 || result.violations.length > 0) {
    const missing = listFiles(path.join(relRoot(dir), 'src'), TS_EXTS).filter((f) => !listed.has(f))
    if (missing.length) result.errors.push(`tsconfig deixa de fora arquivos de ${relRoot(dir)}/src: ${missing.join(', ')}`)
  }
  return result
}

async function checkEslint() {
  const result = { violations: [], errors: [], details: [] }
  const eslint = binOf(ROOT, 'eslint')
  if (!eslint) return { ...result, errors: [missingTool('eslint', '.')] }
  const res = await run(process.execPath, [eslint, '--max-warnings', '0', '--format', 'json', '--no-color', '--no-warn-ignored', 'api', 'web'])
  const data = parseJson(res.stdout)
  if (res.code === 2 || !Array.isArray(data)) {
    result.errors.push(`eslint (código ${res.code}): ${tail(res.stderr || res.stdout)}`)
    return result
  }
  const linted = new Set()
  for (const f of data) {
    const file = relRoot(f.filePath)
    linted.add(file)
    if (!f.messages.length) continue
    const rules = [...new Set(f.messages.map((m) => m.ruleId ?? (m.fatal ? 'erro de parse' : 'eslint')))]
    result.violations.push({ rule: 'G2', file, detail: rules.join(', ') })
    for (const m of f.messages) {
      result.details.push(`${file}:${m.line ?? 0}:${m.column ?? 0} ${m.severity === 2 ? 'erro' : 'aviso'} ${m.ruleId ?? ''} ${m.message}`.replace(/\s+/g, ' '))
    }
  }
  if (res.code !== 0 && result.violations.length === 0) result.errors.push(`eslint saiu com código ${res.code}: ${tail(res.stderr)}`)
  // Cobertura: nenhum arquivo de api/src ou web/src pode ter ficado fora do lint.
  const missing = [...listFiles('api/src', SRC_EXTS), ...listFiles('web/src', SRC_EXTS)].filter((f) => !linted.has(f))
  if (missing.length) result.errors.push(`eslint não analisou arquivos de src (config ignora?): ${missing.join(', ')}`)
  return result
}

async function checkVitest() {
  const result = { violations: [], errors: [], details: [] }
  const vitest = binOf(API, 'vitest')
  if (!vitest) return { ...result, errors: [missingTool('vitest', 'api')] }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-gates-'))
  const out = path.join(tmp, 'vitest.json')
  try {
    const res = await run(process.execPath, [vitest, 'run', '--reporter=json', `--outputFile=${out}`], { cwd: API })
    const data = fs.existsSync(out) ? parseJson(fs.readFileSync(out, 'utf8')) : undefined
    if (!data || !Array.isArray(data.testResults)) {
      result.errors.push(`vitest (código ${res.code}) não gerou o relatório JSON: ${tail(res.stderr || res.stdout)}`)
      return result
    }
    const ran = new Set()
    for (const t of data.testResults) {
      const file = relRoot(t.name)
      ran.add(file)
      const failed = (t.assertionResults || []).filter((a) => a.status === 'failed')
      if (t.status === 'failed' || failed.length) {
        const why = failed.length ? `${failed.length} teste(s) falhando` : 'arquivo não carregou'
        result.violations.push({ rule: 'G3', file, detail: why })
        for (const a of failed) {
          result.details.push(`${file} ✗ ${a.fullName}: ${(a.failureMessages || [])[0]?.split('\n')[0] ?? ''}`)
        }
        if (!failed.length) result.details.push(`${file}: ${(t.message || '').split('\n')[0]}`)
      }
    }
    // Cobertura: todo api/src/**/*.test.ts precisa ter rodado.
    for (const f of listFiles('api/src', ['.test.ts'])) {
      if (!ran.has(f)) {
        result.violations.push({ rule: 'G3', file: f, detail: 'não executado pelo vitest' })
        result.details.push(`${f}: não apareceu no relatório do vitest (config de api/ deixa de fora?)`)
      }
    }
    if (res.code !== 0 && result.violations.length === 0) {
      // Falhou sem arquivo falho no relatório (ex.: erro não tratado que escapa
      // do teste, num setTimeout): roda cada arquivo sozinho para achar o culpado.
      const isolated = await Promise.all(
        [...ran].sort().map(async (f) => ({ f, r: await run(process.execPath, [vitest, 'run', toPosix(path.relative(API, path.join(ROOT, f)))], { cwd: API }) })),
      )
      for (const { f, r } of isolated) {
        if (r.code === 0) continue
        result.violations.push({ rule: 'G3', file: f, detail: 'erro não tratado' })
        const msg = (r.stdout + '\n' + r.stderr).split(/\r?\n/).find((l) => /^\s*\w*Error: /.test(l)) ?? ''
        result.details.push(`${f}: vitest falha ao rodar este arquivo sozinho (erro fora de um teste) ${msg.trim()}`.trim())
      }
    }
    if (res.code !== 0 && result.violations.length === 0) {
      result.errors.push(`vitest saiu com código ${res.code}: ${tail(res.stderr || res.stdout)}`)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  return result
}

async function checkDepcruise() {
  const result = { violations: [], errors: [], details: [] }
  const bin = binOf(ROOT, 'dependency-cruiser', 'depcruise')
  if (!bin) return { ...result, errors: [missingTool('dependency-cruiser', '.')] }
  const res = await run(process.execPath, [bin, 'api', 'web', '--config', '.dependency-cruiser.cjs', '--output-type', 'json', '--no-progress'])
  const data = parseJson(res.stdout)
  if (!data || !data.summary || !Array.isArray(data.modules)) {
    result.errors.push(`dependency-cruiser (código ${res.code}): ${tail(res.stderr || res.stdout)}`)
    return result
  }
  const ruleId = (name) => (name.match(/^(G\d+)-/) || [])[1]
  const add = (rule, file, detail, info) => {
    result.violations.push({ rule, file, detail })
    result.details.push(info)
  }
  for (const v of data.summary.violations || []) {
    const id = ruleId(v.rule.name)
    if (!id) {
      result.errors.push(`regra do dependency-cruiser sem ID G<n>: ${v.rule.name}`)
      continue
    }
    if (v.cycle && v.cycle.length) {
      const names = [v.from, ...v.cycle.map((c) => (typeof c === 'string' ? c : c.name))]
      const cycle = [...new Set(names)]
      const text = `ciclo: ${[...cycle, cycle[0]].join(' -> ')}`
      for (const f of cycle) result.violations.push({ rule: id, file: f, detail: text })
      result.details.push(`[${v.rule.name}] ${text}`)
    } else {
      add(id, v.from, `importa ${v.to}`, `[${v.rule.name}] ${v.from} -> ${v.to}`)
    }
  }
  // Import relativo que não resolve (o alvo não existe): o dependency-cruiser só
  // vê o texto do import. Normaliza o caminho e reaplica as regras de caminho.
  let rules = []
  try {
    rules = requireRoot('./.dependency-cruiser.cjs').forbidden.filter((r) => !r.to?.circular)
  } catch (err) {
    result.errors.push(`não foi possível ler .dependency-cruiser.cjs: ${err.message}`)
  }
  const matches = (re, s) => re === undefined || new RegExp(re).test(s)
  const matchesNot = (re, s) => re === undefined || !new RegExp(re).test(s)
  for (const m of data.modules) {
    for (const d of m.dependencies || []) {
      if (!d.couldNotResolve || !d.module.startsWith('.')) continue
      const target = toPosix(path.posix.normalize(path.posix.join(path.posix.dirname(m.source), d.module)))
      for (const r of rules) {
        const from = r.from || {}
        const to = r.to || {}
        if (matches(from.path, m.source) && matchesNot(from.pathNot, m.source) && to.path !== undefined && matches(to.path, target) && matchesNot(to.pathNot, target)) {
          add(ruleId(r.name), m.source, `importa ${d.module} (não resolvido)`, `[${r.name}] ${m.source} -> ${d.module} (não resolvido: ${target})`)
        }
      }
    }
  }
  // Cobertura: todo arquivo de api/src e web/src precisa estar no grafo.
  const seen = new Set(data.modules.map((m) => m.source))
  const missing = [...listFiles('api/src', SRC_EXTS), ...listFiles('web/src', SRC_EXTS)].filter((f) => !f.endsWith('.d.ts') && !seen.has(f))
  if (missing.length) result.errors.push(`dependency-cruiser não analisou arquivos de src (exclude?): ${missing.join(', ')}`)
  return result
}

async function checkScript(script, mapFn) {
  const result = { violations: [], errors: [], details: [] }
  const res = await run(process.execPath, [path.join(ROOT, 'scripts', 'gates', script)])
  const data = parseJson(res.stdout)
  if (res.code !== 0 || !data || !Array.isArray(data.violations)) {
    result.errors.push(`${script} (código ${res.code}): ${tail(res.stderr || res.stdout)}`)
    return result
  }
  for (const v of data.violations) mapFn(v, result)
  return result
}

// Guarda do knip.json. O knip não lista o que analisou, então uma config que
// estreita a análise desligaria a G10 sem aviso. Só passa a config com as
// chaves conhecidas, sem `ignore*`, sem tirar tipo de problema da G10 (por
// `include`, `exclude` ou `rules`), com `entry` exatamente igual à lista abaixo
// (um glob largo como `src/**` tornaria todo arquivo "usado") e `project`
// cobrindo src/** sem negação. Mudou uma entrada de propósito? Atualize aqui.
const KNIP_ENTRIES = {
  api: [
    'src/main.ts',
    'src/jobs/triage-worker.ts',
    'prisma/seed.ts',
    'src/**/*.test.ts',
    'test/**/*.{ts,mts,js,mjs}',
    '*.config.{ts,mts,cts,js,mjs,cjs}',
  ],
  web: ['src/main.tsx', 'index.html', '*.config.{ts,mts,cts,js,mjs,cjs}'],
}
// Tipos de problema da G10 (o `dependencies` do include cobre também
// devDependencies e optionalPeerDependencies).
const KNIP_G10_INCLUDE = ['files', 'dependencies', 'exports', 'nsExports', 'types', 'nsTypes', 'enumMembers', 'duplicates']
const KNIP_G10_TYPES = [...KNIP_G10_INCLUDE, 'devDependencies', 'optionalPeerDependencies']

function knipConfigProblems() {
  const out = []
  const file = path.join(ROOT, 'knip.json')
  if (!fs.existsSync(file)) return ['knip.json ausente']
  const cfg = parseJson(fs.readFileSync(file, 'utf8'))
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return ['knip.json não é um objeto JSON válido']
  const list = (v) => [].concat(v ?? [])
  for (const k of Object.keys(cfg)) {
    if (/^ignore/i.test(k)) out.push(`knip.json não pode usar ${k}`)
    else if (!['$schema', 'include', 'exclude', 'rules', 'workspaces'].includes(k)) out.push(`knip.json: chave ${k} não permitida pela guarda`)
  }
  if (cfg.include !== undefined) {
    const missing = KNIP_G10_INCLUDE.filter((t) => !list(cfg.include).includes(t))
    if (missing.length) out.push(`knip.json: include tira da análise ${missing.join(', ')}`)
  }
  const excluded = list(cfg.exclude).filter((t) => KNIP_G10_TYPES.includes(t))
  if (excluded.length) out.push(`knip.json: exclude tira da análise ${excluded.join(', ')}`)
  for (const [t, level] of Object.entries(cfg.rules || {})) {
    if (KNIP_G10_TYPES.includes(t) && level !== 'error') out.push(`knip.json: rules.${t} = ${JSON.stringify(level)} desliga a G10`)
  }
  const wsNames = Object.keys(cfg.workspaces || {})
  for (const ws of wsNames) if (!(ws in KNIP_ENTRIES)) out.push(`knip.json: workspace ${ws} não permitido pela guarda`)
  for (const [ws, expected] of Object.entries(KNIP_ENTRIES)) {
    const w = cfg.workspaces?.[ws]
    if (!w || typeof w !== 'object') {
      out.push(`knip.json: falta workspaces.${ws}`)
      continue
    }
    for (const k of Object.keys(w)) {
      if (/^ignore/i.test(k)) out.push(`knip.json não pode usar workspaces.${ws}.${k}`)
      else if (!['entry', 'project'].includes(k)) out.push(`knip.json: chave workspaces.${ws}.${k} não permitida pela guarda`)
    }
    const entry = list(w.entry)
    const extra = entry.filter((g) => !expected.includes(g))
    const lacking = expected.filter((g) => !entry.includes(g))
    if (extra.length) out.push(`knip.json: workspaces.${ws}.entry tem entrada fora da lista do gates.mjs: ${extra.join(', ')}`)
    if (lacking.length) out.push(`knip.json: workspaces.${ws}.entry sem ${lacking.join(', ')}`)
    const project = list(w.project)
    if (!project.some((g) => /^src\/\*\*\/\*\./.test(g) && /tsx?/.test(g))) out.push(`knip.json: workspaces.${ws}.project precisa cobrir src/**`)
    const negated = project.filter((g) => String(g).startsWith('!'))
    if (negated.length) out.push(`knip.json: workspaces.${ws}.project não pode ter negação: ${negated.join(', ')}`)
  }
  return out
}

async function checkKnip() {
  const reasons = knipConfigProblems()
  const result = { violations: [], errors: [...reasons], details: [], reasons }
  const bin = binOf(ROOT, 'knip')
  if (!bin) return { ...result, errors: [...result.errors, missingTool('knip', '.')] }
  const res = await run(process.execPath, [bin, '--config', 'knip.json', '--no-progress', '--no-config-hints', '--reporter', 'json', '--workspace', 'api', '--workspace', 'web'])
  const data = parseJson(res.stdout)
  if (res.code > 1 || !data || !Array.isArray(data.issues)) {
    result.errors.push(`knip (código ${res.code}): ${tail(res.stderr || res.stdout)}`)
    return result
  }
  const depTypes = ['dependencies', 'devDependencies', 'optionalPeerDependencies']
  const exportTypes = ['exports', 'nsExports', 'types', 'nsTypes', 'enumMembers', 'duplicates']
  for (const issue of data.issues) {
    const file = issue.file
    if (!/^(api|web)\//.test(file)) continue // só as pastas da regra
    for (const f of issue.files || []) {
      result.violations.push({ rule: 'G10', file: f.name || file, key: '', detail: 'arquivo sem uso' })
      result.details.push(`${f.name || file}: arquivo sem uso (nenhuma entrada chega nele)`)
    }
    for (const t of depTypes) {
      for (const d of issue[t] || []) {
        result.violations.push({ rule: 'G10', file, key: d.name, detail: `${d.name} — ${t} sem uso` })
        result.details.push(`${file}: ${t} "${d.name}" declarada e sem uso`)
      }
    }
    for (const t of exportTypes) {
      for (const e of issue[t] || []) {
        const name = Array.isArray(e) ? e.map((x) => x.name).join('|') : e.name
        result.violations.push({ rule: 'G10', file, key: name, detail: `${name} — ${t === 'duplicates' ? 'export duplicado' : 'export sem uso'}` })
        result.details.push(`${file}:${e.line ?? ''} ${t}: ${name}`)
      }
    }
  }
  if (res.code === 1 && result.violations.length === 0) result.errors.push(`knip saiu com código 1 sem problemas em api/ ou web/: ${tail(res.stderr || res.stdout)}`)
  return result
}

// ---------------------------------------------------------------------------
// Orquestração
// ---------------------------------------------------------------------------

const CHECKS = [
  { name: 'tsc (api)', tool: 'tsc', rules: ['G1'], fn: () => checkTsc('api', API) },
  { name: 'tsc (web)', tool: 'tsc', rules: ['G1'], fn: () => checkTsc('web', WEB) },
  { name: 'eslint', tool: 'eslint', rules: ['G2'], fn: checkEslint },
  { name: 'vitest (api)', tool: 'vitest', rules: ['G3'], fn: checkVitest },
  { name: 'dependency-cruiser', tool: 'dependency-cruiser', rules: ['G4', 'G6', 'G7', 'G8', 'G9', 'G12'], fn: checkDepcruise },
  {
    name: 'g5-env',
    tool: 'g5-env',
    rules: ['G5'],
    fn: () =>
      checkScript('g5-env.mjs', (v, r) => {
        r.violations.push({ rule: 'G5', file: v.file, detail: `${v.detail} (linha ${v.line})` })
        r.details.push(`${v.file}:${v.line} ${v.detail}`)
      }),
  },
  { name: 'knip', tool: 'knip', rules: ['G10'], fn: checkKnip },
  {
    name: 'g10-tipos',
    tool: 'g10-tipos',
    rules: ['G10'],
    fn: () =>
      checkScript('g10-tipos.mjs', (v, r) => {
        r.violations.push({ rule: 'G10', file: v.file, key: v.name, detail: `${v.name} — export de ${v.kind} sem uso` })
        r.details.push(`${v.file}:${v.line} ${v.kind} ${v.name} exportado e nunca importado`)
      }),
  },
  {
    name: 'g11-enderecos',
    tool: 'g11-enderecos',
    rules: ['G11'],
    fn: () =>
      checkScript('g11-enderecos.mjs', (v, r) => {
        r.violations.push({ rule: 'G11', file: v.file, detail: `${v.detail} (linha ${v.line})` })
        r.details.push(`${v.file}:${v.line} ${v.detail}`)
      }),
  },
  {
    name: 'g13-docs',
    tool: 'g13-docs',
    rules: ['G13'],
    fn: () =>
      checkScript('g13-docs.mjs', (v, r) => {
        r.violations.push({ rule: 'G13', file: v.file, detail: `${v.detail} (linha ${v.line})` })
        r.details.push(`${v.file}:${v.line} ${v.detail}`)
      }),
  },
]

async function main() {
  const { only } = parseArgs(process.argv.slice(2))
  const started = Date.now()
  prepare()
  const selected = CHECKS.filter((c) => c.rules.some((r) => only.has(r)))
  console.log(`Gates do Balcão: ${selected.map((c) => c.name).join(', ')}${only.size < ALL_RULES.length ? ` (--only ${[...only].join(',')})` : ''}`)

  const outcomes = await Promise.all(
    selected.map(async (c) => {
      const t0 = Date.now()
      let r
      try {
        r = await c.fn()
      } catch (err) {
        r = { violations: [], errors: [`exceção no gates.mjs: ${err.stack || err}`], details: [] }
      }
      r.violations = r.violations.filter((v) => only.has(v.rule))
      return { check: c, ...r, ms: Date.now() - t0 }
    }),
  )

  // Resumo e detalhes por verificação
  console.log('\nResumo:')
  for (const o of outcomes) {
    const status = o.errors.length ? 'ERRO' : o.violations.length ? 'falhou' : 'ok'
    const count = o.errors.length ? `${o.errors.length} erro(s) de execução` : `${o.violations.length} violação(ões)`
    console.log(`  [${status.padEnd(6)}] ${o.check.rules.join(' ').padEnd(20)} ${o.check.name.padEnd(20)} ${count}  (${(o.ms / 1000).toFixed(1)}s)`)
  }
  for (const o of outcomes) {
    if (!o.errors.length && !o.details.length) continue
    console.log(`\n--- ${o.check.name}`)
    for (const e of o.errors) console.log(`  erro de execução: ${e}`)
    const max = 60
    for (const d of o.details.slice(0, max)) console.log(`  ${d}`)
    if (o.details.length > max) console.log(`  ... mais ${o.details.length - max} linha(s)`)
  }

  // Lista final: uma linha por violação, deduplicada por (regra, arquivo[, chave]).
  const byKey = new Map()
  for (const o of outcomes) {
    for (const v of o.violations) {
      const key = `${v.rule}\0${v.file}\0${v.key ?? ''}`
      const prev = byKey.get(key)
      if (!prev) byKey.set(key, { ...v, details: [v.detail] })
      else if (!prev.details.includes(v.detail)) prev.details.push(v.detail)
    }
    for (const rule of o.errors.length ? o.check.rules.filter((r) => only.has(r)) : []) {
      const key = `${rule}\0${o.check.tool}: erro de execução\0`
      // `reasons`: motivo curto de uma linha (ex.: guarda de config), vai na lista final.
      if (!byKey.has(key)) byKey.set(key, { rule, file: `${o.check.tool}: erro de execução`, details: [...(o.reasons || [])] })
    }
  }
  const lines = [...byKey.values()]
    .sort((a, b) => ruleNum(a.rule) - ruleNum(b.rule) || a.file.localeCompare(b.file) || (a.key ?? '').localeCompare(b.key ?? ''))
    .map((v) => {
      const extra = v.key ? ` ${v.key}` : ''
      const detail = v.key ? v.details[0].replace(new RegExp(`^${v.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} — `), '') : v.details.slice(0, 2).join('; ') + (v.details.length > 2 ? `; +${v.details.length - 2}` : '')
      return `${v.rule} ${v.file}${extra}${detail ? ` — ${detail}` : ''}`
    })

  const secs = ((Date.now() - started) / 1000).toFixed(1)
  if (lines.length === 0) {
    console.log(`\nGates OK: nenhuma violação (${secs}s).`)
    process.exit(0)
  }
  const rulesHit = [...new Set([...byKey.values()].map((v) => v.rule))].sort((a, b) => ruleNum(a) - ruleNum(b))
  console.log(`\nViolações (${lines.length}; regras ${rulesHit.join(' ')}):`)
  for (const l of lines) console.log(l)
  console.log(`\nGates FALHARAM (${secs}s).`)
  process.exit(1)
}

main().catch((err) => {
  console.error(`gates.mjs: erro inesperado: ${err.stack || err}`)
  for (const rule of ALL_RULES) console.log(`${rule} gates.mjs: erro de execução`)
  process.exit(2)
})
