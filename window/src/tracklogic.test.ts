// Tests of the track outline reckoning (docs/ARCHITECTURE.md, "Races", "Track
// outlines"): the checking of what the engine sends (hostile input too), a
// track across the 180 degree line, the box, the zoom, and the form's words.
// Run with "npm test". Every track here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  boxOf, cleanTrack, EXTRA_PIECES_AT_MOST, fitBox, joinAcross, TRACK_EXTRA_WORDS, TRACK_FAILED_WORDS, TRACK_LOADING_WORDS,
  TRACK_NONE_WORDS, TRACK_POINTS_AT_MOST, TRACK_RALLY_WORDS, TRACK_ZOOM_LEAST, TRACK_ZOOM_MOST, trackWords, trackZoom,
} from "./tracklogic";

const ID = "r:fake-races:now-gp";
const LOOP: [number, number][] = [[9.0, 52.0], [9.01, 52.0], [9.01, 52.01], [9.0, 52.01], [9.0, 52.0]];

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID, state: "found", source: "f1-circuits", name: "Testring Nord", main: LOOP,
    extra: [[[9.0, 52.0], [9.0, 51.99]]], start: [9.0, 52.0], bbox: [9.0, 51.99, 9.01, 52.01], ...more,
  };
}

test("a found track is kept as sent, with its box worked out from what is drawn", () => {
  const track = cleanTrack(raw(), ID)!;
  assert.equal(track.state, "found");
  assert.equal(track.source, "f1-circuits");
  assert.equal(track.name, "Testring Nord");
  assert.deepEqual(track.main, LOOP);
  assert.deepEqual(track.extra, [[[9.0, 52.0], [9.0, 51.99]]]);
  assert.deepEqual(track.start, [9.0, 52.0]);
  assert.deepEqual(track.bbox, [9.0, 51.99, 9.01, 52.01]);
});

test("an answer for another race, or with no known state, is not an answer", () => {
  assert.equal(cleanTrack(raw(), "r:fake-races:other"), null);
  assert.equal(cleanTrack(raw({ id: "r:fake-races:other" }), ID), null);
  assert.equal(cleanTrack(raw({ state: "maybe" }), ID), null);
  assert.equal(cleanTrack(null, ID), null);
  assert.equal(cleanTrack("found", ID), null);
  assert.equal(cleanTrack(raw(), "not an id"), null);
});

test("none, rally and failed carry nothing to draw, whatever was sent with them", () => {
  for (const state of ["none", "rally", "failed"]) {
    const track = cleanTrack(raw({ state }), ID)!;
    assert.deepEqual(track, {
      id: ID, state, source: null, name: null, main: null, extra: [], start: null, bbox: null,
    });
  }
});

test("hostile lines are dropped whole, never mended; a found with nothing left is none", () => {
  const bad = [[9, 52], [9, 95]];
  assert.equal(cleanTrack(raw({ main: bad }), ID)!.main, null);
  assert.equal(cleanTrack(raw({ main: [[9, 52]] }), ID)!.main, null);
  assert.equal(cleanTrack(raw({ main: [[9, 52], ["9", 52]] }), ID)!.main, null);
  assert.equal(cleanTrack(raw({ main: [[9, 52], [9, 52, 3]] }), ID)!.main, null);
  assert.equal(cleanTrack(raw({ main: [[9, 52], [NaN, 52]] }), ID)!.main, null);
  assert.equal(cleanTrack(raw({ main: "x" }), ID)!.main, null);
  const long = Array.from({ length: TRACK_POINTS_AT_MOST + 1 }, (_, n) => [9 + n * 1e-6, 52]);
  assert.equal(cleanTrack(raw({ main: long }), ID)!.main, null);
  const pieces = cleanTrack(raw({ extra: [bad, [[9, 52], [9.1, 52]], "x", [[1, 1]]] }), ID)!.extra;
  assert.deepEqual(pieces, [[[9, 52], [9.1, 52]]]);
  const many = Array.from({ length: EXTRA_PIECES_AT_MOST + 50 }, () => [[9, 52], [9.001, 52]]);
  assert.equal(cleanTrack(raw({ extra: many }), ID)!.extra.length, EXTRA_PIECES_AT_MOST);
  const nothing = cleanTrack(raw({ main: bad, extra: [] }), ID)!;
  assert.equal(nothing.state, "none");
  assert.equal(nothing.bbox, null);
  // An unknown source is no source; a name is plain text, cut to length; a bad start is none.
  const odd = cleanTrack(raw({ source: "elsewhere", name: `<b>Ring</b>\u0000 ${"x".repeat(200)}`, start: [500, 1] }), ID)!;
  assert.equal(odd.source, null);
  assert.equal(odd.name!.length, 80);
  assert.ok(!odd.name!.includes("\u0000"));
  assert.equal(odd.start, null);
});

test("a track across the 180 degree line is put together, its middle within -180..180", () => {
  const across: [number, number][] = [[179.98, -17.7], [-179.99, -17.7], [-179.99, -17.69], [179.98, -17.69], [179.98, -17.7]];
  const track = cleanTrack(raw({ main: across, extra: [], start: [-179.99, -17.7] }), ID)!;
  const lons = track.main!.map(([lon]) => lon);
  assert.ok(Math.max(...lons) - Math.min(...lons) < 0.05, `the line jumps across the world: ${lons}`);
  const [west, , east] = track.bbox!;
  assert.ok(east - west < 0.05);
  const middle = (west + east) / 2;
  assert.ok(middle >= -180 && middle <= 180, `middle ${middle}`);
  assert.ok(Math.abs(track.start![0] - track.main![1]![0]) < 1e-9, "the start is not beside the track");
  // Started on the other side: moved by one turn so that the middle is in range.
  const other = joinAcross([[[-179.99, 0], [179.97, 0], [179.96, 0]]]);
  const mid = (Math.min(...other[0]!.map(([lon]) => lon)) + Math.max(...other[0]!.map(([lon]) => lon))) / 2;
  assert.ok(mid >= -180 && mid <= 180 && Math.abs(mid - 179.985) < 1e-9, `middle ${mid}`);
  assert.deepEqual(joinAcross([]), []);
  assert.equal(boxOf([]), null);
});

test("the box fits the track and the pieces near it, never a long raceway passing by", () => {
  // A 40 km raceway starting just off the loop's east side, and a pit lane 0.5 km south of it.
  const hill: [number, number][] = Array.from({ length: 100 }, (_, n) => [9.0105 + n * 0.006, 52.005]);
  const pit: [number, number][] = [[9.002, 51.9955], [9.008, 51.9955]];
  const track = cleanTrack(raw({ extra: [hill, pit] }), ID)!;
  assert.equal(track.extra.length, 2);                        // both drawn
  const [west, south, east, north] = track.bbox!;
  assert.deepEqual([west, south, north], [9.0, 51.9955, 52.01]);
  // East: the loop's 9.01 plus at most 2 km (0.0293 degrees at 52 degrees north), never the raceway's far end.
  assert.ok(east > 9.01 && east <= 9.01 + 2 / (111.32 * Math.cos(52.005 * Math.PI / 180)) + 1e-9, `east ${east}`);
  assert.deepEqual(fitBox(LOOP, []), boxOf([LOOP]));
  // With no main line, every piece is fitted.
  const pieces = cleanTrack(raw({ main: null, extra: [hill, pit] }), ID)!;
  assert.deepEqual(pieces.bbox, boxOf([hill, pit]));
});

test("the zoom is 11 to 15", () => {
  assert.equal(trackZoom(13.6), 13.6);
  assert.equal(trackZoom(18), TRACK_ZOOM_MOST);
  assert.equal(trackZoom(9), TRACK_ZOOM_LEAST);
  assert.equal(trackZoom(NaN), TRACK_ZOOM_MOST);
  assert.deepEqual([TRACK_ZOOM_LEAST, TRACK_ZOOM_MOST], [11, 15]);
});

test("the form's words say what is on the map, or plainly why not", () => {
  assert.equal(trackWords("loading", null), TRACK_LOADING_WORDS);
  assert.equal(TRACK_LOADING_WORDS, "Looking for the track outline…");
  assert.equal(trackWords("none", null), "No track outline available.");
  assert.equal(TRACK_NONE_WORDS, "No track outline available.");
  assert.equal(trackWords("rally", null), TRACK_RALLY_WORDS);
  assert.match(TRACK_RALLY_WORDS, /rally runs on many road stages around its base town/);
  assert.equal(trackWords("failed", null), TRACK_FAILED_WORDS);
  const f1 = cleanTrack(raw({ extra: [] }), ID)!;
  assert.equal(trackWords("found", f1),
    "Track outline on the map: the Formula 1 layout of Testring Nord, from f1-circuits (MIT licence).");
  const osm = cleanTrack(raw({ source: "osm", name: null }), ID)!;
  assert.equal(trackWords("found", osm),
    `Track outline on the map, from OpenStreetMap (© OpenStreetMap contributors).${TRACK_EXTRA_WORDS}`);
  assert.equal(trackWords("found", cleanTrack(raw({ source: "test", extra: [] }), ID)),
    "Track outline on the map: a made-up test shape.");
  assert.equal(trackWords("found", cleanTrack(raw({ source: null, extra: [] }), ID)), "Track outline on the map.");
});
