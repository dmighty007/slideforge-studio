// Presentation mode: laser pointer, spotlight, chalkboard and annotations.

let _presentationInk = null;
const _presentationToolsState = {
    spotlightEnabled: false,
};

function _presentationToolsElements() {
    return {
        wrapper: document.getElementById("canvas-wrapper"),
        chalkboard: document.getElementById("presentation-chalkboard"),
        laser: document.getElementById("presentation-laser-pointer"),
        chalkTools: document.getElementById("present-chalk-tools"),
        chalkIndicator: document.getElementById("present-chalk-indicator"),
        chalkColorChip: document.getElementById("present-chalk-color-chip"),
        chalkBtn: document.getElementById("present-chalk-btn"),
        laserBtn: document.getElementById("present-laser-btn"),
        clearBtn: document.getElementById("present-clear-chalk-btn"),
        presenterBtn: document.getElementById("present-presenter-btn"),
        colorInput: document.getElementById("present-chalk-color"),
        fullscreenBtn: document.getElementById("present-menu-fullscreen-btn"),
        exitBtn: document.getElementById("present-exit-btn"),
        menuToggle: document.getElementById("present-menu-toggle"),
        menu: document.getElementById("present-menu"),
        contextMenu: document.getElementById("present-context-menu"),
        contextLaserBtn: document.getElementById("present-context-laser-btn"),
        contextChalkBtn: document.getElementById("present-context-chalk-btn"),
        contextClearBtn: document.getElementById("present-context-clear-btn"),
        saveAnnotationsBtn: document.getElementById("present-save-annotations-btn"),
        undoAnnotationBtn: document.getElementById("present-undo-annotation-btn"),
        freezeAnnotationsBtn: document.getElementById("present-freeze-annotations-btn"),
        spotlightBtn: document.getElementById("present-spotlight-btn"),
        contextSaveBtn: document.getElementById("present-context-save-btn"),
        contextUndoBtn: document.getElementById("present-context-undo-btn"),
        contextFreezeBtn: document.getElementById("present-context-freeze-btn"),
        contextSpotlightBtn: document.getElementById("present-context-spotlight-btn"),
        contextFullscreenBtn: document.getElementById("present-context-fullscreen-btn"),
        contextExitBtn: document.getElementById("present-context-exit-btn"),
    };
}

function _updatePresentationToolButtons() {
    const {
        chalkBtn,
        laserBtn,
        contextChalkBtn,
        contextLaserBtn,
        fullscreenBtn,
        contextFullscreenBtn,
        freezeAnnotationsBtn,
        spotlightBtn,
        contextFreezeBtn,
        contextSpotlightBtn,
        menuToggle,
        chalkTools,
        chalkColorChip,
    } = _presentationToolsElements();
    chalkBtn?.classList.toggle("is-active", _presentationInk.chalkEnabled);
    laserBtn?.classList.toggle("is-active", _presentationInk.laserEnabled);
    contextChalkBtn?.classList.toggle("is-active", _presentationInk.chalkEnabled);
    contextLaserBtn?.classList.toggle("is-active", _presentationInk.laserEnabled);
    freezeAnnotationsBtn?.classList.toggle("is-active", _presentationInk.frozen);
    contextFreezeBtn?.classList.toggle("is-active", _presentationInk.frozen);
    spotlightBtn?.classList.toggle("is-active", _presentationToolsState.spotlightEnabled);
    contextSpotlightBtn?.classList.toggle("is-active", _presentationToolsState.spotlightEnabled);
    const fullscreen = !!document.fullscreenElement;
    fullscreenBtn?.classList.toggle("is-active", fullscreen);
    contextFullscreenBtn?.classList.toggle("is-active", fullscreen);
    menuToggle?.classList.toggle(
        "is-active",
        _presentationInk.chalkEnabled || _presentationInk.laserEnabled,
    );
    for (const button of [chalkBtn, laserBtn, freezeAnnotationsBtn, spotlightBtn, contextChalkBtn, contextLaserBtn, contextFreezeBtn, contextSpotlightBtn]) {
        button?.setAttribute("aria-pressed", String(button.classList.contains("is-active")));
    }
    const indicator = chalkTools?.querySelector("#present-chalk-indicator span");
    if (indicator) indicator.textContent = _presentationInk.frozen ? "Frozen" : "Chalk";
    if (chalkColorChip) {
        chalkColorChip.value = _presentationInk.color;
        chalkColorChip.style.boxShadow = `0 0 0 2px ${_presentationInk.color}`;
    }
}

function closePresentationMenus() {
    const { menu, contextMenu } = _presentationToolsElements();
    menu?.classList.add("hidden");
    contextMenu?.classList.add("hidden");
}

function togglePresentationMenu() {
    const { menu, contextMenu } = _presentationToolsElements();
    contextMenu?.classList.add("hidden");
    menu?.classList.toggle("hidden");
}

function openPresentationContextMenu(clientX, clientY) {
    const { contextMenu, menu } = _presentationToolsElements();
    if (!contextMenu) return;
    menu?.classList.add("hidden");
    contextMenu.classList.remove("hidden");
    const margin = 12;
    const width = contextMenu.offsetWidth || 220;
    const height = contextMenu.offsetHeight || 220;
    const left = Math.max(margin, Math.min(window.innerWidth - width - margin, clientX));
    const top = Math.max(margin, Math.min(window.innerHeight - height - margin, clientY));
    contextMenu.style.left = `${left}px`;
    contextMenu.style.top = `${top}px`;
}

function _resizePresentationChalkboard() {
    if (!document.body.classList.contains("play-mode-active")) return;
    const slideConfig = getPresentationPageSetupConfig();
    const width = Number(slideConfig.width) || 1024;
    const height = Number(slideConfig.height) || 768;
    const viewport = _getPresentationViewportSize();
    const scale = Math.max(0.1, Math.min(viewport.width / width, viewport.height / height));
    document.documentElement.style.setProperty("--presentation-scale", String(scale));
    document.documentElement.style.setProperty(
        "--presentation-offset-x",
        `${Math.max(0, (viewport.width - width * scale) / 2)}px`,
    );
    document.documentElement.style.setProperty(
        "--presentation-offset-y",
        `${Math.max(0, (viewport.height - height * scale) / 2)}px`,
    );
    _presentationInk?.selectSlide(currentSlideIndex);
    _presentationInk?.resize(width, height, scale);
}

function undoPresentationAnnotation() {
    _presentationInk.undo();
}

function savePresentationAnnotationsToSlide() {
    const slide = state?.slides?.[currentSlideIndex];
    _presentationInk.selectSlide(currentSlideIndex);
    _presentationInk.finish();
    if (!slide || !_presentationInk.strokes.length) return;
    const existing = Array.isArray(slide.whiteboardElements) ? slide.whiteboardElements : [];
    const next = _presentationInk.strokes.map((stroke, index) => ({
        id: `anno_present_${Date.now()}_${index}`,
        schemaVersion: 2,
        kind: "stroke",
        role: "presenter-pen",
        geometry: {
            points: (stroke.points || []).map(point => ({
                x: Math.round((Number(point.x) || 0) * 100) / 100,
                y: Math.round((Number(point.y) || 0) * 100) / 100,
                pressure: Math.round((point.pressure ?? 0.6) * 100) / 100,
                t: point.t || Date.now(),
            })),
        },
        style: {
            strokeColor: stroke.color || "#fff59d",
            strokeWidth: Number(stroke.width) || 5,
            strokeStyle: "solid",
            backgroundColor: "transparent",
            fillStyle: "none",
            roughness: 0,
            opacity: stroke.opacity ?? 0.95,
        },
        metadata: { source: "presentation-live-annotation" },
        zIndex: existing.length + index,
        opacity: stroke.opacity ?? 0.95,
        groupId: null,
        locked: false,
        visible: true,
        export: { includeInPdf: true, includeInPng: true, includeInSvg: true, flatten: false },
        presentation: { mode: "persistent", audienceVisible: true },
        animation: {
            type: "strokeDraw",
            delay: 0,
            duration: Math.max(500, (stroke.points || []).length * 7),
            sequence: null,
        },
    }));
    saveStateToUndo?.();
    slide.whiteboardElements = [...existing, ...next];
    // Replace just the saved ink. Rebuilding the entire slide restarts media and in-progress builds.
    const section = document.querySelector('#slides-container > section[data-slide-index="' + currentSlideIndex + '"]');
    if (section) {
        const { width, height } = getPresentationPageSetupConfig();
        const layer = _createSlideWhiteboardLayer(slide, width, height);
        section.querySelector(":scope > .whiteboard-slide-layer")?.remove();
        if (layer) section.appendChild(layer);
    }
    _presentationInk.discard();
    refreshPreviews?.();
    schedulePresentationAutosave?.(150);
}

function setPresentationFreezeAnnotations(enabled) {
    _presentationInk.freeze(!!enabled);
    _updatePresentationToolButtons();
}

function setPresentationSpotlightActive(enabled) {
    _presentationToolsState.spotlightEnabled = !!enabled;
    const { wrapper } = _presentationToolsElements();
    wrapper?.classList.toggle("presentation-spotlight-active", _presentationToolsState.spotlightEnabled);
    _updatePresentationToolButtons();
}

function setPresentationLaserActive(enabled) {
    _presentationInk.setTool(enabled ? "laser" : null);
    _updatePresentationToolButtons();
}

function setPresentationChalkActive(enabled) {
    _presentationInk.setTool(enabled ? "chalk" : null);
    _updatePresentationToolButtons();
}

function clearPresentationChalkboard() {
    _presentationInk.clear();
}

function resetPresentationTools() {
    _presentationInk.reset();
    _presentationRuntimeState.fullscreenExitExpectedUntil = 0;
    setPresentationSpotlightActive(false);
    closePresentationMenus();
}

async function _toggleShowFullscreen() {
    // Leaving fullscreen with F or the menu keeps the show and its temporary ink, like opening Presenter View.
    const entering = !document.fullscreenElement;
    _presentationRuntimeState.fullscreenExitExpectedUntil = entering ? 0 : Date.now() + 2500;
    await _syncBrowserFullscreen(entering);
    _updatePresentationToolButtons();
    closePresentationMenus();
}

function initPresentationTools() {
    if (_presentationInk) return;
    // Moving the pointer during a show brings up the menu button; it fades again after 2.5 s of stillness.
    let pointerTimer = null;
    document.addEventListener("pointermove", () => {
        if (!document.body.classList.contains("play-mode-active")) return;
        document.body.classList.add("presentation-pointer-active");
        clearTimeout(pointerTimer);
        pointerTimer = setTimeout(() => document.body.classList.remove("presentation-pointer-active"), 2500);
    }, { passive: true });
    const {
        wrapper,
        chalkboard,
        laser,
        chalkTools,
        chalkColorChip,
        chalkBtn,
        laserBtn,
        clearBtn,
        presenterBtn,
        colorInput,
        fullscreenBtn,
        exitBtn,
        menuToggle,
        contextLaserBtn,
        contextChalkBtn,
        contextClearBtn,
        saveAnnotationsBtn,
        undoAnnotationBtn,
        freezeAnnotationsBtn,
        spotlightBtn,
        contextSaveBtn,
        contextUndoBtn,
        contextFreezeBtn,
        contextSpotlightBtn,
        contextFullscreenBtn,
        contextExitBtn,
    } = _presentationToolsElements();
    if (!wrapper || !chalkboard) return;
    _presentationInk = createPresentationInk(chalkboard, laser, chalkTools,
        () => document.body.classList.contains("play-mode-active"),
        event => {
            if (!_presentationToolsState.spotlightEnabled) return;
            wrapper.style.setProperty("--spotlight-x", event.clientX + "px");
            wrapper.style.setProperty("--spotlight-y", event.clientY + "px");
        },
    );
    Reveal.on("slidechanged", event => {
        if (document.body.classList.contains("play-mode-active")) _presentationInk.selectSlide(event.indexh);
    });
    _updatePresentationToolButtons();

    chalkBtn?.addEventListener("click", () => {
        setPresentationChalkActive(!_presentationInk.chalkEnabled);
        closePresentationMenus();
    });
    laserBtn?.addEventListener("click", () => {
        setPresentationLaserActive(!_presentationInk.laserEnabled);
        closePresentationMenus();
    });
    clearBtn?.addEventListener("click", () => {
        clearPresentationChalkboard();
        closePresentationMenus();
    });
    saveAnnotationsBtn?.addEventListener("click", () => {
        savePresentationAnnotationsToSlide();
        closePresentationMenus();
    });
    undoAnnotationBtn?.addEventListener("click", () => {
        undoPresentationAnnotation();
        closePresentationMenus();
    });
    freezeAnnotationsBtn?.addEventListener("click", () => {
        setPresentationFreezeAnnotations(!_presentationInk.frozen);
        closePresentationMenus();
    });
    spotlightBtn?.addEventListener("click", () => {
        setPresentationSpotlightActive(!_presentationToolsState.spotlightEnabled);
        closePresentationMenus();
    });
    presenterBtn?.addEventListener("click", () => {
        openPresenterView();
        closePresentationMenus();
    });
    // Also in the right-click menu: the full menu's hint sends people there, and it had no Presenter View.
    document.getElementById("present-context-presenter-btn")?.addEventListener("click", () => {
        openPresenterView();
        closePresentationMenus();
    });
    colorInput?.addEventListener("input", event => {
        _presentationInk.color = event.target.value || "#fff59d";
        closePresentationMenus();
        _updatePresentationToolButtons();
    });
    chalkColorChip?.addEventListener("input", event => {
        _presentationInk.color = event.target.value || "#fff59d";
        if (colorInput) colorInput.value = _presentationInk.color;
        _updatePresentationToolButtons();
    });
    fullscreenBtn?.addEventListener("click", _toggleShowFullscreen);
    exitBtn?.addEventListener("click", () => {
        closePresentationMenus();
        togglePlayMode();
    });
    menuToggle?.addEventListener("click", event => {
        event.stopPropagation();
        togglePresentationMenu();
    });

    contextLaserBtn?.addEventListener("click", () => {
        setPresentationLaserActive(!_presentationInk.laserEnabled);
        closePresentationMenus();
    });
    contextChalkBtn?.addEventListener("click", () => {
        setPresentationChalkActive(!_presentationInk.chalkEnabled);
        closePresentationMenus();
    });
    contextClearBtn?.addEventListener("click", () => {
        clearPresentationChalkboard();
        closePresentationMenus();
    });
    contextSaveBtn?.addEventListener("click", () => {
        savePresentationAnnotationsToSlide();
        closePresentationMenus();
    });
    contextUndoBtn?.addEventListener("click", () => {
        undoPresentationAnnotation();
        closePresentationMenus();
    });
    contextFreezeBtn?.addEventListener("click", () => {
        setPresentationFreezeAnnotations(!_presentationInk.frozen);
        closePresentationMenus();
    });
    contextSpotlightBtn?.addEventListener("click", () => {
        setPresentationSpotlightActive(!_presentationToolsState.spotlightEnabled);
        closePresentationMenus();
    });
    contextFullscreenBtn?.addEventListener("click", _toggleShowFullscreen);
    contextExitBtn?.addEventListener("click", () => {
        closePresentationMenus();
        togglePlayMode();
    });

    document.addEventListener(
        "contextmenu",
        event => {
            if (!document.body.classList.contains("play-mode-active")) return;
            event.preventDefault();
            openPresentationContextMenu(event.clientX, event.clientY);
        },
        true,
    );
    // Swipe left or right with a finger: the next or previous step (Reveal's own swipe skipped the bullet and
    // animation steps, and in the editor it changed slides behind the editor's back; it is off).
    let swipe = null;
    // Browsers can dispatch a click even after a drag, including when the pen lost capture mid-stroke.
    let skipClick = false;
    let laserPress = null;
    wrapper.addEventListener("pointerdown", event => {
        if (!document.body.classList.contains("play-mode-active") || !event.isPrimary) return;
        const touch = event.pointerType === "touch";
        const start = { x: event.clientX, y: event.clientY, id: event.pointerId };
        skipClick = _presentationInk.chalkEnabled || (touch && _presentationInk.laserEnabled);
        laserPress = _presentationInk.laserEnabled ? start : null;
        swipe = touch && !skipClick && !event.target.closest(".play-mode-ui, [data-presentation-ui]") ? start : null;
    });
    wrapper.addEventListener("pointercancel", () => { swipe = laserPress = null; });
    wrapper.addEventListener("pointerup", event => {
        if (laserPress?.id === event.pointerId) {
            if (Math.hypot(event.clientX - laserPress.x, event.clientY - laserPress.y) > 5) skipClick = true;
            laserPress = null;
        }
        if (!swipe || swipe.id !== event.pointerId) return;
        const dx = event.clientX - swipe.x;
        const dy = event.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        skipClick = true;
        if (dx < 0) presentationNextStep();
        else presentationPrevStep();
    });
    // The mouse wheel steps through the presentation, as in PowerPoint; one step per flick of the wheel (a
    // trackpad sends a stream of small events).
    let wheelAt = 0;
    wrapper.addEventListener("wheel", event => {
        if (!document.body.classList.contains("play-mode-active") || event.ctrlKey) return;
        if (event.target.closest(".play-mode-ui, [data-presentation-ui]") || _presentationInk.drawing) return;
        const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
        if (Math.abs(delta) < 4) return;
        event.preventDefault();
        const now = Date.now();
        if (now - wheelAt < 450) {
            wheelAt = now;
            return;
        }
        wheelAt = now;
        if (delta > 0) presentationNextStep();
        else presentationPrevStep();
    }, { passive: false });
    wrapper.addEventListener("click", event => {
        if (!document.body.classList.contains("play-mode-active")) return;
        if (_presentationInk.chalkEnabled || event.target === chalkboard || event.button !== 0) return;
        if (skipClick && event.detail) return;
        if (event.target.closest?.(".play-mode-ui, [data-presentation-ui]")) return;
        presentationNextStep();
    });

    document.addEventListener("mousedown", event => {
        const { menu, contextMenu, menuToggle: toggle } = _presentationToolsElements();
        if (menu?.contains(event.target) || contextMenu?.contains(event.target) || toggle?.contains(event.target))
            return;
        closePresentationMenus();
    });

    document.addEventListener("keydown", event => {
        if (!document.body.classList.contains("play-mode-active")) return;
        // The recorder's dialogs keep their keys (typing a talk length moved slides); R and T are the recorder's.
        if (typeof showRecorderOwnsKey === "function" && showRecorderOwnsKey(event)) return;
        if (typeof handleShowRecorderKey === "function" && handleShowRecorderKey(event)) {
            event.preventDefault();
            return;
        }
        const key = String(event.key || "").toLowerCase();
        if (key !== "escape" && _presentationInk.isTyping(event)) return;
        if ((event.ctrlKey || event.metaKey || event.altKey) && key !== "z") return;
        if (event.repeat && ["b", "e", "l", "s", "m", "f", "p"].includes(key)) return;
        if (key === "escape") {
            event.preventDefault();
            closePresentationMenus();
            togglePlayMode();
        } else if (key === "b") {
            event.preventDefault();
            setPresentationChalkActive(!_presentationInk.chalkEnabled);
        } else if (key === "e") {
            event.preventDefault();
            _presentationInk.setTool(_presentationInk.erasing ? "chalk" : "eraser");
            _updatePresentationToolButtons();
        } else if (key === "l") {
            event.preventDefault();
            setPresentationLaserActive(!_presentationInk.laserEnabled);
        } else if (key === "x") {
            event.preventDefault();
            clearPresentationChalkboard();
        } else if ((event.ctrlKey || event.metaKey) && key === "z") {
            event.preventDefault();
            undoPresentationAnnotation();
        } else if (key === "s") {
            event.preventDefault();
            savePresentationAnnotationsToSlide();
        } else if (key === "m") {
            event.preventDefault();
            togglePresentationMenu();
        } else if (key === "f") {
            event.preventDefault();
            _toggleShowFullscreen();
        } else if (key === "p") {
            event.preventDefault();
            openPresenterView();
        } else if (["arrowright", "arrowdown", "pagedown", " "].includes(key)) {
            event.preventDefault();
            presentationNextStep();
        } else if (["arrowleft", "arrowup", "pageup"].includes(key)) {
            event.preventDefault();
            presentationPrevStep();
        } else if (key === "home" || key === "end") {
            event.preventDefault();
            // The first or last slide that is shown (a hidden one is stepped over).
            const count = state.slides?.length || 1;
            const edge = key === "home" ? presentationShownSlideFrom(-1, 1) : presentationShownSlideFrom(count, -1);
            presentationGoToSlide(edge >= 0 ? edge : key === "home" ? 0 : count - 1);
        }
    });
}
