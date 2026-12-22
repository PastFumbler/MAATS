// Tests of World today's reckoning (docs/ARCHITECTURE.md, "World today from Wikipedia"): checking the engine's
// answer, the day words, the group headings, the chips, the markers, the states and the credit. Run with
// "npm test". Every event, place and outlet here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BUSIEST_TIP, chipLabel, chipsOf, citedWords, cleanEvent, cleanWorld, dayWords, firstDay, groupWords, marksOf,
  retryWords, tipWords, topicWords, WORLD_CREDIT, WORLD_EVENTS_AT_MOST, WORLD_GROUPS_AT_MOST, WORLD_HEAD, WORLD_LATER,
  WORLD_MARKS_AT_MOST, WORLD_NOTE, worldKey, worldWords,
} from "./worldlogic";
import type { WorldToday } from "./worldlogic";

const TODAY = "2026-12-16";
const id = (day: string, n: number): string => `wt:${day.replace(/-/g, "")}:${n.toString(16).padStart(12, "0")}`;

function event(n: number, more: Record<string, unknown> = {}, day = TODAY): Record<string, unknown> {
  return {
    id: id(day, n), text: `A made-up event number ${n}.`, cited: ["Example Wire"],
    topics: [["Testland border war", true], ["Northern campaign", false]], links: [["Testhaven", 0], ["Greece", 1]],
    places: [{ key: "GR", name: "Greece", kind: "country", how: "link", lat: 39.5, lon: 22, bbox: [19.4, 37.9, 26.5, 41.7] },
      { key: "p:g:9000005", name: "Kalimera", kind: "town", how: "link", lat: 37.95, lon: 23.64,
        bbox: [23.3, 37.7, 23.9, 38.2] }],
    pin: [37.95, 23.64, "Kalimera"], ...more,
  };
}

function answer(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    on: true, rev: 3, enabled: true, state: "live", detail: "", read: 1_796_000_000, today: TODAY, lists: "fake",
    days: [
      { day: TODAY, events: 2, groups: [{ name: "Disasters and accidents", events: [event(1), event(2, { pin: null })] }] },
      { day: "2026-12-15", events: 1, groups: [{ name: "", events: [event(3, {}, "2026-12-15")] }] },
    ],
    credit: { by: "Wikipedia's contributors", licence: "CC BY-SA 4.0" }, ...more,
  };
}

test("an answer is checked day by day, group by group and event by event", () => {
  const world = cleanWorld(answer())!;
  assert.equal(world.on, true);
  assert.equal(world.rev, 3);
  assert.equal(world.state, "live");
  assert.deepEqual(world.days.map((day) => [day.day, day.events, day.groups.map((group) => group.name)]),
    [[TODAY, 2, ["Disasters and accidents"]], ["2026-12-15", 1, [""]]]);
  const first = world.days[0]!.groups[0]!.events[0]!;
  assert.deepEqual(first.topics, [["Testland border war", true], ["Northern campaign", false]]);
  assert.deepEqual(first.links, [["Testhaven", 0], ["Greece", 1]]);
  assert.deepEqual(first.pin, [37.95, 23.64, "Kalimera"]);
  assert.equal(first.places.length, 2);
  // Off, switched off, or not an answer at all.
  assert.deepEqual(cleanWorld({ on: false, rev: 0, enabled: true, state: "off", read: null, today: TODAY, days: [] }),
    { on: false, rev: 0, enabled: true, state: "off", detail: "", read: null, today: TODAY, days: [] });
  assert.deepEqual(cleanWorld(answer({ enabled: false }))!.days, []);
  for (const junk of [null, 5, "x", [], {}, { on: "yes", today: TODAY }, { on: true, today: "16 Dec" }]) {
    assert.equal(cleanWorld(junk), null, JSON.stringify(junk));
  }
});

test("junk events, wrong types and ids are left out, and the ceilings hold", () => {
  const bad = [
    event(4, { id: "wt:20261215:000000000004" }),        // another day's id
    event(5, { id: "n:fake-press:000000000005" }), event(6, { text: "" }), event(7, { text: 5 }), "event", null,
    event(1),                                            // an id twice: the first stands
  ];
  const world = cleanWorld(answer({ days: [{ day: TODAY, groups: [{ name: "X", events: [event(1), ...bad] }] },
    { day: TODAY, groups: [] }, { day: "16-12-2026", groups: [] }] }))!;
  assert.deepEqual(world.days.map((day) => day.day), [TODAY]);
  assert.deepEqual(world.days[0]!.groups[0]!.events.map((one) => one.id), [id(TODAY, 1)]);
  const odd = cleanEvent(event(8, {
    text: "  Made-up\n<b>words</b>‮  ", cited: ["A", 5, "", "B", "C", "D", "E"],
    topics: [["One", true], ["Two", "yes"], "three", ["Four", false], ["Five", true]],
    links: [["One", 0], ["Two", -1], ["Three", 1.5], ["Four", 99]],
    places: [{ key: "GR", name: "Greece", kind: "country", how: "link", lat: 99, lon: 0, bbox: [0, 0, 1, 1] },
      { key: "javascript:x", name: "X", kind: "country", how: "link", lat: 1, lon: 1, bbox: [0, 0, 1, 1] },
      { key: "NL", name: "Netherlands", kind: "region", how: "link", lat: 1, lon: 1, bbox: [0, 0, 1, 1] },
      { key: "NL", name: "Netherlands", kind: "country", how: "names", lat: 52, lon: 5, bbox: [3, 50, 7, 54] }],
    pin: [91, 0, "Nowhere"],
  }), TODAY)!;
  assert.equal(odd.text, "Made-up bwords/b");
  assert.deepEqual(odd.cited, ["A", "B", "C", "D"]);
  // A topic that is not one ends the list: the places of those kept stay the engine's (for "<id>/topic:<n>").
  assert.deepEqual(odd.topics, [["One", true]]);
  assert.deepEqual(odd.links, [["One", 0]]);
  assert.deepEqual(odd.places.map((place) => place.key), ["NL"]);
  assert.equal(odd.pin, null);
  const groups = cleanWorld(answer({ days: [{ day: TODAY, groups: Array.from({ length: 30 }, (_, g) => ({
    name: `Group ${g}`, events: Array.from({ length: 3 }, (_, n) => event(g * 100 + n)) })) }] }))!;
  assert.equal(groups.days[0]!.groups.length, WORLD_GROUPS_AT_MOST);
  const many = cleanWorld(answer({ days: [{ day: TODAY, groups: Array.from({ length: 3 }, (_, g) => ({
    name: `Group ${g}`, events: Array.from({ length: 100 }, (_, n) => event(g * 100 + n)) })) }] }))!;
  assert.equal(many.days[0]!.events, WORLD_EVENTS_AT_MOST);
  assert.equal(many.days[0]!.groups.length, 2);
  assert.notEqual(worldKey(cleanWorld(answer())), worldKey(many));
  assert.equal(worldKey(cleanWorld(answer())), worldKey(cleanWorld(answer({ rev: 9 }))));
});

test("the days are named as a person says them, in UTC", () => {
  assert.equal(dayWords(TODAY, TODAY), "Today");
  assert.equal(dayWords("2026-12-15", TODAY), "Yesterday");
  assert.equal(dayWords("2026-12-14", TODAY), "Monday 14 December");
  assert.equal(dayWords("2026-12-31", "2027-01-02"), "Thursday 31 December");
  assert.equal(dayWords("2027-01-01", "2027-01-02"), "Yesterday");
  // Today has nothing yet: it opens on yesterday, and says so.
  const empty = cleanWorld(answer({ days: [{ day: TODAY, groups: [] },
    { day: "2026-12-15", groups: [{ name: "X", events: [event(3, {}, "2026-12-15")] }] }] }))!;
  assert.deepEqual(firstDay(empty), { day: "2026-12-15", later: true });
  assert.deepEqual(firstDay(cleanWorld(answer())!), { day: TODAY, later: false });
  assert.match(WORLD_LATER, /^Nothing yet for today: Wikipedia's page fills during the day$/);
});

test("the words of a group, an event, its chips and its marker", () => {
  const world = cleanWorld(answer())!;
  assert.equal(groupWords(world.days[0]!.groups[0]!), "Disasters and accidents (2)");
  assert.equal(groupWords(world.days[1]!.groups[0]!), "Other (1)");
  const first = world.days[0]!.groups[0]!.events[0]!;
  assert.equal(topicWords(first.topics), "Testland border war › Northern campaign");
  assert.equal(citedWords(first.cited), "Cited: Example Wire");
  assert.equal(citedWords([]), "");
  assert.deepEqual(chipsOf(first).map((place) => place.name), ["Greece", "Kalimera"]);
  assert.equal(chipLabel(first.places[1]!), "Show Kalimera on the map");
  // One marker per event with one, for the day shown; none for a country only.
  const marks = marksOf(world, TODAY);
  assert.deepEqual(marks.map((mark) => [mark.id, mark.ids, mark.lat, mark.lon, mark.name]),
    [[id(TODAY, 1), [id(TODAY, 1)], 37.95, 23.64, "Kalimera"]]);
  assert.equal(marks[0]!.tip, "A made-up event number 1.\nWikipedia, today");
  assert.deepEqual(marksOf(world, "2026-12-15").map((mark) => mark.tip), ["A made-up event number 3.\nWikipedia, yesterday"]);
  assert.deepEqual(marksOf(world, "2020-01-01"), []);
  assert.deepEqual(marksOf(null, TODAY), []);
  const long = tipWords("word ".repeat(60), "2026-12-14", TODAY);
  assert.equal(long.split("\n")[0]!.length, 140);
  assert.match(long, /…\nWikipedia, Monday 14 December$/);
  const crowd = cleanWorld(answer({ days: [{ day: TODAY, groups: [{ name: "X", events: Array.from({ length: 100 },
    (_, n) => event(n + 1, { pin: [10 + n / 10, 20, `Town ${n}`] })) }] }] }));
  assert.equal(marksOf(crowd, TODAY).length, WORLD_MARKS_AT_MOST);
  // Events at one place are one marker: it leads to every row, its tooltip says how many.
  const together = cleanWorld(answer({ days: [{ day: TODAY, groups: [
    { name: "X", events: [event(1), event(2, { pin: [52, 5, "Testhaven"] })] },
    { name: "Y", events: [event(3, { pin: [37.9501, 23.6402, "Kalimera"] })] }] }] }));
  const merged = marksOf(together, TODAY);
  assert.deepEqual(merged.map((mark) => [mark.id, mark.ids, mark.name]),
    [[id(TODAY, 1), [id(TODAY, 1), id(TODAY, 3)], "Kalimera"], [id(TODAY, 2), [id(TODAY, 2)], "Testhaven"]]);
  assert.equal(merged[0]!.tip, "2 events at Kalimera: A made-up event number 1.\nWikipedia, today");
  assert.equal(merged[1]!.tip, "A made-up event number 2.\nWikipedia, today");
  assert.ok(tipWords("word ".repeat(60), TODAY, TODAY, 3, "Kalimera").split("\n")[0]!.length <= 140);
});

test("the states and the credit say what is going on, in plain words", () => {
  const clock = (): string => "14:05";
  const shown = (more: Record<string, unknown> = {}, loaded = true, failed = false): string =>
    worldWords({ loaded, failed, answer: loaded ? cleanWorld(answer(more)) : null, clock });
  assert.equal(shown({}, false), "Fetching World today from Wikipedia");
  assert.equal(shown({}, false, true), "The engine did not answer. Trying again");
  assert.equal(shown({ enabled: false }), "World today is switched off. Switch it on in Settings > Sources");
  // When it tries again is the engine's own word (30 min, then longer); none said: "later".
  const failed = "Wikipedia: Current events: HTTP 503; trying again in 60 min";
  assert.equal(shown({ state: "error", read: null, days: [], detail: failed }),
    "Wikipedia could not be reached. Trying again in 60 min");
  assert.equal(shown({ state: "error", read: null, days: [] }), "Wikipedia could not be reached. Trying again later");
  assert.equal(shown({ state: "stale", detail: failed }),
    "Showing the copy read at 14:05. Wikipedia could not be reached just now");
  // A page the engine could not understand (Wikipedia changed its layout) is said so.
  const changed = "Wikipedia: Current events: the page's layout was not understood; trying again in 2 h";
  assert.equal(shown({ state: "stale", detail: changed }),
    "Showing the copy read at 14:05. Wikipedia's page was not understood just now");
  assert.equal(shown({ state: "error", read: null, days: [], detail: changed }),
    "Wikipedia's page was not understood. Trying again in 2 h");
  assert.equal(retryWords("x; trying again in 6 h"), "in 6 h");
  assert.equal(retryWords("x"), "later");
  assert.equal(shown({ state: "waiting", days: [] }), "Fetching World today from Wikipedia");
  assert.equal(shown(), "");
  assert.equal(WORLD_HEAD, "World today, from Wikipedia");
  assert.match(WORLD_NOTE, /grouped as Wikipedia groups them\. Wikipedia's days are UTC days\. Not counted in the busiest places\.$/);
  assert.match(WORLD_CREDIT, /^Text from Wikipedia's Current events, by Wikipedia's contributors, under CC BY-SA 4\.0\./);
  // The changes made to the text are said (CC BY-SA 4.0 asks that they be indicated).
  assert.match(WORLD_CREDIT, /Shown as written, except that very long entries are shortened \(…\) and the outlets cited are listed apart;/);
  assert.equal(BUSIEST_TIP,
    "The World briefing, the places with the most stories in the last 24 hours, and World today from Wikipedia");
  const world: WorldToday = cleanWorld(answer())!;
  assert.equal(JSON.stringify(world).includes("http"), false);
});
