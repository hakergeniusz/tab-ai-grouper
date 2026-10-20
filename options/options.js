const $ = (id) => document.getElementById(id);

const TEXT_FIELDS = [
  "endpointUrl",
  "baseUrl",
  "apiKey",
  "model",
  "customHeaders",
  "language",
  "skipPatterns",
  "instruction",
];
const NUM_FIELDS = ["temperature", "maxTokens", "chunkSize", "maxTitleLength", "autoGroupMinutes", "timeoutSec"];
const CHECK_FIELDS = [
  "autoV1",
  "jsonMode",
  "includePinned",
  "skipGrouped",
  "emoji",
  "collapseGroups",
  "restoreOrder",
  "dryRun",
  "autoGroup",
];
const SELECT_FIELDS = ["auth", "scope"];

function fill(settings) {
  TEXT_FIELDS.forEach((id) => {
    if ($(id)) $(id).value = settings[id] ?? "";
  });
  NUM_FIELDS.forEach((id) => {
    if (!$(id)) return;
    if (id === "timeoutSec") $(id).value = Math.round((settings.timeoutMs || 120000) / 1000);
    else $(id).value = settings[id] ?? "";
  });
  CHECK_FIELDS.forEach((id) => {
    if ($(id)) $(id).checked = settings[id] === true;
  });
  SELECT_FIELDS.forEach((id) => {
    if ($(id)) $(id).value = settings[id];
  });
}

function collect() {
  const patch = {};
  TEXT_FIELDS.forEach((id) => {
    if ($(id)) patch[id] = $(id).value.trim();
  });
  patch.temperature = Number($("temperature").value) || 0;
  patch.maxTokens = Number($("maxTokens").value) || 0;
  patch.chunkSize = Number($("chunkSize").value) || 60;
  patch.maxTitleLength = Number($("maxTitleLength").value) || 110;
  patch.autoGroupMinutes = Number($("autoGroupMinutes").value) || 30;
  patch.timeoutMs = (Number($("timeoutSec").value) || 120) * 1000;
  CHECK_FIELDS.forEach((id) => {
    patch[id] = $(id).checked;
  });
  SELECT_FIELDS.forEach((id) => {
    patch[id] = $(id).value;
  });
  return patch;
}

async function save() {
  const res = await chrome.runtime.sendMessage({ type: "saveSettings", patch: collect() });
  if (res?.ok) {
    $("saveResult").textContent = `Saved. Endpoint: ${res.endpoint}`;
    setTimeout(() => ($("saveResult").textContent = ""), 4000);
  } else {
    $("saveResult").textContent = res?.error || "Save failed.";
  }
}

$("save").addEventListener("click", save);
window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
    e.preventDefault();
    save();
  }
});

$("test").addEventListener("click", async () => {
  const btn = $("test");
  btn.disabled = true;
  $("testResult").textContent = "Testing…";
  await chrome.runtime.sendMessage({ type: "saveSettings", patch: collect() });
  const res = await chrome.runtime.sendMessage({ type: "testConnection" });
  btn.disabled = false;
  if (!res?.ok) {
    $("testResult").textContent = `Failed: ${res?.error || "unknown error"}`;
    return;
  }
  if (res.via === "models") {
    $("testResult").textContent =
      `Connected via /models (${res.models.length} models)` +
      (res.modelFound ? " · configured model found" : " · configured model NOT listed, try a listed id");
  } else {
    $("testResult").textContent = `Connected via chat call. Reply: "${res.reply}"`;
  }
});

$("reset").addEventListener("click", async () => {
  const res = await chrome.runtime.sendMessage({ type: "resetSettings" });
  if (res?.ok) {
    fill(res.settings);
    $("saveResult").textContent = "Defaults restored.";
    setTimeout(() => ($("saveResult").textContent = ""), 3000);
  }
});

(async () => {
  const res = await chrome.runtime.sendMessage({ type: "config" });
  if (res?.ok) fill(res.settings);
})();
