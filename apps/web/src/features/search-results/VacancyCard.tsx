import { VACANCY_NOTE_MAX_LENGTH, VacancyStatusSchema } from '@job-scout/shared';
import type {
  SearchResults,
  VacancyResult,
  VacancyStatus,
  VacancyTrackingUpdate,
} from '@job-scout/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { buttonClass, inputClass, linkClass } from '../../components/ui/form-styles';
import { searchResultsKey } from '../../lib/search-results-query-key';
import { SessionChanged } from '../../lib/session-changed';
import { saveVacancyTracking } from './search-results-client';

export const vacancyStatuses: Record<VacancyStatus, string> = {
  new: 'Новая',
  interesting: 'Интересно',
  applied: 'Отклик отправлен',
  rejected: 'Отклонена',
  archived: 'В архиве',
};

const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeZone: 'UTC' });
const appliedFormat = new Intl.DateTimeFormat('ru', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

export function VacancyCard({
  vacancy,
  userId,
  onSessionChanged,
  isSessionVerified,
}: {
  vacancy: VacancyResult;
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
}) {
  const queryClient = useQueryClient();
  const formId = useId();
  const errorId = useId();
  const [isEditing, setIsEditing] = useState(false);
  const [draftStatus, setDraftStatus] = useState<VacancyStatus>();
  const [draftNote, setDraftNote] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState({ status: false, note: false });
  const status = draftStatus ?? vacancy.status;
  const note = draftNote ?? vacancy.note ?? '';
  const shouldSaveStatus = unconfirmed.status || status !== vacancy.status;
  const shouldSaveNote = unconfirmed.note || note !== (vacancy.note ?? '');

  const save = useMutation({
    mutationFn: (update: VacancyTrackingUpdate) => saveVacancyTracking(userId, vacancy.id, update),
    networkMode: 'always',
    onSuccess: async (tracking) => {
      const ownerResults = { queryKey: searchResultsKey(userId) };
      // Discard any result read before the write committed.
      await queryClient.cancelQueries(ownerResults);
      queryClient.setQueriesData<SearchResults>(
        ownerResults,
        (results) =>
          results && {
            ...results,
            vacancies: results.vacancies.map((row) =>
              row.id === tracking.id ? { ...row, ...tracking } : row,
            ),
          },
      );
      setDraftStatus(undefined);
      setDraftNote(undefined);
      setUnconfirmed({ status: false, note: false });
      void queryClient.invalidateQueries(ownerResults);
    },
    onError: (error, update) => {
      if (error instanceof SessionChanged) return;
      // The write may have committed even if the client did not receive a response.
      setUnconfirmed((current) => ({
        status: current.status || update.status !== undefined,
        note: current.note || update.note !== undefined,
      }));
    },
  });

  if (!isSessionVerified) return null;

  const hasError = save.isError && !(save.error instanceof SessionChanged);
  const canSave = !save.isPending && (shouldSaveStatus || shouldSaveNote);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    save.mutate(
      {
        status: shouldSaveStatus ? status : undefined,
        note: shouldSaveNote ? note : undefined,
      },
      {
        onError: (error) => {
          if (error instanceof SessionChanged) onSessionChanged();
        },
      },
    );
  }

  return (
    <li className="space-y-2 rounded-xl border border-slate-200 p-4">
      <a
        href={vacancy.url}
        className={`block break-words font-medium ${linkClass}`}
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
      {vacancy.appliedAt && (
        <p className="text-sm text-slate-700">
          Первый отклик{' '}
          <time dateTime={vacancy.appliedAt}>
            {appliedFormat.format(new Date(vacancy.appliedAt))} UTC
          </time>
        </p>
      )}
      <div className="border-t border-slate-200 pt-2">
        <button
          type="button"
          className={`text-sm font-medium ${linkClass}`}
          aria-expanded={isEditing}
          aria-controls={formId}
          onClick={() => setIsEditing((current) => !current)}
        >
          Статус и заметка
        </button>
        <form
          id={formId}
          className="space-y-3 pt-3"
          hidden={!isEditing}
          aria-busy={save.isPending}
          onSubmit={handleSubmit}
        >
          <fieldset className="min-w-0 space-y-3" disabled={save.isPending}>
            <label className="block space-y-1">
              <span className="block">Статус вакансии</span>
              <select
                className={inputClass}
                value={status}
                onChange={(event) => {
                  setDraftStatus(VacancyStatusSchema.parse(event.target.value));
                  save.reset();
                }}
              >
                {VacancyStatusSchema.options.map((value) => (
                  <option key={value} value={value}>
                    {vacancyStatuses[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="block">Заметка</span>
              <textarea
                className={`block ${inputClass}`}
                rows={3}
                maxLength={VACANCY_NOTE_MAX_LENGTH}
                value={note}
                onChange={(event) => {
                  setDraftNote(event.target.value);
                  save.reset();
                }}
              />
            </label>
          </fieldset>
          {hasError && (
            <p id={errorId} role="alert" className="text-sm text-red-800">
              Не удалось сохранить статус и заметку. Введённые данные сохранены в форме.
            </p>
          )}
          {save.isSuccess && (
            <p role="status" className="text-sm">
              Изменения сохранены.
            </p>
          )}
          <button
            type="submit"
            className={buttonClass}
            aria-disabled={!canSave}
            aria-describedby={hasError ? errorId : undefined}
          >
            {save.isPending
              ? 'Сохраняем…'
              : hasError
                ? 'Повторить сохранение'
                : 'Сохранить изменения'}
          </button>
        </form>
      </div>
    </li>
  );
}
