/** QR codes (byte mode, error correction M, versions 1 to 10) as a square matrix of dark modules. */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Per version at level M: error-correction bytes per block, then [blocks, data bytes per block]. */
const M: Array<[number, Array<[number, number]>]> = [
  [10, [[1, 16]]],
  [16, [[1, 28]]],
  [26, [[1, 44]]],
  [18, [[2, 32]]],
  [24, [[2, 43]]],
  [16, [[4, 27]]],
  [18, [[4, 31]]],
  [22, [[2, 38], [2, 39]]],
  [22, [[3, 36], [2, 37]]],
  [26, [[4, 43], [1, 44]]],
];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

function errorBytes(data: number[], n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= mul(g, EXP[i]);
    });
    gen = next;
  }
  const rem = [...data, ...new Array<number>(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rem[i];
    if (f) gen.forEach((g, j) => (rem[i + j] ^= mul(g, f)));
  }
  return rem.slice(data.length);
}

function bch(value: number, poly: number, bits: number): number {
  let v = value << bits;
  for (let d = 31 - Math.clz32(v); v && d >= bits; d = 31 - Math.clz32(v)) v ^= poly << (d - bits);
  return (value << bits) | v;
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(m: boolean[][]): number {
  const n = m.length;
  let p = 0;
  let dark = 0;
  const line = (at: (i: number) => boolean) => {
    let run = 1;
    let s = at(0) ? '1' : '0';
    for (let i = 1; i < n; i++) {
      s += at(i) ? '1' : '0';
      if (at(i) === at(i - 1)) run++;
      else {
        if (run >= 5) p += run - 2;
        run = 1;
      }
    }
    if (run >= 5) p += run - 2;
    for (let i = 0; i + 11 <= n; i++) {
      const w = s.slice(i, i + 11);
      if (w === '10111010000' || w === '00001011101') p += 40;
    }
  };
  for (let i = 0; i < n; i++) {
    line((j) => m[i][j]);
    line((j) => m[j][i]);
  }
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++;
      if (r + 1 < n && c + 1 < n && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) p += 3;
    }
  return p + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

export function qrMatrix(text: string): boolean[][] {
  const bytes = Array.from(new TextEncoder().encode(text));
  let v = 0;
  let capacity = 0;
  const countBits = () => (v >= 10 ? 16 : 8);
  do {
    v++;
    if (v > 10) throw new Error(`QR data is too long (${bytes.length} bytes, at most 213)`);
    capacity = M[v - 1][1].reduce((a, [b, d]) => a + b * d, 0);
  } while (capacity * 8 < 4 + countBits() + bytes.length * 8);

  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(4, 4);
  push(bytes.length, countBits());
  bytes.forEach((b) => push(b, 8));
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const [ecLen, groups] = M[v - 1];
  const blocks: number[][] = [];
  let at = 0;
  for (const [count, len] of groups) for (let i = 0; i < count; i++) blocks.push(data.slice(at, (at += len)));
  const ecc = blocks.map((b) => errorBytes(b, ecLen));
  const stream: number[] = [];
  for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i++) for (const b of blocks) if (i < b.length) stream.push(b[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ecc) stream.push(e[i]);

  const n = 17 + 4 * v;
  const mod: (boolean | null)[][] = Array.from({ length: n }, () => new Array<boolean | null>(n).fill(null));
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        if (r0 + r < 0 || r0 + r >= n || c0 + c < 0 || c0 + c >= n) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        mod[r0 + r][c0 + c] = ring !== 2 && ring <= 3;
      }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  for (const r of ALIGN[v - 1])
    for (const c of ALIGN[v - 1]) {
      if (mod[r][c] !== null) continue;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) mod[r + i][c + j] = Math.max(Math.abs(i), Math.abs(j)) !== 1;
    }
  for (let i = 8; i < n - 8; i++) {
    mod[6][i] ??= i % 2 === 0;
    mod[i][6] ??= i % 2 === 0;
  }
  if (v >= 7) {
    const info = bch(v, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const bit = ((info >> i) & 1) === 1;
      mod[Math.floor(i / 3)][(i % 3) + n - 11] = bit;
      mod[(i % 3) + n - 11][Math.floor(i / 3)] = bit;
    }
  }
  const format = (m: (boolean | null)[][], mask: number) => {
    // Level M is 00, so the format data is the mask alone
    const info = bch(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const bit = ((info >> i) & 1) === 1;
      m[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = bit;
      m[8][i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i] = bit;
    }
    m[n - 8][8] = true;
  };
  format(mod, 0);

  let best: boolean[][] | null = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = mod.map((r) => [...r]);
    let bit = 0;
    let up = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < n; i++) {
        const r = up ? n - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (mod[r][c] !== null) continue;
          const on = bit < stream.length * 8 && ((stream[bit >> 3] >> (7 - (bit & 7))) & 1) === 1;
          bit++;
          m[r][c] = on !== MASKS[mask](r, c);
        }
      }
      up = !up;
    }
    format(m, mask);
    const p = penalty(m as boolean[][]);
    if (p < bestPenalty) {
      bestPenalty = p;
      best = m as boolean[][];
    }
  }
  return best!;
}
