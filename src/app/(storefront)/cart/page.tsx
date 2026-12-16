import { providerEnabled } from '@/server/delivery/provider';
import { commercialOrdersEnabled } from '@/server/config/commerce';
import { CartView } from '@/components/cart/CartView';

export default function CartPage() {
  const mapsEnabled =
    providerEnabled() &&
    Boolean(process.env.GEOAPIFY_SEARCH_KEY && process.env.GEOAPIFY_MAPS_KEY);
  return (
    <CartView
      mapsEnabled={mapsEnabled}
      commercialEnabled={commercialOrdersEnabled()}
    />
  );
}
