package main

// Turns Dota's Game State Integration (GSI) payload into the small state the
// phone needs, and decides when a change is worth sending to the relay.

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"
)

// GSI payload: only the parts we read. While you play, Dota sends data about
// you and your hero only, never other players.
type gsiPayload struct {
	Auth struct {
		Token string `json:"token"`
	} `json:"auth"`
	Map struct {
		MatchID   string `json:"matchid"`
		ClockTime int    `json:"clock_time"`
		GameState string `json:"game_state"`
		WinTeam   string `json:"win_team"`
	} `json:"map"`
	Player struct {
		Team     string `json:"team_name"`
		Kills    int    `json:"kills"`
		Deaths   int    `json:"deaths"`
		Assists  int    `json:"assists"`
		LastHits int    `json:"last_hits"`
		Denies   int    `json:"denies"`
		Gold     int    `json:"gold"`
		GPM      int    `json:"gpm"`
		XPM      int    `json:"xpm"`
	} `json:"player"`
	Hero      map[string]any            `json:"hero"`
	Abilities map[string]map[string]any `json:"abilities"`
	Items     map[string]map[string]any `json:"items"`
}

// State is what goes to the relay (about 1 KB). No names, no Steam ids.
type State struct {
	V         int            `json:"v"`
	MatchID   string         `json:"match_id,omitempty"`
	Phase     string         `json:"phase"`
	Clock     int            `json:"clock"`
	Team      string         `json:"team,omitempty"`
	WinTeam   string         `json:"win_team,omitempty"`
	Hero      string         `json:"hero,omitempty"` // e.g. "npc_dota_hero_lion"
	Level     int            `json:"level,omitempty"`
	KDA       [3]int         `json:"kda"`
	LastHits  int            `json:"lh"`
	Denies    int            `json:"dn"`
	Gold      int            `json:"gold"`
	GPM       int            `json:"gpm"`
	XPM       int            `json:"xpm"`
	Items     []string       `json:"items"`    // 6 main slots, "" when empty; names without "item_"
	Backpack  []string       `json:"backpack"` // 3 backpack slots
	Neutral   string         `json:"neutral,omitempty"`
	Enchant   string         `json:"enchant,omitempty"`   // neutral enchantment, e.g. "enhancement_brawny", if Dota sends it
	Abilities map[string]int `json:"abilities,omitempty"` // ability name -> level
	Talents   []int          `json:"talents,omitempty"`   // chosen talent indexes 1-8 (1-2 = level 10 ... 7-8 = level 25)
	Bought    map[string]int `json:"bought,omitempty"`    // item -> game clock (s) when first seen
}

var phases = map[string]string{
	"DOTA_GAMERULES_STATE_HERO_SELECTION":       "picking",
	"DOTA_GAMERULES_STATE_STRATEGY_TIME":        "strategy",
	"DOTA_GAMERULES_STATE_TEAM_SHOWCASE":        "strategy",
	"DOTA_GAMERULES_STATE_WAIT_FOR_MAP_TO_LOAD": "loading",
	"DOTA_GAMERULES_STATE_PRE_GAME":             "pregame",
	"DOTA_GAMERULES_STATE_GAME_IN_PROGRESS":     "playing",
	"DOTA_GAMERULES_STATE_POST_GAME":            "postgame",
}

func itemName(m map[string]any) string {
	n, _ := m["name"].(string)
	if n == "empty" {
		return ""
	}
	return strings.TrimPrefix(n, "item_")
}

func num(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(x)
		return n
	}
	return 0
}

// toState builds the compact state. prev carries "bought" times between updates.
func toState(p *gsiPayload, prev *State) State {
	s := State{V: 1, MatchID: p.Map.MatchID, Clock: p.Map.ClockTime, Team: p.Player.Team,
		KDA:      [3]int{p.Player.Kills, p.Player.Deaths, p.Player.Assists},
		LastHits: p.Player.LastHits, Denies: p.Player.Denies, Gold: p.Player.Gold, GPM: p.Player.GPM, XPM: p.Player.XPM,
		Items: make([]string, 6), Backpack: make([]string, 3), Bought: map[string]int{}}
	if s.MatchID == "0" {
		s.MatchID = ""
	}
	if ph, ok := phases[p.Map.GameState]; ok {
		s.Phase = ph
	} else {
		s.Phase = "none"
	}
	if p.Map.WinTeam != "" && p.Map.WinTeam != "none" {
		s.WinTeam = p.Map.WinTeam
	}
	if p.Hero != nil {
		s.Hero, _ = p.Hero["name"].(string)
		s.Level = num(p.Hero["level"])
		for i := 1; i <= 8; i++ {
			if b, _ := p.Hero["talent_"+strconv.Itoa(i)].(bool); b {
				s.Talents = append(s.Talents, i)
			}
		}
	}
	if len(p.Abilities) > 0 {
		s.Abilities = map[string]int{}
		for _, a := range p.Abilities {
			n, _ := a["name"].(string)
			if n != "" && !strings.HasPrefix(n, "plus_") && !strings.HasPrefix(n, "special_bonus") {
				s.Abilities[n] = num(a["level"])
			}
		}
	}
	for slot, it := range p.Items {
		name := itemName(it)
		switch {
		case strings.HasPrefix(slot, "slot"):
			i, _ := strconv.Atoi(strings.TrimPrefix(slot, "slot"))
			if i < 6 {
				s.Items[i] = name
			} else if i < 9 {
				s.Backpack[i-6] = name
			}
		case slot == "neutral0":
			s.Neutral = name
		}
		// The neutral enchantment: its own slot (neutral1) if Dota sends one; any enhancement_* item counts
		if name != "" && (slot == "neutral1" || strings.HasPrefix(name, "enhancement_")) {
			s.Enchant = name
		}
	}
	// Remember when each item first appeared (only in a running game, same match)
	if prev != nil && prev.MatchID == s.MatchID {
		for k, v := range prev.Bought {
			s.Bought[k] = v
		}
	}
	if s.Phase == "playing" || s.Phase == "pregame" {
		for _, n := range append(append(append([]string{}, s.Items...), s.Backpack...), consumed(p.Hero, s)...) {
			if _, seen := s.Bought[n]; n != "" && !seen {
				s.Bought[n] = s.Clock
			}
		}
	}
	if len(s.Bought) == 0 {
		s.Bought = nil
	}
	return s
}

// consumed: items used up on the hero that never sit in a slot. Aghanim's Shard shows only as
// hero.aghanims_shard; a scepter buff with no Aghanim's Scepter in the slots is Aghanim's Blessing.
func consumed(hero map[string]any, s State) []string {
	var out []string
	if b, _ := hero["aghanims_shard"].(bool); b {
		out = append(out, "aghanims_shard")
	}
	if b, _ := hero["aghanims_scepter"].(bool); b {
		held := false
		for _, n := range append(append([]string{}, s.Items...), s.Backpack...) {
			held = held || n == "ultimate_scepter"
		}
		if !held {
			out = append(out, "ultimate_scepter_2")
		}
	}
	return out
}

// key is everything that should trigger a send; it leaves out what changes every
// second (clock, gold, GPM, XPM) so the helper sends tens of updates per game, not thousands.
func (s State) key() string {
	c := s
	c.Clock, c.Gold, c.GPM, c.XPM, c.LastHits, c.Denies = 0, 0, 0, 0, 0, 0
	b, _ := json.Marshal(c)
	return string(b)
}

// minSendGap: the helper sends to the relay at most every 15 s (the page checks every 15 s during a game).
const minSendGap = 15 * time.Second

// shouldSend: the first state and a change of game phase go at once. Otherwise at most once
// per minSendGap: when something real changed (items, level, KDA...), or as a refresh while the
// game runs so gold and last hits on the phone stay roughly current. A change that has to wait
// is sent by the 15-second timer once the gap is over.
func shouldSend(prev *State, next State, sinceLast time.Duration) bool {
	if prev == nil || prev.Phase != next.Phase {
		return true
	}
	if sinceLast < minSendGap {
		return false
	}
	if prev.key() != next.key() {
		return true
	}
	return next.Phase == "playing" && next.Clock-prev.Clock >= 15
}

// sortedKeys is used by the status page.
func sortedKeys(m map[string]int) []string {
	k := make([]string, 0, len(m))
	for n := range m {
		k = append(k, n)
	}
	sort.Strings(k)
	return k
}
