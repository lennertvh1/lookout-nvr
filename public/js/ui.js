export function h(sel, props, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (props && (props.nodeType || typeof props !== 'object' || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else if (k === 'data') Object.assign(e.dataset, v);
    else if (k in e && !['list', 'form', 'type'].includes(k) && !k.startsWith('aria')) e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter((k) => k != null && k !== false));
  return e;
}
const P = {
  live: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>',
  detections: '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="9.5" r="2.5"/><path d="M7.5 17c.6-2.4 2.3-3.6 4.500-3.600s3.900 1.200 4.500 3.600"/>',
  camera: '<path d="M4 6h11a3 3 0 0 1 3 3v2.500l3-2v7l-3-2V15a3 3 0 0 1-3 3H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/><circle cx="9" cy="12" r="2.500"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  person: '<circle cx="12" cy="6.500" r="3.500"/><path d="M5 21c.4-5 3-7.500 7-7.500s6.600 2.500 7 7.500"/>',
  vehicle: '<path d="M4 16v-4l2.200-5h11.600L20 12v4M4 12h16M3 16h18"/><circle cx="7.500" cy="17.500" r="2"/><circle cx="16.500" cy="17.500" r="2"/>',
  animal: '<circle cx="6" cy="10.500" r="1.800"/><circle cx="10" cy="6" r="1.800"/><circle cx="14.500" cy="6" r="1.800"/><circle cx="18" cy="10.500" r="1.800"/><path d="M12 11c-3 0-5.500 3.800-5.500 6.200 0 2.600 3 2.300 5.500 2.300s5.500.3 5.500-2.300C17.500 14.800 15 11 12 11z"/>',
  motion: '<path d="M3 8h9M3 12h13M3 16h7"/><path d="M15 6l5 6-5 6"/>',
  play: '<path d="M7 4.500v15l12-7.500z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
  back10: '<path d="M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500"/><path d="M9.500 10v5M13 10h2v5h-2z"/>', fwd10: '<path d="M20 12a8 8 0 1 1-2.500-5.800L20 8.500M20 4v4.500h-4.500"/><path d="M9 10v5M12.500 10h2v5h-2z"/>',
  prev: '<path d="M6 5v14M19 5.500v13L9.500 12z"/>', next: '<path d="M18 5v14M5 5.500v13l9.500-6.500z"/>',
  sound: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>', mute: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM16 9.500l5 5M21 9.500l-5 5"/>',
  photo: '<path d="M4 7.500h3.500L9 5h6l1.500 2.500H20a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.500a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.500"/>',
  download: '<path d="M12 4v11M7.500 11l4.500 4.500 4.500-4.500M4 20h16"/>', full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M5 14.500l7-7 7 7"/>', down: '<path d="M5 9.500l7 7 7-7"/>', left: '<path d="M14.500 5l-7 7 7 7"/>', right: '<path d="M9.500 5l7 7-7 7"/>', minus: '<path d="M5 12h14"/>', alarm: '<path d="M6 17v-6a6 6 0 0 1 12 0v6l1.500 2h-15zM10 21.500h4"/>', review: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
  check: '<circle cx="12" cy="12" r="8.500"/><path d="M8.200 12.300l2.600 2.600 5-5.400"/>', warn: '<path d="M12 4l9 15.500H3zM12 10v4.500M12 17v.1"/>',
  back: '<path d="M14.500 5l-7 7 7 7"/>', plus: '<path d="M12 5v14M5 12h14"/>', logout: '<path d="M10 4H5v16h5M9 12h11M16 8l4 4-4 4"/>', theme: '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500a8.500 8.500 0 0 1 0 17z" fill="currentColor"/>', list: '<path d="M14 4h6v16h-6zM4 4h7v16H4z"/>',
};
export function icon(name) { const t = document.createElement('template'); t.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${P[name]}</svg>`; return t.content.firstChild; }
export const iconBtn = (name, label, onclick, props) => h('button.icon', { type: 'button', title: label, 'aria-label': label, onclick, ...props }, icon(name));
export const setIcon = (b, name, label) => { b.replaceChildren(icon(name)); b.title = label; b.setAttribute('aria-label', label); };

const leave = (el, done) => { if (still()) return done(); el.classList.add('bye'); setTimeout(done, 190); };
export function toast(msg, bad, onclick, picture) {
  const kids = [picture || icon(bad ? 'warn' : 'check'), h('span', msg)];
  const t = onclick ? h('button.toast', { onclick: () => { t.remove(); onclick(); } }, kids) : h(`div.toast${bad ? '.bad' : ''}`, kids);
  const box = document.getElementById('toasts'); box.append(t); if (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => leave(t, () => t.remove()), bad || onclick ? 7000 : 3500);
}
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Text over a picture; a text that ends in … also shows a spinner.
export const say = (el, text) => { const t = text || ''; if (el.textContent !== t) el.textContent = t; el.hidden = !t; el.classList.toggle('load', t.endsWith('…')); };
// Updates a list in place, so that only what is new moves in.
export function keyed(box, items, key, sig, build) {
  const old = new Map([...box.children].map((e) => [e.dataset.key, e])), first = !old.size; let at = box.firstChild;
  items.forEach((x, i) => {
    const k = String(key(x)), s = sig(x); let e = old.get(k); old.delete(k);
    if (!e || e.sig !== s) { const n = build(x); n.dataset.key = k; n.sig = s; if (e) { if (at === e) at = n; e.replaceWith(n); } else { n.classList.add('enter'); n.style.setProperty('--i', first ? Math.min(i, 16) : 0); n.addEventListener('animationend', (v) => v.target === n && n.classList.remove('enter')); } e = n; }
    if (e === at) at = at.nextSibling; else box.insertBefore(e, at);
  });
  old.forEach((e) => e.remove());
}
// Picks the grid that shows n pictures largest in the space there is. One picture may be larger, if that leaves no hole.
export function fitWall(wall, n, cols = 0) {
  const G = 10, W = wall.parentElement?.clientWidth || 1000, H = wall.parentElement?.clientHeight || 700, all = [];
  n = Math.max(1, n);
  const add = (c, r, k) => { const w = Math.min((W - (c - 1) * G) / c, (H - (r - 1) * G) / r * 16 / 9); all.push({ c, r, k, w, area: w * w * (n - 1 + k * k) }); };
  for (let c = 1; c <= n; c++) add(c, Math.ceil(n / c), 1);
  for (let k = 2; k < 4; k++) for (let c = k; c <= k + 2; c++) { const r = (k * k + n - 1) / c; if (n > 2 && r >= k && Number.isInteger(r)) add(c, r, k); }
  const best = cols ? { c: cols, r: 1, k: 1, w: 0 } : all.reduce((a, b) => (b.area > a.area * 1.02 ? b : a));
  for (const [p, v] of [['--cols', best.c], ['--hero', best.k], ['--w', `${Math.floor(best.w * best.c + (best.c - 1) * G)}px`]]) wall.style.setProperty(p, v);
  wall.toggleAttribute('data-fit', !cols); wall.toggleAttribute('data-hero', best.k > 1); wall.toggleAttribute('data-beside', best.c > best.k);
  return best.k > 1;
}
export const cycleTheme = () => { const dark = getComputedStyle(document.documentElement).colorScheme === 'dark', t = dark ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); dispatchEvent(new Event('theme')); };
export const attempt = async (fn, btn) => { if (btn) btn.disabled = true; try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) btn.disabled = false; } };

export function dialog(title, build, wide) {
  const d = h(`dialog${wide ? '.wide' : ''}`, { 'aria-label': title });
  let going; const close = () => { if (going) return; going = true; leave(d, () => d.close()); };
  const body = h('div', h('div.dh', h('h1.grow', title), iconBtn('close', 'Close', close)));
  d.append(body); document.body.append(d);
  const cleanup = build(body, close);
  d.addEventListener('close', () => { d.remove(); cleanup?.(); });
  d.addEventListener('click', (e) => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(); } });
  d.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  d.showModal();
  return d;
}
export const confirmBox = (title, text, action) => new Promise((ok) => {
  let yes = false;
  dialog(title, (b, close) => { b.append(h('p', text), h('div.acts', h('button.danger', { onclick: () => { yes = true; close(); } }, action), h('button', { onclick: close }, 'Cancel'))); return () => ok(yes); });
});

const L = 'en-GB';
export const fmt = {
  time: (t) => new Date(t).toLocaleTimeString(L), hm: (t) => new Date(t).toLocaleTimeString(L, { hour: '2-digit', minute: '2-digit' }),
  date: (t) => new Date(t).toLocaleDateString(L, { weekday: 'short', day: 'numeric', month: 'short' }),
  full: (t) => new Date(t).toLocaleString(L, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  day(t) { const d = new Date(t).toDateString(); return d === new Date().toDateString() ? 'Today' : d === new Date(Date.now() - 864e5).toDateString() ? 'Yesterday' : new Date(t).toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'long' }); },
  bytes(b) { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1000 && i < 4) { b /= 1000; i++; } return `${b < 10 && i ? b.toFixed(1) : Math.round(b)} ${u[i]}`; },
  dur(ms) { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; },
  input: (t) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 19); },
};
export const TYPES = { person: 'Person', vehicle: 'Vehicle', animal: 'Animal', motion: 'Motion' };
export const evSig = (e) => `${e.type}|${e.score}|${e.end}|${e.thumb}|${e.labels}`;
export const typeTag = (t) => h('span.type', { data: { type: t } }, icon(t), TYPES[t]);
export function pic(ev) {
  const p = h('span.pic', { data: { type: ev.type } });
  if (ev.thumb) p.append(h('img', { src: `/api/events/${ev.id}/thumb.jpg?v=${ev.score.toFixed(3)}`, alt: '', loading: 'lazy' }));
  if (ev.thumb && ev.box) { const [a, b, c, d] = ev.box; p.append(h('span.box', { style: `left:${a * 100}%;top:${b * 100}%;width:${(c - a) * 100}%;height:${(d - b) * 100}%` })); }
  return p;
}
