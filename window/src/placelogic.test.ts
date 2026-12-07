// Tests of a ship's destination row and of the place shown on the map. Run with "npm test".
// Every place, code, name and position here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanDestination, cleanReading, dashes, destinationRow, FIT_ALONE_BELOW, fitsTogether, fitView, greatCircleKm,
  greatCirclePoints, isClickable, isPlaceShow, kmWords, LABEL_AT_MOST, lineWords, mapWords, midpoint, NOTE_BETWEEN,
  NOTE_HEADING, NOTE_MAYBE_A_CODE, NOTE_NO_LISTS, NOTE_NOT_LISTED, NOTE_PART_MISSING, NOT_A_ROUTE, PLACE_FADE_MS, PLACE_PING_MS, PLACE_PING_RINGS, PLACE_STAY_MS, PLACE_ZOOM, placeGoneAfter, placeOpacityAt, placePingAt, linePixels, placeShowFor, placeWords, timeWords, WORDS_ON_LINE_FROM_PIXELS, wordsReach,
} from "./placelogic";
import type { Destination, Reading } from "./protocol";

const NONE = { code: null, name: null, place: null, region: null, country: null, cc: null, kind: null, id: null, lat: null, lon: null };

function reading(more: Partial<Reading> = {}): Reading {
  return {
    text: "FI QKO", conf: "sure", label: "FIQKO - Koskela, Finland", code: "FIQKO", name: "Koskela",
    place: "Port of Koskela", region: null, country: "Finland", cc: "FI", kind: "port", id: "q:9000104",
    lat: 60.45, lon: 26.95, ...more,
  };
}

function destination(more: Partial<Destination> = {}): Destination {
  return {
    raw: "FI QHV > FI QKO", to: reading(),
    from: reading({ text: "FI QHV", label: "FIQHV - Harjuvik, Finland", code: "FIQHV", name: "Harjuvik",
      place: "Harjuvik Harbour", id: "q:9000103", lat: 60.16, lon: 24.96 }),
    km: 114.2, hours: 11.4, lists: "fake", partial: false, two_way: null, ...more,
  };
}

// ---------------------------------------------------------------- checking

test("a destination of the right shape is kept as it is", () => {
  assert.deepEqual(cleanDestination(destination()), destination());
  assert.deepEqual(cleanDestination({ ...destination(), from: null, km: null, hours: null }),
    { ...destination(), from: null, km: null, hours: null });
});

test("a destination of the wrong shape is no destination: the row stays as it always was", () => {
  for (const bad of [null, undefined, "FIQKO", 3, [], {}, { raw: 5, to: reading() }, { raw: "X" },
    { raw: "X", to: "FIQKO" }, { raw: "X", to: { conf: "sure" } }]) {
    assert.equal(cleanDestination(bad), null, JSON.stringify(bad));
  }
});

test("a reading that is not sure or probably is unread, and says nothing but its text", () => {
  for (const conf of [null, "certain", "", 1, undefined]) {
    assert.deepEqual(cleanReading(reading({ conf: conf as Reading["conf"] })), { text: "FI QKO", conf: null, label: null, ...NONE });
  }
  // Read, but with no words to say it in: unread too.
  assert.equal(cleanReading(reading({ label: null }))?.conf, null);
  assert.equal(cleanReading(reading({ label: "  " }))?.conf, null);
});

test("a reading's point must be a real one, or it has none", () => {
  for (const [lat, lon] of [[91, 20], [-91, 20], [60, 181], [60, -180.5], [NaN, 20], [60, Infinity], ["60", 20], [null, 20]]) {
    const clean = cleanReading(reading({ lat: lat as number, lon: lon as number }))!;
    assert.deepEqual([clean.lat, clean.lon], [null, null], `${lat}, ${lon}`);
    assert.equal(isClickable(clean), false);
  }
  assert.deepEqual([cleanReading(reading({ lat: -90, lon: 180 }))!.lat, cleanReading(reading({ lat: -90, lon: 180 }))!.lon], [-90, 180]);
});

test("strings or null; a kind of the three or null; a label not longer than it should be", () => {
  // ("airport" became a kind on 7 December 2026: a plane's planned destination, "Ports and airports on the map".)
  const clean = cleanReading({ ...reading(), name: 7, country: { a: 1 }, kind: "harbour", region: "" })!;
  assert.deepEqual([clean.name, clean.country, clean.kind, clean.region], [null, null, null, null]);
  const long = cleanReading(reading({ label: "A".repeat(500) }))!;
  assert.equal(long.label!.length, LABEL_AT_MOST);
  assert.ok(long.label!.endsWith("…"));
});

test("km and hours must be numbers that are not negative; the lists one of the three", () => {
  const odd = cleanDestination({ ...destination(), km: -3, hours: "11", lists: "all" })!;
  assert.deepEqual([odd.km, odd.hours, odd.lists], [null, null, "none"]);
  assert.equal(cleanDestination({ ...destination(), km: Infinity })!.km, null);
  // A broken "from" is just no "from".
  assert.equal(cleanDestination({ ...destination(), from: "FI QHV" })!.from, null);
});

// ---------------------------------------------------------------- the row

test("a code found: a button with the label, the words as sent beneath, and where it came from", () => {
  assert.deepEqual(destinationRow(destination()), {
    form: "go", probably: false, words: "FIQKO - Koskela, Finland", note: null,
    sent: 'as sent: "FI QHV > FI QKO"', from: { probably: false, words: "FIQHV - Harjuvik, Finland" },
    aria: "Show Koskela, Finland on the map",
  });
});

test("a name found: 'probably' before it, and in what a screen reader is told", () => {
  const row = destinationRow(destination({
    raw: "ESTRO", from: null,
    to: reading({ text: "ESTRO", conf: "probably", label: "Estro, Spain", code: null, name: "Estro", country: "Spain",
      cc: "ES", kind: "town", place: null, id: "g:9000006", lat: 36.14, lon: -5.44 }),
  }));
  assert.deepEqual([row.form, row.probably, row.words, row.sent, row.from], ["go", true, "Estro, Spain", 'as sent: "ESTRO"', null]);
  assert.equal(row.aria, "Show Estro, Spain on the map (probably)");
});

test("a country only: words, no button, and why", () => {
  const country = reading({ text: "FI QHV", label: "FIQHV - Finland", name: null, place: null, kind: "country",
    id: "c:FI", lat: null, lon: null });
  const none = destinationRow(destination({ raw: "FI QHV", to: country, from: null, lists: "none" }));
  assert.deepEqual([none.form, none.words, none.note, none.sent, none.aria],
    ["read", "FIQHV - Finland", NOTE_NO_LISTS, 'as sent: "FI QHV"', ""]);
  assert.equal(NOTE_NO_LISTS, "town not known: the place lists are not downloaded");
  const listed = destinationRow(destination({ raw: "DE QZZ", to: { ...country, label: "DEQZZ - Germany" }, from: null, lists: "full" }));
  assert.deepEqual([listed.form, listed.note], ["read", NOTE_NOT_LISTED]);
  assert.equal(NOTE_NOT_LISTED, "not in the place lists");
  assert.equal(placeShowFor(destination({ to: country }), "s:1", 10), null, "a country is never clicked");
  // With part of the lists missing, the code may only be missing.
  const partial = destinationRow(destination({ raw: "FIQZZ", to: { ...country, label: "FIQZZ - Finland" }, from: null,
    lists: "full", partial: true }));
  assert.equal(partial.note, NOTE_PART_MISSING);
  assert.equal(NOTE_PART_MISSING, "town not known yet: part of the place lists did not download");
});

test("a country from a code that is only probably a code: no 'probably' before a sure country, the doubt in the note", () => {
  const country = reading({ text: "EEQZZ", conf: "probably", label: "EEQZZ - Estonia", name: null, place: null,
    country: "Estonia", cc: "EE", kind: "country", id: "c:EE", lat: null, lon: null });
  const row = destinationRow(destination({ raw: "EEQZZ", to: country, from: null, lists: "full" }));
  assert.deepEqual([row.form, row.probably, row.words, row.note], ["read", false, "EEQZZ - Estonia",
    `${NOTE_MAYBE_A_CODE}; ${NOTE_NOT_LISTED}`]);
  assert.equal(NOTE_MAYBE_A_CODE, "probably a port code");
  const none = destinationRow(destination({ raw: "EEQZZ", to: country, from: null, lists: "none" }));
  assert.equal(none.note, `probably a port code; ${NOTE_NO_LISTS}`);
});

test("a two-way text: the end the ship heads for, said so; or 'between' with nothing to click", () => {
  const heading = destination({ two_way: "course", to: reading({ conf: "probably" }),
    from: reading({ text: "FI QHV", conf: "probably", label: "FIQHV - Harjuvik, Finland" }) });
  const row = destinationRow(heading);
  assert.deepEqual([row.form, row.probably, row.note, row.from], ["go", true, NOTE_HEADING,
    { probably: true, words: "FIQHV - Harjuvik, Finland" }]);
  assert.notEqual(placeShowFor(heading, "s:1", 10), null);
  const unsure = destination({ two_way: "unsure", km: null, hours: null, to: reading({ conf: "probably" }),
    from: reading({ text: "FI QHV", conf: "probably", label: "FIQHV - Harjuvik, Finland" }) });
  assert.deepEqual(destinationRow(unsure), {
    form: "read", probably: true, words: "between FIQHV - Harjuvik, Finland and FIQKO - Koskela, Finland",
    note: NOTE_BETWEEN, sent: 'as sent: "FI QHV > FI QKO"', from: null, aria: "",
  });
  assert.equal(placeShowFor(unsure, "s:1", 10), null, "an unsure two-way text is never clicked");
  // An end that was not read is named as typed.
  const half = destinationRow(destination({ two_way: "unsure", from: { text: "XX XXX", conf: null, label: null, ...NONE },
    to: reading({ conf: "probably" }) }));
  assert.equal(half.words, "between XX XXX and FIQKO - Koskela, Finland");
  // Checking: anything else is no two-way text; "partial" is true only when it says so.
  assert.equal(cleanDestination({ ...destination(), two_way: "both" })!.two_way, null);
  assert.equal(cleanDestination({ ...destination(), partial: "yes" })!.partial, false);
  assert.equal(cleanDestination({ ...destination(), two_way: "unsure", partial: true })!.two_way, "unsure");
});

test("unread: the raw text alone, as the row always showed it", () => {
  const row = destinationRow(destination({ raw: "FOR ORDERS", to: { text: "FOR ORDERS", conf: null, label: null, ...NONE }, from: null }));
  assert.deepEqual(row, { form: "unread", probably: false, words: "FOR ORDERS", note: null, sent: null, from: null, aria: "" });
  // An unread "from" is shown as typed.
  const from = destinationRow(destination({ from: { text: "XX XXX", conf: null, label: null, ...NONE } }));
  assert.deepEqual(from.from, { probably: false, words: "XX XXX" });
  const probable = destinationRow(destination({ from: reading({ conf: "probably", label: "Harjuvik, Finland (FIQHV)" }) }));
  assert.deepEqual(probable.from, { probably: true, words: "Harjuvik, Finland (FIQHV)" });
});

test("the place's words: name and country, else the label", () => {
  assert.equal(placeWords(reading()), "Koskela, Finland");
  assert.equal(placeWords(reading({ name: "Port Sandmere", country: "Singapore" })), "Port Sandmere, Singapore");
  assert.equal(placeWords(reading({ name: null })), "FIQKO - Koskela, Finland");
  assert.equal(placeWords(reading({ name: "Koskela", country: null })), "Koskela");
  assert.equal(placeWords(reading({ name: "Sandmere", country: "Sandmere" })), "Sandmere");   // a city-state, once
});

// ---------------------------------------------------------------- the click

test("a click sends the place, the ship it belongs to, and the ship's figures", () => {
  assert.deepEqual(placeShowFor(destination(), "s:200000003", 10), {
    lat: 60.45, lon: 26.95, label: "Koskela, Finland", sure: true, zoom: PLACE_ZOOM,
    from: { id: "s:200000003", km: 114.2, hours: 11.4, speed_kn: 10 },
  });
  // A ship that does not move has no time to go, whatever it was sent.
  assert.equal(placeShowFor(destination(), "s:1", 0.1)!.from!.hours, null);
  assert.equal(placeShowFor(destination({ to: reading({ conf: "probably" }) }), "s:1", 5)!.sure, false);
  assert.equal(PLACE_ZOOM, 10);
  assert.ok(isPlaceShow(placeShowFor(destination(), "s:1", 5)));
});

test("only a payload with a real point and words is acted on", () => {
  const good = { lat: 1, lon: 2, label: "Somewhere", sure: true };
  assert.ok(isPlaceShow(good));
  assert.ok(isPlaceShow({ ...good, bbox: [1, 2, 3, 4], zoom: 6 }));
  for (const bad of [null, {}, { ...good, lat: 95 }, { ...good, lon: NaN }, { ...good, label: 3 }, { ...good, sure: "yes" },
    { ...good, bbox: [1, 2, 3] }, { ...good, from: { id: 5, speed_kn: 1 } }, { ...good, from: null }, { ...good, zoom: "x" }]) {
    assert.equal(isPlaceShow(bad), false, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------- the words on the map

test("on the map, 'probably' stands before a place that is not sure", () => {
  assert.equal(mapWords({ label: "Koskela, Finland", sure: true }), "Koskela, Finland");
  assert.equal(mapWords({ label: "Estro, Spain", sure: false }), "probably Estro, Spain");
});

test("distances: one decimal under ten kilometres, then whole ones with a thousands comma", () => {
  assert.deepEqual([0.04, 8.46, 9.96, 10, 114.2, 999.6, 1075.3, 20015.1].map(kmWords),
    ["0.0 km", "8.5 km", "10.0 km", "10 km", "114 km", "1,000 km", "1,075 km", "20,015 km"]);
});

test("times: minutes under an hour, hours under a day, then days and hours", () => {
  assert.deepEqual([0.001, 0.5, 0.99, 1, 11.4, 23.4, 23.6, 40, 48, 49.4, 100].map(timeWords),
    ["1 min", "30 min", "59 min", "1 h", "11 h", "23 h", "1 day", "1 day 16 h", "2 days", "2 days 1 h", "4 days 4 h"]);
});

test("the line's words: never a route; a rough time only for a moving ship", () => {
  assert.deepEqual(lineWords(1075, null, 0), ["1,075 km in a straight line", NOT_A_ROUTE]);
  assert.equal(NOT_A_ROUTE, "not the sea route");
  assert.deepEqual(lineWords(114.2, 11.4, 10),
    ["114 km in a straight line", "not the sea route", "about 11 h at 10.0 kn (rough, straight line)"]);
  assert.equal(lineWords(1075, 40, 12.1)[2], "about 1 day 16 h at 12.1 kn (rough, straight line)");
  assert.equal(lineWords(10, 3, 0.4).length, 2, "a ship at anchor has no time to go");
});

// ---------------------------------------------------------------- distance, the fit and the line

test("great-circle distances", () => {
  assert.ok(Math.abs(greatCircleKm([0, 0], [1, 0]) - 111.2) < 0.1);
  assert.ok(Math.abs(greatCircleKm([24.95, 60.15], [26.95, 60.45]) - 114) < 2);
  assert.ok(Math.abs(greatCircleKm([179.5, 0], [-179.5, 0]) - 111.2) < 0.1, "across the 180 degree line, the short way");
  assert.equal(greatCircleKm([5, 5], [5, 5]), 0);
});

test("the great circle: from one end to the other, never doubling back across the map", () => {
  const points = greatCirclePoints([24.95, 60.15], [26.95, 60.45], 16);
  assert.equal(points.length, 17);
  assert.deepEqual(points[0], [24.95, 60.15]);
  assert.ok(Math.abs(points[16]![0] - 26.95) < 1e-9 && Math.abs(points[16]![1] - 60.45) < 1e-9);
  // Far apart, it bends towards the pole (that is what makes it the shortest way).
  const long = greatCirclePoints([-74, 40.7], [4.3, 51.9], 32);
  assert.ok(Math.max(...long.map((p) => p[1])) > 52);
  // Across the 180 degree line the longitudes run on past 180.
  const across = greatCirclePoints([170, 10], [-170, 10], 8);
  assert.ok(across.every((p, i) => i === 0 || p[0] > across[i - 1]![0]));
  assert.ok(Math.abs(across[8]![0] - 190) < 1e-9);
  // The same point, or the far side of the earth: just the two ends.
  assert.equal(greatCirclePoints([3, 3], [3, 3]).length, 2);
  assert.equal(greatCirclePoints([0, 0], [180, 0]).length, 2);
  const middle = midpoint([170, 0], [-170, 0]);
  assert.ok(Math.abs(middle[0] - 180) < 1e-6 && Math.abs(middle[1]) < 1e-6);
});

test("the fit: both points inside the free room, at most zoom 11, and too far apart below zoom 2", () => {
  const pad = { top: 60, right: 60, bottom: 60, left: 60 };
  const near = fitView([24.95, 60.15], [26.95, 60.45], 1000, 700, pad);
  assert.ok(near.zoom > 6 && near.zoom < 9, `zoom ${near.zoom}`);
  assert.ok(fitsTogether(near.zoom));
  // The middle lies between the two.
  assert.ok(near.center[0] > 24.95 && near.center[0] < 26.95);
  // Close together: never closer in than 11.
  assert.equal(fitView([24.95, 60.15], [24.951, 60.151], 1000, 700, pad).zoom, 11);
  assert.equal(fitView([5, 5], [5, 5], 1000, 700, pad).zoom, 11);
  // Half the world apart, on a small map: too far apart to fit.
  const far = fitView([-170, 60], [10, -60], 600, 400, pad);
  assert.ok(far.zoom < FIT_ALONE_BELOW && !fitsTogether(far.zoom), `zoom ${far.zoom}`);
  assert.equal(FIT_ALONE_BELOW, 2);
  // Across the 180 degree line it takes the short way round.
  const across = fitView([175, 0], [-175, 0], 1000, 700, pad);
  assert.ok(across.zoom > 5);
  assert.ok(Math.abs(Math.abs(across.center[0]) - 180) < 1e-6);
});

test("the fit keeps the free room's middle on the two points when the room is lopsided", () => {
  const even = fitView([0, 0], [2, 0], 1000, 600, { top: 60, right: 60, bottom: 60, left: 60 });
  const lopsided = fitView([0, 0], [2, 0], 1000, 600, { top: 60, right: 400, bottom: 60, left: 60 });
  assert.ok(lopsided.zoom < even.zoom);
  // More room taken on the right: the map's middle moves right of the two points' middle.
  assert.ok(lopsided.center[0] > 1 && Math.abs(even.center[0] - 1) < 1e-9);
  // Both points really lie inside the free room: project them at the fit.
  const scale = 512 * 2 ** lopsided.zoom;
  const x = (lon: number): number => ((lon + 180) / 360) * scale;
  const left = 500 + x(0) - x(lopsided.center[0]), right = 500 + x(2) - x(lopsided.center[0]);
  assert.ok(left >= 60 - 1e-6 && right <= 1000 - 400 + 1e-6, `${left} ${right}`);
});

test("dashes: short pieces with gaps, about as long on screen at every zoom, never too many", () => {
  const points = greatCirclePoints([24.95, 60.15], [26.95, 60.45]);
  const at8 = dashes(points, 8, 8, 6);
  const at9 = dashes(points, 9, 8, 6);
  assert.ok(at8.length > 20);
  assert.ok(Math.abs(at9.length / at8.length - 2) < 0.1, "twice the zoom, twice the dashes");
  // A dash starts where the line starts.
  assert.deepEqual(at8[0]![0], points[0]);
  assert.ok(at8.every((piece) => piece.length >= 2));
  // Zoomed far in: at most so many pieces (each longer).
  assert.ok(dashes(points, 18, 8, 6, 1000).length <= 1001);
  assert.deepEqual(dashes([[1, 1]], 5), []);
  assert.deepEqual(dashes([[1, 1], [1, 1]], 5), []);
});

// ---------------------------------------------------------------- the ping

test("the ping: four calm rings in six seconds, then none", () => {
  assert.equal(PLACE_PING_MS, 6000);
  assert.equal(PLACE_PING_RINGS, 4);
  assert.deepEqual(placePingAt(0), { grow: 0, alpha: 1 });
  // Each ring grows and fades, and the next begins where the last began.
  assert.deepEqual(placePingAt(1500), placePingAt(0));
  assert.deepEqual(placePingAt(4500 + 300), placePingAt(300));
  const early = placePingAt(200)!, later = placePingAt(800)!;
  assert.ok(later.grow > early.grow && later.alpha < early.alpha);
  assert.equal(placePingAt(6000), null);
  assert.equal(placePingAt(-1), null);
  assert.equal(placePingAt(NaN), null);
});

test("a place of its own stays 20 seconds after its ping, fades out in 1.5 s and is gone; with less motion it just goes", () => {
  assert.equal(PLACE_STAY_MS, 20000);
  assert.equal(PLACE_FADE_MS, 1500);
  assert.equal(placeGoneAfter(false), 27500);
  assert.equal(placeGoneAfter(true), 26000);
  assert.equal(placeOpacityAt(0, false), 1);
  assert.equal(placeOpacityAt(5999, false), 1);
  assert.equal(placeOpacityAt(26000, false), 1, "fully there to the end of its stay");
  assert.equal(placeOpacityAt(26750, false), 0.5);
  assert.equal(placeOpacityAt(27500, false), 0);
  assert.equal(placeOpacityAt(99999, false), 0);
  assert.equal(placeOpacityAt(25999, true), 1);
  assert.equal(placeOpacityAt(26000, true), 0, "no fade with reduced motion");
  assert.equal(placeOpacityAt(NaN, false), 1);
});

test("the place's words to the right of it are fitted in too", () => {
  const pad = { top: 60, right: 60, bottom: 60, left: 60 };
  const scaleOf = (zoom: number): number => 512 * 2 ** zoom;
  const x = (lon: number, fit: { center: [number, number]; zoom: number }): number =>
    500 + ((lon - fit.center[0]) / 360) * scaleOf(fit.zoom);
  // The place to the east: its words reach 150 pixels past it, and stay inside the free room.
  const east = fitView([0, 0], [2, 0], 1000, 600, pad, 11, 150);
  assert.ok(east.zoom < fitView([0, 0], [2, 0], 1000, 600, pad).zoom);
  assert.ok(x(0, east) >= 60 - 1e-6 && x(2, east) + 150 <= 940 + 1e-6, `${x(0, east)} ${x(2, east)}`);
  // To the west, the words reach back towards the ship: the fit is as without them.
  const west = fitView([2, 0], [0, 0], 1000, 600, pad, 11, 150);
  assert.ok(Math.abs(west.zoom - fitView([2, 0], [0, 0], 1000, 600, pad).zoom) < 1e-9);
  // Straight above each other: the words still fit on the right.
  const above = fitView([0, 0], [0, 2], 1000, 600, pad, 11, 150);
  assert.ok(x(0, above) + 150 <= 940 + 1e-6);
  assert.equal(wordsReach("Koskela, Finland", 12, 14), 14 + Math.ceil(16 * 12 * 0.6) + 4);
  assert.equal(wordsReach("A\nlonger line", 10, 0), Math.ceil(11 * 10 * 0.6) + 4);
});
test("how long the line is on screen, and when its words have no room at its middle", () => {
  // A whole world is 512 pixels at zoom 0; a tenth of it along the equator is 51.2.
  assert.ok(Math.abs(linePixels([[0, 0], [36, 0]], 0) - 51.2) < 1e-9);
  assert.ok(Math.abs(linePixels([[0, 0], [36, 0]], 3) - 409.6) < 1e-9);
  assert.equal(linePixels([[0, 0]], 5), 0);
  assert.equal(WORDS_ON_LINE_FROM_PIXELS, 240);
});