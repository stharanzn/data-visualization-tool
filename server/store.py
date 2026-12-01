#!/usr/bin/env python3
"""Upload storage and data rebuilds for the LILA upload server.

Layout under LILA_ROOT (default /srv/lila):

  player_data/<Month_DD>/<user>_<match>.nakama-0   uploaded raw files (plus minimaps/)
  releases/<timestamp>/data/...                    one folder per successful build
  current -> releases/<timestamp>                  symlink nginx serves /data/ from

A build writes a new release folder and only then swaps the `current` symlink, so
viewers never see half-written JSON. A failed build leaves `current` untouched.

Standard library only; pyarrow (installed for the pipeline) is used for schema checks.

CLI:  python server/store.py rebuild      build once and activate (first-time setup)
"""
from __future__ import annotations

import calendar
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import BinaryIO, Iterable

REPO = Path(__file__).resolve().parent.parent
BUILD_PY = REPO / "pipeline" / "build.py"

FILE_NAME = re.compile(r"^[0-9A-Za-z-]{1,64}_[0-9A-Za-z-]{1,64}\.nakama-0$")
MONTHS = {name.lower(): i for i, name in enumerate(calendar.month_name) if name}
DAY_FOLDER = re.compile(r"^([A-Za-z]+)_(\d{1,2})$")
REQUIRED_COLUMNS = {"user_id", "match_id", "map_id", "x", "y", "z", "ts", "event"}
PARQUET_MAGIC = b"PAR1"
IGNORED_ZIP_PARTS = ("__MACOSX/",)
CHUNK = 1024 * 1024


@dataclass(frozen=True)
class Config:
    root: Path
    year: int = 2026
    keep_releases: int = 3
    max_file_bytes: int = 50 * 1024 * 1024
    max_zip_entries: int = 20_000
    build_timeout_s: int = 900

    @property
    def data_dir(self) -> Path:
        return self.root / "player_data"

    @property
    def releases(self) -> Path:
        return self.root / "releases"

    @property
    def current(self) -> Path:
        return self.root / "current"

    @classmethod
    def from_env(cls) -> "Config":
        return cls(root=Path(os.environ.get("LILA_ROOT", "/srv/lila")), year=int(os.environ.get("LILA_YEAR", "2026")))


class Rejected(Exception):
    """A file that cannot be stored; the message is shown to the uploader."""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- day folders


def _folder_name(month: int, day: int, year: int) -> str:
    date(year, month, day)  # raises ValueError for e.g. February_30
    return f"{calendar.month_name[month]}_{day:02d}"


def day_folder_from_iso(day: str, year: int) -> str:
    """'2026-02-15' -> 'February_15'. Day folders carry no year, so it must match the server's year."""
    try:
        d = date.fromisoformat(day)
    except ValueError:
        raise ValueError(f"'{day}' is not a date (expected YYYY-MM-DD)") from None
    if d.year != year:
        raise ValueError(f"Day must be in {year}: the data's day folders (e.g. February_10) have no year")
    return _folder_name(d.month, d.day, year)


def day_folder_from_path(path: str, year: int) -> str | None:
    """Nearest 'Month_DD' folder in an uploaded relative path, e.g. 'player_data/February_10/x.nakama-0'."""
    for part in reversed(re.split(r"[\\/]", path)[:-1]):
        m = DAY_FOLDER.match(part)
        if m and m.group(1).lower() in MONTHS:
            try:
                return _folder_name(MONTHS[m.group(1).lower()], int(m.group(2)), year)
            except ValueError:
                return None
    return None


def folder_to_iso(folder: str, year: int) -> str:
    return datetime.strptime(f"{folder}_{year}", "%B_%d_%Y").strftime("%Y-%m-%d")


# ---------------------------------------------------------------- storing files


def _copy_limited(src: BinaryIO, dst: BinaryIO, limit: int) -> int:
    total = 0
    while chunk := src.read(CHUNK):
        total += len(chunk)
        if total > limit:
            raise Rejected(f"larger than {limit // (1024 * 1024)} MB")
        dst.write(chunk)
    return total


def check_parquet(path: Path) -> None:
    with open(path, "rb") as f:
        head = f.read(4)
        f.seek(-4, os.SEEK_END)
        tail = f.read(4)
    if head != PARQUET_MAGIC or tail != PARQUET_MAGIC:
        raise Rejected("not a parquet file")
    try:
        import pyarrow.parquet as pq
    except ImportError:  # the pipeline needs pyarrow, so production always has it
        return
    try:
        names = set(pq.read_schema(path).names)
    except Exception as exc:  # noqa: BLE001 - any read error means an unusable file
        raise Rejected(f"unreadable parquet ({exc.__class__.__name__})") from None
    missing = REQUIRED_COLUMNS - names
    if missing:
        raise Rejected(f"missing columns: {', '.join(sorted(missing))}")


def store_file(cfg: Config, src: BinaryIO, name: str, folder: str | None) -> dict:
    """Validate one upload and move it into player_data/<folder>/<name>. Returns a result row."""
    result = {"name": name, "day": None, "status": "skipped", "reason": None}
    try:
        if not name.endswith(".nakama-0"):
            raise Rejected("not a .nakama-0 file")
        if not FILE_NAME.match(name):
            raise Rejected("name is not <user_id>_<match_id>.nakama-0")
        if not folder:
            raise Rejected("no day: put it in a Month_DD folder or pick a day")
        target_dir = cfg.data_dir / folder
        target_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=target_dir, suffix=".part")
        tmp = Path(tmp_name)
        try:
            with os.fdopen(fd, "wb") as out:
                if _copy_limited(src, out, cfg.max_file_bytes) == 0:
                    raise Rejected("empty file")
            check_parquet(tmp)
            target = target_dir / name
            existed = target.exists()
            os.replace(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
        result.update(status="replaced" if existed else "added", day=folder_to_iso(folder, cfg.year))
    except Rejected as exc:
        result["reason"] = str(exc)
    except OSError as exc:
        result["reason"] = f"could not save ({exc.strerror or exc.__class__.__name__})"
    return result


def store_zip(cfg: Config, src: BinaryIO, zip_name: str, fallback_folder: str | None) -> list[dict]:
    """Store every .nakama-0 inside a zip. Entry paths are only used to find the day folder,
    never as output paths, so a crafted zip cannot write outside player_data/."""
    with tempfile.TemporaryFile() as tmp:
        try:
            _copy_limited(src, tmp, cfg.max_file_bytes * 40)
        except Rejected as exc:
            return [{"name": zip_name, "day": None, "status": "skipped", "reason": f"zip {exc}"}]
        tmp.seek(0)
        try:
            zf = zipfile.ZipFile(tmp)
        except zipfile.BadZipFile:
            return [{"name": zip_name, "day": None, "status": "skipped", "reason": "not a valid zip"}]
        with zf:
            entries = [i for i in zf.infolist() if not i.is_dir() and not i.filename.startswith(IGNORED_ZIP_PARTS)]
            if len(entries) > cfg.max_zip_entries:
                return [{"name": zip_name, "day": None, "status": "skipped", "reason": "zip has too many files"}]
            results = []
            for info in entries:
                name = info.filename.rsplit("/", 1)[-1]
                if name.startswith(".") or not name.endswith(".nakama-0"):
                    continue  # README, minimaps, dotfiles: expected in a zipped player_data/, not errors
                folder = day_folder_from_path(info.filename, cfg.year) or fallback_folder
                with zf.open(info) as member:
                    results.append(store_file(cfg, member, name, folder))
            if not results:
                results.append({"name": zip_name, "day": None, "status": "skipped", "reason": "no .nakama-0 files in zip"})
            return results


def store_uploads(cfg: Config, uploads: Iterable[tuple[BinaryIO, str]], fallback_folder: str | None) -> list[dict]:
    """uploads: (file object, relative path as picked in the browser)."""
    results: list[dict] = []
    for src, path in uploads:
        name = re.split(r"[\\/]", path)[-1]
        if name.lower().endswith(".zip"):
            results.extend(store_zip(cfg, src, name, fallback_folder))
        else:
            results.append(store_file(cfg, src, name, day_folder_from_path(path, cfg.year) or fallback_folder))
    return results


def day_dirs(cfg: Config) -> dict[str, list[Path]]:
    """Day folders per ISO day. Lists, because 'February_5' and 'February_05' are the same day."""
    out: dict[str, list[Path]] = {}
    if not cfg.data_dir.is_dir():
        return out
    for folder in sorted(cfg.data_dir.iterdir()):
        m = DAY_FOLDER.match(folder.name)
        if not (folder.is_dir() and m and m.group(1).lower() in MONTHS):
            continue
        try:
            iso = date(cfg.year, MONTHS[m.group(1).lower()], int(m.group(2))).isoformat()
        except ValueError:
            continue
        out.setdefault(iso, []).append(folder)
    return out


def file_counts(cfg: Config) -> dict[str, int]:
    """Stored .nakama-0 files per ISO day."""
    return {
        iso: sum(1 for d in dirs for f in d.iterdir() if f.name.endswith(".nakama-0"))
        for iso, dirs in day_dirs(cfg).items()
    }


# ---------------------------------------------------------------- removing data


class NotFound(Exception):
    pass


class Busy(Exception):
    pass


def _trash(cfg: Config, path: Path) -> None:
    """Rename out of the way first (atomic, so a build never sees a half-deleted folder), then delete."""
    trash = cfg.root / ".trash"
    trash.mkdir(exist_ok=True)
    dest = trash / f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%f')}-{path.name}"
    os.rename(path, dest)
    shutil.rmtree(dest, ignore_errors=True)


def remove_day(cfg: Config, iso: str) -> int:
    """Delete every stored file of one day. Returns how many .nakama-0 files were removed."""
    dirs = day_dirs(cfg).get(iso)
    if not dirs:
        raise NotFound(f"No stored files for {iso}")
    removed = sum(1 for d in dirs for f in d.iterdir() if f.name.endswith(".nakama-0"))
    for d in dirs:
        _trash(cfg, d)
    return removed


def remove_all_days(cfg: Config) -> int:
    """Delete every day folder. minimaps/ and anything else that is not a day folder stays."""
    removed = 0
    for iso in list(day_dirs(cfg)):
        removed += remove_day(cfg, iso)
    return removed


def clear_built(cfg: Config) -> None:
    """Take the built data offline: the site then shows its "No match data yet" screen."""
    if cfg.current.is_symlink() or cfg.current.exists():
        cfg.current.unlink()
    if cfg.releases.is_dir():
        _trash(cfg, cfg.releases)


# ---------------------------------------------------------------- builds


def activate(cfg: Config, release: Path) -> None:
    """Point `current` at the release with an atomic rename over the old symlink.
    The link target is relative ("releases/<name>") so it stays valid if LILA_ROOT moves."""
    tmp = cfg.root / f".current-{os.getpid()}"
    tmp.unlink(missing_ok=True)
    os.symlink(Path(cfg.releases.name) / release.name, tmp, target_is_directory=True)
    os.replace(tmp, cfg.current)


def prune(cfg: Config) -> None:
    """Delete old releases, keeping the newest few and always the active one."""
    active = os.path.realpath(cfg.current) if cfg.current.is_symlink() else None
    releases = sorted((p for p in cfg.releases.iterdir() if p.is_dir()), key=lambda p: p.name)
    for old in releases[: -cfg.keep_releases]:
        if os.path.realpath(old) != active:
            shutil.rmtree(old, ignore_errors=True)


def rebuild(cfg: Config) -> dict:
    started = _now()
    t0 = time.time()
    cfg.releases.mkdir(parents=True, exist_ok=True)
    release = cfg.releases / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    cmd = [sys.executable, str(BUILD_PY), "--data", str(cfg.data_dir), "--out", str(release),
           "--skip-minimaps", "--year", str(cfg.year)]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=cfg.build_timeout_s)
        ok = proc.returncode == 0 and (release / "data" / "index.json").is_file()
        log = (proc.stderr or proc.stdout or "").strip()
    except subprocess.TimeoutExpired:
        ok, log = False, f"build timed out after {cfg.build_timeout_s} s"
    result = {"ok": ok, "startedAt": started, "finishedAt": _now(), "seconds": round(time.time() - t0, 1)}
    if not ok:
        shutil.rmtree(release, ignore_errors=True)
        result["error"] = log[-2000:] or "build failed"
        return result
    activate(cfg, release)
    prune(cfg)
    result["release"] = release.name
    result["stats"] = json.loads((release / "data" / "index.json").read_text())["stats"]
    return result


class Builder:
    """Runs one build at a time in a background thread; requests during a build queue one more."""

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self._lock = threading.Lock()
        self._building = False
        self._queued = False
        self._dirty = False
        self._last: dict | None = None

    def mark_dirty(self) -> None:
        with self._lock:
            self._dirty = True

    @property
    def dirty(self) -> bool:
        with self._lock:
            return self._dirty

    def request(self) -> None:
        with self._lock:
            if self._building:
                self._queued = True
                return
            self._building = True
            self._dirty = False
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self) -> None:
        while True:
            try:
                result = rebuild(self.cfg)
            except Exception as exc:  # noqa: BLE001 - report, never kill the thread silently
                result = {"ok": False, "finishedAt": _now(), "error": f"{exc.__class__.__name__}: {exc}"}
            with self._lock:
                self._last = result
                if self._queued:
                    self._queued = False
                    self._dirty = False
                    continue
                self._building = False
                return

    def _exclusive(self, op):
        """Run op() while no build can run, so a build in progress cannot bring deleted data back.
        Uploads that arrive meanwhile queue a build, which starts as soon as op() is done."""
        with self._lock:
            if self._building:
                raise Busy("A rebuild is in progress. Try again when it has finished.")
            self._building = True
        try:
            return op()
        finally:
            with self._lock:
                run_queued = self._queued
                self._queued = False
                if not run_queued:
                    self._building = False
            if run_queued:
                threading.Thread(target=self._run, daemon=True).start()

    def delete_day(self, iso: str) -> dict:
        def op() -> dict:
            removed = remove_day(self.cfg, iso)
            remaining = sum(file_counts(self.cfg).values())
            if remaining == 0:
                clear_built(self.cfg)
            return {"removedFiles": removed, "remainingFiles": remaining}

        result = self._exclusive(op)
        if result["remainingFiles"]:
            self.request()  # rebuild without the deleted day
        return result

    def clear_all(self) -> dict:
        def op() -> dict:
            removed = remove_all_days(self.cfg)
            clear_built(self.cfg)
            with self._lock:
                self._dirty = False
            return {"removedFiles": removed, "remainingFiles": 0}

        return self._exclusive(op)

    def status(self) -> dict:
        with self._lock:
            state = {"building": self._building, "queued": self._queued, "pending": self._dirty, "lastBuild": self._last}
        current = None
        index = self.cfg.current / "data" / "index.json"
        if index.is_file():
            idx = json.loads(index.read_text())
            per_day: dict[str, int] = {}
            for m in idx.get("matches", []):
                per_day[m["day"]] = per_day.get(m["day"], 0) + 1
            current = {"generatedAt": idx.get("generatedAt"), "days": idx.get("days", []),
                       "stats": idx.get("stats", {}), "matchesPerDay": per_day}
        return {**state, "current": current, "storedFiles": file_counts(self.cfg)}


if __name__ == "__main__":
    if sys.argv[1:] != ["rebuild"]:
        sys.exit("usage: python server/store.py rebuild")
    out = rebuild(Config.from_env())
    print(json.dumps(out, indent=2))
    sys.exit(0 if out["ok"] else 1)
