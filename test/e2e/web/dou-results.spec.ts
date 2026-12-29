import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  AuthUserSchema,
  SEARCH_PROFILE_OWNER_HEADER,
  VacancyTrackingSchema,
} from '@job-scout/shared';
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

test('tracks a fixture vacancy, retries a failed save and preserves tracking across new scans and accounts', async ({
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
    const otherOwner = AuthUserSchema.parse((await registerOther.json()).user);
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
      afterStart?.();
      await expect(start).toBeDisabled();
      await expect(page.getByText('Идёт поиск', { exact: true })).toBeVisible();
      await expect(results.getByText('Поиск поставлен в очередь.')).toBeVisible();
    }

    await startScan(releaseInitialResults);
    await expect(results.getByText('Локальные тестовые данные.')).toBeVisible();
    await expect(runWorker(source, cache)).resolves.toMatchObject({ failures: [] });
    await expect(results.getByText('Поиск завершён.')).toBeVisible({ timeout: 8000 });
    const history = results.getByText('История поиска', { exact: true });
    await history.focus();
    await history.press('Enter');
    const runs = results.getByRole('list', { name: 'Запуски поиска' }).getByRole('listitem');
    await expect(runs).toHaveCount(1);
    await expect(runs.first()).toContainText('Найдено 2');
    await expect(runs.first()).toContainText('Подходящих 1');
    await expect(runs.first()).toContainText('Новых 1');
    await expect(runs.first().locator('time')).toHaveAttribute('datetime', /Z$/);
    await history.press('Enter');
    const title = results.getByRole('link', { name: 'Backend — синтетическое совпадение DOU' });
    const card = results.getByRole('listitem');
    const originalUrl = 'https://jobs.dou.ua/companies/jobscout-fixture/vacancies/' + id + '01/';
    const trackingPath = /\/api\/search-results\/\d+\/tracking$/;
    const appliedAt = card.getByText('Первый отклик', { exact: false }).locator('time');
    const edit = card.getByRole('button', { name: 'Статус и заметка' });
    const vacancyStatus = card.getByRole('combobox', { name: 'Статус вакансии' });
    const note = card.getByRole('textbox', { name: 'Заметка' });
    const saveButton = card.getByRole('button', { name: 'Сохранить изменения' });
    const noteText = 'Уточнить формат работы.\nСвязаться в пятницу.';
    const statusText = (label: string) =>
      card.getByText(label, { exact: true }).filter({ visible: true });

    await expect(card).toHaveCount(1);
    await expect(title).toHaveAttribute('href', originalUrl);
    await expect(statusText('Новая')).toBeVisible();
    const status = results.getByRole('combobox', { name: 'Статус', exact: true });
    await status.selectOption('applied');
    await expect(results.getByText('По выбранным фильтрам вакансий нет.')).toBeVisible();
    await expect(title).toHaveCount(0);
    await status.selectOption('new');
    await expect(title).toBeVisible();

    const trackingRequests: string[] = [];
    page.on('request', (request) => {
      if (trackingPath.test(request.url())) trackingRequests.push(request.method());
    });
    await context.route(originalUrl, (route) => route.fulfill({ body: 'Оригинал вакансии' }), {
      times: 1,
    });
    const popupOpened = page.waitForEvent('popup');
    await title.click();
    const popup = await popupOpened;
    await expect(popup).toHaveURL(originalUrl);
    await popup.close();
    await expect(statusText('Новая')).toBeVisible();
    await expect(appliedAt).toHaveCount(0);
    expect(trackingRequests).toEqual([]);

    await edit.focus();
    await edit.press('Enter');
    await expect(edit).toHaveAttribute('aria-expanded', 'true');
    await expect(vacancyStatus).toHaveValue('new');
    expect(await vacancyStatus.locator('option').allTextContents()).toEqual([
      'Новая',
      'Интересно',
      'Отклик отправлен',
      'Отклонена',
      'В архиве',
    ]);
    await vacancyStatus.selectOption('applied');
    await note.fill(noteText);
    await page.route(trackingPath, (route) => route.fulfill({ status: 503 }), { times: 1 });
    await saveButton.click();
    await expect(card.getByRole('alert')).toContainText('Не удалось сохранить статус и заметку');
    await expect(vacancyStatus).toHaveValue('applied');
    await expect(note).toHaveValue(noteText);
    await expect(statusText('Новая')).toBeVisible();
    await expect(appliedAt).toHaveCount(0);

    const savedResponse = page.waitForResponse(
      (response) => trackingPath.test(response.url()) && response.request().method() === 'PATCH',
    );
    const retry = card.getByRole('button', { name: 'Повторить сохранение' });
    await expect(retry).toBeFocused();
    await retry.press('Enter');
    const saved = await savedResponse;
    expect(saved.status()).toBe(200);
    const tracking = VacancyTrackingSchema.parse(await saved.json());
    if (!tracking.appliedAt) throw new Error('Expected the first application date');
    expect(tracking).toMatchObject({ status: 'applied', note: noteText });
    expect(trackingRequests).toEqual(['PATCH', 'PATCH']);
    await expect(results.getByText('По выбранным фильтрам вакансий нет.')).toBeVisible();
    await status.selectOption('applied');
    await expect(statusText('Отклик отправлен')).toBeVisible();
    await expect(appliedAt).toHaveAttribute('datetime', tracking.appliedAt);
    await expect(appliedAt).toContainText('UTC');
    await edit.click();
    await expect(note).toHaveValue(noteText);

    await page.route(
      trackingPath,
      async (route) => {
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        expect(await committed.json()).toMatchObject({
          status: 'interesting',
          note: 'Промежуточная заметка',
        });
        await route.abort();
      },
      { times: 1 },
    );
    await vacancyStatus.selectOption('interesting');
    await note.fill('Промежуточная заметка');
    await saveButton.click();
    await expect(retry).toBeEnabled();
    await vacancyStatus.selectOption('applied');
    await note.fill(noteText);
    await expect(saveButton).toBeEnabled();
    const restoredResponse = page.waitForResponse((response) => trackingPath.test(response.url()));
    await saveButton.click();
    const restored = await restoredResponse;
    expect(restored.status()).toBe(200);
    expect(await restored.json()).toEqual(tracking);
    await expect(card.getByRole('status')).toHaveText('Изменения сохранены.');

    const finalNote = noteText + '\nПодготовить вопросы.';
    await context.setOffline(true);
    try {
      await note.fill(finalNote);
      await saveButton.click();
      await expect(retry).toBeEnabled();
      await expect(note).toHaveValue(finalNote);
      await expect(note).toBeEditable();
    } finally {
      await context.setOffline(false);
    }
    await retry.click();
    await expect(card.getByRole('status')).toHaveText('Изменения сохранены.');

    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await card.screenshot({ path: testInfo.outputPath(`vacancy-tracking-${width}.png`) });
    }

    await pool.execute(
      `UPDATE scan_jobs j JOIN users u ON u.id = j.user_id
       SET j.created_at = UTC_TIMESTAMP(3) - INTERVAL 2 SECOND WHERE u.email = ?`,
      [email],
    );
    await writeFile(source, '<invalid');
    await startScan();
    await expect(runWorker(source, cache)).resolves.toMatchObject({ failures: [] });
    await expect(results.getByText('Поиск завершён.')).toBeVisible({ timeout: 8000 });
    await expect(card).toHaveCount(1);
    await expect(statusText('Отклик отправлен')).toBeVisible();
    await expect(appliedAt).toHaveAttribute('datetime', tracking.appliedAt);
    await expect(note).toHaveValue(finalNote);
    const [[personal]] = await pool.execute<RowDataPacket[]>(
      'SELECT uv.note FROM user_vacancies uv JOIN users u ON u.id = uv.user_id WHERE u.email = ?',
      [email],
    );
    expect(personal?.note).toBe(finalNote);
    await history.click();
    await expect(runs).toHaveCount(2);
    await expect(runs.first()).toContainText('Новых 0');
    await expect(runs.last()).toContainText('Новых 1');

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
    await expect(results.getByRole('alert')).toContainText('Лента RSS повреждена', {
      timeout: 8000,
    });
    await expect(runs.first()).toContainText('Лента RSS повреждена', { timeout: 8000 });
    await expect(runs).toHaveCount(3);
    await expect(title).toBeVisible();
    await page.reload();
    await expect(statusText('Отклик отправлен')).toBeVisible();
    await expect(appliedAt).toHaveAttribute('datetime', tracking.appliedAt);
    await edit.click();
    await expect(note).toHaveValue(finalNote);

    let releaseSessionCheck = () => {};
    const canReleaseSessionCheck = new Promise<void>((resolve) => {
      releaseSessionCheck = resolve;
    });
    await page.route(
      '/api/auth/session',
      async (route) => {
        await canReleaseSessionCheck;
        await route.continue();
      },
      { times: 1 },
    );
    await context.addCookies(otherCookies);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByText('Проверяем сессию…')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Заметка', includeHidden: true })).toHaveCount(
        0,
      );
    } finally {
      releaseSessionCheck();
    }
    await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
    await status.selectOption('');
    await expect(results.getByText('Запустите поиск из сохранённого профиля.')).toBeVisible();
    await expect(title).toHaveCount(0);
    await expect(note).toHaveCount(0);
    const foreign = await page.request.patch(`/api/search-results/${tracking.id}/tracking`, {
      headers: { origin, [SEARCH_PROFILE_OWNER_HEADER]: otherOwner.id },
      data: { note: 'Чужая карточка' },
    });
    expect(foreign.status()).toBe(404);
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
