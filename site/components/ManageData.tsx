"use client";

import { useState } from "react";
import { clearAll, deleteDay, waitForBuild, type RemoveResponse, type ServerStatus } from "@/lib/api";
import { formatDay } from "@/lib/format";
import styles from "./UploadPanel.module.css";

interface Props {
  server: ServerStatus | null;
  onServer: (s: ServerStatus) => void;
  /** Locks the dialog (close, tabs) while a delete and its rebuild run. */
  onBusy: (busy: boolean) => void;
  onDataChanged: () => Promise<void>;
}

type Work = { kind: "idle" } | { kind: "working"; label: string } | { kind: "done"; message: string } | { kind: "error"; message: string };

const n = (v: number) => v.toLocaleString("en-US");

export default function ManageData({ server, onServer, onBusy, onDataChanged }: Props) {
  const [confirmDay, setConfirmDay] = useState<string | null>(null);
  const [clearText, setClearText] = useState("");
  const [work, setWork] = useState<Work>({ kind: "idle" });
  const busy = work.kind === "working";

  const days = Object.entries(server?.storedFiles ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const totalFiles = days.reduce((a, [, c]) => a + c, 0);
  const live = server?.current?.matchesPerDay ?? {};
  const blocked = !server?.uploadsEnabled ? "Data changes are not available." : null;

  /** Run a delete, wait for the rebuild it starts, then reload the page data. */
  const run = async (label: string, action: () => Promise<RemoveResponse>, describe: (r: RemoveResponse) => string) => {
    onBusy(true);
    setWork({ kind: "working", label });
    try {
      const res = await action();
      onServer(res);
      let status: ServerStatus = res;
      if (res.building || res.queued) {
        setWork({ kind: "working", label: "Rebuilding the map data without it…" });
        status = await waitForBuild();
        onServer(status);
        if (status.lastBuild && !status.lastBuild.ok) {
          setWork({ kind: "error", message: `Files were removed, but the rebuild failed: ${status.lastBuild.error ?? "unknown error"}` });
          return;
        }
      }
      await onDataChanged();
      setWork({ kind: "done", message: describe(res) });
    } catch (e) {
      setWork({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setConfirmDay(null);
      setClearText("");
      onBusy(false);
    }
  };

  const removeDay = (day: string) =>
    run(
      `Deleting ${formatDay(day)}…`,
      () => deleteDay(day),
      (r) =>
        r.remainingFiles
          ? `Deleted ${formatDay(day)} (${n(r.removedFiles)} files). The map data was rebuilt without it.`
          : `Deleted ${formatDay(day)} (${n(r.removedFiles)} files). That was the last day, so the site now has no data.`,
    );

  const removeAll = () =>
    run(
      "Clearing all data…",
      () => clearAll(),
      (r) => `Cleared all data (${n(r.removedFiles)} files). The site now shows the upload screen.`,
    );

  return (
    <div className={styles.manage}>
      {days.length === 0 ? (
        <p className={styles.muted}>No match files are stored on the server. Upload some in the Upload tab.</p>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Day</th>
              <th>Files</th>
              <th>Live matches</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {days.map(([day, files]) => (
              <tr key={day}>
                <td>
                  {formatDay(day)} <span className={styles.muted}>{day}</span>
                </td>
                <td>{n(files)}</td>
                <td>{live[day] !== undefined ? n(live[day]) : <span className={styles.muted}>not built</span>}</td>
                <td className={styles.actions}>
                  {confirmDay === day ? (
                    <>
                      <button className={styles.danger} onClick={() => removeDay(day)} disabled={busy}>
                        Delete {n(files)} files
                      </button>
                      <button className={styles.link} onClick={() => setConfirmDay(null)} disabled={busy}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button className={styles.subtle} onClick={() => setConfirmDay(day)} disabled={busy || !!blocked}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td>{n(totalFiles)}</td>
              <td>{n(Object.values(live).reduce((a, b) => a + b, 0))}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      )}

      {work.kind === "working" && (
        <div className={styles.progress}>
          <div className={`${styles.bar} ${styles.indeterminate}`}>
            <i />
          </div>
          <span>{work.label}</span>
        </div>
      )}
      {work.kind === "done" && <p className={styles.ok}>{work.message}</p>}
      {work.kind === "error" && <p className={styles.error}>{work.message}</p>}

      {days.length > 0 && (
        <section className={styles.dangerZone}>
          <h3>Clear all data</h3>
          <p className={styles.muted}>
            Deletes all {n(totalFiles)} stored match files and the built map data for everyone. Minimap images stay. This cannot be undone.
          </p>
          <div className={styles.clearRow}>
            <input
              value={clearText}
              onChange={(e) => setClearText(e.target.value)}
              placeholder="Type DELETE to confirm"
              aria-label="Type DELETE to confirm"
              disabled={busy || !!blocked}
              spellCheck={false}
              autoComplete="off"
            />
            <button className={styles.danger} onClick={removeAll} disabled={busy || !!blocked || clearText !== "DELETE"}>
              Clear all data
            </button>
          </div>
        </section>
      )}

      {blocked && <p className={styles.muted}>{blocked}</p>}
    </div>
  );
}
