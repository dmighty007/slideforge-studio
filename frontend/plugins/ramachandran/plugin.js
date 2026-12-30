(() => {
    const { register, check, backbone, trace, num, clamp, fmt, palette } = ScientificPlots;
    const subtract = (a,b) => a.map((v,i) => v-b[i]);
    const dot = (a,b) => a.reduce((s,v,i) => s+v*b[i],0);
    const linked = (a,b) => a && b && a.segment === b.segment && a.C && b.N &&
        Math.hypot(...subtract(a.C,b.N)) <= 2;

    // Signed angle between the projections of BA and CD normal to BC.
    function torsion(a,b,c,d) {
        const bc = subtract(c,b), length = Math.hypot(...bc);
        if (!length) return NaN;
        const axis = bc.map(v => v/length);
        const project = v => subtract(v, axis.map(x => x*dot(axis,v)));
        const v = project(subtract(a,b)), w = project(subtract(d,c));
        if (Math.hypot(...v) < 1e-9 || Math.hypot(...w) < 1e-9) return NaN;
        const cross = axis.map((_,i) => axis[(i+1)%3]*v[(i+2)%3] - axis[(i+2)%3]*v[(i+1)%3]);
        return Math.atan2(dot(cross,w),dot(v,w))*180/Math.PI;
    }
    function fromPdb(source) {
        const residues = backbone(source);
        const rows = ["Phi,Psi,Residue"];
        residues.forEach((r,i) => {
            const prev = residues[i-1], next = residues[i+1];
            if (!r.CA || !linked(prev,r) || !linked(r,next)) return;
            const phi = torsion(prev.C,r.N,r.CA,r.C);
            const psi = torsion(r.N,r.CA,r.C,next.N);
            if (Number.isFinite(phi) && Number.isFinite(psi)) rows.push([phi.toFixed(3),psi.toFixed(3),r.id].join(","));
        });
        check(rows.length > 1, "No continuous backbone with both φ and ψ angles in the first PDB model.");
        return rows.join("\n");
    }

    register({
        id: "ramachandran", name: "Ramachandran Plot", icon: "fa-solid fa-circle-nodes",
        description: "Inspect backbone φ and ψ angles from a PDB structure, a table or an XVG file.",
        insert: {fill: true, category: "Biology", label: "Ramachandran plot", keywords: "backbone torsions phi psi protein residue PDB GROMACS rama XVG"},
        defaultSize: {width:530,height:520},
        defaultData: {
            data:"Phi,Psi,Residue\n-65,-38,ALA1\n-68,-39,LEU2\n-59,-47,GLU3\n-63,-51,GLN4\n-71,-29,PRO5\n-73,-45,ALA6\n-55,-34,ARG7\n-77,141,PRO8\n-118,130,GLU9\n-132,119,ILE10\n-107,132,VAL11\n-116,144,ALA12\n-134,148,THR13\n-125,138,GLY14\n-95,122,LEU15\n-78,154,PRO16\n58,33,GLY17\n78,18,GLY18\n-63,-25,ASN19\n-81,-19,PRO20",
            distinguish:true, labels:false, radius:5,
        },
        fields: [
            {key:"data",label:"Backbone angles (degrees)",type:"table",columns:["φ","ψ","Residue"],rows:7,acceptXvg:true,fromPdb,
                hint:"Load PDB, CSV or XVG. PDB import skips termini, missing atoms and chain breaks. These points are observations, without quality classifications."},
            {key:"distinguish",label:"Residues",type:"checkbox",checkboxLabel:"Distinguish glycine and proline"},
            {key:"labels",label:"Labels",type:"checkbox",checkboxLabel:"Show residue IDs"},
            {key:"radius",label:"Point radius",type:"number",min:1,max:10,step:1},
        ],
        normalize(d) {
            return {distinguish:d.distinguish !== false, labels:d.labels === true, radius:clamp(+d.radius || 4,1,10)};
        },
    }, (data,ctx,g) => {
        const {rows} = trace(data.data,ctx,3);
        if (/^(phi|φ|ϕ)/i.test(rows[0][0])) rows.shift();
        check(rows.length && rows.length <= 4000, "Use 1–4,000 pairs of angles.");
        const axis = {min:-180, max:180, ticks:[-180,-120,-60,0,60,120,180]};
        const points = rows.map(([a,b,name],i) => {
            const phi = num(a), psi = num(b);
            check([phi,psi].every(v => Math.abs(v) <= 180), "Angle pair " + (i+1) + " needs φ and ψ in the interval −180° to 180°.");
            const match = (name || "").match(/(?:^|:)(GLY|PRO)(?:\d|-|$)/i);
            const group = !data.distinguish || !match ? 0 : match[1].toUpperCase() === "GLY" ? 1 : 2;
            return {phi,psi,name:name || "Point " + (i+1), group};
        });
        const types = data.distinguish ? ["Other","Gly","Pro"] : ["All residues"];
        const counts = types.map((_,i) => points.filter(p => p.group === i).length);
        const top = g.legend(types.map((label,i) => [label+" · "+counts[i],palette[i]]).filter((_,i) => counts[i]));
        const {x,y,left,right,top:y0,bottom} = g.axes(axis,axis,"φ (°)","ψ (°)",top,true);
        g.path(`M${left} ${y0}H${right}V${bottom}H${left}Z`,g.ink,'opacity=".38"');
        for (const p of points) {
            const px = x(p.phi), py = y(p.psi);
            g.dot(px,py,data.radius,palette[p.group],p.name+"\nφ "+fmt(p.phi)+"° · ψ "+fmt(p.psi)+"°",'fill-opacity=".8" stroke="#fff" stroke-width=".55"');
            if (data.labels) {
                const flip = px+g.measure(p.name)+data.radius+3 > g.width;
                g.text(px+(flip ? -1 : 1)*(data.radius+3),py+g.size*.3,p.name,flip ? "end" : "start");
            }
        }
    });
})();
