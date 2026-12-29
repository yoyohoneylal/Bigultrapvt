// BIGULTRA web app server — plain Node, zero dependencies.
// Per-user isolation via an opaque local session cookie (bu_session);
// each product user gets their own BigBasket session in SessionStore.
// Friendly errors only; raw upstream diagnostics never reach the browser.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { BigBasketClient, UpstreamError } from './bb-client.js';
import { SessionStore } from './session-store.js';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');
export const BUILD_ID = 'bigultra-0.1.0';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function friendlyError(err) {
  if (err instanceof UpstreamError) {
    if (err.kind === 'rate_limited') return { status: 429, error: 'Too many requests right now. Please wait a moment and try again.' };
    if (err.kind === 'session_expired') return { status: 401, error: 'Your session has expired. Please log in again.' };
    if (err.kind === 'network') return { status: 502, error: 'Could not reach the store. Please check your connection and try again.' };
  }
  return { status: 502, error: 'Something went wrong. Please try again.' };
}

export function createApp({ store = new SessionStore(), client = null, fetchImpl = fetch } = {}) {
  const counters = { requests: 0, upstream: 0, rateLimited: 0, deduped: 0, cacheHits: 0, byRoute: {} };
  const bb = client || new BigBasketClient({ fetchImpl, store, counters });
  const rateBuckets = new Map(); // ip -> {count, resetAt}

  function rateLimit(ip, limit = 120, windowMs = 60000) {
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  }

  function ownerIdFrom(req, res) {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/(?:^|;\s*)bu_session=([a-f0-9-]{36})/);
    if (match) return match[1];
    const id = randomUUID();
    res.setHeader('set-cookie', `bu_session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
    return id;
  }

  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 65536) throw new Error('too_large');
    }
    return raw ? JSON.parse(raw) : {};
  }

  const routes = {
    'GET /api/health': async (req, res) => sendJson(res, 200, { ok: true, build: BUILD_ID, counters }),
    'GET /api/me': async (req, res, session) => sendJson(res, 200, {
      loggedIn: Boolean(session.authToken),
      member: session.member,
      cityId: session.cityId,
      addressId: session.addressId || null,
      bootstrapped: Boolean(session.bootstrappedAt),
    }),
    'POST /api/bootstrap': async (req, res, session, body) => {
      const { header } = await bb.bootstrap(session, { cityId: body.cityId });
      sendJson(res, 200, { ok: true, header });
    },
    'GET /api/cities': async (req, res, session) => sendJson(res, 200, await bb.cities(session)),
    'POST /api/city': async (req, res, session, body) => {
      await bb.updateCity(session, body.cityId);
      session.cityId = String(body.cityId);
      await store.save(session);
      sendJson(res, 200, { ok: true });
    },
    'GET /api/home': async (req, res, session) => sendJson(res, 200, await bb.home(session)),
    'GET /api/header': async (req, res, session) => sendJson(res, 200, await bb.headerState(session)),
    'GET /api/search': async (req, res, session, body, url) => sendJson(res, 200, await bb.search(session, url.searchParams.get('q') || '')),
    'GET /api/search/suggest': async (req, res, session, body, url) => sendJson(res, 200, await bb.termCompletion(session, url.searchParams.get('q') || '')),
    'GET /api/product': async (req, res, session, body, url) => {
      const product = await bb.productDetail(session, url.searchParams.get('id'));
      if (!product) return sendJson(res, 404, { error: 'This product is not available right now.' });
      sendJson(res, 200, product);
    },
    'POST /api/login/otp': async (req, res, session, body) => {
      const mobile = String(body.mobile || '').replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(mobile)) return sendJson(res, 400, { error: 'Enter a valid 10-digit mobile number.' });
      const data = await bb.sendOtp(session, mobile);
      sendJson(res, 200, { ok: true, refId: data?.refId || data?.response?.refId || null, message: data?.message || 'OTP sent.' });
    },
    'POST /api/login/resend': async (req, res, session, body) => {
      const mobile = String(body.mobile || '').replace(/\D/g, '').slice(-10);
      const data = await bb.resendOtp(session, mobile, body.refId);
      sendJson(res, 200, { ok: true, refId: data?.refId || null });
    },
    'POST /api/login/verify': async (req, res, session, body) => {
      const mobile = String(body.mobile || '').replace(/\D/g, '').slice(-10);
      const otp = String(body.otp || '').replace(/\D/g, '');
      if (!/^[6-9]\d{9}$/.test(mobile) || otp.length < 4) return sendJson(res, 400, { error: 'Enter the OTP sent to your mobile.' });
      const member = await bb.verifyOtp(session, mobile, otp, body.refId);
      sendJson(res, 200, { ok: true, member });
    },
    'POST /api/logout': async (req, res, session) => { await bb.logout(session); sendJson(res, 200, { ok: true }); },
    'GET /api/addresses': async (req, res, session) => sendJson(res, 200, await bb.addresses(session)),
    'POST /api/addresses': async (req, res, session, body) => sendJson(res, 200, await bb.addAddress(session, body)),
    'POST /api/addresses/select': async (req, res, session, body) => {
      const data = await bb.setCurrentAddress(session, body.addressId);
      session.addressId = String(body.addressId);
      session.lastGood = {}; // address switch: drop location-keyed cache
      await store.save(session);
      sendJson(res, 200, { ok: true, data });
    },
    'GET /api/places': async (req, res, session, body, url) => sendJson(res, 200, await bb.placesAutocomplete(session, url.searchParams.get('q') || '')),
    'GET /api/cart': async (req, res, session) => sendJson(res, 200, await bb.cartSummary(session)),
    'POST /api/cart/add': async (req, res, session, body) => sendJson(res, 200, await bb.cartIncrement(session, body.prodId, body.qty || 1, { term: body.term || '', termSource: body.termSource || '', firstAtb: Boolean(body.firstAtb) })),
    'POST /api/cart/decrement': async (req, res, session, body) => sendJson(res, 200, await bb.cartDecrement(session, body.prodId, body.qty || 1)),
    'POST /api/cart/set': async (req, res, session, body) => sendJson(res, 200, await bb.cartSet(session, body.prodId, body.qty)),
    'GET /api/vouchers': async (req, res, session) => sendJson(res, 200, await bb.voucherList(session)),
    'POST /api/vouchers/apply': async (req, res, session, body) => sendJson(res, 200, await bb.applyVoucher(session, body.code)),
    'POST /api/vouchers/remove': async (req, res, session, body) => sendJson(res, 200, await bb.removeVoucher(session, body.code)),
    'POST /api/checkout/potential-order': async (req, res, session) => sendJson(res, 200, await bb.potentialOrder(session)),
    'POST /api/checkout/cod': async (req, res, session, body) => {
      if (!body.potentialOrderId) return sendJson(res, 400, { error: 'Please review your cart once more before placing the order.' });
      const created = await bb.createCodOrder(session, body.potentialOrderId);
      const orders = created?.orders || created?.response?.orders || [];
      const txnId = created?.payment?.bb_txn_id || null;
      let validation = null;
      if (orders.length && txnId) {
        validation = await bb.validatePayment(session, orders.map((o) => o.id), txnId).catch(() => null);
      }
      sendJson(res, 200, { ok: true, orders, validation });
    },
    'POST /api/checkout/slot': async (req, res, session, body) => sendJson(res, 200, await bb.assignSlot(session, body)),
    'GET /api/orders': async (req, res, session) => sendJson(res, 200, await bb.orderList(session)),
    'GET /api/order': async (req, res, session, body, url) => sendJson(res, 200, await bb.orderDetail(session, url.searchParams.get('id'))),
    'GET /api/order/eta': async (req, res, session, body, url) => sendJson(res, 200, await bb.eta(session, url.searchParams.get('id'))),
    'POST /api/order/cancel': async (req, res, session, body) => sendJson(res, 200, await bb.cancelOrder(session, body.orderId, body.reasonId)),
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    counters.requests += 1;
    const ip = req.socket.remoteAddress || 'unknown';
    if (!rateLimit(ip)) {
      return sendJson(res, 429, { error: 'Too many requests. Please wait a moment and try again.' });
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        const key = `${req.method} ${url.pathname}`;
        counters.byRoute[key] = (counters.byRoute[key] || 0) + 1;
        const handler = routes[key];
        if (!handler) return sendJson(res, 404, { error: 'Not found.' });
        const ownerId = ownerIdFrom(req, res);
        const session = await store.get(ownerId);
        const body = req.method === 'POST' ? await readBody(req).catch(() => null) : {};
        if (body === null) return sendJson(res, 400, { error: 'Please check the details and try again.' });
        await handler(req, res, session, body, url);
        return;
      }
      // Static frontend, SPA fallback to index.html. No directory listing,
      // no link leakage of API/session material.
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[a-z0-9._-]+$/i.test(name)) return sendJson(res, 404, { error: 'Not found.' });
      try {
        const content = await readFile(join(publicDir, name));
        res.writeHead(200, {
          'content-type': MIME[extname(name)] || 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        res.end(content);
      } catch {
        const html = await readFile(join(publicDir, 'index.html'));
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
        res.end(html);
      }
    } catch (err) {
      const { status, error } = friendlyError(err);
      if (!res.headersSent) sendJson(res, status, { error });
    }
  });

  return { server, counters, bb, store };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.PORT || 4174);
  const { server } = createApp();
  server.listen(port, () => {
    console.log(`BIGULTRA listening on http://127.0.0.1:${port} (${BUILD_ID})`);
    console.log('Live BigBasket capture still required for Dart-built request bodies — see README.');
  });
}
