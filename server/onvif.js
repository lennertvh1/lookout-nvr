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

// Asks an ONVIF camera for its stream addresses, largest picture first.
export async function streams(url, username, password) {
  const dev = 'http://www.onvif.org/ver10/device/wsdl', med = 'http://www.onvif.org/ver10/media/wsdl', sch = 'http://www.onvif.org/ver10/schema';
  const auth = { username, password };
  let offset = 0; // digests are rejected when clocks differ, so follow the camera's clock
  try {
    const utc = text(await soap(url, `<GetSystemDateAndTime xmlns="${dev}"/>`), 'UTCDateTime');
    const n = (k) => Number(text(utc, k));
    const t = Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'));
    if (t) offset = t - Date.now();
  } catch (e) { if (e.name === 'TimeoutError' || e.message === 'fetch failed') throw new Error('No ONVIF camera answered at this address'); }
  const caps = await soap(url, `<GetCapabilities xmlns="${dev}"><Category>Media</Category></GetCapabilities>`, auth, offset);
  const media = unesc(text(text(caps, 'Media') || '', 'XAddr')) || url;
  const xml = await soap(media, `<GetProfiles xmlns="${med}"/>`, auth, offset);
  const out = [];
  for (const m of xml.matchAll(/<(?:[\w-]+:)?Profiles\s[^>]*?token="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Profiles>/g)) {
    const enc = text(m[2], 'VideoEncoderConfiguration');
    if (!enc) continue;
    const r = await soap(media, `<GetStreamUri xmlns="${med}"><StreamSetup><Stream xmlns="${sch}">RTP-Unicast</Stream><Transport xmlns="${sch}"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>${m[1]}</ProfileToken></GetStreamUri>`, auth, offset);
    const uri = new URL(unesc(text(r, 'Uri')));
    if (username) { uri.username = encodeURIComponent(username); uri.password = encodeURIComponent(password); }
    out.push({ url: uri.href, width: Number(text(enc, 'Width')) || 0, height: Number(text(enc, 'Height')) || 0, encoding: text(enc, 'Encoding') || '' });
  }
  if (!out.length) throw new Error('This camera reports no video streams');
  return out.sort((a, b) => b.width * b.height - a.width * a.height);
}
