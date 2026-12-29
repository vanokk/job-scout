import { expect } from '@playwright/test';
import { test } from './account-fixtures';

test('cancels, confirms with the current password and invalidates another tab', async ({
  authEmails: [email],
  page,
  context,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const headers = { origin: new URL(baseURL).origin };
  const password = 'account-removal-test-password';
  const registration = await page.request.post('/api/auth/register', {
    headers,
    data: { email, password, fullName: 'Демо JobScout' },
  });
  expect(registration.status()).toBe(201);
  const otherTab = await context.newPage();
  // Load both account routes before holding a request across tabs in the dev server.
  await otherTab.goto('/account');
  await expect(otherTab.getByRole('textbox', { name: 'Роль' })).toBeVisible();
  await expect(otherTab.getByText('Запустите поиск из сохранённого профиля.')).toBeVisible();
  await otherTab.goto('/login');
  await expect(otherTab.getByRole('button', { name: 'Войти', exact: true })).toBeEnabled();
  await page.bringToFront();
  await page.goto('/account');
  const section = page.getByRole('region', { name: 'Удаление аккаунта' });
  const open = section.getByRole('button', { name: 'Удалить аккаунт' });
  const confirm = section.getByRole('button', { name: 'Удалить навсегда' });
  const input = section.getByLabel('Текущий пароль');
  await open.press('Enter');
  await input.fill('not-submitted');
  await section.getByRole('button', { name: 'Отмена' }).press('Enter');
  await expect(open).toBeFocused();
  await open.click();
  await expect(input).toHaveValue('');
  await input.fill('incorrect-password');
  let release = () => {};
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/api/auth/delete-account',
    async (route) => {
      await delayed;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const submitted = page.waitForRequest('**/api/auth/delete-account');
    await confirm.click();
    await submitted;
    const rechecked = page.waitForResponse('**/api/auth/session');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await rechecked;
    await expect(section.getByRole('button', { name: 'Удаляем аккаунт…' })).toBeDisabled();
    await otherTab.bringToFront();
    await otherTab.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await otherTab.getByLabel('Пароль', { exact: true }).fill(password);
    await otherTab.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect(otherTab.getByText(email, { exact: true })).toBeVisible();
    await page.bringToFront();
    await expect(open).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Вакансии' })).toHaveCount(1);
  } finally {
    release();
  }
  await expect(section.getByRole('alert')).toContainText('Неверный пароль');
  await expect(input).toHaveValue('');
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await section.screenshot({ path: testInfo.outputPath(`delete-account-${width}.png`) });
  }
  await input.fill(password);
  await confirm.click();
  await expect(page).toHaveURL(/\/login$/);
  await otherTab.bringToFront();
  await expect(otherTab).toHaveURL(/\/login$/);
  expect(
    (await page.request.post('/api/auth/login', { headers, data: { email, password } })).status(),
  ).toBe(401);
});

test('rejects a stale confirmation when a different account uses the same password', async ({
  authEmails,
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const headers = { origin: new URL(baseURL).origin };
  const password = 'same-password-for-both';
  async function register(email: string) {
    const result = await page.request.post('/api/auth/register', {
      headers,
      data: { email, password, fullName: 'Демо JobScout' },
    });
    expect(result.status()).toBe(201);
  }
  await register(authEmails[0]);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Удалить аккаунт' }).click();
  await page.getByLabel('Текущий пароль').fill(password);
  await register(authEmails[1]);
  const response = page.waitForResponse((r) => r.url().endsWith('/api/auth/delete-account'));
  await page.getByRole('button', { name: 'Удалить навсегда' }).click();
  expect((await response).status()).toBe(409);
  await expect(page.getByText(authEmails[1], { exact: true })).toBeVisible();
  await expect(page.getByLabel('Текущий пароль')).toHaveCount(0);
  expect(
    (
      await page.request.post('/api/auth/login', {
        headers,
        data: { email: authEmails[0], password },
      })
    ).status(),
  ).toBe(200);
});
