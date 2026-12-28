import { normalizeSearchText } from '@job-scout/shared';
import type { SearchCriteria } from '@job-scout/shared';

type VacancyText = { title: string; summary?: string | null };

export function matchesSearchCriteria(vacancy: VacancyText, criteria: SearchCriteria): boolean {
  const title = normalizeSearchText(vacancy.title).toLowerCase();
  const summary = normalizeSearchText(vacancy.summary ?? '').toLowerCase();
  const texts = [title, summary];
  const role = criteria.role.toLowerCase();

  if (role && !title.includes(role)) return false;
  if (
    criteria.excludedKeywords.some((word) =>
      texts.some((text) => text.includes(word.toLowerCase())),
    )
  ) {
    return false;
  }
  return (
    criteria.requiredTechnologies.length === 0 ||
    criteria.requiredTechnologies.some((technology) => {
      const pattern = technologyPattern(technology.toLowerCase());
      return texts.some((text) => pattern.test(text));
    })
  );
}

function technologyPattern(technology: string): RegExp {
  const escaped = technology.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameCharacter = '[\\p{L}\\p{M}\\p{N}_+#]';
  // Keep internal dots (Node.js, .NET) within a name while allowing a sentence-ending dot.
  return new RegExp(
    `(?<!${nameCharacter}|\\.)${escaped}(?!${nameCharacter}|\\.${nameCharacter})`,
    'u',
  );
}
