import Link from 'next/link';
import type { ReactNode } from 'react';

import { authLinkClass } from '../auth-styles';

export function AuthPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-lg space-y-4 px-4 py-8 sm:px-6 sm:py-12">
      <Link href="/" className={authLinkClass}>
        JobScout
      </Link>
      <section
        aria-labelledby="auth-title"
        className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 sm:p-8"
      >
        <h1 id="auth-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}
