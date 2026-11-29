/**
 * @file The shop page: products, cart, customer details, the Turnstile check and the Pay button. Pay asks the Worker for a launch
 * (`POST /api/v1/checkout`), keeps the signed token for the result page in `sessionStorage`, and opens the ZenPay modal with the
 * v3 plugin (`$.zpPayment`).
 */
import { dollars, gstIncluded, loadProducts } from './catalogue.js';
import { mountTurnstile } from './turnstile.js';

const MAX_QUANTITY = 10;
const ADDED_FEEDBACK_MS = 1500;
const ICONS = {
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  minus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
  bag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8h12l1 12H5z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
};

/** The products, loaded from `/products.json` at the bottom of this file. @type {import('./catalogue.js').Product[]} */
let products = [];
/** The cart: product id to quantity. */
const cart = new Map();
let turnstileToken = '';
let paying = false;

/**
 * Finds a required element.
 * @param {string} id The element's id.
 * @returns {HTMLElement} The element.
 */
function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element;
}

const form = /** @type {HTMLFormElement} */ (byId('checkout-form'));
const payButton = /** @type {HTMLButtonElement} */ (byId('pay'));
// Only the customer's fields are checked: the form also holds Turnstile's hidden response input, which has no error message.
const customerFields = /** @type {HTMLInputElement[]} */ (['customerName', 'customerEmail', 'customerReference'].map(byId));
const message = byId('message');

/**
 * Total of the cart in cents, GST included.
 * @returns {number} The total.
 */
function totalCents() {
  let total = 0;
  for (const product of products) total += product.priceCents * (cart.get(product.id) ?? 0);
  return total;
}

/**
 * Shows or clears the inline message under the Pay button.
 * @param {'error' | 'info' | null} kind The kind of message, or null to hide it.
 * @param {string} [text] The words to show.
 * @returns {void}
 */
function say(kind, text = '') {
  message.hidden = kind === null;
  message.className = `message ${kind === 'error' ? 'error-state' : 'info-state'}`;
  message.innerHTML = kind === null ? '' : `${kind === 'error' ? ICONS.alert : ICONS.info}<span></span>`;
  const span = message.querySelector('span');
  if (span) span.textContent = text;
}

/**
 * Sets how many of a product are in the cart. Zero removes it.
 * @param {string} id The product id.
 * @param {number} quantity The new quantity, kept between 0 and the maximum.
 * @returns {void}
 */
function setQuantity(id, quantity) {
  const clamped = Math.min(MAX_QUANTITY, Math.max(0, quantity));
  if (clamped === 0) cart.delete(id);
  else cart.set(id, clamped);
  say(null);
  renderCart();
}

/** Pending timers that put an "Add to cart" button back, by button. */
const restoreTimers = new WeakMap();

/**
 * Gives feedback for an add: the button shows a check and "Added" for about 1.5 seconds, and a live region announces it to screen readers.
 * @param {HTMLButtonElement} button The "Add to cart" button that was pressed.
 * @param {string} productName The product's name.
 * @returns {void}
 */
function confirmAdded(button, productName) {
  clearTimeout(restoreTimers.get(button));
  button.classList.add('added');
  button.innerHTML = `${ICONS.check}Added`;
  restoreTimers.set(
    button,
    setTimeout(() => {
      button.classList.remove('added');
      button.innerHTML = `${ICONS.plus}Add to cart`;
    }, ADDED_FEEDBACK_MS),
  );
  // Cleared first so the same sentence is announced again when the same product is added twice.
  const announce = byId('announce');
  announce.textContent = '';
  setTimeout(() => (announce.textContent = `${productName} added to cart`), 50);
}

/**
 * Draws the product cards.
 * @returns {void}
 */
function renderProducts() {
  const list = byId('products');
  list.replaceChildren(
    ...products.map((product, index) => {
      const card = document.createElement('article');
      card.className = 'product reveal';
      card.style.setProperty('--i', String(index + 2));
      // Only constant markup goes in as HTML; the catalogue's text and photo address are set as properties.
      card.innerHTML = `<div class="product-art"><img alt="" width="800" height="800" loading="lazy" decoding="async" /></div>
        <h3></h3><p class="desc"></p>
        <div class="product-foot"><span class="price">${dollars(product.priceCents)}</span>
        <button class="button" type="button">${ICONS.plus}Add to cart</button></div>`;
      // The name is in the heading right below, so the photo's alt text stays empty rather than repeating it.
      /** @type {HTMLImageElement} */ (card.querySelector('img')).src = product.image;
      /** @type {HTMLElement} */ (card.querySelector('h3')).textContent = product.name;
      /** @type {HTMLElement} */ (card.querySelector('.desc')).textContent = product.description;
      const add = /** @type {HTMLButtonElement} */ (card.querySelector('button'));
      add.addEventListener('click', () => {
        setQuantity(product.id, (cart.get(product.id) ?? 0) + 1);
        confirmAdded(add, product.name);
      });
      return card;
    }),
  );
}

/**
 * Builds one cart line with its quantity stepper.
 * @param {import('./catalogue.js').Product} product The product.
 * @param {number} quantity How many are in the cart.
 * @returns {HTMLLIElement} The list item.
 */
function cartLine(product, quantity) {
  const item = document.createElement('li');
  item.className = 'cart-line';
  item.innerHTML = `<div class="item"><span class="name"></span><span class="each">${dollars(product.priceCents)} each</span></div>
    <div class="stepper" role="group"><button type="button" data-step="-1">${ICONS.minus}</button><output>${quantity}</output><button type="button" data-step="1">${ICONS.plus}</button></div>
    <span class="line-total">${dollars(product.priceCents * quantity)}</span>`;
  /** @type {HTMLElement} */ (item.querySelector('.name')).textContent = product.name;
  const [less, more] = item.querySelectorAll('button');
  const group = /** @type {HTMLElement} */ (item.querySelector('.stepper'));
  group.setAttribute('aria-label', `Quantity of ${product.name}`);
  less?.setAttribute('aria-label', quantity === 1 ? `Remove ${product.name}` : `One fewer ${product.name}`);
  more?.setAttribute('aria-label', `One more ${product.name}`);
  if (more) more.disabled = quantity >= MAX_QUANTITY;
  less?.addEventListener('click', () => setQuantity(product.id, quantity - 1));
  more?.addEventListener('click', () => setQuantity(product.id, quantity + 1));
  return item;
}

/**
 * Draws the cart, the totals and the Pay button's label.
 * @returns {void}
 */
function renderCart() {
  const body = byId('cart-body');
  const total = totalCents();
  const lines = products.filter((product) => cart.has(product.id));
  const count = [...cart.values()].reduce((sum, quantity) => sum + quantity, 0);
  const badge = byId('cart-count');
  badge.hidden = count === 0;
  badge.textContent = count === 1 ? '1 item' : `${count} items`;
  const content = document.createElement('div');
  content.className = 'cart-body';
  if (lines.length === 0) {
    content.innerHTML = `<div class="empty"><span class="tile">${ICONS.bag}</span><strong>Your cart is empty</strong><p>Add something from the shop to get started.</p></div>`;
  } else {
    const list = document.createElement('ul');
    list.className = 'cart-lines';
    list.append(...lines.map((product) => cartLine(product, cart.get(product.id) ?? 0)));
    content.append(list);
  }
  const summary = document.createElement('dl');
  summary.className = 'summary';
  summary.innerHTML = `<div class="pair"><dt>Subtotal</dt><dd>${dollars(total)}</dd></div>
    <div class="pair"><dt>GST included</dt><dd>${dollars(gstIncluded(total))}</dd></div>
    <div class="pair total"><dt>Total (AUD)</dt><dd>${dollars(total)}</dd></div>`;
  content.append(summary);
  body.replaceChildren(content);
  syncPay();
}

/**
 * Sets the Pay button's label and whether it can be pressed: it needs something in the cart, a Turnstile token and no payment under way.
 * @returns {void}
 */
function syncPay() {
  const total = totalCents();
  payButton.textContent = total > 0 ? `Pay ${dollars(total)}` : 'Pay';
  payButton.disabled = total === 0 || !turnstileToken || paying;
}

/**
 * Checks one field and shows or clears its error.
 * @param {HTMLInputElement} input The field.
 * @returns {boolean} True when the field is valid.
 */
function validateField(input) {
  const error = byId(`${input.id}-error`);
  const valid = input.checkValidity();
  input.setAttribute('aria-invalid', String(!valid));
  error.textContent = valid ? '' : input.validity.valueMissing ? 'Enter this detail.' : 'Check this detail and try again.';
  return valid;
}

// #region docs-open-plugin
/**
 * Opens the ZenPay modal with the v3 plugin. The plugin sends every setting it is given to ZenPay, so each one is listed here.
 * The Worker made the signed values (fingerprint, timestamp, payment ID, callback address); the browser passes them through unchanged.
 * @param {Record<string, unknown>} launch The answer of `POST /api/v1/checkout`.
 * @returns {{ isSuccess: boolean, message?: string }} The plugin's answer: false with a message when a required setting is missing.
 */
function openPlugin(launch) {
  return window.jQuery
    .zpPayment({
      url: launch.url, // ZenPay's payment page for your program and environment
      apiKey: launch.apiKey,
      merchantCode: launch.merchantCode,
      fingerprint: launch.fingerprint, // signed by the Worker
      timestamp: launch.timestamp,
      merchantUniquePaymentId: launch.merchantUniquePaymentId,
      mode: launch.mode, // 0: a one-off payment
      paymentAmount: launch.paymentAmount,
      callbackUrl: launch.callbackUrl, // where ZenPay posts the result, with the signed `t` token
      redirectUrl: launch.redirectUrl, // where ZenPay sends the shopper back
      customerName: launch.customerName,
      customerEmail: launch.customerEmail,
      customerReference: launch.customerReference,
      allowCardOneOffPayment: launch.allowCardOneOffPayment,
      allowApplePayOneOffPayment: launch.allowApplePayOneOffPayment,
      allowGooglePayOneOffPayment: launch.allowGooglePayOneOffPayment,
      allowUnionPayOneOffPayment: launch.allowUnionPayOneOffPayment,
      allowAliPayPlusOneOffPayment: launch.allowAliPayPlusOneOffPayment,
      allowWeChatOneOffPayment: launch.allowWeChatOneOffPayment,
      allowBankAcOneOffPayment: launch.allowBankAcOneOffPayment,
      allowPayIdOneOffPayment: launch.allowPayIdOneOffPayment,
      allowCardTokenisePayment: launch.allowCardTokenisePayment,
    })
    .init();
}
// #endregion docs-open-plugin

/**
 * Starts the payment: validates, asks the Worker for the launch, remembers the token for the result page and opens the ZenPay modal.
 * @returns {Promise<void>}
 */
async function pay() {
  const invalid = customerFields.filter((input) => !validateField(input));
  if (invalid.length > 0) {
    invalid[0]?.focus();
    return;
  }
  paying = true;
  syncPay();
  say('info', 'Starting your payment.');
  try {
    // #region docs-pay
    const response = await fetch('/api/v1/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The cart as ids and quantities: the Worker prices it from the catalogue.
      body: JSON.stringify({
        turnstileToken,
        items: [...cart].map(([id, quantity]) => ({ id, quantity })),
        customer: {
          name: /** @type {HTMLInputElement} */ (byId('customerName')).value.trim(),
          email: /** @type {HTMLInputElement} */ (byId('customerEmail')).value.trim(),
          reference: /** @type {HTMLInputElement} */ (byId('customerReference')).value.trim() || undefined,
        },
      }),
    });
    if (!response.ok) {
      say(
        'error',
        response.status === 429
          ? 'Too many attempts. Wait a minute and try again.'
          : response.status === 403
            ? 'The human check failed or this website is not allowed. Reload the page and try again.'
            : 'We could not start your payment. Try again in a moment.',
      );
      return;
    }
    const launch = await response.json();
    // The result page reads this back after ZenPay returns the shopper. Each press of Pay replaces it.
    sessionStorage.setItem(
      'zpLaunch',
      JSON.stringify({ t: new URL(launch.callbackUrl).searchParams.get('t'), merchantUniquePaymentId: launch.merchantUniquePaymentId }),
    );
    const opened = openPlugin(launch);
    say(opened.isSuccess ? null : 'error', opened.isSuccess ? '' : 'We could not open the payment window. Try again in a moment.');
    if (!opened.isSuccess) console.error(`zpPayment: ${opened.message ?? 'no reason given'}`);
    // #endregion docs-pay
  } catch {
    say('error', 'We could not reach the payment service. Check your connection and try again.');
  } finally {
    paying = false;
    // A Turnstile token works once, so ask for a fresh one.
    turnstile?.reset();
    syncPay();
  }
}

try {
  products = await loadProducts();
} catch {
  say('error', 'We could not load the products. Reload the page to try again.');
}
renderProducts();
renderCart();

for (const input of customerFields) {
  input.addEventListener('blur', () => validateField(input));
  input.addEventListener('input', () => {
    input.setAttribute('aria-invalid', 'false');
    byId(`${input.id}-error`).textContent = '';
  });
}
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!payButton.disabled) void pay();
});

const turnstile = mountTurnstile(byId('turnstile'), {
  onToken: (token) => {
    turnstileToken = token;
    syncPay();
  },
  onGone: () => {
    turnstileToken = '';
    syncPay();
  },
});
if (!turnstile) say('error', 'The human check did not load. Reload the page to try again.');
