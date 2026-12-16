// Favourites, part 1 (docs/ARCHITECTURE.md, "Favourites (part 1)"): checking what the engine says about the
// starred ships and planes, and the words the window shows for them. No DOM here: ui/favourites.ts draws.
//
// A plane hidden at its owner's request ("hidden") is never shown with a time or a place: the engine sends
// none, and cleanFavourites drops any that came all the same.

import { FAV_STATES, FAVOURITES_MOST } from "./protocol";
import type { Fav, FavState, Favourites } from "./protocol";
import type { PlaceShow } from "./placelogic";
import { ago, latitude, longitude } from "./ui/format";

/** Slower than this (knots) is "stopped". */
export const MOVING_KN = 0.5;
/** The zoom a favourite last seen somewhere is shown at. */
export const SHOW_ZOOM = 8;

export const EMPTY_WORDS = "No favourites yet. Track a ship or plane and press the star in its details (or the * key).";
export const NOTE_WORDS = "Positions are kept only while Planeteer - MAATS runs, from what it already receives, on "
  + "this PC, for up to a year.";
export const AWAY_TIP = "Not among what the app receives now. Planes are received only round the area on screen.";
export const HIDDEN_ROW_WORDS = "Hidden at its owner's request · nothing about it is recorded";
export const PROBLEM_WORDS: Record<NonNullable<Favourites["problem"]>, string> = {
  newer: "Your favourites were saved by a newer version of Planeteer - MAATS. Update to use them.",
  "set-aside": "Your saved favourites could not be read and were set aside in the data folder. Starting afresh.",
  unsaved: "Positions could not be saved on this PC just now; trying again every minute.",
};
export const STAR_ADD_WORDS = "Add to Favourites: where it goes is kept on this PC while the app runs";
export const STAR_REMOVE_WORDS = "In your Favourites. Press to remove it (its recorded positions are deleted too)";
export const BUTTON_TIP = "Favourites: the ships and planes you starred, live or when and where last seen (J)";

const ID = /^(s:[0-9]{1,9}|p:[0-9a-f]{6})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const time = (value: unknown): number | null => (finite(value) && value > 0 ? Math.floor(value) : null);

function text(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  const plain = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most);
  return plain === "" ? null : plain;
}

/** Whether an id may be a favourite's: a ship's MMSI or a plane's fixed address (never a "~" one). */
export function isFavId(id: unknown): id is string {
  return typeof id === "string" && ID.test(id);
}

/** One row, checked; null when it is not the contract's shape. A "hidden" row keeps no time and no place. */
function cleanFav(raw: unknown): Fav | null {
  if (!isObject(raw) || !isFavId(raw.id)) return null;
  const kind = raw.kind === "ship" || raw.kind === "plane" ? raw.kind : null;
  if (kind === null || raw.id.startsWith("s:") !== (kind === "ship")) return null;
  if (!(FAV_STATES as readonly unknown[]).includes(raw.state)) return null;
  const state = raw.state as FavState;
  const lat = finite(raw.lat) && raw.lat >= -90 && raw.lat <= 90 ? raw.lat : null;
  const lon = finite(raw.lon) && raw.lon >= -180 && raw.lon <= 180 ? raw.lon : null;
  const placed = lat !== null && lon !== null;
  const fav: Fav = {
    id: raw.id, kind, ident: raw.id.slice(2), name: text(raw.name, 120), added: time(raw.added) ?? 0, state,
    moving: typeof raw.moving === "boolean" ? raw.moving : null,
    speed_kn: finite(raw.speed_kn) && raw.speed_kn >= 0 ? raw.speed_kn : null,
    seen: time(raw.seen), lat: placed ? lat : null, lon: placed ? lon : null, near: text(raw.near, 120),
    kept: finite(raw.kept) && raw.kept >= 0 ? Math.floor(raw.kept) : 0, since: time(raw.since),
  };
  if (state === "hidden") {
    // A second safeguard: nothing of where or when, whatever was sent.
    Object.assign(fav, { moving: null, speed_kn: null, seen: null, lat: null, lon: null, near: null, kept: 0, since: null });
  }
  return fav;
}

/** GET /api/favourites, checked; null when it is not the contract's shape. Rows of the wrong shape are left out. */
export function cleanFavourites(raw: unknown): Favourites | null {
  if (!isObject(raw) || !Array.isArray(raw.items)) return null;
  const items: Fav[] = [];
  for (const one of raw.items.slice(0, FAVOURITES_MOST)) {
    const fav = cleanFav(one);
    if (fav && !items.some((other) => other.id === fav.id)) items.push(fav);
  }
  const problem = raw.problem === "newer" || raw.problem === "set-aside" || raw.problem === "unsaved" ? raw.problem : null;
  return {
    rev: finite(raw.rev) && raw.rev >= 0 ? Math.floor(raw.rev) : 0,
    most: finite(raw.most) && raw.most > 0 ? Math.floor(raw.most) : FAVOURITES_MOST,
    keep_days: finite(raw.keep_days) && raw.keep_days > 0 ? Math.floor(raw.keep_days) : 365,
    problem, items,
  };
}

/** The "starred" list of a "favourites" message, checked: favourite ids only, each once. */
export function cleanStarred(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isFavId))].slice(0, FAVOURITES_MOST);
}

/** Its name, else its number: "MMSI 999000001", "Address 000f01". */
export function favName(fav: Pick<Fav, "kind" | "ident" | "name">): string {
  return fav.name ?? (fav.kind === "ship" ? `MMSI ${fav.ident}` : `Address ${fav.ident}`);
}

/** "near Harjuvik", or the point in the window's usual words. */
function whereWords(fav: Fav): string {
  if (fav.near) return `near ${fav.near}`;
  if (fav.lat === null || fav.lon === null) return "";
  // Each half kept whole on one line (a non-breaking space inside it): "131.9944°\u00a0W", never "W" alone.
  return `at ${latitude(fav.lat).replace(/ /g, "\u00a0")}, ${longitude(fav.lon).replace(/ /g, "\u00a0")}`;
}

/** The one status line of a row. `now` in seconds since 1970 (the PC's clock); `layerOn`, whether the layer of
 * its kind is on (said for a row with nothing recorded yet, when it is off). */
export function stateWords(fav: Fav, now: number, layerOn?: boolean): string {
  const where = whereWords(fav);
  const seen = fav.seen === null ? "" : `last seen ${ago(now - fav.seen)}`;
  const join = (...parts: string[]): string => parts.filter((part) => part !== "").join(" · ");
  switch (fav.state) {
    case "live": {
      const motion = fav.speed_kn === null ? ""
        : fav.speed_kn >= MOVING_KN ? `moving at ${Math.round(fav.speed_kn)} kn` : "stopped";
      return join("Live", motion, where);
    }
    case "away":
      return join("Out of range", [seen, where].filter((part) => part !== "").join(" "));
    case "off":
      return join(fav.kind === "ship" ? "Ships are off" : "Planes are off",
        [seen, where].filter((part) => part !== "").join(" "));
    case "hidden":
      return HIDDEN_ROW_WORDS;
    default:
      return layerOn === false
        ? `${fav.kind === "ship" ? "Ships are off" : "Planes are off"} · no position recorded yet`
        : "No position recorded yet";
  }
}

/** "14 Dec", in the PC's own time. */
export function dayWords(utc: number): string {
  const date = new Date(utc * 1000);
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** The small line under the status: how many positions are kept, and since when. */
export function keptWords(fav: Fav): string {
  if (fav.state === "hidden" || fav.state === "none") return "";
  if (fav.kept === 0) return "No positions kept";
  const count = fav.kept === 1 ? "1 position" : `${fav.kept.toLocaleString("en-GB")} positions`;
  return fav.since === null ? count : `${count} since ${dayWords(fav.since)}`;
}

const RANK: Record<FavState, number> = { live: 0, away: 2, off: 2, none: 3, hidden: 4 };

/** The list's order: live first (moving, then stopped), then away and off by last seen (newest first), then
 * those with nothing recorded, then the hidden; ties by name. */
export function sortFavourites(items: readonly Fav[]): Fav[] {
  const rank = (fav: Fav): number => (fav.state === "live" ? (fav.moving === true ? 0 : 1) : RANK[fav.state]);
  return [...items].sort((a, b) => rank(a) - rank(b)
    || (rank(a) === 2 ? (b.seen ?? 0) - (a.seen ?? 0) : 0)
    || favName(a).localeCompare(favName(b), "en")
    || a.id.localeCompare(b.id));
}

/** What pressing a row shows: a live one is flown to and tracked; one last seen somewhere, that place; else none. */
export function rowAction(fav: Fav, now: number):
  | { go: { id: string; kind: 0 | 1; lat: number; lon: number } }
  | { show: PlaceShow }
  | null {
  if (fav.state === "hidden" || fav.lat === null || fav.lon === null) return null;
  if (fav.state === "live") return { go: { id: fav.id, kind: fav.kind === "ship" ? 0 : 1, lat: fav.lat, lon: fav.lon } };
  if (fav.state === "away" || fav.state === "off") {
    const when = fav.seen === null ? "" : `, last seen ${ago(now - fav.seen)}`;
    return { show: { lat: fav.lat, lon: fav.lon, label: `${favName(fav)}${when}`, sure: true, zoom: SHOW_ZOOM } };
  }
  return null;
}

/** The details panel's star: pressed or not, whether it can be pressed, its words and what is said beside it. */
export function starButton(field: { starred: boolean; can: boolean; why: string | null } | undefined): {
  pressed: boolean; disabled: boolean; label: string; said: string;
} {
  if (!field) return { pressed: false, disabled: true, label: STAR_ADD_WORDS, said: "" };
  if (field.starred) {
    return { pressed: true, disabled: !field.can, label: STAR_REMOVE_WORDS, said: field.why ?? "" };
  }
  if (!field.can) return { pressed: false, disabled: true, label: field.why ?? STAR_ADD_WORDS, said: field.why ?? "" };
  return { pressed: false, disabled: false, label: STAR_ADD_WORDS, said: "" };
}

/** The name of a row's cross: a hidden one has nothing recorded to delete. */
export function unstarWords(fav: Pick<Fav, "kind" | "ident" | "name" | "state">): string {
  return fav.state === "hidden"
    ? `Remove ${favName(fav)} from Favourites`
    : `Remove ${favName(fav)} from Favourites; its recorded positions are deleted`;
}

/** The toolbar button's name for screen readers: "Favourites (3)". */
export function buttonLabel(count: number): string {
  return count > 0 ? `Favourites (${count})` : "Favourites";
}

/** "3 of 200". */
export function countWords(count: number, most: number): string {
  return `${count} of ${most}`;
}
