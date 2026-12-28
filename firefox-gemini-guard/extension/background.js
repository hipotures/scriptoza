"use strict";

const MAX_EVENTS = 100;
const NOTIFY_COOLDOWN_MS = 15000;
const BLOCKED_COOLDOWN_MS = 300000;

const DEFAULT_SETTINGS = {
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

const ICON_NORMAL = {
  16: "icons/guard.svg",
  32: "icons/guard.svg",
  64: "icons/guard.svg"
};

const ICON_ALERT = {
  16: "icons/guard-alert.svg",
  32: "icons/guard-alert.svg",
  64: "icons/guard-alert.svg"
};

const ICON_PAUSED = {
  16: "icons/guard-paused.svg",
  32: "icons/guard-paused.svg",
  64: "icons/guard-paused.svg"
};

const THINKING_CODE_TO_LABEL = {
  1: "Low",
  2: "High",
  4: "Medium"
};

const THINKING_FIELD_NUMBER = 265;
const THINKING_FIELD_INDEX = 264;

const ICON_FLASH_MS = 10000;
const ICON_FADE_STEPS = 20;
const COLOR_ALERT_FILL = [217, 48, 37];
const COLOR_ALERT_STROKE = [140, 29, 24];
const COLOR_OK_FILL = [26, 115, 232];
const COLOR_OK_STROKE = [13, 71, 161];

const recentEventTimestamps = new Map();
let lastRequestInfo = null;
let lastThinkingInfo = null;
let iconFadeTimer = null;

function normalize(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function mergeSettings(raw) {
  const merged = Object.assign({}, DEFAULT_SETTINGS, raw || {});
  merged.modelAliases = Object.assign({}, DEFAULT_SETTINGS.modelAliases, merged.modelAliases || {});
  merged.modeIdMap = Object.assign({}, DEFAULT_SETTINGS.modeIdMap, merged.modeIdMap || {});
  merged.discoveredModels = Array.isArray(merged.discoveredModels) ? merged.discoveredModels : [];
  merged.discoveredThinkingLevels = Array.isArray(merged.discoveredThinkingLevels)
    ? merged.discoveredThinkingLevels
    : [];
  return merged;
}

async function getState() {
  const stored = await browser.storage.local.get([
    "settings",
    "events",
    "unreadCount",
    "unreadSeverity"
  ]);
  return {
    settings: mergeSettings(stored.settings),
    events: Array.isArray(stored.events) ? stored.events : [],
    unreadCount: Number.isInteger(stored.unreadCount) ? stored.unreadCount : 0,
    unreadSeverity: stored.unreadSeverity || "none",
    lastRequestInfo,
    lastThinkingInfo
  };
}

function uniqueSorted(existing, additions) {
  const map = new Map();
  for (const item of existing.concat(additions || [])) {
    if (typeof item !== "string") {
      continue;
    }
    const clean = item.trim();
    if (!clean) {
      continue;
    }
    const key = clean.toLowerCase();
    if (!map.has(key)) {
      map.set(key, clean);
    }
  }
  return Array.from(map.values()).slice(0, 40);
}

function severityForEvent(type) {
  if (type === "blocked" || type === "error" || type === "drift" || type === "reverted") {
    return "alert";
  }
  return "none";
}

function higherSeverity(current, next) {
  const rank = { none: 0, warn: 1, alert: 2 };
  return (rank[next] || 0) > (rank[current] || 0) ? next : current;
}

function lerpChannel(from, to, t) {
  return Math.round(from + (to - from) * t);
}

function rgbCss(from, to, t) {
  return `rgb(${lerpChannel(from[0], to[0], t)}, ${lerpChannel(from[1], to[1], t)}, ${lerpChannel(from[2], to[2], t)})`;
}

function renderShieldImageData(size, t, showAlertMark) {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  const s = size / 64;
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.moveTo(32, 4);
  ctx.lineTo(8, 14);
  ctx.lineTo(8, 32);
  ctx.bezierCurveTo(8, 47.2, 18.2, 58.8, 32, 62);
  ctx.bezierCurveTo(45.8, 58.8, 56, 47.2, 56, 32);
  ctx.lineTo(56, 14);
  ctx.closePath();

  ctx.fillStyle = rgbCss(COLOR_ALERT_FILL, COLOR_OK_FILL, t);
  ctx.strokeStyle = rgbCss(COLOR_ALERT_STROKE, COLOR_OK_STROKE, t);
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (showAlertMark) {
    ctx.beginPath();
    ctx.moveTo(32, 19);
    ctx.lineTo(32, 36);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(32, 45, 3.2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(22, 33);
    ctx.lineTo(29, 40);
    ctx.lineTo(42, 25);
    ctx.stroke();
  }

  return ctx.getImageData(0, 0, size, size);
}

async function setShieldIconAtProgress(t, showAlertMark) {
  const small = renderShieldImageData(16, t, showAlertMark);
  const medium = renderShieldImageData(32, t, showAlertMark);
  if (small && medium) {
    await browser.browserAction.setIcon({ imageData: { 16: small, 32: medium } });
    return;
  }
  await browser.browserAction.setIcon({ path: t < 1 ? ICON_ALERT : ICON_NORMAL });
}

async function updateBadge(settings, _unreadCount, _unreadSeverity) {
  if (!settings.enabled) {
    if (iconFadeTimer) {
      clearInterval(iconFadeTimer);
      iconFadeTimer = null;
    }
    await browser.browserAction.setIcon({ path: ICON_PAUSED });
    await browser.browserAction.setBadgeText({ text: "OFF" });
    await browser.browserAction.setBadgeBackgroundColor({ color: "#5f6368" });
    return;
  }

  await browser.browserAction.setBadgeText({ text: "" });
  if (!iconFadeTimer) {
    await browser.browserAction.setIcon({ path: ICON_NORMAL });
  }
}

async function flashAlertIcon(settings, showAlertMark) {
  if (iconFadeTimer) {
    clearInterval(iconFadeTimer);
    iconFadeTimer = null;
  }
  await browser.browserAction.setBadgeText({ text: "" });
  await setShieldIconAtProgress(0, showAlertMark);

  const stepMs = Math.round(ICON_FLASH_MS / ICON_FADE_STEPS);
  let step = 0;

  iconFadeTimer = setInterval(async () => {
    step += 1;
    if (step >= ICON_FADE_STEPS) {
      clearInterval(iconFadeTimer);
      iconFadeTimer = null;
      try {
        const state = await getState();
        await browser.browserAction.setIcon({ path: state.settings.enabled ? ICON_NORMAL : ICON_PAUSED });
        await browser.browserAction.setBadgeText({ text: state.settings.enabled ? "" : "OFF" });
      } catch (_error) {
        await browser.browserAction.setIcon({ path: settings.enabled ? ICON_NORMAL : ICON_PAUSED });
      }
      return;
    }
    const t = step / ICON_FADE_STEPS;
    try {
      await setShieldIconAtProgress(t, showAlertMark && t < 0.7);
    } catch (_error) {
      // Keep fading even if a single frame fails.
    }
  }, stepMs);
}

async function broadcastToGeminiTabs(message) {
  const tabs = await browser.tabs.query({ url: "https://gemini.google.com/*" });
  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== "number") {
        return;
      }
      try {
        await browser.tabs.sendMessage(tab.id, message);
      } catch (_error) {
        // Tab may still be loading or lack the content script after reload.
      }
    })
  );
}

function formatEventTitle(event) {
  const fieldLabel = event.field === "thinkingLevel" ? "Thinking level" : "Model";
  switch (event.type) {
    case "reverted":
      return `Gemini Guard: Reverted ${fieldLabel}`;
    case "drift":
      return `Gemini Guard: ${fieldLabel} Changed`;
    case "blocked":
      return `Gemini Guard: ${fieldLabel} Unavailable`;
    case "error":
      return "Gemini Guard: Action Failed";
    default:
      return "Gemini Guard";
  }
}

function formatEventMessage(event) {
  const parts = [];
  if (event.expected && event.actual) {
    parts.push(`${event.actual} -> ${event.type === "reverted" ? event.expected : `expected ${event.expected}`}`);
  } else if (event.actual) {
    parts.push(`Current: ${event.actual}`);
  } else if (event.expected) {
    parts.push(`Target: ${event.expected}`);
  }
  if (event.detail) {
    parts.push(event.detail);
  }
  return parts.join(". ");
}

function buildDedupeKey(event) {
  return [
    event.type || "",
    event.field || "",
    event.expected || "",
    event.actual || ""
  ].join("|");
}

async function handleReportEvent(rawEvent) {
  const state = await getState();
  const event = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    type: String(rawEvent.type || "info"),
    field: String(rawEvent.field || "model"),
    expected: String(rawEvent.expected || ""),
    actual: String(rawEvent.actual || ""),
    detail: String(rawEvent.detail || ""),
    urlPath: String(rawEvent.urlPath || "")
  };

  const key = buildDedupeKey(event);
  const now = Date.now();
  const cooldown = event.type === "blocked" ? BLOCKED_COOLDOWN_MS : NOTIFY_COOLDOWN_MS;
  const lastSeen = recentEventTimestamps.get(key) || 0;
  if (now - lastSeen < cooldown) {
    return { ok: true, deduplicated: true };
  }
  recentEventTimestamps.set(key, now);

  if (recentEventTimestamps.size > 200) {
    for (const [entryKey, entryTime] of recentEventTimestamps.entries()) {
      if (now - entryTime > BLOCKED_COOLDOWN_MS) {
        recentEventTimestamps.delete(entryKey);
      }
    }
  }

  const events = [event].concat(state.events).slice(0, MAX_EVENTS);
  const eventSeverity = severityForEvent(event.type);
  const unreadCount = eventSeverity === "none" ? state.unreadCount : state.unreadCount + 1;
  const unreadSeverity = higherSeverity(state.unreadSeverity, eventSeverity);

  await browser.storage.local.set({ events, unreadCount, unreadSeverity });
  if (eventSeverity !== "none") {
    const showAlertMark = event.type !== "reverted";
    await flashAlertIcon(state.settings, showAlertMark);
  }

  const suppressAutoNotify = state.settings.autoRevert && (event.type === "reverted" || event.type === "drift");
  if (!suppressAutoNotify && state.settings.showNotifications && eventSeverity !== "none") {
    try {
      await browser.notifications.create(`gemini-guard-${event.id}`, {
        type: "basic",
        iconUrl: browser.runtime.getURL(eventSeverity === "alert" ? "icons/guard-alert.svg" : "icons/guard.svg"),
        title: formatEventTitle(event),
        message: formatEventMessage(event) || "Unexpected Gemini setting change detected."
      });
    } catch (_error) {
      // Desktop notifications may be disabled by the OS or browser profile.
    }
  }

  return { ok: true, deduplicated: false, event };
}

async function handleUpdateMeta(message) {
  const state = await getState();
  const current = state.settings;
  let changed = false;

  const nextAliases = Object.assign({}, current.modelAliases);
  if (message.modelAliases && typeof message.modelAliases === "object") {
    for (const [buttonKey, menuLabel] of Object.entries(message.modelAliases)) {
      const normalizedKey = normalize(buttonKey);
      const cleanLabel = String(menuLabel || "").trim();
      if (normalizedKey && cleanLabel && nextAliases[normalizedKey] !== cleanLabel) {
        nextAliases[normalizedKey] = cleanLabel;
        changed = true;
      }
    }
  }

  const nextModeIds = Object.assign({}, current.modeIdMap);
  if (message.modeIdMap && typeof message.modeIdMap === "object") {
    for (const [modeId, label] of Object.entries(message.modeIdMap)) {
      const cleanId = String(modeId || "").trim().toLowerCase();
      const cleanLabel = String(label || "").trim();
      if (cleanId && cleanLabel && nextModeIds[cleanId] !== cleanLabel) {
        nextModeIds[cleanId] = cleanLabel;
        changed = true;
      }
    }
  }

  const nextModels = uniqueSorted(current.discoveredModels, message.discoveredModels);
  if (nextModels.length !== current.discoveredModels.length) {
    changed = true;
  }

  const nextLevels = uniqueSorted(current.discoveredThinkingLevels, message.discoveredThinkingLevels);
  if (nextLevels.length !== current.discoveredThinkingLevels.length) {
    changed = true;
  }

  if (!changed) {
    return { ok: true, changed: false };
  }

  const settings = mergeSettings(
    Object.assign({}, current, {
      modelAliases: nextAliases,
      modeIdMap: nextModeIds,
      discoveredModels: nextModels,
      discoveredThinkingLevels: nextLevels
    })
  );
  await browser.storage.local.set({ settings });
  return { ok: true, changed: true, settings };
}

function modelMatchesSettings(settings, target, candidateModel, modeId) {
  const normTarget = normalize(target);
  if (!normTarget) {
    return true;
  }
  const normCandidate = normalize(candidateModel);
  const normId = normalize(modeId);
  if (normTarget === normCandidate || (normId && normTarget === normId)) {
    return true;
  }
  const aliases = settings.modelAliases || {};
  const candidates = new Set([normCandidate, normId].filter(Boolean));
  if (aliases[normCandidate]) {
    candidates.add(normalize(aliases[normCandidate]));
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

function decodeRequestBody(requestBody) {
  if (!requestBody) {
    return { text: "", formReq: "" };
  }
  if (requestBody.formData) {
    const formReqValues = requestBody.formData["f.req"];
    const parts = [];
    for (const values of Object.values(requestBody.formData)) {
      if (Array.isArray(values)) {
        parts.push(...values);
      }
    }
    return {
      text: parts.join("\n"),
      formReq: Array.isArray(formReqValues) && formReqValues.length > 0 ? String(formReqValues[0]) : ""
    };
  }
  if (Array.isArray(requestBody.raw)) {
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const rawText = requestBody.raw
      .map((chunk) => (chunk.bytes ? decoder.decode(chunk.bytes) : ""))
      .join("");
    let formReq = "";
    try {
      const params = new URLSearchParams(rawText);
      formReq = params.get("f.req") || "";
    } catch (_error) {
      formReq = "";
    }
    return { text: rawText, formReq };
  }
  return { text: "", formReq: "" };
}

function parseL5adheThinkingLevel(formReq) {
  if (!formReq) {
    return null;
  }
  let outer;
  try {
    outer = JSON.parse(formReq);
  } catch (_error) {
    return null;
  }
  if (!Array.isArray(outer)) {
    return null;
  }
  for (const batch of outer) {
    if (!Array.isArray(batch)) {
      continue;
    }
    for (const call of batch) {
      if (!Array.isArray(call) || call[0] !== "L5adhe" || typeof call[1] !== "string") {
        continue;
      }
      let payload;
      try {
        payload = JSON.parse(call[1]);
      } catch (_error) {
        continue;
      }
      if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
        continue;
      }
      const fieldMask = Array.isArray(payload[2]) ? payload[2] : [];
      if (!fieldMask.includes(THINKING_FIELD_NUMBER)) {
        continue;
      }
      const code = payload[0][THINKING_FIELD_INDEX];
      if (typeof code !== "number") {
        continue;
      }
      return {
        code,
        label: THINKING_CODE_TO_LABEL[code] || `Code ${code}`
      };
    }
  }
  return null;
}

// Passively inspects outgoing Gemini RPCs for known mode IDs and L5adhe field 265 (thinking level) without storing prompt text.
async function handleOutgoingGeminiRequest(details) {
  if (details.method !== "POST") {
    return;
  }
  let url;
  try {
    url = new URL(details.url);
  } catch (_error) {
    return;
  }
  const isStreamGenerate = url.pathname.includes("StreamGenerate");
  const isBatchExecute = url.pathname.includes("batchexecute");
  if (!isStreamGenerate && !isBatchExecute) {
    return;
  }

  const decoded = decodeRequestBody(details.requestBody);
  if (!decoded.text && !decoded.formReq) {
    return;
  }

  const state = await getState();
  const rpcIds = url.searchParams.get("rpcids") || "";

  if (isBatchExecute && rpcIds.includes("L5adhe")) {
    const thinking = parseL5adheThinkingLevel(decoded.formReq);
    if (thinking) {
      lastThinkingInfo = {
        timestamp: new Date().toISOString(),
        endpoint: "L5adhe",
        code: thinking.code,
        label: thinking.label
      };
      if (typeof details.tabId === "number" && details.tabId >= 0) {
        try {
          await browser.tabs.sendMessage(details.tabId, {
            type: "rpcThinkingUpdate",
            thinkingLevel: thinking.label,
            code: thinking.code
          });
        } catch (_error) {
          // Tab may not have the listener ready.
        }
      }
      if (
        state.settings.enabled &&
        state.settings.guardThinkingLevel &&
        state.settings.targetThinkingLevel &&
        normalize(thinking.label) !== normalize(state.settings.targetThinkingLevel)
      ) {
        if (state.settings.autoRevert) {
          if (typeof details.tabId === "number" && details.tabId >= 0) {
            try {
              await browser.tabs.sendMessage(details.tabId, {
                type: "autoRevertDrift",
                field: "thinkingLevel",
                expected: state.settings.targetThinkingLevel,
                actual: thinking.label,
                detail: `L5adhe field 265 = ${thinking.code}`
              });
            } catch (_error) {
              // Tab may not have the listener ready.
            }
          }
        } else {
          const eventResult = await handleReportEvent({
            type: "drift",
            field: "thinkingLevel",
            expected: state.settings.targetThinkingLevel,
            actual: thinking.label,
            detail: `Detected in L5adhe RPC (field 265 = ${thinking.code}).`,
            urlPath: url.pathname
          });
          if (eventResult.ok && !eventResult.deduplicated && typeof details.tabId === "number" && details.tabId >= 0) {
            try {
              await browser.tabs.sendMessage(details.tabId, {
                type: "showDriftToast",
                field: "thinkingLevel",
                expected: state.settings.targetThinkingLevel,
                actual: thinking.label,
                detail: `L5adhe field 265 = ${thinking.code}`
              });
            } catch (_error) {
              // Tab may not have the listener ready.
            }
          }
        }
      }
    }
  }

  const knownIds = Object.keys(state.settings.modeIdMap || {});
  const matchedIds = knownIds.filter((id) => id && decoded.text.includes(id));
  if (matchedIds.length === 0) {
    return;
  }

  const observedModeId = matchedIds[0];
  const observedLabel = state.settings.modeIdMap[observedModeId] || observedModeId;
  lastRequestInfo = {
    timestamp: new Date().toISOString(),
    endpoint: url.pathname,
    modeId: observedModeId,
    modelLabel: observedLabel
  };

  if (
    state.settings.enabled &&
    state.settings.guardModel &&
    state.settings.targetModel &&
    !modelMatchesSettings(state.settings, state.settings.targetModel, observedLabel, observedModeId)
  ) {
    if (state.settings.autoRevert) {
      if (typeof details.tabId === "number" && details.tabId >= 0) {
        try {
          await browser.tabs.sendMessage(details.tabId, {
            type: "autoRevertDrift",
            field: "model",
            expected: state.settings.targetModel,
            actual: observedLabel,
            detail: `Sent in ${url.pathname}`
          });
        } catch (_error) {
          // Tab may not have the listener ready.
        }
      }
      return;
    }
    const eventResult = await handleReportEvent({
      type: "drift",
      field: "model",
      expected: state.settings.targetModel,
      actual: observedLabel,
      detail: `Detected in outgoing ${url.pathname} request (${observedModeId}).`,
      urlPath: url.pathname
    });
    if (eventResult.ok && !eventResult.deduplicated && typeof details.tabId === "number" && details.tabId >= 0) {
      try {
        await browser.tabs.sendMessage(details.tabId, {
          type: "showDriftToast",
          field: "model",
          expected: state.settings.targetModel,
          actual: observedLabel,
          detail: `Sent in ${url.pathname}`
        });
      } catch (_error) {
        // Tab may not have the listener ready.
      }
    }
  }
}

browser.webRequest.onBeforeRequest.addListener(
  (details) => {
    handleOutgoingGeminiRequest(details).catch(() => {});
  },
  { urls: ["https://gemini.google.com/*"] },
  ["requestBody"]
);

browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }

  if (message.type === "getSettings") {
    return getState().then((state) => state.settings);
  }

  if (message.type === "getState") {
    return getState();
  }

  if (message.type === "saveSettings") {
    return (async () => {
      const state = await getState();
      const settings = mergeSettings(Object.assign({}, state.settings, message.patch || {}));
      await browser.storage.local.set({ settings });
      await updateBadge(settings, state.unreadCount, state.unreadSeverity);
      await broadcastToGeminiTabs({ type: "settingsUpdated", settings });
      return { ok: true, settings };
    })();
  }

  if (message.type === "reportEvent") {
    return handleReportEvent(message.event || {});
  }

  if (message.type === "updateMeta") {
    return handleUpdateMeta(message);
  }

  if (message.type === "clearUnread") {
    return (async () => {
      const state = await getState();
      await browser.storage.local.set({ unreadCount: 0, unreadSeverity: "none" });
      await updateBadge(state.settings, 0, "none");
      return { ok: true };
    })();
  }

  if (message.type === "clearEvents") {
    return (async () => {
      const state = await getState();
      recentEventTimestamps.clear();
      await browser.storage.local.set({ events: [], unreadCount: 0, unreadSeverity: "none" });
      await updateBadge(state.settings, 0, "none");
      return { ok: true };
    })();
  }

  return undefined;
});

browser.runtime.onInstalled.addListener(async () => {
  const state = await getState();
  await browser.storage.local.set({
    settings: state.settings,
    events: state.events,
    unreadCount: state.unreadCount,
    unreadSeverity: state.unreadSeverity
  });
  await updateBadge(state.settings, state.unreadCount, state.unreadSeverity);
});

browser.runtime.onStartup.addListener(async () => {
  const state = await getState();
  await updateBadge(state.settings, state.unreadCount, state.unreadSeverity);
});
