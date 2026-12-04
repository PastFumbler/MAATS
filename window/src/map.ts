// The MapLibre map: one installed vector pack, drawn in the four street
// looks, plus the Terrain look when a terrain pack is installed too (the
// styles are built in src/styles/). Everything it loads comes from the engine
// on this machine. A pack installed or removed while the window is open (the
// Map library) is taken at once: the state's packs change, and the style is
// built again.

import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import mapLibreCss from "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";

import { bus } from "./bus";
import { startContours } from "./contours";
import { chooseStreetPack, chooseTerrainPack, DAMAGED_WORDS, lookToDraw } from "./maplibrarylogic";
import { wrapLon } from "./motion";
import type { Pack, State } from "./protocol";
import { readViewNote, RELOAD_VIEW } from "./settingslogic";
import type { KeptView } from "./settingslogic";
import { streetStyle } from "./styles/street";
import type { StyleId } from "./styles/street";
import { DAMAGED_AFTER, terrainStyle, terrainTileFailed } from "./styles/terrain";
import type { TerrainOptions } from "./styles/terrain";

const START_CENTRE: [number, number] = [10, 25];
const START_ZOOM = 1.6;
const MIN_ZOOM = 1;
// Deeper than any pack: beyond the pack's last zoom the map only gets coarser.
const MAX_ZOOM = 18;
const VIEW_INTERVAL_MS = 250;
const EMPTY_BACKGROUND = "#070b11";

/** What is shown when no map pack is installed: nothing to fetch at all. */
function emptyStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": EMPTY_BACKGROUND } }],
  };
}

/** Refuses a style that would fetch anything from outside this machine. */
function assertLocal(style: StyleSpecification): StyleSpecification {
  for (const url of JSON.stringify(style).match(/\b(?:https?|wss?):\/\/[^"\\\s]*/g) ?? []) {
    if (!url.startsWith(`${location.origin}/`)) {
      throw new Error(`the map style points outside this machine: ${url}`);
    }
  }
  return style;
}

/**
 * What other parts of the map side add to every style the map draws (the
 * weather maps' colours, wxmaps.ts): each is handed the style as built and
 * gives it back with its own sources and layers in it, so that a change of
 * look never drops them.
 */
type StyleAddition = (style: StyleSpecification) => StyleSpecification;
const additions: StyleAddition[] = [];
export function addToEveryStyle(addition: StyleAddition): void {
  additions.push(addition);
}

/** How the map shown looks, so that what is drawn over it picks ink that stays legible. */
export type Tone = "dark" | "light" | "neon";
export function mapTone(map: MapLibreMap): Tone {
  const tone = map.getContainer().dataset.tone;
  return tone === "light" || tone === "neon" ? tone : "dark";
}

/** The visible area as [west, south, east, north]; west is greater than east across the 180 degree line. */
export function viewBox(map: MapLibreMap): [number, number, number, number] {
  const bounds = map.getBounds();
  const south = Math.max(-90, bounds.getSouth()), north = Math.min(90, bounds.getNorth());
  if (bounds.getEast() - bounds.getWest() >= 360) return [-180, south, 180, north];
  return [wrapLon(bounds.getWest()), south, wrapLon(bounds.getEast()), north];
}

function addMapLibreCss(): void {
  const sheet = document.createElement("style");
  sheet.textContent = mapLibreCss;
  // First in the head, so that the interface's own stylesheet can override it.
  document.head.prepend(sheet);
}

export interface MapSide {
  map: MapLibreMap;
  /** Resolves when the first style has loaded and been drawn. */
  ready: Promise<void>;
  /** To be called when the first attempt to read the state is over, whatever came of it. */
  stateTried: () => void;
}

/** The view kept over the reload of a first Windy key (ui/settings.ts), read once and forgotten. */
function keptView(): KeptView | null {
  try {
    const note = sessionStorage.getItem(RELOAD_VIEW);
    sessionStorage.removeItem(RELOAD_VIEW);
    return readViewNote(note, MIN_ZOOM, MAX_ZOOM);
  } catch {
    return null;              // no storage: the map starts as usual
  }
}

/**
 * Creates the map in #map. It stays blank until the state is known, then
 * shows the saved style; if the state cannot be read it shows the empty style.
 */
export function startMap(): MapSide {
  addMapLibreCss();
  setWorkerUrl(new URL("./map-worker.js", import.meta.url).href);
  addProtocol("pmtiles", new Protocol().tile);
  // The Terrain look's contour lines, worked out from the terrain pack (contours.ts).
  startContours();

  const kept = keptView();
  const map = new MapLibreMap({
    container: "map",
    center: kept?.center ?? START_CENTRE,
    zoom: kept?.zoom ?? START_ZOOM,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    // The picture is a flat chart: turning is allowed, tilting is not.
    pitchWithRotate: false,
    touchPitch: false,
    // The credits are in the interface's bottom strip. MapLibre's own control
    // carries links, and a link would navigate the window away to the internet.
    attributionControl: false,
  });
  const ready = new Promise<void>((resolve) => { void map.once("load", () => resolve()); });
  let style: StyleId | undefined;
  let street: Pack | undefined;
  let terrain: Pack | undefined;
  // A terrain map with a good header but tiles that cannot be read draws no
  // relief at all: after a few failed tiles of the same map, the toolbar says once that it looks damaged.
  let failedTiles = 0;
  let failedOf = "";
  const damagedSaid = new Set<string>();
  map.on("error", (event) => {
    console.warn("map:", event.error?.message ?? event);
    if (!terrain || !terrainTileFailed(event as Parameters<typeof terrainTileFailed>[0])) return;
    const of = `${terrain.file} ${terrain.bytes}`;
    if (of !== failedOf) [failedOf, failedTiles] = [of, 0];
    if (++failedTiles < DAMAGED_AFTER || damagedSaid.has(of)) return;
    damagedSaid.add(of);
    bus.emit("map:note", { words: DAMAGED_WORDS });
  });
  let options: TerrainOptions = { contours: true, tints: true };
  let shown: string | undefined;
  const show = (): void => {
    const wanted = style ?? "ops";
    // Terrain only with a terrain pack (and a street map for its names): else Operations, said once (ui/mapbar.ts).
    const drawn = lookToDraw(wanted, street, terrain);
    const terrainKey = drawn === "terrain" ? `${terrain?.file} ${terrain?.bytes} ${options.contours} ${options.tints}` : "";
    const key = `${drawn} ${street?.file ?? ""} ${street?.bytes ?? ""} ${terrainKey}`;
    if (key === shown) return;
    shown = key;
    const origin = location.origin;
    let made: StyleSpecification;
    if (!street) made = emptyStyle();
    else if (drawn === "terrain" && terrain) made = terrainStyle(street, terrain, options, origin);
    else made = streetStyle(drawn === "terrain" ? "ops" : drawn, street, origin);
    for (const addition of additions) made = addition(made);
    map.setStyle(assertLocal(made));
    // Whatever is drawn over the map (labels, the selection ring) reads this to stay legible.
    const light = street && (drawn === "light" || drawn === "neon" || drawn === "terrain");
    map.getContainer().dataset.tone = light ? (drawn === "neon" ? "neon" : "light") : "dark";
    bus.emit("map:look", { style: drawn, wanted, fellBack: street !== undefined && drawn !== wanted });
  };
  bus.on("state", (state: State) => {
    // Only ever a vector pack: a picture map (terrain, satellite) is never drawn as the street map.
    street = chooseStreetPack(state.packs);
    terrain = chooseTerrainPack(state.packs);
    options = { contours: state.settings.terrain_contours !== false, tints: state.settings.terrain_tints !== false };
    // The saved style is taken once; after that only the user's choice changes it.
    style ??= state.settings.map_style;
    show();
  });
  bus.on("style:set", (chosen) => {
    style = chosen;
    show();
  });
  const stateTried = (): void => { if (shown === undefined) show(); };

  let viewTimer: number | undefined;
  const announceView = (): void => {
    // At most a few times a second: while an object is followed the map never rests.
    viewTimer ??= window.setTimeout(() => {
      viewTimer = undefined;
      const centre = map.getCenter();
      bus.emit("view", { bbox: viewBox(map), zoom: map.getZoom(), center: [wrapLon(centre.lng), centre.lat] });
    }, VIEW_INTERVAL_MS);
  };
  map.on("moveend", announceView);
  map.on("resize", announceView);
  void ready.then(announceView);

  return { map, ready, stateTried };
}
