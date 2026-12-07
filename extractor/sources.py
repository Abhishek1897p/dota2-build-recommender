"""Network access: Valve's Steam Web API and the open-source dotaconstants files.

Only the Python standard library is used, so there is nothing to install.
The Steam key is read from the STEAM_API_KEY environment variable and is
never printed: every error message is scrubbed before it is logged.
"""

import http.client
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

# Errors worth retrying: connection problems (URLError, TimeoutError and
# ConnectionResetError are all OSError), a body cut off mid-read, or bad JSON.
TRANSIENT_ERRORS = (OSError, http.client.HTTPException, json.JSONDecodeError)

STEAM_BASE = "https://api.steampowered.com/IDOTA2Match_570"
CONSTANTS_BASE = "https://raw.githubusercontent.com/odota/dotaconstants/master/build"
USER_AGENT = "dota2-build-recommender (github.com/Abhishek1897p/dota2-build-recommender)"


def _key():
    key = os.environ.get("STEAM_API_KEY", "").strip()
    if not key:
        raise SystemExit("STEAM_API_KEY is not set. Add it under repo Settings > Secrets > Actions.")
    return key


def _scrub(text):
    for name in ("STEAM_API_KEY", "STRATZ_TOKEN"):
        secret = os.environ.get(name, "")
        if secret:
            text = text.replace(secret, "***")
    return text


def get_json(url, retries=5, wait=5.0):
    """GET a URL and parse JSON, backing off on 429/5xx. Never logs the key."""
    last_error = None
    for attempt in range(1, retries + 1):
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            last_error = f"HTTP {err.code}"
            if err.code not in (429, 500, 502, 503, 504):
                break
        except TRANSIENT_ERRORS as err:
            last_error = type(err).__name__
        sleep_for = wait * (2 ** (attempt - 1))
        print(f"  retry {attempt}/{retries} after {last_error}; sleeping {sleep_for:.0f}s")
        time.sleep(sleep_for)
    raise RuntimeError(_scrub(f"Request failed ({last_error}): {url}"))


def latest_match_seq_num():
    """Approximate sequence number of the newest public match."""
    query = urllib.parse.urlencode({"key": _key(), "matches_requested": 1})
    data = get_json(f"{STEAM_BASE}/GetMatchHistory/v1/?{query}")
    matches = data.get("result", {}).get("matches", [])
    if not matches:
        raise RuntimeError("GetMatchHistory returned no matches")
    return int(matches[0]["match_seq_num"])


def matches_from_seq(start_seq, count=100):
    """Up to 100 finished matches, in order, starting at a sequence number."""
    query = urllib.parse.urlencode(
        {"key": _key(), "start_at_match_seq_num": start_seq, "matches_requested": count}
    )
    data = get_json(f"{STEAM_BASE}/GetMatchHistoryBySequenceNum/v1/?{query}")
    return data.get("result", {}).get("matches", [])


STRATZ_URL = "https://api.stratz.com/graphql"
STRATZ_MATCH_FIELDS = "id players { heroId position }"
STRATZ_POSITIONS = {f"POSITION_{n}": n for n in range(1, 6)}


def stratz_query(match_ids):
    """One GraphQL request for several matches, one alias per match.

    STRATZ's matches(ids: ...) is admin-only, so each match is asked for with
    match(id: ...) under its own alias: { m0: match(id: 111) { ... } m1: ... }
    """
    parts = [f"m{i}: match(id: {int(match_id)}) {{ {STRATZ_MATCH_FIELDS} }}"
             for i, match_id in enumerate(match_ids)]
    return "{ " + " ".join(parts) + " }"


def stratz_positions(match_ids, retries=4, wait=5.0):
    """{match_id: {hero_id: position 1-5}} for matches STRATZ has processed.

    Matches STRATZ doesn't know yet are simply missing from the result.
    """
    token = os.environ.get("STRATZ_TOKEN", "").strip()
    if not token:
        raise SystemExit("STRATZ_TOKEN is not set. Add it under repo Settings > Secrets > Actions.")
    body = json.dumps({"query": stratz_query(match_ids)}).encode()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "User-Agent": "STRATZ_API",  # STRATZ rejects requests without this
    }
    last_error = None
    for attempt in range(1, retries + 1):
        request = urllib.request.Request(STRATZ_URL, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.loads(response.read().decode("utf-8"))
            aliases = data.get("data")
            if data.get("errors"):
                message = _scrub(f"STRATZ error: {data['errors'][0].get('message')}")
                if aliases is None:
                    raise RuntimeError(message)
                # GraphQL partial result: an alias that errored is null and is
                # skipped, so one bad ID can't block the whole batch every run.
                print(f"  {message} (partial result kept)")
            result = {}
            for match in (aliases or {}).values():
                if not match or not match.get("id"):
                    continue
                result[int(match["id"])] = {
                    p["heroId"]: STRATZ_POSITIONS.get(p.get("position"), 0)
                    for p in match.get("players") or []
                }
            return result
        except urllib.error.HTTPError as err:
            last_error = f"HTTP {err.code}"
            if err.code not in (429, 500, 502, 503, 504):
                break
        except TRANSIENT_ERRORS as err:
            last_error = type(err).__name__
        sleep_for = wait * (2 ** (attempt - 1))
        print(f"  STRATZ retry {attempt}/{retries} after {last_error}; sleeping {sleep_for:.0f}s")
        time.sleep(sleep_for)
    raise RuntimeError(_scrub(f"STRATZ request failed ({last_error})"))


def load_constants():
    """Hero, item, ability and patch reference data (no API quota used)."""
    names = ["heroes", "items", "item_ids", "ability_ids", "abilities", "patch"]
    return {name: get_json(f"{CONSTANTS_BASE}/{name}.json") for name in names}
