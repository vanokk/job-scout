import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages}/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'apps/api/test/**/*.integration.test.ts'],
  },
});
