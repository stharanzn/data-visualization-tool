"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import MapCanvas from "@/components/MapCanvas";
import Sidebar from "@/components/Sidebar";
import Timeline from "@/components/Timeline";
import UploadPanel, { type DataTab } from "@/components/UploadPanel";
import { asset, formatDay, shortId } from "@/lib/format";
import type { DataIndex, JourneyEvent, Layers, MapData, MapId, TimeState } from "@/lib/types";
import styles from "./page.module.css";

const MAP_IDS: MapId[] = ["AmbroseValley", "GrandRift", "Lockdown"];
const DEFAULT_MAP: MapId = "AmbroseValley";
const DEFAULT_LAYERS: Layers = {
  humans: true,
  bots: true,
  paths: true,
  kills: true,
  deaths: true,
  storm: true,
  loot: false,
  heat: "none",
};
const DEFAULT_TIME: TimeState = { mode: "full", t: 0, playing: false, speed: 8, trail: 60 };

// index.json is always revalidated (uploads replace it); map bundles are versioned by index.generatedAt.
class HttpError extends Error {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(`${url} → HTTP ${status}`);
  }
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new HttpError(url, res.status);
  return (await res.json()) as T;
}

function dayRange(days: string[]): string {
  if (!days.length) return "no data";
  if (days.length === 1) return formatDay(days[0]);
  return `${formatDay(days[0])}–${formatDay(days[days.length - 1])}`;
}

export default function Home() {
  const [index, setIndex] = useState<DataIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** No data built yet (fresh server): offer an upload instead of an error. */
  const [noData, setNoData] = useState(false);
  const [mapId, setMapId] = useState<MapId>(DEFAULT_MAP);
  const [day, setDay] = useState("all");
  const [matchId, setMatchId] = useState<string | null>(null);
  const [cache, setCache] = useState<Partial<Record<MapId, MapData>>>({});
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS);
  const [time, setTime] = useState<TimeState>(DEFAULT_TIME);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<DataTab>("upload");

  // Load the index once, then restore map / day / match from the URL so views are shareable.
  useEffect(() => {
    let alive = true;
    getJson<DataIndex>(asset("/data/index.json"))
      .then((idx) => {
        if (!alive) return;
        const q = new URLSearchParams(window.location.search);
        const wantedMatch = q.get("match");
        const found = wantedMatch ? idx.matches.find((m) => m.id === wantedMatch) : undefined;
        const wantedMap = q.get("map") as MapId | null;
        const wantedDay = q.get("day");
        setIndex(idx);
        setMapId(found ? found.map : wantedMap && MAP_IDS.includes(wantedMap) ? wantedMap : DEFAULT_MAP);
        setDay(wantedDay && idx.days.includes(wantedDay) ? wantedDay : "all");
        setMatchId(found ? found.id : null);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof HttpError && e.status === 404) setNoData(true);
        else setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, []);

  // Load one map bundle at a time and keep it in memory.
  useEffect(() => {
    if (!index || cache[mapId]) return;
    let alive = true;
    getJson<MapData>(asset(`/data/maps/${mapId}.json?v=${encodeURIComponent(index.generatedAt)}`))
      .then((d) => alive && setCache((c) => ({ ...c, [mapId]: d })))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [index, mapId, cache]);

  // Reflect the selection in the URL.
  useEffect(() => {
    if (!index) return;
    const q = new URLSearchParams();
    if (mapId !== DEFAULT_MAP) q.set("map", mapId);
    if (day !== "all") q.set("day", day);
    if (matchId) q.set("match", matchId);
    const qs = q.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [index, mapId, day, matchId]);

  /**
   * Reload after an upload or delete: new index, drop cached map bundles, keep the selection where it
   * still exists. A 404 means the data was cleared, so the page switches to the upload screen.
   */
  const reloadData = useCallback(async () => {
    let idx: DataIndex;
    try {
      idx = await getJson<DataIndex>(asset("/data/index.json"));
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
      setCache({});
      setNoData(true);
      return;
    }
    setCache({});
    setNoData(false);
    setError(null);
    setIndex(idx);
    setDay((d) => (d === "all" || idx.days.includes(d) ? d : "all"));
    setMatchId((m) => (m && idx.matches.some((x) => x.id === m) ? m : null));
  }, []);
  const closeUpload = useCallback(() => setUploadOpen(false), []);
  const openPanel = (tab: DataTab) => {
    setPanelTab(tab);
    setUploadOpen(true);
  };

  /** Change the selection and rewind the timeline. */
  const choose = (patch: { map?: MapId; day?: string; match?: string | null }) => {
    if (patch.map !== undefined) {
      setMapId(patch.map);
      setMatchId(null);
    }
    if (patch.day !== undefined) {
      setDay(patch.day);
      setMatchId(null);
    }
    if (patch.match !== undefined) setMatchId(patch.match);
    setTime((t) => ({ ...t, t: 0, playing: false }));
  };

  const cfg = index?.maps.find((m) => m.id === mapId);
  const data = cache[mapId];

  const matches = useMemo(
    () => (index?.matches ?? []).filter((m) => m.map === mapId && (day === "all" || m.day === day)),
    [index, mapId, day],
  );
  const selected = matchId ? (matches.find((m) => m.id === matchId) ?? null) : null;

  const journeys = useMemo(
    () => (data?.journeys ?? []).filter((j) => (day === "all" || j.day === day) && (!matchId || j.match === matchId)),
    [data, day, matchId],
  );
  const links = useMemo(() => (matchId ? (data?.links ?? []).filter((l) => l.match === matchId) : []), [data, matchId]);
  const maxT = selected ? selected.duration : journeys.reduce((m, j) => Math.max(m, j.end), 0);
  const tickEvents = useMemo<JourneyEvent[]>(() => (selected ? journeys.flatMap((j) => j.events) : []), [selected, journeys]);

  const stats = useMemo(() => {
    // humans / bots are unique players, not journeys: one player can appear in many matches.
    const humans = new Set<string>();
    const bots = new Set<string>();
    const s = { humans: 0, bots: 0, kills: 0, deaths: 0, storm: 0, loot: 0 };
    for (const j of journeys) {
      (j.bot ? bots : humans).add(j.user);
      for (const e of j.events) {
        switch (e[1]) {
          case "Kill":
          case "BotKill":
            if (!j.bot) s.kills++;
            break;
          case "Killed":
          case "BotKilled":
            if (!j.bot) s.deaths++;
            break;
          case "KilledByStorm":
            s.storm++;
            break;
          case "Loot":
            s.loot++;
            break;
        }
      }
    }
    s.humans = humans.size;
    s.bots = bots.size;
    return s;
  }, [journeys]);

  // Rendered as the second child of every screen below, so the dialog stays open (and keeps its
  // state) when a delete or upload switches between the map and the "no data" screen.
  const panel = uploadOpen ? <UploadPanel initialTab={panelTab} onClose={closeUpload} onDataChanged={reloadData} /> : null;

  if (noData) {
    return (
      <>
        <div className={styles.center}>
          <h1 className={styles.emptyTitle}>No match data yet</h1>
          <p>Upload a player_data folder, day folders, .nakama-0 files or a .zip to build the maps.</p>
          <p>
            <button className={styles.uploadBtn} onClick={() => openPanel("upload")}>
              Upload data
            </button>
          </p>
        </div>
        {panel}
      </>
    );
  }
  if (error) {
    return (
      <div className={styles.center}>
        <p>Could not load the data bundle.</p>
        <code>{error}</code>
      </div>
    );
  }
  if (!index || !cfg) return <div className={styles.center}>Loading…</div>;

  return (
    <>
      <div className={styles.app}>
        <header className={styles.header}>
          <div className={styles.brand}>
            <h1>LILA BLACK · Player Journeys</h1>
            <p className={styles.tagline}>
              {cfg.name} · {day === "all" ? dayRange(index.days) : formatDay(day)} ·{" "}
              {selected ? `match ${shortId(selected.id)}` : `${matches.length} matches`}
            </p>
          </div>
          <ul className={styles.stats}>
            <li>
              <b>{stats.humans}</b> humans
            </li>
            <li>
              <b>{stats.bots}</b> bots
            </li>
            <li>
              <b>{stats.kills}</b> kills
            </li>
            <li>
              <b>{stats.deaths}</b> deaths
            </li>
            <li>
              <b>{stats.storm}</b> storm
            </li>
            <li>
              <b>{stats.loot}</b> loot
            </li>
          </ul>
          <button className={styles.uploadBtn} onClick={() => openPanel("upload")}>
            Upload / manage data
          </button>
          <button className={styles.filtersBtn} onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersOpen}>
            {filtersOpen ? "Hide filters" : "Filters"}
          </button>
        </header>

        <Sidebar
          index={index}
          mapId={mapId}
          day={day}
          matchId={matchId}
          matches={matches}
          layers={layers}
          open={filtersOpen}
          onMap={(m) => choose({ map: m })}
          onDay={(d) => choose({ day: d })}
          onMatch={(m) => {
            choose({ match: m });
            setFiltersOpen(false);
          }}
          onLayers={setLayers}
        />

        <main className={styles.main}>
          <MapCanvas cfg={cfg} journeys={journeys} links={links} layers={layers} time={time} loading={!data} />
        </main>

        <Timeline time={time} setTime={setTime} maxT={maxT} events={tickEvents} />
      </div>
      {panel}
    </>
  );
}
