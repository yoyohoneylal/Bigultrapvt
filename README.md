# BIGULTRA — BigBasket web app

Premium, distinct, light-mode grocery web app powered by BigBasket APK
endpoints. Built 2026-12-29 from the static endpoint contract map
(`~/workspace/projects/bigbasket-apk/ENDPOINT-MAP.md`, BB 8.48.0).
Clean English UI, server-true data only, COD first.

**Status: built and unit-tested with mocks. Not live-verified, not deployed.**
No live BigBasket call, OTP, login or order has been made from this code.
Dart-built request bodies (below) must be pinned from one authorised live
capture before any flow is called working.

- Repository: https://github.com/yoyohoneylal/Bigultrapvt (private)
- Canonical working directory: `~/workspace/projects/BIGULTRA/`
- Live capture pending: test number received (masked ending-8434, never
  stored in this repo), OTP not yet sent, city/address pending, and a
  very-low-price COD test order needs separate authorisation on the exact
  cart seen.

## Run

```sh
cd ~/workspace/projects/BIGULTRA
npm start          # http://127.0.0.1:4174
npm test           # mocked tests, no network to BigBasket
npm run qa:visual  # mobile visual checks (see QA note)
```

Plain Node ≥20, zero dependencies. Sessions persist in `data/sessions.json`
(gitignored, mode 0600) — in production this must be a persistent volume,
never ephemeral disk and never GitHub.

## Architecture

- `src/bb-client.js` — BigBasket client implementing the endpoint map:
  base `https://www.bigbasket.com`, quoted cookie header, all Set-Cookie
  values stored/replayed per account, `x-csurftoken` harvesting,
  entry-context (`bb-b2c`/100) + post-checkout swap, tracker UUID,
  device/bucket headers, `common-client-static-version: 109`.
  Bootstrap: app-data → register/device → ui-svc header → home dynamic.
  Home sections, product-detail GraphQL, cart incr/decr/set, voucher
  list/apply/remove adapters, potentialorder → create-order (COD) →
  validate-payment, order list/detail, ETA polling model, cancel adapter,
  OTP send/resend/verify, address list/add/select, places autocomplete.
  Upstream protection: identical-GET dedupe, global 429 cooldown with
  backoff, serve-last-good cache keyed by account+address (a rate-limited
  empty is never rendered as zero offers/history), request counters.
- `src/session-store.js` — per-user session isolation. One BB session per
  product user; ownerless sessions belong to nobody; masked mobile only.
- `src/server.js` — API routes + static frontend, opaque `bu_session`
  cookie per product user, per-IP rate limit (120/min), friendly errors
  only (raw upstream diagnostics never reach the browser), `/api/health`
  with build id + counters.
- `public/` — mobile-first SPA: Home (server sections), Search, Cart
  (server bill), Checkout (address, slot, voucher, COD), Orders, Order
  detail/tracking, Account/OTP login, Addresses, order-placed success
  animation. Floating pill bottom nav above the phone safe area, solid
  sticky header, no backdrop-blur, skeleton states, debounced search.
  Every price/label/offer/bill line is rendered exactly as the server
  sends it; no dummy catalogue, no hardcoded offers or thresholds.
- `test/webapp.test.js` — 11 mocked tests: header stack, cookie harvest,
  bootstrap order, parsers (shape-guess fixtures labelled as such), cart
  form contract, COD body construction, 429 serve-last-good + cooldown,
  GET dedupe, two-owner isolation, server health/UI/rate-limit.
- `qa/visual-check.mjs` — renders 10 screens at 390×844 with fixture state
  injected into a temp copy (fixtures never ship in `public/`), plus static
  jank/copy checks. **QA note:** headless Chrome in this VM is policy-blocked
  (`Hatch WebGL domain policy is required`), so screenshots could not be
  captured here; static checks pass (no backdrop-blur, safe-area nav,
  skeletons, success animation). Phone scroll + live-data rendering remain
  unverified until checked on a real device/browser.

## Proven vs shape-guess vs unknown

**Observed in APK (implemented as traced):** hosts, header/cookie/CSRF
stack, entry context, bootstrap sequence, home dynamic sections,
product-detail GraphQL fields, cart decr/set form fields, cart summary
model, potentialorder (no body) → create-order body construction →
validate-payment polling fields, order detail model + capability flags,
ETA fields (rider location exists, rider phone does not), logout,
cities/update-city, address list query, login response model.

**Needs one authorised live capture (flagged `NEEDS-LIVE-CAPTURE` in code):**
OTP send/resend/verify body keys + `X-Login-Origin` value; cart increment
JSON keys + cart summary shape; address add/edit/set-current bodies;
listing/search + term-completion param names; voucher wire key
(`voucher_code` vs `voucherCode`) + eligibility; slot assign endpoint;
cancel body/reason fields; COD `payment_method` vs `payment_method_type`
assignment + availability; order-list version in live use; guest
catalogue/cart limits; server bot/fraud reaction to a non-app client.

**Unproven, deliberately not faked:** Juspay web checkout (HyperSDK is
Dart-bound, sdk-params shape unknown), direct QR (only ingredients in
Dart strings; no proven reusable QR payload), OTPless/Truecaller login
(SDK-bound). Online payment UI appears only when the server confirms a
route for the order; COD is the first live route.

## Live-capture checklist (exact inputs needed from the user)

1. **Test mobile number** the user controls — for one OTP login capture
   (body keys, `X-Login-Origin`, cookie rotation, `is_signup` polarity).
   OTP is entered by the user; never share OTPs/passwords in chat.
2. **City + delivery address/pincode** — store context, catalogue, slot
   and COD availability checks on that saved address.
3. Authorisation for **one very-low-price COD test order** on that exact
   cart (price seen first), plus separately voucher-apply and
   sdk-params/paynow capture if online payment is wanted.
4. Phone check of the live UI (scroll smoothness, nav safe area, success
   animation) — deploy/code alone is not proof.

Rules during live phase: verify account/address/cart fresh before any
cart/order action; one careful attempt per scarce flow; stop on rejection
and diagnose from hosted logs + raw response; never retry apply/order
repeatedly on a rejecting account; ordinary request volume only.

## Boundaries honoured in this build

No live BigBasket API calls, no OTP/login/order, no deploy, no real phone
numbers or credentials anywhere, no code copied from GitHub repos —
mechanisms come only from our own APK investigation.
