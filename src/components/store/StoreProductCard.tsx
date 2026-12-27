'use client';

import { useEffect, useRef } from 'react';

import { useCart } from '@/components/cart/CartProvider';
import { ProductArtwork } from '@/components/menu/ProductArtwork';
import { ProductPrice } from '@/components/menu/ProductPrice';
import { operationalCopy } from '@/content/business';
import { getFullProductName, getUnitPriceMinor } from '@/domain/menu';
import { formatGTQ } from '@/lib/money';
import type { PublicProductDto } from '@/server/products/types';
import { QuantityStepper } from './QuantityStepper';

export function StoreProductCard({
  product,
  quantity,
  onQuantityChange,
}: {
  product: PublicProductDto;
  quantity: number;
  onQuantityChange: (product: PublicProductDto, quantity: number) => void;
}) {
  const { hydrated, catalogAvailable } = useCart();
  const actionRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const name = getFullProductName(product);
  const unitPrice = getUnitPriceMinor(product);
  const inCart = quantity > 0;

  // El botón cambia por el contador (y al revés): el foco del teclado sigue ahí.
  useEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      actionRef.current
        ?.querySelector<HTMLButtonElement>('button:last-of-type')
        ?.focus();
    }
  }, [inCart]);

  function change(next: number) {
    restoreFocus.current = next > 0 !== inCart;
    onQuantityChange(product, next);
  }

  return (
    <article className="store-card" data-testid="store-card">
      <ProductArtwork product={product} />
      <div className="store-card__body">
        <div className="store-card__identity">
          <p className="store-card__unit">
            {product.saleUnit ?? operationalCopy.quantityUnknown}
          </p>
          <h3>{name}</h3>
        </div>
        {catalogAvailable ? (
          <p className="store-card__price">
            <ProductPrice product={product} />
            {unitPrice === null ? null : (
              <span className="store-card__each">
                {formatGTQ(unitPrice)} cada uno
              </span>
            )}
          </p>
        ) : (
          <p className="store-card__each">
            Precio actual no disponible. Actualizando…
          </p>
        )}
        <div className="store-card__action" ref={actionRef}>
          {inCart ? (
            <QuantityStepper
              className="quantity-stepper--dark"
              name={name}
              quantity={quantity}
              onChange={change}
            />
          ) : (
            <button
              className="store-button"
              type="button"
              aria-label={
                product.stockAvailable
                  ? `Agregar ${name}`
                  : `Producto no disponible: ${name}`
              }
              disabled={
                !hydrated || !catalogAvailable || !product.stockAvailable
              }
              onClick={() => change(1)}
            >
              {product.stockAvailable ? 'Agregar' : 'No disponible'}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
