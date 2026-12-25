import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AuthPanel } from '../../features/auth/AuthPanel';
import { LogoutButton } from '../../features/auth/LogoutButton';
import { getAuthenticatedUser } from '../../features/auth/auth-api.server';
import { authLinkClass } from '../../features/auth/auth-styles';

export default async function AccountPage() {
  const token = (await cookies()).get('job_scout_session')?.value;
  const result = await getAuthenticatedUser(token).then(
    (user) => ({ user }),
    () => null,
  );

  if (!result) {
    return (
      <AuthPanel title="Аккаунт недоступен">
        <p role="alert">Сейчас проверить сессию не удалось.</p>
        <Link href="/account" className={authLinkClass}>
          Повторить попытку
        </Link>
      </AuthPanel>
    );
  }
  if (!result.user) redirect('/login');

  return (
    <AuthPanel title="Аккаунт">
      <p className="break-all text-slate-700">{result.user.email}</p>
      <LogoutButton />
    </AuthPanel>
  );
}
