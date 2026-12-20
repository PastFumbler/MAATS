// The Map library's plain rules (docs/ARCHITECTURE.md, "Map library"), tested
// without a browser: which pack is the street map, the checking of what the
// engine answers (untrusted: anything else is dropped), and the words of the
// rows: sizes, speed, time left, the buttons and the in-row questions.

import type { AnyPack, MapJob, MapRow, MapsAnswer, Pack, ServerPack, Settings, SourceStatus } from "./protocol";
import { windowsSize } from "./settingslogic";

/** How often the Data tab asks how a map download is getting on. */
export const MAP_JOB_ASK_MS = 1000;
/** Nothing more is planned for the library: the line under the groups says nothing, and is hidden. */
export const LATER_WORDS = "";
export const RULE_WORDS_AFTER = "One map downloads at a time. It carries on while Settings is closed and stops "
  + "when Planeteer - MAATS closes.";
export const STREET_GROUP_WORDS = "Operations is drawn from it, and the other looks take their names and borders from "
  + "it; the sharpest one installed is used.";
/** The Satellite group (docs/ARCHITECTURE.md, "Satellite (Map library)"). */
export const SATELLITE_GROUP_WORDS = "Adds the Satellite look to the map toolbar: photos of the earth from space. "
  + "Zoomed in close they fade into the street map, which also gives the names and borders, so it needs one; "
  + "a sharper street map shows more streets when zoomed in. While it downloads and is made, it needs about twice "
  + "its size free on the disk.";
export const LANDSCAPE_GROUP_WORDS = "Adds the Terrain look to the map toolbar. Names and borders come from the street "
  + "map, so it needs one.";
/** The Sea group (docs/ARCHITECTURE.md, "Seabed (Map library)"). */
export const SEA_GROUP_WORDS = "Adds the Seabed look to the map toolbar, and the sea floor under the Terrain look's land. "
  + "Names and borders come from the street map, so it needs one.";
/** Said in the Sea group's rows and in the credits: GEBCO's grid is not a chart. */
export const NOT_FOR_NAVIGATION_WORDS = "Depths are for looking, not for navigation.";
/** The Geology group (docs/ARCHITECTURE.md, "Tectonic plates (Map library)"). */
export const GEOLOGY_GROUP_WORDS = "Adds the Tectonic plates switch (Settings, Display, or the key E): the plates' "
  + "boundaries and names over any look.";
export const IN_USE_WORDS = "In use";
export const NOT_USED_WORDS = "Not used: a sharper street map is installed";
export const NOT_USED_TERRAIN_WORDS = "Not used: a sharper terrain map is installed";
export const RECOMMENDED_WORDS = "Recommended";
export const TERRAIN_INSTALLED_WORDS = "Installed. The Terrain look is now in the map toolbar.";
export const ONLY_TERRAIN_WORDS = "The Terrain look goes with it.";
export const SEABED_INSTALLED_WORDS = "Installed. The Seabed look is now in the map toolbar.";
export const ONLY_SEABED_WORDS = "The Seabed look, and the sea floor under Terrain, go with it.";
export const NOT_USED_SEABED_WORDS = "Not used: a sharper seabed map is installed";
export const SATELLITE_INSTALLED_WORDS = "Installed. The Satellite look is now in the map toolbar.";
export const ONLY_SATELLITE_WORDS = "The Satellite look goes with it.";
export const NOT_USED_SATELLITE_WORDS = "Not used: a sharper satellite map is installed";
export const PLATES_INSTALLED_WORDS = "Installed. Turn on Tectonic plates in Settings, Display (or press E).";
export const ONLY_PLATES_WORDS = "The Tectonic plates switch goes with it.";
export const FALLBACK_WORDS = "The Terrain map is not installed: showing Operations.";
export const SEABED_FALLBACK_WORDS = "The Seabed map is not installed: showing Operations.";
export const SATELLITE_FALLBACK_WORDS = "The Satellite map is not installed: showing Operations.";
/** The same, while a map pass is set (docs/ARCHITECTURE.md, "Maps from your server"). */
export const SERVER_SATELLITE_FALLBACK_WORDS = "Satellite is not on this PC, and your server cannot give it now: "
  + "showing Operations.";
export const GET_TERRAIN_WORDS = "Download Terrain in Data → Map library";
export const GET_SEABED_WORDS = "Download Seabed in Data → Map library";
export const GET_SATELLITE_WORDS = "Download Satellite in Data → Map library";
export const GET_PLATES_WORDS = "Download Tectonic plates in Data → Map library";
/** A paused download (a map downloaded in ranges: docs/ARCHITECTURE.md, "Seabed (Map library)"). */
export const PAUSED_WORDS = "Paused. Press Resume to carry on from here.";
/** Said once when several tiles of the terrain map in use cannot be read or drawn. */
export const DAMAGED_WORDS = "The Terrain map looks damaged: remove it in Data → Map library and download it again.";
/** The same, of the seabed map. */
export const DAMAGED_SEABED_WORDS = "The Seabed map looks damaged: remove it in Data → Map library and download it again.";
/** The same, of the satellite map. */
export const DAMAGED_SATELLITE_WORDS = "The Satellite map looks damaged: remove it in Data → Map library and download it "
  + "again.";
/** Said once when the contour worker cannot run: Terrain (or Seabed) is drawn without contour lines. */
export const CONTOURS_OFF_WORDS = "Contour lines cannot be drawn on this PC: the map is shown without them.";
/** The groups of the Map library, in the panel's order. */
export const GROUP_ORDER = ["street", "satellite", "landscape", "sea", "geology"] as const;
export const LATER_REMOVE_WORDS = "Removed when Planeteer - MAATS next starts.";
export const CANCELLED_WORDS = "Cancelled. Nothing was kept.";
export const CANCELLED_KEPT_WORDS = "Cancelled too late: the map was already installed, so it is kept.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): number => (finite(value) && value >= 0 ? Math.floor(value) : 0);

/** Plain text of at most `most` characters, on one line; anything else is null. */
function plain(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return [...text].slice(0, most).join("");
}

/** The packs on this PC: a map of the user's own server (`via: "server"`, no file) is not one of them. */
export function localPacks(packs: readonly AnyPack[] | undefined): Pack[] {
  return (packs ?? []).filter((pack): pack is Pack => pack.via !== "server" && typeof pack.file === "string");
}

/**
 * The address a map of the user's own server is drawn from: only ever the engine's own tile route
 * (docs/ARCHITECTURE.md, "Maps from your server"), "/maptiles/street/{z}/{x}/{y}.mvt?b=<build>" or the
 * satellite's ".webp". Anything else is never drawn.
 */
const SERVER_TILE_URL = /^\/maptiles\/(street|satellite)\/\{z\}\/\{x\}\/\{y\}\.(mvt|webp)\?b=[A-Za-z0-9._-]{1,40}$/;
const SERVER_MAPS: Readonly<Record<string, { kind: string; tiles: string; ext: string; most: number }>> = {
  "server-street": { kind: "basemap", tiles: "vector", ext: "mvt", most: 15 },
  "server-satellite": { kind: "satellite", tiles: "webp", ext: "webp", most: 14 },
};

/** Whether an entry of `packs` is a map of the user's own server the map may draw (checked: untrusted). */
export function isServerPack(pack: AnyPack | undefined): pack is ServerPack {
  if (pack?.via !== "server") return false;
  const known = SERVER_MAPS[pack.id];
  const url = typeof pack.tile_url === "string" ? SERVER_TILE_URL.exec(pack.tile_url) : null;
  return known !== undefined && url !== null && url[1] === pack.id.slice("server-".length) && url[2] === known.ext
    && pack.kind === known.kind && pack.tiles === known.tiles
    && Number.isInteger(pack.minzoom) && Number.isInteger(pack.maxzoom)
    && pack.minzoom >= 0 && pack.minzoom <= pack.maxzoom && pack.maxzoom <= known.most
    && pack.tile_size === 512;          // the styles draw a server's tiles at 512 pixels: another size is not drawn
}

/**
 * The deepest of `kind` that `fits`, of this PC's packs and the user's server's maps. Ties: a pack on this PC
 * wins (decision D7: it works offline and costs no traffic; the engine leaves such a server map out anyway),
 * else the first in the list (the engine sends the packs by file name).
 */
function deepest(packs: readonly AnyPack[] | undefined, fits: (pack: AnyPack) => boolean): AnyPack | undefined {
  let best: AnyPack | undefined;
  for (const pack of packs ?? []) {
    const local = pack.via !== "server" && typeof pack.file === "string";
    if ((!local && !isServerPack(pack)) || !fits(pack)) continue;
    if (best === undefined || pack.maxzoom > best.maxzoom || (pack.maxzoom === best.maxzoom && local && isServerPack(best))) {
      best = pack;
    }
  }
  return best;
}

/**
 * The pack the map draws as its street map: the deepest VECTOR pack, on this PC or from the user's own server
 * (a tie: this PC's). A picture map (terrain, seabed, satellite) is never one, however deep: drawing one as the
 * street map is what broke the map before. Ties between packs: the first in the list.
 */
export function chooseStreetPack(packs: readonly AnyPack[] | undefined): AnyPack | undefined {
  return deepest(packs, (pack) => pack.kind === "basemap" && (pack.tiles === undefined || pack.tiles === "vector"));
}

/** The tile types a terrain pack may hold: terrarium WebP (Mapterhorn) or PNG. A seabed or satellite pack: the same two. */
const TERRAIN_TILES = ["webp", "png"];

/**
 * The pack the Terrain look draws: the deepest TERRAIN pack (the engine says
 * which: a terrain entry of the catalogue, of a tile type it allows). Ties:
 * the first in the list.
 */
export function chooseTerrainPack(packs: readonly AnyPack[] | undefined): Pack | undefined {
  let best: Pack | undefined;
  for (const pack of localPacks(packs)) {
    if (pack.kind !== "terrain" || (pack.tiles !== undefined && !TERRAIN_TILES.includes(pack.tiles))) continue;
    if (best === undefined || pack.maxzoom > best.maxzoom) best = pack;
  }
  return best;
}

/**
 * The pack the Seabed look draws (and the Terrain look beneath its land): the
 * deepest SEABED pack (terrarium depths, of WebP or PNG tiles). Ties: the first in the list.
 */
export function chooseSeabedPack(packs: readonly AnyPack[] | undefined): Pack | undefined {
  let best: Pack | undefined;
  for (const pack of localPacks(packs)) {
    if (pack.kind !== "seabed" || (pack.tiles !== undefined && !TERRAIN_TILES.includes(pack.tiles))) continue;
    if (best === undefined || pack.maxzoom > best.maxzoom) best = pack;
  }
  return best;
}

/**
 * The pack the Satellite look draws: the deepest SATELLITE pack (photos, of
 * WebP tiles; PNG in the tests' tiny pack), on this PC or from the user's own
 * server (a tie: this PC's). Ties between packs: the first in the list.
 */
export function chooseSatellitePack(packs: readonly AnyPack[] | undefined): AnyPack | undefined {
  return deepest(packs, (pack) => pack.kind === "satellite"
    && (pack.tiles === undefined || TERRAIN_TILES.includes(pack.tiles)));
}

/** The tectonic plates' file the overlay draws (one GeoJSON file of the catalogue), or undefined. */
export function choosePlatesPack(packs: readonly AnyPack[] | undefined): Pack | undefined {
  return localPacks(packs).find((pack) => pack.kind === "plates" && pack.tiles === "geojson" && /\.geojson$/.test(pack.file));
}

type StyleId = Settings["map_style"];
/**
 * Every look, in the toolbar's order. The Dark, Light and Neon looks were taken
 * out in 0.3.26 (the Light street map lives on inside the Satellite look).
 */
export const ALL_STYLES: readonly StyleId[] = ["ops", "satellite", "terrain", "seabed"];
/** The looks that need a map of their own besides the street map. */
export const PICTURE_STYLES: readonly StyleId[] = ["satellite", "terrain", "seabed"];
/** Each look's key: 2 is Satellite; 3 and 4 (the old Light and Neon) do nothing; Terrain and Seabed keep 5 and 6. */
export const STYLE_KEYS: Readonly<Record<StyleId, string>> = { ops: "1", satellite: "2", terrain: "5", seabed: "6" };

/**
 * The looks that can be drawn now: Operations with a street map, and
 * Satellite, Terrain and Seabed with their own maps too.
 */
export function availableStyles(packs: readonly AnyPack[] | undefined): StyleId[] {
  if (!chooseStreetPack(packs)) return [];
  const looks: StyleId[] = ["ops"];
  if (chooseSatellitePack(packs)) looks.push("satellite");
  if (chooseTerrainPack(packs)) looks.push("terrain");
  if (chooseSeabedPack(packs)) looks.push("seabed");
  return looks;
}

/** The look the map draws for the one chosen: Satellite, Terrain and Seabed fall back to Operations without their maps. */
export function lookToDraw(wanted: StyleId, street: AnyPack | undefined, terrain: Pack | undefined,
  seabed?: Pack | undefined, satellite?: AnyPack | undefined): StyleId {
  if (wanted === "terrain" && (!street || !terrain)) return "ops";
  if (wanted === "seabed" && (!street || !seabed)) return "ops";
  if (wanted === "satellite" && (!street || !satellite)) return "ops";
  return ALL_STYLES.includes(wanted) ? wanted : "ops";
}

/**
 * What is said, once, when the chosen look's own map is missing and Operations is drawn instead. `serverSet`: a
 * map pass is set (Satellite could have come from the user's own server, which cannot give it now).
 */
export function fallbackWords(wanted: StyleId | undefined, serverSet = false): string {
  if (wanted === "satellite") return serverSet ? SERVER_SATELLITE_FALLBACK_WORDS : SATELLITE_FALLBACK_WORDS;
  return wanted === "seabed" ? SEABED_FALLBACK_WORDS : FALLBACK_WORDS;
}

/** The `packs` of a websocket message or of the state, checked; null when it is not a list. */
export function cleanPacks(raw: unknown): Pack[] | null {
  if (!Array.isArray(raw)) return null;
  const packs: Pack[] = [];
  for (const one of raw) {
    if (!isObject(one)) continue;
    const id = plain(one.id, 80);
    // A map pack, or the tectonic plates' one GeoJSON file.
    const file = typeof one.file === "string" && /^[\w.-]{1,120}\.(pmtiles|geojson)$/.test(one.file) ? one.file : null;
    const kind = plain(one.kind, 20);
    if (!id || !file || !kind) continue;
    const pack: Pack = {
      id, file, kind, minzoom: whole(one.minzoom), maxzoom: whole(one.maxzoom), bytes: whole(one.bytes),
    };
    const tiles = plain(one.tiles, 20);
    if (tiles) pack.tiles = tiles;
    if (one.catalog === null || typeof one.catalog === "string") pack.catalog = one.catalog === null ? null : plain(one.catalog, 80);
    if (one.build === null || typeof one.build === "string") pack.build = one.build === null ? null : plain(one.build, 20);
    packs.push(pack);
  }
  return packs;
}

/**
 * The `packs` of a websocket message, checked: the packs on this PC (cleanPacks) and the maps of the user's own
 * server (isServerPack: drawn only from the engine's own tile route), in the engine's order; null when not a list.
 */
export function cleanAnyPacks(raw: unknown): AnyPack[] | null {
  if (!Array.isArray(raw)) return null;
  const packs: AnyPack[] = [];
  for (const one of raw) {
    if (isObject(one) && one.via === "server") {
      const made: ServerPack = {
        id: plain(one.id, 40) ?? "", file: null, kind: plain(one.kind, 20) ?? "", tiles: plain(one.tiles, 20) ?? "",
        minzoom: finite(one.minzoom) ? one.minzoom : -1, maxzoom: finite(one.maxzoom) ? one.maxzoom : -1, bytes: null,
        catalog: null, build: plain(one.build, 40) ?? "", via: "server",
        tile_url: typeof one.tile_url === "string" ? one.tile_url.slice(0, 120) : "",
        tile_size: one.tile_size === 256 ? 256 : 512,
        credit: plain(one.credit, 200) ?? "", link: plain(one.link, 200) ?? "", licence: plain(one.licence, 200) ?? "",
      };
      if (isServerPack(made)) packs.push(made);
      continue;
    }
    packs.push(...(cleanPacks([one]) ?? []));
  }
  return packs;
}

/** What the fallback to Operations is owed to: "none" (no pass, or the server switched off: the map is simply not
 * on this PC), "waiting" (the server is still being asked, at start or after a new pass: say nothing yet), or
 * "away" (the server cannot give the map now). */
export function serverFallbackIn(
  sources: readonly Pick<SourceStatus, "kind" | "server_state">[] | undefined,
): "none" | "waiting" | "away" {
  const server = (sources ?? []).find((source) => source.kind === "maps");
  if (server === undefined || server.server_state === "off") return "none";
  return server.server_state === "checking" ? "waiting" : "away";
}

/** The maps of the user's own server among `packs` that the map may draw. */
export function serverPacks(packs: readonly AnyPack[] | undefined): ServerPack[] {
  return (packs ?? []).filter(isServerPack);
}

const ROW_STATES = ["available", "installed", "downloading", "removing", "paused"] as const;
const JOB_STATES = ["running", "done", "failed", "cancelled", "paused"] as const;
const bytesOrNull = (value: unknown): number | null => (finite(value) && value >= 0 ? Math.floor(value) : null);

function cleanRow(raw: unknown): MapRow | null {
  if (!isObject(raw) || !(ROW_STATES as readonly unknown[]).includes(raw.state)) return null;
  const id = typeof raw.id === "string" && /^[\w-]{1,60}$/.test(raw.id) ? raw.id : null;
  const name = plain(raw.name, 60);
  if (!id || !name) return null;
  const words = (value: unknown): string[] => (Array.isArray(value) ? value.map((one) => plain(one, 30))
    .filter((one): one is string => !!one).slice(0, 12) : []);
  return {
    id, name, group: plain(raw.group, 30) ?? "street", about: plain(raw.about, 200) ?? "",
    sharp_to: whole(raw.sharp_to), sharp_words: plain(raw.sharp_words, 80) ?? "", bytes: whole(raw.bytes),
    licence: plain(raw.licence, 80) ?? "", credit: plain(raw.credit, 160) ?? "", publisher: plain(raw.publisher, 60) ?? "",
    adds: words(raw.adds), needs: words(raw.needs), state: raw.state as MapRow["state"], in_use: raw.in_use === true,
    recommended: raw.recommended === true,
    blocked: raw.blocked === null || raw.blocked === undefined ? null : plain(raw.blocked, 160),
    installed_bytes: bytesOrNull(raw.installed_bytes),
    resumable: raw.resumable === true,
    paused_bytes: raw.state === "paused" ? bytesOrNull(raw.paused_bytes) : null,
    paused_total: raw.state === "paused" ? bytesOrNull(raw.paused_total) : null,
  };
}

/** A MAPJOB from the engine, checked; null when it is not one. */
export function cleanMapJob(raw: unknown): MapJob | null {
  if (!isObject(raw) || !(JOB_STATES as readonly unknown[]).includes(raw.state)) return null;
  const id = typeof raw.id === "string" && /^[\w-]{1,60}$/.test(raw.id) ? raw.id : null;
  if (!id) return null;
  const total = whole(raw.total);
  return {
    id, name: plain(raw.name, 60) ?? id, state: raw.state as MapJob["state"], step: plain(raw.step, 40) ?? "",
    done: total ? Math.min(whole(raw.done), total) : whole(raw.done), total,
    speed: finite(raw.speed) && raw.speed > 0 ? raw.speed : null,
    left_s: finite(raw.left_s) && raw.left_s >= 0 ? Math.floor(raw.left_s) : null,
    line: plain(raw.line, 200) ?? "", can_pause: raw.can_pause === true,
    started: finite(raw.started) ? raw.started : 0, ended: finite(raw.ended) ? raw.ended : null,
  };
}

/** `{job}` of GET /api/maps/download, POST /api/maps/download and the cancel. */
export function cleanMapJobAnswer(raw: unknown): MapJob | null {
  return isObject(raw) ? cleanMapJob(raw.job) : null;
}

/** GET /api/maps, checked; null when it cannot be read at all. */
export function cleanMaps(raw: unknown): MapsAnswer | null {
  if (!isObject(raw) || !Array.isArray(raw.maps)) return null;
  const folder = plain(raw.folder, 80);
  return {
    maps: raw.maps.map(cleanRow).filter((row): row is MapRow => row !== null),
    others: cleanPacks(raw.others) ?? [],
    job: cleanMapJob(raw.job),
    used: whole(raw.used),
    free: finite(raw.free) && raw.free >= 0 ? Math.floor(raw.free) : null,
    spare: whole(raw.spare),
    // Never a full path: anything but the two forms the engine uses is "the data folder".
    folder: folder === "%LOCALAPPDATA%\\MAATS" || folder === "the folder named by MAATS_HOME" ? folder : "the data folder",
  };
}

/** "Maps use 7.56 GB · 164 GB free on this disk". */
export function topWords(answer: Pick<MapsAnswer, "used" | "free">): string {
  const free = answer.free === null ? "" : ` · ${windowsSize(answer.free)} free on this disk`;
  return `Maps use ${windowsSize(answer.used)}${free}`;
}

/**
 * "A download needs room for itself, and for some maps about the same again while the map is made, plus 4.65 GB to
 * stay free." (the Seabed and the Satellite need about twice their download while they are made).
 */
export function ruleWords(spare: number): string {
  return `A download needs room for itself, and for some maps about the same again while the map is made, plus `
    + `${windowsSize(spare)} to stay free. ${RULE_WORDS_AFTER}`;
}

/** "11.3 MB/s". */
export function speedWords(bytesPerSecond: number): string {
  return `${windowsSize(bytesPerSecond)}/s`;
}

/** "about 3 min left", "about 1 h 20 min left", "less than a minute left". */
export function leftWords(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return "less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes - hours * 60;
  // Over an hour, to the nearest 10 minutes: more would be a promise the connection cannot keep.
  const tens = Math.round(rest / 10) * 10;
  if (tens === 60) return `about ${hours + 1} h left`;
  return tens === 0 ? `about ${hours} h left` : `about ${hours} h ${tens} min left`;
}

/** The steps counted in parts, not bytes: the converting of a map downloaded in ranges (its tiles). */
const COUNTED_STEPS = new Set(["Converting"]);

/**
 * "1.21 GB of 16.6 GB · 11.3 MB/s · about 3 min left" (what is known so far);
 * while a map downloaded in ranges is converted, "42% · about 1 min left".
 */
export function progressWords(job: Pick<MapJob, "done" | "total" | "speed" | "left_s"> & { step?: string }): string {
  const parts: string[] = [];
  const counted = job.step !== undefined && COUNTED_STEPS.has(job.step);
  if (job.total > 0 && counted) parts.push(`${Math.floor((job.done / job.total) * 100)}%`);
  else if (job.total > 0) parts.push(`${windowsSize(job.done)} of ${windowsSize(job.total)}`);
  if (counted) {
    if (job.left_s !== null) parts.push(leftWords(job.left_s));
    return parts.join(" · ");
  }
  if (job.speed !== null) parts.push(speedWords(job.speed));
  if (job.left_s !== null) parts.push(leftWords(job.left_s));
  return parts.join(" · ");
}

/** "Sharp to zoom 12 (the streets of a town)". */
export function sharpWords(row: Pick<MapRow, "sharp_to" | "sharp_words">): string {
  return row.sharp_words ? `Sharp to zoom ${row.sharp_to} (${row.sharp_words})` : `Sharp to zoom ${row.sharp_to}`;
}

/** The size a row is shown with: what is on the disk when installed, else the catalogue's. */
export function rowSize(row: Pick<MapRow, "bytes" | "installed_bytes">): string {
  return windowsSize(row.installed_bytes ?? row.bytes);
}

/** "Open data, credit required · © OpenStreetMap contributors, Protomaps". */
export function creditWords(row: Pick<MapRow, "licence" | "credit">): string {
  return [row.licence, row.credit].filter(Boolean).join(" · ");
}

/** The publisher's button: "Protomaps' page". */
export function publisherWords(row: Pick<MapRow, "publisher">): string {
  const name = row.publisher || "The publisher";
  return name.endsWith("s") ? `${name}' page` : `${name}'s page`;
}

/** The names a screen reader hears, where the words on screen do not say which map. */
export function linkLabel(row: Pick<MapRow, "name" | "publisher">): string {
  return `${publisherWords(row)}, for ${row.name}`;
}

export function barLabel(name: string): string {
  return `Download of ${name}`;
}

export function cancelLabel(name: string): string {
  return `Cancel the download of ${name}`;
}

export function pauseLabel(name: string): string {
  return `Pause the download of ${name}`;
}

export function resumeLabel(name: string): string {
  return `Resume the download of ${name}`;
}

/** A paused row's line under its still bar: "Paused at 120 MB of 404 MB." */
export function pausedWords(row: Pick<MapRow, "paused_bytes" | "paused_total">): string {
  const done = row.paused_bytes ?? 0;
  const total = row.paused_total ?? 0;
  return total > 0 ? `Paused at ${windowsSize(done)} of ${windowsSize(total)}.` : "Paused.";
}

/** What a screen reader hears of the bar: "Downloading: 1.21 GB of 16.6 GB · 11.2 MB/s · ...". */
export function barValueWords(job: Pick<MapJob, "step" | "done" | "total" | "speed" | "left_s">): string {
  const words = progressWords(job);
  if (!job.step) return words;
  return words ? `${job.step}: ${words}` : job.step;
}

/** The toolbar's Maps button (ui/mapsbutton.ts): its tooltip while no map downloads. */
export const MAPS_TIP_WORDS = "Maps: see, download and remove maps (Settings, Data, Map library)";

/**
 * The Maps button's tooltip: the words above, or, while a map downloads,
 * "A map is downloading: Standard. Downloading: 1.21 GB of 3.53 GB · 11.2 MB/s
 * · about 3 min left. Click to see it."
 */
export function mapsTipWords(job: MapJob | null | undefined): string {
  if (!job || job.state !== "running") return MAPS_TIP_WORDS;
  const progress = barValueWords(job) || "Starting";
  return `A map is downloading: ${job.name}. ${progress}. Click to see it.`;
}

/** What the row's one button says, and whether it can be pressed. */
export interface ButtonWords { words: string; disabled: boolean; remove: boolean }

export function buttonWords(row: MapRow): ButtonWords {
  if (row.state === "installed") return { words: "Installed · Remove", disabled: false, remove: true };
  if (row.state === "removing") return { words: LATER_REMOVE_WORDS, disabled: true, remove: false };
  if (row.state === "downloading") return { words: "Downloading…", disabled: true, remove: false };
  // A paused download carries on with Resume, beside its bar; it can also be cancelled there.
  if (row.state === "paused") return { words: "Paused", disabled: true, remove: false };
  if (row.blocked) return { words: row.blocked, disabled: true, remove: false };
  return { words: `Download · ${windowsSize(row.bytes)}`, disabled: false, remove: false };
}

/**
 * What a row of the other groups adds: the Satellite look (Satellite), the
 * Terrain look (Landscape), the Seabed look (Sea), the Tectonic plates switch
 * (Geology); null for a street map.
 */
export function addedLook(row: { group?: string; adds?: readonly string[] }):
  "satellite" | "terrain" | "seabed" | "plates" | null {
  if (row.group === "satellite" || row.adds?.includes("satellite")) return "satellite";
  if (row.group === "landscape") return "terrain";
  if (row.group === "sea" || row.adds?.includes("seabed")) return "seabed";
  if (row.group === "geology" || row.adds?.includes("plates")) return "plates";
  return null;
}

/** A row's map would be drawn, but the sharper one of the user's own server is drawn while it can be reached. */
export const SERVER_IN_USE_WORDS = "Used while your server cannot be reached";

/**
 * "In use" or "Not used: a sharper street (or satellite, terrain, seabed) map is installed"; empty for a row not
 * installed. `fromServer`: the map of the row's kind is drawn from the user's own server now (it is sharper).
 */
export function useWords(row: Pick<MapRow, "state" | "in_use"> & { group?: string; adds?: readonly string[] },
  fromServer = false): string {
  if (row.state !== "installed") return "";
  if (row.in_use) return fromServer ? SERVER_IN_USE_WORDS : IN_USE_WORDS;
  const look = addedLook(row);
  if (look === "satellite") return NOT_USED_SATELLITE_WORDS;
  return look === "seabed" ? NOT_USED_SEABED_WORDS : look === "terrain" ? NOT_USED_TERRAIN_WORDS : NOT_USED_WORDS;
}

/** The in-row question before a download (running or paused) is cancelled. */
export function cancelQuestion(job: Pick<MapJob, "done"> | null): string {
  const kept = job && job.done > 0 ? `The ${windowsSize(job.done)} already downloaded is thrown away.`
    : "What has arrived so far is thrown away.";
  return `Cancel? ${kept} A new download starts from zero.`;
}

/**
 * What a paused download's bar shows: the bytes it holds of the whole, as a
 * job that does not run (so that the bar, its words and the question read the same).
 */
export function pausedJob(row: Pick<MapRow, "paused_bytes" | "paused_total">): Pick<MapJob, "done" | "total"> {
  const total = row.paused_total ?? 0;
  return { done: Math.min(row.paused_bytes ?? 0, total || Infinity), total };
}

export const ONLY_STREET_WORDS = "It is the only street map: the map will be blank until you download one.";

/**
 * Whether removing this row leaves no street map at all: it is the one drawn,
 * and no other street map is installed (from the library or not).
 */
export function isOnlyStreetMap(answer: Pick<MapsAnswer, "maps" | "others">,
  row: Pick<MapRow, "id" | "in_use"> & { group?: string }): boolean {
  if (!row.in_use || (row.group !== undefined && row.group !== "street")) return false;
  const others = answer.maps.filter((one) => one.id !== row.id && one.group === "street" && one.state === "installed").length
    + answer.others.filter((pack) => pack.kind === "basemap" && (pack.tiles === undefined || pack.tiles === "vector")).length;
  return others === 0;
}

/**
 * Whether removing this row takes what it adds away (the Satellite look, the
 * Terrain look, the Seabed look, the Tectonic plates switch): it is the map of that in use, and
 * the only one installed.
 */
export function isOnlyTerrainMap(answer: Pick<MapsAnswer, "maps">,
  row: Pick<MapRow, "id" | "in_use" | "group"> & { adds?: readonly string[] }): boolean {
  const look = addedLook(row);
  if (!row.in_use || look === null) return false;
  return !answer.maps.some((one) => one.id !== row.id && one.state === "installed" && addedLook(one) === look);
}

/** The in-row question before a map is removed; it warns when the map would go blank, or its look would go. */
export function removeQuestion(row: Pick<MapRow, "name" | "bytes" | "installed_bytes"> & { group?: string;
  adds?: readonly string[] }, onlyStreet = false, onlyTerrain = false): string {
  const question = `Remove ${row.name} (${rowSize(row)})? You can download it again later.`;
  if (onlyStreet) return `${question} ${ONLY_STREET_WORDS}`;
  if (!onlyTerrain) return question;
  const look = addedLook(row);
  const only = look === "satellite" ? ONLY_SATELLITE_WORDS : look === "seabed" ? ONLY_SEABED_WORDS
    : look === "plates" ? ONLY_PLATES_WORDS : ONLY_TERRAIN_WORDS;
  return `${question} ${only}`;
}

/**
 * A failure as the row says it: the engine's and the tool's lines start with
 * "FAILED: " (a run by hand needs it); the row is red instead, and says the
 * sentence alone, starting with a capital and ending with a full stop.
 */
export function failedWords(line: string): string {
  const sentence = line.replace(/^FAILED:\s*/, "").trim() || "the download stopped";
  const capital = sentence.charAt(0).toUpperCase() + sentence.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/**
 * What the row says once its download has ended: installed (and whether it is
 * now the one drawn), the tool's own failure sentence, cancelled, or the
 * made-up job's own line. A map that is installed all the same is never
 * called "nothing was kept".
 */
export function endWords(job: MapJob, row: MapRow | undefined): { words: string; refused: boolean } {
  const installed = row?.state === "installed";
  if (job.state === "failed") {
    const words = failedWords(job.line);
    return { words: installed ? `The map is installed, but the last step went wrong: ${words}` : words, refused: true };
  }
  if (job.state === "cancelled") {
    const line = job.line || CANCELLED_WORDS;
    return { words: installed && line === CANCELLED_WORDS ? CANCELLED_KEPT_WORDS : line, refused: false };
  }
  if (job.state === "paused") return { words: job.line || PAUSED_WORDS, refused: false };
  if (job.state !== "done") return { words: "", refused: false };
  if (row?.state !== "installed") return { words: job.line || "Done.", refused: false };
  const look = addedLook(row);
  if (look === "plates") return { words: PLATES_INSTALLED_WORDS, refused: false };
  if (look === "satellite") {
    return { words: row.in_use ? SATELLITE_INSTALLED_WORDS : `Installed. ${NOT_USED_SATELLITE_WORDS}.`, refused: false };
  }
  if (look === "seabed") {
    return { words: row.in_use ? SEABED_INSTALLED_WORDS : `Installed. ${NOT_USED_SEABED_WORDS}.`, refused: false };
  }
  if (look === "terrain") {
    return { words: row.in_use ? TERRAIN_INSTALLED_WORDS : `Installed. ${NOT_USED_TERRAIN_WORDS}.`, refused: false };
  }
  return {
    words: row.in_use ? "Installed. The map uses it now: no restart needed."
      : `Installed. ${NOT_USED_WORDS}.`,
    refused: false,
  };
}

/** A line for a pack in the folder that is not one of the library's: "world-z5 · zoom 0 to 5 · 14.3 MB · ...". */
export function otherWords(pack: Pack): string {
  const street = pack.kind === "basemap" && (pack.tiles === undefined || pack.tiles === "vector");
  const what = street ? "not from the library" : "not from the library · not a street map: never drawn yet";
  return `${pack.id} · zoom ${pack.minzoom} to ${pack.maxzoom} · ${windowsSize(pack.bytes)} · ${what}`;
}
