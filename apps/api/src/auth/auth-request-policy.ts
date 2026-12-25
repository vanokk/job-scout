import { timingSafeEqual } from 'node:crypto';

const AUTH_ATTEMPTS_PER_WINDOW = 10;
const AUTH_ADDRESS_ATTEMPTS_PER_WINDOW = 100;
const AUTH_WINDOW_MS = 60_000;

export function isAllowedAuthOrigin(
  origin: string | undefined,
  allowedOrigin: string | undefined,
  isProduction: boolean,
): boolean {
  if (!origin || origin !== allowedOrigin) return false;
  const url = URL.parse(origin);
  if (!url || url.origin !== origin) return false;
  return url.protocol === 'https:' || (!isProduction && isLoopbackHttpOrigin(origin));
}

export function isLoopbackHttpOrigin(origin: string | undefined): boolean {
  const url = origin ? URL.parse(origin) : null;
  return url?.protocol === 'http:' && url.origin === origin && url.hostname === '127.0.0.1';
}

export function matchesLocalInboxKey(candidate: unknown, configured: unknown): boolean {
  if (!isLocalInboxKey(configured) || !isLocalInboxKey(candidate)) return false;
  return timingSafeEqual(Buffer.from(candidate, 'ascii'), Buffer.from(configured, 'ascii'));
}

function isLocalInboxKey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && !/[^0-9a-f]/i.test(value);
}

export class AuthRateLimit {
  private readonly windows = new Map<string, AttemptWindow>();
  private pruneAt = 0;

  retryAfter(address: string, action: string, subject: string, now: number): number | undefined {
    if (now >= this.pruneAt) {
      for (const [key, window] of this.windows) {
        if (window.endsAt <= now) this.windows.delete(key);
      }
      this.pruneAt = now + AUTH_WINDOW_MS;
    }

    const addressKey = `${address}/${action}`;
    const subjectKey = `${addressKey}/${subject}`;
    const addressWindow = this.activeWindow(addressKey, now);
    const subjectWindow = this.activeWindow(subjectKey, now);
    const endsAt = Math.max(
      limitUntil(addressWindow, AUTH_ADDRESS_ATTEMPTS_PER_WINDOW),
      limitUntil(subjectWindow, AUTH_ATTEMPTS_PER_WINDOW),
    );
    if (endsAt > now) return Math.ceil((endsAt - now) / 1000);

    // Rejected requests to a single account do not spend the shared address budget.
    addressWindow.count += 1;
    subjectWindow.count += 1;
    this.windows.set(addressKey, addressWindow);
    this.windows.set(subjectKey, subjectWindow);
  }

  private activeWindow(key: string, now: number): AttemptWindow {
    const window = this.windows.get(key);
    if (window && window.endsAt > now) return window;
    return { count: 0, endsAt: now + AUTH_WINDOW_MS };
  }
}

type AttemptWindow = { count: number; endsAt: number };

function limitUntil(window: AttemptWindow, limit: number): number {
  return window.count >= limit ? window.endsAt : 0;
}
