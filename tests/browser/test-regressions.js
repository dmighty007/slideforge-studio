// Regression tests for bugs found in the 2026-09 audit.
// Usage: SLIDEFORGE_TEST_URL=<launch URL printed by `slideforge --no-open`> node tests/browser/test-regressions.js
// Set SLIDEFORGE_FRONTEND_ONLY=1 to skip the tests that need the saving API.
const { chromium } = require("playwright");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TEST_URL = process.env.SLIDEFORGE_TEST_URL || "http://127.0.0.1:8076/";
const FRONTEND_ONLY = process.env.SLIDEFORGE_FRONTEND_ONLY === "1";
const results = { passed: [], failed: [] };

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

async function openEditor(context) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => dialog.dismiss());
    await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () => {
            // These suites test the editor itself; test-start-screen.js covers the start screen.
            window.openStartScreen = () => false;
        });
    });
    await page.goto(TEST_URL, { waitUntil: "networkidle" });
    // The first page of a run is redirected while the launch token becomes a cookie. On that page an evaluate that
    // waited for a script to load now and then failed with "Execution context was destroyed" although nothing had
    // navigated (same document, the work done). Loading the page again, now without a redirect, avoids it.
    if (page.url() !== TEST_URL) await page.goto(TEST_URL, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof renderSlidesFromState === "function" && document.querySelector(".presentation-slide"));
    await page.waitForTimeout(500);
    return { page, errors };
}

// Runs an async function in the page and waits for its result by polling. Playwright now and then dropped a
// page.evaluate that awaited a long promise (a plugin insert waiting on a fetch or a script) with "Execution
// context was destroyed", although the page had not navigated: same document, the work done. A waitForFunction
// survives that.
async function pageAwait(page, fn, arg) {
    const key = `await-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await page.evaluate(
        `(() => {
            window.__sfAwait = window.__sfAwait || {};
            const key = ${JSON.stringify(key)};
            Promise.resolve()
                .then(() => (${fn.toString()})(${JSON.stringify(arg ?? null)}))
                .then(
                    value => (window.__sfAwait[key] = { value: value === undefined ? null : value }),
                    error => (window.__sfAwait[key] = { error: String((error && error.message) || error) }),
                );
        })()`,
    );
    const handle = await page.waitForFunction(key => window.__sfAwait?.[key], key, { timeout: 60000 });
    const result = await handle.jsonValue();
    if (result.error) throw new Error(result.error);
    return result.value;
}

// SLIDEFORGE_TEST_FILTER: optional text; only tests whose name contains it run ("a||b" runs tests matching either).
const TEST_FILTERS = (process.env.SLIDEFORGE_TEST_FILTER || "").split("||").filter(Boolean);
// Optional zero-based sharding. Each shard needs its own disposable server/database.
const SHARD_COUNT = Number(process.env.SLIDEFORGE_TEST_SHARD_COUNT || 1);
const SHARD_INDEX = Number(process.env.SLIDEFORGE_TEST_SHARD_INDEX || 0);
if (!Number.isInteger(SHARD_COUNT) || SHARD_COUNT < 1 || !Number.isInteger(SHARD_INDEX) || SHARD_INDEX < 0 || SHARD_INDEX >= SHARD_COUNT) {
    throw new Error("Invalid regression shard index/count");
}
let regressionTestIndex = 0;

// The editor on a new, empty project: tests that add their own objects do not meet ones an earlier run saved.
// A tool may sit in a group menu of the insert bar ("Charts ▾") or in the top bar's "More tools" menu: open that
// menu first, as a user would, then click the tool.
async function clickTool(page, selector) {
    const where = await page.evaluate(sel => {
        const node = [...document.querySelectorAll(sel)].find(n => !n.closest("#slide-previews")) || document.querySelector(sel);
        // checkVisibility: a button inside a closed <details> still has an offsetParent.
        if (!node || (node.checkVisibility ? node.checkVisibility() : node.offsetParent)) return "visible";
        const group = node.closest(".insert-group");
        if (group) return `group:${group.dataset.caption}`;
        if (node.closest("#editor-tools-menu")) return "more";
        return "hidden";
    }, selector);
    if (where.startsWith("group:")) await page.locator(`.insert-group-toggle[title='${where.slice(6)}']`).click();
    if (where === "more") await page.evaluate(() => { document.getElementById("editor-tools-menu").open = true; });
    await page.locator(selector).first().click();
}

async function openFreshEditor(context) {
    const opened = await openEditor(context);
    // After the deck the page opened with has finished loading: a new project made while it was still loading
    // raced with it (the page's context was lost in the next step now and then).
    await opened.page.waitForLoadState("networkidle");
    await opened.page.waitForFunction(() => typeof isPresentationHydrating !== "function" || !isPresentationHydrating());
    await opened.page.evaluate(async () => {
        // Setup, not a user replacing their deck: no "previous one was replaced" notice to mistake for the test's own.
        await createNewProject({ offerUndo: false });
    });
    await opened.page.waitForLoadState("networkidle");
    await opened.page.waitForTimeout(300);
    return opened;
}

async function test(name, fn) {
    if (regressionTestIndex++ % SHARD_COUNT !== SHARD_INDEX) return;
    if (TEST_FILTERS.length && !TEST_FILTERS.some(filter => name.includes(filter))) return;
    try {
        await fn();
        results.passed.push(name);
        console.log(`PASS ${name}`);
    } catch (error) {
        results.failed.push(name);
        console.log(`FAIL ${name}\n  ${error.message}`);
    }
}

(async () => {
    const browser = await chromium.launch({ headless: true });
    // SLIDEFORGE_STORAGE_STATE: optional Playwright storage state (e.g. a signed-in session for the web app).
    const context = await browser.newContext({
        viewport: { width: 1440, height: 950 },
        ...(process.env.SLIDEFORGE_STORAGE_STATE ? { storageState: process.env.SLIDEFORGE_STORAGE_STATE } : {}),
    });

    await test("Web animation parity: transitions, shared click groups, fragments and final states match local playback", async () => {
        const { page } = await openFreshEditor(context);
        const settled = await page.evaluate(() => {
            const engine = new AnimationEngine();
            const types = ['elegantFadeIn', 'elegantFadeOut', 'fadeWithBlur', 'diffuse'];
            const elements = types.map((type, i) => {
                const el = document.createElement('div');
                el.id = `parity-final-${i}`;
                document.body.appendChild(el);
                engine.addAnimation(el.id, { type, duration: 120, easing: 'linear', endOpacity: i % 2 });
                return el;
            });
            engine.seek(60);
            engine.seek(121); // Simulate skipping the exact last frame.
            const result = elements.map((el, i) => ({ type: types[i], opacity: el.style.opacity, expected: String(i % 2) }));
            elements.forEach(el => el.remove());
            return result;
        });
        assert(settled.every(item => item.opacity === item.expected), `effects stranded before final state: ${JSON.stringify(settled)}`);
        const files = await page.evaluate(async () => {
            const base = JSON.parse(JSON.stringify(state.slides[0]));
            const effects = ['none', 'fade', 'diffuse', 'slide', 'convex', 'concave', 'zoom'];
            state.slides = effects.map((effect, i) => ({ ...base, id: `parity-slide-${i}`, elements: [], presentationTransition: effect }));
            const element = (id, extra = {}) => ({ id, type: 'text', content: id, x: 40, y: 40,
                width: '200px', height: '50px', styles: { color: '#ffffff' }, ...extra });
            state.slides[0].elements = [element('parity-fragment', { fragmentAnimation: 'fade-in', fragmentIndex: 0 }),
                ...['parity-a', 'parity-b'].map(id => element(id, { animation: { timelines: [{ animations: [{
                    id: `anim-${id}`, type: 'fadeWithBlur', duration: 120, easing: 'linear', trigger: 'on-click',
                    clickGroup: 'together', startOpacity: 0, endOpacity: 1, startBlur: 12, endBlur: 0,
                }] }] } }))];
            currentSlideIndex = 0;
            renderSlidesFromState();
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const out = {};
            for (const [name, file] of Object.entries(zip.files)) if (!file.dir) out[name] = await file.async('base64');
            return out;
        });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-animation-parity-'));
        const viewer = await context.newPage();
        try {
            for (const [name, data] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
                fs.writeFileSync(path.join(dir, name), Buffer.from(data, 'base64'));
            }
            await viewer.goto(`file://${path.join(dir, 'index.html')}`);
            await viewer.waitForFunction(() => document.querySelector('.presentation-slide.is-active'));
            await viewer.keyboard.press('ArrowRight');
            assert(await viewer.locator('#parity-fragment').evaluate(el => el.classList.contains('visible')), 'fragment must precede click builds');
            assert(await viewer.locator('#parity-a').evaluate(el => el.style.opacity === '0'), 'click build started before its click');
            await viewer.keyboard.press('ArrowRight');
            await viewer.waitForTimeout(260);
            for (const id of ['parity-a', 'parity-b']) {
                const style = await viewer.locator(`#${id}`).evaluate(el => ({ opacity: el.style.opacity, filter: el.style.filter }));
                assert(style.opacity === '1' && style.filter === 'blur(0px)', `shared build did not finish: ${id} ${JSON.stringify(style)}`);
            }
            for (const effect of ['fade', 'diffuse', 'slide', 'convex', 'concave', 'zoom']) {
                await viewer.keyboard.press('ArrowRight');
                const animation = await viewer.locator('.presentation-slide.is-active').evaluate(el => {
                    const a = el.getAnimations()[0];
                    return a && { frames: a.effect.getKeyframes(), duration: a.effect.getTiming().duration };
                });
                assert(animation?.duration === 800, `${effect} missing transition`);
                const transform = animation.frames[0].transform;
                if (effect === 'fade' || effect === 'diffuse') assert(transform === 'none', `${effect}: ${transform}`);
                else assert(transform !== 'none', `${effect} missing transform`);
                // The animation starts on a rendering frame, which may arrive later than the key event.
                const finished = await viewer.waitForFunction(() =>
                    document.querySelector('.presentation-slide.is-active')?.getAnimations().length === 0,
                    null, { timeout: 3000 }).then(() => true, () => false);
                assert(finished, `${effect} did not settle`);
            }
            // Changing direction while a transition is in flight cancels its old animations.
            await viewer.keyboard.press('ArrowLeft');
            await viewer.keyboard.press('ArrowLeft');
            // Waited for, not timed: the second 800 ms transition starts when its key press lands, which on a busy
            // CI runner can be well after the first, and a fixed 850 ms left no room for that. Transitions that were
            // never cancelled still fail it.
            const settledAfterNavigation = await viewer.waitForFunction(() => document.querySelectorAll('.presentation-slide.is-active').length === 1 &&
                [...document.querySelectorAll('.presentation-slide')].every(el => el.getAnimations().length === 0), null, { timeout: 3000 }).then(() => true, () => false);
            assert(settledAfterNavigation, 'rapid navigation left stale transitions');
        } finally {
            await viewer.close();
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("whiteboard text: Escape cancels without an error or a committed text", async () => {
        const { page, errors } = await openEditor(context);
        const before = await page.evaluate(async () => {
            toggleWhiteboardMode();
            await new Promise(resolve => setTimeout(resolve, 300));
            const engine = getWhiteboardEngine();
            const rect = engine.canvas.getBoundingClientRect();
            const count = engine.elements.length;
            engine.startTextEditor({ x: 120, y: 120 }, { clientX: rect.left + 120, clientY: rect.top + 120 });
            await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50)));
            return count;
        });
        await page.keyboard.type("draft note");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        const after = await page.evaluate(() => getWhiteboardEngine().elements.length);
        assert(!errors.some(e => /remove/.test(e)), `page error: ${errors.join(" | ")}`);
        assert(after === before, `Escape committed the text (${before} -> ${after} elements)`);
        await page.close();
    });

    await test("PDF panel: a crafted PDF URL is not executed and javascript: URLs are rejected", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            state.slides[currentSlideIndex].elements.push({
                id: "el_pdfxss", type: "pdf", x: 40, y: 40, width: "300px", height: "200px",
                content: 'x" autofocus onfocus="window.__pdfXss = 1', pdfAnnotations: [], styles: {},
            });
            renderSlidesFromState();
            selectElement("el_pdfxss");
            await new Promise(resolve => setTimeout(resolve, 800));
            const field = document.getElementById("prop-pdf-url");
            field.focus();
            field.value = "javascript:alert(1)";
            field.dispatchEvent(new Event("change"));
            field.dispatchEvent(new Event("blur"));
            await new Promise(resolve => setTimeout(resolve, 300));
            return {
                executed: Boolean(window.__pdfXss),
                injectedAttribute: field.hasAttribute("onfocus"),
                content: state.slides[currentSlideIndex].elements.find(e => e.id === "el_pdfxss").content,
            };
        });
        assert(!outcome.executed && !outcome.injectedAttribute, "PDF URL value broke out of its attribute");
        assert(!/^javascript:/i.test(outcome.content), "javascript: URL was stored");
        await page.close();
    });

    await test("color and slider drags add one undo step, not one per tick", async () => {
        const { page } = await openEditor(context);
        const added = await page.evaluate(async () => {
            addConnector("line");
            const id = state.slides[currentSlideIndex].elements.at(-1).id;
            selectElement(id);
            await new Promise(resolve => setTimeout(resolve, 800));
            const input = document.getElementById("prop-connector-color");
            const before = undoStack.length;
            for (let i = 0; i < 20; i++) {
                input.value = `#${(0x100000 + i * 4000).toString(16).slice(0, 6)}`;
                input.dispatchEvent(new Event("input"));
            }
            input.dispatchEvent(new Event("change"));
            return undoStack.length - before;
        });
        assert(added === 1, `expected 1 undo step for the drag, got ${added}`);
        await page.close();
    });

    await test("reordering slides is its own undo step", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(() => {
            addSlide();
            addSlide();
            const order = () => state.slides.map(s => s.id).join(",");
            const before = order();
            reorderSlides(2, 0);
            const moved = order();
            undo();
            return { before, moved, afterUndo: order() };
        });
        assert(outcome.moved !== outcome.before, "reorder did nothing");
        assert(outcome.afterUndo === outcome.before, "undo did not restore the slide order");
        await page.close();
    });

    await test("re-rendering a molecule does not pile up window message listeners", async () => {
        const { page } = await openEditor(context);
        const cdp = await context.newCDPSession(page);
        const count = async () => {
            const { result } = await cdp.send("Runtime.evaluate", { expression: "window" });
            const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
            return listeners.filter(l => l.type === "message").length;
        };
        await page.evaluate(() => {
            addElement("molecule");
            const el = state.slides[currentSlideIndex].elements.at(-1);
            el.content = "/media/assets/0123456789abcdef0123456789abcdef.pdb";
            renderSlidesFromState();
        });
        const first = await count();
        for (let i = 0; i < 10; i++) await page.evaluate(() => renderSlidesFromState());
        const after = await count();
        assert(after <= first + 1, `message listeners grew from ${first} to ${after} over 10 renders`);
        await page.close();
    });

    await test("Escape closes the equation dialog from its text field, and the start screen closes dialogs", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => openEquationModal());
        await page.locator("#equation-modal textarea").focus();
        await page.keyboard.press("Escape");
        const closedByEscape = await page.evaluate(() => getComputedStyle(document.getElementById("equation-modal")).display === "none");
        assert(closedByEscape, "Escape did not close the equation dialog");
        const placeholder = await page.evaluate(() => document.querySelector("#equation-modal textarea").placeholder);
        assert(placeholder.startsWith("\\frac{-b \\pm"), `example LaTeX has wrong backslashes: ${placeholder}`);
        await page.evaluate(() => { openEquationModal(); window.closeEditorDialogs({ all: true }); });
        assert(await page.evaluate(() => getComputedStyle(document.getElementById("equation-modal")).display === "none"), "closeEditorDialogs left the equation dialog open");
        await page.close();
    });

    await test("a slide change while the show is still opening is kept", async () => {
        const { page, errors } = await openEditor(context);
        await page.evaluate(() => {
            while (state.slides.length < 4) addSlide();
            state.slides[3].elements = [{ id: "late-step", type: "text", content: "Step", x: 80, y: 80, width: "300px", height: "80px", animation: { effect: "fade-in", trigger: "on-click" }, styles: {} }];
            renderSlidesFromState();
        });
        // Fullscreen that takes `opening` ms. The presenter jumps at the times in `moves` (ms after the start, or a
        // number of frames after fullscreen opened); the show starts on the second slide.
        const present = (opening, moves) => page.evaluate(async ({ opening, moves }) => {
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            const original = Element.prototype.requestFullscreen;
            let opened;
            const fullscreen = new Promise(resolve => { opened = resolve; });
            Element.prototype.requestFullscreen = () => { setTimeout(opened, opening); return fullscreen; };
            Reveal.slide(1);
            await wait(100);
            try {
                const started = togglePlayMode();
                for (const { after, frames, to } of moves) {
                    if (frames === undefined) await wait(after);
                    else { await started; for (let i = 0; i < frames; i++) await new Promise(requestAnimationFrame); }
                    presentationGoToSlide(to);
                }
                await started;
                await wait(700);
                return { h: Reveal.getIndices().h, current: currentSlideIndex, timer: showTimer.slideIndex, prepared: _presentationRuntimeState.slideIndex, clicks: _presentationRuntimeState.clickGroups.length + _presentationRuntimeState.advancedClickGroups.length };
            } finally {
                Element.prototype.requestFullscreen = original;
                await togglePlayMode();
                while (_playModeExiting) await wait(30);
            }
        }, { opening, moves });
        const at = (result, index, label) => assert(result.h === index && result.current === index && result.timer === index && result.prepared === index && result.clicks === (index === 3 ? 1 : 0), `${label}: ${JSON.stringify(result)}`);
        at(await present(0, []), 1, "no move");
        at(await present(500, [{ after: 200, to: 3 }]), 3, "moved while fullscreen was opening");
        at(await present(500, [{ after: 100, to: 2 }, { after: 100, to: 1 }]), 1, "moved there and back");
        for (const frames of [0, 1, 2, 3]) at(await present(0, [{ frames, to: 3 }]), 3, `moved ${frames} frames after the start`);
        at(await present(0, []), 1, "the next show starts on its own slide");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("new slides get title and content placeholders that never show when presenting or exporting", async () => {
        const { page } = await openEditor(context);
        const hints = await page.evaluate(() => {
            addSlide();
            renderSlidesFromState();
            return [...document.querySelectorAll(".presentation-slide.present [data-placeholder]")].map(n => n.dataset.placeholder);
        });
        assert(JSON.stringify(hints) === JSON.stringify(["Click to add title", "Click to add text"]), `placeholders: ${hints}`);
        const hintContent = () => getComputedStyle(document.querySelector(".presentation-slide.present [data-placeholder]"), "::before").content;
        assert((await page.evaluate(hintContent)) !== "none", "placeholder hint not shown in the editor");
        const exporting = await page.evaluate(() => { const restore = hideExportEditorUi(); const c = getComputedStyle(document.querySelector(".presentation-slide.present [data-placeholder]"), "::before").content; restore(); return c; });
        assert(exporting === "none", "placeholder hint would be exported");
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(700);
        const presenting = await page.evaluate(hintContent);
        await page.evaluate(() => { if (document.body.classList.contains("play-mode-active")) togglePlayMode(); });
        assert(presenting === "none", "placeholder hint shown while presenting");
        await page.close();
    });

    await test("the first inserted object takes the content placeholder; images avoid existing content and the footer", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            addSlide();
            addElement("table");
            const slide = state.slides[currentSlideIndex];
            const table = slide.elements.find(e => e.type === "table");
            const png = await new Promise(resolve => { const c = document.createElement("canvas"); c.width = 800; c.height = 500; c.toBlob(resolve); });
            const input = document.createElement("input");
            Object.defineProperty(input, "files", { value: [new File([png], "leaf.png", { type: "image/png" })] });
            await handleImageFileInsert({ target: input });
            await new Promise(resolve => setTimeout(resolve, 800));
            const box = e => ({ x: parseFloat(e.x), y: parseFloat(e.y), w: parseFloat(e.width), h: parseFloat(e.height) });
            const t = box(table), i = box(slide.elements.find(e => e.type === "image"));
            const footerTop = Math.min(...slide.elements.filter(e => e.editableMasterFooterElement).map(e => parseFloat(e.y)));
            const ow = Math.min(t.x + t.w, i.x + i.w) - Math.max(t.x, i.x), oh = Math.min(t.y + t.h, i.y + i.h) - Math.max(t.y, i.y);
            return { tableY: t.y, placeholderLeft: slide.elements.some(e => e.placeholderRole === "content"), overlap: ow > 0 && oh > 0, imageBottom: i.y + i.h, footerTop };
        });
        assert(outcome.tableY === 168 && !outcome.placeholderLeft, `table did not take the placeholder: ${JSON.stringify(outcome)}`);
        assert(!outcome.overlap, "image covers the table");
        assert(outcome.imageBottom <= outcome.footerTop, `image runs into the footer: ${JSON.stringify(outcome)}`);
        await page.close();
    });

    await test("animated GIFs play after insertion and styling and survive HTML and PowerPoint export", async () => {
        const {page} = await openFreshEditor(context);
        // Red for 150 ms, blue for 220 ms, looping. Comparing the original bytes checks timing and looping too.
        const gif = "R0lGODlhGAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQADwAAACwAAAAAGAAQAAAIIgABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatxoMCAAIfkEARYAAQAsAAAAABgAEACBAAD/AAAAAAAAAAAACCIAAQgcSLCgwYMIEypcyLChw4cQI0qcSLGixYsYM2rcaDAgADs=";
        await page.locator("#image-file-upload").setInputFiles({name: "loop.gif", mimeType: "image/gif", buffer: Buffer.from(gif, "base64")});
        await page.waitForFunction(gif => state.slides[currentSlideIndex].elements.some(el => el.content === "data:image/gif;base64," + gif), gif);
        const id = await page.evaluate(() => {
            const id = state.selectedIds[0];
            updateElementState(id, {x: 260, y: 180, width: "160px", height: "100px", heightSetManually: true,
                pictureStyle: {borderWidth: 3, shadowOpacity: 60, tiltY: 9}});
            renderSlidesFromState();
            return id;
        });
        async function checkPlayback(tab) {
            const picture = tab.locator('[id="' + id + '"]').first();
            const colors = new Set();
            // The waits differ: with equal ones a slow runner could take every picture at the same point of the 370 ms loop.
            const end = Date.now() + 15000;
            for (let i = 0; colors.size < 2 && Date.now() < end; i++) {
                const png = await picture.screenshot();
                const color = await tab.evaluate(async data => {
                    const img = new Image();
                    img.src = "data:image/png;base64," + data;
                    await img.decode();
                    const ctx = document.createElement("canvas").getContext("2d");
                    ctx.drawImage(img, Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1, 0, 0, 1, 1);
                    const [r,g,b] = ctx.getImageData(0,0,1,1).data;
                    return r > 200 && g < 40 && b < 40 ? "red" : b > 200 && g < 40 && r < 40 ? "blue" : null;
                }, png.toString("base64"));
                if (color) colors.add(color);
                await tab.waitForTimeout(40 + (i * 97) % 370);
            }
            assert(colors.size === 2, "Both GIF frames must appear on screen");
        }
        await checkPlayback(page);
        await page.evaluate(() => togglePlayMode());
        await checkPlayback(page);
        await page.evaluate(() => togglePlayMode());
        const files = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({includeVendor: false}));
            const files = {};
            for (const [name, file] of Object.entries(zip.files)) if (!file.dir) files[name] = await file.async("base64");
            return files;
        });
        assert(Object.entries(files).some(([name,data]) => name.endsWith(".gif") && data === gif), "Web bundle lost GIF bytes");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-gif-"));
        const viewer = await context.newPage();
        try {
            for (const [name, data] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), {recursive: true});
                fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
            }
            await viewer.goto("file://" + path.join(dir, "index.html"));
            await checkPlayback(viewer);
            if (!FRONTEND_ONLY) {
                const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportPPTX())]);
                const ppt = await require("jszip").loadAsync(fs.readFileSync(await download.path()));
                const media = Object.values(ppt.files).filter(f => f.name.startsWith("ppt/media/") && !f.dir);
                const payloads = await Promise.all(media.map(f => f.async("base64")));
                assert(payloads.includes(gif), "PowerPoint file lost GIF frames");
            }
        } finally {
            await viewer.close();
            fs.rmSync(dir, {recursive: true, force: true});
            await page.close();
        }
    });

    await test("the import review tells added slides from imported ones and stays out of the web page", async () => {
        const { page, errors } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            const slide = id => ({ id, masterId: "none", notes: "", elements: [{ id: `${id}-text`, type: "text", x: 100, y: 100, width: "400px",
                height: "60px", content: "Words", styles: { fontFamily: "No Such Font", fontSize: "24px" } }] });
            state.slides = [slide("mine"), slide("first"), slide("third")];
            state.officeImportReview = {
                format: "PowerPoint",
                entries: [
                    { sourceNumber: 2, changes: ["This slide could not be read and was skipped."] },
                    { slideId: "third", sourceNumber: 3, changes: ["A picture could not be imported."] },
                ],
                sourceNumbers: { first: 1, third: 3 },
            };
            currentSlideIndex = 0;
            renderSlidesFromState();
            await showOfficeImportReview();
            const rows = [...document.querySelectorAll(".sf-import-review section > :first-child")].map(node => node.textContent);
            document.querySelector(".sf-import-review").close();
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const html = await zip.file("index.html").async("string");
            return { rows, slideInPage: html.includes("third-text"), reviewInPage: /officeImportReview|could not be read and was skipped/.test(html),
                kept: getPersistableState().officeImportReview?.entries.length };
        });
        assert(JSON.stringify(outcome.rows) === JSON.stringify(["Source slide 1 · Go to slide 2", "Source slide 2", "Source slide 3 · Go to slide 3",
            "Added slide · Go to slide 1"]), `review rows: ${JSON.stringify(outcome.rows)}`);
        assert(outcome.slideInPage && !outcome.reviewInPage, `the import review is in the web page: ${JSON.stringify(outcome)}`);
        assert(outcome.kept === 2, "the project lost its import review");
        assert(!errors.length, errors.join("\n"));
        await page.close();
    });

    await test("a molecule linked from another site does not leave the exported web page blank", async () => {
        const { page } = await openFreshEditor(context);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-linked-molecule-"));
        const viewer = await context.newPage();
        const errors = [];
        viewer.on("pageerror", error => errors.push(error.message));
        viewer.on("console", message => /Failed to parse presentation data/.test(message.text()) && errors.push(message.text()));
        try {
            const files = await pageAwait(page, async () => {
                state.slides[0].elements = [
                    { id: "linked-text", type: "text", x: 80, y: 60, width: "400px", height: "60px", content: "Still here", styles: { fontSize: "24px" } },
                    { ...createMoleculeElementData({ sourceUrl: "https://structures.invalid/1abc.pdb", name: "Linked" }), id: "linked-molecule",
                        type: "molecule", x: 80, y: 160, width: "400px", height: "300px", styles: {} },
                ];
                normalizeStateIds();
                renderSlidesFromState();
                const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
                const files = {};
                for (const [name, file] of Object.entries(zip.files)) if (!file.dir) files[name] = await file.async("base64");
                return files;
            });
            for (const [name, data] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
                fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
            }
            await viewer.goto("file://" + path.join(dir, "index.html"));
            await viewer.waitForTimeout(500);
            assert(!errors.length, errors.join("; ").slice(0, 300));
            assert(await viewer.getByText("Still here").count(), "the exported page is blank");
            assert(await viewer.locator("iframe[data-molecule=true]").count() === 1, "the molecule is missing from the exported page");
        } finally {
            await viewer.close();
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("a linked picture does not stop the export, and one that cannot be read is named", async () => {
        const { page } = await openEditor(context);
        const red = await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 60;
            canvas.height = 40;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ff0000";
            ctx.fillRect(0, 0, 60, 40);
            return canvas.toDataURL().split(",")[1];
        });
        const body = Buffer.from(red, "base64");
        // The first site lets other pages read its pictures (CORS); the second one does not.
        await page.route("https://open.example.org/**", route => route.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body }));
        await page.route("https://closed.example.org/**", route => route.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "https://closed.example.org" }, body }));
        await page.evaluate(() => {
            window.exportHints = [];
            const show = setProjectSaveHint;
            window.setProjectSaveHint = (message, tone) => { exportHints.push(`${tone}: ${message}`); return show(message, tone); };
        });
        const exportSlide = async (host, name) => {
            await page.evaluate(address => {
                state.slides = [{ id: "linked", masterId: "none", notes: "", background: { type: "color", content: "#ffffff" }, elements: [
                    { id: "linked-picture", type: "image", x: 200, y: 200, width: "300px", height: "200px", heightSetManually: true,
                        pictureFit: "fit", content: address, styles: { zIndex: 2 } }] }];
                currentSlideIndex = 0;
                renderSlidesFromState();
                exportHints.length = 0;
            }, `https://${host}.example.org/a.png`);
            const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), page.evaluate(name => window[name](), name)]);
            await page.waitForFunction(() => exportHints.some(hint => /Exported!/.test(hint)));
            return { file: fs.readFileSync(await download.path()), hint: await page.evaluate(() => exportHints.find(hint => /Exported!/.test(hint))) };
        };
        const png = await exportSlide("open", "exportPNG");
        const pixel = await page.evaluate(async data => {
            const image = new Image();
            image.src = "data:image/png;base64," + data;
            await image.decode();
            const ctx = document.createElement("canvas").getContext("2d");
            const scale = image.width / getExportPageSetup().width;
            ctx.drawImage(image, 350 * scale, 300 * scale, 1, 1, 0, 0, 1, 1);
            return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        }, png.file.toString("base64"));
        assert(pixel[0] > 200 && pixel[1] < 40 && /^success/.test(png.hint), `linked picture missing from the PNG: ${pixel} ${png.hint}`);
        const formats = ["exportPNG", "exportPDF", ...(FRONTEND_ONLY ? [] : ["exportPPTX"])];
        for (const name of formats) {
            const { hint } = await exportSlide("closed", name);
            assert(/^warn: .*1 picture could not be read and was left out/.test(hint), `${name} did not name the missing picture: ${hint}`);
        }
        if (!FRONTEND_ONLY) {
            const { file, hint } = await exportSlide("open", "exportPPTX");
            const media = Object.keys((await require("jszip").loadAsync(file)).files).filter(name => /^ppt\/media\/./.test(name));
            assert(media.length === 1 && /^success/.test(hint), `linked picture missing from the PowerPoint file: ${media} ${hint}`);
        }
        await page.close();
    });

    if (!FRONTEND_ONLY) {
        await test("PowerPoint export keeps a picture's own resolution", async () => {
            const { page } = await openEditor(context);
            await page.evaluate(() => {
                const canvas = document.createElement("canvas");
                canvas.width = 1500;
                canvas.height = 1000;
                canvas.getContext("2d").fillRect(100, 100, 900, 500);
                const picture = (id, x, extra) => ({ id, type: "image", x, y: 200, width: "150px", height: "100px", heightSetManually: true,
                    pictureFit: "fit", content: canvas.toDataURL("image/webp"), styles: { zIndex: 2, borderRadius: "8px" }, ...extra });
                state.slides = [{ id: "sharp", masterId: "none", notes: "", elements: [
                    picture("plain", 100), picture("framed", 400, { pictureStyle: { borderWidth: 2 } })] }];
                currentSlideIndex = 0;
                renderSlidesFromState();
            });
            const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportPPTX())]);
            const zip = await require("jszip").loadAsync(fs.readFileSync(await download.path()));
            const files = Object.values(zip.files).filter(file => /^ppt\/media\/./.test(file.name));
            const sizes = await Promise.all(files.map(async file => {
                const data = await file.async("nodebuffer");
                return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
            }));
            assert(sizes.length === 2 && sizes.every(size => size === "1500x1000"), `pictures were scaled down: ${sizes}`);
            await page.close();
        });
    }

    await test("picture keyboard positioning, source resolution, alt text and shared styles", async () => {
        const {page} = await openEditor(context);
        await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 100;
            canvas.height = 200;
            const first = {id: "portrait-test", type: "image", content: canvas.toDataURL(),
                x: 100, y: 150, width: "200px", height: "100px", heightSetManually: true,
                pictureFit: "fill", styles: {zIndex: 3}};
            state.slides[currentSlideIndex].elements.push(first, {...first, id: "second-test", x: 370,
                pictureStyle: {borderWidth: 2}, rotation: 12});
            renderSlidesFromState();
            selectElement(first.id);
            setPropertiesPanelVisible(true);
        });
        const first = () => page.evaluate(() => state.slides[currentSlideIndex].elements.find(el => el.id === "portrait-test"));
        await page.waitForFunction(() => document.querySelector("#prop-picture-resolution")?.textContent.includes("200%"));
        await page.locator("#prop-picture-alt").fill("A chart of A & B");
        await page.locator("#prop-picture-alt").press("Tab");
        assert((await first()).altText === "A chart of A & B", "Alt text did not save");
        await page.locator("#prop-picture-reposition").click();
        await page.waitForSelector(".crop-simple-overlay");
        const top = () => page.evaluate(() => window._activeCropSession.elData.cropTransform.topPercent);
        const start = await top();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Shift+ArrowDown");
        assert(Math.abs(await top() - start - 11) < 0.01, "Keyboard nudge distance changed");
        await page.keyboard.press("Escape");
        assert(!(await first()).cropTransform, "Esc committed the crop");
        await page.locator("#prop-picture-reposition").click();
        await page.waitForSelector(".crop-simple-overlay");
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Enter");
        const saved = await first();
        assert(saved.y === 150 && saved.cropTransform.topPercent === start + 10, "Enter moved the frame or lost the crop");
        await page.evaluate(() => selectElement("second-test", "add"));
        await page.locator('[data-properties-tab="style"]').click();
        await page.getByRole("button", {name: "Soft shadow", exact: true}).click();
        const readBoth = () => page.evaluate(() => ["portrait-test","second-test"].map(id =>
            state.slides[currentSlideIndex].elements.find(el => el.id === id)));
        const both = await readBoth();
        assert(both.every(el => el.pictureStyle?.shadowOpacity === 40), "Shared preset missed a picture");
        assert(both[0].cropTransform.topPercent === start + 10 && both[1].rotation === 12, "Shared style changed geometry");
        assert(await page.locator('#portrait-test svg[aria-label="A chart of A & B"]').count(), "Styled picture lost its accessible name");
        await page.evaluate(() => restoreUndoState());
        const restored = await readBoth();
        assert(!restored[0].pictureStyle && restored[1].pictureStyle.borderWidth === 2, "One undo did not restore both styles");
        await page.close();
    });

    await test("picture replacement keeps the styled frame and exports the halo outside it", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            const canvas = document.createElement("canvas");
            canvas.width = 80;
            canvas.height = 160;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ff0000";
            ctx.fillRect(0, 0, 80, 160);
            const file = new File([await new Promise(resolve => canvas.toBlob(resolve))], "portrait.png", {type: "image/png"});
            const frame = {id: generateId("el"), type: "image", x: 35, y: 65, width: "200px", height: "100px",
                rotation: 14, content: canvas.toDataURL(), styles: {zIndex: 2}, heightSetManually: true,
                cropTransform: {widthPercent: 200, heightPercent: 100, leftPercent: -50, topPercent: 0},
                pictureStyle: {glowColor: "#00ff00", glowRadius: 12, glowOpacity: 100}};
            state.slides[currentSlideIndex].elements.push(frame);
            await insertPictureFile(file, {targetImageId: frame.id});
            const saved = getPersistableState().slides[currentSlideIndex].elements.find(el => el.id === frame.id);
            const raster = await rasterizeFramedPicture(saved, 1);
            const img = new Image();
            img.src = raster.content;
            await img.decode();
            canvas.width = img.width;
            canvas.height = img.height;
            ctx.drawImage(img, 0, 0);
            const pixel = (x, y) => Array.from(ctx.getImageData(x - raster.x, y - raster.y, 1, 1).data);
            return {saved, middle: pixel(100, 50), margin: pixel(5, 50), halo: pixel(100, -3)};
        });
        const {saved, middle, margin, halo} = outcome;
        assert(saved.x === 35 && saved.y === 65 && saved.width === "200px" && saved.height === "100px" && saved.rotation === 14, "replacement moved or resized the frame");
        assert(!saved.cropTransform && saved.pictureFit === "fit" && saved.pictureStyle.glowOpacity === 100, "replacement lost the style or kept the previous source crop");
        assert(middle[0] > 200 && middle[3] === 255 && margin[3] === 0, "Fit stretched the portrait or lost the image");
        assert(halo[1] > 150 && halo[3] > 10, "export clipped the glow outside the frame");
        await page.close();
    });

    await test("a long title shrinks to fit instead of running off the slide or into the subtitle", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            state = buildDefaultPresentationState();
            normalizeStateIds();
            currentSlideIndex = 0;
            const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
            title.content = "Photosynthesis and the light-dependent reactions in C4 plants, explained step by step";
            delete title.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 600));
            const slide = document.querySelector(".presentation-slide.present").getBoundingClientRect();
            const text = document.getElementById(title.id).querySelector(".text-element-content").getBoundingClientRect();
            const subtitle = document.querySelector(".presentation-slide.present [data-placeholder='Click to add subtitle']").getBoundingClientRect();
            return { inside: text.left >= slide.left && text.right <= slide.right + 1, clear: text.bottom <= subtitle.top + 1 };
        });
        assert(outcome.inside && outcome.clear, JSON.stringify(outcome));
        await page.close();
    });

    await test("the page number cannot be typed over", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); renderSlidesFromState(); });
        const number = page.locator(".presentation-slide.present .canvas-element", { hasText: /^\s*0?2\s*$/ }).last();
        await number.dblclick({ force: true });
        const editing = await page.evaluate(() => !!document.querySelector(".presentation-slide.present [contenteditable='true']"));
        assert(!editing, "double-clicking the page number started editing it");
        await page.close();
    });

    await test("HTML export is named after the project and references only files it contains", async () => {
        const { page } = await openEditor(context);
        await page.locator("#project-title-input").fill("Export: check/name");
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.evaluate(() => exportPresentationZip())]);
        assert(download.suggestedFilename() === "Export- check-name.zip", `zip name: ${download.suggestedFilename()}`);
        const html = await page.evaluate(() => generateViewerHtml("{}", getPresentationTheme()));
        assert(!html.includes("animation-advanced.js"), "viewer references a script the export does not include");
        await page.close();
    });

    // Text editing, found in a hands-on walkthrough (2026-09-30).
    const newContentSlide = page =>
        page.evaluate(() => {
            addSlide();
            const els = state.slides[currentSlideIndex].elements;
            return {
                title: els.find(e => e.placeholder === "Click to add title").id,
                body: els.find(e => e.placeholderRole === "content").id,
            };
        });
    const contentOf = (page, id) =>
        page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id)?.content, id);
    // A box's text whether it is plain or a list (a new slide's body starts as a bulleted list).
    const textOf = content =>
        (Array.isArray(content) ? content.map(item => item.html ?? item.text ?? "").join("\n") : String(content ?? ""))
            .replace(/&nbsp;/g, " ")
            .replace(/<[^>]+>/g, "");

    await test("Escape leaves a text box and keeps what was typed", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.title}`).dblclick();
        await page.keyboard.type("Quarterly review");
        await page.keyboard.press("Escape");
        const content = await contentOf(page, ids.title);
        assert(content === "Quarterly review", `title after Escape: ${JSON.stringify(content)}`);
        await page.close();
    });

    await test("lines typed with Enter become one bullet each", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        for (const [i, line] of ["Revenue", "Costs", "Hiring"].entries()) {
            if (i) await page.keyboard.press("Enter");
            await page.keyboard.type(line);
        }
        await page.keyboard.press("Escape");
        const items = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            applyTextBulletState(el, "bulleted", "default");
            return el.content.map(item => item.html);
        }, ids.body);
        assert(JSON.stringify(items) === '["Revenue","Costs","Hiring"]', `bullets: ${JSON.stringify(items)}`);
        await page.close();
    });

    await test("bullets on an empty box add no 'List item' text", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const content = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = ""; // an empty plain text box
            delete el.textDocument;
            applyTextBulletState(el, "bulleted", "default");
            return el.content;
        }, ids.body);
        assert(JSON.stringify(content) === '[{"html":"","level":0}]', `empty bullets: ${JSON.stringify(content)}`);
        await page.close();
    });

    await test("numbering keeps indent levels, on the canvas and back to bullets", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const outcome = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = [{ html: "One", level: 0 }, { html: "Sub", level: 1 }, { html: "Two", level: 0 }];
            delete el.textDocument;
            applyTextBulletState(el, "numbered", "decimal");
            renderSlidesFromState();
            const nested = document.querySelectorAll(`#${id} ol ol li`).length;
            applyTextBulletState(el, "bulleted", "default");
            return { nested, levels: el.content.map(item => `${item.html}:${item.level}`) };
        }, ids.body);
        assert(outcome.nested === 1, `nested numbered items on the canvas: ${outcome.nested}`);
        assert(outcome.levels.join() === "One:0,Sub:1,Two:0", `levels after round trip: ${outcome.levels}`);
        await page.close();
    });

    await test("a new text box is empty, ready for typing, and clear of other content", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await clickTool(page, "button[title='Text Block']");
        await page.waitForTimeout(300);
        await page.keyboard.type("Typed at once");
        await page.keyboard.press("Escape");
        await clickTool(page, "button[title='Text Block']");
        await page.waitForTimeout(300);
        const outcome = await page.evaluate(() => {
            const els = state.slides[currentSlideIndex].elements;
            const [first, second] = els.slice(-2);
            const box = e => ({ x: parseFloat(e.x), y: parseFloat(e.y), w: parseFloat(e.width), h: parseFloat(e.height) });
            const others = els.slice(0, -2).filter(e => !e.editableMasterFooterElement).map(box);
            const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
            return {
                first: first.content,
                second: second.content,
                editing: document.activeElement?.closest(".canvas-element")?.id === second.id,
                overlaps: [box(first), box(second)].some((b, i, all) => others.some(o => hits(b, o)) || (i && hits(b, all[0]))),
            };
        });
        assert(outcome.first === "Typed at once", `typing after insert: ${JSON.stringify(outcome.first)}`);
        assert(outcome.second === "" && outcome.editing, `new box: ${JSON.stringify(outcome)}`);
        assert(!outcome.overlaps, "a new text box was placed over existing content");
        await page.close();
    });

    await test("Ctrl+A selects the slide's content but not its footer", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await page.mouse.click(5, 500);
        await page.keyboard.press("Control+a");
        const footerSelected = await page.evaluate(() =>
            state.selectedIds.some(id => state.slides[currentSlideIndex].elements.find(e => e.id === id)?.editableMasterFooterElement),
        );
        assert(!footerSelected, "Ctrl+A selected the footer");
        await page.close();
    });

    await test("the PowerPoint export sends the editor's own layout elements (no second footer)", async () => {
        const { page } = await openEditor(context);
        let payload = null;
        await page.route("**/api/presentations/export/pptx/", route => {
            payload = JSON.parse(route.request().postData() || "{}");
            route.fulfill({ status: 500, body: "{}" });
        });
        await page.evaluate(() => exportPPTX());
        await page.waitForTimeout(300);
        assert(payload?.state?.masterElementsIncluded === true, "export did not say its layout elements are included");
        const footers = payload.state.slides[0].elements.filter(e => e.editableMasterFooterElement || (e.isMasterElement && ["logo", "footer", "slide-number"].includes(e.masterRole)));
        const roles = footers.map(e => e.footerRole || e.masterRole);
        assert(new Set(roles).size === roles.length, `duplicate footer elements: ${roles}`);
        await page.close();
    });

    const showPanelTab = async (page, name) => {
        if (await page.locator("#properties-panel").evaluate(n => n.classList.contains("hidden"))) {
            await page.locator("#toggle-properties-panel").click();
        }
        await page.locator("#properties-panel button", { hasText: new RegExp(`^\\s*${name}\\s*$`) }).first().click();
        await page.waitForTimeout(150);
    };

    await test("a font size typed with words selected applies to those words only", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        await page.keyboard.type("Revenue grew");
        await page.keyboard.press("Home");
        for (let i = 0; i < 7; i++) await page.keyboard.press("Shift+ArrowRight");
        await page.locator("#floating-text-size").click();
        await page.keyboard.press("Control+a");
        await page.keyboard.type("40");
        await page.keyboard.press("Enter");
        const outcome = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return { content: el.content, size: el.styles.fontSize };
        }, ids.body);
        assert(/font-size:\s*40px[^>]*>Revenue</.test(JSON.stringify(outcome.content)) && outcome.size === "24px", JSON.stringify(outcome));
        await page.close();
    });

    await test("the floating toolbar turns bullets and numbering on and off, keeping formatting", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = '<b>Revenue</b> grew<br>Costs flat';
            delete el.textDocument;
            renderSlidesFromState();
        }, ids.body);
        await page.locator(`#${ids.body}`).dblclick();
        const contentOfBody = () => contentOf(page, ids.body);
        await page.locator("#floating-text-bullets").click();
        const bullets = await contentOfBody();
        await page.locator("#floating-text-numbers").click();
        const numbered = await contentOfBody();
        await page.locator("#floating-text-numbers").click();
        const plain = await contentOfBody();
        assert(JSON.stringify(bullets) === '[{"html":"<b>Revenue</b> grew","level":0},{"html":"Costs flat","level":0}]', `bullets: ${JSON.stringify(bullets)}`);
        assert(/^<ol/.test(numbered), `numbered: ${numbered}`);
        assert(plain === "<b>Revenue</b> grew<br>Costs flat", `numbering off: ${plain}`);
        await page.close();
    });

    await test("the floating toolbar does not cover the title while the body text is edited", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        await page.keyboard.type("Body text");
        const [toolbar, title] = [await page.locator("#floating-text-toolbar").boundingBox(), await page.locator(`#${ids.title}`).boundingBox()];
        const hits = toolbar.x < title.x + title.width && title.x < toolbar.x + toolbar.width && toolbar.y < title.y + title.height && title.y < toolbar.y + toolbar.height;
        assert(!hits, "the toolbar covers the title");
        await page.close();
    });

    await test("after a panel button, Escape still ends the edit and the text box shows normally", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        await page.keyboard.type("Alpha");
        await showPanelTab(page, "Style");
        await page.locator("#prop-align-center").click();
        await page.keyboard.press("Escape");
        const outcome = await page.evaluate(id => {
            const dom = document.getElementById(id);
            return {
                editing: dom.classList.contains("editing-text") || dom.querySelector(".text-element-content").isContentEditable,
                content: state.slides[currentSlideIndex].elements.find(e => e.id === id).content,
            };
        }, ids.body);
        assert(!outcome.editing, "the text box stayed in edit mode");
        assert(textOf(outcome.content) === "Alpha", `content: ${JSON.stringify(outcome.content)}`);
        await page.close();
    });

    await test("a centred bulleted list keeps each bullet beside its text", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const gap = await page.evaluate(async id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = [{ html: "Alpha", level: 0 }];
            el.styles.textAlign = "center";
            delete el.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const row = document.querySelector(`#${id} .ppt-bullet-row`);
            const marker = row.querySelector(".ppt-bullet-marker").getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(row.querySelector(".ppt-bullet-text"));
            return range.getBoundingClientRect().left - marker.right;
        }, ids.body);
        assert(gap >= 0 && gap < 40, `bullet is ${Math.round(gap)}px from its text`);
        await page.close();
    });

    await test("a bullet sits beside a large first word, not above it (shown and while editing)", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const offsetOf = selector =>
            page.evaluate(([id, selector]) => {
                const item = document.querySelector(`#${id} ${selector}`);
                const word = item.querySelector("span[style*='font-size']").getBoundingClientRect();
                const marker = item.querySelector(".ppt-bullet-marker")?.getBoundingClientRect();
                // Edit mode draws the marker with ::before; its line box is the item's first line.
                const markerBottom = marker ? marker.bottom : item.getBoundingClientRect().top + parseFloat(getComputedStyle(item, "::before").lineHeight || 0);
                return word.bottom - markerBottom;
            }, [ids.body, selector]);
        await page.evaluate(async id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = [{ html: '<span style="font-size: 48px;">Revenue</span> grew', level: 0 }];
            delete el.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, ids.body);
        const shown = await offsetOf(".ppt-bullet-row");
        assert(shown < 16, `shown: the bullet sits ${Math.round(shown)}px above the first word's bottom`);
        await page.locator(`#${ids.body}`).dblclick();
        await page.waitForTimeout(200);
        const baseline = await page.evaluate(id => {
            const item = document.querySelector(`#${id} .ppt-bullet-edit-item`);
            return getComputedStyle(item, "::before").display;
        }, ids.body);
        assert(baseline === "inline-block", `editing: the marker is ${baseline}, not inline on the first line`);
        await page.close();
    });

    await test("a centred bulleted list stays centred while it is edited", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.evaluate(async id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = [{ html: "Alpha", level: 0 }];
            el.styles.textAlign = "center";
            delete el.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, ids.body);
        await page.locator(`#${ids.body}`).dblclick();
        await page.waitForTimeout(200);
        const align = await page.evaluate(id => getComputedStyle(document.querySelector(`#${id} .ppt-bullet-edit-item`)).textAlign, ids.body);
        assert(align === "center", `edit list is aligned ${align}`);
        await page.close();
    });

    await test("Ctrl+Z while typing undoes the last word and stays in the text box; Ctrl+Y brings it back", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        await page.waitForTimeout(150); // the editor takes focus on the next frame
        await page.keyboard.type("Costs flat");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Hiring approvedd");
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        const outcome = await page.evaluate(id => ({
            editing: document.getElementById(id).classList.contains("editing-text"),
            content: state.slides[currentSlideIndex].elements.find(e => e.id === id).content,
        }), ids.body);
        assert(outcome.editing, "Ctrl+Z left the text box");
        assert(textOf(outcome.content) === "Costs flat\nHiring ", `content after Ctrl+Z: ${JSON.stringify(outcome.content)}`);
        await page.keyboard.press("Control+y");
        await page.waitForTimeout(100);
        const redone = await contentOf(page, ids.body);
        assert(textOf(redone) === "Costs flat\nHiring approvedd", `content after Ctrl+Y: ${JSON.stringify(redone)}`);
        await page.close();
    });

    await test("dragging a text box moves it without starting to edit its text", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = "Drag me";
            delete el.textDocument;
            renderSlidesFromState();
        }, ids.body);
        const box = await page.locator(`#${ids.body}`).boundingBox();
        await page.mouse.move(box.x + 40, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 40, box.y + box.height / 2 + 60, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(200);
        const outcome = await page.evaluate(id => ({
            editing: document.getElementById(id).classList.contains("editing-text"),
            y: parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).y),
        }), ids.body);
        assert(outcome.y > 168, `the box did not move (y=${outcome.y})`);
        assert(!outcome.editing, "dragging left the box in text edit mode");
        await page.close();
    });

    await test("after presenting, the editor zoom fits the slide again", async () => {
        const { page } = await openEditor(context);
        await page.locator("#btn-present").click();
        await page.waitForTimeout(900);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(700);
        const zoom = await page.evaluate(() => ({ zoom: stateZoom, fit: calculateFitZoom(), mode: zoomMode }));
        assert(zoom.mode !== "fit" || Math.abs(zoom.zoom - zoom.fit) < 0.01, `zoom ${Math.round(zoom.zoom * 100)}% but fit is ${Math.round(zoom.fit * 100)}%`);
        await page.close();
    });

    await test("leaving a presentation returns the editor exactly as it was, even when Escape comes while it is starting", async () => {
        const { page, errors } = await openEditor(context);
        const snapshot = () => page.evaluate(() => {
            const slide = document.querySelector(".slides section.present").getBoundingClientRect();
            const wrapper = document.getElementById("canvas-wrapper");
            const area = wrapper.getBoundingClientRect();
            return {
                playing: document.body.classList.contains("play-mode-active"),
                fullscreen: !!document.fullscreenElement,
                busy: _playModeExiting || _playModeEntering,
                button: document.getElementById("btn-present").title,
                layoutOff: Reveal.getConfig().disableLayout,
                slide: [slide.left - area.left, slide.top - area.top, slide.width, slide.height].map(Math.round).join(","),
                scrolls: wrapper.scrollWidth > wrapper.clientWidth + 1 || wrapper.scrollHeight > wrapper.clientHeight + 1,
            };
        });
        await page.evaluate(() => { zoomMode = "fit"; handleEditorViewportResize(); });
        await page.waitForTimeout(400);
        const before = await snapshot();
        assert(!before.scrolls, "a fitted slide needs scrollbars");
        for (const delay of [800, 0, 40]) {
            await page.locator("#btn-present").click();
            if (delay) await page.waitForTimeout(delay);
            await page.keyboard.press("Escape");
            await page.waitForTimeout(1500);
            const after = await snapshot();
            assert(JSON.stringify(after) === JSON.stringify(before), `Escape after ${delay} ms left ${JSON.stringify(after)} (was ${JSON.stringify(before)})`);
        }
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    const textToolbarShown = page =>
        page.evaluate(() => {
            const toolbar = document.getElementById("floating-text-toolbar");
            return !toolbar.classList.contains("hidden") && getComputedStyle(toolbar).visibility !== "hidden";
        });

    await test("the text toolbar appears while editing, never on mere hover; toolbars step aside while dragging", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = "Body text";
            delete el.textDocument;
            renderSlidesFromState();
        }, ids.body);
        const box = await page.locator(`#${ids.body}`).boundingBox();
        await page.mouse.move(box.x + 40, box.y + box.height / 2);
        await page.waitForTimeout(500);
        assert(!(await textToolbarShown(page)), "hovering a text box showed the toolbar");
        await page.mouse.click(box.x + 40, box.y + box.height / 2);
        await page.waitForTimeout(200);
        assert(await textToolbarShown(page), "editing a text box shows no toolbar");
        await page.keyboard.press("Escape");
        // A selected shape has a toolbar too; it must not hang in place while the shape is dragged.
        await page.mouse.click(5, 500);
        await page.evaluate(() => addShape("rectangle"));
        await page.waitForTimeout(300);
        const shapeId = await page.evaluate(() => state.selectedIds[0]);
        const shape = await page.locator(`#${shapeId}`).boundingBox();
        const shapeToolbar = () =>
            page.evaluate(() => {
                const toolbar = document.getElementById("floating-shape-toolbar");
                return !toolbar.classList.contains("hidden") && getComputedStyle(toolbar).visibility !== "hidden";
            });
        assert(await shapeToolbar(), "a selected shape has no toolbar");
        await page.mouse.move(shape.x + shape.width / 2, shape.y + shape.height / 2);
        await page.mouse.down();
        await page.mouse.move(shape.x + shape.width / 2 + 60, shape.y + shape.height / 2, { steps: 6 });
        const midDrag = await shapeToolbar();
        await page.mouse.up();
        await page.waitForTimeout(200);
        assert(!midDrag, "the toolbar stayed behind while the shape was dragged");
        assert(await shapeToolbar(), "the toolbar did not come back after the drop");
        await page.close();
    });

    await test("the insert bar is centred on the canvas and never covers the slide", async () => {
        const { page } = await openEditor(context);
        const geometry = () =>
            page.evaluate(() => {
                const bar = document.querySelector("#insert-toolbar-row .toolbar-secondary-bar").getBoundingClientRect();
                const slide = document.querySelector(".presentation-slide.present").getBoundingClientRect();
                const canvas = document.getElementById("canvas-wrapper").getBoundingClientRect();
                return { gap: slide.top - bar.bottom, offCentre: Math.abs(bar.left + bar.width / 2 - (canvas.left + canvas.width / 2)) };
            });
        for (const panelState of ["as opened", "panel toggled"]) {
            if (panelState === "panel toggled") {
                await page.locator("#toggle-properties-panel").click();
                await page.waitForTimeout(600);
            }
            const g = await geometry();
            assert(g.gap >= 0, `${panelState}: the insert bar overlaps the slide by ${Math.round(-g.gap)}px`);
            assert(g.offCentre <= 2, `${panelState}: the insert bar is ${Math.round(g.offCentre)}px off the canvas centre`);
        }
        await page.close();
    });

    const dragBy = async (page, box, dx, dy, from = null) => {
        const [x, y] = from || [box.x + box.width / 2, box.y + box.height / 2];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(200);
    };

    await test("a drawing made in Excalidraw lands on the slide as a movable picture and reopens with its scene", async () => {
        const { page, errors } = await openEditor(context);
        await newContentSlide(page);
        await clickTool(page, "#btn-add-drawing");
        await page.waitForSelector(".drawing-editor .excalidraw", { timeout: 20000 });
        await page.waitForTimeout(500);
        const canvas = await page.locator(".drawing-editor__canvas").boundingBox();
        await page.keyboard.press("r"); // Excalidraw's rectangle tool, straight from the keyboard
        await dragBy(page, canvas, 200, 120, [canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.4]);
        const slidesBefore = await page.evaluate(() => state.slides.length);
        await page.keyboard.press("Control+d"); // Excalidraw's duplicate, not the app's duplicate-slide
        await page.locator('[data-drawing-action="done"]').click();
        await page.waitForFunction(() => !isDrawingEditorOpen(), null, { timeout: 10000 });
        await page.waitForTimeout(300);
        const drawing = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.excalidraw);
            return el && { id: el.id, type: el.type, png: el.content.startsWith("data:image/png"), shapes: el.excalidraw.elements.length, x: parseFloat(el.x) };
        });
        assert(drawing && drawing.type === "image" && drawing.png, `no drawing on the slide: ${JSON.stringify(drawing)}`);
        assert(drawing.shapes >= 1, "the drawing has no Excalidraw elements");
        assert((await page.evaluate(() => state.slides.length)) === slidesBefore, "Ctrl+D in the drawing editor duplicated the slide");
        await dragBy(page, await page.locator(`#${drawing.id}`).boundingBox(), 60, 0);
        const movedX = await page.evaluate(id => parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).x), drawing.id);
        assert(movedX > drawing.x + 20, `the drawing did not move (x ${drawing.x} -> ${movedX})`);
        const box = await page.locator(`#${drawing.id}`).boundingBox();
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForFunction(() => (window.getOpenDrawingElements?.() || []).length > 0, null, { timeout: 20000 });
        const reopened = await page.evaluate(() => window.getOpenDrawingElements().length);
        await page.locator('[data-drawing-action="cancel"]').click();
        assert(reopened === drawing.shapes, `reopened with ${reopened} elements, saved ${drawing.shapes}`);
        assert(!errors.length, `page errors: ${errors.join("; ")}`);
        await page.close();
    });

    await test("a picture's corner handle resizes it, and its toolbar buttons work without deselecting it", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        const id = await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            const id = generateId("el");
            slide.elements.push({
                id,
                type: "image",
                content: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#fde68a"/></svg>'),
                excalidraw: { version: 1, elements: [], files: {}, appState: {}, naturalWidth: 400, naturalHeight: 300 },
                x: 300, y: 250, width: "300px", height: "225px", lockAspectRatio: true, imageAspectRatio: 4 / 3,
                styles: { zIndex: 50 },
            });
            renderSlidesFromState();
            selectElement(id);
            return id;
        });
        await page.waitForTimeout(300);
        const handle = await page.locator(`#${id} .resize-handle.br`).boundingBox();
        await dragBy(page, handle, 80, 60);
        const width = await page.evaluate(id => parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).width), id);
        assert(width > 330, `the corner handle did not resize the picture (width ${width})`);
        await page.locator("#floating-image-edit-drawing").click();
        await page.waitForTimeout(300);
        const opened = await page.evaluate(() => isDrawingEditorOpen());
        await page.locator('[data-drawing-action="cancel"]').click();
        assert(opened, "the drawing toolbar's Edit button did nothing (the click deselected the picture)");
        await page.close();
    });

    await test("drawings from the old whiteboard can still be moved", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        const id = await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            const id = generateId("el");
            slide.elements.push({
                id, type: "whiteboard", x: 300, y: 300, width: "160px", height: "100px", styles: { zIndex: 50 },
                drawingElement: { type: "draw_shape", shapeType: "rectangle", x: 0, y: 0, width: 160, height: 100, strokeColor: "#1f2937", strokeWidth: 2 },
                drawingViewBox: { x: 0, y: 0, width: 160, height: 100 },
            });
            renderSlidesFromState();
            return id;
        });
        await page.waitForTimeout(300);
        await dragBy(page, await page.locator(`#${id}`).boundingBox(), 70, 0);
        const x = await page.evaluate(id => parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).x), id);
        assert(x > 330, `the whiteboard drawing did not move (x=${x})`);
        await page.close();
    });

    await test("slide captures for PDF/PNG run at full size with list numbers as text, and the editor is restored", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const outcome = await page.evaluate(async id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            el.content = [{ html: "One", level: 0 }, { html: "Two", level: 0 }];
            delete el.textDocument;
            applyTextBulletState(el, "numbered", "upper-roman");
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 200));
            stateZoom = 0.7;
            applyZoom();
            const original = window.html2canvas;
            let seen = null;
            window.html2canvas = (node, options) => {
                seen = {
                    width: Math.round(node.getBoundingClientRect().width),
                    markers: [...node.querySelectorAll(".sf-export-list-marker")].map(m => m.textContent),
                };
                return original(node, { ...options, scale: 1 });
            };
            const link = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () {}; // keep the PNG download out of the test
            try {
                await exportPresentationPNG();
            } finally {
                window.html2canvas = original;
                HTMLAnchorElement.prototype.click = link;
            }
            document.getElementById("project-title-input").value = "Q3: review / final";
            return {
                seen,
                pageWidth: getExportPageSetup().width,
                zoomAfter: stateZoom,
                leftover: document.querySelectorAll(".sf-export-list-marker").length,
                pdfName: exportFileName("pdf"),
            };
        }, ids.body);
        assert(outcome.seen, "html2canvas was not called");
        assert(Math.abs(outcome.seen.width - outcome.pageWidth) <= 1, `captured at ${outcome.seen.width}px, page is ${outcome.pageWidth}px`);
        assert(outcome.seen.markers.join() === "I.,II.", `list numbers during capture: ${outcome.seen.markers}`);
        assert(Math.abs(outcome.zoomAfter - 0.7) < 1e-6, `editor zoom not restored (${outcome.zoomAfter})`);
        assert(outcome.leftover === 0, "list-number stand-ins were left in the editor");
        assert(outcome.pdfName === "Q3- review - final.pdf", `PDF file name: ${outcome.pdfName}`);
        await page.close();
    });

    await test("flowchart code survives a save and reopen: hyphenated labels, every shape, every link style", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            const { parseMermaidToGraph, graphToMermaid } = await import("./js/mermaid/mermaid-graph.js");
            const summary = graph => ({
                nodes: graph.nodes.map(n => `${n.id}:${n.label}:${n.shape}`).sort(),
                edges: graph.edges.map(e => `${e.from}>${e.to}:${e.label}:${e.arrow}:${e.lineStyle}`).sort(),
            });
            const sources = [
                "flowchart LR\n  A[Customer orders] --> B{In stock?}\n  B -->|Yes| C[Pack and ship]\n  B -->|No| D[Back-order]\n  D --> C",
                "flowchart TD\n  a[(DB)] --> b((Cloud)) --> c{{Hex}} --> d[[Queue]] --> e([Sci])\n  e --> f[/Para/] --> g[\\Doc\\] --> h>Actor]",
                'flowchart TD\n  A["Revenue (EUR) [Q3]"] -->|e-mail| B["x | y"]\n  A --- C\n  C -.-> D\n  D ==> E\n  E --o F\n  F --x G\n  G -- yes --> H',
            ];
            return sources.map(source => {
                const first = parseMermaidToGraph(source);
                const again = parseMermaidToGraph(graphToMermaid(first));
                return { same: JSON.stringify(summary(first)) === JSON.stringify(summary(again)), first: summary(first) };
            });
        });
        outcome.forEach((result, index) => assert(result.same, `source ${index + 1} changed on reopen: ${JSON.stringify(result.first)}`));
        assert(outcome[0].first.nodes.includes("D:Back-order:process"), `hyphenated label: ${outcome[0].first.nodes}`);
        assert(outcome[0].first.nodes.includes("B:In stock?:decision"), `decision shape: ${outcome[0].first.nodes}`);
        await page.close();
    });

    await test("the Mermaid editor reports a broken line and reopens with plain code", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await page.evaluate(() => window.openMermaidDialog());
        await page.waitForSelector(".mermaid-source-textarea", { state: "attached" });
        await page.locator("#mermaid-mode-code").click();
        const code = page.locator(".mermaid-source-textarea");
        await code.fill("flowchart LR\n  A[Customer orders] --> B{In stock?}\n  B -->|No| D[Back-order]\n  D -->");
        await code.dispatchEvent("input");
        await page.waitForTimeout(900);
        const error = await page.locator("#mermaid-diagnostics").textContent();
        assert(/Line 4/.test(error), `no error for the broken line: ${error}`);
        await code.fill("flowchart LR\n  A[Customer orders] --> B{In stock?}\n  B -->|No| D[Back-order]");
        await code.dispatchEvent("input");
        await page.waitForTimeout(900);
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(800);
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "mermaid").id);
        await page.evaluate(id => window.openMermaidDialog(id), id);
        await page.waitForTimeout(800);
        const reopened = await page.locator(".mermaid-source-textarea").inputValue();
        await page.evaluate(() => window.closeMermaidDialog?.());
        assert(!reopened.includes("sf:graph"), "the code box shows internal layout data");
        assert(reopened.includes("D[Back-order]") && reopened.includes("B{In stock?}"), `reopened code: ${reopened}`);
        await page.close();
    });

    await test("flowchart layout never overlaps nodes, even with a loop", async () => {
        const { page } = await openEditor(context);
        const overlaps = await page.evaluate(async () => {
            const { parseMermaidToGraph } = await import("./js/mermaid/mermaid-graph.js");
            const hits = graph => {
                const found = [];
                graph.nodes.forEach((a, i) => graph.nodes.slice(i + 1).forEach(b => {
                    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) found.push(`${a.id}/${b.id}`);
                }));
                return found;
            };
            return [
                "flowchart LR\n  A[Customer orders] --> B{In stock?}\n  B -->|Yes| C[Pack and ship]\n  B -->|No| D[Back-order]\n  D --> C",
                "flowchart TD\n  A[Start] --> B[A fairly long step name here] & C[Another long step name] & D[Third]",
                "flowchart TD\n  A --> B --> C --> A\n  C --> D",
            ].map(source => hits(parseMermaidToGraph(source)));
        });
        overlaps.forEach((found, index) => assert(!found.length, `layout ${index + 1} overlaps: ${found}`));
        await page.close();
    });

    await test("hand-drawn diagrams keep their boxes, and diagram SVGs draw arrowheads without id references", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            const { parseMermaidToGraph, graphToSvg } = await import("./js/mermaid/mermaid-graph.js");
            const graph = parseMermaidToGraph("flowchart LR\n  A[One] --> B{Two}\n  B --o C[Three]");
            const svg = graphToSvg(graph, { renderMode: "sketch", primaryColor: "#fde68a" });
            const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
            return {
                references: (svg.match(/url\(#/g) || []).length,
                shapes: doc.querySelectorAll(".mermaid-graph-node-shape[fill='#fde68a']").length,
                drawn: doc.querySelectorAll(".mermaid-graph-node-shape.is-drawn:not(.mermaid-graph-sketch-pass)").length,
                // Sketch goes over each outline a second time, unfilled.
                pencil: doc.querySelectorAll(".mermaid-graph-sketch-pass[fill='none']").length,
                heads: doc.querySelectorAll(".mermaid-graph-edge polygon, .mermaid-graph-edge circle").length,
            };
        });
        assert(outcome.references === 0, `SVG still references ids (${outcome.references})`);
        assert(outcome.shapes === 3 && outcome.drawn === 3 && outcome.pencil === 3, `hand-drawn boxes: ${JSON.stringify(outcome)}`);
        assert(outcome.heads === 2, `edge ends drawn: ${outcome.heads}`);
        await page.close();
    });

    await test("list controls are on the Content tab of a text box", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).click();
        await showPanelTab(page, "Content");
        assert(await page.locator("#prop-list-bullet").isVisible(), "no list controls on the Content tab");
        await page.close();
    });

    await test("a new slide's body is a bulleted list, and Tab never throws typing out of a text box", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.body}`).dblclick();
        await page.keyboard.type("Heat");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await page.keyboard.type("Gulf Stream");
        await page.keyboard.press("Escape");
        const items = await contentOf(page, ids.body);
        assert(Array.isArray(items) && items.length === 2 && items[1].level === 1, `body: ${JSON.stringify(items)}`);
        // A plain text box: Tab is a tab character, and what follows is still typed into the box.
        const plain = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            return el.id;
        });
        await page.locator(`#${plain}`).dblclick();
        await page.keyboard.type("Title");
        await page.keyboard.press("Tab");
        await page.keyboard.type("more");
        await page.keyboard.press("Escape");
        const title = String(await contentOf(page, plain));
        assert(/Title\s*more/.test(title.replace(/<[^>]+>/g, "")), `title: ${title}`);
        // An untouched body list is not shown outside the editor.
        // The new slide by id: addSlide puts it after the current slide, not at the end of the deck.
        const newSlide = await page.evaluate(() => { addSlide(); return state.slides[currentSlideIndex].id; });
        const shown = await page.evaluate(async id => {
            const bundle = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const html = await bundle.file("index.html").async("string");
            const data = JSON.parse(new DOMParser().parseFromString(html, "text/html").getElementById("presentation-data").textContent);
            return data.slides.find(slide => slide.id === id).elements.filter(e => e.placeholderRole === "content").length;
        }, newSlide);
        assert(shown === 0, "an empty body box was exported");
        await page.close();
    });

    await test("Tab moves through table cells even when typing straight on, and Escape keeps the cell", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await page.evaluate(() => addElement("table"));
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "table").id);
        const box = await page.evaluate(id => { const r = document.querySelector(`.slides [id="${id}"] .table-element-cell`).getBoundingClientRect(); return [r.x + 15, r.y + 15]; }, id);
        await page.mouse.dblclick(box[0], box[1]);
        await page.keyboard.press("Control+a");
        await page.keyboard.type("Current");
        await page.keyboard.press("Tab");
        await page.keyboard.type("Ocean");
        await page.keyboard.press("Tab");
        await page.keyboard.type("Warm");
        await page.keyboard.press("Escape");
        const row = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).tableData.cells[0].map(c => c.text), id);
        assert(row[0] === "Current" && row[1] === "Ocean" && row[2] === "Warm", `first row: ${JSON.stringify(row)}`);
        await page.close();
    });

    await test("objects inserted on a busy slide land below the title, not on it", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        const placed = await page.evaluate(() => {
            addElement("table"); // takes the body placeholder
            addChart("bar");
            addElement("shape", { shapeType: "arrow-right" });
            const els = state.slides[currentSlideIndex].elements;
            const title = els.find(e => e.placeholder === "Click to add title");
            const titleBottom = parseFloat(title.y) + parseFloat(title.height);
            return els.filter(e => ["chart", "shape"].includes(e.type) && !e.footerRole && !e.masterElement).map(e => ({ type: e.type, y: e.y, titleBottom }));
        });
        assert(placed.length >= 2 && placed.every(e => e.y >= e.titleBottom), JSON.stringify(placed));
        await page.close();
    });

    await test("on a crowded slide, new objects shrink to fit beside the content instead of covering it", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        const outcome = await page.evaluate(() => {
            addElement("table");
            addChart("bar");
            addChart("line");
            addChart("pie");
            addShape("arrow-right");
            const boxes = state.slides[currentSlideIndex].elements
                .filter(e => !e.footerRole && !e.editableMasterFooterElement && !e.isMasterElement)
                .map(e => ({ type: e.type, x: parseFloat(e.x), y: parseFloat(e.y), w: parseFloat(e.width), h: parseFloat(e.height) }));
            const overlapping = [];
            boxes.forEach((a, i) =>
                boxes.slice(i + 1).forEach(b => {
                    if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0) {
                        overlapping.push(`${a.type}/${b.type}`);
                    }
                }),
            );
            return { overlapping, smallest: Math.min(...boxes.filter(b => b.type === "chart").map(b => b.w)) };
        });
        assert(!outcome.overlapping.length, `overlapping: ${outcome.overlapping}`);
        assert(outcome.smallest >= 200, `a chart was shrunk too far: ${outcome.smallest}px`);
        await page.close();
    });

    await test("objects have a Motion tab to add animations, and the Transitions button shows the transition", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.title}`).dblclick();
        await page.keyboard.type("Animated");
        await page.keyboard.press("Escape");
        await showPanelTab(page, "Motion");
        assert(await page.locator("#properties-panel button", { hasText: "Add animation" }).isVisible(), "no way to add an animation");
        const clipped = await page.evaluate(() => {
            const bar = document.querySelector(".properties-tabbar").getBoundingClientRect();
            return [...document.querySelectorAll(".properties-tab")].filter(t => t.getBoundingClientRect().right > bar.right + 1).map(t => t.innerText.trim());
        });
        assert(!clipped.length, `tabs cut off: ${clipped}`);
        await clickTool(page, "#toggle-transitions-modal");
        await page.waitForTimeout(300);
        assert(await page.locator("#prop-slide-transition").isVisible(), "the transition control is not shown");
        await page.close();
    });

    await test("a loop back in a flowchart goes around the boxes instead of through them", async () => {
        const { page } = await openEditor(context);
        const crossings = await page.evaluate(async () => {
            const graph = await import("/js/mermaid/mermaid-graph.js");
            const model = graph.layoutGraphModel(graph.parseMermaidToGraph("flowchart LR\n A[One] --> B[Two]\n B --> C[Three]\n C --> D[Four]\n D --> A\n"));
            const svg = new DOMParser().parseFromString(graph.graphToSvg(model), "image/svg+xml");
            const lowestPoint = d => Math.max(...(d.match(/-?\d+(\.\d+)?/g) || []).filter((_, i) => i % 2 === 1).map(Number));
            const paths = [...svg.querySelectorAll("path")].map(p => p.getAttribute("d") || "").filter(d => /^M/.test(d));
            const boxesBottom = Math.max(...model.nodes.map(n => n.y + n.height));
            return { paths: paths.length, lowest: Math.max(...paths.map(lowestPoint)), boxesBottom };
        });
        assert(crossings.lowest > crossings.boxesBottom, `the D --> A link runs through the row: ${JSON.stringify(crossings)}`);
        await page.close();
    });

    // Mermaid dialog helpers: a node's centre in the preview, and the preview's diagram state as plain data.
    const mermaidNodeCenter = (page, label) => page.evaluate(label => {
        const node = [...document.querySelectorAll("#mermaid-preview .mermaid-graph-node")].find(n => n.textContent.trim() === label);
        const r = node?.querySelector("rect,path,polygon")?.getBoundingClientRect();
        return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
    }, label);
    const mermaidPreviewInfo = page => page.evaluate(() => ({
        labels: [...document.querySelectorAll("#mermaid-preview .mermaid-graph-node")].map(n => n.textContent.trim()),
        code: document.querySelector("#mermaid-editor-host textarea")?.value || "",
        svg: document.querySelector("#mermaid-preview svg")?.outerHTML || "",
    }));

    await test("mermaid: dialog buttons act once however often it was opened; drags, double-clicks, handle drops and curved routing work", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(700);
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(700);
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "mermaid").id);
        // Opened four times in all: one click on Child must add one node (it added four).
        for (let i = 0; i < 3; i++) {
            await page.evaluate(id => openMermaidDialog(id), id);
            await page.waitForTimeout(500);
        }
        let at = await mermaidNodeCenter(page, "Process");
        await page.mouse.click(at[0], at[1]);
        await page.waitForTimeout(300);
        const before = (await mermaidPreviewInfo(page)).labels.length;
        await page.locator("#mermaid-add-child").click();
        await page.waitForTimeout(400);
        const afterChild = (await mermaidPreviewInfo(page)).labels.length;
        assert(afterChild === before + 1, `one click on Child added ${afterChild - before} nodes`);

        // A dragged node stays where it is dropped (it jumped back).
        at = await mermaidNodeCenter(page, "End");
        await page.mouse.move(at[0], at[1]);
        await page.mouse.down();
        await page.mouse.move(at[0] + 140, at[1] + 70, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(400);
        const moved = await mermaidNodeCenter(page, "End");
        assert(Math.abs(moved[0] - at[0]) > 60 && Math.abs(moved[1] - at[1]) > 30, `dragged node: ${at} -> ${moved}`);

        // Double-clicking empty canvas adds a node (nothing happened).
        const blank = await page.evaluate(() => { const r = document.getElementById("mermaid-preview").getBoundingClientRect(); return [r.x + 40, r.y + r.height - 40]; });
        const countBefore = (await mermaidPreviewInfo(page)).labels.length;
        await page.mouse.dblclick(blank[0], blank[1]);
        await page.waitForTimeout(400);
        assert((await mermaidPreviewInfo(page)).labels.length === countBefore + 1, "double-clicking the canvas added no node");
        // Escape ends the rename of the new node, not the whole dialog.
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        assert(await page.locator("#mermaid-dialog .mermaid-dialog-panel").isVisible(), "Escape in the rename box closed the dialog");

        // Dropping a connect handle on another node links the two (it made a new node).
        const handle = await page.evaluate(() => {
            const node = [...document.querySelectorAll("#mermaid-preview .mermaid-graph-node")].find(n => n.textContent.trim() === "Start");
            const r = document.querySelector(`#mermaid-preview .mermaid-graph-connect-handle[data-node-id="${node.dataset.nodeId}"]`).getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        });
        const target = await mermaidNodeCenter(page, "End");
        const countLinked = (await mermaidPreviewInfo(page)).labels.length;
        await page.mouse.move(handle[0], handle[1]);
        await page.mouse.down();
        await page.mouse.move(target[0], target[1], { steps: 10 });
        await page.mouse.up();
        await page.waitForTimeout(400);
        const linked = await mermaidPreviewInfo(page);
        assert(linked.labels.length === countLinked, `a handle dropped on a node made a new node: ${linked.labels}`);
        assert(/A\[Start\] --> D\[End\]|A --> D\b/.test(linked.code), `no Start --> End link: ${linked.code}`);

        // Curved routing draws curves (the edges stayed square).
        await page.locator("#mermaid-routing-style").selectOption("curved");
        await page.waitForTimeout(400);
        assert(/ C [\d.-]/.test((await mermaidPreviewInfo(page)).svg), "curved routing drew no curves");
        await page.evaluate(() => closeMermaidDialog());
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("mermaid: themes recolour flowcharts, Draw and Sketch differ, and the controls follow the diagram type", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(700);
        // Diagram Style is there in the default Visual mode (it was only shown in Split mode).
        assert(await page.locator("#mermaid-font-family").isVisible(), "the Diagram Style section is hidden in Visual mode");
        const svg = async () => (await mermaidPreviewInfo(page)).svg;
        const plain = await svg();
        await page.locator("#mermaid-theme-select").selectOption("dark");
        await page.waitForTimeout(400);
        const dark = await svg();
        assert(dark !== plain && /fill="#1f2937"/i.test(dark), "the dark theme did not recolour the flowchart");
        await page.locator("#mermaid-theme-select").selectOption("default");
        await page.locator("#mermaid-render-mode").selectOption("draw");
        await page.waitForTimeout(400);
        const drawn = await svg();
        await page.locator("#mermaid-render-mode").selectOption("sketch");
        await page.waitForTimeout(400);
        const sketched = await svg();
        assert(drawn !== plain && sketched !== drawn && /mermaid-graph-sketch-pass/.test(sketched), "Draw and Sketch look the same");
        // A Gantt chart: no flowchart tools and no hand-drawn look; a state diagram: one hand-drawn look.
        await page.locator("#mermaid-template-select").selectOption("gantt");
        await page.waitForTimeout(1500);
        const gantt = await page.evaluate(() => ({
            child: !!document.getElementById("mermaid-add-child").offsetParent,
            layout: !!document.getElementById("mermaid-layout-mode").offsetParent,
            render: document.getElementById("mermaid-render-mode").disabled,
        }));
        assert(!gantt.child && !gantt.layout && gantt.render, `Gantt dialog controls: ${JSON.stringify(gantt)}`);
        await page.locator("#mermaid-template-select").selectOption("state");
        await page.waitForTimeout(1200);
        const modes = await page.evaluate(() => [...document.getElementById("mermaid-render-mode").options].filter(o => !o.hidden).map(o => o.textContent));
        assert(JSON.stringify(modes) === '["Real","Hand-drawn"]', `state diagram looks: ${modes}`);
        const classic = await svg();
        await page.locator("#mermaid-render-mode").selectOption("sketch");
        await page.waitForTimeout(1500);
        const rough = await svg();
        assert(rough.replace(/id="[^"]*"/g, "").length !== classic.replace(/id="[^"]*"/g, "").length, "the state diagram did not change to its hand-drawn look");
        const layoutModes = await page.evaluate(() => [...document.querySelectorAll("#mermaid-layout-mode option")].map(o => o.value));
        assert(!layoutModes.includes("auto"), `"Auto" layout (same as Assisted) is still offered: ${layoutModes}`);
        await page.evaluate(() => closeMermaidDialog());
        const placeholders = await page.evaluate(() => COMMANDS.filter(c => ["graph-create-group", "graph-generate-legend"].includes(c.id)).length);
        assert(placeholders === 0, "the placeholder Graph commands are still in the command palette");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("mermaid: a loop keeps its first step first, and diagrams Mermaid draws get a box of their shape and readable text", async () => {
        const { page } = await openFreshEditor(context);
        const order = await page.evaluate(async () => {
            const graph = await import("./js/mermaid/mermaid-graph.js");
            const model = graph.parseMermaidToGraph("flowchart LR\n  A[Commit] --> B[Build]\n  B --> C[Test]\n  C --> D{Pass?}\n  D -->|No| F[Fix]\n  F --> A");
            return model.nodes.slice().sort((a, b) => a.x - b.x).map(n => n.label);
        });
        assert(order[0] === "Commit", `left-to-right order: ${order}`);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(600);
        await page.locator("#mermaid-template-select").selectOption("gantt");
        await page.waitForTimeout(1500);
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(800);
        const gantt = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "mermaid");
            const sizes = (el.svgContent.match(/font-size:\s*(\d+)/g) || []).map(m => Number(m.replace(/\D/g, "")));
            return { width: parseFloat(el.width), height: parseFloat(el.height), text: Math.max(...sizes, 0) };
        });
        assert(gantt.width / gantt.height > 3, `a Gantt chart in a ${gantt.width}x${gantt.height} box`);
        assert(gantt.text >= 16, `Gantt text ${gantt.text}px (the diagram's font size is 16)`);
        await page.close();
    });

    await test("mermaid: Branch Reveal shows a flowchart step by step in the show, and switches off again", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(700);
        await page.locator("#mermaid-branch-reveal").click();
        await page.waitForTimeout(300);
        assert((await page.locator("#mermaid-branch-reveal").getAttribute("aria-pressed")) === "true", "Branch Reveal does not show as on");
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(800);
        const id = await page.evaluate(() => { state.selectedIds = []; renderSlidesFromState(); return state.slides[currentSlideIndex].elements.find(e => e.type === "mermaid").id; });
        const shown = () => page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            return [...node.querySelectorAll(".mermaid-graph-node")].filter(n => parseFloat(getComputedStyle(n).opacity) > 0.5).map(n => n.textContent.trim()).join(",");
        }, id);
        await page.locator("#btn-present").click();
        await page.waitForTimeout(1500);
        const seq = [await shown()];
        for (let k = 0; k < 4; k++) { await page.keyboard.press("ArrowRight"); await page.waitForTimeout(700); seq.push(await shown()); }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(600);
        assert(JSON.stringify(seq) === JSON.stringify(["", "Start", "Start,Decision", "Start,Decision,Process", "Start,Decision,Process,End"]), `steps shown per click: ${JSON.stringify(seq)}`);
        // Switched off, the diagram is there at once.
        await page.evaluate(id => openMermaidDialog(id), id);
        await page.waitForTimeout(600);
        await page.locator("#mermaid-branch-reveal").click();
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(800);
        await page.locator("#btn-present").click();
        await page.waitForTimeout(1500);
        const whole = await shown();
        await page.keyboard.press("Escape");
        assert(whole === "Start,Decision,Process,End", `with Branch Reveal off the show starts with: ${whole}`);
        await page.close();
    });

    await test("mermaid: the PowerPoint export sends diagrams as pictures with Mermaid's colours", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(600);
        await page.locator("#mermaid-template-select").selectOption("mindmap");
        await page.waitForTimeout(1500);
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(800);
        // The request PowerPoint is made from: the mind map must be a picture whose nodes keep their colours (the
        // server drew Mermaid's SVG without its CSS: black boxes, missing labels).
        const sent = await page.evaluate(async () => {
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            const el = body.state.slides.flatMap(s => s.elements).find(e => e.exportedFrom === "mermaid" || e.type === "mermaid");
            if (el?.type !== "image") return { type: el?.type };
            const img = new Image();
            img.src = el.content;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, img.width, img.height).data;
            let coloured = 0;
            let black = 0;
            for (let i = 0; i < data.length; i += 4 * 7) {
                if (data[i + 3] < 200) continue;
                const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
                if (Math.max(r, g, b) - Math.min(r, g, b) > 60) coloured++;
                else if (r + g + b < 60) black++;
            }
            return { type: el.type, png: el.content.startsWith("data:image/png"), coloured, black };
        });
        assert(sent.type === "image" && sent.png, `the diagram was sent as ${JSON.stringify(sent)}`);
        assert(sent.coloured > sent.black * 3, `mind map picture colours: ${JSON.stringify(sent)}`);
        await page.close();
    });

    await test("packaging: SVG pictures go to PowerPoint as PNGs drawn by the browser (no Cairo needed)", async () => {
        const { page } = await openFreshEditor(context);
        const sent = await page.evaluate(async () => {
            addSlide();
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#e11d48"/></svg>';
            state.slides[currentSlideIndex].elements.push({ id: generateId("el"), type: "image", content: `data:image/svg+xml;base64,${btoa(svg)}`, x: 100, y: 100, width: "200px", height: "100px", styles: { zIndex: 5 } });
            renderSlidesFromState();
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            const el = body.state.slides.flatMap(s => s.elements).find(e => e.type === "image" && e.width === "200px");
            const img = new Image();
            img.src = el.content;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            canvas.getContext("2d").drawImage(img, 0, 0);
            const [r, g, b, a] = canvas.getContext("2d").getImageData(img.width / 2, img.height / 2, 1, 1).data;
            return { png: el.content.startsWith("data:image/png"), size: [img.width, img.height], pixel: [r, g, b, a] };
        });
        // The server needed CairoSVG and the Cairo library for this, usually missing on Windows and macOS.
        assert(sent.png, `the SVG picture was sent as ${JSON.stringify(sent)}`);
        assert(sent.size[0] === 400 && sent.size[1] === 200 && sent.pixel[0] > 200 && sent.pixel[1] < 60, `PNG of the picture: ${JSON.stringify(sent)}`);
        await page.close();
    });

    await test("shared and exported viewers show charts, diagrams and equations as pictures", async () => {
        const { page, errors } = await openEditor(context);
        await newContentSlide(page);
        const outcome = await page.evaluate(async () => {
            addChart("bar");
            const slide = state.slides[currentSlideIndex];
            slide.elements.push(
                { id: "el_mm", type: "mermaid", x: 40, y: 400, width: "300px", height: "120px", styles: {},
                  svgContent: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>' },
                { id: "el_eq", type: "equation", x: 400, y: 400, width: "300px", height: "auto", latexSrc: "\\frac{a}{b}", content: "", styles: { color: "#000000", fontSize: "28px" } },
            );
            const bundle = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const html = await bundle.file("index.html").async("string");
            const data = JSON.parse(new DOMParser().parseFromString(html, "text/html").getElementById("presentation-data").textContent);
            const els = data.slides[currentSlideIndex].elements;
            return {
                types: els.filter(e => e.exportedFrom).map(e => `${e.exportedFrom}>${e.type}`).sort(),
                files: Object.keys(bundle.files).filter(name => name.startsWith("assets/")),
            };
        });
        assert(JSON.stringify(outcome.types) === JSON.stringify(["chart>image", "equation>image", "mermaid>image"]), JSON.stringify(outcome));
        assert(outcome.files.some(name => name.endsWith(".svg")) && !outcome.files.some(name => name.includes("+")), `asset names: ${outcome.files}`);
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("a new drawing on a dark theme starts with light ink on the slide's colour", async () => {
        const { page } = await openEditor(context);
        const colors = await page.evaluate(() => {
            state.presentationTheme = "horizon";
            return _newDrawingColors();
        });
        assert(colors.currentItemStrokeColor === "#eef4ff" && colors.viewBackgroundColor.toLowerCase() !== "#ffffff", JSON.stringify(colors));
        await page.close();
    });

    await test("Ctrl+D duplicates the selected object, or the slide when nothing is selected", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.locator(`#${ids.title}`).dblclick();
        await page.keyboard.type("Copy me");
        await page.keyboard.press("Escape");
        const count = () => page.evaluate(() => [state.slides.length, state.slides[currentSlideIndex].elements.filter(e => /Copy me/.test(JSON.stringify(e.content))).length]);
        const before = await count();
        await page.keyboard.press("Control+d");
        await page.waitForTimeout(200);
        const withSelection = await count();
        assert(withSelection[0] === before[0] && withSelection[1] === 2, `with a box selected: ${before} -> ${withSelection}`);
        await page.keyboard.press("Escape");
        await page.mouse.click(5, 500);
        await page.keyboard.press("Control+d");
        await page.waitForTimeout(200);
        assert((await count())[0] === before[0] + 1, "Ctrl+D with nothing selected did not duplicate the slide");
        await page.close();
    });

    await test("Shift+click adds a text box to the selection without starting to edit it", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        await page.evaluate(ids => {
            const els = state.slides[currentSlideIndex].elements;
            els.find(e => e.id === ids.title).content = "Title";
            els.find(e => e.id === ids.body).content = [{ html: "Body", level: 0 }];
            renderSlidesFromState();
        }, ids);
        await page.locator(`#${ids.body}`).click();
        await page.keyboard.press("Escape");
        await page.keyboard.down("Shift");
        await page.locator(`#${ids.title}`).click();
        await page.keyboard.up("Shift");
        const outcome = await page.evaluate(() => ({ selected: state.selectedIds.length, editing: !!document.querySelector(".slides .editing-text") }));
        assert(outcome.selected === 2 && !outcome.editing, JSON.stringify(outcome));
        await page.close();
    });

    await test("the footer brand keeps its capitals through saving, and gets them back in decks that lost them", async () => {
        const { page } = await openEditor(context);
        const outcome = await page.evaluate(() => {
            updateMasterSlide("content", { logoText: "Smith lab" }); // new decks have no logo text
            addSlide();
            const logo = () => state.slides[currentSlideIndex].elements.find(e => e.footerRole === "logo");
            const kept = getPersistableState().slides[currentSlideIndex].elements.find(e => e.footerRole === "logo")?.styles?.textTransform;
            delete logo().styles.textTransform; // a deck saved before the fix
            renderSlidesFromState();
            return { kept, healed: logo()?.styles?.textTransform };
        });
        assert(outcome.kept === "uppercase" && outcome.healed === "uppercase", JSON.stringify(outcome));
        await page.close();
    });

    await test("a chart's data can be edited: double-click, type down the rows with Tab, undo with Ctrl+Z", async () => {
        const { page, errors } = await openEditor(context);
        await newContentSlide(page);
        await page.evaluate(() => addChart("pie"));
        const chart = () => page.evaluate(() => {
            const e = state.slides[currentSlideIndex].elements.find(x => x.type === "chart");
            return { type: e.chartType, labels: e.chartData.labels.slice(0, 2), data: e.chartData.datasets[0].data.slice(0, 2), colours: new Set([].concat(e.chartData.datasets[0].backgroundColor)).size };
        });
        assert((await chart()).colours >= 5, `pie slices share colours: ${JSON.stringify(await chart())}`);
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "chart").id);
        const box = await page.locator(`.slides [id="${id}"]`).boundingBox();
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(400);
        for (const [label, value] of [["Light", "50"], ["Deep", "20"]]) {
            await page.keyboard.press("Control+a");
            await page.keyboard.type(label);
            await page.keyboard.press("Tab");
            await page.keyboard.type(value);
            await page.keyboard.press("Tab");
        }
        const typed = await chart();
        assert(typed.labels.join() === "Light,Deep" && typed.data.join() === "50,20", `after typing: ${JSON.stringify(typed)}`);
        assert(await page.evaluate(id => !!document.querySelector(`.slides [id="${id}"] .resize-handle`), id), "redrawing the chart removed its handles");
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        const undone = await chart();
        assert(undone.data.join() !== "50,20", `Ctrl+Z in the editor did not undo the chart: ${JSON.stringify(undone)}`);
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("a table grows with added rows and columns instead of cutting them off", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        const outcome = await page.evaluate(() => {
            addElement("table");
            const table = () => state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            selectElement(table().id, "replace");
            const grow = mutator => mutateSelectedTableData(mutator, { fitElement: true });
            for (let i = 0; i < 6; i++) grow(t => { t.cols += 1; t.colWidths.push(140); t.cells.forEach(row => row.push({ text: "", styles: {} })); });
            const page = getPresentationPageSetupConfig();
            const sum = values => values.reduce((a, b) => a + b, 0);
            return { cols: table().tableData.cols, width: parseFloat(table().width), grid: sum(table().tableData.colWidths), right: table().x + parseFloat(table().width), pageWidth: page.width };
        });
        assert(outcome.cols === 10 && outcome.width === outcome.grid, `box does not follow the grid: ${JSON.stringify(outcome)}`);
        assert(outcome.right <= outcome.pageWidth, `the table runs off the slide: ${JSON.stringify(outcome)}`);
        await page.close();
    });

    await test("opening Presenter View does not end the presentation, and it gets the slide's colours", async () => {
        const { page } = await openEditor(context);
        const popupPromise = context.waitForEvent("page", { timeout: 8000 });
        await page.locator("#btn-present").click();
        await page.waitForTimeout(900);
        await page.evaluate(() => {
            openPresenterView();
            document.dispatchEvent(new Event("fullscreenchange")); // what the browser does when a window opens
        });
        const popup = await popupPromise;
        await popup.waitForTimeout(1200);
        const outcome = {
            presenting: await page.evaluate(() => document.body.classList.contains("play-mode-active")),
            background: await popup.evaluate(() => {
                const section = document.querySelector("#presenter-current > section");
                return section ? { bg: getComputedStyle(section).backgroundImage + getComputedStyle(section).backgroundColor, fits: section.getBoundingClientRect().width <= document.getElementById("presenter-current").clientWidth + 1 } : null;
            }),
        };
        assert(outcome.presenting, "opening Presenter View ended the presentation");
        assert(outcome.background && !/^nonergba\(0, 0, 0, 0\)$/.test(outcome.background.bg) && outcome.background.fits, JSON.stringify(outcome));
        await popup.close();
        await page.keyboard.press("Escape");
        await page.close();
    });

    await test("3D background: readable on/off toggle, saturation 0 is grey, the scene still shows on light slides", async () => {
        const { page } = await openEditor(context);
        await page.mouse.click(5, 500);
        await showPanelTab(page, "Style");
        const bg = () => page.evaluate(() => state.slides[currentSlideIndex].background || null);
        await page.locator("#prop-slide-bg-three").click();
        await page.waitForTimeout(600);
        assert((await bg())?.type === "three", "the 3D background did not turn on");
        const button = await page.locator("#prop-slide-bg-three").evaluate(node => {
            const style = getComputedStyle(node);
            const rgb = value => value.match(/\d+/g).slice(0, 3).map(Number);
            const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            return { label: node.innerText.trim(), contrast: Math.abs(lum(rgb(style.backgroundColor)) - lum(rgb(style.color))) };
        });
        assert(/on/i.test(button.label) && button.contrast > 0.4, `the active toggle is unreadable: ${JSON.stringify(button)}`);
        await page.locator("#prop-slide-bg-saturate").evaluate(node => { node.value = 0; node.dispatchEvent(new Event("input", { bubbles: true })); node.dispatchEvent(new Event("change", { bubbles: true })); });
        await page.waitForTimeout(400);
        const filter = await page.evaluate(() => getComputedStyle(document.querySelector(".reveal .slides section.present .slide-background-media")).filter);
        assert((await bg()).saturate === 0 && /saturate\(0\)/.test(filter), `saturation 0 ignored: ${JSON.stringify(await bg())} ${filter}`);
        // Adding light on a white slide bleaches the scene away: on light slides it must still show.
        const darkest = await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 640;
            canvas.height = 360;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, 640, 360);
            const scene = THEME_MOTION_ENGINE.buildScene({ style: "lattice", seed: 3 }, 16 / 9);
            THEME_MOTION_ENGINE.draw(ctx, scene, 640, 360, { fg: "#111827", accent: "#93c5fd", accent2: "#e0f2fe" }, 0);
            const data = ctx.getImageData(0, 0, 640, 360).data;
            let min = 255;
            for (let i = 0; i < data.length; i += 4) min = Math.min(min, (data[i] + data[i + 1] + data[i + 2]) / 3);
            return min;
        });
        assert(darkest < 200, `the scene vanished on a light slide (darkest pixel ${darkest})`);
        await page.locator("#prop-slide-bg-three").click();
        await page.waitForTimeout(400);
        assert((await bg()) === null, "clicking the active toggle did not turn the background off");
        await page.close();
    });

    await test("molecules: an XYZ small molecule is drawn, an unreadable file says so, and exports get a picture", async () => {
        const { page, errors } = await openEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-"));
        const water = path.join(dir, "water.xyz");
        const broken = path.join(dir, "broken.pdb");
        fs.writeFileSync(water, "3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n");
        fs.writeFileSync(broken, "not a molecule\n");
        const insert = async file => {
            await page.evaluate(() => addSlide());
            const chooser = page.waitForEvent("filechooser");
            await clickTool(page, "button[title='PDB or Trajectory']");
            await (await chooser).setFiles(file);
            await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "molecule"));
            return page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id);
        };
        const waterId = await insert(water);
        const snapshot = await page.evaluate(async id => {
            const frame = document.querySelector(`.slides [id="${id}"] .molecule-embed-frame`);
            const dataUrl = await requestMoleculeSnapshot(frame, 15000);
            const exportState = { slides: [{ elements: [JSON.parse(JSON.stringify(state.slides[currentSlideIndex].elements.find(e => e.id === id)))] }] };
            await replaceMoleculesWithPictures(exportState);
            return { length: dataUrl ? dataUrl.length : 0, exported: exportState.slides[0].elements[0].type };
        }, waterId);
        assert(snapshot.length > 2000, "the XYZ molecule was not drawn (no picture of it)");
        assert(snapshot.exported === "image", `export kept a ${snapshot.exported} placeholder`);
        const brokenId = await insert(broken);
        await page.waitForTimeout(2500);
        const frame = page.frames().find(f => f !== page.mainFrame() && f.parentFrame() === page.mainFrame() && f.url().startsWith("about:srcdoc") === true) || null;
        const messages = await Promise.all(page.frames().filter(f => f !== page.mainFrame()).map(f => f.evaluate(() => document.querySelector(".top.is-error")?.innerText || "").catch(() => "")));
        assert(messages.some(text => /could not show/i.test(text)), `no visible message for an unreadable file: ${JSON.stringify(messages)} ${brokenId} ${!!frame}`);
        const hiddenCancel = await page.evaluate(() => {
            selectElement(state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id, "replace");
            return true;
        });
        await showPanelTab(page, "Content");
        assert(hiddenCancel && !(await page.locator("#prop-molecule-cancel-layer-edit").isVisible()), "the hidden Cancel button is showing");
        assert(!errors.length, errors.join("; "));
        fs.rmSync(dir, { recursive: true, force: true });
        await page.close();
    });

    // Two short helices (chains A and B) and a 20-frame DCD trajectory of them, written here so the tests need no
    // data files.
    const writeTestProtein = dir => {
        const fs = require("fs");
        const path = require("path");
        const lines = [];
        const coords = [];
        let serial = 1;
        for (const [chain, x0, z0, dir] of [["A", 0, 0, 1], ["B", 10, 25, -1]]) {
            for (let i = 0; i < 12; i++) {
                const t = (100 * i * Math.PI) / 180;
                for (const [name, r, dphi, dz, el] of [["N", 1.55, -28, -0.9, "N"], ["CA", 2.3, 0, 0, "C"], ["C", 1.6, 28, 0.9, "C"], ["O", 1.8, 40, 2, "O"]]) {
                    const p = t + (dphi * Math.PI) / 180;
                    const xyz = [x0 + r * Math.cos(p), r * Math.sin(p), z0 + dir * (1.5 * i + dz * 0.5)];
                    coords.push(xyz);
                    lines.push(`ATOM  ${String(serial++).padStart(5)} ${name.padEnd(4)} ALA ${chain}${String(i + 1).padStart(4)}    ${xyz.map(v => v.toFixed(3).padStart(8)).join("")}  1.00 20.00           ${el}`);
                }
            }
        }
        const pdb = path.join(dir, "helices.pdb");
        fs.writeFileSync(pdb, lines.join("\n") + "\nEND\n");
        const dcd = (file, atoms, frames) => {
            const record = body => Buffer.concat([Buffer.from(new Int32Array([body.length]).buffer), body, Buffer.from(new Int32Array([body.length]).buffer)]);
            const header = Buffer.alloc(84);
            header.write("CORD", 0);
            header.writeInt32LE(frames, 4);
            header.writeInt32LE(1, 12);
            header.writeInt32LE(frames, 16);
            header.writeFloatLE(0.002, 40);
            header.writeInt32LE(24, 80);
            const title = Buffer.alloc(84);
            title.writeInt32LE(1, 0);
            title.write("SlideHelix test", 4);
            const parts = [record(header), record(title), record(Buffer.from(new Int32Array([atoms]).buffer))];
            for (let f = 0; f < frames; f++) {
                for (let axis = 0; axis < 3; axis++) {
                    parts.push(record(Buffer.from(new Float32Array(Array.from({ length: atoms }, (_, i) => (coords[i % coords.length][axis] + (axis === 1 ? f * 0.3 : 0)))).buffer)));
                }
            }
            fs.writeFileSync(file, Buffer.concat(parts));
            return file;
        };
        return { pdb, dcd: dcd(path.join(dir, "swing.dcd"), coords.length, 20), wrong: dcd(path.join(dir, "other.dcd"), coords.length + 5, 3) };
    };
    const insertMoleculeFile = async (page, file) => {
        await page.evaluate(() => addSlide());
        const chooser = page.waitForEvent("filechooser");
        await clickTool(page, "button[title='PDB or Trajectory']");
        await (await chooser).setFiles(file);
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "molecule"));
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id);
        const viewer = async () => {
            const frame = await (await page.locator(`.slides [id="${id}"] iframe`).elementHandle()).contentFrame();
            await frame.waitForFunction(() => window.sfMoleculeViewer?.component() && !document.querySelector(".top").className.includes("is-loading"), null, { timeout: 20000 });
            return frame;
        };
        return { id, viewer };
    };

    await test("overnight: a molecule saved with the empty stage's view (looking at the origin) is fitted again", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const { pdb } = writeTestProtein(fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-view-")));
        // The test protein sits away from the origin; this is the view a viewer reported before it had loaded.
        const id = await page.evaluate(data => {
            addSlide();
            const shifted = data.split("\n").map(line => /^ATOM/.test(line)
                ? line.slice(0, 30) + [30, 40, 20].map((d, k) => (parseFloat(line.slice(30 + k * 8, 38 + k * 8)) + d).toFixed(3).padStart(8)).join("") + line.slice(54)
                : line).join("\n");
            _upsertMoleculeElement({ ...createMoleculeElementData({ data: shifted, name: "Shifted", format: "pdb" }), moleculeViewState: { orientation: [80, 0, 0, 0, 0, 80, 0, 0, 0, 0, 80, 0, 0, 0, 0, 1] } });
            renderSlidesFromState();
            return state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id;
        }, fs.readFileSync(pdb, "utf8"));
        const frame = await (await page.locator(`.slides [id="${id}"] iframe`).elementHandle()).contentFrame();
        await frame.waitForFunction(() => window.sfMoleculeViewer?.component() && window.sfMoleculeViewer.initialOrientation(), null, { timeout: 20000 });
        await page.waitForTimeout(400);
        const translation = await frame.evaluate(() => sfMoleculeViewer.stage().viewerControls.getOrientation().elements.slice(12, 15));
        assert(Math.hypot(...translation) > 10, `the empty-stage view was applied: translation ${translation}`);
        await page.close();
    });

    await test("molecules draw sharp in a scaled slide and are fitted to their drawn atoms, not far waters", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-sharp-"));
        const { pdb } = writeTestProtein(dir);
        // Crystal waters far from the chains: they used to set the zoom, leaving the protein small in its box.
        const waters = [[60, 0, 0], [-60, 0, 0], [0, 60, 0], [0, -60, 0]].map(([x, y, z], i) =>
            `HETATM${String(900 + i).padStart(5)}  O   HOH W${String(i + 1).padStart(4)}    ${[x, y, z].map(v => v.toFixed(3).padStart(8)).join("")}  1.00 20.00           O`);
        const withWaters = path.join(dir, "with-waters.pdb");
        fs.writeFileSync(withWaters, fs.readFileSync(pdb, "utf8").replace("END\n", waters.join("\n") + "\nEND\n"));
        // How much of the picture the molecule covers: the bounding box of pixels unlike the corner (background).
        const cover = frame => frame.evaluate(async () => {
            await new Promise(resolve => setTimeout(resolve, 300));
            const canvas = document.querySelector("canvas");
            const copy = document.createElement("canvas");
            copy.width = canvas.width;
            copy.height = canvas.height;
            const g = copy.getContext("2d");
            g.drawImage(canvas, 0, 0);
            const { data } = g.getImageData(0, 0, copy.width, copy.height);
            const bg = [0, 1, 2, 3].map(k => data[k]);
            let minX = Infinity, maxX = -Infinity;
            for (let y = 0; y < copy.height; y += 2) for (let x = 0; x < copy.width; x += 2) {
                const i = (y * copy.width + x) * 4;
                if (bg.some((v, k) => Math.abs(data[i + k] - v) > 24)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
            }
            return { canvasWidth: canvas.width, cover: (maxX - minX) / copy.width };
        });
        const plain = await insertMoleculeFile(page, pdb);
        const plainCover = (await cover(await plain.viewer())).cover;
        const wet = await insertMoleculeFile(page, withWaters);
        const wetCover = (await cover(await wet.viewer())).cover;
        assert(Math.abs(wetCover - plainCover) < 0.03, `waters change the fit: ${wetCover.toFixed(2)} of the box with them, ${plainCover.toFixed(2)} without`);

        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(1500);
        const handle = await page.locator(`[id="${wet.id}"] iframe`).last().elementHandle();
        const box = await handle.boundingBox();
        const presented = await cover(await handle.contentFrame());
        await page.evaluate(() => { if (document.body.classList.contains("play-mode-active")) togglePlayMode(); });
        const screenPixels = box.width * (await page.evaluate(() => devicePixelRatio));
        // The frame's border and padding take a few pixels of the box.
        assert(presented.canvasWidth >= screenPixels * 0.92, `canvas ${presented.canvasWidth}px for ${Math.round(screenPixels)} screen pixels: stretched and blurred`);
        await page.close();
    });

    await test("secondary structure ribbons distinguish loops, helices and directional strands in the same viewer", async () => {
        const { page, errors } = await openFreshEditor(context);
        const { id, viewer } = await insertMoleculeFile(page, path.join(__dirname, "../../tools/showcase/1ubq.pdb"));
        const frame = await viewer();
        await page.evaluate(id => selectElement(id, "replace"), id);
        await showPanelTab(page, "Content");
        const preset = page.locator("#prop-molecule-secondary");
        await preset.click();
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList[0].repr.smoothSheet);
        const saved = await page.evaluate(id => getPersistableState().slides[currentSlideIndex].elements.find(e => e.id === id), id);
        assert(saved.moleculeDefaultStyle === "cartoon" && saved.moleculeDefaultColor === "secondary", "Preset lost on save");
        // Measure the actual mesh cross sections at known positions in ubiquitin.
        const mesh = await frame.evaluate(() => {
            const repr = sfMoleculeViewer.component().reprList[0].repr;
            const buffer = repr.dataList[0].bufferList[0];
            const { position, color } = buffer.geometry.attributes;
            const segments = buffer.parameters.radialSegments;
            function sample(resno) {
                const first = Math.round((resno - 1) * repr.subdiv) * segments;
                const diameter = k => Math.hypot(...[0,1,2].map(j =>
                    position.array[(first+k)*3+j] - position.array[(first+k+segments/2)*3+j]));
                return { width: diameter(0), depth: diameter(segments/4), rgb: [...color.array.slice(first*3,first*3+3)] };
            }
            return { loop: sample(9), helix: sample(26), strand: sample(3), shoulder: sample(6.33), tip: sample(7.42) };
        });
        const { loop, helix, strand, shoulder, tip } = mesh;
        assert(Math.abs(loop.width - loop.depth) < 0.02 && helix.width > 4 * loop.width, JSON.stringify(mesh));
        assert(shoulder.width > strand.width * 1.5 && tip.width < strand.width * 0.5, JSON.stringify(mesh));
        assert(loop.rgb[2] > loop.rgb[0] && helix.rgb[0] > 2 * helix.rgb[1] && strand.rgb[1] > strand.rgb[2], JSON.stringify(mesh));
        await frame.locator("#inspect-toggle").click();
        await frame.getByText("Browse residues", {exact:true}).click();
        const range = frame.locator("#mol-page-count");
        await range.filter({ hasText: "1–100 of 134" }).waitFor();
        await frame.locator("#mol-page-next").click();
        assert(await range.textContent() === "101–134 of 134", "The last page is missing");
        assert((await frame.locator("#mol-residues option").last().textContent()).includes("HOH134"), "Last water inaccessible");
        await frame.locator("#mol-page-prev").click();
        const val = frame.locator('#mol-sequence button[data-index="25"]');
        await val.hover();
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.selection.string.startsWith("@")));
        await val.click();
        await page.waitForFunction(id => getPersistableState().slides[currentSlideIndex].elements.find(e => e.id === id).moleculeNotes?.pins?.[0] === 25, id);
        assert(await val.getAttribute("aria-pressed") === "true", "Pinned residue was lost");
        await frame.locator("#mol-clear-pins").click();
        for (const [query, count] of [["helix",16], ["sheet",33], ["loop",27]]) {
            await frame.locator("#mol-search").fill(query);
            const matches = await frame.locator("#mol-residues option").count() - 1;
            assert(matches === count, query + " matches " + matches);
        }
        await frame.getByText("Browse residues", {exact:true}).click();
        await frame.locator("#inspect-mode").selectOption("distance");
        for (const remove of ["#inspect-undo", "[data-item=delete]"]) {
            await frame.evaluate(() => {
                for (const i of [1,10]) sfMoleculeViewer.stage().signals.clicked.dispatch({atom: sfMoleculeViewer.component().structure.getAtomProxy(i)});
            });
            const result = frame.locator("#inspect-result");
            assert((await result.textContent()).includes("Å"), "Distance missing");
            if (remove !== "#inspect-undo") {
                await frame.getByText("Manage marks and views", {exact:true}).click();
                await frame.locator("#mol-items").selectOption("marks-0");
            }
            await frame.locator(remove).click();
            assert(await result.textContent() === "Choose two atoms.", "Removed measurement remained in the inspector");
        }
        await frame.getByText("Contacts and coordinates", {exact:true}).click();
        await frame.locator("#mol-contacts").selectOption("hydrogen");
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.type === "contact" && r.repr.hydrogenBond));
        await frame.locator("#mol-contacts").selectOption("");
        await frame.locator("#inspect-toggle").click();
        await page.getByText("Ribbons and surface", {exact:true}).click();
        await page.locator("#prop-molecule-helixStyle").selectOption("cylinder");
        await page.locator("#prop-molecule-outline").check();
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.side === "back"));
        const radius = await frame.evaluate(() => {
            const r = sfMoleculeViewer.component().reprList[0].repr;
            const axes = r.getSpline(r.dataList[0].polymerList[0]).getSubdividedOrientation();
            const i = 25 * r.subdiv * 3;
            return Math.hypot(...axes.binormal.slice(i, i+3));
        });
        assert(Math.abs(radius - 1.65) < 0.01, "Unexpected helix cylinder radius " + radius);
        await page.locator("#prop-molecule-orient").click();
        await page.locator("#prop-molecule-publication").click();
        await frame.waitForFunction(() => sfMoleculeViewer.stage().parameters.cameraType === "orthographic" && document.body.style.backgroundColor === "rgb(255, 255, 255)");
        await page.locator("#prop-molecule-color").selectOption("ssJmol");
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList[0].repr.colorScheme === "sstruc");
        assert(await preset.getAttribute("aria-pressed") === "false", "Preset stayed selected");
        await page.locator("#prop-molecule-layer-selection").fill("residue 1-5");
        await page.locator("#prop-molecule-layer-color").selectOption("secondary");
        await page.locator("#prop-molecule-add-layer").click();
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.smoothSheet));
        const endWidth = await frame.evaluate(() => {
            const repr = sfMoleculeViewer.component().reprList.find(r => r.repr.smoothSheet).repr;
            const part = repr.dataList[0].polymerList[0];
            const { normal } = repr.getSpline(part).getSubdividedOrientation();
            return Math.hypot(...normal.slice(-3));
        });
        assert(endWidth > 1, "Cropping the first strand created a false arrowhead");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("a structure without HELIX and SHEET records gets its helices and strands from DSSP, also split across the box and in the exported viewer", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-dssp-"));
        const atoms = fs.readFileSync(path.join(__dirname, "../../tools/showcase/1ubq.pdb"), "utf8").split("\n").filter(l => l.startsWith("ATOM"));
        const save = (name, lines) => {
            fs.writeFileSync(path.join(dir, name), lines.join("\n") + "\n");
            return path.join(dir, name);
        };
        // MDTraj 1.11.2 on the same atoms: -EEEEEETTS-EEEEE--TTSBHHHHHHHHHHHH---GGGEEEEETTEE--TTSBTGGGT--TT-EEEEEE--S--
        // MDAnalysis 2.11.0 has the same helices and strands. Turns, bends and one-pair bridges (B) are loops here.
        const dssp = "-EEEEEE----EEEEE------HHHHHHHHHHHH---HHHEEEEE--EE-------HHH------EEEEEE-----";
        // The same protein as a GRO file, half of it on the other side of the periodic box.
        const box = 60, wrap = v => ((v % box) + box) % box / 10;
        const split = atoms.map((l, i) => l.slice(22, 26).trim().padStart(5) + l.slice(17, 20).padEnd(5) + l.slice(12, 16).trim().padStart(5)
            + String(i + 1).padStart(5) + [[30, 30], [38, 29], [46, 14]].map(([at, by]) => wrap(+l.slice(at, at + 8) - by).toFixed(3).padStart(8)).join(""));
        const read = frame => frame.evaluate(() => {
            const structure = sfMoleculeViewer.component().structure, residue = structure.getResidueProxy();
            let types = "";
            for (let r = 0; r < structure.residueStore.count; r++) {
                residue.index = r;
                if (residue.isProtein()) types += residue.isHelix() ? "H" : residue.isSheet() ? "E" : "-";
            }
            return types;
        });
        const plain = await insertMoleculeFile(page, save("plain.pdb", [...atoms, "END"]));
        const seen = await read(await plain.viewer());
        assert(seen === dssp, "PDB: " + seen);
        // Split the helix between residues 28 and 29 without moving an atom.
        // A short C–N distance cannot override a chain change or a TER record,
        // even if the parser assigns the same chain name to both halves.
        const fragment = atoms.filter(l => +l.slice(22, 26) >= 21 && +l.slice(22, 26) <= 36);
        for (const [name, left, right, ter] of [
            ["renamed", "A", "B", false], ["reused", "A", "A", true], ["blank", " ", " ", true],
        ]) {
            const parts = fragment.map(l => l.slice(0, 21) + (+l.slice(22, 26) <= 28 ? left : right) + l.slice(22));
            if (ter) parts.splice(parts.findIndex(l => +l.slice(22, 26) === 29), 0, "TER");
            const splitHelix = await insertMoleculeFile(page, save(name + ".pdb", [...parts, "END"]));
            const types = await read(await splitHelix.viewer());
            assert(types === "--HHHHH--HHHHH--", name + " chain boundary: " + types);
        }
        // A break in the connecting loop still allows the strands on its
        // two sides to form a sheet through inter-chain hydrogen bonds.
        const strands = atoms.filter(l => +l.slice(22, 26) <= 18)
            .map(l => +l.slice(22, 26) <= 9 ? l : l.slice(0, 21) + "B" + l.slice(22));
        const sheet = await insertMoleculeFile(page, save("two-chains.pdb", [...strands, "END"]));
        assert(await read(await sheet.viewer()) === "-EEEEE-----EEEEE--", "Lost inter-chain sheet");
        // Two fragments with a π-helix, β-bulges, prolines and strands both ways, again as MDTraj has them.
        const cases = path.join(__dirname, "dssp-cases.pdb");
        const mixed = await read(await (await insertMoleculeFile(page, cases)).viewer());
        assert(mixed === "-----EEEHHHHH-----------EEEEEEE--EEEEEEE----------HHH-----------HHH----EEE--EEE-"
            + "-EEEE---HHHHHHHHHHHHHHHHH--------EEEE----HHHHHHHH-----------EEEEEE--EEEEEE-HHH--", "fragments: " + mixed);
        const still = ["ubiquitin", atoms.length, ...split, "   6.00000   6.00000   6.00000"];
        const gro = await insertMoleculeFile(page, save("split.gro", still));
        const across = await read(await gro.viewer());
        assert(across === dssp, "split GRO: " + across);
        const moving = await (await insertMoleculeFile(page, save("split-frames.gro", [...still, ...still]))).viewer();
        await moving.locator("#traj-last").click();
        await moving.waitForFunction(() => sfMoleculeViewer.trajectory()?.currentFrame === 1);
        const later = await read(moving);
        assert(later === dssp, "a frame of a split GRO trajectory: " + later);
        // Without a backbone there are no hydrogen bonds. NGL's estimate stays, but no helix of one or two residues.
        const trace = await insertMoleculeFile(page, save("trace.pdb",
            fs.readFileSync(cases, "utf8").split("\n").filter(l => !l.startsWith("ATOM") || l.slice(12, 16).trim() === "CA")));
        const estimate = await read(await trace.viewer());
        assert(/H{4}/.test(estimate) && !/(^|[^H])H{1,2}([^H]|$)/.test(estimate), "C-alpha only: " + estimate);

        await page.evaluate(id => {
            state.slides = state.slides.filter(s => s.elements.some(e => e.id === id));
            currentSlideIndex = 0;
            Object.assign(state.slides[0].elements.find(e => e.id === id), { moleculeDefaultStyle: "cartoon", moleculeDefaultColor: "secondary" });
            renderSlidesFromState();
        }, plain.id);
        const zip = await page.evaluate(async () => (await JSZip.loadAsync(await buildViewerBundle({ includeVendor: true }))).generateAsync({ type: "base64" }));
        const bundle = await require("jszip").loadAsync(Buffer.from(zip, "base64"));
        for (const file of Object.values(bundle.files)) {
            if (file.dir) continue;
            const target = path.join(dir, "web", file.name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, await file.async("nodebuffer"));
        }
        const web = await context.newPage();
        await web.goto("file://" + path.join(dir, "web", "index.html"));
        const exported = await (await web.waitForSelector("iframe[data-molecule]", { state: "attached" })).contentFrame();
        await exported.waitForFunction(() => window.sfMoleculeViewer?.component()?.reprList[0]?.repr.smoothSheet, null, { timeout: 20000 });
        const shown = await read(exported);
        assert(shown === dssp, "exported viewer: " + shown);
        assert(!errors.length, errors.join("; "));
        await web.close();
        await page.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test("secondary structure follows the frames of a trajectory: ribbon width, colours and the inspected atom", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-dssp-frames-"));
        const source = fs.readFileSync(path.join(__dirname, "../../tools/showcase/1ubq.pdb"), "utf8").split("\n");
        const atoms = source.filter(l => l.startsWith("ATOM"));
        // Pulled out along x until no hydrogen bond is left, then folded again.
        const pulled = atoms.map(l => l.slice(0, 30) + (+l.slice(30, 38) * 3).toFixed(3).padStart(8) + l.slice(38));
        const file = path.join(dir, "unfold.pdb");
        fs.writeFileSync(file, [atoms, pulled, atoms].flatMap((frame, i) => ["MODEL     " + String(i + 1).padStart(4), ...frame, "ENDMDL"]).join("\n") + "\nEND\n");
        const { id, viewer } = await insertMoleculeFile(page, file);
        let frame = await viewer();
        await page.evaluate(id => selectElement(id, "replace"), id);
        await showPanelTab(page, "Content");
        await page.locator("#prop-molecule-secondary").click();
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.smoothSheet));
        await frame.locator("#inspect-toggle").click();
        const show = async index => {
            await frame.evaluate(i => {
                const slider = document.querySelector("#traj-frame");
                slider.value = String(i);
                slider.dispatchEvent(new Event("input", { bubbles: true }));
            }, index);
            await frame.waitForFunction(i => sfMoleculeViewer.trajectory().currentFrame === i, index);
            return frame.evaluate(() => {
                const component = sfMoleculeViewer.component(), residue = component.structure.getResidueProxy();
                const repr = component.reprList.find(r => r.repr.smoothSheet).repr;
                const { bufferList } = repr.dataList[0];
                // Half the width of the drawn mesh at residue 26, in the helix.
                const { position, color } = bufferList[0].geometry.attributes, n = bufferList[0].parameters.radialSegments;
                const at = 25 * repr.subdiv * n * 3, across = at + n / 2 * 3;
                const drawn = Math.hypot(...[0, 1, 2].map(k => position.array[at + k] - position.array[across + k])) / 2;
                let types = "";
                for (let r = 0; r < 76; r++) {
                    residue.index = r;
                    types += residue.isHelix() ? "H" : residue.isSheet() ? "E" : "-";
                }
                return { types, drawn, red: color.array[at] > 2 * color.array[at + 1], text: document.querySelector("#inspect-result").textContent };
            });
        };
        await frame.locator("#traj-metric").selectOption("structure");
        const composition = frame.locator("#traj-stat");
        await composition.filter({hasText: "Helix 18"}).waitFor();
        const folded = await show(0);
        assert(folded.types === "-EEEEEE----EEEEE------HHHHHHHHHHHH---HHHEEEEE--EE-------HHH------EEEEEE-----", folded.types);
        assert(folded.drawn > 1.1 && folded.red, JSON.stringify(folded));
        const browse = frame.getByText("Browse residues", { exact: true });
        const query = frame.locator("#mol-search"), results = frame.locator("#mol-residues");
        await browse.click();
        await query.fill("helix");
        assert(await results.locator("option").count() === 19, "Missing folded helix matches");
        await results.focus();
        await frame.evaluate(() => {
            const component = sfMoleculeViewer.component();
            const atom = component.structure.getAtomProxy([...component.structure.getAtomIndices(new NGL.Selection("26.CA"))][0]);
            sfMoleculeViewer.stage().signals.clicked.dispatch({ atom });
        });
        assert(/Helix/.test(await frame.locator("#inspect-result").textContent()), "the atom clicked is not in a helix");
        const open = await show(1);
        assert((await composition.textContent()).includes("Loop 76"), "Composition plot missed the unfolded frame");
        await frame.locator("#traj-metric").selectOption("");
        assert(/^-+$/.test(open.types) && open.drawn < 0.3 && !open.red && /Loop/.test(open.text), JSON.stringify(open));
        assert(await results.textContent() === "No matches", "Search still lists helices in the unfolded frame");
        const again = await show(2);
        assert(again.types === folded.types && again.drawn > 1.1 && again.red && /Helix/.test(again.text), JSON.stringify(again));
        assert(await results.locator("option").count() === 19, "Search missed the refolded helix");
        await query.fill("VAL26");
        await results.selectOption("25");
        await browse.click();
        assert(/^-+$/.test((await show(1)).types), "a frame seen before lost its structure");
        await browse.click();
        await results.locator("option").filter({ hasText: "VAL26 · Loop" }).waitFor({ state: "attached" });
        assert(await results.inputValue() === "25", "A still-matching residue lost its selection");
        // Interpolation changes only the picture. Check the mesh during
        // playback and immediately after pausing between two recorded frames.
        await page.locator("#prop-molecule-smooth").check();
        await page.locator("#prop-molecule-fps").fill("1");
        await page.locator("#prop-molecule-fps").blur();
        await frame.waitForFunction(() => document.querySelector("#traj-speed").value === "1");
        await show(0);
        await frame.locator("#inspect-toggle").click();
        await frame.locator("#traj-play").click();
        const sample = await frame.waitForFunction(() => {
            const c = sfMoleculeViewer.component();
            const repr = c.reprList.find(r => r.repr.smoothSheet).repr;
            const mesh = repr.dataList[0].bufferList[0], n = mesh.parameters.radialSegments;
            const { position, color } = mesh.geometry.attributes;
            const at = 25 * repr.subdiv * n * 3;
            const width = () => Math.hypot(...[0,1,2].map(k =>
                position.array[at+k] - position.array[at+k+n*1.5])) / 2;
            const red = color.array[at];
            if (sfMoleculeViewer.trajectory().currentFrame !== 0 || width() < 0.4 || width() > 1.05) return false;
            const helix = c.structure.getResidueProxy(25).isHelix();
            document.querySelector("#traj-play").click();
            return { red, helix, pausedWidth: width(), pausedRed: color.array[at] };
        }, null, { timeout: 10000 });
        const mid = await sample.jsonValue();
        assert(mid.helix && mid.red < mid.pausedRed && mid.red > 0.46 && mid.pausedRed > 0.89 &&
            Math.abs(mid.pausedWidth - folded.drawn) < 0.001, JSON.stringify(mid));
        await page.locator("#prop-molecule-layer-selection").fill("helix");
        await page.locator("#prop-molecule-layer-style").selectOption("stick");
        await page.locator("#prop-molecule-add-layer").click();
        const helixAtoms = () => frame.evaluate(() =>
            sfMoleculeViewer.component().reprList.find(r => r.repr.type === "licorice")?.repr.structureView.atomCount);
        await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.type === "licorice"));
        const before = await helixAtoms();
        assert(before > 0, "No helix atoms in the folded frame");
        await show(1);
        const waitForCount = count => frame.waitForFunction(expected =>
            sfMoleculeViewer.component().reprList.find(r => r.repr.type === "licorice")?.repr.structureView.atomCount === expected, count, {timeout: 3000});
        await waitForCount(0);
        await show(2);
        await waitForCount(before);
        assert(!errors.length, errors.join("; "));
        await page.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test("molecule settings: transparent means no box at all, a layer restyles its atoms (no thick tube), depth cue and reset view work, nothing reloads", async () => {
        const { page, errors } = await openEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-settings-"));
        const files = writeTestProtein(dir);
        await page.evaluate(() => setAppTheme("dark")); // a frame in a dark page used to get an opaque backdrop
        const { id, viewer } = await insertMoleculeFile(page, files.pdb);
        let frame = await viewer();
        await page.evaluate(id => { document.querySelector(`.slides [id="${id}"] iframe`).__kept = true; selectElement(id, "replace"); }, id);
        await showPanelTab(page, "Content");
        await page.locator("#prop-molecule-bg-mode").selectOption("transparent");
        await page.waitForTimeout(400);
        const box = await page.evaluate(id => {
            const node = document.querySelector(`.slides [id="${id}"]`);
            const iframe = node.querySelector("iframe");
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return { fills: iframe.offsetWidth === node.querySelector(".molecule-embed-wrapper").offsetWidth, frameBg: getComputedStyle(iframe).backgroundColor, shield: getComputedStyle(node.querySelector(".molecule-editor-shield")).backgroundColor, scheme: iframe.style.colorScheme, styles: el.styles };
        }, id);
        const inside = await frame.evaluate(() => getComputedStyle(document.querySelector("#viewer canvas")).backgroundColor);
        assert(box.fills, "the viewer does not cover its whole box");
        assert([box.frameBg, box.shield, inside].every(c => c === "rgba(0, 0, 0, 0)") && box.scheme === "normal", `something behind a transparent molecule is filled: ${JSON.stringify({ ...box, inside })}`);
        assert(box.styles.border && box.styles.zIndex && box.styles.backgroundColor === "transparent", `changing the background lost other styles: ${JSON.stringify(box.styles)}`);

        const selection = page.locator("#prop-molecule-layer-selection");
        const count = page.locator("#prop-molecule-selection-count");
        await selection.fill("chain A and residue 1-3 and element C");
        await count.filter({ hasText: "6 atoms selected" }).waitFor();
        await selection.fill("residue name GLY");
        await count.filter({ hasText: "No atoms match" }).waitFor();
        await selection.fill("chain A");
        await count.filter({ hasText: "48 atoms selected" }).waitFor();
        await page.locator("#prop-molecule-layer-color").selectOption("chain");
        await page.locator("#prop-molecule-add-layer").click();
        await page.waitForTimeout(600);
        const reps = await frame.evaluate(() => sfMoleculeViewer.component().reprList.map(r => ({ type: r.repr.type, sele: r.repr.selection.string, radiusScale: r.repr.radiusScale, radiusType: r.repr.radiusType })));
        const cartoons = reps.filter(r => r.type === "cartoon");
        assert(cartoons.length === 2 && cartoons.every(r => r.radiusScale === 0.7 && r.radiusType === "sstruc"), `cartoon layer is not a normal cartoon: ${JSON.stringify(reps)}`);
        assert(/^not \(+:A\)+$/.test(cartoons[0].sele) && cartoons[1].sele === ":A", `the base cartoon still draws chain A under the layer: ${JSON.stringify(cartoons)}`);

        await page.locator("#prop-molecule-depth-cue").uncheck();
        await page.waitForTimeout(300);
        const fog = await frame.evaluate(() => sfMoleculeViewer.stage().parameters.fogNear);
        assert(fog === 100, `depth cue still on (fogNear ${fog})`);

        const area = await page.locator(`.slides [id="${id}"]`).boundingBox();
        await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
        await page.mouse.down();
        await page.mouse.move(area.x + area.width / 2 + 140, area.y + area.height / 2 + 50, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(300);
        const turned = await frame.evaluate(() => sfMoleculeViewer.stage().viewerControls.getOrientation().toArray());
        await page.locator("#prop-molecule-reset-view").click();
        await page.waitForTimeout(700);
        const reset = await frame.evaluate(() => ({ now: sfMoleculeViewer.stage().viewerControls.getOrientation().toArray(), initial: sfMoleculeViewer.initialOrientation().toArray() }));
        const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
        assert(!near(turned, reset.initial) && near(reset.now, reset.initial), `Reset view did not bring the molecule back to how it was loaded: ${JSON.stringify({ turned, ...reset })}`);

        const kept = await page.evaluate(id => document.querySelector(`.slides [id="${id}"] iframe`).__kept === true, id);
        assert(kept, "changing settings reloaded the viewer");
        const thumbnail = await page.waitForFunction(id => {
            const picture = [...document.querySelectorAll(`#slide-previews [id="${id}"] img, #slide-previews .canvas-element[data-type="molecule"] img`)][0];
            return picture?.src?.startsWith("data:image/png");
        }, id, { timeout: 5000 }).then(() => true, () => false);
        assert(thumbnail, "the slide thumbnail does not show the molecule");
        await page.evaluate(() => setAppTheme("light"));
        assert(!errors.length, errors.join("; "));
        fs.rmSync(dir, { recursive: true, force: true });
        await page.close();
    });

    await test("molecules: a binary DCD trajectory plays over its structure; one for other atoms says so", async () => {
        const { page, errors } = await openEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-traj-"));
        const files = writeTestProtein(dir);
        const { id, viewer } = await insertMoleculeFile(page, files.pdb);
        await viewer();
        await page.evaluate(id => selectElement(id, "replace"), id);
        await showPanelTab(page, "Content");
        const attach = async file => {
            const chooser = page.waitForEvent("filechooser");
            await page.locator("#prop-molecule-add-trajectory").click();
            await (await chooser).setFiles(file);
            await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).moleculeTrajectory, id);
        };
        await attach(files.dcd);
        const frame = await viewer();
        const loaded = await frame.evaluate(() => ({ label: document.getElementById("traj-number").value + " " + document.getElementById("traj-label").textContent, bar: !document.getElementById("trajectory-panel").hidden }));
        assert(loaded.bar && loaded.label === "1 / 20", `trajectory not loaded: ${JSON.stringify(loaded)}`);
        const moved = await frame.evaluate(async () => {
            const y = () => sfMoleculeViewer.component().structure.atomStore.y[0];
            const before = y();
            const input = document.getElementById("traj-frame");
            input.value = "10";
            input.dispatchEvent(new Event("input"));
            await new Promise(resolve => setTimeout(resolve, 400));
            return { delta: y() - before, label: document.getElementById("traj-number").value + " " + document.getElementById("traj-label").textContent };
        });
        assert(Math.abs(moved.delta - 3) < 0.05 && moved.label === "11 / 20", `frame 11 does not show the trajectory's coordinates: ${JSON.stringify(moved)}`);

        await page.locator("#prop-molecule-remove-trajectory").click();
        await page.waitForFunction(id => !state.slides[currentSlideIndex].elements.find(e => e.id === id).moleculeTrajectory, id);
        await attach(files.wrong);
        // Review fix: the mismatched file is detached (the structure stays on the slide) and the reason is shown.
        await page.waitForFunction(id => !state.slides[currentSlideIndex].elements.find(e => e.id === id).moleculeTrajectory, id, { timeout: 15000 });
        const message = await page.evaluate(() => [...document.querySelectorAll(".notification")].map(n => n.textContent).join(" | "));
        assert(/101 atoms per frame but the structure has 96/.test(message), `unclear message for a mismatched trajectory: ${message}`);
        const drawn = await (await viewer()).evaluate(() => ({ atoms: sfMoleculeViewer.component()?.structure?.atomCount, error: !!document.querySelector(".top.is-error") }));
        assert(drawn.atoms === 96 && !drawn.error, `after rejecting the trajectory the structure is not shown: ${JSON.stringify(drawn)}`);
        assert(await page.locator("#prop-molecule-add-trajectory").isVisible(), "the panel does not offer Add trajectory again");
        assert(!errors.length, errors.join("; "));
        fs.rmSync(dir, { recursive: true, force: true });
        await page.close();
    });

    await test("molecules: Controls in talks hides the buttons for the whole show, keeps the playback keys, and leaves the editor alone", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-controls-"));
        const files = writeTestProtein(dir);
        const { id, viewer } = await insertMoleculeFile(page, [files.pdb, files.dcd]);
        let frame = await viewer();
        await frame.waitForFunction(() => sfMoleculeViewer.trajectory()?.frameCount === 20);
        await page.evaluate(id => selectElement(id, "replace"), id);
        await showPanelTab(page, "Content");
        const choice = page.locator("#prop-molecule-controls");
        const saved = () => page.evaluate(id => {
            const { autoHide, hideControls } = getPersistableState().slides[currentSlideIndex].elements.find(e => e.id === id).moleculePlayback;
            return `${autoHide} ${hideControls}`;
        }, id);
        assert(await choice.inputValue() === "idle", "controls no longer fade by default");
        await choice.selectOption("always");
        assert(await saved() === "false false", "Always show: " + await saved());
        await choice.selectOption("never");
        assert(await saved() === "true true", "Never show: " + await saved());
        const visible = selector => frame.locator(selector).isVisible();
        assert(await visible("#traj-play"), "the editor lost its controls");
        // Starting or ending a show can rebuild the viewer.
        const settled = async presenting => {
            await page.waitForTimeout(1200);
            frame = await viewer();
            await frame.waitForFunction(on => document.body.classList.contains("presentation-mode") === on
                && sfMoleculeViewer.trajectory()?.frameCount === 20, presenting);
        };

        await page.locator("#btn-present").click();
        await settled(true);
        const box = await page.locator(`.slides [id="${id}"] iframe`).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2);
        assert(!await visible("#traj-play") && !await visible("#present-rotate") && !await visible("#inspect-toggle"), "controls show in the talk");
        const tip = await frame.evaluate(() => {
            const label = sfMoleculeViewer.stage().tooltip;
            label.style.display = "block"; // as NGL shows it over an atom
            return getComputedStyle(label).visibility;
        });
        assert(tip === "hidden", "the atom label still shows");
        // Where the playback bar is, the pointer reaches the molecule.
        const under = await frame.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight - 40).tagName);
        assert(under === "CANVAS", "a hidden control takes clicks: " + under);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        const before = await frame.evaluate(() => sfMoleculeViewer.trajectory().currentFrame);
        await page.keyboard.press(".");
        await frame.waitForFunction(i => sfMoleculeViewer.trajectory().currentFrame === i + 1, before);

        await page.keyboard.press("Escape");
        await settled(false);
        assert(await visible("#traj-play"), "the controls did not return after the talk");
        assert(!errors.length, errors.join("; "));
        await page.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test("molecules: side by side links both live viewers and exports the displayed frame", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "sf-mol-compare-"));
        try {
            const files = writeTestProtein(dir);
            const { id, viewer } = await insertMoleculeFile(page, [files.pdb, files.dcd]);
            await viewer();
            await page.evaluate(() => { state.selectedIds = []; });
            await page.locator("#molecule-file-upload").setInputFiles([files.pdb, files.dcd]);
            const viewers = page.locator(".slides section.present .molecule-embed-frame");
            await viewers.nth(1).waitFor();
            const other = await (await viewers.nth(1).elementHandle()).contentFrame();
            await other.waitForFunction(() => window.sfMoleculeViewer?.trajectory()?.frameCount === 20);
            await page.evaluate(id => selectElement(id, "replace"), id);
            await showPanelTab(page, "Content");
            await page.locator("#prop-molecule-compare").click();
            const frame = await viewer();
            const [left, right] = await Promise.all([viewers.first().boundingBox(), viewers.nth(1).boundingBox()]);
            assert(left.x + left.width <= right.x, "Comparison viewers overlap");
            await frame.locator("#traj-last").click();
            await other.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 19);
            await frame.locator("#inspect-toggle").click();
            await frame.getByText("Contacts and coordinates", {exact:true}).click();
            const download = page.waitForEvent("download");
            await frame.locator("#mol-pdb").click();
            const pdb = fs.readFileSync(await (await download).path(), "utf8");
            const lines = pdb.split("\n").filter(line => line.startsWith("ATOM"));
            const y = await frame.evaluate(() => sfMoleculeViewer.component().structure.atomStore.y[0]);
            assert(lines.length === 96 && pdb.includes("source frame 20") && Math.abs(Number(lines[0].slice(38,46)) - y) < 0.001, "PDB differs from the displayed frame");
            assert(!errors.length, errors.join("; "));
        } finally {
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("molecules: helix cylinders follow a curved axis and blend between frames", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "sf-mol-axis-"));
        try {
            // A 60-residue helix bent through 130 degrees. In the second frame the last carbonyls
            // turn away, which ends the helix early while every C-alpha stays in place.
            const arc = 40, atoms = [], frames = [[], []];
            for (let i = 0; i < 60; i++) {
                for (const [name, r, dphi, dz, el] of [["N", 1.55, -27.5, -0.87, "N"], ["CA", 2.28, 0, 0, "C"], ["C", 1.66, 26, 1.1, "C"], ["O", 2, 24, 2.3, "O"]]) {
                    const phi = (100 * i + dphi) * Math.PI / 180;
                    const point = height => {
                        const angle = (1.5 * i + height) / arc, radius = arc + r * Math.cos(phi);
                        return [radius * Math.cos(angle) - arc, r * Math.sin(phi), radius * Math.sin(angle)];
                    };
                    frames[0].push(point(dz));
                    frames[1].push(point(name === "O" && i > 40 ? -0.1 : dz));
                    atoms.push(`ATOM  ${String(atoms.length + 1).padStart(5)}  ${name.padEnd(3)} ALA A${String(i + 1).padStart(4)}    ${point(dz).map(v => v.toFixed(3).padStart(8)).join("")}  1.00 20.00           ${el}`);
                }
            }
            const pdb = path.join(dir, "bent.pdb"), dcd = path.join(dir, "bent.dcd");
            fs.writeFileSync(pdb, atoms.join("\n") + "\nEND\n");
            const int = (...values) => Buffer.from(new Int32Array(values).buffer);
            const record = body => Buffer.concat([int(body.length), body, int(body.length)]);
            const header = Buffer.alloc(84);
            header.write("CORD", 0);
            header.writeInt32LE(2, 4);
            header.writeInt32LE(24, 80);
            fs.writeFileSync(dcd, Buffer.concat([record(header), record(Buffer.concat([int(1), Buffer.alloc(80)])), record(int(atoms.length)),
                ...frames.flatMap(frame => [0, 1, 2].map(axis => record(Buffer.from(Float32Array.from(frame, xyz => xyz[axis]).buffer))))]));
            const { id, viewer } = await insertMoleculeFile(page, [pdb, dcd]);
            const frame = await viewer();
            await page.evaluate(id => {
                const slide = state.slides[currentSlideIndex], el = slide.elements.find(e => e.id === id);
                updateElementState(id, { moleculeDefaultStyle: "cartoon", moleculeDefaultColor: "secondary",
                    moleculePlayback: normalizeMoleculePlayback({ ...el.moleculePlayback, helixStyle: "cylinder", smooth: true, fps: 1 }) });
                syncMoleculeElementNode(document.getElementById(id), el, slide);
            }, id);
            await frame.waitForFunction(() => sfMoleculeViewer.component().reprList.some(r => r.repr.smoothSheet));
            await frame.evaluate(() => {
                // How far the drawn tube runs from each C-alpha
                window.axisOffsets = () => {
                    const repr = sfMoleculeViewer.component().reprList.find(r => r.repr.smoothSheet).repr;
                    const polymer = repr.dataList[0].polymerList[0], xyz = repr.getSpline(polymer).getSubdividedPosition().position;
                    return Array.from({ length: polymer.residueCount }, (_, i) => {
                        const atom = repr.structure.getAtomProxy(repr.structure.getResidueProxy(polymer.residueIndexStart + i).traceAtomIndex);
                        const k = 3 * i * repr.subdiv;
                        return Math.hypot(atom.x - xyz[k], atom.y - xyz[k + 1], atom.z - xyz[k + 2]);
                    });
                };
            });
            const offsets = await frame.evaluate(() => axisOffsets());
            const helix = offsets.slice(2, 57);
            assert(Math.min(...helix) > 1.7 && Math.max(...helix) < 3, "The cylinder left the helix axis: " + offsets.map(v => v.toFixed(1)));
            // Without blending, a residue leaving the helix is either on the axis or on the backbone.
            const seen = await frame.evaluate(async () => {
                const seen = [];
                document.querySelector("#traj-play").click();
                for (const end = performance.now() + 2200; performance.now() < end;) {
                    seen.push(axisOffsets()[52]);
                    await new Promise(requestAnimationFrame);
                }
                document.querySelector("#traj-play").click();
                return seen;
            });
            assert(Math.min(...seen) < 0.2 && Math.max(...seen) > 1.7, "The helix end did not unwind: " + Math.min(...seen) + " to " + Math.max(...seen));
            assert(seen.some(v => v > 0.6 && v < 1.5), "The cylinder jumped between recorded frames");
            assert(!errors.length, errors.join("; "));
        } finally {
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("molecules: loop works inside a longer selection", async () => {
        const { page, errors } = await openFreshEditor(context);
        const { id, viewer } = await insertMoleculeFile(page, path.join(__dirname, "../../tools/showcase/1ubq.pdb"));
        await viewer();
        await page.evaluate(id => selectElement(id, "replace"), id);
        await showPanelTab(page, "Content");
        // 132 helix, 274 sheet and 196 loop atoms, and 58 of water
        const input = page.locator("#prop-molecule-layer-selection");
        for (const [query, count] of [["loop", 196], ["helix or loop", 328], ["not loop", 464], ["chain A and (sheet or loop)", 470], ["(loop)", 196]]) {
            await input.fill(query);
            await page.locator("#prop-molecule-selection-count").filter({ hasText: count + " atoms" }).waitFor({ timeout: 5000 })
                .catch(async () => { throw new Error(query + ": " + await page.locator("#prop-molecule-selection-count").textContent()); });
        }
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("molecules: a saved PDB keeps its columns with long residue numbers and names", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "sf-mol-columns-"));
        try {
            const gro = path.join(dir, "box.gro"), cif = path.join(dir, "chains.cif");
            const atoms = [[9998, "SOL", "OW"], [9999, "SOL", "OW"], [10000, "SOL", "OW"], [12345, "SOL", "OW"], [12346, "POPC", "C1"], [12346, "POPC", "HN1A"]];
            fs.writeFileSync(gro, ["box", " " + atoms.length, ...atoms.map(([number, residue, name], i) => String(number).padStart(5) + residue.padEnd(5) + name.padStart(5) +
                String(i + 1).padStart(5) + [i * 0.4, -1.234, 12.3 + i].map(v => v.toFixed(3).padStart(8)).join("")), "  50.0 50.0 50.0", ""].join("\n"));
            const fields = ["group_PDB", "id", "type_symbol", "label_atom_id", "label_alt_id", "label_comp_id", "label_asym_id", "label_entity_id", "label_seq_id",
                "pdbx_PDB_ins_code", "Cartn_x", "Cartn_y", "Cartn_z", "occupancy", "B_iso_or_equiv", "auth_seq_id", "auth_comp_id", "auth_asym_id", "auth_atom_id", "pdbx_PDB_model_num"];
            fs.writeFileSync(cif, ["data_x", "_chem_comp.id GLY", "_chem_comp.type 'PEPTIDE LINKING'", "loop_", ...fields.map(f => "_atom_site." + f), ...["A", "AA", "AB"].map((chain, i) =>
                `ATOM ${i + 1} C CA . GLY ${chain} 1 1 ${i ? "?" : "C"} ${i * 5}.5 2.25 -3.125 1.00 20.00 7 GLY ${chain} CA 1`), "#", ""].join("\n"));
            for (const [file, chains, notes] of [[gro, null, ["residue numbers restart after 9999"]], [cif, "ABC", ["chain AA is now B", "chain AB is now C"]]]) {
                const { viewer } = await insertMoleculeFile(page, file);
                const frame = await viewer();
                await frame.locator("#inspect-toggle").click();
                await frame.getByText("Contacts and coordinates", { exact: true }).click();
                const download = page.waitForEvent("download");
                await frame.locator("#mol-pdb").click();
                const text = fs.readFileSync(await (await download).path(), "utf8");
                const lines = text.split("\n").filter(line => /^(ATOM|HETATM)/.test(line));
                const xyz = await frame.evaluate(() => { const { x, y, z } = sfMoleculeViewer.component().structure.atomStore; return Array.from(x, (v, i) => [v, y[i], z[i]]); });
                lines.forEach((line, i) => [30, 38, 46].forEach((column, d) =>
                    assert(Math.abs(Number(line.slice(column, column + 8)) - xyz[i][d]) < 0.002, "Coordinates left their columns: " + line)));
                const said = await frame.locator("#inspect-result").textContent();
                for (const note of notes) assert(said.includes(note) && text.includes(note), "Not reported: " + note + " in " + said);
                if (chains) {
                    assert(lines.map(line => line[21]).join("") === chains && lines[0][26] === "C", lines.join("\n"));
                } else {
                    assert(lines.map(line => line.slice(17, 26).trim().replace(/\s+/g, " ")).join("|").includes("POPC"), lines.join("\n"));
                    assert(lines.map(line => Number(line.slice(22, 26))).join() === "9998,9999,0,2345,2346,2346" && lines[4].slice(12, 21) === " C1  POPC" && lines[5].slice(12, 16) === "HN1A", lines.join("\n"));
                }
            }
            assert(!errors.length, errors.join("; "));
        } finally {
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("molecules: replacing files keeps the good frames of an unfinished XTC", async () => {
        const { page, errors } = await openFreshEditor(context);
        const fs = require("fs");
        const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "sf-mol-unfinished-"));
        try {
            const pdb = path.join(dir, "lig.pdb"), good = path.join(dir, "good.xtc"), running = path.join(dir, "running.xtc");
            fs.writeFileSync(pdb, [1, 2, 3].map(i => `HETATM    ${i}  C${i}  LIG A   1    ${[i * 1.5, 0, 0].map(v => v.toFixed(3).padStart(8)).join("")}  1.00  0.00           C`).join("\n") + "\nEND\n");
            const frames = Array.from({ length: 8 }, (_, f) => {
                const b = Buffer.alloc(92); // up to nine atoms are stored uncompressed
                for (const [value, at] of [[1995, 0], [3, 4], [f, 8], [3, 52]]) b.writeInt32BE(value, at);
                b.writeFloatBE(f, 12);
                for (const at of [16, 32, 48]) b.writeFloatBE(5, at);
                for (let i = 0; i < 9; i++) b.writeFloatBE(0.1 * i + 0.01 * f, 56 + 4 * i);
                return b;
            });
            fs.writeFileSync(good, Buffer.concat(frames));
            fs.writeFileSync(running, Buffer.concat(frames).subarray(0, 8 * 92 - 20));
            const { id, viewer } = await insertMoleculeFile(page, [pdb, good]);
            const frameCount = async count => (await viewer()).waitForFunction(n => sfMoleculeViewer.trajectory()?.frameCount === n, count, { timeout: 10000 });
            await frameCount(8);
            for (const [input, files] of [["#molecule-file-upload", [pdb, running]], ["#molecule-trajectory-upload", [running]]]) {
                await page.evaluate(id => selectElement(id, "replace"), id);
                await page.locator(input).setInputFiles(files);
                await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).moleculeTrajectory?.name === "running.xtc", id, { timeout: 10000 });
                await frameCount(7);
                assert(await page.evaluate(id => /Only the first 7 frames are used/.test(document.getElementById(id).querySelector(".molecule-embed-frame").moleculeInfo?.note), id), "The frame left out was not reported");
                await page.evaluate(() => undo());
                await frameCount(8);
            }
            assert(!errors.length, errors.join("; "));
        } finally {
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("molecules: paired import, saved playback and a rejected replacement preserve the working viewer", async () => {
        const { page, errors } = await openEditor(context);
        const fs = require("fs"), path = require("path");
        const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "sf-mol-pair-"));
        try {
            const files = writeTestProtein(dir);
            // A single MODEL/ENDMDL block is still a valid structure for a separate trajectory.
            fs.writeFileSync(files.pdb, "MODEL        1\n" + fs.readFileSync(files.pdb, "utf8").replace("END\n", "ENDMDL\nEND\n"));
            const { id, viewer } = await insertMoleculeFile(page, [files.dcd, files.pdb]);
            const frame = await viewer();
            await showPanelTab(page, "Content");
            await page.locator("#prop-molecule-info").filter({ hasText: "96 atoms · 24 residues · 20 frames" }).waitFor();
            await frame.locator("#traj-number").fill("11");
            await frame.locator("#traj-number").press("Enter");
            await frame.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 10);
            await page.locator("#prop-molecule-use-frame").click();
            await page.waitForFunction(() => document.getElementById("prop-molecule-start-frame").value === "11");
            await page.locator("#prop-molecule-mode").selectOption("ping-pong");
            const chooser = page.waitForEvent("filechooser");
            await page.locator("#prop-molecule-replace-trajectory").click();
            await (await chooser).setFiles(files.wrong);
            await page.locator(".notification").filter({ hasText: "101 atoms per frame but the structure has 96" }).waitFor();
            await frame.locator("#inspect-toggle").click();
            await frame.locator("#mol-save-view").click();
            await page.waitForFunction(id => getPersistableState().slides[currentSlideIndex].elements.find(e => e.id === id).moleculeNotes?.views[0]?.thumbnail?.startsWith("data:image/jpeg"), id);
            await frame.locator("#inspect-toggle").click();
            await page.locator("#molecule-file-upload").setInputFiles([files.pdb, files.wrong]);
            await page.locator(".notification").filter({hasText: "The current molecule has been kept"}).waitFor();
            const saved = await page.evaluate(id => {
                const el = getPersistableState().slides[currentSlideIndex].elements.find(item => item.id === id);
                return { bookmark: el.moleculeNotes?.views[0]?.frame, file: el.moleculeTrajectory?.name, ...el.moleculePlayback };
            }, id);
            assert(saved.bookmark === 11 && saved.file === "swing.dcd" && saved.startFrame === 11 && saved.mode === "ping-pong", JSON.stringify(saved));
            assert(await frame.evaluate(() => sfMoleculeViewer.trajectory().currentFrame === 10), "Replacement lost the displayed frame");
            const broken = fs.readFileSync(files.dcd);
            broken.writeFloatLE(NaN, 200); // first x coordinate, following valid records
            const invalid = path.join(dir, "invalid-pair.dcd");
            fs.writeFileSync(invalid, broken);
            await page.locator("#molecule-file-upload").setInputFiles([files.pdb, invalid]);
            await page.locator(".notification").filter({ hasText: "Invalid coordinates in frame 1" }).filter({ hasText: "The current molecule has been kept" }).waitFor();
            assert(await frame.evaluate(() => sfMoleculeViewer.trajectory().currentFrame === 10 && document.querySelector("#mol-views").options.length === 2),
                "A valid header with invalid coordinates displaced the saved view");
            await page.locator("#molecule-trajectory-upload").setInputFiles({ name: "broken.dcd", mimeType: "application/octet-stream", buffer: broken });
            await page.locator(".notification").filter({ hasText: "Invalid coordinates in frame 1", hasNotText: "current molecule" }).waitFor();
            const restored = await viewer();
            await restored.waitForFunction(() => sfMoleculeViewer.trajectory()?.currentFrame === 10);
            assert(await page.locator(".mol-attachment").innerText() === "swing.dcd", "The invalid coordinates displaced the original file");
            const preview = async () => {
                const chooser = page.waitForEvent("filechooser");
                await page.locator("#prop-molecule-import-range").click();
                await (await chooser).setFiles(files.dcd);
                await page.locator(".mol-import input[name=stride]").fill("3");
                await page.locator(".mol-import output").filter({ hasText: "7 frames" }).waitFor();
            };
            await preview();
            await page.locator(".mol-import button[value=cancel]").click();
            assert(await restored.evaluate(() => sfMoleculeViewer.trajectory().currentFrame === 10), "Cancel changed the viewer");
            await preview();
            await page.locator(".mol-import button[value=apply]").click();
            await page.locator("#prop-molecule-info").filter({ hasText: "7 frames" }).waitFor();
            await page.locator("#prop-molecule-align").check();
            const aligned = await viewer();
            await aligned.waitForFunction(() => sfMoleculeViewer.trajectory().superpose);
            await aligned.locator("#traj-last").click();
            const y = await aligned.evaluate(() => sfMoleculeViewer.component().structure.atomStore.y[0]);
            assert(Math.abs(y - 1.55 * Math.sin(-28 * Math.PI / 180)) < 0.01, "Alignment did not remove the rigid translation");
            await page.locator("#prop-molecule-style").selectOption("stick");
            await page.locator("#molecule-file-upload").setInputFiles(files.pdb);
            await page.waitForFunction(id => !state.slides[currentSlideIndex].elements.find(e => e.id === id).moleculeTrajectory, id);
            await viewer();
            assert(await page.locator("#prop-molecule-playback").isHidden(), "A new structure retained stale controls");
            assert(await page.locator("#prop-molecule-style").inputValue() === "stick", "Structure replacement lost the style");
            await page.route("**/media/unavailable.dcd", route => route.fulfill({ status: 404 }));
            const problem = await page.evaluate(async () => {
                const el = { type: "molecule", moleculeTrajectory: { name: "missing.dcd", url: "/media/unavailable.dcd" } };
                try { await processStateAssets({ slides: [{ elements: [el] }] }); }
                catch (error) { return error.message; }
                return "";
            });
            assert(problem.includes("missing.dcd on slide 1"), "Web export omitted an unavailable trajectory without warning");
            assert(!errors.length, errors.join("; "));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
            await page.close();
        }
    });

    await test("a molecule viewer is not rebuilt when the slide is redrawn by other edits or undo", async () => {
        const { page, errors } = await openEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-keep-"));
        const file = path.join(dir, "water.xyz");
        fs.writeFileSync(file, "3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n");
        await page.evaluate(() => addSlide());
        const chooser = page.waitForEvent("filechooser");
        await clickTool(page, "button[title='PDB or Trajectory']");
        await (await chooser).setFiles(file);
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "molecule"));
        const outcome = await page.evaluate(async () => {
            if (typeof Element.prototype.moveBefore !== "function") return { skipped: true };
            const id = state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id;
            const frame = () => document.querySelector(`.slides [id="${id}"] .molecule-embed-frame`);
            renderSlidesFromState(); // settles the element's saved form
            await new Promise(resolve => setTimeout(resolve, 400));
            const original = frame();
            let loads = 0;
            original.addEventListener("load", () => loads++);
            addElement("text");
            await new Promise(resolve => setTimeout(resolve, 300));
            const afterEdit = frame() === original;
            undo();
            await new Promise(resolve => setTimeout(resolve, 300));
            const afterUndo = frame() === original;
            const stateObject = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            // Look, size and place change in the viewer that is there; only a new file loads a new one.
            updateElementState(id, { moleculeDefaultStyle: "sphere", x: 140, width: "500px", styles: { ...stateObject.styles, backgroundColor: "transparent" } });
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 300));
            const keptWhenRestyled = frame() === original && frame().closest(".canvas-element").style.width === "500px";
            updateElementState(id, { content: "3\nwater\nO 0 0 0.1\nH 0 0.76 -0.47\nH 0 -0.76 -0.47\n" });
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 300));
            return { afterEdit, afterUndo, loads, keptWhenRestyled, rebuiltWhenChanged: frame() !== original, inState: !!stateObject };
        });
        if (!outcome.skipped) {
            assert(outcome.afterEdit && outcome.afterUndo && outcome.loads === 0, `the viewer was rebuilt or reloaded: ${JSON.stringify(outcome)}`);
            assert(outcome.keptWhenRestyled, "a restyled, moved or resized molecule got a new viewer (it reloads and flashes)");
            assert(outcome.rebuiltWhenChanged, "a molecule given a new file kept its old viewer");
        }
        assert(!errors.length, errors.join("; "));
        fs.rmSync(dir, { recursive: true, force: true });
        await page.close();
    });

    await test("the 3D background does not reallocate its surface every frame, and sliders or edits do not rebuild it", async () => {
        const { page, errors } = await openEditor(context);
        await page.mouse.click(5, 500);
        await showPanelTab(page, "Style");
        await page.locator("#prop-slide-bg-three").click();
        await page.waitForTimeout(800);
        await page.evaluate(() => {
            window.__sfLiveBackground = () => [...document.querySelectorAll(".slide-background-three")].find(n => !n.closest("#slide-previews"));
            const wrapper = window.__sfLiveBackground();
            const canvas = wrapper.querySelector("canvas");
            window.__sf3d = { resized: 0, motion: wrapper._themeMotion, time: wrapper._themeMotion.time };
            const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width");
            Object.defineProperty(canvas, "width", { get() { return width.get.call(this); }, set(v) { window.__sf3d.resized++; width.set.call(this, v); } });
        });
        await page.waitForTimeout(1200);
        const idle = await page.evaluate(() => {
            const wrapper = window.__sfLiveBackground();
            return { resized: window.__sf3d.resized, advanced: wrapper._themeMotion.time > window.__sf3d.time, animating: wrapper.dataset.animating };
        });
        assert(idle.advanced && idle.resized === 0 && idle.animating === "true", `idle: ${JSON.stringify(idle)}`);
        await page.locator("#prop-slide-bg-opacity").evaluate(node => { node.value = 50; node.dispatchEvent(new Event("input", { bubbles: true })); node.dispatchEvent(new Event("change", { bubbles: true })); });
        await page.evaluate(() => addElement("text"));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(600);
        const after = await page.evaluate(() => {
            const node = window.__sfLiveBackground();
            return { same: node._themeMotion === window.__sf3d.motion, opacity: node.style.opacity, filter: node.style.filter };
        });
        if (await page.evaluate(() => typeof Element.prototype.moveBefore === "function")) {
            assert(after.same, "the 3D scene was rebuilt by a slider or an edit");
        }
        assert(after.opacity === "0.5" && after.filter === "", `adjustments not applied in place: ${JSON.stringify(after)}`);
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("Blank theme: new decks start plain white, with no accent rule, corner badge or footer line", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => addSlide());
        await page.waitForTimeout(300);
        const deck = await page.evaluate(() => {
            const roles = index => buildMasterSlideElements(state.slides[index], index, getPresentationTheme(), { includeEditableFooter: true }).map(el => el.masterRole || el.type);
            return {
                theme: state.presentationTheme,
                slideBg: getComputedStyle(document.documentElement).getPropertyValue("--slide-bg").trim(),
                titleFont: state.slides[0].elements[0].styles?.fontFamily,
                titleRoles: roles(0),
                contentRoles: roles(1),
                decorations: [...document.querySelectorAll('.slides [id^="master_shape"]')].filter(n => !n.closest("#slide-previews")).length,
            };
        });
        assert(deck.theme === "blank" && deck.slideBg === "#ffffff", `new deck theme: ${JSON.stringify(deck)}`);
        assert(/Arial/.test(deck.titleFont), `title font: ${deck.titleFont}`);
        assert(deck.titleRoles.length === 0, `title slide decorations: ${deck.titleRoles}`);
        assert(JSON.stringify(deck.contentRoles) === JSON.stringify(["slide-number"]), `content slide master: ${deck.contentRoles}`);
        assert(deck.decorations === 0, `${deck.decorations} decoration shape(s) drawn on the slide`);
        // The other themes keep their decorations.
        await page.evaluate(() => changePresentationTheme("editorial"));
        await page.waitForTimeout(300);
        const editorial = await page.evaluate(() => buildMasterSlideElements(state.slides[0], 0, getPresentationTheme()).length);
        assert(editorial > 0, "Editorial lost its title decorations");
        await page.close();
    });

    await test("3D backgrounds: eight styles with options, quieter behind text, only the slide on screen moves, and exports get them", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.mouse.click(5, 500);
        await showPanelTab(page, "Style");
        const bg = () => page.evaluate(() => state.slides[currentSlideIndex].background || null);
        await page.locator("#prop-slide-bg-three").click();
        await page.waitForTimeout(500);
        const styles = await page.locator("#prop-slide-bg-three-style option").evaluateAll(options => options.map(o => o.value));
        assert(styles.length === 8 && styles.includes("network") && styles.includes("globe"), `styles: ${styles}`);
        await page.locator("#prop-slide-bg-three-style").selectOption("network");
        await page.waitForTimeout(300);
        await page.locator("#prop-slide-bg-three-side").selectOption("left");
        await page.waitForTimeout(300);
        await page.locator("#prop-slide-bg-three-strength").selectOption("bold");
        await page.waitForTimeout(300);
        const before = await bg();
        await page.locator("#prop-slide-bg-three-shuffle").click();
        await page.waitForTimeout(300);
        const shuffled = await bg();
        assert(before.style === "network" && before.side === "left" && before.strength === "bold", `options not kept: ${JSON.stringify(before)}`);
        assert(shuffled.seed !== before.seed && shuffled.side === "left" && shuffled.style === "network", `shuffle: ${JSON.stringify(shuffled)}`);
        await page.evaluate(() => undo());
        await page.waitForTimeout(300);
        assert((await bg()).seed === before.seed, "undo did not bring the arrangement back");

        // Every style draws, and with "Quieter behind text" the middle of the slide holds less of the scene than the rest.
        const ink = await page.evaluate(() => THEME_MOTION_ENGINE.styles.map(({ id }) => {
            const ratio = calm => {
                const canvas = document.createElement("canvas");
                canvas.width = 480;
                canvas.height = 270;
                const ctx = canvas.getContext("2d");
                THEME_MOTION_ENGINE.draw(ctx, THEME_MOTION_ENGINE.buildScene({ style: id, seed: 9, calm }, 16 / 9), 480, 270, { fg: "#111827", accent: "#2563eb", accent2: "#64748b" }, 0);
                const data = ctx.getImageData(0, 0, 480, 270).data;
                let middle = 0;
                let all = 0;
                for (let y = 0; y < 270; y += 1) {
                    for (let x = 0; x < 480; x += 1) {
                        const strong = data[(y * 480 + x) * 4 + 3] > 40 ? 1 : 0;
                        all += strong;
                        if (x > 144 && x < 336 && y > 70 && y < 180) middle += strong;
                    }
                }
                return { all, share: middle / (192 * 110) / Math.max(1e-9, all / (480 * 270)) };
            };
            const calm = ratio(true);
            const plain = ratio(false);
            return { id, all: calm.all, calm: calm.share, plain: plain.share };
        }));
        ink.forEach(entry => {
            assert(entry.all > 100, `${entry.id} drew nothing: ${JSON.stringify(entry)}`);
            assert(entry.calm < 1 && entry.calm <= entry.plain + 1e-9, `${entry.id} is not quieter behind text: ${JSON.stringify(entry)}`);
        });

        // Two slides with backgrounds: only the one on screen animates; the other keeps its clock where it stopped.
        await page.evaluate(() => { addSlide(); setCurrentSlideBackgroundThree({ style: "globe" }); });
        await page.waitForTimeout(500);
        const go = index => page.evaluate(i => { setCurrentSlideIndex(i); Reveal.slide(i); syncActiveSlideMedia(); }, index);
        await go(0);
        await page.waitForTimeout(400);
        const wrappers = () => page.evaluate(() => [...document.querySelectorAll(".slides .slide-background-three")]
            .filter(n => !n.closest("#slide-previews"))
            .map(n => ({ slide: n.closest("section")?.id, animating: n.dataset.animating, time: n._themeMotion?.time })));
        const first = await wrappers();
        await page.waitForTimeout(500);
        const second = await wrappers();
        const firstSlide = await page.evaluate(() => state.slides[0].id);
        const moving = second.filter(w => w.animating === "true");
        assert(moving.length === 1 && moving[0].slide === firstSlide, `animating: ${JSON.stringify(second)}`);
        const other = (list) => list.find(w => w.slide !== firstSlide);
        assert(other(first) && other(first).time === other(second).time, `the slide off screen kept moving: ${JSON.stringify([first, second])}`);
        const thumbnailInk = await page.evaluate(() => {
            const canvas = document.querySelector("#slide-previews .slide-background-three canvas");
            if (!canvas || !canvas.width) return 0;
            const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
            let ink = 0;
            for (let i = 3; i < data.length; i += 4) ink += data[i] > 40 ? 1 : 0;
            return ink;
        });
        assert(thumbnailInk > 20, `thumbnail scene not drawn (${thumbnailInk})`);

        // PowerPoint gets a picture of each background; the HTML viewer carries the engine itself.
        const exported = await page.evaluate(() => {
            const copy = JSON.parse(JSON.stringify(state));
            replaceMotionBackgroundsWithPictures(copy);
            return copy.slides.map(slide => `${slide.background?.type}:${String(slide.background?.content || "").slice(0, 22)}`);
        });
        assert(exported.every(entry => entry === "image:data:image/png;base64,"), `PowerPoint backgrounds: ${exported}`);
        const viewerJs = await page.evaluate(() => generateViewerJs());
        assert(/function createThemeMotionEngine/.test(viewerJs) && /viewerStartMotion\(wrapper, canvas, background\)/.test(viewerJs), "the viewer does not draw 3D backgrounds with the engine");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("Slide background: one button puts this slide's background on every slide, new ones included, in one undo step", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addSlide(); setCurrentSlideIndex(0); renderSlidesFromState(); });
        await page.waitForTimeout(300);
        await page.mouse.click(5, 500);
        await showPanelTab(page, "Style");
        assert(await page.locator("#prop-slide-bg-all").isDisabled(), "the button works without a background to copy");
        await page.locator("#prop-slide-bg-three").click();
        await page.waitForTimeout(300);
        await page.locator("#prop-slide-bg-three-style").selectOption("globe");
        await page.waitForTimeout(300);
        await page.locator("#prop-slide-bg-all").click();
        await page.waitForTimeout(500);
        const shared = await page.evaluate(() => ({
            backgrounds: state.slides.map(slide => JSON.stringify(slide.background)),
            drawn: [...document.querySelectorAll(".slides .slide-background-three")].filter(n => !n.closest("#slide-previews")).length,
            thumbnails: document.querySelectorAll("#slide-previews .slide-background-three").length,
        }));
        assert(new Set(shared.backgrounds).size === 1 && /"style":"globe"/.test(shared.backgrounds[0]), `backgrounds: ${shared.backgrounds}`);
        assert(shared.drawn === 3 && shared.thumbnails === 3, `drawn on ${shared.drawn} slides, ${shared.thumbnails} thumbnails`);
        await page.evaluate(() => addSlide());
        await page.waitForTimeout(300);
        assert(await page.evaluate(() => state.slides[currentSlideIndex].background?.style === "globe"), "a new slide did not get the shared background");
        await page.evaluate(() => { undo(); undo(); });
        await page.waitForTimeout(400);
        const undone = await page.evaluate(() => state.slides.map(slide => slide.background?.type || null));
        assert(JSON.stringify(undone) === JSON.stringify(["three", null, null]), `one undo did not restore the other slides: ${undone}`);
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("PDF tools: Highlight and Note work as soon as they are chosen, without reloading the document", async () => {
        const { page } = await openEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            const el = { id: generateId("el"), type: "pdf", content: "/media/assets/missing-for-test.pdf", x: 200, y: 200, width: "500px", height: "300px",
                pdfInteractive: true, pdfEditorMode: "navigate", pdfAnnotations: [], pdfSelectedAnnotationId: "", styles: { zIndex: 5 } };
            state.slides[currentSlideIndex].elements.push(el);
            renderSlidesFromState();
            selectElement(el.id, "replace");
            return el.id;
        });
        await showPanelTab(page, "Content");
        await page.evaluate(id => { document.querySelector(`.slides [id="${id}"] .pdf-embed-frame`).dataset.kept = "yes"; }, id);
        await page.locator("#prop-pdf-mode-highlight").click();
        await page.waitForTimeout(200);
        const box = await page.locator(`.slides [id="${id}"]`).boundingBox();
        await page.mouse.move(box.x + 60, box.y + 60);
        await page.mouse.down();
        await page.mouse.move(box.x + 220, box.y + 110, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(300);
        const outcome = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return { annotations: el.pdfAnnotations.map(a => a.type), page: pdfPageImageUrl(el), external: pdfPageImageUrl({ content: "https://example.com/a.pdf" }) };
        }, id);
        assert(outcome.annotations.join() === "highlight", `highlight not added: ${JSON.stringify(outcome)}`);
        assert(/^\/api\/assets\/pdf-page\/\?url=/.test(outcome.page) && outcome.external === null, JSON.stringify(outcome));
        await page.close();
    });

    await test("PowerPoint export: text is left-aligned unless set otherwise, and is sent with its drawn height, line spacing and the theme gradient", async () => {
        const { page } = await openEditor(context);
        let sent = null;
        await page.route("**/api/presentations/export/pptx/", route => {
            sent = JSON.parse(route.request().postData() || "{}");
            route.fulfill({ status: 500, body: "{}" });
        });
        const ids = await page.evaluate(() => {
            state.presentationTheme = "horizon";
            addSlide();
            const body = state.slides[currentSlideIndex].elements.find(e => e.placeholderRole === "content");
            body.content = [{ html: "One", level: 0 }, { html: "Two", level: 0 }];
            addElement("text");
            const box = state.slides[currentSlideIndex].elements.at(-1);
            box.content = "Plain box";
            delete box.styles.textAlign;
            box.height = "auto";
            const listSlide = currentSlideIndex;
            for (let i = 0; i < 4; i++) addSlide(); // the list's slide is now far from the one on screen
            renderSlidesFromState();
            return { body: body.id, box: box.id, listSlide };
        });
        const align = await page.evaluate(id => getComputedStyle([...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"))).textAlign, ids.box);
        assert(/left|start/.test(align), `a text box without an alignment is drawn ${align}`);
        await page.evaluate(() => exportPPTX().catch(() => {}));
        await page.waitForTimeout(800);
        assert(sent, "nothing was sent to the export");
        const els = sent.state?.slides?.[ids.listSlide]?.elements || sent.slides?.[ids.listSlide]?.elements || [];
        const body = els.find(e => e.id === ids.body);
        const box = els.find(e => e.id === ids.box);
        const state = sent.state || sent;
        assert(body && body.exportLineHeight > 1 && body.exportParagraphGap > 0, `list spacing not sent: ${JSON.stringify(body && { lh: body.exportLineHeight, gap: body.exportParagraphGap })}`);
        assert(box && parseFloat(box.height) > 10, `auto height not measured: ${box && box.height}`);
        assert(/linear-gradient/.test(state.themeBackgroundCss || ""), `theme gradient not sent: ${state.themeBackgroundCss}`);
        await page.close();
    });

    // Bugs from the 2026-10-01 user review (review.md).

    await test("review: align buttons line shapes up instead of sending them to 100,100", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push(
                { id: "el_al1", type: "shape", shapeType: "rectangle", x: 437, y: 168, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } },
                { id: "el_al2", type: "shape", shapeType: "circle", x: 828, y: 309, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } },
            );
            renderSlidesFromState();
            const out = {};
            for (const mode of ["left", "middle", "right", "top", "center", "bottom"]) {
                state.selectedIds = ["el_al1", "el_al2"];
                alignSelection(mode);
                // Undo swaps in a restored copy of the slides, so read the live slide each time.
                out[mode] = state.slides[currentSlideIndex].elements.filter(e => e.id.startsWith("el_al")).map(e => [e.x, e.y]);
                undo();
            }
            return out;
        });
        const want = {
            left: [[437, 168], [437, 309]],
            right: [[828, 168], [828, 309]],
            center: [[632.5, 168], [632.5, 309]],
            top: [[437, 168], [828, 168]],
            middle: [[437, 238.5], [828, 238.5]],
            bottom: [[437, 309], [828, 309]],
        };
        for (const [mode, expected] of Object.entries(want)) {
            const got = result[mode].map(p => p.map(Number));
            assert(JSON.stringify(got) === JSON.stringify(expected), `align ${mode}: got ${JSON.stringify(result[mode])}, want ${JSON.stringify(expected)}`);
        }
        await page.close();
    });

    await test("review: slide clean-up leaves the footer (logo, rule, slide number) where it is", async () => {
        const { page } = await openFreshEditor(context);
        // No AI model in the test: the request fails and the local clean-up runs. The footer is left out before
        // either path sees the slide, and this keeps the test fast and off any configured AI provider.
        await page.route("**/api/slides/cleanup/", route => route.abort());
        const result = await page.evaluate(async () => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push({ id: "el_cu1", type: "shape", shapeType: "rectangle", x: 433, y: 203, width: "150px", height: "150px", styles: {} });
            renderSlidesFromState();
            const footer = () => slide.elements.filter(e => e.footerRole).map(e => `${e.footerRole}:${e.x},${e.y}`).sort().join(" ");
            const before = footer();
            state.selectedIds = [];
            await aiCleanUpSlide();
            return { before, after: footer(), count: slide.elements.filter(e => e.footerRole).length };
        });
        // Blank's footer is just the slide number; decorated themes add a rule and a number badge.
        assert(result.count >= 1, `expected a footer on the new slide, found ${result.count} parts`);
        assert(result.before === result.after, `footer moved: ${result.before} -> ${result.after}`);
        await page.close();
    });

    await test("review: filled shapes keep their fill while several are selected", async () => {
        const { page } = await openFreshEditor(context);
        const colors = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push(
                { id: "el_ms1", type: "shape", shapeType: "rectangle", x: 100, y: 200, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } },
                { id: "el_ms2", type: "shape", shapeType: "circle", x: 400, y: 200, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } },
            );
            state.selectedIds = ["el_ms1", "el_ms2"];
            renderSlidesFromState();
            const node = id => [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            return ["el_ms1", "el_ms2"].map(id => [node(id).classList.contains("group-member-selected"), getComputedStyle(node(id)).backgroundColor]);
        });
        colors.forEach(([selected, color], i) => {
            assert(selected, `shape ${i + 1} is not shown as part of the selection`);
            assert(color === "rgb(79, 124, 255)", `shape ${i + 1} fill while selected: ${color}`);
        });
        await page.close();
    });

    await test("review: the thumbnail shows text typed into the first slide's title", async () => {
        const { page } = await openFreshEditor(context);
        const center = await page.evaluate(() => {
            setCurrentSlideIndex(0);
            Reveal.slide(0);
            const el = state.slides[0].elements.find(e => e.type === "text");
            const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find(n => !n.closest("#slide-previews"));
            const r = node.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        });
        await page.mouse.dblclick(center[0], center[1]);
        await page.waitForTimeout(200);
        await page.keyboard.press("Control+A");
        await page.keyboard.type("Thumbnail check");
        await page.mouse.click(1430, 640);
        await page.waitForTimeout(900);
        const text = await page.evaluate(() => document.querySelector("#slide-previews .slide-preview-card")?.innerText || "");
        assert(text.includes("Thumbnail check"), `first thumbnail text: ${JSON.stringify(text.slice(0, 80))}`);
        await page.close();
    });

    await test("review: thumbnails drawn while the slide rail is hidden are not blank once it is back", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            addSlide();
            const rail = document.getElementById("slide-previews");
            rail.style.display = "none";
            renderSlidePreviews(null, { preserveScroll: true });
        });
        await page.waitForTimeout(200);
        await page.evaluate(() => { document.getElementById("slide-previews").style.display = ""; });
        await page.waitForTimeout(400);
        const scales = await page.evaluate(() => [...document.querySelectorAll("#slide-previews .slide-thumbnail")].map(t => {
            const child = t.firstElementChild;
            return child.getBoundingClientRect().width / t.getBoundingClientRect().width;
        }));
        assert(scales.length >= 2, "no thumbnails");
        scales.forEach((ratio, i) => assert(Math.abs(ratio - 1) < 0.05, `thumbnail ${i + 1} slide fills ${Math.round(ratio * 100)}% of its card`));
        await page.close();
    });

    await test("review: table text stays readable on its cells through every theme change", async () => {
        const { page } = await openFreshEditor(context);
        const problems = await page.evaluate(() => {
            const parse = value => {
                const probe = document.createElement("div");
                probe.style.color = value;
                document.body.appendChild(probe);
                const m = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
                probe.remove();
                return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 };
            };
            const lum = c => [c.r, c.g, c.b].map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
            const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
            addSlide();
            addElement("table");
            const out = [];
            for (const themeId of Object.keys(PRESENTATION_THEMES)) {
                changePresentationTheme(themeId);
                const t = state.slides[currentSlideIndex].elements.find(e => e.type === "table").tableData;
                [["header", t.headerTextColor, t.headerFill], ["body", t.textColor, t.bodyFill], ["alt row", t.textColor, t.altFill]].forEach(([part, text, fill]) => {
                    const f = parse(fill);
                    if (f.a < 0.5) return;
                    const ratio = contrast(parse(text), f);
                    if (ratio < 4.5) out.push(`${themeId} ${part}: ${text} on ${fill} (${ratio.toFixed(2)})`);
                });
            }
            return out;
        });
        assert(!problems.length, `unreadable table text: ${problems.join("; ")}`);
        await page.close();
    });

    await test("review: the default subtitle takes the theme's muted colour (readable on Horizon)", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            // A slide with the default subtitle as a new deck has it, on the default theme.
            changePresentationTheme("editorial");
            addSlide();
            const id = `el_sub_${Date.now()}`;
            state.slides[currentSlideIndex].elements.push({ id, type: "text", x: 64, y: 404, width: "896px", height: "60px", content: "", placeholder: "Click to add subtitle", styles: { color: "#475569", fontSize: "26px", fontFamily: '"Manrope", sans-serif' } });
            changePresentationTheme("horizon");
            const live = state.slides.flatMap(slide => slide.elements).find(e => e.id === id);
            return { color: live.styles?.color ?? live.color, muted: PRESENTATION_THEMES.horizon.defaultMutedColor };
        });
        assert(String(result.color).toLowerCase() === result.muted.toLowerCase(), `subtitle colour on Horizon: ${result.color}, want ${result.muted}`);
        await page.close();
    });

    await test("review: adding a table row or column grows the table instead of squashing it", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            addSlide();
            addElement("table");
            const table = () => state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            // Several panel builds in a row, as a real selection does; the panel binds its buttons after a tick.
            selectElement(table().id, "replace");
            buildPropertiesPanel();
            buildPropertiesPanel();
            await new Promise(r => setTimeout(r, 150));
            const rowsOf = () => {
                const node = [...document.querySelectorAll(`[id="${table().id}"]`)].find(n => !n.closest("#slide-previews"));
                return [...node.querySelectorAll("tr")].map(tr => Math.round(tr.getBoundingClientRect().height));
            };
            const before = { height: parseFloat(table().height), width: parseFloat(table().width), rows: rowsOf() };
            document.getElementById("prop-table-add-row").click();
            await new Promise(r => setTimeout(r, 200));
            const afterRow = { height: parseFloat(table().height), rows: rowsOf() };
            await new Promise(r => setTimeout(r, 150));
            document.getElementById("prop-table-add-col").click();
            await new Promise(r => setTimeout(r, 200));
            return { before, afterRow, widthAfterCol: parseFloat(table().width), cols: table().tableData.cols };
        });
        const { before, afterRow } = result;
        assert(afterRow.rows.length === before.rows.length + 1, `one Add row click: rows ${before.rows.length} -> ${afterRow.rows.length}`);
        assert(result.cols === 5, `one Add column click: 4 -> ${result.cols} columns`);
        assert(afterRow.height > before.height, `table height went ${before.height} -> ${afterRow.height}`);
        const rowH = before.rows[0];
        assert(afterRow.rows.every(h => Math.abs(h - rowH) <= 2), `row heights before ${before.rows}, after adding a row ${afterRow.rows}`);
        assert(result.widthAfterCol > before.width, `table width went ${before.width} -> ${result.widthAfterCol} after adding a column`);
        await page.close();
    });

    await test("review: the image Crop and Reset buttons have readable labels in light and dark mode", async () => {
        const { page } = await openFreshEditor(context);
        const results = await page.evaluate(async () => {
            const parse = value => value.match(/[\d.]+/g).map(Number);
            const lum = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
            const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
            addSlide();
            const cropId = `el_cropimg_${Date.now()}`;
            state.slides[currentSlideIndex].elements.push({ id: cropId, type: "image", x: 100, y: 150, width: "300px", height: "200px", content: "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", styles: {} });
            renderSlidesFromState();
            selectElement(cropId, "replace");
            const out = [];
            for (const theme of ["light", "dark"]) {
                document.documentElement.dataset.theme = theme;
                buildPropertiesPanel();
                // Tailwind (the runtime build) writes the CSS for newly seen classes a moment later.
                for (let i = 0; i < 40; i++) {
                    await new Promise(r => setTimeout(r, 50));
                    const button = document.getElementById("prop-crop");
                    // ...and its colour transition has finished (the background is opaque again).
                    const bg = button && getComputedStyle(button).backgroundColor;
                    if (bg && !/rgba\(.*,\s*0(\.\d+)?\)$/.test(bg)) break;
                }
                for (const id of ["prop-crop", "prop-crop-reset"]) {
                    const cs = getComputedStyle(document.getElementById(id));
                    out.push([theme, id, contrast(parse(cs.color), parse(cs.backgroundColor)).toFixed(2), cs.color, cs.backgroundColor]);
                }
            }
            document.documentElement.dataset.theme = "light";
            return out;
        });
        const bad = results.filter(r => Number(r[2]) < 4.5);
        assert(!bad.length, `low-contrast buttons: ${bad.map(r => r.join(" ")).join("; ")}`);
        await page.close();
    });

    await test("review: a newly added slide is scrolled into view above the Deck panel", async () => {
        const { page } = await openFreshEditor(context);
        // From the last slide, so each new slide lands at the bottom of the list.
        await page.evaluate(() => { setCurrentSlideIndex(state.slides.length - 1); Reveal.slide(state.slides.length - 1); });
        for (let i = 0; i < 7; i++) {
            await page.getByRole("button", { name: "New Slide" }).first().click();
            await page.waitForTimeout(250);
        }
        await page.waitForTimeout(600);
        const box = await page.evaluate(() => {
            const rail = document.getElementById("slide-previews");
            const card = rail.querySelector(".slide-preview-card.active");
            const r = card.getBoundingClientRect();
            const railRect = rail.getBoundingClientRect();
            return { index: Number(card.dataset.slideIndex), current: currentSlideIndex, top: r.top, bottom: r.bottom, railTop: railRect.top, visibleBottom: railRect.bottom - 72, scrolled: rail.scrollTop };
        });
        assert(box.index === box.current, `active card ${box.index}, current slide ${box.current}`);
        assert(box.top >= box.railTop - 1 && box.bottom <= box.visibleBottom + 1, `new slide card spans ${Math.round(box.top)}-${Math.round(box.bottom)}, visible area ${Math.round(box.railTop)}-${Math.round(box.visibleBottom)} (scrollTop ${box.scrolled})`);
        await page.close();
    });

    await test("review: changing the slide size keeps every object on the slide", async () => {
        const { page } = await openFreshEditor(context);
        const problems = await page.evaluate(() => {
            const ids = Object.keys(PRESENTATION_PAGE_SETUPS);
            changePresentationPageSetup("talk-16-9");
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push(
                { id: "el_ps1", type: "text", x: 48, y: 40, width: "1184px", height: "80px", content: "Wide title", styles: { fontSize: "40px" } },
                { id: "el_ps2", type: "shape", shapeType: "rectangle", x: 1100, y: 500, width: "160px", height: "200px", styles: {} },
            );
            renderSlidesFromState();
            const out = [];
            for (const id of [...ids, ...ids.slice().reverse()]) {
                changePresentationPageSetup(id);
                const { width: W, height: H } = getPresentationPageSetupConfig();
                for (const el of state.slides[currentSlideIndex].elements) {
                    const x = Number(el.x), y = Number(el.y), w = parseFloat(el.width), h = parseFloat(el.height);
                    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
                    if (x < -0.5 || y < -0.5 || x + w > W + 0.5 || y + h > H + 0.5) {
                        out.push(`${id}: ${el.id || el.type} at ${x},${y} ${w}x${h} on ${W}x${H}`);
                    }
                }
            }
            return out;
        });
        assert(!problems.length, `objects off the slide: ${problems.slice(0, 6).join("; ")}`);
        await page.close();
    });

    await test("review: undoing a slide-size change puts the canvas back to that size", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => changePresentationPageSetup("talk-16-9"));
        await page.waitForTimeout(300);
        await page.evaluate(() => changePresentationPageSetup("standard-4-3"));
        await page.waitForTimeout(300);
        await page.evaluate(() => undo());
        await page.waitForTimeout(500);
        const result = await page.evaluate(() => {
            const config = getPresentationPageSetupConfig();
            const node = document.querySelector(".reveal .slides section.present") || document.querySelector(".presentation-slide.present");
            const r = node.getBoundingClientRect();
            return { id: config.id, want: config.width / config.height, got: r.width / r.height, cssHeight: getComputedStyle(document.documentElement).getPropertyValue("--slide-height").trim(), revealHeight: Reveal.getConfig().height };
        });
        assert(result.id === "talk-16-9", `page setup after undo: ${result.id}`);
        assert(Math.abs(result.got - result.want) < 0.02, `slide aspect after undo ${result.got.toFixed(3)}, want ${result.want.toFixed(3)}`);
        assert(result.cssHeight === "720px" && Number(result.revealHeight) === 720, `canvas height after undo: css ${result.cssHeight}, Reveal ${result.revealHeight}`);
        await page.close();
    });

    await test("review: a molecule on a far-away (hidden) slide still exports as a full-size picture", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const water = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sf-mol-")), "water.xyz");
        fs.writeFileSync(water, "3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n");
        await page.evaluate(() => addSlide());
        const chooser = page.waitForEvent("filechooser");
        await clickTool(page, "button[title='PDB or Trajectory']");
        await (await chooser).setFiles(water);
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "molecule"));
        const result = await page.evaluate(async () => {
            const molSlide = currentSlideIndex;
            const el = state.slides[molSlide].elements.find(e => e.type === "molecule");
            const frame = () => document.querySelector(`.slides [id="${el.id}"] .molecule-embed-frame`);
            await requestMoleculeSnapshot(frame(), 15000);
            for (let i = 0; i < 6; i++) addSlide();
            setCurrentSlideIndex(state.slides.length - 1);
            Reveal.slide(state.slides.length - 1);
            await new Promise(r => setTimeout(r, 600));
            // A new viewer built while its slide is hidden (as after reopening a deck on a later slide): a changed
            // file makes the editor build a fresh viewer, which starts at 0 x 0.
            const live = state.slides[molSlide].elements.find(e => e.id === el.id);
            live.content = String(live.content).replace("water", "water (reloaded)");
            renderSlidesFromState();
            await new Promise(r => setTimeout(r, 2500));
            const hiddenWidth = frame()?.getBoundingClientRect().width;
            const exportState = { slides: [{ elements: [JSON.parse(JSON.stringify(live))] }] };
            await replaceMoleculesWithPictures(exportState);
            const picture = exportState.slides[0].elements[0];
            const size = await new Promise(resolve => {
                const img = new Image();
                img.onload = () => {
                    // Count drawn (non-background) pixels, so a blank picture of the right size also fails.
                    const c = document.createElement("canvas");
                    c.width = img.naturalWidth;
                    c.height = img.naturalHeight;
                    const ctx = c.getContext("2d");
                    ctx.drawImage(img, 0, 0);
                    const data = ctx.getImageData(0, 0, c.width, c.height).data;
                    let drawn = 0;
                    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i] + data[i + 1] + data[i + 2] > 60) drawn++;
                    resolve([img.naturalWidth, img.naturalHeight, drawn]);
                };
                img.onerror = () => resolve([0, 0]);
                img.src = picture.content || "";
            });
            return { hiddenWidth, type: picture.type, size, elWidth: parseFloat(el.width) };
        });
        assert(result.hiddenWidth === 0, `setup: the molecule's slide was not hidden (frame width ${result.hiddenWidth})`);
        assert(result.type === "image", `exported as ${result.type}`);
        assert(result.size[0] >= result.elWidth, `exported picture is ${result.size[0]}x${result.size[1]} for a ${result.elWidth}px-wide molecule`);
        assert(result.size[2] > 200, `exported picture is blank (${result.size[2]} drawn pixels)`);
        await page.close();
    });

    await test("review: HTML embeds export as a picture of themselves (PDF capture and PowerPoint, even on a hidden slide)", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const html = '<div style="position:fixed;inset:0;background:rgb(250,200,40);display:grid;place-items:center;font:28px sans-serif">Live <b id="n">0</b></div><script>document.getElementById("n").textContent = 7 * 6;</script>';
            addSlide();
            const slideIndex = currentSlideIndex;
            state.slides[slideIndex].elements.push({ id: "el_htmlx", type: "html", x: 200, y: 200, width: "400px", height: "240px", content: html, styles: {} });
            renderSlidesFromState();
            await new Promise(r => setTimeout(r, 1500));
            const host = [...document.querySelectorAll('[id="el_htmlx"]')].find(n => !n.closest("#slide-previews"));
            const yellowShare = async dataUrl => {
                if (!dataUrl) return 0;
                const img = new Image();
                img.src = dataUrl;
                await img.decode();
                const c = document.createElement("canvas");
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                const ctx = c.getContext("2d");
                ctx.drawImage(img, 0, 0);
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                let yellow = 0;
                for (let i = 0; i < d.length; i += 4) if (d[i] > 230 && d[i + 1] > 180 && d[i + 1] < 220 && d[i + 2] < 80) yellow++;
                return yellow / (d.length / 4);
            };
            const restore = await showHtmlEmbedsAsPicturesForCapture(host.closest("section") || host.parentElement);
            const cover = host.querySelector("img");
            const pdfShare = await yellowShare(cover?.src);
            restore();
            const leftOver = !!host.querySelector("img");
            for (let i = 0; i < 6; i++) addSlide();
            setCurrentSlideIndex(state.slides.length - 1);
            Reveal.slide(state.slides.length - 1);
            await new Promise(r => setTimeout(r, 600));
            const exportState = { slides: [{ elements: [JSON.parse(JSON.stringify(state.slides[slideIndex].elements.find(e => e.id === "el_htmlx")))] }] };
            await replaceHtmlEmbedsWithPictures(exportState);
            const picture = exportState.slides[0].elements[0];
            return { pdfShare, leftOver, pptxType: picture.type, pptxShare: await yellowShare(picture.content) };
        });
        assert(result.pdfShare > 0.5, `PDF capture: the embed's picture is ${Math.round(result.pdfShare * 100)}% its colour`);
        assert(!result.leftOver, "the capture picture was left on the slide");
        assert(result.pptxType === "image", `PowerPoint export kept a ${result.pptxType} element (placeholder)`);
        assert(result.pptxShare > 0.5, `PowerPoint picture is ${Math.round(result.pptxShare * 100)}% the embed's colour`);
        await page.close();
    });

    await test("review: an animation added from the picker waits for a click and is listed by its name", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push({ id: "el_anim1", type: "shape", shapeType: "rectangle", x: 300, y: 300, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } });
            renderSlidesFromState();
            selectElement("el_anim1", "replace");
            applyAnimationPreset("el_anim1", "slideInUp");
        });
        await page.waitForTimeout(300);
        const result = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === "el_anim1");
            const anim = el.animation?.timelines?.[0]?.animations?.[0];
            return { trigger: anim?.trigger, type: document.querySelector(".sf-anim-item-type")?.textContent, meta: document.querySelector(".sf-anim-item-meta")?.textContent };
        });
        assert(result.trigger === "on-click", `new animation trigger: ${result.trigger}`);
        assert(result.type === "Slide In Up", `listed as ${JSON.stringify(result.type)}`);
        assert(/On click/.test(result.meta || ""), `meta line: ${JSON.stringify(result.meta)}`);
        await page.close();
    });

    await test("review: the presenter view's slide preview has no animation badges", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push({ id: "el_pvb", type: "shape", shapeType: "rectangle", x: 300, y: 300, width: "150px", height: "150px", styles: { backgroundColor: "#4f7cff" } });
            renderSlidesFromState();
            applyAnimationPreset("el_pvb", "fadeIn");
            const node = [...document.querySelectorAll('[id="el_pvb"]')].find(n => !n.closest("#slide-previews"));
            const section = node.closest("section");
            const html = _presenterSectionHtml(section);
            return { inEditor: !!node.querySelector(".anim-badge"), inPresenter: /anim-badge|fa-bolt/.test(html), hasElement: html.includes("el_pvb") };
        });
        assert(result.inEditor, "setup: the editor shows no animation badge");
        assert(result.hasElement, "the element is missing from the presenter preview");
        assert(!result.inPresenter, "the presenter preview carries the animation badge");
        await page.close();
    });

    await test("presenter view: the next slide is previewed as the audience first sees it, its builds still to come", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            addSlide();
            const index = currentSlideIndex, slide = state.slides[index];
            const box = (id, extra = {}) => ({ id, type: "shape", shapeType: "rectangle", x: 100, y: 100, width: "100px", height: "100px", styles: { backgroundColor: "#4f7cff" }, ...extra });
            slide.elements.push(
                box("el_plain"),
                box("el_click", { animation: { effect: "fade-in", trigger: "on-click" } }),
                box("el_arrive", { animation: { effect: "fade-in", trigger: "on-slide" } }),
                box("el_timeline"),
                { id: "el_bullets", type: "text", revealBullets: true, x: 100, y: 300, width: "400px", height: "120px", content: "<ul><li>First point</li><li>Second point</li></ul>" },
            );
            renderSlidesFromState();
            applyAnimationPreset("el_timeline", "fadeIn");
            const timelineTrigger = normalizeElementAnimationConfig(slide.elements.find(e => e.id === "el_timeline"))?.timelines?.[0]?.animations?.[0]?.trigger || "on-slide";
            const section = [...document.querySelectorAll(`[id="${slide.id}"]`)].find(n => n.tagName === "SECTION");
            const doc = new DOMParser().parseFromString(_presenterSectionHtml(section, { arrivalOf: index }), "text/html");
            const hidden = id => { const n = doc.getElementById(id); return !n ? null : /visibility:\s*hidden/.test(n.getAttribute("style") || "") || /opacity:\s*0(\D|$)/.test(n.getAttribute("style") || ""); };
            const bulletRows = [...(doc.getElementById("el_bullets")?.querySelectorAll(".ppt-bullet-row, .text-element-content > p") || [])];
            const plainCopy = new DOMParser().parseFromString(_presenterSectionHtml(section), "text/html");
            return {
                plain: hidden("el_plain"), click: hidden("el_click"), arrive: hidden("el_arrive"), timeline: hidden("el_timeline"), timelineTrigger,
                bullets: bulletRows.length ? bulletRows.every(r => /visibility:\s*hidden/.test(r.getAttribute("style") || "")) : null,
                currentUntouched: !/visibility:\s*hidden/.test(plainCopy.getElementById("el_click")?.getAttribute("style") || ""),
                liveUntouched: !/visibility:\s*hidden/.test(document.getElementById("el_click")?.getAttribute("style") || ""),
            };
        });
        assert(result.plain === false && result.arrive === false, `elements shown on arrival are hidden in the preview: ${JSON.stringify(result)}`);
        assert(result.click === true, `an on-click build shows in the next-slide preview: ${JSON.stringify(result)}`);
        assert(result.timelineTrigger !== "on-click" || result.timeline === true, `an on-click timeline animation shows in the preview: ${JSON.stringify(result)}`);
        assert(result.bullets === true, `bullets revealed one by one show in the preview: ${JSON.stringify(result)}`);
        assert(result.currentUntouched && result.liveUntouched, `the arrival state leaked into the current-slide preview or the live slide: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("review: Escape closes the Share dialog", async () => {
        const { page } = await openFreshEditor(context);
        await page.locator('button[title="Share a view-only link"]').click();
        await page.waitForSelector("#share-modal:not(.hidden)");
        await page.waitForTimeout(1200);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        const open = await page.evaluate(() => !document.getElementById("share-modal").classList.contains("hidden"));
        assert(!open, "the Share dialog is still open after Escape");
        await page.close();
    });

    await test("review: SVG export draws the theme's slide background (gradient), not a card colour", async () => {
        const { page } = await openFreshEditor(context);
        const themes = await page.evaluate(() => Object.keys(PRESENTATION_THEMES));
        const bad = [];
        for (const themeId of themes) {
            // The exported SVG and the browser's own drawing of the theme background, side by side on screen.
            const size = await page.evaluate(async themeId => {
                changePresentationTheme(themeId);
                const { width, height } = getPresentationPageSetupConfig();
                const scene = compileSlideForgeRenderScene({ profile: "publication" });
                const { SvgRenderer } = await import("./js/rendering/renderers/SvgRenderer.js");
                const svg = SvgRenderer.renderSlide({ ...scene.slides[currentSlideIndex], layers: [] }, scene);
                document.getElementById("sf-bg-probe")?.remove();
                const probe = document.createElement("div");
                probe.id = "sf-bg-probe";
                probe.style.cssText = "position:fixed;inset:0;z-index:99999;background:#fff";
                const w = 320, h = Math.round((320 * height) / width);
                probe.innerHTML = `<div style="position:absolute;left:0;top:0;width:${width}px;height:${height}px;transform:scale(${w / width});transform-origin:0 0;background:${PRESENTATION_THEMES[themeId].cssVars["--slide-bg"]}"></div><img style="position:absolute;left:${w}px;top:0;width:${width}px;height:${height}px;transform:scale(${w / width});transform-origin:0 0" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">`;
                document.body.appendChild(probe);
                await probe.querySelector("img").decode();
                return { w, h };
            }, themeId);
            const shot = await page.screenshot({ clip: { x: 0, y: 0, width: size.w * 2, height: size.h } });
            const diff = await page.evaluate(async ({ b64, w, h }) => {
                const img = new Image();
                img.src = "data:image/png;base64," + b64;
                await img.decode();
                const c = document.createElement("canvas");
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                const ctx = c.getContext("2d");
                ctx.drawImage(img, 0, 0);
                const scale = img.naturalWidth / (w * 2);
                const left = ctx.getImageData(0, 0, Math.floor(w * scale), Math.floor(h * scale)).data;
                const right = ctx.getImageData(Math.floor(w * scale), 0, Math.floor(w * scale), Math.floor(h * scale)).data;
                let total = 0, far = 0;
                for (let i = 0; i < left.length; i += 4) {
                    const d = Math.max(Math.abs(left[i] - right[i]), Math.abs(left[i + 1] - right[i + 1]), Math.abs(left[i + 2] - right[i + 2]));
                    total += d;
                    if (d > 24) far++;
                }
                return { mean: total / (left.length / 4), far: far / (left.length / 4) };
            }, { b64: shot.toString("base64"), ...size });
            if (diff.mean > 2 || diff.far > 0.02) bad.push(`${themeId}: mean ${diff.mean.toFixed(2)}, ${(diff.far * 100).toFixed(1)}% far off`);
        }
        await page.evaluate(() => document.getElementById("sf-bg-probe")?.remove());
        assert(!bad.length, `SVG background differs from the theme: ${bad.join("; ")}`);
        await page.close();
    });

    await test("missing: the shape picker offers the full shape set, each drawn with its outline in the editor and SVG", async () => {
        const { page } = await openFreshEditor(context);
        await clickTool(page, 'button[title="Shapes and Arrows"]');
        const offered = await page.evaluate(() => [...document.querySelectorAll("#shape-picker-basic .shape-picker-item span, #shape-picker-arrows .shape-picker-item span")].map(n => n.textContent));
        for (const name of ["Rounded", "Star", "Callout", "Pentagon", "Octagon", "Chevron", "Plus", "Trapezoid", "Right triangle"]) {
            assert(offered.includes(name), `picker lacks ${name}: ${offered.join(", ")}`);
        }
        const icons = await page.evaluate(() => [...document.querySelectorAll("#shape-picker-basic .shape-picker-item")].every(b => b.querySelector("svg polygon, svg rect, svg ellipse")));
        assert(icons, "a picker button has no drawn preview");
        const drawn = await page.evaluate(async () => {
            closeShapePicker();
            addSlide();
            const out = {};
            for (const shape of SHAPE_CATALOG.filter(s => s.group === "basic")) {
                insertShapeFromPicker(shape.type);
                const id = state.selectedIds[0];
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
                const polygon = node.querySelector(".sf-shape-visual-svg polygon");
                out[shape.type] = {
                    points: polygon ? polygon.getAttribute("points").trim().split(/\s+/).length : 0,
                    radius: getComputedStyle(node).borderRadius,
                    styleRadius: el.styles?.borderRadius,
                };
            }
            const { compileShapeGeometry } = await import("./js/rendering/vector/ShapeCompiler.js");
            out.svgStar = compileShapeGeometry({ shapeType: "star" });
            return out;
        });
        assert(drawn.star.points === 10 && drawn.callout.points === 7 && drawn.octagon.points === 8, `outlines: ${JSON.stringify(drawn)}`);
        assert(drawn["rounded-rectangle"].styleRadius === "18px", `rounded rectangle radius: ${JSON.stringify(drawn["rounded-rectangle"])}`);
        assert(drawn.circle.radius === "50%", `circle radius ${drawn.circle.radius} (an ellipse needs 50%)`);
        assert(drawn.svgStar.primitive === "polygon" && drawn.svgStar.points.length === 10, `SVG export star: ${JSON.stringify(drawn.svgStar)}`);
        await page.close();
    });

    await test("style: a new deck is 16:9 (old decks without a size stay 4:3) and the fitted slide clears the zoom and AI buttons", async () => {
        const { page } = await openFreshEditor(context);
        await page.waitForTimeout(400);
        const result = await page.evaluate(() => {
            const rect = sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
            return {
                setup: state.pageSetup,
                legacy: getPresentationPageSetupId({ slides: [] }),
                slide: rect(".reveal"),
                buttons: [rect("#zoom-lens-toggle"), rect(".ai-dock-toggle")],
            };
        });
        assert(result.setup === "talk-16-9", `new deck page setup: ${result.setup}`);
        assert(result.legacy === "standard-4-3", `a deck saved without a size opens as ${result.legacy}`);
        result.buttons.forEach((b, i) => {
            const overlaps = b.left < result.slide.right && b.right > result.slide.left && b.top < result.slide.bottom && b.bottom > result.slide.top;
            assert(!overlaps, `floating button ${i} covers the slide: ${JSON.stringify(b)} vs ${JSON.stringify(result.slide)}`);
        });
        await page.close();
    });

    await test("style: flowchart edge labels sit on a small label background, not a text outline", async () => {
        const { page } = await openFreshEditor(context);
        const svg = await page.evaluate(async () => {
            const { parseMermaidToGraph, graphToSvg } = await import("./js/mermaid/mermaid-graph.js");
            return graphToSvg(parseMermaidToGraph("flowchart TD\n  A[Start] -->|Yes| B[End]"), {});
        });
        assert(/<rect[^>]*class="mermaid-graph-edge-halo"/.test(svg), "no label background behind the edge label");
        assert(!/<text[^>]*mermaid-graph-edge-halo[^>]*stroke-width/.test(svg), "the edge label still has a stroked text halo");
        assert(/>Yes<\/text>/.test(svg), "the edge label text is missing");
        await page.close();
    });

    await test("missing: X, Y, W, H and rotation can be typed in, and Group is only offered for two or more objects", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            addSlide();
            insertShapeFromPicker("rectangle");
            if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click();
        });
        await page.waitForTimeout(400);
        await page.locator('.properties-tab[data-properties-tab="overview"]').click();
        await page.waitForTimeout(300);
        // One object: Group is not offered (left out of the panel, or disabled).
        const groupDisabled = (await page.locator("#prop-group").count()) === 0 || (await page.locator("#prop-group").isDisabled());
        for (const [id, value] of [["#prop-geom-x", "321"], ["#prop-geom-y", "123"], ["#prop-geom-w", "260"], ["#prop-geom-h", "90"], ["#prop-geom-rot", "15"]]) {
            await page.fill(id, value);
            await page.press(id, "Enter");
            await page.waitForTimeout(250);
        }
        const el = await page.evaluate(() => {
            const e = state.slides[currentSlideIndex].elements.find(item => item.id === state.selectedIds[0]);
            return [e.x, e.y, e.width, e.height, e.rotation];
        });
        assert(groupDisabled, "Group is enabled with one object selected");
        assert(JSON.stringify(el) === JSON.stringify([321, 123, "260px", "90px", 15]), `typed geometry gave ${JSON.stringify(el)}`);
        await page.evaluate(() => { undo(); });
        const afterUndo = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(item => item.type === "shape" && !item.footerRole && item.width === "260px")?.rotation ?? null);
        assert(afterUndo === null || afterUndo === undefined || afterUndo === 0, `undo did not take back the rotation (${afterUndo})`);
        await page.close();
    });

    await test("style: theme tags are not repeated, and an embedded picture is described instead of showing its data address", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const tagsFor = async themeId => {
                changePresentationTheme(themeId);
                clearSelection();
                buildPropertiesPanel();
                await new Promise(r => setTimeout(r, 50));
                return [...document.querySelectorAll(".sf-theme-intel span")].map(n => n.textContent.trim().toLowerCase());
            };
            const repeats = [];
            for (const themeId of Object.keys(PRESENTATION_THEMES)) {
                const tags = await tagsFor(themeId);
                if (new Set(tags).size !== tags.length) repeats.push(`${themeId}: ${tags.join(", ")}`);
            }
            addSlide();
            const id = `el_img_${Date.now()}`;
            state.slides[currentSlideIndex].elements.push({ id, type: "image", x: 100, y: 100, width: "200px", height: "120px", content: "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", styles: {} });
            renderSlidesFromState();
            selectElement(id, "replace");
            buildPropertiesPanel();
            await new Promise(r => setTimeout(r, 50));
            return { repeats, field: document.getElementById("prop-img")?.value, source: document.querySelector(".prop-image-source")?.textContent.trim() };
        });
        assert(!result.repeats.length, `repeated theme tags: ${result.repeats.join("; ")}`);
        assert(result.field === "" && /Embedded picture · WEBP/.test(result.source || ""), `image field ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("style: a new slide after an imported slide has no SlideHelix footer and uses that slide's fonts", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            const theme = getPresentationTheme();
            addSlide();
            const normal = state.slides[currentSlideIndex];
            const normalResult = { master: normal.masterId, title: normal.elements[0].styles.fontFamily };
            state.slides.splice(currentSlideIndex + 1, 0, {
                id: generateId("slide"), layoutId: "blank-titled", masterId: "none", notes: "", elements: [
                    { id: generateId("el"), type: "text", x: 40, y: 30, width: "800px", height: "60px", content: "Imported title", styles: { fontFamily: '"Arial", sans-serif', fontSize: "40px", color: "#222222" } },
                    { id: generateId("el"), type: "text", x: 40, y: 120, width: "800px", height: "200px", content: "Body", styles: { fontFamily: '"Calibri", sans-serif', fontSize: "20px", color: "#222222" } },
                ],
            });
            setCurrentSlideIndex(currentSlideIndex + 1);
            renderSlidesFromState();
            addSlide();
            const added = state.slides[currentSlideIndex];
            renderSlidesFromState();
            const footers = [...document.querySelectorAll(".slides section.present [data-footer-role], .slides section.present .master-slide-element")].length;
            return { theme: theme.headingFont, normal: normalResult, master: added.masterId, title: added.elements[0].styles.fontFamily, body: added.elements[1].styles.fontFamily, footers };
        });
        assert(result.normal.master === "content" && result.normal.title === result.theme, `a normal new slide changed: ${JSON.stringify(result.normal)}`);
        assert(result.master === "none" && result.footers === 0, `new slide after an imported one: master ${result.master}, ${result.footers} footer parts`);
        assert(/Arial/.test(result.title) && /Calibri/.test(result.body), `new slide fonts: ${result.title} / ${result.body}`);
        await page.close();
    });

    await test("style: a drawing's black strokes turn light when the deck switches to a dark theme", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            changePresentationTheme("editorial");
            const lib = await loadExcalidraw();
            const elements = lib.convertToExcalidrawElements([{ type: "rectangle", x: 0, y: 0, width: 160, height: 90, strokeColor: "#1e1e1e", strokeWidth: 4 }]);
            addSlide();
            const id = `el_draw_${Date.now()}`;
            const picture = await _exportDrawingPicture(lib, elements, {}, "#ffffff");
            state.slides[currentSlideIndex].elements.push({ id, type: "image", x: 200, y: 200, width: "200px", height: "130px", content: picture, excalidraw: { version: 1, elements: JSON.parse(JSON.stringify(elements)), files: {}, appState: { viewBackgroundColor: "#ffffff" } }, styles: {} });
            renderSlidesFromState();
            changePresentationTheme("graphite");
            await window.__drawingRetint;
            const el = state.slides.flatMap(s => s.elements).find(e => e.id === id);
            const img = new Image();
            img.src = el.content;
            await img.decode();
            const c = document.createElement("canvas");
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            const ctx = c.getContext("2d");
            ctx.drawImage(img, 0, 0);
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            let light = 0, dark = 0;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] < 200) continue;
                const sum = d[i] + d[i + 1] + d[i + 2];
                if (sum > 600) light++;
                if (sum < 150) dark++;
            }
            return { stroke: el.excalidraw.elements[0].strokeColor, text: PRESENTATION_THEMES.graphite.defaultTextColor, changed: el.content !== picture, light, dark };
        });
        assert(result.stroke.toLowerCase() === result.text.toLowerCase(), `stroke colour after the theme change: ${result.stroke}`);
        assert(result.changed && result.light > 100 && result.dark < result.light / 10, `picture not redrawn light: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("style: opening the timeline editor refits the slide above it", async () => {
        const { page } = await openFreshEditor(context);
        await clickTool(page, 'button[title="Animation Timeline Editor"]');
        await page.waitForTimeout(900);
        const r = await page.evaluate(() => {
            const rect = sel => document.querySelector(sel).getBoundingClientRect();
            return { slide: rect(".reveal").bottom, wrapper: rect("#canvas-wrapper").bottom, timeline: rect("#timeline-editor-panel").top, buttons: rect("#zoom-lens-toggle").top };
        });
        await page.evaluate(() => toggleTimelineEditor());
        assert(r.slide <= r.wrapper && r.slide <= r.timeline && r.slide <= r.buttons, `slide bottom ${Math.round(r.slide)} runs past the canvas (${Math.round(r.wrapper)}), timeline (${Math.round(r.timeline)}) or buttons (${Math.round(r.buttons)})`);
        await page.close();
    });

    await test("style: the insert toolbar's buttons sit in captioned groups and the slide starts below the bar", async () => {
        const { page } = await openFreshEditor(context);
        const r = await page.evaluate(() => {
            const bar = document.querySelector("#insert-toolbar-row .toolbar-secondary-bar");
            const groups = [...bar.querySelectorAll(".insert-group")].map(g => ({ caption: getComputedStyle(g, "::before").content.replace(/"/g, ""), buttons: g.querySelectorAll(".insert-tool-btn").length }));
            const loose = [...bar.querySelectorAll(".insert-tool-btn")].filter(b => !b.closest(".insert-group")).length;
            const symbols = bar.querySelector('button[title="Symbols"]');
            return { groups, loose, barBottom: bar.getBoundingClientRect().bottom, slideTop: document.querySelector(".reveal").getBoundingClientRect().top, overflow: bar.scrollWidth > bar.clientWidth + 1, omega: symbols.querySelector(".insert-tool-glyph")?.textContent.trim() };
        });
        assert(r.loose === 0, `${r.loose} insert buttons outside a captioned group`);
        assert(r.groups.length >= 5 && r.groups.every(g => g.caption && g.caption !== "none" && g.buttons > 0), `groups: ${JSON.stringify(r.groups)}`);
        assert(r.slideTop >= r.barBottom, `the slide (top ${Math.round(r.slideTop)}) starts under the insert bar (bottom ${Math.round(r.barBottom)})`);
        assert(!r.overflow, "the insert bar overflows at 1440px");
        assert(r.omega === "Ω", `Symbols button shows ${JSON.stringify(r.omega)}`);
        await page.close();
    });

    await test("style: pie slices start with distinct colours, Shrink Out is listed once, arrows are text symbols, editing tint is light", async () => {
        const { page } = await openFreshEditor(context);
        const r = await page.evaluate(async () => {
            const hue = hex => {
                const [rr, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(1 + i, 3 + i), 16) / 255);
                const max = Math.max(rr, g, b), min = Math.min(rr, g, b), d = max - min;
                const h = max === rr ? ((g - b) / d) % 6 : max === g ? (b - rr) / d + 2 : (rr - g) / d + 4;
                return (h * 60 + 360) % 360;
            };
            const clashes = [];
            for (const themeId of Object.keys(PRESENTATION_THEMES)) {
                const colors = chartSeriesColors("pie", 2, PRESENTATION_THEMES[themeId]).backgroundColor;
                const gap = Math.abs(hue(colors[0]) - hue(colors[1]));
                if (Math.min(gap, 360 - gap) < 30) clashes.push(`${themeId}: ${colors.join(" ")}`);
            }
            const exits = getPresetsByCategory("exit").map(p => p.name);
            openSymbolPicker();
            const arrow = [...document.querySelectorAll("#symbol-grid button")].find(b => b.title === "↗").textContent;
            closeSymbolPicker();
            addSlide();
            addElement("text");
            await new Promise(res => setTimeout(res, 200));
            const editing = document.querySelector('.text-element-content[contenteditable="true"]');
            const bg = editing ? getComputedStyle(editing).backgroundColor : "";
            return { clashes, shrinkOut: exits.filter(n => n === "Shrink Out").length, arrow, bg };
        });
        assert(!r.clashes.length, `first two pie colours too alike: ${r.clashes.join("; ")}`);
        assert(r.shrinkOut === 1, `"Shrink Out" listed ${r.shrinkOut} times`);
        assert(r.arrow === "↗\uFE0E", `diagonal arrow shown as ${JSON.stringify(r.arrow)}`);
        const alpha = Number((r.bg.match(/[\d.]+\)$/) || ["1)"])[0].replace(")", ""));
        assert(r.bg && alpha <= 0.05, `edit-mode tint ${r.bg}`);
        await page.close();
    });

    await test("missing: the command palette acts on the selection (\"dup\" duplicates the selected object)", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); clearSelection(); });
        const titles = () => page.evaluate(() => [...document.querySelectorAll("#command-palette-results button span")].map(n => n.textContent));
        await page.evaluate(() => openCommandPalette());
        await page.keyboard.type("dup");
        const without = await titles();
        await page.keyboard.press("Escape");
        await page.evaluate(() => insertShapeFromPicker("star"));
        const before = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.shapeType === "star").length);
        await page.evaluate(() => openCommandPalette());
        await page.keyboard.type("dup");
        const withSelection = await titles();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.shapeType === "star").length);
        await page.evaluate(() => openCommandPalette());
        await page.keyboard.type("star");
        const shapes = await titles();
        await page.keyboard.press("Escape");
        assert(!without.includes("Duplicate Selection") && without.includes("Duplicate Slide"), `without a selection: ${without.join(", ")}`);
        assert(withSelection[0] === "Duplicate Selection", `with a selection the first result is ${withSelection[0]}`);
        assert(after === before + 1, `duplicating from the palette: ${before} -> ${after} stars`);
        assert(shapes.includes("Add Star"), `"star" finds ${shapes.join(", ")}`);
        await page.close();
    });

    await test("missing: equations, icons and HTML embeds are placed where they cover the least, not at a fixed spot", async () => {
        const { page } = await openFreshEditor(context);
        // pageAwait: this waits in the page, which sometimes ended the evaluate with "Execution context was destroyed".
        const r = await pageAwait(page, async () => {
            addSlide();
            addChart("bar");
            // A new chart fills the content area; narrowed as it used to be, it leaves room beside it.
            state.slides[currentSlideIndex].elements.find(e => e.type === "chart").width = "736px";
            renderSlidesFromState();
            const overlap = (a, b) => {
                const box = e => ({ x: Number(e.x), y: Number(e.y), w: parseFloat(e.width) || 0, h: parseFloat(e.height) || 60 });
                const p = box(a), q = box(b);
                return Math.max(0, Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x)) * Math.max(0, Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y));
            };
            const slide = () => state.slides[currentSlideIndex];
            const chart = slide().elements.find(e => e.type === "chart");
            const equationModal = document.getElementById("equation-input") || document.querySelector("#equation-modal textarea");
            openEquationModal();
            const ta = document.querySelector("#equation-modal textarea");
            ta.value = "E = mc^2";
            ta.dispatchEvent(new Event("input"));
            document.querySelector("#equation-modal").querySelector("button.equation-insert-btn, button[onclick*='insertEquation']")?.click();
            await new Promise(r => setTimeout(r, 300));
            const equation = slide().elements.find(e => e.type === "equation");
            _insertIcon({ class: "fa-solid fa-star" });
            const icon = slide().elements.find(e => e.iconMode);
            return { equation: equation && overlap(equation, chart), icon: icon && overlap(icon, chart), hasEquation: !!equation, iconAt: icon && [icon.x, icon.y] };
        });
        assert(r.hasEquation, "no equation was inserted");
        assert(r.equation === 0, `the new equation covers the chart (${r.equation} px²)`);
        assert(r.icon === 0, `the new icon covers the chart (${r.icon} px², at ${r.iconAt})`);
        await page.close();
    });

    await test("audio: a sound shows its card, stays quiet while editing, and plays by itself (hidden) when presenting", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            // One second of silence as a WAV file.
            const rate = 8000;
            const bytes = new Uint8Array(44 + rate);
            const view = new DataView(bytes.buffer);
            [..."RIFF"].forEach((c, i) => (bytes[i] = c.charCodeAt(0)));
            view.setUint32(4, 36 + rate, true);
            [..."WAVEfmt "].forEach((c, i) => (bytes[8 + i] = c.charCodeAt(0)));
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, rate, true);
            view.setUint32(28, rate, true);
            view.setUint16(32, 1, true);
            view.setUint16(34, 8, true);
            [..."data"].forEach((c, i) => (bytes[36 + i] = c.charCodeAt(0)));
            view.setUint32(40, rate, true);
            bytes.fill(128, 44);
            let binary = "";
            bytes.forEach(byte => (binary += String.fromCharCode(byte)));
            addSlide();
            const element = { id: generateId("el"), type: "audio", content: `data:audio/wav;base64,${btoa(binary)}`, audioName: "Theme", x: 80, y: 80, width: "320px", height: "64px", autoplay: true, hideWhilePresenting: true, styles: { zIndex: 5 } };
            state.slides[currentSlideIndex].elements.push(element);
            addSlide();
            setCurrentSlideIndex(state.slides.length - 2);
            renderSlidesFromState();
            return element.id;
        });
        await page.waitForTimeout(600);
        const editing = await page.evaluate(id => {
            const node = document.getElementById(id);
            return { name: node?.querySelector(".sf-audio__name")?.textContent, paused: node?.querySelector("audio")?.paused, visible: getComputedStyle(node).visibility };
        }, id);
        assert(editing.name === "Theme" && editing.paused === true && editing.visible === "visible", `editing: ${JSON.stringify(editing)}`);
        // Saved and loaded back with its settings.
        const saved = await page.evaluate(id => getPersistableState().slides.flatMap(slide => slide.elements).find(el => el.id === id), id);
        assert(saved?.type === "audio" && saved.autoplay === true && saved.hideWhilePresenting === true, `saved: ${JSON.stringify(saved && { type: saved.type, autoplay: saved.autoplay })}`);
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(1500);
        await page.evaluate(() => syncActiveSlideMedia());
        await page.waitForTimeout(300);
        const presenting = await page.evaluate(id => {
            const node = document.getElementById(id);
            const audio = node?.querySelector("audio");
            return { visible: node && getComputedStyle(node).visibility, started: audio?.dataset.started, playedOrPlaying: audio && (!audio.paused || audio.currentTime > 0) };
        }, id);
        assert(presenting.visible === "hidden" && presenting.started === "true" && presenting.playedOrPlaying, `presenting: ${JSON.stringify(presenting)}`);
        await page.evaluate(() => Reveal.next());
        await page.waitForTimeout(500);
        await page.evaluate(() => syncActiveSlideMedia());
        const left = await page.evaluate(id => {
            const audio = document.getElementById(id)?.querySelector("audio");
            return { paused: audio?.paused, time: audio?.currentTime };
        }, id);
        assert(left.paused === true && left.time === 0, `after leaving the slide: ${JSON.stringify(left)}`);
        await page.keyboard.press("Escape");
        await page.close();
    });

    await test("missing: Video URL asks in the app's own dialog, not the browser's prompt box", async () => {
        const { page } = await openFreshEditor(context);
        let nativeDialogs = 0;
        page.on("dialog", () => nativeDialogs++);
        await page.evaluate(() => addSlide());
        await clickTool(page, 'button[title="Video URL"]');
        await page.waitForSelector(".sf-prompt", { timeout: 3000 });
        const focused = await page.evaluate(() => document.activeElement?.classList.contains("sf-prompt__field"));
        await page.keyboard.type("https://example.com/clip.mp4");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(400);
        const videos = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "video").map(e => e.content));
        await clickTool(page, 'button[title="Video URL"]');
        await page.waitForSelector(".sf-prompt");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        const after = await page.evaluate(() => ({ open: !!document.querySelector(".sf-prompt"), count: state.slides[currentSlideIndex].elements.filter(e => e.type === "video").length }));
        assert(nativeDialogs === 0, `${nativeDialogs} browser prompt boxes opened`);
        assert(focused, "the address field does not have focus");
        assert(videos.length === 1 && videos[0] === "https://example.com/clip.mp4", `videos added: ${JSON.stringify(videos)}`);
        assert(!after.open && after.count === 1, `Escape: ${JSON.stringify(after)}`);
        await page.close();
    });

    await test("missing: a PDF note is written in the app's own dialog", async () => {
        const { page } = await openFreshEditor(context);
        let nativeDialogs = 0;
        page.on("dialog", () => nativeDialogs++);
        const id = await page.evaluate(() => {
            addSlide();
            const el = { id: generateId("el"), type: "pdf", content: "/media/assets/missing-for-test.pdf", x: 200, y: 200, width: "500px", height: "300px",
                pdfInteractive: true, pdfEditorMode: "note", pdfAnnotations: [], pdfSelectedAnnotationId: "", styles: { zIndex: 5 } };
            state.slides[currentSlideIndex].elements.push(el);
            renderSlidesFromState();
            return el.id;
        });
        const layer = page.locator(`.slides [id="${id}"] .pdf-annotation-layer`);
        const box = await layer.boundingBox();
        await page.mouse.click(box.x + 80, box.y + 60);
        await page.waitForSelector(".sf-prompt", { timeout: 3000 });
        await page.keyboard.type("Check this figure");
        await page.keyboard.press("Control+Enter");
        await page.waitForTimeout(300);
        const notes = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pdfAnnotations.map(a => [a.type, a.text]), id);
        assert(nativeDialogs === 0, `${nativeDialogs} browser prompt boxes opened`);
        assert(JSON.stringify(notes) === JSON.stringify([["note", "Check this figure"]]), `notes: ${JSON.stringify(notes)}`);
        await page.close();
    });

    await test("missing: a list can reveal its bullets one click at a time while presenting", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            addSlide();
            const body = state.slides[currentSlideIndex].elements.find(e => e.placeholderRole === "content");
            body.content = [{ html: "First", level: 0 }, { html: "detail", level: 1 }, { html: "Second", level: 0 }];
            delete body.textDocument;
            renderSlidesFromState();
            selectElement(body.id, "replace");
            buildPropertiesPanel();
        });
        await page.waitForTimeout(200);
        const optionShown = await page.evaluate(() => !!document.getElementById("prop-reveal-bullets"));
        await page.evaluate(() => { const box = document.getElementById("prop-reveal-bullets"); box.checked = true; box.dispatchEvent(new Event("change")); });
        await page.evaluate(() => { addSlide(); setCurrentSlideIndex(currentSlideIndex - 1); Reveal.slide(currentSlideIndex); });
        const startSlide = await page.evaluate(() => currentSlideIndex);
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(1200);
        const visible = () => page.evaluate(() => [...document.querySelectorAll(".slides section.present .ppt-bullet-row")].map(r => Number(getComputedStyle(r).opacity) > 0.5 ? 1 : 0).join(""));
        const steps = [await visible()];
        for (let i = 0; i < 2; i++) {
            await page.evaluate(() => presentationNextStep());
            await page.waitForTimeout(600);
            steps.push(await visible());
        }
        await page.evaluate(() => presentationPrevStep());
        await page.waitForTimeout(300);
        steps.push(await visible());
        await page.evaluate(() => { presentationNextStep(); presentationNextStep(); });
        await page.waitForTimeout(800);
        const advanced = await page.evaluate(() => currentSlideIndex);
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(800);
        const editorRows = await page.evaluate(() => [...document.querySelectorAll(".slides .ppt-bullet-row")].every(r => Number(getComputedStyle(r).opacity) > 0.5));
        assert(optionShown, "no 'Reveal bullets one by one' option for a list");
        assert(JSON.stringify(steps) === JSON.stringify(["000", "110", "111", "110"]), `bullets shown per step: ${steps.join(" → ")}`);
        assert(advanced === startSlide + 1, `the slide did not advance after the last bullet (${startSlide} → ${advanced})`);
        assert(editorRows, "bullets stay hidden in the editor after presenting");
        await page.close();
    });

    await test("missing: hovering an animation in the picker previews it", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); insertShapeFromPicker("rectangle"); openAnimationPresetSelector(state.selectedIds[0]); });
        await page.waitForTimeout(300);
        const card = page.locator('.preset-card[data-preset-id="slideInUp"]');
        await card.hover();
        await page.waitForTimeout(200);
        const playing = await page.evaluate(() => {
            const box = document.querySelector('.preset-card[data-preset-id="slideInUp"] .preset-preview-box');
            const anim = box.getAnimations()[0];
            const frames = anim?.effect?.getKeyframes() || [];
            return { count: box.getAnimations().length, from: frames[0]?.opacity, to: frames.at(-1)?.opacity, moves: /translate\(0px, 18px\)/.test(frames[0]?.transform || "") };
        });
        await page.mouse.move(5, 5);
        await page.waitForTimeout(200);
        const stopped = await page.evaluate(() => document.querySelector('.preset-card[data-preset-id="slideInUp"] .preset-preview-box').getAnimations().length);
        await page.evaluate(() => closeAnimationPresetSelector());
        assert(playing.count === 1 && Number(playing.from) === 0 && Number(playing.to) === 1 && playing.moves, `preview of Slide In Up: ${JSON.stringify(playing)}`);
        assert(stopped === 0, "the preview keeps playing after the pointer leaves");
        await page.close();
    });

    await test("missing: tidying a slide says what it did and how, and offers Undo", async () => {
        const { page } = await openFreshEditor(context);
        await page.route("**/api/slides/cleanup/", route => route.abort());
        const r = await page.evaluate(async () => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements.push({ id: `el_tidy_${Date.now()}`, type: "shape", shapeType: "rectangle", x: 433, y: 203, width: "150px", height: "150px", styles: {} });
            renderSlidesFromState();
            const before = JSON.stringify(slide.elements.map(e => [e.x, e.y]));
            state.selectedIds = [];
            await aiCleanUpSlide();
            const toast = document.getElementById("sf-cleanup-summary");
            const text = toast?.textContent || "";
            toast?.querySelector("button")?.click();
            await new Promise(res => setTimeout(res, 200));
            const after = JSON.stringify(state.slides[currentSlideIndex].elements.map(e => [e.x, e.y]));
            return { text, restored: before === after, title: document.querySelector('button[onclick="aiCleanUpSlide()"]').getAttribute("aria-label") };
        });
        assert(/Tidied \d+ object/.test(r.text) && /layout rules/.test(r.text) && /Undo/.test(r.text), `summary: ${JSON.stringify(r.text)}`);
        assert(r.restored, "Undo in the summary did not restore the slide");
        assert(!/AI/.test(r.title), `button still called ${r.title}`);
        await page.close();
    });

    await test("missing: the quick-actions panel names what each button does (none claims to generate)", async () => {
        const { page } = await openFreshEditor(context);
        const labels = await page.evaluate(() => [...document.querySelectorAll(".ai-dock-actions button")].map(b => [b.textContent.trim(), b.getAttribute("onclick")]));
        const expect = { "openCommandPalette()": /command/i, "openEquationModal()": /equation/i, "openMermaidDialog()": /flowchart/i, "aiCleanUpSlide()": /tidy/i };
        labels.forEach(([text, action]) => {
            assert(!/generate|explain/i.test(text), `"${text}" promises something it does not do`);
            if (expect[action]) assert(expect[action].test(text), `"${text}" does not say what ${action} does`);
        });
        assert(labels.length === 4, `buttons: ${JSON.stringify(labels)}`);
        await page.close();
    });

    await test("presentation ink: drawing follows the slide, survives resizing, and stays separate from the laser and other slides", async () => {
        const { page, errors } = await openFreshEditor(context);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-ink-"));
        const viewer = await context.newPage();
        viewer.on("pageerror", error => errors.push(error.message));

        async function exercise(show) {
            const board = show.locator("canvas.presentation-chalkboard");
            const laser = show.locator(".presentation-laser");
            const stage = show.locator("#slides-container");
            const hasInk = (fraction = 0.5) => board.evaluate((c, f) => {
                const x = Math.round(c.width * 0.04), y = Math.round(c.height * f);
                return !!c.getContext("2d").getImageData(x - 2, y - 2, 5, 5).data.some(v => v);
            }, fraction);
            const rect = await stage.boundingBox();
            const x = Math.round(rect.x + rect.width * 0.04), y = Math.round(rect.y + rect.height / 2);
            await show.mouse.move(x, y);
            await show.keyboard.press("l");
            const dot = await laser.boundingBox();
            assert(Math.abs(dot.x + dot.width / 2 - x) < 1 && Math.abs(dot.y + dot.height / 2 - y) < 1, "laser starts off target");
            assert(await laser.evaluate(el => getComputedStyle(el).opacity === "1"), "laser invisible");
            await show.mouse.move(1, 1);
            assert(await laser.evaluate(el => getComputedStyle(el).opacity === "0"), "laser follows pointer off slide");
            await show.keyboard.press("b");
            await show.mouse.move(x, y);
            assert(await laser.evaluate(el => getComputedStyle(el).opacity === "0"), "laser still on with chalk");
            const canvas = await board.boundingBox();
            assert(Object.keys(rect).every(key => Math.abs(rect[key] - canvas[key]) < 1), "chalkboard does not cover slide");
            await show.locator("[data-ink-width]").selectOption("9");
            await show.mouse.down();
            await show.mouse.move(x + 120, y, { steps: 6 });
            await show.mouse.up();
            assert(await hasInk(), "stroke near slide edge was lost");
            const secondY = Math.round(rect.y + rect.height * 0.7);
            await show.mouse.click(x, secondY);
            await show.locator("[data-ink-eraser]").click();
            await show.mouse.move(x + 60, y - 30);
            await show.mouse.down();
            await show.mouse.move(x + 60, y + 30);
            await show.mouse.up();
            assert(!(await hasInk()) && await hasInk(0.7), "eraser should remove just the crossed stroke");
            await show.locator("[data-ink-undo]").click();
            assert(await hasInk(), "undo did not restore the erased stroke");
            await show.keyboard.press("e");
            await show.keyboard.press("x");
            assert(!(await hasInk()) && !(await hasInk(0.7)), "clear left marks");
            await show.keyboard.press("Control+z");
            assert(await hasInk() && await hasInk(0.7), "undo did not restore the cleared strokes");
            await show.keyboard.press("Control+z");
            assert(await hasInk() && !(await hasInk(0.7)), "undo order changed after erasing");
            await show.keyboard.press("l");
            assert(await board.isVisible() && await hasInk(), "switching tools hid the ink");
            const cdp = await context.newCDPSession(show);
            await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
            const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
            await touch("touchStart", [{ x: x + 270, y }]);
            await touch("touchMove", [{ x: x + 40, y }]);
            await touch("touchEnd", []);
            assert(await hasInk(), "pointing with a finger changed slides");
            assert(await laser.evaluate(el => getComputedStyle(el).opacity === "0"), "laser stayed visible after touch");
            await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
            await cdp.detach();
            await show.keyboard.press("ArrowRight");
            assert(!(await hasInk()), "ink crossed to the next slide");
            if (show === page) {
                await show.keyboard.press("s");
                assert(!await page.evaluate(() => state.slides[1].whiteboardElements?.length), "saved onto wrong slide");
            }
            await show.keyboard.press("ArrowLeft");
            assert(await hasInk(), "returning lost the ink");
            if (show === page && await page.evaluate(() => !!document.fullscreenElement)) {
                await page.keyboard.press("f");
                await page.waitForFunction(() => !document.fullscreenElement);
            }
            await show.setViewportSize({ width: 1110, height: 620 });
            await show.waitForFunction(w => Math.abs(document.getElementById("slides-container").getBoundingClientRect().width - w) > 1, rect.width);
            assert(await hasInk(), "resize lost the ink");
            await show.keyboard.press("Control+z");
            assert(!(await hasInk()), "undo left the stroke behind");
            await show.keyboard.press("b");
            const resized = await stage.boundingBox();
            await show.mouse.click(resized.x + resized.width * 0.04, resized.y + resized.height / 2);
            assert(await hasInk(), "a tap should draw a dot");
            // The width that is already set, chosen again: the list must not keep the arrow keys.
            const active = () => show.evaluate(() => [...document.querySelectorAll("#slides-container .presentation-slide")].findIndex(el => el.classList.contains("present") || el.classList.contains("is-active")));
            const widths = show.locator("[data-ink-width]");
            const width = await widths.inputValue(), at = await active();
            await widths.click();
            await show.keyboard.press("Enter");
            await show.keyboard.press("ArrowRight");
            await show.waitForTimeout(300);
            assert(await widths.inputValue() === width && await active() === at + 1, "a key after choosing the same width was lost");
            await show.keyboard.press("ArrowLeft");
            await show.waitForTimeout(300);
        }

        try {
            await page.setViewportSize({ width: 960, height: 840 });
            await page.evaluate(async () => {
                state.slides = ["ink-a", "ink-b"].map(id => ({ ...state.slides[0], id, elements: [] }));
                renderSlidesFromState();
                await togglePlayMode();
            });
            await page.waitForFunction(() => document.querySelector("#ink-a.present") && !_playModeEntering);
            await exercise(page);
            await page.mouse.click(260, 320, { button: "right" });
            await page.locator("#present-context-save-btn").click();
            const saved = await page.evaluate(() => state.slides[0].whiteboardElements?.[0]);
            assert(await page.evaluate(() => state.slides[0].whiteboardElements.length === 1), "right-click drew a dot");
            assert(saved?.geometry.points.length === 2 && saved.style.strokeWidth === 9, "saved dot missing or width changed");
            assert(await page.locator("#ink-a .whiteboard-slide-layer path").count() === 1, "saving hid the stroke");
            await page.evaluate(() => { setPresentationFreezeAnnotations(true); setPresentationSpotlightActive(true); });
            await page.evaluate(() => togglePlayMode());
            assert(!await page.locator(".presentation-spotlight-active, .is-frozen.presentation-chalkboard").count(), "tools leaked into editor");

            const files = await page.evaluate(async () => {
                const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
                const out = {};
                for (const [name, file] of Object.entries(zip.files)) if (!file.dir) out[name] = await file.async("base64");
                return out;
            });
            for (const [name, data] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
                fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
            }
            await viewer.setViewportSize({ width: 960, height: 840 });
            await viewer.goto("file://" + path.join(dir, "index.html"));
            assert(await viewer.evaluate(() => document.querySelector("#ink-a .whiteboard-slide-layer")?.naturalWidth > 0), "saved ink missing in Web export");
            await exercise(viewer);
            assert(!errors.length, errors.join("; "));
        } finally {
            await viewer.close();
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("whiteboard drawings and saved ink: deleted ones stay away, ink outlives the whiteboard, and exports have both", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.evaluate(() => { state.slides[0].elements = []; state.slides[0].whiteboardElements = []; renderSlidesFromState(); });
        const draw = async (...heights) => {
            await page.evaluate(() => toggleWhiteboardMode());
            await page.waitForTimeout(500);
            await page.evaluate(() => setWhiteboardTool("pen"));
            const box = await page.locator("#slides-container section.present").boundingBox();
            for (const height of heights) {
                const y = box.y + box.height * height;
                await page.mouse.move(box.x + box.width * 0.3, y);
                await page.mouse.down();
                await page.mouse.move(box.x + box.width * 0.6, y + 10, { steps: 8 });
                await page.mouse.up();
                await page.waitForTimeout(250);
            }
            await page.evaluate(() => exitWhiteboardMode());
            await page.waitForTimeout(500);
        };
        const now = () => page.evaluate(() => ({
            objects: state.slides[0].elements.length,
            ink: document.querySelectorAll("#slides-container .whiteboard-slide-layer path").length,
            svg: (window.compileSlideForgeRenderScene().slides[0].layers[0].nodes.find(node => node.type === "annotationLayer")?.annotations || []).length,
        }));
        const remove = async () => {
            await page.evaluate(() => { selectElement(state.slides[0].elements[0].id); deleteSelectedElements(); });
            await page.waitForTimeout(200);
        };
        const same = (got, want, what) => assert(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}`);
        await draw(0.4, 0.6);
        same(await now(), { objects: 2, ink: 0, svg: 2 }, "two drawings");
        await remove();
        same(await now(), { objects: 1, ink: 0, svg: 1 }, "one of two deleted");

        // Ink from a show; a 1000 Hz pen sends 16 samples a frame.
        const points = await page.evaluate(async () => {
            await togglePlayMode();
            setPresentationChalkActive(true);
            const board = document.getElementById("presentation-chalkboard");
            board.setPointerCapture = () => {};
            const box = board.getBoundingClientRect();
            const at = i => ({ pointerId: 1, isPrimary: true, button: 0, clientX: box.x + box.width * (0.2 + 0.4 * i / 4800), clientY: box.y + box.height * 0.8, bubbles: true });
            board.dispatchEvent(new PointerEvent("pointerdown", at(0)));
            for (let i = 0; i < 4800; i += 16) {
                const coalescedEvents = Array.from({ length: 16 }, (_, k) => new PointerEvent("pointermove", at(i + k + 1)));
                board.dispatchEvent(new PointerEvent("pointermove", { ...at(i + 16), coalescedEvents }));
            }
            board.dispatchEvent(new PointerEvent("pointerup", at(4800)));
            savePresentationAnnotationsToSlide();
            const saved = state.slides[0].whiteboardElements.at(-1).geometry.points;
            await togglePlayMode();
            return { count: saved.length, from: saved[0].x, to: saved.at(-1).x, width: getPresentationPageSetupConfig().width };
        });
        assert(points.count > 50 && points.count < 300, `points saved for a straight line: ${points.count}`);
        assert(Math.abs(points.from - points.width * 0.2) < 1 && Math.abs(points.to - points.width * 0.6) < 1, `the ends of the stroke: ${JSON.stringify(points)}`);
        await page.waitForTimeout(500);
        same(await now(), { objects: 1, ink: 1, svg: 2 }, "ink next to a drawing");

        // The web viewer and PowerPoint get the drawing as a picture, and the web viewer the ink too.
        const web = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const html = await zip.file("index.html").async("string");
            const deck = { slides: JSON.parse(JSON.stringify(state.slides)) };
            window.replaceWhiteboardsWithPictures(deck);
            const picture = new Image();
            picture.src = deck.slides[0].elements[0].content;
            await picture.decode();
            const canvas = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height });
            const ctx = canvas.getContext("2d");
            ctx.drawImage(picture, 0, 0);
            return {
                type: deck.slides[0].elements[0].type,
                drawn: ctx.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value),
                ink: html.includes("savedInk"),
                left: /"type":\s*"whiteboard"/.test(html),
            };
        });
        same(web, { type: "image", drawn: true, ink: true, left: false }, "exported");

        // Opening the whiteboard again takes the ink in as a drawing; deleting the last drawing leaves nothing behind.
        await draw(0.2);
        same(await now(), { objects: 3, ink: 0, svg: 3 }, "ink lost on opening the whiteboard");
        for (let i = 0; i < 3; i++) await remove();
        same(await now(), { objects: 0, ink: 0, svg: 0 }, "all deleted");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("missing: during a show, moving the pointer brings up the presentation menu button; it fades when still", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(1200);
        await page.mouse.move(600, 400);
        await page.mouse.move(640, 420);
        await page.waitForTimeout(400);
        const shown = await page.evaluate(() => { const b = document.getElementById("present-menu-toggle"); const r = b.getBoundingClientRect(); return { w: r.width, op: getComputedStyle(b.closest(".presentation-menu-shell")).opacity }; });
        await page.locator("#present-menu-toggle").click();
        await page.waitForTimeout(200);
        const items = await page.evaluate(() => [...document.querySelectorAll("#present-menu:not(.hidden) .presentation-menu-item span")].map(n => n.textContent));
        await page.locator("#present-menu-toggle").click();
        await page.waitForTimeout(3000);
        const later = await page.evaluate(() => getComputedStyle(document.querySelector(".presentation-menu-shell")).opacity);
        await page.evaluate(() => { if (document.body.classList.contains("play-mode-active")) togglePlayMode(); });
        assert(shown.w > 20 && Number(shown.op) > 0.9, `menu button while the pointer moves: ${JSON.stringify(shown)}`);
        assert(items.some(t => /Exit/.test(t)), `menu items: ${items.join(", ")}`);
        assert(Number(later) < 0.1, `menu button still showing after the pointer stopped (opacity ${later})`);
        await page.close();
    });

    await test("missing: shapes hold text: typed on double-click, styled in Properties, kept in SVG and PowerPoint export", async () => {
        const { page } = await openFreshEditor(context);
        let sent = null;
        await page.route("**/api/presentations/export/pptx/", route => {
            sent = JSON.parse(route.request().postData() || "{}");
            route.fulfill({ status: 500, body: "{}" });
        });
        const center = await page.evaluate(() => {
            addSlide();
            insertShapeFromPicker("rectangle");
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === state.selectedIds[0]);
            el.width = "300px"; el.height = "150px"; el.styles.backgroundColor = "#1d4ed8";
            renderSlidesFromState();
            const n = [...document.querySelectorAll(`[id="${el.id}"]`)].find(x => !x.closest("#slide-previews"));
            const r = n.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        });
        await page.mouse.dblclick(center[0], center[1]);
        await page.waitForTimeout(200);
        await page.keyboard.type("Native state");
        await page.mouse.click(1350, 650);
        await page.waitForTimeout(400);
        const typed = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.shapeText);
            const n = el && [...document.querySelectorAll(`[id="${el.id}"]`)].find(x => !x.closest("#slide-previews"));
            const t = n?.querySelector(".sf-shape-text");
            const box = n?.getBoundingClientRect(), tb = t?.querySelector(".sf-shape-text__content")?.getBoundingClientRect();
            return { id: el?.id, text: el?.shapeText, color: t && getComputedStyle(t).color, inside: !!(box && tb && tb.left >= box.left && tb.right <= box.right && tb.top >= box.top && tb.bottom <= box.bottom) };
        });
        assert(typed.text === "Native state", `typed text: ${JSON.stringify(typed)}`);
        assert(typed.color === "rgb(255, 255, 255)" && typed.inside, `shape text on a dark fill: ${JSON.stringify(typed)}`);
        await page.evaluate(id => { selectElement(id, "replace"); if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); buildPropertiesPanel(); }, typed.id);
        await page.waitForTimeout(300);
        await page.evaluate(() => { const t = document.querySelector('.properties-tab[data-properties-tab="content"]'); t?.click(); });
        await page.waitForTimeout(200);
        await page.fill("#prop-shape-text-size", "32");
        await page.press("#prop-shape-text-size", "Enter");
        await page.waitForTimeout(250);
        await page.locator('#prop-shape-text-valign button[data-value="bottom"]').click();
        await page.waitForTimeout(250);
        const styled = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return el.shapeTextStyle;
        }, typed.id);
        assert(styled?.fontSize === "32px" && styled?.verticalAlign === "bottom", `panel styling: ${JSON.stringify(styled)}`);
        const svg = await page.evaluate(async () => {
            const scene = compileSlideForgeRenderScene({ profile: "publication" });
            const { SvgRenderer } = await import("./js/rendering/renderers/SvgRenderer.js");
            return SvgRenderer.renderSlide(scene.slides[currentSlideIndex], scene);
        });
        assert(/<tspan[^>]*>Native state<\/tspan>/.test(svg), "SVG export lacks the shape text");
        await page.evaluate(() => exportPPTX());
        await page.waitForTimeout(800);
        const shape = sent?.state?.slides?.flatMap(s => s.elements).find(e => e.shapeText === "Native state");
        assert(shape?.shapeTextStyle?.color === "#ffffff" && shape.shapeTextStyle.fontSize === "32px", `PowerPoint request: ${JSON.stringify(shape?.shapeTextStyle)}`);
        await page.close();
    });

    await test("review: the exported HTML viewer shows a 16:9 deck whole, not cut to a 4:3 frame", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const JSZip = require("jszip");
        const pageSize = await page.evaluate(() => {
            const slide = state.slides[0];
            const title = slide.elements.find(e => e.placeholder === "Click to add title");
            title.content = "A wide title that runs right across the slide";
            delete title.textDocument;
            renderSlidesFromState();
            return getPresentationPageSetupConfig();
        });
        assert(pageSize.width === 1280 && pageSize.height === 720, `setup: new deck is ${JSON.stringify(pageSize)}`);
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 240000 }), page.evaluate(() => exportZip())]);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-"));
        const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
        await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(async f => {
            const target = path.join(dir, f.name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, await f.async("nodebuffer"));
        }));
        const viewer = await context.newPage();
        await viewer.setViewportSize({ width: 1440, height: 900 });
        await viewer.goto("file://" + path.join(dir, "index.html"));
        await viewer.waitForTimeout(2000);
        const frame = await viewer.evaluate(() => {
            const width = getComputedStyle(document.documentElement).getPropertyValue("--slide-width").trim();
            const height = getComputedStyle(document.documentElement).getPropertyValue("--slide-height").trim();
            const r = document.getElementById("slides-container").getBoundingClientRect();
            return { width, height, ratio: r.width / r.height };
        });
        assert(frame.width === "1280px" && frame.height === "720px", `viewer slide size: ${JSON.stringify(frame)}`);
        assert(Math.abs(frame.ratio - 16 / 9) < 0.02, `viewer frame ratio ${frame.ratio.toFixed(3)}, want 16:9`);
        await viewer.close();
        await page.close();
    });

    await test("style: round 3: readable chart text, clear equation preview, true fill swatch, theme in the palette, chart toolbar, thumbnail menu", async () => {
        const { page } = await openFreshEditor(context);
        // Chart text big enough to read when projected.
        const chartId = await page.evaluate(() => { addSlide(); addChart("bar"); return state.selectedIds[0]; });
        const font = await page.evaluate(id => buildChartJsConfig(state.slides[currentSlideIndex].elements.find(e => e.id === id)).options.scales.x.ticks.font.size, chartId);
        assert(font >= 16, `new chart text is ${font}px`);
        // A selected chart offers "Edit data".
        await page.evaluate(id => { selectElement(id, "replace"); updateFloatingToolbars(); }, chartId);
        await page.locator("#floating-chart-toolbar").waitFor({ state: "visible", timeout: 3000 });
        await page.locator("#floating-chart-edit-data").click();
        await page.locator(".chart-editor-grid").waitFor({ state: "visible", timeout: 3000 });
        // "Edit data" puts the caret in the first label (on the next frame).
        await page.waitForFunction(() => document.activeElement?.matches?.(".chart-editor-grid .chart-row-label"), null, { timeout: 3000 });
        // A see-through fill shows its colour in the swatch, not black.
        const swatch = await page.evaluate(() => _normalizeColorForInput("rgba(255, 255, 255, 0.06)", "#000000"));
        assert(swatch === "#ffffff", `swatch for a white tint: ${swatch}`);
        // The equation dialog's preview is drawn in the preview's dark ink at full size.
        await page.evaluate(() => openEquationModal());
        const field = page.locator("#equation-input");
        await field.fill("E = mc^2");
        await page.waitForFunction(() => document.querySelector(".equation-preview .katex"), null, { timeout: 10000 });
        const preview = await page.evaluate(() => { const k = document.querySelector(".equation-preview .katex"); return k && { color: getComputedStyle(k).color, size: parseFloat(getComputedStyle(k).fontSize) }; });
        assert(preview && preview.color !== "rgb(148, 163, 184)" && preview.size > 16, `equation preview: ${JSON.stringify(preview)}`);
        await page.keyboard.press("Escape");
        await page.evaluate(() => (typeof closeEquationModal === "function" ? closeEquationModal() : document.querySelector("#equation-modal [data-close], #equation-modal .equation-secondary-action")?.click()));
        // The command palette finds the themes and slide sizes.
        await page.keyboard.press("Escape");
        await page.mouse.click(5, 500);
        await page.keyboard.press("Control+k");
        await page.keyboard.type("theme sage");
        await page.waitForTimeout(200);
        const found = await page.evaluate(() => commandPaletteResults.map(c => c.title));
        assert(found.includes("Theme: Sage Calm"), `palette for "theme sage": ${JSON.stringify(found)}`);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        assert(await page.evaluate(() => state.presentationTheme) === "sage", "the palette's theme command did not change the theme");
        await page.keyboard.press("Control+k");
        await page.keyboard.type("slide size");
        await page.waitForTimeout(200);
        const sizes = await page.evaluate(() => commandPaletteResults.map(c => c.title));
        assert(sizes.includes("Slide Size: Classic 4:3") && sizes.includes("Slide Size: Talk 16:9"), `palette for "slide size": ${JSON.stringify(sizes)}`);
        await page.keyboard.press("Escape");
        // Right-clicking a thumbnail opens the slide commands; Move down moves it.
        const before = await page.evaluate(() => state.slides.map(s => s.id));
        await page.locator("#slide-previews > *").nth(0).click({ button: "right" });
        await page.locator("#slide-preview-menu").waitFor({ state: "visible", timeout: 3000 });
        const labels = await page.locator("#slide-preview-menu button").allInnerTexts();
        assert(JSON.stringify(labels.map(l => l.trim())) === JSON.stringify(["New slide after", "Duplicate", "Move up", "Move down", "Move to slide…", "Hide slide when presenting", "Delete"]), `menu: ${JSON.stringify(labels)}`);
        await page.locator("#slide-preview-menu button", { hasText: "Move down" }).click();
        const after = await page.evaluate(() => state.slides.map(s => s.id));
        assert(after[0] === before[1] && after[1] === before[0] && !(await page.locator("#slide-preview-menu").count()), `after Move down: ${JSON.stringify({ before, after })}`);
        await page.close();
    });

    await test("themes: preset slides show the theme's own background and colours; no corner badge or hard-edged bands", async () => {
        const { page } = await openFreshEditor(context);
        const problems = await page.evaluate(() => {
            const out = [];
            const rainbow = ["#0F766E", "#B45309", "#7C3AED", "#BE185D", "#0369A1", "#5EEAD4", "#FBBF24", "#C4B5FD", "#FDA4AF", "#93C5FD"];
            for (const [id, theme] of Object.entries(PRESENTATION_THEMES)) {
                // Every theme accent is made from the theme's own two accents.
                const p = _modernPalette(theme);
                if (p.accents.some(c => rainbow.includes(String(c).toUpperCase()) && ![p.a, p.a2].map(x => String(x).toUpperCase()).includes(String(c).toUpperCase()))) out.push(`${id}: fixed accents ${p.accents}`);
                // The title master has no rounded-square-and-dot badge in the corner.
                const badge = buildMasterSlideElements({ masterId: "title", elements: [] }, 0, theme).filter(el => el.type === "shape" && parseFloat(el.width) < 120 && parseFloat(el.height) > 30);
                if (badge.length) out.push(`${id}: corner badge`);
                // Decorative bands fade out (soft glows); only Retro Pop keeps a hard band, on purpose.
                const bg = theme.cssVars["--slide-bg"];
                if (id !== "retroPop" && /rgba\([^)]*\)\s+0\s+\d+%\s*,\s*transparent\s+\d+%/.test(bg)) out.push(`${id}: hard-edged band`);
            }
            // A preset slide shows the slide's theme background through its backdrop.
            changePresentationTheme("chalkboard");
            insertPresetSlide("cards-grid");
            renderSlidesFromState();
            const backdrop = state.slides[currentSlideIndex].elements.find(e => e.presetBackground);
            const node = backdrop && [...document.querySelectorAll(`[id="${backdrop.id}"]`)].find(n => !n.closest("#slide-previews"));
            const fill = node && getComputedStyle(node);
            if (fill && (fill.backgroundColor !== "rgba(0, 0, 0, 0)" || fill.backgroundImage !== "none")) out.push(`preset backdrop painted: ${fill.backgroundColor} ${fill.backgroundImage}`);
            return out;
        });
        assert(!problems.length, problems.join("; "));
        await page.close();
    });

    await test("review: after a theme change, preset slides (also edited ones) take the new background and their text stays readable", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            changePresentationTheme("graphite");
            insertPresetSlide("talk-key-message");
            insertPresetSlide("lecture-concept");
            // An edited preset slide: one more text box, so it can no longer be rebuilt from its preset.
            const edited = state.slides[currentSlideIndex];
            edited.elements.push({ id: generateId("el"), type: "text", x: 80, y: 600, width: "300px", height: "40px", content: "My note", styles: { color: getPresentationTheme().defaultTextColor, fontSize: "18px", zIndex: 90 } });
            renderSlidesFromState();
            changePresentationTheme("sage");
            renderSlidesFromState();
            const sage = getPresentationTheme("sage");
            const palette = _modernPalette(sage);
            const lum = c => {
                const m = String(c).match(/[\d.]+/g).map(Number);
                const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
                return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]);
            };
            const toRgb = hex => { const h = hex.replace("#", ""); return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`; };
            return state.slides.map((slide, index) => {
                const bg = slide.elements.find(e => e.presetBackground);
                const root = document.querySelector(`#slides-container .presentation-slide[data-slide-index="${index}"]`);
                const title = [...root.querySelectorAll(".text-element-content")].find(n => /One Slide|Core Concept|Slide Title|Click to add title/.test(n.innerText || n.dataset.placeholder || ""));
                const footer = slide.elements.find(e => e.footerRole && e.type === "text");
                const titleColor = title && getComputedStyle(title).color;
                const canvas = toRgb(palette.canvas);
                const contrast = titleColor ? (Math.max(lum(titleColor), lum(canvas)) + 0.05) / (Math.min(lum(titleColor), lum(canvas)) + 0.05) : null;
                // The preset's backdrop is see-through and the slide paints the new theme's gradient (its base colour #FCFCF4).
                const slideBg = getComputedStyle(root).backgroundImage;
                return { layout: slide.layoutId, bgColor: bg?.styles.backgroundColor, bgOk: (!bg || (bg.styles.backgroundColor === "transparent" && !bg.styles.background)) && slideBg.includes("252, 252, 244"), slideBg: slideBg.slice(0, 80), contrast: contrast && Math.round(contrast * 10) / 10, footer: footer?.styles?.color };
            });
        });
        result.forEach(slide => {
            assert(slide.bgOk, `${slide.layout}: backdrop ${slide.bgColor}, slide background ${slide.slideBg} after the theme change`);
            assert(slide.contrast === null || slide.contrast >= 4.5, `${slide.layout}: title contrast ${slide.contrast} on the new background`);
        });
        assert(result.some(s => s.layout === "lecture-concept") && result.some(s => s.layout === "talk-key-message"), JSON.stringify(result));
        await page.close();
    });

    await test("review: a list with bullet-by-bullet reveal and a fade comes in with its first bullet, then a bullet per click", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            const body = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add text");
            body.content = [{ text: "First point", level: 0 }, { text: "Detail of first", level: 1 }, { text: "Second point", level: 0 }, { text: "Third point", level: 0 }];
            delete body.textDocument;
            body.revealBullets = true;
            renderSlidesFromState();
            applyAnimationPreset(body.id, "fadeIn");
            state.selectedIds = [];
            renderSlidesFromState();
            return body.id;
        });
        const visible = () => page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            const shown = el => { for (let n = el; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.5) return false; } return true; };
            return [...node.querySelectorAll(".ppt-bullet-row")].map(r => (shown(r) ? "1" : "0")).join("");
        }, id);
        await page.locator("#btn-present").click();
        await page.waitForTimeout(1500);
        const seq = [await visible()];
        for (let k = 0; k < 3; k++) { await page.keyboard.press("ArrowRight"); await page.waitForTimeout(900); seq.push(await visible()); }
        await page.keyboard.press("ArrowLeft");
        await page.waitForTimeout(500);
        seq.push(await visible());
        await page.keyboard.press("Escape");
        await page.waitForTimeout(800);
        assert(JSON.stringify(seq) === JSON.stringify(["0000", "1100", "1110", "1111", "1110"]), `bullets shown per click: ${JSON.stringify(seq)}`);
        await page.close();
    });

    await test("qa: slide size 16:9 -> 4:3 -> 16:9 gives the same layout; an object moved in between keeps its move", async () => {
        const { page } = await openFreshEditor(context);
        // The chart narrowed as it used to be: a new one fills the content area and leaves the table no room.
        await page.evaluate(() => { addSlide(); addChart("bar"); state.slides[currentSlideIndex].elements.find(e => e.type === "chart").width = "736px"; addElement("table"); state.selectedIds = []; renderSlidesFromState(); });
        await page.waitForTimeout(500);
        const geo = () => page.evaluate(() => state.slides.flatMap((s, i) => s.elements.map(e => `s${i + 1} ${e.type}${e.footerRole ? ":" + e.footerRole : ""} ${[Math.round(e.x), Math.round(e.y), Math.round(parseFloat(e.width)), Math.round(parseFloat(e.height)) || 0].join(",")}`)));
        const before = await geo();
        await page.evaluate(() => applyPresentationPageSetup("standard-4-3"));
        await page.waitForTimeout(600);
        const narrow = await geo();
        await page.evaluate(() => applyPresentationPageSetup("talk-16-9"));
        await page.waitForTimeout(600);
        const after = await geo();
        assert(JSON.stringify(narrow) !== JSON.stringify(before), "setup: 4:3 did not change the layout");
        const moved = before.filter((line, i) => line !== after[i]).map((line, i) => `${line} -> ${after[before.indexOf(line)]}`);
        assert(!moved.length, `objects not back in place: ${JSON.stringify(moved.slice(0, 4))}`);
        // An object the user moves at 4:3 is scaled from where they put it, not put back.
        const chartX = await page.evaluate(async () => {
            applyPresentationPageSetup("standard-4-3");
            await new Promise(r => setTimeout(r, 300));
            const chart = state.slides[1].elements.find(e => e.type === "chart");
            chart.x += 150;
            renderSlidesFromState();
            const at43 = chart.x;
            applyPresentationPageSetup("talk-16-9");
            await new Promise(r => setTimeout(r, 300));
            return { at43, back: state.slides[1].elements.find(e => e.type === "chart").x };
        });
        const original = Number(before.find(line => line.startsWith("s2 chart")).split(" ")[2].split(",")[0]);
        assert(chartX.back > original + 100, `moved chart was put back: ${JSON.stringify({ original, ...chartX })}`);
        await page.close();
    });

    await test("qa2: timeline: a click opens an animation's settings, playback shows its time, Stop restores the slide, slides are followed", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const s = state.slides[currentSlideIndex];
            s.elements = s.elements.filter(e => e.placeholder !== "Click to add text");
            const mk = x => { insertShapeFromPicker("rectangle"); const el = s.elements.find(e => e.id === state.selectedIds[0]); Object.assign(el, { x, y: 300, width: "160px", height: "100px" }); return el.id; };
            const a = mk(200), c = mk(600);
            renderSlidesFromState();
            applyAnimationPreset(a, "fadeIn");
            applyAnimationPreset(c, "slideInUp");
            state.selectedIds = [];
            renderSlidesFromState();
            return { a, c };
        });
        await clickTool(page, "#toggle-timeline-editor");
        await page.waitForTimeout(500);
        // A plain click: the inspector opens and no undo step is taken.
        const depth = await page.evaluate(() => undoStack.length);
        const bb = await page.locator(".animation-block").nth(1).boundingBox();
        await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
        await page.waitForTimeout(300);
        const clicked = await page.evaluate(() => ({ delayField: !!document.getElementById("prop-anim-delay"), undo: undoStack.length }));
        assert(clicked.delayField && clicked.undo === depth, `click on a block: ${JSON.stringify({ ...clicked, before: depth })}`);
        // The inspector edits the animation.
        await page.locator("#prop-anim-delay").fill("300");
        await page.locator("#prop-anim-delay").press("Tab");
        await page.waitForTimeout(300);
        const delay = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).animation.timelines[0].animations[0].delay, ids.c);
        assert(delay === 300, `delay set in the inspector: ${delay}`);
        // Playback shows its time; Stop puts the slide back.
        await page.locator("#timeline-play").click();
        await page.waitForTimeout(400);
        const during = await page.evaluate(() => Number(document.getElementById("timeline-current-time").value));
        await page.waitForTimeout(900);
        await page.locator("#timeline-stop").click();
        await page.waitForTimeout(300);
        const after = await page.evaluate(ids => Object.values(ids).map(id => { const n = document.querySelector(`#slides-container [id="${id}"]`); return { op: getComputedStyle(n).opacity, extra: n.style.transform.replace(/^translate\([^)]*\)\s*/, "") }; }), ids);
        assert(during > 0, `time shown during playback: ${during}`);
        assert(after.every(o => o.op === "1" && !o.extra), `objects after Stop: ${JSON.stringify(after)}`);
        // Another slide: its own (empty) timeline.
        await page.locator("#slide-previews > *").first().click();
        await page.waitForTimeout(500);
        const other = await page.evaluate(() => ({ tracks: document.querySelectorAll(".timeline-track").length, text: document.getElementById("timeline-tracks-list").innerText }));
        assert(other.tracks === 0 && /No animations/.test(other.text), `timeline on a slide without animations: ${JSON.stringify(other)}`);
        await page.locator("#slide-previews > *").nth(1).click();
        await page.waitForTimeout(500);
        assert((await page.evaluate(() => document.querySelectorAll(".timeline-track").length)) === 2, "timeline did not come back for the animated slide");
        await page.close();
    });

    await test("qa2: the Rotation field turns the object, and the turn survives a drag, a nudge and a redraw", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); insertShapeFromPicker("rectangle"); return state.selectedIds[0]; });
        await page.evaluate(() => { if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); buildPropertiesPanel(); });
        await page.locator('.properties-tab[data-properties-tab="overview"]').click();
        await page.locator("#prop-geom-rot").fill("45");
        await page.locator("#prop-geom-rot").press("Enter");
        await page.waitForTimeout(300);
        const turn = () => page.evaluate(id => {
            const n = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            const m = getComputedStyle(n).transform.match(/matrix\(([^)]+)\)/);
            const [a, b] = m ? m[1].split(",").map(Number) : [1, 0];
            return Math.round((Math.atan2(b, a) * 180) / Math.PI);
        }, id);
        assert((await turn()) === 45, `drawn turn after the field: ${await turn()}`);
        const box = await page.locator(`#slides-container [id="${id}"]`).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30, { steps: 6 });
        const during = await turn();
        await page.mouse.up();
        await page.waitForTimeout(300);
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(200);
        const afterNudge = await turn();
        await page.evaluate(() => renderSlidesFromState());
        assert(during === 45 && afterNudge === 45 && (await turn()) === 45, `turn while dragging ${during}, after a nudge ${afterNudge}, after a redraw ${await turn()}`);
        await page.close();
    });

    await test("qa: rough edges: the Layout tab stays open when slides are added; Ctrl+G groups; a JSON export carries the deck's name", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        // The Properties tab.
        await page.evaluate(() => { state.selectedIds = []; renderSlidesFromState(); if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); buildPropertiesPanel(); });
        await page.locator('.properties-tab[data-properties-tab="layout"]').click();
        const tab = () => page.evaluate(() => document.querySelector('.properties-tab[aria-selected="true"]')?.dataset.propertiesTab);
        await page.locator("#properties-content button", { hasText: /^New$/ }).first().click();
        await page.waitForTimeout(600);
        const afterNew = await tab();
        await page.locator(".new-slide-btn").click();
        await page.waitForTimeout(600);
        assert(afterNew === "layout" && (await tab()) === "layout", `tab after adding slides: ${afterNew}, ${await tab()}`);
        // Selecting an object and letting go of it still returns to Base.
        await page.evaluate(() => { insertShapeFromPicker("rectangle"); });
        await page.waitForTimeout(300);
        await page.evaluate(() => { clearSelection(); buildPropertiesPanel(); });
        assert((await tab()) === "overview", `tab after deselecting an object: ${await tab()}`);
        // Ctrl+G / Ctrl+Shift+G.
        const ids = await page.evaluate(() => { const s = state.slides[currentSlideIndex]; const out = []; [[200, 250], [500, 300]].forEach(([x, y]) => { insertShapeFromPicker("rectangle"); const el = s.elements.find(e => e.id === state.selectedIds[0]); Object.assign(el, { x, y }); out.push(el.id); }); renderSlidesFromState(); setSelectedIds(out); return out; });
        const grouped = () => page.evaluate(ids => state.slides[currentSlideIndex].elements.filter(e => ids.includes(e.id)).map(e => e.groupId || null), ids);
        await page.mouse.move(700, 500);
        await page.keyboard.press("Control+g");
        await page.waitForTimeout(250);
        const g = await grouped();
        assert(g[0] && g[0] === g[1], `after Ctrl+G: ${JSON.stringify(g)}`);
        await page.keyboard.press("Control+Shift+G");
        await page.waitForTimeout(250);
        assert((await grouped()).every(v => !v), `after Ctrl+Shift+G: ${JSON.stringify(await grouped())}`);
        // JSON export.
        await page.evaluate(() => setCurrentPresentationTitle("Named deck: results"));
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.evaluate(() => exportPresentationJson())]);
        const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
        assert(exported.title === "Named deck: results" && Array.isArray(exported.slides), `exported JSON title: ${JSON.stringify(exported.title)}`);
        await page.close();
    });

    await test("qa: a picture inserted after an equation is not placed on top of it", async () => {
        const { page } = await openFreshEditor(context);
        const overlap = await page.evaluate(async () => {
            addSlide();
            addEquationElement("K_d = \\frac{[P][L]}{[PL]}");
            await new Promise(r => setTimeout(r, 300));
            const place = _getImageInsertPlacement(640, 400);
            const eq = state.slides[currentSlideIndex].elements.find(e => e.type === "equation");
            const node = [...document.querySelectorAll(`[id="${eq.id}"]`)].find(n => !n.closest("#slide-previews"));
            const a = { x: eq.x, y: eq.y, w: node.offsetWidth, h: node.offsetHeight };
            const w = Math.min(place.x + parseFloat(place.width), a.x + a.w) - Math.max(place.x, a.x);
            const h = Math.min(place.y + parseFloat(place.height), a.y + a.h) - Math.max(place.y, a.y);
            return { covered: w > 0 && h > 0 ? Math.round((100 * w * h) / (a.w * a.h)) : 0, place: [place.x, place.y, place.width, place.height], eq: a };
        });
        assert(overlap.covered === 0, `the picture covers ${overlap.covered}% of the equation: ${JSON.stringify(overlap)}`);
        await page.close();
    });

    await test("qa: PDF export draws text where the editor shows it, on a page the size of the slide", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
            title.content = "PDF offset check";
            delete title.textDocument;
            state.selectedIds = [];
            renderSlidesFromState();
        });
        await page.waitForTimeout(400);
        const result = await page.evaluate(() => withUnzoomedSlides(async () => {
            const setup = getExportPageSetup();
            const slide = getActiveExportSlideElement();
            const text = slide.querySelector(".text-element-content");
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = slide.getBoundingClientRect();
            const r = range.getBoundingClientRect();
            const restoreUi = hideExportEditorUi();
            let canvas;
            try { canvas = await captureSlideCanvas(slide, setup, 1); } finally { restoreUi(); }
            const ctx = canvas.getContext("2d");
            const x0 = Math.round(r.left - box.left), x1 = Math.round(r.right - box.left);
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const dark = y => { let n = 0; for (let x = x0; x < x1; x += 1) { const i = (y * canvas.width + x) * 4; if (data[i] + data[i + 1] + data[i + 2] < 300) n += 1; } return n; };
            const rows = [];
            const from = Math.max(0, Math.round(r.top - box.top) - 60), to = Math.min(canvas.height, Math.round(r.bottom - box.top) + 60);
            for (let y = from; y < to; y += 1) if (dark(y) > 2) rows.push(y);
            const pdf = createExportPdf(setup);
            return {
                domCentre: (r.top + r.bottom) / 2 - box.top,
                drawnCentre: rows.length ? (rows[0] + rows[rows.length - 1]) / 2 : null,
                pagePt: [Math.round(pdf.internal.pageSize.getWidth() * pdf.internal.scaleFactor), Math.round(pdf.internal.pageSize.getHeight() * pdf.internal.scaleFactor)],
                slide: [setup.width, setup.height],
            };
        }));
        assert(result.drawnCentre !== null, "no title ink found in the capture");
        assert(Math.abs(result.drawnCentre - result.domCentre) <= 5, `title drawn ${Math.round(result.drawnCentre - result.domCentre)}px off: ${JSON.stringify(result)}`);
        assert(result.pagePt[0] === Math.round(result.slide[0] * 0.75) && result.pagePt[1] === Math.round(result.slide[1] * 0.75), `PDF page ${result.pagePt} pt for a ${result.slide} px slide`);
        await page.close();
    });

    if (!FRONTEND_ONLY) {
        await test("qa: Create link makes a local link only; a public tunnel starts when the user asks for it", async () => {
            const { page } = await openFreshEditor(context);
            const posts = [];
            // The desktop app with cloudflared installed, without ever starting a real tunnel.
            await page.route("**/api/share/tunnel/", route => {
                const request = route.request();
                if (request.method() === "POST") posts.push(JSON.parse(request.postData() || "{}").action);
                const running = posts.includes("start");
                route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ available: true, installable: false, installing: false, running, url: null, error: "" }) });
            });
            await page.evaluate(async () => { await autosavePresentationNow(); });
            await page.locator("#btn-share").click();
            await page.locator('#share-modal [data-share="create"]').click();
            await page.waitForFunction(() => /\/s\/[\w-]+\/$/.test(document.getElementById("share-link-input")?.value || ""), null, { timeout: 30000 });
            await page.waitForTimeout(600);
            const desktop = await page.locator('#share-modal [data-share="tunnel-start"]').count();
            assert(!posts.includes("start"), `Create link started a tunnel by itself: ${JSON.stringify(posts)}`);
            if (desktop) {
                await page.locator('#share-modal [data-share="tunnel-start"]').click();
                await page.waitForTimeout(400);
                assert(posts.includes("start"), "the button did not start the tunnel");
            }
            await page.locator('#share-modal [data-share="stop"]').click();
            await page.waitForTimeout(400);
            await page.close();
        });
    }

    await test("qa: undoing a theme change brings back the slide background too, not only the text colours", async () => {
        const { page } = await openFreshEditor(context);
        const look = () => page.evaluate(() => {
            const slide = document.querySelector('#slides-container .presentation-slide[data-slide-index="0"]');
            return { theme: state.presentationTheme, applied: document.body.dataset.presentationTheme, bg: getComputedStyle(slide).backgroundImage.match(/rgb\([^)]*\)/g)?.slice(-1)[0] };
        });
        const before = await look();
        await page.evaluate(() => changePresentationTheme("graphite"));
        await page.waitForTimeout(300);
        const changed = await look();
        await page.mouse.click(5, 500);
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(500);
        const undone = await look();
        await page.keyboard.press("Control+y");
        await page.waitForTimeout(500);
        const redone = await look();
        assert(changed.bg !== before.bg && changed.applied === "graphite", `setup: ${JSON.stringify({ before, changed })}`);
        assert(undone.theme === before.theme && undone.applied === before.theme && undone.bg === before.bg, `after undo: ${JSON.stringify(undone)}, before ${JSON.stringify(before)}`);
        assert(redone.applied === "graphite" && redone.bg === changed.bg, `after redo: ${JSON.stringify(redone)}`);
        await page.close();
    });

    await test("review: in the shared/exported viewer a text box shows no hover frame, focus ring or text cursor", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const JSZip = require("jszip");
        await page.evaluate(() => {
            const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
            title.content = "Shared deck title";
            delete title.textDocument;
            renderSlidesFromState();
        });
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 240000 }), page.evaluate(() => exportZip())]);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-hover-"));
        const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
        await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(async f => {
            const target = path.join(dir, f.name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, await f.async("nodebuffer"));
        }));
        const viewer = await context.newPage();
        await viewer.setViewportSize({ width: 1440, height: 900 });
        await viewer.goto("file://" + path.join(dir, "index.html"));
        await viewer.waitForTimeout(1500);
        const content = viewer.locator(".presentation-slide.is-active .text-element-content", { hasText: "Shared deck title" }).first();
        const box = await content.boundingBox();
        const look = () => content.evaluate(node => {
            const host = node.closest(".canvas-element");
            const cs = getComputedStyle(host);
            return { outline: cs.outlineStyle, shadow: cs.boxShadow, cursor: getComputedStyle(node).cursor, hovered: host.matches(":hover") };
        });
        await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await viewer.waitForTimeout(250);
        const hover = await look();
        await viewer.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await viewer.waitForTimeout(250);
        const click = await look();
        await viewer.close();
        await page.close();
        for (const [name, seen] of [["hover", hover], ["click", click]]) {
            assert(seen.outline === "none" && seen.shadow === "none" && seen.cursor === "default", `${name}: ${JSON.stringify(seen)}`);
        }
        assert(hover.hovered, "setup: the text box was not under the pointer");
    });

    await test("review: the HTML viewer waits for clicks: preset click animations and bullet-by-bullet reveal", async () => {
        const { page } = await openFreshEditor(context);
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const JSZip = require("jszip");
        const ids = await page.evaluate(() => {
            const slide = state.slides[0];
            slide.elements = slide.elements.filter(e => !e.placeholder);
            addSlide();
            const s = state.slides[currentSlideIndex];
            const body = s.elements.find(e => e.placeholder === "Click to add text");
            body.content = [{ text: "First point", level: 0 }, { text: "Detail of first", level: 1 }, { text: "Second point", level: 0 }];
            delete body.textDocument;
            body.revealBullets = true;
            insertShapeFromPicker("star");
            const star = state.selectedIds[0];
            renderSlidesFromState();
            applyAnimationPreset(star, "fadeIn");
            state.selectedIds = [];
            renderSlidesFromState();
            return { body: body.id, star };
        });
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 240000 }), page.evaluate(() => exportZip())]);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-anim-"));
        const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
        await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(async f => {
            const target = path.join(dir, f.name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, await f.async("nodebuffer"));
        }));
        const viewer = await context.newPage();
        await viewer.setViewportSize({ width: 1440, height: 900 });
        await viewer.goto("file://" + path.join(dir, "index.html"));
        await viewer.waitForTimeout(1500);
        const look = () => viewer.evaluate(ids => {
            const shown = el => { for (let n = el; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.5) return false; } return true; };
            const rows = [...(document.getElementById(ids.body)?.querySelectorAll(".ppt-bullet-row") || [])].map(r => (shown(r) ? "1" : "0")).join("");
            return `${rows}|star=${shown(document.getElementById(ids.star)) ? 1 : 0}`;
        }, ids);
        await viewer.keyboard.press("ArrowRight");
        await viewer.waitForTimeout(900);
        const seq = [await look()];
        for (let k = 0; k < 3; k++) { await viewer.keyboard.press("ArrowRight"); await viewer.waitForTimeout(900); seq.push(await look()); }
        await viewer.close();
        await page.close();
        assert(JSON.stringify(seq) === JSON.stringify(["000|star=0", "110|star=0", "111|star=0", "111|star=1"]), `viewer steps: ${JSON.stringify(seq)}`);
    });

    await test("review: a bullet style set on a new slide's list survives going back into the box and changing the font", async () => {
        const { page } = await openFreshEditor(context);
        const show = async sel => {
            for (const t of ["content", "style", "base"]) {
                await page.evaluate(t => document.querySelector(`.properties-tab[data-properties-tab="${t}"]`)?.click(), t);
                await page.waitForTimeout(120);
                if (await page.locator(sel).isVisible().catch(() => false)) return;
            }
        };
        await page.evaluate(() => { if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); });
        await page.mouse.click(700, 870);
        await page.keyboard.press("Control+m");
        await page.waitForTimeout(700);
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add text")?.id);
        const box = page.locator(`#slides-container [id="${id}"] .text-element-content`);
        await box.click();
        await page.waitForTimeout(150);
        await box.click();
        await page.waitForTimeout(150);
        await page.keyboard.type("Alpha");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Beta");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Gamma");
        await page.waitForTimeout(200);
        await page.keyboard.press("Control+A");
        await page.waitForTimeout(200);
        await show("#prop-list-style");
        await page.locator("#prop-list-style").click();
        await page.waitForTimeout(200);
        await page.locator(".sf-select-menu__option", { hasText: "Star" }).first().click();
        await page.waitForTimeout(400);
        // Leave the box, go back into it, then pick a font in Properties.
        await page.mouse.click(700, 870);
        await page.waitForTimeout(300);
        await box.click();
        await page.waitForTimeout(300);
        const drawnOnReentry = await page.evaluate(id => { const n = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews")); return `${n.querySelector("[data-bullet-style]")?.dataset.bulletStyle}|editing=${n.classList.contains("editing-text")}`; }, id);
        await show("#prop-font");
        await page.locator("#prop-font").click();
        await page.locator(".sf-select-menu__option", { hasText: "Lora" }).first().click();
        await page.waitForTimeout(300);
        await page.mouse.click(700, 870);
        await page.waitForTimeout(300);
        const after = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            return { stored: el.bulletStyle, drawn: node.querySelector("[data-bullet-style]")?.dataset.bulletStyle, font: el.styles.fontFamily };
        }, id);
        assert(drawnOnReentry === "star|editing=true", `bullets drawn when editing again: ${drawnOnReentry}`);
        assert(after.stored === "star" && after.drawn === "star" && /Lora/.test(after.font), `after the font change: ${JSON.stringify(after)}`);
        await page.close();
    });

    await test("review: Properties dropdowns open an in-app list and keep focus after a choice (arrow keys keep working)", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { state.selectedIds = []; renderSlidesFromState(); if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); buildPropertiesPanel(); });
        await page.waitForTimeout(400);
        // A click opens the app's own list (the native list lagged in the desktop app).
        const prevented = await page.evaluate(() => {
            const select = document.getElementById("prop-global-theme");
            let defaultPrevented = null;
            const spy = event => { defaultPrevented = event.defaultPrevented; };
            document.addEventListener("mousedown", spy);
            const r = select.getBoundingClientRect();
            select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: r.left + 5, clientY: r.top + 5 }));
            document.removeEventListener("mousedown", spy);
            return { defaultPrevented, menu: document.querySelectorAll(".sf-select-menu__option").length };
        });
        const themeCount = await page.evaluate(() => Object.keys(PRESENTATION_THEMES).length);
        assert(prevented.defaultPrevented === true && prevented.menu === themeCount, `opening the theme dropdown: ${JSON.stringify(prevented)}`);
        await page.locator(".sf-select-menu__option", { hasText: "Horizon" }).click();
        await page.waitForTimeout(300);
        const picked = await page.evaluate(() => ({ theme: state.presentationTheme, focus: document.activeElement?.id, open: !!document.querySelector(".sf-select-menu") }));
        assert(picked.theme === "horizon" && picked.focus === "prop-global-theme" && !picked.open, `after choosing: ${JSON.stringify(picked)}`);
        // The panel rebuilds on each change; focus stays, so a second arrow press goes on from the first.
        const order = await page.evaluate(() => Object.keys(PRESENTATION_THEMES));
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(250);
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(250);
        const stepped = await page.evaluate(() => ({ theme: state.presentationTheme, focus: document.activeElement?.id }));
        assert(stepped.theme === order[order.indexOf("horizon") + 2] && stepped.focus === "prop-global-theme", `arrow keys: ${JSON.stringify(stepped)}`);
        // Escape closes the list without a change.
        await page.keyboard.press("Enter");
        await page.waitForTimeout(150);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
        const escaped = await page.evaluate(() => ({ theme: state.presentationTheme, open: !!document.querySelector(".sf-select-menu") }));
        assert(escaped.theme === stepped.theme && !escaped.open, `Escape: ${JSON.stringify(escaped)}`);
        await page.close();
    });

    await test("design gallery: theme and layout previews are reversible and use the chosen design", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true); clearSelection(); buildPropertiesPanel(); });
        await page.locator('.properties-tab[data-properties-tab="overview"]').click();
        await page.locator(".sf-theme-picker summary").click();
        await page.locator('.sf-theme-tones [data-tone="dark"]').click();
        assert(await page.locator('.sf-theme-swatch[data-theme-id="horizon"]').isVisible(), "No dark theme");
        assert(await page.locator('.sf-theme-swatch[data-theme-id="blank"]').isHidden(), "Light theme in dark filter");
        const snapshot = () => page.evaluate(() => JSON.stringify(getPersistableState()));
        const before = await snapshot();
        const dialog = page.locator(".sf-design-preview");
        await page.locator("#sf-preview-themes").click();
        assert(await dialog.locator('option[value="blank"]').count() === 0, "Theme preview dropped the dark filter");
        await dialog.getByLabel("Theme to preview").selectOption("horizon");
        await dialog.getByLabel("Sample layout").selectOption("dashboard");
        assert((await dialog.locator(".sf-design-canvas").innerText()).includes("Executive snapshot"), "Wrong sample");
        assert(await dialog.locator(".sf-design-canvas").evaluate(el => el.style.background.includes("gradient")), "Missing theme background");
        await page.keyboard.press("Escape");
        await dialog.waitFor({state: "detached"});
        assert(await snapshot() === before, "Browsing the gallery changed the project");
        await page.locator("#sf-preview-themes").click();
        await dialog.getByLabel("Theme to preview").selectOption("horizon");
        await dialog.getByText("Apply theme to deck").click();
        assert(await page.evaluate(() => state.presentationTheme === "horizon"), "Wrong theme applied");
        await page.locator('.properties-tab[data-properties-tab="layout"]').click();
        await page.locator(".sf-preset-browser-shell summary").click();
        const search = page.locator("#preset-search-input");
        await search.fill("methods paper");
        const cards = page.locator("#preset-slides-list .preset-card");
        assert(await cards.count() === 1 && (await cards.innerText()).includes("Paper Methods"), "Search stayed in recommendations");
        await search.fill("missing_layout");
        await page.locator("[data-show-all]").click();
        assert(await cards.count() === await page.evaluate(() => Object.keys(SLIDE_PRESETS).length), "Reset did not restore all layouts");
        await page.evaluate(() => {
            localStorage.setItem("slideforge_recent_presets", "null");
            rememberPresetUsage("agenda");
            rememberPresetUsage("comparison-table");
        });
        await page.selectOption("#preset-category-filter", "recent");
        const names = await cards.allInnerTexts();
        assert(names.join(",") === "Comparison Table,Agenda", "Recent order " + JSON.stringify(names));
        const slideCount = () => page.evaluate(() => state.slides.length);
        const initial = await slideCount();
        await page.locator(".sf-preset-zoom").first().click();
        assert(await dialog.locator("table td").count() === 20, "Table preview missing its cells");
        await dialog.getByLabel("Next layout").click();
        assert(await slideCount() === initial, "Preview inserted a slide");
        await dialog.getByText("Insert new slide").click();
        assert(await slideCount() === initial + 1 && await page.evaluate(() => state.slides[currentSlideIndex].layoutId === "agenda"), "Unexpected inserted layout");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("design gallery: a theme switch on slides saved with an earlier design changes colours, not the design", async () => {
        const { page, errors } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            const problems = [];
            const themed = (theme, elements, layoutId, next = "horizon") => {
                state.presentationTheme = theme;
                state.slides = [{ id: "old", layoutId, elements }];
                currentSlideIndex = 0;
                retintPresentationTheme(theme, next);
                return state.slides[0].elements;
            };
            const horizon = _professionalPalette(PRESENTATION_THEMES.horizon);
            // Secondary text in the grey each theme used before
            const greys = { editorial: "#6B7280", blueprint: "#5f7287", fieldnotes: "#6f6559", monograph: "#6b7280", sage: "#68786e", porcelain: "#6c7890",
                rosewater: "#7f6b72", buttercup: "#756c4c", tidepool: "#5f7880", lavender: "#756f8d", retroPop: "#745f76" };
            for (const [theme, color] of Object.entries(greys)) {
                const [text] = themed(theme, [{ id: "t", type: "text", content: "x", styles: { color } }]);
                if (text.styles.color !== PRESENTATION_THEMES.horizon.defaultMutedColor) problems.push(theme + " kept " + text.styles.color);
            }
            // The title page as it was: a card with two lines and a panel where the cover shapes are now.
            const sage = PRESENTATION_THEMES.sage;
            const old = _professionalPalette({ ...sage, defaultMutedColor: "#68786e" });
            const title = buildPresetSlideState("title-page", sage).elements;
            const from = title.findIndex(el => el.type === "shape" && parseFloat(el.width) > 200 && !el.presetBackground);
            const motif = [_mBox(690, 128, 232, 326, old.raised, `1px solid ${old.line}`, "12px", { boxShadow: old.shadow }),
                _bar(722, 170, 80, 6, old.a, undefined, "999px", 2), _bar(722, 204, 150, 6, old.line, undefined, "999px", 2),
                _bar(722, 236, 112, 6, old.line, undefined, "999px", 2), _bar(722, 300, 168, 118, old.subtle, undefined, "10px", 2)];
            motif.forEach((shape, i) => { title[from + i] = { ...title[from + i], ...shape }; });
            const subtitle = title.filter(el => el.type === "text")[1];
            subtitle.styles.color = old.muted;
            const after = themed("sage", title, "title-page");
            const shapes = after.slice(from, from + 5).map(el => [el.styles.backgroundColor, el.styles.borderRadius]);
            const expected = [[horizon.raised, "12px"], [horizon.a, "999px"], [horizon.line, "999px"], [horizon.line, "999px"], [horizon.subtle, "10px"]];
            if (JSON.stringify(shapes) !== JSON.stringify(expected)) problems.push("title page " + JSON.stringify(shapes));
            if (after[from].styles.border !== `1px solid ${horizon.line}` || after[from].styles.boxShadow !== horizon.shadow) problems.push("card " + JSON.stringify(after[from].styles));
            if (after.filter(el => el.type === "text")[1].styles.color !== horizon.muted) problems.push("subtitle colour");
            // Smaller text from the earlier design keeps its size.
            const metrics = buildPresetSlideState("dashboard", sage).elements;
            const value = metrics.find(el => el.type === "text" && String(el.content) === "32");
            value.styles.fontSize = "34px";
            const shown = themed("sage", metrics, "dashboard").find(el => el.id === value.id);
            if (shown.styles.fontSize !== "34px" || shown.styles.color !== horizon.aText) problems.push("metric " + JSON.stringify(shown.styles));
            // A slide with today's design looks exactly as if it had been made in the new theme.
            for (const [theme, next] of [["sage", "horizon"], ["horizon", "buttercup"], ["graphite", "retroPop"], ["blank", "graphite"]]) {
                for (const id of Object.keys(SLIDE_PRESETS)) {
                    if (id === "blank-titled") continue;
                    const switched = themed(theme, buildPresetSlideState(id, PRESENTATION_THEMES[theme]).elements, id, next);
                    const fresh = buildPresetSlideState(id, PRESENTATION_THEMES[next]).elements;
                    const sorted = styles => JSON.stringify(Object.entries(styles || {}).sort());
                    const wrong = fresh.findIndex((el, i) => sorted(el.styles) !== sorted(switched[i].styles));
                    if (wrong >= 0) problems.push(`${id} ${theme} to ${next}: ${sorted(switched[wrong].styles)} not ${sorted(fresh[wrong].styles)}`);
                }
            }
            return problems;
        });
        assert(!result.length, result.slice(0, 4).join("; ") + " (" + result.length + ")");
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("design gallery: circles in layouts stay round and centred on every slide size", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            const problems = [];
            let circles = 0;
            for (const id of Object.keys(PRESENTATION_PAGE_SETUPS)) {
                changePresentationPageSetup(id);
                const { width, height } = getPresentationPageSetupConfig();
                for (const [name, preset] of Object.entries(SLIDE_PRESETS)) {
                    const design = preset.build(getPresentationTheme()).filter(el => !el.footerRole);
                    buildPresetSlideState(name, getPresentationTheme()).elements.forEach((el, i) => {
                        const was = design[i], size = parseFloat(was.width);
                        if (was.type !== "shape" || size !== parseFloat(was.height) || !(parseFloat(was.styles.borderRadius) >= size / 2)) return;
                        circles++;
                        const off = Math.hypot(el.x + parseFloat(el.width) / 2 - (was.x + size / 2) * width / 1024, el.y + parseFloat(el.height) / 2 - (was.y + size / 2) * height / 768);
                        if (el.width !== el.height || off > 0.1) problems.push(`${name} on ${id}: ${el.width} x ${el.height}, off by ${off.toFixed(1)}`);
                    });
                }
            }
            return { circles, problems };
        });
        assert(result.circles > 20 && !result.problems.length, result.circles + " circles; " + result.problems.slice(0, 4).join("; "));
        await page.close();
    });

    await test("design gallery: secondary text contrasts with every theme gradient stop", async () => {
        const { page } = await openFreshEditor(context);
        const failures = await page.evaluate(() => {
            const problems = [];
            for (const theme of Object.values(PRESENTATION_THEMES)) {
                const muted = theme.defaultMutedColor;
                if (theme.cssVars["--slide-muted"] !== muted) problems.push(theme.label + " muted token");
                for (const stop of theme.cssVars["--slide-bg"].match(/#[0-9a-f]{6}/ig) || []) {
                    const a = _themeRelativeLuminance(muted) + 0.05, b = _themeRelativeLuminance(stop) + 0.05;
                    if (Math.max(a / b, b / a) < 4.5) problems.push(theme.label + " on " + stop);
                }
            }
            return problems;
        });
        assert(!failures.length, failures.join(", "));
        await page.close();
    });

    await test("review: round 4: every preset can be picked, previews show the layouts, themes have a gallery, labels read", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { changePresentationTheme("buttercup"); state.selectedIds = []; renderSlidesFromState(); });
        await page.evaluate(() => { if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click(); buildPropertiesPanel(); });
        await page.locator('.properties-tab[data-properties-tab="layout"]').click();
        const layout = await page.evaluate(() => ({
            options: document.querySelectorAll("#properties-content select option[value='section-divider'], #properties-content select option[value='thank-you'], #properties-content select option[value='agenda']").length,
            groups: [...document.querySelectorAll("#properties-content optgroup")].map(g => g.label),
            total: Object.keys(SLIDE_PRESETS).length,
            listed: [...document.querySelectorAll("#properties-content optgroup option")].length,
        }));
        assert(layout.options === 3 && layout.listed === layout.total && layout.groups.includes("Talks") && layout.groups.includes("Narrative"), `layout dropdown: ${JSON.stringify(layout)}`);
        await page.evaluate(() => { document.querySelector("#properties-content details.sf-preset-browser-shell")?.setAttribute("open", ""); });
        await page.selectOption("#preset-category-filter", "all");
        await page.waitForTimeout(300);
        const cards = await page.evaluate(() => {
            const all = [...document.querySelectorAll("#preset-slides-list .preset-card")];
            const table = all.find(c => /Method Table|Option comparison|comparison/i.test(c.getAttribute("onclick") || ""));
            return { count: all.length, withSvg: all.filter(c => c.querySelector(".preset-preview svg rect")).length, tableRects: table?.querySelectorAll("svg rect, svg line").length || 0, total: Object.keys(SLIDE_PRESETS).length };
        });
        assert(cards.count === cards.total && cards.withSvg === cards.total && cards.tableRects > 8, `preset picker: ${JSON.stringify(cards)}`);
        // The theme gallery in Global Settings.
        await page.locator('.properties-tab[data-properties-tab="overview"]').click().catch(() => {});
        await page.waitForTimeout(200);
        const swatches = await page.locator(".sf-theme-swatch").count();
        const themeCount = await page.evaluate(() => Object.keys(PRESENTATION_THEMES).length);
        assert(swatches === themeCount, `theme gallery swatches: ${swatches} of ${themeCount}`);
        // The previews are folded away under "Browse theme previews".
        await page.locator(".sf-theme-picker > summary").click();
        await page.locator('.sf-theme-swatch[data-theme-id="tidepool"]').click();
        await page.waitForTimeout(300);
        assert(await page.evaluate(() => state.presentationTheme) === "tidepool", "clicking a theme swatch did not apply it");
        // Preset contents: an arrow (not a cross) in Lecture Concept, a labelled placeholder in Talk Title, readable labels.
        const built = await page.evaluate(() => {
            const theme = getPresentationTheme("buttercup");
            const concept = SLIDE_PRESETS["lecture-concept"].build(theme);
            const title = SLIDE_PRESETS["talk-title"].build(theme);
            const keyMessage = SLIDE_PRESETS["talk-key-message"].build(theme);
            const label = keyMessage.find(e => e.type === "text" && /Evidence/.test(String(e.content)));
            const lum = hex => { const h = hex.replace("#", ""); const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(parseInt(h.slice(0, 2), 16)) + 0.7152 * f(parseInt(h.slice(2, 4), 16)) + 0.0722 * f(parseInt(h.slice(4, 6), 16)); };
            const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
            const bottom = Math.max(...keyMessage.filter(e => !e.presetBackground && e.type === "shape").map(e => Number(e.y) + parseFloat(e.height)));
            return {
                arrow: concept.some(e => e.shapeType === "arrow-down"),
                crossBars: concept.filter(e => e.type === "shape" && (parseFloat(e.width) <= 6 || parseFloat(e.height) <= 6) && Number(e.y) > 280 && Number(e.y) < 400).length,
                placeholder: title.some(e => e.type === "text" && /Logo or hero image/.test(String(e.content))),
                labelContrast: Math.round(contrast(label.styles.color, "#FFFFFF") * 100) / 100,
                bottom,
            };
        });
        assert(built.arrow && built.crossBars === 0, `Lecture Concept mechanism: ${JSON.stringify(built)}`);
        assert(built.placeholder, "Talk Title has no labelled placeholder");
        assert(built.labelContrast >= 4.5, `Buttercup "Evidence" label contrast ${built.labelContrast}`);
        assert(built.bottom >= 600, `Talk Key Message content ends at y=${built.bottom} of 768`);
        await page.close();
    });

    await test("review: a line chart is drawn full size again after presenting and pressing Escape", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addChart("line"); const id = state.selectedIds[0]; state.selectedIds = []; renderSlidesFromState(); return id; });
        await page.waitForTimeout(600);
        const size = () => page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            const canvas = node.querySelector("canvas");
            const style = getComputedStyle(node);
            const width = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            return { canvas: canvas.clientWidth, box: Math.round(width) };
        }, id);
        await page.locator("#btn-present").click();
        await page.waitForTimeout(1500);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1500);
        const after = await size();
        assert(Math.abs(after.canvas - after.box) <= 2, `line chart after the show: ${after.canvas}px wide in a ${after.box}px box`);
        await page.close();
    });

    await test("review: a preset table on a dark theme has no white box behind its see-through cells", async () => {
        const { page } = await openFreshEditor(context);
        const behind = await page.evaluate(() => {
            changePresentationTheme("horizon");
            insertPresetSlide("comparison-table");
            renderSlidesFromState();
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find(x => !x.closest("#slide-previews"));
            const cell = node.querySelectorAll(".table-element-cell")[5];
            for (let n = cell; n && n !== node.parentElement; n = n.parentElement) {
                const parts = (getComputedStyle(n).backgroundColor.match(/[\d.]+/g) || []).map(Number);
                if (parts.length === 3 || parts[3] >= 0.5) return getComputedStyle(n).backgroundColor;
            }
            return null;
        });
        assert(behind === null, `opaque background behind a body cell: ${behind}`);
        await page.close();
    });

    await test("review: changing the slide size rebuilds preset slides with their own text in place, without overlaps", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            changePresentationTheme("horizon");
            insertPresetSlide("talk-key-message");
            insertPresetSlide("poster-conference");
            state.slides.splice(0, 1);
            const posterSlide = state.slides[1];
            // A user's edit in the poster title survives the rebuild.
            const title = posterSlide.elements.find(e => e.type === "text" && /Conference Poster Title/.test(JSON.stringify(e.content)));
            title.content = "Folding kinetics of BPTI";
            delete title.textDocument;
            setCurrentSlideIndex(1);
            renderSlidesFromState();
            const fontOf = text => {
                const el = state.slides[1].elements.find(e => e.type === "text" && JSON.stringify(e.content).includes(text));
                return el ? parseFloat(el.styles.fontSize) : null;
            };
            const before = fontOf("Folding kinetics");
            applyPresentationPageSetup("standard-4-3");
            await new Promise(r => setTimeout(r, 400));
            const talk = state.slides[0].elements.filter(e => e.type === "text" && !e.footerRole).map(e => (Array.isArray(e.content) ? e.content.map(c => c.text).join("/") : String(e.content)).slice(0, 30));
            // Text boxes in the poster at 4:3 must not overlap each other.
            setCurrentSlideIndex(1); Reveal.slide(1); renderSlidesFromState();
            await new Promise(r => setTimeout(r, 300));
            const root = document.querySelector('#slides-container .presentation-slide[data-slide-index="1"]');
            const boxes = [...root.querySelectorAll(".canvas-element")].map(n => ({ n, c: n.querySelector(".text-element-content") })).filter(x => x.c && x.c.innerText.trim())
                // Where the words themselves are drawn (a text box can be taller than its text).
                .map(x => { const range = document.createRange(); range.selectNodeContents(x.c); const r = range.getBoundingClientRect(); return { t: x.c.innerText.trim().slice(0, 24), l: r.left, r: r.right, top: r.top, b: r.bottom }; });
            const overlaps = [];
            boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
                if (a.l < b.r - 1 && b.l < a.r - 1 && a.top < b.b - 1 && b.top < a.b - 1) overlaps.push(`${a.t} / ${b.t}`);
            }));
            const footers = state.slides.map(s => s.elements.filter(e => e.footerRole).length);
            applyPresentationPageSetup("poster-portrait");
            await new Promise(r => setTimeout(r, 400));
            return { talk, overlaps, footers, before, poster: fontOf("Folding kinetics"), kept: !!fontOf("Folding kinetics") };
        });
        assert(result.talk[0] === "TALK" && result.talk[1] === "One Slide, One Message", `talk slide texts after 4:3: ${JSON.stringify(result.talk)}`);
        assert(!result.overlaps.length, `overlapping text in the 4:3 poster: ${JSON.stringify(result.overlaps)}`);
        assert(result.footers.every(n => n > 0), `footers after the rebuild: ${JSON.stringify(result.footers)}`);
        assert(result.kept && result.poster > result.before * 1.2, `poster title text: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("review: opening the chart editor does not pull the caret back from a dialog opened right after it", async () => {
        const { page } = await openFreshEditor(context);
        const focus = await page.evaluate(async () => {
            addSlide();
            addChart("bar");
            const id = state.selectedIds[0];
            openChartEditor(id);
            openEquationModal();
            document.getElementById("equation-input").focus();
            // Any focus the chart grid takes from here on would swallow what the user types into the dialog.
            const stolen = [];
            const watch = e => { if (e.target.closest?.(".chart-editor-grid")) stolen.push(e.target.className); };
            document.addEventListener("focusin", watch, true);
            await new Promise(resolve => setTimeout(resolve, 150));
            document.removeEventListener("focusin", watch, true);
            closeEquationModal();
            return stolen;
        });
        assert(!focus.length, `the chart grid took the caret from the dialog: ${JSON.stringify(focus)}`);
        await page.close();
    });

    await test("review: a connector attached to a star or circle ends on its outline, not on the corner of its box", async () => {
        const { page } = await openFreshEditor(context);
        const ends = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            const make = (type, x, y) => {
                insertShapeFromPicker(type);
                const el = slide.elements.find(e => e.id === state.selectedIds[0]);
                Object.assign(el, { x, y, width: "160px", height: "160px" });
                return el;
            };
            const star = make("star", 600, 300);
            const circle = make("circle", 200, 100);
            addConnector("line");
            const c = slide.elements.find(e => e.id === state.selectedIds[0]);
            // Start on the circle's bottom-right corner of its box (45°), end on the star's left middle.
            c.connectorBindings = { start: { id: circle.id, fx: 1, fy: 1 }, end: { id: star.id, fx: 0, fy: 0.5 } };
            renderSlidesFromState();
            const pts = getConnectorPoints(c).map(p => ({ x: c.x + p.x, y: c.y + p.y }));
            // Where the user drops it: the snap preview lands on the outline too.
            const snap = getConnectorSnapTarget({ x: 604, y: 381 }, c.id);
            return { start: pts[0], end: pts[pts.length - 1], snap };
        });
        // Star outline at the centre line: 23.7 % in from the left of its box.
        assert(Math.abs(ends.end.x - 638) <= 1.5 && Math.abs(ends.end.y - 380) <= 1, `end on the star: ${JSON.stringify(ends.end)}`);
        // Circle: centre (280, 180), radius 80, at 45°.
        assert(Math.abs(ends.start.x - (280 + 80 * Math.SQRT1_2)) <= 1.5 && Math.abs(ends.start.y - (180 + 80 * Math.SQRT1_2)) <= 1.5, `start on the circle: ${JSON.stringify(ends.start)}`);
        assert(ends.snap && Math.abs(ends.snap.x - 638) <= 1.5, `snap preview: ${JSON.stringify(ends.snap)}`);
        await page.close();
    });

    await test("review: a table's columns fill its box: a new table shows its last column whole, and resizing keeps it so", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addElement("table"); return state.selectedIds[0]; });
        const measure = () => page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            const box = node.getBoundingClientRect();
            const cells = [...node.querySelectorAll("tr:first-child .table-element-cell")].map(c => c.getBoundingClientRect());
            return { boxRight: box.right, lastRight: cells[cells.length - 1].right, firstWidth: cells[0].width, scale: getCanvasScale(), width: state.slides[currentSlideIndex].elements.find(e => e.id === id).width };
        }, id);
        const fresh = await measure();
        assert(fresh.lastRight <= fresh.boxRight + 1, `new table: last column ends ${Math.round(fresh.lastRight - fresh.boxRight)}px past its box`);
        // A narrower box: the columns narrow with it.
        await page.evaluate(id => { updateElementState(id, { width: "380px" }); renderSlidesFromState(); }, id);
        const narrow = await measure();
        assert(narrow.lastRight <= narrow.boxRight + 1 && Math.abs(narrow.firstWidth / narrow.scale - 95) < 3, `380px box: ${JSON.stringify(narrow)}`);
        // The column-width field shows the drawn width and a new value widens the box by the difference.
        await page.evaluate(id => {
            selectElement(id, "replace");
            setSelectedTablePart(id, { type: "col", col: 0 });
            if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click();
            buildPropertiesPanel();
        }, id);
        await page.locator('.properties-tab[data-properties-tab="content"]').click().catch(() => {});
        const field = page.locator("#prop-table-col-width");
        await field.waitFor({ state: "visible" });
        const shown = Number(await field.inputValue());
        assert(Math.abs(shown - 95) <= 1, `column width field shows ${shown}, drawn 95`);
        await field.fill("195");
        await field.press("Enter");
        await page.waitForTimeout(300);
        const wider = await measure();
        assert(Math.abs(parseFloat(wider.width) - 480) <= 2 && wider.lastRight <= wider.boxRight + 1, `after a 195px first column: ${JSON.stringify(wider)}`);
        await page.close();
    });

    await test("review: an equation takes the new theme's text colour when the theme changes", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            changePresentationTheme("afterglow");
            addSlide();
            addEquationElement("\\Delta G = \\Delta H - T\\Delta S");
            const id = state.selectedIds[0];
            const before = state.slides[currentSlideIndex].elements.find(e => e.id === id).styles.color;
            changePresentationTheme("sage");
            renderSlidesFromState();
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            return { before, after: el.styles.color, want: getPresentationTheme("sage").defaultTextColor, drawn: getComputedStyle(node.querySelector(".katex") || node).color };
        });
        assert(result.before === "#F5F7FF" || result.before.toLowerCase() === "#f5f7ff", `setup: equation on Afterglow is ${result.before}`);
        assert(result.after === result.want, `equation colour after the theme change: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("review: in a show, double-clicking a text box, shape text or table selects nothing and shows no text cursor", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            insertShapeFromPicker("rectangle");
            const s = slide.elements.find(e => e.id === state.selectedIds[0]);
            Object.assign(s, { x: 120, y: 260, width: "240px", height: "120px", shapeText: "Shape words" });
            addElement("text");
            const t = slide.elements.find(e => e.id === state.selectedIds[0]);
            Object.assign(t, { x: 460, y: 260, content: "Body text box" });
            delete t.textDocument;
            addElement("table");
            const tb = slide.elements.find(e => e.id === state.selectedIds[0]);
            Object.assign(tb, { x: 760, y: 420 });
            tb.tableData.cells[1][0].text = "Cell words";
            renderSlidesFromState();
            return { s: s.id, t: t.id, tb: tb.id };
        });
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(1500);
        const probe = async (id, selector) => {
            const point = await page.evaluate(([id, selector]) => {
                const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
                const target = node.querySelector(selector);
                const r = (target || node).getBoundingClientRect();
                return [r.left + Math.min(30, r.width / 2), r.top + Math.min(r.height / 2, 30)];
            }, [id, selector]);
            await page.mouse.dblclick(point[0], point[1]);
            await page.waitForTimeout(200);
            return page.evaluate(([x, y]) => {
                const under = document.elementFromPoint(x, y);
                const text = String(getSelection());
                getSelection().removeAllRanges();
                return { selected: text, cursor: getComputedStyle(under).cursor, under: under.className };
            }, point);
        };
        for (const [name, id, selector] of [["text box", ids.t, ".text-element-content"], ["shape text", ids.s, ".sf-shape-text__content"], ["table cell", ids.tb, ".table-element-cell"]]) {
            const result = await probe(id, selector);
            assert(result.selected === "" && result.cursor !== "text", `${name} in a show: ${JSON.stringify(result)}`);
        }
        await page.evaluate(() => togglePlayMode());
        await page.close();
    });

    await test("missing: connector ends dropped on shapes attach and follow the shapes when they move", async () => {
        const { page, errors } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements = slide.elements.filter(e => !e.placeholder);
            const make = (x, y) => {
                insertShapeFromPicker("rectangle");
                const el = slide.elements.find(e => e.id === state.selectedIds[0]);
                Object.assign(el, { x, y, width: "160px", height: "100px" });
                return el.id;
            };
            const a = make(120, 200);
            const b = make(620, 380);
            addConnector("line");
            const c = state.selectedIds[0];
            renderSlidesFromState();
            selectElement(c, "replace");
            return { a, b, c };
        });
        const canvasNode = id => `#slides-container [id="${id}"]`;
        const toScreen = (x, y) => page.evaluate(([x, y]) => {
            const slide = document.querySelector(`#slides-container .presentation-slide[data-slide-index="${currentSlideIndex}"]`);
            const r = slide.getBoundingClientRect();
            const s = getCanvasScale();
            return [r.left + x * s, r.top + y * s];
        }, [x, y]);
        const dragHandle = async (index, x, y) => {
            const box = await page.locator(`${canvasNode(ids.c)} .connector-point-handle[data-index="${index}"]`).boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            const [tx, ty] = await toScreen(x, y);
            await page.mouse.move(tx, ty, { steps: 6 });
            await page.mouse.up();
            await page.waitForTimeout(150);
        };
        // Start over shape A's right side, end near shape B's left middle.
        await dragHandle(0, 270, 240);
        await page.evaluate(id => selectElement(id, "replace"), ids.c);
        await dragHandle(1, 612, 425);
        const ends = () => page.evaluate(id => {
            const c = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const pts = getConnectorPoints(c).map(p => ({ x: c.x + p.x, y: c.y + p.y }));
            return { start: pts[0], end: pts[pts.length - 1], bindings: c.connectorBindings || null };
        }, ids.c);
        const attached = await ends();
        assert(attached.bindings?.start?.id === ids.a && attached.bindings?.end?.id === ids.b, `bindings: ${JSON.stringify(attached)}`);
        // Near a side's middle the end snaps to it.
        assert(attached.start.x === 280 && attached.start.y === 250 && attached.end.x === 620 && attached.end.y === 430, `ends on the shapes' edges: ${JSON.stringify(attached)}`);

        // Drag shape B down and right with the mouse: the arrow's end goes with it.
        await page.evaluate(() => { state.selectedIds = []; renderSlidesFromState(); });
        const [bx, by] = await toScreen(700, 430);
        const [bx2, by2] = await toScreen(760, 490);
        await page.mouse.move(bx, by);
        await page.mouse.down();
        await page.mouse.move(bx2, by2, { steps: 8 });
        const live = await page.evaluate(id => {
            const node = document.querySelector(`#slides-container [id="${id}"]`);
            return parseFloat(node.getAttribute("data-x"));
        }, ids.c);
        await page.mouse.up();
        await page.waitForTimeout(200);
        const followed = await ends();
        const shapeB = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return { x: e.x, y: e.y }; }, ids.b);
        assert(shapeB.x > 650, `shape B did not move: ${JSON.stringify(shapeB)}`);
        assert(followed.end.x === shapeB.x && followed.end.y === shapeB.y + 50, `arrow end after the drag: ${JSON.stringify({ followed, shapeB })}`);
        assert(Number.isFinite(live), "connector DOM missing during the drag");

        // Typing a new X for shape A moves the arrow's start too.
        await page.evaluate(id => { updateElementState(id, { x: 60 }); renderSlidesFromState(); }, ids.a);
        const typed = await ends();
        assert(typed.start.x === 220 && typed.start.y === 250, `arrow start after X changed: ${JSON.stringify(typed)}`);

        // Arrow keys move shape A and the arrow's start with it.
        await page.evaluate(id => { selectElement(id, "replace"); nudgeSelectedElements(10, 0); }, ids.a);
        const nudged = await ends();
        assert(nudged.start.x === 230, `arrow start after a nudge: ${JSON.stringify(nudged)}`);
        await page.evaluate(id => { selectElement(id, "replace"); nudgeSelectedElements(-10, 0); }, ids.a);

        // Duplicating both shapes and the arrow: the copy is attached to the copies.
        const copy = await page.evaluate(ids => {
            setSelectedIds([ids.a, ids.b, ids.c]);
            duplicateSelectedElements();
            const slide = state.slides[currentSlideIndex];
            const newIds = [...state.selectedIds];
            const c = slide.elements.find(e => newIds.includes(e.id) && e.type === "connector");
            const result = { bindings: c.connectorBindings, newIds };
            slide.elements = slide.elements.filter(e => !newIds.includes(e.id)); // the copies would cover the original
            return result;
        }, ids);
        assert(copy.newIds.includes(copy.bindings?.start?.id) && copy.newIds.includes(copy.bindings?.end?.id), `duplicate's bindings: ${JSON.stringify(copy)}`);

        // Dragging the connector itself away frees its ends.
        await page.evaluate(id => { selectElement(id, "replace"); renderSlidesFromState(); selectElement(id, "replace"); }, ids.c);
        const mid = await page.evaluate(id => {
            const c = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const pts = getConnectorPoints(c);
            return { x: c.x + (pts[0].x + pts[1].x) / 2, y: c.y + (pts[0].y + pts[1].y) / 2 };
        }, ids.c);
        const [mx, my] = await toScreen(mid.x, mid.y);
        const [mx2, my2] = await toScreen(mid.x, mid.y + 120);
        await page.mouse.move(mx, my);
        await page.mouse.down();
        await page.mouse.move(mx2, my2, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(200);
        const freed = await ends();
        assert(!freed.bindings && freed.start.y > 300, `connector after being dragged away: ${JSON.stringify(freed)}`);
        assert(!errors.length, errors.join("; "));
        await page.close();
    });

    await test("missing: tables on a dark theme sit on its card with light text, and follow theme changes", async () => {
        const { page } = await openFreshEditor(context);
        const cellColors = () => page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find(x => !x.closest("#slide-previews"));
            const cells = node.querySelectorAll(".table-element-cell");
            const body = cells[cells.length - 1];
            // What shows behind the cell's words: the first opaque background up the tree (a white table grid
            // under a see-through cell made light text on white).
            let behind = null;
            for (let n = body; n && n !== node.parentElement; n = n.parentElement) {
                const m = getComputedStyle(n).backgroundColor.match(/rgba?\(([^)]+)\)/);
                const parts = m ? m[1].split(",").map(Number) : [];
                if (parts.length === 3 || parts[3] >= 0.5) { behind = getComputedStyle(n).backgroundColor; break; }
            }
            return { bg: getComputedStyle(body).backgroundColor, behind, color: getComputedStyle(body).color, data: { body: el.tableData.bodyFill, text: el.tableData.textColor } };
        });
        await page.evaluate(() => {
            changePresentationTheme("graphite");
            addSlide();
            addElement("table");
        });
        await page.waitForTimeout(300);
        const dark = await cellColors();
        const graphite = await page.evaluate(() => getPresentationTheme("graphite"));
        // On the dark theme: not a white block, and the words are the theme's light text.
        assert(dark.data.body === graphite.surfaceColor && dark.behind === null, `dark-theme cell fill: ${JSON.stringify(dark)}`);
        assert(dark.data.text === graphite.defaultTextColor, `dark-theme cell text: ${JSON.stringify(dark)}`);
        await page.evaluate(() => { changePresentationTheme("porcelain"); renderSlidesFromState(); });
        await page.waitForTimeout(300);
        const light = await cellColors();
        assert(light.bg === "rgb(255, 255, 255)" && light.color === "rgb(23, 32, 51)", `light-theme cell after the change: ${JSON.stringify(light)}`);
        // A table made while every theme got white tables darkens when the deck moves to a dark theme.
        const old = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            Object.assign(el.tableData, { headerFill: "#e2e8f0", bodyFill: "#ffffff", altFill: "#f8fafc", borderColor: "#cbd5e1", textColor: "#172033", headerTextColor: "#172033" });
            changePresentationTheme("chalkboard");
            return { body: el.tableData.bodyFill, text: el.tableData.textColor, want: getPresentationTheme("chalkboard") };
        });
        assert(old.body === old.want.surfaceColor && old.text === old.want.defaultTextColor, `white table on a dark theme change: ${JSON.stringify(old)}`);
        await page.close();
    });

    await test("missing: charts take several series with their own colours, axis titles, and sit on the theme's card", async () => {
        const { page } = await openFreshEditor(context);
        let sent = null;
        await page.route("**/api/presentations/export/pptx/", route => {
            sent = JSON.parse(route.request().postData() || "{}");
            route.fulfill({ status: 500, body: "{}" });
        });
        const id = await page.evaluate(() => {
            changePresentationTheme("graphite");
            addSlide();
            addChart("bar");
            const id = state.selectedIds[0];
            selectElement(id, "replace");
            if (document.getElementById("properties-panel")?.classList.contains("hidden")) document.querySelector('button[title="Show Properties"]')?.click();
            buildPropertiesPanel();
            return id;
        });
        const chartOf = () => page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id), id);
        const dark = await chartOf();
        const graphiteCard = await page.evaluate(() => getPresentationTheme("graphite").surfaceColor);
        // A dark theme's chart is not a white card, and its words are light (they sit on the dark slide).
        assert(dark.styles.backgroundColor === graphiteCard, `chart card on a dark theme: ${dark.styles.backgroundColor}`);
        const ink = await page.evaluate(id => ({
            got: buildChartJsConfig(state.slides[currentSlideIndex].elements.find(e => e.id === id)).options.scales.x.ticks.color,
            want: getPresentationTheme("graphite").defaultTextColor,
        }), id);
        assert(ink.got === ink.want, `chart ink on a dark theme: ${JSON.stringify(ink)}`);
        await page.evaluate(() => document.querySelector('.properties-tab[data-properties-tab="content"]')?.click());
        await page.waitForTimeout(200);
        await page.locator("#prop-chart-add-series").click();
        await page.waitForTimeout(300);
        await page.locator('.chart-row-value[data-row="0"][data-series="1"]').fill("7");
        await page.locator('.chart-row-value[data-row="0"][data-series="1"]').press("Tab");
        await page.waitForTimeout(250);
        await page.evaluate(() => {
            const pick = document.querySelectorAll(".chart-series-color")[1];
            pick.value = "#dc2626";
            pick.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await page.waitForTimeout(300);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        await page.locator("#prop-chart-x-title").waitFor({ state: "visible" });
        await page.fill("#prop-chart-x-title", "Month");
        await page.press("#prop-chart-x-title", "Tab");
        await page.selectOption("#prop-chart-legend", "bottom");
        await page.waitForTimeout(300);
        const styled = await chartOf();
        assert(styled.chartData.datasets.length === 2 && styled.chartData.datasets[1].data[0] === 7, `second series: ${JSON.stringify(styled.chartData.datasets.map(d => d.data))}`);
        assert(styled.chartData.datasets[1].backgroundColor === "#dc2626", `second series colour: ${styled.chartData.datasets[1].backgroundColor}`);
        assert(styled.chartStyle.xTitle === "Month" && styled.chartStyle.legend === "bottom", `chart style: ${JSON.stringify(styled.chartStyle)}`);
        const drawn = await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews"));
            const chart = Chart.getChart(node.querySelector("canvas"));
            return { series: chart?.data.datasets.length, xTitle: chart?.options.scales.x.title.text, legend: chart?.options.plugins.legend.position };
        }, id);
        assert(drawn.series === 2 && drawn.xTitle === "Month" && drawn.legend === "bottom", `drawn chart: ${JSON.stringify(drawn)}`);
        // A light theme moves the chart to its card and recolours the series the user did not pick.
        const light = await page.evaluate(id => {
            changePresentationTheme("porcelain");
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return { card: el.styles.backgroundColor, want: getPresentationTheme("porcelain").surfaceColor, first: el.chartData.datasets[0].backgroundColor, accent: getPresentationTheme("porcelain").accentStrong, second: el.chartData.datasets[1].backgroundColor };
        }, id);
        assert(light.card === light.want, `chart card after the theme change: ${JSON.stringify(light)}`);
        assert(light.first === light.accent && light.second === "#dc2626", `series colours after the theme change: ${JSON.stringify(light)}`);
        await page.evaluate(() => exportPPTX());
        await page.waitForTimeout(800);
        const exported = sent?.state?.slides?.flatMap(s => s.elements).find(e => e.id === id);
        assert(exported?.chartData?.datasets?.length === 2 && exported.chartStyle?.xTitle === "Month", `PowerPoint request: ${JSON.stringify(exported?.chartStyle)}`);
        await page.close();
    });

    // ─── Plugins (js/plugins/plugins.js, plugins/smiles) ───────────────────────────────────────────────────────────

    // The id of a plugin object's node on the slide (not its thumbnail copy).
    const pluginNodeImage = (page, id) =>
        page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            // The drawing shown (its src also carries the theme's font).
            const img = node?.querySelector(".plugin-element-content img");
            return img?.dataset.picture || img?.getAttribute("src") || "";
        }, id);
    const svgOf = dataUrl => decodeURIComponent(String(dataUrl).slice(String(dataUrl).indexOf(",") + 1));
    // The toolbar's Plugins menu, and the plugin manager opened from it.
    const openPluginMenu = async page => {
        await page.click("[data-plugin-menu]");
        await page.waitForSelector("#plugin-insert-menu");
    };
    const insertFromPluginMenu = async (page, id) => {
        await openPluginMenu(page);
        await page.click(`#plugin-insert-menu [data-plugin-insert="${id}"]`);
    };
    const openPluginManagerDialog = async page => {
        await openPluginMenu(page);
        await page.click("#plugin-insert-menu [data-plugin-manager]");
    };

    await test("Plugins: the SMILES plugin adds a toolbar button and command, and inserts a 2D structure drawing", async () => {
        const { page, errors } = await openFreshEditor(context);
        await page.waitForFunction(() => typeof SlideForgePlugins !== "undefined" && SlideForgePlugins.get("smiles"));
        await openPluginMenu(page);
        const listed = await page.evaluate(() => ({
            button: Boolean(document.querySelector('.insert-group[data-caption="Plugins"] [data-plugin-menu]') && document.querySelector('#plugin-insert-menu [data-plugin-insert="smiles"]')),
            command: COMMANDS.some(cmd => cmd.id === "add-plugin-smiles"),
            slash: SLASH_COMMANDS.some(cmd => cmd.id === "plugin-smiles"),
        }));
        assert(listed.button && listed.command && listed.slash, `insert controls: ${JSON.stringify(listed)}`);
        await page.click('#plugin-insert-menu [data-plugin-insert="smiles"]');
        await page.fill(".sf-prompt__field", "c1ccccc1CCN");
        await page.click(".sf-prompt__btn--primary");
        // The object appears at once and is drawn a moment later.
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "plugin" && e.pluginPreview));
        const el = await page.evaluate(() => {
            const found = state.slides[currentSlideIndex].elements.find(e => e.type === "plugin");
            return { ...found, selected: state.selectedIds.includes(found.id) };
        });
        assert(el.pluginId === "smiles" && el.pluginData.smiles === "c1ccccc1CCN", `element: ${JSON.stringify(el.pluginData)}`);
        assert(el.selected, "the new structure is not selected");
        assert(/^data:image\/svg\+xml/.test(el.pluginPreview) && el.pluginPreviewKey, "no drawing kept in the element");
        const svg = svgOf(el.pluginPreview);
        assert(/<path|<line/.test(svg) && />N</.test(svg), "the drawing has no bonds or no N label");
        assert(!/<script/i.test(svg), "the drawing holds a script");
        // The box takes the drawing's shape (phenethylamine is wider than tall), not a fixed square.
        const ratio = parseFloat(el.width) / parseFloat(el.height);
        assert(Math.abs(ratio - 1) > 0.15, `box is ${el.width} x ${el.height}`);
        await page.waitForFunction(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            return node?.querySelector(".plugin-element-content img")?.complete;
        }, el.id);
        assert((await pluginNodeImage(page, el.id)) === el.pluginPreview, "the slide does not show the drawing");
        // A cancelled prompt adds nothing.
        await insertFromPluginMenu(page, "smiles");
        await page.click(".sf-prompt__btn:not(.sf-prompt__btn--primary)");
        await page.waitForTimeout(200);
        const count = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "plugin").length);
        assert(count === 1, `cancelled insert still added an object (${count})`);
        assert(!errors.length, `page errors: ${errors.join("; ")}`);
        await page.close();
    });

    await test("Plugins: the Properties panel edits the SMILES; a bad string shows why, and undo brings the drawing back", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CCO" }, { ask: false }));
        await page.evaluate(id => {
            selectElement(id);
            setPropertiesPanelVisible(true);
            buildPropertiesPanel();
        }, id);
        const field = page.locator("#prop-plugin-smiles");
        await field.waitFor();
        const before = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview, id);
        await field.fill("OC(=O)c1ccccc1");
        await field.press("Enter");
        await page.waitForFunction(
            ([id, before]) => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview !== before,
            [id, before],
        );
        assert((await pluginNodeImage(page, id)) !== before, "the slide still shows the old structure");
        await page.locator("#prop-plugin-smiles").fill("C1CC(");
        await page.locator("#prop-plugin-smiles").press("Enter");
        await page.waitForFunction(() => !document.getElementById("prop-plugin-error")?.hidden);
        const message = await page.locator("#prop-plugin-error").textContent();
        assert(/not a valid smiles/i.test(message), `panel error: ${message}`);
        const note = await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const text = node.querySelector(".plugin-element-note");
            return text && !text.hidden ? text.textContent : "";
        }, id);
        assert(/not a valid smiles/i.test(note), `no note on the slide: ${note}`);
        await page.evaluate(() => undo());
        await page.waitForTimeout(400);
        const restored = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.smiles, id);
        assert(restored === "OC(=O)c1ccccc1", `after undo: ${restored}`);
        assert(!(await page.evaluate(() => getPluginElementError(state.selectedIds[0]) || "")), "the error stayed after undo");
        // Double-click asks for the SMILES again.
        await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        }, id);
        await page.locator(".sf-prompt__field").waitFor();
        assert((await page.locator(".sf-prompt__field").inputValue()) === "OC(=O)c1ccccc1", "double-click did not offer the SMILES");
        await page.fill(".sf-prompt__field", "CCN");
        await page.click(".sf-prompt__btn--primary");
        await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.smiles === "CCN", id);
        await page.close();
    });

    await test("Plugins: a structure follows the theme's text colour unless given its own", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CCCC" }, { ask: false }));
        await page.evaluate(() => changePresentationTheme("chalkboard"));
        const ink = await page.evaluate(() => getPresentationTheme().defaultTextColor.toLowerCase());
        await page.waitForFunction(
            ([id, ink]) => decodeURIComponent(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview).toLowerCase().includes(ink),
            [id, ink],
        );
        await pageAwait(page, id => SlideForgePlugins.update(id, { color: "#ff00aa" }), id);
        await page.waitForFunction(
            id => decodeURIComponent(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview).toLowerCase().includes("#ff00aa"),
            id,
        );
        await page.close();
    });

    await test("Plugins: PowerPoint gets a picture, and the HTML export a readable SVG file", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        let sent = null;
        await page.route("**/api/presentations/export/pptx/", route => {
            sent = JSON.parse(route.request().postData() || "{}");
            route.fulfill({ status: 500, body: "{}" });
        });
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C" }, { ask: false }));
        await page.evaluate(() => exportPPTX().catch(() => {}));
        await page.waitForFunction(() => true);
        for (let i = 0; i < 40 && !sent; i++) await page.waitForTimeout(250);
        assert(sent, "nothing was sent to the export");
        const exported = (sent.state || sent).slides.flatMap(s => s.elements).find(e => e.id === id);
        assert(exported?.type === "image" && /^data:image\/png;base64,/.test(exported.content), `PowerPoint got ${exported?.type}: ${String(exported?.content).slice(0, 40)}`);
        const bundle = await page.evaluate(async id => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const html = await zip.file("index.html").async("string");
            const data = JSON.parse(new DOMParser().parseFromString(html, "text/html").getElementById("presentation-data").textContent);
            const el = data.slides.flatMap(s => s.elements).find(e => e.id === id);
            const file = el && zip.file(el.content);
            return { type: el?.type, content: el?.content, svg: file ? await file.async("string") : "" };
        }, id);
        assert(bundle.type === "image" && /\.svg$/.test(bundle.content), `viewer element: ${JSON.stringify({ type: bundle.type, content: bundle.content })}`);
        assert(/^<svg[\s\S]*<\/svg>$/.test(bundle.svg.trim()) && bundle.svg.includes("preserveAspectRatio"), `viewer file: ${bundle.svg.slice(0, 80)}`);
        await page.close();
    });

    await test("Plugins: the toolbar's Plugins menu lists every plugin and Manage, and the insert bar fits with the panel open", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await openPluginMenu(page);
        const items = await page.$$eval("#plugin-insert-menu [data-plugin-insert]", nodes => nodes.map(n => n.dataset.pluginInsert).sort());
        assert(["qr-code", "scale-bar", "significance", "smiles"].every(id => items.includes(id)), `menu lists ${items}`);
        assert(await page.locator("#plugin-insert-menu [data-plugin-manager]").count(), "no Manage plugins item");
        await page.keyboard.press("Escape");
        assert(!(await page.locator("#plugin-insert-menu").count()), "Escape left the menu open");
        await page.evaluate(() => setPropertiesPanelVisible(true));
        await page.waitForTimeout(400);
        const bar = await page.evaluate(() => {
            const node = document.querySelector("#insert-toolbar-row .toolbar-secondary-bar");
            return { scroll: node.scrollWidth, client: node.clientWidth };
        });
        assert(bar.scroll <= bar.client + 1, `insert bar overflows with the panel open: ${JSON.stringify(bar)}`);
        await page.close();
    });

    await test("Plugins: table fields read CSV, TSV and quoted cells, and Load CSV fills one from a file", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const parsed = await page.evaluate(() => ({
            csv: SlideForgePlugins.parseTable("a,b,c\n1,2,3\n\n"),
            tsv: SlideForgePlugins.parseTable("x\ty\n4\t5"),
            semi: SlideForgePlugins.parseTable("x;y\n1,5;2,5"),
            quoted: SlideForgePlugins.parseTable('"p, adj",label\n"say ""hi""",2'),
        }));
        assert(JSON.stringify(parsed.csv) === JSON.stringify([["a", "b", "c"], ["1", "2", "3"]]), `csv: ${JSON.stringify(parsed.csv)}`);
        assert(JSON.stringify(parsed.tsv) === JSON.stringify([["x", "y"], ["4", "5"]]), `tsv: ${JSON.stringify(parsed.tsv)}`);
        assert(JSON.stringify(parsed.semi) === JSON.stringify([["x", "y"], ["1,5", "2,5"]]), `semicolons: ${JSON.stringify(parsed.semi)}`);
        assert(JSON.stringify(parsed.quoted) === JSON.stringify([["p, adj", "label"], ['say "hi"', "2"]]), `quotes: ${JSON.stringify(parsed.quoted)}`);
        const id = await pageAwait(page, () => insertPluginElement("significance"));
        await page.evaluate(id => {
            selectElement(id);
            setPropertiesPanelVisible(true);
            buildPropertiesPanel();
        }, id);
        await page.locator("#prop-plugin-comparisons").waitFor();
        assert(/3 rows × 3 columns/.test(await page.locator("#prop-plugin-comparisons-summary").textContent()), "summary of the sample table");
        await page.setInputFiles("#prop-plugin-comparisons-file", {
            name: "comparisons.csv",
            mimeType: "text/csv",
            buffer: Buffer.from("From,To,Label\n1,2,0.03\n"),
        });
        await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.comparisons.includes("0.03"), id);
        await page.waitForFunction(() => /2 rows × 3 columns/.test(document.getElementById("prop-plugin-comparisons-summary")?.textContent || ""));
        // Tab in the box types a tab (pasted spreadsheet cells), instead of leaving it.
        await page.locator("#prop-plugin-comparisons").focus();
        await page.keyboard.press("End");
        await page.keyboard.press("Tab");
        assert(await page.evaluate(() => document.activeElement?.id === "prop-plugin-comparisons" && document.activeElement.value.includes("\t")), "Tab left the table box");
        await page.close();
    });

    await test("Plugins: a QR code holds the link (decoded), takes a caption, and says when the text is too long", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const link = "https://doi.org/10.1038/s41586-021-03819-2?ä=ü";
        const id = await pageAwait(page, link => insertPluginElement("qr-code", { text: link, caption: "Scan me" }, { ask: false }), link);
        const el = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id), id);
        assert(/Scan me/.test(svgOf(el.pluginPreview)), "caption missing");
        const { execFileSync } = require("child_process");
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sf-qr-"));
        // What a scanner reads from an element's drawing; null when zbarimg is not installed.
        const scan = async elementId => {
            const dataUrl = await page.evaluate(
                elementId => state.slides[currentSlideIndex].elements.find(e => e.id === elementId).pluginPreview,
                elementId,
            );
            const png = await page.evaluate(async dataUrl => {
                const img = new Image();
                img.src = dataUrl;
                await img.decode();
                const canvas = document.createElement("canvas");
                canvas.width = 600;
                canvas.height = Math.round((600 * img.naturalHeight) / img.naturalWidth);
                const g = canvas.getContext("2d");
                g.fillStyle = "#fff";
                g.fillRect(0, 0, canvas.width, canvas.height);
                g.drawImage(img, 0, 0, canvas.width, canvas.height);
                return canvas.toDataURL("image/png").split(",")[1];
            }, dataUrl);
            const file = path.join(folder, `${Date.now()}.png`);
            fs.writeFileSync(file, Buffer.from(png, "base64"));
            try {
                // -Sbinary: the bytes as stored, without zbar guessing a character set.
                return execFileSync("zbarimg", ["-q", "--raw", "-Sbinary", file]).toString("utf8").trim();
            } catch (error) {
                if (error.code !== "ENOENT") throw error;
                console.log("  (zbarimg is not installed: the QR code was not decoded)");
                return null;
            }
        };
        // Non-ASCII in a link is percent-encoded so any scanner reads it the same; other text is UTF-8.
        const decoded = await scan(id);
        if (decoded !== null) assert(decoded === new URL(link).href, `QR code decodes to ${decoded}`);
        const textId = await pageAwait(page, () => insertPluginElement("qr-code", { text: "Ångström: 10 µm" }, { ask: false }));
        const text = await scan(textId);
        if (text !== null) assert(text === "Ångström: 10 µm", `QR text decodes to ${text}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { text: "x".repeat(2900), level: "H" }), id);
        await page.waitForFunction(id => /too long/i.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a scale bar spans its box, redraws when resized, and keeps its label size", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("scale-bar"));
        assert(!(await page.locator(".sf-prompt").count()), "the scale bar asked for a value on insert");
        const measure = () =>
            page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const svg = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml").documentElement;
                const rect = svg.querySelector("rect");
                const text = svg.querySelector("text");
                return { box: parseFloat(el.width), viewBox: svg.getAttribute("viewBox"), bar: parseFloat(rect.getAttribute("width")), label: text.textContent, font: text.getAttribute("font-size") };
            }, id);
        const before = await measure();
        assert(before.label === "10 µm" && before.bar === before.box, `bar ${JSON.stringify(before)}`);
        // Resize as the handles do: the node and the stored width change, the slide is not rebuilt.
        await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            node.style.width = "420px";
            updateElementState(id, { width: "420px" });
        }, id);
        await page.waitForFunction(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return el.pluginPreviewKey === _pluginPreviewKey(getSlidePlugin(el.pluginId), normalizePluginData(getSlidePlugin(el.pluginId), el.pluginData), el);
        }, id);
        const after = await measure();
        assert(after.bar === 420 && after.viewBox.startsWith("0 0 420 "), `after resize: ${JSON.stringify(after)}`);
        assert(after.font === before.font, `label size changed with the box: ${before.font} → ${after.font}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { length: 0.5, unit: "nm", backing: "dark", endTicks: true }), id);
        const backed = await page.evaluate(id => decodeURIComponent(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview), id);
        assert(/0\.5 nm/.test(backed) && /fill="#ffffff"/.test(backed), "label or light-on-dark colours wrong with a dark backing");
        await page.close();
    });

    await test("Plugins: significance brackets stack without overlapping, turn p-values into stars, and point at a bad row", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("significance", { groups: 3, comparisons: "From,To,Label\n1,2,0.004\n2,3,n.s.\n1,3,<0.0001\n1,2,p = 0.2" }),
        );
        const drawn = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const svg = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml").documentElement;
            return {
                labels: [...svg.querySelectorAll("text")].map(t => t.textContent),
                lines: [...svg.querySelectorAll("path")].map(path => {
                    const [x0, y] = path.getAttribute("d").match(/M([\d.]+) [\d.]+V([\d.]+)/).slice(1).map(Number);
                    const x1 = Number(path.getAttribute("d").match(/H([\d.]+)/)[1]);
                    return { x0, x1, y };
                }),
            };
        }, id);
        assert(JSON.stringify([...drawn.labels].sort()) === JSON.stringify(["**", "****", "n.s.", "n.s."].sort()), `labels: ${drawn.labels}`);
        // Brackets at the same height never share any stretch of the chart.
        const clash = drawn.lines.some((a, i) => drawn.lines.some((b, j) => i < j && Math.abs(a.y - b.y) < 1 && a.x0 <= b.x1 && b.x0 <= a.x1));
        assert(!clash, `brackets overlap: ${JSON.stringify(drawn.lines)}`);
        const wide = drawn.lines.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a));
        assert(drawn.lines.every(line => line === wide || line.y > wide.y), "the 1–3 bracket is not above the shorter ones");
        await pageAwait(page, id => SlideForgePlugins.update(id, { comparisons: "1,2,*\n1,4,**" }), id);
        await page.waitForFunction(id => /Row 2/.test(getPluginElementError(id)), id);
        await page.close();
    });

    // The drawing of a plugin element as SVG text, and as a parsed document for counting marks.
    const pluginSvg = (page, id) =>
        page.evaluate(id => {
            const el = state.slides.flatMap(slide => slide.elements).find(e => e.id === id);
            return decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
        }, id);
    const countInSvg = (page, id, selector) =>
        page.evaluate(
            ([id, selector]) => {
                const el = state.slides.flatMap(slide => slide.elements).find(e => e.id === id);
                const svg = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
                return svg.querySelectorAll(selector).length;
            },
            [id, selector],
        );

    await test("Plugins: a compound name is looked up on PubChem once, captioned, and a failed lookup says why", async () => {
        const { page } = await openFreshEditor(context);
        let hits = 0;
        await page.route("https://pubchem.ncbi.nlm.nih.gov/**", route => {
            hits++;
            const url = route.request().url();
            if (url.includes("/name/caffeine/")) {
                return route.fulfill({
                    status: 200,
                    contentType: "application/json",
                    headers: { "Access-Control-Allow-Origin": "*" },
                    body: JSON.stringify({ PropertyTable: { Properties: [{ CID: 2519, SMILES: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C", MolecularFormula: "C8H10N4O2", MolecularWeight: "194.19", Title: "Caffeine" }] } }),
                });
            }
            if (url.includes("/name/offline/")) return route.abort();
            return route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" }, contentType: "application/json", body: "{}" });
        });
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "caffeine", caption: "name-formula" }, { ask: false }));
        const data = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData, id);
        assert(data.smiles === "CN1C=NC2=C1C(=O)N(C(=O)N2C)C" && data.title === "Caffeine" && data.formula === "C8H10N4O2", `lookup: ${JSON.stringify(data)}`);
        const svg = await pluginSvg(page, id);
        assert(svg.includes("Caffeine") && svg.includes("C₈H₁₀N₄O₂"), "caption missing or formula without subscripts");
        // The panel says what the typed name turned out to be (the field itself now holds the SMILES).
        await page.evaluate(id => { selectElement(id); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        const status = await page.locator("#prop-plugin-status").textContent();
        assert(/Looked up on PubChem: “caffeine” is Caffeine/.test(status), `status line: ${status}`);
        // Changing only the caption keeps the found structure and asks PubChem nothing more.
        await pageAwait(page, id => SlideForgePlugins.update(id, { caption: "formula" }), id);
        assert(hits === 1, `PubChem was asked ${hits} times`);
        // A typed SMILES replaces what the lookup found.
        await pageAwait(page, id => SlideForgePlugins.update(id, { smiles: "CCO" }), id);
        const typed = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData, id);
        assert(typed.smiles === "CCO" && !typed.title && !typed.formula, `typed SMILES kept the old name: ${JSON.stringify(typed)}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { smiles: "unobtainium" }), id);
        assert(/PubChem has no compound called “unobtainium”/.test(await page.evaluate(id => getPluginElementNotice(id), id)), "no message for an unknown name");
        await pageAwait(page, id => SlideForgePlugins.update(id, { smiles: "offline" }), id);
        assert(/Could not reach pubchem/.test(await page.evaluate(id => getPluginElementNotice(id), id)), "no message when PubChem cannot be reached");
        await page.waitForFunction(id => /Could not reach/.test(getPluginElementError(id)), id);
        // A reaction: reactants, arrow with conditions, products.
        const reaction = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CC(=O)O.OCC>>CC(=O)OCC.O", belowArrow: "reflux, 2 h" }, { ask: false }));
        const reactionSvg = await pluginSvg(page, reaction);
        assert(reactionSvg.includes("reflux, 2 h") && /marker/.test(reactionSvg), "the reaction has no arrow or conditions");
        await page.close();
    });

    await test("Plugins: a citation comes from Crossref once, follows the chosen style, and its box takes the text's height", async () => {
        const { page } = await openFreshEditor(context);
        let hits = 0;
        await page.route("https://api.crossref.org/**", route => {
            hits++;
            if (!route.request().url().includes("s41586-021-03819-2")) return route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "Access-Control-Allow-Origin": "*" },
                body: JSON.stringify({
                    message: {
                        title: ["Highly accurate protein structure prediction with AlphaFold"],
                        "container-title": ["Nature"],
                        volume: "596",
                        issue: "7873",
                        page: "583-589",
                        issued: { "date-parts": [[2021, 7, 15]] },
                        author: [
                            { given: "John", family: "Jumper" },
                            { given: "Richard", family: "Evans" },
                            { given: "Alexander", family: "Pritzel" },
                            { given: "Tim", family: "Green" },
                            { given: "Demis", family: "Hassabis" },
                        ],
                    },
                }),
            });
        });
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("citation", { doi: "https://doi.org/10.1038/s41586-021-03819-2" }, { ask: false }));
        const words = () =>
            page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
                return [...doc.querySelectorAll("tspan")].map(t => t.textContent).join(" ");
            }, id);
        const nature = await words();
        // Words are laid out one by one, so a comma after a styled word reads " ," here.
        // Nature lists up to five authors in full (more than five: the first author et al.), whatever "Authors listed" says.
        assert(/^Jumper, J\., Evans, R\., Pritzel, A\., Green, T\., Hassabis, D\. Highly accurate/.test(nature), `Nature style: ${nature}`);
        assert(/Nature 596 , 583–589 \(2021\)\.$/.test(nature), `Nature style tail: ${nature}`);
        assert((await countInSvg(page, id, 'tspan[font-weight="700"]')) === 1 && (await countInSvg(page, id, 'tspan[font-style="italic"]')) === 1, "volume not bold or journal not italic");
        await pageAwait(page, id => SlideForgePlugins.update(id, { style: "apa", maxAuthors: 20 }), id);
        const apa = await words();
        assert(/Hassabis, D\. \(2021\)\. Highly accurate/.test(apa) && /, & Hassabis/.test(apa), `APA style: ${apa}`);
        assert(hits === 1, `Crossref was asked ${hits} times`);
        // The box takes the height of the wrapped text.
        await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            node.style.width = "220px";
            updateElementState(id, { width: "220px" });
        }, id);
        await page.waitForFunction(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const svg = decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
            const height = Number(svg.match(/viewBox="0 0 220 ([\d.]+)"/)?.[1]);
            return height > 60 && Math.abs(parseFloat(el.height) - height) <= 1;
        }, id, { timeout: 10000 }).catch(async error => {
            const seen = await page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                return { width: el.width, height: el.height, viewBox: decodeURIComponent(el.pluginPreview).match(/viewBox="([^"]*)"/)?.[1] };
            }, id);
            throw new Error(`${error.message.split("\n")[0]} ${JSON.stringify(seen)}`);
        });
        await pageAwait(page, id => SlideForgePlugins.update(id, { doi: "not a doi" }), id);
        assert(/does not look like a DOI/.test(await page.evaluate(id => getPluginElementNotice(id), id)), "no message for a bad DOI");
        await page.close();
    });

    await test("Plugins: a phylogenetic tree reads Newick with support values and lines its tips up as a cladogram", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("phylo-tree"));
        const svg = await pluginSvg(page, id);
        assert(["Homo sapiens", "Pan troglodytes", "Gorilla gorilla", "Pongo abelii", "Hylobates lar"].every(name => svg.includes(name)), "tip names missing");
        assert(svg.includes(">100<") && svg.includes(">92<"), "support values missing");
        assert((await countInSvg(page, id, 'text[font-style="italic"]')) === 5, "tips are not italic");
        await pageAwait(page, id => SlideForgePlugins.update(id, { layout: "cladogram", newick: "((A,B),(C,(D,E)));" }), id);
        const tipX = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return [...doc.querySelectorAll("text")].map(t => Number(t.getAttribute("x")));
        }, id);
        assert(tipX.length === 5 && new Set(tipX.map(x => x.toFixed(1))).size === 1, `cladogram tips not aligned: ${tipX}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { newick: "((A,B),C" }), id);
        await page.waitForFunction(id => /Newick, character \d+/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a sequence is read from FASTA, coloured by residue, highlighted, and a wrong letter is named", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("sequence"));
        const svg = await pluginSvg(page, id);
        assert(svg.includes("Human insulin B chain"), "FASTA title missing");
        assert((await countInSvg(page, id, "tspan")) === 30, "not one letter per residue");
        assert((await countInSvg(page, id, "rect")) === 3 && svg.includes(">FFY<"), "highlights missing");
        // Lightly tinted and outlined, so letters of the same colour stay readable.
        assert((await countInSvg(page, id, 'rect[fill-opacity="0.22"][stroke]')) === 3, "highlights are not tinted boxes with an outline");
        await pageAwait(page, id => SlideForgePlugins.update(id, { sequence: "ATGCGTAACGTTAGC", highlights: "" }), id);
        const dna = await pluginSvg(page, id);
        assert(/fill="#2e9e44">A</.test(dna) && /fill="#d63a3a">T</.test(dna), "DNA letters not coloured A green, T red");
        await pageAwait(page, id => SlideForgePlugins.update(id, { sequence: "ATGCXT", type: "dna" }), id);
        await page.waitForFunction(id => /“X” at position 5 is not a DNA letter/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: box plots follow Tukey's rules (outliers beyond 1.5 × IQR) and violins draw a density", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("box-plot", { data: "A,B\n1,10\n2,11\n3,12\n4,13\n5,14\n6,15\n7,16\n8,17\n30,18", yMin: "0", yMax: "35" }),
        );
        // Box A: Q1 3, Q3 7, so 30 is beyond 7 + 6 and is the only outlier; its whisker ends at 8.
        const marks = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            const ticks = [...doc.querySelectorAll("text")].filter(t => /^\d+$/.test(t.textContent)).map(t => ({ v: Number(t.textContent), y: Number(t.getAttribute("y")) }));
            const labelShift = Number(doc.querySelector("text").getAttribute("font-size")) / 0.85 * 0.3;
            return { ticks, labelShift, outliers: doc.querySelectorAll("circle").length, boxes: [...doc.querySelectorAll("rect[fill-opacity]")].map(r => ({ top: Number(r.getAttribute("y")), height: Number(r.getAttribute("height")) })) };
        }, id);
        assert(marks.outliers === 1, `${marks.outliers} outliers drawn`);
        // The axis scale from its two lowest ticks (their step depends on the box's size).
        const [first, second] = [...marks.ticks].sort((a, b) => a.v - b.v);
        const perUnit = (first.y - second.y) / (second.v - first.v);
        const boxA = marks.boxes[0];
        const fontShift = marks.labelShift; // tick labels sit 0.3 em below their line
        const q3 = first.v + (first.y - fontShift - boxA.top) / perUnit;
        assert(Math.abs(boxA.height / perUnit - 4) < 0.2, `box A spans ${boxA.height / perUnit} units, not Q3 − Q1 = 4`);
        assert(Math.abs(q3 - 7) < 0.6, `box A's top is at ${q3.toFixed(2)}, not Q3 = 7`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { kind: "violin" }), id);
        assert((await countInSvg(page, id, 'path[fill-opacity="0.35"]')) === 2, "no violin shapes");
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "A,B\n1,x" }), id);
        await page.waitForFunction(id => /Column “B”, value 1: “x” is not a number/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a forest plot draws squares by weight, a pooled diamond, and keeps a log axis inside the data", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("forest-plot"));
        const result = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            const squares = [...doc.querySelectorAll("rect")].map(r => Number(r.getAttribute("width")));
            const tickValues = [...doc.querySelectorAll("text")].filter(t => /^[\d.]+$/.test(t.textContent)).map(t => Number(t.textContent));
            return { squares, diamonds: doc.querySelectorAll("path[fill]").length, tickValues, text: doc.documentElement.textContent };
        }, id);
        assert(result.squares.length === 5 && result.diamonds === 1, `squares ${result.squares.length}, diamonds ${result.diamonds}`);
        // Chen (weight 30) has the biggest square, Diaz (12) the smallest.
        assert(result.squares[2] === Math.max(...result.squares) && result.squares[3] === Math.min(...result.squares), `squares not sized by weight: ${result.squares}`);
        assert(result.tickValues.length >= 3 && result.tickValues.every(v => v >= 0.36 && v <= 1.15), `log ticks outside the data: ${result.tickValues}`);
        assert(result.text.includes("0.76 [0.66, 0.87]"), "values column missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "A,-0.2,-0.5,0.1" }), id);
        await page.waitForFunction(id => /log scale needs positive values/.test(getPluginElementError(id)), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { scale: "linear", nullValue: 0 }), id);
        await page.waitForFunction(id => !getPluginElementError(id), id);
        await page.close();
    });

    await test("Plugins: RDKit draws a structure in its worker, highlights a SMARTS match, labels stereo and adds a property card", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("rdkit", { smiles: "C[C@H](N)C(=O)O", highlight: "C(=O)O", card: "below" }, { ask: false }));
        const svg = await pluginSvg(page, id);
        assert(/class=["']CIP_Code/.test(svg), "no R/S label");
        const ink = await page.evaluate(() => getPresentationTheme().defaultTextColor.toLowerCase());
        assert(new RegExp(`class=["']CIP_Code[^>]*fill=["']${ink}`, "i").test(svg), "the R/S label is not in the theme's text colour");
        assert(/#fbbf24/i.test(svg), "the SMARTS match is not highlighted");
        const card = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return [...doc.documentElement.children].filter(node => node.nodeName === "text").map(t => t.textContent).join(" | ");
        }, id);
        assert(card.includes("C₃H₇NO₂") && card.includes("89.09 g/mol") && card.includes("TPSA"), `property card: ${card}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { highlight: "[[[" }), id);
        await page.waitForFunction(id => /not a valid SMARTS/.test(getPluginElementError(id)), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { highlight: "", smiles: "C1CC(" }), id);
        await page.waitForFunction(id => /RDKit could not read/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: an energy diagram draws a reaction profile with dashed connectors, and Jablonski levels with transitions", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("energy-levels"));
        assert((await countInSvg(page, id, 'line[stroke-width="3"]')) === 5, "not one level bar per state");
        assert((await countInSvg(page, id, "line[stroke-dasharray]")) === 4, "states not joined by dashed connectors");
        const profile = await pluginSvg(page, id);
        assert(profile.includes(">+18.4<") && profile.includes(">−9.6<") && profile.includes(">Intermediate<"), "energies or names missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { kind: "levels" }), id);
        assert((await countInSvg(page, id, 'line[stroke-width="3"]')) === 4, "not one bar per level");
        assert((await countInSvg(page, id, 'line[stroke-width="2"]')) === 5, "not one arrow per transition");
        assert((await countInSvg(page, id, 'line[stroke-width="2"][stroke-dasharray]')) === 2, "IC and ISC are not dashed");
        await pageAwait(page, id => SlideForgePlugins.update(id, { transitions: "S0,S9,absorption" }), id);
        await page.waitForFunction(id => /Transitions, row 1: “S9” is not one of the levels/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a gel places bands by the log of their size between ladder bands, and keeps empty lanes", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("gel"));
        const gel = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            const bands = [...doc.querySelectorAll("rect[fill-opacity]")].map(r => ({ x: Number(r.getAttribute("x")), y: Number(r.getAttribute("y")) + Number(r.getAttribute("height")) / 2 }));
            const labels = Object.fromEntries([...doc.querySelectorAll("text")].map(t => [t.textContent, Number(t.getAttribute("y"))]));
            return { bands, labels };
        }, id);
        assert(gel.bands.length === 14, `${gel.bands.length} bands (10 ladder + 4 sample)`);
        assert(["Ladder", "Uncut", "EcoRI", "PCR", "No template"].every(name => name in gel.labels), "lane names missing");
        const ladderX = Math.min(...gel.bands.map(b => b.x));
        // The ladder's own bands, top to bottom (sizes whose labels would overlap are not labelled).
        const ladderBands = gel.bands.filter(b => b.x <= ladderX + 1).sort((a, b) => a.y - b.y);
        const ladderSizes = [10000, 8000, 6000, 5000, 4000, 3000, 2000, 1500, 1000, 500];
        const ladderY = size => ladderBands[ladderSizes.indexOf(size)].y;
        assert(["10000", "500"].every(size => size in gel.labels), "the ladder's end sizes are not labelled");
        const samples = gel.bands.filter(b => b.x > ladderX + 1).sort((a, b) => a.y - b.y);
        // 5200 bp runs between the 6000 and 5000 bands, 750 bp between 1000 and 500.
        assert(samples[0].y > ladderY(6000) && samples[0].y < ladderY(5000), "5200 bp band misplaced");
        assert(samples.at(-1).y > ladderY(1000) && samples.at(-1).y < ladderY(500), "750 bp band misplaced");
        // Log spacing: the 10 000 → 5 000 gap equals the 1 000 → 500 gap (both halve the size).
        const halving = [ladderY(5000) - ladderY(10000), ladderY(500) - ladderY(1000)];
        assert(Math.abs(halving[0] - halving[1]) < 1.5, `bands not placed by log size: ${halving}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { ladder: "protein", samples: "Lysate,62,0.8" }), id);
        assert((await pluginSvg(page, id)).includes(">kDa<"), "protein ladder without kDa");
        await pageAwait(page, id => SlideForgePlugins.update(id, { samples: "Lane,Size\nA,big" }), id);
        await page.waitForFunction(id => /Row 2: “big” is not a band size/.test(getPluginElementError(id)), id);
        await page.close();
    });

    // The parsed drawing of a plugin element, for measuring what it drew.
    const pluginSvgQuery = (page, id, script) =>
        page.evaluate(
            ([id, script]) => {
                const el = state.slides.flatMap(slide => slide.elements).find(e => e.id === id);
                const svg = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml").documentElement;
                return new Function("svg", script)(svg);
            },
            [id, script],
        );

    await test("Plugins: a plasmid map draws features across the origin and keeps its labels apart", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("plasmid-map", {
                name: "pTest",
                length: 5000,
                features: "Name,Start,End,Strand\nKanR,4500,600,+\nGFP,1200,1920,+\nrep,2500,3800,-",
                sites: "Name,Position\nBamHI,1\nNotI,10\nXhoI,20\nPstI,30\nSalI,4990",
            }),
        );
        const drawn = await pluginSvgQuery(
            page,
            id,
            `const labels = [...svg.querySelectorAll("text")].filter(t => t.getAttribute("text-anchor") !== "middle");
             return {
                 features: svg.querySelectorAll("path[fill^='#']").length,
                 text: svg.textContent,
                 sides: ["start", "end"].map(side => labels.filter(t => t.getAttribute("text-anchor") === side).map(t => Number(t.getAttribute("y"))).sort((a, b) => a - b)),
                 size: Number(labels[0].getAttribute("font-size")),
             };`,
        );
        assert(drawn.features === 3, `${drawn.features} feature arcs`);
        assert(["pTest", "5,000 bp", "KanR", "BamHI (1)", "SalI (4990)"].every(text => drawn.text.includes(text)), `labels: ${drawn.text}`);
        // Five sites within 30 bp of the origin: their labels may not sit on top of one another.
        drawn.sides.forEach(ys => ys.slice(1).forEach((y, i) => assert(y - ys[i] >= drawn.size * 1.2 - 0.5, `labels ${ys[i]} and ${y} overlap`)));
        await pageAwait(page, id => SlideForgePlugins.update(id, { features: "Name,Start,End\nX,10,6000" }), id);
        await page.waitForFunction(id => /positions must be from 1 to 5000/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a sequence logo stacks letters by information content, with the small-sample correction", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        // Eight sequences; column 3 is all T: 2 bits minus the correction 3 / (2 ln 2 × 8) ≈ 0.27.
        const id = await pageAwait(page, () => insertPluginElement("sequence-logo"));
        const measure = () =>
            pluginSvgQuery(
                page,
                id,
                `const tick = value => Number([...svg.querySelectorAll("text")].find(t => t.textContent === String(value) && t.getAttribute("text-anchor") === "end").getAttribute("y"));
                 const perBit = (tick(0) - tick(1));
                 const letters = [...svg.querySelectorAll("text[transform*=scale]")].map(t => {
                     const [, x, y, sx, sy] = t.getAttribute("transform").match(/translate\\(([\\d.]+) ([\\d.]+)\\) scale\\(([\\d.]+) ([\\d.]+)\\)/).map(Number);
                     return { letter: t.textContent, x, bits: (sy * 100 * 0.716) / perBit };
                 });
                 return { letters, perBit };`,
            );
        const bits = await measure();
        const columnThree = bits.letters.filter(l => l.letter === "T").sort((a, b) => b.bits - a.bits)[0];
        const expected = 2 - 3 / (2 * Math.LN2 * 8);
        assert(Math.abs(columnThree.bits - expected) < 0.02, `all-T column is ${columnThree.bits.toFixed(3)} bits, expected ${expected.toFixed(3)}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { correction: false }), id);
        const plain = await measure();
        assert(Math.abs(Math.max(...plain.letters.map(l => l.bits)) - 2) < 0.02, "without correction an all-T column is not 2 bits");
        await pageAwait(page, id => SlideForgePlugins.update(id, { sequences: "ACGT\nACG" }), id);
        await page.waitForFunction(id => /Sequence 2 has 3 letters, the first has 4/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a domain diagram draws domains to scale, names that do not fit outside, sites and a ruler", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("domain-architecture", {
                name: "",
                length: 1000,
                domains: "Name,Start,End,Colour,Shape\nKinase domain,201,600,,box\nA very long domain name,900,920,,oval",
                sites: "Position,Label\n100,S100\n105,T105\n110,Y110",
            }),
        );
        const drawn = await pluginSvgQuery(
            page,
            id,
            `const rects = [...svg.querySelectorAll("rect")];
             const text = name => [...svg.querySelectorAll("text")].find(t => t.textContent === name);
             const ruler = name => Number(text(name).getAttribute("x"));
             const sites = ["S100", "T105", "Y110"].map(name => ({ y: Number(text(name).getAttribute("y")), x: Number(text(name).getAttribute("x")), w: text(name).textContent.length * Number(text(name).getAttribute("font-size")) * 0.5 }));
             return {
                 rects: rects.map(r => ({ x: Number(r.getAttribute("x")), w: Number(r.getAttribute("width")), y: Number(r.getAttribute("y")), h: Number(r.getAttribute("height")), rx: Number(r.getAttribute("rx")) })),
                 one: ruler("1"), thousand: ruler("1000"),
                 inside: Number(text("Kinase domain").getAttribute("y")),
                 outside: Number(text("A very long domain name").getAttribute("y")),
                 sites,
                 dots: svg.querySelectorAll("circle").length,
             };`,
        );
        const perResidue = (drawn.thousand - drawn.one) / 999;
        const kinase = drawn.rects[0];
        assert(Math.abs(kinase.x - (drawn.one + 200 * perResidue)) < 1 && Math.abs(kinase.w - 399 * perResidue) < 1, "the kinase domain is not drawn to scale");
        assert(drawn.rects[1].rx >= drawn.rects[1].w / 2 - 0.1, "the oval domain is not an oval");
        assert(drawn.outside > kinase.y + kinase.h && drawn.inside < kinase.y + kinase.h, "a long name that does not fit was not put below its domain");
        // Close sites: labels spread apart on one row (stacked rows put sticks through the labels below).
        const apart = drawn.sites.slice(1).every((site, i) => site.x - site.w / 2 >= drawn.sites[i].x + drawn.sites[i].w / 2);
        assert(drawn.dots === 3 && apart, `close sites' labels overlap: ${JSON.stringify(drawn.sites)}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { domains: "X,10,2000" }), id);
        await page.waitForFunction(id => /Domains, row 1: positions must be from 1 to 1000/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a two-set Venn diagram is area-proportional, and three sets can be counted from lists", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("venn", { mode: "counts", data: "Region,Count\nA,420\nB,180\nA&B,95" }));
        const circles = await pluginSvgQuery(page, id, `return [...svg.querySelectorAll("circle")].map(c => ({ x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")), r: Number(c.getAttribute("r")) }));`);
        const [a, b] = circles;
        const overlap = (r1, r2, d) =>
            r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1)) +
            r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2)) -
            0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
        const shared = overlap(a.r, b.r, Math.hypot(a.x - b.x, a.y - b.y)) / (Math.PI * a.r * a.r);
        assert(Math.abs((a.r * a.r) / (b.r * b.r) - 515 / 275) < 0.03, `circle areas ${(a.r * a.r) / (b.r * b.r)} are not 515 : 275`);
        assert(Math.abs(shared - 95 / 515) < 0.01, `the overlap is ${shared.toFixed(3)} of A, not ${(95 / 515).toFixed(3)}`);
        const labels = await pluginSvgQuery(page, id, `return svg.textContent;`);
        assert(["420", "95", "180", "A (515)", "B (275)"].every(text => labels.includes(text)), `labels: ${labels}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { mode: "lists", data: "Mouse,Human,Fish\nTP53,TP53,TP53\nBRCA1,BRCA1,MYC\nMYC,EGFR,SOX2\nSOX2,MYC,\n,SOX2," }), id);
        const three = await pluginSvgQuery(page, id, `return { circles: svg.querySelectorAll("circle").length, counts: [...svg.querySelectorAll("text[font-weight='700']")].map(t => t.textContent).sort(), names: svg.textContent };`);
        // Mouse only: 0; Human only: EGFR; Fish only: 0; Mouse & Human: BRCA1; all three: TP53, MYC, SOX2.
        assert(three.circles === 3 && JSON.stringify(three.counts) === JSON.stringify(["0", "0", "0", "0", "1", "1", "3"]), `three-set counts: ${three.counts}`);
        assert(three.names.includes("Mouse (4)") && three.names.includes("Human (5)") && three.names.includes("Fish (3)"), `set totals: ${three.names}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { mode: "counts", data: "A,1\nB,1\nC,1\nD,1" }), id);
        await page.waitForFunction(id => /two or three sets; the table names 4/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("workflow: alignment, distribution and fit respect geometry and locks", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            const shape = (id, x, y, locked = false) => ({ id, type: "shape", shapeType: "rectangle", x, y, width: "100px", height: "80px", locked, styles: {} });
            slide.elements = [shape("wf-a", 100, 120), shape("wf-b", 300, 220), shape("wf-c", 700, 320), shape("wf-lock", 800, 400, true)];
            state.selectedIds = ["wf-a", "wf-b", "wf-c", "wf-lock"];
            renderSlidesFromState();
            distributeSelection("horizontal");
            const distributed = state.slides[currentSlideIndex].elements.map(el => el.x);
            undo();
            const restored = state.slides[currentSlideIndex].elements.map(el => el.x);
            state.selectedIds = ["wf-a"];
            alignSelection("center", "slide");
            const centred = state.slides[currentSlideIndex].elements[0].x;
            fitSelectionToContentArea();
            const fitted = state.slides[currentSlideIndex].elements[0];
            return { distributed, restored, centred, expected: (getPresentationPageSetupConfig().width - 100) / 2,
                fitted: { x: fitted.x, y: fitted.y, width: parseFloat(fitted.width), height: parseFloat(fitted.height) },
                locked: state.slides[currentSlideIndex].elements[3].x };
        });
        assert(JSON.stringify(result.distributed) === "[100,400,700,800]", JSON.stringify(result));
        assert(JSON.stringify(result.restored) === "[100,300,700,800]" && result.locked === 800, JSON.stringify(result));
        assert(result.centred === result.expected && result.fitted.width > 100 && result.fitted.y >= 0, JSON.stringify(result));
        await showPanelTab(page, "Arrange");
        // "Align to" is folded under its current choice.
        await page.locator('#properties-panel details[data-section="align-reference"] > summary').click();
        await page.locator("#prop-align-reference").selectOption("slide");
        await page.locator('#properties-panel .prop-align-btn[aria-label="Align left"]').click();
        assert(await page.evaluate(() => getSelectedElementData().x === 0), "Arrange controls did not align to the slide");
        await page.close();
    });

    await test("workflow: new media fills a content placeholder below the title", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            const title = slide.elements.find(el => el.placeholderRole === "title" || el.placeholder === "Click to add title");
            addElement("molecule");
            const molecule = slide.elements.find(el => el.type === "molecule");
            return { width: parseFloat(molecule.width), y: molecule.y,
                titleBottom: title.y + parseFloat(title.height),
                hasPlaceholder: slide.elements.some(el => el.placeholderRole === "content"),
                mode: molecule.moleculeBackgroundMode, color: molecule.styles.backgroundColor,
                expected: moleculeFogColor(slide) };
        });
        assert(result.width > 620 && result.y >= result.titleBottom && !result.hasPlaceholder, JSON.stringify(result));
        assert(result.mode === "theme" && result.color === result.expected, JSON.stringify(result));
        await page.close();
    });

    await test("workflow: plots follow light-dark-light themes and preserve chosen colours", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const result = await page.evaluate(async () => {
            const plots = SlideForgePlugins.list().filter(plugin => plugin.insert?.fill);
            const rows = [];
            for (const plugin of plots) {
                const el = { pluginId: plugin.id, pluginData: plugin.defaultData, width: "900px", height: "500px" };
                state.presentationTheme = "blank";
                const light = await drawPluginElement(el);
                state.presentationTheme = "graphite";
                const dark = await drawPluginElement(el);
                state.presentationTheme = "blank";
                const restored = await drawPluginElement(el);
                rows.push({ id: plugin.id, changed: light.key !== dark.key, restored: restored.dataUrl === light.dataUrl });
            }
            const plugin = getSlidePlugin("energy-levels");
            const el = { pluginId: plugin.id, pluginData: { ...plugin.defaultData, color: "#c12345" }, width: "900px", height: "500px" };
            state.presentationTheme = "graphite";
            const chosen = decodeURIComponent((await drawPluginElement(el)).dataUrl);
            state.presentationTheme = "blank";
            return { rows, chosen: chosen.includes("#c12345") };
        });
        assert(result.rows.length >= 10 && result.rows.every(row => row.changed && row.restored), JSON.stringify(result));
        assert(result.chosen, "explicit plot colour lost on theme change");
        await page.close();
    });

    await test("workflow: late plugin drawings cannot overwrite a newer theme", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => {
            window.__wfDraws = {};
            SlideForgePlugins.register({ id: "wf-delayed", name: "Delayed", defaultSize: { width: 500, height: 300 },
                render(data, context) { return new Promise(resolve => { window.__wfDraws[context.textColor] = () => resolve(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300"><text x="10" y="30" fill="${context.textColor}">Theme</text></svg>`); }); } });
            state.slides[currentSlideIndex].elements.push({ id: "wf-delayed-el", type: "plugin", pluginId: "wf-delayed", pluginData: {}, x: 100, y: 150, width: "500px", height: "300px", styles: {} });
            state.presentationTheme = "blank";
            renderSlidesFromState();
        });
        await page.waitForFunction(() => window.__wfDraws[PRESENTATION_THEMES.blank.defaultTextColor]);
        await page.evaluate(() => changePresentationTheme("graphite"));
        await page.waitForFunction(() => window.__wfDraws[PRESENTATION_THEMES.graphite.defaultTextColor]);
        await page.evaluate(() => window.__wfDraws[PRESENTATION_THEMES.graphite.defaultTextColor]());
        await page.waitForFunction(() => decodeURIComponent(_findPluginElementInState("wf-delayed-el").pluginPreview).includes(PRESENTATION_THEMES.graphite.defaultTextColor));
        await page.evaluate(() => window.__wfDraws[PRESENTATION_THEMES.blank.defaultTextColor]());
        await page.waitForTimeout(200);
        assert(await page.evaluate(() => decodeURIComponent(_findPluginElementInState("wf-delayed-el").pluginPreview).includes(PRESENTATION_THEMES.graphite.defaultTextColor)), "late light drawing replaced dark drawing");
        await page.close();
    });

    await test("workflow: plot surfaces are opaque by default and explicit transparency survives export", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => addSlide());
        const id = await pageAwait(page, () => insertPluginElement("function-plot", null, { ask: false }));
        const initial = await page.evaluate(id => {
            const el = _findPluginElementInState(id);
            return { font: el.pluginData.fontSize, mode: el.pluginSurfaceMode, color: el.styles.backgroundColor,
                expected: getPresentationTheme().surfaceColor, width: parseFloat(el.width) };
        }, id);
        assert(initial.font >= 18 && initial.mode === "theme" && initial.color === initial.expected && initial.width > 900, JSON.stringify(initial));
        await showPanelTab(page, "Style");
        await page.locator("#prop-plugin-surface").selectOption("transparent");
        const result = await page.evaluate(async id => {
            changePresentationTheme("graphite");
            const snapshot = getPersistableState();
            await replacePluginElementsWithPictures(snapshot);
            const el = snapshot.slides.flatMap(slide => slide.elements).find(el => el.id === id);
            const stored = _findPluginElementInState(id);
            return { color: stored.styles.backgroundColor, exported: el.styles.backgroundColor,
                savedMode: sanitizePluginElementFields(stored).pluginSurfaceMode };
        }, id);
        assert(result.color === "transparent" && result.exported === "transparent" && result.savedMode === "transparent", JSON.stringify(result));
        await page.close();
    });

    await test("workflow: molecule backgrounds match the slide and retain explicit choices", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addElement("molecule"); });
        await showPanelTab(page, "Content");
        const initial = await page.locator("#prop-molecule-bg-mode").inputValue();
        assert(initial === "theme", `new molecule background: ${initial}`);
        await page.evaluate(() => changePresentationTheme("graphite"));
        const dark = await page.evaluate(() => {
            const el = getSelectedElementData();
            return { color: el.styles.backgroundColor, expected: moleculeFogColor(state.slides[currentSlideIndex]) };
        });
        assert(dark.color === dark.expected, JSON.stringify(dark));
        await showPanelTab(page, "Content");
        await page.locator("#prop-molecule-bg-mode").selectOption("custom");
        await page.locator("#prop-molecule-bg").evaluate(input => { input.value = "#e8d1b1"; input.dispatchEvent(new Event("change", { bubbles: true })); });
        await page.evaluate(() => changePresentationTheme("blank"));
        const custom = await page.evaluate(() => getSelectedElementData().styles.backgroundColor);
        assert(custom === "#e8d1b1", `custom molecule colour changed: ${custom}`);
        await showPanelTab(page, "Content");
        await page.locator("#prop-molecule-bg-mode").selectOption("transparent");
        const saved = await page.evaluate(() => {
            const id = getSelectedElementData().id;
            const snapshot = getPersistableState();
            const el = snapshot.slides.flatMap(slide => slide.elements).find(el => el.id === id);
            return { mode: el.moleculeBackgroundMode, color: el.styles.backgroundColor };
        });
        assert(saved.mode === "transparent" && saved.color === "transparent", JSON.stringify(saved));
        await page.close();
    });

    await test("workflow: sidebar subscript formats selected formula characters", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => addElement("text"));
        await page.keyboard.type("H2O");
        await page.evaluate(() => {
            const host = document.querySelector(".editing-text .text-element-content");
            const text = [...host.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
            const range = document.createRange();
            range.setStart(text, 1); range.setEnd(text, 2);
            window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
            captureInlineSelection();
        });
        await showPanelTab(page, "Style");
        await page.locator("#prop-subscript").click();
        const result = await page.evaluate(() => {
            const el = getSelectedElementData();
            return { content: el.content, document: JSON.stringify(el.textDocument), html: renderTextContent(el) };
        });
        assert(result.document.includes('"subscript"') && /sub|vertical-align:sub/.test(result.html), JSON.stringify(result));
        assert(!result.content.includes("undefined"), JSON.stringify(result));
        await page.close();
    });

    await test("Field study: nonnegative curve-fit data does not extrapolate before zero", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const ranges = await page.evaluate(async () => {
            const plugin = getSlidePlugin("curve-fit");
            const context = _pluginRenderContext(plugin, { width: "600px", height: "400px" });
            const ranges = [];
            const niceTicks = context.niceTicks;
            context.niceTicks = (low, high, count) => {
                ranges.push([low, high]);
                return niceTicks(low, high, count);
            };
            await plugin.render(normalizePluginData(plugin, {
                model: "linear", xScale: "linear", data: "Time,Signal\n0,1\n1,3\n2,5\n3,7",
            }), context);
            return ranges;
        });
        assert(ranges.length >= 2 && ranges[1][0] === 0, `negative time range: ${JSON.stringify(ranges)}`);
        await page.close();
    });

    await test("Field study: exported titles keep the editor's fitted size", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const title = state.slides[0].elements[0];
            title.content = "Observing a complete photonic band gap in a 2D silicon crystal";
            title.width = "500px";
            delete title.textDocument;
            renderSlidesFromState();
            await document.fonts.ready;
            const node = document.getElementById(title.id);
            syncTextBoxLayout(node, title);
            const editorSize = parseFloat(getComputedStyle(node.querySelector(".text-element-content")).fontSize);
            const snapshot = getPersistableState();
            fillMeasuredTextHeights(snapshot);
            const exportedSize = parseFloat(snapshot.slides[0].elements[0].styles.fontSize);
            return { editorSize, exportedSize, storedSize: parseFloat(title.styles.fontSize) };
        });
        assert(result.editorSize < result.storedSize && Math.abs(result.exportedSize - result.editorSize) < 0.2, JSON.stringify(result));
        await page.close();
    });

    await test("Field study: shorter pathways span the plot and domain labels stay in view", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const result = await page.evaluate(async () => {
            const render = async (id, data, width, height) => {
                const plugin = getSlidePlugin(id);
                const svg = await plugin.render(normalizePluginData(plugin, data), _pluginRenderContext(plugin, { width, height }));
                return new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
            };
            const energy = await render("energy-levels", { profile: "R,0,Long\nI,5,Long\nP,-5,Long\nR,0,Short\nP,-5,Short" }, "600px", "300px");
            const domain = await render("domain-architecture", { name: "", domains: "Long domain alpha,300,302\nLong domain beta,303,305\nLong domain gamma,306,308\nLong domain delta,309,311", sites: "" }, "600px", "100px");
            const bars = [...energy.querySelectorAll('line[stroke-width="3"]')];
            return { ends: [bars[2], bars[4]].map(t => Number(t.getAttribute("x2"))),
                domainHeight: domain.viewBox.baseVal.height,
                lowerLabels: [...domain.querySelectorAll("text")].map(t => Number(t.getAttribute("y"))) };
        });
        assert(result.ends.length === 2 && Math.min(...result.ends) > 400 && Math.abs(result.ends[0] - result.ends[1]) < 1, `short pathway squeezed: ${JSON.stringify(result)}`);
        assert(result.lowerLabels.every(y => y < result.domainHeight), `clipped domain labels: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("Field study: recovery distinguishes an in-flight save from a conflicting edit", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            const oldState = getPersistableState();
            const newer = JSON.parse(JSON.stringify(oldState));
            newer.slides[0].elements[0].content = "latest typing";
            const backup = { presentationId: "recovery-test", autosaveVersion: 10, state: newer,
                pendingFingerprints: [_stateHash(JSON.stringify(oldState))] };
            const recovered = _takeUnsavedBackup(backup, "recovery-test", 11, oldState);
            const conflicting = { ...oldState, presentationTheme: "graphite" };
            const rejected = _takeUnsavedBackup(backup, "recovery-test", 11, conflicting);
            return { recovered: recovered?.state.slides[0].elements[0].content, rejected };
        });
        assert(result.recovered === "latest typing" && result.rejected === null, JSON.stringify(result));
        await page.close();
    });

    await test("A deck too big for localStorage keeps its unsaved backup in IndexedDB, never an older copy", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const settle = () => _unsavedBackupDbRun("readonly", store => store.count());
            const withContent = text => {
                const copy = JSON.parse(JSON.stringify(getPersistableState()));
                copy.slides[0].elements[0].content = text;
                return copy;
            };
            currentPresentationId = "idb-backup-test";
            // A small deck: localStorage.
            _writeUnsavedBackup({ autosaveVersion: 4, state: withContent("small") });
            await settle();
            const small = { inLocal: Boolean(localStorage.getItem(_unsavedBackupKey("idb-backup-test"))),
                read: (await _readUnsavedBackup("idb-backup-test"))?.state.slides[0].elements[0].content };
            // Then it grows past the quota (simulated: localStorage refuses the backup), with typing kept meanwhile.
            localStorage.setItem(UNSAVED_TYPING_STORAGE_KEY, JSON.stringify({ scope: "idb-backup-test", elements: {} }));
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (key === _unsavedBackupKey("idb-backup-test")) throw new DOMException("full", "QuotaExceededError");
                return setItem.call(this, key, value);
            };
            try {
                _writeUnsavedBackup({ autosaveVersion: 5, state: withContent("grown") });
            } finally {
                Storage.prototype.setItem = setItem;
            }
            const staleLeftAtOnce = localStorage.getItem(_unsavedBackupKey("idb-backup-test"));
            await settle();
            const big = await _readUnsavedBackup("idb-backup-test");
            const typingLeft = localStorage.getItem(UNSAVED_TYPING_STORAGE_KEY);
            const recovered = _takeUnsavedBackup(big, "idb-backup-test", 5, null);
            await settle();
            const afterTake = await _readUnsavedBackup("idb-backup-test");
            // Clearing after a save removes it from IndexedDB too.
            _writeUnsavedBackup({ autosaveVersion: 6, state: withContent("x".repeat(10)) });
            Storage.prototype.setItem = function (key, value) {
                if (key === _unsavedBackupKey("idb-backup-test")) throw new DOMException("full", "QuotaExceededError");
                return setItem.call(this, key, value);
            };
            try {
                _writeUnsavedBackup({ autosaveVersion: 6, state: withContent("again") });
            } finally {
                Storage.prototype.setItem = setItem;
            }
            _clearUnsavedBackup("idb-backup-test");
            await settle();
            const afterClear = await _readUnsavedBackup("idb-backup-test");
            return { small, staleLeftAtOnce, big: big?.state.slides[0].elements[0].content, bigVersion: big?.autosaveVersion,
                typingLeft, recovered: recovered?.state.slides[0].elements[0].content, afterTake, afterClear };
        });
        assert(result.small.inLocal && result.small.read === "small", `small deck: ${JSON.stringify(result)}`);
        assert(result.staleLeftAtOnce === null, `the older localStorage copy was left: ${JSON.stringify(result)}`);
        assert(result.big === "grown" && result.bigVersion === 5 && result.typingLeft === null, `IndexedDB copy: ${JSON.stringify(result)}`);
        assert(result.recovered === "grown" && result.afterTake === null && result.afterClear === null, `take/clear: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("Unsaved backups are kept per project, and one from before that change is still read", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const withContent = text => {
                const copy = JSON.parse(JSON.stringify(getPersistableState()));
                copy.slides[0].elements[0].content = text;
                return copy;
            };
            const real = currentPresentationId;
            const read = async id => (await _readUnsavedBackup(id))?.state.slides[0].elements[0].content ?? null;
            try {
                // Two projects open in two tabs share localStorage: each backup used to replace the other.
                currentPresentationId = "slot-a";
                _writeUnsavedBackup({ autosaveVersion: 1, state: withContent("deck a") });
                currentPresentationId = "slot-b";
                _writeUnsavedBackup({ autosaveVersion: 1, state: withContent("deck b") });
                const both = { a: await read("slot-a"), b: await read("slot-b") };
                _clearUnsavedBackup("slot-b");
                const afterClear = { a: await read("slot-a"), b: await read("slot-b") };
                _clearUnsavedBackup("slot-a");
                // Written by a version with one slot for every project.
                localStorage.setItem(UNSAVED_BACKUP_STORAGE_KEY, JSON.stringify({ presentationId: "slot-c", autosaveVersion: 1, state: withContent("deck c") }));
                const old = { own: await read("slot-c"), other: await read("slot-a") };
                const taken = _takeUnsavedBackup(await _readUnsavedBackup("slot-c"), "slot-c", 1, null);
                return { both, afterClear, old, taken: Boolean(taken), oldLeft: localStorage.getItem(UNSAVED_BACKUP_STORAGE_KEY) };
            } finally {
                currentPresentationId = real;
            }
        });
        assert(result.both.a === "deck a" && result.both.b === "deck b", `one backup replaced the other: ${JSON.stringify(result)}`);
        assert(result.afterClear.a === "deck a" && result.afterClear.b === null, `clearing one project's backup: ${JSON.stringify(result)}`);
        assert(result.old.own === "deck c" && result.old.other === null && result.taken && result.oldLeft === null, `single-slot backup: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("deck 2: plugin search puts the best match first; fit to content widens a table without stretching its rows; shape words contrast with the fill", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await clickTool(page, "button[title='Plugins']");
        await page.keyboard.type("scale bar");
        await page.waitForTimeout(300);
        const first = await page.evaluate(() => document.querySelector("#plugin-insert-menu [data-plugin-insert]")?.dataset.pluginInsert);
        await page.keyboard.press("Escape");
        assert(first === "scale-bar", `first match for "scale bar": ${first}`);
        const table = await page.evaluate(() => {
            addSlide();
            const s = state.slides[currentSlideIndex];
            s.elements = s.elements.filter(e => e.placeholderRole !== "content");
            renderSlidesFromState();
            addElement("table");
            const t = s.elements.find(e => e.type === "table");
            t.height = "480px"; // stretched by hand
            selectElement(t.id, "replace");
            fitSelectionToContentArea();
            const fitted = s.elements.find(e => e.id === t.id);
            return { width: parseFloat(fitted.width), height: parseFloat(fitted.height), rows: fitted.tableData.rowHeights.reduce((a, b) => a + b, 0) };
        });
        assert(table.width > 1000 && Math.abs(table.height - table.rows) < 2, `fitted table: ${JSON.stringify(table)}`);
        const colours = await page.evaluate(() => ["#5faf79", "#9ad1d4", "#3b2a26", "#2563eb"].map(fill => getShapeTextStyle({ styles: { backgroundColor: fill } }).color));
        assert(JSON.stringify(colours) === JSON.stringify(["#172033", "#172033", "#ffffff", "#ffffff"]), `shape words on mid, light, dark, blue fills: ${colours}`);
        await page.close();
    });

    await test("deck 2: a slide redraw while typing keeps the editor and the caret (letters were lost or put first)", async () => {
        const { page } = await openFreshEditor(context);
        const body = async () => page.evaluate(() => JSON.stringify(state.slides[currentSlideIndex].elements.find(e => e.placeholderRole === "content").content).replace(/<[^>]+>/g, ""));
        const start = async () => {
            await page.evaluate(() => addSlide());
            await page.waitForTimeout(300);
            await page.locator(".slides .presentation-slide.present [data-placeholder='Click to add text']").first().click();
        };
        // At the end of the text.
        await start();
        await page.keyboard.type("S");
        await page.evaluate(() => renderSlidesFromState());
        await page.keyboard.type("trong");
        await page.keyboard.press("Escape");
        const end = await body();
        // In the middle, and in a second bullet.
        await start();
        await page.keyboard.type("Sg");
        await page.keyboard.press("ArrowLeft");
        await page.evaluate(() => renderSlidesFromState());
        await page.keyboard.type("tron");
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Ab");
        await page.evaluate(() => renderSlidesFromState());
        await page.keyboard.type("sorption");
        await page.keyboard.press("Escape");
        const middle = await body();
        assert(end.includes('"Strong"') && middle.includes('"Strong"') && middle.includes('"Absorption"'), `after redraws: ${end} / ${middle}`);
        await page.close();
    });

    await test("deck 2: a new table spans the content area, Tab in its last cell adds a row, and its handles sit on its borders", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addElement("table"); });
        await page.waitForTimeout(500);
        const placed = await page.evaluate(() => { const t = state.slides[currentSlideIndex].elements.find(e => e.type === "table"); return { id: t.id, width: parseFloat(t.width), rows: t.tableData.rows, cols: t.tableData.cols }; });
        assert(placed.width >= 700, `table width ${placed.width}`);
        // The last cell, then Tab: a new row, and typing carries on in it.
        const last = page.locator(`.slides [id="${placed.id}"] .table-element-cell[data-row="${placed.rows - 1}"][data-col="${placed.cols - 1}"]`);
        await last.dblclick();
        await page.keyboard.type("end");
        await page.keyboard.press("Tab");
        await page.keyboard.type("next row");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        const after = await page.evaluate(id => { const t = state.slides[currentSlideIndex].elements.find(e => e.id === id).tableData; return { rows: t.rows, first: t.cells.at(-1)[0].text }; }, placed.id);
        assert(after.rows === placed.rows + 1 && after.first === "next row", JSON.stringify(after));
        // The column handles on the column borders at any zoom (they drifted off when the slide was scaled).
        const off = await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const cells = [...node.querySelectorAll("tbody tr:first-child > *")];
            const handles = [...node.querySelectorAll(".table-col-resizer")];
            return handles.map((h, i) => Math.abs((h.getBoundingClientRect().left + h.getBoundingClientRect().width / 2) - cells[i].getBoundingClientRect().right));
        }, placed.id);
        assert(off.length && off.every(d => d < 4), `handles off their borders by ${off.map(d => d.toFixed(1))}`);
        await page.close();
    });

    await test("deck 2: Tab through a plugin's settings keeps the focus after each change; a chart's toolbar does not cover the title", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(async () => { addSlide(); setPropertiesPanelVisible(true, { persist: false }); await SlideForgePlugins.ready; await insertPluginElement("function-plot", null, { ask: false }); });
        await page.waitForTimeout(800);
        await page.locator("#prop-plugin-xMin").click();
        await page.keyboard.press("Control+a");
        await page.keyboard.type("0");
        await page.keyboard.press("Tab");
        await page.waitForTimeout(400);
        const focus = await page.evaluate(() => document.activeElement?.id);
        assert(focus === "prop-plugin-xMax", `focus after Tab: ${focus}`);
        await page.keyboard.press("Control+a");
        await page.keyboard.type("3");
        await page.keyboard.press("Tab");
        await page.waitForTimeout(400);
        const data = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "plugin").pluginData);
        assert(String(data.xMin) === "0" && String(data.xMax) === "3", JSON.stringify(data));
        // A chart under the title: its floating toolbar goes where it hides nothing (below the chart here).
        const overlap = await page.evaluate(() => {
            addSlide();
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            delete title.textDocument;
            title.content = "A long slide title above the chart";
            renderSlidesFromState();
            addChart("bar");
            updateFloatingToolbars();
            const bar = document.getElementById("floating-chart-toolbar").getBoundingClientRect();
            const t = [...document.querySelectorAll(`[id="${title.id}"]`)].find(n => !n.closest("#slide-previews")).getBoundingClientRect();
            return Math.max(0, Math.min(bar.right, t.right) - Math.max(bar.left, t.left)) * Math.max(0, Math.min(bar.bottom, t.bottom) - Math.max(bar.top, t.top));
        });
        assert(overlap === 0, `the chart toolbar covers ${Math.round(overlap)} px² of the title`);
        await page.close();
    });

    await test("deck 2: a crystal or small molecule (no chain) is drawn as balls and sticks, its lone atoms visible", async () => {
        const { page } = await openFreshEditor(context);
        // Rock salt: no bonds are found between the ions; as sticks they were dots.
        const xyz = ["8", "NaCl"].concat([[0, 0, 0, "Na"], [2.82, 0, 0, "Cl"], [0, 2.82, 0, "Cl"], [2.82, 2.82, 0, "Na"], [0, 0, 2.82, "Cl"], [2.82, 0, 2.82, "Na"], [0, 2.82, 2.82, "Na"], [2.82, 2.82, 2.82, "Cl"]].map(([x, y, z, e]) => `${e} ${x} ${y} ${z}`)).join("\n");
        const id = await page.evaluate(data => { addSlide(); _upsertMoleculeElement(createMoleculeElementData({ data, name: "NaCl", format: "xyz" })); renderSlidesFromState(); return state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id; }, xyz);
        const frame = await (await page.locator(`.slides [id="${id}"] iframe`).elementHandle()).contentFrame();
        await frame.waitForFunction(() => window.sfMoleculeViewer?.component()?.reprList?.length, null, { timeout: 20000 });
        await page.waitForTimeout(500);
        const reprs = await frame.evaluate(() => sfMoleculeViewer.component().reprList.map(r => r.repr.type));
        assert(reprs.includes("ball+stick"), `representations: ${reprs}`);
        await page.close();
    });

    await test("audit 2026-10-17: fitting a long table keeps it under the title and says to split it; the split repeats the header", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            delete title.textDocument;
            title.content = "Catalyst screening";
            const cells = [["Catalyst", "Yield (%)"]];
            for (let i = 1; i <= 24; i++) cells.push([`Cat-${i}`, String(50 + i)]);
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            el.tableData = normalizeTableData({ ...el.tableData, rows: cells.length, cols: 2, cells: cells.map(row => row.map(text => ({ text }))), rowHeights: cells.map(() => 44) });
            el.height = `${44 * cells.length}px`;
            renderSlidesFromState();
            return el.id;
        });
        await page.waitForTimeout(400);
        await page.evaluate(id => { selectElement(id, "replace"); fitSelectionToContentArea(); }, id);
        await page.waitForTimeout(1000);
        const fitted = await page.evaluate(id => {
            const slide = state.slides[currentSlideIndex];
            const el = slide.elements.find(e => e.id === id);
            const area = _pluginContentArea(slide, new Set([id]));
            return { y: el.y, areaY: area.y, rows: el.tableData.rows, note: [...document.querySelectorAll(".notification")].some(n => /Split table across slides|Split it into \d+ slides/.test(n.textContent)) };
        }, id);
        // It used to move up over the title with its last rows off the slide.
        assert(fitted.y >= fitted.areaY && fitted.rows === 25 && fitted.note, `fitted: ${JSON.stringify(fitted)}`);
        const parts = await page.evaluate(id => splitTableAcrossSlides(id), id);
        await page.waitForTimeout(500);
        const slides = await page.evaluate(() => state.slides.map(s => {
            const t = s.elements.find(e => e.type === "table");
            if (!t) return null;
            const area = _pluginContentArea(s, new Set([t.id]));
            return { title: String(s.elements.find(e => e.placeholder === "Click to add title")?.content || ""), header: t.tableData.cells[0][0].text, dataRows: t.tableData.rows - 1, fits: t.y + parseFloat(t.height) <= area.y + parseFloat(area.height) + 2 };
        }).filter(Boolean));
        assert(parts >= 2 && slides.length === parts, `parts: ${parts}, ${JSON.stringify(slides)}`);
        assert(slides.every(s => s.header === "Catalyst" && s.fits), `split slides: ${JSON.stringify(slides)}`);
        assert(slides.reduce((n, s) => n + s.dataRows, 0) === 24 && /\(continued\)$/.test(slides[1].title) && !/continued/.test(slides[0].title), `split rows and titles: ${JSON.stringify(slides)}`);
        await page.evaluate(() => undo());
        await page.waitForTimeout(300);
        const undone = await page.evaluate(() => state.slides.filter(s => s.elements.some(e => e.type === "table")).length);
        assert(undone === 1, `undo the split: ${undone} table slides`);
        await page.close();
    });

    await test("audit 2026-10-17: a new chart fills the content area at 18 px and long category names wrap", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(() => {
            addSlide();
            addChart("bar");
            const slide = state.slides[currentSlideIndex];
            const el = slide.elements.find(e => e.type === "chart");
            const area = _pluginContentArea(slide, new Set([el.id]));
            el.chartData.labels = ["Planar n-i-p with spiro-OMeTAD", "Inverted p-i-n with PTAA", "Mesoporous TiO2 scaffold", "Carbon"];
            const config = buildChartJsConfig(el, parseFloat(el.width), parseFloat(el.height));
            return { width: parseFloat(el.width), areaWidth: parseFloat(area.width), font: el.chartStyle.fontSize, labels: config.data.labels, stored: el.chartData.labels[0] };
        });
        assert(out.font === 18 && out.width >= out.areaWidth * 0.9, `chart size: ${JSON.stringify(out)}`);
        // Wrapped for drawing only: the data keeps the name in one piece.
        assert(Array.isArray(out.labels[0]) && out.labels[0].join(" ") === out.stored && out.labels[3] === "Carbon", `labels: ${JSON.stringify(out.labels)}`);
        await page.close();
    });

    await test("audit 2026-10-17: a small molecule fills its view when loaded and after Reset view", async () => {
        const { page } = await openFreshEditor(context);
        const xyz = "3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.467\nH 0.000 -0.757 -0.467";
        const id = await page.evaluate(data => { addSlide(); _upsertMoleculeElement(createMoleculeElementData({ data, name: "water", format: "xyz" })); renderSlidesFromState(); return state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id; }, xyz);
        const frame = await (await page.locator(`.slides [id="${id}"] iframe`).elementHandle()).contentFrame();
        await frame.waitForFunction(() => window.sfMoleculeViewer?.component() && window.sfMoleculeViewer.initialOrientation(), null, { timeout: 20000 });
        await page.waitForTimeout(800);
        const cover = await frame.evaluate(async () => {
            // The share of the canvas the drawn atoms span (water used to be a speck in the middle).
            const measure = () => {
                const c = document.querySelector("canvas");
                const k = document.createElement("canvas");
                k.width = c.width; k.height = c.height;
                const g = k.getContext("2d");
                g.drawImage(c, 0, 0);
                const d = g.getImageData(0, 0, k.width, k.height).data;
                let y0 = 1e9, y1 = -1, x0 = 1e9, x1 = -1;
                for (let y = 0; y < k.height; y += 2) for (let x = 0; x < k.width; x += 2) {
                    const i = (y * k.width + x) * 4;
                    if ([0, 1, 2].some(j => Math.abs(d[i + j] - d[j]) > 24)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
                }
                return Math.max((x1 - x0) / k.width, (y1 - y0) / k.height);
            };
            const first = measure();
            sfMoleculeViewer.stage().viewerControls.zoom(-0.8);
            sfMoleculeViewer.stage().viewer.requestRender();
            await new Promise(r => setTimeout(r, 300));
            window.postMessage({ type: "pptmaker:molecule:reset-view" }, "*");
            await new Promise(r => setTimeout(r, 900));
            return { first, reset: measure() };
        });
        assert(cover.first > 0.5 && cover.first < 0.98 && cover.reset > 0.5 && cover.reset < 0.98, `coverage: ${JSON.stringify(cover)}`);
        await page.close();
    });

    await test("audit 2026-10-17: fitted values carry units from the axis labels: per hour for a rate, y/x for a slope", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("curve-fit", null, { ask: false }));
        const status = async updates => {
            await pageAwait(page, ({ id, updates }) => SlideForgePlugins.update(id, updates), { id, updates });
            return page.evaluate(id => getSlidePlugin("curve-fit").status(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData), id);
        };
        const decay = "t,signal\n0,100\n1,61\n2,37\n3,22\n4,13.5\n5,8.2";
        const hours = await status({ model: "exp-decay", data: decay, xLabel: "Time (h)", yLabel: "Signal (a.u.)" });
        assert(/k [\d.]+ h⁻¹/.test(hours), `rate per hour: ${hours}`);
        const square = await status({ xLabel: "Time [min]" });
        assert(/k [\d.]+ min⁻¹/.test(square), `square brackets: ${square}`);
        const bare = await status({ xLabel: "Time" });
        assert(/k [\d.]+(;|,| \(|$)/.test(bare) && !/⁻¹/.test(bare), `no unit: ${bare}`);
        const line = await status({ model: "linear", data: "x,y\n0,1.1\n1,3.4\n2,5.6\n3,8.2\n4,10.1", xLabel: "Time (s)", yLabel: "Distance (m)" });
        assert(/slope 2\.28 m\/s/.test(line) && /intercept [-\d.]+ m\b/.test(line), `linear units: ${line}`);
        await page.close();
    });

    await test("deck 3: the icon search covers all of Font Awesome and says when nothing matches; PowerPoint gets the icon as a picture", async () => {
        const { page } = await openFreshEditor(context);
        const found = await page.evaluate(() => {
            openIconPicker();
            filterIconPicker("bacteria");
            const bacteria = [...document.querySelectorAll("#icon-grid button")].map(b => b.title);
            filterIconPicker("zzqqxx");
            const empty = document.querySelector("#icon-grid .icon-grid-empty")?.textContent || "";
            closeIconPicker();
            return { bacteria, empty };
        });
        assert(found.bacteria.includes("bacteria") && /No icon matches/.test(found.empty), `icon search: ${JSON.stringify(found)}`);
        const exported = await page.evaluate(() => {
            addSlide();
            _insertIcon({ name: "virus", class: "fa-solid fa-virus" });
            const copy = JSON.parse(JSON.stringify({ slides: [state.slides[currentSlideIndex]] }));
            replaceIconsWithPictures(copy);
            const icon = copy.slides[0].elements.find(e => e.exportedFrom === "icon");
            return icon && { type: icon.type, svg: icon.content.startsWith("data:image/svg+xml"), width: parseFloat(icon.width) };
        });
        // It was an empty text box in PowerPoint (the <i> tag is not text, and the icon font is not there).
        assert(exported?.type === "image" && exported.svg && exported.width > 20, `icon export: ${JSON.stringify(exported)}`);
        await page.close();
    });

    await test("deck 3: a flowchart box placed while its links were half typed moves to its column; a slide whose object was deleted gives the next one the area under the title", async () => {
        const { page } = await openFreshEditor(context);
        const columns = await pageAwait(page, async () => {
            const { createGraphDocument, documentToGraphModel } = await import("/js/mermaid/mermaid-document.js");
            const { ensureSemanticGraphDocument } = await import("/js/graph/schema/migrations.js");
            // As the editor rebuilds the graph from the code at each keystroke: G first linked only from D.
            const step = (source, model) => documentToGraphModel(ensureSemanticGraphDocument(createGraphDocument({ mermaidSource: source, graphModel: model }), { mermaidSource: source }));
            const half = step("flowchart LR\n  A --> B\n  B --> C\n  B --> D\n  C --> E\n  C --> F\n  D --> G", null);
            const full = step("flowchart LR\n  A --> B\n  B --> C\n  B --> D\n  C --> E\n  C --> F\n  D --> G\n  E --> G\n  F --> G", half);
            const x = id => full.nodes.find(n => n.id === id).x;
            return { E: x("E"), F: x("F"), G: x("G") };
        });
        assert(columns.G > columns.E && columns.G > columns.F, `G stayed in the column of E and F: ${JSON.stringify(columns)}`);
        const sizes = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            addChart("bar");
            const first = slide.elements.find(e => e.type === "chart");
            const firstBox = [first.x, first.y, parseFloat(first.width)];
            deleteSelectedElements();
            addChart("line");
            const second = slide.elements.find(e => e.type === "chart");
            return { firstBox, secondBox: [second.x, second.y, parseFloat(second.width)] };
        });
        assert(Math.abs(sizes.secondBox[1] - sizes.firstBox[1]) <= 8 && sizes.secondBox[2] >= sizes.firstBox[2] * 0.9, `after a delete: ${JSON.stringify(sizes)}`);
        await page.close();
    });

    await test("deck 3: a pasted header names the chart's x axis; a pie shows its shares; an equation does not land on the title", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addChart("bar"); return state.selectedIds[0]; });
        await page.waitForTimeout(300);
        await page.evaluate(id => { selectElement(id, "replace"); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); }, id);
        await page.waitForTimeout(300);
        const style = await page.evaluate(id => {
            const box = document.querySelector("#properties-content .chart-row-label");
            const data = new DataTransfer();
            data.setData("text/plain", "MIC (mg/L)\tProducers\tControls\n≤0.125\t0\t104\n0.25\t1\t11\n0.5\t3\t4");
            box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
            return state.slides[currentSlideIndex].elements.find(e => e.id === id).chartStyle;
        }, id);
        assert(style.xTitle === "MIC (mg/L)", `x axis title: ${JSON.stringify(style)}`);
        const labels = await page.evaluate(() => {
            const pie = { chartType: "pie", chartStyle: {}, chartData: { labels: ["A", "B"], datasets: [{ data: [3, 1] }] } };
            const bar = { ...pie, chartType: "bar" };
            const names = el => (buildChartJsConfig(el).plugins || []).map(p => p.id);
            return { pie: chartShowsValueLabels(pie), bar: chartShowsValueLabels(bar), piePlugins: names(pie), barOn: names({ ...bar, chartStyle: { valueLabels: true } }) };
        });
        assert(labels.pie && !labels.bar && labels.piePlugins.includes("sfValueLabels") && labels.barOn.includes("sfValueLabels"), `value labels: ${JSON.stringify(labels)}`);
        // A plot filling the area under the title: the equation goes over the plot, not the title.
        const equation = await pageAwait(page, async () => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            const title = slide.elements.find(e => e.placeholder === "Click to add title");
            delete title.textDocument;
            title.content = "Kinetics";
            renderSlidesFromState();
            await insertPluginElement("curve-fit", null, { ask: false });
            await new Promise(r => setTimeout(r, 300));
            addEquationElement("E = mc^2");
            await new Promise(r => setTimeout(r, 300));
            const eq = slide.elements.find(e => e.type === "equation");
            return { y: eq.y, titleBottom: title.y + parseFloat(title.height) };
        });
        assert(equation.y >= equation.titleBottom - 4, `equation over the title: ${JSON.stringify(equation)}`);
        await page.close();
    });

    await test("deck 3: plugin drawings: plasmid rings, gel labels, heatmap names, whole-day ticks, log ticks, Venn names, a shared y unit", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const add = async (pluginId, data) => {
            const id = await pageAwait(page, pluginId => insertPluginElement(pluginId, null, { ask: false }), pluginId);
            await pageAwait(page, ({ id, data }) => SlideForgePlugins.update(id, data), { id, data });
            return id;
        };
        // Plasmid: a transposon over the gene it carries goes on its own ring.
        const plasmid = await add("plasmid-map", { length: 10000, features: "Name,Start,End,Strand\nTn,1000,5000,+\nbla,2000,3000,+", sites: "" });
        const radii = await pluginSvgQuery(page, plasmid, `
            const c = svg.querySelector("circle");
            const [cx, cy] = [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))];
            return [...svg.querySelectorAll("path")].filter(p => p.getAttribute("fill") && p.getAttribute("fill") !== "none").map(p => {
                const [x, y] = p.getAttribute("d").slice(1).split(/[ A-Z]/).map(Number);
                return Math.round(Math.hypot(x - cx, y - cy));
            });`);
        assert(radii.length === 2 && Math.abs(radii[0] - radii[1]) > 5, `plasmid rings: ${JSON.stringify(radii)}`);
        // Gel: 1000, 900 and 800 bp are not all printed on top of each other; a turned last lane name stays in the box.
        const gel = await add("gel", { ladder: "100bp", samples: "Lane,Size\nEC-014 isolate,438\nEC-007 isolate,621\nNo template,", fontSize: 18 });
        const gelOut = await pluginSvgQuery(page, gel, `
            const width = Number(svg.getAttribute("viewBox").split(" ")[2]);
            const ys = [...svg.querySelectorAll("text")].filter(t => ["1000", "900", "800"].includes(t.textContent)).map(t => Number(t.getAttribute("y")));
            const last = [...svg.querySelectorAll("text")].find(t => t.textContent === "No template");
            const turned = last?.getAttribute("transform")?.match(/translate\\(([\\d.]+)/);
            return { ys, width, lastX: turned ? Number(turned[1]) : null };`);
        const gaps = gelOut.ys.sort((a, b) => a - b).slice(1).map((y, i) => y - gelOut.ys[i]);
        assert(gaps.every(g => g >= 18 * 0.85 - 0.5), `ladder labels overlap: ${JSON.stringify(gelOut)}`);
        assert(gelOut.lastX === null || gelOut.lastX + 11 * 18 * 0.5 * Math.SQRT1_2 <= gelOut.width + 1, `last lane name cut off: ${JSON.stringify(gelOut)}`);
        // Heatmap: one long column name goes on two lines instead of standing all the names upright.
        const heat = await add("heatmap", { data: "Isolate,Meropenem,Ceftazidime-avibactam,Colistin\nA,3,-1,1\nB,6,6,-1", zscore: "none", clusterRows: false });
        const heatOut = await pluginSvgQuery(page, heat, `return { upright: svg.innerHTML.includes("rotate(-90)") && [...svg.querySelectorAll("text[transform]")].some(t => /rotate\\(-90\\)/.test(t.getAttribute("transform")) && t.textContent === "Colistin"), lines: [...svg.querySelectorAll("tspan")].map(t => t.textContent) };`);
        assert(!heatOut.upright && heatOut.lines.includes("avibactam"), `heatmap names: ${JSON.stringify(heatOut)}`);
        // Survival: whole days tick in whole steps.
        const km = await add("kaplan-meier", { data: "Time,Event,Group\n2,1,A\n5,1,A\n9,0,A\n17,1,A\n30,0,A\n4,1,B\n25,1,B\n30,0,B\n30,0,B" });
        const kmTicks = await pluginSvgQuery(page, km, `return [...svg.querySelectorAll("text")].map(t => t.textContent).filter(t => /^\\d+(\\.\\d+)?$/.test(t) && Number(t) > 1 && Number(t) <= 30);`);
        // (Probabilities 0.25… are on the other axis.)
        assert(!kmTicks.some(t => t.includes(".")), `survival ticks: ${JSON.stringify(kmTicks)}`);
        // Forest plot: estimates from 0.37 to 4.75 keep the 0.5 tick.
        const forest = await add("forest-plot", { data: "Factor,Estimate,Lower,Upper\nA,2.31,1.42,3.76\nB,2.85,1.71,4.75\nC,0.61,0.37,1.01", pooledLast: false });
        const forestTicks = await pluginSvgQuery(page, forest, `return [...svg.querySelectorAll("text")].map(t => t.textContent);`);
        assert(forestTicks.includes("0.5") && forestTicks.includes("1"), `forest ticks: ${JSON.stringify(forestTicks.filter(t => /^[\\d.]+$/.test(t)))}`);
        // Venn: long names over overlapping circles are moved apart.
        const venn = await add("venn", { data: "Region,Count\nCarbapenemase,66\nESBL (CTX-M),58\nAminoglycoside,21\nCarbapenemase&ESBL (CTX-M),41\nCarbapenemase&Aminoglycoside,17\nESBL (CTX-M)&Aminoglycoside,12\nCarbapenemase&ESBL (CTX-M)&Aminoglycoside,11", proportional: false });
        const names = await pluginSvgQuery(page, venn, `return [...svg.querySelectorAll("text")].filter(t => /\\(\\d+\\)$/.test(t.textContent)).map(t => ({ x: Number(t.getAttribute("x")), y: Number(t.getAttribute("y")), text: t.textContent, size: Number(t.getAttribute("font-size")) }));`);
        const top = names.filter(n => n.y === Math.min(...names.map(m => m.y))).sort((a, b) => a.x - b.x);
        const roughWidth = n => n.text.length * n.size * 0.58;
        assert(top.length === 2 && top[0].x + roughWidth(top[0]) / 2 <= top[1].x - roughWidth(top[1]) / 2, `Venn names overlap: ${JSON.stringify(top)}`);
        // Curve fit: two rates in µM/s name the y axis "Rate (µM/s)", so Vmax is in µM/s (it was given in %).
        const fit = await add("curve-fit", { model: "michaelis-menten", data: "Meropenem (µM),OXA-48 rate (µM/s),NDM-1 rate (µM/s)\n2,0.009,0.21\n5,0.019,0.47\n10,0.03,0.8\n20,0.042,1.21\n50,0.055,1.83\n100,0.061,2.21\n200,0.066,2.45\n400,0.068,2.58" });
        const fitOut = await page.evaluate(id => { const d = state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData; return { y: d.yLabel, status: getSlidePlugin("curve-fit").status(d) }; }, fit);
        assert(fitOut.y === "Rate (µM/s)" && /Vmax [\d.]+ µM\/s/.test(fitOut.status), `curve fit y unit: ${JSON.stringify(fitOut)}`);
        await page.close();
    });

    await test("deck 3: typing on a selected shape writes in it; two selected objects are joined by a connector; a selection gets one animation each in the order picked", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const slide = state.slides[currentSlideIndex];
            slide.elements = slide.elements.filter(e => e.placeholder !== "Click to add text");
            const make = (x, y) => { insertShapeFromPicker("rectangle"); const el = slide.elements.find(e => e.id === state.selectedIds[0]); Object.assign(el, { x, y, width: "200px", height: "100px" }); return el.id; };
            const ids = [make(100, 300), make(600, 300)];
            renderSlidesFromState();
            selectElement(ids[0], "replace");
            return ids;
        });
        await page.waitForTimeout(200);
        await page.keyboard.type("Meropenem");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        const text = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).shapeText, ids[0]);
        assert(text === "Meropenem", `typed into the shape: ${JSON.stringify(text)}`);
        const connector = await page.evaluate(ids => {
            setSelectedIds([ids[0], ids[1]]);
            addConnector("line");
            const c = state.slides[currentSlideIndex].elements.find(e => e.type === "connector");
            const points = getConnectorPoints(c).map(p => ({ x: c.x + p.x, y: c.y + p.y }));
            return { bindings: c.connectorBindings, start: points[0], end: points.at(-1) };
        }, ids);
        assert(connector.bindings?.start?.id === ids[0] && connector.bindings?.end?.id === ids[1], `connector bindings: ${JSON.stringify(connector)}`);
        // From the first box's right side to the second's left side.
        assert(Math.abs(connector.start.x - 300) < 3 && Math.abs(connector.end.x - 600) < 3, `connector ends: ${JSON.stringify(connector)}`);
        const order = await page.evaluate(ids => {
            const slide = state.slides[currentSlideIndex];
            const arrow = slide.elements.find(e => e.type === "connector").id;
            setSelectedIds([ids[1], arrow, ids[0]]);
            buildPropertiesPanel();
            const button = !!document.getElementById("prop-selection-add-animation");
            applyAnimationPreset("__selection__", "fadeIn");
            const names = { [ids[0]]: "first box", [ids[1]]: "second box", [arrow]: "arrow" };
            return { button, order: slide.elements.filter(e => e.animation?.timelines?.length).map(e => names[e.id]) };
        }, ids);
        assert(order.button && JSON.stringify(order.order) === JSON.stringify(["second box", "arrow", "first box"]), `selection animation: ${JSON.stringify(order)}`);
        await page.close();
    });

    await test("deck 3: a structure's bound drug and metal ions are drawn (balls and sticks, spheres)", async () => {
        const { page } = await openFreshEditor(context);
        // Eight residues (a protein, not a small molecule) with a bound ligand and a zinc ion.
        const atomLine = (n, name, res, seq, x, y, z, element, het = false) => `${(het ? "HETATM" : "ATOM").padEnd(6)}${String(n).padStart(5)} ${name.padEnd(4)} ${res} A${String(seq).padStart(4)}    ${x.toFixed(3).padStart(8)}${y.toFixed(3).padStart(8)}${z.toFixed(3).padStart(8)}  1.00  0.00          ${element.padStart(2)}`;
        const lines = [];
        for (let r = 0; r < 8; r++) {
            ["N", "CA", "C", "O"].forEach((name, k) => lines.push(atomLine(lines.length + 1, name, "ALA", r + 1, r * 3.8 + k * 0.9, k % 2 ? 1.2 : 0, 0, name[0])));
        }
        const pdb = [
            ...lines,
            atomLine(40, "C1", "LIG", 101, 4, 0, 3, "C", true),
            atomLine(41, "O1", "LIG", 101, 5.2, 0, 3, "O", true),
            atomLine(42, "ZN", " ZN", 201, 6, 2, 2, "ZN", true),
            "END",
        ].join("\n");
        const id = await page.evaluate(data => { addSlide(); _upsertMoleculeElement(createMoleculeElementData({ data, name: "site.pdb", format: "pdb" })); renderSlidesFromState(); return state.slides[currentSlideIndex].elements.find(e => e.type === "molecule").id; }, pdb);
        const frame = await (await page.locator(`.slides [id="${id}"] iframe`).elementHandle()).contentFrame();
        await frame.waitForFunction(() => window.sfMoleculeViewer?.component()?.reprList?.length, null, { timeout: 20000 });
        await page.waitForTimeout(500);
        const reprs = await frame.evaluate(() => sfMoleculeViewer.component().reprList.map(r => `${r.repr.type}:${r.repr.selection?.string}`));
        assert(reprs.some(r => /^ball\+stick:.*ligand/.test(r)) && reprs.some(r => /^spacefill:.*ion/.test(r)), `representations: ${JSON.stringify(reprs)}`);
        await page.close();
    });

    await test("deck 3: a plugin's \"Example data\" tag goes once its data is replaced", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("plasmid-map", null, { ask: false }));
        await page.evaluate(id => { selectElement(id, "replace"); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        await page.locator("#prop-plugin-features").waitFor();
        const tag = () => page.evaluate(() => { const t = document.getElementById("prop-plugin-features")?.parentElement?.querySelector(".plugin-table-example"); return t ? getComputedStyle(t).display : "missing"; });
        assert((await tag()) !== "none", "no Example data tag on the example");
        await page.locator("#prop-plugin-features").click();
        await page.keyboard.press("Control+a");
        await page.keyboard.type("Name,Start,End\nblaOXA-48,100,900");
        assert((await tag()) === "none", "the Example data tag stayed over the user's own data");
        await page.close();
    });

    await test("deck 3: Enter applies a crop started from the panel button; a slide never stays scrolled; a slide moves to a numbered place", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            const canvas = document.createElement("canvas");
            canvas.width = 200; canvas.height = 120;
            canvas.getContext("2d").fillRect(0, 0, 200, 120);
            const el = { id: generateId("el"), type: "image", content: canvas.toDataURL(), x: 300, y: 200, width: "400px", height: "240px", styles: { zIndex: getNextZIndex() } };
            state.slides[currentSlideIndex].elements.push(el);
            renderSlidesFromState();
            selectElement(el.id, "replace");
            setPropertiesPanelVisible(true);
            _propertiesPanelActiveTab = "content";
            buildPropertiesPanel();
            return el.id;
        });
        await page.locator("#properties-content button:has-text('Crop Image')").click();
        await page.waitForTimeout(300);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        // Enter used to press the focused Crop Image button again, so cropping never ended.
        assert(!(await page.evaluate(() => !!window._activeCropSession)), "still cropping after Enter");
        const scrolled = await pageAwait(page, async () => {
            const slide = document.querySelector(".slides section.presentation-slide.present");
            slide.scrollTop = 600;
            await new Promise(r => setTimeout(r, 50));
            return slide.scrollTop;
        });
        assert(scrolled === 0, `the slide stayed scrolled by ${scrolled}px`);
        const moved = await pageAwait(page, async () => {
            addSlide();
            addSlide();
            const ids = state.slides.map(s => s.id);
            const last = ids.length - 1;
            openSlidePreviewMenu(last, 300, 300);
            [...document.querySelectorAll("#slide-preview-menu button")].find(b => /Move to slide/.test(b.textContent)).click();
            await new Promise(r => setTimeout(r, 100));
            const input = document.querySelector(".sf-prompt__field");
            input.value = "1";
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            await new Promise(r => setTimeout(r, 200));
            return { first: state.slides[0].id === ids[last], count: state.slides.length === ids.length };
        });
        assert(moved.first && moved.count, `Move to slide: ${JSON.stringify(moved)}`);
        await page.close();
    });

    await test("retest 2026-10-17: fitting a long table offers the split in its notice, and the split goes back to the table's own text size", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            const cells = [["Catalyst", "Yield (%)"]];
            for (let i = 1; i <= 18; i++) cells.push([`Cat-${i}`, String(50 + i)]);
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            el.tableData = normalizeTableData({ ...el.tableData, rows: cells.length, cols: 2, cells: cells.map(row => row.map(text => ({ text }))), rowHeights: cells.map(() => 44), fontSize: "16px" });
            el.height = `${44 * cells.length}px`;
            renderSlidesFromState();
            return el.id;
        });
        await page.waitForTimeout(300);
        await page.evaluate(id => { selectElement(id, "replace"); fitSelectionToContentArea(); }, id);
        await page.waitForTimeout(1200);
        const notice = await page.evaluate(() => {
            const note = [...document.querySelectorAll(".notification")].find(n => n.querySelector(".notification-action"));
            return note ? { text: note.textContent, button: note.querySelector(".notification-action").textContent } : null;
        });
        assert(notice && /Split it into 2 slides \(\d+ \+ \d+ rows, header repeated\)/.test(notice.text) && notice.button === "Split into 2 slides", `notice: ${JSON.stringify(notice)}`);
        await page.locator(".notification .notification-action").first().click();
        await page.waitForTimeout(1200);
        const parts = await page.evaluate(() => state.slides.map(s => s.elements.find(e => e.type === "table")).filter(Boolean).map(t => ({ font: t.tableData.fontSize, rows: t.tableData.rows, header: t.tableData.cells[0][0].text })));
        assert(parts.length === 2 && parts.every(p => p.font === "16px" && p.header === "Catalyst"), `split parts: ${JSON.stringify(parts)}`);
        // The smallest size fitting may use is the table's own setting.
        const smallest = await pageAwait(page, async id => {
            const slide = state.slides[currentSlideIndex];
            const el = slide.elements.find(e => e.type === "table");
            el.tableData = normalizeTableData({ ...el.tableData, fitMinFontSize: 15, fitOriginal: undefined });
            const cells = el.tableData.cells.concat(Array.from({ length: 12 }, (_, i) => [{ text: `Extra-${i}` }, { text: "1" }]));
            el.tableData = normalizeTableData({ ...el.tableData, rows: cells.length, cells, rowHeights: cells.map(() => 44) });
            renderSlidesFromState();
            selectElement(el.id, "replace");
            await fitSelectionToContentArea();
            await new Promise(r => setTimeout(r, 800));
            return slide.elements.find(e => e.type === "table").tableData.fontSize;
        }, id);
        assert(parseFloat(smallest) >= 15, `fitted below the table's smallest size: ${smallest}`);
        await page.close();
    });

    await test("retest 2026-10-17: the PDF's text layer keeps em dashes, Greek letters and superscripts, as wide as the slide's words", async () => {
        const { page } = await openFreshEditor(context);
        const out = await pageAwait(page, async () => {
            const pdf = createExportPdf(getExportPageSetup());
            const unicode = await usePdfTextFont(pdf);
            const line = { text: "Appendix G — NDM-1 binds Zn²⁺; k = 0.5 h⁻¹, β-lactam", x: 40, right: 500, top: 40, bottom: 80 };
            addInvisibleTextLayer(pdf, [line], { unicode });
            const width = pdf.getTextWidth(line.text);
            const raw = pdf.output();
            return { unicode, font: /DejaVuSans/.test(raw), width };
        });
        // (Before, only Latin-1 could be written: the em dash, β, ²⁺ and ⁻¹ were dropped.)
        assert(out.unicode && out.font, `Unicode font in the PDF: ${JSON.stringify(out)}`);
        assert(out.width <= 460 + 1, `text layer wider than its words: ${JSON.stringify(out)}`);
        await page.close();
    });

    // Uploads need the saving API (the desktop app's local user, or a signed-in session): the web server run with
    // accounts off has no user, and refuses them (401) like any other anonymous upload.
    if (!FRONTEND_ONLY) {
        await test("desktop video: a deck's JSON carries its uploaded videos, and opening it uploads them again", async () => {
            const { execFileSync } = require("child_process");
            const os = require("os");
            const pathModule = require("path");
            let mp4;
            try {
                const out = pathModule.join(fs.mkdtempSync(pathModule.join(os.tmpdir(), "sf-video-")), "clip.mp4");
                execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-t", "1", "-pix_fmt", "yuv420p", "-c:v", "libx264", out]);
                mp4 = fs.readFileSync(out).toString("base64");
            } catch (_error) {
                console.log("  (skipped: ffmpeg is not available)");
                return;
            }
            const { page } = await openFreshEditor(context);
            const out = await pageAwait(page, async data => {
                const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
                const upload = await _uploadAssetFile(new File([bytes], "clip.mp4", { type: "video/mp4" }));
                addSlide();
                state.slides[currentSlideIndex].elements.push({ id: generateId("el"), type: "video", videoType: "local", content: upload.url, x: 100, y: 160, width: "480px", height: "270px", styles: { zIndex: 5 } });
                const deck = JSON.parse(JSON.stringify(state));
                await inlineUploadedFilesForExport(deck);
                const exported = deck.slides[currentSlideIndex].elements.find(e => e.type === "video").content;
                // As after opening that file: the inline video is uploaded into this install again.
                state.slides[currentSlideIndex].elements.find(e => e.type === "video").content = exported;
                window.__inlineVideoMigrationPromise = null;
                await migrateInlineVideoAssets();
                return { uploaded: upload.url, exported: exported.slice(0, 22), reuploaded: state.slides[currentSlideIndex].elements.find(e => e.type === "video").content };
            }, mp4);
            // It was kept as "/media/assets/…", a file only on the computer that made it.
            assert(out.exported.startsWith("data:video/mp4"), `JSON export: ${JSON.stringify(out)}`);
            assert(/^\/media\/assets\/[0-9a-f]{32}\.mp4$/.test(out.reuploaded) && out.reuploaded !== out.uploaded, `opened again: ${JSON.stringify(out)}`);
            await page.close();
        });
    }

    await test("editor chrome: themes are collapsed, More keeps specialist tools accessible, and Focus restores the workspace", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true); clearSelection(); buildPropertiesPanel(); });
        await page.waitForTimeout(300);
        assert(!(await page.locator(".sf-theme-gallery").isVisible()), "theme gallery starts expanded");
        await page.locator(".sf-theme-picker summary").click();
        assert(await page.locator(".sf-theme-gallery").isVisible(), "theme previews did not open");
        await page.locator("#editor-tools-menu summary").click();
        assert(await page.locator("#toggle-timeline-editor").isVisible(), "timeline is not available under More");
        await page.keyboard.press("Escape");
        assert(!(await page.locator("#toggle-timeline-editor").isVisible()), "Escape did not close More");
        const before = await page.evaluate(() => JSON.stringify(getPersistableState()));
        await page.locator("#toggle-editor-focus").click();
        await page.waitForTimeout(350);
        assert(!(await page.locator("#properties-panel").isVisible()) && !(await page.locator("#insert-toolbar-row").isVisible()), "Focus did not hide the chrome");
        await page.locator("#toggle-editor-focus").click();
        await page.waitForTimeout(350);
        assert(await page.locator("#properties-panel").isVisible() && await page.locator("#insert-toolbar-row").isVisible(), "Focus did not restore the workspace");
        assert(await page.evaluate(() => JSON.stringify(getPersistableState())) === before, "Focus changed the slide document");
        await page.close();
    });

    await test("ribbon: the insert bar folds into group menus when the canvas is narrow, and small screens keep the top bar clear", async () => {
        const layouts = {};
        for (const [width, height] of [[1600, 900], [1000, 800], [700, 800]]) {
            const page = await context.newPage();
            await page.setViewportSize({ width, height });
            // The start screen opens once its list of decks arrives, which on a fresh server came after the test
            // had closed it, and it then covered the toolbar. These tests are about the editor.
            await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { window.openStartScreen = () => false; }));
            await page.goto(TEST_URL, { waitUntil: "networkidle" });
            await page.waitForFunction(() => typeof closeStartScreen === "function" && document.querySelector(".presentation-slide") && (typeof isPresentationHydrating !== "function" || !isPresentationHydrating()));
            await page.evaluate(() => closeStartScreen?.({ force: true }));
            await page.waitForTimeout(900);
            const info = await page.evaluate(() => {
                const bar = document.querySelector("#insert-toolbar-row .insert-toolbar");
                const row = document.getElementById("insert-toolbar-row").getBoundingClientRect();
                const header = document.getElementById("app-toolbar").getBoundingClientRect();
                const rail = document.getElementById("slide-rail").getBoundingClientRect();
                return { layout: bar.dataset.layout, fits: bar.scrollWidth <= Math.ceil(row.width) + 1, belowHeader: row.top >= header.bottom - 1, railWidth: rail.width };
            });
            layouts[width] = info;
            assert(info.fits && info.belowHeader, `${width}px: ${JSON.stringify(info)}`);
            if (info.layout !== "full") {
                // A group's button opens its tools by name; choosing one inserts it and closes the menu.
                await page.locator(".insert-group-toggle[title='Charts']").click();
                const item = page.locator(".insert-group-tools.is-floating .insert-tool-btn[title='Bar Chart']");
                assert((await item.isVisible()) && (await item.innerText()).includes("Bar Chart"), `${width}px: the Charts menu`);
                const before = await page.evaluate(() => state.slides[currentSlideIndex].elements.length);
                await item.click();
                await page.waitForTimeout(300);
                const after = await page.evaluate(() => ({ count: state.slides[currentSlideIndex].elements.length, open: !!document.querySelector(".insert-group.is-open") }));
                assert(after.count === before + 1 && !after.open, `${width}px: inserting from the menu: ${JSON.stringify(after)}`);
                await page.evaluate(() => undo());
            }
            await page.close();
        }
        assert(layouts[1600].layout === "grouped" && layouts[1000].layout !== "full", `layouts: ${JSON.stringify(layouts)}`);
        // Below 920px the closed slide rail takes no room (its strip covered the logo), and can be opened again.
        assert(layouts[700].railWidth === 0, `rail at 700px: ${JSON.stringify(layouts[700])}`);
    });

    await test("properties: everyday settings first, the rest folded and remembered across edits; a slimmer panel on laptops keeps its tabs whole", async () => {
        const page = await context.newPage();
        await page.setViewportSize({ width: 1366, height: 900 });
        // The start screen opens once its list of decks arrives, which on a fresh server came after the test
        // had closed it, and it then covered the toolbar. These tests are about the editor.
        await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { window.openStartScreen = () => false; }));
        await page.goto(TEST_URL, { waitUntil: "networkidle" });
        await page.waitForFunction(() => typeof closeStartScreen === "function" && document.querySelector(".presentation-slide") && (typeof isPresentationHydrating !== "function" || !isPresentationHydrating()));
        await page.evaluate(async () => { closeStartScreen?.({ force: true }); await createNewProject(); });
        await page.evaluate(() => { closeStartScreen?.({ force: true }); addSlide(); setPropertiesPanelVisible(true); const t = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add text"); selectElement(t.id, "replace"); });
        await page.waitForTimeout(600);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        const folded = await page.evaluate(() => ({
            font: !!document.getElementById("prop-font")?.checkVisibility(),
            lineSpacing: !!document.getElementById("prop-line-height")?.checkVisibility(),
            shadow: !!document.getElementById("prop-ts-x")?.checkVisibility(),
            zIndex: !!document.getElementById("prop-zindex")?.checkVisibility(),
        }));
        assert(folded.font && folded.lineSpacing && !folded.shadow && !folded.zIndex, `what shows at first: ${JSON.stringify(folded)}`);
        await page.locator('#properties-panel details[data-section="Effects and spacing"] > summary').click();
        assert(await page.locator("#prop-ts-x").isVisible(), "the shadow fields did not open");
        // An edit rebuilds the panel; the section stays open.
        await page.fill("#prop-letter-spacing", "2");
        await page.press("#prop-letter-spacing", "Enter");
        await page.waitForTimeout(400);
        await page.evaluate(() => buildPropertiesPanel());
        await page.waitForTimeout(200);
        assert(await page.locator("#prop-ts-x").isVisible(), "the section closed again after an edit");
        const panel = await page.evaluate(() => ({
            width: Math.round(document.getElementById("properties-panel").getBoundingClientRect().width),
            tabsCut: [...document.querySelectorAll(".properties-tab span")].filter(s => s.scrollWidth > s.clientWidth + 1).map(s => s.textContent),
            slide: Math.round(document.querySelector(".slides section.present").getBoundingClientRect().width),
        }));
        assert(panel.width === 320 && !panel.tabsCut.length && panel.slide > 800, `panel at 1366px: ${JSON.stringify(panel)}`);
        await page.close();
    });

    await test("properties: a table's rows, columns and split are on Content; Style shows the header and zebra switches with colours folded", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addElement("table"); setPropertiesPanelVisible(true); buildPropertiesPanel(); });
        await page.waitForTimeout(500);
        const tabOf = id => page.evaluate(id => document.getElementById(id)?.closest(".properties-tabpane")?.dataset.propertiesPane || document.getElementById(id)?.closest("[data-properties-pane]")?.dataset.propertiesPane || null, id);
        const where = {};
        for (const id of ["prop-table-add-row", "prop-table-add-col", "prop-table-split", "prop-table-fit-min", "prop-table-header-row", "prop-table-border-color", "prop-table-font"]) where[id] = await tabOf(id);
        // Sorted by position before: the split and smallest-text settings shifted rows and columns under Style.
        assert(where["prop-table-add-row"] === "content" && where["prop-table-add-col"] === "content" && where["prop-table-split"] === "content", `structure: ${JSON.stringify(where)}`);
        assert(where["prop-table-header-row"] === "style" && where["prop-table-border-color"] === "style" && where["prop-table-font"] === "style", `style: ${JSON.stringify(where)}`);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        await page.waitForTimeout(200);
        const shown = await page.evaluate(() => ({ header: document.getElementById("prop-table-header-row")?.closest("label")?.checkVisibility(), border: document.getElementById("prop-table-border-color")?.checkVisibility() }));
        assert(shown.header && !shown.border, `Style tab at first: ${JSON.stringify(shown)}`);
        await page.close();
    });

    await test("rigorous 2026-10-18: values on a chart clear its error bars, for bars, lines, negatives and horizontal bars", async () => {
        const { page } = await openFreshEditor(context);
        const results = await pageAwait(page, async () => {
            const cases = [
                ["bar", {}, [21, 38, 29, 24], [4, 5, 6, 7]],
                ["line", {}, [21, 38, 29, 24], [4, 5, 6, 7]],
                ["bar", {}, [-12, 18, -25, 9], [3, 4, 5, 2]],
                ["bar", { indexAxis: "y" }, [21, 38, 29, 24], [4, 5, 6, 7]],
            ];
            const out = [];
            const realFillText = CanvasRenderingContext2D.prototype.fillText;
            for (const [type, options, data, errors] of cases) {
                const el = { id: "probe", type: "chart", chartType: type, width: "640px", height: "380px", chartOptions: options,
                    chartStyle: { valueLabels: true, errorBars: true, fontSize: 16 },
                    chartData: { labels: ["A", "B", "C", "D"], datasets: [{ label: "R", data, errors, backgroundColor: "#0f766e", borderColor: "#0f766e" }] } };
                const config = buildChartJsConfig(el, { forExport: true });
                config.options.animation = false;
                const canvas = document.createElement("canvas");
                canvas.width = 640; canvas.height = 380;
                canvas.style.cssText = "position:fixed;left:-2000px;top:0;width:640px;height:380px";
                document.body.appendChild(canvas);
                const texts = [];
                CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
                    if (this.canvas === canvas && /^-?\d/.test(String(text)) && this.textBaseline === "top") {
                        texts.push({ x, y, w: this.measureText(text).width, h: parseFloat(this.font.match(/(\d+(?:\.\d+)?)px/)?.[1]) || 16, text: String(text) });
                    }
                    return realFillText.call(this, text, x, y, ...rest);
                };
                const chart = new Chart(canvas, config);
                CanvasRenderingContext2D.prototype.fillText = realFillText;
                const meta = chart.getDatasetMeta(0);
                const horizontal = options.indexAxis === "y";
                const scale = chart.scales[horizontal ? meta.xAxisID : meta.yAxisID];
                const hits = [];
                meta.data.forEach((element, i) => {
                    const a = scale.getPixelForValue(data[i] - errors[i]);
                    const b = scale.getPixelForValue(data[i] + errors[i]);
                    const stem = horizontal
                        ? { x: Math.min(a, b), y: element.y - 6, w: Math.abs(b - a), h: 12 }
                        : { x: element.x - 6, y: Math.min(a, b), w: 12, h: Math.abs(b - a) };
                    texts.forEach(t => {
                        if (t.x < stem.x + stem.w && t.x + t.w > stem.x && t.y < stem.y + stem.h && t.y + t.h > stem.y) hits.push(`${t.text} on bar ${i}`);
                    });
                });
                out.push({ type, horizontal, labels: texts.length, hits });
                chart.destroy();
                canvas.remove();
            }
            return out;
        });
        for (const r of results) {
            assert(r.labels >= 3 && !r.hits.length, `${r.type}${r.horizontal ? " (horizontal)" : ""}: ${JSON.stringify(r)}`);
        }
        await page.close();
    });

    await test("rigorous 2026-10-18: a table's Header row and Zebra rows show their state and work from the keyboard", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addElement("table"); setPropertiesPanelVisible(true); buildPropertiesPanel(); });
        await page.waitForTimeout(400);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        const header = page.locator("#prop-table-header-row");
        const before = await page.evaluate(() => ({ data: getSelectedElementData().tableData.headerRow, box: document.getElementById("prop-table-header-row").checked }));
        assert(await header.isVisible() && before.box === Boolean(before.data), `header switch shows its state: ${JSON.stringify(before)}`);
        await header.focus();
        await page.keyboard.press("Space");
        await page.waitForTimeout(400);
        const after = await page.evaluate(() => ({ data: getSelectedElementData().tableData.headerRow, box: document.getElementById("prop-table-header-row")?.checked }));
        assert(after.data === !before.data && after.box === after.data, `Space toggles it: ${JSON.stringify({ before, after })}`);
        await page.close();
    });

    await test("properties: a control works from the moment the panel shows it, and once per click after several rebuilds", async () => {
        const { page } = await openFreshEditor(context);
        // All in one turn of the browser: controls that got their listeners a moment later missed this input.
        const table = await page.evaluate(() => {
            addSlide(); addElement("table"); setPropertiesPanelVisible(true);
            buildPropertiesPanel(); buildPropertiesPanel(); buildPropertiesPanel();
            const read = () => getSelectedElementData().tableData;
            const before = { header: read().headerRow, rows: read().rows };
            document.getElementById("prop-table-header-row").click();
            const header = read().headerRow;
            buildPropertiesPanel(); buildPropertiesPanel();
            document.getElementById("prop-table-add-row").click();
            return { before, header, rows: read().rows };
        });
        assert(table.header === !table.before.header, `the header switch did nothing: ${JSON.stringify(table)}`);
        assert(table.rows === table.before.rows + 1, `Add row added other than one row: ${JSON.stringify(table)}`);
        const others = await page.evaluate(() => {
            clearSelection();
            buildPropertiesPanel();
            const notes = document.getElementById("prop-slide-notes");
            notes.value = "typed at once";
            notes.dispatchEvent(new Event("input", { bubbles: true }));
            const slide = state.slides[currentSlideIndex];
            const icon = { id: generateId("el"), type: "text", iconMode: true, content: '<i class="fa-solid fa-star"></i>', x: 100, y: 100, width: "100px", height: "100px", styles: { fontSize: "64px", color: "#0f172a" } };
            slide.elements.push(icon);
            renderSlidesFromState();
            selectElement(icon.id, "replace");
            const size = document.getElementById("prop-icon-size");
            size.value = "96";
            size.dispatchEvent(new Event("change", { bubbles: true }));
            return { notes: slide.notes, icon: slide.elements.find(el => el.id === icon.id).styles.fontSize };
        });
        assert(others.notes === "typed at once", `the slide's notes were not kept: ${JSON.stringify(others)}`);
        assert(others.icon === "96px", `the icon kept its size: ${JSON.stringify(others)}`);
        await page.close();
    });

    await test("panel audit 2026-10-19: keys in a panel dropdown stay there: arrows do not move the object, Tab moves on, Delete keeps it, Ctrl+Z still undoes", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addChart("bar"); setPropertiesPanelVisible(true); buildPropertiesPanel(); return state.selectedIds[0]; });
        await page.waitForTimeout(400);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        const geometry = () => page.evaluate(id => { const el = state.slides[currentSlideIndex].elements.find(e => e.id === id); return el ? [el.x, el.y] : null; }, id);
        const start = await geometry();
        await page.locator("#prop-chart-legend").focus();
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(300);
        assert(JSON.stringify(await geometry()) === JSON.stringify(start), `the arrow moved the chart: ${JSON.stringify(start)} -> ${JSON.stringify(await geometry())}`);
        // Ctrl+Z undoes the dropdown's change (a dropdown has no undo of its own).
        const legend = () => page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id)?.chartStyle?.legend, id);
        const changed = await legend();
        await page.locator("#prop-chart-legend").focus();
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(300);
        assert((await legend()) !== changed, `Ctrl+Z on the dropdown did not undo (${changed})`);
        // (Undo puts the deck back as it was, selection included.)
        await page.evaluate(id => { selectElement(id, "replace"); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        await page.waitForTimeout(300);
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        await page.locator("#prop-chart-legend").focus();
        await page.keyboard.press("Tab");
        const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
        assert(focused !== "prop-chart-legend", "Tab did not leave the dropdown");
        await page.locator("#prop-chart-legend").focus();
        await page.keyboard.press("Delete");
        await page.waitForTimeout(300);
        assert((await geometry()) !== null, "Delete in the dropdown removed the chart");
        // On the canvas the keys still work: an arrow nudges the selected chart.
        await page.evaluate(id => { document.activeElement?.blur(); selectElement(id, "replace"); }, id);
        const beforeNudge = await geometry();
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(200);
        assert((await geometry())[0] > beforeNudge[0], "the arrow no longer nudges the selected object");
        await page.close();
    });

    await test("panel audit 2026-10-19: the text toolbar wraps inside a narrow canvas instead of running under the panel; the video preview's labels are readable", async () => {
        const page = await context.newPage();
        await page.setViewportSize({ width: 700, height: 900 });
        await page.goto(TEST_URL, { waitUntil: "networkidle" });
        await page.waitForFunction(() => typeof closeStartScreen === "function" && document.querySelector(".presentation-slide") && (typeof isPresentationHydrating !== "function" || !isPresentationHydrating()));
        await page.evaluate(() => { closeStartScreen?.({ force: true }); addSlide(); setPropertiesPanelVisible(true); });
        await page.waitForTimeout(600);
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title").id);
        await page.locator(`.slides .presentation-slide.present [id="${id}"]`).dblclick();
        await page.waitForTimeout(700);
        const bar = await page.evaluate(() => {
            const t = document.getElementById("floating-text-toolbar");
            const panelLeft = document.getElementById("properties-panel").getBoundingClientRect().left;
            return { shown: !t.classList.contains("hidden"), right: t.getBoundingClientRect().right, panelLeft, under: [...t.querySelectorAll("button, input")].filter(n => n.getBoundingClientRect().width && n.getBoundingClientRect().right > panelLeft).length };
        });
        assert(bar.shown && bar.right <= bar.panelLeft && bar.under === 0, `text toolbar at 700px: ${JSON.stringify(bar)}`);
        await page.keyboard.press("Escape");
        const contrast = await page.evaluate(() => {
            const el = { id: generateId("el"), type: "video", videoType: "url", content: "https://example.com/a.mp4", x: 100, y: 160, width: "400px", height: "225px", styles: { zIndex: 5 } };
            state.slides[currentSlideIndex].elements.push(el);
            renderSlidesFromState();
            selectElement(el.id, "replace");
            _propertiesPanelActiveTab = "content";
            buildPropertiesPanel();
            const lum = c => { const m = c.match(/[\d.]+/g).map(Number); const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
            const card = document.getElementById("video-live-player");
            const bg = lum(getComputedStyle(card).backgroundColor);
            return [...card.querySelectorAll(":scope > div:first-child > span")].map(s => { const l = lum(getComputedStyle(s).color); return (Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05); });
        });
        assert(contrast.length === 2 && contrast.every(c => c >= 4.5), `video preview contrast: ${contrast.map(c => c.toFixed(1))}`);
        await page.close();
    });

    await test("properties: a plugin's advanced settings fold under More options, settings for another mode stay hidden, and an icon has its own small panel", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => { addSlide(); setPropertiesPanelVisible(true); });
        const heat = await pageAwait(page, () => insertPluginElement("heatmap", null, { ask: false }));
        await page.evaluate(id => { selectElement(id, "replace"); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); }, heat);
        await page.waitForTimeout(300);
        const folded = await page.evaluate(() => ({
            data: !!document.getElementById("prop-plugin-data")?.checkVisibility(),
            fontSize: !!document.getElementById("prop-plugin-fontSize")?.checkVisibility(),
            more: !!document.querySelector('#properties-panel details[data-section="plugin:heatmap:more"]'),
        }));
        assert(folded.data && !folded.fontSize && folded.more, `heatmap panel: ${JSON.stringify(folded)}`);
        // Energy levels: the level tables only for the levels diagram.
        const energy = await pageAwait(page, () => insertPluginElement("energy-levels", null, { ask: false }));
        const shown = async () => page.evaluate(() => ({ profile: !!document.getElementById("prop-plugin-profile"), levels: !!document.getElementById("prop-plugin-levels") }));
        await page.evaluate(id => { selectElement(id, "replace"); buildPropertiesPanel(); }, energy);
        await page.waitForTimeout(300);
        const asProfile = await shown();
        await pageAwait(page, id => SlideForgePlugins.update(id, { kind: "levels" }), energy);
        await page.evaluate(id => { selectElement(id, "replace"); buildPropertiesPanel(); }, energy);
        await page.waitForTimeout(300);
        const asLevels = await shown();
        assert(asProfile.profile && !asProfile.levels && !asLevels.profile && asLevels.levels, `energy levels: ${JSON.stringify({ asProfile, asLevels })}`);
        // An icon: Change icon, size and colour, not the text panel.
        const icon = await page.evaluate(() => { _insertIcon({ name: "bacteria", class: "fa-solid fa-bacteria" }); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); return state.selectedIds[0]; });
        await page.waitForTimeout(300);
        const panel = await page.evaluate(() => ({ change: !!document.getElementById("prop-icon-change"), text: !!document.getElementById("prop-text-content") }));
        assert(panel.change && !panel.text, `icon panel: ${JSON.stringify(panel)}`);
        await page.locator("#prop-icon-change").click();
        await page.locator("#icon-search-input").fill("virus");
        await page.locator("#icon-grid button[title='virus']").click();
        await page.waitForTimeout(300);
        const swapped = await page.evaluate(id => ({ cls: state.slides[currentSlideIndex].elements.find(e => e.id === id)?.iconClass, icons: state.slides[currentSlideIndex].elements.filter(e => e.iconMode).length }), icon);
        assert(swapped.cls === "fa-solid fa-virus" && swapped.icons === 1, `Change icon: ${JSON.stringify(swapped)}`);
        await page.close();
    });

    await test("start screen: with many presentations it shows the most recent 60 and a Show all button; search still finds any of them", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(() => {
            const saved = _startScreenProjects;
            _startShowAllProjects = false;
            _startScreenProjects = Array.from({ length: 150 }, (_, i) => ({ id: `fake-${i}`, title: `Deck number ${i}`, coverTitle: "", slideCount: 1, updatedAt: new Date().toISOString() }));
            let grid = document.getElementById("sf-start-recent");
            const made = !grid;
            if (made) { grid = document.createElement("div"); grid.id = "sf-start-recent"; document.body.appendChild(grid); }
            _startRenderProjects();
            const first = { cards: grid.querySelectorAll(".sf-recent-card, [data-project-id], .sf-recent__card").length || grid.children.length - 1, more: grid.querySelector(".sf-recent__more")?.textContent };
            const search = document.getElementById("sf-start-search");
            if (search) search.value = "number 142";
            _startRenderProjects();
            const found = grid.textContent.includes("Deck number 142");
            if (search) search.value = "";
            grid.querySelector(".sf-recent__more")?.click();
            const all = grid.children.length;
            _startScreenProjects = saved;
            _startShowAllProjects = false;
            if (made) grid.remove();
            return { first, found, all, hasSearch: !!search };
        });
        // Drawing a card for each of a thousand decks slowed the app to a few frames a second.
        assert(out.first.cards === 60 && /Show all 150/.test(out.first.more || ""), `first view: ${JSON.stringify(out)}`);
        assert(!out.hasSearch || out.found, `search: ${JSON.stringify(out)}`);
        assert(out.all === 150, `Show all: ${JSON.stringify(out)}`);
        await page.close();
    });

    await test("properties: below 1180px the panel is a drawer over the canvas (the slide keeps its width); choosing an object keeps it open, a click on empty canvas closes it", async () => {
        const { page } = await openFreshEditor(context);
        await page.setViewportSize({ width: 900, height: 760 });
        await page.waitForTimeout(400);
        const slideWidth = () => page.evaluate(() => Math.round(document.querySelector(".slides .presentation-slide.present").getBoundingClientRect().width));
        const hidden = () => page.evaluate(() => document.getElementById("properties-panel").classList.contains("hidden"));
        // Earlier tests in this browser may have left the panel saved as open.
        const id = await page.evaluate(() => { localStorage.setItem("pptmaker_properties_panel_visible", "0"); setPropertiesPanelVisible(false, { persist: false }); addShape("rectangle"); return state.selectedIds[0]; });
        const before = await slideWidth();
        await page.click("#toggle-properties-panel");
        await page.waitForTimeout(600);
        const after = await slideWidth();
        const panel = await page.evaluate(() => getComputedStyle(document.getElementById("properties-panel")).position);
        // In the row, the panel left the slide 544px of a 900px window.
        assert(!(await hidden()) && panel === "absolute" && Math.abs(after - before) <= 2, `panel ${panel}, slide ${before} -> ${after}`);
        await page.locator(`.slides .presentation-slide.present [id="${id}"]`).click({ force: true });
        await page.waitForTimeout(300);
        assert(!(await hidden()), "choosing an object closed the drawer");
        // Empty canvas below the slide (the slide itself may have been scrolled left, out of the drawer's way).
        const empty = await page.evaluate(() => {
            const w = document.getElementById("canvas-wrapper").getBoundingClientRect();
            const slide = document.querySelector(".slides .presentation-slide.present").getBoundingClientRect();
            return { x: w.left + w.width * 0.4, y: Math.min(slide.bottom + 20, w.bottom - 70) };
        });
        await page.mouse.click(empty.x, empty.y);
        await page.waitForTimeout(300);
        assert(await hidden(), "a click on empty canvas left the drawer open");
        // Opened as a drawer, it is not remembered: the next start would cover the slide.
        assert((await page.evaluate(() => localStorage.getItem("pptmaker_properties_panel_visible"))) !== "1", "drawer opening was saved");
        await page.setViewportSize({ width: 1440, height: 950 });
        await page.close();
    });

    await test("insert: on a title-and-content slide a text box lines up with the title, and a chart then fills the area below the text instead of covering it", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            addSlide();
            await new Promise(r => setTimeout(r, 300));
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholderRole === "title" || e.placeholder === "Click to add title");
            addElement("text");
            await new Promise(r => setTimeout(r, 300));
            const text = { ...state.slides[currentSlideIndex].elements.at(-1) };
            const textNode = document.querySelector(`.slides .presentation-slide.present [id="${text.id}"]`);
            addChart("bar");
            await new Promise(r => setTimeout(r, 300));
            const chart = state.slides[currentSlideIndex].elements.at(-1);
            return {
                titleX: parseFloat(title?.x),
                textX: parseFloat(text.x),
                textBottom: parseFloat(text.y) + (parseFloat(text.height) || textNode?.offsetHeight || 0),
                chart: { type: chart.type, x: parseFloat(chart.x), y: parseFloat(chart.y), h: parseFloat(chart.height) },
            };
        });
        // The text box started at the generic 43px margin, left of the title's 64px; the chart took the whole
        // content area, on top of the text box.
        assert(out.textX === out.titleX, `text x ${out.textX}, title x ${out.titleX}`);
        assert(out.chart.type === "chart" && out.chart.y >= out.textBottom && out.chart.h >= 200, `chart ${JSON.stringify(out)}`);
        await page.close();
    });

    await test("drag: a shape dragged near the middle of its two neighbours snaps to equal gaps and shows both gaps", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            slide.elements = slide.elements.filter(e => e.isMasterElement || e.editableMasterFooterElement);
            for (const [id, x] of [["gap-a", 100], ["gap-b", 433], ["gap-c", 900]]) {
                slide.elements.push({ id, type: "shape", shapeType: "rectangle", x, y: 300, width: "150px", height: "150px", styles: { backgroundColor: "#94a3b8", zIndex: 5 } });
            }
            renderSlidesFromState();
        });
        await page.waitForTimeout(400);
        const target = page.locator('.slides .presentation-slide.present [id="gap-b"]');
        await target.click();
        await page.waitForTimeout(200);
        const b = await target.boundingBox();
        const scale = await page.evaluate(() => getCanvasScale());
        await page.mouse.move(b.x + 20, b.y + 20);
        await page.mouse.down();
        // Equal gaps at x = 500 (250 each side): dragged 4 units short of it, and 3 down.
        for (let i = 1; i <= 8; i++) await page.mouse.move(b.x + 20 + (63 * scale * i) / 8, b.y + 20 + (3 * scale * i) / 8);
        await page.waitForTimeout(150);
        const during = await page.evaluate(() => ({
            x: state.slides[currentSlideIndex].elements.find(e => e.id === "gap-b").x,
            gaps: [...document.querySelectorAll(".snap-gap")].map(g => g.textContent),
        }));
        await page.mouse.up();
        await page.waitForTimeout(200);
        const left = await page.evaluate(() => document.querySelectorAll(".snap-gap, .snap-guide").length);
        assert(during.x === 500 && during.gaps.length === 2 && during.gaps.every(g => g === "250"), `during drag: ${JSON.stringify(during)}`);
        assert(left === 0, `${left} guides left after the drop`);
        await page.close();
    });

    // Three shapes, a and b grouped, for the gesture tests.
    const gestureShapes = page => page.evaluate(() => {
        const slide = state.slides[currentSlideIndex];
        slide.elements = slide.elements.filter(e => e.isMasterElement || e.editableMasterFooterElement);
        for (const [id, x, z, groupId] of [["ga", 100, 5, "gg"], ["gb", 300, 6, "gg"], ["gc", 700, 7, null]]) {
            slide.elements.push({ id, type: "shape", shapeType: "rectangle", x, y: 200, width: "150px", height: "100px", groupId, styles: { backgroundColor: "#94a3b8", zIndex: z } });
        }
        renderSlidesFromState();
        clearSelection();
    });
    const gestureBox = (page, id) => page.locator(`.slides .presentation-slide.present [id="${id}"]`).boundingBox();
    const gestureEl = (page, id) => page.evaluate(id => {
        const e = state.slides[currentSlideIndex].elements.find(x => x.id === id);
        return { x: Math.round(e.x), y: Math.round(e.y), w: parseFloat(e.width), h: parseFloat(e.height), z: Number(e.styles?.zIndex) };
    }, id);

    await test("gestures: a trackpad pinch (many small Ctrl+wheel steps) zooms in proportion; a middle-button drag and a space-drag over an object pan", async () => {
        const { page } = await openFreshEditor(context);
        await gestureShapes(page);
        const zoom = () => page.evaluate(() => stateZoom);
        await page.evaluate(() => resetZoom());
        const slide = await page.locator(".slides .presentation-slide.present").boundingBox();
        await page.mouse.move(slide.x + 300, slide.y + 300);
        const z0 = await zoom();
        await page.keyboard.down("Control");
        for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -3);
        await page.keyboard.up("Control");
        await page.waitForTimeout(300);
        const z1 = await zoom();
        // Each event was a fixed 10% step: 40 of them hit the 500% limit.
        assert(z1 > z0 * 1.1 && z1 < z0 * 1.4, `pinch zoom ${z0} -> ${z1}`);
        const scroll = () => page.evaluate(() => { const w = document.getElementById("canvas-wrapper"); return [w.scrollLeft, w.scrollTop]; });
        // Room to pan both ways, whatever earlier tests left open beside the canvas.
        await page.evaluate(() => { setPropertiesPanelVisible(false, { persist: false }); handleZoomSlider(2); });
        await page.waitForTimeout(300);
        const s0 = await scroll();
        await page.mouse.move(slide.x + 600, slide.y + 400);
        await page.mouse.down({ button: "middle" });
        for (let i = 1; i <= 5; i++) await page.mouse.move(slide.x + 600 - i * 10, slide.y + 400 - i * 6);
        await page.mouse.up({ button: "middle" });
        const s1 = await scroll();
        assert(s1[0] - s0[0] >= 40 && s1[1] - s0[1] >= 20, `middle drag: ${s0} -> ${s1}`);
        const c = await gestureBox(page, "gc");
        const before = await gestureEl(page, "gc");
        const selectedBefore = await page.evaluate(() => [...state.selectedIds]);
        await page.mouse.move(c.x + 20, c.y + 20);
        await page.keyboard.down(" ");
        await page.mouse.down();
        for (let i = 1; i <= 5; i++) await page.mouse.move(c.x + 20 + i * 10, c.y + 20 + i * 6);
        await page.mouse.up();
        await page.keyboard.up(" ");
        const s2 = await scroll();
        const after = await gestureEl(page, "gc");
        assert(JSON.stringify(after) === JSON.stringify(before) && s1[0] - s2[0] >= 40, `space-drag moved the object (${JSON.stringify(before)} -> ${JSON.stringify(after)}) or did not pan (${s1} -> ${s2})`);
        const selectedAfter = await page.evaluate(() => [...state.selectedIds]);
        assert(!selectedAfter.includes("gc"), `space-drag selected the object: ${JSON.stringify(selectedBefore)} -> ${JSON.stringify(selectedAfter)}`);
        await page.close();
    });

    await test("gestures: a second click on a selected group selects the object clicked; Shift keeps proportions, Ctrl resizes about the centre", async () => {
        const { page } = await openFreshEditor(context);
        await gestureShapes(page);
        const sel = () => page.evaluate(() => [...state.selectedIds].sort().join(","));
        const a = await gestureBox(page, "ga");
        await page.mouse.click(a.x + 20, a.y + 20);
        assert((await sel()) === "ga,gb", `first click: ${await sel()}`);
        await page.mouse.click(a.x + 20, a.y + 20);
        assert((await sel()) === "ga", `second click: ${await sel()}`);
        const c = await gestureBox(page, "gc");
        await page.mouse.click(c.x + 20, c.y + 20);
        await page.mouse.click(a.x + 20, a.y + 20);
        assert((await sel()) === "ga,gb", `group left and clicked again: ${await sel()}`);
        await page.mouse.click(c.x + 20, c.y + 20);
        const handle = cls => page.locator(`.slides .presentation-slide.present [id="gc"] .resize-handle.${cls}`).boundingBox();
        let h = await handle("br");
        await page.keyboard.down("Shift");
        await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
        await page.mouse.down();
        for (let i = 1; i <= 6; i++) await page.mouse.move(h.x + h.width / 2 + i * 20, h.y + h.height / 2 + i * 3);
        await page.mouse.up();
        await page.keyboard.up("Shift");
        const shifted = await gestureEl(page, "gc");
        assert(shifted.w > 200 && Math.abs(shifted.w / shifted.h - 1.5) < 0.02, `Shift resize: ${JSON.stringify(shifted)}`);
        h = await handle("rc");
        await page.keyboard.down("Control");
        await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
        await page.mouse.down();
        for (let i = 1; i <= 5; i++) await page.mouse.move(h.x + h.width / 2 + i * 10, h.y + h.height / 2);
        await page.mouse.up();
        await page.keyboard.up("Control");
        const centred = await gestureEl(page, "gc");
        const middle = el => el.x + el.w / 2;
        assert(centred.w > shifted.w + 40 && Math.abs(middle(centred) - middle(shifted)) <= 1 && Math.abs(centred.h - shifted.h) < 0.5, `Ctrl resize: ${JSON.stringify(shifted)} -> ${JSON.stringify(centred)}`);
        await page.close();
    });

    await test("gestures: the right-click menu has the clipboard and stacking order, Duplicate works, and on the empty slide it pastes where clicked", async () => {
        const { page } = await openFreshEditor(context);
        await gestureShapes(page);
        const c = await gestureBox(page, "gc");
        const open = async (x, y) => {
            await page.mouse.click(x, y, { button: "right" });
            return page.evaluate(() => [...document.querySelectorAll("#canvas-context-menu [data-ctx-action]")].map(b => b.dataset.ctxAction));
        };
        const items = await open(c.x + 20, c.y + 20);
        assert(["cut", "copy", "paste", "duplicate", "front", "back", "delete"].every(a => items.includes(a)), `object menu: ${items}`);
        await page.click('#canvas-context-menu [data-ctx-action="back"]');
        const z = await page.evaluate(() => Object.fromEntries(state.slides[currentSlideIndex].elements.filter(e => e.id.startsWith("g")).map(e => [e.id, Number(e.styles.zIndex)])));
        assert(z.gc < z.ga && z.gc < z.gb, `send to back: ${JSON.stringify(z)}`);
        const count = () => page.evaluate(() => state.slides[currentSlideIndex].elements.length);
        const n0 = await count();
        await open(c.x + 20, c.y + 20);
        await page.click('#canvas-context-menu [data-ctx-action="duplicate"]');
        await page.waitForTimeout(300);
        // It was called without the object and did nothing.
        assert((await count()) === n0 + 1, "Duplicate added nothing");
        await open(c.x + 20, c.y + 20);
        await page.click('#canvas-context-menu [data-ctx-action="copy"]');
        const slide = await page.locator(".slides .presentation-slide.present").boundingBox();
        const scale = await page.evaluate(() => getCanvasScale());
        const empty = await open(slide.x + 300 * scale, slide.y + 500 * scale);
        assert(empty.includes("paste") && empty.includes("select-all"), `slide menu: ${empty}`);
        await page.click('#canvas-context-menu [data-ctx-action="paste"]');
        await page.waitForTimeout(600);
        const pasted = await page.evaluate(() => state.selectedIds.map(id => state.slides[currentSlideIndex].elements.find(e => e.id === id)).map(e => [Math.round(e.x), Math.round(e.y)]));
        assert(pasted.length === 1 && Math.abs(pasted[0][0] - 300) <= 2 && Math.abs(pasted[0][1] - 500) <= 2, `pasted at ${JSON.stringify(pasted)}`);
        await page.close();
    });

    await test("gestures: on a touch screen two fingers pinch and pan, a finger drags an object that was not selected, a held finger opens the menu, and a double tap edits text", async () => {
        const touchContext = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
        try {
            const { page } = await openFreshEditor(touchContext);
            await gestureShapes(page);
            await page.evaluate(() => {
                state.slides[currentSlideIndex].elements.push({ id: "gt", type: "text", x: 100, y: 450, width: "400px", height: "80px", content: "Hello world", styles: { fontSize: "28px", color: "#111", zIndex: 9 } });
                renderSlidesFromState();
                clearSelection();
            });
            await page.waitForTimeout(300);
            const cdp = await touchContext.newCDPSession(page);
            const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
            const c = await gestureBox(page, "gc");
            const before = await gestureEl(page, "gc");
            await touch("touchStart", [[c.x + 20, c.y + 20]]);
            for (let i = 1; i <= 6; i++) await touch("touchMove", [[c.x + 20 + i * 12, c.y + 20]]);
            await touch("touchEnd", []);
            await page.waitForTimeout(200);
            // A finger only selected it: moving an object by touch took two goes.
            assert((await gestureEl(page, "gc")).x > before.x + 40, "finger drag did not move the object");
            const a = await gestureBox(page, "ga");
            await touch("touchStart", [[a.x + 20, a.y + 20]]);
            await page.waitForTimeout(800);
            const menuOpen = await page.evaluate(() => !document.getElementById("canvas-context-menu").classList.contains("hidden"));
            await touch("touchEnd", []);
            assert(menuOpen, "holding a finger did not open the menu");
            await page.keyboard.press("Escape");
            const t = await gestureBox(page, "gt");
            await page.touchscreen.tap(t.x + 40, t.y + 20);
            await page.waitForTimeout(80);
            await page.touchscreen.tap(t.x + 40, t.y + 20);
            await page.waitForTimeout(300);
            const editing = await page.evaluate(() => ({ editing: Boolean(document.activeElement?.isContentEditable), menu: !document.getElementById("canvas-context-menu").classList.contains("hidden") }));
            assert(editing.editing && !editing.menu, `double tap: ${JSON.stringify(editing)}`);
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
            await page.evaluate(() => { clearSelection(); resetZoom(); });
            const slide = await page.locator(".slides .presentation-slide.present").boundingBox();
            const cx = slide.x + slide.width / 2;
            const cy = slide.y + slide.height / 2;
            const z0 = await page.evaluate(() => stateZoom);
            await touch("touchStart", [[cx - 40, cy], [cx + 40, cy]]);
            for (let i = 1; i <= 10; i++) {
                await touch("touchMove", [[cx - 40 - i * 4, cy], [cx + 40 + i * 4, cy]]);
                await page.waitForTimeout(16);
            }
            await touch("touchEnd", []);
            await page.waitForTimeout(300);
            const z1 = await page.evaluate(() => stateZoom);
            const after = await page.locator(".slides .presentation-slide.present").boundingBox();
            // Two fingers 80px apart moved to 160px: twice the zoom, about the point between them.
            assert(Math.abs(z1 / z0 - 2) < 0.05, `pinch zoom ${z0} -> ${z1}`);
            assert(Math.abs(after.x + after.width / 2 - cx) < 3, `pinch centre moved: ${slide.x + slide.width / 2} -> ${after.x + after.width / 2}`);
            await touch("touchStart", [[cx - 40, cy], [cx + 40, cy]]);
            for (let i = 1; i <= 10; i++) {
                await touch("touchMove", [[cx - 40 + i * 6, cy + i * 4], [cx + 40 + i * 6, cy + i * 4]]);
                await page.waitForTimeout(16);
            }
            await touch("touchEnd", []);
            await page.waitForTimeout(300);
            const panned = await page.locator(".slides .presentation-slide.present").boundingBox();
            assert(Math.abs(panned.x - after.x - 60) < 3 && Math.abs(panned.y - after.y - 40) < 3, `two-finger pan: ${after.x},${after.y} -> ${panned.x},${panned.y}`);
            await page.close();
        } finally {
            await touchContext.close();
        }
    });

    await test("gestures: presenting, the wheel steps one slide per flick and a swipe goes forward or back; in the editor a swipe does not change slide", async () => {
        const touchContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
        try {
            const { page } = await openFreshEditor(touchContext);
            await page.evaluate(() => { addSlide(); addSlide(); addSlide(); setCurrentSlideIndex(0); Reveal.slide(0); });
            await page.waitForTimeout(300);
            const cdp = await touchContext.newCDPSession(page);
            const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
            const swipe = async dx => {
                await touch("touchStart", [[640, 420]]);
                for (let i = 1; i <= 6; i++) { await touch("touchMove", [[640 + (dx * i) / 6, 420]]); await page.waitForTimeout(16); }
                await touch("touchEnd", []);
                await page.waitForTimeout(500);
            };
            const at = () => page.evaluate(() => [currentSlideIndex, Reveal.getIndices().h]);
            await swipe(-300);
            // Reveal's own swipe changed the shown slide behind the editor's back.
            assert(JSON.stringify(await at()) === "[0,0]", `editor swipe: ${await at()}`);
            await page.evaluate(() => togglePlayMode());
            await page.waitForTimeout(1000);
            await page.mouse.move(640, 400);
            await page.mouse.wheel(0, 120);
            await page.waitForTimeout(600);
            // A trackpad's stream of small events, sent at once (sent one by one, a loaded test machine spaced
            // them out past the pause that separates two flicks).
            await page.evaluate(() => {
                const wrapper = document.getElementById("canvas-wrapper");
                for (let i = 0; i < 15; i++) wrapper.dispatchEvent(new WheelEvent("wheel", { deltaY: 8, bubbles: true, cancelable: true, clientX: 640, clientY: 400 }));
            });
            await page.waitForTimeout(600);
            const wheeled = await at();
            await swipe(-300);
            const forward = await at();
            await swipe(300);
            const back = await at();
            await page.evaluate(() => togglePlayMode());
            assert(wheeled[0] === 2 && forward[0] === 3 && back[0] === 2, `wheel ${wheeled}, swipe left ${forward}, swipe right ${back}`);
            await page.close();
        } finally {
            await touchContext.close();
        }
    });

    await test("review 2026-10-20: at 700px the top bar takes two rows and the icon-only insert bar is as wide as its icons; the drawer says Done, can be widened, and shows the chart it would cover", async () => {
        const { page } = await openFreshEditor(context);
        await page.setViewportSize({ width: 700, height: 800 });
        await page.waitForTimeout(500);
        const chrome = await page.evaluate(() => {
            const header = document.getElementById("app-toolbar").getBoundingClientRect();
            const bar = document.querySelector("#insert-toolbar-row .insert-toolbar");
            // Multiple saved projects add their own tab strip below the two
            // control rows. Its height is not a third wrapped control row.
            const tabs = document.getElementById("project-tabs").getBoundingClientRect();
            return { header: header.height - tabs.height, layout: bar.dataset.layout, bar: bar.getBoundingClientRect().width, content: bar.scrollWidth };
        });
        // The logo had a row to itself: 142px of header.
        assert(chrome.header < 115, `header ${chrome.header}px`);
        assert(chrome.layout === "compact" && chrome.bar <= chrome.content + 2 && chrome.bar < 500, `insert bar: ${JSON.stringify(chrome)}`);
        await page.evaluate(() => {
            try { localStorage.removeItem("slideforge_properties_drawer_width"); } catch (_err) {}
            setPropertiesPanelVisible(false, { persist: false });
            addChart("bar");
            const chart = state.slides[currentSlideIndex].elements.at(-1);
            Object.assign(chart, { x: 700, y: 250, width: "500px", height: "350px" });
            renderSlidesFromState();
            selectElement(chart.id, "replace");
        });
        await page.waitForTimeout(300);
        await page.click("#toggle-properties-panel");
        await page.waitForTimeout(700);
        const seen = await page.evaluate(() => {
            const chart = getActiveSlideElementDom(state.selectedIds[0]).getBoundingClientRect();
            const panel = document.getElementById("properties-panel");
            return { right: chart.right, left: chart.left, drawer: panel.getBoundingClientRect().left, done: panel.querySelector(".panel-done-label").checkVisibility() };
        });
        // The drawer covered the right of the chart being edited.
        assert(seen.done && seen.right <= seen.drawer && seen.left >= 0, `beside the drawer: ${JSON.stringify(seen)}`);
        const grip = await page.locator("#properties-panel .properties-drawer-resizer").boundingBox();
        await page.mouse.move(grip.x + 4, grip.y + 300);
        await page.mouse.down();
        for (let i = 1; i <= 5; i++) await page.mouse.move(grip.x + 4 - i * 16, grip.y + 300);
        await page.mouse.up();
        await page.waitForTimeout(500);
        const widened = await page.evaluate(() => ({ width: document.getElementById("properties-panel").offsetWidth, saved: localStorage.getItem("slideforge_properties_drawer_width") }));
        assert(widened.width >= 390 && widened.saved === String(widened.width), `widened: ${JSON.stringify(widened)}`);
        await page.click("#properties-panel .panel-collapse-btn");
        await page.waitForTimeout(300);
        assert(await page.evaluate(() => document.getElementById("properties-panel").classList.contains("hidden")), "Done left the drawer open");
        await page.evaluate(() => { try { localStorage.removeItem("slideforge_properties_drawer_width"); } catch (_err) {} });
        await page.setViewportSize({ width: 1440, height: 950 });
        await page.close();
    });

    await test("review 2026-10-20: a box plot's comparisons fold into their own section, its data opens in a large editor, and a plot that came in small offers the content area or a slide of its own", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => { addSlide(); setPropertiesPanelVisible(true); addElement("text"); addChart("bar"); });
        await page.waitForTimeout(300);
        const id = await pageAwait(page, () => insertPluginElement("box-plot", null, { ask: false }));
        await page.waitForTimeout(400);
        const notice = await page.evaluate(() => document.getElementById("placement-notice")?.innerText || "");
        // A full slide: no free space worth fitting into (spreading over the content hid it), so a new slide.
        assert(/Move to a new slide/.test(notice) && !/Fit to content area/.test(notice), `notice: ${notice}`);
        await page.evaluate(id => { selectElement(id, "replace"); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); }, id);
        await page.waitForTimeout(300);
        const panel = await page.evaluate(() => ({
            section: !!document.querySelector('#properties-panel details[data-section="plugin:box-plot:section:Comparisons"]'),
            comparisons: !!document.getElementById("prop-plugin-comparisons")?.checkVisibility(),
            load: Math.round(document.getElementById("prop-plugin-data-load").getBoundingClientRect().height),
        }));
        // "Load CSV…" broke onto two lines (about 40px tall).
        assert(panel.section && !panel.comparisons && panel.load <= 26, `box plot panel: ${JSON.stringify(panel)}`);
        await page.click("#prop-plugin-data-expand");
        const editor = page.locator("#plugin-table-editor textarea");
        await editor.waitFor();
        await editor.fill("A,B\n1,2\n3,4\n5,6");
        await page.click("#plugin-table-editor .plugin-table-editor__apply");
        await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id)?.pluginData?.data === "A,B\n1,2\n3,4\n5,6", id);
        const before = await page.evaluate(id => ({ slides: state.slides.length, w: parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).width) }), id);
        await page.evaluate(id => showPlacementNotice(id, { width: 600, height: 400 }), id);
        await page.click('#placement-notice [data-placement="slide"]');
        await page.waitForTimeout(500);
        const moved = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return { slides: state.slides.length, here: !!el, w: el && parseFloat(el.width), left: state.slides[currentSlideIndex - 1].elements.some(e => e.id === id) };
        }, id);
        assert(moved.slides === before.slides + 1 && moved.here && !moved.left && moved.w > before.w, `moved: ${JSON.stringify({ before, moved })}`);
        await page.evaluate(() => undo());
        await page.waitForTimeout(300);
        const undone = await page.evaluate(id => ({ slides: state.slides.length, back: state.slides.some(s => s.elements.some(e => e.id === id)) }), id);
        assert(undone.slides === before.slides && undone.back, `undo: ${JSON.stringify(undone)}`);
        await page.close();
    });

    await test("review 2026-10-20: the help lists gestures, and More tools can show names under the top bar's icons", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => openShortcutsModal());
        const help = await page.locator("#shortcuts-modal").innerText();
        assert(/Mouse and trackpad/.test(help) && /Touch/.test(help) && /Pinch/.test(help) && /Ctrl \+ X/.test(help), "gestures missing from the help");
        await page.evaluate(() => closeShortcutsModal());
        await page.locator("#editor-tools-menu > summary").click();
        await page.locator("#toggle-button-names").click();
        await page.waitForTimeout(200);
        const names = await page.evaluate(() => ({
            on: document.body.classList.contains("sf-button-names"),
            undo: getComputedStyle(document.getElementById("btn-undo"), "::after").content,
            saved: localStorage.getItem("slideforge_toolbar_button_names"),
        }));
        assert(names.on && names.undo === '"Undo"' && names.saved === "1", `button names: ${JSON.stringify(names)}`);
        await page.evaluate(() => setToolbarButtonNames(false));
        await page.close();
    });

    await test("presets: applied to a new slide they keep their own title and text (no lone bullet); typed text carries over as text, not [object Object]", async () => {
        const { page } = await openFreshEditor(context);
        const texts = () => page.evaluate(() => [...document.querySelectorAll(".slides .presentation-slide.present .canvas-element[data-type='text']")].map(n => n.innerText.trim().replace(/\s+/g, " ")).filter(Boolean));
        await page.evaluate(() => { addSlide(); applyPresetLayoutToCurrentSlide("two-column"); });
        await page.waitForTimeout(400);
        const fresh = await texts();
        // The empty placeholders of the new slide replaced the preset's title and text with nothing (and a "•").
        assert(fresh.includes("Compare two paths") && fresh.includes("Option A") && !fresh.includes("•"), `fresh: ${JSON.stringify(fresh)}`);
        await page.evaluate(() => addSlide());
        await page.waitForTimeout(300);
        const ids = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "text").map(e => [e.id, e.placeholder || ""]));
        const title = ids.find(([, ph]) => /title/i.test(ph));
        const body = ids.find(([, ph]) => /text/i.test(ph) && !/title/i.test(ph));
        for (const [id, lines] of [[title[0], ["My results"]], [body[0], ["first point", "second point"]]]) {
            await page.locator(`.slides .presentation-slide.present [id="${id}"]`).dblclick();
            await page.waitForTimeout(200);
            for (const [i, line] of lines.entries()) {
                if (i) await page.keyboard.press("Enter");
                await page.keyboard.type(line);
            }
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
            await page.waitForTimeout(200);
        }
        await page.evaluate(() => applyPresetLayoutToCurrentSlide("results-data"));
        await page.waitForTimeout(400);
        const typed = await texts();
        assert(typed.includes("My results") && typed.some(t => /first point.*second point/.test(t)) && !typed.some(t => t.includes("[object Object]")), `typed: ${JSON.stringify(typed)}`);
        await page.close();
    });

    await test("dark mode: the text toolbar's colour swatches keep their colours and their size", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { if (document.documentElement.dataset.theme !== "dark") toggleAppTheme(); addElement("text"); });
        await page.waitForTimeout(500);
        const swatches = await page.evaluate(() => [...document.querySelectorAll("#floating-text-palette button")].map(b => ({ bg: getComputedStyle(b).backgroundColor, w: Math.round(b.getBoundingClientRect().width) })));
        await page.evaluate(() => { if (document.documentElement.dataset.theme === "dark") toggleAppTheme(); });
        // All were transparent on the dark toolbar (they looked black), and squeezed to 6px slivers.
        const colours = new Set(swatches.map(s => s.bg));
        assert(swatches.length >= 6 && colours.size >= 6 && !colours.has("rgba(0, 0, 0, 0)") && swatches.every(s => s.w >= 12), `swatches: ${JSON.stringify(swatches)}`);
        await page.close();
    });

    await test("dropdowns: a Properties list stays open when the panel scrolls a little after it opened, and follows its dropdown", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await pageAwait(page, async () => { await insertPluginElement("box-plot", null, { ask: false }); setPropertiesPanelVisible(true); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); return true; });
        await page.waitForTimeout(400);
        await page.locator("#prop-plugin-kind").click();
        await page.waitForTimeout(200);
        const before = await page.evaluate(() => document.querySelector(".sf-select-menu")?.getBoundingClientRect().top);
        // The panel still gliding from a wheel or trackpad scroll when the list opened: it closed at once.
        await page.evaluate(() => { document.getElementById("properties-content").scrollTop += 30; });
        await page.waitForTimeout(200);
        const after = await page.evaluate(() => ({
            open: !!document.querySelector(".sf-select-menu"),
            gap: document.querySelector(".sf-select-menu")?.getBoundingClientRect().top - document.getElementById("prop-plugin-kind").getBoundingClientRect().bottom,
        }));
        assert(before !== undefined && after.open && Math.abs(after.gap - 4) <= 2, `after a small scroll: ${JSON.stringify({ before, after })}`);
        await page.keyboard.press("Escape");
        await page.close();
    });

    await test("workflow audit 2026-10-20 U1: with the expanded data editor open, Shift+Tab and Delete do not delete the plot behind it; Cancel leaves it", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, async () => { addSlide(); const id = await insertPluginElement("box-plot", null, { ask: false }); setPropertiesPanelVisible(true); _propertiesPanelActiveTab = "content"; selectElement(id, "replace"); buildPropertiesPanel(); return id; });
        await page.waitForTimeout(300);
        await page.click("#prop-plugin-data-expand");
        await page.locator("#plugin-table-editor textarea").waitFor();
        await page.keyboard.press("Shift+Tab");
        const focus = await page.evaluate(() => ({ inDialog: !!document.activeElement?.closest("#plugin-table-editor"), tag: document.activeElement?.tagName }));
        for (const key of ["Delete", "Backspace", "ArrowDown", "Shift+Tab", "Delete"]) await page.keyboard.press(key);
        // And with the focus on the page itself while the dialog is open: the slide takes no shortcuts.
        await page.evaluate(() => document.activeElement?.blur());
        for (const key of ["Delete", "ArrowDown", "Control+d"]) await page.keyboard.press(key);
        const during = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id && e.x !== undefined), id);
        const count = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "plugin").length);
        assert(count === 1, `a shortcut acted behind the dialog: ${count} plots`);
        await page.click("#plugin-table-editor .plugin-table-editor__cancel");
        await page.waitForTimeout(200);
        const after = await page.evaluate(id => state.slides[currentSlideIndex].elements.some(e => e.id === id), id);
        assert(focus.inDialog, `Shift+Tab left the dialog: ${JSON.stringify(focus)}`);
        assert(during && after, `the plot was deleted behind the dialog (during: ${!!during}, after Cancel: ${after})`);
        await page.close();
    });

    await test("workflow audit 2026-10-20 U2: applying a layout keeps a table and a chart it has no place for", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            table.tableData.cells[0][0].text = "DO NOT LOSE: Catalyst data";
            addChart("bar");
            const chart = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            renderSlidesFromState();
            clearSelection();
            setPropertiesPanelVisible(true);
            _propertiesPanelActiveTab = "layout";
            buildPropertiesPanel();
            return { table: table.id, chart: chart.id };
        });
        await page.waitForTimeout(300);
        await page.locator("#prop-slide-layout").selectOption("blank-titled");
        await page.click("#prop-apply-layout");
        await page.waitForTimeout(400);
        const kept = await page.evaluate(ids => {
            const els = state.slides[currentSlideIndex].elements;
            const table = els.find(e => e.id === ids.table);
            return { table: table?.tableData?.cells?.[0]?.[0]?.text, chart: els.some(e => e.id === ids.chart) };
        }, ids);
        assert(kept.table === "DO NOT LOSE: Catalyst data" && kept.chart, `after Apply: ${JSON.stringify(kept)}`);
        await page.close();
    });

    await test("workflow audit 2026-10-20 U3: after choosing a chart type from the list, the dropdown keeps the focus: ArrowDown and Delete do not move or delete the chart", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addChart("bar"); const id = state.selectedIds[0]; setPropertiesPanelVisible(true); _propertiesPanelActiveTab = "content"; buildPropertiesPanel(); return id; });
        await page.waitForTimeout(400);
        await page.locator("#prop-chart-type").click();
        await page.locator(".sf-select-menu__option", { hasText: /^Line$/ }).first().click();
        await page.waitForTimeout(300);
        const chosen = await page.evaluate(id => ({ type: state.slides[currentSlideIndex].elements.find(e => e.id === id)?.chartType, focus: document.activeElement?.id }), id);
        const before = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return [e.x, e.y]; }, id);
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(200);
        const moved = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return e && [e.x, e.y]; }, id);
        await page.keyboard.press("Delete");
        await page.waitForTimeout(200);
        const exists = await page.evaluate(id => state.slides[currentSlideIndex].elements.some(e => e.id === id), id);
        assert(chosen.type === "line" && chosen.focus === "prop-chart-type", `after choosing Line: ${JSON.stringify(chosen)}`);
        assert(JSON.stringify(moved) === JSON.stringify(before) && exists, `ArrowDown moved (${before} -> ${moved}) or Delete removed (${!exists}) the chart`);
        await page.close();
    });

    await test("workflow audit 2026-10-20 U4: the placement notice never spreads a chart over a table; it fits it into free space or offers a new slide", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            addSlide();
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            addChart("bar");
            await new Promise(r => setTimeout(r, 300));
            const chart = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            const notice = document.getElementById("placement-notice");
            return { table: table.id, chart: chart.id, buttons: notice ? [...notice.querySelectorAll("[data-placement]")].map(b => b.dataset.placement) : null };
        });
        assert(out.buttons && out.buttons.includes("slide"), `notice: ${JSON.stringify(out)}`);
        if (out.buttons.includes("fit")) {
            await page.click('#placement-notice [data-placement="fit"]');
            await page.waitForTimeout(300);
        }
        const overlap = await page.evaluate(({ table, chart }) => {
            const box = id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); const n = getActiveSlideElementDom(id); return { x: +e.x, y: +e.y, w: parseFloat(e.width) || n.offsetWidth, h: parseFloat(e.height) || n.offsetHeight }; };
            const a = box(table), b = box(chart);
            const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
            const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
            return w > 0 && h > 0 ? w * h : 0;
        }, out);
        // "Fit to content area" spread the chart over 100% of the table.
        assert(overlap === 0, `the chart covers ${overlap} square px of the table`);
        await page.evaluate(id => { deleteSelectedElements(); }, out.chart);
        await page.waitForTimeout(200);
        assert(!(await page.evaluate(() => document.getElementById("placement-notice"))), "the notice outlived its chart");
        await page.close();
    });

    await test("workflow audit 2026-10-20 U5: at 700x800 the equation dialog fits the window and Insert works", async () => {
        const { page } = await openFreshEditor(context);
        await page.setViewportSize({ width: 700, height: 800 });
        await page.waitForTimeout(300);
        await clickTool(page, "button[title='LaTeX Equation']");
        await page.locator("#equation-input").fill("E=mc^2");
        const box = await page.locator(".equation-primary-action").boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= 700 && box.y + box.height <= 800, `Insert at ${JSON.stringify(box)}`);
        const before = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "equation").length);
        await page.locator(".equation-primary-action").click();
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => state.slides[currentSlideIndex].elements.filter(e => e.type === "equation").length);
        await page.setViewportSize({ width: 1440, height: 950 });
        assert(after === before + 1, `equations ${before} -> ${after}`);
        await page.close();
    });

    await test("user session 2026-10-21: Bold with only a caret keeps the caret where it was (typing went to the start of the box)", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); return state.slides[currentSlideIndex].elements.find(e => /title/i.test(e.placeholder || "")).id; });
        await page.waitForTimeout(300);
        await page.locator(`.slides .presentation-slide.present [id="${id}"]`).click();
        await page.keyboard.type("Plain words");
        await page.locator("#floating-text-bold").click();
        await page.waitForTimeout(200);
        await page.keyboard.type(" here");
        const text = await page.evaluate(id => getActiveSlideElementDom(id).querySelector(".text-element-content").textContent, id);
        assert(text === "Plain words here", `typed after Bold: ${JSON.stringify(text)}`);
        await page.close();
    });

    await test("user session 2026-10-21: a double-click on a word in a box not being edited selects the word", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); return state.slides[currentSlideIndex].elements.find(e => /text/i.test(e.placeholder || "") && !/title/i.test(e.placeholder || "")).id; });
        await page.waitForTimeout(300);
        const box = page.locator(`.slides .presentation-slide.present [id="${id}"]`);
        await box.click();
        await page.keyboard.type("first line");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Catalytic routes cut waste");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.evaluate(() => clearSelection());
        await page.waitForTimeout(200);
        const point = await page.evaluate(id => {
            const host = getActiveSlideElementDom(id);
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
                const i = node.textContent.indexOf("Catalytic");
                if (i >= 0) { const r = document.createRange(); r.setStart(node, i + 2); r.setEnd(node, i + 3); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }
            }
        }, id);
        await page.mouse.dblclick(point.x, point.y);
        await page.waitForTimeout(250);
        // It went into editing with nothing selected: Bold then made the whole box bold.
        const selected = await page.evaluate(() => getSelection().toString());
        assert(selected === "Catalytic", `selected after one double-click: ${JSON.stringify(selected)}`);
        await page.close();
    });

    await test("user session 2026-10-21: a plot filling the content area lines up with the title", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const out = await pageAwait(page, async () => {
            addSlide();
            const id = await insertPluginElement("box-plot", null, { ask: false });
            const els = state.slides[currentSlideIndex].elements;
            const title = els.find(e => /title/i.test(e.placeholder || ""));
            const plot = els.find(e => e.id === id);
            return { titleX: parseFloat(title.x), plotX: parseFloat(plot.x), titleRight: parseFloat(title.x) + parseFloat(title.width), plotRight: parseFloat(plot.x) + parseFloat(plot.width) };
        });
        assert(Math.abs(out.plotX - out.titleX) <= 1 && out.plotRight <= out.titleRight + 1, `plot vs title: ${JSON.stringify(out)}`);
        await page.close();
    });

    // Saved decks and the start screen's projects need the saving API (a signed-in user or the desktop app's).
    if (!FRONTEND_ONLY) {
        await test("launch: SlideHelix reopens the deck the user was working in, and the start screen if they left it there", async () => {
            const launchContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            try {
                const page = await launchContext.newPage();
                const settle = async () => {
                    await page.waitForFunction(() => typeof isPresentationHydrating === "function" && !isPresentationHydrating() && document.querySelector(".presentation-slide"));
                    await page.waitForTimeout(800);
                    return page.evaluate(() => ({ start: Boolean(document.getElementById("start-screen") && !document.getElementById("start-screen").hidden), deck: currentPresentationId }));
                };
                await page.goto(TEST_URL, { waitUntil: "networkidle" });
                if (page.url() !== TEST_URL) await page.goto(TEST_URL, { waitUntil: "networkidle" });
                const first = await settle();
                await page.locator("#sf-start-new").click();
                await page.waitForTimeout(600);
                await page.evaluate(async () => { addSlide(); await autosavePresentationNow(); });
                await page.reload({ waitUntil: "networkidle" });
                const resumed = await settle();
                // One click from the start screen back to the deck, every launch.
                assert(first.start && !resumed.start && resumed.deck, `launches: ${JSON.stringify({ first, resumed })}`);
                await page.click("button[title^='Start screen']");
                await page.waitForTimeout(400);
                await page.reload({ waitUntil: "networkidle" });
                const leftOnStart = await settle();
                assert(leftOnStart.start, "left on the start screen, it did not come back");
                await page.close();
            } finally {
                await launchContext.close();
            }
        });
    }

    const deckElement = (page, id) => page.evaluate(id => {
        for (const [index, slide] of state.slides.entries()) {
            const el = slide.elements.find(e => e.id === id);
            if (el) return { index, el };
        }
        return null;
    }, id);
    const applyLayout = async (page, layout) => {
        await page.evaluate(() => { clearSelection(); setPropertiesPanelVisible(true); _propertiesPanelActiveTab = "layout"; buildPropertiesPanel(); });
        await page.waitForTimeout(250);
        await page.locator("#prop-slide-layout").selectOption(layout);
        await page.click("#prop-apply-layout");
        await page.waitForTimeout(500);
    };

    await test("workflow retest 2026-10-21 R1: applying a layout keeps a locked table, a rectangle, a connector and an icon", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            table.locked = true;
            addShape("rectangle");
            const rect = state.selectedIds[0];
            addConnector("line");
            const line = state.selectedIds[0];
            _insertIcon({ name: "flask", class: "fa-solid fa-flask" });
            const icon = state.selectedIds[0];
            renderSlidesFromState();
            return { table: table.id, rect, line, icon };
        });
        const slides = await page.evaluate(() => state.slides.length);
        await applyLayout(page, "blank-titled");
        const found = {};
        for (const [name, id] of Object.entries(ids)) found[name] = await deckElement(page, id);
        // All four disappeared without a word.
        assert(Object.values(found).every(Boolean), `kept: ${JSON.stringify(Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v ? v.index : null])))}`);
        assert(found.table.el.locked === true, "the table lost its lock");
        assert((await page.evaluate(() => state.slides.length)) <= slides + 1, "more than one overflow slide");
        await page.close();
    });

    await test("workflow retest 2026-10-21 R2: a table taken into a layout keeps every row and column and gets no sample rows", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            const rows = 7, cols = 6;
            const data = table.tableData;
            data.rows = rows;
            data.cols = cols;
            data.cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => ({ ...(data.cells?.[0]?.[0] || {}), text: `r${r}c${c}` })));
            data.cells[2][5].text = "DO NOT LOSE COLUMN SIX";
            data.cells[6][0].text = "DO NOT LOSE ROW SEVEN";
            data.colWidths = Array.from({ length: cols }, () => 120);
            data.rowHeights = Array.from({ length: rows }, () => 36);
            renderSlidesFromState();
            return table.id;
        });
        await applyLayout(page, "comparison-table");
        const after = await page.evaluate(() => {
            const tables = state.slides[currentSlideIndex].elements.filter(e => e.type === "table");
            return tables.map(t => ({ rows: t.tableData.cells.length, cols: t.tableData.cells[0].length, text: t.tableData.cells.flat().map(c => c.text).join("|") }));
        });
        const mine = after.find(t => t.text.includes("DO NOT LOSE"));
        assert(mine && mine.rows === 7 && mine.cols === 6 && mine.text.includes("DO NOT LOSE COLUMN SIX") && mine.text.includes("DO NOT LOSE ROW SEVEN"), `tables after: ${JSON.stringify(after)}`);
        assert(!/Risk|Fit/.test(mine.text), `sample rows mixed in: ${mine.text}`);
        await page.close();
    });

    await test("workflow retest 2026-10-21 R3: objects kept through a layout change do not cover the new title", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const title = state.slides[currentSlideIndex].elements.find(e => /title/i.test(e.placeholder || ""));
            title.content = "Measured results";
            title.textDocument = createTextDocumentFromLegacyContent("Measured results");
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            addChart("bar");
            const chart = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            renderSlidesFromState();
            return { table: table.id, chart: chart.id };
        });
        await applyLayout(page, "section-divider");
        await page.waitForTimeout(300);
        const out = await page.evaluate(ids => {
            const els = state.slides[currentSlideIndex].elements;
            const title = els.find(e => e.type === "text" && /Measured results/.test(JSON.stringify(e.content)));
            const box = e => { const n = getActiveSlideElementDom(e.id); const r = n.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
            const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
            const t = title && box(title);
            return {
                title: !!title,
                covers: Object.values(ids).map(id => els.find(e => e.id === id)).filter(Boolean).filter(e => t && hit(box(e), t)).map(e => e.type),
                kept: Object.values(ids).filter(id => state.slides.some(s => s.elements.some(e => e.id === id))).length,
            };
        }, ids);
        assert(out.title && out.kept === 2 && !out.covers.length, `after Section Divider: ${JSON.stringify(out)}`);
        await page.close();
    });

    await test("workflow retest 2026-10-21 R4: at 700px the shape, icon and symbol pickers fit the window and close with their button", async () => {
        const { page } = await openFreshEditor(context);
        await page.setViewportSize({ width: 700, height: 800 });
        await page.waitForTimeout(300);
        for (const [open, modal] of [["openShapePicker", "shape-picker-modal"], ["openIconPicker", "icon-picker-modal"], ["openSymbolPicker", "symbol-picker-modal"]]) {
            await page.evaluate(fn => window[fn](), open);
            await page.waitForTimeout(300);
            const box = await page.evaluate(id => { const r = document.querySelector(`#${id} > div`).getBoundingClientRect(); return { l: r.left, r: r.right }; }, modal);
            assert(box.l >= 0 && box.r <= 700, `${modal}: ${JSON.stringify(box)}`);
            const close = page.locator(`#${modal} button[onclick*="close"], #${modal} button[aria-label*="Close" i], #${modal} button:has(.fa-xmark)`).first();
            await close.click({ timeout: 3000 });
            await page.waitForTimeout(200);
            assert(await page.evaluate(id => getComputedStyle(document.getElementById(id)).display === "none", modal), `${modal} did not close`);
        }
        await page.setViewportSize({ width: 1440, height: 950 });
        await page.close();
    });

    await test("workflow retest 2026-10-21 R5: a turned table counts with its turned outline: no fit over it, and a fit beside a smaller one keeps clear", async () => {
        const { page } = await openFreshEditor(context);
        const setup = width => page.evaluate(async width => {
            addSlide();
            addElement("table");
            const table = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            table.rotation = 30;
            if (width) Object.assign(table, { x: 80, width: `${width}px` });
            renderSlidesFromState();
            addChart("bar");
            await new Promise(r => setTimeout(r, 300));
            const chart = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            const notice = document.getElementById("placement-notice");
            return { table: table.id, chart: chart.id, fit: !!notice?.querySelector('[data-placement="fit"]'), text: notice?.innerText || "" };
        }, width);
        const overlap = ids => page.evaluate(ids => {
            const r = id => getActiveSlideElementDom(id).getBoundingClientRect();
            const a = r(ids.table), b = r(ids.chart);
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            return w > 0 && h > 0 ? Math.round(w * h) : 0;
        }, ids);
        // The table as inserted, turned 30 degrees: its outline covers most of the slide. The upright box said
        // the lower part was free, and "Fit into the free space" spread the chart over the table.
        const big = await setup(0);
        assert(!big.fit && /Move to a new slide/.test(big.text), `big turned table: ${JSON.stringify(big)}`);
        // A narrower turned table leaves room: whatever is offered keeps clear of it.
        const small = await setup(360);
        if (small.fit) {
            await page.click('#placement-notice [data-placement="fit"]');
            await page.waitForTimeout(300);
        }
        const covered = await overlap(small);
        assert(covered === 0, `the chart covers ${covered} square px of the narrower turned table (fit offered: ${small.fit})`);
        await page.close();
    });

    await test("coverage 2026-10-21: a layout keeps a group of a rectangle and a text box together", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            addShape("rectangle");
            const rect = state.selectedIds[0];
            addElement("text");
            const text = state.selectedIds[0];
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === text);
            el.content = "Second result";
            el.textDocument = createTextDocumentFromLegacyContent("Second result");
            renderSlidesFromState();
            setSelectedIds([rect, text]);
            groupSelected();
            return { rect, text, group: state.slides[currentSlideIndex].elements.find(e => e.id === rect).groupId };
        });
        await applyLayout(page, "content-slide");
        const after = await page.evaluate(ids => {
            const all = state.slides.flatMap(s => s.elements);
            const textEl = all.find(e => /Second result/.test(JSON.stringify(e.content || "")));
            const rectEl = all.find(e => e.id === ids.rect);
            return { rectGroup: rectEl?.groupId, textGroup: textEl?.groupId, sameSlide: state.slides.some(s => s.elements.includes(rectEl) && s.elements.includes(textEl)) };
        }, ids);
        // The text box went into a text slot of the layout and the rectangle stayed alone with the group's id.
        assert(after.rectGroup === ids.group && after.textGroup === ids.group && after.sameSlide, `group after the layout: ${JSON.stringify(after)}`);
        await page.close();
    });

    await test("coverage 2026-10-21: a connector between two text boxes stays attached through a layout change, and follows them", async () => {
        const { page } = await openFreshEditor(context);
        const ids = await page.evaluate(() => {
            addSlide();
            const made = [];
            for (const [words, x] of [["Input", 120], ["Output", 760]]) {
                addElement("text");
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === state.selectedIds[0]);
                Object.assign(el, { x, y: 420, content: words, textDocument: createTextDocumentFromLegacyContent(words) });
                made.push(el.id);
            }
            renderSlidesFromState();
            setSelectedIds(made);
            addConnector("line");
            const line = state.slides[currentSlideIndex].elements.find(e => e.type === "connector");
            return { a: made[0], b: made[1], line: line.id, bound: [line.connectorBindings?.start?.id, line.connectorBindings?.end?.id] };
        });
        assert(ids.bound.includes(ids.a) && ids.bound.includes(ids.b), `connector not attached to start with: ${JSON.stringify(ids)}`);
        await applyLayout(page, "content-slide");
        const after = await page.evaluate(ids => {
            const els = state.slides[currentSlideIndex].elements;
            const line = els.find(e => e.id === ids.line);
            const targets = [line?.connectorBindings?.start?.id, line?.connectorBindings?.end?.id];
            return { line: !!line, bound: targets, exist: targets.map(id => !!els.find(e => e.id === id)) };
        }, ids);
        // Both bindings pointed at ids the layout had replaced, and rendering dropped them.
        assert(after.line && after.exist.length === 2 && after.exist.every(Boolean), `connector after the layout: ${JSON.stringify(after)}`);
        // And it follows: one of the boxes dragged down 120px, the connector's end goes with it.
        const box = await page.locator(`.slides .presentation-slide.present [id="${after.bound[0]}"]`).boundingBox();
        const end = () => page.evaluate(id => { const c = state.slides[currentSlideIndex].elements.find(e => e.id === id); const p = getConnectorPoints(c)[0]; return (Number(c.y) || 0) + p.y; }, ids.line);
        const before = await end();
        await page.mouse.click(box.x + 8, box.y + 4);
        await page.mouse.move(box.x + 8, box.y + 4);
        await page.mouse.down();
        for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + 8, box.y + 4 + i * 15);
        await page.mouse.up();
        await page.waitForTimeout(300);
        const moved = await end();
        assert(moved - before > 30, `the connector end did not follow the box: ${before} -> ${moved}`);
        await page.close();
    });

    await test("overnight: Ctrl+C on a shape and Ctrl+V on another slide pastes the shape, not a \"[shape]\" text box", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => { addSlide(); addShape("rectangle"); return state.selectedIds[0]; });
        await page.waitForTimeout(300);
        await page.locator(`.slides .presentation-slide.present [id="${id}"]`).click();
        await page.keyboard.press("Control+c");
        await page.evaluate(() => addSlide());
        await page.waitForTimeout(300);
        await page.locator(".slides .presentation-slide.present").first().click({ position: { x: 20, y: 20 } });
        await page.keyboard.press("Control+v");
        await page.waitForTimeout(500);
        const pasted = await page.evaluate(() => state.slides[currentSlideIndex].elements.map(e => e.type === "text" ? `text:${JSON.stringify(e.content)}` : e.type));
        assert(pasted.includes("shape") && !pasted.some(p => p.includes("[shape]")), `pasted: ${JSON.stringify(pasted)}`);
        await page.close();
    });

    // Saves to /api/presentations/ need the saving API (a signed-in user or the desktop app's).
    if (!FRONTEND_ONLY) {
        await test("overnight: two saves at once both land, and an unchanged deck counts as saved", async () => {
            const { page } = await openFreshEditor(context);
            const r = await pageAwait(page, async () => {
                await autosavePresentationNow();
                // The same deck twice in a row: identical snapshots (text documents kept their ids).
                const stable = getPersistableFingerprint() === getPersistableFingerprint();
                const savedAfterOpen = _persistedStateIsCurrent();
                // Looked up for each edit: a save normalises the state, which replaces the element objects.
                const title = () => state.slides[0].elements.find(e => e.placeholder === "Click to add title");
                delete title().textDocument;
                title().content = "first edit";
                const first = autosavePresentationNow();
                await new Promise(resolve => setTimeout(resolve, 5));
                delete title().textDocument;
                title().content = "second edit";
                const second = autosavePresentationNow();
                const results = await Promise.allSettled([first, second]);
                const server = await _presentationRequest(`/api/presentations/${currentPresentationId}/`, { method: "GET" });
                return {
                    stable,
                    savedAfterOpen,
                    results: results.map(x => x.status),
                    server: String(server.state.slides[0].elements.find(e => e.placeholder === "Click to add title").content),
                    current: _persistedStateIsCurrent(),
                    hint: document.querySelector("#project-save-hint")?.textContent || "",
                };
            });
            assert(r.stable && r.savedAfterOpen, `snapshots of an unchanged deck differ: ${JSON.stringify(r)}`);
            assert(r.results.every(x => x === "fulfilled") && r.server.includes("second edit"), `overlapping saves: ${JSON.stringify(r)}`);
            assert(r.current && !/conflict/i.test(r.hint), `after both saves: ${JSON.stringify(r)}`);
            await page.close();
        });
    }

    await test("overnight: an equation inserted before KaTeX's fonts load is measured again and fits its box", async () => {
        const { page } = await openFreshEditor(context);
        const r = await pageAwait(page, async () => {
            addSlide();
            // As if the fonts had not arrived: the first measurement uses the fallback width.
            const realLayout = equationLayout;
            equationLayout = (html, size) => ({ ...realLayout(html, size), width: `${Math.round(parseFloat(realLayout(html, size).width) * 0.8)}px` });
            addEquationElement("\\nabla \\times \\left( \\frac{1}{\\varepsilon(\\mathbf r)} \\nabla \\times \\mathbf H(\\mathbf r) \\right) = \\left(\\frac{\\omega}{c}\\right)^2 \\mathbf H(\\mathbf r)");
            const id = state.selectedIds[0];
            const narrow = parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).width);
            equationLayout = realLayout;
            await new Promise(resolve => setTimeout(resolve, 1500));
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const box = node.getBoundingClientRect();
            const k = node.querySelector(".katex").getBoundingClientRect();
            return { narrow, width: parseFloat(el.width), inside: k.left >= box.left - 1 && k.right <= box.right + 1 };
        });
        assert(r.width > r.narrow && r.inside, `equation still cut off: ${JSON.stringify(r)}`);
        await page.close();
    });

    await test("Field study: typing survives closing before autosave without pagehide", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(async () => { await autosavePresentationNow(); });
        await page.waitForTimeout(1500);
        await page.evaluate(() => window.removeEventListener("pagehide", flushUnsavedChangesOnExit));
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(el => el.type === "text").id);
        await page.locator(`.slides [id="${id}"] .text-element-content`).dblclick();
        await page.keyboard.type("Last second text");
        await page.close();
        const reopened = await openEditor(context);
        const recovered = await reopened.page.evaluate(id => state.slides.flatMap(s => s.elements).find(el => el.id === id)?.content, id);
        assert(String(recovered).includes("Last second text"), `lost typing: ${JSON.stringify(recovered)}`);
        await reopened.page.close();
    });

    await test("Field study: typing backs up only its box, and stale typing is refused", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(async () => { await autosavePresentationNow(); });
        await page.waitForTimeout(1500);
        const id = await page.evaluate(() => {
            // A large picture: a full snapshot per keystroke would serialise it every time.
            state.slides[currentSlideIndex].elements.push({ id: "typing-big-picture", type: "image", x: 0, y: 0, width: "10px", height: "10px",
                content: "data:image/png;base64," + "A".repeat(2_000_000), styles: {} });
            window.__snapshots = 0;
            const original = getPersistableState;
            getPersistableState = (...args) => { window.__snapshots++; return original(...args); };
            return state.slides[currentSlideIndex].elements.find(el => el.type === "text").id;
        });
        await page.locator(`.slides [id="${id}"] .text-element-content`).dblclick();
        await page.evaluate(() => { window.__snapshots = 0; });
        await page.keyboard.type("twenty typed letters");
        const result = await page.evaluate(id => {
            const typing = JSON.parse(localStorage.getItem(UNSAVED_TYPING_STORAGE_KEY) || "null");
            return { snapshots: window.__snapshots, kept: String(typing?.elements?.[id]?.content || ""), size: localStorage.getItem(UNSAVED_TYPING_STORAGE_KEY).length };
        }, id);
        assert(result.snapshots <= 2, `deck serialised ${result.snapshots} times for 20 keystrokes`);
        assert(result.kept.includes("twenty typed letters") && result.size < 20_000, JSON.stringify({ ...result, kept: result.kept.slice(0, 80) }));
        // Kept typing for a deck the server has since moved past (another save landed) is not applied.
        const refused = await page.evaluate(id => {
            localStorage.setItem(UNSAVED_TYPING_STORAGE_KEY, JSON.stringify({ scope: "typing-test", autosaveVersion: 3, pendingFingerprints: [],
                elements: { [id]: { content: "stale" } } }));
            const applied = _takeTypingBackup("typing-test", typing => typing.autosaveVersion === 5);
            return { applied, left: localStorage.getItem(UNSAVED_TYPING_STORAGE_KEY) };
        }, id);
        assert(refused.applied === 0 && refused.left === null, JSON.stringify(refused));
        await page.close();
    });

    await test("Field study: molecule drag releases over its iframe", async () => {
        const { page } = await openFreshEditor(context);
        const id = await page.evaluate(() => {
            addElement("molecule");
            return state.slides[currentSlideIndex].elements.find(el => el.type === "molecule").id;
        });
        await page.evaluate(id => selectElement(id, "replace"), id);
        const grip = await page.locator(`.slides [id="${id}"] .molecule-editor-grip`).boundingBox();
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + 70, grip.y + 60, { steps: 10 });
        await page.mouse.up();
        const position = () => page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(el => el.id === id);
            return [el.x, el.y];
        }, id);
        const dropped = await position();
        await page.mouse.move(900, 600, { steps: 10 });
        assert(JSON.stringify(await position()) === JSON.stringify(dropped), "molecule kept following after release");
        assert(!await page.evaluate(() => document.body.classList.contains("sf-moving-element")), "drag stayed active");
        await page.close();
    });

    await test("Field study: exported molecule loads when index.html opens from disk", async () => {
        const { page } = await openFreshEditor(context);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-field-offline-"));
        const files = writeTestProtein(dir);
        await page.evaluate(({ data, trajectory }) => {
            state = buildDefaultPresentationState();
            currentSlideIndex = 0;
            state.slides[0].elements = [];
            renderSlidesFromState();
            _upsertMoleculeElement({
                ...createMoleculeElementData({ data, isTrajectory: true }),
                moleculeTrajectory: { format: "dcd", url: trajectory },
                moleculePlayback: { mode: "ping-pong", startFrame: 5, fps: 8, advance: true },
            });
        }, { data: fs.readFileSync(files.pdb, "utf8"), trajectory: "data:application/octet-stream;base64," + fs.readFileSync(files.dcd, "base64") });
        const live = page.frameLocator(".slides .molecule-embed-frame");
        await live.locator("#traj-next").click();
        await live.locator("#inspect-toggle").click();
        await live.locator("#inspect-name").fill("Intermediate");
        await live.locator("#mol-save-view").click();
        await page.waitForFunction(() => getPersistableState().slides[0].elements[0].moleculeNotes?.views?.[0]?.frame === 6);
        const base64 = await pageAwait(page, async () => (await buildViewerBundle()).arrayBuffer().then(bytes => {
            const data = new Uint8Array(bytes);
            let binary = "";
            for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
            return btoa(binary);
        }));
        const zip = await require("jszip").loadAsync(base64, { base64: true });
        for (const [name, entry] of Object.entries(zip.files)) {
            if (entry.dir) continue;
            const destination = path.join(dir, name);
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            fs.writeFileSync(destination, await entry.async("nodebuffer"));
        }
        const offline = await context.newPage();
        try {
            await offline.goto(require("url").pathToFileURL(path.join(dir, "index.html")).href);
            const frame = offline.frameLocator('iframe[data-molecule="true"]');
            await frame.locator("canvas").first().waitFor({ timeout: 60000 });
            assert(await frame.locator("canvas").count() > 0, "no molecule canvas from disk");
            await frame.locator("#traj-play").waitFor();
            assert(await frame.locator("#traj-mode").inputValue() === "ping-pong", "Offline export lost playback mode");
            assert(await frame.locator("#traj-number").inputValue() === "5", "Offline export lost starting frame");
            await frame.locator("#traj-last").click();
            assert(await frame.locator("#traj-number").inputValue() === "20", "Offline trajectory could not seek");
            await frame.locator("#viewer canvas").first().click();
            await frame.locator("#mol-views option").filter({ hasText: "Intermediate" }).waitFor({ state: "attached" });
            await offline.waitForTimeout(700);
            assert(await frame.locator("#traj-number").inputValue() === "6", "Clicking did not advance to the saved frame");
        } finally {
            await offline.close();
            await page.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("Field study: wide equations fit and Blank subtitles follow dark themes", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            state = buildDefaultPresentationState();
            state.slides[0].elements[1].styles.color = "#4b5563";
            renderSlidesFromState();
            changePresentationTheme("graphite");
            const subtitle = state.slides[0].elements[1].styles.color;
            addEquationElement(String.raw`\Delta G = \Delta H - T\Delta S + RT\ln\left(\frac{[C]^c[D]^d}{[A]^a[B]^b}\right) + \sum_{i=1}^{n} \mu_i n_i`);
            const equation = state.slides[0].elements.find(el => el.type === "equation");
            const host = document.getElementById(equation.id).querySelector(".equation-container");
            const math = host.querySelector(".katex-html");
            return { subtitle, expected: getPresentationTheme().defaultMutedColor,
                width: parseFloat(equation.width), hostWidth: host.clientWidth, mathWidth: math.getBoundingClientRect().width / getCanvasScale() };
        });
        assert(result.subtitle === result.expected, JSON.stringify(result));
        assert(result.width > 400 && result.mathWidth <= result.hostWidth, JSON.stringify(result));
        await page.close();
    });

    await test("Plugins: the function plot's parser follows precedence, reads 2x and 2sin(x), and points at errors", async () => {
        const { page } = await openFreshEditor(context);
        await pageAwait(page, () => SlideForgePlugins.ready.then(() => true));
        const results = await page.evaluate(() => {
            const parse = window.SlideForgeFunctionParser.parse;
            const value = (text, x = 0) => parse(text)(x);
            const error = text => {
                try {
                    parse(text);
                    return "";
                } catch (e) {
                    return e.message;
                }
            };
            return {
                precedence: value("2+3*4"),
                power: value("2^3^2"),
                cosineSquared: value("cos(pi x)^2", 0.25),
                explicitCosineSquared: value("(cos(pi x))^2", 0.25),
                sineSquared: value("sin(x)^2", 1),
                negativeSquare: value("-x^2", 3),
                negativeExponent: value("2^-1"),
                implicit: value("2x", 3),
                implicitFunction: value("2sin(x)", Math.PI / 2),
                implicitBrackets: value("(x+1)(x-1)", 3),
                spaceArgument: value("sin x", Math.PI / 2),
                letters: value("2pix", 1),
                functions: value("sqrt(16) + abs(-2) + log 100 + ln(e) + floor(2.7) + ceil(0.2)"),
                exp: value("e^(ln 5)"),
                division: value("1/2x", 4),
                errors: {
                    operator: error("2+*3"),
                    bare: error("sin"),
                    unknown: error("foo(x)"),
                    open: error("(x+1"),
                    character: error("2#3"),
                    empty: error("   "),
                },
            };
        });
        const near = (a, b) => Math.abs(a - b) < 1e-9;
        assert(near(results.cosineSquared, 0.5) && near(results.cosineSquared, results.explicitCosineSquared) && near(results.sineSquared, Math.sin(1) ** 2), `function powers: ${JSON.stringify(results)}`);
        assert(results.precedence === 14 && results.power === 512 && results.negativeSquare === -9 && results.negativeExponent === 0.5, `precedence: ${JSON.stringify(results)}`);
        assert(results.implicit === 6 && near(results.implicitFunction, 2) && results.implicitBrackets === 8 && near(results.spaceArgument, 1), `implicit multiplication: ${JSON.stringify(results)}`);
        assert(near(results.letters, 2 * Math.PI) && near(results.functions, 4 + 2 + 2 + 1 + 2 + 1) && near(results.exp, 5) && results.division === 2, `functions: ${JSON.stringify(results)}`);
        assert(/Position 3: unexpected “\*”/.test(results.errors.operator), `operator error: ${results.errors.operator}`);
        assert(/sin needs an argument/.test(results.errors.bare), `bare function: ${results.errors.bare}`);
        assert(/“foo” is not a known name/.test(results.errors.unknown), `unknown name: ${results.errors.unknown}`);
        assert(/position 1 is not closed/.test(results.errors.open), `open bracket: ${results.errors.open}`);
        assert(/Position 2: “#” is not allowed/.test(results.errors.character), `character: ${results.errors.character}`);
        assert(/Type an expression/.test(results.errors.empty), `empty: ${results.errors.empty}`);
        await page.close();
    });

    await test("Plugins: a function plot draws one curve per line, breaks tan(x) and 1/x at their asymptotes, and names a bad line", async () => {
        const { page } = await openFreshEditor(context);
        const id = await pageAwait(page, () =>
            insertPluginElement("function-plot", { expressions: "tan(x)\n1/x ; #ff0000 ; inverse\nx^2/10", xMin: "-pi", xMax: "pi" }),
        );
        const curves = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return [...doc.querySelectorAll("path[data-curve]")].map(path => ({ segments: Number(path.getAttribute("data-segments")), stroke: path.getAttribute("stroke") }));
        }, id);
        assert(curves.length === 3, `${curves.length} curves`);
        assert(curves[0].segments === 3, `tan(x) on −π…π in ${curves[0].segments} pieces, not 3`);
        assert(curves[1].segments === 2 && curves[1].stroke === "#ff0000", `1/x: ${JSON.stringify(curves[1])}`);
        assert(curves[2].segments === 1, "a smooth curve was broken");
        assert((await pluginSvg(page, id)).includes(">inverse<"), "legend label missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { expressions: "sin(x)\n2+*x" }), id);
        await page.waitForFunction(id => /Line 2 \(2\+\*x\): Position 3/.test(getPluginElementError(id)), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { expressions: "x", xMin: "pi", xMax: "-pi" }), id);
        await page.waitForFunction(id => /“x to” must be greater/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a ray diagram puts the image where 1/f = 1/dₒ + 1/dᵢ says, real or virtual, for lenses and mirrors", async () => {
        const { page } = await openFreshEditor(context);
        const cases = [
            { kind: "converging-lens", focalLength: 10, objectDistance: 25, f: 10, real: true },
            { kind: "converging-lens", focalLength: 10, objectDistance: 5, f: 10, real: false },
            { kind: "diverging-lens", focalLength: 12, objectDistance: 20, f: -12, real: false },
            { kind: "concave-mirror", focalLength: 10, objectDistance: 30, f: 10, real: true },
            { kind: "concave-mirror", focalLength: 10, objectDistance: 6, f: 10, real: false },
            { kind: "convex-mirror", focalLength: 10, objectDistance: 20, f: -10, real: false },
        ];
        for (const item of cases) {
            const id = await pageAwait(page, data => insertPluginElement("ray-optics", data), { kind: item.kind, focalLength: item.focalLength, objectDistance: item.objectDistance, objectHeight: 3 });
            const drawn = await page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
                const root = doc.documentElement;
                return {
                    distance: Number(root.getAttribute("data-image-distance")),
                    magnification: Number(root.getAttribute("data-magnification")),
                    dashed: doc.querySelectorAll("[stroke-dasharray]").length,
                    text: root.textContent,
                };
            }, id);
            const lens = 1 / item.objectDistance + 1 / drawn.distance;
            assert(Math.abs(lens - 1 / item.f) < 1e-9, `${item.kind} dₒ=${item.objectDistance}: 1/dₒ + 1/dᵢ = ${lens}, 1/f = ${1 / item.f}`);
            assert(Math.abs(drawn.magnification + drawn.distance / item.objectDistance) < 1e-9, `${item.kind}: m = ${drawn.magnification}`);
            assert((drawn.distance > 0) === item.real && drawn.text.includes(item.real ? "real" : "virtual"), `${item.kind} dₒ=${item.objectDistance}: dᵢ = ${drawn.distance}`);
            // Virtual images come from the dashed backward extensions of the rays.
            assert(item.real ? drawn.dashed === 0 : drawn.dashed >= 3, `${item.kind} dₒ=${item.objectDistance}: ${drawn.dashed} dashed lines`);
        }
        const focal = await pageAwait(page, () => insertPluginElement("ray-optics", { kind: "converging-lens", focalLength: 10, objectDistance: 10 }));
        assert((await pluginSvg(page, focal)).includes("Image at infinity"), "an object at the focal point does not say the image is at infinity");
        await page.close();
    });

    await test("Plugins: Feynman diagrams draw fermion arrows, photon waves, gluon loops and dashed scalars, presets fill the text", async () => {
        const { page } = await openFreshEditor(context);
        const id = await pageAwait(page, () => insertPluginElement("feynman", { preset: "ee-mumu" }));
        const count = selector => countInSvg(page, id, selector);
        assert((await count('path[data-line="fermion"]')) === 2 && (await count('path[data-line="antifermion"]')) === 2, "fermion lines");
        assert((await count('path[data-line="photon"]')) === 1 && (await count("path[data-arrow]")) === 4 && (await count("circle")) === 2, "photon, arrows or vertices");
        const svg = await pluginSvg(page, id);
        assert(["γ", "μ⁻", "μ⁺", "e⁻", "e⁺"].every(label => svg.includes(`>${label}<`)), "particle labels not turned into symbols");
        // A preset replaces the text; editing the text makes the diagram the user's own.
        await pageAwait(page, id => SlideForgePlugins.update(id, { preset: "higgs-ggf" }), id);
        let data = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData, id);
        assert(data.spec.includes("scalar t3 h H"), "choosing a preset did not fill its text");
        assert((await count('path[data-line="gluon"]')) === 2 && (await count('path[data-line="scalar"][stroke-dasharray]')) === 1, "gluons or the dashed scalar missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { spec: "point a 0 0\nvertex b 2 0\nghost a b c bend=0.5" }), id);
        data = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData, id);
        assert(data.preset === "custom", `edited text kept preset ${data.preset}`);
        assert((await count('path[data-line="ghost"][stroke-dasharray]')) === 1, "dotted ghost line missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { spec: "point a 0 0\nfermion a nowhere e" }), id);
        await page.waitForFunction(id => /Line 2: no point or vertex called “nowhere”/.test(getPluginElementError(id)), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { spec: "point a 0 0\npoint b 1 0\nwiggle a b" }), id);
        await page.waitForFunction(id => /Line 3: “wiggle” is not point, vertex or a line type/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a circuit draws each part between its nodes with values, junction dots and ground, and names a missing node", async () => {
        const { page } = await openFreshEditor(context);
        const id = await pageAwait(page, () => insertPluginElement("circuit"));
        const count = selector => countInSvg(page, id, selector);
        assert((await count('[data-kind="resistor"]')) === 1 && (await count('[data-kind="capacitor"]')) === 1 && (await count('[data-kind="voltage"]')) === 1, "parts missing");
        // Junctions: node a (R1, W1, C1) and node g2 (C1, W2, W3, ground).
        assert((await count("[data-junction]")) === 2 && (await count("[data-ground]")) === 1, "junction dots or ground missing");
        const svg = await pluginSvg(page, id);
        assert(svg.includes(">R1 10 kΩ<") && svg.includes(">C1 100 nF<") && svg.includes(">V1 5V<"), "labels with values missing");
        // Labels stay inside the drawing.
        const inside = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            const [, , w, h] = doc.documentElement.getAttribute("viewBox").split(" ").map(Number);
            return [...doc.querySelectorAll("svg > text")].every(t => Number(t.getAttribute("y")) > 0 && Number(t.getAttribute("y")) < h && Number(t.getAttribute("x")) < w);
        }, id);
        assert(inside, "a label is outside the drawing");
        assert(svg.includes("<path d=\"M") && !(await count('[data-kind="resistor"] rect')), "US resistor is not a zigzag");
        await pageAwait(page, id => SlideForgePlugins.update(id, { style: "iec" }), id);
        assert((await count('[data-kind="resistor"] rect')) === 1, "IEC resistor is not a box");
        await pageAwait(page, id => SlideForgePlugins.update(id, { spec: "node a 0 0\nnode b 2 0\nR2 a zz 1k" }), id);
        await page.waitForFunction(id => /Line 3: no node called “zz”/.test(getPluginElementError(id)), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { spec: "node a 0 0\nnode b 2 0\nQ1 a b" }), id);
        await page.waitForFunction(id => /“Q1” does not start with a known part letter/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: Kaplan–Meier curves match the 6-MP leukaemia reference (survival, log–log bands, medians, log-rank)", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("kaplan-meier", { medians: true }));
        const numbers = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return JSON.parse(doc.querySelector("desc").textContent);
        }, id);
        const [mp, placebo] = numbers.groups;
        const at = (group, time) => group.steps.find(step => step[0] === time);
        // Reference: R survfit(Surv(time, status) ~ group, conf.type = "log-log") on Freireich et al. (1963).
        const close = (a, b, tolerance = 5e-4) => Math.abs(a - b) <= tolerance;
        assert(close(at(mp, 6)[1], 0.857143) && close(at(mp, 6)[2], 0.619718) && close(at(mp, 6)[3], 0.951552), `6-MP at 6: ${at(mp, 6)}`);
        assert(close(at(mp, 23)[1], 0.448179) && close(at(mp, 23)[2], 0.188052) && close(at(mp, 23)[3], 0.680143), `6-MP at 23: ${at(mp, 23)}`);
        assert(close(at(placebo, 8)[1], 0.380952) && at(placebo, 23)[1] === 0, `placebo: ${at(placebo, 8)} / ${at(placebo, 23)}`);
        assert(mp.median === 23 && placebo.median === 8, `medians ${mp.median}, ${placebo.median}`);
        assert(numbers.test.df === 1 && close(numbers.test.chi2, 16.7929, 1e-3) && Math.abs(numbers.test.p / 4.1688e-5 - 1) < 0.01, `log-rank ${JSON.stringify(numbers.test)}`);
        const svg = await pluginSvg(page, id);
        assert(svg.includes("Log-rank p &lt; 0.001") && svg.includes("Number at risk"), "log-rank result or numbers at risk missing");
        // 12 censored 6-MP patients, none on placebo: one tick mark each.
        assert((await countInSvg(page, id, 'path[stroke="#0072B2"][d*="v"]:not([fill])')) === 12, "censoring marks");
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Time,Event\n5,1\n3,maybe" }), id);
        await page.waitForFunction(id => /Row 3: needs a time/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a volcano plot sorts points by both thresholds, counts them and labels the top hits without overlaps", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("volcano"));
        const read = () =>
            page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
                const texts = [...doc.querySelectorAll("text")].map(t => t.textContent);
                const hits = [...doc.querySelectorAll("text.hit")].map(t => ({ x: Number(t.getAttribute("x")), y: Number(t.getAttribute("y")), w: SlideForgePlugins.measureText(t.textContent, { size: Number(t.getAttribute("font-size")) }), h: Number(t.getAttribute("font-size")), label: t.textContent }));
                return { texts, hits, colours: [...doc.querySelectorAll("circle")].map(c => c.getAttribute("fill")) };
            }, id);
        const first = await read();
        assert(first.texts.includes("Up 6") && first.texts.includes("Down 5") && first.texts.includes("Not significant 9"), `legend: ${first.texts.slice(0, 12)}`);
        assert(first.hits.length > 0 && first.hits.length <= 8 && first.hits.some(h => h.label === "IL6"), `labels: ${first.hits.map(h => h.label)}`);
        const clash = first.hits.some((a, i) => first.hits.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y - a.h < b.y && b.y - b.h < a.y));
        assert(!clash, "two labels overlap");
        await pageAwait(page, id => SlideForgePlugins.update(id, { fcThreshold: 3 }), id);
        const strict = await read();
        assert(strict.texts.includes("Up 2") && strict.texts.includes("Down 2"), `|log2FC| ≥ 3: ${strict.texts.slice(0, 6)}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "A,1,1.5" }), id);
        await page.waitForFunction(id => /p-value between 0 and 1/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a heatmap z-scores rows and clusters similar rows next to each other", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("heatmap", { data: "Row,a,b,c\nR1,1,2,3\nR2,10,20,30", zscore: "rows", clusterRows: false, values: true, decimals: 2 }),
        );
        const cells = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return [...doc.querySelectorAll("text")].map(t => t.textContent).filter(t => /^-?\d+\.\d\d$/.test(t));
        }, id);
        assert(JSON.stringify(cells) === JSON.stringify(["-1.00", "0.00", "1.00", "-1.00", "0.00", "1.00"]), `row z-scores: ${cells}`);
        // A and C are alike, B and D are alike: clustering puts each pair together, whatever the order of the pairs.
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Row,x,y\nA,1,1\nB,10,10\nC,1.1,1\nD,10,9.9", zscore: "none", clusterRows: true, values: false }), id);
        const order = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const doc = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
            return [...doc.querySelectorAll("text")].filter(t => /^[ABCD]$/.test(t.textContent)).sort((a, b) => Number(a.getAttribute("y")) - Number(b.getAttribute("y"))).map(t => t.textContent).join("");
        }, id);
        assert(["ACBD", "CABD", "ACDB", "CADB", "BDAC", "DBAC", "BDCA", "DBCA"].includes(order), `clustered row order ${order}`);
        assert((await countInSvg(page, id, "path[stroke]")) >= 1, "no dendrogram");
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Row,x\nA,one" }), id);
        await page.waitForFunction(id => /“one” is not a number/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a colour bar shows its range with round ticks, either way round", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("colorbar", { colormap: "magma", min: -2, max: 2, label: "z-score" }));
        const svg = await pluginSvg(page, id);
        assert(["-2", "-1", "0", "1", "2"].every(t => svg.includes(`>${t}</text>`)) && svg.includes(">z-score<"), "ticks or label missing");
        assert(svg.includes('stop-color="#000004"') && svg.includes('stop-color="#fcfdbf"'), "magma's end colours missing");
        await pageAwait(page, id => SlideForgePlugins.update(id, { orientation: "vertical" }), id);
        assert((await pluginSvg(page, id)).includes('x1="0" y1="1" x2="0" y2="0"'), "vertical bar does not run bottom to top");
        await pageAwait(page, id => SlideForgePlugins.update(id, { min: 3, max: 1 }), id);
        await page.waitForFunction(id => /must be larger/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("Plugins: a paper badge reads arXiv ids, DOIs and links, and its QR code points at the paper", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("paper-badge", { id: "https://arxiv.org/abs/2401.01234v2", title: "" }, { ask: false }));
        const svg = await pluginSvg(page, id);
        assert(svg.includes(">arXiv:2401.01234v2<") && svg.includes(">arXiv<"), "arXiv id or heading missing");
        const png = await page.evaluate(async id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const img = new Image();
            img.src = el.pluginPreview;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth * 4;
            canvas.height = img.naturalHeight * 4;
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/png").split(",")[1];
        }, id);
        const { execFileSync } = require("child_process");
        const fs = require("fs");
        const os = require("os");
        const path = require("path");
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sf-badge-")), "badge.png");
        fs.writeFileSync(file, Buffer.from(png, "base64"));
        try {
            const decoded = execFileSync("zbarimg", ["-q", "--raw", file]).toString("utf8").trim();
            assert(decoded === "https://arxiv.org/abs/2401.01234v2", `badge QR decodes to ${decoded}`);
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
            console.log("  (zbarimg is not installed: the badge's QR code was not decoded)");
        }
        await pageAwait(page, id => SlideForgePlugins.update(id, { id: "doi:10.1038/s41586-021-03819-2", title: "Nature 2021", qr: false }), id);
        const doi = await pluginSvg(page, id);
        assert(doi.includes(">doi:10.1038/s41586-021-03819-2<") && doi.includes(">Nature 2021<") && !doi.includes("crispEdges"), "DOI badge wrong");
        await pageAwait(page, id => SlideForgePlugins.update(id, { id: "not an id" }), id);
        await page.waitForFunction(id => /Type an arXiv id/.test(getPluginElementError(id)), id);
        await page.close();
    });

    await test("QA 2026-10-15: RDKit draws molecules its highlight pattern does not match, and starts with no highlight", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        // The default used to highlight C(=O)[OH]; benzene has none, and RDKit's "{}" for no match broke the drawing.
        const plain = await pageAwait(page, () => insertPluginElement("rdkit", { smiles: "c1ccccc1" }, { ask: false }));
        const plainState = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return { highlight: e.pluginData.highlight, pic: !!e.pluginPreview, err: getPluginElementError(id) }; }, plain);
        assert(plainState.highlight === "" && plainState.pic && !plainState.err, `benzene: ${JSON.stringify(plainState)}`);
        for (const [smiles, highlight] of [["CN1C=NC2=C1C(=O)N(C(=O)N2C)C", "C(=O)[OH]"], ["CCO", "[OX2H]"]]) {
            const id = await pageAwait(page, ([smiles, highlight]) => insertPluginElement("rdkit", { smiles, highlight }, { ask: false }), [smiles, highlight]);
            const result = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return { pic: !!e.pluginPreview, err: getPluginElementError(id) }; }, id);
            assert(result.pic && !result.err, `${smiles} with ${highlight}: ${JSON.stringify(result)}`);
        }
        await page.close();
    });

    await test("QA 2026-10-15: a pasted copy of an object at the bottom of a slide goes up, not onto the footer", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(() => {
            // A content slide: it has a footer (on Blank the title slide has none, so nothing limits a paste there).
            addSlide();
            const footerTop = _currentSlideFooterTop();
            addElement("shape");
            const shape = state.slides[currentSlideIndex].elements.at(-1);
            Object.assign(shape, { x: 300, y: footerTop - 12 - 100, width: "200px", height: "100px" });
            renderSlidesFromState();
            selectElement(shape.id);
            copyElement();
            pasteElement();
            const copy = state.slides[currentSlideIndex].elements.find(e => e.id === state.selectedIds[0]);
            return { footerTop, original: [shape.x, shape.y], copy: [copy.x, copy.y], bottom: copy.y + parseFloat(copy.height) };
        });
        assert(result.bottom <= result.footerTop - 12, `the copy reaches the footer: ${JSON.stringify(result)}`);
        assert(result.copy[0] === result.original[0] + 40 && result.copy[1] === result.original[1] - 40, `copy offset: ${JSON.stringify(result)}`);
        await page.close();
    });

    await test("QA 2026-10-15: the Plugins menu groups plugins by field and finds them by typing", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await openPluginMenu(page);
        const groups = await page.$$eval("#plugin-insert-menu .sf-select-menu__group", nodes => nodes.map(n => n.textContent));
        assert(JSON.stringify(groups) === JSON.stringify(["Chemistry", "Biology", "Statistics", "Physics & maths", "Figures & references", "UI & interactive"]), `groups: ${groups}`);
        assert(await page.evaluate(() => document.activeElement?.classList.contains("plugin-insert-search")), "the search box is not focused");
        await page.keyboard.type("survival");
        const shown = await page.$$eval("#plugin-insert-menu [data-plugin-insert]", nodes => nodes.map(n => n.dataset.pluginInsert));
        assert(JSON.stringify(shown) === JSON.stringify(["kaplan-meier"]), `search "survival" shows ${shown}`);
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.pluginId === "kaplan-meier" && e.pluginPreview));
        assert(!(await page.locator("#plugin-insert-menu").count()), "the menu stayed open after inserting");
        await openPluginMenu(page);
        await page.keyboard.type("zzzz");
        assert(/No plugin matches/.test(await page.locator("#plugin-insert-menu").textContent()), "no message for a search without results");
        assert(await page.locator("#plugin-insert-menu [data-plugin-manager]").count(), "Manage plugins disappeared while searching");
        await page.keyboard.press("Escape");
        await page.close();
    });

    // ─── Plugin workflow audit 2026-10-15 ─────────────────────────────────────────────────────────────────────────
    const crossrefWork = (title, year) => ({
        message: { title: [title], "container-title": ["Nature"], volume: "1", page: "1-2", issued: { "date-parts": [[year]] }, author: [{ given: "Ada", family: "Lovelace" }] },
    });
    // Crossref answers at once, except for DOIs containing "slow", which wait `delay` ms.
    const routeCrossref = (page, delay) =>
        page.route("https://api.crossref.org/**", async route => {
            const slow = route.request().url().includes("slow");
            if (slow) await new Promise(resolve => setTimeout(resolve, delay));
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "Access-Control-Allow-Origin": "*" },
                body: JSON.stringify(crossrefWork(slow ? "The slow paper" : "The quick paper", slow ? 2024 : 2020)),
            });
        });

    await test("Audit 2026-10-15: an edit made while a lookup runs is kept, and the typed DOI stays in place", async () => {
        const { page } = await openFreshEditor(context);
        await routeCrossref(page, 2500);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("citation", { doi: "10.1000/quick" }, { ask: false }));
        await page.evaluate(id => { selectElement(id); setPropertiesPanelVisible(true); buildPropertiesPanel(); SlideForgePlugins.update(id, { doi: "10.1000/slow" }); }, id);
        await page.waitForFunction(id => getPluginElementNotice(id) === "Looking up…", id);
        const during = await page.evaluate(id => ({ stored: state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.doi, field: document.getElementById("prop-plugin-doi")?.value }), id);
        assert(during.stored === "10.1000/slow" && during.field === "10.1000/slow", `while looking up: ${JSON.stringify(during)}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { style: "apa" }), id);
        await page.waitForFunction(id => !getPluginElementNotice(id), id, { timeout: 10000 });
        const after = await page.evaluate(id => { const d = state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData; return { doi: d.doi, style: d.style, title: d.meta?.title, metaDoi: d.metaDoi }; }, id);
        assert(after.style === "apa", `the APA choice was lost: ${JSON.stringify(after)}`);
        assert(after.doi === "10.1000/slow" && after.metaDoi === "10.1000/slow" && after.title === "The slow paper", `lookup result: ${JSON.stringify(after)}`);
        await page.close();
    });

    await test("Audit 2026-10-15: a slow insert stays on the slide it was started on, and undo during a lookup cancels it", async () => {
        const { page } = await openFreshEditor(context);
        await routeCrossref(page, 2000);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => { addSlide(); addSlide(); Reveal.slide(1); });
        await page.waitForTimeout(300);
        await page.evaluate(() => { window.__insert = insertPluginElement("citation", { doi: "10.1000/slow-one" }, { ask: false }); });
        // It is on slide 2 at once, waiting for its lookup.
        const placed = await page.evaluate(() => state.slides.map(s => s.elements.filter(e => e.pluginId === "citation").length));
        assert(JSON.stringify(placed) === "[0,1,0]", `not placed at once on the second slide: ${placed}`);
        await page.evaluate(() => Reveal.slide(0));
        await page.evaluate(() => window.__insert);
        const counts = await page.evaluate(() => state.slides.map(s => s.elements.filter(e => e.pluginId === "citation" && e.pluginData.meta).length));
        assert(JSON.stringify(counts) === "[0,1,0]", `citation counts per slide: ${counts}`);
        // Undo while a lookup runs: the object goes, and the late answer does not bring it back.
        await page.evaluate(() => { Reveal.slide(2); window.__insert2 = insertPluginElement("citation", { doi: "10.1000/slow-two" }, { ask: false }); });
        await page.waitForTimeout(200);
        await page.evaluate(() => undo());
        await page.evaluate(() => window.__insert2);
        await page.waitForTimeout(300);
        const third = await page.evaluate(() => state.slides[2].elements.filter(e => e.pluginId === "citation").length);
        assert(third === 0, "the undone insert came back when its lookup finished");
        await page.close();
    });

    await test("Audit 2026-10-15: the plugin manager's search takes words typed one key at a time", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await openPluginManagerDialog(page);
        await page.waitForSelector("#plugin-manager-search");
        await page.click("#plugin-manager-search");
        await page.keyboard.type("forest plot", { delay: 30 });
        const result = await page.evaluate(() => ({
            value: document.getElementById("plugin-manager-search").value,
            shown: [...document.querySelectorAll("#plugin-manager-modal [data-plugin-row]")].filter(row => !row.hidden).map(row => row.dataset.pluginRow),
            focused: document.activeElement?.id,
        }));
        assert(result.value === "forest plot", `typed "forest plot", the box holds "${result.value}"`);
        assert(JSON.stringify(result.shown) === '["forest-plot"]', `rows shown: ${result.shown}`);
        assert(result.focused === "plugin-manager-search", "the search box lost focus while typing");
        // The same words as the insert menu: a category finds its plugins.
        await page.fill("#plugin-manager-search", "");
        await page.keyboard.type("statistics survival");
        assert(await page.evaluate(() => [...document.querySelectorAll("#plugin-manager-modal [data-plugin-row]")].filter(row => !row.hidden).map(row => row.dataset.pluginRow).join()) === "kaplan-meier", "category and keyword search differ from the insert menu");
        await page.keyboard.press("Escape");
        await page.close();
    });

    await test("Audit 2026-10-15: a forest plot whose values are all equal still draws, and a NaN drawing is refused", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("forest-plot", { data: "Study,Estimate,Lower,Upper,Weight\nA,1,1,1,10\nOverall,1,1,1," }));
        const drawn = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return { err: getPluginElementError(id), nan: /NaN/.test(decodeURIComponent(e.pluginPreview)), marks: (decodeURIComponent(e.pluginPreview).match(/<rect|<path/g) || []).length }; }, id);
        assert(!drawn.err && !drawn.nan && drawn.marks >= 2, `degenerate range: ${JSON.stringify(drawn)}`);
        const refused = await page.evaluate(async () => {
            SlideForgePlugins.register({ id: "nan-test", name: "NaN test", render: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="NaN" width="5" height="5"/></svg>' });
            const id = await insertPluginElement("nan-test", null, { ask: false });
            const e = state.slides[currentSlideIndex].elements.find(x => x.id === id);
            return { err: getPluginElementError(id), preview: e.pluginPreview };
        });
        assert(/invalid coordinates/.test(refused.err) && !refused.preview, `NaN drawing kept: ${JSON.stringify(refused)}`);
        await page.close();
    });

    await test("Audit recheck 2026-10-15: redo after an undone lookup has finished brings the object back looked up", async () => {
        const { page } = await openFreshEditor(context);
        await routeCrossref(page, 1500);
        await page.evaluate(() => SlideForgePlugins.ready);
        // An insert undone before its lookup answers, redone after.
        await page.evaluate(() => { window.__insert = insertPluginElement("citation", { doi: "10.1000/slow-insert" }, { ask: false }); });
        await page.waitForTimeout(200);
        await page.evaluate(() => undo());
        await page.evaluate(() => window.__insert);
        await page.waitForTimeout(300);
        await page.evaluate(() => redo());
        await page.waitForFunction(() => { const e = state.slides[currentSlideIndex].elements.find(x => x.pluginId === "citation"); return e && e.pluginData.metaDoi === "10.1000/slow-insert" && e.pluginPreview && !getPluginElementError(e.id); }, null, { timeout: 8000 });
        // A DOI edit undone before its lookup answers, redone after: the new DOI with its own details.
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(x => x.pluginId === "citation").id);
        await page.evaluate(id => { window.__update = SlideForgePlugins.update(id, { doi: "10.1000/slow-edit" }); }, id);
        await page.waitForTimeout(200);
        await page.evaluate(() => undo());
        await page.evaluate(() => window.__update);
        await page.waitForTimeout(300);
        await page.evaluate(() => redo());
        await page.waitForFunction(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); return e && e.pluginData.doi === "10.1000/slow-edit" && e.pluginData.metaDoi === "10.1000/slow-edit" && !getPluginElementError(id); }, id, { timeout: 8000 });
        await page.close();
    });

    await test("Audit recheck 2026-10-15: a not-installed plugin's row in the manager follows the search", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => {
            state.slides[currentSlideIndex].elements.push({ id: "ghost-obj", type: "plugin", pluginId: "ghost-plugin", pluginData: {}, pluginPreview: "", x: 40, y: 40, width: "100px", height: "60px", styles: {} });
            renderSlidesFromState();
        });
        await openPluginManagerDialog(page);
        await page.waitForSelector('[data-plugin-row="ghost-plugin"]');
        const view = () => page.evaluate(() => ({
            ghost: !document.querySelector('[data-plugin-row="ghost-plugin"]').hidden,
            forest: !document.querySelector('[data-plugin-row="forest-plot"]').hidden,
            empty: !document.getElementById("plugin-manager-empty").hidden,
        }));
        await page.click("#plugin-manager-search");
        await page.keyboard.type("forest plot");
        assert(JSON.stringify(await view()) === JSON.stringify({ ghost: false, forest: true, empty: false }), `"forest plot": ${JSON.stringify(await view())}`);
        await page.fill("#plugin-manager-search", "");
        await page.keyboard.type("zzzz");
        assert(JSON.stringify(await view()) === JSON.stringify({ ghost: false, forest: false, empty: true }), `"zzzz": ${JSON.stringify(await view())}`);
        await page.fill("#plugin-manager-search", "");
        await page.keyboard.type("ghost");
        assert(JSON.stringify(await view()) === JSON.stringify({ ghost: true, forest: false, empty: false }), `"ghost": ${JSON.stringify(await view())}`);
        await page.keyboard.press("Escape");
        await page.close();
    });

    await test("Audit round 3: a blank time, p-value or count is reported as missing, not read as 0", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const cases = [
            ["kaplan-meier", "Time,Event,Group\n5,1,Control\n8,0,Control\n,1,Treated", /Row 4: the time is missing/],
            ["volcano", "Gene,log2FC,p\nA,2.1,0.001\nB,-1.5,", /Row 3: the p-value is missing/],
            ["venn", null, /the count for “A&B” is missing/],
        ];
        for (const [pluginId, data, message] of cases) {
            const id = await pageAwait(page, ([pluginId, data]) => insertPluginElement(pluginId, data ? { data } : null, { ask: false }), [pluginId, data]);
            if (pluginId === "venn") {
                const key = await page.evaluate(() => SlideForgePlugins.get("venn").fields.find(f => f.type === "table").key);
                await pageAwait(page, ([id, key]) => SlideForgePlugins.update(id, { mode: "counts", [key]: "Region,Count\nA,12\nB,7\nA&B," }), [id, key]);
            }
            await page.waitForFunction(([id, source]) => new RegExp(source).test(getPluginElementError(id)), [id, message.source], { timeout: 5000 }).catch(() => {});
            const error = await page.evaluate(id => getPluginElementError(id), id);
            assert(message.test(error), `${pluginId}: "${error}"`);
        }
        // An explicit 0 is still a time.
        const zero = await pageAwait(page, () => insertPluginElement("kaplan-meier", { data: "Time,Event\n0,1\n4,1\n6,0" }, { ask: false }));
        assert(!(await page.evaluate(id => getPluginElementError(id), zero)), "an explicit time of 0 was refused");
        await page.close();
    });

    await test("Audit round 3: the deterministic SVG export draws plugin objects, and says when something could not be kept", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => addSlide());
        const id = await pageAwait(page, () => insertPluginElement("heatmap", { data: "Gene,A,B\nIL6,1,\nTNF,3,1" }, { ask: false }));
        const other = await pageAwait(page, () => insertPluginElement("heatmap", { data: "Gene,A,B\nX,1,\nY,3,1" }, { ask: false }));
        await page.waitForFunction(
            ([firstId, secondId]) =>
                [firstId, secondId].every(pluginId =>
                    state.slides[currentSlideIndex].elements.some(element => element.id === pluginId && element.pluginPreview),
                ),
            [id, other],
        );
        const svg = await page.evaluate(() => window.exportCurrentSlideSceneSVG({ filename: "test.svg" })?.svg || "");
        // Written in as vector (a nested <svg>, which LibreOffice reads), not an <image> of an SVG data URL (dropped).
        const parsed = await page.evaluate(([svg, id, other]) => {
            const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
            const group = doc.querySelector(`[data-node-id="${id}"]`);
            const nested = group?.querySelector("svg");
            const ids = [...doc.querySelectorAll("[id]")].map(n => n.id);
            const hatchRefs = [...(doc.querySelector(`[data-node-id="${other}"]`)?.querySelectorAll("rect") || [])].map(r => r.getAttribute("fill")).filter(f => /url\(#/.test(f || ""));
            return { tag: group?.tagName, nested: !!nested, ratio: nested?.getAttribute("preserveAspectRatio"), rects: nested?.querySelectorAll("rect").length || 0, svgImages: doc.querySelectorAll('image[href^="data:image/svg"]').length, duplicateIds: ids.length - new Set(ids).size, hatchRefs, refsResolve: hatchRefs.every(f => doc.getElementById(f.match(/#([^)]+)/)[1])) };
        }, [svg, id, other]);
        assert(parsed.nested && parsed.ratio === "xMidYMid meet" && parsed.rects > 4 && parsed.svgImages === 0, `heatmap in the SVG: ${JSON.stringify(parsed)}`);
        assert(parsed.duplicateIds === 0 && parsed.hatchRefs.length > 0 && parsed.refsResolve, `ids of two plots: ${JSON.stringify(parsed)}`);
        await page.waitForFunction(
            () => /^Slide SVG exported\./.test(document.getElementById("project-save-hint")?.textContent || ""),
            null,
            { timeout: 3000 },
        );
        // An object an SVG cannot hold is named in the message.
        await page.evaluate(() => { state.slides[currentSlideIndex].elements.push({ id: "html-embed-x", type: "html", content: "<p>x</p>", x: 10, y: 10, width: "100px", height: "60px", styles: {} }); renderSlidesFromState(); window.exportCurrentSlideSceneSVG({ filename: "test2.svg" }); });
        const hint = await page.evaluate(() => document.getElementById("project-save-hint")?.textContent || "");
        assert(/1 object \(html\) could not be drawn in SVG/.test(hint), `export message: "${hint}"`);
        await page.close();
    });

    await test("Audit round 3: table fields say Applied after Ctrl+Enter, label example data with Clear, and summarise what they read", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("kaplan-meier", null, { ask: false }));
        await page.evaluate(id => { selectElement(id); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        await page.locator("#prop-plugin-data").waitFor();
        assert(await page.locator(".plugin-table-example").isVisible(), "the sample data is not labelled as example data");
        assert(/subjects in 2 groups, \d+ censored/.test(await page.locator("#prop-plugin-data-summary").textContent()), "no subjects/groups summary");
        await page.locator("#prop-plugin-data").click();
        await page.keyboard.press("Control+A");
        await page.keyboard.insertText("Time,Event,Group\n3,1,A\n5,0,A\n4,1,B");
        assert(/not applied yet/.test(await page.locator("#prop-plugin-data-summary").textContent()), "typing does not say the data waits");
        await page.keyboard.press("Control+Enter");
        await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.data.includes("4,1,B"), id);
        const after = await page.locator("#prop-plugin-data-summary").textContent();
        assert(/3 subjects in 2 groups, 1 censored · applied$/.test(after), `after Ctrl+Enter: "${after}"`);
        // Clear removes the example data.
        await page.evaluate(() => document.activeElement?.blur());
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: SlideForgePlugins.get("kaplan-meier").defaultData.data }), id);
        await page.evaluate(id => { selectElement(id); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        await page.locator("#prop-plugin-data-clear").waitFor();
        await page.click("#prop-plugin-data-clear");
        await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.data === "", id);
        await page.close();
    });

    await test("Audit round 3: a failed lookup is shown once, and Fill content area gives a plot the room under the title", async () => {
        const { page } = await openFreshEditor(context);
        await page.route("https://api.crossref.org/**", route => route.abort());
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("citation", { doi: "10.1000/unreachable" }, { ask: false }));
        await page.evaluate(id => { selectElement(id); setPropertiesPanelVisible(true); buildPropertiesPanel(); }, id);
        const shown = await page.evaluate(() => ({ notice: !document.getElementById("prop-plugin-notice").hidden, error: !document.getElementById("prop-plugin-error").hidden, retry: !!document.getElementById("prop-plugin-refresh") }));
        assert(shown.notice && !shown.error && shown.retry, `lookup failure shown: ${JSON.stringify(shown)}`);
        // On a content slide, which has a footer to stay above.
        await page.evaluate(() => addSlide());
        const plot = await pageAwait(page, () => insertPluginElement("box-plot", null, { ask: false }));
        await page.evaluate(id => { selectElement(id); buildPropertiesPanel(); }, plot);
        await page.click("#prop-plugin-fit");
        const box = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const title = state.slides[currentSlideIndex].elements.find(e => /title/i.test(e.placeholder || ""));
            return { x: el.x, y: el.y, w: parseFloat(el.width), h: parseFloat(el.height), titleX: parseFloat(title.x), titleW: parseFloat(title.width), footer: _currentSlideFooterTop() };
        }, plot);
        // The width under the title, lined up with it (2026-10-21; it had used the generic 6% margin).
        assert(Math.abs(box.x - box.titleX) <= 1 && Math.abs(box.w - box.titleW) <= 1 && box.y + box.h <= box.footer - 11 && box.h > 150, `filled box: ${JSON.stringify(box)}`);
        await page.close();
    });

    await test("HTML export: a picture stored as a URL-encoded (not base64) data URL is written out intact", async () => {
        const { page } = await openFreshEditor(context);
        const result = await page.evaluate(async () => {
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#ff0000"/></svg>';
            addElement("text");
            const slide = state.slides[currentSlideIndex];
            slide.elements.push({ id: "urlencoded-svg-pic", type: "image", content: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, x: 10, y: 10, width: "40px", height: "40px", styles: { zIndex: 50 } });
            try {
                const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
                const html = await zip.file("index.html").async("string");
                const data = JSON.parse(new DOMParser().parseFromString(html, "text/html").getElementById("presentation-data").textContent);
                const el = data.slides.flatMap(s => s.elements).find(e => e.id === "urlencoded-svg-pic");
                return { content: el?.content, file: await zip.file(el.content)?.async("string"), svg };
            } catch (error) {
                return { error: String(error?.message || error) };
            }
        });
        assert(!result.error, `export failed: ${result.error}`);
        assert(result.file === result.svg, `asset ${result.content}: ${String(result.file).slice(0, 80)}`);
        await page.close();
    });

    await test("Plugins: an object whose plugin is missing shows its saved picture, and saved SVG is cleaned", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const shown = await page.evaluate(() => {
            const bad =
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10" onload="alert(1)"><script>alert(2)</script>' +
                '<a href="javascript:alert(3)"><rect width="20" height="10" fill="#123456"/></a>' +
                '<set attributeName="href" to="javascript:alert(4)"/></svg>';
            state.slides[currentSlideIndex].elements.push({
                id: "missing-plugin-obj",
                type: "plugin",
                pluginId: "not-installed",
                pluginData: { anything: 1 },
                pluginPreview: `data:image/svg+xml,${encodeURIComponent(bad)}`,
                x: 50, y: 50, width: "200px", height: "100px", styles: { zIndex: 60 },
            });
            normalizeStateIds();
            renderSlidesFromState();
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === "missing-plugin-obj");
            return { type: el.type, pluginId: el.pluginId, svg: decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)) };
        });
        assert(shown.type === "plugin" && shown.pluginId === "not-installed", `normalised to ${shown.type}/${shown.pluginId}`);
        assert(shown.svg.includes("#123456"), "the picture itself was lost");
        assert(!/script|onload|javascript:|<set/i.test(shown.svg), `unsafe SVG kept: ${shown.svg}`);
        const src = await pluginNodeImage(page, "missing-plugin-obj");
        assert(/^data:image\/svg\+xml/.test(src), "the saved picture is not shown");
        await page.evaluate(() => {
            selectElement("missing-plugin-obj");
            setPropertiesPanelVisible(true);
            buildPropertiesPanel();
        });
        const panel = await page.locator("#properties-content").textContent();
        assert(/not installed/i.test(panel), "the panel does not say the plugin is missing");
        await page.close();
    });

    await test("Plugins: control characters in labels and table cells (a form feed pasted from a PDF) do not break the drawing", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        // Each of these made the SVG unparseable ("The plugin did not return an SVG drawing"). Scale bar and QR code
        // escape with their own helper; the others use context.escapeXml; volcano and heatmap take the text in a table.
        const bad = "page\u000Cbreak\u000Bvt\u0000nul\uD800lone";
        const drawn = await pageAwait(page, async bad => {
            const cases = [
                ["scale-bar", { label: bad }],
                ["qr-code", { caption: bad }],
                ["kaplan-meier", { xLabel: bad }],
                ["volcano", { xLabel: bad, data: `label,log2FC,p\n${bad},4,0.000001\nB,-1,0.5` }],
                ["heatmap", { data: `,c1,c2\n${bad},1,2\nr2,3,4` }],
            ];
            const out = [];
            for (const [id, changes] of cases) {
                const plugin = SlideForgePlugins.get(id);
                const element = { id: `cc-${id}`, type: "plugin", pluginId: id, pluginData: { ...plugin.defaultData, ...changes }, width: 480, height: 320 };
                try {
                    const { dataUrl } = await SlideForgePlugins.draw(element);
                    out.push({ id, svg: decodeURIComponent(dataUrl.slice(dataUrl.indexOf(",") + 1)) });
                } catch (error) {
                    out.push({ id, error: error.message });
                }
            }
            return out;
        }, bad);
        for (const { id, svg, error } of drawn) {
            assert(!error, `${id}: ${error}`);
            assert(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]|[\uD800-\uDFFF]/.test(svg), `${id}: the SVG still holds a control character`);
        }
        const scaleBar = drawn.find(d => d.id === "scale-bar").svg;
        assert(scaleBar.includes("page break vt"), `the form feed and vertical tab should read as spaces: ${scaleBar}`);
        await page.close();
    });

    // ─── Research deck study, 2026-10-15 (test-results/research-deck-2026-10-15/REPORT.md) ──────────────────────────

    await test("research deck: a plugin drawing keeps its shape in PowerPoint and in the PDF capture", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("qr-code", { text: "https://doi.org/10.1038/s41586-021-03819-2" }, { ask: false }));
        // A box twice as wide as tall: the square code sits in its middle, as on the slide.
        await page.evaluate(id => {
            updateElementState(id, { width: "400px", height: "200px" });
            renderSlidesFromState();
        }, id);
        await page.waitForTimeout(300);
        const pptx = await page.evaluate(async id => {
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            const el = body.state.slides.flatMap(s => s.elements).find(e => e.id === id);
            const img = new Image();
            img.src = el.content;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0);
            const alpha = (x, y) => ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data[3];
            return { type: el.type, w: img.width, h: img.height, edge: alpha(img.width * 0.05, img.height / 2), middle: alpha(img.width / 2, img.height / 2) };
        }, id);
        assert(pptx.type === "image" && pptx.edge === 0 && pptx.middle > 0, `the QR code was stretched across its box in PowerPoint: ${JSON.stringify(pptx)}`);
        // The PDF and PNG capture draw the picture as the slide shows it (html2canvas stretched it to the box).
        const captured = await page.evaluate(async id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const slide = node.closest(".presentation-slide");
            const restore = await showPluginPicturesForCapture(slide);
            const src = node.querySelector(".plugin-element-content img").getAttribute("src");
            restore();
            const svg = new DOMParser().parseFromString(decodeURIComponent(src.slice(src.indexOf(",") + 1)), "image/svg+xml").documentElement;
            const back = node.querySelector(".plugin-element-content img").getAttribute("src") === state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview;
            return { width: svg.getAttribute("width"), height: svg.getAttribute("height"), ratio: svg.getAttribute("preserveAspectRatio"), back };
        }, id);
        assert(Math.abs(captured.width / captured.height - 2) < 0.05 && captured.ratio === "xMidYMid meet" && captured.back, `capture picture: ${JSON.stringify(captured)}`);
        await page.close();
    });

    await test("research deck: the PDF has a searchable text layer over each slide picture", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            updateMasterSlide("content", { logoText: "Smith lab" });
            addSlide();
            const title = state.slides[1].elements.find(e => e.placeholder === "Click to add title");
            title.content = "Searchable protein folding title";
            delete title.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 300));
            let output = "";
            const written = [];
            const realCreate = createExportPdf;
            createExportPdf = page => {
                const pdf = realCreate(page);
                pdf.save = () => { output = pdf.output(); };
                // The text layer is in an embedded Unicode font, written as glyph codes: what was written is read here.
                const realText = pdf.text.bind(pdf);
                pdf.text = (text, ...rest) => { written.push({ text: String(text), mode: rest[2]?.renderingMode }); return realText(text, ...rest); };
                return pdf;
            };
            try { await exportPDF(); } finally { createExportPdf = realCreate; }
            return { output, written };
        });
        const texts = out.written.map(w => w.text);
        assert(texts.some(t => t.includes("Searchable protein folding title")), "the slide's text is not in the PDF");
        assert(out.written.every(w => w.mode === "invisible") && /3 Tr/.test(out.output), "the PDF's text is not drawn invisibly over the picture");
        assert(texts.some(t => t.includes("SMITH LAB")) && !texts.some(t => t.includes("Smith lab")), "the PDF's text is not in the case the slide shows");
        await page.close();
    });

    await test("objects that replace each other: the editor shows one step at a time, and still exports show how the slide ends", async () => {
        const { page, errors } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            const animation = (id, list) => ({ elementId: id, timelines: [{ elementId: id, animations: list }] });
            const step = (id, type, order, more) => ({ id, type, trigger: "on-click", clickGroup: `click-${order}`, order, delay: 0, duration: 300, easing: "linear", ...more });
            const text = (id, content, list) => ({ id, type: "text", autoHeight: false, content, x: 100, y: 100, width: "600px", height: "60px", styles: { fontSize: "40px" }, animation: animation(id, list) });
            state.slides[0].background = { type: "image", mimeType: "image/svg+xml", fit: "cover",
                content: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="#102040"/></svg>') };
            state.slides[0].elements = [
                text("st-old", "Goodbye", [step("s1", "fadeOut", 1, { startOpacity: 1, endOpacity: 0 })]),
                text("st-new", "Welcome", [step("s2", "fadeIn", 1, { startOpacity: 0, endOpacity: 1 })]),
                { id: "st-ball", type: "shape", shapeType: "ellipse", x: 50, y: 400, width: "40px", height: "40px", styles: { backgroundColor: "#ffcc00" },
                  animation: animation("st-ball", [
                      { id: "s0", type: "moveAlongPath", trigger: "on-slide", delay: 0, duration: 300, easing: "linear", pathType: "linearPoints", linearPoints: [{ x: 0, y: 0 }, { x: 40, y: 10 }] },
                      step("s3", "moveAlongPath", 2, { pathType: "linearPoints", linearPoints: [{ x: 40, y: 10 }, { x: 300, y: -50 }] }),
                  ]) },
            ];
            renderSlidesFromState();
            await wait(400);
            const node = id => document.querySelector(`#slides-container [id="${id}"]`);
            const seen = () => ["st-old", "st-new"].filter(id => Number(getComputedStyle(node(id)).opacity) > 0).join();
            const at = async stage => {
                setAnimationStage(stage);
                await wait(250); // the editor's short transition
                const now = { seen: seen(), ball: new DOMMatrix(node("st-ball").style.transform).e };
                renderSlidesFromState(); // an edit draws objects anew: the step stays
                await wait(250);
                return { ...now, still: seen() };
            };
            const result = { options: [...document.querySelectorAll("#animation-stage-bar option")].map(option => option.value) };
            renderSlidesFromState();
            await wait(100);
            const before = JSON.stringify(getPersistableState().slides);
            result.first = document.querySelector("#animation-stage-bar select").value;
            selectElement("st-new"); // hidden at this step: it shows while selected, to be edited
            await wait(300);
            result.selected = seen();
            clearSelection();
            await wait(300);
            result.unselected = seen();
            result.start = await at(0);
            result.one = await at(1);
            result.end = await at("end");
            result.all = await at(null);
            const after = JSON.stringify(getPersistableState().slides);
            const from = [...before].findIndex((letter, index) => letter !== after[index]);
            result.saved = after === before ? "same" : `${before.slice(Math.max(0, from - 60), from + 60)} -> ${after.slice(Math.max(0, from - 60), from + 60)}`;
            const thumb = document.querySelector("#slide-previews .slide-thumbnail > div");
            result.thumb = [...thumb.querySelectorAll('[data-type="text"]')].map(n => n.style.opacity || "1");
            const words = async setting => {
                setExportStage(setting);
                const pages = [];
                const realCapture = captureSlideCanvas, realLayer = addInvisibleTextLayer, realCreate = createExportPdf;
                captureSlideCanvas = async () => Object.assign(document.createElement("canvas"), { width: 4, height: 4 });
                addInvisibleTextLayer = (_pdf, lines) => pages.push(lines.map(line => line.text).join(" "));
                createExportPdf = page => Object.assign(realCreate(page), { save: () => {} });
                const realHint = setProjectSaveHint;
                setProjectSaveHint = text => { result.said = text; };
                try { await exportPDF(); } finally { setProjectSaveHint = realHint; captureSlideCanvas = realCapture; addInvisibleTextLayer = realLayer; createExportPdf = realCreate; }
                return pages;
            };
            result.pdf = {};
            for (const setting of ["steps", "start", "all", "end"]) result.pdf[setting] = await words(setting);
            const svg = window.exportCurrentSlideSceneSVG({ filename: "t.svg" }).svg;
            result.svg = [svg.includes("Goodbye"), svg.includes("Welcome"), svg.includes(state.slides[0].background.content)];
            await wait(250);
            result.restored = seen();
            // The picture fills its frame: html2canvas caught the slide during the canvas's opening animation.
            const restoreUi = hideExportEditorUi();
            const canvas = await withUnzoomedSlides(() => captureSlideCanvas(getActiveExportSlideElement(), getExportPageSetup(), 1));
            restoreUi();
            result.corner = [...canvas.getContext("2d").getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data];
            return result;
        });
        assert(out.options.join() === "all,0,1,end", `steps offered: ${out.options}`);
        assert(out.first === "0" && out.selected === "st-old,st-new" && out.unselected === "st-old", `a slide whose objects replace each other opens as in the show: ${JSON.stringify(out)}`);
        assert(out.start.seen === "st-old" && out.one.seen === "st-new" && out.end.seen === "st-new" && out.all.seen === "st-old,st-new", `objects per step: ${JSON.stringify(out)}`);
        assert(out.start.still === "st-old" && out.one.still === "st-new", `the step is lost on an edit: ${JSON.stringify(out)}`);
        assert(out.start.ball === 90 && out.end.ball === 350 && out.all.ball === 50, `the moved object: ${JSON.stringify(out)}`);
        assert(out.saved === "same", `looking at a step changed the deck: ${out.saved}`);
        assert(out.thumb.join() === "0,1", `the thumbnail shows how the slide ends: ${out.thumb}`);
        assert(JSON.stringify(out.pdf) === JSON.stringify({ steps: ["Goodbye", "Welcome", "Welcome"], start: ["Goodbye"], all: out.pdf.all, end: ["Welcome"] }) && out.pdf.all.length === 1 && /Goodbye/.test(out.pdf.all[0]) && /Welcome/.test(out.pdf.all[0]), `PDF pages: ${JSON.stringify(out.pdf)}`);
        assert(/1 object that leaves during the show is not in it/.test(out.said), `the PDF leaves an object out without a word: ${out.said}`);
        assert(!out.svg[0] && out.svg[1] && out.svg[2], `SVG: ${out.svg}`);
        assert(out.restored === "st-old,st-new", `the editor after exporting: ${out.restored}`);
        assert(out.corner[0] < 60 && out.corner[2] < 90, `a white edge around the picture: ${out.corner}`);
        assert(!errors.length, errors.join("\n"));
        await page.close();
    });

    await test("a slide with entrances only opens with all its objects, and a copied object keeps a click of its own", async () => {
        const { page, errors } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            const enter = { id: "same", type: "fadeIn", trigger: "on-click", delay: 0, duration: 300, startOpacity: 0, endOpacity: 1 };
            const box = id => ({ id, type: "shape", shapeType: "rectangle", x: 50, y: 100, width: "80px", height: "40px", styles: {}, animation: { timelines: [{ animations: [{ ...enter }] }] } });
            state.slides[0].elements = [box("cp-a")];
            renderSlidesFromState();
            selectElement("cp-a");
            duplicateSelectedElements();
            clearSelection();
            await wait(300);
            const groups = _getAdvancedAnimationClickGroups(0);
            return { shown: document.querySelector("#animation-stage-bar select").value, ids: groups.map(group => group.animationIds.join()) };
        });
        assert(out.shown === "all", `nothing leaves this slide, so nothing is hidden: ${JSON.stringify(out)}`);
        assert(out.ids.length === 2 && out.ids[0] !== out.ids[1], `two clicks, each for its own object: ${JSON.stringify(out)}`);
        assert(!errors.length, errors.join("\n"));
        await page.close();
    });

    await test("SVG export: its fonts are in the file, and a line that fits its box is not broken", async () => {
        const { page, errors } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            const text = (id, content, styles) => ({ id, type: "text", autoHeight: false, content, x: 60, y: 100, width: "368px", height: "30px", styles: { fontSize: "23px", ...styles } });
            state.slides[0].elements = [
                text("sv-1", "May your barriers be crossed", { fontFamily: "DM Sans", fontWeight: "600", textAlign: "center" }),
                text("sv-2", "Serif words", { fontFamily: "Georgia" }),
            ];
            renderSlidesFromState();
            await document.fonts.load('600 23px "DM Sans"');
            const result = window.exportCurrentSlideSceneSVG({ filename: "fonts.svg" });
            const file = await result.saved;
            const drawn = new DOMParser().parseFromString(file, "image/svg+xml");
            const lines = id => drawn.querySelectorAll(`[data-node-id="${id}"] > text`).length;
            return {
                broken: !!drawn.querySelector("parsererror"),
                faces: [...file.matchAll(/@font-face\{font-family:"([^"]+)";font-style:normal;font-weight:(\d+)[^}]*url\(data:font\/woff2;base64,/g)].map(match => match.slice(1, 3).join(" ")),
                lines: lines("sv-1"),
                families: [...new Set([...drawn.querySelectorAll("tspan")].map(node => node.getAttribute("font-family")))],
            };
        });
        assert(!out.broken && out.lines === 1, `SVG text: ${JSON.stringify(out)}`);
        assert(out.faces.join() === "dm sans 700", `the face the browser draws, and no other: ${JSON.stringify(out.faces)}`);
        assert(out.families.includes("DM Sans, sans-serif") && out.families.includes("Georgia, serif"), `fallbacks: ${JSON.stringify(out.families)}`);
        assert(!errors.length, errors.join("\n"));
        await page.close();
    });

    await test("research deck: footer and logo text changed on the master reach the slides that already exist, and SVG writes capitals", async () => {
        const { page } = await openFreshEditor(context);
        const out = await page.evaluate(async () => {
            const brand = state.masterSlides.content;
            const defaults = { footer: brand.footerText, logo: brand.logoText };
            addSlide();
            addSlide();
            const second = state.slides[1];
            // One slide changed its own footer: it keeps it.
            updateMasterSlide("content", { footerText: "Lab meeting · 15 Oct" });
            const footerOf = slide => (slide.elements.find(e => e.editableMasterFooterElement && e.footerRole === "footer")?.content || "").replace(/<[^>]*>/g, "");
            const own = state.slides[2].elements.find(e => e.editableMasterFooterElement && e.footerRole === "footer");
            own.content = "My own footer";
            updateMasterSlide("content", { footerText: "Group meeting · 15 Oct", logoText: "Smith lab" });
            renderSlidesFromState();
            currentSlideIndex = 1;
            const scene = compileSlideForgeRenderScene({ profile: "publication" });
            const { SvgRenderer } = await import("./js/rendering/renderers/SvgRenderer.js");
            const svg = SvgRenderer.renderSlide(scene.slides[1], scene);
            const svgText = [...new DOMParser().parseFromString(svg, "image/svg+xml").querySelectorAll("text, tspan")].map(t => t.textContent).join(" ");
            const shown = [...document.querySelectorAll(`.presentation-slide`)][1]?.textContent || "";
            return { defaults, second: footerOf(second), third: footerOf(state.slides[2]), svgText, shown };
        });
        assert(out.defaults.footer === "" && out.defaults.logo === "", `a new deck has a branded footer: ${JSON.stringify(out.defaults)}`);
        assert(out.second === "Group meeting · 15 Oct", `an existing slide kept the old footer: ${out.second}`);
        assert(out.third === "My own footer", `a slide's own footer was overwritten: ${out.third}`);
        assert(/SMITH\s*LAB/.test(out.svgText) && !/Smith\s*lab/.test(out.svgText), `SVG logo text not in capitals: ${out.svgText}`);
        await page.close();
    });

    await test("research deck: a title that fits leaves room to spare and is fitted again when its font changes", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const fit = () =>
            page.evaluate(id => {
                const host = document.getElementById(id).querySelector(".text-element-content");
                const client = host.clientHeight;
                // The text's own height (the host is a stretched flex item, and scrollHeight never reads below its box).
                host.style.setProperty("height", "auto", "important");
                host.style.setProperty("flex", "none", "important");
                host.style.setProperty("align-self", "flex-start", "important");
                const scroll = host.scrollHeight;
                ["flex", "align-self"].forEach(name => host.style.removeProperty(name));
                host.style.setProperty("height", "100%");
                return { scroll, client, size: parseFloat(host.style.fontSize) };
            }, ids.title);
        await page.evaluate(id => {
            const title = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            title.content = "Engineered binding pocket raises catalytic turnover of the enzyme";
            delete title.textDocument;
            renderSlidesFromState();
        }, ids.title);
        await page.waitForTimeout(400);
        const first = await fit();
        assert(first.scroll <= first.client - 2, `the fitted title has no room to spare: ${JSON.stringify(first)}`);
        // A wider font arriving later (as web fonts do when a deck is opened) gets the title fitted again.
        await page.evaluate(id => {
            const host = document.getElementById(id).querySelector(".text-element-content");
            host.style.letterSpacing = "4px";
            window.dispatchEvent(new Event("resize"));
        }, ids.title);
        await page.waitForTimeout(600);
        const after = await fit();
        assert(after.scroll <= after.client - 2 && after.size < first.size, `the title was not fitted again: ${JSON.stringify({ first, after })}`);
        await page.close();
    });

    await test("research deck: plot labels and ticks are drawn at the chosen text size", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const small = {};
        for (const pluginId of ["box-plot", "heatmap", "kaplan-meier", "forest-plot", "volcano", "function-plot", "colorbar"]) {
            const id = await pageAwait(page, pluginId => insertPluginElement(pluginId, null, { ask: false }), pluginId);
            const out = await page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const svg = new DOMParser().parseFromString(decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1)), "image/svg+xml");
                const sizes = [...svg.querySelectorAll("text")].map(t => parseFloat(t.getAttribute("font-size"))).filter(Number.isFinite);
                return { chosen: el.pluginData.fontSize, smallest: Math.min(...sizes) };
            }, id);
            if (out.chosen < 16 || out.smallest < out.chosen - 0.01) small[pluginId] = out;
        }
        assert(!Object.keys(small).length, `text smaller than chosen (or a default under 16 px): ${JSON.stringify(small)}`);
        await page.close();
    });

    await test("research deck: structures, at-risk tables and missing heatmap cells read clearly", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        // On a light slide, SMILES heteroatoms use the darker set (#3498db nitrogen was 2.9:1 on white).
        const smiles = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CC(=O)Nc1ccc(O)cc1" }, { ask: false }));
        const smilesSvg = (await pluginSvg(page, smiles)).toLowerCase();
        assert(smilesSvg.includes("#1f5fa8") && smilesSvg.includes("#c0392b") && !smilesSvg.includes("#3498db"), "SMILES atom colours too light for a light slide");
        // Kaplan–Meier: group names in the at-risk table are written in the ink colour, with a coloured key.
        const km = await pageAwait(page, () => insertPluginElement("kaplan-meier", null, { ask: false }));
        const groups = await pluginSvgQuery(page, km, `
            const ink = [...svg.querySelectorAll("text")].find(t => t.textContent.trim() === "Survival probability")?.getAttribute("fill");
            const names = [...svg.querySelectorAll("text")].filter(t => t.textContent.trim() === "Placebo" || t.textContent.trim() === "6-MP");
            return { ink, fills: names.map(t => t.getAttribute("fill")) };`);
        assert(groups.ink && groups.fills.length >= 2 && groups.fills.every(fill => fill === groups.ink), `at-risk group names: ${JSON.stringify(groups)}`);
        // Heatmap: a missing value is hatched (not a grey next to the colour scale's own grey) and has a key.
        const heat = await pageAwait(page, () => insertPluginElement("heatmap", { data: "Gene,A,B\nIL6,1,2\nNAT2,,0\nTNF,3,1", zscore: "none", clusterRows: false, dendrograms: false }, { ask: false }));
        const hatch = await pluginSvgQuery(page, heat, `
            return { hatched: svg.querySelectorAll('rect[fill="url(#missing)"]').length, key: [...svg.querySelectorAll("text")].some(t => /no data/i.test(t.textContent)) };`);
        assert(hatch.hatched >= 2 && hatch.key, `missing cell: ${JSON.stringify(hatch)}`);
        await page.close();
    });

    await test("research deck: a flowchart label's <br/> is a line break, and overlapping kept positions are laid out again", async () => {
        const { page } = await openEditor(context);
        const out = await page.evaluate(async () => {
            const graph = await import("/js/mermaid/mermaid-graph.js");
            const parsed = graph.parseMermaidToGraph('flowchart LR\n A["Cells<br/>(n = 12)"] --> B[Assay]\n B --> C[Result]\n');
            const label = parsed.nodes.find(n => n.id === "A").label;
            const back = graph.graphToMermaid(parsed);
            const model = graph.layoutGraphModel(parsed);
            const a = model.nodes.find(n => n.id === "A");
            // B kept on top of A (as after a reopen with longer labels).
            model.nodes.find(n => n.id === "B").x = a.x;
            model.nodes.find(n => n.id === "B").y = a.y;
            model.nodePositions = { ...(model.nodePositions || {}), B: { x: a.x, y: a.y } };
            const again = graph.layoutGraphModel(model);
            const [p, q] = ["A", "B"].map(id => again.nodes.find(n => n.id === id));
            const overlap = p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
            return { label, back, overlap };
        });
        assert(out.label === "Cells\n(n = 12)", `label: ${JSON.stringify(out.label)}`);
        assert(out.back.includes("Cells<br/>(n = 12)"), `written back: ${out.back}`);
        assert(!out.overlap, "two boxes are drawn on top of each other");
        await page.close();
    });

    await test("research deck: cells pasted from a spreadsheet fill the table, and the box grows to show every row", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await page.evaluate(() => addElement("table"));
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "table").id);
        const firstCell = await page.evaluate(id => { const r = document.querySelector(`.slides [id="${id}"] .table-element-cell`).getBoundingClientRect(); return [r.x + 15, r.y + 15]; }, id);
        await page.mouse.dblclick(firstCell[0], firstCell[1]);
        const objectsBefore = await page.evaluate(() => state.slides[currentSlideIndex].elements.length);
        await page.evaluate(() => {
            const data = new DataTransfer();
            data.setData("text/plain", "Dose\tResponse\tn\n50 mg\t12%\t20\n100 mg\t31%\t21\n200 mg\t48%\t19\n400 mg\t52%\t18\n");
            document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(300);
        // The block goes into the table only: the slide's own paste also made a text box of it (study 2026-10-16, B2).
        const objectsAfter = await page.evaluate(() => state.slides[currentSlideIndex].elements.map(e => e.type));
        assert(objectsAfter.length === objectsBefore, `the paste also added an object: ${JSON.stringify(objectsAfter)}`);
        const table = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).tableData, id);
        assert(table.rows >= 5 && table.cells[0][0].text === "Dose" && table.cells[4][1].text === "52%" && table.cells[2][2].text === "21", `pasted table: ${JSON.stringify(table.cells.map(r => r.map(c => c.text)))}`);
        // Long text in a narrow column wraps; the box grows to hold it instead of hiding rows behind a scrollbar.
        const cell = await page.evaluate(id => { const r = document.querySelectorAll(`.slides [id="${id}"] .table-element-cell`)[3 * 3 + 0].getBoundingClientRect(); return [r.x + 10, r.y + 10]; }, id);
        await page.mouse.dblclick(cell[0], cell[1]);
        await page.keyboard.press("Control+a");
        await page.keyboard.type("200 mg twice daily with food, after the loading dose in week one");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        const box = await page.evaluate(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const grid = node.querySelector("table");
            const scroll = node.querySelector(".table-element-scroll");
            return { box: node.offsetHeight, table: grid.scrollHeight, overflow: scroll ? getComputedStyle(scroll).overflowY : "", stored: parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).height) };
        }, id);
        assert(box.table <= box.box + 1 && Math.abs(box.stored - box.box) <= 1 && box.overflow !== "auto" && box.overflow !== "scroll", `rows hidden: ${JSON.stringify(box)}`);
        await page.close();
    });

    await test("research deck: a plot on a slide with only its title fills the content area; the Plugins menu opens its options", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            setPropertiesPanelVisible(false, { persist: false });
            addSlide();
        });
        await page.evaluate(() => SlideForgePlugins.ready);
        await insertFromPluginMenu(page, "box-plot");
        await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.type === "plugin" && e.pluginPreview));
        const out = await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            const el = slide.elements.find(e => e.type === "plugin");
            const page = getPresentationPageSetupConfig();
            return {
                width: parseFloat(el.width) / page.width,
                height: parseFloat(el.height) / page.height,
                y: parseFloat(el.y),
                placeholder: slide.elements.some(e => e.placeholderRole === "content"),
                panel: !document.getElementById("properties-panel").classList.contains("hidden"),
            };
        });
        assert(out.width > 0.8 && out.height > 0.5 && out.y > 120 && !out.placeholder, `plot box: ${JSON.stringify(out)}`);
        assert(out.panel, "the Properties panel stayed closed after inserting from the Plugins menu");
        // A slide with content already on it: the plot does not cover it.
        const busy = await page.evaluate(async () => {
            addSlide();
            const body = state.slides[currentSlideIndex].elements.find(e => e.placeholderRole === "content");
            body.content = "Results so far";
            delete body.textDocument;
            renderSlidesFromState();
            const id = await insertPluginElement("box-plot", null, { ask: false });
            return parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).width) / getPresentationPageSetupConfig().width;
        });
        assert(busy < 0.8, `the plot filled a slide that has text on it: ${busy}`);
        await page.close();
    });

    await test("research deck: Home and End go to the first and last slide in the show; brackets name **** in their option", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => { addSlide(); addSlide(); switchSlide(1); });
        await page.evaluate(() => togglePlayMode());
        await page.waitForTimeout(800);
        await page.keyboard.press("End");
        await page.waitForTimeout(600);
        const last = await page.evaluate(() => Reveal.getIndices().h);
        await page.keyboard.press("Home");
        await page.waitForTimeout(600);
        const first = await page.evaluate(() => Reveal.getIndices().h);
        await page.keyboard.press("Escape");
        assert(last === 2 && first === 0, `End went to ${last}, Home to ${first}`);
        const label = await page.evaluate(() => getSlidePlugin("significance").fields.find(f => f.key === "stars").checkboxLabel);
        assert(label.includes("**** < 0.0001"), `stars option: ${label}`);
        await page.close();
    });

    await test("research deck: a reaction's arrow text is in a sans-serif face, and the KM legend keeps off the curves and bands", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const reaction = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "Cn1cnc2c1c(=O)n(C)c(=O)n2C>>Cn1cnc2c1c(=O)[nH]c(=O)n2C", aboveArrow: "CYP1A2" }, { ask: false }));
        const font = await pluginSvgQuery(page, reaction, `return svg.getAttribute("font-family") || "";`);
        assert(/sans-serif/.test(font), `reaction drawing font: ${font}`);
        // Kaplan–Meier with the bands high on the right (few events in one group): the legend goes where they are not.
        const rows = ["Time,Event,Group"];
        for (let i = 0; i < 20; i++) rows.push(`${i < 2 ? 3 + i * 4 : 30 + (i % 5)},${i < 2 ? 1 : 0},High intake`);
        for (let i = 0; i < 20; i++) rows.push(`${2 + i * 1.5},${i % 4 === 3 ? 0 : 1},Low intake`);
        const km = await pageAwait(page, data => insertPluginElement("kaplan-meier", { data }, { ask: false }), rows.join("\n"));
        await page.evaluate(id => updateElementState(id, { width: "640px", height: "420px" }), km);
        await pageAwait(page, id => SlideForgePlugins.update(id, { atRisk: false }), km);
        const hits = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const holder = document.createElement("div");
            holder.style.cssText = "position:fixed;left:0;top:0;width:640px;height:420px";
            holder.innerHTML = decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
            document.body.appendChild(holder);
            const svg = holder.querySelector("svg");
            const legend = [...svg.querySelectorAll("text")].filter(t => /\(n = \d+\)|Log-rank/.test(t.textContent));
            const covered = [...svg.querySelectorAll("path")].filter(p => p.getAttribute("fill-opacity") === "0.15" || (p.getAttribute("fill") === "none" && p.getAttribute("stroke-width") === "2"));
            let count = 0;
            legend.forEach(text => {
                const box = text.getBBox();
                for (let i = 0; i <= 10; i++) {
                    for (let j = 0; j <= 3; j++) {
                        const point = svg.createSVGPoint();
                        point.x = box.x + (box.width * i) / 10;
                        point.y = box.y + (box.height * j) / 3;
                        if (covered.some(path => path.isPointInFill(point) || path.isPointInStroke(point))) count++;
                    }
                }
            });
            holder.remove();
            return { count, legend: legend.length };
        }, km);
        assert(hits.legend === 3 && hits.count === 0, `legend over the curves or bands: ${JSON.stringify(hits)}`);
        await page.close();
    });

    await test("research deck: Save shows that the project was saved, and Delete removes an empty placeholder being typed in", async () => {
        const { page } = await openEditor(context);
        await page.click(".toolbar-save-btn");
        await page.waitForFunction(() => document.querySelector(".toolbar-save-btn").classList.contains("is-saved"), null, { timeout: 15000 });
        const label = await page.locator(".toolbar-save-btn").innerText();
        assert(/Saved/.test(label), `Save button after a save: ${label}`);
        await page.waitForFunction(() => !document.querySelector(".toolbar-save-btn").classList.contains("is-saved"), null, { timeout: 15000 });
        const ids = await newContentSlide(page);
        await page.waitForTimeout(300);
        const box = await page.locator(`.slides [id="${ids.body}"]`).boundingBox();
        await page.mouse.click(box.x + 40, box.y + 15);
        await page.waitForTimeout(200);
        const typing = await page.evaluate(() => document.activeElement?.isContentEditable === true);
        await page.keyboard.press("Delete");
        await page.waitForTimeout(200);
        const left = await page.evaluate(id => state.slides[currentSlideIndex].elements.some(e => e.id === id), ids.body);
        assert(!left, `the empty placeholder is still there after Delete (typing in it: ${typing})`);
        // With text in it, Delete edits the text as usual.
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        const title = await page.locator(`.slides [id="${ids.title}"]`).boundingBox();
        await page.mouse.click(title.x + 40, title.y + 20);
        await page.keyboard.type("Results");
        await page.keyboard.press("Home");
        await page.keyboard.press("Delete");
        const text = await page.evaluate(() => document.activeElement?.textContent || "");
        assert(text.trim() === "esults", `Delete in a title with text: ${text}`);
        await page.close();
    });

    await test("research deck: the Properties panel opens each kind of object on its own tab; an equation's size is under Style", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => setPropertiesPanelVisible(true, { persist: false }));
        const ids = await page.evaluate(() => {
            addSlide();
            addChart("bar");
            const chart = state.slides[currentSlideIndex].elements.find(e => e.type === "chart").id;
            const body = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title").id;
            return { chart, body };
        });
        const activeTab = () => page.evaluate(() => document.querySelector('.properties-tab[aria-selected="true"]')?.dataset.propertiesTab);
        await page.evaluate(id => selectElement(id, "replace"), ids.body);
        await page.locator('.properties-tab[data-properties-tab="notes"]').click();
        await page.evaluate(id => selectElement(id, "replace"), ids.chart);
        const chartTab = await activeTab();
        await page.evaluate(id => selectElement(id, "replace"), ids.body);
        const backTab = await activeTab();
        assert(chartTab === "content" && backTab === "notes", `tabs: chart ${chartTab}, text again ${backTab}`);
        // The equation's size and colour sit in the Style tab, like a text box's size.
        const eq = await page.evaluate(() => {
            const slide = state.slides[currentSlideIndex];
            const el = { id: generateId("el"), type: "equation", latexSrc: "E = mc^2", x: 100, y: 300, width: "200px", height: "60px", styles: { fontSize: "32px", color: "#111111", zIndex: getNextZIndex() } };
            slide.elements.push(el);
            renderSlidesFromState();
            selectElement(el.id, "replace");
            return el.id;
        });
        await page.locator('.properties-tab[data-properties-tab="style"]').click();
        const size = page.locator('[data-properties-pane="style"] #prop-eq-fs');
        assert(await size.isVisible(), "no equation size in the Style tab");
        // The panel's fields are wired a moment after it is built.
        await page.waitForFunction(() => typeof document.getElementById("prop-eq-fs")?.onblur === "function");
        await size.fill("48");
        await size.press("Tab");
        await page.waitForTimeout(200);
        const stored = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).styles.fontSize, eq);
        assert(stored === "48px", `equation size: ${stored}`);
        await page.close();
    });

    await test("research deck: a reaction scheme names its structures under each of them", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "Cn1cnc2c1c(=O)n(C)c(=O)n2C.O>>Cn1cnc2c1c(=O)[nH]c(=O)n2C", names: "caffeine; ; paraxanthine" }, { ask: false }));
        const out = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const holder = document.createElement("div");
            holder.innerHTML = decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
            document.body.appendChild(holder);
            const svg = holder.querySelector("svg");
            const names = [...svg.querySelectorAll("text.structure-name")].map(t => ({ text: t.textContent, x: Number(t.getAttribute("x")), y: Number(t.getAttribute("y")) }));
            const molecules = [...svg.children].filter(c => c.tagName === "svg" && /\.element\b/.test(c.querySelector("style")?.textContent || "")).map(c => { const r = c.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; });
            const shown = [...svg.querySelectorAll("text.structure-name")].map(t => { const r = t.getBoundingClientRect(); return { centre: (r.left + r.right) / 2, top: r.top }; });
            holder.remove();
            return { names, molecules, shown };
        }, id);
        assert(out.names.map(n => n.text).join("|") === "caffeine|paraxanthine", `names: ${JSON.stringify(out.names)}`);
        const [first, , last] = out.molecules;
        assert(out.shown[0].centre > first.left && out.shown[0].centre < first.right && out.shown[1].centre > last.left && out.shown[1].centre < last.right, `names not under their structures: ${JSON.stringify(out)}`);
        assert(out.shown.every(name => name.top >= Math.max(first.bottom, last.bottom) - 2), `names overlap the structures: ${JSON.stringify(out)}`);
        await page.close();
    });

    await test("research deck: a box plot draws its own comparison brackets and computes Welch or Mann–Whitney p-values", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("box-plot", { comparisons: "Control,Drug A\n1,3\nDrug A,Drug B,typed" }, { ask: false }));
        const read = () =>
            pluginSvgQuery(page, id, `
                const labels = [...svg.querySelectorAll("text.comparison-label")].map(t => t.textContent);
                const brackets = [...svg.querySelectorAll("path.comparison")].map(p => p.getAttribute("d").match(/-?[\\d.]+/g).map(Number));
                const names = [...svg.querySelectorAll("text")].filter(t => ["Control", "Drug A", "Drug B"].includes(t.textContent)).map(t => Number(t.getAttribute("x")));
                const axisTop = Number(svg.querySelector('path[stroke-width="1.2"]').getAttribute("d").match(/^M[\\d.]+ ([\\d.]+)/)[1]);
                return { labels, brackets, names, axisTop };`);
        const first = await read();
        // Welch's t-test on the example data (SciPy: Control–Drug A p = 0.000317, Control–Drug B p = 3.4e-6).
        assert(first.labels.length === 3 && first.labels.includes("***") && first.labels.includes("****") && first.labels.includes("typed"), `labels: ${JSON.stringify(first.labels)}`);
        assert(first.brackets.every(b => Math.max(b[1], b[2]) <= first.axisTop), `brackets inside the plot: ${JSON.stringify(first)}`);
        const status = await page.evaluate(id => getSlidePlugin("box-plot").status(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData), id);
        assert(/Welch's t-test: Control vs Drug A p = 0\.00032; Control vs Drug B p < 0\.0001/.test(status), `status: ${status}`);
        // Mann–Whitney, as numbers: exact for 8 against 8 values without ties (SciPy: 0.0001554).
        await pageAwait(page, id => SlideForgePlugins.update(id, { test: "mann-whitney", pShow: "p" }), id);
        const mw = await read();
        assert(mw.labels.includes("p = 0.00016"), `Mann–Whitney labels: ${JSON.stringify(mw.labels)}`);
        // Resized, the brackets still end at the group centres.
        await page.evaluate(id => { updateElementState(id, { width: "700px" }); renderSlidesFromState(); }, id);
        await page.waitForFunction(id => decodeURIComponent(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginPreview).includes('viewBox="0 0 700 '), id);
        const wide = await read();
        const ends = wide.brackets.flatMap(b => [b[0], b[3] ?? b[0]]);
        const nearCentre = x => wide.names.some(centre => Math.abs(centre - x) <= 3);
        assert(wide.brackets.every(b => nearCentre(b[0]) && nearCentre(b.at(-2) ?? b[0])), `brackets off the groups after a resize: ${JSON.stringify({ ends, names: wide.names, brackets: wide.brackets })}`);
        await page.close();
    });

    await test("research deck: a bar chart takes error bars from a pasted ± column and keeps them in PowerPoint", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); addSlide(); addChart("bar"); });
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "chart").id);
        await page.evaluate(id => openChartEditor(id), id);
        await page.waitForTimeout(300);
        await page.locator(".chart-row-label").first().click();
        await page.evaluate(() => {
            const data = new DataTransfer();
            data.setData("text/plain", "Dose\tResponse (%)\t±\nPlacebo\t12\t3.5\n100 mg\t31\t4\n200 mg\t48\t6.2\n");
            document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(400);
        const out = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const config = buildChartJsConfig(el);
            return {
                on: el.chartStyle?.errorBars,
                datasets: el.chartData.datasets.map(d => ({ label: d.label, data: d.data, errors: d.errors })),
                plugins: (config.plugins || []).map(p => p.id),
                max: config.options.scales.y.suggestedMax,
                errorBoxes: [...document.querySelectorAll(".chart-row-error")].map(input => input.value),
                labels: [...document.querySelectorAll(".chart-row-label")].map(input => input.value),
            };
        }, id);
        assert(out.on === true && out.datasets.length === 1 && JSON.stringify(out.datasets[0].errors) === "[3.5,4,6.2]", `chart data: ${JSON.stringify(out)}`);
        assert(out.plugins.includes("sfErrorBars") && out.max >= 54.2, `drawing: ${JSON.stringify(out)}`);
        assert(out.errorBoxes.join(",") === "3.5,4,6.2" && out.labels.join(",") === "Placebo,100 mg,200 mg", `panel after the paste: ${JSON.stringify(out)}`);
        // An error typed in its ± box is kept.
        await page.locator('.chart-row-error[data-row="0"]').fill("2");
        await page.locator('.chart-row-error[data-row="0"]').press("Tab");
        const typed = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).chartData.datasets[0].errors[0], id);
        assert(typed === 2, `typed error: ${typed}`);
        const sent = await page.evaluate(async id => {
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            const el = body.state.slides.flatMap(s => s.elements).find(e => e.id === id);
            return { on: el.chartStyle?.errorBars, errors: el.chartData.datasets[0].errors };
        }, id);
        assert(sent.on === true && JSON.stringify(sent.errors) === "[2,4,6.2]", `PowerPoint request: ${JSON.stringify(sent)}`);
        await page.close();
    });

    await test("research deck: a flowchart's unconnected boxes go on their own line instead of bending the chart", async () => {
        const { page } = await openEditor(context);
        const out = await page.evaluate(async () => {
            const graph = await import("/js/mermaid/mermaid-graph.js");
            const at = src => Object.fromEntries(graph.layoutGraphModel(graph.parseMermaidToGraph(src)).nodes.map(n => [n.id, { x: n.x, y: n.y, w: n.width, h: n.height }]));
            return {
                lr: at("flowchart LR\n A[Intake] --> B[CYP1A2]\n B --> C[Paraxanthine]\n D[Excreted unchanged]\n"),
                td: at("flowchart TD\n A[Intake] --> B[CYP1A2]\n D[Excreted]\n"),
                loose: at("flowchart LR\n A[One]\n B[Two]\n C[Three]\n"),
            };
        });
        const { lr, td, loose } = out;
        assert(lr.A.y === lr.B.y && lr.B.y === lr.C.y && lr.A.x < lr.B.x && lr.B.x < lr.C.x, `LR chain bent: ${JSON.stringify(lr)}`);
        assert(lr.D.y >= lr.A.y + lr.A.h, `LR loose box not below the chain: ${JSON.stringify(lr)}`);
        assert(td.D.x >= Math.max(td.A.x + td.A.w, td.B.x + td.B.w), `TD loose box not beside the chain: ${JSON.stringify(td)}`);
        assert(loose.A.y === loose.B.y && loose.B.y === loose.C.y && loose.A.x < loose.B.x, `LR boxes without links stacked: ${JSON.stringify(loose)}`);
        await page.close();
    });

    await test("research deck: typing after one click on a table cell edits it, a second click edits too, and Escape keeps the table", async () => {
        const { page } = await openEditor(context);
        await newContentSlide(page);
        await page.evaluate(() => { addElement("table"); state.selectedIds = []; renderSlidesFromState(); });
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "table").id);
        const cellAt = index => page.evaluate(([id, index]) => { const r = document.querySelectorAll(`.slides [id="${id}"] .table-element-cell`)[index].getBoundingClientRect(); return [r.x + 10, r.y + 10]; }, [id, index]);
        const editing = () => page.evaluate(() => !!document.querySelector(".table-element-cell.is-editing"));
        let point = await cellAt(5);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(200);
        assert(!(await editing()), "one click already started typing");
        await page.keyboard.type("31%");
        assert(await editing(), "typing after one click went nowhere");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        const after = await page.evaluate(id => ({ text: state.slides[currentSlideIndex].elements.find(e => e.id === id).tableData.cells[1][1].text, selected: state.selectedIds.join() }), id);
        assert(after.text === "31%" && after.selected === id, `after Escape: ${JSON.stringify(after)}`);
        // A second click on the marked cell starts typing in it.
        point = await cellAt(6);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(400);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(200);
        assert(await editing(), "a second click on the marked cell did not start typing");
        await page.keyboard.press("Escape");
        assert(await page.evaluate(id => state.selectedIds.join() === id, id), "Escape out of the cell lost the table");
        await page.close();
    });

    await test("research deck: a citation goes to PowerPoint as text, and the slide number is centred in its pill", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () =>
            insertPluginElement("citation", {
                doi: "10.1038/s41586-021-03819-2",
                metaDoi: "10.1038/s41586-021-03819-2",
                style: "nature",
                meta: { authors: [{ given: "John", family: "Jumper" }, { given: "Richard", family: "Evans" }], title: "Highly accurate protein structure prediction with AlphaFold", journal: "Nature", journalShort: "Nature", volume: "596", issue: "7873", pages: "583-589", year: 2021 },
            }, { ask: false }));
        const sent = await page.evaluate(async id => {
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            return body.state.slides.flatMap(s => s.elements).find(e => e.id === id);
        }, id);
        assert(sent?.type === "text", `the citation went as ${sent?.type}`);
        assert(/Jumper, J\., Evans, R\. Highly accurate/.test(sent.content.replace(/<[^>]+>/g, "")) && /<em>Nature<\/em>/.test(sent.content) && /<strong> 596<\/strong>/.test(sent.content), `citation text: ${sent.content}`);
        await page.close();
    });

    await test("research deck: a QR code's caption is readable, and a long one still fits across", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const measure = async caption => {
            const id = await pageAwait(page, caption => insertPluginElement("qr-code", { text: "https://doi.org/10.1101/2024.01.01", caption }, { ask: false }), caption);
            return page.evaluate(id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const holder = document.createElement("div");
                holder.innerHTML = decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
                document.body.appendChild(holder);
                const svg = holder.querySelector("svg");
                const side = Number(svg.getAttribute("viewBox").split(" ")[2]);
                const text = svg.querySelector("text");
                const out = { size: Number(text.getAttribute("font-size")) / side, width: text.getBBox().width / side };
                holder.remove();
                return out;
            }, id);
        };
        const short = await measure("Preprint");
        assert(short.size >= 0.12, `caption at ${(short.size * 100).toFixed(1)}% of the code's width`);
        const long = await measure("Scan for the preprint and the full data set");
        assert(long.width <= 1, `a long caption runs off the code: ${JSON.stringify(long)}`);
        await page.close();
    });

    await test("research deck: the Web ZIP spaces bullets as the editor does", async () => {
        const { page } = await openEditor(context);
        const ids = await newContentSlide(page);
        const editorPitch = await page.evaluate(async id => {
            const body = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            body.content = "<ul><li>Half-life 3–7 h</li><li>CYP1A2 makes paraxanthine</li><li>Smoking speeds clearance</li></ul>";
            delete body.textDocument;
            renderSlidesFromState();
            await new Promise(resolve => setTimeout(resolve, 400));
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            const slide = node.closest(".presentation-slide").getBoundingClientRect();
            const scale = slide.width / getPresentationPageSetupConfig().width;
            const rows = [...node.querySelectorAll("li, .ppt-bullet-row")].map(row => row.getBoundingClientRect().top / scale);
            return (rows.at(-1) - rows[0]) / (rows.length - 1);
        }, ids.body);
        const files = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: true }));
            const out = {};
            for (const [name, file] of Object.entries(zip.files)) if (!file.dir) out[name] = await file.async("base64");
            return out;
        });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-"));
        for (const [name, data] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
        }
        const viewer = await context.newPage();
        await viewer.goto(`file://${path.join(dir, "index.html")}`);
        await viewer.waitForTimeout(800);
        // This text box's own rows, wherever its slide is in the deck (other tests add slides to it too).
        const viewerPitch = await viewer.evaluate(id => {
            const rows = [...document.querySelectorAll(`[id="${id}"] .ppt-bullet-row`)].map(row => row.offsetTop + row.closest(".ppt-bullet-block").offsetTop);
            return rows.length > 1 ? (rows.at(-1) - rows[0]) / (rows.length - 1) : null;
        }, ids.body);
        await viewer.close();
        assert(viewerPitch && Math.abs(viewerPitch - editorPitch) <= editorPitch * 0.12, `bullet spacing: editor ${editorPitch.toFixed(1)} px, Web ZIP ${viewerPitch?.toFixed(1)} px`);
        await page.close();
    });

    await test("Web ZIP: links in text work, a linked hidden slide is kept and opens from its link, Next and End step over it", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => {
            const box = (id, content) => ({ id, type: "text", x: 80, y: 80, width: "800px", height: "120px", content, styles: { fontSize: "28px" } });
            state.slides = [
                { id: "wz-agenda", layoutId: "blank", masterId: "none", elements: [box("wz-links", '<p><a href="https://example.org/paper">The paper</a> and <a href="#slide:wz-backup">the backup</a></p>')] },
                { id: "wz-main", layoutId: "blank", masterId: "none", elements: [box("wz-main-text", "<p>Main result</p>")] },
                { id: "wz-backup", layoutId: "blank", masterId: "none", hidden: true, elements: [box("wz-back", '<p><a href="#slide:wz-agenda">Back</a></p>')] },
                { id: "wz-unlinked", layoutId: "blank", masterId: "none", hidden: true, elements: [box("wz-unlinked-text", "<p>Nobody links here</p>")] },
            ];
            normalizeStateIds(); setCurrentSlideIndex(0); renderSlidesFromState();
        });
        const files = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: true }));
            const out = {};
            for (const [name, file] of Object.entries(zip.files)) if (!file.dir) out[name] = await file.async("base64");
            return out;
        });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-links-"));
        for (const [name, data] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
        }
        const viewer = await context.newPage();
        const errors = [];
        viewer.on("pageerror", error => errors.push(error.message));
        await viewer.goto(`file://${path.join(dir, "index.html")}`);
        await viewer.waitForTimeout(800);
        const at = () => viewer.evaluate(() => document.querySelector(".is-active")?.id);
        const counter = () => viewer.evaluate(() => [...document.querySelectorAll("*")].find(n => n.children.length === 0 && /^(\d+ \/ \d+|Hidden slide)$/.test(n.textContent.trim()))?.textContent.trim());
        const result = {
            slides: await viewer.evaluate(() => [...document.querySelector(".is-active").parentElement.children].map(n => n.id)),
            web: await viewer.evaluate(() => { const a = document.querySelector('[id="wz-links"] a[href^="https:"]'); return a ? [a.getAttribute("href"), a.getAttribute("target")] : null; }),
            firstCounter: await counter(),
        };
        await viewer.keyboard.press("ArrowRight"); await viewer.waitForTimeout(300);
        await viewer.keyboard.press("ArrowRight"); await viewer.waitForTimeout(300);
        result.afterTwoNext = await at();
        result.mainCounter = await counter();
        await viewer.keyboard.press("Home"); await viewer.waitForTimeout(300);
        await viewer.keyboard.press("End"); await viewer.waitForTimeout(300);
        result.afterEnd = await at();
        await viewer.keyboard.press("Home"); await viewer.waitForTimeout(300);
        await viewer.locator('[id="wz-links"] a[href^="#slide:"]').click(); await viewer.waitForTimeout(400);
        result.afterLink = await at();
        result.backupCounter = await counter();
        await viewer.locator('[id="wz-back"] a').click(); await viewer.waitForTimeout(400);
        result.afterBack = await at();
        await viewer.close();
        assert(JSON.stringify(result.slides) === JSON.stringify(["wz-agenda", "wz-main", "wz-backup"]), `the linked hidden slide must stay and the unlinked one go: ${JSON.stringify(result)}`);
        assert(JSON.stringify(result.web) === JSON.stringify(["https://example.org/paper", "_blank"]), `a web link in text was lost: ${JSON.stringify(result)}`);
        assert(result.afterTwoNext === "wz-main" && result.afterEnd === "wz-main", `Next or End went onto the hidden slide: ${JSON.stringify(result)}`);
        assert(result.afterLink === "wz-backup" && result.afterBack === "wz-agenda", `slide links did not move the show: ${JSON.stringify(result)}`);
        assert(result.firstCounter === "1 / 2" && result.mainCounter === "2 / 2" && result.backupCounter === "Hidden slide", `counter: ${JSON.stringify(result)}`);
        assert(!errors.length, errors.join("\n"));
        await page.close();
    });

    await test("research deck: plots draw in the theme's body font, carried inside the picture but not saved with it", async () => {
        const { page } = await openFreshEditor(context);
        // A theme with a bundled web font (Blank uses Arial, which is not embedded).
        await page.evaluate(() => changePresentationTheme("editorial"));
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("box-plot", null, { ask: false }));
        const read = () =>
            page.evaluate(async id => {
                const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
                const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
                const img = node.querySelector(".plugin-element-content img");
                const stored = decodeURIComponent(el.pluginPreview);
                const exported = decodeURIComponent(await _pluginPictureForBox(el));
                return {
                    body: getPresentationTheme().bodyFont.split(",")[0].replace(/["']/g, "").trim(),
                    family: stored.match(/font-family="([^"]*)"/)?.[1] || "",
                    storedHasFont: stored.includes("@font-face"),
                    shownHasFont: decodeURIComponent(img.getAttribute("src")).includes("@font-face"),
                    exportedHasFont: exported.includes("@font-face"),
                };
            }, id);
        await page.waitForFunction(id => {
            const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"));
            return decodeURIComponent(node?.querySelector(".plugin-element-content img")?.getAttribute("src") || "").includes("@font-face");
        }, id, { timeout: 10000 }).catch(() => {});
        const first = await read();
        assert(first.family.startsWith(`'${first.body}'`) && first.family.includes("Arial"), `plot font: ${JSON.stringify(first)}`);
        assert(!first.storedHasFont && first.shownHasFont && first.exportedHasFont, `font inside the pictures: ${JSON.stringify(first)}`);
        // Another theme with another body font: the plot follows it.
        const other = await page.evaluate(body => Object.keys(PRESENTATION_THEMES).find(key => /^["']/.test(String(PRESENTATION_THEMES[key].bodyFont || "")) && !String(PRESENTATION_THEMES[key].bodyFont).includes(body)), first.body);
        await page.evaluate(theme => changePresentationTheme(theme), other);
        await page.waitForFunction(([id, body]) => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            return !decodeURIComponent(el.pluginPreview).includes(`'${body}'`);
        }, [id, first.body], { timeout: 10000 });
        const second = await read();
        assert(second.family.startsWith(`'${second.body}'`), `after the theme change: ${JSON.stringify(second)}`);
        await page.close();
    });

    await test("research deck: a native chart in PowerPoint keeps the value axis the editor draws", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => {
            addSlide();
            addChart("bar");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            el.chartData = { labels: ["Placebo", "100 mg", "200 mg"], datasets: [{ label: "Response", data: [3.1, 5.4, 7.6] }] };
            renderSlidesFromState();
        });
        await page.waitForTimeout(500);
        const out = await page.evaluate(async () => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "chart");
            const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find(n => !n.closest("#slide-previews"));
            const scale = Chart.getChart(node.querySelector("canvas")).scales.y;
            let body = null;
            const realFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes("/export/pptx/")) { body = JSON.parse(options.body); return new Response(new Blob(["x"]), { status: 200 }); }
                return realFetch(url, options);
            };
            try { await exportPPTX(); } finally { window.fetch = realFetch; }
            const sent = body.state.slides.flatMap(s => s.elements).find(e => e.id === el.id);
            return { editor: { min: scale.min, max: scale.max }, sent: sent.exportValueAxis };
        });
        assert(out.sent && out.sent.min === out.editor.min && out.sent.max === out.editor.max && out.sent.step > 0, `value axis: ${JSON.stringify(out)}`);
        await page.close();
    });

    await test("audit: the Export menu says what each format keeps", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => toggleExportMenu());
        await page.waitForTimeout(300);
        const items = await page.evaluate(() =>
            [...document.querySelectorAll("#export-menu-dropdown .toolbar-user-menu-item")].map(item => {
                const icon = item.querySelector("i, svg");
                const text = item.querySelector(".export-menu-text");
                return { label: text?.firstElementChild?.textContent || item.textContent.trim(), note: text?.querySelector("small")?.textContent || "", textLeft: Math.round(text?.getBoundingClientRect().left || 0), iconWidth: Math.round(icon?.getBoundingClientRect().width || 0) };
            }),
        );
        assert(items.length === 6 && items.every(item => item.note.length > 10), `notes: ${JSON.stringify(items)}`);
        assert(/editable/.test(items.find(item => /PowerPoint/.test(item.label))?.note || ""), "the PowerPoint note does not say what stays editable");
        assert(new Set(items.map(item => item.textLeft)).size === 1, `labels not lined up: ${JSON.stringify(items.map(item => item.textLeft))}`);
        await page.evaluate(() => closeExportMenu());
        await page.close();
    });

    await test("presenter view: the slide arrives even when the first one is missed", async () => {
        const { page } = await openEditor(context);
        // The window's script runs only once its stylesheets have loaded; the slide sent 300 ms after opening was
        // missed when they took longer, and the presenter stayed blank. Simulated by dropping that first message.
        await page.evaluate(() => {
            const send = BroadcastChannel.prototype.postMessage;
            let dropped = false;
            BroadcastChannel.prototype.postMessage = function (message) {
                if (!dropped && message?.type === "state") {
                    dropped = true;
                    return;
                }
                return send.call(this, message);
            };
            localStorage.removeItem(_PRESENTER_SYNC_STORAGE_KEY);
            const store = localStorage.setItem.bind(localStorage);
            localStorage.setItem = (key, value) => (key === _PRESENTER_SYNC_STORAGE_KEY && !dropped ? undefined : store(key, value));
        });
        const [popup] = await Promise.all([context.waitForEvent("page"), page.evaluate(() => openPresenterView())]);
        const shown = await popup.waitForFunction(() => document.querySelector("#presenter-current section"), null, { timeout: 5000 }).then(() => true, () => false);
        await popup.close();
        await page.evaluate(() => { _presentationRuntimeState.presenterWindow = null; });
        assert(shown, "the presenter view stayed blank");
        await page.close();
    });

    await test("audit: a citation can be placed as a footnote, across the slide just above the footer", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); addSlide(); });
        await page.evaluate(() => SlideForgePlugins.ready);
        // A plot filling the content area down to the footer: the footnote must not land on its labels.
        const plot = await pageAwait(page, () => insertPluginElement("box-plot", null, { ask: false }));
        const id = await pageAwait(page, () =>
            insertPluginElement("citation", {
                doi: "10.1038/s41586-021-03819-2",
                metaDoi: "10.1038/s41586-021-03819-2",
                meta: { authors: [{ given: "John", family: "Jumper" }], title: "Highly accurate protein structure prediction with AlphaFold", journal: "Nature", journalShort: "Nature", volume: "596", issue: "7873", pages: "583-589", year: 2021 },
            }, { ask: false }));
        await page.evaluate(id => { selectElement(id, "replace"); buildPropertiesPanel(); }, id);
        assert(!(await page.locator("#prop-plugin-fit").count()), "a citation offers Fill content area");
        const before = await page.evaluate(id => ({ ...state.slides[currentSlideIndex].elements.find(e => e.id === id) }), id);
        await page.click("#prop-plugin-footnote");
        await page.waitForTimeout(400);
        const box = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const { slideW, margin } = _getSlideInsertBounds();
            return { x: el.x, y: el.y, w: parseFloat(el.width), h: parseFloat(el.height), slideW, margin, footer: _currentSlideFooterTop() };
        }, id);
        assert(box.x === Math.round(box.margin) && Math.abs(box.w - (box.slideW - 2 * box.margin)) <= 1, `not across the slide: ${JSON.stringify(box)}`);
        const bottom = box.y + box.h;
        assert(bottom <= box.footer && bottom >= box.footer - 20, `not just above the footer: ${JSON.stringify(box)}`);
        const plotBottom = () => page.evaluate(id => { const el = state.slides[currentSlideIndex].elements.find(e => e.id === id); return el.y + parseFloat(el.height); }, plot);
        assert((await plotBottom()) <= box.y, `the plot runs under the footnote: plot ends at ${await plotBottom()}, footnote starts at ${box.y}`);
        // Fill content area keeps the plot above the footnote too.
        await page.evaluate(id => fitPluginElementToContentArea(id), plot);
        assert((await plotBottom()) <= box.y, `Fill content area put the plot under the footnote: ${await plotBottom()} > ${box.y}`);
        await page.evaluate(() => undo());
        await page.evaluate(() => undo());
        const undone = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id), id);
        assert(undone.x === before.x && undone.y === before.y && undone.width === before.width, "undo did not put the citation back");
        await page.close();
    });

    await test("study 2026-10-16: a column width typed in the panel goes to the selected column only", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); addSlide(); addElement("table"); });
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "table").id);
        const cell = (r, c) => page.evaluate(([id, r, c]) => { const node = [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews")); const b = node.querySelectorAll("tr")[r].querySelectorAll("th, td")[c].getBoundingClientRect(); return [b.x + b.width / 2, b.y + 10]; }, [id, r, c]);
        const widths = () => page.evaluate(id => { const el = state.slides[currentSlideIndex].elements.find(e => e.id === id); const t = normalizeTableData(el.tableData); return t.colWidths.map((_, c) => Math.round(_tableColumnBoxWidth(t, el, c))); }, id);
        const before = await widths();
        let point = await cell(1, 0);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(300);
        await page.evaluate(() => document.querySelector('.properties-tab[data-properties-tab="content"]')?.click());
        await page.waitForFunction(() => typeof document.getElementById("prop-table-col-width")?.onchange !== "undefined" && document.getElementById("prop-table-col-width"));
        await page.waitForTimeout(100);
        await page.locator("#prop-table-col-width").fill("80");
        await page.locator("#prop-table-col-width").press("Enter");
        await page.waitForTimeout(300);
        point = await cell(1, 2);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(400);
        const label = await page.locator("#properties-panel").innerText().then(text => text.match(/Selected[^\n]*/)?.[0] || "");
        assert(/C3/.test(label), `the click on the third column did not select it: ${label}`);
        await page.waitForTimeout(100);
        await page.locator("#prop-table-col-width").fill("300");
        await page.locator("#prop-table-col-width").press("Enter");
        await page.waitForTimeout(300);
        const after = await widths();
        assert(Math.abs(after[0] - 80) <= 1 && Math.abs(after[2] - 300) <= 1, `widths: ${JSON.stringify({ before, after })}`);
        assert(Math.abs(after[1] - before[1]) <= 1 && Math.abs(after[3] - before[3]) <= 1, `the other columns changed: ${JSON.stringify({ before, after })}`);
        await page.close();
    });

    await test("study 2026-10-16: the panel's position and size follow an object placed after its drawing arrives", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); addSlide(); });
        await page.evaluate(() => SlideForgePlugins.ready);
        // Base tab open while inserting, as in the study.
        await page.evaluate(() => _propertiesPanelTabByKind.set("plugin:smiles", "overview"));
        const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C>>CN1C=NC2=C1C(=O)N(C)C(=O)N2" }, { ask: false }));
        await page.waitForTimeout(600);
        assert(await page.evaluate(() => !!document.getElementById("prop-geom-y")), "the Base tab is not shown");
        const out = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const field = fieldId => Number(document.getElementById(fieldId)?.value);
            return { object: [Math.round(el.x), Math.round(el.y), Math.round(parseFloat(el.width)), Math.round(parseFloat(el.height))], fields: ["prop-geom-x", "prop-geom-y", "prop-geom-w", "prop-geom-h"].map(field) };
        }, id);
        assert(JSON.stringify(out.object) === JSON.stringify(out.fields), `panel ${JSON.stringify(out.fields)} vs object ${JSON.stringify(out.object)}`);
        // A table that grows to hold its rows: its width and height fields follow.
        await page.evaluate(() => { addElement("table"); });
        const table = await page.evaluate(() => state.selectedIds[0]);
        await page.evaluate(() => document.querySelector('.properties-tab[data-properties-tab="content"]')?.click());
        await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const data = normalizeTableData(el.tableData);
            data.cells[1][0].text = "A long line of text that wraps over several lines in this narrow column of the table";
            updateElementState(id, { tableData: data });
            renderSlidesFromState();
        }, table);
        await page.waitForTimeout(600);
        const grown = await page.evaluate(id => ({ stored: Math.round(parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).height)), field: Number(document.getElementById("prop-table-element-height")?.value) }), table);
        assert(grown.stored === grown.field, `table height: ${JSON.stringify(grown)}`);
        await page.close();
    });

    await test("study 2026-10-16: a top-down flowchart edited into a left-to-right one is laid out left to right", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(800);
        // The dialog starts from a top-down template whose ids (A, B, C, D) the typed chart uses too.
        await page.getByRole("button", { name: "Code", exact: true }).last().click();
        await page.waitForTimeout(300);
        await page.locator("textarea:visible").first().fill("flowchart LR\n  A[Recruit] --> B{Randomise}\n  B --> C[Placebo]\n  B --> D[100 mg/day]\n  B --> E[200 mg/day]\n  C --> F[Analysis]\n  D --> F\n  E --> F");
        await page.waitForTimeout(1200);
        await page.getByRole("button", { name: "Split", exact: true }).last().click();
        await page.waitForTimeout(1000);
        const boxes = await page.evaluate(() =>
            Object.fromEntries([...document.querySelectorAll("#mermaid-preview .mermaid-graph-node")].map(node => {
                const r = node.getBoundingClientRect();
                return [node.textContent.trim(), { left: r.left, right: r.right, centre: r.top + r.height / 2 }];
            })),
        );
        await page.keyboard.press("Escape");
        const order = ["Recruit", "Randomise", "Placebo", "Analysis"].map(name => boxes[name]);
        assert(order.every(Boolean) && order.every((box, i) => i === 0 || order[i - 1].right <= box.left), `not left to right: ${JSON.stringify(boxes)}`);
        assert(Math.abs(boxes.Recruit.centre - boxes.Analysis.centre) <= 3, `the chain is not level: ${JSON.stringify(boxes)}`);
        await page.close();
    });

    await test("study 2026-10-16: the Web ZIP draws a table in the font and size set in Style", async () => {
        const { page } = await openEditor(context);
        const tableId = await page.evaluate(() => {
            addSlide();
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            const data = normalizeTableData(el.tableData);
            Object.assign(data, { fontSize: "20px", fontFamily: '"DM Sans", sans-serif', textAlign: "center" });
            data.cells[1][0].styles = { fontSize: "24px" };
            updateElementState(el.id, { tableData: data });
            renderSlidesFromState();
            return el.id;
        });
        const files = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: true }));
            const out = {};
            for (const [name, file] of Object.entries(zip.files)) if (!file.dir) out[name] = await file.async("base64");
            return out;
        });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-viewer-table-"));
        for (const [name, data] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"));
        }
        const viewer = await context.newPage();
        await viewer.goto(`file://${path.join(dir, "index.html")}`);
        await viewer.waitForTimeout(800);
        const cells = await viewer.evaluate(id => {
            const all = [...document.querySelectorAll(`[id="${id}"] .table-element-cell`)];
            const style = cell => ({ size: getComputedStyle(cell).fontSize, family: getComputedStyle(cell).fontFamily, align: getComputedStyle(cell).textAlign });
            return { body: all[5] && style(all[5]), own: all[4] && style(all[4]) };
        }, tableId);
        await viewer.close();
        assert(cells.body?.size === "20px" && /DM Sans/.test(cells.body.family) && cells.body.align === "center", `table text in the Web ZIP: ${JSON.stringify(cells)}`);
        assert(cells.own?.size === "24px", `a cell's own size in the Web ZIP: ${JSON.stringify(cells)}`);
        await page.close();
    });

    await test("study 2026-10-16: the Kaplan–Meier legend keeps off the curves and bands even when every corner is crossed", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const data = "Time,Event,Group\n6,1,Low intake\n9,1,Low intake\n12,0,Low intake\n14,1,Low intake\n20,1,Low intake\n24,0,Low intake\n10,0,High intake\n18,1,High intake\n26,0,High intake\n30,0,High intake\n33,1,High intake\n36,0,High intake";
        const id = await pageAwait(page, data => insertPluginElement("kaplan-meier", { data, xLabel: "Time (months)" }, { ask: false }), data);
        await page.evaluate(id => updateElementState(id, { width: "610px", height: "495px" }), id);
        await pageAwait(page, id => SlideForgePlugins.update(id, { fontSize: 16 }), id);
        const hits = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const holder = document.createElement("div");
            holder.style.cssText = "position:fixed;left:0;top:0;width:610px;height:495px";
            holder.innerHTML = decodeURIComponent(el.pluginPreview.slice(el.pluginPreview.indexOf(",") + 1));
            document.body.appendChild(holder);
            const svg = holder.querySelector("svg");
            const legend = [...svg.querySelectorAll("text")].filter(t => /\(n = \d+\)|Log-rank/.test(t.textContent));
            const covered = [...svg.querySelectorAll("path")].filter(p => p.getAttribute("fill-opacity") === "0.15" || (p.getAttribute("fill") === "none" && p.getAttribute("stroke-width") === "2"));
            let count = 0;
            legend.forEach(text => {
                const box = text.getBBox();
                for (let i = 0; i <= 10; i++) for (let j = 0; j <= 3; j++) {
                    const point = svg.createSVGPoint();
                    point.x = box.x + (box.width * i) / 10;
                    point.y = box.y + (box.height * j) / 3;
                    if (covered.some(path => path.isPointInFill(point) || path.isPointInStroke(point))) count++;
                }
            });
            holder.remove();
            return { count, legend: legend.length };
        }, id);
        assert(hits.legend === 3 && hits.count === 0, `legend over the curves or bands: ${JSON.stringify(hits)}`);
        await page.close();
    });

    await test("study 2026-10-16: tables follow the theme, the insert box does not promise Enter redraws, Escape on a dropdown keeps the object", async () => {
        const { page } = await openEditor(context);
        // A new table on a light theme: the theme's body font and an accent-tinted header, not Manrope and grey.
        const table = await page.evaluate(() => {
            changePresentationTheme("porcelain");
            addSlide();
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            return { font: el.tableData.fontFamily, header: el.tableData.headerFill, body: el.tableData.bodyFill, theme: getPresentationTheme().bodyFont };
        });
        assert(table.font === table.theme && table.header.toLowerCase() !== "#e2e8f0" && table.body === "#ffffff", `new table: ${JSON.stringify(table)}`);
        // The insert box for a QR code: Enter inserts, so no "Press Enter to redraw".
        await page.evaluate(() => SlideForgePlugins.ready);
        await page.evaluate(() => { window.__qrInsert = insertPluginElement("qr-code"); });
        // The visible one: hidden dialogs (the shortcuts help) come earlier in the page.
        await page.waitForSelector("#sf-prompt-modal:visible, .sf-prompt:visible, [role=dialog]:visible");
        const dialogText = await page.evaluate(() => [...document.querySelectorAll("#sf-prompt-modal, .sf-prompt, [role=dialog]")].find(n => n.checkVisibility())?.textContent || "");
        await page.keyboard.press("Escape");
        assert(!/Press Enter to redraw/i.test(dialogText), `insert box: ${dialogText}`);
        // Escape on a closed dropdown of the panel leaves the dropdown; the object stays selected.
        await page.evaluate(async () => { setPropertiesPanelVisible(true, { persist: false }); await insertPluginElement("box-plot", null, { ask: false }); });
        await page.waitForTimeout(500);
        // The first dropdown shown (the Arrange tab, with its own dropdown, is not the open tab).
        const select = page.locator("#properties-content select:visible").first();
        await select.click();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        const kept = await page.evaluate(() => state.selectedIds.length);
        assert(kept === 1, "Escape on the dropdown deselected the object");
        await page.close();
    });

    await test("study 2026-10-16: title master on the title slide, a reaction comes in at a useful size, diagrams in the theme font, SVG lines in one piece", async () => {
        const { page } = await openFreshEditor(context);
        // The first slide of a new deck uses the Title master; a slide added after it uses Content.
        const masters = await page.evaluate(() => { addSlide(); return state.slides.map(s => s.masterId); });
        assert(masters[0] === "title" && masters[1] === "content", `masters: ${JSON.stringify(masters)}`);
        // A reaction scheme (a wide drawing) keeps about its default box's area, clear of the title and the footer.
        await page.evaluate(() => SlideForgePlugins.ready);
        const rx = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C>>CN1C=NC2=C1C(=O)N(C)C(=O)N2" }, { ask: false }));
        const box = await page.evaluate(id => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            return { x: el.x, y: el.y, w: parseFloat(el.width), h: parseFloat(el.height), titleBottom: title.y + parseFloat(title.height), footer: _currentSlideFooterTop(), slideW: getPresentationPageSetupConfig().width };
        }, rx);
        assert(box.w >= 380 && box.y >= box.titleBottom && box.y + box.h <= box.footer && box.x >= 0 && box.x + box.w <= box.slideW, `reaction box: ${JSON.stringify(box)}`);
        // A new flowchart is set in the theme's body font.
        await page.evaluate(() => openMermaidDialog());
        await page.waitForTimeout(800);
        const font = await page.evaluate(() => ({ field: document.getElementById("mermaid-font-family").value, theme: getPresentationTheme().bodyFont.replace(/"/g, "'") }));
        await page.keyboard.press("Escape");
        assert(font.field === font.theme, `flowchart font: ${JSON.stringify(font)}`);
        // SVG export: a title line is one <text>, its words following each other (not placed one by one).
        const lines = await page.evaluate(async () => {
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            title.content = "Drug B raises response";
            delete title.textDocument;
            renderSlidesFromState();
            const svg = window.exportCurrentSlideSceneSVG({ filename: "t.svg" })?.svg || "";
            const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
            return [...doc.querySelectorAll(`[data-node-id="${title.id}"] text`)].map(t => t.textContent);
        });
        assert(lines.length === 1 && lines[0] === "Drug B raises response", `title in the SVG: ${JSON.stringify(lines)}`);
        await page.close();
    });

    await test("study 2026-10-16: a slide thumbnail shows every row of a table that grew to hold them", async () => {
        const { page } = await openEditor(context);
        const id = await page.evaluate(() => {
            addSlide();
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            const data = normalizeTableData(el.tableData);
            data.cells[2][0].text = "A long line of text that wraps over several lines in this narrow column of the table";
            updateElementState(el.id, { tableData: data });
            renderSlidesFromState();
            return el.id;
        });
        await page.waitForTimeout(1200);
        const sizes = await page.evaluate(id => {
            const stored = parseFloat(state.slides[currentSlideIndex].elements.find(e => e.id === id).height);
            // Thumbnail copies carry no id: the table of this slide's card.
            const card = document.querySelectorAll("#slide-previews .slide-preview-card")[currentSlideIndex];
            const thumb = card?.querySelector('.canvas-element[data-type="table"]');
            return { stored, thumb: parseFloat(thumb?.style.height) };
        }, id);
        assert(Math.abs(sizes.stored - sizes.thumb) <= 1, `thumbnail table height: ${JSON.stringify(sizes)}`);
        await page.close();
    });

    await test("study 2026-10-16: the curve-fit plugin fits a dose-response curve as SciPy does and draws it on a log axis", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const id = await pageAwait(page, () => insertPluginElement("curve-fit", null, { ask: false }));
        const out = await pluginSvgQuery(page, id, `
            return {
                curves: svg.querySelectorAll("path.fit-curve").length,
                points: svg.querySelectorAll("circle").length,
                legend: [...svg.querySelectorAll("text.fit-legend")].map(t => t.textContent),
                ticks: [...svg.querySelectorAll("text")].map(t => t.textContent).filter(t => ["0.01", "0.1", "1", "10"].includes(t)),
            };`);
        // SciPy 1.18 curve_fit on the example's Drug A: log EC50 −0.149273 (EC50 0.709), Hill 1.06022.
        assert(out.curves === 2 && out.points === 16, `drawing: ${JSON.stringify(out)}`);
        // The EC50 carries the x axis unit (µM here).
        assert(/^Drug A: EC50 0\.709( µM)? \(/.test(out.legend[0]) && /Hill 1\.06/.test(out.legend[0]), `fitted values: ${JSON.stringify(out.legend)}`);
        assert(out.ticks.length === 4, `log axis ticks: ${JSON.stringify(out.ticks)}`);
        // A straight line on its own data; a dose of 0 cannot go on the log axis of a dose-response fit.
        await pageAwait(page, id => SlideForgePlugins.update(id, { model: "linear", data: "x,y\n0,1.1\n1,3.4\n2,5.6\n3,8.2\n4,10.1" }), id);
        const status = await page.evaluate(id => getSlidePlugin("curve-fit").status(state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData), id);
        assert(/^y: slope 2\.28 /.test(status), `linear fit: ${status}`);
        await pageAwait(page, id => SlideForgePlugins.update(id, { model: "dose-response" }), id);
        const error = await page.evaluate(id => getPluginElementError(id), id);
        assert(/doses above 0/.test(error), `dose of 0: ${error}`);
        await page.close();
    });

    await test("study 2026-10-16b: a table's text settings say which cell they change and can go back to the whole table; Escape leaves a panel field", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); addSlide(); addElement("table"); });
        const id = await page.evaluate(() => state.slides[currentSlideIndex].elements.find(e => e.type === "table").id);
        const point = await page.evaluate(id => { const n = [...document.querySelectorAll(`[id="${id}"]`)].find(x => !x.closest("#slide-previews")); const r = n.querySelectorAll("tr")[1].querySelectorAll("td")[1].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, id);
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(300);
        await page.evaluate(() => document.querySelector('.properties-tab[data-properties-tab="content"]')?.click());
        await page.waitForFunction(() => typeof document.getElementById("prop-table-col-width")?.onchange !== "undefined");
        await page.locator("#prop-table-col-width").fill("200");
        await page.locator("#prop-table-col-width").press("Enter");
        await page.locator("#prop-table-col-width").press("Escape");
        const left = await page.evaluate(() => document.activeElement?.id || "");
        assert(left !== "prop-table-col-width", "Escape did not leave the panel field");
        await page.evaluate(() => document.querySelector('.properties-tab[data-properties-tab="style"]')?.click());
        await page.waitForTimeout(300);
        const scope = await page.evaluate(() => document.querySelector(".table-text-scope")?.textContent || "");
        assert(/Only cell R2 C2/.test(scope) && /Whole table/.test(scope), `scope shown: ${scope}`);
        await page.click("#prop-table-text-whole");
        await page.waitForTimeout(300);
        const after = await page.evaluate(id => ({ selection: state.slides[currentSlideIndex].elements.find(e => e.id === id).tableData.selection, scope: document.querySelector(".table-text-scope")?.textContent || "" }), id);
        assert(after.selection === null && /^Whole table$/.test(after.scope.trim()), `after Whole table: ${JSON.stringify(after)}`);
        await page.close();
    });

    await test("study 2026-10-16b: a title shrunk below 28 pt says so and can keep its size by growing the box", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => setPropertiesPanelVisible(true, { persist: false }));
        const ids = await newContentSlide(page);
        await page.evaluate(id => {
            const title = state.slides[currentSlideIndex].elements.find(e => e.id === id);
            title.content = "Caffeine induces CYP1A2 and XDH and suppresses ADORA2A expression in human liver tissue";
            delete title.textDocument;
            renderSlidesFromState();
            selectElement(id, "replace");
        }, ids.title);
        await page.waitForTimeout(500);
        await page.evaluate(() => { buildPropertiesPanel(); document.querySelector('.properties-tab[data-properties-tab="content"]')?.click(); });
        await page.waitForTimeout(200);
        const note = await page.evaluate(() => document.getElementById("prop-text-autofit-note")?.textContent || "");
        assert(/Shrunk to \d+ pt to fit \(set: 30 pt\), small for a slide title/.test(note), `note: ${note}`);
        await page.click("#prop-text-autofit-grow");
        await page.waitForTimeout(400);
        const el = await page.evaluate(id => { const e = state.slides[currentSlideIndex].elements.find(x => x.id === id); const n = document.getElementById(id).querySelector(".text-element-content"); return { mode: e.textFitMode, shown: parseFloat(getComputedStyle(n).fontSize) }; }, ids.title);
        assert(el.mode === "autoHeight" && el.shown === 40, `after growing the box: ${JSON.stringify(el)}`);
        await page.close();
    });

    await test("study 2026-10-16b: loaded data names the axes of a curve fit and a survival curve while the labels are still the example's", async () => {
        const { page } = await openFreshEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const fit = await pageAwait(page, () => insertPluginElement("curve-fit", null, { ask: false }));
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Dose (mg),Clearance (L/h)\n10,1.2\n30,2.9\n100,6.1\n300,8.8\n1000,9.6" }), fit);
        const labels = await page.evaluate(id => { const d = state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData; return [d.xLabel, d.yLabel]; }, fit);
        assert(labels[0] === "Dose (mg)" && labels[1] === "Clearance (L/h)", `curve fit labels: ${JSON.stringify(labels)}`);
        // A label the user typed stays.
        await pageAwait(page, id => SlideForgePlugins.update(id, { xLabel: "Oral dose (mg)" }), fit);
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Dose (g),Clearance (L/h)\n0.01,1.2\n0.03,2.9\n0.1,6.1\n0.3,8.8\n1,9.6" }), fit);
        const kept = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.xLabel, fit);
        assert(kept === "Oral dose (mg)", `typed label replaced: ${kept}`);
        const km = await pageAwait(page, () => insertPluginElement("kaplan-meier", null, { ask: false }));
        await pageAwait(page, id => SlideForgePlugins.update(id, { data: "Time (months),Event,Group\n6,1,A\n9,1,A\n12,0,A\n10,0,B\n18,1,B\n26,0,B" }), km);
        const kmLabel = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(e => e.id === id).pluginData.xLabel, km);
        assert(kmLabel === "Time (months)", `survival x label: ${kmLabel}`);
        await page.close();
    });

    await test("study 2026-10-16b: flowcharts in the theme's colours, their panel shows the theme font, Web ZIP tables have no scrollbar", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => { setPropertiesPanelVisible(true, { persist: false }); changePresentationTheme("editorial"); addSlide(); openMermaidDialog(); });
        await page.waitForTimeout(1000);
        await page.locator("#mermaid-apply-btn").click();
        await page.waitForTimeout(1000);
        const out = await page.evaluate(() => {
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "mermaid");
            return { line: el.style.lineColor, accent: getPresentationTheme().accentStrong.toLowerCase(), panelFont: document.getElementById("prop-mermaid-font")?.selectedOptions[0]?.textContent || "" };
        });
        assert(out.line === out.accent, `flowchart line colour: ${JSON.stringify(out)}`);
        assert(/^Theme font/.test(out.panelFont), `panel font: ${JSON.stringify(out)}`);
        const css = await page.evaluate(async () => {
            const zip = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
            const files = Object.keys(zip.files);
            const texts = await Promise.all(files.filter(name => /\.(html|css)$/.test(name)).map(name => zip.file(name).async("string")));
            return texts.join("\n").match(/\.table-element-scroll \{[^}]*\}/g) || [];
        });
        // No rule lets the table scroll (a few pixels of difference drew a scrollbar in the viewer).
        assert(css.some(rule => /overflow: hidden/.test(rule)) && !css.some(rule => /overflow(-y)?: (auto|scroll)/.test(rule)), `viewer table CSS: ${JSON.stringify(css)}`);
        await page.close();
    });

    await test("study 2026-10-16b: a pasted table stays on the slide, and the SVG has the theme's top band and the fitted title", async () => {
        const { page } = await openEditor(context);
        // A theme with a top band (Blank has none), whatever deck the earlier tests left open.
        await page.evaluate(() => { if (getPresentationTheme().plainMaster) changePresentationTheme("editorial"); });
        await newContentSlide(page);
        const id = await page.evaluate(() => {
            addElement("table");
            const el = state.slides[currentSlideIndex].elements.find(e => e.type === "table");
            el.y = 417;
            renderSlidesFromState();
            return el.id;
        });
        const first = await page.evaluate(id => { const r = document.querySelector(`.slides [id="${id}"] .table-element-cell`).getBoundingClientRect(); return [r.x + 15, r.y + 15]; }, id);
        await page.mouse.dblclick(first[0], first[1]);
        await page.evaluate(() => {
            const data = new DataTransfer();
            data.setData("text/plain", "Study\tYear\tN\tHR\nA\t2015\t120\t0.82\nB\t2018\t340\t0.67\nC\t2020\t510\t0.91\nThis study\t2026\t220\t0.74\nPooled\t\t1190\t0.79\n");
            document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(800);
        const box = await page.evaluate(id => { const el = state.slides[currentSlideIndex].elements.find(e => e.id === id); return { bottom: el.y + parseFloat(el.height), footer: _currentSlideFooterTop() }; }, id);
        assert(box.bottom <= box.footer, `the table runs past the footer: ${JSON.stringify(box)}`);
        const svg = await page.evaluate(() => {
            const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
            title.content = "Drug B raises clearance in every cohort we followed for over two years, at all three doses";
            delete title.textDocument;
            renderSlidesFromState();
            return new Promise(resolve => setTimeout(() => {
                const node = document.getElementById(title.id).querySelector(".text-element-content");
                const out = window.exportCurrentSlideSceneSVG({ filename: "t.svg" })?.svg || "";
                const doc = new DOMParser().parseFromString(out, "image/svg+xml");
                const sizes = [...doc.querySelectorAll(`[data-node-id="${title.id}"] tspan`)].map(t => parseFloat(t.getAttribute("font-size")));
                const band = [...doc.querySelectorAll("rect")].some(r => Number(r.getAttribute("y")) === 0 && Number(r.getAttribute("height")) <= 10 && Number(r.getAttribute("width")) > 1000);
                resolve({ shown: parseFloat(node.style.fontSize), svg: Math.max(...sizes), band });
            }, 500));
        });
        assert(svg.band, "the SVG has no top band");
        assert(Math.abs(svg.svg - svg.shown) <= 0.5, `title in the SVG at ${svg.svg}px, on the slide at ${svg.shown}px`);
        await page.close();
    });

    await test("study 2026-10-16b: objects come in under the title, not low by the footer; bullet build has its own card", async () => {
        const { page } = await openEditor(context);
        await page.evaluate(() => SlideForgePlugins.ready);
        const ids = await newContentSlide(page);
        await page.evaluate(ids => {
            const slide = state.slides[currentSlideIndex];
            slide.elements.find(e => e.id === ids.title).content = "CYP1A2 makes paraxanthine";
            slide.elements = slide.elements.filter(e => e.id !== ids.body);
            renderSlidesFromState();
        }, ids);
        const rx = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C>>CN1C=NC2=C1C(=O)N(C)C(=O)N2" }, { ask: false }));
        const qr = await pageAwait(page, () => insertPluginElement("qr-code", { text: "https://doi.org/10.1/x" }, { ask: false }));
        const boxes = await page.evaluate(([rx, qr, title]) => {
            const slide = state.slides[currentSlideIndex];
            const pick = id => { const e = slide.elements.find(x => x.id === id); return { x: e.x, y: e.y, w: parseFloat(e.width), h: parseFloat(e.height) }; };
            const t = slide.elements.find(e => e.id === title);
            return { rx: pick(rx), qr: pick(qr), titleBottom: t.y + parseFloat(t.height), footer: _currentSlideFooterTop() };
        }, [rx, qr, ids.title]);
        const middle = (boxes.titleBottom + boxes.footer) / 2;
        assert(Math.abs(boxes.rx.y + boxes.rx.h / 2 - middle) <= 30, `the reaction is not centred under the title: ${JSON.stringify(boxes)}`);
        const overlap = !(boxes.qr.x >= boxes.rx.x + boxes.rx.w || boxes.rx.x >= boxes.qr.x + boxes.qr.w || boxes.qr.y >= boxes.rx.y + boxes.rx.h || boxes.rx.y >= boxes.qr.y + boxes.qr.h);
        assert(!overlap && boxes.qr.y < middle, `the second object is low or on the first: ${JSON.stringify(boxes)}`);
        // Bullet build: its own card, not under the object's animation switch.
        const cards = await page.evaluate(() => {
            addElement("text");
            const el = state.slides[currentSlideIndex].elements.at(-1);
            el.content = "<ul><li>One</li><li>Two</li></ul>";
            delete el.textDocument;
            renderSlidesFromState();
            selectElement(el.id, "replace");
            setPropertiesPanelVisible(true, { persist: false });
            _propertiesPanelActiveTab = "motion";
            buildPropertiesPanel();
            const box = document.getElementById("prop-reveal-bullets");
            const switchCard = document.getElementById("prop-anim-enabled")?.closest(".sf-anim-panel");
            return { box: !!box, own: !!box && !switchCard?.contains(box), title: box?.closest(".sf-anim-panel")?.querySelector(".sf-anim-panel-title")?.textContent };
        });
        assert(cards.box && cards.own && cards.title === "Bullet build", `bullet build card: ${JSON.stringify(cards)}`);
        await page.close();
    });

    if (!FRONTEND_ONLY) {
        // ─── Plugin manager (js/ui/plugin-manager.js, studio/plugins.py) ───────────────────────────────────────
        // Plugin switches are kept by the server: each test puts them back as it found them.
        const setPluginEnabled = (page, id, enabled) =>
            page.evaluate(
                ([id, enabled]) => _apiFetch(`/api/plugins/${id}/`, { method: "POST", body: JSON.stringify({ enabled }) }).then(r => r.ok),
                [id, enabled],
            );

        await test("study 2026-10-16: titles on slides not shown keep their size, after reopening too", async () => {
            const first = await openEditor(context);
            const titles = ["High intake tends to delay liver events, in line with earlier cohorts", "Caffeine induces CYP1A2 and XDH in liver", "Conclusions", "Backup"];
            // The slides this test adds, by id (addSlide puts a slide after the current one, not at the end of the deck).
            const added = await first.page.evaluate(titles => {
                const ids = titles.map(text => {
                    addSlide();
                    const title = state.slides[currentSlideIndex].elements.find(e => e.placeholder === "Click to add title");
                    title.content = text;
                    delete title.textDocument;
                    return state.slides[currentSlideIndex].id;
                });
                renderSlidesFromState();
                switchSlide(0);
                schedulePresentationAutosave?.(0);
                return ids;
            }, titles);
            await first.page.waitForTimeout(1200);
            // Shown size of each added slide's title: on its own slide once shown, and while another slide is shown.
            const sizes = page =>
                page.evaluate(async added => {
                    const out = [];
                    const indexes = added.map(id => state.slides.findIndex(slide => slide.id === id));
                    const shownSize = index => {
                        const el = state.slides[index].elements.find(e => e.placeholder === "Click to add title");
                        const node = [...document.querySelectorAll(`[id="${el.id}"]`)].find(n => !n.closest("#slide-previews"));
                        const host = node.querySelector(".text-element-content");
                    return { stored: parseFloat(el.styles.fontSize), shown: parseFloat(host.style.fontSize) || parseFloat(getComputedStyle(host).fontSize), text: host.textContent.slice(0, 30), box: host.clientHeight, pending: node.dataset.fitPending || "", mode: el.textFitMode };
                    };
                    const hidden = shownSize(indexes[indexes.length - 1]);
                    for (const index of indexes) {
                        switchSlide(index);
                        await new Promise(resolve => setTimeout(resolve, 500));
                        out.push(shownSize(index));
                    }
                    return { hidden, onScreen: out };
                }, added);
            const before = await sizes(first.page);
            await first.page.evaluate(() => saveCurrentProject());
            await first.page.waitForTimeout(800);
            await first.page.close();
            const second = await openEditor(context);
            await second.page.waitForTimeout(1200);
            const after = await sizes(second.page);
            // "Conclusions" and "Backup" fit at their full stored size; the long titles may shrink, but not to the minimum.
            for (const [when, result] of [["before", before], ["after reopening", after]]) {
                assert(result.hidden.shown >= result.hidden.stored - 0.5, `${when}: a title on a slide not shown is drawn at ${result.hidden.shown}px of ${result.hidden.stored}px`);
                const [longOne, , conclusions, backup] = result.onScreen;
                assert(conclusions.shown >= conclusions.stored - 0.5 && backup.shown >= backup.stored - 0.5, `${when}: short titles shrank: ${JSON.stringify(result.onScreen)}`);
                assert(longOne.shown > 20, `${when}: a long title fell to the minimum: ${JSON.stringify(result.onScreen)}`);
            }
            await second.page.close();
        });

        await test("Plugin manager: switching a plugin off unloads it, keeps its objects' pictures, and lasts after reload", async () => {
            const { page, errors } = await openFreshEditor(context);
            try {
                await page.evaluate(() => SlideForgePlugins.ready);
                const id = await pageAwait(page, () => insertPluginElement("smiles", { smiles: "CCO" }, { ask: false }));
                await openPluginManagerDialog(page);
                await page.waitForSelector('[data-plugin-row="smiles"]');
                const usage = await page.locator('[data-plugin-row="smiles"]').textContent();
                assert(/used once/i.test(usage), `usage not shown: ${usage}`);
                await page.locator('[data-plugin-toggle="smiles"]').click({ force: true });
                await page.waitForFunction(() => !SlideForgePlugins.get("smiles"));
                const after = await page.evaluate(id => ({
                    button: SlideForgePlugins.list().some(plugin => plugin.id === "smiles"),
                    command: COMMANDS.some(cmd => cmd.id === "add-plugin-smiles"),
                    shown: [...document.querySelectorAll(`[id="${id}"]`)].find(n => !n.closest("#slide-previews"))?.querySelector("img")?.getAttribute("src") || "",
                }), id);
                assert(!after.button && !after.command, `insert controls stayed: ${JSON.stringify(after)}`);
                assert(/^data:image\/svg\+xml/.test(after.shown), "the object lost its picture when its plugin was switched off");
                await page.keyboard.press("Escape");
                await page.evaluate(id => {
                    selectElement(id);
                    setPropertiesPanelVisible(true);
                    buildPropertiesPanel();
                }, id);
                assert(/switched off/i.test(await page.locator("#properties-content").textContent()), "panel does not say the plugin is off");
                await page.reload({ waitUntil: "networkidle" });
                await page.waitForFunction(() => typeof SlideForgePlugins !== "undefined");
                await page.evaluate(() => SlideForgePlugins.ready);
                assert(!(await page.evaluate(() => Boolean(SlideForgePlugins.get("smiles")))), "smiles came back on after reload");
                // Back on from the dialog: loaded again without a reload.
                await openPluginManagerDialog(page);
                await page.locator('[data-plugin-toggle="smiles"]').click({ force: true });
                await page.waitForFunction(() => Boolean(SlideForgePlugins.get("smiles")) && COMMANDS.some(cmd => cmd.id === "add-plugin-smiles"));
                assert(!errors.length, `page errors: ${errors.join("; ")}`);
            } finally {
                await setPluginEnabled(page, "smiles", true);
                await page.close();
            }
        });

        await test("Plugin manager: a plugin installed from a .zip works at once, and Remove deletes it after a second click", async () => {
            const { page, errors } = await openFreshEditor(context);
            const JSZip = require("jszip");
            const zip = new JSZip();
            zip.file("qa-badge/plugin.json", JSON.stringify({ name: "QA Badge", version: "0.1", description: "Test plugin" }));
            zip.file(
                "qa-badge/plugin.js",
                `SlideForgePlugins.register({ id: "qa-badge", name: "QA Badge", icon: "fa-solid fa-certificate",
                    defaultData: { text: "QA" }, fields: [{ key: "text", label: "Text", type: "text", primary: true }],
                    render: data => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><rect width="80" height="40" rx="20" fill="#0f766e"/><text x="40" y="27" font-size="18" fill="#fff" text-anchor="middle">' + data.text + '</text></svg>' });`,
            );
            const buffer = await zip.generateAsync({ type: "nodebuffer" });
            try {
                await page.evaluate(() => SlideForgePlugins.ready);
                await openPluginManagerDialog(page);
                await page.waitForSelector(".plugin-row");
                await page.setInputFiles("#plugin-manager-file", { name: "qa-badge.zip", mimeType: "application/zip", buffer });
                await page.waitForSelector('[data-plugin-row="qa-badge"]');
                await page.waitForFunction(() => Boolean(SlideForgePlugins.get("qa-badge")));
                const status = await page.locator("#plugin-manager-modal .share-success").textContent();
                assert(/installed/i.test(status), `no install message: ${status}`);
                await page.keyboard.press("Escape");
                await insertFromPluginMenu(page, "qa-badge");
                await page.fill(".sf-prompt__field", "Hi");
                await page.click(".sf-prompt__btn--primary");
                await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(e => e.pluginId === "qa-badge" && e.pluginPreview));
                // Remove asks first, then deletes and unloads.
                await openPluginManagerDialog(page);
                await page.click('[data-plugin-row="qa-badge"] [data-plugin-action="remove"]');
                assert(await page.locator('[data-plugin-row="qa-badge"]').count(), "removed on the first click");
                await page.click('[data-plugin-row="qa-badge"] [data-plugin-action="remove"]');
                await page.waitForFunction(() => !document.querySelector('[data-plugin-row="qa-badge"] .plugin-badge--user'));
                await page.waitForFunction(() => !SlideForgePlugins.get("qa-badge") && !COMMANDS.some(cmd => cmd.id === "add-plugin-qa-badge"));
                const missing = await page.locator("#plugin-manager-modal").textContent();
                assert(/not installed/i.test(missing), "the deck's objects from the removed plugin are not listed as missing");
                const listing = await page.evaluate(() => _apiFetch("/api/plugins/").then(r => r.json()));
                assert(!listing.plugins.some(p => p.id === "qa-badge"), "still installed on the server");
                assert(!errors.length, `page errors: ${errors.join("; ")}`);
            } finally {
                await page.evaluate(() => _apiFetch("/api/plugins/qa-badge/", { method: "DELETE" })).catch(() => {});
                await page.close();
            }
        });

        await test("Audit 2026-10-15: renaming a presentation alone is saved", async () => {
            const { page } = await openFreshEditor(context);
            // Every save finished first: a save still pending from creating the deck carried the new title along.
            await page.waitForTimeout(1500);
            await page.evaluate(() => autosavePresentationNow().catch(() => {}));
            await page.waitForFunction(() => /All changes saved/.test(document.getElementById("project-save-hint")?.textContent || ""));
            await page.waitForTimeout(1500);
            const id = await page.evaluate(() => currentPresentationId);
            const name = `Renamed ${Date.now()}`;
            await page.click("#project-title-input");
            await page.keyboard.press("Control+A");
            await page.keyboard.type(name);
            // Leave the field with Enter: a click on the slide starts other saves that hid the bug.
            await page.keyboard.press("Enter");
            await page.waitForTimeout(2200);
            const stored = await page.evaluate(id => _apiFetch(`/api/presentations/${id}/`).then(r => r.json()), id);
            assert(stored.title === name, `server title "${stored.title}", toolbar "${name}"`);
            assert(/saved/i.test(await page.evaluate(() => document.getElementById("project-save-hint")?.textContent || "")), "the toolbar still says the title is being edited");
            await page.close();
        });

        await test("review: importing a SlideHelix JSON adds one project, named apart from a deck with the same name", async () => {
            const { page } = await openEditor(context);
            const fs = require("fs");
            const os = require("os");
            const path = require("path");
            const name = `Review import ${Date.now()}`;
            const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sf-json-")), `${name}.json`);
            const before = await page.evaluate(async name => {
                setCurrentPresentationTitle(name);
                addSlide();
                // A saved deck with that name (a fresh browser has no project record yet).
                if (!currentPresentationId) await createPresentationRecord();
                await autosavePresentationNow();
                const projects = await listSavedProjects();
                return { ids: projects.map(p => p.id), listed: projects.some(p => p.title === name), state: JSON.parse(JSON.stringify(getPersistableState())) };
            }, name);
            assert(before.listed, "setup: the original deck was not saved");
            fs.writeFileSync(file, JSON.stringify({ ...before.state, title: name }));
            const chooser = page.waitForEvent("filechooser");
            await page.evaluate(() => importPresentationJson());
            await (await chooser).setFiles(file);
            await page.waitForFunction(name => currentPresentationTitle.startsWith(name) && currentPresentationTitle !== name, name, { timeout: 15000 });
            await page.waitForTimeout(1500);
            const after = await page.evaluate(async () => (await listSavedProjects()).map(p => ({ id: p.id, title: p.title })));
            const added = after.filter(p => !before.ids.includes(p.id));
            assert(added.length === 1, `projects added by one import: ${JSON.stringify(added)}`);
            assert(added[0].title === `${name} (imported)`, `imported deck named ${JSON.stringify(added[0].title)}`);
            await page.close();
        });

        await test("importing a PowerPoint deck keeps its own design: background, fonts and colours from its master and theme", async () => {
            const { page, errors } = await openEditor(context);
            // pageAwait: a long awaited evaluate (the import) was now and then dropped with "Execution context was destroyed".
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const ph = (id, type, xfrm = "") => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="p${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr>`;
                const xfrm = (x, y, w, h) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
                // Theme: navy dk2, orange accent, Georgia headings, Verdana body; background style 2 a gradient of phClr.
                const theme = `<a:theme ${A} name="Pilot"><a:themeElements><a:clrScheme name="Pilot"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="14213D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="E4572E"/></a:accent1></a:clrScheme><a:fontScheme name="Pilot"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme><a:fmtScheme name="Pilot"><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
                // Master: navy background (bg2 → dk2 by its colour map), white text (tx1 → lt1), titles 44 pt in the accent.
                const master = `<p:sldMaster ${ns}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${ph(2, "title", xfrm(457200, 274638, 8229600, 1143000))}</p:sp>${ph(3, "body", xfrm(457200, 1600200, 8229600, 4525963))}</p:sp></p:spTree></p:cSld><p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="3200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
                const layout = bg => `<p:sldLayout ${ns}><p:cSld>${bg}<p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`;
                const slide = (title, body) => `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${ph(2, "title")}<p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>${ph(3, "body")}<p:txBody><a:bodyPr/><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", slide("Caffeine metabolism", "A pilot cohort"));
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]));
                zip.file("ppt/slides/slide2.xml", slide("Background", "Cleared by CYP1A2"));
                zip.file("ppt/slides/_rels/slide2.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]));
                zip.file("ppt/slideLayouts/slideLayout1.xml", layout(""));
                zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                // Layout 2: its own background, the theme's gradient style in the accent.
                zip.file("ppt/slideLayouts/slideLayout2.xml", layout(`<p:bg><p:bgRef idx="1002"><a:schemeClr val="accent1"/></p:bgRef></p:bg>`));
                zip.file("ppt/slideLayouts/_rels/slideLayout2.xml.rels", rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                zip.file("ppt/slideMasters/slideMaster1.xml", master);
                zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rId1", "theme", "../theme/theme1.xml"]]));
                zip.file("ppt/theme/theme1.xml", theme);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Themed deck.pptx"));
                const pick = slide => {
                    const background = slide.elements.find(e => e.importedBackground);
                    const texts = slide.elements.filter(e => e.type === "text");
                    return { background: background?.styles.background || background?.styles.backgroundColor, texts: texts.map(t => ({ color: t.styles.color, font: t.styles.fontFamily, size: t.styles.fontSize })) };
                };
                const imported = state.slides.map(pick);
                // The background rectangle is drawn as the slide's background: a click on an empty part of the
                // slide does not pick it up (it was selected and dragged like a shape).
                setCurrentSlideIndex(0);
                renderSlidesFromState();
                const backgroundId = state.slides[0].elements.find(e => e.importedBackground)?.id;
                const backgroundNode = backgroundId && document.querySelector(`[data-id="${backgroundId}"]`);
                const clickable = !backgroundNode || getComputedStyle(backgroundNode).pointerEvents !== "none" || !backgroundNode.classList.contains("preset-background-element");
                // A slide added after an imported one keeps the deck's look.
                setCurrentSlideIndex(0);
                addSlide();
                const added = state.slides[1];
                return { imported, clickable, added: { background: added.elements.find(e => e.importedBackground)?.styles.backgroundColor, title: added.elements.find(e => e.placeholder === "Click to add title")?.styles } };
            });
            const [first, second] = out.imported;
            assert(first.background === "#14213d", `master background: ${JSON.stringify(first)}`);
            assert(out.clickable === false, "the imported background can be clicked and moved like a shape");
            assert(/^"Georgia"/.test(first.texts[0].font) && first.texts[0].color === "#e4572e" && parseFloat(first.texts[0].size) > 50, `title from the master: ${JSON.stringify(first.texts[0])}`);
            assert(/^"Verdana"/.test(first.texts[1].font) && first.texts[1].color === "#ffffff", `body from the master: ${JSON.stringify(first.texts[1])}`);
            // shade 50% of #e4572e in linear light, as PowerPoint shades (on sRGB values it was #722b17, far too dark).
            assert(/^linear-gradient\(180deg, #e4572e 0%, #a73e(1e|1f) 100%\)$/.test(second.background || ""), `layout background: ${JSON.stringify(second)}`);
            assert(out.added.background === "#14213d" && /Georgia/.test(out.added.title?.fontFamily || "") && out.added.title?.color === "#e4572e", `a new slide: ${JSON.stringify(out.added)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: a title bar filled on the master, an empty title bar and an SVG-only picture come across", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const xfrm = (x, y, w, h) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
                const title = (spPr, body = "") => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${spPr}</p:spPr>${body}</p:sp>`;
                // The master's title placeholder is a blue bar; the layout's and the slides' say nothing about its fill.
                const master = `<p:sldMaster ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${title(`${xfrm(0, 0, 12192000, 907525)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="3333CC"/></a:solidFill>`)}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3600"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`;
                const layout = `<p:sldLayout ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${title("")}</p:spTree></p:cSld></p:sldLayout>`;
                const svgPic = `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Graphic 4"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId2"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(1000000, 2000000, 3000000, 2000000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
                const slide = shapes => `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", slide(title("", `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Multidimensional spectroscopy</a:t></a:r></a:p></p:txBody>`)));
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]));
                // Slide 2: the title bar with no words, and a graph stored only as SVG (no PNG copy).
                zip.file("ppt/slides/slide2.xml", slide(title("") + svgPic));
                zip.file("ppt/slides/_rels/slide2.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "image", "../media/image1.svg"]]));
                zip.file("ppt/media/image1.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20" fill="#e4572e"/></svg>`);
                zip.file("ppt/slideLayouts/slideLayout1.xml", layout);
                zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                zip.file("ppt/slideMasters/slideMaster1.xml", master);
                zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rId1", "theme", "../theme/theme1.xml"]]));
                zip.file("ppt/theme/theme1.xml", `<a:theme ${A} name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F1F1F"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="3333CC"/></a:accent1></a:clrScheme><a:fontScheme name="T"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Title bars.pptx"));
                const [first, second] = state.slides;
                const heading = first.elements.find(e => e.type === "text" && /Multidimensional/.test(e.content || ""));
                const bar = second.elements.find(e => e.type === "shape" && !e.importedFrom && e.y === 0);
                const picture = second.elements.find(e => e.type === "image");
                return { heading: heading && { fill: heading.styles.backgroundColor, color: heading.styles.color }, bar: bar && { fill: bar.styles.backgroundColor, width: parseFloat(bar.width) }, picture: picture && String(picture.content).slice(0, 40) };
            });
            assert(/^#3333cc$/i.test(out.heading?.fill || ""), `the title takes the master's blue bar: ${JSON.stringify(out.heading)}`);
            assert(/^#3333cc$/i.test(out.bar?.fill || "") && out.bar.width > 900, `an empty title keeps its bar: ${JSON.stringify(out.bar)}`);
            assert(out.picture, "the SVG-only picture came in");
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: text boxes with equations come in as text and equations, not as their pictures", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const r = (text, rPr = '<a:rPr lang="en-US" i="1"><a:latin typeface="Cambria Math"/></a:rPr>', mPr = "") => `<m:r>${mPr}${rPr}<m:t>${text}</m:t></m:r>`;
                const frac = (num, den) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
                const sub = (base, script) => `<m:sSub><m:e>${base}</m:e><m:sub>${script}</m:sub></m:sSub>`;
                // A box as PowerPoint keeps it: text with equations, and the picture of it older readers show.
                const box = (id, y, paragraphs, extraSpPr = "") => `<mc:AlternateContent><mc:Choice Requires="a14"><p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="${y}"/><a:ext cx="6000000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${extraSpPr}</p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs}</p:txBody></p:sp></mc:Choice><mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="${y}"/><a:ext cx="6000000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-IN"><a:noFill/></a:rPr><a:t> </a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback></mc:AlternateContent>`;
                const words = text => `<a:r><a:rPr lang="en-US" sz="2400"/><a:t>${text}</a:t></a:r>`;
                // 1. Words with plain mathematics: "Heating for 5 ns", a bold vector R_i (𝑹 is bold italic).
                const plain = box(2, 500000, `<a:p>${words("Heating for ")}<a14:m><m:oMath>${r("5 ns", '<a:rPr lang="en-US"><a:latin typeface="Cambria Math"/></a:rPr>', '<m:rPr><m:sty m:val="p"/></m:rPr>')}</m:oMath></a14:m>${words(" then ")}<a14:m><m:oMath>${sub(r("𝑹"), r("𝑖"))}${r("=")}${r("0")}</m:oMath></a14:m></a:p>`);
                // 2. Only an equation, displayed, framed, one term green: K_D = [E][L] / k_on.
                const green = '<a:rPr lang="en-US" i="1"><a:solidFill><a:srgbClr val="00B050"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr>';
                const display = box(3, 1500000, `<a:p><a14:m><m:oMathPara><m:oMath>${sub(r("𝐾"), r("𝐷"))}${r("=")}${frac(r("[𝐸][𝐿]"), sub(r("𝑘", green), r("𝑜𝑛", green)))}${r("+")}<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r("𝑗")}</m:sub><m:sup>${r("𝑁")}</m:sup><m:e>${r("𝑥")}</m:e></m:nary></m:oMath></m:oMathPara></a14:m></a:p>`, '<a:ln w="12700"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:ln>');
                // 3. Words and a fraction: the picture stays (the most faithful, until text can hold LaTeX).
                const mixed = box(4, 2500000, `<a:p>${words("Rate ")}<a14:m><m:oMath>${frac(r("1"), r("𝜏"))}</m:oMath></a14:m></a:p>`);
                // 4. An equation set in the line (no oMathPara): text-size fractions.
                const inline = box(5, 3500000, `<a:p><a14:m><m:oMath>${r("𝑦")}${r("=")}${frac(r("1"), r("2"))}</m:oMath></a14:m></a:p>`);
                const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 4;
                const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${plain}${display}${mixed}${inline}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId2", "image", "../media/image1.png"]]));
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/media/image1.png", png);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Equations.pptx"));
                const elements = state.slides[0].elements;
                const text = elements.find(e => e.type === "text" && /Heating/.test(e.content || ""));
                const scratch = document.createElement("div"); scratch.innerHTML = text?.content || "";
                const equations = elements.filter(e => e.type === "equation");
                const frame = elements.find(e => e.type === "shape" && /c00000/i.test(e.styles?.borderColor || ""));
                // The converter on its own: what Office writes, the LaTeX KaTeX draws.
                const doc = new DOMParser().parseFromString(`<root ${ns}>
                    <m:oMath><m:rad><m:deg>${r("3")}</m:deg><m:e>${r("𝑥")}</m:e></m:rad></m:oMath>
                    <m:oMath><m:acc><m:accPr><m:chr m:val="⃗"/></m:accPr><m:e>${r("𝑣")}</m:e></m:acc></m:oMath>
                    <m:oMath><m:func><m:fName>${r("sin", '<a:rPr lang="en-US"/>', '<m:rPr><m:sty m:val="p"/></m:rPr>')}</m:fName><m:e>${r("𝜃")}</m:e></m:func></m:oMath>
                    <m:oMath><m:limLow><m:e>${r("lim", '<a:rPr lang="en-US"/>', '<m:rPr><m:sty m:val="p"/></m:rPr>')}</m:e><m:lim>${r("𝑥→0")}</m:lim></m:limLow></m:oMath>
                    <m:oMath><m:eqArr><m:e>${r("1")}</m:e><m:e>${r("0 (else)")}</m:e></m:eqArr></m:oMath>
                    <m:oMath><m:m><m:mr><m:e>${r("𝑎")}</m:e><m:e>${r("𝑏")}</m:e></m:mr><m:mr><m:e>${r("𝑐")}</m:e><m:e>${r("𝑑")}</m:e></m:mr></m:m></m:oMath>
                    <m:oMath>${r("𝛯")}${r("𝛽")}${r("𝜇")}${r("𝑁")}</m:oMath>
                    <m:oMath><m:sSup><m:e>${r("𝐺")}</m:e><m:sup>${r("′")}</m:sup></m:sSup>${r("′")}</m:oMath></root>`, "application/xml");
                const latex = Array.from(doc.documentElement.children).map(math => ommlToLatex(math));
                const drawn = latex.every(l => { try { katex.renderToString(l, { throwOnError: true }); return true; } catch (_e) { return false; } });
                return {
                    words: scratch.textContent.replace(/\s+/g, " "), html: text?.content || "",
                    equations: equations.map(e => e.latexSrc), equationColor: equations[0]?.styles?.color,
                    frame: Boolean(frame), frameBehind: frame && equations[0] ? frame.styles.zIndex < equations[0].styles.zIndex : null,
                    pictures: elements.filter(e => e.type === "image").length, latex, drawn,
                };
            });
            assert(/Heating for 5\s?ns then/.test(out.words) && /<sub>/.test(out.html) && /font-weight: 700|<b>|bold/.test(out.html), `plain mathematics as text: ${JSON.stringify(out.words)} ${out.html}`);
            assert(out.equations.length === 2, `two equation objects: ${JSON.stringify(out.equations)}`);
            const [displayed, inline] = out.equations;
            assert(/\\frac/.test(displayed) && /\\sum/.test(displayed) && /\\textcolor\{#00b050\}/i.test(displayed) && !/^\\textstyle/.test(displayed), `displayed equation: ${displayed}`);
            assert(/^\\textstyle /.test(inline) && /\\frac\{1\}\{2\}/.test(inline), `inline equation at text size: ${inline}`);
            assert(out.frame && out.frameBehind, "the equation box keeps its outline, behind the equation");
            assert(out.pictures === 1, `only the box mixing words and a fraction keeps its picture: ${out.pictures}`);
            const [radical, accent, fn, limit, array, matrix, letters, primes] = out.latex;
            assert(/\{\}'$/.test(primes), `a prime after a superscript is not a second superscript: ${primes}`);
            assert(radical === "\\sqrt[3]{x}" && accent === "\\vec{v}" && /^\\sin /.test(fn) && /^\\lim_\{x\s*\\rightarrow 0\}/.test(limit), JSON.stringify(out.latex));
            assert(/\\begin\{aligned\}&1 \\\\ &0/.test(array) && /\\begin\{matrix\}a & b \\\\ c & d\\end\{matrix\}/.test(matrix), JSON.stringify(out.latex));
            assert(/\\varXi /.test(letters) && /\\mu N/.test(letters) && out.drawn, `letters and spacing: ${letters}; all drawn: ${out.drawn}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: Wingdings arrows in text read as arrows, and an equation's picture is not cut at its box", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                // "Interpolate ", then U+F0E8 marked as a Wingdings symbol (its arrow); then a run all in Wingdings ("à").
                const words = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6000000" cy="900000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"><a:latin typeface="Times New Roman"/></a:rPr><a:t>Interpolate </a:t></a:r><a:r><a:rPr lang="en-US"><a:latin typeface="Times New Roman"/><a:sym typeface="Wingdings"/></a:rPr><a:t></a:t></a:r><a:r><a:rPr lang="en-US"><a:latin typeface="Wingdings"/></a:rPr><a:t>à</a:t></a:r></a:p></p:txBody></p:sp>`;
                // An equation's stand-in: a text box filled with its picture, 4.7% wider than the box.
                const equation = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="TextBox 2"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1000000" y="3000000"/><a:ext cx="6096000" cy="586251"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect r="-4700"/></a:stretch></a:blipFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-IN"><a:noFill/></a:rPr><a:t> </a:t></a:r></a:p></p:txBody></p:sp>`;
                const canvas = document.createElement("canvas");
                canvas.width = 40;
                canvas.height = 4;
                canvas.getContext("2d").fillRect(0, 0, 40, 4);
                const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${words}${equation}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId2", "image", "../media/image1.png"]]));
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/media/image1.png", png);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Symbols.pptx"));
                const slide = state.slides[0];
                const text = slide.elements.find(e => e.type === "text" && /Interpolate/.test(e.content || ""));
                const scratch = document.createElement("div");
                scratch.innerHTML = text?.content || "";
                const picture = slide.elements.find(e => e.type === "image");
                const boxWidth = (6096000 / 12192000) * getPresentationPageSetupConfig().width;
                return { words: scratch.textContent, wingdingsFont: /Wingdings/i.test(text?.content || ""), width: parseFloat(picture?.width), boxWidth, crop: picture?.crop || null };
            });
            assert(out.words.includes("Interpolate ➔➡"), `Wingdings in text: ${JSON.stringify(out)}`);
            assert(!out.wingdingsFont, "the translated run is still set in Wingdings");
            assert(Math.abs(out.width - out.boxWidth * 1.047) < 3, `the equation picture keeps its full width: ${JSON.stringify(out)}`);
            assert(!out.crop || (out.crop.widthPercent || 100) === 100, `the equation picture is not zoomed: ${JSON.stringify(out.crop)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: a shape style's white text beats the deck's default text colour, and a flipped turned text box reads upright", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                // A black bar whose words take the style's light colour (lt1); the deck's default text colour is tx1.
                const bar = `<p:sp><p:nvSpPr><p:cNvPr id="9" name="Rectangle 8"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4136333" cy="586966"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></p:spPr><p:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>\t TDDFT</a:t></a:r></a:p></p:txBody></p:sp>`;
                // A text box turned 180° and flipped vertically: PowerPoint shows it upright.
                const flipped = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="TextBox 2"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="10800000" flipV="1"><a:off x="611434" y="809735"/><a:ext cx="10348296" cy="1631216"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:p><a:r><a:rPr lang="en-US"/><a:t>The key step</a:t></a:r></a:p></p:txBody></p:sp>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${bar}${flipped}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]));
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slideLayouts/slideLayout1.xml", `<p:sldLayout ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`);
                zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                zip.file("ppt/slideMasters/slideMaster1.xml", `<p:sldMaster ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:txStyles><p:otherStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
                zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rId1", "theme", "../theme/theme1.xml"]]));
                zip.file("ppt/theme/theme1.xml", `<a:theme ${A} name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme><a:fontScheme name="T"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Bars.pptx"));
                const elements = state.slides[0].elements;
                const label = elements.find(e => /TDDFT/.test(e.content || "") || /TDDFT/.test(e.shapeText || ""));
                const turned = elements.find(e => /key step/.test(e.content || ""));
                return { labelColor: (label?.shapeTextStyle?.color || label?.styles?.color || "").toLowerCase(), turnedRotation: turned?.rotation || 0 };
            });
            assert(out.labelColor === "#ffffff", `the bar's words take the style's white: ${JSON.stringify(out)}`);
            assert(!out.turnedRotation, `the flipped, turned text box reads upright: ${JSON.stringify(out)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: a slide that cannot be read is left out and named; the others come in", async () => {
            const { page } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const words = text => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="TextBox 1"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="600000"/><a:ext cx="6000000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-GB"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([1, 2, 3].map(n => [`rId${n}`, "slide", `slides/slide${n}.xml`])));
                ["first words", "unreadable", "third words"].forEach((text, i) =>
                    zip.file(`ppt/slides/slide${i + 1}.xml`, `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${words(text)}</p:spTree></p:cSld></p:sld>`));
                const file = async () => new File([await zip.generateAsync({ type: "blob" })], "Partly readable.pptx");
                const texts = () => state.slides.map(slide => slide.elements.map(e => String(e.content || e.shapeText || "")).join(" "));
                const read = _pptxSlideElements;
                const alerts = [];
                const realAlert = window.alert;
                window.alert = message => alerts.push(String(message));
                try {
                    // Every slide failing is still a failed import, said as one.
                    _pptxSlideElements = () => { throw new Error("cannot read this slide"); };
                    await importPptx(await file());
                    const allFailed = alerts.splice(0);
                    // The second slide fails as a slide with something the importer cannot handle would.
                    _pptxSlideElements = (pkg, path, ...rest) => {
                        if (/slide2\.xml$/.test(path)) throw new Error("cannot read this slide");
                        return read(pkg, path, ...rest);
                    };
                    await importPptx(await file());
                    const partly = { texts: texts(), said: [...document.querySelectorAll(".notification")].map(n => n.textContent).join(" | "), alerts: [...alerts] };
                    await autosavePresentationNow(); // the imported deck is left saved for the test after this one
                    return { partly, allFailed };
                } finally {
                    _pptxSlideElements = read;
                    window.alert = realAlert;
                }
            });
            const { partly } = out;
            assert(partly.texts.length === 2 && /first words/.test(partly.texts[0]) && /third words/.test(partly.texts[1]), `the readable slides: ${JSON.stringify(partly)}`);
            assert(!partly.alerts.length && /Slide 2 of the file could not be read/.test(partly.said), `the slide left out is named: ${JSON.stringify(partly)}`);
            assert(out.allFailed.length === 1 && /none of its slides could be read/.test(out.allFailed[0]), `all slides failing: ${JSON.stringify(out.allFailed)}`);
            await page.close();
        });

        await test("PowerPoint import: a moon shape draws as a crescent in its group's fill, and arcs end where PowerPoint's do", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                // A brown group holding a moon (a curved arrow's shaft) that fills like its group; its style says orange.
                const moon = `<p:sp><p:nvSpPr><p:cNvPr id="41" name="Moon 41"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="5060291"><a:off x="4624222" y="4679155"/><a:ext cx="276959" cy="2820491"/></a:xfrm><a:prstGeom prst="moon"><a:avLst/></a:prstGeom><a:grpFill/></p:spPr><p:style><a:lnRef idx="0"><a:srgbClr val="ED7D31"/></a:lnRef><a:fillRef idx="1"><a:srgbClr val="ED7D31"/></a:fillRef><a:effectRef idx="0"><a:srgbClr val="ED7D31"/></a:effectRef><a:fontRef idx="minor"><a:srgbClr val="FFFFFF"/></a:fontRef></p:style></p:sp>`;
                const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="40" name="Group 40"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="3352456" y="5867400"/><a:ext cx="2917210" cy="360480"/><a:chOff x="3352456" y="5867400"/><a:chExt cx="2917210" cy="360480"/></a:xfrm><a:solidFill><a:srgbClr val="8B4513"/></a:solidFill></p:grpSpPr>${moon}</p:grpSp>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${group}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Moon.pptx"));
                const elements = state.slides[0].elements;
                const svg = decodeURIComponent(String(elements[0]?.content || "").replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
                // An arc a third of the way round an ellipse 125 x 187.5 that PowerPoint's crescent formulas send back
                // to the box's corner (100, 300): it ends there with visual angles, 35 px short with parametric ones.
                const st = Math.atan2(-150, -75);
                const sw = Math.atan2(150, -75) - 2 * Math.PI - st;
                const { end } = _pptxArcStep([100, 0], 125, 187.5, st, sw);
                return { count: elements.length, types: elements.map(e => e.type), shapeType: elements[0]?.shapeType || null, brown: /#8b4513/i.test(svg), orange: /#ed7d31/i.test(svg), arcs: (svg.match(/ A /g) || []).length, rotation: elements[0]?.rotation || 0, end: end.map(v => Math.round(v * 10) / 10) };
            });
            // Two arcs in PowerPoint's definition; the shape evaluator may split an arc into pieces under 180°.
            assert(out.count === 1 && !out.shapeType && out.arcs >= 2, `the moon is drawn as a crescent (arcs), not a rectangle: ${JSON.stringify(out)}`);
            assert(out.brown && !out.orange, `it takes its group's brown, not its style's orange: ${JSON.stringify(out)}`);
            assert(Math.round(out.rotation) === 84, `it keeps its turn: ${JSON.stringify(out)}`);
            assert(out.end[0] === 100 && out.end[1] === 300, `the arc ends at the corner: ${JSON.stringify(out.end)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Fonts card: a report closes by itself, a deck's card goes with the deck, and none shows over a slide show", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(async () => {
                const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
                // "Fonts added": gone after a few seconds on its own.
                _sfFontsShow({ icon: "fa-circle-check", title: "Fonts added", text: "Added Aptos.", autoClose: true });
                const reportShown = Boolean(document.getElementById("sf-fonts-card"));
                await wait(SF_FONTS_REPORT_MS + 1500);
                const reportGone = !document.getElementById("sf-fonts-card");
                // A deck's missing-fonts card: hidden during a show, gone when the start screen opens.
                _sfFontsShow({ icon: "fa-font", title: "A font is missing", text: "This presentation uses Aptos.", buttons: ['<button type="button" class="sf-update__btn" data-fonts="later">Not now</button>'] });
                document.body.classList.add("play-mode-active");
                const hiddenInShow = getComputedStyle(document.getElementById("sf-fonts-card")).display === "none";
                document.body.classList.remove("play-mode-active");
                await wait(1500);
                const keptInDeck = Boolean(document.getElementById("sf-fonts-card"));
                // Another deck opened: the card about the first one goes. (openEditor turns the start screen off;
                // its open class is what the card watches for.)
                const openDeck = currentPresentationId;
                currentPresentationId = "another-deck";
                await wait(1500);
                const goneWithAnotherDeck = !document.getElementById("sf-fonts-card");
                currentPresentationId = openDeck;
                _sfFontsShow({ icon: "fa-font", title: "A font is missing", text: "This presentation uses Aptos." });
                document.body.classList.add("start-screen-open");
                await wait(1500);
                const goneOnStartScreen = !document.getElementById("sf-fonts-card");
                document.body.classList.remove("start-screen-open");
                return { reportShown, reportGone, hiddenInShow, keptInDeck, goneWithAnotherDeck, goneOnStartScreen };
            });
            Object.entries(out).forEach(([check, ok]) => assert(ok, `${check}: ${JSON.stringify(out)}`));
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: mirrored groups, vertical text, (a)/(i) numbering and links to slides come across", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const xfrm = (x, y, w, h, extra = "") => `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
                // A group mirrored left to right holding a picture at its left: it shows at the group's right, mirrored.
                const pic = `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture 4"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(0, 0, 1219200, 1219200)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
                const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="Group 3"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${xfrm(0, 0, 4876800, 1219200, ' flipH="1"').replace("</a:xfrm>", '<a:chOff x="0" y="0"/><a:chExt cx="4876800" cy="1219200"/></a:xfrm>')}</p:grpSpPr>${pic}</p:grpSp>`;
                const label = `<p:sp><p:nvSpPr><p:cNvPr id="6" name="Embeding"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(6096000, 1828800, 457200, 2743200)}</p:spPr><p:txBody><a:bodyPr vert="vert270"/><a:p><a:r><a:rPr lang="en-US"/><a:t>Embeding</a:t></a:r></a:p></p:txBody></p:sp>`;
                const item = (text, lvl, type) => `<a:p><a:pPr marL="${342900 + lvl * 457200}" lvl="${lvl}" indent="-342900"><a:buFont typeface="+mj-lt"/><a:buAutoNum type="${type}"/></a:pPr><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p>`;
                const list = `<p:sp><p:nvSpPr><p:cNvPr id="7" name="List"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(457200, 3200400, 5486400, 2286000)}</p:spPr><p:txBody><a:bodyPr/>${item("Structure of Host cage", 0, "alphaLcParenBoth")}${item("Guest", 1, "romanLcParenBoth")}${item("Second guest", 1, "romanLcParenBoth")}${item("Dynamics", 0, "alphaLcParenBoth")}</p:txBody></p:sp>`;
                const links = `<p:sp><p:nvSpPr><p:cNvPr id="8" name="Links"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(457200, 5600000, 5486400, 457200)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rId3" action="ppaction://hlinksldjump"/></a:rPr><a:t>Methods</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> and </a:t></a:r><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/></a:rPr><a:t>next</a:t></a:r></a:p></p:txBody></p:sp>`;
                const canvas = document.createElement("canvas");
                canvas.width = 20;
                canvas.height = 20;
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#ff0000";
                ctx.fillRect(0, 0, 10, 20); // red on the left half
                ctx.fillStyle = "#0000ff";
                ctx.fillRect(10, 0, 10, 20);
                const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${group}${label}${list}${links}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId2", "image", "../media/image1.png"], ["rId3", "slide", "slide2.xml"]]));
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/media/image1.png", png);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Mirrors.pptx"));
                const [first, second] = state.slides;
                const picture = first.elements.find(e => e.type === "image");
                const pixels = await new Promise(resolve => {
                    const img = new Image();
                    img.onload = () => {
                        const c = document.createElement("canvas");
                        c.width = img.naturalWidth;
                        c.height = img.naturalHeight;
                        const g = c.getContext("2d");
                        g.drawImage(img, 0, 0);
                        resolve({ left: Array.from(g.getImageData(1, Math.floor(c.height / 2), 1, 1).data.slice(0, 3)), right: Array.from(g.getImageData(c.width - 2, Math.floor(c.height / 2), 1, 1).data.slice(0, 3)) });
                    };
                    img.onerror = () => resolve(null);
                    img.src = picture?.content || "";
                });
                const vertical = first.elements.find(e => /Embeding/.test(e.content || ""));
                const listBox = first.elements.find(e => /Host cage/.test(e.content || ""));
                const listText = (() => { const d = document.createElement("div"); d.innerHTML = listBox?.content || ""; return [...d.querySelectorAll("p")].map(p => p.textContent.replace(/ /g, " ").trim()); })();
                const linkBox = first.elements.find(e => /Methods/.test(e.content || ""));
                const hrefs = (() => { const d = document.createElement("div"); d.innerHTML = linkBox?.content || ""; return [...d.querySelectorAll("a")].map(a => a.getAttribute("href")); })();
                const sanitized = (() => { const d = document.createElement("div"); d.innerHTML = sanitizeTextHtml(linkBox?.content || ""); return [...d.querySelectorAll("a")].map(a => [a.getAttribute("href"), a.getAttribute("target")]); })();
                const slideWidth = getPresentationPageSetupConfig().width;
                return { pictureX: picture?.x, pictureW: parseFloat(picture?.width), slideWidth, pixels, vertical: vertical && { rotation: vertical.rotation, w: parseFloat(vertical.width), h: parseFloat(vertical.height) }, listText, hrefs, sanitized, secondId: second.id };
            });
            // The group spans 0..40% of the slide; mirrored, the picture (its left tenth) moves to 30..40%, colours swapped.
            assert(Math.abs(out.pictureX - out.slideWidth * 0.3) < 3, `mirrored group: the picture moves to the group's other side: ${JSON.stringify(out)}`);
            assert(out.pixels && out.pixels.left[2] > 200 && out.pixels.right[0] > 200, `mirrored group: the picture is mirrored: ${JSON.stringify(out.pixels)}`);
            assert(out.vertical && out.vertical.rotation === 270 && out.vertical.w > out.vertical.h, `vert270 text is a turned box along the shape: ${JSON.stringify(out.vertical)}`);
            assert(JSON.stringify(out.listText) === JSON.stringify(["(a) Structure of Host cage", "(i) Guest", "(ii) Second guest", "(b) Dynamics"]), `numbering: ${JSON.stringify(out.listText)}`);
            assert(out.hrefs[0] === `#slide:${out.secondId}` && out.hrefs[1] === "#slide:next", `slide links: ${JSON.stringify(out.hrefs)}`);
            assert(out.sanitized.every(([href, target]) => href && href.startsWith("#slide:") && !target), `slide links survive and stay in the show: ${JSON.stringify(out.sanitized)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: links in table cells and click actions on shapes and groups go to their slides while presenting", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const xfrm = (x, y, w, h) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
                // A contents table: its second cell goes to slide 3.
                const cell = (text, link = "") => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US">${link}</a:rPr><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
                const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(457200, 457200, 6096000, 741680).replace("a:xfrm", "p:xfrm").replace("</a:xfrm>", "</p:xfrm>")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="3048000"/><a:gridCol w="3048000"/></a:tblGrid><a:tr h="370840">${cell("Contents")}${cell("Results", '<a:hlinkClick r:id="rId2" action="ppaction://hlinksldjump"/>')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
                // A button whose whole shape goes to the next slide, and a group whose action goes to slide 3.
                const button = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Next button"><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/></p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(457200, 2286000, 1828800, 914400)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="2E75B6"/></a:solidFill></p:spPr></p:sp>`;
                const inner = `<p:sp><p:nvSpPr><p:cNvPr id="6" name="Inner"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(3657600, 2286000, 914400, 914400)}<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></p:spPr></p:sp>`;
                const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="Group 4"><a:hlinkClick r:id="rId2" action="ppaction://hlinksldjump"/></p:cNvPr><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${xfrm(3657600, 2286000, 914400, 914400).replace("</a:xfrm>", '<a:chOff x="3657600" y="2286000"/><a:chExt cx="914400" cy="914400"/></a:xfrm>')}</p:grpSpPr>${inner}</p:grpSp>`;
                const empty = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"], ["rId3", "slide", "slides/slide3.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${table}${button}${group}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId2", "slide", "slide3.xml"]]));
                zip.file("ppt/slides/slide2.xml", empty);
                zip.file("ppt/slides/slide3.xml", empty);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Contents.pptx"));
                const [first, , third] = state.slides;
                const tableEl = first.elements.find(e => e.type === "table");
                const buttonEl = first.elements.find(e => e.type === "shape" && e.styles?.backgroundColor === "#2e75b6");
                const innerEl = first.elements.find(e => e.type === "shape" && e.styles?.backgroundColor === "#c00000");
                // Saved and loaded again, the links stay; anything else in their place is dropped.
                const reloaded = normalizeStateIds ? JSON.parse(JSON.stringify(state)) : null;
                const cellLinkKept = typeof normalizeTableData === "function" ? normalizeTableData(tableEl.tableData).cells[0][1].link : null;
                const badCell = typeof normalizeTableData === "function" ? normalizeTableData({ ...tableEl.tableData, cells: [[{ text: "x", link: "javascript:alert(1)" }, { text: "y" }]] }).cells[0][0].link : "x";
                setCurrentSlideIndex(0);
                renderSlidesFromState();
                await new Promise(resolve => setTimeout(resolve, 300));
                const buttonNode = [...document.querySelectorAll(`[data-id="${buttonEl?.id}"]`)].find(n => !n.closest("#slide-previews"));
                // Presenting: a click on the shape in the linked group jumps to slide 3 (a plain click would only
                // advance to slide 2).
                const innerNode = [...document.querySelectorAll(`[data-id="${innerEl?.id}"]`)].find(n => !n.closest("#slide-previews"));
                document.body.classList.add("play-mode-active");
                innerNode?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
                const afterClick = currentSlideIndex;
                document.body.classList.remove("play-mode-active");
                return { cell: tableEl?.tableData?.cells?.[0]?.[1]?.link, plainCell: tableEl?.tableData?.cells?.[0]?.[0]?.link || null, button: buttonEl?.clickLink, inner: innerEl?.clickLink, thirdId: third.id, cellLinkKept, badCell: badCell || null, buttonMarked: buttonNode?.dataset.clickLink || null, afterClick, reloaded: Boolean(reloaded) };
            });
            assert(out.cell === `#slide:${out.thirdId}` && !out.plainCell, `table cell link: ${JSON.stringify(out)}`);
            assert(out.button === "#slide:next" && out.buttonMarked === "#slide:next", `shape click action: ${JSON.stringify(out)}`);
            assert(out.inner === `#slide:${out.thirdId}`, `a group's click action is its contents': ${JSON.stringify(out)}`);
            assert(out.cellLinkKept === out.cell && out.badCell === null, `cell links survive loading, unsafe ones do not: ${JSON.stringify(out)}`);
            assert(out.afterClick === 2, `clicking the linked group's shape while presenting goes to slide 3: ${JSON.stringify(out)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Keynote import: a table comes in with its columns, rows, fills, fonts and vertical alignment", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(() => {
                // As the server's Keynote reader returns it (points); scaled by half here.
                const source = {
                    kind: "table", x: 68, y: 502, width: 600, height: 150, columns: [150, 80, 370], rows: [100, 50], headerRows: 0,
                    cells: [
                        [{ text: "2014", fill: "#27c7bd", valign: "middle", align: "center", font: "Arial", size: 48, color: "#ffffff", padding: 7.2 }, { text: "", fill: "#27c7bd" }, { text: "2015", fill: "#f46524", valign: "middle", size: 48, color: "#ffffff" }],
                        [{ text: "Note", bold: true, size: 18 }, { text: "" }, { text: "" }],
                    ],
                };
                const element = _keynoteTableElement(source, 0.5, 3);
                const table = normalizeTableData(element.tableData); // as it is after saving and loading
                const first = table.cells[0][0].styles;
                return { x: element.x, y: element.y, widths: table.colWidths, heights: table.rowHeights, texts: table.cells.map(row => row.map(cell => cell.text)), first, note: table.cells[1][0].styles, padding: table.cellPadding, base: element.tableData.fontSize };
            });
            assert(out.x === 34 && out.y === 251 && JSON.stringify(out.widths) === "[75,40,185]" && JSON.stringify(out.heights) === "[50,25]", `table box: ${JSON.stringify(out)}`);
            assert(JSON.stringify(out.texts) === JSON.stringify([["2014", "", "2015"], ["Note", "", ""]]), `cell texts: ${JSON.stringify(out.texts)}`);
            assert(out.first.backgroundColor === "#27c7bd" && out.first.verticalAlign === "middle" && out.first.textAlign === "center" && out.first.color === "#ffffff" && /Arial/.test(out.first.fontFamily || ""), `first cell: ${JSON.stringify(out.first)}`);
            assert(out.note.fontWeight === "700" && out.note.backgroundColor === "transparent", `bold, unfilled cell: ${JSON.stringify(out.note)}`);
            assert(out.padding === 4, `cell padding: ${out.padding}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Tables: merged cells from PowerPoint and Keynote are drawn as one and kept on save", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                // 3 x 3: "Title" across the first row's three columns; "Side" down the first column of rows 2-3,
                // centred vertically.
                const tc = (text, attrs = "", anchor = "") => `<a:tc${attrs}><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr${anchor}/></a:tc>`;
                const rows = [
                    `<a:tr h="370840">${tc("Title", ' gridSpan="3"')}${tc("", ' hMerge="1"')}${tc("", ' hMerge="1"')}</a:tr>`,
                    `<a:tr h="370840">${tc("Side", ' rowSpan="2"', ' anchor="ctr"')}${tc("b")}${tc("c")}</a:tr>`,
                    `<a:tr h="370840">${tc("", ' vMerge="1"')}${tc("e")}${tc("f")}</a:tr>`,
                ].join("");
                const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="457200"/><a:ext cx="6096000" cy="1112520"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="2032000"/><a:gridCol w="2032000"/><a:gridCol w="2032000"/></a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]]));
                zip.file("ppt/slides/slide1.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${table}</p:spTree></p:cSld></p:sld>`);
                zip.file("ppt/slides/slide2.xml", `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sld>`);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Merged.pptx"));
                const element = state.slides[0].elements.find(e => e.type === "table");
                setCurrentSlideIndex(0);
                renderSlidesFromState();
                await new Promise(resolve => setTimeout(resolve, 300));
                const host = [...document.querySelectorAll(`[data-id="${element.id}"]`)].find(n => !n.closest("#slide-previews"));
                const drawn = [...(host?.querySelectorAll(".table-element-cell") || [])].map(cell => `${cell.dataset.row},${cell.dataset.col}:${cell.colSpan}x${cell.rowSpan}:${cell.style.verticalAlign}`);
                // Loading keeps sound merges and drops broken ones (outside, single-cell, overlapping).
                const cleaned = normalizeTableMerges([{ row: 0, col: 0, rowSpan: 1, colSpan: 9 }, { row: 0, col: 1, rowSpan: 2, colSpan: 1 }, { row: 2, col: 2, rowSpan: 1, colSpan: 1 }, { row: 7, col: 0, rowSpan: 2, colSpan: 2 }], 3, 3);
                // A Keynote table's merges (from the server's reader) come along too.
                const keynote = _keynoteTableElement({ kind: "table", x: 0, y: 0, width: 400, height: 100, columns: [100, 100, 100, 100], rows: [100], cells: [[{ text: "2014" }, {}, { text: "2015" }, {}]], merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }, { row: 0, col: 2, rowSpan: 1, colSpan: 2 }] }, 1, 1);
                return { merges: element.tableData.merges, saved: normalizeTableData(element.tableData).merges, drawn, cleaned, keynote: normalizeTableData(keynote.tableData).merges };
            });
            assert(JSON.stringify(out.merges) === JSON.stringify([{ row: 0, col: 0, rowSpan: 1, colSpan: 3 }, { row: 1, col: 0, rowSpan: 2, colSpan: 1 }]), `PowerPoint merges: ${JSON.stringify(out.merges)}`);
            assert(JSON.stringify(out.saved) === JSON.stringify(out.merges), `merges kept on save: ${JSON.stringify(out.saved)}`);
            assert(JSON.stringify(out.drawn) === JSON.stringify(["0,0:3x1:top", "1,0:1x2:middle", "1,1:1x1:top", "1,2:1x1:top", "2,1:1x1:top", "2,2:1x1:top"]), `drawn cells: ${JSON.stringify(out.drawn)}`);
            assert(JSON.stringify(out.cleaned) === JSON.stringify([{ row: 0, col: 0, rowSpan: 1, colSpan: 3 }]), `broken merges dropped: ${JSON.stringify(out.cleaned)}`);
            assert(out.keynote?.length === 2 && out.keynote[1].col === 2 && out.keynote[1].colSpan === 2, `Keynote merges: ${JSON.stringify(out.keynote)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Importing a SlideHelix deck draws equations given as LaTeX only", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(() => {
                // As a script writes a deck (the research-slides skill): latexSrc, no drawn content.
                const deck = { slides: [{ id: "s1", elements: [
                    { id: "e1", type: "equation", latexSrc: "F(s) = -k_B T \\ln P(s)", content: "" },
                    { id: "e2", type: "equation", latexSrc: "x^2", content: "<span>kept</span>" },
                ] }] };
                renderImportedEquations(deck);
                const [drawn, kept] = deck.slides[0].elements;
                return { drawn: /class="katex/.test(drawn.content), kept: kept.content };
            });
            assert(out.drawn, "a LaTeX-only equation is drawn with KaTeX");
            assert(out.kept === "<span>kept</span>", `an equation already drawn is left as it is: ${out.kept}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Fonts: CMU and a Cambria Math stand-in are bundled; a font file added and a font a PowerPoint file carries are used", async () => {
            const { page, errors } = await openEditor(context);
            const out = await pageAwait(page, async () => {
                const bundled = {};
                for (const family of ["CMU Sans Serif", "CMU Sans Serif Medium", "CMU Serif", "CMU Typewriter Text", "Cambria Math", "Calibri", "Cambria", "Garamond", "Century", "Impact", "Castellar", "Edwardian Script ITC", "Comic Sans MS", "Arial Rounded MT Bold", "Adobe Devanagari"]) bundled[family] = await sfFontAvailable(family);
                // A web export carries only the bundled fonts its slides use (a deck in Calibri: Carlito's files only).
                const savedSlides = state.slides;
                state.slides = [{ id: "font-slide", elements: [{ id: "font-text", type: "text", content: "Words", styles: { fontFamily: '"Calibri", "Carlito", sans-serif' } }] }];
                const exportZip = new JSZip();
                await addDeckFontStylesheetsToZip(exportZip);
                state.slides = savedSlides;
                const exported = Object.keys(exportZip.files).filter(name => !exportZip.files[name].dir);
                const standInCss = await exportZip.file("vendor/fonts/stand-in-fonts.css").async("string");
                bundled["export keeps Calibri only"] = exported.some(name => /stand-ins\/carlito\//.test(name)) && !exported.some(name => /arimo|tinos|eb-garamond|cmu\//.test(name)) && /"Calibri"/.test(standInCss) && !/"Arial"/.test(standInCss);
                const tag = Math.random().toString(36).slice(2, 8);
                const sfnt = new Uint8Array(await (await fetch("vendor/fonts/dejavu/DejaVuSans.ttf")).arrayBuffer());
                // A font file the user adds, named as its own name table says, kept for later sessions.
                const reply = await sfUploadFontFile(new File([sfnt], "DejaVuSans.ttf"), { family: `Added Face ${tag}` });
                const fonts = (await (await fetch("/api/fonts/", { credentials: "same-origin" })).json()).fonts;
                const added = { names: reply.faces[0].names, listed: Boolean(fonts[`Added Face ${tag}`]), available: await sfFontAvailable(`Added Face ${tag}`) };
                // A deck that carries a font (Embedded OpenType, scrambled as PowerPoint can save it).
                const payload = sfnt.map(byte => byte ^ 0x50);
                const header = new Uint8Array(100);
                const view = new DataView(header.buffer);
                view.setUint32(0, header.length + payload.length, true);
                view.setUint32(4, payload.length, true);
                view.setUint32(8, 0x00020001, true);
                view.setUint32(12, 0x10000000, true);
                view.setUint32(28, 400, true);
                view.setUint16(34, 0x504c, true);
                const family = `Carried Face ${tag}`;
                const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const ns = `${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
                const rels = list => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:embeddedFontLst><p:embeddedFont><p:font typeface="${family}"/><p:regular r:id="rId2"/></p:embeddedFont></p:embeddedFontLst></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"], ["rId3", "slide", "slides/slide2.xml"], ["rId2", "font", "fonts/font1.fntdata"]]));
                const slide = words => `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6000000" cy="900000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"><a:latin typeface="${family}"/></a:rPr><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
                zip.file("ppt/slides/slide1.xml", slide("Carried in the file"));
                zip.file("ppt/slides/slide2.xml", slide("Second slide"));
                zip.file("ppt/fonts/font1.fntdata", new Blob([header, payload]));
                const before = await sfFontAvailable(family);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Carried font.pptx"));
                return { bundled, added, carried: { before, after: await sfFontAvailable(family) } };
            });
            Object.entries(out.bundled).forEach(([family, ok]) => assert(ok, `${family} is not available`));
            assert(out.added.listed && out.added.available && out.added.names.includes("DejaVu Sans"), `added font: ${JSON.stringify(out.added)}`);
            assert(!out.carried.before && out.carried.after, `carried font: ${JSON.stringify(out.carried)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("importing a PowerPoint file makes a new project (the open one is untouched) with text, bullets and a table", async () => {
            const { page, errors } = await openEditor(context);
            const outcome = await page.evaluate(async () => {
                await createNewProject();
                const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
                title.content = "Keep this deck";
                delete title.textDocument;
                await autosavePresentationNow();
                const openId = currentPresentationId;
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const sp = (id, x, y, w, h, body) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${body}</p:txBody></p:sp>`;
                const run = (text, attrs = "") => `<a:r><a:rPr ${attrs}/><a:t>${text}</a:t></a:r>`;
                const cell = text => `<a:tc><a:txBody><a:bodyPr/><a:p>${run(text)}</a:p></a:txBody></a:tc>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    ${sp(2, 914400, 457200, 9144000, 914400, `<a:p>${run("Imported title", 'sz="3000" b="1"')}</a:p>`)}
                    ${sp(3, 914400, 1828800, 9144000, 1828800, `<a:p><a:pPr><a:buChar char="•"/></a:pPr>${run("First", 'sz="1800"')}</a:p><a:p><a:pPr lvl="1"><a:buChar char="•"/></a:pPr>${run("Second", 'sz="1800"')}</a:p>`)}
                    <p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="914400" y="4114800"/><a:ext cx="3657600" cy="914400"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid><a:tr h="457200">${cell("A")}${cell("B")}</a:tr><a:tr h="457200">${cell("1")}${cell("2")}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
                </p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
                zip.file("ppt/slides/slide1.xml", slide);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Imported deck.pptx"));
                await autosavePresentationNow().catch(() => {});
                const els = state.slides[0].elements;
                const kept = await (await fetch(`/api/presentations/${openId}/`)).json();
                return {
                    newProject: currentPresentationId !== openId,
                    title: document.getElementById("project-title-input").value,
                    page: state.pageSetup,
                    titleSize: els[0].styles.fontSize,
                    bold: els[0].styles.fontWeight,
                    list: els[1].content,
                    table: els[2].tableData.cells.map(row => row.map(c => c.text).join("")).join("|"),
                    keptTitle: JSON.stringify(kept.state.slides[0].elements).includes("Keep this deck"),
                };
            });
            assert(outcome.newProject && outcome.keptTitle, `the open project was overwritten: ${JSON.stringify(outcome)}`);
            // A deck of that name from an earlier run makes it "Imported deck (imported)" (review fix).
            assert(/^Imported deck( \(imported( \d+)?\))?$/.test(outcome.title) && outcome.page === "talk-16-9", JSON.stringify(outcome));
            assert(outcome.titleSize === "40px" && outcome.bold === "700", `title style: ${JSON.stringify(outcome)}`);
            assert(Array.isArray(outcome.list) && outcome.list[1].level === 1 && outcome.table === "AB|12", JSON.stringify(outcome));
            assert(!errors.length, errors.join("; "));
            await page.close();
        });

        await test("review: PowerPoint shape text comes in centred in its shape and in the shape's text colour", async () => {
            const { page } = await openEditor(context);
            const outcome = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                // An Office-style filled shape: no colour on the runs, text colour from the style's fontRef (lt1).
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Shape"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="7315200" y="1828800"/><a:ext cx="2743200" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E06C2F"/></a:solidFill></p:spPr>
                    <p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="3"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="2"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>
                    <p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:p><a:r><a:rPr sz="1800"/><a:t>Text in shape</a:t></a:r></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>`;
                const theme = `<a:theme ${ns} name="T"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/theme/theme1.xml", theme);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Shape text.pptx"));
                const els = state.slides[0].elements;
                const shape = els.find(e => e.type === "shape");
                const texts = els.filter(e => e.type === "text").length;
                return { text: shape?.shapeText, style: shape?.shapeTextStyle, texts };
            });
            // The words are the shape's own text now (they move with it), centred and in the style's white.
            assert(outcome.text === "Text in shape" && outcome.texts === 0, `shape text: ${JSON.stringify(outcome)}`);
            assert(outcome.style?.verticalAlign === "middle" && outcome.style?.textAlign === "center", `alignment: ${JSON.stringify(outcome.style)}`);
            assert(String(outcome.style?.color).toLowerCase() === "#ffffff", `shape text colour ${outcome.style?.color}, want the style's white`);
            await page.close();
        });

        await test("qa2: PowerPoint import keeps style-filled shapes, lines with arrowheads and links", async () => {
            const { page, errors } = await openEditor(context);
            const outcome = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                // Office's default shape style: the fill and line come from the theme through <p:style>, not spPr.
                const style = `<p:style><a:lnRef idx="2"><a:schemeClr val="accent1"><a:shade val="50000"/></a:schemeClr></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>`;
                const shape = (id, prst, x, y, text = "") => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom></p:spPr>${style}<p:txBody><a:bodyPr anchor="ctr"/><a:p>${text ? `<a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r>` : ""}</a:p></p:txBody></p:sp>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    ${shape(2, "ellipse", 914400, 914400, "Oval")}
                    <p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="4572000" y="914400"/><a:ext cx="1828800" cy="914400"/><a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="914400"/></a:xfrm></p:grpSpPr>${shape(4, "rect", 0, 0)}</p:grpSp>
                    <p:cxnSp><p:nvCxnSpPr><p:cNvPr id="5" name="c"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipV="1"><a:off x="914400" y="2743200"/><a:ext cx="2743200" cy="914400"/></a:xfrm><a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="28575"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>
                    <p:sp><p:nvSpPr><p:cNvPr id="6" name="t"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="4572000"/><a:ext cx="5486400" cy="457200"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>See </a:t></a:r><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rId9"/></a:rPr><a:t>the paper</a:t></a:r></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>`;
                const theme = `<a:theme ${ns} name="T"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/slides/_rels/slide1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/paper" TargetMode="External"/></Relationships>`);
                zip.file("ppt/theme/theme1.xml", theme);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Style fills.pptx"));
                const els = state.slides[0].elements;
                const shapes = els.filter(e => e.type === "shape").map(e => ({ type: e.shapeType, fill: e.styles.backgroundColor, line: e.styles.borderColor, text: e.shapeText || "" }));
                const line = els.find(e => e.type === "connector");
                const abs = line && line.points.map(p => ({ x: line.x + p.x, y: line.y + p.y }));
                const text = els.find(e => e.type === "text");
                const link = document.querySelector(`#${CSS.escape(text?.id || "none")} a[href]`);
                // A click on the link in the editor does not leave the editor.
                const opened = [];
                const realOpen = window.open;
                window.open = (...args) => (opened.push(args[0]), null);
                link?.click();
                const editing = opened.length;
                // While presenting it opens in a new tab.
                document.body.classList.add("play-mode-active");
                link?.click();
                document.body.classList.remove("play-mode-active");
                window.open = realOpen;
                return { shapes, line: line && { start: line.connectorStart, end: line.connectorEnd, color: line.styles.color, abs }, html: text?.content, href: link?.getAttribute("href"), editing, opened, viewer: sanitizeHtml(text?.content || ""), bold: sanitizeHtml("Plain <b>bold</b> end"), url: location.href };
            });
            assert(outcome.shapes.length === 2, `shapes imported: ${JSON.stringify(outcome.shapes)}`);
            const [oval, box] = outcome.shapes;
            assert(oval.type === "circle" && String(oval.fill).toLowerCase() === "#4f81bd" && oval.text === "Oval", `oval: ${JSON.stringify(oval)}`);
            // accent1 shaded 50% in linear light: #385D8A, Office's own outline for default shapes (#28415F on sRGB).
            assert(String(box.fill).toLowerCase() === "#4f81bd" && String(box.line).toLowerCase() === "#385d8a", `grouped box: ${JSON.stringify(box)}`);
            assert(outcome.line, "the connector was dropped");
            assert(outcome.line.start === "none" && outcome.line.end === "triangle" && String(outcome.line.color).toLowerCase() === "#c00000", `connector: ${JSON.stringify(outcome.line)}`);
            // flipV: from the bottom-left corner of its box up to the top-right
            const [a, b] = [outcome.line.abs[0], outcome.line.abs.at(-1)];
            assert(a.x < b.x && a.y > b.y, `connector direction: ${JSON.stringify(outcome.line.abs)}`);
            assert(outcome.href === "https://example.org/paper", `link: ${JSON.stringify(outcome)}`);
            assert(outcome.editing === 0 && !/example\.org/.test(outcome.url), `a click in the editor followed the link: ${JSON.stringify(outcome)}`);
            // The shared viewer keeps the link and opens it in a new tab.
            assert(/<a href="https:\/\/example\.org\/paper" target="_blank" rel="noopener noreferrer">the paper<\/a>/.test(outcome.viewer), `viewer html: ${outcome.viewer}`);
            assert(outcome.bold === "Plain <b>bold</b> end", `the viewer dropped the word after plain text: ${outcome.bold}`);
            assert(JSON.stringify(outcome.opened) === '["https://example.org/paper"]', `presenting, the link opened ${JSON.stringify(outcome.opened)}`);
            assert(!errors.length, errors.join("; "));
            await page.close();
        });

        await test("missing: a PowerPoint chart comes in with every series, their colours, its title and axis titles", async () => {
            const { page } = await openEditor(context);
            const chart = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const cns = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const pts = values => `<c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}`;
                const ser = (name, color, values) => `<c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr><c:cat><c:strRef><c:strCache>${pts(["WT", "K12A"])}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${pts(values)}</c:numCache></c:numRef></c:val></c:ser>`;
                const title = text => `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;
                const chartXml = `<c:chartSpace ${cns}><c:chart>${title("RMSD by mutant")}<c:plotArea><c:barChart>${ser("Run 1", "2563EB", [2.1, 3.4])}${ser("Run 2", "DC2626", [2.3, 3.1])}</c:barChart><c:catAx>${title("Mutant")}</c:catAx><c:valAx>${title("RMSD")}</c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    <p:graphicFrame><p:nvGraphicFramePr/><p:xfrm><a:off x="914400" y="914400"/><a:ext cx="5486400" cy="3657600"/></p:xfrm><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>
                </p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/slides/_rels/slide1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>`);
                zip.file("ppt/charts/chart1.xml", chartXml);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Chart series.pptx"));
                const el = state.slides[0].elements.find(e => e.type === "chart");
                return el && { names: el.chartData.datasets.map(d => d.label), data: el.chartData.datasets.map(d => d.data), colors: el.chartData.datasets.map(d => d.backgroundColor), style: el.chartStyle };
            });
            assert(chart, "no chart imported");
            assert(JSON.stringify(chart.names) === '["Run 1","Run 2"]' && JSON.stringify(chart.data) === "[[2.1,3.4],[2.3,3.1]]", `series: ${JSON.stringify(chart)}`);
            assert(JSON.stringify(chart.colors) === '["#2563EB","#DC2626"]', `series colours: ${JSON.stringify(chart.colors)}`);
            assert(chart.style?.title === "RMSD by mutant" && chart.style.xTitle === "Mutant" && chart.style.yTitle === "RMSD" && chart.style.legend === "bottom", `titles: ${JSON.stringify(chart.style)}`);
            await page.close();
        });

        // Found by comparing a real talk with LibreOffice's rendering of it, slide by slide (2026-11-03).
        await test("PowerPoint import matches the deck: theme gradients, style text colour, slide numbers, table styles, picture effects, text sizes", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const rels = items => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const xfrm = (x, y, w, h) => `<a:xfrm><a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/></a:xfrm>`;
                // A picture: blue left half, white right half (60 x 40).
                const canvas = document.createElement("canvas");
                canvas.width = 60;
                canvas.height = 40;
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, 60, 40);
                ctx.fillStyle = "#1d4ed8";
                ctx.fillRect(0, 0, 30, 40);
                const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                const pic = (id, name, box, geometry, blipExtra = "") => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg">${blipExtra}</a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(...box)}${geometry}</p:spPr></p:pic>`;
                const circlePath = `<a:custGeom><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="50" y="0"/></a:moveTo><a:cubicBezTo><a:pt x="78" y="0"/><a:pt x="100" y="22"/><a:pt x="100" y="50"/></a:cubicBezTo><a:cubicBezTo><a:pt x="100" y="78"/><a:pt x="78" y="100"/><a:pt x="50" y="100"/></a:cubicBezTo><a:cubicBezTo><a:pt x="22" y="100"/><a:pt x="0" y="78"/><a:pt x="0" y="50"/></a:cubicBezTo><a:cubicBezTo><a:pt x="0" y="22"/><a:pt x="22" y="0"/><a:pt x="50" y="0"/></a:cubicBezTo><a:close/></a:path></a:pathLst></a:custGeom>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title bar"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(20, 10, 900, 50)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                        <a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent2"><a:shade val="51000"/><a:satMod val="130000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="accent2"><a:shade val="94000"/><a:satMod val="135000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="16200000" scaled="0"/></a:gradFill></p:spPr>
                        <p:style><a:lnRef idx="0"><a:schemeClr val="accent2"/></a:lnRef><a:fillRef idx="3"><a:schemeClr val="accent2"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent2"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>
                        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>White title </a:t></a:r><a:r><a:rPr sz="2400" b="1"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:rPr><a:t>purple phrase</a:t></a:r></a:p></p:txBody></p:sp>
                    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(20, 80, 400, 200)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
                        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr/><a:t>Default size</a:t></a:r></a:p><a:p><a:endParaRPr sz="3200"/></a:p><a:p><a:r><a:rPr/><a:t>After a 32 pt blank line</a:t></a:r><a:br><a:rPr sz="2800"/></a:br><a:r><a:rPr/><a:t>after a 28 pt break</a:t></a:r></a:p></p:txBody></p:sp>
                    <p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="12"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(900, 700, 100, 40)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp>
                    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${450 * 9525}" y="${80 * 9525}"/><a:ext cx="${400 * 9525}" cy="${90 * 9525}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
                        <a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="${200 * 9525}"/><a:gridCol w="${200 * 9525}"/></a:tblGrid>
                        <a:tr h="${30 * 9525}"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>System</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Time</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>
                        <a:tr h="${30 * 9525}"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>OAME-G1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>4.25 X 10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>-4</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>
                    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
                    ${pic(6, "Grey logo", [450, 200, 60, 40], '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', "<a:grayscl/>")}
                    ${pic(7, "Round photo", [530, 200, 40, 40], '<a:prstGeom prst="flowChartConnector"><a:avLst/></a:prstGeom>')}
                    ${pic(8, "Freeform photo", [590, 200, 40, 40], circlePath)}
                    <p:cxnSp><p:nvCxnSpPr><p:cNvPr id="9" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(450, 300, 200, 0)}<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln><a:tailEnd type="arrow"/></a:ln></p:spPr><p:style><a:lnRef idx="3"><a:schemeClr val="accent6"/></a:lnRef><a:fillRef idx="0"><a:schemeClr val="accent6"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent6"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="tx1"/></a:fontRef></p:style></p:cxnSp>
                </p:spTree></p:cSld></p:sld>`;
                // The master's body style has bullets and its "other" style a small 13.5 pt (a master scaled for 4:3);
                // the presentation's default text style is 18 pt.
                const level = (sz, bullet) => `<a:lvl1pPr marL="0" indent="0">${bullet}<a:defRPr sz="${sz}"/></a:lvl1pPr>`;
                const master = `<p:sldMaster ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
                    <p:txStyles><p:titleStyle>${level(4400, "")}</p:titleStyle><p:bodyStyle>${level(3200, '<a:buChar char="•"/>')}</p:bodyStyle><p:otherStyle>${level(1350, "")}</p:otherStyle></p:txStyles></p:sldMaster>`;
                const theme = `<a:theme ${ns} name="T"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>
                    <a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme>
                    <a:fontScheme name="F"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme>
                    <a:fmtScheme name="F"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
                    <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="${1024 * 9525}" cy="${768 * 9525}"/><p:defaultTextStyle>${level(1800, "")}</p:defaultTextStyle></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"]]));
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rIdL", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rIdImg", "image", "../media/image1.png"]]));
                zip.file("ppt/slideLayouts/slideLayout1.xml", `<p:sldLayout ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`);
                zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rIdM", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                zip.file("ppt/slideMasters/slideMaster1.xml", master);
                zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rIdT", "theme", "../theme/theme1.xml"]]));
                zip.file("ppt/theme/theme1.xml", theme);
                zip.file("ppt/media/image1.png", png);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Fidelity.pptx"));
                const els = state.slides[0].elements;
                const textOf = needle => els.find(e => e.type === "text" && String(e.content).includes(needle));
                const pixels = async (url, points) => {
                    const img = new Image();
                    img.src = url;
                    await img.decode();
                    const c = document.createElement("canvas");
                    c.width = img.naturalWidth;
                    c.height = img.naturalHeight;
                    const g = c.getContext("2d");
                    g.drawImage(img, 0, 0);
                    return points.map(([fx, fy]) => [...g.getImageData(Math.floor(fx * (c.width - 1)), Math.floor(fy * (c.height - 1)), 1, 1).data]);
                };
                const title = textOf("White title");
                const body = textOf("Default size");
                const number = els.find(e => e.type === "text" && /(^|>)1(<|$)/.test(String(e.content)));
                const table = els.find(e => e.type === "table");
                const images = els.filter(e => e.type === "image");
                const [grey, round, freeform] = ["Grey logo", "Round photo", "Freeform photo"].map((_, i) => images[i]);
                const arrow = els.find(e => e.type === "connector" || e.type === "line" || e.type === "arrow" || e.lineEnd || e.arrowEnd || /connector|line/.test(String(e.type)));
                // The colour each phrase is drawn in (the box's colour, or its own span's).
                const drawnColor = (element, needle) => {
                    const host = document.createElement("div");
                    host.style.color = element.styles.color;
                    host.innerHTML = element.content;
                    document.body.appendChild(host);
                    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
                    let found = null;
                    while (walker.nextNode()) if (walker.currentNode.textContent.includes(needle)) found = getComputedStyle(walker.currentNode.parentElement).color;
                    host.remove();
                    return found;
                };
                return {
                    gradient: title?.styles.background || "",
                    titleColor: title && drawnColor(title, "White title"),
                    phraseColor: title && drawnColor(title, "purple phrase"),
                    titleHtml: title?.content,
                    bodySize: body?.styles.fontSize,
                    bodyHtml: body?.content,
                    number: number?.content || null,
                    header: table?.tableData.cells[0][0].styles,
                    band: table?.tableData.cells[1][0].styles.backgroundColor,
                    superscript: table?.tableData.cells[1][1].text,
                    lineHeight: table?.tableData.lineHeight,
                    greyPixels: grey ? await pixels(grey.content, [[0.1, 0.5], [0.9, 0.5]]) : null,
                    roundRadius: round?.styles.borderRadius,
                    freeformPixels: freeform ? await pixels(freeform.content, [[0.02, 0.02], [0.5, 0.5]]) : null,
                    arrow: arrow ? JSON.stringify(arrow).slice(0, 600) : null,
                };
            });
            const rgb = hex => [1, 3, 5].map(i => parseInt(String(hex).slice(i, i + 2), 16));
            // shade 51% + satMod 130% of #C0504D, in linear light as PowerPoint does: a deep red, not near black.
            const stops = [...out.gradient.matchAll(/#[0-9a-f]{6}/gi)].map(m => m[0]);
            assert(stops.length >= 2, `gradient: ${out.gradient}`);
            const [dark] = stops.map(rgb);
            assert(dark[0] >= 140 && dark[0] <= 175 && dark[1] < 70, `the dark stop should be about #9b2d2b..#a83230, got ${stops[0]}`);
            assert(out.titleColor === "rgb(255, 255, 255)", `filled text box: words drawn in ${out.titleColor}, want the style's white`);
            assert(out.phraseColor === "rgb(112, 48, 160)", `the run's own purple: ${out.phraseColor} (${out.titleHtml})`);
            // Text boxes: the presentation's 18 pt (24 px at 1024 wide), not the master's 13.5 pt.
            assert(out.bodySize === "24px", `text box size ${out.bodySize}`);
            assert(/font-size: 42\.67px;">​<\/span><br>/.test(out.bodyHtml || ""), `32 pt blank line lost: ${out.bodyHtml}`);
            assert(/font-size: 37\.33px;">​<\/span><br>/.test(out.bodyHtml || ""), `28 pt line break lost: ${out.bodyHtml}`);
            assert(out.number && !/[••]|ppt-bullet|<li/.test(out.number), `the slide number has a bullet: ${out.number}`);
            assert(String(out.header?.backgroundColor).toLowerCase() === "#9bbb59" && String(out.header?.color).toLowerCase() === "#ffffff" && out.header?.fontWeight === "700", `table header: ${JSON.stringify(out.header)}`);
            assert(/^#[0-9a-f]{6}$/i.test(out.band || "") && String(out.band).toLowerCase() !== "#9bbb59", `banded row: ${out.band}`);
            assert(out.superscript === "4.25 X 10⁻⁴", `superscript: ${out.superscript}`);
            assert(out.lineHeight === 1.2, `table line height ${out.lineHeight}`);
            const [blueSide, whiteSide] = out.greyPixels || [];
            assert(blueSide && blueSide[0] === blueSide[1] && blueSide[1] === blueSide[2] && blueSide[0] < 120 && whiteSide[0] > 240, `greyscale: ${JSON.stringify(out.greyPixels)}`);
            assert(out.roundRadius === "50%", `round photo radius ${out.roundRadius}`);
            assert(out.freeformPixels && out.freeformPixels[0][3] === 0 && out.freeformPixels[1][3] === 255, `freeform outline not cut: ${JSON.stringify(out.freeformPixels)}`);
            assert(out.arrow && /"(strokeWidth|lineWidth|width)":\s*"?4/.test(out.arrow), `the theme's 3 pt arrow (4 px): ${out.arrow}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: EMF pictures, snipped and framed pictures, glow, highlight, WordArt gradient, paragraph spacing, slide number from the master", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const rels = items => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const xfrm = (x, y, w, h) => `<a:xfrm><a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/></a:xfrm>`;
                // A pasted picture saved as EMF: a header, one STRETCHDIBITS holding a 2 x 2 32-bit DIB (left column
                // blue, right column white, the unused fourth byte 0) and the end record.
                const emf = new ArrayBuffer(88 + 136 + 20);
                const v = new DataView(emf);
                v.setUint32(0, 1, true); v.setUint32(4, 88, true); v.setUint32(40, 0x464d4520, true);
                const r = 88;
                v.setUint32(r, 81, true); v.setUint32(r + 4, 136, true);
                [[40, 2], [44, 2], [48, 80], [52, 40], [56, 120], [60, 16], [72, 2], [76, 2]].forEach(([at, value]) => v.setInt32(r + at, value, true));
                v.setUint32(r + 80, 40, true); v.setInt32(r + 84, 2, true); v.setInt32(r + 88, 2, true); v.setUint16(r + 92, 1, true); v.setUint16(r + 94, 32, true);
                for (let row = 0; row < 2; row++) {
                    v.setUint32(r + 120 + row * 8, 0x001d4ed8, true); // blue, B G R then 0
                    v.setUint32(r + 124 + row * 8, 0x00ffffff, true);
                }
                v.setUint32(r + 136, 14, true); v.setUint32(r + 140, 20, true);
                const canvas = document.createElement("canvas");
                canvas.width = 40;
                canvas.height = 40;
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#1d4ed8";
                ctx.fillRect(0, 0, 40, 40);
                const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                const pic = (id, embed, box, spExtra) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${embed}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(...box)}${spExtra}</p:spPr></p:pic>`;
                const textBox = (id, box, body, spExtra = "<a:noFill/>") => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${spExtra}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
                    ${pic(2, "rIdEmf", [20, 20, 100, 100], '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>')}
                    ${pic(3, "rIdPng", [140, 20, 100, 100], '<a:prstGeom prst="snip2SameRect"><a:avLst><a:gd name="adj1" fmla="val 40000"/><a:gd name="adj2" fmla="val 0"/></a:avLst></a:prstGeom>')}
                    ${pic(4, "rIdPng", [260, 20, 100, 100], '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>')}
                    <p:sp><p:nvSpPr><p:cNvPr id="5" name="Curved Left Arrow"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(700, 20, 80, 160)}<a:prstGeom prst="curvedLeftArrow"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></p:spPr></p:sp>
                    ${textBox(6, [380, 20, 200, 40], '<a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>Glowing label</a:t></a:r></a:p>', '<a:solidFill><a:srgbClr val="DDEEFF"/></a:solidFill><a:effectLst><a:glow rad="63500"><a:srgbClr val="4472C4"><a:alpha val="40000"/></a:srgbClr></a:glow></a:effectLst>')}
                    ${textBox(7, [20, 140, 600, 40], '<a:bodyPr/><a:p><a:r><a:rPr sz="2000"><a:highlight><a:srgbClr val="FFFF00"/></a:highlight></a:rPr><a:t>Marked title</a:t></a:r></a:p>')}
                    ${textBox(8, [20, 200, 600, 120], '<a:bodyPr wrap="none" fromWordArt="1"/><a:p><a:r><a:rPr sz="6000"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFE701"/></a:gs><a:gs pos="100000"><a:srgbClr val="FE3E02"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill></a:rPr><a:t>Thank you</a:t></a:r></a:p>')}
                    ${textBox(9, [20, 340, 600, 300], '<a:bodyPr><a:normAutofit lnSpcReduction="10000"/></a:bodyPr><a:lstStyle><a:lvl1pPr><a:spcBef><a:spcPct val="20000"/></a:spcBef></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr sz="2400"/><a:t>Heading line</a:t></a:r></a:p><a:p><a:r><a:rPr sz="1100"/><a:t> </a:t></a:r></a:p><a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr><a:r><a:rPr sz="2400"/><a:t>Spaced body</a:t></a:r></a:p>')}
                    ${textBox(10, [640, 340, 300, 40], '<a:bodyPr><a:normAutofit fontScale="90000"/></a:bodyPr><a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr><a:r><a:rPr sz="3600"/><a:t>Fitted title</a:t></a:r></a:p>')}
                    <p:sp><p:nvSpPr><p:cNvPr id="11" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{1}" type="slidenum"><a:rPr lang="en-US"/><a:t>7</a:t></a:fld></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>`;
                // The layout's slide number is idx 12 with nothing of its own; the master's is idx 4, right-aligned
                // 12 pt grey. PowerPoint matches them by type.
                const layout = `<p:sldLayout ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{1}" type="slidenum"><a:t>‹#›</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`;
                const master = `<p:sldMaster ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" sz="quarter" idx="4"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(700, 720, 300, 40)}</p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1200"><a:solidFill><a:srgbClr val="888888"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:fld id="{1}" type="slidenum"><a:t>‹#›</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld>
                    <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
                    <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
                const theme = `<a:theme ${ns} name="T"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="F"/></a:themeElements></a:theme>`;
                const zip = new JSZip();
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="${1024 * 9525}" cy="${768 * 9525}"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"]]));
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rIdL", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rIdEmf", "image", "../media/image1.emf"], ["rIdPng", "image", "../media/image2.png"]]));
                zip.file("ppt/slideLayouts/slideLayout1.xml", layout);
                zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rIdM", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
                zip.file("ppt/slideMasters/slideMaster1.xml", master);
                zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rIdT", "theme", "../theme/theme1.xml"]]));
                zip.file("ppt/theme/theme1.xml", theme);
                zip.file("ppt/media/image1.emf", emf);
                zip.file("ppt/media/image2.png", png);
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Fidelity2.pptx"));
                const els = state.slides[0].elements;
                const pixels = async (url, points) => {
                    const img = new Image();
                    img.src = url;
                    await img.decode();
                    const c = document.createElement("canvas");
                    c.width = img.naturalWidth;
                    c.height = img.naturalHeight;
                    const g = c.getContext("2d");
                    g.drawImage(img, 0, 0);
                    return points.map(([fx, fy]) => [...g.getImageData(Math.floor(fx * (c.width - 1)), Math.floor(fy * (c.height - 1)), 1, 1).data]);
                };
                const images = els.filter(e => e.type === "image" && e.x < 400).sort((a, b) => a.x - b.x); // the arrow is drawn as a picture too
                const textOf = needle => els.find(e => e.type === "text" && String(e.content).includes(needle));
                if (typeof switchSlide === "function") switchSlide(0);
                await new Promise(resolve => setTimeout(resolve, 400));
                const drawn = [...document.querySelectorAll("#slides-container span")].find(span => span.textContent === "Thank you");
                const drawnStyle = drawn && getComputedStyle(drawn);
                const gapLine = [...document.querySelectorAll("#slides-container p")].find(p => p.textContent === " ");
                const arrowBox = els.filter(e => e.x >= 640 && e.x < 800 && e.y < 200);
                return {
                    imageCount: images.length,
                    emfPixels: images[0] ? await pixels(images[0].content, [[0, 0.5], [1, 0.5]]) : null,
                    snipPixels: images[1] ? await pixels(images[1].content, [[0.02, 0.02], [0.5, 0.5]]) : null,
                    framed: images[2]?.styles,
                    arrow: arrowBox.map(e => ({ type: e.type, shapeType: e.shapeType || null, x: e.x, y: e.y })),
                    all: els.map(e => `${e.type}@${e.x},${e.y}`).join(" "),
                    glow: textOf("Glowing label")?.styles.boxShadow || null,
                    highlight: textOf("Marked title")?.content || "",
                    gradientFill: drawnStyle?.webkitTextFillColor || null,
                    gradientImage: drawnStyle?.backgroundImage || null,
                    spaced: textOf("Spaced body")?.content || "",
                    gapLineSize: gapLine ? getComputedStyle(gapLine).fontSize : null,
                    fitted: textOf("Fitted title")?.textFitMode || null,
                    number: els.find(e => e.type === "text" && /(^|>)7(<|$)/.test(String(e.content))),
                };
            });
            assert(out.imageCount === 3, `pictures: ${out.imageCount} (the EMF one is dropped?)`);
            const [blue, white] = out.emfPixels || [];
            assert(blue && blue[2] > 180 && blue[0] < 60 && blue[3] === 255 && white[0] > 240 && white[3] === 255, `EMF bitmap: ${JSON.stringify(out.emfPixels)}`);
            assert(out.snipPixels && out.snipPixels[0][3] === 0 && out.snipPixels[1][3] === 255, `snipped corner not cut: ${JSON.stringify(out.snipPixels)}`);
            assert(String(out.framed?.borderColor).toLowerCase() === "#000000" && parseFloat(out.framed?.borderWidth) >= 1, `picture outline: ${JSON.stringify(out.framed)}`);
            assert(out.arrow.length && !out.arrow.some(e => e.type === "shape" && e.shapeType === "rectangle"), `curved left arrow came in as a box: ${JSON.stringify(out.arrow)} (${out.all})`);
            assert(/rgba\(68, 114, 196, 0\.4\)/.test(out.glow || ""), `glow: ${out.glow}`);
            assert(/background-color: (#ffff00|rgb\(255, 255, 0\))/i.test(out.highlight), `highlight: ${out.highlight}`);
            assert(out.gradientFill === "rgba(0, 0, 0, 0)" && /linear-gradient/.test(out.gradientImage || ""), `WordArt gradient lost when drawn: ${out.gradientFill} ${out.gradientImage}`);
            // 20% of a 24 pt line before each paragraph (7.68 px), and 150% spacing less the 10% shrink.
            assert(/margin(-top)?: ?7\.68px[^"]*line-height: ?1\.68[^"]*">Spaced body/.test(out.spaced), `paragraph spacing: ${out.spaced}`);
            assert(out.gapLineSize === "14.67px", `the 11 pt gap line is drawn at ${out.gapLineSize}`);
            assert(out.fitted === "fixed", `a box PowerPoint already fitted is shrunk again: ${out.fitted}`);
            assert(out.number && out.number.styles.textAlign === "right" && out.number.styles.fontSize === "16px" && String(out.number.styles.color).toLowerCase() === "#888888", `slide number: ${JSON.stringify(out.number?.styles)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("PowerPoint import: scatter, horizontal stacked and log charts, TIFF pictures, EMF drawings and embedded objects, portrait posters", async () => {
            const { page, errors } = await openEditor(context);
            const out = await page.evaluate(async () => {
                const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
                const cns = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
                const rels = items => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
                const emu = n => Math.round(n * 9525);
                const xfrm = (tag, x, y, w, h) => `<${tag}><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></${tag}>`;
                const cache = values => `<c:numCache><c:ptCount val="${values.length}"/>${values.map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join("")}</c:numCache>`;
                const strCache = values => `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:strCache>`;
                const name = text => `<c:tx><c:strRef><c:f>S!A1</c:f>${strCache([text])}</c:strRef></c:tx>`;
                // A scatter chart: three points at x = 0 (a cluster), markers only, y on a log axis from 1e-6 to 1.
                const scatter = `<c:chartSpace ${cns}><c:chart><c:plotArea><c:scatterChart><c:scatterStyle val="lineMarker"/>
                    <c:ser>${name("round 1")}<c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:xVal><c:numRef><c:f>S!A2</c:f>${cache([0, 0, 0, 5])}</c:numRef></c:xVal><c:yVal><c:numRef><c:f>S!B2</c:f>${cache([0.5, 0.01, 0.0001, 0.000002])}</c:numRef></c:yVal></c:ser>
                    <c:axId val="1"/><c:axId val="2"/></c:scatterChart>
                    <c:valAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:title><c:tx><c:rich><a:p><a:r><a:t>λ</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx>
                    <c:valAx><c:axId val="2"/><c:scaling><c:logBase val="10"/><c:orientation val="minMax"/><c:max val="1"/><c:min val="1e-6"/></c:scaling><c:axPos val="l"/><c:title><c:tx><c:rich><a:p><a:r><a:t>P</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx>
                    </c:plotArea></c:chart></c:chartSpace>`;
                // Horizontal bars, 100% stacked, numbers on them.
                const bars = `<c:chartSpace ${cns}><c:chart><c:plotArea><c:barChart><c:barDir val="bar"/><c:grouping val="percentStacked"/>
                    <c:ser>${name("FGH")}<c:cat><c:strRef><c:f>S!A2</c:f>${strCache(["dry", "wet"])}</c:strRef></c:cat><c:val><c:numRef><c:f>S!B2</c:f>${cache([3, 1])}</c:numRef></c:val></c:ser>
                    <c:ser>${name("HJ")}<c:cat><c:strRef><c:f>S!A2</c:f>${strCache(["dry", "wet"])}</c:strRef></c:cat><c:val><c:numRef><c:f>S!C2</c:f>${cache([1, 3])}</c:numRef></c:val></c:ser>
                    <c:dLbls><c:showVal val="1"/></c:dLbls><c:axId val="1"/><c:axId val="2"/></c:barChart>
                    <c:catAx><c:axId val="1"/><c:axPos val="l"/><c:title><c:tx><c:rich><a:p><a:r><a:t>Start</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx>
                    <c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:valAx>
                    </c:plotArea></c:chart></c:chartSpace>`;
                // A drawing saved as EMF (no bitmap in it): a red brush, no pen, a 100 x 100 rectangle.
                const emf = new ArrayBuffer(88 + 24 + 12 + 12 + 24 + 20);
                const v = new DataView(emf);
                v.setUint32(0, 1, true); v.setUint32(4, 88, true); v.setInt32(16, 99, true); v.setInt32(20, 99, true);
                v.setInt32(32, 10000, true); v.setInt32(36, 10000, true); v.setUint32(40, 0x464d4520, true);
                [72, 76, 80, 84].forEach(at => v.setInt32(at, 100, true)); // 100 pixels to 100 mm: 1 px per mm
                let r = 88;
                const record = (type, size, fields) => {
                    v.setUint32(r, type, true); v.setUint32(r + 4, size, true);
                    fields.forEach(([at, value]) => v.setUint32(r + at, value >>> 0, true));
                    r += size;
                };
                record(39, 24, [[8, 1], [12, 0], [16, 0x000000ff]]); // CREATEBRUSHINDIRECT: solid red
                record(37, 12, [[8, 1]]); // SELECTOBJECT the brush
                record(37, 12, [[8, 0x80000008]]); // SELECTOBJECT NULL_PEN
                record(43, 24, [[8, 0], [12, 0], [16, 100], [20, 100]]); // RECTANGLE
                record(14, 20, []);
                // A TIFF, 2 x 1 pixels, uncompressed RGB: red then blue.
                const tiff = new ArrayBuffer(8 + 2 + 9 * 12 + 4 + 6);
                const tv = new DataView(tiff);
                tv.setUint16(0, 0x4949); tv.setUint16(2, 42, true); tv.setUint32(4, 8, true); tv.setUint16(8, 9, true);
                [[256, 3, 2], [257, 3, 1], [258, 3, 8], [259, 3, 1], [262, 3, 2], [273, 4, 122], [277, 3, 3], [278, 3, 1], [279, 4, 6]].forEach(([tag, type, value], i) => {
                    const at = 10 + i * 12;
                    tv.setUint16(at, tag, true); tv.setUint16(at + 2, type, true); tv.setUint32(at + 4, 1, true);
                    if (type === 3) tv.setUint16(at + 8, value, true); else tv.setUint32(at + 8, value, true);
                });
                [255, 0, 0, 0, 0, 255].forEach((b, i) => tv.setUint8(122 + i, b));
                const frame = (id, rid, box) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm("p:xfrm", ...box)}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;
                const pic = (id, embed, box) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Object ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${embed}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm("a:xfrm", ...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
                // An embedded ChemDraw object: PowerPoint shows its EMF picture.
                const ole = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Object 6"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm("p:xfrm", 1000, 1500, 400, 400)}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="v"><p:oleObj name="CS ChemDraw Drawing" r:id="rIdOle" progId="ChemDraw.Document.6.0"><p:embed/></p:oleObj></mc:Choice><mc:Fallback><p:oleObj name="CS ChemDraw Drawing" r:id="rIdOle" progId="ChemDraw.Document.6.0"><p:embed/>${pic(6, "rIdEmf", [1000, 1500, 400, 400])}</p:oleObj></mc:Fallback></mc:AlternateContent></a:graphicData></a:graphic></p:graphicFrame>`;
                const slide = `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${frame(2, "rIdC1", [100, 100, 1200, 900])}${frame(3, "rIdC2", [1500, 100, 1200, 900])}${pic(4, "rIdTif", [100, 1500, 400, 200])}${ole}</p:spTree></p:cSld></p:sld>`;
                const zip = new JSZip();
                // An A0 portrait poster (841 x 1189 mm).
                zip.file("ppt/presentation.xml", `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="30275213" cy="42803763"/></p:presentation>`);
                zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slide", "slides/slide1.xml"]]));
                zip.file("ppt/slides/slide1.xml", slide);
                zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rIdC1", "chart", "../charts/chart1.xml"], ["rIdC2", "chart", "../charts/chart2.xml"], ["rIdTif", "image", "../media/image1.tiff"], ["rIdEmf", "image", "../media/image2.emf"], ["rIdOle", "oleObject", "../embeddings/oleObject1.bin"]]));
                zip.file("ppt/charts/chart1.xml", scatter);
                zip.file("ppt/charts/chart2.xml", bars);
                zip.file("ppt/media/image1.tiff", tiff);
                zip.file("ppt/media/image2.emf", emf);
                zip.file("ppt/embeddings/oleObject1.bin", new Uint8Array([0]));
                await importPptx(new File([await zip.generateAsync({ type: "blob" })], "Poster.pptx"));
                const els = state.slides[0].elements;
                const charts = els.filter(e => e.type === "chart").sort((a, b) => a.x - b.x);
                const images = els.filter(e => e.type === "image").sort((a, b) => a.x - b.x);
                const pixels = async (url, points) => {
                    const img = new Image();
                    img.src = url;
                    await img.decode();
                    const c = document.createElement("canvas");
                    c.width = img.naturalWidth || 100;
                    c.height = img.naturalHeight || 100;
                    const g = c.getContext("2d");
                    g.drawImage(img, 0, 0, c.width, c.height);
                    return points.map(([fx, fy]) => [...g.getImageData(Math.floor(fx * (c.width - 1)), Math.floor(fy * (c.height - 1)), 1, 1).data]);
                };
                const scatterConfig = charts[0] && buildChartJsConfig(charts[0], { forExport: true });
                return {
                    pageSetup: state.pageSetup,
                    scatter: charts[0] && { type: charts[0].chartType, labels: charts[0].chartData.labels, data: charts[0].chartData.datasets.map(d => d.data), showLine: charts[0].chartData.datasets[0].showLine, scales: charts[0].chartOptions.scales, style: charts[0].chartStyle },
                    scatterPoints: scatterConfig?.data.datasets[0].data,
                    bars: charts[1] && { type: charts[1].chartType, data: charts[1].chartData.datasets.map(d => d.data), options: charts[1].chartOptions, style: charts[1].chartStyle },
                    imageCount: images.length,
                    tiff: images[0] ? await pixels(images[0].content, [[0, 0.5], [1, 0.5]]) : null,
                    emfIsSvg: images[1] ? /^data:image\/svg\+xml|\.svg/.test(images[1].content) : null,
                    emf: images[1] ? await pixels(images[1].content, [[0.5, 0.5]]) : null,
                };
            });
            assert(out.pageSetup === "poster-portrait", `an A0 portrait poster came in on page ${out.pageSetup}`);
            const s = out.scatter;
            assert(s && s.type === "scatter" && s.data[0].length === 4 && JSON.stringify(s.labels) === JSON.stringify(["0", "0", "0", "5"]), `scatter: ${JSON.stringify(s)}`);
            assert(s.showLine === false && s.scales?.y?.type === "logarithmic" && s.scales.y.min === 1e-6 && s.style.xTitle === "λ" && s.style.yTitle === "P", `scatter settings: ${JSON.stringify(s)}`);
            assert(JSON.stringify(out.scatterPoints?.[1]) === JSON.stringify({ x: 0, y: 0.01 }), `scatter points drawn: ${JSON.stringify(out.scatterPoints)}`);
            const b = out.bars;
            assert(b && b.type === "bar" && b.options.indexAxis === "y" && b.options.scales?.x?.stacked && b.options.scales?.y?.stacked, `bars: ${JSON.stringify(b)}`);
            assert(JSON.stringify(b.data) === JSON.stringify([[75, 25], [25, 75]]) && b.options.scales.x.max === 100 && b.style.valueLabels === true && b.style.yTitle === "Start", `100% bars: ${JSON.stringify(b)}`);
            assert(out.imageCount === 2, `pictures: ${out.imageCount} (TIFF or the embedded object dropped)`);
            const [red, blue] = out.tiff || [];
            assert(red && red[0] > 240 && red[2] < 20 && blue[2] > 240 && blue[0] < 20, `TIFF pixels: ${JSON.stringify(out.tiff)}`);
            assert(out.emfIsSvg && out.emf && out.emf[0][0] > 240 && out.emf[0][1] < 20 && out.emf[0][3] === 255, `EMF drawing: ${out.emfIsSvg} ${JSON.stringify(out.emf)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });

        await test("Share makes a view-only link that follows saved changes, fits a phone and can be stopped", async () => {
            const { page, errors } = await openEditor(context);
            const setTitle = text => page.evaluate(async text => {
                const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
                title.content = text;
                delete title.textDocument;
                renderSlidesFromState();
                await autosavePresentationNow();
            }, text);
            await page.evaluate(() => createNewProject());
            await setTitle("Shared lecture one");
            await page.locator("#btn-share").click();
            await page.locator("#share-modal [data-share=create]").click();
            await page.waitForFunction(() => /\/s\/[\w-]+\/$/.test(document.getElementById("share-link-input")?.value || ""), null, { timeout: 30000 });
            const link = await page.locator("#share-link-input").inputValue();
            const local = new URL(new URL(link).pathname, TEST_URL).href; // the desktop app may show its tunnel address

            const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
            const viewer = await phone.newPage();
            await viewer.goto(local, { waitUntil: "networkidle" });
            await viewer.waitForTimeout(600);
            const view = await viewer.evaluate(() => {
                const r = document.getElementById("slides-container").getBoundingClientRect();
                return { text: document.body.innerText, title: document.title, left: r.left, right: r.right, editor: !!document.getElementById("btn-share") };
            });
            assert(view.text.includes("Shared lecture one") && view.title === "Shared lecture one", JSON.stringify(view));
            assert(view.left >= 0 && view.right <= 390, `slide does not fit the phone: ${JSON.stringify(view)}`);
            assert(!view.editor, "the link shows the editor");
            const api = await viewer.request.get(new URL("/api/presentations/", TEST_URL).href);
            assert([401, 403].includes(api.status()), `the API answered a link viewer with ${api.status()}`);

            await setTitle("Shared lecture two");
            await viewer.waitForFunction(async url => (await (await fetch(url, { cache: "no-store" })).text()).includes("Shared lecture two"), local, { timeout: 30000, polling: 1000 });

            await page.locator("#share-modal [data-share=stop]").click();
            await page.waitForFunction(() => document.querySelector("#share-modal [data-share=create]"));
            const gone = await viewer.request.get(local);
            assert(gone.status() === 404, `stopped link answered ${gone.status()}`);
            assert(!errors.length, errors.join("; "));
            await phone.close();
            await page.close();
        });

        await test("a new deck is 'Untitled Presentation' until its title is typed, then takes that title", async () => {
            const { page } = await openEditor(context);
            const names = await page.evaluate(async () => {
                await createNewProject();
                const before = document.getElementById("project-title-input").value;
                const title = state.slides[0].elements.find(e => e.placeholder === "Click to add title");
                title.content = "Cell biology basics";
                delete title.textDocument;
                await autosavePresentationNow();
                return { before, after: document.getElementById("project-title-input").value };
            });
            assert(names.before === "Untitled Presentation" && names.after === "Cell biology basics", JSON.stringify(names));
            await page.close();
        });

        await test("undo does not carry slides from one project into another", async () => {
            const { page } = await openEditor(context);
            const outcome = await page.evaluate(async () => {
                addSlide();
                addElement("text");
                await autosavePresentationNow();
                const projectA = currentPresentationId;
                const slidesA = state.slides.length;
                await createNewProject();
                const slidesB = state.slides.length;
                undo();
                await new Promise(resolve => setTimeout(resolve, 1600));
                return { projectA, slidesA, slidesB, afterUndo: state.slides.length, projectNow: currentPresentationId };
            });
            assert(outcome.projectNow !== outcome.projectA, "still on project A");
            assert(outcome.afterUndo === outcome.slidesB, `undo brought project A's ${outcome.slidesA} slides into the new project`);
            await page.close();
        });

        await test("a slow autosave for project A cannot corrupt project B", async () => {
            const { page } = await openEditor(context);
            const ids = await page.evaluate(async () => {
                const a = currentPresentationId;
                await createNewProject();
                const b = currentPresentationId;
                await loadProjectById(a);
                return { a, b };
            });
            await page.route(`**/api/presentations/${ids.a}/`, async route => {
                if (route.request().method() === "PATCH") await new Promise(resolve => setTimeout(resolve, 1500));
                await route.continue();
            });
            const outcome = await page.evaluate(async ids => {
                addElement("text");
                const pending = autosavePresentationNow().catch(() => "failed");
                await new Promise(resolve => setTimeout(resolve, 100));
                await loadProjectById(ids.b);
                const versionB = currentPresentationAutosaveVersion;
                await pending;
                addElement("text");
                let conflict = false;
                try {
                    await autosavePresentationNow();
                } catch (err) {
                    conflict = err?.status === 409;
                }
                // A conflict is reported in the save hint now, not thrown (state.js, _saveConflict).
                conflict = conflict || _saveConflict?.id === currentPresentationId;
                return { versionB, versionAfter: currentPresentationAutosaveVersion, conflict, projectNow: currentPresentationId };
            }, ids);
            assert(outcome.projectNow === ids.b, "project changed unexpectedly");
            assert(!outcome.conflict, "project B's next save hit a version conflict");
            assert(outcome.versionAfter === outcome.versionB + 1, `unexpected version for B: ${JSON.stringify(outcome)}`);
            await page.unroute(`**/api/presentations/${ids.a}/`);
            await page.close();
        });

        await test("edits made right before closing survive even if the final save is blocked", async () => {
            const first = await openEditor(context);
            const marker = `closing-edit-${Date.now()}`;
            await first.page.route("**/api/presentations/*/", route =>
                route.request().method() === "PATCH" ? route.abort() : route.continue(),
            );
            await first.page.evaluate(marker => {
                addSlide();
                const slide = state.slides[currentSlideIndex];
                slide.notes = marker;
                schedulePresentationAutosave();
            }, marker);
            await first.page.close({ runBeforeUnload: true });

            const second = await openEditor(context);
            const restored = await second.page.evaluate(marker => state.slides.some(s => s.notes === marker), marker);
            assert(restored, "the edit made right before closing was lost");
            await second.page.waitForTimeout(1200);
            const hint = await second.page.evaluate(() => document.getElementById("project-save-hint")?.textContent || "");
            assert(/saved|recovered/i.test(hint), `recovered edit was not saved (hint: ${hint})`);
            await second.page.close();
        });

        await test("Keeping mine after a conflict asks the server to keep the version it replaces", async () => {
            const { page } = await openFreshEditor(context);
            const bodies = [];
            page.on("request", request => {
                if (request.method() === "PATCH" && /\/api\/presentations\/[^/]+\/$/.test(request.url())) bodies.push(JSON.parse(request.postData() || "{}"));
            });
            const outcome = await page.evaluate(async () => {
                addElement("text");
                await autosavePresentationNow();
                // Another window saves: the server's version moves on.
                await _presentationRequest(`/api/presentations/${currentPresentationId}/`, {
                    method: "PATCH",
                    body: JSON.stringify({ title: "Other window", autosaveVersion: currentPresentationAutosaveVersion }),
                });
                addElement("text");
                await autosavePresentationNow();
                const conflicted = _saveConflict?.id === currentPresentationId;
                const kept = await saveCurrentProject();
                return { conflicted, kept, cleared: !_saveConflict };
            });
            assert(outcome.conflicted && outcome.kept && outcome.cleared, `conflict then Ctrl+S: ${JSON.stringify(outcome)}`);
            const flags = bodies.map(body => Boolean(body.keepReplaced));
            assert(flags.length >= 3 && flags[flags.length - 1] && flags.slice(0, -1).every(flag => !flag), `keepReplaced per save: ${JSON.stringify(flags)}`);
            await page.close();
        });

        await test("Unsaved edits refused on reopening (the project changed elsewhere) are said, and can be restored", async () => {
            const first = await openFreshEditor(context);
            const marker = `refused-edit-${Date.now()}`;
            await first.page.evaluate(async marker => {
                addElement("text");
                await autosavePresentationNow();
                // Edits made on an older version than the server has now: another window saved since.
                const edited = JSON.parse(JSON.stringify(getPersistableState()));
                edited.slides[0].notes = marker;
                _writeUnsavedBackup({ autosaveVersion: currentPresentationAutosaveVersion - 1, state: edited });
                // Closing must leave that backup as it is (the last save on closing would write its own).
                window.removeEventListener("pagehide", flushUnsavedChangesOnExit);
            }, marker);
            await first.page.close();

            const second = await openEditor(context);
            await second.page.waitForFunction(() => !isPresentationHydrating());
            const opened = await second.page.evaluate(marker => ({
                applied: state.slides.some(s => s.notes === marker),
                said: [...document.querySelectorAll(".notification")].map(n => n.textContent).join(" | "),
                offered: [...document.querySelectorAll(".notification .notification-action")].map(b => b.textContent),
            }), marker);
            assert(!opened.applied, "edits made on an older version replaced the server's deck");
            assert(/not applied/i.test(opened.said) && opened.offered.length === 1, `the refused edits were dropped without a word: ${JSON.stringify(opened)}`);
            const bodies = [];
            second.page.on("request", request => {
                if (request.method() === "PATCH" && /\/api\/presentations\/[^/]+\/$/.test(request.url())) bodies.push(JSON.parse(request.postData() || "{}"));
            });
            const saved = second.page.waitForResponse(response => response.request().method() === "PATCH" && /\/api\/presentations\/[^/]+\/$/.test(response.url()), { timeout: 15000 });
            await second.page.click(".notification .notification-action");
            assert((await saved).status() === 200, "the restored edits were refused by the server");
            await second.page.waitForFunction(() => _persistedStateIsCurrent(), null, { timeout: 10000 });
            const restored = await second.page.evaluate(marker => state.slides.some(s => s.notes === marker), marker);
            assert(restored, "Restore did not bring the refused edits back");
            assert(bodies.length && bodies.every(body => body.keepReplaced === true), `restoring replaces the server's deck, which must be kept: ${JSON.stringify(bodies.map(b => b.keepReplaced))}`);
            await second.page.close();

            const third = await openEditor(context);
            await third.page.waitForFunction(() => !isPresentationHydrating());
            const kept = await third.page.evaluate(marker => state.slides.some(s => s.notes === marker), marker);
            assert(kept, "the restored edits were not saved");
            await third.page.close();
        });
    }

    if (!FRONTEND_ONLY) {
        await test("Open PDF as slides: one slide per page at the page's proportions, and its links work while presenting", async () => {
            // Three 4:3 pages made with pymupdf: page 1 links to page 3 and to a web page.
            const { spawnSync } = require("child_process");
            const python = process.env.SLIDEFORGE_PYTHON || (fs.existsSync(".venv/bin/python") ? ".venv/bin/python" : "python3");
            const made = spawnSync(python, ["-c", `import pymupdf, sys
d = pymupdf.open()
for i in range(3):
    p = d.new_page(width=400, height=300)
    p.draw_rect(p.rect, color=None, fill=(0.1, 0.2, 0.5))
    p.insert_text((40, 60), f"Slide {i + 1}", fontsize=24, color=(1, 1, 1))
d[0].insert_link({"kind": pymupdf.LINK_GOTO, "from": pymupdf.Rect(0, 0, 200, 150), "page": 2})
d[0].insert_link({"kind": pymupdf.LINK_URI, "from": pymupdf.Rect(0, 200, 400, 300), "uri": "https://example.org/paper"})
sys.stdout.buffer.write(d.tobytes())`], { maxBuffer: 16 * 1024 * 1024 });
            assert(made.status === 0, `could not make the PDF: ${made.stderr}`);
            const { page, errors } = await openFreshEditor(context);
            const out = await pageAwait(
                page,
                async base64 => {
                    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
                    await importPdfSlides(new File([bytes], "Beamer talk.pdf", { type: "application/pdf" }));
                    const [first, , third] = state.slides;
                    const links = first.elements.map(el => ({ href: el.clickLink, x: el.x, y: el.y, w: parseFloat(el.width), h: parseFloat(el.height) }));
                    const picture = await fetch(first.background.content);
                    renderSlidesFromState();
                    await new Promise(resolve => setTimeout(resolve, 300));
                    const linkNode = [...document.querySelectorAll(`[data-id="${first.elements[0]?.id}"]`)].find(n => !n.closest("#slide-previews"));
                    document.body.classList.add("play-mode-active");
                    linkNode?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
                    const afterClick = currentSlideIndex;
                    document.body.classList.remove("play-mode-active");
                    return { count: state.slides.length, pageSetup: state.pageSetup, title: currentPresentationTitle, fit: first.background.fit, pictureOk: picture.ok, links, thirdId: third.id, afterClick };
                },
                made.stdout.toString("base64"),
            );
            assert(out.count === 3 && out.pageSetup === "standard-4-3", `slides and page setup: ${JSON.stringify(out)}`);
            assert(/^Beamer talk/.test(out.title) && out.fit === "contain" && out.pictureOk, `title and page picture: ${JSON.stringify(out)}`);
            // 400×300 points on a 1024×768 slide: 2.56 times.
            assert(out.links.length === 2 && out.links[0].href === `#slide:${out.thirdId}` && out.links[0].w === 512 && out.links[0].h === 384, `link to a page: ${JSON.stringify(out.links)}`);
            assert(out.links[1].href === "https://example.org/paper" && out.links[1].y === 512, `web link: ${JSON.stringify(out.links)}`);
            assert(out.afterClick === 2, `clicking the link while presenting goes to the third slide: ${JSON.stringify(out)}`);
            assert(!errors.length, errors.join("\n"));
            await page.close();
        });
    }

    await browser.close();
    console.log(`\n${results.passed.length} passed, ${results.failed.length} failed`);
    process.exit(results.failed.length ? 1 : 0);
})();
