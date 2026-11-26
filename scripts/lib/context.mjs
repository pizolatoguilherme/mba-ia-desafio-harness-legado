// Identidade e caminhos desta cópia do Balcão (clone ou worktree).
// A identidade vem do caminho absoluto da raiz: duas cópias em pastas
// diferentes nunca compartilham projeto do compose, portas nem pastas.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const scriptsParent = path.resolve(import.meta.dirname, '..', '..')

function resolveRoot() {
  let top = null
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: scriptsParent,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    top = null
  }
  // Fora de um repositório Git (ex.: zip) ou com o projeto dentro de outro
  // repositório, a raiz é a pasta que contém scripts/.
  if (!top || !fs.existsSync(path.join(top, 'scripts', 'up.mjs'))) top = scriptsParent
  return fs.realpathSync(top)
}

function slug(text) {
  const s = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '')
  return s || 'copia'
}

export function getContext() {
  const root = resolveRoot()
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 6)
  const id = `${slug(path.basename(root))}-${hash}`
  const stateDir = path.join(root, '.balcao')
  return {
    root,
    id,
    project: `balcao-${id}`,
    apiDir: path.join(root, 'api'),
    webDir: path.join(root, 'web'),
    composeFile: path.join(root, 'docker-compose.yml'),
    stateDir,
    stateFile: path.join(stateDir, 'state.json'),
    logsDir: path.join(stateDir, 'logs'),
    uploadsDir: path.join(stateDir, 'uploads'),
    envFile: path.join(root, 'api', '.env'),
  }
}

export function isGitRepo(root) {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// Ambiente herdado sem as variáveis que o `npm run` injeta (npm_*), para que
// um `npm ci` filho não herde a configuração do pacote da raiz.
export function baseEnv(extra = {}, drop = []) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^npm_/i.test(k) || k === 'INIT_CWD') continue
    if (drop.includes(k)) continue
    env[k] = v
  }
  return { ...env, ...extra }
}
