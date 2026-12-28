export const DOU_FIXTURE_MODE = 'dou_fixture';
export const DOU_SOURCE = 'dou';

export function isDouFixtureMode(
  env: { RSS_SOURCE_MODE?: string; NODE_ENV?: string } = process.env,
): boolean {
  return (
    env.RSS_SOURCE_MODE === DOU_FIXTURE_MODE &&
    (env.NODE_ENV === undefined || env.NODE_ENV === 'development' || env.NODE_ENV === 'test')
  );
}
