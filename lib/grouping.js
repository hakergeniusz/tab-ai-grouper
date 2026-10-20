import { chatCompletion } from "./ai.js";

export const COLORS = [
  "blue",
  "cyan",
  "green",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "grey",
];

export function isExcluded(url, patterns) {
  const u = url || "";
  return patterns.some((p) => p && u.toLowerCase().startsWith(p.toLowerCase()));
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function tabToPayload(tab, cfg) {
  const maxLen = Number(cfg.maxTitleLength) || 110;
  const title = (tab.title || "").trim();
  const host = hostOf(tab.url || "");
  const url = (tab.url || "").slice(0, 240);
  // Tabs with no title still need a usable label.
  const label = title.slice(0, maxLen) || url || host || "(no title)";
  return { id: tab.id, title: label, host, url };
}

function emojiLine(cfg) {
  return cfg.emoji ? "- Begin each group name with a single relevant emoji." : "- Do not use emojis.";
}

function languageLine(cfg) {
  const lang = (cfg.language || "auto").trim();
  if (!lang || lang.toLowerCase() === "auto") {
    return "- Name groups in the language used by the tab titles (keep URLs, brands and code identifiers as-is).";
  }
  return `- Name groups in this language: ${lang}`;
}

export function buildMessages(cfg, payload) {
  const custom = (cfg.instruction || "").trim();
  const system = [
    "You organize browser tabs into a small number of meaningful groups.",
    'Input is a JSON array of tabs: [{"id":1,"title":"...","host":"...","url":"..."}]',
    "",
    "Output rules, strict:",
    '- Reply with ONLY one JSON object. No prose, no markdown, no code fences.',
    '- Shape: {"groups":[{"name":"Category","tab_ids":[1,2,3]}]}',
    "- Create 3 to 8 groups. Use fewer when there are few tabs.",
    "- Every input tab id belongs to exactly one group. Only use ids that appear in the input.",
    "- Group names: specific, human readable, at most 28 characters, no trailing punctuation.",
    "- Group by topic or task, not by one group per site.",
    "- Skip tabs that have an empty title and an unhelpful URL instead of inventing a group for them.",
    emojiLine(cfg),
    languageLine(cfg),
    custom ? `- Extra instructions: ${custom}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const user = `Tabs (${payload.length}):\n${JSON.stringify(payload)}\n\nReturn the JSON object now.`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function extractJson(content) {
  const text = String(content || "")
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const direct = tryParse(text);
  if (direct !== undefined) return direct;

  const starts = [text.indexOf("{"), text.indexOf("[")].filter((i) => i >= 0);
  for (const start of starts.sort((a, b) => a - b)) {
    const open = text[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = !inString;
      if (inString) continue;
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParse(text.slice(start, i + 1));
          if (parsed !== undefined) return parsed;
          break;
        }
      }
    }
  }
  throw new Error("Model did not return parseable JSON.");
}

function tryParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function cleanName(raw, index) {
  const name = String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 40);
  return name || `Group ${index + 1}`;
}

function normalizeName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

function idList(idsRaw) {
  const flat = [];
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === "number" && Number.isFinite(value)) flat.push(value);
    else if (typeof value === "string") {
      // tolerate "6,7,8" and "6 7 8"
      value
        .split(/[,\s]+/)
        .filter(Boolean)
        .forEach((part) => {
          const n = Number(part);
          if (Number.isInteger(n)) flat.push(n);
        });
    }
  };
  walk(idsRaw);
  return flat;
}

export function parsePlan(content, validIds) {
  const json = extractJson(content);
  const rawGroups = Array.isArray(json) ? json : json?.groups ?? json?.clusters ?? json?.tabs;
  if (!Array.isArray(rawGroups)) throw new Error('Model JSON is missing a "groups" array.');

  const claimed = new Set();
  const groups = [];
  rawGroups.slice(0, 12).forEach((g) => {
    const idsRaw = g?.tab_ids ?? g?.tabIds ?? g?.ids ?? g?.tabs ?? [];
    const tabIds = idList(idsRaw).filter(
      (id) => validIds.has(id) && !claimed.has(id),
    );
    tabIds.forEach((id) => claimed.add(id));
    if (!tabIds.length) return;
    groups.push({ name: cleanName(g?.name ?? g?.title ?? g?.label, groups.length), tabIds });
  });

  if (!groups.length) throw new Error("Model returned no usable groups.");
  const unassigned = [...validIds].filter((id) => !claimed.has(id));
  return { groups, unassigned };
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Plan groups for a set of tabs. Chunks the tab list for long tab strips and
 * merges groups that came back with equivalent names.
 */
export async function planGroups(cfg, tabs, { onProgress } = {}) {
  const payload = tabs.map((t) => tabToPayload(t, cfg));
  const validIds = new Set(payload.map((p) => p.id));
  const order = new Map(tabs.map((t, i) => [t.id, i]));
  const size = Math.max(5, Number(cfg.chunkSize) || 60);
  const chunks = chunk(payload, size);
  const merged = new Map();

  for (let i = 0; i < chunks.length; i += 1) {
    onProgress?.({ phase: "ai", part: i + 1, parts: chunks.length, tabs: payload.length });
    const { content } = await chatCompletion(cfg, buildMessages(cfg, chunks[i]));
    const part = parsePlan(content, validIds);
    for (const g of part.groups) {
      const key = normalizeName(g.name);
      if (!merged.has(key)) merged.set(key, { name: g.name, tabIds: new Set() });
      const entry = merged.get(key);
      g.tabIds.forEach((id) => {
        if (!entry.tabIds.has(id)) entry.tabIds.add(id);
      });
    }
  }

  const groups = [...merged.values()]
    .map((g) => ({
      name: g.name,
      tabIds: [...g.tabIds].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)),
    }))
    .filter((g) => g.tabIds.length > 0);

  const assigned = new Set(groups.flatMap((g) => g.tabIds));
  const unassigned = [...validIds].filter((id) => !assigned.has(id));
  return { groups, unassigned };
}

function pickColor(counts) {
  let best = COLORS[0];
  let bestCount = Infinity;
  for (const color of COLORS) {
    const n = counts[color] || 0;
    if (n < bestCount) {
      best = color;
      bestCount = n;
    }
  }
  counts[best] = (counts[best] || 0) + 1;
  return best;
}

/**
 * Apply a plan with the tabGroups API. Returns the groups that were created.
 */
export async function applyPlan(cfg, groups, windowId, validIds, dryRun) {
  const shaped = groups.map((g) => ({
    name: g.name,
    tabIds: g.tabIds.filter((id) => validIds.has(id)),
  }));
  if (dryRun) {
    return shaped.map((g) => ({ name: g.name, color: "blue", count: g.tabIds.length, dryRun: true }));
  }

  const counts = {};
  try {
    const existing = await chrome.tabGroups.query({ windowId });
    existing.forEach((g) => {
      counts[g.color] = (counts[g.color] || 0) + 1;
    });
  } catch {
    /* ignore */
  }

  const created = [];
  for (const g of shaped) {
    if (!g.tabIds.length) continue;
    const groupId = await chrome.tabs.group({ tabIds: g.tabIds, createProperties: { windowId } });
    const color = pickColor(counts);
    await chrome.tabGroups.update(groupId, {
      title: g.name,
      color,
      collapsed: cfg.collapseGroups === true,
    });
    created.push({ id: groupId, name: g.name, color, count: g.tabIds.length });
  }
  return created;
}

/**
 * chrome.tabs.group moves tabs to the end of the window. Restore original order.
 */
export async function restoreWindowOrder(windowId, orderMap) {
  const tabs = await chrome.tabs.query({ windowId });
  tabs.sort((a, b) => (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  for (let i = 0; i < tabs.length; i += 1) {
    try {
      await chrome.tabs.move(tabs[i].id, { index: i });
    } catch {
      return;
    }
  }
}