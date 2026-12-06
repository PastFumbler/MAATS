// Tests of the Map library's plain rules: which pack is the street map (the
// fault of a second kind of map), the checking of the engine's answers, and
// the words of the rows. Run with "npm test". Every number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALL_STYLES, availableStyles, barLabel, barValueWords, buttonWords, cancelLabel, CANCELLED_KEPT_WORDS, cancelQuestion,
  chooseStreetPack, chooseTerrainPack, cleanMapJob, cleanMapJobAnswer, cleanMaps, cleanPacks, creditWords, endWords,
  failedWords, FALLBACK_WORDS, isOnlyStreetMap, isOnlyTerrainMap, LATER_WORDS, leftWords, linkLabel, lookToDraw,
  MAPS_TIP_WORDS, mapsTipWords, otherWords, progressWords, publisherWords, removeQuestion, rowSize, ruleWords, sharpWords, speedWords, topWords,
  useWords,
} from "./maplibrarylogic";
import type { MapJob, MapRow, Pack } from "./protocol";

const pack = (id: string, maxzoom: number, tiles?: string, kind = "basemap"): Pack =>
  ({ id, file: `${id}.pmtiles`, kind, minzoom: 0, maxzoom, bytes: 1000, ...(tiles ? { tiles } : {}) });

const row = (more: Partial<MapRow> = {}): MapRow => ({
  id: "world-z12", group: "street", name: "Very detailed", about: "Town streets.", sharp_to: 12,
  sharp_words: "the streets of a town", bytes: 17_900_000_000, licence: "Open data, credit required",
  credit: "© OpenStreetMap contributors, Protomaps", publisher: "Protomaps", adds: ["ops"], needs: [],
  state: "available", in_use: false, blocked: null, installed_bytes: null, ...more,
});

const job = (more: Partial<MapJob> = {}): MapJob => ({
  id: "world-z12", name: "Very detailed", state: "running", step: "Downloading", done: 1_300_000_000,
  total: 17_900_000_000, speed: 11_800_000, left_s: 1400, line: "", can_pause: false, started: 1, ended: null, ...more,
});

test("the street map is the deepest VECTOR pack: a deeper picture map is never drawn", () => {
  assert.equal(chooseStreetPack([pack("world-z5", 5, "vector"), pack("satellite-z14", 14, "webp", "other")])?.id,
    "world-z5");
  // Even if an engine called a picture map a basemap, its tile type gives it away.
  assert.equal(chooseStreetPack([pack("world-z5", 5, "vector"), pack("terrain-z12", 12, "png")])?.id, "world-z5");
  // An engine older than the library says no tile type: its basemaps are vector.
  assert.equal(chooseStreetPack([pack("world-z5", 5), pack("world-z11", 11)])?.id, "world-z11");
  assert.equal(chooseStreetPack([pack("a-z8", 8, "vector"), pack("b-z8", 8, "vector")])?.id, "a-z8", "ties: the first");
  assert.equal(chooseStreetPack([pack("satellite-z9", 9, "webp", "other")]), undefined);
  assert.equal(chooseStreetPack([]), undefined);
  assert.equal(chooseStreetPack(undefined), undefined);
});

test("packs from the engine are checked: a file name that could reach elsewhere is dropped", () => {
  assert.deepEqual(cleanPacks([
    { id: "world-z8", file: "world-z8.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 8, bytes: 9,
      catalog: "world-z8", build: "20261203" },
    { id: "bad", file: "../keys.json", kind: "basemap", minzoom: 0, maxzoom: 8, bytes: 9 },
    { id: "bad2", file: "a/b.pmtiles", kind: "basemap", minzoom: 0, maxzoom: 8, bytes: 9 },
    "nonsense",
  ]), [{ id: "world-z8", file: "world-z8.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 8, bytes: 9,
    catalog: "world-z8", build: "20261203" }]);
  assert.equal(cleanPacks({ packs: [] }), null);
});

test("the library's answer is checked, and a full path is never shown", () => {
  const answer = cleanMaps({
    maps: [row(), { ...row(), id: "../x" }, { ...row(), state: "paused" }], others: [], job: job(),
    used: 8_120_679_024, free: 176e9, spare: 5e9, folder: "C:\\Users\\someone\\AppData\\Local\\MAATS",
  });
  assert.ok(answer);
  assert.deepEqual(answer.maps.map((one) => one.id), ["world-z12"]);
  assert.equal(answer.folder, "the data folder");
  assert.equal(answer.job?.state, "running");
  assert.equal(cleanMaps({ maps: "no" }), null);
  assert.equal(cleanMapJob({ ...job(), state: "paused" }), null, "no Pause in round 1");
  assert.equal(cleanMapJobAnswer({ job: null }), null);
  assert.equal(cleanMapJob({ ...job(), done: 99e9 })?.done, 17_900_000_000, "never more than the whole");
});

test("the top line, the rule and the words of a download", () => {
  assert.equal(topWords({ used: 8_120_679_024, free: 176_000_000_000 }), "Maps use 7.56 GB · 163 GB free on this disk");
  assert.equal(topWords({ used: 0, free: null }), "Maps use 0 bytes");
  assert.match(ruleWords(5_000_000_000), /^A download needs its own size plus 4\.65 GB to stay free\. One map downloads/);
  assert.equal(speedWords(11_800_000), "11.2 MB/s");
  assert.equal(leftWords(30), "less than a minute left");
  assert.equal(leftWords(170), "about 3 min left");
  assert.equal(leftWords(59 * 60), "about 59 min left");
  assert.equal(leftWords(80 * 60), "about 1 h 20 min left");
  assert.equal(leftWords(118 * 60), "about 2 h left");
  assert.equal(leftWords(124 * 60), "about 2 h left");
  assert.equal(progressWords(job()), "1.21 GB of 16.6 GB · 11.2 MB/s · about 23 min left");
  assert.equal(progressWords(job({ speed: null, left_s: null })), "1.21 GB of 16.6 GB");
  assert.equal(progressWords(job({ total: 0, done: 0, speed: null, left_s: null })), "");
});

test("each row's words: size, sharpness, credit, the publisher's button", () => {
  assert.equal(sharpWords(row()), "Sharp to zoom 12 (the streets of a town)");
  assert.equal(rowSize(row()), "16.6 GB");
  assert.equal(rowSize(row({ installed_bytes: 8_120_679_024 })), "7.56 GB");
  assert.equal(creditWords(row()), "Open data, credit required · © OpenStreetMap contributors, Protomaps");
  assert.equal(publisherWords(row()), "Protomaps' page");
  assert.equal(publisherWords(row({ publisher: "Natural Earth" })), "Natural Earth's page");
});

test("the one button says what it does, or why it cannot", () => {
  assert.deepEqual(buttonWords(row()), { words: "Download · 16.6 GB", disabled: false, remove: false });
  assert.deepEqual(buttonWords(row({ state: "installed", in_use: true })),
    { words: "Installed · Remove", disabled: false, remove: true });
  assert.deepEqual(buttonWords(row({ blocked: "Another map is downloading" })),
    { words: "Another map is downloading", disabled: true, remove: false });
  assert.deepEqual(buttonWords(row({ blocked: "Needs 21.3 GB free; only 9.31 GB is free" })),
    { words: "Needs 21.3 GB free; only 9.31 GB is free", disabled: true, remove: false });
  assert.equal(buttonWords(row({ state: "removing" })).words, "Removed when Planeteer - MAATS next starts.");
  assert.equal(useWords(row({ state: "installed", in_use: true })), "In use");
  assert.equal(useWords(row({ state: "installed", in_use: false })), "Not used: a sharper street map is installed");
  assert.equal(useWords(row()), "");
});

test("the in-row questions and the end of a download", () => {
  assert.equal(cancelQuestion(job()), "Cancel? The 1.21 GB already downloaded is thrown away. A new download starts from zero.");
  assert.equal(cancelQuestion(job({ done: 0 })), "Cancel? What has arrived so far is thrown away. A new download starts from zero.");
  assert.equal(removeQuestion(row({ state: "installed", installed_bytes: 17_800_000_000 })),
    "Remove Very detailed (16.5 GB)? You can download it again later.");
  const installed = row({ state: "installed", in_use: true });
  assert.deepEqual(endWords(job({ state: "done", line: "SUCCESS" }), installed),
    { words: "Installed. The map uses it now: no restart needed.", refused: false });
  assert.deepEqual(endWords(job({ state: "done", line: "SUCCESS" }), { ...installed, in_use: false }),
    { words: "Installed. Not used: a sharper street map is installed.", refused: false });
  assert.deepEqual(endWords(job({ state: "done", line: "Made-up download: nothing was downloaded." }), row()),
    { words: "Made-up download: nothing was downloaded.", refused: false });
  assert.deepEqual(endWords(job({ state: "failed", line: "FAILED: the download stopped before the end" }), row()),
    { words: "The download stopped before the end.", refused: true });
  assert.deepEqual(endWords(job({ state: "cancelled", line: "" }), row()), { words: "Cancelled. Nothing was kept.", refused: false });
});

test("a failure is said as a plain sentence, without the tool's FAILED", () => {
  assert.equal(failedWords("FAILED: could not reach the map's server; check the internet connection, then press Download again"),
    "Could not reach the map's server; check the internet connection, then press Download again.");
  assert.equal(failedWords("FAILED: stopped when Planeteer - MAATS closed."), "Stopped when Planeteer - MAATS closed.");
  assert.equal(failedWords("Needs 21.3 GB free; only 9.31 GB is free"), "Needs 21.3 GB free; only 9.31 GB is free.");
  assert.equal(failedWords(""), "The download stopped.");
  assert.equal(failedWords("FAILED: "), "The download stopped.");
});

test("a map installed all the same is never 'nothing was kept'", () => {
  const installed = row({ state: "installed", in_use: true });
  assert.deepEqual(endWords(job({ state: "cancelled", line: "Cancelled. Nothing was kept." }), installed),
    { words: CANCELLED_KEPT_WORDS, refused: false });
  assert.deepEqual(endWords(job({ state: "cancelled", line: CANCELLED_KEPT_WORDS }), installed),
    { words: "Cancelled too late: the map was already installed, so it is kept.", refused: false });
  assert.deepEqual(endWords(job({ state: "failed", line: "FAILED: the map tool stopped." }), installed),
    { words: "The map is installed, but the last step went wrong: The map tool stopped.", refused: true });
});

test("removing the only street map warns that the map goes blank", () => {
  const basic = row({ id: "world-z8", name: "Basic", state: "installed", in_use: true, installed_bytes: 178 });
  const answer = { maps: [basic, row()], others: [] as Pack[] };
  assert.equal(isOnlyStreetMap(answer, basic), true);
  assert.equal(removeQuestion(basic, true),
    "Remove Basic (178 bytes)? You can download it again later. It is the only street map: the map will be blank until you download one.");
  assert.equal(removeQuestion(basic, false), "Remove Basic (178 bytes)? You can download it again later.");
  // Another street map installed, from the library or not: the map falls back to it.
  assert.equal(isOnlyStreetMap({ ...answer, maps: [basic, row({ state: "installed" })] }, basic), false);
  assert.equal(isOnlyStreetMap({ ...answer, others: [pack("world-z5", 5, "vector")] }, basic), false);
  // A picture map is no street map: it does not count.
  assert.equal(isOnlyStreetMap({ ...answer, others: [pack("satellite-z14", 14, "webp", "other")] }, basic), true);
  // A map not drawn: removing it changes nothing on the map.
  assert.equal(isOnlyStreetMap(answer, { ...basic, in_use: false }), false);
});

test("the names a screen reader hears say which map", () => {
  assert.equal(linkLabel(row()), "Protomaps' page, for Very detailed");
  assert.equal(barLabel("Standard"), "Download of Standard");
  assert.equal(cancelLabel("Standard"), "Cancel the download of Standard");
  assert.equal(barValueWords(job()), "Downloading: 1.21 GB of 16.6 GB · 11.2 MB/s · about 23 min left");
  assert.equal(barValueWords(job({ step: "Measuring", total: 0, done: 0, speed: null, left_s: null })), "Measuring");
  assert.equal(barValueWords(job({ step: "", speed: null, left_s: null })), "1.21 GB of 16.6 GB");
});

test("the toolbar's Maps button says in its tooltip how a map download is getting on", () => {
  assert.equal(mapsTipWords(null), MAPS_TIP_WORDS);
  assert.equal(mapsTipWords(undefined), MAPS_TIP_WORDS);
  assert.equal(MAPS_TIP_WORDS, "Maps: see, download and remove maps (Settings, Data, Map library)");
  assert.equal(mapsTipWords(job()),
    "A map is downloading: Very detailed. Downloading: 1.21 GB of 16.6 GB · 11.2 MB/s · about 23 min left. Click to see it.");
  assert.equal(mapsTipWords(job({ step: "", total: 0, done: 0, speed: null, left_s: null })),
    "A map is downloading: Very detailed. Starting. Click to see it.");
  // Ended, any way: the plain words again (the row in the library says how it ended).
  for (const state of ["done", "failed", "cancelled"] as const) assert.equal(mapsTipWords(job({ state })), MAPS_TIP_WORDS);
});

test("a pack that is not the library's says so, and a picture map that it is never drawn", () => {
  assert.equal(otherWords({ ...pack("world-z5", 5, "vector"), bytes: 15_055_243 }),
    "world-z5 · zoom 0 to 5 · 14.3 MB · not from the library");
  assert.equal(otherWords(pack("satellite-z14", 14, "webp", "other")),
    "satellite-z14 · zoom 0 to 14 · 1000 bytes · not from the library · not a street map: never drawn yet");
});

// ------------------------------------------------- Terrain (round 2 of the library)

test("the Terrain look draws the deepest TERRAIN pack, and appears only with a street map and a terrain map", () => {
  const street = pack("world-z5", 5, "vector");
  const terrain8 = pack("terrain-z8", 8, "webp", "terrain");
  const terrain7 = pack("terrain-z7", 7, "png", "terrain");
  assert.equal(chooseTerrainPack([street, terrain7, terrain8])?.id, "terrain-z8");
  assert.equal(chooseTerrainPack([street, pack("satellite-z9", 9, "webp", "other")]), undefined);
  // A pack called terrain of a kind no terrain map has is never drawn as one.
  assert.equal(chooseTerrainPack([pack("terrain-z9", 9, "jpeg", "terrain")]), undefined);
  // A terrain pack is never the street map.
  assert.equal(chooseStreetPack([street, terrain8])?.id, "world-z5");
  assert.deepEqual(availableStyles([street]), ["ops", "dark", "light", "neon"]);
  assert.deepEqual(availableStyles([street, terrain8]), ["ops", "dark", "light", "neon", "terrain"]);
  assert.deepEqual(availableStyles([terrain8]), [], "no street map: no look at all");
  assert.deepEqual(availableStyles(undefined), []);
  assert.deepEqual(ALL_STYLES, ["ops", "dark", "light", "neon", "terrain"]);
  // The fallback: Terrain without its maps draws Operations; the four others are drawn as chosen.
  assert.equal(lookToDraw("terrain", street, terrain8), "terrain");
  assert.equal(lookToDraw("terrain", street, undefined), "ops");
  assert.equal(lookToDraw("terrain", undefined, terrain8), "ops");
  for (const look of ["ops", "dark", "light", "neon"] as const) assert.equal(lookToDraw(look, street, undefined), look);
  assert.equal(FALLBACK_WORDS, "The Terrain map is not installed: showing Operations.");
});

test("the landscape rows: recommended, in use, the words after a download and before a removal", () => {
  const terrain = (more: Partial<MapRow> = {}): MapRow => row({
    id: "terrain-z8", group: "landscape", name: "Terrain", adds: ["terrain"], needs: ["street"],
    credit: "© Mapterhorn, Copernicus", publisher: "Mapterhorn", recommended: true, ...more,
  });
  const answer = cleanMaps({ maps: [terrain(), { ...terrain(), id: "terrain-z7", recommended: "yes" }], others: [],
    job: null, used: 0, free: null, spare: 5e9, folder: "%LOCALAPPDATA%\MAATS" });
  assert.deepEqual(answer?.maps.map((one) => one.recommended), [true, false]);
  assert.equal(LATER_WORDS, "Coming later: Atlas, Explorer and Satellite.");
  assert.equal(useWords(terrain({ state: "installed", in_use: true })), "In use");
  assert.equal(useWords(terrain({ state: "installed" })), "Not used: a sharper terrain map is installed");
  assert.equal(useWords(row({ state: "installed" })), "Not used: a sharper street map is installed");
  const installed = terrain({ state: "installed", in_use: true });
  assert.equal(endWords(job({ id: "terrain-z8", state: "done" }), installed).words,
    "Installed. The Terrain look is now in the map toolbar.");
  assert.equal(endWords(job({ id: "terrain-z8", state: "done" }), terrain({ state: "installed" })).words,
    "Installed. Not used: a sharper terrain map is installed.");
  // Removing the only terrain map takes the look away; it is never "the only street map".
  const maps = { maps: [installed, terrain({ id: "terrain-z7" })], others: [] };
  assert.equal(isOnlyTerrainMap(maps, installed), true);
  assert.equal(isOnlyStreetMap(maps, installed), false);
  assert.equal(isOnlyTerrainMap({ maps: [installed, terrain({ id: "terrain-z9", state: "installed" })] }, installed), false);
  assert.equal(removeQuestion({ name: "Terrain", bytes: 3_200_000_000, installed_bytes: null }, false, true),
    "Remove Terrain (2.98 GB)? You can download it again later. The Terrain look goes with it.");
  assert.equal(creditWords(installed), "Open data, credit required · © Mapterhorn, Copernicus");
  assert.equal(publisherWords(installed), "Mapterhorn's page");
});
