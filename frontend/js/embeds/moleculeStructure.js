// Secondary structure from backbone hydrogen bonds: DSSP (Kabsch & Sander, Biopolymers 22, 2577, 1983), with the
// current program's rule that a π-helix wins over an α-helix. NGL guesses from C-alpha distances when a file has no
// HELIX or SHEET records (GRO never has them, a simulation's PDB rarely), and loses short strands and helix ends.
// Codes: h, g, i (helices), e (strand) and l (everything else). A one-pair bridge has no ladder and counts as loop.
// A chain without backbone atoms (C-alpha only) keeps the guess, less its helices of one or two residues.
// Atoms are looked up once, so assign() can run on every frame of a trajectory: it returns one code for each protein
// residue, to keep, and apply() puts such codes on the structure and says whether that changed anything.
// This function also runs inside the molecule's frame and the exported web viewer, so it uses nothing outside itself.
function moleculeStructureAssigner(structure, format, data) {
    const { residueStore } = structure;
    const residue = structure.getResidueProxy(), atom = structure.getAtomProxy();

    // NGL can merge unnamed chains across TER, or split a wrapped chain at
    // the cell edge. Use the explicit PDB boundaries of the first model.
    // GRO has no chain identifiers, so rely on the repaired C–N distances.
    const starts = new Set();
    let useChainIndex = format !== "gro";
    if (format === "pdb") {
        let n = 0, previous = null;
        for (const [line] of data.matchAll(/^(?:ATOM\b|HETATM|TER\b|ENDMDL\b|END\b|MODEL\b).*$/gm)) {
            if (line.startsWith("TER")) { previous = null; continue; }
            if (!line.startsWith("ATOM") && !line.startsWith("HETATM")) {
                if (n) break;
                continue;
            }
            if (n && previous !== line[21]) starts.add(n);
            previous = line[21];
            n++;
        }
        // If the parser skipped records, raw atom offsets cannot be used.
        useChainIndex = n !== structure.atomCount;
        if (useChainIndex) starts.clear();
    }
    const chainBreaks = new Set();
    // The carbonyl O of a last residue has another name in each force field.
    const oxygens = ["O", "OT1", "O1", "OC1", "OT", "OXT"];
    const sites = [], measured = new Set(), protein = [];
    let last = null; // C and O of the residue before, also of a cap (ACE) that is no residue of its own here
    for (let r = 0; r < residueStore.count; r++) {
        residue.index = r;
        if (r && (starts.has(residueStore.atomOffset[r]) ||
            (useChainIndex && residueStore.chainIndex[r] !== residueStore.chainIndex[r - 1]))) {
            chainBreaks.add(r);
            last = null;
        }
        const at = {};
        for (let i = residueStore.atomOffset[r], end = i + residueStore.atomCount[r]; i < end; i++) {
            atom.index = i;
            at[atom.atomname] ??= i;
        }
        const { N, CA, C } = at;
        const O = at[oxygens.find(name => at[name] !== undefined)];
        if (residue.isProtein()) {
            if (N !== undefined && CA !== undefined && C !== undefined && O !== undefined) {
                measured.add(residue.chainIndex);
                sites.push({ k: protein.length, r, N, CA, C, O, last, model: residue.modelIndex,
                    donor: !["PRO", "HYP", "DPR"].includes(residue.resname.toUpperCase()) });
            }
            protein.push(r);
        }
        last = C !== undefined && O !== undefined ? { r, C, O } : null;
    }
    // What a residue has where DSSP finds nothing: loop, or NGL's guess in a chain without backbone atoms.
    const guess = new Map(protein.map(r => (residue.index = r, [r, residue.isHelix() ? "h" : residue.isSheet() ? "e" : "l"])));
    function long(r, least) {
        let first = r, end = r + 1;
        while (end - first < least && !chainBreaks.has(first) && guess.get(first - 1) === guess.get(r)) first--;
        while (end - first < least && !chainBreaks.has(end) && guess.get(end) === guess.get(r)) end++;
        return end - first >= least;
    }
    const rest = Uint8Array.from(protein, r => {
        residue.index = r;
        const type = guess.get(r);
        const kept = !measured.has(residue.chainIndex) && type !== "l" && long(r, type === "h" ? 3 : 2);
        return (kept ? type : "l").charCodeAt(0);
    });

    function apply(codes) {
        let changed = false;
        protein.forEach((r, k) => {
            if (residueStore.sstruc[r] === codes[k]) return;
            residueStore.sstruc[r] = codes[k];
            changed = true;
        });
        return changed;
    }
    return { assign, apply, chainBreaks, protein, residues: sites.length };

    function assign(coords) {
        const codes = rest.slice();
        const x = i => coords[3 * i], y = i => coords[3 * i + 1], z = i => coords[3 * i + 2];
        const distance = (a, b) => Math.hypot(x(a) - x(b), y(a) - y(b), z(a) - z(b));
        const chain = sites.map((site, i) => {
            const { N, last, donor } = site;
            const bonded = last !== null && distance(last.C, N) < 2.5;
            let H = null;
            if (bonded && donor) {
                const length = distance(last.C, last.O) || 1;
                H = [x, y, z].map(axis => axis(N) + (axis(last.C) - axis(last.O)) / length);
            }
            return { ...site, H, joined: bonded && last.r === sites[i - 1]?.r };
        });
        const count = chain.length;
        // breaks[i]: chain breaks up to residue i, so i to j is one piece when both have the same number.
        const breaks = new Int32Array(count);
        for (let i = 1; i < count; i++) breaks[i] = breaks[i - 1] + (chain[i].joined ? 0 : 1);
        const unbroken = (a, b) => a >= 0 && b < count && breaks[a] === breaks[b];

        // The two strongest acceptors of each N-H, among residues with C-alpha atoms closer than 9 Å.
        const acceptors = Array.from({ length: count }, () => [[0, -1], [0, -1]]);
        function measure(donor, acceptor) {
            const { H, N } = chain[donor], { C, O } = chain[acceptor];
            if (!H) return;
            const toH = i => Math.hypot(x(i) - H[0], y(i) - H[1], z(i) - H[2]);
            const [on, ch, oh, cn] = [distance(O, N), toH(C), toH(O), distance(C, N)];
            let energy = -9.9; // kcal/mol
            if (Math.min(on, ch, oh, cn) >= 0.5) energy = Math.max(-9.9, Math.round(27888 * (1 / on + 1 / ch - 1 / oh - 1 / cn)) / 1000);
            const best = acceptors[donor];
            if (energy < best[0][0]) {
                best[1] = best[0];
                best[0] = [energy, acceptor];
            } else if (energy < best[1][0]) best[1] = [energy, acceptor];
        }
        const near = [];
        const order = chain.map((_, i) => i).sort((a, b) => x(chain[a].CA) - x(chain[b].CA));
        for (let k = 0; k < count; k++) {
            const a = chain[order[k]];
            for (let m = k + 1; m < count; m++) {
                const b = chain[order[m]];
                if (x(b.CA) - x(a.CA) >= 9) break;
                if (a.model === b.model && distance(a.CA, b.CA) < 9) near.push([Math.min(order[k], order[m]), Math.max(order[k], order[m])]);
            }
        }
        near.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        for (const [i, j] of near) {
            measure(i, j);
            if (j !== i + 1 || !chain[j].joined) measure(j, i);
        }
        const bond = (donor, acceptor) => acceptors[donor].some(([energy, i]) => i === acceptor && energy < -0.5);

        // Bridges between residues i and j, joined into ladders.
        const ladders = [], open = new Map();
        for (const [i, j] of near) {
            if (j < i + 3 || !unbroken(i - 1, i + 1) || !unbroken(j - 1, j + 1)) continue;
            const parallel = (bond(i + 1, j) && bond(j, i - 1)) || (bond(j + 1, i) && bond(i, j - 1));
            if (!parallel && !((bond(i + 1, j - 1) && bond(j + 1, i - 1)) || (bond(j, i) && bond(i, j)))) continue;
            const key = (a, b) => `${parallel}:${a}:${b}`;
            let ladder = open.get(key(i, j));
            if (ladder) open.delete(key(i, j));
            else ladders.push(ladder = { parallel, i: [i, i], j: [j, j] });
            ladder.i[1] = i;
            ladder.j[parallel ? 1 : 0] = j;
            open.set(key(i + 1, parallel ? j + 1 : j - 1), ladder);
        }
        // A β-bulge: two ladders with at most one extra residue in one strand and four in the other are one ladder.
        ladders.sort((a, b) => a.i[0] - b.i[0]);
        for (let a = 0; a < ladders.length; a++) {
            const one = ladders[a];
            for (let b = a + 1; b < ladders.length; b++) {
                const two = ladders[b];
                const gapI = two.i[0] - one.i[1];
                if (gapI >= 6) break;
                const gapJ = one.parallel ? two.j[0] - one.j[1] : one.j[0] - two.j[1];
                if (one.parallel !== two.parallel || gapI <= 0 || gapJ <= 0) continue;
                if (!unbroken(one.i[0], two.i[1]) || !unbroken(Math.min(one.j[0], two.j[0]), Math.max(one.j[1], two.j[1]))) continue;
                if (!(gapJ < 3 || (gapJ < 6 && gapI < 3))) continue;
                one.i[1] = two.i[1];
                one.j[one.parallel ? 1 : 0] = two.j[one.parallel ? 1 : 0];
                ladders.splice(b--, 1);
            }
        }
        const types = new Array(count).fill("l");
        for (const { i, j } of ladders) {
            if (i[0] === i[1]) continue;
            for (const [from, to] of [i, j]) types.fill("e", from, to + 1);
        }

        // Two turns in a row make a helix: α over anything, 3-10 only where nothing else is, π over α.
        const turn = (i, span) => unbroken(i, i + span) && bond(i + span, i);
        for (const [type, span, over] of [["h", 4, "lehgi"], ["g", 3, "lg"], ["i", 5, "lih"]]) {
            for (let i = 1; i + span < count; i++) {
                if (!turn(i - 1, span) || !turn(i, span)) continue;
                if (types.slice(i, i + span).every(t => over.includes(t))) types.fill(type, i, i + span);
            }
        }

        chain.forEach((site, i) => { codes[site.k] = types[i].charCodeAt(0); });
        return codes;
    }
}
