import type { HeatLayer, Journey, MapConfig } from "./types";
import { worldToPixel } from "./coords";

const HEAT_WIDTH = 512; // px; the canvas is stretched over the minimap when drawn
const CELL = 4; // bin size in heat-canvas px
const RADIUS = 12; // brush radius in heat-canvas px

// position, r, g, b  — blue -> green -> yellow -> red
const STOPS: [number, number, number, number][] = [
  [0, 37, 99, 235],
  [0.35, 34, 197, 94],
  [0.65, 250, 204, 21],
  [1, 239, 68, 68],
];

let lut: Uint8ClampedArray | null = null;

function colorLut(): Uint8ClampedArray {
  if (lut) return lut;
  lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < STOPS.length - 2 && t > STOPS[k + 1][0]) k++;
    const [t0, r0, g0, b0] = STOPS[k];
    const [t1, r1, g1, b1] = STOPS[k + 1];
    const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    lut[i * 3] = r0 + (r1 - r0) * f;
    lut[i * 3 + 1] = g0 + (g1 - g0) * f;
    lut[i * 3 + 2] = b0 + (b1 - b0) * f;
  }
  return lut;
}

/** World points that feed a given heat layer. Traffic uses every position sample, so it measures time spent. */
function* pointsFor(j: Journey, layer: HeatLayer): Generator<[number, number]> {
  if (layer === "traffic") {
    for (const p of j.path) yield [p[1], p[2]];
    return;
  }
  for (const e of j.events) {
    const k = e[1];
    const hit =
      (layer === "kills" && (k === "Kill" || k === "BotKill")) ||
      (layer === "deaths" && (k === "Killed" || k === "BotKilled" || k === "KilledByStorm")) ||
      (layer === "loot" && k === "Loot");
    if (hit) yield [e[2], e[3]];
  }
}

/**
 * Bins the layer's points into cells, paints each cell with a soft radial brush and
 * colourises the accumulated alpha. Counts are log-scaled so one hotspot does not
 * wash out everything else. Returns null when there is nothing to draw.
 */
export function renderHeatmap(cfg: MapConfig, journeys: Journey[], layer: HeatLayer): HTMLCanvasElement | null {
  if (layer === "none") return null;
  const w = HEAT_WIDTH;
  const h = Math.round((HEAT_WIDTH * cfg.height) / cfg.width);
  const cols = Math.ceil(w / CELL);
  const rows = Math.ceil(h / CELL);
  const counts = new Float32Array(cols * rows);
  const sx = w / cfg.width;
  const sy = h / cfg.height;
  let max = 0;
  for (const j of journeys) {
    for (const [x, z] of pointsFor(j, layer)) {
      const [px, py] = worldToPixel(cfg, x, z);
      const cx = Math.floor((px * sx) / CELL);
      const cy = Math.floor((py * sy) / CELL);
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) continue;
      const n = ++counts[cy * cols + cx];
      if (n > max) max = n;
    }
  }
  if (max === 0) return null;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const logMax = Math.log1p(max);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const n = counts[cy * cols + cx];
      if (!n) continue;
      const a = Math.log1p(n) / logMax;
      const x = (cx + 0.5) * CELL;
      const y = (cy + 0.5) * CELL;
      const g = ctx.createRadialGradient(x, y, 0, x, y, RADIUS);
      g.addColorStop(0, `rgba(0,0,0,${a.toFixed(3)})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - RADIUS, y - RADIUS, RADIUS * 2, RADIUS * 2);
    }
  }

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const c = colorLut();
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (!a) continue;
    d[i] = c[a * 3];
    d[i + 1] = c[a * 3 + 1];
    d[i + 2] = c[a * 3 + 2];
    d[i + 3] = Math.min(240, 30 + a);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
