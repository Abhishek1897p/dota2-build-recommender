// Dota 2 Build Recommender helper: reads your live game through Dota's Game
// State Integration and sends a small summary to your phone through the relay.
package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os/exec"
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

func main() {
	noBrowser := flag.Bool("no-browser", false, "do not open the status page")
	flag.Parse()
	log.SetFlags(log.Ltime)

	cfgFile := configFile()
	cfg, err := loadConfig(cfgFile)
	if err != nil {
		log.Fatalf("settings %s: %v", cfgFile, err)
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
		log.Fatalf("port %d is busy (is the helper already running?): %v", port, err)
	}
	go h.sender(nil)
	status := fmt.Sprintf("http://127.0.0.1:%d/", port)
	fmt.Printf("Dota 2 Build Recommender helper %s\nStatus page: %s\nKeep this window open while you play. Close it to stop.\n", version, status)
	if !*noBrowser {
		openBrowser(status)
	}
	log.Fatal(http.Serve(ln, h.routes()))
}
