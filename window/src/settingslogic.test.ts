// Tests of the Settings panel's plain rules: sizes in Windows' wording, the
// words for a key's state, the ship filter's state, the news sources' groups,
// the Data tab's words, and the checking of what the engine answers. Run with
// "npm test". Every key, name and number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { SourceStatus } from "./protocol";
import {
  asksFirst, cleanJob, cleanJobAnswer, cleanKeyAnswer, cleanKeyList, cleanKeyRow, cleanStorage, cleanTest, clearWords, fileCount,
  filterStateWords, isSection, jobWords, KEY_PLACES, keyStateWords, localDate, newsGroupOf, newsGroups, packLine,
  HAZARD_OPT_IN_NOTE, placesWords, readViewNote, REGIONAL_NEWS, saveWaits, switchHazards, switchNews, switchNewsSource,
  viewNote, waitFromSentence, waitWords, windowsSize,
} from "./settingslogic";

const n = (value: number): string => new Intl.NumberFormat().format(value);
const KB = 1024, MB = 1024 ** 2, GB = 1024 ** 3;

test("sizes are written as Windows writes them: powers of 1024, three figures, cut", () => {
  assert.equal(windowsSize(0), "0 bytes");
  assert.equal(windowsSize(1), "1 byte");
  assert.equal(windowsSize(118), "118 bytes");
  assert.equal(windowsSize(1023), "1023 bytes");
  assert.equal(windowsSize(KB), "1.00 KB");
  assert.equal(windowsSize(118 * KB + 900), "118 KB", "cut, not rounded up to 119");
  assert.equal(windowsSize(Math.floor(6.849 * MB)), "6.84 MB");
  assert.equal(windowsSize(56 * MB), "56.0 MB");
  assert.equal(windowsSize(Math.floor(71.29 * MB)), "71.2 MB");
  assert.equal(windowsSize(Math.ceil(7.565 * GB)), "7.56 GB");
  assert.equal(windowsSize(999 * KB), "999 KB");
  assert.equal(windowsSize(1000 * KB), "0.97 MB", "1000 or more of a unit goes to the next one");
  assert.equal(windowsSize(2 * 1024 * GB), "2.00 TB");
  assert.equal(windowsSize(-5), "0 bytes");
  assert.equal(windowsSize(Number.NaN), "0 bytes");
  assert.equal(fileCount(1), "1 file");
  assert.equal(fileCount(26), "26 files");
  assert.equal(packLine({ id: "world-z11", minzoom: 0, maxzoom: 11, bytes: Math.ceil(7.565 * GB) }),
    "world-z11 · zoom 0 to 11 · 7.56 GB");
});

test("a key row from the engine is checked: never more of a key than its last four characters", () => {
  const row = cleanKeyRow({
    name: "windy_webcams", label: "Windy webcams key", set: true, ends: "a1b2", used: true, testable: true,
    test: { result: "accepted", said: "Windy accepted this key.", at: 1764600000 },
  });
  assert.deepEqual(row, {
    name: "windy_webcams", label: "Windy webcams key", set: true, ends: "a1b2", used: true, testable: true,
    test: { result: "accepted", said: "Windy accepted this key.", at: 1764600000 },
  });
  // A longer "ends" is not four characters: it is dropped, whatever it holds.
  assert.equal(cleanKeyRow({ name: "windy_webcams", set: true, ends: "made-up-whole-key-0001" })?.ends, null);
  assert.equal(cleanKeyRow({ name: "windy_webcams", set: true, ends: "a b2" })?.ends, null);
  assert.equal(cleanKeyRow({ name: "windy_webcams", set: false, ends: "a1b2" })?.ends, null, "a key not set has no end");
  assert.equal(cleanKeyRow({ name: "someone_else", set: true }), null, "only the names the window knows");
  assert.equal(cleanKeyRow({ name: "windy_webcams", set: "yes" }), null);
  assert.equal(cleanKeyRow({ name: "windy_map_forecast", set: true })?.testable, false, "the defaults of its place");
  assert.equal(cleanTest({ result: "maybe", said: "", at: 1 }), null);
  assert.equal(cleanTest({ result: "refused", said: "x", at: "now" }), null);

  const list = cleanKeyList({ keys: [{ name: "openwaters_token", set: false, ends: null }, "junk",
    { name: "openwaters_token", set: true }] });
  assert.deepEqual([...list.keys()], ["openwaters_token"]);
  assert.equal(list.get("openwaters_token")?.set, false, "the first row of a name counts");
  assert.equal(cleanKeyList(null).size, 0);

  const answer = cleanKeyAnswer({ saved: false, key: { name: "openwaters_token", set: false },
    test: { result: "refused", said: "Open Waters refused this token.", at: 1764600000 }, reload: "yes",
    said: "Not saved: Open Waters refused this token. Ships carry on as before." });
  assert.equal(answer?.saved, false);
  assert.equal(answer?.reload, false, "only true is true");
  assert.equal(answer?.test?.result, "refused");
  assert.equal(cleanKeyAnswer({ said: "no key row" }), null);
});

test("a key's state in words", () => {
  const time = (): string => "14:02";
  const row = { name: "windy_webcams", label: "", set: true, ends: "a1b2", used: true, testable: true, test: null } as const;
  assert.equal(keyStateWords({ ...row }, time), "Set · ends a1b2");
  assert.equal(keyStateWords({ ...row, ends: null }, time), "Set");
  assert.equal(keyStateWords({ ...row, set: false, ends: null }, time), "Not set");
  assert.equal(keyStateWords({ ...row, test: { result: "accepted", said: "", at: 1 } }, time), "Set · ends a1b2 · accepted 14:02");
  assert.equal(keyStateWords({ ...row, set: false, ends: null, test: { result: "refused", said: "", at: 1 } }, time),
    "Not set · refused 14:02");
  assert.equal(keyStateWords({ ...row, test: { result: "no answer", said: "", at: 1 } }, time), "Set · ends a1b2 · no answer 14:02");
  assert.equal(keyStateWords(null), "Not known");
  // The local time is on this PC's clock, as hours and minutes.
  assert.match(keyStateWords({ ...row, test: { result: "accepted", said: "", at: 1764600000 } }), /accepted \d\d:\d\d$/);
  assert.equal(waitFromSentence("Tested a moment ago. Try again in 25 s."), 25_000);
  assert.equal(waitFromSentence("Windy refused this key."), null);
  assert.equal(waitFromSentence(null), null);
  // The rows of Your keys, in their order; only the first three take a key from the page.
  assert.deepEqual(KEY_PLACES.map((place) => [place.name, place.entry]),
    [["windy_webcams", true], ["openwaters_token", true], ["maats_server", true], ["windy_map_forecast", false]]);
  assert.equal(KEY_PLACES[1]!.saveWords, "Test and save");
});

test("Server maps: a row of Your keys with a second box for the address; nothing of the pass is shown once saved", () => {
  const place = KEY_PLACES.find((one) => one.name === "maats_server")!;
  assert.equal(place.shownAs, "Server maps");
  assert.equal(place.saveWords, "Test and save");
  assert.equal(place.get, null);
  assert.match(place.placeholder, /map pass/);
  assert.ok(place.address && /address/i.test(place.address.placeholder));
  assert.match(place.address!.note, /saved only when the server accepts it, and never shown again/);
  // Only the other rows have no address box.
  assert.deepEqual(KEY_PLACES.filter((one) => one.address).map((one) => one.name), ["maats_server"]);
  // The engine's last four characters are dropped for the map pass (they are its key's).
  const row = cleanKeyRow({ name: "maats_server", label: "Server maps", set: true, ends: "abcd", used: true, testable: true });
  assert.equal(row?.ends, null);
  assert.equal(keyStateWords(row), "Set");
  assert.equal(cleanKeyRow({ name: "openwaters_token", set: true, ends: "abcd" })?.ends, "abcd");
  // It is saved only once the server accepted it: it waits with Test, as the Open Waters token does.
  assert.ok(asksFirst("maats_server") && asksFirst("openwaters_token") && !asksFirst("windy_webcams"));
  assert.equal(saveWaits("maats_server", 12_000, false), true);
  assert.equal(saveWaits("maats_server", 12_000, true), false);
  assert.equal(waitWords("maats_server", 24_100, false),
    "Your server is asked once every 30 seconds: you can test or save again in 25 s.");
  assert.equal(waitWords("maats_server", 24_000, true),
    "To save this map pass, paste it again (and the server's address, if you typed one) and press Test and save. "
      + "Another test in 24 s.");
});

test("the ship filter's state in words", () => {
  assert.equal(filterStateWords({}, true, 18900, 18900), "Off: every ship is shown");
  assert.equal(filterStateWords({ type: { only: [70] }, flag: { only: ["Finland"] } }, true, 1204, 18900),
    `On (Flag, Type): showing ${n(1204)} of ${n(18900)} ships`, "in the panel's order and words");
  assert.equal(filterStateWords({ class: { only: ["A"] }, registry: { except: [null] } }, true, 1, 1),
    "On (Registered in, AIS class): showing 1 of 1 ship");
  assert.equal(filterStateWords({ flag: { only: [] } }, false, 0, 0),
    "Ships are off. Your filter is kept for when you switch them on.");
  assert.equal(filterStateWords({}, false, 0, 0), "Ships are off. No filter is set.");
});

function source(id: string, label: string, state: SourceStatus["state"] = "off", age: number | null = null): SourceStatus {
  return { id, label, kind: "news", state, detail: "", count: 0, age, credit: "", link: "", credit_detail: "" };
}

test("the news sources in four groups, with plain names and their notes", () => {
  const live: SourceStatus[] = [
    source("oil", "Brent oil price"), source("gdacs", "GDACS"), source("usgs", "USGS earthquakes", "live", 120),
    source("portwatch", "IMF PortWatch"), source("nhc", "NOAA hurricane centre"), source("faa", "FAA airport status"),
    source("eia", "EIA Today in Energy"), source("nga", "NGA navigation warnings"),
    source("press-gcaptain", "gCaptain"), source("press-joc", "Journal of Commerce"),
    source("press-made-up-later", "A later publisher"), source("someday-thing", "Something new"),
    { ...source("windy", "Windy"), kind: "cameras" },
  ];
  const groups = newsGroups(live, ["eia", "gdacs"]);
  assert.deepEqual(groups.map((group) => group.heading), ["Trade press", "Official alerts", "Chokepoints", "Oil price", "Other"]);
  assert.deepEqual(groups[0]!.rows.map((row) => row.name), ["gCaptain", "Journal of Commerce", "A later publisher"]);
  assert.match(groups[0]!.note, /only the headline and a link to the article/);
  assert.deepEqual(groups[1]!.rows.map((row) => [row.id, row.name, row.on]), [
    ["usgs", "USGS earthquakes", true], ["nhc", "NOAA hurricane centre", true], ["nga", "NGA navigation warnings", true],
    ["faa", "FAA airport status", true], ["gdacs", "GDACS disaster alerts", false], ["eia", "EIA energy articles", false],
  ]);
  const notes = Object.fromEntries(groups.flatMap((group) => group.rows).map((row) => [row.id, row.note]));
  assert.match(notes.gdacs!, /^Off at first\. .*04:00 to 06:45 UTC.*Switching it on is your choice\.$/);
  assert.match(notes.eia!, /^Off at first\. .*articles feed.*your choice\.$/);
  assert.match(notes.faa!, /public domain/);
  assert.match(notes.oil!, /The Markets ribbon has its own Brent figure/);
  assert.equal(notes.usgs, "");
  assert.deepEqual(groups[2]!.rows.map((row) => row.name), ["IMF PortWatch"]);
  assert.deepEqual(groups[3]!.rows.map((row) => row.name), ["Brent oil price in the News panel"]);
  assert.deepEqual(groups[4]!.rows.map((row) => row.name), ["Something new"], "an id the window does not know");
  assert.equal(groups[1]!.rows[0]!.age, 120);
  assert.equal(groups[1]!.rows[0]!.state, "live");

  // The made-up sources of --source fake, with the engine's labels.
  const fake = newsGroups([source("fake-press", "Test press"), source("fake-alerts", "Test alerts"),
    source("fake-chokepoints", "Test chokepoints"), source("fake-oil", "Test oil price")], undefined);
  assert.deepEqual(fake.map((group) => [group.id, group.rows.map((row) => row.name)]), [
    ["press", ["Test press"]], ["alerts", ["Test alerts"]], ["chokepoints", ["Test chokepoints"]], ["oil", ["Test oil price"]],
  ]);
  assert.ok(fake.every((group) => group.rows.every((row) => row.on)), "nothing switched off: all on");
  assert.deepEqual(newsGroups([], []), [], "--source none: no sources");
  assert.equal(newsGroupOf("press-anything"), "press");

  assert.deepEqual(switchNewsSource(["eia", "gdacs"], "gdacs", true), ["eia"]);
  assert.deepEqual(switchNewsSource(["eia"], "usgs", false), ["eia", "usgs"]);
  assert.deepEqual(switchNewsSource(undefined, "usgs", false), ["usgs"]);
  assert.deepEqual(switchNewsSource(["usgs"], "usgs", false), ["usgs"], "never named twice");
});

test("the sources of 4 December 2026: UKMTO and EASA with their notes, and the opt-in Panama feed", () => {
  const live: SourceStatus[] = [
    source("usgs", "USGS earthquakes"), source("nga", "NGA navigation warnings"),
    { ...source("ukmto", "UKMTO security reports"), opt_in: true }, source("easa", "EASA conflict-zone bulletins"),
    source("faa", "FAA airport status"), source("press-joc", "Journal of Commerce"),
    { ...source("press-pancanal", "Panama Canal Authority"), opt_in: true },
  ];
  // A settings file written before `news_on` existed: the user's own news_off, no news_on at all.
  const groups = newsGroups(live, ["eia", "gdacs"]);
  const alerts = groups.find((group) => group.id === "alerts")!;
  assert.deepEqual(alerts.rows.map((row) => [row.id, row.name, row.on, row.optIn]), [
    ["usgs", "USGS earthquakes", true, false], ["nga", "NGA navigation warnings", true, false],
    ["ukmto", "UKMTO shipping security reports", false, true], ["easa", "EASA conflict-zone airspace advice", true, false],
    ["faa", "FAA airport status", true, false],
  ], "after NGA, in the panel's order; UKMTO starts off (its host refuses the app)");
  const notes = Object.fromEntries(groups.flatMap((group) => group.rows).map((row) => [row.id, row.note]));
  assert.equal(notes.ukmto, "Off at first: its website turns this app away at the moment (HTTP 403). Royal Navy "
    + "reports of attacks, hijackings and suspicious approaches, each with its position; switch it on to try again.");
  assert.equal(notes.easa, "The EU air safety agency's advice to airlines on war-zone airspace. Bulletins that name "
    + "only a country are in the list without a place on the map.");
  const press = groups.find((group) => group.id === "press")!;
  assert.deepEqual(press.rows.map((row) => [row.id, row.on, row.optIn]), [
    ["press-joc", true, false], ["press-pancanal", false, true]], "the opt-in feed starts off; JOC stays on");
  assert.match(notes["press-pancanal"]!, /^Off at first: its terms allow personal use only\./);
  assert.equal(press.note, "Planeteer - MAATS shows only the headline and a link to the article. JOC, MarineLink, "
    + "Seatrade, STAT Times, OilPrice.com and the Panama Canal Authority allow personal use only. "
    + "The Panama Canal Authority starts off: switching it on is your choice. Seven feeds whose terms say the same "
    + "start off too: Railway Gazette International, RailFreight.com, RailwayPRO, Transport Topics, Logistics Manager, "
    + "The Waterways Journal and Offshore Engineer. The Maritime and Port Authority of Singapore and Logistics Update "
    + "Africa start off for the same reason, and Manifold Times because its terms could not be read. "
    + "Notices from HM Coastguard, the MAIB, the AAIB, the RAIB, EMSA and EASA news can also get a TL;DR when you "
    + "open one (see TL;DR above).");
  // Named in news_on: on. news_off wins over news_on.
  const on = (newsOff: string[], newsOn: string[]) =>
    newsGroups(live, newsOff, newsOn).find((group) => group.id === "press")!.rows.find((row) => row.optIn)!.on;
  assert.equal(on([], ["press-pancanal"]), true);
  assert.equal(on(["press-pancanal"], ["press-pancanal"]), false);
  assert.equal(on([], []), false, "taking it out of news_off is not enough");
});

test("the six feeds of 7 December 2026 without a terms page start on, with their note", () => {
  const live: SourceStatus[] = [source("press-baird", "Baird Maritime"), source("press-payload-asia", "Payload Asia")];
  const press = newsGroups(live, ["eia", "gdacs"], []).find((group) => group.id === "press")!;
  const note = "Its terms could not be found; its robots file lets programs read its feed.";
  assert.deepEqual(press.rows.map((row) => [row.id, row.on, row.optIn, row.note]), [
    ["press-baird", true, false, note], ["press-payload-asia", true, false, note]]);
});

test("the sources of 10 December 2026: the regional group, the feeds that start off and why, tsunami and EONET", () => {
  const live: SourceStatus[] = [
    source("usgs", "USGS earthquakes"), source("nhc", "NOAA hurricane centre"), source("nga", "NGA navigation warnings"),
    source("tsunami", "NOAA tsunami warning centres"), source("eonet", "NASA natural events (EONET)"),
    source("press-gcaptain", "gCaptain"), source("press-mca", "HM Coastguard (Maritime and Coastguard Agency, GOV.UK)"),
    { ...source("press-mpa", "Maritime and Port Authority of Singapore"), opt_in: true },
    source("press-ukrinform", "Ukrinform"), source("press-agencia-brasil", "Agência Brasil"),
    { ...source("press-bangkok-post", "Bangkok Post"), opt_in: true },
    { ...source("press-manifold-times", "Manifold Times"), opt_in: true },
    { ...source("press-aa", "Anadolu Agency"), opt_in: true },
    { ...source("press-antara", "ANTARA News"), opt_in: true },
    source("portwatch", "IMF PortWatch"),
  ];
  const groups = newsGroups(live, ["eia", "gdacs"], []);
  assert.deepEqual(groups.map((group) => group.id), ["press", "regional", "alerts", "chokepoints"]);
  assert.deepEqual(groups.map((group) => group.heading),
    ["Trade press", "Regional and local news", "Official alerts", "Chokepoints"]);
  assert.equal(newsGroupOf("press-ukrinform"), "regional");
  assert.equal(newsGroupOf("press-mca"), "press");
  assert.equal(newsGroupOf("press-anything-else"), "press");
  assert.equal(REGIONAL_NEWS.length, 19);
  const regional = groups[1]!;
  assert.equal(regional.note, "General news from local and regional publishers, so that the Area button finds more. "
    + "Planeteer - MAATS shows only the headline and a link to the article. These headlines never set off the alert "
    + "banner, except for a ship sinking. Feeds whose terms allow personal use only or websites only, and a news agency with no "
    + "terms to be found, start off: switching them on is your choice.");
  assert.deepEqual(regional.rows.map((row) => [row.id, row.on, row.optIn]), [
    ["press-ukrinform", true, false], ["press-agencia-brasil", true, false], ["press-bangkok-post", false, true],
    ["press-aa", false, true], ["press-antara", false, true]]);
  const notes = Object.fromEntries(groups.flatMap((group) => group.rows).map((row) => [row.id, row.note]));
  assert.equal(notes["press-bangkok-post"], "Off at first: its terms allow its feed on websites only. International "
    + "news and stories from AP, AFP and Reuters are left out where the feed shows them.");
  assert.equal(notes["press-manifold-times"], "Off at first: its terms could not be read (its site turned the check away).");
  assert.equal(notes["press-aa"], "Off at first: no terms of use could be found, and this news agency sells its news.");
  assert.equal(notes["press-antara"], "Off at first: its terms allow personal use only.");
  assert.equal(notes["press-mpa"], "Off at first: its terms allow personal use only.");
  assert.match(notes["press-agencia-brasil"]!, /^In Portuguese\. Brazil's public news agency\./);
  assert.match(notes["press-ukrinform"]!, /asks for a link to its own site/);
  assert.match(notes["press-mca"]!, /Open Government Licence\.$/);
  // The official rows: tsunami after USGS, EONET after the hurricane centre.
  const alerts = groups.find((group) => group.id === "alerts")!;
  assert.deepEqual(alerts.rows.map((row) => [row.id, row.name]), [
    ["usgs", "USGS earthquakes"], ["tsunami", "NOAA tsunami warning centres"], ["nhc", "NOAA hurricane centre"],
    ["eonet", "NASA natural events (EONET)"], ["nga", "NGA navigation warnings"]]);
  assert.match(notes.tsunami!, /^Messages from the two US tsunami warning centres/);
  assert.match(notes.eonet!, /icebergs too\. A point far from the place its title names is left out\.$/);
  // An opt-in regional feed is switched with news_on.
  assert.deepEqual(switchNews({ news_off: ["eia", "gdacs"], news_on: [] }, { id: "press-bangkok-post", optIn: true }, true),
    { news_off: ["eia", "gdacs"], news_on: ["press-bangkok-post"] });
});

test("an opt-in row's switch writes news_on, never news_off; the others write news_off", () => {
  const pancanal = { id: "press-pancanal", optIn: true };
  const usgs = { id: "usgs", optIn: false };
  assert.deepEqual(switchNews({ news_off: ["eia", "gdacs"] }, pancanal, true),
    { news_off: ["eia", "gdacs"], news_on: ["press-pancanal"] });
  assert.deepEqual(switchNews({ news_off: ["eia", "gdacs"], news_on: ["press-pancanal"] }, pancanal, false),
    { news_off: ["eia", "gdacs"], news_on: [] });
  // Switched on, it also leaves news_off (a hand-edited file), so that it really comes on.
  assert.deepEqual(switchNews({ news_off: ["press-pancanal", "eia"], news_on: [] }, pancanal, true),
    { news_off: ["eia"], news_on: ["press-pancanal"] });
  assert.deepEqual(switchNews({ news_on: ["press-pancanal"] }, pancanal, true),
    { news_off: [], news_on: ["press-pancanal"] }, "never named twice");
  // A source that is not opt-in: news_off, as before; news_on unchanged.
  assert.deepEqual(switchNews({ news_off: ["eia"], news_on: ["press-pancanal"] }, usgs, false),
    { news_off: ["eia", "usgs"], news_on: ["press-pancanal"] });
  assert.deepEqual(switchNews({ news_off: ["eia", "usgs"] }, usgs, true), { news_off: ["eia"], news_on: [] });
});

test("the Data tab: the place lists and a download, in words", () => {
  const part = { id: "places", label: "Place lists", bytes: Math.floor(71.25 * MB), files: 1, clear: false, note: null,
    waiting: false };
  // Noon UTC is the same calendar day on any PC's clock from UTC-11 to UTC+11.
  const built = "2026-12-02T12:00:00Z";
  assert.equal(localDate(built), "2 Dec 2026");
  assert.equal(localDate("not a date"), null);
  assert.deepEqual(placesWords({ lists: "full", built, credits: [] }, part),
    { state: "Built 2 Dec 2026 · 71.2 MB", waiting: false, button: "Update place lists" });
  assert.equal(placesWords({ lists: "full", built, partial: true, credits: [] }, part).state,
    "Built 2 Dec 2026, with gaps: Update fetches what is missing");
  assert.deepEqual(placesWords({ lists: "none", built: null, credits: [] }, undefined), {
    state: "Not downloaded. Ships' destinations show the port code's country only.", waiting: false,
    button: "Download place lists" });
  assert.equal(placesWords(undefined, undefined).button, "Download place lists", "an engine without place lists");
  assert.equal(placesWords({ lists: "fake", built: null, credits: [] }, part).state, "Made-up lists (test data)");
  assert.equal(placesWords({ lists: "full", built, credits: [] }, { ...part, waiting: true }).waiting, true);

  const job = { state: "running", step: 3, of: 10, line: "GeoNames cities1000.zip: 10.6 MB", gaps: false,
    started: 1764600000, ended: null, restart: false } as const;
  assert.equal(jobWords({ ...job }, "full"), "GeoNames cities1000.zip: 10.6 MB");
  assert.equal(jobWords({ ...job, state: "done", restart: true }, "full"),
    "Downloaded. Close Planeteer - MAATS and start it again to use the new lists.");
  assert.match(jobWords({ ...job, state: "done", gaps: true }, "none"), /^Downloaded, with gaps: some parts did not arrive/);
  assert.equal(jobWords({ ...job, state: "failed", line: "FAILED: GeoNames did not answer." }, "full"),
    "FAILED: GeoNames did not answer.");
  assert.equal(jobWords({ ...job, state: "done", line: "Made-up lists: nothing was downloaded." }, "fake"),
    "Made-up lists: nothing was downloaded.");
  assert.equal(jobWords(null, "full"), "");
});

test("storage and jobs from the engine are checked; a folder is never shown as a path", () => {
  const raw = {
    folder: "%LOCALAPPDATA%\\MAATS",
    parts: [
      { id: "packs", label: "Map packs, fonts and symbols", bytes: 8117488600, files: 40, clear: false,
        note: "Delete a pack by hand in the folder, with the app closed." },
      { id: "places", label: "Place lists", bytes: 74700000, files: 2, clear: false, note: null, waiting: true },
      { id: "camera-lists", label: "Camera lists", bytes: 7130000.7, files: 26, clear: true, note: "Fetched again." },
      { id: "camera-lists", label: "twice", bytes: 1, files: 1 },
      { id: "Bad Id", label: "x", bytes: 1, files: 1 },
      { id: "tools", label: "Map tool (pmtiles.exe)", bytes: -1, files: 1 },
      "junk",
    ],
    memory_only: ["news"],
  };
  const storage = cleanStorage(raw);
  assert.equal(storage?.folder, "%LOCALAPPDATA%\\MAATS");
  assert.deepEqual(storage?.parts.map((part) => [part.id, part.bytes, part.files, part.clear, part.waiting]), [
    ["packs", 8117488600, 40, false, false], ["places", 74700000, 2, false, true], ["camera-lists", 7130000, 26, true, false],
  ]);
  assert.equal(cleanStorage({ ...raw, folder: "C:\\Users\\someone\\AppData\\Local\\MAATS" })?.folder, "the data folder");
  assert.equal(cleanStorage({ ...raw, folder: "the folder named by MAATS_HOME" })?.folder, "the folder named by MAATS_HOME");
  assert.equal(cleanStorage({ folder: "x" }), null);
  // Each clearable part's own words: the camera lists wait for Cameras off, the favourites' positions never do.
  assert.equal(clearWords("camera-lists").offTip, "Switch Cameras off first");
  assert.match(clearWords("camera-lists").cleared, /fetched again/);
  assert.equal(clearWords("favourites").offTip, null);
  assert.equal(clearWords("favourites").tip, "Delete every position recorded for your favourites. They stay in your Favourites.");
  assert.equal(clearWords("favourites").cleared,
    "Cleared. Your favourites stay; their positions are recorded again from now while the app runs.");
  assert.equal(clearWords("something-new").cleared, "Cleared.");
  // The favourites' positions cannot be got back: Clear is pressed twice; the camera lists once.
  assert.equal(clearWords("camera-lists").confirm, null);
  assert.match(clearWords("favourites").confirm ?? "", /^Press Clear again within 5 seconds .* cannot be undone\.$/);
  assert.equal(clearWords("something-new").confirm, null);

  assert.deepEqual(cleanJob({ state: "running", step: 12, of: 10, line: "a\nb", gaps: 1, started: 5, ended: null }), {
    state: "running", step: 10, of: 10, line: "a b", gaps: false, started: 5, ended: null, restart: false,
  });
  assert.equal(cleanJob({ state: "paused" }), null);
  assert.equal(cleanJobAnswer({ job: null }), null);
  assert.equal(cleanJobAnswer({ job: { state: "done", step: 4, of: 4, line: "", restart: true } })?.restart, true);
  assert.equal(cleanJob({ state: "done", line: "x".repeat(500) })?.line.length, 200);
});

test("the tabs", () => {
  assert.ok(isSection("keys"));
  assert.ok(!isSection("sound"));
  assert.ok(!isSection(undefined));
});

test("Test and save of an Open Waters token waits with Test, unless Test just had that token accepted (found in review)", () => {
  assert.equal(saveWaits("openwaters_token", 12_000, false), true);
  assert.equal(saveWaits("openwaters_token", 12_000, true), false);
  assert.equal(saveWaits("openwaters_token", 0, false), false);
  assert.equal(saveWaits("windy_webcams", 12_000, false), false);       // a Windy key is saved without a test
  assert.equal(waitWords("openwaters_token", 0, false), "");
  assert.equal(waitWords("openwaters_token", 24_100, false),
    "Open Waters is asked once every 30 seconds: you can test or save again in 25 s.");
  assert.equal(waitWords("openwaters_token", 24_000, true),
    "To save this token, paste it again and press Test and save. Another test in 24 s.");
  assert.equal(waitWords("windy_webcams", 300, false), "One test every 30 seconds: you can test again in 1 s.");
});

test("the map's view kept over the reload of a first Windy key: only a view that makes sense comes back (found in review)", () => {
  const note = viewNote([-5.35, 36.1], 10);
  assert.deepEqual(readViewNote(note, 1, 18), { center: [-5.35, 36.1], zoom: 10 });
  assert.equal(viewNote([Number.NaN, 36.1], 10), null);
  for (const odd of [null, "", "not json", "[]", '{"center":[1],"zoom":3}', '{"center":[200,0],"zoom":3}',
    '{"center":[0,89],"zoom":3}', '{"center":[0,0],"zoom":30}', '{"center":[0,0],"zoom":0.5}',
    '{"center":["0","0"],"zoom":3}', `{"center":[0,0],"zoom":3,"x":"${"y".repeat(300)}"}`]) {
    assert.equal(readViewNote(odd, 1, 18), null, String(odd));
  }
});

test("a hazard source that starts off (WHO) is switched with hazards_opt_in; the others with hazards_off", () => {
  const who = { id: "who-don", optIn: true };
  const thp = { id: "thp-outbreaks", optIn: false };
  assert.deepEqual(switchHazards({ hazards_off: ["eonet"], hazards_opt_in: [] }, who, true),
    { hazards_off: ["eonet"], hazards_opt_in: ["who-don"] });
  assert.deepEqual(switchHazards({ hazards_off: ["eonet"], hazards_opt_in: ["who-don"] }, who, false),
    { hazards_off: ["eonet"], hazards_opt_in: [] });
  // Switched on, it also leaves hazards_off (a hand-edited file), so that it really comes on; never named twice.
  assert.deepEqual(switchHazards({ hazards_off: ["who-don"], hazards_opt_in: ["who-don"] }, who, true),
    { hazards_off: [], hazards_opt_in: ["who-don"] });
  assert.deepEqual(switchHazards({}, thp, false), { hazards_off: ["thp-outbreaks"], hazards_opt_in: [] });
  assert.deepEqual(switchHazards({ hazards_off: ["thp-outbreaks"], hazards_opt_in: ["who-don"] }, thp, true),
    { hazards_off: [], hazards_opt_in: ["who-don"] });
  assert.match(HAZARD_OPT_IN_NOTE, /^Off at start\. WHO allows extracts .* private study only/);
});
