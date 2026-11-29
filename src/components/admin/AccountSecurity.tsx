'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type {
  AccountAccess,
  SecurityMutation,
} from '@/server/auth/account-security';

const formatDate = new Intl.DateTimeFormat('es-GT', {
  timeZone: 'America/Guatemala',
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function AccountSecurity({ sessions, devices }: AccountAccess) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  async function revoke(change: SecurityMutation) {
    setMessage('');
    setPending(true);
    try {
      const response = await fetch('/api/admin/security', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.error?.message ?? 'No se pudo actualizar el acceso.');
        return;
      }
      setMessage('Acceso actualizado.');
      router.refresh();
    } catch {
      setMessage(
        'No se pudo comprobar el resultado. Actualiza la página para revisar los accesos.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="admin-panel" aria-labelledby="active-sessions">
        <h2 id="active-sessions">Sesiones activas</h2>
        <ul className="admin-security-list">
          {sessions.map((item) => (
            <li key={item.id}>
              <strong>
                {item.label}
                {item.current ? ' · Esta sesión' : ''}
              </strong>
              <span>
                Inicio: {formatDate.format(new Date(item.createdAt))} · Vence:{' '}
                {formatDate.format(new Date(item.expiresAt))}
              </span>
              {!item.current && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    void revoke({ action: 'revoke-session', id: item.id })
                  }
                >
                  Cerrar sesión
                </button>
              )}
            </li>
          ))}
        </ul>
        <p>
          Al cerrar las demás sesiones, también se olvida el acceso de los otros
          dispositivos recordados.
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() => void revoke({ action: 'revoke-others' })}
        >
          Cerrar las demás sesiones
        </button>
      </section>
      <section className="admin-panel" aria-labelledby="trusted-devices">
        <h2 id="trusted-devices">Dispositivos recordados</h2>
        {devices.length ? (
          <>
            <p>
              Olvidar un dispositivo también cierra las sesiones vinculadas a
              él.
            </p>
            <ul className="admin-security-list">
              {devices.map((item) => (
                <li key={item.id}>
                  <strong>
                    {item.label}
                    {item.current ? ' · Este dispositivo' : ''}
                  </strong>
                  <span>
                    Recordado: {formatDate.format(new Date(item.createdAt))} ·
                    Vence: {formatDate.format(new Date(item.expiresAt))}
                  </span>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void revoke({ action: 'revoke-device', id: item.id })
                    }
                  >
                    Olvidar dispositivo
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>No tienes dispositivos recordados.</p>
        )}
      </section>
      <section className="admin-panel" aria-labelledby="lost-device">
        <h2 id="lost-device">Perdí un dispositivo</h2>
        <p>
          Desde un equipo seguro, cierra las otras sesiones y olvida todos los
          dispositivos. Podrás seguir usando esta sesión. Si alguien conoce tu
          contraseña, cámbiala también. Si perdiste el autenticador y tus
          códigos de recuperación, contacta al responsable técnico por tu canal
          privado habitual.
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() => void revoke({ action: 'recover-lost-device' })}
        >
          Cerrar otras sesiones y olvidar todos los dispositivos
        </button>
      </section>
      {message && <p role="status">{message}</p>}
    </>
  );
}
