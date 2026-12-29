import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
const here = import.meta.dirname; export const EXT = path.resolve(here, '../extension');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export function serve() {
  return new Promise(res => { const s = http.createServer((q, r) => {
    const f = path.join(here, 'pages', path.basename(new URL(q.url, 'http://x').pathname));
    if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    const h = { 'content-type': 'text/html; charset=utf-8' };
    if (f.endsWith('csp.html')) h['content-security-policy'] = "default-src 'none'; connect-src 'none'; script-src 'none'; style-src 'none'; require-trusted-types-for 'script'; sandbox";
    r.writeHead(200, h); r.end(fs.readFileSync(f, 'utf8').replaceAll('PORT', s.address().port));
  }).listen(0, () => res({ url: `http://localhost:${s.address().port}`, close: () => s.close() })); });
}
// Separate throw-away profile: never touches the user's own Chrome.
export async function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'));
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, pipe: true, enableExtensions: true, userDataDir: dir,
    args: ['--lang=en-US', '--no-first-run', '--disable-gpu', '--window-size=1280,900'], defaultViewport: { width: 1280, height: 900 } });
  const ext = await browser.installExtension(EXT); const id = ext.id ?? ext;
  const t = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().includes(id), { timeout: 15000 });
  const sw = await t.worker();
  const errors = []; sw.on('console', m => ['error', 'warn'].includes(m.type()) && errors.push(m.text()));
  return { browser, id, sw, errors, dir, async close() { await browser.close(); await sleep(300); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}
export const tabOf = (sw, url) => sw.evaluate(async u => (await chrome.tabs.query({})).find(t => t.url === u)?.id, url);
export const state = (sw, id) => sw.evaluate(i => summary(tabState(i)), id);
export async function until(fn, ms = 15000) { const t = Date.now(); let v; while (Date.now() - t < ms) { try { v = await fn(); if (v) return v; } catch {} await sleep(150); } return v; }
export const settled = (sw, id, ms) => until(async () => { const s = await state(sw, id); return s.phase === 'done' && s.total > 0 && s; }, ms);
export function suite(name) { let ok = 0; const bad = []; return {
  check(label, pass, got) { pass ? ok++ : bad.push(label); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}: ${label}${pass ? '' : '  got: ' + JSON.stringify(got)?.slice(0, 400)}`); },
  end(errors) { this.check('no service worker errors', !errors.length, errors); console.log(`== ${name}: ${ok} passed, ${bad.length} failed`); process.exitCode = bad.length ? 1 : 0; } }; }
// What our own bar or popup says (read from the extension's isolated world).
export const uiText = (sw, id) => sw.evaluate(async i => (await chrome.scripting.executeScript({ target: { tabId: i }, func: () => globalThis.__ptShadow?.host.isConnected ? [...__ptShadow.children].map(c => c.innerText).join(' || ') : '' }))[0].result, id);
export const uiClick = (sw, id, label) => sw.evaluate(async (i, l) => (await chrome.scripting.executeScript({ target: { tabId: i }, args: [l], func: l => { globalThis.__ptTest = true; const b = [...__ptShadow.querySelectorAll('button')].find(b => b.textContent.startsWith(l)); b?.click(); return !!b; } }))[0].result, id, label);
export async function open(b, url) { const p = await b.browser.newPage({ type: 'window' }); p.pageErrors = []; p.on('pageerror', e => p.pageErrors.push(e.message)); await p.goto(url, { waitUntil: 'load' }); const id = await until(() => tabOf(b.sw, p.url())); return { p, id }; }
export const toggle = (sw, id) => sw.evaluate(i => toggleTab(i), id);
