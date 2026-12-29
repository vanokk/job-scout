import { AuthUserSchema, SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
import { expect } from '@playwright/test';

import { test } from './account-fixtures';

const firstVacancy = {
  id: '1',
  title: 'Backend-разработчик',
  url: 'https://example.test/vacancies/1',
  company: null,
  source: 'DOU',
  publishedAt: null,
  status: 'new',
  note: null,
  appliedAt: null,
};

test('browses vacancy pages, combines filters and retries a failed request', async ({
  authEmails: [email],
  page,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error('Playwright baseURL is missing');
  const registration = await page.request.post('/api/auth/register', {
    headers: { origin: new URL(baseURL).origin },
    data: { email, fullName: 'Демо JobScout', password: 'vacancy-list-demo-password' },
  });
  expect(registration.status()).toBe(201);

  const lastVacancy = {
    ...firstVacancy,
    id: '2',
    title: 'Frontend-разработчик',
    url: 'https://example.test/vacancies/2',
    status: 'interesting',
  };

  let unavailable = true;
  await page.route(/\/api\/search-results(?:\?|$)/, async (route) => {
    if (unavailable) {
      return route.fulfill({ status: 503 });
    }

    const params = new URL(route.request().url()).searchParams;
    const secondPage = params.get('page') === '2';
    const filtered = params.has('status') || params.has('source');
    const vacancy = secondPage ? lastVacancy : firstVacancy;
    const matches =
      (!params.has('status') || params.get('status') === vacancy.status) &&
      (!params.has('source') || params.get('source') === 'dou');
    return route.fulfill({
      json: {
        isFixtureMode: false,
        latestScan: null,
        hasActiveScans: false,
        scanHistory: [],
        vacancies: matches ? [vacancy] : [],
        hasNextPage: !secondPage && !filtered,
        sources: [{ code: 'dou', name: 'DOU' }],
      },
    });
  });

  await page.goto('/account');
  const results = page.getByRole('region', { name: 'Вакансии' });
  await expect(results.getByRole('alert')).toHaveText('Не удалось загрузить результаты поиска.');
  unavailable = false;
  await results.getByRole('button', { name: 'Повторить загрузку вакансий' }).click();
  const history = results.getByText('История поиска', { exact: true });
  await history.click();
  await expect(results.getByText(/Запусков пока нет/)).toBeVisible();
  await history.click();
  const first = results.getByRole('link', { name: firstVacancy.title });
  await expect(first).toHaveAttribute('href', firstVacancy.url);
  await expect(first).toHaveAttribute('target', '_blank');

  const next = results.getByRole('button', { name: 'Вперёд' });
  await next.focus();
  await next.press('Enter');
  await expect(page).toHaveURL(/[?&]page=2$/);
  await expect(results.getByRole('link', { name: lastVacancy.title })).toBeVisible();
  await expect(next).toBeDisabled();

  const status = results.getByRole('combobox', { name: 'Статус' });
  await status.selectOption('interesting');
  await expect(page).toHaveURL(/\/account\?status=interesting$/);
  await expect(results.getByText('По выбранным фильтрам вакансий нет.')).toBeVisible();
  const source = results.getByRole('combobox', { name: 'Источник' });
  await source.selectOption('dou');
  await expect(page).toHaveURL(/\/account\?status=interesting&source=dou$/);
  await status.selectOption('new');
  await expect(first).toBeVisible();
  await page.reload();
  await expect(status).toHaveValue('new');
  await expect(source).toHaveValue('dou');
  await expect(first).toBeVisible();

  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await results.screenshot({ path: testInfo.outputPath(`vacancies-${width}.png`) });
  }
});

test('preserves the new account draft when a previous account save receives a late 409', async ({
  authEmails: [email, otherEmail],
  baseURL,
  context,
  page,
}) => {
  if (!baseURL) throw new Error('Playwright baseURL is missing');
  const origin = new URL(baseURL).origin;
  const credentials = { fullName: 'Демо JobScout', password: 'tracking-switch-demo-password' };
  const otherRegistration = await page.request.post('/api/auth/register', {
    headers: { origin },
    data: { ...credentials, email: otherEmail },
  });
  expect(otherRegistration.status()).toBe(201);
  const other = AuthUserSchema.parse((await otherRegistration.json()).user);
  const otherCookies = await context.cookies();
  const registration = await page.request.post('/api/auth/register', {
    headers: { origin },
    data: { ...credentials, email },
  });
  expect(registration.status()).toBe(201);

  const otherVacancy = { ...firstVacancy, id: '2', title: 'Карточка нового аккаунта' };
  await page.route('/api/search-results', (route) =>
    route.fulfill({
      json: {
        isFixtureMode: false,
        latestScan: null,
        hasActiveScans: false,
        scanHistory: [],
        vacancies: [
          route.request().headers()[SEARCH_PROFILE_OWNER_HEADER] === other.id
            ? otherVacancy
            : firstVacancy,
        ],
        hasNextPage: false,
        sources: [],
      },
    }),
  );
  let releaseOldSave = () => {};
  const canReleaseOldSave = new Promise<void>((resolve) => {
    releaseOldSave = resolve;
  });
  const oldTrackingPath = '/api/search-results/1/tracking';
  await page.route(oldTrackingPath, async (route) => {
    await canReleaseOldSave;
    await route.fulfill({ status: 409, json: { message: 'session_changed' } });
  });

  try {
    await page.goto('/account');
    const results = page.getByRole('region', { name: 'Вакансии' });
    const edit = results.getByRole('button', { name: 'Статус и заметка' });
    const note = results.getByRole('textbox', { name: 'Заметка' });
    const save = results.getByRole('button', { name: 'Сохранить изменения' });
    await edit.click();
    await note.fill('Черновик первого аккаунта');
    const oldRequest = page.waitForRequest((request) => request.url().endsWith(oldTrackingPath));
    await save.click();
    await oldRequest;

    await context.addCookies(otherCookies);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
    await expect(results.getByRole('link', { name: otherVacancy.title })).toBeVisible();
    await edit.click();
    await expect(note).toHaveValue('');
    await note.fill('Черновик нового аккаунта');

    const sessionChecks: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/auth/session')) sessionChecks.push(request.method());
    });
    const lateReply = page.waitForResponse((response) => response.url().endsWith(oldTrackingPath));
    releaseOldSave();
    expect((await lateReply).status()).toBe(409);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await expect(note).toHaveValue('Черновик нового аккаунта');
    await expect(save).toBeEnabled();
    expect(sessionChecks).toEqual([]);
  } finally {
    releaseOldSave();
  }
});

test('updates active scans and stops polling after partial failure', async ({
  authEmails: [email],
  page,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error('Playwright baseURL is missing');
  const registration = await page.request.post('/api/auth/register', {
    headers: { origin: new URL(baseURL).origin },
    data: { email, fullName: 'Демо JobScout', password: 'scan-history-demo-password' },
  });
  expect(registration.status()).toBe(201);
  let requests = 0;
  let finished = false;
  let olderScanActive = true;
  await page.route(/\/api\/search-results(?:\?|$)/, async (route) => {
    requests++;
    const latestScan = {
      id: '10',
      status: finished ? 'partial_failed' : 'running',
      matchedCount: 1,
      errorCode: finished ? 'source_timeout' : null,
    };
    await route.fulfill({
      json: {
        isFixtureMode: false,
        latestScan,
        hasActiveScans: olderScanActive,
        scanHistory: Array.from({ length: 10 }, (_, index) => ({
          ...latestScan,
          id: String(10 - index),
          status: index === 0 ? latestScan.status : 'completed',
          errorCode: index === 0 ? latestScan.errorCode : null,
          createdAt: new Date(Date.UTC(2026, 0, 12 - index, 10, 30)).toISOString(),
          foundCount: 3,
          newCount: 1,
        })),
        vacancies: olderScanActive ? [] : [firstVacancy],
        hasNextPage: false,
        sources: [],
      },
    });
  });
  await page.goto('/account');
  await page.getByText('История поиска', { exact: true }).click();
  const runs = page.getByRole('list', { name: 'Запуски поиска' });
  await expect(runs).toContainText('В работе');
  await expect(
    page.waitForRequest(/\/api\/search-results(?:\?|$)/, { timeout: 3000 }),
  ).rejects.toThrow(/Timeout/);
  finished = true;
  await expect(runs).toContainText('Частичный результат', { timeout: 8000 });
  await expect(runs).toContainText('Источник не ответил вовремя.');
  olderScanActive = false;
  await expect(page.getByRole('link', { name: firstVacancy.title })).toBeVisible({ timeout: 8000 });
  const completedRequests = requests;
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await runs.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page
      .locator('details')
      .filter({ has: runs })
      .screenshot({
        path: testInfo.outputPath(`scan-history-${width}.png`),
      });
  }
  await expect(
    page.waitForRequest(/\/api\/search-results(?:\?|$)/, { timeout: 5500 }),
  ).rejects.toThrow(/Timeout/);
  expect(requests).toBe(completedRequests);
});
