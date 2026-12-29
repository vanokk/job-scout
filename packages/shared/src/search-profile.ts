import { z } from 'zod';

export const SEARCH_PROFILE_OWNER_HEADER = 'x-jobscout-profile-owner';
export const SEARCH_ROLE_MAX_LENGTH = 150;
export const SEARCH_TERM_MAX_LENGTH = 80;
export const SEARCH_TERM_LIMIT = 30;

export function normalizeSearchText(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

const SearchRoleSchema = z
  .string()
  .transform(normalizeSearchText)
  .pipe(z.string().max(SEARCH_ROLE_MAX_LENGTH));
const SearchTermSchema = z
  .string()
  .transform(normalizeSearchText)
  .pipe(
    z
      .string()
      .max(SEARCH_TERM_MAX_LENGTH)
      .refine((value) => !value.includes(',')),
  );

export const SearchTermListSchema = z
  .array(SearchTermSchema)
  .max(SEARCH_TERM_LIMIT)
  .transform((terms) => {
    const unique = new Map<string, string>();
    for (const term of terms) {
      const key = term.toLowerCase();
      if (term && !unique.has(key)) unique.set(key, term);
    }
    return [...unique.values()];
  })
  .readonly();

export const SearchCriteriaSchema = z
  .strictObject({
    role: SearchRoleSchema,
    requiredTechnologies: SearchTermListSchema,
    excludedKeywords: SearchTermListSchema,
  })
  .readonly();

export const SearchProfileSchema = z.strictObject({
  id: z.string().regex(/^[1-9]\d{0,19}$/),
  criteria: SearchCriteriaSchema,
  enabledSources: z.array(z.string().min(1).max(32)).readonly(),
});

export const SearchProfileResponseSchema = z.strictObject({
  profile: SearchProfileSchema.nullable(),
});

export type SearchCriteria = z.infer<typeof SearchCriteriaSchema>;
export type SearchProfile = z.infer<typeof SearchProfileSchema>;

const SearchProfileSnapshotV1Schema = z
  .strictObject({
    version: z.literal(1),
    criteria: SearchCriteriaSchema,
    sources: SearchProfileSchema.shape.enabledSources,
    globalExclusions: z.strictObject({ excludedCompanies: z.tuple([]).readonly() }).readonly(),
  })
  .readonly();

const DouFixtureSnapshotSchema = z
  .strictObject({
    ...SearchProfileSnapshotV1Schema.unwrap().shape,
    version: z.literal(2),
    mode: z.literal('dou_fixture'),
    sources: z.tuple([z.literal('dou')]).readonly(),
  })
  .readonly();

const DjinniFixtureSnapshotSchema = z
  .strictObject({
    ...SearchProfileSnapshotV1Schema.unwrap().shape,
    version: z.literal(3),
    mode: z.literal('djinni_fixture'),
    sources: z.tuple([z.literal('djinni')]).readonly(),
  })
  .readonly();

const BothFixturesSnapshotSchema = z
  .strictObject({
    ...SearchProfileSnapshotV1Schema.unwrap().shape,
    version: z.literal(4),
    mode: z.literal('both_fixtures'),
    sources: z
      .array(z.enum(['dou', 'djinni']))
      .min(1)
      .max(2)
      .refine((sources) => new Set(sources).size === sources.length)
      .readonly(),
  })
  .readonly();

const LiveRssSnapshotSchema = BothFixturesSnapshotSchema.unwrap()
  .extend({ version: z.literal(5), mode: z.literal('live_rss') })
  .readonly();

export const SearchProfileSnapshotSchema = z.discriminatedUnion('version', [
  SearchProfileSnapshotV1Schema,
  DouFixtureSnapshotSchema,
  DjinniFixtureSnapshotSchema,
  BothFixturesSnapshotSchema,
  LiveRssSnapshotSchema,
]);

export type SearchProfileSnapshot = z.infer<typeof SearchProfileSnapshotSchema>;
