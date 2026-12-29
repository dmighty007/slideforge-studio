// Shared by import, the sandboxed NGL frame and offline exports. Index the original
// binary once, then allocate coordinates only for frames actually requested.
function indexMoleculeTrajectory(buffer, format) {
    const view = new DataView(buffer);
    const size = buffer.byteLength;
    const int = pos => view.getInt32(pos);
    const pad = n => 4 * Math.ceil(n / 4);
    let atoms, count = 0, note = "", read, time = () => undefined;
    function requireValid(ok, problem) {
        if (!ok) throw new Error(problem || "Invalid or incomplete " + format.toUpperCase() + " trajectory.");
    }
    function triples(start, bytes, scale) {
        const coords = new Float32Array(atoms * 3);
        for (let i = 0; i < coords.length; i++) {
            const p = start + i * bytes;
            coords[i] = (bytes === 4 ? view.getFloat32(p) : view.getFloat64(p)) * scale;
        }
        return coords;
    }
    requireValid(size >= 12);
    if (format === "dcd") {
        const little = view.getInt32(0, true) === 84;
        const word = p => view.getInt32(p, little);
        requireValid(size >= 112 && word(0) === 84 && int(4) === 0x434f5244, "Choose DCD with 32-bit record markers.");
        requireValid(!word(40), "DCD with fixed atoms is unsupported. Export all atoms for every frame.");
        const header = 104 + word(92);
        requireValid(header >= 108 && header + 8 < size);
        atoms = word(header);
        requireValid(atoms > 0);
        const start = header + 8;
        const cell = word(84) && word(48) ? word(start) + 8 : 0;
        const axis = atoms * 4 + 8;
        const stride = cell + axis * (word(84) && word(52) ? 4 : 3);
        requireValid([0, 32, 56].includes(cell) && (size - start) % stride === 0, "Incomplete or unsupported DCD frame.");
        count = (size - start) / stride;
        // The header's own frame count is often stale (a run that was killed or appended to). The size decides.
        read = i => {
            const coords = new Float32Array(atoms * 3);
            for (let a = 0; a < 3; a++) {
                const pos = start + i * stride + cell + axis * a;
                requireValid(word(pos) === atoms * 4 && word(pos + axis - 4) === atoms * 4, "Invalid DCD record in frame " + (i + 1));
                for (let j = 0; j < atoms; j++) coords[3 * j + a] = view.getFloat32(pos + 4 + j * 4, little);
            }
            return coords;
        };
    } else if (format === "xtc") {
        const offsets = [];
        atoms = int(4);
        requireValid(int(0) === 1995 && atoms > 0, "Invalid XTC header.");
        const compressed = atoms > 9;
        let pos = 0;
        while (pos < size) {
            const header = compressed ? 92 : 56;
            const available = pos + header <= size;
            const bytes = available && compressed ? int(pos + 88) : atoms * 12;
            const next = pos + header + pad(bytes);
            const complete = available && bytes > 0 && next <= size;
            if (!complete || int(pos) !== 1995 || int(pos + 4) !== atoms || int(pos + 52) !== atoms) {
                const problem = (complete ? "Invalid" : "Incomplete") + " XTC frame " + (count + 1);
                requireValid(count, problem);
                note = problem + (count === 1 ? ". Only the first frame is shown." : ". Only the first " + count + " frames are used.");
                break;
            }
            offsets.push(pos);
            count++;
            pos = next;
        }
        offsets.push(pos);
        time = i => view.getFloat32(offsets[i] + 12);
        // XTC stores small systems as raw nm triples. NGL handles compressed blocks.
        read = (i, decode) => compressed
            ? decode(new Uint8Array(buffer, offsets[i], offsets[i + 1] - offsets[i]))
            : triples(offsets[i] + 56, 4, 10);
    } else if (format === "trr") {
        const offsets = [], times = [];
        let bytes;
        for (let pos = 0; pos < size;) {
            requireValid(pos + 12 <= size && int(pos) === 1993 && int(pos + 8) > 0);
            const header = pos + 12 + pad(int(pos + 8));
            requireValid(header + 52 <= size);
            const blocks = Array.from({ length: 10 }, (_, i) => int(header + i * 4));
            const n = int(header + 40);
            const real = blocks[2] / 9 || Math.max(...blocks.slice(7)) / (3 * n) || bytes || 4;
            atoms ??= n;
            bytes ??= real;
            requireValid(n > 0 && n === atoms && real === bytes && [4, 8].includes(bytes) && blocks.every(x => x >= 0)
                && [0, 3 * n * bytes].includes(blocks[7]), "TRR needs the same atoms in every frame.");
            const start = header + 52 + 2 * bytes;
            pos = start + blocks.reduce((sum, value) => sum + value, 0);
            requireValid(pos <= size);
            // GROMACS writes frames with only velocities or forces when nstvout or nstfout is below nstxout.
            if (!blocks[7]) continue;
            offsets.push(start + blocks.slice(0, 7).reduce((sum, value) => sum + value, 0));
            times.push(bytes === 4 ? view.getFloat32(header + 52) : view.getFloat64(header + 52));
        }
        count = offsets.length;
        read = i => triples(offsets[i], bytes, 10);
        time = i => times[i];
    } else if (format === "nc") {
        // CDF-1/2 variable headers give the first byte and padded record size.
        // AMBER interleaves coordinates with time and optional cell data.
        requireValid([0x43444601, 0x43444602].includes(int(0)), "Choose classic AMBER NetCDF coordinates (CDF-1 or CDF-2).");
        let pos = 8;
        const next = () => { pos += 4; return view.getUint32(pos - 4); };
        const text = n => {
            requireValid(pos + n <= size);
            const s = new TextDecoder().decode(new Uint8Array(buffer, pos, Math.min(n, 128)));
            pos += pad(n);
            return s;
        };
        function list(tag, item) {
            const type = next(), n = next();
            requireValid((type === tag || (!type && !n)) && n <= (size - pos) / 4);
            for (let i = 0; i < n; i++) item(text(next()));
        }
        const widths = [0, 1, 1, 2, 4, 4, 8];
        function attributes() {
            let units = "";
            list(12, name => {
                const width = widths[next()];
                requireValid(width);
                const value = text(width * next());
                if (name === "units") units = value.toLowerCase();
            });
            return units;
        }
        const dims = [], vars = new Map();
        list(10, () => dims.push(next()));
        attributes();
        let recordBytes = 0;
        list(11, name => {
            const length = next();
            requireValid(length <= 1024);
            const shape = Array.from({ length }, () => dims[next()]);
            const units = attributes(), type = next(), lengthBytes = next();
            const offset = (view.getUint8(3) === 2 ? next() * 4294967296 : 0) + next();
            if (shape[0] === 0) recordBytes += lengthBytes;
            vars.set(name, { shape, units, type, offset, bytes: widths[type] });
        });
        const xyz = vars.get("coordinates"), clock = vars.get("time");
        requireValid(xyz && [5, 6].includes(xyz.type) && xyz.shape.length === 3 && xyz.shape[2] === 3, "Expected AMBER NetCDF coordinates.");
        atoms = xyz.shape[1];
        count = xyz.shape[0] || int(4);
        const stride = xyz.shape[0] ? atoms * 3 * xyz.bytes : recordBytes;
        requireValid(atoms > 0 && stride >= atoms * 3 * xyz.bytes && xyz.offset + (count - 1) * stride + atoms * 3 * xyz.bytes <= size);
        read = i => triples(xyz.offset + i * stride, xyz.bytes, /^(nm|nanometer)/.test(xyz.units) ? 10 : 1);
        if (clock && [5, 6].includes(clock.type) && /^(ps|picosecond)/.test(clock.units)) {
            const step = clock.shape[0] ? clock.bytes : recordBytes;
            requireValid(clock.offset + (count - 1) * step + clock.bytes <= size);
            time = i => clock.bytes === 4 ? view.getFloat32(clock.offset + i * step) : view.getFloat64(clock.offset + i * step);
        }
    }
    requireValid(count > 0, "The trajectory contains no coordinate frames.");
    return { atoms, count, note, read, time };
}
