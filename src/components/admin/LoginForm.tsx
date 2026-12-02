'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';

import { adminAuthClient } from './auth-client';

const credentialError = 'Correo o contraseña incorrectos.';

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setPending(true);

    try {
      const result = await adminAuthClient.signIn.email({
        email,
        password,
        rememberMe,
      });
      if (result.error) {
        setMessage(
          result.error.status === 429
            ? 'Demasiados intentos. Espera antes de volver a intentar.'
            : credentialError,
        );
        return;
      }
      router.replace('/admin/enroll-mfa');
    } catch {
      setMessage(credentialError);
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      method="post"
      action="/admin/login"
      className="admin-auth-card"
      onSubmit={submit}
    >
      <h1>Acceso administrativo</h1>
      <p>Ingresa con tu cuenta administrativa para continuar.</p>
      <label>
        Correo electrónico
        <input
          autoComplete="username"
          onChange={(event) => setEmail(event.target.value)}
          required
          type="email"
          value={email}
        />
      </label>
      <label>
        Contraseña
        <input
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </label>
      <label>
        <input
          type="checkbox"
          aria-describedby="admin-remember-me-help"
          checked={rememberMe}
          onChange={(event) => setRememberMe(event.target.checked)}
        />
        Mantener sesión iniciada
      </label>
      <p id="admin-remember-me-help">
        Hasta 30 días si también recuerdas este dispositivo. En otros equipos,
        hasta 7 días.
      </p>
      {message ? <p role="alert">{message}</p> : null}
      <button disabled={pending} type="submit">
        {pending ? 'Ingresando…' : 'Ingresar'}
      </button>
    </form>
  );
}
