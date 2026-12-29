import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ScanJob } from '@job-scout/shared';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { hasDatabaseErrorCode } from '../database/retry-transaction';
import { localRssMode, sourcesForLocalRss } from '../rss/rss-mode';
import type { LocalRssMode } from '../rss/rss-mode';
import { createSearchProfileSnapshot } from '../search-profile/search-profile-snapshot';
import { SearchProfileService } from '../search-profile/search-profile.service';

export const SCAN_INTERVAL_SECONDS = 1;
export class ScanJobInsertConflict extends Error {}

type JobRow = RowDataPacket & { id: string; search_profile_id: string; status: ScanJob['status'] };
type SourceRow = RowDataPacket & { id: string; code: string };

@Injectable()
export class ScanJobsService {
  constructor(private readonly profiles: SearchProfileService) {}

  // The session transaction holds the exclusive user lock for the entire operation.
  async start(
    connection: PoolConnection,
    userId: string,
    profileId: string,
    key: Buffer,
  ): Promise<{ job: ScanJob; created: boolean }> {
    const existing = await this.findByKey(connection, userId, key);
    if (existing) {
      if (existing.search_profile_id !== profileId) {
        throw new ConflictException('idempotency_key_conflict');
      }
      return { job: { id: existing.id, status: existing.status }, created: false };
    }

    const profile = await this.profiles.findOwned(connection, userId, profileId);
    if (!profile) throw new NotFoundException('search_profile_not_found');
    const mode = localRssMode();
    const sources = await this.findEnabledSources(connection, profile.enabledSources, mode);
    if (sources.length === 0) throw new ConflictException('scan_sources_unavailable');
    await this.checkRateLimit(connection, userId);

    const snapshot = createSearchProfileSnapshot(
      { ...profile, enabledSources: sources.map((source) => source.code) },
      mode,
    );
    try {
      await connection.execute(
        `INSERT INTO scan_jobs (user_id, search_profile_id, idempotency_key, profile_snapshot,
           status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [userId, profileId, key, JSON.stringify(snapshot)],
      );
    } catch (error) {
      if (hasDatabaseErrorCode(error, 'ER_DUP_ENTRY')) throw new ScanJobInsertConflict();
      throw error;
    }

    const job = await this.findByKey(connection, userId, key);
    if (!job) throw new Error('Scan job was not saved');
    const rows = sources.map(
      () => "(?, ?, 'queued', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))",
    );
    await connection.execute(
      `INSERT INTO scan_tasks (scan_job_id, source_id, status, next_attempt_at, created_at, updated_at)
       VALUES ${rows.join(', ')}`,
      sources.flatMap(({ id }) => [job.id, id]),
    );
    return { job: { id: job.id, status: job.status }, created: true };
  }

  private async findByKey(connection: PoolConnection, userId: string, key: Buffer) {
    const [rows] = await connection.execute<JobRow[]>(
      'SELECT id, search_profile_id, status FROM scan_jobs WHERE user_id = ? AND idempotency_key = ?',
      [userId, key],
    );
    return rows[0];
  }

  private async findEnabledSources(
    connection: PoolConnection,
    codes: readonly string[],
    mode?: LocalRssMode,
  ) {
    if (mode) {
      const available: readonly string[] = sourcesForLocalRss(mode);
      codes = codes.filter((code) => available.includes(code));
    }
    if (codes.length === 0) return [];
    const [rows] = await connection.execute<SourceRow[]>(
      `SELECT id, code FROM sources WHERE code IN (${codes.map(() => '?').join(', ')}) AND enabled = ?
       ORDER BY id LOCK IN SHARE MODE`,
      [...codes, !mode],
    );
    return rows;
  }

  private async checkRateLimit(connection: PoolConnection, userId: string) {
    const [recent] = await connection.execute<RowDataPacket[]>(
      `SELECT id FROM scan_jobs WHERE user_id = ?
       AND created_at > UTC_TIMESTAMP(3) - INTERVAL ? SECOND LIMIT 1`,
      [userId, SCAN_INTERVAL_SECONDS],
    );
    if (recent.length) throw new HttpException('scan_rate_limited', HttpStatus.TOO_MANY_REQUESTS);
  }
}
