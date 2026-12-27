import { expect, test as base } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { createPool } from 'mysql2/promise';
import { randomBytes, randomUUID } from 'node:crypto';

const staleEmailKey = 'playwright:stale-email';
const fullName = 'Олена Коваль';

const test = base.extend<{ authEmails: [string, string] }>({
  authEmails: async ({ browserName }, use) => {
    const email = `e2e-${browserName}-${randomUUID()}@example.test`;
    const emails: [string, string] = [
      email,
      `switched-${browserName}-${randomUUID()}@example.test`,
    ];
    const pool = createTestPool();
    try {
      await use(emails);
    } finally {
      try {
        await pool.execute('DELETE FROM users WHERE email IN (?, ?)', emails);
      } finally {
        await pool.end();
      }
    }
  },
});

test('registers and opens the account, then logs out and revokes sessions on password reset', async ({
  page,
  context,
  browser,
  authEmails: [email],
}) => {
  test.skip(process.env.PLAYWRIGHT_PRODUCTION === '1', 'Exercises the development inbox UI.');
  const password = 'first-password-123';
  const newPassword = 'second-password-456';

  await page.setViewportSize({ width: 375, height: 812 });
  const protectedResponse = await context.request.get('/account', { maxRedirects: 0 });
  expect(protectedResponse.status()).toBe(307);
  expect(protectedResponse.headers().location).toBe('/login');
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: 'Создать аккаунт' }).click();
  await expect(page.getByRole('link', { name: 'Подтвердить email' })).toHaveCount(0);
  await expect(page.getByText('Локальная тестовая почта')).toHaveCount(0);
  const oldPage = await context.request.get('/verify-email');
  expect(oldPage.status()).toBe(404);
  const oldVerification = await context.request.post('/api/auth/verify-email', {
    headers: { origin: new URL(page.url()).origin },
    data: {},
  });
  expect(oldVerification.status()).toBe(404);

  const submit = page.getByRole('button', { name: 'Зарегистрироваться' });
  const nameField = page.getByRole('textbox', { name: 'Полное имя' });
  const emailField = page.getByRole('textbox', { name: 'Email', exact: true });
  const passwordField = page.getByLabel('Пароль', { exact: true });
  const confirmField = page.getByLabel('Подтверждение пароля', { exact: true });
  const isRegistration = (url: string) => new URL(url).pathname === '/api/auth/register';
  let registrationRequests = 0;
  page.on('request', (request) => {
    if (isRegistration(request.url())) registrationRequests++;
  });

  await submit.click();
  await expect(nameField).toBeFocused();
  await expect(nameField).toHaveAttribute('aria-invalid', 'true');
  await nameField.fill(fullName);
  await emailField.fill(email);
  await passwordField.fill(password);
  await confirmField.fill(`${password} `);
  await submit.click();
  await expect(confirmField).toBeFocused();
  await expect(confirmField).toHaveAttribute('aria-invalid', 'true');
  await expect(confirmField).toHaveAccessibleDescription('Пароли не совпадают.');
  expect(registrationRequests).toBe(0);
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 768, height: 900 });
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoHorizontalOverflow(page);
  await confirmField.fill(password);
  const registered = page.waitForResponse((response) => isRegistration(response.url()));
  await submit.click();
  const registration = await registered;
  expect(registration.status()).toBe(201);
  expect(registration.request().postDataJSON()).toEqual({ fullName, email, password });
  expect(registrationRequests).toBe(1);
  await expect(page).toHaveURL('/account');
  await expect(page.getByText(email, { exact: true })).toBeVisible();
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
    await expect(page.getByRole('link', { name: 'Подтвердить email' })).toHaveCount(0);
    await page.goto('/register');
    await nameField.fill(fullName);
    await emailField.fill(email);
    await passwordField.fill(password);
    await confirmField.fill(password);
    await submit.click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: /^Этот email уже занят\. Укажите другой адрес\.$/ }),
    ).toBeVisible();
    await expect(page).toHaveURL('/register');
    expect((await context.request.get('/api/auth/session')).status()).toBe(401);
    await replayPage.reload();
    await expect(replayPage).toHaveURL(/\/login$/);

    await page.getByRole('link', { name: 'Войти', exact: true }).click();
    await expect(page).toHaveURL('/login');
    await expect(page.getByRole('heading', { name: 'Вход', exact: true })).toBeVisible();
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

for (const switchAccount of [false, true]) {
  test(`revalidates account on Back after another tab ${switchAccount ? 'switches accounts' : 'logs out'}`, async ({
    page,
    context,
    authEmails: [email, otherEmail],
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Playwright baseURL was not configured');
    const password = 'history-password-123';
    await createAccount(context, baseURL, email, password);
    if (switchAccount) await createAccount(context, baseURL, otherEmail, password);
    await observeEmailInsertions(page, email);
    await page.goto('/login');
    await login(page, email, password);
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.getByRole('link', { name: 'JobScout' }).click();
    await page.getByRole('link', { name: 'Аккаунт' }).click();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'JobScout' }).click();
    await expect(page).toHaveURL('/');

    const otherTab = await context.newPage();
    await otherTab.goto('/account');
    await otherTab.getByRole('button', { name: 'Выйти' }).click();
    await expect(otherTab).toHaveURL('/login');
    if (switchAccount) {
      await login(otherTab, otherEmail, password);
      await expect(otherTab.getByText(otherEmail, { exact: true })).toBeVisible();
    }

    await page.bringToFront();
    await expect(page.getByText(email, { exact: true })).toHaveCount(0);
    await armEmailObserver(page);
    await page.goBack();
    if (switchAccount) {
      await expect(page).toHaveURL('/account');
      await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
      const accountDocument = await context.request.get('/account');
      expect(accountDocument.ok()).toBe(true);
      expect(await accountDocument.text()).not.toContain(otherEmail);
    } else {
      await expect(page).toHaveURL('/login');
    }
    if (process.env.PLAYWRIGHT_PRODUCTION === '1') {
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    }
    await expectNoStaleEmail(page, email);
  });
}

for (const transport of [
  'BroadcastChannel',
  'storage events',
  'mixed windows',
  'dropped BroadcastChannel messages',
]) {
  test(`updates a visible account on switch and logout via ${transport}`, async ({
    page,
    context,
    authEmails: [email, otherEmail],
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Playwright baseURL was not configured');
    if (transport === 'storage events') {
      await context.addInitScript(() => {
        Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
      });
    } else if (transport === 'mixed windows') {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
      });
    } else if (transport === 'dropped BroadcastChannel messages') {
      await context.addInitScript(() => {
        const postMessage = BroadcastChannel.prototype.postMessage;
        BroadcastChannel.prototype.postMessage = function (message: unknown) {
          if (this.name !== 'job-scout-session') postMessage.call(this, message);
        };
      });
    }
    const password = 'active-account-password-123';
    await createAccount(context, baseURL, email, password);
    await createAccount(context, baseURL, otherEmail, password);
    await observeEmailInsertions(page, email);
    await page.goto('/login');
    await login(page, email, password);
    const popupOpened = page.waitForEvent('popup');
    await page.evaluate(() => {
      window.open('/login', '_blank', 'popup,width=800,height=700');
    });
    const popup = await popupOpened;
    await page.bringToFront();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    await expectVisibleDocuments(page, popup);

    const pageChanges = await page.evaluateHandle(() => {
      let changes = 0;
      window.addEventListener('focus', (event) => {
        if (event.isTrusted) changes++;
      });
      document.addEventListener('visibilitychange', () => changes++);
      return () => changes;
    });
    const previousSession = await delayNextSession(page);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(await previousSession.evaluate(({ emailReceived }) => emailReceived)).toBe(email);
    await expect(page.getByRole('status')).toHaveText('Проверяем сессию…');
    await expect(page.getByText(email, { exact: true })).toHaveCount(0);
    await armEmailObserver(page);

    await login(popup, otherEmail, password);
    await expect(popup.getByText(otherEmail, { exact: true })).toBeVisible();
    await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
    await previousSession.evaluate(async ({ release }) => {
      release();
      // Let the pending session handler and any resulting render finish.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    await expect(page.getByText(otherEmail, { exact: true })).toBeVisible();
    await expectNoStaleEmail(page, email);
    await expectVisibleDocuments(page, popup);

    await popup.getByRole('button', { name: 'Выйти' }).click();
    await expect(popup).toHaveURL('/login');
    await expect(page).toHaveURL('/login');
    await expect(page.getByText(otherEmail, { exact: true })).toHaveCount(0);
    await expectNoStaleEmail(page, email);
    await expectVisibleDocuments(page, popup);
    expect(await pageChanges.evaluate((read) => read())).toBe(0);
  });
}

async function delayNextSession(page: Page) {
  return page.evaluateHandle(() => {
    const fetch = window.fetch;
    let receiveEmail: ((email: string) => void) | undefined;
    const emailReceived = new Promise<string>((resolve) => {
      receiveEmail = resolve;
    });
    let release: (() => void) | undefined;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    window.fetch = async (input, init) => {
      if (input !== '/api/auth/session') return fetch(input, init);
      window.fetch = fetch;
      const response = await fetch(input, init);
      const readJson = response.json.bind(response);
      response.json = async () => {
        const body = await readJson();
        receiveEmail?.(body.email);
        // The response body has already arrived, so aborting fetch cannot stop its delivery here.
        await delayed;
        return body;
      };
      return response;
    };
    return { emailReceived, release: () => release?.() };
  });
}

async function expectVisibleDocuments(...pages: Page[]) {
  for (const page of pages) {
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
  }
}

async function observeEmailInsertions(page: Page, email: string) {
  await page.addInitScript(
    ({ email, key }) => {
      const containsEmail = (node: Node) => node.textContent?.includes(email);
      const observer = new MutationObserver((records) => {
        if (sessionStorage.getItem(key) !== 'armed') return;
        const seen = records.some(
          ({ type, target, oldValue, addedNodes }) =>
            (type === 'characterData' && (containsEmail(target) || oldValue?.includes(email))) ||
            Array.from(addedNodes).some(containsEmail),
        );
        if (seen) sessionStorage.setItem(key, 'seen');
      });
      observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        characterDataOldValue: true,
      });
    },
    { email, key: staleEmailKey },
  );
}

async function armEmailObserver(page: Page) {
  // Keep the observer armed across full reloads from the development server.
  await page.evaluate((key) => sessionStorage.setItem(key, 'armed'), staleEmailKey);
}

async function expectNoStaleEmail(page: Page, email: string) {
  await expect(page.getByText(email, { exact: true })).toHaveCount(0);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), staleEmailKey)).toBe('armed');
}

async function createAccount(
  context: BrowserContext,
  origin: string,
  email: string,
  password: string,
) {
  const registration = await context.request.post('/api/auth/register', {
    headers: { origin },
    data: { fullName, email, password },
  });
  expect(registration.status()).toBe(201);
}

function localInboxKey() {
  const key = process.env.PLAYWRIGHT_LOCAL_INBOX_KEY;
  if (!key) throw new Error('Playwright local inbox key was not initialized');
  return key;
}

async function useLocalEmail(page: Page, email: string) {
  await page.getByText('Локальная тестовая почта', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Email получателя' }).fill(email);
  await page.getByLabel('Ключ локальной почты').fill(localInboxKey());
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
  if (!['127.0.0.1', '::1', 'localhost'].includes(DB_TEST_HOST)) {
    throw new Error('DB_TEST_HOST must point to this machine');
  }
  return createPool({
    host: DB_TEST_HOST,
    port,
    user: DB_TEST_USER,
    password: DB_TEST_PASSWORD ?? '',
    database: DB_TEST_DATABASE,
    connectionLimit: 1,
  });
}
