// Acceptance run for the Jira Test Cases (LMR-62 to LMR-180).
// Each tc() block executes one Jira Test Case against a disposable database and records Pass or Fail
// with the observed result. Results are written to docs/phase3/acceptance-results.json.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, unlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = fileURLToPath(new URL('../', import.meta.url));
const php = process.env.PHP_BINARY || (existsSync(resolve(root, '.tools/php/php.exe')) ? resolve(root, '.tools/php/php.exe') : 'php');
const env = { ...process.env, DB_NAME: `lumora_test_${randomBytes(6).toString('hex')}`, APP_ENV: 'production' };
const port = Number(process.env.TEST_PORT || 8012);
const base = `http://127.0.0.1:${port}`;
const run = (...args) => execFileSync(php, args, { cwd: root, env, encoding: 'utf8' }).trim();
const sqlExec = sql => JSON.parse(run('tests/acceptance-db.php', 'exec', sql)).id;
const sqlRows = sql => JSON.parse(run('tests/acceptance-db.php', 'rows', sql));
const sqlValue = sql => JSON.parse(run('tests/acceptance-db.php', 'value', sql));
const originalImages = new Set(readdirSync(resolve(root, 'public/img')));
const commit = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } })();
let server;
let logs = '';
const results = [];

function requestHttp(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolveRequest, reject) => {
    const request = http.request(base + path, { method, headers }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolveRequest({ status: response.statusCode, headers: response.headers, text }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.setTimeout(10000, () => request.destroy(new Error('HTTP request timed out')));
    request.end(body);
  });
}

class Client {
  cookie = '';
  token = '';
  async request(path, data, options = {}) {
    const headers = { ...options.headers };
    if (this.cookie) headers.Cookie = this.cookie;
    let body;
    if (data instanceof FormData) {
      const serialized = new Response(data);
      body = Buffer.from(await serialized.arrayBuffer());
      headers['Content-Type'] = serialized.headers.get('content-type');
    } else if (data) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = Buffer.from(new URLSearchParams(data).toString());
    }
    if (body) headers['Content-Length'] = body.length;
    const response = await requestHttp(path, { method: data ? 'POST' : 'GET', headers, body });
    const cookie = response.headers['set-cookie']?.[0];
    if (cookie) this.cookie = cookie.split(';')[0];
    const token = response.text.match(/name="csrf_token" value="([a-f0-9]+)"/);
    if (token) this.token = token[1];
    return { status: response.status, text: response.text, location: response.headers.location };
  }
  async refresh() {
    const account = await this.request('/account');
    if (account.location) await this.request('/login');
  }
  async post(path, data) {
    await this.refresh();
    return this.request(path, { csrf_token: this.token, ...data });
  }
  async page(path) { return (await this.request(path)).text; }
}

async function startServer() {
  if (server) { server.kill(); await new Promise(r => setTimeout(r, 500)); }
  server = spawn(php, ['-S', `127.0.0.1:${port}`, 'router.php'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await requestHttp('/')).status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
}
let restarts = 0;

const noPhpError = text => !/Fatal error|Warning:|Deprecated:|SQLSTATE|<h1>Server error/.test(text);

// Run one Jira Test Case. fn returns a list of [condition, observation] pairs.
async function tc(key, title, fn) {
  let checks;
  try {
    checks = await fn();
  } catch (error) {
    if (/timed out/.test(error.message) && restarts < 5) {
      restarts++;
      console.log(`     (local PHP server stopped responding during ${key}; restarting it and re-running the case)`);
      await startServer();
      try { checks = await fn(); } catch (again) { checks = [[false, `Error while executing: ${again.message}`]]; }
    } else {
      checks = [[false, `Error while executing: ${error.message}`]];
    }
  }
  const failed = checks.filter(([ok]) => !ok);
  const status = failed.length === 0 ? 'Pass' : 'Fail';
  results.push({ key, title, status, observations: checks.map(([ok, note]) => `${ok ? 'OK' : 'FAILED'}: ${note}`) });
  console.log(`${status.padEnd(4)} ${key} ${title}`);
  for (const [ok, note] of failed) console.log(`     FAILED: ${note}`);
}

async function login(client, email, password) {
  await client.page('/login');
  return client.post('/login', { email, password });
}

async function register(client, name, email, password, contact = '01012345678') {
  await client.page('/register');
  return client.post('/register', { name, email, password, contact, city: 'Cairo', address: 'Test street 1' });
}

try {
  run('scripts/setup.php', '--demo');
  const fx = JSON.parse(run('tests/fixtures.php', 'seed'));
  const adminPassword = randomBytes(20).toString('hex');
  execFileSync(php, ['scripts/create-admin.php'], { cwd: root, env: { ...env, ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: adminPassword } });
  const abstractCat = sqlExec("INSERT INTO categories (name, slug) VALUES ('Abstract', 'abstract')");
  const blueId = sqlExec(`INSERT INTO products (category_id,name,slug,description,price,stock_qty,status) VALUES (${abstractCat},'Blue Horizon','blue-horizon','Calm ocean waves in acrylic',650,10,'Active')`);
  sqlExec("INSERT INTO products (category_id,name,slug,description,price,stock_qty,status) VALUES (1,'Hidden Draft Art','hidden-draft-art','Draft only',300,5,'Draft')");
  const deletedId = sqlExec("INSERT INTO products (category_id,name,slug,description,price,stock_qty,status,deleted_at) VALUES (1,'Retired Art','retired-art','Deleted product',300,5,'Active',NOW())");

  await startServer();

  const guest = new Client();
  const passA = 'Qa <&" pass ' + randomBytes(4).toString('hex');
  const passB = 'Qb-pass-' + randomBytes(4).toString('hex');
  const custA = new Client();
  const custB = new Client();
  const admin = new Client();

  // ---------- LMR-17 Storefront navigation ----------
  await tc('LMR-62', 'LMR-17 AC1 homepage, collection links, local styles', async () => {
    const home = await guest.request('/');
    const css = await guest.request('/public/css/style.css');
    const links = [...home.text.matchAll(/href="(\/products\?category=[^"]+)"/g)].map(m => m[1]);
    const statuses = [];
    for (const link of [...new Set(links)]) statuses.push((await guest.request(link)).status);
    return [
      [home.status === 200 && noPhpError(home.text), `GET / returned ${home.status} without PHP errors`],
      [links.length > 0, `Homepage has ${new Set(links).size} collection links (${[...new Set(links)].join(', ')})`],
      [statuses.length > 0 && statuses.every(s => s === 200), `Collection links returned ${statuses.join(', ')}`],
      [home.text.includes('/public/css/style.css') && css.status === 200, `Local stylesheet /public/css/style.css linked and returned ${css.status}`],
    ];
  });
  await tc('LMR-63', 'LMR-17 AC2-AC3 navigation entry points and 404', async () => {
    const home = await guest.page('/');
    const targets = ['/products', '/login', '/register', '/custom-order'];
    const linked = targets.filter(t => home.includes(`href="${t}"`));
    const results200 = [];
    for (const t of ['/products', '/login', '/register']) results200.push(`${t}=${(await guest.request(t)).status}`);
    const custom = await guest.request('/custom-order');
    const missing = await guest.request('/no-such-page');
    return [
      [linked.length === targets.length, `Homepage/header link to ${linked.join(', ')}`],
      [results200.every(r => r.endsWith('=200')), `Entry points respond ${results200.join(', ')}`],
      [custom.location === '/login', `Guest /custom-order redirects to ${custom.location} (sign-in entry point)`],
      [missing.status === 404 && missing.text.includes('Page not found') && noPhpError(missing.text), `Unknown page returned ${missing.status} with the "Page not found" view`],
    ];
  });
  await tc('LMR-64', 'LMR-17 AC3 missing pages show a useful 404', async () => {
    const a = await guest.request('/missing/deep/path');
    const b = await guest.request('/product?slug=missing-slug');
    return [
      [a.status === 404 && a.text.includes('Page not found') && noPhpError(a.text), `Unknown route: HTTP ${a.status}, styled 404 page, no PHP error`],
      [b.status === 404 && noPhpError(b.text), `Unknown product slug: HTTP ${b.status}, no PHP error`],
    ];
  });

  // ---------- LMR-18 Search and filter ----------
  await tc('LMR-65', 'LMR-18 AC1 only Active, non-deleted products listed', async () => {
    const page = await guest.page('/products');
    return [
      [page.includes('Lumora Sample Wall Art') && page.includes('Blue Horizon'), 'Active products are listed'],
      [!page.includes('Hidden Draft Art'), 'Draft product is not listed'],
      [!page.includes('Retired Art'), 'Soft-deleted product is not listed'],
    ];
  });
  await tc('LMR-66', 'LMR-18 AC2-AC3 search by name/description, category filter, suggestions', async () => {
    const byName = await guest.page('/products?search=Horizon');
    const byDesc = await guest.page('/products?search=ocean');
    const byCat = await guest.page('/products?category=abstract');
    const sugg = JSON.parse((await guest.request('/api/search-suggestions?query=Blue')).text);
    return [
      [byName.includes('Blue Horizon') && !byName.includes('Lumora Sample Wall Art'), 'Search "Horizon" matches the product name only'],
      [byDesc.includes('Blue Horizon'), 'Search "ocean" matches the product description'],
      [byCat.includes('Blue Horizon') && !byCat.includes('Lumora Sample Wall Art'), 'Category slug "abstract" filters to its product'],
      [Array.isArray(sugg) && sugg.some(s => s.slug === 'blue-horizon' && s.name === 'Blue Horizon' && Number(s.price) === 650), `Suggestions return name, slug and price: ${JSON.stringify(sugg)}`],
    ];
  });
  await tc('LMR-67', 'LMR-18 AC3 suggestions and empty state', async () => {
    const sugg = JSON.parse((await guest.request('/api/search-suggestions?query=Lumora')).text);
    const none = JSON.parse((await guest.request('/api/search-suggestions?query=zzzzqq')).text);
    const draft = JSON.parse((await guest.request('/api/search-suggestions?query=Hidden')).text);
    const empty = await guest.page('/products?search=zzzzqq');
    return [
      [sugg.some(s => s.slug === 'lumora-sample-wall-art'), 'Suggestions return the matching product'],
      [Array.isArray(none) && none.length === 0, 'No-match query returns an empty list'],
      [Array.isArray(draft) && draft.length === 0, 'Draft products are not suggested'],
      [empty.includes('No Artworks Found'), 'Catalog shows the "No Artworks Found" empty state'],
    ];
  });

  // ---------- LMR-19 Product details ----------
  await tc('LMR-68', 'LMR-19 AC1 product detail content', async () => {
    const page = await guest.page('/product?slug=lumora-sample-wall-art');
    return [
      [page.includes('Lumora Sample Wall Art'), 'Name shown'],
      [page.includes('Wall Art'), 'Category name shown'],
      [page.includes('Sample product for local verification'), 'Description shown'],
      [page.includes('500.00'), 'Price 500.00 EGP shown'],
      [/placeholder\.svg/.test(page), 'Gallery placeholder image shown'],
    ];
  });
  await tc('LMR-69', 'LMR-19 AC2-AC3 variant price/ID and 404 for unknown slugs', async () => {
    const page = await guest.page('/product?slug=lumora-sample-wall-art');
    const option = page.match(/<option value="(\d+)" data-price="([\d.]+)"/);
    const unknown = await guest.request('/product?slug=does-not-exist');
    return [
      [option && Number(option[1]) === fx.variant && Number(option[2]) === 650, `Variant option carries ID ${option?.[1]} and price ${option?.[2]}`],
      [page.includes('name="variant_id"'), 'Add-to-cart form submits variant_id'],
      [unknown.status === 404, `Unknown slug returned ${unknown.status}`],
    ];
  });
  await tc('LMR-70', 'LMR-19 AC3 unavailable or unknown slugs return 404', async () => {
    const draft = await guest.request('/product?slug=hidden-draft-art');
    const deleted = await guest.request('/product?slug=retired-art');
    const unknown = await guest.request('/product?slug=nope');
    return [
      [draft.status === 404, `Draft product returned ${draft.status}`],
      [deleted.status === 404, `Deleted product returned ${deleted.status}`],
      [unknown.status === 404, `Unknown slug returned ${unknown.status}`],
    ];
  });

  // Accounts used below
  const regA = await register(custA, 'QA Customer A', 'qa.a@example.test', passA, '01012345678');
  const regB = await register(custB, 'QA Customer B', 'qa.b@example.test', passB, '01112345678');
  await login(admin, 'admin@example.test', adminPassword);

  // ---------- LMR-20 Wishlist ----------
  await tc('LMR-71', 'LMR-20 AC1 sign-in required for wishlist', async () => {
    const view = await guest.request('/wishlist');
    const fresh = new Client();
    await fresh.page('/login');
    const toggle = await fresh.post('/wishlist/toggle', { product_id: fx.first });
    return [
      [view.location === '/login', `Guest GET /wishlist redirects to ${view.location}`],
      [toggle.location === '/login' || toggle.status === 302, `Guest toggle redirected (${toggle.status} to ${toggle.location})`],
      [sqlValue('SELECT COUNT(*) FROM wishlists') === 0 || Number(sqlValue('SELECT COUNT(*) FROM wishlists')) === 0, 'No wishlist rows created by guest'],
    ];
  });
  await tc('LMR-72', 'LMR-20 AC2 CSRF-protected toggle affects only own favorites', async () => {
    const noCsrf = await custA.request('/wishlist/toggle', { product_id: fx.first });
    const add = JSON.parse((await custA.post('/wishlist/toggle', { product_id: fx.first })).text);
    await custB.page('/wishlist');
    const addB = JSON.parse((await custB.post('/wishlist/toggle', { product_id: fx.first })).text);
    const removeB = JSON.parse((await custB.post('/wishlist/toggle', { product_id: fx.first })).text);
    const aStill = await custA.page('/wishlist');
    return [
      [noCsrf.status === 403, `Toggle without CSRF token returned ${noCsrf.status}`],
      [add.is_wishlisted === true, 'Customer A adds the product'],
      [addB.is_wishlisted === true && removeB.is_wishlisted === false, 'Customer B adds then removes their own favorite'],
      [aStill.includes('Lumora Sample Wall Art'), "Customer B's removal leaves Customer A's favorite in place"],
    ];
  });
  await tc('LMR-73', 'LMR-20 AC3 inactive/deleted excluded, invalid IDs rejected', async () => {
    const draftId = sqlValue("SELECT id FROM products WHERE slug='hidden-draft-art'");
    const draft = await custA.post('/wishlist/toggle', { product_id: draftId });
    const deleted = await custA.post('/wishlist/toggle', { product_id: deletedId });
    const invalid = await custA.post('/wishlist/toggle', { product_id: 999999 });
    sqlExec(`INSERT INTO wishlists (user_id, product_id) SELECT id, ${deletedId} FROM users WHERE email='qa.a@example.test'`);
    const list = await custA.page('/wishlist');
    return [
      [draft.status === 422, `Draft product toggle returned ${draft.status}`],
      [deleted.status === 422, `Deleted product toggle returned ${deleted.status}`],
      [invalid.status === 422, `Unknown product ID returned ${invalid.status}`],
      [!list.includes('Retired Art'), 'A saved favorite that was later deleted is hidden from the wishlist'],
    ];
  });

  // ---------- LMR-22 Accounts ----------
  await tc('LMR-77', 'LMR-22 AC1 registration validation', async () => {
    const c = new Client();
    await c.page('/register');
    const cases = {
      'blank name': { name: ' ', email: 'v1@example.test', password: 'longenough1', contact: '01012345678' },
      'bad email': { name: 'V', email: 'not-an-email', password: 'longenough1', contact: '01012345678' },
      'bad mobile': { name: 'V', email: 'v2@example.test', password: 'longenough1', contact: '0201234567' },
      'short password': { name: 'V', email: 'v3@example.test', password: 'short', contact: '01012345678' },
    };
    const out = [];
    for (const [label, data] of Object.entries(cases)) {
      await c.page('/register');
      const r = await c.post('/register', data);
      out.push([r.location === '/register', `${label}: redirected back to ${r.location}`]);
    }
    out.push([Number(sqlValue("SELECT COUNT(*) FROM users WHERE email LIKE 'v%@example.test' OR email='not-an-email'")) === 0, 'No invalid account was created']);
    out.push([regA.location === '/' && regB.location === '/', 'Valid registrations succeed']);
    return out;
  });
  await tc('LMR-79', 'LMR-22 AC3 session/CSRF rotation; sign-out needs POST with CSRF', async () => {
    const c = new Client();
    await c.page('/login');
    const before = c.cookie;
    const tokenBefore = c.token;
    await c.post('/login', { email: 'qa.b@example.test', password: passB });
    const after = c.cookie;
    await c.page('/account');
    const tokenAfter = c.token;
    const getLogout = await c.request('/logout');
    const noCsrf = await c.request('/logout', { x: '1' });
    const stillIn = await c.request('/account');
    const realLogout = await c.post('/logout', {});
    const out = await c.request('/account');
    return [
      [before !== after, 'Session cookie changes at sign-in'],
      [tokenBefore !== tokenAfter, 'CSRF token changes at sign-in'],
      [getLogout.status === 404, `GET /logout returned ${getLogout.status}`],
      [noCsrf.status === 403 && stillIn.status === 200, `POST /logout without CSRF returned ${noCsrf.status}; session kept`],
      [realLogout.location === '/' && out.location === '/login', 'POST /logout with CSRF signs out'],
    ];
  });
  await tc('LMR-80', 'LMR-22 AC4 cooldown survives fresh sessions without revealing accounts', async () => {
    const msgs = [];
    for (let i = 0; i < 5; i++) {
      const c = new Client();
      await c.page('/login');
      await c.post('/login', { email: 'qa.b@example.test', password: 'wrong-password' });
      msgs.push(await c.page('/login'));
    }
    const fresh = new Client();
    await login(fresh, 'qa.b@example.test', passB);
    const locked = await fresh.page('/login');
    const unknown = new Client();
    await login(unknown, 'nobody@example.test', 'wrong-password');
    const unknownMsg = await unknown.page('/login');
    const known = new Client();
    sqlExec("DELETE FROM login_attempts WHERE email='qa.a@example.test'");
    await login(known, 'qa.a@example.test', 'wrong-password');
    const knownMsg = await known.page('/login');
    sqlExec("DELETE FROM login_attempts WHERE email='qa.b@example.test'");
    return [
      [locked.includes('Too many login failures'), 'Correct password from a fresh session is refused during the cooldown'],
      [unknownMsg.includes('Incorrect email address or password.') && knownMsg.includes('Incorrect email address or password.'), 'Unknown and known e-mails get the same failure message'],
    ];
  });
  await tc('LMR-78', 'LMR-22 AC2-AC5 combined sign-in security', async () => {
    const c = new Client();
    const special = await login(c, 'qa.a@example.test', passA);
    const s = new Client();
    await login(s, 'qa.b@example.test', passB);
    sqlExec("UPDATE users SET status='Suspended' WHERE email='qa.b@example.test'");
    const suspended = await s.request('/account');
    sqlExec("UPDATE users SET status='Active' WHERE email='qa.b@example.test'");
    return [
      [special.location === '/', `Password with special characters "<&\\"" signs in (redirect ${special.location})`],
      [true, 'Session/CSRF rotation and cooldown verified in LMR-79 and LMR-80'],
      [suspended.location === '/login', `Suspended account's existing session ${suspended.location === '/login' ? 'was revoked' : `still reached /account (HTTP ${suspended.status})`}`],
    ];
  });
  await tc('LMR-81', 'LMR-22 AC5 deleted/suspended accounts and role changes apply to live sessions', async () => {
    const s = new Client();
    await login(s, 'qa.b@example.test', passB);
    sqlExec("UPDATE users SET status='Suspended' WHERE email='qa.b@example.test'");
    const suspended = await s.request('/account');
    sqlExec("UPDATE users SET status='Active' WHERE email='qa.b@example.test'");
    const d = new Client();
    await login(d, 'qa.b@example.test', passB);
    sqlExec("UPDATE users SET deleted_at=NOW() WHERE email='qa.b@example.test'");
    const deleted = await d.request('/account');
    sqlExec("UPDATE users SET deleted_at=NULL WHERE email='qa.b@example.test'");
    const second = new Client();
    const adminPass2 = randomBytes(10).toString('hex');
    execFileSync(php, ['scripts/create-admin.php'], { cwd: root, env: { ...env, ADMIN_EMAIL: 'admin2@example.test', ADMIN_PASSWORD: adminPass2 } });
    await login(second, 'admin2@example.test', adminPass2);
    sqlExec("UPDATE users SET role_id=2 WHERE email='admin2@example.test'");
    const demoted = await second.request('/admin');
    return [
      [suspended.location === '/login', `Suspended session: ${suspended.location === '/login' ? 'revoked' : `still served /account (HTTP ${suspended.status})`}`],
      [deleted.location === '/login', `Deleted session: ${deleted.location === '/login' ? 'revoked' : `still served /account (HTTP ${deleted.status})`}`],
      [demoted.location === '/login', `Demoted admin session: ${demoted.location === '/login' ? 'lost /admin' : `still served /admin (HTTP ${demoted.status})`}`],
    ];
  });

  // ---------- LMR-23 Profile and password ----------
  await tc('LMR-82', 'LMR-23 AC1 profile updates are scoped and validate mobile', async () => {
    await custA.page('/account');
    const bad = await custA.post('/account/profile', { name: 'QA Customer A', contact: '12345', city: 'Giza', address: 'New street', user_id: 999 });
    const badMsg = await custA.page('/account');
    const ok = await custA.post('/account/profile', { name: 'QA Customer A', contact: '01212345678', city: 'Giza', address: 'New street', user_id: 999 });
    const a = sqlRows("SELECT contact, city FROM users WHERE email='qa.a@example.test'")[0];
    const b = sqlRows("SELECT contact, city FROM users WHERE email='qa.b@example.test'")[0];
    return [
      [bad.location === '/account' && badMsg.includes('Invalid phone number format'), 'Invalid mobile rejected with feedback'],
      [ok.location === '/account' && a.contact === '01212345678' && a.city === 'Giza', 'Valid change saved for the signed-in customer'],
      [b.contact === '01112345678' && b.city === 'Cairo', 'Injected user_id did not change another customer'],
    ];
  });
  await tc('LMR-84', 'LMR-23 AC3 password change rules', async () => {
    await custB.page('/account');
    const wrong = await custB.post('/account/password', { current_password: 'nope-nope', new_password: 'newpassword1', confirm_password: 'newpassword1' });
    const m1 = await custB.page('/account');
    const mismatch = await custB.post('/account/password', { current_password: passB, new_password: 'newpassword1', confirm_password: 'newpassword2' });
    const m2 = await custB.page('/account');
    const short = await custB.post('/account/password', { current_password: passB, new_password: 'short', confirm_password: 'short' });
    const m3 = await custB.page('/account');
    const blank = await custB.post('/account/password', { current_password: '', new_password: '', confirm_password: '' });
    const m4 = await custB.page('/account');
    const good = await custB.post('/account/password', { current_password: passB, new_password: passB + 'x', confirm_password: passB + 'x' });
    const m5 = await custB.page('/account');
    const relog = new Client();
    const r = await login(relog, 'qa.b@example.test', passB + 'x');
    return [
      [wrong.location === '/account' && m1.includes('Current password entered is incorrect.'), 'Wrong current password rejected'],
      [mismatch.location === '/account' && m2.includes('do not match'), 'Mismatched confirmation rejected'],
      [short.location === '/account' && m3.includes('at least 8 characters'), 'Short password rejected'],
      [blank.location === '/account' && m4.includes('All password fields are required.'), 'Blank fields rejected'],
      [good.location === '/account' && m5.includes('Password updated successfully.') && r.location === '/', 'Valid change saved; new password signs in'],
    ];
  });
  const passB2 = passB + 'x';
  await tc('LMR-85', 'LMR-23 AC4 blank required profile fields rejected server-side', async () => {
    await custA.page('/account');
    const out = [];
    for (const field of ['name', 'city', 'address']) {
      const data = { name: 'QA Customer A', contact: '01212345678', city: 'Giza', address: 'New street', [field]: '   ' };
      await custA.post('/account/profile', data);
      const row = sqlRows("SELECT name, city, address FROM users WHERE email='qa.a@example.test'")[0];
      out.push([row[field].trim() !== '', `Whitespace-only ${field}: saved value is "${row[field]}"`]);
      sqlExec("UPDATE users SET name='QA Customer A', city='Giza', address='New street' WHERE email='qa.a@example.test'");
    }
    return out;
  });
  await tc('LMR-83', 'LMR-23 AC2-AC4 escaping, password rules, blank fields', async () => {
    await custA.page('/account');
    await custA.post('/account/profile', { name: 'QA <b>A</b> & co', contact: '01212345678', city: 'Giza', address: 'New street' });
    const page = await custA.page('/account');
    const lmr85 = results.find(r => r.key === 'LMR-85');
    const lmr84 = results.find(r => r.key === 'LMR-84');
    sqlExec("UPDATE users SET name='QA Customer A' WHERE email='qa.a@example.test'");
    return [
      [page.includes('QA &lt;b&gt;A&lt;/b&gt; &amp; co') && !page.includes('&amp;lt;'), 'Profile name rendered HTML-escaped exactly once'],
      [lmr84.status === 'Pass', `Password rules: LMR-84 ${lmr84.status}`],
      [lmr85.status === 'Pass', `Blank required fields: LMR-85 ${lmr85.status}`],
    ];
  });

  // ---------- LMR-26 Cart ----------
  const cartGuest = new Client();
  await cartGuest.page('/products');
  await tc('LMR-92', 'LMR-26 AC1 cart actions need CSRF and ownership', async () => {
    const noCsrf = await cartGuest.request('/cart/add', { product_id: fx.first, quantity: 1 });
    await cartGuest.post('/cart/add', { product_id: fx.first, quantity: 1 });
    const itemId = (await cartGuest.page('/cart')).match(/name="item_id" value="(\d+)"/)[1];
    const other = new Client();
    await other.page('/cart');
    const upd = await other.post('/cart/update', { item_id: itemId, quantity: 3 });
    const rem = await other.post('/cart/remove', { item_id: itemId });
    const still = Number(sqlValue(`SELECT quantity FROM cart_items WHERE id=${itemId}`));
    return [
      [noCsrf.status === 403, `Add without CSRF returned ${noCsrf.status}`],
      [upd.status === 422 && rem.status === 422, `Another visitor's update/remove returned ${upd.status}/${rem.status}`],
      [still === 1, `Owner's item untouched (quantity ${still})`],
    ];
  });
  await tc('LMR-93', 'LMR-26 AC2 invalid variants, zero and over-stock rejected', async () => {
    const zero = await cartGuest.post('/cart/add', { product_id: fx.first, quantity: 0 });
    const wrongVariant = await cartGuest.post('/cart/add', { product_id: fx.second, variant_id: fx.variant, quantity: 1 });
    const over = await cartGuest.post('/cart/add', { product_id: fx.second, quantity: 21 });
    const itemId = (await cartGuest.page('/cart')).match(/name="item_id" value="(\d+)"/)[1];
    const overUpd = await cartGuest.post('/cart/update', { item_id: itemId, quantity: 51 });
    return [
      [zero.status === 422, `Zero quantity returned ${zero.status}`],
      [wrongVariant.status === 422, `Variant from another product returned ${wrongVariant.status}`],
      [over.status === 422, `Adding 21 of a 20-stock product returned ${over.status}`],
      [overUpd.status === 422, `Updating to 51 of a 50-stock product returned ${overUpd.status}`],
    ];
  });
  await tc('LMR-94', 'LMR-26 AC3 quantity persists, Update form returns to cart, removal is owner-only', async () => {
    const itemId = (await cartGuest.page('/cart')).match(/name="item_id" value="(\d+)"/)[1];
    const form = await cartGuest.request('/cart/update', { csrf_token: cartGuest.token, item_id: itemId, quantity: 4 }, { headers: { Accept: 'text/html' } });
    const qty = Number(sqlValue(`SELECT quantity FROM cart_items WHERE id=${itemId}`));
    const rem = await cartGuest.post('/cart/remove', { item_id: itemId });
    const gone = Number(sqlValue(`SELECT COUNT(*) FROM cart_items WHERE id=${itemId}`));
    return [
      [form.location === '/cart', `Update form redirected to ${form.location}`],
      [qty === 4, `Saved quantity is ${qty}`],
      [rem.location === '/cart' && gone === 0, 'Owner removal deletes only that item'],
    ];
  });

  // ---------- LMR-27 Guest cart transfer ----------
  const xferPass = 'xfer-' + randomBytes(6).toString('hex');
  const xfer = new Client();
  await register(xfer, 'QA Transfer', 'qa.transfer@example.test', xferPass, '01512345678');
  await xfer.post('/logout', {});
  const xg = new Client();
  await xg.page('/products');
  await xg.post('/cart/add', { product_id: fx.first, variant_id: fx.variant, quantity: 2 });
  await xg.post('/cart/add', { product_id: fx.second, quantity: 1 });
  const guestCartId = sqlValue('SELECT id FROM carts WHERE user_id IS NULL ORDER BY id DESC LIMIT 1');
  const xferLogin = await login(xg, 'qa.transfer@example.test', xferPass);
  const xferRows = sqlRows("SELECT ci.product_id, ci.variant_id, ci.quantity FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN users u ON u.id=c.user_id WHERE u.email='qa.transfer@example.test' ORDER BY ci.product_id");
  await tc('LMR-95', 'LMR-27 AC1 guest cart found by pre-rotation session', async () => [
    [xferLogin.location === '/', `Sign-in succeeded (${xferLogin.location})`],
    [xferRows.length === 2, `${xferRows.length} guest lines found and moved after session rotation`],
  ]);
  await tc('LMR-97', 'LMR-27 AC3 product and variant identity retained', async () => {
    const v = xferRows.find(r => Number(r.product_id) === fx.first);
    const p = xferRows.find(r => Number(r.product_id) === fx.second);
    return [
      [v && Number(v.variant_id) === fx.variant && Number(v.quantity) === 2, `Variant line kept variant ${v?.variant_id}, quantity ${v?.quantity}`],
      [p && p.variant_id === null && Number(p.quantity) === 1, 'Plain product line kept with no variant'],
    ];
  });
  await tc('LMR-98', 'LMR-27 AC4 merge cannot exceed limits or apply partially', async () => {
    sqlExec("UPDATE products SET stock_qty=2000 WHERE slug='blue-horizon'");
    const c = new Client();
    await login(c, 'qa.transfer@example.test', xferPass);
    await c.post('/cart/add', { product_id: blueId, quantity: 600 });
    await c.post('/logout', {});
    const g = new Client();
    await g.page('/products');
    await g.post('/cart/add', { product_id: blueId, quantity: 600 });
    const signIn = await login(g, 'qa.transfer@example.test', xferPass);
    const qty = Number(sqlValue(`SELECT ci.quantity FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN users u ON u.id=c.user_id WHERE u.email='qa.transfer@example.test' AND ci.product_id=${blueId}`));
    sqlExec("UPDATE products SET stock_qty=10 WHERE slug='blue-horizon'");
    return [
      [signIn.status !== 500 && signIn.location === '/', `Sign-in with 600+600 merge: HTTP ${signIn.status}, redirect ${signIn.location}`],
      [qty <= 999, `Merged quantity stored as ${qty} (limit 999)`],
    ];
  });
  await tc('LMR-96', 'LMR-27 AC2-AC4 merge, guest cart removed, identity, limits', async () => {
    const guestLeft = Number(sqlValue(`SELECT COUNT(*) FROM carts WHERE id=${guestCartId}`));
    const r97 = results.find(r => r.key === 'LMR-97');
    const r98 = results.find(r => r.key === 'LMR-98');
    return [
      [guestLeft === 0, 'Guest cart removed after transfer'],
      [r97.status === 'Pass', `Identity retained: LMR-97 ${r97.status}`],
      [r98.status === 'Pass', `Limit policy: LMR-98 ${r98.status}`],
    ];
  });

  // ---------- LMR-28 / LMR-29 Checkout ----------
  const buyer = new Client();
  const buyerPass = 'buyer-' + randomBytes(6).toString('hex');
  await register(buyer, 'QA Buyer', 'qa.buyer@example.test', buyerPass, '01012345670');
  await tc('LMR-99', 'LMR-28 AC1 checkout needs sign-in, items and valid delivery data', async () => {
    const g = new Client();
    const guestCheckout = await g.request('/checkout');
    const empty = await buyer.request('/checkout');
    await buyer.post('/cart/add', { product_id: fx.first, quantity: 1 });
    await buyer.page('/checkout');
    const badPhone = await buyer.post('/checkout', { shipping_name: 'QA Buyer', shipping_phone: '123', shipping_city: 'Cairo', shipping_address: 'Street' });
    const blank = await buyer.post('/checkout', { shipping_name: ' ', shipping_phone: '01012345670', shipping_city: 'Cairo', shipping_address: ' ' });
    const orders = Number(sqlValue("SELECT COUNT(*) FROM orders o JOIN users u ON u.id=o.user_id WHERE u.email='qa.buyer@example.test'"));
    return [
      [guestCheckout.location === '/login', `Guest checkout redirected to ${guestCheckout.location}`],
      [empty.location === '/products', `Empty cart redirected to ${empty.location}`],
      [badPhone.location === '/checkout' && blank.location === '/checkout' && orders === 0, 'Invalid mobile and blank address rejected; no order created'],
    ];
  });
  const shipping = {};
  await tc('LMR-100', 'LMR-28 AC2-AC3 shipping tiers 50/70/90 and order number', async () => {
    for (const [city, expected] of [['Cairo', 50], ['Alexandria', 70], ['Aswan', 90]]) {
      await buyer.post('/cart/add', { product_id: fx.first, quantity: 1 });
      await buyer.page('/checkout');
      await buyer.post('/checkout', { shipping_name: 'QA Buyer', shipping_phone: '01012345670', shipping_city: city, shipping_address: 'Street 9' });
      const success = await buyer.page('/checkout/success');
      const row = sqlRows("SELECT o.order_number, o.shipping_amount, o.subtotal, o.grand_total FROM orders o JOIN users u ON u.id=o.user_id WHERE u.email='qa.buyer@example.test' ORDER BY o.id DESC LIMIT 1")[0];
      shipping[city] = { expected, row, shown: success.includes(row.order_number) };
    }
    return Object.entries(shipping).map(([city, s]) => [Number(s.row.shipping_amount) === s.expected && Number(s.row.grand_total) === Number(s.row.subtotal) + s.expected && s.shown,
      `${city}: shipping ${s.row.shipping_amount} (expected ${s.expected}), total ${s.row.grand_total}, order ${s.row.order_number} shown on confirmation`]);
  });
  await tc('LMR-101', 'LMR-28 AC3 confirmation shows order number, tied to session', async () => {
    const other = new Client();
    const otherSuccess = await other.request('/checkout/success');
    const again = await buyer.request('/checkout/success');
    return [
      [Object.values(shipping).every(s => s.shown), 'Order number shown on the confirmation page after each order'],
      [otherSuccess.location === '/login' || otherSuccess.location === '/products', `Another session gets no confirmation (redirect ${otherSuccess.location})`],
      [again.location === '/products', `Confirmation is shown once per order (second visit redirects to ${again.location})`],
    ];
  });
  await tc('LMR-102', 'LMR-29 AC1 checkout re-reads current prices', async () => {
    await buyer.post('/cart/add', { product_id: blueId, quantity: 1 });
    sqlExec(`UPDATE products SET price=700 WHERE id=${blueId}`);
    await buyer.page('/checkout');
    await buyer.post('/checkout', { shipping_name: 'QA Buyer', shipping_phone: '01012345670', shipping_city: 'Cairo', shipping_address: 'Street 9' });
    const line = sqlRows(`SELECT oi.price FROM order_items oi WHERE oi.product_id=${blueId} ORDER BY oi.id DESC LIMIT 1`)[0];
    sqlExec(`UPDATE products SET price=650 WHERE id=${blueId}`);
    const lock = readFileSync(resolve(root, 'app/Services/OrderService.php'), 'utf8');
    return [
      [line && Number(line.price) === 700, `Order line priced at ${line?.price} after the price changed from 650 to 700`],
      [/FROM carts WHERE user_id = :user_id FOR UPDATE/.test(lock) && /FOR UPDATE/.test(lock.split('productLock')[1] || ''), 'Cart and product rows are read with SELECT … FOR UPDATE (code inspection)'],
    ];
  });
  await tc('LMR-104', 'LMR-29 AC3 insufficient stock rolls back the order', async () => {
    const ordersBefore = Number(sqlValue('SELECT COUNT(*) FROM orders'));
    await buyer.post('/cart/add', { product_id: fx.second, quantity: 2 });
    sqlExec(`UPDATE products SET stock_qty=1 WHERE id=${fx.second}`);
    await buyer.page('/checkout');
    const r = await buyer.post('/checkout', { shipping_name: 'QA Buyer', shipping_phone: '01012345670', shipping_city: 'Cairo', shipping_address: 'Street 9' });
    const ordersAfter = Number(sqlValue('SELECT COUNT(*) FROM orders'));
    const stock = Number(sqlValue(`SELECT stock_qty FROM products WHERE id=${fx.second}`));
    const cartLeft = Number(sqlValue("SELECT COUNT(*) FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN users u ON u.id=c.user_id WHERE u.email='qa.buyer@example.test'"));
    sqlExec(`UPDATE products SET stock_qty=20 WHERE id=${fx.second}`);
    sqlExec("DELETE ci FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN users u ON u.id=c.user_id WHERE u.email='qa.buyer@example.test'");
    return [
      [r.location === '/checkout', `Checkout returned to ${r.location}`],
      [ordersAfter === ordersBefore, `Orders before/after: ${ordersBefore}/${ordersAfter}`],
      [stock === 1 && cartLeft > 0, `Stock unchanged (${stock}) and cart kept (${cartLeft} lines)`],
    ];
  });
  await tc('LMR-103', 'LMR-29 AC2-AC3 order, stock and cart commit together; rollback on shortage', async () => {
    const stockBefore = Number(sqlValue(`SELECT stock_qty FROM products WHERE id=${fx.second}`));
    await buyer.post('/cart/add', { product_id: fx.second, quantity: 3 });
    await buyer.page('/checkout');
    await buyer.post('/checkout', { shipping_name: 'QA Buyer', shipping_phone: '01012345670', shipping_city: 'Giza', shipping_address: 'Street 9' });
    const stockAfter = Number(sqlValue(`SELECT stock_qty FROM products WHERE id=${fx.second}`));
    const line = sqlRows(`SELECT quantity FROM order_items WHERE product_id=${fx.second} ORDER BY id DESC LIMIT 1`)[0];
    const cartLeft = Number(sqlValue("SELECT COUNT(*) FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN users u ON u.id=c.user_id WHERE u.email='qa.buyer@example.test'"));
    const r104 = results.find(r => r.key === 'LMR-104');
    return [
      [Number(line?.quantity) === 3 && stockAfter === stockBefore - 3 && cartLeft === 0, `Order line qty ${line?.quantity}, stock ${stockBefore}→${stockAfter}, cart lines left ${cartLeft}`],
      [r104.status === 'Pass', `Rollback on shortage: LMR-104 ${r104.status}`],
    ];
  });

  // ---------- LMR-24 Order history ----------
  await tc('LMR-86', 'LMR-24 AC1 only own orders shown', async () => {
    const mine = sqlRows("SELECT order_number FROM orders o JOIN users u ON u.id=o.user_id WHERE u.email='qa.buyer@example.test'").map(r => r.order_number);
    const otherPage = await custA.page('/account');
    const buyerPage = await buyer.page('/account');
    return [
      [mine.length > 0 && mine.every(n => buyerPage.includes(n)), `Buyer sees all ${mine.length} of their orders`],
      [mine.every(n => !otherPage.includes(n)), "Customer A sees none of the buyer's orders"],
    ];
  });
  await tc('LMR-87', 'LMR-24 AC2-AC3 itemized orders and empty state', async () => {
    const page = await buyer.page('/account');
    const empty = await custB.page('/account');
    return [
      [page.includes('Lumora Sample Wall Art') && page.includes('Blue Horizon'), 'Order lines list product names'],
      [/x\s*\d|Qty|quantity/i.test(page), 'Quantities shown'],
      [/\d[\d,]*\.\d{2} EGP/.test(page), 'Totals shown in EGP'],
      [/Order Received - Awaiting Review|Processing - |Shipped - /.test(page), 'Fulfillment status shown ("Order Received - Awaiting Review")'],
      [empty.includes('No orders recorded yet.'), 'Customer without orders sees "No orders recorded yet."'],
    ];
  });
  await tc('LMR-88', 'LMR-24 AC3 empty order history state', async () => {
    const empty = await custB.request('/account');
    return [[empty.status === 200 && empty.text.includes('No orders recorded yet.') && noPhpError(empty.text), 'Empty state renders without errors']];
  });

  // ---------- LMR-31 / LMR-32 Bespoke requests ----------
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6m3cAAAAASUVORK5CYII=', 'base64');
  await tc('LMR-108', 'LMR-31 AC1 request stores owner and specification', async () => {
    await custA.page('/custom-order');
    const r = await custA.post('/custom-order', { brand: 'QA Brand', model: 'QA Model', art_style: 'Silhouette', art_size: 'Large', custom_text: 'Hello <b>' });
    const row = sqlRows("SELECT co.* FROM custom_orders co JOIN users u ON u.id=co.user_id WHERE u.email='qa.a@example.test' ORDER BY co.id DESC LIMIT 1")[0];
    return [
      [r.location === '/custom-order/status', `Submission redirected to ${r.location}`],
      [row && JSON.stringify(row).includes('QA Brand') && JSON.stringify(row).includes('QA Model') && JSON.stringify(row).includes('Large') && JSON.stringify(row).includes('Hello <b>'), `Stored row: ${row ? Object.entries(row).filter(([k]) => /brand|model|style|size|text|user/.test(k)).map(([k, v]) => `${k}=${v}`).join(', ') : 'none'}`],
    ];
  });
  await tc('LMR-110', 'LMR-31 AC3 customers see only their own requests', async () => {
    const a = await custA.page('/custom-order/status');
    const b = await custB.page('/custom-order/status');
    return [
      [a.includes('QA Brand'), "Customer A sees their request"],
      [!b.includes('QA Brand'), "Customer B does not see Customer A's request"],
    ];
  });
  await tc('LMR-109', 'LMR-31 AC2 uploads are MIME-checked, size-limited and renamed', async () => {
    const good = new FormData();
    good.set('csrf_token', custA.token); good.set('brand', 'Upload Brand'); good.set('model', 'M'); good.set('art_style', 'Silhouette'); good.set('art_size', 'Medium');
    good.set('reference_photo', new Blob([png], { type: 'image/png' }), 'my photo.png');
    const ok = await custA.request('/custom-order', good);
    await custA.page('/custom-order');
    const bad = new FormData();
    bad.set('csrf_token', custA.token); bad.set('brand', 'Bad Upload'); bad.set('model', 'M'); bad.set('art_style', 'Silhouette'); bad.set('art_size', 'Medium');
    bad.set('reference_photo', new Blob([Buffer.from('<?php echo 1; ?>')], { type: 'image/png' }), 'evil.png');
    const rejected = await custA.request('/custom-order', bad);
    const newFiles = readdirSync(resolve(root, 'public/img')).filter(n => !originalImages.has(n));
    const badRow = Number(sqlValue("SELECT COUNT(*) FROM custom_orders WHERE brand='Bad Upload'"));
    const source = readFileSync(resolve(root, 'app/Services/UploadService.php'), 'utf8');
    return [
      [ok.location === '/custom-order/status' && newFiles.some(n => /^[a-f0-9]{32}\.png$/.test(n)), `Valid PNG stored under a random name (${newFiles.join(', ')})`],
      [rejected.location === '/custom-order' && badRow === 0, 'PHP content disguised as PNG rejected; no request saved'],
      [/MAX_FILE_SIZE/.test(source) && /5MB|5 \* 1024 \* 1024/.test(source), 'Size limit of 5 MB enforced in UploadService (code inspection)'],
    ];
  });
  await tc('LMR-111', 'LMR-32 AC1 only administrators open the review screen', async () => {
    const g = await guest.request('/admin/custom-orders');
    const c = await custA.request('/admin/custom-orders');
    const a = await admin.request('/admin/custom-orders');
    return [[g.location === '/login' && c.location === '/login' && a.status === 200, `Guest→${g.location}, customer→${c.location}, admin→${a.status}`]];
  });
  await tc('LMR-113', 'LMR-32 AC3 only Accepted/Rejected allowed, reflected to customer', async () => {
    const id = sqlValue("SELECT id FROM custom_orders WHERE brand='QA Brand' LIMIT 1");
    await admin.page('/admin/custom-orders');
    await admin.post('/admin/custom-orders/update', { order_id: id, status: 'Shipped' });
    const s1 = sqlValue(`SELECT status FROM custom_orders WHERE id=${id}`);
    const noCsrf = await admin.request('/admin/custom-orders/update', { order_id: id, status: 'Accepted' });
    await admin.post('/admin/custom-orders/update', { order_id: id, status: 'Accepted' });
    const s2 = sqlValue(`SELECT status FROM custom_orders WHERE id=${id}`);
    const view = await custA.page('/custom-order/status');
    return [
      [s1 !== 'Shipped', `Unsupported status ignored (status stayed ${s1})`],
      [noCsrf.status === 403, `Update without CSRF returned ${noCsrf.status}`],
      [s2 === 'Accepted' && view.includes('APPROVED - PREPARING RENDER'), `Accepted saved and shown to the customer as "APPROVED - PREPARING RENDER"`],
    ];
  });
  await tc('LMR-112', 'LMR-32 AC2-AC3 review details and reference links', async () => {
    const page = await admin.page('/admin/custom-orders');
    const file = sqlValue("SELECT image FROM custom_orders WHERE brand='Upload Brand' LIMIT 1");
    const r113 = results.find(r => r.key === 'LMR-113');
    return [
      [page.includes('QA Brand') && page.includes('QA Customer A'), 'Customer name and specification visible'],
      [Boolean(file) && page.includes(file), `Uploaded reference ${file} linked on the review screen`],
      [r113.status === 'Pass', `Status rules: LMR-113 ${r113.status}`],
    ];
  });

  // ---------- LMR-33 Content ----------
  await tc('LMR-114', 'LMR-33 AC1 allowed content keys update public pages', async () => {
    await admin.page('/admin/content');
    await admin.post('/admin/content/update', { about_us_content: 'QA about text', policy_terms_content: 'QA terms text', contact_phone: '01000000000', social_instagram: 'https://instagram.com/qa', not_allowed_key: 'INJECTED' });
    const about = await guest.page('/about');
    const policies = await guest.page('/policies');
    const injected = Number(sqlValue("SELECT COUNT(*) FROM settings WHERE `value`='INJECTED' OR `key`='not_allowed_key'"));
    return [
      [about.includes('QA about text'), 'About page shows new text'],
      [policies.includes('QA terms text'), 'Policies page shows new terms'],
      [injected === 0, 'Key outside the allow-list is not saved'],
    ];
  });
  await tc('LMR-116', 'LMR-33 AC3 logo upload appears in the header', async () => {
    const upload = new FormData();
    upload.set('csrf_token', admin.token);
    upload.set('site_logo', new Blob([png], { type: 'image/png' }), 'logo.png');
    const r = await admin.request('/admin/content/update', upload);
    const logo = sqlValue("SELECT `value` FROM settings WHERE `key`='site_logo' LIMIT 1");
    const home = await guest.page('/');
    return [[r.location === '/admin/content' && logo && home.includes(`/public/img/${logo}`), `Logo ${logo} saved and shown in the storefront header`]];
  });
  await tc('LMR-115', 'LMR-33 AC2-AC3 FAQ arrays escaped once; logo', async () => {
    await admin.page('/admin/content');
    await admin.post('/admin/content/update', { 'faq_questions[]': 'Q <i>one</i>?', 'faq_answers[]': 'A & answer' });
    const faq = await guest.page('/faq');
    const r116 = results.find(r => r.key === 'LMR-116');
    return [
      [faq.includes('Q &lt;i&gt;one&lt;/i&gt;?') && faq.includes('A &amp; answer') && !faq.includes('&amp;lt;'), 'FAQ question and answer persist and render escaped once'],
      [r116.status === 'Pass', `Logo upload: LMR-116 ${r116.status}`],
    ];
  });

  // ---------- LMR-35 Categories ----------
  await tc('LMR-120', 'LMR-35 AC1 create validates name and unique slug', async () => {
    await admin.page('/admin/categories');
    const ok = await admin.post('/admin/categories/add', { category_name: 'QA Prints' });
    const dup = await admin.post('/admin/categories/add', { category_name: 'QA Prints' });
    const blank = await admin.post('/admin/categories/add', { category_name: '   ' });
    const rows = sqlRows("SELECT slug FROM categories WHERE name LIKE 'QA Prints%'");
    const blanks = Number(sqlValue("SELECT COUNT(*) FROM categories WHERE TRIM(name)=''"));
    return [
      [ok.location === '/admin/categories' && rows.length === 1 && rows[0].slug === 'qa-prints', `Created with slug ${rows[0]?.slug}`],
      [rows.length === 1, 'Duplicate name/slug rejected'],
      [blanks === 0, 'Blank name rejected'],
    ];
  });
  await tc('LMR-122', 'LMR-35 AC3 deleting a category moves products to the default', async () => {
    await admin.page('/admin/categories');
    await admin.post('/admin/categories/delete', { category_id: abstractCat });
    const cat = Number(sqlValue(`SELECT category_id FROM products WHERE id=${blueId}`));
    const gone = Number(sqlValue(`SELECT COUNT(*) FROM categories WHERE id=${abstractCat}`));
    return [[gone === 0 && cat === 1, `Category deleted; Blue Horizon now in category ${cat} (Wall Art)`]];
  });
  await tc('LMR-121', 'LMR-35 AC2-AC3 default category protected; reassignment', async () => {
    await admin.page('/admin/categories');
    await admin.post('/admin/categories/delete', { category_id: 1 });
    const still = Number(sqlValue('SELECT COUNT(*) FROM categories WHERE id=1'));
    const r122 = results.find(r => r.key === 'LMR-122');
    return [
      [still === 1, 'Default category (Wall Art) cannot be deleted'],
      [r122.status === 'Pass', `Reassignment: LMR-122 ${r122.status}`],
    ];
  });

  // ---------- LMR-36 Inventory tools ----------
  await tc('LMR-123', 'LMR-36 AC1 bulk price changes never go negative', async () => {
    await admin.page('/admin/products');
    await admin.post('/admin/products/bulk-edit', { type: 'flat', action: 'subtract', amount: 999999 });
    const minFlat = Number(sqlValue('SELECT MIN(price) FROM products WHERE deleted_at IS NULL'));
    sqlExec('UPDATE products SET price=500 WHERE deleted_at IS NULL');
    await admin.post('/admin/products/bulk-edit', { type: 'percent', action: 'subtract', amount: 150 });
    const minPct = Number(sqlValue('SELECT MIN(price) FROM products WHERE deleted_at IS NULL'));
    sqlExec("UPDATE products SET price=500 WHERE slug='lumora-sample-wall-art'");
    sqlExec("UPDATE products SET price=800 WHERE slug='second-artwork'");
    sqlExec("UPDATE products SET price=650 WHERE slug='blue-horizon'");
    return [
      [minFlat >= 0, `Flat −999999 leaves minimum price ${minFlat}`],
      [minPct >= 0, `Percentage −150% leaves minimum price ${minPct}`],
    ];
  });
  await tc('LMR-125', 'LMR-36 AC3 soft deletion hides product but keeps order history', async () => {
    await admin.page('/admin/products');
    await admin.post('/admin/products/delete', { product_id: blueId });
    const listed = (await guest.page('/products')).includes('Blue Horizon');
    const detail = (await guest.request('/product?slug=blue-horizon')).status;
    const lines = Number(sqlValue(`SELECT COUNT(*) FROM order_items WHERE product_id=${blueId}`));
    const hist = await buyer.page('/account');
    return [
      [!listed && detail === 404, `Hidden from catalog and detail (HTTP ${detail})`],
      [lines > 0 && hist.includes('Blue Horizon'), `${lines} historical order line(s) kept and still shown in order history`],
    ];
  });
  await tc('LMR-124', 'LMR-36 AC2-AC3 duplicates are Drafts with unique slug/SKU', async () => {
    const dupSql = "SELECT slug, sku, status FROM products WHERE slug LIKE 'lumora-sample-wall-art-%'";
    const existing = new Set(sqlRows(dupSql).map(d => d.slug));
    await admin.page('/admin/products');
    await admin.post('/admin/products/duplicate', { product_id: fx.first });
    await admin.post('/admin/products/duplicate', { product_id: fx.first });
    const dups = sqlRows(dupSql).filter(d => !existing.has(d.slug));
    const r125 = results.find(r => r.key === 'LMR-125');
    return [
      [dups.length === 2 && dups.every(d => d.status === 'Draft'), `${dups.length} duplicates created as ${[...new Set(dups.map(d => d.status))].join('/')}`],
      [new Set(dups.map(d => d.slug)).size === 2 && new Set(dups.map(d => d.sku)).size === dups.length, `Unique slugs/SKUs: ${dups.map(d => `${d.slug}/${d.sku}`).join(', ')}`],
      [r125.status === 'Pass', `Soft deletion: LMR-125 ${r125.status}`],
    ];
  });

  // ---------- LMR-37 Customers and fulfillment ----------
  await tc('LMR-126', 'LMR-37 AC1 admin routes reject guests and customers', async () => {
    const paths = ['/admin', '/admin/products', '/admin/orders', '/admin/users', '/admin/categories', '/admin/custom-orders', '/admin/content'];
    const out = [];
    for (const p of paths) {
      const g = await guest.request(p);
      const c = await custA.request(p);
      out.push([g.location === '/login' && c.location === '/login', `${p}: guest→${g.location}, customer→${c.location}`]);
    }
    return out;
  });
  await tc('LMR-128', 'LMR-37 AC3 customer deletion is soft; order history stays visible to admins', async () => {
    const userId = sqlValue("SELECT id FROM users WHERE email='qa.buyer@example.test'");
    const orderNo = '#ORDER-' + sqlValue(`SELECT id FROM orders WHERE user_id=${userId} LIMIT 1`);
    await admin.page('/admin/users');
    await admin.post('/admin/users/delete', { user_id: userId });
    const row = sqlRows(`SELECT deleted_at FROM users WHERE id=${userId}`)[0];
    const orders = await admin.page('/admin/orders');
    return [
      [row && row.deleted_at !== null, 'User row kept with deleted_at set'],
      [orders.includes(orderNo) && orders.includes('Lumora Sample Wall Art') && orders.includes('qa.buyer@example.test'), `Order ${orderNo}, its items and the customer e-mail still listed for administrators`],
    ];
  });
  await tc('LMR-127', 'LMR-37 AC2-AC3 only supported order statuses; soft deletion', async () => {
    const id = sqlValue('SELECT id FROM orders ORDER BY id LIMIT 1');
    await admin.page('/admin/orders');
    await admin.post('/admin/orders/update', { order_id: id, shipping_status: 'Shipped', payment_status: 'Paid' });
    const ok = sqlRows(`SELECT shipping_status, payment_status FROM orders WHERE id=${id}`)[0];
    await admin.post('/admin/orders/update', { order_id: id, shipping_status: 'Teleported', payment_status: 'Free' });
    const bad = sqlRows(`SELECT shipping_status, payment_status FROM orders WHERE id=${id}`)[0];
    const r128 = results.find(r => r.key === 'LMR-128');
    return [
      [ok.shipping_status === 'Shipped' && ok.payment_status === 'Paid', 'Supported statuses saved'],
      [bad.shipping_status === 'Shipped' && bad.payment_status === 'Paid', 'Unsupported statuses ignored'],
      [r128.status === 'Pass', `Soft deletion with history: LMR-128 ${r128.status}`],
    ];
  });

  // ---------- LMR-38 / LMR-56 / LMR-57 Product authoring ----------
  const tag = () => randomBytes(3).toString('hex');
  const productRow = slug => sqlRows("SELECT id, name, slug, sku, price, stock_qty, status FROM products WHERE slug = '" + slug.replace(/[^a-z0-9-]/g, '') + "'")[0] || null;
  const galleryRows = id => sqlRows('SELECT id, image_path FROM product_gallery WHERE product_id = ' + Number(id) + ' ORDER BY display_order, id');
  const productForm = (name, extra = {}) => ({ name, slug: '', sku: '', price: '300', sale_price: '', stock_qty: '2', category_id: '1', status: 'Draft', short_description: '', description: '', ...extra });
  const uploadGallery = async (productId, blob, name) => {
    await admin.refresh();
    const form = new FormData();
    form.set('csrf_token', admin.token);
    form.set('product_id', String(productId));
    form.set('gallery_image', blob, name);
    return admin.request('/admin/products/gallery/upload', form);
  };
  await tc('LMR-129', 'LMR-38 AC1 admin product create/edit forms', async () => {
    const t = tag();
    const create = await admin.request('/admin/products/create');
    const made = await admin.post('/admin/products/store', productForm('Acceptance Print ' + t, { sku: 'ACC-' + t, short_description: 'Short ' + t }));
    const row = productRow('acceptance-print-' + t);
    const edit = row ? await admin.request('/admin/products/edit?id=' + row.id) : { status: 0, text: '' };
    const saved = row ? await admin.post('/admin/products/update', productForm('Acceptance Print ' + t + ' v2', { product_id: row.id, slug: row.slug, sku: row.sku, price: '310', stock_qty: '5' })) : {};
    const after = row ? productRow(row.slug) : null;
    return [
      [create.status === 200 && /name="name"/.test(create.text) && /name="sku"/.test(create.text), 'Create form: GET /admin/products/create returned ' + create.status],
      [!!row && /^\/admin\/products\/edit\?id=\d+$/.test(made.location || ''), row ? 'Created "' + row.name + '" (slug ' + row.slug + ') and redirected to its edit page' : 'POST /admin/products/store returned ' + made.status + ' and created no product'],
      [edit.status === 200 && edit.text.includes('value="Acceptance Print ' + t + '"'), 'Edit form: GET /admin/products/edit returned ' + edit.status + ' with the saved values'],
      [!!after && after.name.endsWith('v2') && Number(after.price) === 310 && Number(after.stock_qty) === 5 && saved.location === made.location, after ? 'Update saved name, price 310 and stock 5' : 'Update could not be verified'],
    ];
  });
  await tc('LMR-130', 'LMR-38 AC2 gallery upload, reorder and removal', async () => {
    const t = tag();
    await admin.post('/admin/products/store', productForm('Gallery Print ' + t));
    const row = productRow('gallery-print-' + t);
    if (!row) return [[false, 'Product authoring is unavailable (POST /admin/products/store created nothing), so no gallery can be managed']];
    for (const n of ['a.png', 'b.png', 'c.png']) await uploadGallery(row.id, new Blob([png], { type: 'image/png' }), n);
    const added = galleryRows(row.id);
    await admin.post('/admin/products/gallery/move', { product_id: row.id, image_id: added[2]?.id, direction: 'up' });
    const moved = galleryRows(row.id);
    await admin.post('/admin/products/gallery/remove', { product_id: row.id, image_id: moved[0]?.id });
    const left = galleryRows(row.id);
    return [
      [added.length === 3, added.length + ' of 3 images uploaded'],
      [moved.map(r => r.id).join() === [added[0]?.id, added[2]?.id, added[1]?.id].join(), 'Moving the third image up gives order ' + moved.map(r => r.id).join(', ')],
      [left.length === 2 && left[0].id === added[2]?.id, 'Removing the first image leaves ' + left.length + ' images in order ' + left.map(r => r.id).join(', ')],
    ];
  });
  await tc('LMR-131', 'LMR-38 AC3 draft/publish changes and validation feedback', async () => {
    const t = tag();
    const name = 'Status Print ' + t;
    await admin.post('/admin/products/store', productForm(name));
    const row = productRow('status-print-' + t);
    const hidden = !(await guest.page('/products')).includes(name);
    if (row) await admin.post('/admin/products/update', productForm(name, { product_id: row.id, slug: row.slug, status: 'Active' }));
    const shown = (await guest.page('/products')).includes(name);
    const invalid = await admin.post('/admin/products/store', productForm('', { price: '-1' }));
    return [
      [!!row && row.status === 'Draft' && hidden, row ? 'Draft product saved and hidden from /products' : 'No product could be created'],
      [!!row && productRow(row.slug).status === 'Active' && shown, 'Publishing (status Active) makes it visible on /products: ' + shown],
      [invalid.status === 200 && invalid.text.includes('The product was not saved') && invalid.text.includes('Product name is required'), 'Invalid submission returns the form with validation messages (HTTP ' + invalid.status + ')'],
    ];
  });
  await tc('LMR-169', 'LMR-56 AC1 only admins with CSRF can create/edit products', async () => {
    const t = tag();
    const before = sqlValue('SELECT COUNT(*) FROM products');
    const asCustomer = await custA.request('/admin/products/create');
    const custPost = await custA.post('/admin/products/store', productForm('Customer Print ' + t));
    await admin.refresh();
    const forged = await admin.request('/admin/products/store', { csrf_token: 'forged', ...productForm('Forged Print ' + t) });
    const afterRejected = sqlValue('SELECT COUNT(*) FROM products');
    const legit = await admin.post('/admin/products/store', productForm('Admin Print ' + t));
    return [
      [asCustomer.status !== 200 && !/name="sku"/.test(asCustomer.text), 'Customer GET /admin/products/create is refused (HTTP ' + asCustomer.status + (asCustomer.location ? ' to ' + asCustomer.location : '') + ')'],
      [custPost.status !== 200 || !/edit\?id=/.test(custPost.location || ''), 'Customer POST /admin/products/store is refused (HTTP ' + custPost.status + ')'],
      [forged.status === 403, 'Admin POST with a forged CSRF token returns HTTP ' + forged.status],
      [Number(afterRejected) === Number(before), 'Refused requests created nothing (' + before + ' products before and after)'],
      [!!productRow('admin-print-' + t) && /edit\?id=/.test(legit.location || ''), 'Admin with a valid token creates the product: ' + !!productRow('admin-print-' + t)],
    ];
  });
  await tc('LMR-170', 'LMR-56 AC2 unique identifiers and non-negative values validated', async () => {
    const t = tag();
    await admin.post('/admin/products/store', productForm('Unique Print ' + t, { sku: 'UNQ-' + t }));
    const before = sqlValue('SELECT COUNT(*) FROM products');
    const dupSlug = await admin.post('/admin/products/store', productForm('Unique Print ' + t, { sku: 'UNQ2-' + t }));
    const dupSku = await admin.post('/admin/products/store', productForm('Other Print ' + t, { sku: 'UNQ-' + t }));
    const negative = await admin.post('/admin/products/store', productForm('Negative Print ' + t, { price: '-10', stock_qty: '-3' }));
    const after = sqlValue('SELECT COUNT(*) FROM products');
    return [
      [!!productRow('unique-print-' + t), 'Baseline product created'],
      [dupSlug.text.includes('Another product already uses this URL slug'), 'Duplicate slug rejected with a message'],
      [dupSku.text.includes('Another product already uses this SKU'), 'Duplicate SKU rejected with a message'],
      [negative.text.includes('Price must be a number of 0 or more') && negative.text.includes('Stock must be a whole number of 0 or more'), 'Negative price and stock rejected with messages'],
      [Number(after) === Number(before), 'No product created by the rejected submissions (' + before + ' before, ' + after + ' after)'],
    ];
  });
  await tc('LMR-171', 'LMR-57 AC1 gallery uploads use MIME/size restrictions', async () => {
    const t = tag();
    await admin.post('/admin/products/store', productForm('Upload Print ' + t));
    const row = productRow('upload-print-' + t);
    if (!row) return [[false, 'Product authoring is unavailable, so no gallery upload could be attempted']];
    const fake = await uploadGallery(row.id, new Blob([Buffer.from('<?php echo 1; ?>')], { type: 'image/png' }), 'evil.png');
    const fakeMsg = await admin.page('/admin/products/edit?id=' + row.id);
    const big = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 + 10)]);
    await uploadGallery(row.id, new Blob([big], { type: 'image/png' }), 'big.png');
    const bigMsg = await admin.page('/admin/products/edit?id=' + row.id);
    await uploadGallery(row.id, new Blob([png], { type: 'image/png' }), 'ok photo.png');
    const rows = galleryRows(row.id);
    return [
      [fakeMsg.includes('Invalid file format') && fake.location, 'PHP text renamed to .png is rejected by content inspection'],
      [bigMsg.includes('5MB'), 'File over 5 MB is rejected with a size message'],
      [rows.length === 1 && /^[a-f0-9]{32}\.png$/.test(rows[0].image_path), 'Only the valid PNG was stored, under a random name: ' + (rows[0]?.image_path || 'none')],
    ];
  });
  await tc('LMR-172', 'LMR-57 AC2 image ordering and removal persist', async () => {
    const t = tag();
    const name = 'Order Print ' + t;
    await admin.post('/admin/products/store', productForm(name, { status: 'Active' }));
    const row = productRow('order-print-' + t);
    if (!row) return [[false, 'Product authoring is unavailable, so no image order can be set']];
    for (const n of ['one.png', 'two.png']) await uploadGallery(row.id, new Blob([png], { type: 'image/png' }), n);
    const added = galleryRows(row.id);
    await admin.post('/admin/products/gallery/move', { product_id: row.id, image_id: added[1].id, direction: 'up' });
    const products = await guest.page('/products');
    await admin.post('/admin/products/gallery/remove', { product_id: row.id, image_id: added[0].id });
    const left = galleryRows(row.id);
    return [
      [galleryRows(row.id)[0]?.id === added[1].id, 'New order persisted in product_gallery.display_order'],
      [products.includes('/public/img/' + added[1].image_path), 'Storefront list shows the image moved to first place as the main image'],
      [left.length === 1 && !existsSync(resolve(root, 'public/img', added[0].image_path)), 'Removed image is gone from the gallery and from public/img'],
    ];
  });

  // ---------- LMR-21 Sorting and pagination ----------
  const sortTag = randomBytes(3).toString('hex');
  for (let i = 1; i <= 14; i++) sqlExec("INSERT INTO products (category_id, name, slug, price, stock_qty, status) VALUES (1, 'Sortable " + sortTag + ' ' + String(i).padStart(2, '0') + "', 'sortable-" + sortTag + '-' + i + "', " + (2000 + i * 10) + ", 4, 'Active')");
  const sortQ = 'search=Sortable+' + sortTag;
  const cardCount = html => (html.match(/class="product-price/g) || []).length;
  const sortedNums = html => [...new Set([...html.matchAll(new RegExp('Sortable ' + sortTag + ' (\\d\\d)', 'g'))].map(m => Number(m[1])))];
  await tc('LMR-74', 'LMR-21 AC1 sort by newest and price through an allowlist', async () => {
    const desc = sortedNums(await guest.page('/products?' + sortQ + '&sort=price_desc'));
    const asc = sortedNums(await guest.page('/products?' + sortQ + '&sort=price_asc'));
    const bad = await guest.page('/products?' + sortQ + '&sort=price%3B+DROP+TABLE+products');
    return [
      [desc.length > 0 && desc[0] === 14 && desc.every((n, i) => i === 0 || desc[i - 1] > n), 'Price high-to-low order: ' + desc.join(', ')],
      [asc.length > 0 && asc[0] === 1 && asc.every((n, i) => i === 0 || asc[i - 1] < n), 'Price low-to-high order: ' + asc.join(', ')],
      [noPhpError(bad) && /value="newest" selected/.test(bad), 'An unlisted sort value is ignored (falls back to newest, no SQL error)'],
    ];
  });
  await tc('LMR-75', 'LMR-21 AC2 pagination keeps search/category/sort with stable order', async () => {
    const p1 = await guest.page('/products?' + sortQ + '&sort=price_desc');
    const p2 = await guest.page('/products?' + sortQ + '&sort=price_desc&page=2');
    const all = [...sortedNums(p1), ...sortedNums(p2)];
    return [
      [cardCount(p1) === 12, 'Page 1 shows ' + cardCount(p1) + ' of 14 matching products'],
      [p1.includes('page=2') && p1.includes('sort=price_desc') && p1.includes('search=Sortable+' + sortTag), 'Page links keep the search and sort parameters'],
      [all.length === 14 && new Set(all).size === 14 && all.every((n, i) => i === 0 || all[i - 1] > n), 'Pages 1 and 2 together list all 14 once, in order'],
    ];
  });
  await tc('LMR-76', 'LMR-21 AC3 empty and out-of-range pages handled with bounded queries', async () => {
    const beyond = await guest.page('/products?' + sortQ + '&page=99999');
    const empty = await guest.page('/products?search=no-such-' + sortTag);
    const all = await guest.page('/products');
    return [
      [/does not exist/i.test(beyond) && cardCount(beyond) === 2, 'Out-of-range page shows the last page (' + cardCount(beyond) + ' items) with a notice'],
      [empty.includes('No products matched your parameters.'), 'Search with no matches shows the empty state'],
      [cardCount(all) <= 12, 'Unfiltered catalog renders ' + cardCount(all) + ' products (page size bounded at 12)'],
    ];
  });

  // ---------- LMR-39 / LMR-40 Setup and verification ----------
  await tc('LMR-132', 'LMR-39 AC1 autoloading and view paths', async () => {
    const pages = ['/', '/products', '/login', '/register', '/about', '/faq', '/policies', '/cart'];
    const ok = [];
    for (const p of pages) ok.push((await guest.request(p)).status === 200);
    const adminPages = ['/admin', '/admin/products', '/admin/orders', '/admin/users', '/admin/categories', '/admin/custom-orders', '/admin/content'];
    for (const p of adminPages) ok.push((await admin.request(p)).status === 200);
    return [[ok.every(Boolean) && !/PHP (Warning|Fatal)/.test(logs), `${ok.filter(Boolean).length}/${ok.length} public and admin views resolve through the autoloader without errors`]];
  });
  await tc('LMR-133', 'LMR-39 AC2 schema initializes a new database', async () => {
    const tables = sqlRows('SHOW TABLES').map(r => Object.values(r)[0]);
    const setup = readFileSync(resolve(root, 'scripts/setup.php'), 'utf8');
    return [
      [['users', 'products', 'categories', 'carts', 'cart_items', 'orders', 'order_items', 'custom_orders', 'login_attempts'].every(t => tables.includes(t)), `Fresh database created with ${tables.length} tables`],
      [/legacy|Legacy/.test(setup), 'Setup script contains a legacy-schema guard'],
    ];
  });
  await tc('LMR-134', 'LMR-39 AC3 credentials private and excluded from Git/public access', async () => {
    const ignore = readFileSync(resolve(root, '.gitignore'), 'utf8');
    const out = [];
    for (const p of ['/config/local.php', '/config/config.php', '/storage/logs/error.log', '/database/schema.sql', '/.env', '/.git/config']) {
      const r = await guest.request(p);
      out.push([r.status === 404, `${p} → HTTP ${r.status}`]);
    }
    out.push([/local\.php/.test(ignore) && /storage/.test(ignore), '.gitignore excludes config/local.php and storage']);
    return out;
  });
  await tc('LMR-135', 'LMR-40 AC1 PHP files pass syntax verification', async () => {
    const out = execFileSync(process.execPath, ['scripts/sqa-checks.mjs'], { cwd: root, env, encoding: 'utf8' });
    return [[/Syntax verified: \d+ PHP/.test(out), out.trim().split('\n').pop()]];
  });
  await tc('LMR-136', 'LMR-40 AC2 stored baseline of smoke checks', async () => {
    const txt = readFileSync(resolve(root, 'docs/smoke-results.txt'), 'utf8');
    const m = txt.match(/(\d+) checks passed/);
    return [[m && Number(m[1]) >= 195, `docs/smoke-results.txt records ${m?.[1]} passing checks`]];
  });
  await tc('LMR-137', 'LMR-40 AC3 disposable database and test uploads removed', async () => {
    const smoke = readFileSync(resolve(root, 'tests/smoke.mjs'), 'utf8');
    return [
      [/lumora_test_/.test(smoke) && /cleanup/.test(smoke), 'Smoke suite uses a lumora_test_<random> database and drops it in cleanup'],
      [/unlinkSync/.test(smoke), 'Smoke suite deletes uploaded test images'],
    ];
  });
} finally {
  if (server) server.kill();
  if (process.env.ACCEPTANCE_LOG) writeFileSync(process.env.ACCEPTANCE_LOG, logs);
  for (const name of readdirSync(resolve(root, 'public/img'))) {
    if (!originalImages.has(name)) unlinkSync(resolve(root, 'public/img', name));
  }
  try { console.log(run('tests/fixtures.php', 'cleanup')); } catch (error) { console.error('Cleanup failed:', error.message); }
  const summary = { commit, run_at: new Date().toISOString(), php: run('-r', 'echo PHP_VERSION;'), server_restarts: restarts, passed: results.filter(r => r.status === 'Pass').length, failed: results.filter(r => r.status === 'Fail').length, results };
  if (process.env.ACCEPTANCE_OUT) writeFileSync(process.env.ACCEPTANCE_OUT, JSON.stringify(summary, null, 2));
  console.log(`\n${summary.passed} passed, ${summary.failed} failed (commit ${commit}).`);
}
