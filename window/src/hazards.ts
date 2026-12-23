// Natural hazards on the map (docs/ARCHITECTURE.md, "Natural hazards"): one
// symbol per hazard, a diamond plate in the colour of its severity (yellow,
// orange, red: the news colours) with the dark glyph of its kind on it (a
// disease outbreak's plate in the colour of its agency's own level instead,
// outbreaklogic.ts, outbreakTone; "Disease outbreaks"); a
// storm's recent track as a thin line under its symbol; and the outline of a
// US warning (a tornado or flood warning's polygon) as a thin line with a
// light fill.
//
// Where they lie: the symbols and the tracks in the fleet's overlay, above
// the race markers and under the news circles, the cameras, the ships and
// the planes (a hazard is background to what moves); the warnings' outlines
// in the map's own style, above the weather colours and the night side and
// under the borders and the place names, so that the names of the towns
// warned stay legible. A change of look keeps them (map.ts, addToEveryStyle).
//
// What shows when: the news pins' rule (hazardlogic.ts, chooseHazards),
// worked out again when the map comes to rest, never per frame. The outlines
// show at every zoom. Only the hazards that pass the hazard filter
// (hazardfilterlogic.ts; docs/ARCHITECTURE.md, "Hazard filters") take part:
// they are picked out when a message arrives and when the filter changes,
// never per frame; the one open on its card always does. Nothing moves: no
// ring, no pulse. The alerts flash on the alert banner instead (ui/alerts.ts).
//
// What it costs: the symbols are three icon layers handed to the graphics
// card when the hazards or the choice change; the outlines one GeoJSON
// source set again only when the hazards change.
//
// Symbols that lie too close to other symbols, news circles or sinking
// markers to be told apart are drawn as one group marker instead
// (markergroups.ts; docs/ARCHITECTURE.md, "Hazards and news close together:
// groups"): this layer hands over the symbols it shows, and leaves out those
// the groups hold. Their storm tracks and outlines stay.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

import { bus } from "./bus";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { FAR_SIDE } from "./globe";
import { filterHazards, isFiltering, NO_HAZARD_FILTER } from "./hazardfilterlogic";
import type { HazardFilter } from "./hazardfilterlogic";
import { HAZARD_ATLAS_MAPPING, hazardAtlas, hazardAtlasDraws } from "./hazardglyphs";
import { chooseHazards, cleanHazards } from "./hazardlogic";
import { addToEveryStyle, nearSide, viewBox } from "./map";
import { hazardWhat, markerKey } from "./markergrouplogic";
import type { MarkerItem } from "./markergrouplogic";
import type { MarkerGrouping } from "./markergroups";
import { agencyLevelWords, AGENCY_LEVELS, outbreakTone } from "./outbreaklogic";
import type { OutbreakTone } from "./outbreaklogic";
import { NEWS_CHOSEN_RIM, NEWS_COLOURS, NEWS_GLYPH_INK, OUTBREAK_COLOURS, RIM_COLOUR } from "./palette";
import type { Ink } from "./palette";
import { PLACE_PING_MS, placePingAt } from "./placelogic";
import type { Hazard, HazardKind } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer } from "./selection";
import { spinning, spinningFast } from "./spin";
import { FLUNG_CHOOSE_MS } from "./spinlogic";
import { hazardAreasBefore } from "./wxlogic";

type Rgba = [number, number, number, number];
type LonLat = [number, number];

/** The plate, its dark rim, and the glyph on it, in pixels. */
const PLATE_SIZE = 22;
const PLATE_RIM_SIZE = 26;
const GLYPH_SIZE = 11;
/** The unseen disc round a symbol that the pointer finds. */
const HALO_RADIUS = 13;
const HOVER_RING_PIXELS = 15;
const CHOSEN_RADIUS = 15;
const TRACK_WIDTH = 1.6;
const TRACK_EDGE_WIDTH = 3.6;
const ZOOM_STEP = 0.05;
const SETTLE_MS = 150;
/** Which symbols show is worked out again at most this often while the map keeps moving (following, or the globe spinning). */
const FOLLOW_CHOOSE_MS = 1000;
const EASE_MS = 900;
const ALERT_ZOOM_AT_LEAST = 5;
const LOCATE_FLY_MS = 1500;
const LOCATE_ZOOM_AT_LEAST = 6;
const LOCATE_ZOOM_AT_MOST = 8;
const MARK_RADIUS_STILL = 18;
const MARK_RADIUS_FULL = 40;
const MARK_OPACITY = 0.95;
const MARK_EDGE: Rgba = [6, 10, 16, 200];
const WHITE: Rgba = [255, 255, 255, 255];
const GLYPH_INK: Rgba = [...NEWS_GLYPH_INK, 255];

/** The warnings' outlines: their source and layers in the map's style. */
export const AREA_SOURCE = "hazard-areas";
export const AREA_FILL = "hazard-areas-fill";
export const AREA_LINE = "hazard-areas-line";
/** Outline colours by severity: deep enough to show on the light looks as on the dark. */
const AREA_COLOURS = ["#d6a000", "#d6a000", "#eb6e14", "#e02828"];
const AREA_FILL_OPACITY = 0.16;

/** A plate's colour by severity: the same arrays every time. */
const PLATE_COLOURS: readonly Rgba[] = NEWS_COLOURS.map((colour) => [...colour, 255] as Rgba);
const plateColourOf = (severity: number): Rgba => PLATE_COLOURS[severity] ?? PLATE_COLOURS[1]!;
/** A disease outbreak's plate, by its agency's level (outbreaklogic.ts, outbreakTone). */
const OUTBREAK_PLATES: readonly Rgba[] = OUTBREAK_COLOURS.map((colour) => [...colour, 255] as Rgba);
const toneOf = (hazard: Hazard): OutbreakTone | null =>
  hazard.kind === "outbreak" ? outbreakTone(hazard.agency, hazard.level) : null;
const trackColour = (hazard: Hazard): Rgba => [...(NEWS_COLOURS[hazard.severity] ?? NEWS_COLOURS[1]!), 220] as Rgba;
const position = (hazard: Hazard): LonLat => [hazard.lon, hazard.lat];
const kindOf = (hazard: Hazard): HazardKind => hazard.kind;
const NO_MARKERS: readonly MarkerItem[] = [];

/**
 * How a hazard's symbol is drawn from whatever stands for it: where, which kind, how serious (a disease
 * outbreak: `tone`, the colour step of its agency's level, in place of the severity).
 */
export interface HazardSymbolOf<T> {
  position(one: T): LonLat;
  kind(one: T): HazardKind;
  severity(one: T): number;
  tone?(one: T): OutbreakTone | null;
}

const OWN_SYMBOL: HazardSymbolOf<Hazard> = { position, kind: kindOf, severity: (hazard) => hazard.severity, tone: toneOf };

/**
 * A hazard's symbol, as three icon layers: the dark rim, the plate in the
 * colour of its severity (the one the pointer finds, where `pickable`) and the
 * glyph of its kind. The hazards' own symbols, and a group's marker drawn for a
 * hazard (markergroups.ts): one look. Ids `${prefix}-rims`, `-plates`, `-glyphs`.
 */
export function hazardSymbolLayers<T>(prefix: string, data: readonly T[], scale: number, of: HazardSymbolOf<T>,
  pickable: boolean): Layer[] {
  const icons = { iconAtlas: hazardAtlas(), iconMapping: HAZARD_ATLAS_MAPPING, sizeUnits: "pixels" as const, getPosition: of.position };
  return [
    new IconLayer<T>({ ...icons, id: `${prefix}-rims`, data, getIcon: () => "plate",
      getSize: PLATE_RIM_SIZE * scale, getColor: RIM_COLOUR }),
    new IconLayer<T>({ ...icons, id: `${prefix}-plates`, data, getIcon: () => "plate",
      getSize: PLATE_SIZE * scale, getColor: (one: T) => {
        const tone = of.tone?.(one) ?? null;
        return tone === null ? plateColourOf(of.severity(one)) : OUTBREAK_PLATES[tone] ?? OUTBREAK_PLATES[0]!;
      }, pickable }),
    new IconLayer<T>({ ...icons, id: `${prefix}-glyphs`, data, getIcon: of.kind,
      getSize: GLYPH_SIZE * scale, getColor: GLYPH_INK }),
  ];
}

/** What hazards.ts needs of the fleet: whether it follows something, and letting go of it ("Show on map"). */
export interface HazardFleet {
  readonly following: boolean;
  letGo(keepZoom?: boolean): void;
}

/** What the hazards offer tests and the console (window.__maats.hazards). */
export interface HazardsProbe {
  /** Every hazard held, whatever the filter says. */
  hazards(): Hazard[];
  /** The hazard filter at work: how many are held, how many take part (the one open on its card included), which. */
  filtered(): { held: number; shown: number; ids: string[] };
  /** The symbols shown (`group`: the key of the group marker drawn for it instead, or null where it is drawn itself). */
  spots(): { id: string; kind: HazardKind; severity: number; lat: number; lon: number; x: number; y: number; group: string | null;
    /** An outbreak's colour step (its agency's level), else null. */
    tone: OutbreakTone | null }[];
  detail(): { zoom: number; budget: number; inView: number; shown: number; thinned: number };
  /** When which symbols show was last worked out (performance.now()), without working it out. */
  choiceAt(): number;
  /** What the map itself holds of the outlines (not the page's own copy). */
  areas(): Promise<{ source: boolean; fillLayer: boolean; lineLayer: boolean; features: number; fill: number;
    line: number; firstName: number; firstBorder: number; wx: number; dayNight: number } | null>;
  tracks(): number;
  marked(): { id: string; lat: number; lon: number; until: number | null } | null;
  atlasDraws(): number;
}

export class Hazards implements Underlay {
  readonly aboveAlways = true;
  private on = false;
  /** Every hazard held (checked), and those that pass the filter (with the one open on its card): `list`. */
  private all: Hazard[] = [];
  private list: Hazard[] = [];
  private filter: HazardFilter = bus.latest("hazard-filter:set") ?? NO_HAZARD_FILTER;
  private shown: Hazard[] = [];
  /** The order they are drawn in: the least severe first, so that the worst lies on top. */
  private sorted: Hazard[] = [];
  /** The same, less those a group marker stands for: what is really drawn. */
  private drawn: Hazard[] = [];
  /** What `drawn` was last made from. */
  private sortedUsed: Hazard[] | null = null;
  private hiddenUsed: ReadonlySet<string> | null = null;
  /** The symbols shown, as the groups take them (the same array until `shown` changes). */
  private markers: readonly MarkerItem[] = NO_MARKERS;
  private markersOf: Hazard[] | null = null;
  private trackRows: Hazard[] = [];
  private selected: string | null = null;
  private hovered: Hazard | null = null;
  private chooseNow = true;
  private fresh = true;
  private listKey = "";
  private settling = false;
  private movedAt = -Infinity;
  private chosenAt = -Infinity;
  private lastZoom = NaN;
  private lastChoice = { zoom: NaN, budget: 0, inView: 0, shown: 0, thinned: 0 };
  private marking: { id: string; lat: number; lon: number; landedAt: number | null; row: LonLat[] } | null = null;
  private locateTurn = 0;
  /** The outlines as the map's source takes them; the same object until the hazards change. */
  private areaData: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  private sourceData: GeoJSON.FeatureCollection | null = null;
  private waiting = false;

  constructor(private readonly map: MapLibreMap, private readonly fleet: HazardFleet, private readonly groups: MarkerGrouping) {
    addToEveryStyle((style) => this.addTo(style));
    groups.provide(() => this.markerItems());
    bus.on("state", (state) => {
      const on = state.layers.hazards === true;
      if (on === this.on) return;
      this.on = on;
      if (!on) {
        this.selected = null;
        this.marking = null;
        this.locateTurn++;
      }
      this.setList(on ? bus.latest("hazards")?.hazards ?? [] : []);
    });
    bus.on("hazards", (brief) => this.setList(this.on ? brief.hazards : []));
    bus.on("hazard-filter:set", (filter) => {
      this.filter = filter;
      this.applyFilter();
    });
    bus.on("hazard:select", (selection) => {
      const was = this.selected;
      this.selected = selection?.id ?? null;
      this.chooseNow = true;
      // The hazard open on its card stays whatever the filter says; closed, it is judged again.
      if (was !== this.selected && isFiltering(this.filter)) this.applyFilter();
      if (selection && selection.from === "alert") this.showOnMap(selection.id, true);
    });
    bus.on("hazard:locate", ({ id }) => this.locate(id));
    map.on("move", () => {
      this.movedAt = performance.now();
      if (this.hovered) this.hover(null, 0, 0);
    });
    map.on("moveend", () => {
      this.movedAt = performance.now();
      this.settling = true;
    });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || this.list.length === 0) return [];
    this.chooseIfDue(zoom);
    this.syncDrawn();
    const layers: Layer[] = [];
    if (this.trackRows.length) {
      const shared = {
        data: this.trackRows, getPath: (hazard: Hazard) => hazard.track!, widthUnits: "pixels" as const,
        capRounded: true, jointRounded: true, extensions: FAR_SIDE,
      };
      layers.push(
        new PathLayer<Hazard>({ ...shared, id: "hazard-tracks-edge", getWidth: TRACK_EDGE_WIDTH * scale, getColor: RIM_COLOUR }),
        new PathLayer<Hazard>({ ...shared, id: "hazard-tracks", getWidth: TRACK_WIDTH * scale, getColor: trackColour }),
      );
    }
    layers.push(
      // What the pointer finds: drawn with no colour at all, underneath everything.
      new ScatterplotLayer<Hazard>({
        id: "hazard-halo", data: this.drawn, getPosition: position, radiusUnits: "pixels", billboard: true,
        getRadius: HALO_RADIUS * scale, getFillColor: [0, 0, 0, 0], stroked: false, pickable: true,
      }),
      ...hazardSymbolLayers("hazard", this.drawn, scale, OWN_SYMBOL, true),
    );
    if (this.hovered && this.hovered.id !== this.selected) {
      layers.push(ringLayer("hazard-hover-ring", this.hovered.lon, this.hovered.lat, frame, HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /** The hazard open on its card gets a white ring above the ships; "Show on map" marks its spot for six seconds. */
  above(_zoom: number, scale: number): Layer[] {
    if (!this.on) return [];
    const layers = this.markLayers(scale);
    const chosen = this.selected === null ? undefined : this.list.find((hazard) => hazard.id === this.selected);
    // Inside a group, the group's marker carries the ring (markergroups.ts).
    if (chosen && !this.groups.hidden().has(markerKey("hazard", chosen.id))) {
      layers.push(new ScatterplotLayer<Hazard>({
        id: "hazard-chosen", data: [chosen], getPosition: position, updateTriggers: { getPosition: chosen.id },
        radiusUnits: "pixels", billboard: true, getRadius: CHOSEN_RADIUS * scale, filled: false, stroked: true,
        lineWidthUnits: "pixels", getLineWidth: 2, getLineColor: NEWS_CHOSEN_RIM,
      }));
    }
    return layers;
  }

  private markLayers(scale: number): Layer[] {
    const mark = this.marking;
    if (!mark || mark.landedAt === null) return [];
    const elapsed = performance.now() - mark.landedAt;
    if (elapsed >= PLACE_PING_MS) {
      this.marking = null;
      this.chooseNow = true;
      return [];
    }
    const ring = {
      data: mark.row, getPosition: (point: LonLat) => point, radiusUnits: "pixels" as const, billboard: true,
      filled: false, stroked: true, lineWidthUnits: "pixels" as const,
    };
    const hold = { ...ring, getRadius: MARK_RADIUS_STILL * scale, opacity: MARK_OPACITY };
    const layers: Layer[] = [
      new ScatterplotLayer<LonLat>({ ...hold, id: "hazard-mark-edge", getLineWidth: 5 * scale, getLineColor: MARK_EDGE }),
      new ScatterplotLayer<LonLat>({ ...hold, id: "hazard-mark", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
    ];
    const ping = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? null : placePingAt(elapsed);
    if (ping) {
      const start = MARK_RADIUS_STILL * scale;
      const pulse = { ...ring, getRadius: start + (MARK_RADIUS_FULL * scale - start) * ping.grow, opacity: MARK_OPACITY * ping.alpha };
      layers.push(
        new ScatterplotLayer<LonLat>({ ...pulse, id: "hazard-mark-ping-edge", getLineWidth: 5 * scale, getLineColor: MARK_EDGE }),
        new ScatterplotLayer<LonLat>({ ...pulse, id: "hazard-mark-ping", getLineWidth: 2.5 * scale, getLineColor: WHITE }),
      );
    }
    return layers;
  }

  owns(layerId: string): boolean {
    return layerId === "hazard-halo" || layerId === "hazard-plates";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const hazard = (info?.object as Hazard | undefined) ?? null;
    if (!hazard) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("hazard:hover", null);
      return;
    }
    this.hovered = hazard;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("hazard:hover", { id: hazard.id, x: pageX, y: pageY });
  }

  /** Its title (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    return (info.object as Hazard | undefined)?.title ?? null;
  }

  click(info: PickingInfo): void {
    const hazard = info.object as Hazard | undefined;
    if (hazard) bus.emit("hazard:select", { id: hazard.id, from: "map" });
  }

  // For tests and the console (window.__maats.hazards).

  probe(): HazardsProbe {
    return {
      hazards: () => [...this.all],
      filtered: () => ({ held: this.all.length, shown: this.list.length, ids: this.list.map((hazard) => hazard.id) }),
      spots: () => {
        if (!this.on) return [];
        this.chooseIfDue(this.map.getZoom());
        const corner = this.map.getContainer().getBoundingClientRect();
        // On the flat map, the world copy nearest the middle of the view (deck.gl draws every copy).
        const middle = this.map.getCenter().lng;
        return this.shown.map((hazard) => {
          const at = this.map.project([hazard.lon + 360 * Math.round((middle - hazard.lon) / 360), hazard.lat]);
          return {
            id: hazard.id, kind: hazard.kind, severity: hazard.severity, lat: hazard.lat, lon: hazard.lon,
            x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
            group: this.groups.groupOf(markerKey("hazard", hazard.id)), tone: toneOf(hazard),
          };
        });
      },
      detail: () => {
        if (this.on) this.chooseIfDue(this.map.getZoom());
        return { ...this.lastChoice };
      },
      choiceAt: () => this.chosenAt,
      areas: async () => {
        try {
          const { map } = this;
          const ids = map.getLayersOrder();
          const source = map.getSource(AREA_SOURCE) as GeoJSONSource | undefined;
          // The features counted are those the map's source gives back.
          const data = source ? await source.getData() : null;
          return {
            source: !!source, fillLayer: !!map.getLayer(AREA_FILL), lineLayer: !!map.getLayer(AREA_LINE),
            features: data?.type === "FeatureCollection" ? data.features.length : 0,
            fill: ids.indexOf(AREA_FILL), line: ids.indexOf(AREA_LINE),
            firstName: ids.findIndex((id) => map.getLayer(id)?.type === "symbol"),
            firstBorder: ids.findIndex((id) => /^boundaries/.test(id)),
            wx: ids.indexOf("wxmap"), dayNight: ids.indexOf("daynight-shade"),
          };
        } catch {
          return null;
        }
      },
      tracks: () => (this.on ? this.trackRows.length : 0),
      marked: () => {
        const mark = this.marking;
        if (!mark) return null;
        return { id: mark.id, lat: mark.lat, lon: mark.lon, until: mark.landedAt === null ? null : mark.landedAt + PLACE_PING_MS };
      },
      atlasDraws: hazardAtlasDraws,
    };
  }

  // Inside.

  private setList(raw: unknown): void {
    this.all = cleanHazards(raw);
    this.applyFilter();
  }

  /** The hazards that take part: those that pass the filter, and the one open on its card. */
  private applyFilter(): void {
    this.list = [...filterHazards(this.all, this.filter, this.selected)];
    const key = this.list.map((hazard) => `${hazard.id}/${hazard.severity}/${hazard.level ?? ""}`).join("|");
    if (key !== this.listKey) this.fresh = true;
    this.listKey = key;
    this.chooseNow = true;
    if (this.list.length === 0) {
      this.shown = this.sorted = this.drawn = this.trackRows = [];
      if (this.hovered) this.hover(null, 0, 0);
    } else if (this.hovered && !this.list.some((hazard) => hazard.id === this.hovered!.id)) {
      this.hover(null, 0, 0);
    }
    this.setAreas();
  }

  /** The ids drawn whatever the zoom: the card open, the one just shown, the alerts on the banner. */
  private alwaysIds(): Set<string> {
    const always = new Set<string>();
    if (this.selected !== null) always.add(this.selected);
    if (this.marking) always.add(this.marking.id);
    for (const alert of bus.latest("hazards")?.alerts ?? []) always.add(alert[0]);
    return always;
  }

  private chooseIfDue(zoom: number): void {
    const now = performance.now();
    const still = now - this.movedAt >= SETTLE_MS;
    const due = this.chooseNow || (this.settling && still)
      || (!still && (this.fleet.following || spinning())
        && now - this.chosenAt >= (spinningFast() ? FLUNG_CHOOSE_MS : FOLLOW_CHOOSE_MS))
      || (still && Math.abs(zoom - this.lastZoom) >= ZOOM_STEP);
    if (!due) return;
    this.chooseNow = false;
    if (still) this.settling = false;
    this.chosenAt = now;
    this.lastZoom = zoom;
    const scale = mapScale();
    const sticky = !this.fresh && Math.abs(zoom - this.lastChoice.zoom) < ZOOM_STEP;
    const before = new Set(sticky ? this.shown.map((hazard) => hazard.id) : []);
    this.fresh = false;
    const { shown, choice } = chooseHazards(this.list, zoom, viewBox(this.map), this.alwaysIds(),
      HALO_RADIUS * scale, 44 * scale, before);
    this.lastChoice = { zoom, budget: choice.budget, inView: choice.inView, shown: shown.length, thinned: choice.thinned };
    const same = shown.length === this.shown.length && shown.every((hazard, index) => hazard === this.shown[index]);
    if (same) return;
    this.shown = shown;
    this.sorted = [...shown].sort((a, b) => a.severity - b.severity || a.time - b.time);
    this.trackRows = shown.filter((hazard) => hazard.track !== null);
  }

  /**
   * The symbols shown, as the groups take them (markergroups.ts): worked out
   * first if due, so that it may be asked from anywhere. The same array
   * until the symbols shown change: the groups then know nothing changed.
   */
  private markerItems(): readonly MarkerItem[] {
    if (!this.on || this.list.length === 0) return NO_MARKERS;
    this.chooseIfDue(this.map.getZoom());
    if (this.markersOf === this.shown) return this.markers;
    this.markersOf = this.shown;
    // The layer's own order: the most severe, then the newest, first.
    const ranked = [...this.shown].sort((a, b) => b.severity - a.severity || b.time - a.time);
    this.markers = ranked.map((hazard, order) => {
      const tone = toneOf(hazard);
      // An outbreak: its agency's level ("CDC level 2"), or "TravelHealthPro (UK): report" for one that gives none.
      const level = hazard.kind === "outbreak"
        ? agencyLevelWords({ agency_name: AGENCY_LEVELS[hazard.agency ?? ""]?.name ?? (hazard.agency ?? "").toUpperCase(),
          level: hazard.level }) : null;
      return {
        key: markerKey("hazard", hazard.id), id: hazard.id, kind: "hazard" as const, lat: hazard.lat, lon: hazard.lon,
        severity: hazard.severity, symbol: hazard.kind, title: hazard.title,
        what: hazardWhat(hazard.kind, hazard.severity, level), place: hazard.place, ids: [hazard.id], unread: false, order,
        ...(tone !== null ? { tone } : {}),
      };
    });
    return this.markers;
  }

  /** What is really drawn: the symbols shown, less those a group marker stands for. Worked out only when either changes. */
  private syncDrawn(): void {
    const hidden = this.groups.hidden();
    if (hidden === this.hiddenUsed && this.sorted === this.sortedUsed) return;
    this.hiddenUsed = hidden;
    this.sortedUsed = this.sorted;
    this.drawn = hidden.size === 0 ? this.sorted : this.sorted.filter((hazard) => !hidden.has(markerKey("hazard", hazard.id)));
    // The symbol under the pointer may now be part of a group.
    if (this.hovered && hidden.has(markerKey("hazard", this.hovered.id))) this.hover(null, 0, 0);
  }

  /** "Show on map": the camera lets go of what it follows, the map flies to the hazard at zoom 6 to 8, its spot is marked. */
  private locate(id: string): void {
    const hazard = this.list.find((one) => one.id === id);
    if (!this.on || !hazard) return;
    if (this.fleet.following) this.fleet.letGo(true);
    const turn = ++this.locateTurn;
    this.marking = { id, lat: hazard.lat, lon: hazard.lon, landedAt: null, row: [[hazard.lon, hazard.lat]] };
    this.chooseNow = true;
    const zoom = Math.min(LOCATE_ZOOM_AT_MOST, Math.max(LOCATE_ZOOM_AT_LEAST, this.map.getZoom()));
    let done = false;
    const landed = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.map.off("moveend", landed);
      if (turn === this.locateTurn && this.marking?.id === id) this.marking.landedAt = performance.now();
    };
    const timer = window.setTimeout(landed, LOCATE_FLY_MS + 800);
    this.map.stop();
    this.map.on("moveend", landed);
    this.map.flyTo({ center: [hazard.lon, hazard.lat], zoom, duration: LOCATE_FLY_MS });
  }

  /** Chosen on the alert banner: the map eases to it, at least to zoom 5, unless something is followed. */
  private showOnMap(id: string, closer: boolean): void {
    const hazard = this.list.find((one) => one.id === id) ?? null;
    if (!this.on || !hazard || this.fleet.following) return;
    const nearer = closer && this.map.getZoom() < ALERT_ZOOM_AT_LEAST;
    if (!nearer && inBox(hazard.lat, hazard.lon, viewBox(this.map)) && nearSide(this.map)(hazard.lon, hazard.lat)) return;
    this.map.easeTo({ center: [hazard.lon, hazard.lat], duration: EASE_MS, ...(nearer ? { zoom: ALERT_ZOOM_AT_LEAST } : {}) });
  }

  // The warnings' outlines, in the map's style.

  private setAreas(): void {
    const features: GeoJSON.Feature[] = [];
    for (const hazard of this.list) {
      if (!hazard.area) continue;
      for (const ring of hazard.area) {
        features.push({
          type: "Feature", properties: { id: hazard.id, severity: hazard.severity },
          geometry: { type: "Polygon", coordinates: [ring] },
        });
      }
    }
    if (features.length === 0 && this.areaData.features.length === 0) return;
    this.areaData = { type: "FeatureCollection", features };
    this.syncAreas();
  }

  private static fillLayer(): LayerSpecification {
    return {
      id: AREA_FILL, type: "fill", source: AREA_SOURCE,
      paint: {
        "fill-color": ["match", ["get", "severity"], 3, AREA_COLOURS[3]!, 2, AREA_COLOURS[2]!, AREA_COLOURS[1]!] as never,
        "fill-opacity": AREA_FILL_OPACITY,
      },
    } as LayerSpecification;
  }

  private static lineLayer(): LayerSpecification {
    return {
      id: AREA_LINE, type: "line", source: AREA_SOURCE,
      layout: { "line-join": "round" },
      paint: {
        "line-color": ["match", ["get", "severity"], 3, AREA_COLOURS[3]!, 2, AREA_COLOURS[2]!, AREA_COLOURS[1]!] as never,
        "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 8, 1.6] as never,
        "line-opacity": 0.95,
      },
    } as LayerSpecification;
  }

  /** Every style the map builds: with the outlines, while the layer is on and there are some. */
  private addTo(style: StyleSpecification): StyleSpecification {
    const wanted = this.on && this.areaData.features.length > 0;
    this.sourceData = wanted ? this.areaData : null;
    if (!wanted) return style;
    const layers = [...style.layers];
    const before = hazardAreasBefore(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    layers.splice(at, 0, Hazards.fillLayer(), Hazards.lineLayer());
    return { ...style, sources: { ...style.sources, [AREA_SOURCE]: { type: "geojson", data: this.areaData } }, layers };
  }

  /** Brings the map's own style in line with what should be drawn. */
  private syncAreas(): void {
    const { map } = this;
    try {
      const wanted = this.on && this.areaData.features.length > 0;
      if (!wanted) {
        if (map.getLayer(AREA_LINE)) map.removeLayer(AREA_LINE);
        if (map.getLayer(AREA_FILL)) map.removeLayer(AREA_FILL);
        if (map.getSource(AREA_SOURCE)) map.removeSource(AREA_SOURCE);
        this.sourceData = null;
        return;
      }
      const source = map.getSource(AREA_SOURCE) as GeoJSONSource | undefined;
      if (!source) map.addSource(AREA_SOURCE, { type: "geojson", data: this.areaData });
      else if (this.sourceData !== this.areaData) void source.setData(this.areaData);
      this.sourceData = this.areaData;
      if (!map.getLayer(AREA_FILL) || !map.getLayer(AREA_LINE)) {
        if (map.getLayer(AREA_LINE)) map.removeLayer(AREA_LINE);
        if (map.getLayer(AREA_FILL)) map.removeLayer(AREA_FILL);
        const ids = map.getLayersOrder();
        const before = hazardAreasBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
        map.addLayer(Hazards.fillLayer(), before);
        map.addLayer(Hazards.lineLayer(), before);
      }
    } catch {
      // The style is still loading: once it has, try again (the next style carries ours anyway).
      if (this.waiting) return;
      this.waiting = true;
      void this.map.once("styledata", () => {
        this.waiting = false;
        this.syncAreas();
      });
    }
  }
}
