// Commands: exporting (JSON, ZIP, PDF, PPTX, SVG) and importing presentations.

// ─── Export ───────────────────────────────────────────────────────────────────

async function exportJSON() {
    const filenameBase =
        (typeof currentPresentationTitle !== "undefined" && currentPresentationTitle
            ? currentPresentationTitle
            : "presentation"
        )
            .replace(/[^\w\-]+/g, "_")
            .replace(/^_+|_+$/g, "") || "presentation";
    const a = document.createElement("a");
    // The deck's name travels with it: an imported deck was named after its file ("deck").
    const title = typeof currentPresentationTitle !== "undefined" && currentPresentationTitle ? String(currentPresentationTitle) : "";
    const deck = JSON.parse(JSON.stringify(state));
    const leftOut = await inlineUploadedFilesForExport(deck);
    const payload = title ? { title, ...deck } : deck;
    // A file, not a data: link: with videos inside, the text is too long for a link.
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    a.setAttribute("href", blobUrl);
    a.setAttribute("download", `${filenameBase}.json`);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    if (leftOut.length) {
        const names = [...new Set(leftOut)].join(", ");
        showNotification?.(`Not in the JSON file, so missing on another computer: ${names}. They were too large or could not be read.`, "error");
    }
}

// Uploaded files go into the JSON file itself: the deck held only their address on this computer (/media/assets/…),
// so on another install, or the desktop app importing a deck made elsewhere, they were missing ("Unsupported Format").
// Pictures too, on the slides and behind them (each page of a PDF opened as slides is one), and a molecule's large
// structure and binary trajectory. Opening the file uploads all but the pictures again (migrateInlineVideoAssets);
// pictures stay in the deck, as inserted ones do. Returns the names of files that had to stay links.
const _UPLOAD_KINDS = { image: ["image", "image/png"], video: ["video", "video/mp4"], audio: ["audio", "audio/mpeg"], pdf: ["application", "application/pdf"] };
// Browsers hold at most 536 million characters in one text, and the file is written and read as one.
const MAX_JSON_EXPORT_CHARS = 480_000_000;

async function inlineUploadedFilesForExport(deck, maxChars = MAX_JSON_EXPORT_CHARS) {
    const leftOut = [];
    let chars = JSON.stringify(deck).length;
    const include = async (url, name, read) => {
        if (typeof url !== "string" || !/^(\/media\/assets\/|blob:)/.test(url)) return null;
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const size = Math.ceil(blob.size / 3) * 4; // as base64
            if (chars + size > maxChars) throw new Error("the JSON file would be too large");
            const text = await read(blob);
            chars += size;
            return text;
        } catch (error) {
            console.warn("File kept as a link in the JSON export:", url, error);
            leftOut.push(name);
            return null;
        }
    };
    const asDataUrl = (blob, type) =>
        new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob.type === type ? blob : blob.slice(0, blob.size, type));
        });

    const holders = (deck.slides || []).flatMap(slide => [slide.background, ...(slide.elements || [])]);
    for (const el of holders) {
        if (el?.type === "molecule") {
            const structure = await include(el.content, el.moleculeName || "a molecule", blob => blob.text());
            if (structure !== null) Object.assign(el, { content: structure, moleculeSourceType: "inline" });
            const motion = el.moleculeTrajectory;
            const frames = await include(motion?.url, motion?.name || "a trajectory", blob => asDataUrl(blob, "application/octet-stream"));
            if (frames !== null) motion.url = frames;
            continue;
        }
        if (!Object.hasOwn(_UPLOAD_KINDS, el?.type)) continue;
        const [kind, fallbackType] = _UPLOAD_KINDS[el.type];
        const content = await include(el.content, el.name || el.fileName || `a file (${el.type})`, blob =>
            asDataUrl(blob, blob.type.startsWith(`${kind}/`) ? blob.type : el.localMimeType || fallbackType),
        );
        if (content === null) continue;
        el.content = content;
        delete el.videoWebm; // a copy on this computer only; the importing app makes its own
        delete el.audioWebm;
    }
    return leftOut;
}

function exportPresentationJson() {
    exportJSON();
}

// Imports never go into a different project that happens to be open. Importing the same file again updates the tab
// it was opened in, as long as that tab was not edited since (findOpenProjectTabForImport).
let _importProjectRollback = null;

async function startNewProjectForImport(file = null) {
    const previousId = typeof currentPresentationId !== "undefined" ? currentPresentationId : null;
    const existingTab = file?.name ? window.findOpenProjectTabForImport?.(file.name) : null;

    if (existingTab && existingTab.id) {
        try {
            if (previousId && String(previousId) !== String(existingTab.id)) {
                await autosavePresentationNow();
            }
        } catch (err) {
            console.warn("Could not save the open project before switching to import target tab:", err);
        }
        if (String(currentPresentationId) !== String(existingTab.id) && typeof loadProjectById === "function") {
            await loadProjectById(existingTab.id);
        }
        _importProjectRollback = {
            mode: "reused",
            previousId,
            reusedId: existingTab.id,
            reusedSnapshot:
                typeof getPersistableState === "function"
                    ? {
                          state: JSON.parse(JSON.stringify(getPersistableState())),
                          title: typeof currentPresentationTitle !== "undefined" ? currentPresentationTitle : existingTab.title,
                          slideIndex: typeof currentSlideIndex !== "undefined" ? currentSlideIndex : 0,
                      }
                    : null,
        };
        if (file?.name) window.setProjectTabImportSource?.(existingTab.id, file.name);
        return { reused: true, presentationId: existingTab.id, title: existingTab.title };
    }

    const localSnapshot =
        !previousId && typeof getPersistableState === "function"
            ? {
                  state: JSON.parse(JSON.stringify(getPersistableState())),
                  title: typeof currentPresentationTitle !== "undefined" ? currentPresentationTitle : "Untitled Presentation",
                  slideIndex: typeof currentSlideIndex !== "undefined" ? currentSlideIndex : 0,
              }
            : null;
    try {
        if (previousId) await autosavePresentationNow();
    } catch (err) {
        console.warn("Could not save the open project before importing:", err);
    }
    const created = await createNewProject({ offerUndo: false });
    if (created === false) throw new Error(currentAuthUser ? "the open project could not be saved first" : "sign in to import a presentation");
    const createdId = typeof currentPresentationId !== "undefined" ? currentPresentationId : null;
    if (createdId && file?.name) {
        window.setProjectTabImportSource?.(createdId, file.name);
    }
    _importProjectRollback =
        createdId && createdId !== previousId
            ? { mode: "created", previousId, createdId, localSnapshot: null }
            : localSnapshot
              ? { mode: "local", previousId: null, createdId: null, localSnapshot }
              : null;
    return { reused: false, presentationId: createdId };
}

function clearImportProjectRollback() {
    _importProjectRollback = null;
}

async function rollbackFailedImportProject() {
    const rollback = _importProjectRollback;
    _importProjectRollback = null;
    if (!rollback) return;
    if (rollback.mode === "reused" && rollback.reusedId) {
        if (rollback.reusedSnapshot && String(currentPresentationId) === String(rollback.reusedId)) {
            state = rollback.reusedSnapshot.state;
            normalizeStateIds?.();
            currentSlideIndex = Math.max(0, Math.min(rollback.reusedSnapshot.slideIndex || 0, (state.slides?.length || 1) - 1));
            setCurrentPresentationTitle?.(rollback.reusedSnapshot.title);
            syncPresentationThemeFromState?.({ persist: false });
            syncPresentationPageSetup?.();
            clearSelection?.();
            renderSlidesFromState?.();
            buildPropertiesPanel?.({ immediate: true });
            updateSlideCounter?.();
        }
        if (rollback.previousId && String(rollback.previousId) !== String(currentPresentationId) && typeof loadProjectById === "function") {
            await loadProjectById(rollback.previousId).catch(() => {});
        }
        return;
    }
    if (rollback.createdId && typeof currentPresentationId !== "undefined" && currentPresentationId === rollback.createdId) {
        clearTimeout(_autosaveTimer);
        currentPresentationId = null;
        _lastPersistedFingerprint = "";
        _lastPersistedTitle = "";
        _saveConflict = null;
        window.forgetProjectTab?.(rollback.createdId);
        try {
            await _presentationRequest?.(`/api/presentations/${rollback.createdId}/`, { method: "DELETE" });
        } catch (_err) {}
        if (rollback.previousId && typeof loadProjectById === "function") {
            await loadProjectById(rollback.previousId).catch(() => {});
        } else if (typeof _startForgetCurrentProject === "function") {
            _startForgetCurrentProject();
        }
        return;
    }
    if (rollback.localSnapshot) {
        state = rollback.localSnapshot.state;
        normalizeStateIds?.();
        currentSlideIndex = Math.max(0, Math.min(rollback.localSnapshot.slideIndex || 0, (state.slides?.length || 1) - 1));
        setCurrentPresentationTitle?.(rollback.localSnapshot.title);
        syncPresentationThemeFromState?.({ persist: false });
        syncPresentationPageSetup?.();
        clearSelection?.();
        saveLocalPresentationNow?.();
        renderSlidesFromState?.();
        buildPropertiesPanel?.({ immediate: true });
        updateSlideCounter?.();
    }
}
window.clearImportProjectRollback = clearImportProjectRollback;
window.rollbackFailedImportProject = rollbackFailedImportProject;

// The name for an imported deck: its own, or with "(imported)" when a saved deck already has that name, so the
// two can be told apart in Recent. When re-importing into an already-open tab for the same file, keep that tab's title.
async function uniqueImportTitle(title, file = null) {
    const base = String(title || "").trim() || "Imported Presentation";
    const existingTab = file?.name ? window.findOpenProjectTabForImport?.(file.name) : null;
    if (existingTab) return existingTab.title || base;
    // Saved projects belong to a signed-in user: with nobody signed in there are none to clash with, and asking
    // for the list only earns a 401.
    if (typeof _backendApiAvailable === "undefined" || !_backendApiAvailable || typeof listSavedProjects !== "function") return base;
    if (typeof currentAuthUser === "undefined" || !currentAuthUser) return base;
    try {
        const taken = new Set((await listSavedProjects()).map(project => String(project.title || "").trim().toLowerCase()));
        if (!taken.has(base.toLowerCase())) return base;
        for (let n = 1; n < 100; n += 1) {
            const candidate = n === 1 ? `${base} (imported)` : `${base} (imported ${n})`;
            if (!taken.has(candidate.toLowerCase())) return candidate;
        }
    } catch (_err) {}
    return base;
}

// Equations given as LaTeX only (latexSrc, no drawn content): drawn now with KaTeX, as the equation dialog draws
// them. A deck written by a script or by hand (the slide-making skill's decks) can carry just the LaTeX; it showed
// as raw "\frac{...}" text.
function renderImportedEquations(deck) {
    if (typeof katex === "undefined") return;
    (deck?.slides || []).forEach(slide =>
        (slide?.elements || []).forEach(el => {
            if (!el || (el.type !== "equation" && el.type !== "latex") || typeof el.latexSrc !== "string" || !el.latexSrc.trim()) return;
            if (typeof el.content === "string" && el.content.trim() && el.content.trim() !== el.latexSrc.trim()) return;
            try {
                el.content = katex.renderToString(el.latexSrc, { throwOnError: false, displayMode: el.displayMode !== false });
            } catch (_error) {
                // the LaTeX stays as text
            }
        }),
    );
}

// A SlideHelix .json export (or a deck from the PDF bridge), imported into a project of its own: from the file
// picker, or a file given on the command line (open-requests.js).
async function importPresentationJsonFile(file, { asExample = false } = {}) {
    try {
        const imported = JSON.parse(await file.text());
        let importedState = null;
        if (_looksLikeBridgeExport(imported)) {
            importedState = _convertBridgeExportToEditorState(imported);
        } else if (Array.isArray(imported?.slides) && imported.slides.length && imported.slides.every(slide => slide && typeof slide === "object")) {
            const { title: _exportedTitle, ...deck } = imported; // the name is the project's, not part of the deck
            importedState = {
                ...deck,
                presentationTheme: imported.presentationTheme || state.presentationTheme || "blank",
            };
        }
        if (!importedState) {
            throw new Error("Unsupported presentation JSON format.");
        }
        const baseTitle = imported.title || file.name.replace(/\.json$/i, "");
        const importSource = asExample ? null : file;
        const title = await uniqueImportTitle(baseTitle, importSource);
        await startNewProjectForImport(importSource);
        state = importedState;
        normalizeStateIds();
        renderImportedEquations(state);
        currentSlideIndex = 0;
        if (typeof setCurrentPresentationTitle === "function") setCurrentPresentationTitle(title);
        if (typeof syncPresentationPageSetup === "function") syncPresentationPageSetup();
        applyPresentationTheme(state.presentationTheme, { persist: false });
        resetUndoHistory?.();
        // Videos, sounds and molecules carried in the file are uploaded into this install (the last opened deck's run is done).
        if (typeof migrateInlineVideoAssets === "function") {
            window.__inlineVideoMigrationPromise = null;
            await migrateInlineVideoAssets().catch(err => {
                console.warn("Imported files stay inline:", err);
                showNotification?.(err.message, "info");
            });
        }
        renderSlidesFromState();
        updateSlideCounter();
        if (currentPresentationId && importSource?.name) window.setProjectTabImportSource?.(currentPresentationId, importSource.name);
        // Saved into the project just made for it. It used to be copied into a second new project, which
        // left the first behind as an empty "Untitled Presentation".
        if (typeof autosavePresentationNow === "function" && typeof currentPresentationId !== "undefined" && currentPresentationId) {
            await autosavePresentationNow();
        } else {
            schedulePresentationAutosave?.(0);
        }
        clearImportProjectRollback();
        return true;
    } catch (err) {
        // Back to the project that was open: the one made for the import would stay behind, empty or broken.
        await rollbackFailedImportProject();
        if (asExample) throw err;
        setProjectSaveHint?.(`Invalid JSON file: ${err.message}`, "danger");
        if (typeof showNotification === "function") showNotification(`${file.name} could not be opened: ${err.message}`, "error");
        return false;
    }
}

function importPresentationJson() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = e => {
        const file = e.target.files?.[0];
        if (file) importPresentationJsonFile(file);
    };
    input.click();
}

function exportPresentationZip() {
    if (typeof exportZip === "function") {
        exportZip();
    } else {
        console.error("exportZip function not found. Ensure export.js is loaded.");
    }
}

function exportPresentationPDF() {
    if (typeof exportPDF === "function") {
        exportPDF();
    } else {
        console.error("exportPDF function not found. Ensure export.js is loaded.");
    }
}

function exportPresentationPPTX() {
    if (typeof exportPPTX === "function") {
        exportPPTX();
    } else {
        console.error("exportPPTX function not found. Ensure export.js is loaded.");
    }
}

function exportPresentationSceneSVG() {
    if (typeof window.exportCurrentSlideSceneSVG === "function") {
        window.exportCurrentSlideSceneSVG();
    } else {
        console.error("exportCurrentSlideSceneSVG function not found. Ensure rendering export engine is loaded.");
    }
}

function triggerImportPptx() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pptx";
    input.onchange = e => {
        const file = e.target.files[0];
        if (!file) return;
        if (typeof importPptx === "function") {
            importPptx(file);
        } else {
            alert("PPTX Importer not loaded!");
        }
    };
    input.click();
}
