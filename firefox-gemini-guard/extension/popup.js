"use strict";

const DEFAULT_MODEL_SUGGESTIONS = [
  "Auto",
  "Everyday help",
  "Helium",
  "Deeper analysis",
  "Neon",
  "Code and complex work",
  "Carbon"
];

const DEFAULT_THINKING_SUGGESTIONS = ["Low", "Medium", "High"];

let activeTab = null;
let currentEvents = [];
let latestTabStatus = null;

function byId(id) {
  return document.getElementById(id);
}

function showFeedback(text, kind) {
  const el = byId("actionMessage");
  if (!text) {
    el.hidden = true;
    el.textContent = "";
    el.className = "feedback";
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.className = kind ? `feedback ${kind}` : "feedback";
}

function fillDatalist(id, defaults, discovered) {
  const list = byId(id);
  list.textContent = "";
  const seen = new Set();
  for (const item of (discovered || []).concat(defaults)) {
    const clean = String(item || "").trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const option = document.createElement("option");
    option.value = clean;
    list.appendChild(option);
  }
}

function populateSettings(settings) {
  byId("enabledToggle").checked = Boolean(settings.enabled);
  byId("targetModel").value = settings.targetModel || "";
  byId("targetThinkingLevel").value = settings.targetThinkingLevel || "";
  byId("guardModel").checked = Boolean(settings.guardModel);
  byId("guardThinkingLevel").checked = Boolean(settings.guardThinkingLevel);
  byId("autoRevert").checked = Boolean(settings.autoRevert);
  byId("showToast").checked = Boolean(settings.showToast);
  byId("showNotifications").checked = Boolean(settings.showNotifications);

  fillDatalist("modelSuggestions", DEFAULT_MODEL_SUGGESTIONS, settings.discoveredModels);
  fillDatalist("thinkingSuggestions", DEFAULT_THINKING_SUGGESTIONS, settings.discoveredThinkingLevels);
}

function formatTime(isoString) {
  if (!isoString) {
    return "-";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function renderRequestInfo(info, thinkingInfo) {
  byId("curRequest").textContent = info
    ? `${info.modelLabel || info.modeId} (${formatTime(info.timestamp)})`
    : "-";
  byId("curEffortRpc").textContent = thinkingInfo
    ? `${thinkingInfo.label} [${thinkingInfo.code}] (${formatTime(thinkingInfo.timestamp)})`
    : "-";
}

function renderEvents(events) {
  currentEvents = Array.isArray(events) ? events : [];
  byId("eventCount").textContent = `(${currentEvents.length})`;
  const list = byId("eventList");
  const empty = byId("emptyEvents");
  list.textContent = "";

  if (currentEvents.length === 0) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  for (const event of currentEvents.slice(0, 20)) {
    const li = document.createElement("li");
    li.className = "event-item";

    const top = document.createElement("div");
    top.className = "event-top";

    const badge = document.createElement("span");
    badge.className = `badge badge-${event.type || "info"}`;
    badge.textContent = `${event.type || "info"} · ${event.field || "model"}`;

    const time = document.createElement("span");
    time.className = "event-time";
    time.textContent = formatTime(event.timestamp);

    top.appendChild(badge);
    top.appendChild(time);

    const body = document.createElement("div");
    body.className = "event-body";
    const segments = [];
    if (event.actual && event.expected) {
      segments.push(`${event.actual} -> ${event.expected}`);
    } else if (event.actual) {
      segments.push(`Current: ${event.actual}`);
    } else if (event.expected) {
      segments.push(`Target: ${event.expected}`);
    }
    if (event.detail) {
      segments.push(event.detail);
    }
    body.textContent = segments.join(" — ") || "State changed.";

    li.appendChild(top);
    li.appendChild(body);
    list.appendChild(li);
  }
}

function setStatus(text, kind) {
  const el = byId("statusText");
  el.textContent = text;
  el.className = kind ? `status-text status-${kind}` : "status-text";
}

function renderTabStatus(status) {
  latestTabStatus = status || null;
  if (!status) {
    byId("curButton").textContent = "-";
    byId("curMenuModel").textContent = "-";
    byId("curThinking").textContent = "-";
    byId("curLastCheck").textContent = "-";
    return;
  }
  byId("curButton").textContent = status.buttonModel || "Not found";
  byId("curMenuModel").textContent = status.menuModel || "-";
  byId("curThinking").textContent = status.thinkingLevel
    ? status.thinkingSource
      ? `${status.thinkingLevel} (${status.thinkingSource})`
      : status.thinkingLevel
    : "-";
  byId("curLastCheck").textContent = formatTime(status.lastCheckAt);
}

function isGeminiUrl(url) {
  return typeof url === "string" && url.startsWith("https://gemini.google.com/");
}

async function queryActiveTab(message) {
  if (!activeTab || typeof activeTab.id !== "number" || !isGeminiUrl(activeTab.url)) {
    return null;
  }
  return browser.tabs.sendMessage(activeTab.id, message);
}

async function refreshTabStatus(enabled) {
  if (!activeTab || !isGeminiUrl(activeTab.url)) {
    setStatus("Open gemini.google.com to monitor", "");
    renderTabStatus(null);
    byId("checkNowBtn").disabled = true;
    byId("useCurrentBtn").disabled = true;
    byId("inspectBtn").disabled = true;
    return;
  }

  byId("checkNowBtn").disabled = false;
  byId("useCurrentBtn").disabled = false;
  byId("inspectBtn").disabled = false;

  try {
    const status = await queryActiveTab({ type: "getStatus" });
    renderTabStatus(status);
    if (!enabled) {
      setStatus("Paused", "warn");
    } else if (!status || !status.pickerFound) {
      setStatus("Picker not detected on this page", "alert");
    } else if (status.lastOutcome === "blocked") {
      setStatus("Target unavailable (limit or lock)", "alert");
    } else if (status.lastOutcome === "drift") {
      setStatus("Drift detected — click Check & Fix", "alert");
    } else if (byId("guardThinkingLevel").checked && !status.thinkingLevel) {
      setStatus("Watching passively (effort unknown yet)", "warn");
    } else {
      setStatus("Watching passively (no focus steal)", "ok");
    }
  } catch (_error) {
    renderTabStatus(null);
    setStatus("Reload Gemini tab to connect guard", "warn");
  }
}

function readFormPatch() {
  return {
    enabled: byId("enabledToggle").checked,
    targetModel: byId("targetModel").value.trim(),
    targetThinkingLevel: byId("targetThinkingLevel").value.trim(),
    guardModel: byId("guardModel").checked,
    guardThinkingLevel: byId("guardThinkingLevel").checked,
    autoRevert: byId("autoRevert").checked,
    showToast: byId("showToast").checked,
    showNotifications: byId("showNotifications").checked
  };
}

async function refreshState() {
  const state = await browser.runtime.sendMessage({ type: "getState" });
  populateSettings(state.settings);
  renderRequestInfo(state.lastRequestInfo, state.lastThinkingInfo);
  renderEvents(state.events);
  await refreshTabStatus(state.settings.enabled);
}

async function savePatch(patch, feedbackText) {
  const result = await browser.runtime.sendMessage({ type: "saveSettings", patch });
  if (result && result.ok) {
    populateSettings(result.settings);
    await refreshTabStatus(result.settings.enabled);
    if (feedbackText) {
      showFeedback(feedbackText, "ok");
    }
  }
}

async function init() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs[0] || null;

  await browser.runtime.sendMessage({ type: "clearUnread" });
  await refreshState();

  byId("enabledToggle").addEventListener("change", () => {
    const enabled = byId("enabledToggle").checked;
    savePatch({ enabled }, enabled ? "Passive monitoring enabled." : "Monitoring paused.");
  });

  for (const checkboxId of ["guardModel", "guardThinkingLevel", "autoRevert", "showToast", "showNotifications"]) {
    byId(checkboxId).addEventListener("change", () => {
      savePatch(readFormPatch(), "Option saved.");
    });
  }

  byId("settingsForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await savePatch(readFormPatch(), "Targets saved.");
  });

  byId("checkNowBtn").addEventListener("click", async () => {
    showFeedback("Opening menu to check and restore targets…", "");
    try {
      const response = await queryActiveTab({ type: "checkNow" });
      if (response && response.status) {
        renderTabStatus(response.status);
      }
      await refreshState();
      if (response && response.summary) {
        showFeedback(response.summary, response.ok ? "ok" : "alert");
      } else {
        showFeedback("Check completed.", "ok");
      }
    } catch (_error) {
      showFeedback("Could not reach content script. Reload the Gemini tab.", "alert");
    }
  });

  byId("useCurrentBtn").addEventListener("click", async () => {
    const patch = {};
    if (latestTabStatus && (latestTabStatus.menuModel || latestTabStatus.buttonModel)) {
      patch.targetModel = latestTabStatus.menuModel || latestTabStatus.buttonModel;
    }
    if (latestTabStatus && latestTabStatus.thinkingLevel) {
      patch.targetThinkingLevel = latestTabStatus.thinkingLevel;
    }
    if (Object.keys(patch).length === 0) {
      showFeedback("No current model detected yet. Run Check & Fix first.", "alert");
      return;
    }
    await savePatch(patch, "Targets updated from current tab.");
  });

  byId("inspectBtn").addEventListener("click", async () => {
    try {
      const snapshot = await queryActiveTab({ type: "inspectDom" });
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      showFeedback("Picker DOM metadata copied to clipboard.", "ok");
    } catch (_error) {
      showFeedback("Failed to inspect DOM or copy to clipboard.", "alert");
    }
  });

  byId("copyLogBtn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(currentEvents, null, 2));
      showFeedback("Event log copied to clipboard.", "ok");
    } catch (_error) {
      showFeedback("Clipboard copy failed.", "alert");
    }
  });

  byId("clearLogBtn").addEventListener("click", async () => {
    await browser.runtime.sendMessage({ type: "clearEvents" });
    renderEvents([]);
    showFeedback("Event log cleared.", "ok");
  });

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    if (changes.events) {
      renderEvents(changes.events.newValue || []);
    }
    if (changes.settings && changes.settings.newValue) {
      refreshTabStatus(Boolean(changes.settings.newValue.enabled)).catch(() => {});
    }
  });
}

init().catch((error) => {
  showFeedback(`Initialization error: ${error.message}`, "alert");
});
