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
                type: "pptmaker:molecule:follow", progress: data.progress, playing: data.playing === true, manual: data.manual === true,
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
    function draw() {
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
        if (Object.keys(labels).length) drawings.push(component.addRepresentation("label", {
            sele: "@" + Object.keys(labels).join(","), labelType: "text", labelText: labels,
            color: "#ffffff", backgroundColor: "#0f172a", showBackground: true, backgroundOpacity: 0.85,
            zOffset: 2, yOffset: 1, radiusType: "size", radiusSize: 2.2,
        }));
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
    function resetPicks() {
        chosen = [];
        atom = null;
        label.disabled = focus.disabled = true;
        result.textContent = ["Click an atom to inspect it.", "Choose two atoms.", "Choose three atoms. The second is the vertex."][mode.selectedIndex];
    }
    function pick(proxy) {
        const a = proxy?.atom || proxy?.closestBondAtom;
        if (!a) return;
        api.pause();
        atom = a.index;
        focus.disabled = label.disabled = false;
        const info = describe(a);
        result.textContent = info + " · " + a.element + " · #" + a.serial;
        if (mode.value === "inspect") return;
        if (chosen.includes(atom)) { result.textContent = "Choose a different atom."; return; }
        chosen.push(atom);
        const needed = mode.value === "distance" ? 2 : 3;
        if (chosen.length < needed) {
            result.textContent = info + " · " + chosen.length + " of " + needed;
            return;
        }
        const points = chosen.map(i => component.structure.getAtomProxy(i).positionToVector3());
        const [u, v, w] = points;
        result.textContent = w ? (u.sub(v).angleTo(w.sub(v)) * 180 / Math.PI).toFixed(1) + "°" : u.distanceTo(v).toFixed(2) + " Å";
        addMark(chosen);
        chosen = [];
    }
    toggle.hidden = false;
    toggle.onclick = () => {
        panel.hidden = !panel.hidden;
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
        draw,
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
