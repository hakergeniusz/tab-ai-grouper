export const DEFAULTS = {
  // connection
  endpointUrl: "", // full override, e.g. https://host/v1/chat/completions
  baseUrl: "https://api.openai.com/v1", // OpenAI-compatible base
  apiKey: ""
  auth: "bearer", // bearer | x-api-key | none
  customHeaders: "", // raw JSON object of extra headers
  autoV1: true, // append /v1 to baseUrl when missing
  model: "gpt-4o-mini",
  temperature: 0.2,
  maxTokens: 2000,
  jsonMode: true, // send response_format: {"type":"json_object"}
  timeoutMs: 120000,

  // what to group
  scope: "window", // window | all
  includePinned: false,
  skipGrouped: false, // only consider tabs that are not in a group yet
  skipPatterns:
    "chrome://, chrome-extension://, edge://, about:, devtools://, view-source:, accounts.google.com",
  chunkSize: 60,
  maxTitleLength: 110,

  // how to group
  language: "auto", // "auto" = follow tab titles
  emoji: true,
  instruction: "",
  dryRun: false, // never apply, only plan

  // apply
  collapseGroups: false,
  restoreOrder: false, // move tabs back to their original positions

  // automation
  autoGroup: false,
  autoGroupMinutes: 30,
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...(settings || {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  await applyAlarms(next);
  return next;
}

export async function applyAlarms(cfg) {
  await chrome.alarms.clear("autoGroup");
  if (cfg.autoGroup) {
    chrome.alarms.create("autoGroup", {
      periodInMinutes: Math.max(1, Number(cfg.autoGroupMinutes) || 30),
    });
  }
}

export function parseList(str) {
  return String(str || "")
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
