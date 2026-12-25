import { defineConfig } from '@playwright/test';

const host = '127.0.0.1';
const webPort = '3100';
const apiPort = '3101';
const baseURL = `http://${host}:${webPort}`;

export default defineConfig({
  testDir: './test/e2e',
  use: { baseURL },
  webServer: {
    command: 'npm run dev',
    env: { PORT: webPort, API_PORT: apiPort, API_BASE_URL: `http://${host}:${apiPort}` },
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
  },
});
