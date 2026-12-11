package main

// The local web server (127.0.0.1 only): Dota posts GSI updates to /gsi, and
// the status page at / shows the pairing code, QR and health checks.

import (
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

//go:embed icon.png
var iconPNG []byte // same rune icon as the site and the app (docs/icon-192.png)

const siteURL = "https://itemancer.github.io/"

type Helper struct {
	mu       sync.Mutex
	cfg      *Config
	cfgFile  string
	port     int
	relay    string
	dota     string // Dota folder, "" if not found
	dotaErr  string
	csrf     string // per-run token for the status page's buttons
	last     *State // last state received from Dota
	sent     *State // last state sent to the relay
	lastGSI  time.Time
	lastSend time.Time
	sendErr  string
	parsed   map[string]bool // match ids already sent to OpenDota for parsing
	wake     chan struct{}
	pairFn   func(base string) (string, string, error)
	putFn    func(base, code, key string, s State) error
	parseFn  func(matchID string) error
	exitFn   func() // stops the program (tests replace it)
	minGap   time.Duration
}

func newHelper(cfg *Config, cfgFile string, port int) *Helper {
	h := &Helper{cfg: cfg, cfgFile: cfgFile, port: port, relay: relayURL, csrf: randomHex(16),
		parsed: map[string]bool{}, wake: make(chan struct{}, 1),
		pairFn: pair, putFn: putState, parseFn: requestParse, minGap: 2 * time.Second,
		exitFn: func() { os.Exit(0) }}
	if cfg.Relay != "" {
		h.relay = cfg.Relay
	}
	return h
}

// localOnly blocks requests whose Host is not this helper (DNS-rebinding guard):
// a web page elsewhere cannot use your browser to talk to the helper.
func (h *Helper) localOnly(next http.HandlerFunc) http.HandlerFunc {
	ok := map[string]bool{fmt.Sprintf("127.0.0.1:%d", h.port): true, fmt.Sprintf("localhost:%d", h.port): true}
	return func(w http.ResponseWriter, r *http.Request) {
		if !ok[r.Host] {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next(w, r)
	}
}

func (h *Helper) routes() *http.ServeMux {
	m := http.NewServeMux()
	m.HandleFunc("/gsi", h.localOnly(h.handleGSI))
	m.HandleFunc("/", h.localOnly(h.handleStatus))
	m.HandleFunc("/status.json", h.localOnly(h.handleStatusJSON))
	m.HandleFunc("/action", h.localOnly(h.handleAction))
	m.HandleFunc("/icon.png", h.localOnly(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write(iconPNG)
	}))
	return m
}

// handleGSI receives Dota's updates. Wrong or missing token = ignored.
func (h *Helper) handleGSI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "read error", http.StatusBadRequest)
		return
	}
	var p gsiPayload
	if err := json.Unmarshal(body, &p); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	if subtle.ConstantTimeCompare([]byte(p.Auth.Token), []byte(h.cfg.GSIToken)) != 1 {
		http.Error(w, "bad token", http.StatusForbidden)
		return
	}
	h.mu.Lock()
	s := toState(&p, h.last)
	h.last, h.lastGSI = &s, time.Now()
	h.mu.Unlock()
	select { // wake the sender; it always sends the newest state
	case h.wake <- struct{}{}:
	default:
	}
	w.WriteHeader(http.StatusOK)
}

// sender runs forever: at most one send per minGap, only when shouldSend says so.
func (h *Helper) sender(stop <-chan struct{}) {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-h.wake:
		case <-tick.C:
		}
		h.sendOnce()
		time.Sleep(h.minGap)
	}
}

// ensureCode pairs with the relay now if there is no code yet, so the helper can open the site's
// Live tab already paired on the very first start (before Dota has sent anything).
func (h *Helper) ensureCode() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cfg.Code != "" {
		return
	}
	code, key, err := h.pairFn(h.relay)
	if err != nil {
		h.sendErr = "pairing failed: " + err.Error()
		return
	}
	h.cfg.Code, h.cfg.Key = code, key
	saveConfig(h.cfgFile, h.cfg)
}

func (h *Helper) sendOnce() {
	h.mu.Lock()
	if h.last == nil || !shouldSend(h.sent, *h.last, time.Since(h.lastSend)) {
		h.mu.Unlock()
		return
	}
	s := *h.last
	if h.cfg.Code == "" {
		code, key, err := h.pairFn(h.relay)
		if err != nil {
			h.sendErr = "pairing failed: " + err.Error()
			h.mu.Unlock()
			return
		}
		h.cfg.Code, h.cfg.Key = code, key
		saveConfig(h.cfgFile, h.cfg)
	}
	code, key := h.cfg.Code, h.cfg.Key
	h.mu.Unlock()

	err := h.putFn(h.relay, code, key, s)
	h.mu.Lock()
	defer h.mu.Unlock()
	switch {
	case err == errExpired: // unused for 30 days: get a new code (the phone pairs again)
		h.cfg.Code, h.cfg.Key = "", ""
		saveConfig(h.cfgFile, h.cfg)
		h.sendErr = "pairing expired; a new code will be made"
	case err != nil:
		h.sendErr = err.Error()
	default:
		h.sent, h.lastSend, h.sendErr = &s, time.Now(), ""
	}
	// When a match ends, ask OpenDota to parse it (once per match)
	if s.Phase == "postgame" && s.MatchID != "" && !h.parsed[s.MatchID] {
		h.parsed[s.MatchID] = true
		go func(id string) {
			if err := h.parseFn(id); err != nil {
				log.Printf("parse request for %s failed: %v", id, err)
			}
		}(s.MatchID)
	}
}

type status struct {
	DotaPath   string `json:"dota_path"`
	DotaErr    string `json:"dota_error,omitempty"`
	CfgWritten bool   `json:"cfg_written"`
	Code       string `json:"code"`
	PhoneLink  string `json:"phone_link"`
	PCLink     string `json:"pc_link"` // the site in this PC's browser (normal layout), paired when there is a code
	LastGSI    string `json:"last_gsi"`
	LastSend   string `json:"last_send"`
	SendErr    string `json:"send_error,omitempty"`
	Phase      string `json:"phase"`
	Hero       string `json:"hero"`
	MatchID    string `json:"match_id"`
}

func ago(t time.Time) string {
	if t.IsZero() {
		return "never"
	}
	return time.Since(t).Round(time.Second).String() + " ago"
}

func (h *Helper) status() status {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := status{DotaPath: h.dota, DotaErr: h.dotaErr, CfgWritten: h.dota != "", Code: h.cfg.Code,
		LastGSI: ago(h.lastGSI), LastSend: ago(h.lastSend), SendErr: h.sendErr}
	s.PCLink = siteURL
	if s.Code != "" {
		s.PhoneLink = siteURL + "?src=app#live=" + s.Code
		s.PCLink = siteURL + "#live=" + s.Code
	}
	if h.last != nil {
		s.Phase, s.Hero, s.MatchID = h.last.Phase, strings.TrimPrefix(h.last.Hero, "npc_dota_hero_"), h.last.MatchID
	}
	return s
}

func (h *Helper) handleStatusJSON(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(h.status())
}

// handleAction: buttons on the status page. Needs the per-run token from the page.
func (h *Helper) handleAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || subtle.ConstantTimeCompare([]byte(r.FormValue("csrf")), []byte(h.csrf)) != 1 {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	h.mu.Lock()
	switch r.FormValue("do") {
	case "newcode": // forget the pairing; the next update makes a new code
		h.cfg.Code, h.cfg.Key = "", ""
		saveConfig(h.cfgFile, h.cfg)
		h.sent = nil
	case "stop": // there is no window to close (built as a Windows app), so the page stops it
		h.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><meta charset="utf-8"><title>Itemancer helper stopped</title><body style="font-family:system-ui;background:#0f1419;color:#e6e6e6;padding:40px"><h1>Itemancer helper stopped</h1><p>You can close this tab. Start the helper again before your next game.</p></body>`)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		go func() { time.Sleep(300 * time.Millisecond); h.exitFn() }()
		return
	case "remove": // take the helper out of Dota
		if h.dota != "" {
			if err := removeCfg(h.dota); err != nil {
				h.dotaErr = err.Error()
			} else {
				h.dotaErr = "GSI config removed. Click Stop helper; Dota will stop sending updates after a restart."
			}
		}
	}
	h.mu.Unlock()
	select {
	case h.wake <- struct{}{}:
	default:
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

var page = template.Must(template.New("p").Parse(`<!doctype html><html><head><meta charset="utf-8">
<title>Itemancer helper</title><link rel="icon" href="/icon.png"><meta http-equiv="refresh" content="10">
<style>body{font:15px system-ui,sans-serif;background:#12171d;color:#e6e9ec;max-width:720px;margin:24px auto;padding:0 16px}
.card{background:#1b232c;border-radius:10px;padding:16px 18px;margin:14px 0}h1{font-size:20px}h2{font-size:16px;margin:0 0 8px}
.code{font:700 34px ui-monospace,monospace;letter-spacing:4px}.ok{color:#7fe0b8}.bad{color:#f3a99c}.muted{color:#9aa4ad;font-size:13px}
code{background:#0f151b;padding:2px 6px;border-radius:4px}button{background:#2a3540;color:#e6e9ec;border:1px solid #3a4652;border-radius:6px;padding:6px 12px;cursor:pointer}
a.btn{display:inline-block;background:#3a2f12;color:#f2d38a;border:1px solid #6b5a2f;border-radius:6px;padding:7px 14px;text-decoration:none;font-weight:600}
#qr{background:#fff;padding:8px;display:inline-block;border-radius:6px;margin-top:8px}</style></head><body>
<h1><img src="/icon.png" width="28" height="28" alt="" style="vertical-align:-6px;border-radius:6px;margin-right:8px">Itemancer helper</h1>
<div class="card"><h2>1. Dota 2</h2>
{{if .S.DotaPath}}<p class="ok">Found: {{.S.DotaPath}}</p><p class="muted">Config written: game/dota/cfg/gamestate_integration/` + cfgName + `</p>
{{else}}<p class="bad">{{.S.DotaErr}}</p><p class="muted">Set "dota_path" in {{.CfgFile}} to your "...\dota 2 beta\game\dota" folder, then restart the helper.</p>{{end}}</div>
<div class="card"><h2>2. Game data</h2>
{{if eq .S.LastGSI "never"}}<p class="bad">Nothing received from Dota yet.</p>
<p>Add the launch option once: Steam → Library → right-click Dota 2 → Properties → General → Launch options → add <code>-gamestateintegration</code>. Then restart Dota.</p>
{{else}}<p class="ok">Last update from Dota: {{.S.LastGSI}}</p><p>Phase: {{.S.Phase}} {{if .S.Hero}}· Hero: {{.S.Hero}}{{end}} {{if .S.MatchID}}· Match {{.S.MatchID}}{{end}}</p>{{end}}</div>
<div class="card"><h2>3. Phone or this PC</h2>
<p><a class="btn" href="{{.S.PCLink}}" target="_blank" rel="noopener">Open Itemancer in this browser</a>{{if .S.Code}} <span class="muted">opens the Live tab already paired</span>{{end}}</p>
{{if .S.Code}}<p>Pairing code</p><div class="code">{{.S.Code}}</div>
<p class="muted">In the app or site: Live → enter the code, or scan this QR with your phone camera.</p><div id="qr"></div>
<p class="muted">Last sent to the phone: {{.S.LastSend}}{{if .S.SendErr}} · <span class="bad">{{.S.SendErr}}</span>{{end}}</p>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<script>try{new QRCode(document.getElementById('qr'),{text:{{.S.PhoneLink}},width:180,height:180})}catch(e){}</script>
{{else}}<p class="muted">A pairing code appears after the first update from Dota (start Dota with the launch option).</p>{{end}}</div>
<div class="card"><h2>Options</h2>
<form method="post" action="/action" style="display:inline"><input type="hidden" name="csrf" value="{{.CSRF}}"><input type="hidden" name="do" value="newcode"><button>New pairing code</button></form>
<form method="post" action="/action" style="display:inline"><input type="hidden" name="csrf" value="{{.CSRF}}"><input type="hidden" name="do" value="remove"><button>Remove from Dota</button></form>
<form method="post" action="/action" style="display:inline"><input type="hidden" name="csrf" value="{{.CSRF}}"><input type="hidden" name="do" value="stop"><button>Stop helper</button></form>
<p class="muted">The helper only reads what Dota's Game State Integration sends about your own hero. It never reads game memory or presses keys. Sent to the relay: hero, items, level, skills, KDA, gold and the match id. Never your name or Steam id.</p></div>
</body></html>`))

func (h *Helper) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	page.Execute(w, map[string]any{"S": h.status(), "CSRF": h.csrf, "CfgFile": h.cfgFile})
}
