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

test('notifies other tabs before reading a successful session-change response body', async () => {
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
    postAuth('login', { email: 'account-b@example.test', password: 'secret' }),
  ).rejects.toThrow('connection closed while reading response body');
  expect(setItem).toHaveBeenCalledWith('job-scout-session', expect.any(String));
});
