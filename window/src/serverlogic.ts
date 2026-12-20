// The plain rules of "Maps from your server" in the window (docs/ARCHITECTURE.md,
// "Maps from your server"), tested without a browser: the checking of what
// GET /api/server answers (untrusted: anything else is dropped), and the words
// of the #server-maps block (ui/servermaps.ts): how the server stands, each of
// its maps and whether it is drawn (a map on this PC as sharp wins: the tie
// rule), the map cache, the Basic tip (never downloaded by itself) and the fonts and symbols.
//
// No answer of the engine holds the server's address or its key, and nothing
// here could put either anywhere.

import { chooseStreetPack, localPacks } from "./maplibrarylogic";
import type { AnyPack, ServerInfo, ServerMap } from "./protocol";
import { windowsSize } from "./settingslogic";

export const SERVER_HEAD_WORDS = "From your MAATS server";
export const NO_PASS_WORDS = "No map pass on this PC. If the owner of a MAATS server gave you one, paste it under "
  + "Your keys, Server maps: sharp street and satellite maps without the big download.";
export const TO_KEYS_WORDS = "Go to Your keys";
export const SWITCH_WORDS = "Use maps from the server";
export const CACHE_HEAD_WORDS = "Map cache";
export const EMPTY_CACHE_WORDS = "Empty map cache";
export const CACHE_NOTE_WORDS = "Map pictures from your server are kept here, the oldest removed first. Emptying it "
  + "only makes places load a little slower once.";
export const BASIC_ID = "world-z8";
export const BASIC_WORDS = "No street map is on this PC: while your server cannot be reached, the map is blank. "
  + "Download Basic (countries, coastlines and big cities) so that the map always works. Nothing downloads by itself.";
export const BASIC_BUTTON_WORDS = "Download Basic";
export const ASSETS_BUTTON_WORDS = "Fetch fonts and symbols";
export const ASSETS_WORDS = "The street map from your server needs the map's fonts and symbols on this PC (a small "
  + "download, once).";
export const ASSETS_ID = "map-assets";
export const NO_ENGINE_WORDS = "Could not reach the engine. Nothing was changed.";
/** The states of the link (engine/serverlink.py), with words for an engine that sent none. */
const STATE_WORDS: Record<ServerInfo["state"], string> = {
  off: "Server maps are switched off: the maps on this PC are used.",
  checking: "Asking your server",
  online: "Your server: maps online",
  refused: "Your server refused this PC's key: the maps on this PC are used. Check Your keys, Server maps.",
  unreachable: "Your server is not reachable: the maps on this PC are used.",
  limited: "Your server's map allowance is used up: the maps on this PC are used until it renews.",
  old: "Your server is newer than this app: update Planeteer - MAATS to use its maps.",
};
const WHY_WORDS: Record<string, string> = {
  "licence-check": "its licence check is not recorded on the server yet",
  missing: "it is not on the server yet", damaged: "its file on the server needs mending",
  maintenance: "the server is being looked after",
};
const MAP_NAMES: Record<ServerMap["id"], string> = { street: "Street map", satellite: "Satellite" };
const KINDS: Record<ServerMap["id"], string> = { street: "basemap", satellite: "satellite" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): number => (finite(value) && value >= 0 ? Math.floor(value) : 0);
const zoom = (value: unknown): number | null => (finite(value) && value >= 0 && value <= 20 ? Math.floor(value) : null);

/** Plain text of at most `most` characters, on one line; anything else is "". */
function plain(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return [...text].slice(0, most).join("");
}

function cleanMap(raw: unknown): ServerMap | null {
  if (!isObject(raw) || (raw.id !== "street" && raw.id !== "satellite")) return null;
  const id = raw.id;
  return {
    id, name: plain(raw.name, 40) || MAP_NAMES[id], kind: KINDS[id], tiles: plain(raw.tiles, 20),
    minzoom: zoom(raw.minzoom), maxzoom: zoom(raw.maxzoom), ready: raw.ready === true,
    why: typeof raw.why === "string" ? plain(raw.why, 30) : null, build: typeof raw.build === "string" ? plain(raw.build, 40) : null,
    credit: plain(raw.credit, 200), link: /^https:\/\//.test(plain(raw.link, 200)) ? plain(raw.link, 200) : "",
    licence: plain(raw.licence, 200), used: raw.used === true,
  };
}

/** GET /api/server (and the cache's POST), checked; null when it is not in the contract's shape. */
export function cleanServerInfo(raw: unknown): ServerInfo | null {
  if (!isObject(raw) || typeof raw.set !== "boolean" || !isObject(raw.cache)) return null;
  const state = (Object.keys(STATE_WORDS) as ServerInfo["state"][]).find((one) => one === raw.state) ?? "off";
  const cache = raw.cache;
  const choices = Array.isArray(cache.choices) ? cache.choices.filter((one): one is number => finite(one) && one > 0)
    .map(Math.floor).slice(0, 4) : [];
  const maps = Array.isArray(raw.maps) ? raw.maps.map(cleanMap).filter((one): one is ServerMap => one !== null) : [];
  return {
    set: raw.set, ends: null, on: raw.on !== false, state, said: plain(raw.said, 300),
    maps: maps.filter((one, at) => maps.findIndex((other) => other.id === one.id) === at),
    assets_ready: raw.assets_ready === true, assets_said: plain(raw.assets_said, 300),
    cache: { on: cache.on !== false, bytes: whole(cache.bytes), tiles: whole(cache.tiles), most: whole(cache.most),
      choices: choices.length ? choices : [1024 ** 3, 2 * 1024 ** 3], writable: cache.writable !== false },
    fetched: whole(raw.fetched), checked_at: finite(raw.checked_at) ? raw.checked_at : null,
  };
}

/** The first line of the block: how the server stands, in the engine's words (never its address). */
export function stateWords(info: ServerInfo): string {
  if (!info.set) return NO_PASS_WORDS;
  return info.said || STATE_WORDS[info.state];
}

/** The sharpest map of a kind on this PC (a street map: vector only), or -1. */
export function localSharpest(packs: readonly AnyPack[] | undefined, id: ServerMap["id"]): number {
  const kind = KINDS[id];
  return Math.max(-1, ...localPacks(packs).filter((pack) => pack.kind === kind
    && (id !== "street" || pack.tiles === undefined || pack.tiles === "vector")).map((pack) => pack.maxzoom));
}

/**
 * One line of a server map: "Street map: sharp to zoom 13 · In use"; why it is not drawn, in plain words (a map
 * on this PC as sharp wins: the tie rule); or why the server does not offer it yet.
 */
export function mapWords(map: ServerMap, info: ServerInfo, packs: readonly AnyPack[] | undefined): string {
  const name = map.name || MAP_NAMES[map.id];
  if (!map.ready || map.maxzoom === null) {
    return `${name}: not offered yet: ${WHY_WORDS[map.why ?? ""] ?? "it is not ready on the server"}.`;
  }
  const head = `${name}: sharp to zoom ${map.maxzoom}`;
  if (map.used) return `${head} · In use`;
  const here = localSharpest(packs, map.id);
  if (here >= map.maxzoom) {
    return `${head} · Not used: the ${map.id === "street" ? "street map" : "Satellite map"} on this PC is as sharp `
      + `(zoom ${here}). It works offline and uses no traffic.`;
  }
  if (!info.on) return `${head} · Not used: switched off below`;
  if (map.id === "street" && !info.assets_ready) return `${head} · Not used yet: it needs the fonts and symbols`;
  return `${head} · Not used now: the maps on this PC are drawn`;
}

/** "Map cache: 120 MB of 2 GB · 1,234 pictures"; the cache off or full of the disk, said plainly. */
export function cacheWords(cache: ServerInfo["cache"]): string {
  if (!cache.on) return "The map cache is off for this run: pictures come straight from your server.";
  const pictures = cache.tiles === 1 ? "1 picture" : `${cache.tiles.toLocaleString("en-GB")} pictures`;
  const words = `${CACHE_HEAD_WORDS}: ${windowsSize(cache.bytes)} of ${choiceWords(cache.most)} · ${pictures}`;
  return cache.writable ? words : `${words}. Less than 5 GB is free on this disk: no new pictures are kept.`;
}

/** A size choice of the cache: "1 GB", "2 GB" (bytes). */
export function choiceWords(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  return Number.isInteger(gb) ? `${gb} GB` : windowsSize(bytes);
}

/** The setting map_cache_mb of a size in bytes. */
export function choiceMb(bytes: number): number {
  return Math.round(bytes / 1024 ** 2);
}

/** Decision D9: with a map pass set and no street map on this PC, the block offers Basic (never by itself). */
export function basicTipShown(info: ServerInfo, packs: readonly AnyPack[] | undefined): boolean {
  return info.set && chooseStreetPack(localPacks(packs)) === undefined;
}

/** The fonts and symbols: with a map pass set and the fonts and symbols missing, the block offers to fetch them. */
export function assetsTipShown(info: ServerInfo): boolean {
  return info.set && !info.assets_ready;
}

/** What tells the block to ask the engine again: the server's light (state and words) and the packs drawn. */
export function serverKey(sources: readonly { kind: string; state: string; detail: string }[] | undefined,
  packs: readonly AnyPack[] | undefined): string {
  const light = (sources ?? []).find((source) => source.kind === "maps");
  const drawn = (packs ?? []).map((pack) => (pack.via === "server" ? pack.tile_url : `${pack.file}:${pack.bytes}`));
  return JSON.stringify([light?.state ?? "", light?.detail ?? "", drawn]);
}
