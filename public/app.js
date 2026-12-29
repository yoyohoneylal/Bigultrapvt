// BIGULTRA frontend — server-true data only. Every price, label, offer
// and bill line rendered here came from the BigBasket server response via
// our backend. No dummy catalogue, no invented offers or thresholds.
'use strict';

const app = document.getElementById('app');
const nav = document.getElementById('bottom-nav');
const toastEl = document.getElementById('toast');

const state = {
  route: 'home',
  me: null,
  header: null,
  home: null,
  cart: null,
  cartQty: {}, // prodId -> qty, mirrors server cart summary only
  searchTerm: '',
  searchResults: null,
  product: null,
  addresses: null,
  vouchers: null,
  potentialOrder: null,
  selectedSlot: null,
  orders: null,
  order: null,
  eta: null,
  login: { mobile: '', refId: null, step: 'mobile' },
  loading: false,
};

const NAV = [
  { id: 'home', label: 'Home', icon: '⌂' },
  { id: 'search', label: 'Search', icon: '⌕' },
  { id: 'cart', label: 'Cart', icon: '🛒' },
  { id: 'orders', label: 'Orders', icon: '▤' },
  { id: 'account', label: 'Account', icon: '◉' },
];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function money(value) {
  if (value == null || value === '') return '';
  const n = Number(value);
  return Number.isFinite(n) ? `₹${n % 1 ? n.toFixed(2) : n}` : esc(value);
}

let toastTimer = null;
function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

function cartCount() {
  return state.cart?.numItems ?? Object.values(state.cartQty).reduce((a, b) => a + b, 0);
}

function renderNav() {
  nav.innerHTML = NAV.map((item) => `
    <button data-nav="${item.id}" class="${state.route === item.id ? 'on' : ''}" aria-label="${item.label}">
      <span class="ico">${item.icon}</span>${item.label}
      ${item.id === 'cart' && cartCount() > 0 ? `<span class="badge">${cartCount()}</span>` : ''}
    </button>`).join('');
  nav.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => go(btn.dataset.nav));
  });
}

function headerHtml() {
  const address = state.header?.selected_address || state.header?.response?.selected_address;
  const deliverText = address
    ? `Deliver to ${esc(address.nick || address.area || address.city_name || 'your address')}`
    : state.me?.loggedIn ? 'Select a delivery address' : 'Log in to see delivery options';
  return `
    <header class="top">
      <div class="brand">
        <div class="logo">B</div>
        <div>
          <h1>Basket<span>Ultra</span></h1>
          <div class="deliver">${deliverText}</div>
        </div>
      </div>
      <button class="searchbar" id="open-search">⌕&nbsp; Search for groceries and more</button>
    </header>`;
}

function bindHeader() {
  document.getElementById('open-search')?.addEventListener('click', () => go('search'));
}

function skeletonGrid() {
  return `<div class="grid" aria-hidden="true">${'<div class="skeleton skel-card"></div>'.repeat(6)}</div>`;
}

function emptyState(icon, title, text, actionLabel = '', actionId = '') {
  return `<div class="empty"><div class="big">${icon}</div><h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${actionLabel ? `<button class="cta secondary" id="${actionId}">${esc(actionLabel)}</button>` : ''}</div>`;
}

function productCard(p) {
  const qty = state.cartQty[p.id] || p.cartCount || 0;
  return `
    <article class="card">
      ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=noimg>${esc((p.name || 'B')[0])}</div>'">`
        : `<div class="noimg">${esc((p.name || 'B')[0])}</div>`}
      <div class="name">${esc(p.name)}</div>
      <div class="pack">${esc(p.packDesc || p.weight || '')}</div>
      ${p.offerText ? `<div class="off">${esc(p.offerText)}</div>` : ''}
      <div class="price-row">
        <span class="price">${money(p.price)}</span>
        ${p.mrp && Number(p.mrp) > Number(p.price) ? `<span class="mrp">${money(p.mrp)}</span>` : ''}
        ${p.discountText ? `<span class="off">${esc(p.discountText)}</span>` : ''}
      </div>
      ${p.available === false
        ? `<div class="muted">${esc(p.availabilityLabel || 'Out of stock')}</div>`
        : qty > 0
          ? `<span class="qty"><button data-dec="${esc(p.id)}" aria-label="Decrease">−</button>${qty}<button data-inc="${esc(p.id)}" aria-label="Increase">+</button></span>`
          : `<button class="add-btn" data-add="${esc(p.id)}">ADD</button>`}
    </article>`;
}

function bindProductButtons(root = app) {
  root.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => changeQty(b.dataset.add, 'add')));
  root.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => changeQty(b.dataset.inc, 'add')));
  root.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => changeQty(b.dataset.dec, 'dec')));
}

async function changeQty(prodId, kind) {
  try {
    const cart = await api(kind === 'add' ? '/api/cart/add' : '/api/cart/decrement', {
      method: 'POST', body: { prodId: Number(prodId) || prodId, qty: 1 },
    });
    applyCart(cart);
    toast(kind === 'add' ? 'Added to cart' : 'Updated cart');
    render();
  } catch (err) {
    toast(err.message);
  }
}

function applyCart(cart) {
  state.cart = cart;
  state.cartQty = {};
  for (const item of cart.items || []) state.cartQty[item.id] = item.quantity;
}

// ---------- screens ----------

async function loadHome() {
  state.loading = true; render();
  try {
    if (!state.me) state.me = await api('/api/me');
    if (!state.me.bootstrapped) {
      const boot = await api('/api/bootstrap', { method: 'POST', body: {} });
      state.header = boot.header;
      state.me.bootstrapped = true;
    }
    state.home = await api('/api/home');
  } catch (err) {
    state.home = { sections: [], error: err.message };
  }
  state.loading = false; render();
}

function homeScreen() {
  if (state.loading && !state.home) return `${headerHtml()}<div class="hero"><h2>Groceries, delivered fast</h2><p>Loading your store…</p></div><h2 class="section">For you</h2>${skeletonGrid()}`;
  const sections = state.home?.sections || [];
  const withProducts = sections.filter((s) => s.products?.length);
  if (!withProducts.length) {
    return `${headerHtml()}
      <div class="hero"><h2>Groceries, delivered fast</h2>
      <p>Fresh picks, daily essentials and more — priced exactly as the store sends them.</p></div>
      ${emptyState('🧺', 'Your store is getting ready',
        state.home?.error || 'Products will appear here once your delivery location is set.',
        state.me?.loggedIn ? 'Select address' : 'Log in', 'home-cta')}`;
  }
  return `${headerHtml()}
    <div class="hero"><h2>Groceries, delivered fast</h2>
    <p>Fresh picks, daily essentials and more — priced exactly as the store sends them.</p></div>
    ${withProducts.map((section) => `
      <h2 class="section">${esc(section.title || 'Recommended')}</h2>
      <div class="grid">${section.products.map(productCard).join('')}</div>`).join('')}`;
}

function searchScreen() {
  const results = state.searchResults;
  return `${headerHtml()}
    <label class="f-label" for="search-input">Search products</label>
    <input class="field" id="search-input" type="search" placeholder="Try milk, atta, eggs…"
      value="${esc(state.searchTerm)}" autocomplete="off">
    <div id="suggest" style="margin-top:12px"></div>
    ${state.loading ? skeletonGrid()
      : results == null ? emptyState('⌕', 'Search the store', 'Results come straight from the store, in the order it sends them.')
      : !results.length ? emptyState('🧺', 'No matches found', 'Try a different search term.')
      : `<h2 class="section">Results</h2><div class="grid">${results.map(productCard).join('')}</div>`}`;
}

let searchDebounce = null;
function bindSearch() {
  const input = document.getElementById('search-input');
  if (!input) return;
  input.focus();
  input.addEventListener('input', () => {
    state.searchTerm = input.value;
    clearTimeout(searchDebounce);
    // Debounced: typing prefixes are upstream budget, never fire per keystroke.
    searchDebounce = setTimeout(async () => {
      const term = state.searchTerm.trim();
      if (term.length < 2) { state.searchResults = null; render(); return; }
      state.loading = true; render();
      try {
        const data = await api(`/api/search?q=${encodeURIComponent(term)}`);
        const list = data?.products || data?.response?.products || data?.data?.products || [];
        state.searchResults = list.map((p) => ({
          id: p.id ?? p.sku, name: p.desc || p.p_desc || '', packDesc: p.pack_desc || '',
          price: p.pricing?.discount?.prim_price?.sp ?? p.sale_price ?? null,
          mrp: p.pricing?.discount?.mrp ?? p.mrp ?? null,
          discountText: p.pricing?.discount?.d_text || '',
          imageUrl: p.p_img_url || '', available: p.availability?.avail_status !== 'OUT_OF_STOCK',
          availabilityLabel: p.availability?.label || '', cartCount: p.cart_count || 0,
        }));
      } catch (err) {
        state.searchResults = [];
        toast(err.message);
      }
      state.loading = false; render();
    }, 450);
  });
}

function cartScreen() {
  const cart = state.cart;
  if (state.loading && !cart) return `${headerHtml()}<h2 class="section">Your cart</h2>${skeletonGrid()}`;
  if (!cart?.items?.length) {
    return `${headerHtml()}<h2 class="section">Your cart</h2>
      ${emptyState('🛒', 'Your cart is empty', 'Add groceries from the home screen and they will show up here.', 'Browse products', 'cart-browse')}`;
  }
  return `${headerHtml()}<h2 class="section">Your cart</h2>
    <div class="panel">
      ${cart.items.map((item) => `
        <div class="line-item">
          ${item.imageUrl ? `<img src="${esc(item.imageUrl)}" alt="">` : `<div class="noimg">${esc((item.name || 'B')[0])}</div>`}
          <div class="meta">
            <div class="name">${esc(item.name)}</div>
            <div class="muted">${esc(item.packDesc || '')}</div>
            ${item.promoInfo ? `<div class="off">${esc(item.promoInfo)}</div>` : ''}
            <div class="price-row"><span class="price">${money(item.price)}</span>
            ${item.mrp && Number(item.mrp) > Number(item.price) ? `<span class="mrp">${money(item.mrp)}</span>` : ''}</div>
          </div>
          <span class="qty"><button data-dec="${esc(item.id)}">−</button>${item.quantity}<button data-inc="${esc(item.id)}">+</button></span>
        </div>`).join('')}
    </div>
    <div class="panel">
      <div class="row"><span>Items</span><span>${cart.numItems}</span></div>
      ${cart.savings ? `<div class="row"><span>You save</span><span class="save">${money(cart.savings)}</span></div>` : ''}
      ${cart.saleMessage ? `<div class="row"><span class="muted">${esc(cart.saleMessage)}</span></div>` : ''}
      <div class="row total"><span>To pay</span><span>${money(cart.total)}</span></div>
    </div>
    <button class="cta" id="to-checkout">Proceed to checkout</button>`;
}

function checkoutScreen() {
  const cart = state.cart;
  const po = state.potentialOrder;
  const slots = state.header?.next_available_slots || state.header?.response?.next_available_slots || [];
  const addresses = state.addresses?.addresses || state.addresses?.response?.addresses || [];
  return `${headerHtml()}<h2 class="section">Checkout</h2>
    <div class="panel">
      <strong>Delivery address</strong>
      ${addresses.length ? addresses.map((a) => `
        <div class="row"><span>${esc(a.nick || a.area || '')} ${esc(a.pin || a.pincode || '')}</span>
        <button class="add-btn" data-address="${esc(a.id)}">${String(a.id) === String(state.me?.addressId) ? 'Selected' : 'Select'}</button></div>`).join('')
        : '<p class="muted">Add or select an address from your account.</p>'}
    </div>
    <div class="panel">
      <strong>Delivery slot</strong>
      ${slots.length ? `<div class="slot-grid">${slots.map((s, i) => `
        <button class="slot ${state.selectedSlot === i ? 'on' : ''}" data-slot="${i}">
          ${esc(s.slot_date || '')}<br>${esc(s.slot || s.eta_time || '')}</button>`).join('')}</div>`
        : '<p class="muted">Available slots will appear here from the store.</p>'}
    </div>
    <div class="panel">
      <strong>Voucher</strong>
      <div style="display:flex;gap:8px">
        <input class="field" id="voucher-code" placeholder="Enter voucher code" style="flex:1">
        <button class="add-btn" id="apply-voucher" style="margin-top:8px">Apply</button>
      </div>
      <p class="muted">Only vouchers the store accepts will reduce your bill.</p>
    </div>
    <div class="panel">
      <strong>Payment</strong>
      <div class="row"><span>Cash on Delivery</span><span class="status-pill">Pay at your door</span></div>
      <p class="muted">Online payment options will appear when the store confirms them for your order.</p>
      ${cart ? `<div class="row total"><span>To pay</span><span>${money(cart.total)}</span></div>` : ''}
      ${po?.response?.po_validity_message ? `<p class="muted">${esc(po.response.po_validity_message)}</p>` : ''}
    </div>
    <button class="cta" id="place-order" ${cart?.items?.length ? '' : 'disabled'}>Place order · Cash on Delivery</button>`;
}

function ordersScreen() {
  const orders = state.orders?.orders || state.orders?.response?.orders || state.orders?.data || [];
  if (state.loading && !state.orders) return `${headerHtml()}<h2 class="section">Your orders</h2>${skeletonGrid()}`;
  if (!Array.isArray(orders) || !orders.length) {
    return `${headerHtml()}<h2 class="section">Your orders</h2>
      ${emptyState('▤', 'No orders yet', state.me?.loggedIn ? 'Your orders will appear here.' : 'Log in to see your orders.', state.me?.loggedIn ? 'Browse products' : 'Log in', 'orders-cta')}`;
  }
  return `${headerHtml()}<h2 class="section">Your orders</h2>
    ${orders.map((o) => `
      <button class="order-card" data-order="${esc(o.id ?? o.order_id)}">
        <div class="row"><strong>Order ${esc(o.order_number || o.id || '')}</strong>
        <span class="status-pill">${esc(o.display_status || o.status || '')}</span></div>
        <div class="muted">${esc(o.slot_date || '')} ${esc(o.slot_from_time || '')}</div>
        <div class="row"><span>Total</span><strong>${money(o.order_value ?? o.final_total)}</strong></div>
      </button>`).join('')}`;
}

function orderDetailScreen() {
  const o = state.order;
  const eta = state.eta;
  if (!o) return `${headerHtml()}<h2 class="section">Order</h2>${skeletonGrid()}`;
  return `${headerHtml()}<h2 class="section">Order ${esc(o.orderNumber || o.id || '')}</h2>
    <div class="panel">
      <span class="status-pill">${esc(o.status || 'Confirmed')}</span>
      ${eta?.etaMins != null ? `<p><strong>Arriving in about ${esc(eta.etaMins)} mins</strong></p>` : o.eta ? `<p><strong>${esc(o.eta)}</strong></p>` : ''}
      ${eta?.rider ? `<div class="map-box">Your delivery partner is on the way${eta.rider.name ? ` · ${esc(eta.rider.name)}` : ''}</div>` : ''}
      <div class="progress"><i style="width:${o.canTrack ? 60 : 100}%"></i></div>
      <p class="muted">Payment: ${esc(o.paymentMethod || 'Cash on Delivery')} ${o.paymentStatus ? `· ${esc(o.paymentStatus)}` : ''}</p>
    </div>
    <div class="panel">
      ${o.items.map((item) => `
        <div class="line-item"><div class="meta">
          <div class="name">${esc(item.name)}</div>
          <div class="muted">Qty ${esc(item.quantity)}</div>
        </div><strong>${money(item.price)}</strong></div>`).join('')}
    </div>
    ${o.bill ? `<div class="panel">
      ${o.bill.lines.map((line) => `<div class="row"><span>${esc(line.label)}</span><span>${money(line.amount)}</span></div>`).join('')}
      <div class="row total"><span>Total</span><span>${money(o.bill.finalTotal)}</span></div>
    </div>` : ''}
    ${o.canCancel ? '<button class="cta secondary" id="cancel-order">Cancel order</button>' : ''}
    <button class="cta secondary" id="back-orders">Back to orders</button>`;
}

function accountScreen() {
  if (!state.me?.loggedIn) return loginScreen();
  const m = state.me.member || {};
  return `${headerHtml()}<h2 class="section">Account</h2>
    <div class="panel">
      <div class="row"><span>Name</span><strong>${esc(`${m.firstName || ''} ${m.lastName || ''}`.trim() || '—')}</strong></div>
      <div class="row"><span>Mobile</span><strong>${esc(m.mobileMasked || '—')}</strong></div>
      ${m.email ? `<div class="row"><span>Email</span><strong>${esc(m.email)}</strong></div>` : ''}
    </div>
    <button class="cta secondary" id="go-addresses">My addresses</button>
    <button class="cta secondary" id="go-orders">My orders</button>
    <button class="cta" id="logout">Log out</button>`;
}

function loginScreen() {
  const { step, mobile } = state.login;
  return `${headerHtml()}
    <div class="hero"><h2>Welcome to BIGULTRA</h2>
    <p>Log in with your mobile number to order groceries at store prices.</p></div>
    <div class="panel">
      ${step === 'mobile' ? `
        <label class="f-label" for="mobile">Mobile number</label>
        <input class="field" id="mobile" type="tel" inputmode="numeric" maxlength="10"
          placeholder="10-digit mobile number" value="${esc(mobile)}" autocomplete="tel">
        <button class="cta" id="send-otp">Send OTP</button>`
      : `
        <p class="muted">OTP sent to ••••••${esc(mobile.slice(-4))}</p>
        <label class="f-label" for="otp">Enter OTP</label>
        <input class="field" id="otp" type="tel" inputmode="numeric" maxlength="6"
          placeholder="OTP" autocomplete="one-time-code">
        <button class="cta" id="verify-otp">Verify and log in</button>
        <button class="cta secondary" id="resend-otp">Resend OTP</button>`}
    </div>`;
}

function addressesScreen() {
  const addresses = state.addresses?.addresses || state.addresses?.response?.addresses || [];
  return `${headerHtml()}<h2 class="section">My addresses</h2>
    ${addresses.length ? addresses.map((a) => `
      <div class="panel">
        <strong>${esc(a.nick || 'Address')}</strong>
        <p class="muted">${esc([a.address_1, a.address_2, a.area, a.city_name, a.pin].filter(Boolean).join(', '))}</p>
        <button class="add-btn" data-address="${esc(a.id)}">${String(a.id) === String(state.me?.addressId) ? 'Selected' : 'Deliver here'}</button>
      </div>`).join('')
      : emptyState('⌂', 'No saved addresses', 'Addresses saved on your account will appear here.')}
    <div class="panel">
      <strong>Add a new address</strong>
      <label class="f-label" for="addr-house">House / flat</label>
      <input class="field" id="addr-house" placeholder="House no, floor, building">
      <label class="f-label" for="addr-area">Area</label>
      <input class="field" id="addr-area" placeholder="Area, street, landmark">
      <label class="f-label" for="addr-pin">Pincode</label>
      <input class="field" id="addr-pin" type="tel" inputmode="numeric" maxlength="6" placeholder="6-digit pincode">
      <button class="cta" id="add-address">Save address</button>
    </div>`;
}

function successScreen(order) {
  return `<div class="success-wrap">
    <div class="success-ring">✓</div>
    <h2>Order placed</h2>
    <p class="muted">${order?.order_number ? `Order ${esc(order.order_number)} · ` : ''}Pay in cash when your groceries arrive.</p>
    <button class="cta" id="success-orders">Track your order</button>
    <button class="cta secondary" id="success-home">Continue shopping</button>
  </div>`;
}

// ---------- routing / render ----------

let successOrder = null;

function render() {
  renderNav();
  const screens = {
    home: homeScreen, search: searchScreen, cart: cartScreen,
    checkout: checkoutScreen, orders: ordersScreen, order: orderDetailScreen,
    account: accountScreen, addresses: addressesScreen,
    success: () => successScreen(successOrder),
  };
  app.innerHTML = (screens[state.route] || homeScreen)();
  bindHeader();
  bindProductButtons();
  bindSearch();
  bindScreenActions();
  window.scrollTo(0, 0);
}

async function go(route) {
  state.route = route;
  render();
  try {
    if (!state.me) state.me = await api('/api/me');
    if (route === 'home' && !state.home) await loadHome();
    if (route === 'cart' || route === 'checkout') {
      state.loading = true; render();
      state.cart = await api('/api/cart').catch(() => state.cart);
      if (route === 'checkout') {
        state.addresses = await api('/api/addresses').catch(() => state.addresses);
        if (!state.header) state.header = await api('/api/header').catch(() => null);
      }
      state.loading = false; render();
    }
    if (route === 'orders' && state.me.loggedIn) {
      state.loading = true; render();
      state.orders = await api('/api/orders').catch(() => ({ orders: [] }));
      state.loading = false; render();
    }
    if (route === 'addresses' && state.me.loggedIn) {
      state.addresses = await api('/api/addresses').catch(() => ({ addresses: [] }));
      render();
    }
  } catch (err) {
    toast(err.message);
  }
}

function bindScreenActions() {
  const on = (id, fn) => document.getElementById(id)?.addEventListener('click', fn);
  on('home-cta', () => go(state.me?.loggedIn ? 'addresses' : 'account'));
  on('cart-browse', () => go('home'));
  on('orders-cta', () => go(state.me?.loggedIn ? 'home' : 'account'));
  on('to-checkout', () => go('checkout'));
  on('go-addresses', () => go('addresses'));
  on('go-orders', () => go('orders'));
  on('back-orders', () => go('orders'));
  on('success-orders', () => go('orders'));
  on('success-home', () => go('home'));

  app.querySelectorAll('[data-address]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api('/api/addresses/select', { method: 'POST', body: { addressId: b.dataset.address } });
      state.me.addressId = b.dataset.address;
      state.home = null;
      toast('Delivery address updated');
      render();
    } catch (err) { toast(err.message); }
  }));
  app.querySelectorAll('[data-slot]').forEach((b) => b.addEventListener('click', () => {
    state.selectedSlot = Number(b.dataset.slot);
    render();
  }));
  app.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', async () => {
    state.route = 'order'; state.order = null; render();
    try {
      state.order = await api(`/api/order?id=${encodeURIComponent(b.dataset.order)}`);
      state.eta = await api(`/api/order/eta?id=${encodeURIComponent(b.dataset.order)}`).catch(() => null);
    } catch (err) { toast(err.message); }
    render();
  }));

  on('apply-voucher', async () => {
    const code = document.getElementById('voucher-code')?.value.trim();
    if (!code) return toast('Enter a voucher code first.');
    try {
      await api('/api/vouchers/apply', { method: 'POST', body: { code } });
      state.cart = await api('/api/cart').catch(() => state.cart);
      toast('Voucher applied. Check your bill.');
      render();
    } catch (err) { toast('This voucher could not be applied.'); }
  });

  on('place-order', async () => {
    const btn = document.getElementById('place-order');
    btn.disabled = true; btn.textContent = 'Placing your order…';
    try {
      const po = await api('/api/checkout/potential-order', { method: 'POST', body: {} });
      state.potentialOrder = po;
      const poId = po?.response?.p_order_id || po?.p_order_id;
      if (!poId) throw new Error('Could not confirm your cart with the store. Please review and try again.');
      const result = await api('/api/checkout/cod', { method: 'POST', body: { potentialOrderId: poId } });
      successOrder = result.orders?.[0] || null;
      state.cart = null; state.cartQty = {}; state.orders = null;
      state.route = 'success';
      render();
    } catch (err) {
      toast(err.message);
      btn.disabled = false; btn.textContent = 'Place order · Cash on Delivery';
    }
  });

  on('cancel-order', async () => {
    try {
      await api('/api/order/cancel', { method: 'POST', body: { orderId: state.order.id } });
      toast('Cancellation requested');
      go('orders');
    } catch (err) { toast(err.message); }
  });

  on('send-otp', async () => {
    const mobile = document.getElementById('mobile')?.value.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(mobile || '')) return toast('Enter a valid 10-digit mobile number.');
    try {
      const data = await api('/api/login/otp', { method: 'POST', body: { mobile } });
      state.login = { mobile, refId: data.refId, step: 'otp' };
      toast('OTP sent');
      render();
    } catch (err) { toast(err.message); }
  });
  on('resend-otp', async () => {
    try {
      const data = await api('/api/login/resend', { method: 'POST', body: { mobile: state.login.mobile, refId: state.login.refId } });
      state.login.refId = data.refId || state.login.refId;
      toast('OTP sent again');
    } catch (err) { toast(err.message); }
  });
  on('verify-otp', async () => {
    const otp = document.getElementById('otp')?.value.replace(/\D/g, '');
    try {
      await api('/api/login/verify', { method: 'POST', body: { mobile: state.login.mobile, otp, refId: state.login.refId } });
      state.me = await api('/api/me');
      state.home = null;
      toast('Welcome to BIGULTRA');
      go('home');
    } catch (err) { toast(err.message); }
  });
  on('logout', async () => {
    await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    state.me = { loggedIn: false };
    state.cart = null; state.orders = null; state.home = null;
    go('home');
  });
  on('add-address', async () => {
    const house = document.getElementById('addr-house')?.value.trim();
    const area = document.getElementById('addr-area')?.value.trim();
    const pin = document.getElementById('addr-pin')?.value.trim();
    if (!house || !pin) return toast('Please fill house and pincode.');
    try {
      await api('/api/addresses', {
        method: 'POST',
        body: { address_1: house, area, pincode: pin, city_id: state.me?.cityId || '1' },
      });
      toast('Address saved');
      go('addresses');
    } catch (err) { toast(err.message); }
  });
}

// Exposed for visual QA / tests only; no user data or secrets here.
window.__BU__ = { state, render, go, applyCart };

render();
loadHome();
