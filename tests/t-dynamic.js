import { serve, launch, open, toggle, settled, suite, until, sleep, state } from './lib.js';
const s = await serve(), b = await launch(), t = suite('dynamic'), sw = b.sw;
await sw.evaluate(() => chrome.storage.local.set({ offer: false }));
await Promise.all([
  (async () => { const { p, id } = await open(b, s.url + '/late.html'); await toggle(sw, id);
    t.check('late paragraph', await until(() => p.evaluate(() => /loaded|added|uploaded/i.test(document.getElementById('late')?.innerText))), await p.evaluate(() => app.innerText));
    for (let i = 0; i < 20 && await p.evaluate(() => n < 30); i++) { await p.evaluate(() => scrollTo(0, document.body.scrollHeight)); await sleep(250); }
    const ok = await until(() => p.evaluate(() => n === 30 && [...document.querySelectorAll('.item')].every(e => /part/i.test(e.innerText))), 12000);
    t.check('infinite scroll, 30 items', ok, await p.evaluate(() => [n, document.hidden, ...[...document.querySelectorAll('.item')].map(e => e.innerText).filter(x => !/part/i.test(x))]));
    await p.evaluate(() => route()); t.check('single-page route change and title', await until(() => p.evaluate(() => /welcome/i.test(app.innerText) && /second/i.test(document.title)), 8000), await p.evaluate(() => [app.innerText, document.title]));
    await toggle(sw, id); await sleep(300); t.check('restore after route change', await p.evaluate(() => document.title === 'Zweite Seite' && app.innerText.includes('Willkommen') && feed.innerText.includes('Das Wetter') && !/weather/i.test(feed.innerText))); })(),
  (async () => { const { p, id } = await open(b, s.url + '/frames.html'); await toggle(sw, id); await settled(sw, id); await sleep(3000);
    const read = async () => Object.fromEntries(await Promise.all(p.frames().slice(1).map(async f => [f.name() || await (await f.frameElement()).evaluate(e => e.name), await f.evaluate(() => document.getElementById('t')?.innerText).catch(e => 'ERR ' + e.message)])));
    let r = await read(); for (const k of ['same', 'cross', 'srcdoc', 'blank', 'sandbox', 'added']) t.check(`iframe: ${k}`, /this/i.test(r[k]) && !/Dieser/.test(r[k]), r);
    await toggle(sw, id); await sleep(500); r = await read(); t.check('restore in every iframe', Object.values(r).every(x => /Dieser/.test(x)), r); })(),
  (async () => { const { p, id } = await open(b, s.url + '/shadow.html'); await toggle(sw, id);
    const read = () => p.evaluate(() => { const o = document.querySelector('x-open'); return { open: o.shadowRoot.querySelector('p').innerText, slot: o.querySelector('span').innerText, nested: o.shadowRoot.querySelector('x-inner').shadowRoot.textContent, closed: closedRoot.textContent, late: lazy.shadowRoot?.textContent }; });
    const en = o => Object.values(o).every(x => x && !/Komponente|Eingesetzter/.test(x)); await until(async () => en(await read()), 10000); let r = await read();
    for (const k in r) t.check(`shadow DOM: ${k}`, !/Komponente|Eingesetzter/.test(r[k] || 'Komponente'), r);
    await toggle(sw, id); await sleep(300); r = await read(); t.check('restore in shadow DOM', Object.values(r).every(x => /Komponente|Eingesetzter/.test(x)), r); })(),
  (async () => { const { p, id } = await open(b, s.url + '/rerender.html'); await toggle(sw, id); await settled(sw, id); await sleep(2500);
    // sample every painted frame for German text in the React-like list
    const f = await p.evaluate(() => new Promise(res => { let frames = 0, german = 0, t0 = performance.now(); const go = () => { frames++; if (/schläft|spielen|heiß/.test(document.querySelector('ul').innerText)) german++; performance.now() - t0 < 4000 ? requestAnimationFrame(go) : res({ frames, german }); }; go(); }));
    t.check('React-style updates: no flicker of the original', f.frames > 30 && f.german === 0, f);
    const a = await p.evaluate(() => ({ writes, loops })); await sleep(3000); const c = await p.evaluate(() => ({ writes, loops, errors, tick: tick.innerText }));
    t.check('page that fights back does not loop', c.writes - a.writes < 40 && c.loops - a.loops < 200, [a, c]); t.check('page threw no errors', !c.errors.length && !p.pageErrors.length, c);
    await until(() => p.evaluate(() => /seconds/i.test(tick.innerText)), 6000); t.check('counter keeps counting in English', /seconds/i.test(await p.evaluate(() => tick.innerText)), c.tick);
    await toggle(sw, id); await sleep(300); t.check('restore while re-rendering', await p.evaluate(() => /schläft/.test(document.querySelector('ul').innerText) && !/dog|seconds/i.test(document.body.innerText)), await p.evaluate(() => document.body.innerText)); })()
]);
t.end(b.errors); await b.close(); s.close();
