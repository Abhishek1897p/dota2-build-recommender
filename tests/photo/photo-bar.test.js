// Tests for docs/photo-bar.js on phone photos of a monitor (top of the photo only).
// Run: node --test "tests/photo/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { heroBarGuesses } = require('../../docs/photo-bar.js');

// topbarN.rgb.gz: raw RGB pixels, size in topbarN.json
function photo(n) {
  const { width, height } = JSON.parse(fs.readFileSync(path.join(__dirname, `topbar${n}.json`), 'utf8'));
  const rgb = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, `topbar${n}.rgb.gz`)));
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) { rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  return { rgba, width, height };
}

// Left edges of the 10 portraits, checked by eye on the full-size photos (scaled to 1100 px wide)
const scale = 1100 / 2212;
const EXPECTED = {
  1: { rad: [138, 278, 418, 558, 698], dire: [1252, 1378, 1504, 1630, 1756] },
  2: { rad: [277, 407, 537, 667, 797], dire: [1298, 1416, 1534, 1651, 1769] },
};

for (const n of [1, 2]) {
  test(`photo ${n}: the first guess puts all 10 slots on the portraits`, () => {
    const { rgba, width, height } = photo(n);
    const g = heroBarGuesses(rgba, width, height);
    for (const side of ['rad', 'dire']) {
      const boxes = g[side][0], want = EXPECTED[n][side].map((x) => x * scale);
      const step = (want[4] - want[0]) / 4;
      boxes.forEach(([x], i) => assert.ok(Math.abs(x - want[i]) < 0.15 * step, `${side} slot ${i + 1}: x ${x.toFixed(0)}, want ${want[i].toFixed(0)}`));
      for (const [, y, w, h] of boxes) {
        assert.ok(Math.abs(w - step) < 0.1 * step, `${side} width ${w.toFixed(0)} vs step ${step.toFixed(0)}`);
        assert.ok(y > 0 && y + h < height, `${side} box inside the picture`);
      }
    }
  });
}

test('a picture with no health bars gives no guesses', () => {
  const W = 400, H = 200, rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { rgba[i * 4] = 40 + (i % 50); rgba[i * 4 + 1] = 30; rgba[i * 4 + 2] = 90; rgba[i * 4 + 3] = 255; }
  const g = heroBarGuesses(rgba, W, H);
  assert.equal(g.rad.length + g.dire.length, 0);
});
