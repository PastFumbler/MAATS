// The outline of a race's track on the map (docs/ARCHITECTURE.md, "Races",
// "Track outlines"). A click on a race flag ("race:select") asks the engine
// for the track of its races; when a shape is found, the camera lets go of
// what it follows (as the news's "Show on map" does: "Center on" brings it
// back), the map flies to fit the whole track, and the outline is drawn: the
// track as a clear line in the map's ring colour on a dark (or, on the light
// map, white) edge, other pieces thinner, and a small chequered mark at the
// start/finish where the data gives one. The race form's line about it goes
// out as "race:track". The outline stays while the race form is open: the
// form closed (Esc, its button, another flag, a ship, a plane or a camera
// chosen, the layer switched off) takes it away.
//
// Drawn in the fleet's overlay, underneath everything (the race markers
// included); nothing in it can be pointed at. What it costs: nothing while no
// outline is on show; while one is, five small layers whose data never changes.

import type { Layer } from "@deck.gl/core";
import { IconLayer, PathLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import { bus } from "./bus";
import type { Underlay } from "./fleet";
import { FAR_SIDE } from "./globe";
import type { Ink } from "./palette";
import type { RaceTrack } from "./protocol";
import { cleanTrack, TRACK_ZOOM_MOST, trackWords, trackZoom } from "./tracklogic";
import type { TrackLineState } from "./tracklogic";

type LonLat = [number, number];
type Rgba = [number, number, number, number];

/** The flight to the track: as long as a place's. */
const FLY_MS = 1500;
/** Room round the track when it is fitted, plus whatever part of the details panel lies over the map. */
const FIT_PADDING = 60;
/** The main line and its edge, the thinner pieces and theirs, in pixels. */
const MAIN_WIDTH = 3;
const MAIN_EDGE_WIDTH = 7;
const EXTRA_WIDTH = 1.5;
const EXTRA_EDGE_WIDTH = 4;
const EXTRA_ALPHA = 190;
/** The start/finish mark, in pixels across. */
const START_SIZE = 16;

const START_CELL = 32;
const START_MAPPING = { start: { x: 0, y: 0, width: START_CELL, height: START_CELL, mask: false } };

/** What tracks.ts needs of the fleet: whether it follows something, and letting go of it. */
export interface TrackFleet {
  readonly following: boolean;
  letGo(keepZoom?: boolean): void;
}

/** What the outline offers tests and the console (window.__maats.tracks). */
export interface TracksProbe {
  shown(): {
    id: string; state: TrackLineState; source: RaceTrack["source"]; points: number; pieces: number; start: boolean;
    bbox: [number, number, number, number] | null;
  } | null;
}

/** The start/finish mark, painted once (a data URL: nothing is fetched): four by four checks in a white rim. */
function drawStart(): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = START_CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the start mark on");
  context.fillStyle = "#10151d";
  context.fillRect(0, 0, START_CELL, START_CELL);
  const inset = 5, square = (START_CELL - 2 * inset) / 4;
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      context.fillStyle = (row + column) % 2 === 0 ? "#ffffff" : "#000000";
      context.fillRect(inset + column * square, inset + row * square, square, square);
    }
  }
  context.lineWidth = 3;
  context.strokeStyle = "#ffffff";
  context.strokeRect(inset - 1.5, inset - 1.5, START_CELL - 2 * inset + 3, START_CELL - 2 * inset + 3);
  return canvas.toDataURL();
}

const path = (line: LonLat[]): LonLat[] => line;
const at = (point: LonLat): LonLat => point;

export class RaceTracks implements Underlay, TracksProbe {
  private on = false;
  /** Goes up with every question and every putting away: an answer to an older question changes nothing. */
  private turn = 0;
  private abort: AbortController | null = null;
  /** What was asked and what came back ("loading" until then). */
  private asked: { id: string; state: TrackLineState; track: RaceTrack | null } | null = null;
  /** The rows drawn: the same arrays for as long as the outline is on show. */
  private mainRows: LonLat[][] = [];
  private extraRows: LonLat[][] = [];
  private startRow: LonLat[] = [];
  private picture: string | null = null;

  constructor(private readonly map: MapLibreMap, private readonly fleet: TrackFleet) {
    bus.on("state", (state) => {
      this.on = state.layers.races === true;
      if (!this.on) this.putAway();
    });
    bus.on("race:select", (selection) => {
      const id = selection?.ids[0];
      if (id && this.on) void this.ask(id);
      else this.putAway();
    });
  }

  // What fleet.ts asks for (see Underlay). Nothing here can be pointed at.

  layers(_zoom: number, scale: number, ink: Ink): Layer[] {
    if (!this.on || (this.mainRows.length === 0 && this.extraRows.length === 0)) return [];
    const line: Rgba = [ink.ring[0], ink.ring[1], ink.ring[2], 255];
    const thin: Rgba = [ink.ring[0], ink.ring[1], ink.ring[2], EXTRA_ALPHA];
    const edge: Rgba = [ink.halo[0], ink.halo[1], ink.halo[2], 220];
    const shared = { getPath: path, widthUnits: "pixels" as const, capRounded: true, jointRounded: true, extensions: FAR_SIDE };
    const layers: Layer[] = [];
    if (this.extraRows.length) {
      layers.push(
        new PathLayer<LonLat[]>({ ...shared, id: "race-track-extra-edge", data: this.extraRows,
          getWidth: EXTRA_EDGE_WIDTH * scale, getColor: edge }),
        new PathLayer<LonLat[]>({ ...shared, id: "race-track-extra", data: this.extraRows,
          getWidth: EXTRA_WIDTH * scale, getColor: thin }),
      );
    }
    if (this.mainRows.length) {
      layers.push(
        new PathLayer<LonLat[]>({ ...shared, id: "race-track-edge", data: this.mainRows,
          getWidth: MAIN_EDGE_WIDTH * scale, getColor: edge }),
        new PathLayer<LonLat[]>({ ...shared, id: "race-track", data: this.mainRows,
          getWidth: MAIN_WIDTH * scale, getColor: line }),
      );
    }
    if (this.startRow.length) {
      this.picture ??= drawStart();
      layers.push(new IconLayer<LonLat>({
        id: "race-track-start", data: this.startRow, iconAtlas: this.picture, iconMapping: START_MAPPING,
        getIcon: () => "start", sizeUnits: "pixels", getSize: START_SIZE * scale, getPosition: at,
      }));
    }
    return layers;
  }

  owns(): boolean {
    return false;
  }

  hover(): void {
    // Nothing here can be pointed at.
  }

  click(): void {
    // Nor clicked.
  }

  // For tests and the console (window.__maats.tracks).

  shown(): ReturnType<TracksProbe["shown"]> {
    const asked = this.asked;
    if (!asked) return null;
    const track = asked.track;
    return {
      id: asked.id, state: asked.state, source: track?.source ?? null, points: track?.main?.length ?? 0,
      pieces: track?.extra.length ?? 0, start: this.startRow.length > 0, bbox: track?.bbox ?? null,
    };
  }

  // Inside.

  private async ask(id: string): Promise<void> {
    this.putAway();
    const turn = ++this.turn;
    const abort = new AbortController();
    this.abort = abort;
    this.asked = { id, state: "loading", track: null };
    this.tell();
    let raw: unknown;
    try {
      raw = await api.getRaceTrack(id, abort.signal);
    } catch {
      if (turn !== this.turn) return;
      this.asked = { id, state: "failed", track: null };
      this.tell();
      return;
    }
    if (turn !== this.turn) return;
    this.abort = null;
    const track = cleanTrack(raw, id);
    this.asked = { id, state: track?.state ?? "failed", track };
    this.tell();
    if (!track || track.state !== "found") return;
    this.mainRows = track.main ? [track.main] : [];
    this.extraRows = track.extra;
    this.startRow = track.start ? [track.start] : [];
    this.fly(track);
  }

  /** The outline goes, and a question under way is given up. */
  private putAway(): void {
    ++this.turn;
    this.abort?.abort();
    this.abort = null;
    this.mainRows = [];
    this.extraRows = [];
    this.startRow = [];
    if (this.asked) {
      this.asked = null;
      this.tell();
    }
  }

  private tell(): void {
    const asked = this.asked;
    bus.emit("race:track", asked
      ? { id: asked.id, state: asked.state, words: trackWords(asked.state, asked.track), source: asked.track?.source ?? null }
      : null);
  }

  /** Lets go of what the camera follows (keeping its zoom for "Center on") and flies to fit the whole track. */
  private fly(track: RaceTrack): void {
    const box = track.bbox;
    if (!box) return;
    if (this.fleet.following) this.fleet.letGo(true);
    const [west, south, east, north] = box;
    const fit = this.map.cameraForBounds([[west, south], [east, north]], {
      padding: this.padding(), maxZoom: TRACK_ZOOM_MOST,
    });
    const center: LonLat = fit?.center
      ? [(fit.center as { lng: number }).lng, (fit.center as { lat: number }).lat]
      : [(west + east) / 2, (south + north) / 2];
    // What still moves (a drag's glide) ends now. (MapLibre jumps instead of flying for those who asked for less motion.)
    this.map.stop();
    this.map.flyTo({ center, zoom: trackZoom(fit?.zoom ?? NaN), duration: FLY_MS });
  }

  /** Room round a fit: 60 pixels, plus whatever part of the details panel lies over the map. */
  private padding(): { top: number; right: number; bottom: number; left: number } {
    const box = this.map.getContainer().getBoundingClientRect();
    let right = FIT_PADDING;
    const details = document.getElementById("details");
    if (details && !details.hidden) {
      const panel = details.getBoundingClientRect();
      right += Math.max(0, Math.min(box.right, panel.right) - Math.max(box.left, panel.left));
    }
    // A window too small for that room: less of it, so that a fit is still possible.
    const spare = (total: number, used: number): number => Math.max(0, Math.min(used, total / 2 - 20));
    right = spare(box.width - FIT_PADDING, right);
    const side = spare(box.width, FIT_PADDING), height = spare(box.height, FIT_PADDING);
    return { top: height, right, bottom: height, left: side };
  }
}
