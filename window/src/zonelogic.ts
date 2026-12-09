// The time at the middle of the map (docs/ARCHITECTURE.md, "The clock"): the
// words of the top strip's third time. Plain reckoning, no page: tested by
// zonelogic.test.ts. Which time zone a point lies in is ui/topstrip.ts's (the
// package @photostructure/tz-lookup); the clock itself is the browser's own
// (Intl.DateTimeFormat with that zone, daylight saving time and all).

/** A view wider or taller than this (or the whole world) has only its middle: the engine's weather rule (weather.py WIDE_KM). */
export const WIDE_KM = 1500;
const KM_PER_DEGREE = 111.32;
/** As far north and south as the map goes. */
const MAX_LATITUDE = 85.05;
/**
 * South of this (the Antarctic Treaty's line) there are no time zones of a country's own: the zone data gives
 * some of it to the nearest mainland's zone ("Africa/Johannesburg", "Australia/Perth"), which the strip would
 * read as that city. There the strip says "Antarctica", unless the zone is a station's own ("Antarctica/...").
 */
export const ANTARCTIC_LATITUDE = -60;

/** A nautical zone (out at sea, or at a pole): "Etc/GMT+2", "Etc/GMT", "Etc/UTC". */
export function isSeaZone(zone: string): boolean {
  return /^Etc\//.test(zone);
}

/**
 * The short word for a zone in the strip: the place it is named after ("Asia/Tokyo": "Tokyo",
 * "America/Argentina/Buenos_Aires": "Buenos Aires"), or "Sea" for a nautical zone.
 */
export function zoneLabel(zone: string): string {
  if (isSeaZone(zone)) return "Sea";
  const last = zone.split("/").at(-1) ?? "";
  const words = last.replace(/_/g, " ").trim();
  return words || zone;
}

/** Whether a point in a zone is in Antarctica and its zone named after somewhere else (ANTARCTIC_LATITUDE). */
export function isBorrowedAntarctic(zone: string, lat: number): boolean {
  return lat < ANTARCTIC_LATITUDE && !isSeaZone(zone) && !zone.startsWith("Antarctica/");
}

/** The strip's word for the middle of the map: its zone's (zoneLabel), or "Antarctica" (isBorrowedAntarctic). */
export function centreLabel(zone: string, lat: number): string {
  return isBorrowedAntarctic(zone, lat) ? "Antarctica" : zoneLabel(zone);
}

/** How far a zone is from UTC at a moment, in minutes (east positive), as the browser's own zone data has it; null if it does not know the zone. */
export function zoneOffsetMinutes(zone: string, at: Date): number | null {
  let name: string | undefined;
  try {
    name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(at).find((part) => part.type === "timeZoneName")?.value;
  } catch {
    return null;
  }
  if (name === undefined) return null;
  if (name === "GMT" || name === "UTC") return 0;
  const found = /^(?:GMT|UTC)([+−-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
  if (!found) return null;
  const minutes = Number(found[2]) * 60 + Number(found[3] ?? 0);
  return found[1] === "+" ? minutes : -minutes;
}

/** "UTC+0", "UTC+9", "UTC+5:30", "UTC−2" (a true minus sign). */
export function offsetWords(minutes: number): string {
  if (minutes === 0) return "UTC+0";
  const sign = minutes > 0 ? "+" : "−";
  const whole = Math.abs(minutes);
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
}

/**
 * Whether a view ([west, south, east, north], degrees) is too wide for its middle to say much: the whole
 * world, or wider or taller than WIDE_KM (the weather readout's rule).
 */
export function isWideView(bbox: readonly [number, number, number, number]): boolean {
  const [west, rawSouth, east, rawNorth] = bbox;
  if (![west, rawSouth, east, rawNorth].every(Number.isFinite)) return true;
  if (Math.abs(east - west) >= 360) return true;
  const south = Math.max(rawSouth, -MAX_LATITUDE);
  const north = Math.min(rawNorth, MAX_LATITUDE);
  let span = east - west;
  if (span < 0) span += 360;
  const wideKm = span * KM_PER_DEGREE * Math.cos(((south + north) / 2) * Math.PI / 180);
  const tallKm = (north - south) * KM_PER_DEGREE;
  return Math.max(wideKm, tallKm) > WIDE_KM;
}

/**
 * The tooltip of the third time: which zone, how far from UTC, and that it is the middle of the map's.
 * "Time at the middle of the map: Asia/Tokyo, UTC+9." Out at sea: the nautical zone, and that it is one.
 * In Antarctica on another place's zone (isBorrowedAntarctic): that zone, and that the stations keep their own.
 * A wide view says that the middle is all it is.
 */
export function centreTip(zone: string, minutes: number | null, wide: boolean, lat = 0): string {
  const offset = minutes === null ? "" : `, ${offsetWords(minutes)}`;
  let where = `${zone}${offset}.`;
  if (isSeaZone(zone)) where = `at sea, the nautical time zone ${zone}${offset}.`;
  else if (isBorrowedAntarctic(zone, lat)) {
    where = `Antarctica, on the time of ${zone}${offset}.`
      + " Antarctica has no time zones of its own: each station keeps the time it chooses.";
  }
  const scope = wide ? " The view is wide: this is the time at its middle only." : "";
  return `Time at the middle of the map: ${where}${scope}`;
}
