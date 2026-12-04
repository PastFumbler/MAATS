// Tests of the search reckoning: the normalising, the checking of answers,
// the words of a result and of the status line, the keyboard in the list, and
// when adsb.fi may be asked. Run with "npm test".
// Every ship, plane, number and name here is made up (MMSI numbers starting
// 200 belong to no country; IMO 1111117 is no ship's).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ageWords, choiceRows, cleanAnswer, cleanPlace, cleanPosition, cleanResult, factParts, FIRST_AT_MOST, isObjectId, LATIN_HINT,
  layoutRows, longEnough, moveChoice, nameMatched, newRemoteBook, NO_LISTS, normalise, noteAsked, noteRemoteAnswer,
  noteRetried, OLD_LISTS, placeFacts, placeLabel, placeNameMatched, placesFirst, placeShowOf, PLACES_AT_MOST, placeWhere, positionFacts,
  positionShowOf, POSITION_ZOOM, positionWords, queryOf, REMOTE_KEEP_MS, STATUS, statusWords, titleOf,
  wantsBusyRetry, wantsRemote, whereWords,
} from "./searchlogic";
import type { SearchAnswer, SearchResult } from "./protocol";

function ship(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "s:200000001", kind: 0, cls: 1, name: "SILVER TESTWAVE", match: "imo", group: 0,
    imo: "1111117", mmsi: "200000001", callsign: "QX7TW", flag: "Malta", registration: null, hex: null,
    type: "General cargo ship", operator: null, lat: 45.8, lon: -6.2, ts: 1764599950,
    near: null, near_km: null, from: "held", ...more,
  };
}

function plane(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "p:000b01", kind: 1, cls: 1, name: "BRL204", match: "callsign", group: 1,
    imo: null, mmsi: null, callsign: "BRL204", flag: null, registration: "QX-TBA", hex: "000b01",
    type: "Airbus A320neo (A20N)", operator: "Borealis Air", lat: 60.3, lon: 24.9, ts: 1764599990,
    near: "Helsinki-Vantaa cargo airport", near_km: 3.4, from: "held", ...more,
  };
}

function answer(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    q: "silver test", key: "SILVERTEST", now: 1764600000, short: false, ships: "on", planes: "on",
    results: [ship()], more: false, remote: null, ...more,
  };
}

const clean = (more: Record<string, unknown> = {}): SearchAnswer => cleanAnswer(answer(more))!;

test("normalising is the engine's: no accents, upper case, letters and digits only", () => {
  assert.equal(normalise("St. Test-Éclair"), "STTESTECLAIR");
  assert.equal(normalise("qx-tbb"), "QXTBB");
  assert.equal(normalise("  silver   testwave "), "SILVERTESTWAVE");
  assert.equal(normalise("Ålesund Øst"), "ALESUNDST", "a letter that does not come apart is left out, as the engine does");
  assert.equal(normalise("ＱＸ７"), "QX7", "full-width letters fold to plain ones");
  assert.equal(normalise("--- ..."), "");
});

test("a text counts from two letters or digits", () => {
  assert.equal(longEnough("a"), false);
  assert.equal(longEnough("a-"), false);
  assert.equal(longEnough(" a.b "), true);
  assert.equal(longEnough("12"), true);
  assert.equal(queryOf("  x ".padEnd(100, "y")).length, 64);
  assert.equal(queryOf("  silver  "), "silver");
});

test("only ship and plane ids of the right shape are taken", () => {
  for (const good of ["s:200000001", "p:000b01", "p:~qx7"]) assert.ok(isObjectId(good), good);
  for (const bad of ["s:2000", "p:000B01", "p:xyzxyz", "n:fake-press:0000000000a1", "", 7, null]) {
    assert.ok(!isObjectId(bad), String(bad));
  }
});

test("a result is checked on arrival", () => {
  const good = cleanResult(ship())!;
  assert.equal(good.name, "SILVER TESTWAVE");
  assert.equal(good.imo, "1111117");
  assert.equal(cleanResult(ship({ id: "s:12" })), null);
  assert.equal(cleanResult(ship({ kind: 2 })), null);
  assert.equal(cleanResult(ship({ kind: 1 })), null, "a ship's id on a plane");
  assert.equal(cleanResult(ship({ lat: Number.NaN })), null);
  assert.equal(cleanResult(ship({ lon: "6.2" })), null);
  assert.equal(cleanResult(ship({ lat: 95 })), null);
  assert.equal(cleanResult(null), null);
  const odd = cleanResult(ship({ imo: 1111117, flag: { evil: true }, match: "anything", group: 9, from: "elsewhere" }))!;
  assert.equal(odd.imo, null, "a fact that is not a string is null");
  assert.equal(odd.flag, null);
  assert.equal(odd.match, "name");
  assert.equal(odd.group, 3);
  assert.equal(odd.from, "held");
  assert.equal(cleanResult(ship({ name: "  Two\nlines  " }))!.name, "Two lines");
  assert.equal(cleanResult(ship({ name: "<b>MARKUP</b>" }))!.name, "<b>MARKUP</b>", "kept as text; the page never parses it");
});

test("an answer is checked on arrival: at most 50 usable results, no twins", () => {
  assert.equal(cleanAnswer(null), null);
  assert.equal(cleanAnswer({ results: [] }), null, "an answer without its query is none");
  const many = clean({ results: Array.from({ length: 80 }, (_, n) => ship({ id: `s:2${String(n).padStart(8, "0")}` })) });
  assert.equal(many.results.length, 50);
  const mixed = clean({ results: [ship(), ship(), { id: "s:1" }, plane(), "x"] });
  assert.deepEqual(mixed.results.map((one) => one.id), ["s:200000001", "p:000b01"]);
  assert.equal(clean({ remote: { by: "callsign", value: "BRL9001", state: "offered" } }).remote?.state, "offered");
  assert.equal(clean({ remote: { by: "squawk", value: "7700", state: "offered" } }).remote, null);
  assert.equal(clean({ remote: { by: "hex", value: "000b09", state: "maybe" } }).remote, null);
  assert.equal(clean({ ships: "off" }).ships, "off");
  assert.equal(clean({ ships: "sideways" }).ships, "on");
});

test("the facts line: a ship's numbers, call sign and flag; a plane's registration, address, type and operator", () => {
  const words = (parts: { text: string }[]): string => parts.map((part) => part.text).join(" · ");
  const s = cleanResult(ship())!;
  assert.equal(words(factParts(s)), "IMO 1111117 · MMSI 200000001 · QX7TW · Malta");
  assert.deepEqual(factParts(s).filter((part) => part.matched).map((part) => part.text), ["IMO 1111117"]);
  assert.equal(words(factParts(cleanResult(ship({ imo: null, flag: null }))!)), "MMSI 200000001 · QX7TW");
  const p = cleanResult(plane())!;
  assert.equal(words(factParts(p)), "QX-TBA · 000B01 · Airbus A320neo (A20N) · Borealis Air");
  assert.ok(nameMatched(p), "the plane's name is its call sign, and the call sign matched");
  assert.ok(!nameMatched(s));
  const byReg = cleanResult(plane({ match: "registration" }))!;
  assert.deepEqual(factParts(byReg).filter((part) => part.matched).map((part) => part.text), ["QX-TBA"]);
  // A plane with no call sign is named by its registration, which is then not said twice.
  const noCall = cleanResult(plane({ name: "QX-TBA", callsign: null, match: "registration" }))!;
  assert.equal(words(factParts(noCall)), "000B01 · Airbus A320neo (A20N) · Borealis Air");
  assert.ok(nameMatched(noCall));
  assert.equal(titleOf({ name: null, id: "s:200000003" }), "200000003");
  assert.equal(titleOf({ name: null, id: "p:~qx7" }), "QX7");
});

test("where and how old", () => {
  assert.equal(positionWords(45.8, -6.2), "45.80 N, 6.20 W");
  assert.equal(positionWords(-30, 20.125), "30.00 S, 20.13 E");
  assert.equal(whereWords({ near: "Port of Example", near_km: 12.3, lat: 0, lon: 0 }), "12 km from Port of Example");
  assert.equal(whereWords({ near: "Port of Example", near_km: 0.4, lat: 0, lon: 0 }), "at Port of Example");
  assert.equal(whereWords({ near: null, near_km: null, lat: 45.8, lon: -6.2 }), "45.80 N, 6.20 W");
  assert.equal(ageWords(0.5), "position just now");
  assert.equal(ageWords(40), "position 40 s old");
  assert.equal(ageWords(185), "position 3 min old");
  assert.equal(ageWords(7300), "position 2 h old");
  assert.equal(ageWords(Number.NaN), "position just now");
});

test("the status line says what the list cannot", () => {
  const base = { text: "silver test", answer: clean(), failed: false, looking: false, missed: false };
  assert.equal(statusWords(base), "");
  assert.equal(statusWords({ ...base, text: "s" }), STATUS.short);
  assert.equal(statusWords({ ...base, answer: null }), STATUS.searching);
  assert.equal(statusWords({ ...base, failed: true }), STATUS.noEngine);
  assert.equal(statusWords({ ...base, missed: true }), STATUS.missed);
  assert.equal(statusWords({ ...base, text: "xyz", answer: clean({ q: "xyz", results: [] }) }),
    'Nothing transmitting now matches "xyz". Only ships and planes sending their position now can be found.');
  const remote = { by: "callsign", value: "BRL9001", state: "offered" };
  assert.equal(statusWords({ ...base, looking: true, answer: clean({ results: [], remote }) }),
    "Looking up BRL9001 at adsb.fi");
  assert.equal(statusWords({ ...base, answer: clean({ results: [], remote: { ...remote, state: "none" } }) }),
    "adsb.fi knows no plane transmitting as BRL9001 now");
  assert.equal(statusWords({ ...base, answer: clean({ results: [], remote: { ...remote, state: "failed" } }) }),
    STATUS.remoteFailed);
  assert.equal(statusWords({ ...base, answer: clean({ more: true }) }), STATUS.more);
  assert.equal(statusWords({ ...base, answer: clean({ planes: "off" }) }),
    "Planes are switched off: switch on Planes to search them");
  assert.equal(statusWords({ ...base, answer: clean({ ships: "off", planes: "off", results: [] }) }),
    "Ships and planes are switched off: switch them on to search them");
  assert.match(statusWords({ ...base, answer: clean({ ships: "off", results: [] }) }),
    /^Nothing transmitting now matches .*Ships are switched off: switch on Ships to search them$/);
});

test("Down and Up walk the rows and come back to the box", () => {
  assert.equal(moveChoice(-1, 3, 1), 0);
  assert.equal(moveChoice(0, 3, 1), 1);
  assert.equal(moveChoice(2, 3, 1), -1, "past the last row: back to the box");
  assert.equal(moveChoice(-1, 3, -1), 2, "up from the box: the last row");
  assert.equal(moveChoice(0, 3, -1), -1);
  assert.equal(moveChoice(-1, 0, 1), -1);
  assert.equal(moveChoice(-1, 0, -1), -1);
});

test("adsb.fi is asked once per text a minute, and a busy answer once more", () => {
  const book = newRemoteBook();
  const at = 1_000_000;
  const offered = clean({ key: "BRL9001", remote: { by: "callsign", value: "BRL9001", state: "offered" } });
  assert.ok(wantsRemote(book, offered, at));
  noteAsked(book, "BRL9001", at);
  assert.ok(!wantsRemote(book, offered, at + 1000), "never twice for the same text within the minute");
  assert.ok(!wantsRemote(book, offered, at + REMOTE_KEEP_MS - 1));
  assert.ok(!wantsRemote(book, clean({ remote: null }), at));
  assert.ok(!wantsRemote(book, clean({ key: "X1", remote: { by: "callsign", value: "X1", state: "found" } }), at));
  const busy = clean({ key: "BRL9001", remote: { by: "callsign", value: "BRL9001", state: "busy" } });
  assert.ok(wantsBusyRetry(book, busy, at));
  noteRetried(book, "BRL9001", at);
  assert.ok(!wantsBusyRetry(book, busy, at + 2000), "once only: never a loop");
  // REVIEWED: the book was never emptied. A minute on, the same callsign is asked again
  // (it may have taken off, or a plane found then may have left the view since).
  assert.ok(wantsRemote(book, offered, at + REMOTE_KEEP_MS));
  assert.ok(wantsBusyRetry(book, busy, at + REMOTE_KEEP_MS));
});

test("adsb.fi not answering is forgotten at once, so typing it again asks again", () => {
  const book = newRemoteBook();
  const at = 5_000;
  const offered = clean({ key: "BRL9001", remote: { by: "callsign", value: "BRL9001", state: "offered" } });
  noteAsked(book, "BRL9001", at);
  noteRemoteAnswer(book, clean({ key: "BRL9001", remote: { by: "callsign", value: "BRL9001", state: "none" } }));
  assert.ok(!wantsRemote(book, offered, at + 1000), "a 'none' is kept for the minute");
  noteRemoteAnswer(book, clean({ key: "BRL9001", remote: { by: "callsign", value: "BRL9001", state: "failed" } }));
  assert.ok(wantsRemote(book, offered, at + 1000), "a failure must not block asking again");
});

test("while a lookup is planned the line says so, not that nothing matches", () => {
  const remote = { by: "callsign", value: "BRL9001", state: "offered" };
  const input = { text: "BRL9001", answer: clean({ q: "BRL9001", results: [], remote }), failed: false, looking: false,
    missed: false };
  assert.match(statusWords(input), /^Nothing transmitting now matches/);
  assert.equal(statusWords({ ...input, willLook: true }), "Looking up BRL9001 at adsb.fi");
});

test("every result kind is typed as the protocol says", () => {
  const typed: SearchResult = cleanResult(plane())!;
  assert.equal(typed.kind, 1);
  assert.equal(typed.hex, "000b01");
});

// ---------------------------------------------------------------- places (docs/ARCHITECTURE.md, "Place search")

function place(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "g:9000001", kind: "town", what: "Town", name: "Testhaven", town: null, region: "Test Holland",
    country: "Netherlands", cc: "NL", codes: ["NLQTH"], match: "name", group: 1, also: null, lat: 51.92, lon: 4.3,
    bbox: null, zoom: 11, ...more,
  };
}

const port = (more: Record<string, unknown> = {}): Record<string, unknown> => place({
  id: "q:9000101", kind: "port", what: "Port", name: "Port of Testhaven", town: "Testhaven", region: null,
  match: "code", group: 0, lat: 51.95, lon: 4.05, zoom: 12, ...more,
});

test("a place is checked on arrival", () => {
  const good = cleanPlace(place())!;
  assert.deepEqual(good, place(), "a good place comes through as it is");
  for (const id of ["g:1", "q:42", "n:1159115615", "n:sea12", "a:EGLL", "a:US-1234", "c:FI", "b:strait-of-hormuz"]) {
    assert.ok(cleanPlace(place({ id })), id);
  }
  for (const bad of [{ id: "s:200000001" }, { id: "x:1" }, { id: "c:fi" }, { id: "b:<b>" }, { kind: "planet" },
    { lat: 91 }, { lon: "4.3" }, { lat: Number.NaN }, { name: "" }, { name: 7 }]) {
    assert.equal(cleanPlace(place(bad)), null, JSON.stringify(bad));
  }
  const odd = cleanPlace(place({ what: null, region: 3, cc: "nl", codes: ["NLQTH", "<x>", 5, "A", "QTX", "QQTH", "XTRA"],
    match: "anything", group: 7, zoom: 40, bbox: [1, 2, 3] }))!;
  assert.equal(odd.what, "Town", "the kind's own word");
  assert.equal(odd.region, null);
  assert.equal(odd.cc, null);
  assert.deepEqual(odd.codes, ["NLQTH", "QTX", "QQTH"], "codes of letters and digits, three at most");
  assert.equal(odd.match, "name");
  assert.equal(odd.group, 3);
  assert.equal(odd.zoom, 10, "a zoom out of range: the kind's own");
  assert.equal(odd.bbox, null);
  assert.deepEqual(cleanPlace(place({ kind: "country", bbox: [20.6, 59.8, 31.6, 70.1] }))!.bbox, [20.6, 59.8, 31.6, 70.1]);
  assert.deepEqual(cleanPlace(place({ bbox: [170, -20, -170, -10] }))!.bbox, [170, -20, -170, -10], "across the 180 degree line");
  assert.equal(cleanPlace(place({ bbox: [0, 10, 5, 2] }))!.bbox, null, "south above north");
  assert.equal(cleanPlace(place({ name: "<img src=x>" }))!.name, "<img src=x>", "kept as words");
});

test("an answer's places and position are checked too: at most 8, no twins, a position in range", () => {
  const many = clean({ places: Array.from({ length: 12 }, (_, n) => place({ id: `g:${n + 1}` })) });
  assert.equal(many.places.length, PLACES_AT_MOST);
  assert.deepEqual(clean({ places: [place(), place(), "x", port()] }).places.map((one) => one.id), ["g:9000001", "q:9000101"]);
  assert.deepEqual(clean({}).places, [], "an older engine sends none");
  assert.equal(clean({}).place_lists, null);
  assert.equal(clean({ place_lists: "none" }).place_lists, "none");
  assert.equal(clean({ place_lists: "maybe" }).place_lists, null);
  assert.deepEqual(clean({ position: { lat: 51.5, lon: -0.1, near: "Testhaven, Netherlands", near_km: 3 } }).position,
    { lat: 51.5, lon: -0.1, near: "Testhaven, Netherlands", near_km: 3 });
  assert.equal(cleanPosition({ lat: 95, lon: 0 }), null);
  assert.deepEqual(cleanPosition({ lat: 0, lon: 0, near: 5, near_km: -1 }), { lat: 0, lon: 0, near: null, near_km: null });
});

const kinds = (rows: ReturnType<typeof layoutRows>): string[] => rows.map((row) =>
  row.type === "craft" ? `craft:${row.result.id}` : row.type === "place" ? `place:${row.place.id}`
    : row.type === "head" ? `head:${row.words}` : row.type);

test("the order: a position alone; exact places before partly matching craft; an exact ship before a town", () => {
  // A position: nothing else.
  assert.deepEqual(kinds(layoutRows(clean({ results: [], position: { lat: 1, lon: 2 }, places: [place()] }))), ["position"]);
  // Places only: under their heading.
  assert.deepEqual(kinds(layoutRows(clean({ results: [], places: [place()] }))), ["head:Places", "place:g:9000001"]);
  // Craft only: as before, no heading.
  assert.deepEqual(kinds(layoutRows(clean())), ["craft:s:200000001"]);
  // The town's exact name, ships only starting with it: the places come first.
  const partShip = ship({ name: "TESTHAVEN EXPRESS", match: "name", group: 2 });
  assert.deepEqual(kinds(layoutRows(clean({ results: [partShip], places: [place()] }))),
    ["head:Places", "place:g:9000001", "head:Ships and planes", "craft:s:200000001"]);
  // A ship named exactly so: it comes first.
  const exactShip = ship({ name: "TESTHAVEN", match: "name", group: 1 });
  assert.ok(!placesFirst(clean({ results: [exactShip], places: [place()] })));
  assert.deepEqual(kinds(layoutRows(clean({ results: [exactShip], places: [place()] }))),
    ["head:Ships and planes", "craft:s:200000001", "head:Places", "place:g:9000001"]);
  // A port code beats ships that only start with it; a place found by its start does not.
  assert.ok(placesFirst(clean({ results: [partShip], places: [port()] })));
  assert.ok(!placesFirst(clean({ results: [partShip], places: [place({ group: 2 })] })));
  assert.ok(placesFirst(clean({ results: [], places: [place({ group: 1 })] })));
});

test("nothing is buried: the front section shows 5 rows, then the other, then the rest of the front", () => {
  const ships = Array.from({ length: 9 }, (_, n) => ship({ id: `s:2000000${String(n).padStart(2, "0")}`, group: 2 }));
  const rows = layoutRows(clean({ results: ships, places: [place({ group: 2 }), port({ group: 2 })] }));
  assert.deepEqual(kinds(rows), [
    "head:Ships and planes", ...ships.slice(0, FIRST_AT_MOST).map((one) => `craft:${one.id}`),
    "head:Places", "place:g:9000001", "place:q:9000101",
    "head:More ships and planes", ...ships.slice(FIRST_AT_MOST).map((one) => `craft:${one.id}`)]);
  // The keys walk the choices only, in the order shown.
  const choices = choiceRows(rows);
  assert.equal(choices.length, 11);
  assert.equal(choices[5]!.type, "place");
  // Places in front, more than five of them.
  const towns = Array.from({ length: 7 }, (_, n) => place({ id: `g:${n + 1}` }));
  assert.deepEqual(kinds(layoutRows(clean({ results: [ship({ group: 3 })], places: towns }))), [
    "head:Places", ...towns.slice(0, 5).map((one) => `place:${one.id}`), "head:Ships and planes", "craft:s:200000001",
    "head:More places", ...towns.slice(5).map((one) => `place:${one.id}`)]);
});

test("without the place lists the status line says so plainly, and how to get them", () => {
  // REVIEWED: it was a line at the end of the list, never read by a screen reader walking the options,
  // and the list stood "expanded" with nothing to choose. The status line is role="status".
  const none = clean({ q: "testhaven", results: [], places: [], place_lists: "none" });
  assert.deepEqual(layoutRows(none), [], "no line in the list");
  const base = { text: "testhaven", failed: false, looking: false, missed: false };
  assert.equal(statusWords({ ...base, answer: none }),
    `Nothing transmitting now matches "testhaven". Only ships and planes sending their position now can be found. ${NO_LISTS}`);
  assert.equal(statusWords({ ...base, text: "silver test", answer: clean({ place_lists: "none" }) }), NO_LISTS,
    "said with ships found too");
  assert.match(NO_LISTS, /place lists are not downloaded/);
  assert.match(NO_LISTS, /Settings > Data/);
  assert.match(NO_LISTS, /Typed positions/);
  assert.equal(statusWords({ ...base, text: "51.5, -0.1",
    answer: clean({ results: [], position: { lat: 1, lon: 2 }, place_lists: "none" }) }), "", "a position needs no list");
  assert.equal(layoutRows(clean({ place_lists: "fake" })).at(-1)!.type, "craft");
  assert.equal(statusWords({ ...base, text: "silver test", answer: clean({ place_lists: "fake" }) }), "");
  assert.deepEqual(layoutRows(null), []);
});

test("nothing found: the line names places too, and says why a position or other letters found nothing", () => {
  const base = { failed: false, looking: false, missed: false };
  const nothing = (text: string, more: Record<string, unknown> = {}): string =>
    statusWords({ ...base, text, answer: clean({ q: text, results: [], places: [], place_lists: "fake", ...more }) });
  // REVIEWED: with the place lists it still said "Only ships and planes ... can be found".
  assert.equal(nothing("zzqqx"), 'No ship, plane or place matches "zzqqx". Ships and planes are found only while they send their position.');
  assert.equal(nothing("zzqqx", { ships: "off", planes: "off" }), "Ships and planes are switched off: switch them on to search them");
  assert.equal(nothing("zzqqx", { ships: "off" }), 'No ship, plane or place matches "zzqqx". Ships and planes are found '
    + "only while they send their position. Ships are switched off: switch on Ships to search them");
  assert.equal(nothing("91.5, 181.5"), 'No ship, plane or place matches "91.5, 181.5". Ships and planes are found only '
    + "while they send their position. A position reads like 51.5, -0.1 (latitude up to 90, longitude up to 180)");
  assert.match(nothing("51,5 -0,1"), /A position reads like 51\.5, -0\.1/);
  assert.equal(nothing("91.5, 181.5", { ships: "off", planes: "off" }), "A position reads like 51.5, -0.1 (latitude up "
    + "to 90, longitude up to 180). Ships and planes are switched off: switch them on to search them", "with the layers off too");
  assert.match(nothing("51°99'N"), /A position reads like/);
  assert.doesNotMatch(nothing("QX 1234"), /A position reads like/, "a number without a comma or degree sign: no hint");
  // Other letters than Latin ones: nothing is left of them to search by, and the line says so (not "type more").
  assert.equal(statusWords({ ...base, text: "東京", answer: null }), "Ships, planes and places are found by their names in Latin letters");
  assert.equal(statusWords({ ...base, text: "Москва", answer: null }), LATIN_HINT);
  assert.equal(statusWords({ ...base, text: "é", answer: null }), STATUS.short, "a Latin letter: type more");
  assert.equal(statusWords({ ...base, text: "·", answer: null }), STATUS.short);
  assert.doesNotMatch(nothing("zzqqx"), /Latin/);
  // Places found: the list says it all.
  assert.equal(statusWords({ ...base, text: "testhaven", answer: clean({ results: [], places: [place()], place_lists: "fake" }) }), "");
});

test("lists older than airport codes: a three-letter text says how to get them", () => {
  // REVIEWED: on such lists "LAX" found towns starting with LAX, and nothing said why.
  const base = { failed: false, looking: false, missed: false };
  const old = (key: string, more: Record<string, unknown> = {}): string => statusWords({ ...base, text: key.toLowerCase(),
    answer: clean({ q: key.toLowerCase(), key, results: [], places: [place({ group: 2 })], place_lists: "full", ...more }) });
  assert.equal(old("LAX", { places_old: true }), OLD_LISTS);
  assert.match(OLD_LISTS, /Settings > Data, Update place lists/);
  assert.equal(old("LAX"), "", "newer lists: nothing to say");
  assert.equal(old("LAXOU", { places_old: true }), "", "not a code's length");
  assert.equal(old("LA1", { places_old: true }), "");
  assert.equal(clean({ places_old: "yes" }).places_old, false);
});

test("a place found by another name says which, and is not painted as its own name", () => {
  const words = (parts: { text: string; matched: boolean }[]): string => parts.map((part) => part.text).join(" · ");
  const other = cleanPlace(place({ id: "g:1819729", name: "Hong Kong", what: "City", region: null, country: "Hong Kong",
    codes: [], match: "other", also: "Victoria" }))!;
  assert.equal(other.match, "other");
  assert.equal(words(placeFacts(other, "VICTORIA")), "City · also called Victoria");
  assert.deepEqual(placeFacts(other, "VICTORIA").filter((part) => part.matched).map((part) => part.text), ["also called Victoria"]);
  assert.ok(!placeNameMatched(other), "another name is no exact match of the row's name");
  assert.ok(placeNameMatched(cleanPlace(place())!));
  assert.ok(!placeNameMatched(cleanPlace(place({ group: 2 }))!));
  assert.ok(!placeNameMatched(cleanPlace(port())!), "a code is bold in the facts, not the name");
  // Found by the start of another name: no "also called" (the engine gives none), and never painted.
  assert.equal(words(placeFacts(cleanPlace(place({ match: "other", group: 2 }))!, "TESTH")), "Town · Test Holland, Netherlands · NLQTH");
  assert.equal(cleanPlace(place({ also: 5 }))!.also, null);
});

test("a place's words, its ping label and the action that shows it", () => {
  const words = (parts: { text: string; matched: boolean }[]): string => parts.map((part) => part.text).join(" · ");
  const town = cleanPlace(place())!;
  assert.equal(words(placeFacts(town, "TESTHAVEN")), "Town · Test Holland, Netherlands · NLQTH");
  assert.deepEqual(placeFacts(town, "TESTHAVEN").filter((part) => part.matched), [], "found by name: no code in bold");
  const coded = cleanPlace(port())!;
  assert.equal(words(placeFacts(coded, "NLQTH")), "Port · Testhaven, Netherlands · NLQTH");
  assert.deepEqual(placeFacts(coded, "NLQTH").filter((part) => part.matched).map((part) => part.text), ["NLQTH"]);
  const country = cleanPlace(place({ id: "c:FI", kind: "country", what: "Country", name: "Finland", country: "Finland",
    region: null, codes: [], bbox: [20.6, 59.8, 31.6, 70.1] }))!;
  assert.equal(words(placeFacts(country, "FINLAND")), "Country");
  assert.equal(placeWhere(country), "Shows the whole country");
  assert.equal(placeWhere(town), "");
  const sea = cleanPlace(place({ id: "n:9000301", kind: "sea", what: "Gulf", name: "Gulf of Testland", country: null,
    region: null, cc: null, codes: [], bbox: [22.5, 59.2, 30.3, 60.8], zoom: 6 }))!;
  assert.equal(placeWhere(sea), "Shows the whole sea area");
  assert.equal(placeLabel(town), "Testhaven, Netherlands");
  assert.equal(placeLabel(coded), "Port of Testhaven, Netherlands");
  assert.equal(placeLabel(country), "Finland");
  assert.equal(placeLabel(sea), "Gulf of Testland");
  assert.deepEqual(placeShowOf(town), { lat: 51.92, lon: 4.3, label: "Testhaven, Netherlands", sure: true, zoom: 11 });
  assert.deepEqual(placeShowOf(sea), { lat: 51.92, lon: 4.3, label: "Gulf of Testland", sure: true, zoom: 6,
    bbox: [22.5, 59.2, 30.3, 60.8] });
  assert.ok(!("from" in placeShowOf(town)), "no ship: the map side lets go as Show on map does");
  const position = { lat: 51.5, lon: -0.1, near: "Testhaven, Netherlands", near_km: 3 };
  assert.deepEqual(positionShowOf(position), { lat: 51.5, lon: -0.1, label: "51.50 N, 0.10 W", sure: true, zoom: POSITION_ZOOM });
  assert.equal(positionFacts(position), "Typed position · near Testhaven, Netherlands");
  assert.equal(positionFacts({ ...position, near: null }), "Typed position");
});

test("the status line with places and positions", () => {
  const base = { text: "testhaven", failed: false, looking: false, missed: false };
  assert.equal(statusWords({ ...base, answer: clean({ q: "testhaven", results: [], places: [place()] }) }), "",
    "places found: nothing to add");
  assert.equal(statusWords({ ...base, answer: clean({ q: "testhaven", results: [], places: [place()], ships: "off" }) }),
    "Ships are switched off: switch on Ships to search them");
  assert.equal(statusWords({ ...base, text: "51.5, -0.1",
    answer: clean({ q: "51.5, -0.1", results: [], ships: "off", planes: "off", position: { lat: 51.5, lon: -0.1 } }) }), "",
  "a position: nothing about ships and planes");
  assert.match(statusWords({ ...base, answer: clean({ q: "testhaven", results: [], place_lists: "none" }) }),
    /^Nothing transmitting now matches/);
});
