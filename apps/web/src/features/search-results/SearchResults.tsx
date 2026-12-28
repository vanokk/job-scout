'use client';

import { SearchResultsQuerySchema } from '@job-scout/shared';
import type { SearchResults as SearchResultsData, SearchResultsQuery } from '@job-scout/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import { buttonClass, inputClass } from '../../components/ui/form-styles';
import { searchResultsKey } from '../../lib/search-results-query-key';
import { SessionChanged } from '../../lib/session-changed';
import { fetchSearchResults, searchResultsParams } from './search-results-client';
import { VacancyCard, vacancyStatuses } from './VacancyCard';

const scanMessages = {
  queued: 'Поиск поставлен в очередь.',
  running: 'Поиск выполняется.',
  completed: 'Поиск завершён.',
  partial_failed: 'Поиск завершён. Некоторые источники вернули ошибку.',
  failed: 'Поиск завершился с ошибкой.',
};

export function SearchResults({
  userId,
  onSessionChanged,
  isSessionVerified,
}: {
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
}) {
  const searchParams = useSearchParams();
  const parsed = SearchResultsQuerySchema.safeParse({
    page: searchParams.get('page') ?? undefined,
    status: searchParams.get('status') ?? undefined,
    source: searchParams.get('source') ?? undefined,
  });
  const query = parsed.data ?? { page: 1 };

  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: [...searchResultsKey(userId), query],
    queryFn: ({ signal }) => fetchSearchResults(userId, query, signal),
    enabled: isSessionVerified,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) => {
      const status = state.data?.latestScan?.status;
      return status === 'queued' || status === 'running' ? 1000 : false;
    },
    retry: false,
  });
  const sessionChanged = error instanceof SessionChanged;
  useEffect(() => {
    if (sessionChanged) onSessionChanged();
  }, [sessionChanged, onSessionChanged]);
  if (sessionChanged) return null;

  function updateQuery(next: SearchResultsQuery) {
    const url = new URL(window.location.href);
    const params = searchResultsParams(next);
    for (const key of ['page', 'status', 'source']) url.searchParams.delete(key);
    for (const [key, value] of params) url.searchParams.set(key, value);
    window.history.pushState(null, '', url);
  }

  const sources = isSessionVerified ? (data?.sources ?? []) : [];
  const canGoForward = !isPlaceholderData && data?.hasNextPage === true;

  return (
    <section
      aria-labelledby="search-results-title"
      className="space-y-4 border-t border-slate-200 pt-5"
      hidden={!isSessionVerified}
    >
      <h2 id="search-results-title" className="text-lg font-semibold">
        Вакансии
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="block">Статус</span>
          <select
            className={inputClass}
            value={query.status ?? ''}
            onChange={(event) => {
              const status = SearchResultsQuerySchema.shape.status.safeParse(
                event.target.value || undefined,
              );
              if (status.success) updateQuery({ ...query, status: status.data, page: 1 });
            }}
          >
            <option value="">Все статусы</option>
            {Object.entries(vacancyStatuses).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="block">Источник</span>
          <select
            className={inputClass}
            value={query.source ?? ''}
            onChange={(event) => {
              updateQuery({ ...query, source: event.target.value || undefined, page: 1 });
            }}
          >
            <option value="">Все источники</option>
            {query.source && !sources.some(({ code }) => code === query.source) && (
              <option value={query.source}>{query.source}</option>
            )}
            {sources.map(({ code, name }) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {isSessionVerified && (isPending || isPlaceholderData) && (
        <p role="status">Загружаем вакансии…</p>
      )}
      {isSessionVerified && error && (
        <div className="space-y-2">
          <p role="alert" className="text-red-800">
            Не удалось загрузить результаты поиска.
          </p>
          <button type="button" className={buttonClass} onClick={() => void refetch()}>
            Повторить загрузку вакансий
          </button>
        </div>
      )}
      {isSessionVerified && data && (
        <>
          {data.isFixtureMode && (
            <p className="text-sm text-slate-600">Локальные тестовые данные DOU.</p>
          )}
          {data.latestScan && <ScanNotice scan={data.latestScan} />}
        </>
      )}
      {data && !isPlaceholderData && (
        <ResultList
          data={data}
          query={query}
          userId={userId}
          onSessionChanged={onSessionChanged}
          isSessionVerified={isSessionVerified}
        />
      )}
      {isSessionVerified && (query.page > 1 || data?.hasNextPage) && (
        <nav aria-label="Страницы вакансий" className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonClass}
            aria-disabled={query.page === 1}
            onClick={() => {
              if (query.page > 1) updateQuery({ ...query, page: query.page - 1 });
            }}
          >
            Назад
          </button>
          <span aria-live="polite">Страница {query.page}</span>
          <button
            type="button"
            className={buttonClass}
            aria-disabled={!canGoForward}
            onClick={() => {
              if (canGoForward) updateQuery({ ...query, page: query.page + 1 });
            }}
          >
            Вперёд
          </button>
        </nav>
      )}
    </section>
  );
}

function ResultList({
  data,
  query,
  userId,
  onSessionChanged,
  isSessionVerified,
}: {
  data: SearchResultsData;
  query: SearchResultsQuery;
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
}) {
  const vacancies = data.vacancies.filter(({ status }) => !query.status || query.status === status);
  if (vacancies.length === 0) {
    if (!isSessionVerified) return null;
    if (query.page > 1) return <p>На этой странице нет вакансий.</p>;
    if (query.status || query.source) return <p>По выбранным фильтрам вакансий нет.</p>;
    if (!data.latestScan) return <p>Запустите поиск из сохранённого профиля.</p>;
    return <p>В списке пока нет вакансий.</p>;
  }

  return (
    <ul className="space-y-3">
      {vacancies.map((vacancy) => (
        <VacancyCard
          key={vacancy.id}
          vacancy={vacancy}
          userId={userId}
          onSessionChanged={onSessionChanged}
          isSessionVerified={isSessionVerified}
        />
      ))}
    </ul>
  );
}

function ScanNotice({ scan }: { scan: NonNullable<SearchResultsData['latestScan']> }) {
  if (scan.status === 'failed' || scan.status === 'partial_failed') {
    return (
      <p role="alert" className="text-red-800">
        {scanMessages[scan.status]}
        {scan.errorCode === 'invalid_rss' &&
          ' Лента RSS повреждена или превышает допустимый размер.'}
        {scan.errorCode === 'vacancy_identity_conflict' &&
          ' Обнаружен конфликт идентификаторов вакансии.'}
      </p>
    );
  }
  return (
    <p role="status">
      {scanMessages[scan.status]}
      {scan.status === 'completed' && scan.matchedCount === 0 && ' Совпадений нет.'}
    </p>
  );
}
