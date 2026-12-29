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
  RSS_SOURCE_MODE:
    process.env.PLAYWRIGHT_BOTH_FIXTURES === '1'
      ? 'both_fixtures'
      : process.env.PLAYWRIGHT_DOU_FIXTURE === '1'
        ? 'dou_fixture'
        : '',
};
const webEnv = { PORT: webPort, API_BASE_URL: apiURL };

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
