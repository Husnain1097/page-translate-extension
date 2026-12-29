// Shared by the service worker, content script, popup and options page.
(() => {
  if (globalThis.PT) return;

  const CODES = ('af sq am ar hy as ay az bm eu be bn bho bs bg ca ceb ny zh-CN zh-TW co hr cs da dv doi nl en eo et ee tl fi fr fy gl ka ' +
    'de el gn gu ht ha haw iw hi hmn hu is ig ilo id ga it ja jw kn kk km rw gom ko kri ku ckb ky lo la lv ln lt lg lb mk mai mg ms ml mt mi mr ' +
    'mni-Mtei lus mn my ne no or om ps fa pl pt pt-PT pa qu ro ru sm sa gd nso sr st sn sd si sk sl so es su sw sv tg ta tt te th ti ts tr tk ak ' +
    'uk ur ug uz vi cy xh yi yo zu').split(' ');
  const RTL = new Set(['ar', 'iw', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb']);
  const ALIAS = { he: 'iw', jv: 'jw', nb: 'no', nn: 'no', fil: 'tl', mo: 'ro', in: 'id', zh: 'zh-CN' };
  const byLower = new Map(CODES.map(c => [c.toLowerCase(), c]));

  // Turn any language tag (he, pt-BR, zh-Hant-HK, en_US) into the code Google uses, or '' if unknown.
  function norm(tag) {
    if (!tag || typeof tag !== 'string') return '';
    const t = tag.trim().replace(/_/g, '-').toLowerCase();
    if (!t || t === 'und' || t === 'auto') return '';
    if (/^zh\b/.test(t)) return /hant|tw|hk|mo\b/.test(t) ? 'zh-TW' : 'zh-CN';
    if (byLower.has(t)) return byLower.get(t);
    const base = t.split('-')[0];
    return ALIAS[base] || byLower.get(base) || '';
  }

  let names;
  function langName(code) {
    if (!code) return 'unknown language';
    const special = { 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)', iw: 'Hebrew', jw: 'Javanese', tl: 'Filipino', no: 'Norwegian', 'pt-PT': 'Portuguese (Portugal)', pt: 'Portuguese', 'mni-Mtei': 'Meiteilon (Manipuri)', ckb: 'Kurdish (Sorani)', ku: 'Kurdish (Kurmanji)', gom: 'Konkani' };
    if (special[code]) return special[code];
    try {
      names ||= new Intl.DisplayNames(['en'], { type: 'language' });
      return names.of(code) || code;
    } catch { return code; }
  }

  const DEFAULTS = {
    target: '',            // '' = follow the browser's language
    alwaysSites: [], neverSites: [], alwaysLangs: [],
    offer: true,           // show "Translate this page?" on foreign pages
    respectInner: false,   // honour translate="no" on small parts of a page
    apiKey: ''
  };
  async function getSettings() {
    const s = await chrome.storage.local.get(DEFAULTS);
    s.targetLang = norm(s.target) || norm(chrome.i18n.getUILanguage()) || 'en';
    return s;
  }
  const hostOf = url => { try { const u = new URL(url); return u.host || (u.protocol === 'file:' ? 'local files' : ''); } catch { return ''; } };

  // Add or remove one value in one of the stored lists.
  async function setInList(list, value, on) {
    if (!value) return;
    const cur = (await chrome.storage.local.get({ [list]: [] }))[list].filter(v => v !== value);
    if (on) cur.push(value);
    await chrome.storage.local.set({ [list]: cur.sort() });
  }

  globalThis.PT = { CODES, RTL, DEFAULTS, norm, langName, getSettings, hostOf, setInList };
})();
