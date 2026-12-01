# Architecture

## What I built with and why

- **Python pipeline (pyarrow + pandas)** turns the 1,243 parquet files into a small, clean JSON
  bundle once. Parquet tooling is best in Python, and cleaning offline means the browser never
  deals with bytes, timestamps or duplicates.
- **Next.js static export + React + `<canvas>`.** The whole dataset is ~1.9 MB of JSON, so every
  filter, heatmap and playback frame is computed in the browser. Canvas keeps 70k+ path points
  smooth while panning, zooming and playing back.
- **FastAPI upload service + Caddy on an Oracle Cloud VM.** Viewing is static files; the only
  running code is a small API that stores uploads and reruns the same pipeline. No database.

## Data flow

```
player_data/February_*/<user>_<match>.nakama-0      (parquet: one player in one match)
  │ pipeline/build.py
  │   clean: decode event bytes · ts as seconds · bot = numeric user_id · drop 1,505 duplicate rows
  │   shape: per journey path [t,x,z] + events [t,type,x,z] + outcome · killer→victim links
  │   images: minimaps → 2048 px WebP
  ▼
site/public/data/index.json (796 match summaries, ~150 KB) + maps/<Map>.json (loaded on demand)
  ▼ browser
filters (map/day/match) → layers → canvas · heatmap = 512 px grid + soft brush + log colour scale
```

Uploads go through `/api` → `store.py`, which validates the files, rebuilds into a new
`releases/<time>/` folder and only then swaps the `current` symlink, so viewers never see
half-built data and a failed build changes nothing.

## Coordinate mapping

The README formula is used, with one correction: it multiplies by 1024, but the real minimaps
are 4320², 2160×2158 and 9000². The UV is multiplied by the size of the image actually served,
which also keeps Grand Rift's non-square image exact:

```
u = (x − originX) / scale            v = (z − originZ) / scale
px = u · imageWidth                  py = (1 − v) · imageHeight     // image origin is top-left
```

`y` is elevation and is never plotted. The inverse (`pixelToWorld`) drives the cursor readout.
Checks: all 72,849 path points land inside the image, and the README's worked example
reproduces exactly. Everything is drawn in image-pixel space under one canvas transform, so
pan/zoom never touches the mapping.

## Assumptions where the data was ambiguous

| What I found | How I handled it |
|---|---|
| `ts` is typed `timestamp[ms]` but holds Unix **seconds** (read as ms, every match lasts < 1 s) | Read the raw integer as seconds: matches then last 13 s–15 min, all within Feb 9 23:58–Feb 14 15:01 UTC |
| README says minimaps are 1024²; they are not | Use real image sizes |
| Each file is one player in one match; most matches have only the human's file (743 of 796) | Treat a match as "the journeys we have"; insights are measured per journey |
| `match_id` ends in `.nakama-0` (server instance) | Stripped |
| 1,505 exact duplicate rows | Dropped |
| Matches crossing midnight are split over two day folders | Filed under the day they started; day filters use folder names |
| Event names are from the file owner's view (a bot's `BotKilled` = the bot died) | Labels depend on whose journey it is |
| No shared id links a kill to its victim | Pair matching event types within 2 s and 80 world units |
| Positions every ~5 s with occasional holes; up to 6 s of rows after death | Gaps > 30 s are not drawn; playback hides a player after death |

## Trade-offs

| Decision | Considered | Chose | Why |
|---|---|---|---|
| Where parsing happens | In the browser (parquet-wasm) | Python pipeline | One cleaning implementation; uploads become shared data. Cost: uploads need a server |
| Hosting | Vercel (static) vs VM | VM + Caddy; site still exports as static files | Uploads need a server; Caddy gives HTTPS in a few lines |
| Data store | DuckDB / SQLite query API | Pre-built JSON, browser filters | At ~1.9 MB every filter is instant. Cost: grows with data; next steps are per-day files, then DuckDB with server-side queries |
| Rendering | SVG, WebGL | Canvas 2D | Smooth at tens of thousands of points, far simpler than WebGL |
| Heatmap | Exact KDE | Binned grid + log scale | Recomputes instantly; log scale stops one hotspot hiding the rest |
| Upload access | Company-email login with viewer/editor roles | Open to everyone, typed confirmation for "clear all" | Reviewers can use every feature from the link. Real team use needs the login |

