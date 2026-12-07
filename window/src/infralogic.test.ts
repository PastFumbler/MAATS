// Tests of the ports and airports' reckoning (docs/ARCHITECTURE.md, "Ports and
// airports on the map"): the checking of what arrives (hostile input too),
// the zoom rules of the words, which names get room (the larger first, across
// the 180 degree line, behind the ball), and the card's sentences. Run with
// "npm test". Every place here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  chooseLabels, cleanInfraCard, cleanInfraMark, cleanInfraView, headingWords, labelText, MARKS_AT_MOST, planeRowFacts,
  planesWords, routesWords, runwayWords, sameDrawn, shipsWords, switchWords, weatherWords,
} from "./infralogic";
import { destinationRow, lineWords, NOT_THE_FLIGHT_PATH, NOTE_PLANNED, placeShowFor, cleanDestination } from "./placelogic";
import type { InfraMark } from "./protocol";

const airport = (over: Partial<InfraMark> = {}): InfraMark => ({
  id: "a:QQHV", kind: "airport", lat: 60.32, lon: 24.96, size: "large", rank: 3, code: "QHX",
  name: "Harjuvik Testfield Airport", mark_from: 4, name_from: 7, ...over,
});
const port = (over: Partial<InfraMark> = {}): InfraMark => ({
  id: "n:9000211", kind: "port", lat: 53.54, lon: 8.57, size: "large", rank: 3, code: null, name: "Grauhafen",
  mark_from: 4, name_from: 5, ...over,
});

test("a mark is checked: its id, kind, point and name; the rest made safe", () => {
  assert.deepEqual(cleanInfraMark(airport()), airport());
  for (const wrong of [null, 3, "x", {}, { ...airport(), id: "x:1" }, { ...airport(), id: "a:<b>" }, { ...airport(), kind: "town" },
    { ...airport(), lat: 91 }, { ...airport(), lon: "1" }, { ...airport(), name: " " }, { ...airport(), name: 7 }]) {
    assert.equal(cleanInfraMark(wrong), null, JSON.stringify(wrong));
  }
  const odd = cleanInfraMark({ ...airport(), size: "huge", rank: 99, code: "  ", mark_from: -3, name_from: 2,
    name: `${"N".repeat(300)}` })!;
  assert.equal(odd.size, "very small");
  assert.equal(odd.rank, 3);
  assert.equal(odd.code, null);
  assert.equal(odd.mark_from, 9);
  assert.ok(odd.name_from >= odd.mark_from, "a name never before its mark");
  assert.ok(odd.name.length <= 120);
});

test("a view is checked: at most so many marks, each once, the larger first", () => {
  assert.equal(cleanInfraView(null), null);
  assert.equal(cleanInfraView({ marks: "no" }), null);
  const many = Array.from({ length: MARKS_AT_MOST + 50 }, (_, index) => port({ id: `n:${index}`, rank: index % 4 }));
  const view = cleanInfraView({ ports: true, airports: "yes", lists: "fake", zoom: 9, marks: [...many, many[0], "junk"],
    more: true })!;
  assert.equal(view.marks.length, MARKS_AT_MOST);
  assert.equal(new Set(view.marks.map((mark) => mark.id)).size, MARKS_AT_MOST);
  assert.deepEqual([view.ports, view.airports, view.lists, view.more], [true, false, "fake", true]);
  const ranks = view.marks.map((mark) => mark.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a));
  assert.equal(cleanInfraView({ marks: [], lists: "<script>" })!.lists, "none");
  // At the same size, airports before ports.
  const both = cleanInfraView({ marks: [port(), airport()] })!;
  assert.deepEqual(both.marks.map((mark) => mark.kind), ["airport", "port"]);
});

test("the words by zoom: an airport's code with its mark, its name later; a port's name one zoom after its ring", () => {
  assert.equal(labelText(airport(), 3.9), "");
  assert.equal(labelText(airport(), 4), "QHX");
  assert.equal(labelText(airport(), 7), "QHX Harjuvik Testfield Airport");
  assert.equal(labelText(airport({ code: null }), 4), "");
  assert.equal(labelText(airport({ code: null }), 7), "Harjuvik Testfield Airport");
  assert.equal(labelText(port(), 4.5), "");
  assert.equal(labelText(port(), 5), "Grauhafen");
});

test("names get room the larger first; one that would overlap is left out, its mark stays; behind the ball none", () => {
  const big = port({ id: "n:1", rank: 3, name: "Bigport" });
  const small = port({ id: "n:2", rank: 0, size: "very small", name: "Smallport", mark_from: 4, name_from: 4 });
  const far = port({ id: "n:3", rank: 3, name: "Farport" });
  const at = (mark: InfraMark): { x: number; y: number } | null => (mark.id === "n:3" ? null
    : mark.id === "n:1" ? { x: 100, y: 100 } : { x: 120, y: 102 });
  const placed = chooseLabels([big, small, far], 9, 1, at);
  assert.deepEqual(placed, [{ id: "n:1", text: "Bigport" }]);
  // Apart, both are named.
  const apart = chooseLabels([big, small], 9, 1, (mark) => (mark.id === "n:1" ? { x: 100, y: 100 } : { x: 100, y: 200 }));
  assert.deepEqual(apart.map((one) => one.id), ["n:1", "n:2"]);
  // An airport whose name does not fit keeps its code.
  const crowded = chooseLabels([port({ id: "n:9", name: "Wide port name here" }), airport()], 9, 1,
    (mark) => (mark.kind === "port" ? { x: 100, y: 100 } : { x: 100, y: 112 }));
  assert.deepEqual(crowded.find((one) => one.id === "a:QQHV"), undefined, "the airport's mark lies under the port's name");
  const side = chooseLabels([port({ id: "n:9", name: "Wide port name here" }), airport()], 9, 1,
    (mark) => (mark.kind === "port" ? { x: 100, y: 100 } : { x: 60, y: 104 }));
  assert.deepEqual(side.find((one) => one.id === "a:QQHV"), { id: "a:QQHV", text: "QHX" });
  // Not drawn at this zoom: no name.
  assert.deepEqual(chooseLabels([airport()], 3, 1, () => ({ x: 0, y: 0 })), []);
});

test("the switches' words", () => {
  assert.equal(switchWords(0, "none", 9), "no lists");
  assert.equal(switchWords(0, "broken", 9), "unreadable");
  assert.equal(switchWords(0, "fake", 2), "zoom in");
  assert.equal(switchWords(3, "fake", 9), "3");
  assert.equal(switchWords(0, null, 9), "0");
});

const CARD = {
  id: "a:QQHV", kind: "airport", name: "Harjuvik Testfield Airport", title: "Harjuvik Testfield Airport (QHX / QQHV)",
  codes: ["QHX", "QQHV"], where: "Harjuvik, Finland", size: "Large airport, scheduled flights", lat: 60.32, lon: 24.96,
  facts: [["Elevation", "179 ft (55 m)"], ["Bad", 3], "junk"],
  runways: [{ name: "04L/22R", length_m: 3500, width_m: 60, surface: "asphalt", lit: true, closed: false },
    { name: null, length_m: 99999, width_m: null, surface: null, lit: false, closed: true }, "junk"],
  planes: { on: true, km: 20, count: 16, ground: 13, low: 2 },
  ships: { on: false, km: 10, count: 0, stopped: 0, moving: 0 },
  heading: null,
  arriving: { on: true, km: 100, near: 25, known: 9, count: 1, rows: [["p:36f9ee", "ZPH2541", "Frankfurt (FRA)", 70.2, 11700],
    ["p:<x>", "BAD", null, 1, 0], ["p:aa", "OK", null, -1, 0]] },
  leaving: { on: true, km: 100, near: 25, known: 0, count: 0, rows: [] },
  cameras_near: [["windy:1", "Pier", 2.5, "image"], ["x", null, "far", "image"]],
  news_near: [["n1", "Storm at Harjuvik", null], ["n2", "", 3]],
  weather: { on: true, in_view: true, reading: { temp_c: 4, wind_kmh: 20, wind_deg: 200, code: 3, text: "Overcast",
    points: 9, scope: "view", at: 1 } },
  links: { wikipedia: "en.wikipedia.org", site: "https://evil.example/" },
  boards: "Departure and arrival boards are not available from free sources.",
  credits: ["Airport data: OurAirports (public domain)"], lists: "full",
};

test("a card is checked: odd rows left out one at a time, links only as hosts, Wikipedia only on its own host", () => {
  const card = cleanInfraCard(CARD)!;
  assert.equal(card.title, CARD.title);
  assert.deepEqual(card.facts, [["Elevation", "179 ft (55 m)"]]);
  assert.equal(card.runways!.length, 2);
  assert.equal(card.runways![1]!.length_m, null, "an absurd length is dropped");
  assert.deepEqual(card.arriving!.rows, [["p:36f9ee", "ZPH2541", "Frankfurt (FRA)", 70.2, 11700]]);
  assert.equal(card.cameras_near!.length, 1);
  assert.deepEqual(card.news_near, [["n1", "Storm at Harjuvik", null]]);
  assert.deepEqual(card.links, { wikipedia: "en.wikipedia.org", site: null });
  assert.equal(cleanInfraCard({ ...CARD, links: { wikipedia: "en.wikipedia.org.example" } })!.links.wikipedia, null);
  assert.equal(cleanInfraCard({ ...CARD, links: { wikipedia: "evilwikipedia.org" } })!.links.wikipedia, null);
  assert.equal(cleanInfraCard({ ...CARD, id: "javascript:1" }), null);
  assert.equal(cleanInfraCard({ ...CARD, kind: "town" }), null);
  assert.equal(cleanInfraCard(null), null);
  // Missing parts are read as off, never made up.
  const bare = cleanInfraCard({ id: "n:1", kind: "port", name: "P", lat: 1, lon: 2 })!;
  assert.equal(bare.ships.on, false);
  assert.equal(bare.weather.on, false);
  assert.equal(bare.runways, null);
});

test("the card's sentences say plainly what is not known", () => {
  const card = cleanInfraCard(CARD)!;
  assert.equal(planesWords(card.planes!), "16 planes within 20 km: 13 on the ground, 2 low.");
  assert.equal(planesWords({ ...card.planes!, on: false }), "Switch on Planes to see them.");
  assert.equal(planesWords({ ...card.planes!, count: 0 }), "No plane within 20 km now.");
  assert.equal(shipsWords(card.ships), "Switch on Ships to see them.");
  assert.equal(shipsWords({ on: true, km: 10, count: 24, stopped: 20, moving: 4 }), "24 ships within 10 km: 20 stopped, 4 moving.");
  assert.match(routesWords(card.arriving!, "arriving"), /^1 plane within 100 km heading here, by its planned route/);
  assert.match(routesWords(card.leaving!, "leaving"), /^No route is known for the 25 planes within 100 km/);
  assert.equal(routesWords({ ...card.leaving!, on: false }, "leaving"), "Switch on Planes to see them.");
  assert.equal(routesWords({ ...card.leaving!, near: 0 }, "leaving"), "No plane within 100 km now.");
  assert.match(routesWords({ ...card.leaving!, known: 4 }, "leaving"), /None of the 4 planes with a known route/);
  assert.equal(headingWords({ on: false, count: 0, rows: [] }), "Switch on Ships to see them.");
  assert.equal(headingWords({ on: true, count: 0, rows: [] }), "No ship on the map names this port as its destination.");
  assert.equal(runwayWords(card.runways![0]!, "metric"), "04L/22R: 3,500 m, asphalt, lit");
  assert.equal(runwayWords(card.runways![0]!, "imperial"), "04L/22R: 11,483 ft, asphalt, lit");
  assert.equal(runwayWords(card.runways![1]!, "metric"), "Runway: closed");
  assert.equal(planeRowFacts(card.arriving!.rows[0]!, "arriving", (km) => `${km} km`), "from Frankfurt (FRA) · 70.2 km · 11,700 ft");
  assert.equal(weatherWords({ on: false, in_view: false, reading: null }), "Switch on Weather to see it here.");
  assert.match(weatherWords({ on: true, in_view: false, reading: null })!, /bring this place into view/);
  assert.equal(weatherWords(card.weather), null);
});

test("a plane's planned destination: clickable, no 'as sent', and its line is not the flight path", () => {
  const destination = cleanDestination({
    raw: "QHX", planned: true, lists: "fake", partial: false, two_way: null, km: 35.6, hours: 0.1,
    to: { text: "QHX", conf: "sure", label: "QHX - Harjuvik Testfield Airport, Finland", code: "QHX",
      name: "Harjuvik Testfield Airport", place: "Harjuvik", region: null, country: "Finland", cc: "FI", kind: "airport",
      id: "a:QQHV", lat: 60.32, lon: 24.96 },
    from: { text: "FRA", conf: "sure", label: "FRA - Frankfurt", code: "FRA", name: "Frankfurt", place: null,
      region: null, country: null, cc: null, kind: "airport", id: null, lat: 50, lon: 8.5 },
  })!;
  assert.equal(destination.planned, true);
  assert.equal(destination.to.kind, "airport");
  const row = destinationRow(destination);
  assert.equal(row.form, "go");
  assert.equal(row.note, NOTE_PLANNED);
  assert.equal(row.sent, null);
  assert.equal(row.from, null, "the plane's own Origin row says where it came from");
  const show = placeShowFor(destination, "p:36f9ee", 420)!;
  assert.equal(show.from?.plane, true);
  assert.deepEqual(lineWords(35.6, 0.1, 420, true).slice(0, 2), ["36 km in a straight line", NOT_THE_FLIGHT_PATH]);
  // Without a point: words only, and why.
  const lost = cleanDestination({ ...destination, to: { ...destination.to, lat: null, lon: null } })!;
  assert.equal(destinationRow(lost).form, "read");
  assert.match(destinationRow(lost).note!, /planned route, may be out of date; /);
  // A ship's is as it always was.
  const ship = cleanDestination({ ...destination, planned: undefined })!;
  assert.equal(ship.planned, undefined);
  assert.match(destinationRow(ship).sent!, /^as sent/);
});

test("the drawn rows are kept while the same marks carry the same words (following: the view changes every frame)", () => {
  const one = airport(), two = port();
  const words = [{ mark: one, text: "QHX" }];
  assert.ok(sameDrawn([one, two], [one, two], words, [{ mark: one, text: "QHX" }]));
  assert.ok(!sameDrawn([one, two], [one], words, words), "a mark less");
  assert.ok(!sameDrawn([one, two], [two, one], words, words), "another order");
  assert.ok(!sameDrawn([one], [airport()], words, words), "a new answer's mark, even with the same id");
  assert.ok(!sameDrawn([one], [one], words, [{ mark: one, text: "QHX Harjuvik Testfield Airport" }]), "other words");
  assert.ok(!sameDrawn([one], [one], words, []), "a name left out");
  assert.ok(sameDrawn([], [], [], []));
});
