# Page Translate Everywhere: Chrome extension to translate any web page

**Chrome translate not working on a site?** This free, open source Chrome extension translates whole web pages in place with Google Translate, including pages where the built-in "Translate this page" fails or never appears.

![A German web page before and after translation to English](docs/img/before-after.png)

[Website](https://husnain1097.github.io/page-translate-extension/) · [Download](https://github.com/Husnain1097/page-translate-extension/releases/latest) · [Privacy](PRIVACY.md) · [Report a problem](https://github.com/Husnain1097/page-translate-extension/issues)

## What it does

- Translates the page in place, with links and buttons still working. **Show original** puts everything back.
- Works on single-page apps, infinite scroll, iframes, shadow DOM, sites with a strict Content Security Policy, and pages marked `notranslate`.
- Translates what is on screen first, then the rest.
- Translates selected text in a small popup.
- Remembers "always translate this site", "always translate this language" and "never translate this site".
- Covers placeholders, button labels, tooltips, image descriptions and the page title.
- Over 100 languages, including right-to-left ones. Light and dark mode.
- No account, no tracking, no build step. Plain JavaScript, Manifest V3.

## Install

It is not in the Chrome Web Store yet, so load it by hand:

1. Download the zip from the [latest release](https://github.com/Husnain1097/page-translate-extension/releases/latest) and unzip it. Keep the folder: Chrome runs the extension from it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped `page-translate-extension` folder.
4. Click the puzzle icon in the toolbar and pin **Page Translate Everywhere**.

If you cloned this repository instead, choose its `extension` folder.

## Use

| Action | How |
|---|---|
| Translate the page or show the original | Toolbar button, right-click menu or **Alt+Shift+L** |
| Translate selected text | Right-click the selection or **Alt+Shift+Y** |
| Change language, rules or key | Toolbar button, then **Options** |

## How it reaches Google Translate

- **Without a key (default):** free and works straight away. It uses a Google web address that is not an official service, so Google can slow it down, block it for a while or change it.
- **With your own Cloud Translation key (optional):** the official service. It needs a Google Cloud project with billing.

## Questions

**Why does Chrome not offer to translate some pages?**
Some sites switch it off with `notranslate`, some load their text later, and sometimes Chrome gets the language wrong.

**Where can this extension not work?**
On `chrome://` pages, in the Chrome Web Store and in Chrome's PDF viewer, where Chrome blocks extensions. It also cannot translate text inside images, videos or canvas drawings such as Google Docs.

**Is my data safe?**
Text on pages you translate is sent to Google. Passwords and what you type into forms are not. See [PRIVACY.md](PRIVACY.md).

## Development

```
cd tests
npm install
node t-static.js
node t-dynamic.js
node t-rules.js
```

The tests use a temporary headless Chrome profile and expect Chrome in its default Windows location (see `tests/lib.js`). Bug reports with a link to the page that fails are the most useful contribution.

## License

[MIT](LICENSE). This project is not affiliated with or endorsed by Google. Google Translate and Chrome are trademarks of Google LLC.
