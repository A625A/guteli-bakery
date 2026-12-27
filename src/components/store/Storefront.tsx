'use client';

import Image from 'next/image';
import { useRef, useState, type ReactNode } from 'react';

import { useCart } from '@/components/cart/CartProvider';
import { getProductPhoto } from '@/components/menu/ProductArtwork';
import {
  filterMenuProducts,
  getFullProductName,
  menuFilters,
  type MenuFilterId,
} from '@/domain/menu';
import { formatGTQ } from '@/lib/money';
import type { PublicProductDto } from '@/server/products/types';
import { OrderBar, OrderPanel } from './OrderPanel';
import { StoreProductCard } from './StoreProductCard';

const categoryFilters = menuFilters.filter(({ id }) => id !== 'all');

export function Storefront({
  banner,
  notice,
  largeOrders,
  ordersEnabled,
}: {
  banner: ReactNode;
  notice: ReactNode;
  largeOrders: ReactNode;
  ordersEnabled: boolean;
}) {
  const {
    products,
    items,
    catalogAvailable,
    addItem,
    updateQuantity,
    removeItem,
  } = useCart();
  const [activeFilter, setActiveFilter] = useState<MenuFilterId>('all');
  const [announcement, setAnnouncement] = useState('');
  const catalogRef = useRef<HTMLElement>(null);
  const visibleProducts = filterMenuProducts(products, activeFilter);

  function changeQuantity(product: PublicProductDto, next: number) {
    const current =
      items.find(({ productId }) => productId === product.id)?.quantity ?? 0;

    if (next < 1) {
      removeItem(product.id);
    } else if (current === 0) {
      addItem(product.id, next);
    } else {
      updateQuantity(product.id, next);
    }

    setAnnouncement(
      next < 1
        ? `${getFullProductName(product)}: quitado de tu pedido.`
        : `${getFullProductName(product)}: ${next} en tu pedido.`,
    );
  }

  function showCategory(filter: MenuFilterId) {
    setActiveFilter(filter);
    catalogRef.current?.scrollIntoView();
  }

  return (
    <>
      <div className="store-front">
        {banner}
        <div className="store-tiles" role="group" aria-label="Categorías">
          {categoryFilters.map(({ id, label }) => {
            const options = filterMenuProducts(products, id);
            const photo = options.map(getProductPhoto).find(Boolean);

            return options.length === 0 ? null : (
              <button
                className="store-tile"
                type="button"
                onClick={() => showCategory(id)}
                key={id}
              >
                <span className="store-tile__media">
                  {photo ? (
                    <Image
                      className="store-tile__photo"
                      src={photo}
                      alt=""
                      fill
                      loading="eager"
                      sizes="(min-width: 1081px) 150px, 33vw"
                    />
                  ) : null}
                </span>
                <span className="store-tile__text">
                  <strong>{label}</strong>
                  {catalogAvailable ? (
                    <span>
                      Desde{' '}
                      {formatGTQ(
                        Math.min(
                          ...options.map(({ priceMinor }) => priceMinor),
                        ),
                      )}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {notice}

      <section
        className="store-shop"
        id="catalogo"
        aria-labelledby="catalogo-titulo"
        ref={catalogRef}
      >
        <div className="store-catalog">
          <div className="store-catalog__heading">
            <h2 id="catalogo-titulo">Nuestros productos</h2>
            <div
              className="menu-filters"
              role="group"
              aria-label="Filtrar productos"
            >
              {menuFilters.map(({ id, label }) => (
                <button
                  className="menu-filter"
                  type="button"
                  aria-pressed={activeFilter === id}
                  onClick={() => setActiveFilter(id)}
                  key={id}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="store-goods">
            {visibleProducts.map((product) => (
              <StoreProductCard
                product={product}
                quantity={
                  product.stockAvailable
                    ? (items.find(({ productId }) => productId === product.id)
                        ?.quantity ?? 0)
                    : 0
                }
                onQuantityChange={changeQuantity}
                key={product.id}
              />
            ))}
            {largeOrders}
          </div>
        </div>
        <OrderPanel
          ordersEnabled={ordersEnabled}
          onQuantityChange={changeQuantity}
        />
      </section>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      <OrderBar
        ordersEnabled={ordersEnabled}
        onQuantityChange={changeQuantity}
      />
    </>
  );
}
