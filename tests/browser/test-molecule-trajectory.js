// Requires a local app. Generates a tiny PDB/DCD fixture unless MOLECULE_TEST_DATASET
// points to a folder containing protein.pdb and path_protein.dcd. No project is saved.
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert/strict");

const COMPRESSED_XTC = "AAAHywAAAAwAAAAAAAAAAECgAAAAAAAAAAAAAAAAAABAoAAAAAAAAAAAAAAAAAAAQKAAAAAAAAxEegAAAAAAAAAAAAAAAAAAAAAQVAAAAAAAAAAAAAAAGgAAACMABC+Bi+BROhImw8v9OhQWRUoABJBC42U7oFU0qQlKJwSRAAAAAAfLAAAADAAAAAEAAAAAQKAAAAAAAAAAAAAAAAAAAECgAAAAAAAAAAAAAAAAAABAoAAAAAAADER6AAAAAAAAAAAAyAAAAAAAABBUAAAAyAAAAAAAAAAaAAAAIwAEL4GL4FE6EibDy/06FBZFSgAEkELjZTugVTSpCUonBJEAAAAAB8sAAAAMAAAAAgAAAABAoAAAAAAAAAAAAAAAAAAAQKAAAAAAAAAAAAAAAAAAAECgAAAAAAAMRHoAAAAAAAAAAAGQAAAAAAAAEFQAAAGQAAAAAAAAABoAAAAjAAQvgYvgUToSJsPL/ToUFkVKAASQQuNlO6BVNKkJSicEkQAA";

function createFixture(directory) {
    const atoms = 4, frames = 24;
    const record = body => {
        const block = Buffer.alloc(body.length + 8);
        block.writeInt32LE(body.length); body.copy(block, 4);
        block.writeInt32LE(body.length, body.length + 4);
        return block;
    };
    const header = Buffer.alloc(84);
    header.write("CORD"); header.writeInt32LE(frames, 4);
    header.writeInt32LE(1, 12); header.writeFloatLE(1, 40); header.writeInt32LE(24, 80);
    const title = Buffer.alloc(84, 32); title.writeInt32LE(1);
    title.write("SlideHelix generated trajectory test", 4);
    const count = Buffer.alloc(4); count.writeInt32LE(atoms);
    const records = [record(header), record(title), record(count)];
    for (let frame = 0; frame < frames; frame++) {
        for (let axis = 0; axis < 3; axis++) {
            const coordinates = Buffer.alloc(atoms * 4);
            for (let atom = 0; atom < atoms; atom++) {
                const value = axis === 0 ? atom * 3.8 : axis === 1 ? Math.sin(atom + frame / 5) * (atom + 1) : atom * atom * 0.4;
                coordinates.writeFloatLE(value, atom * 4);
            }
            records.push(record(coordinates));
        }
    }
    const pdb = Array.from({ length: atoms }, (_, atom) => {
        const serial = String(atom + 1).padStart(5), residue = String(atom + 1).padStart(4);
        const coordinates = [atom * 3.8, Math.sin(atom) * (atom + 1), atom * atom * 0.4].map(x => x.toFixed(3).padStart(8)).join("");
        return `ATOM  ${serial}  CA  ALA A${residue}    ${coordinates}  1.00  0.00           C`;
    }).join("\n") + "\nTER\nEND\n";
    fs.writeFileSync(path.join(directory, "protein.pdb"), pdb);
    fs.writeFileSync(path.join(directory, "path_protein.dcd"), Buffer.concat(records));
    // XTC stores up to nine atoms as raw, big-endian xyz triples in nm.
    const xtc = Array.from({ length: 3 }, (_, index) => {
        const block = Buffer.alloc(56 + atoms * 12);
        block.writeInt32BE(1995);
        block.writeInt32BE(atoms, 4);
        block.writeInt32BE(index * 10, 8);
        block.writeFloatBE(5 + index * 2.5, 12);
        block.writeInt32BE(atoms, 52);
        for (let i = 0; i < atoms; i++) {
            block.writeFloatBE(i * 0.38, 56 + i * 12);
            block.writeFloatBE(index * 0.1, 60 + i * 12);
            block.writeFloatBE(i * 0.05, 64 + i * 12);
        }
        return block;
    });
    fs.writeFileSync(path.join(directory, "small.xtc"), Buffer.concat(xtc));
    fs.writeFileSync(path.join(directory, "small-cut.xtc"), Buffer.concat(xtc).subarray(0, -20));
    // The same DCD with a stale frame count in its header, as an interrupted or extended run leaves it.
    const stale = Buffer.concat(records);
    stale.writeInt32LE(5, 8);
    fs.writeFileSync(path.join(directory, "stale-count.dcd"), stale);
    // GROMACS TRR with positions in every second frame and velocities in all of them (nstxout = 2 * nstvout).
    const trr = Array.from({ length: 6 }, (_, index) => {
        const bytes = atoms * 12, positions = index % 2 ? 0 : bytes;
        const block = Buffer.alloc(24 + 52 + 8 + 36 + positions + bytes);
        [1993, 13, 12].forEach((value, i) => block.writeInt32BE(value, i * 4));
        block.write("GMX_trn_file", 12);
        [0, 0, 36, 0, 0, 0, 0, positions, bytes, 0, atoms, index, 0].forEach((value, i) => block.writeInt32BE(value, 24 + i * 4));
        block.writeFloatBE(index * 2, 76);
        for (let i = 0; positions && i < atoms; i++) block.writeFloatBE(i * 0.38 + index, 120 + i * 12);
        return block;
    });
    fs.writeFileSync(path.join(directory, "velocities.trr"), Buffer.concat(trr));
    // Twelve atoms and three compressed frames written by MDAnalysis, whole and cut inside the last frame.
    const compressed = Buffer.from(COMPRESSED_XTC, "base64");
    fs.writeFileSync(path.join(directory, "compressed.xtc"), compressed);
    fs.writeFileSync(path.join(directory, "compressed-cut.xtc"), compressed.subarray(0, -20));
}

(async () => {
    const temporary = process.env.MOLECULE_TEST_DATASET ? null : fs.mkdtempSync(path.join(os.tmpdir(), "slideforge-trajectory-"));
    const dataset = process.env.MOLECULE_TEST_DATASET || temporary;
    if (temporary) createFixture(temporary);
    let browser;
    try {
        const pdbPath = path.join(dataset, "protein.pdb"), dcdPath = path.join(dataset, "path_protein.dcd");
        const atoms = fs.readFileSync(pdbPath, "utf8").split(/\r?\n/).filter(line => /^(ATOM  |HETATM)/.test(line)).length;
        const header = Buffer.alloc(8), descriptor = fs.openSync(dcdPath, "r");
        try { fs.readSync(descriptor, header, 0, 8, 8); } finally { fs.closeSync(descriptor); }
        const frames = header.readInt32LE(0);
        assert(frames >= 15, "Test requires at least 15 frames");
        browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
        const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/media/__trajectory_test/*", route => {
            const name = new URL(route.request().url()).pathname.split("/").pop();
            if (!["protein.pdb", "path_protein.dcd", "small.xtc", "small-cut.xtc", "compressed.xtc", "compressed-cut.xtc", "stale-count.dcd", "velocities.trr"].includes(name)) return route.abort();
            return route.fulfill({ path: path.join(dataset, name), contentType: "application/octet-stream" });
        });
        await page.goto(process.env.SLIDEFORGE_TEST_URL || "http://127.0.0.1:8076/", { waitUntil: "networkidle" });
        const detected = await page.evaluate(async () => {
            const scan = async (name, text) => (await readMoleculeStructure(new File([text], "test." + name), name)).multi;
            const xyz = "2\r\nframe\r\nH 0 0 0\r\nO 0 0 1\r\n";
            const gro = "Frame\n1\n    1MOL      H    1   0.100   0.200   0.300\n1 1 1\n";
            const first = "HETATM    1  O   HOH A   1       0.000   0.000   0.000\n";
            const large = first + "REMARK padding\n".repeat(150000) + "END\n";
            return Promise.all([scan("xyz", xyz), scan("xyz", xyz + xyz), scan("gro", gro), scan("gro", gro + gro),
                scan("pdb", large), scan("pdb", large + first)]);
        });
        assert.deepEqual(detected, [false, true, false, true, false, true], "Frame detection failed");
        await page.evaluate(() => {
            const data = {
                ...createMoleculeElementData({ sourceUrl: "/media/__trajectory_test/protein.pdb", name: "Trajectory test" }),
                id: "trajectory-usability",
                moleculeTrajectory: { url: "/media/__trajectory_test/path_protein.dcd", format: "dcd" },
                moleculePlayback: { autoplay: true, fps: 12, startFrame: 10 },
            };
            const host = document.createElement("iframe");
            host.id = "trajectory-test";
            host.style.cssText = "position:fixed;inset:0;width:900px;height:650px;z-index:2147483647;background:white";
            applyMoleculeEmbedSandbox(host); attachMoleculeDataBridge(host, data);
            const section = document.createElement("section");
            document.body.append(section);
            host.srcdoc = buildMoleculeEmbedSrcdoc(data); section.append(host);
        });
        const host = page.locator("#trajectory-test");
        const viewer = await (await host.elementHandle()).contentFrame();
        await viewer.locator("#trajectory-panel").waitFor({ state: "visible", timeout: 30000 }).catch(async error => {
            console.error("Viewer diagnostics", errors, await viewer.locator("#status").textContent()); throw error;
        });
        const info = await viewer.evaluate(() => ({ atoms: sfMoleculeViewer.component().structure.atomCount, frames: sfMoleculeViewer.trajectory().frameCount }));
        assert.deepEqual(info, { atoms, frames });

        // Assert the actual NGL frame and atom coordinates, not just optimistic UI values.
        async function settled(index) {
            await viewer.waitForFunction(expected => {
                const trajectory = sfMoleculeViewer.trajectory(), structure = sfMoleculeViewer.component().structure;
                return document.getElementById("trajectory-panel").getAttribute("aria-busy") !== "true"
                    && trajectory.currentFrame === expected && trajectory.structure.trajectory?.frame === expected
                    && Number(document.getElementById("traj-number").value) === expected + 1;
            }, index);
            const correct = await viewer.evaluate(expected => {
                const trajectory = sfMoleculeViewer.trajectory(), structure = sfMoleculeViewer.component().structure;
                const coordinates = trajectory.frameCache[expected], store = structure.atomStore;
                if (!coordinates) return false;
                return [0, Math.floor(store.count / 2), store.count - 1].every(atom =>
                    ["x", "y", "z"].every((axis, offset) => Math.abs(store[axis][atom] - coordinates[atom * 3 + offset]) < 1e-4));
            }, index);
            assert(correct, "Displayed atom coordinates do not match confirmed frame " + index);
            assert.equal(await viewer.locator("#traj-frame").getAttribute("aria-valuetext"), `Frame ${index + 1} of ${frames}`);
        }
        const lifecycle = (active, presenting) => host.evaluate((node, message) => node.contentWindow.postMessage(message, "*"),
            { type: "pptmaker:molecule:lifecycle", active, presenting });
        const click = name => viewer.getByRole("button", { name, exact: true }).click();
        await settled(9);
        assert.equal(await viewer.locator("#traj-speed-label").textContent(), "12 FPS");
        if (temporary) {
            const update = playback => host.evaluate((node, settings) => node.contentWindow.postMessage({
                type: "pptmaker:molecule:update", playback: normalizeMoleculePlayback(settings),
            }, "*"), playback);
            const compact = await page.evaluate(async () => {
                const el = { type: "molecule", moleculeTrajectory: {
                    url: "/media/__trajectory_test/path_protein.dcd", format: "dcd", first: 2, last: 14, stride: 2,
                }, moleculePlayback: { first: 2, last: 5, startFrame: 3, compactExport: true } };
                const result = await processStateAssets({ slides: [{ elements: [el] }] });
                const copy = result.processedState.slides[0].elements[0];
                const data = atob(copy.moleculeTrajectory.url.split(",")[1]);
                const file = await indexMoleculeTrajectory(new Blob([Uint8Array.from(data, c => c.charCodeAt(0))]), "dcd");
                return [el.moleculeTrajectory.first, file.count, copy.moleculeTrajectory.originalFirst,
                    copy.moleculeTrajectory.originalStep, copy.moleculePlayback.startFrame, (await file.read(3))[1]];
            });
            assert.deepEqual(compact.slice(0,5), [2,4,4,2,2]);
            assert(Math.abs(compact[5] - Math.sin(9 / 5)) < 1e-4);
            const repaired = await page.evaluate(() => {
                const unwrap = moleculeBondUnwrapper({ atomCount: 4, bondStore: {
                    count: 2, atomIndex1: [1,0], atomIndex2: [2,1],
                } });
                const xyz = [11,9,0, 9,0,0, 0,1,0, 6,3,0];
                unwrap(xyz, [10,0,0, 2,10,0, 0,0,10]);
                return xyz;
            });
            assert.deepEqual(repaired, [11,9,0, 11,10,0, 12,11,0, 6,3,0], "Triclinic bond repair changed a separate fragment");
            await update({ fps: 1, smooth: true, startFrame: 10 });
            await viewer.waitForFunction(() => document.getElementById("traj-speed").value === "1");
            await click("Play or pause trajectory");
            await viewer.waitForFunction(() => {
                const t = sfMoleculeViewer.trajectory();
                return Math.abs(sfMoleculeViewer.component().structure.atomStore.y[0] - t.frameCache[t.currentFrame][1]) > 0.001;
            });
            await click("Play or pause trajectory");
            // A slow machine may be a frame further by now: whichever it is, the pause returns to its exact coordinates.
            await settled(await viewer.evaluate(() => sfMoleculeViewer.trajectory().currentFrame));
            await update({ fps: 60, startFrame: 10, fitSelection: "chain A and resid 1-3", align: true });
            await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().selectionIndices.length === 3);
            assert.equal(await viewer.locator("#traj-speed-label").textContent(), "60 FPS");
            await viewer.selectOption("#traj-metric", "rmsd");
            await viewer.waitForFunction(() => document.getElementById("traj-stat").textContent.includes("peak"));
            await viewer.selectOption("#traj-metric", "gyration");
            await viewer.waitForFunction(() => document.getElementById("traj-stat").textContent.includes("equal weights"));
            const rg = await viewer.evaluate(() => {
                const xyz = sfMoleculeViewer.trajectory().frameCache[9];
                let sum = 0;
                // Independent pair-distance formula for three equal weights.
                for (let i = 0; i < 3; i++) for (let j = i+1; j < 3; j++) {
                    for (let k = 0; k < 3; k++) sum += (xyz[3*i+k] - xyz[3*j+k]) ** 2;
                }
                return Math.sqrt(sum / 9).toFixed(2);
            });
            assert((await viewer.locator("#traj-stat").textContent()).includes(rg + " Å at 10"));
            await viewer.selectOption("#traj-metric", "");
            await update({ fps: 15, startFrame: 7, reverse: true, first: 4, last: 7, mode: "once", sync: true });
            await settled(6);
            await click("Play or pause trajectory"); await settled(3);
            assert.equal(await viewer.locator("#traj-play").textContent(), "Play");
            await host.evaluate(node => {
                const data = {
                    ...createMoleculeElementData({ sourceUrl: "/media/__trajectory_test/protein.pdb" }),
                    moleculeTrajectory: { url: "/media/__trajectory_test/path_protein.dcd", format: "dcd", first: 2, last: 14, stride: 2 },
                    moleculePlayback: { sync: true },
                };
                const next = document.createElement("iframe");
                next.id = "second-test";
                applyMoleculeEmbedSandbox(next);
                attachMoleculeDataBridge(next, data);
                next.srcdoc = buildMoleculeEmbedSrcdoc(data);
                node.after(next);
            });
            const second = page.locator("#second-test");
            const other = await (await second.elementHandle()).contentFrame();
            await other.locator("#traj-play").waitFor();
            await click("Last frame"); await settled(6);
            await other.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 6, null, { timeout: 5000 });
            assert.equal(await other.locator("#traj-source").textContent(), "File 14");
            const y = await other.evaluate(() => sfMoleculeViewer.component().structure.atomStore.y[0]);
            assert(Math.abs(y - Math.sin(13 / 5)) < 1e-4, "Stride did not select the expected source frame");
            await second.evaluate(node => { node._moleculeDataBridgeCleanup(); node.remove(); });
            await update({ autoplay: true, fps: 12, startFrame: 10, advance: true });
            await settled(9);
            await click("Inspect");
            await viewer.locator("#mol-search").evaluate(input => {
                input.value = "A ALA3";
                input.dispatchEvent(new Event("input"));
            });
            assert.equal(await viewer.locator("#mol-residues option").count(), 2);
            await viewer.locator("#inspect-name").fill("View ten");
            await click("Save view");
            const pick = async index => {
                // A click makes the view glide to the atom: read the next atom's place once the view is still.
                await viewer.waitForFunction(() => sfMoleculeViewer.stage().animationControls.paused);
                const position = await viewer.evaluate(i => {
                    const atom = sfMoleculeViewer.component().structure.getAtomProxy(i);
                    const stage = sfMoleculeViewer.stage();
                    const p = stage.viewerControls.getPositionOnCanvas(atom.positionToVector3());
                    return { x: Math.round(p.x), y: Math.round(stage.viewer.height - p.y) };
                }, index);
                await viewer.locator("#viewer canvas").first().click({ position, timeout: 3000 });
            };
            await pick(2);
            await viewer.locator("#inspect-result").filter({ hasText: "ALA3" }).waitFor({ timeout: 3000 });
            await click("Add label");
            await pick(1); await click("Add label");
            await viewer.locator("#inspect-mode").selectOption("distance");
            await pick(2); await pick(3);
            await viewer.locator("#inspect-result").filter({ hasText: "Å" }).waitFor({ timeout: 3000 });
            const distance = await viewer.locator("#inspect-result").textContent();
            await click("First frame"); await settled(0);
            assert.notEqual(await viewer.locator("#inspect-result").textContent(), distance, "Inspector kept a stale distance");
            await viewer.selectOption("#traj-metric", "distance");
            await viewer.waitForFunction(() => document.getElementById("traj-stat").textContent.includes("First distance"));
            await viewer.selectOption("#traj-metric", "");
            await viewer.locator("#traj-number").fill("10");
            await viewer.locator("#traj-number").press("Enter"); await settled(9);
            await viewer.locator("#inspect-mode").selectOption("angle");
            await pick(1); await pick(2); await pick(3);
            await viewer.locator("#inspect-result").filter({ hasText: "°" }).waitFor({ timeout: 3000 });
            await click("Inspect");
            await click("First frame"); await settled(0);
            await viewer.locator("#mol-views").selectOption("");
            await viewer.locator("#mol-views").selectOption("0");
            await settled(9);
            await update({ autoplay: true, fps: 12, startFrame: 10 });
        }
        for (const [name, index] of [["Next frame", 10], ["Previous frame", 9], ["Last frame", frames - 1], ["First frame", 0]]) {
            await click(name); await settled(index);
        }
        const jump = Math.min(800, frames);
        await viewer.locator("#traj-number").fill(String(jump)); await viewer.locator("#traj-number").press("Enter");
        await settled(jump - 1);
        const focus = active => host.evaluate((node, active) => node.contentWindow.postMessage({
            type: "pptmaker:molecule:lifecycle", active, presenting: true, onScreen: true,
        }, "*"), active);
        await focus(true);
        await viewer.locator("#traj-play").filter({ hasText: "Pause" }).waitFor();
        if (await viewer.evaluate(() => document.fullscreenEnabled)) {
            await click("Fullscreen molecule");
            await viewer.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 3000 });
            await click("Exit fullscreen");
            await viewer.waitForFunction(() => !document.fullscreenElement, null, { timeout: 3000 });
        }
        await click("First frame"); await settled(0);
        await focus(false); await focus(true);
        await page.waitForTimeout(180);
        await settled(0);
        assert.equal(await viewer.locator("#traj-play").textContent(), "Play");
        await lifecycle(true, false);
        await lifecycle(false, true);
        assert.equal(await viewer.locator("#traj-play").textContent(), "Play", "Hidden slide started autoplay");
        await lifecycle(true, true);
        await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame > 9 && document.getElementById("traj-play").textContent === "Pause");
        await lifecycle(false, true);
        await viewer.waitForFunction(() => document.getElementById("trajectory-panel").getAttribute("aria-busy") !== "true");
        const stopped = await viewer.evaluate(() => sfMoleculeViewer.trajectory().currentFrame);
        await page.waitForTimeout(200); await settled(stopped);
        await lifecycle(true, true);
        await viewer.locator("#traj-play").filter({ hasText: "Pause" }).waitFor();
        await click("Next frame");
        assert.equal(await viewer.locator("#traj-play").textContent(), "Play", "Stepping must pause");
        await viewer.locator("#traj-play").click(); await lifecycle(true, false);
        await viewer.waitForFunction(() => document.getElementById("trajectory-panel").getAttribute("aria-busy") !== "true");
        const exited = await viewer.evaluate(() => sfMoleculeViewer.trajectory().currentFrame);
        await page.waitForTimeout(200); await settled(exited);
        assert.equal(await viewer.locator("#traj-play").textContent(), "Play");
        await viewer.evaluate(() => { window.testTrajectory = sfMoleculeViewer.trajectory(); });
        const starting = Math.min(100, frames);
        await host.evaluate((node, startFrame) => node.contentWindow.postMessage({
            type: "pptmaker:molecule:update", playback: { autoplay: false, fps: 18, startFrame },
        }, "*"), starting);
        await settled(starting - 1);
        assert(await viewer.evaluate(() => Object.keys(sfMoleculeViewer.trajectory().frameCache).length <= 8), "Unbounded frame cache");
        assert.equal(await viewer.locator("#traj-speed-label").textContent(), "18 FPS");
        assert(await viewer.evaluate(() => sfMoleculeViewer.trajectory() === window.testTrajectory), "Settings reloaded trajectory");

        await viewer.locator("#traj-mode").selectOption("once");
        await click("Last frame"); await settled(frames - 1);
        await click("Previous frame"); await settled(frames - 2);
        await click("Play or pause trajectory"); await settled(frames - 1);
        assert.equal(await viewer.locator("#traj-play").textContent(), "Play", "Once must stop on the last frame");
        await viewer.locator("#traj-mode").selectOption("ping-pong");
        await viewer.evaluate(() => {
            window.seen = [];
            testTrajectory.signals.frameChanged.add(index => window.seen.push(index));
        });
        await click("Play or pause trajectory");
        await viewer.waitForFunction(() => seen.length >= 2);
        await click("Play or pause trajectory");
        assert.deepEqual(await viewer.evaluate(() => seen.slice(0, 2)), [frames - 2, frames - 3]);
        await viewer.locator("#traj-mode").selectOption("loop");
        await viewer.locator("#traj-number").fill(String(starting));
        await viewer.locator("#traj-number").press("Enter"); await settled(starting - 1);

        // Hold real NGL calls until explicitly released. This deterministically simulates slow loads.
        await viewer.evaluate(() => {
            const trajectory = sfMoleculeViewer.trajectory(), original = trajectory.setFrame;
            window.loadGate = { calls: [], waiting: [], active: 0, maximum: 0 };
            trajectory.setFrame = function(index, callback) {
                const gate = window.loadGate;
                gate.calls.push(index); gate.active++; gate.maximum = Math.max(gate.maximum, gate.active);
                gate.waiting.push(() => original.call(this, index, () => { gate.active--; callback?.(); }));
                return this;
            };
            window.releaseFrame = () => {
                const next = window.loadGate.waiting.shift();
                if (!next) throw Error("No held frame to release");
                next();
            };
        });
        const seek = indexes => viewer.evaluate(values => {
            const slider = document.getElementById("traj-frame");
            for (const index of values) { slider.value = String(index); slider.dispatchEvent(new Event("input")); }
        }, indexes);
        await seek([2, 5, 8, 11]);
        await viewer.evaluate(() => {
            const stage = sfMoleculeViewer.stage(), original = stage.makeImage;
            stage.makeImage = function(...args) {
                window.snapshotFrame = sfMoleculeViewer.trajectory().currentFrame;
                return original.apply(this, args);
            };
        });
        await host.evaluate(node => { window.snapshot = requestMoleculeSnapshot(node, 10000, { factor: 1 }); });
        assert.deepEqual(await viewer.evaluate(() => loadGate.calls), [2], "Concurrent seek requests");
        assert.equal(await viewer.locator("#traj-number").inputValue(), String(starting), "UI advanced before coordinates loaded");
        await viewer.evaluate(() => releaseFrame());
        assert.deepEqual(await viewer.evaluate(() => loadGate.calls), [2, 11], "Seeks did not coalesce to latest target");
        assert.equal(await viewer.evaluate(() => sfMoleculeViewer.trajectory().currentFrame), 2);
        await viewer.evaluate(() => releaseFrame()); await settled(11);
        assert(await page.evaluate(async () => (await window.snapshot)?.startsWith("data:image/png")), "No snapshot returned");
        assert.equal(await viewer.evaluate(() => window.snapshotFrame), 11, "Export used an unfinished seek");
        assert.equal(await viewer.evaluate(() => loadGate.maximum), 1, "Overlapping NGL frame loads");

        await viewer.evaluate(() => {
            for (let step = 0; step < 3; step++) document.getElementById("traj-next").click();
        });
        assert.deepEqual(await viewer.evaluate(() => loadGate.calls), [2, 11, 12], "Rapid steps overlapped loads");
        await viewer.evaluate(() => releaseFrame());
        assert.deepEqual(await viewer.evaluate(() => loadGate.calls), [2, 11, 12, 14], "Rapid steps lost their latest target");
        await viewer.evaluate(() => releaseFrame()); await settled(14);

        // A paused or hidden viewer discards the queued seek, while allowing its in-flight load to finish.
        await seek([3, 7]); await lifecycle(false, false);
        await viewer.evaluate(() => releaseFrame()); await settled(3);
        assert.deepEqual(await viewer.evaluate(() => loadGate.calls), [2, 11, 12, 14, 3], "Hidden slide drained queued seek");
        await lifecycle(true, false);
        await viewer.locator("#traj-play").click();
        await viewer.waitForFunction(() => loadGate.waiting.length === 1);
        const callsBefore = await viewer.evaluate(() => loadGate.calls.length);
        await page.waitForTimeout(200);
        assert.equal(await viewer.evaluate(() => loadGate.calls.length), callsBefore, "Playback overlapped a slow frame");
        // Check within the same browser task to avoid a timing-sensitive round trip.
        const callsAfterRelease = await viewer.evaluate(() => { releaseFrame(); return loadGate.calls.length; });
        assert.equal(callsAfterRelease, callsBefore, "Completion caused a catch-up burst");
        await viewer.waitForFunction(() => loadGate.waiting.length === 1);
        await viewer.locator("#traj-play").click(); // pause while one request is held
        await viewer.evaluate(() => releaseFrame());
        const paused = await viewer.evaluate(() => sfMoleculeViewer.trajectory().currentFrame);
        await page.waitForTimeout(200); await settled(paused);
        assert.equal(await viewer.evaluate(() => loadGate.waiting.length), 0, "Paused playback restarted from completion callback");
        assert.equal(await viewer.evaluate(() => loadGate.maximum), 1);

        // Also cover a load failure: keep the last confirmed frame, clear busy state and stop playback.
        await viewer.evaluate(() => {
            sfMoleculeViewer.trajectory().setFrame = () => { throw Error("Injected frame failure"); };
        });
        await click("Next frame"); await settled(paused);
        assert((await viewer.locator("#status").textContent()).includes("Injected frame failure"));
        await host.evaluate(node => { node.style.width = "380px"; node.style.height = "320px"; });
        assert(await viewer.locator("#trajectory-panel").evaluate(node => {
            const box = node.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth && node.scrollWidth <= node.clientWidth;
        }), "Controls overflow a small viewer");
        await click("Collapse playback controls");
        assert(await viewer.locator("#traj-play").isHidden());
        assert(await viewer.locator("#traj-number").isVisible());
        await click("Show playback controls");
        assert(await viewer.locator("#traj-play").isVisible());
        await host.evaluate(node => { node.style.width = "900px"; node.style.height = "650px"; });
        assert.deepEqual(errors, []);
        if (process.env.MOLECULE_TEST_SCREENSHOT) await host.screenshot({ path: process.env.MOLECULE_TEST_SCREENSHOT });
        if (temporary) {
            await host.evaluate(node => {
                const data = {
                    ...createMoleculeElementData({ sourceUrl: "/media/__trajectory_test/protein.pdb" }),
                    moleculeTrajectory: { url: "/media/__trajectory_test/small.xtc", format: "xtc" },
                    moleculePlayback: { sync: true, syncTime: true },
                };
                node._moleculeDataBridgeCleanup?.();
                attachMoleculeDataBridge(node, data);
                node.srcdoc = buildMoleculeEmbedSrcdoc(data);
            });
            await viewer.locator("#traj-time").filter({ hasText: "5 ps" }).waitFor();
            await click("Last frame");
            await viewer.locator("#traj-time").filter({ hasText: "10 ps" }).waitFor();
            const last = await viewer.evaluate(() => {
                const store = sfMoleculeViewer.component().structure.atomStore;
                return [store.x[3], store.y[3], store.z[3]].map(v => Number(v.toFixed(2)));
            });
            assert.deepEqual(last, [11.4, 2, 1.5], "Short XTC lost coordinates or used incorrect units");
            // Relative progress points at the first frame, but 7.4 ps is closest to the second.
            await host.evaluate(node => node.contentWindow.postMessage({
                type: "pptmaker:molecule:follow", manual: true, progress: 0, time: 7.4,
            }, "*"));
            await viewer.locator("#traj-time").filter({ hasText: "7.5 ps" }).waitFor();
            const graph = await viewer.locator("#traj-plot").boundingBox();
            // A click that slips three pixels, here over the border between two frames, only seeks.
            await page.mouse.move(graph.x + graph.width / 4 - 1, graph.y + 3);
            await page.mouse.down();
            await page.mouse.move(graph.x + graph.width / 4 + 2, graph.y + 3);
            await page.mouse.up();
            assert.deepEqual([await viewer.locator("#traj-number").getAttribute("min"), await viewer.locator("#traj-number").getAttribute("max")],
                ["1", "3"], "A click that slipped a little cut the playback range");
            await page.mouse.move(graph.x + graph.width / 2, graph.y + 3);
            await page.mouse.down();
            await page.mouse.move(graph.x + graph.width - 1, graph.y + 3);
            await page.mouse.up();
            assert.equal(await viewer.locator("#traj-number").getAttribute("min"), "2");
            await viewer.locator("#traj-all").click();
            assert.equal(await viewer.locator("#traj-number").getAttribute("min"), "1");
            // A frame that is cut off or has other atoms must not hide the good frames before it.
            const line = (serial, chain, x, z) => `ATOM  ${String(serial).padStart(5)}  CA  GLY ${chain}${String(serial).padStart(4)}    ${[x, 0, z].map(v => v.toFixed(3).padStart(8)).join("")}  1.00  0.00           C`;
            const model = (number, chain, atoms) => [`MODEL     ${String(number).padStart(4)}`, ...Array.from({ length: atoms }, (_, i) => line(i + 1, chain, i * 3.8, number)), "ENDMDL"].join("\n") + "\n";
            const gro = [1, 2].map(z => `Frame\n1\n    1MOL      H    1   0.100   0.200   0.${z}00\n1 1 1\n`).join("");
            const twelve = model(1, "A", 12) + "END\n";
            const cases = [
                ["other chain", { data: model(1, "A", 12) + model(2, "B", 12) + "END\n" }, null, 12, 0, "Atom 1 in frame 2 does not match the first frame. Only the first frame is shown."],
                ["fewer atoms", { data: model(1, "A", 12) + model(2, "A", 11) + "END\n" }, null, 12, 0, "Frame 2 has 11 atoms. Expected 12. Only the first frame is shown."],
                ["third model differs", { data: model(1, "A", 12) + model(2, "A", 12) + model(3, "A", 11) + "END\n" }, null, 12, 2, "Frame 3 has 11 atoms. Expected 12. Only the first 2 frames are used."],
                ["same models", { data: model(1, "A", 12) + model(2, "A", 12) + "END\n" }, null, 12, 2, ""],
                ["GRO with blank lines", { data: gro + "\n\n\n", format: "gro" }, null, 1, 2, ""],
                ["cut XYZ", { data: "1\na\nO 0 0 0\n1\nb\nO 0 0 1\n1\nc", format: "xyz" }, null, 1, 2, "Invalid atom count or incomplete XYZ frame 3. Only the first 2 frames are used."],
                ["whole XTC", { data: twelve }, "compressed.xtc", 12, 3, ""],
                ["cut XTC", { data: twelve }, "compressed-cut.xtc", 12, 2, "Incomplete XTC frame 3. Only the first 2 frames are used."],
                ["cut XTC, nine atoms or fewer", { sourceUrl: "/media/__trajectory_test/protein.pdb" }, "small-cut.xtc", 4, 2, "Incomplete XTC frame 3. Only the first 2 frames are used."],
                ["DCD with a stale frame count", { sourceUrl: "/media/__trajectory_test/protein.pdb" }, "stale-count.dcd", 4, 24, ""],
                ["TRR frames without positions", { sourceUrl: "/media/__trajectory_test/protein.pdb" }, "velocities.trr", 4, 3, ""],
            ];
            for (const [name, source, trajectory, atoms, frames, note] of cases) {
                const ready = await page.evaluate(({ source, trajectory }) => new Promise((resolve, reject) => {
                    const node = document.getElementById("trajectory-test");
                    const data = { ...createMoleculeElementData(source), id: "damaged-file" };
                    if (trajectory) data.moleculeTrajectory = { url: "/media/__trajectory_test/" + trajectory, format: trajectory.slice(-3) };
                    const timer = setTimeout(() => reject(new Error("The structure was not shown: " + JSON.stringify(source).slice(0, 80))), 20000);
                    addEventListener("message", function listen({ source: from, data: message }) {
                        if (from !== node.contentWindow || message?.type !== "pptmaker:molecule:ready") return;
                        clearTimeout(timer);
                        removeEventListener("message", listen);
                        resolve({ atoms: message.atoms, frames: message.frames, note: message.note });
                    });
                    node._moleculeDataBridgeCleanup?.();
                    attachMoleculeDataBridge(node, data);
                    node.srcdoc = buildMoleculeEmbedSrcdoc(data);
                }), { source, trajectory });
                assert.deepEqual(ready, { atoms, frames, note }, name);
                assert.equal(await viewer.locator("#trajectory-panel").isVisible(), frames > 1, name + ": playback controls");
                assert.equal(await viewer.locator(".top.is-error").count(), 0, name + ": shown as an error");
            }
            // The last case is the TRR: its third frame with positions is the fifth in the file, at 8 ps.
            await click("Last frame");
            await viewer.locator("#traj-time").filter({ hasText: "8 ps" }).waitFor();
            const x = await viewer.evaluate(() => sfMoleculeViewer.component().structure.atomStore.x[3]);
            assert(Math.abs(x - 51.4) < 1e-3, "TRR positions were read from the wrong frame: " + x);

            // Aligning a turned and shifted copy must bring every atom back, hydrogens included.
            const helix = turn => Array.from({ length: 12 }, (_, i) => {
                const angle = i * 1.75, [x, y, z] = [2.3 * Math.cos(angle), 2.3 * Math.sin(angle), 1.5 * i];
                const moved = turn ? [Math.cos(turn) * x - Math.sin(turn) * z + 9, y - 4, Math.sin(turn) * x + Math.cos(turn) * z + 2] : [x, y, z];
                return `ATOM  ${String(i + 1).padStart(5)}  ${i % 3 ? "CA" : "H "}  GLY A${String(i + 1).padStart(4)}    ${moved.map(v => v.toFixed(3).padStart(8)).join("")}  1.00  0.00           ${i % 3 ? "C" : "H"}`;
            }).join("\n");
            const aligned = `MODEL        1\n${helix(0)}\nENDMDL\nMODEL        2\n${helix(0.9)}\nENDMDL\nEND\n`;
            await host.evaluate((node, data) => {
                node.srcdoc = buildMoleculeEmbedSrcdoc({ ...createMoleculeElementData({ data }), moleculePlayback: { align: true } });
            }, aligned);
            await viewer.waitForFunction(() => window.sfMoleculeViewer?.trajectory()?.frameCount === 2 && !document.querySelector(".top.is-loading"));
            const atomsNow = () => viewer.evaluate(() => {
                const store = sfMoleculeViewer.component().structure.atomStore;
                return Array.from({ length: store.count }, (_, i) => [store.x[i], store.y[i], store.z[i]]);
            });
            const reference = await atomsNow();
            await click("Last frame");
            await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 1);
            const worst = Math.max(...(await atomsNow()).flatMap((atom, i) => atom.map((v, k) => Math.abs(v - reference[i][k]))));
            assert(worst < 0.01, "Alignment left an atom " + worst.toFixed(2) + " Å from the reference");

            // A peptide and a water, wrapped atom by atom into a tilted cell. Frame 1 is whole in one set and split in the other.
            const cell = [30, 0, 0, 13.524, 29.002, 0, 5.904, 10.078, 31.931];
            const wrapped = (shift, wrap) => {
                const chain = Array.from({ length: 18 }, (_, i) => [i * 1.25 + shift, 20 + shift + (i % 2) * 0.75, 3 + (i % 3) * 0.2]);
                const water = [29 + 2 * shift, 5, 5];
                return [...chain, water].map(([x, y, z]) => {
                    if (!wrap) return [x, y, z];
                    const n = Math.floor(z / cell[8]), m = Math.floor((y - n * cell[7]) / cell[4]);
                    const l = Math.floor((x - n * cell[6] - m * cell[3]) / cell[0]);
                    return [x - l * cell[0] - m * cell[3] - n * cell[6], y - m * cell[4] - n * cell[7], z - n * cell[8]];
                });
            };
            const names = ["N", "CA", "C"], cryst = "CRYST1   30.000   32.000   34.000  70.00  80.00  65.00 P 1           1\n";
            const isWater = i => i === 18;
            const pdbFrame = xyz => xyz.map((atom, i) => (isWater(i) ? "HETATM" : "ATOM  ") + String(i + 1).padStart(5) + "  " +
                (isWater(i) ? "O   HOH" : names[i % 3].padEnd(3) + " GLY") + " A" + String(Math.floor(i / 3) + 1).padStart(4) + "    " +
                atom.map(v => v.toFixed(3).padStart(8)).join("") + "  1.00  0.00           " + (isWater(i) ? "O" : names[i % 3][0])).join("\n");
            const groFrame = xyz => "Peptide\n" + xyz.length + "\n" + xyz.map((atom, i) => String(Math.floor(i / 3) + 1).padStart(5) + (isWater(i) ? "SOL  " : "GLY  ") +
                (isWater(i) ? "OW" : names[i % 3]).padStart(5) + String(i + 1).padStart(5) + atom.map(v => (v / 10).toFixed(4).padStart(9)).join("")).join("\n") +
                "\n   3.00000   2.90020   3.19310   0.00000   0.00000   1.35240   0.00000   0.59040   1.00780\n";
            const models = (split, each) => [wrapped(split ? 12 : 0, split), wrapped(1, true), wrapped(9, true)].map((xyz, i) =>
                (each ? cryst : "") + `MODEL     ${String(i + 1).padStart(4)}\n${pdbFrame(xyz)}\nENDMDL\n`).join("") + "END\n";
            const showCell = async (format, data, playback = {}) => {
                await host.evaluate((node, { format, data, playback }) => {
                    node.srcdoc = buildMoleculeEmbedSrcdoc({ ...createMoleculeElementData({ data, format }), moleculePlayback: { correctPbc: true, align: true, ...playback } });
                }, { format, data, playback });
                await viewer.waitForFunction(() => window.sfMoleculeViewer?.trajectory()?.frameCount === 3 && !document.querySelector(".top.is-loading"));
            };
            const cut = wrapped(12, true).slice(0, 18);
            assert(cut.some((atom, i) => i && Math.hypot(...atom.map((v, k) => v - cut[i - 1][k])) > 20), "The split structure is not split");
            for (const [name, format, data] of [
                ["one CRYST1 for all models", "pdb", cryst + models(false, false)],
                ["a CRYST1 for every model", "pdb", models(false, true)],
                ["GRO", "gro", [wrapped(0, false), wrapped(1, true), wrapped(9, true)].map(groFrame).join("")],
                ["a structure that is itself split", "pdb", cryst + models(true, false)],
                ["a split GRO, without chain names", "gro", [wrapped(12, true), wrapped(1, true), wrapped(9, true)].map(groFrame).join("")],
            ]) {
                await showCell(format, data);
                await click("Last frame");
                await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 2);
                const chain = (await atomsNow()).slice(0, 18);
                const longest = Math.max(...chain.slice(1).map((atom, i) => Math.hypot(...atom.map((v, k) => v - chain[i][k]))));
                assert(longest < 1.6, `Bond repair in a tilted cell, ${name}: neighbours are ${longest.toFixed(1)} Å apart`);
                // The water moved 18 Å. Only the fitted peptide counts, and it did not change its shape.
                await viewer.selectOption("#traj-metric", "rmsd");
                await viewer.waitForFunction(() => document.getElementById("traj-stat").textContent.includes("peak"));
                const rmsd = await viewer.locator("#traj-stat").textContent();
                assert(rmsd.startsWith("RMSD of 18 atoms") && Number(rmsd.split("peak ")[1]) < 0.05, `${name}: ${rmsd}`);
            }
            const placeholder = await page.evaluate(text => moleculeTextCells(text, "pdb"), "CRYST1    1.000    1.000    1.000  90.00  90.00  90.00 P 1           1\n" + pdbFrame(cut));
            assert.deepEqual(placeholder, [null], "The 1 Å placeholder cell was taken for a real one");
            // Between the first two frames the water leaves the cell on one side and comes back on the other.
            await showCell("pdb", cryst + models(false, false), { smooth: true, fps: 1, align: false });
            const strayed = await viewer.evaluate(async () => {
                const store = sfMoleculeViewer.component().structure.atomStore, start = [store.x[18], store.y[18], store.z[18]];
                document.getElementById("traj-play").click();
                let far = 0;
                while (sfMoleculeViewer.trajectory().currentFrame === 0) {
                    far = Math.max(far, Math.hypot(store.x[18] - start[0], store.y[18] - start[1], store.z[18] - start[2]));
                    await new Promise(requestAnimationFrame);
                    if (sfMoleculeViewer.trajectory().currentFrame) break;
                }
                document.getElementById("traj-play").click();
                return far;
            });
            assert(strayed > 0.3 && strayed < 2.1, "An interpolated water moved " + strayed.toFixed(1) + " Å instead of up to 2 Å");

            // Movie frames have the colour the molecule has on its slide.
            const movies = await page.evaluate(async data => {
                const realFetch = window.fetch, slide = state.slides[currentSlideIndex], colours = [], before = slide.backgroundColor;
                window.fetch = async (url, options) => {
                    if (!String(url).includes("molecule-movie")) return realFetch(url, options);
                    const frames = await options.body.get("frames").arrayBuffer();
                    const length = new DataView(frames).getUint32(0);
                    const picture = await createImageBitmap(new Blob([frames.slice(4, 4 + length)], { type: "image/png" }));
                    const ctx = new OffscreenCanvas(picture.width, picture.height).getContext("2d");
                    ctx.drawImage(picture, 0, 0);
                    colours.push(Array.from(ctx.getImageData(3, 3, 1, 1).data).join());
                    return new Response(new Blob(["movie"]));
                };
                try {
                    slide.backgroundColor = "#101820";
                    for (const backgroundColor of ["#4a6fa5", "transparent"]) {
                        const el = { ...createMoleculeElementData({ data }), id: "movie-test", type: "molecule", width: "300px", height: "200px", styles: { backgroundColor } };
                        slide.elements.push(el);
                        await renderMoleculeMovie(el, "mp4");
                        slide.elements.pop();
                    }
                } finally {
                    window.fetch = realFetch;
                    slide.backgroundColor = before;
                }
                return colours;
            }, aligned);
            assert.deepEqual(movies, ["74,111,165,255", "16,24,32,255"], "A movie has another background than the slide");

            const refusals = await page.evaluate(async () => {
                const reason = async name => {
                    const el = { type: "molecule", moleculeTrajectory: { url: "/media/__trajectory_test/" + name, name, format: "xtc" }, moleculePlayback: { compactExport: true } };
                    return processStateAssets({ slides: [{ elements: [] }, { elements: [el] }] }).then(() => "", error => error.message);
                };
                return [await reason("gone.xtc"), await reason("protein.pdb")];
            });
            assert.equal(refusals[0], "Could not include gone.xtc on slide 2. Reconnect or replace the file and try again.");
            assert(refusals[1].startsWith("Could not compact protein.pdb on slide 2. "), refusals[1]);

            // A saved view keeps its frame in the file when the same file is imported with a stride.
            const strided = async (stride, frame) => {
                await host.evaluate((node, { stride, frame }) => {
                    const data = {
                        ...createMoleculeElementData({ sourceUrl: "/media/__trajectory_test/protein.pdb" }),
                        moleculeTrajectory: { url: "/media/__trajectory_test/path_protein.dcd", format: "dcd", stride },
                        moleculeNotes: { views: [{ name: "Stop", frame, orientation: [40, 0, 0, 0, 0, 40, 0, 0, 0, 0, 40, 0, 0, 0, 0, 1] }] },
                    };
                    node._moleculeDataBridgeCleanup?.();
                    attachMoleculeDataBridge(node, data);
                    node.srcdoc = buildMoleculeEmbedSrcdoc(data);
                }, { stride, frame });
                await viewer.locator("#mol-views option").nth(1).waitFor({ state: "attached" });
                await viewer.locator("#traj-play").waitFor();
                await viewer.locator("#mol-views").selectOption("0");
                await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame > 0);
                return viewer.evaluate(() => [sfMoleculeViewer.trajectory().currentFrame + 1, document.querySelectorAll("#mol-views option")[1].textContent]);
            };
            assert.deepEqual(await strided(1, 11), [11, "Stop · 11"]);
            assert.deepEqual(await strided(5, 11), [3, "Stop · 3"], "A stride moved the saved view to another frame");
            assert.deepEqual(await strided(5, 12), [3, "Stop · nearest to 12"], "A frame left out by the stride was not mentioned");

            // Two synced viewers: the one being played along says Pause, and pausing it stops both.
            await host.evaluate(node => {
                const make = frame => {
                    const data = {
                        ...createMoleculeElementData({ sourceUrl: "/media/__trajectory_test/protein.pdb" }),
                        moleculeTrajectory: { url: "/media/__trajectory_test/path_protein.dcd", format: "dcd" },
                        moleculePlayback: { sync: true, fps: 20 },
                    };
                    frame._moleculeDataBridgeCleanup?.();
                    attachMoleculeDataBridge(frame, data);
                    frame.srcdoc = buildMoleculeEmbedSrcdoc(data);
                };
                const next = document.createElement("iframe");
                next.id = "follower-test";
                next.style.cssText = "position:fixed;left:0;top:0;width:600px;height:400px;z-index:2147483647";
                applyMoleculeEmbedSandbox(next);
                make(node);
                make(next);
                node.after(next);
            });
            const follower = await (await page.locator("#follower-test").elementHandle()).contentFrame();
            await follower.locator("#traj-play").waitFor();
            await viewer.locator("#traj-play").waitFor();
            const button = async frame => frame.locator("#traj-play").textContent();
            const press = frame => frame.locator("#traj-play").evaluate(node => node.click());
            const at = frame => frame.evaluate(() => sfMoleculeViewer.trajectory().currentFrame);
            await press(viewer);
            await follower.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame > 2);
            assert.equal(await button(follower), "Pause", "A viewer being played along must offer Pause");
            await press(follower);
            await page.waitForTimeout(400);
            const stopped = [await at(viewer), await at(follower)];
            await page.waitForTimeout(300);
            assert.deepEqual([await button(viewer), await button(follower)], ["Play", "Play"], "Pausing one synced viewer must stop both");
            assert.deepEqual([await at(viewer), await at(follower)], stopped, "A synced viewer kept playing");
            assert.equal(stopped[0], stopped[1], "Synced viewers stopped on different frames");
            // Played once, both buttons return to Play at the end.
            await viewer.locator("#traj-mode").selectOption("once");
            await press(viewer);
            await viewer.waitForFunction(() => sfMoleculeViewer.trajectory().currentFrame === 23 && document.getElementById("traj-play").textContent === "Play");
            await follower.locator("#traj-play").filter({ hasText: "Play" }).waitFor();
            await page.locator("#follower-test").evaluate(node => { node._moleculeDataBridgeCleanup(); node.remove(); });
            // The editor has to be told too: the viewer's own status line is easily missed.
            await page.evaluate(data => {
                _upsertMoleculeElement(createMoleculeElementData({ data, name: "Assembly", format: "pdb" }));
                renderSlidesFromState();
            }, cases[0][1].data);
            await page.locator(".notification").filter({ hasText: "Only the first frame is shown." }).waitFor();
            // A movie that cannot be made leaves its molecule as a still picture, and the export goes on.
            const kept = await page.evaluate(async data => {
                _upsertMoleculeElement(createMoleculeElementData({ data, name: "Turning", format: "pdb" }));
                const slide = state.slides[currentSlideIndex], el = slide.elements.at(-1);
                slide.elements = [el];
                el.moleculePlayback = normalizeMoleculePlayback({ moviePptx: true });
                renderSlidesFromState();
                const realFetch = window.fetch;
                window.fetch = (url, options) => String(url).includes("molecule-movie")
                    ? Promise.resolve(new Response('{"error":"Movie export requires FFmpeg on the server."}', { status: 503 })) : realFetch(url, options);
                try {
                    const copy = JSON.parse(JSON.stringify(state));
                    await replaceMoleculesWithPictures(copy);
                    const { type, content } = copy.slides[currentSlideIndex].elements[0];
                    return type + " " + content.slice(0, 15);
                } finally { window.fetch = realFetch; }
            }, aligned);
            assert.equal(kept, "image data:image/png;");
            await page.locator(".notification").filter({ hasText: "No movie for Turning on slide 1. Movie export requires FFmpeg" }).waitFor();
            assert.deepEqual(errors, []);
        }
        await host.evaluate(node => { node._moleculeDataBridgeCleanup?.(); node.remove(); });
        console.log("PASS actual coordinates, navigation, autoplay, serialized loads, latest seek, pause/hide, failures and small layout", info);
    } finally {
        await browser?.close();
        if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
