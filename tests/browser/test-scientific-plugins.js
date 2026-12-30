// Uses the same local editor as test-molecule-trajectory.js.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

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
        for (const name of ["time-series","paired-change","study-timeline"]) {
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
            if (name === "time-series") {
                await page.locator("#properties-panel button", { hasText: /^\s*Content\s*$/ }).first().click();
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
            const series = await draw("time-series",{data:"t;Value\n0;0,1\n1;2\n2;\n3;4\n4;5",window:2});
            const gantt = await draw("study-timeline",{data:"Phase,Start,End,Progress\nA,2028-02-28,2028-03-01,25\nB,2028-02-29,,", marker:"2028-02-29",markerLabel:"Review <1>"});
            const failures = [];
            for (const [id,data] of [
                ["paired-change","p,1,2\np,2,4"], ["paired-change","p,2,"],
                ["time-series","0,3\n0,4"], ["time-series","0,3\n1,invalid"],
                ["study-timeline","X,4,2"], ["study-timeline","Y,2027-02-29,"], ["study-timeline","X,0,2,101"],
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
                path:series.querySelector('path[stroke-width="2.6"]').getAttribute("d"),
                png:pptx.file(/^ppt\/media\/.*\.png$/).length,
                svg:web.filter(el => el.content.endsWith(".svg") && zip.file(el.content)).length,
            };
        }, ids);
        assert.deepEqual(result.failures, []);
        assert.match(result.paired,/Median paired change\s+\+4/);
        assert.match(result.gantt,/Review <1>/);
        assert.match(result.gantt,/25%/);
        assert.equal(result.path.match(/M/g)?.length,2,"A trace crossed the missing sample");
        assert.equal(result.png,3);
        assert.equal(result.svg,3);
        assert.deepEqual(errors,[]);
        console.log("PASS scientific plugins, XVG inspection, validation, redraws and exports");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode=1; });
