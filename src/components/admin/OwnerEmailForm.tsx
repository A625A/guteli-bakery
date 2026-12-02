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

export function OwnerEmailForm({ initial }: { initial: OwnerEmailStatus }) {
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
        body: JSON.stringify(change),
      });
      const result = await response.json();
      if (result.settings) {
        setSettings(result.settings);
        if (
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

  function requestVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCode('');
    void submit({
      action: 'request-verification',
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
      aria-labelledby="owner-email-heading"
    >
      <h2 id="owner-email-heading">Correo de respaldo para pedidos</h2>
      <p>
        WhatsApp sigue siendo el canal principal. Usa este correo como respaldo
        para enterarte de pedidos nuevos.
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
            ? 'Activos'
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
            : 'Configurar correo de respaldo'}
        </summary>
        <p>
          Al solicitar un código se pausan los avisos. Puedes activarlos después
          de verificar la dirección.
        </p>
        <form
          method="post"
          action="/admin/login"
          onSubmit={requestVerification}
        >
          <label htmlFor="owner-backup-email">Correo de respaldo</label>
          <input
            id="owner-backup-email"
            type="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" disabled={busy || !settings.testsAvailable}>
            Enviar código al correo
          </button>
        </form>
      </details>
      {settings.verification === 'pending' && (
        <form method="post" action="/admin/login" onSubmit={verify}>
          <label htmlFor="owner-email-code">Código del correo</label>
          <input
            id="owner-email-code"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="owner-email-code-help"
            maxLength={22}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <p id="owner-email-code-help">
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
