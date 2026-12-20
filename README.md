# Idea Machine

Turn one topic into a complete YouTube release kit for an AI film and music studio: five titles, one 80–120 word description, 10–15 hashtags, and a generated cover image — in a single pass.

- **Live app:** https://idea-machine.kasimdhila80.workers.dev
- **Repository:** https://github.com/KASIM-S-DHILA/idea-machine

## What it does

- Single page, plain HTML/CSS/JS (no framework, no build step) served as Cloudflare Workers static assets.
- One topic input, one kind control (`Song` / `Film`), one primary **Generate release kit** button; results appear below.
- The Worker calls **Groq** (text, OpenAI-compatible chat completions) and **Google Gemini** (cover image via `generateContent`) **in parallel**, using the `GROQ_API_KEY` and `GEMINI_API_KEY` Worker secrets. If Gemini fails for any reason (today the free tier has zero image quota), the cover falls back to a keyless **Pollinations** image URL that the browser loads directly as an `<img>`.
- Each result section (titles, description, hashtags, cover) has a one-tap copy button with visible feedback and a live status message. The cover is copied to the clipboard as PNG where the browser supports it; otherwise it is downloaded as a file and the status says so. For a Pollinations URL cover, **Copy image** downloads the image, or opens it in a new tab if the fetch is blocked.
- Failed requests show a readable inline error, keep any previous results on screen, and always restore the Generate button.
- Mobile-first layout, verified without horizontal overflow at 320 px and 390 px wide and at 1280 px desktop.

## Models and parameters

| Role | Provider | Model ID | Parameters |
| --- | --- | --- | --- |
| Text | Groq (OpenAI-compatible) | `qwen/qwen3.8-27b`, falling back to `openai/gpt-oss-20b` when the account's `GET /openai/v1/models` list lacks it | `POST https://api.groq.com/openai/v1/chat/completions` (Bearer `GROQ_API_KEY`), system + user messages, `temperature: 1.0`, `max_completion_tokens: 1100`; the fallback model adds `reasoning_effort: "low"` |
| Image | Google Gemini | `gemini-nano-banana-3` | `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent` (`x-goog-api-key`), `contents` + `generationConfig.responseModalities: ["TEXT","IMAGE"]` + `imageConfig.aspectRatio: "1:1"`; image read from `candidates[0].content.parts[].inlineData` (thought parts skipped) |
| Image fallback | Pollinations (keyless) | — | `https://image.pollinations.ai/prompt/{encoded prompt}?width=768&height=768&nologo=true&seed={random}` loaded by the browser as `<img src>` |

Notes on tuning:

- **Groq free tier is 8,000 tokens per minute.** Groq calls are strictly sequential: the `GET /openai/v1/models` lookup finishes before the completion call, the repair retry only starts after the first call resolves, and `max_completion_tokens` is capped at 1,100 (under 1,200). One generation costs at most two calls (initial + repair), well inside the minute budget. The model choice is resolved once per Worker isolate and cached in memory; both `qwen/qwen3.8-27b` and `openai/gpt-oss-20b` were on the account on 2026-12-20.
- `qwen/qwen3.8-27b` defaults to `reasoning_effort: none`. The fallback `openai/gpt-oss-20b` defaults to medium reasoning, which would spend most of the 1,100-token cap before any content, so the fallback call sends `reasoning_effort: "low"`.
- **The Gemini model ID was not guessed.** `GET https://generativelanguage.googleapis.com/v1beta/models` was called with the key on 2026-12-20 and the newest image-capable entry that lists `generateContent` (`models/gemini-nano-banana-3`, Nano Banana 3) was hardcoded. On this key's free tier every Gemini image model has zero quota: the hand-test call returned `HTTP 429` with `limit: 0` (`generate_content_free_tier_requests`), and Google's pricing page marks all Gemini image models "Free Tier: Not available". So today every cover comes from the Pollinations fallback; once billing/quota is enabled on the project, Gemini covers work with no code change.
- **Any Gemini failure falls back instead of failing the request:** missing key, HTTP error/429, blocked prompt, no inline image, or the deadline. The fallback is a URL only (no server-side fetch, no key, no retry); the browser loads it directly.
- No seeds are passed to Groq, the Pollinations URL gets a random `seed`, and no responses are cached (`Cache-Control: no-store`), so generating twice with the same topic and kind produces a different kit.

## Architecture

```
idea-machine/
├── public/             Static assets (Workers static assets binding)
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   └── favicon.svg
├── src/index.js        Worker: POST /api/generate + asset fallback
├── wrangler.jsonc      Worker config: assets, run_worker_first for /api/*
├── package.json        dev/deploy scripts (Wrangler as devDependency)
├── package-lock.json
├── .gitignore
└── README.md
```

- Requests to `/api/*` run the Worker first; everything else is served directly from `public/`.
- `POST /api/generate` validates the request, then runs text (Groq) and image (Gemini) generation concurrently (`Promise.allSettled`) against a shared 13.5 s deadline, leaving headroom inside the 15 s target for network overhead. Groq itself never gets parallel requests.
- **Text pipeline:** ask for strict JSON (no markdown/commentary) → extract and `JSON.parse` → validate and normalize → if parsing or validation fails, retry **once** with a repair message containing the problem(s) and the prior assistant output → if it still fails, return a sanitized `502`.
- **Image pipeline:** call Gemini `generateContent` once under the shared deadline → read the inline base64 image and its mime type → return `{ base64, mimeType }` (rendered as a data URL). Any failure or timeout returns `{ url }` for the keyless Pollinations fallback.
- **Validation rules (server-side, never silently relaxed):**
  - `titles`: array of exactly 5 nonempty strings (whitespace collapsed; leading numbering and wrapping quotes stripped; each ≤ 120 characters).
  - `description`: string, 80–120 words after whitespace normalization.
  - `hashtags`: 10–15 unique tags (case-insensitive); trimmed, leading `#` enforced, characters restricted to letters/digits/underscore, duplicates dropped before counting.
  - `image`: either `{ base64, mimeType }` (nonempty base64 validated against the base64 alphabet plus a supported `mimeType` — `image/jpeg`, `image/png`, or `image/webp`, sniffed when Gemini omits it) or `{ url }` (must be an `https://image.pollinations.ai/prompt/...` URL).
- **Latency guard:** every model call is bounded by the shared deadline; the deadline is checked *before* each call (initial or retry) is dispatched, so an exhausted budget never starts a new model call and returns `504` with a readable message instead of hanging. A Gemini image attempt that times out falls back to the Pollinations URL, so an image failure alone never fails the request.
- **Client check:** the page re-applies the same validation rules to any `200` payload before rendering; a malformed payload shows an inline error and leaves previous results untouched.

## API contract

### `POST /api/generate`

Request headers: `Content-Type: application/json` (an optional charset parameter such as `application/json; charset=utf-8` is accepted; a missing or different media type returns `415`). Body (max 2048 UTF-8 bytes):

```json
{
  "topic": "a lighthouse keeper who talks to satellites",
  "kind": "song"
}
```

- `topic` — required string; whitespace collapsed and trimmed; must be 1–160 characters after trimming.
- `kind` — required; exactly `"song"` or `"film"`.

Example:

```bash
curl -s https://idea-machine.kasimdhila80.workers.dev/api/generate \
  -H 'Content-Type: application/json' \
  -d '{"topic":"a lighthouse keeper who talks to satellites","kind":"song"}'
```

Success — `200 OK` (`Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`):

```json
{
  "topic": "a lighthouse keeper who talks to satellites",
  "kind": "song",
  "titles": ["Title one", "Title two", "Title three", "Title four", "Title five"],
  "description": "One paragraph of 80-120 words ...",
  "hashtags": ["#lighthouse", "#satellite", "... 10 to 15 unique tags in total"],
  "image": {
    "base64": "iVBORw0KGgoAAAANSUhEUg...",
    "mimeType": "image/png"
  }
}
```

`image` is one of two shapes:

- `{ "base64": "<raw base64>", "mimeType": "image/png" }` — a Gemini-generated cover, rendered in the page as `data:<mimeType>;base64,<base64>` (1:1, Gemini's default 1K size). The base64 has no data-URI prefix.
- `{ "url": "https://image.pollinations.ai/prompt/...?width=768&height=768&nologo=true&seed=..." }` — the keyless fallback used whenever the Gemini call fails; the browser loads it directly as the cover `<img src>` (768×768).

Errors — all return JSON `{ "error": "<readable message>" }` with no stack traces or upstream details (technical details go to Worker logs only):

| Status | When |
| --- | --- |
| `400` | Body larger than 2048 UTF-8 bytes, invalid JSON, body not an object, `topic` missing/not a string/empty/over 160 characters, or `kind` not `"song"`/`"film"` |
| `404` | Unknown path under `/api/*` |
| `405` | Method other than `POST` on `/api/generate` (includes `Allow: POST`) |
| `415` | `POST /api/generate` without `Content-Type: application/json` (an optional charset parameter is allowed) |
| `502` | Text model call/validation failed after the single repair retry (image failures fall back to Pollinations and still return `200`) |
| `504` | Generation exceeded the 13.5 s internal deadline (text path; a timed-out image attempt uses the fallback) |
| `500` | Unexpected Worker error |

## Local development and deployment

Prerequisites: Node.js 22.19+ (the minimum required by the locked Wrangler 4.176.0, also declared in `package.json` `engines`), a Cloudflare account with Workers enabled, Wrangler authenticated (`npx wrangler login`), a Groq API key, and a Google Gemini API key.

Secrets are never committed. Set them as production Worker secrets:

```bash
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put GEMINI_API_KEY
```

For local development, put the same two names in a `.dev.vars` file next to `wrangler.jsonc` (`KEY=value` per line; git-ignored via `.dev.vars` / `.dev.vars.*`).

```bash
npm install
npm run dev      # wrangler dev → http://localhost:8787 (reads .dev.vars)
npm run deploy   # wrangler deploy → publishes the Worker and static assets
```

`wrangler.jsonc` declares only assets and observability — the old Workers AI `ai` binding is gone. Wrangler login state lives outside the repository (`~/.config/.wrangler/`), and `.wrangler/`, `node_modules/`, `.dev.vars*`, and `.env*` are git-ignored.

## Known limitations

- **Latency varies with model reasoning length.** Typical live requests complete in a few seconds, but a slow Groq response or its repair retry can cross the 13.5 s guard; the API then returns a readable `504` and the button is restored so the user can try again.
- **Model quality is not editorial.** Structure, counts, and word range are enforced; wording, invented details, or odd hashtags come from the model as-is.
- **Gemini image generation needs paid quota.** On this project's free tier every Gemini image model returns HTTP 429 (`limit: 0`), so covers come from the keyless Pollinations fallback at 768×768 with a random seed. Enabling billing on the project makes `gemini-nano-banana-3` covers work without a code change.
- **The Pollinations fallback is a third-party URL.** The browser fetches it directly, so its availability and latency depend on `image.pollinations.ai`; a slow or failed load leaves the cover image empty rather than failing the kit.
- **Cover text is best-effort.** The image prompt asks for textless art, but image models can still render incidental signage or lettering.
- **Image size and seed are not configurable through the API.** Gemini is asked for a 1:1 cover (default 1K); the Pollinations fallback URL fixes 768×768 and a random `seed`.
- **Clipboard image copy depends on the browser.** It needs HTTPS, `navigator.clipboard.write`, and `ClipboardItem` (current Chrome, Edge, Safari, Firefox). Otherwise the cover downloads instead and a visible status explains the fallback. Pollinations URL covers always take the download/new-tab path.
- **No auth, rate limiting, persistence, or history.** It is a stateless public demo: anyone can call the API, and Groq free-tier limits (8,000 tokens/minute) and any Gemini/Pollinations usage apply to the owner's accounts.
- **Request limits:** topic is capped at 160 characters and the JSON body at 2048 UTF-8 bytes.
