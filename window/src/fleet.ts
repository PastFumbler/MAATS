// The fleet on the map: takes reports in, moves every object each frame,
// draws them with deck.gl over the MapLibre map, and answers hover and click.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { engineNow } from "./clock";
import { pointerMeans } from "./countrylogic";
import { compileFilter, passes } from "./filterlogic";
import type { Judge } from "./filterlogic";
import { compilePlaneFilter, passesPlane } from "./planefilterlogic";
import type { PlaneJudge } from "./planefilterlogic";
import { centerShows, dblclickZoom, isHandKey, objectName, stoppedOnTheWay } from "./followlogic";
import type { PickTarget } from "./menulogic";
import { labelBox, labelLayer, LABELS_FROM_ZOOM, selectionWarmUpLayers, StoreLayers, uncrowded, warmUpLayers } from "./layers";
import type { NameBox } from "./layers";
import type { LabelRow } from "./layers";
import { drawnProjection, mapTone, nearSide, viewBox } from "./map";
import type { Tone } from "./map";
import type { FleetSink } from "./net";
import { INK_ON_DARK, INK_ON_LIGHT } from "./palette";
import type { Ink } from "./palette";
import { ALTITUDE_BANDS, I, KIND_PLANE, KIND_SHIP, PLANE_KINDS } from "./protocol";
import type { AltitudeBand, Item, Layers, PlaneFilter, PlaneKind, ShipFilter } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer, Selection } from "./selection";
import type { PlaneShape } from "./planeshapelogic";
import { drawShapes, SHAPE_MAPPING } from "./shapes";
import { FleetStore } from "./store";

/** How close the pointer must be to an object to count as on it, in pixels. */
/** The ink over each kind of map (the tone map.ts puts on the map). */
const INKS: Record<Tone, Ink> = { dark: INK_ON_DARK, light: INK_ON_LIGHT };
const PICK_RADIUS_PIXELS = 5;
const COUNTS_EVERY_MS = 1000;
const LABELS_EVERY_MS = 500;
const HOVER_CHECK_EVERY_MS = 200;
/** At most this many objects of each kind are considered for a name label, and this many labels drawn. */
const LABEL_CANDIDATES_PER_KIND = 600;
const LABELS_AT_MOST = 300;
/**
 * Arrivals and departures are news only when they come in ones and twos. A
 * larger batch is a layer filling or emptying, or a feed catching up.
 */
const NEWS_BATCH_AT_MOST = 3;
/**
 * The real feeds only know the area in view (and a margin round it), so what
 * comes and goes at the edge of what the feeds cover is no news: an arrival or
 * a departure counts only inside the view, and not for a while after the user
 * moved the map, when the new area is still filling in.
 */
const NEWS_QUIET_AFTER_MOVE_MS = 15000;
/**
 * Nor for a while after a layer was switched on, or after many objects came
 * or went at once: that is the picture filling in (a wide view is swept over
 * half a minute, a few planes at a time at its thin edges), not news.
 */
const NEWS_QUIET_AFTER_FILL_MS = 20000;
/** The programs for the trail and the ring are prepared this long after the map has drawn itself. */
const SELECTION_WARM_UP_AFTER_MS = 400;
const HOVER_RING_PIXELS = 9;
/** A ship or plane chosen in the search box is shown at least this close in, after a flight this long. */
const GO_ZOOM_SHIP = 10;
const GO_ZOOM_PLANE = 8;
const GO_FLY_MS = 1500;
/** How long the map waits for a chosen object that is not in the picture yet. */
const GO_WAIT_MS = 3000;
/** The flight back to the tracked object ("Center on <name>"): short and calm. */
const BACK_FLY_MS = 1000;
/** A double-click's zoom while following, as long as MapLibre's own. */
const DBLCLICK_ZOOM_MS = 300;

/**
 * Something else drawn in the fleet's overlay, underneath the ships and
 * planes (the news circles, the cameras): where a ship lies over it, the
 * pointer means the ship.
 */
export interface Underlay {
  /** Its layers for this frame; none when it has nothing to show. */
  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[];
  /** What it wants drawn ABOVE the ships and planes (what the user chose); never pointed at. */
  above?(zoom: number, scale: number, ink: Ink, frame: number): Layer[];
  /**
   * True: above() is asked every frame, even when layers() gave nothing (a
   * layer that draws only above, such as the place on show). Otherwise
   * above() is asked only while layers() has something.
   */
  readonly aboveAlways?: boolean;
  /** True for the id of a layer of its own that can be pointed at. */
  owns(layerId: string): boolean;
  /** The pointer is over one of its objects (x, y in page pixels), or null: it has left. */
  hover(info: PickingInfo | null, pageX: number, pageY: number): void;
  click(info: PickingInfo): void;
  /**
   * True where the object picked is a group marker, whose click opens a ring menu (cameras.ts, markergroups.ts):
   * a right-click there opens no menu in stage R1 (menupick.ts).
   */
  group?(info: PickingInfo): boolean;
  /** The name of the object picked, for the right-click menu's title ("Camera: Harbour mouth"); null: none known. */
  titleOf?(info: PickingInfo): string | null;
  /** Names it has written on the map (canvas pixels, worked out now): the ships' and planes' names give way to them. */
  nameBoxes?(): NameBox[];
}

/**
 * What lies under everything the overlay draws: the countries (countries.ts).
 * It is told where the pointer is only when nothing of the overlay is under
 * it (no ship, plane, news circle, camera, hazard, race, port or airport
 * within the picking radius), so that all of those always win.
 */
export interface Ground {
  /** The pointer is over bare map at (x, y), map pixels. */
  hover(x: number, y: number): void;
  /** The pointer is over something else, or has left the map. */
  leave(): void;
  /** A click on bare map at (x, y); `double`: the second click of a double-click (which zooms). */
  click(x: number, y: number, double: boolean): void;
  /** A click on something else (a ship, a plane, anything drawn): a click on bare map still waiting is forgotten. */
  cancel(): void;
}

/** One ground made of several (the countries and the weather under the pointer): each is told everything. */
export function groundsOf(...grounds: Ground[]): Ground {
  return {
    hover: (x, y) => { for (const ground of grounds) ground.hover(x, y); },
    leave: () => { for (const ground of grounds) ground.leave(); },
    click: (x, y, double) => { for (const ground of grounds) ground.click(x, y, double); },
    cancel: () => { for (const ground of grounds) ground.cancel(); },
  };
}

export class Fleet implements FleetSink {
  private readonly ships = new FleetStore(KIND_SHIP);
  private readonly planes = new FleetStore(KIND_PLANE);
  private readonly stores = [this.ships, this.planes] as const;
  private readonly drawn: readonly StoreLayers[];
  private readonly warmUp: Layer[];
  /** Which store a picked deck.gl layer draws. */
  private readonly storeOfLayer = new Map<string, FleetStore>();
  private readonly overlay: MapLibreOverlay;
  private readonly selection = new Selection();
  /** What is drawn under the fleet, the lowest first. */
  private readonly underlays: Underlay[] = [];
  /** What lies under all of it (the countries), told of the pointer only where nothing else is. */
  private ground: Ground | null = null;
  /**
   * Whether the Moon, drawn over the overlay, is what the pointer is on at a point of the map (moon.ts): no card
   * for a ship, a plane, a news circle or a country under it ("Looking at the Moon").
   */
  private cover: ((x: number, y: number) => boolean) | null = null;

  /** Layers the user has on; reports of a kind that is off are dropped. */
  private enabled: Pick<Layers, "ships" | "planes"> = { ships: true, planes: true };
  private hovered: string | null = null;
  /** Where the pointer was when it last moved, in map pixels and in page pixels. */
  private pointer = { x: 0, y: 0, pageX: 0, pageY: 0 };
  private hoverCheckedAt = 0;
  private userZooming = false;
  /** Goes up with every ease of the map's own buttons (ease()): only the newest one's end lets the camera follow again. */
  private easeTurn = 0;
  private frame = 0;
  private lastFrameAt = 0;
  private countsAt = 0;
  private labels: LabelRow[] = [];
  private labelsAt = 0;
  private labelsSlots = -1;
  private showing = false;
  /** When the user last moved the map by hand (not the camera following something). */
  private userMovedAt = -Infinity;
  /** Until when arrivals and departures are no news, because the picture is still filling in. */
  private newsQuietUntil = -Infinity;
  /** Goes up with every "search:go": a flight overtaken by a newer choice selects nothing. */
  private goTurn = 0;
  /** A flight from the search box is under way. */
  private goFlying = false;
  /**
   * Tracking and looking around (docs/ARCHITECTURE.md): the zoom the map had
   * when a hand move let go, for the way back; a turn that goes up with every
   * flight back and everything that stops one; whether the map is flying back.
   */
  private backZoom: number | null = null;
  private backTurn = 0;
  private flyingBack = false;
  /** Goes up with every hand move that slides or turns the map: one during a flight from the search box is kept. */
  private handMoves = 0;
  /** Wheel and pinch zoom round the middle of the map: true while following (switched when it changes). */
  private zoomRoundMiddle = false;
  /** What the button "Center on <name>" was last told ("fleet:camera"). */
  private offer: { id: string; name: string | null } | null = null;
  /** The ships' and planes' own layers, for a second pick when the pointer is on something drawn under them. */
  private readonly fleetLayerIds: string[];
  /**
   * The ship filter in force, made ready for judging (docs/ARCHITECTURE.md,
   * "Ship filters"). A ship is judged when a report of it arrives, and the
   * whole fleet once when the filter changes; a frame never judges anything.
   */
  private judge: Judge = compileFilter({});
  /** The plane filter in force, made ready for judging ("Plane filters"): judged the same way. */
  private planeJudge: PlaneJudge = compilePlaneFilter({});
  /** The filter panel is open: the values of the ships and planes held are counted for it. */
  private filterPanelOpen = false;
  /** What the panel was last told about: the store's facts version and the number shown. */
  private filterCountsVersion = -1;
  private filterCountsShown = -1;
  private planeCountsVersion = -1;
  private planeCountsShown = -1;
  /** How long the last change of the ship (plane) filter took on this side, in milliseconds (for tests). */
  private filterChangeMs = 0;
  private planeFilterChangeMs = 0;
  /** The picture every shape is drawn from (shapes.ts), as a data: address. */
  private readonly shapesUrl: string;

  constructor(private readonly map: MapLibreMap) {
    const shapes = drawShapes();
    this.shapesUrl = shapes;
    this.drawn = [new StoreLayers(this.ships, "ships", shapes),
      new StoreLayers(this.planes, "planes", shapes)];
    this.stores.forEach((store, index) => {
      this.storeOfLayer.set(this.drawn[index]!.dotsId, store);
      this.storeOfLayer.set(this.drawn[index]!.shapesId, store);
    });
    this.fleetLayerIds = [...this.storeOfLayer.keys()];

    this.warmUp = warmUpLayers(shapes);
    this.overlay = new MapLibreOverlay({
      interleaved: false,
      layers: this.warmUp,
      pickingRadius: PICK_RADIUS_PIXELS,
      // deck.gl's canvas lies over the map's and takes no keys: a second,
      // invisible stop for the Tab key would only lose the keyboard user.
      onLoad: () => {
        for (const canvas of map.getContainer().querySelectorAll("canvas")) {
          if (canvas !== map.getCanvas()) canvas.tabIndex = -1;
        }
      },
      onHover: (info) => this.onHover(this.fleetFirst(info)),
      onClick: (clicked, event) => {
        const info = this.fleetFirst(clicked);
        const id = this.idOf(info);
        const owner = this.underlayOf(info);
        const means = pointerMeans({ fleet: id !== null, underlay: owner !== undefined, picked: Boolean(info.object) }, info.x, info.y);
        // (deck.gl hands MapLibre's double-click on as a click with a tap count of 2.)
        if (means === "ground") {
          this.ground?.click(info.x, info.y, (event as { tapCount?: number }).tapCount === 2);
          return;
        }
        // Anything else: a click on a country still waiting (for a double-click) is forgotten first.
        this.ground?.cancel();
        if (means === "fleet") bus.emit("fleet:select", { id: id! });
        else if (means === "underlay") owner!.click(info);
      },
    });
    map.addControl(this.overlay);

    bus.on("fleet:select", (selection) => this.select(selection?.id ?? null));
    bus.on("search:go", (go) => void this.goTo(go));
    bus.on("state", (state) => this.setEnabled(state.layers));
    bus.on("ship-filter:set", (filter) => this.setFilter(filter));
    bus.on("plane-filter:set", (filter) => this.setPlaneFilter(filter));
    bus.on("ship-filter:panel", ({ open }) => {
      this.filterPanelOpen = open;
      if (open) this.announceFilterCounts(true);
    });
    const filter = bus.latest("ship-filter:set");
    if (filter) this.judge = compileFilter(filter);
    const planeFilter = bus.latest("plane-filter:set");
    if (planeFilter) this.planeJudge = compilePlaneFilter(planeFilter);
    // A hand move that slides or turns the map lets go of the followed object; it
    // stays selected. A zoom does not. (docs/ARCHITECTURE.md, "Tracking and looking around".)
    const byHand = (event: { originalEvent?: unknown }): void => { if (event.originalEvent) this.handMoved(); };
    map.on("dragstart", byHand);
    map.on("rotatestart", byHand);
    map.on("pitchstart", byHand);
    map.on("boxzoomend", () => this.handMoved());
    // The arrow keys slide the map with a short animation of MapLibre's own, which
    // the following camera would stop at once: the camera lets go on the key itself.
    map.getCanvasContainer().addEventListener("keydown", (event) => { if (isHandKey(event)) this.handMoved(); });
    // While following, a double-click zooms round the middle (the object), not round the pointer.
    map.on("dblclick", (event) => {
      if (!this.selection.following) return;
      event.preventDefault();
      const zoom = dblclickZoom(map.getZoom(), event.originalEvent.shiftKey, map.getMinZoom(), map.getMaxZoom());
      // (At the map's limit there is no zoom, and so no "zoomend" to end the pause.)
      if (zoom === map.getZoom()) return;
      // Paused at once (not at the zoom's first frame): the camera's next step would stop the zoom.
      this.userZooming = true;
      // Once MapLibre is done with the event: it stops whatever moves when an event is handled.
      queueMicrotask(() => map.easeTo({ zoom, duration: DBLCLICK_ZOOM_MS }, { originalEvent: event.originalEvent }));
    });
    bus.on("fleet:center", ({ id }) => this.flyBack(id, this.backZoom));
    // The camera is left alone while the user zooms, or it would cut the zoom short.
    map.on("zoomstart", (event) => { if (event.originalEvent) this.userZooming = true; });
    map.on("zoomend", () => { this.userZooming = false; });
    map.on("move", (event) => { if (event.originalEvent) this.userMovedAt = performance.now(); });
    void map.once("idle", () => window.setTimeout(() => {
      this.warmUp.push(...selectionWarmUpLayers());
      // With nothing on the map no frame is drawn: draw this one.
      if (!this.showing) this.overlay.setProps({ layers: [...this.warmUp] });
    }, SELECTION_WARM_UP_AFTER_MS));

    requestAnimationFrame(this.step);
  }

  /**
   * Adds something drawn under the fleet (the news circles, the cameras).
   * What is added first lies lowest: where two lie under the pointer, the
   * one added later is meant.
   */
  addUnderlay(underlay: Underlay): void {
    this.underlays.push(underlay);
  }

  /** Sets what lies under everything (the countries): told of the pointer only where nothing else is under it. */
  setGround(ground: Ground): void {
    this.ground = ground;
  }

  /** Sets what lies over everything (the Moon in front, moon.ts): where it is under the pointer, nothing else is. */
  setCover(cover: (x: number, y: number) => boolean): void {
    this.cover = cover;
  }

  /**
   * deck.gl's own box over the map (in MapLibre's top left corner): the Moon's canvas goes just after it, in the same
   * corner, so that it covers the ships and labels and stays under every panel, as deck.gl's canvas does.
   */
  get overlayElement(): HTMLElement | null {
    return (this.overlay as unknown as { _container?: HTMLElement })._container ?? null;
  }

  // What net.ts hands over.

  update(items: Item[]): void {
    const now = engineNow();
    const arrived: Item[] = [];
    for (const item of items) {
      const plane = item[I.kind] === KIND_PLANE;
      if (!(plane ? this.enabled.planes : this.enabled.ships)) continue;
      const store = plane ? this.planes : this.ships;
      const id = item[I.id];
      if (store.slotOf(id) === undefined) arrived.push(item);
      let slot = store.apply(item, now);
      // The one judging a report gets: a ship or plane its filter holds back leaves the shown slots.
      if (plane ? this.planeJudge.active : this.judge.active) {
        slot = store.setShown(slot, plane ? this.keepsPlane(slot) : this.keepsShip(slot));
      }
      if (id === this.selection.id) this.selection.addReport(item);
      // The pointer may rest on one object for a long time: its card shows the new report.
      if (id === this.hovered) {
        if (slot < store.shown) this.announceHover(item);
        else this.clearHover();
      }
    }
    if (arrived.length <= NEWS_BATCH_AT_MOST) {
      // A ship or plane its filter holds back is never news.
      for (const item of arrived) if (this.isDrawn(item[I.id])) this.announceNews(item, "appeared");
    } else {
      this.newsQuietUntil = performance.now() + NEWS_QUIET_AFTER_FILL_MS;
    }
  }

  remove(ids: string[]): void {
    if (ids.length > NEWS_BATCH_AT_MOST) this.newsQuietUntil = performance.now() + NEWS_QUIET_AFTER_FILL_MS;
    for (const id of ids) {
      const item = this.itemOf(id);
      if (item === null) continue;
      const drawn = this.isDrawn(id);
      (item[I.kind] === KIND_PLANE ? this.planes : this.ships).remove(id);
      if (ids.length <= NEWS_BATCH_AT_MOST && drawn) this.announceNews(item, "left");
      if (id === this.hovered) this.clearHover();
      // What is tracked stays selected, so that the details panel can say
      // that it left instead of vanishing; only the camera lets go.
      if (id === this.selection.id) this.stopFollowing();
    }
  }

  reset(): void {
    // The selection is kept: the object is found again when the picture is back.
    this.clearHover();
    for (const store of this.stores) store.clear();
  }

  // For tests and the console (window.__maats.fleet).

  /** How many ships and planes are known (held, whatever the ship filter says). */
  size(): { ships: number; planes: number } {
    return { ships: this.ships.count, planes: this.planes.count };
  }

  /**
   * The ship filter as the map applies it: ships held, ships that pass (the
   * tracked one not counted when only its tracking shows it), whether an
   * object is drawn on the map right now, and how long the last change of the
   * filter took on the map side, in milliseconds.
   */
  filtered(): { held: number; shown: number; isShown: (id: string) => boolean; changeMs: number } {
    return {
      held: this.ships.count, shown: this.passingShips(), isShown: (id) => this.isDrawn(id),
      changeMs: this.filterChangeMs,
    };
  }

  /** The same for the plane filter (docs/ARCHITECTURE.md, "Plane filters"). */
  planesFiltered(): { held: number; shown: number; isShown: (id: string) => boolean; changeMs: number } {
    return {
      held: this.planes.count, shown: this.passingPlanes(), isShown: (id) => this.isDrawn(id),
      changeMs: this.planeFilterChangeMs,
    };
  }

  /**
   * Every plane drawn, as the map draws it (docs/ARCHITECTURE.md, "Plane
   * shapes"): its shape, its rotation in degrees (anticlockwise, as deck.gl
   * turns) and the size its cell is drawn at on the ground, in metres.
   */
  planeShapes(): { id: string; shape: PlaneShape; angle: number; metres: number }[] {
    const planes = this.planes;
    const out = [];
    for (let slot = 0; slot < planes.shown; slot++) {
      out.push({ id: planes.idAt(slot), shape: planes.shapeAt(slot), angle: planes.cols.angle[slot]!,
        metres: planes.cols.metres[slot]! });
    }
    return out;
  }

  /** The kind of viewport deck.gl draws with right now (for tests: "GlobeViewport" on the ball, docs/ARCHITECTURE.md "Globe"). */
  viewportKind(): string | null {
    const deck = (this.overlay as unknown as { _deck?: { getViewports(): { constructor: { name: string } }[] } })._deck;
    return deck?.getViewports()[0]?.constructor.name ?? null;
  }

  /** The picture the shapes are drawn from, and where each one's cell is in it. */
  shapesPicture(): { url: string; mapping: typeof SHAPE_MAPPING } {
    return { url: this.shapesUrl, mapping: SHAPE_MAPPING };
  }

  /** Where an object is drawn right now, as [lon, lat]; null if it is not known. */
  positionOf(id: string): [number, number] | null {
    const found = this.find(id);
    if (!found) return null;
    found.store.advance(engineNow(), found.slot, found.slot + 1);
    const pos = found.store.cols.pos;
    return [pos[2 * found.slot]!, pos[2 * found.slot + 1]!];
  }

  /** The last report of an object; null if it is not known. */
  itemOf(id: string): Item | null {
    const found = this.find(id);
    return found ? found.store.itemAt(found.slot) : null;
  }

  get selectedId(): string | null {
    return this.selection.id;
  }

  get following(): boolean {
    return this.selection.following;
  }

  /**
   * The camera stops following the selected object, which stays selected
   * (its ring, trail and details stay), exactly as a drag of the map does.
   * For places.ts, which flies the map to a place, and for news.ts ("Show on
   * map"). `keepZoom`: the zoom the map has now is the one "Center on" goes
   * back to, as after a drag.
   */
  letGo(keepZoom = false): void {
    if (keepZoom && this.selection.following) this.backZoom = this.map.getZoom();
    this.stopFollowing();
  }

  /**
   * The wheel and pinch handlers were turned on again from outside (moon.ts,
   * as the close-up closes): round the middle or not, as they now are, so
   * that the check each frame puts them right once following changes.
   */
  zoomHandlersReset(roundMiddle: boolean): void {
    this.zoomRoundMiddle = roundMiddle;
  }

  /**
   * Moves the map as the map's own buttons ask (mapcontrols.ts: Zoom in, Zoom out, North up): an ease with no
   * hand event, so it never counts as a hand move and the camera goes on following what it followed. The
   * following step is paused while it runs (as for a double-click's zoom) and goes on at its end.
   */
  ease(options: Parameters<MapLibreMap["easeTo"]>[0]): void {
    const turn = ++this.easeTurn;
    this.userZooming = true;
    // (A second press while the first still moves stops it, and its end then changes nothing: the newer one counts.)
    this.map.easeTo(options);
    // No time to take (reduced motion, or nothing to change): already done.
    if (!this.map.isMoving()) {
      this.userZooming = false;
      return;
    }
    void this.map.once("moveend", () => { if (turn === this.easeTurn) this.userZooming = false; });
  }

  /**
   * What a right-click at (x, y) (map pixels) means, picked EXACTLY as a left click is (menupick.ts; docs/
   * ARCHITECTURE.md, "The new look, stage R1"): the Moon in front first (nothing under it is meant), then a ship or
   * plane before a news circle's halo under it (fleetFirst), then what pointerMeans() says. `run`: what a left
   * click there would do; it stays on the map side (only `target`, data, goes on the bus).
   */
  pickAt(x: number, y: number): { target: PickTarget; run: (() => void) | null } {
    if (this.cover?.(x, y)) return { target: { kind: "moon" }, run: null };
    const picked = this.overlay.pickObject({ x, y, radius: PICK_RADIUS_PIXELS });
    const info = picked ? this.fleetFirst(picked) : null;
    const id = info ? this.idOf(info) : null;
    const item = id === null ? null : this.itemOf(id);
    const owner = info?.object ? this.underlayOf(info) : undefined;
    const means = pointerMeans({ fleet: item !== null, underlay: owner !== undefined, picked: Boolean(info?.object) }, x, y);
    if (means === "fleet" && id !== null && item !== null) {
      // (The name as the tracking strip gives it: a nameless one by its number, never its raw id.)
      const target = { kind: "fleet" as const, id, name: objectName(id, item[I.name] ?? null), plane: item[I.kind] === KIND_PLANE };
      return { target, run: () => bus.emit("fleet:select", { id }) };
    }
    if (means === "underlay" && owner && info) {
      if (owner.group?.(info)) return { target: { kind: "group" }, run: null };
      const sort = (info.object as { kind?: unknown }).kind;
      const name = owner.titleOf?.(info)?.replace(/\s+/g, " ").trim();
      const target = {
        kind: "thing" as const, layerId: info.layer?.id ?? "", ...(typeof sort === "string" ? { sort } : {}), ...(name ? { name } : {}),
      };
      return { target, run: () => owner.click(info) };
    }
    return { target: { kind: means === "ground" ? "ground" : "nothing" }, run: null };
  }

  /** The camera follows the selected object again, if there is one. */
  followAgain(): void {
    if (this.selection.id !== null) this.selection.following = true;
  }

  /** False while arrivals and departures are not announced because the picture is filling in. */
  get newsOpen(): boolean {
    return performance.now() >= this.newsQuietUntil;
  }

  /** Points in the trail of the selected object; 0 when nothing is selected. */
  get trailPoints(): number {
    return this.selection.id === null ? 0 : this.selection.trailPoints;
  }

  // Inside.

  private find(id: string): { store: FleetStore; slot: number } | null {
    for (const store of this.stores) {
      const slot = store.slotOf(id);
      if (slot !== undefined) return { store, slot };
    }
    return null;
  }

  /** Whether an object is drawn (held, and among the shown slots). */
  private isDrawn(id: string): boolean {
    const found = this.find(id);
    return found !== null && found.slot < found.store.shown;
  }

  /** Whether the ship in a slot passes the filter. */
  private passesShip(slot: number): boolean {
    const ships = this.ships;
    return passes(this.judge, ships.flagAt(slot), ships.cols.type[slot]!, ships.aisClassAt(slot), ships.registryAt(slot));
  }

  /** Whether the ship in a slot is drawn: it passes, or it is the one tracked. */
  private readonly keepsShip = (slot: number): boolean =>
    this.passesShip(slot) || this.ships.idAt(slot) === this.selection.id;

  /** Whether the plane in a slot passes the plane filter. */
  private passesPlane(slot: number): boolean {
    const planes = this.planes;
    return passesPlane(this.planeJudge, planes.airlineAt(slot), planes.typeCodeAt(slot), planes.countryAt(slot),
      planes.planeKindAt(slot), planes.bandAt(slot));
  }

  /** Whether the plane in a slot is drawn: it passes, or it is the one tracked. */
  private readonly keepsPlane = (slot: number): boolean =>
    this.passesPlane(slot) || this.planes.idAt(slot) === this.selection.id;

  /** The tracked ship or plane while only its tracking shows it (its filter would hide it), else null. */
  private hiddenTracked(): { id: string; slot: number; store: FleetStore } | null {
    const id = this.selection.id;
    if (id === null) return null;
    if (this.judge.active) {
      const slot = this.ships.slotOf(id);
      if (slot !== undefined) return this.passesShip(slot) ? null : { id, slot, store: this.ships };
    }
    if (this.planeJudge.active) {
      const slot = this.planes.slotOf(id);
      if (slot !== undefined) return this.passesPlane(slot) ? null : { id, slot, store: this.planes };
    }
    return null;
  }

  /** The ships that pass the filter: the shown ones, less a tracked one the filter would hide. */
  private passingShips(): number {
    return this.passing(this.ships);
  }

  /** The planes that pass the plane filter, the same way. */
  private passingPlanes(): number {
    return this.passing(this.planes);
  }

  private passing(store: FleetStore): number {
    const hidden = this.hiddenTracked();
    return store.shown - (hidden !== null && hidden.store === store && hidden.slot < store.shown ? 1 : 0);
  }

  /**
   * A new filter: the whole fleet is judged once. Hidden ships are not moved
   * every frame, so the shown ones are then brought to where they are now
   * (for the counts in view sent at once).
   */
  private setFilter(filter: ShipFilter): void {
    const started = performance.now();
    this.judge = compileFilter(filter);
    this.ships.partition(this.keepsShip);
    this.ships.advance(engineNow(), 0, this.ships.shown);
    if (this.hovered !== null && !this.isDrawn(this.hovered)) this.clearHover();
    this.filterChangeMs = performance.now() - started;
    this.announceCounts(performance.now());
    if (this.filterPanelOpen) this.announceFilterCounts(true);
  }

  /**
   * A new plane filter: every plane is judged once, as setFilter does for ships
   * (docs/ARCHITECTURE.md, "Plane filters").
   */
  private setPlaneFilter(filter: PlaneFilter): void {
    const started = performance.now();
    this.planeJudge = compilePlaneFilter(filter);
    this.planes.partition(this.keepsPlane);
    this.planes.advance(engineNow(), 0, this.planes.shown);
    if (this.hovered !== null && !this.isDrawn(this.hovered)) this.clearHover();
    this.planeFilterChangeMs = performance.now() - started;
    this.announceCounts(performance.now());
    if (this.filterPanelOpen) this.announceFilterCounts(true);
  }

  /** One ship or plane judged again (it is tracked, or no longer). */
  private rejudge(id: string | null): void {
    if (id === null) return;
    const shipSlot = this.judge.active ? this.ships.slotOf(id) : undefined;
    const planeSlot = this.planeJudge.active ? this.planes.slotOf(id) : undefined;
    let hidden = false;
    if (shipSlot !== undefined) hidden = this.ships.setShown(shipSlot, this.keepsShip(shipSlot)) >= this.ships.shown;
    else if (planeSlot !== undefined) hidden = this.planes.setShown(planeSlot, this.keepsPlane(planeSlot)) >= this.planes.shown;
    else return;
    if (hidden && id === this.hovered) this.clearHover();
  }

  private setEnabled(layers: Layers): void {
    if ((layers.ships && !this.enabled.ships) || (layers.planes && !this.enabled.planes)) {
      this.newsQuietUntil = performance.now() + NEWS_QUIET_AFTER_FILL_MS;
    }
    this.enabled = layers;
    if (!layers.ships) this.switchOff(this.ships, "s:");
    if (!layers.planes) this.switchOff(this.planes, "p:");
  }

  /** A layer is off: its objects go, and with them the card and the tracking of one of them. */
  private switchOff(store: FleetStore, idPrefix: string): void {
    if (this.hovered?.startsWith(idPrefix)) this.clearHover();
    store.clear();
    if (this.selection.id?.startsWith(idPrefix)) bus.emit("fleet:select", null);
  }

  private announceNews(item: Item, what: "appeared" | "left"): void {
    const now = performance.now();
    if (now - this.userMovedAt < NEWS_QUIET_AFTER_MOVE_MS || now < this.newsQuietUntil) return;
    const [west, south, east, north] = viewBox(this.map);
    const lat = item[I.lat], lon = item[I.lon];
    if (lat < south || lat > north) return;
    if (west <= east ? lon < west || lon > east : lon < west && lon > east) return;
    bus.emit("fleet:news", { id: item[I.id], kind: item[I.kind], name: item[I.name], what, at: engineNow() });
  }

  private select(id: string | null): void {
    const before = this.selection.id;
    // Chosen (again) or let go of: no flight back is under way any more.
    this.backTurn++;
    this.flyingBack = false;
    if (id !== before) this.backZoom = null;
    if (id === null) this.selection.clear();
    else this.selection.select(id, this.itemOf(id) ?? undefined);
    if (before === this.selection.id) return;
    // A tracked ship or plane is always shown; let go, its filter decides again.
    if (this.judge.active || this.planeJudge.active) {
      this.rejudge(before);
      this.rejudge(this.selection.id);
    }
    this.announceCounts(performance.now());
  }

  /**
   * Chosen in the search box (or "Track" on a sinking item): flies there,
   * zooming in to at least 10 for a ship and 8 for a plane (never out), and
   * then selects it exactly as a click on the map does. An object not yet in
   * the picture (a plane found at adsb.fi a moment ago) is waited for up to 3
   * seconds; if it has not come, or has left, the search box is told.
   */
  private async goTo(go: { id: string; kind: 0 | 1; lat: number; lon: number }): Promise<void> {
    const turn = ++this.goTurn;
    const startedAt = performance.now();
    // The camera stops following whatever it followed, or it would pull the flight back each frame.
    // (No "Center on" button meanwhile: the map is on its way to something else.)
    this.stopFollowing();
    this.goFlying = true;
    const at = this.positionOf(go.id) ?? [go.lon, go.lat];
    const zoom = Math.max(this.map.getZoom(), go.kind === KIND_SHIP ? GO_ZOOM_SHIP : GO_ZOOM_PLANE);
    const handMovesBefore = this.handMoves;
    // (MapLibre jumps instead of flying for those who asked for less motion; the timer ends the wait then.)
    this.map.flyTo({ center: at, zoom, duration: GO_FLY_MS });
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); this.map.off("moveend", done); resolve(); };
      const timer = window.setTimeout(done, GO_FLY_MS + 800);
      this.map.on("moveend", done);
    });
    // A drag, an arrow key or the wheel stopped the flight (its hand move may be told only after this).
    const stopped = stoppedOnTheWay(performance.now() - startedAt, GO_FLY_MS, false);
    while (turn === this.goTurn && this.itemOf(go.id) === null && performance.now() - startedAt < GO_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (turn !== this.goTurn) return;
    this.goFlying = false;
    if (this.itemOf(go.id) === null) {
      bus.emit("search:missed", { id: go.id });
      return;
    }
    bus.emit("fleet:select", { id: go.id });
    // Moved by hand on the way: chosen, but the map stays where it was put, and the button
    // "Center on" takes it there, at the zoom the flight was going to (no snap back).
    if ((stopped || this.handMoves !== handMovesBefore) && this.selection.id === go.id) {
      this.stopFollowing();
      this.backZoom = zoom;
    }
  }

  /** The camera stops following (the object stays selected), and a flight back under way changes nothing when it ends. */
  private stopFollowing(): void {
    this.backTurn++;
    this.flyingBack = false;
    this.selection.following = false;
  }

  /** A hand move that slides or turns the map: the camera lets go, and remembers the zoom for the way back. */
  private handMoved(): void {
    this.handMoves++;
    if (this.selection.following) this.backZoom = this.map.getZoom();
    this.stopFollowing();
  }

  /**
   * The way back: flies to the selected object, at `zoom` (null: the zoom it
   * has), then follows it again; no "Center on" button meanwhile. A hand move
   * during the flight stops it (handMoved), and the button comes back. For
   * "fleet:center" (the button, T or Esc), at the zoom the map had when a hand
   * move let go, and for places.ts, back from a ship's destination.
   */
  flyBack(id: string, zoom: number | null): void {
    if (id !== this.selection.id || this.selection.following || this.flyingBack) return;
    const at = this.positionOf(id);
    if (!at) return;
    // What still moves (a drag's glide) ends now, and its end is not taken for the end of this flight.
    this.map.stop();
    const turn = ++this.backTurn;
    this.flyingBack = true;
    const started = performance.now();
    let jumping = true;
    let timer = 0;
    const landed = (): void => {
      clearTimeout(timer);
      this.map.off("moveend", landed);
      if (turn !== this.backTurn) return;
      this.flyingBack = false;
      // Stopped on the way (a drag, an arrow key, the wheel: MapLibre ends the flight with
      // "moveend" before the hand move is told): the camera stays let go, the button comes
      // back, and the way back still goes to the same zoom.
      if (stoppedOnTheWay(performance.now() - started, BACK_FLY_MS, jumping)) {
        if (zoom !== null) this.backZoom = zoom;
        return;
      }
      if (this.selection.id === id) this.selection.following = true;
    };
    // Should the map not move at all, the flight still ends (while it moves, its "moveend" ends it).
    timer = window.setTimeout(() => { if (!this.map.isMoving()) landed(); }, BACK_FLY_MS + 800);
    this.map.on("moveend", landed);
    // (MapLibre jumps instead of flying for those who asked for less motion: "moveend" comes at once.)
    this.map.flyTo({ center: at, zoom: zoom ?? this.map.getZoom(), duration: BACK_FLY_MS });
    jumping = false;
  }

  /** The button "Center on <name>" shows exactly while centerShows() says so; told only when that changes. */
  private announceCamera(): void {
    const id = this.selection.id;
    const found = id === null ? null : this.find(id);
    const shows = centerShows({
      selectedId: id, following: this.selection.following, inPicture: found !== null && found.slot < found.store.shown,
      flying: this.flyingBack || this.goFlying,
    });
    const name = shows ? found!.store.nameAt(found!.slot) : null;
    const offer = this.offer;
    if (shows ? offer !== null && offer.id === id && offer.name === name : offer === null) return;
    this.offer = shows ? { id: id!, name } : null;
    bus.emit("fleet:camera", this.offer);
  }

  /**
   * While following, the wheel and a pinch zoom round the middle of the map
   * (the object), else round the pointer. Switched only when the map is not
   * moving, so that a gesture under way is not cut short.
   */
  private zoomRoundMiddleWhileFollowing(): void {
    const wanted = this.selection.following;
    if (wanted === this.zoomRoundMiddle || this.map.isMoving()) return;
    this.zoomRoundMiddle = wanted;
    const options = wanted ? { around: "center" as const } : undefined;
    // MapLibre's scroll zoom keeps the options it was enabled with: off, and on again.
    if (this.map.scrollZoom.isEnabled()) {
      this.map.scrollZoom.disable();
      this.map.scrollZoom.enable(options);
    }
    if (this.map.touchZoomRotate.isEnabled()) {
      this.map.touchZoomRotate.disable();
      this.map.touchZoomRotate.enable(options);
    }
  }

  /**
   * deck.gl takes the pixel nearest the pointer: on a news circle's wide halo
   * (or a camera) that won over a ship or plane a few pixels away. When the
   * pointer is on something drawn under the fleet, the fleet is asked again
   * within the same radius, and a ship or plane found there wins.
   */
  private fleetFirst(info: PickingInfo): PickingInfo {
    if (!info.object || !this.underlayOf(info)) return info;
    const fleet = this.overlay.pickObject({ x: info.x, y: info.y, radius: PICK_RADIUS_PIXELS, layerIds: this.fleetLayerIds });
    return fleet && this.idOf(fleet) !== null ? fleet : info;
  }

  /** The underlay a picked layer belongs to, if any. */
  private underlayOf(info: PickingInfo): Underlay | undefined {
    const id = info.layer?.id;
    return id === undefined ? undefined : this.underlays.find((underlay) => underlay.owns(id));
  }

  private idOf(info: PickingInfo): string | null {
    const store = info.layer ? this.storeOfLayer.get(info.layer.id) : undefined;
    return store && info.index >= 0 && info.index < store.shown ? store.idAt(info.index) : null;
  }

  private onHover(info: PickingInfo): void {
    // The Moon in front of it all: nothing under it has the pointer (moon.ts shows its own card).
    if (info.x >= 0 && this.cover?.(info.x, info.y)) {
      for (const underlay of this.underlays) underlay.hover(null, 0, 0);
      this.ground?.leave();
      this.clearHover();
      return;
    }
    // deck.gl measures from the map's corner; the card is placed on the page.
    const corner = this.map.getContainer().getBoundingClientRect();
    const pageX = corner.left + window.scrollX + info.x, pageY = corner.top + window.scrollY + info.y;
    const owner = info.object ? this.underlayOf(info) : undefined;
    // The others are told first that the pointer has left them: the card is the newcomer's.
    for (const underlay of this.underlays) if (underlay !== owner) underlay.hover(null, 0, 0);
    const id = this.idOf(info);
    const item = id === null ? null : this.itemOf(id);
    // The ground (the countries) only where nothing else is under the pointer (deck.gl says -1 when it left the map).
    const means = pointerMeans({ fleet: item !== null, underlay: owner !== undefined, picked: Boolean(info.object) }, info.x, info.y);
    if (means === "ground") this.ground?.hover(info.x, info.y);
    else this.ground?.leave();
    if (owner) {
      this.clearHover();
      owner.hover(info, pageX, pageY);
      return;
    }
    if (id === null || item === null) {
      this.clearHover();
      return;
    }
    this.hovered = id;
    this.pointer = { x: info.x, y: info.y, pageX, pageY };
    this.map.getCanvas().style.cursor = "pointer";
    this.announceHover(item);
  }

  private announceHover(item: Item): void {
    bus.emit("fleet:hover", { id: item[I.id], item, x: this.pointer.pageX, y: this.pointer.pageY });
  }

  /**
   * deck.gl only reports a hover when the pointer moves. When the map moves
   * under a resting pointer instead (it does while following), the object
   * leaves the pointer without a word, and its card must not stay behind.
   */
  private checkHover(time: number): void {
    if (this.hovered === null || time - this.hoverCheckedAt < HOVER_CHECK_EVERY_MS) return;
    this.hoverCheckedAt = time;
    // Only the fleet's own layers: a news circle's halo under the pointer must not take the card away (see fleetFirst).
    const under = this.overlay.pickObject(
      { x: this.pointer.x, y: this.pointer.y, radius: PICK_RADIUS_PIXELS, layerIds: this.fleetLayerIds });
    if (!under || this.idOf(under) !== this.hovered) this.clearHover();
  }

  private clearHover(): void {
    if (this.hovered === null) return;
    this.hovered = null;
    this.map.getCanvas().style.cursor = "";
    bus.emit("fleet:hover", null);
  }

  private readonly step = (time: number): void => {
    requestAnimationFrame(this.step);
    const seconds = Math.min(0.1, (time - this.lastFrameAt) / 1000);
    this.lastFrameAt = time;
    this.frame++;
    // Before anything may return early: the button must also go when the picture empties.
    this.zoomRoundMiddleWhileFollowing();
    this.announceCamera();

    if (time - this.countsAt >= COUNTS_EVERY_MS) this.announceCounts(time);
    const zoom = this.map.getZoom();
    const scale = mapScale();
    const ink = INKS[mapTone(this.map)];
    const under: Layer[] = [];
    const above: Layer[] = [];
    for (const underlay of this.underlays) {
      const layers = underlay.layers(zoom, scale, ink, this.frame);
      under.push(...layers);
      if (layers.length || underlay.aboveAlways) above.push(...(underlay.above?.(zoom, scale, ink, this.frame) ?? []));
    }
    const noFleet = this.ships.shown + this.planes.shown === 0;
    const empty = noFleet && under.length === 0 && above.length === 0;
    // Nothing to draw and nothing drawn: an idle window costs nothing.
    if (empty && !this.showing) return;

    const now = engineNow();
    // Only what is drawn moves each frame; a hidden ship is moved when it is asked for.
    for (const store of this.stores) store.advance(now, 0, store.shown);

    const selected = this.selection.id === null ? null : this.find(this.selection.id);
    if (selected && this.selection.following && !this.userZooming) {
      const pos = selected.store.cols.pos;
      this.selection.follow(this.map, pos[2 * selected.slot]!, pos[2 * selected.slot + 1]!, seconds);
    }

    // Drawn first, so underneath: where both lie under the pointer, the ship or plane is meant.
    const layers: Layer[] = [...this.warmUp, ...under];
    if (selected) layers.push(...this.selection.layers(selected.store, selected.slot, this.frame, ink, scale));
    // deck.gl draws the ball below zoom 12 (globe.ts), the flat map from there.
    const globeBearing = zoom < 12 && drawnProjection(this.map) === "globe" ? this.map.getBearing() : null;
    for (const drawn of this.drawn) layers.push(...drawn.layers(zoom, scale, ink, globeBearing));
    // A ring round what the pointer is on, so that the card clearly belongs to something.
    const hovered = this.hovered === null || this.hovered === this.selection.id ? null : this.find(this.hovered);
    if (hovered) {
      const pos = hovered.store.cols.pos;
      layers.push(ringLayer("hover-ring", pos[2 * hovered.slot]!, pos[2 * hovered.slot + 1]!, this.frame,
        HOVER_RING_PIXELS * scale, ink.ring));
    }
    if (zoom >= LABELS_FROM_ZOOM && !noFleet) {
      layers.push(labelLayer(this.labelRows(time, scale), this.frame, ink, scale));
    }
    // What the user chose lies above everything, the ships' names included (a place's words must not be written over).
    layers.push(...above);
    this.overlay.setProps({ layers });
    this.showing = !empty;
    this.checkHover(time);
  };

  /** The labels to draw; the list is looked up again twice a second, or when slots moved. */
  private labelRows(time: number, scale: number): LabelRow[] {
    const slots = this.ships.slotsVersion + this.planes.slotsVersion;
    if (time - this.labelsAt < LABELS_EVERY_MS && slots === this.labelsSlots) return this.labels;
    this.labelsAt = time;
    this.labelsSlots = slots;
    const box = viewBox(this.map);
    const rows: LabelRow[] = [];
    for (const store of this.stores) {
      for (const slot of store.slotsInView(box, LABEL_CANDIDATES_PER_KIND, [])) {
        const text = store.nameAt(slot);
        if (text) rows.push({ store, slot, text });
      }
    }
    // A port's or an airport's name is not written over ("Ports and airports on the map").
    const blocked = this.underlays.flatMap((underlay) => underlay.nameBoxes?.() ?? []);
    this.labels = uncrowded(rows, LABELS_AT_MOST, scale, (lon, lat) => this.map.project([lon, lat]), blocked);
    return this.labels;
  }

  /** For tests and the console: where the ships' and planes' names drawn now lie (canvas pixels). */
  labelBoxes(): (NameBox & { text: string })[] {
    const scale = mapScale();
    return this.labels.map((row) => {
      const pos = row.store.cols.pos;
      return { ...labelBox(this.map.project([pos[2 * row.slot]!, pos[2 * row.slot + 1]!]), row.text, scale), text: row.text };
    });
  }

  private announceCounts(time: number): void {
    this.countsAt = time;
    const box = viewBox(this.map);
    // On the globe only the side of the ball facing the viewer is in view (docs/ARCHITECTURE.md, "Globe").
    const seen = nearSide(this.map);
    const hidden = this.hiddenTracked();
    // The tracked ship or plane its filter would hide is drawn, but not counted.
    const hiddenIn = (store: FleetStore): number => {
      if (hidden === null || hidden.store !== store || hidden.slot >= store.shown || !store.inBox(hidden.slot, box)) return 0;
      const pos = store.cols.pos;
      return seen(pos[2 * hidden.slot]!, pos[2 * hidden.slot + 1]!) ? 1 : 0;
    };
    bus.emit("fleet:counts", {
      ships: this.passingShips(),
      planes: this.passingPlanes(),
      shipsInView: this.ships.countInView(box, seen) - hiddenIn(this.ships),
      planesInView: this.planes.countInView(box, seen) - hiddenIn(this.planes),
      shipsHeld: this.ships.count,
      planesHeld: this.planes.count,
      hiddenTracked: hidden?.id ?? null,
    });
    if (this.filterPanelOpen) this.announceFilterCounts(false);
  }

  /**
   * For the filter panel: how many ships held have each value of each choice,
   * every ship held counted. One pass over the ships, only while the panel is
   * open and only when something changed (at most once a second, with the counts).
   */
  private announceFilterCounts(always: boolean): void {
    this.announceShipCounts(always);
    this.announcePlaneCounts(always);
  }

  private announceShipCounts(always: boolean): void {
    const ships = this.ships;
    const shown = this.passingShips();
    if (!always && ships.factsVersion === this.filterCountsVersion && shown === this.filterCountsShown) return;
    this.filterCountsVersion = ships.factsVersion;
    this.filterCountsShown = shown;
    const flags = new Map<string | null, number>();
    const registries = new Map<string | null, number>();
    const types = new Uint32Array(100);
    const classes = [0, 0, 0];
    const { type, aisClass } = ships.cols;
    for (let slot = 0; slot < ships.count; slot++) {
      const flag = ships.flagAt(slot);
      flags.set(flag, (flags.get(flag) ?? 0) + 1);
      const registry = ships.registryAt(slot);
      registries.set(registry, (registries.get(registry) ?? 0) + 1);
      types[type[slot]!]!++;
      classes[aisClass[slot]!]!++;
    }
    const typeCounts: [number, number][] = [];
    types.forEach((n, number) => { if (n > 0) typeCounts.push([number, n]); });
    bus.emit("ship-filter:counts", {
      held: ships.count, shown,
      flag: [...flags], type: typeCounts,
      ais_class: [["A", classes[1]!], ["B", classes[2]!], [null, classes[0]!]],
      registry: [...registries],
    });
  }

  /** The same for the plane filter: one pass over the planes, only when something changed. */
  private announcePlaneCounts(always: boolean): void {
    const planes = this.planes;
    const shown = this.passingPlanes();
    if (!always && planes.factsVersion === this.planeCountsVersion && shown === this.planeCountsShown) return;
    this.planeCountsVersion = planes.factsVersion;
    this.planeCountsShown = shown;
    const airlines = new Map<string | null, number>();
    const codes = new Map<string | null, number>();
    const countries = new Map<string | null, number>();
    const kinds = new Uint32Array(PLANE_KINDS.length + 1);
    const bands = new Uint32Array(ALTITUDE_BANDS.length + 1);
    const { type: kind, aisClass: band } = planes.cols;
    for (let slot = 0; slot < planes.count; slot++) {
      const airline = planes.airlineAt(slot);
      airlines.set(airline, (airlines.get(airline) ?? 0) + 1);
      const code = planes.typeCodeAt(slot);
      codes.set(code, (codes.get(code) ?? 0) + 1);
      const country = planes.countryAt(slot);
      countries.set(country, (countries.get(country) ?? 0) + 1);
      kinds[kind[slot]!]!++;
      bands[band[slot]!]!++;
    }
    bus.emit("plane-filter:counts", {
      held: planes.count, shown,
      airline: [...airlines], type: [...codes], country: [...countries],
      kind: [...PLANE_KINDS.map((one, i) => [one, kinds[i + 1]!] as [PlaneKind, number]), [null, kinds[0]!]],
      altitude: [...ALTITUDE_BANDS.map((one, i) => [one, bands[i + 1]!] as [AltitudeBand, number]), [null, bands[0]!]],
    });
  }
}
