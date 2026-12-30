// Traverse a spanning forest once. A child's nearest periodic image is chosen
// relative to its already placed parent, even across a chain of wrapped bonds.
function moleculeBondUnwrapper(structure) {
    const { atomCount, bondStore: bonds } = structure;
    const edges = new Int32Array(2 * bonds.count);
    const next = new Int32Array(edges.length);
    const head = new Int32Array(atomCount).fill(-1);
    function add(k, a, b) {
        next[k] = head[a];
        head[a] = k;
        edges[k] = b;
    }
    for (let i = 0; i < bonds.count; i++) {
        add(2 * i, bonds.atomIndex1[i], bonds.atomIndex2[i]);
        add(2 * i + 1, bonds.atomIndex2[i], bonds.atomIndex1[i]);
    }
    const order = new Int32Array(atomCount), parent = new Int32Array(atomCount).fill(-1);
    let size = 0;
    for (let root = 0; root < atomCount; root++) {
        if (parent[root] >= 0 || head[root] < 0) continue;
        let cursor = size;
        parent[root] = root;
        order[size++] = root;
        while (cursor < size) {
            const a = order[cursor++];
            for (let j = head[a]; j >= 0; j = next[j]) {
                const b = edges[j];
                if (parent[b] >= 0) continue;
                order[size++] = b;
                parent[b] = a;
            }
        }
    }
    return (xyz, box) => {
        if (!box || !size) return false;
        const [a,b,c,d,e,f,g,h,i] = box;
        const det = a*(e*i-f*h) + b*(f*g-d*i) + c*(d*h-e*g);
        if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return false;
        for (let k = 0; k < size; k++) {
            const u = 3 * order[k], v = 3 * parent[order[k]];
            const x = xyz[u]-xyz[v], y = xyz[u+1]-xyz[v+1], z = xyz[u+2]-xyz[v+2];
            const l = Math.round(((e*i-f*h)*x + (f*g-d*i)*y + (d*h-e*g)*z)/det);
            const m = Math.round(((h*c-i*b)*x + (i*a-g*c)*y + (g*b-h*a)*z)/det);
            const n = Math.round(((b*f-c*e)*x + (c*d-a*f)*y + (a*e-b*d)*z)/det);
            xyz[u] -= l*a + m*d + n*g;
            xyz[u+1] -= l*b + m*e + n*h;
            xyz[u+2] -= l*c + m*f + n*i;
        }
        return true;
    };
}

// The graph reads independent coordinate arrays. Sampling never seeks the live viewer.
function installMoleculeTimeline(api) {
    const byId = id => document.getElementById(id);
    const canvas = byId("traj-plot"), mode = byId("traj-metric"), text = byId("traj-stat");
    const ctx = canvas.getContext("2d");
    const frames = api.count - 1;
    let samples = [], generation = 0, drag, lastKey, description = "";
    const index = event => Math.max(0, Math.min(frames, Math.round(frames *
        (event.clientX - canvas.getBoundingClientRect().left) / canvas.getBoundingClientRect().width)));
    function draw() {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        const scale = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
            canvas.width = Math.round(w * scale);
            canvas.height = Math.round(h * scale);
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const x = i => Math.round((w - 2) * i / frames);
        const start = drag ? Math.min(...drag) : api.start(), end = drag ? Math.max(...drag) : api.end();
        ctx.fillStyle = drag ? "#6366f1" : "#334569";
        ctx.fillRect(x(start), 0, x(end) - x(start) + 2, h);
        if (samples.length) {
            const max = Math.max(...samples.map(p => p.value), 1e-8);
            ctx.strokeStyle = "#67e8f9";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            for (const p of samples) ctx.lineTo(x(p.i), h - 3 - (h - 7) * p.value / max);
            ctx.stroke();
            const point = samples.reduce((a,b) => Math.abs(a.i-api.current()) <= Math.abs(b.i-api.current()) ? a : b);
            text.textContent = description + " · " + point.value.toFixed(2) + " Å at " + (point.i + 1) + " · peak " + max.toFixed(2);
        }
        ctx.fillStyle = "#fbbf24";
        for (const view of api.payload.notes.views) {
            const i = api.locate(view.frame);
            if (i.exact) ctx.fillRect(x(i.index), 0, 3, 7);
        }
        ctx.fillStyle = "#fff";
        ctx.fillRect(x(api.current()), 0, 2, h);
    }
    async function refresh() {
        const pair = api.payload.notes.marks.find(mark => mark.atoms.length === 2)?.atoms;
        const { align, fitSelection, correctPbc } = api.payload.playback;
        const key = JSON.stringify([mode.value, api.start(), api.end(), pair, align, fitSelection, correctPbc]);
        if (key === lastKey) return draw();
        lastKey = key;
        samples = [];
        const token = ++generation;
        const distance = mode.value === "distance";
        canvas.classList.toggle("graph", !!mode.value);
        text.hidden = !mode.value;
        draw();
        if (!mode.value) return;
        if (distance && !pair) {
            text.textContent = "Measure a distance in Inspect first.";
            return;
        }
        text.textContent = "Sampling frames…";
        const points = [], steps = Math.min(199, api.end() - api.start());
        description = distance ? "First distance" : "All-atom RMSD vs structure";
        try {
            for (let k = 0; k <= steps; k++) {
                if (token !== generation) return;
                const i = api.start() + Math.round((api.end() - api.start()) * k / (steps || 1));
                const xyz = await api.coordinates(i);
                let sum = 0;
                if (distance) {
                    for (let d = 0; d < 3; d++) sum += (xyz[3*pair[0]+d] - xyz[3*pair[1]+d]) ** 2;
                } else {
                    for (let j = 0; j < xyz.length; j++) sum += (xyz[j] - api.reference[j]) ** 2;
                    sum /= xyz.length / 3;
                }
                if (!Number.isFinite(sum)) throw new Error("Check the selected atoms.");
                points.push({ i, value: Math.sqrt(sum) });
                if (k % 8 === 0) await new Promise(requestAnimationFrame);
            }
            if (token === generation) { samples = points; draw(); }
        } catch (error) {
            if (token === generation) text.textContent = error.message;
        }
    }
    mode.onchange = refresh;
    canvas.onpointerdown = event => {
        canvas.setPointerCapture(event.pointerId);
        drag = [index(event), index(event)];
    };
    canvas.onpointermove = event => {
        if (!drag) return;
        drag[1] = index(event);
        draw();
    };
    canvas.onpointercancel = () => { drag = null; draw(); };
    canvas.onpointerup = event => {
        if (!drag) return;
        const a = drag[0], b = index(event);
        drag = null;
        if (a === b || !api.editable()) api.seek(b);
        else api.range(Math.min(a,b), Math.max(a,b));
        draw();
    };
    byId("traj-all").onclick = () => { if (api.editable()) api.range(0, frames); };
    new ResizeObserver(draw).observe(canvas);
    return { refresh, draw };
}
