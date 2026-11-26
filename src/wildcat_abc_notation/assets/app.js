/* Application glue: bridge to Python, documents, toolbar, settings, layout and keyboard shortcuts.
 * The heavy lifting lives in notation.js (rendering/cursor), player.js (audio + timing) and
 * editor.js (text area). */
(function () {
  'use strict';
  const { $, $$, debounce, clamp, basename, fmtTime, Status, popover } = WC.util;
  const { Notation, Player, Editor } = WC;

  const App = (window.WC.app = {});

  let api = null;          // window.pywebview.api
  let S = {};              // settings (mirrors Python's, see update_settings)
  let newTune = 'X:1\nT:Untitled\nK:C\n';
  let doc = { path: null, savedText: '' };
  let tuneIndex = 0;       // which tune of a tunebook is shown
  let tuneStarts = [];     // char offset where each tune starts (abcjs reports warning lines relative to it)
  let tuneSig = '';        // signature of the tune list, to avoid rebuilding the picker needlessly
  let dragSlider = false;
  let ready = false;       // first render done (enables resize re-rendering)
  let lastPaperWidth = 0;

  const els = {
    pane: $('#editor-pane'), splitter: $('#splitter'), notation: $('#notation-pane'), paper: $('#paper'),
    play: $('#btn-play'), playIcon: $('#play-icon'), stop: $('#btn-stop'), pos: $('#pos'), time: $('#time'),
    loop: $('#btn-loop'), tempo: $('#tempo'), instrument: $('#instrument'),
    tuneField: $('#tune-field'), tuneSelect: $('#tune-select'), editorBtn: $('#btn-editor'),
    info: $('#status-info'),
  };

  /* =========================================================================================
   * Bridge
   * ========================================================================================= */

  function bridgeReady() { return !!(window.pywebview && window.pywebview.api && window.pywebview.api.get_state); }

  /** Resolves when window.pywebview.api exists (or, with ?mock=1 in a plain browser, a fake one). */
  function waitForBridge() {
    return new Promise((resolve) => {
      if (bridgeReady()) return resolve();
      window.addEventListener('pywebviewready', () => resolve(), { once: true });
      if (new URLSearchParams(location.search).get('mock') === '1') {
        const s = document.createElement('script');
        s.src = 'mock-api.js';
        document.head.appendChild(s);
      }
    });
  }

  /* =========================================================================================
   * Rendering
   * ========================================================================================= */

  /** Refresh the tune picker from the text; keeps `tuneIndex` valid. */
  function updateTunes(text) {
    let tunes = [];
    try { tunes = new ABCJS.TuneBook(text).tunes; } catch (e) { tunes = []; }
    tuneStarts = tunes.map((t) => t.startPos || 0);
    const labels = tunes.map((t, i) => (t.id !== undefined && t.id !== '' ? t.id : i + 1) + '. ' + (t.title || 'Untitled'));
    tuneIndex = clamp(tuneIndex, 0, Math.max(0, labels.length - 1));
    const sig = labels.join('\n');
    if (sig !== tuneSig) {
      tuneSig = sig;
      els.tuneSelect.textContent = '';
      labels.forEach((label, i) => els.tuneSelect.add(new Option(label, i)));
    }
    els.tuneSelect.value = String(tuneIndex);
    els.tuneField.hidden = labels.length < 2;
    return labels.length;
  }

  /** Render the current text. `keepPlayback`: layout-only change (zoom/resize), so audio and position survive. */
  function rerender({ keepPlayback = false } = {}) {
    const text = Editor.value;
    updateTunes(text);
    let result;
    try {
      result = Notation.render(text, tuneIndex, S.zoom || 1);
    } catch (e) {
      console.error(e);
      Status.flash('Could not render this tune: ' + e.message, 'error');
      result = { visualObj: null, warnings: [] };
    }
    Player.setTune(result.visualObj, keepPlayback);
    // abcjs numbers warning lines from the start of the tune; the editor wants whole-file lines.
    const lineOffset = text.slice(0, tuneStarts[tuneIndex] || 0).split('\n').length - 1;
    Editor.setWarnings(result.warnings, lineOffset);
    $('#empty-msg').hidden = !!text.trim();
    if (Editor.hasFocus) Notation.selectRange(...Editor.selection);
    updateTransport();
    updateInfo();
    lastPaperWidth = els.paper.clientWidth;
  }
  const rerenderSoon = debounce(() => rerender(), 250);
  const relayoutSoon = debounce(() => rerender({ keepPlayback: true }), 180);

  /* =========================================================================================
   * Documents
   * ========================================================================================= */

  const isDirty = () => Editor.value !== doc.savedText;

  /** Tell Python the current path/text/dirty (window title, save-on-close). Throttled while typing. */
  function syncNow() {
    syncTimer = null;
    if (api) api.set_document_state(doc.path, Editor.value, isDirty());
  }
  let syncTimer = null;
  function syncSoon() { if (syncTimer === null) syncTimer = setTimeout(syncNow, 200); }

  function updateInfo() {
    const name = doc.path ? basename(doc.path) : 'Untitled';
    const tunes = els.tuneSelect.options.length;
    els.info.textContent = name + (isDirty() ? ' \u2022 modified' : '') + (tunes > 1 ? '  |  tune ' + (tuneIndex + 1) + ' of ' + tunes : '');
    els.info.title = doc.path || '';
  }

  function loadDocument(d) {
    doc = { path: d.path || null, savedText: d.text };
    tuneIndex = 0;
    Editor.setText(d.text);
    rerenderSoon.cancel();
    rerender();
    syncNow();
    if (d.warning) Status.flash(d.warning, 'warn', 12000);
  }

  function confirmDiscard() {
    return !isDirty() || window.confirm('This document has unsaved changes. Discard them?');
  }

  async function newDocument() {
    if (!confirmDiscard()) return;
    await api.new_document();
    loadDocument({ path: null, text: newTune });
    Editor.focus();
  }

  /** Common open flow: confirm discarding, fetch a document through `fetchDoc`, load it. */
  async function openWith(fetchDoc) {
    if (!confirmDiscard()) return;
    const d = await fetchDoc();
    if (!d) return; // dialog cancelled
    if (d.error) { Status.flash(d.error, 'error'); return; }
    loadDocument(d);
    refreshRecent();
  }
  const openDialog = () => openWith(() => api.open_dialog());
  const openPath = (path) => openWith(() => api.open_path(path));

  /** Suggested file name for Save As: the current file, else the first T: title. */
  function suggestName() {
    if (doc.path) return basename(doc.path);
    const m = /^T:\s*(.+)$/m.exec(Editor.value);
    const title = m ? m[1].replace(/[\\/:*?"<>|]+/g, ' ').trim() : '';
    return (title || 'untitled') + '.abc';
  }

  async function save(saveAs = false) {
    const text = Editor.value;
    const res = saveAs || !doc.path ? await api.save_as(text, suggestName()) : await api.save(doc.path, text);
    if (res.ok) {
      doc = { path: res.path, savedText: text };
      syncNow();
      updateInfo();
      refreshRecent();
      Status.flash('Saved ' + basename(res.path));
    } else if (!res.cancelled) {
      Status.flash(res.error || 'Could not save.', 'error');
    }
    return !!res.ok;
  }

  /** The recent list changes on the Python side; fetch it again (update_settings returns everything). */
  function refreshRecent() {
    api.update_settings({}).then((s) => { S.recent = s.recent || []; });
  }

  /** Called by Python when a file is dropped on the window. */
  window.wcApp = { requestOpen: (path) => openPath(path) };

  /* =========================================================================================
   * Settings
   * ========================================================================================= */

  const cursorDefaults = () => getComputedStyle(document.documentElement).getPropertyValue('--cursor-default').trim();

  /** "rgb(1, 2, 3)" or "#abc" -> "#rrggbb" (for <input type=color>). */
  function toHex(css) {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css);
    if (m) return '#' + [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('');
    if (/^#[0-9a-f]{3}$/i.test(css)) return '#' + css.slice(1).split('').map((c) => c + c).join('');
    return /^#[0-9a-f]{6}$/i.test(css) ? css : '#000000';
  }

  const COLOR_SETTINGS = {
    notation_color: { input: '#set-notation', cssVar: '--notation-color', effective: () => toHex(getComputedStyle(els.paper).color) },
    paper_color: { input: '#set-paper', cssVar: '--paper-color', effective: () => toHex(getComputedStyle(els.notation).backgroundColor) },
    cursor_color: { input: '#set-cursor', cssVar: '--cursor-color', effective: () => toHex(cursorDefaults()) },
  };

  /** Push the current settings into the page (CSS, widgets, player). Safe to call repeatedly. */
  function applySettings() {
    const root = document.documentElement;
    root.dataset.theme = ['light', 'dark'].includes(S.theme) ? S.theme : 'auto';
    for (const [key, c] of Object.entries(COLOR_SETTINGS)) {
      if (S[key]) root.style.setProperty(c.cssVar, S[key]); else root.style.removeProperty(c.cssVar);
    }
    refreshSettingsControls();
    Notation.setCursorType(S.cursor_type || 'bar');
    setEditorVisible(S.editor_visible !== false, false);
    els.pane.style.width = clamp(S.editor_width || 460, 200, 2000) + 'px';
    els.tempo.value = S.tempo || 100;
    els.instrument.value = String(S.instrument ?? -1);
    els.loop.setAttribute('aria-pressed', String(!!S.loop));
  }

  /** Show settings in the popover controls; colour pickers show the effective colour when unset. */
  function refreshSettingsControls() {
    $('#set-theme').value = S.theme || 'auto';
    for (const [key, c] of Object.entries(COLOR_SETTINGS)) {
      $(c.input).value = S[key] || c.effective();
      $(`[data-reset="${key}"]`).disabled = !S[key];
    }
    $$('input[name="cursor_type"]').forEach((r) => { r.checked = r.value === (S.cursor_type || 'bar'); });
    $('#set-zoom').value = S.zoom || 1;
    $('#set-zoom-out').textContent = Math.round((S.zoom || 1) * 100) + '%';
  }

  /** Update local settings and tell Python (fire and forget). */
  function persist(partial) {
    Object.assign(S, partial);
    if (api) api.update_settings(partial);
  }

  function setupSettingsPanel() {
    const panel = $('#settings-panel');
    popover($('#btn-settings'), panel, { onOpen: refreshSettingsControls });

    $('#set-theme').addEventListener('change', (e) => {
      persist({ theme: e.target.value });
      applySettings();
    });
    for (const [key, c] of Object.entries(COLOR_SETTINGS)) {
      const input = $(c.input);
      input.addEventListener('input', () => { // live preview
        document.documentElement.style.setProperty(c.cssVar, input.value);
      });
      input.addEventListener('change', () => { persist({ [key]: input.value }); applySettings(); });
    }
    $$('[data-reset]').forEach((b) => b.addEventListener('click', () => {
      persist({ [b.dataset.reset]: '' });
      applySettings();
    }));
    $$('input[name="cursor_type"]').forEach((r) => r.addEventListener('change', () => {
      persist({ cursor_type: r.value });
      Notation.setCursorType(r.value);
    }));
    $('#set-zoom').addEventListener('input', (e) => setZoom(parseFloat(e.target.value)));
  }

  const persistZoomSoon = debounce(() => persist({ zoom: S.zoom }), 300);
  function setZoom(z) {
    S.zoom = clamp(Math.round(z * 100) / 100, 0.4, 3);
    $('#set-zoom').value = S.zoom;
    $('#set-zoom-out').textContent = Math.round(S.zoom * 100) + '%';
    persistZoomSoon();
    relayoutSoon();
  }

  /* =========================================================================================
   * Layout: editor pane, splitter
   * ========================================================================================= */

  function setEditorVisible(visible, save = true) {
    els.pane.hidden = !visible;
    els.splitter.hidden = !visible;
    els.editorBtn.setAttribute('aria-pressed', String(visible));
    if (save) persist({ editor_visible: visible });
  }

  function setupSplitter() {
    els.splitter.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      els.splitter.setPointerCapture(e.pointerId);
      els.splitter.classList.add('dragging');
      document.body.classList.add('resizing');
    });
    els.splitter.addEventListener('pointermove', (e) => {
      if (!els.splitter.hasPointerCapture(e.pointerId)) return;
      const left = els.pane.getBoundingClientRect().left;
      const max = Math.min(2000, window.innerWidth - 250);
      els.pane.style.width = clamp(e.clientX - left, 200, Math.max(200, max)) + 'px';
    });
    const end = (e) => {
      if (!els.splitter.hasPointerCapture(e.pointerId)) return;
      els.splitter.releasePointerCapture(e.pointerId);
      els.splitter.classList.remove('dragging');
      document.body.classList.remove('resizing');
      persist({ editor_width: Math.round(els.pane.getBoundingClientRect().width) });
    };
    els.splitter.addEventListener('pointerup', end);
    els.splitter.addEventListener('pointercancel', end);

    // Re-render when the notation pane's width changes (window or splitter resize).
    new ResizeObserver(() => {
      if (ready && Math.abs(els.paper.clientWidth - lastPaperWidth) > 1) relayoutSoon();
    }).observe(els.notation);
  }

  /* =========================================================================================
   * Transport + toolbar
   * ========================================================================================= */

  function updateTransport() {
    const has = Player.hasTune;
    els.play.disabled = !has;
    els.stop.disabled = !has;
    els.pos.disabled = !has;
    if (!has) { els.pos.value = 0; els.time.textContent = '0:00 / 0:00'; }
  }

  function setupToolbar() {
    // Keep keyboard focus where it is when clicking toolbar buttons (so Space still plays).
    $$('#toolbar button').forEach((b) => b.addEventListener('pointerdown', (e) => e.preventDefault()));

    $('#btn-new').addEventListener('click', newDocument);
    $('#btn-open').addEventListener('click', openDialog);
    $('#btn-save').addEventListener('click', () => save(false));
    $('#btn-saveas').addEventListener('click', () => save(true));
    els.play.addEventListener('click', () => Player.togglePlay());
    els.stop.addEventListener('click', () => Player.stop());
    els.editorBtn.addEventListener('click', () => setEditorVisible(els.pane.hidden));

    els.loop.addEventListener('click', () => {
      const on = els.loop.getAttribute('aria-pressed') !== 'true';
      els.loop.setAttribute('aria-pressed', String(on));
      persist({ loop: on });
      Player.configure({ loop: on });
    });
    els.tempo.addEventListener('change', () => {
      const v = clamp(Math.round(+els.tempo.value) || 100, 25, 300);
      els.tempo.value = v;
      persist({ tempo: v });
      Player.configure({ warp: v });
    });
    els.instrument.addEventListener('change', () => {
      const v = parseInt(els.instrument.value, 10);
      persist({ instrument: v });
      Player.configure({ program: v });
      els.instrument.blur();
    });
    els.tuneSelect.addEventListener('change', () => {
      tuneIndex = parseInt(els.tuneSelect.value, 10) || 0;
      els.tuneSelect.blur();
      rerender();
    });

    // Position slider: dragging seeks.
    els.pos.addEventListener('pointerdown', () => { dragSlider = true; });
    window.addEventListener('pointerup', () => { dragSlider = false; });
    els.pos.addEventListener('input', () => Player.seek(els.pos.value / 1000 * Player.totalMs));

    // Recent files menu.
    const menu = $('#recent-menu');
    const recentMenu = popover($('#btn-recent'), menu, {
      onOpen() {
        menu.textContent = '';
        const recent = S.recent || [];
        if (!recent.length) {
          const d = document.createElement('div');
          d.className = 'empty';
          d.textContent = 'No recent files';
          menu.appendChild(d);
        }
        for (const p of recent) {
          const b = document.createElement('button');
          b.title = p;
          b.textContent = basename(p);
          const dir = document.createElement('small');
          dir.textContent = p.slice(0, p.length - basename(p).length).replace(/[\\/]$/, '');
          b.appendChild(dir);
          b.addEventListener('click', () => { recentMenu.close(); openPath(p); });
          menu.appendChild(b);
        }
      },
    });

    // Instrument list: "As written" + the 128 GM programs grouped by family.
    els.instrument.add(new Option('As written in the tune', '-1'));
    WC.Instruments.FAMILIES.forEach(([family, names], f) => {
      const g = document.createElement('optgroup');
      g.label = family;
      names.forEach((n, i) => g.appendChild(new Option(n, String(f * 8 + i))));
      els.instrument.appendChild(g);
    });
  }

  function setupPlayer() {
    Player.onTimings = (nt) => Notation.setTimings(nt);
    Player.onEvent = (ev) => Notation.showEvent(ev, { scroll: Player.state === 'playing' });
    Player.onProgress = (ms, total) => {
      els.time.textContent = fmtTime(ms) + ' / ' + fmtTime(total);
      if (!dragSlider) els.pos.value = total ? Math.round(ms / total * 1000) : 0;
    };
    Player.onState = (state) => {
      els.playIcon.setAttribute('href', state === 'playing' ? '#i-pause' : '#i-play');
      els.play.dataset.busy = String(state === 'loading');
      els.play.title = (state === 'playing' ? 'Pause' : 'Play') + ' (Space)';
      if (state === 'loading') Status.pin('sound', 'Loading sound\u2026'); else Status.unpin('sound');
    };
    Player.onError = (msg) => Status.flash(msg, 'error');

    // Click on the notation: seek to the nearest note or bar, and select it in the editor.
    Notation.onPointerPick((x, y) => {
      const hit = Notation.pick(x, y, Player.position());
      if (!hit) return;
      Player.seek(hit.ev.milliseconds);
      if (hit.startChar != null) {
        Editor.select(hit.startChar, hit.endChar);
        Notation.selectRange(hit.startChar, hit.endChar);
      }
    });
    Editor.onCaret((s, e) => Notation.selectRange(s, e));
  }

  /* =========================================================================================
   * Keyboard
   * ========================================================================================= */

  /** True when the key press belongs to a text-entry control (so Space must not play). */
  function isTyping(el) {
    return !!el && el.matches && el.matches('textarea, select, input:not([type="range"]):not([type="color"])');
  }

  function setupKeyboard() {
    window.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && !e.altKey) {
        let handled = true;
        if (key === 'n') newDocument();
        else if (key === 'o') openDialog();
        else if (key === 's') save(e.shiftKey);
        else if (key === 'e') setEditorVisible(els.pane.hidden);
        else if (e.key === '=' || e.key === '+') setZoom((S.zoom || 1) + 0.1);
        else if (e.key === '-' || e.key === '_') setZoom((S.zoom || 1) - 0.1);
        else if (e.key === '0') setZoom(1);
        else handled = false;
        if (handled) e.preventDefault();
      } else if (e.key === ' ' && !ctrl && !e.altKey && !isTyping(document.activeElement)) {
        e.preventDefault();
        if (!e.repeat) Player.togglePlay();
      }
    });
    // A focused button would otherwise "click" on Space keyup.
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ' && !isTyping(document.activeElement)) e.preventDefault();
    });
    // Ctrl + wheel over the notation zooms it (instead of WebView2's page zoom).
    els.notation.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((S.zoom || 1) + (e.deltaY < 0 ? 0.1 : -0.1));
    }, { passive: false });
  }

  /* =========================================================================================
   * Startup
   * ========================================================================================= */

  async function boot() {
    await waitForBridge();
    api = window.pywebview.api;
    const state = await api.get_state();
    S = state.settings || {};
    newTune = state.new_tune || newTune;

    setupToolbar();
    setupSettingsPanel();
    setupSplitter();
    setupKeyboard();
    setupPlayer();
    Editor.onInput(() => {
      rerenderSoon();
      updateInfo();
      syncSoon();
    });
    Player.configure({
      warp: S.tempo || 100, program: S.instrument ?? -1, loop: !!S.loop,
      soundFontUrl: state.soundfont_url || 'sf/',
    });
    applySettings();
    // Dark/light "auto" follows the system: keep colour pickers' effective colours current.
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshSettingsControls);

    const d = state.document;
    if (d && d.error) {
      Status.flash(d.error, 'error');
      loadDocument({ path: null, text: newTune });
    } else {
      loadDocument(d || { path: null, text: newTune });
    }
    if (!state.offline_sound) Status.pin('offline', 'Online sound: no local sound bank', 'warn');
    ready = true;
    lastPaperWidth = els.paper.clientWidth;
    document.body.dataset.ready = '1';

    App.Player = Player; App.Notation = Notation; App.Editor = Editor; App.state = () => ({ S, doc, tuneIndex });
    App.setSettings = (partial) => { Object.assign(S, partial); applySettings(); relayoutSoon(); };
    if (window.WC_MOCK && window.WC_MOCK.afterInit) window.WC_MOCK.afterInit(App);
  }

  boot().catch((e) => {
    console.error(e);
    Status.flash('Startup failed: ' + (e && e.message ? e.message : e), 'error');
  });
})();
