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

document.addEventListener("dragover", event => {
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

function _uploadAssetFileWithProgress(file, onProgress, { presentationId = currentPresentationId } = {}) {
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

async function _readMoleculeFileText(file) {
    return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = ev => resolve(String(ev.target.result || ""));
        reader.onerror = () => reject(reader.error || new Error("Could not read molecule file"));
        reader.readAsText(file);
    });
}

async function _detectMoleculeFileTrajectory(file) {
    if (!file || typeof file.stream !== "function") return false;
    const decoder = new TextDecoder();
    const reader = file.stream().getReader();
    let buffered = "";
    let modelCount = 0;
    let endCount = 0;
    let atomOneCount = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            buffered += decoder.decode(value || new Uint8Array(), { stream: !done });
            const lines = buffered.split(/\r?\n/);
            buffered = done ? "" : lines.pop() || "";
            for (const line of lines) {
                if (/^MODEL\b/.test(line)) {
                    modelCount += 1;
                    if (modelCount > 1) return true;
                } else if (/^ENDMDL\b/.test(line) && modelCount > 0) {
                    return true;
                } else if (/^END\s*$/.test(line)) {
                    endCount += 1;
                    if (endCount > 1 && atomOneCount > 1) return true;
                } else if (/^ATOM\s+1\b/.test(line)) {
                    atomOneCount += 1;
                    if (endCount > 0 && atomOneCount > 1) return true;
                }
            }
            if (done) break;
        }
    } finally {
        reader.releaseLock?.();
    }
    return false;
}

function _upsertMoleculeElement(moleculeData) {
    const activeIndex = ensureActiveSlideSync();
    saveStateToUndo();
    const selectedMoleculeId = state.selectedIds?.find(selectedId =>
        state.slides[activeIndex].elements.some(el => el.id === selectedId && el.type === "molecule"),
    );
    let targetMoleculeId = selectedMoleculeId;
    if (selectedMoleculeId) {
        const target = state.slides[activeIndex].elements.find(el => el.id === selectedMoleculeId);
        const backgroundMode = target.moleculeBackgroundMode || "custom";
        Object.assign(target, moleculeData);
        target.moleculeBackgroundMode = backgroundMode;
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
    if (targetMoleculeId) selectElement(targetMoleculeId);
    return Boolean(selectedMoleculeId);
}

const MOLECULE_TRAJECTORY_FORMATS = new Set(["xtc", "trr", "dcd", "nc", "ncdf"]);

// A binary trajectory (.xtc, .trr, .dcd, .nc) for the selected molecule: its frames are played over that
// structure, which must have the same atoms in the same order.
async function handleMoleculeTrajectoryInsert(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const slide = state.slides[ensureActiveSlideSync()];
    const target = slide.elements.find(el => el.type === "molecule" && state.selectedIds?.includes(el.id));
    if (!target) {
        setProjectSaveHint?.("Select a molecule first, then add its trajectory", "warn");
        return;
    }
    const ext = String(file.name || "").split(".").pop().toLowerCase();
    if (!MOLECULE_TRAJECTORY_FORMATS.has(ext)) {
        setProjectSaveHint?.("Choose a trajectory file: XTC, TRR, DCD or NetCDF (.nc)", "danger");
        return;
    }
    try {
        setProjectSaveHint?.("Adding trajectory…", "warn");
        let url = "";
        try {
            url = (await _uploadAssetFile(file)).url;
        } catch (err) {
            if (!_isSessionOnlyAssetFallbackError(err)) throw err;
            url = _createSessionObjectUrl(file);
        }
        saveStateToUndo();
        target.moleculeTrajectory = { url, format: ext === "ncdf" ? "nc" : ext, name: file.name };
        target.moleculeIsTrajectory = true;
        renderSlidesFromState();
        selectElement(target.id);
        schedulePresentationAutosave?.(150);
        setProjectSaveHint?.(`Trajectory ${file.name} added`, "success");
    } catch (err) {
        console.error(err);
        setProjectSaveHint?.(err?.message || "Could not add the trajectory", "danger");
    }
}

function removeMoleculeTrajectory(elementId) {
    const el = state.slides[currentSlideIndex]?.elements.find(item => item.id === elementId);
    if (!el?.moleculeTrajectory) return;
    saveStateToUndo();
    delete el.moleculeTrajectory;
    el.moleculeIsTrajectory = typeof isMoleculeTrajectoryData === "function" ? isMoleculeTrajectoryData(el.content) : false;
    renderSlidesFromState();
    selectElement(el.id);
    schedulePresentationAutosave?.(150);
}

async function handleMoleculeFileInsert(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const inlineMaxBytes =
        typeof MOLECULE_INLINE_CONTENT_LIMIT === "number" ? MOLECULE_INLINE_CONTENT_LIMIT : 2 * 1024 * 1024;
    const largeMaxBytes =
        typeof MOLECULE_LARGE_CONTENT_LIMIT === "number" ? MOLECULE_LARGE_CONTENT_LIMIT : 64 * 1024 * 1024;
    const rawExt = String(file.name || "")
        .split(".")
        .pop()
        .toLowerCase();
    const allowedFormats =
        typeof MOLECULE_SUPPORTED_FORMATS !== "undefined"
            ? MOLECULE_SUPPORTED_FORMATS
            : new Set(["pdb", "ent", "gro", "mol2", "xyz", "sdf", "cif", "mmcif"]);
    if (!allowedFormats.has(rawExt)) {
        setProjectSaveHint?.(
            "Choose a supported molecule file: PDB, ENT, GRO, MOL2, XYZ, SDF, CIF, or mmCIF",
            "danger",
        );
        return;
    }
    if (file.size > largeMaxBytes) {
        setProjectSaveHint?.("Molecule file is too large. Limit: 64 MB.", "danger");
        return;
    }

    try {
        if (file.size > inlineMaxBytes) setProjectSaveHint?.("Preparing large molecule asset...", "warn");
        const ext = rawExt || "pdb";
        let data = "";
        let sourceUrl = "";
        let isTrajectory = false;
        if (file.size <= inlineMaxBytes) {
            data = await _readMoleculeFileText(file);
            isTrajectory =
                typeof isMoleculeTrajectoryData === "function"
                    ? isMoleculeTrajectoryData(data)
                    : /^MODEL\b/m.test(data) && /^ENDMDL\b/m.test(data);
        } else {
            isTrajectory = await _detectMoleculeFileTrajectory(file);
            try {
                const upload = await _uploadAssetFile(file);
                sourceUrl = upload.url;
            } catch (err) {
                if (!_isSessionOnlyAssetFallbackError(err)) throw err;
                sourceUrl = _createSessionObjectUrl(file);
                setProjectSaveHint?.("Large molecule stored for this session only", "warn");
            }
        }
        const moleculeData =
            typeof createMoleculeElementData === "function"
                ? createMoleculeElementData({
                      data,
                      name: file.name,
                      format: ext,
                      isTrajectory,
                      sourceUrl,
                  })
                : {
                      content: sourceUrl || data,
                      moleculeName: file.name,
                      moleculeFormat: ext,
                      moleculeIsTrajectory: isTrajectory,
                      moleculeSourceType: sourceUrl ? "url" : "inline",
                  };
        const replaced = _upsertMoleculeElement(moleculeData);
        setProjectSaveHint?.(
            `${moleculeData.moleculeIsTrajectory ? "Trajectory" : "PDB structure"} ${replaced ? "replaced" : "added"}`,
            "success",
        );
    } catch (err) {
        console.error(err);
        setProjectSaveHint?.(err?.message || "Could not import molecule file", "danger");
    }
}

window.handleAudioFileInsert = handleAudioFileInsert;
