/**
 * @file Light and dark theme for every page.
 *
 * This is the one file that is not an ES module: it is a plain script loaded in the page head with no `defer`, so `data-theme` is on
 * `<html>` before the first paint and the page never flashes the wrong theme. The choice is remembered in `localStorage`, and without a
 * choice the page follows `prefers-color-scheme`. Other scripts listen for the `themechange` event on `document`.
 */
(() => {
  const STORAGE_KEY = 'zpTheme';
  const dark = matchMedia('(prefers-color-scheme: dark)');

  /**
   * Reads the remembered choice. Storage can be blocked or empty, so every read is guarded.
   * @returns {'light' | 'dark' | null} The remembered theme, or null when there is none.
   */
  const remembered = () => {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * Puts a theme on the page and labels the toggle button for it.
   * @param {'light' | 'dark'} theme The theme to show.
   * @returns {void}
   */
  const show = (theme) => {
    document.documentElement.dataset.theme = theme;
    const toggle = document.getElementById('theme-toggle');
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(theme === 'dark'));
      toggle.setAttribute('aria-label', theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme');
    }
  };

  /**
   * Changes the theme after the page has loaded and tells the other scripts.
   * @param {'light' | 'dark'} theme The theme to show.
   * @returns {void}
   */
  const change = (theme) => {
    show(theme);
    document.dispatchEvent(new CustomEvent('themechange', { detail: { theme } }));
  };

  /**
   * The theme to start with: the remembered choice, else the system setting.
   * @returns {'light' | 'dark'} The theme to show.
   */
  const initial = () => remembered() ?? (dark.matches ? 'dark' : 'light');

  document.documentElement.dataset.theme = initial();

  document.addEventListener('DOMContentLoaded', () => {
    show(initial());
    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // The choice still applies to this visit.
      }
      change(next);
    });
    dark.addEventListener('change', () => {
      if (!remembered()) change(initial());
    });
  });
})();
