// Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on
// the map"). Two layers, "Ports" and "Airports", drawn from the place lists on
// this PC: the engine answers per view (GET /api/infra?bbox=&zoom=) with at
// most a few hundred marks, the larger first; nothing is fetched from outside.
//
// What is drawn where:
//  - in the fleet's overlay, under the ships and planes (an underlay, as the
//    cameras are): a port as a ring sized by the port's size, an airport as a
//    small plane sign, and their words (an airport's code, then its name; a
//    port's name one zoom after its ring). Ships and planes stay on top and win
//    the pointer (fleet.ts, fleetFirst). On the ball, what lies behind it is
//    neither drawn nor pointed at (deck.gl leaves out a billboard on the far
//    side), and no name is given room there.
//  - in the map's own style, while Airports is on: a thin outline and a faint
//    fill on the street map's aerodrome land, and its runways as brighter lines
//    from about zoom 8, in the colours of the look, under the borders and the
//    place names (map.ts, addToEveryStyle). No port has an outline: the lists
//    hold no port areas.
//
// Why an underlay and not MapLibre symbols: a MapLibre symbol cannot be put
// under deck.gl's ships and planes, which lie in their own canvas above the
// map, so a click on a port's name would be a click on the map, never on a
// ship moored in front of it; and the pointer rule of the cameras and the
// news (a ship or plane a few pixels away wins) would have to be written a
// second time. In the overlay the marks share fleet.ts's one picking pass.
//
// The names are given room when the map comes to rest, never per frame
// (infralogic.ts, chooseLabels): the larger places first; a name that would
// overlap another is left out, its mark stays. While the camera follows a ship
// or plane the map never rests: the names are then placed again only with the
// view event (at most four times a second), and the drawn rows are kept as
// they are when nothing changed, so deck.gl builds nothing again. The ships'
// and planes' own names give way to these (fleet.ts asks nameBoxes()), and
// the pointer over a mark shows its name on the hover card.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { LayerSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

import { api } from "./api";
import { bus } from "./bus";
import { boxInside, growBox, inBox } from "./camlogic";
import type { Box } from "./camlogic";
import type { Underlay } from "./fleet";
import { SDF_TEXT } from "./glyphs";
import { drawableText, needsShaping } from "./glyphlogic";
import {
  chooseLabels, cleanInfraView, LABEL_GAP, LABEL_SIZE, labelWidth, markShows, NO_LISTS_HINT, NO_LISTS_WORDS, PLANE_SIGN,
  RING_RADIUS, sameDrawn,
} from "./infralogic";
import type { NameBox } from "./layers";
import { addToEveryStyle, nearSide, viewBox } from "./map";
import type { Ink } from "./palette";
import { RIM_COLOUR } from "./palette";
import type { InfraMark, InfraView } from "./protocol";
import { mapScale } from "./scale";
import { spinning } from "./spin";
import { SOURCE } from "./styles/street";
import { hazardAreasBefore } from "./wxlogic";

type Rgba = [number, number, number, number];
type LonLat = [number, number];

/** The engine is asked for a box this much larger than the view, so that small moves need no new request. */
const MARGIN_SHARE = 0.25;
const ASK_GAP_MS = 400;
const RETRY_MS = 10_000;
/** Nothing is drawn or asked for further out: the largest places show from zoom 4. */
export const INFRA_FROM_ZOOM = 4;
const HALO_PIXELS = 10;
const CHOSEN_PIXELS = 13;
const HOVER_PIXELS = 11;

/** A port's ring: teal, apart from the ships' blues, the cameras' greens and the news colours. */
const PORT_INK: Rgba = [64, 214, 200, 255];
const PORT_INK_LIGHT: Rgba = [0, 120, 112, 255];
/** An airport's plane sign: a pale violet, apart from the planes' ambers. */
const AIRPORT_INK: Rgba = [190, 172, 255, 255];
const AIRPORT_INK_LIGHT: Rgba = [86, 56, 170, 255];
const CHOSEN: Rgba = [255, 255, 255, 255];

/** The outlines in the map's own style: their ids, and their colours on a dark and on a light look. */
export const OUTLINE_FILL = "infra-aerodrome-fill";
export const OUTLINE_LINE = "infra-aerodrome-line";
export const OUTLINE_RUNWAYS = "infra-runways";
const OUTLINE_IDS = [OUTLINE_FILL, OUTLINE_LINE, OUTLINE_RUNWAYS] as const;
const OUTLINE_COLOURS = {
  dark: { edge: "#8f86d9", fill: "#8f86d9", runway: "#c9c2ff" },
  light: { edge: "#5a3fa8", fill: "#7a63c4", runway: "#3a2a78" },
} as const;
const OUTLINE_FROM = 6;
const RUNWAYS_FROM = 8;

// ---------------------------------------------------------------- the plane sign

const CELL = 64;
const MAPPING = {
  plane: { x: 0, y: 0, width: CELL, height: CELL, mask: true },
  planeRim: { x: CELL + 8, y: 0, width: CELL, height: CELL, mask: true },
};

function planePath(context: CanvasRenderingContext2D, x: number): void {
  // A plane seen from above, nose up: body, wings, tail.
  context.beginPath();
  context.moveTo(x + 32, 6);
  context.quadraticCurveTo(x + 37, 10, x + 36, 22);
  context.lineTo(x + 58, 34); context.lineTo(x + 58, 40); context.lineTo(x + 36, 34);
  context.lineTo(x + 35, 48); context.lineTo(x + 44, 55); context.lineTo(x + 44, 59);
  context.lineTo(x + 32, 56); context.lineTo(x + 20, 59); context.lineTo(x + 20, 55);
  context.lineTo(x + 29, 48); context.lineTo(x + 28, 34); context.lineTo(x + 6, 40);
  context.lineTo(x + 6, 34); context.lineTo(x + 28, 22);
  context.quadraticCurveTo(x + 27, 10, x + 32, 6);
  context.closePath();
}

let atlas: string | null = null;
function signAtlas(): string {
  if (atlas) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = 2 * CELL + 8;
  canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the airport sign on");
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineJoin = "round";
  planePath(context, 0);
  context.fill();
  context.lineWidth = 9;
  planePath(context, CELL + 8);
  context.fill();
  context.stroke();
  atlas = canvas.toDataURL();
  return atlas;
}

// ---------------------------------------------------------------- the outlines

/** How light a "#rrggbb" colour is, 0 to 1; null for anything else. */
function lightness(colour: unknown): number | null {
  if (typeof colour !== "string" || !/^#[0-9a-f]{6}$/i.test(colour)) return null;
  const part = (at: number): number => parseInt(colour.slice(at, at + 2), 16) / 255;
  return 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
}

/** The look of a style, from the colour of its land: the outlines' colours follow it. */
function toneOf(layers: readonly LayerSpecification[]): "dark" | "light" {
  const earth = layers.find((layer) => layer.id === "earth");
  const paint = earth && "paint" in earth ? earth.paint as Record<string, unknown> | undefined : undefined;
  const light = lightness(paint?.["fill-color"]);
  return light !== null && light > 0.5 ? "light" : "dark";
}

function outlineLayers(tone: "dark" | "light", visible: boolean): LayerSpecification[] {
  const colours = OUTLINE_COLOURS[tone];
  const visibility = visible ? "visible" : "none";
  return [
    {
      id: OUTLINE_FILL, type: "fill", source: SOURCE, "source-layer": "landuse", minzoom: OUTLINE_FROM,
      filter: ["in", "kind", "aerodrome"], layout: { visibility },
      paint: { "fill-color": colours.fill, "fill-opacity": 0.12 },
    },
    {
      id: OUTLINE_LINE, type: "line", source: SOURCE, "source-layer": "landuse", minzoom: OUTLINE_FROM,
      filter: ["in", "kind", "aerodrome"], layout: { visibility, "line-join": "round" },
      paint: {
        "line-color": colours.edge, "line-opacity": 0.85,
        "line-width": ["interpolate", ["linear"], ["zoom"], OUTLINE_FROM, 0.6, 12, 1.4] as never,
      },
    },
    {
      id: OUTLINE_RUNWAYS, type: "line", source: SOURCE, "source-layer": "roads", minzoom: RUNWAYS_FROM,
      filter: ["==", "kind_detail", "runway"], layout: { visibility, "line-cap": "butt" },
      paint: {
        "line-color": colours.runway, "line-opacity": 0.9,
        "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], RUNWAYS_FROM, 1, 12, 4, 16, 18] as never,
      },
    },
  ] as LayerSpecification[];
}

// ---------------------------------------------------------------- the layer

interface Asked { box: Box; zoom: number; ports: boolean; airports: boolean; more: boolean }
interface Label { mark: InfraMark; text: string; at: LonLat }

/** What the ports and airports offer tests and the console (window.__maats.infra). */
export interface InfraProbe {
  on: () => { ports: boolean; airports: boolean };
  lists: () => InfraView["lists"] | null;
  /** The marks drawn now, with where each is on the page; `label` is what its words say ("" for none). */
  marks: () => { id: string; kind: "port" | "airport"; size: string; lat: number; lon: number; x: number; y: number;
    label: string }[];
  /** How many marks the engine sent, and whether it held some back. */
  held: () => { count: number; more: boolean };
  /** What the map itself holds of the outlines: whether each layer is there and shown, and where it lies. */
  outlines: () => { layers: { id: string; at: number; visible: boolean }[]; firstName: number; firstBorder: number;
    source: boolean };
  asked: () => number;
  /** How often the drawn rows were built anew (deck.gl builds its layers again each time). */
  rebuilt: () => number;
  /** Where the names drawn now lie on the map's canvas, in pixels (the ships' names give way to them). */
  nameBoxes: () => NameBox[];
}

/** What infra.ts needs of the fleet: whether the camera follows something (the map never rests then). */
export interface InfraFleet {
  readonly following: boolean;
}

export class Infra implements Underlay {
  private ports = false;
  private airports = false;
  private lists: InfraView["lists"] | null = null;
  private marks: InfraMark[] = [];
  private more = false;
  /** Drawn now, by kind; the labels placed when the map last came to rest. */
  private portRows: InfraMark[] = [];
  private airportRows: InfraMark[] = [];
  private halos: InfraMark[] = [];
  private labels: Label[] = [];
  private asked: Asked | null = null;
  private asking: AbortController | null = null;
  private askTimer: number | undefined;
  private retryTimer: number | undefined;
  /** When the engine was last asked (performance.now()): asks are at least ASK_GAP_MS apart. */
  private askedAt = -Infinity;
  private askedCount = 0;
  private rebuiltCount = 0;
  /** A wait for the style being built, to show or hide the outlines in it once it is there. */
  private outlinesPending = false;
  private selected: string | null = null;
  private chosenRow: InfraMark[] = [];
  private hovered: InfraMark | null = null;
  private shownKey = "";
  /** "Not downloaded yet" was said on the map since the layers were last switched on. */
  private saidNoLists = false;

  constructor(private readonly map: MapLibreMap, private readonly fleet?: InfraFleet) {
    addToEveryStyle((style) => this.addOutlines(style));
    bus.on("state", (state) => {
      const ports = state.layers.ports === true;
      const airports = state.layers.airports === true;
      if (ports === this.ports && airports === this.airports) return;
      const airportsChanged = airports !== this.airports;
      this.ports = ports;
      this.airports = airports;
      if (airportsChanged) this.syncOutlines();
      // The card of a place whose layer went off closes with it.
      const chosen = bus.latest("infra:select");
      if (chosen && !(chosen.kind === "port" ? ports : airports)) bus.emit("infra:select", null);
      if (!ports && !airports) this.switchOff();
      else {
        this.asked = null;
        this.marks = this.marks.filter((mark) => (mark.kind === "port" ? ports : airports));
        this.choose();
        this.consider();
      }
    });
    bus.on("view", () => {
      this.consider();
      this.choose();
    });
    bus.on("infra:select", (selection) => {
      this.selected = selection?.id ?? null;
      this.chosenRow = [];
    });
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
    // While the camera follows, or the globe spins, moveend comes every frame: the view event (above) places the names then.
    map.on("moveend", () => { if (!this.fleet?.following && !spinning()) this.choose(); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(_zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (this.halos.length === 0) return [];
    const light = ink.label[0] < 128;
    const portInk = light ? PORT_INK_LIGHT : PORT_INK;
    const airportInk = light ? AIRPORT_INK_LIGHT : AIRPORT_INK;
    const position = (mark: InfraMark): LonLat => [mark.lon, mark.lat];
    const layers: Layer[] = [];
    if (this.portRows.length) {
      const rings = {
        data: this.portRows, getPosition: position, radiusUnits: "pixels" as const, billboard: true,
        filled: false, stroked: true, lineWidthUnits: "pixels" as const,
        getRadius: (mark: InfraMark) => RING_RADIUS[mark.size] * scale, updateTriggers: { getRadius: scale },
      };
      layers.push(
        new ScatterplotLayer<InfraMark>({ ...rings, id: "infra-port-rims", getLineWidth: 4 * scale, getLineColor: RIM_COLOUR }),
        new ScatterplotLayer<InfraMark>({ ...rings, id: "infra-ports", getLineWidth: 1.8 * scale, getLineColor: portInk }),
      );
    }
    if (this.airportRows.length) {
      const signs = {
        data: this.airportRows, iconAtlas: signAtlas(), iconMapping: MAPPING, sizeUnits: "pixels" as const,
        getPosition: position, getSize: (mark: InfraMark) => PLANE_SIGN[mark.size] * scale,
        updateTriggers: { getSize: scale },
      };
      layers.push(
        new IconLayer<InfraMark>({ ...signs, id: "infra-airport-rims", getIcon: () => "planeRim", getColor: RIM_COLOUR }),
        new IconLayer<InfraMark>({ ...signs, id: "infra-airports", getIcon: () => "plane", getColor: airportInk }),
      );
    }
    if (this.labels.length) {
      layers.push(new TextLayer<Label>({
        ...SDF_TEXT, id: "infra-labels", data: this.labels, getPosition: (label) => label.at, getText: (label) => label.text,
        getSize: LABEL_SIZE * scale, getColor: ink.label, outlineWidth: 3, outlineColor: ink.halo, fontWeight: 600,
        getTextAnchor: "start", getAlignmentBaseline: "center", getPixelOffset: [LABEL_GAP * scale, 0],
        updateTriggers: { getPixelOffset: scale }, characterSet: "auto",
      }));
    }
    // The unseen disc the pointer finds, over both kinds.
    layers.push(new ScatterplotLayer<InfraMark>({
      id: "infra-halo", data: this.halos, getPosition: position, radiusUnits: "pixels", billboard: true,
      getRadius: HALO_PIXELS * scale, getFillColor: [0, 0, 0, 0], stroked: false, pickable: true,
    }));
    const hovered = this.hovered;
    if (hovered && hovered.id !== this.selected) {
      layers.push(new ScatterplotLayer<InfraMark>({
        id: "infra-hover", data: [hovered], getPosition: position, updateTriggers: { getPosition: frame },
        radiusUnits: "pixels", billboard: true, getRadius: HOVER_PIXELS * scale, filled: false, stroked: true,
        lineWidthUnits: "pixels", getLineWidth: 2, getLineColor: ink.ring,
      }));
    }
    return layers;
  }

  /** The place open on its card: a white ring above the ships (never pointed at). */
  above(_zoom: number, scale: number): Layer[] {
    if (this.selected === null) return [];
    const chosen = this.halos.find((mark) => mark.id === this.selected);
    if (!chosen) return [];
    if (this.chosenRow[0] !== chosen) this.chosenRow = [chosen];
    return [new ScatterplotLayer<InfraMark>({
      id: "infra-chosen", data: this.chosenRow, getPosition: (mark) => [mark.lon, mark.lat], radiusUnits: "pixels",
      billboard: true, getRadius: CHOSEN_PIXELS * scale, filled: false, stroked: true, lineWidthUnits: "pixels",
      getLineWidth: 2, getLineColor: CHOSEN,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === "infra-halo";
  }

  /**
   * Where the names drawn now lie on the map's canvas, in pixels, worked out
   * again from where the map puts them now (fleet.ts: a ship's or plane's
   * name that would cross one is left out, so the port's name stays readable).
   */
  nameBoxes(): NameBox[] {
    if (this.labels.length === 0) return [];
    const scale = mapScale();
    const size = LABEL_SIZE * scale;
    const near = nearSide(this.map);
    const middle = this.map.getCenter().lng;
    const boxes: NameBox[] = [];
    for (const label of this.labels) {
      const [lon, lat] = label.at;
      if (!near(lon, lat)) continue;
      const at = this.map.project([lon + 360 * Math.round((middle - lon) / 360), lat]);
      const left = at.x + LABEL_GAP * scale;
      boxes.push({ left, right: left + labelWidth(label.text, size), top: at.y - size * 0.65, bottom: at.y + size * 0.65 });
    }
    return boxes;
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const mark = (info?.object as InfraMark | undefined) ?? null;
    if (!mark) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("infra:hover", null);
      return;
    }
    this.hovered = mark;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("infra:hover", { id: mark.id, kind: mark.kind, name: mark.name, code: mark.code, x: pageX, y: pageY });
  }

  /** The port's or airport's name (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    return (info.object as InfraMark | undefined)?.name ?? null;
  }

  click(info: PickingInfo): void {
    const mark = info.object as InfraMark | undefined;
    if (mark) bus.emit("infra:select", { id: mark.id, kind: mark.kind, name: mark.name });
  }

  probe(): InfraProbe {
    return {
      on: () => ({ ports: this.ports, airports: this.airports }),
      lists: () => this.lists,
      marks: () => {
        const corner = this.map.getContainer().getBoundingClientRect();
        const middle = this.map.getCenter().lng;
        const words = new Map(this.labels.map((label) => [label.mark.id, label.text]));
        return this.halos.map((mark) => {
          const at = this.map.project([mark.lon + 360 * Math.round((middle - mark.lon) / 360), mark.lat]);
          return { id: mark.id, kind: mark.kind, size: mark.size, lat: mark.lat, lon: mark.lon,
            x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y, label: words.get(mark.id) ?? "" };
        });
      },
      held: () => ({ count: this.marks.length, more: this.more }),
      outlines: () => {
        const { map } = this;
        const ids = map.getLayersOrder();
        return {
          layers: OUTLINE_IDS.map((id) => ({ id, at: ids.indexOf(id), visible: map.getLayer(id)
            ? map.getLayoutProperty(id, "visibility") !== "none" : false })),
          firstName: ids.findIndex((id) => map.getLayer(id)?.type === "symbol"),
          firstBorder: ids.findIndex((id) => /^boundaries/.test(id)),
          source: !!map.getSource(SOURCE),
        };
      },
      asked: () => this.askedCount,
      rebuilt: () => this.rebuiltCount,
      nameBoxes: () => this.nameBoxes(),
    };
  }

  // Inside.

  private switchOff(): void {
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.asking?.abort();
    this.asking = null;
    this.asked = null;
    this.marks = [];
    this.more = false;
    this.lists = null;
    this.saidNoLists = false;
    this.hover(null, 0, 0);
    this.portRows = this.airportRows = this.halos = [];
    this.labels = [];
    this.announce();
  }

  /** Which marks are drawn at this zoom, and which of them get their words (the map at rest). */
  private choose(): void {
    const zoom = this.map.getZoom();
    const shown = zoom < INFRA_FROM_ZOOM ? [] : this.marks.filter((mark) => markShows(mark, zoom)
      && (mark.kind === "port" ? this.ports : this.airports));
    const scale = mapScale();
    const canvas = this.map.getCanvas();
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const near = nearSide(this.map);
    const middle = this.map.getCenter().lng;
    const placed = chooseLabels(shown, zoom, scale, (mark) => {
      if (!near(mark.lon, mark.lat)) return null;
      const at = this.map.project([mark.lon + 360 * Math.round((middle - mark.lon) / 360), mark.lat]);
      return at.x < -50 || at.y < -20 || at.x > width + 20 || at.y > height + 20 ? null : { x: at.x, y: at.y };
    });
    const byId = new Map(shown.map((mark) => [mark.id, mark]));
    const labels = placed.flatMap(({ id, text }) => {
      const mark = byId.get(id)!;
      const words = drawableText(text);
      // Writing that cannot be drawn letter by letter keeps only its code.
      if (needsShaping(words)) return mark.code && words !== mark.code ? [{ mark, text: mark.code, at: [mark.lon, mark.lat] as LonLat }] : [];
      return [{ mark, text: words, at: [mark.lon, mark.lat] as LonLat }];
    });
    // The same marks with the same words: the rows drawn are kept, so deck.gl builds nothing again
    // (while the camera follows, this runs a few times a second and nearly always finds nothing new).
    if (!sameDrawn(this.halos, shown, this.labels, labels)) {
      this.halos = shown;
      this.portRows = shown.filter((mark) => mark.kind === "port");
      this.airportRows = shown.filter((mark) => mark.kind === "airport");
      this.labels = labels;
      this.rebuiltCount++;
    }
    if (this.hovered && !byId.has(this.hovered.id)) this.hover(null, 0, 0);
    this.announce();
  }

  /** Tells the switches how many marks are drawn in view. */
  private announce(): void {
    const box = viewBox(this.map);
    let ports = 0, airports = 0;
    for (const mark of this.halos) {
      if (!inBox(mark.lat, mark.lon, box)) continue;
      if (mark.kind === "port") ports++;
      else airports++;
    }
    const told = { ports, airports, lists: this.lists };
    const key = JSON.stringify(told);
    if (key === this.shownKey) return;
    this.shownKey = key;
    bus.emit("infra:shown", told);
  }

  /** The view or the switches changed: decides whether the engine must be asked again. */
  private consider(): void {
    if (!this.ports && !this.airports) return;
    const zoom = this.map.getZoom();
    if (zoom < INFRA_FROM_ZOOM && this.lists !== null) {
      // Nothing is drawn or asked for out here (the lists were read once: the switches say whether there are any).
      return;
    }
    const box = viewBox(this.map);
    const asked = this.asked;
    const needed = asked === null || asked.ports !== this.ports || asked.airports !== this.airports
      || !boxInside(box, asked.box)
      // Each size shows from a whole zoom: one more zoom in may bring more of them.
      || Math.floor(zoom) > Math.floor(asked.zoom)
      // Out of the zoom the answer was for: what it held back may now be wanted elsewhere.
      || (asked.more && Math.floor(zoom) !== Math.floor(asked.zoom));
    if (!needed) return;
    // At most one ask every ASK_GAP_MS, and an ask waiting is never put off again: while the camera
    // follows, the view changes four times a second, and a wait begun anew each time never ended.
    if (this.askTimer !== undefined) return;
    this.askTimer = window.setTimeout(() => {
      this.askTimer = undefined;
      void this.ask();
    }, Math.max(0, this.askedAt + ASK_GAP_MS - performance.now()));
  }

  private async ask(): Promise<void> {
    if (!this.ports && !this.airports) return;
    const zoom = this.map.getZoom();
    const box = growBox(viewBox(this.map), MARGIN_SHARE);
    const switches = { ports: this.ports, airports: this.airports };
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.asking?.abort();
    const asking = new AbortController();
    this.asking = asking;
    this.askedAt = performance.now();
    this.askedCount++;
    try {
      const answer = cleanInfraView(await api.getInfra(box, Math.max(zoom, 0), asking.signal));
      if (asking.signal.aborted || this.ports !== switches.ports || this.airports !== switches.airports) return;
      if (!answer) throw new Error("not an answer of GET /api/infra");
      this.lists = answer.lists;
      if (answer.lists === "none" && !this.saidNoLists) {
        // Said once on the map, pointing to the download that is already in Settings.
        this.saidNoLists = true;
        bus.emit("map:note", { words: `${NO_LISTS_WORDS}. ${NO_LISTS_HINT}` });
      }
      this.asked = { box, zoom, ...switches, more: answer.more };
      this.marks = answer.marks.filter((mark) => (mark.kind === "port" ? this.ports : this.airports));
      this.more = answer.more;
      this.choose();
      // The view may have moved on while this was under way.
      this.consider();
    } catch (error) {
      if (asking.signal.aborted) return;
      console.warn("could not read the ports and airports of this area", error);
      // (A timer of its own: a view that moves meanwhile is asked for as usual.)
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = undefined;
        void this.ask();
      }, RETRY_MS);
    } finally {
      if (this.asking === asking) this.asking = null;
    }
  }

  /** Every style the map builds carries the outlines, shown only while Airports is on. */
  private addOutlines(style: StyleSpecification): StyleSpecification {
    if (!style.sources[SOURCE]) return style;
    const layers = style.layers.filter((layer) => !(OUTLINE_IDS as readonly string[]).includes(layer.id));
    const before = hazardAreasBefore(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    // The switch as the engine last said it: a style built inside that same "state" event (map.ts hears it
    // first, before this.airports follows it) is already built right, after a new start or a reload.
    const state = bus.latest("state");
    const airports = state ? state.layers.airports === true : this.airports;
    layers.splice(at, 0, ...outlineLayers(toneOf(layers), airports));
    return { ...style, layers };
  }

  /**
   * The outlines shown or hidden with the Airports switch (they are in every
   * style already). A style still being built has none of its layers yet
   * (and says nothing about it): they are set once it has them.
   */
  private syncOutlines(): void {
    const visibility = this.airports ? "visible" : "none";
    let missing = false;
    try {
      for (const id of OUTLINE_IDS) {
        if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", visibility);
        else missing = true;
      }
    } catch {
      missing = true;
    }
    // Only while a style is loading: a loaded style without them (no street map pack) never gets them.
    if (!missing || this.outlinesPending || this.map.isStyleLoaded()) return;
    this.outlinesPending = true;
    void this.map.once("styledata", () => {
      this.outlinesPending = false;
      this.syncOutlines();
    });
  }
}
