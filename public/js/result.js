/**
 * @file The result page. ZenPay sends the shopper here with its redirect query. This script keeps only five safe fields from it, clears
 * the address at once, tells the Worker the shopper returned (`PATCH /api/v1/checkout/:mupid`), then asks the Worker for the status
 * every 2 seconds (`GET /api/v1/checkout/:mupid`). The status is whatever the Worker's own record says; the query never decides it.
 */
import { dollars } from './catalogue.js';

/** The only fields read from ZenPay's redirect: the rest of its query holds card and customer details, which are never stored or logged. */
const SAFE_FIELDS = ['MerchantUniquePaymentId', 'PaymentReference', 'PaymentStatus', 'PaymentStatusString', 'BaseAmount'];
const POLL_EVERY_MS = 2000;
// A safety stop only: the Worker's own clock decides when a payment is unconfirmed.
const MAX_POLLS = 40;
const FIELD_LABELS = {
  MerchantUniquePaymentId: 'Payment ID',
  PaymentReference: 'Payment reference',
  PaymentStatus: 'Status code',
  PaymentStatusString: 'Status',
  BaseAmount: 'Amount',
};
const ICONS = {
  paid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  failed:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  waiting:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  missing:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
};

const box = document.getElementById('result');
const reportedBox = document.getElementById('reported');
const reportedList = document.getElementById('reported-list');
if (!box || !reportedBox || !reportedList) throw new Error('The result page is missing its containers.');

/**
 * Reads the safe fields from ZenPay's redirect query and clears the address, before anything else happens.
 * @returns {Record<string, string>} The safe fields that were present.
 */
function takeReportedFields() {
  const query = new URLSearchParams(location.search);
  /** @type {Record<string, string>} */
  const reported = {};
  for (const name of SAFE_FIELDS) {
    const value = query.get(name);
    if (value) reported[name] = value.slice(0, 100);
  }
  history.replaceState(null, '', '/result');
  return reported;
}

/**
 * Reads what the shop page stored when the shopper pressed Pay.
 * @returns {{ t: string, merchantUniquePaymentId: string } | null} The signed token and payment ID, or null when there is none in this browser.
 */
function readLaunch() {
  try {
    const launch = JSON.parse(sessionStorage.getItem('zpLaunch') ?? 'null');
    return typeof launch?.t === 'string' && typeof launch?.merchantUniquePaymentId === 'string' ? launch : null;
  } catch {
    return null;
  }
}

/**
 * Builds an element with text.
 * @param {string} tag The tag name.
 * @param {string} [className] The class attribute.
 * @param {string} [text] The text content.
 * @returns {HTMLElement} The element.
 */
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * Builds a list of label and value rows.
 * @param {[string, string][]} rows Label and value pairs.
 * @returns {HTMLElement} A `dl` element.
 */
function detailList(rows) {
  const list = make('dl', 'details');
  for (const [label, value] of rows) {
    const row = make('div', 'pair');
    row.append(make('dt', undefined, label), make('dd', undefined, value));
    list.append(row);
  }
  return list;
}

/**
 * Shows one state of the result card.
 * @param {object} state What to show.
 * @param {string} state.name Value for `data-state`, which colours the icon.
 * @param {keyof typeof ICONS | 'spinner'} state.icon The picture above the title.
 * @param {string} state.title The title.
 * @param {string} state.text One line of explanation.
 * @param {HTMLElement[]} [state.extra] Extra content (details, buttons) under the text.
 * @returns {void}
 */
function show({ name, icon, title, text, extra = [] }) {
  const picture = make('div', icon === 'spinner' ? 'spinner' : 'icon-tile');
  picture.setAttribute('aria-hidden', 'true');
  // The icons are this file's own constant markup.
  if (icon !== 'spinner') picture.innerHTML = ICONS[icon];
  box.dataset.state = name;
  box.replaceChildren(picture, make('h1', undefined, title), make('p', 'lead', text), ...extra);
}

/**
 * Builds the pill buttons under a result.
 * @param {{ label: string, href?: string, onClick?: () => void }[]} items The buttons.
 * @returns {HTMLElement} The row of buttons.
 */
function actions(items) {
  const row = make('div', 'actions');
  for (const { label, href, onClick } of items) {
    const control = href ? make('a', 'button') : make('button', 'button');
    control.textContent = label;
    if (href) control.setAttribute('href', href);
    else {
      control.setAttribute('type', 'button');
      control.addEventListener('click', () => onClick?.());
    }
    row.append(control);
  }
  return row;
}

/**
 * Shows the fields the browser reported, kept by the Worker for comparison.
 * @param {Record<string, string> | null} reported The reported fields.
 * @returns {void}
 */
function showReported(reported) {
  const rows = /** @type {[string, string][]} */ (
    Object.entries(FIELD_LABELS)
      .filter(([name]) => reported?.[name])
      .map(([name, label]) => {
        const value = reported?.[name] ?? '';
        return [label, name === 'BaseAmount' && Number.isFinite(Number(value)) ? dollars(Math.round(Number(value) * 100)) : value];
      })
  );
  reportedBox.hidden = rows.length === 0;
  reportedList.replaceChildren(...detailList(rows).children);
}

/**
 * Shows the Worker's answer.
 * @param {{ status: string, source: string | null, paymentReference: string | null, amount: number, reported: Record<string, string> | null }} view The status the Worker returned.
 * @param {() => void} again Called when the shopper asks to check again.
 * @returns {void}
 */
function showStatus(view, again) {
  showReported(view.reported);
  const rows = /** @type {[string, string][]} */ ([['Amount', dollars(Math.round(view.amount * 100))]]);
  if (view.paymentReference) rows.push(['Payment reference', view.paymentReference]);
  if (view.status === 'paid') {
    show({
      name: 'paid',
      icon: 'paid',
      title: 'Payment received',
      text: 'Thank you. ZenPay has confirmed your payment.',
      extra: [detailList(rows), actions([{ label: 'Back to the shop', href: '/' }])],
    });
  } else if (view.status === 'failed') {
    show({
      name: 'failed',
      icon: 'failed',
      title: 'Payment not completed',
      text: 'ZenPay did not take this payment. You have not been charged. You can try again.',
      extra: [detailList(rows), actions([{ label: 'Back to the shop', href: '/' }])],
    });
  } else {
    show({
      name: 'unconfirmed',
      icon: 'waiting',
      title: 'We could not confirm your payment yet',
      text: 'If you were charged, this page will show it once ZenPay confirms. You can check again now or reopen this page later.',
      extra: [
        detailList(rows),
        actions([
          { label: 'Check again', onClick: again },
          { label: 'Back to the shop', href: '/' },
        ]),
      ],
    });
  }
}

/**
 * Shows that this browser has no payment to look up.
 * @returns {void}
 */
function showMissing() {
  show({
    name: 'missing',
    icon: 'missing',
    title: "We can't find this payment",
    text: "This payment can't be found in this browser. Open this page in the browser and tab where you pressed Pay.",
    extra: [actions([{ label: 'Back to the shop', href: '/' }])],
  });
}

/**
 * Sends the browser report once, then follows the status until it is final.
 * @returns {Promise<void>}
 */
async function main() {
  const reported = takeReportedFields();
  const launch = readLaunch();
  if (!launch) return showMissing();
  const url = `/api/v1/checkout/${encodeURIComponent(launch.merchantUniquePaymentId)}`;
  const headers = { 'X-Payment-Token': launch.t };

  try {
    // A 409 means the report was sent before (this page was reopened): nothing more to send.
    const sent = await fetch(url, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reported }),
    });
    if (sent.status === 404) return showMissing();
  } catch {
    // The status request below still starts the Worker's clock.
  }

  /**
   * Asks for the status until it is no longer pending, then shows it.
   * @returns {Promise<void>}
   */
  async function follow() {
    for (let polls = 0; polls < MAX_POLLS; polls++) {
      try {
        const response = await fetch(url, { headers });
        if (response.status === 404) return showMissing();
        if (response.ok) {
          const view = await response.json();
          if (view.status !== 'pending') return showStatus(view, () => void follow());
        }
      } catch {
        // A network blip: try again on the next tick.
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
    show({
      name: 'slow',
      icon: 'waiting',
      title: 'This is taking longer than expected',
      text: 'We have not heard from ZenPay yet. You can check again or reopen this page later.',
      extra: [
        actions([
          { label: 'Check again', onClick: () => void follow() },
          { label: 'Back to the shop', href: '/' },
        ]),
      ],
    });
  }

  await follow();
}

void main();
