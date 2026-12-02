'use client';

import { useState, type FormEvent } from 'react';
import { adminAuthClient } from './auth-client';

export function SecurityStepUp({
  description = 'Ingresa el código que aparece ahora en tu autenticador. Durante los próximos diez minutos podrás registrar cobros y cambiar accesos.',
}: { description?: string } = {}) {
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage('');
    try {
      const result = await adminAuthClient.twoFactor.verifyTotp({ code });
      setMessage(
        result.error
          ? result.error.status === 429
            ? 'Demasiados intentos. Espera antes de volver a intentar.'
            : 'No se pudo confirmar el código. Revisa tu autenticador.'
          : 'Identidad confirmada. Ya puedes volver a intentar la acción.',
      );
    } catch {
      setMessage('No se pudo confirmar tu identidad. Intenta de nuevo.');
    } finally {
      setCode('');
      setPending(false);
    }
  }

  return (
    <section className="admin-panel" aria-label="Confirmar mi identidad">
      <h2>Confirmar mi identidad</h2>
      <p>{description}</p>
      <form method="post" action="/admin/login" onSubmit={verify}>
        <label>
          Código del autenticador
          <input
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <button disabled={pending} type="submit">
          {pending ? 'Verificando…' : 'Confirmar identidad'}
        </button>
      </form>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
