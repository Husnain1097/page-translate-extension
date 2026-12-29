import { serve, launch, open, toggle, settled, suite, until, uiText, uiClick, sleep } from './lib.js';
const s = await serve(), b = await launch(), t = suite('static'), sw = b.sw;
await sw.evaluate(() => chrome.storage.local.set({ offer: false }));
t.check('both shortcuts were assigned', (await sw.evaluate(async () => (await chrome.commands.getAll()).filter(c => c.name.startsWith('translate') && c.shortcut).length)) === 2);
const { p, id } = await open(b, s.url + '/static.html');
await p.evaluate(() => { window.before = document.documentElement.outerHTML; window.nodes = []; const w = document.createTreeWalker(document, 4); while (w.nextNode()) nodes.push([w.currentNode, w.currentNode.data]); window.fd = () => [...new FormData(f, sub)].join('|'); window.fd0 = fd(); });
await sw.evaluate(() => { self.sent = []; self._f = self.fetch; self.fetch = (u, i) => { sent.push(decodeURIComponent(String(i.body)).replace(/\+/g, ' ')); return _f(u, i); }; });
await toggle(sw, id); const st = await settled(sw, id); t.check('finishes with progress total = done', !!st, st);
const g = await p.evaluate(() => { const q = i => document.getElementById(i); return { title: document.title, h1: document.querySelector('h1').innerText, mix: q('mix').innerText, link: q('link').innerText, ent: q('ent').textContent, pre: q('pre').textContent, code: q('code').textContent, ta: q('ta').value, taph: q('ta').placeholder, ed: q('ed').textContent, inp: q('inp').value, inph: q('inp').placeholder, pw: q('pw').placeholder, sub: q('sub').value, named: q('named').value, opt: q('s').options[0].label, optText: q('s').options[0].text, btn: q('btn').innerText, aria: q('btn').ariaLabel, tip: q('btn').title, alt: q('img').alt, pw2: q('prewrap').textContent, far: q('far').innerText, fd: fd() }; });
t.check('page title', /cat/i.test(g.title), g.title); t.check('heading', /welcome/i.test(g.h1), g.h1);
t.check('sentence with link and bold reads right', /please read.*before/i.test(g.mix) && /(notes|instructions|information|advice)/i.test(g.link), [g.mix, g.link]);
t.check('< and & survive', g.ent.includes('<') && g.ent.includes('&') && !g.ent.includes('&amp;'), g.ent);
t.check('pre and code untouched', g.pre === 'Dieser Text bleibt deutsch' && g.code === 'Datei öffnen', g);
t.check('typed text untouched', g.ta === 'Mein eigener Text bleibt' && g.ed.includes('bleibt deutsch') && g.inp === 'Deutscher Eingabewert', g);
t.check('placeholders translated', /message/i.test(g.taph) && /name/i.test(g.inph), [g.taph, g.inph]);
t.check('password field skipped', g.pw === 'Passwort eingeben', g.pw);
t.check('submit caption translated, named one kept', /send/i.test(g.sub) && g.named === 'Entwurf speichern', [g.sub, g.named]);
t.check('option shows translation, submits original', /select|choose/i.test(g.opt) && g.optText === 'Bitte auswählen', [g.opt, g.optText]);
t.check('form data identical', g.fd === await p.evaluate(() => fd0), g.fd);
t.check('button, aria-label, title, alt', /buy/i.test(g.btn) && /close/i.test(g.aria) && /close/i.test(g.tip) && /dog/i.test(g.alt), g);
t.check('line breaks kept in pre-wrap', /line/i.test(g.pw2) && g.pw2.split('\n').length === 2, g.pw2);
t.check('off-screen text too', /sentence/i.test(g.far), g.far);
const sent = await sw.evaluate(() => sent.join('\n'));
t.check('form values never sent to Google', !/geheim|Eingabewert|eigener Text|Bearbeitbarer/.test(sent), sent);
t.check('on-screen text sent before off-screen text', sent.indexOf('Willkommen') < sent.indexOf('Ganz unten'), sent);
await p.click('#btn'); await p.click('#link'); t.check('click handlers and link still work', await p.evaluate(() => clicks === 2 && location.hash === '#ziel'));
await toggle(sw, id); await sleep(300);
const r = await p.evaluate(() => ({ same: document.documentElement.outerHTML === before, nodes: nodes.every(([n, d]) => n.data === d && n.isConnected) }));
t.check('Show original: HTML identical', r.same); t.check('Show original: same text nodes, same text', r.nodes);
await toggle(sw, id); await settled(sw, id); t.check('translate again after restore', /welcome/i.test(await p.evaluate(() => document.querySelector('h1').innerText)));
t.check('bar offers Show original', await uiClick(sw, id, 'Show original')); t.check('bar button restores', await until(() => p.evaluate(() => document.documentElement.outerHTML === before), 3000));
// selection
await p.evaluate(() => getSelection().selectAllChildren(document.querySelector('h1'))); await sw.evaluate(i => showSelection(i), id);
const sel = await until(async () => { const x = await uiText(sw, id); return /welcome/i.test(x) && x; }, 8000); t.check('selection popup', /German → English/.test(sel), sel);
await p.screenshot({ path: 'shot-selection.png' }); await p.keyboard.press('Escape');
await p.evaluate(() => getSelection().removeAllRanges()); await p.evaluate(() => document.activeElement.blur()); await sw.evaluate(i => showSelection(i), id);
t.check('selection popup says so when nothing is selected', /select some text/i.test(await uiText(sw, id)), await uiText(sw, id));
for (const f of ['csp', 'notranslate']) {
  const x = await open(b, `${s.url}/${f}.html`); await toggle(sw, x.id); await settled(sw, x.id);
  const o = await x.p.evaluate(() => [document.title, document.body.innerText]);
  t.check(`${f} page translated`, /page|site/i.test(o[1]) && !/Diese Seite|Dieser Absatz|Skripte/.test(o[1]) && !/Strenge|Gesperrte/.test(o[0]), o);
  if (f === 'csp') { t.check('bar is styled under strict CSP', await sw.evaluate(async i => (await chrome.scripting.executeScript({ target: { tabId: i }, func: () => getComputedStyle(__ptShadow.querySelector('.bar')).position }))[0].result, x.id) === 'fixed'); await x.p.screenshot({ path: 'shot-csp.png' }); }
  else t.check('icon-font word kept', /home/.test(o[1]), o[1]);
}
t.end(b.errors); await b.close(); s.close();
