// Tests of the search reckoning: the normalising, the checking of answers,
// the words of a result and of the status line, the keyboard in the list, and
// when adsb.fi may be asked. Run with "npm test".
// Every ship, plane, number and name here is made up (MMSI numbers starting
// 200 belong to no country; IMO 1111117 is no ship's).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ageWords, cleanAnswer, cleanResult, factParts, isObjectId, longEnough, moveChoice, nameMatched, newRemoteBook,
  normalise, noteAsked, noteRemoteAnswer, noteRetried, positionWords, queryOf, REMOTE_KEEP_MS, STATUS, statusWords,
  titleOf, wantsBusyRetry, wantsRemote, whereWords,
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
