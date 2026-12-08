package main

// Talks to the live relay (relay/src/index.js): get a pairing, send states.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// relayURL is set at build time (-ldflags "-X main.relayURL=...") and can be
// overridden in config.json.
var relayURL = "https://dota2-live-relay.abhishekdpawar276.workers.dev"

var client = &http.Client{Timeout: 10 * time.Second}

var errExpired = errors.New("pairing expired")

func pair(base string) (code, key string, err error) {
	r, err := client.Post(base+"/pair", "application/json", nil)
	if err != nil {
		return "", "", err
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusCreated {
		return "", "", fmt.Errorf("relay: %s", r.Status)
	}
	var out struct{ Code, Key string }
	if err := json.NewDecoder(r.Body).Decode(&out); err != nil {
		return "", "", err
	}
	return out.Code, out.Key, nil
}

func putState(base, code, key string, s State) error {
	body, _ := json.Marshal(s)
	req, _ := http.NewRequest(http.MethodPut, base+"/state/"+code, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	r, err := client.Do(req)
	if err != nil {
		return err
	}
	r.Body.Close()
	switch r.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusNotFound:
		return errExpired
	}
	return fmt.Errorf("relay: %s", r.Status)
}

// requestParse asks OpenDota to parse a finished match, so the review has
// item timings and laning data (free, no key; same call the website makes).
func requestParse(matchID string) error {
	r, err := client.Post("https://api.opendota.com/api/request/"+matchID, "application/json", nil)
	if err != nil {
		return err
	}
	r.Body.Close()
	if r.StatusCode >= 300 {
		return fmt.Errorf("opendota: %s", r.Status)
	}
	return nil
}
