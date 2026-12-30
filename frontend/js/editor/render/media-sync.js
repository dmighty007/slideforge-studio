// Keeping slide media (video, molecule iframes) in sync with the active slide.

function getActiveSlideMediaIndex() {
  if (
    typeof Reveal !== "undefined" &&
    typeof Reveal.getIndices === "function"
  ) {
    const indices = Reveal.getIndices();
    if (Number.isInteger(indices?.h)) return indices.h;
  }
  return currentSlideIndex;
}

// Embeds (HTML, molecules) on slides not opened yet keep their document unbuilt: iframe._sfPendingSrcdoc returns
// it. Builds it into the iframe; false if it was already built.
function loadDeferredIframe(iframe) {
  const build = iframe?._sfPendingSrcdoc;
  if (typeof build !== "function") return false;
  iframe._sfPendingSrcdoc = null;
  iframe.srcdoc = build();
  return true;
}

// The document an embed shows or will show, without building it into the live iframe (the presenter view's copy
// of the next slide needs it).
function deferredIframeSrcdoc(iframe) {
  if (!iframe) return "";
  if (iframe.hasAttribute("srcdoc")) return iframe.getAttribute("srcdoc");
  return typeof iframe._sfPendingSrcdoc === "function" ? iframe._sfPendingSrcdoc() : "";
}

// A rail thumbnail in view shows each molecule as a picture its viewer took. On a slide not opened yet the viewer
// has not loaded, and the thumbnail kept the atom icon: it is loaded for the thumbnail. It reports "drawn", and
// scheduleMoleculeThumbnail takes the picture and redraws the thumbnail.
function loadMoleculeViewersForThumbnail(slide) {
  (slide?.elements || []).forEach((el) => {
    if (el.type !== "molecule" || moleculeThumbnail(el.id)) return;
    const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find((item) => !item.closest("#slide-previews"));
    loadDeferredIframe(node?.querySelector(".molecule-embed-frame"));
  });
}

// The slides shown last, newest first (the one on screen included). Their HTML embeds stay loaded: unloaded the
// moment their slide was left, going back a slide while presenting restarted an interactive embed from scratch.
// Older ones are unloaded, so at most this many embedded documents run at once.
const RECENT_EMBED_SLIDES = 3;
let _recentEmbedSlideIds = [];

function syncActiveSlideMedia() {
  const container = document.getElementById("slides-container");
  if (!container) return;
  const activeIndex = getActiveSlideMediaIndex();
  const activeId = container.children[activeIndex]?.id;
  if (activeId && _recentEmbedSlideIds[0] !== activeId) {
    _recentEmbedSlideIds = [activeId, ..._recentEmbedSlideIds.filter((id) => id !== activeId)].slice(0, RECENT_EMBED_SLIDES);
  }
  const pageActive =
    document.visibilityState !== "hidden" && document.hasFocus();
  Array.from(container.children).forEach((section, index) => {
    const isActive = pageActive && index === activeIndex;
    section.toggleAttribute("data-media-active", isActive);

    // 3D backgrounds: only the slide on screen animates; the others hold a still frame.
    section.querySelectorAll(".slide-background-three").forEach((wrapper) => setThemeMotionActive(wrapper, isActive));

    section.querySelectorAll("video").forEach((video) => {
      const shouldAutoPlay = video.autoplay || video.classList.contains("slide-background-video");
      const becameActive = video.dataset.sfMediaActive !== "true";
      const enabledAutoplay = video.dataset.sfMediaAutoplay !== "true" && shouldAutoPlay;
      video.dataset.sfMediaActive = String(isActive);
      video.dataset.sfMediaAutoplay = String(shouldAutoPlay);
      if (!isActive) {
        if (!video.paused) video.pause();
        return;
      }
      // Repeated resize/focus synchronization must respect a user's pause.
      if (shouldAutoPlay && (becameActive || enabledAutoplay)) video.play().catch(() => {});
    });

    // Sounds: one set to play by itself starts when its slide opens while presenting (never while editing: a
    // slide picked in the editor would start talking), and every sound stops and rewinds when its slide is left.
    const presenting = document.body.classList.contains("play-mode-active");
    section.querySelectorAll("audio.sf-audio__media").forEach((audio) => {
      if (!isActive) {
        if (!audio.paused) audio.pause();
        if (audio.currentTime) audio.currentTime = 0;
        audio.dataset.started = "";
        return;
      }
      if (presenting && audio.dataset.sfAutoplay === "true" && !audio.dataset.started) {
        audio.dataset.started = "true";
        audio.play().catch(() => {});
      }
    });

    // Embeds load and unload with the slide on screen, not with the window's focus: presenting with the presenter
    // view, the speaker's window has it and the audience's does not, and its embeds still have to show.
    const onScreen = index === activeIndex;
    const recent = onScreen || _recentEmbedSlideIds.includes(section.id);
    if (onScreen && typeof loadDeferredCharts === "function") loadDeferredCharts(section);
    section.querySelectorAll("iframe").forEach((iframe) => {
      if (onScreen) loadDeferredIframe(iframe);
      // HTML embeds may run arbitrary timers/WebGL loops. Removing their document
      // suspends that work once their slide is no longer one of the recent ones; reopening reconstructs the saved HTML.
      if (iframe.classList.contains("html-embed-frame") && !recent && iframe.hasAttribute("srcdoc")) {
        const content = iframe.srcdoc;
        iframe.removeAttribute("srcdoc");
        iframe._sfPendingSrcdoc = () => content;
      }
      const src = String(iframe.getAttribute("src") || "");
      const isMolecule = iframe.classList.contains("molecule-embed-frame");
      if (isMolecule) {
        iframe.contentWindow?.postMessage(
          { type: "pptmaker:molecule:lifecycle", active: isActive, presenting, onScreen },
          "*",
        );
        return;
      }
      if (/youtube(?:-nocookie)?\.com\/embed\//i.test(src)) {
        const wasActive = iframe.dataset.mediaWasActive === "true";
        const shouldAutoplay = iframe.dataset.autoplay === "true";
        const command =
          isActive && shouldAutoplay
            ? "playVideo"
            : !isActive && wasActive
              ? "pauseVideo"
              : "";
        iframe.dataset.mediaWasActive = isActive ? "true" : "false";
        if (command && iframe.dataset.mediaLoaded === "true") {
          try {
            iframe.contentWindow?.postMessage(
              JSON.stringify({ event: "command", func: command, args: [] }),
              "https://www.youtube-nocookie.com",
            );
          } catch (_) {}
        }
      } else if (/player\.vimeo\.com\/video\//i.test(src)) {
        const wasActive = iframe.dataset.mediaWasActive === "true";
        const shouldAutoplay = iframe.dataset.autoplay === "true";
        const method =
          isActive && shouldAutoplay
            ? "play"
            : !isActive && wasActive
              ? "pause"
              : "";
        iframe.dataset.mediaWasActive = isActive ? "true" : "false";
        if (method && iframe.dataset.mediaLoaded === "true") {
          iframe.contentWindow?.postMessage({ method }, "*");
        }
      }
    });
  });
}

function setMediaIframePermissions(iframe, value) {
  if (!iframe || /firefox/i.test(navigator.userAgent || "")) return;
  iframe.setAttribute("allow", value);
}

function findMoleculeElementDataById(elementId) {
  if (!elementId) return null;
  for (const slide of state.slides || []) {
    const element = (slide.elements || []).find(
      (item) => item?.id === elementId && item.type === "molecule",
    );
    if (element) return element;
  }
  return null;
}

function updateMoleculeViewStateInState(
  elementId,
  viewState,
  { autosave = false } = {},
) {
  const normalized =
    typeof normalizeMoleculeViewState === "function"
      ? normalizeMoleculeViewState(viewState)
      : null;
  if (!elementId || !normalized) return false;
  const element = findMoleculeElementDataById(elementId);
  if (!element) return false;
  const previous = JSON.stringify(element.moleculeViewState || null);
  const next = JSON.stringify(normalized);
  if (previous === next) return false;
  element.moleculeViewState = normalized;
  if (autosave && typeof schedulePresentationAutosave === "function") {
    schedulePresentationAutosave(900);
  }
  return true;
}

function requestMoleculeIframeViewState(iframe, timeoutMs = 350) {
  return new Promise((resolve) => {
    if (!iframe?.contentWindow) {
      resolve(null);
      return;
    }
    const requestId = `mol_view_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, timeoutMs);
    function onMessage(event) {
      const message = event.data || {};
      if (event.source !== iframe.contentWindow) return;
      if (
        !message ||
        message.type !== "pptmaker:molecule:view-state-response" ||
        message.requestId !== requestId
      )
        return;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve(message.viewState || null);
    }
    window.addEventListener("message", onMessage);
    iframe.contentWindow.postMessage(
      { type: "pptmaker:molecule:view-state-request", requestId },
      "*",
    );
  });
}

// A PNG (data URL) of what a molecule viewer shows now, or null if it has not loaded in time.
// width/height: the element's size, used when the viewer's slide is hidden and it has no size of its own.
function requestMoleculeSnapshot(iframe, timeoutMs = 6000, { transparent = true, factor = 2, width = 0, height = 0 } = {}) {
  // Export may capture a slide the user has never visited.
  loadDeferredIframe(iframe);
  return new Promise((resolve) => {
    if (!iframe?.contentWindow) {
      resolve(null);
      return;
    }
    const requestId = `mol_shot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    // Asked again every 300 ms until a picture comes back: a viewer that is still loading either does not answer
    // yet or answers "nothing drawn yet".
    const ask = () => iframe.contentWindow?.postMessage({ type: "pptmaker:molecule:snapshot-request", requestId, transparent, factor, width, height }, "*");
    const repeat = window.setInterval(ask, 300);
    const finish = (value) => {
      window.clearInterval(repeat);
      window.clearTimeout(deadline);
      window.removeEventListener("message", onMessage);
      resolve(value);
    };
    const deadline = window.setTimeout(() => finish(null), timeoutMs);
    function onMessage(event) {
      const message = event.data || {};
      if (event.source !== iframe.contentWindow || message.type !== "pptmaker:molecule:snapshot-response" || message.requestId !== requestId) return;
      if (message.dataUrl) finish(message.dataUrl);
    }
    window.addEventListener("message", onMessage);
    ask();
  });
}

// Thumbnails show a small picture of each molecule as it is drawn now, taken when its viewer reports a change
// (loaded, restyled, turned). Until then they show the molecule's name.
const _moleculeThumbnails = new Map();
const _moleculeThumbnailTimers = new Map();

function _requestMoleculeThumbnail(iframe) {
  return new Promise((resolve) => {
    if (!iframe?.contentWindow) return resolve(null);
    const requestId = `mol_thumb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const finish = (value) => {
      window.clearTimeout(deadline);
      window.removeEventListener("message", onMessage);
      resolve(value);
    };
    const deadline = window.setTimeout(() => finish(null), 1500);
    function onMessage(event) {
      const message = event.data || {};
      if (event.source === iframe.contentWindow && message.type === "pptmaker:molecule:thumbnail-response" && message.requestId === requestId) finish(message.dataUrl || null);
    }
    window.addEventListener("message", onMessage);
    iframe.contentWindow.postMessage({ type: "pptmaker:molecule:thumbnail-request", requestId, width: 320 }, "*");
  });
}

function moleculeThumbnail(elementId) {
  return _moleculeThumbnails.get(elementId) || null;
}

function scheduleMoleculeThumbnail(elementId, delay = 700) {
  if (!elementId) return;
  window.clearTimeout(_moleculeThumbnailTimers.get(elementId));
  _moleculeThumbnailTimers.set(elementId, window.setTimeout(async () => {
    _moleculeThumbnailTimers.delete(elementId);
    const node = [...document.querySelectorAll(`[id="${elementId}"]`)].find((item) => !item.closest("#slide-previews"));
    const element = findMoleculeElementDataById(elementId);
    if (!node || !element) return;
    const dataUrl = await _requestMoleculeThumbnail(node.querySelector(".molecule-embed-frame"));
    if (!dataUrl || _moleculeThumbnails.get(elementId) === dataUrl) return;
    _moleculeThumbnails.set(elementId, dataUrl);
    const slideIndex = (state.slides || []).findIndex((slide) => slide.elements?.some((item) => item.id === elementId));
    if (slideIndex >= 0 && typeof renderSlidePreviews === "function") renderSlidePreviews(slideIndex);
  }, delay));
}

// While a slide is captured (PDF/PNG), each molecule viewer is covered by a picture of its current view: the
// capture cannot see inside the viewer's frame and drew an empty box. Returns a function that removes the pictures.
async function showMoleculesAsPicturesForCapture(slideNode) {
  const frames = Array.from(slideNode?.querySelectorAll(".canvas-element[data-type='molecule'] .molecule-embed-frame") || []);
  const added = [];
  await Promise.all(
    frames.map(async (iframe) => {
      const dataUrl = await requestMoleculeSnapshot(iframe);
      if (!dataUrl) return;
      const img = document.createElement("img");
      img.src = dataUrl;
      img.className = "molecule-capture-picture";
      img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit;z-index:5;";
      await img.decode().catch(() => {});
      const host = iframe.closest(".canvas-element") || iframe.parentElement;
      host.appendChild(img);
      added.push(img);
    }),
  );
  return () => added.forEach((img) => img.remove());
}

// Molecule elements of an export state as pictures of their current view, where a loaded viewer is on the page
// (PowerPoint cannot show the 3D viewer).
// An independent viewer also works for slides Reveal has never displayed.
async function renderMoleculeMovie(el, format, signal, progress = () => {}) {
  const playback = normalizeMoleculePlayback(el.moleculePlayback);
  const frame = document.createElement("iframe");
  const w = parseFloat(el.width) || 620, h = parseFloat(el.height) || 420;
  const scale = Math.min(1, 960 / Math.max(w, h), Math.sqrt(320000 / (w * h)));
  frame.style.cssText = "position:fixed;left:-3000px;top:0;border:0;pointer-events:none";
  frame.width = Math.max(8, Math.floor(w * scale));
  frame.height = Math.max(8, Math.floor(h * scale));
  frame.setAttribute("aria-hidden", "true");
  applyMoleculeEmbedSandbox(frame);
  const frames = [], sizes = [];
  let deadline, receive, abort;
  try {
    await new Promise((resolve, reject) => {
      const reset = () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => reject(new Error("Movie capture timed out. Check the trajectory and try again.")), 45000);
      };
      let bytes = 0;
      receive = event => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data || {};
        if (data.type === "pptmaker:molecule:ready") {
          frame.contentWindow.postMessage({ type: "pptmaker:molecule:movie" }, "*");
        } else if (data.type === "pptmaker:molecule:movie-frame") {
          if (data.error) return reject(new Error(data.error));
          reset();
          const length = new DataView(new ArrayBuffer(4));
          length.setUint32(0, data.blob.size);
          bytes += 4 + data.blob.size;
          if (bytes > 128 * 1024 ** 2) return reject(new Error("Shorten the movie range to stay under 128 MiB."));
          sizes.push(length);
          frames.push(data.blob);
          progress(data.number / data.total);
          if (data.number === data.total) resolve();
        }
      };
      abort = () => reject(signal.reason);
      signal?.throwIfAborted();
      signal?.addEventListener("abort", abort);
      reset();
      window.addEventListener("message", receive);
      // A transparent molecule has the slide's colour behind it. A movie has no transparency, so it gets that colour.
      const slide = state.slides.find(item => item.elements?.some(other => other.id === el.id));
      frame.srcdoc = buildMoleculeEmbedSrcdoc({ ...el, id: "", moleculeCapture: true, moleculeFogColor: moleculeFogColor(slide),
        moleculeAutoRotate: false, moleculePlayback: { ...playback, autoplay: false, sync: false } });
      document.body.append(frame);
      attachMoleculeDataBridge(frame, el);
    });
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
    window.removeEventListener("message", receive);
    frame.remove();
    _sweepDetachedMoleculeBridges();
  }
  const form = new FormData();
  form.append("format", format);
  form.append("fps", String(playback.fps));
  form.append("frames", new Blob(frames.flatMap((blob,i) => [sizes[i], blob])), "frames.bin");
  const response = await fetch("/api/assets/molecule-movie/", {
    method: "POST", body: form, headers: { "X-CSRFToken": getCookie("csrftoken") }, signal,
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Movie export failed (" + response.status + ").");
  return response.blob();
}

async function exportMoleculeMedia(el, format) {
  const controller = new AbortController();
  const busy = sfBusyStart({ title: "Export " + format.toUpperCase(), detail: "Preparing viewer…", onCancel: () => controller.abort() });
  try {
    const iframe = document.getElementById(el.id)?.querySelector(".molecule-embed-frame");
    const filename = (el.moleculeName || "Molecule").replace(/[\\/:*?"<>|]/g, "-") + "." + format;
    if (format === "png") {
      const image = await requestMoleculeSnapshot(iframe, 30000, { factor: 4, transparent: true });
      if (!image) throw new Error("Could not capture the molecule.");
      controller.signal.throwIfAborted();
      const bytes = atob(image.split(",")[1]);
      saveAs(new Blob([Uint8Array.from(bytes, ch => ch.charCodeAt(0))], { type: "image/png" }), filename);
    } else {
      const view = await requestMoleculeIframeViewState(iframe);
      const movie = await renderMoleculeMovie({ ...el, moleculeViewState: view || el.moleculeViewState }, format,
        controller.signal, progress => busy.update({ progress, detail: progress === 1 ? "Encoding movie…" : "Rendering frames…" }));
      saveAs(movie, filename);
    }
  } catch (error) {
    if (error.name !== "AbortError") showNotification(error.message, "error");
  } finally {
    busy.done();
  }
}

async function replaceMoleculesWithPictures(exportState) {
  for (const slide of exportState?.slides || []) {
    for (const [index, el] of (slide.elements || []).entries()) {
      if (el?.type !== "molecule") continue;
      const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find((item) => !item.closest("#slide-previews"));
      // With its background painted in (PowerPoint has no element behind the picture to supply it), unless the
      // molecule has none: then a see-through picture, so the slide shows through as in the editor.
      const transparent = normalizeMoleculeBackgroundColor(el.styles?.backgroundColor || "#020617") === "transparent";
      const dataUrl = await requestMoleculeSnapshot(node?.querySelector(".molecule-embed-frame"), 2500, {
        transparent,
        width: parseFloat(el.width) || 0,
        height: parseFloat(el.height) || 0,
      });
      let movieUrl;
      if (el.moleculePlayback?.moviePptx && el.moleculeIsTrajectory) {
        try {
          const movie = await renderMoleculeMovie(el, "mp4");
          movieUrl = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(movie);
          });
        } catch (error) {
          // The rest of the deck is still worth having. This molecule goes in as a still picture.
          showNotification(`No movie for ${el.moleculeName || "the molecule"} on slide ${exportState.slides.indexOf(slide) + 1}. ${error.message}`, "error");
        }
      }
      if (!dataUrl && !movieUrl) continue;
      slide.elements[index] = {
        id: el.id,
        type: movieUrl ? "video" : "image",
        content: movieUrl || dataUrl,
        ...(movieUrl && dataUrl ? { poster: dataUrl } : {}),
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        rotation: el.rotation,
        styles: { zIndex: el.styles?.zIndex, borderRadius: el.styles?.borderRadius || "0px" },
        exportedFrom: "molecule",
      };
    }
  }
}

async function syncMoleculeViewStatesFromDom() {
  const frames = Array.from(
    document.querySelectorAll(
      ".canvas-element[data-type='molecule'] .molecule-embed-frame",
    ),
  );
  if (!frames.length) return false;
  let changed = false;
  await Promise.all(
    frames.map(async (iframe) => {
      const elementId = iframe.closest(".canvas-element")?.id || "";
      const viewState = await requestMoleculeIframeViewState(iframe);
      if (updateMoleculeViewStateInState(elementId, viewState)) changed = true;
    }),
  );
  return changed;
}
