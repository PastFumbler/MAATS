// World today's markers on the map (docs/ARCHITECTURE.md, "World today from Wikipedia"): one small marker per
// event of the day on show whose places lie together (a town, a port, an airport or a stretch of water; never a
// country's middle), at most 80. The News tab's group (ui/worldtoday.ts) sends them with "world:marks", and sends
// none while it is not on show or its "On the map" is off.
//
// A neutral marker that is not a news circle: a white diamond with a dark outline, 10 pixels, no ring and no
// colour of seriousness (Wikipedia gives none), drawn in the fleet's overlay under the news circles, the ships and
// the planes, which all win the pointer. On the ball, what lies behind it is neither drawn nor pointed at (deck.gl
// leaves out a billboard on the far side). Events at one place share one marker. The pointer over one shows its
// first words on the hover card; a click takes the keyboard to its row in the News tab (and outlines the rows of
// every event at that place). An event's words clicked in the News tab ease the map to its marker when it lies out
// of sight, as a news item chosen in the list does (never while a ship or plane is followed).
//
// What it costs: nothing while there are no markers; one IconLayer of at most 80 rows, built again only when the
// markers change.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { nearSide, viewBox } from "./map";
import { WORLD_MARKS_AT_MOST } from "./worldlogic";
import type { WorldMark } from "./worldlogic";

/** The picture's size on screen, in pixels (times the scale): the diamond itself is 10 pixels across, its outline outside. */
const SIZE = 12;
const CELL = 32;
const LAYER_ID = "world-marks";
/** How long the map takes to ease to an event chosen in the list (as the news list's). */
const EASE_MS = 900;

let atlas: string | null = null;
/** The diamond as a picture (a data URL: nothing is fetched): white, with a dark outline. */
function diamondAtlas(): string {
  if (atlas) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the World today marker on");
  const middle = CELL / 2, reach = CELL / 2 - 2;
  context.beginPath();
  context.moveTo(middle, middle - reach);
  context.lineTo(middle + reach, middle);
  context.lineTo(middle, middle + reach);
  context.lineTo(middle - reach, middle);
  context.closePath();
  context.fillStyle = "#ffffff";
  context.fill();
  context.lineJoin = "round";
  context.lineWidth = 4;
  context.strokeStyle = "rgba(6, 10, 16, 0.9)";
  context.stroke();
  atlas = canvas.toDataURL();
  return atlas;
}
const MAPPING = { diamond: { x: 0, y: 0, width: CELL, height: CELL, mask: false } };

/** For tests and the console (window.__maats.world). */
export interface WorldMarksProbe {
  /** The markers drawn now: their first event's id, every event's at that place, and where they are. */
  marks: { id: string; ids: string[]; lat: number; lon: number; name: string }[];
  /** The event under the pointer, or null. */
  hovered: string | null;
}

export class WorldMarks implements Underlay {
  private marks: WorldMark[] = [];
  private hovered: WorldMark | null = null;

  constructor(private readonly map: MapLibreMap, private readonly fleet?: { readonly following: boolean }) {
    bus.on("world:marks", ({ marks }) => {
      this.marks = marks.slice(0, WORLD_MARKS_AT_MOST);
      if (this.hovered && !this.marks.some((mark) => mark.id === this.hovered?.id)) this.hover(null, 0, 0);
    });
    // An event chosen in the list: the map eases to it when it is out of sight, at the zoom it has.
    bus.on("world:show", ({ lat, lon }) => {
      if (this.fleet?.following) return;
      if (inBox(lat, lon, viewBox(this.map)) && nearSide(this.map)(lon, lat)) return;
      // (MapLibre jumps instead of gliding for those who asked for less motion.)
      this.map.easeTo({ center: [lon, lat], duration: EASE_MS });
    });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(_zoom: number, scale: number): Layer[] {
    if (this.marks.length === 0) return [];
    return [new IconLayer<WorldMark>({
      id: LAYER_ID, data: this.marks, iconAtlas: diamondAtlas(), iconMapping: MAPPING, getIcon: () => "diamond",
      sizeUnits: "pixels", getSize: SIZE * scale, getPosition: (mark) => [mark.lon, mark.lat], pickable: true,
      updateTriggers: { getSize: scale },
    })];
  }

  owns(layerId: string): boolean {
    return layerId === LAYER_ID;
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const mark = (info?.object as WorldMark | undefined) ?? null;
    if (!mark) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("world:hover", null);
      return;
    }
    this.hovered = mark;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("world:hover", { id: mark.id, x: pageX, y: pageY, tip: mark.tip, name: mark.name });
  }

  /** Its name (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    return (info.object as WorldMark | undefined)?.name ?? null;
  }

  click(info: PickingInfo): void {
    const mark = info.object as WorldMark | undefined;
    if (mark) bus.emit("world:focus", { id: mark.id, ids: [...mark.ids] });
  }

  probe(): WorldMarksProbe {
    return {
      marks: this.marks.map((mark) => ({ id: mark.id, ids: [...mark.ids], lat: mark.lat, lon: mark.lon, name: mark.name })),
      hovered: this.hovered?.id ?? null,
    };
  }
}
