// Descoberta de portas livres só com o módulo `net` (sem lsof/ss).
import net from 'node:net'

const UNAVAILABLE = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'])

function canBind(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.unref()
    srv.once('error', (err) => resolve(UNAVAILABLE.has(err.code))) // família ausente na máquina: não conta
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)))
  })
}

function somethingListens(port, host) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host })
    const done = (busy) => {
      sock.destroy()
      resolve(busy)
    }
    sock.setTimeout(400, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

// Livre = ninguém escuta nem em 127.0.0.1/::1 nem nos curingas, e nenhum
// container publica a porta (o Docker pode publicar em qualquer um deles).
export async function isPortFree(port, busy = new Set()) {
  if (busy.has(port)) return false
  for (const host of ['127.0.0.1', '0.0.0.0', '::1', '::']) {
    if (!(await canBind(port, host))) return false
  }
  for (const host of ['127.0.0.1', '::1']) {
    if (await somethingListens(port, host)) return false
  }
  return true
}

const SKIP = new Set([3000])

export async function pickPort(start, taken, busy) {
  for (let port = start; port < start + 500 && port < 65536; port++) {
    if (SKIP.has(port) || taken.has(port)) continue
    if (await isPortFree(port, busy)) return port
  }
  throw new Error(`nenhuma porta livre encontrada a partir de ${start}`)
}
