// Open project sessions live in memory; the existing persistence layer still owns saving.
const _openProjectTabs = new Map();
let _projectTabBusy = false;

function registerProjectTab() {
    if (!currentPresentationId || !currentAuthUser) return;
    const id = String(currentPresentationId);
    const tab = _openProjectTabs.get(id) || { id, snapshot: null, importedFileKey: "" };
    tab.title = currentPresentationTitle;
    _openProjectTabs.set(id, tab);
    renderProjectTabs();
}

function setProjectTabImportSource(id, fileName) {
    if (!id || !fileName) return;
    if (String(id) === String(currentPresentationId)) registerProjectTab();
    const tab = _openProjectTabs.get(String(id));
    if (tab) {
        tab.importedFileKey = String(fileName).trim().toLowerCase();
        tab.importedContent = String(id) === String(currentPresentationId) ? _importedContentKey(getPersistableState()) : "";
    }
}

// What a user edits, without what the app fills in by itself after an import (measured heights, text documents).
function _importedContentKey(deck) {
    return JSON.stringify([
        deck.presentationTheme,
        deck.pageSetup,
        (deck.slides || []).map(slide => [
            slide.notes, slide.hidden, slide.background, slide.masterId, slide.transition,
            (slide.elements || []).map(({ height, textDocument, _textDocumentSourceContent, ...el }) => el),
        ]),
    ]);
}

// Still exactly what its file gave: importing the file again loses nothing.
function _isUneditedImport(tab) {
    const current = tab.id === String(currentPresentationId);
    if (!tab.importedContent || (!current && !tab.snapshot)) return false;
    if ((current ? undoStack : tab.snapshot.undo).length) return false;
    return _importedContentKey(current ? getPersistableState() : tab.snapshot.state) === tab.importedContent;
}

// The open tab that importing this file again may update: one made from a file of that name and not edited since. A
// tab was also taken for having the file's name as its title, or after edits: importing "talk.pptx" then replaced a
// hand-made deck called "talk", or the user's changes, with no question and no undo.
function findOpenProjectTabForImport(fileName) {
    if (typeof currentPresentationId !== "undefined" && currentPresentationId) {
        registerProjectTab();
    }
    const fileKey = String(fileName || "").trim().toLowerCase();
    const tabs = [..._openProjectTabs.values()];
    tabs.sort((a, b) => (b.id === String(currentPresentationId)) - (a.id === String(currentPresentationId)));
    return (fileKey && tabs.find(tab => tab.importedFileKey === fileKey && _isUneditedImport(tab))) || null;
}

window.setProjectTabImportSource = setProjectTabImportSource;
window.findOpenProjectTabForImport = findOpenProjectTabForImport;

function updateProjectTabTitle() {
    const tab = _openProjectTabs.get(String(currentPresentationId));
    if (!tab) return;
    tab.title = currentPresentationTitle;
    // Keep the button nodes: a title field blurs before a tab click, and replacing
    // that tab on blur would swallow the click.
    const button = document.getElementById(`project-tab-${tab.id}`);
    if (button) {
        button.textContent = button.title = tab.title;
        button.nextElementSibling?.setAttribute("aria-label", `Close ${tab.title}`);
    }
}

function captureProjectTab() {
    if (!currentPresentationId) return;
    registerProjectTab();
    const tab = _openProjectTabs.get(String(currentPresentationId));
    if (!tab) return;
    tab.snapshot = {
        state: structuredClone(getPersistableState()), slide: currentSlideIndex,
        undo: undoStack.slice(), redo: redoStack.slice(),
        version: currentPresentationAutosaveVersion,
        fingerprint: _lastPersistedFingerprint, persistedTitle: _lastPersistedTitle,
        conflict: _saveConflict,
    };
}

function restoreProjectTab(id) {
    const tab = _openProjectTabs.get(String(id));
    if (!tab?.snapshot) return false;
    const saved = tab.snapshot;
    ++_presentationLoadGeneration;
    clearTimeout(_autosaveTimer);
    setPresentationHydrating(true);
    try {
        currentPresentationId = tab.id;
        currentPresentationAutosaveVersion = saved.version;
        state = structuredClone(saved.state);
        currentSlideIndex = Math.min(saved.slide, state.slides.length - 1);
        undoStack = saved.undo.slice();
        redoStack = saved.redo.slice();
        _lastPersistedFingerprint = saved.fingerprint;
        _lastPersistedTitle = saved.persistedTitle;
        _saveConflict = saved.conflict;
        setCurrentPresentationTitle(tab.title);
        localStorage.setItem(PRESENTATION_STORAGE_KEY, tab.id);
        clearSelection?.();
        applyPresentationTheme(state.presentationTheme, { persist: false });
        syncPresentationPageSetup?.();
        renderSlidesFromState?.();
        updateSlideCounter?.();
        setProjectSaveHint(_saveConflict ? _saveConflictMessage() : _persistedStateIsCurrent() ? "All changes saved" : "Unsaved changes", _saveConflict ? "danger" : "muted");
    } finally {
        setPresentationHydrating(false);
    }
    if (!_saveConflict && !_persistedStateIsCurrent()) schedulePresentationAutosave(300);
    renderProjectTabs();
    return true;
}

function forgetProjectTab(id) {
    _openProjectTabs.delete(String(id));
    renderProjectTabs();
}

function clearProjectTabs() {
    _openProjectTabs.clear();
    renderProjectTabs();
}

async function activateProjectTab(id) {
    if (_projectTabBusy || String(currentPresentationId) === String(id)) return;
    _projectTabBusy = true;
    renderProjectTabs();
    try {
        window.closeEditorDialogs?.({ all: true });
        await loadProjectById(id);
    } catch (error) {
        showNotification?.(`Could not open project: ${error.message}`, "error");
    } finally {
        _projectTabBusy = false;
        renderProjectTabs();
        document.getElementById(`project-tab-${currentPresentationId}`)?.focus();
    }
}

async function closeProjectTab(id) {
    if (_projectTabBusy) return;
    const key = String(id);
    if (String(currentPresentationId) !== key) {
        const tab = _openProjectTabs.get(key);
        if (tab?.snapshot && (tab.snapshot.fingerprint !== JSON.stringify(tab.snapshot.state) || tab.title !== tab.snapshot.persistedTitle)) {
            await activateProjectTab(key);
            showNotification?.("Save this project's changes before closing its tab.", "info");
            return;
        }
        forgetProjectTab(key);
        return;
    }
    _projectTabBusy = true;
    renderProjectTabs();
    try {
        await _saveOpenProjectBeforeSwitch();
        if (!_persistedStateIsCurrent() || _saveConflict) {
            showNotification?.("Save this project's changes before closing its tab.", "info");
            return;
        }
        const ids = [..._openProjectTabs.keys()];
        const index = ids.indexOf(key);
        const next = ids[index + 1] || ids[index - 1];
        if (next && !await loadProjectById(next)) return;
        forgetProjectTab(key);
        if (!next) {
            _startForgetCurrentProject();
            openStartScreen();
        }
    } catch (error) {
        showNotification?.(`Could not close project: ${error.message}`, "error");
    } finally {
        _projectTabBusy = false;
        renderProjectTabs();
        document.getElementById(`project-tab-${currentPresentationId}`)?.focus();
    }
}

// Ctrl+W: close the open project like its tab's ×, the only one too (the home screen opens). False when no saved
// project is open (local mode, or the home screen), so there is nothing to close.
function closeCurrentProjectTab() {
    if (!currentPresentationId || !_openProjectTabs.has(String(currentPresentationId))) return false;
    document.activeElement?.blur?.(); // an edit in progress (a text box, the title field) commits before the save
    closeProjectTab(currentPresentationId);
    return true;
}
window.closeCurrentProjectTab = closeCurrentProjectTab;

function renderProjectTabs() {
    const strip = document.getElementById("project-tabs");
    if (!strip) return;
    // One open project needs no tabs: the title field already names it. Ctrl+W closes it all the same.
    strip.hidden = _openProjectTabs.size < 2;
    strip.replaceChildren();
    for (const tab of _openProjectTabs.values()) {
        const active = tab.id === String(currentPresentationId);
        const item = document.createElement("div");
        item.className = `project-tab${active ? " is-active" : ""}`;
        item.setAttribute("role", "presentation");
        const button = document.createElement("button");
        button.type = "button";
        button.id = `project-tab-${tab.id}`;
        button.className = "project-tab__select";
        button.textContent = tab.title || "Untitled Presentation";
        button.title = button.textContent;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(active));
        button.setAttribute("aria-controls", "editor-shell");
        button.tabIndex = active ? 0 : -1;
        button.disabled = _projectTabBusy;
        button.onclick = () => activateProjectTab(tab.id);
        button.onkeydown = event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End", "Delete"].includes(event.key)) return;
            event.preventDefault();
            if (event.key === "Delete") { closeProjectTab(tab.id); return; }
            const ids = [..._openProjectTabs.keys()];
            const index = ids.indexOf(tab.id);
            const next = event.key === "Home" ? ids[0] : event.key === "End" ? ids.at(-1) : ids[(index + (event.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
            activateProjectTab(next);
        };
        const close = document.createElement("button");
        close.type = "button";
        close.className = "project-tab__close";
        close.textContent = "×";
        close.setAttribute("aria-label", `Close ${tab.title}`);
        close.title = "Close tab";
        close.disabled = _projectTabBusy;
        close.onclick = () => closeProjectTab(tab.id);
        item.append(button, close);
        strip.append(item);
    }
    strip.querySelector('.is-active')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
