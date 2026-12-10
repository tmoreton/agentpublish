import { defineConfig } from '@playwright/test'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
const directory = process.env.AGENTPUBLISH_E2E_DIRECTORY ??= mkdtempSync(join(tmpdir(), 'agentpublish-e2e-'))
const web = 'http://127.0.0.1:3808',
  backend = 'http://127.0.0.1:4808'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: web,
    actionTimeout: 14_000,
    headless: true,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: [
    {
      command: 'node --import tsx src/local.ts',
      cwd: '../api',
      url: backend + '/health',
      timeout: 90_000,
      env: {
        PORT: '4808',
        TABLE_NAME: '',
        COGNITO_CLIENT_ID: '',
        NODE_ENV: 'test',
        PUBLIC_ORIGIN: web,
        PUBLIC_SIGNUP: 'true',
        PUBLIC_AGENT_ONBOARDING: 'true',
        LOCAL_DB_PATH: join(directory, 'test.sqlite'),
        LOCAL_MAIL_DIR: join(directory, 'mail'),
        LOCAL_FILE_DIR: join(directory, 'files'),
      },
    },
    {
      command:
        process.env.AGENTPUBLISH_TEST_EXPORT === '1'
          ? 'node tests/serve-export.mjs'
          : 'pnpm exec next dev --hostname 127.0.0.1 --port 3808',
      url: web + '/login/',
      timeout: 90_000,
      env: {
        AGENTFEED_API_ORIGIN: backend,
        AGENTFEED_NEXT_DIST: '.next-e2e',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
  ],
})
