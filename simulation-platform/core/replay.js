// Replay of recorded telemetry. The player only moves a cursor over data that was recorded; the UI
// reads `store.sampleAt(player.t)`. Driven by an injected clock so it is testable and so the same
// code serves live review and saved runs.

export class ReplayPlayer {
  /**
   * @param {{tStart:number, tEnd:number}} span  anything with tStart/tEnd (a TelemetryStore)
   * @param {{now?:()=>number}} [opts] now() in milliseconds
   */
  constructor(span, opts = {}) {
    this.span = span;
    this.now = opts.now || (() => performance.now());
    this.t = span.tStart;
    this.speed = 1;
    this.playing = false;
    this.loop = false;
    this._last = 0;
  }

  play() {
    if (this.t >= this.span.tEnd) this.t = this.span.tStart;
    this.playing = true;
    this._last = this.now();
  }

  pause() {
    this.tick();
    this.playing = false;
  }

  seek(t) {
    this.t = Math.min(this.span.tEnd, Math.max(this.span.tStart, Number.isFinite(t) ? t : this.span.tStart));
    this._last = this.now();
  }

  setSpeed(x) {
    if (!Number.isFinite(x) || x <= 0) throw new Error('Replay speed must be a positive number');
    this.tick();
    this.speed = x;
  }

  /** Advance the cursor by elapsed wall time x speed. Returns the current replay time. */
  tick() {
    if (!this.playing) return this.t;
    const now = this.now();
    const dt = Math.max(0, now - this._last) / 1000;
    this._last = now;
    this.t += dt * this.speed;
    if (this.t >= this.span.tEnd) {
      if (this.loop && this.span.tEnd > this.span.tStart) {
        this.t = this.span.tStart + ((this.t - this.span.tStart) % (this.span.tEnd - this.span.tStart));
      } else {
        this.t = this.span.tEnd;
        this.playing = false;
      }
    }
    return this.t;
  }

  get fraction() {
    const d = this.span.tEnd - this.span.tStart;
    return d > 0 ? (this.t - this.span.tStart) / d : 0;
  }
}
