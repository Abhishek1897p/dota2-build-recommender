// Fill the draft from a Dota 2 screenshot (strategy screen or in-game top bar).
// Everything runs on this device: the picture is never uploaded anywhere.
// Each of the 10 top-bar portraits is compared with every hero portrait
// (docs/heroes/sprite.jpg, made by tools/hero_portraits.py); the user then
// checks the result, marks their own hero and the positions.
(() => {
  const FW = 24, FH = 12;                     // compare at 24x12 pixels
  const BOX = [0.12, 0.08, 0.88, 0.72];       // part of a portrait used (skips edges and bottom icons)
  const SURE = 0.75, GAP = 0.1;                // below this score or margin, ask the user to check
  // Top-bar slots at 1440p, relative to the screen centre; scaled by screen height.
  const LAYOUTS = {
    ingame: { rad: -554, dire: 137, step: 82.4, w: 82, t: 4, b: 50 },
    strategy: { rad: -997, dire: 182, step: 165, w: 150, t: 8, b: 95 },
  };
  const small = Object.assign(document.createElement('canvas'), { width: FW, height: FH });
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
  let refs = null;

  function feat(src, x, y, w, h, gray) {
    sctx.drawImage(src, x, y, w, h, 0, 0, FW, FH);
    const d = sctx.getImageData(0, 0, FW, FH).data, c = gray ? 1 : 3, n = FW * FH, v = new Float32Array(n * c);
    for (let i = 0; i < n; i++) {
      if (gray) v[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
      else for (let k = 0; k < 3; k++) v[i * 3 + k] = d[i * 4 + k];
    }
    for (let k = 0; k < c; k++) { let m = 0; for (let i = k; i < v.length; i += c) m += v[i]; m /= n; for (let i = k; i < v.length; i += c) v[i] -= m; }
    let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= s;
    return v;
  }
  function saturation(src, x, y, w, h) {
    sctx.drawImage(src, x, y, w, h, 0, 0, FW, FH);
    const d = sctx.getImageData(0, 0, FW, FH).data; let s = 0;
    for (let i = 0; i < d.length; i += 4) s += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    return s / (FW * FH) / 255;
  }
  const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });

  async function loadRefs() {
    if (refs) return refs;
    const [index, sheet] = await Promise.all([fetch('heroes/index.json').then((r) => r.json()), loadImg('heroes/sprite.jpg')]);
    const [tw, th] = index.tile;
    refs = index.heroes.map((h, n) => {
      const x = (n % index.cols) * tw, y = Math.floor(n / index.cols) * th;
      const a = [x + BOX[0] * tw, y + BOX[1] * th, (BOX[2] - BOX[0]) * tw, (BOX[3] - BOX[1]) * th];
      return { name: h.name, color: feat(sheet, ...a, false), gray: feat(sheet, ...a, true) };
    });
    return refs;
  }

  function slots(W, H, L) {
    const s = H / 1440, c = W / 2;
    return ['rad', 'dire'].flatMap((side) => [0, 1, 2, 3, 4].map((i) => {
      const x0 = c + (L[side] + L.step * i) * s;
      return [x0, L.t * s, L.w * s, (L.b - L.t) * s];
    }));
  }

  function matchSlot(img, [x0, y0, w, h]) {
    const gray = saturation(img, x0, y0, w, h) < 0.12;   // dead heroes are shown in grey
    const best = new Float32Array(refs.length).fill(-2);
    const cx0 = (BOX[0] + BOX[2]) / 2, cy0 = (BOX[1] + BOX[3]) / 2;
    for (const dx of [-0.04, 0, 0.04]) for (const dy of [-0.04, 0, 0.04]) for (const z of [0.94, 1, 1.06]) {
      const hw = (BOX[2] - BOX[0]) / 2 * z, hh = (BOX[3] - BOX[1]) / 2 * z;
      const f = feat(img, x0 + (cx0 + dx - hw) * w, y0 + (cy0 + dy - hh) * h, 2 * hw * w, 2 * hh * h, gray);
      refs.forEach((r, k) => { const v = gray ? r.gray : r.color; let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * v[i]; if (s > best[k]) best[k] = s; });
    }
    let a = 0, b = 1; if (best[b] > best[a]) [a, b] = [b, a];
    for (let k = 2; k < best.length; k++) { if (best[k] > best[a]) { b = a; a = k; } else if (best[k] > best[b]) b = k; }
    return { hero: refs[a].name, score: best[a], sure: best[a] >= SURE && best[a] - best[b] >= GAP };
  }

  async function detect(img) {
    await loadRefs();
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    let out = null;
    for (const [layout, L] of Object.entries(LAYOUTS)) {
      const boxes = slots(W, H, L);
      if (boxes.some(([x, , w]) => x < 0 || x + w > W)) continue;
      const found = boxes.map((bx) => ({ ...matchSlot(img, bx), box: bx }));
      const total = found.reduce((t, f) => t + f.score, 0);
      if (!out || total > out.total) out = { layout, total, found };
    }
    return out;
  }

  // Positions 1-5 for one team: the assignment with the highest combined play share.
  function positions(heroes) {
    const share = (h, p) => Math.log((D.posShare?.[h]?.[p] || 0) + 0.01);
    let best = null;
    const perm = (rest, acc) => {
      if (!rest.length) { const s = acc.reduce((t, p, i) => t + share(heroes[i], p), 0); if (!best || s > best.s) best = { s, acc }; return; }
      rest.forEach((p, i) => perm([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, p]));
    };
    perm(['1', '2', '3', '4', '5'], []);
    return best.acc;
  }

  // --- UI ---
  const dlg = document.getElementById('photoDlg'), file = document.getElementById('photoFile');
  let current = null;

  function thumb(img, [x, y, w, h]) {
    const c = Object.assign(document.createElement('canvas'), { width: 96, height: 54 });
    c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, 96, 54);
    return c.toDataURL('image/jpeg', 0.8);
  }

  function show(img, res) {
    const names = D.heroNames;
    const team = (k) => res.found.slice(k * 5, k * 5 + 5);
    const pos = [positions(team(0).map((f) => f.hero)), positions(team(1).map((f) => f.hero))];
    const meGuess = res.found.findIndex((f) => f.hero === state.you.hero);
    const row = (f, i) => `<div class="prow${f.sure ? '' : ' unsure'}">
      <img src="${thumb(img, f.box)}" alt="">
      <select data-i="${i}" data-f="hero" aria-label="Hero ${i + 1}">${names.map((n) => `<option${n === f.hero ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <select data-i="${i}" data-f="pos" aria-label="Position">${['1', '2', '3', '4', '5'].map((p) => `<option${p === pos[i < 5 ? 0 : 1][i % 5] ? ' selected' : ''}>${p}</option>`).join('')}</select>
      <label class="me"><input type="radio" name="photoMe" value="${i}"${i === meGuess ? ' checked' : ''}> Me</label>
      ${f.sure ? '' : '<span class="chk">check</span>'}
    </div>`;
    document.getElementById('photoTeams').innerHTML =
      `<div class="pteam"><div class="label">Radiant (left)</div>${team(0).map((f, i) => row(f, i)).join('')}</div>` +
      `<div class="pteam"><div class="label">Dire (right)</div>${team(1).map((f, i) => row(f, i + 5)).join('')}</div>`;
    const unsure = res.found.filter((f) => !f.sure).length;
    document.getElementById('photoMsg').textContent = (unsure ? `${unsure} hero${unsure > 1 ? 'es' : ''} marked “check” may be wrong (custom portraits are hard to read). ` : '') + 'Tap “Me” on your hero, fix positions if needed.';
    if (!dlg.open) dlg.showModal();
  }

  async function run(blob) {
    document.getElementById('photoMsg').textContent = 'Reading the screenshot…';
    document.getElementById('photoTeams').innerHTML = '';
    if (!dlg.open) dlg.showModal();
    const url = URL.createObjectURL(blob);
    try {
      const img = await loadImg(url);
      current = await detect(img);
      if (!current) { document.getElementById('photoMsg').textContent = 'Could not find the hero bar. Use a full, uncropped screenshot (Steam: F12).'; return; }
      show(img, current);
    } catch (e) {
      document.getElementById('photoMsg').textContent = 'Could not read this picture. Try a PNG or JPG screenshot.';
    } finally { URL.revokeObjectURL(url); }
  }

  function apply() {
    const pick = (i, f) => dlg.querySelector(`select[data-i="${i}"][data-f="${f}"]`).value;
    const me = dlg.querySelector('input[name="photoMe"]:checked');
    if (!me) { document.getElementById('photoMsg').textContent = 'Tap “Me” on your hero first.'; return; }
    const m = +me.value, mine = m < 5 ? [0, 1, 2, 3, 4] : [5, 6, 7, 8, 9], theirs = m < 5 ? [5, 6, 7, 8, 9] : [0, 1, 2, 3, 4];
    state.you = { hero: pick(m, 'hero'), pos: pick(m, 'pos') };
    state.allies = mine.filter((i) => i !== m).map((i) => ({ hero: pick(i, 'hero'), pos: pick(i, 'pos') }));
    state.enemies = theirs.map((i) => ({ hero: pick(i, 'hero'), pos: pick(i, 'pos') }));
    dlg.close(); writeHash(); renderSlots(); refresh();
  }

  document.getElementById('photoBtn').addEventListener('click', () => file.click());
  file.addEventListener('change', () => { if (file.files[0]) run(file.files[0]); file.value = ''; });
  document.getElementById('photoUse').addEventListener('click', apply);
  document.getElementById('photoCancel').addEventListener('click', () => dlg.close());
  document.addEventListener('paste', (ev) => {
    const item = [...(ev.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'));
    if (item) { ev.preventDefault(); run(item.getAsFile()); }
  });
  window.photoDetect = detect;   // for testing in the console
})();
