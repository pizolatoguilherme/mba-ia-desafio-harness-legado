// Processos: execução síncrona com log, processos destacados (líderes de
// grupo) e encerramento do grupo inteiro.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

function groupAlive(pid) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

function commandOf(pid) {
  try {
    return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

// O pid só é desta cópia se está vivo e a linha de comando cita a pasta da
// cópia (os processos são iniciados pelo caminho absoluto do binário local).
export function isOurs(pid, marker) {
  if (!isAlive(pid)) return false
  const cmd = commandOf(pid)
  if (cmd === null) return true // sem `ps` utilizável: confia no pid vivo
  return cmd.includes(marker)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function killGroup(pid, graceMs = 5000) {
  if (!pid) return false
  const signal = (sig) => {
    try {
      process.kill(-pid, sig)
    } catch {
      try {
        process.kill(pid, sig)
      } catch {
        // já morreu
      }
    }
  }
  if (!groupAlive(pid) && !isAlive(pid)) return false
  signal('SIGTERM')
  const start = Date.now()
  while (Date.now() - start < graceMs) {
    if (!groupAlive(pid) && !isAlive(pid)) return true
    await sleep(100)
  }
  signal('SIGKILL')
  for (let i = 0; i < 30 && (groupAlive(pid) || isAlive(pid)); i++) await sleep(100)
  return true
}

export function spawnDetached({ cmd, args, cwd, env, logFile }) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  const fd = fs.openSync(logFile, 'w')
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', fd, fd] })
  child.on('error', (err) => fs.appendFileSync(logFile, `\n[balcao] falha ao iniciar: ${err.message}\n`))
  child.unref()
  fs.closeSync(fd)
  return child.pid
}

// Executa um comando até o fim, com a saída anexada ao log informado.
export function runLogged({ cmd, args, cwd, env, logFile, title }) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  fs.appendFileSync(logFile, `\n===== ${new Date().toISOString()} ${title}\n$ ${[cmd, ...args].join(' ')}\n`)
  const fd = fs.openSync(logFile, 'a')
  const res = spawnSync(cmd, args, { cwd, env, stdio: ['ignore', fd, fd] })
  fs.closeSync(fd)
  if (res.error) throw new Error(`${title}: ${res.error.message}`)
  if (res.status !== 0) throw new StepError(`${title} falhou (código ${res.status})`, logFile)
  return res
}

export class StepError extends Error {
  constructor(message, logFile) {
    super(message)
    this.logFile = logFile
  }
}

export function tail(file, lines = 30) {
  try {
    const all = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    return all.slice(-lines).join('\n')
  } catch {
    return '(log vazio)'
  }
}

// Caminho do script de um binário de pacote local (campo "bin" do package.json),
// executado com o mesmo Node que roda este script.
export function binScript(dir, pkg, name = pkg) {
  const pkgDir = path.join(dir, 'node_modules', pkg)
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const rel = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[name]
  return path.join(pkgDir, rel)
}

// npm a usar: o mesmo que chamou `npm run`, senão o do PATH.
export function npmCommand() {
  const execPath = process.env.npm_execpath
  if (execPath && /\.c?js$/.test(execPath) && /npm/.test(path.basename(execPath))) {
    return { cmd: process.execPath, prefix: [execPath] }
  }
  return { cmd: 'npm', prefix: [] }
}
