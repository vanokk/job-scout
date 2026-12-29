import { expect } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import type { RowDataPacket } from 'mysql2/promise';

import { test } from './account-fixtures';

const profileRoute = '/api/search-profile';
const sessionRoute = '/api/auth/session';
const scanRoute = '/api/scan-jobs';
const password = 'search-profile-e2e-password';

test('loads, validates and saves the profile using the keyboard and retries a failed save', async ({
  page,
  context,
  baseURL,
  authEmails: [email],
}, testInfo) => {
  const origin = requireOrigin(baseURL);
  await register(context, origin, email);
  await page.setViewportSize({ width: 375, height: 812 });

  await page.route(profileRoute, async (route) => route.fulfill({ status: 503 }));
  await page.goto('/account');
  const profile = page.getByRole('region', { name: 'Профиль поиска' });
  await expect(profile.getByRole('alert')).toHaveText('Не удалось загрузить профиль.');
  await page.unroute(profileRoute);
  await page.getByRole('button', { name: 'Повторить загрузку' }).click();
  const role = page.getByRole('textbox', { name: 'Роль' });
  const technologies = page.getByRole('textbox', { name: 'Технологии' });
  const exclusions = page.getByRole('textbox', { name: 'Исключения' });
  const submit = page.getByRole('button', { name: 'Сохранить профиль' });
  await expect(role).toHaveValue('');
  await role.fill('x'.repeat(151));
  await submit.click();
  await expect(role).toBeFocused();
  await expect(role).toHaveAttribute('aria-invalid', 'true');
  await expect(role).toHaveAccessibleDescription(/Укажите до 150 символов/);

  await role.fill(' Backend   Developer ');
  await role.press('Tab');
  await expect(technologies).toBeFocused();
  await technologies.fill('.NET, C++, .net');
  await technologies.press('Tab');
  await expect(exclusions).toBeFocused();
  await exclusions.fill('Part time');

  // Wait for the session recheck rather than reading the field before it remounts.
  const rechecked = page.waitForResponse((response) => response.url().endsWith(sessionRoute));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await rechecked;
  await expect(technologies).toHaveValue('.NET, C++, .net');

  await page.route(profileRoute, async (route) => route.fulfill({ status: 503 }));
  await exclusions.focus();
  await exclusions.press('Tab');
  await expect(submit).toBeFocused();
  await submit.press('Enter');
  await expect(profile.getByRole('alert')).toHaveText(
    'Не удалось сохранить профиль. Попробуйте ещё раз.',
  );
  await expect(exclusions).toHaveValue('Part time');
  await page.unroute(profileRoute);

  await page.route(sessionRoute, async (route) => route.fulfill({ status: 503 }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    page.getByRole('alert').filter({ hasText: 'Сейчас проверить сессию не удалось.' }),
  ).toBeVisible();
  await expect(role).toHaveCount(0);
  await expect(page.getByText(email, { exact: true })).toHaveCount(0);
  await page.unroute(sessionRoute);
  await page.getByRole('button', { name: 'Повторить попытку' }).click();
  await expect(role).toHaveValue(' Backend   Developer ');
  await expect(technologies).toHaveValue('.NET, C++, .net');
  await expect(exclusions).toHaveValue('Part time');
  await submit.click();
  await expect(page.getByRole('status')).toHaveText('Профиль сохранён.');

  await page.reload();
  await expect(role).toHaveValue('Backend Developer');
  await expect(technologies).toHaveValue('.NET, C++');
  await expect(exclusions).toHaveValue('Part time');
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath('search-profile.png'), fullPage: true });
});

test('drops private fields on account changes and prevents saves from a stale account form', async ({
  page,
  context,
  baseURL,
  authEmails: [firstEmail, secondEmail],
}) => {
  const origin = requireOrigin(baseURL);
  await register(context, origin, secondEmail);
  const otherCookies = await context.cookies();
  await register(context, origin, firstEmail);
  const firstCookies = await context.cookies();
  await page.goto('/account');
  const role = page.getByRole('textbox', { name: 'Роль' });
  await role.fill('Private profile of the first account');
  await page.getByRole('button', { name: 'Сохранить профиль' }).click();
  await expect(page.getByRole('status')).toHaveText('Профиль сохранён.');

  // Set a different active cookie without a browser login event. The stale editor must not overwrite it.
  await context.addCookies(otherCookies);
  const refused = page.waitForResponse(
    (response) => response.url().endsWith(profileRoute) && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Сохранить профиль' }).click();
  expect((await refused).status()).toBe(409);
  await expect(page.getByText(secondEmail, { exact: true })).toBeVisible();
  await expect(role).toHaveValue('');

  await context.addCookies(firstCookies);
  await page.reload();
  await expect(role).toHaveValue('Private profile of the first account');
  const otherTab = await context.newPage();
  await otherTab.goto('/login');
  await otherTab.getByRole('textbox', { name: 'Email' }).fill(secondEmail);
  await otherTab.getByLabel('Пароль', { exact: true }).fill(password);
  await otherTab.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(otherTab.getByText(secondEmail, { exact: true })).toBeVisible();
  await page.bringToFront();
  await expect(page.getByText(secondEmail, { exact: true })).toBeVisible();
  await expect(role).toHaveValue('');
});

test('starts from saved criteria, retries a lost reply and keeps the unsaved draft', async ({
  page,
  context,
  baseURL,
  authEmails: [email, otherEmail],
  scanFixture: { pool, source },
}, testInfo) => {
  test.skip(
    process.env.PLAYWRIGHT_DOU_FIXTURE === '1' || process.env.PLAYWRIGHT_BOTH_FIXTURES === '1',
    'Requires the default source mode',
  );
  const origin = requireOrigin(baseURL);
  await register(context, origin, otherEmail);
  const otherCookies = await context.cookies();
  await register(context, origin, email);
  await page.goto('/account');
  await page.setViewportSize({ width: 375, height: 812 });

  const role = page.getByRole('textbox', { name: 'Роль' });
  const save = page.getByRole('button', { name: 'Сохранить профиль' });
  const start = page.getByRole('button', { name: 'Найти' });
  await expect(start).toBeDisabled();
  await role.fill('Backend');
  await save.click();
  await expect(start).toBeEnabled();
  await role.fill('Unsaved role');
  await expect(start).toHaveAccessibleDescription(
    'Поиск использует последнюю сохранённую версию профиля.',
  );
  await save.focus();
  await save.press('Tab');
  await expect(start).toBeFocused();
  await start.press('Enter');
  await expect(
    page.getByText('Для сохранённого профиля пока нет доступных источников.'),
  ).toBeVisible();
  await expect(role).toHaveValue('Unsaved role');
  await page.screenshot({ path: testInfo.outputPath('scan-unavailable.png'), fullPage: true });

  await pool.execute(
    'INSERT INTO sources (code, name, base_url, enabled, min_interval_seconds) VALUES (?, ?, ?, TRUE, 1)',
    [source, source, 'https://example.test'],
  );
  await pool.execute(
    'UPDATE search_profiles p JOIN users u ON u.id = p.user_id SET p.enabled_sources = JSON_ARRAY(?) WHERE u.email = ?',
    [source, email],
  );
  const attempts: { key: string | undefined; status: number }[] = [];
  await page.route(scanRoute, async (route) => {
    const upstream = await route.fetch();
    attempts.push({ key: route.request().headers()['idempotency-key'], status: upstream.status() });
    await route.fulfill({ status: 503 });
  });
  const uncertain = page.getByText('Не удалось подтвердить запуск. Попробуйте ещё раз.');
  await start.click();
  await expect(uncertain).toBeVisible();
  await expect(role).toHaveValue('Unsaved role');
  const retried = page.waitForResponse((response) => response.url().endsWith(scanRoute));
  await start.click();
  expect((await retried).status()).toBe(503);
  await expect(uncertain).toBeVisible();
  const firstKey = attempts[0]?.key;
  expect(firstKey).toMatch(/^[a-f0-9-]{36}$/);
  expect(attempts).toEqual([
    { key: firstKey, status: 201 },
    { key: firstKey, status: 200 },
  ]);
  await page.unroute(scanRoute);

  await role.fill('New saved role');
  await save.click();
  await expect(page.getByText('Профиль сохранён.')).toBeVisible();
  await expect(uncertain).toHaveCount(0);
  await role.fill('New draft');
  await expect
    .poll(async () => {
      const [rows] = await pool.execute<(RowDataPacket & { age: number })[]>(
        `SELECT TIMESTAMPDIFF(MICROSECOND, MAX(j.created_at), UTC_TIMESTAMP(3)) AS age
       FROM scan_jobs j JOIN users u ON u.id = j.user_id WHERE u.email = ?`,
        [email],
      );
      return rows[0]?.age;
    })
    .toBeGreaterThanOrEqual(1_000_000);
  const launched = page.waitForResponse((response) => response.url().endsWith(scanRoute));
  await start.click();
  const response = await launched;
  expect(response.status()).toBe(201);
  expect(response.request().headers()['idempotency-key']).not.toBe(firstKey);
  const [storedRoles] = await pool.execute<(RowDataPacket & { role: string })[]>(
    `SELECT JSON_UNQUOTE(JSON_EXTRACT(j.profile_snapshot, '$.criteria.role')) AS role
     FROM scan_jobs j JOIN users u ON u.id = j.user_id WHERE u.email = ? ORDER BY j.id`,
    [email],
  );
  expect(storedRoles.map(({ role: stored }) => stored)).toEqual(['Backend', 'New saved role']);
  await expect(page.getByText('Поиск поставлен в очередь.')).toBeVisible();
  await expect(role).toHaveValue('New draft');
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await expect(start).toBeDisabled();
  await expect(page.getByText('Идёт поиск', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('scan-queued.png'), fullPage: true });
  await pool.execute(
    "UPDATE scan_jobs j JOIN users u ON u.id = j.user_id SET j.status = 'completed' WHERE u.email = ?",
    [email],
  );
  await expect(start).toBeEnabled({ timeout: 8000 });

  await context.addCookies(otherCookies);
  const changed = page.waitForResponse((response) => response.url().endsWith(scanRoute));
  await start.click();
  expect((await changed).status()).toBe(409);
  await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
  await expect(role).toHaveValue('');
  await expect(start).toBeDisabled();
  await expect(page.getByText('Поиск поставлен в очередь.')).toHaveCount(0);
});

function requireOrigin(baseURL: string | undefined) {
  if (!baseURL) throw new Error('Playwright baseURL is missing');
  return new URL(baseURL).origin;
}

async function register(context: BrowserContext, origin: string, email: string) {
  const response = await context.request.post('/api/auth/register', {
    headers: { origin },
    data: { fullName: 'Профиль поиска', email, password },
  });
  expect(response.status()).toBe(201);
}
