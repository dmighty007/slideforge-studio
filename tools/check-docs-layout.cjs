// Browser smoke checks for the built MkDocs site. Serve the build locally first.
const { chromium } = require("playwright");
const assert = require("assert/strict"), fs = require("fs"), path = require("path");
const BASE_URL = process.env.DOCS_TEST_URL || "http://127.0.0.1:8095/";
const OUT = path.resolve(process.env.DOCS_TEST_OUTPUT || "output/docs-refresh");
(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    const results = [];
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: "light" });
        const page = await context.newPage(), errors = [], external = [], externalAssets = [];
        page.on("pageerror", e => errors.push(e.message));
        page.on("request", r => {
            if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(BASE_URL).origin) {
                external.push(r.url());
                if (["font", "image", "stylesheet", "script"].includes(r.resourceType())) externalAssets.push(r.url());
            }
        });
        const pages = ["", "install/", "getting-started/", "troubleshooting/", "guides/slides/", "guides/scientific-plots/", "guides/scientific-objects/", "guides/molecules/", "guides/landscapes/",
            "guides/presenting/", "guides/import-export/", "figures/", "features/", "showcase/", "shortcuts/", "DESKTOP/", "PLUGINS/", "releases/"];
        async function ready(route) {
            const response = await page.goto(new URL(route, BASE_URL).href, { waitUntil: "networkidle" });
            assert.equal(response.status(), 200);
            await page.evaluate(async () => {
                document.querySelectorAll("main img").forEach(image => { image.loading = "eager"; });
                await document.fonts.ready;
                // A picture for the other colour mode is not shown, and an unshown lazy picture may never load.
                await Promise.all([...document.querySelectorAll("main img")].filter(image => image.offsetParent).map(image => image.decode()));
            });
            assert.equal(await page.locator("main h1").count(), 1, "Each page needs one real heading");
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Horizontal page overflow: " + route);
            const text = await page.locator("main").textContent();
            assert(!/\]\([^)]*\.md\)|<!-- sf:/.test(text), "Unrendered Markdown: " + route);
        }
        for (const route of pages) {
            await ready(route);
            results.push({ page: route || "/", viewport: "desktop", images: await page.locator("main img").count() });
        }
        await ready("");
        assert(await page.evaluate(() => document.fonts.check('700 24px "Space Grotesk"') && document.fonts.check('400 16px "DM Sans"')));
        await page.screenshot({ path: path.join(OUT, "home-desktop.png"), fullPage: true });
        await page.locator("[data-md-component=palette] label:visible").click();
        await page.waitForFunction(() => document.body.getAttribute("data-md-color-scheme") === "slate");
        await page.screenshot({ path: path.join(OUT, "home-dark.png"), fullPage: true });
        await page.locator("[data-md-component=palette] label:visible").click();
        await page.waitForFunction(() => document.body.getAttribute("data-md-color-scheme") === "default");
        // Exercise real navigation, including instant navigation's document replacement.
        await page.locator(".sf-hero .md-button--primary").click();
        await page.waitForURL("**/install/");
        assert((await page.locator("main h1").textContent()).includes("Install"));
        // The scripts of docs/javascripts/site.js, reached by instant navigation as a reader does.
        await page.locator(".md-tabs a", { hasText: "Figures" }).click();
        await page.waitForURL("**/figures/");
        await page.locator("#sf-find").fill("xvg");
        await page.waitForFunction(() => { const shown = [...document.querySelectorAll(".sf-plate")].filter(p => p.offsetParent).length; return shown > 0 && shown < 10; });
        await page.locator(".md-header__button.md-logo").first().click();
        await page.waitForURL(BASE_URL);
        const tabs = page.locator(".sf-io [role=tab]");
        await tabs.nth(1).click();
        assert.equal(await page.locator(".sf-io-panel:visible").count(), 1);
        assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
        await page.locator(".sf-film button").click();
        assert(await page.locator(".sf-film video").evaluate(video => video.paused), "The film can be paused");
        await page.goto(new URL("guides/molecules/", BASE_URL).href);
        await page.locator("a.sf-zoom").first().click();
        await page.locator(".sf-lightbox img").waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".sf-lightbox[open]"));
        const calm = await browser.newPage({ reducedMotion: "reduce" });
        await calm.goto(BASE_URL, { waitUntil: "networkidle" });
        assert(await calm.locator(".sf-film video").evaluate(video => video.paused), "No film for readers who ask for less motion");
        await calm.close();

        await page.setViewportSize({ width: 390, height: 844 });
        for (const route of pages) {
            await ready(route);
            results.push({ page: route || "/", viewport: "mobile" });
        }
        await ready("");
        await page.screenshot({ path: path.join(OUT, "home-mobile.png"), fullPage: true });
        await page.locator('.md-header label[for="__drawer"]').click();
        await page.waitForFunction(() => document.getElementById("__drawer").checked);
        await page.screenshot({ path: path.join(OUT, "mobile-navigation.png") });
        await page.keyboard.press("Escape");

        // Follow document-local links and images, including raw HTML links MkDocs doesn't validate.
        await page.goto(BASE_URL);
        const targets = await page.evaluate(() => [...document.querySelectorAll("main a[href], main img[src]")].map(el => el.href || el.src).filter(url => /^https?:/.test(url)));
        const local = [...new Set(targets.filter(target => new URL(target).origin === new URL(BASE_URL).origin).map(target => { const u = new URL(target); u.hash = ""; return u.href; }))];
        for (const target of local) assert((await context.request.get(target)).ok(), "Broken local home target: " + target);
        assert.deepEqual(errors, [], "Unexpected browser error");
        assert.deepEqual(externalAssets, [], "Documentation must not depend on external visual assets");
        fs.writeFileSync(path.join(OUT, "validation.json"), JSON.stringify({ results, localTargetsChecked: local.length, browserErrors: errors, externalRequests: external }, null, 2));
        console.log("PASS docs: desktop/mobile pages, images, typography, dark mode, instant navigation, mobile drawer, local links; no external visual assets", results.length);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
