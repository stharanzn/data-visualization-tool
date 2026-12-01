"""HTTP API for uploading telemetry and rebuilding the tool's data.

Run (one worker: the build queue lives in this process):
  uvicorn app:app --app-dir server --host 127.0.0.1 --port 8100 --workers 1

Environment:
  LILA_ROOT            data root, default /srv/lila (see store.py for the layout)
  LILA_UPLOAD_TOKEN    password for uploads; uploads are disabled when unset
  LILA_YEAR            year of the Month_DD day folders, default 2026
  LILA_CORS_ORIGINS    comma-separated origins, only for local dev (e.g. http://localhost:3000)
"""
from __future__ import annotations

import hmac
import os

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import UploadFile

from store import Builder, Config, day_folder_from_iso, store_uploads

MAX_FILES_PER_REQUEST = 500  # the site sends batches of 200

CFG = Config.from_env()
BUILDER = Builder(CFG)
TOKEN = os.environ.get("LILA_UPLOAD_TOKEN", "")

app = FastAPI(title="LILA upload API", docs_url=None, redoc_url=None, openapi_url=None)

origins = [o.strip() for o in os.environ.get("LILA_CORS_ORIGINS", "").split(",") if o.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["Authorization"])


def check_token(request: Request) -> None:
    if not TOKEN:
        raise HTTPException(503, "Uploads are turned off on this server (LILA_UPLOAD_TOKEN is not set).")
    auth = request.headers.get("authorization", "")
    supplied = auth[7:] if auth[:7].lower() == "bearer " else ""
    if not hmac.compare_digest(supplied.encode(), TOKEN.encode()):
        raise HTTPException(401, "Wrong upload password.")


@app.get("/api/status")
def status() -> dict:
    return {"uploadsEnabled": bool(TOKEN), "year": CFG.year, **BUILDER.status()}


@app.post("/api/login")
def login(request: Request) -> dict:
    check_token(request)
    return {"ok": True}


@app.post("/api/upload")
async def upload(request: Request) -> dict:
    """multipart form: files[] + paths[] (same order), optional day=YYYY-MM-DD for files
    outside a Month_DD folder, build=0 to hold the rebuild until a later batch."""
    check_token(request)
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
def rebuild(request: Request) -> dict:
    check_token(request)
    BUILDER.request()
    return BUILDER.status()
