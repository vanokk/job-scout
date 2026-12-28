import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import type { APIResponse } from '@playwright/test';
import type { RowDataPacket } from 'mysql2/promise';

import { test } from './account-fixtures';

test.skip(
  process.env.PLAYWRIGHT_DOU_FIXTURE !== '1',
  'Requires the explicit local DOU fixture mode',
);

const runProcess = promisify(execFile);

// A new process for each pass verifies the shared cache without touching the demo cache.
const workerScript = `
  require('reflect-metadata');
  const { DatabaseService } = require('./apps/api/dist/database/database.service');
  const { createDouFixtureHandler } = require('./apps/api/dist/rss/dou-fixture-handler');
  const { runScanPass } = require('./apps/api/dist/scan-jobs/scan-worker');
  const [source, cache] = process.argv.slice(1);
  const database = new DatabaseService();
  runScanPass(database.pool, createDouFixtureHandler(database.pool, { source, cache }))
    .then((result) => process.stdout.write(JSON.stringify(result)))
    .finally(() => database.onModuleDestroy())
    .catch(() => { process.exitCode = 1; });
`;

test('shows one fixture result, preserves it on repeat and error, and isolates the next account', async ({
  authEmails: [email, otherEmail],
  baseURL,
  page,
  context,
  scanFixture: { pool },
}, testInfo) => {
  if (!baseURL) throw new Error('Playwright baseURL is missing');
  const origin = new URL(baseURL).origin;
  const credentials = { fullName: 'Демо JobScout', password: 'fixture-results-test-password' };
  const id = String(randomInt(1_000_000_000, 10_000_000_000)) + Date.now().toString().slice(-5);
  const ids = [id + '01', id + '02'];
  const [[originalSource]] = await pool.query<RowDataPacket[]>(
    `SELECT last_fetched_at, next_allowed_at, fetch_locked_until, fetch_lease_token,
       fetch_locked_until > UTC_TIMESTAMP(3) AS hasActiveLease,
       EXISTS(SELECT 1 FROM scan_tasks WHERE status IN ('queued', 'running')) AS hasPendingTasks
     FROM sources WHERE code = 'dou'`,
  );
  if (!originalSource || originalSource.hasActiveLease || originalSource.hasPendingTasks) {
    throw new Error(
      'DOU fixture Playwright tests require an idle source and an empty active queue',
    );
  }
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'job-scout-e2e-rss-')));
  const source = join(directory, 'dou.xml');
  const cache = join(directory, 'cache');
  let releaseInitialResults = () => {};
  const canReleaseInitialResults = new Promise<void>((resolve) => {
    releaseInitialResults = resolve;
  });

  try {
    const body = await readFile('fixtures/rss/dou.xml', 'utf8');
    await writeFile(
      source,
      body.replaceAll('99000000000000001', id + '01').replaceAll('99000000000000002', id + '02'),
    );
    await pool.query("UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code = 'dou'");

    const registerOther = await context.request.post('/api/auth/register', {
      headers: { origin },
      data: { ...credentials, email: otherEmail },
    });
    expect(registerOther.status()).toBe(201);
    const otherCookies = await context.cookies();
    const registerOwner = await context.request.post('/api/auth/register', {
      headers: { origin },
      data: { ...credentials, email },
    });
    expect(registerOwner.status()).toBe(201);

    let hasStartedFirstScan = false;
    let hasInitialSnapshot = false;
    let initialResponse: Promise<APIResponse> | undefined;
    await page.route('/api/search-results', async (route) => {
      if (hasStartedFirstScan) return route.continue();
      const stale = await (initialResponse ??= route.fetch());
      expect(stale.ok()).toBe(true);
      expect(await stale.json()).toMatchObject({ latestScan: null, vacancies: [] });
      hasInitialSnapshot = true;
      await canReleaseInitialResults;
      await route.fulfill({ response: stale });
    });
    await page.route(
      '/api/scan-jobs',
      async (route) => {
        const started = await route.fetch();
        hasStartedFirstScan = started.status() === 201;
        await route.fulfill({ response: started });
      },
      { times: 1 },
    );
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/account');
    await page.getByRole('textbox', { name: 'Роль' }).fill('Backend');
    await page.getByRole('textbox', { name: 'Технологии' }).fill('TypeScript');
    await page.getByRole('textbox', { name: 'Исключения' }).fill('учебный');
    await page.getByRole('button', { name: 'Сохранить профиль' }).click();
    const start = page.getByRole('button', { name: 'Найти' });
    const results = page.getByRole('region', { name: 'Вакансии' });
    await expect.poll(() => hasInitialSnapshot).toBe(true);
    await expect(results.getByText('Загружаем вакансии…')).toBeVisible();

    async function startScan(afterStart?: () => void) {
      const queued = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/scan-jobs') && response.request().method() === 'POST',
      );
      await start.click();
      expect((await queued).status()).toBe(201);
      await expect(start).toBeEnabled();
      afterStart?.();
      await expect(results.getByText('Поиск поставлен в очередь.')).toBeVisible();
    }

    await startScan(releaseInitialResults);
    await expect(results.getByText('Локальные тестовые данные DOU.')).toBeVisible();
    await expect(runWorker(source, cache)).resolves.toMatchObject({ failures: [] });
    await expect(results.getByText('Поиск завершён.')).toBeVisible();
    const title = results.getByRole('link', { name: 'Backend — синтетическое совпадение DOU' });
    await expect(results.getByRole('listitem')).toHaveCount(1);
    await expect(title).toHaveAttribute(
      'href',
      'https://jobs.dou.ua/companies/jobscout-fixture/vacancies/' + id + '01/',
    );
    await expect(results.getByRole('listitem').getByText('Новая')).toBeVisible();
    const status = results.getByRole('combobox', { name: 'Статус' });
    await status.selectOption('interesting');
    await expect(results.getByText('По выбранным фильтрам вакансий нет.')).toBeVisible();
    await expect(title).toHaveCount(0);
    await status.selectOption('');
    await expect(title).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('dou-fixture-success.png'), fullPage: true });

    await pool.execute(
      `UPDATE user_vacancies uv JOIN users u ON u.id = uv.user_id
       SET uv.status = 'applied', uv.note = 'Тестовая заметка', uv.applied_at = UTC_TIMESTAMP(3) WHERE u.email = ?`,
      [email],
    );
    await pool.execute(
      `UPDATE scan_jobs j JOIN users u ON u.id = j.user_id
       SET j.created_at = UTC_TIMESTAMP(3) - INTERVAL 2 SECOND WHERE u.email = ?`,
      [email],
    );
    await writeFile(source, '<invalid');
    await startScan();
    await expect(runWorker(source, cache)).resolves.toMatchObject({ failures: [] });
    await expect(results.getByText('Поиск завершён.')).toBeVisible();
    await expect(results.getByRole('listitem')).toHaveCount(1);
    await expect(results.getByRole('listitem').getByText('Отклик отправлен')).toBeVisible();
    const [[personal]] = await pool.execute<RowDataPacket[]>(
      'SELECT uv.note FROM user_vacancies uv JOIN users u ON u.id = uv.user_id WHERE u.email = ?',
      [email],
    );
    expect(personal?.note).toBe('Тестовая заметка');

    await pool.execute(
      `UPDATE scan_jobs j JOIN users u ON u.id = j.user_id
       SET j.created_at = UTC_TIMESTAMP(3) - INTERVAL 2 SECOND WHERE u.email = ?`,
      [email],
    );
    await startScan();
    await expect
      .poll(async () => {
        const [[row]] = await pool.query<RowDataPacket[]>(
          "SELECT next_allowed_at <= UTC_TIMESTAMP(3) AS isDue FROM sources WHERE code = 'dou'",
        );
        return row?.isDue;
      })
      .toBe(1);
    await expect(runWorker(source, join(directory, 'broken-cache'))).resolves.toMatchObject({
      failures: ['invalid_rss'],
    });
    await expect(results.getByRole('alert')).toContainText('Лента RSS повреждена');
    await expect(title).toBeVisible();
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
    await page.setViewportSize({ width: 768, height: 900 });
    await page.screenshot({ path: testInfo.outputPath('dou-fixture-results.png'), fullPage: true });

    await context.addCookies(otherCookies);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
    await expect(results.getByText('Запустите поиск из сохранённого профиля.')).toBeVisible();
    await expect(title).toHaveCount(0);
  } finally {
    releaseInitialResults();
    try {
      await pool.execute(
        'DELETE uv FROM user_vacancies uv JOIN users u ON u.id = uv.user_id WHERE u.email = ?',
        [email],
      );
      await pool.execute(
        'DELETE j FROM scan_jobs j JOIN users u ON u.id = j.user_id WHERE u.email = ?',
        [email],
      );
      await pool.execute(
        "DELETE v FROM vacancies v JOIN sources s ON s.id = v.source_id WHERE s.code = 'dou' AND v.external_id IN (?, ?)",
        ids,
      );
      await pool.execute(
        "UPDATE sources SET last_fetched_at = ?, next_allowed_at = ?, fetch_locked_until = ?, fetch_lease_token = ? WHERE code = 'dou'",
        [
          originalSource.last_fetched_at,
          originalSource.next_allowed_at,
          originalSource.fetch_locked_until,
          originalSource.fetch_lease_token,
        ],
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

async function runWorker(source: string, cache: string): Promise<unknown> {
  const { stdout } = await runProcess(process.execPath, ['--eval', workerScript, source, cache], {
    env: { ...process.env, NODE_ENV: 'test', RSS_SOURCE_MODE: 'dou_fixture' },
    timeout: 15_000,
  });
  return JSON.parse(stdout);
}
