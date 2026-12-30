// Captures every picture of the documentation site from the running app: nothing on the site is a mock-up.
//
//   node tools/capture-docs-visuals.cjs --url=http://127.0.0.1:8094/ [--only=figures,editor,…] [--trajectory=DIR]
//
// Sections (each opens its own page, so they can also run side by side in separate processes):
//   figures     docs/images/figures/<plugin>.svg and <plugin>-dark.svg: every plugin's drawing, as the app draws it,
//               and figures.json, from which tools/docs_hooks.py builds the figure gallery
//   editor      the editor with a small deck, in light and dark mode
//   slides      single slides: ribbons, landscape, curve fit, mechanism
//   molecules   the looks of the molecule viewer
//   workspace   start screen, plugin menu, picture styles, command palette, export menu
//   themes      the same slide in every theme
//   show        a talk: the slide, the presenter view, the timer
//   social      the picture that goes with a link to the site
//   trajectory  the trajectory viewer and its film. Only with --trajectory=DIR holding structure.pdb and
//               trajectory.dcd (see docs/images/current/README.txt); needs FFmpeg. The committed files stay otherwise.
const fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "docs", "images", "current"), FIGURES = path.join(ROOT, "docs", "images", "figures");
const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const APP = option("url") || "http://127.0.0.1:8094/", TRAJECTORY = option("trajectory");
const PDB = fs.readFileSync(path.join(ROOT, "tools", "showcase", "1ubq.pdb"), "utf8");
const INK = "#132f3a", MUTED = "#526b73";
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "sf-docs-"));
const shot = name => path.join(shots, name + ".png");
const VISIBLE = ".presentation-slide.present";

async function openEditor(browser, { dark = false, width = 1440, height = 900, scale = 2 } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(() => {
        try { localStorage.setItem("pptmaker_properties_panel_visible", "1"); } catch (_) {}
        document.addEventListener("DOMContentLoaded", () => {
            window.__openStartScreen = window.openStartScreen;
            window.openStartScreen = () => false;
        });
    });
    await page.goto(APP, { waitUntil: "networkidle" });
    await page.waitForFunction(() => getSlidePlugin("curve-fit") && typeof createMermaidElementData === "function" && !isPresentationHydrating());
    await page.evaluate(([ink, muted, dark]) => {
        _presentationPersistenceEnabled = false;
        window.schedulePresentationAutosave = () => {};
        if (dark !== document.documentElement.classList.contains("app-dark") && dark) toggleAppTheme();
        window.__docs = {
            // A slide with a heading, and under it whatever is added.
            deck(slides, title = "Protein structure, group meeting") {
                state = { ...buildDefaultPresentationState(), presentationTheme: "blank", pageSetup: "talk-16-9", slides: slides.map(([heading, note], i) => {
                    const slide = { id: "docs-slide-" + i, layoutId: "blank", masterId: "none", elements: [] };
                    if (heading) slide.elements.push(__docs.text("heading-" + i, heading, 60, 46, 1160, 46, ink, 800));
                    if (note) slide.elements.push(__docs.text("note-" + i, note, 62, 122, 1150, 21, muted));
                    return slide;
                }) };
                setCurrentSlideIndex(0);
                applyPresentationTheme("blank", { persist: false });
                setCurrentPresentationTitle(title);
                renderSlidesFromState();
            },
            text: (id, content, x, y, width, size, color, weight = 400) => ({ id, type: "text", x, y, width: width + "px", height: Math.round(size * 1.6) + "px", content, bulletStyle: "none",
                styles: { fontFamily: '"Manrope", sans-serif', fontSize: size + "px", fontWeight: String(weight), color, zIndex: 3 } }),
            place(id, x, y, width, height) { Object.assign(state.slides[currentSlideIndex].elements.find(e => e.id === id), { x, y, width: width + "px", height: height + "px" }); },
            async plugin(id, data, box) {
                const element = await insertPluginElement(id, data, { ask: false });
                if (box) __docs.place(element, ...box);
                renderSlidesFromState();
                for (let i = 0; i < 100 && !_findPluginElementInState(element)?.pluginPreview; i++) await new Promise(r => setTimeout(r, 100));
                return element;
            },
            molecule(id, extra, box) {
                state.slides[currentSlideIndex].elements.push({ id, type: "molecule", ...createMoleculeElementData({ data: window.__pdb, name: "Ubiquitin · PDB 1UBQ" }),
                    moleculeProjection: "orthographic", moleculeDefaultColor: "secondary", ...extra, styles: { zIndex: 4, ...extra?.styles } });
                __docs.place(id, ...box);
                renderSlidesFromState();
            },
            fromPdb: plugin => getSlidePlugin(plugin).fields.find(f => f.fromPdb).fromPdb(window.__pdb),
        };
    }, [INK, MUTED, dark]);
    await page.evaluate(([pdb, mechanism]) => { window.__pdb = pdb; window.__mechanism = mechanism; }, [PDB, MECHANISM]);
    return { page, errors, close: () => { const e = errors.slice(); return context.close().then(() => { if (e.length) throw Error(e.join("\n")); }); } };
}

const goTo = (page, i) => page.evaluate(i => { switchSlide(i); clearSelection(); }, i);
const slideShot = (page, name, selector = VISIBLE) => page.locator(selector).first().screenshot({ path: shot(name) });
// The viewer draws its molecule some time after its frame has loaded.
async function moleculeFrame(page, id) {
    const host = page.locator(`${VISIBLE} [id="${id}"] iframe`).first();
    await host.waitFor({ state: "attached", timeout: 30000 });
    const frame = await (await host.elementHandle()).contentFrame();
    await frame.waitForFunction(() => window.sfMoleculeViewer?.component?.()?.reprList?.length > 0, null, { timeout: 30000 });
    await page.waitForTimeout(900);
    return frame;
}
// Turned so that the sheet faces the viewer and the helix lies across it.
const VIEW = [-32, 14, 0];
async function turn(frame, [x, y, z] = VIEW, zoom = 0.12) {
    await frame.evaluate(([x, y, z, zoom]) => {
        const { viewerControls: controls } = sfMoleculeViewer.component().stage, rad = Math.PI / 180;
        controls.spin([1, 0, 0], x * rad); controls.spin([0, 1, 0], y * rad); controls.spin([0, 0, 1], z * rad);
        controls.zoom(zoom);
    }, [x, y, z, zoom]);
    await frame.waitForTimeout(500);
}

// The molecule alone on a transparent ground, as "PNG · 4×" in the panel gives it.
const stageImage = async (frame, factor = 1) => Buffer.from(await frame.evaluate(async factor => {
    const blob = await sfMoleculeViewer.component().stage.makeImage({ factor, antialias: true, trim: false, transparent: true });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
}, factor), "base64");

// The example deck of the editor pictures: one PDB file in, two figures out, then the other kinds of object.
async function exampleDeck(page) {
    await page.evaluate(() => __docs.deck([
        ["One structure, two views of it.", "Ubiquitin, PDB 1UBQ"],
        ["Which residues touch?", "Cα contacts within 8 Å, computed from the same file"],
        ["Fit the model where the data lives.", "Illustrative dose-response data"],
        ["Two basins, one barrier.", "An illustrative double well"],
        ["Reveal the mechanism step by step.", "How a protein is tagged with ubiquitin"],
    ]));
    await page.evaluate(async () => {
        __docs.molecule("docs-molecule", { moleculeBackgroundMode: "transparent" }, [40, 190, 620, 480]);
        await __docs.plugin("ramachandran", { data: __docs.fromPdb("ramachandran") }, [690, 180, 530, 490]);
        switchSlide(1); await __docs.plugin("contact-map", { data: __docs.fromPdb("contact-map"), gap: 3 }, [360, 180, 560, 500]);
        switchSlide(2); await __docs.plugin("curve-fit", { fontSize: 18 }, [60, 200, 1160, 470]);
        switchSlide(3); await __docs.plugin("landscape", { view: "surface", equation: "(x^2-1)^2+y^2", title: "", stage: "theme", resolution: 41, fontSize: 16 }, [160, 180, 960, 500]);
        switchSlide(4);
        const diagram = createMermaidElementData({ mermaidSource: window.__mechanism, theme: "default", style: { fontSize: 22 } });
        Object.assign(diagram, { id: "docs-diagram", x: 60, y: 200, width: "1160px", height: "440px", styles: { zIndex: 4 } });
        state.slides[4].elements.push(diagram);
        renderSlidesFromState();
    });
    for (let i = 0; i < 5; i++) { await goTo(page, i); await page.waitForTimeout(700); }
    await goTo(page, 0);
    await turn(await moleculeFrame(page, "docs-molecule"));
}
const MECHANISM = `flowchart LR
  E1[E1 activates ubiquitin] --> E2[E2 carries it]
  E2 --> E3[E3 attaches it to a protein]
  E3 --> P[Lys48 chains: degraded by the proteasome]
  E3 --> S[Lys63 chains: DNA repair and signalling]`;

const SECTIONS = {
    // Every plugin with its example data. Those that draw for their box get one that suits a card.
    async figures(browser) {
        const { page, close } = await openEditor(browser, { scale: 1 });
        fs.mkdirSync(FIGURES, { recursive: true });
        const result = await page.evaluate(async () => {
            await SlideForgePlugins.ready;
            const own = { "contact-map": { gap: 3 }, ramachandran: {}, citation: null };
            const boxes = { "curve-fit": [680, 420], "contact-map": [420, 420], ramachandran: [420, 420], "plasmid-map": [520, 400], pca: [520, 400], "correlation-matrix": [500, 400], "scale-bar": [200, 48], colorbar: [380, 80],
                "domain-architecture": [600, 220], significance: [360, 150], "paper-badge": [300, 76], "designer-button": [300, 84], sequence: [520, 130], "forest-plot": [640, 340], "study-timeline": [680, 340] };
            const out = {};
            for (const theme of ["blank", "graphite"]) {
                changePresentationTheme(theme);
                for (const plugin of SlideForgePlugins.list()) {
                    if (own[plugin.id] === null) continue;
                    const data = plugin.id in own ? { ...own[plugin.id], data: __docs.fromPdb(plugin.id) } : null;
                    const id = await __docs.plugin(plugin.id, data);
                    const element = _findPluginElementInState(id);
                    const [w, h] = boxes[plugin.id] || [560, 360];
                    if (plugin.sizeAware) Object.assign(element, { width: w + "px", height: h + "px" });
                    const drawn = await SlideForgePlugins.draw(element);
                    const entry = out[plugin.id] ||= { id: plugin.id, name: plugin.insert.label, category: plugin.insert.category, description: plugin.description, width: Math.round(drawn.width), height: Math.round(drawn.height) };
                    entry[theme === "blank" ? "light" : "dark"] = drawn.dataUrl;
                    // The example's own input, for the pages that show what goes in and what comes out.
                    const field = plugin.fields.find(f => ["table", "textarea"].includes(f.type)) || plugin.fields.find(f => f.type === "text");
                    entry.input = String(element.pluginData[field?.key] || "").trim().split("\n").slice(0, 9).join("\n").slice(0, 600);
                    entry.keywords = plugin.insert.keywords || "";
                    state.slides[currentSlideIndex].elements = [];
                }
            }
            return Object.values(out);
        });
        for (const figure of result) for (const [key, suffix] of [["light", ""], ["dark", "-dark"]]) {
            const [head, ...body] = figure[key].split(",");
            fs.writeFileSync(path.join(FIGURES, figure.id + suffix + ".svg"), /base64/.test(head) ? Buffer.from(body.join(","), "base64") : decodeURIComponent(body.join(",")));
            delete figure[key];
        }
        // A citation is looked up on Crossref, which a build must not depend on: the gallery lists it without a drawing.
        const citation = await page.evaluate(() => { const p = getSlidePlugin("citation"); return { id: p.id, name: p.insert.label, category: p.insert.category, description: p.description }; });
        fs.writeFileSync(path.join(FIGURES, "figures.json"), JSON.stringify([...result, citation], null, 1) + "\n");
        await close();
    },

    async editor(browser) {
        for (const dark of [false, true]) {
            const { page, close } = await openEditor(browser, { dark });
            await exampleDeck(page);
            await page.evaluate(() => { selectElement("docs-molecule"); buildPropertiesPanel(); });
            await page.waitForTimeout(900);
            await page.screenshot({ path: shot(dark ? "editor-dark" : "editor") });
            await close();
        }
    },

    async slides(browser) {
        const { page, close } = await openEditor(browser, { width: 1800, height: 1050, scale: 1.5 });
        await exampleDeck(page);
        await page.addStyleTag({ content: ".plugin-live-toggle{visibility:hidden!important}" });
        await slideShot(page, "structure");
        for (const [i, name] of [[1, "contacts"], [2, "curve-fit"], [3, "landscape"], [4, "mechanism"]]) {
            await goTo(page, i);
            await page.waitForTimeout(600);
            await slideShot(page, name);
        }
        // The landscape's other views, and the comparison of three surfaces.
        await page.evaluate(async () => {
            state.slides[currentSlideIndex].elements = [];
            await __docs.plugin("landscape", { view: "combined", equation: "(x^2-1)^2+y^2", title: "", stage: "theme", resolution: 61, fontSize: 18 }, [60, 60, 1160, 600]);
            clearSelection();
        });
        await page.waitForTimeout(600);
        await slideShot(page, "landscape-contours");
        await close();
    },

    async molecules(browser) {
        const { page, close } = await openEditor(browser, { width: 1500, height: 1000, scale: 1.5 });
        await page.evaluate(() => __docs.deck([["", ""]]));
        const looks = {
            ribbons: {},
            studio: { moleculePlayback: { quality: "studio" } },
            surface: { moleculeRepresentationLayers: [{ kind: "surface", colorScheme: "custom", customColor: "#8fb8c9", selectionQuery: "all", opacity: 0.32 }] },
            layers: { moleculeDefaultColor: "secondary", moleculeRepresentationLayers: [{ kind: "stick", colorScheme: "default", selectionQuery: "resi 48", radius: 0.35 }, { kind: "stick", colorScheme: "default", selectionQuery: "resi 63", radius: 0.35 }] },
            sticks: { moleculeDefaultStyle: "stick", moleculeDefaultColor: "default" },
            spectrum: { moleculeDefaultColor: "spectrum" },
        };
        for (const [name, extra] of Object.entries(looks)) {
            await page.evaluate(([name, extra]) => {
                state.slides[0].elements = [];
                __docs.molecule("look-" + name, { moleculeBackgroundMode: "transparent", ...extra }, [280, 70, 720, 580]);
                clearSelection();
            }, [name, extra]);
            const frame = await moleculeFrame(page, "look-" + name);
            await turn(frame, name === "layers" ? [-20, -50, 0] : VIEW, 0.2);
            fs.writeFileSync(shot("molecule-" + name), await stageImage(frame));
        }
        await close();
    },

    async workspace(browser) {
        const { page, close } = await openEditor(browser);
        // The start screen lists the projects of whoever runs this: example ones instead, always the same.
        const project = ([title, presentationTheme, slideCount, hours], i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title, coverTitle: title, presentationTheme, slideCount, autosaveVersion: 1,
            createdAt: new Date(Date.now() - hours * 36e5).toISOString(), updatedAt: new Date(Date.now() - hours * 36e5).toISOString() });
        await page.route("**/api/presentations/", route => route.request().method() !== "GET" ? route.continue() : route.fulfill({ json: { presentations: [["Protein structure, group meeting", "editorial", 5, 1],
            ["Enzyme kinetics lecture", "horizon", 24, 20], ["Thesis committee, third year", "sage", 31, 50], ["Journal club: folding pathways", "monograph", 12, 90], ["Conference talk", "graphite", 16, 200], ["Outreach: how proteins move", "tidepool", 9, 400]].map(project) } }));
        // It opens for a signed-in user only; the server the site is built with has no accounts.
        const opened = await page.evaluate(() => { currentAuthUser ||= { username: "docs" }; return __openStartScreen(); });
        if (!opened) throw new Error("the start screen did not open");
        await page.waitForTimeout(900);
        await page.screenshot({ path: shot("start-screen") });
        await page.evaluate(() => closeStartScreen({ force: true }));
        await page.evaluate(() => __docs.deck([["Insert a figure", "Type to search the plugins, then press Enter"]]));
        await page.locator(".insert-toolbar button[title='Plugins']").click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: shot("plugin-menu") });
        await page.keyboard.press("Escape");
        await page.evaluate(() => { document.body.click(); openCommandPalette(); });
        await page.waitForTimeout(500);
        await page.keyboard.type("export");
        await page.waitForTimeout(300);
        await page.screenshot({ path: shot("command-palette") });
        await page.keyboard.press("Escape");
        // The picture styles, on one picture six times.
        const picture = "data:image/webp;base64," + fs.readFileSync(path.join(OUT, "landscape-contours.webp")).toString("base64");
        await page.evaluate(picture => {
            __docs.deck([["", ""]]);
            const styles = [["Original", null], ["Thin frame", { borderWidth: 2, borderColor: "#475569" }], ["Soft shadow", { shadowOpacity: 40, shadowBlur: 14, shadowDistance: 7 }],
                ["Accent glow", { glowOpacity: 90, glowRadius: 14 }], ["Tilt left", { tiltY: -22, tiltX: 6, shadowOpacity: 35 }], ["Tilt right", { tiltY: 22, tiltX: 6, shadowOpacity: 35 }]];
            styles.forEach(([name, pictureStyle], i) => {
                const x = 80 + (i % 3) * 390, y = 70 + Math.floor(i / 3) * 310;
                state.slides[0].elements.push({ id: "picture-" + i, type: "image", content: picture, src: picture, x, y, width: "340px", height: "191px", altText: name, pictureStyle, styles: { zIndex: 2 } },
                    __docs.text("name-" + i, name, x, y + 212, 340, 22, "#526b73", 600));
            });
            renderSlidesFromState();
            clearSelection();
        }, picture);
        await page.waitForTimeout(900);
        await slideShot(page, "picture-styles");
        await close();
    },

    async themes(browser) {
        const { page, close } = await openEditor(browser, { width: 1280, height: 800, scale: 1 });
        const themes = await page.evaluate(() => Object.entries(PRESENTATION_THEMES).map(([id, t]) => ({ id, label: t.label })));
        fs.mkdirSync(path.join(OUT, "themes"), { recursive: true });
        for (const { id } of themes) {
            await page.evaluate(async id => {
                state = buildDefaultPresentationState();
                setCurrentSlideIndex(0);
                renderSlidesFromState();
                changePresentationTheme(id);
                addSlide();
                state.slides.shift();
                setCurrentSlideIndex(0);
                const [title] = state.slides[0].elements.filter(e => e.type === "text");
                title.content = "Growth falls with dose";
                delete title.textDocument;
                renderSlidesFromState();
                addChart("bar");
                const chart = state.slides[0].elements.find(e => e.type === "chart");
                chart.chartData.labels = ["0", "1", "5", "10", "50"];
                chart.chartData.datasets = [{ label: "Wild type", data: [100, 92, 71, 48, 22] }, { label: "Resistant", data: [100, 98, 94, 87, 70] }];
                chart.chartStyle = { ...chart.chartStyle, xTitle: "Dose (µM)", yTitle: "Growth (%)", legend: "top" };
                applyChartSeriesColors?.(chart, getPresentationTheme());
                state.slides[0].elements = state.slides[0].elements.filter(e => e === title || e === chart || e.isMasterElement || e.editableMasterFooterElement);
                renderSlidesFromState();
                clearSelection();
                await document.fonts.ready;
            }, id);
            await page.waitForTimeout(700);
            await slideShot(page, "theme-" + id);
        }
        fs.writeFileSync(path.join(OUT, "themes", "themes.json"), JSON.stringify(themes, null, 1) + "\n");
        await close();
    },

    async show(browser) {
        const { page, close } = await openEditor(browser, { width: 1280, height: 720 });
        await exampleDeck(page);
        await page.evaluate(() => {
            state.slides[1].notes = "Strands that pair show up as lines away from the diagonal: parallel ones run along it, antiparallel ones across it.\n\nThe helix is the thickening next to the diagonal, residues 23 to 34.\n\nAsk what would change if the helix came loose.";
            switchSlide(1);
        });
        const popup = page.waitForEvent("popup");
        await page.locator("#btn-present").click();
        await page.waitForTimeout(1500);
        await page.keyboard.press("p");
        const presenter = await popup;
        await presenter.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(2500);
        await presenter.screenshot({ path: shot("presenter-view") });
        await close();
    },

    // The picture that goes with a link to the site.
    async social(browser) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
        const data = (file, type) => `data:${type};base64,` + fs.readFileSync(path.join(ROOT, "docs", "images", file)).toString("base64");
        await page.setContent(`<style>@font-face{font-family:SG;src:url(${data("fonts/space-grotesk-latin-700-normal.woff2", "font/woff2")})}
            body{margin:0;width:1200px;height:630px;overflow:hidden;background:#0d2630;font-family:SG;color:#f5faf9;position:relative}
            h1{position:absolute;left:70px;top:150px;width:560px;margin:0;font-size:76px;line-height:1;letter-spacing:-.05em}
            p{position:absolute;left:72px;bottom:70px;margin:0;display:flex;align-items:center;gap:18px;font-size:32px;letter-spacing:-.02em}
            p img{width:52px}.m{position:absolute;right:0;top:36px;height:540px}</style>
            <img class="m" src="${data("current/molecule-open.webp", "image/webp")}"><h1>Scientific figures. Presentation ready.</h1>
            <p><img src="${data("logo.svg", "image/svg+xml")}">SlideHelix</p>`);
        await page.evaluate(() => Promise.all([document.fonts.load("700 20px SG"), ...[...document.images].map(i => i.decode())]));
        await page.screenshot({ path: path.join(OUT, "social.jpg"), type: "jpeg", quality: 88 });
        await page.close();
    },

    async trajectory(browser) {
        if (!TRAJECTORY) return console.log("  no --trajectory: the committed trajectory pictures stay");
        const { page, close } = await openEditor(browser, { width: 1440, height: 900 });
        const files = { "structure.pdb": "chemical/x-pdb", "trajectory.dcd": "application/octet-stream" };
        await page.route("**/media/__docs/*", route => {
            const name = new URL(route.request().url()).pathname.split("/").pop();
            return files[name] ? route.fulfill({ path: path.join(TRAJECTORY, name), contentType: files[name] }) : route.abort();
        });
        await page.evaluate(() => {
            __docs.deck([["Adenylate kinase opens.", "98 frames, from the closed to the open crystal structure"]], "Conformational change");
            state.slides[0].elements.push({ id: "docs-trajectory", type: "molecule", ...createMoleculeElementData({ sourceUrl: "/media/__docs/structure.pdb", name: "Adenylate kinase" }),
                moleculeTrajectory: { url: "/media/__docs/trajectory.dcd", format: "dcd" }, moleculeProjection: "orthographic", moleculeDefaultColor: "secondary", moleculeBackgroundMode: "transparent",
                moleculePlayback: normalizeMoleculePlayback({ align: true, fitSelection: "protein and .CA", fps: 24, mode: "ping-pong" }), x: 60, y: 180, width: "1160px", height: "500px", styles: { zIndex: 4 } });
            renderSlidesFromState();
        });
        const frame = await moleculeFrame(page, "docs-trajectory");
        await frame.locator("#trajectory-panel").waitFor({ state: "visible", timeout: 30000 });
        await page.evaluate(() => { selectElement("docs-trajectory"); buildPropertiesPanel(); });
        await page.waitForTimeout(1200);
        await openSideways(frame);
        await frame.evaluate(() => sfMoleculeViewer.component().stage.viewerControls.zoom(-0.05));
        await shift(frame, 0, -13);
        await frame.locator("#traj-metric").selectOption("rmsd");
        await frame.waitForTimeout(2500);
        await seek(frame, 60);
        await page.screenshot({ path: shot("trajectory") });

        // The film: every recorded frame, there and back, on the dark ground of the page's film panel.
        const film = fs.mkdtempSync(path.join(os.tmpdir(), "sf-film-"));
        try {
            await page.evaluate(() => { __docs.place("docs-trajectory", 200, 10, 880, 700); renderSlidesFromState(); clearSelection(); });
            const viewer = await moleculeFrame(page, "docs-trajectory");
            await viewer.locator("#trajectory-panel").waitFor({ state: "visible", timeout: 30000 });
            await openSideways(viewer);
            await viewer.evaluate(() => sfMoleculeViewer.component().stage.viewerControls.zoom(0.16));
            await shift(viewer, -7, 0);
            const count = await viewer.evaluate(() => sfMoleculeViewer.trajectory().frameCount);
            for (let i = 0; i < count; i++) {
                await seek(viewer, i + 1);
                const png = await stageImage(viewer);
                for (const n of [i, 2 * count - 2 - i]) if (n === i || i > 0 && i < count - 1) fs.writeFileSync(path.join(film, String(n).padStart(4, "0") + ".png"), png);
            }
            const input = ["-y", "-loglevel", "error", "-framerate", "24", "-i", path.join(film, "%04d.png"), "-filter_complex",
                "[0]split[a][b];[a]drawbox=c=0x0d2630:t=fill[g];[g][b]overlay=format=auto,scale=960:-2,format=yuv420p[v]", "-map", "[v]"];
            execFileSync("ffmpeg", [...input, "-c:v", "libx264", "-crf", "24", "-preset", "slow", "-movflags", "+faststart", path.join(OUT, "opening.mp4")]);
            execFileSync("ffmpeg", [...input, "-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-row-mt", "1", path.join(OUT, "opening.webm")]);
            execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", path.join(OUT, "opening.mp4"), "-frames:v", "1", shot("opening")]);
            fs.copyFileSync(path.join(film, "0000.png"), shot("molecule-closed"));
            fs.copyFileSync(path.join(film, String(count - 1).padStart(4, "0") + ".png"), shot("molecule-open"));
        } finally { fs.rmSync(film, { recursive: true, force: true }); }
        await close();
    },
};

// Moves the molecule on the screen, in ångströms to the right and up.
const shift = (frame, x, y) => frame.evaluate(([x, y]) => sfMoleculeViewer.component().stage.viewerControls.translate(new NGL.Vector3(x, y, 0)), [x, y]);

async function seek(frame, number) {
    await frame.evaluate(async number => {
        const input = document.getElementById("traj-number");
        input.value = number;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 200 && sfMoleculeViewer.trajectory().currentFrame !== number - 1; i++) await new Promise(r => setTimeout(r, 10));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, number);
}

// Adenylate kinase seen across its hinge: the lid (residues 122-159) and the nucleotide-binding domain (30-59) on
// either side, the core below, so that opening happens in the plane of the screen.
async function openSideways(frame) {
    await frame.evaluate(() => {
        const { structure, stage } = sfMoleculeViewer.component();
        const middle = sele => structure.getView(new NGL.Selection(sele + " and .CA")).atomCenter();
        const lid = middle("122-159"), nmp = middle("30-59"), core = middle("(1-29 or 60-121 or 160-214)");
        const x = nmp.clone().sub(lid).normalize();
        const up = lid.clone().add(nmp).multiplyScalar(0.5).sub(core);
        const y = up.sub(x.clone().multiplyScalar(up.dot(x))).normalize();
        const z = x.clone().cross(y);
        const m = new NGL.Matrix4().set(x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 0, 0, 1);
        stage.viewerControls.rotate(new NGL.Quaternion().setFromRotationMatrix(m));
    });
    await frame.waitForTimeout(500);
}

(async () => {
    const only = option("only")?.split(",") || Object.keys(SECTIONS);
    const unknown = only.filter(name => !SECTIONS[name]);
    if (unknown.length) throw Error("No such section: " + unknown.join(", "));
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    try {
        for (const name of only) {
            console.log(name);
            await SECTIONS[name](browser);
        }
        const python = process.env.PYTHON || [path.join(ROOT, ".venv", "bin", "python")].find(p => fs.existsSync(p)) || "python";
        execFileSync(python, ["-c", [
            "import sys", "from pathlib import Path", "from PIL import Image",
            "source, out = Path(sys.argv[1]), Path(sys.argv[2])",
            "for p in sorted(source.glob('*.png')):",
            "    image = Image.open(p).convert('RGB' if not p.stem.startswith('molecule-') else 'RGBA')",
            "    limit = 640 if p.stem.startswith('theme-') else 900 if p.stem.startswith('molecule-') else 2000",
            "    image.thumbnail((limit, limit), Image.LANCZOS)",
            "    target = out / 'themes' / (p.stem[6:] + '.webp') if p.stem.startswith('theme-') else out / (p.stem + '.webp')",
            "    image.save(target, quality=84, method=6)",
        ].join("\n"), shots, OUT], { stdio: "inherit" });
        console.log("Captured", fs.readdirSync(shots).length, "pictures");
    } finally {
        await browser.close();
        fs.rmSync(shots, { recursive: true, force: true });
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
