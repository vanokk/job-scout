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
const host = required('DB_TEST_HOST');
if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
  throw new Error('DB_TEST_HOST must point to this machine');
}
const password = process.env.DB_TEST_PASSWORD;

export default defineConfig({
  dialect: 'mysql',
  schema: './src/database/schema.ts',
  out: './drizzle',
  dbCredentials: {
    host,
    port: Number(required('DB_TEST_PORT')),
    user: required('DB_TEST_USER'),
    ...(password ? { password } : {}),
    database,
  },
});
