// Tests of what the credits panel lists. Run with "npm test".
// Every source, name, credit and address here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  articleAddress, countryRows, CREDIT_GROUPS, creditGroups, creditsKey, FLAGS_LINK, FLAGS_WORDS, FOLD_ABOVE, isCreditGroup,
  MOON_LICENCE_LINK, MOON_LINK, MOON_WORDS, placeRows, PLATES_CREDIT_WORDS, PLATES_LINK, SATELLITE_LINK,
  SATELLITE_STRIP_WORDS, SATELLITE_WORDS, SEABED_WORDS, SERVER_DELIVERED_WORDS, serverCreditLines, siteWords,
  STARS_LICENCE_LINK, STARS_LINK, STARS_WORDS, TEST_DATA_WORDS, WIKIPEDIA_LICENCE_LINK, wordsAndLinks,
} from "./creditlogic";
import type { CountryCredit, CreditGroup, CreditLine, PhotoShown } from "./creditlogic";
import type { Layers, Places, ServerPack, SourceStatus } from "./protocol";

const OFF: Layers = {
  ships: false, planes: false, cameras: false, weather: false, news: false, markets: false, races: false,
};

function source(id: string, kind: SourceStatus["kind"], more: Partial<SourceStatus> = {}): SourceStatus {
  return {
    id, label: `Label of ${id}`, kind, state: "live", detail: "", count: 3, age: 5,
    credit: `Credit of ${id}`, link: `https://${id}.example.org/terms`, credit_detail: `The full credit of ${id}.`, ...more,
  };
}

const groupsOf = (layers: Partial<Layers>, sources: SourceStatus[], camerasInView: string[] = [],
  photo: PhotoShown | null = null, places?: Places, country: CountryCredit | null = null): CreditGroup[] =>
  creditGroups({ state: { layers: { ...OFF, ...layers }, sources, places }, camerasInView, photo, country });

/** A made-up country card on show. */
const COUNTRY: CountryCredit = { key: "FI", name: "Testland", title: "Testland (test)", shortened: true, flag: true };

/** Made-up place lists, as GET /api/state would give them. */
const PLACES: Places = {
  lists: "full", built: "2026-01-02T03:04:05Z",
  credits: [
    { id: "geonames", credit: "Example Names", link: "https://names.example.org/", licence: "CC BY 4.0",
      credit_detail: "Town and city names: Example Names (names.example.org), licence CC BY 4.0" },
    { id: "wikidata", credit: "Example Codes", link: "https://codes.example.org/", licence: "CC0",
      credit_detail: "Port codes: Example Codes, CC0" },
  ],
};
const names = (groups: CreditGroup[]): string[] => groups.map((group) => group.name);
const lines = (group: CreditGroup | undefined): CreditLine[] =>
  (group?.rows ?? []).filter((row): row is CreditLine => !("head" in row));
const heads = (group: CreditGroup | undefined): string[] =>
  (group?.rows ?? []).flatMap((row) => ("head" in row ? [row.head] : []));
const find = (groups: CreditGroup[], name: string): CreditGroup | undefined => groups.find((group) => group.name === name);

test("with nothing on, the map is credited and nothing else", () => {
  const groups = groupsOf({}, [source("a", "ships", { state: "off" }), source("m", "markets", { state: "off" })]);
  assert.deepEqual(names(groups), ["map"]);
  assert.deepEqual(lines(groups[0]).map((line) => [line.source, line.words, line.link]), [
    ["openstreetmap", "© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
    ["protomaps", "Protomaps", "https://protomaps.com/"],
  ]);
  assert.equal(groups[0]?.heading, "Map");
});

test("the groups come in the fixed order, each only when it has something to say", () => {
  const sources = [
    source("a", "advisories"), source("h", "hazards"), source("r", "races"), source("m", "markets"), source("n", "news"), source("w", "weather"),
    source("c", "cameras"), source("p", "planes"), source("s", "ships"), source("g", "fromspace"),
  ];
  const photo = { id: "s:1", credit: "Photo: Ada Example", licence: null, licence_link: null, source: "Example Photos" };
  const groups = groupsOf({ ships: true, planes: true, cameras: true, weather: true, news: true, markets: true, races: true,
    hazards: true, advisories: true, clouds: true }, sources, [], photo, PLACES, COUNTRY);
  assert.deepEqual(names(groups), [...CREDIT_GROUPS]);
  assert.deepEqual(groups.map((group) => group.heading),
    ["Map", "Ships", "Planes", "Cameras", "Weather", "From satellites", "Photos", "News", "Markets", "Races", "Hazards",
      "Travel advice", "Places", "Countries"]);
  // Cameras, news and markets only while their layer is on, whatever their sources say.
  assert.deepEqual(names(groupsOf({ ships: true }, sources, [], photo)),
    ["map", "ships", "planes", "weather", "fromspace", "photos"]);
  assert.ok(isCreditGroup("markets") && !isCreditGroup("oil") && !isCreditGroup(undefined));
});

test("a feed is credited in full, with the link its terms ask for", () => {
  const groups = groupsOf({ ships: true }, [
    source("openexample", "ships"),
    source("plain", "ships", { credit_detail: "", link: "http://plain.example.org/" }),
    source("silent", "ships", { credit: "" }),
    source("resting", "ships", { state: "off" }),
    source("failing", "ships", { state: "error" }),
  ]);
  assert.deepEqual(lines(find(groups, "ships")).map((line) => [line.source, line.words, line.link, line.linkWords]), [
    ["openexample", "The full credit of openexample.", "https://openexample.example.org/terms", "openexample.example.org/terms"],
    // No full wording: the short credit. An address that is not https: plain words, no link.
    ["plain", "Credit of plain", null, ""],
    // A source that did not answer is still one whose data may be on show: it stays credited.
    ["failing", "The full credit of failing.", "https://failing.example.org/terms", "failing.example.org/terms"],
  ]);
});

test("made-up sources say so in one line, with no link", () => {
  const groups = groupsOf({ ships: true, planes: true, news: true, markets: true }, [
    source("fake", "ships", { credit: "", link: "", credit_detail: "" }),
    source("fake-planes", "planes", { credit: "", link: "", credit_detail: "" }),
    source("fake-press", "news", { credit: "" }), source("fake-alerts", "news", { credit: "" }),
    source("fake-markets", "markets", { credit: "", count: 10 }),
  ]);
  for (const [name, id] of [["ships", "fake"], ["planes", "fake-planes"], ["news", "fake-press"], ["markets", "fake-markets"]]) {
    assert.deepEqual(find(groups, name!)?.rows, [{ source: id, words: TEST_DATA_WORDS, link: null, linkWords: "" }], name);
  }
  assert.equal(TEST_DATA_WORDS, "Test data: made up by Planeteer - MAATS, from nobody.");
  // A made-up source that is off says nothing.
  assert.deepEqual(names(groupsOf({ markets: true }, [source("fake-markets", "markets", { state: "off" })])), ["map"]);
});

test("cameras: those in view first, each with its licence", () => {
  const sources = [
    source("far", "cameras", { licence: "CC BY 4.0" }), source("near", "cameras", { licence: "Example terms" }),
    source("unused", "cameras", { state: "off" }), source("nameless", "cameras", { credit: "" }),
  ];
  const cameras = find(groupsOf({ cameras: true }, sources, ["near", "unused"]), "cameras");
  assert.deepEqual(cameras?.rows.map((row) => ("head" in row ? row.head : [row.source, row.words, row.licence, row.inView])), [
    "In view now", ["near", "Credit of near", "Example terms", true],
    "Other sources in use", ["far", "Credit of far", "CC BY 4.0", undefined],
  ]);
  // None in view (and few of them): no headings at all. All in view: only the first.
  assert.deepEqual(heads(find(groupsOf({ cameras: true }, sources, []), "cameras")), []);
  assert.deepEqual(heads(find(groupsOf({ cameras: true }, sources, ["near", "far"]), "cameras")), ["In view now"]);
  assert.equal(find(groupsOf({ cameras: false }, sources, ["near"]), "cameras"), undefined);
});

test("cameras: a long list of sources with nothing on the map is folded behind its heading", () => {
  const many = Array.from({ length: 23 }, (_, n) => source(`far-${n}`, "cameras"));
  const rowsOf = (inView: string[], sources: SourceStatus[]) =>
    find(groupsOf({ cameras: true }, sources, inView), "cameras")?.rows.filter((row) => "head" in row);
  // Three in view, 23 others: the others are under one heading that says how many it folds away.
  const near = ["a", "b", "c"].map((id) => source(id, "cameras"));
  assert.deepEqual(rowsOf(["a", "b", "c"], [...near, ...many]),
    [{ head: "In view now" }, { head: "Other sources in use", fold: 23 }]);
  // Every line is still there, after its heading: folding hides, it never leaves a credit out.
  const all = find(groupsOf({ cameras: true }, [...near, ...many], ["a", "b", "c"]), "cameras")?.rows ?? [];
  assert.equal(all.length, 2 + 3 + 23);
  assert.deepEqual(lines({ name: "cameras", heading: "", rows: all.slice(5) }).map((line) => line.source),
    many.map((one) => one.id));
  // None on the map (zoomed out): the long list is folded too, under words that say why.
  assert.deepEqual(rowsOf([], many), [{ head: "Sources in use, none on the map now", fold: 23 }]);
  // A short list is not worth a click: it is shown as it is.
  assert.equal(FOLD_ABOVE, 3);
  assert.deepEqual(rowsOf(["a"], [...near, ...many.slice(0, 1)]), [{ head: "In view now" }, { head: "Other sources in use" }]);
  assert.deepEqual(rowsOf([], near), []);
  assert.deepEqual(rowsOf([], many.slice(0, 4)), [{ head: "Sources in use, none on the map now", fold: 4 }]);
});

test("a web address inside a credit's words becomes a link, and only an https one", () => {
  // (As a ship source credits those it has its data from: the address must be a link.)
  assert.deepEqual(wordsAndLinks("Ship positions: Example AIS, with data from: Example Hub (https://www.hub.example.org); Example Coast (https://coast.example.org/ais/)."), [
    { text: "Ship positions: Example AIS, with data from: Example Hub (", link: null },
    { text: "hub.example.org", link: "https://www.hub.example.org" },
    { text: "); Example Coast (", link: null },
    { text: "coast.example.org/ais", link: "https://coast.example.org/ais/" },
    { text: ").", link: null },
  ]);
  // The full stop that ends the sentence is not part of the address.
  assert.deepEqual(wordsAndLinks("See https://example.org/terms."), [
    { text: "See ", link: null }, { text: "example.org/terms", link: "https://example.org/terms" }, { text: ".", link: null }]);
  // Nothing but https, and plain words stay one piece.
  for (const plain of ["Weather data by Example-Meteo", "See http://example.org/ and javascript:alert(1)", "www.example.org", ""]) {
    assert.deepEqual(wordsAndLinks(plain), plain ? [{ text: plain, link: null }] : []);
  }
  // Markup in a credit is words: nothing of it is taken into an address.
  assert.deepEqual(wordsAndLinks('<a href="https://example.org/x">y</a>').map((part) => part.link),
    [null, "https://example.org/x", null]);
});

test("news: the official sources that hold items in full, then the publishers by name", () => {
  const sources = [
    source("example-alerts", "news"), source("example-empty", "news", { count: 0 }),
    source("press-daily", "news", { label: "Example Daily", credit: "Example Daily", link: "https://daily.example.com/" }),
    source("press-quiet", "news", { count: 0 }), source("press-off", "news", { state: "off" }),
  ];
  const news = find(groupsOf({ news: true }, sources), "news");
  assert.deepEqual(news?.rows.map((row) => ("head" in row ? row.head : [row.source, row.words, row.linkWords])), [
    ["example-alerts", "The full credit of example-alerts.", "example-alerts.example.org/terms"],
    "Headlines from:", ["press-daily", "Example Daily", "daily.example.com"],
  ]);
  assert.equal(find(groupsOf({ news: false }, sources), "news"), undefined);
  // Only publishers: the heading and their names.
  assert.deepEqual(heads(find(groupsOf({ news: true }, sources.slice(2)), "news")), ["Headlines from:"]);
});

test("news: a regional publisher is named with the others; the tsunami and EONET sources give their full credit", () => {
  const tsunamiWords = "Tsunami messages: NOAA/NWS Pacific Tsunami Warning Center and National Tsunami Warning Center "
    + "(public domain). For what to do where you are, follow your local authorities.";
  const eonetWords = "Natural events in the News list: NASA's Earth Observatory Natural Event Tracker (EONET), read for "
    + "the whole world. A point far from the place its title names is left out. Planeteer - MAATS is not endorsed by NASA.";
  const sources = [
    source("tsunami", "news", { credit: "NOAA/NWS", link: "https://www.tsunami.gov/", credit_detail: tsunamiWords, count: 2 }),
    source("eonet", "news", { credit: "NASA EONET", link: "https://eonet.gsfc.nasa.gov/", credit_detail: eonetWords, count: 2 }),
    source("press-ukrinform", "news", { label: "Ukrinform", credit: "Ukrinform", link: "https://www.ukrinform.net/" }),
    source("press-bangkok-post", "news", { label: "Bangkok Post", credit: "Bangkok Post", state: "off", count: 0 }),
  ];
  const news = find(groupsOf({ news: true }, sources), "news");
  assert.deepEqual(news?.rows.map((row) => ("head" in row ? row.head : [row.source, row.words])), [
    ["tsunami", tsunamiWords], ["eonet", eonetWords], "Headlines from:", ["press-ukrinform", "Ukrinform"],
  ]);
});

test("markets: each source in use, in full, only while the layer is on", () => {
  const sources = [source("example-prices", "markets"), source("example-rates", "markets", { state: "error", count: 0 }),
    source("example-off", "markets", { state: "off" })];
  assert.deepEqual(lines(find(groupsOf({ markets: true }, sources), "markets")).map((line) => line.source),
    ["example-prices", "example-rates"]);
  assert.equal(find(groupsOf({}, sources), "markets"), undefined);
});

test("races: each source in use, in its full words, only while the layer is on; made-up races say so", () => {
  const notice = "Race calendars: example data (calendar.example.org), MIT licence, Copyright (c) 2021 A. Example.";
  const sources = [
    source("example-calendar", "races", { credit_detail: notice, link: "https://calendar.example.org/" }),
    source("example-typed", "races", { link: "", credit_detail: "Race dates typed from each series' own published calendar." }),
    source("example-video", "races", { state: "off" }),
  ];
  const group = find(groupsOf({ races: true }, sources), "races");
  assert.equal(group?.heading, "Races");
  assert.deepEqual(lines(group).map((line) => [line.source, line.words, line.link]), [
    ["example-calendar", notice, "https://calendar.example.org/"],
    ["example-typed", "Race dates typed from each series' own published calendar.", null],
  ]);
  assert.equal(find(groupsOf({}, sources), "races"), undefined);
  const fake = find(groupsOf({ races: true }, [source("fake-races", "races", { credit: "" })]), "races");
  assert.deepEqual(lines(fake).map((line) => line.words), [TEST_DATA_WORDS]);
  // The results' licence is named and linked (https only); a calendar without one has neither.
  const results = (link: string) => lines(find(groupsOf({ races: true }, [
    source("example-results", "races", { licence: "CC BY-NC-SA 4.0", licence_link: link }),
    source("example-calendar", "races"),
  ]), "races")).map((line) => [line.source, line.licence, line.licenceLink]);
  assert.deepEqual(results("https://licences.example.org/by-nc-sa/4.0/"), [
    ["example-results", "CC BY-NC-SA 4.0", "https://licences.example.org/by-nc-sa/4.0/"],
    ["example-calendar", undefined, undefined],
  ]);
  assert.deepEqual(results("http://licences.example.org/by-nc-sa/4.0/")[0], ["example-results", "CC BY-NC-SA 4.0", null]);
});

test("the photo on show: its credit, its licence, and the way to its page", () => {
  const photo = {
    id: "p:abc123", credit: "Photo: Ada Example / Example Photos", licence: "CC BY-SA 4.0",
    licence_link: "https://licences.example.org/by-sa/4.0/", source: "Example Photos",
    page: "https://photos.example.org/photo/1",
  };
  assert.deepEqual(find(groupsOf({}, [], [], photo), "photos")?.rows, [{
    source: "Example Photos", words: "Photo: Ada Example / Example Photos", link: "https://photos.example.org/photo/1",
    linkWords: "The photo's page at Example Photos", photoOf: "p:abc123", licence: "CC BY-SA 4.0",
    licenceLink: "https://licences.example.org/by-sa/4.0/",
  }]);
  // No page, a licence address that is not https: plain words, with the service named.
  const plain = lines(find(groupsOf({}, [], [], { ...photo, page: null, licence_link: "http://licences.example.org/" }), "photos"))[0];
  assert.deepEqual([plain?.words, plain?.link, plain?.licenceLink],
    ["Photo: Ada Example / Example Photos (Example Photos)", null, null]);
  assert.equal(find(groupsOf({}, [], [], null), "photos"), undefined);
  assert.equal(find(groupsOf({}, [], [], { ...photo, credit: "" }), "photos"), undefined);
});

test("an address is written short on its link", () => {
  assert.equal(siteWords("https://www.example.org/"), "example.org");
  assert.equal(siteWords("https://example.org/ais/#license"), "example.org/ais");
  assert.equal(siteWords("https://www.example.org/stats/policy_and_exchange_rates/euro_reference/index.en.html"), "example.org");
  assert.equal(siteWords("https://example.org/C%C3%B4te"), "example.org/Côte");
});

test("the key changes exactly when the panel would look different", () => {
  const sources = [source("a", "ships")];
  assert.equal(creditsKey(groupsOf({ ships: true }, sources)), creditsKey(groupsOf({ ships: true },
    [source("a", "ships", { count: 99, age: 50, detail: "something else" })])));
  assert.notEqual(creditsKey(groupsOf({ ships: true }, sources)),
    creditsKey(groupsOf({ ships: true }, [source("a", "ships", { credit_detail: "Other words." })])));
});

test("places: each credit of the place lists in full, with its licence and link, while the Ships layer is on", () => {
  const places = find(groupsOf({ ships: true }, [], [], null, PLACES), "places");
  assert.equal(places?.heading, "Places");
  assert.deepEqual(places?.rows, [
    { source: "geonames", words: "Town and city names: Example Names (names.example.org), licence CC BY 4.0",
      link: "https://names.example.org/", linkWords: "names.example.org", licence: "CC BY 4.0" },
    { source: "wikidata", words: "Port codes: Example Codes, CC0", link: "https://codes.example.org/",
      linkWords: "codes.example.org", licence: "CC0" },
  ]);
  // The group comes last, after Markets.
  assert.deepEqual(names(groupsOf({ ships: true, markets: true }, [source("m", "markets")], [], null, PLACES)),
    ["map", "markets", "places"]);
  // Ships off, no lists, or an engine that does not say: no group.
  assert.equal(find(groupsOf({ planes: true }, [], [], null, PLACES), "places"), undefined);
  assert.equal(find(groupsOf({ ships: true }, [], [], null, { lists: "none", built: null, credits: [] }), "places"), undefined);
  assert.equal(find(groupsOf({ ships: true }, []), "places"), undefined);
  assert.ok(isCreditGroup("places"));
});

test("places: the made-up list says so in one line; odd credits are left out, never shown half", () => {
  assert.deepEqual(placeRows({ lists: "fake", built: null,
    credits: [{ id: "fake-places", credit: "", link: "", licence: null, credit_detail: "" }] }),
  [{ source: "fake-places", words: TEST_DATA_WORDS, link: null, linkWords: "" }]);
  const odd = placeRows({ lists: "full", built: null, credits: [
    { id: "plain", credit: "Plain Names", link: "http://plain.example.org/", licence: null, credit_detail: "" },
    { id: "empty", credit: "", link: "https://empty.example.org/", licence: "CC0", credit_detail: "" },
    null, { credit: "No id" }, "words",
  ] as unknown as Places["credits"] });
  // No full wording: the short credit; an address that is not https: no link; no licence: none said.
  assert.deepEqual(odd, [{ source: "plain", words: "Plain Names", link: null, linkWords: "" }]);
  assert.deepEqual(placeRows(null), []);
  assert.deepEqual(placeRows({ lists: "full", built: null, credits: "x" } as unknown as Places), []);
});

test("the globe's stars are credited in the Map group while the ball is drawn, as CC BY-SA 4.0 asks", () => {
  const flat = creditGroups({ state: { layers: OFF, sources: [] }, camerasInView: [], photo: null });
  assert.equal(lines(flat.find((group) => group.name === "map")).some((line) => line.source === "hyg"), false);
  const ball = creditGroups({ state: { layers: OFF, sources: [] }, camerasInView: [], photo: null, globe: true });
  const stars = lines(ball.find((group) => group.name === "map")).find((line) => line.source === "hyg");
  assert.ok(stars, "no credit for the stars on the globe");
  // Who made it and where it comes from, what was changed, the licence and where it is written.
  assert.match(STARS_WORDS, /HYG Database v4\.4 by Astronexus/);
  assert.match(STARS_WORDS, /Reduced to/);
  assert.equal(stars.words, STARS_WORDS);
  assert.equal(stars.link, STARS_LINK);
  assert.equal(stars.licence, "CC BY-SA 4.0");
  assert.equal(stars.licenceLink, STARS_LICENCE_LINK);
  assert.match(STARS_LICENCE_LINK, /^https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\/$/);
});

test("the Moon's surface is credited to NASA in the Map group while the ball is drawn, after the stars", () => {
  const flat = creditGroups({ state: { layers: OFF, sources: [] }, camerasInView: [], photo: null });
  assert.equal(lines(flat.find((group) => group.name === "map")).some((line) => line.source === "nasa-moon"), false);
  const ball = lines(creditGroups({ state: { layers: OFF, sources: [] }, camerasInView: [], photo: null, globe: true })
    .find((group) => group.name === "map"));
  const at = ball.findIndex((line) => line.source === "nasa-moon");
  assert.ok(at > 0, "no credit for the Moon on the globe");
  assert.equal(ball[at - 1]?.source, "hyg");
  const moon = ball[at]!;
  // The credit the kit's page asks for, the data behind it, and that it is in the public domain.
  assert.equal(moon.words, MOON_WORDS);
  assert.equal(MOON_WORDS, "Moon surface: NASA's Scientific Visualization Studio, CGI Moon Kit (LRO LROC WAC colour mosaic "
    + "and LOLA elevation; NASA/GSFC/Arizona State University).");
  assert.equal(moon.link, MOON_LINK);
  assert.equal(MOON_LINK, "https://svs.gsfc.nasa.gov/4720/");
  assert.equal(moon.licence, "Public domain");
  assert.equal(moon.licenceLink, MOON_LICENCE_LINK);
  assert.equal(MOON_LICENCE_LINK, "https://svs.gsfc.nasa.gov/help/");
});

test("a country card on show credits its Wikipedia article, the licence with its link, and the flags", () => {
  const group = find(groupsOf({}, [], [], null, undefined, COUNTRY), "countries");
  assert.equal(group?.heading, "Countries");
  const [article, flags] = lines(group);
  assert.deepEqual(article, {
    source: "wikipedia", countryOf: "FI", link: "https://en.wikipedia.org/wiki/Testland_(test)",
    linkWords: 'The article "Testland (test)" on Wikipedia',
    words: 'Testland: description and facts from the Wikipedia article "Testland (test)" by its contributors '
      + "(shortened, footnotes left out)",
    licence: "CC BY-SA 4.0", licenceLink: WIKIPEDIA_LICENCE_LINK,
  });
  assert.equal(WIKIPEDIA_LICENCE_LINK, "https://creativecommons.org/licenses/by-sa/4.0/");
  assert.deepEqual(flags, { source: "flag-icons", words: FLAGS_WORDS, licence: "MIT", link: FLAGS_LINK,
    linkWords: "github.com/lipis/flag-icons" });
  // While the article is being read: only the flags; no card: nothing.
  assert.deepEqual(countryRows({ ...COUNTRY, title: null }).map((line) => line.source), ["flag-icons"]);
  assert.deepEqual(countryRows({ ...COUNTRY, title: null, flag: false }), []);
  assert.deepEqual(countryRows(null), []);
  assert.equal(find(groupsOf({}, []), "countries"), undefined);
  // Made-up words (--source fake): test data, never Wikipedia, and no link to an article that does not exist.
  assert.deepEqual(countryRows({ ...COUNTRY, madeUp: true }), [
    { source: "fake-countries", words: TEST_DATA_WORDS, link: null, linkWords: "" },
    { source: "flag-icons", words: FLAGS_WORDS, licence: "MIT", link: FLAGS_LINK, linkWords: "github.com/lipis/flag-icons" },
  ]);
});

test("an article's address is built only from a title an article could have", () => {
  assert.equal(articleAddress("Ivory Coast"), "https://en.wikipedia.org/wiki/Ivory_Coast");
  assert.equal(articleAddress("Côte d'Ivoire"), "https://en.wikipedia.org/wiki/C%C3%B4te_d'Ivoire");
  assert.equal(articleAddress("Bonaire, Sint Eustatius and Saba"),
    "https://en.wikipedia.org/wiki/Bonaire,_Sint_Eustatius_and_Saba");
  for (const wrong of ["", "a/b", "x#y", "<b>", "a\nb", "x".repeat(121), "a|b", "[[x]]"]) {
    assert.equal(articleAddress(wrong), null, wrong);
  }
});

test("the sea floor is credited to GEBCO, not for navigation, while it is drawn; the plates while they are", () => {
  const empty = { state: { layers: OFF, sources: [] }, camerasInView: [], photo: null };
  const map = (input: Partial<Parameters<typeof creditGroups>[0]>): CreditLine[] =>
    lines(creditGroups({ ...empty, ...input }).find((group) => group.name === "map"));
  const sources = (input: Partial<Parameters<typeof creditGroups>[0]>): string[] => map(input).map((line) => line.source);
  assert.equal(SEABED_WORDS, "Sea floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid "
    + "(doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation.");
  assert.equal(PLATES_CREDIT_WORDS,
    "Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0");
  // The Seabed look: GEBCO and the note; with the terrain pack's land, Mapterhorn too.
  const seabed = map({ look: "seabed" });
  assert.equal(seabed.find((line) => line.source === "gebco")?.words, SEABED_WORDS);
  assert.equal(seabed.find((line) => line.source === "gebco-note")?.words, "Depths are for looking, not for navigation.");
  assert.ok(!sources({ look: "seabed" }).includes("mapterhorn"));
  assert.ok(sources({ look: "seabed", heights: { terrain: true, seabed: true } }).includes("mapterhorn"));
  // The Terrain look: the sea floor only while it draws it (a seabed pack and its switch on).
  assert.ok(!sources({ look: "terrain" }).includes("gebco"));
  assert.ok(sources({ look: "terrain", heights: { terrain: true, seabed: true } }).includes("gebco"));
  assert.ok(!sources({ look: "terrain", heights: { terrain: true, seabed: false } }).includes("gebco"));
  assert.ok(!sources({ look: "ops" }).includes("gebco"));
  // GEBCO is named as the source and nothing more.
  for (const line of seabed) assert.doesNotMatch(line.words, /endorse|approved|official/i);
  // The plates, over any look.
  assert.ok(!sources({ look: "ops" }).includes("pb2002"));
  const plates = map({ look: "ops", plates: true }).find((line) => line.source === "pb2002");
  assert.equal(plates?.words, PLATES_CREDIT_WORDS);
  assert.equal(plates?.link, PLATES_LINK);
});

test("the Satellite look's photos are credited while it is drawn; OpenStreetMap and Protomaps stay for the streets", () => {
  const empty = { state: { layers: OFF, sources: [] }, camerasInView: [], photo: null };
  const map = (input: Partial<Parameters<typeof creditGroups>[0]>): CreditLine[] =>
    lines(creditGroups({ ...empty, ...input }).find((group) => group.name === "map"));
  assert.equal(SATELLITE_WORDS, "Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel "
    + "data (Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)");
  assert.equal(SATELLITE_STRIP_WORDS, "Contains modified Copernicus Sentinel data · VersaTiles · NASA");
  assert.equal(SATELLITE_LINK, "https://versatiles.org/sources/");
  const satellite = map({ look: "satellite" });
  assert.deepEqual(satellite.map((line) => line.source), ["openstreetmap", "protomaps", "versatiles"]);
  assert.deepEqual(satellite[2], { source: "versatiles", words: SATELLITE_WORDS, link: SATELLITE_LINK,
    linkWords: "versatiles.org/sources" });
  for (const look of ["ops", "terrain", "seabed"] as const) {
    assert.ok(!map({ look }).some((line) => line.source === "versatiles"), look);
  }
  assert.ok(!map({}).some((line) => line.source === "versatiles"), "before the map says its look");
});

test("Travel advice credits the News sources whose notices it counts, while they are switched on in News", () => {
  const sources = [
    source("us-state", "advisories"), source("faa-restrictions", "advisories"),
    // Their News status says "off" while News is off: Travel advice still uses (and credits) the ones switched on.
    source("easa", "news", { state: "off", enabled: true }), source("nga", "news", { state: "off", enabled: true }),
    source("ukmto", "news", { state: "off", enabled: false }), source("gdacs", "news", { state: "off", enabled: true }),
  ];
  const groups = groupsOf({ advisories: true }, sources);
  assert.deepEqual(lines(find(groups, "advisories")).map((line) => line.source),
    ["us-state", "faa-restrictions", "easa", "nga"]);
  assert.equal(find(groups, "news"), undefined);
  assert.equal(find(groupsOf({}, sources), "advisories"), undefined);
});

test("maps from the user's own server: each in the server's own credit words, then who delivered them (no address)", () => {
  const made = (id: "server-street" | "server-satellite", credit: string, link: string, licence: string): ServerPack => ({
    id, file: null, kind: id === "server-street" ? "basemap" : "satellite", tiles: id === "server-street" ? "vector" : "webp",
    minzoom: 0, maxzoom: 10, bytes: null, catalog: null, build: "1", via: "server",
    tile_url: `/maptiles/${id.slice(7)}/{z}/{x}/{y}.${id === "server-street" ? "mvt" : "webp"}?b=1`, tile_size: 512,
    credit, link, licence,
  });
  const street = made("server-street", "Made-up street credit", "https://street.example.org/copyright", "Made-up licence");
  const satellite = made("server-satellite", "Made-up photo credit", "http://plain.example.org/", "");
  const map = (served: ServerPack[], look: "ops" | "satellite" = "ops") => lines(find(creditGroups({
    state: { layers: OFF, sources: [] }, camerasInView: [], photo: null, look, served }), "map"));
  // Nothing from a server: the Map group as before.
  assert.deepEqual(map([]).map((line) => line.source), ["openstreetmap", "protomaps"]);
  const both = map([street, satellite], "satellite");
  assert.deepEqual(both.map((line) => line.source),
    ["openstreetmap", "protomaps", "versatiles", "server-street", "server-satellite", "maats-server"]);
  const streetLine = both.find((line) => line.source === "server-street")!;
  assert.equal(streetLine.words, "Street map: Made-up street credit");
  assert.equal(streetLine.licence, "Made-up licence");
  assert.equal(streetLine.link, "https://street.example.org/copyright");
  // Only an https address becomes a link.
  const photoLine = both.find((line) => line.source === "server-satellite")!;
  assert.equal(photoLine.words, "Satellite: Made-up photo credit");
  assert.equal(photoLine.link, null);
  assert.equal(photoLine.licence, undefined);
  assert.deepEqual(both.at(-1), { source: "maats-server", words: SERVER_DELIVERED_WORDS, link: null, linkWords: "" });
  assert.equal(SERVER_DELIVERED_WORDS, "Delivered by your MAATS server");
  // A server map with no words of its own adds no empty line.
  assert.deepEqual(serverCreditLines([{ ...street, credit: "" }]).map((line) => line.source), ["maats-server"]);
  assert.deepEqual(serverCreditLines(undefined), []);
});
