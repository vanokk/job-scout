'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import type { SearchCriteria, SearchProfile } from '@job-scout/shared';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { buttonClass, inputClass } from '../../../components/ui/form-styles';
import { SessionChanged } from '../../../lib/session-changed';
import { saveSearchProfile } from '../search-profile-client';
import {
  searchProfileFields,
  SearchProfileFormSchema,
  searchProfileValues,
} from '../search-profile-form';
import type { SearchProfileFormValues } from '../search-profile-form';
import { useStartScan } from '../useStartScan';

export function SearchProfileForm({
  profile,
  userId,
  onSessionChanged,
  isSessionVerified,
  hasActiveScans,
}: {
  profile: SearchProfile | null;
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
  hasActiveScans: boolean;
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<SearchProfileFormValues, unknown, SearchCriteria>({
    resolver: zodResolver(SearchProfileFormSchema),
    defaultValues: searchProfileValues(profile),
  });
  const request = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<'saved' | 'failed'>();
  const [profileId, setProfileId] = useState(profile?.id);
  const scan = useStartScan(userId, isSessionVerified, onSessionChanged);
  useEffect(() => {
    if (isSessionVerified) return () => request.current?.abort();
  }, [isSessionVerified]);

  async function submit(criteria: SearchCriteria) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setNotice(undefined);
    try {
      const saved = await saveSearchProfile(userId, criteria, controller.signal);
      if (controller.signal.aborted) return;
      scan.resetAfterSave();
      reset(searchProfileValues(saved));
      setProfileId(saved.id);
      setNotice('saved');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SessionChanged) onSessionChanged();
      else setNotice('failed');
    } finally {
      request.current = null;
    }
  }

  // React Hook Form retains the owner's values while fields are outside the DOM.
  if (!isSessionVerified) return null;

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(submit)(event)}
      className="space-y-4"
      aria-busy={isSubmitting}
    >
      <fieldset disabled={isSubmitting} className="min-w-0 space-y-4">
        <p className="text-sm text-slate-600">Все поля необязательны.</p>
        {searchProfileFields.map(({ name, label, hint }) => {
          const id = `search-${name}`;
          const error = errors[name]?.message;
          return (
            <div key={name} className="space-y-1">
              <label htmlFor={id} className="block text-sm font-medium">
                {label}
              </label>
              <input
                {...register(name)}
                id={id}
                type="text"
                autoComplete="off"
                className={inputClass}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
              />
              <p id={`${id}-hint`} className="text-sm text-slate-600">
                {hint}
              </p>
              {error && (
                <p id={`${id}-error`} role="alert" className="text-sm text-red-800">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={buttonClass} aria-disabled={isSubmitting}>
            {isSubmitting ? 'Сохранение…' : 'Сохранить профиль'}
          </button>
          <button
            type="button"
            className={`${buttonClass} disabled:opacity-60`}
            disabled={!profileId || scan.isStarting || hasActiveScans}
            aria-describedby={!profileId || isDirty ? 'start-scan-hint' : undefined}
            onClick={() => {
              if (profileId) void scan.start(profileId);
            }}
          >
            Найти
          </button>
          {(scan.isStarting || hasActiveScans) && (
            <p role="status" className="self-center text-sm text-slate-600">
              Идёт поиск
            </p>
          )}
        </div>
        {(!profileId || isDirty) && (
          <p id="start-scan-hint" className="text-sm text-slate-600">
            {profileId
              ? 'Поиск использует последнюю сохранённую версию профиля.'
              : 'Сохраните профиль, чтобы запустить поиск.'}
          </p>
        )}
      </fieldset>
      {notice === 'saved' && !isDirty && <p role="status">Профиль сохранён.</p>}
      {notice === 'failed' && (
        <p role="alert" className="text-sm text-red-800">
          Не удалось сохранить профиль. Попробуйте ещё раз.
        </p>
      )}
      {scan.message && <p role="status">{scan.message}</p>}
    </form>
  );
}
