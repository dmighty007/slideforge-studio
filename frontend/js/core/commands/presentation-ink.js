// Shared with the offline viewer via generateViewerJs. Keep this function self-contained.
function createPresentationInk(canvas, laser, toolbar, isPresenting, onMove) {
    const pages = new Map();
    const container = document.getElementById("slides-container");
    let slide = null;
    let width = 0, height = 0;
    let stroke = null;
    let beforeErase = null;
    let erasePoint = null;
    let pointer = null;
    let position = null;
    let tool = null;
    let frozen = false;
    let widthClicked = false;
    const ctx = canvas.getContext("2d");
    const ink = {
        color: "#fff59d",
        width: 5,
        get chalkEnabled() { return tool === "chalk" || tool === "eraser"; },
        get erasing() { return tool === "eraser"; },
        get laserEnabled() { return tool === "laser"; },
        get frozen() { return frozen; },
        get drawing() { return pointer !== null; },
        get strokes() { return pages.get(slide)?.lines || []; },
        setTool, resize, selectSlide, finish, undo, clear, reset, discard, isTyping,
        freeze(value) {
            finish();
            frozen = value;
            canvas.classList.toggle("is-frozen", value);
        },
    };

    function currentPage() {
        if (!pages.has(slide)) pages.set(slide, { lines: [], undo: [] });
        return pages.get(slide);
    }

    function selectSlide(key) {
        if (key === slide) return;
        finish();
        slide = key;
        redraw();
    }

    // Store paths in slide coordinates. The bitmap can change size on fullscreen, zoom or monitor changes.
    function resize(w, h, scale) {
        const density = Math.min(3, Math.max(1, scale * (window.devicePixelRatio || 1)), 4096 / Math.max(w, h));
        const cw = Math.round(w * density), ch = Math.round(h * density);
        if (width !== w || height !== h || canvas.width !== cw || canvas.height !== ch) {
            width = w;
            height = h;
            canvas.width = cw;
            canvas.height = ch;
            ctx.setTransform(cw / w, 0, 0, ch / h, 0, 0);
            ctx.lineCap = ctx.lineJoin = "round";
            redraw();
        }
        updateLaser();
    }

    function draw(line, start = 0) {
        const points = line.points;
        ctx.strokeStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.beginPath();
        ctx.moveTo(points[start].x, points[start].y);
        for (let i = start + 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
        if (points.length === 1) ctx.lineTo(points[0].x, points[0].y);
        ctx.stroke();
    }

    function redraw() {
        ctx.clearRect(0, 0, width, height);
        for (const line of ink.strokes) draw(line);
        if (stroke) draw(stroke);
    }

    function point(event, rect) {
        return {
            x: Math.max(0, Math.min(width, (event.clientX - rect.left) * width / rect.width)),
            y: Math.max(0, Math.min(height, (event.clientY - rect.top) * height / rect.height)),
            pressure: event.pressure || 0.6,
            t: Date.now(),
        };
    }

    // Check the whole line, including the space between widely spaced pointer samples.
    function hits(line, p, radius) {
        const limit = (radius + line.width / 2) ** 2;
        const points = line.points;
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1], b = points[i];
            const dx = b.x - a.x, dy = b.y - a.y;
            const x = p.x - a.x, y = p.y - a.y;
            const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
            if ((x - t * dx) ** 2 + (y - t * dy) ** 2 <= limit) return true;
        }
        return false;
    }

    function erase(to, rect) {
        const from = erasePoint || to;
        erasePoint = to;
        const radius = 9 * width / rect.width;
        const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / radius));
        const page = currentPage();
        const remaining = page.lines.filter(line => {
            for (let i = 1; i <= steps; i++) {
                const x = from.x + (to.x - from.x) * i / steps;
                const y = from.y + (to.y - from.y) * i / steps;
                if (hits(line, { x, y }, radius)) return false;
            }
            return true;
        });
        if (remaining.length !== page.lines.length) {
            // Retain the original order once per gesture. Finished strokes are immutable.
            beforeErase ??= page.lines;
            page.lines = remaining;
            redraw();
        }
    }

    // Points closer than this (slide pixels) change nothing that can be seen: a 1000 Hz pen filled the deck with them.
    const SPACING = 2;

    function extend(event, last = false) {
        if (event.pointerId !== pointer) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        if (ink.erasing) {
            erase(point(event, rect), rect);
            return;
        }
        const points = stroke.points;
        const start = points.length - 1;
        const samples = event.getCoalescedEvents?.() || [];
        const add = (sample, spacing) => {
            const next = point(sample, rect);
            const previous = points[points.length - 1];
            if (Math.hypot(next.x - previous.x, next.y - previous.y) > spacing) points.push(next);
        };
        for (const sample of samples.length ? samples : [event]) add(sample, SPACING);
        if (last) add(event, 0); // a stroke ends where the pen was lifted
        if (points.length > start + 1) draw(stroke, start);
    }

    function finish() {
        if (!ink.drawing) return;
        const page = currentPage();
        if (stroke) {
            // A tap is a zero-length, round-capped line in both Canvas and the saved SVG.
            if (stroke.points.length === 1) stroke.points.push({ ...stroke.points[0] });
            page.lines.push(stroke);
            page.undo.push(null); // undo a single append
        } else if (beforeErase) {
            page.undo.push(beforeErase);
        }
        const id = pointer;
        stroke = pointer = beforeErase = erasePoint = null;
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }

    function discard() {
        finish();
        pages.delete(slide);
        redraw();
    }

    function clear() {
        finish();
        const page = currentPage();
        if (!page.lines.length) return;
        page.undo.push(page.lines);
        page.lines = [];
        redraw();
    }

    function undo() {
        finish();
        const page = currentPage();
        if (!page.undo.length) return;
        const previous = page.undo.pop();
        if (previous) page.lines = previous;
        else page.lines.pop();
        redraw();
    }

    canvas.addEventListener("pointerdown", event => {
        if (!ink.chalkEnabled || frozen || ink.drawing || event.button !== 0 || !event.isPrimary) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        pointer = event.pointerId;
        canvas.setPointerCapture(pointer);
        if (ink.erasing) erase(point(event, rect), rect);
        else {
            stroke = { color: ink.color, width: ink.width, opacity: 0.95, points: [point(event, rect)] };
            draw(stroke);
        }
        event.preventDefault();
    });
    canvas.addEventListener("pointermove", event => extend(event));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
        canvas.addEventListener(type, event => {
            if (event.pointerId !== pointer) return;
            if (type === "pointerup") extend(event, true);
            finish();
        });
    }

    // Remember the last real position even with the laser off, so L works over a stationary pointer.
    function updateLaser() {
        let show = false;
        if (ink.laserEnabled && position) {
            const { x, y } = position;
            const rect = canvas.getBoundingClientRect();
            show = x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
            if (show) laser.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
        }
        laser.classList.toggle("is-active", show);
    }

    function track(event) {
        if (!isPresenting() || !event.isPrimary) return;
        const ui = event.target.closest?.(".play-mode-ui, .standalone-presentation-ui, [data-presentation-ui]");
        position = ui ? null : { x: event.clientX, y: event.clientY };
        if (!ui) onMove?.(event);
        if (ink.laserEnabled) updateLaser();
    }

    function hide() {
        position = null;
        updateLaser();
    }

    document.addEventListener("pointermove", track, true);
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("pointerup", event => {
        if (event.isPrimary && event.pointerType === "touch") hide();
    }, true);
    document.addEventListener("pointercancel", hide, true);
    document.documentElement.addEventListener("pointerleave", hide);
    window.addEventListener("blur", () => { finish(); hide(); });

    function setTool(value) {
        finish();
        tool = value;
        canvas.classList.toggle("is-active", ink.chalkEnabled);
        canvas.classList.toggle("is-erasing", ink.erasing);
        eraser?.setAttribute("aria-pressed", String(ink.erasing));
        container.classList.toggle("presentation-cursor-hidden", ink.laserEnabled);
        toolbar?.classList.toggle("hidden", !ink.chalkEnabled);
        updateLaser();
    }

    function reset() {
        setTool(null);
        ink.freeze(false);
        hide();
        pages.clear();
        slide = null;
        redraw();
    }

    const eraser = toolbar?.querySelector("[data-ink-eraser]");
    const widthList = toolbar?.querySelector("[data-ink-width]");

    // Whether a key belongs to the field it was pressed in, and not to the show. A list opened with the pointer takes its
    // keys itself while it is open, so one that arrives here comes after it closed: also when its width was kept.
    function isTyping(event) {
        const field = event.target.closest?.("select, input:not([type=color]), textarea, [contenteditable=true]");
        if (!field) return false;
        if (field !== widthList || !widthClicked) return true;
        field.blur();
        return false;
    }

    widthList?.addEventListener("pointerdown", () => { widthClicked = true; });
    widthList?.addEventListener("blur", () => { widthClicked = false; });
    toolbar?.querySelector("input[type=color]")?.addEventListener("input", () => {
        if (ink.erasing) setTool("chalk");
    });
    eraser?.addEventListener("click", () => setTool(ink.erasing ? "chalk" : "eraser"));
    toolbar?.querySelector("[data-ink-undo]")?.addEventListener("click", undo);
    toolbar?.querySelector("[data-ink-clear]")?.addEventListener("click", clear);
    widthList?.addEventListener("change", event => {
        ink.width = Number(event.target.value);
        if (ink.erasing) setTool("chalk");
        event.target.blur();
    });
    return ink;
}
