// Uses the same local editor as test-molecule-trajectory.js.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

// Orthogonal planes give a known signed angle pair of +90 and -90 degrees.
function model() {
    const atoms = [
        ["CA",1,0,2,0], ["C",1,0,1,0], ["N",2,0,0,0], ["CA",2,1,0,0],
        ["C",2,1,0,1], ["N",3,1,1,1], ["CA",3,2,1,1], ["CA",4,0,2,8],
    ];
    const records = atoms.map(([name,res,...xyz],i) =>
        "ATOM  "+String(i+1).padStart(5)+"  "+name.padEnd(3)+" ALA A"+String(res).padStart(4)+"    "+
        xyz.map(value => value.toFixed(3).padStart(8)).join(""));
    return Buffer.from(["MODEL        1", ...records, "ENDMDL", "MODEL        2", ...records, "ENDMDL"].join("\n"));
}

// One residue per point of an extended chain, each bonded to the next (C–N 1.3 Å).
function chain(names, { start = 1, dx = 0, chainId = " ", record = () => "ATOM  " } = {}) {
    return names.flatMap((type,i) => [["N",0,0],["CA",1.2,0.8],["C",2.5,0.1]].map(([atom,x,y]) =>
        record(type)+"    1  "+atom.padEnd(3)+" "+type+" "+chainId+String(start+i).padStart(4)+"    "+
        [dx+3.8*i+x, y*(i%2 ? -1 : 1), 0.4*(i%3)*(atom === "CA" ? 1 : 0)].map(v => v.toFixed(3).padStart(8)).join("")+
        "  1.00  0.00           "+atom[0]));
}

async function checkImports(page) {
    const seven = ["ALA","GLY","MSE","ALA","PRO","ALA","ALA"];
    const hetero = type => type === "MSE" ? "HETATM" : "ATOM  ";
    const ion = "ATOM   9999 CA    CA    99      30.000  30.000  30.000  1.00  0.00          CA";
    const blankIon = "ATOM   9999 CA   CAL    99      30.000  30.000  30.000";
    const ligand = chain(["LIG"],{start:50, dx:60, record:() => "HETATM"});
    const files = {
        plain: chain(seven), modified: [...chain(seven,{record:hetero}), ion, blankIon, ...ligand],
        split: [...chain(seven), "TER", ...chain(seven,{dx:50})], restarted: [...chain(seven), ...chain(seven,{dx:50})],
        named: [...chain(seven,{chainId:"A"}), "TER", ...chain(seven,{chainId:"A",dx:50}), "TER", ...chain(["ALA","ALA"],{chainId:"B",dx:90})],
        // Only CA atoms: MSE cannot be seen to be bonded, MODRES names it.
        modres: ["MODRES 1ABC MSE A    3  MET  SELENOMETHIONINE", ...chain(seven,{chainId:"A",record:hetero}).filter(l => l.slice(12,16).trim() === "CA")],
        // Numbering that goes down inside a bonded chain is not a new copy.
        backwards: [...chain(["ALA","ALA","ALA"],{start:20}), ...chain(["ALA","ALA","ALA"],{start:5,dx:11.4})],
    };
    const result = await page.evaluate(async files => {
        const load = (id,lines) => getSlidePlugin(id).fields.find(f => f.fromPdb).fromPdb(lines.join("\n")).split("\n").slice(1).map(l => l.split(","));
        const texts = async (pluginId,pluginData) => {
            try {
                const { dataUrl } = await drawPluginElement({pluginId,pluginData,width:620,height:420});
                const svg = new DOMParser().parseFromString(decodeURIComponent(dataUrl.slice(dataUrl.indexOf(",")+1)),"image/svg+xml");
                return { text:[...svg.querySelectorAll("text")].map(t => t.textContent),
                    curve:svg.querySelector('path[stroke-width="2.8"]')?.getAttribute("d") || "", bands:svg.querySelectorAll('path[opacity=".18"]').length };
            } catch (error) { return {error:error.message}; }
        };
        const maps = {}, angles = {};
        for (const [name,lines] of Object.entries(files)) {
            const rows = load("contact-map",lines);
            const drawn = await texts("contact-map",{data:rows.map(r => r.join(",")).join("\n")});
            maps[name] = {ids:rows.map(r => r[0]), segments:rows.map(r => r[4]), error:drawn.error};
            if (name !== "modres") angles[name] = load("ramachandran",lines).map(r => r[2]);
        }
        const pair = data => texts("paired-change",{data,summary:"mean"});
        return { maps, angles,
            fes: await texts("free-energy",{data:"#! FIELDS phi file.free der_phi\n#! SET min_phi -pi\n -3 5 10\n -2 1 0.3\n 0 8 4"}),
            fesNegative: await texts("free-energy",{data:"#! FIELDS phi file.free der_phi\n -3 5 -10\n -2 1 -0.3\n 0 8 4"}),
            fesError: await texts("free-energy",{data:"#! FIELDS phi ffphi err_phi\n -3 5 1\n -2 1 0.3\n 0 8 4"}),
            fesGap: await texts("free-energy",{data:"#! FIELDS phi ffphi dffphi\n0 inf nan\n1 2 0\n2 3 0\n3 inf nan\n4 1 0\n5 0 0\n6 inf nan"}),
            fesPlane: await texts("free-energy",{data:"#! FIELDS phi psi file.free der_phi der_psi\n0 0 1 2 3\n1 0 1 2 3"}),
            grace: await texts("free-energy",{data:'@ xaxis label "\\xx\\f{} (nm)"\n@ yaxis label "E (kJ mol\\S-1\\N)"\n0 1\n1 2'}),
            gyrate: await texts("time-series",{data:'@ yaxis label "\\f{Symbol}D\\f{}G (\\cE\\C\\S2\\N)"\n@ s0 legend "Rg\\sX\\N"\n@ s1 legend "Rg\\s2\\N"\n0 1 2\n1 2 3'}),
            colvar: await texts("time-series",{data:"#! FIELDS time phi metad.bias\n 0 1 2\n 1 2 3"}),
            numericNames: await texts("time-series",{data:"Time (ns),300,310\n0,1,2\n1,2,3"}),
            missingTime: await texts("time-series",{data:"NaN,1,2\n0,1,2\n1,2,3"}),
            // 1,234 as thousands, as a decimal comma, and undecided
            quoted: await pair('ID,A,B\na,"1,234","2,345"\nb,"1,234","2,345"'), nearPoint: await pair("ID\tA\tB\na\t1,234\t2,345\nb\t12.5\t12.5"),
            million: await pair("ID\tA\tB\na\t1,234,567\t2,234,567"), lakh: await pair("ID\tA\tB\na\t12,34,567\t13,34,567"),
            decimal: await pair("ID\tA\tB\na\t1,234\t2,345\nb\t0,5\t0,5"), semicolon: await pair("ID;A;B\na;1,234;2,345"),
            unclear: await pair("ID\tA\tB\na\t1,234\t2,345"), unclearBox: await texts("box-plot",{data:"A\tB\n1,234\t2,345\n1,300\t2,400\n1,111\t2,222"}),
            box: await texts("box-plot",{data:'A,B\n"1,234","2,345"\n"1,300","2,400"\n"1,111","2,222"'}),
            words: parsePluginTable("Name\tNote\na\t1,2\nb\tx,234"),
        };
    }, files);
    const ids = prefix => seven.map((type,i) => prefix+":"+type+(i+1));
    assert.deepEqual(result.maps.plain.ids, ids("_"));
    assert.deepEqual(result.maps.modified.ids, ids("_"), "MSE stays, ions and ligands go");
    assert.deepEqual(result.angles.modified, ids("_").slice(1,-1));
    assert.deepEqual(result.maps.modres.ids, ids("A"));
    for (const name of ["split","restarted"]) {
        assert.deepEqual(result.maps[name].ids, [...ids("1"),...ids("2")], name);
        assert.equal(new Set(result.maps[name].segments).size, 2, name);
        assert.equal(result.angles[name].length, 10, name);
    }
    assert.deepEqual(result.maps.named.ids, [...ids("A1"),...ids("A2"),"B:ALA1","B:ALA2"]);
    assert.equal(new Set(result.maps.backwards.segments).size, 1);
    assert.equal(result.angles.backwards.length, 4);
    for (const [name,map] of Object.entries(result.maps)) assert.equal(map.error, undefined, name);

    for (const name of ["fes","fesNegative","fesGap"]) {
        assert.equal(result[name].error, undefined, name);
        assert.equal(result[name].bands, 0, name+": a derivative is not an error bar");
    }
    assert(result.fes.text.includes("phi"));
    assert.equal(result.fesError.bands, 1);
    assert.equal(result.fesGap.curve.match(/M/g).length, 2, "The curve crossed an unsampled bin");
    assert.match(result.fesPlane.error, /one-dimensional/);
    assert(result.grace.text.includes("ξ (nm)") && result.grace.text.includes("E (kJ mol⁻¹)"), result.grace.text.join("|"));
    assert(["ΔG (Å²)","Rg_X","Rg₂"].every(label => result.gyrate.text.includes(label)), result.gyrate.text.join("|"));
    assert(["time","phi","metad.bias"].every(label => result.colvar.text.includes(label)), result.colvar.text.join("|"));
    assert(["Time (ns)","300","310"].every(label => result.numericNames.text?.includes(label)), result.numericNames.error);
    assert.match(result.missingTime.error, /increasing numeric time/);

    const change = plot => plot.error || plot.text[0].split("  ")[1];
    assert.equal(change(result.quoted), "+1111");
    assert.equal(change(result.nearPoint), "+555.5");
    assert.equal(change(result.million), "+1000000");
    assert.equal(change(result.lakh), "+100000");
    assert.equal(change(result.decimal), "+0.5555");
    assert.equal(change(result.semicolon), "+1.111");
    assert.match(result.unclear.error, /1,234.*1234 or 1\.234/);
    assert.match(result.unclearBox.error, /1,234/);
    assert(result.box.text.includes("2000"), result.box.error || result.box.text.join("|"));
    assert.deepEqual(result.words.slice(1), [["a","1,2"],["b","x,234"]]);
    console.log("PASS PDB, PLUMED, Grace and thousands-separator imports");
}

async function checkLongTrace(page) {
    await page.evaluate(async () => { addSlide(); await insertPluginElement("time-series"); });
    await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(el => el.pluginId === "time-series" && el.pluginPreview));
    await page.locator("#properties-panel button", {hasText:/^\s*Content\s*$/}).first().click();
    const load = async (name,text) => {
        await page.waitForTimeout(400); // the panel is rebuilt after the insertion and after each load
        await page.locator("#prop-plugin-data-file").setInputFiles({name,mimeType:"text/plain",buffer:Buffer.from(text)});
    };
    const table = () => page.evaluate(() => state.slides[currentSlideIndex].elements.find(el => el.pluginId === "time-series").pluginData.data);
    const frames = Array.from({length:10001}, (_,i) => [i*10, 0.2+0.05*Math.sin(i/90)]);
    const xvg = '# gmx rms\n@ title "RMSD"\n@ xaxis label "Time (ps)"\n@ yaxis label "RMSD (nm)"\n@ s0 legend "Backbone"\n'+
        frames.map(row => row.map(v => v.toFixed(7).padStart(13)).join("")).join("\n")+"\n";
    await load("rmsd.xvg", xvg);
    await page.locator("#prop-plugin-data-summary").filter({hasText:/every \d+\w\w of 10001 samples/}).waitFor();
    const data = await table(), rows = data.split("\n").filter(line => /^\d/.test(line)).map(line => line.split(" ").map(Number));
    const step = Number(data.match(/^# Every (\d+)/)[1]);
    assert(data.length <= 60000 && rows.length > 2000, data.length+" characters, "+rows.length+" rows");
    assert.equal(rows.length, Math.ceil(10001/step));
    rows.forEach(([time,value],i) => assert(time === i*step*10 && Math.abs(value-frames[i*step][1]) < 6e-8, "Row "+i));
    await page.waitForFunction(() => { const el = state.slides[currentSlideIndex].elements.find(el => el.pluginId === "time-series");
        return ["RMSD (nm)","Backbone"].every(label => decodeURIComponent(el.pluginPreview).includes(label)); });
    // Padding alone makes this one too long: nothing is dropped.
    await load("short.xvg", frames.slice(0,3000).map(row => row.map(v => v.toFixed(3).padStart(20)).join("")).join("\n"));
    await page.locator("#prop-plugin-data-summary").filter({hasText:/^3000 samples · 1 trace ·/}).waitFor();
    assert(!(await table()).includes("Every"));
    await load("long.csv", "Time,300,310\n"+frames.map(([t,v]) => t+","+v+","+v).join("\n"));
    await page.locator("#prop-plugin-data-summary").filter({hasText:/2 traces · every/}).waitFor();
    assert.match(await table(), /^# Every \d+\w\w of 10001 samples\nTime,300,310\n0,/);
    const before = await table();
    await load("two.xvg", xvg+"&\n"+xvg);
    await page.locator("#prop-plugin-data-summary").filter({hasText:"single XVG dataset"}).waitFor();
    assert.equal(await table(), before);
    console.log("PASS a long trace is thinned and says so");
}

async function checkClicker(page) {
    await page.evaluate(async () => {
        await createNewProject({offerUndo:false});
        closeStartScreen({force:true});
        for (const id of ["free-energy","contact-map","designer-button"]) { addSlide(); await insertPluginElement(id); }
        addSlide();
    });
    const at = await page.evaluate(() => state.slides.findIndex(slide => slide.elements.some(el => el.pluginId === "free-energy")));
    await page.evaluate(() => togglePlayMode());
    await page.waitForTimeout(1500); // starting the show selects its first slide once the window has settled
    const open = async index => {
        await page.evaluate(h => Reveal.slide(h), index);
        const live = page.locator("#slides-container section.present .plugin-live-view");
        await page.waitForFunction(h => Reveal.getIndices().h === h && document.querySelector("#slides-container section.present .plugin-live-view")?.children.length, index);
        return live;
    };
    const slide = index => page.waitForFunction(h => Reveal.getIndices().h === h, index);
    for (const [key,step] of [["PageDown",1],["Space",1],["PageUp",-1]]) {
        const live = await open(at+1);
        await live.click();
        await page.waitForFunction(() => document.activeElement?.classList.contains("plugin-live-view"));
        await page.keyboard.press("ArrowRight");
        assert.match(await live.locator("output").textContent(), / Å/);
        assert.equal(await page.evaluate(() => Reveal.getIndices().h), at+1, "Arrow keys stay with the plot");
        await page.keyboard.press(key);
        await slide(at+1+step);
    }
    // Space presses a focused button, and does not turn the slide as well.
    const button = (await open(at+2)).locator("button").first();
    await button.focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => Reveal.getIndices().h), at+2);
    await page.keyboard.press("PageDown");
    await slide(at+3);
    await page.evaluate(() => togglePlayMode());
    await page.waitForFunction(() => !document.body.classList.contains("play-mode-active"));
    console.log("PASS a clicker turns the slides after a click on a plot");
}

(async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({viewport: {width: 1500, height: 980}});
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(15000);
        await page.goto(process.env.SLIDEFORGE_TEST_URL || "http://127.0.0.1:8076/", {waitUntil: "networkidle"});
        await page.evaluate(async () => {
            await SlideForgePlugins.ready;
            await createNewProject({offerUndo:false});
            closeStartScreen({force:true});
            setPropertiesPanelVisible(true, {persist:false});
        });
        const ids = [];
        for (const name of ["time-series","paired-change","study-timeline","contact-map","ramachandran","free-energy","pca","correlation-matrix"]) {
            await page.evaluate(() => addSlide());
            await page.click("[data-plugin-menu]");
            await page.click(`#plugin-insert-menu [data-plugin-insert="${name}"]`);
            const ready = await page.waitForFunction(pluginId => state.slides[currentSlideIndex].elements
                .find(el => el.pluginId === pluginId && el.pluginPreview)?.id, name);
            const id = await ready.jsonValue();
            ids.push(id);
            const preview = page.locator(`#slides-container section.present [id="${id}"]`);
            await preview.waitFor();
            if (process.env.PLUGIN_SCREENSHOTS) {
                await preview.screenshot({path:path.join(process.env.PLUGIN_SCREENSHOTS, name+".png")});
            }
            console.log("Inserted", name);
            if (["contact-map","ramachandran","pca","time-series"].includes(name)) {
                await page.locator("#properties-panel button", {hasText:/^\s*Content\s*$/}).first().click();
                // Insertion and slide navigation can both rebuild the panel. Wait for
                // the same visible table to survive the final layout update.
                await page.waitForFunction(async () => {
                    const input = document.querySelector("#prop-plugin-data");
                    if (!input?.getClientRects().length) return false;
                    await new Promise(resolve => setTimeout(resolve, 300));
                    return input.isConnected && input.getClientRects().length > 0;
                });
            }
            if (name === "contact-map" || name === "ramachandran") {
                const picker = page.locator("#prop-plugin-data-file");
                assert.match(await picker.getAttribute("accept"), /\.pdb/);
                await picker.setInputFiles({name:"empty.pdb",mimeType:"text/plain",buffer:Buffer.from("END\n")});
                await page.locator("#prop-plugin-data-summary").filter({hasText:"No backbone"}).waitFor();
                await picker.setInputFiles({name:"model.pdb",mimeType:"text/plain",buffer:model()});
                await page.waitForFunction(id => state.slides[currentSlideIndex].elements.find(el => el.id === id)?.pluginData.data.includes("A:ALA2"), id);
                const table = await page.evaluate(id => state.slides[currentSlideIndex].elements.find(el => el.id === id).pluginData.data, id);
                assert.equal(table.split("\n").length, name === "contact-map" ? 5 : 2);
                if (name === "ramachandran") assert.match(table, /90\.000,-90\.000,A:ALA2/);
                await page.waitForFunction(id => {
                    const el = state.slides[currentSlideIndex].elements.find(el => el.id === id);
                    return el.pluginPreviewKey.includes("A:ALA2") && !!el.pluginPreview;
                }, id);
            }
            if (name === "pca") {
                const input = page.locator("#prop-plugin-data");
                const original = await input.inputValue();
                await input.fill("1".repeat(60001));
                await input.press("Control+Enter");
                assert.match(await page.locator("#prop-plugin-data-summary").textContent(), /Table not applied/);
                assert.equal(await page.evaluate(id => state.slides[currentSlideIndex].elements.find(el => el.id === id).pluginData.data,id), original);
                await input.fill(original);
                await page.click("#prop-plugin-data-expand");
                const expanded = page.locator("#plugin-table-editor textarea");
                await expanded.fill("2".repeat(60001));
                await expanded.press("Control+Enter");
                await page.locator(".plugin-table-editor__summary", {hasText:"Table too large"}).waitFor();
                assert.equal((await expanded.inputValue()).length, 60001);
                await expanded.press("Escape");
                await expanded.waitFor({state:"detached"});
            }
            if (["contact-map","ramachandran","free-energy","pca","correlation-matrix"].includes(name)) {
                await preview.locator(".plugin-live-toggle").click();
                const live = preview.locator(".plugin-live-view");
                await live.focus();
                await live.press("ArrowRight");
                const detail = await live.locator("output").textContent();
                assert(detail.length > 5 && !/undefined|NaN/.test(detail), detail);
                if (name === "contact-map") assert.match(detail, /A:ALA1 ↔ A:ALA2/);
                if (name === "ramachandran") assert.match(detail, /φ 90° · ψ -90°/);
                if (name === "free-energy") assert.match(detail, /1\.8 ± 1\.1/);
                if (name === "correlation-matrix") assert.match(detail, /n = 8/);
                await live.press("Escape");
                await live.waitFor({state:"detached"});
            }
            if (name === "time-series") {
                const picker = page.locator("#prop-plugin-data-file");
                assert.match(await picker.getAttribute("accept"), /\.xvg/);
                await picker.setInputFiles({name:"trace.xvg",mimeType:"text/plain",buffer:Buffer.from(
                    '# trace\n@ xaxis label "Time (ps)"\n@ yaxis label "Distance (nm)"\n@ s0 legend "A & B"\n0 4\n2 9\n3 8\n')});
                await page.waitForFunction(() => state.slides[currentSlideIndex].elements.some(el =>
                    el.pluginId === "time-series" && decodeURIComponent(el.pluginPreview).includes("A &amp; B")));
                await preview.locator(".plugin-live-toggle").click();
                const live = preview.locator(".plugin-live-view");
                await live.focus();
                await live.press("ArrowRight");
                assert.match(await live.locator("output").textContent(), /Time \(ps\)  2\nA & B  9/);
                await live.press("Escape");
                await live.waitFor({state:"detached"});
            }
        }
        const result = await page.evaluate(async ids => {
            async function draw(pluginId,pluginData) {
                const rendered = await drawPluginElement({pluginId,pluginData,width:460,height:280});
                const source = decodeURIComponent(rendered.dataUrl.split(",")[1]);
                if (/NaN|Infinity|<script/.test(source)) throw new Error("Invalid drawing for " + pluginId);
                return new DOMParser().parseFromString(source,"image/svg+xml").documentElement;
            }
            const paired = await draw("paired-change",{data:"ID,A,B\np,0,4\nq,10,11\nr,11,100",labels:true});
            const contact = await draw("contact-map",{data:"A,0,0,0\nB,3,4,0\nC,10,0,0",gap:0,cutoff:5});
            const projection = await draw("pca",{data:"X,Y\n2,2\n-2,-2\n1,-1\n-1,1", standardize:false});
            const scores = await draw("pca",{mode:"scores", scores:"PC1,PC2,Group,ID\n0,1,A,s1\n2,-1,B,s2"});
            const ranks = await draw("correlation-matrix",{data:"A,B,C\n1,10,0\n2,20,0\n2,30,0\n4,40,0\n3,,0",method:"spearman",lower:true});
            const free = await draw("free-energy",{data:'@ xaxis label "Distance"\n0 3 1\n1 4 2\n2 8 0.5',zero:"first"});
            const angles = await draw("ramachandran",{data:"-60 -45 ALA1\n120 60 GLY2"});
            const series = await draw("time-series",{data:"t;Value\n0;0,1\n1;2\n2;\n3;4\n4;5",window:2});
            const gantt = await draw("study-timeline",{data:"Phase,Start,End,Progress\nA,2028-02-28,2028-03-01,25\nB,2028-02-29,,", marker:"2028-02-29",markerLabel:"Review <1>"});
            const failures = [];
            for (const [id,data] of [
                ["paired-change","p,1,2\np,2,4"], ["paired-change","p,2,"],
                ["time-series","0,3\n0,4"], ["time-series","0,3\n1,invalid"],
                ["study-timeline","X,4,2"], ["study-timeline","Y,2027-02-29,"], ["study-timeline","X,0,2,101"],
                ["contact-map","X,0,0,0\nX,0,0,1"], ["ramachandran","0,181,A"],
                ["free-energy","0,2,1\n1,3,-1"], ["free-energy","0,1\n0,2"],
                ["pca","A,B\n1,2\n1,3\n1,4"], ["pca","A,B\n1,2\n3,\n1,4"],
                ["correlation-matrix","A,B\n1,bad\n3,2"],
            ]) {
                try { await draw(id,{data}); failures.push(data); } catch (error) {
                    if (error.name !== "Error" || error.message.startsWith("Invalid drawing")) throw error;
                }
            }
            const elements = state.slides.flatMap(slide => slide.elements).filter(el => ids.includes(el.id));
            const copy = {slides:elements.map(el => ({id: "slide-"+el.id, elements:[structuredClone(el)]}))};
            await replacePluginElementsWithPictures(copy);
            await replaceSvgPicturesWithPng(copy);
            const response = await fetch("/api/presentations/export/pptx/", {
                method:"POST", headers:{"Content-Type":"application/json", "X-CSRFToken":getCookie("csrftoken")},
                body:JSON.stringify({state:copy}),
            });
            if (!response.ok) throw new Error("PowerPoint export failed with HTTP " + response.status);
            const pptx = await JSZip.loadAsync(await response.blob());
            const zip = await JSZip.loadAsync(await buildViewerBundle({includeVendor:false}));
            const html = await zip.file("index.html").async("string");
            const doc = new DOMParser().parseFromString(html, "text/html");
            const exported = JSON.parse(doc.getElementById("presentation-data").textContent);
            const web = exported.slides.flatMap(slide => slide.elements).filter(el => ids.includes(el.id));
            return {
                failures, paired:paired.textContent, gantt:gantt.textContent,
                contact:contact.textContent, projection:projection.textContent, ranks:ranks.textContent,
                scoreGroups:scores.textContent, free:free.textContent, angles:angles.textContent,
                path:series.querySelector('path[stroke-width="2.6"]').getAttribute("d"),
                png:pptx.file(/^ppt\/media\/.*\.png$/).length,
                svg:web.filter(el => el.content.endsWith(".svg") && zip.file(el.content)).length,
            };
        }, ids);
        assert.deepEqual(result.failures, []);
        assert.match(result.contact,/1 pair ≤ 5 Å/);
        assert.match(result.projection,/PC1 \(80\.0%\)/);
        assert.match(result.projection,/PC2 \(20\.0%\)/);
        assert.match(result.scoreGroups,/AB/);
        assert.match(result.ranks,/0\.95/);
        assert.match(result.ranks,/N\/A/);
        assert.match(result.free,/Distance/);
        assert.match(result.angles,/Gly · 1/);
        assert.match(result.paired,/Median paired change\s+\+4/);
        assert.match(result.gantt,/Review <1>/);
        assert.match(result.gantt,/25%/);
        assert.equal(result.path.match(/M/g)?.length,2,"A trace crossed the missing sample");
        assert.equal(result.png,ids.length);
        assert.equal(result.svg,ids.length);
        await checkImports(page);
        await checkLongTrace(page);
        await checkClicker(page);
        assert.deepEqual(errors,[]);
        console.log("PASS scientific plugins, XVG inspection, validation, redraws and exports");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode=1; });
