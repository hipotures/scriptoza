"use strict";

const PICKER_BUTTON_SELECTOR = 'button[data-test-id="bard-mode-menu-button"]';
const MODE_MENU_SELECTOR = 'gem-menu[data-test-id="gem-mode-menu"], [data-test-id="gem-mode-menu"]';
const THINKING_ITEM_SELECTOR = 'gem-menu-item[value="thinking_level"]';
const MENU_ITEM_SELECTOR = 'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]';
const PROMPT_INPUT_SELECTOR = '[data-test-id="prompt-input"], [contenteditable="true"][role="textbox"]';
const UNAVAILABLE_RE = /\b(limit resets?|limit reached|quota|unavailable|locked|upgrade|try again later)\b/i;

const CHECK_DEBOUNCE_MS = 250;
const MENU_WAIT_TIMEOUT_MS = 1200;
const MENU_POLL_MS = 30;
const USER_IDLE_MS = 2500;
const SUBMIT_CHECK_DELAY_MS = 900;
const REVERT_COOLDOWN_MS = 8000;

let settings = {
  enabled: true,
  guardModel: true,
  guardThinkingLevel: true,
  autoRevert: true,
  targetModel: "",
  targetThinkingLevel: "",
  deepCheckIntervalSec: 60,
  showToast: true,
  showNotifications: true,
  modelAliases: {},
  discoveredModels: [],
  discoveredThinkingLevels: []
};

let statusState = {
  pickerFound: false,
  buttonModel: "",
  menuModel: "",
  thinkingLevel: "",
  lastCheckAt: null,
  lastOutcome: "idle",
  lastSkipReason: ""
};

let observer = null;
let intervalTimer = null;
let debounceTimer = null;
let deferredTimer = null;
let submitTimer = null;
let isBusy = false;
let lastUserActivityAt = 0;
let lastUrl = location.href;
let toastTimer = null;
let toastHost = null;
let lastRevertAttemptAt = new Map();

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
  const direct = document.querySelector(PICKER_BUTTON_SELECTOR);
  if (direct) {
    return direct;
  }
  const fallback = document.querySelector('button[aria-haspopup="menu"][aria-label^="Selected model:"]');
  return fallback || null;
}

function getModeMenu() {
  const menu = document.querySelector(MODE_MENU_SELECTOR);
  if (!menu) {
    return null;
  }
  if (menu.getAttribute("data-visible") === "false") {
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
  if (labelEl) {
    return cleanText(labelEl.textContent);
  }
  return cleanText(item.textContent);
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

  const model = textParsed.model || ariaParsed.model;
  const thinkingLevel = textParsed.thinkingLevel || ariaParsed.thinkingLevel;
  return {
    raw: textRaw || (match ? cleanText(match[1]) : ""),
    model,
    thinkingLevel
  };
}

function readButtonModel(button) {
  return readButtonState(button).model;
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
      max-width: 340px;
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
    .head { display: flex; justify-content: space-between; gap: 10px; font-weight: 600; margin-bottom: 2px; }
    .close { background: none; border: 0; color: inherit; cursor: pointer; font-size: 14px; padding: 0; line-height: 1; opacity: 0.75; }
    .close:hover { opacity: 1; }
    .body { opacity: 0.92; word-break: break-word; }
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

  box.appendChild(head);
  box.appendChild(body);
  shadow.appendChild(style);
  shadow.appendChild(box);
  document.documentElement.appendChild(toastHost);
  return box;
}

function showToast(type, title, body) {
  if (!settings.showToast) {
    return;
  }
  const box = ensureToastRoot();
  const shadow = toastHost.shadowRoot;
  shadow.getElementById("toast-title").textContent = title;
  shadow.getElementById("toast-body").textContent = body;
  const kind = type === "reverted" ? "warn" : type === "info" ? "info" : "alert";
  box.className = `show ${kind}`;

  if (toastTimer) {
    window.clearTimeout(toastTimer);
  }
  const duration = type === "blocked" ? 12000 : 7500;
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
  showToast(type, title, body);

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

function scheduleDeferredCheck(delayMs = USER_IDLE_MS + 150, verifyMenu = false) {
  if (deferredTimer) {
    window.clearTimeout(deferredTimer);
  }
  deferredTimer = window.setTimeout(() => {
    deferredTimer = null;
    runCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu }).catch(() => {});
  }, delayMs);
}

function getMainModelItems(menu) {
  return Array.from(menu.querySelectorAll(":scope > gem-menu-item[role='menuitemradio']"));
}

function readPassiveSnapshot() {
  const button = getPickerButton();
  if (!button) {
    statusState.pickerFound = false;
    return { pickerFound: false, button: null, buttonModel: "", statusText: "", statusThinking: "" };
  }
  const btnState = readButtonState(button);
  const buttonModel = btnState.model;
  const statusEl = getStatusElement(button);
  const statusText = statusEl ? cleanText(statusEl.textContent) : "";
  const parsed = parseStatusText(statusText, buttonModel);
  const statusThinking = parsed.thinkingLevel || btnState.thinkingLevel;

  statusState.pickerFound = true;
  statusState.buttonModel = buttonModel;
  if (statusThinking) {
    statusState.thinkingLevel = statusThinking;
  }
  statusState.lastCheckAt = new Date().toISOString();

  return {
    pickerFound: true,
    button,
    buttonModel,
    statusText,
    statusModel: parsed.model || buttonModel,
    statusThinking
  };
}

function canOpenMenuAutomatically() {
  if (getModeMenu()) {
    return false;
  }
  if (document.visibilityState !== "visible") {
    return false;
  }
  if (Date.now() - lastUserActivityAt < USER_IDLE_MS) {
    return false;
  }
  return true;
}

function isOnRevertCooldown(field, expected, actual) {
  const key = `${field}|${normalize(expected)}|${normalize(actual)}`;
  const last = lastRevertAttemptAt.get(key) || 0;
  return Date.now() - last < REVERT_COOLDOWN_MS;
}

function markRevertAttempt(field, expected, actual) {
  const key = `${field}|${normalize(expected)}|${normalize(actual)}`;
  lastRevertAttemptAt.set(key, Date.now());
}

function clickElement(el) {
  el.click();
}

function clickMenuItem(el) {
  const inner = el.querySelector("gem-menu-item-content, .label");
  el.click();
  if (inner) {
    // Some Angular menu items attach handlers on the host, others respond better when the inner content is clicked.
    // Call click() only on host first; fallback is handled by the caller if selection does not change.
    return inner;
  }
  return null;
}

function logDebug(...args) {
  console.debug("[Gemini Guard]", ...args);
}

async function closeModeMenu(button, previousFocus) {
  const openMenu = getModeMenu();
  if (openMenu) {
    openMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const closed = await waitFor(() => !getModeMenu(), 400);
    if (!closed && button && button.getAttribute("aria-expanded") === "true") {
      clickElement(button);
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
    clickElement(trigger);
    submenu = await waitFor(() => getThinkingSubmenu(menu), 700);
  }
  return submenu;
}

function collectMetaFromMenu(menu, buttonModel) {
  const modelItems = getMainModelItems(menu);
  const discoveredModels = [];
  const modelAliases = {};
  let selectedItem = null;

  for (const item of modelItems) {
    const label = getItemLabel(item);
    const sublabel = getItemSublabel(item);
    if (label) {
      discoveredModels.push(label);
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

  return { modelItems, selectedItem, discoveredModels, modelAliases };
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

async function runCheck({ forceDeep = false, allowOpenMenu = false, verifyMenu = false } = {}) {
  if (isBusy) {
    return { ok: true, summary: "Check already running.", status: statusState };
  }

  const passive = readPassiveSnapshot();
  if (!passive.pickerFound) {
    statusState.lastOutcome = "missing";
    return { ok: false, summary: "Model picker button not found on this page.", status: statusState };
  }

  if (!settings.enabled && !forceDeep) {
    statusState.lastOutcome = "paused";
    return { ok: true, summary: "Guard is paused.", status: statusState };
  }

  const checkModel = settings.guardModel && Boolean(cleanText(settings.targetModel));
  const checkThinking = settings.guardThinkingLevel && Boolean(cleanText(settings.targetThinkingLevel));

  const modelLooksWrong =
    checkModel && !modelMatches(settings.targetModel, statusState.menuModel, passive.buttonModel);
  const thinkingLooksWrong =
    checkThinking &&
    Boolean(passive.statusThinking) &&
    !thinkingMatches(settings.targetThinkingLevel, passive.statusThinking);
  const thinkingUnknown = checkThinking && !passive.statusThinking;

  const needMenu =
    forceDeep ||
    verifyMenu ||
    (settings.enabled && (modelLooksWrong || thinkingLooksWrong || thinkingUnknown));

  if (!needMenu) {
    statusState.lastOutcome = "ok";
    statusState.lastSkipReason = "";
    return { ok: true, summary: "Model and thinking level match targets.", status: statusState };
  }

  if (!forceDeep && (!allowOpenMenu || !canOpenMenuAutomatically())) {
    const reason = getModeMenu()
      ? "menu open"
      : document.visibilityState !== "visible"
        ? "tab hidden"
        : `user active (${Math.round((Date.now() - lastUserActivityAt) / 100) / 10}s ago)`;
    statusState.lastSkipReason = reason;
    logDebug("Deferring menu check:", reason, {
      buttonModel: passive.buttonModel,
      statusThinking: passive.statusThinking,
      targetModel: settings.targetModel,
      targetThinkingLevel: settings.targetThinkingLevel
    });
    if (settings.enabled && (modelLooksWrong || thinkingLooksWrong) && !settings.autoRevert) {
      statusState.lastOutcome = "drift";
      if (modelLooksWrong) {
        await emitEvent("drift", "model", settings.targetModel, passive.buttonModel, "Report-only mode.");
      }
      if (thinkingLooksWrong) {
        await emitEvent(
          "drift",
          "thinkingLevel",
          settings.targetThinkingLevel,
          passive.statusThinking,
          "Report-only mode."
        );
      }
    } else if (settings.enabled && allowOpenMenu && (verifyMenu || modelLooksWrong || thinkingLooksWrong || thinkingUnknown)) {
      const remainingIdle = Math.max(400, USER_IDLE_MS - (Date.now() - lastUserActivityAt) + 200);
      scheduleDeferredCheck(remainingIdle, verifyMenu);
    }
    return { ok: true, summary: `Deferred (${reason}).`, status: statusState };
  }

  if (!forceDeep) {
    if (modelLooksWrong && isOnRevertCooldown("model", settings.targetModel, passive.buttonModel)) {
      statusState.lastSkipReason = "model cooldown";
      return { ok: true, summary: "Cooling down after recent model check.", status: statusState };
    }
    if (
      thinkingLooksWrong &&
      isOnRevertCooldown("thinkingLevel", settings.targetThinkingLevel, passive.statusThinking)
    ) {
      statusState.lastSkipReason = "thinking cooldown";
      return { ok: true, summary: "Cooling down after recent thinking-level check.", status: statusState };
    }
  }

  statusState.lastSkipReason = "";
  isBusy = true;
  const previousFocus = document.activeElement;
  const menuWasOpen = Boolean(getModeMenu());
  const actions = [];
  let hadProblem = false;
  let outcome = "ok";

  try {
    let menu = getModeMenu();
    if (!menu) {
      clickElement(passive.button);
      menu = await waitFor(getModeMenu, MENU_WAIT_TIMEOUT_MS);
    }
    if (!menu) {
      outcome = "error";
      hadProblem = true;
      await emitEvent("error", "picker", "", "", "Failed to open Gemini model menu.");
      return { ok: false, summary: "Failed to open Gemini model menu.", status: statusState };
    }

    const meta = collectMetaFromMenu(menu, passive.buttonModel);
    if (meta.selectedItem) {
      statusState.menuModel = getItemLabel(meta.selectedItem);
    }

    if (checkModel) {
      const selectedMatches =
        (meta.selectedItem && itemMatchesTarget(meta.selectedItem, settings.targetModel)) ||
        modelMatches(settings.targetModel, statusState.menuModel, passive.buttonModel);

      if (!selectedMatches) {
        const observedModel = statusState.menuModel || passive.buttonModel || "unknown";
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
          } else if (!settings.autoRevert) {
            outcome = "drift";
            hadProblem = true;
            await emitEvent("drift", "model", settings.targetModel, observedModel, "Auto-revert is disabled.");
            actions.push(`Model drift: ${observedModel}`);
          } else {
            markRevertAttempt("model", settings.targetModel, observedModel);
            const targetLabel = getItemLabel(targetItem);
            clickElement(targetItem);
            const confirmed = await waitFor(() => {
              const liveMenu = getModeMenu();
              if (liveMenu) {
                const selected = getMainModelItems(liveMenu).find(isItemSelected);
                if (selected && itemMatchesTarget(selected, targetLabel)) {
                  return true;
                }
              }
              const liveBtnModel = readButtonModel(getPickerButton());
              return modelMatches(targetLabel, liveBtnModel, liveBtnModel);
            }, 900);

            const afterBtn = readButtonModel(getPickerButton());
            statusState.buttonModel = afterBtn;
            if (confirmed) {
              statusState.menuModel = targetLabel;
              outcome = "reverted";
              await emitEvent(
                "reverted",
                "model",
                targetLabel,
                observedModel,
                "Restored automatically after Gemini changed it."
              );
              actions.push(`Reverted model ${observedModel} -> ${targetLabel}`);
            } else {
              outcome = "error";
              hadProblem = true;
              await emitEvent(
                "error",
                "model",
                targetLabel,
                afterBtn || observedModel,
                "Clicked target model, but selection did not change."
              );
              actions.push(`Failed to revert model to "${targetLabel}"`);
            }

            if (!getModeMenu() && checkThinking) {
              const btnAfter = getPickerButton();
              if (btnAfter) {
                clickElement(btnAfter);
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
    if (currentMenu && (checkThinking || forceDeep)) {
      const submenu = await openThinkingSubmenu(currentMenu);
      if (submenu) {
        const subMeta = collectLevelsFromSubmenu(submenu);
        discoveredThinkingLevels.push(...subMeta.discoveredThinkingLevels);
        const currentLevel = subMeta.selectedItem ? getItemLabel(subMeta.selectedItem) : "";
        if (currentLevel) {
          statusState.thinkingLevel = currentLevel;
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
              await emitEvent(
                "blocked",
                "thinkingLevel",
                settings.targetThinkingLevel,
                currentLevel,
                reason
              );
              actions.push(`Thinking level "${settings.targetThinkingLevel}" unavailable (${reason})`);
            } else if (!settings.autoRevert) {
              outcome = "drift";
              hadProblem = true;
              await emitEvent(
                "drift",
                "thinkingLevel",
                settings.targetThinkingLevel,
                currentLevel,
                "Auto-revert is disabled."
              );
              actions.push(`Thinking level drift: ${currentLevel}`);
            } else {
              markRevertAttempt("thinkingLevel", settings.targetThinkingLevel, currentLevel);
              const targetLabel = getItemLabel(targetItem);
              const innerFallback = clickMenuItem(targetItem);
              const checkThinkingConfirmed = () => {
                const liveMenu = getModeMenu();
                const liveSub = liveMenu ? getThinkingSubmenu(liveMenu) : null;
                if (liveSub) {
                  const selected = Array.from(liveSub.querySelectorAll(MENU_ITEM_SELECTOR)).find(isItemSelected);
                  if (selected && thinkingMatches(targetLabel, getItemLabel(selected))) {
                    return true;
                  }
                }
                const liveBtn = getPickerButton();
                const btnState = readButtonState(liveBtn);
                if (btnState.thinkingLevel && thinkingMatches(targetLabel, btnState.thinkingLevel)) {
                  return true;
                }
                const statusEl = getStatusElement(liveBtn);
                const parsed = parseStatusText(statusEl ? statusEl.textContent : "", btnState.model);
                return Boolean(parsed.thinkingLevel && thinkingMatches(targetLabel, parsed.thinkingLevel));
              };
              let confirmed = await waitFor(checkThinkingConfirmed, 900);
              if (!confirmed && innerFallback && document.contains(innerFallback)) {
                logDebug("Retrying click on inner thinking-level element");
                innerFallback.click();
                confirmed = await waitFor(checkThinkingConfirmed, 900);
              }

              if (confirmed) {
                statusState.thinkingLevel = targetLabel;
                outcome = "reverted";
                await emitEvent(
                  "reverted",
                  "thinkingLevel",
                  targetLabel,
                  currentLevel,
                  "Restored automatically after Gemini changed it."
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
      } else if (checkThinking && !passive.statusThinking) {
        hadProblem = true;
        actions.push("Thinking level submenu not found");
      }
    }

    await sendMeta({
      modelAliases: meta.modelAliases,
      discoveredModels: meta.discoveredModels,
      discoveredThinkingLevels
    });

    const postPassive = readPassiveSnapshot();
    if (postPassive.buttonModel) {
      statusState.buttonModel = postPassive.buttonModel;
    }
    if (postPassive.statusThinking) {
      statusState.thinkingLevel = postPassive.statusThinking;
    }
    statusState.lastCheckAt = new Date().toISOString();
    statusState.lastOutcome = outcome;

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
    settingsSnapshot: {
      enabled: settings.enabled,
      guardModel: settings.guardModel,
      guardThinkingLevel: settings.guardThinkingLevel,
      autoRevert: settings.autoRevert,
      targetModel: settings.targetModel,
      targetThinkingLevel: settings.targetThinkingLevel,
      deepCheckIntervalSec: settings.deepCheckIntervalSec
    },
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

function scheduleCheck({ forceDeep = false, allowOpenMenu = true, verifyMenu = false, delayMs = CHECK_DEBOUNCE_MS } = {}) {
  if (debounceTimer) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    runCheck({ forceDeep, allowOpenMenu, verifyMenu }).catch(() => {});
  }, delayMs);
}

function setupInterval() {
  if (intervalTimer) {
    window.clearInterval(intervalTimer);
    intervalTimer = null;
  }
  if (!settings.enabled || settings.deepCheckIntervalSec <= 0) {
    return;
  }
  intervalTimer = window.setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      statusState.menuModel = "";
      scheduleCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true, delayMs: 800 });
      return;
    }
    runCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true }).catch(() => {});
  }, settings.deepCheckIntervalSec * 1000);
}

function startObserver() {
  if (observer) {
    observer.disconnect();
  }
  observer = new MutationObserver(() => {
    if (isBusy) {
      return;
    }
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      statusState.menuModel = "";
      scheduleCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true, delayMs: 800 });
      return;
    }
    const button = getPickerButton();
    if (!button) {
      return;
    }
    const btnState = readButtonState(button);
    const statusEl = getStatusElement(button);
    const parsed = parseStatusText(statusEl ? statusEl.textContent : "", btnState.model);
    const observedThinking = parsed.thinkingLevel || btnState.thinkingLevel;

    if (
      btnState.model !== statusState.buttonModel ||
      (observedThinking && observedThinking !== statusState.thinkingLevel)
    ) {
      scheduleCheck({ forceDeep: false, allowOpenMenu: true, delayMs: CHECK_DEBOUNCE_MS });
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label"]
  });
}

function attachActivityListeners() {
  const markActive = (event) => {
    if (event && event.isTrusted === false) {
      return;
    }
    lastUserActivityAt = Date.now();
  };
  document.addEventListener("pointerdown", markActive, true);
  document.addEventListener("keydown", (event) => {
    markActive(event);
    if (event.key === "Enter" && !event.shiftKey) {
      const target = event.target;
      if (target && target.closest && target.closest(PROMPT_INPUT_SELECTOR)) {
        if (submitTimer) {
          window.clearTimeout(submitTimer);
        }
        submitTimer = window.setTimeout(() => {
          runCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true }).catch(() => {});
        }, SUBMIT_CHECK_DELAY_MS);
      }
    }
  }, true);
}

browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.settings || !changes.settings.newValue) {
    return;
  }
  settings = Object.assign({}, settings, changes.settings.newValue);
  setupInterval();
});

browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }
  if (message.type === "getStatus") {
    readPassiveSnapshot();
    return Promise.resolve(Object.assign({}, statusState));
  }
  if (message.type === "checkNow") {
    return runCheck({ forceDeep: true, allowOpenMenu: true });
  }
  if (message.type === "inspectDom") {
    return Promise.resolve(inspectDomSnapshot());
  }
  if (message.type === "settingsUpdated") {
    settings = Object.assign({}, settings, message.settings || {});
    setupInterval();
    if (settings.enabled) {
      scheduleCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true, delayMs: 300 });
    } else {
      statusState.lastOutcome = "paused";
    }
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
  attachActivityListeners();
  startObserver();
  setupInterval();
  scheduleCheck({ forceDeep: false, allowOpenMenu: true, verifyMenu: true, delayMs: 1200 });
}

init();
