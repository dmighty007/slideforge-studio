// Cell vectors (three rows, Å) from the lengths and the cosines of the angles.
function moleculeCellVectors(a, b, c, alpha, beta, gamma) {
    const sin = Math.sqrt(1 - gamma ** 2);
    const y = (alpha - beta * gamma) / sin;
    return [a, 0, 0, b * gamma, b * sin, 0, c * beta, c * y, c * Math.sqrt(1 - beta ** 2 - y ** 2)];
}

// The cell of every frame in a PDB or GRO file, null where there is none to use. NGL keeps only the diagonal, which is wrong for a tilted cell.
function moleculeTextCells(text, format) {
    const cells = [];
    if (format === "gro") {
        const lines = text.matchAll(/[^\n]*\n|[^\n]+$/g);
        while (!lines.next().done) {
            const count = Number(lines.next().value?.[0]);
            if (!Number.isInteger(count) || count < 1) break;
            for (let i = 0; i < count; i++) lines.next();
            const v = (lines.next().value?.[0] || "").trim().split(/\s+/).map(n => 10 * Number(n));
            cells.push(v.length < 3 ? null : [v[0], v[3] || 0, v[4] || 0, v[5] || 0, v[1], v[6] || 0, v[7] || 0, v[8] || 0, v[2]]);
        }
    } else if (format === "pdb") {
        // One CRYST1 before the first model holds for all of them, until another one follows.
        let cell = null, inside = false;
        for (const [line] of text.matchAll(/^(?:CRYST1|MODEL\b|ENDMDL\b).*$/gm)) {
            if (line.startsWith("CRYST1")) {
                const [a, b, c] = [6, 15, 24].map(p => Number(line.slice(p, p + 9)));
                const cos = [33, 40, 47].map(p => Number(line.slice(p, p + 7)) || 90).map(deg => deg === 90 ? 0 : Math.cos(deg * Math.PI / 180));
                cell = moleculeCellVectors(a, b, c, ...cos);
                if (inside) cells[cells.length - 1] = cell;
            } else {
                inside = line.startsWith("MODEL");
                if (inside) cells.push(cell);
            }
        }
        if (!cells.length) cells.push(cell);
    }
    return cells.map(cell => moleculeNearestImage(cell) ? cell : null);
}

// Moves the atom at xyz[u] to its periodic image nearest to the one at from[v]. Null without a usable cell,
// such as the 1 x 1 x 1 Å placeholder that PDB files without a cell carry.
function moleculeNearestImage(box) {
    if (!box) return null;
    const [a, b, c, d, e, f, g, h, i] = box;
    const det = a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g);
    if (!Number.isFinite(det) || Math.abs(det) < 27) return null;
    return (xyz, u, from, v) => {
        const x = xyz[u] - from[v], y = xyz[u + 1] - from[v + 1], z = xyz[u + 2] - from[v + 2];
        const l = Math.round(((e * i - f * h) * x + (f * g - d * i) * y + (d * h - e * g) * z) / det);
        const m = Math.round(((h * c - i * b) * x + (i * a - g * c) * y + (g * b - h * a) * z) / det);
        const n = Math.round(((b * f - c * e) * x + (c * d - a * f) * y + (a * e - b * d) * z) / det);
        if (!l && !m && !n) return;
        xyz[u] -= l * a + m * d + n * g;
        xyz[u + 1] -= l * b + m * e + n * h;
        xyz[u + 2] -= l * c + m * f + n * i;
    };
}

// Bonds NGL could not see because the loaded structure is itself split across its cell: atoms of one residue, or
// the ends of neighbouring residues, whose nearest images are a bond length apart.
function moleculeBondsAcrossCell(structure, coords, cell, chainBreaks) {
    const { bondStore: bonds, residueStore: residues, atomCount } = structure;
    const nearest = coords && residues && moleculeNearestImage(cell);
    if (!nearest) return [];
    const group = Int32Array.from({ length: atomCount }, (_, i) => i);
    const find = i => {
        while (group[i] !== i) i = group[i] = group[group[i]];
        return i;
    };
    for (let k = 0; k < bonds.count; k++) group[find(bonds.atomIndex1[k])] = find(bonds.atomIndex2[k]);
    const found = [], moved = new Float64Array(3);
    function link(i, j, limit) {
        if (find(i) === find(j)) return;
        for (let k = 0; k < 3; k++) moved[k] = coords[3 * j + k];
        nearest(moved, 0, coords, 3 * i);
        if (Math.hypot(moved[0] - coords[3 * i], moved[1] - coords[3 * i + 1], moved[2] - coords[3 * i + 2]) > limit) return;
        found.push([i, j]);
        group[find(i)] = find(j);
    }
    const atom = structure.getAtomProxy();
    let ends = {};
    for (let r = 0; r < residues.count; r++) {
        const first = residues.atomOffset[r], last = first + residues.atomCount[r];
        const starts = {}, next = {};
        for (let i = first; i < last; i++) {
            atom.index = i;
            const name = atom.atomname;
            if (name === "N" || name === "P") starts[name] = i;
            if (name === "C" || name === "O3'") next[name] = i;
        }
        // Compared pair by pair only in residues that are in pieces.
        let whole = true;
        for (let i = first + 1; whole && i < last; i++) whole = find(i) === find(first);
        if (!whole && last - first <= 1000) {
            for (let i = first; i < last; i++) for (let j = i + 1; j < last; j++) link(i, j, 2.2);
        }
        // NGL can split a wrapped GRO chain. Only an explicit break rules out repair.
        if (!chainBreaks?.has(r)) {
            if (ends.C >= 0 && starts.N >= 0) link(ends.C, starts.N, 2);
            if (ends["O3'"] >= 0 && starts.P >= 0) link(ends["O3'"], starts.P, 2.2);
        }
        ends = next;
    }
    return found;
}

// Traverse a spanning forest once. A child's nearest periodic image is chosen
// relative to its already placed parent, even across a chain of wrapped bonds.
// coords and cell are the loaded structure's own.
function moleculeBondUnwrapper(structure, coords, cell, chainBreaks) {
    const { atomCount, bondStore: bonds } = structure;
    const extra = moleculeBondsAcrossCell(structure, coords, cell, chainBreaks);
    const edges = new Int32Array(2 * (bonds.count + extra.length));
    const next = new Int32Array(edges.length);
    const head = new Int32Array(atomCount).fill(-1);
    let used = 0;
    function add(a, b) {
        next[used] = head[a];
        head[a] = used;
        edges[used++] = b;
    }
    for (let i = 0; i < bonds.count; i++) {
        add(bonds.atomIndex1[i], bonds.atomIndex2[i]);
        add(bonds.atomIndex2[i], bonds.atomIndex1[i]);
    }
    for (const [a, b] of extra) {
        add(a, b);
        add(b, a);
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
        const nearest = moleculeNearestImage(box);
        if (!nearest || !size) return false;
        for (let k = 0; k < size; k++) nearest(xyz, 3 * order[k], xyz, 3 * parent[order[k]]);
        return true;
    };
}

// The graph reads independent coordinate arrays. Sampling never seeks the live viewer.
function installMoleculeTimeline(api) {
    const byId = id => document.getElementById(id);
    const canvas = byId("traj-plot"), mode = byId("traj-metric"), text = byId("traj-stat");
    const ctx = canvas.getContext("2d");
    const frames = api.count - 1;
    let hover = null;
    let samples = [], generation = 0, drag, pressed = 0, lastKey, description = "";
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
        const nearest = hover ?? api.current();
        const point = samples.reduce((a,b) => !a || Math.abs(b.i-nearest) < Math.abs(a.i-nearest) ? b : a, null);
        if (point?.counts) {
            const { helixColor, sheetColor, loopColor } = api.payload.playback;
            for (let n = 0; n < samples.length; n++) {
                const p = samples[n];
                const left = n ? x((samples[n-1].i + p.i) / 2) : x(p.i);
                const right = n + 1 < samples.length ? x((p.i + samples[n+1].i) / 2) : x(p.i) + 2;
                let y = 0;
                for (const [j, color] of [helixColor, sheetColor, loopColor].entries()) {
                    const height = h * p.counts[j] / p.total;
                    ctx.fillStyle = color;
                    ctx.fillRect(left, y, Math.max(1, right - left), height);
                    y += height;
                }
            }
            const [helix, sheet, loop] = point.counts;
            text.textContent = "Frame " + (point.i + 1) + " · Helix " + helix + " · β-sheet " + sheet + " · Loop " + loop + " residues";
        } else if (point) {
            const max = Math.max(...samples.map(p => p.value), 1e-8);
            ctx.strokeStyle = "#67e8f9";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            for (const p of samples) ctx.lineTo(x(p.i), h - 3 - (h - 7) * p.value / max);
            ctx.stroke();
            text.textContent = description + " · " + point.value.toFixed(2) + " Å at " + (point.i + 1) + " · peak " + max.toFixed(2);
        }
        if (hover != null && point) {
            ctx.fillStyle = "#0f172a";
            ctx.fillRect(x(point.i), 0, 2, h);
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
        const pairs = api.payload.notes.marks.filter(mark => mark.atoms.length === 2);
        const selected = mode.value;
        for (const option of mode.querySelectorAll("[data-pair]")) option.remove();
        pairs.forEach((mark, i) => {
            if (!i) return;
            const option = new Option(mark.text || "Distance " + (i + 1), "distance-" + i);
            option.dataset.pair = i;
            mode.add(option);
        });
        mode.value = selected.startsWith("distance-") && !pairs[Number(selected.slice(9))] ? "distance" : selected;
        const pairIndex = Number(mode.selectedOptions[0]?.dataset.pair || 0);
        const pair = pairs[pairIndex]?.atoms;
        const { align, fitSelection, correctPbc } = api.payload.playback;
        const key = JSON.stringify([mode.value, api.start(), api.end(), pairs[pairIndex], align, fitSelection, correctPbc]);
        if (key === lastKey) return draw();
        lastKey = key;
        samples = [];
        const token = ++generation;
        const distance = mode.value.startsWith("distance");
        const gyration = mode.value === "gyration";
        const secondary = mode.value === "structure";
        // The atoms of the fit, so that diffusing solvent does not drown the molecule's own change.
        const { atoms, reference, superpose } = api.fitted();
        canvas.classList.toggle("graph", !!mode.value);
        text.hidden = !mode.value;
        draw();
        if (!mode.value) return;
        if (distance && !pair) {
            text.textContent = "Measure a distance in Inspect first.";
            return;
        }
        if (!distance && !secondary && !atoms.length) {
            text.textContent = "No atoms match the alignment selection.";
            return;
        }
        text.textContent = "Sampling frames…";
        const points = [], steps = Math.min(199, api.end() - api.start());
        const group = atoms.length + (atoms.length === 1 ? " atom" : " atoms");
        description = distance ? (pairs[pairIndex].text || (pairIndex ? "Distance " + (pairIndex + 1) : "First distance"))
            : gyration ? "Rg · equal weights · " + group
            : (superpose ? "RMSD" : "RMSD without fit") + " of " + group;
        try {
            for (let k = 0; k <= steps; k++) {
                if (token !== generation) return;
                const i = api.start() + Math.round((api.end() - api.start()) * k / (steps || 1));
                if (secondary) {
                    const codes = await api.structureAt(i);
                    if (!codes?.length) throw new Error("No protein backbone to analyse.");
                    const counts = [0,0,0];
                    for (const code of codes) counts[code === 101 ? 1 : code === 108 ? 2 : 0]++; // e, l, helix
                    points.push({ i, counts, total: codes.length });
                    if (k % 4 === 0) await new Promise(requestAnimationFrame);
                    continue;
                }
                const xyz = await api.coordinates(i);
                let sum = 0;
                if (distance) {
                    for (let d = 0; d < 3; d++) sum += (xyz[3*pair[0]+d] - xyz[3*pair[1]+d]) ** 2;
                } else if (gyration) {
                    const center = [0,0,0];
                    for (const atom of atoms) for (let d = 0; d < 3; d++) center[d] += xyz[3*atom+d];
                    for (const atom of atoms) for (let d = 0; d < 3; d++) sum += (xyz[3*atom+d] - center[d] / atoms.length) ** 2;
                    sum /= atoms.length;
                } else {
                    for (const atom of atoms) for (let d = 0; d < 3; d++) sum += (xyz[3*atom+d] - reference[3*atom+d]) ** 2;
                    sum /= atoms.length;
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
        hover = null;
        pressed = event.clientX;
        drag = [index(event), index(event)];
    };
    // A click rarely stays on one pixel, and on a long trajectory each pixel is several frames.
    const dragged = event => Math.abs(event.clientX - pressed) >= 5;
    canvas.onpointermove = event => {
        if (!drag) {
            if (samples.length) { hover = index(event); draw(); }
            return;
        }
        drag[1] = dragged(event) ? index(event) : drag[0];
        draw();
    };
    canvas.onpointerleave = () => { hover = null; draw(); };
    canvas.onpointercancel = () => { drag = null; draw(); };
    canvas.onpointerup = event => {
        if (!drag) return;
        const a = drag[0], b = index(event);
        drag = null;
        if (a === b || !dragged(event) || !api.editable()) api.seek(b);
        else api.range(Math.min(a,b), Math.max(a,b));
        draw();
    };
    byId("traj-all").onclick = () => { if (api.editable()) api.range(0, frames); };
    new ResizeObserver(draw).observe(canvas);
    return { refresh, draw };
}
