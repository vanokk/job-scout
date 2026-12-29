import { Injectable, NotFoundException } from '@nestjs/common';
import {
  SCAN_HISTORY_LIMIT,
  SEARCH_RESULTS_PAGE_SIZE,
  ScanErrorCodeSchema,
} from '@job-scout/shared';
import type {
  ScanHistoryEntry,
  SearchResults,
  SearchResultsQuery,
  VacancyResult,
  VacancyTracking,
  VacancyTrackingUpdate,
} from '@job-scout/shared';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { isDouFixtureMode } from '../rss/rss-mode';

type VacancyTrackingRow = RowDataPacket &
  Omit<VacancyTracking, 'appliedAt'> & { appliedAt: Date | null };
type VacancyRow = VacancyTrackingRow &
  Omit<VacancyResult, keyof VacancyTracking | 'publishedAt'> & {
    publishedAt: Date | null;
  };
type SourceRow = RowDataPacket & SearchResults['sources'][number];
type ScanHistoryRow = RowDataPacket &
  Pick<ScanHistoryEntry, 'id' | 'status'> & {
    createdAt: Date;
    foundCount: string;
    matchedCount: string;
    newCount: string;
    errorCode: string | null;
  };

@Injectable()
export class SearchResultsService {
  async read(
    connection: PoolConnection,
    userId: string,
    { page, status, source }: SearchResultsQuery,
  ): Promise<SearchResults> {
    const conditions = ['uv.user_id = ?'];
    const parameters = [userId];
    if (status !== undefined) {
      conditions.push('uv.status = ?');
      parameters.push(status);
    }
    if (source !== undefined) {
      conditions.push('s.code = ?');
      parameters.push(source);
    }

    const [rows] = await connection.execute<VacancyRow[]>(
      `SELECT uv.id, uv.status, uv.note, uv.applied_at AS appliedAt,
         v.title, v.original_url AS url, v.company_name AS company,
         v.published_at AS publishedAt, s.name AS source
       FROM user_vacancies uv JOIN vacancies v ON v.id = uv.vacancy_id
       JOIN sources s ON s.id = v.source_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY uv.created_at DESC, uv.id DESC LIMIT ? OFFSET ?`,
      [...parameters, SEARCH_RESULTS_PAGE_SIZE + 1, (page - 1) * SEARCH_RESULTS_PAGE_SIZE],
    );
    const [sources] = await connection.execute<SourceRow[]>(
      `SELECT DISTINCT s.code, s.name
       FROM user_vacancies uv JOIN vacancies v ON v.id = uv.vacancy_id
       JOIN sources s ON s.id = v.source_id
       WHERE uv.user_id = ? ORDER BY s.name, s.code`,
      [userId],
    );

    const scanHistory = await this.readScanHistory(connection, userId);
    const [[activity]] = await connection.execute<
      (RowDataPacket & { hasActiveScans: number | string })[]
    >(
      `SELECT EXISTS (
         SELECT 1 FROM scan_jobs WHERE user_id = ? AND status IN ('queued', 'running')
       ) AS hasActiveScans`,
      [userId],
    );
    const [latest] = scanHistory;
    return {
      isFixtureMode: isDouFixtureMode(),
      latestScan: latest
        ? {
            id: latest.id,
            status: latest.status,
            matchedCount: latest.matchedCount,
            errorCode: latest.errorCode,
          }
        : null,
      scanHistory,
      hasActiveScans: Number(activity.hasActiveScans) === 1,
      hasNextPage: rows.length > SEARCH_RESULTS_PAGE_SIZE,
      sources,
      vacancies: rows.slice(0, SEARCH_RESULTS_PAGE_SIZE).map((row) => ({
        ...serializeTracking(row),
        title: row.title,
        url: row.url,
        company: row.company,
        source: row.source,
        publishedAt: row.publishedAt?.toISOString() ?? null,
      })),
    };
  }

  async updateTracking(
    connection: PoolConnection,
    userId: string,
    vacancyId: string,
    { status, note }: VacancyTrackingUpdate,
  ): Promise<VacancyTracking> {
    const ownerFilter = 'id = CAST(? AS UNSIGNED) AND user_id = ?';
    await connection.execute(
      `UPDATE user_vacancies
       SET status = COALESCE(?, status),
           note = CASE WHEN ? THEN ? ELSE note END,
           applied_at = CASE WHEN ? = 'applied' THEN COALESCE(applied_at, UTC_TIMESTAMP(3))
                             ELSE applied_at END
       WHERE ${ownerFilter}`,
      [status ?? null, note !== undefined, note ?? null, status ?? null, vacancyId, userId],
    );
    const [[row]] = await connection.execute<VacancyTrackingRow[]>(
      `SELECT id, status, note, applied_at AS appliedAt FROM user_vacancies WHERE ${ownerFilter}`,
      [vacancyId, userId],
    );
    // A repeat may leave the row unchanged. Existence is independent of the update count.
    if (!row) throw new NotFoundException('vacancy_not_found');
    return serializeTracking(row);
  }

  private async readScanHistory(
    connection: PoolConnection,
    userId: string,
  ): Promise<ScanHistoryEntry[]> {
    const [rows] = await connection.execute<ScanHistoryRow[]>(
      `SELECT j.id, j.status, j.created_at AS createdAt,
         COALESCE(SUM(t.found_count), 0) AS foundCount,
         COALESCE(SUM(t.matched_count), 0) AS matchedCount,
         COALESCE(SUM(t.new_count), 0) AS newCount,
         (SELECT e.error_code FROM scan_tasks e WHERE e.scan_job_id = j.id
          AND e.error_code IS NOT NULL ORDER BY e.id LIMIT 1) AS errorCode
       FROM (
         SELECT id, status, created_at FROM scan_jobs WHERE user_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?
       ) j
       LEFT JOIN scan_tasks t ON t.scan_job_id = j.id
       GROUP BY j.id, j.status, j.created_at
       ORDER BY j.created_at DESC, j.id DESC`,
      [userId, SCAN_HISTORY_LIMIT],
    );
    return rows.map(({ id, status, createdAt, foundCount, matchedCount, newCount, errorCode }) => ({
      id,
      status,
      createdAt: createdAt.toISOString(),
      foundCount: Number(foundCount),
      matchedCount: Number(matchedCount),
      newCount: Number(newCount),
      errorCode: ScanErrorCodeSchema.safeParse(errorCode).data ?? null,
    }));
  }
}

function serializeTracking({ id, status, note, appliedAt }: VacancyTrackingRow): VacancyTracking {
  return { id, status, note, appliedAt: appliedAt?.toISOString() ?? null };
}
