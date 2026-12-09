// The sun's place and the night side (docs/ARCHITECTURE.md, "Day and night"):
// where the sun stands overhead at a moment (the subsolar point), how high it
// stands anywhere else, how dark the map is there, how bright a city's lights
// are, and the pictures of the night side the map draws. Pure functions:
// tested without a browser in sunlogic.test.ts.
//
// The sun's place follows NOAA's solar calculator (after Jean Meeus,
// "Astronomical Algorithms"): its declination and the equation of time, good
// to about 0.01 degree for this century. The air's bending of light near the
// horizon (refraction, about half a degree) is left out: the twilight band is
// many degrees wide and that half degree cannot be seen in it.

import { clockWords } from "./wxlogic";

const DEGREES = Math.PI / 180;
const DAY_MS = 86_400_000;
/** Julian day of 1 January 1970, 00:00 UTC, and of 1 January 2000, 12:00 (J2000). */
const UNIX_EPOCH_JD = 2_440_587.5;
const J2000 = 2_451_545;

/** Where the sun stands overhead, and the two figures it is worked out from. */
export interface Subsolar {
  /** Longitude (-180 to 180) and latitude (the declination) of the point under the sun, in degrees. */
  lon: number; lat: number;
  /** The equation of time: true solar time minus mean solar time, in minutes. */
  equationOfTime: number;
  /** How far the sun is from the earth's centre, in astronomical units (1 au = 149,597,871 km; Meeus eq. 25.5). */
  au: number;
}

const mod360 = (value: number): number => ((value % 360) + 360) % 360;

/** A longitude brought into -180 (included) to 180 (left out). */
export function wrap180(lon: number): number {
  const turned = mod360(lon + 180) - 180;
  return turned === 180 ? -180 : turned;
}

/** The point under the sun at a moment (milliseconds since 1970, UTC). */
export function subsolar(ms: number): Subsolar {
  const t = (ms / DAY_MS + UNIX_EPOCH_JD - J2000) / 36525;            // Julian centuries since J2000
  const meanLongitude = mod360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = meanAnomaly * DEGREES;
  const centre = Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * m) * (0.019993 - 0.000101 * t) + Math.sin(3 * m) * 0.000289;
  const node = (125.04 - 1934.136 * t) * DEGREES;
  const apparentLongitude = (meanLongitude + centre - 0.00569 - 0.00478 * Math.sin(node)) * DEGREES;
  const meanObliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = (meanObliquity + 0.00256 * Math.cos(node)) * DEGREES;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongitude)) / DEGREES;
  const y = Math.tan(obliquity / 2) ** 2;
  const l0 = meanLongitude * DEGREES;
  const equationOfTime = 4 / DEGREES * (y * Math.sin(2 * l0) - 2 * eccentricity * Math.sin(m)
    + 4 * eccentricity * y * Math.sin(m) * Math.cos(2 * l0) - 0.5 * y * y * Math.sin(4 * l0)
    - 1.25 * eccentricity * eccentricity * Math.sin(2 * m));
  // The sun is overhead where the true solar time is noon: 720 minutes = UTC minutes + equation of time + 4 x longitude.
  const minutes = (((ms % DAY_MS) + DAY_MS) % DAY_MS) / 60_000;
  // Its distance from the true anomaly (the mean anomaly and the equation of the centre).
  const au = 1.000001018 * (1 - eccentricity * eccentricity) / (1 + eccentricity * Math.cos(m + centre * DEGREES));
  return { lon: wrap180((720 - minutes - equationOfTime) / 4), lat: declination, equationOfTime, au };
}

/** The sun's sine and cosine of its declination, kept for working out many points with one sun. */
export interface Sun { lon: number; sinLat: number; cosLat: number; }

export function sunOf(point: Subsolar): Sun {
  return { lon: point.lon, sinLat: Math.sin(point.lat * DEGREES), cosLat: Math.cos(point.lat * DEGREES) };
}

/** How high the sun stands at a place, in degrees (negative: below the horizon). */
export function sunAltitude(sun: Sun, lon: number, lat: number): number {
  const phi = lat * DEGREES;
  const sine = Math.sin(phi) * sun.sinLat + Math.cos(phi) * sun.cosLat * Math.cos((lon - sun.lon) * DEGREES);
  return Math.asin(Math.max(-1, Math.min(1, sine))) / DEGREES;
}

/**
 * The latitude where the sun is on the horizon at a longitude (the line
 * between day and night), or null on the day of an equinox, when that line
 * runs through the poles and stands on no one latitude.
 */
export function terminatorLatitude(sun: Sun, lon: number): number | null {
  if (Math.abs(sun.sinLat) < 1e-9) return null;
  const tanDeclination = sun.sinLat / sun.cosLat;
  return Math.atan(-Math.cos((lon - sun.lon) * DEGREES) / tanDeclination) / DEGREES;
}

// ------------------------------------------------------------- how dark

/** The night side darkens from the sun on the horizon to the end of nautical twilight. */
export const TWILIGHT_TOP = 0;
export const TWILIGHT_BOTTOM = -12;
/** City lights come on through the twilight: from this sun altitude, full from the next. */
export const LIGHTS_TOP = -2;
export const LIGHTS_BOTTOM = -10;

/** 0 at `top` and above, 1 at `bottom` and below, an S-curve between (no edge anywhere in the band). */
function ease(altitude: number, top: number, bottom: number): number {
  if (altitude >= top) return 0;
  if (altitude <= bottom) return 1;
  const share = (top - altitude) / (top - bottom);
  return share * share * (3 - 2 * share);
}

/** How dark the night side is at a sun altitude: 0 in daylight, 1 at full night. */
export function nightShare(altitude: number): number {
  return ease(altitude, TWILIGHT_TOP, TWILIGHT_BOTTOM);
}

/** How bright a city's lights are at a sun altitude: 0 while the sun is up, 1 once it is dark. */
export function lightsShare(altitude: number): number {
  return ease(altitude, LIGHTS_TOP, LIGHTS_BOTTOM);
}

// ------------------------------------------------------- the pictures

/** The night's colour: a deep blue-black (the map's own colours show through it). */
export const NIGHT_RGB: readonly [number, number, number] = [3, 8, 30];

/**
 * How the night is drawn on each look: its opacity at full night, and how far
 * its colour is darkened further (the raster's `raster-brightness-max`). On
 * the dark looks the night's own blue would be lighter than their dark land
 * and sea, so there it is darkened nearly to black, and a little stronger, so
 * that the night side still reads as darker; on the light looks it is the deep
 * blue-black itself, a little weaker. Never so strong that the map cannot be
 * read under it.
 */
export const NIGHT_LOOKS: Readonly<Record<string, { opacity: number; brightness: number }>> = {
  ops: { opacity: 0.6, brightness: 0.3 }, dark: { opacity: 0.6, brightness: 0.3 },
  light: { opacity: 0.45, brightness: 1 }, neon: { opacity: 0.5, brightness: 1 },
  terrain: { opacity: 0.45, brightness: 1 }, seabed: { opacity: 0.45, brightness: 1 },
  none: { opacity: 0.6, brightness: 0.3 },
};

export function nightLook(look: string | undefined): { opacity: number; brightness: number } {
  return NIGHT_LOOKS[look ?? "none"] ?? NIGHT_LOOKS.none!;
}

/** The latitude of a Web Mercator tile's pixel row (its middle), for a tile `rows` pixels high. */
export function rowLatitude(z: number, y: number, row: number, rows: number): number {
  const share = (y + (row + 0.5) / rows) / 2 ** z;
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * share))) / DEGREES;
}

/** The longitude of a Web Mercator tile's pixel column (its middle). */
export function columnLongitude(z: number, x: number, column: number, columns: number): number {
  return (x + (column + 0.5) / columns) / 2 ** z * 360 - 180;
}

/**
 * How many pixels across a tile of the night side is made at zoom `z`: 256
 * for the whole world, fewer as tiles get smaller, never under 64. Every
 * pixel then covers at most about 1.4 degrees of longitude, against a
 * twilight band 12 degrees wide; the map stretches the picture smoothly, so
 * a tile costs a sixteenth of the work at zoom 2 and up, with nothing lost.
 */
export function shadePixels(z: number): number {
  return Math.max(64, 256 >> z);
}

/**
 * Fills `out` (RGBA, `size` x `size`) with the night side over one Web
 * Mercator map tile: the night's colour everywhere, its opacity how dark the
 * night is at that pixel (nightShare). Rows and columns of whole tiles, so a
 * tile next to it (and a world copy) meets it without a seam.
 */
export function shadeTile(sun: Sun, z: number, x: number, y: number, size: number, out: Uint8ClampedArray): void {
  // Per column the cosine of the hour angle; per row the latitude's sine and cosine: two products a pixel.
  const hourCos = new Float64Array(size);
  for (let column = 0; column < size; column++) {
    hourCos[column] = Math.cos((columnLongitude(z, x, column, size) - sun.lon) * DEGREES);
  }
  const [r, g, b] = NIGHT_RGB;
  for (let row = 0; row < size; row++) {
    const phi = rowLatitude(z, y, row, size) * DEGREES;
    const along = Math.sin(phi) * sun.sinLat;
    const across = Math.cos(phi) * sun.cosLat;
    let at = row * size * 4;
    for (let column = 0; column < size; column++, at += 4) {
      const sine = along + across * hourCos[column]!;
      const altitude = Math.asin(sine > 1 ? 1 : sine < -1 ? -1 : sine) / DEGREES;
      out[at] = r;
      out[at + 1] = g;
      out[at + 2] = b;
      out[at + 3] = Math.round(255 * nightShare(altitude));
    }
  }
}

// --------------------------------------------------------- the lights

/** One city's lights as the engine sends them (GET /api/lights): [longitude, latitude, people]. */
export type Light = [lon: number, lat: number, people: number];

/** A light whose glow is under this is left out of what the map draws. */
export const GLOW_LEAST = 0.02;

/** The lights that glow at this moment, with their glow (0 to 1, in hundredths): only those on the dark side. */
export function glowingLights(sun: Sun, lights: readonly Light[]): { light: Light; glow: number }[] {
  const glowing: { light: Light; glow: number }[] = [];
  for (const light of lights) {
    const glow = Math.round(lightsShare(sunAltitude(sun, light[0], light[1])) * 100) / 100;
    if (glow >= GLOW_LEAST) glowing.push({ light, glow });
  }
  return glowing;
}

/**
 * The city lights fade as the map comes closer: seen from far (the world, a continent, a country) they read
 * as glowing cities; close in (a city's streets) each would be a blurred blotch over the town itself. Full up to
 * this zoom...
 */
export const LIGHTS_FULL_TO_ZOOM = 5;
/** ...and gone from this one (about a city), the night side still shaded. */
export const LIGHTS_GONE_AT_ZOOM = 8;
/** The fade is given to the map in steps this far apart (zoom levels); the map blends between them. */
export const LIGHTS_FADE_STEP = 0.5;

/** How much of the city lights' glow is left at a zoom: 1 up to LIGHTS_FULL_TO_ZOOM, 0 from LIGHTS_GONE_AT_ZOOM, a smoothstep between. */
export function lightsFade(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  const t = Math.min(1, Math.max(0, (zoom - LIGHTS_FULL_TO_ZOOM) / (LIGHTS_GONE_AT_ZOOM - LIGHTS_FULL_TO_ZOOM)));
  return 1 - t * t * (3 - 2 * t);
}

/** The fade as the map's stops: [zoom, how much is left], from LIGHTS_FULL_TO_ZOOM to LIGHTS_GONE_AT_ZOOM. */
export function lightsFadeStops(): [zoom: number, left: number][] {
  const stops: [number, number][] = [];
  const steps = Math.round((LIGHTS_GONE_AT_ZOOM - LIGHTS_FULL_TO_ZOOM) / LIGHTS_FADE_STEP);
  for (let k = 0; k <= steps; k++) {
    const zoom = LIGHTS_FULL_TO_ZOOM + k * LIGHTS_FADE_STEP;
    stops.push([zoom, Math.round(lightsFade(zoom) * 1000) / 1000]);
  }
  return stops;
}

/** What the engine sent, checked: at most `most` lights, each three finite numbers on the earth. */
export function cleanLights(raw: unknown, most = 20_000): { lists: "full" | "fake" | "none"; lights: Light[] } {
  const body = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const lists = body.lists === "full" || body.lists === "fake" ? body.lists : "none";
  const lights: Light[] = [];
  if (Array.isArray(body.lights)) {
    for (const one of body.lights) {
      if (lights.length >= most) break;
      if (!Array.isArray(one) || one.length !== 3) continue;
      const [lon, lat, people] = one as unknown[];
      if (typeof lon !== "number" || typeof lat !== "number" || typeof people !== "number") continue;
      if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= 90 && people > 0 && Number.isFinite(people))) continue;
      lights.push([lon, lat, people]);
    }
  }
  return { lists, lights };
}

// ------------------------------------------------------------ the time

/** The minute a moment falls in (milliseconds since 1970): the shading is worked out once a minute. */
export function minuteOf(ms: number): number {
  return Math.floor(ms / 60_000);
}

/**
 * The moment the night side is drawn for: the weather card's chosen time
 * while a forecast map is on and a later step than "now" is chosen, else now.
 */
export function shadingTime(nowMs: number, chosen: { forecastOn: boolean; ahead: number; valid: number | null }):
  { ms: number; follows: "now" | "weather" } {
  if (chosen.forecastOn && chosen.ahead > 0 && chosen.valid !== null) return { ms: chosen.valid * 1000, follows: "weather" };
  return { ms: nowMs, follows: "now" };
}

// ----------------------------------------------------------- the words

/** The Day and night switch's tooltip while it is off. */
export const DAYNIGHT_TIP = "Day and night: shade the side of the world where it is night, with city lights";
/** The weather card's line while Day and night is on with a forecast map. */
export const DAYNIGHT_CARD_WORDS = "Day and night follows this time";

/**
 * The switch's tooltip: what it does, and while it is on the time the night
 * side is drawn for (the user's own time, or `timeZone` for the tests), and
 * plainly why there are no city lights when there are none (no place lists,
 * or the engine could not be asked just now).
 */
export function dayNightTip(shown: { on: boolean; ms: number; follows: "now" | "weather";
  lights: "on" | "none" | "loading" | "failed" }, timeZone?: string): string {
  if (!shown.on) return DAYNIGHT_TIP;
  const when = `${clockWords(shown.ms / 1000, timeZone)}${shown.follows === "weather" ? ", the weather map's time" : ", now"}`;
  const lights = shown.lights === "none"
    ? " No city lights: they come from the free place lists (Settings, Data)."
    : shown.lights === "failed" ? " City lights could not be read just now; trying again." : "";
  return `${DAYNIGHT_TIP}. Shown for ${when}.${lights}`;
}
