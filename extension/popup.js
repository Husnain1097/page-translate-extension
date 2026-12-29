const $ = id => document.getElementById(id);
const send = m => chrome.runtime.sendMessage(m);
let tabId, info, settings, timer;

function fill(select, first) {
  const opts = PT.CODES.map(c => [c, PT.langName(c)]).sort((a, b) => a[1].localeCompare(b[1]));
  select.replaceChildren(...(first ? [new Option(first, '')] : []), ...opts.map(([v, t]) => new Option(t, v)));
}
function draw() {
  const s = info.status;
  $('go').textContent = s.active ? 'Show original' : 'Translate this page';
  $('status').className = 'small ' + (s.phase === 'error' ? 'bad' : 'dim');
  const pct = s.total ? Math.floor(100 * s.done / s.total) : 0;
  $('bar').hidden = s.phase !== 'busy';
  $('bar').value = pct;
  $('retry').hidden = s.phase !== 'error';
  $('status').textContent = {
    off: info.page.lang ? `This page looks like ${PT.langName(info.page.lang)}.` : 'Language not detected yet. You can still translate.',
    busy: `Translating… ${pct}%`,
    done: s.changed ? 'Translated.' : 'Nothing to translate: the text is already in this language.',
    error: s.error
  }[s.phase];
}
async function refresh() {
  const r = await send({ type: 'tabInfo', tabId });
  if (!r?.ok) {
    clearInterval(timer);
    $('main').hidden = true; $('sel').hidden = true;
    $('blocked').hidden = false;
    $('blocked').textContent = (r?.error || 'The extension did not answer. Close this and try again.');
    return false;
  }
  info = r;
  draw();
  return true;
}
async function drawRules() {
  settings = await PT.getSettings();
  const { host, lang } = info.page;
  $('site').textContent = host || 'this site';
  $('alwaysSite').checked = settings.alwaysSites.includes(host);
  $('neverSite').checked = settings.neverSites.includes(host);
  const known = lang && lang !== settings.targetLang;
  $('alwaysLang').closest('label').hidden = !known;
  $('lang').textContent = PT.langName(lang);
  $('alwaysLang').checked = settings.alwaysLangs.includes(lang);
}
async function start() {
  const r = await send({ type: 'start', tabId, tl: $('to').value, sl: $('from').value });
  if (r && !r.ok) { $('status').className = 'small bad'; $('status').textContent = r.error; return; }
  refresh();
}

(async () => {
  settings = await PT.getSettings();
  fill($('from'), 'Detect language'); fill($('to'));
  $('to').value = settings.targetLang;
  tabId = +new URLSearchParams(location.search).get('tab') || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (!await refresh()) return;
  if (info.status.active) { $('to').value = info.status.tl || settings.targetLang; $('from').value = info.status.sl || ''; }
  await drawRules();
  timer = setInterval(refresh, 500);

  $('go').onclick = async () => {
    if (info.status.active) { await send({ type: 'stop', tabId }); refresh(); } else start();
  };
  $('to').onchange = async () => {
    await chrome.storage.local.set({ target: $('to').value });
    await drawRules();
    if (info.status.active) start();
  };
  $('from').onchange = () => { if (info.status.active) start(); };
  $('retry').onclick = () => send({ type: 'retry', tabId });
  $('alwaysSite').onchange = async e => {
    await PT.setInList('alwaysSites', info.page.host, e.target.checked);
    if (e.target.checked) { await PT.setInList('neverSites', info.page.host, false); if (!info.status.active) start(); }
    drawRules();
  };
  $('neverSite').onchange = async e => {
    await PT.setInList('neverSites', info.page.host, e.target.checked);
    if (e.target.checked) await PT.setInList('alwaysSites', info.page.host, false);
    drawRules();
  };
  $('alwaysLang').onchange = async e => {
    await PT.setInList('alwaysLangs', info.page.lang, e.target.checked);
    if (e.target.checked && !info.status.active) start();
  };
  $('sel').onclick = async () => {
    await send({ type: 'selection', tabId }); // the page shows the result, or a hint if nothing is selected
    window.close();
  };
})();
$('opts').onclick = () => chrome.runtime.openOptionsPage();
