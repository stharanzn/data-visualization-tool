import type { EventName } from "./types";

/** 383 -> "6:23" */
export function formatTime(seconds: number): string {
  const v = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(v / 60)}:${(v % 60).toString().padStart(2, "0")}`;
}

/** First block of a UUID; bots keep their short numeric id. */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** "2026-02-10" -> "Feb 10" */
export function formatDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export const OUTCOME_LABEL: Record<string, string> = {
  survived: "Survived",
  died_bot: "Killed by bot",
  died_pvp: "Killed by player",
  died_storm: "Storm",
  bots_only: "Bots only",
  mixed: "Mixed",
};

/**
 * Outcome of one journey. A bot's own BotKilled row means the bot was the victim,
 * and the file does not say who killed it, so bots get a neutral label.
 */
export function outcomeLabel(outcome: string, bot: boolean): string {
  if (bot && outcome === "died_bot") return "Killed";
  return OUTCOME_LABEL[outcome] ?? outcome;
}

/**
 * Prefix for files in public/. Set NEXT_PUBLIC_BASE_PATH (e.g. "/lila") when the site is
 * served from a sub-path such as a GitHub Pages project site; next.config.ts uses the same value.
 */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export function asset(path: string): string {
  return `${BASE_PATH}${path}`;
}

/** Event names are written from the file owner's point of view, so the label depends on who owns the journey. */
export function eventLabel(e: EventName, bot: boolean): string {
  switch (e) {
    case "Kill":
      return "Killed a player";
    case "BotKill":
      return bot ? "Bot got a kill" : "Killed a bot";
    case "Killed":
      return "Killed by a player";
    case "BotKilled":
      return bot ? "Bot was killed" : "Killed by a bot";
    case "KilledByStorm":
      return "Died to the storm";
    case "Loot":
      return "Picked up loot";
    default:
      return e;
  }
}
