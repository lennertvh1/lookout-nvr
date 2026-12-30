// Splits an fMP4 byte stream from ffmpeg into an init segment and fragments,
// and works out the MSE codec string and which fragments start on a keyframe.

function* boxes(buf, start = 0, end = buf.length) {
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p), head = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(p + 8)); head = 16; }
    if (size < head || p + size > end) return;
    yield { type: buf.toString('latin1', p + 4, p + 8), body: p + head, end: p + size };
    p += size;
  }
}
const find = (buf, start, end, type) => { for (const b of boxes(buf, start, end)) if (b.type === type) return b; };
function descend(buf, box, ...types) {
  for (const t of types) { box = box && find(buf, box.body, box.end, t); }
  return box;
}
const hex2 = (n) => n.toString(16).padStart(2, '0');

function hevcCodec(buf, p) {
  const b1 = buf[p + 1];
  const space = ['', 'A', 'B', 'C'][b1 >> 6];
  let compat = buf.readUInt32BE(p + 2), rev = 0;
  for (let i = 0; i < 32; i++) { rev = (rev * 2) + (compat & 1); compat >>>= 1; }
  const cons = [...buf.subarray(p + 6, p + 12)];
  while (cons.length && cons.at(-1) === 0) cons.pop();
  return ['hvc1', `${space}${b1 & 31}`, rev.toString(16), `${b1 & 32 ? 'H' : 'L'}${buf[p + 12]}`,
    ...cons.map((c) => c.toString(16))].join('.');
}

export function parseInit(init) {
  const moov = find(init, 0, init.length, 'moov');
  const codecs = [];
  let videoTrack = 1, width = 0, height = 0;
  for (const trak of boxes(init, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const stsd = descend(init, trak, 'mdia', 'minf', 'stbl', 'stsd');
    if (!stsd) continue;
    for (const e of boxes(init, stsd.body + 8, stsd.end)) {
      if (['avc1', 'avc3', 'hvc1', 'hev1'].includes(e.type)) {
        const tkhd = descend(init, trak, 'tkhd');
        videoTrack = init.readUInt32BE(tkhd.body + (init[tkhd.body] === 1 ? 20 : 12));
        width = init.readUInt16BE(e.body + 24); height = init.readUInt16BE(e.body + 26);
        const cfg = find(init, e.body + 78, e.end, e.type.startsWith('avc') ? 'avcC' : 'hvcC');
        if (cfg?.type === 'avcC') codecs.push(`avc1.${hex2(init[cfg.body + 1])}${hex2(init[cfg.body + 2])}${hex2(init[cfg.body + 3])}`);
        else if (cfg) codecs.push(hevcCodec(init, cfg.body));
      } else if (e.type === 'mp4a') codecs.push('mp4a.40.2');
    }
  }
  return { mime: `video/mp4; codecs="${codecs.join(', ')}"`, videoTrack, width, height };
}

export function startsWithKeyframe(moof, videoTrack) {
  const top = find(moof, 0, moof.length, 'moof');
  for (const traf of boxes(moof, top.body, top.end)) {
    if (traf.type !== 'traf') continue;
    const tfhd = find(moof, traf.body, traf.end, 'tfhd');
    if (moof.readUInt32BE(tfhd.body + 4) !== videoTrack) continue;
    const tf = moof.readUIntBE(tfhd.body + 1, 3);
    let p = tfhd.body + 8;
    if (tf & 0x1) p += 8;
    if (tf & 0x2) p += 4;
    if (tf & 0x8) p += 4;
    if (tf & 0x10) p += 4;
    let flags = tf & 0x20 ? moof.readUInt32BE(p) : 0x10000;
    const trun = find(moof, traf.body, traf.end, 'trun');
    if (!trun) return false;
    const rf = moof.readUIntBE(trun.body + 1, 3);
    p = trun.body + 8;
    if (rf & 0x1) p += 4;
    if (rf & 0x4) flags = moof.readUInt32BE(p);
    else if (rf & 0x400) flags = moof.readUInt32BE(p + (rf & 0x100 ? 4 : 0) + (rf & 0x200 ? 4 : 0));
    return !(flags & 0x10000);
  }
  return false;
}

export class Fmp4Splitter {
  constructor({ onInit, onFragment }) {
    Object.assign(this, { onInit, onFragment, chunks: [], size: 0, need: 8, ftyp: null, moof: null, info: null });
  }
  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size >= this.need) {
      const buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      this.chunks = [buf];
      let len = buf.readUInt32BE(0);
      if (len === 1) { if (buf.length < 16) { this.need = 16; return; } len = Number(buf.readBigUInt64BE(8)); }
      if (len < 8) throw new Error('Corrupt fMP4 stream');
      if (buf.length < len) { this.need = len; return; }
      this.#box(buf.toString('latin1', 4, 8), buf.subarray(0, len));
      const rest = buf.subarray(len);
      this.chunks = rest.length ? [rest] : [];
      this.size = rest.length;
      this.need = 8;
    }
  }
  #box(type, data) {
    if (type === 'ftyp') this.ftyp = data;
    else if (type === 'moov') {
      const init = Buffer.concat([this.ftyp, data]);
      this.info = parseInit(init);
      this.onInit(init, this.info);
    } else if (type === 'moof') this.moof = data;
    else if (type === 'mdat' && this.moof) {
      this.onFragment(Buffer.concat([this.moof, data]), startsWithKeyframe(this.moof, this.info.videoTrack));
      this.moof = null;
    }
  }
}
