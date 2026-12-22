// A small QR code maker (12-22), so the phone link can be scanned without adding a package.
// Byte mode, error correction M, versions 1-10 (up to 213 bytes). Follows ISO/IEC 18004.
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]; // error correction bytes a block, by version (level M)
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]; // blocks, by version (level M)
const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346]; // all bytes, by version

const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function eccOf(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) { const g = new Array(gen.length + 1).fill(0); gen.forEach((c, j) => { g[j] ^= c; g[j + 1] ^= mul(c, EXP[i]); }); gen = g; }
  const rem = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rem[i]; if (f) gen.forEach((c, j) => { rem[i + j] ^= mul(c, f); }); }
  return rem.slice(data.length);
}
const bch = (value, poly, bits) => { let r = value << bits; const top = poly.toString(2).length; while (r.toString(2).length >= top && r) r ^= poly << (r.toString(2).length - top); return (value << bits) | r; };
const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];

function penalty(m) {
  const n = m.length; let p = 0, dark = 0;
  const line = (get) => {
    for (let a = 0; a < n; a++) {
      let run = 1; const s = [];
      for (let b = 0; b < n; b++) { s.push(get(a, b) ? 1 : 0); if (b && s[b] === s[b - 1]) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; }
      const t = s.join('');
      for (const f of ['10111010000', '00001011101']) for (let i = t.indexOf(f); i >= 0; i = t.indexOf(f, i + 1)) p += 40;
    }
  };
  line((a, b) => m[a][b]); line((a, b) => m[b][a]);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (m[r][c]) dark++;
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** The code as rows of true (dark) / false. */
export function qrMatrix(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  let v = 1, cap = 0;
  for (; v <= 10; v++) { cap = TOTAL[v] - ECC[v] * BLOCKS[v]; if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) break; }
  if (v > 10) throw new Error('Too long for a QR code');
  let bits = '0100' + bytes.length.toString(2).padStart(v < 10 ? 8 : 16, '0') + bytes.map((b) => b.toString(2).padStart(8, '0')).join('');
  bits += '0'.repeat(Math.min(4, cap * 8 - bits.length)); bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < cap; i++) data.push(i % 2 ? 0x11 : 0xec);
  // blocks (the short ones first), then interleaved
  const nb = BLOCKS[v], short = Math.floor(cap / nb), longs = cap % nb, blocks = [];
  for (let i = 0, at = 0; i < nb; i++) { const len = short + (i >= nb - longs ? 1 : 0); const d = data.slice(at, at + len); at += len; blocks.push({ d, e: eccOf(d, ECC[v]) }); }
  const out = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ECC[v]; i++) for (const b of blocks) out.push(b.e[i]);

  const n = 17 + 4 * v, m = Array.from({ length: n }, () => new Array(n).fill(false)), fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, on) => { if (r >= 0 && c >= 0 && r < n && c < n) { m[r][c] = !!on; fixed[r][c] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [y, x] of [[3, 3], [3, n - 4], [n - 4, 3]]) for (let r = -4; r <= 4; r++) for (let c = -4; c <= 4; c++) { const d = Math.max(Math.abs(r), Math.abs(c)); set(y + r, x + c, d !== 2 && d !== 4); }
  if (v > 1) {
    const last = 4 * v + 10, pos = v < 7 ? [6, last] : [6, 6 + (last - 6) / 2, last];
    pos.forEach((y, i) => pos.forEach((x, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) return;
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(y + r, x + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }));
  }
  const format = (mask) => {
    const f = bch(mask, 0x537, 10) ^ 0x5412; // level M = 00
    const bit = (i) => (f >> i) & 1;
    for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
    set(7, 8, bit(6)); set(8, 8, bit(7)); set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, bit(i));
    set(n - 8, 8, 1);
  };
  format(0);
  if (v >= 7) { const f = bch(v, 0x1f25, 12); for (let i = 0; i < 18; i++) { const a = n - 11 + (i % 3), b = Math.floor(i / 3), on = (f >> i) & 1; set(a, b, on); set(b, a, on); } }
  // data, two columns at a time from the right, up then down
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let s = 0; s < n; s++) for (let j = 0; j < 2; j++) {
      const c = right - j, up = ((right + 1) & 2) === 0, r = up ? n - 1 - s : s;
      if (!fixed[r][c] && k < out.length * 8) { m[r][c] = !!((out[k >> 3] >> (7 - (k & 7))) & 1); k++; }
    }
  }
  const flip = (mask) => { for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fixed[r][c] && MASKS[mask](r, c)) m[r][c] = !m[r][c]; };
  let best = 0, low = Infinity;
  for (let i = 0; i < 8; i++) { flip(i); format(i); const p = penalty(m); if (p < low) { low = p; best = i; } flip(i); }
  flip(best); format(best);
  return m;
}

/** The code as an SVG: always dark on white, with the quiet border scanners need. */
export function qrSvg(text) {
  const m = qrMatrix(text), n = m.length + 8;
  let d = '';
  m.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR code to scan with your phone"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#111" d="${d}"/></svg>`;
}
