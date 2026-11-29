/**
 * @file The shop's products and the money helpers. The products come from `/products.json`, the one catalogue the Worker also prices
 * carts from, so no price or picture lives in this file. Amounts are whole cents so totals add up exactly. They are display only: the
 * Worker prices the cart again from the catalogue.
 */

/**
 * @typedef {object} Product
 * @property {string} id Stable key for the cart.
 * @property {string} name Product name.
 * @property {string} description One line about it.
 * @property {number} priceCents Price in cents, GST included.
 * @property {string} image Address of the product photo, e.g. `/images/tote.webp`.
 */

/**
 * Fetches the catalogue.
 * @returns {Promise<Product[]>} The products.
 */
export async function loadProducts() {
  const response = await fetch('/products.json');
  if (!response.ok) throw new Error(`products.json answered ${response.status}`);
  return response.json();
}

const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });

/**
 * Formats cents as Australian dollars.
 * @param {number} cents An amount in cents.
 * @returns {string} For example `$12.50`.
 */
export const dollars = (cents) => money.format(cents / 100);

/**
 * The GST inside a GST-inclusive total (one eleventh).
 * @param {number} totalCents The total in cents.
 * @returns {number} The GST in cents.
 */
export const gstIncluded = (totalCents) => Math.round(totalCents / 11);
