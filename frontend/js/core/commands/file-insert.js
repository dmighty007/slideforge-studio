// Commands: inserting files (images, video, PDF, HTML, molecules) and uploading assets.

async function readPictureFile(file) {
    // Canvas can only draw a still. Keep the encoded GIF so the browser owns frame timing and looping.
    const header = await file.slice(0, 6).text();
    if (header === "GIF87a" || header === "GIF89a") {
        const dataUrl = await _blobToDataUrl(file.slice(0, file.size, "image/gif"));
        const {width, height} = await _getImageSourceDimensions(dataUrl);
        return {dataUrl, origWidth: width, origHeight: height};
    }
    return optimizeImageToWebP(file);
}

async function optimizeImageToWebP(file, maxWidth = 3840, maxHeight = 2160, quality = 0.9) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            let width = img.width;
            let height = img.height;
            if (width > maxWidth || height > maxHeight) {
                const ratio = Math.min(maxWidth / width, maxHeight / height);
                width = width * ratio;
                height = height * ratio;
            }
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width));
            canvas.height = Math.max(1, Math.round(height));
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve({
                dataUrl: canvas.toDataURL("image/webp", quality),
                origWidth: img.width,
                origHeight: img.height,
            });
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("Image conversion failed"));
        };
        img.src = url;
    });
}

async function handleImageFileInsert(event) {
    const file = event.target.files?.[0];
    const targetImageId = event.target.dataset?.targetImageId || "";
    if (event.target.dataset) delete event.target.dataset.targetImageId;
    event.target.value = "";
    return insertPictureFile(file, {targetImageId});
}

function replacementPictureFields(data, content) {
    return {
        content,
        pictureFit: data.pictureFit === "fill" ? "fill" : "fit",
        cropTransform: null,
        diagramSvg: null,
        heightSetManually: true,
        imageAspectRatio: (parseFloat(data.width) || 1) / (parseFloat(data.height) || 1),
    };
}

async function insertPictureFile(file, { targetImageId = "", point } = {}) {
    if (!file) return;
    if (!file.type.startsWith("image/") && !/\.gif$/i.test(file.name || "")) {
        setProjectSaveHint?.("Please choose a valid image file", "danger");
        return;
    }
    const slide = state.slides[ensureActiveSlideSync()];
    try {
        const { dataUrl, origWidth, origHeight } = await readPictureFile(file);
        if (!slide || slide !== state.slides[currentSlideIndex]) return;
        const target = slide.elements.find(el => el.id === targetImageId && el.type === "image");
        if (targetImageId && (!target || target.locked || target.excalidraw)) return;
        saveStateToUndo();
        let picture = target;
        if (picture) {
            Object.assign(picture, replacementPictureFields(picture, dataUrl));
        } else {
            picture = _createClipboardImageElement(dataUrl, origWidth, origHeight, point?.x, point?.y);
            slide.elements.push(point ? picture : placeInContentPlaceholder(slide, picture));
        }
        renderSlidesFromState();
        selectElement(picture.id);
    } catch (err) {
        console.error("Image insert error:", err);
        setProjectSaveHint?.("Failed to process image", "danger");
    }
}

function pictureDropContext(event) {
    const section = event.target.closest?.("#slides-container section.present");
    if (!section || document.body.classList.contains("play-mode-active")) return null;
    const files = Array.from(event.dataTransfer?.items || []);
    if (!files.some(item => item.kind === "file" && item.type.startsWith("image/"))) return null;
    const element = event.target.closest(".canvas-element");
    const target = state.slides[currentSlideIndex]?.elements.find(el => el.id === element?.id);
    return {section, target: target?.type === "image" && !target.locked && !target.excalidraw ? element : null};
}

function handleSlideFileDrag(event) {
    if (event.target.closest?.("#slides-container section.present") && event.dataTransfer?.types.includes("Files") &&
        !document.body.classList.contains("play-mode-active")) {
        event.preventDefault();
        const files = Array.from(event.dataTransfer.files);
        if (event.type === "drop" && files.some(file => {
            const ext = file.name.split(".").pop().toLowerCase();
            return MOLECULE_SUPPORTED_FORMATS.has(ext) || MOLECULE_TRAJECTORY_FORMATS.has(ext);
        })) {
            const dropId = event.target.closest(".canvas-element")?.id || "";
            handleMoleculeFileInsert({ target: { files } }, { dropId });
            return true;
        }
    }
}
document.addEventListener("dragover", event => {
    handleSlideFileDrag(event);
    const context = pictureDropContext(event);
    const previous = document.querySelector(".picture-drop-target");
    if (previous !== context?.target) previous?.classList.remove("picture-drop-target");
    if (!context) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    context.target?.classList.add("picture-drop-target");
});
document.addEventListener("dragleave", event => {
    const target = event.target.closest?.(".picture-drop-target");
    if (target && !target.contains(event.relatedTarget)) target.classList.remove("picture-drop-target");
});
document.addEventListener("drop", event => {
    if (handleSlideFileDrag(event)) return;
    const context = pictureDropContext(event);
    document.querySelector(".picture-drop-target")?.classList.remove("picture-drop-target");
    if (!context) return;
    event.preventDefault();
    const rect = context.section.getBoundingClientRect();
    const point = {
        x: (event.clientX - rect.left) * context.section.offsetWidth / rect.width,
        y: (event.clientY - rect.top) * context.section.offsetHeight / rect.height,
    };
    const file = Array.from(event.dataTransfer.files).find(item => item.type.startsWith("image/"));
    insertPictureFile(file, { targetImageId: context.target?.id, point });
});

function handleVideoFileInsert(event) {
    const file = event.target.files?.[0];
    const targetVideoId = event.target.dataset?.targetVideoId || "";
    if (event.target.dataset) delete event.target.dataset.targetVideoId;
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("video/")) {
        setProjectSaveHint?.("Please choose a valid video file", "danger");
        return;
    }

    _insertUploadedVideo(file, { targetId: targetVideoId }).catch(err => {
        console.error("Video insert error:", err);
        setProjectSaveHint?.(err?.message || "Failed to process video", "danger");
    });
}

// A sound file chosen in "Audio" (or "Replace" in its panel): uploaded as the project's asset, shown as an audio
// card while it goes up.
const AUDIO_FILE_PATTERN = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i;
function handleAudioFileInsert(event) {
    const file = event.target.files?.[0];
    const targetAudioId = event.target.dataset?.targetAudioId || "";
    if (event.target.dataset) delete event.target.dataset.targetAudioId;
    event.target.value = "";
    if (!file) return;
    if (!String(file.type || "").startsWith("audio/") && !AUDIO_FILE_PATTERN.test(file.name || "")) {
        setProjectSaveHint?.("Please choose a sound file (MP3, M4A, WAV, OGG or FLAC)", "danger");
        return;
    }
    _insertUploadedAudio(file, { targetId: targetAudioId }).catch(err => {
        console.error("Audio insert error:", err);
        setProjectSaveHint?.(err?.message || "Failed to add the sound", "danger");
    });
}

async function _insertUploadedAudio(file, { targetId = "" } = {}) {
    const activeIndex = ensureActiveSlideSync();
    const slide = state.slides[activeIndex];
    if (!slide) return;
    const existing = targetId ? slide.elements.find(el => el.id === targetId && el.type === "audio") : null;
    saveStateToUndo();
    const id = existing?.id || generateId("el");
    const name = String(file.name || "Audio").replace(/\.[^.]+$/, "") || "Audio";
    const next = {
        id,
        type: "audio",
        x: existing?.x ?? 100,
        y: existing?.y ?? 100,
        width: existing?.width ?? "320px",
        height: existing?.height ?? "64px",
        content: "",
        audioName: name,
        localMimeType: file.type || "",
        autoplay: existing?.autoplay ?? false,
        loop: existing?.loop ?? false,
        hideWhilePresenting: existing?.hideWhilePresenting ?? false,
        uploading: true,
        uploadProgress: 0,
        styles: { ...(existing?.styles || {}), zIndex: existing?.styles?.zIndex ?? getNextZIndex(), borderRadius: existing?.styles?.borderRadius ?? "14px" },
        animation: existing?.animation ?? null,
    };
    if (existing) Object.assign(existing, next);
    else slide.elements.push(next);
    renderSlidesFromState();
    selectElement(id);
    setProjectSaveHint?.("Uploading the sound…", "warn");

    const find = () => state.slides[activeIndex]?.elements.find(e => e.id === id);
    try {
        const upload = await _uploadAssetFileWithProgress(file, progress => {
            const elData = find();
            if (!elData) return;
            elData.uploadProgress = progress;
            const badge = document.querySelector(`#${id} .upload-progress-badge`);
            if (badge) badge.textContent = `Uploading… ${Math.round(progress)}%`;
        });
        const elData = find();
        if (!elData) return;
        elData.content = upload.url;
        elData.localMimeType = upload.contentType || elData.localMimeType;
        // The copy the desktop app can play (no AAC decoder there); absent in the web app.
        if (upload.webmUrl) elData.audioWebm = upload.webmUrl;
        else delete elData.audioWebm;
        delete elData.uploading;
        delete elData.uploadProgress;
        renderSlidesFromState();
        selectElement(id);
        schedulePresentationAutosave?.(150);
        setProjectSaveHint?.("Sound added", "success");
    } catch (err) {
        console.error("Audio upload failed:", err);
        const elData = find();
        if (elData) {
            delete elData.uploading;
            delete elData.uploadProgress;
            if (_isSessionOnlyAssetFallbackError(err)) elData.content = _createSessionObjectUrl(file);
            renderSlidesFromState();
            schedulePresentationAutosave?.(150);
        }
        const tooLarge = String(err?.message || err).toLowerCase().includes("too large");
        setProjectSaveHint?.(
            _isSessionOnlyAssetFallbackError(err) ? "Sound stored for this session only" : tooLarge ? "The sound file is too large" : "The sound could not be uploaded",
            _isSessionOnlyAssetFallbackError(err) ? "warn" : "error",
        );
    }
}

async function handlePdfFileInsert(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (
        file.type !== "application/pdf" &&
        !String(file.name || "")
            .toLowerCase()
            .endsWith(".pdf")
    ) {
        setProjectSaveHint?.("Please choose a valid PDF file", "danger");
        return;
    }

    if (typeof setProjectSaveHint === "function") {
        setProjectSaveHint("Uploading PDF…", "warn");
    }

    let content;
    try {
        const upload = await _uploadAssetFile(file);
        content = upload.url;
    } catch (err) {
        if (!_isSessionOnlyAssetFallbackError(err)) throw err;
        content = _createSessionObjectUrl(file);
        if (typeof setProjectSaveHint === "function") {
            setProjectSaveHint("PDF stored for this session only", "warn");
        }
    }

    const activeIndex = ensureActiveSlideSync();
    saveStateToUndo();
    const id = generateId("el");
    state.slides[activeIndex].elements.push(placeInContentPlaceholder(state.slides[activeIndex], {
        id,
        type: "pdf",
        x: 100,
        y: 100,
        // Large enough to read a page; it is scaled down to the slide's content area when placed.
        width: "820px",
        height: "540px",
        content,
        pdfInteractive: true,
        pdfEditorMode: "navigate",
        pdfAnnotations: [],
        pdfSelectedAnnotationId: "",
        localMimeType: "application/pdf",
        styles: { zIndex: getNextZIndex(), borderRadius: "8px", backgroundColor: "#ffffff" },
    }));
    renderSlidesFromState();
    selectElement(id);
    schedulePresentationAutosave?.(150);
}

async function _uploadAssetFile(file, { presentationId = currentPresentationId } = {}) {
    if (typeof isBackendApiAvailable === "function" && !isBackendApiAvailable()) {
        throw new Error("Backend API unavailable");
    }
    const formData = new FormData();
    formData.append("file", file, file.name || "asset");
    if (presentationId) formData.append("presentationId", presentationId);

    const response = await _apiFetch("/api/assets/upload/", {
        method: "POST",
        body: formData,
    });

    let payload = {};
    try {
        payload = await response.json();
    } catch (_err) {}

    if (!response.ok) {
        throw new Error(payload.error || `Upload failed (${response.status})`);
    }
    return payload;
}

const _sessionObjectUrls = new Set();

function _isSessionOnlyAssetFallbackError(err) {
    const message = err?.message || "";
    return (
        message === "Backend API unavailable" ||
        message === "Authentication required" ||
        /401|403|404|NetworkError|Network error|Failed to fetch|fetch resource/i.test(message)
    );
}

function _createSessionObjectUrl(file) {
    const url = URL.createObjectURL(file);
    _sessionObjectUrls.add(url);
    return url;
}

function _uploadAssetFileWithProgress(file, onProgress, { presentationId = currentPresentationId, signal } = {}) {
    return new Promise((resolve, reject) => {
        if (typeof isBackendApiAvailable === "function" && !isBackendApiAvailable()) {
            reject(new Error("Backend API unavailable"));
            return;
        }

        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/assets/upload/");

        const csrfToken = document.cookie.match(/csrftoken=([^;]+)/)?.[1];
        if (csrfToken) {
            xhr.setRequestHeader("X-CSRFToken", csrfToken);
        }

        xhr.upload.onprogress = e => {
            if (e.lengthComputable) {
                const percent = (e.loaded / e.total) * 100;
                onProgress(percent);
            }
        };

        xhr.onload = () => {
            let payload = {};
            try {
                payload = JSON.parse(xhr.responseText);
            } catch (_err) {}

            if (xhr.status >= 200 && xhr.status < 300) {
                resolve(payload);
            } else {
                reject(new Error(payload.error || `Upload failed (${xhr.status})`));
            }
        };

        xhr.onerror = () => reject(new Error("Network error"));
        if (signal) {
            signal.throwIfAborted();
            const abort = () => xhr.abort();
            xhr.onabort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            xhr.addEventListener("loadend", () => signal.removeEventListener("abort", abort));
        }

        const formData = new FormData();
        formData.append("file", file, file.name || "asset");
        if (presentationId) {
            formData.append("presentationId", presentationId);
        }
        xhr.send(formData);
    });
}

async function _insertUploadedVideo(file, { targetId = "" } = {}) {
    const activeIndex = ensureActiveSlideSync();
    const slide = state.slides[activeIndex];
    if (!slide) return;
    const existingVideo = targetId ? slide.elements.find(el => el.id === targetId && el.type === "video") : null;
    saveStateToUndo();
    const id = existingVideo?.id || generateId("el");

    const nextVideoData = {
        id,
        type: "video",
        x: existingVideo?.x ?? 100,
        y: existingVideo?.y ?? 100,
        width: existingVideo?.width ?? "480px",
        height: existingVideo?.height ?? "270px",
        content: "",
        videoType: "local",
        localMimeType: file.type || "video/mp4",
        muted: existingVideo?.muted ?? true,
        autoplay: existingVideo?.autoplay ?? false,
        loop: existingVideo?.loop ?? false,
        uploading: true,
        uploadProgress: 0,
        styles: {
            ...(existingVideo?.styles || {}),
            zIndex: existingVideo?.styles?.zIndex ?? getNextZIndex(),
            borderRadius: existingVideo?.styles?.borderRadius ?? "8px",
        },
        animation: existingVideo?.animation ?? null,
    };
    if (existingVideo) {
        Object.assign(existingVideo, nextVideoData);
    } else {
        slide.elements.push(placeInContentPlaceholder(slide, nextVideoData));
    }

    renderSlidesFromState();
    selectElement(id);

    if (typeof setProjectSaveHint === "function") {
        setProjectSaveHint("Uploading video to media...", "warn");
    }

    _uploadAssetFileWithProgress(file, progress => {
        const slide = state.slides[activeIndex];
        if (!slide) return;
        const elData = slide.elements.find(e => e.id === id);
        if (elData) {
            elData.uploadProgress = progress;
            const badge = document.querySelector(`#${id} .upload-progress-badge`);
            const bar = document.querySelector(`#${id} .upload-progress-bar`);
            if (badge) badge.textContent = `Uploading... ${Math.round(progress)}%`;
            if (bar) bar.style.width = `${progress}%`;
        }
    })
        .then(upload => {
            const slide = state.slides[activeIndex];
            if (!slide) return;
            const elData = slide.elements.find(e => e.id === id);
            if (elData) {
                elData.content = upload.url;
                elData.localMimeType = upload.contentType || elData.localMimeType;
                elData.videoType = "local";
                // The copy the desktop app can play (it has no H.264 decoder); absent in the web app.
                if (upload.webmUrl) elData.videoWebm = upload.webmUrl;
                else delete elData.videoWebm;
                delete elData.uploading;
                delete elData.uploadProgress;
                renderSlidesFromState();
                selectElement(id);
                schedulePresentationAutosave?.(150);
                if (typeof setProjectSaveHint === "function") {
                    setProjectSaveHint("Video uploaded successfully", "success");
                }
            }
        })
        .catch(err => {
            console.error("Video background upload failed:", err);
            const slide = state.slides[activeIndex];
            if (!slide) return;
            const elData = slide.elements.find(e => e.id === id);
            if (elData) {
                delete elData.uploading;
                delete elData.uploadProgress;
                if (_isSessionOnlyAssetFallbackError(err)) {
                    elData.content = _createSessionObjectUrl(file);
                    elData.videoType = "local";
                    elData.localMimeType = file.type || "video/mp4";
                }
                renderSlidesFromState();
                selectElement(id);
                schedulePresentationAutosave?.(150);
            }
            if (typeof setProjectSaveHint === "function") {
                const isTooLarge =
                    err?.message?.toLowerCase().includes("too large") ||
                    String(err).toLowerCase().includes("too large");
                if (_isSessionOnlyAssetFallbackError(err)) {
                    setProjectSaveHint("Video stored for this session only", "warn");
                } else {
                    setProjectSaveHint(
                        isTooLarge ? "Video exceeds maximum size (500MB)" : "Video upload failed",
                        "error",
                    );
                }
            }
        });
}

function _dataUrlToFile(dataUrl, filename = "video.mp4") {
    const parts = String(dataUrl || "").split(",", 2);
    if (parts.length < 2) throw new Error("Invalid data URL");
    const mime = parts[0].match(/^data:([^;]+);base64$/)?.[1] || "application/octet-stream";
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename, { type: mime });
}

// The files a molecule carries in the deck itself (it came from a JSON export): a binary trajectory, and a structure
// too large to be kept there. They are stored as uploads again, as when they were inserted.
function _inlineMoleculeFiles(el) {
    const files = [];
    const motion = el.moleculeTrajectory;
    if (typeof motion?.url === "string" && motion.url.startsWith("data:")) {
        const url = motion.url;
        files.push({
            name: motion.name || "a trajectory",
            file: () => _dataUrlToFile(url, `trajectory.${String(motion.format || "xtc")}`),
            holds: target => target.moleculeTrajectory?.url === url,
            store: (target, upload) => (target.moleculeTrajectory = { ...target.moleculeTrajectory, url: upload.url }),
        });
    }
    if (typeof el.content === "string" && el.content.length > MOLECULE_INLINE_CONTENT_LIMIT) {
        const content = el.content;
        files.push({
            name: el.moleculeName || "a molecule",
            file: () => new File([content], `structure.${normalizeMoleculeFormat(el.moleculeFormat)}`, { type: "text/plain" }),
            holds: target => target.content === content,
            store: (target, upload) => Object.assign(target, { content: upload.url, moleculeSourceType: "url" }),
        });
    }
    return files;
}

// Rejects, once the rest is stored, with a message naming the files that could not be; those stay in the deck.
async function migrateInlineVideoAssets() {
    if (typeof isBackendApiAvailable === "function" && !isBackendApiAvailable()) return false;
    const presentation = state, presentationId = currentPresentationId;
    const previous = window.__inlineVideoMigrationContext;
    if (window.__inlineVideoMigrationPromise && previous?.state === presentation && previous?.id === presentationId) {
        return window.__inlineVideoMigrationPromise;
    }
    const stillCurrent = () => state === presentation && currentPresentationId === presentationId;
    const context = { state: presentation, id: presentationId };
    window.__inlineVideoMigrationContext = context;
    const job = (async () => {
        const candidates = [];
        (presentation.slides || []).forEach(slide => {
            (slide.elements || []).forEach(el => {
                if (el?.type === "molecule") {
                    _inlineMoleculeFiles(el).forEach(molecule => candidates.push({ slideId: slide.id, el: { id: el.id, type: el.type }, molecule }));
                }
                if (el?.type === "video" && typeof el.content === "string" && el.content.startsWith("data:video/")) {
                    candidates.push({ slideId: slide.id, el: { id: el.id, type: el.type, content: el.content } });
                }
                // Sounds carried in a deck's JSON file are stored as uploads again, like videos.
                if (el?.type === "audio" && typeof el.content === "string" && el.content.startsWith("data:audio/")) {
                    candidates.push({ slideId: slide.id, el: { id: el.id, type: el.type, content: el.content } });
                }
            });
        });

        if (!candidates.length) return false;

        if (typeof setProjectSaveHint === "function") {
            setProjectSaveHint("Storing the deck's files…", "warn");
        }

        let changed = false;
        const refused = [];
        // null when it could not be stored: the others still are.
        const storeFile = async (candidate, makeFile) => {
            try {
                return await _uploadAssetFile(makeFile(), { presentationId });
            } catch (err) {
                const name = candidate.molecule?.name || (candidate.el.type === "audio" ? "a sound" : "a video");
                refused.push(`${name} (${err?.message || err})`);
                return null;
            }
        };
        for (const candidate of candidates) {
            if (!stillCurrent()) return false;
            const { molecule } = candidate;
            if (molecule) {
                const upload = await storeFile(candidate, molecule.file);
                if (!stillCurrent()) return false;
                if (!upload) continue;
                const target = state.slides.find(slide => slide.id === candidate.slideId)?.elements?.find(el => el.id === candidate.el.id);
                if (target?.type !== "molecule" || !molecule.holds(target)) continue;
                molecule.store(target, upload);
                changed = true;
                continue;
            }
            const isAudio = candidate.el.type === "audio";
            const audioType = isAudio ? candidate.el.content.slice(11).split(/[;,]/)[0].toLowerCase() : "";
            const audioExt = { mpeg: "mp3", mp3: "mp3", mp4: "m4a", "x-m4a": "m4a", aac: "aac", wav: "wav", "x-wav": "wav", ogg: "ogg", flac: "flac", webm: "weba" }[audioType] || "mp3";
            const filename = isAudio
                ? `${candidate.el.id || "audio"}.${audioExt}`
                : `${candidate.el.id || "video"}${candidate.el.content.includes("data:video/webm") ? ".webm" : ".mp4"}`;
            const upload = await storeFile(candidate, () => _dataUrlToFile(candidate.el.content, filename));
            if (!stillCurrent()) return false;
            if (!upload) continue;
            const target = state.slides.find(slide => slide.id === candidate.slideId)?.elements?.find(el => el.id === candidate.el.id);
            // Reordering, deletion or replacing the source while uploading must not retarget the result.
            if (!target || target.type !== candidate.el.type || target.content !== candidate.el.content) continue;
            target.content = upload.url;
            if (isAudio) {
                if (upload.webmUrl) target.audioWebm = upload.webmUrl;
                else delete target.audioWebm;
                changed = true;
                continue;
            }
            target.videoType = "local";
            if (upload.webmUrl) target.videoWebm = upload.webmUrl;
            else delete target.videoWebm;
            changed = true;
        }

        if (changed) {
            renderSlidesFromState?.();
            schedulePresentationAutosave?.(150);
            if (typeof setProjectSaveHint === "function") {
                setProjectSaveHint("The deck's files are stored", "success");
            }
        }
        if (refused.length) {
            const message = `Kept inside the deck, which makes it slower to save, because they could not be stored: ${refused.join(", ")}`;
            setProjectSaveHint?.(message, "warn");
            throw new Error(message);
        }
        return changed;
    })();

    window.__inlineVideoMigrationPromise = job;
    try {
        return await job;
    } finally {
        if (window.__inlineVideoMigrationContext === context) {
            window.__inlineVideoMigrationPromise = null;
            window.__inlineVideoMigrationContext = null;
        }
    }
}

// An embed is kept inside the deck, which is sent whole with each save.
const MAX_HTML_EMBED_BYTES = 25 * 1024 * 1024;

function handleHtmlFileInsert(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_HTML_EMBED_BYTES) {
        showNotification?.(`${file.name} is ${Math.round(file.size / 1048576)} MB. An HTML embed can be up to 25 MB.`, "error");
        return;
    }

    const reader = new FileReader();
    reader.onload = ev => {
        const htmlContent = String(ev.target.result || "");
        const activeIndex = ensureActiveSlideSync();
        saveStateToUndo();
        const id = generateId("el");
        state.slides[activeIndex].elements.push(placeWhereFree(state.slides[activeIndex], {
            id,
            type: "html",
            htmlInteractive: true,
            htmlMode: "responsive",
            x: 120,
            y: 120,
            width: "520px",
            height: "320px",
            content: htmlContent,
            styles: {
                zIndex: getNextZIndex(),
                borderRadius: "8px",
                backgroundColor: "#111827",
                border: "1px solid #334155",
            },
        }));
        renderSlidesFromState();
        selectElement(id);
    };
    reader.readAsText(file);
}

async function readMoleculeStructure(file, format) {
    if (file.size <= MOLECULE_INLINE_CONTENT_LIMIT) {
        const data = await file.text();
        if (!data.trim()) throw new Error("The structure contains no data.");
        return { data, multi: isMoleculeTrajectoryData(data, format) };
    }
    // Large structures will be uploaded. Avoid retaining a second copy in the editor.
    const scan = {};
    const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
    let tail = "", hasData = false;
    try {
        while (true) {
            const { value, done } = await reader.read();
            const text = tail + (value || "");
            const end = done ? text.length : text.lastIndexOf("\n") + 1;
            const chunk = text.slice(0, end);
            tail = text.slice(end);
            hasData ||= /\S/.test(chunk);
            if (isMoleculeTrajectoryData(chunk, format, scan)) return { multi: true };
            if (done) break;
        }
    } finally {
        await reader.cancel();
    }
    if (!hasData) throw new Error("The structure contains no data.");
    return { multi: false };
}

function _upsertMoleculeElement(moleculeData, selectedMoleculeId = null) {
    const activeIndex = ensureActiveSlideSync();
    saveStateToUndo();
    let targetMoleculeId = selectedMoleculeId;
    if (selectedMoleculeId) {
        const target = state.slides[activeIndex].elements.find(el => el.id === selectedMoleculeId);
        delete target.moleculeTrajectory;
        delete target.moleculeNotes;
        const look = normalizeMoleculePlayback(target.moleculePlayback);
        for (const key of ["quality", "outline", "helixStyle", "helixColor", "sheetColor", "loopColor", "surfaceOpacity"]) {
            moleculeData.moleculePlayback[key] = look[key];
        }
        // Refit the camera and reset file-specific settings while retaining the authored look.
        for (const key of ["content", "moleculeName", "moleculeFormat", "moleculeIsTrajectory", "moleculeSourceType",
            "moleculeTrajectory", "moleculePlayback", "moleculeViewState"]) {
            if (key in moleculeData) target[key] = moleculeData[key];
        }
    } else {
        const id = generateId("el");
        targetMoleculeId = id;
        state.slides[activeIndex].elements.push(placeInContentPlaceholder(state.slides[activeIndex], {
            id,
            type: "molecule",
            ...moleculeData,
            x: 100,
            y: 100,
            width: "620px",
            height: "420px",
            styles: {
                zIndex: getNextZIndex(),
                borderRadius: "8px",
                backgroundColor: moleculeFogColor(state.slides[activeIndex]) || getPresentationTheme().surfaceColor || "#ffffff",
                // The theme's border (a fixed dark slate looked heavy round a molecule on a light slide).
                border: `1px solid ${getPresentationTheme().surfaceBorder || "#cbd5e1"}`,
            },
        }));
    }
    renderSlidesFromState();
    selectElement(targetMoleculeId);
    schedulePresentationAutosave?.(150);
    return Boolean(selectedMoleculeId);
}

const MOLECULE_TRAJECTORY_FORMATS = new Set(["xtc", "trr", "dcd", "nc", "ncdf"]);

function moleculeImportError(message) {
    setProjectSaveHint(message, "danger");
    showNotification(message, "error");
}

async function uploadMoleculeAsset(file, busy, presentationId, signal) {
    busy.update({ detail: file.name, progress: 0 });
    try {
        const upload = await _uploadAssetFileWithProgress(file, percent => {
            busy.update({ progress: percent / 100, detail: percent === 100 ? "Saving " + file.name + "…" : file.name });
        }, { presentationId, signal });
        if (!upload?.url) throw new Error("The upload did not return a file address.");
        return upload.url;
    } catch (err) {
        if (!_isSessionOnlyAssetFallbackError(err)) throw err;
        return _createSessionObjectUrl(file);
    }
}

// Keep small, ordinary imports one-click. Large files and explicit range imports
// get a preview. The full original stays attached for offline use.
async function reviewTrajectoryImport(file, format, replacing, chooseFrames, signal, busy) {
    const preview = chooseFrames || file.size >= 8 * 1024 * 1024;
    if (!preview && !replacing) return {};
    const index = await indexMoleculeTrajectory(file, format, progress => {
        signal.throwIfAborted();
        busy.update({ detail: "Checking " + file.name, progress });
    });
    signal.throwIfAborted();
    if (replacing) {
        const info = document.getElementById(replacing.id)?.querySelector(".molecule-embed-frame")?.moleculeInfo;
        if (!info) throw new Error("Wait for the structure to load before replacing its trajectory.");
        if (index.atoms !== info.atoms) throw new Error(`The trajectory has ${index.atoms} atoms per frame but the structure has ${info.atoms}. Choose files with the same atoms in the same order.`);
        if (index.note) throw new Error(index.note + " The current trajectory has been kept.");
    }
    if (!preview) return {};
    const { count, atoms } = index;
    const dialog = document.createElement("dialog");
    dialog.className = "mol-import";
    dialog.setAttribute("aria-labelledby", "mol-import-title");
    dialog.innerHTML = `<form method="dialog">
        <h2 id="mol-import-title">Choose trajectory frames</h2>
        <p>${escapeHtml(file.name)} · ${atoms.toLocaleString()} atoms · ${count.toLocaleString()} frames</p>
        <div class="mol-range">${[["first", "First", 1], ["last", "Last", count], ["stride", "Stride", 1]].map(([name, label, value]) =>
            `<label>${label}<input type="number" required name="${name}" min="1" max="${count}" value="${value}"></label>`).join("")}</div>
        <output aria-live="polite"></output>
        <p>Stride 2 shows every other frame. The deck keeps the original file. Memory estimate covers index buffers and cached coordinates. The browser may also buffer the file.</p>
        <footer><button value="cancel" formnovalidate>Cancel</button><button value="apply">Import frames</button></footer>
    </form>`;
    const form = dialog.querySelector("form");
    const { first, last, stride } = form.elements;
    form.oninput = () => {
        last.min = first.value || "1";
        const n = Math.floor((Number(last.value) - Number(first.value)) / Number(stride.value)) + 1;
        const limit = Math.max(2, Math.min(8, Math.floor(16777216 / (12 * atoms))));
        const mb = (Math.min(file.size, 2097152) + 12 * atoms * Math.min(limit, n)) / 1048576;
        form.querySelector("output").textContent = form.matches(":valid")
            ? `${n.toLocaleString()} frames · about ${Math.max(1, Math.ceil(mb))} MiB` : "Check the range and stride.";
    };
    document.body.append(dialog);
    form.oninput();
    try {
        const closed = new Promise(resolve => dialog.onclose = resolve);
        dialog.showModal();
        await closed;
        if (dialog.returnValue !== "apply") throw new DOMException("Cancelled", "AbortError");
        return { first: Number(first.value), last: Number(last.value), stride: Number(stride.value) };
    } finally {
        dialog.remove();
    }
}

function handleMoleculeTrajectoryInsert(event) {
    return handleMoleculeFileInsert(event, { trajectoryOnly: true });
}

function removeMoleculeTrajectory(elementId) {
    const el = state.slides[currentSlideIndex]?.elements.find(item => item.id === elementId);
    if (!el?.moleculeTrajectory) return;
    saveStateToUndo();
    delete el.moleculeTrajectory;
    el.moleculeIsTrajectory = isMoleculeTrajectoryData(el.content, el.moleculeFormat);
    renderSlidesFromState();
    selectElement(el.id);
    schedulePresentationAutosave?.(150);
}

// Use the same sandboxed parser and decoder as the live viewer. Structured
// cloning passes file handles, so validation needs neither uploads nor WebGL.
async function validateMoleculePair(structure, motion, format, trajectoryFormat, range, signal) {
    signal.throwIfAborted();
    const frame = document.createElement("iframe");
    frame.hidden = true;
    applyMoleculeEmbedSandbox(frame);
    frame.srcdoc = buildMoleculeEmbedSrcdoc({
        moleculeValidate: true, moleculeFormat: format,
        moleculeTrajectory: { url: "local", format: trajectoryFormat, ...range },
    });
    const { port1, port2 } = new MessageChannel();
    let timer, abort;
    try {
        await new Promise((resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            timer = setTimeout(() => reject(new Error("Timed out checking the new files.")), 120000);
            port1.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve();
            frame.onload = () => frame.contentWindow.postMessage({ structure, motion }, "*", [port2]);
            document.body.append(frame);
        });
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        port1.close();
        frame.remove();
    }
}

let moleculeImportGeneration = 0;

async function handleMoleculeFileInsert(event, { trajectoryOnly = false, dropId } = {}) {
    const chooseFrames = event.target.dataset?.chooseFrames === "true";
    if (event.target.dataset) delete event.target.dataset.chooseFrames;
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    const extension = file => file.name.split(".").pop().toLowerCase();
    const structure = files.find(file => MOLECULE_SUPPORTED_FORMATS.has(extension(file)));
    const motion = files.find(file => MOLECULE_TRAJECTORY_FORMATS.has(extension(file)));
    if (trajectoryOnly && (!motion || structure)) return moleculeImportError("Choose an XTC, TRR, DCD or NetCDF trajectory.");
    if (files.length !== Number(Boolean(structure)) + Number(Boolean(motion))) {
        return moleculeImportError("Choose one structure (PDB, ENT, GRO, MOL2, XYZ, SDF, CIF or mmCIF) and optionally one trajectory (XTC, TRR, DCD or NetCDF).");
    }
    const empty = files.find(file => !file.size);
    if (empty) return moleculeImportError(empty.name + " is empty.");
    if (structure?.size > MOLECULE_LARGE_CONTENT_LIMIT) return moleculeImportError("Choose a structure up to 64 MB.");

    const slide = state.slides[ensureActiveSlideSync()];
    // A structure dropped on blank slide space inserts a new viewer even if one is selected.
    const ids = dropId !== undefined && (structure || dropId) ? [dropId] : state.selectedIds;
    const selected = slide.elements.filter(el => el.type === "molecule" && ids?.includes(el.id));
    if (selected.length > 1) return moleculeImportError("Select just one molecule to replace or attach a trajectory to.");
    const target = selected[0];
    if (target?.locked) return moleculeImportError("Unlock this molecule before changing its files.");
    if (!structure && !target) return moleculeImportError("Select a molecule first, or choose its structure and trajectory together.");
    const generation = ++moleculeImportGeneration;
    const previousContent = target?.content;
    const previousMotion = target?.moleculeTrajectory?.url;
    const presentationId = currentPresentationId;
    const controller = new AbortController();
    const { signal } = controller;
    const busy = sfBusyStart({ title: motion ? "Importing trajectory" : "Importing structure", detail: "Checking files…", onCancel: () => controller.abort() });
    let sourceUrl = "";
    let trajectoryUrl = "";
    let committed = false;
    try {
        const format = structure ? extension(structure) : target.moleculeFormat;
        const { data, multi } = structure ? await readMoleculeStructure(structure, format) : {
            multi: !previousMotion && (isMoleculeContentUrl(target.content) ? target.moleculeIsTrajectory : isMoleculeTrajectoryData(target.content, format)),
        };
        if (multi && motion) throw new Error("This structure already contains multiple frames. Choose a single frame structure to pair with a separate trajectory.");
        const trajectoryFormat = motion && (extension(motion) === "ncdf" ? "nc" : extension(motion));
        signal.throwIfAborted();
        const range = motion && await reviewTrajectoryImport(motion, trajectoryFormat, !structure && previousMotion ? target : null, chooseFrames, signal, busy);
        if (target && structure && motion) {
            busy.update({ detail: "Checking the new structure and trajectory…" });
            await validateMoleculePair(structure, motion, format, trajectoryFormat, range, signal);
            signal.throwIfAborted();
        }
        if (structure?.size > MOLECULE_INLINE_CONTENT_LIMIT) sourceUrl = await uploadMoleculeAsset(structure, busy, presentationId, signal);
        if (motion) trajectoryUrl = await uploadMoleculeAsset(motion, busy, presentationId, signal);
        signal.throwIfAborted();

        // A delayed file read must never replace a new selection, a restored undo snapshot or another project's slide.
        if (generation !== moleculeImportGeneration) return;
        if (slide !== state.slides[currentSlideIndex] || (target && (!slide.elements.includes(target) || target.locked ||
            target.content !== previousContent || target.moleculeTrajectory?.url !== previousMotion))) {
            throw new Error("The slide or molecule changed during import. Select it and try again.");
        }
        const attachment = motion ? { url: trajectoryUrl, format: trajectoryFormat, name: motion.name, ...range } : null;
        if (structure) {
            const moleculeData = createMoleculeElementData({ data, name: structure.name, format, isTrajectory: multi || Boolean(motion), sourceUrl });
            if (attachment) moleculeData.moleculeTrajectory = attachment;
            _upsertMoleculeElement(moleculeData, target?.id);
        } else {
            saveStateToUndo();
            // A valid header can still precede undecodable coordinates. Keep a
            // fallback only on this specific replacement viewer until it is ready.
            const previous = previousMotion && { moleculeTrajectory: target.moleculeTrajectory, moleculePlayback: target.moleculePlayback };
            target.moleculeTrajectory = attachment;
            target.moleculeIsTrajectory = true;
            target.moleculePlayback = normalizeMoleculePlayback({
                ...target.moleculePlayback, first: 1, last: 0, startFrame: 1, reverse: false,
            });
            renderSlidesFromState();
            const viewer = document.getElementById(target.id)?.querySelector(".molecule-embed-frame");
            if (viewer && previous) viewer.previousMoleculeFiles = previous;
            selectElement(target.id);
            schedulePresentationAutosave?.(150);
        }
        committed = true;
        if ([sourceUrl, trajectoryUrl].some(url => url.startsWith("blob:"))) {
            showNotification("The file is available only in this session. Export the deck as JSON before closing it.", "info");
        } else if (structure && previousMotion && !motion) {
            showNotification("Structure replaced and previous trajectory removed. Undo restores both files.", "info");
        }
    } catch (error) {
        if (error?.name !== "AbortError") moleculeImportError(error?.message || "Could not import the molecule.");
    } finally {
        if (!committed) {
            for (const url of [sourceUrl, trajectoryUrl]) {
                if (_sessionObjectUrls.delete(url)) URL.revokeObjectURL(url);
            }
        }
        busy.done();
    }
}

window.handleAudioFileInsert = handleAudioFileInsert;
