// Itemancer helper: reads your live game through Dota's Game
// State Integration and sends a small summary to your phone through the relay.
package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

const port = 3713

var version = "dev" // set at build time

func openBrowser(url string) {
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		exec.Command("open", url).Start()
	default:
		exec.Command("xdg-open", url).Start()
	}
}

// startPage: what the browser opens when the helper starts. Paired and Dota found: the site's
// Live tab, already paired. Otherwise the status page, which shows the code or what is wrong.
func startPage(cfg *Config, dotaFound bool, statusURL string) string {
	if cfg.Code != "" && dotaFound {
		return siteURL + "#live=" + cfg.Code
	}
	return statusURL
}

// logToFile: the helper is built without a console window, so messages go to helper.log next
// to config.json. The log starts over once it passes 1 MB.
func logToFile(cfgFile string) {
	path := filepath.Join(filepath.Dir(cfgFile), "helper.log")
	if st, err := os.Stat(path); err == nil && st.Size() > 1<<20 {
		os.Remove(path)
	}
	os.MkdirAll(filepath.Dir(path), 0o700)
	if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		log.SetOutput(f)
	}
}

func main() {
	noBrowser := flag.Bool("no-browser", false, "do not open the browser")
	flag.Parse()
	log.SetFlags(log.Ldate | log.Ltime)

	cfgFile := configFile()
	logToFile(cfgFile)
	status := fmt.Sprintf("http://127.0.0.1:%d/", port)
	cfg, err := loadConfig(cfgFile)
	if err != nil {
		log.Printf("settings %s: %v", cfgFile, err)
		cfg = &Config{} // start fresh rather than stop with no window to explain why
	}
	h := newHelper(cfg, cfgFile, port)

	roots := steamRoots()
	if cfg.DotaPath != "" {
		roots = []string{}
		h.dota = cfg.DotaPath
	}
	if h.dota == "" {
		h.dota, err = findDota(roots)
		if err != nil {
			h.dotaErr = err.Error()
		}
	}
	if h.dota != "" {
		if err := writeCfg(h.dota, port, cfg.GSIToken); err != nil {
			h.dotaErr, h.dota = "could not write the GSI config: "+err.Error(), ""
		}
	}

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		// Most likely the helper is already running: show its page instead of failing silently
		log.Printf("port %d is busy (helper already running?): %v", port, err)
		if !*noBrowser {
			openBrowser(status)
		}
		return
	}
	go h.sender(nil)
	log.Printf("Itemancer helper %s started, status page %s", version, status)
	if !*noBrowser {
		openBrowser(startPage(cfg, h.dota != "", status))
	}
	log.Fatal(http.Serve(ln, h.routes()))
}
