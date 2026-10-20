import { applyAlarms, getSettings, parseList, saveSettings } from "./config.js";
import { AIError, buildEndpoint, testConnection } from "./ai.js";
import { applyPlan, isExcluded, planGroups, restoreWindowOrder } from "./grouping.js";

let running = false;

function broadcast(payload) {
  chrome.runtime.sendMessage({ type: "progress", ...payload }).catch(() => {});
}

async function targetWindows(cfg, windowId) {
  if (windowId) return [await chrome.windows.get(windowId)];
  if (cfg.scope === "all") return chrome.windows.getAll({ populate: true });
  const win = await chrome.windows.getLastFocused({ populate: true, windowTypes: ["normal"] });
  return win ? [win] : [];
}

async function runGrouping({ windowId, preview = false, trigger = "manual" } = {}) {
  if (running) return { ok: false, error: "A run is already in progress." };
  running = true;
  const started = Date.now();

  try {
    const cfg = await getSettings();
    const dryRun = preview || cfg.dryRun === true;
    const patterns = parseList(cfg.skipPatterns);

    broadcast({ phase: "start", message: "Reading tabs" });

    const reports = [];
    for (const win of await targetWindows(cfg, windowId)) {
      if (!win || win.type !== "normal") continue;

      let tabs = (win.tabs || []).filter((t) => t.url && !isExcluded(t.url, patterns));
      if (!cfg.includePinned) tabs = tabs.filter((t) => !t.pinned);
      if (cfg.skipGrouped) tabs = tabs.filter((t) => t.groupId === -1);
      if (tabs.length < 2) continue;

      const orderMap = new Map(tabs.map((t, i) => [t.id, i]));
      const { groups, unassigned } = await planGroups(cfg, tabs, { onProgress: broadcast });

      broadcast({ phase: "apply", message: "Creating groups" });
      const created = await applyPlan(cfg, groups, win.id, new Set(tabs.map((t) => t.id)), dryRun);

      if (!dryRun && cfg.restoreOrder) {
        await restoreWindowOrder(win.id, orderMap);
      }

      reports.push({
        windowId: win.id,
        tabs: tabs.length,
        groups: created,
        unassigned: unassigned.length,
      });
    }

    const result = {
      ok: true,
      dryRun,
      trigger,
      elapsedMs: Date.now() - started,
      reports,
      totalGroups: reports.reduce((n, r) => n + r.groups.length, 0),
      totalTabs: reports.reduce((n, r) => n + r.tabs, 0),
    };
    await chrome.storage.session.set({ lastRun: { at: Date.now(), ...result } });
    return result;
  } catch (err) {
    const message = err instanceof AIError ? err.message : `${err.message || err}`;
    const failure = { ok: false, error: message, trigger, elapsedMs: Date.now() - started };
    if (err instanceof AIError && err.detail) failure.detail = err.detail;
    await chrome.storage.session.set({ lastRun: { at: Date.now(), ...failure } });
    return failure;
  } finally {
    running = false;
    broadcast({ phase: "done", message: "Finished" });
  }
}

async function ungroupAll({ windowId } = {}) {
  try {
    const cfg = await getSettings();
    let removed = 0;
    for (const win of await targetWindows(cfg, windowId)) {
      if (!win || win.type !== "normal") continue;
      const tabs = await chrome.tabs.query({ windowId: win.id });
      const ids = tabs.filter((t) => t.groupId !== -1).map((t) => t.id);
      if (!ids.length) continue;
      await chrome.tabs.ungroup(ids);
      removed += ids.length;
    }
    return { ok: true, removed };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

async function ungroupNamed({ name } = {}) {
  try {
    const cfg = await getSettings();
    let removed = 0;
    const needle = String(name || "").trim().toLowerCase();
    if (!needle) return { ok: false, error: "Group name required." };
    for (const win of await targetWindows(cfg)) {
      if (!win || win.type !== "normal") continue;
      const groups = await chrome.tabGroups.query({ windowId: win.id });
      const ids = groups
        .filter((g) => (g.title || "").toLowerCase() === needle)
        .flatMap((g) => g.tabIds || []);
      if (!ids.length) continue;
      await chrome.tabs.ungroup(ids);
      removed += ids.length;
    }
    return { ok: true, removed };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

async function collapseAll(collapsed) {
  try {
    const cfg = await getSettings();
    let touched = 0;
    for (const win of await targetWindows(cfg)) {
      if (!win || win.type !== "normal") continue;
      const groups = await chrome.tabGroups.query({ windowId: win.id });
      for (const g of groups) {
        await chrome.tabGroups.update(g.id, { collapsed: collapsed === true });
        touched += 1;
      }
    }
    return { ok: true, touched };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return false;

  switch (msg.type) {
    case "group":
      runGrouping({ windowId: msg.windowId, preview: msg.preview, trigger: msg.trigger || "popup" })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case "ungroup":
      ungroupAll({ windowId: msg.windowId }).then(sendResponse);
      return true;

    case "ungroupNamed":
      ungroupNamed({ name: msg.name }).then(sendResponse);
      return true;

    case "collapse":
      collapseAll(msg.collapsed).then(sendResponse);
      return true;

    case "config":
      (async () => {
        const settings = await getSettings();
        const { lastRun } = await chrome.storage.session.get("lastRun");
        sendResponse({
          ok: true,
          settings,
          endpoint: safeEndpoint(settings),
          hasKey: Boolean((settings.apiKey || "").trim()),
          lastRun: lastRun || null,
        });
      })().catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case "lastRun":
      chrome.storage.session
        .get("lastRun")
        .then((v) => sendResponse({ ok: true, lastRun: v.lastRun || null }));
      return true;

    case "saveSettings":
      saveSettings(msg.patch || {})
        .then((settings) => sendResponse({ ok: true, settings, endpoint: safeEndpoint(settings) }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case "testConnection":
      getSettings()
        .then((settings) => testConnection(settings))
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) =>
          sendResponse({ ok: false, error: err.message, detail: err.detail || "" }),
        );
      return true;

    case "resetSettings":
      chrome.storage.local
        .set({ settings: {} })
        .then(() => getSettings())
        .then((settings) => applyAlarms(settings).then(() => sendResponse({ ok: true, settings })))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    default:
      return false;
  }
});

function safeEndpoint(cfg) {
  try {
    return buildEndpoint(cfg);
  } catch {
    return "(not configured)";
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command === "group-tabs") runGrouping({ trigger: "shortcut" });
  if (command === "preview-plan") runGrouping({ preview: true, trigger: "shortcut" });
  if (command === "ungroup-all") ungroupAll();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "autoGroup") runGrouping({ trigger: "auto" });
});

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await getSettings();
  await applyAlarms(settings);
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await getSettings();
  await applyAlarms(settings);
});