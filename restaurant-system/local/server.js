'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createApp } = require('./src/app');
const { startAutoBackup } = require('./src/backup');

const ROOT = path.join(__dirname, '..');
const dataDir = process.env.RESTO_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const PORT = Number(process.env.PORT || 3000);

const { app, db } = createApp({
  dbFile: path.join(dataDir, 'restaurant.db'),
  backupDir: path.join(dataDir, 'backups'),
  publicDir: path.join(__dirname, '..', 'public'),
});
startAutoBackup(db, path.join(dataDir, 'backups'));

app.listen(PORT, '0.0.0.0', () => {
  console.log('\n=== نظام المطعم يعمل / Le système est démarré ===');
  console.log(`  هذا الجهاز / Ce PC :  http://localhost:${PORT}`);
  Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .forEach((i) => console.log(`  الأجهزة الأخرى / Autres appareils :  http://${i.address}:${PORT}`));
  console.log('  لا تغلق هذه النافذة / Ne fermez pas cette fenêtre\n');
});
