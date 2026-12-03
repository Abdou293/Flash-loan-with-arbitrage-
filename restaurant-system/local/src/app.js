'use strict';
const express = require('express');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb, tx, getSetting, setSetting } = require('./db');
const A = require('./auth');
const { backupNow, listBackups } = require('./backup');

const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'];
// من أي حالة إلى أي حالة، ومن يحق له ذلك
const TRANSITIONS = {
  new: { preparing: ['owner', 'cashier', 'kitchen'], cancelled: ['owner', 'cashier'], ready: ['owner', 'cashier', 'kitchen'] },
  preparing: { ready: ['owner', 'cashier', 'kitchen'], cancelled: ['owner', 'cashier'] },
  ready: { completed: ['owner', 'cashier'], preparing: ['owner', 'cashier', 'kitchen'], cancelled: ['owner', 'cashier'] },
  completed: {},
  cancelled: {},
};

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const bad = (code) => new HttpError(400, code);

const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const int = (v, min, max, code) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(code);
  return n;
};

function businessDate(db, now = new Date()) {
  const startHour = Number(getSetting(db, 'day_start_hour', '5'));
  const d = new Date(now.getTime() - startHour * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function createApp({ dbFile, backupDir, publicDir }) {
  const db = openDb(dbFile);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  // ---------- مساعدات ----------
  const wrap = (fn) => (req, res, next) => {
    try { Promise.resolve(fn(req, res)).catch(next); } catch (e) { next(e); }
  };
  const authMw = (req, _res, next) => {
    const cookies = A.parseCookies(req.headers.cookie);
    req.token = cookies.sid;
    req.user = A.userFromToken(db, cookies.sid);
    next();
  };
  const need = (...roles) => (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'not_logged_in'));
    if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, 'forbidden'));
    next();
  };
  const outbox = (entity, id, op) => db.prepare('INSERT INTO outbox(entity,entity_id,op,created_at) VALUES(?,?,?,?)')
    .run(entity, String(id), op, new Date().toISOString());
  const setCookie = (res, token, maxAgeSec) => {
    res.set('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`);
  };

  function loadOrder(id) {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    if (!o) return null;
    o.items = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(id);
    return o;
  }

  // ---------- عام ----------
  app.get('/api/ping', (_q, res) => res.json({ ok: true, time: new Date().toISOString() }));
  app.get('/api/state', (_q, res) => {
    const hasUsers = db.prepare('SELECT COUNT(*) c FROM users').get().c > 0;
    res.json({ setupNeeded: !hasUsers, restaurantName: getSetting(db, 'restaurant_name', '') });
  });

  app.use(authMw);

  // أول تشغيل: إنشاء المطعم وحساب المالك (مرة واحدة فقط)
  app.post('/api/setup', wrap((req, res) => {
    if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) throw new HttpError(409, 'already_setup');
    const { restaurant, username, name, password } = req.body || {};
    if (!str(restaurant) || !str(username, 40) || !str(name, 80)) throw bad('missing_fields');
    if (String(password || '').length < 6) throw bad('weak_password');
    tx(db, () => {
      setSetting(db, 'restaurant_name', str(restaurant, 80));
      setSetting(db, 'day_start_hour', '5');
      setSetting(db, 'default_delivery_fee', '0');
      setSetting(db, 'receipt_footer', '');
      db.prepare('INSERT INTO users(username,name,role,pass_hash,created_at) VALUES(?,?,?,?,?)')
        .run(str(username, 40), str(name, 80), 'owner', A.hashPassword(String(password)), new Date().toISOString());
    });
    res.json({ ok: true });
  }));

  app.post('/api/login', wrap((req, res) => {
    const username = str(req.body && req.body.username, 40);
    const password = String((req.body && req.body.password) || '');
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (!A.loginAllowed(key)) throw new HttpError(429, 'too_many_attempts');
    const u = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(username);
    if (!u || !A.verifyPassword(password, u.pass_hash)) {
      A.loginFailed(key);
      throw new HttpError(401, 'bad_credentials');
    }
    A.loginOk(key);
    const token = A.createSession(db, u.id);
    setCookie(res, token, A.SESSION_HOURS * 3600);
    res.json({ id: u.id, username: u.username, name: u.name, role: u.role });
  }));
  app.post('/api/logout', (req, res) => {
    A.destroySession(db, req.token);
    setCookie(res, '', 0);
    res.json({ ok: true });
  });
  app.get('/api/me', need(), (req, res) => res.json({
    user: req.user,
    restaurantName: getSetting(db, 'restaurant_name', ''),
    defaultDeliveryFee: Number(getSetting(db, 'default_delivery_fee', '0')),
    receiptFooter: getSetting(db, 'receipt_footer', ''),
  }));

  // ---------- القائمة ----------
  app.get('/api/menu', need(), (req, res) => {
    const all = req.query.all === '1' && req.user.role === 'owner';
    const cats = db.prepare(`SELECT * FROM categories ${all ? '' : 'WHERE active=1'} ORDER BY sort,id`).all();
    const items = db.prepare(`SELECT * FROM items ${all ? '' : 'WHERE active=1'} ORDER BY sort,id`).all();
    res.json(cats.map((c) => ({ ...c, items: items.filter((i) => i.category_id === c.id) })));
  });

  const names = (b) => {
    let ar = str(b.name_ar, 80), fr = str(b.name_fr, 80);
    if (!ar && !fr) throw bad('name_required');
    if (!ar) ar = fr;
    if (!fr) fr = ar;
    return [ar, fr];
  };

  app.post('/api/categories', need('owner'), wrap((req, res) => {
    const [ar, fr] = names(req.body || {});
    const r = db.prepare('INSERT INTO categories(name_ar,name_fr,sort) VALUES(?,?,?)')
      .run(ar, fr, int(req.body.sort ?? 0, 0, 9999, 'bad_sort'));
    res.json({ id: Number(r.lastInsertRowid) });
  }));
  app.put('/api/categories/:id', need('owner'), wrap((req, res) => {
    const c = db.prepare('SELECT * FROM categories WHERE id=?').get(req.params.id);
    if (!c) throw new HttpError(404, 'not_found');
    const b = req.body || {};
    const [ar, fr] = names({ name_ar: b.name_ar ?? c.name_ar, name_fr: b.name_fr ?? c.name_fr });
    db.prepare('UPDATE categories SET name_ar=?,name_fr=?,sort=?,active=? WHERE id=?')
      .run(ar, fr, b.sort == null ? c.sort : int(b.sort, 0, 9999, 'bad_sort'), b.active == null ? c.active : (b.active ? 1 : 0), c.id);
    res.json({ ok: true });
  }));
  app.post('/api/items', need('owner'), wrap((req, res) => {
    const b = req.body || {};
    const [ar, fr] = names(b);
    if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(b.category_id)) throw bad('bad_category');
    const r = db.prepare('INSERT INTO items(category_id,name_ar,name_fr,price,sort) VALUES(?,?,?,?,?)')
      .run(b.category_id, ar, fr, int(b.price, 0, 1000000, 'bad_price'), int(b.sort ?? 0, 0, 9999, 'bad_sort'));
    res.json({ id: Number(r.lastInsertRowid) });
  }));
  app.put('/api/items/:id', need('owner'), wrap((req, res) => {
    const it = db.prepare('SELECT * FROM items WHERE id=?').get(req.params.id);
    if (!it) throw new HttpError(404, 'not_found');
    const b = req.body || {};
    const [ar, fr] = names({ name_ar: b.name_ar ?? it.name_ar, name_fr: b.name_fr ?? it.name_fr });
    const cat = b.category_id ?? it.category_id;
    if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(cat)) throw bad('bad_category');
    db.prepare('UPDATE items SET category_id=?,name_ar=?,name_fr=?,price=?,sort=?,active=? WHERE id=?')
      .run(cat, ar, fr, b.price == null ? it.price : int(b.price, 0, 1000000, 'bad_price'),
        b.sort == null ? it.sort : int(b.sort, 0, 9999, 'bad_sort'), b.active == null ? it.active : (b.active ? 1 : 0), it.id);
    res.json({ ok: true });
  }));

  // ---------- الطلبات ----------
  app.post('/api/orders', need('owner', 'cashier'), wrap((req, res) => {
    const b = req.body || {};
    const id = str(b.id, 64);
    if (!/^[A-Za-z0-9-]{16,64}$/.test(id)) throw bad('bad_order_id');

    // إعادة إرسال نفس الطلب (انقطاع شبكة مثلاً) = نفس الجواب، بدون تكرار
    const existing = loadOrder(id);
    if (existing) return res.json({ order: existing, duplicate: true });

    const type = str(b.type, 20);
    if (!ORDER_TYPES.includes(type)) throw bad('bad_type');
    if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 100) throw bad('no_items');
    const customer_phone = str(b.customer_phone, 30), customer_address = str(b.customer_address, 300);
    if (type === 'delivery' && (!customer_phone || !customer_address)) throw bad('delivery_needs_phone_address');
    const delivery_fee = type === 'delivery' ? int(b.delivery_fee ?? 0, 0, 100000, 'bad_fee') : 0;
    const payment_status = b.payment_status === 'paid' ? 'paid' : 'unpaid';

    const order = tx(db, () => {
      let subtotal = 0;
      const lines = b.items.map((l) => {
        const it = db.prepare('SELECT * FROM items WHERE id=? AND active=1').get(l.item_id);
        if (!it) throw bad('item_unavailable');
        const qty = int(l.qty, 1, 99, 'bad_qty');
        subtotal += it.price * qty; // السعر دائماً من الخادم وليس من الجهاز
        return { it, qty, notes: str(l.notes, 200) };
      });
      const now = new Date().toISOString();
      const bdate = businessDate(db);
      const number = db.prepare('SELECT COALESCE(MAX(number),0)+1 n FROM orders WHERE business_date=?').get(bdate).n;
      db.prepare(`INSERT INTO orders(id,business_date,number,type,table_no,customer_name,customer_phone,customer_address,notes,
        payment_status,payment_method,subtotal,delivery_fee,total,status,public_token,created_by,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, bdate, number, type, str(b.table_no, 20) || null, str(b.customer_name, 80) || null,
          customer_phone || null, customer_address || null, str(b.notes, 300) || null, payment_status, 'cash',
          subtotal, delivery_fee, subtotal + delivery_fee, 'new', crypto.randomBytes(16).toString('base64url'),
          req.user.id, now, now);
      const ins = db.prepare('INSERT INTO order_items(order_id,item_id,category_id,name_ar,name_fr,price,qty,notes) VALUES(?,?,?,?,?,?,?,?)');
      lines.forEach(({ it, qty, notes }) => ins.run(id, it.id, it.category_id, it.name_ar, it.name_fr, it.price, qty, notes || null));
      outbox('order', id, 'create');
      return loadOrder(id);
    });
    res.status(201).json({ order, duplicate: false });
  }));

  app.get('/api/orders', need('owner', 'cashier', 'kitchen'), (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : businessDate(db);
    const rows = db.prepare('SELECT * FROM orders WHERE business_date=? ORDER BY number DESC').all(date);
    const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id');
    rows.forEach((o) => { o.items = itemsStmt.all(o.id); });
    res.json(rows);
  });
  app.get('/api/orders/:id', need('owner', 'cashier', 'kitchen'), (req, res) => {
    const o = loadOrder(req.params.id);
    if (!o) return res.status(404).json({ error: 'not_found' });
    res.json(o);
  });

  app.patch('/api/orders/:id/payment', need('owner', 'cashier'), wrap((req, res) => {
    const o = loadOrder(req.params.id);
    if (!o) throw new HttpError(404, 'not_found');
    const ps = req.body && req.body.payment_status;
    if (!['paid', 'unpaid'].includes(ps)) throw bad('bad_payment');
    if (o.status === 'cancelled') throw bad('order_cancelled');
    db.prepare('UPDATE orders SET payment_status=?,updated_at=? WHERE id=?').run(ps, new Date().toISOString(), o.id);
    outbox('order', o.id, 'update');
    res.json({ order: loadOrder(o.id) });
  }));

  app.patch('/api/orders/:id/status', need('owner', 'cashier', 'kitchen'), wrap((req, res) => {
    const o = loadOrder(req.params.id);
    if (!o) throw new HttpError(404, 'not_found');
    const to = req.body && req.body.status;
    const allowed = TRANSITIONS[o.status] && TRANSITIONS[o.status][to];
    if (!allowed) throw bad('bad_transition');
    if (!allowed.includes(req.user.role)) throw new HttpError(403, 'forbidden');
    db.prepare('UPDATE orders SET status=?,updated_at=? WHERE id=?').run(to, new Date().toISOString(), o.id);
    outbox('order', o.id, 'update');
    res.json({ order: loadOrder(o.id) });
  }));

  // ---------- تقرير اليوم ----------
  app.get('/api/reports/daily', need('owner'), (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : businessDate(db);
    const rows = db.prepare(`SELECT type, payment_status, COUNT(*) n, SUM(total) total FROM orders
      WHERE business_date=? AND status!='cancelled' GROUP BY type, payment_status`).all(date);
    const cancelled = db.prepare("SELECT COUNT(*) n FROM orders WHERE business_date=? AND status='cancelled'").get(date).n;
    const sum = (f) => rows.filter(f).reduce((a, r) => a + Number(r.total), 0);
    res.json({
      date, orders: rows.reduce((a, r) => a + r.n, 0), cancelled,
      total_paid: sum((r) => r.payment_status === 'paid'),
      total_unpaid: sum((r) => r.payment_status === 'unpaid'),
      by_type: ORDER_TYPES.map((t) => ({ type: t, n: rows.filter((r) => r.type === t).reduce((a, r) => a + r.n, 0), total: sum((r) => r.type === t) })),
    });
  });

  // ---------- الموظفون ----------
  app.get('/api/users', need('owner'), (_q, res) => {
    res.json(db.prepare('SELECT id,username,name,role,active FROM users ORDER BY id').all());
  });
  app.post('/api/users', need('owner'), wrap((req, res) => {
    const b = req.body || {};
    if (!['owner', 'cashier', 'kitchen'].includes(b.role)) throw bad('bad_role');
    if (!str(b.username, 40) || !str(b.name, 80)) throw bad('missing_fields');
    if (String(b.password || '').length < 6) throw bad('weak_password');
    try {
      const r = db.prepare('INSERT INTO users(username,name,role,pass_hash,created_at) VALUES(?,?,?,?,?)')
        .run(str(b.username, 40), str(b.name, 80), b.role, A.hashPassword(String(b.password)), new Date().toISOString());
      res.json({ id: Number(r.lastInsertRowid) });
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'username_taken');
      throw e;
    }
  }));
  app.put('/api/users/:id', need('owner'), wrap((req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) throw new HttpError(404, 'not_found');
    const b = req.body || {};
    const role = b.role ?? u.role, active = b.active == null ? u.active : (b.active ? 1 : 0);
    if (!['owner', 'cashier', 'kitchen'].includes(role)) throw bad('bad_role');
    const owners = db.prepare("SELECT COUNT(*) c FROM users WHERE role='owner' AND active=1 AND id!=?").get(u.id).c;
    if (owners === 0 && (role !== 'owner' || !active)) throw bad('last_owner');
    let hash = u.pass_hash;
    if (b.password != null && b.password !== '') {
      if (String(b.password).length < 6) throw bad('weak_password');
      hash = A.hashPassword(String(b.password));
    }
    db.prepare('UPDATE users SET name=?,role=?,active=?,pass_hash=? WHERE id=?')
      .run(str(b.name ?? u.name, 80), role, active, hash, u.id);
    if (!active || hash !== u.pass_hash) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    res.json({ ok: true });
  }));

  // ---------- الإعدادات والنسخ الاحتياطي ----------
  app.get('/api/settings', need('owner'), (_q, res) => res.json({
    restaurant_name: getSetting(db, 'restaurant_name', ''),
    day_start_hour: Number(getSetting(db, 'day_start_hour', '5')),
    default_delivery_fee: Number(getSetting(db, 'default_delivery_fee', '0')),
    receipt_footer: getSetting(db, 'receipt_footer', ''),
  }));
  app.put('/api/settings', need('owner'), wrap((req, res) => {
    const b = req.body || {};
    if (b.restaurant_name != null) { if (!str(b.restaurant_name, 80)) throw bad('missing_fields'); setSetting(db, 'restaurant_name', str(b.restaurant_name, 80)); }
    if (b.day_start_hour != null) setSetting(db, 'day_start_hour', int(b.day_start_hour, 0, 12, 'bad_hour'));
    if (b.default_delivery_fee != null) setSetting(db, 'default_delivery_fee', int(b.default_delivery_fee, 0, 100000, 'bad_fee'));
    if (b.receipt_footer != null) setSetting(db, 'receipt_footer', str(b.receipt_footer, 200));
    res.json({ ok: true });
  }));
  app.get('/api/backups', need('owner'), (_q, res) => res.json(listBackups(backupDir)));
  app.post('/api/backups', need('owner'), wrap((_q, res) => res.json({ file: backupNow(db, backupDir) })));

  // ---------- الواجهة ----------
  app.use(express.static(publicDir, { index: 'index.html', maxAge: 0 }));

  app.use('/api', (_q, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json' });
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });

  return { app, db };
}

module.exports = { createApp, businessDate };
