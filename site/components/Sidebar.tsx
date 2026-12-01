"use client";

import { useMemo, useState } from "react";
import type { DataIndex, HeatLayer, Layers, MapId, MatchSummary } from "@/lib/types";
import { formatDay, formatTime, OUTCOME_LABEL, shortId } from "@/lib/format";
import styles from "./Sidebar.module.css";

interface Props {
  index: DataIndex;
  mapId: MapId;
  day: string;
  matchId: string | null;
  matches: MatchSummary[];
  layers: Layers;
  open: boolean;
  onMap: (id: MapId) => void;
  onDay: (day: string) => void;
  onMatch: (id: string | null) => void;
  onLayers: (layers: Layers) => void;
}

type ToggleKey = Exclude<keyof Layers, "heat">;

const TOGGLES: { key: ToggleKey; label: string; color?: string }[] = [
  { key: "humans", label: "Humans", color: "var(--human)" },
  { key: "bots", label: "Bots", color: "var(--bot)" },
  { key: "paths", label: "Paths" },
  { key: "kills", label: "Kills", color: "var(--kill)" },
  { key: "deaths", label: "Deaths", color: "var(--death)" },
  { key: "storm", label: "Storm deaths", color: "var(--storm)" },
  { key: "loot", label: "Loot", color: "var(--loot)" },
];

const HEAT_OPTIONS: { value: HeatLayer; label: string }[] = [
  { value: "none", label: "Off" },
  { value: "traffic", label: "Traffic (time spent)" },
  { value: "kills", label: "Kill zones" },
  { value: "deaths", label: "Death zones" },
  { value: "loot", label: "Loot pickups" },
];

export default function Sidebar({ index, mapId, day, matchId, matches, layers, open, onMap, onDay, onMatch, onLayers }: Props) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = q ? matches.filter((m) => m.id.startsWith(q)) : matches;

  // Match counts shown in the dropdowns: per map for the chosen day, per day for the chosen map.
  const counts = useMemo(() => {
    const perMap: Record<string, number> = {};
    const perDay: Record<string, number> = {};
    let mapTotal = 0;
    for (const m of index.matches) {
      if (day === "all" || m.day === day) perMap[m.map] = (perMap[m.map] ?? 0) + 1;
      if (m.map === mapId) {
        perDay[m.day] = (perDay[m.day] ?? 0) + 1;
        mapTotal++;
      }
    }
    return { perMap, perDay, mapTotal };
  }, [index.matches, mapId, day]);

  const toggle = (key: ToggleKey, value: boolean) => {
    const next: Layers = { ...layers };
    next[key] = value;
    onLayers(next);
  };

  return (
    <aside className={`${styles.sidebar} ${open ? styles.open : ""}`}>
      <section className={`${styles.section} ${styles.pickers}`}>
        <label className={styles.picker}>
          <span className={styles.h}>Map</span>
          <select className={styles.select} value={mapId} onChange={(e) => onMap(e.target.value as MapId)}>
            {index.maps.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({counts.perMap[m.id] ?? 0})
              </option>
            ))}
          </select>
        </label>
        <label className={styles.picker}>
          <span className={styles.h}>Day</span>
          <select className={styles.select} value={day} onChange={(e) => onDay(e.target.value)}>
            <option value="all">All days ({counts.mapTotal})</option>
            {index.days.map((d) => (
              <option key={d} value={d}>
                {formatDay(d)} ({counts.perDay[d] ?? 0})
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className={styles.section}>
        <h2 className={styles.h}>Layers</h2>
        <div className={styles.toggles}>
          {TOGGLES.map((t) => (
            <label key={t.key} className={styles.toggle}>
              <input type="checkbox" checked={layers[t.key]} onChange={(e) => toggle(t.key, e.target.checked)} />
              {t.color && <span className={styles.dot} style={{ background: t.color }} />}
              {t.label}
            </label>
          ))}
        </div>
        <label className={styles.heat}>
          Heatmap
          <select className={styles.select} value={layers.heat} onChange={(e) => onLayers({ ...layers, heat: e.target.value as HeatLayer })}>
            {HEAT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className={`${styles.section} ${styles.matches}`}>
        <h2 className={styles.h}>
          Matches <span className={styles.count}>{list.length}</span>
        </h2>
        <input
          className={styles.search}
          placeholder="Filter by match id…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
        />
        <ul className={styles.list}>
          <li>
            <button className={`${styles.match} ${matchId === null ? styles.active : ""}`} onClick={() => onMatch(null)}>
              <div className={styles.row}>
                <strong>All matches</strong>
              </div>
              <div className={styles.row}>
                <span>Every journey in the current map and day filter</span>
              </div>
            </button>
          </li>
          {list.map((m) => (
            <li key={m.id}>
              <button className={`${styles.match} ${m.id === matchId ? styles.active : ""}`} onClick={() => onMatch(m.id)}>
                <div className={styles.row}>
                  <strong className={styles.mono}>{shortId(m.id)}</strong>
                  <span>
                    {formatDay(m.day)} · {formatTime(m.duration)}
                  </span>
                </div>
                <div className={styles.row}>
                  <span>
                    {m.humans} human{m.humans === 1 ? "" : "s"} · {m.bots} bot{m.bots === 1 ? "" : "s"}
                  </span>
                  <span className={`${styles.badge} ${styles[m.outcome] ?? ""}`}>{OUTCOME_LABEL[m.outcome] ?? m.outcome}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
