"use strict";

const PICKER_BUTTON_SELECTOR = 'button[data-test-id="bard-mode-menu-button"]';
const MODE_MENU_SELECTOR = 'gem-menu[data-test-id="gem-mode-menu"], [data-test-id="gem-mode-menu"]';
const THINKING_ITEM_SELECTOR = 'gem-menu-item[value="thinking_level"]';
const MENU_ITEM_SELECTOR = 'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]';
const UNAVAILABLE_RE = /\b(limit resets?|limit reached|quota|unavailable|locked|upgrade|try again later)\b/i;

const CHECK_DEBOUNCE_MS = 250;
const MENU_WAIT_TIMEOUT_MS = 1200;
const MENU_POLL_MS = 30;

let settings = {
  enabled: true,
  guardModel: true,
  guardThinkingLevel: true,
  autoRevert: false,
  targetModel: "",
  targetThinkingLevel: "",
  showToast: false,
  showNotifications: false,
  modelAliases: {},
  modeIdMap: {
    "8c46e95b1a07cecc": "Auto",
    "56fdd199312815e2": "Everyday help",
    "e6fa609c3fa255c0": "Deeper analysis"
  },
  discoveredModels: [],
  discoveredThinkingLevels: []
};

let statusState = {
  pickerFound: false,
  buttonModel: "",
  menuModel: "",
  thinkingLevel: "",
  thinkingSource: "",
  lastCheckAt: null,
  lastOutcome: "idle"
};

let observer = null;
let debounceTimer = null;
let isBusy = false;
let toastTimer = null;
let toastHost = null;
let lastObservedSignature = "";

function normalize(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = MENU_WAIT_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result) {
      return result;
    }
    await sleep(MENU_POLL_MS);
  }
  return null;
}

function getPickerButton() {
  return (
    document.querySelector(PICKER_BUTTON_SELECTOR) ||
    document.querySelector('button[aria-haspopup="menu"][aria-label^="Selected model:"]')
  );
}

function getModeMenu() {
  const menu = document.querySelector(MODE_MENU_SELECTOR);
  if (!menu || menu.getAttribute("data-visible") === "false") {
    return null;
  }
  return menu;
}

function getThinkingTrigger(menu) {
  if (!menu) {
    return null;
  }
  const direct = menu.querySelector(THINKING_ITEM_SELECTOR);
  if (direct) {
    return direct;
  }
  const items = Array.from(menu.querySelectorAll('gem-menu-item, [role="menuitem"]'));
  return items.find((item) => normalize(getItemLabel(item)) === "thinking level") || null;
}

function getThinkingSubmenu(menu) {
  const trigger = getThinkingTrigger(menu);
  if (!trigger) {
    return null;
  }
  const controlsId = trigger.getAttribute("aria-controls");
  if (controlsId) {
    const controlled = document.getElementById(controlsId);
    if (controlled && controlled.getAttribute("data-visible") !== "false") {
      return controlled;
    }
  }
  const nested = menu.querySelector(".submenu-container gem-menu[role='menu']");
  if (nested && nested.getAttribute("data-visible") !== "false") {
    return nested;
  }
  return null;
}

function getItemLabel(item) {
  const labelEl = item.querySelector(".label");
  return cleanText(labelEl ? labelEl.textContent : item.textContent);
}

function getItemSublabel(item) {
  const sublabelEl = item.querySelector(".sublabel");
  return sublabelEl ? cleanText(sublabelEl.textContent) : "";
}

function isItemSelected(item) {
  if (item.getAttribute("aria-checked") === "true") {
    return true;
  }
  if (item.classList.contains("selected")) {
    return true;
  }
  return Boolean(item.querySelector('gem-icon[aria-label="Selected"]'));
}

function getItemUnavailableReason(item) {
  const modeId = item.getAttribute("data-mode-id") || "";
  const sublabel = getItemSublabel(item);

  if (modeId.startsWith("upsell_")) {
    return sublabel ? `Locked (${sublabel})` : "Locked (upgrade required)";
  }
  if (item.hasAttribute("disabled") || item.getAttribute("aria-disabled") === "true") {
    return sublabel || "Disabled";
  }
  if (item.querySelector('mat-icon[fonticon="lock"], mat-icon[data-mat-icon-name="lock"]')) {
    return sublabel ? `Locked (${sublabel})` : "Locked";
  }
  if (sublabel && UNAVAILABLE_RE.test(sublabel)) {
    return sublabel;
  }
  return "";
}

function getKnownThinkingLevels() {
  const levels = ["minimal", "low", "medium", "high", "xhigh", "max"];
  for (const raw of (settings.discoveredThinkingLevels || []).concat(settings.targetThinkingLevel || "")) {
    const norm = normalize(raw);
    if (norm && !levels.includes(norm)) {
      levels.push(norm);
    }
  }
  return levels.sort((a, b) => b.length - a.length);
}

function splitModelAndThinking(rawText) {
  const cleaned = cleanText(rawText)
    .replace(/^selected model:\s*/i, "")
    .replace(/\s+selected$/i, "")
    .replace(/\s*keyboard_arrow_down\s*/gi, " ")
    .trim();
  if (!cleaned) {
    return { model: "", thinkingLevel: "" };
  }
  const lower = cleaned.toLowerCase();
  for (const level of getKnownThinkingLevels()) {
    const suffix = ` ${level}`;
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return {
        model: cleanText(cleaned.slice(0, cleaned.length - suffix.length)),
        thinkingLevel: cleanText(cleaned.slice(cleaned.length - level.length))
      };
    }
  }
  return { model: cleaned, thinkingLevel: "" };
}

function readButtonText(button) {
  const spans = Array.from(button.querySelectorAll("span"));
  const parts = [];
  for (const span of spans) {
    if (span.getAttribute("aria-hidden") === "true" || span.children.length > 0) {
      continue;
    }
    const text = cleanText(span.textContent);
    if (text && text !== "keyboard_arrow_down") {
      parts.push(text);
    }
  }
  return parts.join(" ").trim() || cleanText(button.textContent).replace(/keyboard_arrow_down/gi, "").trim();
}

function readButtonState(button) {
  if (!button) {
    return { raw: "", model: "", thinkingLevel: "" };
  }
  const ariaLabel = button.getAttribute("aria-label") || "";
  const match = ariaLabel.match(/^selected model:\s*(.+)$/i);
  const ariaParsed = splitModelAndThinking(match ? match[1] : "");
  const textRaw = readButtonText(button);
  const textParsed = splitModelAndThinking(textRaw);

  return {
    raw: textRaw || (match ? cleanText(match[1]) : ""),
    model: textParsed.model || ariaParsed.model,
    thinkingLevel: textParsed.thinkingLevel || ariaParsed.thinkingLevel
  };
}

function getStatusElement(button) {
  if (!button) {
    return null;
  }
  const container = button.parentElement && button.parentElement.parentElement;
  if (container) {
    const local = container.querySelector('span[role="status"]');
    if (local) {
      return local;
    }
  }
  const candidates = Array.from(document.querySelectorAll('span[role="status"]'));
  return candidates.find((el) => /\bselected\b/i.test(cleanText(el.textContent))) || null;
}

function parseStatusText(statusText, buttonModel) {
  const split = splitModelAndThinking(statusText);
  if (split.thinkingLevel) {
    return split;
  }
  const cleaned = cleanText(statusText).replace(/\s+selected$/i, "").trim();
  if (!cleaned) {
    return { model: "", thinkingLevel: "" };
  }
  if (buttonModel) {
    const normalizedFull = normalize(cleaned);
    const normalizedBtn = normalize(buttonModel);
    if (normalizedFull === normalizedBtn) {
      return { model: buttonModel, thinkingLevel: "" };
    }
    if (normalizedFull.startsWith(`${normalizedBtn} `)) {
      return {
        model: buttonModel,
        thinkingLevel: cleanText(cleaned.slice(buttonModel.length))
      };
    }
  }
  return { model: cleaned, thinkingLevel: "" };
}

function modelMatches(target, candidateModel, buttonModel) {
  const normTarget = normalize(target);
  if (!normTarget) {
    return true;
  }
  const aliases = settings.modelAliases || {};
  const candidates = new Set();
  for (const raw of [candidateModel, buttonModel]) {
    const norm = normalize(raw);
    if (!norm) {
      continue;
    }
    candidates.add(norm);
    if (aliases[norm]) {
      candidates.add(normalize(aliases[norm]));
    }
  }
  if (candidates.has(normTarget)) {
    return true;
  }
  for (const [aliasKey, mappedValue] of Object.entries(aliases)) {
    const normAlias = normalize(aliasKey);
    const normMapped = normalize(mappedValue);
    if (normTarget === normAlias && candidates.has(normMapped)) {
      return true;
    }
    if (normTarget === normMapped && candidates.has(normAlias)) {
      return true;
    }
  }
  return false;
}

function itemMatchesTarget(item, target) {
  const normTarget = normalize(target);
  if (!normTarget) {
    return false;
  }
  const label = normalize(getItemLabel(item));
  const sublabel = normalize(getItemSublabel(item));
  const modeId = normalize(item.getAttribute("data-mode-id"));
  return label === normTarget || sublabel === normTarget || (modeId && modeId === normTarget);
}

function thinkingMatches(target, actual) {
  const normTarget = normalize(target);
  if (!normTarget) {
    return true;
  }
  return normalize(actual) === normTarget;
}

function getMainModelItems(menu) {
  return Array.from(menu.querySelectorAll(":scope > gem-menu-item[role='menuitemradio']"));
}

function collectMetaFromMenu(menu, buttonModel) {
  const modelItems = getMainModelItems(menu);
  const discoveredModels = [];
  const modelAliases = {};
  const modeIdMap = {};
  let selectedItem = null;

  for (const item of modelItems) {
    const label = getItemLabel(item);
    const sublabel = getItemSublabel(item);
    const modeId = (item.getAttribute("data-mode-id") || "").trim().toLowerCase();
    if (label) {
      discoveredModels.push(label);
    }
    if (modeId && !modeId.startsWith("upsell_") && label) {
      modeIdMap[modeId] = label;
    }
    if (sublabel && !UNAVAILABLE_RE.test(sublabel) && label.toLowerCase() !== "auto") {
      discoveredModels.push(sublabel);
      modelAliases[normalize(sublabel)] = label;
    }
    if (isItemSelected(item)) {
      selectedItem = item;
      if (buttonModel && label) {
        modelAliases[normalize(buttonModel)] = label;
      }
    }
  }

  return { modelItems, selectedItem, discoveredModels, modelAliases, modeIdMap };
}

function collectLevelsFromSubmenu(submenu) {
  const items = Array.from(submenu.querySelectorAll(MENU_ITEM_SELECTOR));
  const discoveredThinkingLevels = [];
  let selectedItem = null;
  for (const item of items) {
    const label = getItemLabel(item);
    if (label) {
      discoveredThinkingLevels.push(label);
    }
    if (isItemSelected(item)) {
      selectedItem = item;
    }
  }
  return { items, selectedItem, discoveredThinkingLevels };
}

function ensureToastRoot() {
  if (toastHost && document.documentElement.contains(toastHost)) {
    return toastHost.shadowRoot.getElementById("toast");
  }
  toastHost = document.createElement("div");
  toastHost.id = "gemini-model-guard-toast-host";
  toastHost.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;";
  const shadow = toastHost.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    #toast {
      max-width: 360px;
      padding: 10px 12px;
      border-radius: 8px;
      font: 12.5px/1.4 system-ui, -apple-system, sans-serif;
      color: #fff;
      background: #1f2228;
      border: 1px solid #3c4043;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
      pointer-events: auto;
      display: none;
    }
    #toast.show { display: block; }
    #toast.warn { border-left: 4px solid #f9ab00; }
    #toast.alert { border-left: 4px solid #ea4335; }
    #toast.info { border-left: 4px solid #34a853; }
    .head { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-weight: 600; margin-bottom: 2px; }
    .close { background: none; border: 0; color: inherit; cursor: pointer; font-size: 14px; padding: 0; line-height: 1; opacity: 0.75; }
    .close:hover { opacity: 1; }
    .body { opacity: 0.92; word-break: break-word; }
    .actions { margin-top: 8px; display: none; gap: 6px; }
    .actions.show { display: flex; }
    .fix-btn {
      background: #1a73e8;
      color: #fff;
      border: 0;
      border-radius: 5px;
      padding: 4px 10px;
      font: 12px/1.2 system-ui, -apple-system, sans-serif;
      font-weight: 600;
      cursor: pointer;
    }
    .fix-btn:hover { background: #1765cc; }
  `;

  const box = document.createElement("div");
  box.id = "toast";

  const head = document.createElement("div");
  head.className = "head";
  const title = document.createElement("span");
  title.id = "toast-title";
  const close = document.createElement("button");
  close.className = "close";
  close.type = "button";
  close.textContent = "×";
  close.addEventListener("click", () => {
    box.className = "";
  });
  head.appendChild(title);
  head.appendChild(close);

  const body = document.createElement("div");
  body.id = "toast-body";
  body.className = "body";

  const actions = document.createElement("div");
  actions.id = "toast-actions";
  actions.className = "actions";
  const fixBtn = document.createElement("button");
  fixBtn.type = "button";
  fixBtn.className = "fix-btn";
  fixBtn.textContent = "Fix now";
  fixBtn.addEventListener("click", () => {
    box.className = "";
    runManualFix().catch(() => {});
  });
  actions.appendChild(fixBtn);

  box.appendChild(head);
  box.appendChild(body);
  box.appendChild(actions);
  shadow.appendChild(style);
  shadow.appendChild(box);
  document.documentElement.appendChild(toastHost);
  return box;
}

function showToast(type, title, body, showFixButton = false) {
  if (!settings.showToast) {
    return;
  }
  const box = ensureToastRoot();
  const shadow = toastHost.shadowRoot;
  shadow.getElementById("toast-title").textContent = title;
  shadow.getElementById("toast-body").textContent = body;
  shadow.getElementById("toast-actions").className = showFixButton ? "actions show" : "actions";
  const kind = type === "reverted" ? "warn" : type === "info" ? "info" : "alert";
  box.className = `show ${kind}`;

  if (toastTimer) {
    window.clearTimeout(toastTimer);
  }
  const duration = type === "reverted" || type === "info" ? 2500 : type === "drift" ? 4000 : 6000;
  toastTimer = window.setTimeout(() => {
    box.className = "";
  }, duration);
}

async function emitEvent(type, field, expected, actual, detail) {
  const event = {
    type,
    field,
    expected: cleanText(expected),
    actual: cleanText(actual),
    detail: cleanText(detail),
    urlPath: location.pathname
  };
  const label = field === "thinkingLevel" ? "Thinking level" : field === "picker" ? "Picker" : "Model";
  let title = "Gemini Guard";
  if (type === "reverted") {
    title = `Reverted ${label}`;
  } else if (type === "drift") {
    title = `${label} changed`;
  } else if (type === "blocked") {
    title = `${label} unavailable`;
  } else if (type === "error") {
    title = "Guard error";
  }
  const body = [actual && expected ? `${actual} -> ${expected}` : actual || expected, detail]
    .filter(Boolean)
    .join(" — ");
  const suppressAutoToast = settings.autoRevert && (type === "reverted" || type === "drift");
  if (!suppressAutoToast) {
    showToast(type, title, body, type === "drift");
  }

  try {
    await browser.runtime.sendMessage({ type: "reportEvent", event });
  } catch (_error) {
    // Ignore transient disconnects when the extension reloads.
  }
}

async function sendMeta(meta) {
  try {
    const response = await browser.runtime.sendMessage({
      type: "updateMeta",
      modelAliases: meta.modelAliases || {},
      modeIdMap: meta.modeIdMap || {},
      discoveredModels: meta.discoveredModels || [],
      discoveredThinkingLevels: meta.discoveredThinkingLevels || []
    });
    if (response && response.changed && response.settings) {
      settings = response.settings;
    }
  } catch (_error) {
    // Ignore transient disconnects.
  }
}

// Strictly passive: never opens menus, clicks elements, or touches focus.
async function runPassiveCheck() {
  if (isBusy) {
    return;
  }

  const button = getPickerButton();
  if (!button) {
    statusState.pickerFound = false;
    statusState.lastOutcome = "missing";
    return;
  }

  const btnState = readButtonState(button);
  const statusEl = getStatusElement(button);
  const parsedStatus = parseStatusText(statusEl ? statusEl.textContent : "", btnState.model);

  let observedMenuModel = "";
  let observedThinking = "";
  let thinkingSource = "";
  let discoveredModels = [];
  let discoveredThinkingLevels = [];
  let modelAliases = {};
  let modeIdMap = {};
  let selectedModelItem = null;
  let selectedThinkingItem = null;

  const openMenu = getModeMenu();
  if (openMenu) {
    const meta = collectMetaFromMenu(openMenu, btnState.model);
    discoveredModels = meta.discoveredModels;
    modelAliases = meta.modelAliases;
    modeIdMap = meta.modeIdMap;
    selectedModelItem = meta.selectedItem;
    if (selectedModelItem) {
      observedMenuModel = getItemLabel(selectedModelItem);
    }

    const submenu = getThinkingSubmenu(openMenu);
    if (submenu) {
      const subMeta = collectLevelsFromSubmenu(submenu);
      discoveredThinkingLevels = subMeta.discoveredThinkingLevels;
      selectedThinkingItem = subMeta.selectedItem;
      if (selectedThinkingItem) {
        observedThinking = getItemLabel(selectedThinkingItem);
        thinkingSource = "submenu";
      }
    }
  }

  if (!observedThinking) {
    if (btnState.thinkingLevel) {
      observedThinking = btnState.thinkingLevel;
      thinkingSource = "button";
    } else if (parsedStatus.thinkingLevel) {
      observedThinking = parsedStatus.thinkingLevel;
      thinkingSource = "status";
    }
  }

  statusState.pickerFound = true;
  statusState.buttonModel = btnState.model;
  if (observedMenuModel) {
    statusState.menuModel = observedMenuModel;
  }
  if (observedThinking) {
    statusState.thinkingLevel = observedThinking;
    statusState.thinkingSource = thinkingSource;
  }
  statusState.lastCheckAt = new Date().toISOString();

  if (discoveredModels.length > 0 || discoveredThinkingLevels.length > 0) {
    sendMeta({ modelAliases, modeIdMap, discoveredModels, discoveredThinkingLevels }).catch(() => {});
  }

  if (!settings.enabled) {
    statusState.lastOutcome = "paused";
    return;
  }

  const checkModel = settings.guardModel && Boolean(cleanText(settings.targetModel));
  const checkThinking = settings.guardThinkingLevel && Boolean(cleanText(settings.targetThinkingLevel));

  const modelMismatch =
    checkModel &&
    !(
      (selectedModelItem && itemMatchesTarget(selectedModelItem, settings.targetModel)) ||
      modelMatches(settings.targetModel, observedMenuModel, btnState.model)
    );
  const thinkingMismatch =
    checkThinking &&
    Boolean(observedThinking) &&
    !thinkingMatches(settings.targetThinkingLevel, observedThinking);

  const signature = [
    observedMenuModel || btnState.model,
    observedThinking,
    modelMismatch ? "M" : "",
    thinkingMismatch ? "T" : ""
  ].join("|");

  if (!modelMismatch && !thinkingMismatch) {
    if (statusState.lastOutcome === "drift") {
      browser.runtime.sendMessage({ type: "clearUnread" }).catch(() => {});
    }
    statusState.lastOutcome = "ok";
    lastObservedSignature = signature;
    return;
  }

  statusState.lastOutcome = "drift";
  if (signature === lastObservedSignature) {
    return;
  }
  lastObservedSignature = signature;

  if (modelMismatch) {
    const observed = observedMenuModel || btnState.model || "unknown";
    if (settings.autoRevert) {
      window.setTimeout(() => {
        runManualFix({ source: "auto" }).catch(() => {});
      }, 150);
      return;
    }
    await emitEvent(
      "drift",
      "model",
      settings.targetModel,
      observed,
      "Detected passively. Click Fix now to restore."
    );
  }
  if (thinkingMismatch) {
    if (settings.autoRevert) {
      window.setTimeout(() => {
        runManualFix({ source: "auto" }).catch(() => {});
      }, 150);
      return;
    }
    const sourceNote =
      thinkingSource === "submenu"
        ? "Detected in open Thinking level submenu."
        : `Detected passively from ${thinkingSource}.`;
    await emitEvent(
      "drift",
      "thinkingLevel",
      settings.targetThinkingLevel,
      observedThinking,
      `${sourceNote} Click Fix now to restore.`
    );
  }
}

async function closeModeMenu(button, previousFocus) {
  const openMenu = getModeMenu();
  if (openMenu) {
    openMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const closed = await waitFor(() => !getModeMenu(), 400);
    if (!closed && button && button.getAttribute("aria-expanded") === "true") {
      button.click();
      await waitFor(() => !getModeMenu(), 400);
    }
  }
  if (previousFocus && previousFocus !== document.activeElement && document.contains(previousFocus)) {
    try {
      previousFocus.focus({ preventScroll: true });
    } catch (_error) {
      // Ignore unfocusable elements.
    }
  }
}

async function openThinkingSubmenu(menu) {
  const existing = getThinkingSubmenu(menu);
  if (existing) {
    return existing;
  }
  const trigger = getThinkingTrigger(menu);
  if (!trigger) {
    return null;
  }
  trigger.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
  trigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  let submenu = await waitFor(() => getThinkingSubmenu(menu), 300);
  if (!submenu) {
    trigger.click();
    submenu = await waitFor(() => getThinkingSubmenu(menu), 700);
  }
  return submenu;
}

let lastAutoRevertAt = 0;

// Restores target via menu; invoked manually (popup/toast) or on confirmed drift when autoRevert is enabled.
async function runManualFix({ source = "manual" } = {}) {
  if (isBusy) {
    return { ok: true, summary: "Check already running.", status: statusState };
  }
  if (source === "auto" && Date.now() - lastAutoRevertAt < 5000) {
    return { ok: true, summary: "Auto-revert cooldown active.", status: statusState };
  }
  if (source === "auto") {
    lastAutoRevertAt = Date.now();
  }

  const button = getPickerButton();
  if (!button) {
    statusState.pickerFound = false;
    statusState.lastOutcome = "missing";
    return { ok: false, summary: "Model picker button not found on this page.", status: statusState };
  }

  const checkModel = settings.guardModel && Boolean(cleanText(settings.targetModel));
  const checkThinking = settings.guardThinkingLevel && Boolean(cleanText(settings.targetThinkingLevel));

  isBusy = true;
  const previousFocus = document.activeElement;
  const menuWasOpen = Boolean(getModeMenu());
  const actions = [];
  let hadProblem = false;
  let outcome = "ok";

  try {
    let menu = getModeMenu();
    if (!menu) {
      button.click();
      menu = await waitFor(getModeMenu, MENU_WAIT_TIMEOUT_MS);
    }
    if (!menu) {
      outcome = "error";
      hadProblem = true;
      await emitEvent("error", "picker", "", "", "Failed to open Gemini model menu.");
      return { ok: false, summary: "Failed to open Gemini model menu.", status: statusState };
    }

    const btnState = readButtonState(button);
    const meta = collectMetaFromMenu(menu, btnState.model);
    if (meta.selectedItem) {
      statusState.menuModel = getItemLabel(meta.selectedItem);
    }

    if (checkModel) {
      const selectedMatches =
        (meta.selectedItem && itemMatchesTarget(meta.selectedItem, settings.targetModel)) ||
        modelMatches(settings.targetModel, statusState.menuModel, btnState.model);

      if (!selectedMatches) {
        const observedModel = statusState.menuModel || btnState.model || "unknown";
        const targetItem = meta.modelItems.find((item) => itemMatchesTarget(item, settings.targetModel));

        if (!targetItem) {
          outcome = "blocked";
          hadProblem = true;
          await emitEvent(
            "blocked",
            "model",
            settings.targetModel,
            observedModel,
            "Target model was not found in the menu."
          );
          actions.push(`Model "${settings.targetModel}" not found`);
        } else {
          const reason = getItemUnavailableReason(targetItem);
          if (reason) {
            outcome = "blocked";
            hadProblem = true;
            await emitEvent("blocked", "model", settings.targetModel, observedModel, reason);
            actions.push(`Model "${settings.targetModel}" unavailable (${reason})`);
          } else {
            const targetLabel = getItemLabel(targetItem);
            targetItem.click();
            const confirmed = await waitFor(() => {
              const liveMenu = getModeMenu();
              if (liveMenu) {
                const selected = getMainModelItems(liveMenu).find(isItemSelected);
                if (selected && itemMatchesTarget(selected, targetLabel)) {
                  return true;
                }
              }
              const liveBtn = readButtonState(getPickerButton());
              return modelMatches(targetLabel, liveBtn.model, liveBtn.model);
            }, 1200);

            const afterBtn = readButtonState(getPickerButton());
            statusState.buttonModel = afterBtn.model;
            if (confirmed) {
              statusState.menuModel = targetLabel;
              outcome = "reverted";
              await emitEvent("reverted", "model", targetLabel, observedModel, "Restored via Fix now.");
              actions.push(`Reverted model ${observedModel} -> ${targetLabel}`);
            } else {
              outcome = "error";
              hadProblem = true;
              await emitEvent(
                "error",
                "model",
                targetLabel,
                afterBtn.model || observedModel,
                "Clicked target model, but selection did not change."
              );
              actions.push(`Failed to revert model to "${targetLabel}"`);
            }

            if (!getModeMenu() && checkThinking) {
              const btnAfter = getPickerButton();
              if (btnAfter) {
                btnAfter.click();
                menu = await waitFor(getModeMenu, MENU_WAIT_TIMEOUT_MS);
              }
            } else {
              menu = getModeMenu();
            }
          }
        }
      }
    }

    const discoveredThinkingLevels = [];
    const currentMenu = menu || getModeMenu();
    if (currentMenu) {
      const submenu = await openThinkingSubmenu(currentMenu);
      if (submenu) {
        const subMeta = collectLevelsFromSubmenu(submenu);
        discoveredThinkingLevels.push(...subMeta.discoveredThinkingLevels);
        const currentLevel = subMeta.selectedItem ? getItemLabel(subMeta.selectedItem) : "";
        if (currentLevel) {
          statusState.thinkingLevel = currentLevel;
          statusState.thinkingSource = "submenu";
        }

        if (checkThinking && currentLevel && !thinkingMatches(settings.targetThinkingLevel, currentLevel)) {
          const targetItem = subMeta.items.find(
            (item) => normalize(getItemLabel(item)) === normalize(settings.targetThinkingLevel)
          );
          if (!targetItem) {
            outcome = "blocked";
            hadProblem = true;
            await emitEvent(
              "blocked",
              "thinkingLevel",
              settings.targetThinkingLevel,
              currentLevel,
              "Target thinking level was not found in the submenu."
            );
            actions.push(`Thinking level "${settings.targetThinkingLevel}" not found`);
          } else {
            const reason = getItemUnavailableReason(targetItem);
            if (reason) {
              outcome = "blocked";
              hadProblem = true;
              await emitEvent("blocked", "thinkingLevel", settings.targetThinkingLevel, currentLevel, reason);
              actions.push(`Thinking level "${settings.targetThinkingLevel}" unavailable (${reason})`);
            } else {
              const targetLabel = getItemLabel(targetItem);
              const innerFallback = targetItem.querySelector("gem-menu-item-content, .label");
              targetItem.click();
              const checkThinkingConfirmed = () => {
                const liveMenu = getModeMenu();
                const liveSub = liveMenu ? getThinkingSubmenu(liveMenu) : null;
                if (liveSub) {
                  const selected = Array.from(liveSub.querySelectorAll(MENU_ITEM_SELECTOR)).find(isItemSelected);
                  if (selected && thinkingMatches(targetLabel, getItemLabel(selected))) {
                    return true;
                  }
                }
                const liveBtn = readButtonState(getPickerButton());
                if (liveBtn.thinkingLevel && thinkingMatches(targetLabel, liveBtn.thinkingLevel)) {
                  return true;
                }
                const statusEl = getStatusElement(getPickerButton());
                const parsed = parseStatusText(statusEl ? statusEl.textContent : "", liveBtn.model);
                return Boolean(parsed.thinkingLevel && thinkingMatches(targetLabel, parsed.thinkingLevel));
              };
              let confirmed = await waitFor(checkThinkingConfirmed, 900);
              if (!confirmed && innerFallback && document.contains(innerFallback)) {
                innerFallback.click();
                confirmed = await waitFor(checkThinkingConfirmed, 900);
              }

              if (confirmed) {
                statusState.thinkingLevel = targetLabel;
                statusState.thinkingSource = "submenu";
                outcome = "reverted";
                await emitEvent(
                  "reverted",
                  "thinkingLevel",
                  targetLabel,
                  currentLevel,
                  "Restored via Fix now."
                );
                actions.push(`Reverted thinking ${currentLevel} -> ${targetLabel}`);
              } else {
                outcome = "error";
                hadProblem = true;
                await emitEvent(
                  "error",
                  "thinkingLevel",
                  targetLabel,
                  currentLevel,
                  "Clicked target thinking level, but selection did not change."
                );
                actions.push(`Failed to revert thinking level to "${targetLabel}"`);
              }
            }
          }
        }
      } else if (checkThinking) {
        hadProblem = true;
        actions.push("Thinking level submenu not found");
      }
    }

    await sendMeta({
      modelAliases: meta.modelAliases,
      modeIdMap: meta.modeIdMap,
      discoveredModels: meta.discoveredModels,
      discoveredThinkingLevels
    });

    const postBtn = readButtonState(getPickerButton());
    if (postBtn.model) {
      statusState.buttonModel = postBtn.model;
    }
    statusState.lastCheckAt = new Date().toISOString();
    statusState.lastOutcome = outcome;
    lastObservedSignature = "";
    if (!hadProblem) {
      browser.runtime.sendMessage({ type: "clearUnread" }).catch(() => {});
    }

    const summary =
      actions.length > 0
        ? actions.join("; ")
        : `OK: ${statusState.menuModel || statusState.buttonModel || "unknown"} / ${statusState.thinkingLevel || "unknown"}`;
    return { ok: !hadProblem, summary, status: statusState };
  } finally {
    if (!menuWasOpen) {
      await closeModeMenu(getPickerButton(), previousFocus);
    }
    isBusy = false;
  }
}

function inspectDomSnapshot() {
  const button = getPickerButton();
  const statusEl = getStatusElement(button);
  const menu = getModeMenu();
  const submenu = menu ? getThinkingSubmenu(menu) : null;

  const describeMenuItem = (item) => ({
    tag: item.tagName.toLowerCase(),
    role: item.getAttribute("role"),
    modeId: item.getAttribute("data-mode-id"),
    testId: item.getAttribute("data-test-id"),
    value: item.getAttribute("value"),
    checked: item.getAttribute("aria-checked"),
    disabled: item.getAttribute("aria-disabled"),
    label: getItemLabel(item),
    sublabel: getItemSublabel(item),
    unavailableReason: getItemUnavailableReason(item)
  });

  return {
    urlPath: location.pathname,
    pickerButton: button
      ? {
          tag: button.tagName.toLowerCase(),
          testId: button.getAttribute("data-test-id"),
          ariaLabel: button.getAttribute("aria-label"),
          ariaExpanded: button.getAttribute("aria-expanded"),
          text: cleanText(button.textContent),
          parsedState: readButtonState(button)
        }
      : null,
    statusText: statusEl ? cleanText(statusEl.textContent) : null,
    guardStatus: Object.assign({}, statusState),
    menuOpen: Boolean(menu),
    menuId: menu ? menu.id : null,
    menuItems: menu ? getMainModelItems(menu).map(describeMenuItem) : [],
    thinkingTriggerFound: Boolean(menu && getThinkingTrigger(menu)),
    thinkingSubmenuOpen: Boolean(submenu),
    thinkingItems: submenu
      ? Array.from(submenu.querySelectorAll(MENU_ITEM_SELECTOR)).map(describeMenuItem)
      : []
  };
}

function schedulePassiveCheck(delayMs = CHECK_DEBOUNCE_MS) {
  if (debounceTimer) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    runPassiveCheck().catch(() => {});
  }, delayMs);
}

function startObserver() {
  if (observer) {
    observer.disconnect();
  }
  observer = new MutationObserver(() => {
    if (isBusy) {
      return;
    }
    schedulePassiveCheck(CHECK_DEBOUNCE_MS);
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label", "aria-checked", "data-visible"]
  });
}

browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.settings || !changes.settings.newValue) {
    return;
  }
  settings = Object.assign({}, settings, changes.settings.newValue);
  lastObservedSignature = "";
  schedulePassiveCheck(150);
});

browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }
  if (message.type === "getStatus") {
    return runPassiveCheck().then(() => Object.assign({}, statusState));
  }
  if (message.type === "checkNow") {
    return runManualFix();
  }
  if (message.type === "inspectDom") {
    return Promise.resolve(inspectDomSnapshot());
  }
  if (message.type === "rpcThinkingUpdate") {
    if (message.thinkingLevel) {
      statusState.thinkingLevel = String(message.thinkingLevel);
      statusState.thinkingSource = "rpc:L5adhe";
      statusState.lastCheckAt = new Date().toISOString();
      if (
        settings.enabled &&
        settings.guardThinkingLevel &&
        cleanText(settings.targetThinkingLevel) &&
        !thinkingMatches(settings.targetThinkingLevel, statusState.thinkingLevel)
      ) {
        statusState.lastOutcome = "drift";
        lastObservedSignature = [
          statusState.menuModel || statusState.buttonModel,
          statusState.thinkingLevel,
          "",
          "T"
        ].join("|");
      } else {
        statusState.lastOutcome = "ok";
      }
    }
    return Promise.resolve({ ok: true });
  }
  if (message.type === "autoRevertDrift") {
    if (settings.enabled && settings.autoRevert) {
      window.setTimeout(() => {
        runManualFix({ source: "auto" }).catch(() => {});
      }, 150);
    }
    return Promise.resolve({ ok: true });
  }
  if (message.type === "showDriftToast") {
    const label = message.field === "thinkingLevel" ? "Thinking level" : "Model";
    showToast(
      "drift",
      `${label} changed`,
      `${message.actual} -> expected ${message.expected}. ${message.detail || ""}`.trim(),
      true
    );
    return Promise.resolve({ ok: true });
  }
  if (message.type === "settingsUpdated") {
    settings = Object.assign({}, settings, message.settings || {});
    lastObservedSignature = "";
    schedulePassiveCheck(150);
    return Promise.resolve({ ok: true });
  }
  return undefined;
});

async function init() {
  try {
    const loaded = await browser.runtime.sendMessage({ type: "getSettings" });
    if (loaded) {
      settings = Object.assign({}, settings, loaded);
    }
  } catch (_error) {
    // Proceed with defaults if background is still waking up.
  }
  startObserver();
  schedulePassiveCheck(800);
}

init();
