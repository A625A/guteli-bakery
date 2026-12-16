'use client';

import { useState, type FormEvent } from 'react';

import type {
  OwnerEmailMutation,
  OwnerEmailStatus,
} from '@/server/notifications/manage-owner-email';

const verificationLabels = {
  verified: 'Verificado',
  pending: 'Pendiente de verificar',
  unverified: 'Sin verificar',
};

export function OwnerEmailForm({
  initial,
  slot,
}: {
  initial: OwnerEmailStatus;
  slot: 'primary' | 'backup';
}) {
  const label = slot === 'primary' ? 'Correo principal' : 'Correo de respaldo';
  const prefix = 'owner-' + slot;
  const [settings, setSettings] = useState(initial);
  const [email, setEmail] = useState(initial.email ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    message: string;
    error: boolean;
    needsIdentity?: boolean;
  }>();
  const canVerify =
    settings.testsAvailable && settings.verification === 'pending';
  const canUseEmail =
    settings.serviceAvailable && settings.verification === 'verified';

  async function submit(change: OwnerEmailMutation) {
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const response = await fetch('/api/admin/settings/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...change, slot }),
      });
      const result = await response.json();
      if (result.settings) {
        setSettings(result.settings);
        if (
          change.action === 'save' ||
          change.action === 'request-verification' ||
          result.code === 'STALE_SETTINGS'
        )
          setEmail(result.settings.email ?? '');
      }
      setFeedback({
        message:
          result.message ??
          result.error?.message ??
          'No se pudo guardar. Intenta de nuevo.',
        error: !response.ok,
        needsIdentity: result.error?.code === 'REAUTHENTICATION_REQUIRED',
      });
    } catch {
      setFeedback({
        message:
          'No se pudo conectar. Vuelve a cargar la página e intenta de nuevo.',
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  function saveOrVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCode('');
    void submit({
      action:
        (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ===
        'verify-email'
          ? 'request-verification'
          : 'save',
      revision: settings.revision,
      email,
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit({ action: 'verify', revision: settings.revision, code });
  }

  return (
    <section
      className="admin-panel admin-email-settings"
      aria-labelledby={prefix + '-heading'}
    >
      <h2 id={prefix + '-heading'}>{label} para pedidos</h2>
      <p>
        {slot === 'primary'
          ? 'Aquí recibirás los avisos de pedidos nuevos.'
          : 'Solo se usa si el proveedor rechaza el envío al correo principal.'}
      </p>
      <dl>
        <dt>Correo actual</dt>
        <dd>{settings.email ?? 'Sin configurar'}</dd>
        <dt>Verificación del correo</dt>
        <dd>{verificationLabels[settings.verification]}</dd>
        <dt>Servicio de correo</dt>
        <dd>
          {settings.serviceAvailable
            ? 'Disponible'
            : 'No disponible en este entorno'}
        </dd>
        <dt>Avisos de pedidos</dt>
        <dd>
          {settings.receivingOrders
            ? slot === 'backup'
              ? 'En espera de un fallo del principal'
              : 'Activos'
            : settings.enabled
              ? 'En pausa'
              : 'Desactivados'}
        </dd>
      </dl>
      {!settings.serviceAvailable && (
        <p>
          Cuando el servicio esté disponible podrás verificar tu correo y enviar
          una prueba.
        </p>
      )}
      {settings.serviceAvailable && !settings.testsAvailable && (
        <p>La verificación y los envíos de prueba están desactivados.</p>
      )}
      {settings.enabled && !settings.receivingOrders && (
        <p>
          El envío de avisos requiere que los pedidos y el servicio estén
          habilitados y que el correo esté verificado.
        </p>
      )}
      <details open={settings.email ? undefined : true}>
        <summary>
          {settings.email
            ? 'Modificar correo o pedir otro código'
            : 'Configurar ' + label.toLowerCase()}
        </summary>
        <p>
          Cambiar esta dirección o pedir otro código pausa sus avisos hasta que
          la verifiques y vuelvas a activarlos.
        </p>
        <form method="post" action="/admin/login" onSubmit={saveOrVerify}>
          <label htmlFor={prefix + '-email'}>{label}</label>
          <input
            id={prefix + '-email'}
            type="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button
            type="submit"
            value="save"
            disabled={busy || email.trim() === settings.email}
          >
            Guardar correo
          </button>
          <button
            type="submit"
            value="verify-email"
            disabled={busy || !settings.testsAvailable}
          >
            Enviar código al correo
          </button>
        </form>
      </details>
      {settings.verification === 'pending' && (
        <form method="post" action="/admin/login" onSubmit={verify}>
          <label htmlFor={prefix + '-email-code'}>Código del correo</label>
          <input
            id={prefix + '-email-code'}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby={prefix + '-email-code-help'}
            maxLength={22}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <p id={prefix + '-email-code-help'}>
            Copia el código que recibiste. Vence en 15 minutos.
          </p>
          <button type="submit" disabled={busy || !canVerify}>
            Verificar correo
          </button>
        </form>
      )}
      <div className="admin-toolbar admin-email-settings__actions">
        <button
          type="button"
          disabled={busy || (!settings.enabled && !canUseEmail)}
          onClick={() =>
            void submit({
              action: settings.enabled ? 'disable' : 'enable',
              revision: settings.revision,
            })
          }
        >
          {settings.enabled ? 'Desactivar avisos' : 'Activar avisos'}
        </button>
        <button
          type="button"
          disabled={busy || !settings.testsAvailable || !canUseEmail}
          onClick={() =>
            void submit({ action: 'test', revision: settings.revision })
          }
        >
          Enviar correo de prueba
        </button>
      </div>
      {busy && <p>Guardando…</p>}
      <div role="status">
        {feedback && !feedback.error ? feedback.message : null}
      </div>
      <div role="alert">{feedback?.error ? feedback.message : null}</div>
      {feedback?.needsIdentity && (
        <a href="#confirmar-identidad">Ir a confirmar mi identidad</a>
      )}
    </section>
  );
}
