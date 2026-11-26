/* Small shared helpers: DOM shortcuts, debounce, status bar messages and popovers.
 * Everything in the app lives under the global `WC` namespace (plain scripts, no bundler). */
(function () {
  'use strict';
  const WC = (window.WC = window.WC || {});

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Trailing debounce. The returned function has `.flush()` and `.cancel()`. */
  function debounce(fn, ms) {
    let timer = null;
    let lastArgs = null;
    const run = () => { timer = null; fn(...lastArgs); };
    const wrapped = (...args) => { lastArgs = args; clearTimeout(timer); timer = setTimeout(run, ms); };
    wrapped.cancel = () => { clearTimeout(timer); timer = null; };
    wrapped.flush = () => { if (timer !== null) { clearTimeout(timer); run(); } };
    return wrapped;
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Last path component of a Windows or POSIX path. */
  const basename = (p) => String(p || '').split(/[\\/]/).pop();

  /** 83400 ms -> "1:23". */
  function fmtTime(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /** Strip HTML tags without ever executing anything (DOMParser documents are inert). */
  function stripTags(html) {
    return new DOMParser().parseFromString(String(html), 'text/html').body.textContent || '';
  }

  /* ---- Status bar ---------------------------------------------------------------------------
   * `flash` shows a message for a few seconds; `pin`/`unpin` keep keyed messages (e.g. "Loading
   * sound...") until they are removed. A flash hides pinned messages while it is visible. */
  const Status = (function () {
    const pinned = new Map(); // key -> {text, kind}
    let flashing = null;
    let flashTimer = null;

    function paint() {
      const target = $('#status-text');
      if (!target) return;
      let msg = flashing;
      if (!msg && pinned.size) msg = Array.from(pinned.values()).pop();
      target.textContent = msg ? msg.text : '';
      target.dataset.kind = msg ? msg.kind : '';
    }
    return {
      flash(text, kind = 'info', ms = 4000) {
        flashing = { text, kind };
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { flashing = null; paint(); }, kind === 'error' ? Math.max(ms, 8000) : ms);
        paint();
      },
      pin(key, text, kind = 'info') { pinned.set(key, { text, kind }); paint(); },
      unpin(key) { pinned.delete(key); paint(); },
    };
  })();

  /* ---- Popovers -----------------------------------------------------------------------------
   * Click the trigger to toggle; click outside or press Escape to close. The panel is positioned
   * under the trigger, shifted left when it would overflow the window. */
  const openPopovers = new Set();
  function popover(trigger, panel, { onOpen } = {}) {
    const api = {
      get isOpen() { return !panel.hidden; },
      open() {
        openPopovers.forEach((p) => p !== api && p.close());
        panel.hidden = false;
        const r = trigger.getBoundingClientRect();
        const w = panel.offsetWidth;
        panel.style.top = r.bottom + 4 + 'px';
        panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
        trigger.setAttribute('aria-expanded', 'true');
        openPopovers.add(api);
        if (onOpen) onOpen();
      },
      close() {
        panel.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        openPopovers.delete(api);
      },
      toggle() { api.isOpen ? api.close() : api.open(); },
    };
    // The trigger handles its own pointerdown so the outside-click closer below does not fight the toggle.
    trigger.addEventListener('pointerdown', (e) => e.stopPropagation());
    trigger.addEventListener('click', (e) => { e.stopPropagation(); api.toggle(); });
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    return api;
  }
  document.addEventListener('pointerdown', () => openPopovers.forEach((p) => p.close()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') openPopovers.forEach((p) => p.close()); });

  WC.util = { $, $$, debounce, clamp, basename, fmtTime, stripTags, Status, popover };
})();
