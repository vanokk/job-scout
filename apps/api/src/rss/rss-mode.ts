export const DOU_FIXTURE_MODE = 'dou_fixture';
export const DJINNI_FIXTURE_MODE = 'djinni_fixture';
export const BOTH_FIXTURES_MODE = 'both_fixtures';
export const LIVE_RSS_MODE = 'live_rss';
export const DOU_SOURCE = 'dou';
export const DJINNI_SOURCE = 'djinni';

const fixtureSources = {
  [DOU_FIXTURE_MODE]: DOU_SOURCE,
  [DJINNI_FIXTURE_MODE]: DJINNI_SOURCE,
} as const;
export type SingleFixtureMode = keyof typeof fixtureSources;
export type FixtureMode = SingleFixtureMode | typeof BOTH_FIXTURES_MODE;
export type LocalRssMode = FixtureMode | typeof LIVE_RSS_MODE;
export type FixtureSource = (typeof fixtureSources)[SingleFixtureMode];

export function fixtureMode(
  env: { RSS_SOURCE_MODE?: string; NODE_ENV?: string } = process.env,
): FixtureMode | undefined {
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test')
    return;
  const mode = env.RSS_SOURCE_MODE;
  if (mode === DOU_FIXTURE_MODE || mode === DJINNI_FIXTURE_MODE || mode === BOTH_FIXTURES_MODE)
    return mode;
}

export function localRssMode(env = process.env): LocalRssMode | undefined {
  if (
    env.RSS_SOURCE_MODE === LIVE_RSS_MODE &&
    (env.NODE_ENV === undefined || env.NODE_ENV === 'development' || env.NODE_ENV === 'test')
  )
    return LIVE_RSS_MODE;
  return fixtureMode(env);
}

export function sourceForFixture(mode: SingleFixtureMode): FixtureSource {
  return fixtureSources[mode];
}

export function sourcesForLocalRss(mode: LocalRssMode): FixtureSource[] {
  return mode === BOTH_FIXTURES_MODE || mode === LIVE_RSS_MODE
    ? [DOU_SOURCE, DJINNI_SOURCE]
    : [sourceForFixture(mode)];
}

export function isDouFixtureMode(env = process.env): boolean {
  return fixtureMode(env) === DOU_FIXTURE_MODE;
}
