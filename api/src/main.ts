import { env } from './config/env'
import { services } from './composition'
import { createApp } from './http/app'

const port = env.port

createApp(services).listen(port, () => {
  console.log(`API rodando em http://localhost:${port}`)
})
