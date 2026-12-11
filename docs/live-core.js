// Live tab logic: pure functions (no page, no network) so tests can run them in Node.
// Input: the state the PC helper sends through the relay (helper/state.go, State),
// and tables T: build, itemRows, heroByNpc, itemByKey, posShare.
// Uses mmss from shared.js.

// The position to assume until the user picks one: the hero's most played position.
function defaultPos(hero, T) {
  const share = (T.posShare || {})[hero] || {};
  const best = Object.entries(share).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : '1';
}

// Items for hero + position for the whole game (core, rest of the build, late items) with the usual
// minute, and what the player has done so far.
// Returns { hero, pos, clock, phase, core: [{ item, avg, kind, at, state }], next, coreKnown }.
// kind: 'core', 'build' or 'late'.
// state: 'done' (bought; at = clock when first seen), 'late' (not yet and over 3 min past the
// average), 'due' (within 3 min of the average), 'later', or 'dropped': not bought and the game is
// past showUntil(avg), so it is no longer worth suggesting (the page hides it).
// Last minute a core item is still suggested: its usual minute rounded up to the next 10, times 1.5
// (bought by 10 min -> shown until 15, by 20 -> 30, by 30 -> 45, by 40 -> 60).
function showUntil(avg) { return Math.max(10, Math.ceil(avg / 10) * 10) * 1.5; }

function liveAdvice(s, T, pos) {
  const hero = T.heroByNpc[s.hero] || '';
  pos = String(pos || defaultPos(hero, T));
  const b = T.build.find((r) => r.hero === hero && r.pos === pos);
  const usual = new Map(T.itemRows.filter((r) => r.hero === hero && r.pos === pos).map((r) => [r.item, +r.avg_minute]));
  const name = (key) => T.itemByKey[key] || key;
  const have = new Set([...(s.items || []), ...(s.backpack || [])].filter(Boolean).map(name));
  const boughtAt = new Map(Object.entries(s.bought || {}).map(([k, t]) => [name(k), t]));
  const min = (s.clock || 0) / 60;
  const into = T.itemInto || {}, owned = (n) => have.has(n) || boughtAt.has(n);
  const upgradeOf = (n, seen = new Set()) => {   // the owned item n was built into, or null
    for (const u of into[n] || []) {
      if (seen.has(u)) continue;
      seen.add(u);
      if (owned(u)) return u;
      const deeper = upgradeOf(u, seen);
      if (deeper) return deeper;
    }
    return null;
  };
  // The whole game: core items, then the rest of the 10-item build, then late items (Aghanim's first),
  // in the order players usually finish them.
  const strip = (x) => x.replace(/ \(\d+m\)$/, '');
  const coreNames = b ? (b.core_items || '').split(' > ').map(strip).filter(Boolean) : [];
  const buildNames = b ? Array.from({ length: 10 }, (_, i) => strip(b['item_' + (i + 1)] || '')).filter(Boolean) : [];
  const names = [...new Set([...coreNames, ...buildNames])];
  const late = b ? lateItems(T.itemRows, hero, pos, new Set(names)).map((x) => x.item) : [];
  const order = [...names, ...late].map((item, i) => ({ item, i, avg: usual.has(item) ? usual.get(item) : null }))
    .sort((x, y) => (x.avg ?? 99 + x.i) - (y.avg ?? 99 + y.i)).map((x) => x.item);
  const kind = (item) => (coreNames.includes(item) ? 'core' : late.includes(item) ? 'late' : 'build');
  const core = order.map((item) => {
    const avg = usual.has(item) ? usual.get(item) : null;
    const k = kind(item);
    if (have.has(item) || boughtAt.has(item)) return { item, avg, kind: k, at: boughtAt.has(item) ? boughtAt.get(item) : null, state: 'done' };
    const up = upgradeOf(item);   // built into something you own (Perseverance -> Battle Fury, Yasha -> Manta Style)
    if (up) return { item, avg, kind: k, at: boughtAt.has(up) ? boughtAt.get(up) : null, state: 'done', into: up };
    const alt = isBoots(item) && [...have, ...boughtAt.keys()].find(isBoots);   // other boots fill the boots slot
    if (alt) return { item: alt, avg, kind: k, at: boughtAt.has(alt) ? boughtAt.get(alt) : null, state: 'done' };
    const st = avg === null ? 'later' : min > showUntil(avg) ? 'dropped' : min > avg + 3 ? 'late' : min >= avg - 3 ? 'due' : 'later';
    return { item, avg, kind: k, at: null, state: st };
  });
  const next = core.find((c) => c.state !== 'done' && c.state !== 'dropped') || null;
  // Only 6 main slots: when they are full and an item is still to come, name the held item players
  // least often keep to the end of the game (sell it, or move it to the backpack)
  const room = next ? makeRoom(s, T, hero, pos, next.item) : null;
  return { hero, pos, clock: s.clock || 0, phase: s.phase || 'none', core, next, room, coreKnown: !!b };
}

// The main-slot item to sell or move to the backpack, or null while a slot is free.
// held_share (final table): how often the item is still in the main slots at the end of the game.
function makeRoom(s, T, hero, pos, coming) {
  const main = (s.items || []).filter(Boolean);
  if (main.length < 6) return null;
  const name = (key) => T.itemByKey[key] || key;
  const kept = new Map((T.finalRows || []).filter((r) => r.hero === hero && String(r.pos) === String(pos)).map((r) => [r.item, +r.held_share]));
  const cost = (n) => (T.itemCost && T.itemCost[n]) || 0;
  const options = main.map(name).filter((n) => n !== coming && n !== 'Town Portal Scroll');
  options.sort((a, b) => (kept.get(a) || 0) - (kept.get(b) || 0) || cost(a) - cost(b));
  const item = options[0];
  return item ? { item, kept: kept.has(item) ? kept.get(item) : null } : null;
}

// One line for the top of the Live card.
function nextItemText(a) {
  if (!a.coreKnown) return a.hero ? `No build data for ${a.hero} at pos ${a.pos} this week.` : 'Waiting for your hero…';
  if (!a.next) return a.core.some((c) => c.state === 'dropped') ? 'No more items to suggest at this point of the game.' : 'Every suggested item is bought.';
  const n = a.next, label = n.kind === 'core' ? 'Next core item' : n.kind === 'late' ? 'Next late item' : 'Next item';
  if (n.avg === null) return `${label}: ${n.item}.`;
  const diff = Math.round(a.clock / 60 - n.avg);
  return `${label}: ${n.item} — pos ${a.pos} players finish it around ${Math.round(n.avg)} min` +
    (n.state === 'late' ? ` (you are ${diff} min past that).` : n.state === 'due' ? ' (about now).' : '.') +
    (a.room ? ` Slots are full: sell ${a.room.item} or move it to the backpack.` : '');
}

// GSI config file for players without the PC helper: Dota sends straight to the relay,
// at most once a minute (throttle) and at least once a minute while running (heartbeat).
// The key goes in "auth"; the relay checks it against the pairing.
function gsiConfigText(relay, code, key) {
  return `"Itemancer"
{
	"uri"           "${relay}/gsi/${code}"
	"timeout"       "5.0"
	"buffer"        "1.0"
	"throttle"      "60.0"
	"heartbeat"     "60.0"
	"data"
	{
		"provider"  "1"
		"map"       "1"
		"player"    "1"
		"hero"      "1"
		"abilities" "1"
		"items"     "1"
	}
	"auth"
	{
		"token"     "${key}"
	}
}
`;
}

// Spoken tips: what to say after an update, given the advice before (or null) and now.
// said: a Set kept per match so each tip is said once. Returns lines to speak, in order.
function spokenTips(prev, a, said) {
  const out = [];
  const once = (id, text) => { if (!said.has(id)) { said.add(id); out.push(text); } };
  if (a.phase !== 'playing' && a.phase !== 'pregame') return out;
  for (const c of a.core) {
    const p = prev && prev.core.find((x) => x.item === c.item);
    if (c.state === 'done' && p && p.state !== 'done') {
      const diff = c.avg != null && c.at != null ? Math.round(c.at / 60 - c.avg) : null;
      once('done:' + c.item, `${c.item} done${diff == null ? '' : diff < -1 ? `, ${-diff} minutes ahead of usual` : diff > 1 ? `, ${diff} minutes behind usual` : ', right on time'}.`);
    }
  }
  const n = a.next;
  if (n) {
    once('next:' + n.item, `Next item: ${n.item}${n.avg != null ? `, usually at ${Math.round(n.avg)} minutes` : ''}.`);
    if (n.state === 'due') once('due:' + n.item, `${n.item} is due about now.`);
    if (n.state === 'late') once('late:' + n.item, `${n.item} is getting late.`);
    if (a.room) once('room:' + a.room.item, `Slots are full. Make room by selling ${a.room.item} or putting it in the backpack.`);
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = { defaultPos, liveAdvice, nextItemText, showUntil, gsiConfigText, spokenTips, makeRoom };
