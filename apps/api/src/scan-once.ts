import 'reflect-metadata';

import { Logger } from '@nestjs/common';

import { DatabaseService } from './database/database.service';
import {
  createBothFixturesHandler,
  createFixtureHandler,
  createLiveRssHandler,
} from './rss/dou-fixture-handler';
import { BOTH_FIXTURES_MODE, LIVE_RSS_MODE, localRssMode } from './rss/rss-mode';
import { runScanPass } from './scan-jobs/scan-worker';
import { PASS_TIMEOUT_MS } from './scan-jobs/scan-worker-policy';

const logger = new Logger('ScanWorker');

async function scanOnce(): Promise<void> {
  const watchdog = setTimeout(() => {
    logger.error('Scan pass timed out. Outstanding leases will expire.');
    process.exit(1);
  }, PASS_TIMEOUT_MS);
  try {
    if (process.env.NODE_ENV === 'production')
      throw new Error('The local scan command requires a test DB');
    const database = new DatabaseService();
    try {
      const mode = localRssMode();
      const handler =
        mode === BOTH_FIXTURES_MODE
          ? createBothFixturesHandler(database.pool)
          : mode === LIVE_RSS_MODE
            ? createLiveRssHandler(database.pool)
            : mode && createFixtureHandler(database.pool, mode);
      const result = await runScanPass(database.pool, handler);
      if (result.busy) {
        logger.log('A scan pass already owns the worker lock.');
        return;
      }
      logger.log(`Queue steps: ${result.steps}.`);
      if (result.failures.length) {
        logger.error(`Scan task failures: ${result.failures.join(', ')}.`);
        process.exitCode = 1;
      }
    } finally {
      await database.onModuleDestroy();
    }
  } catch {
    logger.error('Scan pass failed. Verify local database configuration and availability.');
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
  }
}

void scanOnce();
