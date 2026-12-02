// Tests of the news reckoning: the tabs of the panel, the circles, the list,
// and the checking of what arrives. Run with "npm test".
// Every headline, publisher and address here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanItem, cleanOil, cleanPins, cleanRow, cleanRows, countTags, creditedNews, dayWords, DOCK_AT_START, dockEscape,
  dockStep, dockView, filterRows, isHttps, isNewsId, kindWords, matesOf, newsAge, oilWords, PING_PERIOD_MS, pingAt,
  PINS_AT_MOST, placeWords, RINGS_AT_MOST, spotsKey, spotsOfPins, summariseNews, tagButtons, TOP_AT_MOST, topRows,
} from "./newslogic";
import type { Dock, DockEvent } from "./newslogic";
import {
  areaName, cleanSinkings, sinkKey, sinkPingAt, SINK_PERIOD_MS, sinkSpotsOf, TOP_SINKINGS_AT_MOST,
} from "./newslogic";
import { NEWS_TAGS } from "./protocol";
import type { NewsPin, NewsSink, SourceStatus } from "./protocol";

const id = (n: number, source = "fake-press"): string => `n:${source}:${n.toString(16).padStart(12, "0")}`;

function row(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: id(1), kind: "press", title: "Dock workers walk out at the Port of Example", source: "Example Shipping Daily",
    source_id: "fake-press", also: [], published: 1764600000, data_date: null, tags: ["strike", "port"], severity: 1,
    lat: 51.95, lon: 4.14, place: "Port of Example", located: "headline", ping: true, link_site: "news.example.com",
    ...more,
  };
}

function after(dock: Dock, ...events: DockEvent[]): Dock {
  return events.reduce(dockStep, dock);
}

// ---------------------------------------------------------------- words

test("ages are written as minutes, hours and days", () => {
  assert.equal(newsAge(0), "now");
  assert.equal(newsAge(59), "now");
  assert.equal(newsAge(12 * 60), "12 min");
  assert.equal(newsAge(90 * 60), "1 h");
  assert.equal(newsAge(3 * 3600), "3 h");
  assert.equal(newsAge(30 * 3600), "1 day");
  assert.equal(newsAge(2 * 86400 + 5), "2 days");
  assert.equal(newsAge(-40), "now", "a clock a little ahead must not show a negative age");
  assert.equal(newsAge(NaN), "now");
});

test("dates are written out, and nonsense is left as it is", () => {
  assert.equal(dayWords("2026-11-24"), "24 Nov");
  assert.equal(dayWords("2026-01-03", true), "3 Jan 2026");
  assert.equal(dayWords("yesterday"), "yesterday");
  assert.equal(dayWords("2026-13-01"), "2026-13-01");
});

test("the oil line always carries its date, and says which way the price went", () => {
  const oil = { brent: 80.25, previous: 79.9, date: "2026-11-24", credit: "Test oil price", link: null };
  assert.deepEqual(oilWords(oil), { line: "Brent 80.25 USD a barrel, 24 Nov", change: "up 0.35", direction: "up" });
  assert.deepEqual(oilWords({ ...oil, previous: 81 }).change, "down 0.75");
  assert.deepEqual(oilWords({ ...oil, previous: 80.25 }).change, "unchanged");
  assert.deepEqual(oilWords({ ...oil, previous: null }), { line: "Brent 80.25 USD a barrel, 24 Nov", change: "", direction: "" });
  assert.equal(oilWords({ ...oil, brent: 80 }).line, "Brent 80.00 USD a barrel, 24 Nov");
});

test("how an item was placed is said in the contract's words", () => {
  const base = { source: "Test alerts", lat: 1, lon: 2 };
  assert.equal(placeWords({ ...base, located: "headline", place: "Port of Example" }),
    "Place named in the headline: Port of Example");
  assert.equal(placeWords({ ...base, located: "fixed", place: "Example Canal" }), "Position of the Example Canal");
  assert.equal(placeWords({ ...base, located: "source", place: null }), "Position given by Test alerts");
  assert.equal(placeWords({ ...base, located: "source", place: "Example Sea" }), "Position given by Test alerts: Example Sea");
  assert.equal(placeWords({ ...base, lat: null, lon: null, located: null, place: null }), "");
});

// ---------------------------------------------------------------- checking what arrives

test("ids and addresses are checked", () => {
  assert.ok(isNewsId("n:gdacs:3f9a1c0b7d2e"));
  assert.ok(isNewsId("n:press-example-daily:0000000000a1"));
  for (const bad of ["", "n:gdacs:3f9a", "x:gdacs:3f9a1c0b7d2e", "n:GDACS:3f9a1c0b7d2e", 'n:a:0000000000a1"]', null, 7]) {
    assert.ok(!isNewsId(bad), String(bad));
  }
  assert.ok(isHttps("https://www.example.org/about"));
  for (const bad of ["http://www.example.org/", "javascript:alert(1)", "https://", "//example.org", "https://a b.example/",
    " https://example.org/", "data:text/html,x", null, undefined]) {
    assert.ok(!isHttps(bad), String(bad));
  }
});

test("a row is taken only in the shape the page relies on", () => {
  const clean = cleanRow(row());
  assert.ok(clean);
  assert.deepEqual(clean.tags, ["strike", "port"]);
  assert.equal(clean.ping, true);
  // Not rows at all.
  for (const bad of [null, "row", 4, {}, row({ id: "n:x" }), row({ kind: "advert" }), row({ title: "" }), row({ title: 5 })]) {
    assert.equal(cleanRow(bad), null);
  }
  // Tags: only the known ones, in the fixed order, never none.
  assert.deepEqual(cleanRow(row({ tags: ["port", "nonsense", "strike"] }))!.tags, ["strike", "port"]);
  assert.deepEqual(cleanRow(row({ tags: [] }))!.tags, ["other"]);
  assert.deepEqual(cleanRow(row({ tags: "strike" }))!.tags, ["other"]);
  // A circle needs a position and a severity.
  assert.equal(cleanRow(row({ lat: null }))!.ping, false);
  assert.equal(cleanRow(row({ lat: null }))!.lon, null, "half a position is no position");
  assert.equal(cleanRow(row({ lat: null }))!.located, null);
  assert.equal(cleanRow(row({ severity: 0 }))!.ping, false);
  assert.equal(cleanRow(row({ lat: 95 }))!.lat, null);
  assert.equal(cleanRow(row({ severity: 9 }))!.severity, 3);
  assert.equal(cleanRow(row({ severity: "high" }))!.severity, 0);
  // The site is a host name or nothing: never an address.
  assert.equal(cleanRow(row({ link_site: "https://news.example.com/a" }))!.link_site, null);
  assert.equal(cleanRow(row({ link_site: "news.example.com" }))!.link_site, "news.example.com");
  // A title is one line of plain words, however it arrives.
  assert.equal(cleanRow(row({ title: "  Two\nlines\t here " }))!.title, "Two lines here");
  assert.equal(cleanRow(row({ title: "x".repeat(900) }))!.title.length, 300);
  assert.deepEqual(cleanRow(row({ also: ["Example Freight Wire", 3, ""] }))!.also, ["Example Freight Wire"]);
  assert.equal(cleanRow(row({ data_date: "soon" }))!.data_date, null);
});

test("a list keeps what is a row and at most 300 of them", () => {
  assert.deepEqual(cleanRows("nothing"), []);
  assert.equal(cleanRows([row(), null, row({ id: "bad" }), row({ id: id(2) })]).length, 2);
  assert.equal(cleanRows(Array.from({ length: 400 }, (_, n) => row({ id: id(n) }))).length, 300);
});

test("a press story never has a text, whatever was sent", () => {
  const press = cleanItem({ ...row(), text: "The whole article, which MAATS must not show.", credit: "Example Shipping Daily",
    credit_link: "https://news.example.com/" });
  assert.ok(press);
  assert.equal(press.text, null);
  assert.equal(press.credit_link, "https://news.example.com/");
  const alert = cleanItem({ ...row({ kind: "alert" }), text: "First line.\r\n\r\nSecond line.", credit: "Test alerts",
    credit_link: "http://alerts.example.org/" });
  assert.ok(alert);
  assert.equal(alert.text, "First line.\n\nSecond line.");
  assert.equal(alert.credit_link, null, "a plain http address is not made a link");
  assert.equal(cleanItem({ ...row({ kind: "alert" }), credit_link: "javascript:alert(1)" })!.credit_link, null);
  assert.equal(cleanItem({ ...row({ kind: "alert" }) })!.credit, "Example Shipping Daily", "no credit: the source is named");
  assert.equal(cleanItem({ ...row({ kind: "alert" }), text: "y".repeat(9000) })!.text!.length, 4000);
  assert.equal(cleanItem(null), null);
});

test("pins are checked, and one item is one pin", () => {
  const pins = cleanPins([
    [id(1), 51.95, 4.14, 1, "press", "Dock workers walk out"],
    [id(1), 51.95, 4.14, 1, "press", "the same item again"],
    [id(2), 200, 4, 2, "alert", "no such latitude"],
    [id(3), 1, 2, 2, "advert", "no such kind"],
    ["bad id", 1, 2, 2, "alert", "x"],
    [id(4), 1, 2, 7, "alert", "t".repeat(500)],
    [id(5), 1, 2, 0, "chokepoint", ""],
    "not a pin",
  ]);
  assert.deepEqual(pins.map((pin) => pin[0]), [id(1), id(4), id(5)]);
  assert.equal(pins[1]![3], 3);
  assert.equal(pins[1]![5].length, 120);
  assert.equal(pins[2]![3], 1, "a pin always has a severity to take its colour from");
  assert.equal(pins[2]![5], "News");
  assert.deepEqual(cleanPins(null), []);
  const many = Array.from({ length: 260 }, (_, n) => [id(n), 0, n / 2, 1, "alert", "x"]);
  assert.equal(cleanPins(many).length, PINS_AT_MOST);
});

test("the oil price is a figure with a date, or nothing", () => {
  const oil = { brent: 80.25, previous: 79.9, date: "2026-11-24", credit: "Test oil price", link: "https://prices.example.org/brent" };
  assert.deepEqual(cleanOil(oil), oil);
  assert.equal(cleanOil({ ...oil, link: "http://prices.example.org/" })!.link, null);
  assert.equal(cleanOil({ ...oil, previous: "79.9" })!.previous, null);
  for (const bad of [null, {}, { ...oil, brent: "80" }, { ...oil, brent: -1 }, { ...oil, date: "24 Nov" }]) {
    assert.equal(cleanOil(bad), null);
  }
});

// ---------------------------------------------------------------- the list

test("the filter buttons are the topics that have items, in the fixed order", () => {
  const tags = [["strike", "Strike", 1], ["closure", "Closure", 0], ["port", "Port", 2], ["made-up", "Made up", 5],
    ["other", "<b>Other</b>", 3]];
  // Labels are the window's own: what the engine calls a topic is never shown.
  assert.deepEqual(tagButtons(tags), [["strike", "Strike", 1], ["port", "Port", 2], ["other", "Other", 3]]);
  assert.deepEqual(tagButtons(null), []);
});

test("the list is filtered by topic and by what is on the map", () => {
  const rows = cleanRows([
    row({ id: id(1), tags: ["strike", "port"], ping: true }),
    row({ id: id(2), tags: ["trade"], ping: false, severity: 0, lat: null, lon: null }),
    row({ id: id(3), tags: ["port"], ping: false, severity: 0 }),
  ]);
  assert.deepEqual(filterRows(rows, "", false).map((one) => one.id), [id(1), id(2), id(3)]);
  assert.deepEqual(filterRows(rows, "port", false).map((one) => one.id), [id(1), id(3)]);
  assert.deepEqual(filterRows(rows, "", true).map((one) => one.id), [id(1)]);
  assert.deepEqual(filterRows(rows, "trade", true), []);
  assert.deepEqual(countTags(rows).filter(([, , n]) => n > 0).map(([tag, , n]) => [tag, n]),
    [["strike", 1], ["port", 2], ["trade", 1]]);
});

// ---------------------------------------------------------------- circles

test("pins close together on screen are one circle: the most severe, then the newest", () => {
  // Newest first, as the engine sends them. The first three lie within a few kilometres.
  const pins: NewsPin[] = [
    [id(1), 1.20, 103.85, 1, "press", "newest, a notice"],
    [id(2), 1.21, 103.86, 3, "alert", "older, severe"],
    [id(3), 1.22, 103.84, 3, "alert", "oldest, severe"],
    [id(4), 30.46, 32.35, 2, "chokepoint", "far away"],
  ];
  const world = spotsOfPins(pins, 2);
  assert.deepEqual(world.map((spot) => spot.id), [id(2), id(4)]);
  assert.deepEqual(world[0]!.ids, [id(2), id(3), id(1)], "the chosen one first, then by severity and age");
  assert.equal(world[0]!.severity, 3);
  assert.equal(world[0]!.title, "older, severe");
  assert.equal(world[0]!.lat, 1.21, "the circle stands on the chosen item's own position");
  // Zoomed in far enough they come apart.
  const close = spotsOfPins(pins, 14);
  assert.equal(close.length, 4);
  assert.deepEqual(close.map((spot) => spot.id), [id(2), id(3), id(4), id(1)], "most severe first, then newest");
  // A wider radius gathers more.
  assert.equal(spotsOfPins(pins, 14, 5_000_000).length, 1);
});

test("two places either side of the 180 degree line are neighbours", () => {
  const pins: NewsPin[] = [[id(1), 10, 179.99, 1, "alert", "east"], [id(2), 10, -179.99, 2, "alert", "west"]];
  assert.equal(spotsOfPins(pins, 3).length, 1);
  assert.equal(spotsOfPins(pins, 3)[0]!.id, id(2));
  assert.equal(spotsOfPins([pins[0]!, [id(2), 10, 0, 2, "alert", "far"]], 3).length, 2);
});

test("the key of the circles changes only when the circles do", () => {
  const pins: NewsPin[] = [[id(1), 1, 2, 1, "alert", "a"], [id(2), 40, 50, 2, "alert", "b"]];
  assert.equal(spotsKey(spotsOfPins(pins, 5)), spotsKey(spotsOfPins(pins, 5.4)));
  assert.notEqual(spotsKey(spotsOfPins(pins, 5)), spotsKey(spotsOfPins(pins.slice(1), 5)));
  assert.ok(RINGS_AT_MOST === 20);
});

test("the ring grows out of the dot and fades, once every 2.4 seconds, then rests", () => {
  assert.equal(PING_PERIOD_MS, 2400);
  assert.deepEqual(pingAt(0), { grow: 0, alpha: 1 });
  let last = pingAt(0);
  for (let t = 50; t <= 1700; t += 50) {
    const now = pingAt(t);
    assert.ok(now.grow > last.grow && now.alpha < last.alpha, `at ${t} ms`);
    assert.ok(now.grow >= 0 && now.grow <= 1 && now.alpha >= 0 && now.alpha <= 1);
    last = now;
  }
  // The last part of the period nothing is to be seen: the circle is calm.
  for (const t of [1800, 2000, 2399]) assert.deepEqual(pingAt(t), { grow: 1, alpha: 0 });
  assert.deepEqual(pingAt(2400), pingAt(0));
  assert.deepEqual(pingAt(2400 * 7 + 600), pingAt(600));
  assert.deepEqual(pingAt(-1800), pingAt(600));
});

// ---------------------------------------------------------------- the two tabs

const TRACKING: Dock = { ...DOCK_AT_START, hasDetails: true };

test("with the layer off there are no tabs and the panel is what it always was", () => {
  assert.deepEqual(dockView(DOCK_AT_START),
    { panelHidden: true, tabsShown: false, tab: "details", handleShown: false, emptyShown: false });
  assert.deepEqual(dockView(TRACKING),
    { panelHidden: false, tabsShown: false, tab: "details", handleShown: false, emptyShown: false });
  // Nothing of the news can open the panel while the layer is off.
  for (const event of [{ type: "tab", tab: "news" }, { type: "item", id: id(1) }] as DockEvent[]) {
    assert.deepEqual(dockView(after(DOCK_AT_START, event)), dockView(DOCK_AT_START));
  }
  assert.equal(dockEscape(DOCK_AT_START), null);
  assert.equal(dockEscape(TRACKING), null, "Esc stops the tracking, as before");
});

test("rule 4: switching the layer on opens the News tab only when it takes nothing's place", () => {
  const alone = after(DOCK_AT_START, { type: "layer", on: true });
  assert.deepEqual(dockView(alone), { panelHidden: false, tabsShown: true, tab: "news", handleShown: false, emptyShown: false });
  const tracking = after(TRACKING, { type: "layer", on: true });
  assert.deepEqual(dockView(tracking), { panelHidden: false, tabsShown: true, tab: "details", handleShown: false, emptyShown: false });
  // Told twice (every status message says it again): nothing changes.
  assert.equal(dockStep(alone, { type: "layer", on: true }), alone);
});

test("rule 1: choosing a ship, a plane or a camera always brings Details to the front", () => {
  const reading = after(DOCK_AT_START, { type: "layer", on: true }, { type: "item", id: id(1) });
  const chosen = after(reading, { type: "details", has: true }, { type: "chosen" });
  assert.equal(dockView(chosen).tab, "details");
  // The item that was being read is still there under the News tab.
  assert.equal(chosen.item, id(1));
  assert.equal(dockView(after(chosen, { type: "tab", tab: "news" })).tab, "news");
  // In whichever order the two are heard.
  assert.equal(dockView(after(reading, { type: "chosen" }, { type: "details", has: true })).tab, "details");
});

test("rule 2: choosing a news item brings News to the front and leaves the tracking alone", () => {
  const tracking = after(TRACKING, { type: "layer", on: true });
  const reading = after(tracking, { type: "item", id: id(1) });
  assert.equal(dockView(reading).tab, "news");
  assert.equal(reading.hasDetails, true);
  assert.equal(reading.item, id(1));
  assert.equal(dockView(after(reading, { type: "tab", tab: "details" })).tab, "details");
});

test("rule 5: Esc acts on the tab in front, and on News it never stops the tracking", () => {
  const reading = after(TRACKING, { type: "layer", on: true }, { type: "item", id: id(1) });
  // From the item back to the list.
  const list = dockEscape(reading);
  assert.ok(list);
  assert.deepEqual([list.item, dockView(list).tab, list.hasDetails], [null, "news", true]);
  // From the list the news side closes: Details is in front, still tracking.
  const closed = dockEscape(list);
  assert.ok(closed);
  assert.deepEqual(dockView(closed), { panelHidden: false, tabsShown: true, tab: "details", handleShown: false, emptyShown: false });
  assert.equal(closed.hasDetails, true);
  // Now Esc is not the news's: it does what it always did.
  assert.equal(dockEscape(closed), null);
  // On the Details tab with the news side open too, Esc is not the news's either.
  assert.equal(dockEscape(after(reading, { type: "tab", tab: "details" })), null);

  // With nothing tracked, closing the news side hides the panel and leaves the handle.
  const alone = after(DOCK_AT_START, { type: "layer", on: true });
  const away = dockEscape(alone);
  assert.ok(away);
  assert.deepEqual(dockView(away), { panelHidden: true, tabsShown: true, tab: "details", handleShown: true, emptyShown: false });
  // The handle brings the news back.
  assert.equal(dockView(after(away, { type: "tab", tab: "news" })).tab, "news");
});

test("the Details tab with nothing on it says so, and Esc puts the panel away", () => {
  const alone = after(DOCK_AT_START, { type: "layer", on: true }, { type: "tab", tab: "details" });
  assert.deepEqual(dockView(alone), { panelHidden: false, tabsShown: true, tab: "details", handleShown: false, emptyShown: true });
  const away = dockEscape(alone);
  assert.ok(away);
  assert.equal(dockView(away).panelHidden, true);
});

test("when the tracking ends, the open news side comes to the front; a closed one lets the panel go", () => {
  const both = after(TRACKING, { type: "layer", on: true }, { type: "tab", tab: "news" }, { type: "tab", tab: "details" });
  assert.equal(dockView(after(both, { type: "details", has: false })).tab, "news");
  const detailsOnly = after(TRACKING, { type: "layer", on: true });
  assert.deepEqual(dockView(after(detailsOnly, { type: "details", has: false })),
    { panelHidden: true, tabsShown: true, tab: "details", handleShown: true, emptyShown: false });
});

test("rule 6: the layer going off takes the tabs, the handle and the item away, and nothing else", () => {
  const reading = after(TRACKING, { type: "layer", on: true }, { type: "item", id: id(1) });
  const off = after(reading, { type: "layer", on: false });
  assert.deepEqual(off, TRACKING);
  const alone = after(DOCK_AT_START, { type: "layer", on: true }, { type: "item", id: id(1) }, { type: "layer", on: false });
  assert.deepEqual(alone, DOCK_AT_START);
  // On again: the list, not the item that was open before.
  assert.equal(after(alone, { type: "layer", on: true }).item, null);
});

test("closing the news side with its button", () => {
  const reading = after(DOCK_AT_START, { type: "layer", on: true }, { type: "item", id: id(1) });
  const closed = after(reading, { type: "close" });
  assert.deepEqual([closed.item, closed.newsOpen, dockView(closed).panelHidden, dockView(closed).handleShown],
    [null, false, true, true]);
});

// ---------------------------------------------------------------- the bottom strip

function source(sourceId: string, state: SourceStatus["state"], count = 0, credit = ""): SourceStatus {
  return { id: sourceId, label: `Label of ${sourceId}`, kind: "news", state, detail: "", count, age: null, credit,
    link: "https://www.example.org/", credit_detail: credit };
}

test("the news sources share one light", () => {
  assert.equal(summariseNews([source("a", "off"), source("b", "off")]).state, "off");
  assert.equal(summariseNews([source("a", "connecting"), source("b", "error")]).state, "connecting");
  assert.equal(summariseNews([source("a", "error"), source("b", "error")]).state, "error");
  const mixed = summariseNews([source("a", "live", 4), source("b", "stale", 2), source("c", "error"), source("d", "connecting"),
    source("e", "off")]);
  assert.deepEqual([mixed.state, mixed.used, mixed.answered, mixed.failing, mixed.loading, mixed.total],
    ["live", 4, 2, 2, 1, 5]);
  assert.deepEqual(mixed.names, ["Label of a", "Label of b", "Label of c", "Label of d"]);
});

test("the strip credits the official sources that hold items, not the publishers", () => {
  const credited = creditedNews([
    source("press-example", "live", 9, "Example Shipping Daily"),
    source("portwatch-like", "live", 3, "Source: an official data service"),
    source("alerts-like", "live", 0, "An alert service with nothing on show"),
    source("oil-like", "off", 1, "An official price, switched off"),
    source("fake-alerts", "live", 3, ""),
    { ...source("weather-like", "live", 1, "Not news at all"), kind: "weather" },
  ]);
  assert.deepEqual(credited.map((one) => one.id), ["portwatch-like"]);
});

// ---------------------------------------------------------------- what the reviewers asked for

test("an official item of severity 0 is a report, not an alert", () => {
  assert.equal(kindWords({ kind: "alert", severity: 0 }), "Official report");
  assert.equal(kindWords({ kind: "alert", severity: 1 }), "Official alert");
  assert.equal(kindWords({ kind: "alert", severity: 3 }), "Official alert");
  assert.equal(kindWords({ kind: "press", severity: 0 }), "Press headline");
  assert.equal(kindWords({ kind: "chokepoint", severity: 0 }), "Ship traffic count");
});

test("the block above the list: what is on the map as a warning or worse, the gravest first, then the newest", () => {
  const rows = cleanRows([
    row({ id: id(1), severity: 1, published: 900 }),                      // a notice: not grave enough
    row({ id: id(2), severity: 2, published: 100 }),
    row({ id: id(3), severity: 3, published: 50 }),
    row({ id: id(4), severity: 3, published: 60 }),
    row({ id: id(5), severity: 3, published: 999, ping: false }),          // not on the map
    row({ id: id(6), severity: 2, published: 800, lat: null, lon: null }), // no position: no circle
    row({ id: id(7), severity: 2, published: 300 }),
  ]);
  assert.deepEqual(topRows(rows).map((one) => one.id), [id(4), id(3), id(7), id(2)]);
  assert.deepEqual(topRows([]), []);
  const many = cleanRows(Array.from({ length: 12 }, (_, n) => row({ id: id(20 + n), severity: 2, published: n })));
  assert.equal(topRows(many).length, TOP_AT_MOST);
  assert.equal(topRows(many)[0]!.id, id(31), "the newest of equals first");
});

test("the others at an item's spot: those of its circle, and those on the very same place", () => {
  const pins: NewsPin[] = [
    [id(1), 26.2969, 56.8598, 2, "press", "newest headline at the strait"],
    [id(2), 26.2969, 56.8598, 3, "chokepoint", "the count at the strait"],
    [id(3), 26.30, 56.87, 2, "press", "a second headline, a stone's throw away"],
    [id(4), 25.2, 55.3, 1, "press", "a port a hundred kilometres off"],
    [id(5), -34.9, 20.9, 1, "alert", "the other end of the world"],
  ];
  assert.deepEqual(matesOf(pins, id(2)).map((pin) => pin[0]), [id(1), id(3)]);
  // Zoomed out, the port shared the circle: it is named too, when the circle is what was clicked.
  assert.deepEqual(matesOf(pins, id(2), [id(2), id(4)]).map((pin) => pin[0]), [id(1), id(3), id(4)]);
  assert.deepEqual(matesOf(pins, id(5)), []);
  assert.deepEqual(matesOf(pins, id(9)), [], "an item without a circle has no company");
});

// ---------------------------------------------------------------- sinking ships (docs/ARCHITECTURE.md, "Sinking ships")

test("an item tagged sinking: its own tag first, its placement and its ship are checked on arrival", () => {
  assert.equal(NEWS_TAGS[0], "sinking");
  const sinking = cleanRow(row({
    tags: ["accident", "sinking"], severity: 2, sinking: true, placement: "ship", located: "ship",
    ship_id: "s:200000001", ship_name: "SILVER TESTWAVE", ship_ts: 1764599950, place: "SILVER TESTWAVE",
  }))!;
  assert.deepEqual(sinking.tags, ["sinking", "accident"]);
  assert.equal(sinking.sinking, true);
  assert.equal(sinking.placement, "ship");
  assert.equal(sinking.located, "ship");
  assert.equal(sinking.ship_id, "s:200000001");
  assert.equal(sinking.ship_name, "SILVER TESTWAVE");
  const plain = cleanRow(row())!;
  assert.deepEqual([plain.sinking, plain.placement, plain.ship_id, plain.ship_name, plain.ship_ts], [false, null, null, null, null]);
  assert.equal(cleanRow(row({ sinking: true, tags: ["sinking"], placement: "ship", ship_id: "s:123" }))!.ship_id, null);
  assert.equal(cleanRow(row({ sinking: true, tags: ["sinking"], placement: "rumour" }))!.placement, null);
  assert.equal(cleanRow(row({ sinking: true, tags: ["sinking"], placement: "headline", ship_id: "s:200000001" }))!.ship_id,
    null, "a ship only with the ship placement");
  // A sinking marker needs a position, not a severity.
  assert.equal(cleanRow(row({ sinking: true, tags: ["sinking"], severity: 0, ping: true }))!.ping, true);
  assert.equal(cleanRow(row({ sinking: true, tags: ["sinking"], lat: null, ping: true }))!.ping, false);
  assert.deepEqual(tagButtons([["strike", "x", 1], ["sinking", "x", 2]]), [["sinking", "Sinking", 2], ["strike", "Strike", 1]],
    "the Sinking chip comes first");
});

test("a sinking item says how its position was found", () => {
  const base = { source: "Example Shipping Daily", lat: 45.8, lon: -6.2, place: "SILVER TESTWAVE" as string | null };
  assert.equal(placeWords({ ...base, located: "ship", placement: "ship", ship_name: "SILVER TESTWAVE", ship_ts: 1000 }, 1120),
    "Position: last known position of SILVER TESTWAVE, 2 min old");
  assert.equal(placeWords({ ...base, located: "headline", placement: "headline", place: "Kiel Canal" }),
    "Place named in the headline: Kiel Canal");
  assert.equal(placeWords({ ...base, located: "headline", placement: "area", place: "Sea off Malta (approximate area)" }),
    "Approximate sea area: Sea off Malta");
  assert.equal(placeWords({ ...base, lat: null, lon: null, located: null, placement: "list", place: null }),
    "In the list only: no position could be found");
  assert.equal(placeWords({ ...base, located: "source", placement: "source", place: null, source: "Test alerts" }),
    "Position given by Test alerts");
  assert.equal(areaName("Sea off Cyprus (approximate area)"), "Sea off Cyprus");
});

test("sinking markers are checked on arrival", () => {
  const good: NewsSink = [id(1), 45.8, -6.2, 2, "press", "Crew abandon ship as 'Silver Testwave' takes on water", "ship", "s:200000001"];
  assert.deepEqual(cleanSinkings([good]), [good]);
  assert.deepEqual(cleanSinkings(null), []);
  assert.deepEqual(cleanSinkings([[id(2), "45", -6, 2, "press", "t", "area", null], ["n:bad", 1, 1, 2, "press", "t", "area", null],
    [id(3), 95, 1, 2, "press", "t", "area", null]]), []);
  const odd = cleanSinkings([[id(4), 1, 2, 0, "rumour", "", "nowhere", "s:200000001"]])[0]!;
  assert.deepEqual(odd, [id(4), 1, 2, 2, "press", "Sinking ship", "headline", null]);
  assert.equal(cleanSinkings([[id(5), 1, 2, 2, "press", "t", "ship", "p:000b01"]])[0]![7], null, "only a ship's id");
  assert.equal(cleanSinkings([good, good]).length, 1);
});

test("the most serious block names the sinkings first, at most three, then the others: five in all", () => {
  const sink = (n: number, published: number): Record<string, unknown> =>
    row({ id: id(n), tags: ["sinking", "accident"], sinking: true, placement: "headline", severity: 2, published });
  const rows = cleanRows([
    row({ id: id(1), severity: 3, published: 500 }),
    sink(2, 100), sink(3, 300), sink(4, 200), sink(5, 400),
    row({ id: id(6), severity: 2, published: 900 }),
    row({ id: id(7), severity: 3, published: 50 }),
    { ...sink(8, 999), lat: null, lon: null, placement: "list" },   // not on the map
  ]);
  assert.deepEqual(topRows(rows).map((one) => one.id), [id(5), id(3), id(4), id(1), id(7)]);
  assert.equal(TOP_SINKINGS_AT_MOST, 3);
});

test("sinking markers gather on their own, the newest on top", () => {
  const sinks: NewsSink[] = [
    [id(1), 45.80, -6.20, 2, "press", "newest", "ship", "s:200000001"],
    [id(2), 45.81, -6.21, 2, "press", "older, a stone's throw away", "headline", null],
    [id(3), 35.8, 14.8, 2, "press", "far off", "area", null],
  ];
  const world = sinkSpotsOf(sinks, 2);
  assert.deepEqual(world.map((spot) => spot.ids), [[id(1), id(2)], [id(3)]]);
  assert.equal(world[0]!.placement, "ship");
  assert.equal(sinkSpotsOf(sinks, 14).length, 3, "apart when zoomed in");
  assert.notEqual(sinkKey(world), sinkKey(sinkSpotsOf(sinks, 14)));
  // The ring takes four seconds, not the circles' 2.4.
  assert.equal(SINK_PERIOD_MS, 4000);
  assert.deepEqual(sinkPingAt(0), { grow: 0, alpha: 1 });
  assert.deepEqual(sinkPingAt(SINK_PERIOD_MS), sinkPingAt(0));
  assert.ok(sinkPingAt(1000).grow < pingAt(1000).grow, "slower than a circle's");
  assert.ok(SINK_PERIOD_MS > PING_PERIOD_MS);
});
