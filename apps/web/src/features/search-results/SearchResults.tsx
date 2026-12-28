'use client';

import type { SearchResults as SearchResultsData, VacancyResult } from '@job-scout/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { buttonClass } from '../../components/ui/form-styles';
import { searchResultsKey } from '../../lib/search-results-query-key';
import { SessionChanged } from '../../lib/session-changed';
import { fetchSearchResults } from './search-results-client';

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
  const { data, error, isPending, refetch } = useQuery({
    queryKey: searchResultsKey(userId),
    queryFn: ({ signal }) => fetchSearchResults(userId, signal),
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

  return (
    <section
      aria-labelledby="search-results-title"
      className="space-y-4 border-t border-slate-200 pt-5"
    >
      <h2 id="search-results-title" className="text-lg font-semibold">
        Вакансии
      </h2>
      {isPending && <p>Загружаем вакансии…</p>}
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
      {data && <ResultList data={data} />}
    </section>
  );
}

function ResultList({ data }: { data: SearchResultsData }) {
  const { latestScan, vacancies, isFixtureMode } = data;
  return (
    <>
      {isFixtureMode && <p className="text-sm text-slate-600">Локальные тестовые данные DOU.</p>}
      {latestScan ? (
        <ScanNotice scan={latestScan} />
      ) : (
        <p>Запустите поиск из сохранённого профиля.</p>
      )}
      {vacancies.length > 0 && (
        <ul className="space-y-3">
          {vacancies.map((vacancy) => (
            <VacancyItem key={vacancy.id} vacancy={vacancy} />
          ))}
        </ul>
      )}
    </>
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
