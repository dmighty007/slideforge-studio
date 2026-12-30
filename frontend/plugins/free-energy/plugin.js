(() => {
    const { register, trace, num, fmt, check, colour, axis } = ScientificPlots;
    register({
        id: "free-energy", name: "Free Energy Profile", icon: "fa-solid fa-chart-line",
        description: "Plot a one-dimensional energy profile with optional uncertainty, reference and units.",
        insert: {fill: true, category: "Chemistry", label: "Free energy profile", keywords: "PMF free energy GROMACS XVG umbrella potential of mean force profile"},
        defaultSize:{width:690,height:350},
        defaultData:{
            data:"Coordinate (nm),Free energy (kJ/mol),Error\n0,6.2,1.4\n0.1,3.1,1.1\n0.2,1.3,0.8\n0.3,1.8,0.7\n0.4,4.9,1.2\n0.5,9.7,1.4\n0.6,13,1.6\n0.7,11.2,1.3\n0.8,8.4,1.2\n0.9,5.2,1.1\n1,4.3,0.9\n1.1,5.8,1.2\n1.2,9.1,1.3",
            xLabel:"",yLabel:"",zero:"min",band:true,points:true,colour:"#0072b2",
        },
        fields:[
            {key:"data", label:"Sampled profile", type:"table", columns:["Coordinate","Energy","± error"],rows:7,acceptXvg:true,
                hint:"CSV or a single XY or XY-error XVG dataset. Use a strictly increasing coordinate and consistent energy units."},
            {key:"zero",label:"Energy reference",type:"select",options:[{value:"min",label:"Minimum at zero"},{value:"first",label:"First point at zero"},{value:"raw",label:"Keep input values"}]},
            {key:"xLabel",label:"Coordinate axis",type:"text",placeholder:"From file"},
            {key:"yLabel",label:"Energy axis",type:"text",placeholder:"From file"},
            {key:"band",label:"Uncertainty",type:"checkbox",checkboxLabel:"Shade the supplied ± error"},
            {key:"points",label:"Samples",type:"checkbox",checkboxLabel:"Show point markers"},
            {key:"colour",label:"Profile colour",type:"color",advanced:true},
        ],
        normalize(d) {
            return {zero:["first","raw"].includes(d.zero) ? d.zero : "min", band:d.band !== false, points:d.points !== false,
                xLabel:String(d.xLabel || "").trim(), yLabel:String(d.yLabel || "").trim(), colour:colour(d.colour,"#0072b2")};
        },
    }, (data,ctx,g) => {
        const {rows,labels} = trace(data.data,ctx,3);
        const header = rows[0][0] && rows[0][1] && !Number.isFinite(num(rows[0][0])) && !Number.isFinite(num(rows[0][1])) ? rows.shift() : null;
        check(rows.length >= 2 && rows.length <= 4000, "Use 2–4,000 samples in coordinate order.");
        const hasErrors = rows.some(row => row[2]);
        const points = rows.map(([a,b,c],i) => {
            const coord = num(a), energy = num(b), error = hasErrors ? num(c) : 0;
            check(Number.isFinite(coord) && Number.isFinite(energy) && (!i || coord > num(rows[i-1][0])),
                "Sample " + (i+1) + " needs an increasing coordinate and a numeric energy.");
            check(error >= 0, "Supply a nonnegative error for every sample, or omit the error column.");
            return {coord,energy,error};
        });
        const min = Math.min(...points.map(p => p.energy));
        const reference = data.zero === "min" ? min : data.zero === "first" ? points[0].energy : 0;
        const band = data.band && hasErrors;
        const bounds = points.flatMap(p => [p.energy-reference-(band ? p.error : 0),p.energy-reference+(band ? p.error : 0)]);
        const xlabel = data.xLabel || header?.[0] || labels.x || "Coordinate";
        const ylabel = data.yLabel || header?.[1] || labels.y || "Free energy";
        const key = {min:"Minimum at zero",first:"First point at zero",raw:"Input energies"}[data.zero];
        const top = g.legend([[key + (band ? " · ± supplied error" : ""), data.colour]]);
        const {x,y} = g.axes(axis(points[0].coord,points.at(-1).coord,7,ctx),
            axis(Math.min(...bounds),Math.max(...bounds),5,ctx),xlabel,ylabel,top);
        const path = (samples, sign) => samples.map(p =>
            x(p.coord).toFixed(2)+" "+y(p.energy-reference+sign*p.error).toFixed(2)).join("L");
        if (band) g.parts.push(`<path d="M${path(points,1)}L${path(points.slice().reverse(),-1)}Z" fill="${data.colour}" opacity=".18"/>`);
        g.path("M"+path(points,0),data.colour,'stroke-width="2.8" stroke-linejoin="round"');
        for (const p of points) {
            const value = p.energy-reference, px = x(p.coord), py = y(value);
            const detail = xlabel+"  "+fmt(p.coord)+"\n"+ylabel+"  "+fmt(value)+(hasErrors ? " ± "+fmt(p.error) : "")+
                (reference ? "\nInput energy  "+fmt(p.energy) : "");
            if (data.points) g.dot(px,py,3.8,data.colour,detail,'stroke="#ffffff" stroke-width="1"');
            else g.points.push({x:px,y:py,detail});
        }
    });
})();
