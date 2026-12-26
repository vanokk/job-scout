import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const host = '127.0.0.1';
const webPort = '3100';
const apiPort = '3101';
const baseURL = `http://${host}:${webPort}`;
const apiURL = `http://${host}:${apiPort}`;
const production = process.env.PLAYWRIGHT_PRODUCTION === '1';
// Workers inherit the key from the runner. Traces can record the value entered in the form.
const inboxKey = (process.env.PLAYWRIGHT_LOCAL_INBOX_KEY ??= randomBytes(32).toString('hex'));
const apiEnv = {
  API_PORT: apiPort,
  AUTH_ALLOWED_ORIGIN: baseURL,
  AUTH_LOCAL_INBOX: 'true',
  AUTH_LOCAL_INBOX_KEY: inboxKey,
};
const webEnv = { PORT: webPort, API_BASE_URL: apiURL };

// For next start, seed accounts through the test API without exposing the inbox in Next.js.
if (production) process.env.PLAYWRIGHT_LOCAL_INBOX_URL = `${apiURL}/auth/local-email`;

export default defineConfig({
  testDir: './test/e2e',
  // The local test DB user is limited to six concurrent connections.
  workers: 1,
  use: { baseURL },
  webServer: production
    ? [
        {
          command: 'node apps/api/dist/main.js',
          env: { ...apiEnv, NODE_ENV: 'development' },
          url: `${apiURL}/health`,
        },
        {
          command: 'npm run start -w @job-scout/web',
          env: webEnv,
          url: `${baseURL}/api/health`,
        },
      ]
    : {
        command: 'npm run dev',
        env: { ...apiEnv, ...webEnv },
        url: `${baseURL}/api/health`,
      },
});
