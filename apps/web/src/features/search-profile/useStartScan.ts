import type { SearchResults } from '@job-scout/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';

import { searchResultsKey } from '../../lib/search-results-query-key';
import { SessionChanged } from '../../lib/session-changed';
import { startScanJob } from './scan-job-client';

const messages = {
  profile_unavailable: 'Сохранённый профиль недоступен. Обновите страницу.',
  sources_unavailable: 'Для сохранённого профиля пока нет доступных источников.',
  rate_limited: 'Подождите секунду и повторите запуск.',
  key_conflict: 'Не удалось создать запуск. Попробуйте ещё раз.',
  unavailable: 'Не удалось подтвердить запуск. Попробуйте ещё раз.',
};

export function useStartScan(
  userId: string,
  isSessionVerified: boolean,
  onSessionChanged: () => void,
) {
  const queryClient = useQueryClient();
  const request = useRef<AbortController | null>(null);
  const pending = useRef<{ profileId: string; key: string } | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [notice, setNotice] = useState<keyof typeof messages>();
  useLayoutEffect(() => {
    if (isSessionVerified) return () => request.current?.abort();
  }, [isSessionVerified]);

  function resetAfterSave() {
    request.current?.abort();
    pending.current = null;
    setNotice(undefined);
  }

  async function start(profileId: string) {
    if (!isSessionVerified || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setNotice(undefined);
    setIsStarting(true);
    try {
      const key =
        pending.current?.profileId === profileId ? pending.current.key : crypto.randomUUID();
      pending.current = { profileId, key };
      const result = await startScanJob(userId, profileId, key, controller.signal);
      if (controller.signal.aborted) return;
      pending.current = null;
      if (result === 'started') {
        const filters = { queryKey: searchResultsKey(userId) };
        // A pending initial read can still contain the state before this scan existed.
        await queryClient.cancelQueries(filters);
        queryClient.setQueriesData<SearchResults>(filters, (data) =>
          data ? { ...data, hasActiveScans: true } : undefined,
        );
        await queryClient.invalidateQueries(filters);
      } else {
        setNotice(result);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SessionChanged) onSessionChanged();
      else setNotice('unavailable');
    } finally {
      request.current = null;
      setIsStarting(false);
    }
  }

  return {
    start,
    resetAfterSave,
    isStarting,
    message: notice === undefined ? undefined : messages[notice],
  };
}
