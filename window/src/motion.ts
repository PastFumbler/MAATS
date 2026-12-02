// The arithmetic behind "Smooth motion" in docs/ARCHITECTURE.md.
// Pure functions on numbers: no DOM, no WebGL, so they can be unit-tested.

import { CARRY_SECONDS } from "./protocol";

/** Slower than this, or with no course, an object is drawn standing still. */
export const MIN_MOVING_KNOTS = 0.3;
/** A new report is blended in over this long instead of jumping. */
export const SLIDE_SECONDS = 1;
/** Opacity of an object whose last report is older than three carry caps. */
export const FADED_OPACITY = 0.4;
/** The fade itself takes this long, so objects dim rather than blink. */
export const FADE_SECONDS = 4;
/**
 * Beyond this latitude the cheap step in degrees is no longer good enough
 * (meridians converge), so the exact great-circle step is used.
 */
export const POLAR_LATITUDE = 80;

const EARTH_RADIUS_M = 6_371_008.8;
const METRES_PER_SECOND_PER_KNOT = 1852 / 3600;
const RAD = Math.PI / 180;

export interface LatLon { lat: number; lon: number; }
export interface Rates { vLat: number; vLon: number; aLat: number; aLon: number; polar: boolean; }
export interface Offset { distance: number; bearing: number; }

/** Longitude folded into [-180, 180). */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** The short way round from one longitude to another, in [-180, 180). */
export function lonDelta(from: number, to: number): number {
  return wrapLon(to - from);
}

export function isMoving(speedKn: number, course: number | null): boolean {
  return course !== null && Number.isFinite(course) && speedKn >= MIN_MOVING_KNOTS;
}

export function carryCap(kind: 0 | 1): number {
  return CARRY_SECONDS[kind];
}

/** How many seconds of travel to add to a report of the given age. */
export function carriedSeconds(age: number, cap: number): number {
  return age <= 0 ? 0 : age >= cap ? cap : age;
}

/** 1 while fresh; falls to FADED_OPACITY once the report is older than three caps. */
export function opacityAt(age: number, cap: number): number {
  const late = age - 3 * cap;
  if (late <= 0) return 1;
  if (late >= FADE_SECONDS) return FADED_OPACITY;
  return 1 - (1 - FADED_OPACITY) * (late / FADE_SECONDS);
}

/**
 * Share of the slide offset still applied, `since` seconds after a report
 * arrived: 1 at arrival, 0 after SLIDE_SECONDS. Its slope is zero at both
 * ends, so the object neither stops nor lurches when a report comes in.
 */
export function slideWeight(since: number): number {
  if (since <= 0) return 1;
  if (since >= SLIDE_SECONDS) return 0;
  const u = since / SLIDE_SECONDS;
  return 1 - u * u * (3 - 2 * u);
}

/** The point `metres` away from (lat, lon) along the great circle leaving on `bearing`. */
export function destination(lat: number, lon: number, bearing: number, metres: number,
  out: LatLon): LatLon {
  const angle = metres / EARTH_RADIUS_M;
  const sinLat = Math.sin(lat * RAD), cosLat = Math.cos(lat * RAD);
  const sinAngle = Math.sin(angle), cosAngle = Math.cos(angle);
  const sinLat2 = sinLat * cosAngle + cosLat * sinAngle * Math.cos(bearing * RAD);
  out.lat = Math.asin(Math.max(-1, Math.min(1, sinLat2))) / RAD;
  out.lon = wrapLon(lon + Math.atan2(Math.sin(bearing * RAD) * sinAngle * cosLat,
    cosAngle - sinLat * sinLat2) / RAD);
  return out;
}

/** Great-circle distance in metres and initial bearing from the first point to the second. */
export function offsetBetween(lat1: number, lon1: number, lat2: number, lon2: number,
  out: Offset): Offset {
  const sinLat1 = Math.sin(lat1 * RAD), cosLat1 = Math.cos(lat1 * RAD);
  const sinLat2 = Math.sin(lat2 * RAD), cosLat2 = Math.cos(lat2 * RAD);
  const dLon = (lon2 - lon1) * RAD;
  const halfLat = Math.sin((lat2 - lat1) * RAD / 2), halfLon = Math.sin(dLon / 2);
  const h = halfLat * halfLat + cosLat1 * cosLat2 * halfLon * halfLon;
  out.distance = 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  out.bearing = Math.atan2(Math.sin(dLon) * cosLat2,
    cosLat1 * sinLat2 - sinLat1 * cosLat2 * Math.cos(dLon)) / RAD;
  return out;
}

/** Where a report is after `seconds` of travel along its course (exact, any latitude). */
export function travelled(lat: number, lon: number, speedKn: number, course: number | null,
  seconds: number, out: LatLon): LatLon {
  if (!isMoving(speedKn, course) || seconds <= 0) {
    out.lat = lat;
    out.lon = lon;
    return out;
  }
  return destination(lat, lon, course as number, speedKn * METRES_PER_SECOND_PER_KNOT * seconds, out);
}

const halfway: LatLon = { lat: 0, lon: 0 };
const capEnd: LatLon = { lat: 0, lon: 0 };

/**
 * Coefficients of the curve in degrees that stands in for the great circle
 * between a report and its carry cap: after t seconds the object is at
 * lat + vLat*t + aLat*t*t (and the same for longitude). The curve passes
 * exactly through the great-circle positions at half the cap and at the cap,
 * and stays within centimetres in between, for four multiplications per frame
 * instead of a dozen trigonometric calls. Near the poles, where no such curve
 * is good enough, `polar` is set and the caller must use travelled() instead.
 */
export function ratesFor(lat: number, lon: number, speedKn: number, course: number | null,
  cap: number, out: Rates): Rates {
  out.vLat = out.vLon = out.aLat = out.aLon = 0;
  out.polar = false;
  if (!isMoving(speedKn, course)) return out;
  const half = cap / 2;
  travelled(lat, lon, speedKn, course, half, halfway);
  travelled(lat, lon, speedKn, course, cap, capEnd);
  const lat1 = halfway.lat - lat, lat2 = capEnd.lat - lat;
  const lon1 = lonDelta(lon, halfway.lon), lon2 = lonDelta(lon, capEnd.lon);
  out.vLat = (4 * lat1 - lat2) / cap;
  out.aLat = (lat2 - 2 * lat1) / (2 * half * half);
  out.vLon = (4 * lon1 - lon2) / cap;
  out.aLon = (lon2 - 2 * lon1) / (2 * half * half);
  out.polar = Math.abs(lat) > POLAR_LATITUDE || Math.abs(capEnd.lat) > POLAR_LATITUDE;
  return out;
}
