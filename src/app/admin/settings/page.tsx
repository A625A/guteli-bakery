import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { GmailConnect } from '@/components/admin/GmailConnect';
import { readEmailProviderSettings } from '@/server/notifications/email-settings';
import { gmailConnected } from '@/server/notifications/gmail';
import { OwnerEmailForm } from '@/components/admin/OwnerEmailForm';
import { SecurityStepUp } from '@/components/admin/SecurityStepUp';
import { requireVerifiedAdminSession } from '@/server/auth/admin-page-access';
import { getOwnerEmailStatus } from '@/server/notifications/manage-owner-email';

export const metadata: Metadata = {
  title: 'Configuración de la tienda',
};

export default async function OwnerSettingsPage({
  searchParams,
}: { searchParams?: Promise<{ gmail?: string }> } = {}) {
  const actor = await requireVerifiedAdminSession();
  if (actor.role !== 'OWNER') notFound();
  const provider = readEmailProviderSettings();
  const gmail = provider?.EMAIL_PROVIDER === 'gmail' ? provider : null;
  const connected = gmail ? await gmailConnected(gmail) : false;
  const result = (await searchParams)?.gmail;
  const [primary, backup] = await Promise.all([
    getOwnerEmailStatus(actor),
    getOwnerEmailStatus(actor, 'backup'),
  ]);

  const unavailable =
    gmail && !connected
      ? {
          serviceAvailable: false,
          testsAvailable: false,
          receivingOrders: false,
        }
      : {};
  return (
    <main className="admin-dashboard" id="main-content" tabIndex={-1}>
      <header className="admin-dashboard__heading">
        <h1>Configuración de la tienda</h1>
      </header>
      {provider?.EMAIL_PROVIDER !== 'resend' && (
        <GmailConnect
          sender={gmail?.EMAIL_FROM ?? null}
          connected={connected}
          result={result}
        />
      )}
      <OwnerEmailForm initial={{ ...primary, ...unavailable }} slot="primary" />
      <OwnerEmailForm initial={{ ...backup, ...unavailable }} slot="backup" />
      <div id="confirmar-identidad">
        <SecurityStepUp description="Confirma tu identidad con tu autenticador. Tendrás diez minutos para modificar el correo, verificarlo, activar los avisos o pedir una prueba." />
      </div>
    </main>
  );
}
