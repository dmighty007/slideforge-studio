(() => {
    const { register, check, table, backbone, num, clamp, matrix, fmt } = ScientificPlots;
    const maximum = 200;

    function fromPdb(source) {
        const residues = backbone(source).filter(r => r.CA);
        check(residues.length >= 2 && residues.length <= maximum, "Choose a PDB region with 2–200 Cα positions.");
        return ["Residue,X,Y,Z,Segment", ...residues.map(r => [r.id, ...r.CA, r.segment].join(","))].join("\n");
    }

    function positions(data, ctx) {
        const rows = table(data.data, ctx, maximum+1, 5);
        if (/^x(?:\s|\(|$)/i.test(rows[0][1])) rows.shift();
        check(rows.length >= 2 && rows.length <= maximum, "Use 2–200 residues in sequence order.");
        const seen = new Set();
        return rows.map(([id,x,y,z,segment = ""], i) => {
            const xyz = [x,y,z].map(num);
            check(id && xyz.every(Number.isFinite), "Position " + (i+1) + " needs a residue ID and three coordinates in Å.");
            check(!seen.has(id), "Duplicate residue ID " + id + ". Include chain IDs for multiple chains.");
            seen.add(id);
            return {id, xyz, segment};
        });
    }

    register({
        id: "contact-map", name: "Contact Map", icon: "fa-solid fa-braille",
        description: "Display residue contacts or distances from Cα coordinates or a PDB structure.",
        insert: {fill: true, category: "Biology", label: "Contact map", keywords: "distance matrix protein molecular residue contacts PDB C-alpha"},
        defaultSize: {width:510, height:510},
        defaultData: {
            data: "Residue,X,Y,Z\nA1,0,0,0\nA2,3.8,0,0\nA3,7.6,0,0\nA4,11.4,0,0\nA5,15.2,0,0\nA6,17,3.3,0\nA7,15.2,6.6,0\nA8,11.4,6.6,0\nA9,7.6,6.6,0\nA10,3.8,6.6,0\nA11,0,6.6,0\nA12,-2.5,9.4,0",
            cutoff:8, gap:2, mode:"contact", lower:false,
        },
        fields: [
            {key:"data", label:"Residue positions (Å)", type:"table", columns:["ID","X","Y","Z","Segment"], rows:7, fromPdb,
                hint:"Load a PDB for first-model Cα coordinates or paste up to 200 rows in sequence order. Segment is optional."},
            {key:"mode", label:"Map", type:"select", options:[{value:"contact",label:"Within cutoff"},{value:"distance",label:"Distance (Å)"}]},
            {key:"cutoff", label:"Contact cutoff (Å)", type:"number", min:0.01, max:10000, step:"any", when:{mode:"contact"}},
            {key:"gap", label:"Exclude nearby positions", type:"number", min:0, max:199, step:1,
                hint:"Skip this many neighbours on both sides within each segment. Zero excludes only self-pairs."},
            {key:"lower", label:"Layout", type:"checkbox", checkboxLabel:"Lower triangle only"},
        ],
        normalize(d) {
            return { cutoff:clamp(+d.cutoff || 8, .01, 10000), gap:clamp(Math.round(+d.gap || 0),0,199),
                mode:d.mode === "distance" ? "distance" : "contact", lower:d.lower === true };
        },
    }, (data,ctx,g) => {
        const residues = positions(data,ctx);
        const distance = (i,j) => Math.hypot(...residues[i].xyz.map((v,k) => v-residues[j].xyz[k]));
        const skip = (i,j) => residues[i].segment === residues[j].segment && Math.abs(i-j) <= data.gap;
        const shades = ["#164889","#2368aa","#3489bd","#5aacc7","#94ced2","#c3e5e2","#e1f2ef","#f1f8fa"];
        const excluded = "#cbd5e1", contact = "#006a96", outside = "#edf3f8";
        let max = 0, count = 0, eligible = 0;
        for (let i = 1; i < residues.length; i++) for (let j = 0; j < i; j++) {
            if (skip(i,j)) continue;
            const d = distance(i,j);
            max = Math.max(max,d);
            eligible++;
            if (d <= data.cutoff) count++;
        }
        check(eligible, "All pairs are excluded. Reduce the neighbour count.");
        const binary = data.mode === "contact";
        matrix(g, {
            names:residues.map(r => r.id), lower:data.lower,
            key:binary ? [[count+(count === 1 ? " pair ≤ " : " pairs ≤ ")+data.cutoff+" Å",contact], ["Farther",outside], ["Excluded",excluded]]
                : [["0 Å",shades[0]], [fmt(max)+" Å",shades.at(-1)], ["Excluded",excluded]],
            cell(i,j) {
                if (skip(i,j)) return {fill:excluded};
                const d = distance(i,j);
                return {fill:binary ? (d <= data.cutoff ? contact : outside) : shades[Math.round(7*d/(max || 1))]};
            },
            detail(i,j) {
                const d = distance(i,j);
                const state = skip(i,j) ? " · excluded" : binary && d <= data.cutoff ? " · contact" : "";
                return residues[i].id + " ↔ " + residues[j].id + "\n" + fmt(d) + " Å" + state;
            },
        });
    });
})();
