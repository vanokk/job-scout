import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AccountSession } from '../../features/auth/components/AccountSession';
import { fetchAuthApi, sessionCookieHeader } from '../../features/auth/auth-api.server';
import { AuthPanel } from '../../features/auth/components/AuthPanel';

export default async function AccountPage() {
  const token = (await cookies()).get('job_scout_session')?.value;
  const headers = sessionCookieHeader(token);
  if (!headers.cookie) redirect('/login');

  let unauthenticated = false;
  try {
    const response = await fetchAuthApi('session', { headers });
    unauthenticated = response.status === 401;
  } catch {
    // AccountSession shows a retry state if the API is temporarily unavailable.
  }
  if (unauthenticated) redirect('/login');

  // App Router history can restore this page after the browser's session changes.
  return (
    <AuthPanel title="Аккаунт">
      <AccountSession />
    </AuthPanel>
  );
}
