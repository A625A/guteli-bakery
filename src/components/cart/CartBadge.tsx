'use client';

import Link from 'next/link';

import { useCart } from '@/components/cart/CartProvider';
import { StoreIcon } from '@/components/shared/StoreIcon';
import { formatGTQ } from '@/lib/money';

export function CartBadge({ isCurrent = false }: { isCurrent?: boolean }) {
  const { hydrated, itemCount, subtotal } = useCart();
  const itemLabel = itemCount === 1 ? 'producto' : 'productos';

  return (
    <Link
      className="cart-badge"
      href="/cart/"
      aria-current={isCurrent ? 'page' : undefined}
      aria-label={
        hydrated ? `Carrito, ${itemCount} ${itemLabel}` : 'Carrito, cargando'
      }
    >
      <StoreIcon name="bag" />
      <span className="cart-badge__total" aria-hidden="true">
        {hydrated && itemCount > 0 ? formatGTQ(subtotal) : 'Carrito'}
      </span>
      <span className="cart-badge__count" aria-hidden="true">
        {hydrated ? itemCount : '…'}
      </span>
    </Link>
  );
}
