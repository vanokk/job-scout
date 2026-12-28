import { expect, test, vi } from 'vitest';

import { scanTransaction } from '../../../../apps/api/src/database/retry-transaction';

function transactionFixture() {
  const events: string[] = [];
  const connection = {
    beginTransaction: vi.fn(async () => {
      events.push('begin');
    }),
    commit: vi.fn(async () => {
      events.push('commit');
    }),
    rollback: vi.fn(async () => {
      events.push('rollback');
    }),
    destroy: vi.fn(),
  };
  return { connection, events };
}

const lockTimeout = Object.assign(new Error('Lock wait timeout'), { code: 'ER_LOCK_WAIT_TIMEOUT' });
const deadlock = Object.assign(new Error('Deadlock'), { code: 'ER_LOCK_DEADLOCK' });
const rejected = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });

test('rolls back before retrying the entire transaction and commits the successful attempt', async () => {
  const { connection, events } = transactionFixture();
  const operation = vi.fn(async () => {
    events.push('operation');
    return 'saved';
  });
  operation.mockImplementationOnce(async () => {
    events.push('operation');
    throw lockTimeout;
  });
  await expect(scanTransaction(connection, operation)).resolves.toBe('saved');
  expect(events).toEqual(['begin', 'operation', 'rollback', 'begin', 'operation', 'commit']);
});

test.each([
  [deadlock, 3],
  [rejected, 1],
])('rolls back and bounds retries for %s', async (error, attempts) => {
  const { connection } = transactionFixture();
  const operation = vi.fn().mockRejectedValue(error);
  await expect(scanTransaction(connection, operation)).rejects.toBe(error);
  expect(operation).toHaveBeenCalledTimes(attempts);
  expect(connection.rollback).toHaveBeenCalledTimes(attempts);
  expect(connection.commit).not.toHaveBeenCalled();
});
