// Form error feedback and menu focus check (LMR-178). Usage: node errfb.mjs <root> <out.json>
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
const require = createRequire(process.env.PUPPETEER_FROM || import.meta.url);
const puppeteer = require('puppeteer-core');
const [root, out] = process.argv.slice(2);
const php = process.env.PHP_BINARY || 'php';
const env = { ...process.env, DB_NAME: `lumora_test_${randomBytes(6).toString('hex')}`, APP_ENV: 'production' };
const port = 8042, base = `http://127.0.0.1:${port}`;
const run = (...a) => execFileSync(php, a, { cwd: root, env, encoding: 'utf8' }).trim();
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const ping = () => new Promise(res => { const r = http.get(base + '/', x => { x.resume(); res(x.statusCode); }); r.on('error', () => res(0)); r.setTimeout(3000, () => { r.destroy(); res(0); }); });
const report = { commit, run_at: new Date().toISOString(), checks: [] };
let server, browser;
const inspect = () => {
  const name = el => { if (el.getAttribute('aria-label')) return el.getAttribute('aria-label'); if (el.getAttribute('aria-labelledby')) return document.getElementById(el.getAttribute('aria-labelledby'))?.textContent.trim() || ''; if (el.id) { const l = document.querySelector(`label[for="${el.id}"]`); if (l) return l.textContent.trim(); } const p = el.closest('label'); return p ? p.textContent.trim() : ''; };
  const alert = document.querySelector('.alert-danger, .alert-success');
  const fields = [...document.querySelectorAll('main input:not([type=hidden]), main select, form input:not([type=hidden]), form select')].filter((e, i, a) => a.indexOf(e) === i && !e.closest('header, nav, .offcanvas'));
  const ae = document.activeElement;
  return { path: location.pathname, alert: alert ? { text: alert.textContent.trim().slice(0, 120), role: alert.getAttribute('role'), aria_live: alert.getAttribute('aria-live') } : null,
    focus: ae && ae !== document.body ? ae.tagName.toLowerCase() + (ae.name ? '[name=' + ae.name + ']' : '') : 'body',
    fields: fields.map(f => ({ field: f.name, accessible_name: name(f), aria_invalid: f.getAttribute('aria-invalid'), described_by: f.getAttribute('aria-describedby'), kept_value: f.type === 'password' ? null : !!f.value })) };
};
try {
  run('scripts/setup.php', '--demo');
  server = spawn(php, ['-S', `127.0.0.1:${port}`, 'router.php'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 50 && (await ping()) !== 200; i++) await new Promise(r => setTimeout(r, 150));
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-first-run'] });
  report.browser = await browser.version();
  let page = await browser.newPage(); page.setDefaultTimeout(20000);
  await page.setViewport({ width: 1280, height: 900 });
  // 1. Wrong password on login
  await page.goto(base + '/login', { waitUntil: 'load' });
  await page.type('input[name=email]', 'nobody.' + randomBytes(3).toString('hex') + '@example.test');
  await page.type('input[name=password]', 'WrongPass123');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.keyboard.press('Enter')]);
  report.checks.push({ check: 'Login with an unknown account and wrong password', ...(await page.evaluate(inspect)) });
  // 2. Duplicate email on register (register once, then again in a fresh context)
  const email = 'dup.' + randomBytes(3).toString('hex') + '@example.test';
  const fill = async p => { await p.goto(base + '/register', { waitUntil: 'load' }); await p.type('input[name=name]', 'Test Customer'); await p.type('input[name=email]', email); await p.type('input[name=password]', 'Passw0rd!x'); await p.type('input[name=contact]', '01012345678'); await p.select('select[name=city]', await p.$eval('select[name=city] option:nth-child(2)', o => o.value)); await p.type('input[name=address]', '1 Test Street'); await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), p.click('#submitBtn')]); };
  await fill(page);
  const ctx = await browser.createBrowserContext(); const p2 = await ctx.newPage(); p2.setDefaultTimeout(20000); await p2.setViewport({ width: 1280, height: 900 });
  await fill(p2);
  report.checks.push({ check: 'Register with an email that is already registered', ...(await p2.evaluate(inspect)) });
  // 3. Mobile menu: open with keyboard, focus inside, Escape returns focus
  const p3 = await ctx.newPage(); p3.setDefaultTimeout(20000); await p3.setViewport({ width: 375, height: 812 });
  await p3.goto(base + '/', { waitUntil: 'load' });
  let tabs = 0, found = false;
  for (; tabs < 40 && !found; ) { await p3.keyboard.press('Tab'); tabs++; found = await p3.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Open Navigation Menu'); }
  const menu = { check: 'Open and close the navigation menu with the keyboard at 375 px', tabs_to_button: found ? tabs : null };
  if (found) {
    await p3.keyboard.press('Enter'); await new Promise(r => setTimeout(r, 700));
    menu.opened = await p3.evaluate(() => document.getElementById('mainSidebar')?.classList.contains('show'));
    menu.focus_inside_after_open = await p3.evaluate(() => !!document.activeElement?.closest('#mainSidebar'));
    let stayed = true; for (let i = 0; i < 25; i++) { await p3.keyboard.press('Tab'); if (!(await p3.evaluate(() => !!document.activeElement?.closest('#mainSidebar')))) { stayed = false; break; } }
    menu.focus_kept_in_menu_25_tabs = stayed;
    await p3.keyboard.press('Escape'); await new Promise(r => setTimeout(r, 700));
    menu.closed_by_escape = await p3.evaluate(() => !document.getElementById('mainSidebar')?.classList.contains('show'));
    menu.focus_returned_to_button = await p3.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Open Navigation Menu');
  }
  report.checks.push(menu);
} catch (e) { report.error = String(e.stack || e); }
finally { if (browser) await browser.close(); if (server) server.kill(); try { run('-r', `$p=new PDO('mysql:host=127.0.0.1;port=${process.env.DB_PORT||3306}','root','');$p->exec('DROP DATABASE IF EXISTS ${env.DB_NAME}');`); } catch {} }
writeFileSync(out, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 1));
