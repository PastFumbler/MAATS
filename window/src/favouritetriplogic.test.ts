// Tests of one favourite's trips and track in the window ("Favourites (part 2)"): the engine's answers checked
// (untrusted; a hidden plane keeps nothing), the trips in words, the track in pieces across gaps, the date labels
// and the export's answer. Every ship and plane is made up. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanPath, cleanTrips, dateLabels, EXPORT_CANCELLED_WORDS, exportAnswerWords, FAILED_WORDS, HIDDEN_WORDS,
  labelStep, LABELS_MOST, LOADING_WORDS, NO_PLACES_WORDS, NO_TRIPS_WORDS, spanWords, trackBox, trackPieces,
  trackShow, trackWords, tripDetail, tripsButtonWords, tripsWords, tripTitle, whenWords,
} from "./favouritetriplogic";
import type { FavPath, TrackPoint, Trip } from "./favouritetriplogic";

const T0 = 1_797_588_800;          // 18 December 2026, 10:13:20 UTC
const H = 3600;
const testhaven = { lat: 51.95, lon: 4.05, name: "Port of Testhaven" };
const harjuvik = { lat: 60.16, lon: 24.96, name: "Harjuvik Harbour" };

function trip(more: Partial<Trip> = {}): Trip {
  return { kind: "voyage", start: T0, end: T0 + 60 * H, from: testhaven, to: harjuvik, at: null, km: 1586.9,
    maxAltFt: null, gap: false, ongoing: false, ...more };
}

test("trips are checked: their kind, times and places; a hidden plane keeps nothing", () => {
  const raw = {
    id: "s:999000001", kind: "ship", hidden: false, total: 3, named: true, trips: [
      { kind: "stay", start: T0 - 30 * H, end: T0, at: testhaven, from: null, to: null, km: 0, gap: false, ongoing: false },
      { kind: "voyage", start: T0, end: T0 + 60 * H, from: testhaven, to: harjuvik, km: 1586.9, max_alt_ft: 5,
        gap: true, ongoing: false },
      { kind: "flight", start: T0, end: T0 + H },                                    // not a ship's
      { kind: "stay", start: T0, end: T0 - 5, at: testhaven },                         // ends before it starts
      { kind: "stay", start: T0, end: T0 + 5, at: null },                              // a stay with no place
      { kind: "voyage", start: T0, end: T0 + 5, from: { lat: 95, lon: 0, name: "x" }, to: { lat: 1, lon: 2, name: "\u0007A\nB" } },
    ],
  };
  const clean = cleanTrips(raw, "s:999000001");
  assert.ok(clean);
  assert.equal(clean.trips.length, 3);
  assert.deepEqual(clean.trips.map((one) => one.start), [T0, T0, T0 - 30 * H], "newest first");
  const short = clean.trips.find((one) => one.end === T0 + 5)!;
  assert.equal(short.from, null, "a place out of range is no place");
  assert.deepEqual(short.to, { lat: 1, lon: 2, name: "A B" });
  const voyage = clean.trips.find((one) => one.gap)!;
  assert.equal(voyage.maxAltFt, null, "a ship has no height");
  assert.equal(cleanTrips(raw, "s:999000002"), null, "another favourite's answer");
  assert.equal(cleanTrips({ ...raw, kind: "plane" }, "s:999000001"), null);
  const hidden = cleanTrips({ id: "p:000f01", kind: "plane", hidden: true, total: 4, named: true,
    trips: [{ kind: "flight", start: T0, end: T0 + H, from: testhaven, to: harjuvik }] }, "p:000f01");
  assert.deepEqual(hidden, { id: "p:000f01", kind: "plane", hidden: true, total: 0, named: true, trips: [] });
  for (const bad of [null, [], "x", { id: "s:999000001" }]) assert.equal(cleanTrips(bad, "s:999000001"), null);
});

test("the path is checked: in time order, with places; a hidden plane has none", () => {
  const raw = { id: "s:999000001", kind: "ship", hidden: false, total: 9000, gap_s: 21600,
    points: [[T0, 51.95, 4.05, null], [T0 - 5, 1, 1, null], [T0 + 60, 95, 4, null], [T0 + 120, 52, 4.1, 30], ["x"], [T0 + 180, 52.1, 4.2]] };
  const path = cleanPath(raw, "s:999000001")!;
  assert.deepEqual(path.points, [[T0, 4.05, 51.95], [T0 + 120, 4.1, 52], [T0 + 180, 4.2, 52.1]]);
  assert.equal(path.total, 9000);
  assert.equal(path.gapS, 21600);
  const hidden = cleanPath({ ...raw, id: "p:000f01", kind: "plane", hidden: true }, "p:000f01")!;
  assert.deepEqual([hidden.hidden, hidden.points, hidden.total], [true, [], 0]);
  assert.equal(cleanPath(raw, "s:1"), null);
});

test("a trip in words", () => {
  assert.equal(tripTitle(trip()), "Voyage: Port of Testhaven → Harjuvik Harbour");
  assert.equal(tripTitle(trip({ from: null, to: null, ongoing: true })), "Voyage: Start not seen → still under way");
  assert.equal(tripTitle(trip({ to: null })), "Voyage: Port of Testhaven → end not seen");
  assert.equal(tripTitle(trip({ kind: "stay", at: testhaven, from: null, to: null })), "Stay near Port of Testhaven");
  assert.match(tripTitle(trip({ kind: "stay", at: { lat: 51.95, lon: 4.05, name: null } })), /^Stay at 51\.9\d+° N, 4\.0\d+° E$/);
  assert.equal(tripTitle(trip({ kind: "flight", from: null, to: null })), "Flight: Take-off not seen → landing not seen");
  assert.equal(tripTitle(trip({ kind: "flight", to: null, ongoing: true })), "Flight: Port of Testhaven → still in the air");
  assert.equal(tripDetail(trip(), 0), "18 Dec 10:13 – 20 Dec 22:13 · 2 d 12 h · 1,587 km");
  assert.equal(tripDetail(trip({ kind: "flight", end: T0 + 2 * H + 300, km: 1500, maxAltFt: 36000, gap: true }), 0),
    "18 Dec 10:13 – 12:18 · 2 h 5 min · 1,500 km · up to 36,000 ft · part not seen");
  assert.equal(tripDetail(trip({ kind: "stay", at: testhaven, km: 0, end: T0 + 3 * 86400, ongoing: true }), 60),
    "18 Dec 11:13 – 21 Dec 11:13 · 3 d · still there when last seen");
  assert.equal(spanWords(59), "1 min");
  assert.equal(spanWords(3600), "1 h");
  assert.equal(whenWords(T0, 0), "18 Dec 10:13");
  assert.equal(whenWords(T0, -660, true), "17 Dec");
  assert.equal(tripsButtonWords("TEST SHIP ONE"), "Trips and track of TEST SHIP ONE");
});

test("what the trips' line says", () => {
  const some = { id: "s:999000001", kind: "ship" as const, hidden: false, total: 140, named: false, trips: [trip()] };
  assert.equal(tripsWords(null, false), LOADING_WORDS);
  assert.equal(tripsWords(null, true), FAILED_WORDS);
  assert.equal(tripsWords({ ...some, hidden: true, trips: [] }, false), HIDDEN_WORDS);
  assert.equal(tripsWords({ ...some, trips: [] }, false), NO_TRIPS_WORDS.ship);
  assert.equal(tripsWords(some, false), `1 trip, newest first (the newest 1 of 140). ${NO_PLACES_WORDS}`);
  assert.equal(tripsWords({ ...some, kind: "plane", total: 2, named: true, trips: [trip(), trip()] }, false),
    "2 flights, newest first.");
});

test("the track in pieces: a gap longer than the favourite's is drawn apart", () => {
  const points: TrackPoint[] = [[T0, 4, 52], [T0 + 600, 4.1, 52.1], [T0 + 600 + 7 * H, 5, 53], [T0 + 9 * H, 5.1, 53.1],
    [T0 + 30 * H, 6, 54]];
  const { pieces, gaps } = trackPieces(points, 6 * H);
  assert.deepEqual(pieces, [[[4, 52], [4.1, 52.1]], [[5, 53], [5.1, 53.1]], [[6, 54], [6, 54]]]);
  assert.deepEqual(gaps, [[[4.1, 52.1], [5, 53]], [[5.1, 53.1], [6, 54]]]);
  assert.deepEqual(trackBox(points), [4, 52, 6, 54]);
  assert.equal(trackBox([]), null);
});

test("date labels at sensible intervals, never more than ten", () => {
  assert.equal(labelStep(5 * H), 3600);
  assert.equal(labelStep(20 * H), 3 * H);
  assert.equal(labelStep(6 * 86400), 86400);
  assert.equal(labelStep(300 * 86400), 91 * 86400);
  // A week, a point every 10 minutes: one label at each midnight (UTC here), with that day.
  const week: TrackPoint[] = Array.from({ length: 7 * 144 }, (_, k) => [T0 + k * 600, 4 + k * 0.001, 52]);
  const labels = dateLabels(week, 0);
  assert.deepEqual(labels.map((one) => one.text), ["19 Dec", "20 Dec", "21 Dec", "22 Dec", "23 Dec", "24 Dec", "25 Dec"]);
  assert.ok(labels.every((one) => one.at[1] === 52));
  // Five hours: one an hour, with the time; at the PC's own time (an hour east of UTC here).
  const hours: TrackPoint[] = Array.from({ length: 31 }, (_, k) => [T0 + k * 600, 4 + k * 0.01, 52]);
  assert.deepEqual(dateLabels(hours, 60).map((one) => one.text), ["18 Dec 12:03", "18 Dec 13:03", "18 Dec 14:03",
    "18 Dec 15:03", "18 Dec 16:03"]);
  // A gap across several boundaries: the first point after it is labelled with its own time, once.
  const gapped: TrackPoint[] = [[T0, 4, 52], [T0 + 600, 4, 52], [T0 + 4 * 86400, 5, 53], [T0 + 4 * 86400 + 600, 5, 53],
    [T0 + 6 * 86400, 6, 54]];
  assert.deepEqual(dateLabels(gapped, 0).map((one) => one.text), ["22 Dec", "24 Dec"]);
  const year: TrackPoint[] = Array.from({ length: 365 }, (_, k) => [T0 + k * 86400, 4 + k * 0.01, 52]);
  assert.ok(dateLabels(year, 0).length <= LABELS_MOST);
  // A week in port after a day at sea: the port's days share one label (the first).
  const stay: TrackPoint[] = [...Array.from({ length: 24 }, (_, k): TrackPoint => [T0 + k * H, 4 + k * 0.1, 52]),
    ...Array.from({ length: 7 * 24 }, (_, k): TrackPoint => [T0 + (24 + k) * H, 6.4, 52])];
  assert.deepEqual(dateLabels(stay, 0).map((one) => one.text), ["19 Dec", "20 Dec"]);
  const spread: TrackPoint[] = [[T0, 4, 52], [T0 + 86400, 4.1, 52], [T0 + 2 * 86400, 4.1, 52]];
  assert.deepEqual(dateLabels(spread, 0).map((one) => one.text), ["19 Dec 10:13"]);
  assert.deepEqual(dateLabels([[T0, 4, 52]], 0), []);
});

test("the track's words and what the map is sent", () => {
  const path: FavPath = { id: "s:999000001", kind: "ship", hidden: false, total: 6000, gapS: 6 * H,
    points: [[T0, 4, 52], [T0 + 86400, 5, 53]] };
  assert.equal(trackWords(path, null, 0), "Track: 6,000 positions (2 drawn), 18 Dec – 19 Dec.");
  assert.equal(trackWords({ ...path, total: 2 }, [T0, T0 + 86400], 0), "This trip: 2 positions, 18 Dec – 19 Dec.");
  assert.equal(trackWords({ ...path, hidden: true, points: [] }, null), HIDDEN_WORDS);
  assert.equal(trackWords(null, null), "");
  const show = trackShow(path, [T0, T0 + 86400], 0);
  assert.deepEqual([show.id, show.points, show.part, show.ends, show.bbox],
    ["s:999000001", 2, [T0, T0 + 86400], [[4, 52], [5, 53]], [4, 52, 5, 53]]);
  assert.deepEqual(show.gaps, [[[4, 52], [5, 53]]]);
});

test("the export's answer is checked: whole counts only", () => {
  assert.equal(exportAnswerWords("path", { points: 1234, trips: null, said: "x" }), "Exported 1,234 positions.");
  assert.equal(exportAnswerWords("trips", { points: 1234, trips: 1 }), "Exported 1 trip.");
  assert.equal(exportAnswerWords("trips", { cancelled: true }), EXPORT_CANCELLED_WORDS);
  for (const bad of [null, [], { points: -1 }, { points: 1.5 }, { points: "3" }]) {
    assert.equal(exportAnswerWords("path", bad), null);
  }
  assert.equal(exportAnswerWords("trips", { points: 3, trips: null }), null);
});
