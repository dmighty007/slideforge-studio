// What a slide shows after each click of its show, without playing it: for the editor's step preview, the thumbnails and
// the exports that hold still (PDF, PNG, SVG). Objects that replace each other are drawn on top of each other otherwise.

const EXPORT_STAGE_KEY = "slidehelix.export.animationStage";
const EXPORT_STAGES = ["end", "start", "steps", "all"];

// Slide id -> the step chosen for it: clicks played, "end" for all of them, or null for all objects.
const _stageOfSlide = new Map();
let _stageSelection = "";
let _stageRestore = null;
let _stageSyncFrame = 0;
let _stageObserver = null;

function getExportStage() {
    try {
        const stored = localStorage.getItem(EXPORT_STAGE_KEY);
        return EXPORT_STAGES.includes(stored) ? stored : "end";
    } catch (_error) {
        return "end";
    }
}

function setExportStage(value) {
    try {
        localStorage.setItem(EXPORT_STAGE_KEY, EXPORT_STAGES.includes(value) ? value : "end");
    } catch (_error) { /* storage blocked: the default applies */ }
}

function _timelineAnimations(el) {
    const config = typeof normalizeElementAnimationConfig === "function" ? normalizeElementAnimationConfig(el) : el?.animation;
    return (Array.isArray(config?.timelines) ? config.timelines : []).flatMap(timeline => timeline?.animations || []);
}

// The clicks of a slide in the order the show plays them.
function getSlideSteps(slideIndex) {
    const build = {
        bulletSteps: _getBulletRevealSteps(slideIndex),
        clickGroups: _groupAnimatedEntries(_getAnimatedSlideEntries(slideIndex)),
        advancedClickGroups: _getAdvancedAnimationClickGroups(slideIndex),
    };
    _attachBulletBoxEntrances(build);
    const played = group => ({ basic: [], advanced: [], ...group });
    return [
        ...build.bulletSteps.map(step =>
            played({ rows: step.rows, [step.entrance?.kind || "basic"]: step.entrance?.group?.entries || [] }),
        ),
        ...build.clickGroups.map(group => played({ basic: group.entries })),
        ...build.advancedClickGroups.map(group => played({ advanced: group.entries })),
    ];
}

// How an object looks after the animations in `done` and before `next`: only what differs from the object as drawn.
function _lookAfter(done, next) {
    if (!done.length && !next) return null;
    const engine = new AnimationEngine();
    const stand = document.createElement("div");
    const endOf = animation => (Number(animation.startTime ?? animation.delay) || 0) + (Number(animation.duration) || 0);
    let text = null;
    try {
        done.forEach(({ animations }) =>
            [...animations].sort((a, b) => endOf(a) - endOf(b)).forEach(animation => {
                engine._applyAnimationFinal(stand, animation);
                if (animation.type === "textMorph" && animation.endText) text = animation.endText;
            }),
        );
        if (next) engine._applyAnimationInitial(stand, next);
        if (next?.type === "write") stand.style.opacity = "0"; // nothing is written yet
    } catch (_error) {
        return null; // an effect that needs the real object: shown as drawn
    }
    const look = {};
    const opacity = stand.style.opacity === "" ? 1 : Number(stand.style.opacity);
    if (opacity < 1) look.opacity = opacity;
    if (stand.style.transform) {
        const matrix = new DOMMatrix(stand.style.transform);
        const still = new DOMMatrix();
        const moved = ["m11", "m12", "m21", "m22", "m41", "m42"].some(key => Math.abs(matrix[key] - still[key]) > (key[1] === "4" ? 0.5 : 0.002));
        if (moved) look.matrix = matrix;
    }
    for (const property of ["color", "backgroundColor", "fill", "stroke"]) {
        if (stand.style[property]) look[property] = stand.style[property];
    }
    if (text !== null) look.text = text;
    return Object.keys(look).length ? look : null;
}

// Element id -> its look after `clicks` clicks, for the objects that differ from how they are drawn.
function getSlideLooks(slideIndex, clicks, steps = getSlideSteps(slideIndex)) {
    if (clicks === "end") clicks = steps.length;
    const slide = state.slides?.[slideIndex];
    const looks = new Map();
    const waiting = new Set(steps.slice(clicks).flatMap(step => step.basic.map(entry => entry.el.id)));
    (slide?.elements || []).forEach(el => {
        if (waiting.has(el.id)) {
            looks.set(el.id, { opacity: 0 });
            return;
        }
        const start = _timelineAnimations(el).filter(animation => animation?.trigger !== "on-click");
        const own = step => step.advanced.filter(entry => entry.el.id === el.id).map(entry => entry.animation);
        const done = [start, ...steps.slice(0, clicks).map(own)].filter(list => list.length).map(animations => ({ animations }));
        const look = _lookAfter(done, steps.slice(clicks).flatMap(own)[0]);
        if (look) looks.set(el.id, look);
    });
    return looks;
}

// Gives a drawn object its look. Returns what puts it back.
function applyElementLook(node, look) {
    if (!node || !look) return () => {};
    const before = node.style.cssText;
    if (look.opacity !== undefined) node.style.opacity = String(look.opacity);
    if (look.matrix) node.style.transform = `${node.style.transform || ""} ${look.matrix}`.trim();
    for (const property of ["color", "backgroundColor", "fill", "stroke"]) {
        if (look[property]) node.style[property] = look[property];
    }
    const host = look.text !== undefined ? node.querySelector(".text-element-content") : null;
    const html = host?.innerHTML;
    if (host) host.textContent = look.text;
    return () => {
        node.style.cssText = before;
        if (host) host.innerHTML = html;
    };
}

function _hideRows(steps, clicks, except = new Set()) {
    const rows = steps
        .slice(clicks)
        .flatMap(step => step.rows || [])
        .filter(row => !except.size || !except.has(row.closest(".canvas-element")?.id));
    const before = rows.map(row => row.style.visibility);
    rows.forEach(row => (row.style.visibility = "hidden"));
    return () => rows.forEach((row, index) => (row.style.visibility = before[index]));
}

// The slide as it stands after `clicks` clicks ("end": all of them), for a picture of it. Returns what puts it back.
function showSlideStage(slideIndex, section, clicks) {
    const steps = getSlideSteps(slideIndex);
    const count = clicks === "end" ? steps.length : clicks;
    const undo = [_hideRows(steps, count)];
    getSlideLooks(slideIndex, count, steps).forEach((look, id) =>
        undo.push(applyElementLook(section.querySelector(`[id="${CSS.escape(id)}"]`), look)),
    );
    return () => undo.reverse().forEach(run => run());
}

// The stages a still export draws of a slide (null: every object, as in the editor).
function getExportStagesOfSlide(slideIndex, setting = getExportStage()) {
    if (setting === "all") return [null];
    if (setting === "start") return [0];
    if (setting === "steps") return Array.from({ length: getSlideSteps(slideIndex).length + 1 }, (_, clicks) => clicks);
    return ["end"];
}

// The one stage a picture of the current slide shows: the step chosen in the editor, or else the export setting.
function getExportStageOfPicture(slideIndex) {
    const chosen = _stageOfSlide.get(state.slides?.[slideIndex]?.id);
    if (chosen !== undefined && chosen !== null) return chosen; // "All objects" is for editing: exports have their own
    return getExportStagesOfSlide(slideIndex).at(-1);
}

// The slide's elements as the SVG export draws them.
function getSlideElementsAtStage(slideIndex, clicks) {
    const elements = state.slides?.[slideIndex]?.elements || [];
    if (clicks === null) return elements;
    const steps = getSlideSteps(slideIndex);
    const looks = getSlideLooks(slideIndex, clicks === "end" ? steps.length : clicks, steps);
    return elements
        .filter(el => looks.get(el.id)?.opacity !== 0)
        .map(el => {
            const matrix = looks.get(el.id)?.matrix;
            return matrix ? { ...el, x: (Number(el.x) || 0) + matrix.e, y: (Number(el.y) || 0) + matrix.f } : el;
        });
}

/* ---- The editor's step preview ---- */

function _currentSection() {
    const id = state.slides?.[currentSlideIndex]?.id;
    return id ? document.querySelector(`#slides-container > section[id="${CSS.escape(id)}"]`) : null;
}

function hideAnimationStage() {
    _stageObserver?.disconnect();
    _stageRestore?.();
    _stageRestore = null;
}

// The step the editor shows. Unless chosen: as the slide opens when objects leave during the show, since what comes in
// their place lies on top of them, and otherwise all objects (nothing is hidden that could simply be edited).
function _editorStage(slide, steps) {
    if (_stageOfSlide.has(slide.id)) return _stageOfSlide.get(slide.id);
    return [...getSlideLooks(currentSlideIndex, "end", steps).values()].some(look => look.opacity === 0) ? 0 : null;
}

// Selected objects show as they are, to be edited: also one selected in the layers list that is hidden at this step, and
// one that has just been given an entrance.
function syncStageSelection() {
    const selection = (state.selectedIds || []).join("|");
    if (selection === _stageSelection) return;
    _stageSelection = selection;
    if (_stageRestore) syncAnimationStage();
}

function _showStage(steps, chosen) {
    hideAnimationStage();
    const slide = state.slides?.[currentSlideIndex];
    const section = _currentSection();
    if (chosen === null || !section) return;
    const selected = new Set(state.selectedIds || []);
    _stageSelection = [...selected].join("|");
    const count = chosen === "end" ? steps.length : Math.min(chosen, steps.length);
    const undo = [_hideRows(steps, count, selected)];
    getSlideLooks(currentSlideIndex, count, steps).forEach((look, id) => {
        const node = section.querySelector(`[id="${CSS.escape(id)}"]`);
        const el = slide.elements.find(item => item.id === id);
        // Colours and words stay as edited here.
        if (!node || selected.has(id) || (look.opacity === undefined && !look.matrix)) return;
        if (look.opacity !== undefined) node.style.setProperty("opacity", String(look.opacity), "important");
        if (look.matrix) node.style.transform = `${canvasElementTransform(el)} ${look.matrix}`;
        if (look.opacity === 0) node.classList.add("sf-stage-away");
        undo.push(() => {
            node.classList.remove("sf-stage-away");
            node.style.opacity = el.styles?.opacity ?? "";
            if (look.matrix) node.style.transform = canvasElementTransform(el);
        });
    });
    _stageRestore = () => undo.forEach(run => run());
    // Objects drawn anew by an edit come back as they are: give them their look again.
    _stageObserver = _stageObserver || new MutationObserver(records => {
        if (records.some(record => record.target.id === "slides-container" || record.target.tagName === "SECTION")) syncAnimationStage();
    });
    _stageObserver.observe(document.getElementById("slides-container"), { childList: true, subtree: true });
}

function _buildStageBar() {
    const bar = document.createElement("div");
    bar.id = "animation-stage-bar";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Animation step shown in the editor");
    bar.title = "Show the slide as it is at one step of its animations. The show itself does not change.";
    const move = by => {
        const select = bar.querySelector("select");
        const index = Math.max(0, Math.min(select.options.length - 1, select.selectedIndex + by));
        if (index === select.selectedIndex) return;
        select.selectedIndex = index;
        select.dispatchEvent(new Event("change"));
    };
    const button = (icon, label, by) => {
        const node = document.createElement("button");
        node.type = "button";
        node.setAttribute("aria-label", label);
        node.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
        node.addEventListener("click", () => move(by));
        return node;
    };
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Animation step");
    select.addEventListener("change", () => setAnimationStage(select.value === "all" ? null : select.value === "end" ? "end" : Number(select.value)));
    bar.append(button("fa-chevron-left", "Previous animation step", -1), select, button("fa-chevron-right", "Next animation step", 1));
    document.getElementById("canvas-wrapper").parentElement.append(bar);
    return bar;
}

// null: all objects; a number of clicks; or "end".
function setAnimationStage(clicks) {
    const slide = state.slides?.[currentSlideIndex];
    if (!slide) return;
    _stageOfSlide.set(slide.id, clicks);
    syncAnimationStage({ now: true });
}

function _syncAnimationStageNow() {
    _stageSyncFrame = 0;
    if (document.body.classList.contains("play-mode-active") || document.body.classList.contains("exporting-slides")) return;
    const slide = state.slides?.[currentSlideIndex];
    const steps = slide ? getSlideSteps(currentSlideIndex) : [];
    if (!steps.length && slide) _stageOfSlide.delete(slide.id);
    const stage = steps.length ? _editorStage(slide, steps) : null;
    const bar = document.getElementById("animation-stage-bar") || (steps.length ? _buildStageBar() : null);
    if (bar) {
        bar.hidden = !steps.length;
        const options = [
            ["all", "All objects"],
            ["0", "As the slide opens"],
            ...steps.map((_, index) => (index === steps.length - 1 ? ["end", `After click ${index + 1} (end)`] : [String(index + 1), `After click ${index + 1}`])),
        ];
        const select = bar.querySelector("select");
        const wanted = options.map(option => option[1]).join("|");
        if (select.dataset.options !== wanted) {
            select.dataset.options = wanted;
            select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
        }
        select.value = stage === null ? "all" : String(stage);
        if (select.selectedIndex < 0) select.value = "end"; // clicks were taken away since
    }
    _showStage(steps, stage);
}

function syncAnimationStage({ now = false } = {}) {
    if (now) {
        cancelAnimationFrame(_stageSyncFrame);
        _syncAnimationStageNow();
    } else if (!_stageSyncFrame) {
        _stageSyncFrame = requestAnimationFrame(_syncAnimationStageNow);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    const select = document.getElementById("export-stage");
    if (!select) return;
    select.value = getExportStage();
    select.addEventListener("change", () => setExportStage(select.value));
});

Object.assign(window, {
    getExportStage, setExportStage, getExportStagesOfSlide, getExportStageOfPicture, getSlideElementsAtStage, getSlideLooks, getSlideSteps,
    applyElementLook, showSlideStage, setAnimationStage, syncAnimationStage, syncStageSelection, hideAnimationStage,
});
