/**
 * @file The Cloudflare Turnstile widget. It is rendered explicitly (the page loads `api.js?render=explicit`), fills the width of its
 * column (`size: 'flexible'`) and follows the page theme: the widget cannot change theme in place, so a theme change removes it and renders
 * it again.
 */

/**
 * The site key of the Turnstile widget. It is the `TURNSTILE_SITE_KEY` Worker setting: the Worker writes it into the page's
 * `<meta name="turnstile-site-key">` when it serves `/`.
 * @returns {string} The site key, or an empty string when the page was not served by the Worker.
 */
const siteKey = () => document.querySelector('meta[name="turnstile-site-key"]')?.getAttribute('content') ?? '';

/**
 * @typedef {object} TurnstileHandle
 * @property {() => void} reset Asks for a fresh token. A token works once, so call this after every use.
 */

/**
 * Renders the widget into `container` and keeps it in step with the page theme.
 * @param {HTMLElement} container The element to render into.
 * @param {object} options Widget options.
 * @param {(token: string) => void} options.onToken Called with each new token.
 * @param {() => void} options.onGone Called when the token is no longer usable (expired, error, or the widget was redrawn).
 * @returns {TurnstileHandle | null} A handle, or null when Cloudflare's script did not load or the page carries no site key.
 */
export function mountTurnstile(container, { onToken, onGone }) {
  const api = /** @type {any} */ (window).turnstile;
  if (!api || !siteKey()) return null;
  /** @type {string | undefined} */
  let widgetId;

  /**
   * Draws the widget in the page's current theme.
   * @returns {void}
   */
  const draw = () => {
    widgetId = api.render(container, {
      sitekey: siteKey(),
      size: 'flexible',
      theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
      callback: onToken,
      'expired-callback': onGone,
      'error-callback': onGone,
    });
  };

  api.ready(draw);
  document.addEventListener('themechange', () => {
    if (widgetId === undefined) return;
    api.remove(widgetId);
    onGone();
    draw();
  });

  return {
    /**
     * Drops the used token and asks Cloudflare for a fresh one.
     * @returns {void}
     */
    reset: () => {
      onGone();
      if (widgetId !== undefined) api.reset(widgetId);
    },
  };
}
