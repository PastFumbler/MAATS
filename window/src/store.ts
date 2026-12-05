// Every known ship (or every known plane) in typed arrays, and the per-frame
// step that turns sparse reports into smooth positions. One store per kind, so
// each deck.gl layer reads its arrays directly. Pure: no DOM, no WebGL.

import {
  carriedSeconds, carryCap, destination, lonDelta, offsetBetween, opacityAt, ratesFor,
  slideWeight, SLIDE_SECONDS, travelled,
} from "./motion";
import type { LatLon, Offset, Rates } from "./motion";
import { classColour } from "./palette";
import { altitudeBand, bandAt, bandIndex, cleanKind, kindAt, kindIndex } from "./planefilterlogic";
import { drawnMetres, GENERIC, shapeAt, shapeIndex } from "./planeshapelogic";
import type { PlaneShape } from "./planeshapelogic";
import { I, KIND_SHIP } from "./protocol";
import type { AltitudeBand, Item, PlaneKind } from "./protocol";

/** [west, south, east, north]; west greater than east means it spans the 180 degree line. */
export type Bbox = readonly [number, number, number, number];

/** A ship's drawn size when its report carries none, in metres (a plane's: planeshapelogic.ts, TYPICAL_SPAN_M). */
const DEFAULT_SHIP_SIZE_M = 60;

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
    // A ship's facts for the filter (ITEM positions 13 and 14): the AIS type
    // number (0: not reported) and the AIS class (0 not known, 1 A, 2 B).
    // A plane's (planefilterlogic.ts): its kind (position 15) and its
    // altitude band (from position 11), each 0 when not known.
    type: new Uint8Array(capacity),
    aisClass: new Uint8Array(capacity),
    // A plane's shape (ITEM position 16), as its index in PLANE_SHAPES of
    // planeshapelogic.ts: what layers.ts draws it as. Ships leave it at 0.
    shape: new Uint8Array(capacity),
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
/** Every column and its width: moving an object to another slot moves it in each. */
const COLUMNS = (Object.keys(allocate(0)) as ColumnName[]).map((name) => [name, WIDTH[name] ?? 1] as const);
type Column = Float64Array | Float32Array | Uint8Array;

/** The columns as a plain list, for moving objects between slots without looking each one up by name. */
function columnList(cols: Columns): { one: Column[]; wide: [Column, number][] } {
  const one: Column[] = [], wide: [Column, number][] = [];
  for (const [name, width] of COLUMNS) {
    if (width === 1) one.push(cols[name]);
    else wide.push([cols[name], width]);
  }
  return { one, wide };
}

/** The values of the `aisClass` column, as the wire writes them. */
export const AIS_CLASSES = [null, "A", "B"] as const;

const nullable = (value: number | null): number => value ?? NaN;
const orNull = (value: number): number | null => (Number.isNaN(value) ? null : value);

export class FleetStore {
  readonly kind: 0 | 1;
  /** Number of objects; they occupy slots 0 to count - 1 with no gaps. */
  count = 0;
  /**
   * Objects drawn: they occupy slots 0 to shown - 1. Those after (ships or
   * planes their filter holds back) still move in the store, but are not
   * drawn, pointed at, labelled or counted in view. Everything is shown until
   * setShown or partition says otherwise.
   */
  shown = 0;
  /** Goes up whenever an object is added, removed or moved to another slot. */
  slotsVersion = 0;
  /** Goes up whenever colour, rotation or size of any slot changes. */
  lookVersion = 0;
  /** Goes up whenever an object is added or removed, or a ship's facts for the filter change. */
  factsVersion = 0;
  /** Goes up whenever a plane's shape changes in its slot (slotsVersion tells of slots that move). */
  shapesVersion = 0;
  /**
   * Whether the engine sends planes' shapes at all (any plane report with
   * position 16). An engine older than the shapes sends 16 positions, and
   * itemAt then gives 16 too, so the hover card leaves "Shape" out as the
   * details panel does.
   */
  shapesSent = false;
  cols: Columns;

  private columns: ReturnType<typeof columnList>;
  private capacity: number;
  private readonly cap: number;
  private readonly ids: string[] = [];
  private readonly names: (string | null)[] = [];
  /**
   * A ship's flag and registry (ITEM positions 12 and 15); a plane's airline
   * (12) and country (14), with its type code (13) in `codes`. Null when not known.
   */
  private readonly flags: (string | null)[] = [];
  private readonly registries: (string | null)[] = [];
  private readonly codes: (string | null)[] = [];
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
    this.columns = columnList(this.cols);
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

  flagAt(slot: number): string | null {
    return this.flags[slot] ?? null;
  }

  registryAt(slot: number): string | null {
    return this.registries[slot] ?? null;
  }

  aisClassAt(slot: number): "A" | "B" | null {
    return AIS_CLASSES[this.cols.aisClass[slot]!] ?? null;
  }

  /** A plane's facts for the plane filter (docs/ARCHITECTURE.md, "Plane filters"). */
  airlineAt(slot: number): string | null {
    return this.flags[slot] ?? null;
  }

  typeCodeAt(slot: number): string | null {
    return this.codes[slot] ?? null;
  }

  countryAt(slot: number): string | null {
    return this.registries[slot] ?? null;
  }

  planeKindAt(slot: number): PlaneKind | null {
    return kindAt(this.cols.type[slot]!);
  }

  bandAt(slot: number): AltitudeBand | null {
    return bandAt(this.cols.aisClass[slot]!);
  }

  /** What a plane is drawn as ("Plane shapes"); "generic" when not known. */
  shapeAt(slot: number): PlaneShape {
    return shapeAt(this.cols.shape[slot]!);
  }

  /** The last report of a slot, in wire form (with the four facts of a ship or a plane). */
  itemAt(slot: number): Item {
    const c = this.cols;
    const item: Item = [this.ids[slot]!, this.kind, c.lat[slot]!, c.lon[slot]!, c.speed[slot]!,
      orNull(c.course[slot]!), c.ts[slot]!, orNull(c.heading[slot]!), c.cls[slot]!,
      this.names[slot] ?? null, orNull(c.size[slot]!), orNull(c.alt[slot]!)];
    if (this.kind === KIND_SHIP) {
      item.push(this.flagAt(slot), c.type[slot]!, this.aisClassAt(slot), this.registryAt(slot));
    } else {
      const shape = c.shape[slot]!;
      item.push(this.airlineAt(slot), this.typeCodeAt(slot), this.countryAt(slot), this.planeKindAt(slot));
      if (this.shapesSent) item.push(shape === GENERIC ? null : shapeAt(shape));
    }
    return item;
  }

  /**
   * Takes in a report and returns the object's slot. A known object keeps the
   * position it is shown at this instant and slides from there onto its new
   * track; a new one simply appears (among the shown).
   */
  apply(item: Item, now: number): number {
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
    if (this.kind === KIND_SHIP) this.takeFacts(slot, item, known);
    else this.takePlaneFacts(slot, item, known);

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
    // A plane is drawn as big as its wingspan makes its shape (docs/ARCHITECTURE.md, "Plane shapes").
    cols.metres[slot] = this.kind === KIND_SHIP ? size ?? DEFAULT_SHIP_SIZE_M : drawnMetres(size, cols.shape[slot]!);
    this.lookVersion++;

    this.advance(now, slot, slot + 1);
    return slot;
  }

  /** A ship's four facts from its report: flag, type (0 to 99, else 0), class and registry. */
  private takeFacts(slot: number, item: Item, known: boolean): void {
    const flag = typeof item[I.flag] === "string" ? item[I.flag] as string : null;
    const number = item[I.type];
    const type = typeof number === "number" && Number.isInteger(number) && number >= 0 && number <= 99 ? number : 0;
    const given = item[I.aisClass];
    const aisClass = given === "A" ? 1 : given === "B" ? 2 : 0;
    const registry = typeof item[I.registry] === "string" ? item[I.registry] as string : null;
    const cols = this.cols;
    if (!known || this.flags[slot] !== flag || cols.type[slot] !== type || cols.aisClass[slot] !== aisClass
      || this.registries[slot] !== registry) this.factsVersion++;
    this.flags[slot] = flag;
    cols.type[slot] = type;
    cols.aisClass[slot] = aisClass;
    this.registries[slot] = registry;
  }

  /**
   * A plane's four facts from its report (airline, type code, country, kind;
   * null when not sent or not text) and its altitude band. The band changes
   * as the plane climbs: that too is a change of its facts.
   */
  private takePlaneFacts(slot: number, item: Item, known: boolean): void {
    const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
    const airline = text(item[I.airline]);
    const code = text(item[I.typeCode]);
    const country = text(item[I.country]);
    const kind = kindIndex(cleanKind(item[I.planeKind]));
    const band = bandIndex(altitudeBand(item[I.alt]));
    const cols = this.cols;
    // The shape is no fact for the filter: it only decides how the plane is drawn.
    const shape = shapeIndex(item[I.planeShape]);
    if (item.length > I.planeShape) this.shapesSent = true;
    if (!known || cols.shape[slot] !== shape) this.shapesVersion++;
    cols.shape[slot] = shape;
    if (!known || this.flags[slot] !== airline || this.codes[slot] !== code || this.registries[slot] !== country
      || cols.type[slot] !== kind || cols.aisClass[slot] !== band) this.factsVersion++;
    this.flags[slot] = airline;
    this.codes[slot] = code;
    this.registries[slot] = country;
    cols.type[slot] = kind;
    cols.aisClass[slot] = band;
  }

  /**
   * Shows or hides an object: it moves across the line between the shown
   * slots and the others (it changes places with the first or last shown one).
   * Returns its slot afterwards.
   */
  setShown(slot: number, on: boolean): number {
    if (on === slot < this.shown) return slot;
    const target = on ? this.shown : this.shown - 1;
    if (target !== slot) this.swap(slot, target);
    this.shown += on ? 1 : -1;
    this.slotsVersion++;
    this.lookVersion++;
    return target;
  }

  /**
   * Puts every object `keep` says yes to in the first slots and the others
   * after them, for a change of the filter: one pass to judge, then only the
   * objects on the wrong side change places, two at a time (a tick that hides
   * one flag moves only the ships of that flag). Nothing is drawn or counted
   * in between.
   */
  partition(keep: (slot: number) => boolean): void {
    const n = this.count;
    const yes = new Uint8Array(n);
    let kept = 0;
    for (let i = 0; i < n; i++) {
      if (keep(i)) {
        yes[i] = 1;
        kept++;
      }
    }
    let moved = false;
    // As many hidden ones stand before the line as shown ones after it: they change places in pairs.
    for (let front = 0, back = kept; ; front++, back++) {
      while (front < kept && yes[front]) front++;
      while (back < n && !yes[back]) back++;
      if (front >= kept || back >= n) break;
      this.swap(front, back);
      moved = true;
    }
    if (moved || this.shown !== kept) {
      this.shown = kept;
      this.slotsVersion++;
      this.lookVersion++;
    }
  }

  /** Forgets an object. The last slot moves into the gap so the arrays stay dense. */
  remove(id: string): boolean {
    let slot = this.slots.get(id);
    if (slot === undefined) return false;
    // A shown object first leaves the shown slots, so that they stay together.
    if (slot < this.shown) slot = this.setShown(slot, false);
    const last = this.count - 1;
    if (slot !== last) {
      for (const [name, width] of COLUMNS) {
        const column = this.cols[name];
        column.copyWithin(slot * width, last * width, (last + 1) * width);
      }
      const moved = this.ids[last]!;
      this.ids[slot] = moved;
      this.names[slot] = this.names[last]!;
      this.flags[slot] = this.flags[last] ?? null;
      this.registries[slot] = this.registries[last] ?? null;
      this.codes[slot] = this.codes[last] ?? null;
      this.slots.set(moved, slot);
    }
    this.ids.length = last;
    this.names.length = last;
    this.flags.length = last;
    this.registries.length = last;
    this.codes.length = last;
    this.slots.delete(id);
    this.count = last;
    this.slotsVersion++;
    this.lookVersion++;
    this.factsVersion++;
    return true;
  }

  clear(): void {
    if (this.count === 0) return;
    this.ids.length = 0;
    this.names.length = 0;
    this.flags.length = 0;
    this.registries.length = 0;
    this.codes.length = 0;
    this.slots.clear();
    this.count = 0;
    this.shown = 0;
    this.slotsVersion++;
    this.lookVersion++;
    this.factsVersion++;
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

  /**
   * How many objects are shown inside the box (positions as of the last advance). Hidden ones are not counted.
   * `seen`, if given, must also say yes: on the globe, the side of the ball facing the viewer.
   */
  countInView(box: Bbox, seen?: (lon: number, lat: number) => boolean): number {
    let total = 0;
    const pos = this.cols.pos;
    for (let i = 0; i < this.shown; i++) {
      if (this.inBox(i, box) && (!seen || seen(pos[2 * i]!, pos[2 * i + 1]!))) total++;
    }
    return total;
  }

  /** Shown slots inside the box, at most `limit` of them, appended to `out`. */
  slotsInView(box: Bbox, limit: number, out: number[]): number[] {
    for (let i = 0; i < this.shown && out.length < limit; i++) {
      if (this.inBox(i, box)) out.push(i);
    }
    return out;
  }

  /** Whether one slot lies inside the box (position as of the last advance). */
  inBox(slot: number, box: Bbox): boolean {
    const lon = this.cols.pos[2 * slot]!, lat = this.cols.pos[2 * slot + 1]!;
    if (lat < box[1] || lat > box[3]) return false;
    return box[0] <= box[2] ? lon >= box[0] && lon <= box[2] : lon >= box[0] || lon <= box[2];
  }

  private add(id: string): number {
    if (this.count === this.capacity) this.grow();
    let slot = this.count++;
    this.ids[slot] = id;
    this.names[slot] = null;
    this.flags[slot] = null;
    this.registries[slot] = null;
    this.codes[slot] = null;
    this.slots.set(id, slot);
    this.slotsVersion++;
    this.factsVersion++;
    // A newcomer is shown until told otherwise: it joins the end of the shown slots.
    slot = this.setShown(slot, true);
    // A reused slot may still hold the offset of whatever was here before.
    this.cols.offA[slot] = 0;
    this.cols.offB[slot] = 0;
    return slot;
  }

  /** Two objects change slots. */
  private swap(a: number, b: number): void {
    const { one, wide } = this.columns;
    for (let c = 0; c < one.length; c++) {
      const column = one[c]!;
      const x = column[a]!;
      column[a] = column[b]!;
      column[b] = x;
    }
    for (let c = 0; c < wide.length; c++) {
      const [column, width] = wide[c]!;
      for (let k = 0; k < width; k++) {
        const x = column[a * width + k]!;
        column[a * width + k] = column[b * width + k]!;
        column[b * width + k] = x;
      }
    }
    const { ids, names, flags, registries, codes } = this;
    const id = ids[a]!;
    ids[a] = ids[b]!;
    ids[b] = id;
    const name = names[a]!;
    names[a] = names[b]!;
    names[b] = name;
    const flag = flags[a]!;
    flags[a] = flags[b]!;
    flags[b] = flag;
    const registry = registries[a]!;
    registries[a] = registries[b]!;
    registries[b] = registry;
    const code = codes[a] ?? null;
    codes[a] = codes[b] ?? null;
    codes[b] = code;
    this.slots.set(ids[a], a);
    this.slots.set(ids[b], b);
  }

  private grow(): void {
    const bigger = allocate(this.capacity * 2);
    for (const name of Object.keys(bigger) as ColumnName[]) {
      (bigger[name] as Float64Array).set(this.cols[name] as Float64Array);
    }
    this.cols = bigger;
    this.columns = columnList(bigger);
    this.capacity *= 2;
  }
}
