const $ = id => document.getElementById(id);
const say = (t, cls = 'dim') => { $('keyMsg').textContent = t; $('keyMsg').className = 'small ' + cls; };

async function drawRules() {
  const s = await PT.getSettings();
  const box = $('rules');
  box.replaceChildren();
  for (const [list, title, name] of [
    ['alwaysSites', 'Always translate these sites', v => v],
    ['alwaysLangs', 'Always translate these languages', PT.langName],
    ['neverSites', 'Never translate these sites automatically', v => v]
  ]) {
    if (!s[list].length) continue;
    const h = document.createElement('h3'); h.textContent = title;
    const ul = document.createElement('ul'); ul.className = 'list';
    for (const v of s[list]) {
      const li = document.createElement('li'), t = document.createElement('span'), b = document.createElement('button');
      t.textContent = name(v); b.textContent = 'Remove'; b.setAttribute('aria-label', `Remove ${name(v)}`);
      b.onclick = () => PT.setInList(list, v, false);
      li.append(t, b); ul.append(li);
    }
    box.append(h, ul);
  }
  if (!box.children.length) { box.className = 'dim'; box.textContent = 'None yet. Add them from the toolbar button while on a site.'; } else box.className = '';
}
async function drawKey() {
  const { apiKey } = await chrome.storage.local.get({ apiKey: '' });
  $('key').placeholder = apiKey ? 'A key is saved' : 'No key: using the free service';
  $('dropKey').hidden = !apiKey;
}

(async () => {
  const s = await PT.getSettings();
  const auto = PT.norm(chrome.i18n.getUILanguage()) || 'en';
  $('target').append(new Option(`Same as Chrome (${PT.langName(auto)})`, ''),
    ...PT.CODES.map(c => [c, PT.langName(c)]).sort((a, b) => a[1].localeCompare(b[1])).map(([v, t]) => new Option(t, v)));
  $('target').value = s.target;
  $('target').onchange = e => chrome.storage.local.set({ target: e.target.value });
  for (const id of ['offer', 'respectInner']) {
    $(id).checked = s[id];
    $(id).onchange = e => chrome.storage.local.set({ [id]: e.target.checked });
  }
  drawRules(); drawKey();
  chrome.storage.onChanged.addListener(() => { drawRules(); drawKey(); });

  for (const c of await chrome.commands.getAll()) {
    if (c.name === '_execute_action') continue;
    const p = document.createElement('p'), k = document.createElement('kbd');
    k.textContent = c.shortcut || 'not set';
    p.append(k, ' ', c.description); $('keys').append(p);
  }
})();
$('shortcuts').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
$('saveKey').onclick = async () => {
  const k = $('key').value.trim();
  if (!k) return say('Paste a key first.', 'bad');
  await chrome.storage.local.set({ apiKey: k });
  $('key').value = '';
  say('Saved. Translations now use your key.', 'good');
};
$('dropKey').onclick = async () => { await chrome.storage.local.remove('apiKey'); say('Removed. Using the free service.'); };
$('testKey').onclick = async () => {
  const key = $('key').value.trim() || (await chrome.storage.local.get({ apiKey: '' })).apiKey;
  if (!key) return say('Paste a key first.', 'bad');
  say('Testing…');
  const r = await chrome.runtime.sendMessage({ type: 'testKey', key });
  r?.ok ? say(`The key works: "Hallo Welt" became "${r.text}".`, 'good') : say(r?.error || 'No answer.', 'bad');
};
