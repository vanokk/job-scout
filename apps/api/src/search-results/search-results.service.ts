import { Injectable } from '@nestjs/common';
import { SEARCH_RESULTS_PAGE_SIZE, ScanErrorCodeSchema } from '@job-scout/shared';
import type { ScanJob, SearchResults, SearchResultsQuery, VacancyResult } from '@job-scout/shared';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { isDouFixtureMode } from '../rss/rss-mode';

type VacancyRow = RowDataPacket &
  Omit<VacancyResult, 'publishedAt'> & {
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
      `SELECT uv.id, uv.status, v.title, v.original_url AS url, v.company_name AS company,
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
      vacancies: rows
        .slice(0, SEARCH_RESULTS_PAGE_SIZE)
        .map(({ id, status, title, url, company, publishedAt, source }) => ({
          id,
          status,
          title,
          url,
          company,
          source,
          publishedAt: publishedAt?.toISOString() ?? null,
        })),
    };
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
