import { z } from 'zod'

// Único lugar de api/src que lê process.env (G5).
//
// Pode ser importado sem banco (testes unitários): DATABASE_URL só é exigida
// por databaseUrl(), que é chamada por quem cria o PrismaClient.

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
})

const parsed = schema.parse(process.env)

const port = process.env.PORT || 4000

export const env = {
  nodeEnv: parsed.NODE_ENV,
  corsOrigin: parsed.CORS_ORIGIN,
  port,
  // Só para o log de subida: endereço fixo fica em config/ (G11).
  localUrl: `http://localhost:${port}`,
  jwtSecret: process.env.JWT_SECRET || 'dev-secret',
  uploadDir: process.env.UPLOAD_DIR || '/tmp/balcao/uploads',
  triageIntervalMs: Number(process.env.TRIAGE_INTERVAL_MS || 2000),
}

export function databaseUrl() {
  return z.string().min(1).parse(process.env.DATABASE_URL)
}

// AI_MODE e OPENAI_API_KEY são lidos a cada chamada, não no import.
export function aiMode(): 'openai' | 'fake' {
  return process.env.AI_MODE === 'openai' ? 'openai' : 'fake'
}

export function openaiApiKey() {
  return process.env.OPENAI_API_KEY
}
