// The parts of the news work that are plain reckoning: no map, no page. Kept
// apart so that they can be tested without a browser.
//
// Everything the engine sends about the news started in a feed somebody else
// writes. The engine cleans it; this file checks it once more on arrival, so
// that the page can rely on the shapes and never on the sender.

import type { BusyHow } from "./busiestlogic";
import { NEWS_PLACEMENTS, NEWS_SYMBOLS, NEWS_TAGS, STORM_NAMES } from "./protocol";
import type {
  NewsAlert, NewsItem, NewsKind, NewsList, NewsPin, NewsPlacement, NewsRow, NewsSink, NewsSymbol, NewsTag, Oil,
  SourceStatus, StormName,
} from "./protocol";

// ---------------------------------------------------------------- words

export const TAG_LABELS: Record<NewsTag, string> = {
  sinking: "Sinking", strike: "Strike", closure: "Closure", port: "Port", chokepoint: "Canal or strait",
  weather: "Weather and hazards", security: "Conflict and security", accident: "Accident",
  oil: "Oil and fuel", trade: "Rates and trade", air: "Air cargo", other: "Other",
};

export const NEWS_KIND_WORDS: Record<NewsKind, string> = {
  press: "Press headline", alert: "Official alert", chokepoint: "Ship traffic count",
};

export const SEVERITY_WORDS = ["Information", "Notice", "Warning", "Severe"] as const;

/**
 * What an item is, in words. An official item of severity 0 is not an alert:
 * a background article, a routine delay programme, an earthquake its own
 * service expects no damage from. It is called a report.
 */
export function kindWords(item: Pick<NewsRow, "kind" | "severity">): string {
  return item.kind === "alert" && item.severity === 0 ? "Official report" : NEWS_KIND_WORDS[item.kind];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-24" as "24 Nov", or with the year as "24 Nov 2026". Anything else is given back as it is. */
export function dayWords(date: string, withYear = false): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = parts ? MONTHS[Number(parts[2]) - 1] : undefined;
  if (!parts || !month) return date;
  return `${Number(parts[3])} ${month}${withYear ? ` ${parts[1]}` : ""}`;
}

/** How old a news item is: "now", "12 min", "3 h", "1 day", "2 days". */
export function newsAge(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  const days = Math.floor(s / 86400);
  return days === 1 ? "1 day" : `${days} days`;
}

/** The name of an approximate sea area without its "(approximate area)". */
export function areaName(place: string | null): string {
  return (place ?? "").replace(/\s*\(approximate area\)\s*$/i, "").trim();
}

type Placed = Pick<NewsRow, "located" | "place" | "source" | "lat" | "lon">
  & Partial<Pick<NewsRow, "placement" | "ship_name" | "ship_ts">>;

/**
 * How an item's position was obtained, in words; "" when it has none. An item
 * tagged "sinking" says which of its placements it has, "list" included.
 * `now` is the engine's clock (for how old a ship's last position is).
 */
export function placeWords(item: Placed, now = Date.now() / 1000): string {
  if (item.placement === "list") return "In the list only: no position could be found";
  if (item.lat === null || item.lon === null) return "";
  if (item.placement === "ship" || item.located === "ship") {
    const age = item.ship_ts !== null && item.ship_ts !== undefined ? `, ${newsAge(now - item.ship_ts)} old` : "";
    return `Position: last known position of ${item.ship_name ?? item.place ?? "the ship"}${age}`.replace("now old", "just now");
  }
  if (item.placement === "area") return `Approximate sea area: ${areaName(item.place) || "not named"}`;
  if (item.located === "headline") return `Place named in the headline: ${item.place ?? "not named"}`;
  if (item.located === "fixed") return `Position of the ${item.place ?? "chokepoint"}`;
  if (item.located === "source") return `Position given by ${item.source}${item.place ? `: ${item.place}` : ""}`;
  return "";
}

/** The Brent line of the panel's header and what stands beside it. */
export function oilWords(oil: Oil): { line: string; change: string; direction: "up" | "down" | "same" | "" } {
  const line = `Brent ${oil.brent.toFixed(2)} USD a barrel, ${dayWords(oil.date)}`;
  if (oil.previous === null) return { line, change: "", direction: "" };
  const moved = Math.round((oil.brent - oil.previous) * 100) / 100;
  if (moved === 0) return { line, change: "unchanged", direction: "same" };
  return moved > 0
    ? { line, change: `up ${moved.toFixed(2)}`, direction: "up" }
    : { line, change: `down ${(-moved).toFixed(2)}`, direction: "down" };
}

// ---------------------------------------------------------------- checking what arrives

const ID = /^n:[a-z0-9-]+:[0-9a-f]{12}$/;
const KINDS: readonly string[] = ["press", "alert", "chokepoint"];
const TITLE_AT_MOST = 300;
const TEXT_AT_MOST = 4000;
const ROWS_AT_MOST = 300;
export const PINS_AT_MOST = 200;
const PIN_TITLE_AT_MOST = 120;

export function isNewsId(id: unknown): id is string {
  return typeof id === "string" && ID.test(id);
}

/** Only https addresses ever become links. */
export function isHttps(address: unknown): address is string {
  if (typeof address !== "string" || !/^https:\/\/[^\s/]+/.test(address) || /\s/.test(address)) return false;
  try {
    return new URL(address).protocol === "https:";
  } catch {
    return false;
  }
}

const words = (value: unknown, atMost: number): string =>
  (typeof value === "string" ? value : "").slice(0, atMost);
const line = (value: unknown, atMost: number): string => words(value, atMost).replace(/\s+/g, " ").trim();
const numberOrNull = (value: unknown): number | null =>
  (typeof value === "number" && Number.isFinite(value) ? value : null);

function severityOf(value: unknown): 0 | 1 | 2 | 3 {
  const n = typeof value === "number" ? Math.round(value) : 0;
  return (n >= 3 ? 3 : n <= 0 || Number.isNaN(n) ? 0 : n) as 0 | 1 | 2 | 3;
}

function positionOf(lat: unknown, lon: unknown): [number, number] | null {
  const a = numberOrNull(lat), o = numberOrNull(lon);
  return a === null || o === null || Math.abs(a) > 90 || Math.abs(o) > 180 ? null : [a, o];
}

/**
 * The symbol an item's topics give ("News symbols", the engine's step 5):
 * for an item whose symbol did not come or is not of the set. A sinking
 * first, as the engine does.
 */
const SYMBOL_BY_TAG: [NewsTag, NewsSymbol][] = [
  ["sinking", "sinking"], ["security", "security"], ["accident", "collision"], ["strike", "strike"],
  ["closure", "closure"], ["weather", "weather"], ["chokepoint", "chokepoint"], ["port", "port"], ["oil", "oil"],
  ["air", "air"], ["trade", "trade"],
];
export function symbolFromTags(tags: readonly NewsTag[]): NewsSymbol {
  return SYMBOL_BY_TAG.find(([tag]) => tags.includes(tag))?.[1] ?? "other";
}

/** The symbol sent, checked: one of the set, else the one the tags give. An item tagged "sinking" is always that. */
export function symbolOf(raw: unknown, tags: readonly NewsTag[]): NewsSymbol {
  if (tags.includes("sinking")) return "sinking";
  return (NEWS_SYMBOLS as readonly string[]).includes(raw as string) ? raw as NewsSymbol : symbolFromTags(tags);
}

/** A storm's name sent, checked: one of the three, and only for the symbol "storm"; else null. */
export function stormOf(raw: unknown, symbol: NewsSymbol): StormName | null {
  return symbol === "storm" && (STORM_NAMES as readonly string[]).includes(raw as string) ? raw as StormName : null;
}

/** One row as the page uses it, or null for something that is not a news row at all. */
export function cleanRow(raw: unknown): NewsRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const title = line(row.title, TITLE_AT_MOST);
  if (!isNewsId(row.id) || !KINDS.includes(row.kind as string) || !title) return null;
  const tags = NEWS_TAGS.filter((tag) => Array.isArray(row.tags) && row.tags.includes(tag));
  const at = positionOf(row.lat, row.lon);
  const severity = severityOf(row.severity);
  const located = at && ["source", "fixed", "headline", "ship"].includes(row.located as string)
    ? row.located as NewsRow["located"] : null;
  const sinking = row.sinking === true || tags.includes("sinking");
  const placement = sinking && (NEWS_PLACEMENTS as readonly string[]).includes(row.placement as string)
    ? row.placement as NewsPlacement : null;
  const onShip = placement === "ship";
  const symbol = symbolOf(row.symbol, tags.length ? tags : ["other"]);
  return {
    id: row.id, kind: row.kind as NewsKind, title,
    source: line(row.source, 120) || "Unnamed source", source_id: line(row.source_id, 80),
    also: (Array.isArray(row.also) ? row.also : []).map((name) => line(name, 120)).filter(Boolean).slice(0, 8),
    published: numberOrNull(row.published) ?? 0,
    data_date: typeof row.data_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.data_date) ? row.data_date : null,
    tags: tags.length ? tags : ["other"],
    severity,
    lat: at ? at[0] : null, lon: at ? at[1] : null,
    place: at ? line(row.place, 120) || null : null,
    located,
    // A circle needs a position and a severity; a sinking marker a position. The contract's rule, checked again here.
    ping: row.ping === true && at !== null && (severity >= 1 || sinking),
    link_site: typeof row.link_site === "string" && /^[a-z0-9.-]{1,253}$/i.test(row.link_site) ? row.link_site : null,
    sinking, placement,
    ship_id: onShip && isShipId(row.ship_id) ? row.ship_id : null,
    ship_name: onShip ? line(row.ship_name, 120) || null : null,
    ship_ts: onShip ? numberOrNull(row.ship_ts) : null,
    read: row.read === true,
    symbol, storm_name: stormOf(row.storm_name, symbol),
  };
}

/** A ship's id: `s:` and nine digits. */
export function isShipId(id: unknown): id is string {
  return typeof id === "string" && /^s:\d{9}$/.test(id);
}

/** The rows of an answer of GET /api/news, cleaned; what is not a row is left out. */
export function cleanRows(raw: unknown): NewsRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: NewsRow[] = [];
  for (const one of raw.slice(0, ROWS_AT_MOST)) {
    const row = cleanRow(one);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * A full item, cleaned. A press story NEVER has a text here, whatever was
 * sent: MAATS shows a publisher's headline and nothing more.
 */
export function cleanItem(raw: unknown): NewsItem | null {
  const row = cleanRow(raw);
  if (!row) return null;
  const more = raw as Record<string, unknown>;
  const text = row.kind === "press" ? "" : words(more.text, TEXT_AT_MOST).replace(/\r\n?/g, "\n").trim();
  return {
    ...row,
    text: text || null,
    credit: line(more.credit, 400) || row.source,
    credit_link: isHttps(more.credit_link) ? more.credit_link : null,
    tldr: more.tldr === "held" || more.tldr === "page" ? more.tldr : null,
  };
}

/** A pin's tags, known ones only, in the fixed order; empty when none were sent (then it passes every topic). */
function tagsOf(raw: unknown): NewsTag[] {
  return Array.isArray(raw) ? NEWS_TAGS.filter((tag) => raw.includes(tag)) : [];
}

/** The circles of a "news" message, cleaned. */
export function cleanPins(raw: unknown): NewsPin[] {
  if (!Array.isArray(raw)) return [];
  const pins: NewsPin[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (pins.length === PINS_AT_MOST) break;
    if (!Array.isArray(one) || !isNewsId(one[0]) || seen.has(one[0])) continue;
    const at = positionOf(one[1], one[2]);
    const severity = severityOf(one[3]);
    if (!at || !KINDS.includes(one[4] as string)) continue;
    seen.add(one[0]);
    const tags = tagsOf(one[6]);
    // An older engine sends eight places: the symbol then comes from the tags.
    const symbol = symbolOf(one[8], tags);
    pins.push([one[0], at[0], at[1], (severity || 1) as 1 | 2 | 3, one[4] as NewsKind,
      line(one[5], PIN_TITLE_AT_MOST) || "News", tags, one[7] === true, symbol, stormOf(one[9], symbol)]);
  }
  return pins;
}

export const ALERTS_AT_MOST = 20;
export const SINKINGS_AT_MOST = 50;

/**
 * The alerts of a "news" message, cleaned (docs/ARCHITECTURE.md, "Alerts"):
 * a valid id, a kind, a title and two finite times, or it is left out.
 */
export function cleanAlerts(raw: unknown): NewsAlert[] {
  if (!Array.isArray(raw)) return [];
  const alerts: NewsAlert[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (alerts.length === ALERTS_AT_MOST) break;
    if (!Array.isArray(one) || !isNewsId(one[0]) || seen.has(one[0]) || !KINDS.includes(one[2] as string)) continue;
    const title = line(one[3], PIN_TITLE_AT_MOST);
    const published = numberOrNull(one[5]), arrived = numberOrNull(one[6]);
    if (!title || published === null || arrived === null) continue;
    seen.add(one[0]);
    const at = positionOf(one[8], one[9]);
    alerts.push([one[0], severityOf(one[1]), one[2] as NewsKind, title, line(one[4], 120) || "Unnamed source",
      published, arrived, one[7] === true, at ? at[0] : null, at ? at[1] : null]);
  }
  return alerts;
}

/** The sinking markers of a "news" message, cleaned: a valid id and a finite position, or it is left out. */
export function cleanSinkings(raw: unknown): NewsSink[] {
  if (!Array.isArray(raw)) return [];
  const sinks: NewsSink[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (sinks.length === SINKINGS_AT_MOST) break;
    if (!Array.isArray(one) || !isNewsId(one[0]) || seen.has(one[0])) continue;
    const at = positionOf(one[1], one[2]);
    if (!at) continue;
    seen.add(one[0]);
    const placement = (NEWS_PLACEMENTS as readonly string[]).includes(one[6] as string)
      ? one[6] as NewsPlacement : "headline";
    sinks.push([one[0], at[0], at[1], (severityOf(one[3]) || 2) as 1 | 2 | 3,
      KINDS.includes(one[4] as string) ? one[4] as NewsKind : "press", line(one[5], PIN_TITLE_AT_MOST) || "Sinking ship",
      placement, placement === "ship" && isShipId(one[7]) ? one[7] : null, tagsOf(one[8]), one[9] === true]);
  }
  return sinks;
}

/** The oil price, cleaned; null when it is not a usable figure with a date. */
export function cleanOil(raw: unknown): Oil | null {
  if (typeof raw !== "object" || raw === null) return null;
  const oil = raw as Record<string, unknown>;
  const brent = numberOrNull(oil.brent);
  if (brent === null || brent <= 0 || typeof oil.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(oil.date)) return null;
  return {
    brent, previous: numberOrNull(oil.previous), date: oil.date,
    credit: line(oil.credit, 200), link: isHttps(oil.link) ? oil.link : null,
  };
}

// ---------------------------------------------------------------- the list

/** The filter buttons: every tag that has items, in the fixed order, with our own label. */
export function tagButtons(tags: unknown): [id: NewsTag, label: string, count: number][] {
  const counts = new Map<string, number>();
  for (const one of Array.isArray(tags) ? tags : []) {
    if (Array.isArray(one) && typeof one[0] === "string" && typeof one[2] === "number") counts.set(one[0], one[2]);
  }
  return NEWS_TAGS.filter((tag) => (counts.get(tag) ?? 0) > 0)
    .map((tag) => [tag, TAG_LABELS[tag], counts.get(tag)!]);
}

/** Counts worked out from the rows themselves, for when the answer carries none. */
export function countTags(rows: readonly NewsRow[]): NewsList["tags"] {
  return NEWS_TAGS.map((tag) => [tag, TAG_LABELS[tag], rows.filter((row) => row.tags.includes(tag)).length]);
}

/**
 * The rows the list shows: those of a ticked topic (`off`: the topics
 * unticked), and only those on the map if asked.
 */
export function filterRows(rows: readonly NewsRow[], off: readonly NewsTag[], onMapOnly: boolean): NewsRow[] {
  return rows.filter((row) => passesTopics(row.tags, off) && (!onMapOnly || row.ping));
}

// ---------------------------------------------------------------- topics ("News on the map")

/**
 * An item shows when ANY of its tags is ticked (`off`: the topics unticked).
 * No tags known (a pin of an older engine): it always shows.
 */
export function passesTopics(tags: readonly NewsTag[] | undefined, off: readonly NewsTag[]): boolean {
  if (!tags || tags.length === 0 || off.length === 0) return true;
  return tags.some((tag) => !off.includes(tag));
}

/** The setting `news_topics_off` as the window uses it: known topics only, each once, in the fixed order. */
export function cleanTopicsOff(raw: unknown): NewsTag[] {
  return Array.isArray(raw) ? NEWS_TAGS.filter((tag) => raw.includes(tag)) : [];
}

/** One topic ticked (on) or unticked: the new list of those unticked, in the fixed order. */
export function switchTopic(off: readonly NewsTag[], tag: NewsTag, on: boolean): NewsTag[] {
  return NEWS_TAGS.filter((one) => (one === tag ? !on : off.includes(one)));
}

/** What the button over the tick boxes says: "Topics: all", "Topics: 9 of 12", "Topics: none". */
export function topicsWords(off: readonly NewsTag[]): string {
  const ticked = NEWS_TAGS.length - cleanTopicsOff(off).length;
  if (ticked === NEWS_TAGS.length) return "Topics: all";
  return ticked === 0 ? "Topics: none" : `Topics: ${ticked} of ${NEWS_TAGS.length}`;
}

/** How many rows the "most serious" block above the list holds at most. */
export const TOP_AT_MOST = 5;

/** Of those, at most this many are sinkings. */
export const TOP_SINKINGS_AT_MOST = 3;

/**
 * The rows of the block above the newest-first list: first the sinking ships
 * on the map (newest first, at most three), then what is on the map as a
 * warning or as severe, the most severe first and then the newest. Without
 * it the day's gravest item can stand 180 rows down, under the newest
 * headlines about nothing much.
 */
export function topRows(rows: readonly NewsRow[]): NewsRow[] {
  const sinkings = rows.filter((row) => row.ping && row.sinking)
    .sort((a, b) => b.published - a.published)
    .slice(0, TOP_SINKINGS_AT_MOST);
  const others = rows.filter((row) => row.ping && !row.sinking && row.severity >= 2)
    .sort((a, b) => b.severity - a.severity || b.published - a.published);
  return [...sinkings, ...others].slice(0, TOP_AT_MOST);
}

/** Circles this near each other (in degrees) stand on one place. */
const SAME_PLACE_DEGREES = 0.05;
export const MATES_AT_MOST = 12;

/**
 * The other items at the spot of item `id`: those that shared its circle when
 * it was clicked (`spotIds`), and those whose position is the same place.
 * In the order of `pins` (newest first).
 */
export function matesOf(pins: readonly NewsPin[], id: string, spotIds: readonly string[] = []): NewsPin[] {
  const own = pins.find((pin) => pin[0] === id);
  if (!own) return [];
  return pins.filter((pin) => pin[0] !== id && (spotIds.includes(pin[0])
    || (Math.abs(pin[1] - own[1]) <= SAME_PLACE_DEGREES && Math.abs(pin[2] - own[2]) <= SAME_PLACE_DEGREES)))
    .slice(0, MATES_AT_MOST);
}

// ---------------------------------------------------------------- circles on the map

/** Circles closer together on screen than this are drawn as one. */
export const SPOT_RADIUS_PIXELS = 12;
/** At most this many rings move at once; the other circles keep their dot. */
export const RINGS_AT_MOST = 20;

export interface NewsSpot {
  /** The item a click on the circle chooses: the most severe of the spot, then the newest. */
  id: string;
  /** Every item of the spot, the chosen one first. */
  ids: string[];
  lat: number; lon: number;
  severity: 1 | 2 | 3;
  kind: NewsKind;
  title: string;
  /** Every item of the spot has been read: the circle stops pulsing ("News on the map"). */
  read: boolean;
  /** What the chosen item is about, and a storm's name: the glyph on the circle ("News symbols"). */
  symbol: NewsSymbol;
  storm: StormName | null;
}

/** The map's own measure: the world is 512 pixels wide at zoom 0 and doubles with every level. */
const WORLD_PIXELS = 512;
const MERCATOR_LAT_AT_MOST = 85.0511;

function worldPixels(lat: number, lon: number, zoom: number): [number, number] {
  const size = WORLD_PIXELS * 2 ** zoom;
  const clamped = Math.max(-MERCATOR_LAT_AT_MOST, Math.min(MERCATOR_LAT_AT_MOST, lat));
  const y = Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
  return [((lon + 180) / 360) * size, (0.5 - y / (2 * Math.PI)) * size];
}

/**
 * The circles really drawn at a zoom: pins closer than `radius` pixels share
 * one. `pins` come newest first, as the engine sends them. The spots are
 * given most severe first, then newest: that is the order in which they are
 * chosen to carry a moving ring, and the reverse of the order they are drawn in.
 */
export function spotsOfPins(pins: readonly NewsPin[], zoom: number, radius = SPOT_RADIUS_PIXELS,
  isRead: (pin: NewsPin) => boolean = (pin) => pin[7] === true): NewsSpot[] {
  const size = WORLD_PIXELS * 2 ** zoom;
  // A stable sort: among equals the newest (the earliest in the list) stays first.
  const ranked = [...pins].sort((a, b) => b[3] - a[3]);
  const spots: (NewsSpot & { x: number; y: number })[] = [];
  for (const pin of ranked) {
    const [x, y] = worldPixels(pin[1], pin[2], zoom);
    const near = spots.find((spot) => {
      // Across the 180 degree line two places may be neighbours too.
      const across = Math.abs(spot.x - x);
      return Math.hypot(Math.min(across, size - across), spot.y - y) <= radius;
    });
    const read = isRead(pin);
    if (near) {
      near.ids.push(pin[0]);
      near.read &&= read;
    } else {
      const symbol = pin[8] ?? symbolFromTags(pin[6] ?? []);
      spots.push({
        id: pin[0], ids: [pin[0]], lat: pin[1], lon: pin[2], severity: pin[3], kind: pin[4], title: pin[5], read,
        symbol, storm: symbol === "storm" ? pin[9] ?? null : null, x, y,
      });
    }
  }
  return spots.map(({ x: _x, y: _y, ...spot }) => spot);
}

/** What says two lists of spots are the same circles (so that nothing need be drawn anew); a title put right by the feed counts too. */
export function spotsKey(spots: readonly NewsSpot[]): string {
  return spots.map((spot) => `${spot.ids.join("+")}@${spot.lat},${spot.lon}/${spot.severity}${spot.read ? "r" : ""}`
    + `:${spot.symbol}#${spot.title}`).join("|");
}

// ---------------------------------------------------------------- what shows at which zoom ("News on the map")

/** From this zoom on every pin shows (circles closer than 12 px still share one). */
export const FULL_FROM_ZOOM = 6;
/** Further out, a pin closer than this to a pin already kept is thinned: a moving ring is 42 px across. */
export const PIN_SPACING_PIXELS = 44;
/** The view is widened by this share of its width and height on each side, so that a ring at the edge is not cut. */
export const VIEW_MARGIN = 0.2;
/** Pins kept up to zoom 2 (the whole world in view); twice as many for every zoom level further in. */
export const BUDGET_AT_WORLD = 10;

/** How many pins may be kept at a zoom: 10 up to zoom 2, 20 at 3, 40 at 4, 80 at 5; every one from zoom 6. */
export function pinBudget(zoom: number): number {
  if (zoom >= FULL_FROM_ZOOM) return Infinity;
  return Math.round(BUDGET_AT_WORLD * 2 ** Math.max(0, zoom - 2));
}

/**
 * The rank in which pins are kept when not all can show: the most severe
 * first, and among the same severity the newest first. `pins` come newest
 * first, as the engine sends them; the sort keeps that order among equals.
 * Among the same severity, the ids in `before` (the pins drawn until now)
 * come first, so that a short pan does not swap one pin for another of the
 * same severity.
 */
export function rankPins<P extends NewsPin>(pins: readonly P[], before: ReadonlySet<string> = new Set()): P[] {
  const held = (pin: P): number => (before.has(pin[0]) ? 1 : 0);
  return [...pins].sort((a, b) => b[3] - a[3] || held(b) - held(a));
}

type Box = [west: number, south: number, east: number, north: number];

/** The view widened by VIEW_MARGIN on each side; the whole width of the world when that is more than it. */
export function widenView(view: Box, margin = VIEW_MARGIN): Box {
  const [west, south, east, north] = view;
  const height = north - south;
  const lowest = Math.max(-90, south - height * margin), highest = Math.min(90, north + height * margin);
  const width = west <= east ? east - west : east + 360 - west;
  const wider = width * (1 + 2 * margin);
  if (width >= 360 || wider >= 360) return [-180, lowest, 180, highest];
  const wrap = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
  return [wrap(west - width * margin), lowest, wrap(east + width * margin), highest];
}

function inside(lat: number, lon: number, box: Box): boolean {
  if (lat < box[1] || lat > box[3]) return false;
  if (box[2] - box[0] >= 360) return true;
  return box[0] <= box[2] ? lon >= box[0] && lon <= box[2] : lon >= box[0] || lon <= box[2];
}

export interface PinChoice<P extends NewsPin> {
  /** The pins to draw, in the order they were given (newest first): those kept, their mates, and the ones always shown. */
  shown: P[];
  /** Pins in the widened view. */
  inView: number;
  /** Pins in the widened view that are not drawn. */
  thinned: number;
  budget: number;
}

/**
 * Which pins show at a zoom ("News on the map", 1). From FULL_FROM_ZOOM every
 * one. Further out, of the pins in the widened view, in rank order: a pin
 * within `radius` pixels of one kept shares its circle; one within `spacing`
 * of one kept, or once `budget` are kept, is thinned; any other is kept. The
 * ids in `always` are drawn whatever the zoom (an alert of the banner, the
 * item open, the item just shown): they use up no budget and push no other
 * pin away (an item left open must not hide a severe pin beside it). The
 * ids in `before` (the pins drawn until now) rank ahead of others of the same
 * severity (see rankPins).
 */
export function choosePins<P extends NewsPin>(pins: readonly P[], zoom: number, view: Box,
  always: ReadonlySet<string> = new Set(), radius = SPOT_RADIUS_PIXELS, spacing = PIN_SPACING_PIXELS,
  before: ReadonlySet<string> = new Set(), taken: readonly (readonly [lat: number, lon: number])[] = []): PinChoice<P> {
  const budget = pinBudget(zoom);
  const box = widenView(view);
  const inView = pins.filter((pin) => inside(pin[1], pin[2], box)).length;
  if (budget === Infinity) return { shown: [...pins], inView, thinned: 0, budget };
  const size = WORLD_PIXELS * 2 ** zoom;
  // `taken`: places already kept by another round (the hazards' outbreaks are chosen after the others): kept apart from.
  const placed: [number, number][] = taken.map(([lat, lon]) => worldPixels(lat, lon, zoom));
  const keep = new Set<string>();
  const nearest = (x: number, y: number): number => {
    let best = Infinity;
    for (const [px, py] of placed) {
      // Across the 180 degree line two places may be neighbours too.
      const across = Math.abs(px - x);
      best = Math.min(best, Math.hypot(Math.min(across, size - across), py - y));
    }
    return best;
  };
  for (const pin of pins) if (always.has(pin[0])) keep.add(pin[0]);
  let kept = 0, thinned = 0;
  for (const pin of rankPins(pins, before)) {
    if (keep.has(pin[0]) || !inside(pin[1], pin[2], box)) continue;
    const [x, y] = worldPixels(pin[1], pin[2], zoom);
    const gap = nearest(x, y);
    if (gap <= radius) keep.add(pin[0]);
    else if (gap < spacing || kept >= budget) thinned++;
    else {
      keep.add(pin[0]);
      placed.push([x, y]);
      kept++;
    }
  }
  return { shown: pins.filter((pin) => keep.has(pin[0])), inView, thinned, budget };
}

/**
 * Whether a pin counts as read: the engine says so, or this window marked it
 * read (`marked`: id -> the severity it had then) at a severity at least its own.
 */
export function pinIsRead(id: string, severity: number, engineSays: boolean | undefined,
  marked: ReadonlyMap<string, number>): boolean {
  if (engineSays === true) return true;
  const at = marked.get(id);
  return at !== undefined && at >= severity;
}

/** One ring is born, grows and fades in this long. */
export const PING_PERIOD_MS = 2400;
/** The ring is on its way for this share of the period and rests, unseen, for the remainder. */
const PING_MOVING_SHARE = 0.72;

/**
 * Where the ring is at a moment: `grow` from 0 (on the dot) to 1 (full size),
 * quick at first and slowing, and `alpha` from 1 down to 0 as it arrives.
 */
export function pingAt(timeMs: number): { grow: number; alpha: number } {
  const phase = (((timeMs % PING_PERIOD_MS) + PING_PERIOD_MS) % PING_PERIOD_MS) / PING_PERIOD_MS;
  const way = Math.min(1, phase / PING_MOVING_SHARE);
  return { grow: 1 - (1 - way) ** 2, alpha: (1 - way) ** 1.5 };
}

// ---------------------------------------------------------------- sinking markers on the map

/** A sinking marker's ring is born, grows and fades in this long: slower than a circle's, so it reads as another thing. */
export const SINK_PERIOD_MS = 4000;
/** At most this many sinking rings move at once. */
export const SINK_RINGS_AT_MOST = 12;

export interface SinkSpot {
  /** The newest item of the spot: the one a click chooses. */
  id: string;
  /** Every item of the spot, the newest first. */
  ids: string[];
  lat: number; lon: number;
  severity: 1 | 2 | 3;
  kind: NewsKind;
  title: string;
  placement: NewsPlacement;
  ship_id: string | null;
  /** Every item of the marker has been read: it loses its ring. */
  read: boolean;
}

/**
 * The sinking markers drawn at a zoom: sinkings closer than `radius` pixels
 * share one, the newest on top (sinkings come newest first). Never merged with
 * the news circles. Given newest first; drawn in the reverse order.
 */
export function sinkSpotsOf(sinks: readonly NewsSink[], zoom: number, radius = SPOT_RADIUS_PIXELS,
  isRead: (sink: NewsSink) => boolean = (sink) => sink[9] === true): SinkSpot[] {
  const size = WORLD_PIXELS * 2 ** zoom;
  const spots: (SinkSpot & { x: number; y: number })[] = [];
  for (const sink of sinks) {
    const [x, y] = worldPixels(sink[1], sink[2], zoom);
    const near = spots.find((spot) => {
      const across = Math.abs(spot.x - x);
      return Math.hypot(Math.min(across, size - across), spot.y - y) <= radius;
    });
    const read = isRead(sink);
    if (near) {
      near.ids.push(sink[0]);
      near.read &&= read;
    } else {
      spots.push({
        id: sink[0], ids: [sink[0]], lat: sink[1], lon: sink[2], severity: sink[3], kind: sink[4], title: sink[5],
        placement: sink[6], ship_id: sink[7], read, x, y,
      });
    }
  }
  return spots.map(({ x: _x, y: _y, ...spot }) => spot);
}

/** What says two lists of sinking spots are the same markers. */
export function sinkKey(spots: readonly SinkSpot[]): string {
  return spots.map((spot) => `${spot.ids.join("+")}@${spot.lat},${spot.lon}/${spot.placement}${spot.read ? "r" : ""}`).join("|");
}

/** Where a sinking ring is at a moment: the same shape of motion as a circle's, over its own longer period. */
export function sinkPingAt(timeMs: number): { grow: number; alpha: number } {
  return pingAt((timeMs / SINK_PERIOD_MS) * PING_PERIOD_MS);
}

/** A few words on a sinking marker's card: how its position was found. */
export const SINK_PLACE_WORDS: Record<NewsPlacement, string> = {
  source: "Position given by the source",
  ship: "Last known position of the ship",
  headline: "Place named in the headline",
  area: "Approximate sea area",
  list: "No position",
};

// ---------------------------------------------------------------- the two tabs of the panel

/** What decides how the docked panel on the right looks. */
export interface Dock {
  /** The news layer is on: only then are there tabs at all. */
  layerOn: boolean;
  /** The news side of the panel is open (it keeps the panel open with nothing tracked). */
  newsOpen: boolean;
  /** The tab in front. */
  tab: "details" | "news";
  /** A ship or plane is tracked, or a camera is on show. */
  hasDetails: boolean;
  /** The news item on show in the News tab, or null for the list. */
  item: string | null;
}

export const DOCK_AT_START: Dock = { layerOn: false, newsOpen: false, tab: "details", hasDetails: false, item: null };

export type DockEvent =
  /** The news layer went on or off. */
  | { type: "layer"; on: boolean }
  /** Whether anything is tracked or a camera is on show. */
  | { type: "details"; has: boolean }
  /** A ship, a plane or a camera was chosen. */
  | { type: "chosen" }
  /** The user pressed a tab, or the handle at the edge of the map. */
  | { type: "tab"; tab: Dock["tab"] }
  /** A news item was chosen (or, null, its view closed). */
  | { type: "item"; id: string | null }
  /** The news side was closed. */
  | { type: "close" };

/** The panel after something happened. The rules are those of docs/ARCHITECTURE.md, "News". */
export function dockStep(dock: Dock, event: DockEvent): Dock {
  switch (event.type) {
    case "layer":
      if (event.on === dock.layerOn) return dock;
      // Off: no tabs, no news side. On: the News tab opens only when it takes nothing's place.
      if (!event.on) return { ...dock, layerOn: false, newsOpen: false, tab: "details", item: null };
      return { ...dock, layerOn: true, newsOpen: !dock.hasDetails, tab: dock.hasDetails ? "details" : "news", item: null };
    case "details":
      if (event.has === dock.hasDetails) return dock;
      // Nothing left to show under Details: the open news side comes to the front.
      if (!event.has && dock.tab === "details" && dock.newsOpen) return { ...dock, hasDetails: false, tab: "news" };
      return { ...dock, hasDetails: event.has };
    case "chosen":
      return dock.tab === "details" ? dock : { ...dock, tab: "details" };
    case "tab":
      if (event.tab === "details") return dock.tab === "details" ? dock : { ...dock, tab: "details" };
      return dock.layerOn ? { ...dock, newsOpen: true, tab: "news" } : dock;
    case "item":
      if (!dock.layerOn) return dock;
      if (event.id === null) return dock.item === null ? dock : { ...dock, item: null };
      return { ...dock, newsOpen: true, tab: "news", item: event.id };
    case "close":
      return { ...dock, newsOpen: false, tab: "details", item: null };
  }
}

/**
 * What Esc does to the panel while the news has a say: from an item back to
 * the list, from the list the news side closes. Null when Esc is not the
 * news's to handle (the Details tab is in front with something on it): then
 * it does what it always did. It never stops any tracking.
 */
export function dockEscape(dock: Dock): Dock | null {
  if (!dock.layerOn || !dock.newsOpen) return null;
  if (dock.tab === "news") return dock.item === null ? dockStep(dock, { type: "close" }) : { ...dock, item: null };
  // The Details tab with nothing on it: one step back is to put the panel away.
  return dock.hasDetails ? null : dockStep(dock, { type: "close" });
}

export interface DockView {
  panelHidden: boolean; tabsShown: boolean; tab: Dock["tab"]; handleShown: boolean; emptyShown: boolean;
}

export function dockView(dock: Dock): DockView {
  const newsSide = dock.layerOn && dock.newsOpen;
  const tab = newsSide && dock.tab === "news" ? "news" : "details";
  const panelHidden = !dock.hasDetails && !newsSide;
  return {
    panelHidden, tab,
    tabsShown: dock.layerOn,
    handleShown: dock.layerOn && panelHidden,
    emptyShown: !panelHidden && tab === "details" && !dock.hasDetails,
  };
}

// ---------------------------------------------------------------- the bottom strip

export interface NewsSummary {
  /** One state for all news sources together. */
  state: SourceStatus["state"];
  /** Sources in use, how many of them have answered, and how many did not answer last time. */
  used: number; answered: number; failing: number; loading: number;
  /** Every news source the engine knows. */
  total: number;
  /** The names of those in use. */
  names: string[];
}

/** Sums the news sources up for the one "News" light. */
export function summariseNews(sources: readonly SourceStatus[]): NewsSummary {
  const used = sources.filter((source) => source.state !== "off");
  const count = (...states: SourceStatus["state"][]): number =>
    used.filter((source) => states.includes(source.state)).length;
  let state: SourceStatus["state"] = "off";
  if (count("live", "stale")) state = "live";
  else if (count("connecting")) state = "connecting";
  else if (count("error")) state = "error";
  return {
    state, used: used.length, total: sources.length,
    answered: count("live", "stale"), failing: count("error", "stale"), loading: count("connecting"),
    names: used.map((source) => source.label),
  };
}

/**
 * The news sources the bottom strip credits by name: the official services
 * and data whose items are on show. Publishers are named beside their own
 * headlines instead.
 */
export function creditedNews(sources: readonly SourceStatus[]): SourceStatus[] {
  return sources.filter((source) => source.kind === "news" && source.state !== "off" && source.count > 0
    && !!source.credit && !source.id.startsWith("press-"));
}

// ---------------------------------------------------------------- news for an area

/**
 * "Look for news in this area" (docs/ARCHITECTURE.md, "News for an area"):
 * the button shows from this zoom on, on the flat map and on the globe
 * alike. At zoom 4 a window 1920 pixels wide shows about 85 degrees of
 * longitude: a few countries, not a continent.
 */
export const AREA_MIN_ZOOM = 4;
/** The widest box the engine takes (engine/news/area.py, SPAN_LON_MAX and SPAN_LAT_MAX): a wider view is cut to it around its middle. */
export const AREA_SPAN_LON = 150;
export const AREA_SPAN_LAT = 85;
export const AREA_KEYWORDS_AT_MOST = 32;
export const AREA_ROWS_AT_MOST = 100;
export const AREA_WHY_AT_MOST = 3;
const AREA_KEYWORD_KINDS: readonly string[] = ["country", "region", "city", "port", "airport", "sea"];
const AREA_LISTS: readonly string[] = ["full", "fake", "none"];

/** The button shows: the News layer is on and the map is zoomed in far enough. */
export function areaButtonShown(layerOn: boolean, zoom: number): boolean {
  return layerOn && Number.isFinite(zoom) && zoom >= AREA_MIN_ZOOM;
}

const wrapDegrees = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The box asked about: the view's (west greater than east when it spans the
 * 180 degree line), cut around the middle of the view to the widest box the
 * engine takes. Null for a view that is not one.
 */
export function areaBox(bbox: readonly number[], center: readonly number[]): [number, number, number, number] | null {
  if (bbox.length !== 4 || center.length !== 2 || ![...bbox, ...center].every(Number.isFinite)) return null;
  let [west, south, east, north] = bbox as [number, number, number, number];
  const [middleLon, middleLat] = center as [number, number];
  const span = east >= west ? east - west : east + 360 - west;
  // (A hair inside the limits, so that rounding never makes the box too wide for the engine.)
  const halfLon = (AREA_SPAN_LON - 0.01) / 2, halfLat = (AREA_SPAN_LAT - 0.01) / 2;
  if (span > AREA_SPAN_LON - 0.01 || span <= 0) {
    west = wrapDegrees(middleLon - halfLon);
    east = wrapDegrees(middleLon + halfLon);
  }
  south = Math.max(-90, south);
  north = Math.min(90, north);
  if (north - south > AREA_SPAN_LAT - 0.01) {
    const middle = Math.min(90 - halfLat, Math.max(-90 + halfLat, middleLat));
    south = middle - halfLat;
    north = middle + halfLat;
  }
  const box: [number, number, number, number] = [round3(west === 180 ? -180 : west), round3(south), round3(east), round3(north)];
  return box[1] < box[3] ? box : null;
}

export interface AreaKeyword { name: string; kind: string }

/**
 * One item the button found, with why: the names of the view it holds, or its own position in the view. A busiest
 * place's item also says how it counts for the place (`how`, docs/ARCHITECTURE.md, "Busiest places in the news").
 */
export interface AreaRow { row: NewsRow; why: string[]; inView: boolean; how?: BusyHow }

/** The busiest place whose news this is (GET /api/news/busiest/<key>); absent for an area of the map. */
export interface AreaPlace { key: string; name: string; kind: "country" | "waters" }

export interface NewsArea {
  bbox: [number, number, number, number];
  /** The names searched for, most important first. */
  keywords: AreaKeyword[];
  /** Which place lists they came from: the downloaded ones, the made-up ones, or the built-in list only. */
  lists: "full" | "fake" | "none";
  rows: AreaRow[];
  /** One circle per item found, at its own position in the view or at the place it names. */
  pins: NewsPin[];
  /** Only for a busiest place's news: the place (the list then says so, and leads back to the busiest places). */
  place?: AreaPlace;
  /** Only for a busiest place's news: how many stories it has, when more than the rows sent (the newest 100). */
  total?: number;
}

const AREA_HOWS: readonly string[] = ["in", "names", "port", "at"];
const PLACE_KEY = /^(?:[A-Z]{2}|A3:[A-Z0-9]{3}|w:[a-z0-9-]{1,80})$/;

function areaPlaceOf(raw: unknown): AreaPlace | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const place = raw as Record<string, unknown>;
  const name = line(place.name, 80);
  if (typeof place.key !== "string" || !PLACE_KEY.test(place.key) || !name) return undefined;
  if (place.kind !== "country" && place.kind !== "waters") return undefined;
  return { key: place.key, name, kind: place.kind };
}

/**
 * The answer of POST /api/news/area, cleaned; null when it is not one (or the
 * layer was off). A sinking ship's item keeps its own marker: no circle here.
 */
export function cleanArea(raw: unknown): NewsArea | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  if (answer.on !== true || !Array.isArray(answer.bbox) || answer.bbox.length !== 4
    || !answer.bbox.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const keywords: AreaKeyword[] = [];
  for (const one of Array.isArray(answer.keywords) ? answer.keywords.slice(0, AREA_KEYWORDS_AT_MOST) : []) {
    const keyword = one as Record<string, unknown> | null;
    const name = line(keyword?.name, 80);
    if (name && AREA_KEYWORD_KINDS.includes(keyword?.kind as string)) keywords.push({ name, kind: keyword!.kind as string });
  }
  const rows: AreaRow[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(answer.items) ? answer.items.slice(0, AREA_ROWS_AT_MOST) : []) {
    const row = cleanRow(one);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    const area = (one as Record<string, unknown>).area as Record<string, unknown> | undefined;
    const why = (Array.isArray(area?.why) ? area!.why : []).map((name) => line(name, 80)).filter(Boolean)
      .slice(0, AREA_WHY_AT_MOST);
    const how = AREA_HOWS.includes(area?.how as string) ? area!.how as BusyHow : undefined;
    rows.push({ row, why, inView: area?.in_view === true, ...(how ? { how } : {}) });
  }
  const pins = cleanPins(answer.pins).filter((pin) => seen.has(pin[0]) && pin[8] !== "sinking");
  // An item with a circle here is "on the map" while the area's answer is on show ("On the map only" keeps it).
  const circled = new Set(pins.map((pin) => pin[0]));
  for (const one of rows) if (circled.has(one.row.id)) one.row = { ...one.row, ping: true };
  const place = areaPlaceOf(answer.place);
  const total = answer.total;
  const more = place && typeof total === "number" && Number.isInteger(total) && total > rows.length ? total : null;
  return {
    bbox: answer.bbox as [number, number, number, number],
    keywords, rows, pins,
    lists: AREA_LISTS.includes(answer.lists as string) ? answer.lists as NewsArea["lists"] : "none",
    ...(place ? { place } : {}),
    ...(more !== null ? { total: more } : {}),
  };
}

/** "A, B and C": a list of names in words. */
export function andWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The line over the results: what was looked for. */
export function areaSearchedWords(area: Pick<NewsArea, "keywords" | "lists">): string {
  if (area.keywords.length === 0) {
    return area.lists === "none" ? "No place of the built-in list lies in this area: only news placed on the map here is shown."
      : "No named place lies in this area: only news placed on the map here is shown.";
  }
  return `Looked for: ${area.keywords.map((keyword) => keyword.name).join(", ")}`;
}

/** How many were found, in words. */
export function areaCountWords(count: number): string {
  if (count === 0) return "No news held names this area";
  return count === 1 ? "1 item for this area" : `${count} items for this area`;
}

/** Why an item is in the results, under its headline. */
export function areaWhyWords(why: readonly string[], inView: boolean): string {
  if (why.length) return `Names ${andWords(why)}`;
  return inView ? "On the map in this area" : "";
}
