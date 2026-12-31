// Runs against a built wheel by default, or a disposable desktop server supplied via SLIDEFORGE_TEST_URL.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const repo = path.resolve(__dirname, '../..');

function startInstalledApp(work) {
    const server = spawn('slidehelix', ['--no-open', '--data-dir', path.join(work, 'data')], {
        cwd: work,
        env: { ...process.env, SLIDEFORGE_NO_UPDATE_CHECK: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const ready = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Installed app did not start')), 45_000);
        server.once('error', reject);
        server.once('exit', code => reject(new Error(`Installed app exited with code ${code}`)));
        for (const stream of [server.stdout, server.stderr]) {
            stream.on('data', chunk => {
                output += chunk;
                const url = output.match(/running at (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/)?.[1];
                if (url) {
                    clearTimeout(timeout);
                    resolve(url);
                }
            });
        }
        server.once('close', () => clearTimeout(timeout));
    });
    return { server, ready, output: () => output.replace(/token=[^\s]+/g, 'token=[redacted]') };
}

async function reloadProject(page) {
    await page.reload();
    await page.waitForFunction(() => _presentationPersistenceReady && currentPresentationId && currentAuthUser);
}

async function saveProject(page) {
    await page.getByTitle('Save Project', { exact: true }).click();
    await page.locator('.toolbar-save-btn.is-saved').waitFor();
}

async function exportPdf(page, work, filename) {
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByTitle('Export', { exact: true }).click();
    await page.getByRole('button', { name: /PDF Document/ }).click();
    const file = path.join(work, filename);
    await (await download).saveAs(file);
    const pdf = await readFile(file);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert(pdf.length > 1000, 'PDF has content');
}

async function openHome(page) {
    await page.getByTitle('Start screen: recent and new presentations', { exact: true }).click();
    await page.locator('#start-screen').waitFor();
}

async function checkSvgDownloads(page) {
    for (const [kind, filename] of [
        ['scene', /^slidehelix-scene\.svg$/],
        ['graph', /^slidehelix-graph-\d+\.svg$/],
        ['mermaid', /^slidehelix-mermaid-\d+\.svg$/],
    ]) {
        const download = page.waitForEvent('download', { timeout: 10000 });
        await page.evaluate(async kind => {
            if (kind === 'scene') {
                window.exportPresentationSceneSVG();
            } else if (kind === 'graph') {
                const { GraphSvgExporter } = await import('/js/graph/exporters/GraphSvgExporter.js');
                GraphSvgExporter.download({ nodes: [], edges: [] });
            } else {
                const { exportMermaidSvg } = await import('/js/mermaid/mermaid-export.js');
                exportMermaidSvg({ svgContent: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>' });
            }
        }, kind);
        const file = await download;
        assert.match(file.suggestedFilename(), filename);
        assert.match(await readFile(await file.path(), 'utf8'), /<svg\b/);
    }
    console.log('PASS SlideHelix SVG downloads for scenes, graphs and Mermaid diagrams');
}

async function checkExample(page, work) {
    const example = page.getByRole('button', { name: /Open scientific example/ });
    if (!(await example.isVisible())) await openHome(page);
    await example.click();
    await page.locator('#slides-container #calibration-chart canvas').waitFor();
    await page.locator('#slides-container #calibration-equation .katex').waitFor();
    await page.locator('#slides-container #calibration-chart').dblclick();
    const value = page.getByRole('spinbutton', { name: 'Calibration standard, row 2', exact: true });
    await value.fill('0.16');
    await value.press('Tab');
    await page.locator('#slides-container #calibration-equation').dblclick();
    await page.locator('#equation-input').fill('A = 0.014c + 0.020');
    await page.locator('#equation-modal button[onclick="insertEquation()"]').click();
    await saveProject(page);
    await reloadProject(page);
    assert.deepEqual(await page.evaluate(() => {
        const elements = state.slides[0].elements;
        return [elements.find(el => el.id === 'calibration-chart').chartData.datasets[0].data[1],
            elements.find(el => el.id === 'calibration-equation').latexSrc];
    }), [0.16, 'A = 0.014c + 0.020']);
    await exportPdf(page, work, 'example.pdf');
    console.log('PASS offline starter, edited chart and equation, save, reopen and PDF export');
}

async function checkImport(page, work, { format, file, expectedChanges, elementType }) {
    await openHome(page);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#start-screen').getByRole('button', { name: new RegExp(`^${format}`) }).click();
    await (await chooser).setFiles(path.join(work, file));
    await page.locator('#import-review-button').click();
    const review = page.getByRole('dialog', { name: `Review ${format} import` });
    await review.waitFor();
    for (const change of expectedChanges) await review.getByText(change).first().waitFor();
    const target = review.getByRole('button', { name: 'Source slide 3 · Go to slide 2' });
    await target.click();
    await page.waitForFunction(() => Reveal.getIndices().h === 1);
    assert.deepEqual(await page.evaluate(type => [state.slides.length, state.slides[1].elements.some(el => el.type === type)], elementType), [2, true]);
    const title = page.locator('#project-title-input');
    await title.fill(`${format} reviewed fixture`);
    await title.press('Enter');
    await saveProject(page);
    await reloadProject(page);
    assert.equal(await title.inputValue(), `${format} reviewed fixture`);
    await page.getByRole('button', { name: 'Review import', exact: true }).click();
    await target.waitFor();
    await review.getByRole('button', { name: 'Done', exact: true }).click();
    await exportPdf(page, work, `${format}.pdf`);
    console.log(`PASS ${format} import review, slide navigation, save, reopen and PDF export`);
}

(async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), 'slideforge-installed-'));
    let app, browser;
    try {
        execFileSync('python', [path.join(repo, 'tools/build-import-test-fixtures.py'), work], {
            env: { ...process.env, PYTHONPATH: path.join(repo, 'backend') },
            stdio: 'inherit',
        });
        const url = process.env.SLIDEFORGE_TEST_URL || await (app = startInstalledApp(work)).ready;
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
        // Every workflow, including the example and PDF export, must work with just the local app.
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            return ['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1'
                ? route.abort() : route.continue();
        });
        await page.goto(url);
        await page.waitForFunction(() => _presentationPersistenceReady && currentAuthUser);
        assert.match(await page.title(), /SlideHelix/);
        await checkExample(page, work);
        await checkSvgDownloads(page);
        await checkImport(page, work, {
            format: 'PowerPoint', file: 'Calibration.pptx', elementType: 'chart',
            expectedChanges: [
                'This slide could not be read and was skipped.', 'A picture could not be imported.',
                'Drawings were imported as pictures.', 'SlideHelix Fixture Font',
            ],
        });
        await checkImport(page, work, {
            format: 'Keynote', file: 'Calibration.key', elementType: 'image',
            expectedChanges: ['This slide could not be read and was skipped.', 'pictures that could not be found'],
        });
    } catch (error) {
        if (app) console.error(app.output());
        throw error;
    } finally {
        await browser?.close();
        if (app?.server.pid && app.server.exitCode === null && app.server.signalCode === null) {
            const closed = new Promise(resolve => app.server.once('close', resolve));
            // On Windows `slidehelix` is a launcher, and Python runs in a child that keeps the database open.
            if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(app.server.pid), '/t', '/f'], { stdio: 'ignore' });
            else app.server.kill();
            await closed;
        }
        // Windows can hold a file for a moment after the process using it has ended.
        await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
