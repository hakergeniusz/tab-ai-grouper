export class AIError extends Error {
  constructor(message, { status = null, detail = "" } = {}) {
    super(message);
    this.name = "AIError";
    this.status = status;
    this.detail = detail;
  }
}

export function buildEndpoint(cfg) {
  if (cfg.endpointUrl && cfg.endpointUrl.trim()) return cfg.endpointUrl.trim();
  let url = (cfg.baseUrl || "").trim().replace(/\/+$/, "");
  if (!url) throw new AIError("No endpoint URL configured. Open Options and set Base URL.");
  if (/\/(chat\/)?completions$/i.test(url)) return url;
  if (cfg.autoV1 !== false && !/\/v\d+$/i.test(url)) url += "/v1";
  return `${url}/chat/completions`;
}

export function modelsUrl(cfg) {
  if (cfg.endpointUrl && cfg.endpointUrl.trim()) {
    const base = cfg.endpointUrl.trim().replace(/\/(chat\/)?completions$/i, "");
    return `${base}/models`;
  }
  let url = (cfg.baseUrl || "").trim().replace(/\/+$/, "");
  if (/\/(chat\/)?completions$/i.test(url)) url = url.replace(/\/(chat\/)?completions$/i, "");
  if (cfg.autoV1 !== false && !/\/v\d+$/i.test(url)) url += "/v1";
  return `${url}/models`;
}

function buildHeaders(cfg) {
  const headers = { "Content-Type": "application/json" };
  const key = (cfg.apiKey || "").trim();
  if (key) {
    if (cfg.auth === "x-api-key") headers["x-api-key"] = key;
    else if (cfg.auth !== "none") headers["Authorization"] = `Bearer ${key}`;
  }
  const raw = (cfg.customHeaders || "").trim();
  if (raw) {
    let extra;
    try {
      extra = JSON.parse(raw);
    } catch {
      throw new AIError("Custom headers must be valid JSON.");
    }
    if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
      throw new AIError("Custom headers must be a JSON object.");
    }
    Object.assign(headers, extra);
  }
  return headers;
}

function extractError(data, text) {
  if (data) {
    const e = data.error || data.detail;
    if (typeof e === "string") return e;
    if (e && typeof e === "object") {
      if (e.message) return e.message;
      if (Array.isArray(e) && e[0]?.msg) return e[0].msg;
    }
    if (data.message && typeof data.message === "string") return data.message;
  }
  return (text || "").slice(0, 300);
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "string" ? p : p?.text ?? p?.content ?? ""))
      .join("");
  }
  return "";
}

export function extractContent(data) {
  const choice = data?.choices?.[0];
  if (choice) {
    const fromMessage = textFromContent(choice.message?.content);
    if (fromMessage) return fromMessage;
    if (typeof choice.text === "string" && choice.text) return choice.text;
    if (choice.delta) return textFromContent(choice.delta.content);
  }
  // Responses-API style payloads
  if (Array.isArray(data?.output)) {
    const joined = data.output
      .flatMap((item) => item?.content || [])
      .map((part) => textFromContent(part?.text ?? part))
      .join("");
    if (joined) return joined;
  }
  if (typeof data?.content === "string") return data.content;
  return "";
}

const DROP_RULES = [
  ["response_format", /response_format|json_object|json mode|json_object/i],
  ["temperature", /temperature/i],
  ["max_tokens", /max_tokens|max_completion_tokens/i],
];

async function request(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const msg = extractError(data, text) || `HTTP ${res.status} ${res.statusText}`;
    throw new AIError(msg, { status: res.status, detail: text.slice(0, 800) });
  }
  return { data, text };
}

/**
 * One chat completion call, resilient to endpoints that reject optional params.
 */
export async function chatCompletion(cfg, messages) {
  const url = buildEndpoint(cfg);
  const controller = new AbortController();
  const timeout = Number(cfg.timeoutMs) || 120000;
  const timer = setTimeout(() => controller.abort(), timeout);

  const optional = {};
  if (typeof cfg.temperature === "number" && cfg.temperature >= 0) optional.temperature = cfg.temperature;
  if (Number(cfg.maxTokens) > 0) optional.max_tokens = Number(cfg.maxTokens);
  if (cfg.jsonMode !== false) optional.response_format = { type: "json_object" };

  let lastError = null;

  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const body = { model: cfg.model, messages, stream: false, ...optional };
      try {
        const { data, text } = await request(url, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const content = extractContent(data);
        if (!content) {
          throw new AIError("Endpoint returned no message content.", { detail: text.slice(0, 800) });
        }
        return { content, raw: data, url };
      } catch (err) {
        if (err.name === "AbortError") {
          throw new AIError(`Request timed out after ${Math.round(timeout / 1000)}s.`);
        }
        if (!(err instanceof AIError)) throw err;
        if (err.status === 400 || err.status === 422 || err.status === 501) {
          const rule = DROP_RULES.find(([key]) => optional[key] && ruleMatch(key, err.message));
          if (rule) {
            delete optional[rule[0]];
            continue;
          }
        }
        // transient failures: retry once
        if (err.status && err.status >= 500 && attempt < 2) {
          lastError = err;
          await sleep(800 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastError || new AIError("Request failed.");
  } finally {
    clearTimeout(timer);
  }
}

function ruleMatch(key, msg) {
  const rule = DROP_RULES.find(([k]) => k === key);
  return rule ? rule[1].test(msg || "") : false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function testConnection(cfg) {
  const headers = buildHeaders(cfg);
  const errors = [];

  // 1) try model listing (not every server exposes it)
  try {
    const res = await fetch(modelsUrl(cfg), { headers, signal: AbortSignal.timeout(15000) });
    if (res.ok) {
      const data = await res.json();
      const ids = (data?.data || []).map((m) => m.id).filter(Boolean);
      if (ids.length) {
        return {
          ok: true,
          via: "models",
          models: ids.slice(0, 200),
          modelFound: ids.includes(cfg.model),
          url: modelsUrl(cfg),
        };
      }
    }
  } catch (err) {
    errors.push(`models: ${err.message}`);
  }

  // 2) fall back to a minimal chat call
  try {
    const probe = { ...cfg, jsonMode: false, temperature: 0, maxTokens: 4 };
    const { content } = await chatCompletion(probe, [
      { role: "user", content: "Reply with the single word: ok" },
    ]);
    return { ok: true, via: "chat", reply: content.slice(0, 80), url: buildEndpoint(cfg), errors };
  } catch (err) {
    errors.push(`chat: ${err.message}${err.detail ? ` | ${err.detail}` : ""}`);
    throw new AIError(`Connection failed. ${errors.join(" ; ")}`);
  }
}