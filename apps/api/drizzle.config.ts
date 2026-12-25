import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'mysql',
  schema: './src/database/schema.ts',
  out: './drizzle',
  dbCredentials: {
    host: process.env.DB_HOST ?? process.env.DB_TEST_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? process.env.DB_TEST_PORT ?? 3306),
    user: process.env.DB_USER ?? process.env.DB_TEST_USER ?? '',
    password: process.env.DB_PASSWORD ?? process.env.DB_TEST_PASSWORD ?? '',
    database: process.env.DB_NAME ?? process.env.DB_TEST_DATABASE ?? 'job_scout_test',
  },
});
