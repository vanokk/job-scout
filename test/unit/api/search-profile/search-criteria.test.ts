import { SearchProfileInputSchema } from '@job-scout/shared';
import { describe, expect, test } from 'vitest';

import { matchesSearchCriteria } from '../../../../apps/api/src/search-profile/matches-search-criteria';

describe('search criteria', () => {
  test('normalizes optional criteria and rejects fields outside the profile contract', () => {
    expect(SearchProfileInputSchema.parse({})).toEqual({
      role: '',
      requiredTechnologies: [],
      excludedKeywords: [],
    });
    expect(
      SearchProfileInputSchema.parse({
        role: '  BACKEND   Developer ',
        requiredTechnologies: [' C++ ', 'c++', '', '.NET'],
        excludedKeywords: [' Out  Staff ', 'out staff'],
      }),
    ).toEqual({
      role: 'BACKEND Developer',
      requiredTechnologies: ['C++', '.NET'],
      excludedKeywords: ['Out Staff'],
    });
    expect(SearchProfileInputSchema.safeParse({ userId: '23' }).success).toBe(false);
    expect(SearchProfileInputSchema.safeParse({ role: 'r'.repeat(151) }).success).toBe(false);
    expect(
      SearchProfileInputSchema.safeParse({ requiredTechnologies: ['x'.repeat(81)] }).success,
    ).toBe(false);
    expect(
      SearchProfileInputSchema.safeParse({ excludedKeywords: Array(31).fill('word') }).success,
    ).toBe(false);
  });

  test('matches the whole role phrase in the title and any technology in either field', () => {
    const criteria = SearchProfileInputSchema.parse({
      role: 'backend developer',
      requiredTechnologies: ['Java', 'Kotlin'],
      excludedKeywords: ['OUT STAFF'],
    });
    expect(
      matchesSearchCriteria({ title: 'Senior BACKEND   Developer', summary: 'KOTLIN.' }, criteria),
    ).toBe(true);
    expect(
      matchesSearchCriteria({ title: 'Java Backend Developer', summary: null }, criteria),
    ).toBe(true);
    expect(
      matchesSearchCriteria({ title: 'Kotlin developer', summary: 'backend developer' }, criteria),
    ).toBe(false);
    expect(
      matchesSearchCriteria({ title: 'Backend developer', summary: 'JavaScript' }, criteria),
    ).toBe(false);
    expect(matchesSearchCriteria({ title: 'Backend Java developer' }, criteria)).toBe(false);
  });

  test.each([
    ['Java', 'JavaScript', false],
    ['Java', 'ЯJava', false],
    ['Java', 'Java_17', false],
    ['Java', 'Java.', true],
    ['Java', '(JAVA/Kotlin)', true],
    ['C', 'C++', false],
    ['C++', 'C+++', false],
    ['C++', 'C++Builder', false],
    ['C++', '(c++).', true],
    ['C#', 'C#.', true],
    ['.NET', 'ASP.NET', false],
    ['.NET', '[.net 8]', true],
    ['Node', 'Node.js', false],
    ['Node.js', 'node.JS.', true],
    ['[JS]', '[JS]', true],
  ])('matches technology %s against %s', (technology, title, matches) => {
    const criteria = SearchProfileInputSchema.parse({ requiredTechnologies: [technology] });
    expect(matchesSearchCriteria({ title }, criteria)).toBe(matches);
  });

  test('applies exclusions in each text field and ignores unknown vacancy data', () => {
    const criteria = SearchProfileInputSchema.parse({ excludedKeywords: ['part time', 'senior'] });
    expect(matchesSearchCriteria({ title: 'Full time', summary: 'PART\nTIME' }, criteria)).toBe(
      false,
    );
    expect(matchesSearchCriteria({ title: 'Senior role' }, criteria)).toBe(false);
    const vacancy = {
      title: 'Developer',
      company: 'Senior Inc.',
      salary: null,
      publishedAt: null,
      location: null,
    };
    expect(matchesSearchCriteria(vacancy, criteria)).toBe(true);
    expect(matchesSearchCriteria(vacancy, SearchProfileInputSchema.parse({}))).toBe(true);
  });
});
