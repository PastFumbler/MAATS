// Every known ship (or every known plane) in typed arrays, and the per-frame
// step that turns sparse reports into smooth positions. One store per kind, so
// each deck.gl layer reads its arrays directly. Pure: no DOM, no WebGL.

import {
  carriedSeconds, carryCap, destination, lonDelta, offsetBetween, opacityAt, ratesFor,
  slideWeight, SLIDE_SECONDS, travelled,
} from "./motion";
import type { LatLon, Offset, Rates } from "./motion";
import { classColour } from "./palette";
import { KIND_SHIP } from "./protocol";
import type { Item } from "./protocol";

/** [west, south, east, north]; west greater than east means it spans the 180 degree line. */
export type Bbox = readonly [number, number, number, number];

/** Drawn size when a report carries none, in metres. */
const DEFAULT_SIZE_M = [60, 35] as const;

function allocate(capacity: number) {
  return {
    // The last report. NaN stands for null in course, heading, size and alt.
    lat: new Float64Array(capacity),
    lon: new Float64Array(capacity),
    ts: new Float64Array(capacity),
    speed: new Float64Array(capacity),
    course: new Float64Array(capacity),
    heading: new Float64Array(capacity),
    size: new Float64Array(capacity),
    alt: new Float64Array(capacity),
    cls: new Uint8Array(capacity),
    // Derived from the report: the curve it travels along, or the polar flag
    // (see motion.ratesFor).
    vLat: new Float64Array(capacity),
    vLon: new Float64Array(capacity),
    aLat: new Float64Array(capacity),
    aLon: new Float64Array(capacity),
    polar: new Uint8Array(capacity),
    // The slide: when the report arrived (engine clock) and how far the shown
    // position then was from the new track. Ordinary slots keep that offset as
    // degrees of latitude and longitude; polar slots as metres and a bearing.
    slideAt: new Float64Array(capacity),
    offA: new Float64Array(capacity),
    offB: new Float64Array(capacity),
    // What deck.gl reads: [lon, lat] pairs, RGBA, rotation in degrees
    // anticlockwise, and size in metres.
    pos: new Float64Array(capacity * 2),
    colour: new Uint8Array(capacity * 4),
    angle: new Float32Array(capacity),
    metres: new Float32Array(capacity),
  };
}

type Columns = ReturnType<typeof allocate>;
type ColumnName = keyof Columns;
const WIDTH: Partial<Record<ColumnName, number>> = { pos: 2, colour: 4 };

const nullable = (value: number | null): number => value ?? NaN;
const orNull = (value: number): number | null => (Number.isNaN(value) ? null : value);

export class FleetStore {
  readonly kind: 0 | 1;
  /** Number of objects; they occupy slots 0 to count - 1 with no gaps. */
  count = 0;
  /** Goes up whenever an object is added, removed or moved to another slot. */
  slotsVersion = 0;
  /** Goes up whenever colour, rotation or size of any slot changes. */
  lookVersion = 0;
  cols: Columns;

  private capacity: number;
  private readonly cap: number;
  private readonly ids: string[] = [];
  private readonly names: (string | null)[] = [];
  private readonly slots = new Map<string, number>();
  // Scratch values, so that the per-frame step allocates nothing.
  private readonly point: LatLon = { lat: 0, lon: 0 };
  private readonly rates: Rates = { vLat: 0, vLon: 0, aLat: 0, aLon: 0, polar: false };
  private readonly offset: Offset = { distance: 0, bearing: 0 };

  constructor(kind: 0 | 1, capacity = 1024) {
    this.kind = kind;
    this.cap = carryCap(kind);
    this.capacity = capacity;
    this.cols = allocate(capacity);
  }

  slotOf(id: string): number | undefined {
    return this.slots.get(id);
  }

  idAt(slot: number): string {
    return this.ids[slot]!;
  }

  nameAt(slot: number): string | null {
    return this.names[slot] ?? null;
  }

  /** The last report of a slot, in wire form. */
  itemAt(slot: number): Item {
    const c = this.cols;
    return [this.ids[slot]!, this.kind, c.lat[slot]!, c.lon[slot]!, c.speed[slot]!,
      orNull(c.course[slot]!), c.ts[slot]!, orNull(c.heading[slot]!), c.cls[slot]!,
      this.names[slot] ?? null, orNull(c.size[slot]!), orNull(c.alt[slot]!)];
  }

  /**
   * Takes in a report. A known object keeps the position it is shown at this
   * instant and slides from there onto its new track; a new one simply appears.
   */
  apply(item: Item, now: number): void {
    const [id, , lat, lon, speed, course, ts, heading, cls, name, size, alt] = item;
    let slot = this.slots.get(id);
    let shownLat = 0, shownLon = 0;
    const known = slot !== undefined;
    if (slot === undefined) {
      slot = this.add(id);
    } else {
      this.advance(now, slot, slot + 1);
      shownLon = this.cols.pos[2 * slot]!;
      shownLat = this.cols.pos[2 * slot + 1]!;
    }

    const cols = this.cols;
    cols.lat[slot] = lat;
    cols.lon[slot] = lon;
    cols.ts[slot] = ts;
    cols.speed[slot] = speed;
    cols.course[slot] = nullable(course);
    cols.heading[slot] = nullable(heading);
    cols.size[slot] = nullable(size);
    cols.alt[slot] = nullable(alt);
    cols.cls[slot] = cls;
    this.names[slot] = name;

    const rates = ratesFor(lat, lon, speed, course, this.cap, this.rates);
    cols.vLat[slot] = rates.vLat;
    cols.vLon[slot] = rates.vLon;
    cols.aLat[slot] = rates.aLat;
    cols.aLon[slot] = rates.aLon;
    cols.polar[slot] = rates.polar ? 1 : 0;

    cols.slideAt[slot] = -Infinity;
    if (known) {
      // Where the new track is right now, and how far the shown position is from it.
      this.advance(now, slot, slot + 1);
      const trackLon = cols.pos[2 * slot]!, trackLat = cols.pos[2 * slot + 1]!;
      if (rates.polar) {
        const offset = offsetBetween(trackLat, trackLon, shownLat, shownLon, this.offset);
        cols.offA[slot] = offset.distance;
        cols.offB[slot] = offset.bearing;
      } else {
        cols.offA[slot] = shownLat - trackLat;
        cols.offB[slot] = lonDelta(trackLon, shownLon);
      }
      cols.slideAt[slot] = now;
    }

    const [r, g, b] = classColour(this.kind, cls);
    cols.colour[4 * slot] = r;
    cols.colour[4 * slot + 1] = g;
    cols.colour[4 * slot + 2] = b;
    // deck.gl turns anticlockwise, compass angles turn clockwise.
    cols.angle[slot] = -(heading ?? course ?? 0);
    cols.metres[slot] = size ?? DEFAULT_SIZE_M[this.kind];
    this.lookVersion++;

    this.advance(now, slot, slot + 1);
  }

  /** Forgets an object. The last slot moves into the gap so the arrays stay dense. */
  remove(id: string): boolean {
    const slot = this.slots.get(id);
    if (slot === undefined) return false;
    const last = this.count - 1;
    if (slot !== last) {
      for (const name of Object.keys(this.cols) as ColumnName[]) {
        const width = WIDTH[name] ?? 1;
        const column = this.cols[name];
        column.copyWithin(slot * width, last * width, (last + 1) * width);
      }
      const moved = this.ids[last]!;
      this.ids[slot] = moved;
      this.names[slot] = this.names[last]!;
      this.slots.set(moved, slot);
    }
    this.ids.length = last;
    this.names.length = last;
    this.slots.delete(id);
    this.count = last;
    this.slotsVersion++;
    this.lookVersion++;
    return true;
  }

  clear(): void {
    if (this.count === 0) return;
    this.ids.length = 0;
    this.names.length = 0;
    this.slots.clear();
    this.count = 0;
    this.slotsVersion++;
    this.lookVersion++;
  }

  /**
   * Writes the position and opacity every slot in [from, to) has at engine
   * time `now`. Called for all slots once per frame: keep it free of
   * allocation and, outside the polar branch, of trigonometry.
   */
  advance(now: number, from = 0, to = this.count): void {
    const c = this.cols, cap = this.cap, fadeFrom = 3 * cap, point = this.point;
    // A ship that reported itself stopped is still where it said, however old
    // the report: moored ships report rarely, and are not dimmed for it.
    const stoppedStayLit = this.kind === KIND_SHIP;
    let lookChanged = false;
    for (let i = from; i < to; i++) {
      const age = now - c.ts[i]!;
      const seconds = carriedSeconds(age, cap);
      const since = now - c.slideAt[i]!;
      const weight = since < SLIDE_SECONDS ? slideWeight(since) : 0;
      let lat: number, lon: number;
      if (c.polar[i]) {
        travelled(c.lat[i]!, c.lon[i]!, c.speed[i]!, c.course[i]!, seconds, point);
        if (weight > 0) destination(point.lat, point.lon, c.offB[i]!, c.offA[i]! * weight, point);
        lat = point.lat;
        lon = point.lon;
      } else {
        lat = c.lat[i]! + (c.vLat[i]! + c.aLat[i]! * seconds) * seconds + c.offA[i]! * weight;
        lon = c.lon[i]! + (c.vLon[i]! + c.aLon[i]! * seconds) * seconds + c.offB[i]! * weight;
        if (lon >= 180) lon -= 360;
        else if (lon < -180) lon += 360;
      }
      c.pos[2 * i] = lon;
      c.pos[2 * i + 1] = lat;

      const lit = age < fadeFrom || (stoppedStayLit && c.vLat[i] === 0 && c.vLon[i] === 0);
      const alpha = lit ? 255 : Math.round(255 * opacityAt(age, cap));
      if (c.colour[4 * i + 3] !== alpha) {
        c.colour[4 * i + 3] = alpha;
        lookChanged = true;
      }
    }
    if (lookChanged) this.lookVersion++;
  }

  /** How many objects are shown inside the box (positions as of the last advance). */
  countInView(box: Bbox): number {
    let total = 0;
    for (let i = 0; i < this.count; i++) if (this.inBox(i, box)) total++;
    return total;
  }

  /** Slots shown inside the box, at most `limit` of them, appended to `out`. */
  slotsInView(box: Bbox, limit: number, out: number[]): number[] {
    for (let i = 0; i < this.count && out.length < limit; i++) {
      if (this.inBox(i, box)) out.push(i);
    }
    return out;
  }

  private inBox(slot: number, box: Bbox): boolean {
    const lon = this.cols.pos[2 * slot]!, lat = this.cols.pos[2 * slot + 1]!;
    if (lat < box[1] || lat > box[3]) return false;
    return box[0] <= box[2] ? lon >= box[0] && lon <= box[2] : lon >= box[0] || lon <= box[2];
  }

  private add(id: string): number {
    if (this.count === this.capacity) this.grow();
    const slot = this.count++;
    this.ids[slot] = id;
    this.slots.set(id, slot);
    // A reused slot may still hold the offset of whatever was here before.
    this.cols.offA[slot] = 0;
    this.cols.offB[slot] = 0;
    this.slotsVersion++;
    return slot;
  }

  private grow(): void {
    const bigger = allocate(this.capacity * 2);
    for (const name of Object.keys(bigger) as ColumnName[]) {
      (bigger[name] as Float64Array).set(this.cols[name] as Float64Array);
    }
    this.cols = bigger;
    this.capacity *= 2;
  }
}
