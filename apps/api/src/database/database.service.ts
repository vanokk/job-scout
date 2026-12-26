import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPool } from 'mysql2/promise';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required database setting ${name}`);
  return value;
}

function createPoolOptions() {
  const isProduction = process.env.NODE_ENV === 'production';
  const prefix = isProduction ? 'DB' : 'DB_TEST';
  const database = required(`${prefix}_DATABASE`);
  if (!isProduction && database !== 'job_scout_test') {
    throw new Error('DB_TEST_DATABASE must be job_scout_test outside production');
  }
  const host = required(`${prefix}_HOST`);
  if (!isProduction && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('DB_TEST_HOST must point to this machine');
  }

  const port = Number(required(`${prefix}_PORT`));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${prefix}_PORT must be a valid TCP port`);
  }

  return {
    host,
    port,
    user: required(`${prefix}_USER`),
    password: process.env[`${prefix}_PASSWORD`] ?? '',
    database,
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectionLimit: 5,
  };
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool = createPool(createPoolOptions());

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
