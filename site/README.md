# site — Player Journey Visualization Tool

Next.js front end for exploring LILA BLACK telemetry on the three minimaps.
Everything runs in the browser: the app fetches pre-built JSON from `public/data/`
and draws paths, markers, heatmaps and playback on a `<canvas>`.

## Run locally

```bash
npm install
npm run dev        # http://localhost:3000
```

## Build / deploy

```bash
npm run build      # static export in out/
```

No environment variables are needed. Deploy `site/` as a Next.js project on Vercel
or Netlify, or upload `out/` to any static host.

## Regenerate the data

The JSON bundles and the downscaled minimaps in `public/` are produced by
`../pipeline/build.py` from the raw parquet files in `../player_data/`:

```bash
cd ..
python3 -m venv .venv && .venv/bin/pip install -r pipeline/requirements.txt
.venv/bin/python pipeline/build.py --data player_data --out site/public
```
