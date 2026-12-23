// The Feeds button and its pop-up (docs/ARCHITECTURE.md, "The new look, stage R1"; ui/feeds.ts and
// ui/bottomstrip.ts): one row per feed, made from the engine's `sources` in one place, and the words on the
// button's face. Pure: no page, no bus.
//
// The rows are what the bottom strip's lights were: every camera source together is one row, and so are the
// news sources, the markets, the race calendars, the hazards' sources and the governments' travel advice; every
// other source is a row of its own. Your server's row takes its state from the link's own state. The rows are
// sorted trouble first (rowRank), then in the order the lights always stood in.

import { summariseCameras } from "./camlogic";
import { STRIP_WORDS } from "./fromspacelogic";
import { summariseNews } from "./newslogic";
import type { ServerInfo, SourceStatus } from "./protocol";

export type FeedState = SourceStatus["state"];

/** One row of the Feeds pop-up. `name` is the short word the button's face uses ("Planes"); `label` the row's own. */
export interface FeedRow {
  id: string;
  label: string;
  name: string;
  state: FeedState;
  kind: SourceStatus["kind"];
  /** Why the feed is in trouble, or what it says; null when it says nothing. */
  detail: string | null;
}

/** The engine's link as the Feeds button tells it: no word yet, up, or lost. */
export type FeedLink = "waiting" | "up" | "lost";

/** What the button's face says, and its sign ("lost" uses the error sign). */
export interface FeedsFace {
  words: string;
  state: "live" | "connecting" | "stale" | "error" | "off" | "lost";
}

/** The kinds that share one row each, in the order their lights always stood (after the single sources). */
export const SHARED_KINDS: readonly SourceStatus["kind"][] = ["cameras", "news", "markets", "races", "hazards", "advisories"];

/** The shared rows' names. */
const SHARED_LABELS: Record<string, string> = {
  cameras: "Cameras", news: "News", markets: "Markets", races: "Races", hazards: "Hazards", advisories: "Travel advice",
};

/** A single source's short word: what the source is for ("Ships", "Planes", "Weather"). */
const KIND_WORDS: Partial<Record<SourceStatus["kind"], string>> = {
  ships: "Ships", planes: "Planes", weather: "Weather", maps: "Your server",
};

/** A source that is of a kind but not what the kind's word means: the weather maps beside the weather readout. */
const OWN_WORDS: Record<string, string> = {
  "gfs": "Weather maps", "fake-gfs": "Weather maps", "rainviewer": "Radar", "fake-rainviewer": "Radar",
  // From satellites: each its own word.
  ...STRIP_WORDS,
};

/**
 * Your server's row (kind "maps"): its state from the link's own state, as the engine maps it for the
 * status entry (engine/mapserver.py, status): online is live; not reachable or its allowance used up is an
 * old list (the maps on this PC are drawn meanwhile); a key refused or an app too old to use it is failing.
 */
const SERVER_STATES: Record<ServerInfo["state"], FeedState> = {
  off: "off", checking: "connecting", online: "live", unreachable: "stale", limited: "stale", refused: "error", old: "error",
};

export function serverRowState(source: Pick<SourceStatus, "state" | "server_state">): FeedState {
  return source.server_state ? SERVER_STATES[source.server_state] ?? source.state : source.state;
}

/** Trouble first: failing, then an old list, then connecting, then live, then off. */
export function rowRank(state: FeedState): number {
  return { error: 0, stale: 1, connecting: 2, live: 3, off: 4 }[state] ?? 4;
}

/** The engine's link from the `net:link` message: null (none yet) is "waiting". */
export function linkOf(up: boolean | null): FeedLink {
  if (up === null) return "waiting";
  return up ? "up" : "lost";
}

/** Why the sources of a shared row are in trouble, in their own words; null when none is. */
function quietWords(sources: readonly SourceStatus[]): string | null {
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale");
  if (!quiet.length) return null;
  return `${quiet.map((source) => {
    const why = (source.error || source.detail || "").replace(/\.$/, "");
    return why ? `${source.label}: ${why}` : `${source.label} is not answering`;
  }).join(". ")}.`;
}

/** The rows, sorted trouble first. The one source of the rows: the face and the pop-up both use it. */
export function feedRows(sources: readonly SourceStatus[]): FeedRow[] {
  const single = sources.filter((source) => !SHARED_KINDS.includes(source.kind));
  const wordOf = (one: SourceStatus): string => OWN_WORDS[one.id] ?? KIND_WORDS[one.kind] ?? one.label;
  const rows: FeedRow[] = single.map((source) => {
    // "Ships", or "Ships 1" and "Ships 2" where two sources do the same job.
    const word = wordOf(source);
    const same = single.filter((other) => wordOf(other) === word);
    return {
      id: source.id, label: source.label, name: same.length > 1 ? `${word} ${same.indexOf(source) + 1}` : word,
      state: source.kind === "maps" ? serverRowState(source) : source.state, kind: source.kind,
      detail: source.error || source.detail || null,
    };
  });
  for (const kind of SHARED_KINDS) {
    const mine = sources.filter((source) => source.kind === kind);
    if (!mine.length) continue;
    const state = kind === "cameras" ? summariseCameras(mine).state : summariseNews(mine).state;
    const label = SHARED_LABELS[kind] ?? kind;
    rows.push({ id: kind, label, name: label, state, kind, detail: quietWords(mine.filter((one) => one.state !== "off")) });
  }
  // A stable sort: within a rank, the order the lights always stood in.
  return rows.map((row, at) => ({ row, at }))
    .sort((a, b) => rowRank(a.row.state) - rowRank(b.row.state) || a.at - b.at)
    .map(({ row }) => row);
}

/** "Planes", "Planes, News", "Planes, News, 1 more": two names at most. */
function namesOf(rows: readonly FeedRow[]): string {
  const names = rows.map((row) => row.name);
  return names.length <= 2 ? names.join(", ") : `${names[0]}, ${names[1]}, ${names.length - 2} more`;
}

/** The words and the sign on the Feeds button's face. Only feeds that are on are counted; the cameras are one. */
export function feedsFace(rows: readonly FeedRow[], link: FeedLink): FeedsFace {
  if (link === "lost") return { words: "Engine connection lost", state: "lost" };
  if (link === "waiting") return { words: "Connecting to the engine", state: "connecting" };
  const on = rows.filter((row) => row.state !== "off");
  if (!on.length) return { words: "No feeds on", state: "off" };
  const failing = on.filter((row) => row.state === "error");
  if (failing.length) {
    return { words: `${failing.length} ${failing.length === 1 ? "feed" : "feeds"} failing: ${namesOf(failing)}`, state: "error" };
  }
  const old = on.filter((row) => row.state === "stale");
  if (old.length) {
    const verb = old.length === 1 ? "1 feed shows" : `${old.length} feeds show`;
    return { words: `${verb} an old list: ${namesOf(old)}`, state: "stale" };
  }
  const connecting = on.filter((row) => row.state === "connecting");
  if (connecting.length) return { words: `Connecting: ${connecting.length} of ${on.length}`, state: "connecting" };
  return { words: on.length === 1 ? "The feed is live" : `All ${on.length} feeds live`, state: "live" };
}

/**
 * The face's words when the bottom bar is short of room even with "Latest" hidden (DESIGN.md 9.5): the names go
 * ("3 feeds failing"), never cut with dots. Words without names stay as they are.
 */
export function shortFace(face: FeedsFace): string {
  return face.state === "error" || face.state === "stale" ? face.words.replace(/: .*$/, "") : face.words;
}

/** "Latest" hides where it would get less than this (pixels at the 13 px unit; DESIGN.md 9.5). */
export const LATEST_LEAST = 120;
