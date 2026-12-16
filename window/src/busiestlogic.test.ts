// Tests of the "Busiest places" reckoning: checking the engine's answer, the words of the view, and a
// place's news read as an area's. Run with "npm test". Every place, headline and publisher here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BUSY_PLACES_AT_MOST, busyKey, cleanBusiest, cleanPlace, countWords, emptyWords, footWords, isBusyKey,
  placeCountWords, placeName, placeNoteWords, rowLabel, severityWords, splitWords, theName, whyWords,
} from "./busiestlogic";
import type { Busiest, BusyState } from "./busiestlogic";
import { cleanArea } from "./newslogic";

const ID = "n:fake-press:0000000000e1";

function place(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: "GR", name: "Greece", kind: "country", count: 3, press: 2, official: 1, severity: 2,
    newest: [ID, "Greece: ferry crews strike", "Example Shipping Daily", 1764600000],
    lat: 39.5, lon: 22.0, bbox: [19.4, 37.9, 26.5, 41.7], ...more,
  };
}

test("an answer is checked place by place, in the engine's order", () => {
  const answer = cleanBusiest({
    on: true, rev: 4, hours: 24, since: 1, lists: "fake", stories: 21, placed: 14,
    places: [place(), place({ key: "w:kiel-canal", name: "Kiel Canal", kind: "waters", count: 1, press: 1, official: 0 }),
      place({ key: "GR" }),                                 // a key twice: the first stands
      place({ key: "gr" }), place({ key: "w:Kiel" }), place({ key: "A3:SOL", name: "Somaliland" }),
      place({ kind: "region", key: "NO" }), place({ key: "FI", severity: 4 }), place({ key: "FR", severity: "2" }),
      place({ key: "NL", count: 2 }),                       // press and official do not add up
      place({ key: "SE", count: -1 }), place({ key: "DK", lat: 91 }), place({ key: "IS", bbox: [1, 2, 3] }),
      place({ key: "EE", bbox: [1, 5, 3, 2] }), place({ key: "LV", name: "  " }), null, 5, "GR"],
  });
  assert.ok(answer);
  assert.deepEqual(answer.places.map((one) => one.key), ["GR", "w:kiel-canal", "A3:SOL"]);
  assert.deepEqual(answer.places[0], {
    key: "GR", name: "Greece", kind: "country", count: 3, press: 2, official: 1, severity: 2,
    newest: { id: ID, title: "Greece: ferry crews strike", source: "Example Shipping Daily", published: 1764600000 },
    lat: 39.5, lon: 22.0, bbox: [19.4, 37.9, 26.5, 41.7],
  });
  assert.equal(answer.rev, 4);
  assert.deepEqual([answer.stories, answer.placed], [21, 14]);
});

test("a junk answer is no answer; the layer off is an empty one; at most twenty places", () => {
  for (const junk of [null, undefined, 5, "x", [], {}, { on: "yes" }]) assert.equal(cleanBusiest(junk), null);
  assert.deepEqual(cleanBusiest({ on: false, rev: 0, places: [place()] }),
    { on: false, rev: 0, stories: 0, placed: 0, places: [] });
  // Thirty places, the last four keys a second time.
  const many = Array.from({ length: 30 }, (_none, n) => place({ key: `Q${String.fromCharCode(65 + n % 26)}` }));
  const keys = Array.from({ length: 26 }, (_none, n) => `Q${String.fromCharCode(65 + n)}`);
  const answer = cleanBusiest({ on: true, rev: 1, stories: 50, placed: 99, places: many });
  assert.deepEqual(answer?.places.map((one) => one.key), keys.slice(0, BUSY_PLACES_AT_MOST));
  assert.equal(answer?.placed, 50);                         // never more than were counted
  // A wrong newest headline leaves the place without one, not out.
  assert.equal(cleanPlace(place({ newest: ["not an id", "x", "y", 1] }))?.newest, null);
  assert.equal(cleanPlace(place({ newest: null }))?.newest, null);
  assert.equal(cleanPlace(place({ newest: [ID, "", "y", 1] }))?.newest, null);
  assert.equal(cleanPlace(place({ name: "<b>Greece</b>" }))?.name, "<b>Greece</b>");   // plain text: shown as written
});

test("the keys of places", () => {
  for (const key of ["GR", "A3:SOL", "w:strait-of-hormuz", "w:sea-off-malta-approximate-area"]) assert.ok(isBusyKey(key), key);
  for (const key of ["gr", "GRC", "A3:so", "w:", "w:Kiel", `w:${"a".repeat(81)}`, "w:a b", 5, null, "../x"]) {
    assert.ok(!isBusyKey(key), String(key));
  }
});

test("the words of a place", () => {
  assert.equal(countWords(1), "1 story");
  assert.equal(countWords(3), "3 stories");
  assert.equal(splitWords(2, 1), "2 from the press, 1 official notice");
  assert.equal(splitWords(0, 2), "2 official notices");
  assert.equal(splitWords(1, 0), "1 from the press");
  assert.deepEqual([0, 1, 2, 3].map(severityWords), ["no notice or warning among them", "most serious a notice",
    "most serious a warning", "most serious severe"]);
  const greece = cleanPlace(place())!;
  assert.equal(rowLabel(greece, "9 h"), "Greece: 3 stories in the last 24 hours (2 from the press, 1 official notice), "
    + "most serious a warning. Newest: Greece: ferry crews strike, 9 h ago.");
  assert.equal(rowLabel({ ...greece, newest: null }, ""), "Greece: 3 stories in the last 24 hours (2 from the press, "
    + "1 official notice), most serious a warning.");
  assert.match(rowLabel(greece, "now"), /, now\.$/);
  // Plain counts: never a made-up level.
  assert.doesNotMatch(rowLabel(greece, "9 h"), /HIGH|ELEVATED|level/i);
  const malta = cleanPlace(place({ key: "w:sea-off-malta-approximate-area", name: "Sea off Malta (approximate area)",
    kind: "waters" }))!;
  assert.equal(placeName(malta), "Sea off Malta");
  assert.equal(placeName(greece), "Greece");
  assert.equal(footWords(42, 30), "From 42 stories of the last 24 hours; 12 name no country or named sea.");
  assert.equal(footWords(2, 1), "From 2 stories of the last 24 hours; 1 names no country or named sea.");
  assert.equal(footWords(1, 1), "From 1 story of the last 24 hours.");
  assert.equal(placeCountWords(3, "Greece"), "3 stories for Greece in the last 24 hours");
  assert.equal(placeCountWords(0, "Greece"), "No stories for Greece in the last 24 hours any more");
  // More than the engine sends (the newest 100): the count is the place's own, and says so.
  assert.equal(placeCountWords(140, "the United States", 100),
    "140 stories for the United States in the last 24 hours, the newest 100 shown");
  assert.equal(placeCountWords(100, "Greece", 100), "100 stories for Greece in the last 24 hours");
  assert.match(placeNoteWords({ name: "Netherlands", kind: "country" }), /that name the Netherlands or lie in it/);
  assert.match(placeNoteWords(greece), /^Stories held in the last 24 hours that name Greece or lie in it/);
  assert.match(placeNoteWords(malta), /placed at the sea off Malta/);
  assert.match(placeNoteWords({ name: "Kiel Canal", kind: "waters" }), /placed at the Kiel Canal/);
});

test("a country's name in a sentence takes \"the\" where it should", () => {
  assert.equal(theName("Netherlands"), "the Netherlands");
  assert.equal(theName("United States"), "the United States");
  assert.equal(theName("United Kingdom", "country"), "the United Kingdom");
  assert.equal(theName("Philippines"), "the Philippines");
  assert.equal(theName("Republic of the Congo"), "the Republic of the Congo");
  assert.equal(theName("Greece"), "Greece");
  assert.equal(theName("Netherlands Antilles"), "Netherlands Antilles");
  // A water's name is left as it is (the words round it say "the").
  assert.equal(theName("United Waters", "waters"), "United Waters");
});

test("why a story is in a place's news", () => {
  assert.equal(whyWords("names", "Greece", null), "Names Greece");
  assert.equal(whyWords("in", "Netherlands", "Port of Rotterdam"), "Lies in the Netherlands");
  assert.equal(whyWords("names", "Netherlands", null, "country"), "Names the Netherlands");
  assert.equal(whyWords("port", "Netherlands", "Port of Rotterdam"), "At the Port of Rotterdam, beside the Netherlands");
  assert.equal(whyWords("port", "Netherlands", null), "At a port beside the Netherlands");
  // A water named in the words: "the" before it.
  assert.equal(whyWords("names", "Red Sea", null, "waters"), "Names the Red Sea");
  assert.equal(whyWords("names", "Sea off Malta", null, "waters"), "Names the sea off Malta");
  assert.equal(whyWords("at", "Strait of Hormuz", "Strait of Hormuz"), "At the Strait of Hormuz");
  assert.equal(whyWords("at", "Sea off Malta", null), "At sea off Malta");
  assert.equal(whyWords(undefined, "Greece", null), "");
});

test("the words in place of the list", () => {
  const answer = (stories: number, placed: number, places = 0): Busiest =>
    ({ on: true, rev: 1, stories, placed, places: Array.from({ length: places }, () => cleanPlace(place())!) });
  const state = (more: Partial<BusyState>): BusyState =>
    ({ loaded: true, failed: false, fetching: false, noTopics: false, answer: answer(5, 5, 2), ...more });
  assert.equal(emptyWords(state({ loaded: false, answer: null })), "Counting the news");
  assert.equal(emptyWords(state({ loaded: false, failed: true, answer: null })), "The engine did not answer. Trying again");
  assert.equal(emptyWords(state({ answer: answer(0, 0) })), "No news in the last 24 hours");
  assert.equal(emptyWords(state({ answer: answer(0, 0), fetching: true })), "Fetching the news");
  assert.equal(emptyWords(state({ answer: answer(7, 0) })),
    "None of the 7 stories of the last 24 hours names a country or a named sea");
  assert.equal(emptyWords(state({ answer: answer(1, 0) })), "The 1 story of the last 24 hours names no country or named sea");
  assert.equal(emptyWords(state({ noTopics: true })), "No topic is ticked: choose some under Topics");
  assert.equal(emptyWords(state({})), "");
});

test("the list is drawn again only when what it says changes", () => {
  const one = cleanBusiest({ on: true, rev: 1, stories: 3, placed: 3, places: [place()] });
  const again = cleanBusiest({ on: true, rev: 2, stories: 3, placed: 3, places: [place()] });
  const more = cleanBusiest({ on: true, rev: 3, stories: 4, placed: 4, places: [place({ count: 4, press: 3 })] });
  assert.equal(busyKey(one), busyKey(again));
  assert.notEqual(busyKey(one), busyKey(more));
  assert.equal(busyKey(null), "");
});

test("a place's news is read as an area's, with the place and how each story counts", () => {
  const row = {
    id: ID, kind: "press", title: "Greece: ferry crews strike", source: "Example Shipping Daily", source_id: "fake-press",
    also: [], published: 1764600000, data_date: null, tags: ["strike"], severity: 2, lat: null, lon: null, place: null,
    located: null, ping: false, link_site: "news.example.com", sinking: false, placement: null, ship_id: null,
    ship_name: null, ship_ts: null, read: false, symbol: "strike", storm_name: null,
  };
  const found = cleanArea({
    on: true, bbox: [19.4, 37.9, 26.5, 41.7], keywords: [{ name: "Greece", kind: "country" }], lists: "fake",
    online: false, total: 1, place: place(),
    items: [{ ...row, area: { why: ["Greece"], in_view: false, at: "Greece", how: "names" } },
      { ...row, id: "n:fake-press:0000000000e2", area: { why: [], in_view: false, at: "Greece", how: "somehow" } }],
    pins: [[ID, 39.5, 22.0, 2, "press", "Greece: ferry crews strike", ["strike"], false, "strike", null]],
  });
  assert.ok(found);
  assert.deepEqual(found.place, { key: "GR", name: "Greece", kind: "country" });
  assert.deepEqual(found.rows.map((one) => one.how), ["names", undefined]);
  assert.equal(found.rows[0]!.row.ping, true);              // a circle here: "on the map" while on show
  // A waters' keyword is a sea; a place that is not one is left out, and an area of the map has none.
  const plain = cleanArea({ on: true, bbox: [0, 0, 1, 1], keywords: [], lists: "none", total: 0, items: [], pins: [],
    place: { key: "../x", name: "x", kind: "country" } });
  assert.equal(plain?.place, undefined);
  assert.equal(plain?.total, undefined);
  // A place with more stories than were sent keeps its own count; else none is kept.
  assert.equal(found.total, undefined);
  const many = cleanArea({ on: true, bbox: [0, 0, 1, 1], keywords: [], lists: "fake", total: 140, place: place(),
    items: [{ ...row, area: { why: ["Greece"], in_view: false, at: "Greece", how: "names" } }], pins: [] });
  assert.equal(many?.total, 140);
  for (const total of [-1, 0.5, "140", null]) {
    const odd = cleanArea({ on: true, bbox: [0, 0, 1, 1], keywords: [], lists: "fake", total, place: place(),
      items: [{ ...row, area: { why: [], in_view: false, at: "Greece", how: "names" } }], pins: [] });
    assert.equal(odd?.total, undefined, String(total));
  }
  // An area of the map never has one.
  assert.equal(cleanArea({ on: true, bbox: [0, 0, 1, 1], keywords: [], lists: "none", total: 140, items: [{ ...row }],
    pins: [] })?.total, undefined);
});
