"""Network access: STRATZ's GraphQL API and the open-source dotaconstants files.

Only the Python standard library is used, so there is nothing to install.
The STRATZ token is read from the STRATZ_TOKEN environment variable and is
never printed: every error message is scrubbed before it is logged.
"""

import http.client
import json
import os
import time
import urllib.error
import urllib.request

# Errors worth retrying: connection problems (URLError, TimeoutError and
# ConnectionResetError are all OSError), a body cut off mid-read, or bad JSON.
TRANSIENT_ERRORS = (OSError, http.client.HTTPException, json.JSONDecodeError)

CONSTANTS_BASE = "https://raw.githubusercontent.com/odota/dotaconstants/master/build"
USER_AGENT = "dota2-build-recommender (github.com/Abhishek1897p/dota2-build-recommender)"
STRATZ_URL = "https://api.stratz.com/graphql"


def scrub(text):
    secret = os.environ.get("STRATZ_TOKEN", "")
    return text.replace(secret, "***") if secret else text


IP_LIMIT_WAITS = 16   # STRATZ: max 2 IPs per 15 min; wait up to ~16 min for a slot


def _request_json(request, retries, wait):
    last_error, ip_waits, attempt = None, 0, 0
    while attempt < retries:
        attempt += 1
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", "replace")[:300]
            last_error = f"HTTP {err.code}: {body}"
            if err.code == 403 and "IP Address" in body and ip_waits < IP_LIMIT_WAITS:
                # Another runner used the token recently. Wait for the slot to
                # free up; these waits don't count as retries.
                ip_waits += 1
                attempt -= 1
                print(f"  STRATZ IP limit, waiting 60s ({ip_waits}/{IP_LIMIT_WAITS})")
                time.sleep(60)
                continue
            if err.code not in (429, 500, 502, 503, 504):
                break
        except TRANSIENT_ERRORS as err:
            last_error = type(err).__name__
        if attempt < retries:
            sleep_for = wait * (2 ** (attempt - 1))
            print(f"  retry {attempt}/{retries - 1} after {scrub(last_error)[:120]}; sleeping {sleep_for:.0f}s")
            time.sleep(sleep_for)
    raise RuntimeError(scrub(f"Request failed: {last_error}"))


NEUTRAL_ITEMS_URL = ("https://raw.githubusercontent.com/SteamDatabase/GameTracking-Dota2/master/"
                     "game/dota/pak01_dir/scripts/npc/neutral_items.txt")


def get_text(url, retries=3, wait=5.0):
    """GET a public text file; None if it cannot be read."""
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=30) as r:
                return r.read().decode("utf-8", "replace")
        except TRANSIENT_ERRORS as err:
            print(f"  {url.rsplit('/', 1)[-1]}: {str(err)[:80]}")
            time.sleep(wait * (attempt + 1))
    return None


def stratz_or_fallback(query, fallback):
    """Run query; if STRATZ refuses it, run fallback instead (None = re-raise)."""
    try:
        return stratz(query)
    except RuntimeError as err:
        if fallback is None or not str(err).startswith("STRATZ error"):   # rate limits and network errors: no retry
            raise
        return stratz(fallback)


def get_json(url, retries=5, wait=5.0):
    """GET a public JSON file, backing off on 429/5xx."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return _request_json(request, retries, wait)


def stratz(query, retries=4, wait=10.0):
    """Run one GraphQL query against STRATZ and return its "data" object.

    Raises RuntimeError on HTTP failure or when STRATZ returns errors.
    """
    token = os.environ.get("STRATZ_TOKEN", "").strip()
    if not token:
        raise SystemExit("STRATZ_TOKEN is not set. Add it under repo Settings > Secrets > Actions.")
    request = urllib.request.Request(
        STRATZ_URL,
        data=json.dumps({"query": query}).encode(),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "STRATZ_API",  # STRATZ rejects requests without this
        },
        method="POST",
    )
    body = _request_json(request, retries, wait)
    if body.get("errors"):
        raise RuntimeError(scrub(f"STRATZ error: {body['errors'][0].get('message')}"))
    return body.get("data") or {}


def load_constants():
    """Hero, item and ability names (no API quota used)."""
    names = ["heroes", "items", "item_ids", "ability_ids", "abilities", "hero_abilities", "patch"]
    return {name: get_json(f"{CONSTANTS_BASE}/{name}.json") for name in names}
