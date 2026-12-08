package main

// Finds the Dota 2 folder: Steam's install path (Windows registry, via the
// built-in "reg" tool), then every Steam library listed in libraryfolders.vdf.

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const dotaDir = "steamapps/common/dota 2 beta/game/dota"

// steamRoots lists places Steam may be installed, most likely first.
func steamRoots() []string {
	var roots []string
	if runtime.GOOS == "windows" {
		for _, key := range []string{`HKCU\Software\Valve\Steam`, `HKLM\SOFTWARE\WOW6432Node\Valve\Steam`} {
			out, err := exec.Command("reg", "query", key, "/v", map[bool]string{true: "SteamPath", false: "InstallPath"}[strings.HasPrefix(key, "HKCU")]).Output()
			if err == nil {
				if p := regValue(string(out)); p != "" {
					roots = append(roots, filepath.FromSlash(p))
				}
			}
		}
		roots = append(roots, `C:\Program Files (x86)\Steam`, `C:\Program Files\Steam`)
	} else {
		home, _ := os.UserHomeDir()
		roots = append(roots, filepath.Join(home, ".steam", "steam"), filepath.Join(home, ".local", "share", "Steam"))
	}
	return roots
}

// regValue reads "    SteamPath    REG_SZ    c:/program files (x86)/steam" from reg query output.
func regValue(out string) string {
	for _, line := range strings.Split(out, "\n") {
		if i := strings.Index(line, "REG_SZ"); i >= 0 {
			return strings.TrimSpace(line[i+len("REG_SZ"):])
		}
	}
	return ""
}

var vdfPath = regexp.MustCompile(`"path"\s+"([^"]+)"`)

// libraryPaths reads every library folder from steamapps/libraryfolders.vdf.
func libraryPaths(vdf string) []string {
	var out []string
	for _, m := range vdfPath.FindAllStringSubmatch(vdf, -1) {
		out = append(out, strings.ReplaceAll(m[1], `\\`, `\`))
	}
	return out
}

// findDota returns ".../dota 2 beta/game/dota", or an error naming where it looked.
func findDota(roots []string) (string, error) {
	seen := map[string]bool{}
	var tried []string
	check := func(lib string) string {
		d := filepath.Join(lib, filepath.FromSlash(dotaDir))
		if seen[d] {
			return ""
		}
		seen[d] = true
		tried = append(tried, d)
		if st, err := os.Stat(d); err == nil && st.IsDir() {
			return d
		}
		return ""
	}
	for _, root := range roots {
		if d := check(root); d != "" {
			return d, nil
		}
		if b, err := os.ReadFile(filepath.Join(root, "steamapps", "libraryfolders.vdf")); err == nil {
			for _, lib := range libraryPaths(string(b)) {
				if d := check(lib); d != "" {
					return d, nil
				}
			}
		}
	}
	return "", errors.New("Dota 2 not found. Looked in: " + strings.Join(tried, "; "))
}
