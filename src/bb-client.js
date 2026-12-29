// BigBasket client — implements the APK endpoint contract map exactly.
// Source: ~/workspace/projects/bigbasket-apk/ENDPOINT-MAP.md (BB 8.48.0,
// static investigation). Fields marked NEEDS-LIVE-CAPTURE were built in
// Flutter/Dart and are not traced; they are flagged, never silently invented
// as proven. No live call is made by tests (fetch is injectable).
import { randomUUID } from 'node:crypto';
import { maskMobile } from './session-store.js';

export const BB_BASE = 'https://www.bigbasket.com';
export const APP_VERSION = '8.48.0';
export const APP_VERSION_CODE = '25120310';
export const CLIENT_STATIC_VERSION = '109';

export class UpstreamError extends Error {
  constructor(kind, status = 0) {
    super(kind);
    this.kind = kind; // rate_limited | session_expired | upstream | network
    this.status = status;
  }
}

// ---------- header / cookie stack (ENDPOINT-MAP §1.2–1.3, observed) ----------

export function buildCookieHeader(session) {
  // APK parity: interceptor starts `_bb_source="app";` then appends
  // `_bb_vid="..."` directly, hub/city cookies with `; ` separators.
  let header = '_bb_source="app";';
  const seen = new Set(['_bb_source']);
  if (session.visitorId) { header += `_bb_vid="${session.visitorId}"`; seen.add('_bb_vid'); }
  for (const [name, value] of Object.entries(session.cookies || {})) {
    if (seen.has(name) || value === '' || value == null) continue;
    header += `; ${name}="${value}"`;
    seen.add(name);
  }
  if (session.authToken && !seen.has('BBAUTHTOKEN')) header += `;BBAUTHTOKEN="${session.authToken}"`;
  if (session.mid && !seen.has('_bb_mid')) header += `;_bb_mid="${session.mid}"`;
  return header;
}

const GZIP_URL_HINTS = ['ui-svc', 'page/dynamic/', 'product/list/', 'pd/v1/detail/', 'product-svc/', 'listing-svc/', 'pd-svc/v1', 'basket/detail'];

export function buildHeaders(session, { path = '', postCheckout = false, extra = {} } = {}) {
  const headers = {
    'user-agent': `BB Android/v${APP_VERSION}/os 14`,
    cookie: buildCookieHeader(session),
    'x-csurftoken': session.csrfToken || '',
    'x-channel': 'BB-Android',
    'x-entry-context': session.entryContext || 'bb-b2c',
    'x-entry-context-id': String(
      postCheckout && session.postCheckoutEcId ? session.postCheckoutEcId : session.entryContextId || '100',
    ),
    'x-tracker': randomUUID(),
    'x-tcp-platform': 'native',
    'x-tcp-device-version': `android_${APP_VERSION}_${APP_VERSION_CODE}`,
    'common-client-static-version': CLIENT_STATIC_VERSION,
    'x-device-id': session.deviceId || '',
    'x-device-model': `${session.deviceMake || 'BIGULTRA'} ${session.deviceModel || 'Web'}`,
    'x-is-debug': 'false',
    'x-integrated-fc-door-visible': 'true',
    'x-pharma': 'true',
    // Interceptor forces Content-Type: application/json on every request;
    // form posts override it in request() (Retrofit form body type).
    'content-type': 'application/json',
    ...extra,
  };
  if (session.bucketId != null && session.bucketId !== -1) headers['x-bucket-id'] = String(session.bucketId);
  if (GZIP_URL_HINTS.some((hint) => path.includes(hint))) headers['accept-encoding'] = 'gzip';
  return headers;
}

// Harvest every Set-Cookie exactly like ApiResponseInterceptor /
// APIBridgeUtils.saveResponseHeaders: non-empty stored, empty deletes,
// csurftoken/BBAUTHTOKEN/_bb_mid/_bb_vid special-cased into prefs.
export function harvestSetCookies(session, setCookieHeaders = []) {
  for (const line of setCookieHeaders) {
    const first = String(line).split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    let value = first.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (!value) {
      delete session.cookies[name];
      if (name === 'csurftoken') session.csrfToken = '';
      if (name === 'BBAUTHTOKEN') session.authToken = '';
      if (name === '_bb_mid') session.mid = '';
      continue;
    }
    session.cookies[name] = value;
    if (name === 'csurftoken') session.csrfToken = value;
    if (name === 'BBAUTHTOKEN') session.authToken = value;
    if (name === '_bb_mid') session.mid = value;
    if (name === '_bb_vid') session.visitorId = value;
    if (name === '_bb_aid') session.addressId = value;
    if (name === '_bb_cid') session.cityId = value;
  }
  return session;
}

// ---------- parsers: server fields verbatim, no invented labels/prices ----------

export function parseProduct(raw, baseImgUrl = '') {
  if (!raw || typeof raw !== 'object') return null;
  const pricing = raw.pricing?.discount || {};
  const prim = pricing.prim_price || {};
  const sec = pricing.sec_price || {};
  const avail = raw.availability || {};
  const img = Array.isArray(raw.images) ? raw.images[0] : raw.images;
  const rel = img?.m || img?.ms || img?.s || img?.l || '';
  const base = raw.base_img_url || baseImgUrl || '';
  return {
    id: raw.id ?? raw.sku ?? null,
    name: raw.desc || raw.p_desc || '',
    brand: raw.brand?.name || raw.p_brand || '',
    packDesc: raw.pack_desc || '',
    weight: raw.w || '',
    imageUrl: rel ? (rel.startsWith('http') ? rel : `${base}${rel}`) : raw.p_img_url || '',
    mrp: pricing.mrp ?? raw.mrp ?? null,
    price: prim.sp ?? sec.sp ?? raw.sale_price ?? null,
    discountText: pricing.d_text || '',
    offerText: pricing.offer_entry_text || raw.promo_info || '',
    available: avail.avail_status ? avail.avail_status === 'AVAILABLE' : raw.store_availability !== false,
    availabilityLabel: avail.label || '',
    cartCount: raw.cart_count ?? 0,
    rating: raw.rating_info?.avg_rating ?? null,
    ratingCount: raw.rating_info?.rating_count ?? null,
  };
}

export function parseHomePage(payload) {
  const screens = payload?.screens || payload?.response?.screens || [];
  const sections = [];
  for (const screen of screens) {
    for (const section of screen.section_info?.sections || []) {
      sections.push({
        id: section.id ?? section.sec_id ?? null,
        title: section.title || section.name || '',
        type: section.type || section.sec_type || '',
        sourceUrl: section.source?.url || section.url || '',
        sourceParams: section.source?.param || section.param || null,
        products: (section.products || section.items || []).map((p) => parseProduct(p, screen.base_img_url)).filter(Boolean),
      });
    }
  }
  return { sections, sessionData: payload?.session_data || null };
}

export function parseCartSummary(payload) {
  const r = payload?.response || payload || {};
  const summary = r.c_summary || r.cart_summary || r;
  const items = (r.line_items || summary.line_items || []).map((item) => ({
    id: item.sku ?? item.id ?? null,
    name: item.p_desc || item.desc || '',
    brand: item.p_brand || '',
    packDesc: item.pack_desc || '',
    quantity: item.total_q ?? item.quantity ?? 0,
    price: item.sale_price ?? null,
    mrp: item.mrp ?? null,
    saving: item.saving ?? null,
    imageUrl: item.p_img_url || '',
    promoInfo: item.promo_info || '',
  }));
  // Bill lines come from server fields only; client never totals.
  return {
    items,
    total: summary.total ?? r.total ?? null,
    savings: summary.savings ?? r.savings ?? null,
    numItems: summary.num_items ?? r.num_items ?? items.reduce((n, i) => n + (i.quantity || 0), 0),
    saleMessage: summary.sale_msg || r.sale_msg || '',
    allowed: payload?.allowed ?? true,
    errorType: payload?.error_type || '',
    productMessage: payload?.productMessage || '',
  };
}

export function parseBill(orderDetails) {
  if (!orderDetails || typeof orderDetails !== 'object') return null;
  const lines = [];
  const push = (label, amount) => { if (amount != null && amount !== 0) lines.push({ label, amount }); };
  push('Subtotal', orderDetails.sub_total);
  push('Delivery charge', orderDetails.delivery_charge);
  if (orderDetails.delivery_charge_discount) push('Delivery discount', -Math.abs(orderDetails.delivery_charge_discount));
  for (const charge of orderDetails.charges || []) {
    if (charge?.label || charge?.name) push(charge.label || charge.name, charge.amount ?? charge.value);
  }
  if (orderDetails.voucher_amount) push(orderDetails.voucher_code ? `Voucher ${orderDetails.voucher_code}` : 'Voucher', -Math.abs(orderDetails.voucher_amount));
  if (orderDetails.savings) push('Total savings', -Math.abs(orderDetails.savings));
  return {
    lines,
    finalTotal: orderDetails.final_total ?? orderDetails.actual_total ?? null,
    totalItems: orderDetails.total_items ?? null,
  };
}

export function parseOrderDetail(payload) {
  const r = payload?.response || payload?.data || payload || {};
  return {
    id: r.id ?? r.order_id ?? null,
    orderNumber: r.order_number || '',
    status: r.display_status || r.status || '',
    eta: r.eta || r.order_eta || '',
    items: (r.items || []).map((i) => ({
      id: i.sku_id ?? i.sku ?? null,
      name: i.desc || i.p_desc || '',
      quantity: i.quantity ?? i.total_q ?? 0,
      price: i.sale_price ?? null,
      mrp: i.mrp ?? null,
    })),
    bill: parseBill(r),
    paymentMethod: r.payment_method || '',
    paymentStatus: r.payment_status || '',
    canCancel: Boolean(r.can_cancel),
    canPay: Boolean(r.can_pay),
    canTrack: Boolean(r.can_track_order),
    invoiceUrl: r.invoice_url || '',
  };
}

export function parseEta(payload) {
  const r = payload?.response || payload?.data || payload || {};
  return {
    etaMins: r.order_eta_in_mins ?? null,
    rider: r.current_rider_latitude != null
      ? { lat: r.current_rider_latitude, lng: r.current_rider_longitude, image: r.rider_image || '', name: r.cee_name || '' }
      : null,
    destination: r.destination_latitude != null ? { lat: r.destination_latitude, lng: r.destination_longitude } : null,
    store: r.store_latitude != null ? { lat: r.store_latitude, lng: r.store_longitude } : null,
    showLiveLocation: Boolean(r.show_live_location_updates_on_map),
    pollIntervalSecs: r.order_eta_polling_interval_in_secs ?? null,
    // No rider phone field exists in the traced model; contact is via
    // initiate-cee-call on the server side. Never invent a number.
    riderPhone: null,
  };
}

// ---------- client ----------

export class BigBasketClient {
  constructor({ fetchImpl = fetch, store, counters, cooldown } = {}) {
    this.fetch = fetchImpl;
    this.store = store;
    this.counters = counters || { upstream: 0, rateLimited: 0, deduped: 0, cacheHits: 0 };
    this.cooldown = cooldown || { until: 0, backoffMs: 0 };
    this.inflight = new Map();
  }

  async request(session, { method = 'GET', path, query, body, form, postCheckout = false, extraHeaders = {}, cacheKey = null, cacheTtlMs = 0 }) {
    const url = new URL(path.startsWith('http') ? path : `${BB_BASE}${path}`);
    for (const [k, v] of Object.entries(query || {})) {
      if (v != null && v !== '') url.searchParams.set(k, String(v));
    }
    const dedupeKey = `${session.ownerId}|${method}|${url.pathname}${url.search}|${body ? JSON.stringify(body) : form ? JSON.stringify(form) : ''}`;
    if (method === 'GET' && this.inflight.has(dedupeKey)) {
      this.counters.deduped += 1;
      return this.inflight.get(dedupeKey);
    }
    const run = (async () => {
      if (Date.now() < this.cooldown.until) {
        // Shared upstream budget: serve last-good, never an empty zero.
        const last = cacheKey ? session.lastGood[cacheKey] : null;
        if (last) { this.counters.cacheHits += 1; return { ...last.payload, _stale: true }; }
        throw new UpstreamError('rate_limited', 429);
      }
      const headers = buildHeaders(session, { path: url.pathname, postCheckout, extra: extraHeaders });
      let payloadBody;
      if (form) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
        payloadBody = new URLSearchParams(
          Object.entries(form).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]),
        ).toString();
      } else if (body !== undefined) {
        headers['content-type'] = 'application/json';
        payloadBody = JSON.stringify(body);
      }
      this.counters.upstream += 1;
      let res;
      try {
        res = await this.fetch(url.toString(), { method, headers, body: payloadBody, redirect: 'manual' });
      } catch {
        throw new UpstreamError('network');
      }
      const setCookies = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);
      if (setCookies.length) {
        harvestSetCookies(session, setCookies);
        if (this.store) await this.store.save(session);
      }
      if (res.status === 429) {
        this.counters.rateLimited += 1;
        this.cooldown.backoffMs = Math.min((this.cooldown.backoffMs || 5000) * 2, 120000);
        this.cooldown.until = Date.now() + this.cooldown.backoffMs;
        const last = cacheKey ? session.lastGood[cacheKey] : null;
        if (last) { this.counters.cacheHits += 1; return { ...last.payload, _stale: true }; }
        throw new UpstreamError('rate_limited', 429);
      }
      if (res.status === 401) throw new UpstreamError('session_expired', 401);
      let data = null;
      const text = await res.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!res.ok) throw new UpstreamError('upstream', res.status);
      this.cooldown.backoffMs = 0;
      if (cacheKey && cacheTtlMs > 0) {
        session.lastGood[cacheKey] = { at: Date.now(), payload: data };
        if (this.store) await this.store.save(session);
      }
      return data;
    })();
    if (method === 'GET') {
      this.inflight.set(dedupeKey, run);
      run.finally(() => this.inflight.delete(dedupeKey)).catch(() => {});
    }
    return run;
  }

  // Bootstrap §2: app-data -> register/device -> header -> home.
  async bootstrap(session, { cityId } = {}) {
    const appData = await this.request(session, {
      path: '/ui-svc/v1/app-data',
      query: { os_name: 'android', app_version: APP_VERSION },
    }).catch(() => null);
    const bucketId = appData?.bucketId ?? appData?.response?.bucketId ?? appData?.data?.bucketId;
    if (bucketId != null) session.bucketId = bucketId;
    if (cityId) session.cityId = String(cityId);
    const registered = await this.request(session, {
      method: 'POST',
      path: '/mapi/v4.2.0/register/device/',
      form: {
        imei: ' ',
        device_id: session.deviceId,
        city_id: session.cityId,
        properties: JSON.stringify({
          platform: 'java', os_name: 'android', os_version: '14',
          app_version: APP_VERSION, device_make: session.deviceMake,
          device_model: session.deviceModel, screen_resolution: '1080X2400', screen_dpi: '420',
        }),
      },
    });
    const visitorId = registered?.visitorId || registered?.response?.visitorId || registered?.visitor_id;
    if (visitorId) session.visitorId = String(visitorId);
    const header = await this.headerState(session);
    session.bootstrappedAt = new Date().toISOString();
    if (this.store) await this.store.save(session);
    return { appData, header };
  }

  headerState(session) {
    return this.request(session, {
      path: '/ui-svc/v2/header/',
      query: {
        send_door_info: 'true', send_pseudo_door: 'true',
        send_order_restriction_enabled_door: 'true', 'enable-pharma-door': 'true',
        include_new_frequencies: 'true',
      },
      cacheKey: `header:${session.addressId || 'none'}`,
      cacheTtlMs: 60000,
    });
  }

  cities(session) {
    return this.request(session, { path: '/mapi/v4.2.0/cities/', cacheKey: 'cities', cacheTtlMs: 3600000 });
  }

  updateCity(session, cityId) {
    return this.request(session, {
      method: 'POST', path: '/mapi/v4.2.0/update-city/',
      form: { city_id: cityId, app_version: APP_VERSION },
    });
  }

  home(session) {
    return this.request(session, {
      path: '/ui-svc/v1/page/dynamic',
      query: {
        type: 'hp', slug: 'hp', device_type: 'android',
        client_static_version: CLIENT_STATIC_VERSION, city_id: session.cityId,
      },
      cacheKey: `home:${session.cityId}:${session.addressId || 'none'}`,
      cacheTtlMs: 120000,
    }).then(parseHomePage);
  }

  // Search params: public-repo shape evidence (MIT sources, see README
  // attribution), not yet live-proven on our account. No city_id: store
  // context travels in cookies/entry-context, not the query.
  search(session, term, page = 1) {
    return this.request(session, {
      path: '/listing-svc/v2/products',
      query: { type: 'ps', slug: term, page },
    });
  }

  termCompletion(session, term) {
    return this.request(session, {
      path: '/listing-svc/v1/product/term-completion',
      query: { term },
    });
  }

  productDetail(session, id) {
    const loggedIn = Boolean(session.authToken);
    return this.request(session, {
      method: 'POST',
      path: loggedIn ? '/pd-svc/v1/member/gql/' : '/pd-svc/v1/visitor/gql/',
      body: {
        query: 'query ProductQuery($id:Int64!){getProducts(ids:[$id]){id desc pack_desc w absolute_url cart_count brand{name slug url} category{tlc{name slug id} mlc{name slug id} llc{name slug id}} images{s m} base_img_url availability{avail_status label display_mrp display_sp not_for_sale button show_express} pricing{discount{mrp d_text d_avail prim_price{sp} sec_price{sp} offer_entry_text offer_available}} rating_info{avg_rating rating_count review_count}}}',
        variables: { id: Number(id) },
      },
    }).then((data) => {
      const list = data?.data?.getProducts || data?.getProducts || [];
      return parseProduct(Array.isArray(list) ? list[0] : list);
    });
  }

  // OTP login §3. Body keys are public-repo shape evidence only (no code
  // copied; see README), not yet live-proven on our account.
  // NEEDS-LIVE-CAPTURE: X-Login-Origin value and resend-OTP body.
  sendOtp(session, mobile) {
    return this.request(session, {
      method: 'POST', path: '/member-tdl/v3/member/otp/',
      body: { identifier: mobile, referrer: 'unified_login' },
    });
  }

  resendOtp(session, mobile, refId) {
    return this.request(session, {
      method: 'POST', path: '/member-tdl/v3/member/resend-otp/',
      body: { mobile_number: mobile, ref_id: refId }, // NEEDS-LIVE-CAPTURE keys
    });
  }

  async verifyOtp(session, mobile, otp, refId) {
    const data = await this.request(session, {
      method: 'POST', path: '/member-tdl/v3/member/unified-login/',
      body: { mobile_no: mobile, mobile_no_otp: otp, refId }, // public-repo shape, not live-proven
      extraHeaders: { 'x-login-origin': '' }, // NEEDS-LIVE-CAPTURE value
    });
    const r = data?.response || data || {};
    if (r.bb_token) session.authToken = r.bb_token;
    if (r.m_id) session.mid = String(r.m_id);
    if (r.visitor_id) session.visitorId = String(r.visitor_id);
    if (r.ec_id) session.entryContextId = String(r.ec_id);
    session.member = {
      firstName: r.first_name || '', lastName: r.last_name || '',
      email: r.email || '', mobileMasked: maskMobile(r.mobile_number || mobile),
      isSignup: r.is_signup ?? null,
    };
    if (this.store) await this.store.save(session);
    return session.member;
  }

  async logout(session) {
    try {
      await this.request(session, { method: 'POST', path: '/member-svc/v2/member/logout/', body: {} });
    } finally {
      if (this.store) await this.store.clearAuth(session.ownerId);
    }
  }

  addresses(session) {
    return this.request(session, {
      path: '/ui-svc/v1/address/list',
      query: { address_type: 1, skip_partial: 1, is3plAddressesNeeded: 'true', send_society_info: 'true' },
    });
  }

  // NEEDS-LIVE-CAPTURE: address add/edit bodies are Dart-built (§4).
  // Select shape below is public-repo evidence (MIT, see README), not
  // yet live-proven on our account.
  addAddress(session, fields) {
    return this.request(session, { method: 'POST', path: '/member-svc/v2/address/', body: fields });
  }

  setCurrentAddress(session, addressId, { returnHubCookies = true } = {}) {
    return this.request(session, {
      method: 'PUT', path: '/member-svc/v2/member/current-delivery-address/',
      body: { address_id: addressId, return_hub_cookies: returnHubCookies },
    });
  }

  placesAutocomplete(session, inputText) {
    return this.request(session, { path: '/places/v1/places/autocomplete', query: { inputText } });
  }

  // Cart §6: decr/set form contract observed in APK. Incr JSON keys are
  // public-repo shape evidence (MIT, see README), not yet live-proven on
  // our account; no guessed referrer field is sent.
  cartIncrement(session, prodId, qty = 1, { term = '', termSource = '', firstAtb = false, clientType = 'web' } = {}) {
    return this.request(session, {
      method: 'POST', path: '/mapi/v4.2.0/c-incr-i/',
      body: {
        prod_id: prodId, qty, _bb_client_type: clientType,
        first_atb: firstAtb, term, term_source: termSource,
      },
    }).then(parseCartSummary);
  }

  cartDecrement(session, prodId, qty = 1, referrer = 'basket') {
    return this.request(session, {
      method: 'POST', path: '/mapi/v4.2.0/c-decr-i/',
      form: { referrer, prod_id: prodId, qty },
    }).then(parseCartSummary);
  }

  cartSet(session, prodId, qty, referrer = 'basket') {
    return this.request(session, {
      method: 'POST', path: '/mapi/v4.2.0/c-set-i/',
      form: { referrer, prod_id: prodId, qty },
    }).then(parseCartSummary);
  }

  cartSummary(session) {
    return this.request(session, { path: '/mapi/v4.2.0/cart/summary' }).then(parseCartSummary);
  }

  // Voucher §7. NEEDS-LIVE-CAPTURE: voucher_code vs voucherCode wire key.
  voucherList(session) {
    return this.request(session, { path: '/offer-svc/v1/voucher/' });
  }

  applyVoucher(session, code) {
    return this.request(session, {
      method: 'POST', path: '/payment_svc/v1/apply-voucher',
      body: { voucher_code: code }, // NEEDS-LIVE-CAPTURE wire key
    });
  }

  removeVoucher(session, code) {
    return this.request(session, {
      method: 'POST', path: '/payment_svc/v1/remove-voucher',
      body: { voucher_code: code }, // NEEDS-LIVE-CAPTURE wire key
    });
  }

  // Checkout §8.1 native contract observed. No delivery-slot selection
  // in this product (user decision): checkout is address -> voucher ->
  // COD. NEEDS-LIVE-CAPTURE: if the server requires a slot field at
  // order creation, it must be the server-default slot filled backend-
  // side, never a user-facing choice. COD field assignment
  // (payment_method vs payment_method_type) also NEEDS-LIVE-CAPTURE.
  potentialOrder(session) {
    return this.request(session, { method: 'POST', path: '/order/v2/potentialorder/', body: {}, postCheckout: true });
  }

  createCodOrder(session, potentialOrderId) {
    return this.request(session, {
      method: 'POST', path: '/order/v1/order/', postCheckout: true,
      body: {
        new_wallet_flow: true,
        po: { id: potentialOrderId },
        payment: {
          bb_txn_id: randomUUID(),
          payment_method: 'cod', // NEEDS-LIVE-CAPTURE field assignment
          payment_method_type: 'cod',
          wallet: false, neucoins: false,
        },
      },
    });
  }

  validatePayment(session, orderIds, txnId) {
    return this.request(session, {
      method: 'POST', path: '/order/v1/payment/', postCheckout: true,
      body: { orders: orderIds, txn_id: txnId, txn_type: 'cod', operation_type: 'validate', timeout: 30 },
    });
  }

  orderList(session) {
    return this.request(session, { path: '/order/v4/order/' }); // version in live use NEEDS-LIVE-CAPTURE
  }

  orderDetail(session, orderId) {
    return this.request(session, {
      path: `/order/v2/order/${encodeURIComponent(orderId)}/detail`,
      query: { farm_details: 'true', linked_orders_info: 'true' },
    }).then(parseOrderDetail);
  }

  eta(session, orderId) {
    return this.request(session, { path: '/eta/v2/order/eta', query: { order_id: orderId } }).then(parseEta);
  }

  // NEEDS-LIVE-CAPTURE: cancel body/reason fields unknown (§8.3).
  cancelOrder(session, orderId, reasonId) {
    return this.request(session, {
      method: 'POST', path: '/order/v3/order/cancel',
      body: { order_id: orderId, cancellation_reason_id: reasonId },
    });
  }
}
