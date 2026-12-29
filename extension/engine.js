// Talks to Google Translate. Runs only in the service worker, so a page's CSP cannot block it.
const Engine = (() => {
  const FREE_URL = 'https://translate.googleapis.com/translate_a/t';
  const CLOUD_URL = 'https://translation.googleapis.com/language/translate/v2';
  const MAX_CHARS = 5000, MAX_ITEMS = 60;      // per request
  const MAX_PARALLEL = 4, MIN_GAP = 90;        // request rate limit
  const RETRIES = 3;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  class TranslateError extends Error {
    constructor(message, { retryable = true, rate = false, wait = 0 } = {}) { super(message); Object.assign(this, { retryable, rate, wait }); }
  }

  /* ---------- cache: memory, mirrored to session storage (never written to disk) ---------- */
  const cache = new Map();
  const CACHE_MAX = 6000;
  const ready = chrome.storage.session.get('cache').then(r => { for (const [k, v] of r.cache || []) cache.set(k, v); }).catch(() => {});
  let cacheTimer;
  function remember(k, v) {
    cache.delete(k); cache.set(k, v);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    cacheTimer ||= setTimeout(() => { cacheTimer = 0; chrome.storage.session.set({ cache: [...cache].slice(-2500) }).catch(() => {}); }, 3000);
  }

  /* ---------- rate limiter: priority queue, small gap between requests, shared cool-down ---------- */
  const queue = [];
  let running = 0, lastStart = 0, coolUntil = 0, blockedUntil = 0, timer = 0;
  function schedule(job, prio) {
    return new Promise((res, rej) => {
      const at = queue.findIndex(q => q.prio > prio);
      queue.splice(at < 0 ? queue.length : at, 0, { job, prio, res, rej });
      drain();
    });
  }
  function drain() {
    if (timer || running >= MAX_PARALLEL || !queue.length) return;
    const wait = Math.max(lastStart + MIN_GAP, coolUntil) - Date.now();
    if (wait > 0) { timer = setTimeout(() => { timer = 0; drain(); }, wait); return; }
    const q = queue.shift();
    running++; lastStart = Date.now();
    q.job().then(q.res, q.rej).finally(() => { running--; drain(); });
    drain();
  }

  async function withRetry(call, prio) {
    for (let n = 0; ; n++) {
      if (Date.now() < blockedUntil) throw new TranslateError('Google is limiting requests from your connection right now.', { rate: true });
      try { return await schedule(call, prio); }
      catch (e) {
        if (e.retryable === false) throw e;
        if (n >= RETRIES) {
          if (e.rate) blockedUntil = Date.now() + 30000; // stop every queued batch from hammering too
          throw e;
        }
        const wait = Math.min(15000, e.wait || 800 * 2 ** n) + Math.random() * 300;
        if (e.rate) coolUntil = Math.max(coolUntil, Date.now() + wait);
        await sleep(wait);
      }
    }
  }

  async function post(url, init) {
    let r;
    try { r = await fetch(url, { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000), ...init }); }
    catch (e) {
      throw new TranslateError(e.name === 'TimeoutError' ? 'Google Translate took too long to answer.' : 'Could not reach Google Translate. Check your internet connection or a blocker or firewall.');
    }
    return r;
  }

  /* ---------- the two ways in ---------- */
  async function freeCall(qs, sl, tl) {
    const body = new URLSearchParams();
    for (const q of qs) body.append('q', q);
    const r = await post(`${FREE_URL}?client=gtx&format=html&v=1.0&sl=${sl}&tl=${tl}`, { body });
    if (r.status === 429 || r.status === 403 || r.redirected)
      throw new TranslateError('Google is limiting requests from your connection right now.', { rate: true, wait: (+r.headers.get('retry-after') || 0) * 1000 });
    if (!r.ok) throw new TranslateError(`Google Translate returned an error (${r.status}).`, { retryable: r.status >= 500 });
    let d;
    try { d = await r.json(); } catch { throw new TranslateError('Google Translate sent an answer this extension does not understand. The free service may have changed.'); }
    if (!Array.isArray(d)) d = [d];
    // sl=auto gives [[text, lang], ...]; a fixed source gives [text, ...]
    if (qs.length === 1 && d.length === 2 && typeof d[0] === 'string' && sl === 'auto') d = [d];
    if (d.length !== qs.length) throw new TranslateError('Google Translate sent an incomplete answer.');
    return d.map(x => Array.isArray(x) ? { t: String(x[0]), src: PT.norm(x[1]) } : { t: String(x), src: sl });
  }
  async function cloudCall(qs, sl, tl, key) {
    const r = await post(CLOUD_URL, {
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ q: qs, target: tl, format: 'html', ...(sl === 'auto' ? {} : { source: sl }) })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = d.error?.message || `error ${r.status}`;
      const rate = r.status === 429 || /rate limit|quota/i.test(why);
      throw new TranslateError(`Cloud Translation: ${why}`, { retryable: rate || r.status >= 500, rate });
    }
    return d.data.translations.map(x => ({ t: x.translatedText, src: PT.norm(x.detectedSourceLanguage) || sl }));
  }

  // items: [{ q, sl }]  ->  [{ t, src }] in the same order
  async function translate(items, tl, { prio = 1 } = {}) {
    await ready;
    const { apiKey } = await chrome.storage.local.get({ apiKey: '' });
    const out = new Array(items.length);
    const need = new Map(); // sl -> Map(q -> [indexes])
    items.forEach(({ q, sl }, i) => {
      sl = sl || 'auto';
      const k = `${sl}|${tl}|${q}`;
      if (cache.has(k)) { out[i] = cache.get(k); return; }
      if (!need.has(sl)) need.set(sl, new Map());
      const m = need.get(sl);
      m.has(q) ? m.get(q).push(i) : m.set(q, [i]);
    });
    const jobs = [];
    for (const [sl, m] of need) {
      let part = [], chars = 0;
      const send = () => {
        if (!part.length) return;
        const qs = part; part = []; chars = 0;
        const call = () => apiKey ? cloudCall(qs, sl, tl, apiKey) : freeCall(qs, sl, tl);
        jobs.push(withRetry(call, prio).then(res => res.forEach((r, j) => {
          remember(`${sl}|${tl}|${qs[j]}`, r);
          for (const i of m.get(qs[j])) out[i] = r;
        })));
      };
      for (const q of m.keys()) {
        if (part.length >= MAX_ITEMS || (chars && chars + q.length > MAX_CHARS)) send();
        part.push(q); chars += q.length;
      }
      send();
    }
    await Promise.all(jobs);
    return out;
  }

  return {
    translate,
    unblock() { blockedUntil = 0; coolUntil = 0; },
    testKey: async key => (await cloudCall(['Hallo Welt'], 'auto', 'en', key))[0].t
  };
})();
