// The one selected object: its ring, its trail, and the camera that follows it.

import type { Layer } from "@deck.gl/core";
import { PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import { FAR_SIDE } from "./globe";
import { lonDelta } from "./motion";
import type { Ink } from "./palette";
import { I } from "./protocol";
import type { Item } from "./protocol";
import type { FleetStore } from "./store";

const RING_RADIUS_PIXELS = 15;
const TRAIL_WIDTH_PIXELS = 2;
const TRAIL_OPACITY = 200;
const TRAIL_LONGEST = 3000;
/** The camera closes about two thirds of its distance to the object in this many seconds. */
const FOLLOW_SECONDS = 0.3;

const ONE_ROW = [0];

type Fix = readonly [lat: number, lon: number, ts: number];

/** A ring round one object. `frame` makes deck.gl read the position again each frame. */
export function ringLayer(id: string, lon: number, lat: number, frame: number, radiusPixels: number,
  colour: Ink["ring"]): Layer {
  return new ScatterplotLayer({
    id,
    data: ONE_ROW,
    getPosition: () => [lon, lat],
    updateTriggers: { getPosition: frame },
    radiusUnits: "pixels",
    // Facing the viewer: on the ball a ring lying flat would be squeezed thin towards its edge (see globe.ts).
    billboard: true,
    getRadius: radiusPixels,
    filled: false,
    stroked: true,
    lineWidthUnits: "pixels",
    getLineWidth: 2,
    getLineColor: colour,
  });
}

export class Selection {
  id: string | null = null;
  /** True while the camera keeps the selected object in the middle of the map. */
  following = false;

  /**
   * Reports that came in while the engine's record of the trail was still on
   * its way, oldest first; null once the record is in.
   */
  private seen: Fix[] | null = null;
  /**
   * The trail as deck.gl draws it: flat [lon, lat, lon, lat, ...], oldest
   * first, ending in the position shown right now. Longitudes run on past
   * 180 instead of wrapping, so the line never doubles back across the map.
   */
  private path: number[] = [];
  private lastTs = -Infinity;

  /** Selects an object and starts following it. `item` is its last report, if it is known. */
  select(id: string, item: Item | undefined): void {
    this.following = true;
    if (id === this.id) return;
    this.id = id;
    this.seen = [];
    this.rebuild([]);
    if (item) this.addReport(item);
    api.getObject(id).then(
      (detail) => {
        if (this.id !== id) return;
        this.rebuild(detail.trail);
        this.seen = null;
      },
      (error) => {
        console.warn(`no trail for ${id}`, error);
        if (this.id === id) this.seen = null;
      },
    );
  }

  clear(): void {
    this.id = null;
    this.following = false;
    this.seen = null;
    this.rebuild([]);
  }

  /** A new report of the selected object: the trail grows by one point. */
  addReport(item: Item): void {
    const fix: Fix = [item[I.lat], item[I.lon], item[I.ts]];
    this.seen?.push(fix);
    this.extend(fix);
  }

  /** How many points the trail has, the live position included. */
  get trailPoints(): number {
    return this.path.length / 2;
  }

  /** Moves the camera a step towards the object. `seconds` is the time since the last step. */
  follow(map: MapLibreMap, lon: number, lat: number, seconds: number): void {
    const centre = map.getCenter();
    const share = 1 - Math.exp(-seconds / FOLLOW_SECONDS);
    map.jumpTo({
      center: [centre.lng + lonDelta(centre.lng, lon) * share, centre.lat + (lat - centre.lat) * share],
    });
  }

  /** The ring and the trail, for the slot the selected object has this frame. */
  layers(store: FleetStore, slot: number, frame: number, ink: Ink, scale: number): Layer[] {
    const { pos, colour } = store.cols;
    const lon = pos[2 * slot]!, lat = pos[2 * slot + 1]!;
    const path = this.path;
    const end = path.length - 2;
    path[end] = end >= 2 ? path[end - 2]! + lonDelta(path[end - 2]!, lon) : lon;
    path[end + 1] = lat;

    const ring = ringLayer("selection-ring", lon, lat, frame, RING_RADIUS_PIXELS * scale, ink.ring);
    if (path.length < 4) return [ring];
    const trail = new PathLayer<number[]>({
      id: "selection-trail",
      data: [path],
      getPath: (points) => points,
      positionFormat: "XY",
      updateTriggers: { getPath: frame },
      widthUnits: "pixels",
      getWidth: TRAIL_WIDTH_PIXELS * scale,
      getColor: [colour[4 * slot]!, colour[4 * slot + 1]!, colour[4 * slot + 2]!, TRAIL_OPACITY],
      jointRounded: true,
      capRounded: true,
      // On the globe, what lies behind the ball is not drawn through it (docs/ARCHITECTURE.md, "Globe").
      extensions: FAR_SIDE,
    });
    return [trail, ring];
  }

  /** Starts the trail again from the engine's record, then adds what was seen here since. */
  private rebuild(recorded: readonly Fix[]): void {
    // The last pair is the live position; layers() fills it in.
    this.path = [0, 0];
    this.lastTs = -Infinity;
    for (const fix of recorded) this.extend(fix);
    for (const fix of this.seen ?? []) this.extend(fix);
  }

  private extend([lat, lon, ts]: Fix): void {
    if (ts <= this.lastTs) return;
    this.lastTs = ts;
    const path = this.path;
    const end = path.length - 2;
    const continued = end >= 2 ? path[end - 2]! + lonDelta(path[end - 2]!, lon) : lon;
    path.splice(end, 0, continued, lat);
    if (path.length > 2 * TRAIL_LONGEST) path.splice(0, 2);
  }
}
