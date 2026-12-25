import { defineConfig } from 'drizzle-kit';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required database setting ${name}`);
  return value;
}

const database = required('DB_TEST_DATABASE');
if (database !== 'job_scout_test') {
  throw new Error('DB_TEST_DATABASE must be job_scout_test');
}

export default defineConfig({
  dialect: 'mysql',
  schema: './src/database/schema.ts',
  out: './drizzle',
  dbCredentials: {
    host: required('DB_TEST_HOST'),
    port: Number(required('DB_TEST_PORT')),
    user: required('DB_TEST_USER'),
    password: process.env.DB_TEST_PASSWORD ?? '',
    database,
  },
});
