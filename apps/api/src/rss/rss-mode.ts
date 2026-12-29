export const DOU_FIXTURE_MODE = 'dou_fixture';
export const DJINNI_FIXTURE_MODE = 'djinni_fixture';
export const DOU_SOURCE = 'dou';
export const DJINNI_SOURCE = 'djinni';

const fixtureSources = { [DOU_FIXTURE_MODE]: DOU_SOURCE, [DJINNI_FIXTURE_MODE]: DJINNI_SOURCE };
export type FixtureMode = keyof typeof fixtureSources;
export type FixtureSource = (typeof fixtureSources)[FixtureMode];

export function fixtureMode(
  env: { RSS_SOURCE_MODE?: string; NODE_ENV?: string } = process.env,
): FixtureMode | undefined {
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test')
    return;
  const mode = env.RSS_SOURCE_MODE;
  if (mode === DOU_FIXTURE_MODE || mode === DJINNI_FIXTURE_MODE) return mode;
}

export function sourceForFixture(mode: FixtureMode): FixtureSource {
  return fixtureSources[mode];
}

export function isDouFixtureMode(env = process.env): boolean {
  return fixtureMode(env) === DOU_FIXTURE_MODE;
}
