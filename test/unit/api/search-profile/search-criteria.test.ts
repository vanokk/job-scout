import { SearchCriteriaSchema } from '@job-scout/shared';
import { describe, expect, test } from 'vitest';

import { matchesSearchCriteria } from '../../../../apps/api/src/search-profile/matches-search-criteria';

const emptyCriteria = { role: '', requiredTechnologies: [], excludedKeywords: [] };

describe('search criteria', () => {
  test('accepts explicit empty criteria and rejects omitted or unsupported fields', () => {
    expect(SearchCriteriaSchema.parse(emptyCriteria)).toEqual(emptyCriteria);
    expect(SearchCriteriaSchema.safeParse({}).success).toBe(false);
    expect(SearchCriteriaSchema.safeParse({ role: '', requiredTechnologies: [] }).success).toBe(
      false,
    );
    expect(
      SearchCriteriaSchema.parse({
        role: '  BACKEND   Developer ',
        requiredTechnologies: [' C++ ', 'c++', '', '.NET'],
        excludedKeywords: [' Out  Staff ', 'out staff'],
      }),
    ).toEqual({
      role: 'BACKEND Developer',
      requiredTechnologies: ['C++', '.NET'],
      excludedKeywords: ['Out Staff'],
    });
    expect(SearchCriteriaSchema.safeParse({ ...emptyCriteria, userId: '23' }).success).toBe(false);
    expect(
      SearchCriteriaSchema.safeParse({ ...emptyCriteria, role: 'r'.repeat(151) }).success,
    ).toBe(false);
    expect(
      SearchCriteriaSchema.safeParse({ ...emptyCriteria, requiredTechnologies: ['x'.repeat(81)] })
        .success,
    ).toBe(false);
    expect(
      SearchCriteriaSchema.safeParse({ ...emptyCriteria, excludedKeywords: Array(31).fill('word') })
        .success,
    ).toBe(false);
  });

  test('matches the whole role phrase in the title and any technology in either field', () => {
    const criteria = SearchCriteriaSchema.parse({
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
    const criteria = SearchCriteriaSchema.parse({
      ...emptyCriteria,
      requiredTechnologies: [technology],
    });
    expect(matchesSearchCriteria({ title }, criteria)).toBe(matches);
  });

  test('applies exclusions in each text field and ignores unknown vacancy data', () => {
    const criteria = SearchCriteriaSchema.parse({
      ...emptyCriteria,
      excludedKeywords: ['part time', 'senior'],
    });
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
    expect(matchesSearchCriteria(vacancy, SearchCriteriaSchema.parse(emptyCriteria))).toBe(true);
  });
});
