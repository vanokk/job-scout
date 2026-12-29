import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { hasDatabaseErrorCode } from '../database/retry-transaction';
import type { RssVacancy } from '../rss/parse-dou-feed';
import { DJINNI_SOURCE, DOU_SOURCE } from '../rss/rss-mode';
import { withActiveScanClaim } from './scan-queue';
import type { ScanClaim } from './scan-queue';

type ScanMatch = { vacancy: RssVacancy; matchesProfile: boolean };
export type PreparedScanResults = { matches: ScanMatch[]; observedAt: Date };

type VacancyRow = RowDataPacket & {
  id: string;
  source_id: string;
  external_id: string | null;
  normalized_url: string;
  last_seen_at: Date;
};

export class VacancyIdentityConflict extends Error {}
class LostScanLease extends Error {}

export async function saveScanResults(
  connection: PoolConnection,
  claim: ScanClaim,
  result: PreparedScanResults,
): Promise<boolean> {
  try {
    for (const match of result.matches) {
      const wasSaved = await withActiveScanClaim(connection, claim, async ({ job, now }) => {
        await saveSighting(connection, claim, job.search_profile_id, match, result.observedAt, now);
        await assertLeaseStillCurrent(connection, claim);
        return true;
      });
      if (!wasSaved) return false;
    }
  } catch (error) {
    if (error instanceof LostScanLease) return false;
    throw error;
  }
  return true;
}

async function saveSighting(
  connection: PoolConnection,
  claim: ScanClaim,
  profileId: string,
  { vacancy, matchesProfile }: ScanMatch,
  observedAt: Date,
  now: Date,
): Promise<void> {
  if (claim.sourceCode !== DOU_SOURCE && claim.sourceCode !== DJINNI_SOURCE) {
    throw new VacancyIdentityConflict();
  }
  const global = await upsertVacancy(connection, claim.sourceId, vacancy, observedAt);
  const [existing] = await connection.execute<RowDataPacket[]>(
    'SELECT vacancy_id FROM vacancy_sightings WHERE scan_task_id = ? AND vacancy_id = ?',
    [claim.taskId, global.id],
  );
  if (existing.length) return;

  const isNewForUser =
    matchesProfile && (await saveUserMatch(connection, claim.userId, profileId, global.id, now));
  await connection.execute(
    `INSERT INTO vacancy_sightings (scan_task_id, vacancy_id, seen_at, source_observed_at,
       matches_profile, is_new_for_user, is_new_global) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [claim.taskId, global.id, now, observedAt, matchesProfile, isNewForUser, global.isNew],
  );
}

async function assertLeaseStillCurrent(
  connection: PoolConnection,
  claim: ScanClaim,
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT id FROM scan_tasks WHERE id = ? AND status = 'running' AND lease_token = ?
       AND locked_until > UTC_TIMESTAMP(3) FOR UPDATE`,
    [claim.taskId, claim.leaseToken],
  );
  if (!rows.length) throw new LostScanLease();
}

async function upsertVacancy(
  connection: PoolConnection,
  sourceId: string,
  vacancy: RssVacancy,
  observedAt: Date,
): Promise<{ id: string; isNew: boolean }> {
  let existing = await findVacancy(connection, sourceId, vacancy);
  if (!existing) {
    try {
      await connection.execute(
        `INSERT INTO vacancies (source_id, external_id, original_url, normalized_url, url_hash,
           title, summary, published_at, content_hash, stack, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, JSON_ARRAY(), ?, ?)`,
        [sourceId, vacancy.externalId, ...rssFields(vacancy), observedAt, observedAt],
      );
      const [rows] = await connection.query<(RowDataPacket & { id: string })[]>(
        'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id',
      );
      if (!rows[0]) throw new Error('Vacancy was not saved');
      return { id: rows[0].id, isNew: true };
    } catch (error) {
      if (!hasDatabaseErrorCode(error, 'ER_DUP_ENTRY')) throw error;
      existing = await findVacancy(connection, sourceId, vacancy);
      if (!existing) throw error;
    }
  }

  if (observedAt > existing.last_seen_at) {
    await connection.execute(
      `UPDATE vacancies SET original_url = ?, normalized_url = ?, url_hash = ?, title = ?, summary = ?,
         published_at = ?, content_hash = ?, last_seen_at = ?, external_id = COALESCE(external_id, ?)
       WHERE id = ?`,
      [...rssFields(vacancy), observedAt, vacancy.externalId, existing.id],
    );
  } else if (existing.external_id === null && vacancy.externalId !== null) {
    await connection.execute('UPDATE vacancies SET external_id = ? WHERE id = ?', [
      vacancy.externalId,
      existing.id,
    ]);
  }
  return { id: existing.id, isNew: false };
}

function rssFields(vacancy: RssVacancy) {
  return [
    vacancy.url,
    vacancy.url,
    vacancy.urlHash,
    vacancy.title,
    vacancy.summary,
    vacancy.publishedAt,
    vacancy.contentHash,
  ];
}

async function findVacancy(connection: PoolConnection, sourceId: string, vacancy: RssVacancy) {
  const columns = 'id, source_id, external_id, normalized_url, last_seen_at';
  const [[byUrl]] = await connection.execute<VacancyRow[]>(
    `SELECT ${columns} FROM vacancies WHERE url_hash = ? FOR UPDATE WAIT 2`,
    [vacancy.urlHash],
  );
  const [[byId]] =
    vacancy.externalId === null
      ? [[]]
      : await connection.execute<VacancyRow[]>(
          `SELECT ${columns} FROM vacancies WHERE source_id = ? AND external_id = ? FOR UPDATE WAIT 2`,
          [sourceId, vacancy.externalId],
        );
  if (
    byUrl &&
    (byUrl.normalized_url !== vacancy.url ||
      byUrl.source_id !== sourceId ||
      (vacancy.externalId !== null &&
        byUrl.external_id !== null &&
        byUrl.external_id !== vacancy.externalId) ||
      (byId && byId.id !== byUrl.id))
  ) {
    throw new VacancyIdentityConflict();
  }
  return byUrl ?? byId;
}

async function saveUserMatch(
  connection: PoolConnection,
  userId: string,
  profileId: string,
  vacancyId: string,
  now: Date,
): Promise<boolean> {
  try {
    await connection.execute(
      `INSERT INTO user_vacancies (user_id, vacancy_id, search_profile_id, status, last_matched_at)
       VALUES (?, ?, ?, 'new', ?)`,
      [userId, vacancyId, profileId, now],
    );
    return true;
  } catch (error) {
    if (!hasDatabaseErrorCode(error, 'ER_DUP_ENTRY')) throw error;
    const [[existing]] = await connection.execute<(RowDataPacket & { id: string })[]>(
      'SELECT id FROM user_vacancies WHERE user_id = ? AND vacancy_id = ? FOR UPDATE WAIT 2',
      [userId, vacancyId],
    );
    if (!existing) throw error;
    await connection.execute(
      'UPDATE user_vacancies SET last_matched_at = GREATEST(COALESCE(last_matched_at, ?), ?) WHERE id = ?',
      [now, now, existing.id],
    );
    return false;
  }
}
