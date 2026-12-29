// Real sites. Reports how much of the text on screen is still in the source language after translating.
import { launch, open, toggle, until, state, sleep, suite } from './lib.js';
const SITES = { tagesschau: ['https://www.tagesschau.de/', 'de'], liberation: ['https://www.liberation.fr/', 'fr'], meduza: ['https://meduza.io/', 'ru'], heise: ['https://www.heise.de/', 'de'], react: ['https://ja.react.dev/learn', 'ja'], github: ['https://github.com/ruanyf/weekly', 'zh'],
  aljazeera: ['https://www.aljazeera.net/', 'ar'], naver: ['https://news.naver.com/', 'ko'], habr: ['https://habr.com/ru/feed/', 'ru'], elpais: ['https://elpais.com/', 'es'] };
const names = process.argv.slice(2), b = await launch(), t = suite('site'), sw = b.sw;
await sw.evaluate(() => chrome.storage.local.set({ offer: false }));
const measure = p => p.evaluate(() => { const o = [], w = document.createTreeWalker(document.body, 4); while (w.nextNode()) { const n = w.currentNode, e = n.parentElement; if (!e || e.closest('script,style,noscript,code,pre,textarea,template')) continue; const r = document.createRange(); r.selectNode(n); const c = r.getBoundingClientRect(); if (c.width && c.bottom > 0 && c.top < innerHeight && n.data.trim()) o.push(n.data.trim()); } return o; });
const RX = { ja: /[\u3040-\u30ff]/, zh: /[\u4e00-\u9fff]/, ar: /[\u0600-\u06ff]/, ko: /[\uac00-\ud7af]/, ru: /[\u0400-\u04ff]/ };
await Promise.all(names.map(async k => { const [url, lang] = SITES[k]; try {
  const { p, id } = await open(b, url); await sleep(2500); const errs = p.pageErrors.length, before = await measure(p), t0 = Date.now(); await toggle(sw, id);
  const left = async () => { const a = await measure(p); const same = RX[lang] ? a.filter(x => RX[lang].test(x)) : a.filter(x => x.split(/\s+/).length > 3 && before.includes(x)); return { n: a.length, same }; };
  let l; await until(async () => { l = await left(); return l.same.length <= l.n * 0.05; }, 15000); const screen = ((Date.now() - t0) / 1000).toFixed(1);
  const done = await until(async () => { const x = await state(sw, id); return x.phase === 'done' && x.total > 0; }, 25000); await sleep(500); l = await left(); const st = await state(sw, id); await p.screenshot({ path: `shot-${k}.png` });
  t.check(`${k}: screen translated in ${screen}s; ${l.same.length}/${l.n} pieces left; ${st.done}/${st.total} units, ${st.phase}; new page errors ${p.pageErrors.length - errs}`, done && before.length > 10 && l.same.length <= l.n * 0.05, [st, before.length, l.same.slice(0, 8)]);
  await toggle(sw, id); await sleep(800); const back = await measure(p), ok = back.filter(x => before.includes(x)).length; t.check(`${k}: original restored (${ok}/${back.length} pieces match)`, ok >= back.length * 0.85, back.filter(x => !before.includes(x)).slice(0, 6));
} catch (e) { t.check(`${k}: ran`, false, e.message); } }));
t.end(b.errors); await b.close();
