import { setTimeout as delay } from 'node:timers/promises';
import type { PoolConnection } from 'mysql2/promise';

const TRANSACTION_ATTEMPTS = 3;

export function hasDatabaseErrorCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  );
}

export async function retryLockConflict<T>(operation: () => Promise<T>): Promise<T> {
  for (let remaining = TRANSACTION_ATTEMPTS; ; remaining -= 1) {
    try {
      return await operation();
    } catch (error) {
      if (
        remaining === 1 ||
        !hasDatabaseErrorCode(error, 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT')
      ) {
        throw error;
      }
      await delay(10 + Math.random() * 20);
    }
  }
}

export function scanTransaction<T>(
  connection: Pick<PoolConnection, 'beginTransaction' | 'commit' | 'rollback' | 'destroy'>,
  operation: () => Promise<T>,
) {
  return retryLockConflict(async () => {
    await connection.beginTransaction();
    try {
      const result = await operation();
      await connection.commit();
      return result;
    } catch (error) {
      // A lock timeout need not roll back earlier statements in MariaDB.
      await connection.rollback().catch((rollbackError: unknown) => {
        connection.destroy();
        throw rollbackError;
      });
      throw error;
    }
  });
}
