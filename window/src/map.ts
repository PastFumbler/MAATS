// The MapLibre map: one installed vector pack, drawn in the Operations look,
// plus the Satellite look when a satellite pack is installed too, the Terrain
// look when a terrain pack is, and the Seabed look when a seabed pack is (which
// Terrain also draws beneath its land); the styles are built in src/styles/. Everything it loads comes from the engine
// on this machine. A pack installed or removed while the window is open (the
// Map library) is taken at once: the state's packs change, and the style is
// built again. So is a map of the user's own MAATS server that comes or goes
// (docs/ARCHITECTURE.md, "Maps from your server"): the engine hands its tiles
// over on its own address, and the map falls back to this PC's maps without
// a reload.

import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import mapLibreCss from "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";

import { bus } from "./bus";
import { startContours } from "./contours";
import { horizonOf, ICE_BAND, isNearSide, projectionOf, withProjection } from "./globelogic";
import type { Horizon, Look } from "./globelogic";
import {
  chooseSatellitePack, chooseSeabedPack, chooseStreetPack, chooseTerrainPack, DAMAGED_SATELLITE_WORDS,
  DAMAGED_SEABED_WORDS, DAMAGED_WORDS, isServerPack, lookToDraw,
} from "./maplibrarylogic";
import { wrapLon } from "./motion";
import type { AnyPack, Pack, Projection, ServerPack, State } from "./protocol";
import { readViewNote, RELOAD_VIEW } from "./settingslogic";
import type { KeptView } from "./settingslogic";
import { seabedTileFailed } from "./styles/depths";
import { fadeOf, satelliteStyle, satelliteTileFailed, toneAt } from "./styles/satellite";
import { seabedStyle } from "./styles/seabed";
import { packKey, streetStyle } from "./styles/street";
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

/**
 * Refuses a style that would fetch anything from outside this machine. GeoJSON handed in whole (not an address)
 * fetches nothing and is left out of the check: the country outlines alone are 1.5 MB of it (countries.ts), and
 * would be turned into text at every change of look.
 */
function assertLocal(style: StyleSpecification): StyleSpecification {
  const sources = Object.fromEntries(Object.entries(style.sources).map(([id, source]) => [id,
    source.type === "geojson" && typeof source.data !== "string" ? { ...source, data: null } : source]));
  for (const url of JSON.stringify({ ...style, sources }).match(/\b(?:https?|wss?):\/\/[^"\\\s]*/g) ?? []) {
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
export type Tone = "dark" | "light";
export function mapTone(map: MapLibreMap): Tone {
  return map.getContainer().dataset.tone === "light" ? "light" : "dark";
}

/** The visible area as [west, south, east, north]; west is greater than east across the 180 degree line. */
export function viewBox(map: MapLibreMap): [number, number, number, number] {
  const bounds = map.getBounds();
  const south = Math.max(-90, bounds.getSouth()), north = Math.min(90, bounds.getNorth());
  if (bounds.getEast() - bounds.getWest() >= 360) return [-180, south, 180, north];
  return [wrapLon(bounds.getWest()), south, wrapLon(bounds.getEast()), north];
}

/** How the map is drawn right now: the ball or the flat map (what MapLibre has, not what was asked for). */
export function drawnProjection(map: MapLibreMap): Projection {
  try {
    return map.getProjection()?.type === "globe" ? "globe" : "mercator";
  } catch {
    return "mercator";              // no style yet
  }
}

/**
 * The near-side rule's figures for the view as it is (docs/ARCHITECTURE.md,
 * "Globe"): on the ball, which part of it faces the viewer; on the flat map, all.
 */
export function horizon(map: MapLibreMap): Horizon {
  const centre = map.getCenter();
  return horizonOf(drawnProjection(map), centre.lng, centre.lat, map.getZoom(), map.getCanvas().clientHeight,
    map.getVerticalFieldOfView());
}

/** Whether a point is on the side of the ball facing the viewer (always on the flat map): worked out once for the view. */
export function nearSide(map: MapLibreMap): (lon: number, lat: number) => boolean {
  const seen = horizon(map);
  return (lon, lat) => isNearSide(seen, lon, lat);
}

/** How far a point of the map may land from itself, there and back, and still be on the map. */
const ON_MAP_PIXELS = 2;

/**
 * The place at a point of the map (map pixels), or null where there is none: beside the ball on the globe, the
 * point found there does not come back to where it was (the same test as the countries'). Longitudes go round.
 */
export function pointOnMap(map: MapLibreMap, x: number, y: number): { lng: number; lat: number } | null {
  const at = map.unproject([x, y]);
  const back = map.project(at);
  if (!Number.isFinite(at.lat) || !Number.isFinite(at.lng)
    || Math.abs(back.x - x) > ON_MAP_PIXELS || Math.abs(back.y - y) > ON_MAP_PIXELS) return null;
  const wrapped = at.wrap();
  return { lng: wrapped.lng, lat: wrapped.lat };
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
    // The picture is a flat chart: turning is allowed, tilting is not. maxPitch 0 also stops MapLibre's
    // own Shift+Up and Shift+Down keys, which tilted it anyway; the globe's "in view" rule (horizonOf)
    // counts on a map that is never tilted.
    pitchWithRotate: false,
    touchPitch: false,
    maxPitch: 0,
    // The credits are in the interface's bottom strip. MapLibre's own control
    // carries links, and a link would navigate the window away to the internet.
    attributionControl: false,
  });
  const ready = new Promise<void>((resolve) => { void map.once("load", () => resolve()); });
  let style: StyleId | undefined;
  let street: AnyPack | undefined;
  let terrain: Pack | undefined;
  let seabed: Pack | undefined;
  let satellite: AnyPack | undefined;
  // A terrain map with a good header but tiles that cannot be read draws no
  // relief at all: after a few failed tiles of the same map, the toolbar says once that it looks damaged.
  let failedTiles = 0;
  let failedOf = "";
  const damagedSaid = new Set<string>();
  map.on("error", (event) => {
    console.warn("map:", event.error?.message ?? event);
    const failed = event as Parameters<typeof terrainTileFailed>[0];
    // The terrain map's tiles, or the seabed map's, or the satellite map's (the same rule, their own words).
    // (A map of the user's own server is never "damaged" here: its tiles fail when the server cannot be reached,
    // and the engine falls back to this PC's maps by itself.)
    const pack = terrain && terrainTileFailed(failed) ? terrain : seabed && seabedTileFailed(failed) ? seabed
      : satellite && !isServerPack(satellite) && satelliteTileFailed(failed) ? satellite : undefined;
    if (!pack) return;
    const of = packKey(pack);
    if (of !== failedOf) [failedOf, failedTiles] = [of, 0];
    if (++failedTiles < DAMAGED_AFTER || damagedSaid.has(of)) return;
    damagedSaid.add(of);
    bus.emit("map:note", {
      words: pack === seabed ? DAMAGED_SEABED_WORDS : pack === satellite ? DAMAGED_SATELLITE_WORDS : DAMAGED_WORDS,
    });
  });
  let options: TerrainOptions = { contours: true, tints: true, seabed: true, depthContours: true };
  // The flat map or the ball (docs/ARCHITECTURE.md, "Globe"): the saved setting, then the user's choice.
  let projection: Projection | undefined;
  let shown: string | undefined;
  // The Satellite look's tone follows the zoom: dark on the photos, light once they have half faded.
  let satelliteDrawn: AnyPack | undefined;
  const toneNow = (drawn: string): "dark" | "light" => {
    if (!street) return "dark";
    if (drawn === "satellite" && satellite) return toneAt(map.getZoom(), fadeOf(satellite));
    return drawn === "terrain" || drawn === "seabed" ? "light" : "dark";
  };
  const show = (): void => {
    const wanted = style ?? "ops";
    // Satellite only with a satellite pack, Terrain only with a terrain pack, Seabed only with a seabed pack (and
    // each with a street map for their names): else Operations, said once (ui/mapbar.ts). Terrain draws the sea
    // floor too, with a seabed pack and its switch on; Seabed draws the terrain's land when there is a terrain pack.
    const drawn = lookToDraw(wanted, street, terrain, seabed, satellite);
    const seabedKey = seabed ? packKey(seabed) : "-";
    const terrainKey = drawn === "terrain"
      ? `${terrain ? packKey(terrain) : ""} ${options.contours} ${options.tints} ${options.seabed !== false ? seabedKey : "-"}`
      : drawn === "seabed"
        ? `${seabedKey} ${terrain ? packKey(terrain) : "-"} ${options.depthContours} ${options.tints}`
        : drawn === "satellite" && satellite ? packKey(satellite) : "";
    const drawnAs = projection ?? "mercator";
    const key = `${drawn} ${street ? packKey(street) : ""} ${terrainKey} ${drawnAs}`;
    if (key === shown) return;
    const sameLook = shown?.replace(/ \S+$/, "") === key.replace(/ \S+$/, "");
    shown = key;
    const origin = location.origin;
    let made: StyleSpecification;
    if (!street) made = emptyStyle();
    else if (drawn === "terrain" && terrain) made = terrainStyle(street, terrain, options, origin, seabed);
    else if (drawn === "seabed" && seabed) {
      made = seabedStyle(street, seabed, terrain, { contours: options.depthContours !== false, tints: options.tints }, origin);
    }
    else if (drawn === "satellite" && satellite) made = satelliteStyle(street, satellite, origin);
    else made = streetStyle("ops", street, origin);
    for (const addition of additions) made = addition(made);
    // The projection and the air round the ball go with every style, so that a change of look keeps the ball.
    const look: Look = street ? drawn : "none";
    made = withProjection(made, drawnAs, look);
    // Only the ball switched: the style drawn is told so (MapLibre would work out the same from a whole new style).
    if (sameLook && map.isStyleLoaded()) {
      map.setProjection(made.projection!);
      map.setSky(made.sky!);
      // The ball's Antarctic ice band (globelogic.ts withProjection): put in, or taken out again.
      const at = made.layers.findIndex((layer) => layer.id === ICE_BAND);
      if (at >= 0 && !map.getLayer(ICE_BAND)) {
        map.addSource(ICE_BAND, made.sources[ICE_BAND]!);
        const before = made.layers[at + 1]?.id;
        map.addLayer(made.layers[at]!, before !== undefined && map.getLayer(before) ? before : undefined);
      } else if (at < 0 && map.getLayer(ICE_BAND)) {
        map.removeLayer(ICE_BAND);
        map.removeSource(ICE_BAND);
      }
    } else {
      map.setStyle(assertLocal(made));
    }
    const container = map.getContainer();
    // Whatever is drawn over the map (labels, the selection ring) reads this to stay legible.
    satelliteDrawn = street && drawn === "satellite" ? satellite : undefined;
    container.dataset.tone = toneNow(drawn);
    // The space round the ball is painted by styles.css, in the look's own dark.
    container.dataset.look = look;
    container.dataset.projection = drawnAs;
    const heights = {
      terrain: Boolean(street && terrain && (drawn === "terrain" || drawn === "seabed")),
      seabed: Boolean(street && seabed && (drawn === "seabed" || (drawn === "terrain" && terrain && options.seabed !== false))),
    };
    // The maps of the user's own server drawn now (only when there are some): their credits (creditlogic.ts) and
    // the strip.
    const served: ServerPack[] = [street, drawn === "satellite" ? satellite : undefined].filter(isServerPack);
    bus.emit("map:look", { style: drawn, wanted, fellBack: street !== undefined && drawn !== wanted, heights,
      ...(served.length ? { served } : {}) });
  };
  bus.on("state", (state: State) => {
    // Only ever a vector pack: a picture map (terrain, seabed, satellite) is never drawn as the street map.
    street = chooseStreetPack(state.packs);
    terrain = chooseTerrainPack(state.packs);
    seabed = chooseSeabedPack(state.packs);
    satellite = chooseSatellitePack(state.packs);
    options = {
      contours: state.settings.terrain_contours !== false, tints: state.settings.terrain_tints !== false,
      seabed: state.settings.terrain_seabed !== false, depthContours: state.settings.seabed_contours !== false,
    };
    // The saved style and projection are taken once; after that only the user's choice changes them.
    style ??= state.settings.map_style;
    projection ??= projectionOf(state.settings);
    show();
  });
  bus.on("style:set", (chosen) => {
    style = chosen;
    show();
  });
  bus.on("projection:set", (chosen) => {
    projection = chosen;
    show();
  });
  const stateTried = (): void => { if (shown === undefined) show(); };
  // While the Satellite look is drawn, its tone changes with the zoom (fleet.ts reads it every frame).
  map.on("zoom", () => {
    if (!satelliteDrawn) return;
    const container = map.getContainer();
    const tone = toneAt(map.getZoom(), fadeOf(satelliteDrawn));
    if (container.dataset.tone !== tone) container.dataset.tone = tone;
  });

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
