#!/usr/bin/env python3
"""Build the static data bundle consumed by site/.

Reads every parquet file under player_data/, cleans it, and writes:

  site/public/data/index.json          map configs, day list, match summaries
  site/public/data/maps/<MapId>.json   every journey (path + events) on that map
  site/public/maps/<MapId>.webp        minimap downscaled for the browser

Usage:
  python pipeline/build.py --data player_data --out site/public
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections import defaultdict
from datetime import datetime

import numpy as np
import pandas as pd
import pyarrow.parquet as pq
from PIL import Image

Image.MAX_IMAGE_PIXELS = None  # the Lockdown minimap is 9000x9000

# Scale / origin values come from player_data/README.md. Image sizes are read from
# the real files because the README's "1024x1024" claim is wrong.
MAPS = {
    "AmbroseValley": {"name": "Ambrose Valley", "scale": 900, "originX": -370, "originZ": -473, "image": "AmbroseValley_Minimap.png"},
    "GrandRift": {"name": "Grand Rift", "scale": 581, "originX": -290, "originZ": -290, "image": "GrandRift_Minimap.png"},
    "Lockdown": {"name": "Lockdown", "scale": 1000, "originX": -500, "originZ": -500, "image": "Lockdown_Minimap.jpg"},
}
MATCH_SUFFIX = ".nakama-0"
BOT_ID = re.compile(r"^\d+$")
POSITION_EVENTS = {"Position", "BotPosition"}
KILL_EVENTS = {"Kill", "BotKill"}
COMBAT_DEATHS = {"Killed", "BotKilled"}
DEATH_OUTCOME = {"BotKilled": "died_bot", "Killed": "died_pvp", "KilledByStorm": "died_storm"}
# Which victim row can answer a killer row. Key: (killer event, killer is bot) -> (victim event, victim is bot).
# Event names are written from the file owner's point of view, so the same fight
# appears as e.g. a human's BotKill row and the bot's own BotKilled row.
LINK_RULES = {
    ("Kill", False): ("Killed", False),       # human killed a human
    ("BotKill", False): ("BotKilled", True),  # human killed a bot
    ("BotKill", True): ("BotKilled", False),  # bot killed a human
}
LINK_TOLERANCE_S = 2        # killer / victim rows this close in time are the same fight
LINK_MAX_DIST = 80          # world units; farther apart than this is a coincidence, not a fight
MINIMAP_WIDTH = 2048        # px, enough detail at full zoom while staying ~500 KB per map
DEFAULT_YEAR = 2026         # day folders ("February_10") carry no year
DAY_FOLDER = re.compile(r"^[A-Za-z]+_\d{1,2}$")


def day_label(folder: str, year: int) -> str | None:
    """February_10 -> 2026-02-10; None if the folder is not a day folder."""
    if not DAY_FOLDER.match(folder):
        return None
    try:
        return datetime.strptime(f"{folder}_{year}", "%B_%d_%Y").strftime("%Y-%m-%d")
    except ValueError:
        return None


def load_raw(data_dir: str, year: int, stats: dict) -> pd.DataFrame:
    frames = []
    days = {d: day_label(d, year) for d in os.listdir(data_dir) if os.path.isdir(os.path.join(data_dir, d))}
    for folder in sorted(d for d, label in days.items() if label):
        path = os.path.join(data_dir, folder)
        for name in sorted(os.listdir(path)):
            if not name.endswith(MATCH_SUFFIX):
                continue
            try:
                df = pq.read_table(os.path.join(path, name)).to_pandas()
            except Exception as exc:  # noqa: BLE001 - a corrupt file must not kill the build
                print(f"skip {folder}/{name}: {exc}", file=sys.stderr)
                stats["unreadable_files"] += 1
                continue
            if df.empty:
                stats["empty_files"] += 1
                continue
            df["day"] = days[folder]
            frames.append(df)
            stats["files"] += 1
    if not frames:
        sys.exit(f"no readable .nakama-0 files in day folders under {data_dir}")
    return pd.concat(frames, ignore_index=True)


def clean(df: pd.DataFrame, stats: dict) -> pd.DataFrame:
    df["event"] = df["event"].map(lambda b: b.decode("utf-8") if isinstance(b, (bytes, bytearray)) else str(b))
    # `ts` is typed timestamp[ms] but the stored integer is unix *seconds*
    # (1770681535 -> 2026-02-09 23:58 UTC). Read the raw integer back out.
    df["t"] = df["ts"].to_numpy().astype("datetime64[ms]").astype("int64")
    df["bot"] = df["user_id"].str.match(BOT_ID)
    df["match"] = df["match_id"].str.replace(MATCH_SUFFIX, "", regex=False)

    unknown = ~df["map_id"].isin(MAPS)
    if unknown.any():
        stats["unknown_map_rows"] = int(unknown.sum())
        print(f"dropping {int(unknown.sum())} rows on unknown maps: {sorted(df.loc[unknown, 'map_id'].unique())}", file=sys.stderr)
        df = df[~unknown]

    before = len(df)
    df = df.drop_duplicates(subset=["user_id", "match", "x", "y", "z", "t", "event"])
    stats["duplicate_rows_dropped"] = before - len(df)

    # A few matches crossed midnight and were exported into two day folders. File every
    # journey of a match under the day the match started so day + match filters agree.
    df["day"] = df.groupby("match")["day"].transform("min")
    stats["rows"] = len(df)
    return df.sort_values(["match", "user_id", "t"], kind="stable").reset_index(drop=True)


def build_journeys(df: pd.DataFrame) -> dict[str, list[dict]]:
    by_map: dict[str, list[dict]] = defaultdict(list)
    for (match, user), g in df.groupby(["match", "user_id"], sort=False):
        pos = g[g["event"].isin(POSITION_EVENTS)]
        ev = g[~g["event"].isin(POSITION_EVENTS)]
        deaths = ev[ev["event"].isin(DEATH_OUTCOME)]
        if len(deaths):
            outcome = DEATH_OUTCOME[deaths["event"].iloc[0]]
            end = int(deaths["tr"].iloc[0])
        else:
            outcome = "survived"
            end = int(g["tr"].max())
        by_map[g["map_id"].iloc[0]].append({
            "match": match,
            "user": user,
            "bot": bool(g["bot"].iloc[0]),
            "day": g["day"].iloc[0],
            "outcome": outcome,
            "end": end,
            "path": [[int(t), round(float(x), 1), round(float(z), 1)] for t, x, z in zip(pos["tr"], pos["x"], pos["z"])],
            "events": [[int(t), e, round(float(x), 1), round(float(z), 1)] for t, e, x, z in zip(ev["tr"], ev["event"], ev["x"], ev["z"])],
        })
    return by_map


def build_links(df: pd.DataFrame) -> dict[str, list[dict]]:
    """Pair a killer's kill row with the matching victim row in the same match.

    Pairs must have compatible event types (see LINK_RULES), be within LINK_TOLERANCE_S
    seconds and LINK_MAX_DIST world units of each other. Each victim row is used once.
    """
    links: dict[str, list[dict]] = defaultdict(list)
    fights = df[df["event"].isin(KILL_EVENTS | COMBAT_DEATHS)]
    for match, g in fights.groupby("match"):
        victims = g[g["event"].isin(COMBAT_DEATHS)]
        used: set[int] = set()
        for _, k in g[g["event"].isin(KILL_EVENTS)].sort_values("tr").iterrows():
            want = LINK_RULES.get((k["event"], bool(k["bot"])))
            if want is None:
                continue
            v_event, v_bot = want
            cand = victims[
                (victims["event"] == v_event)
                & (victims["bot"] == v_bot)
                & (victims["user_id"] != k["user_id"])
                & ((victims["tr"] - k["tr"]).abs() <= LINK_TOLERANCE_S)
                & ~victims.index.isin(used)
            ]
            if cand.empty:
                continue
            dist = np.hypot(cand["x"] - k["x"], cand["z"] - k["z"]).to_numpy()
            if not (dist <= LINK_MAX_DIST).any():
                continue
            score = np.where(dist <= LINK_MAX_DIST, (cand["tr"] - k["tr"]).abs().to_numpy() * 1000 + dist, np.inf)
            best = cand.index[int(np.argmin(score))]
            used.add(best)
            v = victims.loc[best]
            links[g["map_id"].iloc[0]].append({
                "match": match, "t": int(k["tr"]), "from": k["user_id"], "to": v["user_id"],
                "a": [round(float(k["x"]), 1), round(float(k["z"]), 1)],
                "b": [round(float(v["x"]), 1), round(float(v["z"]), 1)],
            })
    return links


def build_matches(df: pd.DataFrame, journeys: dict[str, list[dict]]) -> list[dict]:
    human_outcomes: dict[str, set[str]] = defaultdict(set)
    for js in journeys.values():
        for j in js:
            if not j["bot"]:
                human_outcomes[j["match"]].add(j["outcome"])

    def match_outcome(match: str) -> str:
        found = human_outcomes.get(match)
        if not found:
            return "bots_only"
        return next(iter(found)) if len(found) == 1 else "mixed"

    out = []
    for match, g in df.groupby("match", sort=False):
        humans = g[~g["bot"]]
        out.append({
            "id": match,
            "map": g["map_id"].iloc[0],
            "day": g["day"].min(),
            "start": int(g["t"].min()),
            "duration": int(g["t"].max() - g["t"].min()),
            "humans": int(humans["user_id"].nunique()),
            "bots": int(g.loc[g["bot"], "user_id"].nunique()),
            "kills": int(humans["event"].isin(KILL_EVENTS).sum()),
            "deaths": int(humans["event"].isin(COMBAT_DEATHS).sum()),  # storm deaths are counted separately
            "loot": int((g["event"] == "Loot").sum()),
            "storm": int((g["event"] == "KilledByStorm").sum()),
            "outcome": match_outcome(match),
        })
    out.sort(key=lambda m: m["start"])
    return out


def minimap_sizes(data_dir: str) -> dict[str, dict]:
    """Served size of each minimap, read from the source image header (no decoding)."""
    sizes = {}
    for map_id, cfg in MAPS.items():
        with Image.open(os.path.join(data_dir, "minimaps", cfg["image"])) as im:
            w, h = im.size
        sizes[map_id] = {"width": MINIMAP_WIDTH, "height": round(h * MINIMAP_WIDTH / w), "sourceWidth": w, "sourceHeight": h}
    return sizes


def write_minimaps(data_dir: str, out_dir: str) -> dict[str, dict]:
    sizes = minimap_sizes(data_dir)
    os.makedirs(os.path.join(out_dir, "maps"), exist_ok=True)
    for map_id, cfg in MAPS.items():
        size = sizes[map_id]
        with Image.open(os.path.join(data_dir, "minimaps", cfg["image"])) as im:
            im.convert("RGB").resize((size["width"], size["height"]), Image.LANCZOS).save(
                os.path.join(out_dir, "maps", f"{map_id}.webp"), "WEBP", quality=82)
        print(f"minimap {map_id}: {size['sourceWidth']}x{size['sourceHeight']} -> {size['width']}x{size['height']}")
    return sizes


def dump(obj, path: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))
    print(f"wrote {path} ({os.path.getsize(path) / 1024:.0f} KB)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default="player_data")
    ap.add_argument("--out", default="site/public")
    ap.add_argument("--skip-minimaps", action="store_true",
                    help="only write data/; the minimap .webp files are already in place (sizes are read from the sources)")
    ap.add_argument("--year", type=int, default=DEFAULT_YEAR, help="year for the Month_DD day folders")
    args = ap.parse_args()

    stats = defaultdict(int)
    t_start = time.time()
    df = clean(load_raw(args.data, args.year, stats), stats)
    df["tr"] = df["t"] - df.groupby("match")["t"].transform("min")  # seconds since the match's first row

    journeys = build_journeys(df)
    links = build_links(df)
    matches = build_matches(df, journeys)
    sizes = minimap_sizes(args.data) if args.skip_minimaps else write_minimaps(args.data, args.out)

    for map_id in MAPS:
        dump({"map": map_id, "journeys": journeys.get(map_id, []), "links": links.get(map_id, [])},
             os.path.join(args.out, "data", "maps", f"{map_id}.json"))

    index = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "maps": [{"id": m, **{k: v for k, v in cfg.items() if k != "image"}, "image": f"/maps/{m}.webp", **sizes[m]} for m, cfg in MAPS.items()],
        "days": sorted(df["day"].unique().tolist()),
        "matches": matches,
        "stats": {
            **stats,
            "journeys": int(sum(len(v) for v in journeys.values())),
            "humans": int(df.loc[~df["bot"], "user_id"].nunique()),
            "bots": int(df.loc[df["bot"], "user_id"].nunique()),
            "matches": len(matches),
            "events": {k: int(v) for k, v in df["event"].value_counts().items()},
            "killLinks": int(sum(len(v) for v in links.values())),
        },
    }
    dump(index, os.path.join(args.out, "data", "index.json"))
    print(json.dumps(index["stats"], indent=2))
    print(f"done in {time.time() - t_start:.1f}s")


if __name__ == "__main__":
    main()
