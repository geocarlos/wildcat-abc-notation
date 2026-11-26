/* ABC text editor: a plain <textarea> with a line-number gutter, Tab support and a clickable
 * warnings list. The textarea's value is only written on load (never on edits) so the native
 * undo stack keeps working. */
(function () {
  'use strict';
  const { $, stripTags } = WC.util;

  const ta = $('#editor');
  const gutter = $('#gutter');
  const gutterInner = $('#gutter-inner');
  const warnBox = $('#warnings');
  const warnList = $('#warnings-list');
  const warnTitle = $('#warnings-title');

  let lineCount = 0;
  const listeners = { input: [], caret: [] };

  /* ---- Gutter ---- */

  function updateGutter() {
    const n = ta.value.split('\n').length;
    if (n !== lineCount) {
      lineCount = n;
      let s = '';
      for (let i = 1; i <= n; i++) s += i + '\n';
      gutterInner.textContent = s;
      gutter.style.width = 'calc(' + Math.max(2, String(n).length) + 'ch + 17px)'; // digits + padding + border
    }
    syncScroll();
  }
  function syncScroll() { gutterInner.style.transform = 'translateY(' + -ta.scrollTop + 'px)'; }

  /* ---- Events ---- */

  ta.addEventListener('input', () => { updateGutter(); listeners.input.forEach((fn) => fn()); });
  ta.addEventListener('scroll', syncScroll);
  for (const type of ['keyup', 'click', 'focus']) {
    ta.addEventListener(type, () => listeners.caret.forEach((fn) => fn(ta.selectionStart, ta.selectionEnd)));
  }
  ta.addEventListener('keydown', (e) => {
    // Tab inserts a tab character (execCommand keeps it in the undo stack).
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (!document.execCommand('insertText', false, '\t')) { // fires "input" itself when it works
        ta.setRangeText('\t', ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    }
  });

  /* ---- Warnings ---- */

  /** "Music Line:3:12: message <span>…</span>" -> {line, col, text} (line/col 1-based, or null). */
  function parseWarning(html) {
    const text = stripTags(html).replace(/\s+/g, ' ').trim();
    const m = /^[^:]*:(\d+):(\d+):\s*(.*)$/.exec(text);
    return m ? { line: +m[1], col: +m[2], text: m[3] } : { line: null, col: null, text };
  }

  function setWarnings(list, lineOffset = 0) {
    warnList.textContent = '';
    const items = (list || []).map(parseWarning);
    for (const w of items) if (w.line) w.line += lineOffset;
    warnBox.hidden = items.length === 0;
    warnTitle.textContent = items.length === 1 ? '1 warning' : items.length + ' warnings';
    for (const w of items) {
      const li = document.createElement('li');
      li.textContent = (w.line ? 'Line ' + w.line + ': ' : '') + w.text;
      if (w.line) {
        li.tabIndex = 0;
        li.title = 'Go to line ' + w.line;
        const go = () => jumpTo(w.line, w.col);
        li.addEventListener('click', go);
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      }
      warnList.appendChild(li);
    }
  }

  /** Put the caret at line:col (1-based) and scroll it into view. */
  function jumpTo(line, col = 1) {
    const lines = ta.value.split('\n');
    const l = Math.min(Math.max(1, line), lines.length);
    let pos = 0;
    for (let i = 0; i < l - 1; i++) pos += lines[i].length + 1;
    pos += Math.min(Math.max(0, col - 1), lines[l - 1].length);
    select(pos, pos, true);
  }

  /** Select a character range; optionally focus and scroll it into view. */
  function select(start, end, focus = false) {
    if (focus) ta.focus();
    ta.setSelectionRange(start, end);
    // Scroll vertically so the line is visible (textarea has no scrollIntoView for ranges).
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 18;
    const line = ta.value.slice(0, start).split('\n').length - 1;
    const top = line * lh;
    if (top < ta.scrollTop || top > ta.scrollTop + ta.clientHeight - lh * 2) {
      ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
    }
    syncScroll();
  }

  window.WC.Editor = {
    get value() { return ta.value; },
    /** Replace the whole text (document load): resets the undo history. */
    setText(text) { ta.value = text; ta.scrollTop = 0; ta.setSelectionRange(0, 0); updateGutter(); },
    focus() { ta.focus(); },
    get hasFocus() { return document.activeElement === ta; },
    get selection() { return [ta.selectionStart, ta.selectionEnd]; },
    select,
    setWarnings,
    jumpTo,
    onInput(fn) { listeners.input.push(fn); },
    onCaret(fn) { listeners.caret.push(fn); },
  };
  updateGutter();
})();
