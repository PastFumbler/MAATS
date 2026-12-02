// Tests of the chart reckoning: the checking of a history on arrival, the
// ranges cut out of it, the summary, the round values and dates of the axes,
// the thinning of the line and the point under the crosshair. Run with
// "npm test". Every figure, name and address here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  changeWords, cleanHistory, cutRange, dayNumber, dayOf, dayTicks, FIRST_RANGE, nearestIndex, pathOf, pointWords,
  POINTS_AT_MOST, RANGE_DAYS, RANGES, rangeShown, rangeState, stepFor, summary, thin, valueTicks, xOf, yOf,
} from "./chartlogic";
import type { ChartPoint, Frame, History } from "./chartlogic";

/** A made-up daily series of `days` days ending on `last`, values from `value(k)` (k = days back). */
function series(last: string, days: number, value: (back: number) => number): [string, number][] {
  const end = dayNumber(last)!;
  const out: [string, number][] = [];
  for (let back = days - 1; back >= 0; back--) out.push([dayOf(end - back), value(back)]);
  return out;
}

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "brent", range: "5y", short: "Brent", name: "Brent crude oil, spot price (Europe, FOB)", unit: "USD/bbl",
    decimals: 2, points: series("2026-11-24", 1828, (back) => 80 + Math.sin(back / 30) * 5),
    first: "2021-11-17", last: "2026-11-24", from: "2021-11-23", to: "2026-11-24", state: "ok", stale: false,
    via: "fake", checked: 1796223243, note: null, credit: "Test markets (made-up data)", credit_link: null,
    source: "Test markets", source_id: "fake-markets", ...more,
  };
}

const history = (more: Record<string, unknown> = {}, id = "brent"): History => {
  const made = cleanHistory(raw(more), id);
  assert.ok(made, "the made-up history was not taken");
  return made;
};

const points = (pairs: [string, number][]): ChartPoint[] => pairs.map(([day, value]) => ({ day, n: dayNumber(day)!, value }));

// ---------------------------------------------------------------- checking what arrives

test("a history as the contract writes it is taken, its points in order with their day numbers", () => {
  const made = history();
  assert.equal(made.id, "brent");
  assert.equal(made.points.length, 1828);
  assert.equal(made.points[0]!.day, "2021-11-23");
  assert.equal(made.points.at(-1)!.day, "2026-11-24");
  assert.equal(made.points.at(-1)!.n - made.points[0]!.n, 1827);
  assert.equal(made.first, "2021-11-17");
  assert.equal(made.last, "2026-11-24");
  assert.equal(made.state, "ok");
  assert.equal(made.link, null);
  assert.equal(made.credit, "Test markets (made-up data)");
});

test("another figure's answer, or no answer at all, is not taken", () => {
  for (const bad of [null, 7, "brent", [], raw({ id: "wti" }), raw({ id: "Brent" }), raw({ id: 7 }), raw({ id: "a b" })]) {
    assert.equal(cleanHistory(bad, "brent"), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

test("points that are no real day with a finite number are left out; the order is put right; a day counts once", () => {
  const made = history({
    points: [
      ["2026-11-03", 3], ["2026-11-01", 1], ["2026-11-02", 2], ["2026-11-02", 99], ["2026-02-30", 5], ["24 Nov", 5],
      ["2026-11-04", "4"], ["2026-11-05", null], ["2026-11-06", Number.NaN], ["2026-11-07", Number.POSITIVE_INFINITY],
      ["2026-11-08"], "2026-11-09", null, { day: "2026-11-10", value: 10 }, ["2026-11-11", 11, "more"],
    ],
    first: "2026-11-01",
  });
  assert.deepEqual(made.points.map((point) => [point.day, point.value]),
    [["2026-11-01", 1], ["2026-11-02", 2], ["2026-11-03", 3], ["2026-11-11", 11]]);
  assert.equal(made.last, "2026-11-11");
});

test("at most 2,500 points are taken, the newest", () => {
  const made = history({ points: series("2026-11-24", 3000, (back) => 50 + back / 100) });
  assert.equal(made.points.length, POINTS_AT_MOST);
  assert.equal(made.points.at(-1)!.day, "2026-11-24");
});

test("decimals outside 0 to 4 become 2; markup stays words; only an https link is a link", () => {
  for (const decimals of [-1, 5, 2.5, "4", null]) assert.equal(history({ decimals }).decimals, 2);
  for (const decimals of [0, 1, 3, 4]) assert.equal(history({ decimals }).decimals, decimals);
  const made = history({ name: "<img src=x onerror=alert(1)>Oil", credit: "<a href='x'>click</a>", credit_link: "javascript:alert(1)" });
  assert.equal(made.name, "<img src=x onerror=alert(1)>Oil");
  assert.equal(made.credit, "<a href='x'>click</a>");
  assert.equal(made.link, null);
  assert.equal(history({ credit_link: "http://prices.example.org/" }).link, null);
  assert.equal(history({ credit_link: "https://prices.example.org/hist" }).link, "https://prices.example.org/hist");
  assert.equal(history({ credit: "", source: "Example Agency" }).credit, "Example Agency");
});

test("no points: state none, no first and no last, whatever was said", () => {
  const made = history({ points: [], state: "ok", first: "2021-01-01", last: "2026-11-24", note: "No market sources are running, so there is no history." });
  assert.equal(made.state, "none");
  assert.equal(made.first, null);
  assert.equal(made.last, null);
  assert.equal(made.note, "No market sources are running, so there is no history.");
});

test("a first day after the first point, or no day at all, becomes the first point's", () => {
  assert.equal(history({ first: "2026-01-01" }).first, "2021-11-23");
  assert.equal(history({ first: "yesterday" }).first, "2021-11-23");
  assert.equal(history({ first: null }).first, "2021-11-23");
});

// ---------------------------------------------------------------- the ranges

test("each range reaches its days back from the last day, both counted in", () => {
  const made = history();
  assert.deepEqual(RANGES, ["1m", "3m", "1y", "5y"]);
  assert.equal(FIRST_RANGE, "1y");
  for (const range of RANGES) {
    const cut = cutRange(made, range);
    assert.equal(cut.length, RANGE_DAYS[range] + 1, range);
    assert.equal(cut.at(-1)!.day, "2026-11-24");
  }
  assert.equal(cutRange(made, "1y")[0]!.day, "2025-11-23");
  assert.equal(cutRange(made, "1m")[0]!.day, "2026-10-24");
  assert.deepEqual(cutRange(history({ points: [] }), "1y"), []);
});

test("a full history: every range in full", () => {
  const states = rangeState(history());
  for (const range of RANGES) assert.equal(states[range].state, "full", range);
  assert.equal(rangeShown(states, "1y"), "1y");
});

test("40 days only: 1M full, 3M in part and says from when, 1Y and 5Y cannot be chosen and say why", () => {
  const made = history({ id: "jet", points: series("2026-11-24", 40, (back) => 2.2 + back / 1000), first: "2026-10-16" }, "jet");
  const states = rangeState(made);
  assert.equal(states["1m"].state, "full");
  assert.deepEqual(states["3m"], { state: "partial", reason: null, partial: "Figures from 16 Oct 2026 only", count: 40 });
  assert.deepEqual(states["1y"], { state: "disabled", reason: "No figures before 16 Oct 2026", partial: null, count: 40 });
  assert.equal(states["5y"].state, "disabled");
  // 1Y was asked for: the widest narrower range that can be shown is.
  assert.equal(rangeShown(states, "1y"), "3m");
  assert.equal(rangeShown(states, "1m"), "1m");
});

test("weekdays only: a range that starts on a Sunday is still full (the engine's first day is earlier)", () => {
  const weekdays = series("2026-11-24", 1828, (back) => 80 + back / 1000).filter(([day]) => {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    return weekday !== 0 && weekday !== 6;
  });
  const states = rangeState(history({ points: weekdays, first: "2021-11-01" }));
  for (const range of RANGES) assert.equal(states[range].state, "full", range);
});

test("fewer than 2 points: nothing can be drawn; with 2 in all, 1M can always be chosen", () => {
  const one = rangeState(history({ points: [["2026-11-24", 80]] }));
  for (const range of RANGES) assert.deepEqual([one[range].state, one[range].reason], ["disabled", "Not enough figures to draw"]);
  assert.equal(rangeShown(one, "1y"), null);
  const none = rangeState(history({ points: [] }));
  assert.equal(rangeShown(none, "5y"), null);
  // Two points a year apart: 1M has one of them only, and still can be chosen.
  const apart = history({ points: [["2025-12-01", 70], ["2026-11-24", 80]], first: "2025-12-01" });
  const states = rangeState(apart);
  assert.notEqual(states["1m"].state, "disabled");
  assert.equal(states["3m"].state, "disabled");
  assert.equal(states["3m"].reason, "Not enough figures to draw");
  assert.equal(states["1y"].state, "partial");
  assert.equal(states["5y"].state, "disabled");
  assert.equal(rangeShown(states, "1y"), "1y");
});

// ---------------------------------------------------------------- the summary

test("the summary: last, the change over the range in units and per cent, high and low with their days", () => {
  const made = summary(points([["2025-11-25", 88.6], ["2026-03-02", 101.456], ["2026-06-01", 70.004], ["2026-11-24", 91.8]]), 2)!;
  assert.equal(made.last.day, "2026-11-24");
  assert.equal(made.change, 3.2);
  assert.equal(made.changePct, 3.61);
  assert.equal(made.dir, "up");
  assert.equal(made.high.day, "2026-03-02");
  assert.equal(made.low.day, "2026-06-01");
  assert.equal(changeWords(made, 2).join(" "), "+3.20 (+3.61 %) since 25 Nov 2025");
  assert.equal(pointWords(made.last, 2, "USD/bbl"), "24 Nov 2026: 91.80 USD/bbl");
});

test("the change is the difference of the values AS SHOWN; a change too small to show is \"unchanged\"", () => {
  // 0.92001 and 0.92004 are both 0.9200 at four places.
  const same = summary(points([["2026-11-01", 0.92001], ["2026-11-24", 0.92004]]), 4)!;
  assert.equal(same.change, 0);
  assert.equal(same.dir, "flat");
  assert.equal(changeWords(same, 4).join(" "), "unchanged since 1 Nov 2026");
  // 1.004 and 1.006 are 1.00 and 1.01: a change of 0.01 shows.
  const shown = summary(points([["2026-11-01", 1.004], ["2026-11-24", 1.006]]), 2)!;
  assert.equal(shown.change, 0.01);
  const down = summary(points([["2026-11-01", 150.25], ["2026-11-24", 148]]), 2)!;
  assert.equal(down.dir, "down");
  assert.equal(changeWords(down, 2).join(" "), "-2.25 (-1.50 %) since 1 Nov 2026");
});

test("ties for high and low go to the earliest day; no points, no summary", () => {
  const made = summary(points([["2026-11-01", 5], ["2026-11-02", 7], ["2026-11-03", 7], ["2026-11-04", 5]]), 2)!;
  assert.equal(made.high.day, "2026-11-02");
  assert.equal(made.low.day, "2026-11-01");
  assert.equal(summary([], 2), null);
});

// ---------------------------------------------------------------- the axes

test("the gridlines: 4 to 6 round values that take in every value, with no more places than the figure's", () => {
  for (const [low, high, decimals] of [
    [63.1, 91.8, 2], [0.8812, 0.9512, 4], [140.12, 161.9, 2], [2.101, 2.4, 3], [99.5, 100.5, 2], [7.0901, 7.3, 4],
    [3.3, 3.3, 2], [0.0001, 0.0002, 4], [1200, 98000, 0], [0, 1, 0], [10, 10, 0],
  ] as [number, number, number][]) {
    const ticks = valueTicks(low, high, decimals);
    assert.ok(ticks.values.length >= 2 && ticks.values.length <= 6, `${low}..${high}: ${ticks.values}`);
    assert.ok(ticks.low <= low && ticks.high >= high, `${low}..${high} is not inside ${ticks.low}..${ticks.high}`);
    assert.ok(ticks.places <= decimals, `${low}..${high}: ${ticks.places} places`);
    // Round: every value on a multiple of half the step (50, 70, 90 at a step of 20 is round too).
    const step = ticks.values[1]! - ticks.values[0]!;
    for (const value of ticks.values) assert.ok(Math.abs(Math.round(value / (step / 2)) * (step / 2) - value) < 1e-9, `${value} is not round`);
    // A flat line has room above and below.
    if (low === high) assert.ok(ticks.low < low && ticks.high > high);
  }
  assert.deepEqual(valueTicks(63.1, 91.8, 2).values, [60, 70, 80, 90, 100]);
  assert.deepEqual(valueTicks(0.8812, 0.9512, 4).values, [0.88, 0.9, 0.92, 0.94, 0.96]);
});

test("the scale does not leave a wide empty band under the line (found in review: Brent 59.93 to 128.12 began at 40)", () => {
  const brent = valueTicks(59.93, 128.12, 2);
  assert.deepEqual(brent.values, [50, 70, 90, 110, 130]);
  // Where the plain steps are tighter, they stand.
  assert.deepEqual(valueTicks(41, 119, 2).values, [40, 60, 80, 100, 120]);
  // Never below zero for a figure that is not.
  assert.ok(valueTicks(0.3, 8.5, 2).low >= 0);
  // Over many ranges: the empty room is never more than a step at either end.
  for (let low = 1; low < 200; low += 7.3) {
    for (const width of [3.1, 17, 44, 90]) {
      const ticks = valueTicks(low, low + width, 2);
      const step = ticks.values[1]! - ticks.values[0]!;
      assert.ok(ticks.low <= low + 1e-6 && ticks.high >= low + width - 1e-6, `${low}..${low + width}`);
      assert.ok(low - ticks.low < step + 1e-9 && ticks.high - (low + width) < step + 1e-9, `${low}..${low + width}: ${ticks.values}`);
    }
  }
});

test("most ranges have at least four gridlines", () => {
  for (const [low, high] of [[63.1, 91.8], [76.2, 79.9], [140.12, 161.9], [0.5, 0.95]]) {
    assert.ok(valueTicks(low!, high!, 2).values.length >= 4, `${low}..${high}`);
  }
});

test("the dates: day and month up to 3M, month and year for 1Y, years for 5Y; 3 to 6 of them, inside the range", () => {
  const to = dayNumber("2026-11-24")!;
  const oneMonth = dayTicks(to - 31, to);
  assert.deepEqual(oneMonth.map((tick) => tick.label), ["26 Oct", "2 Nov", "9 Nov", "16 Nov", "23 Nov"]);
  const three = dayTicks(to - 92, to);
  assert.ok(three.length >= 3 && three.length <= 6, three.map((tick) => tick.label).join());
  assert.ok(three.every((tick) => /^(1|15) [A-Z][a-z]{2}$/.test(tick.label)));
  const year = dayTicks(to - 366, to);
  assert.deepEqual(year.map((tick) => tick.label), ["Jan 2026", "Mar 2026", "May 2026", "Jul 2026", "Sep 2026", "Nov 2026"]);
  const five = dayTicks(to - 1827, to);
  assert.deepEqual(five.map((tick) => tick.label), ["2022", "2023", "2024", "2025", "2026"]);
  for (const tick of [...oneMonth, ...three, ...year, ...five]) assert.ok(tick.n >= to - 1827 && tick.n <= to);
  // Narrow room: fewer.
  assert.deepEqual(dayTicks(to - 366, to, 4).map((tick) => tick.label), ["Jan 2026", "Apr 2026", "Jul 2026", "Oct 2026"]);
  assert.ok(dayTicks(to - 1827, to, 3).length <= 3);
  // A range shown in part gets the dates its own length needs: 40 days get Mondays, two years months.
  const forty = dayTicks(to - 39, to);
  assert.ok(forty.length >= 3 && forty.every((tick) => /^\d{1,2} [A-Z][a-z]{2}$/.test(tick.label)), forty.map((tick) => tick.label).join());
  assert.ok(dayTicks(to - 700, to).every((tick) => /^[A-Z][a-z]{2} \d{4}$/.test(tick.label)));
});

test("three New Years in a narrow plot give two dates and the page does not hang (found in review: it looped forever)", () => {
  const from = dayNumber("2023-12-20")!, to = dayNumber("2026-09-01")!;
  assert.deepEqual(dayTicks(from, to, 3).map((tick) => tick.label), ["Jan 2024", "Jan 2025", "Jan 2026"]);
  assert.deepEqual(dayTicks(from, to, 2).map((tick) => tick.label), ["Jan 2024", "Jan 2026"]);
  // Every span of the "months" kind, at every room, ends with 2 to 6 dates inside the span.
  for (let span = 121; span <= 1000; span += 17) {
    for (let most = 0; most <= 7; most++) {
      const ticks = dayTicks(to - span, to, most);
      assert.ok(ticks.length >= 1 && ticks.length <= Math.max(2, Math.min(6, most)), `${span} days, ${most}: ${ticks.length}`);
      assert.ok(ticks.every((tick) => tick.n >= to - span && tick.n <= to));
    }
  }
});

// ---------------------------------------------------------------- the line

const FRAME: Frame = { left: 50, top: 10, width: 400, height: 200, fromN: 0, toN: 1827, low: 60, high: 100 };

test("days go left to right and values bottom to top, inside the frame", () => {
  assert.equal(xOf(FRAME, 0), 50);
  assert.equal(xOf(FRAME, 1827), 450);
  assert.equal(yOf(FRAME, 100), 10);
  assert.equal(yOf(FRAME, 60), 210);
  assert.equal(yOf(FRAME, 80), 110);
  // One day only: in the middle.
  assert.equal(xOf({ ...FRAME, toN: 0 }, 0), 250);
});

test("thousands of points are thinned to at most two per pixel column, and a one-day spike stays", () => {
  const many: ChartPoint[] = Array.from({ length: 1828 }, (_, n) => ({ day: dayOf(n), n, value: n === 900 ? 99 : 80 + Math.sin(n / 10) }));
  const narrow = { ...FRAME, width: 300 };
  const kept = thin(many, narrow);
  assert.ok(kept.length <= 2 * 300 + 2, `${kept.length} points for 300 pixels`);
  assert.ok(kept.length > 300);
  assert.equal(kept[0], many[0]);
  assert.equal(kept.at(-1), many.at(-1));
  assert.ok(kept.some((point) => point.value === 99), "the spike was thinned away");
  for (let index = 1; index < kept.length; index++) assert.ok(kept[index]!.n > kept[index - 1]!.n, "out of order");
  // Few points are left as they are.
  const few = many.slice(0, 200);
  assert.deepEqual(thin(few, narrow), few);
  // The path has one move and a line to every other point.
  const path = pathOf(kept, narrow);
  assert.match(path, /^M50\.0 /);
  assert.equal(path.split("L").length, kept.length);
});

test("the point under the pointer is the one whose day is nearest; the keys move it", () => {
  const some = points([["2026-11-02", 1], ["2026-11-03", 2], ["2026-11-06", 3], ["2026-11-09", 4]]);
  const frame: Frame = { ...FRAME, fromN: some[0]!.n, toN: some.at(-1)!.n };
  assert.equal(nearestIndex(some, frame, 0), 0);
  assert.equal(nearestIndex(some, frame, 9999), 3);
  assert.equal(nearestIndex(some, frame, xOf(frame, some[2]!.n) + 2), 2);
  // Between the 3rd and the 6th, nearer the 3rd.
  assert.equal(nearestIndex(some, frame, xOf(frame, some[1]!.n + 1)), 1);
  assert.equal(nearestIndex(some, frame, xOf(frame, some[1]!.n + 2)), 2);
  assert.equal(nearestIndex([], frame, 100), -1);
  assert.equal(stepFor("ArrowLeft", 5, 100), 4);
  assert.equal(stepFor("ArrowRight", 99, 100), 99);
  assert.equal(stepFor("PageUp", 5, 100), 15);
  assert.equal(stepFor("PageDown", 5, 100), 0);
  assert.equal(stepFor("Home", 50, 100), 0);
  assert.equal(stepFor("End", 50, 100), 99);
  assert.equal(stepFor("PageUp", 0, 5), 1);
  assert.equal(stepFor("Enter", 5, 100), null);
});
