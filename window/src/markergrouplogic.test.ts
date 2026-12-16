// Tests of the hazard and news group rules. Run with "npm test". Every title is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { badgeText, ringLabels, worldPoint } from "./camgrouplogic";
import {
  groupMarkers, hazardWhat, markerEntry, markerFirst, markerGroupPulse, markerGroupWords, markerKey, markerMoreWords,
  markerWords, newsWhat, sameMarkerGroups, SINKING_WHAT,
} from "./markergrouplogic";
import type { MarkerItem, MarkerKind } from "./markergrouplogic";

const ZOOM = 7;
/** A made-up place in the Caribbean. */
const PLACE = { lat: 18.2, lon: -66.4 };

/** A made-up marker `dx`, `dy` pixels (at ZOOM) from PLACE. */
function item(kind: MarkerKind, id: string, dx: number, dy: number, severity: 1 | 2 | 3 = 1,
  more: Partial<MarkerItem> = {}): MarkerItem {
  const [x0, y0] = worldPoint(PLACE.lat, PLACE.lon, ZOOM);
  const size = 512 * 2 ** ZOOM;
  const lon = ((x0 + dx) / size) * 360 - 180;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y0 + dy)) / size));
  return {
    key: markerKey(kind, id), id, kind, lat, lon, severity, symbol: kind === "hazard" ? "earthquake" : kind === "sinking" ? "sinking" : "earthquake",
    title: `Made-up ${kind} ${id}`, what: kind, place: null, ids: [id], unread: true, order: 0, ...more,
  };
}

const flat = (zoom = ZOOM) => (one: MarkerItem) => worldPoint(one.lat, one.lon, zoom);
const gathered = (items: MarkerItem[], zoom = ZOOM) =>
  groupMarkers(items, flat(zoom), 24, 512 * 2 ** zoom).map((group) => group.items.map((one) => one.key));

test("a hazard and the news of it on one spot are one group, the most severe drawn", () => {
  const quake = item("hazard", "h1", 0, 0, 2);
  const news = item("news", "n1", 1, 1, 3, { ids: ["n1", "n2"] });
  const groups = groupMarkers([quake, news], flat(), 24, 512 * 2 ** ZOOM);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.head.key, "news|n1");
  assert.deepEqual(groups[0]!.items.map((one) => one.key), ["news|n1", "hazard|h1"]);
  // Every item of the circle counts.
  assert.equal(groups[0]!.count, 3);
});

test("at equal severity a hazard leads, then a sinking ship, then a news circle; then each layer's order", () => {
  const items = [item("news", "n1", 0, 0, 2), item("sinking", "s1", 2, 0, 2), item("hazard", "h2", 0, 2, 2, { order: 1 }),
    item("hazard", "h1", 3, 3, 2, { order: 0 })];
  assert.deepEqual([...items].sort(markerFirst).map((one) => one.key), ["hazard|h1", "hazard|h2", "sinking|s1", "news|n1"]);
  assert.deepEqual(gathered(items), [["hazard|h1", "hazard|h2", "sinking|s1", "news|n1"]]);
});

test("markers 25 px apart stand alone; 15 and 20 px away they join", () => {
  assert.deepEqual(gathered([item("hazard", "a", 0, 0), item("news", "b", 25, 0)]), [["hazard|a"], ["news|b"]]);
  assert.deepEqual(gathered([item("hazard", "a", 0, 0, 3), item("hazard", "b", 15, 0), item("news", "c", 0, 20)]),
    [["hazard|a", "hazard|b", "news|c"]]);
});

test("zooming in splits a group", () => {
  const items = [item("hazard", "a", 0, 0, 3), item("news", "b", 12, 0), item("news", "c", 0, 15)];
  assert.equal(gathered(items).length, 1);
  assert.equal(gathered(items, ZOOM + 2).length, 3);
});

test("the same markers make the same groups whatever order they come in; anything of them made anew tells they changed", () => {
  const items = Array.from({ length: 40 }, (_, i) => item(i % 3 === 0 ? "hazard" : "news", `m${i}`, (i % 8) * 9, Math.floor(i / 8) * 11,
    ((i % 3) + 1) as 1 | 2 | 3, { order: i }));
  const once = groupMarkers(items, flat(), 24);
  assert.ok(sameMarkerGroups(groupMarkers([...items].reverse(), flat(), 24), once));
  const read = items.map((one, i) => (i === 5 ? { ...one, unread: false } : one));
  assert.ok(!sameMarkerGroups(groupMarkers(read, flat(), 24), once));
  // A circle whose items changed but not their number, and a title put right, are changes too.
  const others = items.map((one, i) => (i === 7 ? { ...one, ids: [one.id, "made-up-other"] } : one));
  const twice = groupMarkers(others, flat(), 24);
  const mates = items.map((one, i) => (i === 7 ? { ...one, ids: [one.id, "made-up-third"] } : one));
  assert.ok(!sameMarkerGroups(groupMarkers(mates, flat(), 24), twice));
  const retitled = items.map((one, i) => (i === 3 ? { ...one, title: "M 7.0 made-up earthquake" } : one));
  assert.ok(!sameMarkerGroups(groupMarkers(retitled, flat(), 24), once));
  // A marker that moved to another group.
  assert.ok(!sameMarkerGroups(groupMarkers(items, flat(ZOOM + 3), 24), once));
});

test("a group pulses for its unread sinking marker first, else its most serious unread circle; never for hazards alone", () => {
  const quake = item("hazard", "h1", 0, 0, 3);
  const read = item("news", "n1", 1, 0, 3, { unread: false });
  const minor = item("news", "n2", 0, 1, 1);
  const serious = item("news", "n3", 1, 1, 2);
  const pulse = (items: MarkerItem[]) => markerGroupPulse(groupMarkers(items, flat(), 24)[0]!)?.key ?? null;
  assert.equal(pulse([quake, item("hazard", "h2", 1, 1, 2, { unread: false })]), null);
  assert.equal(pulse([quake, read]), null);
  assert.equal(pulse([quake, read, minor, serious]), "news|n3");
  assert.equal(pulse([quake, minor, item("sinking", "s1", 2, 0, 1)]), "sinking|s1");
  assert.equal(pulse([quake, minor, item("sinking", "s1", 2, 0, 1, { unread: false })]), "news|n2");
});

test("the badge says 99+ beyond 99", () => {
  const many = Array.from({ length: 120 }, (_, i) => item("news", `n${i}`, i % 5, Math.floor(i / 30)));
  const [group] = groupMarkers(many, flat(), 24);
  assert.equal(group!.count, 120);
  assert.equal(badgeText(group!.count), "99+");
});

test("the ring's words: the titles shortened, two alike told apart", () => {
  assert.deepEqual(ringLabels([{ name: "Earthquake of magnitude 6.4 east of Honshu", kind: "x" }, { name: "Flood", kind: "x" },
    { name: "Flood", kind: "x" }]), ["Earthquake of…", "Flood", "Flood 2"]);
});

test("each button's words say what it is, how serious, where, and how many items it holds", () => {
  const quake = item("hazard", "h1", 0, 0, 3, { title: "M 6.9 earthquake", what: hazardWhat("earthquake", 3), place: "Off a made-up coast" });
  assert.equal(markerWords(markerEntry(quake)), "M 6.9 earthquake. Earthquake, severe, Off a made-up coast");
  const news = item("news", "n1", 0, 0, 2, { title: "Port closed by the storm", what: newsWhat("storm", "hurricane", "alert", 2), ids: ["n1", "n2", "n3"] });
  assert.equal(markerWords(markerEntry(news)), "Port closed by the storm. Hurricane. Official alert, warning, 3 items here");
  assert.deepEqual(markerEntry(news).mates, ["n2", "n3"]);
  assert.equal(newsWhat("other", null, "press", 1), "Press headline, notice");
  const sinking = item("sinking", "s1", 0, 0, 2, { title: "Made-up tug sinks", what: SINKING_WHAT });
  assert.equal(markerWords(markerEntry(sinking)), "Made-up tug sinks. Sinking ship");
  // A disease outbreak says its agency's own level, never a severity; its colour step goes along to its button.
  assert.equal(hazardWhat("outbreak", 1, "CDC level 3"), "Disease outbreak, CDC level 3");
  assert.equal(hazardWhat("outbreak", 1), "Disease outbreak");
  const outbreak = item("hazard", "h:cdc-notices:x.CU", 0, 0, 1,
    { title: "Example fever in Cuba", what: hazardWhat("outbreak", 1, "CDC level 2"), place: "Cuba", tone: 2 });
  assert.equal(markerWords(markerEntry(outbreak)), "Example fever in Cuba. Disease outbreak, CDC level 2, Cuba");
  assert.equal(markerEntry(outbreak).tone, 2);
  assert.equal(markerEntry(quake).tone, undefined);
});

test("a group's words name what it holds", () => {
  assert.equal(markerGroupWords(4, ["hazard", "news"]), "4 hazards and news items close together: choose one");
  assert.equal(markerGroupWords(3, ["hazard", "hazard"]), "3 hazards close together: choose one");
  assert.equal(markerGroupWords(2, ["news", "sinking"]), "2 news items close together: choose one");
  assert.equal(markerMoreWords(5, ["news"]), "5 more news items here");
  assert.equal(markerMoreWords(1, ["hazard"]), "1 more hazard here");
});

test("850 markers, many on one spot, are gathered in a few milliseconds", () => {
  const items: MarkerItem[] = [];
  for (let i = 0; i < 850; i++) {
    const stacked = i % 4 === 0;
    items.push(item(i < 600 ? "hazard" : i < 800 ? "news" : "sinking", `m${i}`, stacked ? 0 : (i * 37) % 1600,
      stacked ? 0 : (i * 53) % 900, ((i % 3) + 1) as 1 | 2 | 3, { order: i }));
  }
  groupMarkers(items, flat(), 24, 512 * 2 ** ZOOM);
  const started = performance.now();
  for (let i = 0; i < 5; i++) groupMarkers(items, flat(), 24, 512 * 2 ** ZOOM);
  const each = (performance.now() - started) / 5;
  assert.ok(each < 15, `gathering took ${each.toFixed(1)} ms`);
  const groups = groupMarkers(items, flat(), 24, 512 * 2 ** ZOOM);
  assert.equal(groups.reduce((sum, group) => sum + group.count, 0), 850);
  assert.ok(groups.some((group) => group.count >= 200));
});
