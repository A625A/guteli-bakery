import { commercialOrdersEnabled } from '@/server/config/commerce';
import Link from 'next/link';

import { StoreIcon } from '@/components/shared/StoreIcon';
import { Storefront } from '@/components/store/Storefront';
import { publicSiteConfig } from '@/config/public-site';
import { formatLongDate, getMinimumOrderDate } from '@/lib/date';
import { buildWhatsAppUrl } from '@/lib/whatsapp';

const largeOrderInquiry =
  'Hola, quisiera hacer un pedido grande en Güteli Bakery.';

function OrderingStepIcon({
  name,
}: {
  name: 'bread-basket' | 'calendar' | 'whatsapp';
}) {
  const commonProps = {
    viewBox: '0 0 48 48',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  if (name === 'bread-basket') {
    return (
      <span className="ordering-guide__icon" aria-hidden="true">
        <svg {...commonProps}>
          <path d="M9 21h30l-3 17H12L9 21Z" />
          <path d="M16 21c0-5 3.4-9 8-9s8 4 8 9" />
          <path d="M16 27h16M14 32h20M19 21l2.5 17M29 21l-2.5 17" />
          <path d="M20 15.5c1.5.2 2.7 1 3.5 2.2M28 15.5c-1.5.2-2.7 1-3.5 2.2" />
        </svg>
      </span>
    );
  }

  if (name === 'calendar') {
    return (
      <span className="ordering-guide__icon" aria-hidden="true">
        <svg {...commonProps}>
          <rect x="8" y="11" width="32" height="28" rx="4" />
          <path d="M15 7v8M33 7v8M8 20h32" />
          <path d="M16 27h4M28 27h4M16 33h4M28 33h4" />
        </svg>
      </span>
    );
  }

  return (
    <span className="ordering-guide__icon" aria-hidden="true">
      <svg {...commonProps}>
        <path d="m9 39 2.5-7A15 15 0 1 1 18 38.5L9 39Z" />
        <path d="M19 21.5c.8 5.7 5 10 10.7 10.8l2.2-3.2-4.3-2.2-1.8 2c-2.2-1-4-2.8-5-5l2-1.8-2.2-4.3-3.2 2.2 1.6 1.5Z" />
      </svg>
    </span>
  );
}

function LargeOrders() {
  const handoff = publicSiteConfig.handoff;

  return (
    <aside className="store-large-orders" aria-label="Pedidos grandes">
      <h3>¿Necesitas una cantidad grande?</h3>
      <p>Cuéntanos qué necesitas y para cuándo, y lo vemos contigo.</p>
      {handoff.kind === 'live' ? (
        <a href={buildWhatsAppUrl(handoff.destination, largeOrderInquiry)}>
          <StoreIcon name="chat" />
          Escribir por WhatsApp
        </a>
      ) : (
        <Link href="/contact/">
          <StoreIcon name="chat" />
          Ir a contacto
        </Link>
      )}
    </aside>
  );
}

export default function HomePage() {
  const ordersEnabled = commercialOrdersEnabled();

  return (
    <main id="main-content" className="home-page" tabIndex={-1}>
      <h1 className="visually-hidden">Pretzels, bagels y panes por encargo</h1>

      <Storefront
        ordersEnabled={ordersEnabled}
        largeOrders={<LargeOrders />}
        banner={
          <section
            className="home-banner"
            aria-label="Presentación de Güteli Bakery"
          >
            <picture>
              <source
                media="(max-width: 767px)"
                srcSet="/images/guteli-banner-mobile.webp"
                type="image/webp"
              />
              <source srcSet="/images/guteli-banner.webp" type="image/webp" />
              <img
                src="/images/guteli-banner.png"
                alt="Güteli Bakery: pretzels, bagels y panes por encargo"
                width={1731}
                height={909}
                decoding="async"
                fetchPriority="high"
              />
            </picture>
          </section>
        }
        notice={
          <p className="store-notice">
            <StoreIcon name="calendar" />
            {ordersEnabled ? (
              <span>
                Pide hoy y recíbelo desde el{' '}
                <strong>{formatLongDate(getMinimumOrderDate())}</strong>.
                Entregamos a domicilio.
              </span>
            ) : (
              <span>
                Demostración del catálogo. Todavía no recibimos pedidos desde
                este sitio.
              </span>
            )}
          </p>
        }
      />

      {ordersEnabled ? (
        <section className="ordering-guide" id="como-pedir">
          <div className="ordering-guide__frame">
            <h2>Cómo hacer un pedido</h2>
            <ol
              className="ordering-guide__steps"
              aria-label="Cómo hacer un pedido"
            >
              <li>
                <OrderingStepIcon name="bread-basket" />
                <div>
                  <h3>Elige del menú</h3>
                  <p>Agrega productos y cantidades al carrito.</p>
                </div>
              </li>
              <li>
                <OrderingStepIcon name="calendar" />
                <div>
                  <h3>Completa los datos</h3>
                  <p>Indica la fecha y la dirección de entrega.</p>
                </div>
              </li>
              <li>
                <OrderingStepIcon name="whatsapp" />
                <div>
                  <h3>Confirma por WhatsApp</h3>
                  <p>Envía el resumen para coordinar los detalles.</p>
                </div>
              </li>
            </ol>
          </div>
        </section>
      ) : null}
    </main>
  );
}
