// The fleet on the map: takes reports in, moves every object each frame,
// draws them with deck.gl over the MapLibre map, and answers hover and click.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { engineNow } from "./clock";
import { labelLayer, LABELS_FROM_ZOOM, selectionWarmUpLayers, StoreLayers, uncrowded, warmUpLayers } from "./layers";
import type { LabelRow } from "./layers";
import { isLight, viewBox } from "./map";
import type { FleetSink } from "./net";
import { INK_ON_DARK, INK_ON_LIGHT } from "./palette";
import type { Ink } from "./palette";
import { I, KIND_PLANE, KIND_SHIP } from "./protocol";
import type { Item, Layers } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer, Selection } from "./selection";
import { drawShapes } from "./shapes";
import { FleetStore } from "./store";

/** How close the pointer must be to an object to count as on it, in pixels. */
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

  /** Layers the user has on; reports of a kind that is off are dropped. */
  private enabled: Pick<Layers, "ships" | "planes"> = { ships: true, planes: true };
  private hovered: string | null = null;
  /** Where the pointer was when it last moved, in map pixels and in page pixels. */
  private pointer = { x: 0, y: 0, pageX: 0, pageY: 0 };
  private hoverCheckedAt = 0;
  private userZooming = false;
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

  constructor(private readonly map: MapLibreMap) {
    const shapes = drawShapes();
    this.drawn = [new StoreLayers(this.ships, "ships", shapes),
      new StoreLayers(this.planes, "planes", shapes)];
    this.stores.forEach((store, index) => {
      this.storeOfLayer.set(this.drawn[index]!.dotsId, store);
      this.storeOfLayer.set(this.drawn[index]!.shapesId, store);
    });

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
      onHover: (info) => this.onHover(info),
      onClick: (info) => {
        const id = this.idOf(info);
        if (id !== null) bus.emit("fleet:select", { id });
        else this.underlayOf(info)?.click(info);
      },
    });
    map.addControl(this.overlay);

    bus.on("fleet:select", (selection) => this.select(selection?.id ?? null));
    bus.on("search:go", (go) => void this.goTo(go));
    bus.on("state", (state) => this.setEnabled(state.layers));
    // Dragging the map away lets go of the followed object; it stays selected.
    map.on("dragstart", (event) => { if (event.originalEvent) this.selection.following = false; });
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

  // What net.ts hands over.

  update(items: Item[]): void {
    const now = engineNow();
    const arrived: Item[] = [];
    for (const item of items) {
      const plane = item[I.kind] === KIND_PLANE;
      if (!(plane ? this.enabled.planes : this.enabled.ships)) continue;
      const store = plane ? this.planes : this.ships;
      if (store.slotOf(item[I.id]) === undefined) arrived.push(item);
      store.apply(item, now);
      if (item[I.id] === this.selection.id) this.selection.addReport(item);
      // The pointer may rest on one object for a long time: its card shows the new report.
      if (item[I.id] === this.hovered) this.announceHover(item);
    }
    if (arrived.length <= NEWS_BATCH_AT_MOST) {
      for (const item of arrived) this.announceNews(item, "appeared");
    } else {
      this.newsQuietUntil = performance.now() + NEWS_QUIET_AFTER_FILL_MS;
    }
  }

  remove(ids: string[]): void {
    if (ids.length > NEWS_BATCH_AT_MOST) this.newsQuietUntil = performance.now() + NEWS_QUIET_AFTER_FILL_MS;
    for (const id of ids) {
      const item = this.itemOf(id);
      if (item === null) continue;
      (item[I.kind] === KIND_PLANE ? this.planes : this.ships).remove(id);
      if (ids.length <= NEWS_BATCH_AT_MOST) this.announceNews(item, "left");
      if (id === this.hovered) this.clearHover();
      // What is tracked stays selected, so that the details panel can say
      // that it left instead of vanishing; only the camera lets go.
      if (id === this.selection.id) this.selection.following = false;
    }
  }

  reset(): void {
    // The selection is kept: the object is found again when the picture is back.
    this.clearHover();
    for (const store of this.stores) store.clear();
  }

  // For tests and the console (window.__maats.fleet).

  /** How many ships and planes are known. */
  size(): { ships: number; planes: number } {
    return { ships: this.ships.count, planes: this.planes.count };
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
   * For places.ts, which flies the map to a place.
   */
  letGo(): void {
    this.selection.following = false;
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
    if (id === null) this.selection.clear();
    else this.selection.select(id, this.itemOf(id) ?? undefined);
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
    this.selection.following = false;
    const at = this.positionOf(go.id) ?? [go.lon, go.lat];
    const zoom = Math.max(this.map.getZoom(), go.kind === KIND_SHIP ? GO_ZOOM_SHIP : GO_ZOOM_PLANE);
    // (MapLibre jumps instead of flying for those who asked for less motion.)
    this.map.flyTo({ center: at, zoom, duration: GO_FLY_MS });
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); this.map.off("moveend", done); resolve(); };
      const timer = window.setTimeout(done, GO_FLY_MS + 800);
      this.map.on("moveend", done);
    });
    while (turn === this.goTurn && this.itemOf(go.id) === null && performance.now() - startedAt < GO_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (turn !== this.goTurn) return;
    if (this.itemOf(go.id) === null) {
      bus.emit("search:missed", { id: go.id });
      return;
    }
    bus.emit("fleet:select", { id: go.id });
  }

  /** The underlay a picked layer belongs to, if any. */
  private underlayOf(info: PickingInfo): Underlay | undefined {
    const id = info.layer?.id;
    return id === undefined ? undefined : this.underlays.find((underlay) => underlay.owns(id));
  }

  private idOf(info: PickingInfo): string | null {
    const store = info.layer ? this.storeOfLayer.get(info.layer.id) : undefined;
    return store && info.index >= 0 && info.index < store.count ? store.idAt(info.index) : null;
  }

  private onHover(info: PickingInfo): void {
    // deck.gl measures from the map's corner; the card is placed on the page.
    const corner = this.map.getContainer().getBoundingClientRect();
    const pageX = corner.left + window.scrollX + info.x, pageY = corner.top + window.scrollY + info.y;
    const owner = info.object ? this.underlayOf(info) : undefined;
    // The others are told first that the pointer has left them: the card is the newcomer's.
    for (const underlay of this.underlays) if (underlay !== owner) underlay.hover(null, 0, 0);
    if (owner) {
      this.clearHover();
      owner.hover(info, pageX, pageY);
      return;
    }
    const id = this.idOf(info);
    const item = id === null ? null : this.itemOf(id);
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
    const under = this.overlay.pickObject(
      { x: this.pointer.x, y: this.pointer.y, radius: PICK_RADIUS_PIXELS });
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

    if (time - this.countsAt >= COUNTS_EVERY_MS) this.announceCounts(time);
    const zoom = this.map.getZoom();
    const scale = mapScale();
    const ink = isLight(this.map) ? INK_ON_LIGHT : INK_ON_DARK;
    const under: Layer[] = [];
    const above: Layer[] = [];
    for (const underlay of this.underlays) {
      const layers = underlay.layers(zoom, scale, ink, this.frame);
      under.push(...layers);
      if (layers.length || underlay.aboveAlways) above.push(...(underlay.above?.(zoom, scale, ink, this.frame) ?? []));
    }
    const noFleet = this.ships.count + this.planes.count === 0;
    const empty = noFleet && under.length === 0 && above.length === 0;
    // Nothing to draw and nothing drawn: an idle window costs nothing.
    if (empty && !this.showing) return;

    const now = engineNow();
    for (const store of this.stores) store.advance(now);

    const selected = this.selection.id === null ? null : this.find(this.selection.id);
    if (selected && this.selection.following && !this.userZooming) {
      const pos = selected.store.cols.pos;
      this.selection.follow(this.map, pos[2 * selected.slot]!, pos[2 * selected.slot + 1]!, seconds);
    }

    // Drawn first, so underneath: where both lie under the pointer, the ship or plane is meant.
    const layers: Layer[] = [...this.warmUp, ...under];
    if (selected) layers.push(...this.selection.layers(selected.store, selected.slot, this.frame, ink, scale));
    for (const drawn of this.drawn) layers.push(...drawn.layers(zoom, scale));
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
    this.labels = uncrowded(rows, LABELS_AT_MOST, scale, (lon, lat) => this.map.project([lon, lat]));
    return this.labels;
  }

  private announceCounts(time: number): void {
    this.countsAt = time;
    const box = viewBox(this.map);
    bus.emit("fleet:counts", {
      ships: this.ships.count,
      planes: this.planes.count,
      shipsInView: this.ships.countInView(box),
      planesInView: this.planes.countInView(box),
    });
  }
}
