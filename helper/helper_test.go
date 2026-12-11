package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func samplePayload(t *testing.T) gsiPayload {
	t.Helper()
	b, err := os.ReadFile("testdata/gsi_playing.json")
	if err != nil {
		t.Fatal(err)
	}
	var p gsiPayload
	if err := json.Unmarshal(b, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestToStateKeepsOnlyWhatThePhoneNeeds(t *testing.T) {
	p := samplePayload(t)
	s := toState(&p, nil)
	if s.Phase != "playing" || s.MatchID != "9039280243" || s.Hero != "npc_dota_hero_lion" || s.Level != 11 {
		t.Fatalf("basic fields wrong: %+v", s)
	}
	if strings.Join(s.Items, ",") != "blink,magic_wand,tranquil_boots,,," {
		t.Fatalf("items: %q", s.Items)
	}
	if s.Backpack[0] != "ward_sentry" || s.Neutral != "arcane_ring" {
		t.Fatalf("backpack/neutral: %q %q", s.Backpack, s.Neutral)
	}
	if len(s.Talents) != 1 || s.Talents[0] != 2 {
		t.Fatalf("talents: %v", s.Talents)
	}
	if _, ok := s.Abilities["plus_high_five"]; ok || s.Abilities["lion_impale"] != 4 {
		t.Fatalf("abilities: %v", s.Abilities)
	}
	if s.Bought["blink"] != 725 {
		t.Fatalf("bought: %v", s.Bought)
	}
	b, _ := json.Marshal(s)
	for _, private := range []string{"76561198000000000", "39734272", "someone"} {
		if strings.Contains(string(b), private) {
			t.Fatalf("state leaks %q: %s", private, b)
		}
	}
}

func TestBoughtTimeIsKeptFromTheFirstSighting(t *testing.T) {
	p := samplePayload(t)
	first := toState(&p, nil)
	p.Map.ClockTime = 900
	p.Items["slot3"] = map[string]any{"name": "item_force_staff"}
	next := toState(&p, &first)
	if next.Bought["blink"] != 725 || next.Bought["force_staff"] != 900 {
		t.Fatalf("bought: %v", next.Bought)
	}
	p.Map.MatchID = "1" // a new match starts fresh
	other := toState(&p, &next)
	if other.Bought["blink"] != 900 {
		t.Fatalf("new match kept old times: %v", other.Bought)
	}
}

func TestUsedUpShardAndBlessingCountAsBought(t *testing.T) {
	p := samplePayload(t)
	p.Hero["aghanims_shard"] = true
	p.Hero["aghanims_scepter"] = true // no Aghanim's Scepter in the slots: Blessing
	s := toState(&p, nil)
	if _, ok := s.Bought["aghanims_shard"]; !ok {
		t.Fatalf("shard missing: %v", s.Bought)
	}
	if _, ok := s.Bought["ultimate_scepter_2"]; !ok {
		t.Fatalf("blessing missing: %v", s.Bought)
	}
	p.Items["slot4"] = map[string]any{"name": "item_ultimate_scepter"}
	if _, ok := toState(&p, nil).Bought["ultimate_scepter_2"]; ok {
		t.Fatal("scepter in a slot is not a Blessing")
	}
}

func TestNeutralEnchantmentIsKept(t *testing.T) {
	p := samplePayload(t)
	p.Items["neutral1"] = map[string]any{"name": "item_enhancement_brawny"}
	if s := toState(&p, nil); s.Enchant != "enhancement_brawny" {
		t.Fatalf("enchant: %q", s.Enchant)
	}
}

func TestShouldSendOnlyOnRealChangesOrEvery15s(t *testing.T) {
	p := samplePayload(t)
	a := toState(&p, nil)
	long := 2 * time.Minute // the last send was long ago
	if !shouldSend(nil, a, 0) {
		t.Fatal("first state must be sent")
	}
	p.Map.ClockTime += 10
	p.Player.Gold += 150
	b := toState(&p, &a)
	if shouldSend(&a, b, long) {
		t.Fatal("clock and gold alone must not trigger a send within 15 s of game time")
	}
	p.Map.ClockTime += 10
	c := toState(&p, &b)
	if !shouldSend(&a, c, long) {
		t.Fatal("refresh every 15 s while playing")
	}
	p.Items["slot3"] = map[string]any{"name": "item_glimmer_cape"}
	d := toState(&p, &b)
	if !shouldSend(&b, d, long) {
		t.Fatal("a new item must be sent")
	}
	if shouldSend(&b, d, 10*time.Second) {
		t.Fatal("a new item within 15 s of the last send must wait")
	}
	e := d
	e.Phase = "postgame"
	if !shouldSend(&d, e, time.Second) {
		t.Fatal("a phase change (game end) must go at once")
	}
}

func TestSteamLibraryDiscovery(t *testing.T) {
	if got := regValue("\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n"); got != "c:/program files (x86)/steam" {
		t.Fatalf("regValue: %q", got)
	}
	root, lib := t.TempDir(), t.TempDir()
	os.MkdirAll(filepath.Join(root, "steamapps"), 0o755)
	vdf := `"libraryfolders" { "0" { "path" "` + strings.ReplaceAll(root, `\`, `\\`) + `" } "1" { "path" "` + strings.ReplaceAll(lib, `\`, `\\`) + `" "apps" { "570" "1" } } }`
	os.WriteFile(filepath.Join(root, "steamapps", "libraryfolders.vdf"), []byte(vdf), 0o644)
	want := filepath.Join(lib, filepath.FromSlash(dotaDir))
	os.MkdirAll(want, 0o755)
	got, err := findDota([]string{root})
	if err != nil || got != want {
		t.Fatalf("findDota = %q, %v; want %q", got, err, want)
	}
	if _, err := findDota([]string{t.TempDir()}); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("expected a not-found error, got %v", err)
	}
}

func TestGSIConfigFile(t *testing.T) {
	dota := t.TempDir()
	if err := writeCfg(dota, 3713, "abc123"); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(cfgPath(dota))
	for _, want := range []string{`"uri"           "http://127.0.0.1:3713/gsi"`, `"token"     "abc123"`, `"items"     "1"`} {
		if !strings.Contains(string(b), want) {
			t.Fatalf("config misses %s:\n%s", want, b)
		}
	}
	if err := removeCfg(dota); err != nil || fileExists(cfgPath(dota)) {
		t.Fatalf("remove failed: %v", err)
	}
	if err := removeCfg(dota); err != nil {
		t.Fatalf("removing twice must be fine: %v", err)
	}
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

// testHelper wires a helper to fakes instead of the network.
func testHelper(t *testing.T) (*Helper, *[]State, *[]string) {
	cfg := &Config{GSIToken: "TESTTOKEN"}
	h := newHelper(cfg, filepath.Join(t.TempDir(), "config.json"), 3713)
	sent, parsed := &[]State{}, &[]string{}
	h.pairFn = func(string) (string, string, error) { return "ABCD2345", "k", nil }
	h.putFn = func(_, code, key string, s State) error { *sent = append(*sent, s); return nil }
	h.parseFn = func(id string) error { *parsed = append(*parsed, id); return nil }
	return h, sent, parsed
}

func postGSI(h *Helper, body string, host string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/gsi", strings.NewReader(body))
	req.Host = host
	w := httptest.NewRecorder()
	h.routes().ServeHTTP(w, req)
	return w
}

func TestGSIEndpointChecksTokenAndHost(t *testing.T) {
	h, _, _ := testHelper(t)
	b, _ := os.ReadFile("testdata/gsi_playing.json")
	if w := postGSI(h, string(b), "127.0.0.1:3713"); w.Code != 200 || h.last == nil {
		t.Fatalf("good update refused: %d", w.Code)
	}
	if w := postGSI(h, strings.Replace(string(b), "TESTTOKEN", "WRONG", 1), "127.0.0.1:3713"); w.Code != 403 {
		t.Fatalf("wrong token accepted: %d", w.Code)
	}
	if w := postGSI(h, string(b), "evil.example:3713"); w.Code != 403 {
		t.Fatalf("foreign Host accepted: %d", w.Code)
	}
}

func TestSendPairsOnceThenSendsAndRequestsParseAtGameEnd(t *testing.T) {
	h, sent, parsed := testHelper(t)
	b, _ := os.ReadFile("testdata/gsi_playing.json")
	postGSI(h, string(b), "127.0.0.1:3713")
	h.sendOnce()
	h.sendOnce() // nothing changed: no second send
	if len(*sent) != 1 || h.cfg.Code != "ABCD2345" {
		t.Fatalf("sent %d, code %q", len(*sent), h.cfg.Code)
	}
	end := strings.Replace(string(b), "DOTA_GAMERULES_STATE_GAME_IN_PROGRESS", "DOTA_GAMERULES_STATE_POST_GAME", 1)
	postGSI(h, end, "127.0.0.1:3713")
	h.sendOnce()
	postGSI(h, strings.Replace(end, `"clock_time": 725`, `"clock_time": 760`, 1), "127.0.0.1:3713")
	h.sendOnce()
	time.Sleep(50 * time.Millisecond) // parse request runs in the background
	if len(*parsed) != 1 || (*parsed)[0] != "9039280243" {
		t.Fatalf("parse requests: %v", *parsed)
	}
}

func TestExpiredPairingGetsANewCode(t *testing.T) {
	h, _, _ := testHelper(t)
	h.cfg.Code, h.cfg.Key = "OLDCODE2", "old"
	h.putFn = func(string, string, string, State) error { return errExpired }
	b, _ := os.ReadFile("testdata/gsi_playing.json")
	postGSI(h, string(b), "127.0.0.1:3713")
	h.sendOnce()
	if h.cfg.Code != "" {
		t.Fatalf("expired code kept: %q", h.cfg.Code)
	}
}

func TestActionsNeedThePageToken(t *testing.T) {
	h, _, _ := testHelper(t)
	h.cfg.Code = "ABCD2345"
	post := func(csrf string) int {
		req := httptest.NewRequest(http.MethodPost, "/action", strings.NewReader(url.Values{"do": {"newcode"}, "csrf": {csrf}}.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Host = "127.0.0.1:3713"
		w := httptest.NewRecorder()
		h.routes().ServeHTTP(w, req)
		return w.Code
	}
	if post("wrong") != 403 || h.cfg.Code == "" {
		t.Fatal("action ran without the page token")
	}
	if post(h.csrf) != http.StatusSeeOther || h.cfg.Code != "" {
		t.Fatal("action with the page token did not run")
	}
}

func TestStatusPageShowsCodeAndLaunchOptionHint(t *testing.T) {
	h, _, _ := testHelper(t)
	get := func() string {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Host = "127.0.0.1:3713"
		w := httptest.NewRecorder()
		h.routes().ServeHTTP(w, req)
		return w.Body.String()
	}
	first := get()
	if !strings.Contains(first, "-gamestateintegration") {
		t.Fatal("no launch option hint before any update")
	}
	if !strings.Contains(first, `href="`+siteURL+`" target="_blank"`) {
		t.Fatal("no Open Itemancer link before pairing")
	}
	h.cfg.Code = "ABCD2345"
	b, _ := os.ReadFile("testdata/gsi_playing.json")
	postGSI(h, string(b), "127.0.0.1:3713")
	page := get()
	if !strings.Contains(page, "ABCD2345") || !strings.Contains(page, "#live=ABCD2345") {
		t.Fatal("pairing code or phone link missing")
	}
	// The button opens the site in this browser, paired, in the normal (not phone) layout
	if !strings.Contains(page, `href="`+siteURL+`#live=ABCD2345" target="_blank"`) {
		t.Fatal("Open Itemancer link is not paired")
	}
}

func TestStopButtonStopsTheHelper(t *testing.T) {
	h, _, _ := testHelper(t)
	stopped := make(chan bool, 1)
	h.exitFn = func() { stopped <- true }
	post := func(csrf string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/action", strings.NewReader(url.Values{"do": {"stop"}, "csrf": {csrf}}.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Host = "127.0.0.1:3713"
		w := httptest.NewRecorder()
		h.routes().ServeHTTP(w, req)
		return w
	}
	if post("wrong").Code != 403 {
		t.Fatal("stop ran without the page token")
	}
	select {
	case <-stopped:
		t.Fatal("stopped without the page token")
	case <-time.After(500 * time.Millisecond):
	}
	w := post(h.csrf)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Itemancer helper stopped") {
		t.Fatalf("stop page: %d %s", w.Code, w.Body.String())
	}
	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Fatal("helper did not stop")
	}
}

func TestStartPage(t *testing.T) {
	status := "http://127.0.0.1:3713/"
	if got := startPage(&Config{}, true, status); got != status {
		t.Fatalf("not paired: %s", got)
	}
	if got := startPage(&Config{Code: "ABCD2345"}, false, status); got != status {
		t.Fatalf("paired but Dota not found must show the status page: %s", got)
	}
	if got := startPage(&Config{Code: "ABCD2345"}, true, status); got != siteURL+"#live=ABCD2345" {
		t.Fatalf("paired: %s", got)
	}
}

func TestEnsureCodePairsOnceAtStart(t *testing.T) {
	h, _, _ := testHelper(t)
	calls := 0
	h.pairFn = func(string) (string, string, error) { calls++; return "WXYZ2345", "k2", nil }
	h.ensureCode()
	h.ensureCode()
	if h.cfg.Code != "WXYZ2345" || calls != 1 {
		t.Fatalf("code %q after %d pair calls", h.cfg.Code, calls)
	}
	if got := startPage(h.cfg, true, "http://127.0.0.1:3713/"); got != siteURL+"#live=WXYZ2345" {
		t.Fatalf("start page %q", got)
	}
}
