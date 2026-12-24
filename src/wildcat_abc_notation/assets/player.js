/* Audio playback + timing, built directly on abcjs's CreateSynth and TimingCallbacks
 * (SynthController is deliberately not used: it does not reset cleanly when the tune is re-rendered).
 *
 *  - TimingCallbacks is created as soon as a tune is set (no audio needed): it provides the event
 *    timeline used for the cursor and for click-to-seek, and drives the cursor while playing.
 *  - The synth is created lazily on the first Play (priming renders the whole tune, which can take a
 *    moment) and thrown away whenever the audio would change (text, tempo, instrument).
 *  - Everything is expressed in seconds/milliseconds of the *warped* timeline, so synth and timer agree.
 *
 * States: 'stopped' | 'loading' | 'playing' | 'paused'. */
(function () {
  'use strict';

  const Player = {
    // Settings (set through configure()).
    soundFontUrl: 'sf/',
    warp: 100,          // tempo percent
    program: -1,        // GM program, or -1 = as written
    loop: false,

    // Callbacks assigned by the app.
    onState: () => {},        // (state)
    onEvent: () => {},        // (timingEvent) the cursor moved
    onProgress: () => {},     // (positionMs, totalMs)
    onTimings: () => {},      // (noteTimings) timeline (re)built
    onError: () => {},        // (message)

    state: 'stopped',
    visualObj: null,
    timer: null,
    synthPromise: null,       // resolves to a primed CreateSynth for the current tune/warp/program
    synth: null,
    posMs: 0,
    _token: 0,                // bumped to cancel an in-flight load

    get totalMs() { return this.timer && this.timer.lastMoment ? this.timer.lastMoment : 0; },
    get hasTune() { return !!(this.timer && this.timer.noteTimings && this.timer.noteTimings.length); },

    /* ---- Tune / settings ---- */

    /**
     * Use a freshly rendered tune. With `keep` (layout-only re-render: zoom, resize) the audio, play
     * state and position survive; otherwise playback stops and the position returns to 0.
     */
    setTune(visualObj, keep = false) {
      const wasPlaying = keep && this.state === 'playing';
      const pos = keep ? this._currentPos() : 0;
      this._killTimer();
      if (!keep) { this._token++; this._discardSynth(); this._setState('stopped'); }
      this.visualObj = visualObj;
      this.posMs = pos;
      this._buildTimer();
      if (!this.timer) return;
      if (wasPlaying) this.timer.start(pos / 1000, 'seconds');
      else this._place(pos);
    },

    /** Change tempo (percent), instrument (GM program or -1), loop and sound font location. */
    configure({ warp, program, loop, soundFontUrl } = {}) {
      if (loop !== undefined) this.loop = !!loop;
      if (soundFontUrl !== undefined) this.soundFontUrl = soundFontUrl;
      const warpChanged = warp !== undefined && warp !== this.warp;
      const programChanged = program !== undefined && program !== this.program;
      if (!warpChanged && !programChanged) return;

      const wasPlaying = this.state === 'playing';
      const wasLoading = this.state === 'loading';
      let pos = this._currentPos();
      if (wasPlaying) this._stopAudio();
      this._token++; // also cancels a load that is still in flight
      if (this.state === 'loading') this._setState(pos > 0 ? 'paused' : 'stopped');
      if (warpChanged) {
        pos = pos * this.warp / warp; // same musical position on the new timeline
        this.warp = warp;
      }
      if (programChanged) this.program = program;
      this._discardSynth();
      this._killTimer();
      this._buildTimer();
      this.posMs = pos;
      if (this.timer) this._place(pos);
      if (wasPlaying) this._setState('paused');
      if (wasPlaying || wasLoading) this.play(); // a Play that was still loading carries on with the new audio
    },

    /* ---- Transport ---- */

    togglePlay() {
      if (this.state === 'loading') { this._token++; this._setState(this.posMs > 0 ? 'paused' : 'stopped'); }
      else if (this.state === 'playing') this.pause();
      else this.play();
    },

    async play() {
      if (this.state === 'playing' || this.state === 'loading' || !this.hasTune) return;
      const token = ++this._token;
      // Browsers only allow audio after a user gesture: create/resume the context right now.
      try {
        ABCJS.synth.registerAudioContext();
        ABCJS.synth.activeAudioContext().resume();
      } catch (e) { /* surfaced by init below */ }

      if (!this.synthPromise) this._setState('loading');
      const load = this._ensureSynth();
      let synth;
      try {
        synth = await load;
      } catch (e) {
        if (this.synthPromise === load) this.synthPromise = null; // a newer load may have replaced this one
        if (token === this._token) {
          this._setState(this.posMs > 0 ? 'paused' : 'stopped');
          this.onError(e && e.message ? e.message : 'Could not load the sound: ' + (e && e.status ? e.status : e));
        }
        return;
      }
      if (token !== this._token) return; // cancelled, or the tune changed meanwhile

      await ABCJS.synth.activeAudioContext().resume();
      if (token !== this._token) return;
      const sec = this.posMs / 1000;
      synth.seek(sec, 'seconds');
      synth.start();
      this.timer.start(sec, 'seconds');
      this._setState('playing');
    },

    pause() {
      if (this.state !== 'playing') return;
      this.posMs = this._currentPos();
      this.timer.pause();
      if (this.synth) this.synth.pause();
      this._setState('paused');
      this.onProgress(this.posMs, this.totalMs);
    },

    /** Stop and go back to the start. */
    stop() {
      this._token++;
      this._stopAudio();
      if (this.timer) this.timer.stop();
      this._setState('stopped');
      this.posMs = 0;
      if (this.timer) this._place(0);
    },

    /** Jump to a position (ms on the current timeline). Works while playing, paused or stopped. */
    seek(ms) {
      if (!this.timer) return;
      const max = Math.max(0, this.totalMs - 1);
      this.posMs = Math.min(Math.max(0, ms), max);
      this.timer.setProgress(this.posMs / 1000, 'seconds'); // also fires onEvent for that spot
      if (this.synth && this.state !== 'loading') this.synth.seek(this.posMs / 1000, 'seconds');
      this.onProgress(this.posMs, this.totalMs);
    },

    /** Current position in ms (accurate while playing). */
    position() { return this._currentPos(); },

    /* ---- Internals ---- */

    _setState(state) {
      if (this.state === state) return;
      this.state = state;
      this.onState(state);
    },

    _currentPos() {
      const t = this.timer;
      if (!t) return 0;
      if (this.state === 'playing' && t.isRunning && t.startTime) {
        return Math.min(performance.now() - t.startTime, this.totalMs);
      }
      return this.posMs;
    },

    /** Move the (stopped) timeline to `ms`: fires onEvent so the cursor appears there. */
    _place(ms) {
      this.posMs = ms;
      if (this.hasTune) this.timer.setProgress(ms / 1000, 'seconds');
      this.onProgress(ms, this.totalMs);
    },

    _buildTimer() {
      this.timer = null;
      const vo = this.visualObj;
      if (!vo) { this.onTimings([]); return; }
      let timer;
      try {
        const msPerMeasure = vo.millisecondsPerMeasure() * 100 / this.warp;
        const qpm = Math.round(vo.getBeatsPerMeasure() / msPerMeasure * 60000);
        timer = new ABCJS.TimingCallbacks(vo, {
          qpm: qpm || undefined,
          beatSubdivisions: 8,
          eventCallback: (ev) => this._onTimerEvent(timer, ev),
          beatCallback: () => {
            if (timer !== this.timer) return;
            this.posMs = timer.currentMillisecond();
            this.onProgress(this.posMs, this.totalMs);
          },
        });
      } catch (e) {
        console.error(e);
        this.onTimings([]);
        this.onError('Playback is not available for this tune: ' + e.message);
        return;
      }
      this.timer = timer;
      this.onTimings(timer.noteTimings || []);
    },

    /** Detach a timer so nothing it still has queued can call back into us. */
    _killTimer() {
      const t = this.timer;
      if (!t) return;
      t.eventCallback = null;
      t.beatCallback = null;
      try { t.stop(); } catch (e) { /* nothing to stop */ }
      clearTimeout(t.joggerTimer);
      this.timer = null;
    },

    _onTimerEvent(timer, ev) {
      if (timer !== this.timer) return undefined;
      if (ev) { this.onEvent(ev); return undefined; }

      // End of the tune.
      if (this.loop && this.state === 'playing') {
        timer.reset();
        clearTimeout(timer.joggerTimer); // start() below schedules a new one; avoid piling up
        timer.start(0, 'seconds');
        if (this.synth) { this.synth.finished(); this.synth.start(); }
        this.posMs = 0;
        return 'continue';
      }
      // Runs after TimingCallbacks has called its own stop().
      setTimeout(() => {
        if (timer !== this.timer) return;
        this._stopAudio(true);
        this._setState('stopped');
        this._place(0);
      }, 0);
      return undefined;
    },

    _stopAudio(finished = false) {
      if (!this.synth) return;
      try { finished ? this.synth.finished() : this.synth.stop(); } catch (e) { /* already stopped */ }
    },

    _discardSynth() {
      this._stopAudio();
      this.synth = null;
      this.synthPromise = null;
    },

    /** Create + prime the synth once per (tune, warp, program). */
    _ensureSynth() {
      if (this.synthPromise) return this.synthPromise;
      const vo = this.visualObj;
      const options = { soundFontUrl: this.soundFontUrl };
      if (this.program >= 0) options.program = this.program;
      const synth = new ABCJS.synth.CreateSynth();
      const p = synth
        .init({
          visualObj: vo,
          options,
          millisecondsPerMeasure: vo.millisecondsPerMeasure() * 100 / this.warp,
        })
        .then(() => synth.prime())
        .then(() => {
          if (this.synthPromise === p) this.synth = synth;
          return synth;
        });
      this.synthPromise = p;
      return p;
    },
  };

  window.WC = window.WC || {};
  window.WC.Player = Player;
})();
