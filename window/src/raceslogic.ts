// Races on the map (docs/ARCHITECTURE.md, "Races"): everything the window
// works out about them, plain reckoning with no page, tested without a
// browser. The engine decides each race's state from the published times;
// the window checks what it was sent, gathers the races of one track and
// weekend into one marker, and puts times into the PC's own time zone.
//
// Every word here came from a calendar by way of the engine and is shown with
// textContent only. No address is ever held: a stream is opened by the engine.

import { isHttps } from "./newslogic";
import type {
  Race, RaceNext, RaceSession, RaceState, RaceStatus, RaceStream, RaceTiming, SourceStatus,
} from "./protocol";

/** At most this many races are taken from one answer. */
export const RACES_AT_MOST = 200;
/** At most this many sessions of one race. */
export const SESSIONS_AT_MOST = 15;
/** Races closer than this, on days that overlap, share one marker. */
export const SAME_TRACK_KM = 1;
/** At most this many green rings move at once. */
export const MOVING_RINGS_AT_MOST = 20;
/** Tags joined on one marker; with more, the first and "+N". */
export const TAGS_JOINED_AT_MOST = 3;

const ID = /^r:[a-z0-9-]{1,24}:[a-z0-9-]{1,48}$/;
const SERIES_ID = /^[a-z0-9-]{1,24}$/;
const SOURCE_ID = /^[a-z0-9-]{1,24}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATES: readonly RaceState[] = ["upcoming", "weekend", "now", "done"];
const STATUSES: readonly RaceStatus[] = ["confirmed", "provisional", "tbc", "cancelled"];
const SESSION_KINDS: readonly RaceSession["kind"][] = ["practice", "qualifying", "race"];
const TIMINGS: readonly RaceTiming[] = ["live", "result", "none"];

/** One plain line: control characters out, white space folded, at most `atMost` characters. */
function line(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, atMost);
}
const lineOrNull = (value: unknown, atMost: number): string | null => line(value, atMost) || null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A real calendar day, YYYY-MM-DD. */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function cleanSession(raw: unknown): RaceSession | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const name = line(row.name, 40);
  if (!name || !finite(row.start) || !finite(row.minutes) || row.minutes <= 0 || row.minutes > 48 * 60) return null;
  const kind = SESSION_KINDS.includes(row.kind as RaceSession["kind"]) ? row.kind as RaceSession["kind"] : "practice";
  return { name, kind, start: row.start, minutes: row.minutes };
}

function cleanStream(raw: unknown): RaceStream | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const channel = line(row.channel, 60);
  if (!channel || (row.free !== "races" && row.free !== "practice")) return null;
  return {
    channel, free: row.free, open: row.open === true, blocked_in: lineOrNull(row.blocked_in, 60),
    site: line(row.site, 60) || "www.youtube.com",
  };
}

/** One race as the page uses it, or null for something that is not a race at all. */
export function cleanRace(raw: unknown): Race | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const name = line(row.name, 80);
  const tag = line(row.tag, 12);
  if (typeof row.id !== "string" || !ID.test(row.id) || !name || !tag) return null;
  if (typeof row.series !== "string" || !SERIES_ID.test(row.series)) return null;
  // No point at all (both null) is a race in the list with no flag; anything else must be a real point.
  const pointless = row.lat === null && row.lon === null;
  if (!pointless && (!finite(row.lat) || !finite(row.lon) || Math.abs(row.lat) > 90 || Math.abs(row.lon) > 180)) {
    return null;
  }
  if (!finite(row.start) || !finite(row.end) || row.end < row.start) return null;
  if (!isDay(row.first_day) || !isDay(row.last_day) || row.last_day < row.first_day) return null;
  if (!STATES.includes(row.state as RaceState)) return null;
  const sessions = (Array.isArray(row.sessions) ? row.sessions : []).slice(0, SESSIONS_AT_MOST)
    .map(cleanSession).filter((session): session is RaceSession => session !== null)
    .sort((a, b) => a.start - b.start);
  const status = STATUSES.includes(row.status as RaceStatus) ? row.status as RaceStatus : "confirmed";
  return {
    id: row.id, series: row.series, tag, series_name: line(row.series_name, 60) || tag,
    kind: row.kind === "rally" ? "rally" : "circuit",
    name,
    place: lineOrNull(row.place, 80), country: lineOrNull(row.country, 80),
    lat: pointless ? null : row.lat as number, lon: pointless ? null : row.lon as number,
    located: row.located === "circuit" ? "circuit" : "source",
    first_day: row.first_day, last_day: row.last_day,
    start: row.start, end: row.end,
    sessions,
    status,
    // A cancelled event is never "now" (the engine says so too; checked again).
    state: status === "cancelled" && row.state === "now" ? "weekend" : row.state as RaceState,
    on_now: status === "cancelled" ? null : lineOrNull(row.on_now, 40),
    // Nor is its stream ever offered.
    stream: (() => {
      const stream = cleanStream(row.stream);
      return stream && status === "cancelled" ? { ...stream, open: false } : stream;
    })(),
    // An engine older than the standings sends none: no live timing.
    timing: TIMINGS.includes(row.timing as RaceTiming) ? row.timing as RaceTiming : "none",
    credit: line(row.credit, 240),
    credit_link: isHttps(row.credit_link) ? row.credit_link : null,
    source_id: typeof row.source_id === "string" && SOURCE_ID.test(row.source_id) ? row.source_id : row.id.split(":")[1]!,
    read_at: finite(row.read_at) ? row.read_at : null,
    checked: isDay(row.checked) ? row.checked : null,
  };
}

/** Every race of an answer, checked once more: at most 200, each id once, in the order of their start. */
export function cleanRaces(raw: unknown): Race[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const races: Race[] = [];
  for (const one of raw.slice(0, RACES_AT_MOST * 2)) {
    const race = cleanRace(one);
    if (!race || seen.has(race.id)) continue;
    seen.add(race.id);
    races.push(race);
    if (races.length === RACES_AT_MOST) break;
  }
  return races.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The next event after the 30 days, or null. */
export function cleanNext(raw: unknown): RaceNext | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const name = line(row.name, 80);
  if (typeof row.id !== "string" || !ID.test(row.id) || !name || !finite(row.start)) return null;
  return { id: row.id, name, tag: line(row.tag, 12), start: row.start, first_day: isDay(row.first_day) ? row.first_day : null };
}

// ---------------------------------------------------------------- markers

/** The order a marker lists its races in, and which state a joined marker shows: "now" first. */
const STATE_RANK: Record<RaceState, number> = { now: 0, weekend: 1, upcoming: 2, done: 3 };

/** One marker on the map: the races of one track and weekend. */
export interface RaceSpot {
  /** The first race's id: stays the same while that race is on the map. */
  key: string;
  /** Its races, in state order ("now" first), then by start. */
  races: Race[];
  lat: number; lon: number;
  /** The most pressing state of its races. */
  state: RaceState;
  /** "F1 · F2", or "F1 +3". */
  tag: string;
}

/** Great-circle distance in km (right across the 180 degree line as well). */
export function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

const overlaps = (a: Race, b: Race): boolean => a.first_day <= b.last_day && b.first_day <= a.last_day;
const byState = (a: Race, b: Race): number =>
  STATE_RANK[a.state] - STATE_RANK[b.state] || a.start - b.start || (a.id < b.id ? -1 : 1);

/** The tags in the order of the series table of docs/ARCHITECTURE.md ("Races"). */
const TAG_ORDER: readonly string[] = ["F1", "F2", "F3", "F1A", "FE", "INDY", "MotoGP", "GT3", "GT4", "IMSA", "WEC", "NASCAR", "WRC"];

/** The series tags of a marker: "F1", "F1 · F2", "F1 · F2 · F3", or with more than three "F1 +3". Each tag once. */
export function tagOf(races: readonly Pick<Race, "tag">[]): string {
  // In the order of the series table (F1 before F2), whatever order the races come in.
  const rank = (tag: string): number => (TAG_ORDER.includes(tag) ? TAG_ORDER.indexOf(tag) : TAG_ORDER.length);
  const tags = [...new Set(races.map((race) => race.tag))].sort((a, b) => rank(a) - rank(b));
  if (tags.length > TAGS_JOINED_AT_MOST) return `${tags[0]} +${tags.length - 1}`;
  return tags.join(" · ");
}

/** What the marker's tag says: with "NOW" while a session is scheduled to be running. */
export function labelOf(spot: Pick<RaceSpot, "tag" | "state">): string {
  return spot.state === "now" ? `${spot.tag} · NOW` : spot.tag;
}

/**
 * One marker per track and weekend: races within 1 km of each other whose
 * days overlap share it (F1 with F2, F3 and F1 Academy is common). The same
 * track on another weekend is another marker.
 */
export function spotsOf(races: readonly Race[]): RaceSpot[] {
  type Placed = Race & { lat: number; lon: number };
  const groups: Placed[][] = [];
  // A race with no point (an automatic round the calendar placed nowhere) has no marker.
  const placed = races.filter((race): race is Placed => race.lat !== null && race.lon !== null);
  for (const race of [...placed].sort(byState)) {
    const group = groups.find((members) => members.some((other) => overlaps(other, race)
      && kmBetween(other.lat, other.lon, race.lat, race.lon) <= SAME_TRACK_KM));
    if (group) group.push(race);
    else groups.push([race]);
  }
  return groups.map((members) => {
    const head = members[0]!;
    const state = members.reduce<RaceState>((best, race) =>
      (STATE_RANK[race.state] < STATE_RANK[best] ? race.state : best), head.state);
    return { key: head.id, races: members, lat: head.lat, lon: head.lon, state, tag: tagOf(members) };
  });
}

/** How a marker of each state is drawn (the engine decides the state; the window draws it). */
export interface RaceLook {
  /** The flag's opacity, 0..1. */
  opacity: number;
  /** none; one still white ring; a green ring that pulses (a still double green ring with reduced motion). */
  ring: "none" | "still" | "pulse";
  /** A small tick: the race is over. */
  tick: boolean;
}

export function looksOf(state: RaceState): RaceLook {
  switch (state) {
    case "now": return { opacity: 1, ring: "pulse", tick: false };
    case "weekend": return { opacity: 1, ring: "still", tick: false };
    case "done": return { opacity: 0.45, ring: "none", tick: true };
    default: return { opacity: 0.55, ring: "none", tick: false };
  }
}

/** The green pulse: born, grows and fades once every this many milliseconds. */
export const PULSE_PERIOD_MS = 2000;

/** How far the pulse has grown (0..1) and how strong it still is (1..0) at a moment. */
export function pulseAt(timeMs: number): { grow: number; alpha: number } {
  const phase = (((timeMs % PULSE_PERIOD_MS) + PULSE_PERIOD_MS) % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
  return { grow: 1 - (1 - phase) ** 2, alpha: (1 - phase) ** 1.5 };
}

// ---------------------------------------------------------------- words

/** The PC's own time zone, by name ("Europe/Helsinki"). */
export function zoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "the PC's own";
  } catch {
    return "the PC's own";
  }
}

/** Formats in the PC's time zone (`zone` undefined) or in the one named (for the tests). */
function formats(zone?: string) {
  const options = zone ? { timeZone: zone } : {};
  return {
    day: new Intl.DateTimeFormat("en-GB", { ...options, weekday: "short", day: "numeric", month: "short" }),
    time: new Intl.DateTimeFormat("en-GB", { ...options, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    date: new Intl.DateTimeFormat("en-CA", { ...options, year: "numeric", month: "2-digit", day: "2-digit" }),
  };
}
/** The days as given (a calendar day, not a moment): never moved into another zone. */
const asGiven = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const asGivenYear = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric",
});
const noonOf = (day: string): Date => new Date(`${day}T12:00:00Z`);
/** "Thu 21 Jan": a day (YYYY-MM-DD) as the series gives it, in no time zone. */
const givenDay = (day: string): string => asGiven.format(noonOf(day)).replace(",", "");

/** "Sat 19 Dec", a moment in the PC's time zone (or `zone`). */
export function dayWords(seconds: number, zone?: string): string {
  return formats(zone).day.format(new Date(seconds * 1000)).replace(",", "");
}

/** "14:00", a moment in the PC's time zone (or `zone`), 24 hours. */
export function timeWords(seconds: number, zone?: string): string {
  return formats(zone).time.format(new Date(seconds * 1000));
}

/** The calendar day (YYYY-MM-DD) of a moment in the PC's time zone (or `zone`). */
function localDay(seconds: number, zone?: string): string {
  return formats(zone).date.format(new Date(seconds * 1000));
}

/** Whole calendar days from `now` to `then`, in the PC's time zone (or `zone`). */
export function daysUntil(then: number, now: number, zone?: string): number {
  const a = Date.parse(`${localDay(now, zone)}T00:00:00Z`);
  const b = Date.parse(`${localDay(then, zone)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** The days of an event as the series gives them: "Fri 4 to Sun 6 Dec", "Mon 30 Nov to Tue 1 Dec", "Sun 6 Dec". */
export function daysWords(race: Pick<Race, "first_day" | "last_day">): string {
  const first = noonOf(race.first_day), last = noonOf(race.last_day);
  const clean = (text: string): string => text.replace(",", "");
  if (race.first_day === race.last_day) return clean(asGiven.format(last));
  if (race.first_day.slice(0, 4) !== race.last_day.slice(0, 4)) {
    return `${clean(asGivenYear.format(first))} to ${clean(asGivenYear.format(last))}`;
  }
  if (race.first_day.slice(0, 7) === race.last_day.slice(0, 7)) {
    // "Fri 4": the weekday and the day, the month once at the end.
    const parts = asGiven.formatToParts(first);
    const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
    const day = parts.find((part) => part.type === "day")?.value ?? "";
    return `${weekday} ${day} to ${clean(asGiven.format(last))}`;
  }
  return `${clean(asGiven.format(first))} to ${clean(asGiven.format(last))}`;
}

/** The UTC calendar day (YYYY-MM-DD) of a moment. */
const utcDay = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);

/**
 * The days of an event, for the race form and the hover. When its days were
 * worked out from its session times (an automatic calendar: they are the UTC
 * days of its first and last session), the days of those sessions in the PC's
 * own zone (or `zone`), so that they agree with the session rows under them.
 * Otherwise (typed by hand) the days as the series gives them.
 */
export function eventDaysWords(race: Pick<Race, "first_day" | "last_day" | "sessions">, zone?: string): string {
  const first = race.sessions[0], last = race.sessions[race.sessions.length - 1];
  if (first && last && race.first_day === utcDay(first.start) && race.last_day === utcDay(last.start)) {
    return daysWords({ first_day: localDay(first.start, zone), last_day: localDay(last.start, zone) });
  }
  return daysWords(race);
}

/** A session is scheduled to be running at `now` (its start, plus its usual length). */
export const sessionOn = (session: RaceSession, now: number): boolean =>
  now >= session.start && now < session.start + session.minutes * 60;

/**
 * The state in words, for the hover card (the PC's own time, or `zone`):
 * "Scheduled now: Race, started 14:00", "Next: Qualifying, Sat 18:00",
 * "In 12 days, Sat 19 Dec", "Finished Sun 6 Dec". Never "live".
 */
export function whenWords(race: Race, now: number, zone?: string): string {
  // An event without session times (typed by hand) is named by its days as the series gives them:
  // its `start` and `end` are widened by 12 hours, because its track's time zone is not known.
  const timed = race.sessions.length > 0;
  const firstWords = timed ? dayWords(race.start, zone) : givenDay(race.first_day);
  if (race.status === "cancelled") return `Cancelled. It was to start ${firstWords}`;
  const on = race.sessions.find((session) => sessionOn(session, now));
  if (race.state === "now") {
    if (on) return `Scheduled now: ${on.name}, started ${timeWords(on.start, zone)}`;
    return race.on_now ? `Scheduled now: ${race.on_now}` : "Scheduled now";
  }
  if (race.state === "done") return `Finished ${timed ? dayWords(race.end, zone) : givenDay(race.last_day)}`;
  const next = race.sessions.find((session) => session.start > now);
  if (race.state === "weekend") {
    if (next) return `Next: ${next.name}, ${dayWords(next.start, zone)} ${timeWords(next.start, zone)}`;
    return `Race weekend: ${eventDaysWords(race, zone)}`;
  }
  const days = timed ? daysUntil(race.start, now, zone)
    : Math.round((Date.parse(`${race.first_day}T00:00:00Z`) - Date.parse(`${localDay(now, zone)}T00:00:00Z`)) / 86_400_000);
  const when = firstWords;
  if (days <= 0) return `Today, ${when}`;
  if (days === 1) return `Tomorrow, ${when}`;
  return `In ${days} days, ${when}`;
}

/** One row of the sessions list: "Sun 6 Dec", "17:00", "Race"; past rows are dimmed, the one on now is marked. */
export interface SessionRow { day: string; time: string; name: string; when: "past" | "now" | "later"; }

export function sessionRows(race: Race, now: number, zone?: string): SessionRow[] {
  return race.sessions.map((session) => ({
    day: dayWords(session.start, zone),
    time: timeWords(session.start, zone),
    name: session.name,
    when: sessionOn(session, now) && race.status !== "cancelled" ? "now"
      : session.start + session.minutes * 60 <= now ? "past" : "later",
  }));
}

/** The words of a status that is not "confirmed", for the badge; null for a confirmed event. */
export function statusWords(status: RaceStatus): string | null {
  switch (status) {
    case "provisional": return "Provisional";
    case "tbc": return "To be confirmed";
    case "cancelled": return "Cancelled";
    default: return null;
  }
}

/** A typed event without session times says so in one line. */
export const NO_TIMES_WORDS = "Session times are not known to Planeteer - MAATS: see the series' own site.";
/** A rally's marker stands on its service park town. */
export const RALLY_WORDS = "A rally: the stages are spread over the roads around this town.";
/** Why the Watch button is greyed out. */
export const WATCH_WAIT_WORDS = "The button works on the race weekend";

/** Where the race is: "Yas Marina Circuit, United Arab Emirates" (or what is known of it). */
export function whereWords(race: Pick<Race, "place" | "country">): string {
  return [race.place, race.country].filter(Boolean).join(", ");
}

/** The Watch button, or null where the series does not stream for free on YouTube. */
export interface WatchOffer { label: string; enabled: boolean; note: string; }

export function watchOffer(race: Race): WatchOffer | null {
  const stream = race.stream;
  if (!stream) return null;
  const practice = stream.free === "practice";
  const blocked = stream.blocked_in ? ` (here: ${stream.blocked_in})` : "";
  return {
    label: practice ? "Watch practice on YouTube" : "Watch on YouTube",
    enabled: stream.open && race.status !== "cancelled",
    note: `Free ${practice ? "practice " : ""}stream on the series' YouTube channel (${stream.channel}). `
      + `May be blocked in some countries${blocked}. If nothing is live, the channel page opens.`,
  };
}

/** "Last read 2 hours ago": how long ago an automatic calendar was read. Null for a typed event. */
export function readWords(readAt: number | null, now: number): string | null {
  if (readAt === null) return null;
  const minutes = Math.max(0, Math.floor((now - readAt) / 60));
  if (minutes < 1) return "Last read just now";
  if (minutes < 60) return `Last read ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Last read ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `Last read ${Math.floor(hours / 24)} days ago`;
}

/** "Checked 3 Dec 2026", for a typed event whose credit does not already say it. */
export function checkedWords(race: Pick<Race, "checked" | "credit">): string | null {
  if (!race.checked || /checked/i.test(race.credit)) return null;
  return `Checked ${asGivenYear.format(noonOf(race.checked)).replace(/^\w+,? /, "")}`;
}

/**
 * The note over the map while the layer is on and no race is within the 30
 * days; null otherwise (and before the engine has answered at all).
 */
export function noteWords(answered: boolean, races: readonly Race[], next: RaceNext | null, zone?: string): string | null {
  if (!answered || races.length > 0) return null;
  if (!next) return "No race calendar has been read yet";
  // The engine sends `first_day` only for an event without session times (typed by hand): that day
  // as the series gives it, since such an event's `start` is 12 hours early. With session times,
  // the day of its first session in the PC's own zone.
  const day = next.first_day ? givenDay(next.first_day) : dayWords(next.start, zone);
  return `No race in the next 30 days. Next: ${next.name}${next.tag ? ` (${next.tag})` : ""}, ${day}`;
}

const racesOf = (sources: readonly SourceStatus[]): SourceStatus[] => sources.filter((source) => source.kind === "races");

/** What the Races switch says under its name while it is on: "loading", "2 now", or how many races are on the map. */
export function switchWords(races: readonly Race[], sources: readonly SourceStatus[]): string {
  if (races.length === 0 && racesOf(sources).some((source) => source.state === "connecting")) return "loading";
  const now = races.filter((race) => race.state === "now").length;
  return now > 0 ? `${now} now` : String(races.length);
}

/** The Races light's word for sources that answer: published schedules, never "live". */
export const RACES_ANSWERING = "answering";
/** What the Races light's tooltip always says. */
export const RACES_TIP = "Race times are published schedules. Standings show only where a series' timing may be shown.";
