"""Entry point: pull recent ranked matches from Valve, update counts, publish tables.

Usage (from the repo root):
    STEAM_API_KEY=... python extractor/run.py

Settings (environment variables, all optional):
    MAX_CALLS   Steam calls per run, 100 matches each (default 120, about 12 minutes)
    CALL_WAIT   seconds between calls (default 5; Valve throttles faster callers)
    DATA_DIR    where state/ and out/ live (default ./data)
"""

import json
import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(__file__))

import sources  # noqa: E402
import storage  # noqa: E402
import transform  # noqa: E402


def main():
    max_calls = int(os.environ.get("MAX_CALLS", 120))
    call_wait = float(os.environ.get("CALL_WAIT", 5))
    data_dir = os.environ.get("DATA_DIR", "data")
    state_dir = os.path.join(data_dir, "state")
    out_dir = os.path.join(data_dir, "out")

    print("Loading reference data (dotaconstants)...")
    const = transform.Constants(sources.load_constants())
    keep = {const.current_patch, const.previous_patch}
    print(f"  current patch {const.current_patch}, keeping {sorted(keep)}")

    # Read a window ending at the newest match. Runs are hours apart, so
    # windows don't overlap and no match is counted twice.
    latest = sources.latest_match_seq_num()
    seq = latest - max_calls * 100
    print(f"Reading matches from seq {seq} to about {latest}")

    batch = transform.new_counts()
    seen = usable = 0
    for call in range(1, max_calls + 1):
        matches = sources.matches_from_seq(seq)
        if not matches:
            break
        for match in matches:
            seen += 1
            if transform.is_usable(match):
                usable += 1
                for row in transform.player_rows(match, const):
                    if row["patch"] in keep:
                        transform.add_row(batch, row)
        seq = matches[-1]["match_seq_num"] + 1
        if call % 10 == 0:
            print(f"  call {call}/{max_calls}: {seen} matches read, {usable} usable")
        if seq > latest:
            break
        time.sleep(call_wait)

    print(f"Read {seen} matches, {usable} ranked All Pick used")
    if usable == 0:
        raise SystemExit("No usable matches this run; keeping previous data unchanged.")

    counts = storage.load_state(state_dir)
    transform.merge(counts, batch)
    transform.prune(counts, keep)
    storage.save_state(counts, state_dir)
    sizes = storage.write_outputs(counts, const, out_dir)

    report = {
        "run_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "matches_read": seen,
        "matches_used": usable,
        "current_patch": const.current_patch,
        # each match adds one hero_pos count per player, so divide by 10
        "total_matches_current_patch": sum(
            g for key, (g, _) in counts["hero_pos"].items() if key[0] == const.current_patch
        ) // 10,
        "rows_published": sizes,
    }
    with open(os.path.join(out_dir, "last_run.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
