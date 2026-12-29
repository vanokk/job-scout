import { Injectable } from '@nestjs/common';
import { SearchProfileSchema } from '@job-scout/shared';
import type { SearchCriteria, SearchProfile } from '@job-scout/shared';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { DOU_SOURCE, localRssMode, sourcesForLocalRss } from '../rss/rss-mode';

const DEFAULT_PROFILE_NAME = 'Основной поиск';

type SearchProfileRow = RowDataPacket & {
  id: string;
  role: string | null;
  required_technologies: unknown;
  excluded_keywords: unknown;
  enabled_sources: unknown;
};

@Injectable()
export class SearchProfileService {
  // Use the connection holding the user's row lock until the transaction commits.
  async findActive(connection: PoolConnection, userId: string): Promise<SearchProfile | null> {
    const [rows] = await connection.execute<SearchProfileRow[]>(
      `SELECT id, role, required_technologies, excluded_keywords, enabled_sources
       FROM search_profiles WHERE user_id = ? AND archived_at IS NULL ORDER BY id LIMIT 1`,
      [userId],
    );
    const [row] = rows;
    return row ? parseProfileRow(row) : null;
  }

  async findOwned(connection: PoolConnection, userId: string, profileId: string) {
    const [rows] = await connection.execute<SearchProfileRow[]>(
      `SELECT id, role, required_technologies, excluded_keywords, enabled_sources
       FROM search_profiles WHERE user_id = ? AND id = ? AND archived_at IS NULL`,
      [userId, profileId],
    );
    const [row] = rows;
    return row ? parseProfileRow(row) : null;
  }

  async save(
    connection: PoolConnection,
    userId: string,
    criteria: SearchCriteria,
  ): Promise<SearchProfile> {
    const current = await this.findActive(connection, userId);
    const fields = [
      criteria.role || null,
      JSON.stringify(criteria.requiredTechnologies),
      JSON.stringify(criteria.excludedKeywords),
    ];
    if (current) {
      await connection.execute(
        `UPDATE search_profiles SET role = ?, required_technologies = ?, excluded_keywords = ?
         WHERE user_id = ? AND id = ? AND archived_at IS NULL`,
        [...fields, userId, current.id],
      );
      return { ...current, criteria };
    }

    const mode = localRssMode();
    const sources = mode ? sourcesForLocalRss(mode) : [DOU_SOURCE];
    await connection.execute(
      `INSERT INTO search_profiles (user_id, name, role, required_technologies, excluded_keywords,
        enabled_sources, levels, excluded_technologies, required_keywords, work_formats, regions)
       VALUES (?, ?, ?, ?, ?, ?, JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY())`,
      [userId, DEFAULT_PROFILE_NAME, ...fields, JSON.stringify(sources)],
    );
    const stored = await this.findActive(connection, userId);
    if (!stored) throw new Error('Search profile was not saved');
    return stored;
  }
}

function parseProfileRow(row: SearchProfileRow): SearchProfile {
  return SearchProfileSchema.parse({
    id: row.id,
    criteria: {
      role: row.role ?? '',
      requiredTechnologies: parseJsonColumn(row.required_technologies),
      excludedKeywords: parseJsonColumn(row.excluded_keywords),
    },
    enabledSources: parseJsonColumn(row.enabled_sources),
  });
}

function parseJsonColumn(value: unknown): unknown {
  // MariaDB exposes JSON columns as text. MySQL may already return a decoded value.
  return typeof value === 'string' ? JSON.parse(value) : value;
}
