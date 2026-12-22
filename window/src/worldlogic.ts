// World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): the reckoning of the second
// group of the News tab's "Busiest places" view. The engine reads Wikipedia's Current events page and works out
// the places each event names; this checks what it sent and puts it in words.
//
// The text is Wikipedia's contributors' (CC BY-SA 4.0): it is shown as written (the engine shortens a very long
// entry and lists the outlets cited apart, as the credit says), as plain text, and credited.
// Nothing here is an address: the engine builds every link itself and opens it when asked by name.

/** Days in one answer, at most (the engine keeps today and the two before it; one more for a clock's skew). */
export const WORLD_DAYS_AT_MOST = 4;
export const WORLD_GROUPS_AT_MOST = 16;
export const WORLD_EVENTS_AT_MOST = 120;
/** Markers on the map, at most (one per event with a marker, for the day shown). */
export const WORLD_MARKS_AT_MOST = 80;
/** Place chips under an event, at most. */
export const WORLD_CHIPS_AT_MOST = 4;
/** A marker's tooltip: the event's first words. */
export const WORLD_TIP_CHARS = 140;
/** An event's id: "wt:", its day and 12 hex (the engine's WORLD_ID). */
export const WORLD_ID = /^wt:[0-9]{8}:[0-9a-f]{12}$/;

export const WORLD_HEAD = "World today, from Wikipedia";
export const WORLD_NOTE = "Short world events from Wikipedia's Current events page, grouped as Wikipedia groups them. "
  + "Wikipedia's days are UTC days. Not counted in the busiest places.";
export const WORLD_CREDIT = "Text from Wikipedia's Current events, by Wikipedia's contributors, under CC BY-SA 4.0. "
  + "Shown as written, except that very long entries are shortened (…) and the outlets cited are listed apart; "
  + "volunteers keep it up and it may change during the day.";
export const WORLD_LATER = "Nothing yet for today: Wikipedia's page fills during the day";
/** The Busiest view's switch button: its tooltip names both groups. */
export const BUSIEST_TIP = "The World briefing, the places with the most stories in the last 24 hours, and World "
  + "today from Wikipedia";

export type WorldState = "live" | "stale" | "error" | "waiting" | "off";
export type WorldPlaceKind = "country" | "waters" | "town" | "port" | "airport";

export interface WorldPlace {
  key: string;
  name: string;
  kind: WorldPlaceKind;
  how: "link" | "names";
  lat: number; lon: number;
  bbox: [west: number, south: number, east: number, north: number];
}

export interface WorldEvent {
  id: string;
  /** Wikipedia's sentence, as written (plain text). */
  text: string;
  /** The outlets it cites, as written without brackets ("AP"). */
  cited: string[];
  /** The topics above it, outermost first: words, and whether the engine can open its article. */
  topics: [string, boolean][];
  /** The articles it links: words and their number (for opening). */
  links: [string, number][];
  places: WorldPlace[];
  /** Its one marker: [lat, lon, name], or null (only a country, or places too far apart). */
  pin: [number, number, string] | null;
}

export interface WorldGroup { name: string; events: WorldEvent[] }
export interface WorldDay { day: string; events: number; groups: WorldGroup[] }

/** GET /api/news/world, checked. */
export interface WorldToday {
  on: boolean; rev: number; enabled: boolean; state: WorldState; detail: string;
  /** When the copy shown was last confirmed by Wikipedia (Unix seconds), or null. */
  read: number | null;
  /** Today, UTC (Wikipedia's days are UTC days). */
  today: string;
  days: WorldDay[];
}

/**
 * A marker the map draws: one per place, for every event of the day at it (`ids`, in the page's order; `id` is the
 * first), so that two events in one town are one marker that leads to both rows.
 */
export interface WorldMark { id: string; ids: string[]; lat: number; lon: number; name: string; tip: string; day: string }

const STATES: readonly string[] = ["live", "stale", "error", "waiting", "off"];
const KINDS: readonly string[] = ["country", "waters", "town", "port", "airport"];
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const PLACE_KEY = /^(?:[A-Z]{2}|A3:[A-Z0-9]{3}|w:[a-z0-9-]{1,80}|p:[A-Za-z0-9:._-]{1,40})$/;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): number | null =>
  (finite(value) && value >= 0 && Number.isInteger(value) ? value : null);
/** Plain words of at most `atMost` characters: spaces tidied, no sign of markup, nothing unseen. */
export function words(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.slice(0, atMost * 2).replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, atMost);
}

function cleanPlace(raw: unknown): WorldPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  const place = raw as Record<string, unknown>;
  const name = words(place.name, 120);
  if (typeof place.key !== "string" || !PLACE_KEY.test(place.key) || !name || !KINDS.includes(place.kind as string)) {
    return null;
  }
  if (place.how !== "link" && place.how !== "names") return null;
  if (!finite(place.lat) || !finite(place.lon) || Math.abs(place.lat) > 90 || Math.abs(place.lon) > 180) return null;
  const box = place.bbox;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(finite)) return null;
  const [west, south, east, north] = box as [number, number, number, number];
  if (south > north || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) {
    return null;
  }
  return { key: place.key, name, kind: place.kind as WorldPlaceKind, how: place.how, lat: place.lat, lon: place.lon,
    bbox: [west, south, east, north] };
}

function cleanPin(raw: unknown): [number, number, string] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [lat, lon, name] = raw as unknown[];
  const said = words(name, 120);
  if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !said) return null;
  return [lat, lon, said];
}

/** One event, or null when it is not one (no id of the day, no words). */
export function cleanEvent(raw: unknown, day: string): WorldEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const event = raw as Record<string, unknown>;
  const text = words(event.text, 601);
  if (typeof event.id !== "string" || !WORLD_ID.test(event.id) || event.id.slice(3, 11) !== day.replace(/-/g, "")
    || !text) return null;
  const cited = (Array.isArray(event.cited) ? event.cited : []).map((name) => words(name, 60)).filter(Boolean).slice(0, 4);
  const topics: [string, boolean][] = [];
  // A topic is opened by its place in the list ("<id>/topic:<n>"): the list stops at the first one that is not one,
  // so that the places of those kept stay the engine's.
  for (const topic of Array.isArray(event.topics) ? event.topics.slice(0, 3) : []) {
    if (!Array.isArray(topic) || topic.length !== 2 || typeof topic[1] !== "boolean") break;
    const said = words(topic[0], 120);
    if (!said) break;
    topics.push([said, topic[1]]);
  }
  const links: [string, number][] = [];
  for (const link of Array.isArray(event.links) ? event.links.slice(0, 16) : []) {
    if (!Array.isArray(link) || link.length !== 2) continue;
    const said = words(link[0], 120), index = whole(link[1]);
    if (said && index !== null && index < 16) links.push([said, index]);
  }
  const places: WorldPlace[] = [];
  for (const one of Array.isArray(event.places) ? event.places.slice(0, 6) : []) {
    const place = cleanPlace(one);
    if (place && !places.some((held) => held.key === place.key)) places.push(place);
  }
  return { id: event.id, text, cited, topics, links, places, pin: cleanPin(event.pin) };
}

/**
 * The answer of GET /api/news/world, checked: null when it is not one. A day, group or event that is not one is
 * left out (an event id twice: the first stands); at most the ceilings, in the engine's order (newest day first).
 */
export function cleanWorld(raw: unknown): WorldToday | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  if (typeof answer.on !== "boolean" || typeof answer.today !== "string" || !DAY.test(answer.today)) return null;
  const enabled = answer.enabled === true;
  const state = (STATES.includes(answer.state as string) ? answer.state : "waiting") as WorldState;
  const read = finite(answer.read) && answer.read > 0 ? answer.read : null;
  const base = { on: answer.on, rev: whole(answer.rev) ?? 0, enabled, detail: words(answer.detail, 300), read,
    today: answer.today };
  if (!answer.on || !enabled) return { ...base, state: "off", read: null, days: [] };
  const days: WorldDay[] = [];
  const seen = new Set<string>();
  for (const rawDay of Array.isArray(answer.days) ? answer.days : []) {
    if (days.length === WORLD_DAYS_AT_MOST) break;
    if (typeof rawDay !== "object" || rawDay === null) continue;
    const day = (rawDay as Record<string, unknown>).day;
    if (typeof day !== "string" || !DAY.test(day) || days.some((held) => held.day === day)) continue;
    const groups: WorldGroup[] = [];
    let count = 0;
    const rawGroups = (rawDay as Record<string, unknown>).groups;
    for (const rawGroup of Array.isArray(rawGroups) ? rawGroups : []) {
      if (groups.length === WORLD_GROUPS_AT_MOST) break;
      if (typeof rawGroup !== "object" || rawGroup === null) continue;
      const group = rawGroup as Record<string, unknown>;
      const events: WorldEvent[] = [];
      for (const one of Array.isArray(group.events) ? group.events : []) {
        if (count === WORLD_EVENTS_AT_MOST) break;
        const event = cleanEvent(one, day);
        if (!event || seen.has(event.id)) continue;
        seen.add(event.id);
        events.push(event);
        count++;
      }
      if (events.length) groups.push({ name: words(group.name, 60), events });
    }
    days.push({ day, events: count, groups });
  }
  return { ...base, state, days };
}

/** What changes what the group shows: it is drawn again only when this does. */
export function worldKey(answer: WorldToday | null): string {
  if (!answer) return "";
  return JSON.stringify([answer.enabled, answer.days]);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
  "November", "December"];

function dayNumber(day: string): number {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, date) / 86_400_000;
}

/** A day's button: "Today", "Yesterday", else "Monday 14 December" (Wikipedia's days are UTC days). */
export function dayWords(day: string, today: string): string {
  const back = dayNumber(today) - dayNumber(day);
  if (back === 0) return "Today";
  if (back === 1) return "Yesterday";
  const date = new Date(dayNumber(day) * 86_400_000);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** The day the group opens on: today, or yesterday while today has no event yet ("Nothing yet for today"). */
export function firstDay(answer: WorldToday): { day: string | null; later: boolean } {
  const today = answer.days.find((one) => one.day === answer.today);
  if (today && today.events > 0) return { day: today.day, later: false };
  const earlier = answer.days.find((one) => one.day < answer.today && one.events > 0);
  if (earlier) return { day: earlier.day, later: true };
  return { day: today?.day ?? answer.days[0]?.day ?? null, later: Boolean(today) || answer.days.length === 0 };
}

/** A group's heading: Wikipedia's own words and how many ("Disasters and accidents (5)"); "Other" for none. */
export function groupWords(group: WorldGroup): string {
  return `${group.name || "Other"} (${group.events.length})`;
}

/** The topics above an event: "Sudanese civil war › Darfur campaign". */
export function topicWords(topics: [string, boolean][]): string {
  return topics.map(([said]) => said).join(" › ");
}

/** "Cited: AP, Reuters", or "" when it cites none. */
export function citedWords(cited: string[]): string {
  return cited.length ? `Cited: ${cited.join(", ")}` : "";
}

/** A place chip's screen-reader words and tooltip. */
export function chipLabel(place: WorldPlace): string {
  return `Show ${place.name} on the map`;
}

/** The event's place chips: at most WORLD_CHIPS_AT_MOST, in the engine's order (countries first). */
export function chipsOf(event: WorldEvent): WorldPlace[] {
  return event.places.slice(0, WORLD_CHIPS_AT_MOST);
}

/** A marker's tooltip: its first words and whose they are; "3 events at Kalimera: " before them for several. */
export function tipWords(text: string, day: string, today: string, count = 1, name = ""): string {
  const before = count > 1 ? `${count} events at ${name}: ` : "";
  const room = Math.max(20, WORLD_TIP_CHARS - before.length);
  const start = text.length > room ? `${text.slice(0, room - 1).trimEnd()}…` : text;
  const when = dayWords(day, today);
  return `${before}${start}\nWikipedia, ${when === "Today" || when === "Yesterday" ? when.toLowerCase() : when}`;
}

/** Where two markers count as one place: their points rounded to 3 decimals (about 100 m). */
const spotOf = (lat: number, lon: number): string => `${lat.toFixed(3)},${lon.toFixed(3)}`;

/**
 * The markers of one day: one per place with an event's marker (the events at one place together, the first one's
 * words on its tooltip), at most WORLD_MARKS_AT_MOST, in the page's order.
 */
export function marksOf(answer: WorldToday | null, day: string | null): WorldMark[] {
  const shown = answer?.days.find((one) => one.day === day);
  if (!answer || !shown) return [];
  const bySpot = new Map<string, { mark: WorldMark; text: string }>();
  for (const group of shown.groups) {
    for (const event of group.events) {
      if (!event.pin) continue;
      const [lat, lon, name] = event.pin;
      const spot = spotOf(lat, lon);
      const held = bySpot.get(spot);
      if (held) {
        held.mark.ids.push(event.id);
        continue;
      }
      if (bySpot.size === WORLD_MARKS_AT_MOST) continue;
      bySpot.set(spot, { mark: { id: event.id, ids: [event.id], lat, lon, name, tip: "", day: shown.day }, text: event.text });
    }
  }
  return [...bySpot.values()].map(({ mark, text }) => ({
    ...mark, tip: tipWords(text, shown.day, answer.today, mark.ids.length, mark.name),
  }));
}

/** Where the group stands, for the words in place of the list. */
export interface WorldShowState {
  loaded: boolean;
  failed: boolean;
  answer: WorldToday | null;
  /** The clock time of a moment, as the window shows it ("14:05"). */
  clock: (seconds: number) => string;
}

/** "in 60 min" or "in 2 h", as the engine said when it tries again ("...; trying again in 60 min"), else "later". */
export function retryWords(detail: string): string {
  const found = /trying again in ([0-9]{1,3} (?:min|h))\b/i.exec(detail);
  return found ? `in ${found[1]}` : "later";
}

/** The words in place of (or over) the list, or "" when the list says it all. */
export function worldWords(state: WorldShowState): string {
  const { answer } = state;
  if (!state.loaded || !answer) return state.failed ? "The engine did not answer. Trying again" : "Fetching World today from Wikipedia";
  if (!answer.enabled) return "World today is switched off. Switch it on in Settings > Sources";
  const held = answer.days.some((day) => day.events > 0);
  // The engine read the page but did not understand its layout (Wikipedia changed it): said so, not "not reached".
  const trouble = /not understood/i.test(answer.detail)
    ? "Wikipedia's page was not understood" : "Wikipedia could not be reached";
  if (answer.state === "error" && !held) return `${trouble}. Trying again ${retryWords(answer.detail)}`;
  if (answer.state === "stale") {
    return answer.read !== null
      ? `Showing the copy read at ${state.clock(answer.read)}. ${trouble} just now`
      : `${trouble} just now`;
  }
  if (!held) return answer.state === "waiting" ? "Fetching World today from Wikipedia" : "No events from Wikipedia in the last days";
  return "";
}
