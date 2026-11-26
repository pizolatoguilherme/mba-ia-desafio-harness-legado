#!/usr/bin/env node
// npm run down: derruba só o que a subida DESTA cópia iniciou (processos do
// state.json e o projeto compose balcao-<id>). Idempotente.
//   npm run down -- --volumes   apaga também o volume do Postgres da cópia
import path from 'node:path'
import { getContext } from './lib/context.mjs'
import { readState, writeState } from './lib/state.mjs'
import { isOurs, killGroup } from './lib/proc.mjs'
import { compose, dockerAvailable } from './lib/docker.mjs'

const ctx = getContext()
const withVolumes = process.argv.slice(2).includes('--volumes')
const state = readState(ctx)
state.pids ||= {}
state.hashes ||= {}

const dirs = { api: ctx.apiDir, worker: ctx.apiDir, web: ctx.webDir }
const names = { web: 'front', worker: 'worker', api: 'API' }

async function main() {
  console.log(`Balcão: derrubando a cópia ${ctx.id}\n  pasta: ${ctx.root}\n`)
  let failed = false

  for (const name of ['web', 'worker', 'api']) {
    const pid = state.pids[name]
    if (pid && isOurs(pid, path.join(dirs[name], 'node_modules'))) {
      await killGroup(pid)
      console.log(`> ${names[name]} encerrado (pid ${pid})`)
    } else {
      console.log(`> ${names[name]}: nada no ar`)
    }
    delete state.pids[name]
    delete state.hashes[name]
  }
  if (state.root === ctx.root) writeState(ctx, state)

  const dockerErr = dockerAvailable()
  if (dockerErr) {
    console.log(`> banco: ${dockerErr}; nada a derrubar no Docker`)
  } else {
    const args = ['down', '--remove-orphans', ...(withVolumes ? ['--volumes'] : [])]
    const res = compose(ctx, state.ports?.db, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    if (res.status === 0) {
      console.log(`> banco: projeto ${ctx.project} derrubado${withVolumes ? ' (volume apagado)' : ' (volume mantido)'}`)
    } else {
      failed = true
      console.error(`> banco: docker compose down falhou\n${res.stderr}`)
    }
  }

  console.log(failed ? '\nTerminou com erro.' : '\nCópia derrubada.')
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(`ERRO: ${err.message}`)
  process.exit(1)
})
