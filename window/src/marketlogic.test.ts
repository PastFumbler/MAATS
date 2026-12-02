// Tests of the markets reckoning: the checking of what arrives, the words and
// figures of the ribbon and the card, and when the ticker runs. Run with
// "npm test". Every figure, name and address here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ARROWS, cardWords, changeText, cleanFigure, cleanFigures, dateLong, dateShort, directionOf, emptyWords,
  FIGURES_AT_MOST, numberText, sourcesLine, spoken, summariseMarkets, switchWords, tickerPushed, tickerRuns, tickerSeconds,
  tickerShiftFor, todayOf, unitShown,
} from "./marketlogic";
import type { Figure, SourceStatus } from "./protocol";

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "brent", short: "Brent", name: "Brent crude oil, spot price (Europe, FOB)", group: "energy",
    value: 80.25, unit: "USD/bbl", decimals: 2, previous: 79.9, previous_date: "2026-11-23",
    change: 0.35, change_pct: 0.44, date: "2026-11-24", age_days: 8, age: "days",
    credit: "Test markets (made-up data)", credit_link: null, source: "Test markets", source_id: "fake-markets",
    note: null, ...more,
  };
}

const figure = (more: Record<string, unknown> = {}): Figure => {
  const made = cleanFigure(raw(more));
  assert.ok(made, "the made-up figure was not taken");
  return made;
};

function source(more: Partial<SourceStatus> = {}): SourceStatus {
  return {
    id: "example-prices", label: "Example prices", kind: "markets", state: "live", detail: "", count: 5, age: 60,
    credit: "Example Agency", link: "https://prices.example.org/", credit_detail: "Prices: Example Agency.", ...more,
  };
}

// ---------------------------------------------------------------- checking what arrives

test("a figure as the contract writes it is taken as it is", () => {
  assert.deepEqual(cleanFigure(raw()), raw());
});

test("what is not a figure is left out", () => {
  for (const bad of [
    null, 7, "brent", [],
    raw({ id: "Brent" }), raw({ id: "" }), raw({ id: "a".repeat(25) }), raw({ id: "oil price" }), raw({ id: 7 }),
    raw({ value: "80.25" }), raw({ value: null }), raw({ value: Number.NaN }), raw({ value: Number.POSITIVE_INFINITY }),
    raw({ date: "24 Nov 2026" }), raw({ date: "2026-13-01" }), raw({ date: "2026-02-30" }), raw({ date: null }),
    raw({ age: "live" }), raw({ age: undefined }),
  ]) {
    assert.equal(cleanFigure(bad), null, JSON.stringify(bad));
  }
});

test("decimals outside 0 to 4 become 2", () => {
  for (const decimals of [-1, 5, 2.5, "4", null, undefined]) assert.equal(figure({ decimals }).decimals, 2);
  for (const decimals of [0, 1, 2, 3, 4]) assert.equal(figure({ decimals }).decimals, decimals);
});

test("an address becomes a link only when it is https", () => {
  assert.equal(figure({ credit_link: "https://prices.example.org/brent" }).credit_link, "https://prices.example.org/brent");
  for (const link of ["http://prices.example.org/", "javascript:alert(1)", "//prices.example.org", "prices.example.org",
    "https://", "https://prices.example.org/ two", 7, null]) {
    assert.equal(figure({ credit_link: link }).credit_link, null, String(link));
  }
});

test("at most 24 figures are taken, and never two of one id", () => {
  const many = Array.from({ length: 40 }, (_, n) => raw({ id: `figure-${n}` }));
  assert.equal(cleanFigures(many).length, FIGURES_AT_MOST);
  assert.deepEqual(cleanFigures([raw(), raw({ value: 1 }), raw({ id: "wti" })]).map((one) => [one.id, one.value]),
    [["brent", 80.25], ["wti", 80.25]]);
  assert.deepEqual(cleanFigures("figures"), []);
  assert.deepEqual(cleanFigures(null), []);
  assert.deepEqual(cleanFigures([null, raw({ value: "x" }), raw()]).length, 1);
});

test("without an earlier figure there is no change, whatever was sent", () => {
  const made = figure({ previous: null, previous_date: "2026-11-23", change: 0.35, change_pct: 0.44 });
  assert.deepEqual([made.previous, made.previous_date, made.change, made.change_pct], [null, null, null, null]);
  assert.equal(directionOf(made), "none");
  // An earlier figure without the change written out: worked out here, to the figure's own places.
  assert.equal(figure({ change: null, change_pct: null }).change, 0.35);
  assert.equal(figure({ value: 0.92, previous: 0.915, decimals: 4, change: undefined }).change, 0.005);
});

test("words are plain, short and never markup's business", () => {
  const made = figure({
    short: "A very long short name", name: "  Brent\n crude  ", unit: "USD/bbl", note: "   ", group: "something",
    age_days: -3, source: 7, credit: "<b>Example</b>",
  });
  assert.equal(made.short, "A very long");
  assert.equal(made.name, "Brent crude");
  assert.equal(made.note, null);
  assert.equal(made.group, "energy");
  assert.equal(made.age_days, 0);
  assert.equal(made.source, "");
  assert.equal(made.credit, "<b>Example</b>");   // kept as the words they are: the page writes text, never markup
  assert.equal(figure({ group: "currency" }).group, "currency");
  assert.equal(figure({ short: "" }).short, "brent");
});

// ---------------------------------------------------------------- words and figures

test("a change is written with its arrow's sign and the per cent", () => {
  assert.equal(changeText(figure()), "+0.35 (+0.44 %)");
  assert.equal(changeText(figure({ value: 76.1, previous: 77, change: -0.9, change_pct: -1.17 })), "-0.90 (-1.17 %)");
  // A figure that did not move says so in a word: "= 0.00" read as one more figure.
  assert.equal(changeText(figure({ value: 3.3, previous: 3.3, change: 0, change_pct: 0 })), "unchanged");
  assert.equal(changeText(figure({ value: 2.397, previous: 2.397, decimals: 3, change: 0, change_pct: null })), "unchanged");
  assert.equal(changeText(figure({ previous: null })), "");
  assert.equal(changeText(figure({ value: 0.78, previous: 0.7825, decimals: 4, change: -0.0025, change_pct: -0.32 })),
    "-0.0025 (-0.32 %)");
  // The per cent is missing: the change stands alone.
  assert.equal(changeText(figure({ change_pct: null })), "+0.35");
  assert.equal(directionOf(figure()), "up");
  assert.equal(directionOf(figure({ change: -0.9 })), "down");
  assert.equal(directionOf(figure({ change: 0 })), "flat");
  assert.deepEqual([ARROWS.up, ARROWS.down, ARROWS.flat, ARROWS.none], ["▲", "▼", "=", ""]);
});

test("a figure is written with its own number of places", () => {
  assert.equal(numberText(80.25, 2), "80.25");
  assert.equal(numberText(3.3, 2), "3.30");
  assert.equal(numberText(0.92, 4), "0.9200");
  assert.equal(numberText(150, 0), "150");
});

test("the unit is left off the ribbon only where the name already says it", () => {
  assert.equal(unitShown({ short: "Brent", unit: "USD/bbl" }), true);
  assert.equal(unitShown({ short: "USD/EUR", unit: "EUR" }), false);
  assert.equal(unitShown({ short: "USD index", unit: "index" }), false);
  assert.equal(unitShown({ short: "Nat gas", unit: "" }), false);
});

test("the date is short on the ribbon, with the year when it is not this year's", () => {
  assert.equal(dateShort("2026-11-24", "2026-12-02"), "24 Nov");
  assert.equal(dateShort("2025-12-31", "2026-01-02"), "31 Dec 2025");
  assert.equal(dateLong("2026-11-24"), "24 November 2026");
  assert.equal(dateLong("2026-11-04", false), "4 November");
  assert.equal(dateLong("soon"), "soon");
  assert.equal(todayOf(Date.UTC(2026, 11, 2, 23, 59)), "2026-12-02");
});

test("a figure is said in words, with its date", () => {
  const today = "2026-12-02";
  assert.equal(spoken(figure(), today),
    "Brent, 80.25 US dollars a barrel, up 0.35 since the day before, figure of 24 November");
  assert.equal(spoken(figure({ id: "wti", short: "WTI", value: 76.1, previous: 77, change: -0.9, change_pct: -1.17,
    previous_date: "2026-11-20" }), today),
    "WTI, 76.10 US dollars a barrel, down 0.90 since 20 November, figure of 24 November");
  assert.equal(spoken(figure({ short: "Nat gas", unit: "USD/MMBtu", value: 3.3, previous: 3.3, change: 0 }), today),
    "Nat gas, 3.30 US dollars per million British thermal units, unchanged since the day before, figure of 24 November");
  assert.equal(spoken(figure({ short: "USD/EUR", unit: "EUR", decimals: 4, value: 0.92, previous: null,
    date: "2025-12-31", age: "old" }), today),
    "USD/EUR, 0.9200 euros for one US dollar, figure of 31 December 2025, older than usual");
  assert.equal(spoken(figure({ short: "Coal", unit: "USD/t", previous_date: null }), today),
    "Coal, 80.25 USD/t, up 0.35 since the figure before, figure of 24 November");
});

test("the card says the day in full, how old it is, and what came before", () => {
  assert.deepEqual(cardWords(figure({ credit_link: "https://prices.example.org/brent", credit: "Source: Example Agency" })), {
    name: "Brent crude oil, spot price (Europe, FOB)", value: "80.25 USD/bbl",
    date: "Figure of 24 November 2026, 8 days ago", previous: "Before: 79.90 on 23 November 2026", note: null,
    credit: "Source: Example Agency", link: "https://prices.example.org/brent",
  });
  // A daily figure of yesterday needs no "ago"; one that is later than usual says so.
  assert.equal(cardWords(figure({ date: "2026-12-01", age_days: 1, age: "new" })).date, "Figure of 1 December 2026");
  assert.equal(cardWords(figure({ age_days: 4, age: "days" })).date, "Figure of 24 November 2026, 4 days ago");
  assert.equal(cardWords(figure({ date: "2026-11-20", age_days: 12, age: "old" })).date,
    "Figure of 20 November 2026, 12 days ago. Later than this source usually runs");
  assert.equal(cardWords(figure({ previous: null })).previous, "No earlier figure");
  assert.equal(cardWords(figure({ previous_date: "soon" })).previous, "Before: 79.90");
  assert.equal(cardWords(figure({ note: "A US wholesale price, not a bunker price." })).note,
    "A US wholesale price, not a bunker price.");
  assert.equal(cardWords(figure({ credit: "", source: "Example Agency" })).credit, "Example Agency");
});

// ---------------------------------------------------------------- the ribbon

test("the ticker runs only when the figures do not fit, and never against a wish for less motion", () => {
  assert.equal(tickerRuns(2400, 900, false), true);
  assert.equal(tickerRuns(800, 900, false), false);
  assert.equal(tickerRuns(900, 900, false), false);
  assert.equal(tickerRuns(2400, 900, true), false);
  assert.equal(tickerRuns(2400, 0, false), false);   // the ribbon is not laid out yet
  // About 40 pixels a second.
  assert.equal(tickerSeconds(2400), 60);
  assert.equal(tickerSeconds(10), 1);
});

test("the keyboard's figure is brought into sight, and left alone when it already is", () => {
  const round = 2400, room = 900;
  // In sight as it is.
  assert.equal(tickerShiftFor(500, 200, 100, room, round), 100);
  // Its copy is the one in sight (the list has gone nearly a round).
  assert.equal(tickerShiftFor(100, 200, 2300, room, round), 2300);
  // Out of sight to the right, and to the left: put at the left end with a little air.
  assert.equal(tickerShiftFor(1800, 200, 100, room, round), 1792);
  assert.equal(tickerShiftFor(300, 200, 1000, room, round), 292);
  assert.equal(tickerShiftFor(0, 200, 1000, room, round), 0);
  // Half out at the right edge counts as out of sight.
  assert.equal(tickerShiftFor(850, 200, 0, room, round), 842);
});

test("the wheel pushes the ticker forwards and backwards, round and round", () => {
  const round = 2400;
  assert.equal(tickerPushed(100, 300, round), 400);
  assert.equal(tickerPushed(100, -300, round), 2200);
  assert.equal(tickerPushed(2300, 300, round), 200);
  assert.equal(tickerPushed(0, -7200, round), 0);
  // Nothing to push before the round is known, and nothing a broken number can break.
  assert.equal(tickerPushed(100, 300, 0), 0);
  assert.equal(tickerPushed(100, Number.NaN, round), 0);
});

test("the ribbon says whether it is still fetching or has nothing", () => {
  assert.equal(emptyWords(0, []), "Fetching the market figures");
  assert.equal(emptyWords(1, [source({ state: "connecting", count: 0 })]), "Fetching the market figures");
  assert.equal(emptyWords(1, [source({ state: "error", count: 0 })]), "No market figures at the moment");
  assert.equal(emptyWords(1, []), "No market figures at the moment");
  // Somebody else's source still connecting is not the markets' business.
  assert.equal(emptyWords(1, [source({ kind: "news", state: "connecting" })]), "No market figures at the moment");
});

test("the sources line names each source that holds figures, once", () => {
  const sources = [
    source({ id: "a", credit: "Example Agency" }), source({ id: "b", credit: "Example Bank" }),
    source({ id: "c", credit: "Example Board", count: 0 }), source({ id: "d", credit: "Example Off", state: "off" }),
    source({ id: "e", credit: "Example News", kind: "news" }),
  ];
  assert.equal(sourcesLine(sources, [figure()]), "Sources: Example Agency, Example Bank");
  // Made-up figures: their status entry credits nobody, so the figures' own word is used.
  assert.equal(sourcesLine([source({ id: "fake-markets", credit: "" })], [figure(), figure({ id: "wti" })]),
    "Sources: Test markets");
  assert.equal(sourcesLine([], []), "");
});

test("the markets sources share one light and one word under the switch", () => {
  const sources = [
    source({ id: "a" }), source({ id: "b", state: "error", count: 0 }), source({ id: "c", state: "connecting", count: 0 }),
    source({ id: "n", kind: "news", state: "error" }),
  ];
  const sum = summariseMarkets(sources);
  assert.deepEqual([sum.state, sum.used, sum.answered, sum.loading, sum.total], ["live", 3, 1, 1, 3]);
  assert.equal(summariseMarkets([source({ state: "off" })]).state, "off");
  assert.equal(summariseMarkets([source({ state: "error" }), source({ state: "error" })]).state, "error");
  assert.equal(switchWords(0, sources), "loading");
  assert.equal(switchWords(4, sources), "4");
  assert.equal(switchWords(0, [source({ state: "error" })]), "0");
});
