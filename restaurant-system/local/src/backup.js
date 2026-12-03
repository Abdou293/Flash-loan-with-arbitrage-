'use strict';
const fs = require('node:fs');
const path = require('node:path');

const KEEP = 30; // نحتفظ بآخر 30 نسخة

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backupNow(db, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `restaurant-${stamp()}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); // نسخة متناسقة حتى أثناء العمل
  prune(dir);
  return path.basename(file);
}
function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^restaurant-.*\.db$/.test(f)).sort().reverse()
    .map((f) => ({ file: f, size: fs.statSync(path.join(dir, f)).size }));
}
function prune(dir) {
  listBackups(dir).slice(KEEP).forEach((b) => fs.rmSync(path.join(dir, b.file), { force: true }));
}
// نسخة عند التشغيل ثم كل 6 ساعات
function startAutoBackup(db, dir, log = console.log) {
  const run = () => { try { log('backup:', backupNow(db, dir)); } catch (e) { log('backup failed:', e.message); } };
  run();
  const t = setInterval(run, 6 * 3600 * 1000);
  t.unref();
  return t;
}
module.exports = { backupNow, listBackups, startAutoBackup };
