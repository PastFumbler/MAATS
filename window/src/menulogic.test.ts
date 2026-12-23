// Tests of the right-click menu's rules (DESIGN.md 7; stage R1). Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import { kindWord, MENU_MOST, menuRows, menuTitle } from "./menulogic";
import type { MenuInput, MenuRow } from "./menulogic";

const PARIS = { lat: 48.8566, lon: 2.3522 };
const FRANCE = { key: "FR", cc: "FR", name: "France" };
const SHIP = { kind: "fleet", id: "s:1", name: "SILVER HARMONY", plane: false } as const;

/** A menu's input with nothing special: bare map at Paris, nothing tracked, every layer as at start. */
const input = (change: Partial<MenuInput> = {}): MenuInput => ({
  what: { kind: "ground" }, at: PARIS, country: FRANCE, lists: true, tracked: null, following: false, cardOnTop: false,
  starred: false, destination: false, newsOn: false, newsFar: false, outlinesOn: false, turned: false, ...change,
});
/** The rows as words, "-" for the line. */
const words = (rows: MenuRow[]): string[] => rows.map((row) => (row === "line" ? "-" : row.words));

test("bare map: Country card, Weather here, Copy the position, then the outlines switch in words", () => {
  assert.deepEqual(words(menuRows(input())),
    ["Country card", "Weather here", "Copy the position", "-", "Country outlines: off"]);
  assert.equal(menuTitle(input()), "France, 48.86 N 2.35 E");
  // On the sea: no Country card; the title says so.
  assert.deepEqual(words(menuRows(input({ country: null }))), ["Weather here", "Copy the position", "-", "Country outlines: off"]);
  assert.equal(menuTitle(input({ country: null })), "At sea, 48.86 N 2.35 E");
  // Without the place lists: the position alone.
  assert.equal(menuTitle(input({ country: null, lists: false })), "48.86 N 2.35 E");
  // Outlines on, the map turned: the switch says on, and North up is offered.
  assert.deepEqual(words(menuRows(input({ outlinesOn: true, turned: true }))).slice(-2), ["Country outlines: on", "North up"]);
});

test("bare map: News here only while News is on, and greyed with its reason in its words while too far out", () => {
  const near = menuRows(input({ newsOn: true }));
  assert.deepEqual(words(near).slice(0, 4), ["Country card", "Weather here", "News here", "Copy the position"]);
  const far = menuRows(input({ newsOn: true, newsFar: true }));
  const news = far.find((row) => row !== "line" && row.command === "newsHere");
  assert.ok(news && news !== "line");
  assert.equal(news.words, "News here: zoom in first");
  assert.ok(news.disabled, "the entry too far out is not marked as one that cannot run");
  // Every other entry can run.
  assert.ok(far.every((row) => row === "line" || row === news || !row.disabled));
});

test("bare map off the ball (no point): no menu at all", () => {
  assert.deepEqual(menuRows(input({ at: null })), []);
});

test("a found place (the place bar's More): its name in the title, Remove, no Country card", () => {
  const rows = menuRows(input({ found: "Testharbour, Finland", country: null }));
  assert.deepEqual(words(rows), ["Weather here", "Copy the position", "Remove", "-", "Country outlines: off"]);
  assert.equal(menuTitle(input({ found: "Testharbour, Finland" })), "Testharbour, Finland, 48.86 N 2.35 E");
});

test("a ship not tracked: Track, Add to Favourites, Copy its name, then the place's entries", () => {
  const rows = menuRows(input({ what: SHIP }));
  assert.deepEqual(words(rows), ["Track", "Add to Favourites", "Copy its name", "-", "Weather here", "Copy the position"]);
  assert.equal(menuTitle(input({ what: SHIP })), "Ship: SILVER HARMONY");
  assert.equal(menuTitle(input({ what: { ...SHIP, plane: true } })), "Plane: SILVER HARMONY");
  assert.deepEqual(words(menuRows(input({ what: SHIP, starred: true }))).slice(0, 2), ["Track", "Remove from Favourites"]);
});

test("the tracked ship: Center only while not following, Show its card only under another card, its destination when shown", () => {
  const followed = menuRows(input({ what: SHIP, tracked: SHIP.id, following: true }));
  assert.deepEqual(words(followed), ["Stop tracking", "Add to Favourites", "Copy its name", "-", "Weather here", "Copy the position"]);
  const free = menuRows(input({ what: SHIP, tracked: SHIP.id, following: false, cardOnTop: true, destination: true, starred: true }));
  assert.deepEqual(words(free), ["Center", "Stop tracking", "Show its card", "Remove from Favourites", "Show its destination",
    "Copy its name", "-", "Weather here", "Copy the position"]);
  // Another ship tracked: this one's menu is the menu of one not tracked.
  assert.equal(words(menuRows(input({ what: SHIP, tracked: "s:2" })))[0], "Track");
});

test("anything else drawn on the map: its kind as the title, Open its card, then the place's entries", () => {
  const camera = input({ what: { kind: "thing", layerId: "cameras" } });
  assert.deepEqual(words(menuRows(camera)), ["Open its card", "-", "Weather here", "Copy the position"]);
  assert.equal(menuTitle(camera), "Camera", "a camera whose name is not known yet");
  assert.deepEqual(words(menuRows(input({ what: { kind: "thing", layerId: "cameras" }, at: null }))), ["Open its card"]);
});

test("the kind words", () => {
  assert.equal(kindWord("cameras"), "Camera");
  assert.equal(kindWord("news-dots"), "News story");
  assert.equal(kindWord("news-halo"), "News story");
  assert.equal(kindWord("news-sink-discs"), "Sinking ship");
  assert.equal(kindWord("hazard-halo"), "Hazard");
  assert.equal(kindWord("races-flags"), "Race");
  assert.equal(kindWord("infra-halo", "port"), "Port");
  assert.equal(kindWord("infra-halo", "airport"), "Airport");
  assert.equal(kindWord("infra-halo"), "Port or airport");
  assert.equal(kindWord("space-fires"), "Fire hot spot");
  assert.equal(kindWord("space-ash-marks"), "Ash warning");
  assert.equal(kindWord("world-marks"), "World today");
  assert.equal(kindWord("something-new"), "On the map");
});

test("never more than nine entries, and never a line at either end", () => {
  const cases = [
    input(), input({ newsOn: true, turned: true, outlinesOn: true }), input({ what: SHIP }),
    input({ what: SHIP, tracked: SHIP.id, cardOnTop: true, destination: true }), input({ what: SHIP, at: null }),
    input({ what: { kind: "thing", layerId: "hazard-halo" } }),
  ];
  for (const one of cases) {
    const rows = menuRows(one);
    assert.ok(rows.filter((row) => row !== "line").length <= MENU_MOST, JSON.stringify(words(rows)));
    assert.notEqual(rows[0], "line");
    assert.notEqual(rows[rows.length - 1], "line");
  }
  // A ship with no point: no line and no place's entries.
  assert.deepEqual(words(menuRows(input({ what: SHIP, at: null }))), ["Track", "Add to Favourites", "Copy its name"]);
});

test("a thing's title names it, cut at about 40 characters; a news circle offers Open the story", () => {
  const camera = input({ what: { kind: "thing", layerId: "cameras", name: "Harbour mouth" } });
  assert.equal(menuTitle(camera), "Camera: Harbour mouth");
  assert.equal(menuTitle(input({ what: { kind: "thing", layerId: "infra-halo", sort: "port", name: "Testport" } })), "Port: Testport");
  const story = input({
    what: { kind: "thing", layerId: "news-dots", name: "A very long made-up headline about a harbour that goes on and on" },
  });
  const title = menuTitle(story);
  assert.ok(title.startsWith("News story: A very long made-up headline"), title);
  assert.ok(title.endsWith("...") && title.length <= "News story: ".length + 40, title);
  assert.deepEqual(words(menuRows(story)), ["Open the story", "-", "Weather here", "Copy the position"]);
  assert.deepEqual(words(menuRows(input({ what: { kind: "thing", layerId: "news-sink-discs" } })))[0], "Open the story");
  assert.deepEqual(words(menuRows(camera))[0], "Open its card");
});
