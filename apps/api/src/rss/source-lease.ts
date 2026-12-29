import { randomBytes } from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

import { databaseNow } from '../database/database-clock';
import { scanTransaction } from '../database/retry-transaction';
import { LEASE_MS } from '../scan-jobs/scan-worker-policy';
import { DOU_SOURCE } from './rss-mode';
import type { FixtureSource } from './rss-mode';

type SourceRow = RowDataPacket & {
  enabled: number;
  min_interval_seconds: number;
  next_allowed_at: Date | null;
  fetch_locked_until: Date | null;
  fetch_lease_token: Buffer | null;
};

type SourceLease = { token: Buffer; observedAt: Date };
type Reservation =
  | { kind: 'reserved'; lease: SourceLease }
  | { kind: 'deferred'; retryAt: Date }
  | { kind: 'disabled' };

export function reserveFixtureSource(
  connection: PoolConnection,
  sourceId: string,
  sourceCode: FixtureSource = DOU_SOURCE,
): Promise<Reservation> {
  return scanTransaction(connection, async () => {
    const source = await lockSource(connection, sourceId, sourceCode);
    if (!source || source.enabled) return { kind: 'disabled' };
    const now = await databaseNow(connection);
    const availableAt = Math.max(
      source.next_allowed_at?.getTime() ?? 0,
      source.fetch_locked_until?.getTime() ?? 0,
    );
    if (availableAt > now.getTime()) return { kind: 'deferred', retryAt: new Date(availableAt) };

    const token = randomBytes(16);
    await connection.execute(
      `UPDATE sources SET fetch_lease_token = ?, fetch_locked_until = ?, next_allowed_at = ?,
         updated_at = ? WHERE id = ?`,
      [
        token,
        new Date(now.getTime() + LEASE_MS),
        new Date(now.getTime() + source.min_interval_seconds * 1000),
        now,
        sourceId,
      ],
    );
    return { kind: 'reserved', lease: { token, observedAt: now } };
  });
}

export function acceptFixtureSource(
  connection: PoolConnection,
  sourceId: string,
  lease: SourceLease,
  sourceCode: FixtureSource = DOU_SOURCE,
): Promise<Date | undefined> {
  return scanTransaction(connection, async () => {
    const source = await lockSource(connection, sourceId, sourceCode);
    const fetchedAt = await databaseNow(connection);
    if (
      !source ||
      source.enabled ||
      !source.fetch_lease_token?.equals(lease.token) ||
      !source.fetch_locked_until ||
      source.fetch_locked_until <= fetchedAt
    ) {
      return;
    }
    const [write] = await connection.execute<ResultSetHeader>(
      `UPDATE sources SET last_fetched_at = ?, fetch_locked_until = NULL,
         fetch_lease_token = NULL, updated_at = ? WHERE id = ? AND enabled = FALSE
         AND fetch_lease_token = ? AND fetch_locked_until > UTC_TIMESTAMP(3)`,
      [fetchedAt, fetchedAt, sourceId, lease.token],
    );
    return write.affectedRows === 1 ? fetchedAt : undefined;
  });
}

export async function releaseFixtureSource(
  connection: PoolConnection,
  sourceId: string,
  lease: SourceLease,
): Promise<void> {
  await connection.execute(
    `UPDATE sources SET fetch_locked_until = NULL, fetch_lease_token = NULL,
       updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND fetch_lease_token = ?`,
    [sourceId, lease.token],
  );
}

async function lockSource(connection: PoolConnection, sourceId: string, sourceCode: FixtureSource) {
  const [rows] = await connection.execute<SourceRow[]>(
    `SELECT enabled, min_interval_seconds, next_allowed_at, fetch_locked_until, fetch_lease_token
     FROM sources WHERE id = ? AND code = ? FOR UPDATE WAIT 2`,
    [sourceId, sourceCode],
  );
  return rows[0];
}
