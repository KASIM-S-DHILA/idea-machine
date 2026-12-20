# Idea Machine

Turn one topic into a complete YouTube release kit for an AI film and music studio: five titles, one 80–120 word description, 10–15 hashtags, and a generated cover image — in a single pass.

- **Live app:** https://idea-machine.kasimdhila80.workers.dev
- **Repository:** https://github.com/KASIM-S-DHILA/idea-machine

## What it does

- Single page, plain HTML/CSS/JS (no framework, no build step) served as Cloudflare Workers static assets.
- One topic input, one kind control (`Song` / `Film`), one primary **Generate release kit** button; results appear below.
- The Worker runs two ordered provider chains, in parallel with each other. **Text:** Workers AI (`@cf/openai/gpt-oss-20b` via the `AI` binding) → Groq `qwen/qwen3.8-27b` → Groq `openai/gpt-oss-20b`. **Cover art:** Workers AI `@cf/black-forest-labs/flux-1-schnell` → Gemini `gemini-nano-banana-3` → a keyless Pollinations image URL the browser loads directly. The first link that produces a valid result wins. A whole-stage image failure never fails the request: the kit is returned without a cover and the cover panel is hidden.
- Each result section (titles, description, hashtags, cover) has a one-tap copy button with visible feedback and a live status message. The cover is copied to the clipboard as PNG where the browser supports it; otherwise it is downloaded as a file and the status says so. For a Pollinations URL cover, **Copy image** downloads the image, or opens it in a new tab if the fetch is blocked.
- Failed requests show a readable inline error, keep any previous results on screen, and always restore the Generate button.
- Mobile-first layout, verified without horizontal overflow at 320 px and 390 px wide and at 1280 px desktop.

## Models and parameters

### Text chain (in order; first valid kit wins)

| # | Provider | Model ID | Parameters |
| --- | --- | --- | --- |
| 1 | Workers AI (`env.AI` binding) | `@cf/openai/gpt-oss-20b` | Responses API shape: `input` (system + user messages), `temperature: 1.0`, `max_output_tokens: 2560`, `reasoning: { effort: "low" }` |
| 2 | Groq (OpenAI-compatible) | `qwen/qwen3.8-27b` | `POST https://api.groq.com/openai/v1/chat/completions` (Bearer `GROQ_API_KEY`), `temperature: 1.0`, `max_completion_tokens: 1100` |
| 3 | Groq (OpenAI-compatible) | `openai/gpt-oss-20b` | same endpoint and parameters, plus `reasoning_effort: "low"` |

### Image chain (in order)

| # | Provider | Model / URL | Parameters |
| --- | --- | --- | --- |
| 1 | Workers AI (`env.AI` binding) | `@cf/black-forest-labs/flux-1-schnell` | `prompt` (kind-specific, explicitly textless), `steps: 4`, no seed; returns 1024×1024 JPEG base64 |
| 2 | Google Gemini | `gemini-nano-banana-3` | `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent` (`x-goog-api-key`), `contents` + `generationConfig.responseModalities: ["TEXT","IMAGE"]` + `imageConfig.aspectRatio: "1:1"`; first non-thought `inlineData` part |
| 3 | Pollinations (keyless) | `https://image.pollinations.ai/prompt/{encoded prompt}?width=768&height=768&nologo=true&seed={random}` | loaded by the browser directly as the cover `<img src>` |

Notes on tuning:

- **One provider at a time, at most two calls each.** The chain moves to the next provider when a call errors or when that provider's single repair retry still produces invalid JSON. A provider is never retried more than once (initial call + at most one repair retry).
- **Groq free tier is 8,000 tokens per minute.** Groq calls are strictly sequential (one in flight, repair only after the first call resolves) and `max_completion_tokens` is capped at 1,100. `qwen/qwen3.8-27b` defaults to `reasoning_effort: none`; the `openai/gpt-oss-20b` link sends `reasoning_effort: "low"` so its default medium reasoning does not spend the 1,100-token cap before any content.
- **Workers AI free daily allocation can run out.** When the Workers AI quota is exhausted (resets at 00:00 UTC), both Workers AI links fail fast and the chains proceed to Groq and Pollinations — expected runtime behavior, not a bug.
- **The Gemini model ID was not guessed.** `GET https://generativelanguage.googleapis.com/v1beta/models` was called with the key on 2026-12-20 and the newest image-capable entry that lists `generateContent` (`models/gemini-nano-banana-3`, Nano Banana 3) was hardcoded. On this key's free tier every Gemini image model has zero quota (`HTTP 429`, `limit: 0`), so the image chain drops to the Pollinations URL until billing is enabled.
- The image chain advances on any failure — missing key, HTTP error/429, blocked prompt, unusable data, or the deadline. The Pollinations link is a URL only (no server-side fetch, no key, no retry).
- No seeds are passed to text models, the Pollinations URL gets a random `seed`, and no responses are cached (`Cache-Control: no-store`), so generating twice with the same topic and kind produces a different kit.
- The Worker logs which link served each stage (`text served by …`, `image served by …`).

## Architecture

```
idea-machine/
├── public/             Static assets (Workers static assets binding)
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   └── favicon.svg
├── src/index.js        Worker: POST /api/generate + asset fallback
├── wrangler.jsonc      Worker config: assets, run_worker_first for /api/*, AI binding
├── package.json        dev/deploy scripts (Wrangler as devDependency)
├── package-lock.json
├── .gitignore
└── README.md
```

- Requests to `/api/*` run the Worker first; everything else is served directly from `public/`.
- `POST /api/generate` validates the request, then runs the text chain and the image chain concurrently (`Promise.allSettled`) against a shared 13.5 s deadline, leaving headroom inside the 15 s target for network overhead. Inside each chain, links run strictly one at a time.
- **Text chain pipeline:** for each provider in order — ask for strict JSON (no markdown/commentary) → extract and `JSON.parse` → validate and normalize → if parsing or validation fails, retry **once** with a repair message containing the problem(s) and the prior assistant output → if the call errors, or the repair still fails, move to the next provider → if all three fail, return a sanitized `502` (or `504` when the shared deadline ran out).
- **Image chain pipeline:** Workers AI flux → Gemini `generateContent` → keyless Pollinations URL. Any error or timeout moves to the next link; if the whole stage fails, the request still returns `200` with the text kit and `"image": null`.
- **Validation rules (server-side, never silently relaxed):**
  - `titles`: array of exactly 5 nonempty strings (whitespace collapsed; leading numbering and wrapping quotes stripped; each ≤ 120 characters).
  - `description`: string, 80–120 words after whitespace normalization.
  - `hashtags`: 10–15 unique tags (case-insensitive); trimmed, leading `#` enforced, characters restricted to letters/digits/underscore, duplicates dropped before counting.
  - `image`: `{ base64, mimeType }` (nonempty base64 validated against the base64 alphabet plus a supported `mimeType` — `image/jpeg`, `image/png`, or `image/webp`, sniffed when the provider omits it), or `{ url }` (must be an `https://image.pollinations.ai/prompt/...` URL), or `null` when the whole image stage failed.
- **Latency guard:** every model call is bounded by the shared deadline; the deadline is checked *before* each call is dispatched, so an exhausted budget never starts a new model call. A text timeout returns `504` with a readable message; image links that time out simply fall through to the Pollinations URL.
- **Client check:** the page re-applies the same validation rules to any `200` payload before rendering; a malformed payload shows an inline error and leaves previous results untouched. A `null` image hides the cover panel and still renders the rest of the kit.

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

`image` is one of three shapes:

- `{ "base64": "<raw base64>", "mimeType": "image/jpeg" }` — Workers AI flux (1024×1024) or a Gemini cover (1:1, default 1K), rendered in the page as `data:<mimeType>;base64,<base64>`. The base64 has no data-URI prefix.
- `{ "url": "https://image.pollinations.ai/prompt/...?width=768&height=768&nologo=true&seed=..." }` — the keyless Pollinations fallback; the browser loads it directly as the cover `<img src>` (768×768).
- `null` — the whole image stage failed; the text kit is still returned.

Errors — all return JSON `{ "error": "<readable message>" }` with no stack traces or upstream details (technical details go to Worker logs only):

| Status | When |
| --- | --- |
| `400` | Body larger than 2048 UTF-8 bytes, invalid JSON, body not an object, `topic` missing/not a string/empty/over 160 characters, or `kind` not `"song"`/`"film"` |
| `404` | Unknown path under `/api/*` |
| `405` | Method other than `POST` on `/api/generate` (includes `Allow: POST`) |
| `415` | `POST /api/generate` without `Content-Type: application/json` (an optional charset parameter is allowed) |
| `502` | All three text providers failed (call error, or invalid output after the single repair retry) |
| `504` | Generation exceeded the 13.5 s internal deadline (text path) |
| `500` | Unexpected Worker error |

Image-chain failures never produce an error response; the worst case is `"image": null` on a `200`.

## Local development and deployment

Prerequisites: Node.js 22.19+ (the minimum required by the locked Wrangler 4.176.0, also declared in `package.json` `engines`), a Cloudflare account with Workers and Workers AI enabled, Wrangler authenticated (`npx wrangler login`), a Groq API key, and a Google Gemini API key.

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

`wrangler.jsonc` declares the assets, the Workers AI `ai` binding (`env.AI`), and observability. Wrangler login state lives outside the repository (`~/.config/.wrangler/`), and `.wrangler/`, `node_modules/`, `.dev.vars*`, and `.env*` are git-ignored.

## Known limitations

- **Latency varies with model reasoning length.** Typical live requests complete in a few seconds, but a slow text link or its repair retry can cross the 13.5 s guard; the API then returns a readable `504` and the button is restored so the user can try again.
- **Model quality is not editorial.** Structure, counts, and word range are enforced; wording, invented details, or odd hashtags come from the model as-is.
- **Workers AI free daily quota resets at 00:00 UTC.** When it runs out, the Workers AI links error and both chains visibly fall through to Groq / Pollinations; if the Groq links also fail, the request returns `502`.
- **Gemini image generation needs paid quota.** On this project's free tier every Gemini image model returns HTTP 429 (`limit: 0`), so the image chain's third link (Pollinations, 768×768, random seed) is what serves covers today. Enabling billing on the project makes `gemini-nano-banana-3` covers work without a code change.
- **The Pollinations fallback is a third-party URL.** The browser fetches it directly, so its availability and latency depend on `image.pollinations.ai`; a slow or failed load leaves the cover image empty. The keyless endpoint allows about one image per 45 seconds per network — requests inside that window get `HTTP 402 FREE_LIMIT` (the kit itself still succeeds without a visible cover).
- **Cover text is best-effort.** The image prompt asks for textless art, but image models can still render incidental signage or lettering.
- **Image size differs by link.** Workers AI flux returns 1024×1024 JPEG; Gemini is asked for a 1:1 cover (default 1K); the Pollinations fallback URL fixes 768×768 and a random `seed`.
- **Clipboard image copy depends on the browser.** It needs HTTPS, `navigator.clipboard.write`, and `ClipboardItem` (current Chrome, Edge, Safari, Firefox). Otherwise the cover downloads instead and a visible status explains the fallback. Pollinations URL covers always take the download/new-tab path; when no cover was returned the cover panel is hidden.
- **No auth, rate limiting, persistence, or history.** It is a stateless public demo: anyone can call the API, and Workers AI / Groq free-tier limits and any Gemini/Pollinations usage apply to the owner's accounts.
- **Request limits:** topic is capped at 160 characters and the JSON body at 2048 UTF-8 bytes.
