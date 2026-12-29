'use client';

import type { SearchProfile } from '@job-scout/shared';
import { useEffect, useState } from 'react';

import { buttonClass } from '../../../components/ui/form-styles';
import { SessionChanged } from '../../../lib/session-changed';
import { fetchSearchProfile } from '../search-profile-client';
import { SearchProfileForm } from './SearchProfileForm';

export function SearchProfileSettings({
  userId,
  onSessionChanged,
  isSessionVerified,
  hasActiveScans,
}: {
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
  hasActiveScans: boolean;
}) {
  const [profile, setProfile] = useState<SearchProfile | null | 'unavailable'>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isSessionVerified || profile !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchSearchProfile(userId, signal)
      .then((result) => {
        if (!signal.aborted) setProfile(result);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof SessionChanged) onSessionChanged();
        else setProfile('unavailable');
      });
    return () => controller.abort();
  }, [userId, onSessionChanged, isSessionVerified, profile, attempt]);

  return (
    <section
      hidden={!isSessionVerified}
      aria-labelledby="search-profile-title"
      className="space-y-4 border-t border-slate-200 pt-5"
    >
      <h2 id="search-profile-title" className="text-lg font-semibold">
        Профиль поиска
      </h2>
      {profile === undefined && <p role="status">Загружаем профиль…</p>}
      {profile === 'unavailable' && (
        <>
          <p role="alert">Не удалось загрузить профиль.</p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setProfile(undefined);
              setAttempt((current) => current + 1);
            }}
          >
            Повторить загрузку
          </button>
        </>
      )}
      {profile !== undefined && profile !== 'unavailable' && (
        <SearchProfileForm
          profile={profile}
          hasActiveScans={hasActiveScans}
          userId={userId}
          onSessionChanged={onSessionChanged}
          isSessionVerified={isSessionVerified}
        />
      )}
    </section>
  );
}
