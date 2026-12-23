// Races on the map (docs/ARCHITECTURE.md, "Races"): one small chequered flag
// on a dark round rim for each track with a race in the next 30 days, and a
// tag under it naming the series ("F1 · F2"). Races of one track and weekend
// share one marker (raceslogic.ts, spotsOf). Drawn in the fleet's overlay at
// every zoom, underneath the news circles, the cameras, the ships and the
// planes: a marker never takes the pointer from any of them.
//
// The engine decides each race's state; the window draws it:
//   upcoming  the flag faded, no ring
//   weekend   the flag bright, one still white ring
//   now       the flag bright, a green ring that pulses (a still double green
//             ring with reduced motion), and "NOW" on the tag
//   done      the flag faded, with a small tick
//
// What it costs: the markers are worked out again only when the races change;
// the pulse is two numbers handed to the graphics card each frame, for at
// most twenty rings. Nothing is asked of the engine here: the races arrive
// with the "races" message (net.ts).

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Underlay } from "./fleet";
import { SDF_TEXT } from "./glyphs";
import type { Ink } from "./palette";
import type { Race } from "./protocol";
import { labelOf, looksOf, MOVING_RINGS_AT_MOST, pulseAt, spotsOf } from "./raceslogic";
import type { RaceLook, RaceSpot } from "./raceslogic";
import { ringLayer } from "./selection";

/** The flag on its rim, in pixels across. */
const FLAG_SIZE = 24;
/** The unseen disc round a marker that the pointer finds. */
const HALO_RADIUS = 14;
/** The tick of a finished race: its size, and how far down and right of the flag's middle. */
const TICK_SIZE = 12;
const TICK_OFFSET = 9;
/** The tag: its size, and how far under the flag's middle it starts. */
const TAG_SIZE = 11;
const TAG_OFFSET = 15;
/** The still white ring of a race weekend. */
const STILL_RING_RADIUS = 15.5;
/** The green pulse grows from the rim to this far out. */
const PULSE_RADIUS_FULL = 30;
/** With reduced motion: two still green rings, this far out. */
const CALM_RINGS = [15.5, 19.5] as const;
const HOVER_RING_PIXELS = 17;
/** Every character a tag may hold: printable ASCII, and the dot that joins series ("F1 · F2"). */
const TAG_CHARACTERS = `${Array.from({ length: 95 }, (_, n) => String.fromCharCode(32 + n)).join("")}·`;
const CHOSEN_RADIUS = 17;

type Rgba = [number, number, number, number];
/** Green: the flag that means racing. No other layer uses it. */
const GREEN: Rgba = [46, 214, 96, 255];
const GREEN_ON_LIGHT: Rgba = [14, 140, 52, 255];
const WHITE: Rgba = [255, 255, 255, 235];
const EDGE: Rgba = [6, 10, 16, 200];
const CHOSEN_RIM: Rgba = [255, 255, 255, 255];

// ---------------------------------------------------------------- the picture

const CELL = 64;
const GAP = 8;
const MAPPING = {
  flag: { x: 0, y: 0, width: CELL, height: CELL, mask: false },
  tick: { x: CELL + GAP, y: 0, width: CELL, height: CELL, mask: false },
};

/**
 * The flag and the tick, painted once into a small picture (a data URL:
 * nothing is fetched). Black and white checks on a dark disc with a light
 * rim: it reads on all four map styles and is like no other marker.
 */
function drawFlag(): string {
  const canvas = document.createElement("canvas");
  canvas.width = 2 * CELL + GAP;
  canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the race flag on");
  const disc = (x: number): void => {
    context.beginPath();
    context.arc(x + CELL / 2, CELL / 2, CELL / 2 - 3, 0, 2 * Math.PI);
    context.fillStyle = "#10151d";
    context.fill();
    context.lineWidth = 3;
    context.strokeStyle = "rgba(240, 244, 248, 0.92)";
    context.stroke();
  };
  disc(0);
  // The pole.
  context.lineCap = "round";
  context.strokeStyle = "#f4f6f8";
  context.lineWidth = 3.4;
  context.beginPath();
  context.moveTo(17, 13);
  context.lineTo(17, 51);
  context.stroke();
  // The cloth: four by three checks, white edged so that the black ones show on the dark disc.
  const left = 19, top = 14, square = 7.8;
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 4; column++) {
      context.fillStyle = (row + column) % 2 === 0 ? "#ffffff" : "#000000";
      context.fillRect(left + column * square, top + row * square, square, square);
    }
  }
  context.lineWidth = 1.6;
  context.strokeStyle = "#ffffff";
  context.strokeRect(left, top, 4 * square, 3 * square);
  // The tick: a light mark on a small disc of its own.
  const tickX = CELL + GAP;
  disc(tickX);
  context.strokeStyle = "#ffffff";
  context.lineWidth = 7;
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(tickX + 17, 33);
  context.lineTo(tickX + 28, 44);
  context.lineTo(tickX + 47, 21);
  context.stroke();
  return canvas.toDataURL();
}

// ---------------------------------------------------------------- the layer

const position = (spot: RaceSpot): [number, number] => [spot.lon, spot.lat];

/** What the races layer offers tests and the console (window.__maats.races). */
export interface RacesProbe {
  /** The races held, as checked. */
  races(): Race[];
  /** The markers drawn, with how each looks and where it is on the page. */
  spots(): (RaceLook & { key: string; ids: string[]; state: string; tag: string; label: string; lat: number; lon: number;
    x: number; y: number })[];
  /** How many green rings are moving right now: none with reduced motion. */
  moving(): number;
  /** With reduced motion: how many markers carry the still double green ring; 0 otherwise. */
  stillGreen(): number;
}

export class Races implements Underlay, RacesProbe {
  private on = false;
  private list: Race[] = [];
  private spotList: RaceSpot[] = [];
  /** The order they are drawn in: the most pressing on top. */
  private drawn: RaceSpot[] = [];
  private weekendSpots: RaceSpot[] = [];
  private nowSpots: RaceSpot[] = [];
  private doneSpots: RaceSpot[] = [];
  private hovered: RaceSpot | null = null;
  private chosen: string[] | null = null;
  private chosenRow: RaceSpot[] = [];
  private picture: string | null = null;
  private tagOffset: [number, number] = [0, 0];
  private tickOffset: [number, number] = [0, 0];
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", (state) => {
      const on = state.layers.races === true;
      if (on === this.on) return;
      this.on = on;
      if (!on) this.setRaces([]);
      else this.setRaces(bus.latest("races")?.races ?? []);
    });
    bus.on("races", (brief) => this.setRaces(this.on ? brief.races : []));
    bus.on("race:select", (selection) => {
      this.chosen = selection?.ids ?? null;
      this.chosenRow = [];
    });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(_zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || this.drawn.length === 0) return [];
    this.picture ??= drawFlag();
    const onLight = ink.label[0] < 128;
    const green = onLight ? GREEN_ON_LIGHT : GREEN;
    if (this.tagOffset[1] !== TAG_OFFSET * scale) this.tagOffset = [0, TAG_OFFSET * scale];
    if (this.tickOffset[0] !== TICK_OFFSET * scale) this.tickOffset = [TICK_OFFSET * scale, TICK_OFFSET * scale];
    const ring = {
      getPosition: position, radiusUnits: "pixels" as const, billboard: true, filled: false, stroked: true, lineWidthUnits: "pixels" as const,
    };
    const layers: Layer[] = [
      // What the pointer finds: drawn with no colour at all, underneath everything.
      new ScatterplotLayer<RaceSpot>({
        id: "races-halo", data: this.drawn, getPosition: position, radiusUnits: "pixels", billboard: true,
        getRadius: HALO_RADIUS * scale, getFillColor: [0, 0, 0, 0], stroked: false, pickable: true,
      }),
    ];
    if (this.weekendSpots.length) {
      // One still white ring, on a dark edge so that it shows on the light maps too.
      layers.push(
        new ScatterplotLayer<RaceSpot>({ ...ring, id: "races-weekend-edge", data: this.weekendSpots,
          getRadius: STILL_RING_RADIUS * scale, getLineWidth: 4 * scale, getLineColor: EDGE }),
        new ScatterplotLayer<RaceSpot>({ ...ring, id: "races-weekend", data: this.weekendSpots,
          getRadius: STILL_RING_RADIUS * scale, getLineWidth: 2 * scale, getLineColor: WHITE }),
      );
    }
    if (this.nowSpots.length) {
      if (this.calm.matches) {
        // Without motion the difference stays: two still green rings.
        CALM_RINGS.forEach((radius, index) => layers.push(new ScatterplotLayer<RaceSpot>({
          ...ring, id: `races-now-still-${index}`, data: this.nowSpots, getRadius: radius * scale,
          getLineWidth: 2.2 * scale, getLineColor: green, updateTriggers: { getLineColor: onLight },
        })));
      } else {
        const pulse = pulseAt(performance.now());
        const start = (FLAG_SIZE / 2) * scale;
        layers.push(new ScatterplotLayer<RaceSpot>({
          ...ring, id: "races-now-pulse", data: this.nowSpots,
          getRadius: start + (PULSE_RADIUS_FULL * scale - start) * pulse.grow,
          opacity: 0.95 * pulse.alpha, getLineWidth: 2.6 * scale, getLineColor: green,
          updateTriggers: { getLineColor: onLight },
        }), new ScatterplotLayer<RaceSpot>({
          ...ring, id: "races-now-ring", data: this.nowSpots, getRadius: STILL_RING_RADIUS * scale,
          getLineWidth: 2.2 * scale, getLineColor: green, updateTriggers: { getLineColor: onLight },
        }));
      }
    }
    layers.push(
      new IconLayer<RaceSpot>({
        id: "races-flags", data: this.drawn, iconAtlas: this.picture, iconMapping: MAPPING,
        getIcon: () => "flag", sizeUnits: "pixels", getSize: FLAG_SIZE * scale, getPosition: position,
        // A picture in its own colours: only the alpha counts, and it fades the flag.
        getColor: (spot) => [255, 255, 255, Math.round(255 * looksOf(spot.state).opacity)],
        pickable: true,
      }),
    );
    if (this.doneSpots.length) {
      layers.push(new IconLayer<RaceSpot>({
        id: "races-ticks", data: this.doneSpots, iconAtlas: this.picture, iconMapping: MAPPING,
        getIcon: () => "tick", sizeUnits: "pixels", getSize: TICK_SIZE * scale, getPosition: position,
        getPixelOffset: this.tickOffset, getColor: [255, 255, 255, 235],
      }));
    }
    layers.push(new TextLayer<RaceSpot>({
      id: "races-tags", data: this.drawn, getPosition: position,
      getText: (spot) => labelOf(spot),
      getSize: TAG_SIZE * scale, getPixelOffset: this.tagOffset,
      getTextAnchor: "middle", getAlignmentBaseline: "top",
      getColor: (spot) => {
        const faded = looksOf(spot.state).opacity < 1;
        if (spot.state === "now") return [green[0], green[1], green[2], 255];
        return [ink.label[0], ink.label[1], ink.label[2], faded ? 200 : 255];
      },
      updateTriggers: { getColor: [ink.label.join(), onLight] },
      outlineColor: ink.halo,
      // A font of this machine: nothing is fetched. Tags are plain letters and figures, "+" and the joining dot.
      // The letters are drawn as glyphs.ts draws them, as for every outlined label.
      ...SDF_TEXT,
      fontWeight: 700,
      outlineWidth: 3,
      characterSet: TAG_CHARACTERS,
    }));
    if (this.hovered && this.hovered !== this.chosenSpot()) {
      layers.push(ringLayer("races-hover-ring", this.hovered.lon, this.hovered.lat, frame,
        HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /** The marker whose races are open in the panel gets a white rim, drawn above the ships so that it can be found. */
  above(_zoom: number, scale: number): Layer[] {
    const chosen = this.on ? this.chosenSpot() : undefined;
    if (!chosen) return [];
    if (this.chosenRow[0] !== chosen) this.chosenRow = [chosen];
    return [new ScatterplotLayer<RaceSpot>({
      id: "races-chosen", data: this.chosenRow, getPosition: position, radiusUnits: "pixels", billboard: true,
      getRadius: CHOSEN_RADIUS * scale, filled: false, stroked: true, lineWidthUnits: "pixels",
      getLineWidth: 2, getLineColor: CHOSEN_RIM,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === "races-halo" || layerId === "races-flags";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const spot = (info?.object as RaceSpot | undefined) ?? null;
    if (!spot) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("race:hover", null);
      return;
    }
    this.hovered = spot;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("race:hover", { key: spot.key, ids: spot.races.map((race) => race.id), x: pageX, y: pageY });
  }

  /** The first race's name (the right-click menu's title). */
  titleOf(info: PickingInfo): string | null {
    return (info.object as RaceSpot | undefined)?.races[0]?.name ?? null;
  }

  click(info: PickingInfo): void {
    const spot = info.object as RaceSpot | undefined;
    if (spot) bus.emit("race:select", { ids: spot.races.map((race) => race.id) });
  }

  // For tests and the console (window.__maats.races).

  races(): Race[] {
    return this.on ? this.list : [];
  }

  spots(): ReturnType<RacesProbe["spots"]> {
    if (!this.on) return [];
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.spotList.map((spot) => {
      const at = this.map.project([spot.lon, spot.lat]);
      return {
        key: spot.key, ids: spot.races.map((race) => race.id), state: spot.state, tag: spot.tag, label: labelOf(spot),
        lat: spot.lat, lon: spot.lon, ...looksOf(spot.state),
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  moving(): number {
    return this.on && !this.calm.matches ? this.nowSpots.length : 0;
  }

  stillGreen(): number {
    return this.on && this.calm.matches ? this.nowSpots.length : 0;
  }

  // Inside.

  private chosenSpot(): RaceSpot | undefined {
    const ids = this.chosen;
    if (!ids || ids.length === 0) return undefined;
    return this.spotList.find((spot) => spot.races.some((race) => race.id === ids[0]));
  }

  private setRaces(races: Race[]): void {
    this.list = races;
    this.spotList = spotsOf(races);
    const rank = { done: 0, upcoming: 1, weekend: 2, now: 3 } as const;
    // The most pressing drawn last, so on top.
    this.drawn = [...this.spotList].sort((a, b) => rank[a.state] - rank[b.state]);
    this.weekendSpots = this.drawn.filter((spot) => looksOf(spot.state).ring === "still");
    this.nowSpots = this.drawn.filter((spot) => spot.state === "now").slice(-MOVING_RINGS_AT_MOST);
    this.doneSpots = this.drawn.filter((spot) => looksOf(spot.state).tick);
    this.chosenRow = [];
    // The marker under the pointer may be gone or joined to another.
    if (this.hovered) this.hover(null, 0, 0);
  }
}
