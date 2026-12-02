(() => {
  const I = window.I18N, t = (k, v) => I.t(k, v);
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SS = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* storage may be blocked */ } }, del: (k) => { try { sessionStorage.removeItem(k); } catch { /* ignore */ } } };
  const LS = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } } };
  const S = { keep: LS.get('eddy.keep') !== '0', locked: false, token: LS.get('eddy.tok') || SS.get('tok') || '', user: null, set: { store_name: 'Eddy’s Market', rate: 90000, tz: 'Asia/Beirut' }, view: 'sell',
    cart: [], cat: '', q: '', items: [], total: 0, cats: [], seq: 0, pay: null, itemQ: '', pinUser: null, pin: '' };
  // Safe writer: if the person switched tabs while a request was in flight the target is gone; skip instead of throwing.
  const W = (sel) => ({ set innerHTML(h) { const e = $(sel); if (e) e.innerHTML = h; }, set textContent(v) { const e = $(sel); if (e) e.textContent = v; } });
  // Only grab focus where a hardware keyboard/scanner is likely; on phones it pops the keyboard and makes the layout jump.
  const fine = () => !!(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches);
  const focusQ = (id = '#q') => { if (fine()) $(id)?.focus(); };
  const isOwner = () => S.user?.role === 'owner';
  const toLL = (c) => Math.round((c / 100) * S.set.rate / 1000) * 1000;
  const lineCents = (l) => Math.round(l.qty * l.price_cents);
  const cartCents = () => S.cart.reduce((a, l) => a + lineCents(l), 0);
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  // ---------- plumbing ----------
  async function api(path, o = {}) {
    let r;
    try {
      r = await fetch(path, { method: o.method || 'GET', headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
    } catch { throw new Error(t('offline')); }
    if (r.status === 401 && S.token && path !== '/api/login') { signedOut(); throw new Error('auth'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || t('error')); e.code = r.status; throw e; }
    return j;
  }
  let toastTimer;
  function toast(msg, err) {
    document.querySelectorAll('.toast').forEach((x) => x.remove());
    const d = document.createElement('div'); d.className = 'toast' + (err ? ' err' : ''); d.textContent = msg; d.setAttribute('role', 'status');
    document.body.appendChild(d); clearTimeout(toastTimer); toastTimer = setTimeout(() => d.remove(), 3200);
  }
  const fail = (e) => { if (e.message === 'auth') return; if (e instanceof TypeError || e instanceof ReferenceError) { console.error(e); return; } toast(t(e.message), true); };
  function beep() {
    try {
      const c = beep.c || (beep.c = new (window.AudioContext || window.webkitAudioContext)()); const o = c.createOscillator(), g = c.createGain();
      o.frequency.value = 1040; g.gain.value = 0.06; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.07);
    } catch { /* sound is optional */ }
  }
  function modal(html, wide) {
    $('#modal').innerHTML = `<div class="modal-bg"><div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
    const f = fine() ? $('#modal input:not([type=file]), #modal button.pri') : null; if (f) f.focus();
  }
  const closeModal = () => { $('#modal').innerHTML = ''; if (S.view === 'sell') focusQ(); };
  const dateFmt = (iso) => new Date(iso).toLocaleString(I.lang === 'ar' ? 'ar-LB-u-nu-latn' : 'en-GB', { timeZone: S.set.tz, dateStyle: 'medium', timeStyle: 'short' });
  const tagHtml = (cents, cls = '') => `<span class="tag ${cls}"><span class="num">${I.usd(cents)}</span></span>`;
  const IC = {
    orders: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>',
    sell: '<path d="M3 4h2.2l2.3 10.2h9.4l2.1-7.6H6.3"/><circle cx="9" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/>',
    items: '<path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/>',
    sales: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    dashboard: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
    kiosk: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    lang: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    out: '<path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9"/>',
  };
  const icon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;

  // ---------- login ----------
  async function renderLogin() {
    $('#root').innerHTML = `<div class="login"><div class="lang"><button data-act="lang">${I.lang === 'ar' ? 'English' : 'العربية'}</button></div><div class="box" id="lbox"></div></div>`;
    try {
      const [users, set] = await Promise.all([api('/api/users'), api('/api/settings')]);
      S.set = set; S.users = users; drawLogin();
    } catch (e) { $('#lbox').innerHTML = `<h1>${esc(e.message)}</h1>`; }
  }
  function drawLogin(err) {
    const head = `<span class="tag">${esc(S.set.store_name)}</span>`;
    if (!S.pinUser) {
      $('#lbox').innerHTML = `${head}<h1>${t('login_title')}</h1><div class="users">${S.users.map((u) => `<button data-act="pickuser" data-id="${u.id}">${esc(u.name)}</button>`).join('')}</div><div class="by"><a href="https://ccg.support" target="_blank" rel="noopener">${t('powered')}</a></div>`;
      return;
    }
    const dots = Array.from({ length: Math.max(4, S.pin.length) }, (_, n) => `<i class="${n < S.pin.length ? 'f' : ''}"></i>`).join('');
    $('#lbox').innerHTML = `${head}<h1>${esc(S.pinUser.name)}</h1><div class="dots${err ? ' shake' : ''}" aria-hidden="true">${dots}</div><div class="err" role="alert">${esc(err || '')}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-act="pin" data-d="${n}">${n}</button>`).join('')}<button data-act="pinback" aria-label="Back">⌫</button><button data-act="pin" data-d="0">0</button><button data-act="pinok" aria-label="OK">✓</button></div>
      ${S.locked ? `<p class="lockhint">${t('locked_hint')}</p>` : `<label class="keep"><input type="checkbox" id="keep" ${S.keep ? 'checked' : ''}><span>${t('keep_signed')}</span></label>`}
      <button class="lnk" data-act="${S.locked ? 'logout' : 'changeuser'}">${S.locked ? t('logout') : t('login_title')}</button>`;
  }
  async function submitPin() {
    if (S.pin.length < 4) return;
    try {
      const keep = !S.locked && S.keep, r = await api('/api/login', { method: 'POST', body: { user_id: S.pinUser.id, pin: S.pin, keep: keep || (S.locked && !!LS.get('eddy.tok')) } });
      S.token = r.token; S.user = r.user; LS.set('eddy.keep', S.keep ? '1' : '0');
      if (keep || (S.locked && LS.get('eddy.tok'))) { LS.set('eddy.tok', r.token); SS.del('tok'); } else { SS.set('tok', r.token); LS.del('eddy.tok'); }
      const was = S.locked; S.locked = false; LS.del('eddy.lock'); touch(); S.pin = ''; S.pinUser = null; if (!was) { S.view = 'sell'; S.cart = []; }
      S.set = await api('/api/settings'); render();
    } catch (e) { S.pin = ''; drawLogin(e.code === 429 ? t('locked') : t('wrong_pin')); }
  }
  function signedOut() { S.orderSeen = false; S.newOrders = 0; S.token = ''; S.user = null; S.locked = false; SS.del('tok'); LS.del('eddy.tok'); LS.del('eddy.lock'); S.cart = []; S.pin = ''; S.pinUser = null; renderLogin(); }

  // ---------- shell ----------
  function render() { if (!S.user || S.locked) return renderLogin(); renderShell(); }
  function renderShell() {
    const nav = [['sell', 'sell'], ['orders', 'orders'], ['items', 'items'], ['sales', 'sales']];
    if (isOwner()) nav.push(['dashboard', 'dashboard'], ['settings', 'settings']);
    $('#root').innerHTML = `<div id="app"><nav class="rail" aria-label="Main">
      <div class="brand"><span class="tag">E</span></div>
      ${nav.map(([v, ic]) => `<button data-act="nav" data-v="${v}" class="${S.view === v ? 'on' : ''}">${icon(ic)}<span>${t(v)}</span>${v === 'orders' ? `<i class="bdg" id="obdg" ${S.newOrders ? '' : 'hidden'}>${S.newOrders || ''}</i>` : ''}</button>`).join('')}
      <a href="/kiosk" target="_blank" rel="noopener" class="tool">${icon('kiosk')}<span>${t('kiosk')}</span></a>
      <span class="grow"></span>
      <button data-act="lang" class="tool">${icon('lang')}<span>${I.lang === 'ar' ? 'EN' : 'عربي'}</span></button>
      <button data-act="logout" class="tool">${icon('out')}<span>${t('logout')}</span></button></nav>
      <div class="mtools"><a href="/kiosk" target="_blank" rel="noopener" aria-label="${esc(t('kiosk'))}">${icon('kiosk')}</a><button data-act="lang" aria-label="Language">${icon('lang')}</button><button data-act="logout" aria-label="${esc(t('logout'))}">${icon('out')}</button></div>
      <main class="main" id="view"></main></div>`;
    renderView(); if (!S.orderSeen) pollOrders();
  }
  function renderView() {
    ({ sell: viewSell, orders: viewOrders, items: viewItems, sales: viewSales, dashboard: viewDash, settings: viewSettings }[S.view] || viewSell)();
  }

  // ---------- sell ----------
  async function viewSell() {
    $('#view').innerHTML = `<div class="sell"><section class="catalog">
      <div class="topbar"><h1>${t('sell')}</h1><span class="sp"></span><span class="who">${esc(S.user.name)}</span></div>
      <div class="search"><input id="q" type="search" autocomplete="off" placeholder="${esc(t('search_ph'))}" value="${esc(S.q)}" aria-label="${esc(t('search_ph'))}"></div>
      <div class="chips" id="chips"></div><div class="scroll"><div class="tiles" id="tiles">${'<div class="tile sk"></div>'.repeat(12)}</div><div id="more"></div></div></section>
      <aside class="receipt" aria-label="${esc(t('cart'))}"><header><h2>${t('cart')}</h2><button class="btn sm" data-act="clear">${t('clear')}</button><button class="btn sm grab" data-act="cartsheet" aria-label="${esc(t('cart'))}">⌄</button></header>
      <div class="lines" id="lines"></div><footer id="cfoot"></footer></aside></div>`;
    drawCart();
    try { // show the last known products instantly, then refresh quietly
      const c = JSON.parse(LS.get('eddy.cats') || 'null'); if (c && c.length) { S.cats = c; drawChips(); }
      const f = JSON.parse(LS.get('eddy.first') || 'null'); if (f && f.items && !S.q && !S.cat) { S.items = f.items; S.total = f.total; drawTiles(); }
    } catch { /* ignore */ }
    api('/api/categories').then((c) => { S.cats = c; LS.set('eddy.cats', JSON.stringify(c)); drawChips(); }).catch(fail); loadCatalog();
    focusQ();
  }
  function drawChips() {
    W('#chips').innerHTML = `<button class="chip ${S.cat ? '' : 'on'}" data-act="cat" data-c="">${t('all')}</button>` +
      S.cats.map((c) => `<button class="chip ${S.cat === c.category ? 'on' : ''}" data-act="cat" data-c="${esc(c.category)}">${I.catIcon(c.category)} ${esc(I.catName(c.category))}</button>`).join('');
  }
  async function loadCatalog(append) {
    const my = ++S.seq;
    try {
      const p = new URLSearchParams({ q: S.q, category: S.cat, limit: 60, offset: append ? S.items.length : 0 });
      const r = await api('/api/items?' + p);
      if (my !== S.seq) return;
      const from = append ? S.items.length : 0; S.total = r.total; S.items = append ? S.items.concat(r.items) : r.items; drawTiles(from);
      if (!append && !S.q && !S.cat) LS.set('eddy.first', JSON.stringify({ items: r.items, total: r.total }));
    } catch (e) { fail(e); }
  }
  function pic(i) { return i.has_image ? `<img src="/img/${i.id}?v=${encodeURIComponent(i.v)}" alt="" loading="lazy">` : I.catIcon(i.category); }
  function tileHtml(i) {
    const low = i.min_stock > 0 && i.stock > 0 && i.stock <= i.min_stock ? `<div class="low">${i.stock} ${t('low_label')}</div>` : '';
    return `<button class="tile" data-act="add" data-id="${i.id}"><div class="pic">${pic(i)}</div><div class="nm">${esc(I.itemName(i))}</div>${low}<div class="pr"><span class="tag"><span class="num">${I.usd(i.price_cents)}</span>${i.unit === 'kg' ? `<small>/${t('kg')}</small>` : ''}</span></div></button>`;
  }
  // `from` > 0 means "load more": add only the new tiles so the grid and its images are not rebuilt (that caused flicker and scroll jumps).
  function drawTiles(from = 0) {
    const el = $('#tiles'); if (!el) return;
    const sig = I.lang + S.items.map((i) => `${i.id}:${i.price_cents}:${i.stock}:${i.v}`).join('|');
    if (from === 0 && el.dataset.sig === sig && el.querySelector('.tile')) return; // cached list == fresh list: don't rebuild
    el.dataset.sig = sig;
    if (from > 0 && from < S.items.length && el.querySelector('.tile')) el.insertAdjacentHTML('beforeend', S.items.slice(from).map(tileHtml).join(''));
    else el.innerHTML = S.items.length ? S.items.map(tileHtml).join('') : `<div class="empty" style="grid-column:1/-1">${t('no_items')}</div>`;
    W('#more').innerHTML = S.total > S.items.length ? `<button class="btn" data-act="more" style="margin-top:12px">${t('load_more')}</button>` : '';
  }
  function addToCart(i, qty = 1) {
    const l = S.cart.find((x) => x.id === i.id);
    if (l) l.qty = Math.round((l.qty + qty) * 1000) / 1000;
    else S.cart.push({ id: i.id, barcode: i.barcode, name: i.name, name_ar: i.name_ar, price_cents: i.price_cents, unit: i.unit, qty });
    beep(); drawCart();
    const ln = $('#lines'); if (ln) ln.scrollTop = ln.scrollHeight;
  }
  function drawCart() {
    const ln = $('#lines'); if (!ln) return;
    ln.innerHTML = S.cart.length ? S.cart.map((l, n) => `<div class="line"><div><div class="nm">${esc(I.itemName(l))}</div>
      <div class="sub">${I.usd(l.price_cents)}${l.unit === 'kg' ? '/' + t('kg') : ''}</div></div><button class="x" data-act="del" data-n="${n}" aria-label="${esc(t('remove'))}">✕</button>
      <div class="qty"><button data-act="dec" data-n="${n}" aria-label="-">−</button><input type="number" min="0" step="any" inputmode="decimal" value="${l.qty}" data-act="setqty" data-n="${n}" aria-label="${esc(t('qty'))}"><button data-act="inc" data-n="${n}" aria-label="+">+</button></div>
      <div class="amt num">${I.usd(lineCents(l))}</div></div>`).join('') : `<div class="empty">${t('cart_empty')}</div>`;
    const c = cartCents();
    const cnt = S.cart.length; $('.receipt')?.classList.toggle('has', cnt > 0); if (!cnt) $('.receipt')?.classList.remove('open');
    W('#cfoot').innerHTML = `<div class="totalrow" data-act="cartsheet"><span class="cnt" aria-hidden="true">${I.catIcon('__cart')}<b>${cnt}</b></span><span class="tl">${t('total')}</span>${tagHtml(c)}</div><div class="ll num" style="text-align:end">${I.ll(toLL(c))}</div>
      <button class="btn pri big" data-act="pay" ${S.cart.length ? '' : 'disabled'}>${t('pay')}</button>`;
  }
  async function scanSubmit(v) {
    v = v.trim(); if (!v) return;
    if (/^[\d٠-٩]{6,}$/.test(v)) {
      try {
        const i = await api('/api/items/barcode/' + encodeURIComponent(v.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
        addToCart(i); S.q = ''; if ($('#q')) $('#q').value = ''; loadCatalog(); return;
      } catch (e) { if (e.code === 404) { toast(t('not_found'), true); $('#q')?.select(); } else fail(e); return; }
    }
    if (S.items.length === 1) { addToCart(S.items[0]); S.q = ''; if ($('#q')) $('#q').value = ''; loadCatalog(); }
  }

  // ---------- payment + receipt ----------
  function openPay() {
    if (!S.cart.length) return;
    S.pay = { method: 'cash', cur: 'USD', tendered: '' }; drawPay();
  }
  function drawPay() {
    const c = cartCents(), p = S.pay, ll = toLL(c);
    let quick;
    if (p.cur === 'USD') quick = [c / 100, ...[1, 5, 10, 20, 50, 100].filter((v) => v >= c / 100).slice(0, 3)];
    else quick = [ll, ...[50000, 100000, 200000, 500000, 1000000].filter((v) => v >= ll).slice(0, 3)];
    const showQ = p.method === 'cash';
    modal(`<h2>${t('pay')}</h2><div class="totalrow" style="margin-bottom:14px"><span>${t('total')}</span>${tagHtml(c)}</div><div class="ll num" style="text-align:end;margin-top:-8px;margin-bottom:12px">${I.ll(ll)}</div>
      <div class="seg" role="group"><button data-act="pm" data-m="cash" class="${p.method === 'cash' ? 'on' : ''}">${t('cash')}</button><button data-act="pm" data-m="card" class="${p.method === 'card' ? 'on' : ''}">${t('card')}</button></div>
      ${showQ ? `<div class="seg" role="group"><button data-act="pc" data-c="USD" class="${p.cur === 'USD' ? 'on' : ''}">USD $</button><button data-act="pc" data-c="LL" class="${p.cur === 'LL' ? 'on' : ''}">LL</button></div>
      <label class="f">${t('tendered')} (${p.cur === 'USD' ? '$' : 'LL'})<input id="tend" type="number" step="any" min="0" inputmode="decimal" value="${esc(p.tendered)}"></label>
      <div class="quick">${quick.map((v, n) => `<button data-act="qa" data-v="${v}">${n === 0 ? t('exact') : (p.cur === 'USD' ? '$' + v : v.toLocaleString('en-US'))}</button>`).join('')}</div>
      <div class="changebox"><span>${t('change')}</span><b class="num" id="chg"></b></div>` : ''}
      <div class="row"><button class="btn" data-act="closem">${t('cancel')}</button><button class="btn pri" id="done" data-act="done">${t('complete')}</button></div>`);
    updatePay();
  }
  function updatePay() {
    const p = S.pay, c = cartCents(), done = $('#done'); if (!done) return;
    if (p.method === 'card') { done.disabled = false; return; }
    const tend = num(p.tendered);
    const paidCents = p.cur === 'USD' ? Math.round(tend * 100) : Math.round(tend / S.set.rate * 100);
    const ok = tend > 0 && paidCents >= c - (p.cur === 'LL' ? 1 : 0);
    done.disabled = !ok;
    const chg = $('#chg'); if (!chg) return;
    if (!ok) chg.textContent = '—';
    else chg.textContent = p.cur === 'USD' ? `${I.usd(paidCents - c)}  (${I.ll(toLL(Math.max(0, paidCents - c)))})` : I.ll(Math.max(0, tend - toLL(c)));
  }
  async function finishSale() {
    const p = S.pay; const btn = $('#done'); btn.disabled = true;
    try {
      const sale = await api('/api/sales', { method: 'POST', body: { lines: S.cart.map((l) => ({ item_id: l.id, qty: l.qty })), method: p.method, currency: p.cur, tendered: p.method === 'cash' ? num(p.tendered) : undefined } });
      S.cart = []; drawCart(); showReceipt(sale, true); loadCatalog(); afterSale(sale);
    } catch (e) { btn.disabled = false; fail(e); }
  }
  // Printing: the bitmap goes to the thermal printer through the server; browser mode uses the normal print dialog.
  const hardware = () => S.set.print_mode && S.set.print_mode !== 'browser';
  async function printReceipt(s) {
    if (!hardware()) return window.print();
    try { const cv = await window.EddyPrint.render(s, S.set, I); await api('/api/print', { method: 'POST', body: { raster: window.EddyPrint.toRaster(cv), drawer: s.method === 'cash' } }); }
    catch (e) { toast(e.message || t('error'), true); }
  }
  function afterSale(s) {
    if (S.set.print_auto) { if (hardware()) printReceipt(s); else if (window.matchMedia) window.print(); }
    else if (hardware() && S.set.print_drawer && s.method === 'cash') api('/api/drawer', { method: 'POST' }).catch((e) => toast(e.message, true));
  }
  function showReceipt(s, fresh) {
    S.lastSale = s;
    const ln = s.items.map((l) => `<div class="r"><span>${l.qty !== 1 ? `${l.qty} × ` : ''}${esc(l.name)}</span><span class="num">${I.usd(Math.round(l.qty * l.price_cents))}</span></div>`).join('');
    const paid = s.method === 'card' ? t('card') : `${t('cash')} ${s.currency === 'LL' ? I.ll(s.tendered) : I.usd(s.tendered * 100)}`;
    modal(`<div id="rcpt" class="paper"><div class="c"><b class="big">${esc(S.set.store_name)}</b><br>${t('receipt')} #${s.id}${s.status === 'void' ? ` <span class="stamp">${t('voided')}</span>` : ''}<br><span class="muted">${dateFmt(s.created_at)}</span><br><span class="muted">${t('cashier')}: ${esc(s.user_name)}</span></div><hr>${ln}<hr>
      <div class="r big"><span>${t('total')}</span><span class="num">${I.usd(s.total_cents)}</span></div><div class="r"><span></span><span class="num">${I.ll(s.total_ll)}</span></div>
      <div class="r"><span>${t('paid_by')}</span><span class="num">${paid}</span></div>${s.change_cents ? `<div class="r"><span>${t('change')}</span><span class="num">${I.usd(s.change_cents)}</span></div>` : ''}
      <div class="r muted"><span>${t('rate')}</span><span class="num">$1 = ${s.rate.toLocaleString('en-US')} LL</span></div><hr><div class="c">${esc(S.set.footer || '')}</div></div>
      <div class="row"><button class="btn" data-act="print">${t('print')}</button>${isOwner() && s.status === 'ok' ? `<button class="btn danger" data-act="void" data-id="${s.id}">${t('void')}</button>` : ''}<button class="btn pri" data-act="closem">${fresh ? t('new_sale') : t('close')}</button></div>`);
  }

  // ---------- items ----------
  async function viewItems() {
    $('#view').innerHTML = `<div class="topbar"><h1>${t('items')}</h1><span class="muted" id="icount"></span><span class="sp"></span>
      ${isOwner() ? `<button class="btn" data-act="export">${t('export_csv')}</button><button class="btn" data-act="import">${t('import_csv')}</button><button class="btn pri" data-act="newitem">${t('add_item')}</button><input type="file" id="csv" accept=".csv,text/csv" class="hide">` : ''}</div>
      <div class="search" style="margin-bottom:14px"><input id="iq" type="search" placeholder="${esc(t('search_ph'))}" value="${esc(S.itemQ)}"></div><div id="itbl"></div>`;
    loadItems(); focusQ('#iq');
  }
  async function loadItems(append) {
    const my = ++S.seq;
    try {
      const p = new URLSearchParams({ q: S.itemQ, limit: 60, offset: append ? S.items.length : 0 });
      const r = await api('/api/items?' + p); if (my !== S.seq) return;
      S.total = r.total; S.items = append ? S.items.concat(r.items) : r.items; drawItems();
    } catch (e) { fail(e); }
  }
  function drawItems() {
    W('#icount').textContent = t('items_count', { n: S.total.toLocaleString('en-US') });
    if (!S.items.length) { W('#itbl').innerHTML = `<div class="empty">${t('no_items')}</div>`; return; }
    W('#itbl').innerHTML = `<table class="tbl"><thead><tr><th></th><th>${t('name')}</th><th>${t('barcode')}</th><th>${t('category')}</th><th>${t('price')}</th>${isOwner() ? `<th>${t('cost_usd')}</th>` : ''}<th>${t('stock')}</th></tr></thead><tbody>
      ${S.items.map((i) => `<tr class="${isOwner() ? 'click' : ''}" data-act="${isOwner() ? 'edit' : ''}" data-id="${i.id}"><td><span class="thumb">${pic(i)}</span></td><td><b>${esc(i.name)}</b><div class="muted">${esc(i.name_ar)}</div></td><td class="num bc">${esc(i.barcode)}</td>
      <td class="cat">${esc(I.catName(i.category))}</td><td class="pc"><span class="num">${I.usd(i.price_cents)}</span><div class="muted num">${I.ll(i.price_ll)}</div></td>${isOwner() ? `<td class="num cost">${I.usd(i.cost_cents)}</td>` : ''}
      <td class="stk">${i.stock < 0 ? `<span class="pill bad num">${i.stock}</span>` : i.min_stock > 0 && i.stock <= i.min_stock ? `<span class="pill warn num">${i.stock}</span>` : `<span class="num">${i.stock}</span>`} ${i.unit === 'kg' ? t('kg') : ''}</td></tr>`).join('')}</tbody></table>
      ${S.total > S.items.length ? `<button class="btn" data-act="moreitems" style="margin-top:12px">${t('load_more')}</button>` : ''}`;
  }
  let imgState = { changed: false, data: null };
  function itemForm(i) {
    imgState = { changed: false, data: null };
    const cats = S.cats.map((c) => `<option value="${esc(c.category)}">`).join('') + Object.keys(I.CATS).map((c) => `<option value="${c}">`).join('');
    modal(`<h2>${i ? t('edit_item') : t('add_item')}</h2><form id="iform" data-id="${i ? i.id : ''}">
      <div class="grid2"><label class="f">${t('barcode')}<input name="barcode" required value="${esc(i?.barcode)}"></label><label class="f">${t('category')}<input name="category" list="cl" value="${esc(i?.category)}"><datalist id="cl">${cats}</datalist></label></div>
      <div class="grid2" style="margin-top:10px"><label class="f">${t('name')}<input name="name" required value="${esc(i?.name)}"></label><label class="f">${t('name_ar')}<input name="name_ar" dir="rtl" value="${esc(i?.name_ar)}"></label></div>
      <div class="grid2" style="margin-top:10px"><label class="f">${t('price_usd')}<input name="price_usd" type="number" step="0.01" min="0" required value="${i ? (i.price_cents / 100).toFixed(2) : ''}"></label><label class="f">${t('cost_usd')}<input name="cost_usd" type="number" step="0.01" min="0" value="${i ? (i.cost_cents / 100).toFixed(2) : ''}"></label></div>
      <div class="grid2" style="margin-top:10px"><label class="f">${t('stock')}<input name="stock" type="number" step="any" value="${i ? i.stock : 0}"></label><label class="f">${t('min_stock')}<input name="min_stock" type="number" step="any" min="0" value="${i ? i.min_stock : 0}"></label></div>
      <div class="grid2" style="margin-top:10px"><label class="f">${t('unit')}<select name="unit"><option value="pc" ${i?.unit !== 'kg' ? 'selected' : ''}>${t('pc')}</option><option value="kg" ${i?.unit === 'kg' ? 'selected' : ''}>${t('kg')}</option></select></label>
      <label class="f">${t('extra_barcodes')}<input name="extra" value="${esc((i?.extra_barcodes || []).join(';'))}"></label></div>
      <div style="margin-top:12px;display:flex;align-items:center;gap:12px"><span class="thumb" id="pv" style="width:64px;height:64px">${i ? pic(i) : '📦'}</span><label class="btn sm" style="cursor:pointer">${t('choose_photo')}<input type="file" id="photo" accept="image/*" class="hide"></label>${i?.has_image ? `<button type="button" class="btn sm danger" data-act="rmphoto">${t('remove_photo')}</button>` : ''}</div>
      <div class="row"><button type="button" class="btn" data-act="closem">${t('cancel')}</button>${i ? `<button type="button" class="btn danger" data-act="rmitem" data-id="${i.id}">${t('remove')}</button>` : ''}<button class="btn pri" type="submit">${t('save')}</button></div></form>`, true);
  }
  function resizeImage(file, max = 360) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { const k = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.82)); };
      im.onerror = () => rej(new Error(t('error'))); im.src = url;
    });
  }
  async function saveItem(form) {
    const f = new FormData(form), id = form.dataset.id;
    const body = { barcode: f.get('barcode'), name: f.get('name'), name_ar: f.get('name_ar'), category: f.get('category'), price_usd: f.get('price_usd'), cost_usd: f.get('cost_usd') || 0, stock: f.get('stock'), min_stock: f.get('min_stock'), unit: f.get('unit'), extra_barcodes: String(f.get('extra')).split(';').map((x) => x.trim()).filter(Boolean) };
    if (imgState.changed) body.image = imgState.data || '';
    try {
      await api(id ? '/api/items/' + id : '/api/items', { method: id ? 'PUT' : 'POST', body });
      closeModal(); toast(t('saved')); S.cats = await api('/api/categories'); loadItems();
    } catch (e) { fail(e); }
  }
  function parseCSV(text) {
    const rows = []; let row = [], cur = '', q = false; text = text.replace(/^﻿/, '');
    for (let n = 0; n < text.length; n++) {
      const ch = text[n];
      if (q) { if (ch === '"') { if (text[n + 1] === '"') { cur += '"'; n++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[n + 1] === '\n') n++; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
      else cur += ch;
    }
    row.push(cur); if (row.some((x) => x !== '')) rows.push(row);
    const head = rows.shift().map((h) => h.trim().toLowerCase());
    return rows.map((r) => Object.fromEntries(head.map((h, n) => [h, (r[n] ?? '').trim()])));
  }
  async function importCSV(file) {
    try {
      const rows = parseCSV(await file.text()); let c = 0, u = 0, errs = 0;
      for (let n = 0; n < rows.length; n += 2000) { const r = await api('/api/items/import', { method: 'POST', body: { rows: rows.slice(n, n + 2000) } }); c += r.created; u += r.updated; errs += r.errors.length; }
      toast(t('imported', { c, u }) + (errs ? ` · ${t('row_errors', { n: errs })}` : ''), errs > 0); S.cats = await api('/api/categories'); loadItems();
    } catch (e) { fail(e); }
  }
  async function exportCSV() {
    try {
      const r = await fetch('/api/items/export', { headers: { Authorization: 'Bearer ' + S.token } }); const b = await r.blob();
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'items.csv'; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { fail(e); }
  }

  // ---------- sales ----------
  async function viewSales() {
    $('#view').innerHTML = `<div class="topbar"><h1>${t('sales')}</h1></div><div id="stbl"></div>`;
    try {
      const rows = await api('/api/sales');
      W('#stbl').innerHTML = rows.length ? `<table class="tbl"><thead><tr><th>#</th><th>${t('time')}</th><th>${t('cashier')}</th><th>${t('paid_by')}</th><th>${t('total')}</th><th>${t('status')}</th></tr></thead><tbody>
        ${rows.map((s) => `<tr class="click" data-act="sale" data-id="${s.id}"><td class="num">${s.id}</td><td>${dateFmt(s.created_at)}</td><td>${esc(s.user_name)}</td><td>${s.method === 'card' ? t('card') : t('cash') + ' ' + s.currency}</td>
        <td><b class="num">${I.usd(s.total_cents)}</b><div class="muted num">${I.ll(s.total_ll)}</div></td><td>${s.status === 'void' ? `<span class="pill bad">${t('voided')}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">${t('no_sales')}</div>`;
    } catch (e) { fail(e); }
  }

  // ---------- online orders ----------
  const waNum = (p) => String(p || '').replace(/\D/g, '');
  async function pollOrders() {
    if (!S.user) return;
    try {
      const rows = await api('/api/orders'), n = rows.filter((o) => o.status === 'new').length;
      if (n > (S.newOrders || 0) && S.orderSeen) { beep(); setTimeout(beep, 350); toast(t('o_new_toast')); }
      S.newOrders = n; S.orderSeen = true; const b = $('#obdg'); if (b) { b.hidden = !n; b.textContent = n || ''; }
      if (S.view === 'orders' && !$('#modal .modal') && !document.activeElement?.closest?.('#ords')) drawOrders(rows);
    } catch { /* offline: the banner already says so */ }
  }
  function drawOrders(rows) {
    const el = $('#ords'); if (!el) return;
    const sig = JSON.stringify(rows) + I.lang; if (el.dataset.sig === sig) { S.orders = rows; return; } el.dataset.sig = sig;
    const when = (o) => dateFmt(o.created_at), ar = I.lang === 'ar';
    const msg = (o) => ar ? `مرحباً ${o.name}، طلبك ${o.code} من ${S.set.store_name} ${o.status === 'ready' ? 'جاهز' : o.status === 'accepted' ? 'تم قبوله' : o.status === 'rejected' ? 'للأسف غير متوفر حالياً' : 'وصلنا'}.` : `Hello ${o.name}, your order ${o.code} at ${S.set.store_name} is ${o.status === 'ready' ? 'ready' : o.status === 'accepted' ? 'accepted' : o.status === 'rejected' ? 'sadly not available right now' : 'received'}.`;
    el.innerHTML = rows.length ? rows.map((o) => `<article class="ord ${o.status}"><header><b>${o.code}</b><span class="pill ${o.status === 'new' ? 'bad' : ''}">${t('o_' + o.status)}</span><span class="pill ${o.pay_status === 'paid' ? '' : 'bad'}">${t('pay_' + o.pay_method)} · ${t(o.pay_status === 'paid' ? 'paid' : 'unpaid')}</span><span class="grow"></span><span class="muted">${when(o)}</span></header>
      <div class="who"><b>${esc(o.name)}</b> · <a href="tel:+${o.phone}">+${o.phone}</a> · <span class="mode">${t('o_' + o.mode)}</span></div>${o.mode === 'delivery' && o.address ? `<div class="muted">📍 ${esc(o.address)}</div>` : ''}${o.note ? `<div class="muted">📝 ${esc(o.note)}</div>` : ''}${o.reward ? `<div class="muted" style="color:#12713f;font-weight:600">🎁 ${t('r_' + o.reward)}${o.discount_cents ? ' −$' + (o.discount_cents / 100).toFixed(2) : ''}</div>` : ''}
      <ul>${o.items.map((l) => `<li><span>${l.qty} × ${esc(I.itemName(l))}</span><span class="num">${I.usd(Math.round(l.qty * l.price_cents))}</span></li>`).join('')}</ul>
      <div class="tt"><b class="num">${I.usd(o.total_cents)}</b><span class="muted num">${I.ll(o.total_ll)}</span></div>
      <div class="row">${o.status === 'new' ? `<button class="btn pri" data-act="ostatus" data-id="${o.id}" data-s="accepted">${t('o_accept')}</button><button class="btn" data-act="ostatus" data-id="${o.id}" data-s="rejected">${t('o_reject')}</button>` : ''}
      ${o.status === 'accepted' ? `<button class="btn pri" data-act="ostatus" data-id="${o.id}" data-s="ready">${t('o_ready_btn')}</button>` : ''}${o.status === 'ready' ? `<button class="btn pri" data-act="ostatus" data-id="${o.id}" data-s="done">${t('o_done_btn')}</button>` : ''}
      ${o.pay_status !== 'paid' && o.status !== 'rejected' ? `<button class="btn" data-act="opaid" data-id="${o.id}">${t('o_markpaid')}</button>` : ''}
      ${o.status === 'accepted' || o.status === 'ready' || o.status === 'new' ? `<button class="btn" data-act="oload" data-id="${o.id}">${t('o_load')}</button>` : ''}
      <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${o.phone}?text=${encodeURIComponent(msg(o))}">${t('o_msg')}</a></div></article>`).join('') : `<div class="empty">${t('o_none')}</div>`;
    S.orders = rows;
  }
  async function viewOrders() {
    $('#view').innerHTML = `<div class="topbar"><h1>${t('orders')}</h1></div><div id="ords"></div>`;
    try { drawOrders(await api('/api/orders')); } catch (e) { fail(e); }
  }

  // ---------- dashboard ----------
  async function viewDash() {
    $('#view').innerHTML = `<div class="topbar"><h1>${t('dashboard')}</h1></div><div id="dash"></div>`;
    try {
      const d = await api('/api/dashboard'), max = Math.max(1, ...d.days.map((x) => x.total_cents)), topMax = Math.max(1, ...d.top_week.map((x) => x.revenue_cents));
      const wd = (k) => new Date(k + 'T12:00:00Z').toLocaleDateString(I.lang === 'ar' ? 'ar-LB' : 'en-GB', { weekday: 'short', timeZone: 'UTC' });
      W('#dash').innerHTML = `${d.negative_stock ? `<div class="note">${d.negative_stock} ${t('neg_stock')}</div>` : ''}
        <div class="kpis"><div class="kpi hero"><span class="k">${t('today')}</span>${tagHtml(d.today.total_cents)}<span class="num" style="color:#b5d3c3">${I.ll(d.today.total_ll)}</span></div>
        <div class="kpi"><span class="k">${t('receipts')}</span><span class="v num">${d.today.count}</span></div><div class="kpi"><span class="k">${t('avg_basket')}</span><span class="v num">${I.usd(d.today.avg_cents)}</span></div>
        <div class="kpi"><span class="k">${t('est_profit')}</span><span class="v num">${I.usd(d.today.profit_cents)}</span></div></div>
        <div class="two"><div class="card"><h2>${t('last7')}</h2><div class="bars${d.days.some((x) => x.total_cents) ? '' : ' flat'}">${d.days.map((x, n) => `<div class="bar ${n === 6 ? 'today' : ''}"><b class="num">${x.total_cents ? Math.round(x.total_cents / 100) : ''}</b><i style="height:calc(var(--bh, 140px) * ${(x.total_cents / max).toFixed(4)})"></i><span>${wd(x.day)}</span></div>`).join('')}</div></div>
        <div class="card"><h2>${t('top_sellers')}</h2><div class="rank">${d.top_week.length ? d.top_week.map((x) => `<div class="rw"><div class="top"><span>${esc(x.name)}</span><span class="num">${I.usd(x.revenue_cents)}</span></div><div class="meter"><i style="width:${Math.round(x.revenue_cents / topMax * 100)}%"></i></div></div>`).join('') : `<div class="muted">${t('no_sales')}</div>`}</div></div></div>
        <div class="card"><h2>${t('low_stock')}</h2>${d.low.length ? `<table class="tbl"><tbody>${d.low.map((x) => `<tr><td>${esc(I.itemName(x))}</td><td style="text-align:end"><span class="pill warn num">${x.stock}</span> <span class="muted">/ ${x.min_stock}</span></td></tr>`).join('')}</tbody></table>` : `<div class="muted">${t('nothing_low')}</div>`}</div>`;
    } catch (e) { fail(e); }
  }

  // ---------- settings ----------
  async function viewSettings() {
    $('#view').innerHTML = `<div class="topbar"><h1>${t('settings')}</h1></div><div class="two"><div class="card"><h2>${t('store_name')}</h2>
      <form id="sform"><label class="f">${t('store_name')}<input name="store_name" value="${esc(S.set.store_name)}" required></label>
      <label class="f" style="margin-top:10px">${t('usd_rate')}<input name="rate" type="number" min="1" step="1" value="${S.set.rate}" required></label>
      <label class="f" style="margin-top:10px">${t('footer')}<input name="footer" value="${esc(S.set.footer)}"></label>
      <label class="f" style="margin-top:10px">${t('lock_after')}<select name="lock_min">${[[0, t('lock_off')], [5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '60 min']].map(([v, l]) => `<option value="${v}" ${+S.set.lock_min === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label><div class="row"><button class="btn pri" type="submit">${t('save')}</button></div></form></div>
      <div class="card"><h2>${t('team')}</h2><div id="team"></div><form id="uform" style="margin-top:14px;display:grid;gap:10px"><h2 style="margin:0;font-size:16px">${t('add_member')}</h2>
      <input name="name" placeholder="${esc(t('name'))}" required><div class="grid2"><input name="pin" inputmode="numeric" pattern="\\d{4,8}" placeholder="${esc(t('pin'))}" required>
      <select name="role"><option value="cashier">${t('cashier_role')}</option><option value="owner">${t('owner')}</option></select></div><button class="btn pri" type="submit">${t('add_member')}</button></form></div>
      <div class="card"><h2>${t('photos')}</h2><div id="phcfg"></div></div>
      <div class="card"><h2>${t('shop_card')}</h2><div id="shopcfg"></div></div>
      <div class="card"><h2>${t('printer')}</h2><div id="prn"></div></div>
      <div class="card"><h2>Eddy’s Market</h2><p class="muted" style="margin:0;line-height:1.7">A product of <b>Crispin Intelligence (Ci)</b>, Lebanon.<br>© 2026 Crispin Intelligence. All rights reserved.<br>Copying, resale or use in another business without a licence is not permitted.<br><a href="https://ccg.support" target="_blank" rel="noopener">ccg.support</a></p></div>
      <div class="card"><h2>${t('backups')}</h2><p class="muted" style="margin-top:0">${t('backup_info')}</p><div id="bk"></div><div class="row"><button class="btn pri" data-act="backupnow">${t('backup_now')}</button></div></div></div>`;
    drawTeam(); drawBackups(); drawPrinter(); drawShopCfg(); drawPhotos();
  }
  async function drawPhotos() {
    const el = $('#phcfg'); if (!el || S.view !== 'settings') return;
    try {
      const p = await api('/api/admin/photos'); if (!el.isConnected) return; const tot = p.with_photo + p.missing, pct = tot ? Math.round(p.with_photo / tot * 100) : 0;
      el.innerHTML = `<div class="muted" style="margin-bottom:8px">${t('photos_info')}</div><div style="height:10px;border-radius:6px;background:#e3e6f2;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--cedar-2,#3a4aa8)"></div></div>
        <p style="margin:8px 0"><b class="num">${p.with_photo}</b> / <span class="num">${tot}</span> ${t('photos_have')}${p.running ? ` · <span class="pill">${t('photos_running')} ${p.done}/${p.total}</span>` : ''}</p>${p.error ? `<p class="muted">${esc(p.error)}</p>` : ''}
        <label style="display:flex;gap:10px;align-items:center;margin:8px 0"><input type="checkbox" id="phauto" style="width:auto;min-height:0" ${S.set.photo_auto ? 'checked' : ''}> ${t('photos_auto')}</label>
        <div class="row"><button class="btn pri" data-act="photostart" ${p.running ? 'disabled' : ''}>${t('photos_find')}</button>${p.running ? `<button class="btn" data-act="photostop">${t('photos_stop')}</button>` : ''}</div>
        <div class="row" style="margin-top:8px"><button class="btn" data-act="photoretry">${t('photos_retry')}</button><button class="btn" data-act="photoneeded">📷 ${t('photos_snap')}</button></div>
        <div class="row" style="margin-top:8px"><button class="btn" data-act="photoreview">👁 ${t('photos_review')}</button></div>
        <p class="muted" style="font-size:13px;margin-top:10px">${t('photos_nomatch')} <b class="num">${p.no_match}</b></p>`;
      $('#phauto').onchange = (e) => api('/api/settings', { method: 'PUT', body: { photo_auto: e.target.checked } }).then((s) => { S.set = s; }).catch(fail);
      if (p.running) setTimeout(drawPhotos, 3000);
    } catch (e) { fail(e); }
  }
  function drawShopCfg() {
    const link = location.origin + '/shop';
    W('#shopcfg').innerHTML = `<form id="shform" style="display:grid;gap:10px"><label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="on" style="width:auto;min-height:0" ${S.set.shop_on ? 'checked' : ''}> ${t('shop_on')}</label>
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="spin" style="width:auto;min-height:0" ${S.set.shop_spin ? 'checked' : ''}> ${t('shop_spin')}</label>
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="card" style="width:auto;min-height:0" ${S.set.shop_card ? 'checked' : ''}> ${t('shop_card_pos')}</label>
      <label class="f">${t('shop_whish')}<input name="whish" inputmode="tel" placeholder="03 123 456" value="${esc(S.set.shop_whish)}"></label>
      <label class="f">${t('shop_wa')}<input name="wa" inputmode="tel" placeholder="03 123 456" value="${esc(S.set.shop_wa)}"></label><p class="muted" style="margin:0;font-size:13px">${t('shop_wa_hint')}</p>
      <label class="f">${t('shop_link')}<input readonly value="${esc(link)}" onfocus="this.select()"></label>
      <div class="row"><button type="button" class="btn pri" data-act="saveshop">${t('save')}</button><a class="btn" href="/shop" target="_blank" rel="noopener">${t('shop_open')}</a></div></form>`;
  }
  async function drawPrinter() {
    try {
      const c = await api('/api/admin/printer'); if (!$('#prn')) return; const opt = (v, l) => `<option value="${v}" ${c.mode === v ? 'selected' : ''}>${l}</option>`;
      W('#prn').innerHTML = `<form id="pnform" data-mode="${esc(c.mode)}" style="display:grid;gap:10px"><label class="f">${t('print_how')}<select name="mode" id="pmode">${opt('browser', t('pm_browser'))}${opt('lan', t('pm_lan'))}${opt('share', t('pm_share'))}${opt('cups', t('pm_cups'))}</select></label>
        <div class="grid2" id="plan"><label class="f">${t('printer_ip')}<input name="host" value="${esc(c.host)}" placeholder="192.168.1.50" inputmode="decimal"></label><label class="f">${t('printer_port')}<input name="port" value="${esc(c.port)}" inputmode="numeric"></label></div>
        <label class="f" id="pshare">${t('printer_name')}<input name="share" value="${esc(c.share)}" placeholder="ZY908"></label>
        <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="auto" style="width:auto;min-height:0" ${c.auto === '1' ? 'checked' : ''}> ${t('print_auto')}</label>
        <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="drawer" style="width:auto;min-height:0" ${c.drawer === '1' ? 'checked' : ''}> ${t('open_drawer_cash')}</label>
        <div class="row"><button type="button" class="btn pri" data-act="saveprinter">${t('save')}</button><button type="button" class="btn" data-act="testprint">${t('test_print')}</button><button type="button" class="btn" data-act="opendrawer">${t('open_drawer')}</button></div></form>`;
      const sync = () => { const m = $('#pmode').value; $('#plan').classList.toggle('hide', m !== 'lan'); $('#pshare').classList.toggle('hide', m !== 'share' && m !== 'cups'); };
      $('#pmode').addEventListener('change', sync); sync();
    } catch (e) { fail(e); }
  }
  async function drawBackups() {
    try {
      const l = await api('/api/admin/backups'); const kb = (n) => (n / 1048576 >= 1 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
      W('#bk').innerHTML = l.length ? `<table class="tbl"><tbody>${l.slice(0, 5).map((b) => `<tr><td>${dateFmt(b.at)}<div class="muted num">${kb(b.size)}</div></td><td style="text-align:end"><button class="btn sm" data-act="bkdl" data-n="${esc(b.name)}">${t('download')}</button></td></tr>`).join('')}</tbody></table>` : `<div class="muted">${t('no_backups')}</div>`;
    } catch (e) { fail(e); }
  }
  async function drawTeam() {
    try {
      const us = await api('/api/admin/users');
      W('#team').innerHTML = `<table class="tbl"><tbody>${us.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="muted">${u.role === 'owner' ? t('owner') : t('cashier_role')}${u.active ? '' : ' · ✕'}</div></td>
        <td style="text-align:end;white-space:nowrap"><button class="btn sm" data-act="setpin" data-id="${u.id}" data-name="${esc(u.name)}">${t('set_pin')}</button> ${u.id === S.user.id ? '' : `<button class="btn sm" data-act="toggleuser" data-id="${u.id}" data-on="${u.active ? 0 : 1}">${u.active ? t('deactivate') : t('activate')}</button>`}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { fail(e); }
  }

  // ---------- events ----------
  const A = {
    lang() { I.setLang(I.lang === 'ar' ? 'en' : 'ar'); S.user ? render() : (S.pinUser ? drawLogin() : renderLogin()); },
    pickuser(b) { S.pinUser = S.users.find((u) => u.id === +b.dataset.id); S.pin = ''; drawLogin(); },
    changeuser() { S.pinUser = null; S.pin = ''; drawLogin(); },
    pin(b) { if (S.pin.length < 8) { S.pin += b.dataset.d; drawLogin(); } },
    pinback() { S.pin = S.pin.slice(0, -1); drawLogin(); },
    pinok: submitPin,
    nav(b) { S.view = b.dataset.v; S.q = ''; S.items = []; renderShell(); },
    logout() { api('/api/logout', { method: 'POST' }).catch(() => {}); signedOut(); },
    cat(b) { S.cat = b.dataset.c; drawChips(); loadCatalog(); focusQ(); },
    add(b) { const i = S.items.find((x) => x.id === +b.dataset.id); if (i) addToCart(i); focusQ(); },
    more() { loadCatalog(true); }, moreitems() { loadItems(true); },
    inc(b) { S.cart[+b.dataset.n].qty = Math.round((S.cart[+b.dataset.n].qty + 1) * 1000) / 1000; drawCart(); },
    dec(b) { const l = S.cart[+b.dataset.n]; l.qty = Math.round((l.qty - 1) * 1000) / 1000; if (l.qty <= 0) S.cart.splice(+b.dataset.n, 1); drawCart(); },
    del(b) { S.cart.splice(+b.dataset.n, 1); drawCart(); },
    async backupnow() { try { await api('/api/admin/backups', { method: 'POST' }); toast(t('backup_done')); drawBackups(); } catch (e) { fail(e); } },
    async bkdl(b) {
      try { const r = await fetch('/api/admin/backups/' + encodeURIComponent(b.dataset.n), { headers: { Authorization: 'Bearer ' + S.token } }); if (!r.ok) throw new Error(t('error')); const u = URL.createObjectURL(await r.blob()); const x = document.createElement('a'); x.href = u; x.download = b.dataset.n; x.click(); setTimeout(() => URL.revokeObjectURL(u), 4000); } catch (e) { fail(e); }
    },
    cartsheet() { $('.receipt')?.classList.toggle('open'); },
    clear() { S.cart = []; drawCart(); focusQ(); },
    pay: openPay, closem: closeModal, done: finishSale, print() { printReceipt(S.lastSale); }, opendrawer() { api('/api/drawer', { method: 'POST' }).then(() => toast(t('drawer_opened'))).catch((e) => toast(e.message, true)); },
    async testprint() { const s = { id: 0, created_at: new Date().toISOString(), user_name: S.user.name, status: 'ok', items: [{ name: 'Test item', qty: 2, price_cents: 150 }, { name: 'صنف تجريبي', qty: 1, price_cents: 99 }], total_cents: 399, total_ll: 360000, method: 'cash', currency: 'USD', tendered: 5, change_cents: 101, rate: S.set.rate }; await printReceipt(s); toast(t('test_sent')); },
    async saveshop() { const f = $('#shform'); try { S.set = await api('/api/settings', { method: 'PUT', body: { shop_on: f.on.checked, shop_spin: f.spin.checked, shop_wa: f.wa.value, shop_card: f.card.checked, shop_whish: f.whish.value } }); toast(t('saved')); drawShopCfg(); } catch (e) { fail(e); } },
    async ostatus(b) { try { await api(`/api/orders/${b.dataset.id}/status`, { method: 'PUT', body: { status: b.dataset.s } }); pollOrders(); const rows = await api('/api/orders'); drawOrders(rows); } catch (e) { fail(e); } },
    async photoreview(el) {
      const off = el && el.dataset.off ? +el.dataset.off : 0;
      try {
        const r = await api('/api/admin/photos/found?offset=' + off), tiles = r.items.map((i) => `<div class="pr" data-pid="${i.id}" style="position:relative"><img src="/img/${i.id}?v=${encodeURIComponent(i.v)}" alt="" style="width:100%;aspect-ratio:1;object-fit:contain;background:#f6f7fc;border-radius:12px"><button type="button" data-act="photoreject" data-id="${i.id}" aria-label="${t('remove')}" style="position:absolute;top:4px;inset-inline-end:4px;width:34px;height:34px;border:0;border-radius:50%;background:#c8102e;color:#fff;font-size:18px">✕</button><small style="display:block;line-height:1.2;margin-top:2px">${esc(i.name)}</small></div>`).join('');
        if (!off) modal(`<h2>👁 ${t('photos_review')}</h2><p class="muted">${t('photos_review_info')}</p><div id="prev" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${tiles}</div><div class="row" id="pmore"></div><div class="row"><button class="btn" data-act="closem">${t('cancel')}</button></div>`, true);
        else $('#prev').insertAdjacentHTML('beforeend', tiles);
        W('#pmore').innerHTML = r.items.length === 60 ? `<button class="btn" data-act="photoreview" data-off="${off + 60}">${t('more')}</button>` : '';
        if (!r.items.length && !off) $('#prev').innerHTML = `<p>${t('photos_none')}</p>`;
      } catch (err) { fail(err); }
    },
    photoreject(el) { api('/api/items/' + el.dataset.id + '/photo/reject', { method: 'POST' }).then(() => { el.closest('.pr')?.remove(); drawPhotos(); }).catch(fail); },
    async photoneeded() {
      try {
        const r = await api('/api/admin/photos/needed');
        modal(`<h2>📷 ${t('photos_snap')}</h2><p class="muted">${t('photos_snap_info')}</p><div id="pneed">${r.items.map((i) => `<div class="row" data-pid="${i.id}" style="align-items:center;margin:6px 0"><span style="flex:1;min-width:0">${esc(i.name)}</span><label class="btn pri" style="cursor:pointer;white-space:nowrap">📷<input type="file" class="pcap" accept="image/*" capture="environment" data-id="${i.id}" hidden></label></div>`).join('') || `<p>${t('photos_all')}</p>`}</div><div class="row"><button class="btn" data-act="closem">${t('cancel')}</button></div>`, true);
      } catch (e) { fail(e); }
    },
    photostart() { api('/api/admin/photos', { method: 'POST', body: { action: 'start' } }).then(() => setTimeout(drawPhotos, 600)).catch(fail); },
    photostop() { api('/api/admin/photos', { method: 'POST', body: { action: 'stop' } }).then(() => setTimeout(drawPhotos, 600)).catch(fail); },
    photoretry() { api('/api/admin/photos', { method: 'POST', body: { action: 'retry' } }).then(() => setTimeout(drawPhotos, 600)).catch(fail); },
    async opaid(b) { try { await api(`/api/orders/${b.dataset.id}/paid`, { method: 'PUT' }); drawOrders(await api('/api/orders')); } catch (e) { fail(e); } },
    oload(b) { const o = (S.orders || []).find((x) => x.id === +b.dataset.id); if (!o) return; S.cart = o.items.map((l) => ({ id: l.item_id, barcode: '', name: l.name, name_ar: l.name_ar, price_cents: l.price_cents, unit: l.unit, qty: l.qty })); S.view = 'sell'; render(); toast(t('o_loaded')); },
    async saveprinter() { const f = document.getElementById('pnform'); const d = Object.fromEntries(new FormData(f)); try { await api('/api/admin/printer', { method: 'PUT', body: { ...d, drawer: f.drawer.checked, auto: f.auto.checked } }); S.set = await api('/api/settings'); toast(t('saved')); drawPrinter(); } catch (e) { fail(e); } },
    pm(b) { S.pay.method = b.dataset.m; drawPay(); }, pc(b) { S.pay.cur = b.dataset.c; S.pay.tendered = ''; drawPay(); },
    qa(b) { S.pay.tendered = String(b.dataset.v); drawPay(); },
    sale(b) { api('/api/sales/' + b.dataset.id).then((s) => showReceipt(s, false)).catch(fail); },
    async void(b) {
      if (!confirm(t('confirm_void'))) return;
      try { const s = await api(`/api/sales/${b.dataset.id}/void`, { method: 'POST' }); showReceipt(s, false); if (S.view === 'sales') viewSales(); } catch (e) { fail(e); }
    },
    newitem() { itemForm(null); }, edit(b) { const i = S.items.find((x) => x.id === +b.dataset.id); if (i) itemForm(i); },
    export: exportCSV, import() { $('#csv').click(); },
    rmphoto() { imgState = { changed: true, data: '' }; $('#pv').textContent = '📦'; },
    async rmitem(b) { if (!confirm(t('confirm_remove'))) return; try { await api('/api/items/' + b.dataset.id, { method: 'DELETE' }); closeModal(); loadItems(); } catch (e) { fail(e); } },
    setpin(b) {
      modal(`<h2>${t('set_pin')}: ${esc(b.dataset.name)}</h2><form id="pform" data-id="${b.dataset.id}"><label class="f">${t('pin')}<input name="pin" inputmode="numeric" pattern="\\d{4,8}" required></label>
        <div class="row"><button type="button" class="btn" data-act="closem">${t('cancel')}</button><button class="btn pri" type="submit">${t('save')}</button></div></form>`);
    },
    async toggleuser(b) { try { await api('/api/admin/users/' + b.dataset.id, { method: 'PUT', body: { active: b.dataset.on === '1' } }); drawTeam(); } catch (e) { fail(e); } },
  };
  setInterval(pollOrders, 20000);
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && b.tagName !== 'INPUT' && A[b.dataset.act]) A[b.dataset.act](b); });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.act === 'setqty') { const l = S.cart[+el.dataset.n]; const q = num(el.value); if (q > 0) l.qty = q; else S.cart.splice(+el.dataset.n, 1); drawCart(); }
    if (el.id === 'keep') S.keep = el.checked;
    if (el.id === 'csv' && el.files[0]) { importCSV(el.files[0]); el.value = ''; }
    if (el.classList.contains('pcap') && el.files[0]) resizeImage(el.files[0]).then((d) => api('/api/items/' + el.dataset.id + '/photo', { method: 'POST', body: { image: d } })).then(() => { el.closest('[data-pid]')?.remove(); toast(t('saved')); drawPhotos(); }).catch(fail);
    if (el.id === 'photo' && el.files[0]) resizeImage(el.files[0]).then((d) => { imgState = { changed: true, data: d }; $('#pv').innerHTML = `<img src="${d}" alt="">`; }).catch(fail);
  });
  let deb;
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'q') { clearTimeout(deb); deb = setTimeout(() => { S.q = el.value; loadCatalog(); }, 160); }
    else if (el.id === 'iq') { clearTimeout(deb); deb = setTimeout(() => { S.itemQ = el.value; loadItems(); }, 160); }
    else if (el.id === 'tend') { S.pay.tendered = el.value; updatePay(); }
  });
  document.addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target;
    if (f.id === 'iform') saveItem(f);
    if (f.id === 'sform') { const d = Object.fromEntries(new FormData(f)); api('/api/settings', { method: 'PUT', body: { ...d, rate: num(d.rate) } }).then((s) => { S.set = s; toast(t('saved')); }).catch(fail); }
    if (f.id === 'uform') { const d = Object.fromEntries(new FormData(f)); api('/api/admin/users', { method: 'POST', body: d }).then(() => { f.reset(); drawTeam(); toast(t('saved')); }).catch(fail); }
    if (f.id === 'pform') { api('/api/admin/users/' + f.dataset.id, { method: 'PUT', body: { pin: new FormData(f).get('pin') } }).then(() => { closeModal(); toast(t('saved')); }).catch(fail); }
  });
  document.addEventListener('keydown', (e) => {
    const modalOpen = !!$('#modal .modal');
    if (e.key === 'Escape' && modalOpen) return closeModal();
    if ((!S.user || S.locked) && S.pinUser) { if (/^\d$/.test(e.key)) A.pin({ dataset: { d: e.key } }); else if (e.key === 'Backspace') A.pinback(); else if (e.key === 'Enter') submitPin(); return; }
    if (e.key === 'Enter' && e.target.id === 'q') { e.preventDefault(); scanSubmit(e.target.value); return; }
    if (e.key === 'Enter' && modalOpen && S.pay && $('#done') && !$('#done').disabled && e.target.tagName !== 'BUTTON') { e.preventDefault(); finishSale(); return; }
    // a barcode scanner types fast with no focus: send it to the search box
    if (S.user && S.view === 'sell' && !modalOpen && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) $('#q')?.focus();
  });

  // ---------- lock after being away ----------
  let lastAct = +(LS.get('eddy.act') || Date.now()), pokedAt = 0;
  function touch() { lastAct = Date.now(); LS.set('eddy.act', String(lastAct)); }
  function lockApp() { if (!S.user || S.locked) return; S.locked = true; LS.set('eddy.lock', '1'); S.pinUser = { id: S.user.id, name: S.user.name }; S.pin = ''; renderLogin(); }
  function idleCheck() { const m = +S.set.lock_min || 0; if (m > 0 && S.user && !S.locked && Date.now() - lastAct > m * 60e3) lockApp(); }
  ['pointerdown', 'keydown'].forEach((ev) => addEventListener(ev, () => { if (S.user && !S.locked && Date.now() - pokedAt > 5000) { pokedAt = Date.now(); touch(); } }, { passive: true }));
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (S.user && !S.locked) touch(); } else idleCheck(); });
  setInterval(idleCheck, 15e3);

  // ---------- boot ----------
  (async () => {
    if (S.token) { try { S.user = await api('/api/me'); S.set = await api('/api/settings'); } catch (e) { if (e.message !== 'auth') S.token = ''; } }
    if (S.user && (LS.get('eddy.lock') === '1' || ((+S.set.lock_min || 0) > 0 && Date.now() - lastAct > (+S.set.lock_min) * 60e3))) { S.locked = true; LS.set('eddy.lock', '1'); S.pinUser = { id: S.user.id, name: S.user.name }; renderLogin(); } else render();
  })();
  // connection banner + offline-ready shell
  const banner = (on) => { let b = document.getElementById('conn'); if (!on && b) return b.remove(); if (on && !b) { b = document.createElement('div'); b.id = 'conn'; b.setAttribute('role', 'status'); b.textContent = t('conn_lost'); document.body.appendChild(b); } };
  addEventListener('offline', () => banner(true)); addEventListener('online', () => { banner(false); toast(t('conn_back')); });
  if (navigator.onLine === false) banner(true);
  // "Install app" button: shown only when the browser says the app can be installed
  let deferred = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
