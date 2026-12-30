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
        assert.deepEqual(errors,[]);
        console.log("PASS scientific plugins, XVG inspection, validation, redraws and exports");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode=1; });
