importScripts('common.js', 'engine.js');

/* ---------- per-tab state (kept in session storage so it survives the worker being shut down) ---------- */
const tabs = new Map(); // tabId -> { active, host, tl, sl, offerDismissed, frames: { frameId: stats } }
const loaded = chrome.storage.session.get('tabs').then(r => {
  for (const [id, st] of Object.entries(r.tabs || {})) tabs.set(+id, st);
}).catch(() => {});
let saveTimer;
function saveTabs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.session.set({ tabs: Object.fromEntries(tabs) }).catch(() => {}), 100);
}
function tabState(id) {
  if (!tabs.has(id)) tabs.set(id, { active: false, host: '', frames: {} });
  return tabs.get(id);
}
const toTab = (tabId, msg, frameId) =>
  chrome.tabs.sendMessage(tabId, msg, frameId == null ? {} : { frameId }).catch(() => undefined);

/* ---------- start / stop ---------- */
const BLOCKED = 'Chrome does not allow extensions on this page.';
async function ensureInjected(tabId) {
  // Tabs that were open before the extension was installed have no content script yet.
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['common.js', 'content.js'], injectImmediately: true });
  } catch (e) {
    const file = /file/i.test(e.message) && /access|permission/i.test(e.message);
    throw new Error(file ? 'To translate local files, turn on "Allow access to file URLs" for this extension in chrome://extensions.' : BLOCKED);
  }
}

async function startTab(tabId, opts = {}) {
  await loaded;
  await ensureInjected(tabId);
  const s = await PT.getSettings();
  const st = tabState(tabId);
  const top = await toTab(tabId, { type: 'info' }, 0);
  Object.assign(st, { active: true, host: top?.host || st.host, tl: opts.tl || s.targetLang, sl: opts.sl || '', frames: {}, error: '' });
  saveTabs();
  badge(tabId, st);
  await toTab(tabId, startMsg(st, s));
}
const startMsg = (st, s) => ({ type: 'start', tl: st.tl, sl: st.sl, respectInner: s.respectInner });

async function stopTab(tabId) {
  await loaded;
  const st = tabState(tabId);
  Object.assign(st, { active: false, frames: {} });
  saveTabs();
  badge(tabId, st);
  await toTab(tabId, { type: 'stop' });
}
async function toggleTab(tabId) {
  await loaded;
  if (tabState(tabId).active) return stopTab(tabId);
  return startTab(tabId);
}
// Used where there is no popup to show an error in (shortcut, right-click menu).
async function guarded(tabId, fn) {
  try { await fn(); } catch (e) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#c5221f' }).catch(() => {});
    await chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
    await chrome.action.setTitle({ tabId, title: e.message }).catch(() => {});
  }
}

/* ---------- status, gathered from all frames ---------- */
function summary(st) {
  const f = Object.values(st.frames);
  const sum = k => f.reduce((n, x) => n + (x[k] || 0), 0);
  const err = f.find(x => x.error);
  const total = sum('total'), done = sum('done');
  return {
    active: st.active, tl: st.tl, sl: st.sl, total, done, changed: sum('changed'),
    error: err?.error || '', retryAt: err?.retryAt || 0,
    lang: st.frames[0]?.lang || f.find(x => x.lang)?.lang || '',
    phase: !st.active ? 'off' : err ? 'error' : done < total ? 'busy' : 'done'
  };
}
function badge(tabId, st) {
  const p = summary(st);
  const text = { off: '', error: '!', busy: '…', done: '✓' }[p.phase];
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: p.phase === 'error' ? '#c5221f' : '#1a5fd0' }).catch(() => {});
  chrome.action.setTitle({ tabId, title: p.error || (p.active ? 'Translated. Click for options' : 'Translate this page') }).catch(() => {});
}

/* ---------- a page (or frame) has loaded: should it be translated automatically? ---------- */
async function onHello(msg, sender) {
  const tabId = sender.tab.id;
  const st = tabState(tabId);
  const s = await PT.getSettings();
  if (sender.frameId !== 0) return st.active ? startMsg(st, s) : null;

  const host = msg.host;
  const never = s.neverSites.includes(host);
  const sticky = st.active && st.host === host; // user is clicking around a site they are translating
  const wasActive = st.active;
  const dismissed = st.offerDismissed === host;
  Object.assign(st, { host, frames: {}, offerDismissed: dismissed ? host : '' });
  if (!sticky) Object.assign(st, { tl: s.targetLang, sl: '' });
  st.active = !never && (s.alwaysSites.includes(host) || sticky);
  saveTabs();
  badge(tabId, st);
  if (st.active) {
    toTab(tabId, startMsg(st, s));
    return null;
  }
  if (wasActive) toTab(tabId, { type: 'stop' });
  // Ask the page to work out its language (locally, nothing is sent to Google).
  if (!never && (s.alwaysLangs.length || (s.offer && !dismissed))) return { type: 'detect' };
  return null;
}
async function onLang(msg, sender) {
  const s = await PT.getSettings();
  const st = tabState(sender.tab.id);
  if (st.active || !msg.lang || msg.lang === s.targetLang || s.neverSites.includes(st.host)) return null;
  if (s.alwaysLangs.includes(msg.lang)) { await startTab(sender.tab.id); return null; }
  return s.offer && st.offerDismissed !== st.host ? { type: 'offer', lang: msg.lang, tl: s.targetLang } : null;
}

/* ---------- messages ---------- */
const handlers = {
  hello: onHello,
  lang: onLang,
  // Page came back from the back/forward cache still translated (or not).
  resync: (m, sender) => { const st = tabState(sender.tab.id); Object.assign(st, { active: m.active, host: m.host, frames: {} }); saveTabs(); badge(sender.tab.id, st); },
  stats: (m, sender) => {
    const st = tabState(sender.tab.id);
    if (!st.active) return;
    st.frames[sender.frameId] = m.stats;
    saveTabs();
    badge(sender.tab.id, st);
    toTab(sender.tab.id, { type: 'status', status: summary(st) }, 0);
  },
  translate: async m => {
    try { return { ok: true, results: await Engine.translate(m.items, m.tl, m) }; }
    catch (e) { return { ok: false, error: e.message, retryable: e.retryable !== false }; }
  },
  dismissOffer: (m, sender) => { const st = tabState(sender.tab.id); st.offerDismissed = st.host; saveTabs(); },
  setList: (m) => PT.setInList(m.list, m.value, m.on),
  // tabId comes from the popup; the in-page bar uses its own tab.
  start: async (m, sender) => { try { await startTab(m.tabId ?? sender.tab.id, m); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } },
  stop: async (m, sender) => { await stopTab(m.tabId ?? sender.tab.id); return { ok: true }; },
  retry: (m, sender) => { Engine.unblock(); return toTab(m.tabId ?? sender.tab.id, { type: 'retry' }); },
  tabInfo: async m => {
    let page = await toTab(m.tabId, { type: 'info' }, 0);
    if (!page) {
      try { await ensureInjected(m.tabId); page = await toTab(m.tabId, { type: 'info' }, 0); }
      catch (e) { return { ok: false, error: e.message }; }
    }
    if (!page) return { ok: false, error: BLOCKED };
    return { ok: true, page, status: summary(tabState(m.tabId)) };
  },
  selection: async m => ({ shown: await showSelection(m.tabId) }),
  testKey: async m => {
    try { return { ok: true, text: await Engine.testKey(m.key) }; } catch (e) { return { ok: false, error: e.message }; }
  }
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const h = handlers[msg?.type];
  if (!h || sender.id !== chrome.runtime.id) return;
  loaded.then(() => h(msg, sender)).then(r => reply(r ?? null), e => { console.warn(msg.type, e); reply(null); });
  return true;
});

/* ---------- selected text ---------- */
// Find which frame holds the selection (shortcut and popup do not tell us).
async function findSelection(tabId) {
  const res = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true }, injectImmediately: true,
    func: () => {
      const a = document.activeElement;
      let text = getSelection()?.toString() || '';
      const field = a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'password'));
      if (!text && field && a.selectionStart != null) text = a.value.slice(a.selectionStart, a.selectionEnd);
      return { text, focus: document.hasFocus() && !/^I?FRAME$/.test(a?.tagName || '') };
    }
  });
  const withText = res.filter(r => r.result?.text.trim());
  return withText.find(r => r.result.focus) || withText[0];
}
async function showSelection(tabId, frameId, text) {
  await ensureInjected(tabId);
  if (text === undefined) {
    const f = await findSelection(tabId);
    frameId = f?.frameId ?? 0;
    text = f?.result.text || '';
  }
  const s = await PT.getSettings();
  const msg = { type: 'selection', text, tl: s.targetLang };
  // A small frame has no room for the popup, so the main page shows it instead.
  if (!await toTab(tabId, msg, frameId) && frameId) await toTab(tabId, msg, 0);
  return !!text.trim();
}

/* ---------- menus, shortcuts, tab clean-up ---------- */
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'page', title: 'Translate this page / show original', contexts: ['page', 'frame', 'link', 'image'] });
    chrome.contextMenus.create({ id: 'sel', title: 'Translate "%s"', contexts: ['selection'] });
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || tab.id < 0) return;
  guarded(tab.id, () => info.menuItemId === 'sel' ? showSelection(tab.id, info.frameId, info.selectionText) : toggleTab(tab.id));
});
chrome.commands.onCommand.addListener((cmd, tab) => {
  if (!tab?.id) return;
  guarded(tab.id, () => cmd === 'translate-selection' ? showSelection(tab.id) : toggleTab(tab.id));
});
chrome.tabs.onRemoved.addListener(id => loaded.then(() => { tabs.delete(id); saveTabs(); }));
