'use client';
import { useState } from 'react';

export function GmailConnect({
  sender,
  connected,
  result,
}: {
  sender: string | null;
  connected: boolean;
  result?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function connect() {
    setBusy(true);
    try {
      const response = await fetch('/api/admin/settings/gmail', {
        method: 'POST',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error();
      const { url } = await response.json();
      if (new URL(url).origin !== 'https://accounts.google.com')
        throw new Error();
      window.location.assign(url);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <section className="admin-panel" aria-labelledby="gmail-heading">
      <h2 id="gmail-heading">Envío con Gmail</h2>
      {!sender ? (
        <p>
          Falta configurar la aplicación de Google de la tienda. Puedes guardar
          los correos mientras tanto.
        </p>
      ) : (
        <>
          <p>
            {connected ? 'Cuenta conectada' : 'Cuenta para autorizar'} ·{' '}
            {sender}
          </p>
          <p>
            Google confirmará tu dirección y permitirá enviar avisos sin leer tu
            bandeja. Al conectar, recibirás una prueba y se activarán los avisos
            si esta cuenta coincide con el correo principal.
          </p>
          <button type="button" disabled={busy} onClick={connect}>
            {busy
              ? 'Abriendo Google…'
              : connected
                ? 'Volver a autorizar Gmail'
                : 'Conectar Gmail'}
          </button>
          {failed && (
            <p role="alert">
              Confirma tu identidad con el autenticador y vuelve a intentarlo.
            </p>
          )}
          {result === 'connected' && connected && (
            <p role="status">
              Gmail conectado. Revisa la prueba en tu cuenta y verifica el
              correo de respaldo.
            </p>
          )}
          {(result === 'invalid' || result === 'failed') && (
            <p role="alert">
              No se completó la conexión. Usa la cuenta indicada y concede el
              permiso de envío.
            </p>
          )}
        </>
      )}
    </section>
  );
}
