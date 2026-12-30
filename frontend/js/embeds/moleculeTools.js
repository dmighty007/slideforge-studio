// Only plain, bounded data crosses the sandbox boundary or enters the deck.
function normalizeMoleculeNotes(value) {
    const marks = [], views = [];
    for (const item of Array.isArray(value?.marks) ? value.marks.slice(0, 32) : []) {
        const atoms = item?.atoms;
        if (!Array.isArray(atoms) || ![1, 2, 3].includes(atoms.length) ||
            !atoms.every(i => Number.isSafeInteger(i) && i >= 0) || new Set(atoms).size !== atoms.length) continue;
        marks.push({ atoms: atoms.slice(), text: String(item.text || "").slice(0, 60) });
    }
    for (const item of Array.isArray(value?.views) ? value.views.slice(0, 32) : []) {
        const view = normalizeMoleculeViewState(item);
        if (view) views.push({ ...view, name: String(item.name || "View").slice(0, 60),
            frame: Math.max(1, Math.min(1000000, Math.round(Number(item.frame) || 1))) });
    }
    return { marks, views };
}

// Relays only within the originating slide, in the editor and the Web ZIP.
function installMoleculeSync() {
    const leaders = new WeakMap();
    window.addEventListener("message", event => {
        const data = event.data;
        if (data?.type !== "pptmaker:molecule:sync" || !Number.isFinite(data.progress)) return;
        const source = Array.from(document.querySelectorAll("iframe[data-sf-molecule]")).find(f => f.contentWindow === event.source);
        const slide = source?.closest("section, .slide") || source?.closest("[data-slide-index]");
        if (!slide) return;
        const leader = leaders.get(slide);
        if (!data.manual && leader?.isConnected && source !== leader && data.playing) return;
        if (data.playing) leaders.set(slide, source);
        else leaders.delete(slide);
        for (const other of slide.querySelectorAll("iframe[data-sf-molecule]")) {
            if (other !== source) other.contentWindow?.postMessage({
                type: "pptmaker:molecule:follow", time: data.time, progress: data.progress, playing: data.playing === true, manual: data.manual === true,
            }, "*");
        }
    });
}

// Runs inside the viewer. NGL representations keep labels and measurements on
// the atoms during playback, rotation and high-resolution still exports.
function installMoleculeTools(api) {
    const { stage, component, payload } = api;
    const byId = id => document.getElementById(id);
    const panel = byId("inspect-panel"), toggle = byId("inspect-toggle");
    const mode = byId("inspect-mode"), result = byId("inspect-result"), name = byId("inspect-name");
    const views = byId("mol-views"), remove = byId("mol-remove-view");
    const label = byId("inspect-label"), focus = byId("inspect-focus"), undo = byId("inspect-undo");
    let chosen = [], atom, activeView = -1, drawings = [];
    let authoredMarks = payload.notes.marks.slice();
    let anchors = [];
    function layoutLabels() {
        if (anchors.length < 2) return;
        const placed = [];
        for (const anchor of anchors) {
            const pos = component.structure.getAtomProxy(anchor.index).positionToVector3();
            const { x, y } = stage.viewerControls.getPositionOnCanvas(pos);
            let lane = 0;
            while (placed.some(p => Math.abs(p.x-x) < 110 && Math.abs(p.y-y-22*lane) < 20)) lane++;
            placed.push({ x, y: y+22*lane });
            if (lane !== anchor.lane) {
                anchor.repr.setParameters({ yOffset: 1 + lane * 2.8 });
                anchor.lane = lane;
            }
        }
    }
    function updateViews() {
        views.replaceChildren(new Option("Saved views", ""));
        payload.notes.views.forEach((v, i) => {
            const at = api.locate(v.frame);
            views.add(new Option(v.name + (api.frames() < 2 ? "" : at.exact ? " · " + (at.index + 1) : " · nearest to " + v.frame), String(i)));
        });
        if (activeView >= payload.notes.views.length) activeView = -1;
        views.value = activeView < 0 ? "" : String(activeView);
        views.hidden = payload.notes.views.length === 0;
        remove.disabled = activeView < 0;
    }
    const manager = byId("mol-items");
    function populateItems() {
        const previous = manager.value;
        manager.replaceChildren(new Option("Choose a mark or view", ""));
        for (const [key, items] of Object.entries(payload.notes)) items.forEach((item,i) => {
            const type = item.atoms ? ["","Label","Distance","Angle"][item.atoms.length] : "View";
            manager.add(new Option(type + " · " + (item.name || item.text || item.atoms?.join(", ")), key + "-" + i));
        });
        manager.value = previous;
        if (manager.selectedIndex < 0) manager.selectedIndex = 0;
    }
    manager.onchange = () => {
        const [key, index] = manager.value.split("-");
        const item = payload.notes[key]?.[index];
        byId("mol-rename").value = item?.name || item?.text || "";
        measuring = item?.atoms?.length > 1 && item.atoms.every(i => i < component.structure.atomCount) ? item : null;
        updateFrame();
    };
    for (const button of panel.querySelectorAll("[data-item]")) button.onclick = () => {
        if (!manager.value || api.presenting() || payload.locked) return;
        const [key, raw] = manager.value.split("-"), list = payload.notes[key];
        const index = Number(raw), action = button.dataset.item;
        if (action === "rename") {
            const value = byId("mol-rename").value.trim();
            if (!value) return;
            list[index][key === "views" ? "name" : "text"] = value;
        } else if (action === "delete") {
            list.splice(index, 1);
            manager.value = "";
        } else {
            const j = index + (action === "up" ? -1 : 1);
            if (!list[j]) return;
            [list[index], list[j]] = [list[j], list[index]];
            manager.value = key + "-" + j;
        }
        if (key === "views") activeView = -1;
        commit();
        manager.onchange();
    };
    const residues = byId("mol-residues"), query = byId("mol-search");
    const browser = query.closest("details");
    let resultsStale = true;
    function refreshResidues() {
        resultsStale = false;
        const selected = residues.value;
        const tokens = query.value.trim().toLowerCase().split(/\s+/);
        const matches = [];
        const res = component.structure.getResidueProxy();
        for (let i = 0; i < component.structure.residueStore.count && matches.length < 100; i++) {
            res.index = i;
            const title = [res.chainname, res.resname + res.resno + (res.inscode || ""), api.secondaryType(res)].filter(Boolean).join(" · ");
            const lower = title.toLowerCase();
            if (tokens.every(token => lower.includes(token))) matches.push({ title, value: String(i) });
        }
        // Keep the active choice and avoid rebuilding the menu during playback
        // if the changed residues are outside these results.
        if (residues.length === matches.length + 1 && matches.every(({title, value}, i) =>
            residues.options[i + 1].value === value && residues.options[i + 1].text === title)) return;
        residues.replaceChildren(new Option(matches.length ? "Fit a residue…" : "No matches", ""),
            ...matches.map(({ title, value }) => new Option(title, value)));
        if (matches.some(match => match.value === selected)) residues.value = selected;
    }
    function refreshIfOpen() {
        if (resultsStale && !panel.hidden && browser.open) refreshResidues();
    }
    query.oninput = refreshResidues;
    browser.ontoggle = refreshIfOpen;
    residues.onchange = () => {
        if (!residues.value) return;
        api.pause();
        const res = component.structure.getResidueProxy(Number(residues.value));
        const atoms = Array.from({length: res.atomCount}, (_,i) => res.atomOffset + i);
        api.focus("@" + atoms.join(","));
    };
    function draw() {
        populateItems();
        drawings.forEach(r => { if (component.reprList.includes(r)) component.removeRepresentation(r); });
        drawings = [];
        const labels = {}, pairs = [], triples = [];
        for (const mark of payload.notes.marks) {
            if (mark.atoms.some(i => i >= component.structure.atomCount)) continue;
            if (mark.atoms.length === 1) labels[mark.atoms[0]] = mark.text;
            if (mark.atoms.length === 2) pairs.push(mark.atoms);
            if (mark.atoms.length === 3) triples.push(mark.atoms);
        }
        const style = { color: "#f97316", labelColor: "#ffffff", labelSize: 2.2, labelBackground: true, labelBackgroundColor: "#0f172a" };
        if (pairs.length) drawings.push(component.addRepresentation("distance", { ...style, atomPair: pairs, labelUnit: "angstrom" }));
        if (triples.length) drawings.push(component.addRepresentation("angle", { ...style, atomTriple: triples, sectorVisible: false }));
        anchors = Object.keys(labels).map(key => {
            const repr = component.addRepresentation("label", {
                sele: "@" + key, labelType: "text", labelText: labels,
                color: "#ffffff", backgroundColor: "#0f172a", showBackground: true, backgroundOpacity: 0.85,
                zOffset: 2, yOffset: 1, radiusType: "size", radiusSize: 2.2,
            });
            drawings.push(repr);
            return { index: Number(key), repr, lane: 0 };
        });
        layoutLabels();
        api.changed();
        undo.disabled = !payload.notes.marks.length;
        api.drawn();
    }
    function commit() {
        updateViews();
        draw();
        if (api.presenting() || payload.locked) return;
        authoredMarks = payload.notes.marks.slice();
        window.parent.postMessage({
            type: "pptmaker:molecule:notes", elementId: payload.elementId, notes: payload.notes,
        }, "*");
    }
    function addMark(atoms, text = "") {
        if (payload.notes.marks.length >= 32) {
            result.textContent = "Remove a mark before adding another.";
            return;
        }
        payload.notes.marks.push({ atoms, text });
        commit();
    }
    function visit(i) {
        const target = payload.notes.views[i];
        if (!target) return;
        activeView = i;
        updateViews();
        api.visit(target);
    }
    function describe(a) {
        return [a.chainname, a.resname + a.resno + (a.inscode || ""), a.atomname].filter(Boolean).join(" · ");
    }
    let measuring;
    let picked = null; // the line about the atom clicked, written again for each frame
    function updateFrame() {
        if (picked && !measuring) result.textContent = picked();
        if (!measuring || panel.hidden || !payload.notes.marks.includes(measuring)) return;
        const [u,v,w] = measuring.atoms.map(i => component.structure.getAtomProxy(i).positionToVector3());
        result.textContent = w ? (u.sub(v).angleTo(w.sub(v)) * 180 / Math.PI).toFixed(1) + "°" : u.distanceTo(v).toFixed(2) + " Å";
    }
    function resetPicks() {
        measuring = null;
        picked = null;
        chosen = [];
        atom = null;
        label.disabled = focus.disabled = true;
        result.textContent = ["Click an atom to inspect it.", "Choose two atoms.", "Choose three atoms. The second is the vertex."][mode.selectedIndex];
    }
    function pick(proxy) {
        const a = proxy?.atom || proxy?.closestBondAtom;
        if (!a) return;
        api.pause();
        measuring = null;
        atom = a.index;
        focus.disabled = label.disabled = false;
        const info = describe(a);
        const index = a.index;
        const line = () => [info, a.element, "#" + a.serial, api.secondaryType(component.structure.getAtomProxy(index))].filter(Boolean).join(" · ");
        result.textContent = line();
        if (mode.value === "inspect") {
            picked = line;
            return;
        }
        if (chosen.includes(atom)) { result.textContent = "Choose a different atom."; return; }
        chosen.push(atom);
        const needed = mode.value === "distance" ? 2 : 3;
        if (chosen.length < needed) {
            result.textContent = info + " · " + chosen.length + " of " + needed;
            return;
        }
        addMark(chosen);
        measuring = payload.notes.marks.find(mark => mark.atoms === chosen);
        updateFrame();
        chosen = [];
    }
    toggle.hidden = false;
    toggle.onclick = () => {
        panel.hidden = !panel.hidden;
        refreshIfOpen();
        toggle.setAttribute("aria-expanded", String(!panel.hidden));
        resetPicks();
    };
    mode.onchange = resetPicks;
    focus.onclick = () => {
        if (atom == null) return;
        const residue = component.structure.getAtomProxy(atom).residueIndex;
        const selected = [];
        component.structure.eachAtom(a => { if (a.residueIndex === residue) selected.push(a.index); });
        api.focus("@" + selected.join(","));
    };
    label.onclick = () => {
        if (atom == null) return;
        addMark([atom], name.value.trim() || describe(component.structure.getAtomProxy(atom)));
        name.value = "";
    };
    undo.onclick = () => { payload.notes.marks.pop(); commit(); };
    byId("mol-save-view").onclick = () => {
        const state = api.view();
        if (!state) return;
        if (payload.notes.views.length >= 32) { result.textContent = "Remove a saved view first."; return; }
        api.pause();
        activeView = payload.notes.views.length;
        payload.notes.views.push({ ...state, frame: api.sourceFrame(), name: name.value.trim() || "View " + (activeView + 1) });
        name.value = "";
        commit();
    };
    views.onchange = () => {
        if (views.value) visit(Number(views.value));
        else { activeView = -1; updateViews(); }
    };
    remove.onclick = () => {
        if (activeView < 0) return;
        payload.notes.views.splice(activeView, 1);
        activeView = -1;
        commit();
    };
    stage.signals.clicked.add(proxy => {
        if (!panel.hidden) pick(proxy);
        else if (api.presenting() && payload.playback.advance && payload.notes.views.length) {
            visit((activeView + 1) % payload.notes.views.length);
        }
    });
    resetPicks();
    updateViews();
    draw();
    return {
        draw, updateFrame, layoutLabels,
        structureChanged() {
            resultsStale = true;
            refreshIfOpen();
        },
        updateViews,
        reset() {
            activeView = -1;
            updateViews();
            panel.hidden = true;
            toggle.setAttribute("aria-expanded", "false");
            if (JSON.stringify(authoredMarks) !== JSON.stringify(payload.notes.marks)) {
                payload.notes.marks = authoredMarks.slice();
                draw();
            }
        },
        sync(notes) {
            if (JSON.stringify(notes) === JSON.stringify(payload.notes)) return;
            payload.notes = notes;
            authoredMarks = notes.marks.slice();
            updateViews();
            draw();
        },
    };
}
