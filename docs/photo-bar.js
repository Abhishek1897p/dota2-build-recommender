// Find the in-game hero bar in a photo of a monitor, from the health bars under the portraits.
// Each hero's green (Radiant) or red (Dire) health bar starts at the left edge of its portrait,
// so a row of equally spaced bars gives the slot positions, size and tilt.
// heroBarGuesses returns a few guesses, best first; photo.js keeps the one whose portraits
// match heroes best. Pure function on RGBA pixels, so it is tested in Node (tests/photo).

// Slots between the start of Radiant's 5th portrait and Dire's 1st (in-game layout at 1440p: 691 / 82.4 - 4)
const BAR_GAP = 4.386;
const PORTRAIT_H = 46 / 82.4;   // portrait height per slot step
const PORTRAIT_W = 82 / 82.4;

// Horizontal bars of one colour: runs of matching pixels, joined across neighbouring rows.
function colourBars(mask, W, H, sc) {
  const minLen = Math.max(6, 10 * sc), maxGap = Math.max(2, 3 * sc), bars = [];
  let open = [];
  for (let y = 0; y < H; y++) {
    const runs = [];
    let start = -1, prev = -10;
    for (let x = 0; x <= W; x++) {
      const on = x < W && mask[y * W + x];
      if (on) { if (start < 0 || x - prev > maxGap) { if (start >= 0 && prev - start >= minLen) runs.push([start, prev]); start = x; } prev = x; }
    }
    if (start >= 0 && prev - start >= minLen) runs.push([start, prev]);
    const next = [];
    for (const [x0, x1] of runs) {
      const b = open.find((o) => Math.min(o.x1, x1) - Math.max(o.x0, x0) > 0.6 * Math.min(o.x1 - o.x0, x1 - x0));
      if (b) { b.y1 = y; b.x0s.push(x0); b.x1s.push(x1); b.x0 = x0; b.x1 = x1; next.push(b); open = open.filter((o) => o !== b); }
      else { const nb = { y0: y, y1: y, x0s: [x0], x1s: [x1], x0, x1 }; bars.push(nb); next.push(nb); }
    }
    // bars not continued on this row stay open for one more row (blur, moire)
    open = next.concat(open.filter((o) => o.y1 >= y - Math.max(1, sc)));
  }
  const med = (a) => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
  return bars.map((b) => ({ y: (b.y0 + b.y1) / 2, h: b.y1 - b.y0 + 1, x0: med(b.x0s), x1: med(b.x1s) }))
    .filter((b) => b.h <= 16 * sc && b.x1 - b.x0 >= 3 * b.h);
}

// Rows of 3+ equally spaced bars: { n, step, x0, y0, slope, span, barh } (x0/y0 = first bar found).
function barRows(bars) {
  bars = [...bars].sort((a, b) => a.x0 - b.x0);
  const found = new Map();
  for (let i = 0; i < bars.length; i++) for (let k2 = i + 1; k2 < bars.length; k2++) {
    const p = bars[i], q = bars[k2];
    for (const k of [1, 2, 3, 4]) {
      const d = (q.x0 - p.x0) / k;
      if (d < 8 || Math.abs(q.y - p.y) > 0.2 * d * k) continue;
      const slope = (q.y - p.y) / (q.x0 - p.x0), hits = new Map();
      for (const b of bars) {
        const j = (b.x0 - p.x0) / d, jr = Math.round(j);
        if (Math.abs(j - jr) < 0.12 && Math.abs(b.y - (p.y + slope * (b.x0 - p.x0))) < 0.1 * d && b.x1 - b.x0 <= 1.05 * d
          && (!hits.has(jr) || Math.abs(j - jr) < hits.get(jr).e)) hits.set(jr, { e: Math.abs(j - jr), b });
      }
      const js = [...hits.keys()].sort((a, b) => a - b);
      if (js.length < 3 || js[js.length - 1] - js[0] > 4) continue;
      const widths = js.map((j) => hits.get(j).b.x1 - hits.get(j).b.x0).sort((a, b) => a - b);
      if (widths[widths.length >> 1] < 0.5 * d) continue;   // bars too short for this spacing: it skips slots
      // least-squares line through the bars: x and y against slot index
      const n = js.length, mj = js.reduce((t, j) => t + j, 0) / n;
      const fit = (f) => { const m = js.reduce((t, j) => t + f(hits.get(j).b), 0) / n; let num = 0, den = 0; for (const j of js) { num += (j - mj) * (f(hits.get(j).b) - m); den += (j - mj) ** 2; } const s = num / den; return [s, m - s * mj]; };
      const [st, xa] = fit((b) => b.x0), [sl, ya] = fit((b) => b.y);
      const row = { n, step: st, x0: xa + st * js[0], y0: ya + sl * js[0], slope: sl, span: js[n - 1] - js[0],
        barh: js.map((j) => hits.get(j).b.h).sort((a, b) => a - b)[n >> 1] };
      const key = `${Math.round(row.x0)}|${Math.round(row.step)}`;
      if (!found.has(key) || found.get(key).n < n) found.set(key, row);
    }
  }
  return [...found.values()].sort((a, b) => b.n - a.n || a.step - b.step).slice(0, 12);
}

// 5 portrait boxes [x, y, w, h] for a row, starting `first` slots from its first bar.
function teamBoxes(r, first, step = r.step, x0 = r.x0, y0 = r.y0) {
  return [0, 1, 2, 3, 4].map((i) => {
    const k = first + i, x = x0 + step * k, yBar = y0 + r.slope * k - r.barh / 2;
    return [x, yBar - PORTRAIT_H * step, PORTRAIT_W * step, PORTRAIT_H * step];
  });
}

// Guesses for the 10 portrait boxes, in the pixel coordinates of the image given.
// Returns { rad: [[box x5], ...], dire: [[box x5], ...] }, each list best first.
function heroBarGuesses(rgba, W, H) {
  const sc = W / 1000;
  const green = new Uint8Array(W * H), red = new Uint8Array(W * H);
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    green[i] = g > 110 && g - r > 50 && g - b > 50 ? 1 : 0;
    red[i] = r > 110 && r - g > 65 && r - b > 45 ? 1 : 0;
  }
  const gs = barRows(colourBars(green, W, H, sc)), rs = barRows(colourBars(red, W, H, sc));
  const rad = [], dire = [], seen = new Set();
  const add = (list, boxes) => { const k = boxes.map((b) => b.map(Math.round).join(',')).join(';'); if (!seen.has(k)) { seen.add(k); list.push(boxes); } };
  // 1. Both teams found: windows of 5 slots whose gap matches the layout
  const pairs = [];
  for (const g of gs) for (const r of rs) {
    if (!(r.step / g.step > 0.7 && r.step / g.step < 1.4)) continue;
    const st = (g.step + r.step) / 2;
    if (Math.abs(r.y0 - g.y0) > 1.5 * st) continue;
    for (let gf = -(4 - g.span); gf <= 0; gf++) for (let rf = -(4 - r.span); rf <= 0; rf++) {
      const gap = (r.x0 + r.step * rf - (g.x0 + g.step * (gf + 4))) / st;
      if (gap < 1) continue;
      pairs.push({ score: g.n + r.n - 2 * Math.abs(gap - BAR_GAP), g, gf, r, rf });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  for (const p of pairs.slice(0, 4)) { add(rad, teamBoxes(p.g, p.gf)); add(dire, teamBoxes(p.r, p.rf)); }
  // 2. One team found: every window of its own row, and the other team placed by the layout
  for (const [rows, isRad] of [[gs, true], [rs, false]]) {
    for (const r of rows.filter((x) => x.n >= 3).slice(0, 2)) {
      for (let f = -(4 - r.span); f <= 0; f++) {
        add(isRad ? rad : dire, teamBoxes(r, f));
        for (const gapK of [BAR_GAP - 0.5, BAR_GAP, BAR_GAP + 0.5]) for (const z of [0.9, 1, 1.1]) {
          const st = r.step * z, shift = isRad ? (f + 4) * r.step + gapK * st : f * r.step - (gapK + 4) * st;
          const other = teamBoxes({ ...r, step: st }, 0, st, r.x0 + shift, r.y0 + r.slope * (isRad ? f + 4 + gapK : f - gapK - 4));
          add(isRad ? dire : rad, other);
        }
      }
    }
  }
  return { rad: rad.slice(0, 24), dire: dire.slice(0, 24) };
}

if (typeof module !== 'undefined') module.exports = { heroBarGuesses, colourBars, barRows, BAR_GAP };
