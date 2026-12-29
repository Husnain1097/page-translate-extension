// Runs in every frame. Changes only the text inside existing text nodes and a few attributes, never the page's
// structure, so links, event handlers and frameworks such as React keep working.
(() => {
  if (globalThis.__ptLoaded) return;
  globalThis.__ptLoaded = true;

  const TOP = window === window.top;
  const { norm, RTL, langName } = PT;
  const now = () => performance.now();

  /* ====================================================================== messaging */
  let orphaned = false;
  async function ask(msg) {
    try { return await chrome.runtime.sendMessage(msg); }
    catch (e) {
      if (!chrome.runtime?.id || /invalidated/i.test(e.message)) orphaned = true;
      return undefined;
    }
  }

  /* ====================================================================== what to translate */
  const INLINE = new Set(('A ABBR ACRONYM B BDI BDO BIG CITE DATA DEL DFN EM FONT I INS LABEL MARK NOBR Q RP RT RUBY S SMALL SPAN STRIKE STRONG ' +
    'SUB SUP TIME TT U VAR WBR').split(' '));
  const SKIP = new Set(('SCRIPT STYLE NOSCRIPT TEMPLATE CODE PRE KBD SAMP TEXTAREA INPUT IFRAME FRAME OBJECT EMBED CANVAS VIDEO AUDIO MATH LINK META ' +
    'MJX-CONTAINER').split(' '));
  const SKIP_SEL = '.monaco-editor,.CodeMirror,.cm-editor,.ace_editor,.katex,.MathJax,[role="textbox"],[class*="material-icons"],[class*="material-symbols"],.google-symbols,.material-icon';
  const ATTRS = ['placeholder', 'title', 'alt', 'aria-label', 'aria-placeholder', 'aria-description', 'aria-roledescription'];
  const LETTER = /\p{L}/u;
  const CJK_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\uff00-\uffef]$/u;
  const NOSPACE = new Set(['zh-CN', 'zh-TW', 'ja', 'th', 'lo', 'km', 'my']);
  const MAX_TEXT = 3000; // characters in one string sent to Google

  let host = null; // our own UI element
  let respectInner = false;

  const isEl = n => n?.nodeType === 1;
  const tag = el => el.tagName.toUpperCase();
  function shadowOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    try { return chrome.dom?.openOrClosedShadowRoot?.(el) || null; } catch { return null; }
  }
  function skipped(el) {
    if (el === host || SKIP.has(tag(el))) return true;
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce.toLowerCase() !== 'false') return true;
    if (el.matches(SKIP_SEL)) return true;
    return respectInner && el !== document.documentElement && el !== document.body &&
      (el.getAttribute('translate') === 'no' || el.classList.contains('notranslate'));
  }
  const parentOf = n => n.parentNode || (n.nodeType === 11 ? n.host : null);
  function inSkipped(n) {
    for (; n && n.nodeType !== 9; n = parentOf(n)) {
      if (isEl(n) && (skipped(n) || (tag(n) === 'HEAD'))) return !(isEl(n) && tag(n) === 'HEAD');
    }
    return !n; // detached
  }
  function inline(el) {
    if (!INLINE.has(tag(el))) return false;
    const d = getComputedStyle(el).display;
    return d === 'inline' || d === 'contents' || d === 'none' || d.startsWith('ruby');
  }
  function blockOf(node) {
    let p = node.parentNode;
    while (isEl(p) && inline(p) && p.parentNode) p = p.parentNode;
    return p;
  }
  // "home", "arrow_back" in an icon font are picture names, not words.
  function iconWord(node) {
    if (!/^\s*[a-z0-9_]{2,40}\s*$/.test(node.data)) return false;
    const p = node.parentElement;
    return !!p && /icon|symbol|glyph/i.test(getComputedStyle(p).fontFamily);
  }

  /* ====================================================================== state */
  let active = false, epoch = 0, tl = 'en', slForced = '', pageLang = '';
  let recs = new WeakMap();      // Text -> { orig, trans, unit }
  let touched = new Set();       // WeakRef<Text>, everything we wrote to
  let attrRecs = new WeakMap();  // Element -> Map(attr -> { orig, trans, unit })
  let touchedEls = new Set();    // WeakRef<Element> with changed attributes
  let dirs = new Map();          // Element -> original dir (null = none)
  let roots = new Set();         // observed documents and shadow roots
  const cache = new Map();       // string -> { t, src }, so re-rendered content is swapped before it is painted

  const recOrig = (rec, cur) => rec && rec.trans !== null && cur === rec.trans ? rec.orig : cur;
  const origText = n => recOrig(recs.get(n), n.data);

  /* ---------- units: one or more strings to translate plus a way to put the answer back ---------- */
  let hot = [], cold = [];
  let stats = { total: 0, done: 0, changed: 0 };
  let byEl = new WeakMap(); // Element -> units waiting to scroll into view
  const COLD_BUDGET = 120000; // characters translated ahead of scrolling; the rest waits until it is near the screen
  let coldLeft = COLD_BUDGET, coldAt = 0;

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  const unesc = s => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, x, n) => {
    if (n) return NAMED[n.toLowerCase()] ?? m;
    const c = d ? +d : parseInt(x, 16);
    return c && c <= 0x10ffff ? String.fromCodePoint(c) : m;
  });
  const squash = s => s.replace(/\s+/g, ' ').trim();

  // Google keeps <a i=N> markers around each piece but may reorder them, because word order differs between languages.
  // Returns the pieces in reading order.
  function pieces(html, n) {
    const segs = [];
    let cur = -1;
    for (const part of html.split(/(<[^>]*>)/)) {
      if (!part) continue;
      if (part[0] === '<') {
        const m = /^<a\s+i\s*=\s*["']?(\d+)/i.exec(part);
        if (m) cur = Math.min(+m[1], n - 1);
        else if (/^<\/a/i.test(part)) cur = -1;
        continue;
      }
      const t = unesc(part), last = segs[segs.length - 1];
      if (last && (cur < 0 || last.i === cur)) last.t += t; // spaces and stray words between markers join the piece before
      else if (last || cur >= 0 || t.trim()) segs.push({ i: Math.max(cur, 0), t });
    }
    return segs;
  }
  // Decide which text node gets which piece, without moving any node. kinds: 0 plain text, 1 bold/span etc, 2 link or button.
  // The sentence must read in the right order, and a link must keep its own words. If both are impossible, links win.
  function arrange(segs, kinds) {
    const n = kinds.length;
    for (const level of [1, 2]) {
      const main = new Map(); // fixed node -> its longest piece
      for (const s of segs) if (kinds[s.i] >= level && s.t.length > (main.get(s.i)?.t.length ?? -1)) main.set(s.i, s);
      const fixed = segs.filter(s => main.get(s.i) === s);
      if (fixed.some((s, k) => k && s.i < fixed[k - 1].i)) continue;
      const out = new Array(n).fill('');
      let at = 0; // earliest node that may still receive text
      let prev = -1;
      segs.forEach((s, k) => {
        if (main.get(s.i) === s) { out[s.i] += s.t; prev = at = s.i; return; }
        const next = segs.slice(k + 1).find(x => main.get(x.i) === x)?.i ?? n;
        const free = i => i > prev && i < next && kinds[i] < level && i >= at;
        let to = free(s.i) ? s.i : -1;
        for (let i = at; to < 0 && i < next; i++) if (free(i)) to = i;
        if (to < 0) to = at > prev && at < next && kinds[at] < level ? at : prev >= 0 ? prev : next < n ? next : 0;
        out[to] += s.t; at = Math.max(at, Math.min(to, n - 1));
      });
      return out;
    }
    const out = new Array(n).fill('');
    for (const s of segs) out[s.i] += s.t;
    return out;
  }

  // Keep the page's own spaces around the text.
  function fit(orig, text, spaceAfter) {
    const lead = /^\s*/.exec(orig)[0], trail = /\s*$/.exec(orig)[0];
    const t = text.replace(/\s+/g, ' ').trim();
    return lead + t + (trail || (spaceAfter && t ? ' ' : ''));
  }

  const slFor = s => {
    if (slForced) return slForced;
    // Very short labels are often misdetected on their own, so use the page's language for those.
    return s.length < 25 && pageLang && pageLang !== tl ? pageLang : 'auto';
  };
  const same = r => r.src && r.src === tl;

  function register(unit) {
    // unit: { el, strings: [{q, sl}], apply(results), valid() }
    unit.strings = unit.strings.map(q => ({ q, sl: slFor(q) }));
    unit.key = q => `${q.sl}|${q.q}`;
    const hit = unit.strings.map(s => cache.get(unit.key(s)));
    if (hit.every(Boolean)) { finish(unit, hit); return; }
    unit.size = unit.strings.reduce((n, s) => n + s.q.length, 0);
    unit.state = 'new';
    cold.push(unit);
    if (unit.el) {
      if (byEl.has(unit.el)) byEl.get(unit.el).push(unit); else { byEl.set(unit.el, [unit]); io.observe(unit.el); }
    }
  }
  function finish(unit, results) {
    if (!unit.valid()) return;
    if (results.every(same)) return; // already in the target language
    try { unit.apply(results.map(r => r.t)); stats.changed++; } catch (e) { console.debug('[Page Translate]', e); }
  }

  function writeText(node, rec, value) {
    if (value === node.data) { rec.trans = value; return; }
    rec.trans = value;
    node.data = value;
    if (!rec.listed) { rec.listed = true; touched.add(new WeakRef(node)); }
  }

  // A run is a line of text split over several nodes, e.g. "Read <a>this page</a> first".
  function addRun(run, block) {
    while (run.length && !run[0].data.trim()) run.shift();
    while (run.length && !run[run.length - 1].data.trim()) run.pop();
    const nodes = run.filter(n => n.data.trim());
    if (!nodes.length) return;
    const texts = nodes.map(origText);
    if (!texts.some(t => LETTER.test(t))) return;
    const id = texts.join('\u0001');
    if (nodes.every((n, i) => { const r = recs.get(n); return r && r.unit.id === id && r.unit.epoch === epoch && r.orig === texts[i]; })) return; // nothing new
    const el = isEl(block) ? block : block?.host || null;

    const unit = { id, epoch, el };
    const mine = nodes.map((n, i) => {
      const old = recs.get(n);
      const rec = { orig: texts[i], trans: old && n.data === old.trans ? old.trans : null, unit, listed: old?.listed };
      recs.set(n, rec);
      return rec;
    });
    unit.valid = () => active && unit.epoch === epoch &&
      nodes.every((n, i) => recs.get(n) === mine[i] && n.data === (mine[i].trans ?? mine[i].orig));

    if (nodes.length === 1) {
      const text = texts[0];
      const pre = /\S\s*\n\s*\S/.test(text) && /^(pre|break-spaces)/.test(getComputedStyle(nodes[0].parentElement || el).whiteSpace);
      const parts = pre ? text.split(/(\n)/) : text.length > MAX_TEXT ? sentences(text) : [text];
      const idx = parts.map((p, i) => LETTER.test(p) ? i : -1).filter(i => i >= 0);
      unit.strings = idx.map(i => esc(squash(parts[i])));
      unit.apply = res => {
        const out = parts.slice();
        idx.forEach((i, j) => { out[i] = fit(parts[i], unesc(res[j].replace(/<[^>]*>/g, ''))); });
        writeText(nodes[0], mine[0], out.join(''));
        setDir(el);
      };
    } else {
      let html = '';
      nodes.forEach((n, i) => {
        const gap = i && (/\s$/.test(texts[i - 1]) || /^\s/.test(texts[i]) || run.indexOf(n) - run.indexOf(nodes[i - 1]) > 1);
        html += (gap ? ' ' : '') + `<a i=${i}>${esc(squash(texts[i]))}</a>`;
      });
      unit.strings = [html];
      const kinds = nodes.map(n => n.parentNode === block ? 0 : n.parentElement?.closest('a,button,[role="button"],[role="link"]') ? 2 : 1);
      unit.apply = ([res]) => {
        const out = arrange(pieces(res, nodes.length), kinds);
        // "next morning" + " ." reads wrong: no space before a full stop, comma or closing bracket.
        const shut = i => /^\s*[.,)\]…]/.test(out[i] || '');
        nodes.forEach((n, i) => {
          const last = i === nodes.length - 1;
          const glued = !last && !/\s$/.test(texts[i]) && !/^\s/.test(texts[i + 1]) && run.indexOf(nodes[i + 1]) - run.indexOf(n) === 1;
          // Chinese, Japanese and Thai have no spaces between words; most targets need them.
          const space = glued && !NOSPACE.has(tl) && (CJK_END.test(texts[i]) || /\s$/.test(out[i])) && !/^[\s.,;:!?)\]}»”’%]/.test(out[i + 1] || '');
          let text = fit(texts[i], out[i], space);
          if (i && shut(i)) text = text.trimStart();
          if (shut(i + 1)) text = text.trimEnd();
          writeText(n, mine[i], text);
        });
        setDir(el);
      };
    }
    register(unit);
  }
  function sentences(text) {
    const out = [];
    let cur = '';
    for (const s of text.match(/[^.!?。！？\n]+[.!?。！？\n]*\s*|[.!?。！？\n]+\s*/g) || [text]) {
      for (let i = 0; i < s.length; i += MAX_TEXT) {
        const bit = s.slice(i, i + MAX_TEXT);
        if (cur.length + bit.length > MAX_TEXT) { out.push(cur); cur = ''; }
        cur += bit;
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  function setDir(el) {
    if (!el || dirs.has(el) || tag(el) === 'TITLE') return;
    const want = RTL.has(tl) ? 'rtl' : 'ltr';
    if (getComputedStyle(el).direction === want) return;
    dirs.set(el, el.getAttribute('dir'));
    el.setAttribute('dir', want);
  }

  /* ---------- attributes ---------- */
  function addAttr(el, name) {
    const cur = el.getAttribute(name);
    if (!cur) return;
    let map = attrRecs.get(el);
    const old = map?.get(name);
    const orig = recOrig(old, cur);
    if (!LETTER.test(orig) || (old && old.orig === orig && old.epoch === epoch) || orig.length > MAX_TEXT || /^https?:\/\/\S+$/.test(orig)) return;
    if (!map) attrRecs.set(el, map = new Map());
    const rec = { orig, trans: old && cur === old.trans ? old.trans : null, epoch, had: true };
    map.set(name, rec);
    register({
      el: name === 'title' || name.startsWith('aria') ? null : el,
      strings: [esc(squash(orig))],
      valid: () => active && rec.epoch === epoch && map.get(name) === rec && el.getAttribute(name) === (rec.trans ?? rec.orig),
      apply: ([res]) => {
        rec.trans = unesc(res.replace(/<[^>]*>/g, ''));
        if (rec.trans === orig) return;
        el.setAttribute(name, rec.trans);
        touchedEls.add(new WeakRef(el));
      }
    });
  }
  // <option> without a value attribute submits its text, so show the translation through "label" and leave the text alone.
  function addOption(el) {
    if (attrRecs.get(el)?.get('label')?.epoch === epoch && attrRecs.get(el).get('label').orig === el.text) return;
    if (el.hasAttribute('label') && !attrRecs.get(el)?.has('label')) return addAttr(el, 'label');
    const orig = el.text;
    if (!LETTER.test(orig)) return;
    const rec = { orig, trans: null, epoch, had: false };
    if (!attrRecs.has(el)) attrRecs.set(el, new Map());
    attrRecs.get(el).set('label', rec);
    register({
      el: null, strings: [esc(squash(orig))],
      valid: () => active && rec.epoch === epoch && el.text === orig,
      apply: ([res]) => { rec.trans = unesc(res); el.setAttribute('label', rec.trans); touchedEls.add(new WeakRef(el)); }
    });
  }
  function addAttrs(el) {
    const t = tag(el);
    if (t === 'INPUT') {
      if (el.type === 'password') return;
      // Button captions only. A named submit button sends its caption to the server, so that one stays as it is.
      if (el.type === 'button' || el.type === 'reset' || (el.type === 'submit' && !el.name)) addAttr(el, 'value');
    }
    if (t === 'OPTGROUP' || t === 'TRACK') addAttr(el, 'label');
    if (!el.attributes.length) return;
    for (const a of ATTRS) if (el.hasAttribute(a)) addAttr(el, a);
  }

  /* ---------- walking the page ---------- */
  // deep=false looks only at the text directly in this block, plus anything inside elements listed in `fresh`.
  function walk(root, deep = true, fresh = null) {
    let run = [], size = 0;
    const flush = block => { if (run.length) addRun(run, block); run = []; size = 0; };
    const visit = (parent, block, deep) => {
      for (let n = parent.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) {
          if (iconWord(n)) { flush(block); continue; }
          if (size > MAX_TEXT || run.length > 60) flush(block);
          run.push(n); size += n.data.length;
          continue;
        }
        if (n.nodeType !== 1) continue;
        if (n === host) continue;
        const isNew = deep || fresh?.has(n);
        const t = tag(n);
        if (t === 'HEAD') { const ti = n.querySelector('title'); if (ti) { visit(ti, ti, true); flush(ti); } continue; }
        if (isNew) addAttrs(n);
        if (skipped(n)) { flush(block); continue; }
        if (t === 'IMG' || t === 'WBR') continue;
        if (t === 'BR') { flush(block); continue; }
        if (t === 'OPTION' && !n.hasAttribute('value')) { if (isNew) addOption(n); continue; }
        if (isNew) { const sr = shadowOf(n); if (sr) { flush(block); addRoot(sr); } }
        if (inline(n)) visit(n, block, isNew);
        else { flush(block); if (isNew) { visit(n, n, true); flush(n); } }
      }
    };
    const block = root;
    visit(root, block, deep);
    flush(block);
  }
  function addRoot(root) {
    if (roots.has(root)) return;
    roots.add(root);
    observer.observe(root, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: [...ATTRS, 'value', 'label'] });
    walk(root);
  }

  /* ====================================================================== changes made by the page */
  // Pages that keep undoing our text, or change it many times a second, get slowed down instead of looping forever.
  const churn = new WeakMap();
  const muted = new Set();
  function tooBusy(node, limit) {
    const t = now();
    let c = churn.get(node);
    if (!c || t - c.t0 > 2000 + c.wait) { c = { t0: t, n: 0, wait: 0, level: c && t - c.t0 < 30000 ? c.level : 0 }; churn.set(node, c); }
    if (c.wait) return true;
    if (++c.n <= limit) return false;
    c.wait = Math.min(60000, 1200 * 2 ** c.level++);
    muted.add(node);
    const e = epoch;
    setTimeout(() => {
      muted.delete(node); c.wait = 0; c.n = Math.floor(limit / 2); c.t0 = now();
      if (active && e === epoch && node.isConnected) { rescan(node); pump(); }
    }, c.wait);
    return true;
  }
  function rescan(node) {
    if (inSkipped(node)) return;
    if (node.nodeType === 3) { const b = blockOf(node); if (b) walk(b, false); }
    else walk(isEl(node) && inline(node) ? blockOf(node) : node);
  }

  const observer = new MutationObserver(records => {
    if (!active) return;
    const blocks = new Map(); // block -> Set of new children
    const attrs = [];
    for (const r of records) {
      if (r.type === 'attributes') {
        const rec = attrRecs.get(r.target)?.get(r.attributeName);
        const v = r.target.getAttribute(r.attributeName);
        if (!v || (rec && v === rec.trans)) continue;
        if (r.attributeName === 'value' && tag(r.target) !== 'INPUT') continue;
        if (!tooBusy(r.target, 12)) attrs.push(r.target);
      } else if (r.type === 'characterData') {
        const n = r.target;
        if (n.nodeType !== 3) continue;
        const rec = recs.get(n);
        if (rec && n.data === rec.trans) continue; // our own change
        if (tooBusy(n, 6) || !n.parentNode) continue;
        const b = blockOf(n);
        if (b && !blocks.has(b)) blocks.set(b, new Set());
      } else {
        if (!r.addedNodes.length || r.target === host) continue;
        let useful = false;
        for (const n of r.addedNodes) if (n !== host && (n.nodeType === 1 || (n.nodeType === 3 && n.data.trim() && recs.get(n)?.trans !== n.data))) { useful = true; break; }
        if (!useful || tooBusy(r.target, 60)) continue;
        const t = r.target;
        const b = isEl(t) && inline(t) ? blockOf(t) : t;
        if (!b) continue;
        if (!blocks.has(b)) blocks.set(b, new Set());
        for (const n of r.addedNodes) if (n.nodeType === 1) blocks.get(b).add(n);
      }
    }
    for (const el of new Set(attrs)) if (el.isConnected && !inSkipped(parentOf(el))) addAttrs(el);
    for (const [b, fresh] of blocks) if (b.isConnected && !inSkipped(b)) walk(b, false, fresh);
    if (cold.length || hot.length) setTimeout(pump, 30);
  });

  // Shadow roots attached later, replaced documents and a removed toolbar cause no mutation we can see, so look now and then.
  let sweepTimer = 0;
  function sweep() {
    clearTimeout(sweepTimer);
    if (!active) return;
    let cost = 0;
    if (!document.hidden) {
      const t0 = now();
      for (const root of [...roots]) {
        if (root.nodeType === 11 && !root.host.isConnected) { roots.delete(root); continue; }
        for (const el of root.querySelectorAll('*')) {
          const sr = shadowOf(el);
          if (sr && el !== host && !roots.has(sr) && !inSkipped(el)) addRoot(sr);
        }
      }
      for (const ref of touched) if (!ref.deref()) touched.delete(ref);
      if (host && !host.isConnected && shadow.childElementCount) document.documentElement?.append(host);
      cost = now() - t0;
      pump();
    }
    sweepTimer = setTimeout(sweep, Math.max(1500, cost * 40));
  }

  /* ====================================================================== sending work, on-screen text first */
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const units = byEl.get(e.target) || [];
      byEl.delete(e.target);
      for (const u of units) if (u.state === 'new') hot.push(u);
    }
    if (hot.length) pump();
  }, { rootMargin: '60% 0px' });

  const MAX_BATCHES = 3, BATCH_CHARS = 3500, BATCH_UNITS = 45;
  let flying = 0, failure = null, retryTimer = 0, failCount = 0;

  function take() {
    const batch = [];
    let chars = 0;
    const from = (list, isCold) => {
      while (list.length && batch.length < BATCH_UNITS && chars < BATCH_CHARS) {
        const u = list.shift();
        if (u.state !== 'new') continue;
        if (!u.valid()) { u.state = 'dead'; continue; }
        const hit = u.strings.map(s => cache.get(u.key(s)));
        if (hit.every(Boolean)) { u.state = 'done'; finish(u, hit); continue; }
        if (isCold) {
          if (coldLeft <= 0 && u.el) continue; // byEl still holds it; it is sent when scrolled near
          coldLeft -= u.size;
        }
        u.state = 'sent';
        batch.push(u); chars += u.size;
      }
    };
    from(hot, false);
    const wasHot = batch.length > 0;
    if (!wasHot && now() >= coldAt) from(cold, true);
    return { batch, prio: wasHot ? 0 : 2 };
  }
  function pump() {
    if (!active || failure) { report(); return; }
    while (flying < MAX_BATCHES) {
      const { batch, prio } = take();
      if (!batch.length) break;
      send(batch, prio);
    }
    if (cold.length && now() < coldAt) setTimeout(pump, coldAt - now() + 5);
    report();
  }
  async function send(batch, prio) {
    const e = epoch;
    flying++;
    stats.total += batch.length;
    const seen = new Map();
    for (const u of batch) for (const s of u.strings) if (!cache.has(u.key(s))) seen.set(u.key(s), s);
    const items = [...seen.values()], keys = [...seen.keys()];
    const r = items.length ? await ask({ type: 'translate', items, tl, prio }) : { ok: true, results: [] };
    if (e !== epoch) return; // stopped or restarted meanwhile
    flying--;
    if (r?.ok) {
      failCount = 0;
      r.results.forEach((x, i) => { if (x) cache.set(keys[i], x); });
      while (cache.size > 8000) cache.delete(cache.keys().next().value);
      for (const u of batch) {
        const hit = u.strings.map(s => cache.get(u.key(s)));
        u.state = 'done';
        if (hit.every(Boolean)) finish(u, hit);
      }
      stats.done += batch.length;
    } else {
      stats.total -= batch.length;
      for (const u of batch) u.state = 'new';
      hot.unshift(...batch); // nothing is lost: it is sent again on retry
      const error = orphaned ? 'The extension was updated. Reload this page to keep translating.' : r?.error || 'The extension did not answer. Try again.';
      if (!failure) {
        failure = { error, retryAt: 0 };
        if (!orphaned && r?.retryable !== false) {
          const wait = Math.min(300, 30 * 2 ** failCount++) * 1000;
          failure.retryAt = Date.now() + wait;
          clearTimeout(retryTimer);
          retryTimer = setTimeout(retry, wait);
        }
      }
    }
    pump();
  }
  function retry() { clearTimeout(retryTimer); failure = null; pump(); }

  let reportTimer = 0, lastReport = '';
  function report() {
    reportTimer ||= setTimeout(() => {
      reportTimer = 0;
      if (!active) return;
      const waiting = hot.filter(u => u.state === 'new').length + (coldLeft > 0 ? cold.filter(u => u.state === 'new').length : 0);
      const s = { total: stats.total + waiting, done: stats.done, changed: stats.changed, lang: slForced || pageLang, error: failure?.error || '', retryAt: failure?.retryAt || 0 };
      const j = JSON.stringify(s);
      if (j === lastReport) return;
      lastReport = j;
      if (orphaned && TOP) ui.status({ active: true, phase: 'error', ...s, tl });
      else ask({ type: 'stats', stats: s });
    }, 200);
  }

  /* ====================================================================== start and stop */
  async function start(o) {
    if (active && tl === o.tl && slForced === (o.sl || '')) { if (failure) retry(); lastReport = ''; report(); return; }
    if (active) stop();
    const e = ++epoch;
    active = true;
    tl = o.tl; slForced = o.sl || ''; respectInner = !!o.respectInner;
    if (document.designMode === 'on') return;
    cache.clear();
    pageLang = await detect();
    if (e !== epoch || !active) return;
    stats = { total: 0, done: 0, changed: 0 };
    hot = []; cold = []; flying = 0; failure = null; failCount = 0; coldLeft = COLD_BUDGET; lastReport = '';
    coldAt = now() + 250;
    addRoot(document);
    pump();
    sweepTimer = setTimeout(sweep, 1500);
  }
  function stop() {
    active = false; epoch++;
    observer.disconnect(); io.disconnect();
    clearTimeout(sweepTimer); clearTimeout(retryTimer);
    for (const ref of touched) {
      const n = ref.deref(), rec = n && recs.get(n);
      if (rec && rec.trans !== null && n.data === rec.trans) n.data = rec.orig;
    }
    for (const ref of touchedEls) {
      const el = ref.deref();
      for (const [name, rec] of (el && attrRecs.get(el)) || [])
        if (rec.trans !== null && el.getAttribute(name) === rec.trans) rec.had ? el.setAttribute(name, rec.orig) : el.removeAttribute(name);
    }
    for (const [el, d] of dirs) d === null ? el.removeAttribute('dir') : el.setAttribute('dir', d);
    recs = new WeakMap(); attrRecs = new WeakMap();
    byEl = new WeakMap(); touched = new Set(); touchedEls = new Set(); dirs = new Map(); roots = new Set();
    hot = []; cold = []; flying = 0; failure = null;
  }

  /* ====================================================================== language of the page, worked out locally */
  function sample() {
    if (!document.body) return '';
    let out = '';
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; out.length < 4000 && (n = w.nextNode());) {
      if (!LETTER.test(n.data) || inSkipped(n.parentNode)) continue;
      out += squash(origText(n)) + ' ';
    }
    return out;
  }
  async function detect() {
    const htmlLang = norm(document.documentElement?.lang || document.querySelector('meta[http-equiv="content-language" i]')?.content);
    const text = sample();
    if (text.length > 40) {
      try {
        const d = await chrome.i18n.detectLanguage(text);
        const best = d.languages.sort((a, b) => b.percentage - a.percentage)[0];
        const code = norm(best?.language);
        if (code && (d.isReliable || code === htmlLang) && best.percentage >= 50) return code;
        if (code && text.length > 200 && best.percentage >= 70) return code;
      } catch { /* fall through to the page's own label */ }
    }
    return htmlLang;
  }

  /* ====================================================================== on-page bar and selection popup */
  const CSS = `
    :host { all: initial !important; }
    * { box-sizing: border-box; margin: 0; }
    .bar, .pop { direction: ltr; text-align: left; position: fixed; z-index: 2147483647; font: 13px/1.45 system-ui, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg);
      border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 6px 24px rgba(0,0,0,.18); --fg:#1c1f24; --bg:#fff; --line:#dcdfe4; --dim:#5c636d; --btn:#eef1f5; --main:#1a5fd0; --on:#fff; --bad:#b3261e; }
    @media (prefers-color-scheme: dark) { .bar, .pop { --fg:#e9ebee; --bg:#23262b; --line:#3a3f47; --dim:#a5acb6; --btn:#343941; --main:#8ab4f8; --on:#10213d; --bad:#f2a19b; } }
    .bar { top: 12px; right: 12px; width: 312px; max-width: calc(100vw - 24px); padding: 10px 12px; overflow: hidden; }
    .row { display: flex; align-items: center; gap: 8px; }
    .msg { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .bad { color: var(--bad); }
    .dim { color: var(--dim); }
    .acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    button { font: inherit; font-weight: 500; color: var(--fg); background: var(--btn); border: 0; border-radius: 8px; padding: 5px 10px; cursor: pointer; }
    button.main { background: var(--main); color: var(--on); }
    button.x { background: none; padding: 2px 7px; font-size: 16px; line-height: 1; color: var(--dim); }
    button:focus-visible { outline: 2px solid var(--main); outline-offset: 2px; }
    .prog { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--main); transition: width .25s; }
    .pop { width: 340px; max-width: calc(100vw - 16px); max-height: min(340px, calc(100vh - 16px)); overflow: auto; padding: 10px 12px 12px; }
    .pop .out { font-size: 15px; line-height: 1.5; margin-top: 6px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }`;

  const h = (t, cls, text, on) => {
    const el = document.createElement(t);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    if (on) el.addEventListener('click', ev => { ev.stopPropagation(); if (ev.isTrusted || globalThis.__ptTest) on(); });
    return el;
  };
  let shadow = null;
  function uiRoot() {
    if (!host) {
      host = document.createElement('page-translate-ui');
      shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet(); // allowed under any page CSP, unlike a <style> tag
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
      globalThis.__ptShadow = shadow; // visible only to this extension's isolated world
    }
    if (!host.isConnected) document.documentElement.append(host);
    return shadow;
  }
  const ui = {
    bar: null, hidden: false, hideTimer: 0, tick: 0,
    draw(kind, msg, { bad, acts = [], progress, onClose } = {}) {
      const root = uiRoot();
      if (!this.bar) { this.bar = h('div', 'bar'); this.bar.setAttribute('role', 'status'); }
      const bar = this.bar;
      const row = h('div', 'row');
      const close = h('button', 'x', '×', () => { this.close(); onClose?.(); });
      close.setAttribute('aria-label', 'Hide');
      row.append(h('div', 'msg' + (bad ? ' bad' : ''), msg), close);
      const box = h('div', 'acts');
      for (const [label, fn, main] of acts) box.append(h('button', main ? 'main' : '', label, fn));
      bar.replaceChildren(row, box);
      if (progress != null) { const p = h('div', 'prog'); p.style.width = `${progress}%`; bar.append(p); }
      if (!bar.isConnected) root.append(bar);
    },
    close() { this.hidden = true; clearInterval(this.tick); clearTimeout(this.hideTimer); this.bar?.remove(); },
    status(s) {
      clearInterval(this.tick); clearTimeout(this.hideTimer);
      if (s.phase === 'off') { this.hidden = false; this.bar?.remove(); if (host && !shadow.childElementCount) host.remove(); return; }
      if (s.phase === 'error') this.hidden = false; // problems are always shown
      if (this.hidden) return;
      const orig = ['Show original', () => ask({ type: 'stop' })];
      if (s.phase === 'error') {
        const show = () => {
          const left = Math.max(0, Math.round((s.retryAt - Date.now()) / 1000));
          this.draw('error', s.error + (s.retryAt ? ` Trying again in ${left} s.` : ''), { bad: true, acts: [['Try again', () => { this.draw('busy', 'Trying again…'); ask({ type: 'retry' }).then(() => orphaned && this.draw('error', s.error, { bad: true })); }, true], orig] });
        };
        show();
        if (s.retryAt) this.tick = setInterval(show, 1000);
      } else if (s.phase === 'busy') {
        const pct = s.total ? Math.floor(100 * s.done / s.total) : 0;
        this.draw('busy', `Translating to ${langName(s.tl)}… ${pct}%`, { progress: pct, acts: [orig] });
      } else {
        const from = s.lang && s.lang !== s.tl ? ` from ${langName(s.lang)}` : '';
        this.draw('done', s.changed ? `Translated${from} to ${langName(s.tl)}` : `Nothing to translate: the text is already in ${langName(s.tl)}.`, { acts: [orig] });
        this.hideTimer = setTimeout(() => { this.hidden = true; this.bar?.remove(); }, 8000);
      }
    },
    offer(lang, target) {
      if (active) return;
      const drop = () => this.bar?.remove();
      this.draw('offer', `This page is in ${langName(lang)}. Translate it to ${langName(target)}?`, {
        acts: [
          ['Translate', () => { drop(); ask({ type: 'start' }); }, true],
          [`Always ${langName(lang)}`, async () => { drop(); await ask({ type: 'setList', list: 'alwaysLangs', value: lang, on: true }); ask({ type: 'start' }); }],
          ['Never this site', async () => { drop(); ask({ type: 'setList', list: 'neverSites', value: siteHost(), on: true }); }]
        ],
        onClose: () => { this.hidden = false; ask({ type: 'dismissOffer' }); }
      });
    }
  };

  async function showSelection(m) {
    if (!TOP && (innerWidth < 300 || innerHeight < 160)) return false;
    const sel = getSelection();
    // The browser's right-click text loses line breaks, so prefer the live selection.
    const text = ((sel && !sel.isCollapsed && sel.toString().trim()) || m.text).trim().slice(0, 5000);

    const rect = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).getBoundingClientRect() : null;
    const root = uiRoot();
    root.querySelector('.pop')?.remove();
    const pop = h('div', 'pop');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Translation');
    const head = h('div', 'msg dim', `Translating to ${langName(m.tl)}…`);
    const out = h('div', 'out');
    const row = h('div', 'row');
    const done = () => { pop.remove(); if (!shadow.childElementCount) host.remove(); removeEventListener('pointerdown', away, true); removeEventListener('keydown', esckey, true); };
    const away = ev => { if (ev.target !== host) done(); };
    const esckey = ev => { if (ev.key === 'Escape') done(); };
    row.append(head, h('button', 'x', '×', done));
    pop.append(row, out);
    root.append(pop);
    const place = () => {
      const r = rect && (rect.width || rect.height) ? rect : { left: innerWidth / 2 - 170, bottom: 60, top: 60 };
      const w = pop.offsetWidth, ht = pop.offsetHeight;
      pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
      pop.style.top = `${r.bottom + 8 + ht < innerHeight ? Math.max(8, r.bottom + 8) : Math.max(8, r.top - ht - 8)}px`;
    };
    place();
    addEventListener('pointerdown', away, true);
    addEventListener('keydown', esckey, true);
    if (!text) { head.textContent = 'Select some text first.'; return true; }

    const run = async () => {
      const lines = text.split(/(\n+)/).flatMap(l => l.length > MAX_TEXT ? sentences(l) : [l]);
      const idx = lines.map((l, i) => LETTER.test(l) ? i : -1).filter(i => i >= 0);
      const r = await ask({ type: 'translate', items: idx.map(i => ({ q: esc(squash(lines[i])), sl: 'auto' })), tl: m.tl, prio: -1 });
      if (r?.ok) {
        idx.forEach((i, j) => { lines[i] = fit(lines[i], unesc(r.results[j].t.replace(/<[^>]*>/g, ''))); });
        out.textContent = lines.join('');
        out.dir = 'auto';
        const from = r.results[0]?.src;
        head.textContent = `${from ? langName(from) : 'Detected'} → ${langName(m.tl)}`;
      } else {
        head.className = 'msg bad';
        head.textContent = orphaned ? 'The extension was updated. Reload this page.' : r?.error || 'The extension did not answer.';
        out.replaceChildren(h('button', 'main', 'Try again', () => { head.className = 'msg dim'; head.textContent = 'Translating…'; out.textContent = ''; run(); }));
      }
      place();
    };
    run();
    return true;
  }

  /* ====================================================================== wiring */
  const siteHost = () => PT.hostOf(location.href);
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    switch (m.type) {
      case 'start': start(m); break;
      case 'stop': if (active) stop(); if (TOP) ui.status({ phase: 'off' }); break;
      case 'retry': if (active) { failCount = 0; retry(); } break;
      case 'status': if (TOP && (active || m.status.phase === 'off')) ui.status(m.status); break;
      case 'info': detect().then(lang => reply({ lang, host: siteHost(), active })); return true;
      case 'selection': showSelection(m).then(reply, () => reply(false)); return true;
    }
    reply(true);
  });

  async function hello(tries = 0) {
    const r = await ask({ type: 'hello', host: siteHost() });
    if (r?.type === 'start') return start(r);
    if (r?.type !== 'detect') return;
    // Single-page apps may still be empty, so look again a few times.
    for (const wait of [0, 1000, 2500, 5000]) {
      await new Promise(f => setTimeout(f, wait));
      if (active) return;
      if (sample().length < 200 && wait < 5000) continue;
      const lang = await detect();
      if (!lang) continue;
      const a = await ask({ type: 'lang', lang });
      if (a?.type === 'offer') ui.offer(a.lang, a.tl);
      return;
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && active) sweep(); });
  if (document.prerendering) document.addEventListener('prerenderingchange', () => hello(), { once: true });
  else hello();
  addEventListener('pageshow', ev => { if (ev.persisted && TOP) { ask({ type: 'resync', active, host: siteHost() }); lastReport = ''; if (active) report(); } });
})();
