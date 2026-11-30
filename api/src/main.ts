import { env } from './config/env'
import { services } from './composition'
import { createApp } from './http/app'

createApp(services).listen(env.port, () => {
  console.log(`API rodando em ${env.localUrl}`)
})
