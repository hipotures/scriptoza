> **IMPORTANT:** In normal Firefox Release, Mozilla signing may take up to 24 hours. Only the signed `.xpi` can be installed permanently.

# Gemini Model Guard

Firefox extension for `https://gemini.google.com/*` that passively monitors Gemini's model and thinking level **without opening menus in the background or stealing focus**, alerts immediately on drift, and provides one-click restore (**Check & Fix** / **Fix now**).

## How It Works

- **Passive DOM monitoring** (never opens menus, clicks, or touches focus):
  - reads `button[data-test-id="bard-mode-menu-button"]` (`aria-label` + visible text),
  - reads `span[role="status"]` (when present/updated),
  - reads `aria-checked="true"` inside `gem-menu[data-test-id="gem-mode-menu"]` and its `Thinking level` submenu whenever **you** open the menu.
- **Passive outgoing request inspection** (`webRequest.onBeforeRequest`, read-only):
  - checks POST requests to `StreamGenerate` / `batchexecute` on `https://gemini.google.com/*` for known 16-hex `data-mode-id` values (e.g. `8c46e95b1a07cecc` = Auto, `56fdd199312815e2` = Everyday help, `e6fa609c3fa255c0` = Deeper analysis) without storing prompt text,
  - parses `L5adhe` RPCs with field mask `[265]` to detect `thinking_level` (`1` = `Low`, `4` = `Medium`, `2` = `High`) instantly when it changes, with zero UI clicks.
- **One-click restore** (**Check & Fix** in the popup or **Fix now** in the on-page drift toast):
  - opens `gem-mode-menu`, verifies checked items in both the main menu and `Thinking level` submenu, restores targets when enabled, and detects rate-limited/locked/upsell options without click loops.
- **Reporting**:
  - on-page Shadow DOM toast (with **Fix now** button on drift),
  - toolbar icon and badge counter,
  - optional desktop notifications (`browser.notifications`),
  - persistent event log in the popup (up to 100 entries, live-updating, with JSON copy).

## Temporary Test Installation

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `firefox-gemini-guard/extension/manifest.json`.
4. Open or reload `https://gemini.google.com/`.
5. Click the toolbar icon, run **Check & Fix** or **Use current**, adjust targets if needed, and click **Save**.

## Create an XPI Package

```bash
cd firefox-gemini-guard
chmod +x package.sh
./package.sh /tmp/firefox-gemini-guard.xpi
```

To install permanently in standard Firefox Release, upload `/tmp/firefox-gemini-guard.xpi` to <https://addons.mozilla.org/developers/> as an **Unlisted** add-on (select **No** for source code upload, since this extension uses plain JavaScript with no build step), download the signed `.xpi`, and install it from `about:addons`.

## Settings

- **Target model**: matches menu label (e.g. `Deeper analysis`), sublabel/button label (e.g. `Neon`), or `data-mode-id`.
- **Target thinking level**: matches submenu label (e.g. `Low`, `Medium`, `High`).
- Checkboxes (**Guard model**, **Guard thinking level**, **Show on-page toast**, **Desktop notifications**) save immediately when toggled.
- **DOM** button in the popup copies selector and menu metadata (no conversation text) to the clipboard for troubleshooting if Gemini changes its markup.

## Checks

```bash
node --check extension/background.js
node --check extension/content.js
node --check extension/popup.js
bash -n package.sh
```
