import { useLayoutEffect, useRef, useState } from 'react';

import { startScanJob } from './scan-job-client';
import { ProfileSessionChanged } from './search-profile-client';

const messages = {
  queued: 'Поиск поставлен в очередь.',
  running: 'Поиск выполняется.',
  completed: 'Поиск завершён.',
  partial_failed: 'Поиск завершён. Некоторые источники вернули ошибку.',
  failed: 'Поиск завершился с ошибкой.',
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
      setNotice(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ProfileSessionChanged) onSessionChanged();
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
