import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { OwnerEmailForm } from '@/components/admin/OwnerEmailForm';
import { SecurityStepUp } from '@/components/admin/SecurityStepUp';
import { requireVerifiedAdminSession } from '@/server/auth/admin-page-access';
import { getOwnerEmailStatus } from '@/server/notifications/manage-owner-email';

export const metadata: Metadata = {
  title: 'Configuración de la tienda',
};

export default async function OwnerSettingsPage() {
  const actor = await requireVerifiedAdminSession();
  if (actor.role !== 'OWNER') notFound();
  const settings = await getOwnerEmailStatus(actor);

  return (
    <main className="admin-dashboard" id="main-content" tabIndex={-1}>
      <header className="admin-dashboard__heading">
        <h1>Configuración de la tienda</h1>
      </header>
      <OwnerEmailForm initial={settings} />
      <div id="confirmar-identidad">
        <SecurityStepUp description="Confirma tu identidad con tu autenticador. Tendrás diez minutos para modificar el correo, verificarlo, activar los avisos o pedir una prueba." />
      </div>
    </main>
  );
}
