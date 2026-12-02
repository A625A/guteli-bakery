'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';

import { adminAuthClient } from './auth-client';

export function MfaChallenge({
  activeSession = false,
}: {
  activeSession?: boolean;
}) {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [backupCode, setBackupCode] = useState('');
  const [trustDevice, setTrustDevice] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function complete(request: () => Promise<{ error?: unknown }>) {
    setMessage(null);
    setPending(true);
    try {
      const result = await request();
      if (result.error) {
        setMessage('El código de verificación no es válido.');
        return;
      }
      router.replace('/admin');
      router.refresh();
    } catch {
      setMessage('No se pudo verificar el código. Intenta de nuevo.');
    } finally {
      setPending(false);
    }
  }

  function verifyTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return complete(() =>
      adminAuthClient.twoFactor.verifyTotp({
        code,
        trustDevice: !activeSession && trustDevice,
      }),
    );
  }

  function verifyBackupCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return complete(() =>
      adminAuthClient.twoFactor.verifyBackupCode({ code: backupCode }),
    );
  }

  return (
    <section className="admin-auth-card" aria-labelledby="mfa-challenge-title">
      <h1 id="mfa-challenge-title">Verifica tu autenticador</h1>
      <p>
        {activeSession
          ? 'Introduce un código de tu autenticador para seguir usando el panel.'
          : 'Introduce un código de tu autenticador o un código de recuperación.'}
      </p>
      <form method="post" action="/admin/login" onSubmit={verifyTotp}>
        <label>
          Código de verificación
          <input
            autoComplete="one-time-code"
            inputMode="numeric"
            onChange={(event) => setCode(event.target.value)}
            required
            value={code}
          />
        </label>
        {!activeSession && (
          <label>
            <input
              type="checkbox"
              checked={trustDevice}
              onChange={(event) => setTrustDevice(event.target.checked)}
            />
            Recordar este dispositivo durante 30 días
          </label>
        )}
        <button disabled={pending} type="submit">
          Verificar código
        </button>
      </form>
      {!activeSession && (
        <form method="post" action="/admin/login" onSubmit={verifyBackupCode}>
          <label>
            Código de recuperación
            <input
              autoComplete="one-time-code"
              onChange={(event) => setBackupCode(event.target.value)}
              required
              value={backupCode}
            />
          </label>
          <button disabled={pending} type="submit">
            Recuperar acceso
          </button>
        </form>
      )}
      {message ? <p role="alert">{message}</p> : null}
    </section>
  );
}
