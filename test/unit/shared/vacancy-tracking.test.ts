import {
  VACANCY_NOTE_MAX_LENGTH,
  VacancyIdSchema,
  VacancyStatusSchema,
  VacancyTrackingSchema,
  VacancyTrackingUpdateSchema,
} from '@job-scout/shared';
import { expect, test } from 'vitest';

test.each(VacancyStatusSchema.options)('allows updating the status to %s on its own', (status) => {
  expect(VacancyTrackingUpdateSchema.parse({ status })).toEqual({ status });
});

test('preserves note formatting and clears empty or whitespace-only notes', () => {
  const note = '  Договорились о встрече 🗓️\n  Повторить в пятницу. ';
  expect(VacancyTrackingUpdateSchema.parse({ note })).toEqual({ note });
  expect(VacancyTrackingUpdateSchema.parse({ note: null })).toEqual({ note: null });
  expect(VacancyTrackingUpdateSchema.parse({ note: '' })).toEqual({ note: null });
  expect(VacancyTrackingUpdateSchema.parse({ note: ' \n\t' })).toEqual({ note: null });
});

test('enforces the note limit in UTF-16 units and keeps legacy notes readable', () => {
  const note = '😀'.repeat(VACANCY_NOTE_MAX_LENGTH / 2);
  expect(VacancyTrackingUpdateSchema.safeParse({ note }).success).toBe(true);
  expect(VacancyTrackingUpdateSchema.safeParse({ note: note + 'a' }).success).toBe(false);
  expect(
    VacancyTrackingSchema.safeParse({
      id: '1',
      status: 'applied',
      note: note + 'a',
      appliedAt: '2026-01-02T03:04:05.001Z',
    }).success,
  ).toBe(true);
});

test.each([
  {},
  { note: undefined, status: undefined },
  { note: 123 },
  { status: 'sent' },
  { status: null },
  { status: 'applied', appliedAt: '2026-01-02T03:04:05.001Z' },
  { note: 'a', userId: '5' },
])('rejects invalid tracking input %j', (input) => {
  expect(VacancyTrackingUpdateSchema.safeParse(input).success).toBe(false);
});

test('validates canonical unsigned BIGINT vacancy IDs', () => {
  for (const id of ['1', '18446744073709551615']) {
    expect(VacancyIdSchema.parse(id)).toBe(id);
  }
  for (const id of ['0', '01', '-1', '1e3', '18446744073709551616', 1]) {
    expect(VacancyIdSchema.safeParse(id).success).toBe(false);
  }
});
