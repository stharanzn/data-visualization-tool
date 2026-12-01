# LILA BLACK — Player Journey Visualization Tool

A browser tool for Level Designers to see how players move, fight, loot and die on the
three LILA BLACK maps, built from 5 days of production telemetry (Feb 10–14, 2026).

**Live tool:** https://lila-srv.duckdns.org

The live site's data can be changed by uploads, so it may not always hold the full
Feb 10–14 dataset. Uploading the provided `player_data/` folder restores it.

## What it does

- Player paths drawn on the correct minimap, with world `(x, z)` mapped to image pixels
- Humans (solid blue) and bots (dashed orange) are drawn differently and can be toggled
- Distinct markers for kills ▲, deaths ✕, storm deaths ◆ and loot ●, with hover details
- Map and Day dropdowns (each option shows its match count) and a searchable match list;
  the selection is kept in the URL, so views can be shared
- Playback of a match with play/pause, scrubbing, speed, trail length and event ticks
- Heatmaps for traffic (time spent), kill zones, death zones and loot pickups
- Killer → victim lines when both sides of a fight are in the data
- Pan / zoom, world-coordinate readout under the cursor
- **Upload / manage data** (self-hosted deployment, open to every visitor, no password):
  - *Upload*: drop a `player_data` folder, day folders, `.nakama-0` files or a `.zip`. The
    server checks and stores them, rebuilds the data, and every viewer sees the update.
  - *Stored data*: the days on the server with file and match counts; delete a day, or clear
    everything (type `DELETE` to confirm).
  - With no data on the server, the site opens on an upload screen instead of an empty map.

## How to use

Open https://lila-srv.duckdns.org. On a phone, the **Filters** button in the header opens the
sidebar.

**1. Pick what to look at (sidebar)**
- **Map** and **Day** dropdowns: each option shows how many matches it has. "All days" combines
  every day.
- **Matches** list: "All matches" shows every journey on the map at once, which is best for
  spotting patterns. Click a match to see just that one; type the start of a match id in
  *Filter by match id…* to find it. Each row shows the day, length, humans and bots with a
  file, and how the human's match ended.

**2. Read the map**
- **Paths**: humans are solid blue lines, bots dashed orange. With 40 or fewer journeys on
  screen, a ring marks where each one started.
- **Markers**: ▲ kill, ✕ death, ◆ storm death, ● loot. Hover a marker for what happened,
  who, when (time into the match) and the world coordinates.
- **Killer → victim**: in a single match, a dashed white line joins a kill to its victim when
  both files exist.
- **Move around**: scroll to zoom, drag to pan, double-click or ⟲ to reset. The bottom-right
  corner shows the world `x, z` under the cursor.

**3. Turn layers on and off (sidebar → Layers)**
- **Humans / Bots** show or hide each group; **Paths** hides the lines but keeps the markers.
- **Kills / Deaths / Storm deaths / Loot** toggle each marker type (Loot is off by default
  because it is dense).
- **Heatmap**: *Traffic (time spent)* shows where players spend time, *Kill zones* and *Death
  zones* where fights end, *Loot pickups* where items are taken. The heatmap follows the
  current map, day, match and Humans/Bots toggles; turn Paths off to see it clearly.

**4. Watch a match play out (bar at the bottom)**
- Select a match, then press **▶** (or click **Playback**). Dots move along the paths and
  markers appear as events happen; ticks on the track show when each event occurs.
- Drag the slider to jump to a moment, change **Speed** (1×–32×) and **Trail** (how much of
  the path stays behind each dot). **Full paths** returns to the whole-match view.
- Playback also works with "All matches": every journey starts together at 0:00, which shows
  how a typical match unfolds over time.

**5. Share a view**
- The map, day and match are kept in the page URL. Copy the address bar to send someone the
  exact view.

**6. Add or remove data (header → Upload / manage data)**
- **Upload** tab: drop a `player_data` folder, one or more `February_DD` day folders,
  `.nakama-0` files or a `.zip`, or use *Choose folder* / *Choose files*. Files outside a day
  folder need a day picked in the dialog. The dialog shows progress, then rebuilds the data
  (about a minute on the server) and reloads the map. Files with the same name replace the old
  ones; README and minimap files are ignored.
- **Stored data** tab: every stored day with its file and match counts. **Delete** removes a
  day (confirm with the second button); **Clear all data** removes everything after you type
  `DELETE`, and the site then opens on an upload screen.

**Try this:** Ambrose Valley → All days → Heatmap *Death zones* with Paths off, then compare
with *Traffic (time spent)*. [INSIGHTS.md](INSIGHTS.md) walks through three findings made
this way.

## Tech stack

| Part | Choice |
|---|---|
| Data pipeline | Python 3 · pyarrow · pandas · numpy · Pillow (`pipeline/build.py`) |
| Upload API | FastAPI + uvicorn (`server/`), runs the same pipeline after each upload or delete |
| Front end | Next.js 16 (static export) · React 19 · TypeScript · HTML `<canvas>` |
| Hosting | Oracle Cloud VM: Caddy (automatic HTTPS) serves the static site and data and proxies `/api` to the upload API (systemd service). The site alone also runs on any static host, without uploads |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and trade-offs, and
[INSIGHTS.md](INSIGHTS.md) for what the tool shows about the game.

## Repository layout

```
pipeline/      build.py: parquet -> cleaned JSON + downscaled minimaps
server/        upload API: app.py (HTTP), store.py (validation, storage, rebuilds)
player_data/   raw parquet files and minimaps (not committed: unzip player_data.zip here)
site/          Next.js app; site/public/ holds the generated data the app loads
```

## Setup

Requirements: Node.js 20+ and Python 3.10+.

The raw data is not in the repo. The generated data in `site/public/` is, so the site runs
without it. To rebuild the data, unzip the provided `player_data.zip` into the repo root so
that `player_data/February_10/…` and `player_data/minimaps/` exist.

```bash
# 1. Build the data bundle (only needed when player_data/ changes;
#    the generated files are already committed in site/public/)
python3 -m venv .venv
.venv/bin/pip install -r pipeline/requirements.txt
.venv/bin/python pipeline/build.py --data player_data --out site/public

# 2. Run the site
cd site
npm install
npm run dev          # http://localhost:3000

# 3. Production build
npm run build        # static files in site/out/
```

To try uploads locally, run the API next to the dev server:

```bash
.venv/bin/pip install -r server/requirements.txt
mkdir -p /tmp/lila && cp -r player_data /tmp/lila/
LILA_ROOT=/tmp/lila .venv/bin/python server/store.py rebuild
LILA_ROOT=/tmp/lila LILA_CORS_ORIGINS=http://localhost:3000 \
  .venv/bin/uvicorn app:app --app-dir server --port 8100
# in site/: NEXT_PUBLIC_API_URL=http://localhost:8100 npm run dev
```

The dev server still shows the data in `site/public/`; uploads land in `/tmp/lila`.

## Environment variables

None are required for the site.

| Variable | Used by | When | Example |
|---|---|---|---|
| `NEXT_PUBLIC_BASE_PATH` | site (build time) | Only when serving from a sub-path, e.g. a GitHub Pages project site | `/lila` |
| `NEXT_PUBLIC_API_URL` | site (build time) | Only when the upload API is on another origin (local dev) | `http://localhost:8100` |
| `LILA_ROOT` | upload API | Where uploads and builds are stored (default `/srv/lila`) | `/srv/lila` |
| `LILA_YEAR` | upload API | Year of the `Month_DD` day folders (default 2026) | `2026` |
| `LILA_CORS_ORIGINS` | upload API | Local dev only | `http://localhost:3000` |

## Upload API

No authentication: every route is open (see the "Upload access" trade-off in ARCHITECTURE.md).
Clearing everything requires the typed `DELETE` confirmation.

| Route | Does |
|---|---|
| `GET /api/status` | Stored files per day, the live build (days, matches per day, stats), whether a build is running |
| `POST /api/upload` | Multipart `files[]` + `paths[]` (+ optional `day`, `build=0`); stores files, then rebuilds |
| `DELETE /api/days/{YYYY-MM-DD}` | Deletes one day's files and rebuilds without it |
| `POST /api/clear` | Body `{"confirm": "DELETE"}`; deletes all match files and takes the data offline |
| `POST /api/rebuild` | Rebuilds from the stored files |

## Deploy

**VM with uploads (how the live site runs).**

```
/srv/lila/
├── app/                  this repo: pipeline/, server/, and site/out/ (npm run build)
├── player_data/          uploaded files by Month_DD day folder, plus minimaps/
├── releases/<time>/data  one folder per successful build
├── current -> releases/… the live build
└── venv/                 Python env with server/requirements.txt
```

- **API:** a systemd service running
  `venv/bin/uvicorn app:app --app-dir server --host 127.0.0.1 --port 8100 --workers 1` as a
  dedicated `lila` user, with `LILA_ROOT` in an environment file.
  Use one worker: the build queue lives in the process.
- **Caddy site:** `/api/*` → `reverse_proxy 127.0.0.1:8100`; `/data/*` → files from
  `/srv/lila/current/data` (`Cache-Control: no-cache`); everything else → files from
  `/srv/lila/app/site/out`. Caddy fetches the HTTPS certificate itself.
- **First data:** either run `LILA_ROOT=/srv/lila venv/bin/python app/server/store.py rebuild`
  with files in `player_data/`, or start empty and upload from the site.

**Static only (no uploads).** Vercel / Netlify with project root `site/`, or upload `site/out/`
to any static host. The site uses the data committed in `site/public/data/`, and the data
dialog says no upload server is available.
