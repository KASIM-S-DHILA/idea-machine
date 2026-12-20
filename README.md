# Idea Machine

Turn one topic into a complete YouTube release kit for an AI film and music studio: five titles, one 80–120 word description, 10–15 hashtags, and a generated cover image — in a single pass.

- **Live app:** https://idea-machine.kasimdhila80.workers.dev
- **Repository:** https://github.com/KASIM-S-DHILA/idea-machine

## What it does

- Single page, plain HTML/CSS/JS (no framework, no build step) served as Cloudflare Workers static assets.
- One topic input, one kind control (`Song` / `Film`), one primary **Generate release kit** button; results appear below.
- The Worker calls two Workers AI models **in parallel** through the `AI` binding (`env.AI`) — no API keys, no secrets, no `.dev.vars`.
- Each result section (titles, description, hashtags, cover) has a one-tap copy button with visible feedback and a live status message. The cover is copied to the clipboard as PNG where the browser supports it; otherwise it is downloaded as a file and the status says so.
- Failed requests show a readable inline error, keep any previous results on screen, and always restore the Generate button.
- Mobile-first layout, verified without horizontal overflow at 320 px and 390 px wide and at 1280 px desktop.

## Models and parameters

| Role | Model ID | Parameters |
| --- | --- | --- |
| Text | `@cf/openai/gpt-oss-20b` | Workers AI Responses API input (`input`: system + user messages), `reasoning: { effort: "low" }`, `temperature: 1.0`, `max_output_tokens: 2560`, no seed |
| Image | `@cf/black-forest-labs/flux-1-schnell` | `prompt` (kind-specific, explicitly textless), `steps: 4`, no seed; returns 1024×1024 JPEG base64 |

Notes on tuning:

- `gpt-oss-20b` is called with the Responses API shape (`input`, `max_output_tokens`, `reasoning.effort`). Probing showed the chat-style `messages` input ignored `reasoning.effort` and often spent the whole token budget on reasoning. The system prompt also asks for brief internal reasoning to keep latency down.
- `flux-1-schnell` on this binding accepts only `prompt` and `steps` — extra properties such as `seed`, `width`, and `height` are rejected by the model schema (`Additional or unevaluated properties '/seed' ... not allowed`). Its default output is 1024×1024, and unseeded calls return a different image each time (verified live).
- No seeds are passed to either model and no responses are cached (`Cache-Control: no-store`), so generating twice with the same topic and kind produces a different kit.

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
- `POST /api/generate` validates the request, then runs text and image generation concurrently (`Promise.allSettled`) against a shared 13.5 s deadline, leaving headroom inside the 15 s target for network overhead.
- **Text pipeline:** ask for strict JSON (no markdown/commentary) → extract and `JSON.parse` → validate and normalize → if parsing or validation fails, retry **once** with a repair message containing the problem(s) and the prior assistant output → if it still fails, return a sanitized `502`.
- **Validation rules (server-side, never silently relaxed):**
  - `titles`: array of exactly 5 nonempty strings (whitespace collapsed; leading numbering and wrapping quotes stripped; each ≤ 120 characters).
  - `description`: string, 80–120 words after whitespace normalization.
  - `hashtags`: 10–15 unique tags (case-insensitive); trimmed, leading `#` enforced, characters restricted to letters/digits/underscore, duplicates dropped before counting.
  - `image`: nonempty base64 string (validated against the base64 alphabet, data-URI prefix stripped if present) plus a sniffed `mimeType` (`image/jpeg`, `image/png`, or `image/webp`). Image generation is retried once on a failed or unusable response.
- **Latency guard:** every model call is bounded by the shared deadline; the deadline is checked *before* each call (initial or retry) is dispatched, so an exhausted budget never starts a new model call and returns `504` with a readable message instead of hanging.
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
    "base64": "/9j/4AAQSkZJRgABAQ...",
    "mimeType": "image/jpeg"
  }
}
```

`image.base64` is raw base64 (no data-URI prefix) and is rendered in the page as `data:<mimeType>;base64,<base64>`. The cover is 1024×1024.

Errors — all return JSON `{ "error": "<readable message>" }` with no stack traces or upstream details (technical details go to Worker logs only):

| Status | When |
| --- | --- |
| `400` | Body larger than 2048 UTF-8 bytes, invalid JSON, body not an object, `topic` missing/not a string/empty/over 160 characters, or `kind` not `"song"`/`"film"` |
| `404` | Unknown path under `/api/*` |
| `405` | Method other than `POST` on `/api/generate` (includes `Allow: POST`) |
| `415` | `POST /api/generate` without `Content-Type: application/json` (an optional charset parameter is allowed) |
| `502` | Text model call/validation failed after the single repair retry, image model failed after its retry, or both failed |
| `504` | Generation exceeded the 13.5 s internal deadline |
| `500` | Unexpected Worker error |

## Local development and deployment

Prerequisites: Node.js 22.19+ (the minimum required by the locked Wrangler 4.176.0, also declared in `package.json` `engines`), a Cloudflare account with Workers and Workers AI enabled, and Wrangler authenticated (`npx wrangler login`). No API tokens, keys, secrets, or `.dev.vars` file are required — the Worker only uses the `AI` binding declared in `wrangler.jsonc`.

```bash
npm install
npm run dev      # wrangler dev → http://localhost:8787 (AI binding calls are remote)
npm run deploy   # wrangler deploy → publishes the Worker and static assets
```

Wrangler login state lives outside the repository (`~/.config/.wrangler/`), and `.wrangler/`, `node_modules/`, `.dev.vars*`, and `.env*` are git-ignored.

## Known limitations

- **Latency varies with model reasoning length.** Typical live requests complete in roughly 2–6 s, but `gpt-oss-20b` occasionally reasons longer; if a call or its repair retry would cross the 13.5 s guard, the API returns a readable `504` and the button is restored so the user can try again.
- **Model quality is not editorial.** Structure, counts, and word range are enforced; wording, invented details, or odd hashtags come from the model as-is.
- **Cover text is best-effort.** The image prompt asks for textless art, but `flux-1-schnell` can still render incidental signage or lettering.
- **Image size and seed are not configurable on this binding.** 1024×1024 is the model's fixed default output here and randomness comes from calling it unseeded.
- **Clipboard image copy depends on the browser.** It needs HTTPS, `navigator.clipboard.write`, and `ClipboardItem` (current Chrome, Edge, Safari, Firefox). Otherwise the cover downloads instead and a visible status explains the fallback.
- **No auth, rate limiting, persistence, or history.** It is a stateless public demo: anyone can call the API and Workers AI usage is billed to the Worker owner.
- **Request limits:** topic is capped at 160 characters and the JSON body at 2048 UTF-8 bytes.
