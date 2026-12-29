// Mocked tests only. No live BigBasket call, no real phone numbers.
// Fixture shapes are derived from ENDPOINT-MAP models; where a shape is a
// guess it is labelled shape-guess and proves parser behaviour only,
// never live payload parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BigBasketClient, buildHeaders, buildCookieHeader, harvestSetCookies,
  parseProduct, parseHomePage, parseCartSummary, parseBill, parseOrderDetail, parseEta,
} from '../src/bb-client.js';
import { SessionStore, newSession } from '../src/session-store.js';
import { createApp } from '../src/server.js';

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const { status = 200, json = {}, setCookie = [] } = handler(String(url), options) || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        getSetCookie: () => setCookie,
        get: (name) => (name === 'set-cookie' ? setCookie.join(', ') : null),
      },
      text: async () => JSON.stringify(json),
    };
  };
  return { fetchImpl, calls };
}

test('header stack mirrors APK interceptor', () => {
  const s = newSession('user-a');
  s.visitorId = 'vid-1'; s.authToken = 'tok'; s.mid = '42';
  s.csrfToken = 'csrf-1'; s.bucketId = 7;
  s.cookies = { _bb_cid: '1', hub_cookie: 'h1' };
  const h = buildHeaders(s, { path: '/ui-svc/v1/page/dynamic' });
  assert.equal(h['x-channel'], 'BB-Android');
  assert.equal(h['x-entry-context'], 'bb-b2c');
  assert.equal(h['x-entry-context-id'], '100');
  assert.equal(h['x-csurftoken'], 'csrf-1');
  assert.equal(h['common-client-static-version'], '109');
  assert.equal(h['x-bucket-id'], '7');
  assert.equal(h['accept-encoding'], 'gzip');
  assert.match(h['user-agent'], /^BB Android\/v8\.48\.0\/os /);
  assert.match(h['x-tracker'], /^[0-9a-f-]{36}$/);
  const cookie = buildCookieHeader(s);
  assert.ok(cookie.includes('_bb_source="app"'));
  assert.ok(cookie.includes('_bb_vid="vid-1"'));
  assert.ok(cookie.includes('BBAUTHTOKEN="tok"'));
  assert.ok(cookie.includes('_bb_mid="42"'));
  assert.ok(cookie.includes('hub_cookie="h1"'));
});

test('cookie harvest stores all, deletes empty, special-cases auth/csrf', () => {
  const s = newSession('user-a');
  harvestSetCookies(s, [
    'csurftoken=abc; Path=/',
    'BBAUTHTOKEN=tok1; Path=/; HttpOnly',
    '_bb_mid=99; Path=/',
    '_bb_vid=vid9; Path=/',
    'hub_x="quoted"; Path=/',
    'gone=; Path=/',
  ]);
  assert.equal(s.csrfToken, 'abc');
  assert.equal(s.authToken, 'tok1');
  assert.equal(s.mid, '99');
  assert.equal(s.visitorId, 'vid9');
  assert.equal(s.cookies.hub_x, 'quoted');
  assert.equal(s.cookies.gone, undefined);
  harvestSetCookies(s, ['BBAUTHTOKEN=; Path=/']);
  assert.equal(s.authToken, '');
});

test('bootstrap order: app-data, register/device, header', async () => {
  const order = [];
  const { fetchImpl } = mockFetch((url) => {
    order.push(new URL(url).pathname);
    if (url.includes('app-data')) return { json: { bucketId: 3 }, setCookie: ['csurftoken=c1; Path=/'] };
    if (url.includes('register/device')) return { json: { visitorId: 'vid-boot' } };
    if (url.includes('/header/')) return { json: { response: { selected_address: null } } };
    return { json: {} };
  });
  const client = new BigBasketClient({ fetchImpl });
  const s = newSession('user-a');
  await client.bootstrap(s, { cityId: '2' });
  assert.deepEqual(order, ['/ui-svc/v1/app-data', '/mapi/v4.2.0/register/device/', '/ui-svc/v2/header/']);
  assert.equal(s.bucketId, 3);
  assert.equal(s.visitorId, 'vid-boot');
  assert.equal(s.csrfToken, 'c1');
  assert.equal(s.cityId, '2');
  assert.ok(s.bootstrappedAt);
});

test('parsers keep server prices/labels verbatim (shape-guess fixtures)', () => {
  const p = parseProduct({
    id: 101, desc: 'Fixture Milk 500ml', pack_desc: '500 ml', base_img_url: 'https://cdn.example/',
    images: [{ m: 'milk.jpg' }],
    pricing: { discount: { mrp: 30, d_text: '17% OFF', prim_price: { sp: 25 } } },
    availability: { avail_status: 'AVAILABLE', label: 'In stock' },
  });
  assert.equal(p.price, 25);
  assert.equal(p.mrp, 30);
  assert.equal(p.discountText, '17% OFF');
  assert.equal(p.imageUrl, 'https://cdn.example/milk.jpg');

  const home = parseHomePage({ screens: [{ base_img_url: 'https://cdn.example/', section_info: { sections: [{ id: 1, title: 'Fixture Section', products: [{ id: 1, desc: 'Fixture Item' }] }] } }] });
  assert.equal(home.sections[0].title, 'Fixture Section');
  assert.equal(home.sections[0].products[0].name, 'Fixture Item');

  const cart = parseCartSummary({
    response: {
      line_items: [{ sku: 1, p_desc: 'Fixture Item', total_q: 2, sale_price: 25, mrp: 30 }],
      c_summary: { total: 50, savings: 10, num_items: 2 },
    },
  });
  assert.equal(cart.total, 50);
  assert.equal(cart.items[0].quantity, 2);

  const bill = parseBill({ sub_total: 100, delivery_charge: 25, voucher_code: 'FIXTURE10', voucher_amount: 10, final_total: 115, total_items: 3 });
  assert.equal(bill.finalTotal, 115);
  assert.ok(bill.lines.some((l) => l.label === 'Voucher FIXTURE10' && l.amount === -10));

  const order = parseOrderDetail({ id: 5, order_number: 'FIX-5', display_status: 'Confirmed', can_cancel: true, items: [], final_total: 115 });
  assert.equal(order.status, 'Confirmed');
  assert.equal(order.canCancel, true);

  const eta = parseEta({ order_eta_in_mins: 18, current_rider_latitude: 1, current_rider_longitude: 2, cee_name: 'Fixture Rider' });
  assert.equal(eta.etaMins, 18);
  assert.equal(eta.riderPhone, null);
});

test('cart decr/set use observed form contract', async () => {
  const { fetchImpl, calls } = mockFetch(() => ({ json: { response: { c_summary: { total: 0, num_items: 0 }, line_items: [] } } }));
  const client = new BigBasketClient({ fetchImpl });
  const s = newSession('user-a');
  await client.cartDecrement(s, 101, 1);
  assert.match(calls[0].url, /c-decr-i/);
  assert.equal(calls[0].options.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.ok(calls[0].options.body.includes('prod_id=101'));
  await client.cartSet(s, 101, 0);
  assert.match(calls[1].url, /c-set-i/);
  assert.ok(calls[1].options.body.includes('qty=0'));
});

test('COD create-order body matches native construction', async () => {
  const { fetchImpl, calls } = mockFetch(() => ({ json: { orders: [{ id: 1 }] } }));
  const client = new BigBasketClient({ fetchImpl });
  await client.createCodOrder(newSession('user-a'), 'po-fixture');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.new_wallet_flow, true);
  assert.equal(body.po.id, 'po-fixture');
  assert.equal(body.payment.wallet, false);
  assert.equal(body.payment.neucoins, false);
  assert.ok(body.payment.bb_txn_id);
});

test('429 serves last-good, never empty zero; cooldown blocks hammering', async () => {
  let hits = 0;
  const { fetchImpl } = mockFetch(() => {
    hits += 1;
    return hits === 1 ? { json: { sections: ['good'] } } : { status: 429, json: {} };
  });
  const client = new BigBasketClient({ fetchImpl });
  const s = newSession('user-a');
  const first = await client.request(s, { path: '/ui-svc/v1/page/dynamic', cacheKey: 'home:x', cacheTtlMs: 60000 });
  assert.deepEqual(first.sections, ['good']);
  const second = await client.request(s, { path: '/ui-svc/v1/page/dynamic', cacheKey: 'home:x', cacheTtlMs: 60000 });
  assert.equal(second._stale, true);
  assert.deepEqual(second.sections, ['good']);
  const third = await client.request(s, { path: '/ui-svc/v1/page/dynamic', cacheKey: 'home:x', cacheTtlMs: 60000 });
  assert.equal(third._stale, true);
  assert.equal(hits, 2, 'cooldown must stop further upstream hits');
});

test('identical GETs dedupe in flight', async () => {
  const { fetchImpl, calls } = mockFetch(() => ({ json: { ok: true } }));
  const client = new BigBasketClient({ fetchImpl });
  const s = newSession('user-a');
  await Promise.all([
    client.request(s, { path: '/ui-svc/v2/header/' }),
    client.request(s, { path: '/ui-svc/v2/header/' }),
  ]);
  assert.equal(calls.length, 1);
  assert.equal(client.counters.deduped, 1);
});

test('session isolation: two owners never share cookies or member', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bu-test-'));
  const store = new SessionStore(join(dir, 'sessions.json'));
  const a = await store.get('owner-a');
  a.authToken = 'token-a'; a.cookies.BBAUTHTOKEN = 'token-a';
  a.member = { firstName: 'Fixture A' };
  await store.save(a);
  const b = await store.get('owner-b');
  assert.equal(b.authToken, '');
  assert.equal(b.member, null);
  assert.notEqual(a.deviceId, b.deviceId);
  const reread = new SessionStore(join(dir, 'sessions.json'));
  assert.equal((await reread.get('owner-a')).authToken, 'token-a');
  assert.equal((await reread.get('owner-b')).authToken, '');
});

test('server: health, UI, friendly 404, no checker route', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bu-test-'));
  const { server } = createApp({ store: new SessionStore(join(dir, 'sessions.json')) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.ok(health.build);
    const ui = await (await fetch(`${base}/`)).text();
    assert.match(ui, /BIGULTRA/);
    assert.doesNotMatch(ui.toLowerCase(), /checker/);
    const appJs = await (await fetch(`${base}/app.js`)).text();
    assert.doesNotMatch(appJs.toLowerCase(), /slot/, 'no delivery-slot UI/copy');
    const slotRoute = await fetch(`${base}/api/checkout/slot`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    assert.equal(slotRoute.status, 404, 'no slot-assign route');
    const check = await fetch(`${base}/api/check`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    assert.equal(check.status, 404);
    const me = await (await fetch(`${base}/api/me`)).json();
    assert.equal(me.loggedIn, false);
    const badOtp = await fetch(`${base}/api/login/otp`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mobile: '123' }),
    });
    assert.equal(badOtp.status, 400);
  } finally {
    server.close();
  }
});

test('server rate limit returns friendly 429', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bu-test-'));
  const { server } = createApp({ store: new SessionStore(join(dir, 'sessions.json')) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let lastStatus = 200;
    for (let i = 0; i < 130; i += 1) {
      lastStatus = (await fetch(`${base}/api/health`)).status;
    }
    assert.equal(lastStatus, 429);
  } finally {
    server.close();
  }
});

test('public-repo shapes: OTP, cart-incr, search, address select (not live-proven)', async () => {
  // Provenance: field-name shapes from public repos (see README
  // attribution). Mocked only; proves our request construction, never
  // live BigBasket acceptance on our account.
  const { fetchImpl, calls } = mockFetch(() => ({ json: { response: { c_summary: { total: 0, num_items: 0 }, line_items: [] } } }));
  const client = new BigBasketClient({ fetchImpl });
  const s = newSession('user-a');
  const fakeMobile = '9000000001'; // obviously fake fixture, never a real number

  await client.sendOtp(s, fakeMobile);
  assert.match(calls.at(-1).url, /member-tdl\/v3\/member\/otp\/$/);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { identifier: fakeMobile, referrer: 'unified_login' });

  await client.verifyOtp(s, fakeMobile, '000000', 'ref-fixture');
  assert.match(calls.at(-1).url, /unified-login\/$/);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body),
    { mobile_no: fakeMobile, mobile_no_otp: '000000', refId: 'ref-fixture' });

  await client.cartIncrement(s, 101, 2, { term: 'milk', termSource: 'search', firstAtb: true });
  assert.match(calls.at(-1).url, /c-incr-i/);
  const incr = JSON.parse(calls.at(-1).options.body);
  assert.deepEqual(Object.keys(incr).sort(),
    ['_bb_client_type', 'first_atb', 'prod_id', 'qty', 'term', 'term_source']);
  assert.equal(incr.referrer, undefined, 'guessed referrer field must not be sent');
  assert.equal(incr.prod_id, 101);

  await client.search(s, 'milk', 2);
  const searchUrl = new URL(calls.at(-1).url);
  assert.equal(searchUrl.pathname, '/listing-svc/v2/products');
  assert.equal(searchUrl.searchParams.get('type'), 'ps');
  assert.equal(searchUrl.searchParams.get('slug'), 'milk');
  assert.equal(searchUrl.searchParams.get('page'), '2');
  assert.equal(searchUrl.searchParams.get('city_id'), null, 'wrong city_id guess must not be sent');

  await client.termCompletion(s, 'mil');
  const tcUrl = new URL(calls.at(-1).url);
  assert.equal(tcUrl.pathname, '/listing-svc/v1/product/term-completion');
  assert.equal(tcUrl.searchParams.get('term'), 'mil');

  await client.setCurrentAddress(s, 77);
  assert.equal(calls.at(-1).options.method, 'PUT');
  assert.match(calls.at(-1).url, /member-svc\/v2\/member\/current-delivery-address\/$/);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { address_id: 77, return_hub_cookies: true });
});
