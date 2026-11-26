// Espera por endpoints HTTP.
import { isAlive } from './proc.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function probe(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: res.status, json }
  } catch {
    return null
  }
}

// Espera `check(resposta)` ser verdadeiro. Falha cedo se o processo morrer.
export async function waitFor(url, { check, timeoutMs, pid }) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const res = await probe(url)
    if (res && check(res)) return true
    if (pid && !isAlive(pid)) return false
    await sleep(500)
  }
  return false
}

export const apiHealthy = (res) => res.status === 200 && res.json?.db === 'ok'
export const answers = (res) => res.status > 0
