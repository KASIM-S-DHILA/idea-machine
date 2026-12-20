(() => {
  "use strict";

  const form = document.getElementById("kit-form");
  const topicInput = document.getElementById("topic");
  const topicCounter = document.getElementById("topic-counter");
  const generateBtn = document.getElementById("generate");
  const generateLabel = generateBtn.querySelector(".generate-label");
  const errorBox = document.getElementById("error");
  const errorText = document.getElementById("error-text");

  const resultsEl = document.getElementById("results");
  const resultsMeta = document.getElementById("results-meta");
  const resultsTitle = document.getElementById("results-title");
  const resultsTopic = document.getElementById("results-topic");
  const coverImg = document.getElementById("cover-img");
  const coverMeta = document.getElementById("cover-meta");
  const titlesList = document.getElementById("titles-list");
  const titlesCount = document.getElementById("titles-count");
  const descriptionText = document.getElementById("description-text");
  const descriptionCount = document.getElementById("description-count");
  const hashtagsList = document.getElementById("hashtags-list");
  const hashtagsCount = document.getElementById("hashtags-count");

  const MAX_TOPIC_LENGTH = 160;
  const FEEDBACK_MS = 3200;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const scrollBehavior = () => (reduceMotion.matches ? "auto" : "smooth");

  let currentKit = null;
  let loading = false;

  const copyControls = [];

  function setupCopy(buttonId, statusId) {
    const button = document.getElementById(buttonId);
    const status = document.getElementById(statusId);
    const label = button.querySelector(".copy-label");
    const control = { button, status, label, defaultLabel: label.textContent, timer: null };
    copyControls.push(control);
    return control;
  }

  const copyTitles = setupCopy("copy-titles", "copy-titles-status");
  const copyDescription = setupCopy("copy-description", "copy-description-status");
  const copyHashtags = setupCopy("copy-hashtags", "copy-hashtags-status");
  const copyCover = setupCopy("copy-cover", "copy-cover-status");

  function flashCopy(control, { state, label, message, tone }) {
    clearTimeout(control.timer);
    control.button.classList.toggle("is-copied", state === "copied");
    control.button.classList.toggle("is-fallback", state === "fallback");
    control.label.textContent = label;
    control.status.textContent = message;
    control.status.dataset.tone = tone;
    control.timer = setTimeout(() => {
      control.button.classList.remove("is-copied", "is-fallback");
      control.label.textContent = control.defaultLabel;
      control.status.textContent = "";
      delete control.status.dataset.tone;
    }, FEEDBACK_MS);
  }

  function resetCopyStates() {
    for (const control of copyControls) {
      clearTimeout(control.timer);
      control.button.classList.remove("is-copied", "is-fallback");
      control.label.textContent = control.defaultLabel;
      control.status.textContent = "";
      delete control.status.dataset.tone;
    }
  }

  function updateCounter() {
    topicCounter.textContent = `${topicInput.value.length} / ${MAX_TOPIC_LENGTH}`;
  }
  topicInput.addEventListener("input", updateCounter);
  updateCounter();

  function showError(message) {
    errorText.textContent = message;
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.hidden = true;
    errorText.textContent = "";
  }

  function setLoading(isLoading) {
    loading = isLoading;
    generateBtn.disabled = isLoading;
    generateBtn.classList.toggle("is-loading", isLoading);
    generateLabel.textContent = isLoading ? "Generating your kit…" : "Generate release kit";
    resultsEl.setAttribute("aria-busy", isLoading ? "true" : "false");
  }

  function isValidPayload(payload) {
    return (
      !!payload &&
      typeof payload === "object" &&
      typeof payload.topic === "string" &&
      (payload.kind === "song" || payload.kind === "film") &&
      Array.isArray(payload.titles) &&
      payload.titles.length === 5 &&
      payload.titles.every((title) => typeof title === "string" && title.trim().length > 0) &&
      typeof payload.description === "string" &&
      payload.description.trim().length > 0 &&
      Array.isArray(payload.hashtags) &&
      payload.hashtags.length >= 10 &&
      payload.hashtags.length <= 15 &&
      payload.hashtags.every((tag) => typeof tag === "string" && tag.startsWith("#")) &&
      !!payload.image &&
      typeof payload.image.base64 === "string" &&
      payload.image.base64.length > 0 &&
      typeof payload.image.mimeType === "string" &&
      payload.image.mimeType.startsWith("image/")
    );
  }

  function renderKit(kit, elapsedSeconds) {
    const kindName = kit.kind === "film" ? "Film" : "Song";
    const words = kit.description.trim().split(/\s+/).filter(Boolean).length;

    resultsMeta.textContent = `${kindName} kit · built in ${elapsedSeconds.toFixed(1)}s`;
    resultsTopic.textContent = `“${kit.topic}”`;

    coverMeta.textContent = "";
    coverImg.alt = `Generated cover art for the ${kit.kind} “${kit.topic}”`;
    coverImg.src = `data:${kit.image.mimeType};base64,${kit.image.base64}`;

    titlesList.replaceChildren(
      ...kit.titles.map((title, index) => {
        const item = document.createElement("li");
        const number = document.createElement("span");
        number.className = "title-num";
        number.setAttribute("aria-hidden", "true");
        number.textContent = String(index + 1).padStart(2, "0");
        const text = document.createElement("span");
        text.className = "title-text";
        text.textContent = title;
        item.append(number, text);
        return item;
      }),
    );
    titlesCount.textContent = `${kit.titles.length} titles`;

    descriptionText.textContent = kit.description;
    descriptionCount.textContent = `${words} words`;

    hashtagsList.replaceChildren(
      ...kit.hashtags.map((tag) => {
        const item = document.createElement("li");
        item.textContent = tag;
        return item;
      }),
    );
    hashtagsCount.textContent = `${kit.hashtags.length} hashtags`;

    resetCopyStates();
    resultsEl.hidden = false;
    resultsEl.classList.remove("is-fresh");
    void resultsEl.offsetWidth;
    resultsEl.classList.add("is-fresh");

    resultsTitle.focus({ preventScroll: true });
    resultsEl.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }

  coverImg.addEventListener("load", () => {
    if (coverImg.naturalWidth && coverImg.naturalHeight) {
      coverMeta.textContent = `${coverImg.naturalWidth}×${coverImg.naturalHeight}`;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loading) return;

    const topic = topicInput.value.replace(/\s+/g, " ").trim();
    if (!topic) {
      showError("Add a topic before generating — for example: a lighthouse keeper who talks to satellites.");
      topicInput.focus();
      return;
    }
    if (topic.length > MAX_TOPIC_LENGTH) {
      showError(`Keep the topic to ${MAX_TOPIC_LENGTH} characters or fewer.`);
      topicInput.focus();
      return;
    }
    const kind = form.elements.kind.value === "film" ? "film" : "song";

    clearError();
    setLoading(true);
    const startedAt = performance.now();

    try {
      let response;
      try {
        response = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ topic, kind }),
          cache: "no-store",
        });
      } catch {
        throw new Error("Network error — check your connection and try again.");
      }

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const message =
          payload && typeof payload.error === "string" && payload.error.trim()
            ? payload.error.trim()
            : `Generation failed (HTTP ${response.status}). Please try again.`;
        throw new Error(message);
      }

      if (!isValidPayload(payload)) {
        throw new Error("The server returned an incomplete kit. Please try generating again.");
      }

      const elapsedSeconds = (performance.now() - startedAt) / 1000;
      currentKit = payload;
      renderKit(payload, elapsedSeconds);
    } catch (err) {
      showError(err && err.message ? err.message : "Generation failed. Please try again.");
    } finally {
      setLoading(false);
    }
  });

  /* ---------- Copy actions ---------- */

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // fall through to the legacy path
      }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
    return copied;
  }

  async function handleTextCopy(control, text, successMessage) {
    if (!currentKit) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      flashCopy(control, { state: "copied", label: "Copied", message: successMessage, tone: "ok" });
    } else {
      flashCopy(control, {
        state: "idle",
        label: control.defaultLabel,
        message: "Couldn't copy automatically — select the text and copy it manually.",
        tone: "error",
      });
    }
  }

  copyTitles.button.addEventListener("click", () => {
    if (!currentKit) return;
    handleTextCopy(copyTitles, currentKit.titles.join("\n"), `Copied all ${currentKit.titles.length} titles to clipboard.`);
  });

  copyDescription.button.addEventListener("click", () => {
    if (!currentKit) return;
    handleTextCopy(copyDescription, currentKit.description, "Description copied to clipboard.");
  });

  copyHashtags.button.addEventListener("click", () => {
    if (!currentKit) return;
    handleTextCopy(copyHashtags, currentKit.hashtags.join(" "), `Copied ${currentKit.hashtags.length} hashtags to clipboard.`);
  });

  function base64ToBlob(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeType });
  }

  function renderPngBlob(img) {
    const width = img.naturalWidth || 1024;
    const height = img.naturalHeight || 1024;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed."))), "image/png");
    });
  }

  function coverFilename(kit) {
    const slug = kit.topic
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32)
      .replace(/-+$/g, "");
    const extension = kit.image.mimeType === "image/png" ? "png" : kit.image.mimeType === "image/webp" ? "webp" : "jpg";
    return `idea-machine-${kit.kind}-${slug || "cover"}.${extension}`;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  copyCover.button.addEventListener("click", async () => {
    if (!currentKit) return;
    const { base64, mimeType } = currentKit.image;
    const canWriteImage = !!(
      window.isSecureContext &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === "function" &&
      typeof window.ClipboardItem === "function"
    );

    if (canWriteImage) {
      try {
        // Chromium takes a Blob synchronously; Safari needs a promise to keep the click gesture.
        let item;
        try {
          item = new ClipboardItem({ "image/png": renderPngBlob(coverImg) });
        } catch {
          item = new ClipboardItem({ "image/png": await renderPngBlob(coverImg) });
        }
        await navigator.clipboard.write([item]);
        flashCopy(copyCover, { state: "copied", label: "Copied", message: "Cover image copied to clipboard as PNG.", tone: "ok" });
        return;
      } catch {
        // fall through to the download fallback
      }
    }

    try {
      downloadBlob(base64ToBlob(base64, mimeType), coverFilename(currentKit));
      flashCopy(copyCover, {
        state: "fallback",
        label: "Downloaded",
        message: "Image copy isn't available here, so the cover was downloaded instead.",
        tone: "warn",
      });
    } catch {
      flashCopy(copyCover, {
        state: "idle",
        label: copyCover.defaultLabel,
        message: "Couldn't copy or download the cover — long-press or right-click the image to save it.",
        tone: "error",
      });
    }
  });
})();
