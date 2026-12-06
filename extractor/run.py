"""Entry point: pull ranked matches from Valve, add STRATZ positions, publish tables.

Each run does two things:
  1. Resolve: ask STRATZ for the positions of matches saved by earlier runs
     (STRATZ needs time to process a finished match), then count them.
  2. Collect: read a fresh window of matches from Valve and save the usable
     ones as "pending" for the next run.

Usage (from the repo root):
    STEAM_API_KEY=... STRATZ_TOKEN=... python extractor/run.py

Settings (environment variables, all optional):
    MAX_CALLS         Steam calls per run, 100 matches each (default 120, ~12 minutes)
    CALL_WAIT         seconds between Steam calls (default 5; Valve throttles faster callers)
    MAX_STRATZ_CALLS  STRATZ calls per run, 10 matches each (default 250)
    STRATZ_WAIT       seconds between STRATZ calls (default 1)
    MAX_TRIES         runs a match may wait for STRATZ before it is dropped (default 3)
    DATA_DIR          where state/ and out/ live (default ./data)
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

STRATZ_BATCH = 10


def resolve_pending(pending, const, keep, counts, max_calls, wait, max_tries):
    """Count pending matches that now have STRATZ positions. Returns what's left."""
    still_waiting, resolved, dropped, calls, error = [], 0, 0, 0, None
    for start in range(0, len(pending), STRATZ_BATCH):
        batch = pending[start:start + STRATZ_BATCH]
        if calls >= max_calls or error:
            still_waiting.extend(batch)   # not asked this run: no try used up
            continue
        try:
            positions = sources.stratz_positions([m["match_id"] for m in batch])
        except RuntimeError as err:
            error = str(err)
            print(f"  STRATZ stopped for this run: {error}")
            still_waiting.extend(batch)
            continue
        calls += 1
        time.sleep(wait)
        for match in batch:
            pos = positions.get(match["match_id"], {})
            if transform.valid_positions(match, pos):
                for row in transform.player_rows(match, const, pos):
                    if row["patch"] in keep:
                        transform.add_row(counts, row)
                resolved += 1
            elif match.get("tries", 0) + 1 >= max_tries:
                dropped += 1
            else:
                match["tries"] = match.get("tries", 0) + 1
                still_waiting.append(match)
    print(f"  STRATZ: {calls} calls, {resolved} matches counted, "
          f"{len(still_waiting)} still waiting, {dropped} dropped")
    return still_waiting, resolved, dropped, error


def collect_new(max_calls, wait):
    """Usable ranked All Pick matches from the newest window of Valve's feed."""
    latest = sources.latest_match_seq_num()
    seq = latest - max_calls * 100
    print(f"  Valve: reading matches from seq {seq} to about {latest}")
    new, seen = [], 0
    for call in range(1, max_calls + 1):
        matches = sources.matches_from_seq(seq)
        if not matches:
            break
        for match in matches:
            seen += 1
            if transform.is_usable(match):
                new.append(transform.compact_match(match))
        seq = matches[-1]["match_seq_num"] + 1
        if call % 10 == 0:
            print(f"  call {call}/{max_calls}: {seen} read, {len(new)} usable")
        if seq > latest:
            break
        time.sleep(wait)
    return new, seen


def main():
    env = os.environ.get
    data_dir = env("DATA_DIR", "data")
    state_dir = os.path.join(data_dir, "state")
    out_dir = os.path.join(data_dir, "out")

    print("Loading reference data (dotaconstants)...")
    const = transform.Constants(sources.load_constants())
    keep = {const.current_patch, const.previous_patch}
    print(f"  current patch {const.current_patch}, keeping {sorted(keep)}")

    counts = storage.load_state(state_dir)
    pending = storage.load_pending(state_dir)

    print(f"Step 1: resolving {len(pending)} pending matches with STRATZ...")
    pending, resolved, dropped, stratz_error = resolve_pending(
        pending, const, keep, counts,
        max_calls=int(env("MAX_STRATZ_CALLS", 250)),
        wait=float(env("STRATZ_WAIT", 1)),
        max_tries=int(env("MAX_TRIES", 3)),
    )

    print("Step 2: collecting new matches from Valve...")
    new, seen = collect_new(int(env("MAX_CALLS", 120)), float(env("CALL_WAIT", 5)))
    print(f"  {seen} matches read, {len(new)} ranked All Pick saved for next run")
    known = {m["match_id"] for m in pending}
    pending += [m for m in new if m["match_id"] not in known]

    transform.prune(counts, keep)
    storage.save_state(counts, state_dir)
    storage.save_pending(pending, state_dir)
    sizes = storage.write_outputs(counts, const, out_dir)

    report = {
        "run_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "matches_read": seen,
        "matches_saved_for_next_run": len(new),
        "matches_counted_this_run": resolved,
        "matches_dropped_no_positions": dropped,
        "matches_pending": len(pending),
        "stratz_error": stratz_error,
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
