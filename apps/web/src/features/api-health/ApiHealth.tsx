'use client';

import { useEffect, useState } from 'react';

const HEALTH_PATH = '/api/health';
const CLIENT_TIMEOUT_MS = 5_000;

const statusDetails = {
  checking: {
    label: 'Проверяем',
    description: 'Ожидаем ответ от локального сервера.',
    badge: 'bg-brand-50 text-brand-700',
  },
  available: {
    label: 'Доступен',
    description: 'Сервер ответил, формат ответа подтверждён.',
    badge: 'bg-green-50 text-green-800',
  },
  unavailable: {
    label: 'Недоступен',
    description: 'Сервер не ответил или вернул неожиданные данные.',
    badge: 'bg-red-50 text-red-800',
  },
};

type HealthStatus = keyof typeof statusDetails;

export function ApiHealth() {
  const [status, setStatus] = useState<HealthStatus>('checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]);

    async function checkHealth() {
      try {
        const response = await fetch(HEALTH_PATH, { cache: 'no-store', signal });
        if (!controller.signal.aborted) {
          setStatus(response.ok ? 'available' : 'unavailable');
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus('unavailable');
        }
      }
    }

    void checkHealth();
    return () => controller.abort();
  }, [attempt]);

  function handleRetry() {
    if (status === 'checking') {
      return;
    }

    setStatus('checking');
    setAttempt((previous) => previous + 1);
  }

  const details = statusDetails[status];

  return (
    <section
      aria-labelledby="health-title"
      className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div>
          <h2 id="health-title" className="text-xl font-semibold tracking-tight">
            Состояние API
          </h2>
          <div role="status" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            {/* Light Badge adapted from TailAdmin Free. See apps/web/TAILADMIN-LICENSE. */}
            <span
              className={`inline-flex w-fit items-center gap-2 rounded-lg px-2.5 py-1 text-sm font-medium ${details.badge}`}
            >
              <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
              {details.label}
            </span>
            <p className="text-sm leading-relaxed text-slate-600">{details.description}</p>
          </div>
        </div>
        <button
          type="button"
          aria-disabled={status === 'checking'}
          onClick={handleRetry}
          className="min-h-11 w-full shrink-0 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-600 aria-disabled:cursor-wait aria-disabled:bg-brand-50 aria-disabled:text-brand-700 sm:w-auto"
        >
          Проверить снова
        </button>
      </div>
      <dl className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-slate-200 bg-slate-50 px-6 py-3 text-sm sm:px-8">
        <dt className="text-slate-600">Запрос проверки</dt>
        <dd className="font-medium text-slate-800">
          <code>GET {HEALTH_PATH}</code>
        </dd>
      </dl>
    </section>
  );
}
