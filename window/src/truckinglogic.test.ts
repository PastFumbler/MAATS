// US trucking in the News tab: the words, the check of the engine's answer and which sources are on
// (truckinglogic.ts). Run with "npm test". Every headline, number and name here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { creditedNews } from "./newslogic";
import type { Figure, SourceStatus } from "./protocol";
import { newsGroupOf, newsGroups, TRUCKING_NEWS } from "./settingslogic";
import {
  blockWanted, cleanTrucking, DIESEL_MISSING_WORDS, dieselWords, EMPTY_WORDS, FAILED_WORDS, foldWords, LOADING_WORDS,
  moreWords, noteWords, OLD_WORDS, ROWS_FIRST, STALE_WORDS, statusWords, TITLE_WORDS, truckingOn,
} from "./truckinglogic";

function figure(more: Partial<Figure> = {}): Figure {
  return {
    id: "diesel-retail", short: "US diesel", name: "US diesel at the pump, weekly average", group: "energy",
    value: 4.786, unit: "USD a gallon", decimals: 3, previous: 5.015, previous_date: "2026-12-14",
    change: -0.229, change_pct: -4.57, date: "2026-12-21", age_days: 2, age: "new",
    credit: "Source: U.S. Energy Information Administration (22 Dec 2026)",
    credit_link: "https://www.eia.gov/petroleum/gasdiesel/", source: "U.S. EIA", source_id: "diesel-retail",
    note: "Average pump price of No. 2 diesel across the US, all taxes included.", ...more,
  };
}

const ROW = {
  id: "n:fake-trucking:0000000000f1", kind: "press", title: "Made-up snow closes a road near Testtown",
  source: "Example Road Freight News", source_id: "fake-trucking", also: [], published: 1798020000,
  data_date: null, tags: ["weather", "closure"], severity: 1, lat: 41.14, lon: -104.82, place: "Testtown",
  located: "headline", ping: true, link_site: "trucking.example.com", sinking: false, placement: null,
  ship_id: null, ship_name: null, ship_ts: null, read: false, symbol: "closure", storm_name: null,
};

function source(id: string, optIn = false, count = 0, state: SourceStatus["state"] = "live"): SourceStatus {
  return { id, label: id, kind: "news", state, detail: "", count, age: null, credit: "Made-up credit", link: "",
    credit_detail: "", opt_in: optIn };
}

test("the diesel line: three places, the week, the change and an old figure", () => {
  const said = dieselWords(figure(), "2026-12-23");
  assert.equal(said.line, "US diesel $4.786 a gallon, 21 Dec");
  assert.deepEqual([said.change, said.direction, said.old], ["down 0.229 on the week before", "down", false]);
  assert.equal(said.tip, "Average pump price of No. 2 diesel across the US, all taxes included, for Monday "
    + "21 December 2026. Source: U.S. Energy Information Administration (22 Dec 2026). EIA publishes it once a "
    + "week. This is not the wholesale diesel price in the markets ribbon.");
  assert.equal(dieselWords(figure({ change: 0.05 }), "2026-12-23").change, "up 0.050 on the week before");
  assert.equal(dieselWords(figure({ change: 0 }), "2026-12-23").change, "no change on the week before");
  assert.equal(dieselWords(figure({ change: null, previous: null }), "2026-12-23").change, "");
  const old = dieselWords(figure({ age: "old", age_days: 15 }), "2026-12-23");
  assert.equal(old.line, `US diesel $4.786 a gallon, 21 Dec${OLD_WORDS}`);
  assert.equal(OLD_WORDS, " (no newer figure from EIA yet)");
  assert.equal(dieselWords(figure(), "2027-01-02").line, "US diesel $4.786 a gallon, 21 Dec 2026");
  assert.equal(DIESEL_MISSING_WORDS, "US diesel price: not available at present.");
});

test("the engine's answer is checked before anything is shown", () => {
  const answer = { on: true, rev: 3, total: 1, group: "trucking", items: [ROW, { ...ROW, id: "bad" }],
    tags: [], oil: null, diesel: figure() };
  const clean = cleanTrucking(answer)!;
  assert.deepEqual([clean.on, clean.rev, clean.total, clean.rows.length], [true, 3, 1, 1]);
  assert.equal(clean.rows[0]!.title, "Made-up snow closes a road near Testtown");
  assert.equal(clean.diesel!.value, 4.786);
  // Not the trucking answer at all; or a figure that is no diesel price.
  assert.equal(cleanTrucking({ ...answer, group: undefined }), null);
  assert.equal(cleanTrucking(null), null);
  assert.equal(cleanTrucking({ ...answer, diesel: { ...figure(), value: "4.786" } })!.diesel, null);
  assert.equal(cleanTrucking({ ...answer, diesel: { ...figure(), unit: "EUR" } })!.diesel, null);
  assert.equal(cleanTrucking({ ...answer, diesel: { ...figure(), credit_link: "http://example.com/" } })!
    .diesel!.credit_link, null);
  // The answer while the layer is off: nothing, and no figure.
  assert.deepEqual(cleanTrucking({ on: false, rev: 0, total: 0, items: [], tags: [], oil: null, group: "trucking",
    diesel: null }), { on: false, rev: 0, total: 0, rows: [], diesel: null });
});

test("which sources are on, the note, and when the block shows", () => {
  const sources = [source("press-land-line"), source("fmcsa"), source("diesel-retail"), source("press-gcaptain"),
    source("fake-trucking", true), source("fake-diesel", true)];
  const on = truckingOn(sources, [], []);
  assert.deepEqual(on, { stories: ["press-land-line", "fmcsa"], diesel: true });
  assert.equal(noteWords(on.stories),
    "From Land Line and FMCSA rules (Federal Register). Choose sources in Settings, News, US trucking.");
  assert.equal(noteWords(["press-land-line"]), "From Land Line. Choose sources in Settings, News, US trucking.");
  assert.equal(noteWords([]), "Choose sources in Settings, News, US trucking.");
  assert.deepEqual(truckingOn(sources, ["press-land-line", "fmcsa"], ["fake-diesel"]),
    { stories: [], diesel: true });
  const none = truckingOn(sources, ["press-land-line", "fmcsa", "diesel-retail"], []);
  assert.deepEqual(none, { stories: [], diesel: false });
  assert.equal(blockWanted(none), false);
  assert.equal(blockWanted({ stories: [], diesel: true }), true);
});

test("the plain words of the block", () => {
  assert.equal(TITLE_WORDS, "US trucking");
  assert.equal(foldWords(6, false), "Show (6)");
  assert.equal(foldWords(6, true), "Hide");
  assert.equal(foldWords(0, false), "Show (0)");
  // Nothing known yet (no answer held): no count, never "Show (0)".
  assert.equal(foldWords(null, false), "Show");
  assert.equal(foldWords(null, true), "Hide");
  assert.equal(ROWS_FIRST, 8);
  assert.equal(moreWords(8, false), "");
  assert.equal(moreWords(14, false), "Show all 14");
  assert.equal(moreWords(14, true), "Show fewer");
  assert.equal(EMPTY_WORDS, "No US trucking stories at present.");
  assert.equal(FAILED_WORDS, "The engine did not answer. It will try again.");
  assert.equal(STALE_WORDS, "The engine did not answer, so this may be out of date. It will try again.");
  for (const words of [EMPTY_WORDS, FAILED_WORDS, LOADING_WORDS.replace(/…$/, "."), STALE_WORDS, DIESEL_MISSING_WORDS,
    noteWords(["fmcsa"])]) {
    assert.match(words, /\.$/);
  }
});

test("the line under the heading: looking, not answering, out of date, or nothing", () => {
  // Nothing held yet: looking, or the engine did not answer.
  assert.equal(statusWords(false, false), LOADING_WORDS);
  assert.equal(statusWords(false, true), FAILED_WORDS);
  // Held: nothing to say, unless a later ask failed and what is shown may be old.
  assert.equal(statusWords(true, false), "");
  assert.equal(statusWords(true, true), STALE_WORDS);
});

test("Settings: the US trucking group, after the regional news", () => {
  assert.deepEqual(TRUCKING_NEWS, ["press-land-line", "fmcsa", "diesel-retail", "fake-trucking", "fake-diesel"]);
  for (const id of ["press-land-line", "fmcsa", "diesel-retail", "fake-trucking", "fake-diesel"]) {
    assert.equal(newsGroupOf(id), "trucking");
  }
  // Transport Topics stays in the trade press, off at first.
  assert.equal(newsGroupOf("press-transport-topics"), "press");
  const groups = newsGroups([source("press-gcaptain"), source("press-ukrinform"), source("press-land-line"),
    source("fmcsa"), source("diesel-retail"), source("usgs")], ["diesel-retail"], []);
  assert.deepEqual(groups.map((group) => group.heading),
    ["Trade press", "Regional and local news", "US trucking", "Official alerts"]);
  const trucking = groups[2]!;
  assert.deepEqual(trucking.rows.map((row) => [row.id, row.name, row.on]), [
    ["press-land-line", "press-land-line", true], ["fmcsa", "FMCSA rules (Federal Register)", true],
    ["diesel-retail", "US diesel price (EIA)", false]]);
  assert.match(trucking.note, /^Road freight news for the United States, .* get a pin on the map\. .*\.$/);
  assert.match(trucking.rows[1]!.note, /^Official US trucking rules .*US government work, free to use\.$/);
  assert.match(trucking.rows[2]!.note,
    /^Off at first: when it was checked, its website turned plain requests away \(HTTP 403\), so it may not answer this app\. The weekly average pump price of diesel .*free to use with credit\.$/);
  assert.match(trucking.rows[0]!.note, /terms could not be found/);
});

test("the credits name the FMCSA rules and the diesel price when they hold something", () => {
  const credited = creditedNews([source("fmcsa", false, 4), source("diesel-retail", false, 1),
    source("press-land-line", false, 10), source("eia", false, 0, "off")]);
  assert.deepEqual(credited.map((one) => one.id), ["fmcsa", "diesel-retail"]);
});
