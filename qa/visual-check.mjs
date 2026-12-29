// Visual QA: renders key screens at mobile width (390x844) with headless
// Chrome and fixture state injected into a TEMP COPY of the frontend.
// Fixture data never ships in public/ and never reaches users; it only
// proves layout. Live-data rendering remains unverified until capture.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');
const outDir = join(here, 'screenshots');
const CHROME = process.env.CHROME_BIN || '/opt/meta-chromium/chrome';

const fixture = `
  const B = window.__BU__;
  const product = (id, name, pack, price, mrp) => ({
    id, name, packDesc: pack, price, mrp, discountText: mrp > price ? Math.round((1-price/mrp)*100)+'% OFF' : '',
    offerText: '', imageUrl: '', available: true, availabilityLabel: '', cartCount: 0,
  });
  B.state.me = { loggedIn: true, bootstrapped: true, cityId: '1', addressId: 'a1',
    member: { firstName: 'Fixture', lastName: 'User', mobileMasked: '••••••0001', email: '' } };
  B.state.header = { selected_address: { nick: 'Home', area: 'Fixture Area', city_name: 'Fixture City' },
    next_available_slots: [
      { slot_date: 'Today', slot: '6 PM – 8 PM' }, { slot_date: 'Today', slot: '8 PM – 10 PM' },
      { slot_date: 'Tomorrow', slot: '7 AM – 9 AM' }, { slot_date: 'Tomorrow', slot: '9 AM – 11 AM' },
    ] };
  B.state.home = { sections: [
    { id: 1, title: 'Fresh picks for you', products: [
      product(1, 'Fixture Toned Milk', '500 ml', 25, 30),
      product(2, 'Fixture Whole Wheat Atta', '5 kg', 215, 260),
      product(3, 'Fixture Farm Eggs', '12 pcs', 84, 96),
      product(4, 'Fixture Basmati Rice Premium Long Grain', '1 kg', 149, 180),
    ]},
    { id: 2, title: 'Daily essentials', products: [
      product(5, 'Fixture Sunflower Oil', '1 L', 135, 160),
      product(6, 'Fixture Sugar', '1 kg', 45, 52),
    ]},
  ]};
  B.applyCart({ numItems: 3, total: 265, savings: 46, saleMessage: '', items: [
    { id: 1, name: 'Fixture Toned Milk', packDesc: '500 ml', quantity: 2, price: 25, mrp: 30, imageUrl: '', promoInfo: '' },
    { id: 2, name: 'Fixture Whole Wheat Atta', packDesc: '5 kg', quantity: 1, price: 215, mrp: 260, imageUrl: '', promoInfo: '' },
  ]});
  B.state.addresses = { addresses: [{ id: 'a1', nick: 'Home', address_1: 'Fixture House 1', area: 'Fixture Area', city_name: 'Fixture City', pin: '110001' }] };
  B.state.orders = { orders: [
    { id: 11, order_number: 'FIX-1001', display_status: 'Out for delivery', slot_date: 'Today', slot_from_time: '6 PM', order_value: 265 },
    { id: 10, order_number: 'FIX-1000', display_status: 'Delivered', slot_date: 'Yesterday', slot_from_time: '8 AM', order_value: 499 },
  ]};
  B.state.order = { id: 11, orderNumber: 'FIX-1001', status: 'Out for delivery', eta: '', slot: null,
    items: [{ id: 1, name: 'Fixture Toned Milk', quantity: 2, price: 25, mrp: 30 },
            { id: 2, name: 'Fixture Whole Wheat Atta', quantity: 1, price: 215, mrp: 260 }],
    bill: { lines: [{ label: 'Subtotal', amount: 265 }], finalTotal: 265, totalItems: 3 },
    paymentMethod: 'Cash on Delivery', paymentStatus: '', canCancel: true, canTrack: true, invoiceUrl: '' };
  B.state.eta = { etaMins: 18, rider: { lat: 0, lng: 0, name: 'Fixture Rider', image: '' },
    destination: null, store: null, showLiveLocation: true, pollIntervalSecs: 30, riderPhone: null };
  B.state.searchTerm = 'milk';
  B.state.searchResults = [product(1, 'Fixture Toned Milk', '500 ml', 25, 30), product(7, 'Fixture Full Cream Milk', '1 L', 66, 72)];
  B.state.loading = false;
`;

const screens = [
  ['home', "B.state.route='home'; B.render();"],
  ['search', "B.state.route='search'; B.render();"],
  ['cart', "B.state.route='cart'; B.render();"],
  ['checkout', "B.state.route='checkout'; B.render();"],
  ['orders', "B.state.route='orders'; B.render();"],
  ['order-detail', "B.state.route='order'; B.render();"],
  ['login', "B.state.me={loggedIn:false}; B.state.route='account'; B.render();"],
  ['account', "B.state.route='account'; B.render();"],
  ['addresses', "B.state.route='addresses'; B.render();"],
  ['success', "B.state.route='success'; B.render();"],
];

async function main() {
  await mkdir(outDir, { recursive: true });
  const tmp = await mkdtemp(join(tmpdir(), 'bu-qa-'));
  const index = await readFile(join(publicDir, 'index.html'), 'utf8');
  await copyFile(join(publicDir, 'styles.css'), join(tmp, 'styles.css'));
  await copyFile(join(publicDir, 'app.js'), join(tmp, 'app.js'));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/styles.css' || url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
      res.end(await readFile(join(tmp, url.pathname.slice(1))));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url.pathname === '/api/me'
        ? { loggedIn: true, bootstrapped: true, cityId: '1', addressId: 'a1', member: { firstName: 'Fixture', mobileMasked: '••••••0001' } }
        : { sections: [] }));
      return;
    }
    const screen = screens.find(([name]) => name === url.searchParams.get('screen')) || screens[0];
    const html = index.replace('</body>',
      `<script>${fixture}\n${screen[1]}</script></body>`);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const results = [];
  let screenshotError = null;
  try {
    for (const [name] of screens) {
      const out = join(outDir, `${name}.png`);
      try {
        await exec(CHROME, [
          '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
          '--window-size=390,844', '--virtual-time-budget=4000',
          `--screenshot=${out}`, `http://127.0.0.1:${port}/?screen=${name}`,
        ], { timeout: 60000 });
        results.push(out);
        console.log(`screenshot ${name}: ${out}`);
      } catch (err) {
        // Headless Chrome may be policy-blocked in this VM. Record it
        // honestly; static checks below still run. Screenshots then remain
        // unverified and must be taken on a real phone/browser.
        screenshotError = String(err.stderr || err.message).trim().split('\n')[0];
        console.log(`screenshot unavailable: ${screenshotError}`);
        break;
      }
    }
  } finally {
    server.close();
  }
  // Static jank/copy checks alongside the renders.
  const css = await readFile(join(publicDir, 'styles.css'), 'utf8');
  const js = await readFile(join(publicDir, 'app.js'), 'utf8');
  const checks = {
    noBackdropBlur: !css.includes('backdrop-filter'),
    safeAreaBottom: css.includes('safe-area-inset-bottom'),
    floatingNav: css.includes('#bottom-nav') && css.includes('border-radius:999px'),
    noCheckerCopy: !/checker/i.test(js) && !/checker/i.test(index),
    skeletonStates: js.includes('skeleton'),
    successAnimation: css.includes('success-ring'),
  };
  await writeFile(join(outDir, 'visual-check.json'), JSON.stringify({
    screens: results,
    screensAttempted: screens.map(([name]) => name),
    screenshotError,
    checks,
  }, null, 2));
  console.log(JSON.stringify(checks, null, 2));
  if (Object.values(checks).some((v) => !v)) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
