import { expect } from '@playwright/test';

import { test } from './account-fixtures';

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
  const lastVacancy = {
    ...firstVacancy,
    id: '2',
    title: 'Frontend-разработчик',
    url: 'https://example.test/vacancies/2',
    status: 'interesting',
  };

  let failNext = true;
  await page.route(/\/api\/search-results(?:\?|$)/, async (route) => {
    if (failNext) {
      failNext = false;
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
        vacancies: matches ? [vacancy] : [],
        hasNextPage: !secondPage && !filtered,
        sources: [{ code: 'dou', name: 'DOU' }],
      },
    });
  });

  await page.goto('/account');
  const results = page.getByRole('region', { name: 'Вакансии' });
  await expect(results.getByRole('alert')).toHaveText('Не удалось загрузить результаты поиска.');
  await results.getByRole('button', { name: 'Повторить загрузку вакансий' }).click();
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
