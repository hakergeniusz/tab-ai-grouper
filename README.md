# Tab AI Grouper

Chrome extension (Manifest V3) that groups your open tabs into named tab groups using **any OpenAI-compatible chat-completions endpoint**: OpenAI, Groq, OpenRouter, Together, DeepSeek, Mistral, Ollama, LM Studio, llama.cpp, vLLM, LiteLLM, or your own gateway.

The extension never sees a page's content. It sends only tab **titles, URLs and hostnames** to the endpoint you configure.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (`tab-ai-grouper`).
4. Click the extension icon, open **Options**, set Base URL, Model and API key.
5. Press **Test connection**, then **Save**.

To ship it: zip the folder contents (manifest.json at the zip root) and upload to the Chrome Web Store, or load it via `chrome://extensions` in Chromium/Edge/Brave.

## Use

- Popup: **Group tabs with AI**, **Preview plan** (never applies), **Ungroup all**, **Collapse groups**.
- Keyboard: `Alt+Shift+G` group, `Alt+Shift+P` preview, `Alt+Shift+U` ungroup (rebind at `chrome://extensions/shortcuts`).
- Timer: optional auto-group every N minutes via `chrome.alarms`.
- Popup result rows have an `×` button to dissolve one group.

## Endpoint recipes

| Target | Base URL | Auth | Model example |
| --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | Bearer + key | `gpt-4o-mini` |
| Groq | `https://api.groq.com/openai/v1` | Bearer + key | `llama-3.3-70b-versatile` |
| OpenRouter | `https://openrouter.ai/api/v1` | Bearer + key | `meta-llama/llama-3.3-70b-instruct` |
| Ollama | `http://localhost:11434/v1` | No auth header | `llama3.1` |
| LM Studio | `http://localhost:1234/v1` | No auth header | `local-model` |
| llama.cpp | `http://localhost:8080` | No auth header (auto adds `/v1`) | whatever you loaded |
| Azure OpenAI | full **Endpoint URL**, e.g. `https://res.openai.azure.com/openai/deployments/gpt4o/chat/completions?api-version=2024-10-21` | Bearer + key | deployment name |

Notes:

- `Append /v1` adds `/v1` when the base URL has no version segment. Turn it off for servers that serve `/chat/completions` at the root.
- **Full endpoint URL** overrides the base entirely, including Azure query strings.
- Extra headers go in the JSON field (for example `{"HTTP-Referer": "https://my.site", "X-Title": "tab-grouper"}`).
- `x-api-key` auth mode covers Anthropic-style gateways that proxy OpenAI format.

## Behavior notes

- **Grouping moves tabs.** `chrome.tabs.group` relocates grouped tabs to the end of the window. Enable *Restore original tab order* in Options if that bothers you.
- **Chunking.** More tabs than *Tabs per request* (default 60) are split into several requests; groups with equivalent names are merged.
- **Robust parsing.** Fenced JSON, prose around JSON, `choices[0].text` shapes, bare arrays, comma-joined id strings, and hallucinated tab ids are all handled. Unknown ids are dropped, duplicates go to the first group.
- **Parameter fallback.** If your server rejects `response_format`, `temperature`, or `max_tokens` with a 400, the request retries without it automatically.
- **Excluded URLs.** Anything matching *Skip URLs starting with* is never sent and never grouped (defaults cover `chrome://`, extensions, `about:`, `devtools://`, `accounts.google.com`).
- **API key storage.** Saved in `chrome.storage.local` on your machine only, never synced. It is not bundled with the extension.
- Minimum Chrome version: 121 (uses `chrome.tabs.ungroup`).

## Layout

```
manifest.json          MV3 manifest, permissions, commands
lib/config.js          defaults + settings read/write + alarms
lib/ai.js              OpenAI-compatible client (URL building, headers, retries)
lib/grouping.js        prompt building, response parsing, tabGroups application
lib/background.js      service worker: messages, shortcuts, timer
popup/                 popup UI
options/               options UI
icons/                 generated PNGs
tools/make_icons.py    regenerates icons (stdlib only)
```

## Tests

Logic is covered offline with mocked `chrome.*` APIs plus one live HTTP round trip against a local server:

```
bun /tmp/ai-agent/tests/run-tests.js
```

## Privacy

Only the fields you see in *Extra instructions for the model* context are sent: `id`, `title`, `host`, `url` per tab. No cookies, no page text, no browsing history outside the tabs being grouped. Use a local endpoint if you do not want titles leaving the machine.

## License

MIT — see [LICENSE](LICENSE).