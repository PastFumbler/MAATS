// Turning numbers into the words and figures shown on screen.

import { KIND_PLANE, PLANE_CLASSES, SHIP_CLASSES } from "../protocol";
import type { Settings } from "../protocol";

const whole = new Intl.NumberFormat();
const oneDecimal = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const NO_VALUE = "–";

export function count(n: number): string {
  return whole.format(n);
}

export function kindName(kind: 0 | 1): string {
  return kind === KIND_PLANE ? "Plane" : "Ship";
}

export function kindIcon(kind: 0 | 1): string {
  return kind === KIND_PLANE ? "plane" : "ship";
}

export function className(kind: 0 | 1, cls: number): string {
  const names: readonly string[] = kind === KIND_PLANE ? PLANE_CLASSES : SHIP_CLASSES;
  return names[cls] ?? names[0] ?? "Other";
}

export function speed(knots: number): string {
  return `${oneDecimal.format(knots)} kn`;
}

/** "5.2 °C": always one decimal. Fahrenheit for those who chose imperial units. */
export function temperature(celsius: number, units: Settings["units"]): string {
  return units === "imperial" ? `${oneDecimal.format(celsius * 9 / 5 + 32)} °F` : `${oneDecimal.format(celsius)} °C`;
}

/** Wind speed in the user's units: km/h, knots or miles an hour, in whole numbers. */
export function windSpeed(kmh: number, units: Settings["units"]): string {
  if (units === "nautical") return `${whole.format(Math.round(kmh / 1.852))} kn`;
  if (units === "imperial") return `${whole.format(Math.round(kmh / 1.609344))} mph`;
  return `${whole.format(Math.round(kmh))} km/h`;
}

/** "850 m" or "3.2 km". */
export function distance(km: number): string {
  return km < 1 ? `${Math.round(km * 100) * 10} m` : `${oneDecimal.format(km)} km`;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;

/** "NE 045°": the compass point and the three-figure bearing. */
export function course(degrees: number | null): string {
  if (degrees === null) return NO_VALUE;
  const bearing = ((Math.round(degrees) % 360) + 360) % 360;
  const point = COMPASS[Math.round(bearing / 22.5) % 16];
  return `${point} ${String(bearing).padStart(3, "0")}°`;
}

/** How long ago, from a number of seconds: "now", "12 s", "4 min", "2 h 05 min". */
export function age(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 2) return "now";
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
}

export function ago(seconds: number): string {
  const text = age(seconds);
  return text === "now" ? "just now" : `${text} ago`;
}

/**
 * Seconds since a report time. Report times are on the engine's clock; the
 * engine runs on this same PC, so the window's own clock is close enough for
 * a figure shown in whole seconds.
 */
export function secondsSince(ts: number): number {
  return Date.now() / 1000 - ts;
}

function angle(value: number, positive: string, negative: string): string {
  return `${Math.abs(value).toFixed(4)}° ${value >= 0 ? positive : negative}`;
}

export const latitude = (value: number): string => angle(value, "N", "S");
export const longitude = (value: number): string => angle(value, "E", "W");
