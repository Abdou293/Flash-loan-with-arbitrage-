'use strict';
const crypto = require('node:crypto');

const SESSION_HOURS = 14;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .run(sha(token), userId, Date.now() + SESSION_HOURS * 3600 * 1000);
  return token;
}
function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token));
}
function userFromToken(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.id,u.username,u.name,u.role,s.expires_at FROM sessions s
    JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND u.active=1`).get(sha(token));
  if (!row) return null;
  if (row.expires_at < Date.now()) { destroySession(db, token); return null; }
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

// حماية من تخمين كلمات السر: 5 محاولات خاطئة = انتظار 5 دقائق
const fails = new Map();
function loginAllowed(key) {
  const f = fails.get(key);
  return !(f && f.count >= 5 && Date.now() < f.until);
}
function loginFailed(key) {
  const f = fails.get(key) || { count: 0, until: 0 };
  f.count += 1; f.until = Date.now() + 5 * 60 * 1000;
  fails.set(key, f);
}
function loginOk(key) { fails.delete(key); }

module.exports = {
  hashPassword, verifyPassword, createSession, destroySession, userFromToken,
  parseCookies, loginAllowed, loginFailed, loginOk, SESSION_HOURS,
};
