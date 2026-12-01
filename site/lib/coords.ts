import type { MapConfig } from "./types";

/**
 * World -> minimap mapping, straight from the data README:
 *
 *   u = (x - originX) / scale        v = (z - originZ) / scale
 *   px = u * imageWidth              py = (1 - v) * imageHeight
 *
 * v is flipped because the image origin is top-left while world z grows "up".
 * The README assumes a 1024px image; we multiply by the real image size instead,
 * which also keeps Grand Rift's non-square 2160x2158 source at the right aspect.
 * `y` (elevation) is never used for plotting.
 */
export function worldToPixel(cfg: MapConfig, x: number, z: number): [number, number] {
  const u = (x - cfg.originX) / cfg.scale;
  const v = (z - cfg.originZ) / cfg.scale;
  return [u * cfg.width, (1 - v) * cfg.height];
}

export function pixelToWorld(cfg: MapConfig, px: number, py: number): [number, number] {
  const u = px / cfg.width;
  const v = 1 - py / cfg.height;
  return [u * cfg.scale + cfg.originX, v * cfg.scale + cfg.originZ];
}
