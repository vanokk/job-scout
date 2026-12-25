import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const host = '127.0.0.1';
const webPort = '3100';
const apiPort = '3101';
const baseURL = `http://${host}:${webPort}`;
// Workers inherit the key from the runner. Traces can record the value entered in the form.
const inboxKey = (process.env.PLAYWRIGHT_LOCAL_INBOX_KEY ??= randomBytes(32).toString('hex'));

export default defineConfig({
  testDir: './test/e2e',
  use: { baseURL },
  webServer: {
    command: 'npm run dev',
    env: {
      PORT: webPort,
      API_PORT: apiPort,
      API_BASE_URL: `http://${host}:${apiPort}`,
      AUTH_ALLOWED_ORIGIN: baseURL,
      AUTH_LOCAL_INBOX: 'true',
      AUTH_LOCAL_INBOX_KEY: inboxKey,
    },
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
  },
});
