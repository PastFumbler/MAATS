// Turns the fleet stores into deck.gl layers. The stores' typed arrays are
// handed over as they are: nothing is copied or rebuilt per object.

import type { Layer } from "@deck.gl/core";
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";

import { SDF_TEXT } from "./glyphs";
import type { Ink } from "./palette";
import { KIND_PLANE } from "./protocol";
import { SHAPE_MAPPING, SHAPE_SCALE } from "./shapes";
import type { FleetStore } from "./store";

/**
 * Below this zoom objects are dots, from it on oriented shapes. Shapes need
 * room: with real traffic at zoom 7, drawn 18 pixels long, the barges of the
 * Rhine and the Dutch coast ran together into solid bands of colour.
 */
export const SHAPES_FROM_ZOOM = 8.5;
/**
 * Where shapes begin they are drawn at this share of their smallest size, and
 * grow to all of it over the next zoom levels: small enough to stay apart on
 * a busy river, large enough to show which way each one points.
 */
const SHAPE_SHARE_AT_FIRST = 0.5;
const SHAPE_FULL_AFTER_ZOOMS = 3;
/** From this zoom on, objects in view carry their name. */
export const LABELS_FROM_ZOOM = 9;

/** Zoomed well in, a shape is never drawn shorter than this many pixels, however small the real thing. */
const SHIP_MIN_PIXELS = 18;
const PLANE_MIN_PIXELS = 22;

/** The smallest length a shape is drawn at this zoom, in pixels. */
export function shapeMinPixels(plane: boolean, zoom: number): number {
  const grown = Math.min(1, Math.max(0, (zoom - SHAPES_FROM_ZOOM) / SHAPE_FULL_AFTER_ZOOMS));
  // Planes are few and far apart: they start a little larger than ships do.
  const first = plane ? (1 + SHAPE_SHARE_AT_FIRST) / 2 : SHAPE_SHARE_AT_FIRST;
  return (plane ? PLANE_MIN_PIXELS : SHIP_MIN_PIXELS) * (first + (1 - first) * grown);
}

/** Dot radius in pixels: small at world zoom, growing a little on the way in to the shapes. */
function dotRadius(zoom: number): number {
  const share = (from: number, to: number): number => Math.min(1, Math.max(0, (zoom - from) / (to - from)));
  return 1.4 + 0.8 * share(2, 6) + 0.6 * share(6, SHAPES_FROM_ZOOM);
}

interface Look {
  colour: { value: Uint8Array; size: 4; normalized: true };
  angle: { value: Float32Array; size: 1 };
  metres: { value: Float32Array; size: 1 };
}

/** Builds the dots or the shapes of one store, frame after frame. */
export class StoreLayers {
  readonly dotsId: string;
  readonly shapesId: string;
  private look: Look | undefined;
  private lookVersion = -1;
  private lookShown = -1;

  constructor(private readonly store: FleetStore, name: string,
    private readonly shapes: string) {
    this.dotsId = `${name}-dots`;
    this.shapesId = `${name}-shapes`;
  }

  /** `scale` is how much larger than designed things are drawn (see scale.ts). */
  layers(zoom: number, scale: number, ink: Ink): Layer[] {
    const { store } = this;
    // Only the shown slots (0 to shown - 1): a ship the filter holds back is not drawn or pointed at.
    const { shown: count, cols } = store;
    if (count === 0) return [];
    // deck.gl uploads an attribute again only when handed a new wrapper object.
    // Positions change every frame; colour, rotation and size only with a report.
    const position = { value: cols.pos.subarray(0, 2 * count), size: 2 };
    if (!this.look || this.lookVersion !== store.lookVersion || this.lookShown !== count) {
      this.lookVersion = store.lookVersion;
      this.lookShown = count;
      this.look = {
        colour: { value: cols.colour.subarray(0, 4 * count), size: 4, normalized: true },
        angle: { value: cols.angle.subarray(0, count), size: 1 },
        metres: { value: cols.metres.subarray(0, count), size: 1 },
      };
    }
    const { colour, angle, metres } = this.look;
    const rim = store.kind === KIND_PLANE ? ink.planeRim : ink.shipRim;

    if (zoom < SHAPES_FROM_ZOOM) {
      return [new ScatterplotLayer({
        id: this.dotsId,
        data: { length: count, attributes: { getPosition: position, getFillColor: colour } },
        radiusUnits: "pixels",
        getRadius: dotRadius(zoom) * scale,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 0.6,
        getLineColor: rim,
        pickable: true,
      })];
    }
    const plane = store.kind === KIND_PLANE;
    const shared = {
      iconAtlas: this.shapes,
      iconMapping: SHAPE_MAPPING,
      // True size on the ground once that is larger than the smallest readable shape.
      sizeUnits: "meters",
      sizeScale: SHAPE_SCALE,
      sizeMinPixels: shapeMinPixels(plane, zoom) * SHAPE_SCALE * scale,
      // Flat on the map, so that a heading stays a heading when the map is turned.
      billboard: false,
    } as const;
    // getIcon is a constant, not a function: a function would be called for
    // every object every frame. deck.gl accepts one, though its types only admit functions.
    const icon = (name: string) => name as unknown as () => string;
    return [
      // The same shapes a little fatter and dark, underneath: a rim that keeps
      // neighbours apart and the shapes readable on the light map.
      new IconLayer({
        ...shared,
        id: `${this.shapesId}-rim`,
        data: { length: count, attributes: { getPosition: position, getAngle: angle, getSize: metres } },
        getIcon: icon(plane ? "planeRim" : "shipRim"),
        getColor: rim,
      }),
      new IconLayer({
        ...shared,
        id: this.shapesId,
        data: {
          length: count,
          attributes: { getPosition: position, getColor: colour, getAngle: angle, getSize: metres },
        },
        getIcon: icon(plane ? "plane" : "ship"),
        pickable: true,
      }),
    ];
  }
}

/** One name label: which slot of which store it belongs to. */
export interface LabelRow { store: FleetStore; slot: number; text: string; }

const LABEL_SIZE = 11;
/** A label starts this far to the right of its object, in pixels. */
const LABEL_OFFSET = 20;
/** Room one label is given when deciding which ones fit: per letter, and in height. */
const LABEL_LETTER_PIXELS = 7.5;
const LABEL_HEIGHT_PIXELS = 15;

const LABEL_LOOK = {
  getTextAnchor: "start",
  getAlignmentBaseline: "center",
  // A font of this machine: nothing is fetched. Names and callsigns are plain
  // ASCII, which is the set of characters deck.gl prepares by default. The
  // letters are drawn as glyphs.ts draws them, as for every outlined label.
  ...SDF_TEXT,
  fontWeight: 600,
  outlineWidth: 3,
} as const;

/**
 * Leaves out the labels that would be written over another one: in a busy
 * port a pile of names is no name at all. The largest objects are named
 * first. `project` gives the pixel position of a [lon, lat]. At most `limit`
 * labels are kept. `scale` as in labelLayer.
 */
export function uncrowded(rows: LabelRow[], limit: number, scale: number,
  project: (lon: number, lat: number) => { x: number; y: number }): LabelRow[] {
  const bySize = [...rows].sort((a, b) => b.store.cols.metres[b.slot]! - a.store.cols.metres[a.slot]!);
  const taken: { left: number; right: number; y: number }[] = [];
  const kept: LabelRow[] = [];
  for (const row of bySize) {
    if (kept.length === limit) break;
    const pos = row.store.cols.pos;
    const at = project(pos[2 * row.slot]!, pos[2 * row.slot + 1]!);
    const left = at.x + LABEL_OFFSET * scale;
    const right = left + row.text.length * LABEL_LETTER_PIXELS * scale;
    if (taken.some((other) => Math.abs(other.y - at.y) < LABEL_HEIGHT_PIXELS * scale
      && left < other.right && right > other.left)) continue;
    taken.push({ left, right, y: at.y });
    kept.push(row);
  }
  return kept;
}

/**
 * Name labels. `rows` must be the same array until the set of labels changes;
 * `frame` makes deck.gl read the positions again each frame, and `scale` is
 * how much larger than designed the labels are written (see scale.ts).
 */
export function labelLayer(rows: LabelRow[], frame: number, ink: Ink, scale: number): Layer {
  return new TextLayer<LabelRow>({
    ...LABEL_LOOK,
    id: "labels",
    getSize: LABEL_SIZE * scale,
    getPixelOffset: [LABEL_OFFSET * scale, 0],
    data: rows,
    getPosition: (row, { target }) => {
      const pos = row.store.cols.pos;
      target[0] = pos[2 * row.slot]!;
      target[1] = pos[2 * row.slot + 1]!;
      target[2] = 0;
      return target as [number, number, number];
    },
    getText: (row) => row.text,
    updateTriggers: { getPosition: frame },
    getColor: ink.label,
    outlineColor: ink.halo,
  });
}

/**
 * Invisible stand-ins for the shapes and the labels, kept on the map from the
 * start. Without them the first zoom in to the shapes and to the labels each
 * stalls for a tenth of a second or more while deck.gl compiles the shaders
 * and draws the letters; with them that work is done before anything is shown.
 */
export function warmUpLayers(shapes: string): Layer[] {
  const nowhere = [{ position: [0, 0] as [number, number] }];
  return [
    new IconLayer({
      id: "warm-up-shapes", data: nowhere, visible: false, iconAtlas: shapes,
      iconMapping: SHAPE_MAPPING, getIcon: () => "ship", getPosition: (row) => row.position,
      sizeUnits: "meters", billboard: false,
    }),
    new TextLayer({
      ...LABEL_LOOK, id: "warm-up-labels", data: nowhere, visible: false,
      getText: () => "A", getPosition: (row) => row.position,
    }),
  ];
}

/**
 * The same for what the first click on an object draws: its trail and the
 * ring round it. Without these the first click of a session froze the page
 * for up to a second. They are really drawn, in a colour that is fully
 * see-through: the graphics card only finishes preparing a program when it
 * first draws with it. Added a moment after the map has appeared, so that
 * opening the window is not held up by them.
 */
export function selectionWarmUpLayers(): Layer[] {
  const nowhere = [{ position: [0, 0] as [number, number] }];
  return [
    new PathLayer<number[]>({
      id: "warm-up-trail", data: [[0, 0, 1, 1]], getPath: (points) => points,
      positionFormat: "XY", widthUnits: "pixels", getWidth: 1, getColor: [0, 0, 0, 0],
      jointRounded: true, capRounded: true,
    }),
    new ScatterplotLayer({
      id: "warm-up-ring", data: nowhere, getPosition: (row) => row.position,
      radiusUnits: "pixels", getRadius: 1, filled: false, stroked: true,
      lineWidthUnits: "pixels", getLineWidth: 1, getLineColor: [0, 0, 0, 0],
    }),
  ];
}
