import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CartProvider } from '@/components/cart/CartProvider';
import { ProductCard } from '@/components/menu/ProductCard';
import type { PublicProductDto } from '@/server/products/types';

describe('untrusted catalog text rendering', () => {
  it.each([
    '<script>globalThis.stolen = true</script>',
    '<img src=x onerror=alert(1)>',
    '\" autofocus onfocus=alert(1) x=\"',
  ])('escapes stored text in product markup and attributes: %s', (payload) => {
    const product: PublicProductDto = {
      id: '00000000-0000-4000-8000-000000000001',
      slug: 'synthetic-product',
      name: payload,
      category: { id: 'synthetic-category', slug: 'bread', name: payload },
      saleUnit: payload,
      priceMinor: 100,
      stockAvailable: true,
      imageUrl: null,
    };
    const html = renderToStaticMarkup(
      <CartProvider products={[product]}>
        <ProductCard product={product} />
      </CartProvider>,
    );
    expect(html).not.toMatch(/<(?:script|img)\b/);
    for (const [tag] of html.matchAll(/<[^>]+>/g)) {
      // Ignore text inside quoted values: it cannot introduce a new attribute.
      expect(tag.replace(/"[^"]*"/g, '""')).not.toMatch(
        /\s(?:autofocus|onfocus|onerror)=/i,
      );
    }
    if (payload.startsWith('<')) expect(html).toContain('&lt;');
    else expect(html).toContain('&quot;');
  });
});
