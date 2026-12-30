export const bus = new EventTarget();
export const state = { user: null, cameras: [] };
export const isAdmin = () => state.user?.role === 'admin';
export const camera = (id) => state.cameras.find((c) => c.id === Number(id));

export async function api(method, path, body) {
  let r;
  try { r = await fetch(`/api${path}`, { method, headers: { 'x-lookout': '1', ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); } catch { throw new Error('Cannot reach the Lookout server'); }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login' && path !== '/session') bus.dispatchEvent(new Event('signedout'));
  if (!r.ok) throw new Error(d.error || `The server answered with status ${r.status}`);
  return d;
}
const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export async function loadCameras() { state.cameras = await api('GET', '/cameras'); emit('cameras'); }

export const wsUrl = (p) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${p}`;
let sock, timer;
export function connect() {
  disconnect();
  const s = (sock = new WebSocket(wsUrl('/ws/events')));
  let opened = false;
  s.onopen = () => { opened = true; emit('link', true); loadCameras().catch(() => {}); };
  s.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === 'cameras') loadCameras().catch(() => {});
    else if (d.type === 'camera') { const c = camera(d.id); if (c) { Object.assign(c, { status: d.status, error: d.error, info: d.info }); emit('status', c); } }
    else emit(d.type, d);
  };
  s.onclose = () => { if (sock !== s) return; if (opened) emit('link', false); timer = setTimeout(connect, 3000); };
}
export function disconnect() { clearTimeout(timer); const s = sock; sock = null; s?.close(); }
// Subscribes and returns the matching unsubscribe.
export function on(type, fn) { const f = (e) => fn(e.detail); bus.addEventListener(type, f); return () => bus.removeEventListener(type, f); }
