import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPool } from 'mysql2/promise';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool = createPool({
    host: process.env.DB_HOST ?? process.env.DB_TEST_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? process.env.DB_TEST_PORT ?? 3306),
    user: process.env.DB_USER ?? process.env.DB_TEST_USER ?? '',
    password: process.env.DB_PASSWORD ?? process.env.DB_TEST_PASSWORD ?? '',
    database: process.env.DB_NAME ?? process.env.DB_TEST_DATABASE ?? 'job_scout_test',
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectionLimit: 5,
  });

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
