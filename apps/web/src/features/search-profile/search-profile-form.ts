import {
  SEARCH_ROLE_MAX_LENGTH,
  SEARCH_TERM_LIMIT,
  SEARCH_TERM_MAX_LENGTH,
  normalizeSearchText,
  SearchTermListSchema,
} from '@job-scout/shared';
import type { SearchProfile } from '@job-scout/shared';
import { z } from 'zod';

const SearchTermInputSchema = z.string().transform((value, context) => {
  const terms = value.split(',').filter((term) => term.trim());
  const parsed = SearchTermListSchema.safeParse(terms);
  if (parsed.success) return parsed.data;
  context.addIssue({
    code: 'custom',
    message: `Укажите до ${SEARCH_TERM_LIMIT} значений длиной до ${SEARCH_TERM_MAX_LENGTH} символов каждое.`,
  });
  return z.NEVER;
});

export const SearchProfileFormSchema = z.strictObject({
  role: z
    .string()
    .transform(normalizeSearchText)
    .pipe(z.string().max(SEARCH_ROLE_MAX_LENGTH, `Укажите до ${SEARCH_ROLE_MAX_LENGTH} символов.`)),
  requiredTechnologies: SearchTermInputSchema,
  excludedKeywords: SearchTermInputSchema,
});

export type SearchProfileFormValues = z.input<typeof SearchProfileFormSchema>;

export const searchProfileFields: {
  name: keyof SearchProfileFormValues;
  label: string;
  hint: string;
}[] = [
  {
    name: 'role',
    label: 'Роль',
    hint: `Фраза в заголовке, до ${SEARCH_ROLE_MAX_LENGTH} символов.`,
  },
  {
    name: 'requiredTechnologies',
    label: 'Технологии',
    hint: 'Перечислите через запятую. Подойдёт любая из них.',
  },
  {
    name: 'excludedKeywords',
    label: 'Исключения',
    hint: 'Перечислите через запятую слова или фразы, которые исключают вакансию.',
  },
];

export function searchProfileValues(profile: SearchProfile | null): SearchProfileFormValues {
  return {
    role: profile?.criteria.role ?? '',
    requiredTechnologies: profile?.criteria.requiredTechnologies.join(', ') ?? '',
    excludedKeywords: profile?.criteria.excludedKeywords.join(', ') ?? '',
  };
}
