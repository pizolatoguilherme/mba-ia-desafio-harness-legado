// Docker compose com o projeto desta cópia (balcao-<id>).
import { spawnSync } from 'node:child_process'
import { baseEnv } from './context.mjs'

export function dockerAvailable() {
  const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore' })
  if (info.error || info.status !== 0) return 'o Docker não está disponível (o daemon está rodando?)'
  const compose = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' })
  if (compose.error || compose.status !== 0) return 'o `docker compose` (v2) não está disponível'
  return null
}

export function compose(ctx, dbPort, args, opts = {}) {
  return spawnSync('docker', ['compose', '-p', ctx.project, '-f', ctx.composeFile, ...args], {
    cwd: ctx.root,
    env: baseEnv({ BALCAO_DB_PORT: String(dbPort || 5432) }),
    encoding: 'utf8',
    ...opts,
  })
}

// Porta do host publicada pelo Postgres desta cópia, ou null se ele não está no ar.
export function ownDbPort(ctx) {
  const res = compose(ctx, null, ['port', 'db', '5432'], { stdio: ['ignore', 'pipe', 'ignore'] })
  if (res.status !== 0 || !res.stdout) return null
  const m = res.stdout.trim().split('\n')[0].match(/:(\d+)$/)
  return m ? Number(m[1]) : null
}

// Portas publicadas por qualquer container em execução.
export function dockerPublishedPorts() {
  const res = spawnSync('docker', ['ps', '--format', '{{.Ports}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const ports = new Set()
  if (res.status !== 0 || !res.stdout) return ports
  for (const m of res.stdout.matchAll(/:(\d+)(?:-(\d+))?->/g)) {
    const from = Number(m[1])
    const to = m[2] ? Number(m[2]) : from
    for (let p = from; p <= to && p - from < 1000; p++) ports.add(p)
  }
  return ports
}
