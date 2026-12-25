import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createPool } from 'mysql2/promise';
import { randomBytes, randomUUID } from 'node:crypto';

const test = base.extend<{ authEmail: string }>({
  authEmail: async ({ browserName }, use) => {
    const email = `e2e-${browserName}-${randomUUID()}@example.test`;
    const pool = createTestPool();
    try {
      await use(email);
    } finally {
      try {
        await pool.execute('DELETE FROM users WHERE email = ?', [email]);
      } finally {
        await pool.end();
      }
    }
  },
});

test('registers, verifies, logs in, logs out and revokes sessions on password reset', async ({
  page,
  context,
  browser,
  authEmail: email,
}) => {
  const password = 'first-password-123';
  const newPassword = 'second-password-456';

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: 'Создать аккаунт' }).click();
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
  const emailField = page.getByRole('textbox', { name: 'Email', exact: true });
  await expect(emailField).toBeFocused();
  await expect(emailField).toHaveAttribute('aria-invalid', 'true');
  await expect(emailField).toHaveAccessibleDescription('Введите корректный email.');
  await emailField.fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click();
  await expect(page.getByRole('status')).toContainText('отправлено письмо');
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 768, height: 900 });
  await page.getByRole('link', { name: 'Подтвердить email' }).click();
  const inboxWithoutKey = await context.request.post('/api/auth/local-email', {
    headers: { origin: new URL(page.url()).origin },
    data: { email, kind: 'verification' },
  });
  expect(inboxWithoutKey.status()).toBe(404);
  expect(await inboxWithoutKey.json()).not.toHaveProperty('token');
  await useLocalEmail(page, email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Подтвердить email' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Email подтверждён' })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('link', { name: 'Войти', exact: true }).click();
  await login(page, email, password);
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  const session = (await context.cookies()).find(({ name }) => name === 'job_scout_session');
  if (!session) throw new Error('Session cookie missing');
  expect(session.httpOnly).toBe(true);
  expect(session.sameSite).toBe('Lax');
  expect(session.path).toBe('/');

  const sessionResponse = await context.request.get('/api/auth/session');
  expect(sessionResponse.status()).toBe(200);
  expect(sessionResponse.headers()['cache-control']).toBe('no-store');
  expect(await sessionResponse.json()).toMatchObject({ email });

  const crossOrigin = await context.request.post('/api/auth/logout', {
    headers: { origin: 'https://other.example.test' },
    data: {},
  });
  expect(crossOrigin.status()).toBe(403);

  const replay = await browser.newContext();
  try {
    await replay.addCookies([session]);
    const replayPage = await replay.newPage();
    await replayPage.goto(new URL('/account', page.url()).href);
    await expect(replayPage.getByText(email, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Выйти' }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.cookies()).some(({ name }) => name === 'job_scout_session')).toBe(false);
    expect((await context.request.get('/api/auth/session')).status()).toBe(401);
    await replayPage.reload();
    await expect(replayPage).toHaveURL(/\/login$/);

    await login(page, email, password);
    await expect(page).toHaveURL(/\/account$/);
    await login(replayPage, email, password);
    await expect(replayPage).toHaveURL(/\/account$/);
    await page.goto('/password-reset');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await page.getByRole('button', { name: 'Запросить код' }).click();
    await expect(page.getByRole('status')).toContainText('отправлено письмо');
    await page.getByRole('link', { name: 'Уже есть код сброса' }).click();
    const resetCode = page.getByRole('textbox', { name: 'Код из письма' });
    await resetCode.fill(randomBytes(32).toString('base64url'));
    await page
      .getByLabel('Новый пароль', { exact: true })
      .and(page.locator('input'))
      .fill(newPassword);
    await page.getByRole('button', { name: 'Сохранить новый пароль' }).click();
    await expect(resetCode).toBeFocused();
    await expect(resetCode).toHaveAttribute('aria-invalid', 'true');
    await expect(resetCode).toHaveAccessibleDescription(
      'Код недействителен, уже использован или истёк.',
    );
    await useLocalEmail(page, email);
    await expect(resetCode).toHaveAttribute('aria-invalid', 'false');
    await page.getByRole('button', { name: 'Сохранить новый пароль' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Пароль изменён' })).toBeVisible();

    await replayPage.reload();
    await expect(replayPage).toHaveURL(/\/login$/);
    await page.goto('/account');
    await expect(page).toHaveURL(/\/login$/);
    await login(page, email, password);
    await expect(
      page.getByRole('alert').filter({ hasText: 'Проверьте email и пароль' }),
    ).toBeVisible();
    await login(page, email, newPassword);
    await expect(page).toHaveURL(/\/account$/);
  } finally {
    await replay.close();
  }
});

async function useLocalEmail(page: Page, email: string) {
  const key = process.env.PLAYWRIGHT_LOCAL_INBOX_KEY;
  if (!key) throw new Error('Playwright local inbox key was not initialized');
  await page.getByText('Локальная тестовая почта', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Email получателя' }).fill(email);
  await page.getByLabel('Ключ локальной почты').fill(key);
  await page.getByRole('button', { name: 'Вставить код из письма' }).click();
  await expect(page.getByRole('status')).toContainText('Код вставлен');
  await expect(page.getByRole('textbox', { name: 'Код из письма' })).toBeFocused();
}

async function login(page: Page, email: string, password: string) {
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

function createTestPool() {
  const { DB_TEST_HOST, DB_TEST_PORT, DB_TEST_USER, DB_TEST_PASSWORD, DB_TEST_DATABASE } =
    process.env;
  const port = Number(DB_TEST_PORT);
  if (
    DB_TEST_DATABASE !== 'job_scout_test' ||
    !DB_TEST_HOST ||
    !DB_TEST_USER ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('Playwright auth requires a configured job_scout_test database');
  }
  return createPool({
    host: DB_TEST_HOST,
    port,
    user: DB_TEST_USER,
    password: DB_TEST_PASSWORD ?? '',
    database: DB_TEST_DATABASE,
  });
}
