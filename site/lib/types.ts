export type MapId = "AmbroseValley" | "GrandRift" | "Lockdown";

export type EventName = "Kill" | "Killed" | "BotKill" | "BotKilled" | "KilledByStorm" | "Loot";

export type Outcome = "survived" | "died_bot" | "died_pvp" | "died_storm";

export interface MapConfig {
  id: MapId;
  name: string;
  scale: number;
  originX: number;
  originZ: number;
  image: string;
  /** Pixel size of the image served from public/maps (not the README's 1024). */
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
}

export interface MatchSummary {
  id: string;
  map: MapId;
  day: string;
  /** Unix seconds of the first row in the match. */
  start: number;
  /** Seconds between the first and last row in the match. */
  duration: number;
  humans: number;
  bots: number;
  /** Kills made by humans (players and bots). */
  kills: number;
  /** Human deaths in combat; storm deaths are in `storm`. */
  deaths: number;
  loot: number;
  storm: number;
  /** The human's outcome; "mixed" when the humans in the match ended differently. */
  outcome: Outcome | "bots_only" | "mixed";
}

export interface DataIndex {
  generatedAt: string;
  maps: MapConfig[];
  days: string[];
  matches: MatchSummary[];
  stats: Record<string, unknown>;
}

/** [seconds since match start, world x, world z] */
export type PathPoint = [number, number, number];

/** [seconds since match start, event, world x, world z] */
export type JourneyEvent = [number, EventName, number, number];

/** One player (or bot) in one match: one parquet file. */
export interface Journey {
  match: string;
  user: string;
  bot: boolean;
  day: string;
  outcome: Outcome;
  /** Match-time of the death, or of the last row for survivors. */
  end: number;
  path: PathPoint[];
  events: JourneyEvent[];
}

/** A killer's Kill row paired with a victim's Killed row in the same match. */
export interface KillLink {
  match: string;
  t: number;
  from: string;
  to: string;
  a: [number, number];
  b: [number, number];
}

export interface MapData {
  map: MapId;
  journeys: Journey[];
  links: KillLink[];
}

export type HeatLayer = "none" | "traffic" | "kills" | "deaths" | "loot";

export interface Layers {
  humans: boolean;
  bots: boolean;
  paths: boolean;
  kills: boolean;
  deaths: boolean;
  storm: boolean;
  loot: boolean;
  heat: HeatLayer;
}

export interface TimeState {
  /** "full" draws whole paths; "playback" draws the state at match-time `t`. */
  mode: "full" | "playback";
  t: number;
  playing: boolean;
  speed: number;
  /** Seconds of path drawn behind each head during playback. */
  trail: number;
}
