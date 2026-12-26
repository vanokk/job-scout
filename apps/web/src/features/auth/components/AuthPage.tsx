import { AuthForm } from './AuthForm';
import { AuthPanel } from './AuthPanel';
import { authForms } from '../auth-forms';
import type { AuthFormAction } from '../auth-forms';

export function AuthPage({ action }: { action: AuthFormAction }) {
  const config = authForms[action];
  return (
    <AuthPanel title={config.title}>
      <AuthForm action={action} showLocalEmail={process.env.NODE_ENV === 'development'} />
    </AuthPanel>
  );
}
