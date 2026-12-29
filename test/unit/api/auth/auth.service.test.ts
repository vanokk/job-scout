import { createPool } from 'mysql2/promise';
import { expect, onTestFinished, test, vi } from 'vitest';

import { hashOpaqueToken, hashPassword } from '../../../../apps/api/src/auth/auth-crypto';
import { AuthService } from '../../../../apps/api/src/auth/auth.service';
import { LocalEmailAdapter } from '../../../../apps/api/src/auth/local-email.adapter';

test.each([
  { title: 'completes the deletion on retry', passwordChanged: false },
  { title: 'rejects the old password on retry', passwordChanged: true },
])('$title after rolling back a lock timeout', async ({ passwordChanged }) => {
  const userId = '9007199254740993';
  const sessionToken = 'session-token';
  const tokenHash = hashOpaqueToken(sessionToken);
  const password = 'deletion-password';
  const passwordHash = await hashPassword(password);
  const sessionRows = [[{ user_id: userId }]];
  const user = { id: userId, email_verified_at: new Date(), password_hash: passwordHash };
  const retryUser = {
    ...user,
    password_hash: passwordChanged ? await hashPassword('changed-password') : passwordHash,
  };
  const lockTimeout = Object.assign(new Error('Lock wait timeout'), {
    code: 'ER_LOCK_WAIT_TIMEOUT',
  });
  const connection = {
    beginTransaction: vi.fn(),
    execute: vi
      .fn()
      .mockResolvedValueOnce(sessionRows)
      .mockResolvedValueOnce([[user]])
      .mockResolvedValueOnce(sessionRows)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(lockTimeout)
      .mockResolvedValueOnce(sessionRows)
      .mockResolvedValueOnce([[retryUser]])
      .mockResolvedValueOnce(sessionRows)
      .mockResolvedValue([]),
    rollback: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn(),
    release: vi.fn(),
  };
  const pool = createPool({});
  const database = { pool, onModuleDestroy: () => pool.end() };
  onTestFinished(database.onModuleDestroy);
  const getConnection = vi.spyOn(pool, 'getConnection');
  vi.mocked(pool.getConnection, { partial: true }).mockResolvedValue(connection);
  const auth = new AuthService(database, new LocalEmailAdapter());

  const deletion = auth.deleteAccount(sessionToken, userId, password);
  if (passwordChanged) {
    await expect(deletion).rejects.toMatchObject({ code: 'invalid_credentials' });
  } else {
    await expect(deletion).resolves.toBeUndefined();
  }

  const lockUserAndSession = [
    [expect.stringContaining('FROM user_sessions'), [tokenHash]],
    [expect.stringContaining('FROM users WHERE id = ? FOR UPDATE'), [userId]],
    [expect.stringMatching(/FROM user_sessions[\s\S]+FOR UPDATE/), [tokenHash, userId]],
  ];
  const deleteStatements = [
    ['DELETE FROM user_vacancies WHERE user_id = ?', [userId]],
    ['DELETE FROM scan_jobs WHERE user_id = ?', [userId]],
    ['DELETE FROM search_profiles WHERE user_id = ?', [userId]],
    ['DELETE FROM users WHERE id = ?', [userId]],
  ];
  expect(connection.execute.mock.calls).toEqual([
    ...lockUserAndSession,
    ...deleteStatements.slice(0, 2),
    ...lockUserAndSession,
    ...(passwordChanged ? [] : deleteStatements),
  ]);
  expect(connection.rollback).toHaveBeenCalledTimes(passwordChanged ? 2 : 1);
  expect(connection.commit).toHaveBeenCalledTimes(passwordChanged ? 0 : 1);
  const secondCheckout = getConnection.mock.invocationCallOrder[1];
  if (secondCheckout === undefined) throw new Error('Expected a retry on a new checkout');
  expect(connection.rollback.mock.invocationCallOrder[0]).toBeLessThan(secondCheckout);
  expect(connection.release).toHaveBeenCalledTimes(2);
});
