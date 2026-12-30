// Draws the three demo scenes and encodes them as looping camera streams (needs Playwright and ffmpeg).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const FPS = 15, SECS = 40;

function page_() {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const poly = (f, ...p) => { g.fillStyle = f; g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); };
  const rect = (f, x, y, w, h, r = 0) => { g.fillStyle = f; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  const ell = (f, x, y, a, b) => { g.fillStyle = f; g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); g.fill(); };
  const grad = (y0, y1, ...s) => { const q = g.createLinearGradient(0, y0, 0, y1); s.forEach((v, i) => q.addColorStop(i / (s.length - 1), v)); return q; };
  const noise = (x, y, w, h, n, cols, sw, sh) => { seed = 7; for (let i = 0; i < n; i++) { const yy = rnd(); g.fillStyle = cols[(rnd() * cols.length) | 0]; g.fillRect(x + rnd() * w, y + yy * h, sw * (0.4 + yy), sh * (0.4 + yy)); } };
  const limb = (col, w, ...p) => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
  function person(x, y, s, ph, dir, coat, trousers, box) {
    g.save(); g.translate(x, y); ell('rgba(0,0,0,.28)', 6 * s, 0, 30 * s, 7 * s); g.scale(s * dir, s);
    const a = Math.sin(ph) * 20, b = -a, bob = Math.abs(Math.cos(ph)) * 2; g.translate(0, -bob);
    limb('#23262d', 13, [0, -78], [b * 0.5 + 3, -42], [b, -5]); limb('#15171b', 11, [b - 2, -3], [b + 9, -3]);
    limb(trousers, 14, [0, -78], [a * 0.5 + 3, -42], [a, -5]); limb('#1b1d22', 11, [a - 2, -3], [a + 9, -3]);
    if (!box) limb('#2a3140', 11, [-2, -128], [-a * 0.5 - 4, -104], [-a * 0.8 + 3, -82]);
    rect(coat, -15, -138, 30, 66, 11); rect('rgba(0,0,0,.16)', -15, -138, 11, 66, 9);
    rect('#c99a78', -5, -148, 10, 14, 4); ell('#d3a683', 2, -157, 11, 13.5);
    g.fillStyle = '#33251d'; g.beginPath(); g.ellipse(0, -162, 12.5, 11, 0, Math.PI * 0.85, Math.PI * 2.02); g.fill();
    if (box) { rect('#b98a55', 8, -122, 38, 30, 2); rect('#d9c39c', 24, -122, 6, 30); limb(coat, 11, [0, -128], [4, -104], [18, -98]); }
    else limb(coat, 11, [0, -128], [a * 0.5 - 2, -104], [a * 0.8 + 5, -82]);
    g.restore();
  }
  function car(x, y, s, roll, lights) {
    g.save(); g.translate(x, y); g.scale(s, s); ell('rgba(0,0,0,.35)', 0, 2, 190, 14);
    if (lights) { const q = g.createLinearGradient(-180, 0, -480, 0); q.addColorStop(0, 'rgba(255,240,200,.45)'); q.addColorStop(1, 'rgba(255,240,200,0)'); poly(q, [-176, -58], [-480, -20], [-480, 14], [-176, -40]); }
    const p = (f, d) => { g.fillStyle = f; g.fill(new Path2D(d)); };
    p('#8f2f2c', 'M-184 -30 Q-188 -62 -150 -70 L-92 -78 Q-50 -122 -10 -124 L62 -124 Q104 -120 132 -80 Q176 -76 182 -56 L184 -26 Q184 -16 172 -16 L-172 -16 Q-184 -18 -184 -30Z');
    p('#a83c37', 'M-184 -50 Q-180 -64 -150 -70 L-92 -78 L132 -80 Q172 -76 181 -58 L181 -52Z');
    p('#26313c', 'M-78 -80 Q-46 -113 -12 -115 L14 -115 L14 -80Z M24 -115 L60 -115 Q92 -112 116 -80 L24 -80Z');
    p('rgba(200,220,235,.25)', 'M-60 -80 Q-36 -108 -16 -113 L-4 -113 L-34 -80Z');
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(18, -78, 2, 56); g.fillRect(-84, -76, 2, 50); rect('#3a1514', -184, -30, 368, 10, 4);
    rect('#fff2cf', -184, -58, 20, 12, 5); rect('#e0483c', 170, -60, 13, 12, 4); rect('#d8d8d8', -8, -66, 16, 4, 2);
    for (const w of [-112, 112]) { ell('#111214', w, -24, 32, 32); ell('#9da3a9', w, -24, 19, 19); g.save(); g.translate(w, -24); g.rotate(roll); for (let i = 0; i < 5; i++) { g.rotate(Math.PI * 0.4); rect('#4b5056', -3, 0, 6, 18); } g.restore(); }
    g.restore();
  }
  function tree(x, y, s, sway, cols) { rect(cols[0], x - 9 * s, y - 120 * s, 18 * s, 120 * s, 4); seed = 11; for (let i = 0; i < 46; i++) { const a = rnd() * 6.3, d = Math.sqrt(rnd()) * 78 * s; ell(cols[1 + ((rnd() * 3) | 0)], x + Math.cos(a) * d + sway * (0.5 + rnd()), y - 175 * s + Math.sin(a) * d, 26 * s, 22 * s); } }
  const wall = (x, y, w, h, base, line, bh = 13) => { rect(base, x, y, w, h); g.fillStyle = line; for (let r = 0; r < h / bh; r++) { g.fillRect(x, y + r * bh, w, 1.5); for (let i = (r % 2) * 17; i < w; i += 34) g.fillRect(x + i, y + r * bh, 1.5, Math.min(bh, h - r * bh)); } };
  const win = (x, y, w, h, lit) => { rect('#e8e6df', x - 6, y - 6, w + 12, h + 12, 2); rect(lit ? grad(y, y + h, '#f6cf83', '#d99a48') : grad(y, y + h, '#5d7386', '#33424f'), x, y, w, h); g.fillStyle = '#e8e6df'; g.fillRect(x + w / 2 - 2, y, 4, h); g.fillRect(x, y + h * 0.4, w, 4); };
  const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));

  const scenes = {
    driveway(t) {
      rect(grad(0, 330, '#8fa6ba', '#c9cfd0', '#e6d9c4'), 0, 0, 1280, 340);
      poly('#6f8378', [0, 300], [160, 262], [380, 290], [620, 250], [860, 282], [1100, 246], [1280, 276], [1280, 360], [0, 360]);
      rect(grad(320, 720, '#76905a', '#546c3d'), 0, 320, 1280, 400); noise(0, 325, 1280, 240, 2600, ['#88a266', '#5d7644', '#6b8650'], 3, 7);
      poly('#b9b3a7', [250, 392], [560, 392], [820, 560], [290, 560]); noise(300, 400, 380, 150, 500, ['#a9a397', '#c6c0b4'], 4, 2);
      wall(60, 150, 560, 245, '#a87862', 'rgba(80,45,32,.28)'); poly('#4c4a50', [20, 156], [120, 40], [560, 40], [662, 156]); poly('#5b5960', [20, 156], [120, 40], [560, 40], [590, 74], [96, 74]);
      win(105, 215, 105, 100, true); rect('#ece8df', 262, 208, 306, 187, 3); for (let i = 0; i < 5; i++) { rect('#d8d3c8', 270, 216 + i * 36, 290, 31, 2); }
      tree(1010, 440, 1.35, Math.sin(t * 0.9) * 1.6, ['#5b4635', '#5f7d44', '#4e6b38', '#759356']);
      rect(grad(555, 720, '#5d5f62', '#46484b'), 0, 556, 1280, 164); rect('#c9c5bb', 0, 548, 1280, 11); noise(0, 565, 1280, 150, 1200, ['#686a6d', '#505255'], 5, 2);
      g.fillStyle = '#d9d4c2'; for (let i = 0; i < 9; i++) poly('#d9d4c2', [i * 160 + 10, 650], [i * 160 + 90, 650], [i * 160 + 84, 658], [i * 160 + 2, 658]);
      if (t > 4 && t < 12) car(1520 - seg(t, 4, 12) * 1800, 640, 1.05, -t * 9, true);
      if (t > 19 && t < 31) { const k = seg(t, 19, 31); person(1330 - k * 1000, 585 - k * 120, 1.25 - k * 0.28, t * 8, -1, '#33557f', '#3a3d46'); }
    },
    'front-door'(t) {
      wall(0, 0, 1280, 470, '#c7c1b4', 'rgba(110,100,84,.25)', 20);
      rect('#f1eee6', 420, 40, 320, 432, 4); rect(grad(56, 470, '#2f5b57', '#234542'), 446, 62, 200, 408, 3); for (const y of [86, 280]) for (const x of [464, 556]) { rect('#1d3b38', x, y, 74, 166, 3); rect('#376a65', x + 4, y + 4, 66, 158, 3); }
      ell('#d6b25e', 632, 278, 8, 8); rect(grad(62, 470, '#aebfc8', '#73858f'), 662, 62, 62, 408); win(890, 90, 250, 220, true);
      rect('#dfd9cb', 0, 462, 1280, 14); poly(grad(470, 720, '#a49c8e', '#8a8274'), [0, 474], [1280, 474], [1280, 720], [0, 720]);
      g.strokeStyle = 'rgba(70,62,50,.35)'; g.lineWidth = 2; for (let i = -8; i < 24; i++) { g.beginPath(); g.moveTo(640 + (i - 8) * 95, 474); g.lineTo(640 + (i - 8) * 190, 720); g.stroke(); } for (const y of [512, 566, 640]) { g.beginPath(); g.moveTo(0, y); g.lineTo(1280, y); g.stroke(); }
      poly('#5a4a3b', [440, 486], [660, 486], [680, 532], [420, 532]);
      for (const x of [340, 800]) { ell('rgba(0,0,0,.25)', x + 8, 530, 58, 12); poly('#9c5a3e', [x - 40, 440], [x + 40, 440], [x + 30, 530], [x - 30, 530]); seed = 5; for (let i = 0; i < 40; i++) ell(['#4c7040', '#3e5e35', '#628a50'][i % 3], x - 48 + rnd() * 96 + Math.sin(t + i) * 0.8, 350 + rnd() * 95, 17, 14); }
      const placed = t > 15 && t < 36;
      if (placed) { ell('rgba(0,0,0,.25)', 610, 548, 50, 8); rect('#b98a55', 566, 492, 84, 56, 2); rect('#d9c39c', 600, 492, 14, 56); }
      if (t > 7 && t < 15) { const k = seg(t, 7, 13); person(1360 - k * 740, 630 - k * 40, 1.95, k < 1 ? t * 7 : 0, -1, '#8a5a2c', '#3b3f49', true); }
      if (t >= 15 && t < 22) { const k = seg(t, 15.4, 22); person(620 + k * 780, 590 + k * 40, 1.95, k > 0 ? t * 7 : 0, 1, '#8a5a2c', '#3b3f49'); }
    },
    garden(t) {
      rect(grad(0, 340, '#1b1d1c', '#2d302f'), 0, 0, 1280, 340);
      g.fillStyle = '#4c504e'; for (let i = 0; i < 33; i++) rect(i % 2 ? '#474b49' : '#525654', i * 40, 150, 37, 190, 2); rect('#5c605e', 0, 185, 1280, 11); rect('#5c605e', 0, 290, 1280, 11);
      const q = g.createRadialGradient(640, 640, 60, 640, 560, 760); q.addColorStop(0, '#a2a7a4'); q.addColorStop(0.6, '#646966'); q.addColorStop(1, '#2c2f2e'); g.fillStyle = q; g.fillRect(0, 335, 1280, 385);
      noise(0, 340, 1280, 380, 4200, ['rgba(255,255,255,.09)', 'rgba(0,0,0,.13)', 'rgba(255,255,255,.05)'], 3, 9);
      tree(190, 440, 1.5, Math.sin(t * 0.8) * 1.6, ['#3c403e', '#585d5a', '#484d4a', '#676c69']); tree(1140, 420, 1.2, Math.sin(t * 0.7 + 1) * 1.6, ['#3c403e', '#555a57', '#464b48', '#626764']);
      rect('#6d726f', 560, 250, 170, 128, 3); poly('#7f8582', [540, 254], [645, 188], [750, 254]); rect('#4a4e4c', 612, 288, 62, 90, 2);
      if (t > 9 && t < 24) {
        const k = seg(t, 9, 24), x = -90 + k * 1470, y = 560 + Math.sin(k * 5) * 30, ph = t * 9; g.save(); g.translate(x, y); g.scale(1.5, 1.5); ell('rgba(0,0,0,.3)', 0, 3, 48, 6);
        for (const [lx, o] of [[-26, 0], [-20, 3.1], [22, 3.1], [28, 0]]) limb(o ? '#8d9390' : '#b9bfbc', 7, [lx, -28], [lx + Math.sin(ph + o) * 5, -14], [lx + Math.sin(ph + o) * 11, 0]);
        ell('#c5cbc8', 0, -34, 38, 14); limb('#b9bfbc', 7, [-34, -38], [-54, -52], [-60 + Math.sin(t * 3) * 4, -74]); ell('#ccd2cf', 42, -48, 15, 13); poly('#ccd2cf', [31, -56], [34, -72], [43, -60]); poly('#ccd2cf', [43, -60], [53, -71], [54, -54]); ell('#fff', 47, -50, 2.6, 2.6);
        g.restore();
      }
      const v = g.createRadialGradient(640, 380, 300, 640, 380, 800); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.6)'); g.fillStyle = v; g.fillRect(0, 0, 1280, 720);
    },
  };
  window.frame = (name, t) => { g.lineWidth = 1; scenes[name](t); return c.toDataURL('image/jpeg', 0.92).slice(23); };
}

(async () => {
  const b = await chromium.launch();
  await Promise.all((process.argv.length > 2 ? process.argv.slice(2) : ['driveway', 'front-door', 'garden']).map(async (name) => {
    const p = await b.newPage(); await p.evaluate(page_);
    const audio = name === 'driveway' ? ['-f', 'lavfi', '-i', `anoisesrc=a=0.02:c=brown:r=48000:d=${SECS}`, '-c:a', 'aac', '-b:a', '48k'] : [];
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', ...audio, '-c:v', 'libx264', '-preset', 'slow', '-crf', '25',
      '-pix_fmt', 'yuv420p', '-g', String(FPS * 2), '-sc_threshold', '0', '-bf', '0', path.join(__dirname, '../demo', `${name}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] });
    for (let i = 0; i < FPS * SECS; i++) if (!ff.stdin.write(Buffer.from(await p.evaluate(([n, t]) => frame(n, t), [name, i / FPS]), 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
    ff.stdin.end(); await new Promise((r) => ff.on('close', r)); console.log(name);
  }));
  await b.close();
})();
