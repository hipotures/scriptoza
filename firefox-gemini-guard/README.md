> **IMPORTANT:** In normal Firefox Release, Mozilla signing may take up to 24 hours. Only the signed `.xpi` can be installed permanently.

# Gemini Model Guard

Firefox extension for `https://gemini.google.com/*` that monitors the selected model and thinking level, automatically switches them back if Gemini changes them, and reports drift, blocked/rate-limited options, or locks.

## How It Works

- Watches Gemini's model picker button (`button[data-test-id="bard-mode-menu-button"]`) and its adjacent live status text (`span[role="status"]`, e.g. `Neon High selected`) without opening menus unnecessarily.
- When a target mismatch is detected (or when you click **Check now**), opens `gem-menu[data-test-id="gem-mode-menu"]`, reads the checked model and `Thinking level` submenu (`gem-menu-item[value="thinking_level"]`), restores the configured target when enabled, and verifies the selection changed.
- Detects unavailable targets without click loops:
  - upsell/locked items (`data-mode-id^="upsell_"` or lock icon),
  - disabled items (`disabled` / `aria-disabled="true"`),
  - rate-limit sublabels (e.g. `Limit resets ...`).
- Reports events through:
  - an in-page Shadow DOM toast,
  - the toolbar icon and badge counter,
  - optional desktop notifications (`browser.notifications`),
  - a persistent event log in the popup (up to 100 entries, with JSON copy).
- Learns aliases between button labels (e.g. `Neon`, `Helium`, `Carbon`) and menu labels (e.g. `Deeper analysis`, `Everyday help`, `Code and complex work`).

## Temporary Test Installation

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `firefox-gemini-guard/extension/manifest.json`.
4. Open or reload `https://gemini.google.com/`.
5. Click the toolbar icon, run **Check now** or **Use current**, adjust targets if needed, and click **Save**.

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
- **Menu re-check interval (sec)**: periodic check while the tab is visible and idle; set to `0` to rely only on DOM mutations, SPA route changes, message submits, and manual checks.
- **Auto-revert when changed**: uncheck for report-only mode.
- **DOM** button in the popup copies selector and menu metadata (no conversation text) to the clipboard for troubleshooting if Gemini changes its markup.

## Checks

```bash
node --check extension/background.js
node --check extension/content.js
node --check extension/popup.js
bash -n package.sh
```
