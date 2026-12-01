"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getStatus, uploadBatch, waitForBuild, type ServerStatus, type UploadItem, type UploadResult } from "@/lib/api";
import { formatDay } from "@/lib/format";
import ManageData from "./ManageData";
import styles from "./UploadPanel.module.css";

export type DataTab = "upload" | "manage";

interface Props {
  initialTab?: DataTab;
  onClose: () => void;
  /** Called after a successful rebuild so the page reloads the data. */
  onDataChanged: () => Promise<void>;
}

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; sentFiles: number; totalFiles: number; loaded: number; total: number }
  | { kind: "building" }
  | { kind: "done"; results: UploadResult[]; build: ServerStatus["lastBuild"] | null; rebuilt: boolean }
  | { kind: "error"; message: string; results: UploadResult[] };

const MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december";
const DAY_DIR = new RegExp(`(?:^|/)(${MONTHS})_(\\d{1,2})/`, "i");
const BATCH_FILES = 200;
const BATCH_BYTES = 40 * 1024 * 1024;

function kindOf(path: string): "zip" | "dated" | "loose" | "ignored" {
  const name = path.split("/").pop() ?? path;
  if (name.toLowerCase().endsWith(".zip")) return "zip";
  if (!name.endsWith(".nakama-0") || name.startsWith(".")) return "ignored";
  return DAY_DIR.test(path) ? "dated" : "loose";
}

/** Group uploads into requests of at most BATCH_FILES files / BATCH_BYTES bytes; a zip always goes alone. */
function batches(items: UploadItem[]): UploadItem[][] {
  const out: UploadItem[][] = [];
  let cur: UploadItem[] = [];
  let bytes = 0;
  for (const it of items) {
    const isZip = kindOf(it.path) === "zip";
    if (cur.length && (isZip || cur.length >= BATCH_FILES || bytes + it.file.size > BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(it);
    bytes += it.file.size;
    if (isZip) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Files from a drop, walking dropped folders so their Month_DD names reach the server. */
async function filesFromDrop(dt: DataTransfer): Promise<UploadItem[]> {
  // Entries must be taken synchronously: the DataTransfer is emptied once the handler yields.
  const entries = Array.from(dt.items)
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return Array.from(dt.files).map((file) => ({ file, path: file.name }));

  const out: UploadItem[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, path: `${prefix}${entry.name}` });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        // readEntries returns at most ~100 entries per call; keep reading until it is empty.
        const chunk = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!chunk.length) break;
        for (const e of chunk) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

const n = (v: number) => v.toLocaleString("en-US");
const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export default function UploadPanel({ initialTab = "upload", onClose, onDataChanged }: Props) {
  const [tab, setTab] = useState<DataTab>(initialTab);
  const [manageBusy, setManageBusy] = useState(false);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [day, setDay] = useState("");
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const folderRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const busy = phase.kind === "uploading" || phase.kind === "building" || manageBusy;

  useEffect(() => {
    getStatus()
      .then(setServer)
      .catch(() => setServerError("This copy of the tool has no upload server. Uploads work on the self-hosted (VM) deployment."));
  }, []);

  // React has no typed prop for folder pickers.
  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const add = useCallback((more: UploadItem[]) => {
    setPhase({ kind: "idle" });
    setItems((prev) => {
      const seen = new Set(prev.map((i) => i.path));
      return [...prev, ...more.filter((i) => !seen.has(i.path) && seen.add(i.path))];
    });
  }, []);

  const summary = useMemo(() => {
    const s = { zip: 0, dated: 0, loose: 0, ignored: 0, bytes: 0, days: new Set<string>() };
    for (const it of items) {
      const k = kindOf(it.path);
      s[k]++;
      if (k !== "ignored") s.bytes += it.file.size;
      const m = k === "dated" ? DAY_DIR.exec(it.path) : null;
      if (m) s.days.add(`${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${Number(m[2])}`);
    }
    return s;
  }, [items]);

  const sendable = useMemo(() => items.filter((i) => kindOf(i.path) !== "ignored"), [items]);
  const needsDay = summary.loose > 0 || summary.zip > 0;
  const blocked = !server?.uploadsEnabled
    ? "Uploads are not available."
    : !sendable.length
      ? "Add .nakama-0 files, a folder or a .zip."
      : summary.loose > 0 && !day
        ? "Pick a day for the files that are not in a Month_DD folder."
        : null;

  const start = async () => {
    if (blocked || busy) return;
    const results: UploadResult[] = [];
    try {
      const groups = batches(sendable);
      const totalBytes = sendable.reduce((a, i) => a + i.file.size, 0);
      let doneBytes = 0;
      let sentFiles = 0;
      let last: ServerStatus | null = null;
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        setPhase({ kind: "uploading", sentFiles, totalFiles: sendable.length, loaded: doneBytes, total: totalBytes });
        const res = await uploadBatch(group, {
          day: day || null,
          build: g === groups.length - 1,
          onProgress: (loaded) =>
            setPhase({ kind: "uploading", sentFiles, totalFiles: sendable.length, loaded: doneBytes + loaded, total: totalBytes }),
        });
        results.push(...res.results);
        doneBytes += group.reduce((a, i) => a + i.file.size, 0);
        sentFiles += group.length;
        last = res;
      }

      let rebuilt = false;
      if (last && (last.building || last.queued)) {
        setPhase({ kind: "building" });
        last = await waitForBuild();
        rebuilt = true;
      }
      setServer(last);
      if (rebuilt && last?.lastBuild?.ok) await onDataChanged();
      setPhase({ kind: "done", results, build: rebuilt ? (last?.lastBuild ?? null) : null, rebuilt });
      if (rebuilt && last?.lastBuild?.ok) setItems([]);
    } catch (e) {
      const message = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      setPhase({ kind: "error", message, results });
    }
  };

  const counts = (rs: UploadResult[]) => ({
    added: rs.filter((r) => r.status === "added").length,
    replaced: rs.filter((r) => r.status === "replaced").length,
    skipped: rs.filter((r) => r.status === "skipped"),
  });

  const storedTotal = server ? Object.values(server.storedFiles).reduce((a, b) => a + b, 0) : 0;
  const yearMin = server ? `${server.year}-01-01` : undefined;
  const yearMax = server ? `${server.year}-12-31` : undefined;
  const results = phase.kind === "done" || phase.kind === "error" ? phase.results : [];
  const c = counts(results);

  return (
    <div className={styles.backdrop} onClick={() => !busy && onClose()}>
      <div className={styles.panel} role="dialog" aria-modal="true" aria-labelledby="upload-title" onClick={(e) => e.stopPropagation()}>
        <header className={styles.head}>
          <h2 id="upload-title">Match data</h2>
          <button className={styles.close} onClick={onClose} disabled={busy} aria-label="Close">
            ×
          </button>
        </header>

        <div className={styles.tabs} role="tablist">
          {(
            [
              ["upload", "Upload"],
              ["manage", "Stored data"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? styles.tabActive : ""}
              onClick={() => setTab(key)}
              disabled={busy}
            >
              {label}
            </button>
          ))}
        </div>

        <div className={styles.body}>
          <p className={styles.server}>
            {serverError ??
              (server
                ? `On the server: ${n(storedTotal)} files across ${Object.keys(server.storedFiles).length} days` +
                  (server.current?.generatedAt ? ` · data built ${server.current.generatedAt.replace("T", " ").replace("Z", " UTC")}` : "")
                : "Checking the upload server…")}
          </p>

          {server && !server.uploadsEnabled && <p className={styles.warn}>Uploads are turned off on this server.</p>}

          {tab === "manage" && <ManageData server={server} onServer={setServer} onBusy={setManageBusy} onDataChanged={onDataChanged} />}

          {tab === "upload" && (
            <>
              <div
                className={`${styles.drop} ${dragging ? styles.dragging : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  if (!busy) filesFromDrop(e.dataTransfer).then(add);
                }}
              >
                <p>
                  Drop a <b>player_data</b> folder, day folders, <b>.nakama-0</b> files or a <b>.zip</b>
                </p>
                <p className={styles.hint}>
                  Files keep their day from their Month_DD folder (e.g. February_10). Existing files with the same name are replaced.
                </p>
                <div className={styles.pick}>
                  <button onClick={() => folderRef.current?.click()} disabled={busy}>
                    Choose folder
                  </button>
                  <button onClick={() => filesRef.current?.click()} disabled={busy}>
                    Choose files
                  </button>
                </div>
                <input
                  ref={folderRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    add(Array.from(e.target.files ?? []).map((file) => ({ file, path: file.webkitRelativePath || file.name })));
                    e.target.value = "";
                  }}
                />
                <input
                  ref={filesRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    add(Array.from(e.target.files ?? []).map((file) => ({ file, path: file.name })));
                    e.target.value = "";
                  }}
                />
              </div>

              {items.length > 0 && (
                <div className={styles.summary}>
                  <ul>
                    {summary.dated > 0 && (
                      <li>
                        <b>{n(summary.dated)}</b> files in {summary.days.size} day folder{summary.days.size === 1 ? "" : "s"} (
                        {[...summary.days].join(", ")})
                      </li>
                    )}
                    {summary.zip > 0 && (
                      <li>
                        <b>{summary.zip}</b> zip file{summary.zip === 1 ? "" : "s"}
                      </li>
                    )}
                    {summary.loose > 0 && (
                      <li>
                        <b>{n(summary.loose)}</b> files without a day folder
                      </li>
                    )}
                    {summary.ignored > 0 && (
                      <li className={styles.muted}>{n(summary.ignored)} other files will be ignored (README, minimaps…)</li>
                    )}
                    <li className={styles.muted}>{mb(summary.bytes)} to upload</li>
                  </ul>
                  <button className={styles.link} onClick={() => setItems([])} disabled={busy}>
                    Clear
                  </button>
                </div>
              )}

              {needsDay && (
                <label className={styles.field}>
                  <span>
                    Day for files without a day folder{summary.loose === 0 ? " (optional, used for loose files inside the zip)" : ""}
                  </span>
                  <input type="date" value={day} min={yearMin} max={yearMax} onChange={(e) => setDay(e.target.value)} disabled={busy} />
                </label>
              )}

              {phase.kind === "uploading" && (
                <div className={styles.progress}>
                  <div className={styles.bar}>
                    <i style={{ width: `${phase.total ? (phase.loaded / phase.total) * 100 : 0}%` }} />
                  </div>
                  <span>
                    Uploading… {n(phase.sentFiles)} / {n(phase.totalFiles)} files sent
                  </span>
                </div>
              )}
              {phase.kind === "building" && (
                <div className={styles.progress}>
                  <div className={`${styles.bar} ${styles.indeterminate}`}>
                    <i />
                  </div>
                  <span>Files saved. Rebuilding the map data…</span>
                </div>
              )}

              {phase.kind === "error" && <p className={styles.error}>{phase.message}</p>}

              {phase.kind === "done" && (
                <div className={phase.build && !phase.build.ok ? styles.error : styles.ok}>
                  {phase.build?.ok && (
                    <p>Data rebuilt in {phase.build.seconds ?? "?"} s and reloaded. The new data is live for everyone.</p>
                  )}
                  {phase.build && !phase.build.ok && (
                    <>
                      <p>The files were saved, but the rebuild failed. The previous data is still live.</p>
                      <pre>{phase.build.error}</pre>
                    </>
                  )}
                  {!phase.rebuilt && <p>No new files were stored, so the data was not rebuilt.</p>}
                </div>
              )}

              {results.length > 0 && (
                <div className={styles.results}>
                  <p>
                    <b>{n(c.added)}</b> added · <b>{n(c.replaced)}</b> replaced · <b>{n(c.skipped.length)}</b> skipped
                  </p>
                  {c.skipped.length > 0 && (
                    <details open={c.skipped.length <= 10}>
                      <summary>Skipped files</summary>
                      <ul>
                        {c.skipped.slice(0, 200).map((r, i) => (
                          <li key={i}>
                            <code>{r.name}</code> — {r.reason}
                          </li>
                        ))}
                        {c.skipped.length > 200 && <li>…and {n(c.skipped.length - 200)} more</li>}
                      </ul>
                    </details>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {tab === "upload" && (
          <footer className={styles.foot}>
            <span className={styles.muted}>
              {blocked ?? (server?.current?.days.length ? `Current data: ${server.current.days.map(formatDay).join(", ")}` : "")}
            </span>
            <button className={styles.primary} onClick={start} disabled={!!blocked || busy}>
              {busy ? "Working…" : `Upload ${n(sendable.length)} file${sendable.length === 1 ? "" : "s"}`}
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}
