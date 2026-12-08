package main

// Writes and removes Dota's GSI config file. Dota reads every
// game/dota/cfg/gamestate_integration/gamestate_integration_*.cfg at start-up
// (only with the -gamestateintegration launch option) and then sends updates
// to the "uri" in it.

import (
	"fmt"
	"os"
	"path/filepath"
)

const cfgName = "gamestate_integration_dota2builds.cfg"

func cfgPath(dota string) string {
	return filepath.Join(dota, "cfg", "gamestate_integration", cfgName)
}

// cfgText: updates at most every 0.5 s (throttle) and at least every 30 s
// (heartbeat). Only the sections we use are switched on. "auth" carries the
// random token, so the helper ignores anything that does not come from Dota.
func cfgText(port int, token string) string {
	return fmt.Sprintf(`"Dota 2 Build Recommender helper"
{
	"uri"           "http://127.0.0.1:%d/gsi"
	"timeout"       "5.0"
	"buffer"        "0.5"
	"throttle"      "0.5"
	"heartbeat"     "30.0"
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
		"token"     "%s"
	}
}
`, port, token)
}

func writeCfg(dota string, port int, token string) error {
	p := cfgPath(dota)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return os.WriteFile(p, []byte(cfgText(port, token)), 0o644)
}

func removeCfg(dota string) error {
	err := os.Remove(cfgPath(dota))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
