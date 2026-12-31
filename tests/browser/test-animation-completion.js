const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.setContent('<div id="first"></div><div id="second"></div><div id="third"></div>');
        for (const file of ['animation-utils.js', 'animation-engine.js']) {
            await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/animations', file) });
        }
        await page.evaluate(() => {
            window.state = { slides: [{ elements: ['first', 'second'].map(id => ({
                id, animation: { timelines: [{ animations: [{
                    id, type: 'fadeIn', trigger: 'on-click', duration: 200,
                    startOpacity: 0, endOpacity: 1, easing: 'linear',
                }] }] },
            })) }] };
            window.playBuild = id => playConfiguredSlideAnimations(0, {
                trigger: 'on-click', animationIds: [id], restoreBeforePlay: false,
            });
            playBuild('first');
            getAnimationEngine().seek(60);
        });
        const partial = await page.$eval('#first', el => Number(el.style.opacity));
        assert(partial > 0 && partial < 1);
        await page.evaluate(() => playBuild('second'));
        assert.equal(await page.$eval('#first', el => el.style.opacity), '1', 'rapid click must finish previous build');

        // A click while an object is still moving. The one the click moves on goes from where it was caught; one the click
        // does not touch finishes its own way. Neither jumps (the ball of a rare-event slide leapt to its next basin).
        const moves = await page.evaluate(() => {
            stopSlideAnimations({ discardSnapshots: true, restoreElements: false, seekToStart: false });
            const path = (id, trigger, from, to) => ({ id, type: 'moveAlongPath', trigger, duration: 10000, easing: 'linear', pathType: 'linearPoints', linearPoints: [{ x: from, y: 0 }, { x: to, y: 0 }] });
            const fade = id => ({ id, type: 'fadeIn', trigger: 'on-click', duration: 200, startOpacity: 0, endOpacity: 1, easing: 'linear' });
            window.state = { slides: [{ elements: [
                { id: 'first', animation: { timelines: [{ animations: [path('m1', 'on-slide', 0, 1000), path('m2', 'on-click', 1000, 2000)] }] } },
                { id: 'second', animation: { timelines: [{ animations: [fade('f1')] }] } },
                { id: 'third', animation: { timelines: [{ animations: [{ ...fade('f2'), delay: 5000 }] }] } },
            ] }] };
            const x = () => new DOMMatrix(document.getElementById('first').style.transform || 'none').e;
            const engine = getAnimationEngine();
            engine.setSpeed(1);
            const out = {};
            playConfiguredSlideAnimations(0, { trigger: 'on-slide' });
            engine.pause(); engine.isPlaying = true; engine.seek(3000);
            out.caught = x();
            playConfiguredSlideAnimations(0, { trigger: 'on-click', animationIds: ['m2', 'f2'], restoreBeforePlay: false });
            out.handedOver = x();
            engine.seek(100); out.gliding = x();
            engine.seek(1000); out.onPath = x();
            playBuild('f1');
            out.untouched = x();
            out.earlier = document.getElementById('third').style.opacity;
            out.carried = engine.carried.length;
            finishSlideAnimations();
            out.finished = x();
            out.left = engine.carried.length;
            return out;
        });
        assert(Math.abs(moves.caught - 300) < 1, `test setup: ${JSON.stringify(moves)}`);
        assert(Math.abs(moves.handedOver - 300) < 2, `the next click must take the object from where it is: ${JSON.stringify(moves)}`);
        assert(moves.gliding > 310 && moves.gliding < 1010, `it glides to its new path: ${JSON.stringify(moves)}`);
        assert(Math.abs(moves.onPath - 1100) < 1, `then follows it on time: ${JSON.stringify(moves)}`);
        assert(Math.abs(moves.untouched - 1100) < 40 && moves.carried === 1, `a click for something else leaves a motion running: ${JSON.stringify(moves)}`);
        assert(moves.earlier === '1', `what the earlier click still had to show comes before the new one: ${JSON.stringify(moves)}`);
        assert(moves.finished === 2000 && moves.left === 0, `everything can still be brought to its end: ${JSON.stringify(moves)}`);

        // Hold rendering frames back: the stop timer must still commit the end state.
        await page.evaluate(() => {
            stopSlideAnimations();
            window.requestAnimationFrame = () => 0;
            getAnimationEngine().setSpeed(0.5);
            playBuild('f1');
        });
        await page.waitForTimeout(550);
        assert.equal(await page.$eval('#second', el => el.style.opacity), '1', 'timer must finish even without rendering frames');
        assert.equal(await page.evaluate(() => getAnimationEngine().isPlaying), false);
        console.log('PASS: rapid clicks, clicks during a motion and delayed rendering finish animation states');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
