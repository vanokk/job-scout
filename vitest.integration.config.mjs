import { defineConfig } from 'vitest/config';
import unitConfig from './vitest.config.mjs';

export default defineConfig({
  resolve: unitConfig.resolve,
  test: { include: ['test/integration/**/*.integration.test.ts'] },
});
