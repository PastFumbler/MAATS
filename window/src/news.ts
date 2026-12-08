// News on the map: one circle for every news item that has a position and is
// a disruption (the engine decides which: its "pins"). A steady dot in the
// colour of its severity with, in its middle, the dark glyph of what happened
// (an earthquake, a strike, a closure ...: "News symbols", src/newsglyphs.ts;
// the dark middle also keeps it from being taken for a plane's dot), and a
// ring that grows out of it and fades, calmly, once every 2.4 seconds. Drawn in the fleet's overlay underneath the cameras, ships and
// planes, at every zoom while the News layer is on.
//
// The pointer finds a circle anywhere within the ring's resting width (an
// unseen disc of twelve pixels), not only on the dot: among ships and planes
// the dot itself is often covered. A ship or plane directly under the
// pointer still wins; under a parked plane a circle can only be opened from
// the list.
//
// What it costs: the dots are drawn once and left alone; the rings are one
// small layer of at most twenty circles whose size and fade are two numbers
// handed to the graphics card each frame. Nothing is rebuilt per frame.
//
// A news item about a SHIP SINKING is no circle: it has a marker of its own
// ("Sinking ships" in docs/ARCHITECTURE.md), drawn above the circles and
// under the ships, planes and cameras: the glyph of a ship heeled over on a
// wave line, white on a disc of deep magenta (a colour used for nothing
// else), with a ring of the same colour that grows and fades once every four
// seconds, slower than the circles' ring, so that it reads as another thing.
// The same costs: the markers are drawn once; the ring is two numbers a frame.
//
// What shows when (docs/ARCHITECTURE.md, "News on the map: what shows when,
// topics, read pins"): further out than zoom 6 only the most breaking pins
// show, worked out again when the map comes to rest (never per frame); the
// topics the user unticked hide their pins; a circle whose items have all
// been read stops pulsing; and "Show on map" flies to an item and marks its
// spot for six seconds, letting go of whatever the camera followed.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { nearSide, viewBox } from "./map";
import {
  choosePins, cleanPins, cleanSinkings, PIN_SPACING_PIXELS, pingAt, pinIsRead, passesTopics, RINGS_AT_MOST,
  SINK_PLACE_WORDS, SINK_RINGS_AT_MOST, sinkKey, sinkPingAt, sinkSpotsOf, SPOT_RADIUS_PIXELS, spotsKey, spotsOfPins,
} from "./newslogic";
import type { NewsSpot, SinkSpot } from "./newslogic";
import { ATLAS_MAPPING, glyphAtlas, glyphAtlasDraws } from "./newsglyphs";
import { INK_ON_NEON, NEWS_CHOSEN_RIM, NEWS_COLOURS, NEWS_GLYPH_INK, RIM_COLOUR, SINKING } from "./palette";
import type { Ink } from "./palette";
import { PLACE_PING_MS, placePingAt } from "./placelogic";
import type { NewsPin, NewsSink, NewsSymbol, NewsTag, StormName } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer } from "./selection";
import { spinning } from "./spin";

/** The dot is about 12 pixels across: a little larger than a plane's. */
/** (16 pixels across since "News symbols": room for the glyph of what happened.) */
const DOT_RADIUS = 8;
/** The glyph on the dot, in the dark of the old dark middle (it still tells a circle from a plane's dot). */
const GLYPH_SIZE = 12;
const GLYPH_INK: [number, number, number, number] = [...NEWS_GLYPH_INK, 255];
/** A read circle's glyph: a little see-through, as its dot. */
const GLYPH_INK_READ: [number, number, number, number] = [...NEWS_GLYPH_INK, 204];
/** The unseen disc round a dot that the pointer finds. */
const HALO_RADIUS = 12;
/** The ring starts at the dot's edge and ends this far out. */
const RING_RADIUS_FULL = 21;
/** With reduced motion: one ring, standing still, this far out. */
const RING_RADIUS_STILL = 11.5;
const RING_OPACITY_AT_MOST = 0.85;
const RING_OPACITY_STILL = 0.55;
const CHOSEN_RADIUS = 10.5;
const HOVER_RING_PIXELS = 12;
/** The circles are gathered into spots again when the zoom has changed by this much. */
const ZOOM_STEP = 0.05;
/** How long the map takes to ease to an item chosen in the list. */
const EASE_MS = 900;
/** An item chosen on the alert banner is shown at least this close in. */
const ALERT_ZOOM_AT_LEAST = 5;
/** "Show on map": the flight, and the zooms it goes to (closer in than 6, at most 8, else the zoom it has). */
const LOCATE_FLY_MS = 1500;
const LOCATE_ZOOM_AT_LEAST = 6;
const LOCATE_ZOOM_AT_MOST = 8;
/** The marking of a spot shown with "Show on map": a steady ring, and the rings that grow out of it. */
const MARK_RADIUS_STILL = 16;
const MARK_RADIUS_FULL = 38;
const MARK_OPACITY = 0.95;
const MARK_EDGE: [number, number, number, number] = [6, 10, 16, 200];
/** A read circle's dot: its colour at this opacity (out of 255), so that it still shows on every map style. */
const READ_DOT_ALPHA = 191;
/** Which pins show is worked out again this long after the map came to rest... */
const SETTLE_MS = 150;
/** ... and at most this often while the map keeps moving: the camera following a ship or plane, or the globe spinning. */
const FOLLOW_CHOOSE_MS = 1000;

/** The sinking marker: its disc, the glyph on it, the ring, and the unseen disc the pointer finds. */
const SINK_DISC_RADIUS = 10;
const SINK_GLYPH_SIZE = 17;
const SINK_HALO_RADIUS = 14;
const SINK_RING_FULL = 30;
const SINK_RING_STILL = 15;
const SINK_RING_OPACITY_AT_MOST = 0.9;
const SINK_RING_OPACITY_STILL = 0.6;
const SINK_CHOSEN_RADIUS = 13;
const SINK_FILL: [number, number, number, number] = [...SINKING, 255];
const SINK_RING_ON_LIGHT: [number, number, number, number] = [SINKING[0] * 0.75, SINKING[1] * 0.75, SINKING[2] * 0.75, 255];
const WHITE: [number, number, number, number] = [255, 255, 255, 255];

// The glyphs, the sinking marker's ship in distress among them, come from
// one atlas painted once (src/newsglyphs.ts, "News symbols").
const glyphOf = (spot: NewsSpot): NewsSymbol => spot.symbol;
const glyphInk = (spot: NewsSpot): Rgba => (spot.read ? GLYPH_INK_READ : GLYPH_INK);

const sinkPosition = (spot: SinkSpot): [number, number] => [spot.lon, spot.lat];

type Rgba = [number, number, number, number];
const fill = (spot: NewsSpot): Rgba => [...(NEWS_COLOURS[spot.severity] ?? NEWS_COLOURS[1]!), 255] as Rgba;
/** A dot: its severity's colour, a little see-through once every item of it has been read. */
const dotFill = (spot: NewsSpot): Rgba =>
  [...(NEWS_COLOURS[spot.severity] ?? NEWS_COLOURS[1]!), spot.read ? READ_DOT_ALPHA : 255] as Rgba;
/** The ring on a light map: the same colour deepened, or the pale yellow would not show. */
const RING_SHARE_ON_LIGHT = 0.62;
const deep = (spot: NewsSpot): Rgba => {
  const [r, g, b] = fill(spot);
  return [r * RING_SHARE_ON_LIGHT, g * RING_SHARE_ON_LIGHT, b * RING_SHARE_ON_LIGHT, 255];
};
const position = (spot: NewsSpot): [number, number] => [spot.lon, spot.lat];

/** What news.ts needs of the fleet: whether it follows something, and letting go of it ("Show on map"). */
export interface NewsFleet {
  readonly following: boolean;
  letGo(keepZoom?: boolean): void;
}

export class News implements Underlay {
  /** above() is asked every frame: a spot shown with "Show on map" is marked even where no circle is. */
  readonly aboveAlways = true;
  private on = false;
  /** Every pin the engine sent, checked. */
  private pinList: NewsPin[] = [];
  /** The circles of "Look for news in this area" while its answer is on show, else null. */
  private areaPins: NewsPin[] | null = null;
  /** The pins that show at the zoom they were chosen for ("News on the map", 1). */
  private shownPins: NewsPin[] = [];
  /** The topics unticked now. */
  private off: NewsTag[] = [];
  /** Items this window has marked read, with the severity they had then: their circles stop at once. */
  private readonly readHere = new Map<string, number>();
  /** Which pins show must be worked out again before the next frame (the pins, the topics or the item open changed). */
  private chooseNow = true;
  /** The pins changed since the last choice (other ids or severities): the next one ranks them afresh. */
  private fresh = true;
  private pinsKey = "";
  /** The map came to rest after a move: which pins show is worked out again once it has been still a moment. */
  private settling = false;
  private movedAt = -Infinity;
  private chosenAt = -Infinity;
  /** As of the last working out, for tests (window.__maats.news.detail()). */
  private lastChoice = { zoom: NaN, budget: 0, inView: 0, shown: 0, thinned: 0, always: [] as string[] };
  /** "Show on map": the spot marked, and when the flight there ended (null while it flies). */
  private marking: { id: string; lat: number; lon: number; landedAt: number | null; row: [number, number][] } | null = null;
  private locateTurn = 0;
  /** The circles really drawn: most severe first, then newest. */
  private spotList: NewsSpot[] = [];
  /** The same, least severe first: the order they are drawn in, so that the worst lies on top. */
  private drawn: NewsSpot[] = [];
  /** The spots that carry a moving ring: unread ones only. */
  private ringed: NewsSpot[] = [];
  /** The spots that carry the one still ring with reduced motion: unread ones only. */
  private stillRinged: NewsSpot[] = [];
  private spotsZoom = NaN;
  private spotsScale = NaN;
  private key = "";
  private selected: string | null = null;
  /** The item last closed: still drawn whatever the zoom until the map next moves, so that it is seen turning read. */
  private closed: string | null = null;
  private hovered: NewsSpot | SinkSpot | null = null;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** The sinking markers: as the engine sent them, gathered into spots, and the order they are drawn in. */
  private sinkList: NewsSink[] = [];
  private sinkSpotList: SinkSpot[] = [];
  private sinkDrawn: SinkSpot[] = [];
  private sinkRinged: SinkSpot[] = [];
  private sinkStillRinged: SinkSpot[] = [];
  private sinkZoom = NaN;
  private sinkScale = NaN;
  private sinkKeyNow = "";

  /** `fleet` says whether the map is keeping something in its middle right now, and lets go of it. */
  constructor(private readonly map: MapLibreMap, private readonly fleet: NewsFleet) {
    bus.on("state", (state) => {
      const on = state.layers.news === true;
      if (on === this.on) return;
      this.on = on;
      if (!on) this.switchOff();
      else {
        this.setPins(this.areaPins ?? bus.latest("news")?.pins ?? []);
        this.setSinkings(bus.latest("news")?.sinkings ?? []);
      }
    });
    bus.on("news", (brief) => {
      if (!this.on) return;
      this.setPins(this.areaPins ?? brief.pins);
      this.setSinkings(brief.sinkings);
    });
    // "Look for news in this area": its circles stand instead of the usual ones until the way back
    // (docs/ARCHITECTURE.md, "News for an area"). The sinking markers stay as they are.
    bus.on("news:area", (area) => {
      this.areaPins = area ? area.pins : null;
      if (this.on) this.setPins(this.areaPins ?? bus.latest("news")?.pins ?? []);
    });
    bus.on("news:select", (selection) => {
      const before = this.selected;
      this.selected = selection?.id ?? null;
      // The item open always shows: worked out again when it changes. The one
      // closed stays until the map next moves, now a read dot.
      if (this.selected !== before) {
        this.closed = before;
        this.refresh();
      }
      if (selection?.from === "list" || selection?.from === "alert") this.showOnMap(selection.id, selection.from);
    });
    bus.on("news:topics", ({ off }) => {
      this.off = [...off];
      this.refresh();
    });
    this.off = [...(bus.latest("news:topics")?.off ?? [])];
    bus.on("news:read", ({ id, severity }) => {
      if ((this.readHere.get(id) ?? -1) >= severity) return;
      this.readHere.set(id, severity);
      // The circles are gathered again with their read state; which pins show does not change.
      this.spotsZoom = this.sinkZoom = NaN;
    });
    bus.on("news:locate", ({ id, lat, lon }) => this.locate(id, lat, lon));
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => {
      this.movedAt = performance.now();
      if (this.hovered) this.hover(null, 0, 0);
    });
    map.on("moveend", () => {
      this.movedAt = performance.now();
      this.settling = true;
      // The item just closed has been seen turning read: from now on it takes its chance like any other.
      this.closed = null;
    });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || (this.pinList.length === 0 && this.sinkList.length === 0)) return [];
    this.chooseIfDue(zoom, scale);
    const layers = this.shownPins.length ? this.circleLayers(zoom, scale, ink) : [];
    if (this.sinkList.length) layers.push(...this.sinkLayers(zoom, scale, ink));
    const chosen = this.chosenSpot();
    if (this.hovered && this.hovered !== chosen) {
      layers.push(ringLayer("news-hover-ring", this.hovered.lon, this.hovered.lat, frame,
        ("placement" in this.hovered ? SINK_HALO_RADIUS : HOVER_RING_PIXELS) * scale, ink.ring));
    }
    return layers;
  }

  private circleLayers(zoom: number, scale: number, ink: Ink): Layer[] {
    this.gather(zoom, scale);
    const still = this.calm.matches;
    const ping = still ? null : pingAt(performance.now());
    const dot = DOT_RADIUS * scale;
    // (The ink for a light map is the dark one.)
    // The neon map has white words but pale sand land: draw as on a light map.
    const onLight = ink.label[0] < 128 || ink === INK_ON_NEON;
    const layers: Layer[] = [
      // What the pointer finds: drawn with no colour at all, underneath everything.
      new ScatterplotLayer<NewsSpot>({
        id: "news-halo",
        data: this.drawn,
        getPosition: position,
        radiusUnits: "pixels", billboard: true,
        getRadius: HALO_RADIUS * scale,
        getFillColor: [0, 0, 0, 0],
        stroked: false,
        pickable: true,
      }),
      // The ring. Its size and its fade are the same for every circle, so they
      // are plain numbers: nothing is worked out per circle, frame after frame.
      new ScatterplotLayer<NewsSpot>({
        id: "news-rings",
        data: still ? this.stillRinged : this.ringed,
        getPosition: position,
        radiusUnits: "pixels", billboard: true,
        getRadius: ping ? dot + (RING_RADIUS_FULL * scale - dot) * ping.grow : RING_RADIUS_STILL * scale,
        opacity: ping ? RING_OPACITY_AT_MOST * ping.alpha : RING_OPACITY_STILL,
        filled: false,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: (onLight ? 2 : 1.6) * scale,
        getLineColor: onLight ? deep : fill,
        updateTriggers: { getLineColor: onLight },
      }),
      new ScatterplotLayer<NewsSpot>({
        id: "news-dots",
        data: this.drawn,
        getPosition: position,
        radiusUnits: "pixels", billboard: true,
        getRadius: dot,
        getFillColor: dotFill,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 1.5,
        getLineColor: RIM_COLOUR,
        pickable: true,
      }),
      // What happened, on the dot: drawn from the atlas, handed to the graphics card when the circles change.
      new IconLayer<NewsSpot>({
        id: "news-glyphs",
        data: this.drawn,
        iconAtlas: glyphAtlas(),
        iconMapping: ATLAS_MAPPING,
        getIcon: glyphOf,
        sizeUnits: "pixels",
        getSize: GLYPH_SIZE * scale,
        getPosition: position,
        getColor: glyphInk,
      }),
    ];
    return layers;
  }

  /** The sinking markers: above the circles, under the ships, planes and cameras. */
  private sinkLayers(zoom: number, scale: number, ink: Ink): Layer[] {
    this.gatherSinkings(zoom, scale);
    const still = this.calm.matches;
    const ping = still ? null : sinkPingAt(performance.now());
    const disc = SINK_DISC_RADIUS * scale;
    // The neon map has white words but pale sand land: draw as on a light map.
    const onLight = ink.label[0] < 128 || ink === INK_ON_NEON;
    return [
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-halo",
        data: this.sinkDrawn,
        getPosition: sinkPosition,
        radiusUnits: "pixels", billboard: true,
        getRadius: SINK_HALO_RADIUS * scale,
        getFillColor: [0, 0, 0, 0],
        stroked: false,
        pickable: true,
      }),
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-rings",
        data: still ? this.sinkStillRinged : this.sinkRinged,
        getPosition: sinkPosition,
        radiusUnits: "pixels", billboard: true,
        getRadius: ping ? disc + (SINK_RING_FULL * scale - disc) * ping.grow : SINK_RING_STILL * scale,
        opacity: ping ? SINK_RING_OPACITY_AT_MOST * ping.alpha : SINK_RING_OPACITY_STILL,
        filled: false,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 2 * scale,
        getLineColor: onLight ? SINK_RING_ON_LIGHT : SINK_FILL,
        updateTriggers: { getLineColor: onLight },
      }),
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-discs",
        data: this.sinkDrawn,
        getPosition: sinkPosition,
        radiusUnits: "pixels", billboard: true,
        getRadius: disc,
        getFillColor: SINK_FILL,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 1.5,
        getLineColor: RIM_COLOUR,
        pickable: true,
      }),
      new IconLayer<SinkSpot>({
        id: "news-sink-glyphs",
        data: this.sinkDrawn,
        iconAtlas: glyphAtlas(),
        iconMapping: ATLAS_MAPPING,
        getIcon: () => "sinking",
        sizeUnits: "pixels",
        getSize: SINK_GLYPH_SIZE * scale,
        getPosition: sinkPosition,
        getColor: WHITE,
      }),
    ];
  }

  /**
   * The circle whose item is open in the panel gets a white rim, drawn above
   * the ships so that it can be found; and a spot shown with "Show on map"
   * is marked for six seconds after the map got there.
   */
  above(_zoom: number, scale: number): Layer[] {
    const layers = this.on ? this.markLayers(scale) : [];
    const chosen = this.on && (this.pinList.length || this.sinkList.length) ? this.chosenSpot() : undefined;
    if (!chosen) return layers;
    layers.push(new ScatterplotLayer<NewsSpot | SinkSpot>({
      id: "news-chosen",
      data: [chosen],
      getPosition: (spot) => [spot.lon, spot.lat],
      updateTriggers: { getPosition: `${chosen.lon},${chosen.lat}` },
      radiusUnits: "pixels", billboard: true,
      getRadius: ("placement" in chosen ? SINK_CHOSEN_RADIUS : CHOSEN_RADIUS) * scale,
      filled: false,
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      getLineColor: NEWS_CHOSEN_RIM,
    }));
    return layers;
  }

  /** The marking of "Show on map": a steady white ring with a dark edge, and rings growing out of it (not with reduced motion). */
  private markLayers(scale: number): Layer[] {
    const mark = this.marking;
    if (!mark || mark.landedAt === null) return [];
    const elapsed = performance.now() - mark.landedAt;
    if (elapsed >= PLACE_PING_MS) {
      this.marking = null;
      // It need no longer show whatever the level of detail.
      this.refresh();
      return [];
    }
    const ring = {
      data: mark.row, getPosition: (point: [number, number]) => point, radiusUnits: "pixels" as const, billboard: true,
      filled: false, stroked: true, lineWidthUnits: "pixels" as const,
    };
    const hold = { ...ring, getRadius: MARK_RADIUS_STILL * scale, opacity: MARK_OPACITY };
    const layers: Layer[] = [
      new ScatterplotLayer<[number, number]>({ ...hold, id: "news-mark-edge", getLineWidth: 5 * scale, getLineColor: MARK_EDGE }),
      new ScatterplotLayer<[number, number]>({ ...hold, id: "news-mark", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
    ];
    const ping = this.calm.matches ? null : placePingAt(elapsed);
    if (ping) {
      const start = MARK_RADIUS_STILL * scale;
      const pulse = { ...ring, getRadius: start + (MARK_RADIUS_FULL * scale - start) * ping.grow, opacity: MARK_OPACITY * ping.alpha };
      layers.push(
        new ScatterplotLayer<[number, number]>({ ...pulse, id: "news-mark-ping-edge", getLineWidth: 5 * scale, getLineColor: MARK_EDGE }),
        new ScatterplotLayer<[number, number]>({ ...pulse, id: "news-mark-ping", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
      );
    }
    return layers;
  }

  owns(layerId: string): boolean {
    return layerId === "news-dots" || layerId === "news-halo" || layerId === "news-sink-discs"
      || layerId === "news-sink-halo";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const spot = (info?.object as NewsSpot | SinkSpot | undefined) ?? null;
    if (!spot) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("news:hover", null);
      return;
    }
    this.hovered = spot;
    this.map.getCanvas().style.cursor = "pointer";
    const placement = "placement" in spot ? (spot as SinkSpot).placement : null;
    bus.emit("news:hover", {
      id: spot.id, x: pageX, y: pageY, title: spot.title, severity: spot.severity, kind: spot.kind,
      count: spot.ids.length, sinking: placement !== null,
      ...(placement !== null ? { place: SINK_PLACE_WORDS[placement] } : {}),
      symbol: placement !== null ? "sinking" : (spot as NewsSpot).symbol,
      storm: placement !== null ? null : (spot as NewsSpot).storm,
    });
  }

  click(info: PickingInfo): void {
    const spot = info.object as NewsSpot | SinkSpot | undefined;
    // The others of the circle go along: the panel lists them under "Also at this spot".
    if (spot) bus.emit("news:select", { id: spot.id, from: "map", mates: spot.ids.slice(1) });
  }

  // For tests and the console (window.__maats.news).

  /** The pins held, as the engine sent them. */
  pins(): NewsPin[] {
    return this.pinList;
  }

  /** Whether the circles are those of "Look for news in this area", and how many it gave. */
  area(): { active: boolean; pins: number } {
    return { active: this.areaPins !== null, pins: this.areaPins?.length ?? 0 };
  }

  /** The circles really drawn right now, with where each is on the page. */
  spots(): {
    id: string; ids: string[]; lat: number; lon: number; severity: number; read: boolean; symbol: NewsSymbol;
    storm: StormName | null; x: number; y: number;
  }[] {
    if (!this.on) return [];
    this.chooseIfDue(this.map.getZoom(), mapScale());
    this.gather(this.map.getZoom(), mapScale());
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.spotList.map((spot) => {
      const at = this.map.project([spot.lon, spot.lat]);
      return {
        id: spot.id, ids: spot.ids, lat: spot.lat, lon: spot.lon, severity: spot.severity, read: spot.read,
        symbol: spot.symbol, storm: spot.storm,
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  /** How often the glyphs' atlas has been painted in this page: once ("News symbols"). */
  atlasDraws(): number {
    return glyphAtlasDraws();
  }

  /** How many rings are being animated: none with reduced motion, and none round a read circle. */
  moving(): number {
    if (!this.on || this.calm.matches) return 0;
    this.chooseIfDue(this.map.getZoom(), mapScale());
    this.gather(this.map.getZoom(), mapScale());
    return this.ringed.length;
  }

  /** The sinking markers really drawn right now, with where each is on the page. */
  sinkings(): { id: string; ids: string[]; lat: number; lon: number; placement: string; read: boolean; x: number; y: number }[] {
    if (!this.on) return [];
    this.gatherSinkings(this.map.getZoom(), mapScale());
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.sinkSpotList.map((spot) => {
      const at = this.map.project([spot.lon, spot.lat]);
      return {
        id: spot.id, ids: spot.ids, lat: spot.lat, lon: spot.lon, placement: spot.placement, read: spot.read,
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  /** How many sinking rings move: none with reduced motion, and none round a read marker. */
  sinkingMoving(): number {
    if (!this.on || this.calm.matches) return 0;
    this.gatherSinkings(this.map.getZoom(), mapScale());
    return this.sinkRinged.length;
  }

  /** With reduced motion: how many circles carry their one still ring (unread ones only); 0 otherwise. */
  stillRings(): number {
    if (!this.on || !this.calm.matches) return 0;
    this.chooseIfDue(this.map.getZoom(), mapScale());
    this.gather(this.map.getZoom(), mapScale());
    return this.stillRinged.length;
  }

  /** Which pins show, as of the last working out ("News on the map", 1). */
  detail(): { zoom: number; budget: number; inView: number; shown: number; thinned: number; always: string[] } {
    if (this.on) this.chooseIfDue(this.map.getZoom(), mapScale());
    return { ...this.lastChoice, always: [...this.lastChoice.always] };
  }

  /** When which pins show was last worked out (performance.now()); the tests watch it while the globe spins. */
  choiceAt(): number {
    return this.chosenAt;
  }

  /** The spot marked after "Show on map" (until: when the marking ends, performance.now()), or null. */
  marked(): { id: string; lat: number; lon: number; until: number | null } | null {
    const mark = this.marking;
    if (!mark) return null;
    return { id: mark.id, lat: mark.lat, lon: mark.lon, until: mark.landedAt === null ? null : mark.landedAt + PLACE_PING_MS };
  }

  // Inside.

  private chosenSpot(): NewsSpot | SinkSpot | undefined {
    const id = this.selected;
    if (id === null) return undefined;
    return this.sinkSpotList.find((spot) => spot.ids.includes(id)) ?? this.spotList.find((spot) => spot.ids.includes(id));
  }

  private setSinkings(raw: unknown): void {
    // (net.ts has checked them already; checked again, it costs nothing and the layer relies on it.)
    this.sinkList = cleanSinkings(raw);
    this.sinkZoom = NaN;
    if (this.sinkList.length === 0) {
      this.sinkSpotList = this.sinkDrawn = this.sinkRinged = this.sinkStillRinged = [];
      this.sinkKeyNow = "";
      if (this.hovered && "placement" in this.hovered) this.hover(null, 0, 0);
    }
  }

  /** As gather(), for the sinking markers: they gather among themselves only, never with circles. */
  private gatherSinkings(zoom: number, scale: number): void {
    if (Math.abs(zoom - this.sinkZoom) < ZOOM_STEP && scale === this.sinkScale) return;
    this.sinkZoom = zoom;
    this.sinkScale = scale;
    // Every sinking marker shows whatever the zoom; only the topics unticked hide one (not the item open
    // nor the one just shown with "Show on map"; an alert of the banner is hidden like any other).
    const pastTopics = this.pastTopicsIds();
    const shown = this.sinkList.filter((sink) => passesTopics(sink[8], this.off) || pastTopics.has(sink[0]));
    const spots = sinkSpotsOf(shown, zoom, SPOT_RADIUS_PIXELS * scale,
      (sink) => pinIsRead(sink[0], sink[3], sink[9], this.readHere));
    const key = sinkKey(spots);
    if (key === this.sinkKeyNow) return;
    this.sinkKeyNow = key;
    this.sinkSpotList = spots;
    // The newest on top: drawn last.
    this.sinkDrawn = [...spots].reverse();
    const unread = spots.filter((spot) => !spot.read);
    this.sinkRinged = unread.slice(0, SINK_RINGS_AT_MOST).reverse();
    this.sinkStillRinged = [...unread].reverse();
    if (this.hovered && "placement" in this.hovered) this.hover(null, 0, 0);
  }

  private setPins(raw: unknown): void {
    this.pinList = cleanPins(raw);
    // Other pins (or another severity): the next choice ranks them afresh, the newest first.
    const key = this.pinList.map((pin) => `${pin[0]}/${pin[3]}`).join("|");
    if (key !== this.pinsKey) this.fresh = true;
    this.pinsKey = key;
    this.chooseNow = true;
    this.spotsZoom = NaN;
    if (this.pinList.length === 0) {
      this.shownPins = [];
      this.spotList = this.drawn = this.ringed = this.stillRinged = [];
      this.key = "";
      if (this.hovered && !("placement" in this.hovered)) this.hover(null, 0, 0);
    }
  }

  /**
   * Gathers the pins into the circles drawn at this zoom. Which pins lie
   * within twelve pixels of each other depends on the zoom alone, so this
   * runs when the zoom or the pins change and not while the map is only moved.
   * The lists handed to deck.gl stay the same objects until the circles
   * really change: only then is anything sent to the graphics card anew.
   */
  private gather(zoom: number, scale: number): void {
    if (Math.abs(zoom - this.spotsZoom) < ZOOM_STEP && scale === this.spotsScale) return;
    this.spotsZoom = zoom;
    this.spotsScale = scale;
    const spots = spotsOfPins(this.shownPins, zoom, SPOT_RADIUS_PIXELS * scale,
      (pin) => pinIsRead(pin[0], pin[3], pin[7], this.readHere));
    const key = spotsKey(spots);
    if (key === this.key) return;
    this.key = key;
    this.spotList = spots;
    this.drawn = [...spots].reverse();
    // Only an unread circle pulses: a read one keeps its still dot ("News on the map", 4).
    const unread = spots.filter((spot) => !spot.read);
    this.ringed = unread.slice(0, RINGS_AT_MOST).reverse();
    this.stillRinged = [...unread].reverse();
    // The circle under the pointer may have merged into another one.
    if (this.hovered && !("placement" in this.hovered)) this.hover(null, 0, 0);
  }

  private switchOff(): void {
    this.areaPins = null;
    this.setPins([]);
    this.setSinkings([]);
    this.selected = this.closed = null;
    this.marking = null;
    this.locateTurn++;
  }

  /**
   * The ids drawn whatever the zoom (if their topics let them through): the
   * banner's alerts, the item open, the item just shown with "Show on map",
   * and the item just closed until the map next moves (so that it is seen
   * turning into a read dot instead of vanishing).
   */
  private alwaysIds(): Set<string> {
    const always = this.pastTopicsIds();
    for (const alert of bus.latest("news")?.alerts ?? []) always.add(alert[0]);
    if (this.closed !== null) always.add(this.closed);
    return always;
  }

  /** The ids drawn even when every topic of theirs is unticked: the item open and the item just shown with "Show on map". */
  private pastTopicsIds(): Set<string> {
    const ids = new Set<string>();
    if (this.selected !== null) ids.add(this.selected);
    if (this.marking) ids.add(this.marking.id);
    return ids;
  }

  /** Something that decides which pins show has changed: worked out again before the next frame. */
  private refresh(): void {
    this.chooseNow = true;
    this.sinkZoom = NaN;
    // (Not "": that is the key of no marker at all, and a list that became empty must be taken in.)
    this.sinkKeyNow = "-";
  }

  /**
   * Which pins show is worked out again only when something changed (the
   * pins, the topics, the item open), when the map has come to rest after a
   * move or a zoom, and at most once a second while the camera keeps it
   * moving by following something or the globe spins (spin.ts), so that the
   * part of the world turning into view gets its pins. Never per frame:
   * nothing pops in or out while the map sits still.
   */
  private chooseIfDue(zoom: number, scale: number): void {
    const now = performance.now();
    const still = now - this.movedAt >= SETTLE_MS;
    const due = this.chooseNow || (this.settling && still)
      || (!still && (this.fleet.following || spinning()) && now - this.chosenAt >= FOLLOW_CHOOSE_MS);
    if (!due) return;
    this.chooseNow = false;
    if (still) this.settling = false;
    this.chosenAt = now;
    const always = this.alwaysIds();
    const pastTopics = this.pastTopicsIds();
    // The topics unticked hide their pins (alerts of the banner too); the item open and the one just shown are drawn all the same.
    const passing = this.pinList.filter((pin) => passesTopics(pin[6], this.off) || pastTopics.has(pin[0]));
    // At the same zoom, with the same pins, those already drawn win over others of the same
    // severity, so that a short pan does not swap them; new pins or another zoom: ranked afresh.
    const sticky = !this.fresh && Math.abs(zoom - this.lastChoice.zoom) < ZOOM_STEP;
    // (Not those drawn only because they had to be: the item open or just closed, an alert of the banner.)
    const before = new Set(sticky ? this.shownPins.map((pin) => pin[0]) : []);
    for (const id of this.lastChoice.always) before.delete(id);
    this.fresh = false;
    const choice = choosePins(passing, zoom, viewBox(this.map), always, SPOT_RADIUS_PIXELS * scale,
      PIN_SPACING_PIXELS * scale, before);
    this.lastChoice = {
      zoom, budget: choice.budget, inView: choice.inView, shown: choice.shown.length, thinned: choice.thinned,
      always: [...always],
    };
    const same = choice.shown.length === this.shownPins.length
      && choice.shown.every((pin, index) => pin === this.shownPins[index]);
    if (same) return;
    this.shownPins = choice.shown;
    this.spotsZoom = NaN;
  }

  /**
   * "Show on map" (docs/ARCHITECTURE.md, "News on the map", 3): the camera
   * lets go of what it follows (keeping the zoom for "Center on"), the map
   * flies to the item, at zoom 6 to 8, and its spot is marked for six seconds.
   */
  private locate(id: string, lat: number, lon: number): void {
    if (!this.on || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    if (this.fleet.following) this.fleet.letGo(true);
    const turn = ++this.locateTurn;
    this.marking = { id, lat, lon, landedAt: null, row: [[lon, lat]] };
    this.refresh();
    const zoom = Math.min(LOCATE_ZOOM_AT_MOST, Math.max(LOCATE_ZOOM_AT_LEAST, this.map.getZoom()));
    let done = false;
    const landed = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.map.off("moveend", landed);
      if (turn === this.locateTurn && this.marking?.id === id) this.marking.landedAt = performance.now();
    };
    // Should the map not move at all (it is already there), the flight still ends.
    const timer = window.setTimeout(landed, LOCATE_FLY_MS + 800);
    // What still moves (a drag's glide) ends now, and its end is not taken for the end of this flight.
    this.map.stop();
    this.map.on("moveend", landed);
    // (MapLibre jumps instead of flying for those who asked for less motion.)
    this.map.flyTo({ center: [lon, lat], zoom, duration: LOCATE_FLY_MS });
  }

  /**
   * An item was chosen in the list: if its circle (or sinking marker) lies
   * outside the view, the map eases to it, at the zoom it has. Chosen on the
   * alert banner, it also comes in to at least zoom 5. Never while something
   * is followed: the map then belongs to the ship or plane.
   */
  private showOnMap(id: string, from: "list" | "alert"): void {
    if (!this.on || this.fleet.following) return;
    const at = this.whereIs(id);
    if (!at) return;
    const closer = from === "alert" && this.map.getZoom() < ALERT_ZOOM_AT_LEAST;
    // (On the globe, a circle on the far side of the ball is not on the map in sight: docs/ARCHITECTURE.md, "Globe".)
    if (!closer && inBox(at[0], at[1], viewBox(this.map)) && nearSide(this.map)(at[1], at[0])) return;
    // (MapLibre jumps instead of gliding for those who asked for less motion.)
    this.map.easeTo({ center: [at[1], at[0]], duration: EASE_MS, ...(closer ? { zoom: ALERT_ZOOM_AT_LEAST } : {}) });
  }

  /** [lat, lon] of an item on the map: a circle, a sinking marker, or an alert that carries a position. */
  private whereIs(id: string): [number, number] | null {
    const pin = this.pinList.find((one) => one[0] === id);
    if (pin) return [pin[1], pin[2]];
    const sink = this.sinkList.find((one) => one[0] === id);
    if (sink) return [sink[1], sink[2]];
    const alert = bus.latest("news")?.alerts.find((one) => one[0] === id);
    return alert && alert[8] !== null && alert[9] !== null ? [alert[8], alert[9]] : null;
  }
}
