import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import { AuthUserSchema, StartScanResponseSchema } from '@job-scout/shared';
import { expect } from '@playwright/test';
import type { RowDataPacket } from 'mysql2/promise';

import { test } from './account-fixtures';

test.skip(process.env.PLAYWRIGHT_BOTH_FIXTURES !== '1', 'Requires both local fixtures');

const runProcess = promisify(execFile);
const worker = `
  require('reflect-metadata');
  const { DatabaseService } = require('./apps/api/dist/database/database.service');
  const { createBothFixturesHandler } = require('./apps/api/dist/rss/dou-fixture-handler');
  const { runScanPass } = require('./apps/api/dist/scan-jobs/scan-worker');
  const [directory, mode] = process.argv.slice(1);
  const { join } = require('node:path');
  const paths = (code) => ({ source: join(directory, code + '.xml'), cache: join(directory, code) });
  const database = new DatabaseService();
  const handler = createBothFixturesHandler(database.pool, { dou: paths('dou'), djinni: paths('djinni') });
  runScanPass(database.pool, (task, signal) => {
    if (mode === 'interrupt' && task.sourceCode === 'djinni') {
      process.stdout.write('djinni-claimed\\n');
      return new Promise(() => {});
    }
    return handler(task, signal);
  }).then((result) => process.stdout.write(JSON.stringify(result)))
    .finally(() => database.onModuleDestroy())
    .catch((error) => { console.error(error); process.exitCode = 1; });
`;

test('recovers a killed worker and preserves manual tracking across a repeat search', async ({
  authEmails,
  baseURL,
  page,
  browser,
  scanFixture: { pool },
}) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const origin = new URL(baseURL).origin;
  const [sourceState] = await pool.query<RowDataPacket[]>(
    `SELECT code, last_fetched_at, next_allowed_at, fetch_locked_until, fetch_lease_token,
       (fetch_locked_until > UTC_TIMESTAMP(3)) AS busy,
       EXISTS(SELECT 1 FROM scan_tasks WHERE status IN ('queued', 'running')) AS pending
     FROM sources WHERE code IN ('dou', 'djinni')`,
  );
  expect(sourceState).toHaveLength(2);
  if (sourceState.some(({ busy, pending }) => busy || pending)) {
    throw new Error('MVP acceptance needs an idle dedicated queue');
  }

  const directory = await realpath(await mkdtemp(join(tmpdir(), 'job-scout-mvp-')));
  const id = String(randomInt(1_000_000_000, 10_000_000_000)) + Date.now().toString().slice(-5);
  const ids = ['01', '02', '03', '04'].map((suffix) => id + suffix);
  const env = { ...process.env, NODE_ENV: 'test', RSS_SOURCE_MODE: 'both_fixtures' };
  const pass = async () => {
    const { stdout } = await runProcess(process.execPath, ['--eval', worker, directory, 'normal'], {
      env,
      timeout: 15_000,
    });
    return JSON.parse(stdout);
  };
  const other = await browser.newContext();
  try {
    for (const code of ['dou', 'djinni']) {
      const feed = await readFile(`fixtures/rss/${code}.xml`, 'utf8');
      await writeFile(
        join(directory, `${code}.xml`),
        feed.replace(/9900000000000000([1-4])/g, (_, n) => ids[Number(n) - 1]),
      );
    }
    await pool.query(
      "UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code IN ('dou','djinni')",
    );
    const password = 'mvp-acceptance-password';
    const registered = await other.request.post(new URL('/api/auth/register', origin).href, {
      headers: { origin },
      data: { email: authEmails[1], fullName: 'Демо JobScout', password },
    });
    expect(registered.status()).toBe(201);
    await page.goto('/register');
    await page.getByRole('textbox', { name: 'Полное имя' }).fill('Демо JobScout');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(authEmails[0]);
    await page.getByLabel('Пароль', { exact: true }).fill(password);
    await page.getByLabel('Подтверждение пароля', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
    await expect(page).toHaveURL('/account');
    const session = await page.request.get('/api/auth/session');
    const owner = AuthUserSchema.parse(await session.json());
    const otherPage = await other.newPage();
    await otherPage.goto(new URL('/account', origin).href);
    await expect(otherPage.getByText('Запустите поиск из сохранённого профиля.')).toBeVisible();

    await page.goto('/account');
    await page.getByRole('textbox', { name: 'Роль' }).fill('Backend');
    await page.getByRole('textbox', { name: 'Технологии' }).fill('TypeScript');
    await page.getByRole('textbox', { name: 'Исключения' }).fill('учебный');
    await page.getByRole('button', { name: 'Сохранить профиль' }).click();
    const results = page.getByRole('region', { name: 'Вакансии' });
    const readTasks = async (jobId: string) => {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT s.code, t.status, t.attempts FROM scan_tasks t JOIN sources s ON s.id=t.source_id WHERE t.scan_job_id=? ORDER BY t.id',
        [jobId],
      );
      return rows;
    };
    async function start() {
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/api/scan-jobs') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Найти' }).click();
      const queued = await response;
      expect(queued.status()).toBe(201);
      return StartScanResponseSchema.parse(await queued.json()).job.id;
    }

    const job = await start();
    const child = spawn(process.execPath, ['--eval', worker, directory, 'interrupt'], { env });
    const exited = once(child, 'exit');
    let marker = '';
    let errors = '';
    child.stdout.on('data', (chunk) => {
      marker += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      errors += String(chunk);
    });
    try {
      await expect
        .poll(() => marker, { timeout: 10_000, message: 'Worker reached Djinni claim' })
        .toContain('djinni-claimed');
      expect(await readTasks(job)).toEqual([
        { code: 'dou', status: 'completed', attempts: 1 },
        { code: 'djinni', status: 'running', attempts: 1 },
      ]);
    } finally {
      child.kill('SIGKILL');
      expect(await exited, errors).toEqual([null, 'SIGKILL']);
    }
    expect(await pass()).toMatchObject({ busy: false, steps: 0, failures: [] });
    await pool.execute(
      "UPDATE scan_tasks SET locked_until = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE scan_job_id = ? AND status = 'running'",
      [job],
    );
    expect(await pass()).toMatchObject({ busy: false, failures: [] });
    await pool.execute(
      "UPDATE scan_tasks SET next_attempt_at = UTC_TIMESTAMP(3) WHERE scan_job_id = ? AND status = 'queued'",
      [job],
    );
    expect(await pass()).toMatchObject({ busy: false, failures: [] });
    expect(await readTasks(job)).toEqual([
      { code: 'dou', status: 'completed', attempts: 1 },
      { code: 'djinni', status: 'completed', attempts: 2 },
    ]);
    await expect(results.getByText('Поиск завершён.')).toBeVisible({ timeout: 8000 });
    const dou = results.getByRole('listitem').filter({
      has: page.getByRole('link', { name: 'Backend — синтетическое совпадение DOU' }),
    });
    await expect(dou).toBeVisible();
    await expect(
      results.getByRole('link', { name: 'Backend — синтетическое совпадение Djinni' }),
    ).toBeVisible();
    await dou.getByRole('button', { name: 'Статус и заметка' }).click();
    await dou.getByRole('combobox', { name: 'Статус вакансии' }).selectOption('applied');
    await dou.getByRole('textbox', { name: 'Заметка' }).fill('Синтетический отклик');
    await dou.getByRole('button', { name: 'Сохранить изменения' }).click();
    const appliedAt = dou.getByText('Первый отклик', { exact: false }).locator('time');
    await expect(appliedAt).toHaveAttribute('datetime', /Z$/);
    const firstAppliedAt = await appliedAt.getAttribute('datetime');
    await pool.execute(
      'UPDATE scan_jobs SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 SECOND WHERE user_id=?',
      [owner.id],
    );
    await start();
    expect(await pass()).toMatchObject({ busy: false, failures: [] });
    await expect(results.getByText('Поиск завершён.')).toBeVisible({ timeout: 8000 });
    await expect(appliedAt).toHaveAttribute('datetime', firstAppliedAt ?? '');
    const edit = dou.getByRole('button', { name: 'Статус и заметка' });
    if ((await edit.getAttribute('aria-expanded')) === 'false') await edit.click();
    await expect(dou.getByRole('textbox', { name: 'Заметка' })).toHaveValue('Синтетический отклик');
    await results.getByText('История поиска').click();
    const recent = results
      .getByRole('list', { name: 'Запуски поиска' })
      .getByRole('listitem')
      .first();
    await expect(recent).toContainText('Найдено 4');
    await expect(recent).toContainText('Новых 0');
    await otherPage.reload();
    await expect(otherPage.getByText('Запустите поиск из сохранённого профиля.')).toBeVisible();
    await expect(
      otherPage.getByRole('link', { name: /^Backend — синтетическое совпадение/ }),
    ).toHaveCount(0);
  } finally {
    try {
      for (const table of ['user_vacancies', 'scan_jobs']) {
        await pool.execute(
          `DELETE t FROM ${table} t JOIN users u ON u.id=t.user_id WHERE u.email IN (?, ?)`,
          authEmails,
        );
      }
      await pool.execute(
        "DELETE v FROM vacancies v JOIN sources s ON s.id=v.source_id WHERE s.code IN ('dou','djinni') AND v.external_id IN (?, ?, ?, ?)",
        ids,
      );
      for (const row of sourceState) {
        await pool.execute(
          'UPDATE sources SET last_fetched_at=?, next_allowed_at=?, fetch_locked_until=?, fetch_lease_token=? WHERE code=?',
          [
            row.last_fetched_at,
            row.next_allowed_at,
            row.fetch_locked_until,
            row.fetch_lease_token,
            row.code,
          ],
        );
      }
    } finally {
      try {
        await other.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
});
