import type { PublicProductDto } from '@/server/products/types';

export type MenuFilterId = 'all' | 'pretzels' | 'bagels' | 'breads';

export const menuFilters: readonly { id: MenuFilterId; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'pretzels', label: 'Pretzels' },
  { id: 'bagels', label: 'Bagels' },
  { id: 'breads', label: 'Panes' },
];

export function filterMenuProducts(
  products: readonly PublicProductDto[],
  filter: MenuFilterId,
): PublicProductDto[] {
  return products.filter((product) => {
    if (filter === 'all') {
      return true;
    }

    if (filter === 'breads') {
      return (
        product.category.slug === 'burger-buns' ||
        product.category.slug === 'nuditos'
      );
    }

    return product.category.slug === filter;
  });
}

export function getMenuGuidance(productCount: number): string {
  if (productCount === 1) {
    return 'Una opción preparada para que armes tu solicitud con calma.';
  }

  return productCount === 10
    ? 'Diez opciones preparadas para que armes tu solicitud con calma.'
    : `${productCount} opciones preparadas para que armes tu solicitud con calma.`;
}

export function getFullProductName(
  product: Pick<PublicProductDto, 'name' | 'category'>,
): string {
  const category = product.category.name;
  const name = product.name;
  const stem = category.toLocaleLowerCase('es-GT').replace(/e?s$/, '');

  // El nombre ya dice qué producto es: «Nuditos», «Burger buns».
  if (name.toLocaleLowerCase('es-GT').includes(stem)) {
    return name;
  }

  const lowered = name.charAt(0).toLocaleLowerCase('es-GT') + name.slice(1);

  // «Queso y pepperoni» son ingredientes; «Originales» califica al producto.
  return name.includes(' y ')
    ? `${category} de ${lowered}`
    : `${category} ${lowered}`;
}

export function getUnitPriceMinor(
  product: Pick<PublicProductDto, 'priceMinor' | 'saleUnit'>,
): number | null {
  const units = Number(product.saleUnit?.match(/^bolsa de (\d+)$/i)?.[1]);

  return units > 1 && product.priceMinor % units === 0
    ? product.priceMinor / units
    : null;
}
