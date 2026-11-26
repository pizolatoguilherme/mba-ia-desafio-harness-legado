// Estado da cópia em .balcao/state.json: portas, pids, hashes de config e URLs.
import fs from 'node:fs'

export function readState(ctx) {
  try {
    const state = JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8'))
    // Estado copiado de outra pasta (ex.: cp -r) não vale para esta cópia.
    if (state.root !== ctx.root) return { ports: state.ports || {} }
    return state
  } catch {
    return {}
  }
}

export function writeState(ctx, state) {
  fs.mkdirSync(ctx.stateDir, { recursive: true })
  const tmp = `${ctx.stateFile}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ ...state, root: ctx.root, id: ctx.id, project: ctx.project, updatedAt: new Date().toISOString() }, null, 2) + '\n')
  fs.renameSync(tmp, ctx.stateFile)
}
