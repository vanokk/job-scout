import { Injectable, NotFoundException } from '@nestjs/common';
import { SEARCH_RESULTS_PAGE_SIZE, ScanErrorCodeSchema } from '@job-scout/shared';
import type {
  ScanJob,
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
type TaskRow = RowDataPacket & { matched_count: number; error_code: string | null };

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

    return {
      isFixtureMode: isDouFixtureMode(),
      latestScan: await this.readLatestScan(connection, userId),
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

  private async readLatestScan(connection: PoolConnection, userId: string) {
    const [[job]] = await connection.execute<(RowDataPacket & ScanJob)[]>(
      'SELECT id, status FROM scan_jobs WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      [userId],
    );
    if (!job) return null;
    const [tasks] = await connection.execute<TaskRow[]>(
      'SELECT matched_count, error_code FROM scan_tasks WHERE scan_job_id = ? ORDER BY id',
      [job.id],
    );
    const error = tasks.find(({ error_code }) => error_code !== null)?.error_code;
    return {
      id: job.id,
      status: job.status,
      matchedCount: tasks.reduce((sum, task) => sum + task.matched_count, 0),
      errorCode: ScanErrorCodeSchema.safeParse(error).data ?? null,
    };
  }
}

function serializeTracking({ id, status, note, appliedAt }: VacancyTrackingRow): VacancyTracking {
  return { id, status, note, appliedAt: appliedAt?.toISOString() ?? null };
}
