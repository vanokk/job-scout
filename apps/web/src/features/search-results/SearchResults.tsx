'use client';

import { SearchResultsQuerySchema } from '@job-scout/shared';
import type {
  SearchResults as SearchResultsData,
  SearchResultsQuery,
  VacancyResult,
} from '@job-scout/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import { buttonClass, inputClass } from '../../components/ui/form-styles';
import { searchResultsKey } from '../../lib/search-results-query-key';
import { SessionChanged } from '../../lib/session-changed';
import { fetchSearchResults, searchResultsParams } from './search-results-client';

const scanMessages = {
  queued: 'Поиск поставлен в очередь.',
  running: 'Поиск выполняется.',
  completed: 'Поиск завершён.',
  partial_failed: 'Поиск завершён. Некоторые источники вернули ошибку.',
  failed: 'Поиск завершился с ошибкой.',
};

const vacancyStatuses = {
  new: 'Новая',
  interesting: 'Интересно',
  applied: 'Отклик отправлен',
  rejected: 'Отклонена',
  archived: 'В архиве',
};

const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeZone: 'UTC' });

export function SearchResults({
  userId,
  onSessionChanged,
}: {
  userId: string;
  onSessionChanged: () => void;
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

  const sources = data?.sources ?? [];
  const canGoForward = !isPlaceholderData && data?.hasNextPage === true;

  return (
    <section
      aria-labelledby="search-results-title"
      className="space-y-4 border-t border-slate-200 pt-5"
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
      {(isPending || isPlaceholderData) && <p role="status">Загружаем вакансии…</p>}
      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-red-800">
            Не удалось загрузить результаты поиска.
          </p>
          <button type="button" className={buttonClass} onClick={() => void refetch()}>
            Повторить загрузку вакансий
          </button>
        </div>
      )}
      {data && (
        <>
          {data.isFixtureMode && (
            <p className="text-sm text-slate-600">Локальные тестовые данные DOU.</p>
          )}
          {data.latestScan && <ScanNotice scan={data.latestScan} />}
          {!isPlaceholderData && <ResultList data={data} query={query} />}
        </>
      )}
      {(query.page > 1 || data?.hasNextPage) && (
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

function ResultList({ data, query }: { data: SearchResultsData; query: SearchResultsQuery }) {
  if (data.vacancies.length === 0) {
    if (query.page > 1) return <p>На этой странице нет вакансий.</p>;
    if (query.status || query.source) return <p>По выбранным фильтрам вакансий нет.</p>;
    if (!data.latestScan) return <p>Запустите поиск из сохранённого профиля.</p>;
    return <p>В списке пока нет вакансий.</p>;
  }

  return (
    <ul className="space-y-3">
      {data.vacancies.map((vacancy) => (
        <VacancyItem key={vacancy.id} vacancy={vacancy} />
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

function VacancyItem({ vacancy }: { vacancy: VacancyResult }) {
  return (
    <li className="space-y-1 rounded-xl border border-slate-200 p-4">
      <a
        href={vacancy.url}
        className="block break-words font-medium text-sky-800 underline"
        target="_blank"
        rel="noopener noreferrer"
      >
        {vacancy.title}
      </a>
      {vacancy.company && <p className="break-words text-sm text-slate-700">{vacancy.company}</p>}
      <p className="flex flex-wrap gap-x-3 text-sm text-slate-700">
        <span>{vacancy.source}</span>
        {vacancy.publishedAt && (
          <time dateTime={vacancy.publishedAt}>
            {dateFormat.format(new Date(vacancy.publishedAt))}
          </time>
        )}
        <span>{vacancyStatuses[vacancy.status]}</span>
      </p>
    </li>
  );
}
