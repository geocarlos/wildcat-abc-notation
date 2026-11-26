/* Development/testing stand-in for the pywebview bridge. Loaded by app.js only when the page is
 * opened with ?mock=1 in a normal browser (no window.pywebview). It is never used in the real app.
 *
 * Query flags (all optional):
 *   doc=book|bookwarn|warn|empty|none   which document to start with (default: two-voice sample with repeats)
 *   cursor=bar|dot|highlight   cursor type          theme=light|dark|auto
 *   notation=%23rrggbb paper=%23rrggbb cursorcolor=%23rrggbb   custom colours
 *   zoom=1.5   editor=0   tempo=80   instrument=24
 *   seek=3.5       place the cursor at that time (seconds) without audio
 *   settings=1     open the settings panel         recent=1   open the recent-files menu
 *   play=1         press Play after load (headless: exercises the synth + timer path)
 *   tune=1         start on the second tune of a book */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);

  /* Show script errors on the page (so headless screenshots/DOM dumps reveal them). */
  const errBox = document.createElement('pre');
  errBox.id = 'mock-errors';
  errBox.style.cssText = 'position:fixed;left:0;right:0;bottom:24px;z-index:999;margin:0;padding:4px 8px;' +
    'background:#600;color:#fff;font:11px monospace;white-space:pre-wrap;user-select:text;display:none';
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(errBox));
  if (document.body) document.body.appendChild(errBox);
  const showError = (msg) => { errBox.style.display = 'block'; errBox.textContent += msg + '\n'; };
  window.addEventListener('error', (e) => showError('ERROR: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
  window.addEventListener('unhandledrejection', (e) => showError('REJECTION: ' + (e.reason && e.reason.stack || e.reason)));

  const SAMPLE = [
    'X:1', 'T:Two Voice Demo', 'C:Mock Composer', 'M:4/4', 'L:1/8', 'Q:1/4=120',
    '%%score {RH | LH}', 'K:G',
    'V:RH clef=treble name="RH"', 'V:LH clef=bass name="LH"',
    '[V:RH] |: "G"G2 B2 d2 g2 | "D"f2 d2 A2 d2 | "C"e2 c2 G2 c2 |1 "D"d4 B4 :|2 "G"G8 |]',
    '[V:LH] |: G,,4 D,4 | D,,4 A,,4 | C,,4 G,,4 |1 D,,4 D,,4 :|2 G,,8 |]',
    '[V:RH] |: B2 d2 g2 b2 | a2 f2 d2 f2 | g2 e2 c2 e2 | d4 B4 | G8 :|',
    '[V:LH] |: G,,4 D,4 | D,,4 A,,4 | C,,4 G,,4 | D,,4 D,,4 | G,,8 :|',
    '',
  ].join('\n');

  const BOOK = [
    'X:1', 'T:First tune', 'M:3/4', 'L:1/8', 'K:D', '|: d2 A2 F2 | G2 E2 C2 | D6 :|', '',
    'X:2', 'T:Second tune (reel)', 'M:4/4', 'L:1/8', 'K:Am', '|: A2 c2 e2 a2 | g2 e2 c2 e2 | d2 B2 G2 B2 | A8 :|', '',
  ].join('\n');

  const WARN = [
    'X:1', 'T:Warnings demo', 'M:4/4', 'L:1/8', 'K:C', '|: C2 E2 G2 c2 | B2 G2 !bogus! D2 G2 | A2 F2 E2 D2 | C8 :|', 'w: oh la', '',
  ].join('\n');

  const NEW_TUNE = 'X:1\nT:Untitled\nC:\nM:4/4\nL:1/8\nQ:1/4=100\nK:C\n|: C2 E2 G2 c2 | B2 G2 D2 G2 | A2 F2 E2 D2 | C8 :|\n';

  const docs = { bookwarn: BOOK.replace('| A8 :|', '| !bogus! A8 :|'), book: BOOK, warn: WARN, empty: '', default: SAMPLE };
  const which = q.get('doc') || 'default';

  const settings = {
    theme: q.get('theme') || 'auto',
    notation_color: q.get('notation') || '',
    paper_color: q.get('paper') || '',
    cursor_color: q.get('cursorcolor') || '',
    cursor_type: q.get('cursor') || 'bar',
    editor_visible: q.get('editor') !== '0',
    editor_width: 460,
    zoom: parseFloat(q.get('zoom')) || 1,
    tempo: parseInt(q.get('tempo'), 10) || 100,
    instrument: q.has('instrument') ? parseInt(q.get('instrument'), 10) : -1,
    loop: q.get('loop') === '1',
    recent: ['C:\\Music\\abc\\reels.abc', 'C:\\Music\\abc\\Jig of the Day.abc', 'D:\\tunes\\scottish\\strathspeys.abc'],
  };

  const log = (...a) => console.log('[mock-api]', ...a);
  const api = {
    get_state: async () => ({
      app_name: 'Wildcat ABC Notation (mock)', version: 'mock', settings: { ...settings },
      document: which === 'none' ? null : { path: 'C:\\Music\\abc\\demo.abc', text: docs[which] ?? SAMPLE, newline: '\r\n', encoding: 'utf-8', bom: false, warning: which === 'warn' ? 'File is not valid UTF-8; it was read as cp1252.' : '' },
      new_tune: NEW_TUNE,
      soundfont_url: 'sf/',
      offline_sound: true,
    }),
    open_dialog: async () => { log('open_dialog'); return { path: 'C:\\Music\\abc\\opened.abc', text: BOOK, newline: '\n', encoding: 'utf-8', bom: false, warning: '' }; },
    open_path: async (p) => ({ path: p, text: SAMPLE, newline: '\n', encoding: 'utf-8', bom: false, warning: '' }),
    save: async (path, text) => { log('save', path, text.length); return { ok: true, path }; },
    save_as: async (text, name) => { log('save_as', name, text.length); return { ok: true, path: 'C:\\Music\\abc\\' + name }; },
    new_document: async () => { log('new_document'); },
    set_document_state: async (path, text, dirty) => { window.__docState = { path, dirty, length: text.length }; },
    reveal: async (p) => log('reveal', p),
    update_settings: async (partial) => { Object.assign(settings, partial); return { ...settings }; },
  };
  window.pywebview = { api };

  /* Hooks used by app.js after startup. */
  window.WC_MOCK = {
    afterInit(app) {
      const P = app.Player;
      if (q.has('tune')) { document.getElementById('tune-select').value = q.get('tune'); document.getElementById('tune-select').dispatchEvent(new Event('change')); }
      if (q.has('seek')) P.seek(parseFloat(q.get('seek')) * 1000);
      if (q.get('settings') === '1') document.getElementById('btn-settings').click();
      if (q.get('recent') === '1') document.getElementById('btn-recent').click();
      if (q.get('play') === '1') {
        P.play();
        if (q.has('playseek')) setTimeout(() => P.seek(parseFloat(q.get('playseek')) * 1000), 4000);
      }
      if (q.has('edit')) { // simulate typing: append a measure, as the user would
        const ta = document.getElementById('editor');
        ta.value += q.get('edit') + '\n';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (q.has('clickat')) { // simulate a click on the notation at client x,y
        const [cx, cy] = q.get('clickat').split(',').map(Number);
        const target = document.elementFromPoint(cx, cy);
        if (target) target.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true }));
      }
      if (q.has('report')) {
        // Report what the player did (read with --dump-dom in headless runs).
        setTimeout(() => {
          const pre = document.createElement('pre');
          pre.id = 'play-report';
          const ta = document.getElementById('editor');
          pre.textContent = JSON.stringify({ ...window.__mockReport(), status: document.getElementById('status-text').textContent, hl: document.querySelectorAll('.wc-hl').length, sel: ta.value.slice(ta.selectionStart, ta.selectionEnd), selN: ta.selectionEnd - ta.selectionStart, docState: window.__docState, info: document.getElementById('status-info').textContent, svgs: document.querySelectorAll('#paper svg').length });
          document.body.appendChild(pre);
        }, parseInt(q.get('report'), 10) || 1000);
      }
      // Machine-readable summary for headless checks.
      window.__mockReport = () => ({ state: P.state, pos: P.position(), total: P.totalMs, hasTune: P.hasTune });
    },
  };

  window.dispatchEvent(new Event('pywebviewready'));
})();
