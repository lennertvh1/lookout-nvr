import dgram from 'node:dgram';
import os from 'node:os';
import crypto from 'node:crypto';

const text = (xml, tag) => xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`))?.[1].trim();
const unesc = (s) => s?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function parseProbeMatch(xml, address) {
  const xaddrs = text(xml, 'XAddrs')?.split(/\s+/) || [];
  const url = xaddrs.find((x) => x.includes(address)) || xaddrs[0];
  if (!url) return null;
  const scope = (k) => { const m = xml.match(new RegExp(`onvif://www\\.onvif\\.org/${k}/([^\\s<]+)`)); try { return m ? decodeURIComponent(m[1]) : ''; } catch { return m[1]; } };
  return { address, url: unesc(url), name: scope('name') || scope('hardware') || address, model: scope('hardware') };
}

export async function discover(ms = 3000) {
  const found = new Map(), socks = [];
  for (const i of Object.values(os.networkInterfaces()).flat().filter((x) => x.family === 'IPv4' && !x.internal)) {
    const s = dgram.createSocket('udp4');
    socks.push(s);
    s.on('error', () => {});
    s.on('message', (m, r) => { const d = parseProbeMatch(m.toString(), r.address); if (d) found.set(r.address, d); });
    s.bind(0, i.address, () => {
      const msg = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`);
      try { s.setMulticastInterface(i.address); } catch {}
      const fire = () => { try { s.send(msg, 3702, '239.255.255.250', () => {}); } catch {} };
      fire(); setTimeout(fire, 500);
    });
  }
  await new Promise((r) => setTimeout(r, ms));
  socks.forEach((s) => { try { s.close(); } catch {} });
  return [...found.values()];
}

async function soap(url, body, auth, offset = 0) {
  let header = '';
  if (auth?.username) {
    const nonce = crypto.randomBytes(16), created = new Date(Date.now() + offset).toISOString();
    const digest = crypto.createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created + auth.password)])).digest('base64');
    header = `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${esc(auth.username)}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>`;
  }
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/soap+xml; charset=utf-8' },
    body: `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${header}<s:Body>${body}</s:Body></s:Envelope>` });
  const xml = await res.text();
  if (!res.ok || /<(?:[\w-]+:)?Fault[\s>]/.test(xml)) {
    if (res.status === 401 || /NotAuthorized|FailedAuthentication/i.test(xml)) throw new Error('The camera refused this username or password');
    throw new Error(unesc(text(xml, 'Text')) || `The camera answered with an error (${res.status})`);
  }
  return xml;
}

const DEV = 'http://www.onvif.org/ver10/device/wsdl', MED = 'http://www.onvif.org/ver10/media/wsdl', PTZ = 'http://www.onvif.org/ver20/ptz/wsdl', SCH = 'http://www.onvif.org/ver10/schema';

// One ONVIF camera. The address may carry the sign-in: http://user:password@host/onvif/device_service
export class Onvif {
  constructor(address, username, password) {
    const u = new URL(address);
    this.auth = { username: username ?? decodeURIComponent(u.username), password: password ?? decodeURIComponent(u.password) };
    u.username = u.password = '';
    this.url = u.href; this.offset = 0; this.ptz = null; this.profiles = [];
  }
  call(url, body) { return soap(url, body, this.auth, this.offset); }
  async connect() {
    try { // digests are rejected when clocks differ, so follow the camera's clock
      const utc = text(await soap(this.url, `<GetSystemDateAndTime xmlns="${DEV}"/>`), 'UTCDateTime'), n = (k) => Number(text(utc, k));
      const t = Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'));
      if (t) this.offset = t - Date.now();
    } catch (e) { if (e.name === 'TimeoutError' || e.message === 'fetch failed') throw new Error('No ONVIF camera answered at this address'); }
    const caps = await this.call(this.url, `<GetCapabilities xmlns="${DEV}"><Category>All</Category></GetCapabilities>`);
    this.media = unesc(text(text(caps, 'Media') || '', 'XAddr')) || this.url;
    const ptz = unesc(text(text(caps, 'PTZ') || '', 'XAddr'));
    const xml = await this.call(this.media, `<GetProfiles xmlns="${MED}"/>`);
    this.profiles = [...xml.matchAll(/<(?:[\w-]+:)?Profiles\s[^>]*?token="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Profiles>/g)].map(([, token, body]) => ({ token, enc: text(body, 'VideoEncoderConfiguration'), ptz: /<(?:[\w-]+:)?PTZConfiguration[\s>]/.test(body) }));
    const p = this.profiles.find((x) => x.ptz);
    if (ptz && p) this.ptz = { url: ptz, token: p.token };
    return this;
  }
  #ptz(name, inner = '') { return this.call(this.ptz.url, `<${name} xmlns="${PTZ}"><ProfileToken>${this.ptz.token}</ProfileToken>${inner}</${name}>`); }
  // The camera stops by itself after two seconds, so a lost connection can never leave it turning.
  move(x, y, zoom) { return this.#ptz('ContinuousMove', `<Velocity>${x || y ? `<PanTilt x="${x}" y="${y}" xmlns="${SCH}"/>` : ''}${zoom ? `<Zoom x="${zoom}" xmlns="${SCH}"/>` : ''}</Velocity><Timeout>PT2S</Timeout>`); }
  stop() { return this.#ptz('Stop', '<PanTilt>true</PanTilt><Zoom>true</Zoom>'); }
  async presets() {
    const xml = await this.#ptz('GetPresets');
    return [...xml.matchAll(/<(?:[\w-]+:)?Preset\s[^>]*?token="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Preset>/g)].map(([, token, b]) => ({ token: unesc(token), name: unesc(text(b, 'Name')) || `Position ${token}` }));
  }
  goto(token) { return this.#ptz('GotoPreset', `<PresetToken>${esc(token)}</PresetToken>`); }
  savePreset(name) { return this.#ptz('SetPreset', `<PresetName>${esc(name)}</PresetName>`); }
  removePreset(token) { return this.#ptz('RemovePreset', `<PresetToken>${esc(token)}</PresetToken>`); }
}

// Asks a camera for its stream addresses, largest picture first.
export async function streams(url, username, password) {
  const o = await new Onvif(url, username, password).connect(), out = [];
  for (const { token, enc } of o.profiles) {
    if (!enc) continue;
    const r = await o.call(o.media, `<GetStreamUri xmlns="${MED}"><StreamSetup><Stream xmlns="${SCH}">RTP-Unicast</Stream><Transport xmlns="${SCH}"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>${token}</ProfileToken></GetStreamUri>`);
    const uri = new URL(unesc(text(r, 'Uri')));
    if (username) { uri.username = encodeURIComponent(username); uri.password = encodeURIComponent(password); }
    out.push({ url: uri.href, width: Number(text(enc, 'Width')) || 0, height: Number(text(enc, 'Height')) || 0, encoding: text(enc, 'Encoding') || '' });
  }
  if (!out.length) throw new Error('This camera reports no video streams');
  const address = new URL(url);
  if (username) { address.username = encodeURIComponent(username); address.password = encodeURIComponent(password); }
  return { streams: out.sort((a, b) => b.width * b.height - a.width * a.height), onvif: address.href, ptz: !!o.ptz };
}
