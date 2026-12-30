(() => {
    const { register, matrix, table, check, missing, num, clamp } = ScientificPlots;
    const shades = ["#934016","#b85723","#d8773f","#eb9b6d","#f8c4a4","#fbe3d5","#f5f5f5",
        "#d8ebf6","#abd4eb","#78b7dd","#4294c6","#226b9d","#134372"];

    function ranks(values) {
        const order = values.map((_,i) => i).sort((a,b) => values[a]-values[b]);
        const ranked = new Array(values.length);
        for (let i = 0; i < order.length;) {
            let next = i+1;
            while (next < order.length && values[order[next]] === values[order[i]]) next++;
            for (let k = i; k < next; k++) ranked[order[k]] = (i+next+1)/2;
            i = next;
        }
        return ranked;
    }

    function correlation(rows,i,j,ranked) {
        const a = [], b = [];
        for (const row of rows) {
            if (row[i] === null || row[j] === null) continue;
            a.push(row[i]);
            b.push(row[j]);
        }
        const n = a.length;
        if (n < 2) return {n,r:null};
        // Rank after removing missing pairs. Reusing column ranks here would
        // leave holes when the other variable has missing observations.
        const x = ranked ? ranks(a) : a, y = ranked ? ranks(b) : b;
        let mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
        for (let k = 0; k < n; k++) {
            const dx = x[k]-mx, dy = y[k]-my;
            mx += dx/(k+1);
            my += dy/(k+1);
            xx += dx*(x[k]-mx);
            xy += dx*(y[k]-my);
            yy += dy*(y[k]-my);
        }
        const r = xx > 0 && yy > 0 ? clamp(xy/(Math.sqrt(xx)*Math.sqrt(yy)),-1,1) : null;
        return {n,r};
    }

    register({
        id: "correlation-matrix", name: "Correlation Matrix", icon: "fa-solid fa-table-cells",
        description: "Compare numeric columns with Pearson or Spearman correlations and inspect pair counts.",
        insert: {fill: true, category: "Statistics", label: "Correlation matrix", keywords: "correlations ranks Pearson Spearman pairwise heatmap coefficients"},
        defaultSize:{width:530,height:500},
        defaultData:{
            data:"Speed,Output,Delay,Cost,Noise\n2,4,14,7,4\n3,6,11,5,6\n4,8,12,6,2\n5,9,10,8,4\n6,12,7,7,5\n7,11,9,5,7\n8,15,6,8,4\n9,13,5,7,2",
            method:"pearson",lower:false,values:true,id:false,
        },
        fields:[
            {key:"data", type:"table", label:"Observations", rows:7, columns:["One variable per column"],
                hint:"First row contains variable names. Blank or NA cells are omitted separately for each pair. Inspect a cell to see its sample count."},
            {key:"id",type:"checkbox",label:"Row names",checkboxLabel:"Ignore the first column of IDs"},
            {key:"method",type:"select",label:"Coefficient",options:[{value:"pearson",label:"Pearson r"},{value:"spearman",label:"Spearman ρ (average ranks)"}]},
            {key:"lower",type:"checkbox",label:"Layout",checkboxLabel:"Lower triangle only"},
            {key:"values",type:"checkbox",label:"Numbers",checkboxLabel:"Show coefficients where they fit"},
        ],
        normalize(d) {
            return {method:d.method === "spearman" ? d.method : "pearson", id:d.id === true, lower:d.lower === true, values:d.values !== false};
        },
    }, (data,ctx,g) => {
        const offset = Number(data.id);
        const input = table(data.data,ctx,2001,32+offset);
        const names = input.shift().slice(offset);
        check(names.length >= 2 && names.every(Boolean) && new Set(names).size === names.length,
            "Provide 2–32 distinct column names in the header.");
        check(input.length >= 2,"Provide at least two observations.");
        const rows = input.map((row,i) => {
            check(row.length <= names.length+offset,"Extra cells on row " + (i+2) + ".");
            return names.map((name,j) => {
                const cell = row[j+offset];
                if (missing(cell)) return null;
                check(Number.isFinite(num(cell)), "Check the number on row " + (i+2) + " in “" + name + "”.");
                return num(cell);
            });
        });
        const ranked = data.method === "spearman";
        const cells = names.map((_,i) => names.slice(0,i+1).map((_,j) => correlation(rows,i,j,ranked)));
        const get = (i,j) => cells[Math.max(i,j)][Math.min(i,j)];
        const key = [["−1",shades[0]], [ranked ? "Spearman ρ · 0" : "Pearson r · 0",shades[6]], ["+1",shades[12]]];
        if (cells.some(row => row.some(c => c.r === null))) key.push(["N/A","#cbd5e1"]);
        matrix(g, {
            names, key, lower:data.lower, values:data.values,
            cell(i,j) {
                const {r} = get(i,j);
                if (r === null) return {fill:"#cbd5e1",value:"—"};
                const k = Math.round(6+6*r);
                return {fill:shades[k], value:Math.abs(r)<.005 ? "0.00" : r.toFixed(2), dark:k <= 1 || k >= 11};
            },
            detail(i,j) {
                const {r,n} = get(i,j);
                const value = r === null ? (n < 2 ? "Too few pairs" : "Constant values") : r.toFixed(4);
                return names[i]+" × "+names[j]+"\n"+(ranked ? "ρ" : "r")+" = "+value+" · n = "+n;
            },
        });
    });
})();
