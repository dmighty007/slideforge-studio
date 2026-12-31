// Browser tests for the December 2026 review: saving, importing, exporting and sharing.
// They save to and share from the server, so they need the desktop app's (signed in by its launch URL), on a
// disposable data directory:
//   slidehelix --no-open --port 8079 --data-dir /tmp/slidehelix-audit
//   SLIDEFORGE_TEST_URL=<the launch URL it prints> node tests/browser/test-audit-fixes.js
// SLIDEFORGE_TEST_FILTER: optional text; only tests whose name contains it run.
const { chromium } = require("playwright");

const TEST_URL = process.env.SLIDEFORGE_TEST_URL;
if (!TEST_URL) throw new Error("Set SLIDEFORGE_TEST_URL to the launch URL printed by `slidehelix --no-open`");
const ORIGIN = new URL(TEST_URL).origin;
const FILTER = process.env.SLIDEFORGE_TEST_FILTER || "";
const results = { passed: 0, failed: 0 };

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

const ready = page =>
    page.waitForFunction(() => typeof renderSlidesFromState === "function" && document.querySelector(".presentation-slide") &&
        _presentationPersistenceReady && !isPresentationHydrating());

// The editor on a new project, with helpers the page's own code does not have.
async function openEditor(context) {
    const page = await context.newPage();
    page.on("dialog", dialog => dialog.dismiss());
    await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () => {
            window.openStartScreen = () => false;
        });
        window.testBox = (content, extra = {}) => ({
            id: "el_box", type: "text", x: 100, y: 200, width: "400px", height: "80px", styles: {}, content, ...extra,
        });
        window.testSlides = slides => {
            state.slides = slides.map((slide, i) => ({ id: `slide_${i}`, masterId: "none", notes: "", elements: [], ...slide }));
            currentSlideIndex = 0;
            normalizeStateIds();
            renderSlidesFromState();
        };
        window.testServerDeck = async id => (await _apiFetch(`/api/presentations/${id || currentPresentationId}/`)).json();
        window.testShare = async () => {
            await autosavePresentationNow();
            const form = new FormData();
            form.append("bundle", await buildViewerBundle({ includeVendor: false }), "viewer.zip");
            const response = await _apiFetch(`/api/presentations/${currentPresentationId}/share/`, { method: "POST", body: form });
            return (await response.json()).path;
        };
    });
    await page.goto(TEST_URL, { waitUntil: "networkidle" });
    await ready(page);
    await page.evaluate(() => createNewProject({ offerUndo: false }));
    return page;
}

// A two-atom structure and a trajectory of it (DCD), with three frames 1 Å apart along x; made in the page.
const addMoleculeHelpers = page => page.evaluate(() => {
    window.testPdb = [1, 2].map(i => `ATOM      ${i}  CA  ALA A   ${i}    ${["0.000", String(i * 4) + ".000", "0.000"].map(v => v.padStart(8)).join("")}  1.00 20.00           C`).join("\n") + "\nEND\n";
    window.testDcd = () => {
        const record = body => [new Int32Array([body.byteLength]), body, new Int32Array([body.byteLength])];
        const header = new Int32Array(21);
        header.set([0x44524f43, 3, 0, 1, 3]);
        header[20] = 24;
        const title = new Uint8Array(84);
        title[0] = 1;
        const axes = [0, 1, 2].flatMap(f => [[f, f], [4, 8], [0, 0]].map(axis => new Float32Array(axis)));
        return new File([header, title, new Int32Array([2]), ...axes].flatMap(record), "swing.dcd");
    };
    window.testMolecule = async () => {
        const { url } = await _uploadAssetFile(testDcd());
        return testBox(testPdb, { id: "el_mol", type: "molecule", width: "500px", height: "400px", moleculeFormat: "pdb", moleculeName: "two.pdb",
            moleculeIsTrajectory: true, moleculeTrajectory: { url, format: "dcd", name: "swing.dcd" } });
    };
});
// Frames of the molecule on the current slide once drawn, and what its viewer says.
const drawnMolecule = async page => {
    const element = await page.waitForSelector(".slides .molecule-embed-frame", { state: "attached" });
    const frame = await element.contentFrame();
    await frame.waitForFunction(() => window.sfMoleculeViewer?.component() && !document.querySelector(".top").className.includes("is-loading"), null, { timeout: 20000 });
    return frame.evaluate(() => ({
        atoms: sfMoleculeViewer.component().structure.atomCount,
        frames: sfMoleculeViewer.trajectory()?.frameCount || 0,
        status: document.querySelector(".top").textContent.trim(),
    }));
};

(async () => {
    const browser = await chromium.launch({ headless: true });

    async function test(name, fn) {
        if (!name.includes(FILTER)) return;
        const context = await browser.newContext();
        try {
            await fn(context);
            results.passed += 1;
            console.log(`PASS ${name}`);
        } catch (error) {
            results.failed += 1;
            console.log(`FAIL ${name}\n  ${error.message}`);
        } finally {
            await context.close();
        }
    }

    await test("share: YouTube and Vimeo addresses are recognised in the viewer", async context => {
        const page = await openEditor(context);
        const types = await page.evaluate(() => {
            const source = generateViewerJs().match(/function _parseVideoUrl[\s\S]*?\n}/)[0];
            const parse = new Function(`${source}; return _parseVideoUrl;`)();
            return ["https://youtu.be/abc", "https://www.youtube.com/watch?v=abc", "vimeo.com/123", "https://x.org/a.mp4"].map(url => parse(url).type);
        });
        assert(types.join() === "youtube,youtube,vimeo,direct", types.join());
    });

    await test("share: a shared page shows the deck but cannot reach the app", async context => {
        const page = await openEditor(context);
        const path = await page.evaluate(async () => {
            testSlides([{ elements: [
                testBox("SHARED WORDS"),
                { id: "el_yt", type: "video", content: "https://youtu.be/aqz-KE-bpKQ", x: 20, y: 300, width: "300px", height: "200px", styles: {} },
                { id: "el_embed", type: "html", content: "<p id=q>no</p><script>q.textContent='EMBED RAN'</script>", x: 400, y: 300, width: "300px", height: "200px", styles: {} },
            ] }]);
            return testShare();
        });
        // The owner's own browser, which has the app's cookies.
        const viewer = await context.newPage();
        const problems = [];
        viewer.on("pageerror", error => problems.push(error.message));
        viewer.on("console", message => message.type() === "error" && problems.push(message.text()));
        await viewer.route("https://**", route => route.abort()); // no network in the test
        await viewer.goto(ORIGIN + path, { waitUntil: "load" });
        await viewer.waitForFunction(() => document.body.innerText.includes("SHARED WORDS"));
        const embed = viewer.frames().find(frame => frame.url() === "about:srcdoc");
        await embed.waitForFunction(() => document.body.innerText.includes("EMBED RAN"));
        const card = await viewer.evaluate(() => document.querySelector('a[target="_blank"]')?.href);
        assert(card === "https://www.youtube.com/watch?v=aqz-KE-bpKQ", `video card: ${card}`);
        assert(!problems.filter(text => !/ERR_FAILED/.test(text)).length, problems.join("; "));
        const reached = await viewer.evaluate(async () => {
            const tries = {};
            try { tries.cookie = document.cookie; } catch { tries.cookie = ""; }
            tries.api = await fetch("/api/presentations/").then(r => r.status, () => "blocked");
            return tries;
        });
        assert(reached.cookie === "" && reached.api === "blocked", `the shared page reached the app: ${JSON.stringify(reached)}`);
    });

    // A PATCH of the open project fails `times` times: "drop" before it reaches the server, "lose" after.
    const failSaves = async (page, times, how = "drop") => {
        let left = times;
        await page.route("**/api/presentations/*/", async route => {
            if (route.request().method() !== "PATCH" || left-- <= 0) return route.continue();
            if (how === "lose") await route.fetch();
            return route.abort("connectionreset");
        });
    };
    const hint = page => page.evaluate(() => document.getElementById("project-save-hint")?.textContent || "");
    const edit = (page, text) => page.evaluate(text => {
        testSlides([{ elements: [testBox(text)] }]);
        schedulePresentationAutosave(50);
    }, text);
    const serverText = (page, id) => page.evaluate(async id => (await testServerDeck(id)).state.slides[0].elements.map(el => el.content).join(), id);
    const untilSaved = page => page.waitForFunction(() => _persistedStateIsCurrent() && !_saveRetryDelay, null, { timeout: 15000 });

    await test("saving: an older autosave answer cannot erase a title typed while it was in flight", async context => {
        const page = await openEditor(context);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/api/presentations/*/", async route => {
            if (route.request().method() === "PATCH") await gate;
            await route.continue();
        });
        const pending = page.waitForRequest(request => request.method() === "PATCH");
        await edit(page, "Before rename");
        await pending;
        const input = page.locator("#project-title-input");
        await input.fill("New observations");
        await input.press("Enter");
        release();
        await untilSaved(page);
        assert(await input.inputValue() === "New observations", "the older title replaced the edited title");
        assert(await page.evaluate(async () => (await testServerDeck()).title) === "New observations", "title lost on disk");
    });

    await test("saving: a deck named by its first slide while the cursor is in the title box shows that name on leaving it", async context => {
        const page = await openEditor(context);
        const input = page.locator("#project-title-input");
        await page.evaluate(() => setCurrentPresentationTitle("Untitled Presentation"));
        await input.click();
        await edit(page, "Ice nucleation");
        await page.waitForFunction(() => _lastPersistedTitle === "Ice nucleation");
        await input.blur();
        await page.waitForFunction(() => document.getElementById("project-title-input").value === "Ice nucleation", null, { timeout: 5000 });
    });

    for (const how of ["drop", "lose"]) {
        await test(`saving: a save whose ${how === "drop" ? "request" : "answer"} is lost is made again by itself`, async context => {
            const page = await openEditor(context);
            await edit(page, "first");
            await untilSaved(page);
            await failSaves(page, 1, how);
            await edit(page, "second");
            await page.waitForFunction(() => _saveRetryDelay > 0);
            assert(/kept here/.test(await hint(page)), `hint while offline: ${await hint(page)}`);
            assert(await page.locator("#save-warning").isVisible(), "the offline warning is hidden");
            await untilSaved(page);
            assert(await page.locator("#save-warning").isHidden(), "the offline warning remains after recovery");
            assert((await serverText(page)) === "second", `server has: ${await serverText(page)}`);
            assert(!(await page.evaluate(() => _saveConflict)), "reported as changed in another window");
        });
    }

    await test("saving: work done while the server is away comes back after a reload", async context => {
        const page = await openEditor(context);
        await edit(page, "first");
        await untilSaved(page);
        await failSaves(page, Infinity);
        await edit(page, "second");
        await page.waitForFunction(() => _saveRetryDelay > 0);
        await edit(page, "third");
        await page.waitForTimeout(300);
        assert((await page.evaluate(() => saveProjectFromUi())) === false, "Ctrl+S said the project was saved");
        await page.unroute("**/api/presentations/*/");
        await page.reload({ waitUntil: "networkidle" });
        await ready(page);
        assert((await page.evaluate(() => state.slides[0].elements[0].content)) === "third", "the later work is not on screen");
        await untilSaved(page);
        assert((await serverText(page)) === "third", "the later work was not saved");
    });

    await test("saving: a project deleted in another window does not stop the others", async context => {
        const page = await openEditor(context);
        const other = await page.evaluate(() => currentPresentationId);
        await page.evaluate(() => createNewProject({ offerUndo: false }));
        await edit(page, "first");
        await untilSaved(page);
        const gone = await page.evaluate(() => currentPresentationId);
        await page.evaluate(id => _apiFetch(`/api/presentations/${id}/`, { method: "DELETE" }), gone);
        await edit(page, "after the delete");
        await page.waitForFunction(() => _saveConflict?.deleted);
        assert(/deleted in another window/.test(await hint(page)), await hint(page));
        assert(await page.locator("#save-warning").isVisible(), "the deleted project warning is hidden");
        assert(await page.evaluate(() => saveCurrentProject()), "Ctrl+S did not save it");
        const now = await page.evaluate(() => currentPresentationId);
        assert(now && now !== gone && (await serverText(page)) === "after the delete", "the work is not in a new project");
        assert(await page.evaluate(id => loadProjectById(id), other), "another project does not open");
        // Starting up on a project that is gone leaves the server in use as well.
        await page.evaluate(id => localStorage.setItem(PRESENTATION_STORAGE_KEY, id), gone);
        await page.reload({ waitUntil: "networkidle" });
        await ready(page);
        assert(await page.evaluate(() => isBackendApiAvailable() && Boolean(currentAuthUser)), "local mode after a missing project");
    });

    await test("saving: edits made after the session ran out belong to their project", async context => {
        const page = await openEditor(context);
        await edit(page, "first");
        await untilSaved(page);
        const id = await page.evaluate(() => currentPresentationId);
        await page.route("**/api/presentations/*/", route =>
            route.request().method() === "PATCH" ? route.fulfill({ status: 401, json: { error: "Authentication required" } }) : route.continue());
        await edit(page, "second");
        await page.waitForFunction(() => _sessionLapsed);
        await edit(page, "third");
        await page.waitForTimeout(1300);
        await page.unroute("**/api/presentations/*/");
        await page.reload({ waitUntil: "networkidle" });
        await ready(page);
        await untilSaved(page);
        assert((await serverText(page, id)) === "third", `server has: ${await serverText(page, id)}`);
    });

    // Imports a one-slide deck file and gives [its project, the text on its first slide].
    const importDeck = (page, name, text) => page.evaluate(async ([name, text]) => {
        const deck = { title: name.replace(/\.json$/, ""), slides: [{ id: "s1", masterId: "none", elements: [testBox(text)] }] };
        await importPresentationJsonFile(new File([JSON.stringify(deck)], name, { type: "application/json" }));
        return [currentPresentationId, state.slides[0].elements[0].content, currentPresentationTitle];
    }, [name, text]);

    await test("import: importing a file again updates its tab only while it was not edited", async context => {
        const page = await openEditor(context);
        const first = await importDeck(page, "deck.json", "version one");
        const again = await importDeck(page, "deck.json", "version two");
        assert(again[0] === first[0] && again[1] === "version two", "an unedited import was not updated in its tab");
        await page.evaluate(() => {
            saveStateToUndo();
            state.slides[0].elements[0].content = "my edits";
            renderSlidesFromState();
        });
        await page.evaluate(() => autosavePresentationNow());
        const other = await importDeck(page, "deck.json", "another file of that name");
        assert(other[0] !== first[0] && other[1] === "another file of that name", "the edited project was reused");
        assert((await serverText(page, first[0])) === "my edits", `the edits were replaced: ${await serverText(page, first[0])}`);
        // Edits that make no undo step (speaker notes) count as well, and so do those of a tab in the background.
        await page.evaluate(() => {
            state.slides[0].notes = "what to say";
            return createNewProject({ offerUndo: false });
        });
        const third = await importDeck(page, "deck.json", "third");
        assert(third[0] !== other[0], "a background tab with edited notes was reused");
    });

    await test("import: a deck that only shares the file's name is left alone", async context => {
        const page = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            setCurrentPresentationTitle("talk");
            testSlides([{ elements: [testBox("made by hand")] }]);
            await autosavePresentationNow();
            const mine = currentPresentationId;
            const zip = new JSZip();
            zip.file("[Content_Types].xml", "<Types/>");
            zip.file("ppt/presentation.xml", '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
            zip.file("ppt/_rels/presentation.xml.rels", '<Relationships><Relationship Id="rId1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>');
            zip.file("ppt/slides/slide1.xml", '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sld>');
            await importPptx(new File([await zip.generateAsync({ type: "blob" })], "talk.pptx"));
            return { mine, now: currentPresentationId, title: currentPresentationTitle };
        });
        assert(outcome.now !== outcome.mine, "the import went into the hand-made deck");
        assert(/^talk .*imported/.test(outcome.title), `title: ${outcome.title}`);
        assert((await serverText(page, outcome.mine)) === "made by hand", "the hand-made deck was replaced");
    });

    await test("content: long text, notes, embeds and equations are saved whole", async context => {
        const page = await openEditor(context);
        const cut = await page.evaluate(async () => {
            const long = (n, end) => "word ".repeat(n / 5) + end;
            const box = (id, type, content, extra) => testBox(content, { id, type, ...extra });
            const contents = {
                el_text: `<p>${long(60000, "END")}</p>`,
                el_html: `<script>const data="${long(3000000, "END")}"</script>`,
                el_eq: `<span class="katex">${long(60000, "END")}</span>`,
                el_mol: long(3000000, "END"),
            };
            testSlides([{ notes: long(60000, "END"), elements: [
                box("el_text", "text", contents.el_text), box("el_html", "html", contents.el_html),
                box("el_eq", "equation", contents.el_eq, { latexSrc: "x" }), box("el_mol", "molecule", contents.el_mol),
                box("el_list", "text", [{ html: long(60000, "END"), level: 0 }]),
            ] }]);
            await autosavePresentationNow();
            const [slide] = (await testServerDeck()).state.slides;
            return [
                ...slide.elements.filter(el => !JSON.stringify(el.content).includes("END")).map(el => el.id),
                ...(slide.notes.endsWith("END") ? [] : ["notes"]),
            ];
        });
        assert(!cut.length, `cut on save: ${cut}`);
    });

    // The deck inside a viewer bundle of the open project.
    const viewerDeck = page => page.evaluate(async () => {
        const bundle = await JSZip.loadAsync(await buildViewerBundle({ includeVendor: false }));
        const html = await bundle.file("index.html").async("string");
        return JSON.parse(new DOMParser().parseFromString(html, "text/html").getElementById("presentation-data").textContent);
    });

    await test("viewer: speaker notes are not in shared links or the Web ZIP", async context => {
        const page = await openEditor(context);
        await page.evaluate(() => testSlides([{ notes: "do not mention the failed run", elements: [testBox("shown")] }]));
        const deck = JSON.stringify(await viewerDeck(page));
        assert(deck.includes("shown") && !deck.includes("failed run"), "the notes are in the viewer");
        assert(await page.evaluate(() => state.slides[0].notes === "do not mention the failed run"), "the project's own notes are gone");
    });

    await test("viewer: markup carried in a deck file does not run there", async context => {
        const page = await openEditor(context);
        await page.evaluate(() => testSlides([{ elements: [
            testBox("", { id: "el_pic", type: "image", content: "/media/assets/none.png", diagramSvg: '<img src="x" onerror="window.pwned=1">', diagramRevealSteps: [] }),
            testBox("", { id: "el_flow", type: "mermaid", svgContent: '<svg xmlns="http://www.w3.org/2000/svg"><g id="ok"/><script>1</script></svg>',
                graphDocument: { nodes: [{ id: "A", label: "A" }], edges: [], presentationState: { activePreset: "branch-reveal" } } }),
        ] }]));
        const [picture, flow] = (await viewerDeck(page)).slides[0].elements;
        assert(!("diagramSvg" in picture), "the deck's own markup reached the viewer");
        assert(/data-node-id="A"/.test(flow.diagramSvg) && !/script/.test(flow.diagramSvg), `the app's own drawing: ${flow.diagramSvg}`);
    });

    await test("viewer: slides after a hidden one keep their own layout", async context => {
        const page = await openEditor(context);
        const outcome = await page.evaluate(() => {
            state.presentationTheme = "graphite";
            testSlides([{ masterId: "title" }, { masterId: "section", hidden: true }, { masterId: "content" }, { masterId: "none" }]);
            const theme = getPresentationTheme();
            const decorations = elements => elements.filter(el => el.isMasterElement).map(el => el.id.replace(/^zip_\d+_/, "")).join();
            const wanted = state.slides.map((slide, i) => [slide.id, slide.hidden, decorations(buildMasterSlideElements(slide, i, theme))])
                .filter(([, hidden]) => !hidden).map(([id, , found]) => [id, found]);
            const got = createZipViewerState(getPersistableState(), theme).slides.map(slide => [slide.id, decorations(slide.elements)]);
            return { wanted: JSON.stringify(wanted), got: JSON.stringify(got) };
        });
        assert(/master_/.test(outcome.wanted) && outcome.got === outcome.wanted, `wanted ${outcome.wanted}\n  got    ${outcome.got}`);
    });

    await test("export: uploaded pictures and slide backgrounds travel inside the JSON file", async context => {
        const page = await openEditor(context);
        const outcome = await page.evaluate(async () => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 8;
            const picture = await new Promise(resolve => canvas.toBlob(resolve));
            const { url } = await _uploadAssetFile(new File([picture], "a.png", { type: "image/png" }));
            testSlides([{ background: { type: "image", content: url }, elements: [testBox(url, { type: "image" })] }]);
            const deck = JSON.parse(JSON.stringify(state));
            await inlineUploadedFilesForExport(deck);
            await importPresentationJsonFile(new File([JSON.stringify(deck)], "elsewhere.json"));
            const [slide] = (await testServerDeck()).state.slides;
            return { url, found: [slide.background.content, slide.elements[0].content].map(text => text.slice(0, 22)) };
        });
        assert(/^\/media\/assets\//.test(outcome.url) && outcome.found.every(text => text === "data:image/png;base64,"), JSON.stringify(outcome));
    });

    await test("import: a file that is not a deck changes nothing", async context => {
        const page = await openEditor(context);
        await edit(page, "my work");
        await untilSaved(page);
        const outcome = await page.evaluate(async () => {
            const before = [currentPresentationId, (await listSavedProjects()).length];
            const files = ['{"slides":"oops"}', '{"slides":[]}', '{"slides":[null]}', "null", "[1]", "not json", '{"slides":[{"id":"s","elements":"x"}]}'];
            for (const text of files.slice(0, -1)) await importPresentationJsonFile(new File([text], "bad.json"));
            const after = [currentPresentationId, (await listSavedProjects()).length];
            const text = state.slides[0].elements[0].content;
            await importPresentationJsonFile(new File([files.at(-1)], "odd.json")); // a deck, with one odd slide
            addSlide();
            return { before: before.join(), after: after.join(), text, slides: state.slides.length };
        });
        assert(outcome.before === outcome.after && outcome.text === "my work", JSON.stringify(outcome));
        assert(outcome.slides === 2, `the editor broke on an odd slide: ${JSON.stringify(outcome)}`);
    });

    await test("molecules: a trajectory that could not be reached stays in the deck", async context => {
        const page = await openEditor(context);
        await addMoleculeHelpers(page);
        await page.route("**/*.dcd", route => route.abort());
        await page.evaluate(async () => testSlides([{ elements: [await testMolecule()] }]));
        const away = await drawnMolecule(page);
        await page.waitForTimeout(500);
        assert(away.atoms === 2 && away.frames === 0 && /could not be loaded/.test(away.status), JSON.stringify(away));
        assert(await page.evaluate(() => state.slides[0].elements[0].moleculeTrajectory?.name === "swing.dcd"), "one lost request removed the trajectory");
        await page.unroute("**/*.dcd");
        const viewer = page.frameLocator(".slides .molecule-embed-frame");
        await viewer.getByRole("button", { name: "Retry trajectory" }).click();
        await viewer.locator("#traj-play").waitFor();
        assert((await drawnMolecule(page)).frames === 3, "Retry did not load the restored file");
        await page.evaluate(async () => autosavePresentationNow());
        const id = await page.evaluate(() => currentPresentationId);
        await page.reload({ waitUntil: "networkidle" });
        await ready(page);
        await page.evaluate(id => loadProjectById(id), id);
        const back = await drawnMolecule(page);
        assert(back.frames === 3, JSON.stringify(back));
    });

    await test("export: a molecule's trajectory and large structure travel inside the JSON file", async context => {
        const page = await openEditor(context);
        await addMoleculeHelpers(page);
        const outcome = await page.evaluate(async () => {
            const large = testPdb + "REMARK padding\n".repeat(150000); // over the 2 MB kept in the deck
            const structure = (await _uploadAssetFile(new File([large], "large.pdb"))).url;
            const molecule = await testMolecule();
            testSlides([{ elements: [{ ...molecule, content: structure, moleculeSourceType: "url" }] }]);
            const file = JSON.parse(JSON.stringify(state));
            const leftOut = await inlineUploadedFilesForExport(file);
            const text = JSON.stringify(file);
            const tooSmall = await inlineUploadedFilesForExport(JSON.parse(JSON.stringify(state)), 5000);
            window.testFile = text;
            await importPresentationJsonFile(new File([text], "elsewhere.json"));
            const el = (await testServerDeck()).state.slides[0].elements[0];
            return {
                leftOut, tooSmall, links: /media\/assets/.test(text), before: [structure, molecule.moleculeTrajectory.url],
                after: [el.content, el.moleculeTrajectory.url], same: (await (await fetch(el.content)).text()) === large,
            };
        });
        assert(!outcome.leftOut.length && !outcome.links, `left out of the file: ${JSON.stringify(outcome)}`);
        assert(outcome.tooSmall.join() === "two.pdb", `a full file does not say what is missing: ${outcome.tooSmall}`);
        assert(outcome.same && outcome.after.every((url, i) => /^\/media\/assets\//.test(url) && url !== outcome.before[i]), JSON.stringify(outcome));
        const drawn = await drawnMolecule(page);
        assert(drawn.atoms === 2 && drawn.frames === 3, JSON.stringify(drawn));
        // Where the files cannot be stored they stay in the deck, and still play.
        await page.route("**/api/assets/upload/", route => route.fulfill({ status: 413, json: { error: "Asset storage quota exceeded" } }));
        await page.evaluate(async () => {
            const deck = JSON.parse(testFile);
            deck.slides[0].elements[0].content = testPdb;
            deck.slides[0].elements[0].id = "el_other";
            await importPresentationJsonFile(new File([JSON.stringify(deck)], "full.json"));
        });
        const inline = await drawnMolecule(page);
        assert(inline.frames === 3 && (await page.evaluate(() => state.slides[0].elements[0].moleculeTrajectory.url.startsWith("data:"))), JSON.stringify(inline));
    });

    await test("import: one file that cannot be stored does not stop the others", async context => {
        const page = await openEditor(context);
        await addMoleculeHelpers(page);
        await page.route("**/api/assets/upload/", route =>
            /filename="[^"]*\.mp4"/.test(route.request().postDataBuffer().toString("latin1"))
                ? route.fulfill({ status: 413, json: { error: "File is too large" } })
                : route.continue());
        const outcome = await page.evaluate(async () => {
            const molecule = await testMolecule();
            testSlides([{ elements: [testBox("data:video/mp4;base64,AAAA", { id: "el_vid", type: "video" }), molecule] }]);
            const deck = JSON.parse(JSON.stringify(state));
            await inlineUploadedFilesForExport(deck);
            await importPresentationJsonFile(new File([JSON.stringify(deck)], "two-files.json"));
            const [video, stored] = (await testServerDeck()).state.slides[0].elements;
            return {
                video: video.content.slice(0, 15), trajectory: stored.moleculeTrajectory.url.slice(0, 14),
                said: [...document.querySelectorAll(".notification")].map(note => note.textContent).join(" | "),
            };
        });
        assert(outcome.trajectory === "/media/assets/", `the trajectory after it was not stored: ${JSON.stringify(outcome)}`);
        assert(outcome.video === "data:video/mp4;" && /a video \(File is too large\)/.test(outcome.said), JSON.stringify(outcome));
    });

    // --- end of tests ---
    await browser.close();
    console.log(`\n${results.passed} passed, ${results.failed} failed`);
    process.exit(results.failed ? 1 : 0);
})();
