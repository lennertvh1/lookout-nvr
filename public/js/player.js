import { wsUrl } from './api.js';
const MS = window.ManagedMediaSource || window.MediaSource;

// Feeds fMP4 pieces into a <video> through Media Source Extensions.
class Feed {
  constructor(video, mime, onError) {
    if (!MS) throw new Error('This browser cannot play the stream. Use a current version of Chrome, Edge, Firefox or Safari.');
    if (!MS.isTypeSupported(mime)) throw new Error(/hvc1|hev1/.test(mime) ? 'This browser cannot play H.265 video. Turn on “Convert to H.264” in the camera settings.' : 'This browser cannot play this video format.');
    this.video = video; this.queue = []; this.dead = false; this.onError = onError;
    this.ms = new MS();
    video.disableRemotePlayback = true;
    this.url = URL.createObjectURL(this.ms);
    video.src = this.url;
    this.ms.addEventListener('sourceopen', () => {
      if (this.dead || this.sb) return;
      URL.revokeObjectURL(this.url);
      this.sb = this.ms.addSourceBuffer(mime);
      this.sb.addEventListener('updateend', () => this.pump());
      this.pump();
    });
  }
  append(b) { this.queue.push(b); this.pump(); }
  end() { this.ended = true; this.pump(); }
  pump() {
    if (this.dead || !this.sb || this.sb.updating || this.ms.readyState !== 'open') return;
    const v = this.video, b = this.sb.buffered;
    try {
      if (b.length && v.currentTime - b.start(0) > 60) return this.sb.remove(0, v.currentTime - 30);
      if (this.queue.length) { this.sb.appendBuffer(this.queue[0]); this.queue.shift(); this.onAppend?.(); } else if (this.ended) { this.ms.endOfStream(); this.onAppend?.(); }
    } catch (e) {
      if (e.name === 'QuotaExceededError' && b.length && v.currentTime - b.start(0) > 5) this.sb.remove(0, v.currentTime - 2);
      else if (e.name !== 'QuotaExceededError') this.onError?.(e);
    }
  }
  ahead() { const b = this.video.buffered; return b.length ? b.end(b.length - 1) - this.video.currentTime : 0; }
  close() { this.dead = true; this.queue = []; }
}

export class LivePlayer {
  constructor(video, cameraId, quality, onState = () => {}) {
    Object.assign(this, { video, cameraId, quality, onState, delay: 1000 });
    video.muted = video.muted || quality === 'low';
    this.vis = () => (document.hidden ? this.#drop() : this.#open());
    document.addEventListener('visibilitychange', this.vis);
    this.tick = setInterval(() => this.#chase(), 1000);
    if (!document.hidden) this.#open();
  }
  #open() {
    if (this.closed || this.ws) return;
    const ws = (this.ws = new WebSocket(wsUrl(`/ws/live?camera=${this.cameraId}&quality=${this.quality}`)));
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (m) => {
      if (this.ws !== ws) return;
      if (typeof m.data !== 'string') return this.feed?.append(m.data);
      this.feed?.close(); this.started = false;
      try { this.feed = new Feed(this.video, JSON.parse(m.data).mime, () => this.#reopen()); this.feed.onAppend = () => this.#chase(); this.delay = 1000; } catch (e) { this.onState('error', e.message); this.close(); }
    };
    ws.onclose = () => { if (this.ws === ws) this.#reopen(); };
  }
  #drop() { const w = this.ws; this.ws = null; w?.close(); this.feed?.close(); this.feed = null; this.started = false; }
  #reopen() { this.#drop(); clearTimeout(this.timer); this.timer = setTimeout(() => !document.hidden && this.#open(), this.delay); this.delay = Math.min(15000, this.delay * 2); }
  // Stay close to the live edge without visible jumps.
  #chase() {
    const v = this.video, b = v.buffered;
    if (!this.feed || !b.length) return;
    const end = b.end(b.length - 1), lag = end - v.currentTime;
    if (!this.started || lag > 4 || v.currentTime < b.start(b.length - 1) - 0.1) {
      v.currentTime = Math.max(b.start(b.length - 1), end - 0.6);
      if (!this.started) { this.started = true; v.play().then(() => this.onState('playing'), () => { v.muted = true; v.play().then(() => this.onState('playing'), () => {}); }); }
    }
    v.playbackRate = lag > 1.6 ? 1.1 : 1;
  }
  close() { this.closed = true; clearInterval(this.tick); clearTimeout(this.timer); document.removeEventListener('visibilitychange', this.vis); this.#drop(); }
}

export class Playback {
  // manual: the owner decides when to play (used to keep several cameras together).
  constructor(video, cameraId, { onState = () => {}, onEnd = () => {}, manual = false } = {}) {
    Object.assign(this, { video, cameraId, onState, onEnd, manual, rate: 1, start: 0, target: null });
    this.fin = () => this.feed && this.seek(this.stop + 1, !this.manual);
    video.addEventListener('ended', this.fin);
  }
  get time() { return this.target ?? this.start + this.video.currentTime * 1000; }
  has(t) { const b = this.video.buffered, rel = (t - this.start) / 1000; if (!this.feed || this.target !== null) return false; for (let i = 0; i < b.length; i++) if (rel >= b.start(i) && rel < b.end(i) - 0.2) return true; return false; }
  seek(t, play = true) {
    if (this.has(t)) { this.video.currentTime = (t - this.start) / 1000; if (play) this.play(); return; } // already loaded: jump inside it
    this.#stop();
    this.target = t; this.wantPlay = play;
    this.onState('loading');
    const ws = (this.ws = new WebSocket(wsUrl(`/ws/play?camera=${this.cameraId}&t=${Math.floor(t)}`)));
    ws.binaryType = 'arraybuffer';
    let done = false, used = 0;
    const live = () => this.ws === ws, from = () => Math.max(0, (t - this.start) / 1000);
    // Only ask for more while less than 40 seconds lie ready.
    const ack = () => { if (used && ws.readyState === 1 && this.feed && (this.target !== null || this.feed.ahead() < 40)) { ws.send(String(used)); used = 0; } };
    this.ackTimer = setInterval(ack, 300);
    ws.onmessage = (m) => {
      if (!live()) return;
      if (typeof m.data !== 'string') { this.feed?.append(m.data); used += m.data.byteLength; return ack(); }
      const d = JSON.parse(m.data);
      if (d.type === 'none') { done = true; return this.onEnd(); }
      if (d.type === 'error') { done = true; return this.onState('error', 'This recording could not be played'); }
      if (d.type === 'end') { done = true; return this.feed?.end(); }
      this.start = d.start; this.stop = d.end;
      let feed; try { feed = this.feed = new Feed(this.video, d.mime, () => live() && this.onState('error', 'This recording could not be played')); } catch (e) { done = true; return this.onState('error', e.message); }
      let ready = false;
      feed.onAppend = () => {
        const q = this.video.buffered;
        if (ready || !q.length || (q.end(q.length - 1) <= from() + 0.1 && !feed.ended)) return;
        ready = true;
        this.video.currentTime = Math.min(Math.max(from(), q.start(0)), q.end(q.length - 1) - 0.05);
        this.target = null; this.video.playbackRate = this.rate;
        this.onState('ready');
        if (this.wantPlay) this.play();
      };
    };
    ws.onclose = () => { if (live() && !done) this.onState('error', 'The connection was lost. Choose a moment to try again.'); };
  }
  #stop() { clearInterval(this.ackTimer); const w = this.ws; this.ws = null; w?.close(); this.feed?.close(); this.feed = null; }
  play() { this.wantPlay = true; if (this.target === null) this.video.play().catch(() => {}); }
  pause() { this.wantPlay = false; this.video.pause(); }
  setRate(r) { this.rate = r; this.video.playbackRate = r; }
  close() { this.#stop(); this.video.removeEventListener('ended', this.fin); }
}

// Shows the picture of a moment while someone drags along the timeline. Footage that is already loaded moves along
// directly; for the rest the server sends stills, one at a time and always the latest moment asked for.
export class Scrub {
  constructor(cameraId, playback, onGap = () => {}) {
    Object.assign(this, { cameraId, playback, onGap, img: document.createElement('img'), want: null, busy: false, on: false });
    this.img.className = 'still'; this.img.alt = ''; this.img.hidden = true;
  }
  to(t) {
    this.on = true;
    const p = this.playback(), v = p?.video;
    if (p) v.pause();
    if (p?.has(t)) {
      this.want = null; this.hide(); this.onGap(false);
      const go = () => { v.currentTime = (this.at - p.start) / 1000; };
      this.at = t;
      if (!v.seeking) go(); else if (!this.waiting) { this.waiting = true; v.addEventListener('seeked', () => { this.waiting = false; if (this.on && p.has(this.at)) go(); }, { once: true }); }
      return;
    }
    this.want = Math.floor(t / 1000) * 1000; this.#load();
  }
  async #load() {
    if (this.busy || this.want === null || this.want === this.shown) return;
    const t = (this.shown = this.want); this.busy = true;
    try {
      const r = await fetch(`/api/cameras/${this.cameraId}/frame.jpg?t=${t}`), b = r.ok && await r.blob();
      if (this.want !== null) {
        if (b) { const url = URL.createObjectURL(b); this.img.src = url; await this.img.decode().catch(() => {}); if (this.url) URL.revokeObjectURL(this.url); this.url = url; }
        if (this.want !== null) { this.img.hidden = !b; this.onGap(!b); }
      }
    } catch { /* the next move tries again */ }
    this.busy = false; this.#load();
  }
  // Let go: the last still stays until the video itself is ready.
  end() { this.on = false; this.want = null; }
  hide() { this.want = null; this.shown = null; this.img.hidden = true; }
  close() { this.hide(); this.on = false; if (this.url) URL.revokeObjectURL(this.url); }
}
