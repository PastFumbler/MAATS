// The plain rules of hazard and news groups (docs/ARCHITECTURE.md, "Hazards
// and news close together: groups"): which hazard symbols, news circles and
// sinking markers lie too close on screen to be told apart, which of them is
// drawn for the group, and the words of its ring menu. The gathering itself
// is the cameras' (camgrouplogic.ts, gatherNear): the same radius, the same
// rule. No map, no page: tested by markergrouplogic.test.ts.
//
// Every title here came from a feed: it is put on the page as plain text only.

import { gatherNear, GROUP_PIXELS } from "./camgrouplogic";
import { HAZARD_KIND_WORDS, HAZARD_SEVERITY_WORDS } from "./hazardlogic";
import { symbolPrefix } from "./newsglyphs";
import type { OutbreakTone } from "./outbreaklogic";
import { NEWS_KIND_WORDS, SEVERITY_WORDS } from "./newslogic";
import type { HazardKind, NewsKind, NewsSymbol, StormName } from "./protocol";

/** What a marker is: a natural hazard's symbol, a sinking marker, or a news circle. */
export type MarkerKind = "hazard" | "sinking" | "news";

/** At equal severity a hazard leads, then a sinking ship, then a news circle. */
const KIND_RANK: Record<MarkerKind, number> = { hazard: 0, sinking: 1, news: 2 };

/**
 * One marker as its own layer draws it: a hazard, a news circle (which may
 * hold several items, pins that already share one spot), or a sinking marker.
 * Only what the layer really shows takes part: its filter, its topics and its
 * zoom rule have already had their say.
 */
export interface MarkerItem {
  /** `${kind}|${id}`: unique across the three kinds. */
  key: string;
  /** The hazard, or the item a click on the circle or sinking marker chooses. */
  id: string;
  kind: MarkerKind;
  lat: number; lon: number;
  severity: 1 | 2 | 3;
  /** The glyph: a hazard's kind, a news symbol, or "sinking". */
  symbol: HazardKind | NewsSymbol;
  title: string;
  /** What it is and how serious, in words ("Earthquake, severe"). */
  what: string;
  /** Where, in words, if the feed said (hazards only); else null. */
  place: string | null;
  /** Every item it stands for, the chosen one first (one for a hazard). */
  ids: string[];
  /** A news circle or sinking marker with an item not yet read (its dot is drawn at full strength). */
  unread: boolean;
  /** Its place in its own layer's order (most severe, then newest, first). */
  order: number;
  /** A disease outbreak's symbol: the colour step of its agency's level (outbreaklogic.ts); absent for the rest. */
  tone?: OutbreakTone;
}

/** Markers drawn as one: the first (`head`) is drawn, with a badge counting every item. A marker alone is a group of one. */
export interface MarkerGroup {
  key: string;
  head: MarkerItem;
  /** Best first: the order of the ring menu. */
  items: MarkerItem[];
  /** Every item of every marker (a news circle may hold several). */
  count: number;
}

/** The key of a marker. */
export function markerKey(kind: MarkerKind, id: string): string {
  return `${kind}|${id}`;
}

/** Best first: the most severe, then a hazard before a sinking ship before a news circle, then each layer's own order. */
export function markerFirst(a: MarkerItem, b: MarkerItem): number {
  return b.severity - a.severity || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.order - b.order
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/**
 * The markers gathered into groups: each, best first, joins the nearest group
 * whose first marker lies closer than `radius` pixels (`pointOf`: where it
 * lies, in the map's own pixels or on the screen), else it starts its own.
 * `wrap`: the width of the world in those pixels (Infinity on the screen).
 */
export function groupMarkers(items: readonly MarkerItem[], pointOf: (item: MarkerItem) => readonly [number, number],
  radius = GROUP_PIXELS, wrap = Infinity): MarkerGroup[] {
  return gatherNear(items, markerFirst, pointOf, radius, wrap).map(({ head, members }) => ({
    key: head.key, head, items: members, count: members.reduce((sum, item) => sum + item.ids.length, 0),
  }));
}

/**
 * Whether two lists of groups are the very same markers in the same groups
 * (so that nothing need be drawn anew). A layer makes its markers anew
 * whenever anything of them changes (an item more in a circle, a title, an
 * item read), so the same markers are the same objects: a few comparisons,
 * no words to build, and nothing of the old groups is kept by mistake.
 */
export function sameMarkerGroups(a: readonly MarkerGroup[], b: readonly MarkerGroup[]): boolean {
  if (a.length !== b.length) return false;
  for (let g = 0; g < a.length; g++) {
    const one = a[g]!.items, other = b[g]!.items;
    if (one.length !== other.length) return false;
    for (let i = 0; i < one.length; i++) if (one[i] !== other[i]) return false;
  }
  return true;
}

/**
 * The marker of a group whose ring the group's marker carries, as an unread
 * circle or sinking marker alone pulses: its first unread sinking marker,
 * else its first unread news circle (the most serious: the group is best
 * first); null when every item in it has been read, or it holds only hazards.
 */
export function markerGroupPulse(group: MarkerGroup): MarkerItem | null {
  let news: MarkerItem | null = null;
  for (const item of group.items) {
    if (!item.unread) continue;
    if (item.kind === "sinking") return item;
    if (item.kind === "news") news ??= item;
  }
  return news;
}

// ---------------------------------------------------------------- the words

/**
 * A hazard's "what": "Earthquake, severe"; a disease outbreak's "Disease outbreak, CDC level 2" (`level`: its
 * agency's own words for it, "CDC level 2": never the app's severity).
 */
export function hazardWhat(kind: HazardKind, severity: 1 | 2 | 3, level: string | null = null): string {
  if (kind === "outbreak") return `${HAZARD_KIND_WORDS.outbreak}${level ? `, ${level}` : ""}`;
  return `${HAZARD_KIND_WORDS[kind] ?? "Natural hazard"}, ${(HAZARD_SEVERITY_WORDS[severity] ?? "").toLowerCase()}`;
}

/** A news circle's "what", as its hover card says it: "Typhoon. Official alert, severe". */
export function newsWhat(symbol: NewsSymbol, storm: StormName | null, kind: NewsKind, severity: number): string {
  return `${symbolPrefix(symbol, storm)}${NEWS_KIND_WORDS[kind] ?? "News"}, ${(SEVERITY_WORDS[severity] ?? "").toLowerCase()}`;
}

/** A sinking marker's "what". */
export const SINKING_WHAT = "Sinking ship";

/** One button of the ring menu: one marker (a news circle holding several items is one button). */
export interface MarkerEntry {
  key: string; id: string; kind: MarkerKind; severity: 1 | 2 | 3;
  symbol: HazardKind | NewsSymbol;
  title: string; what: string; place: string | null;
  /** How many items the marker holds. */
  count: number;
  /** The other items of a news circle or sinking marker (they go along to the panel: "Also at this spot"). */
  mates: string[];
  /** A disease outbreak's colour step (its sign's plate); absent for the rest. */
  tone?: OutbreakTone;
}

/** A group as the interface is told about it ("marker:groups", "marker:group"). */
export interface MarkerGroupView {
  key: string;
  /** The marker, in page pixels. */
  x: number; y: number;
  count: number;
  /** It holds the hazard or news item open in the panel. */
  chosen: boolean;
  items: MarkerEntry[];
}

/** The button of a marker. */
export function markerEntry(item: MarkerItem): MarkerEntry {
  return {
    key: item.key, id: item.id, kind: item.kind, severity: item.severity, symbol: item.symbol, title: item.title,
    what: item.what, place: item.place, count: item.ids.length, mates: item.ids.slice(1),
    ...(item.tone !== undefined ? { tone: item.tone } : {}),
  };
}

/** The full words of a button: its tooltip and its screen-reader name. */
export function markerWords(entry: Pick<MarkerEntry, "title" | "what" | "place" | "count">): string {
  const title = entry.title.replace(/\s+/g, " ").trim();
  return `${title ? `${title}. ` : ""}${entry.what}${entry.place ? `, ${entry.place}` : ""}`
    + `${entry.count > 1 ? `, ${entry.count} items here` : ""}`;
}

/** "hazards", "news items" or "hazards and news items" (one: "hazard" ...), by what a group holds. */
function nouns(count: number, kinds: readonly MarkerKind[]): string {
  const hazards = kinds.includes("hazard");
  const news = kinds.some((kind) => kind !== "hazard");
  const one = count === 1;
  if (hazards && !news) return one ? "hazard" : "hazards";
  if (news && !hazards) return one ? "news item" : "news items";
  return "hazards and news items";
}

/** The words of a group's keyboard stop and of its ring menu: "4 hazards and news items close together: choose one". */
export function markerGroupWords(count: number, kinds: readonly MarkerKind[]): string {
  return `${count} ${nouns(count, kinds)} close together: choose one`;
}

/** The words of "+N more": "5 more news items here" (`count`: the items of the markers in the list, not the markers). */
export function markerMoreWords(count: number, kinds: readonly MarkerKind[]): string {
  return `${count} more ${nouns(count, kinds)} here`;
}
