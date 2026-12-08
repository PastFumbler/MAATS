// Tests of a country's card (docs/ARCHITECTURE.md, "Countries", "The card"):
// the checking of what arrives (hostile input too), the flag's address, the
// words of each state of the description, the credit the licence asks for,
// the counts, the news rows and "More". Run with "npm test". Every country,
// word and figure here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  aboutWords, cleanCountryCard, creditWords, dayWords, FETCHING_REFRESH_MS, flagAddress, moreWords, NEWS_AT_MOST,
  NEWS_FIRST, newsRowFacts, newsShown, newsWords, paragraphsOf, planesWords, REFRESH_MS, refreshAfter, shipsWords,
} from "./countrycardlogic";
import { TEST_DATA_WORDS } from "./creditlogic";
import type { CountryCard } from "./protocol";

const NOW = 1_800_000_000;

function newsRow(n: number, why: "in" | "names" = "names", age = n * 60): unknown[] {
  return [`n:fake-press:${n.toString(16).padStart(12, "0")}`, `Made-up headline ${n} about Testland`,
    "Example Shipping Daily", NOW - age, 61.5, 25.25, why];
}

function raw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: "FI", cc: "FI", name: "Testland", label: [25, 62], flag: "fi", lists: "fake",
    about: {
      state: "kept", refreshing: false, old: false, title: "Testland (test)", short: "Made-up country of the test data",
      description: "Testland is made up.\n\nA second paragraph.", shortened: true,
      facts: [["Capital", "Testville"], ["Population", "1,234,567 (2026 estimate)"], ["Currency", "Test crown (TST)"],
        ["Official languages", "Testish, Sampleese"]],
      fetched: "2026-11-30", revision: 42, link: "wikipedia",
    },
    counts: { ships: { on: true, count: 3, held: 120 }, planes: { on: true, count: 1, held: 40 } },
    news: { on: true, count: 2, rows: [newsRow(1, "in"), newsRow(2)] },
    ...over,
  };
}

const card = (over: Record<string, unknown> = {}): CountryCard => cleanCountryCard(raw(over))!;

test("a card is checked: its key and name, the rest made safe", () => {
  const one = card();
  assert.equal(one.key, "FI");
  assert.equal(one.flag, "fi");
  assert.equal(one.about.state, "kept");
  assert.deepEqual(one.about.facts[1], ["Population", "1,234,567 (2026 estimate)"]);
  assert.equal(one.about.description, "Testland is made up.\n\nA second paragraph.");
  assert.equal(one.about.link, "wikipedia");
  assert.equal(one.news.rows.length, 2);
  for (const wrong of [null, 3, "x", [], { ...raw(), key: "fi" }, { ...raw(), key: "A3:<b>" }, { ...raw(), key: "FIN" },
    { ...raw(), name: " " }, { ...raw(), name: 7 }]) {
    assert.equal(cleanCountryCard(wrong), null, JSON.stringify(wrong));
  }
  assert.equal(card({ key: "A3:SOL", cc: null }).key, "A3:SOL");
  assert.equal(card({ cc: "fi" }).cc, null);
  assert.equal(card({ lists: "elsewhere" }).lists, "none");
});

test("a flag is two small letters or nothing: never a path, never an address", () => {
  for (const wrong of ["../x", "FI", "f", "fin", "https://example.org/fi.svg", "fi.svg", 1, null]) {
    assert.equal(card({ flag: wrong }).flag, null, String(wrong));
  }
  assert.equal(flagAddress("fi"), "/assets/flags/fi.svg");
  assert.equal(flagAddress(null), null);
  assert.equal(flagAddress("../../x"), null);
});

test("hostile words come through as plain words, cut to their length", () => {
  const one = card({
    name: "Test\u202eland\u0007",
    about: {
      state: "kept", title: "T".repeat(500), short: "<b>short</b>", description: `${"word ".repeat(400)}\n\n<script>alert(1)</script>`,
      facts: [["Capital", "<img src=x onerror=alert(1)>"], ["bad"], [1, 2], ["", "x"], ...Array(20).fill(["L", "V"])],
      link: "javascript:alert(1)", fetched: "yesterday",
    },
  });
  assert.equal(one.name, "Test land");
  assert.ok(one.about.title!.length <= 120 && one.about.title!.endsWith("…"));
  assert.equal(one.about.short, "<b>short</b>");                    // words, shown with textContent
  assert.ok(one.about.description!.length <= 1200);
  assert.deepEqual(one.about.facts[0], ["Capital", "<img src=x onerror=alert(1)>"]);
  assert.ok(one.about.facts.length <= 8);
  assert.equal(one.about.link, null);
  assert.equal(one.about.fetched, null);
});

test("each state keeps only what belongs to it", () => {
  assert.deepEqual(card({ about: { state: "fetching", title: "x", description: "y", facts: [["a", "b"]] } }).about, {
    state: "fetching", why: null, old: false, refreshing: false, title: null, short: null, description: null,
    shortened: false, facts: [], fetched: null, link: null, made_up: false,
  });
  const failed = card({ about: { state: "failed", why: "Wikipedia could not be reached (no internet?)." } }).about;
  assert.equal(failed.why, "Wikipedia could not be reached (no internet?).");
  assert.equal(card({ about: { state: "nonsense" } }).about.state, "failed");
  assert.equal(card({ about: null }).about.state, "failed");
});

test("the words of each state of the description", () => {
  assert.equal(aboutWords(card().about), null);
  assert.match(aboutWords(card({ about: { state: "fetching" } }).about)!, /^Reading this country's article on Wikipedia/);
  assert.equal(aboutWords(card({ about: { state: "failed", why: "Wikipedia could not be reached (no internet?)." } }).about),
    "No description yet: Wikipedia could not be reached (no internet?). It is read once, then kept on this PC.");
  assert.equal(aboutWords(card({ about: { state: "none" } }).about), "Wikipedia has no article for this place.");
  assert.equal(aboutWords(card({ about: { state: "off" } }).about), "No descriptions with this data source.");
  assert.match(aboutWords(card({ about: { ...(raw().about as object), old: true, refreshing: true } }).about)!, /read again/);
  assert.match(aboutWords(card({ about: { ...(raw().about as object), old: true } }).about)!, /over 30 days old/);
});

test("the credit names the article, its authors, the licence and the change", () => {
  assert.equal(creditWords(card().about),
    'From the Wikipedia article "Testland (test)" by its contributors, read 30 November 2026 '
    + "(shortened, footnotes left out). Licence: CC BY-SA 4.0.");
  assert.equal(creditWords(card({ about: { state: "fetching" } }).about), null);
  assert.equal(creditWords(card({ about: { state: "none" } }).about), null);
  assert.equal(card().about.made_up, false);
  assert.equal(dayWords("2026-01-02"), "2 January 2026");
});

test("made-up words are credited as test data, never to Wikipedia, with no article to open", () => {
  const made = card({ about: { ...(raw().about as object), made_up: true, link: "wikipedia" } }).about;
  assert.equal(made.made_up, true);
  assert.equal(made.link, null);
  assert.equal(creditWords(made), TEST_DATA_WORDS);
  assert.equal(card({ about: { state: "failed", made_up: true } }).about.made_up, false);
  assert.equal(dayWords("not a day"), "not a day");
});

test("the description's paragraphs", () => {
  assert.deepEqual(paragraphsOf("One.\n\nTwo."), ["One.", "Two."]);
  assert.deepEqual(paragraphsOf(null), []);
  // Spaces and odd line breaks inside a paragraph are made plain.
  assert.equal(card({ about: { state: "kept", title: "T", description: "One\nline.\n \n\nTwo   words." } }).about.description,
    "One line.\n\nTwo words.");
});

test("the counts: ships of its flag, planes of its register; why nothing is counted", () => {
  assert.equal(shipsWords(card()), "Ships: 3 of the 120 ships held fly its flag.");
  assert.equal(planesWords(card()), "Planes: 1 of the 40 planes held are registered here.");
  const off = card({ counts: { ships: { on: false, count: 9, held: 9 }, planes: { on: false } } });
  assert.equal(shipsWords(off), "Ships: the Ships layer is off.");
  assert.equal(planesWords(off), "Planes: the Planes layer is off.");
  assert.deepEqual(off.counts.ships, { on: false, count: 0, held: 0 });
  const none = card({ key: "A3:SOL", cc: null });
  assert.equal(shipsWords(none), "Ships: no flag of its own to count.");
  assert.equal(planesWords(none), "Planes: no register of its own to count.");
  // A count is never more than those held, nor below nought.
  assert.deepEqual(card({ counts: { ships: { on: true, count: 50, held: 2 }, planes: { on: true, count: -1, held: "x" } } })
    .counts, { ships: { on: true, count: 2, held: 2 }, planes: { on: true, count: 0, held: 0 } });
  assert.equal(shipsWords(card({ counts: { ships: { on: true, count: 1, held: 1 }, planes: { on: true } } })),
    "Ships: 1 of the 1 ship held fly its flag.");
});

test("the news: newest first, checked rows, a few then More", () => {
  const rows = Array.from({ length: 40 }, (_, n) => newsRow(n + 1, "names", (40 - n) * 60));
  const one = card({ news: { on: true, count: 57, rows: [...rows, ["n:bad", "x"], newsRow(3), [...newsRow(99).slice(0, 4), 95, 0, "in"],
    [...newsRow(98).slice(0, 6), "near"]] } });
  assert.equal(one.news.rows.length, NEWS_AT_MOST);
  assert.equal(one.news.count, 57);
  const times = one.news.rows.map((row) => row[3]);
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal(new Set(one.news.rows.map((row) => row[0])).size, NEWS_AT_MOST);
  assert.equal(newsShown(one.news.rows, false).length, NEWS_FIRST);
  assert.equal(newsShown(one.news.rows, true).length, NEWS_AT_MOST);
  assert.equal(moreWords(one.news), `More (${NEWS_AT_MOST - NEWS_FIRST})`);
  assert.equal(moreWords(card().news), null);
  assert.equal(newsWords(one.news), "57 news items held name this country or lie in it, newest first.");
  assert.equal(newsWords(card({ news: { on: true, count: 0, rows: [] } }).news), "No news held names this country or lies in it.");
  assert.equal(newsWords(card({ news: { on: true, count: 1, rows: [newsRow(1)] } }).news),
    "1 news item held names this country or lies in it.");
  const off = card({ news: { on: false, count: 4, rows: [newsRow(1)] } });
  assert.deepEqual(off.news, { on: false, count: 0, rows: [] });
  assert.match(newsWords(off.news), /^Turn on the News layer/);
  const first = card().news.rows[0]!;
  assert.equal(newsRowFacts(first, "1 min ago"), "Example Shipping Daily · 1 min ago · in it");
  assert.equal(newsRowFacts(card().news.rows[1]!, "2 min ago"), "Example Shipping Daily · 2 min ago · names it");
});

test("an open card is asked again soon only while its article is being read", () => {
  assert.equal(refreshAfter(card()), REFRESH_MS);
  assert.equal(refreshAfter(card({ about: { state: "fetching" } })), FETCHING_REFRESH_MS);
  assert.equal(refreshAfter(card({ about: { ...(raw().about as object), old: true, refreshing: true } })), FETCHING_REFRESH_MS);
  assert.equal(refreshAfter(null), REFRESH_MS);
});
