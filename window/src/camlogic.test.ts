// Tests of the camera and weather reckoning. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  boxInside, cameraColour, growBox, inBox, isPictureAddress, KIND_COLOURS, LIVE_COLOUR, LIVE_RIM, MODE_WORDS, playsLive, isPlainHttp, isWebAddress, pictureAddress, playerFrame,
  reloadSeconds, retrySeconds, siteOf, sourceOfCamera, spotsOf, summariseCameras, switchCameraSource,
  viewLabels, weatherIsStale, windArrowDegrees, youtubeFrame, APP_HOME, isYouTubePlayer,
  delayWords, markerShows, runByWords, shownFromZoom, zoomDown,
} from "./camlogic";
import { classColour, NEWS_SEVERE, SINKING } from "./palette";
import { CAMERAS_FROM_ZOOM, LIVE_CAMERAS_FROM_ZOOM } from "./protocol";
import type { CameraMarker, SourceStatus } from "./protocol";
import { distance, temperature, windSpeed } from "./ui/format";

function source(id: string, state: SourceStatus["state"], count: number, defaultOn = true): SourceStatus {
  return {
    id, label: id, kind: "cameras", state, detail: "", count, age: null, credit: "", link: "",
    credit_detail: "", default_on: defaultOn, enabled: state !== "off",
  };
}

test("a box grows on every side, and stays on the globe", () => {
  assert.deepEqual(growBox([10, 50, 12, 51], 0.25), [9.5, 49.75, 12.5, 51.25]);
  // Across the 180 degree line: west stays greater than east.
  const across = growBox([179, -10, -179, -8], 0.5);
  assert.deepEqual(across, [178, -11, -178, -7]);
  assert.deepEqual(growBox([-170, 80, 170, 89], 0.25), [-180, 77.75, 180, 90]);
});

test("a box inside another, also across the 180 degree line", () => {
  const outer = growBox([10, 50, 12, 51], 0.25);
  assert.ok(boxInside([10, 50, 12, 51], outer));
  assert.ok(boxInside([9.6, 49.8, 11.6, 50.8], outer));
  assert.ok(!boxInside([9.4, 50, 11.4, 51], outer), "it sticks out to the west");
  assert.ok(!boxInside([10, 50.5, 12, 51.5], outer), "it sticks out to the north");
  assert.ok(boxInside([179.5, -9, -179.5, -8.5], [178, -11, -178, -7]));
  assert.ok(!boxInside([177, -9, -179.5, -8.5], [178, -11, -178, -7]));
  assert.ok(!boxInside([-177.9, -9, -177, -8.5], [178, -11, -178, -7]));
  assert.ok(boxInside([170, 0, -170, 1], [-180, -5, 180, 5]));
});

test("a point in a box", () => {
  assert.ok(inBox(50.5, 11, [10, 50, 12, 51]));
  assert.ok(!inBox(50.5, 13, [10, 50, 12, 51]));
  assert.ok(inBox(0, -179.5, [179, -1, -179, 1]));
  assert.ok(!inBox(0, 0, [179, -1, -179, 1]));
});

test("a camera's source is the middle of its id", () => {
  assert.equal(sourceOfCamera("c:fi:C0150301"), "fi");
  assert.equal(sourceOfCamera("c:us-iowa:12:b"), "us-iowa");
  assert.equal(sourceOfCamera("nonsense"), "");
});

test("a picture is never asked for faster than 30 s or than its source's pace", () => {
  assert.equal(reloadSeconds("image", 5), 30);
  assert.equal(reloadSeconds("image", 30), 30);
  assert.equal(reloadSeconds("image", 600), 600);
  assert.equal(reloadSeconds("image", null), null, "no pace named: the picture is not asked for again");
  assert.equal(reloadSeconds("image", 0), null);
  assert.equal(reloadSeconds("hls", null), 300, "the still shown in place of video");
  assert.equal(reloadSeconds("hls", 10), 30);
  assert.equal(reloadSeconds("youtube", 60), null);
  assert.equal(reloadSeconds("link", 60), null);
  assert.equal(retrySeconds("image", 5), 60);
  assert.equal(retrySeconds("image", null), 60);
  assert.equal(retrySeconds("image", 900), 900);
});

test("a reload counter is added only where it can do no harm", () => {
  const plain = "https://cams.example/a/1.jpg";
  assert.equal(pictureAddress(plain, 0, true), plain, "the first load asks for the address as it is");
  assert.equal(pictureAddress(plain, 3, false), `${plain}?t=3`);
  // Parameters may be the owner's signature or key: not one more is added.
  const signed = "https://cams.example/a/1.jpg?token=abc&size=720";
  assert.equal(pictureAddress(signed, 3, false), signed);
  // An address the engine has just renewed is new to the browser anyway.
  assert.equal(pictureAddress("https://cams.example/a/2.jpg", 3, true), "https://cams.example/a/2.jpg");
  assert.equal(pictureAddress("data:image/png;base64,AAAA", 2, false), "data:image/png;base64,AAAA");
  assert.equal(pictureAddress("https://cams.example/a.jpg#x", 1, false), "https://cams.example/a.jpg?t=1#x");
});

test("only https addresses reach the page", () => {
  assert.ok(isPictureAddress("https://cams.example/a.jpg"));
  assert.ok(isPictureAddress("data:image/png;base64,AAAA"));
  for (const bad of ["http://cams.example/a.jpg", "javascript:alert(1)", "data:text/html,<p>", "", null, undefined]) {
    assert.ok(!isPictureAddress(bad), String(bad));
    assert.ok(!isWebAddress(bad), String(bad));
  }
  assert.ok(isWebAddress("https://example.org/page"));
  assert.equal(siteOf("https://www.example.org/cams/12?x=1"), "www.example.org");
  assert.equal(siteOf("javascript:alert(1)"), "");
  // A plain http page is never linked or loaded by the window, but the user is
  // told where the engine's "Open in browser" leads, and that it is not secure.
  assert.equal(siteOf("http://webcam.example.nl/"), "webcam.example.nl");
  assert.ok(isPlainHttp("http://webcam.example.nl/") && !isPlainHttp("https://example.org/"));
  assert.ok(!isPlainHttp(null) && !isPlainHttp("ftp://example.org/"));
  assert.equal(siteOf("ftp://example.org/x"), "");
  assert.equal(siteOf(null), "");
});

test("cameras on one spot share one marker; cameras MAATS can show are drawn above links", () => {
  const marker = (id: string, lat: number, lon: number, mode: CameraMarker[3]): CameraMarker =>
    [id, lat, lon, mode, "road"];
  const spots = spotsOf([
    marker("c:fi:C2", 60.5, 25.5, "image"),
    marker("c:osm:n1", 51.9, 4.48, "link"),
    marker("c:fi:C1", 60.5, 25.5, "image"),
    marker("c:youtube:x", 51.9004, 4.48, "youtube"),          // 44 metres from the link: another spot
    marker("c:fi:C9", 60.50001, 25.50001, "image"),            // a metre off: the same spot
    marker("c:osm:n2", 60.5, 25.5, "link"),
    marker("c:us-iowa:v", 41.6, -93.6, "hls"),
  ]);
  assert.deepEqual(spots.map((spot) => [spot.head[0], spot.ids]), [
    ["c:osm:n1", ["c:osm:n1"]],
    ["c:us-iowa:v", ["c:us-iowa:v"]],
    // The head is a camera with a picture, never the link; the lowest id of those.
    ["c:fi:C1", ["c:fi:C1", "c:fi:C2", "c:fi:C9", "c:osm:n2"]],
    ["c:youtube:x", ["c:youtube:x"]],
  ]);
  assert.deepEqual(spotsOf([]), []);
});

test("the views of one spot are called by where they look, else by name, else by number", () => {
  assert.deepEqual(viewLabels([["a", "Mast", "image", "North"], ["b", "Mast", "image", "South"]]), ["North", "South"]);
  assert.deepEqual(viewLabels([["a", "Bridge east", "image", null], ["b", "Bridge west", "image", null]]),
    ["Bridge east", "Bridge west"]);
  assert.deepEqual(viewLabels([["a", "Mast", "image", null], ["b", "Mast", "image", null], ["c", "Mast", "image", null]]),
    ["View 1", "View 2", "View 3"]);
  // Two that look the same way cannot be told apart by that alone.
  assert.deepEqual(viewLabels([["a", "Mast", "image", "North"], ["b", "Mast", "image", "North"], ["c", null, "link", null]]),
    ["View 1, North", "View 2, North", "View 3"]);
});

test("YouTube's player is framed for a video id or a channel id, and nothing else", () => {
  // The player is told the app's fixed public home (widget_referrer), never an "origin".
  const home = "widget_referrer=https%3A%2F%2Fgithub.com%2FPastFumbler%2FMAATS";
  assert.equal(youtubeFrame("abcDEF12_-x"), `https://www.youtube-nocookie.com/embed/abcDEF12_-x?autoplay=1&${home}`);
  assert.equal(youtubeFrame("UCabcdefghijklmnopqrstuv"),
    `https://www.youtube-nocookie.com/embed/live_stream?channel=UCabcdefghijklmnopqrstuv&autoplay=1&${home}`);
  for (const id of ["abcDEF12_-x", "UCabcdefghijklmnopqrstuv"]) {
    const address = new URL(youtubeFrame(id) ?? "");
    assert.equal(address.searchParams.get("widget_referrer"), APP_HOME);
    assert.equal(address.searchParams.has("origin"), false);
    assert.ok(isYouTubePlayer(address.href));
  }
  assert.equal(isYouTubePlayer("https://webcams.windy.com/webcams/public/embed/player/123/day"), false);
  for (const bad of ["", "short", "https://evil.example/x", "abcDEF12_-x/../y", "abcDEF12_-x?x=1", "abc DEF12_-"]) {
    assert.equal(youtubeFrame(bad), null, bad);
  }
});

test("only a known owner's player may be framed", () => {
  const windy = "https://webcams.windy.com/webcams/public/embed/player/123/day";
  assert.equal(playerFrame(windy), windy);
  assert.equal(playerFrame("https://webcams.windy.com.evil.example/x"), null);
  assert.equal(playerFrame("https://evil.example/webcams.windy.com"), null);
  assert.equal(playerFrame("http://webcams.windy.com/x"), null);
  assert.equal(playerFrame(null), null);
  assert.equal(playerFrame(undefined), null);
});

test("the camera sources are summed up into one light", () => {
  assert.deepEqual(summariseCameras([source("a", "off", 0), source("b", "off", 0)]),
    { state: "off", count: 0, used: 0, failing: 0, loading: 0, total: 2 });
  assert.deepEqual(summariseCameras([source("a", "connecting", 0), source("b", "off", 0)]),
    { state: "connecting", count: 0, used: 1, failing: 0, loading: 1, total: 2 });
  assert.deepEqual(
    summariseCameras([source("a", "live", 100), source("b", "stale", 20), source("c", "error", 0),
      source("d", "connecting", 0), source("e", "off", 7)]),
    // One list in makes the light "live", but the one still on its way is counted.
    { state: "live", count: 120, used: 4, failing: 2, loading: 1, total: 5 });
  assert.equal(summariseCameras([source("a", "error", 0), source("b", "off", 0)]).state, "error");
  assert.equal(summariseCameras([]).state, "off");
});

test("switching a camera source edits the list it belongs to", () => {
  const dgt = { id: "es-dgt", default_on: false };
  const fi = { id: "fi", default_on: true };
  assert.deepEqual(switchCameraSource({}, dgt, true), { cameras_on: ["es-dgt"], cameras_off: [] });
  assert.deepEqual(switchCameraSource({ cameras_on: ["es-dgt"], cameras_off: ["hk"] }, dgt, false),
    { cameras_on: [], cameras_off: ["hk"] });
  assert.deepEqual(switchCameraSource({ cameras_on: ["es-dgt"] }, fi, false),
    { cameras_on: ["es-dgt"], cameras_off: ["fi"] });
  assert.deepEqual(switchCameraSource({ cameras_on: [], cameras_off: ["fi", "hk"] }, fi, true),
    { cameras_on: [], cameras_off: ["hk"] });
  // Asked twice, listed once.
  assert.deepEqual(switchCameraSource({ cameras_on: ["es-dgt"] }, dgt, true), { cameras_on: ["es-dgt"], cameras_off: [] });
});

test("the weather: old readings, and where the wind arrow points", () => {
  assert.ok(!weatherIsStale(1000, 1000 + 16 * 60));
  assert.ok(weatherIsStale(1000, 1000 + 26 * 60));
  assert.ok(weatherIsStale(null, 1000));
  // The wind comes from the south: the arrow points up the screen, to the north.
  assert.equal(windArrowDegrees(180), 0);
  assert.equal(windArrowDegrees(0), 180);
  assert.equal(windArrowDegrees(270), 90);
  assert.equal(windArrowDegrees(187.4), 7);
  assert.equal(windArrowDegrees(-90), 90);
});

/** How far apart two colours look (CIE 1976 Lab distance; about 2 is the least an eye tells apart). */
function apart(a: readonly number[], b: readonly number[]): number {
  const lab = (rgb: readonly number[]): number[] => {
    const [r, g, b] = rgb.map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047);
    const y = f(0.2126 * r! + 0.7152 * g! + 0.0722 * b!);
    const z = f((0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
}

/** WCAG contrast of two colours. */
function contrast(a: readonly number[], b: readonly number[]): number {
  const light = (rgb: readonly number[]): number => {
    const [r, g, b] = rgb.map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [dark, bright] = [light(a), light(b)].sort((x, y) => x - y);
  return (bright! + 0.05) / (dark! + 0.05);
}

test("only a camera that plays live here is crimson, whatever its kind; the others keep their kind's colour", () => {
  assert.ok(playsLive("youtube"));
  for (const mode of ["image", "hls", "link"] as const) assert.ok(!playsLive(mode), mode);
  for (const kind of ["road", "city", "port", "airport", "weather", "other"] as const) {
    assert.deepEqual(cameraColour(kind, "youtube"), LIVE_COLOUR);
    // Iowa's video cannot play yet: it stays in its kind's colour.
    assert.deepEqual(cameraColour(kind, "hls"), KIND_COLOURS[kind]);
    assert.deepEqual(cameraColour(kind, "image"), KIND_COLOURS[kind]);
  }
  // "Live" in words, for the stream only.
  assert.match(MODE_WORDS.youtube, /^Live/);
  for (const mode of ["image", "hls", "link"] as const) assert.doesNotMatch(MODE_WORDS[mode], /live/i, mode);
});

test("the live crimson is told apart from the map's other reds, its pale outline reads on the dark looks, and it reads on the pale ones", () => {
  const others: [string, readonly number[]][] = [
    ["military plane", classColour(1, 4)], ["severe news", NEWS_SEVERE], ["hazard area", [224, 40, 40]],
    ["sinking ship", SINKING], ["business jet", classColour(1, 5)],
  ];
  for (const [what, colour] of others) assert.ok(apart(LIVE_COLOUR, colour) > 20, `too close to ${what}`);
  for (const kind of Object.values(KIND_COLOURS)) assert.ok(apart(LIVE_COLOUR, kind) > 40);
  // The pale outline against the crimson, and against the dark grounds (Operations; the Satellite look's
  // photos, under the dark ground they load on); the crimson against a light ground.
  assert.ok(contrast(LIVE_COLOUR, LIVE_RIM.slice(0, 3)) > 4.5);
  assert.ok(contrast(LIVE_RIM.slice(0, 3), [5, 8, 13]) > 7);
  assert.ok(contrast(LIVE_RIM.slice(0, 3), [11, 26, 43]) > 7);
  assert.ok(contrast(LIVE_COLOUR, [242, 242, 238]) > 4.5);
  // The Terrain look (styles/terrain.ts): its land, and its sea (at least 3 to 1, as for any shape on a map).
  assert.ok(contrast(LIVE_COLOUR, [244, 241, 232]) > 4.5);
  assert.ok(contrast(LIVE_COLOUR, [170, 201, 222]) > 3);
});

test("temperature, wind and distance in the user's units", () => {
  assert.equal(temperature(5.24, "metric"), "5.2 °C");
  assert.equal(temperature(-0.04, "nautical").replace("-0.0", "0.0"), "0.0 °C");
  assert.equal(temperature(5, "imperial"), "41.0 °F");
  assert.equal(windSpeed(24.1, "metric"), "24 km/h");
  assert.equal(windSpeed(24.1, "nautical"), "13 kn");
  assert.equal(windSpeed(24.1, "imperial"), "15 mph");
  assert.equal(distance(0.84), "840 m");
  assert.equal(distance(3.24), "3.2 km");
});

test("the hand-picked live streams show from zoom 5, every other camera from zoom 9", () => {
  assert.equal(LIVE_CAMERAS_FROM_ZOOM, 5);
  assert.equal(CAMERAS_FROM_ZOOM, 9);
  assert.equal(shownFromZoom("youtube"), 5);
  for (const mode of ["image", "hls", "link"] as const) assert.equal(shownFromZoom(mode), 9);
  const live: CameraMarker = ["c:youtube:dublin-port", 53.34, -6.19, "youtube", "port"];
  const road: CameraMarker = ["c:fi:1", 60.2, 24.9, "image", "road"];
  assert.deepEqual([4.99, 5, 8.99, 9].map((zoom) => markerShows(live, zoom)), [false, true, true, true]);
  assert.deepEqual([4.99, 5, 8.99, 9].map((zoom) => markerShows(road, zoom)), [false, false, false, true]);
});

test("the zoom told to the engine is cut down, never rounded up across 9", () => {
  assert.deepEqual([8.95, 8.96, 8.999, 9, 9.04, 9.7, 13, 4.99, 5].map((zoom) => zoomDown(zoom).toFixed(1)),
    ["8.9", "8.9", "8.9", "9.0", "9.0", "9.7", "13.0", "4.9", "5.0"]);
});

test("who runs a stream's camera, in plain words", () => {
  assert.equal(runByWords({ kind: "port", runs_it: "owner", operator: "the Port of Rotterdam" }), "Run by the Port of Rotterdam");
  assert.equal(runByWords({ kind: "port", runs_it: "channel", operator: "StreamTime Live" }),
    "Run by StreamTime Live, not by the port");
  assert.equal(runByWords({ kind: "airport", runs_it: "channel", operator: "Flightradar24" }),
    "Run by Flightradar24, not by the airport");
  assert.equal(runByWords({ kind: "city", runs_it: "channel", operator: "I Love You Venice" }),
    "Run by I Love You Venice, not by the city");
  // A broadcaster is not called a webcam channel.
  assert.equal(runByWords({ kind: "airport", runs_it: "channel", operator: "Made-up TV News" }),
    "Run by Made-up TV News, not by the airport");
  // Not known: nothing is claimed about who runs it, and no name is shown.
  const unknown = "Who runs this camera is not known";
  assert.equal(runByWords({ kind: "airport", runs_it: "unknown", operator: "SlowTV" }), unknown);
  // Anything else is not guessed at: a word the engine never sends, or an owner with no name.
  assert.equal(runByWords({ kind: "port", runs_it: "rebroadcast", operator: "x" }), unknown);
  assert.equal(runByWords({ kind: "port", runs_it: "owner", operator: "  " }), unknown);
  assert.equal(runByWords({ kind: "port", runs_it: "channel", operator: null }), unknown);
  // Sources that say nothing about it (every camera but the YouTube streams): nothing is said.
  assert.equal(runByWords({ kind: "road" }), "");
  assert.equal(runByWords({ kind: "road", runs_it: null, operator: null }), "");
});

test("a stream its owner delays on purpose says how far behind it runs", () => {
  assert.equal(delayWords(10), "The video runs about 10 minutes behind real time");
  assert.equal(delayWords(1), "The video runs about 1 minute behind real time");
  for (const odd of [null, undefined, 0, -3, 10.5, 121, Number.NaN]) assert.equal(delayWords(odd), "");
});
