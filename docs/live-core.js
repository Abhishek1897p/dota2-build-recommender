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

// Core items for hero + position with the usual minute, and what the player has done so far.
// Returns { hero, pos, clock, phase, core: [{ item, avg, at, state }], next, coreKnown }.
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
  const core = (b ? (b.core_items || '').split(' > ').map((x) => x.replace(/ \(\d+m\)$/, '')).filter(Boolean) : []).map((item) => {
    const avg = usual.has(item) ? usual.get(item) : null;
    if (have.has(item) || boughtAt.has(item)) return { item, avg, at: boughtAt.has(item) ? boughtAt.get(item) : null, state: 'done' };
    const alt = isBoots(item) && [...have, ...boughtAt.keys()].find(isBoots);   // other boots fill the boots slot
    if (alt) return { item: alt, avg, at: boughtAt.has(alt) ? boughtAt.get(alt) : null, state: 'done' };
    const st = avg === null ? 'later' : min > showUntil(avg) ? 'dropped' : min > avg + 3 ? 'late' : min >= avg - 3 ? 'due' : 'later';
    return { item, avg, at: null, state: st };
  });
  const next = core.find((c) => c.state !== 'done' && c.state !== 'dropped') || null;
  return { hero, pos, clock: s.clock || 0, phase: s.phase || 'none', core, next, coreKnown: !!b };
}

// One line for the top of the Live card.
function nextItemText(a) {
  if (!a.coreKnown) return a.hero ? `No build data for ${a.hero} at pos ${a.pos} this week.` : 'Waiting for your hero…';
  if (!a.next) return a.core.some((c) => c.state === 'dropped') ? 'No more core items to suggest at this point of the game.' : 'All core items bought.';
  const n = a.next;
  if (n.avg === null) return `Next core item: ${n.item}.`;
  const diff = Math.round(a.clock / 60 - n.avg);
  return `Next core item: ${n.item} — pos ${a.pos} players finish it around ${Math.round(n.avg)} min` +
    (n.state === 'late' ? ` (you are ${diff} min past that).` : n.state === 'due' ? ' (about now).' : '.');
}

if (typeof module !== 'undefined') module.exports = { defaultPos, liveAdvice, nextItemText, showUntil };
