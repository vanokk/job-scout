import Link from 'next/link';

import { ApiHealth } from '../features/api-health/ApiHealth';
import styles from './Home.module.css';

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="grid size-9 place-items-center rounded-xl bg-brand-600 text-lg font-bold text-white"
            >
              J
            </span>
            <span className="text-lg font-bold tracking-tight">JobScout</span>
          </div>
          <Link
            href="/account"
            className="text-sm font-semibold text-brand-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          >
            Аккаунт
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-5 py-8 sm:px-8 sm:py-12">
        <section
          className={`${styles.hero} rounded-3xl px-6 py-10 text-white sm:px-10 sm:py-14`}
          aria-labelledby="home-title"
        >
          <div className={styles.hero__radar} aria-hidden="true" />
          <h1
            id="home-title"
            className="max-w-lg text-3xl font-semibold tracking-tight sm:text-5xl"
          >
            Обзор JobScout
          </h1>
          <p className="mt-4 max-w-sm text-base leading-relaxed text-brand-100 sm:text-lg">
            Здесь можно проверить, отвечает ли локальный сервер JobScout.
          </p>
        </section>

        <ApiHealth />
      </main>
    </div>
  );
}
