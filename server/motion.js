// Block-based motion detection on 416x416 letterboxed BGR frames.
export const FRAME = 416;
export const FRAME_BYTES = FRAME * FRAME * 3;
const BLOCK = 8;
export const COLS = FRAME / BLOCK;

export function insidePolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export class MotionDetector {
  constructor({ width, height, sensitivity = 50, zones = [] }) {
    const scale = Math.min(FRAME / width, FRAME / height);
    this.contentW = Math.round(width * scale);
    this.contentH = Math.round(height * scale);
    this.cols = Math.floor(this.contentW / BLOCK);
    this.rows = Math.floor(this.contentH / BLOCK);
    this.bg = null;
    this.setOptions({ sensitivity, zones });
  }
  setOptions({ sensitivity, zones }) {
    this.threshold = 28 - (Math.min(100, Math.max(1, sensitivity)) / 100) * 24; // luma steps
    const usable = zones.filter((z) => z.points?.length >= 3);
    this.zones = usable.filter((z) => !z.kind || z.kind === 'include');
    this.ignored = usable.filter((z) => z.kind === 'exclude' || z.kind === 'privacy');
    // Bitmask per cell of the zones it belongs to. Without zones the whole picture counts.
    this.mask = new Uint32Array(this.cols * this.rows);
    for (let r = 0; r < this.rows; r++) for (let c = 0; c < this.cols; c++) {
      const x = (c + 0.5) / this.cols, y = (r + 0.5) / this.rows;
      let m = this.zones.length ? 0 : 1;
      this.zones.forEach((z, i) => { if (insidePolygon(x, y, z.points)) m |= 1 << i; });
      if (this.ignored.some((z) => insidePolygon(x, y, z.points))) m = 0;
      this.mask[r * this.cols + c] = m;
    }
  }
  // The brightness of every cell.
  luma(frame) {
    const { cols, rows } = this;
    const luma = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let sum = 0;
      for (let y = 0; y < BLOCK; y += 2) {
        let p = ((r * BLOCK + y) * FRAME + c * BLOCK) * 3;
        for (let x = 0; x < BLOCK; x += 2, p += 6) sum += frame[p] * 0.114 + frame[p + 1] * 0.587 + frame[p + 2] * 0.299;
      }
      luma[r * cols + c] = sum / 16;
    }
    return luma;
  }
  process(frame) { return this.compare(this.luma(frame)); }
  compare(luma) {
    const { cols, rows } = this;
    const none = { active: false, score: 0, cells: null, zones: [], box: null };
    if (!this.bg) { this.bg = luma; return none; }
    const cells = new Uint8Array(cols * rows);
    let total = 0, counted = 0, zoneBits = 0;
    let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
    for (let i = 0; i < luma.length; i++) {
      const d = luma[i] - this.bg[i];
      if (Math.abs(d) > this.threshold) {
        total++;
        if (this.mask[i]) {
          cells[i] = 1; counted++; zoneBits |= this.mask[i];
          const c = i % cols, r = (i / cols) | 0;
          if (c < x0) x0 = c; if (c > x1) x1 = c;
          if (r < y0) y0 = r; if (r > y1) y1 = r;
        }
      }
      this.bg[i] += d * 0.06;
    }
    // Most of the picture changing at once is a light switch or day/night flip, not something moving.
    if (total > luma.length * 0.7) { this.bg = luma; return none; }
    if (counted < 3) return none;
    return {
      active: true, score: Math.min(1, counted / (luma.length * 0.15)), cells,
      zones: this.zones.filter((_, i) => zoneBits & (1 << i)).map((z) => z.name),
      box: [x0 / cols, y0 / rows, (x1 + 1) / cols, (y1 + 1) / rows],
    };
  }
  // Zones, box and size of a group of cells.
  describe(own) {
    let bits = 0, x0 = this.cols, y0 = this.rows, x1 = 0, y1 = 0;
    for (const i of own) {
      const c = i % this.cols, r = (i / this.cols) | 0; bits |= this.mask[i];
      if (c < x0) x0 = c; if (c > x1) x1 = c; if (r < y0) y0 = r; if (r > y1) y1 = r;
    }
    return { score: Math.min(1, own.length / (this.cols * this.rows * 0.15)), zones: this.zones.filter((_, i) => bits & (1 << i)).map((z) => z.name),
      box: [x0 / this.cols, y0 / this.rows, (x1 + 1) / this.cols, (y1 + 1) / this.rows] };
  }
  // Where an object stands: the middle of the bottom edge of its box.
  zonesAt([x0, , x1, y1]) { const x = (x0 + x1) / 2, y = Math.min(0.999, y1); return this.zones.filter((z) => insidePolygon(x, y, z.points)).map((z) => z.name); }
  isIgnored([x0, y0, x1, y1]) { const x = (x0 + x1) / 2, y = Math.min(0.999, y1); return this.ignored.some((z) => insidePolygon(x, y, z.points) || insidePolygon(x, (y0 + y1) / 2, z.points)); }
}
