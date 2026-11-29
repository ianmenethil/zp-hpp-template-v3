// The one catalogue: `public/products.json`. The shop page fetches it to draw the products and the Worker bundles it (Wrangler's esbuild
// inlines .json imports) to price a cart, so the browser never decides an amount.
import products from '../../public/products.json';

/** One line of a cart as the browser sends it. */
interface CartItem {
  id: string;
  quantity: number;
}

/** The ids of the products that can be bought. */
export const productIds = new Set(products.map((product) => product.id));

/**
 * Prices a cart from the catalogue.
 * @param items Product ids and quantities; every id must be in the catalogue.
 * @returns The total in cents, GST included.
 */
export function totalCents(items: CartItem[]): number {
  return items.reduce((sum, { id, quantity }) => sum + (products.find((product) => product.id === id)?.priceCents ?? 0) * quantity, 0);
}
