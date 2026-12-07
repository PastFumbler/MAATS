// Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on
// the map"): the page's own reckoning, pure, so that it can be tested without
// a browser. What arrives from the engine is checked here before anything
// uses it (cleanInfraView, cleanInfraCard); which marks show their names when
// the map rests (chooseLabels: the larger first, a name that would overlap
// one already placed is left out, its mark stays); and the card's sentences.

import type {
  CameraMode, InfraCard, InfraMark, InfraPlaneRow, InfraRoutes, InfraShipRow, InfraView, Settings, Weather,
} from "./protocol";

/** At most this many marks are drawn (the engine sends no more either). */
export const MARKS_AT_MOST = 400;
/** A card's list holds at most this many rows. */
export const ROWS_AT_MOST = 30;
const TEXT_AT_MOST = 200;
const ID = /^[agnq]:[A-Za-z0-9._-]{1,40}$/;
const SIZES = ["large", "medium", "small", "very small"] as const;
const LISTS = ["full", "fake", "none", "broken"] as const;
const MODES: readonly CameraMode[] = ["image", "hls", "youtube", "link"];
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** The words of the Ports and Airports switches, and of their layers' notes. */
export const NO_LISTS_WORDS = "Port and airport lists not downloaded yet";
export const NO_LISTS_HINT = "Download them in Settings, Data, Place lists.";
export const BOARDS_WORDS = "Departure and arrival boards are not available from free sources.";
export const PLANNED_NOTE = "planned route, may be out of date";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const text = (value: unknown, most = TEXT_AT_MOST): string | null => {
  if (typeof value !== "string") return null;
  const tidy = value.replace(/\s+/g, " ").trim();
  if (tidy === "") return null;
  return tidy.length > most ? `${tidy.slice(0, most - 1)}…` : tidy;
};
const whole = (value: unknown): number => (finite(value) && value >= 0 ? Math.round(value) : 0);
const isLat = (value: unknown): value is number => finite(value) && value >= -90 && value <= 90;
const isLon = (value: unknown): value is number => finite(value) && value >= -180 && value <= 180;
const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

// ---------------------------------------------------------------- what arrives

export function cleanInfraMark(raw: unknown): InfraMark | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const name = text(m.name, 120);
  if (!isId(m.id) || (m.kind !== "port" && m.kind !== "airport") || !isLat(m.lat) || !isLon(m.lon) || name === null) {
    return null;
  }
  const size = (SIZES as readonly unknown[]).includes(m.size) ? m.size as InfraMark["size"] : "very small";
  const zoom = (value: unknown, otherwise: number): number => (finite(value) && value >= 0 && value <= 24 ? value : otherwise);
  const markFrom = zoom(m.mark_from, 9);
  return {
    id: m.id, kind: m.kind, lat: m.lat, lon: m.lon, size,
    rank: finite(m.rank) ? Math.max(0, Math.min(3, Math.round(m.rank))) : 0,
    code: text(m.code, 12), name, mark_from: markFrom, name_from: Math.max(markFrom, zoom(m.name_from, markFrom + 1)),
  };
}

/** GET /api/infra, checked; null when it is not of the right shape at all. */
export function cleanInfraView(raw: unknown): InfraView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (!Array.isArray(v.marks)) return null;
  const seen = new Set<string>();
  const marks: InfraMark[] = [];
  for (const one of v.marks.slice(0, MARKS_AT_MOST)) {
    const mark = cleanInfraMark(one);
    if (mark && !seen.has(mark.id)) {
      seen.add(mark.id);
      marks.push(mark);
    }
  }
  // The larger first: that is the order names are given room in.
  marks.sort((a, b) => b.rank - a.rank || (a.kind === b.kind ? 0 : a.kind === "airport" ? -1 : 1) || (a.id < b.id ? -1 : 1));
  return {
    ports: v.ports === true, airports: v.airports === true,
    lists: (LISTS as readonly unknown[]).includes(v.lists) ? v.lists as InfraView["lists"] : "none",
    zoom: finite(v.zoom) ? v.zoom : 0, marks, more: v.more === true,
  };
}

function planeRow(raw: unknown): InfraPlaneRow | null {
  if (!Array.isArray(raw)) return null;
  const [id, name, other, km, alt] = raw as unknown[];
  if (typeof id !== "string" || !/^p:[0-9a-z~]{1,12}$/i.test(id) || !finite(km) || km < 0) return null;
  return [id, text(name, 40) ?? id.slice(2).toUpperCase(), text(other, 120), km, finite(alt) ? alt : null];
}

function shipRow(raw: unknown): InfraShipRow | null {
  if (!Array.isArray(raw)) return null;
  const [id, name, said, km, conf] = raw as unknown[];
  if (typeof id !== "string" || !/^s:[0-9A-Za-z_-]{1,20}$/.test(id) || !finite(km) || km < 0) return null;
  const sent = text(said, 60);
  if (sent === null) return null;
  return [id, text(name, 40) ?? id.slice(2), sent, km, conf === "sure" ? "sure" : "probably"];
}

function routes(raw: unknown): InfraRoutes | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const rows = Array.isArray(r.rows) ? r.rows.slice(0, ROWS_AT_MOST).map(planeRow).filter((row) => row !== null) : [];
  return {
    on: r.on === true, km: finite(r.km) ? r.km : 100, near: whole(r.near), known: whole(r.known),
    count: Math.max(whole(r.count), rows.length), rows,
  };
}

function hostOf(value: unknown): string | null {
  return typeof value === "string" && value.length <= 253 && HOST.test(value) ? value : null;
}

function weatherOf(raw: unknown): Weather | null {
  if (typeof raw !== "object" || raw === null) return null;
  const w = raw as Record<string, unknown>;
  if (!finite(w.temp_c)) return null;
  return {
    temp_c: w.temp_c, wind_kmh: finite(w.wind_kmh) && w.wind_kmh >= 0 ? w.wind_kmh : null,
    wind_deg: finite(w.wind_deg) ? w.wind_deg : null, code: finite(w.code) ? w.code : null, text: text(w.text, 60),
    points: whole(w.points), scope: w.scope === "centre" ? "centre" : "view", at: finite(w.at) ? w.at : null,
  };
}

/** GET /api/infra/<id>, checked; null when it is not a card at all. Every word stays plain text. */
export function cleanInfraCard(raw: unknown): InfraCard | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  const name = text(c.name, 120);
  if (!isId(c.id) || (c.kind !== "port" && c.kind !== "airport") || name === null || !isLat(c.lat) || !isLon(c.lon)) {
    return null;
  }
  const pairs = (value: unknown): [string, string][] => (Array.isArray(value) ? value : []).slice(0, 12)
    .map((pair) => (Array.isArray(pair) ? [text(pair[0], 40), text(pair[1])] : [null, null]))
    .filter((pair): pair is [string, string] => pair[0] !== null && pair[1] !== null);
  const runways = Array.isArray(c.runways) ? c.runways.slice(0, 12).flatMap((one: unknown) => {
    if (typeof one !== "object" || one === null) return [];
    const r = one as Record<string, unknown>;
    const metres = (value: unknown): number | null => (finite(value) && value > 0 && value < 20_000 ? Math.round(value) : null);
    return [{ name: text(r.name, 20), length_m: metres(r.length_m), width_m: metres(r.width_m), surface: text(r.surface, 40),
      lit: r.lit === true, closed: r.closed === true }];
  }) : null;
  const planes = typeof c.planes === "object" && c.planes !== null ? c.planes as Record<string, unknown> : null;
  const ships = typeof c.ships === "object" && c.ships !== null ? c.ships as Record<string, unknown> : {};
  const heading = typeof c.heading === "object" && c.heading !== null ? c.heading as Record<string, unknown> : null;
  const headingRows = heading && Array.isArray(heading.rows)
    ? heading.rows.slice(0, ROWS_AT_MOST).map(shipRow).filter((row) => row !== null) : [];
  const cameras = Array.isArray(c.cameras_near) ? c.cameras_near.slice(0, 5).flatMap((row: unknown) => {
    if (!Array.isArray(row)) return [];
    const [id, cameraName, km, mode] = row as unknown[];
    if (typeof id !== "string" || id.length > 200 || !finite(km)) return [];
    return [[id, text(cameraName, 80), km, MODES.includes(mode as CameraMode) ? mode as CameraMode : "link"] as
      [string, string | null, number, CameraMode]];
  }) : null;
  const news = Array.isArray(c.news_near) ? c.news_near.slice(0, 5).flatMap((row: unknown) => {
    if (!Array.isArray(row)) return [];
    const [id, title, km] = row as unknown[];
    const words = text(title);
    if (typeof id !== "string" || id.length > 200 || words === null) return [];
    return [[id, words, finite(km) ? km : null] as [string, string, number | null]];
  }) : null;
  const weather = typeof c.weather === "object" && c.weather !== null ? c.weather as Record<string, unknown> : {};
  const links = typeof c.links === "object" && c.links !== null ? c.links as Record<string, unknown> : {};
  const wikipedia = hostOf(links.wikipedia);
  return {
    id: c.id, kind: c.kind, name, title: text(c.title, 160) ?? name,
    codes: (Array.isArray(c.codes) ? c.codes : []).slice(0, 6).map((code) => text(code, 12)).filter((code) => code !== null),
    where: text(c.where), size: text(c.size, 80) ?? (c.kind === "port" ? "Port" : "Airport"), lat: c.lat, lon: c.lon,
    facts: pairs(c.facts), runways,
    planes: planes ? { on: planes.on === true, km: finite(planes.km) ? planes.km : 20, count: whole(planes.count),
      ground: whole(planes.ground), low: whole(planes.low) } : null,
    ships: { on: ships.on === true, km: finite(ships.km) ? ships.km : 10, count: whole(ships.count),
      stopped: whole(ships.stopped), moving: whole(ships.moving) },
    heading: heading ? { on: heading.on === true, count: Math.max(whole(heading.count), headingRows.length), rows: headingRows } : null,
    arriving: routes(c.arriving), leaving: routes(c.leaving),
    cameras_near: cameras, news_near: news,
    weather: { on: weather.on === true, in_view: weather.in_view === true, reading: weatherOf(weather.reading) },
    // Wikipedia only on a host of wikipedia.org (the engine checks again before it opens anything).
    links: { wikipedia: wikipedia && /\.wikipedia\.org$/.test(wikipedia) ? wikipedia : null, site: hostOf(links.site) },
    boards: text(c.boards), credits: (Array.isArray(c.credits) ? c.credits : []).slice(0, 4).map((one) => text(one))
      .filter((one) => one !== null),
    lists: c.lists === "full" || c.lists === "fake" ? c.lists : "none",
  };
}

// ---------------------------------------------------------------- the marks

/** Whether a mark is drawn at this zoom, and whether its name (or, for an airport, its code) is. */
export const markShows = (mark: InfraMark, zoom: number): boolean => zoom >= mark.mark_from;
export const nameShows = (mark: InfraMark, zoom: number): boolean => zoom >= mark.name_from;

/** A port's ring, in pixels before the screen's scale: by its size. */
export const RING_RADIUS: Record<InfraMark["size"], number> = { large: 7, medium: 5.5, small: 4.5, "very small": 3.5 };
/** An airport's plane sign, in pixels before the scale. */
export const PLANE_SIGN: Record<InfraMark["size"], number> = { large: 17, medium: 14, small: 12, "very small": 12 };
export const LABEL_SIZE = 11;
/** The label's left edge lies this far right of the mark's middle. */
export const LABEL_GAP = 9;

/**
 * What a mark's label says at this zoom: an airport its code from its mark's
 * zoom, its name added from its name's zoom; a port its name from its name's
 * zoom. Empty: no label.
 */
export function labelText(mark: InfraMark, zoom: number): string {
  if (!markShows(mark, zoom)) return "";
  const named = nameShows(mark, zoom);
  if (mark.kind === "airport") {
    if (!named) return mark.code ?? "";
    return mark.code ? `${mark.code} ${mark.name}` : mark.name;
  }
  return named ? mark.name : "";
}

/** How wide a label is, in pixels: near enough for keeping names apart (the font is the PC's own). */
export function labelWidth(words: string, size: number): number {
  return Math.ceil(words.length * size * 0.56) + 4;
}

export interface Placed { id: string; text: string }

/**
 * Whether the marks and words chosen now are the ones drawn already: the
 * same marks (the very objects, so a new answer from the engine always
 * counts as new) and the same words on the same marks. Then the drawn rows
 * are kept, and deck.gl builds nothing again.
 */
export function sameDrawn<M, L extends { mark: M; text: string }>(drawn: readonly M[], shown: readonly M[],
  drawnLabels: readonly L[], labels: readonly L[]): boolean {
  return drawn.length === shown.length && drawn.every((mark, index) => mark === shown[index])
    && drawnLabels.length === labels.length
    && drawnLabels.every((label, index) => label.mark === labels[index]!.mark && label.text === labels[index]!.text);
}

/**
 * Which labels show when the map rests: the larger places first, a label
 * that would overlap one already placed (or another mark) is left out. The
 * marks themselves always stay. `at` gives a mark's place on the screen in
 * pixels, or null when it is not on show (off screen, or behind the ball).
 */
export function chooseLabels(marks: readonly InfraMark[], zoom: number, scale: number,
  at: (mark: InfraMark) => { x: number; y: number } | null): Placed[] {
  type Box = [number, number, number, number];
  const size = LABEL_SIZE * scale;
  const spots: { mark: InfraMark; x: number; y: number; box: Box }[] = [];
  for (const mark of marks) {
    if (!markShows(mark, zoom)) continue;
    const point = at(mark);
    if (!point) continue;
    const half = (mark.kind === "airport" ? PLANE_SIGN[mark.size] / 2 : RING_RADIUS[mark.size]) * scale;
    spots.push({ mark, x: point.x, y: point.y, box: [point.x - half, point.y - half, point.x + half, point.y + half] });
  }
  const hit = (one: Box, other: Box): boolean => one[0] < other[2] && one[2] > other[0] && one[1] < other[3] && one[3] > other[1];
  const named: Box[] = [];
  // A name is never written over another name, nor over the mark of a place as large as its own or larger
  // (a smaller place's mark may lie under a larger place's name: the larger come first).
  const overlaps = (box: Box, skip: number, rank: number): boolean => named.some((other) => hit(box, other))
    || spots.some((spot, index) => index !== skip && spot.mark.rank >= rank && hit(box, spot.box));
  const placed: Placed[] = [];
  spots.forEach(({ mark, x, y }, index) => {
    const words = labelText(mark, zoom);
    if (!words) return;
    const left = x + LABEL_GAP * scale;
    const box: Box = [left, y - size * 0.65, left + labelWidth(words, size), y + size * 0.65];
    if (overlaps(box, index, mark.rank)) {
      // An airport whose name does not fit keeps its code, when that fits.
      if (mark.kind !== "airport" || !mark.code || words === mark.code) return;
      const short: Box = [left, box[1], left + labelWidth(mark.code, size), box[3]];
      if (overlaps(short, index, mark.rank)) return;
      named.push(short);
      placed.push({ id: mark.id, text: mark.code });
      return;
    }
    named.push(box);
    placed.push({ id: mark.id, text: words });
  });
  return placed;
}

// ---------------------------------------------------------------- the switches

/** What a switch says under its name while it is on. */
export function switchWords(shown: number, lists: InfraView["lists"] | null, zoom: number): string {
  if (lists === "none") return "no lists";
  if (lists === "broken") return "unreadable";
  if (shown === 0 && zoom < 4) return "zoom in";
  return String(shown);
}

// ---------------------------------------------------------------- the card

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** Planes within 20 km now: "16 within 20 km: 13 on the ground, 2 low"; or why there are none to count. */
export function planesWords(planes: NonNullable<InfraCard["planes"]>): string {
  if (!planes.on) return "Switch on Planes to see them.";
  if (planes.count === 0) return `No plane within ${planes.km} km now.`;
  const parts = [`${plural(planes.ground, "on the ground", "on the ground")}`, `${planes.low.toLocaleString("en-GB")} low`];
  return `${plural(planes.count, "plane")} within ${planes.km} km: ${parts.join(", ")}.`;
}

/** Ships within 10 km now: "24 within 10 km: 20 stopped, 4 moving". */
export function shipsWords(ships: InfraCard["ships"]): string {
  if (!ships.on) return "Switch on Ships to see them.";
  if (ships.count === 0) return `No ship within ${ships.km} km now.`;
  return `${plural(ships.count, "ship")} within ${ships.km} km: ${ships.stopped.toLocaleString("en-GB")} stopped, `
    + `${ships.moving.toLocaleString("en-GB")} moving.`;
}

/** The sentence over a list of ships that name the port. */
export function headingWords(heading: NonNullable<InfraCard["heading"]>): string {
  if (!heading.on) return "Switch on Ships to see them.";
  if (heading.count === 0) return "No ship on the map names this port as its destination.";
  const more = heading.count > heading.rows.length ? ` (the nearest ${heading.rows.length} shown)` : "";
  return `${plural(heading.count, "ship")} on the map ${heading.count === 1 ? "names" : "name"} this port as `
    + `${heading.count === 1 ? "its" : "their"} destination${more}.`;
}

/** The sentence over Arriving or Leaving; said plainly when no route is known. */
export function routesWords(routes: InfraRoutes, which: "arriving" | "leaving"): string {
  if (!routes.on) return "Switch on Planes to see them.";
  if (routes.near === 0) return `No plane within ${routes.km} km now.`;
  if (routes.known === 0) {
    return `No route is known for the ${plural(routes.near, "plane")} within ${routes.km} km: a plane's route is `
      + "read when its details are opened, and not every flight has one.";
  }
  const verb = which === "arriving" ? "heading here" : "that left here";
  if (routes.count === 0) {
    return `None of the ${plural(routes.known, "plane")} with a known route within ${routes.km} km is ${verb === "heading here"
      ? "heading here" : "from here"}.`;
  }
  return `${plural(routes.count, "plane")} within ${routes.km} km ${verb}, by ${routes.count === 1 ? "its" : "their"} `
    + `planned route (of ${routes.known.toLocaleString("en-GB")} with a known route).`;
}

/** One runway: "04L/22R: 3,500 m, asphalt, lit" (feet in imperial units). */
export function runwayWords(runway: NonNullable<InfraCard["runways"]>[number], units: Settings["units"]): string {
  const parts: string[] = [];
  if (runway.length_m !== null) {
    parts.push(units === "imperial" ? `${Math.round(runway.length_m / 0.3048).toLocaleString("en-GB")} ft`
      : `${runway.length_m.toLocaleString("en-GB")} m`);
  }
  if (runway.surface) parts.push(runway.surface);
  if (runway.lit) parts.push("lit");
  if (runway.closed) parts.push("closed");
  return `${runway.name ?? "Runway"}: ${parts.join(", ") || "no facts"}`;
}

/** A plane row's words: "from Frankfurt (FRA) · 70 km · 11,700 ft". */
export function planeRowFacts(row: InfraPlaneRow, which: "arriving" | "leaving", km: (value: number) => string): string {
  const parts = [];
  if (row[2]) parts.push(`${which === "arriving" ? "from" : "to"} ${row[2]}`);
  parts.push(km(row[3]));
  if (row[4] !== null) parts.push(row[4] === 0 ? "on the ground" : `${Math.round(row[4]).toLocaleString("en-GB")} ft`);
  return parts.join(" · ");
}

/** What the card's weather line says. */
export function weatherWords(weather: InfraCard["weather"]): string | null {
  if (!weather.on) return "Switch on Weather to see it here.";
  if (!weather.in_view) return "The weather is read for the area in view: bring this place into view to see it here.";
  if (!weather.reading) return "No weather reading for the area in view yet.";
  return null;
}
