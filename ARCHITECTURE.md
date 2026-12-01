# Architecture

## What I built with and why

- **Python pipeline (pyarrow + pandas)** turns the 1,243 parquet files into a small, clean
  JSON bundle once, at build time. Parquet tooling is best in Python, and doing the cleaning
  offline means the browser never has to deal with bytes, timestamps or duplicates.
- **Next.js static export + React + `<canvas>`** for the tool. The whole dataset is about
  1.9 MB of JSON, so it fits in the browser and every filter, heatmap and playback frame is
  computed client-side with no backend. Canvas (not SVG/DOM) keeps 70k+ path points smooth
  while panning, zooming and playing back.
- **FastAPI upload service + Caddy on an Oracle Cloud VM.** Viewing is plain static files that
  Caddy serves; the only running code is a small Python API for uploading and managing data,
  which reuses the same pipeline. No database: the data is files, rebuilt when they change.

## Data flow

```
player_data/February_*/<user>_<match>.nakama-0   (parquet, one player in one match)
        │  pipeline/build.py
        ▼
  load    read every file; skip unreadable/empty ones; tag each row with its day folder
  clean   decode event bytes → str · read ts as seconds · bot = numeric user_id
          strip ".nakama-0" · drop 1,505 exact duplicate rows · file each match under its start day
  shape   per journey: path [t, x, z] + events [t, type, x, z] + outcome + end time
          (t = seconds since the match's first row) · killer→victim links · match summaries
  images  minimaps → 2048 px WebP (the Lockdown source is 9000×9000)
        ▼
site/public/data/index.json        maps, days, 796 match summaries   (~150 KB)
site/public/data/maps/<Map>.json   every journey on that map         (loaded on demand)
site/public/maps/<Map>.webp
        │  fetch in the browser
        ▼
filters (map / day / match) → layers (humans, bots, events) → canvas draw
heatmap = bin points on a 512 px grid → soft brush → log-scaled colour ramp
playback = binary search + linear interpolation between position samples
```

**Uploading and managing data (VM).**

```
browser ── /api/* ──► Caddy ──► FastAPI (server/app.py) ──► store.py
                                   upload: check name, parquet magic bytes, required columns
                                           → player_data/<Month_DD>/<user>_<match>.nakama-0
                                   delete day / clear all → remove those folders
                                   then: build.py → releases/<time>/ → swap `current` symlink
browser ── /data/* ─► Caddy ──► /srv/lila/current/data   (always one complete build)
```

- **Uploads** go in batches of up to 200 files. The day comes from the uploaded folder name
  (`February_10`) or a date picked in the dialog. A file with an existing name replaces it.
- **Builds** write a new `releases/<time>/` folder and only a successful build swaps the
  `current` symlink, so viewers never see half-written data and a failed build changes nothing.
  One build runs at a time; requests during a build queue one more.
- **Deletes** (one day, or everything) run while builds are locked out, so a build that is
  already running cannot bring deleted files back. Deleting a day rebuilds without it.
  Deleting the last day, or clearing everything, removes the live build instead of running a
  build with no files, and the site then opens on its upload screen.
- **The page** reloads `index.json` after every change; map bundles are fetched with
  `?v=<generatedAt>` so browsers never mix old and new data.

## Coordinate mapping

The README formula is used as given, with one correction: it multiplies by 1024, but the
real minimaps are 4320², 2160×2158 and 9000². So the UV is multiplied by the size of the
image actually served, which also keeps Grand Rift's non-square image exact:

```
u = (x − originX) / scale            v = (z − originZ) / scale
px = u · imageWidth                  py = (1 − v) · imageHeight     // flip: image origin is top-left
```

`y` is elevation and is never plotted. The same transform runs in reverse
(`pixelToWorld`) for the cursor readout. Checks: all 72,849 path points land inside
the image (0 out of bounds), and the worked example in the README reproduces exactly.
All drawing happens in image pixel space under one canvas transform, so pan/zoom never
touches the mapping.

## Timestamps

`ts` is typed `timestamp[ms]`, so every reader shows dates in January 1970. The stored integer
is really Unix **seconds**, written into a millisecond column:

```
shown by a parquet reader   1970-01-21 11:52:11.207    (read as 1,770,731,207 ms)
stored integer              1770731207
read as seconds             2026-02-10 13:46:47 UTC    ← the real time
```

The `.207` is not a fraction of a second, just the last digits of the seconds count, so
times are precise to 1 s. The pipeline takes the raw integer back out of the column
(`clean()` in `build.py`) and treats it as seconds. Match time is then each row minus the
match's first row. Read as milliseconds, every match would last under a second; read as
seconds, matches last 13 s to 15 min and every row falls between Feb 9 23:58 and
Feb 14 15:01 UTC, which fits the game and the Feb 10–14 day folders. The first match starts
two minutes before midnight UTC but sits in `February_10`, so the folders probably follow a
timezone ahead of UTC. Day filters use the folder names, not the timestamps.

## Files, journeys and matches

Each parquet file is **one player (human or bot) in one match**, never several players. The
filename `{user_id}_{match_id}.nakama-0` names its owner, and the pipeline gets 1,242 journeys
from 1,243 files (the one-file difference is a journey split across midnight). A match is every
file sharing a `match_id`. The `match_id` column reads `…-2ce1ec603642.nakama-0`, where
`.nakama-0` is the game server instance, so the pipeline strips it and the UI shows the first
8 characters (`3002eeae`).

**The dataset holds only some of each match's players:**

| Files per match | Matches |
|---|---|
| 1 (just the human) | 743 |
| More than 1 | 53 (mostly 6–15 bot files) |

The real matches were bigger. In match `3002eeae`, the only human kills 5 bots that have no
files. In three matches, a human has a PvP `Kill` and `Killed` against a player with no file.
So the tool treats a match as *the journeys we have*: per-match "humans / bots" counts mean
"with a file", killer→victim lines are drawn only when both files exist, and insights are
measured per journey, not per match.

## Assumptions where the data was ambiguous

| What I found | How I handled it |
|---|---|
| `ts` is typed `timestamp[ms]` but the stored integer is Unix **seconds** | Read as seconds (see Timestamps above) |
| README says minimaps are 1024×1024; they are not | Use real image sizes (see above) |
| 1,505 rows are exact duplicates | Dropped |
| A few matches cross midnight and are split over two day folders | The whole match is filed under the day it started |
| Event names are from the file owner's point of view (a bot's own `BotKilled` = the bot died) | Labels depend on whose journey it is; bot deaths read "Killed", not "Killed by bot" |
| Most matches have only one file, though more players took part | Treated as a sample of journeys, not full matches (see Files, journeys and matches above) |
| Linking a kill to its victim has no shared id | Pair rows of matching types (human `Kill`↔`Killed`, human `BotKill`↔bot `BotKilled`, bot `BotKill`↔human `BotKilled`) within 2 s and 80 world units |
| Positions arrive about every 5 s, with occasional holes | Gaps over 30 s are not interpolated or drawn as a line |
| A journey ends at its first death; up to 6 s of rows can follow it | Playback hides the player after death |
| Feb 14 is a partial day | Kept, and labelled by date only |

## Trade-offs

| Decision | Considered | Chose | Why |
|---|---|---|---|
| Where parsing happens | Parse parquet in the browser (hyparquet / parquet-wasm) or on the server | Python pipeline, run at build time and by the upload server | One cleaning implementation; uploads become shared data every viewer sees and links keep working. Cost: uploads need the VM, not a static host |
| Upload access | Login restricted to company email addresses, with access levels: viewers browse the data, editors upload; or open to every visitor | Open to every visitor, no login | The assignment reviewers can use every feature, uploads included, straight from the link without needing an account. Cost: anyone with the link can change the data. A company-email login with viewer and editor roles is the right setup for real team use |
| Upload safety | Write files in place; build into a new folder | Atomic release swap | A bad upload or failed build can never take the live data down |
| Deleting data | Delete files over SSH only; delete from the site, limited to an admin account or users given a special permission; delete from the site for everyone | Per-day delete and "clear all" in the site, with a typed confirmation for clear | Level designers can fix a bad upload themselves; deletes are locked against builds so data cannot come back half-deleted. With logins in place, deleting should move to admins or users with an explicit delete permission |
| Hosting | Vercel (static, no uploads); a VM | Oracle Cloud VM with Caddy, the site still exportable as static files | Uploads need a server; Caddy gives HTTPS and file serving with a few lines of config, next to an existing site on the same VM |
| Rendering | SVG / DOM, WebGL, Canvas 2D | Canvas 2D | Smooth with tens of thousands of points and far simpler than WebGL |
| Data loading | One big file vs per map | Index + one file per map, lazy | First paint needs ~150 KB; other maps load when chosen |
| Data store | Database + query API (DuckDB, SQLite, Postgres) vs pre-built JSON files | Pre-built JSON served as static files; the browser filters | At 89k rows (~1.9 MB) every filter and heatmap change is instant and the 1 GB VM does almost nothing. Cost: download size and rebuild time grow with the data (see Scaling) |
| Heatmap | Exact KDE vs binned grid | 4 px bins + radial brush + log scale | Fast to recompute on every filter change; log scale stops one hotspot hiding the rest |
| Minimap size | Ship originals (up to 9000²) | 2048 px WebP, ~200 KB each | Enough detail at full zoom, quick to load |
| Kill links | Skip them, or nearest-in-time only | Type + time + distance rules | Shows who killed whom without drawing wrong lines |
| State | Local only vs URL | Map / day / match in the URL | A designer can paste a link to the exact view |

## Scaling

The static-file design fits this dataset, but two costs grow with every day of data: the per-map
download (Ambrose Valley is 1.3 MB for 5 days, roughly 50 MB for six months) and the rebuild after
each upload or delete (47 s on the VM today, because every file is reprocessed). The plan when
that starts to hurt:

1. **Per-day files.** Write one JSON file per map per day and load only the days the filters
   select. A small change to `build.py` and the page; no new moving parts.
2. **DuckDB as the backend store**, once data reaches tens of MB per map. Keep the uploaded
   parquet files plus a DuckDB file on the server, ingest uploads incrementally (insert the new
   rows instead of rebuilding everything), and add query endpoints that return only what is on
   screen: the match list for a map and day, one match's paths and events, and heatmaps
   aggregated into a grid on the server. The canvas drawing code stays the same. DuckDB runs
   inside the existing Python API and reads parquet directly; its memory would be capped for the
   1 GB VM.

