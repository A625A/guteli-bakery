import { AccountSecurity } from '@/components/admin/AccountSecurity';
import { PasswordChangeForm } from '@/components/admin/PasswordChangeForm';
import { SecurityStepUp } from '@/components/admin/SecurityStepUp';
import { listAccountAccess } from '@/server/auth/account-security';
import { requireVerifiedAdminSession } from '@/server/auth/admin-page-access';

export default async function SecurityPage() {
  const actor = await requireVerifiedAdminSession();
  const access = await listAccountAccess(actor);
  return (
    <main className="admin-dashboard" id="main-content" tabIndex={-1}>
      <header className="admin-dashboard__heading">
        <h1>Seguridad de mi cuenta</h1>
      </header>
      <SecurityStepUp />
      <AccountSecurity {...access} />
      <details className="admin-panel">
        <summary>Cambiar mi contraseña</summary>
        <PasswordChangeForm setup={false} />
      </details>
    </main>
  );
}
