# Three things the tool shows about LILA BLACK

## 1. A typical player's match is almost entirely PvE: they fight bots, not other players

**What caught my eye.** With "Deaths" and "Kills" on and all matches selected, every map is
covered in bot fights, but PvP markers are almost impossible to find.

**Evidence** (measured per human journey, i.e. from each recorded player's point of view):
- Only **3 of 781** human journeys (0.4%) contain a PvP kill, and only **3** a PvP death.
  The same journeys contain **2,193 bot kills**, about 730 for every PvP kill.
- **400 of 781** human journeys (51%) end in a death to a bot. **3** end in a death to another player.
- Bot deaths happen mid-match, not at spawn: the median death to a bot is at 3.5–4.5 min,
  and only 8–19% happen in the first 2 minutes, depending on the map.

**What the data cannot tell us.** The dataset is a sample of journeys, not full matches:
779 of the 780 matches with a human contain exactly one human file, and 744 of 796 matches
contain no bot files at all. The real matches had more players than this. All three PvP
fights have an opponent with no file, and humans kill bots in matches where no bot file
exists. So this shows how often *a player* meets another player, not how many humans a match
holds. The low PvP rate could come from few humans per match, from humans rarely crossing
paths, or both.

**Actionable.** If PvP encounters are meant to be a pillar of an extraction shooter, players
are almost never getting them today.
- *Metrics affected:* PvP encounters per player per match, share of deaths that are PvP,
  time to first human contact, extraction rate.
- *Actions:*
  1. Pull complete match telemetry (every player's journey) for a sample of matches. That tells
     us whether the cause is matchmaking (humans per match) or layout (humans never meet).
  2. If it is layout, use the traffic heatmap to find the busiest routes and put contested loot
     or shared extraction points where those routes meet, so players are drawn together.
  3. Bots cause half of all player deaths. Use the death-zone heatmap to find where bots kill
     the most players and check that bot density there is intended.

**Why a level designer should care.** The death and kill heatmaps today mostly show *bot
placement and bot AI*, not PvP sightlines. Cover, chokepoint and sightline work tuned on this
data is being tuned against bots, so it should be checked against PvP before it ships.

---

## 2. One Ambrose Valley spawn kills 30% of its players within two minutes

**What caught my eye.** Filtering to single Ambrose Valley matches and playing them back, a
lot of the shortest journeys started in the same corner of the map, just south-west of the
centre, and ended with a death to a bot before the match had really begun.

**Evidence** (human journeys on Ambrose Valley; the spawn is the first recorded position,
grouped into 50 × 50 world-unit areas):
- Players start from 7 spawn areas, each used by 71–86 journeys.
- At the spawn around **x −150, z −200**, **21 of 71** players (**30%**) are dead within
  2 minutes. At the other six spawns it is **0–7%** (20 of 483 in total, **4%**): starting
  here makes an early death about **7×** more likely.
- All 21 died to bots, after a median of **88 s**, mostly within about 150 units of the
  spawn on the way north-east toward the middle of the map (median death point around
  x −106, z −88). **10 of them never picked up a single item.**
- It is not one bad day: the pattern shows up on every day of the data (28, 16, 18 and 8
  journeys from this spawn on Feb 10–13).
- Over the whole match the gap narrows (38% survive from this spawn vs 44% elsewhere), so the
  damage is concentrated in the opening two minutes.

**Actionable.**
- *Metrics affected:* early-death rate per spawn (deaths in the first 2 minutes), share of
  players who die before their first pickup, and survival rate per spawn.
- *Actions:* in the tool, pick Ambrose Valley, turn on the *Death zones* heatmap with Paths off,
  and play back a few matches that start in that corner to see where the bots catch players.
  Then check bot spawns and patrol routes along the first stretch out of that spawn, add cover
  or a second exit route, or move the spawn. Track the same early-death rate per spawn after
  the change; it should drop toward the 4% the other spawns already have.

**Why a level designer should care.** Spawns are meant to be fair starting points. When one of
seven gives a player a 30% chance of losing the match in the first two minutes, often before
they have looted anything, that player's match is decided by where the game dropped them,
not by how they played. That is a layout problem, and a cheap one to fix.

---

## 3. Lockdown and Grand Rift lose 3× more players to the storm than Ambrose Valley

**What caught my eye.** With only "Storm deaths" on, Lockdown has as many storm markers
as Ambrose Valley, despite having less than a third of the matches.

**Evidence.**

| Map | Matches with a human | Died to storm | Survived | Median match length |
|---|---|---|---|---|
| Ambrose Valley | 553 | 17 (**3%**) | 43% | 6:03 |
| Grand Rift | 57 | 5 (**9%**) | 47% | 7:03 |
| Lockdown | 170 | 17 (**10%**) | 43% | 7:30 |

Every storm death happens late, between **10:55 and 14:47** into a match, and they are spread
across the map rather than in one corner. Players are not caught early; they run out of
time while trying to reach an exit.

**Actionable.**
- *Metrics affected:* storm death rate, extraction (survival) rate, average match length.
- *Actions:* in playback, follow the storm deaths on Lockdown and check how far each one was
  from an extraction point when the storm reached them. Then either add or move extraction
  points on the side the storm closes last, shorten routes to them, or make the storm's
  timing clearer to players in the late game. Aim to bring Lockdown and Grand Rift toward
  Ambrose Valley's 3%.

**Why a level designer should care.** Lockdown is described as the smaller, close-quarters
map, yet it has the longest matches and the highest storm death rate. Something in the
layout (routes, chokepoints, exit placement) is slowing players down at the end of the match.
