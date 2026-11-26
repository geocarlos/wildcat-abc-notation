/* Notation view: renders ABC with abcjs, draws the playback cursor and maps clicks to times.
 *
 * Cursor types (setCursorType):
 *   bar       a vertical line across every staff of the current system
 *   dot       a dot just below the current system
 *   highlight the sounding notes/rests, plus the bar lines that start the measure, in all voices
 *
 * The cursor overlay is a <g> appended inside the rendered <svg> (abcjs replaces the svg on every
 * render, so the overlay is rebuilt each time). Coordinates of timing events are SVG user units. */
(function () {
  'use strict';
  const { $ } = WC.util;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SELECTION_COLOR = '#2f7df6'; // editor caret -> notation selection (abcjs sets it as an attribute)

  const pane = $('#notation-pane');
  const paper = $('#paper');

  let visualObj = null;
  let svg = null;
  let barLine = null;   // <line> of the bar cursor (kept for "highlight" too, hidden, to locate the system)
  let dotMark = null;   // <circle> of the dot cursor
  let cursorType = 'bar';
  let events = [];      // timing events that have a position, in time order
  let groups = new Map(); // "line|left" -> {line, left, evs: [events at the same x (repeats)]}
  let byLine = new Map(); // line -> {top, height, groups: [sorted by left]}
  let lit = [];         // SVG elements currently carrying the highlight class
  let barCache = new WeakMap(); // event -> bar line elements that start its measure
  let currentEvent = null;
  let pickHandler = null;

  /* ---- Rendering ------------------------------------------------------------------------- */

  /** Staff width to request from abcjs: it is in output pixels, i.e. already includes the zoom. */
  function staffWidthFor() {
    const cs = getComputedStyle(paper);
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const avail = paper.clientWidth - pad;
    return Math.max(280, Math.floor(avail) - 30); // abcjs adds 15px of padding each side
  }

  /** Render one tune of `text`. Returns {visualObj, warnings:string[]}; visualObj is null for empty text. */
  function render(text, tuneIndex, zoom) {
    clearCursorState();
    paper.textContent = '';
    visualObj = null; svg = null; barLine = null; dotMark = null;
    if (!text.trim()) return { visualObj: null, warnings: [] };
    const tunes = ABCJS.renderAbc(paper, text, {
      startingTune: tuneIndex,
      add_classes: true,
      scale: zoom,
      staffwidth: staffWidthFor(),
      wrap: { minSpacing: 1.8, maxSpacing: 2.7, preferredMeasuresPerLine: 16 },
      selectionColor: SELECTION_COLOR,
    });
    visualObj = tunes && tunes[0] ? tunes[0] : null;
    svg = paper.querySelector('svg');
    // abcjs clips #paper to the svg's height; the dot below the last system must stay visible.
    paper.style.overflow = 'visible';
    if (svg) {
      svg.style.overflow = 'visible';
      buildOverlay();
    }
    return { visualObj, warnings: (visualObj && visualObj.warnings) || [] };
  }

  function buildOverlay() {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'wc-overlay');
    barLine = document.createElementNS(SVG_NS, 'line');
    barLine.setAttribute('class', 'wc-cursor-bar');
    dotMark = document.createElementNS(SVG_NS, 'circle');
    dotMark.setAttribute('class', 'wc-cursor-dot');
    dotMark.setAttribute('r', '4.5');
    g.append(barLine, dotMark);
    // Appended last so it paints above the music; pointer-events none so clicks reach the notes.
    svg.appendChild(g);
    applyCursorTypeClass();
  }

  /* ---- Timing index ----------------------------------------------------------------------- */

  /** Receive the timing events of the current tune (call after every render / tempo change). */
  function setTimings(noteTimings) {
    events = (noteTimings || []).filter((e) => e.type === 'event' && e.left != null && e.line != null);
    groups = new Map();
    byLine = new Map();
    barCache = new WeakMap();
    for (const ev of events) {
      const key = ev.line + '|' + Math.round(ev.left * 2) / 2;
      let grp = groups.get(key);
      if (!grp) {
        grp = { line: ev.line, left: ev.left, width: ev.width, evs: [] };
        groups.set(key, grp);
        let sys = byLine.get(ev.line);
        if (!sys) { sys = { top: ev.top, height: ev.height, groups: [] }; byLine.set(ev.line, sys); }
        sys.groups.push(grp);
      }
      grp.evs.push(ev);
    }
    for (const sys of byLine.values()) sys.groups.sort((a, b) => a.left - b.left);
  }

  /** Bar line elements (all voices) of `line`: [{x, els:[svg elements], startChar, endChar}]. */
  function barsOfLine(line) {
    const out = [];
    const sg = visualObj && visualObj.engraver && visualObj.engraver.staffgroups[line];
    if (!sg) return out;
    for (const voice of sg.voices) {
      for (const child of voice.children) {
        if (child.type === 'bar' && child.elemset && child.elemset.length) {
          out.push({ x: child.x, els: child.elemset, startChar: child.abcelem.startChar, endChar: child.abcelem.endChar });
        }
      }
    }
    return out;
  }

  /** Bar lines that open the measure of a measure-start event: those between the previous event's x and this one. */
  function barsStarting(ev) {
    let cached = barCache.get(ev);
    if (cached) return cached;
    cached = [];
    const sys = byLine.get(ev.line);
    if (sys) {
      const idx = sys.groups.findIndex((g) => g.left === ev.left);
      const prevLeft = idx > 0 ? sys.groups[idx - 1].left : -Infinity;
      for (const bar of barsOfLine(ev.line)) {
        if (bar.x > prevLeft && bar.x <= ev.left + 0.5) cached.push(...bar.els);
      }
    }
    barCache.set(ev, cached);
    return cached;
  }

  /* ---- Cursor ----------------------------------------------------------------------------- */

  function clearHighlight() {
    for (const el of lit) el.classList.remove('wc-hl');
    lit = [];
  }

  function clearCursorState() { clearHighlight(); currentEvent = null; }

  function applyCursorTypeClass() {
    if (svg) svg.dataset.cursor = cursorType;
  }

  function setCursorType(type) {
    cursorType = type;
    applyCursorTypeClass();
    if (currentEvent) showEvent(currentEvent, { scroll: false });
  }

  /** Move the cursor to a timing event. `scroll` keeps its system in view (during playback). */
  function showEvent(ev, { scroll = false } = {}) {
    if (!svg || !barLine || ev == null || ev.left == null) return;
    currentEvent = ev;
    // Bar cursor / system locator (always positioned; CSS hides it for the other types).
    const x = ev.left - 2;
    barLine.setAttribute('x1', x); barLine.setAttribute('x2', x);
    barLine.setAttribute('y1', ev.top); barLine.setAttribute('y2', ev.top + ev.height);
    dotMark.setAttribute('cx', ev.left + 1);
    dotMark.setAttribute('cy', ev.top + ev.height + 7);

    clearHighlight();
    if (cursorType === 'highlight') {
      const add = (el) => { if (el && el.classList) { el.classList.add('wc-hl'); lit.push(el); } };
      for (const voiceEls of ev.elements || []) for (const el of voiceEls || []) add(el);
      if (ev.measureStart) barsStarting(ev).forEach(add);
    }
    if (scroll) scrollIntoView();
  }

  function hideCursor() {
    clearHighlight();
    currentEvent = null;
    if (barLine) { barLine.removeAttribute('x1'); barLine.removeAttribute('x2'); }
    if (dotMark) dotMark.removeAttribute('cx');
  }

  /** Scroll the notation pane so the cursor's system is visible (only when it is not). */
  function scrollIntoView() {
    if (!barLine) return;
    const r = barLine.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    if (r.height === 0) return;
    const margin = 12;
    if (r.top < p.top + margin || r.bottom > p.bottom - margin) {
      const target = pane.scrollTop + (r.top - p.top) - Math.min(p.height * 0.2, 120);
      pane.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }
  }

  /* ---- Clicking: point -> time ------------------------------------------------------------ */

  /** Client coordinates -> SVG user units. */
  function toSvgPoint(clientX, clientY) {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  /**
   * Find what a click at client (x, y) means: the system under/nearest to the point, then the closest
   * note column or bar line on it. Returns {ev, startChar, endChar} where `ev` is the occurrence of
   * that column (repeats!) whose time is closest to `currentMs`; or null.
   */
  function pick(clientX, clientY, currentMs) {
    if (!svg || !byLine.size) return null;
    const p = toSvgPoint(clientX, clientY);

    // 1. system: the one containing y, else the vertically nearest.
    let best = null, bestDist = Infinity;
    for (const [line, sys] of byLine) {
      const d = p.y < sys.top ? sys.top - p.y : p.y > sys.top + sys.height ? p.y - (sys.top + sys.height) : 0;
      if (d < bestDist) { bestDist = d; best = line; }
    }
    const sys = byLine.get(best);

    // 2. column: nearest note column, or bar line (which maps to the column after it).
    let target = null, targetDist = Infinity;
    for (const grp of sys.groups) {
      const cx = grp.left + (grp.width ? Math.min(grp.width, 12) / 2 : 0);
      const d = Math.abs(p.x - cx);
      if (d < targetDist) { targetDist = d; target = { grp }; }
    }
    for (const bar of barsOfLine(best)) {
      const d = Math.abs(p.x - bar.x);
      const next = sys.groups.find((g) => g.left >= bar.x - 0.5);
      if (next && d < targetDist) { targetDist = d; target = { grp: next, bar }; }
    }
    if (!target) return null;

    // 3. occurrence closest to the current play position.
    let ev = target.grp.evs[0];
    for (const cand of target.grp.evs) {
      if (Math.abs(cand.milliseconds - currentMs) < Math.abs(ev.milliseconds - currentMs)) ev = cand;
    }
    const src = target.bar || ev;
    return { ev, startChar: src.startChar, endChar: src.endChar, kind: target.bar ? 'bar' : 'note', dist: targetDist, x: p.x, y: p.y };
  }

  paper.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !pickHandler || !svg || !e.target.closest('svg')) return;
    pickHandler(e.clientX, e.clientY);
  });

  /* ---- Editor caret -> notation selection --------------------------------------------------- */

  function selectRange(start, end) {
    if (visualObj && visualObj.engraver && visualObj.engraver.rangeHighlight) {
      visualObj.engraver.rangeHighlight(start, end);
    }
  }

  window.WC.Notation = {
    render,
    setTimings,
    setCursorType,
    showEvent,
    hideCursor,
    pick,
    selectRange,
    /** Register fn(clientX, clientY) called when the notation is clicked. */
    onPointerPick(fn) { pickHandler = fn; },
    get hasTune() { return !!visualObj; },
  };
})();
