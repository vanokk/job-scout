import { afterEach, expect, test, vi } from 'vitest';

import {
  postAuth,
  subscribeToAuthSessionChanges,
} from '../../../../apps/web/src/features/auth/auth-client';

afterEach(() => vi.unstubAllGlobals());

test('refreshes once per session change when notifications interleave across transports', () => {
  const browserWindow = new EventTarget();
  const channel = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('window', browserWindow);
  vi.stubGlobal('BroadcastChannel', function BroadcastChannel() {
    return channel;
  });
  const refresh = vi.fn();
  const unsubscribe = subscribeToAuthSessionChanges(refresh);

  function notifyStorage(id: string) {
    browserWindow.dispatchEvent(
      Object.assign(new Event('storage'), { key: 'job-scout-session', newValue: id }),
    );
  }

  channel.dispatchEvent(new MessageEvent('message', { data: 'first' }));
  expect(refresh).toHaveBeenCalledTimes(1);
  notifyStorage('second');
  expect(refresh).toHaveBeenCalledTimes(2);

  notifyStorage('first');
  channel.dispatchEvent(new MessageEvent('message', { data: 'second' }));
  expect(refresh).toHaveBeenCalledTimes(2);
  unsubscribe();
});

test.each(['login', 'register'] as const)(
  'notifies other tabs and skips an unused successful %s response body',
  async (action) => {
    const setItem = vi.fn();
    const json = vi.fn(async () => {
      throw new Error('connection closed while reading response body');
    });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: { setItem } }));
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: action === 'register' ? 201 : 200,
      json,
    }));

    await expect(
      postAuth(action, { email: 'account-b@example.test', password: 'secret' }),
    ).resolves.toBeUndefined();
    expect(setItem).toHaveBeenCalledWith('job-scout-session', expect.any(String));
    expect(json).not.toHaveBeenCalled();
  },
);

test('shows reset success when a successful response body is interrupted', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: { setItem } }));
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error('connection closed while reading response body');
    },
  }));

  await expect(
    postAuth('password-reset/confirm', { token: 'used-token', password: 'new-password-123' }),
  ).resolves.toEqual({ message: 'Пароль изменён.' });
  expect(setItem).toHaveBeenCalledWith('job-scout-session', expect.any(String));
});
