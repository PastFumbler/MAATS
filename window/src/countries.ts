// Countries on the map (docs/ARCHITECTURE.md, "Countries"): with the
// Countries switch on (Settings, Display, or the key Y; the setting
// `countries`, off at first), every country's outline, the country under the
// pointer lit up with a light fill, and the one clicked chosen: a stronger
// fill and edge, and its name. Esc lets it go (ui/shortcuts.ts). The choice
// goes out on the bus as "country:select" for the country's card to come.
//
// - The shapes: GET /api/countries, Natural Earth's countries from the place
//   lists on this PC, asked once, the first time the switch is on. Without
//   the place lists there are none, and the switch's line says why.
// - Where they lie: in the map's own style (map.ts, addToEveryStyle), so on
//   every look and on the globe, across the 180 degree line and on each world
//   copy; above the weather colours and the night side, under the hazards'
//   warnings, the airport outlines, the map's own borders and its place names
//   (countrylogic.ts, countriesBefore). Two sources: every outline (built
//   once), and a small one with only the country lit up and the one chosen,
//   set again only when either changes. The chosen country's name is
//   SDF text in the fleet's overlay, under everything else there.
// - The pointer: the fleet tells this "ground" where the pointer is only
//   where nothing else of the overlay is under it (fleet.ts, Ground), so a
//   ship, a plane, a news circle, a camera, a hazard, a race, a port or an
//   airport always wins. The country under it is found at most once a frame
//   (countrylogic.ts, countryAt: each part's box first, nothing made new). A
//   click chooses after a short wait, cancelled by a double-click (which
//   zooms; a slow one takes back what its first click chose), by a click on
//   anything else and by Esc; a click on the sea, or on the chosen country,
//   changes nothing. Choosing a ship, a plane, a camera, a race, a hazard, a
//   port or an airport lets the chosen country go (one thing at a time).
// - Off: nothing is drawn or worked out; the choice is let go. Two things still
//   happen while it is off (stage R1, the place bar): a plain click on bare map
//   names the country there (placepick.ts asks `ensureShapes()`, which fetches
//   the shapes once without drawing anything, then `factsAt()`), and a country
//   chosen from the place bar ("Country card") is drawn alone, its fill and its
//   edge, with no other outline. With the switch on, a click on a country
//   chooses it as before (`takesClicks()`).
// - The map colours of the travel advice (docs/ARCHITECTURE.md, "On the map
//   and the country card"; the reckoning in tintlogic.ts): with "Map colours"
//   on, Travel advice on and the outlines drawn, one fill layer over a polygon
//   source of every country (built once, the first time they are wanted) and
//   one of stripes, under the countries' own fill and lines, so under every
//   outline and marker. The colours are set again only when what they colour
//   changes (tintKey), never on every message of the travel advice.

import type { Layer } from "@deck.gl/core";
import { TextLayer } from "@deck.gl/layers";
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

import { bus } from "./bus";
import type { Events } from "./bus";
import {
  areaCollection, CLICK_WAIT_MS, cleanCountries, clickChooses, COUNTRY_CHOSEN, COUNTRY_FILL, COUNTRY_LAYERS, COUNTRY_LINE,
  countriesBefore, countriesWords,
  countryAt, countryInk, countryLayers, doubleTakesBack, indexCountries, MARK_SOURCE, needsLists, OUTLINE_SOURCE,
  outlineCollection, paintOf, polygonOf,
} from "./countrylogic";
import type { ClickChoice, CountriesState, CountryIndex, CountryLists } from "./countrylogic";
import type { Ground, Underlay } from "./fleet";
import { SDF_TEXT } from "./glyphs";
import { drawableText } from "./glyphlogic";
import { addToEveryStyle } from "./map";
import type { Look } from "./globelogic";
import type { Ink } from "./palette";
import type { CountryShape, State } from "./protocol";
import {
  AREA_SOURCE, cleanTintOff, STRIPE_IMAGE, STRIPE_OPACITY, STRIPE_PERIOD, STRIPE_SIZE, STRIPE_WIDTH, stripePixels,
  TINT_COLOURS, TINT_FILL, TINT_LAYERS, TINT_OPACITY, TINT_SET_OF_LOOK, TINT_STEPS, TINT_STRIPES, tintGovs, tintKey,
  tintPaint,
} from "./tintlogic";
import type { TintPaint, TintSet, TintStep } from "./tintlogic";

/** After a failed ask, the shapes are asked again this much later, while the switch stays on. */
const RETRY_MS = 60_000;
const NAME_SIZE = 14;
/** The chosen country's name stands this far (pixels, times the scale) under its point, clear of the map's own name there. */
const NAME_BELOW = 9;
/** A pointer whose point on the earth does not come back to it within this many pixels is off the map (beside the ball). */
const ON_MAP_PIXELS = 2;
/**
 * The map's sources are cut into tiles only down to this zoom and stretched beyond it: the lines are 1:50 million
 * (about 100 m apart at best), faint from zoom 7 where the street map has its own borders, so nothing finer is lost.
 */
const SOURCE_MAX_ZOOM = 8;
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

/** For the tests and the console (window.__maats.countries). */
export interface CountriesProbe {
  on: boolean; state: CountriesState; count: number;
  hovered: string | null; chosen: { key: string; cc: string | null; name: string } | null;
  /** The chosen country's name as drawn, and where (map pixels), or null. */
  name: { text: string; x: number; y: number } | null;
  /** The map's layers in their order, ours marked: where the countries lie (`wx`: the last weather or night layer). */
  order: { fill: number; line: number; chosen: number; firstName: number; firstBorder: number; hazards: number; wx: number };
  /** How many features each source holds now (-1: not in the map). */
  sources: { outlines: number; marks: number };
  /** How many times the pointer was tested against the shapes, and how long that took in all (milliseconds). */
  tests: number; testMs: number;
  /** The outlines' colour on the look drawn, or null. */
  lineColour: string | null;
  /** The map colours of the travel advice. */
  tint: TintProbe;
}

/** The map colours as drawn (window.__maats.countries.probe().tint). */
export interface TintProbe {
  /** Map colours, Travel advice and the outlines all on: they should be drawn. */
  wanted: boolean;
  /** Both layers are in the map. */
  drawn: boolean;
  /** How many times the colours were set again on layers already drawn. */
  rebuilt: number;
  /** What the map was last given (countries with an outline only). */
  colours: Record<string, TintStep>; stripes: Record<string, TintStep>;
  /** The two layers' fill-opacity, or null when not drawn. */
  opacity: [number, number] | null;
  /** Where the two layers are in the map's order (-1: not there). */
  order: { tint: number; stripes: number };
  /** The three stripes images are in the map. */
  images: boolean;
  /** The colour set drawn (by look). */
  set: TintSet;
}

const NO_PAINT: TintPaint = tintPaint([], [], new Set(), "dark");

export class Countries {
  /** Told by the fleet where the pointer is, only where nothing else of the overlay is under it (fleet.ts). */
  readonly ground: Ground = {
    hover: (x, y) => this.pointerAt(x, y),
    leave: () => this.pointerLeft(),
    click: (x, y, double) => this.clicked(x, y, double),
    cancel: () => this.cancelClick(),
  };
  /** The chosen country's name, lowest of all in the fleet's overlay; nothing of it can be pointed at. */
  readonly underlay: Underlay = {
    layers: (_zoom, scale, ink) => this.nameLayers(scale, ink),
    owns: () => false,
    hover: () => { /* never: nothing of it can be pointed at */ },
    click: () => { /* never */ },
  };

  private on = false;
  private lists: CountryLists | "loading" | "failed" | null = null;
  private shapes: CountryShape[] = [];
  private index: CountryIndex | null = null;
  private outlines: GeoJSON.FeatureCollection = EMPTY;
  private marks: GeoJSON.FeatureCollection = EMPTY;
  /** What the map's two sources were last given (null: not in the map). */
  private sourceOutlines: GeoJSON.FeatureCollection | null = null;
  private sourceMarks: GeoJSON.FeatureCollection | null = null;
  private readonly polygons = new Map<number, GeoJSON.MultiPolygon>();
  private hovered = -1;
  private chosen = -1;
  /** The chosen country's name, as the text layer takes it: the same array until the choice changes. */
  private nameRow: { text: string; at: [number, number] }[] = [];
  /** Where the pointer is (map pixels) while it is over bare map, and the frame asked for to test it. */
  private pointerX = 0;
  private pointerY = 0;
  private pointerIn = false;
  private frameAsked = 0;
  private clickTimer: number | undefined;
  /** How many clicks on bare map so far, and the last country a click chose (for a slow double-click to take back). */
  private clicks = 0;
  private clickChoice: ClickChoice<NonNullable<Events["country:select"]>> | null = null;
  private retryTimer: number | undefined;
  /** The fetch of the shapes under way (one at a time; ensureShapes() hands out the same one). */
  private fetching: Promise<void> | null = null;
  private waiting = false;
  private said = "";
  /** "Not on this PC" was said on the map since the switch last went on. */
  private noted = false;
  private tests = 0;
  private testMs = 0;
  // The map colours of the travel advice.
  private tintOn = false;
  private adviceOn = false;
  private tintOff = "";
  private look: Look = "ops";
  private keys: ReadonlySet<string> = new Set();
  private areas: GeoJSON.FeatureCollection | null = null;
  private sourceAreas: GeoJSON.FeatureCollection | null = null;
  private paint: TintPaint = NO_PAINT;
  private paintKey = "";
  /** The key of what the map's two tint layers were last given ("": not in the map). */
  private appliedKey = "";
  private rebuilt = 0;
  /** The colour set the stripes images in the map are drawn in (null: none added yet). */
  private imagesSet: TintSet | null = null;
  private tintSaid = "";

  constructor(private readonly map: MapLibreMap) {
    addToEveryStyle((style) => this.addTo(style));
    bus.on("state", (state) => this.want(state.settings.countries === true));
    bus.on("state", (state) => this.tintState(state));
    bus.on("advisories", () => this.tintAgain());
    bus.on("map:look", () => {
      const look = (map.getContainer().dataset.look ?? "ops") as Look;
      if (!(look in TINT_SET_OF_LOOK) || look === this.look) return;
      this.look = look;
      this.tintAgain();
    });
    // A new style drops the images added to the one before: added again, at once, when a layer asks for one.
    map.on("styleimagemissing", (event: { id: string }) => {
      const step = TINT_STEPS.find((one) => STRIPE_IMAGE(one) === event.id);
      if (step !== undefined) this.addImage(step);
    });
    // A whole new style (a change of look) was built with the look known before: its colours and opacity again.
    map.on("style.load", () => this.syncTint());
    bus.on("country:select", (chosen) => this.choose(chosen?.key ?? null));
    // One thing chosen at a time: choosing anything else that opens in the details panel lets the country go.
    const otherChosen = (picked: unknown): void => { if (picked !== null) this.letGo(); };
    bus.on("fleet:select", otherChosen);
    bus.on("camera:select", otherChosen);
    bus.on("race:select", otherChosen);
    bus.on("hazard:select", otherChosen);
    bus.on("infra:select", otherChosen);
    bus.on("space:select", otherChosen);
    bus.on("outbreaks:open", otherChosen);
    // Esc forgets a click still waiting too (ui/shortcuts.ts lets the chosen one go).
    window.addEventListener("keydown", (event) => { if (event.key === "Escape") this.cancelClick(); });
    // The map moved under a resting pointer (the camera follows something): the country under it again.
    map.on("moveend", () => { if (this.pointerIn) this.askTest(); });
    this.tell();
  }

  // ----------------------------------------------------------------- outside

  probe(): CountriesProbe {
    let order = { fill: -1, line: -1, chosen: -1, firstName: -1, firstBorder: -1, hazards: -1, wx: -1 };
    let sources = { outlines: -1, marks: -1 };
    let lineColour: string | null = null;
    try {
      const ids = this.map.getLayersOrder();
      order = {
        fill: ids.indexOf(COUNTRY_LAYERS[0]), line: ids.indexOf(COUNTRY_LAYERS[1]), chosen: ids.indexOf(COUNTRY_LAYERS[2]),
        firstName: ids.findIndex((id) => this.map.getLayer(id)?.type === "symbol"),
        firstBorder: ids.findIndex((id) => /^boundaries/.test(id)),
        hazards: ids.findIndex((id) => /^hazard-areas/.test(id)),
        wx: ids.reduce((last, id, at) => (/^(wxmap$|daynight-)/.test(id) ? at : last), -1),
      };
      if (this.map.getSource(OUTLINE_SOURCE)) sources.outlines = this.sourceOutlines?.features.length ?? 0;
      if (this.map.getSource(MARK_SOURCE)) sources.marks = this.sourceMarks?.features.length ?? 0;
      if (this.map.getLayer(COUNTRY_LAYERS[1])) lineColour = String(this.map.getPaintProperty(COUNTRY_LAYERS[1], "line-color"));
    } catch {
      sources = { outlines: -1, marks: -1 };     // no style yet
    }
    const row = this.nameRow[0];
    const at = row ? this.map.project(row.at) : null;
    const facts = (index: number) => (index < 0 || !this.index ? null : this.index.countries[index]!);
    const chosen = facts(this.chosen);
    return {
      on: this.on, state: this.state(), count: this.shapes.length, hovered: facts(this.hovered)?.key ?? null,
      chosen: chosen ? { key: chosen.key, cc: chosen.cc, name: chosen.name } : null,
      name: row && at ? { text: row.text, x: at.x, y: at.y } : null,
      order, sources, tests: this.tests, testMs: this.testMs, lineColour, tint: this.tintProbe(),
    };
  }

  private tintProbe(): TintProbe {
    const { map } = this;
    let drawn = false;
    let opacity: [number, number] | null = null;
    let order = { tint: -1, stripes: -1 };
    let images = false;
    try {
      drawn = TINT_LAYERS.every((id) => map.getLayer(id));
      if (drawn) {
        opacity = [Number(map.getPaintProperty(TINT_FILL, "fill-opacity")), Number(map.getPaintProperty(TINT_STRIPES, "fill-opacity"))];
      }
      const ids = map.getLayersOrder();
      order = { tint: ids.indexOf(TINT_FILL), stripes: ids.indexOf(TINT_STRIPES) };
      images = TINT_STEPS.every((step) => map.hasImage(STRIPE_IMAGE(step)));
    } catch {
      drawn = false;     // no style yet
    }
    return {
      wanted: this.tintWanted(), drawn, rebuilt: this.rebuilt, colours: { ...this.paint.colours },
      stripes: { ...this.paint.stripes }, opacity, order, images, set: this.tintSet(),
    };
  }

  /** The country at a point of the map (map pixels), as a hover or a click finds it: its key, or null. */
  keyAt(x: number, y: number): string | null {
    return this.factsAt(x, y)?.key ?? null;
  }

  /**
   * The country at a point of the map (map pixels): its key, code and name; null on the sea, off the ball, or while
   * the shapes are not in (the switch need not be on: placepick.ts asks after ensureShapes()).
   */
  factsAt(x: number, y: number): { key: string; cc: string | null; name: string } | null {
    const found = this.countryAtPixel(x, y);
    if (found < 0) return null;
    const { key, cc, name } = this.index!.countries[found]!;
    return { key, cc, name };
  }

  /**
   * The shapes, in: resolves at once when they are, else when the fetch under way (or one started now) ends. It
   * never rejects (a failure resolves too, with no shapes), draws nothing, sets no retry timer and changes no words
   * while the switch is off (Settings still says "off"). For the place bar's first click (placepick.ts).
   */
  ensureShapes(): Promise<void> {
    if (this.index !== null) return Promise.resolve();
    return this.fetchShapes();
  }

  /** The place lists are on this PC: the shapes are in and there are some (the place bar can say "At sea"). */
  hasLists(): boolean {
    return this.index !== null && this.shapes.length > 0;
  }

  /** A click on bare map is the country click's (it chooses a country): the switch is on and the shapes are in. */
  takesClicks(): boolean {
    return this.active();
  }

  // ------------------------------------------------------------ the ground

  private pointerAt(x: number, y: number): void {
    if (!this.active()) return;
    this.pointerX = x;
    this.pointerY = y;
    this.pointerIn = true;
    this.askTest();
  }

  private pointerLeft(): void {
    this.pointerIn = false;
    if (this.hovered < 0) return;
    this.hovered = -1;
    this.markAgain();
  }

  private clicked(x: number, y: number, double: boolean): void {
    window.clearTimeout(this.clickTimer);
    this.clickTimer = undefined;
    if (!this.active()) return;
    const chosenKey = this.chosen < 0 ? null : this.index!.countries[this.chosen]!.key;
    if (double) {
      // A slow double-click (its first click had chosen already): what was chosen before comes back.
      const choice = this.clickChoice;
      this.clickChoice = null;
      if (choice && doubleTakesBack(choice, this.clicks, chosenKey)) bus.emit("country:select", choice.before);
      return;
    }
    const click = ++this.clicks;
    const found = this.countryAtPixel(x, y);
    const key = found < 0 ? null : this.index!.countries[found]!.key;
    if (!clickChooses(chosenKey, key)) return;
    const index = this.index;
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = undefined;
      if (!this.active() || this.index !== index) return;
      const { cc, name } = index!.countries[found]!;
      const before = bus.latest("country:select") ?? null;
      bus.emit("country:select", { key: key!, cc, name });
      this.clickChoice = { click, key: key!, before };
    }, CLICK_WAIT_MS);
  }

  /** A click on a country still waiting is forgotten (a click on something else, Esc, the choice let go). */
  private cancelClick(): void {
    window.clearTimeout(this.clickTimer);
    this.clickTimer = undefined;
  }

  /** Something else was chosen: the country is let go, and a click on one still waiting forgotten. */
  private letGo(): void {
    this.cancelClick();
    if (this.chosen >= 0) bus.emit("country:select", null);
  }

  // ------------------------------------------------------------- the name

  private nameLayers(scale: number, ink: Ink): Layer[] {
    // (With the switch off a country chosen from the place bar is drawn alone, its name too.)
    if (this.nameRow.length === 0) return [];
    return [new TextLayer<{ text: string; at: [number, number] }>({
      ...SDF_TEXT, id: "country-name", data: this.nameRow, getPosition: (row) => row.at, getText: (row) => row.text,
      getSize: NAME_SIZE * scale, getColor: ink.label, outlineWidth: 3, outlineColor: ink.halo, fontWeight: 700,
      // Just under the point the name belongs at, where the map's own name of the country is written.
      getTextAnchor: "middle", getAlignmentBaseline: "top", getPixelOffset: [0, NAME_BELOW * scale], characterSet: "auto",
      updateTriggers: { getSize: scale, getPixelOffset: scale },
    })];
  }

  // ------------------------------------------------------------------ inside

  /** On, with shapes: drawn, and the pointer tested. */
  private active(): boolean {
    return this.on && this.index !== null && this.shapes.length > 0;
  }

  /**
   * The map's layers of the countries wanted now: all three while on; with the switch off but a country chosen
   * (from the place bar) its fill and edge alone, from the small source; else none.
   */
  private drawnLayers(): readonly string[] {
    if (this.active()) return COUNTRY_LAYERS;
    if (this.index !== null && this.chosen >= 0) return [COUNTRY_FILL, COUNTRY_CHOSEN];
    return [];
  }

  private state(): CountriesState {
    if (!this.on) return "off";
    return this.lists ?? "loading";
  }

  private want(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      this.noted = false;
      if (this.index === null) void this.fetchShapes();
      else this.noteMissing();
    } else {
      window.clearTimeout(this.clickTimer);
      window.clearTimeout(this.retryTimer);
      this.clickTimer = this.retryTimer = undefined;
      this.hovered = -1;
      this.pointerIn = false;
      if (this.chosen >= 0) bus.emit("country:select", null);
      this.markAgain(false);
    }
    this.sync();
    this.tell();
  }

  /**
   * The shapes, asked for once (after a failure, again a minute later while the switch is on). A second call while
   * one is under way gets the same promise, which never rejects.
   */
  private fetchShapes(): Promise<void> {
    this.fetching ??= this.askShapes().finally(() => { this.fetching = null; });
    return this.fetching;
  }

  private async askShapes(): Promise<void> {
    this.lists = "loading";
    this.tell();
    try {
      const answer = await fetch(`${location.origin}/api/countries`, { credentials: "same-origin" });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const clean = cleanCountries(await answer.json());
      if (!clean) throw new Error("not an answer of GET /api/countries");
      this.shapes = clean.countries;
      this.index = indexCountries(this.shapes);
      this.outlines = outlineCollection(this.shapes);
      this.keys = new Set(this.shapes.map((shape) => shape.key));
      this.areas = null;
      this.tintAgain(false);
      this.lists = clean.lists;
      this.noteMissing();
    } catch (error) {
      console.warn("could not read the country outlines", error);
      this.lists = "failed";
      window.clearTimeout(this.retryTimer);
      // (Asked for the place bar with the switch off: no timer; the next click asks again.)
      if (this.on) {
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined;
          if (this.on && this.index === null) void this.fetchShapes();
        }, RETRY_MS);
      }
    }
    this.sync();
    this.tell();
  }

  /** Said once on the map when the switch is on and the shapes are not on this PC (the Settings line says it too). */
  private noteMissing(): void {
    const state = this.state();
    if (this.noted || !needsLists(state)) return;
    this.noted = true;
    bus.emit("map:note", { words: countriesWords(state, 0) });
  }

  private tell(): void {
    this.tellTint();
    const shown = { state: this.state(), count: this.shapes.length };
    const key = `${shown.state} ${shown.count}`;
    if (key === this.said) return;
    this.said = key;
    bus.emit("countries:shown", shown);
  }

  private askTest(): void {
    this.frameAsked ||= requestAnimationFrame(this.test);
  }

  /** The country under the pointer, once a frame at most. */
  private readonly test = (): void => {
    this.frameAsked = 0;
    if (!this.pointerIn || !this.active()) return;
    const found = this.countryAtPixel(this.pointerX, this.pointerY);
    if (found === this.hovered) return;
    this.hovered = found;
    this.markAgain();
  };

  /** The country at a point of the map (map pixels), or -1: none there, the sea, or off the map (beside the ball). */
  private countryAtPixel(x: number, y: number): number {
    if (!this.index) return -1;
    const started = performance.now();
    const at = this.map.unproject([x, y]);
    const back = this.map.project(at);
    let found = -1;
    if (Math.abs(back.x - x) <= ON_MAP_PIXELS && Math.abs(back.y - y) <= ON_MAP_PIXELS) {
      found = countryAt(this.index, at.lng, at.lat);
    }
    this.tests++;
    this.testMs += performance.now() - started;
    return found;
  }

  /** "country:select": the map marks that country (null, or a key not held: none). */
  private choose(key: string | null): void {
    if (key === null) this.cancelClick();
    const found = key === null || !this.index ? -1 : this.index.countries.findIndex((country) => country.key === key);
    if (found === this.chosen) return;
    this.chosen = found;
    this.markAgain();
  }

  /** The small source again: the chosen country (fill and edge) and the one lit up; and the chosen one's name. */
  private markAgain(sync = true): void {
    const features: GeoJSON.Feature[] = [];
    const index = this.index;
    if (index && this.chosen >= 0) {
      features.push({ type: "Feature", properties: { role: "chosen" }, geometry: this.polygonAt(this.chosen) });
      features.push({ type: "Feature", properties: { role: "chosen-edge" }, geometry: this.outlines.features[this.chosen]!.geometry });
      const { name, label } = index.countries[this.chosen]!;
      this.nameRow = [{ text: drawableText(name), at: label }];
    } else {
      this.nameRow = [];
    }
    if (index && this.hovered >= 0 && this.hovered !== this.chosen) {
      features.push({ type: "Feature", properties: { role: "hover" }, geometry: this.polygonAt(this.hovered) });
    }
    this.marks = features.length ? { type: "FeatureCollection", features } : EMPTY;
    if (sync) this.sync();
  }

  /** A country's polygons for the map, made the first time it is lit up or chosen, then kept. */
  private polygonAt(index: number): GeoJSON.MultiPolygon {
    let polygon = this.polygons.get(index);
    if (!polygon) {
      polygon = polygonOf(this.shapes[index]!);
      this.polygons.set(index, polygon);
    }
    return polygon;
  }

  // ------------------------------------------------------- the map colours

  /** Map colours, Travel advice and the outlines all on (and shapes held): the colours are drawn. */
  private tintWanted(): boolean {
    return this.tintOn && this.adviceOn && this.active();
  }

  private tintSet(): TintSet {
    return TINT_SET_OF_LOOK[this.look] ?? "dark";
  }

  /** The polygons of every country, made the first time the colours are wanted, then kept. */
  private areasNow(): GeoJSON.FeatureCollection {
    this.areas ??= areaCollection(this.shapes);
    return this.areas;
  }

  /** The settings and the layers: the switch, the governments chosen, Travel advice on or off. */
  private tintState(state: State): void {
    const on = state.settings.advisories_tint_on === true;
    const advice = state.layers.advisories === true;
    const off = JSON.stringify(cleanTintOff(state.settings.advisories_tint_off));
    if (on === this.tintOn && advice === this.adviceOn && off === this.tintOff) return;
    this.tintOn = on;
    this.adviceOn = advice;
    this.tintOff = off;
    this.tintAgain();
  }

  /**
   * The colours worked out again (cheap): the map is given them only when they differ from what it holds (a new
   * rev with the same levels changes nothing), and the layers come or go with what is wanted.
   */
  private tintAgain(sync = true): void {
    const rows = this.tintOn ? bus.latest("advisories")?.rows ?? [] : [];
    const govs = tintGovs(JSON.parse(this.tintOff || "[]") as ReturnType<typeof cleanTintOff>);
    const set = this.tintSet();
    this.paint = this.tintOn ? tintPaint(rows, govs, this.keys, set) : NO_PAINT;
    this.paintKey = tintKey(this.paint, set);
    if (sync) this.syncTint();
    this.tellTint();
  }

  private tellTint(): void {
    const shown = { drawn: this.tintWanted(), coloured: this.paint.colourKeys.length, striped: this.paint.stripeKeys.length,
      set: this.tintSet() };
    const key = JSON.stringify(shown);
    if (key === this.tintSaid) return;
    this.tintSaid = key;
    bus.emit("countries:tint", shown);
  }

  /** One step's stripes image, in the colour set of the look drawn; set again when the set changed. */
  private addImage(step: TintStep): void {
    const id = STRIPE_IMAGE(step);
    const image = { width: STRIPE_SIZE, height: STRIPE_SIZE,
      data: stripePixels(STRIPE_SIZE, STRIPE_PERIOD, STRIPE_WIDTH, TINT_COLOURS[this.tintSet()][step]) };
    if (!this.map.hasImage(id)) this.map.addImage(id, image, { pixelRatio: 2 });
    else this.map.updateImage(id, image);
  }

  /** The three stripes images, in the set drawn: added when missing, drawn again when the set changed. */
  private ensureImages(): void {
    const set = this.tintSet();
    for (const step of TINT_STEPS) {
      if (!this.map.hasImage(STRIPE_IMAGE(step)) || this.imagesSet !== set) this.addImage(step);
    }
    this.imagesSet = set;
  }

  /** The two tint layers, as the style takes them, with what they colour now. */
  private tintLayers(): LayerSpecification[] {
    const look = this.look;
    const paint = this.paint;
    return [
      {
        id: TINT_FILL, type: "fill", source: AREA_SOURCE, filter: paint.colourFilter as never,
        paint: {
          "fill-color": paint.colour as never, "fill-opacity": TINT_OPACITY[look], "fill-antialias": false,
          "fill-opacity-transition": { duration: 0, delay: 0 }, "fill-color-transition": { duration: 0, delay: 0 },
        },
      },
      {
        id: TINT_STRIPES, type: "fill", source: AREA_SOURCE, filter: paint.stripeFilter as never,
        paint: {
          "fill-pattern": paint.pattern as never, "fill-opacity": STRIPE_OPACITY[look], "fill-antialias": false,
          "fill-opacity-transition": { duration: 0, delay: 0 },
        },
      },
    ];
  }

  /**
   * The tint layers brought in line with what is wanted: added under the countries' own fill (only once that is in
   * the map, so that they never lie above it), given new colours only when the key changed, their opacity that of
   * the look; taken out (with their source) when not wanted.
   */
  private syncTint(): void {
    const { map } = this;
    try {
      if (!this.tintWanted()) {
        for (const id of [...TINT_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(AREA_SOURCE)) map.removeSource(AREA_SOURCE);
        this.sourceAreas = null;
        this.appliedKey = "";
        return;
      }
      if (!map.getLayer(COUNTRY_FILL)) return;     // the countries' layers first (sync adds them, then calls this)
      this.ensureImages();
      const areas = this.areasNow();
      const source = map.getSource(AREA_SOURCE) as GeoJSONSource | undefined;
      if (!source) map.addSource(AREA_SOURCE, { type: "geojson", data: areas, maxzoom: SOURCE_MAX_ZOOM });
      else if (this.sourceAreas !== areas) void source.setData(areas);
      this.sourceAreas = areas;
      if (!TINT_LAYERS.every((id) => map.getLayer(id))) {
        for (const id of [...TINT_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
        for (const layer of this.tintLayers()) map.addLayer(layer, COUNTRY_FILL);
        this.appliedKey = this.paintKey;
        return;
      }
      if (this.appliedKey !== this.paintKey) {
        map.setFilter(TINT_FILL, this.paint.colourFilter as never);
        map.setPaintProperty(TINT_FILL, "fill-color", this.paint.colour as never);
        map.setFilter(TINT_STRIPES, this.paint.stripeFilter as never);
        map.setPaintProperty(TINT_STRIPES, "fill-pattern", this.paint.pattern as never);
        this.appliedKey = this.paintKey;
        this.rebuilt += 1;
      }
      if (map.getPaintProperty(TINT_FILL, "fill-opacity") !== TINT_OPACITY[this.look]) {
        map.setPaintProperty(TINT_FILL, "fill-opacity", TINT_OPACITY[this.look]);
      }
      if (map.getPaintProperty(TINT_STRIPES, "fill-opacity") !== STRIPE_OPACITY[this.look]) {
        map.setPaintProperty(TINT_STRIPES, "fill-opacity", STRIPE_OPACITY[this.look]);
      }
    } catch {
      // The style is still loading: once it has, try again.
      if (this.waiting) return;
      this.waiting = true;
      void map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }

  /**
   * Every style the map builds: with the countries, while the switch is on and there are shapes; with a country
   * chosen from the place bar alone while it is off.
   */
  private addTo(style: StyleSpecification): StyleSpecification {
    const wanted = this.drawnLayers();
    const drawn = wanted.length > 0;
    const all = this.active();
    this.sourceOutlines = all ? this.outlines : null;
    this.sourceMarks = drawn ? this.marks : null;
    const tint = all && this.tintWanted();
    this.sourceAreas = tint ? this.areasNow() : null;
    this.appliedKey = tint ? this.paintKey : "";
    if (!drawn) return style;
    const layers = [...style.layers];
    const before = countriesBefore(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    const street = layers.some((layer) => /^boundaries/.test(layer.id));
    const ink = countryInk(paintOf(layers, "earth", "fill-color"), paintOf(layers, "boundaries_country", "line-color"), street);
    layers.splice(at, 0, ...(tint ? this.tintLayers() : []),
      ...countryLayers(ink, street).filter((layer) => wanted.includes(layer.id)));
    return {
      ...style,
      sources: {
        ...style.sources,
        ...(all ? { [OUTLINE_SOURCE]: { type: "geojson" as const, data: this.outlines, maxzoom: SOURCE_MAX_ZOOM } } : {}),
        [MARK_SOURCE]: { type: "geojson", data: this.marks, maxzoom: SOURCE_MAX_ZOOM },
        ...(tint ? { [AREA_SOURCE]: { type: "geojson" as const, data: this.areasNow(), maxzoom: SOURCE_MAX_ZOOM } } : {}),
      },
      layers,
    };
  }

  /** Brings the map's own style in line with what should be drawn. */
  private sync(): void {
    const { map } = this;
    try {
      const wanted = this.drawnLayers();
      const all = this.active();
      if (wanted.length === 0) {
        this.syncTint();
        for (const id of [...COUNTRY_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [OUTLINE_SOURCE, MARK_SOURCE]) if (map.getSource(id)) map.removeSource(id);
        this.sourceOutlines = this.sourceMarks = null;
        return;
      }
      if (all) {
        const outlines = map.getSource(OUTLINE_SOURCE) as GeoJSONSource | undefined;
        if (!outlines) map.addSource(OUTLINE_SOURCE, { type: "geojson", data: this.outlines, maxzoom: SOURCE_MAX_ZOOM });
        else if (this.sourceOutlines !== this.outlines) void outlines.setData(this.outlines);
        this.sourceOutlines = this.outlines;
      } else {
        // The chosen country alone: no outline of the others (their layer first, then its source).
        if (map.getLayer(COUNTRY_LINE)) map.removeLayer(COUNTRY_LINE);
        if (map.getSource(OUTLINE_SOURCE)) map.removeSource(OUTLINE_SOURCE);
        this.sourceOutlines = null;
      }
      const marks = map.getSource(MARK_SOURCE) as GeoJSONSource | undefined;
      if (!marks) map.addSource(MARK_SOURCE, { type: "geojson", data: this.marks, maxzoom: SOURCE_MAX_ZOOM });
      else if (this.sourceMarks !== this.marks) void marks.setData(this.marks);
      this.sourceMarks = this.marks;
      if (wanted.every((id) => map.getLayer(id))) {
        this.syncTint();
        return;
      }
      for (const id of [...COUNTRY_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
      const ids = map.getLayersOrder();
      const before = countriesBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
      const street = ids.some((id) => /^boundaries/.test(id));
      const paint = (id: string, property: string): unknown => (map.getLayer(id) ? map.getPaintProperty(id, property as never) : undefined);
      const ink = countryInk(paint("earth", "fill-color"), paint("boundaries_country", "line-color"), street);
      for (const layer of countryLayers(ink, street)) if (wanted.includes(layer.id)) map.addLayer(layer, before);
      this.syncTint();
    } catch {
      // The style is still loading: once it has, try again (the next style carries ours anyway).
      if (this.waiting) return;
      this.waiting = true;
      void map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }
}
