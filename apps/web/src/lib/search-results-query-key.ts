export function searchResultsKey(userId: string) {
  return ['search-results', userId] as const;
}
