(function () {
  'use strict';
  const T = (k) => I18N.t(k);
  const $root = document.getElementById('root');
  const S = { me: null, restaurant: '', defFee: 0, menu: [], online: true };
  let cart = null; // الطلب الجاري

  // ---------- أدوات ----------
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    kids.flat(Infinity).forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return e;
  }
  function uuid() {
    const b = crypto.getRandomValues(new Uint8Array(16)); // يعمل حتى بدون HTTPS
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  }
  async function api(method, url, body) {
    let r;
    try {
      r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    } catch (_) { const e = new Error('network'); e.code = 'network'; throw e; }
    let data = null;
    try { data = await r.json(); } catch (_) { /* empty */ }
    if (r.status === 401 && S.me && url !== '/api/login') { S.me = null; render(); }
    if (!r.ok) { const e = new Error((data && data.error) || 'error'); e.code = (data && data.error) || 'error'; throw e; }
    return data;
  }
  const errText = (e) => { const k = 'err.' + e.code; const v = T(k); return v === k ? T('err_generic') : v; };
  function flash(box, text, ok) {
    box.replaceChildren(h('div', { class: 'msg ' + (ok ? 'ok' : 'err') }, text));
    if (ok) setTimeout(() => box.replaceChildren(), 3000);
  }
  async function guard(box, fn) { try { await fn(); } catch (e) { flash(box, errText(e)); } }

  // ---------- الاتصال بالنظام المحلي ----------
  setInterval(async () => {
    let ok = true;
    try { await fetch('/api/ping', { cache: 'no-store' }); } catch (_) { ok = false; }
    if (ok !== S.online) { S.online = ok; updateDot(); }
  }, 4000);
  function updateDot() {
    const d = document.getElementById('dot'); if (!d) return;
    d.className = 'dot' + (S.online ? '' : ' off');
    d.title = S.online ? T('online') : T('offline');
    const b = document.getElementById('offbar'); if (b) b.style.display = S.online ? 'none' : 'block';
  }

  // ---------- الإطار العام ----------
  const ROUTES = {
    owner: ['cashier', 'orders', 'menu', 'staff', 'report', 'settings'],
    cashier: ['cashier', 'orders'],
    kitchen: ['orders'],
  };
  const route = () => {
    const r = (location.hash || '').replace('#/', '');
    const allowed = ROUTES[S.me.role];
    return allowed.includes(r) ? r : allowed[0];
  };
  function frame(content) {
    const cur = route();
    return h('div', {},
      h('header', {},
        h('span', { class: 'brand' }, S.restaurant || T('app')),
        h('nav', {}, ROUTES[S.me.role].map((r) => h('a', { href: '#/' + r, class: r === cur ? 'on' : '' }, T('nav_' + r)))),
        h('div', { class: 'tools' },
          h('span', { id: 'dot', class: 'dot' }),
          h('span', {}, S.me.name + ' (' + T('role_' + S.me.role) + ')'),
          h('button', { class: 'btn sm sec', onclick: () => { I18N.set(I18N.lang === 'ar' ? 'fr' : 'ar'); render(); } }, T('lang_switch')),
          h('button', { class: 'btn sm sec', onclick: async () => { await api('POST', '/api/logout'); S.me = null; render(); } }, T('logout')))),
      h('div', { id: 'offbar', class: 'msg err', style: 'display:none;margin:0;text-align:center' }, T('offline')),
      h('main', {}, content));
  }

  // ---------- الدخول / الإعداد ----------
  function authView(setup) {
    const box = h('div');
    const f = {};
    const field = (key, label, type) => [h('label', {}, label), (f[key] = h('input', { type: type || 'text', autocomplete: 'off' }))];
    const card = h('div', { class: 'card center' },
      h('div', { style: 'text-align:end' }, h('button', { class: 'btn sm sec', onclick: () => { I18N.set(I18N.lang === 'ar' ? 'fr' : 'ar'); render(); } }, T('lang_switch'))),
      h('h2', {}, setup ? T('setup_title') : T('login_title')),
      setup ? h('p', { class: 'muted' }, T('setup_hint')) : null,
      setup ? field('restaurant', T('restaurant')) : null,
      setup ? field('name', T('fullname')) : null,
      field('username', T('username')),
      field('password', setup ? T('password') : T('pass'), 'password'),
      box,
      h('p', {}, h('button', { class: 'btn big', onclick: () => guard(box, async () => {
        const v = (k) => f[k].value;
        if (setup) await api('POST', '/api/setup', { restaurant: v('restaurant'), name: v('name'), username: v('username'), password: v('password') });
        await api('POST', '/api/login', { username: v('username'), password: v('password') });
        await boot();
      }) }, setup ? T('create') : T('login'))));
    f.password.addEventListener('keydown', (e) => { if (e.key === 'Enter') card.querySelector('.btn.big').click(); });
    return card;
  }

  // ---------- الكاشير ----------
  function newCart() {
    cart = { id: uuid(), type: 'dine_in', table_no: '', customer_name: '', customer_phone: '', customer_address: '',
      delivery_fee: S.defFee, notes: '', payment_status: 'unpaid', lines: [], cat: null, done: null };
  }
  const cartSubtotal = () => cart.lines.reduce((a, l) => a + l.price * l.qty, 0);

  function cashierView() {
    if (!cart) newCart();
    if (cart.done) return doneView();
    const box = h('div');
    const catTabs = h('div', { class: 'tabs' });
    const itemsBox = h('div', { class: 'items' });
    const cartBox = h('div');
    const current = () => S.menu.find((c) => c.id === cart.cat) || S.menu[0];

    function drawMenu() {
      const cur = current();
      catTabs.replaceChildren(...S.menu.map((c) => h('button', { class: 'tab' + (cur && c.id === cur.id ? ' on' : ''), onclick: () => { cart.cat = c.id; drawMenu(); } }, I18N.name(c))));
      itemsBox.replaceChildren(...(cur ? cur.items : []).map((it) => h('button', { class: 'item', onclick: () => {
        const ex = cart.lines.find((l) => l.item_id === it.id && !l.notes);
        if (ex) ex.qty += 1; else cart.lines.push({ item_id: it.id, name: I18N.name(it), price: it.price, qty: 1, notes: '' });
        drawCart();
      } }, h('b', {}, I18N.name(it)), h('span', {}, I18N.money(it.price)))));
    }

    function drawCart() {
      const total = cartSubtotal() + (cart.type === 'delivery' ? Number(cart.delivery_fee) || 0 : 0);
      const inp = (key, label, extra) => [h('label', {}, label), h('input', { value: cart[key], ...(extra || {}), oninput: (e) => { cart[key] = e.target.value; if (key === 'delivery_fee') drawTotal(); } })];
      const totalEl = h('div', { class: 'total', id: 'cart-total' }, h('span', {}, T('total')), h('span', {}, I18N.money(total)));
      function drawTotal() {
        const t2 = cartSubtotal() + (cart.type === 'delivery' ? Number(cart.delivery_fee) || 0 : 0);
        totalEl.lastChild.textContent = I18N.money(t2);
      }
      cartBox.replaceChildren(...[
        h('div', { class: 'seg' }, ['dine_in', 'takeaway', 'delivery'].map((t) => h('button', { class: cart.type === t ? 'on' : '', onclick: () => { cart.type = t; drawCart(); } }, T('type_' + t)))),
        cart.type === 'dine_in' ? inp('table_no', T('table')) : null,
        cart.type === 'delivery' ? [inp('customer_name', T('cust_name')), inp('customer_phone', T('cust_phone'), { inputmode: 'tel' }), inp('customer_address', T('cust_address')), inp('delivery_fee', T('delivery_fee'), { inputmode: 'numeric' })] : null,
        h('div', { style: 'margin-top:10px' }, cart.lines.length === 0 ? h('p', { class: 'muted' }, T('cart_empty')) : cart.lines.map((l, i) => h('div', {},
          h('div', { class: 'cartline' },
            h('span', { class: 'nm' }, l.name, h('div', { class: 'muted' }, I18N.money(l.price * l.qty))),
            h('div', { class: 'qty' },
              h('button', { onclick: () => { l.qty -= 1; if (l.qty < 1) cart.lines.splice(i, 1); drawCart(); } }, '−'),
              h('b', {}, l.qty),
              h('button', { onclick: () => { if (l.qty < 99) l.qty += 1; drawCart(); } }, '+'))),
          h('input', { placeholder: T('item_note'), value: l.notes, style: 'margin:4px 0 6px;padding:6px', oninput: (e) => { l.notes = e.target.value; } })))),
        h('label', {}, T('notes')), h('textarea', { rows: 2, oninput: (e) => { cart.notes = e.target.value; } }, cart.notes),
        h('div', { class: 'seg', style: 'margin-top:10px' }, ['unpaid', 'paid'].map((p) => h('button', { class: cart.payment_status === p ? 'on' : '', onclick: () => { cart.payment_status = p; drawCart(); } }, T(p)))),
        totalEl,
        h('div', { class: 'row' },
          h('button', { class: 'btn big', style: 'flex:3', onclick: submit }, T('submit')),
          h('button', { class: 'btn sec', style: 'flex:1', onclick: () => { newCart(); render(); } }, T('clear')))
      ].flat(Infinity).filter(Boolean));
    }

    async function submit() {
      await guard(box, async () => {
        if (cart.lines.length === 0) { const e = new Error('no_items'); e.code = 'no_items'; throw e; }
        const body = { id: cart.id, type: cart.type, table_no: cart.table_no, customer_name: cart.customer_name, customer_phone: cart.customer_phone,
          customer_address: cart.customer_address, delivery_fee: Number(cart.delivery_fee) || 0, notes: cart.notes, payment_status: cart.payment_status,
          items: cart.lines.map((l) => ({ item_id: l.item_id, qty: l.qty, notes: l.notes })) };
        const r = await api('POST', '/api/orders', body); // نفس المعرّف عند الإعادة => لا تكرار
        cart.done = r.order;
        render();
      });
    }

    drawMenu(); drawCart();
    return h('div', { class: 'grid2' }, h('div', { class: 'card' }, catTabs, itemsBox), h('div', { class: 'card' }, box, cartBox));
  }

  function doneView() {
    const o = cart.done;
    return h('div', { class: 'card center' },
      h('div', { class: 'msg ok' }, T('created_ok')),
      h('div', { class: 'muted', style: 'text-align:center' }, T('order_n')),
      h('div', { class: 'bignum' }, '#' + o.number),
      h('div', { class: 'total' }, h('span', {}, T('total')), h('span', {}, I18N.money(o.total))),
      h('p', {}, h('a', { class: 'btn sec', style: 'display:block;text-align:center;text-decoration:none', href: 'receipt.html?id=' + o.id, target: '_blank' }, T('receipt') + ' / ' + T('print'))),
      h('p', {}, h('button', { class: 'btn big', onclick: () => { newCart(); render(); } }, T('new_order'))));
  }

  // ---------- الطلبات ----------
  let ordersFilter = 'all', ordersTimer = null;
  async function ordersView() {
    const list = h('div'); const box = h('div');
    const tabs = h('div', { class: 'tabs' });
    const statuses = S.me.role === 'kitchen' ? ['new', 'preparing', 'ready'] : ['all', 'new', 'preparing', 'ready', 'completed', 'cancelled'];
    if (!statuses.includes(ordersFilter)) ordersFilter = statuses[0];

    async function load() {
      let rows;
      try { rows = await api('GET', '/api/orders'); } catch (e) { return; }
      tabs.replaceChildren(...statuses.map((s) => h('button', { class: 'tab' + (ordersFilter === s ? ' on' : ''), onclick: () => { ordersFilter = s; load(); } }, s === 'all' ? T('all') : T('st_' + s))));
      rows = rows.filter((o) => ordersFilter === 'all' || o.status === ordersFilter);
      if (S.me.role === 'kitchen') rows.reverse();
      list.replaceChildren(...(rows.length ? rows.map(orderCard) : [h('p', { class: 'muted' }, T('no_orders'))]));
    }
    function act(o, to) {
      return h('button', { class: 'btn sm' + (to === 'cancelled' ? ' bad' : ''), onclick: () => guard(box, async () => {
        if (to === 'cancelled' && !confirm(T('confirm_cancel'))) return;
        await api('PATCH', `/api/orders/${o.id}/status`, { status: to }); await load();
      }) }, T('a_' + to));
    }
    function orderCard(o) {
      const role = S.me.role, staff = role !== 'kitchen';
      const next = { new: ['preparing'], preparing: ['ready'], ready: ['completed'] }[o.status] || [];
      const acts = next.filter((n) => n !== 'completed' || staff).map((n) => act(o, n));
      if (staff && ['new', 'preparing', 'ready'].includes(o.status)) acts.push(act(o, 'cancelled'));
      return h('div', { class: 'order' },
        h('div', { class: 'row' },
          h('span', { class: 'num' }, '#' + o.number),
          h('span', { class: 'badge ' + o.status }, T('st_' + o.status)),
          h('span', { class: 'badge' }, T('type_' + o.type) + (o.table_no ? ' ' + o.table_no : '')),
          staff ? h('span', { class: 'badge ' + o.payment_status }, T(o.payment_status)) : null,
          h('span', { class: 'muted' }, I18N.time(o.created_at)),
          staff ? h('b', { style: 'margin-inline-start:auto' }, I18N.money(o.total)) : null),
        h('ul', { style: 'margin:8px 0' }, o.items.map((i) => h('li', {}, i.qty + ' × ' + I18N.name(i), i.notes ? h('span', { class: 'muted' }, ' — ' + i.notes) : null))),
        o.notes ? h('div', { class: 'muted' }, T('notes') + ': ' + o.notes) : null,
        staff && o.type === 'delivery' ? h('div', { class: 'muted' }, [o.customer_name, o.customer_phone, o.customer_address].filter(Boolean).join(' · ')) : null,
        h('div', { class: 'row', style: 'margin-top:8px' }, acts,
          staff && o.status !== 'cancelled' ? h('button', { class: 'btn sm sec', onclick: () => guard(box, async () => {
            await api('PATCH', `/api/orders/${o.id}/payment`, { payment_status: o.payment_status === 'paid' ? 'unpaid' : 'paid' }); await load();
          }) }, o.payment_status === 'paid' ? T('mark_unpaid') : T('mark_paid')) : null,
          staff ? h('a', { class: 'btn sm sec', style: 'text-decoration:none', href: 'receipt.html?id=' + o.id, target: '_blank' }, T('receipt')) : null));
    }
    clearInterval(ordersTimer);
    ordersTimer = setInterval(() => { if (document.getElementById('dot') && route() === 'orders') load(); }, 5000);
    await load();
    return h('div', {}, box, h('div', { class: 'row', style: 'margin-bottom:8px' }, h('button', { class: 'btn sm sec', onclick: load }, T('refresh'))), tabs, list);
  }

  // ---------- القائمة والأسعار (المالك) ----------
  async function menuView() {
    const all = await api('GET', '/api/menu?all=1');
    const box = h('div');
    const reload = async () => { S.menu = (await api('GET', '/api/menu')); render(); };
    const nameRow = (obj, onSave, extra) => {
      const ar = h('input', { value: obj.name_ar, placeholder: T('name_ar') }), fr = h('input', { value: obj.name_fr, placeholder: T('name_fr'), dir: 'ltr' });
      const price = extra ? h('input', { value: obj.price, type: 'number', min: 0, style: 'max-width:110px' }) : null;
      return h('div', { class: 'row', style: 'margin:6px 0' }, h('div', { style: 'flex:1;min-width:140px' }, ar), h('div', { style: 'flex:1;min-width:140px' }, fr), price,
        h('button', { class: 'btn sm', onclick: () => guard(box, async () => { await onSave({ name_ar: ar.value, name_fr: fr.value, price: price ? Number(price.value) : undefined }); flash(box, T('saved'), true); }) }, T('save')));
    };
    const catAdd = h('div', { class: 'card' }, h('h2', {}, T('cat_add')), nameRow({ name_ar: '', name_fr: '' }, async (v) => { await api('POST', '/api/categories', v); await reload(); }));
    return h('div', {}, box, catAdd, all.map((c) => h('div', { class: 'card' + (c.active ? '' : ' hid') },
      h('div', { class: 'row' }, h('h2', { style: 'flex:1' }, I18N.name(c) + (c.active ? '' : ' (' + T('hidden') + ')')),
        h('button', { class: 'btn sm sec', onclick: () => guard(box, async () => { await api('PUT', '/api/categories/' + c.id, { active: !c.active }); await reload(); }) }, c.active ? T('hide') : T('show'))),
      nameRow(c, async (v) => { await api('PUT', '/api/categories/' + c.id, { name_ar: v.name_ar, name_fr: v.name_fr }); await reload(); }),
      h('hr'),
      c.items.map((it) => h('div', { class: it.active ? '' : 'hid' }, nameRow(it, async (v) => { await api('PUT', '/api/items/' + it.id, v); await reload(); }, true),
        h('button', { class: 'btn sm sec', onclick: () => guard(box, async () => { await api('PUT', '/api/items/' + it.id, { active: !it.active }); await reload(); }) }, it.active ? T('hide') : T('show')))),
      h('div', { class: 'muted', style: 'margin-top:10px' }, T('item_add')),
      nameRow({ name_ar: '', name_fr: '', price: '' }, async (v) => { await api('POST', '/api/items', { ...v, category_id: c.id }); await reload(); }, true))));
  }

  // ---------- الموظفون ----------
  async function staffView() {
    const users = await api('GET', '/api/users');
    const box = h('div');
    const f = { username: h('input'), name: h('input'), password: h('input', { type: 'password' }), role: h('select', {}, ['cashier', 'kitchen', 'owner'].map((r) => h('option', { value: r }, T('role_' + r)))) };
    return h('div', {}, box,
      h('div', { class: 'card' }, h('h2', {}, T('add_staff')),
        h('label', {}, T('fullname')), f.name, h('label', {}, T('username')), f.username, h('label', {}, T('pass')), f.password, h('label', {}, T('role')), f.role,
        h('p', {}, h('button', { class: 'btn', onclick: () => guard(box, async () => {
          await api('POST', '/api/users', { name: f.name.value, username: f.username.value, password: f.password.value, role: f.role.value }); render();
        }) }, T('create')))),
      h('div', { class: 'card' }, h('table', {}, users.map((u) => {
        const pw = h('input', { type: 'password', placeholder: T('new_pass') });
        return h('tr', { class: u.active ? '' : 'hid' }, h('td', {}, h('b', {}, u.name), h('div', { class: 'muted' }, u.username + ' · ' + T('role_' + u.role))),
          h('td', {}, pw),
          h('td', {}, h('button', { class: 'btn sm', onclick: () => guard(box, async () => { await api('PUT', '/api/users/' + u.id, { password: pw.value }); flash(box, T('saved'), true); pw.value = ''; }) }, T('save'))),
          h('td', {}, h('button', { class: 'btn sm ' + (u.active ? 'warn' : ''), onclick: () => guard(box, async () => { await api('PUT', '/api/users/' + u.id, { active: !u.active }); render(); }) }, u.active ? T('disable') : T('enable'))));
      }))));
  }

  // ---------- مبيعات اليوم ----------
  async function reportView() {
    const r = await api('GET', '/api/reports/daily');
    const stat = (label, val) => h('div', { class: 'card', style: 'flex:1;min-width:180px' }, h('div', { class: 'muted' }, label), h('div', { style: 'font-size:1.6rem;font-weight:700' }, val));
    return h('div', {}, h('div', { class: 'muted' }, T('date') + ': ' + r.date),
      h('div', { class: 'row' }, stat(T('rep_paid'), I18N.money(r.total_paid)), stat(T('rep_unpaid'), I18N.money(r.total_unpaid)), stat(T('rep_orders'), r.orders), stat(T('rep_cancelled'), r.cancelled)),
      h('div', { class: 'card' }, h('table', {}, r.by_type.map((t) => h('tr', {}, h('td', {}, T('type_' + t.type)), h('td', {}, t.n), h('td', {}, I18N.money(t.total)))))));
  }

  // ---------- الإعدادات ----------
  async function settingsView() {
    const s = await api('GET', '/api/settings'); const backups = await api('GET', '/api/backups');
    const box = h('div');
    const f = { restaurant_name: h('input', { value: s.restaurant_name }), day_start_hour: h('input', { type: 'number', min: 0, max: 12, value: s.day_start_hour }),
      default_delivery_fee: h('input', { type: 'number', min: 0, value: s.default_delivery_fee }), receipt_footer: h('input', { value: s.receipt_footer }) };
    return h('div', {}, box,
      h('div', { class: 'card' },
        h('label', {}, T('set_name')), f.restaurant_name, h('label', {}, T('set_day')), f.day_start_hour,
        h('label', {}, T('set_fee')), f.default_delivery_fee, h('label', {}, T('set_footer')), f.receipt_footer,
        h('p', {}, h('button', { class: 'btn', onclick: () => guard(box, async () => {
          await api('PUT', '/api/settings', { restaurant_name: f.restaurant_name.value, day_start_hour: Number(f.day_start_hour.value),
            default_delivery_fee: Number(f.default_delivery_fee.value), receipt_footer: f.receipt_footer.value });
          S.restaurant = f.restaurant_name.value; S.defFee = Number(f.default_delivery_fee.value); flash(box, T('saved'), true);
        }) }, T('save')))),
      h('div', { class: 'card' }, h('h2', {}, T('backups')), h('p', { class: 'muted' }, T('backup_auto')),
        h('button', { class: 'btn', onclick: () => guard(box, async () => { await api('POST', '/api/backups'); render(); }) }, T('backup_now')),
        h('ul', {}, backups.slice(0, 8).map((b) => h('li', { dir: 'ltr', style: 'text-align:start' }, b.file + '  (' + Math.round(b.size / 1024) + ' KB)')))));
  }

  // ---------- التشغيل ----------
  const VIEWS = { cashier: cashierView, orders: ordersView, menu: menuView, staff: staffView, report: reportView, settings: settingsView };
  let renderSeq = 0;
  async function render() {
    const seq = ++renderSeq;
    clearInterval(ordersTimer);
    I18N.apply();
    if (!S.me) {
      const st = await fetch('/api/state').then((r) => r.json()).catch(() => ({ setupNeeded: false }));
      if (seq === renderSeq) $root.replaceChildren(authView(st.setupNeeded));
      return;
    }
    let content;
    try { content = await VIEWS[route()](); } catch (e) { content = h('div', { class: 'msg err' }, errText(e)); }
    if (seq !== renderSeq) return;
    $root.replaceChildren(frame(content));
    updateDot();
  }
  async function boot() {
    try {
      const me = await api('GET', '/api/me');
      S.me = me.user; S.restaurant = me.restaurantName; S.defFee = me.defaultDeliveryFee;
      S.menu = await api('GET', '/api/menu');
    } catch (_) { S.me = null; }
    render();
  }
  window.addEventListener('hashchange', render);
  boot();
})();
