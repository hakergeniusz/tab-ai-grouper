const $ = (id) => document.getElementById(id);

let busy = false;
let lastReports = [];

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function setStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${kind}`.trim();
  el.classList.remove("hidden");
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll("button").forEach((b) => {
    if (b.id !== "options") b.disabled = value;
  });
}

function colorStyle(color) {
  const map = {
    blue: "#4285f4",
    cyan: "#24c1e0",
    green: "#34a853",
    yellow: "#fbbc04",
    orange: "#ff7a00",
    red: "#ea4335",
    pink: "#ff7fc0",
    purple: "#a142f4",
    grey: "#9aa0a6",
  };
  return `background:${map[color] || map.grey}`;
}

function renderReport(result) {
  const box = $("report");
  lastReports = [];
  box.innerHTML = "";
  const reports = result?.reports || [];
  if (!reports.length) {
    box.classList.add("hidden");
    return;
  }
  for (const report of reports) {
    if (report.tabs && report.unassigned) {
      lastReports.push({ windowId: report.windowId, tabs: report.tabs });
    }
    for (const g of report.groups || []) {
      const row = document.createElement("div");
      row.className = "group-row";

      const swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.cssText = colorStyle(g.color);
      row.append(swatch);

      const name = document.createElement("span");
      name.className = "name";
      name.textContent = g.name;
      row.append(name);

      const count = document.createElement("span");
      count.className = "count";
      count.textContent = `${g.count}`;
      row.append(count);

      if (!result.dryRun && g.id >= 0) {
        const remove = document.createElement("button");
        remove.textContent = "×";
        remove.title = "Remove this group";
        remove.onclick = async () => {
          const res = await send({ type: "ungroupNamed", name: g.name });
          if (res?.ok) {
            row.remove();
            setStatus(`Removed "${g.name}".`, "ok");
          } else {
            setStatus(res?.error || "Failed to remove group.", "error");
          }
        };
        row.append(remove);
      }
      box.append(row);
    }
  }
  box.classList.toggle("hidden", !box.children.length);
}

function renderLastRun(lastRun) {
  if (!lastRun) {
    $("lastRun").textContent = "";
    return;
  }
  const when = new Date(lastRun.at).toLocaleTimeString();
  if (lastRun.ok) {
    $("lastRun").textContent = `Last run ${when}: ${lastRun.totalGroups} groups / ${lastRun.totalTabs} tabs${
      lastRun.dryRun ? " (preview)" : ""
    }`;
  } else {
    $("lastRun").textContent = `Last run ${when} failed: ${lastRun.error}`;
  }
}

async function refresh() {
  const res = await send({ type: "config" });
  if (!res?.ok) {
    setStatus(res?.error || "Could not read settings.", "error");
    return;
  }
  const { settings, endpoint, hasKey, lastRun } = res;
  $("endpoint").textContent = `${settings.model} · ${endpoint}${hasKey ? "" : " · no key"}`;
  $("dryRun").checked = settings.dryRun === true;
  $("scopeAll").checked = settings.scope === "all";
  renderLastRun(lastRun);
  if (!hasKey && /^https:\/\/(api\.openai|api\.groq|openrouter)/i.test(endpoint)) {
    setStatus("No API key set. Add one in Options.", "error");
  }
}

async function runGroup(preview) {
  if (busy) return;
  const dryRun = $("dryRun").checked;
  const scopeAll = $("scopeAll").checked;

  await send({ type: "saveSettings", patch: { dryRun, scope: scopeAll ? "all" : "window" } });

  setBusy(true);
  setStatus(preview || dryRun ? "Asking the model for a plan…" : "Asking the model for a plan…");
  $("report").classList.add("hidden");

  const res = await send({ type: "group", preview });
  setBusy(false);

  if (!res?.ok) {
    setStatus(res?.error || "Grouping failed.", "error");
    if (res?.detail) setStatus(`${res.error}\n${res.detail}`, "error");
    renderLastRun(await (await send({ type: "lastRun" })).lastRun);
    return;
  }
  if (!res.totalTabs) {
    setStatus("Nothing to group: no eligible tabs (check skip patterns).", "ok");
  } else {
    const groups = res.totalGroups;
    setStatus(
      `${res.dryRun ? "Plan" : "Created"} ${groups} group${groups === 1 ? "" : "s"} from ${
        res.totalTabs
      } tabs in ${(res.elapsedMs / 1000).toFixed(1)}s.`,
      "ok",
    );
  }
  renderReport(res);
  renderLastRun({ ...res, at: Date.now() });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "progress") return;
  if (msg.phase === "ai") {
    setStatus(`Model thinking… request ${msg.part}/${msg.parts} (${msg.tabs} tabs)`);
  } else if (msg.phase === "apply") {
    setStatus("Applying tab groups…");
  }
});

$("group").addEventListener("click", () => runGroup(false));
$("preview").addEventListener("click", () => runGroup(true));

$("ungroup").addEventListener("click", async () => {
  setBusy(true);
  const res = await send({ type: "ungroup" });
  setBusy(false);
  $("report").classList.add("hidden");
  setStatus(res?.ok ? `Removed all groups (${res.removed} tabs).` : res?.error || "Failed.", res?.ok ? "ok" : "error");
});

$("collapse").addEventListener("click", async () => {
  const res = await send({ type: "collapse", collapsed: true });
  setStatus(res?.ok ? `Collapsed ${res.touched} groups.` : res?.error || "Failed.", res?.ok ? "ok" : "error");
});

$("dryRun").addEventListener("change", () => {
  $("dryRun").checked
    ? setStatus("Preview only: nothing will change.", "")
    : $("status").classList.add("hidden");
});

$("options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

refresh();
