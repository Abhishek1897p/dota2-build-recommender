package main

// Settings kept on this PC only: %APPDATA%\Dota2BuildsHelper\config.json on Windows.
// Holds the two secrets: the GSI token (Dota -> helper) and the relay key
// (helper -> relay). Neither ever leaves this PC except the relay key, which is
// sent only to the relay.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
)

type Config struct {
	GSIToken string `json:"gsi_token"`
	Code     string `json:"pair_code,omitempty"`
	Key      string `json:"pair_key,omitempty"`
	DotaPath string `json:"dota_path,omitempty"` // set by hand if Dota is somewhere unusual
	Relay    string `json:"relay,omitempty"`     // override the relay address (testing)
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func configFile() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "Dota2BuildsHelper", "config.json")
}

func loadConfig(path string) (*Config, error) {
	c := &Config{}
	b, err := os.ReadFile(path)
	if err == nil {
		if err := json.Unmarshal(b, c); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if c.GSIToken == "" {
		c.GSIToken = randomHex(16)
	}
	return c, saveConfig(path, c)
}

func saveConfig(path string, c *Config) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(path, b, 0o600)
}
