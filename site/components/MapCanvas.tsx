"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Journey, JourneyEvent, KillLink, Layers, MapConfig, TimeState } from "@/lib/types";
import { pixelToWorld, worldToPixel } from "@/lib/coords";
import { GAP_S, positionAt } from "@/lib/playback";
import { renderHeatmap } from "@/lib/heatmap";
import { asset, eventLabel, formatTime, outcomeLabel, shortId } from "@/lib/format";
import styles from "./MapCanvas.module.css";

export const COLORS = {
  human: "#4cc9f0",
  bot: "#ff8c42",
  kill: "#7cfc00",
  death: "#ff4d4f",
  storm: "#c77dff",
  loot: "#ffd166",
};

const MIN_ZOOM = 1;
const MAX_ZOOM = 16;
const MANY = 40; // above this many journeys: translucent paths, no spawn rings
const HIT_RADIUS = 9; // screen px

interface Props {
  cfg: MapConfig;
  journeys: Journey[];
  links: KillLink[];
  layers: Layers;
  time: TimeState;
  loading: boolean;
}

interface View {
  zoom: number;
  tx: number;
  ty: number;
}

interface Hit {
  ix: number; // image px
  iy: number;
  sx: number; // screen px
  sy: number;
  lines: string[];
}

interface LoadedImage {
  id: string;
  el: HTMLImageElement;
}

function eventVisible(e: JourneyEvent, layers: Layers): boolean {
  switch (e[1]) {
    case "Loot":
      return layers.loot;
    case "Kill":
    case "BotKill":
      return layers.kills;
    case "Killed":
    case "BotKilled":
      return layers.deaths;
    case "KilledByStorm":
      return layers.storm;
    default:
      return false;
  }
}

function drawMarker(ctx: CanvasRenderingContext2D, kind: JourneyEvent[1], x: number, y: number, r: number): void {
  switch (kind) {
    case "Loot":
      ctx.fillStyle = COLORS.loot;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
      ctx.fill();
      break;
    case "Kill":
    case "BotKill":
      ctx.fillStyle = COLORS.kill;
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y + r * 0.8);
      ctx.lineTo(x - r, y + r * 0.8);
      ctx.closePath();
      ctx.fill();
      break;
    case "Killed":
    case "BotKilled":
      ctx.strokeStyle = COLORS.death;
      ctx.lineWidth = r * 0.45;
      ctx.beginPath();
      ctx.moveTo(x - r, y - r);
      ctx.lineTo(x + r, y + r);
      ctx.moveTo(x + r, y - r);
      ctx.lineTo(x - r, y + r);
      ctx.stroke();
      break;
    case "KilledByStorm":
      ctx.fillStyle = COLORS.storm;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = r * 0.25;
      ctx.beginPath();
      ctx.moveTo(x, y - r * 1.3);
      ctx.lineTo(x + r * 1.3, y);
      ctx.lineTo(x, y + r * 1.3);
      ctx.lineTo(x - r * 1.3, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
  }
}

/** Strokes the part of a path inside [from, to], breaking the line across data gaps. */
function strokePath(
  ctx: CanvasRenderingContext2D,
  cfg: MapConfig,
  j: Journey,
  from: number,
  to: number,
  head: [number, number] | null,
): void {
  ctx.beginPath();
  let open = false;
  let prevT = -Infinity;
  for (const [t, x, z] of j.path) {
    if (t > to) break;
    if (t < from) {
      prevT = t;
      continue;
    }
    const [px, py] = worldToPixel(cfg, x, z);
    if (!open || t - prevT > GAP_S) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
    open = true;
    prevT = t;
  }
  if (head && open) {
    const [hx, hy] = worldToPixel(cfg, head[0], head[1]);
    ctx.lineTo(hx, hy);
  }
  if (open) ctx.stroke();
}

export default function MapCanvas({ cfg, journeys, links, layers, time, loading }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ zoom: 1, tx: 0, ty: 0 });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const heatRef = useRef<{ journeys: Journey[] | null; layer: string; canvas: HTMLCanvasElement | null }>({
    journeys: null,
    layer: "",
    canvas: null,
  });
  const drawRef = useRef<() => void>(() => {});
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hit, setHit] = useState<Hit | null>(null);
  const [cursor, setCursor] = useState<[number, number] | null>(null);

  const img = loaded?.id === cfg.id ? loaded.el : null;
  const visible = useMemo(
    () => journeys.filter((j) => (j.bot ? layers.bots : layers.humans)),
    [journeys, layers.bots, layers.humans],
  );

  // Load the minimap for the current map and reset the view.
  useEffect(() => {
    const el = new Image();
    el.onload = () => setLoaded({ id: cfg.id, el });
    el.src = asset(cfg.image);
    viewRef.current = { zoom: 1, tx: 0, ty: 0 };
    return () => {
      el.onload = null;
    };
  }, [cfg]);

  // Track the container size so the canvas backing store matches it.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // "Contain" fit of the image inside the canvas at zoom 1.
  const fit = useMemo(() => {
    const s0 = size.w && size.h ? Math.min(size.w / cfg.width, size.h / cfg.height) : 1;
    return { s0, ox: (size.w - cfg.width * s0) / 2, oy: (size.h - cfg.height * s0) / 2 };
  }, [size, cfg]);

  const toImage = useCallback(
    (sx: number, sy: number): [number, number] => {
      const v = viewRef.current;
      const s = fit.s0 * v.zoom;
      return [(sx - fit.ox - v.tx) / s, (sy - fit.oy - v.ty) / s];
    },
    [fit],
  );

  // Keep at least a sliver of the map on screen.
  const clampPan = useCallback(() => {
    const v = viewRef.current;
    const s = fit.s0 * v.zoom;
    const margin = 80;
    const w = cfg.width * s;
    const h = cfg.height * s;
    v.tx = Math.min(Math.max(v.tx, margin - w - fit.ox), size.w - margin - fit.ox);
    v.ty = Math.min(Math.max(v.ty, margin - h - fit.oy), size.h - margin - fit.oy);
  }, [fit, cfg, size]);

  const zoomAt = useCallback(
    (sx: number, sy: number, factor: number) => {
      const v = viewRef.current;
      const [ix, iy] = toImage(sx, sy);
      const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const ns = fit.s0 * nz;
      v.zoom = nz;
      v.tx = sx - fit.ox - ix * ns;
      v.ty = sy - fit.oy - iy * ns;
      if (nz === MIN_ZOOM) {
        v.tx = 0;
        v.ty = 0;
      }
      clampPan();
      drawRef.current();
    },
    [toImage, fit, clampPan],
  );

  const resetView = useCallback(() => {
    viewRef.current = { zoom: 1, tx: 0, ty: 0 };
    drawRef.current();
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(size.w * dpr);
    const ch = Math.round(size.h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const v = viewRef.current;
    const s = fit.s0 * v.zoom;
    const px = 1 / s; // one screen pixel, in image units
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (fit.ox + v.tx), dpr * (fit.oy + v.ty));

    if (img) ctx.drawImage(img, 0, 0, cfg.width, cfg.height);
    else {
      ctx.fillStyle = "#161a22";
      ctx.fillRect(0, 0, cfg.width, cfg.height);
    }

    // Heatmap, cached until the journey set or the layer changes.
    if (layers.heat !== "none") {
      const h = heatRef.current;
      if (h.journeys !== visible || h.layer !== layers.heat) {
        h.journeys = visible;
        h.layer = layers.heat;
        h.canvas = renderHeatmap(cfg, visible, layers.heat);
      }
      if (h.canvas) {
        ctx.globalAlpha = 0.8;
        ctx.drawImage(h.canvas, 0, 0, cfg.width, cfg.height);
        ctx.globalAlpha = 1;
      }
    }

    const playback = time.mode === "playback";
    const many = visible.length > MANY;

    if (layers.paths) {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const j of visible) {
        ctx.strokeStyle = j.bot ? COLORS.bot : COLORS.human;
        ctx.lineWidth = (j.bot ? 1.2 : 1.6) * px;
        ctx.globalAlpha = many ? 0.3 : 0.85;
        ctx.setLineDash(j.bot ? [5 * px, 4 * px] : []);
        if (!playback) strokePath(ctx, cfg, j, 0, Infinity, null);
        else {
          const head = positionAt(j, time.t);
          if (head) strokePath(ctx, cfg, j, time.t - time.trail, time.t, head);
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      if (!playback && !many) {
        for (const j of visible) {
          if (!j.path.length) continue;
          const [x, y] = worldToPixel(cfg, j.path[0][1], j.path[0][2]);
          ctx.beginPath();
          ctx.arc(x, y, 4 * px, 0, Math.PI * 2);
          ctx.strokeStyle = j.bot ? COLORS.bot : COLORS.human;
          ctx.lineWidth = 1.5 * px;
          ctx.stroke();
        }
      }
    }

    // Killer -> victim lines for fights where both files exist.
    if (layers.kills || layers.deaths) {
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      ctx.lineWidth = 1 * px;
      ctx.setLineDash([3 * px, 3 * px]);
      for (const l of links) {
        if (playback && (l.t > time.t || time.t - l.t > 10)) continue;
        const [ax, ay] = worldToPixel(cfg, l.a[0], l.a[1]);
        const [bx, by] = worldToPixel(cfg, l.b[0], l.b[1]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    const r = (many ? 3 : 4.5) * px; // smaller markers when hundreds of journeys overlap
    ctx.globalAlpha = 0.95;
    for (const j of visible) {
      for (const e of j.events) {
        if (!eventVisible(e, layers) || (playback && e[0] > time.t)) continue;
        const [x, y] = worldToPixel(cfg, e[2], e[3]);
        drawMarker(ctx, e[1], x, y, r);
      }
    }
    ctx.globalAlpha = 1;

    if (playback) {
      for (const j of visible) {
        const p = positionAt(j, time.t);
        if (!p) continue;
        const [x, y] = worldToPixel(cfg, p[0], p[1]);
        ctx.beginPath();
        ctx.arc(x, y, (j.bot ? 3.5 : 4.5) * px, 0, Math.PI * 2);
        ctx.fillStyle = j.bot ? COLORS.bot : COLORS.human;
        ctx.fill();
        ctx.lineWidth = 1.5 * px;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
      }
    }

    if (hit) {
      ctx.beginPath();
      ctx.arc(hit.ix, hit.iy, 9 * px, 0, Math.PI * 2);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5 * px;
      ctx.stroke();
    }
  }, [cfg, img, size, fit, visible, links, layers, time, hit]);

  useEffect(() => {
    drawRef.current = draw;
    draw();
  }, [draw]);

  // Wheel zoom needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  /** Nearest visible marker (or playback head) within HIT_RADIUS screen px. */
  const findHit = useCallback(
    (ix: number, iy: number, sx: number, sy: number): Hit | null => {
      const s = fit.s0 * viewRef.current.zoom;
      const rad = HIT_RADIUS / s;
      let best: Hit | null = null;
      let bestD = rad * rad;
      const playback = time.mode === "playback";
      const consider = (x: number, y: number, lines: string[]) => {
        const d = (x - ix) ** 2 + (y - iy) ** 2;
        if (d < bestD) {
          bestD = d;
          best = { ix: x, iy: y, sx: sx + (x - ix) * s, sy: sy + (y - iy) * s, lines };
        }
      };
      for (const j of visible) {
        const who = `${j.bot ? "Bot" : "Player"} ${shortId(j.user)}`;
        for (const e of j.events) {
          if (!eventVisible(e, layers) || (playback && e[0] > time.t)) continue;
          const [x, y] = worldToPixel(cfg, e[2], e[3]);
          consider(x, y, [eventLabel(e[1], j.bot), who, `${formatTime(e[0])} into match · x ${e[2].toFixed(0)}, z ${e[3].toFixed(0)}`]);
        }
        if (playback) {
          const p = positionAt(j, time.t);
          if (p) {
            const [x, y] = worldToPixel(cfg, p[0], p[1]);
            consider(x, y, [who, `${outcomeLabel(j.outcome, j.bot)} at ${formatTime(j.end)}`, `x ${p[0].toFixed(0)}, z ${p[1].toFixed(0)}`]);
          }
        }
      }
      return best;
    },
    [cfg, fit, visible, layers, time],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY };
    setHit(null);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      const v = viewRef.current;
      v.tx += e.clientX - dragRef.current.x;
      v.ty += e.clientY - dragRef.current.y;
      dragRef.current = { x: e.clientX, y: e.clientY };
      clampPan();
      drawRef.current();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [ix, iy] = toImage(sx, sy);
    const inside = ix >= 0 && iy >= 0 && ix <= cfg.width && iy <= cfg.height;
    setCursor(inside ? pixelToWorld(cfg, ix, iy) : null);
    const next = findHit(ix, iy, sx, sy);
    setHit((prev) => (prev && next && prev.ix === next.ix && prev.iy === next.iy && prev.lines[1] === next.lines[1] ? prev : next));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onPointerLeave = () => {
    setCursor(null);
    setHit(null);
  };

  return (
    <div ref={wrapRef} className={styles.wrap}>
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onDoubleClick={resetView}
      />

      <div className={styles.zoom}>
        <button onClick={() => zoomAt(size.w / 2, size.h / 2, 1.5)} aria-label="Zoom in">
          +
        </button>
        <button onClick={() => zoomAt(size.w / 2, size.h / 2, 1 / 1.5)} aria-label="Zoom out">
          −
        </button>
        <button onClick={resetView} aria-label="Reset view">
          ⟲
        </button>
      </div>

      <div className={styles.legend}>
        <span>
          <i style={{ color: COLORS.human }}>━</i>Human path
        </span>
        <span>
          <i style={{ color: COLORS.bot }}>╌</i>Bot path
        </span>
        <span>
          <i style={{ color: COLORS.kill }}>▲</i>Kill
        </span>
        <span>
          <i style={{ color: COLORS.death }}>✕</i>Death
        </span>
        <span>
          <i style={{ color: COLORS.storm }}>◆</i>Storm death
        </span>
        <span>
          <i style={{ color: COLORS.loot }}>●</i>Loot
        </span>
      </div>

      {cursor && (
        <div className={styles.readout}>
          x {cursor[0].toFixed(1)} · z {cursor[1].toFixed(1)}
        </div>
      )}

      {hit && (
        <div className={styles.tooltip} style={{ left: hit.sx, top: hit.sy }}>
          {hit.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}

      {loading && <div className={styles.overlay}>Loading {cfg.name}…</div>}
      {!loading && journeys.length === 0 && <div className={styles.overlay}>No journeys match the current filters.</div>}
    </div>
  );
}
