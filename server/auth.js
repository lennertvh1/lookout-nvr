import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { get, run } from './db.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'lookout_session';
const TTL = 30 * 86400e3;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
async function verify(pw, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const DUMMY = await hashPassword(crypto.randomBytes(16).toString('hex'));

const fails = new Map();
export function throttled(ip) {
  const f = fails.get(ip);
  if (f && f.until < Date.now()) { fails.delete(ip); return false; }
  return !!f && f.n >= 10;
}
export async function login(username, password, ip) {
  const u = get('SELECT * FROM users WHERE username = ?', username);
  // Always do the hash work, so response time doesn't reveal which usernames exist.
  const ok = await verify(password, u?.hash || DUMMY);
  if (!u || !ok) {
    const f = fails.get(ip) || { n: 0 };
    f.n++; f.until = Date.now() + 5 * 60e3;
    fails.set(ip, f);
    return null;
  }
  fails.delete(ip);
  return u;
}
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires < ?', Date.now());
  run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', sha(token), userId, Date.now() + TTL);
  return token;
}
const readCookie = (req) => {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`));
  return m && m[1];
};
export function currentUser(req) {
  const t = readCookie(req);
  if (!t) return null;
  return get(`SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
              WHERE s.token = ? AND s.expires > ?`, sha(t), Date.now()) || null;
}
export function endSession(req) { const t = readCookie(req); if (t) run('DELETE FROM sessions WHERE token = ?', sha(t)); }
export function cookie(req, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${token || ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? TTL / 1000 : 0}${secure}`;
}
