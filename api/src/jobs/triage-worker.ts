import { env } from '../config/env'
import { triageService } from '../composition'

const interval = env.triageIntervalMs

async function loop() {
  try {
    await triageService.runOnce()
  } catch (err) {
    console.log('erro no worker', err)
  }
  setTimeout(loop, interval)
}

console.log(`worker de triagem rodando a cada ${interval}ms`)
loop()
