"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { JourneyEvent, TimeState } from "@/lib/types";
import { formatTime } from "@/lib/format";
import styles from "./Timeline.module.css";

interface Props {
  time: TimeState;
  setTime: Dispatch<SetStateAction<TimeState>>;
  /** Length of the timeline in match seconds. */
  maxT: number;
  /** Events to draw as ticks on the track (only passed for a single match). */
  events: JourneyEvent[];
}

const SPEEDS = [1, 4, 8, 16, 32];
const TRAILS: { value: number; label: string }[] = [
  { value: 15, label: "15 s" },
  { value: 30, label: "30 s" },
  { value: 60, label: "1 min" },
  { value: 180, label: "3 min" },
  { value: Infinity, label: "Whole path" },
];
const TICK_COLOR: Record<string, string> = {
  Kill: "var(--kill)",
  BotKill: "var(--kill)",
  Killed: "var(--death)",
  BotKilled: "var(--death)",
  KilledByStorm: "var(--storm)",
  Loot: "var(--loot)",
};

export default function Timeline({ time, setTime, maxT, events }: Props) {
  // Advance match-time while playing. Speed is read from state so changing it mid-play just works.
  useEffect(() => {
    if (!time.playing) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setTime((p) => {
        const t = p.t + dt * p.speed;
        return t >= maxT ? { ...p, t: maxT, playing: false } : { ...p, t };
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [time.playing, maxT, setTime]);

  const playback = time.mode === "playback";
  const patch = (p: Partial<TimeState>) => setTime((prev) => ({ ...prev, ...p }));
  const togglePlay = () => patch({ mode: "playback", playing: !time.playing, t: time.t >= maxT ? 0 : time.t });

  return (
    <div className={styles.bar}>
      <div className={styles.modes}>
        <button className={playback ? "" : styles.active} onClick={() => patch({ mode: "full", playing: false })}>
          Full paths
        </button>
        <button className={playback ? styles.active : ""} onClick={() => patch({ mode: "playback" })}>
          Playback
        </button>
      </div>

      <button className={styles.play} onClick={togglePlay} disabled={maxT === 0} aria-label={time.playing ? "Pause" : "Play"}>
        {time.playing ? "❚❚" : "▶"}
      </button>

      <div className={styles.track}>
        <div className={styles.ticks} aria-hidden>
          {maxT > 0 &&
            events.map((e, i) => <span key={i} style={{ left: `${(e[0] / maxT) * 100}%`, background: TICK_COLOR[e[1]] }} />)}
        </div>
        <input
          className={styles.range}
          type="range"
          min={0}
          max={maxT}
          step={1}
          value={Math.min(time.t, maxT)}
          disabled={maxT === 0}
          onChange={(e) => patch({ mode: "playback", t: Number(e.target.value), playing: false })}
          aria-label="Match time"
        />
      </div>

      <span className={styles.clock}>
        {formatTime(playback ? time.t : maxT)} / {formatTime(maxT)}
      </span>

      <label className={styles.field}>
        Speed
        <select value={time.speed} onChange={(e) => patch({ speed: Number(e.target.value) })}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </label>

      <label className={styles.field}>
        Trail
        <select value={String(time.trail)} onChange={(e) => patch({ trail: Number(e.target.value) })}>
          {TRAILS.map((t) => (
            <option key={t.label} value={String(t.value)}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
