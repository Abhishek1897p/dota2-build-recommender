// Turns Dota's Game State Integration payload into the small state the phone reads.
// Same rules as the PC helper (helper/state.go toState), for players who skip the helper
// and point Dota's GSI config file straight at the relay.

const PHASES = {
  DOTA_GAMERULES_STATE_HERO_SELECTION: 'picking',
  DOTA_GAMERULES_STATE_STRATEGY_TIME: 'strategy',
  DOTA_GAMERULES_STATE_TEAM_SHOWCASE: 'strategy',
  DOTA_GAMERULES_STATE_WAIT_FOR_MAP_TO_LOAD: 'loading',
  DOTA_GAMERULES_STATE_PRE_GAME: 'pregame',
  DOTA_GAMERULES_STATE_GAME_IN_PROGRESS: 'playing',
  DOTA_GAMERULES_STATE_POST_GAME: 'postgame',
};

const num = (v) => (Number.isFinite(+v) ? Math.trunc(+v) : 0);
const itemName = (it) => { const n = (it && it.name) || ''; return n === 'empty' ? '' : n.replace(/^item_/, ''); };

// p: GSI payload; prev: the state stored last time (carries "bought" times), or null.
export function toState(p, prev) {
  const map = p.map || {}, pl = p.player || {}, hero = p.hero || null;
  const s = {
    v: 1, phase: PHASES[map.game_state] || 'none', clock: num(map.clock_time), kda: [num(pl.kills), num(pl.deaths), num(pl.assists)],
    lh: num(pl.last_hits), dn: num(pl.denies), gold: num(pl.gold), gpm: num(pl.gpm), xpm: num(pl.xpm),
    items: ['', '', '', '', '', ''], backpack: ['', '', ''],
  };
  if (map.matchid && map.matchid !== '0') s.match_id = String(map.matchid);
  if (pl.team_name) s.team = pl.team_name;
  if (map.win_team && map.win_team !== 'none') s.win_team = map.win_team;
  if (hero) {
    if (hero.name) s.hero = hero.name;
    if (hero.level) s.level = num(hero.level);
    const t = [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => hero['talent_' + i] === true);
    if (t.length) s.talents = t;
  }
  const ab = Object.values(p.abilities || {}).filter((a) => a && a.name && !/^(plus_|special_bonus)/.test(a.name));
  if (ab.length) s.abilities = Object.fromEntries(ab.map((a) => [a.name, num(a.level)]));
  for (const [slot, it] of Object.entries(p.items || {})) {
    const m = slot.match(/^slot(\d+)$/);
    if (m) { const i = +m[1]; if (i < 6) s.items[i] = itemName(it); else if (i < 9) s.backpack[i - 6] = itemName(it); }
    else if (slot === 'neutral0' && itemName(it)) s.neutral = itemName(it);
    // The neutral enchantment: its own slot (neutral1) if Dota sends one; any enhancement_* item counts
    if ((slot === 'neutral1' || itemName(it).startsWith('enhancement_')) && itemName(it)) s.enchant = itemName(it);
  }
  // When each item first appeared (only in a running game, same match)
  const bought = prev && prev.match_id === s.match_id && prev.bought ? { ...prev.bought } : {};
  if (s.phase === 'playing' || s.phase === 'pregame') {
    // Used-up items never sit in a slot: Aghanim's Shard is only hero.aghanims_shard, and a scepter
    // buff with no Aghanim's Scepter in the slots is Aghanim's Blessing (same rule as helper/state.go)
    const used = [];
    if (hero && hero.aghanims_shard === true) used.push('aghanims_shard');
    if (hero && hero.aghanims_scepter === true && ![...s.items, ...s.backpack].includes('ultimate_scepter')) used.push('ultimate_scepter_2');
    for (const n of [...s.items, ...s.backpack, ...used]) if (n && !(n in bought)) bought[n] = s.clock;
  }
  if (Object.keys(bought).length) s.bought = bought;
  return s;
}
