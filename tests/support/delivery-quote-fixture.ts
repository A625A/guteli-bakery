import { Client } from 'pg';

import { requireTestDatabaseUrl } from '../../src/test/database-url';

export async function setDeliveryQuote(
  publicId: string,
  shippingMinor: number,
) {
  const url = requireTestDatabaseUrl(
    process.env.DATABASE_URL_TEST,
    'delivery quote fixture',
  );
  if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
    throw new Error('Delivery quote fixtures require a local database.');
  }
  const database = new Client({ connectionString: url });
  await database.connect();
  try {
    const result = await database.query(
      `UPDATE orders
       SET shipping_minor = $2, total_minor = subtotal_minor + $2,
           delivery_pricing_source = 'MANUAL'
       WHERE public_id = $1 AND fulfillment = 'DELIVERY'`,
      [publicId, shippingMinor],
    );
    if (result.rowCount !== 1) {
      throw new Error('Expected one synthetic delivery order.');
    }
  } finally {
    await database.end();
  }
}
