import fs from 'node:fs'
import { defineConfig } from 'vitest/config'

// O .env é opcional: sem ele, vale o DATABASE_URL_TEST que já estiver no ambiente.
if (fs.existsSync('.env')) process.loadEnvFile('.env')

export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.DATABASE_URL_TEST || '',
    },
  },
})
