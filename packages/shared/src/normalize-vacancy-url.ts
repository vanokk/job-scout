export function normalizeVacancyUrl(
  input: string,
  rules: { baseUrl: string; trackingParameters: readonly string[] },
): string | undefined {
  if (!input || input.length > 2048 || input.includes('\\')) return;
  if ([...input].some((char) => char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f)) return;
  const url = URL.parse(input, rules.baseUrl);
  const base = new URL(rules.baseUrl);
  if (!url || !['https:', 'http:'].includes(url.protocol)) return;
  if (url.hostname !== base.hostname || url.port || url.username || url.password) return;

  // Preserve order, multiplicity and original escaping of unrecognized parameters.
  const search = url.search
    .slice(1)
    .split('&')
    .filter((entry) => {
      const parameter = new URLSearchParams('?' + entry);
      return !rules.trackingParameters.some((name) => parameter.has(name));
    })
    .join('&');
  url.search = search ? '?' + search : '';
  return url.href.length <= 2048 ? url.href : undefined;
}
