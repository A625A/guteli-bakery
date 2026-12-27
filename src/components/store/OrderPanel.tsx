'use client';

import Link from 'next/link';
import { useState } from 'react';

import { useCart } from '@/components/cart/CartProvider';
import { getFullProductName } from '@/domain/menu';
import { formatGTQ } from '@/lib/money';
import type { PublicProductDto } from '@/server/products/types';
import { QuantityStepper } from './QuantityStepper';

type OrderPanelProps = {
  ordersEnabled: boolean;
  onQuantityChange: (product: PublicProductDto, quantity: number) => void;
};

function OrderLines({
  onQuantityChange,
}: Omit<OrderPanelProps, 'ordersEnabled'>) {
  const { lines } = useCart();

  return (
    <ul className="order-lines">
      {lines.map(({ product, quantity, lineTotal }) => (
        <li key={product.id}>
          <span className="order-lines__name">
            {getFullProductName(product)}
          </span>
          <strong>{formatGTQ(lineTotal)}</strong>
          <QuantityStepper
            name={`${getFullProductName(product)} en tu pedido`}
            quantity={quantity}
            onChange={(next) => onQuantityChange(product, next)}
          />
        </li>
      ))}
    </ul>
  );
}

function CheckoutLink({ ordersEnabled }: { ordersEnabled: boolean }) {
  return (
    <Link className="store-button" href="/cart/">
      {ordersEnabled ? 'Elegir fecha y entrega' : 'Ver mi carrito'}
    </Link>
  );
}

export function OrderPanel({
  ordersEnabled,
  onQuantityChange,
}: OrderPanelProps) {
  const { lines, subtotal } = useCart();

  return (
    <aside className="order-panel" aria-label="Tu pedido">
      <h2>Tu pedido</h2>
      {lines.length === 0 ? (
        <p className="order-panel__empty">
          Agrega productos y aquí verás tu total.
        </p>
      ) : (
        <>
          <OrderLines onQuantityChange={onQuantityChange} />
          <p className="order-panel__subtotal">
            <span>Subtotal</span>
            <strong>{formatGTQ(subtotal)}</strong>
          </p>
          <p className="order-panel__delivery">
            El envío se confirma según tu ubicación.
          </p>
          <CheckoutLink ordersEnabled={ordersEnabled} />
        </>
      )}
    </aside>
  );
}

export function OrderBar({ ordersEnabled, onQuantityChange }: OrderPanelProps) {
  const { lines, subtotal } = useCart();
  const [open, setOpen] = useState(false);

  if (lines.length === 0) {
    return null;
  }

  return (
    <section className="order-bar" aria-label="Resumen de tu pedido">
      <div className="order-bar__details" id="order-bar-details" hidden={!open}>
        <OrderLines onQuantityChange={onQuantityChange} />
        <p className="order-panel__delivery">
          El envío se confirma según tu ubicación.
        </p>
      </div>
      <div className="order-bar__summary">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="order-bar-details"
          onClick={() => setOpen((current) => !current)}
        >
          <strong>{formatGTQ(subtotal)}</strong>
          <span>{open ? 'Ocultar pedido' : 'Ver pedido'}</span>
        </button>
        <CheckoutLink ordersEnabled={ordersEnabled} />
      </div>
    </section>
  );
}
