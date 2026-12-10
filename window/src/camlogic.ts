// The parts of the camera and weather work that are plain reckoning: no map,
// no page. Kept apart so that they can be tested without a browser.

import { lonDelta, wrapLon } from "./motion";
import { CAMERAS_FROM_ZOOM, LIVE_CAMERAS_FROM_ZOOM } from "./protocol";
import type { CameraDetail, CameraKind, CameraMarker, CameraMode, Settings, SourceStatus } from "./protocol";

/** [west, south, east, north]; west is greater than east across the 180 degree line. */
export type Box = readonly [number, number, number, number];

// ---------------------------------------------------------------- boxes

function widthOf(box: Box): number {
  const width = box[2] - box[0];
  return width < 0 ? width + 360 : width;
}

/** The box made larger on every side by a share of its own size. */
export function growBox(box: Box, share: number): [number, number, number, number] {
  const width = widthOf(box);
  const south = Math.max(-90, box[1] - (box[3] - box[1]) * share);
  const north = Math.min(90, box[3] + (box[3] - box[1]) * share);
  if (width * (1 + 2 * share) >= 360) return [-180, south, 180, north];
  return [wrapLon(box[0] - width * share), south, wrapLon(box[2] + width * share), north];
}

export function inBox(lat: number, lon: number, box: Box): boolean {
  if (lat < box[1] || lat > box[3]) return false;
  return box[0] <= box[2] ? lon >= box[0] && lon <= box[2] : lon >= box[0] || lon <= box[2];
}

/** True when every point of `inner` lies in `outer`. */
export function boxInside(inner: Box, outer: Box): boolean {
  if (inner[1] < outer[1] || inner[3] > outer[3]) return false;
  const outerWidth = widthOf(outer);
  if (outerWidth >= 360) return true;
  // How far east of the outer box's west edge the inner box starts.
  const start = lonDelta(outer[0], inner[0]);
  return start >= 0 && start + widthOf(inner) <= outerWidth;
}

// ---------------------------------------------------------------- cameras

/** Camera ids look like "c:<source id>:<the source's own id>". */
export function sourceOfCamera(id: string): string {
  return id.split(":")[1] ?? "";
}

export const KIND_WORDS: Record<CameraKind, string> = {
  road: "Road camera", city: "City camera", port: "Port camera", airport: "Airport camera",
  weather: "Weather camera", other: "Camera",
};

/**
 * Cameras are a family of their own between the ships' blues and the planes'
 * ambers: greens and pale tones. The kind picks the shade, on the map and in
 * the ring menu of a camera group alike.
 */
export const KIND_COLOURS: Record<CameraKind, [number, number, number]> = {
  road: [164, 226, 92],
  city: [238, 240, 220],
  port: [140, 240, 214],
  airport: [240, 226, 130],
  weather: [196, 206, 255],
  other: [176, 190, 182],
};

/**
 * A camera whose live video plays inside Planeteer - MAATS. Today that is a
 * YouTube stream only: Iowa's live video ("hls") cannot be played yet, so it
 * keeps the colour of its kind and its words say it shows a still.
 */
export function playsLive(mode: CameraMode): boolean {
  return mode === "youtube";
}

/**
 * Such a camera is a deep crimson with a pale outline, whatever its kind, on
 * the map and in the ring menu. The crimson is kept well apart from the other
 * reds of the map (military planes, severe news, hazard areas, sinking ships),
 * and the pale outline keeps it easy to see on the dark looks (Operations, and
 * Satellite's photos); on the pale Terrain and Seabed looks the crimson itself stands out. Colour is never the only sign: the hover card and the ring menu say
 * "live" in words. The same crimson is --live in styles.css.
 */
export const LIVE_COLOUR: [number, number, number] = [184, 14, 60];
export const LIVE_RIM: [number, number, number, number] = [255, 236, 240, 240];

/** The colour a camera is drawn in: crimson for one that plays live here, else the colour of its kind. */
export function cameraColour(kind: CameraKind, mode: CameraMode): [number, number, number] {
  return playsLive(mode) ? LIVE_COLOUR : KIND_COLOURS[kind] ?? KIND_COLOURS.other;
}

/**
 * The zoom a camera's marker shows from: a live stream (the hand-picked
 * YouTube list, a few dozen markers) from zoom 5, every other camera from zoom 9.
 * The engine decides by source and sends nothing else out there; the window
 * uses this to drop what it holds the moment the map zooms out past 9.
 */
export function shownFromZoom(mode: CameraMode): number {
  return playsLive(mode) ? LIVE_CAMERAS_FROM_ZOOM : CAMERAS_FROM_ZOOM;
}

export function markerShows(marker: CameraMarker, zoom: number): boolean {
  return zoom >= shownFromZoom(marker[3]);
}

/**
 * The zoom as the engine is told it: cut down to one decimal, never rounded
 * up, so that a map at 8.96 is not told as 9.0 (which would have the engine
 * read every camera, and Windy, for markers the window then throws away).
 */
export function zoomDown(zoom: number): number {
  return Math.floor(zoom * 10 + 1e-9) / 10;
}

/** What a stream's camera looks at, for "not by the port". */
const NOT_THE: Partial<Record<CameraKind, string>> = { port: "the port", airport: "the airport", city: "the city" };

/**
 * Who runs a camera, in plain words, or "" when the engine says nothing about
 * it (every source but the hand-picked YouTube streams):
 *   owner    "Run by the Port of Rotterdam"
 *   channel  "Run by StreamTime Live, not by the port" (a webcam channel or a broadcaster)
 *   unknown  "Who runs this camera is not known"
 * Anything else, and an owner or channel with no name, counts as unknown.
 */
export function runByWords(camera: Pick<CameraDetail, "kind" | "runs_it" | "operator">): string {
  const said = camera.runs_it;
  if (said === undefined || said === null) return "";
  const who = typeof camera.operator === "string" ? camera.operator.trim() : "";
  if (said === "owner" && who) return `Run by ${who}`;
  if (said === "channel" && who) return `Run by ${who}, not by ${NOT_THE[camera.kind] ?? "the place it shows"}`;
  return "Who runs this camera is not known";
}

/**
 * "The video runs about 10 minutes behind real time" for a stream its owner
 * delays on purpose (the ships and planes on the map are live); "" otherwise.
 */
export function delayWords(minutes: number | null | undefined): string {
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) return "";
  return `The video runs about ${minutes} minute${minutes === 1 ? "" : "s"} behind real time`;
}

export const MODE_WORDS: Record<CameraMode, string> = {
  image: "Still picture", hls: "Still of a video camera", youtube: "Live stream", link: "Link to its page",
};

/** A picture is never asked for more often than this, whatever its source says. */
export const RELOAD_FASTEST_S = 30;
/** The still shown in place of live video is asked again this often when its source names no pace. */
const VIDEO_STILL_RELOAD_S = 300;
/** After a picture failed to load it is tried again no sooner than this. */
const RETRY_S = 60;

/**
 * Seconds until the picture is asked for again, or null for "never". Never
 * faster than 30 s and never faster than the source's own pace.
 */
export function reloadSeconds(mode: CameraMode, refreshS: number | null): number | null {
  if (mode === "hls") return Math.max(RELOAD_FASTEST_S, refreshS ?? VIDEO_STILL_RELOAD_S);
  if (mode !== "image" || refreshS === null || !(refreshS > 0)) return null;
  return Math.max(RELOAD_FASTEST_S, refreshS);
}

/** Seconds until a picture that failed to load is tried again. */
export function retrySeconds(mode: CameraMode, refreshS: number | null): number {
  return Math.max(RETRY_S, reloadSeconds(mode, refreshS) ?? 0);
}

/**
 * The address to load a picture from on its n-th reload (0: the first load).
 * A plain address gets a counter, so that the browser asks again instead of
 * showing its copy. An address that already carries a question mark is left
 * exactly as it is: its parameters may be a signature or a key of the
 * owner's, which one more parameter could break. So is an address the engine
 * has just changed (some expire): it is new to the browser anyway.
 */
export function pictureAddress(url: string, reload: number, changed: boolean): string {
  if (reload === 0 || changed || url.includes("?") || url.startsWith("data:") || url.startsWith("blob:")) {
    return url;
  }
  const [address, fragment] = url.split("#", 2);
  return `${address}?t=${reload}${fragment === undefined ? "" : `#${fragment}`}`;
}

/** Only https addresses (and pictures carried in the address itself) are ever put on the page. */
export function isPictureAddress(url: string | null | undefined): url is string {
  return typeof url === "string" && /^(https:\/\/|data:image\/)/.test(url);
}

/** Only https addresses become links. */
export function isWebAddress(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https:\/\/[^\s/]+/.test(url);
}

/**
 * The site an address belongs to, for telling the user where a button leads:
 * "www.example.org". Also for plain http addresses: the engine may open such a
 * page in the PC's browser, and the user is told where that leads all the same.
 */
export function siteOf(url: string | null | undefined): string {
  if (typeof url !== "string" || !/^https?:\/\/[^\s/]+/.test(url)) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** True for an address that is not sent over a secured connection (http, not https). */
export function isPlainHttp(url: string | null | undefined): boolean {
  return typeof url === "string" && /^http:\/\//i.test(url);
}

// ---------------------------------------------------------------- cameras on one spot

/**
 * Many owners publish several views from one mast, all at the same position.
 * Drawn one by one they would lie exactly on top of each other, and only the
 * top one could ever be chosen. So the cameras of one spot share one marker.
 */
export interface Spot {
  /** The camera whose marker is drawn for the spot. */
  head: CameraMarker;
  /** Every camera of the spot, the head included. */
  ids: string[];
}

/** Which marker wins a spot, and which is drawn on top where two lie close: the more MAATS can show itself. */
export const MODE_RANK: Record<CameraMode, number> = { link: 0, hls: 1, image: 2, youtube: 3 };

const spotKey = (marker: CameraMarker): string => `${marker[1].toFixed(4)},${marker[2].toFixed(4)}`;

/**
 * The markers gathered by spot (positions equal to four decimals, about ten
 * metres). The spots come in drawing order: link-only ones first, so that a
 * camera MAATS can show itself is drawn, and pointed at, on top of a link
 * that lies a few pixels away.
 */
export function spotsOf(markers: readonly CameraMarker[]): Spot[] {
  const rank = (marker: CameraMarker): number => MODE_RANK[marker[3]] ?? 0;
  const spots = new Map<string, Spot>();
  for (const marker of markers) {
    const key = spotKey(marker);
    const spot = spots.get(key);
    if (!spot) {
      spots.set(key, { head: marker, ids: [marker[0]] });
      continue;
    }
    spot.ids.push(marker[0]);
    const better = rank(marker) - rank(spot.head);
    if (better > 0 || (better === 0 && marker[0] < spot.head[0])) spot.head = marker;
  }
  const list = [...spots.values()];
  for (const spot of list) spot.ids.sort();
  return list.sort((a, b) => rank(a.head) - rank(b.head) || (a.head[0] < b.head[0] ? -1 : 1));
}

/**
 * What to call each camera of one spot on its button: the way it looks where
 * the source says and no two look the same way, else its name where the names
 * differ, else "View 1", "View 2" ...
 */
export function viewLabels(same: NonNullable<CameraDetail["same_place"]>): string[] {
  const distinct = (values: (string | null)[]): boolean =>
    values.every((value) => !!value) && new Set(values).size === values.length;
  const directions = same.map((one) => one[3]);
  if (distinct(directions)) return directions as string[];
  const names = same.map((one) => one[1]);
  if (distinct(names)) return names as string[];
  return same.map((one, index) => `View ${index + 1}${one[3] ? `, ${one[3]}` : ""}`);
}

const YOUTUBE_PLAYER = "https://www.youtube-nocookie.com/embed/";
/**
 * How the player is told which app shows it (YouTube's player setting
 * `widget_referrer`): the project's public home, the same on every PC and in
 * every version, over https. The page's own address (http://127.0.0.1 and a
 * port that changes on every start) says nothing about the app.
 * `origin` is left out: it is only for pages that drive the player from
 * their own script, which this one does not.
 */
export const APP_HOME = "https://github.com/PastFumbler/MAATS";
const PLAYER_SETTINGS = `autoplay=1&widget_referrer=${encodeURIComponent(APP_HOME)}`;

/**
 * The address of YouTube's own player for a stream. The engine sends a bare
 * video id (11 characters) or a channel id ("UC" and 22 more), never an
 * address. Anything else gives null: no frame is made.
 */
export function youtubeFrame(id: string): string | null {
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return `${YOUTUBE_PLAYER}${id}?${PLAYER_SETTINGS}`;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) return `${YOUTUBE_PLAYER}live_stream?channel=${id}&${PLAYER_SETTINGS}`;
  return null;
}

/** True for an address of YouTube's own player as youtubeFrame makes it. */
export function isYouTubePlayer(address: string): boolean {
  return address.startsWith(YOUTUBE_PLAYER);
}

/** The only sites whose own player may be framed besides YouTube's. */
const PLAYER_SITES = ["webcams.windy.com"];

/** The address of an owner's player frame if it is one MAATS allows, else null. */
export function playerFrame(url: string | null | undefined): string | null {
  return isWebAddress(url) && PLAYER_SITES.includes(siteOf(url)) ? url : null;
}

// ---------------------------------------------------------------- camera sources

export interface CameraSummary {
  /** One state for all camera sources together. */
  state: SourceStatus["state"];
  /** Cameras held by the sources in use. */
  count: number;
  /** Sources in use, and how many of those failed their last fetch. */
  used: number; failing: number;
  /** Sources in use whose first list is still on its way. */
  loading: number;
  /** Every camera source the engine knows, in use or not. */
  total: number;
}

/** Sums the camera sources up for the one "Cameras" entry in the bottom strip. */
export function summariseCameras(sources: readonly SourceStatus[]): CameraSummary {
  const used = sources.filter((source) => source.state !== "off");
  const has = (state: SourceStatus["state"]) => used.some((source) => source.state === state);
  const failing = used.filter((source) => source.state === "error" || source.state === "stale").length;
  let state: SourceStatus["state"] = "off";
  if (has("live") || has("stale")) state = "live";
  else if (has("connecting")) state = "connecting";
  else if (has("error")) state = "error";
  return {
    state, failing, used: used.length, total: sources.length,
    loading: used.filter((source) => source.state === "connecting").length,
    count: used.reduce((sum, source) => sum + source.count, 0),
  };
}

/**
 * The two settings after the user switched one camera source on or off.
 * `cameras_on` lists opt-in sources switched on, `cameras_off` default
 * sources switched off; a source is only ever in the list it belongs to.
 */
export function switchCameraSource(settings: Pick<Settings, "cameras_on" | "cameras_off">,
  source: Pick<SourceStatus, "id" | "default_on">, on: boolean): Required<Pick<Settings, "cameras_on" | "cameras_off">> {
  const without = (list: readonly string[] | undefined) => (list ?? []).filter((id) => id !== source.id);
  const optIn = source.default_on === false;
  return {
    cameras_on: optIn && on ? [...without(settings.cameras_on), source.id] : without(settings.cameras_on),
    cameras_off: !optIn && !on ? [...without(settings.cameras_off), source.id] : without(settings.cameras_off),
  };
}

// ---------------------------------------------------------------- weather

/** The readout is fetched again every 15 minutes; older than this it is shown dim. */
export const WEATHER_STALE_S = 25 * 60;

export function weatherIsStale(at: number | null, now: number): boolean {
  return at === null || now - at > WEATHER_STALE_S;
}

/**
 * Which way the wind arrow points, in degrees clockwise from up. Weather
 * services give the direction the wind comes FROM; the arrow shows where it
 * is going, as a wind sock would.
 */
export function windArrowDegrees(fromDegrees: number): number {
  return (((Math.round(fromDegrees) + 180) % 360) + 360) % 360;
}
