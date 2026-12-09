// Contour lines from the terrain pack's own heights (docs/ARCHITECTURE.md,
// "Terrain", "The contour lines, inside the page policy"), and depth contours
// from the seabed pack's depths ("Seabed (Map library)": the same work, the
// levels below the sea, 0 m left out). The project's own
// small code on the plan of maplibre-contour (which is not in the project):
// terrarium pixels to metres, marching squares on a grid of heights, the
// pieces joined into lines, and the lines written as a Mapbox Vector Tile
// that MapLibre draws like any other. Pure: no DOM, no network, so it runs in
// the contour worker and in the tests.

import type { Pack } from "./protocol";

/** The vector tile's one layer, and its size. */
export const CONTOUR_LAYER = "contours";
export const EXTENT = 4096;
/** Cells on a side of a tile's grid of heights (a 512-pixel tile: every second pixel). */
export const GRID = 256;
/** Decoded tiles kept, per maker: each GRID x GRID heights (256 kB). */
export const KEEP_TILES = 48;

/** Metres above the sea of one terrarium pixel. */
export function terrarium(red: number, green: number, blue: number): number {
  return red * 256 + green + blue / 256 - 32768;
}

/**
 * The interval of the lines worked out for a tile of zoom `z`, when the
 * terrain pack's deepest zoom is `deepest`: 500 m to zoom 6, 200 m at 7 and 8,
 * 100 m from 9. The pack's deepest tiles get 100 m whatever their zoom: the
 * map enlarges them beyond it, and the style shows only every 200 m until
 * zoom 9 anyway.
 */
export function contourStep(z: number, deepest: number): number {
  if (z >= 9 || z >= deepest) return 100;
  if (z >= 7) return 200;
  return 500;
}

/**
 * The interval of the depth contours of a seabed tile of zoom `z`: every
 * 1,000 m to zoom 4, every 200 m from zoom 5 (the style marks every 1,000 m
 * as an index line).
 */
export function seaContourStep(z: number): number {
  return z >= 5 ? 200 : 1000;
}

/**
 * The address of the contour tiles of a terrain pack, as the style names it (no host: nothing leaves the page);
 * of a seabed pack's depth contours with `sea`: "contour://seabed-z7.pmtiles@123/sea/{z}/{x}/{y}".
 */
export function contourUrl(pack: Pick<Pack, "file" | "bytes">, sea = false): string {
  return `contour://${encodeURIComponent(pack.file)}@${pack.bytes}${sea ? "/sea" : ""}/{z}/{x}/{y}`;
}

/** The pack file, its size, the tile and whether it is of depths, read back from a contour address; null for anything else. */
export function readContourUrl(url: string): { file: string; bytes: number; z: number; x: number; y: number; sea: boolean } | null {
  const found = /^contour:\/\/([\w.%-]{1,200})@(\d{1,15})(\/sea)?\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})$/.exec(url);
  if (!found) return null;
  let file: string;
  try {
    file = decodeURIComponent(found[1]!);
  } catch {
    return null;
  }
  if (!/^[\w.-]{1,120}\.pmtiles$/.test(file)) return null;
  const [z, x, y] = [Number(found[4]), Number(found[5]), Number(found[6])];
  if (z > 24 || x >= 2 ** z || y >= 2 ** z) return null;
  return { file, bytes: Number(found[2]), z, x, y, sea: found[3] !== undefined };
}

/**
 * A decoded RGBA tile of `width` pixels, sampled to GRID x GRID heights (every
 * width/GRID-th pixel, starting at the first).
 */
export function sampleTile(rgba: ArrayLike<number>, width: number): Float32Array {
  const heights = new Float32Array(GRID * GRID);
  for (let row = 0; row < GRID; row++) {
    const y = Math.min(width - 1, Math.floor((row * width) / GRID));
    for (let column = 0; column < GRID; column++) {
      const x = Math.min(width - 1, Math.floor((column * width) / GRID));
      const at = (y * width + x) * 4;
      heights[row * GRID + column] = terrarium(rgba[at]!, rgba[at + 1]!, rgba[at + 2]!);
    }
  }
  return heights;
}

/**
 * The (GRID + 1)^2 grid of a tile: its own heights, plus the first column of
 * the tile to the right, the first row of the tile below and the first height
 * of the tile below-right, so the lines of two tiles meet. A missing
 * neighbour (the sea, or the edge of the world) repeats the tile's own edge.
 */
export function assembleGrid(centre: Float32Array, right: Float32Array | null, below: Float32Array | null,
  corner: Float32Array | null): Float32Array {
  const size = GRID + 1;
  const grid = new Float32Array(size * size);
  for (let row = 0; row < GRID; row++) {
    grid.set(centre.subarray(row * GRID, row * GRID + GRID), row * size);
    grid[row * size + GRID] = right ? right[row * GRID]! : centre[row * GRID + GRID - 1]!;
  }
  for (let column = 0; column < GRID; column++) {
    grid[GRID * size + column] = below ? below[column]! : grid[(GRID - 1) * size + column]!;
  }
  grid[GRID * size + GRID] = corner ? corner[0]!
    : below ? below[GRID - 1]! : right ? right[(GRID - 1) * GRID]! : centre[GRID * GRID - 1]!;
  return grid;
}

interface Piece { points: number[]; head: number; tail: number }

/** Joins the pieces of one height into lines, whichever way round they come. */
class Joiner {
  private heads = new Map<number, Piece>();
  private tails = new Map<number, Piece>();
  readonly lines: number[][] = [];

  add(a: number, ax: number, ay: number, b: number, bx: number, by: number): void {
    let first = this.tails.get(a);
    let firstAtTail = true;
    if (!first) {
      first = this.heads.get(a);
      firstAtTail = false;
    }
    let second = this.heads.get(b);
    let secondAtHead = true;
    if (!second) {
      second = this.tails.get(b);
      secondAtHead = false;
    }
    if (!first && !second) {
      const piece = { points: [ax, ay, bx, by], head: a, tail: b };
      this.heads.set(a, piece);
      this.tails.set(b, piece);
      return;
    }
    if (first && second === first) {
      // The two ends meet: a closed ring.
      this.forget(first);
      first.points.push(first.points[0]!, first.points[1]!);
      this.lines.push(first.points);
      return;
    }
    if (first && !second) {
      this.extend(first, firstAtTail, a, b, bx, by);
      return;
    }
    if (second && !first) {
      this.extend(second, !secondAtHead, b, a, ax, ay);
      return;
    }
    // Two pieces become one: the first ends at a, the second starts at b.
    this.forget(first!);
    this.forget(second!);
    const left = firstAtTail ? first! : reversed(first!);
    const right = secondAtHead ? second! : reversed(second!);
    const joined = { points: left.points.concat(right.points), head: left.head, tail: right.tail };
    this.heads.set(joined.head, joined);
    this.tails.set(joined.tail, joined);
  }

  /** `piece` has `at` at its tail (atTail) or head: it grows by the point of `next` there. */
  private extend(piece: Piece, atTail: boolean, at: number, next: number, x: number, y: number): void {
    if (atTail) {
      this.tails.delete(at);
      piece.points.push(x, y);
      piece.tail = next;
      this.tails.set(next, piece);
    } else {
      this.heads.delete(at);
      piece.points.unshift(x, y);
      piece.head = next;
      this.heads.set(next, piece);
    }
  }

  private forget(piece: Piece): void {
    this.heads.delete(piece.head);
    this.tails.delete(piece.tail);
  }

  /** Every line: the closed rings and the open lines that reach the edge of the tile. */
  all(): number[][] {
    const open = new Set(this.heads.values());
    return [...this.lines, ...[...open].map((piece) => piece.points)];
  }
}

function reversed(piece: Piece): Piece {
  const points: number[] = [];
  for (let at = piece.points.length - 2; at >= 0; at -= 2) points.push(piece.points[at]!, piece.points[at + 1]!);
  return { points, head: piece.tail, tail: piece.head };
}

/**
 * Marching squares: the lines of every multiple of `step` metres (above sea
 * level; with `sea`, below it, 0 m left out: the coast is the street map's)
 * through a square grid of `size` x `size` heights, in grid units
 * (0 to size - 1). A corner counts as above a height when it is higher; the
 * two ambiguous cases are decided by the average of the cell.
 */
export function isolines(grid: Float32Array, size: number, step: number, sea = false): Map<number, number[][]> {
  const joiners = new Map<number, Joiner>();
  const cells = size - 1;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const at = y * size + x;
      const tl = grid[at]!, tr = grid[at + 1]!, bl = grid[at + size]!, br = grid[at + size + 1]!;
      const low = Math.min(tl, tr, bl, br), high = Math.max(tl, tr, bl, br);
      if (!(high > low)) continue;                            // flat, or not a number
      const first = sea ? Math.ceil(low / step) * step : Math.max(step, Math.ceil(low / step) * step);
      const last = sea ? Math.min(high, 0) : high;
      for (let level = first; level < last; level += step) {
        if (level < low) continue;
        const index = (tl > level ? 8 : 0) | (tr > level ? 4 : 0) | (br > level ? 2 : 0) | (bl > level ? 1 : 0);
        if (index === 0 || index === 15) continue;
        let joiner = joiners.get(level);
        if (!joiner) joiners.set(level, joiner = new Joiner());
        // The four edges: where the height crosses each, and the edge's own number (shared with the next cell).
        const top = (): [number, number, number] => [(y * size + x) * 2, x + (level - tl) / (tr - tl), y];
        const bottom = (): [number, number, number] => [((y + 1) * size + x) * 2, x + (level - bl) / (br - bl), y + 1];
        const left = (): [number, number, number] => [(y * size + x) * 2 + 1, x, y + (level - tl) / (bl - tl)];
        const right = (): [number, number, number] => [(y * size + x + 1) * 2 + 1, x + 1, y + (level - tr) / (br - tr)];
        const join = (p: [number, number, number], q: [number, number, number]): void =>
          joiner!.add(p[0], p[1], p[2], q[0], q[1], q[2]);
        const middle = (tl + tr + bl + br) / 4 > level;
        switch (index) {
          case 1: case 14: join(left(), bottom()); break;
          case 2: case 13: join(bottom(), right()); break;
          case 3: case 12: join(left(), right()); break;
          case 4: case 11: join(top(), right()); break;
          case 6: case 9: join(top(), bottom()); break;
          case 7: case 8: join(top(), left()); break;
          case 5:
            // tr and bl above: joined through the middle when it is above too.
            if (middle) { join(top(), left()); join(bottom(), right()); } else { join(top(), right()); join(left(), bottom()); }
            break;
          case 10:
            // tl and br above.
            if (middle) { join(top(), right()); join(left(), bottom()); } else { join(top(), left()); join(bottom(), right()); }
            break;
        }
      }
    }
  }
  const lines = new Map<number, number[][]>();
  for (const [level, joiner] of [...joiners].sort((one, other) => one[0] - other[0])) lines.set(level, joiner.all());
  return lines;
}

// ------------------------------------------------------------ the vector tile

/** A growing buffer of protocol-buffer bytes. */
class Writer {
  private bytes = new Uint8Array(1024);
  length = 0;

  private room(more: number): void {
    if (this.length + more <= this.bytes.length) return;
    let size = this.bytes.length * 2;
    while (size < this.length + more) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }

  varint(value: number): void {
    this.room(10);
    let rest = value;
    while (rest >= 0x80) {
      this.bytes[this.length++] = (rest % 0x80) | 0x80;
      rest = Math.floor(rest / 0x80);
    }
    this.bytes[this.length++] = rest;
  }

  key(field: number, wire: number): void {
    this.varint(field * 8 + wire);
  }

  /** A length-delimited field: a sub-message, a string or a packed list. */
  part(field: number, body: Uint8Array): void {
    this.key(field, 2);
    this.varint(body.length);
    this.room(body.length);
    this.bytes.set(body, this.length);
    this.length += body.length;
  }

  done(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

const zigzag = (value: number): number => (value < 0 ? -2 * value - 1 : 2 * value);

function packed(values: number[]): Uint8Array {
  const writer = new Writer();
  for (const value of values) writer.varint(value);
  return writer.done();
}

/** One line as geometry commands, in tile units; null when it shrinks to a point. */
function lineGeometry(points: number[], scale: number): number[] | null {
  const coordinates: number[] = [];
  for (let at = 0; at < points.length; at += 2) {
    const x = Math.round(points[at]! * scale), y = Math.round(points[at + 1]! * scale);
    const length = coordinates.length;
    if (length && coordinates[length - 2] === x && coordinates[length - 1] === y) continue;
    coordinates.push(x, y);
  }
  if (coordinates.length < 4) return null;
  const commands = [(1 & 7) | (1 << 3), zigzag(coordinates[0]!), zigzag(coordinates[1]!), (2 & 7) | (((coordinates.length / 2) - 1) << 3)];
  for (let at = 2; at < coordinates.length; at += 2) {
    commands.push(zigzag(coordinates[at]! - coordinates[at - 2]!), zigzag(coordinates[at + 1]! - coordinates[at - 1]!));
  }
  return commands;
}

/**
 * The lines as a Mapbox Vector Tile of one layer, `contours`: each line a
 * LineString with `ele`, its height in metres. `cells` is the grid's size in
 * cells, which spans the whole tile.
 */
export function encodeContours(lines: Map<number, number[][]>, cells: number): Uint8Array {
  const scale = EXTENT / cells;
  const layer = new Writer();
  layer.key(15, 0);
  layer.varint(2);                                       // version
  layer.part(1, new TextEncoder().encode(CONTOUR_LAYER));
  const values: number[] = [];
  for (const [level, levelLines] of lines) {
    let valueAt = -1;
    for (const points of levelLines) {
      const geometry = lineGeometry(points, scale);
      if (!geometry) continue;
      if (valueAt < 0) {
        values.push(level);
        valueAt = values.length - 1;
      }
      const feature = new Writer();
      feature.part(2, packed([0, valueAt]));            // tags: ele = values[valueAt]
      feature.key(3, 0);
      feature.varint(2);                                 // LINESTRING
      feature.part(4, packed(geometry));
      layer.part(2, feature.done());
    }
  }
  layer.part(3, new TextEncoder().encode("ele"));
  for (const level of values) {
    const value = new Writer();
    value.key(6, 0);                                     // sint_value
    value.varint(zigzag(Math.round(level)));
    layer.part(4, value.done());
  }
  layer.key(5, 0);
  layer.varint(EXTENT);
  const tile = new Writer();
  if (values.length) tile.part(3, layer.done());
  return tile.done();
}

/** The whole work of one tile: its grid of heights, the lines of its interval, the vector tile. */
export function contourTile(grid: Float32Array, z: number, deepest: number, sea = false): Uint8Array {
  const lines = sea ? isolines(grid, GRID + 1, seaContourStep(z), true) : isolines(grid, GRID + 1, contourStep(z, deepest));
  return encodeContours(lines, GRID);
}

// ------------------------------------------------------------- the queue

/** Contour tiles made at once in the worker; the others wait their turn. */
export const CONTOURS_AT_ONCE = 6;

/**
 * The contour worker's waiting line. MapLibre asks for many tiles while the
 * map pans, and gives most of them up again: a tile given up before its turn
 * is dropped (`cancel`) and never read, decoded or drawn, so it cannot delay
 * the tiles still wanted.
 */
export class TileQueue {
  private waiting: { id: number; run: () => Promise<void> }[] = [];
  private running = 0;

  constructor(readonly atOnce = CONTOURS_AT_ONCE) {}

  /** `run` starts when a place is free (at once if one is). */
  add(id: number, run: () => Promise<void>): void {
    this.waiting.push({ id, run });
    this.next();
  }

  /** Drops a job that has not started yet; true when it was dropped. */
  cancel(id: number): boolean {
    const at = this.waiting.findIndex((job) => job.id === id);
    if (at < 0) return false;
    this.waiting.splice(at, 1);
    return true;
  }

  /** Jobs waiting, and jobs running. */
  get sizes(): { waiting: number; running: number } {
    return { waiting: this.waiting.length, running: this.running };
  }

  private next(): void {
    while (this.running < this.atOnce && this.waiting.length) {
      const job = this.waiting.shift()!;
      this.running++;
      let started: Promise<void>;
      try {
        started = job.run();
      } catch (error) {
        started = Promise.reject(error);
      }
      void started.catch(() => undefined).finally(() => {
        this.running--;
        this.next();
      });
    }
  }
}

// ------------------------------------------------------------- the maker

/** How a maker reads a tile of the terrain pack (undefined: no tile there, the sea). */
export type ReadTile = (z: number, x: number, y: number, signal?: AbortSignal) => Promise<ArrayBuffer | undefined>;
/** How a maker turns a tile's image into RGBA pixels. */
export type DecodeTile = (data: ArrayBuffer) => Promise<{ rgba: ArrayLike<number>; width: number }>;

/**
 * Makes the contour tiles of one terrain pack (or, with `sea`, the depth
 * contours of a seabed pack). The same in the worker and in the tests: only
 * how a tile is read and decoded differ. Keeps the latest decoded tiles, so a
 * tile's neighbours are not read twice.
 */
export class ContourMaker {
  private kept = new Map<string, Promise<Float32Array | null>>();

  constructor(private read: ReadTile, private decode: DecodeTile, readonly deepest: number, readonly sea = false) {}

  private heights(z: number, x: number, y: number): Promise<Float32Array | null> {
    const key = `${z}/${x}/${y}`;
    const known = this.kept.get(key);
    if (known) {
      this.kept.delete(key);
      this.kept.set(key, known);                         // the newest at the end
      return known;
    }
    const made = (async () => {
      const data = await this.read(z, x, y);
      if (!data || data.byteLength === 0) return null;
      const { rgba, width } = await this.decode(data);
      return sampleTile(rgba, width);
    })();
    made.catch(() => this.kept.delete(key));
    this.kept.set(key, made);
    while (this.kept.size > KEEP_TILES) this.kept.delete(this.kept.keys().next().value!);
    return made;
  }

  /** The vector tile of the lines of tile z/x/y; an empty tile where there is no land (or no sea). */
  async tile(z: number, x: number, y: number): Promise<Uint8Array> {
    const centre = await this.heights(z, x, y);
    if (!centre) return new Uint8Array(0);
    const side = 2 ** z;
    const east = (x + 1) % side;
    // A neighbour that cannot be read is treated as missing: the tile's own edge is repeated.
    const near = (nearX: number, nearY: number): Promise<Float32Array | null> =>
      (nearY < side ? this.heights(z, nearX, nearY).catch(() => null) : Promise.resolve(null));
    const [right, below, corner] = await Promise.all([near(east, y), near(x, y + 1), near(east, y + 1)]);
    return contourTile(assembleGrid(centre, right, below, corner), z, this.deepest, this.sea);
  }
}
