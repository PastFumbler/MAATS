// Cameras on the map: asks the engine for the cameras of the area in view
// once the view rests (from zoom 9, while the layer is on; the few dozen
// hand-picked live streams at ports and airports already from zoom 5), and
// draws them as small glyphs under the ships and planes. A camera stands still: clicking
// one shows it in the details panel, and the map does not follow it.
//
// Cameras that stand on one spot (several views from one mast) share one
// marker, drawn as a small stack; the panel lists the views. Where markers
// lie close, the ones MAATS can show itself are drawn on top of link-only
// ones. A camera whose live stream plays inside MAATS is a deep crimson
// with a pale outline (camlogic.ts, cameraColour); the others keep the
// colour of their kind. The camera on show is drawn once more above the
// ships, so that it can be found in a busy port.
//
// Spots that would lie too close on screen to be told apart are one GROUP
// marker with a badge saying how many cameras it holds (docs/ARCHITECTURE.md,
// "Cameras close together: groups"). Pointing at it or clicking it opens the
// ring menu (ui/camgroups.ts) through "camera:group". The groups are worked
// out again only when the map rests at another zoom or the list changes,
// never per frame.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import { bus } from "./bus";
import {
  BADGE_FILL, BADGE_INK, BADGE_OFFSET, BADGE_RIM, BADGE_SIZES, BADGE_TEXT_SIZE, badgeText, GROUP_HOVER_MS, GROUP_PIXELS,
  groupSpots, groupsKey, RING_DRIFT_PIXELS,
} from "./camgrouplogic";
import type { CameraGroup, CameraGroupView } from "./camgrouplogic";
import {
  boxInside, cameraColour, growBox, inBox, LIVE_RIM, markerShows, MODE_RANK, playsLive, sourceOfCamera, spotsOf,
} from "./camlogic";
import type { Box, Spot } from "./camlogic";
import type { Underlay } from "./fleet";
import { viewBox } from "./map";
import { RIM_COLOUR } from "./palette";
import type { Ink } from "./palette";
import { CAMERAS_FROM_ZOOM, LIVE_CAMERAS_FROM_ZOOM } from "./protocol";
import type { CameraMarker, CameraMode } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer } from "./selection";

/** The engine is asked for a box this much larger than the view, so that small moves need no new request. */
const MARGIN_SHARE = 0.25;
/** Requests are never closer together than this (the view never rests while something is followed). */
const ASK_GAP_MS = 1500;
/** An answer older than this is asked for again: lists change, and some sources are filled area by area. */
const ASK_AGAIN_MS = 5 * 60 * 1000;
/** After a failed request. */
const RETRY_MS = 10 * 1000;
/** The pointer must rest this long on a marker before its name is asked for. */
const NAME_AFTER_MS = 250;
/** Names remembered, so that one camera is asked about once. */
const NAMES_KEPT = 2000;

/** Glyph size in pixels where markers begin, and three zoom levels further in. */
const SIZE_FIRST = 13;
const SIZE_FULL = 19;
const RING_PIXELS = 14;
const HOVER_RING_PIXELS = 11;
/** A spot with several cameras shows a second glyph behind the first, this far up and to the right. */
const STACK_OFFSET: [number, number] = [4, -4];

/** A camera that plays live here is crimson with a pale outline; the others keep their kind's colour and the dark rim. */
const colourOf = (marker: CameraMarker) => cameraColour(marker[4], marker[3]);
const rimOf = (marker: CameraMarker) => (playsLive(marker[3]) ? LIVE_RIM : RIM_COLOUR);

// ---------------------------------------------------------------- the glyphs

const CELL = 64;
const GAP = 16;
type Glyph = "picture" | "video" | "link";
const GLYPH_OF: Record<CameraMode, Glyph> = { image: "picture", hls: "video", youtube: "video", link: "link" };
const GLYPHS: readonly Glyph[] = ["picture", "video", "link"];

function cell(index: number) {
  return { x: index * (CELL + GAP), y: 0, width: CELL, height: CELL, mask: true };
}
/** Each glyph, and a fatter twin drawn dark underneath as a rim; then the badge's disc and its rim. */
const GLYPH_MAPPING: Record<string, ReturnType<typeof cell>> = {};
GLYPHS.forEach((glyph, index) => {
  GLYPH_MAPPING[glyph] = cell(2 * index);
  GLYPH_MAPPING[`${glyph}Rim`] = cell(2 * index + 1);
});
GLYPH_MAPPING.badge = cell(2 * GLYPHS.length);
GLYPH_MAPPING.badgeRim = cell(2 * GLYPHS.length + 1);

/** The camera's body: a rounded box with the viewfinder's bump on top. */
function body(context: CanvasRenderingContext2D, x: number): void {
  context.beginPath();
  context.roundRect(x + 9, 20, 46, 32, 7);
  context.roundRect(x + 22, 12, 20, 12, 3);
}

/**
 * The picture holding the camera glyphs, as a data URL (nothing is fetched).
 * A camera with a picture is a filled body with its lens cut out; one with
 * video has a play sign cut out instead; one that is only a link to a page
 * is an empty outline with an arrow leading out of it. Last, two discs: a
 * group's badge and the larger one that is its rim.
 */
function drawGlyphs(): string {
  const canvas = document.createElement("canvas");
  canvas.width = (2 * GLYPHS.length + 2) * (CELL + GAP);
  canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the camera glyphs on");
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineJoin = context.lineCap = "round";
  for (const glyph of GLYPHS) {
    const x = GLYPH_MAPPING[glyph]!.x;
    const rimX = GLYPH_MAPPING[`${glyph}Rim`]!.x;
    // The rim: the whole body, solid, and a little fatter.
    context.lineWidth = 9;
    body(context, rimX);
    context.fill();
    context.stroke();
    if (glyph === "link") {
      // Hollow, so that it looks emptier than a camera MAATS can show.
      context.lineWidth = 5;
      context.beginPath();
      context.roundRect(x + 11, 22, 42, 28, 6);
      context.stroke();
      context.beginPath();
      context.moveTo(x + 25, 43); context.lineTo(x + 39, 29);
      context.moveTo(x + 29, 29); context.lineTo(x + 39, 29); context.lineTo(x + 39, 39);
      context.stroke();
      continue;
    }
    body(context, x);
    context.fill();
    context.globalCompositeOperation = "destination-out";
    context.beginPath();
    if (glyph === "picture") context.arc(x + 32, 36, 9, 0, 2 * Math.PI);
    else { context.moveTo(x + 26, 27); context.lineTo(x + 42, 36); context.lineTo(x + 26, 45); context.closePath(); }
    context.fill();
    context.globalCompositeOperation = "source-over";
  }
  for (const [name, radius] of [["badge", 26], ["badgeRim", 31.5]] as const) {
    context.beginPath();
    context.arc(GLYPH_MAPPING[name]!.x + CELL / 2, CELL / 2, radius, 0, 2 * Math.PI);
    context.fill();
  }
  return canvas.toDataURL();
}

// ---------------------------------------------------------------- the layer

interface Asked { box: Box; view: Box; zoom: number; more: boolean; at: number; sources: string; }

/** Drawing order: link-only first, so that a camera MAATS can show itself lies on top. */
const drawnFirst = (a: CameraMarker, b: CameraMarker): number =>
  (MODE_RANK[a[3]] ?? 0) - (MODE_RANK[b[3]] ?? 0) || (a[0] < b[0] ? -1 : 1);

export class Cameras implements Underlay {
  private readonly glyphs = drawGlyphs();
  private on = false;
  /** What says the engine's camera lists changed: every camera source's state and count. */
  private sourcesKey = "";
  /** Every camera the engine named for the area. */
  private markers: CameraMarker[] = [];
  /** The same cameras by spot; spots too close together on screen are gathered into groups. */
  private spotList: Spot[] = [];
  private groupList: CameraGroup[] = [];
  /** One marker drawn per group (a spot alone is a group of one), in drawing order. */
  private heads: CameraMarker[] = [];
  /** Those with more than one camera: a second glyph behind them. */
  private stacked: CameraMarker[] = [];
  /** Those of more than one spot: a badge with the number of cameras. */
  private badged: CameraMarker[] = [];
  /** The group of each drawn marker's id, and of every camera's id. */
  private readonly groupOfHead = new Map<string, CameraGroup>();
  private readonly groupOfCamera = new Map<string, CameraGroup>();
  /** For each drawn marker's id, how many cameras its group holds. */
  private readonly sizes = new Map<string, number>();
  /** What the groups were last worked out for. */
  private groupedZoom = NaN;
  private groupedScale = NaN;
  private groupsKeyNow = "";
  private groupingTook = 0;
  /** Whether the keyboard stops were last told about any group ("camera:groups"). */
  private groupsTold = false;
  private asked: Asked | null = null;
  private asking = false;
  private askedAt = -Infinity;
  private askTimer: number | undefined;
  private selected: string | null = null;
  private hovered: CameraMarker | null = null;
  /** The group under the pointer, by its key. */
  private hoveredGroup: string | null = null;
  /** Opens the ring menu of the group under the pointer, once the pointer has rested on it. */
  private groupTimer: number | undefined;
  /** The group whose ring menu is open, as it was told. */
  private openGroup: CameraGroupView | null = null;
  private pointer = { x: 0, y: 0 };
  /** The marker drawn above the fleet for the camera on show (the same array while it stays). */
  private chosenDrawn: CameraMarker[] = [];
  private badgeOffset: [number, number] = [0, 0];
  private nameTimer: number | undefined;
  private readonly names = new Map<string, string>();

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", (state) => {
      const on = state.layers.cameras === true;
      const key = state.sources.filter((source) => source.kind === "cameras")
        .map((source) => `${source.id} ${source.state} ${source.count}`).join("|");
      const changed = on !== this.on || key !== this.sourcesKey;
      this.on = on;
      this.sourcesKey = key;
      if (!on) this.switchOff();
      else if (changed) this.consider();
    });
    // Zoomed out past 9: the cameras that show from 9 go at once, while the
    // map still moves, not only once it rests (the "view" news comes then).
    map.on("zoom", () => { if (this.on) this.dropHidden(); });
    bus.on("view", () => {
      this.consider();
      // At rest: the groups of another zoom, and where they are now for the keyboard.
      this.regroup(false);
      this.announceGroups();
    });
    bus.on("camera:select", (selection) => {
      this.selected = selection?.id ?? null;
      this.announceGroups();
    });
    bus.on("camera:group", (group) => { this.openGroup = group; });
    map.on("movestart", () => this.announceGroups());
    map.on("move", (event: { originalEvent?: unknown }) => {
      // The map moved under a resting pointer: the card must not stay behind.
      if (this.hovered || this.hoveredGroup) this.hover(null, 0, 0);
      this.closeRingIfMoved(event.originalEvent !== undefined);
    });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || zoom < LIVE_CAMERAS_FROM_ZOOM || this.markers.length === 0) return [];
    const size = this.glyphSize(zoom, scale);
    const shared = {
      data: this.heads,
      iconAtlas: this.glyphs,
      iconMapping: GLYPH_MAPPING,
      sizeUnits: "pixels",
      getSize: size,
      getPosition: (marker: CameraMarker) => [marker[2], marker[1]] as [number, number],
    } as const;
    const layers: Layer[] = [
      // Behind a spot with several cameras, and behind a group, a second glyph: a small stack.
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-stack-rim", data: this.stacked, getPixelOffset: STACK_OFFSET,
        getIcon: (marker) => `${GLYPH_OF[marker[3]] ?? "link"}Rim`,
        getColor: rimOf,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-stack", data: this.stacked, getPixelOffset: STACK_OFFSET,
        getIcon: (marker) => GLYPH_OF[marker[3]] ?? "link",
        getColor: colourOf,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-rim",
        getIcon: (marker) => `${GLYPH_OF[marker[3]] ?? "link"}Rim`,
        getColor: rimOf,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras",
        getIcon: (marker) => GLYPH_OF[marker[3]] ?? "link",
        getColor: colourOf,
        pickable: true,
      }),
      ...this.badgeLayers("camera-group", this.badged, scale, true),
    ];
    if (this.hovered && this.hovered !== this.chosenHead()) {
      layers.push(ringLayer("camera-hover-ring", this.hovered[2], this.hovered[1], frame,
        HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /**
   * The camera on show, once more, drawn above the ships and planes with its
   * ring (it cannot be pointed at there). Inside a group, the group's marker
   * with its badge is drawn there instead, with the ring: the group is marked.
   */
  above(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    const own = this.on && zoom >= LIVE_CAMERAS_FROM_ZOOM ? this.selectedMarker() : undefined;
    if (!own) return [];
    const group = this.groupOfCamera.get(own[0]);
    const grouped = (group?.spots.length ?? 1) > 1;
    const marker = grouped ? group!.head : own;
    if (marker !== this.chosenDrawn[0]) this.chosenDrawn = [marker];
    const data = this.chosenDrawn;
    const shared = {
      data,
      iconAtlas: this.glyphs,
      iconMapping: GLYPH_MAPPING,
      sizeUnits: "pixels",
      getSize: this.glyphSize(zoom, scale),
      getPosition: (one: CameraMarker) => [one[2], one[1]] as [number, number],
    } as const;
    return [
      new IconLayer<CameraMarker>({
        ...shared, id: "camera-chosen-rim",
        getIcon: (one) => `${GLYPH_OF[one[3]] ?? "link"}Rim`,
        getColor: rimOf,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "camera-chosen",
        getIcon: (one) => GLYPH_OF[one[3]] ?? "link",
        getColor: colourOf,
      }),
      ...(grouped ? this.badgeLayers("camera-chosen-group", data, scale, false) : []),
      ringLayer("camera-ring", marker[2], marker[1], frame, RING_PIXELS * scale, ink.ring),
    ];
  }

  owns(layerId: string): boolean {
    return layerId === "cameras" || layerId === "camera-group-badge";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const marker = (info?.object as CameraMarker | undefined) ?? null;
    clearTimeout(this.nameTimer);
    const group = marker ? this.groupOfHead.get(marker[0]) : undefined;
    if (marker && group && group.spots.length > 1) {
      // A group: its ring menu, and no card.
      if (this.hovered) {
        this.hovered = null;
        bus.emit("camera:hover", null);
      }
      this.map.getCanvas().style.cursor = "pointer";
      if (this.hoveredGroup === group.key) return;
      this.hoveredGroup = group.key;
      bus.emit("group:hover", { kind: "camera", key: group.key });
      clearTimeout(this.groupTimer);
      this.groupTimer = undefined;
      if (this.openGroup?.key === group.key) return;
      const key = group.key;
      this.groupTimer = window.setTimeout(() => {
        this.groupTimer = undefined;
        const now = this.groupOfHead.get(key);
        if (now && this.hoveredGroup === key && this.openGroup?.key !== key && !this.map.isMoving()) {
          bus.emit("camera:group", { ...this.groupView(now), via: "hover" });
        }
      }, GROUP_HOVER_MS);
      return;
    }
    // (Leaving a group leaves its ring menu to itself: the pointer may be on its way to it.)
    const wasOnGroup = this.hoveredGroup !== null;
    this.hoveredGroup = null;
    if (wasOnGroup) bus.emit("group:hover", { kind: "camera", key: null });
    clearTimeout(this.groupTimer);
    this.groupTimer = undefined;
    if (!marker) {
      if (wasOnGroup && !this.hovered) this.map.getCanvas().style.cursor = "";
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("camera:hover", null);
      return;
    }
    this.hovered = marker;
    this.pointer = { x: pageX, y: pageY };
    this.map.getCanvas().style.cursor = "pointer";
    this.announceHover();
    const id = marker[0];
    if (this.nameOf(marker) !== null) return;
    // Markers carry no name: it is asked for once the pointer rests on one.
    this.nameTimer = window.setTimeout(() => {
      api.getCamera(id).then((detail) => {
        if (this.names.size >= NAMES_KEPT) this.names.clear();
        this.names.set(id, detail.name ?? "");
        if (this.hovered?.[0] === id) this.announceHover();
      }, () => { /* the card simply stays without a name */ });
    }, NAME_AFTER_MS);
  }

  /** A group of cameras (its ring menu opens on a click): no right-click menu in stage R1 (fleet.ts, Underlay). */
  group(info: PickingInfo): boolean {
    const marker = info.object as CameraMarker | undefined;
    return marker !== undefined && (this.groupOfHead.get(marker[0])?.spots.length ?? 0) > 1;
  }

  /** The camera's name, once it is known (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    const marker = info.object as CameraMarker | undefined;
    return marker ? this.nameOf(marker) : null;
  }

  click(info: PickingInfo): void {
    const marker = info.object as CameraMarker | undefined;
    if (!marker) return;
    const group = this.groupOfHead.get(marker[0]);
    // A group is not a camera: the click opens its ring menu (a tap, too).
    if (group && group.spots.length > 1) bus.emit("camera:group", { ...this.groupView(group), via: "click" });
    else bus.emit("camera:select", { id: marker[0] });
  }

  // For tests and the console (window.__maats.cameras).

  /** Every camera of the area right now (those that share a spot share one drawn marker). */
  list(): CameraMarker[] {
    return this.markers;
  }

  /** The spots right now: the camera whose marker stands for the spot, and every camera of the spot. */
  spots(): Spot[] {
    return this.spotList;
  }

  /**
   * The markers really drawn right now: one per group of spots that lie too
   * close on screen to be told apart (a spot alone is a group of one), with
   * where each is on the page.
   */
  groups(): { key: string; spots: string[][]; ids: string[]; count: number; lat: number; lon: number; x: number; y: number }[] {
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.groupList.map((group) => {
      const at = this.map.project([group.head[2], group.head[1]]);
      return {
        key: group.key, spots: group.spots.map((spot) => spot.ids), ids: group.spots.flatMap((spot) => spot.ids),
        count: group.count, lat: group.head[1], lon: group.head[2],
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  /** How long the last gathering into groups took, in milliseconds. */
  groupingMs(): number {
    return this.groupingTook;
  }

  // Inside.

  private glyphSize(zoom: number, scale: number): number {
    // The live streams shown from zoom 5 keep the smallest size until zoom 9.
    const grown = Math.min(1, Math.max(0, (zoom - CAMERAS_FROM_ZOOM) / 3));
    return (SIZE_FIRST + (SIZE_FULL - SIZE_FIRST) * grown) * scale;
  }

  /** A group's badge: a dark disc with a light rim, and the number of its cameras. */
  private badgeLayers(id: string, data: CameraMarker[], scale: number, pickable: boolean): Layer[] {
    const text = (marker: CameraMarker): string => badgeText(this.groupOfHead.get(marker[0])?.count ?? 0);
    // The same array while the scale stays: deck.gl then has nothing to compare.
    if (this.badgeOffset[0] !== BADGE_OFFSET * scale) this.badgeOffset = [BADGE_OFFSET * scale, -BADGE_OFFSET * scale];
    const offset = this.badgeOffset;
    const shared = {
      data,
      iconAtlas: this.glyphs,
      iconMapping: GLYPH_MAPPING,
      sizeUnits: "pixels",
      getSize: (marker: CameraMarker) => (BADGE_SIZES[text(marker).length] ?? BADGE_SIZES[3]!) * scale,
      getPosition: (marker: CameraMarker) => [marker[2], marker[1]] as [number, number],
      getPixelOffset: offset,
    } as const;
    return [
      new IconLayer<CameraMarker>({ ...shared, id: `${id}-badge-rim`, getIcon: () => "badgeRim", getColor: BADGE_RIM }),
      new IconLayer<CameraMarker>({ ...shared, id: `${id}-badge`, getIcon: () => "badge", getColor: BADGE_FILL, pickable }),
      new TextLayer<CameraMarker>({
        id: `${id}-count`, data,
        getPosition: shared.getPosition,
        getText: text,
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
    ];
  }

  private nameOf(marker: CameraMarker): string | null {
    return this.names.get(marker[0]) ?? marker[5] ?? null;
  }

  private selectedMarker(): CameraMarker | undefined {
    return this.selected === null ? undefined : this.markers.find((marker) => marker[0] === this.selected);
  }

  /** The marker drawn where the camera on show is: its own spot's, or its group's. */
  private chosenHead(): CameraMarker | undefined {
    const marker = this.selectedMarker();
    if (!marker) return undefined;
    return this.groupOfCamera.get(marker[0])?.head ?? marker;
  }

  private announceHover(): void {
    const marker = this.hovered;
    if (!marker) return;
    bus.emit("camera:hover", {
      id: marker[0], x: this.pointer.x, y: this.pointer.y, kind: marker[4], mode: marker[3],
      name: this.nameOf(marker), count: this.sizes.get(marker[0]) ?? 1,
    });
  }

  /** What the interface is told about a group: where its marker is on the page, and its spots in ring order. */
  private groupView(group: CameraGroup): CameraGroupView {
    const corner = this.map.getContainer().getBoundingClientRect();
    const at = this.map.project([group.head[2], group.head[1]]);
    const selected = this.selected;
    return {
      key: group.key, x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      count: group.count,
      chosen: selected !== null && group.spots.some((spot) => spot.ids.includes(selected)),
      cameras: group.spots.map((spot) => ({
        id: spot.head[0], kind: spot.head[4], mode: spot.head[3], name: this.nameOf(spot.head), count: spot.ids.length,
      })),
    };
  }

  /**
   * The groups in view, for their keyboard stops: only while the map rests
   * (an empty list the moment it moves), and only when there is something new to say.
   */
  private announceGroups(): void {
    const resting = this.on && !this.map.isMoving() && this.map.getZoom() >= LIVE_CAMERAS_FROM_ZOOM;
    const groups: CameraGroupView[] = [];
    if (resting) {
      const box = viewBox(this.map);
      for (const group of this.groupList) {
        if (group.spots.length > 1 && inBox(group.head[1], group.head[2], box)) groups.push(this.groupView(group));
      }
    }
    if (groups.length === 0 && !this.groupsTold) return;
    this.groupsTold = groups.length > 0;
    bus.emit("camera:groups", { groups });
  }

  /**
   * The ring menu closes when the map is moved by hand, or when its marker has
   * moved away from under it (the map following a ship).
   */
  private closeRingIfMoved(byHand: boolean): void {
    const open = this.openGroup;
    if (!open) return;
    const group = this.groupOfHead.get(open.key);
    let moved = byHand || !group;
    if (!moved && group) {
      const corner = this.map.getContainer().getBoundingClientRect();
      const at = this.map.project([group.head[2], group.head[1]]);
      moved = Math.hypot(corner.left + at.x - open.x, corner.top + at.y - open.y) > RING_DRIFT_PIXELS;
    }
    if (moved) bus.emit("camera:group", null);
  }

  private switchOff(): void {
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    this.asked = null;
    this.hover(null, 0, 0);
    this.setMarkers([], false);
    // A camera on show belongs to the layer: it closes with it.
    if (bus.latest("camera:select")) bus.emit("camera:select", null);
  }

  private setMarkers(markers: CameraMarker[], more: boolean): void {
    if (markers.length === 0 && this.markers.length === 0) {
      this.announce(more);
      return;
    }
    this.markers = markers;
    this.spotList = spotsOf(markers);
    this.regroup(true);
    this.announceGroups();
    this.announce(more);
  }

  /**
   * Gathers the spots into groups for the zoom the map rests at (`force`: the
   * list changed). Nothing is drawn anew when the groups are the same.
   */
  private regroup(force: boolean): void {
    const zoom = this.map.getZoom();
    const scale = mapScale();
    if (!force && zoom === this.groupedZoom && scale === this.groupedScale) return;
    this.groupedZoom = zoom;
    this.groupedScale = scale;
    const started = performance.now();
    const groups = this.spotList.length === 0 ? [] : groupSpots(this.spotList, zoom, GROUP_PIXELS * scale);
    const key = groupsKey(groups);
    this.groupingTook = performance.now() - started;
    if (!force && key === this.groupsKeyNow) return;
    const changed = key !== this.groupsKeyNow;
    this.groupsKeyNow = key;
    this.groupList = groups;
    this.groupOfHead.clear();
    this.groupOfCamera.clear();
    this.sizes.clear();
    for (const group of groups) {
      this.groupOfHead.set(group.key, group);
      this.sizes.set(group.key, group.count);
      for (const spot of group.spots) for (const id of spot.ids) this.groupOfCamera.set(id, group);
    }
    this.heads = groups.map((group) => group.head).sort(drawnFirst);
    this.stacked = this.heads.filter((marker) => (this.groupOfHead.get(marker[0])?.count ?? 1) > 1);
    this.badged = this.heads.filter((marker) => (this.groupOfHead.get(marker[0])?.spots.length ?? 1) > 1);
    // The marker under the pointer may be gone, or no longer the one drawn for its spot.
    if (this.hovered && !this.groupOfHead.has(this.hovered[0])) this.hover(null, 0, 0);
    // A ring menu open on a group that is no longer the same closes.
    if (this.openGroup && changed) {
      const group = this.groupOfHead.get(this.openGroup.key);
      const same = group && group.spots.length === this.openGroup.cameras.length
        && group.spots.every((spot, index) => spot.head[0] === this.openGroup!.cameras[index]!.id);
      if (!same) bus.emit("camera:group", null);
    }
  }

  /** Tells the interface how many cameras are in view and whose they are. */
  private announce(more: boolean): void {
    const box = viewBox(this.map);
    const zoom = this.map.getZoom();
    const inView = this.markers.filter((marker) => markerShows(marker, zoom) && inBox(marker[1], marker[2], box));
    const sources = [...new Set(inView.map((marker) => sourceOfCamera(marker[0])))].sort();
    const told = { count: inView.length, more, sources };
    if (JSON.stringify(bus.latest("cameras:shown")) !== JSON.stringify(told)) bus.emit("cameras:shown", told);
  }

  /** The view or the lists changed: decides whether the engine must be asked again. */
  private consider(): void {
    if (!this.on) return;
    const zoom = this.map.getZoom();
    if (zoom < LIVE_CAMERAS_FROM_ZOOM) {
      // Nothing is drawn or asked for out here; what was fetched is dropped.
      this.asked = null;
      this.setMarkers([], false);
      return;
    }
    // Zoomed out past 9: only the live streams stay (the engine is asked again below).
    this.dropHidden();
    this.announce(this.asked?.more ?? false);
    const box = viewBox(this.map);
    const asked = this.asked;
    const needed = asked === null
      || asked.sources !== this.sourcesKey
      // From zoom 9 every camera is wanted; under it only the live streams.
      || (asked.zoom >= CAMERAS_FROM_ZOOM) !== (zoom >= CAMERAS_FROM_ZOOM)
      || !boxInside(box, asked.box)
      // The engine held cameras back: a closer or a moved view may be given the others.
      || (asked.more && (this.map.getZoom() > asked.zoom + 0.25 || !boxInside(box, asked.view)))
      || performance.now() - asked.at > ASK_AGAIN_MS;
    if (needed) this.askSoon(Math.max(0, this.askedAt + ASK_GAP_MS - performance.now()));
  }

  /** Drops the markers that do not show at the zoom the map is at now (under 9: all but the live streams). */
  private dropHidden(): void {
    const zoom = this.map.getZoom();
    if (zoom >= CAMERAS_FROM_ZOOM || !this.markers.some((marker) => !markerShows(marker, zoom))) return;
    this.setMarkers(this.markers.filter((marker) => markerShows(marker, zoom)), this.asked?.more ?? false);
  }

  private askSoon(wait: number): void {
    if (this.asking || this.askTimer !== undefined) return;
    this.askTimer = window.setTimeout(() => {
      this.askTimer = undefined;
      void this.ask();
    }, wait);
  }

  private async ask(): Promise<void> {
    if (!this.on || this.map.getZoom() < LIVE_CAMERAS_FROM_ZOOM) return;
    const view = viewBox(this.map);
    const box = growBox(view, MARGIN_SHARE);
    const sources = this.sourcesKey;
    this.asking = true;
    this.askedAt = performance.now();
    let failed = false;
    // The zoom the answer is for: the map may zoom across 9 while the engine thinks,
    // and then the answer holds only the live streams (or every camera) all the same.
    const sentZoom = this.map.getZoom();
    try {
      const answer = await api.getCameras(box, sentZoom);
      // Switched off, or zoomed out, while the engine was thinking.
      const zoom = this.map.getZoom();
      if (!this.on || zoom < LIVE_CAMERAS_FROM_ZOOM) return;
      const cameras = Array.isArray(answer?.cameras) ? answer.cameras : [];
      this.asked = { box, view, zoom: sentZoom, more: answer?.more === true, at: performance.now(), sources };
      this.setMarkers(cameras.filter((marker) => markerShows(marker, zoom)), this.asked.more);
    } catch (error) {
      console.warn("could not read the cameras of this area", error);
      failed = true;
    } finally {
      this.asking = false;
    }
    if (failed) this.askSoon(RETRY_MS);
    // The view may have moved on, or the lists changed, while this was under way.
    else if (!boxInside(viewBox(this.map), box) || sources !== this.sourcesKey
      || (this.asked !== null && (this.asked.zoom >= CAMERAS_FROM_ZOOM) !== (this.map.getZoom() >= CAMERAS_FROM_ZOOM))) {
      this.consider();
    }
  }
}
