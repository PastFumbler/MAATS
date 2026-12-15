// The weather under the pointer's plain rules (docs/ARCHITECTURE.md, "Weather under the pointer"): when the
// pointer counts as resting, the square a spot is rounded to, the card's words in the user's units, and the
// window's own small memory of answers. No DOM here: wxhere.ts does the showing.

import type { Settings, WeatherHere } from "./protocol";
import { ago, course, temperature, windSpeed } from "./ui/format";
import { offsetWords } from "./zonelogic";

/** The pointer must stay this long ... */
export const REST_MS = 700;
/** ... within this many pixels of where it stopped, before the weather there is asked. */
export const STILL_PX = 4;
/** Nothing is shown this long while the answer is awaited; then the waiting words. */
export const WAIT_WORDS_AFTER_MS = 400;
/** The square a spot is rounded to, in degrees: the engine's CELL (about 5 km). */
export const CELL = 0.05;
/** An answer is good for this long after it was read (as in the engine). */
export const KEPT_MS = 15 * 60 * 1000;
/** Squares the window remembers. */
export const KEPT_MOST = 32;
/** How often the card's "Read ... ago" line is brought up to date. */
export const AGE_EVERY_MS = 30_000;

export const WAITING_WORDS = "Reading the weather here…";

type Units = Settings["units"];

/** Python's round(): a half goes to the even number (Math.round sends it up), so a spot on a square's edge is filed as the engine files it. */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const part = value - floor;
  if (part > 0.5) return floor + 1;
  if (part < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** "60.20,24.95": the square a spot lies in, rounded the engine's way (longitudes go round; the poles are squares too). */
export function cellKey(lat: number, lon: number): string {
  // The spot as it is sent to the engine (api.ts: four decimals), so that both file it under the same square.
  const clampedLat = Math.max(-89.95, Math.min(89.95, Number(lat.toFixed(4))));
  // Python's (lon + 180) % 360 - 180, to the last bit (adding 360 first, as Math would, can round differently).
  const turned = (Number(lon.toFixed(4)) + 180) % 360;
  const wrapped = (turned < 0 ? turned + 360 : turned) - 180;
  let cellLat = roundHalfEven(clampedLat / CELL) * CELL;
  let cellLon = roundHalfEven(wrapped / CELL) * CELL;
  if (cellLon >= 180 - 1e-9) cellLon -= 360;
  // Never "-0.00".
  if (Math.abs(cellLat) < 1e-9) cellLat = 0;
  if (Math.abs(cellLon) < 1e-9) cellLon = 0;
  return `${cellLat.toFixed(2)},${cellLon.toFixed(2)}`;
}

/** Has the pointer moved far enough from where it rested to count as moving? */
export function movedFar(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) > STILL_PX;
}

export interface Wanting {
  /** The Weather switch of the left toolbar. */
  weatherOn: boolean;
  /** The last pointer was a finger (a long press there is a drag or a zoom). */
  touch: boolean;
  /** Mouse buttons held down (a drag). */
  buttons: number;
  /** The map is moving (dragged, zoomed, followed, spun or flown). */
  moving: boolean;
  /** The pointer is on the map: the flat map, or the near side of the ball (not space beside it). */
  onMap: boolean;
}

/** Whether the weather under a resting pointer is wanted now. */
export function wantsWeatherHere(now: Wanting): boolean {
  return now.weatherOn && !now.touch && now.buttons === 0 && !now.moving && now.onMap;
}

const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

/** The card's first line: "12.4 °C, Light rain" (either part alone when the other is unknown). */
export function hereTitle(answer: WeatherHere, units: Units): string {
  const parts: string[] = [];
  if (known(answer.temp_c)) parts.push(temperature(answer.temp_c, units));
  if (answer.text) parts.push(answer.text);
  return parts.join(", ") || "Weather here";
}

const localClock = new Intl.DateTimeFormat(undefined, {
  weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
});

/**
 * "Tue 03:15 (UTC+9)": the time at the spot now, in the PC's own 12 or 24 hour style, its offset written as the
 * clock's tooltip writes it (zonelogic.ts); null when its zone is unknown.
 */
export function localTimeWords(nowS: number, offsetS: number | null | undefined): string | null {
  if (!known(offsetS)) return null;
  return `${localClock.format(new Date((nowS + offsetS) * 1000))} (${offsetWords(Math.round(offsetS / 60))})`;
}

/** The card's rows, in the user's units; a row whose value is unknown is left out. */
export function hereRows(answer: WeatherHere, units: Units, nowS: number): [string, string][] {
  const rows: [string, string][] = [];
  if (known(answer.feels_c)) rows.push(["Feels like", temperature(answer.feels_c, units)]);
  if (known(answer.wind_kmh)) {
    const speedWords = windSpeed(answer.wind_kmh, units);
    // The direction it blows from, as the readout's tip says it: "Wind from  SW 225°, 24 km/h".
    rows.push(known(answer.wind_deg) ? ["Wind from", `${course(answer.wind_deg)}, ${speedWords}`] : ["Wind", speedWords]);
  }
  if (known(answer.gust_kmh)) rows.push(["Gusts", windSpeed(answer.gust_kmh, units)]);
  if (known(answer.rain_pct)) rows.push(["Rain chance", `${Math.round(answer.rain_pct)}%`]);
  if (known(answer.humidity_pct)) rows.push(["Humidity", `${Math.round(answer.humidity_pct)}%`]);
  const local = localTimeWords(nowS, answer.utc_offset_s);
  if (local) rows.push(["Local time", local]);
  return rows;
}

/** "Read 3 min ago, for about 5 km around" (", test weather" with --source fake). */
export function hereFoot(answer: WeatherHere, nowS: number, fake: boolean): string {
  const read = known(answer.at) ? `Read ${ago(nowS - answer.at)}` : "Read just now";
  return `${read}, for about 5 km around${fake ? ", test weather" : ""}`;
}

/** The one sentence the card shows instead of the weather, or null when there is weather (or nothing) to show. */
export function hereMessage(answer: WeatherHere): string | null {
  if (answer.state === "paused") {
    // "hour": the hour's share of the free limits is used up, and it comes back within the hour.
    return (answer.why === "hour"
      ? "Weather here is paused for a little while to stay inside Open-Meteo's free limits. "
      : "Weather here is paused for today to stay inside Open-Meteo's free daily limit. ")
      + "The top strip may still show the area's weather.";
  }
  if (answer.state === "failed") {
    const minutes = Math.max(1, Math.ceil((answer.retry_s ?? 60) / 60));
    return `The weather here could not be read just now. Trying again in ${minutes} min.`;
  }
  return null;
}

/** The window's own memory of answers: the last KEPT_MOST squares, each good until KEPT_MS after it was read. */
export class HereMemory {
  private readonly kept = new Map<string, { answer: WeatherHere; until: number }>();

  remember(key: string, answer: WeatherHere, nowMs: number): void {
    const readMs = known(answer.at) ? answer.at * 1000 : nowMs;
    this.kept.delete(key);
    this.kept.set(key, { answer, until: readMs + KEPT_MS });
    while (this.kept.size > KEPT_MOST) this.kept.delete(this.kept.keys().next().value!);
  }

  recall(key: string, nowMs: number): WeatherHere | null {
    const found = this.kept.get(key);
    if (!found) return null;
    if (nowMs >= found.until) {
      this.kept.delete(key);
      return null;
    }
    // The newest used last: the oldest goes first.
    this.kept.delete(key);
    this.kept.set(key, found);
    return found.answer;
  }

  get size(): number {
    return this.kept.size;
  }

  clear(): void {
    this.kept.clear();
  }
}
