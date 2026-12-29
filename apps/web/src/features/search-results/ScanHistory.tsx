import { SCAN_HISTORY_LIMIT } from '@job-scout/shared';
import type { ScanErrorCode, ScanHistoryEntry } from '@job-scout/shared';

const labels = {
  queued: 'В очереди',
  running: 'В работе',
  completed: 'Завершён',
  partial_failed: 'Частичный результат',
  failed: 'Ошибка',
};

const errors: Record<ScanErrorCode, string> = {
  scan_expired: 'Истекло время поиска.',
  scan_attempts_exhausted: 'Исчерпаны попытки загрузки.',
  scan_lease_expired: 'Обработка прервалась.',
  source_timeout: 'Источник не ответил вовремя.',
  source_error: 'Не удалось получить данные источника.',
  source_disabled: 'Источник отключён.',
  source_handler_unavailable: 'Обработка источника недоступна.',
  invalid_rss: 'Лента RSS повреждена или превышает допустимый размер.',
  vacancy_identity_conflict: 'Обнаружен конфликт идентификаторов вакансии.',
  invalid_scan_snapshot: 'Не удалось прочитать параметры поиска.',
};

export function scanErrorMessage(code: ScanErrorCode | null) {
  return code ? errors[code] : 'Не удалось обработать все источники.';
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });

export function ScanHistory({ entries }: { entries: ScanHistoryEntry[] }) {
  return (
    <details className="rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-semibold focus-visible:outline-2">
        История поиска
      </summary>
      {entries.length === 0 ? (
        <p className="mt-2">Запусков пока нет. Нажмите «Найти» в профиле.</p>
      ) : (
        <>
          <p className="mt-2 text-slate-600">
            Последние {SCAN_HISTORY_LIMIT} запусков по местному времени. До завершения поиска числа
            могут измениться.
          </p>
          <ol aria-label="Запуски поиска" className="divide-y divide-slate-200">
            {entries.map((scan) => (
              <li key={scan.id} className="space-y-1 py-3 last:pb-0">
                <div className="flex flex-wrap justify-between gap-2">
                  <time dateTime={scan.createdAt}>
                    {dateFormat.format(new Date(scan.createdAt))}
                  </time>
                  <span className="font-medium">{labels[scan.status]}</span>
                </div>
                <p className="flex flex-wrap gap-x-4 tabular-nums">
                  <span>Найдено {scan.foundCount}</span>
                  <span>Подходящих {scan.matchedCount}</span>
                  <span>Новых {scan.newCount}</span>
                </p>
                {(scan.status === 'failed' || scan.status === 'partial_failed') && (
                  <p className="text-red-800">{scanErrorMessage(scan.errorCode)}</p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}
