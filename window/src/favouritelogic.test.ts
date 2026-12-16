// Tests of the Favourites' logic: checking the engine's answer, the words of each state, the order, the star
// and the toolbar button. Run with "npm test". Every id, name and place here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AWAY_TIP, HIDDEN_ROW_WORDS, STAR_ADD_WORDS, STAR_REMOVE_WORDS, buttonLabel, cleanFavourites, cleanStarred,
  countWords, dayWords, favName, isFavId, keptWords, rowAction, sortFavourites, starButton, stateWords, unstarWords,
} from "./favouritelogic";
import type { Fav } from "./protocol";

const NOW = 1_800_000_000;

function fav(more: Partial<Fav> = {}): Fav {
  return {
    id: "s:999000001", kind: "ship", ident: "999000001", name: "TEST SHIP ONE", added: NOW - 86400, state: "live",
    moving: true, speed_kn: 14.2, seen: NOW - 5, lat: 60.17, lon: 24.94, near: "Harjuvik", kept: 212,
    since: NOW - 2 * 86400, ...more,
  };
}

test("cleanFavourites refuses bad shapes and keeps good rows", () => {
  assert.equal(cleanFavourites(null), null);
  assert.equal(cleanFavourites({ items: "x" }), null);
  const clean = cleanFavourites({
    rev: 3, most: 200, keep_days: 365, problem: "unsaved", items: [
      fav(), fav(), { ...fav({ id: "p:000f01", kind: "plane", ident: "000f01" }) },
      { ...fav({ id: "p:~abc123", kind: "plane" }) },          // no fixed address: never a favourite
      { ...fav({ id: "s:999000002" }), state: "flying" },       // an unknown state
      { ...fav({ id: "s:999000003" }), kind: "plane" },         // a ship's id with a plane's kind
      { ...fav({ id: "s:999000004" }), lat: 120 },              // no place, not refused
      "nonsense",
    ],
  });
  assert.ok(clean);
  assert.equal(clean.problem, "unsaved");
  assert.deepEqual(clean.items.map((one) => one.id), ["s:999000001", "p:000f01", "s:999000004"]);
  assert.equal(clean.items[2]!.lat, null);
  assert.equal(clean.items[2]!.lon, null);
  assert.equal(cleanFavourites({ items: [], problem: "other" })?.problem, null);
});

test("a hidden row keeps no time and no place, whatever is sent", () => {
  const clean = cleanFavourites({ items: [{ ...fav({ id: "p:000f02", kind: "plane", ident: "000f02" }), state: "hidden" }] });
  const row = clean!.items[0]!;
  assert.deepEqual([row.lat, row.lon, row.seen, row.near, row.speed_kn, row.since, row.kept, row.moving],
    [null, null, null, null, null, null, 0, null]);
  assert.equal(stateWords(row, NOW), HIDDEN_ROW_WORDS);
  assert.equal(keptWords(row), "");
  assert.equal(rowAction(row, NOW), null);
  assert.ok(!/\d/.test(stateWords(row, NOW)));
});

test("cleanStarred and ids", () => {
  assert.deepEqual(cleanStarred(["s:999000001", "s:999000001", "p:~abc123", "p:000f01", 5, "x"]), ["s:999000001", "p:000f01"]);
  assert.deepEqual(cleanStarred("x"), []);
  assert.ok(isFavId("s:1234") && isFavId("p:00ab0f") && !isFavId("p:00AB0F") && !isFavId("p:~00ab0f"));
});

test("the status line of each state", () => {
  assert.equal(stateWords(fav(), NOW), "Live · moving at 14 kn · near Harjuvik");
  assert.equal(stateWords(fav({ speed_kn: 0.2, moving: false }), NOW), "Live · stopped · near Harjuvik");
  assert.equal(stateWords(fav({ speed_kn: null, moving: null }), NOW), "Live · near Harjuvik");
  assert.equal(stateWords(fav({ near: null }), NOW), "Live · moving at 14 kn · at 60.1700°\u00a0N, 24.9400°\u00a0E");
  assert.equal(stateWords(fav({ state: "away", seen: NOW - 3 * 3600 }), NOW),
    "Out of range · last seen 3 h 00 min ago near Harjuvik");
  assert.equal(stateWords(fav({ state: "away", seen: NOW - 120, near: null, lat: -33.9, lon: -18.4 }), NOW),
    "Out of range · last seen 2 min ago at 33.9000°\u00a0S, 18.4000°\u00a0W");
  assert.equal(stateWords(fav({ state: "off", seen: NOW - 600 }), NOW), "Ships are off · last seen 10 min ago near Harjuvik");
  assert.equal(stateWords(fav({ state: "off", kind: "plane", id: "p:000f01", seen: NOW - 600 }), NOW),
    "Planes are off · last seen 10 min ago near Harjuvik");
  assert.equal(stateWords(fav({ state: "none", seen: null, lat: null, lon: null, near: null }), NOW),
    "No position recorded yet");
  const none = fav({ state: "none", seen: null, lat: null, lon: null, near: null, kept: 0, since: null });
  assert.equal(stateWords(none, NOW, true), "No position recorded yet");
  assert.equal(stateWords(none, NOW, false), "Ships are off · no position recorded yet");
  assert.equal(stateWords({ ...none, kind: "plane", id: "p:000f01" }, NOW, false), "Planes are off · no position recorded yet");
  assert.equal(keptWords(none), "");                     // said once, by the status line
  assert.ok(AWAY_TIP.includes("round the area on screen"));
});

test("names, counts and days", () => {
  assert.equal(favName(fav({ name: null })), "MMSI 999000001");
  assert.equal(favName({ kind: "plane", ident: "000f01", name: null }), "Address 000f01");
  const since = new Date(2026, 11, 14, 12).getTime() / 1000;
  assert.equal(dayWords(since), "14 Dec");
  assert.equal(keptWords(fav({ since })), "212 positions since 14 Dec");
  assert.equal(keptWords(fav({ kept: 1, since })), "1 position since 14 Dec");
  assert.equal(keptWords(fav({ kept: 0, since: null })), "No positions kept");
  assert.equal(unstarWords(fav()), "Remove TEST SHIP ONE from Favourites; its recorded positions are deleted");
  assert.equal(unstarWords(fav({ state: "hidden" })), "Remove TEST SHIP ONE from Favourites");
  assert.equal(buttonLabel(0), "Favourites");
  assert.equal(buttonLabel(3), "Favourites (3)");
  assert.equal(countWords(3, 200), "3 of 200");
});

test("the order: live moving, live stopped, last seen newest first, none, hidden; ties by name", () => {
  const items = [
    fav({ id: "s:1", name: "HIDDEN ONE", state: "hidden" }),
    fav({ id: "s:2", name: "NOTHING YET", state: "none" }),
    fav({ id: "s:3", name: "OLD AWAY", state: "away", seen: NOW - 9000 }),
    fav({ id: "s:4", name: "NEW OFF", state: "off", seen: NOW - 100 }),
    fav({ id: "s:5", name: "STILL", moving: false }),
    fav({ id: "s:6", name: "B MOVING" }),
    fav({ id: "s:7", name: "A MOVING" }),
  ];
  assert.deepEqual(sortFavourites(items).map((one) => one.name),
    ["A MOVING", "B MOVING", "STILL", "NEW OFF", "OLD AWAY", "NOTHING YET", "HIDDEN ONE"]);
});

test("what a row does", () => {
  assert.deepEqual(rowAction(fav(), NOW), { go: { id: "s:999000001", kind: 0, lat: 60.17, lon: 24.94 } });
  assert.deepEqual(rowAction(fav({ state: "away", seen: NOW - 3 * 3600 }), NOW), {
    show: { lat: 60.17, lon: 24.94, label: "TEST SHIP ONE, last seen 3 h 00 min ago", sure: true, zoom: 8 },
  });
  assert.equal(rowAction(fav({ state: "none", lat: null, lon: null }), NOW), null);
});

test("the details panel's star", () => {
  assert.deepEqual(starButton({ starred: false, can: true, why: null }),
    { pressed: false, disabled: false, label: STAR_ADD_WORDS, said: "" });
  assert.deepEqual(starButton({ starred: true, can: true, why: null }),
    { pressed: true, disabled: false, label: STAR_REMOVE_WORDS, said: "" });
  const hidden = "Hidden at its owner's request: it cannot be a favourite";
  assert.deepEqual(starButton({ starred: false, can: false, why: hidden }),
    { pressed: false, disabled: true, label: hidden, said: hidden });
  const quiet = "Hidden at its owner's request: nothing about it is recorded. You can remove it.";
  assert.deepEqual(starButton({ starred: true, can: true, why: quiet }),
    { pressed: true, disabled: false, label: STAR_REMOVE_WORDS, said: quiet });
  assert.equal(starButton(undefined).disabled, true);
});
