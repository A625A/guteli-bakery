'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { checkoutSession, wasCompleted } from '@/lib/checkout-session';
import type { AcceptedOrder } from '@/lib/order-api';

type Recovery =
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'error' }
  | { kind: 'completed'; order: AcceptedOrder }
  | { kind: 'saved'; order: AcceptedOrder };

export type CheckoutReady = { previousOrderId?: string } | null;

export function CheckoutRecovery({
  onAvailable,
}: {
  onAvailable: (available: CheckoutReady) => void;
}) {
  const [state, setState] = useState<Recovery>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const showOrder = useCallback(
    (order: AcceptedOrder | null) => {
      if (order && wasCompleted(order.publicId)) {
        setState({ kind: 'completed', order });
        onAvailable({ previousOrderId: order.publicId });
        return;
      }
      setState(order ? { kind: 'saved', order } : { kind: 'empty' });
      onAvailable(order ? null : {});
    },
    [onAvailable],
  );
  useEffect(() => {
    let active = true;
    checkoutSession()
      .then(({ order }) => {
        if (!active) return;
        showOrder(order);
      })
      .catch(() => {
        if (active) {
          setState({ kind: 'error' });
          onAvailable(null);
        }
      });
    return () => {
      active = false;
    };
  }, [onAvailable, showOrder]);

  async function retryOrStart(action: 'read' | 'new') {
    setBusy(true);
    onAvailable(null);
    try {
      const { order } = await checkoutSession(
        action,
        state.kind === 'saved' ? state.order.publicId : undefined,
      );
      showOrder(order);
    } catch {
      setState({ kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === 'completed')
    return (
      <Link
        href={`/order/confirmation/${encodeURIComponent(state.order.receiptToken)}/`}
      >
        Ver pedido anterior · {state.order.publicId}
      </Link>
    );
  if (state.kind === 'empty') return null;
  if (state.kind === 'loading')
    return <p role="status">Comprobando si tu pedido ya fue guardado…</p>;
  if (state.kind === 'error')
    return (
      <section aria-label="Recuperar pedido">
        <p role="alert">
          No pudimos comprobar tu pedido guardado. Revisa tu conexión antes de
          enviar otra solicitud.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void retryOrStart('read')}
        >
          Volver a comprobar
        </button>
      </section>
    );
  return (
    <section aria-label="Pedido guardado">
      <h2>Ya guardamos tu pedido</h2>
      <p>
        {state.order.publicId}. Revisa el pedido antes de enviar otra solicitud.
        Guardarlo no confirma pago ni disponibilidad de producción.
      </p>
      <Link
        className="button-link button-link--primary"
        href={`/order/confirmation/${encodeURIComponent(state.order.receiptToken)}/`}
      >
        Ver mi pedido guardado
      </Link>
      <button
        type="button"
        disabled={busy}
        onClick={() => void retryOrStart('new')}
      >
        Quiero crear otro pedido
      </button>
    </section>
  );
}
