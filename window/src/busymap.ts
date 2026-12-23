// Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): ONE map module. A soft ring at each of the
// ten places with the most stories of the last 24 hours (the News tab's "Busiest places"), sized by its count, with a
// small count tag on its top edge. The tag can be pointed at: its hover card says the place's name, count and how
// serious its most serious story is (a notice, a warning; never a headline); a click opens that place's news in the News tab ("busy:open", the
// News tab does the rest), and the right-click menu names it. The rings and their glow are not pointed at: a click
// there is a click on the map below. Closer in than zoom 7 only the tags stay (a country-sized ring means nothing).
//
// It asks the engine on its own (GET /api/news/busiest; the busiest view's answer is its own), and only while the
// News layer is on, the setting `busy_on_map` is not off and the engine is connected: when that comes true, when the
// news changes (at most every 15 seconds), when the topics change, every 60 seconds (the 24 hours slide on), 4 seconds
// after a failed ask, and when the busiest view found a place's count gone ("busy:stale"). One ask at a time; a late
// answer is dropped. The answer is read by busymaplogic.ts mapPlacesFromRaw, which reads only a place's key, name,
// kind, count, seriousness, point and box: no headline or publisher is ever held here.
//
// Drawn in the fleet's overlay above World today's markers and under the news circles, the groups, the cameras, the
// ships and the planes, which all win the pointer.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import {
  AGAIN_MS, GLOW_PX, hoverOf, mapPlacesFromRaw, newsAskWait, openableOf, placesKey, RETRY_MS, ringColours, ringPixels,
  RINGS_ZOOM_MOST, shownName, TAG_CHARACTERS, TAG_GAP_PX,
} from "./busymaplogic";
import type { MapPlace } from "./busymaplogic";
import { bus } from "./bus";
import type { Underlay } from "./fleet";
import { SDF_TEXT } from "./glyphs";
import { nearSide } from "./map";
import { ringsOnLight } from "./news";
import type { Ink } from "./palette";

const RINGS = "busy-rings";
const GLOW = "busy-glow";
const COUNTS = "busy-counts";
const TAG_SIZE = 11;
const RING_LINE = 1.5;
const CHOSEN_LINE = 3;
const GLOW_LINE = 6;

/** One ring as drawn: its place, and its radius at the scale it was worked out for. */
interface Drawn { place: MapPlace; radius: number; position: [number, number] }

/** What the layer offers tests and the console (window.__maats.busyMap). */
export interface BusyMapProbe {
  /** Asking and drawing: the News layer on, the setting not off, the engine connected. */
  on: boolean;
  /** How many asks went to the engine since the page opened. */
  asks: number;
  /**
   * The rings, busiest first: radius in pixels as the ring layer last drew it (worked out at the scale last drawn
   * until the next frame has drawn new places).
   */
  rings: { key: string; name: string; count: number; radius: number; lat: number; lon: number }[];
  /** Whether the rings and glows are drawn at this zoom (the tags always are). */
  ringsDrawn: boolean;
  /** The scale the rings were last drawn at (a tag's bottom stands TAG_GAP_PX times it above its ring). */
  scale: number;
  /** The place whose news is on show, or null. */
  chosen: string | null;
  /** The place whose tag is under the pointer, or null. */
  hovered: string | null;
}

const positionOf = (row: Drawn): [number, number] => row.position;

export class BusyMap implements Underlay {
  private on = false;
  private places: MapPlace[] = [];
  private most = 1;
  private drawn: Drawn[] = [];
  private drawnKey = "";
  private scale = 1;
  private ringsDrawn = true;
  private chosen: string | null = null;
  private hovered: MapPlace | null = null;
  private asks = 0;
  private asking = false;
  /** Something asked for a new count while one was on its way: ask once more when it comes. */
  private again = false;
  /** Goes up when the rings go off: an answer still on its way is dropped. */
  private turn = 0;
  private heldRev = -1;
  private askedTopics = "";
  private lastAskAt = -Infinity;
  private retryTimer = 0;
  private newsTimer = 0;

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", () => {
      this.check();
      if (this.on && this.heldRev >= 0 && this.askedTopics !== engineTopics()) void this.ask();
    });
    bus.on("net:link", () => this.check());
    bus.on("news", (brief) => { if (this.on && brief.rev !== this.heldRev) this.askSoon(); });
    bus.on("busy:stale", () => { if (this.on) void this.ask(); });
    bus.on("news:area", (area) => { this.chosen = area?.place?.key ?? null; });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
    window.setInterval(() => { if (this.on) void this.ask(); }, AGAIN_MS);
    this.check();
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink): Layer[] {
    if (this.places.length === 0) return [];
    this.scale = scale;
    this.ringsDrawn = zoom < RINGS_ZOOM_MOST;
    const key = `${placesKey(this.places)}|${scale}`;
    if (key !== this.drawnKey) {
      this.drawnKey = key;
      // Smallest first: the busiest ring and tag lie on top.
      this.drawn = this.places.map((place) => ({
        place, radius: ringPixels(place.count, this.most, scale), position: [place.lon, place.lat] as [number, number],
      })).sort((a, b) => a.place.count - b.place.count || b.place.key.localeCompare(a.place.key));
    }
    const colours = ringColours(ringsOnLight(ink));
    const chosen = this.chosen;
    const layers: Layer[] = [];
    if (this.ringsDrawn) {
      const ring = {
        data: this.drawn, getPosition: positionOf, radiusUnits: "pixels" as const, billboard: true,
        lineWidthUnits: "pixels" as const, pickable: false,
      };
      layers.push(
        new ScatterplotLayer<Drawn>({
          ...ring, id: GLOW, filled: false, stroked: true, getRadius: (row) => row.radius + GLOW_PX * scale,
          getLineWidth: GLOW_LINE * scale, getLineColor: colours.glow,
          updateTriggers: { getRadius: this.drawnKey },
        }),
        new ScatterplotLayer<Drawn>({
          ...ring, id: RINGS, filled: true, stroked: true, getRadius: (row) => row.radius,
          getFillColor: colours.fill,
          getLineColor: (row) => (row.place.key === chosen ? colours.chosen : colours.line),
          getLineWidth: (row) => (row.place.key === chosen ? CHOSEN_LINE : RING_LINE) * scale,
          updateTriggers: { getRadius: this.drawnKey, getLineColor: [chosen, colours.line, colours.chosen],
            getLineWidth: [chosen, scale] },
        }),
      );
    }
    layers.push(new TextLayer<Drawn>({
      ...SDF_TEXT, id: COUNTS, data: this.drawn, getPosition: positionOf, pickable: true,
      getText: (row) => String(row.place.count), getSize: TAG_SIZE * scale, getColor: colours.tagText, fontWeight: 700,
      getTextAnchor: "middle", getAlignmentBaseline: "bottom",
      // The tag stands on the ring's top edge, clear of the place's point (where news circles of the place sit).
      getPixelOffset: (row) => [0, -(row.radius + TAG_GAP_PX * scale)],
      background: true, getBackgroundColor: colours.tag, backgroundPadding: [4 * scale, 2 * scale],
      backgroundBorderRadius: 3, characterSet: TAG_CHARACTERS,
      updateTriggers: { getText: this.drawnKey, getPixelOffset: this.drawnKey, getColor: colours.tagText,
        getBackgroundColor: colours.tag },
    }));
    return layers;
  }

  owns(layerId: string): boolean {
    return layerId === COUNTS || layerId.startsWith(`${COUNTS}-`);
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const row = (info?.object as Drawn | undefined) ?? null;
    const place = row && nearSide(this.map)(row.place.lon, row.place.lat) ? row.place : null;
    if (!place) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("busy:hover", null);
      return;
    }
    this.hovered = place;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("busy:hover", hoverOf(place, pageX, pageY));
  }

  click(info: PickingInfo): void {
    const row = info.object as Drawn | undefined;
    if (row) bus.emit("busy:open", { place: openableOf(row.place) });
  }

  /** Its name (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    const row = info.object as Drawn | undefined;
    return row ? shownName(row.place) : null;
  }

  probe(): BusyMapProbe {
    return {
      on: this.on, asks: this.asks,
      rings: this.places.map((place) => ({
        key: place.key, name: shownName(place), count: place.count,
        radius: this.drawn.find((row) => row.place === place)?.radius ?? ringPixels(place.count, this.most, this.scale),
        lat: place.lat, lon: place.lon,
      })),
      ringsDrawn: this.ringsDrawn, scale: this.scale, chosen: this.chosen, hovered: this.hovered?.key ?? null,
    };
  }

  // Inside.

  private check(): void {
    const state = bus.latest("state");
    const wanted = state?.layers.news === true && state.settings.busy_on_map !== false
      && bus.latest("net:link")?.up === true;
    if (wanted === this.on) return;
    this.on = wanted;
    if (wanted) {
      void this.ask();
      return;
    }
    // Off: nothing of the news is kept, and an answer still on its way is dropped.
    this.turn++;
    clearTimeout(this.retryTimer);
    clearTimeout(this.newsTimer);
    this.newsTimer = 0;
    this.heldRev = -1;
    this.askedTopics = "";
    this.setPlaces([]);
  }

  /** The news changed: asked now, or once NEWS_SPACING_MS have passed since the last ask. */
  private askSoon(): void {
    const wait = newsAskWait(this.lastAskAt, performance.now());
    if (wait <= 0) {
      void this.ask();
      return;
    }
    if (!this.newsTimer) {
      this.newsTimer = window.setTimeout(() => {
        this.newsTimer = 0;
        if (this.on && this.heldRev !== wantedRev()) void this.ask();
      }, wait);
    }
  }

  private async ask(): Promise<void> {
    if (!this.on) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    clearTimeout(this.retryTimer);
    clearTimeout(this.newsTimer);
    this.newsTimer = 0;
    this.asking = true;
    this.again = false;
    this.asks++;
    this.lastAskAt = performance.now();
    const mine = this.turn, rev = wantedRev(), topics = engineTopics();
    let got: MapPlace[] | null = null;
    try {
      got = mapPlacesFromRaw(await api.getBusiest());
    } catch (error) {
      console.warn("could not read the busiest places for the map", error);
    }
    this.asking = false;
    if (mine !== this.turn) {
      if (this.on) void this.ask();
      return;
    }
    if (got === null) {
      // A failed ask, or the switch was flipped a moment ago and the engine has not caught up: ask again soon.
      this.retryTimer = window.setTimeout(() => void this.ask(), RETRY_MS);
      return;
    }
    this.setPlaces(got);
    this.heldRev = rev;
    this.askedTopics = topics;
    if (this.again || this.askedTopics !== engineTopics()) void this.ask();
    else if (this.heldRev !== wantedRev()) this.askSoon();
  }

  private setPlaces(places: MapPlace[]): void {
    this.places = places;
    this.most = Math.max(1, ...places.map((place) => place.count));
    // Built again at the next frame (from these very places, which a click hands on).
    this.drawn = [];
    this.drawnKey = "";
    if (this.hovered && !places.some((place) => place.key === this.hovered?.key)) this.hover(null, 0, 0);
  }
}

const wantedRev = (): number => bus.latest("news")?.rev ?? 0;
const engineTopics = (): string => JSON.stringify(bus.latest("state")?.settings.news_topics_off ?? []);
