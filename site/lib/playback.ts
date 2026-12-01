import type { Journey } from "./types";

/** Positions normally arrive every 5 s. A wider gap is a data hole, not movement. */
export const GAP_S = 30;

/** Index of the last path point at or before t, or -1. */
function lastIndexAtOrBefore(j: Journey, t: number): number {
  const path = j.path;
  if (path.length === 0 || t < path[0][0]) return -1;
  let lo = 0;
  let hi = path.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (path[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Where was this journey at match-time t?
 * null when it has not started, has ended (death / extraction / last sample) or sits in a data gap.
 */
export function positionAt(j: Journey, t: number): [number, number] | null {
  if (t > j.end) return null;
  const i = lastIndexAtOrBefore(j, t);
  if (i < 0) return null;
  const a = j.path[i];
  if (i === j.path.length - 1) return t - a[0] <= GAP_S ? [a[1], a[2]] : null;
  const b = j.path[i + 1];
  const span = b[0] - a[0];
  if (span > GAP_S) return t - a[0] <= GAP_S ? [a[1], a[2]] : null;
  const f = span === 0 ? 0 : (t - a[0]) / span;
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
