import { expect, test } from 'vitest';

import {
  SearchProfileFormSchema,
  searchProfileValues,
} from '../../../../apps/web/src/features/search-profile/search-profile-form';

test('converts empty and comma-separated fields to the API criteria', () => {
  expect(SearchProfileFormSchema.parse(searchProfileValues(null))).toEqual({
    role: '',
    requiredTechnologies: [],
    excludedKeywords: [],
  });
  expect(
    SearchProfileFormSchema.parse({
      role: '  Software    Engineer  ',
      requiredTechnologies: ' .NET,,  C++, .net ',
      excludedKeywords: ',  Part time, ',
    }),
  ).toEqual({
    role: 'Software Engineer',
    requiredTechnologies: ['.NET', 'C++'],
    excludedKeywords: ['Part time'],
  });
});

test('associates validation messages with the fields of the form', () => {
  const result = SearchProfileFormSchema.safeParse({
    role: 'x'.repeat(151),
    requiredTechnologies: 'x'.repeat(81),
    excludedKeywords: '',
  });
  expect(result.error?.issues.map(({ path }) => path)).toEqual([
    ['role'],
    ['requiredTechnologies'],
  ]);
});
