'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../local/src/app');

let server, base, tmp;
const jars = {};

async function api(method, url, body, who) {
  const headers = { 'content-type': 'application/json' };
  if (who && jars[who]) headers.cookie = jars[who];
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (who && sc && url === '/api/login') jars[who] = sc.split(';')[0];
  let data = null;
  try { data = await r.json(); } catch (_) { /* no body */ }
  return { status: r.status, data };
}
const uuid = () => crypto.randomUUID();

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resto-'));
  const { app } = createApp({ dbFile: path.join(tmp, 't.db'), backupDir: path.join(tmp, 'b'), publicDir: path.join(__dirname, '../public') });
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('first-run setup works once, then is locked', async () => {
  assert.strictEqual((await api('GET', '/api/state')).data.setupNeeded, true);
  assert.strictEqual((await api('POST', '/api/setup', { restaurant: 'Chez Test', username: 'owner', name: 'Boss', password: '123' })).status, 400);
  assert.strictEqual((await api('POST', '/api/setup', { restaurant: 'Chez Test', username: 'owner', name: 'Boss', password: 'secret123' })).status, 200);
  assert.strictEqual((await api('POST', '/api/setup', { restaurant: 'X', username: 'x', name: 'x', password: 'secret123' })).status, 409);
});

test('login: wrong password refused, locks after 5 failures', async () => {
  assert.strictEqual((await api('POST', '/api/login', { username: 'owner', password: 'nope' })).status, 401);
  assert.strictEqual((await api('POST', '/api/login', { username: 'owner', password: 'secret123' }, 'owner')).status, 200);
  assert.strictEqual((await api('GET', '/api/me', null, 'owner')).data.user.role, 'owner');
  assert.strictEqual((await api('GET', '/api/me')).status, 401);
  for (let i = 0; i < 5; i++) await api('POST', '/api/login', { username: 'ghost', password: 'x' });
  assert.strictEqual((await api('POST', '/api/login', { username: 'ghost', password: 'x' })).status, 429);
});

let itemId, item2Id;
test('owner builds menu; staff roles created', async () => {
  const c = await api('POST', '/api/categories', { name_ar: 'برغر', name_fr: 'Burgers' }, 'owner');
  assert.strictEqual(c.status, 200);
  const i1 = await api('POST', '/api/items', { category_id: c.data.id, name_ar: 'برغر دجاج', name_fr: 'Burger poulet', price: 450 }, 'owner');
  const i2 = await api('POST', '/api/items', { category_id: c.data.id, name_fr: 'Coca', price: 100 }, 'owner');
  itemId = i1.data.id; item2Id = i2.data.id;
  assert.strictEqual((await api('POST', '/api/items', { category_id: c.data.id, name_ar: 'x', price: -5 }, 'owner')).status, 400);
  assert.strictEqual((await api('POST', '/api/users', { username: 'cash1', name: 'Cashier', role: 'cashier', password: 'cashpass1' }, 'owner')).status, 200);
  assert.strictEqual((await api('POST', '/api/users', { username: 'kit1', name: 'Kitchen', role: 'kitchen', password: 'kitpass1' }, 'owner')).status, 200);
  assert.strictEqual((await api('POST', '/api/users', { username: 'CASH1', name: 'dup', role: 'cashier', password: 'cashpass1' }, 'owner')).status, 409);
  await api('POST', '/api/login', { username: 'cash1', password: 'cashpass1' }, 'cash');
  await api('POST', '/api/login', { username: 'kit1', password: 'kitpass1' }, 'kit');
  const menu = (await api('GET', '/api/menu', null, 'cash')).data;
  assert.strictEqual(menu[0].items.length, 2);
  assert.strictEqual(menu[0].items[1].name_ar, 'Coca'); // الاسم الناقص يُملأ
});

test('role permissions', async () => {
  assert.strictEqual((await api('POST', '/api/items', { category_id: 1, name_ar: 'x', price: 1 }, 'cash')).status, 403);
  assert.strictEqual((await api('GET', '/api/users', null, 'cash')).status, 403);
  assert.strictEqual((await api('GET', '/api/reports/daily', null, 'kit')).status, 403);
  assert.strictEqual((await api('POST', '/api/orders', { id: uuid(), type: 'takeaway', items: [{ item_id: itemId, qty: 1 }] }, 'kit')).status, 403);
});

let order;
test('order: server-side price, numbering, idempotent retry', async () => {
  const id = uuid();
  const body = { id, type: 'takeaway', payment_status: 'paid', price: 1, total: 1,
    items: [{ item_id: itemId, qty: 2, notes: 'sans oignon', price: 1 }, { item_id: item2Id, qty: 1 }] };
  const r1 = await api('POST', '/api/orders', body, 'cash');
  assert.strictEqual(r1.status, 201);
  assert.strictEqual(r1.data.order.total, 1000); // 450*2+100, ignoring client price
  assert.strictEqual(r1.data.order.number, 1);
  assert.ok(r1.data.order.public_token.length >= 20);
  const r2 = await api('POST', '/api/orders', body, 'cash'); // retry
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.data.duplicate, true);
  assert.strictEqual(r2.data.order.number, 1);
  const r3 = await api('POST', '/api/orders', { id: uuid(), type: 'dine_in', table_no: '4', items: [{ item_id: itemId, qty: 1 }] }, 'cash');
  assert.strictEqual(r3.data.order.number, 2);
  order = r3.data.order;
  const list = (await api('GET', '/api/orders', null, 'cash')).data;
  assert.strictEqual(list.length, 2);
});

test('order validation', async () => {
  const mk = (extra) => ({ id: uuid(), type: 'takeaway', items: [{ item_id: itemId, qty: 1 }], ...extra });
  assert.strictEqual((await api('POST', '/api/orders', mk({ type: 'delivery' }), 'cash')).data.error, 'delivery_needs_phone_address');
  assert.strictEqual((await api('POST', '/api/orders', mk({ type: 'delivery', customer_phone: '0555', customer_address: 'Rue 1', delivery_fee: 200 }), 'cash')).data.order.total, 650);
  assert.strictEqual((await api('POST', '/api/orders', mk({ items: [] }), 'cash')).status, 400);
  assert.strictEqual((await api('POST', '/api/orders', mk({ items: [{ item_id: 9999, qty: 1 }] }), 'cash')).status, 400);
  assert.strictEqual((await api('POST', '/api/orders', mk({ items: [{ item_id: itemId, qty: 0 }] }), 'cash')).status, 400);
  assert.strictEqual((await api('POST', '/api/orders', mk({ id: 'short' }), 'cash')).status, 400);
});

test('status flow and permissions', async () => {
  const st = (who, s) => api('PATCH', `/api/orders/${order.id}/status`, { status: s }, who);
  assert.strictEqual((await st('kit', 'completed')).status, 400);
  assert.strictEqual((await st('kit', 'preparing')).data.order.status, 'preparing');
  assert.strictEqual((await st('kit', 'cancelled')).status, 403);
  assert.strictEqual((await st('kit', 'ready')).data.order.status, 'ready');
  assert.strictEqual((await st('kit', 'completed')).status, 403);
  assert.strictEqual((await st('cash', 'completed')).data.order.status, 'completed');
  assert.strictEqual((await st('cash', 'preparing')).status, 400);
  assert.strictEqual((await api('PATCH', `/api/orders/${order.id}/payment`, { payment_status: 'paid' }, 'cash')).data.order.payment_status, 'paid');
});

test('daily report and outbox', async () => {
  const rep = (await api('GET', '/api/reports/daily', null, 'owner')).data;
  assert.strictEqual(rep.orders, 3);
  assert.strictEqual(rep.total_paid, 1000 + 450);
  assert.strictEqual(rep.total_unpaid, 650);
});

test('cannot deactivate the last owner; deactivated staff is logged out', async () => {
  assert.strictEqual((await api('PUT', '/api/users/1', { active: false }, 'owner')).data.error, 'last_owner');
  const users = (await api('GET', '/api/users', null, 'owner')).data;
  const cash = users.find((u) => u.username === 'cash1');
  await api('PUT', `/api/users/${cash.id}`, { active: false }, 'owner');
  assert.strictEqual((await api('GET', '/api/me', null, 'cash')).status, 401);
});

test('backup works', async () => {
  const b = await api('POST', '/api/backups', null, 'owner');
  assert.strictEqual(b.status, 200);
  assert.ok((await api('GET', '/api/backups', null, 'owner')).data.length >= 1);
});
