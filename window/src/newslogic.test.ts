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
import {
  BUDGET_AT_WORLD, choosePins, cleanTopicsOff, FULL_FROM_ZOOM, passesTopics, PIN_SPACING_PIXELS, pinBudget, pinIsRead,
  rankPins, switchTopic, topicsWords, widenView,
} from "./newslogic";
import { NEWS_TAGS } from "./protocol";
import type { NewsPin, NewsSink, NewsTag, SourceStatus } from "./protocol";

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
  // Whether it may get a TL;DR: "held" or "page" kept, anything else (or nothing, an older engine) null.
  assert.equal(cleanItem({ ...row({ kind: "alert" }), tldr: "held" })!.tldr, "held");
  assert.equal(cleanItem({ ...row(), tldr: "page" })!.tldr, "page");
  for (const odd of [undefined, null, "yes", true, 1, "HELD"]) {
    assert.equal(cleanItem({ ...row({ kind: "alert" }), tldr: odd })!.tldr, null, String(odd));
  }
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

test("the list is filtered by the topics ticked (any tag ticked shows it) and by what is on the map", () => {
  const rows = cleanRows([
    row({ id: id(1), tags: ["strike", "port"], ping: true }),
    row({ id: id(2), tags: ["trade"], ping: false, severity: 0, lat: null, lon: null }),
    row({ id: id(3), tags: ["port"], ping: false, severity: 0 }),
  ]);
  const allBut = (...ticked: NewsTag[]): NewsTag[] => NEWS_TAGS.filter((tag) => !ticked.includes(tag));
  assert.deepEqual(filterRows(rows, [], false).map((one) => one.id), [id(1), id(2), id(3)]);
  assert.deepEqual(filterRows(rows, allBut("port"), false).map((one) => one.id), [id(1), id(3)]);
  // A dock strike also tagged port shows with Port unticked, as long as Strike is ticked.
  assert.deepEqual(filterRows(rows, ["port"], false).map((one) => one.id), [id(1), id(2)]);
  assert.deepEqual(filterRows(rows, [], true).map((one) => one.id), [id(1)]);
  assert.deepEqual(filterRows(rows, allBut("trade"), true), []);
  assert.deepEqual(filterRows(rows, [...NEWS_TAGS], false), []);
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
  assert.deepEqual(cleanSinkings([good]), [[...good, [], false]]);
  assert.deepEqual(cleanSinkings(null), []);
  assert.deepEqual(cleanSinkings([[id(2), "45", -6, 2, "press", "t", "area", null], ["n:bad", 1, 1, 2, "press", "t", "area", null],
    [id(3), 95, 1, 2, "press", "t", "area", null]]), []);
  const odd = cleanSinkings([[id(4), 1, 2, 0, "rumour", "", "nowhere", "s:200000001"]])[0]!;
  assert.deepEqual(odd, [id(4), 1, 2, 2, "press", "Sinking ship", "headline", null, [], false]);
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

// ---------------------------------------------------------------- news on the map: topics, detail, read

test("topics: an item shows when any of its tags is ticked; a pin without tags always shows", () => {
  assert.equal(passesTopics(["strike", "port"], []), true);
  assert.equal(passesTopics(["strike", "port"], ["port"]), true);
  assert.equal(passesTopics(["strike", "port"], ["port", "strike"]), false);
  assert.equal(passesTopics([], [...NEWS_TAGS]), true);
  assert.equal(passesTopics(undefined, [...NEWS_TAGS]), true);
  assert.deepEqual(cleanTopicsOff(["trade", "wars", "trade", 3, "strike"]), ["strike", "trade"]);
  assert.deepEqual(cleanTopicsOff("strike"), []);
  assert.deepEqual(cleanTopicsOff(null), []);
  assert.deepEqual(switchTopic([], "security", false), ["security"]);
  assert.deepEqual(switchTopic(["security", "oil"], "security", true), ["oil"]);
  assert.deepEqual(switchTopic(["oil"], "strike", false), ["strike", "oil"]);          // the fixed order
  assert.equal(topicsWords([]), "Topics: all");
  assert.equal(topicsWords(["oil", "trade", "air"]), "Topics: 9 of 12");
  assert.equal(topicsWords([...NEWS_TAGS]), "Topics: none");
});

test("pins carry their tags and whether they are read; an older engine's pins pass every topic", () => {
  const [full, old] = cleanPins([
    [id(1), 10, 20, 2, "press", "Dock strike at a made-up port", ["port", "strike", "wars"], true],
    [id(2), 11, 21, 1, "alert", "Made-up notice"],
  ]);
  assert.deepEqual(full!.slice(6, 8), [["strike", "port"], true]);
  assert.deepEqual(old!.slice(6, 8), [[], false]);
  // ("News symbols": with no symbol sent, the tags give it; newsglyphs.test.ts says more.)
  assert.deepEqual([full!.slice(8), old!.slice(8)], [["strike", null], ["other", null]]);
  const [sink] = cleanSinkings([[id(3), 1, 2, 2, "press", "Made-up sinking", "headline", null, ["sinking", "accident"], true]]);
  assert.deepEqual(sink!.slice(8), [["sinking", "accident"], true]);
  assert.equal(cleanRow(row({ read: true }))!.read, true);
  assert.equal(cleanRow(row({ read: "yes" }))!.read, false);
  assert.equal(cleanRow(row())!.read, false);
});

test("read: the engine says so, or this window marked it at a severity at least the pin's", () => {
  const none = new Map<string, number>();
  assert.equal(pinIsRead(id(1), 2, true, none), true);
  assert.equal(pinIsRead(id(1), 2, false, none), false);
  assert.equal(pinIsRead(id(1), 2, undefined, new Map([[id(1), 2]])), true);
  // Worse news is unread again.
  assert.equal(pinIsRead(id(1), 3, false, new Map([[id(1), 2]])), false);
  assert.equal(pinIsRead(id(1), 1, false, new Map([[id(1), 2]])), true);
});

test("a circle is read only when every item of it is read", () => {
  const pins: NewsPin[] = [
    [id(1), 10, 20, 2, "press", "a", [], true],
    [id(2), 10, 20.001, 1, "press", "b", [], false],
    [id(3), -30, -40, 1, "alert", "c", [], true],
  ];
  const spots = spotsOfPins(pins, 3);
  assert.deepEqual(spots.map((spot) => [spot.id, spot.read]), [[id(1), false], [id(3), true]]);
  const all = spotsOfPins(pins, 3, 12, () => true);
  assert.deepEqual(all.map((spot) => spot.read), [true, true]);
  assert.notEqual(spotsKey(spots), spotsKey(all));         // the key changes with the read state
  const sinks: NewsSink[] = [[id(4), 1, 2, 2, "press", "s", "headline", null, [], true]];
  assert.equal(sinkSpotsOf(sinks, 3)[0]!.read, true);
  assert.equal(sinkSpotsOf(sinks, 3, 12, () => false)[0]!.read, false);
});

test("the budget: 10 pins over the whole world, twice as many each zoom level, every one from zoom 6", () => {
  assert.equal(pinBudget(0), BUDGET_AT_WORLD);
  assert.equal(pinBudget(1.6), 10);
  assert.equal(pinBudget(2), 10);
  assert.equal(pinBudget(3), 20);
  assert.equal(pinBudget(4), 40);
  assert.equal(pinBudget(5), 80);
  assert.equal(pinBudget(FULL_FROM_ZOOM), Infinity);
  assert.equal(pinBudget(12), Infinity);
  for (let zoom = 0; zoom < 6; zoom += 0.25) assert.ok(pinBudget(zoom + 0.25) >= pinBudget(zoom));
});

test("the rank: the most severe first, then the newest", () => {
  const pins: NewsPin[] = [
    [id(1), 0, 0, 1, "press", "newest notice"],
    [id(2), 0, 0, 3, "alert", "newest severe"],
    [id(3), 0, 0, 2, "press", "warning"],
    [id(4), 0, 0, 3, "alert", "older severe"],
  ];
  assert.deepEqual(rankPins(pins).map((pin) => pin[0]), [id(2), id(4), id(3), id(1)]);
  // The pins drawn until now come first among the same severity, never ahead of a more severe one.
  assert.deepEqual(rankPins(pins, new Set([id(4), id(1)])).map((pin) => pin[0]), [id(4), id(2), id(3), id(1)]);
  assert.deepEqual(rankPins(pins, new Set([id(1)])).map((pin) => pin[0]), [id(2), id(4), id(3), id(1)]);
});

test("after a short pan the pins already drawn stay; a newer one of the same severity does not push one out", () => {
  // Ten notices 10 degrees apart (57 px at zoom 2), and a newer one just east of the first view.
  const old: NewsPin[] = [];
  for (let n = 0; n < 10; n++) old.push([id(10 + n), 0, -50 + n * 10, 1, "press", `old ${n}`]);
  const newer: NewsPin = [id(9), 0, 100, 1, "press", "newer, east"];
  const pins = [newer, ...old];
  const first = choosePins(pins, 2, [-60, -10, 60, 10]);
  assert.deepEqual(first.shown, old);
  const panned: [number, number, number, number] = [-40, -10, 80, 10];
  // Without knowing what was drawn, the newer one would take the place of the oldest...
  assert.ok(choosePins(pins, 2, panned).shown.includes(newer));
  // ... but the pins drawn until now keep theirs.
  const before = new Set(first.shown.map((pin) => pin[0]));
  const second = choosePins(pins, 2, panned, new Set(), undefined, undefined, before);
  assert.deepEqual(second.shown, old);
  // A more severe one still wins its place.
  const severe: NewsPin = [id(8), 0, 100, 3, "alert", "severe, east"];
  const third = choosePins([severe, ...old], 2, panned, new Set(), undefined, undefined, before);
  assert.ok(third.shown.includes(severe));
});

test("the view is widened a little, and never more than the world", () => {
  const close = (a: number[], b: number[]): boolean => a.every((value, i) => Math.abs(value - b[i]!) < 1e-9);
  assert.ok(close(widenView([0, 0, 10, 10]), [-2, -2, 12, 12]));
  assert.deepEqual(widenView([-180, -80, 180, 80]), [-180, -90, 180, 90]);
  assert.deepEqual(widenView([-100, -60, 150, 70]), [-150, -86, -160, 90]);   // 350 degrees wide, across the line
  assert.deepEqual(widenView([-120, -60, 150, 70]), [-180, -86, 180, 90]);
  // Across the 180 degree line.
  const [west, , east] = widenView([170, 0, -170, 10]);
  assert.ok(Math.abs(west - 166) < 1e-9 && Math.abs(east - -166) < 1e-9);
});

/** A made-up crowd: pins on a grid of 1.5 degrees, severities 1, 2, 1, 3 in turn, newest first. */
function crowd(count: number): NewsPin[] {
  const pins: NewsPin[] = [];
  for (let n = 0; n < count; n++) {
    const severity = ([1, 2, 1, 3] as const)[n % 4]!;
    pins.push([id(100 + n), 40 + Math.floor(n / 10) * 1.5, -10 + (n % 10) * 1.5, severity, "press", `crowd ${n}`]);
  }
  return pins;
}

const EUROPE: [number, number, number, number] = [-20, 30, 20, 60];
const WORLD: [number, number, number, number] = [-180, -85, 180, 85];

test("zoomed out only the most breaking show; none closer than the spacing; zooming in reveals more", () => {
  const pins = crowd(100);
  const world = choosePins(pins, 2, WORLD);
  // (Pins within 12 px of a kept one share its circle: the budget counts circles.)
  const circles = spotsOfPins(world.shown, 2);
  assert.ok(circles.length <= BUDGET_AT_WORLD, `${circles.length} circles at world view`);
  assert.equal(world.inView, 100);
  assert.equal(world.thinned, 100 - world.shown.length);
  // The most severe go first.
  assert.ok(circles.every((spot) => spot.severity === 3), "a milder circle showed while a severe one was thinned");
  const counts = [2, 3, 4, 5, 5.5].map((zoom) => spotsOfPins(choosePins(pins, zoom, EUROPE).shown, zoom).length);
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i]! >= counts[i - 1]!, `fewer circles further in: ${counts}`);
  assert.ok(counts[0]! <= 10 && counts.at(-1)! > 40, `circles: ${counts}`);
  assert.equal(choosePins(pins, 6, EUROPE).shown.length, 100);
  // No two kept pins (other than mates within 12 px) are closer than the spacing on screen.
  const at = (pin: NewsPin, zoom: number): [number, number] => {
    const size = 512 * 2 ** zoom;
    const y = Math.log(Math.tan(Math.PI / 4 + (pin[1] * Math.PI) / 360));
    return [((pin[2] + 180) / 360) * size, (0.5 - y / (2 * Math.PI)) * size];
  };
  const shown = choosePins(pins, 4, EUROPE).shown;
  for (const a of shown) {
    for (const b of shown) {
      if (a === b) continue;
      const [ax, ay] = at(a, 4), [bx, by] = at(b, 4);
      const gap = Math.hypot(ax - bx, ay - by);
      assert.ok(gap <= 12 || gap >= PIN_SPACING_PIXELS, `two pins ${gap.toFixed(1)} px apart`);
    }
  }
});

test("pins outside the view do not use up the budget; the shown keep the engine's order", () => {
  const pins = crowd(40);
  const far: NewsPin = [id(9), -40, 150, 3, "alert", "far away"];
  const choice = choosePins([far, ...pins], 4, EUROPE);
  assert.ok(!choice.shown.includes(far));
  assert.equal(choice.inView, 40);
  const order = [far, ...pins].filter((pin) => choice.shown.includes(pin));
  assert.deepEqual(choice.shown, order);
});

test("a pin within 12 px of a kept one shares its circle; the always-shown are never thinned", () => {
  const near: NewsPin[] = [
    [id(1), 50, 0, 3, "alert", "kept"],
    [id(2), 50, 0.01, 1, "press", "mate"],
    [id(3), 50, 1.2, 1, "press", "too close at zoom 3 (14 px): thinned"],
  ];
  const choice = choosePins(near, 3, EUROPE);
  assert.deepEqual(choice.shown.map((pin) => pin[0]), [id(1), id(2)]);
  assert.equal(choice.thinned, 1);
  // Always shown: whatever the zoom, the budget and the spacing (the alert of the banner, the item open).
  // ... and they push no other pin away.
  const kept = choosePins(near, 3, EUROPE, new Set([id(3)]));
  assert.deepEqual(kept.shown.map((pin) => pin[0]), [id(1), id(2), id(3)]);
  const pins = crowd(100);
  const always = new Set([pins[0]![0], pins[1]![0]]);                // a notice and a warning
  const world = choosePins(pins, 1.5, WORLD, always);
  assert.ok(world.shown.some((pin) => pin[0] === pins[0]![0]) && world.shown.some((pin) => pin[0] === pins[1]![0]));
  assert.ok(spotsOfPins(world.shown, 1.5).length <= BUDGET_AT_WORLD + 2);
});

test("nothing pops while nothing changes: the same pins, zoom and view give the same choice", () => {
  const pins = crowd(80);
  const one = choosePins(pins, 3.3, EUROPE).shown.map((pin) => pin[0]);
  const two = choosePins([...pins], 3.3, EUROPE).shown.map((pin) => pin[0]);
  assert.deepEqual(one, two);
});

// ---------------------------------------------------------------- news for an area

import {
  AREA_MIN_ZOOM, AREA_SPAN_LAT, AREA_SPAN_LON, andWords, areaBox, areaButtonShown, areaCountWords, areaSearchedWords,
  areaWhyWords, cleanArea,
} from "./newslogic";

test("the area button shows only with the News layer on and from zoom 4", () => {
  assert.equal(AREA_MIN_ZOOM, 4);
  assert.equal(areaButtonShown(true, 4), true);
  assert.equal(areaButtonShown(true, 9.5), true);
  assert.equal(areaButtonShown(true, 3.99), false);
  assert.equal(areaButtonShown(false, 8), false);
  assert.equal(areaButtonShown(true, Number.NaN), false);
});

test("the box asked about is the view's, cut around its middle to the engine's widest", () => {
  assert.deepEqual(areaBox([10, 40, 30, 55], [20, 47.5]), [10, 40, 30, 55]);
  // Across the 180 degree line: west greater than east, kept so.
  assert.deepEqual(areaBox([170, -26, -170, -10], [180, -18]), [170, -26, -170, -10]);
  // Wider than the engine takes: cut around the middle, still across the line when the middle is near it.
  const wide = areaBox([-180, -60, 180, 60], [175, 0])!;
  const span = wide[2] >= wide[0] ? wide[2] - wide[0] : wide[2] + 360 - wide[0];
  assert.ok(span < AREA_SPAN_LON && span > AREA_SPAN_LON - 0.1, String(span));
  assert.ok(wide[0] > wide[2]);
  assert.ok(wide[3] - wide[1] < AREA_SPAN_LAT && wide[3] - wide[1] > AREA_SPAN_LAT - 0.1);
  // Near a pole the cut box stays in the world.
  const north = areaBox([-20, 0, 20, 90], [0, 85])!;
  assert.ok(north[3] <= 90 && north[1] >= -90 && north[3] - north[1] < AREA_SPAN_LAT);
  assert.equal(areaBox([1, 2, 3], [0, 0]), null);
  assert.equal(areaBox([1, 2, 3, Number.NaN], [0, 0]), null);
});

const AREA_ROW = {
  id: "n:fake-press:0000000000a9", kind: "press", title: "Ferry services between Testland and Exampleland cut back",
  source: "Example Freight Wire", source_id: "fake-press", also: [], published: 1000, data_date: null,
  tags: ["accident"], severity: 1, lat: null, lon: null, place: null, located: null, ping: false,
  link_site: "freight.example.org", sinking: false, placement: null, ship_id: null, ship_name: null, ship_ts: null,
  read: false, symbol: "collision", storm_name: null,
};

test("an area's answer is checked: rows with why, circles only for its own items, never an address", () => {
  const area = cleanArea({
    on: true, bbox: [170, -26, -170, -10], lists: "fake", online: false, total: 3,
    keywords: [{ name: "Testland", kind: "country" }, { name: "Bad", kind: "planet" }, { name: "", kind: "city" },
      { name: "Port of Testhaven", kind: "port" }],
    items: [
      { ...AREA_ROW, area: { why: ["Testland", "Exampleland", "Thirdland", "Fourthland"], in_view: false, at: "Testland" },
        link: "https://freight.example.org/secret" },
      { ...AREA_ROW, id: "n:fake-alerts:0000000000b1", kind: "alert", lat: -19, lon: -178.5, located: "source",
        area: { why: [], in_view: true, at: "own" } },
      { ...AREA_ROW, id: "not an id" },
    ],
    pins: [
      ["n:fake-press:0000000000a9", -17.8, 177.4, 1, "press", "Ferry services", ["accident"], false, "collision", null],
      ["n:fake-press:000000000999", -17.8, 177.4, 1, "press", "Not one of the items", ["accident"], false, "collision", null],
      ["n:fake-alerts:0000000000b1", -19, -178.5, 0, "alert", "Warning", ["sinking"], false, "sinking", null],
    ],
  })!;
  assert.deepEqual(area.bbox, [170, -26, -170, -10]);
  assert.deepEqual(area.keywords.map((one) => one.name), ["Testland", "Port of Testhaven"]);
  assert.equal(area.lists, "fake");
  assert.deepEqual(area.rows.map((one) => one.row.id), ["n:fake-press:0000000000a9", "n:fake-alerts:0000000000b1"]);
  assert.deepEqual(area.rows[0]!.why, ["Testland", "Exampleland", "Thirdland"]);
  assert.equal(area.rows[1]!.inView, true);
  // Its circle makes the row "on the map"; a sinking item keeps its own marker (no circle here).
  assert.equal(area.rows[0]!.row.ping, true);
  assert.deepEqual(area.pins.map((pin) => pin[0]), ["n:fake-press:0000000000a9"]);
  assert.ok(!JSON.stringify(area).includes("secret"));
  assert.equal(cleanArea({ on: false, bbox: [0, 0, 1, 1], items: [], pins: [] }), null);
  assert.equal(cleanArea({ on: true, bbox: [0, 0, 1], items: [], pins: [] }), null);
  assert.equal(cleanArea("nothing"), null);
});

test("the words of an area's answer", () => {
  assert.equal(andWords([]), "");
  assert.equal(andWords(["Fiji"]), "Fiji");
  assert.equal(andWords(["Fiji", "Tonga", "Samoa"]), "Fiji, Tonga and Samoa");
  assert.equal(areaWhyWords(["Fiji", "Tonga"], false), "Names Fiji and Tonga");
  assert.equal(areaWhyWords([], true), "On the map in this area");
  assert.equal(areaCountWords(0), "No news held names this area");
  assert.equal(areaCountWords(1), "1 item for this area");
  assert.equal(areaCountWords(12), "12 items for this area");
  assert.equal(areaSearchedWords({ keywords: [{ name: "Fiji", kind: "country" }, { name: "Suva", kind: "city" }], lists: "full" }),
    "Looked for: Fiji, Suva");
  assert.match(areaSearchedWords({ keywords: [], lists: "none" }), /built-in list/);
});
