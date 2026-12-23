// Hazards and news close together: groups (docs/ARCHITECTURE.md). Where a
// hazard's symbol, a news circle or a sinking marker would lie on another
// too closely to tell them apart (an earthquake and the news of it sit on the
// same spot), they are drawn as ONE group marker: the symbol of the most
// serious of them, with a badge counting every item it holds, exactly as the
// cameras' groups are (cameras.ts). Pointing at it or clicking it opens the
// ring menu (ui/markergroups.ts) through "marker:group"; picking there does
// what a click on that symbol, circle or marker alone does.
//
// Only what the layers really show takes part: each layer hands over its own
// symbols after its own filter, topics and zoom rule (hazards.ts, news.ts),
// and leaves out those a group stands for. On the globe only what lies on the
// side of the ball facing the viewer is gathered, measured on the screen.
//
// What it costs: the groups are worked out again only when a layer's list
// changes or the map has come to rest at another zoom (on the globe: after
// every turn of the ball), never per frame; per frame there are only a few
// comparisons. "At rest" is still for SETTLE_MS: the camera following a ship
// and Spin move the map by small jumps, each a whole move of its own, and
// while they keep on the groups are worked out at most once a RESTLESS_MS
// (FLUNG_CHOOSE_MS while the globe turns fast just after a fling).
// The group markers are a handful of small layers whose data changes only
// when the groups do; an unread circle or sinking marker in a group has its
// ring drawn round the group's marker, as news.ts draws it.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import {
  BADGE_FILL, BADGE_INK, BADGE_OFFSET, BADGE_RIM, BADGE_SIZES, BADGE_TEXT_SIZE, badgeText, GROUP_HOVER_MS, GROUP_PIXELS,
  RING_DRIFT_PIXELS, worldPoint,
} from "./camgrouplogic";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { hazardSymbolLayers } from "./hazards";
import type { HazardSymbolOf } from "./hazards";
import { drawnProjection, nearSide, viewBox } from "./map";
import { groupMarkers, markerEntry, markerGroupPulse, markerKey, sameMarkerGroups } from "./markergrouplogic";
import type { MarkerGroup, MarkerGroupView, MarkerItem } from "./markergrouplogic";
import { newsDotLayers, newsRingColour, newsRingLayer, ringsOnLight, sinkDiscLayers, sinkRingLayer } from "./news";
import type { NewsDotOf } from "./news";
import { RINGS_AT_MOST, SINK_RINGS_AT_MOST } from "./newslogic";
import { NEWS_CHOSEN_RIM } from "./palette";
import type { Ink } from "./palette";
import type { HazardKind, NewsSymbol } from "./protocol";
import { mapScale } from "./scale";
import { spinningFast } from "./spin";
import { FLUNG_CHOOSE_MS } from "./spinlogic";

/** The unseen disc round a group's marker that the pointer finds. */
const HALO_RADIUS = 13;
/** The ring round a group that holds the hazard or news item open in the panel. */
const CHOSEN_RADIUS = 15;
/** The badge's disc and its rim, as shares of the badge's size (the cameras' badge is drawn the same). */
const BADGE_DISC_SHARE = 26 / 64;
const BADGE_RIM_SHARE = 31.5 / 64;
/** The map is at rest once it has not moved for this long (as the news and the hazards judge it)... */
const SETTLE_MS = 150;
/** ... and, moved by small jumps that never rest (Spin, the camera following a ship), the groups are worked out at most this often. */
const RESTLESS_MS = 1000;

/** What hazards.ts and news.ts need of the groups: to hand over what they show, and to know what a group stands for. */
export interface MarkerGrouping {
  /** A layer's markers: the same array until they change (asked whenever the groups are looked at). */
  provide(source: () => readonly MarkerItem[]): void;
  /** The keys of every marker a group marker stands for (the same set until the groups change). */
  hidden(): ReadonlySet<string>;
  /** The key of the group marker drawn for a marker, or null where it is drawn itself. */
  groupOf(key: string): string | null;
}

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_ITEMS: readonly MarkerItem[] = [];
const at = (group: MarkerGroup): [number, number] => [group.head.lon, group.head.lat];

const HAZARD_HEAD: HazardSymbolOf<MarkerGroup> = {
  position: at, kind: (group) => group.head.symbol as HazardKind, severity: (group) => group.head.severity,
  tone: (group) => group.head.tone ?? null,
};
/** A news circle drawn for a group is at full strength while any circle of the group has an unread item. */
const NEWS_HEAD: NewsDotOf<MarkerGroup> = {
  position: at, severity: (group) => group.head.severity, symbol: (group) => group.head.symbol as NewsSymbol,
  read: (group) => !group.items.some((item) => item.kind === "news" && item.unread),
};
const badgeSize = (group: MarkerGroup): number => BADGE_SIZES[badgeText(group.count).length] ?? BADGE_SIZES[3]!;
/** The ring of a group holding an unread circle: in the colour of that circle's severity (worked out only when the groups change). */
const pulseSeverity = (group: MarkerGroup): number => markerGroupPulse(group)?.severity ?? 1;
const RING_ON_DARK = (group: MarkerGroup): [number, number, number, number] => newsRingColour(pulseSeverity(group), false);
const RING_ON_LIGHT = (group: MarkerGroup): [number, number, number, number] => newsRingColour(pulseSeverity(group), true);
const NO_GROUPS: readonly MarkerGroup[] = [];

export class MarkerGroups implements Underlay, MarkerGrouping {
  private readonly sources: (() => readonly MarkerItem[])[] = [];
  /** What each source last gave. */
  private readonly given: (readonly MarkerItem[])[] = [];
  private groupList: MarkerGroup[] = [];
  /** The groups of more than one marker: those drawn here. */
  private multi: MarkerGroup[] = [];
  private hazardHeads: MarkerGroup[] = [];
  private newsHeads: MarkerGroup[] = [];
  private sinkHeads: MarkerGroup[] = [];
  /** The groups holding an unread circle or sinking marker, whose rings pulse (at most as many as news.ts lets pulse), and all of them for the still rings. */
  private newsPulsing: readonly MarkerGroup[] = NO_GROUPS;
  private newsStill: readonly MarkerGroup[] = NO_GROUPS;
  private sinkPulsing: readonly MarkerGroup[] = NO_GROUPS;
  private sinkStill: readonly MarkerGroup[] = NO_GROUPS;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private hiddenKeys: ReadonlySet<string> = NO_KEYS;
  /** The group of every marker in a group of more than one, and of every item ("news|<id>" for each item of a circle). */
  private readonly groupOfMarker = new Map<string, MarkerGroup>();
  private readonly groupOfItem = new Map<string, MarkerGroup>();
  /** Every group by its key (a marker alone too). */
  private readonly groupOfKey = new Map<string, MarkerGroup>();
  /** What the groups were last worked out for. */
  private groupedZoom = NaN;
  private groupedScale = NaN;
  private groupedProjection = "";
  /** When the map last moved (performance.now()), whether it has moved since the groups were last worked out at rest, and when that was. */
  private movedAt = 0;
  private turned = false;
  private groupedAt = -Infinity;
  private groupingTook = 0;
  private groupings = 0;
  private refreshing = false;
  /** Whether the keyboard stops were last told about any group ("marker:groups"). */
  private groupsTold = false;
  /** The group under the pointer, by its key, and the timer that opens its ring once the pointer has rested on it. */
  private hoveredGroup: string | null = null;
  private groupTimer: number | undefined;
  /** The group whose ring menu is open, as it was told. */
  private openGroup: MarkerGroupView | null = null;
  /** Where the badge sits, up and to the right of the marker: for its number (screen pixels, down is +y) and for its discs (drawn with up as +y). */
  private badgeOffset: [number, number] = [0, 0];
  private discOffset: [number, number] = [0, 0];
  /** The groups holding the hazard and the news item open in the panel (the same array while they stay). */
  private chosenRow: readonly MarkerGroup[] = NO_GROUPS;

  constructor(private readonly map: MapLibreMap) {
    // At rest: the groups of another zoom, and where they are now for the keyboard.
    bus.on("view", () => {
      this.refresh();
      this.announceGroups();
    });
    bus.on("hazard:select", () => this.announceGroups());
    bus.on("news:select", () => this.announceGroups());
    bus.on("marker:group", (group) => { this.openGroup = group; });
    // A real move takes the keyboard stops away (an empty list). A jump of the camera following a
    // ship, or of Spin, is a move of its own too, many a second: the stops then stay, and the
    // "view" news, a few times a second, says where they are now.
    map.on("movestart", () => { if (this.map.isMoving()) this.announceGroups(); });
    map.on("move", (event: { originalEvent?: unknown }) => {
      this.movedAt = performance.now();
      this.turned = true;
      if (this.hoveredGroup) this.hover(null, 0, 0);
      this.closeRingIfMoved(event.originalEvent !== undefined);
    });
  }

  // What hazards.ts and news.ts ask for (see MarkerGrouping).

  provide(source: () => readonly MarkerItem[]): void {
    this.sources.push(source);
    this.given.push(NO_ITEMS);
  }

  hidden(): ReadonlySet<string> {
    this.refresh();
    return this.hiddenKeys;
  }

  groupOf(key: string): string | null {
    return this.groupOfMarker.get(key)?.key ?? null;
  }

  // What fleet.ts asks for (see Underlay).

  layers(_zoom: number, scale: number, ink: Ink): Layer[] {
    this.refresh();
    if (this.multi.length === 0) return [];
    // The same array while the scale stays: deck.gl then has nothing to compare.
    if (this.badgeOffset[0] !== BADGE_OFFSET * scale) {
      this.badgeOffset = [BADGE_OFFSET * scale, -BADGE_OFFSET * scale];
      this.discOffset = [BADGE_OFFSET * scale, BADGE_OFFSET * scale];
    }
    const offset = this.badgeOffset;
    const layers: Layer[] = [
      // What the pointer finds: drawn with no colour at all, underneath everything.
      new ScatterplotLayer<MarkerGroup>({
        id: "marker-group-halo", data: this.multi, getPosition: at, radiusUnits: "pixels", billboard: true,
        getRadius: HALO_RADIUS * scale, getFillColor: [0, 0, 0, 0], stroked: false, pickable: true,
      }),
    ];
    // An unread circle or sinking marker in the group: its ring, round the group's marker, as news.ts draws it.
    const still = this.calm.matches;
    const onLight = ringsOnLight(ink);
    const newsRings = still ? this.newsStill : this.newsPulsing;
    const sinkRings = still ? this.sinkStill : this.sinkPulsing;
    if (newsRings.length) layers.push(newsRingLayer("marker-group-rings", newsRings, scale, onLight, still, at, onLight ? RING_ON_LIGHT : RING_ON_DARK));
    if (sinkRings.length) layers.push(sinkRingLayer("marker-group-sink-rings", sinkRings, scale, onLight, still, at));
    // The most serious of each group, drawn as its own layer draws it.
    if (this.hazardHeads.length) layers.push(...hazardSymbolLayers("marker-group-hazard", this.hazardHeads, scale, HAZARD_HEAD, false));
    if (this.sinkHeads.length) layers.push(...sinkDiscLayers("marker-group-sink", this.sinkHeads, scale, at, false));
    if (this.newsHeads.length) layers.push(...newsDotLayers("marker-group-news", this.newsHeads, scale, NEWS_HEAD, false));
    // The badge: a dark disc with a light rim, and the number of items, as on a camera group. A disc's
    // offset counts up as +y, the number's counts down as +y: both land on the same spot.
    const badge = {
      data: this.multi, getPosition: at, radiusUnits: "pixels" as const, billboard: true, getPixelOffset: this.discOffset,
      stroked: false, updateTriggers: { getRadius: scale },
    };
    layers.push(
      new ScatterplotLayer<MarkerGroup>({ ...badge, id: "marker-group-badge-rim", getFillColor: BADGE_RIM,
        getRadius: (group) => badgeSize(group) * BADGE_RIM_SHARE * scale }),
      new ScatterplotLayer<MarkerGroup>({ ...badge, id: "marker-group-badge", getFillColor: BADGE_FILL, pickable: true,
        getRadius: (group) => badgeSize(group) * BADGE_DISC_SHARE * scale }),
      new TextLayer<MarkerGroup>({
        id: "marker-group-count", data: this.multi,
        getPosition: at,
        getText: (group) => badgeText(group.count),
        getSize: BADGE_TEXT_SIZE * scale,
        getPixelOffset: offset,
        getColor: BADGE_INK,
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        // A font of this machine: nothing is fetched.
        fontFamily: '"Segoe UI", system-ui, sans-serif',
        fontWeight: 700,
        characterSet: "0123456789+",
      }),
    );
    return layers;
  }

  /** A group holding the hazard or the news item open in the panel gets the white ring, above the ships and planes (both, if each is in another). */
  above(_zoom: number, scale: number): Layer[] {
    const chosen = this.chosenGroups();
    if (chosen.length === 0) return [];
    return [new ScatterplotLayer<MarkerGroup>({
      id: "marker-group-chosen", data: chosen, getPosition: at, radiusUnits: "pixels", billboard: true,
      getRadius: CHOSEN_RADIUS * scale, filled: false, stroked: true, lineWidthUnits: "pixels", getLineWidth: 2,
      getLineColor: NEWS_CHOSEN_RIM,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === "marker-group-halo" || layerId === "marker-group-badge";
  }

  hover(info: PickingInfo | null, _pageX: number, _pageY: number): void {
    // (As the groups are now: what was drawn the frame before may just have been made anew.)
    const picked = info?.object as MarkerGroup | undefined;
    const group = picked ? this.groupOfKey.get(picked.key) : undefined;
    if (group && group.items.length > 1) {
      // A group: its ring menu, and no card.
      this.map.getCanvas().style.cursor = "pointer";
      if (this.hoveredGroup === group.key) return;
      this.hoveredGroup = group.key;
      bus.emit("group:hover", { kind: "marker", key: group.key });
      clearTimeout(this.groupTimer);
      this.groupTimer = undefined;
      if (this.openGroup?.key === group.key) return;
      const key = group.key;
      this.groupTimer = window.setTimeout(() => {
        this.groupTimer = undefined;
        const now = this.groupOfKey.get(key);
        if (now && now.items.length > 1 && this.hoveredGroup === key && this.openGroup?.key !== key && !this.map.isMoving()) {
          bus.emit("marker:group", { ...this.groupView(now), via: "hover" });
        }
      }, GROUP_HOVER_MS);
      return;
    }
    // (Leaving a group leaves its ring menu to itself: the pointer may be on its way to it.)
    clearTimeout(this.groupTimer);
    this.groupTimer = undefined;
    if (this.hoveredGroup === null) return;
    this.hoveredGroup = null;
    this.map.getCanvas().style.cursor = "";
    bus.emit("group:hover", { kind: "marker", key: null });
  }

  /** A group of hazards and news (its ring menu opens on a click): no right-click menu in stage R1 (fleet.ts, Underlay). */
  group(info: PickingInfo): boolean {
    const picked = info.object as MarkerGroup | undefined;
    return (picked ? this.groupOfKey.get(picked.key)?.items.length ?? 0 : 0) > 1;
  }

  click(info: PickingInfo): void {
    const picked = info.object as MarkerGroup | undefined;
    const group = picked ? this.groupOfKey.get(picked.key) : undefined;
    // A group is no single hazard or news item: the click opens its ring menu (a tap, too).
    if (group && group.items.length > 1) bus.emit("marker:group", { ...this.groupView(group), via: "click" });
  }

  // For tests and the console (window.__maats.markerGroups).

  /**
   * Every marker as drawn right now: one per group (a marker alone is a group
   * of one), with its markers' keys, every item, the kinds, where it is on
   * the page, and the ring its marker carries for an unread item ("news",
   * "sinking"; null: none, or a marker alone, whose own layer draws it).
   */
  groups(): {
    key: string; keys: string[]; ids: string[]; kinds: string[]; count: number; lat: number; lon: number; x: number; y: number;
    ring: "news" | "sinking" | null;
  }[] {
    this.refresh();
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.groupList.map((group) => {
      const [x, y] = this.pageAt(group, corner);
      const pulse = group.items.length > 1 ? markerGroupPulse(group) : null;
      return {
        key: group.key, keys: group.items.map((item) => item.key), ids: group.items.flatMap((item) => item.ids),
        kinds: group.items.map((item) => item.kind), count: group.count, lat: group.head.lat, lon: group.head.lon, x, y,
        ring: pulse ? (pulse.kind === "sinking" ? "sinking" : "news") : null,
      };
    });
  }

  /** How long the last gathering into groups took, in milliseconds. */
  groupingMs(): number {
    return this.groupingTook;
  }

  /** How many times the markers have been gathered into groups since the page opened. */
  groupingCount(): number {
    return this.groupings;
  }

  // Inside.

  /**
   * Asks each layer for what it shows, and gathers it into groups again when
   * that changed, or when the map rests at another zoom or scale (on the
   * globe: after every move, the ball having turned). At rest: no move for
   * SETTLE_MS, or, while small jumps keep the map from ever resting (Spin,
   * the camera following a ship), RESTLESS_MS since the last time. While the
   * map moves, a list that changed is gathered at the zoom of the last rest,
   * so that no group splits halfway through a zoom. Otherwise nothing: a few
   * comparisons.
   */
  private refresh(): void {
    // (A layer asked for its list may ask for the groups: it then gets them as they are.)
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      let changed = false;
      for (let index = 0; index < this.sources.length; index++) {
        const list = this.sources[index]!();
        if (list !== this.given[index]) {
          this.given[index] = list;
          changed = true;
        }
      }
      const moving = this.map.isMoving();
      const scale = mapScale();
      const projection = drawnProjection(this.map);
      const now = performance.now();
      const restless = spinningFast() ? FLUNG_CHOOSE_MS : RESTLESS_MS;
      const resting = !moving && (now - this.movedAt >= SETTLE_MS || now - this.groupedAt >= restless);
      const rested = resting && (this.map.getZoom() !== this.groupedZoom || scale !== this.groupedScale
        || projection !== this.groupedProjection || (projection === "globe" && this.turned));
      if (changed || rested) this.regroup(moving, scale, projection, now);
    } finally {
      this.refreshing = false;
    }
  }

  private regroup(moving: boolean, scale: number, projection: string, now: number): void {
    const globe = projection === "globe";
    const zoom = moving && !globe && Number.isFinite(this.groupedZoom) ? this.groupedZoom : this.map.getZoom();
    this.groupedZoom = zoom;
    this.groupedScale = scale;
    this.groupedProjection = projection;
    if (!moving) {
      this.groupedAt = now;
      this.turned = false;
    }
    this.groupings++;
    const started = performance.now();
    let all: MarkerItem[] = [];
    for (const list of this.given) if (list.length) all = all.length ? all.concat(list) : [...list];
    let groups: MarkerGroup[];
    if (all.length === 0) groups = [];
    else if (globe) {
      // On the ball: what faces the viewer only, measured on the screen as it is now.
      const near = nearSide(this.map);
      const facing = all.filter((item) => near(item.lon, item.lat));
      const points = new Map<MarkerItem, [number, number]>();
      for (const item of facing) {
        const point = this.map.project([item.lon, item.lat]);
        points.set(item, [point.x, point.y]);
      }
      groups = groupMarkers(facing, (item) => points.get(item)!, GROUP_PIXELS * scale);
    } else {
      groups = groupMarkers(all, (item) => worldPoint(item.lat, item.lon, zoom), GROUP_PIXELS * scale, 512 * 2 ** zoom);
    }
    const same = sameMarkerGroups(groups, this.groupList);
    this.groupingTook = performance.now() - started;
    if (same) return;
    this.groupList = groups;
    this.multi = groups.filter((group) => group.items.length > 1);
    this.hazardHeads = this.multi.filter((group) => group.head.kind === "hazard");
    this.sinkHeads = this.multi.filter((group) => group.head.kind === "sinking");
    this.newsHeads = this.multi.filter((group) => group.head.kind === "news");
    // The rings of the unread: the worst on top (drawn last), as news.ts draws its own.
    const pulsing = this.multi.filter((group) => markerGroupPulse(group) !== null);
    const sinks = pulsing.filter((group) => markerGroupPulse(group)!.kind === "sinking");
    const circles = pulsing.filter((group) => markerGroupPulse(group)!.kind === "news");
    this.newsStill = circles.length ? [...circles].reverse() : NO_GROUPS;
    this.newsPulsing = circles.length ? circles.slice(0, RINGS_AT_MOST).reverse() : NO_GROUPS;
    this.sinkStill = sinks.length ? [...sinks].reverse() : NO_GROUPS;
    this.sinkPulsing = sinks.length ? sinks.slice(0, SINK_RINGS_AT_MOST).reverse() : NO_GROUPS;
    this.groupOfKey.clear();
    this.groupOfMarker.clear();
    this.groupOfItem.clear();
    const hidden = new Set<string>();
    for (const group of groups) this.groupOfKey.set(group.key, group);
    for (const group of this.multi) {
      for (const item of group.items) {
        hidden.add(item.key);
        this.groupOfMarker.set(item.key, group);
        for (const id of item.ids) this.groupOfItem.set(markerKey(item.kind, id), group);
      }
    }
    // The same set while it holds the same markers: the layers then have nothing to work out anew.
    if (hidden.size !== this.hiddenKeys.size || [...hidden].some((key) => !this.hiddenKeys.has(key))) {
      this.hiddenKeys = hidden.size ? hidden : NO_KEYS;
    }
    // The group under the pointer may be gone.
    if (this.hoveredGroup && (this.groupOfKey.get(this.hoveredGroup)?.items.length ?? 0) < 2) this.hover(null, 0, 0);
    // A ring menu open on a group that is no longer the same closes.
    if (this.openGroup) {
      const group = this.groupOfKey.get(this.openGroup.key);
      const open = this.openGroup.items;
      const still = group && group.items.length === open.length && group.items.every((item, index) => {
        const was = open[index]!;
        return item.key === was.key && item.ids.length === was.count && item.title === was.title
          && item.ids.every((id, k) => k === 0 || was.mates[k - 1] === id);
      });
      if (!still) bus.emit("marker:group", null);
    }
    if (!moving) this.announceGroups();
  }

  /**
   * The groups of more than one holding the hazard open on its card and the
   * news item open in the panel: both may be open at once, each in its own
   * group (or one group holding both). Asked every frame: the same array
   * while they stay.
   */
  private chosenGroups(): readonly MarkerGroup[] {
    const hazard = bus.latest("hazard:select")?.id;
    const fromHazard = hazard === undefined ? undefined : this.groupOfItem.get(markerKey("hazard", hazard));
    const news = bus.latest("news:select")?.id;
    const fromNews = news === undefined ? undefined
      : this.groupOfItem.get(markerKey("news", news)) ?? this.groupOfItem.get(markerKey("sinking", news));
    const first = fromHazard ?? fromNews;
    const second = fromHazard && fromNews !== fromHazard ? fromNews : undefined;
    const row = this.chosenRow;
    const wanted = (first ? 1 : 0) + (second ? 1 : 0);
    if (row.length !== wanted || row[0] !== first || row[1] !== second) {
      this.chosenRow = first ? (second ? [first, second] : [first]) : NO_GROUPS;
    }
    return this.chosenRow;
  }

  /** Where a group's marker is on the page (on the flat map, the world copy nearest the middle of the view); `corner`: the map's box, if known. */
  private pageAt(group: MarkerGroup, corner = this.map.getContainer().getBoundingClientRect()): [number, number] {
    const { lon, lat } = group.head;
    const middle = this.map.getCenter().lng;
    const shown = drawnProjection(this.map) === "globe" ? lon : lon + 360 * Math.round((middle - lon) / 360);
    const point = this.map.project([shown, lat]);
    return [corner.left + window.scrollX + point.x, corner.top + window.scrollY + point.y];
  }

  /** What the interface is told about a group: where its marker is on the page, and its markers in ring order. */
  private groupView(group: MarkerGroup, corner?: DOMRect): MarkerGroupView {
    const [x, y] = this.pageAt(group, corner);
    return { key: group.key, x, y, count: group.count, chosen: this.chosenGroups().includes(group), items: group.items.map(markerEntry) };
  }

  /**
   * The groups in view and facing the viewer, for their keyboard stops: only
   * while the map rests (an empty list the moment it moves), and only when there is something new to say.
   */
  private announceGroups(): void {
    const groups: MarkerGroupView[] = [];
    if (!this.map.isMoving() && this.multi.length) {
      const box = viewBox(this.map);
      const near = nearSide(this.map);
      const corner = this.map.getContainer().getBoundingClientRect();
      for (const group of this.multi) {
        if (inBox(group.head.lat, group.head.lon, box) && near(group.head.lon, group.head.lat)) groups.push(this.groupView(group, corner));
      }
    }
    if (groups.length === 0 && !this.groupsTold) return;
    this.groupsTold = groups.length > 0;
    bus.emit("marker:groups", { groups });
  }

  /**
   * The ring menu closes when the map is moved by hand, or when its marker has
   * moved away from under it (the map following a ship).
   */
  private closeRingIfMoved(byHand: boolean): void {
    const open = this.openGroup;
    if (!open) return;
    const group = this.groupOfKey.get(open.key);
    let moved = byHand || !group;
    if (!moved && group) {
      const [x, y] = this.pageAt(group);
      moved = Math.hypot(x - open.x, y - open.y) > RING_DRIFT_PIXELS;
    }
    if (moved) bus.emit("marker:group", null);
  }
}

