// Responsive, accessibility and keyboard-only audit for Lumora (LMR-44, LMR-60, LMR-61).
// Usage: node a11y-audit.mjs <lumora-root> <out-dir>
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import http from 'node:http';

const require = createRequire(process.env.PUPPETEER_FROM || import.meta.url);
const puppeteer = require('puppeteer-core');

const [root, out] = process.argv.slice(2);
mkdirSync(resolve(out, 'shots'), { recursive: true });
const php = process.env.PHP_BINARY || 'php';
const env = { ...process.env, DB_NAME: `lumora_test_${randomBytes(6).toString('hex')}`, APP_ENV: 'production' };
const port = 8041;
const base = `http://127.0.0.1:${port}`;
const run = (...args) => execFileSync(php, args, { cwd: root, env, encoding: 'utf8' }).trim();
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const report = { commit, run_at: new Date().toISOString(), browser: '', widths: [375, 768, 1280], responsive: [], a11y: [], keyboard: [] };

const ping = () => new Promise(res => { const r = http.get(base + '/', x => { x.resume(); res(x.statusCode); }); r.on('error', () => res(0)); r.setTimeout(3000, () => { r.destroy(); res(0); }); });

let server, browser;
try {
  run('scripts/setup.php', '--demo');
  server = spawn(php, ['-S', `127.0.0.1:${port}`, 'router.php'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 50 && (await ping()) !== 200; i++) await new Promise(r => setTimeout(r, 150));

  const startServer = async () => {
    if (server) server.kill();
    server = spawn(php, ['-S', `127.0.0.1:${port}`, 'router.php'], { cwd: root, env, stdio: 'ignore' });
    for (let i = 0; i < 50 && (await ping()) !== 200; i++) await new Promise(r => setTimeout(r, 150));
  };
  report.server_restarts = 0;
  const visit = async (pg, url) => {
    try { await pg.goto(url, { waitUntil: 'load' }); }
    catch { report.server_restarts++; await startServer(); await pg.goto(url, { waitUntil: 'load' }); }
  };
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-first-run'] });
  report.browser = await browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(20000);

  // ---------- Keyboard-only journey (LMR-177 / LMR-149) ----------
  const step = async (name, fn) => {
    try { const note = await fn(); report.keyboard.push({ step: name, ok: true, note }); }
    catch (e) { report.keyboard.push({ step: name, ok: false, note: e.message }); throw e; }
  };
  const tabTo = async (predicateSrc, label, max = 120) => {
    for (let i = 1; i <= max; i++) {
      await page.keyboard.press('Tab');
      const hit = await page.evaluate(src => { const el = document.activeElement; return el && el !== document.body ? new Function('el', 'return (' + src + ')(el)')(el) : false; }, predicateSrc);
      if (hit) {
        const visible = await page.evaluate(() => { const el = document.activeElement; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
        if (!visible) throw new Error(`${label} receives focus but is not visible`);
        return i;
      }
    }
    throw new Error(`${label} not reachable with Tab within ${max} presses`);
  };
  const email = `kbd.${randomBytes(3).toString('hex')}@example.test`;
  try {
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(base + '/register', { waitUntil: 'load' });
    await step('Register using the keyboard', async () => {
      const fields = { name: 'Keyboard Tester', email, password: 'KeyboardPass9!', contact: '01012345678', city: null, address: '12 Tahrir Street, Building 3' };
      let tabs = 0;
      for (const [field, value] of Object.entries(fields)) {
        tabs += await tabTo(`el => el.name === '${field}'`, `Register field ${field}`);
        if (value === null) { await page.keyboard.press('ArrowDown'); const chosen = await page.evaluate(() => document.activeElement.value); if (!chosen) throw new Error('City select did not change with ArrowDown'); }
        else await page.keyboard.type(value);
      }
      const nav = page.waitForNavigation({ waitUntil: 'load' });
      await page.keyboard.press('Enter');
      await nav;
      return `${tabs} Tab presses; landed on ${new URL(page.url()).pathname}`;
    });
    if (!/\/$|account|products/.test(new URL(page.url()).pathname)) {
      await page.goto(base + '/login', { waitUntil: 'load' });
      await step('Sign in using the keyboard', async () => {
        let tabs = await tabTo(`el => el.name === 'email'`, 'Login email');
        await page.keyboard.type(email);
        tabs += await tabTo(`el => el.name === 'password'`, 'Login password');
        await page.keyboard.type('KeyboardPass9!');
        const nav = page.waitForNavigation({ waitUntil: 'load' });
        await page.keyboard.press('Enter');
        await nav;
        return `${tabs} Tab presses`;
      });
    }
    await page.goto(base + '/products', { waitUntil: 'load' });
    await step('Open a product from the catalog', async () => {
      const tabs = await tabTo(`el => el.tagName === 'A' && (el.getAttribute('href') || '').startsWith('/product?slug=lumora-sample-wall-art')`, 'VIEW DETAILS link');
      const nav = page.waitForNavigation({ waitUntil: 'load' });
      await page.keyboard.press('Enter');
      await nav;
      return `${tabs} Tab presses to the first product link`;
    });
    await step('Add the product to the cart', async () => {
      const tabs = await tabTo(`el => el.type === 'submit' && el.form && el.form.getAttribute('action') === '/cart/add'`, 'Add to cart button');
      const nav = page.waitForNavigation({ waitUntil: 'load' });
      await page.keyboard.press('Enter');
      await nav;
      return `${tabs} Tab presses; now on ${new URL(page.url()).pathname}`;
    });
    await page.goto(base + '/cart', { waitUntil: 'load' });
    await step('Go from the cart to checkout', async () => {
      const tabs = await tabTo(`el => el.tagName === 'A' && el.getAttribute('href') === '/checkout'`, 'Checkout link');
      const nav = page.waitForNavigation({ waitUntil: 'load' });
      await page.keyboard.press('Enter');
      await nav;
      return `${tabs} Tab presses`;
    });
    await step('Complete checkout using the keyboard', async () => {
      let tabs = 0;
      const values = { shipping_name: 'Keyboard Tester', shipping_phone: '01012345678', shipping_city: 'Cairo', shipping_address: '12 Tahrir Street, Building 3' };
      for (const [field, value] of Object.entries(values)) {
        tabs += await tabTo(`el => el.name === '${field}'`, `Checkout field ${field}`);
        const current = await page.evaluate(() => document.activeElement.value);
        if (!current) await page.keyboard.type(value);
      }
      tabs += await tabTo(`el => el.type === 'submit' && el.id === 'submitBtn'`, 'Place order button');
      const nav = page.waitForNavigation({ waitUntil: 'load' });
      await page.keyboard.press('Enter');
      await nav;
      const path = new URL(page.url()).pathname;
      if (path !== '/checkout/success') throw new Error(`Expected /checkout/success, reached ${path}`);
      return `${tabs} Tab presses; order confirmation reached`;
    });
  } catch { /* the failed step is already recorded */ }

  // ---------- Responsive layouts (LMR-61 / LMR-147) ----------
  const pages = ['/', '/products', '/product?slug=lumora-sample-wall-art', '/cart', '/checkout', '/account', '/login', '/register', '/about', '/faq', '/custom-order'];
  // keep an item in the cart so the cart and checkout render their full layouts
  await page.goto(base + '/product?slug=lumora-sample-wall-art', { waitUntil: 'load' });
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="/cart/add"] button[type="submit"]')]).catch(() => {});
  for (const width of report.widths) {
    await page.setViewport({ width, height: width < 768 ? 812 : 900 });
    for (const path of pages) {
      await visit(page, base + path);
      const m = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const visible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0; };
        const describe = el => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.name ? '[name=' + el.name + ']' : ''} "${(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 40)}"`;
        const controls = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea')].filter(visible);
        const clipped = controls.filter(el => { const r = el.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).map(describe);
        const small = vw < 768 ? controls.filter(el => { const r = el.getBoundingClientRect(); return (r.width < 24 || r.height < 24) && el.closest('nav, header, main, form, footer'); }).map(el => describe(el) + ` ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`) : [];
        const wide = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; }).filter((e, _, all) => !all.some(o => o !== e && e.contains(o))).slice(0, 6).map(e => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''} right=${Math.round(e.getBoundingClientRect().right)}`);
        return { overflow: document.documentElement.scrollWidth - vw, overflow_by: wide, clipped, small_targets: small.slice(0, 15), small_count: small.length };
      });
      const shot = `shots/${width}${path.replace(/[^a-z0-9]+/gi, '_')}.png`;
      await page.screenshot({ path: resolve(out, shot), fullPage: false });
      report.responsive.push({ width, path, final_path: new URL(page.url()).pathname, ...m, screenshot: shot });
    }
  }

  // ---------- Static accessibility checks (LMR-60 / LMR-148) ----------
  await page.setViewport({ width: 1280, height: 900 });
  for (const path of pages) {
    await visit(page, base + path);
    const a = await page.evaluate(() => {
      const visible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0; };
      const describe = el => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.name ? '[name=' + el.name + ']' : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
      const name = el => {
        if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
        if (el.getAttribute('aria-labelledby')) return el.getAttribute('aria-labelledby').split(' ').map(id => document.getElementById(id)?.innerText || '').join(' ').trim();
        if (el.labels && el.labels.length) return [...el.labels].map(l => l.innerText).join(' ').trim();
        if (['submit', 'button', 'reset'].includes(el.type) && el.value && el.tagName === 'INPUT') return el.value;
        const img = el.querySelector && el.querySelector('img[alt]');
        return (el.innerText || '').trim() || (img ? img.alt.trim() : '') || (el.getAttribute('title') || '').trim();
      };
      const fields = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(visible);
      const unlabeled = fields.filter(el => !name(el)).map(el => describe(el) + (el.placeholder ? ` (placeholder only: "${el.placeholder}")` : ''));
      const nameless = [...document.querySelectorAll('a[href], button')].filter(visible).filter(el => !name(el)).map(describe);
      const noAlt = [...document.querySelectorAll('img')].filter(visible).filter(img => !img.hasAttribute('alt')).map(img => img.getAttribute('src'));
      const positiveTabindex = [...document.querySelectorAll('[tabindex]')].filter(el => Number(el.getAttribute('tabindex')) > 0).map(describe);
      // focus visibility: compare focused and unfocused styles
      const focusables = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea')].filter(visible).slice(0, 60);
      const noFocus = [];
      for (const el of focusables) {
        const before = getComputedStyle(el); const b = [before.outlineStyle, before.outlineWidth, before.boxShadow, before.borderColor, before.backgroundColor].join('|');
        el.focus({ preventScroll: true });
        if (document.activeElement !== el) continue;
        const after = getComputedStyle(el);
        const outlined = after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0;
        const changed = [after.outlineStyle, after.outlineWidth, after.boxShadow, after.borderColor, after.backgroundColor].join('|') !== b;
        if (!outlined && !changed) noFocus.push(describe(el));
        el.blur();
      }
      // contrast of visible text against the first opaque ancestor background
      const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bgOf = el => { for (let n = el; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length === 3 || (c.length === 4 && c[3] > 0.9)) return c.slice(0, 3); if (getComputedStyle(n).backgroundImage !== 'none') return null; } return [255, 255, 255]; };
      const lowContrast = [];
      const seen = new Set();
      for (const el of document.querySelectorAll('body *')) {
        if (!visible(el) || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1)) continue;
        const s = getComputedStyle(el); const fg = rgb(s.color); const bg = bgOf(el);
        if (!bg || (fg.length === 4 && fg[3] < 0.5)) continue;
        const L1 = lum(fg.slice(0, 3)), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) { const key = s.color + bg.join() + el.tagName; if (!seen.has(key)) { seen.add(key); lowContrast.push(`${describe(el)} "${el.innerText.trim().slice(0, 30)}" ${ratio.toFixed(2)}:1 (${s.color} on rgb(${bg.join(',')}))`); } }
      }
      return { lang: document.documentElement.lang || '', h1: document.querySelectorAll('h1').length, unlabeled, nameless, no_alt: noAlt, positive_tabindex: positiveTabindex, no_visible_focus: noFocus, low_contrast: lowContrast.slice(0, 12), low_contrast_count: lowContrast.length };
    });
    report.a11y.push({ path, final_path: new URL(page.url()).pathname, ...a });
  }
} finally {
  if (browser) await browser.close();
  if (server) server.kill();
  try { run('tests/fixtures.php', 'cleanup'); } catch { try { execFileSync(php, ['-r', `$p=new PDO('mysql:host=127.0.0.1;port=${process.env.DB_PORT}','root','');$p->exec('DROP DATABASE IF EXISTS ${env.DB_NAME}');`]); } catch {} }
  writeFileSync(resolve(out, 'a11y-audit.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    keyboard: report.keyboard.map(s => `${s.ok ? 'OK' : 'FAIL'} ${s.step}: ${s.note}`),
    responsive_issues: report.responsive.filter(r => r.overflow > 0 || r.clipped.length || r.small_count).map(r => `${r.width} ${r.path}${r.final_path !== r.path.split('?')[0] ? ' ->' + r.final_path : ''}: overflow ${r.overflow}px, clipped ${r.clipped.length}, small ${r.small_count}`),
    a11y: report.a11y.map(a => `${a.path}: lang=${a.lang || 'MISSING'} h1=${a.h1} unlabeled=${a.unlabeled.length} nameless=${a.nameless.length} noAlt=${a.no_alt.length} noFocus=${a.no_visible_focus.length} lowContrast=${a.low_contrast_count}`),
  }, null, 1));
}
