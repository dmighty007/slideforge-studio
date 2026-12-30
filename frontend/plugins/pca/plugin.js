(() => {
    const { register, table, check, num, axis, palette, trace, fmt } = ScientificPlots;

    // Cyclic Jacobi rotations on a small symmetric covariance matrix. The
    // columns of vectors accumulate the same rotations as the feature axes.
    function components(matrix) {
        const n = matrix.length;
        const vectors = matrix.map((_,i) => matrix.map((_,j) => Number(i === j)));
        const trace = matrix.reduce((s,row,i) => s+row[i],0);
        check(trace > 0, "PCA needs variation between samples.");
        for (let sweep = 0; sweep < 60; sweep++) {
            let changed = false;
            for (let p = 0; p < n; p++) for (let q = p+1; q < n; q++) {
                const pair = matrix[p][q];
                if (Math.abs(pair) <= trace*1e-13) continue;
                changed = true;
                const tau = (matrix[q][q]-matrix[p][p])/(2*pair);
                const t = (tau >= 0 ? 1 : -1)/(Math.abs(tau) + Math.hypot(1,tau));
                const c = 1/Math.hypot(1,t), s = c*t;
                matrix[p][p] -= t*pair;
                matrix[q][q] += t*pair;
                matrix[p][q] = matrix[q][p] = 0;
                for (let i = 0; i < n; i++) {
                    if (i !== p && i !== q) {
                        const a = matrix[i][p], b = matrix[i][q];
                        matrix[p][i] = matrix[i][p] = c*a-s*b;
                        matrix[q][i] = matrix[i][q] = s*a+c*b;
                    }
                    const a = vectors[i][p], b = vectors[i][q];
                    vectors[i][p] = c*a-s*b;
                    vectors[i][q] = s*a+c*b;
                }
            }
            if (changed) continue;
            return matrix.map((row,j) => {
                const weights = vectors.map(v => v[j]);
                // A component's sign is arbitrary. Keep the largest loading positive.
                const sign = Math.sign(weights.reduce((a,b) => Math.abs(a) >= Math.abs(b) ? a : b));
                return { weights:weights.map(x => sign*x), fraction:Math.max(0,row[j])/trace };
            }).sort((a,b) => b.fraction-a.fraction);
        }
        throw new Error("The covariance matrix did not converge. Check the feature scales.");
    }

    function project(data, ctx) {
        const rows = table(data.data,ctx,2001,26);
        const header = rows.shift();
        const id = header.findIndex(s => /^(id|sample|label)$/i.test(s));
        const group = header.findIndex(s => /^group$/i.test(s));
        const features = header.map((_,i) => i).filter(i => i !== id && i !== group);
        check(header.every(Boolean) && new Set(header).size === header.length, "Give each column a distinct name.");
        check(rows.length >= 3 && features.length >= 2 && features.length <= 24, "Use at least three samples and 2–24 numeric features.");
        const observations = rows.map((row,i) => {
            check(row.length === header.length, "Check the number of cells on row " + (i+2) + ".");
            const values = features.map(j => {
                const value = num(row[j]);
                check(Number.isFinite(value), "Missing or invalid measurement in " + header[j] + " on row " + (i+2) + ".");
                return value;
            });
            return {values, name:row[id] || "Sample "+(i+1), group:row[group] || "Samples"};
        });
        const n = observations.length;
        features.forEach((column,j) => {
            const base = observations[0].values[j];
            const mean = observations.reduce((sum,p) => sum + (p.values[j]-base),0)/n;
            for (const p of observations) p.values[j] = (p.values[j]-base)-mean;
            if (data.standardize) {
                const sd = Math.sqrt(observations.reduce((sum,p) => sum+p.values[j]**2,0)/(n-1));
                check(sd > 0, "Remove the constant feature “"+header[column]+"” or turn off standardisation.");
                for (const p of observations) p.values[j] /= sd;
            }
        });
        const covariance = features.map((_,a) => features.map((_,b) =>
            observations.reduce((sum,p) => sum+p.values[a]*p.values[b],0)/(n-1)));
        const [first,second] = components(covariance);
        const score = (p,component) => component.fraction <= 1e-14 ? 0 :
            p.values.reduce((sum,v,j) => sum+v*component.weights[j],0);
        const points = observations.map(p => ({...p, a:score(p,first), b:score(p,second)}));
        const label = (name,component) => name+" ("+(100*component.fraction).toFixed(1)+"%)";
        return {points, xlabel:label("PC1",first), ylabel:label("PC2",second)};
    }

    function scores(data,ctx) {
        const {rows,labels} = trace(data.data,ctx,4);
        const header = !Number.isFinite(num(rows[0][0])) && !Number.isFinite(num(rows[0][1])) ? rows.shift() : null;
        check(rows.length && rows.length <= 4000,"Provide 1–4,000 component score pairs.");
        const points = rows.map(([a,b,group,name],i) => {
            check(Number.isFinite(num(a)) && Number.isFinite(num(b)), "Expected two numeric scores at sample "+(i+1)+".");
            return {a:num(a), b:num(b), group:group || "Samples", name:name || "Sample "+(i+1)};
        });
        return {points, xlabel:header?.[0] || labels.x || "PC1", ylabel:header?.[1] || labels.y || "PC2"};
    }

    register({
        id: "pca", name: "PCA Projection", icon: "fa-solid fa-chart-simple",
        description: "Plot two principal components from numeric features or existing projection scores.",
        insert: {fill: true, category: "Statistics", label: "PCA projection", keywords: "principal component analysis PC1 PC2 multivariate scatter ordination scores"},
        defaultSize:{width:620,height:420},
        defaultData:{
            mode:"features", standardize:true, labels:false, equal:true,
            data:"ID,Group,Length,Width,Mass\nA1,Set A,2,8,11\nA2,Set A,3,7,12\nA3,Set A,2,6,9\nA4,Set A,4,8,14\nA5,Set A,3,9,10\nB1,Set B,6,5,17\nB2,Set B,8,6,19\nB3,Set B,7,5,22\nB4,Set B,8,4,23\nB5,Set B,5,4,18\nC1,Set C,4,1,9\nC2,Set C,3,2,6\nC3,Set C,5,1,7\nC4,Set C,6,1,11\nC5,Set C,3,3,7",
            scores:"PC1,PC2,Group,ID\n-2,1,A,A1\n-1.8,1.4,A,A2\n-1.1,0.5,A,A3\n0.6,-1.7,B,B1\n1,-1.2,B,B2\n2,-0.8,B,B3",
        },
        fields:[
            {key:"mode",label:"Input",type:"select",options:[{value:"features",label:"Compute from measurements"},{value:"scores",label:"Use existing scores"}]},
            {key:"data",type:"table",label:"Measurements",rows:7,when:{mode:"features"},
                hint:"Include column names and 2–24 numeric features. ID and Group are optional metadata columns."},
            {key:"standardize",type:"checkbox",label:"Scale",checkboxLabel:"Divide centred features by their standard deviations",when:{mode:"features"}},
            {key:"scores",type:"table",label:"Scores",columns:["PC1","PC2","Group","ID"],rows:7,acceptXvg:true,when:{mode:"scores"},
                hint:"Paste two component scores with optional groups and IDs, or load an XY projection in XVG format."},
            {key:"labels",type:"checkbox",label:"Labels",checkboxLabel:"Show sample IDs"},
            {key:"equal",type:"checkbox",label:"Axes",checkboxLabel:"Use equal distances per unit on both axes"},
        ],
        normalize(d) {
            return {mode:d.mode === "scores" ? "scores" : "features", standardize:d.standardize !== false,
                labels:d.labels === true, equal:d.equal !== false, scores:String(d.scores ?? "")};
        },
    }, (data,ctx,g) => {
        const {points,xlabel,ylabel} = data.mode === "scores" ? scores({...data,data:data.scores},ctx) : project(data,ctx);
        const groups = [...new Set(points.map(p => p.group))];
        check(groups.length <= palette.length, "Use up to eight groups. Place unique sample names in the ID column.");
        const top = g.legend(groups.map((name,i) => [name,palette[i]]));
        const limits = key => {
            const values = points.map(p => p[key]);
            return [Math.min(...values),Math.max(...values)];
        };
        const [xmin,xmax] = limits("a"), [ymin,ymax] = limits("b");
        const span = Math.max(xmax-xmin, ymax-ymin);
        const ticks = (min,max) => {
            // Include enough padding on a narrow component to keep a
            // nearly one-dimensional projection legible without stretching it.
            const pad = data.equal ? Math.max(0, span*.65-(max-min))/2 : 0;
            return axis(min-pad,max+pad,5,ctx);
        };
        const {x,y} = g.axes(ticks(xmin,xmax),ticks(ymin,ymax),xlabel,ylabel,top,data.equal);
        const radius = points.length > 200 ? 3 : 5;
        for (const p of points) {
            const detail = p.name+" · "+p.group+"\n"+xlabel+"  "+fmt(p.a)+"\n"+ylabel+"  "+fmt(p.b);
            const px = x(p.a), py = y(p.b);
            g.dot(px,py,radius,palette[groups.indexOf(p.group)],detail,'fill-opacity=".81" stroke="#fff" stroke-width=".6"');
            if (data.labels) {
                const flip = px + g.measure(p.name) + radius + 4 > g.width;
                g.text(px+(flip ? -1 : 1)*(radius+3),py+g.size*.3,p.name,flip ? "end" : "start");
            }
        }
    });
})();
