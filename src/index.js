const TEXT_MODEL = "@cf/openai/gpt-oss-20b";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

const MAX_TOPIC_LENGTH = 160;
const MAX_BODY_BYTES = 2048;
const KINDS = ["song", "film"];

const TITLE_COUNT = 5;
const MIN_DESCRIPTION_WORDS = 80;
const MAX_DESCRIPTION_WORDS = 120;
const MIN_HASHTAGS = 10;
const MAX_HASHTAGS = 15;

// Whole-request budget, kept under the 15s acceptance limit to leave room for network overhead.
const GENERATION_BUDGET_MS = 13500;

const IMAGE_STEPS = 4;

const SYSTEM_PROMPT =
  "You write YouTube release kits for an independent AI film and music studio. You reply with one strict JSON object and nothing else: no markdown, no code fences, no commentary. Keep internal reasoning brief.";

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// `task` is a thunk so the model call is only dispatched after the budget check; once the
// deadline has passed no call is made. Promise.race subscribes to both sides, so a late
// rejection from an in-flight call after a timeout stays handled.
function withDeadline(task, deadline, code) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(failure(code, "Generation budget exhausted."));
  let call;
  try {
    call = Promise.resolve(task());
  } catch (err) {
    return Promise.reject(err);
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(failure(code, "Generation deadline exceeded.")), remaining);
  });
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

function isJsonContentType(header) {
  return typeof header === "string" && header.split(";")[0].trim().toLowerCase() === "application/json";
}

function validateInput(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object with "topic" and "kind".' };
  }
  const { topic, kind } = body;
  if (typeof topic !== "string") return { error: "topic must be a string." };
  const cleanTopic = topic.replace(/\s+/g, " ").trim();
  if (!cleanTopic) return { error: "topic is required and cannot be empty." };
  if (cleanTopic.length > MAX_TOPIC_LENGTH) {
    return { error: `topic must be ${MAX_TOPIC_LENGTH} characters or fewer.` };
  }
  if (!KINDS.includes(kind)) return { error: 'kind must be "song" or "film".' };
  return { topic: cleanTopic, kind };
}

function buildTextMessages(topic, kind) {
  const framing =
    kind === "song"
      ? "a song release: write for listeners and mention the song, its mood, and its sound"
      : "a film release: write for viewers and mention the film, its story, and its mood";
  const user = `Write a YouTube release kit for a ${kind} about: "${topic}".

Return ONLY a JSON object in exactly this shape:
{"titles":["title 1","title 2","title 3","title 4","title 5"],"description":"...","hashtags":["#tag1","#tag2"]}

Rules:
- titles: exactly 5 YouTube titles, each 30-80 characters, distinct angles, no numbering, no emojis.
- description: one plain paragraph of 90-110 words (strictly within 80-120 words), no hashtags, no emojis, no line breaks, no invented credits, no real people's names or brands.
- hashtags: exactly 12 unique hashtags (strictly within 10-15), each starting with #, no spaces, lowercase letters and digits only.
- This is ${framing}.
- Output only the JSON object.`;
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: user },
  ];
}

function buildImagePrompt(topic, kind) {
  const subject =
    kind === "song"
      ? `Cinematic album cover artwork for a song about ${topic}. One striking scene with a clear focal subject, moody studio lighting, rich cinematic color grade, shallow depth of field, subtle film grain, square cover composition.`
      : `Cinematic film key art for a film about ${topic}. One striking scene with a clear focal subject, dramatic lighting, atmospheric depth, rich cinematic color grade, subtle film grain, square cover composition.`;
  return `${subject} Textless image: no lettering, no words, no typography, no captions, no signs, no logos, no watermark.`;
}

function extractAssistantText(result) {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  if (typeof result.output_text === "string") return result.output_text;

  const choice = Array.isArray(result.choices) ? result.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : undefined;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }

  if (Array.isArray(result.output)) {
    const texts = [];
    for (const item of result.output) {
      if (!item || item.type !== "message" || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (part && typeof part.text === "string") texts.push(part.text);
      }
    }
    if (texts.length) return texts.join("");
  }
  if (typeof result.response === "string") return result.response;
  return "";
}

function extractJsonObject(text) {
  if (typeof text !== "string") return null;
  let trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) trimmed = fenced[1].trim();

  const candidates = [trimmed];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) candidates.push(trimmed.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function normalizeTitle(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:\d+[.)\]]|[-*\u2022])\s+/, "")
    .replace(/^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/g, "")
    .trim();
}

function validateKit(data) {
  const problems = [];

  const titles = [];
  if (!Array.isArray(data.titles)) {
    problems.push(`titles must be an array of exactly ${TITLE_COUNT} strings`);
  } else {
    if (data.titles.length !== TITLE_COUNT) {
      problems.push(`titles must contain exactly ${TITLE_COUNT} items (got ${data.titles.length})`);
    }
    for (const raw of data.titles) {
      const title = normalizeTitle(raw);
      if (!title) {
        problems.push("every title must be a nonempty string");
        break;
      }
      if (title.length > 120) {
        problems.push(`every title must be 120 characters or fewer (one was ${title.length})`);
        break;
      }
      titles.push(title);
    }
  }

  let description = "";
  if (typeof data.description !== "string") {
    problems.push("description must be a string");
  } else {
    description = data.description.replace(/\s+/g, " ").trim();
    const words = description ? description.split(" ").length : 0;
    if (words < MIN_DESCRIPTION_WORDS || words > MAX_DESCRIPTION_WORDS) {
      problems.push(`description must be ${MIN_DESCRIPTION_WORDS}-${MAX_DESCRIPTION_WORDS} words (got ${words})`);
    }
  }

  const hashtags = [];
  if (!Array.isArray(data.hashtags)) {
    problems.push(`hashtags must be an array of ${MIN_HASHTAGS}-${MAX_HASHTAGS} strings`);
  } else {
    const seen = new Set();
    let badEntry = false;
    for (const raw of data.hashtags) {
      if (typeof raw !== "string") {
        badEntry = true;
        continue;
      }
      const cleaned = raw.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
      if (!cleaned) {
        badEntry = true;
        continue;
      }
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      hashtags.push(`#${cleaned}`);
    }
    if (badEntry) problems.push("every hashtag must be a nonempty tag such as #filmmaking");
    if (hashtags.length < MIN_HASHTAGS || hashtags.length > MAX_HASHTAGS) {
      problems.push(`hashtags must contain ${MIN_HASHTAGS}-${MAX_HASHTAGS} unique tags (got ${hashtags.length})`);
    }
  }

  if (problems.length) return { ok: false, problems };
  return { ok: true, kit: { titles, description, hashtags } };
}

async function generateText(env, topic, kind, deadline) {
  const baseMessages = buildTextMessages(topic, kind);
  let priorOutput = "";
  let problem = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    const messages =
      attempt === 0
        ? baseMessages
        : [
            ...baseMessages,
            { role: "assistant", content: priorOutput || "(empty reply)" },
            {
              role: "user",
              content: `Your previous reply was rejected: ${problem}. Reply again with ONLY the corrected JSON object in the same shape: exactly ${TITLE_COUNT} nonempty titles, a description of ${MIN_DESCRIPTION_WORDS}-${MAX_DESCRIPTION_WORDS} words, and ${MIN_HASHTAGS}-${MAX_HASHTAGS} unique hashtags each starting with #. No markdown, no commentary.`,
            },
          ];

    let result;
    try {
      // gpt-oss on Workers AI accepts and returns the Responses API shape; reasoning effort is
      // only honoured in this shape (the chat-style `messages` input ignores it and burns the budget).
      result = await withDeadline(
        () =>
          env.AI.run(TEXT_MODEL, {
            input: messages,
            temperature: 1.0,
            max_output_tokens: 2560,
            reasoning: { effort: "low" },
          }),
        deadline,
        "timeout",
      );
    } catch (err) {
      if (err && err.code === "timeout") throw err;
      console.error("Text model call failed:", err && err.message ? err.message : err);
      throw failure("text", "Text model call failed.");
    }

    const raw = extractAssistantText(result).trim();
    priorOutput = raw;

    const parsed = extractJsonObject(raw);
    if (!parsed) {
      problem = raw ? "reply was not a valid JSON object" : "reply was empty";
      continue;
    }

    const check = validateKit(parsed);
    if (check.ok) return check.kit;
    problem = check.problems.join("; ");
  }

  console.error("Text model output failed validation after repair attempt:", problem);
  throw failure("text", "Text model output failed validation.");
}

function sniffImageMime(base64) {
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("UklGR")) return "image/webp";
  return "image/jpeg";
}

async function generateImage(env, topic, kind, deadline) {
  const prompt = buildImagePrompt(topic, kind);

  for (let attempt = 0; attempt < 2; attempt++) {
    let result;
    try {
      result = await withDeadline(() => env.AI.run(IMAGE_MODEL, { prompt, steps: IMAGE_STEPS }), deadline, "timeout");
    } catch (err) {
      if (err && err.code === "timeout") throw err;
      console.error("Image model call failed:", err && err.message ? err.message : err);
      continue;
    }

    const rawImage = result && typeof result.image === "string" ? result.image.trim() : "";
    const base64 = rawImage.replace(/^data:image\/[a-z+.-]+;base64,/i, "");
    if (base64.length > 1000 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      return { base64, mimeType: sniffImageMime(base64) };
    }
    console.error("Image model returned unusable image data.");
  }

  throw failure("image", "Image generation failed.");
}

async function timed(label, promise) {
  const startedAt = Date.now();
  try {
    const value = await promise;
    console.log(`${label} finished in ${Date.now() - startedAt}ms`);
    return value;
  } catch (err) {
    console.error(`${label} failed after ${Date.now() - startedAt}ms: ${err && err.message ? err.message : err}`);
    throw err;
  }
}

async function handleGenerate(request, env) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405, { allow: "POST" });
  }
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return jsonResponse(
      { error: 'Content-Type must be application/json (for example "application/json; charset=utf-8").' },
      415,
    );
  }

  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: `Request body must be ${MAX_BODY_BYTES} bytes or fewer.` }, 400);
  }
  const rawBody = await request.text().catch(() => "");
  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return jsonResponse({ error: `Request body must be ${MAX_BODY_BYTES} bytes or fewer.` }, 400);
  }
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }

  const input = validateInput(body);
  if (input.error) return jsonResponse({ error: input.error }, 400);

  const { topic, kind } = input;
  const deadline = Date.now() + GENERATION_BUDGET_MS;

  const [textResult, imageResult] = await Promise.allSettled([
    timed("text", generateText(env, topic, kind, deadline)),
    timed("image", generateImage(env, topic, kind, deadline)),
  ]);

  if (textResult.status === "rejected" || imageResult.status === "rejected") {
    const errors = [textResult, imageResult].filter((r) => r.status === "rejected").map((r) => r.reason);
    const timedOut = errors.some((e) => e && e.code === "timeout");
    const textFailed = errors.some((e) => e && e.code === "text");
    const imageFailed = errors.some((e) => e && e.code === "image");
    console.error(
      "generate failed:",
      errors.map((e) => (e && e.message) || String(e)).join(" | "),
    );
    if (timedOut) {
      return jsonResponse({ error: "Generation took longer than expected and was stopped. Please try again." }, 504);
    }
    if (textFailed && imageFailed) {
      return jsonResponse({ error: "Both the text model and the cover image model failed. Please try again." }, 502);
    }
    if (textFailed) {
      return jsonResponse({ error: "The text model couldn't produce a valid release kit. Please try again." }, 502);
    }
    return jsonResponse({ error: "The cover image couldn't be generated. Please try again." }, 502);
  }

  const kit = textResult.value;
  const image = imageResult.value;
  return jsonResponse({
    topic,
    kind,
    titles: kit.titles,
    description: kit.description,
    hashtags: kit.hashtags,
    image,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/generate") {
      try {
        return await handleGenerate(request, env);
      } catch (err) {
        console.error("Unhandled generate error:", err && err.message ? err.message : err);
        return jsonResponse({ error: "Something went wrong while generating. Please try again." }, 500);
      }
    }
    if (url.pathname.startsWith("/api/")) return jsonResponse({ error: "Not found." }, 404);
    return env.ASSETS.fetch(request);
  },
};
