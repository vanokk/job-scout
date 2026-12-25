import { AccountSession } from '../../features/auth/AccountSession';
import { AuthPanel } from '../../features/auth/AuthPanel';

export default function AccountPage() {
  // App Router history can restore this page after the browser's session changes.
  return (
    <AuthPanel title="Аккаунт">
      <AccountSession />
    </AuthPanel>
  );
}
