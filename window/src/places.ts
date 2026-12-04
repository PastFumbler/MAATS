// The place on show: the map side of the shared action "place:show"
// (docs/ARCHITECTURE.md, "Places and ship destinations"). One small layer of
// its own, drawn in the fleet's overlay ABOVE the ships and planes, that
// nothing can point at or click.
//
// A non-null "place:show": the camera stops following (the ship stays
// selected), flies to show the ship and the place together (or the place
// alone when they are too far apart to fit), and when the flight ends the place
// pings: a steady white ring stands round it for six seconds, and a second
// ring grows out of it and fades, four times, with the same calm shape as a
// news circle's ring. A steady white dot and the
// place's name stay until it is put away. From the ship, a dashed white line
// runs along the great circle to the place, labelled with the distance "in a
// straight line" and "not the sea route": it is never a route.
//
// A null "place:show" puts it away; when the place belonged to the ship that
// is still selected, the map flies back to it, at the zoom it had before, and
// follows it again (the fleet's flyBack, the flight of the map's "Center on"
// button). A change of selection puts it away without flying back.
//
// What it costs: nothing at all while no place is on show. While one is, five
// small layers of one row each and one line whose dashes are worked out again
// only when the ship has moved or the zoom has changed.

import type { Layer } from "@deck.gl/core";
import { PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Underlay } from "./fleet";
import {
  dashes, FIT_MAX_ZOOM, FIT_PADDING, fitsTogether, fitView, greatCircleKm, greatCirclePoints, isPlaceShow, linePixels,
  lineWords, mapWords, midpoint, PLACE_PING_MS, PLACE_ZOOM, placePingAt, WORDS_ON_LINE_FROM_PIXELS, wordsReach,
} from "./placelogic";
import type { PlaceShow } from "./placelogic";
import { mapScale } from "./scale";

type LonLat = [number, number];
type Rgba = [number, number, number, number];

/** The flight there and back: as long as the search box's. */
const FLY_MS = 1500;
/** The steady ring stands this far out (the only ring with reduced motion); the pulses grow from it to RING_RADIUS_FULL. */
const DOT_RADIUS = 5;
const RING_RADIUS_FULL = 38;
const RING_RADIUS_STILL = 16;
const RING_OPACITY_AT_MOST = 0.95;
const LABEL_SIZE = 12;
const LINE_LABEL_SIZE = 11;
const LABEL_OFFSET = 14;
const LINE_WIDTH = 1.5;

const WHITE: Rgba = [255, 255, 255, 255];
/** The dashed line: white, about 70 % opaque. */
const LINE_COLOUR: Rgba = [255, 255, 255, 178];
/** Under the white, a dark edge, so that the ring, the dot and the line show on the light map too. */
const EDGE: Rgba = [6, 10, 16, 200];
const HALO: Rgba = [6, 10, 16, 235];
const UNDER_LINE: Rgba = [6, 10, 16, 110];
/** The box the line's words stand on. */
const WORDS_BOX: Rgba = [9, 14, 22, 215];

const TEXT_LOOK = {
  fontFamily: '"Segoe UI", system-ui, sans-serif',
  fontWeight: 600,
  fontSettings: { sdf: true },
  outlineWidth: 3,
  outlineColor: HALO,
  getColor: WHITE,
  // Place names carry letters beyond plain ASCII ("Saint-Test Éclair"): the letters are taken from the words themselves.
  characterSet: "auto",
} as const;

/** What fleet.ts lends this layer: where the ship is, which one is selected, and its camera. */
export interface PlaceFleet {
  positionOf(id: string): LonLat | null;
  readonly selectedId: string | null;
  /** `keepZoom`: the zoom the map has now is the one "Center on" goes back to (fleet.ts). */
  letGo(keepZoom?: boolean): void;
  followAgain(): void;
  /** Flies back to the selected object at that zoom and follows it again: the one way back (fleet.ts). */
  flyBack(id: string, zoom: number | null): void;
}

interface OnShow {
  show: PlaceShow;
  /** The ship and the place could not be shown together (or the ship is not in the picture). */
  alone: boolean;
  /** The place as the one row of its layers: the same array for as long as it is on show. */
  row: LonLat[];
  /** When the flight ended and the ping began (performance.now()); null while the map is still flying. */
  landedAt: number | null;
  km: number | null;
  hours: number | null;
}

export class Places implements Underlay {
  readonly aboveAlways = true;
  private onShow: OnShow | null = null;
  /** The zoom the map had before the first place was shown, for the way back. */
  private before: { zoom: number } | null = null;
  /** Goes up with every flight: a flight overtaken by a newer one changes nothing when it ends. */
  private turn = 0;
  /** Set while the map side itself puts the place away because the selection changed: nothing flies back. */
  private quiet = false;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** The line's dashes, and what they were worked out for. */
  private line: { key: string; pieces: LonLat[][]; middle: LonLat[]; pixels: number } | null = null;

  constructor(private readonly map: MapLibreMap, private readonly fleet: PlaceFleet) {
    bus.on("place:show", (show) => (show ? this.show(show) : this.putAway()));
    // Another object, the same one clicked again, or none: the place goes, and nothing flies back.
    // (fleet.ts has already acted on the selection: this layer was created after it.)
    bus.on("fleet:select", () => this.dropQuietly());
    bus.on("search:go", () => this.dropQuietly());
    // A place from the search box (no ship of its own): the "Center on" button takes
    // the map back to what is tracked, and the place goes with nothing flying back
    // (docs/ARCHITECTURE.md, "Place search"). A destination is put away by the button itself.
    bus.on("fleet:center", () => { if (this.onShow && !this.onShow.show.from) this.dropQuietly(); });
  }

  // What fleet.ts asks for (see Underlay). Nothing here can be pointed at.

  layers(): Layer[] {
    return [];
  }

  above(zoom: number, scale: number): Layer[] {
    const on = this.onShow;
    if (!on || on.landedAt === null) return [];
    const { show } = on;
    const place: LonLat = [show.lon, show.lat];
    const layers: Layer[] = [];
    const ship = show.from ? this.fleet.positionOf(show.from.id) : null;
    const words = this.lineText(on);
    /** The line's words go under the place's name when its middle is out of sight or too short to hold them. */
    let wordsWithName = on.alone || !ship;

    if (ship) {
      const line = this.lineFor(ship, place, zoom);
      if (line.pixels < WORDS_ON_LINE_FROM_PIXELS * scale) wordsWithName = true;
      const shared = {
        data: line.pieces, getPath: (piece: LonLat[]) => piece, widthUnits: "pixels" as const,
        capRounded: false, jointRounded: true,
      };
      layers.push(
        new PathLayer<LonLat[]>({ ...shared, id: "place-line-edge", getWidth: (LINE_WIDTH + 2) * scale, getColor: UNDER_LINE }),
        new PathLayer<LonLat[]>({ ...shared, id: "place-line", getWidth: LINE_WIDTH * scale, getColor: LINE_COLOUR }),
      );
      if (!wordsWithName && words) {
        layers.push(new TextLayer<LonLat>({
          ...TEXT_LOOK, id: "place-line-words", data: line.middle, getPosition: (point) => point,
          getText: () => words, updateTriggers: { getText: words },
          getSize: LINE_LABEL_SIZE * scale, getTextAnchor: "middle", getAlignmentBaseline: "center", lineHeight: 1.25,
          // On a dark box that interrupts the dashes, as a name is written on a road: the words are never crossed out.
          background: true, getBackgroundColor: WORDS_BOX, backgroundPadding: [6 * scale, 3 * scale],
          backgroundBorderRadius: 2,
        }));
      }
    }

    const elapsed = performance.now() - on.landedAt;
    const still = this.calm.matches;
    const ping = still ? null : placePingAt(elapsed);
    if (elapsed < PLACE_PING_MS) {
      const ring = {
        data: on.row, getPosition: (point: LonLat) => point, radiusUnits: "pixels" as const,
        filled: false, stroked: true, lineWidthUnits: "pixels" as const,
      };
      // One steady ring stands for the six seconds (the only one with reduced
      // motion), so that the place is found at a glance among a harbour's ships;
      // the pulses grow out of it (added by the fixer: the pulses alone were missed).
      const hold = { ...ring, getRadius: RING_RADIUS_STILL * scale, opacity: RING_OPACITY_AT_MOST };
      layers.push(
        new ScatterplotLayer<LonLat>({ ...hold, id: "place-hold-edge", getLineWidth: 5 * scale, getLineColor: EDGE }),
        new ScatterplotLayer<LonLat>({ ...hold, id: "place-hold", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
      );
      if (ping) {
        const start = RING_RADIUS_STILL * scale;
        const pulse = { ...ring, getRadius: start + (RING_RADIUS_FULL * scale - start) * ping.grow,
          opacity: RING_OPACITY_AT_MOST * ping.alpha };
        layers.push(
          new ScatterplotLayer<LonLat>({ ...pulse, id: "place-ping-edge", getLineWidth: 5 * scale, getLineColor: EDGE }),
          new ScatterplotLayer<LonLat>({ ...pulse, id: "place-ping", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
        );
      }
    }

    layers.push(new ScatterplotLayer<LonLat>({
      id: "place-dot", data: on.row, getPosition: (point) => point,
      radiusUnits: "pixels", getRadius: DOT_RADIUS * scale, getFillColor: WHITE,
      stroked: true, lineWidthUnits: "pixels", getLineWidth: 1.5, getLineColor: EDGE,
    }));
    // Alone, the ship and the middle of the line are out of sight: the line's words go under the place's own.
    const label = wordsWithName && words ? `${mapWords(show)}\n${words}` : mapWords(show);
    layers.push(new TextLayer<LonLat>({
      ...TEXT_LOOK, id: "place-label", data: on.row, getPosition: (point) => point,
      getText: () => label, updateTriggers: { getText: label },
      getSize: LABEL_SIZE * scale, getTextAnchor: "start", getAlignmentBaseline: "center",
      getPixelOffset: [LABEL_OFFSET * scale, 0], lineHeight: 1.25,
      // On the same dark box as the line's words: it reads among the ships' names, and is not taken for one.
      background: true, getBackgroundColor: WORDS_BOX, backgroundPadding: [5 * scale, 3 * scale],
      backgroundBorderRadius: 2,
    }));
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

  // For tests and the console (window.__maats.places).

  /** The place on show, or null. `line`: the dashed line is drawn; `pinging`: the six seconds of the ping. */
  shown(): {
    lat: number; lon: number; label: string; sure: boolean; line: boolean; pinging: boolean; alone: boolean;
    km: number | null; hours: number | null; landed: boolean; words: string | null; from: string | null;
    bbox: [number, number, number, number] | null; zoom: number | null;
  } | null {
    const on = this.onShow;
    if (!on) return null;
    const landed = on.landedAt !== null;
    const ship = on.show.from ? this.fleet.positionOf(on.show.from.id) : null;
    return {
      lat: on.show.lat, lon: on.show.lon, label: on.show.label, sure: on.show.sure,
      line: landed && ship !== null, pinging: landed && performance.now() - on.landedAt! < PLACE_PING_MS,
      alone: on.alone, km: on.km, hours: on.hours, landed, words: this.lineText(on), from: on.show.from?.id ?? null,
      bbox: on.show.bbox ?? null, zoom: on.show.zoom ?? null,
    };
  }

  // Inside.

  private show(show: PlaceShow): void {
    if (!isPlaceShow(show)) return;
    // The camera lets go, or it would pull the flight back each frame. The ship stays selected.
    // A place of its own (from the search box) lets go as "Show on map" does: the zoom the
    // map has is the one "Center on" goes back to. A destination keeps its own way back.
    this.fleet.letGo(!show.from);
    this.before ??= { zoom: this.map.getZoom() };
    const place: LonLat = [show.lon, show.lat];
    const ship = show.from ? this.fleet.positionOf(show.from.id) : null;
    let alone = show.from !== undefined;
    let view: { center: LonLat; zoom: number } | null = null;
    const km = show.from ? show.from.km ?? (ship ? Math.round(greatCircleKm(ship, place) * 10) / 10 : null) : null;
    const hours = show.from && show.from.speed_kn >= 1 ? show.from.hours : null;
    const onShow: OnShow = { show, alone, row: [place], landedAt: null, km, hours };
    if (ship) {
      const { clientWidth: width, clientHeight: height } = this.map.getContainer();
      const scale = mapScale(), padding = this.padding();
      // The place's name is written to its right: it must be in the picture too.
      const reach = (words: string): number => wordsReach(words, LABEL_SIZE * scale, LABEL_OFFSET * scale);
      let fit = fitView(ship, place, width, height, padding, FIT_MAX_ZOOM, reach(mapWords(show)));
      // So close that the line will be too short for its words: they go under the name, and must fit as well.
      const words = this.lineText(onShow);
      if (words && linePixels(greatCirclePoints(ship, place), fit.zoom) < WORDS_ON_LINE_FROM_PIXELS * scale) {
        fit = fitView(ship, place, width, height, padding, FIT_MAX_ZOOM, reach(`${mapWords(show)}\n${words}`));
      }
      if (fitsTogether(fit.zoom)) {
        view = fit;
        alone = false;
      }
    }
    this.onShow = { ...onShow, alone };
    this.line = null;
    const turn = ++this.turn;
    // (MapLibre jumps instead of flying for those who asked for less motion.)
    this.fly(turn, () => {
      if (view) this.map.flyTo({ center: view.center, zoom: view.zoom, duration: FLY_MS });
      else if (show.bbox && !show.from) {
        const [west, south, east, north] = show.bbox;
        this.map.fitBounds([[west, south], [east < west ? east + 360 : east, north]],
          { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: FLY_MS });
      } else {
        this.map.flyTo({ center: place, zoom: show.zoom ?? PLACE_ZOOM, duration: FLY_MS });
      }
    }, () => {
      if (this.onShow?.show === show) this.onShow.landedAt = performance.now();
    });
  }

  private putAway(): void {
    const on = this.onShow;
    if (!on) return;
    this.onShow = null;
    this.line = null;
    const before = this.before;
    this.before = null;
    const id = on.show.from?.id;
    if (this.quiet || id === undefined || this.fleet.selectedId !== id) {
      ++this.turn;   // a flight still under way changes nothing when it ends
      return;
    }
    // Back to the ship it belonged to, at the zoom the map had, and follow it again: the same
    // flight as the map's "Center on" button (docs/ARCHITECTURE.md, "Tracking and looking around").
    ++this.turn;   // a flight to the place still under way changes nothing when it ends
    if (!this.fleet.positionOf(id)) {
      this.fleet.followAgain();
      return;
    }
    this.fleet.flyBack(id, before?.zoom ?? null);
  }

  /** The selection changed: the place goes, nothing flies back (fleet.ts already did what the selection asks). */
  private dropQuietly(): void {
    if (!this.onShow) return;
    this.quiet = true;
    try {
      bus.emit("place:show", null);
    } finally {
      this.quiet = false;
    }
  }

  /** Starts a flight and calls `landed` when it ends (or is cut short), unless a newer flight has begun. */
  private fly(turn: number, start: () => void, landed: () => void): void {
    let done = false;
    const end = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.map.off("moveend", end);
      if (turn === this.turn) landed();
    };
    // Should the map not move at all (it is already there), the flight still ends.
    const timer = window.setTimeout(end, FLY_MS + 800);
    this.map.on("moveend", end);
    start();
  }

  /** Room round a fit: 60 pixels, plus whatever part of the details panel lies over the map. */
  private padding(): { top: number; right: number; bottom: number; left: number } {
    let right = FIT_PADDING;
    const details = document.getElementById("details");
    if (details && !details.hidden) {
      const box = this.map.getContainer().getBoundingClientRect();
      const panel = details.getBoundingClientRect();
      right += Math.max(0, Math.min(box.right, panel.right) - Math.max(box.left, panel.left));
    }
    return { top: FIT_PADDING, right, bottom: FIT_PADDING, left: FIT_PADDING };
  }

  private lineText(on: OnShow): string | null {
    if (!on.show.from || on.km === null) return null;
    return lineWords(on.km, on.hours, on.show.from.speed_kn).join("\n");
  }

  /** The dashes from the ship to the place, worked out again only when the ship moved or the zoom changed. */
  private lineFor(ship: LonLat, place: LonLat, zoom: number): { pieces: LonLat[][]; middle: LonLat[]; pixels: number } {
    // A ship moves a metre or so a frame at most: a hundred-thousandth of a degree is a metre.
    const key = `${ship[0].toFixed(5)},${ship[1].toFixed(5)}@${zoom.toFixed(2)}`;
    if (this.line?.key === key) return this.line;
    const points = greatCirclePoints(ship, place);
    this.line = { key, pieces: dashes(points, zoom), middle: [midpoint(ship, place)], pixels: linePixels(points, zoom) };
    return this.line;
  }
}
