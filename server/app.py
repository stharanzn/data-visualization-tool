"""HTTP API for uploading telemetry and rebuilding the tool's data.

Run (one worker: the build queue lives in this process):
  uvicorn app:app --app-dir server --host 127.0.0.1 --port 8100 --workers 1

Environment:
  LILA_ROOT            data root, default /srv/lila (see store.py for the layout)
  LILA_YEAR            year of the Month_DD day folders, default 2026
  LILA_CORS_ORIGINS    comma-separated origins, only for local dev (e.g. http://localhost:3000)
"""
from __future__ import annotations

import os
from datetime import date

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import UploadFile

from store import Builder, Busy, Config, NotFound, day_folder_from_iso, store_uploads

MAX_FILES_PER_REQUEST = 500  # the site sends batches of 200

CFG = Config.from_env()
BUILDER = Builder(CFG)

app = FastAPI(title="LILA upload API", docs_url=None, redoc_url=None, openapi_url=None)

origins = [o.strip() for o in os.environ.get("LILA_CORS_ORIGINS", "").split(",") if o.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST", "DELETE"],
                       allow_headers=["Content-Type"])


@app.get("/api/status")
def status() -> dict:
    return {"uploadsEnabled": True, "year": CFG.year, **BUILDER.status()}


@app.post("/api/upload")
async def upload(request: Request) -> dict:
    """multipart form: files[] + paths[] (same order), optional day=YYYY-MM-DD for files
    outside a Month_DD folder, build=0 to hold the rebuild until a later batch."""
    form = await request.form(max_files=MAX_FILES_PER_REQUEST, max_fields=MAX_FILES_PER_REQUEST * 2 + 10)
    try:
        files = [f for f in form.getlist("files") if isinstance(f, UploadFile)]
        paths = [p for p in form.getlist("paths") if isinstance(p, str)]
        if not files:
            raise HTTPException(400, "No files in the request.")
        if paths and len(paths) != len(files):
            raise HTTPException(400, "files and paths do not line up.")
        day = form.get("day")
        try:
            fallback = day_folder_from_iso(day, CFG.year) if isinstance(day, str) and day else None
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        pairs = [(f.file, paths[i] if paths else (f.filename or "")) for i, f in enumerate(files)]
        results = await run_in_threadpool(store_uploads, CFG, pairs, fallback)
    finally:
        await form.close()

    if any(r["status"] != "skipped" for r in results):
        BUILDER.mark_dirty()
    if form.get("build", "1") != "0" and BUILDER.dirty:
        BUILDER.request()
    return {"results": results, **BUILDER.status()}


@app.post("/api/rebuild")
def rebuild() -> dict:
    BUILDER.request()
    return BUILDER.status()


@app.delete("/api/days/{day}")
async def delete_day(day: str) -> dict:
    """Delete every stored file of one day (YYYY-MM-DD) and rebuild without it.
    Deleting the last day takes the data offline instead (the site shows its upload screen)."""
    try:
        date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, f"'{day}' is not a date (expected YYYY-MM-DD)") from None
    try:
        result = await run_in_threadpool(BUILDER.delete_day, day)
    except NotFound as exc:
        raise HTTPException(404, str(exc)) from None
    except Busy as exc:
        raise HTTPException(409, str(exc)) from None
    return {**result, **BUILDER.status()}


@app.post("/api/clear")
async def clear(request: Request) -> dict:
    """Delete all stored match files and the built data. Body must be {"confirm": "DELETE"}."""
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict) or body.get("confirm") != "DELETE":
        raise HTTPException(400, 'Send {"confirm": "DELETE"} to clear all data.')
    try:
        result = await run_in_threadpool(BUILDER.clear_all)
    except Busy as exc:
        raise HTTPException(409, str(exc)) from None
    return {**result, **BUILDER.status()}
