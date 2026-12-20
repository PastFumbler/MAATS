// Tests of the Map library's plain rules: which pack is the street map (the
// fault of a second kind of map), the checking of the engine's answers, and
// the words of the rows. Run with "npm test". Every number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addedLook, ALL_STYLES, availableStyles, barLabel, barValueWords, buttonWords, cancelLabel, CANCELLED_KEPT_WORDS,
  cancelQuestion, choosePlatesPack, chooseSatellitePack, chooseSeabedPack, chooseStreetPack, chooseTerrainPack, cleanAnyPacks,
  cleanMapJob, cleanMapJobAnswer, isServerPack, SERVER_IN_USE_WORDS, SERVER_SATELLITE_FALLBACK_WORDS, serverPacks,
  serverFallbackIn,
  cleanMaps, cleanPacks, creditWords, endWords, failedWords, FALLBACK_WORDS, fallbackWords, GROUP_ORDER, isOnlyStreetMap,
  isOnlyTerrainMap, LATER_WORDS, leftWords, linkLabel, lookToDraw, NOT_FOR_NAVIGATION_WORDS,
  MAPS_TIP_WORDS, mapsTipWords, otherWords, pauseLabel, pausedJob, pausedWords, progressWords, publisherWords,
  removeQuestion, resumeLabel, rowSize, ruleWords, SATELLITE_FALLBACK_WORDS, SATELLITE_GROUP_WORDS, sharpWords,
  speedWords, STREET_GROUP_WORDS, STYLE_KEYS, topWords, useWords,
} from "./maplibrarylogic";
import type { MapJob, MapRow, Pack, ServerPack } from "./protocol";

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

const server = (id: "server-street" | "server-satellite", maxzoom: number, more: Partial<ServerPack> = {}): ServerPack => {
  const street = id === "server-street";
  return {
    id, file: null, kind: street ? "basemap" : "satellite", tiles: street ? "vector" : "webp", minzoom: 0, maxzoom,
    bytes: null, catalog: null, build: "20261215", via: "server",
    tile_url: `/maptiles/${street ? "street" : "satellite"}/{z}/{x}/{y}.${street ? "mvt" : "webp"}?b=20261215`,
    tile_size: 512, credit: "made up", link: "", licence: "made up", ...more,
  };
};

test("a map of the user's own server is drawn where it is sharper; a pack on this PC as sharp wins (decision D7)", () => {
  const packs = [pack("world-z5", 5, "vector"), server("server-street", 13), server("server-satellite", 10)];
  assert.equal(chooseStreetPack(packs)?.id, "server-street");
  assert.equal(chooseSatellitePack(packs)?.id, "server-satellite");
  assert.deepEqual(availableStyles(packs), ["ops", "satellite"]);
  // The server alone is enough for Operations and Satellite (nothing installed on this PC).
  assert.deepEqual(availableStyles(packs.slice(1)), ["ops", "satellite"]);
  // A tie: this PC's own map, wherever it is in the list (it works offline and costs no traffic).
  assert.equal(chooseStreetPack([server("server-street", 13), pack("world-z13", 13, "vector")])?.id, "world-z13");
  assert.equal(chooseSatellitePack([server("server-satellite", 10), pack("satellite-z10", 10, "webp", "satellite")])?.id,
    "satellite-z10");
  // Sharper on this PC: this PC's.
  assert.equal(chooseStreetPack([pack("world-z14", 14, "vector"), server("server-street", 13)])?.id, "world-z14");
  // Never Terrain, Seabed or the plates from a server.
  assert.equal(chooseTerrainPack(packs), undefined);
  assert.equal(chooseSeabedPack(packs), undefined);
  assert.equal(choosePlatesPack(packs), undefined);
});

test("a map of the user's own server is drawn only from the engine's own tile route (checked: untrusted)", () => {
  assert.ok(isServerPack(server("server-street", 13)));
  for (const tile_url of [
    "https://maps.example.org/maps/v1/street/{z}/{x}/{y}.mvt", "//maps.example.org/maptiles/street/{z}/{x}/{y}.mvt?b=1",
    "/maptiles/street/{z}/{x}/{y}.webp?b=1", "/maptiles/satellite/{z}/{x}/{y}.mvt?b=1", "/maptiles/street/{z}/{x}/{y}.mvt",
    "/maptiles/street/{z}/{x}/{y}.mvt?b=1&x=2", "/packs/world-z8.pmtiles", "/maptiles/street/{z}/{x}/{y}.mvt?b=a b",
  ]) {
    assert.equal(isServerPack(server("server-street", 13, { tile_url })), false, tile_url);
  }
  assert.equal(isServerPack(server("server-street", 13, { kind: "satellite" })), false);
  assert.equal(isServerPack(server("server-street", 13, { tiles: "webp" })), false);
  assert.equal(isServerPack(server("server-street", 13, { tile_size: 256 })), false, "drawn only at 512 pixels");
  assert.equal(isServerPack(server("server-street", 16)), false, "deeper than any server map");
  assert.equal(isServerPack({ ...server("server-street", 13), id: "server-terrain" }), false);
  assert.equal(chooseStreetPack([server("server-street", 13, { tile_url: "https://elsewhere.example/{z}/{x}/{y}" })]),
    undefined);
  // The websocket's packs: this PC's checked as before, the server's kept only when they can be drawn.
  const cleaned = cleanAnyPacks([
    { id: "world-z5", file: "world-z5.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 5, bytes: 9 },
    { ...server("server-street", 13), extra: "dropped" },
    { ...server("server-satellite", 10), tile_url: "https://elsewhere.example/{z}/{x}/{y}.webp" },
    { id: "x", file: "../x.pmtiles", kind: "basemap", minzoom: 0, maxzoom: 5, bytes: 1 },
  ]);
  assert.deepEqual(cleaned?.map((one) => one.id), ["world-z5", "server-street"]);
  assert.deepEqual(serverPacks(cleaned ?? []).map((one) => one.id), ["server-street"]);
  assert.equal(cleanAnyPacks("junk"), null);
});

test("Satellite falls back with words that say why when a map pass is set; a local row says when it is used", () => {
  assert.equal(fallbackWords("satellite", true), SERVER_SATELLITE_FALLBACK_WORDS);
  assert.equal(fallbackWords("satellite", false), SATELLITE_FALLBACK_WORDS);
  assert.equal(fallbackWords("terrain", true), FALLBACK_WORDS);
  assert.equal(serverFallbackIn([{ kind: "ships" }, { kind: "maps", server_state: "unreachable" }]), "away");
  assert.equal(serverFallbackIn([{ kind: "maps", server_state: "limited" }]), "away");
  assert.equal(serverFallbackIn([{ kind: "maps", server_state: "checking" }]), "waiting", "still being asked at start");
  assert.equal(serverFallbackIn([{ kind: "maps", server_state: "off" }]), "none", "switched off: simply not on this PC");
  assert.equal(serverFallbackIn([{ kind: "ships" }]), "none");
  assert.equal(serverFallbackIn(undefined), "none");
  assert.equal(useWords(row({ state: "installed", in_use: true }), true), SERVER_IN_USE_WORDS);
  assert.equal(useWords(row({ state: "installed", in_use: true }), false), "In use");
  assert.equal(lookToDraw("satellite", server("server-street", 13), undefined, undefined, server("server-satellite", 10)),
    "satellite");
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
    maps: [row(), { ...row(), id: "../x" }, { ...row(), state: "frozen" }], others: [], job: job(),
    used: 8_120_679_024, free: 176e9, spare: 5e9, folder: "C:\\Users\\someone\\AppData\\Local\\MAATS",
  });
  assert.ok(answer);
  assert.deepEqual(answer.maps.map((one) => one.id), ["world-z12"]);
  assert.equal(answer.folder, "the data folder");
  assert.equal(answer.job?.state, "running");
  assert.equal(cleanMaps({ maps: "no" }), null);
  assert.equal(cleanMapJob({ ...job(), state: "frozen" }), null, "a state the library does not know");
  assert.equal(cleanMapJobAnswer({ job: null }), null);
  assert.equal(cleanMapJob({ ...job(), done: 99e9 })?.done, 17_900_000_000, "never more than the whole");
});

test("the top line, the rule and the words of a download", () => {
  assert.equal(topWords({ used: 8_120_679_024, free: 176_000_000_000 }), "Maps use 7.56 GB · 163 GB free on this disk");
  assert.equal(topWords({ used: 0, free: null }), "Maps use 0 bytes");
  assert.match(ruleWords(5_000_000_000), new RegExp("^A download needs room for itself, and for some maps about the same "
    + "again while the map is made, plus 4\\.65 GB to stay free\\. One map downloads"));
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
  assert.deepEqual(availableStyles([street]), ["ops"]);
  assert.deepEqual(availableStyles([street, terrain8]), ["ops", "terrain"]);
  assert.deepEqual(availableStyles([terrain8]), [], "no street map: no look at all");
  assert.deepEqual(availableStyles(undefined), []);
  assert.deepEqual(ALL_STYLES, ["ops", "satellite", "terrain", "seabed"]);
  // The fallback: Terrain without its maps draws Operations; Operations is drawn as chosen.
  assert.equal(lookToDraw("terrain", street, terrain8), "terrain");
  assert.equal(lookToDraw("terrain", street, undefined), "ops");
  assert.equal(lookToDraw("terrain", undefined, terrain8), "ops");
  assert.equal(lookToDraw("ops", street, undefined), "ops");
  // A look of an older version (Dark, Light, Neon) is drawn as Operations.
  for (const old of ["dark", "light", "neon"]) assert.equal(lookToDraw(old as "ops", street, undefined), "ops");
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
  // Nothing is promised for later: the owner took the other looks off the plan.
  assert.equal(LATER_WORDS, "");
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


// ------------------------------------------------- Seabed and Tectonic plates

const seabedRow = (more: Partial<MapRow> = {}): MapRow => row({
  id: "seabed-z7", group: "sea", name: "Seabed", adds: ["seabed"], needs: ["street"], bytes: 404_000_000,
  licence: "Free to use, credit required", credit: "GEBCO Compilation Group (2026)", publisher: "GEBCO",
  resumable: true, ...more,
});
const platesRow = (more: Partial<MapRow> = {}): MapRow => row({
  id: "plates", group: "geology", name: "Tectonic plates", adds: ["plates"], needs: [], bytes: 340_000,
  licence: "ODC-By 1.0", credit: "Bird (2003)", publisher: "Peter Bird", ...more,
});

test("the Seabed look draws the deepest seabed pack, and appears only with a street map and a seabed map", () => {
  const street = pack("world-z5", 5, "vector");
  const seabed7 = pack("seabed-z7", 7, "webp", "seabed");
  const terrain8 = pack("terrain-z8", 8, "webp", "terrain");
  assert.equal(chooseSeabedPack([street, pack("seabed-z6", 6, "webp", "seabed"), seabed7])?.id, "seabed-z7");
  assert.equal(chooseSeabedPack([street, terrain8]), undefined, "a terrain map is not a seabed map");
  assert.equal(chooseSeabedPack([pack("seabed-x", 6, "jpeg", "seabed")]), undefined, "a tile type no seabed map has");
  assert.equal(chooseTerrainPack([seabed7]), undefined, "a seabed map is not a terrain map");
  assert.equal(chooseStreetPack([street, seabed7])?.id, "world-z5", "nor ever the street map");
  assert.deepEqual(availableStyles([street, seabed7]), ["ops", "seabed"]);
  assert.deepEqual(availableStyles([street, terrain8, seabed7]), ["ops", "terrain", "seabed"]);
  assert.deepEqual(availableStyles([seabed7]), [], "no street map: no look at all");
  assert.equal(lookToDraw("seabed", street, undefined, seabed7), "seabed");
  assert.equal(lookToDraw("seabed", street, terrain8, undefined), "ops");
  assert.equal(lookToDraw("seabed", undefined, undefined, seabed7), "ops");
  assert.equal(lookToDraw("terrain", street, undefined, seabed7), "ops", "a seabed map does not stand in for Terrain");
  assert.equal(fallbackWords("seabed"), "The Seabed map is not installed: showing Operations.");
  assert.equal(fallbackWords("terrain"), FALLBACK_WORDS);
});

test("the plates file: one GeoJSON file of the catalogue, never a tile pack or a path", () => {
  const plates: Pack = { id: "plates", file: "plates.geojson", kind: "plates", tiles: "geojson", minzoom: 0, maxzoom: 0,
    bytes: 340_000 };
  assert.equal(choosePlatesPack([pack("world-z5", 5, "vector"), plates])?.id, "plates");
  assert.equal(choosePlatesPack([{ ...plates, file: "plates.pmtiles" }]), undefined);
  assert.equal(choosePlatesPack([{ ...plates, kind: "basemap" }]), undefined);
  assert.equal(choosePlatesPack(undefined), undefined);
  // The engine's list is checked as for any pack: a .geojson file is allowed, a path never.
  assert.deepEqual(cleanPacks([plates, { ...plates, id: "x", file: "../plates.geojson" }]), [plates]);
  assert.equal(chooseStreetPack([plates]), undefined, "the plates are never the street map");
  assert.deepEqual(availableStyles([pack("world-z5", 5, "vector"), plates]), ["ops"]);
});

test("the groups: Street, Satellite, Landscape, Sea, Geology; depths are for looking", () => {
  assert.deepEqual(GROUP_ORDER, ["street", "satellite", "landscape", "sea", "geology"]);
  assert.equal(NOT_FOR_NAVIGATION_WORDS, "Depths are for looking, not for navigation.");
});

test("the seabed row: its own words after a download and before a removal", () => {
  assert.equal(addedLook(seabedRow()), "seabed");
  assert.equal(addedLook(row({ group: "landscape", adds: ["terrain"] })), "terrain");
  assert.equal(addedLook(platesRow()), "plates");
  assert.equal(addedLook(row()), null);
  const installed = seabedRow({ state: "installed", in_use: true });
  assert.equal(useWords(installed), "In use");
  assert.equal(useWords(seabedRow({ state: "installed" })), "Not used: a sharper seabed map is installed");
  assert.equal(endWords(job({ id: "seabed-z7", state: "done" }), installed).words,
    "Installed. The Seabed look is now in the map toolbar.");
  assert.equal(endWords(job({ id: "seabed-z6", state: "done" }), seabedRow({ id: "seabed-z6", state: "installed" })).words,
    "Installed. Not used: a sharper seabed map is installed.");
  // A terrain map installed does not keep the Seabed look: removing the only seabed map takes it away.
  const terrain = row({ id: "terrain-z8", group: "landscape", adds: ["terrain"], state: "installed", in_use: true });
  assert.equal(isOnlyTerrainMap({ maps: [installed, terrain] }, installed), true);
  assert.equal(isOnlyTerrainMap({ maps: [installed, terrain] }, terrain), true);
  assert.equal(isOnlyTerrainMap({ maps: [installed, seabedRow({ id: "seabed-z6", state: "installed" })] }, installed),
    false);
  assert.equal(removeQuestion(installed, false, true), "Remove Seabed (385 MB)? You can download it again later. "
    + "The Seabed look, and the sea floor under Terrain, go with it.");
  assert.equal(creditWords(installed), "Free to use, credit required · GEBCO Compilation Group (2026)");
  assert.equal(publisherWords(installed), "GEBCO's page");
});

test("the plates row: installed turns nothing on; removing it takes the switch away", () => {
  const installed = platesRow({ state: "installed", in_use: true });
  assert.equal(useWords(installed), "In use");
  assert.equal(endWords(job({ id: "plates", state: "done" }), installed).words,
    "Installed. Turn on Tectonic plates in Settings, Display (or press E).");
  assert.equal(isOnlyTerrainMap({ maps: [installed] }, installed), true);
  assert.equal(removeQuestion(installed, false, true),
    "Remove Tectonic plates (332 KB)? You can download it again later. The Tectonic plates switch goes with it.");
  assert.equal(removeQuestion(installed, false, false), "Remove Tectonic plates (332 KB)? You can download it again later.");
});

test("a paused download: checked, its still bar, its words, and its buttons' names", () => {
  const answer = cleanMaps({
    maps: [{ ...seabedRow(), state: "paused", paused_bytes: 120_000_000, paused_total: 404_000_000 },
      { ...seabedRow(), id: "seabed-b", paused_bytes: 5, paused_total: "lots" }],
    others: [], job: { ...job({ id: "seabed-z7" }), state: "paused", line: "Paused. Press Resume to carry on from here." },
    used: 0, free: null, spare: 5e9, folder: "x",
  });
  assert.ok(answer);
  const [paused, other] = answer.maps;
  assert.equal(paused?.state, "paused");
  assert.equal(paused?.resumable, true);
  assert.equal(paused?.paused_bytes, 120_000_000);
  assert.equal(other?.paused_bytes, null, "only a paused row holds bytes");
  assert.equal(other?.paused_total, null);
  assert.equal(cleanMaps({ maps: [{ ...row(), resumable: "yes" }], others: [] })?.maps[0]?.resumable, false);
  assert.equal(answer.job?.state, "paused");
  assert.equal(endWords(answer.job!, paused).words, "Paused. Press Resume to carry on from here.");
  assert.equal(pausedWords(paused!), "Paused at 114 MB of 385 MB.");
  assert.equal(pausedWords(seabedRow()), "Paused.");
  assert.deepEqual(pausedJob(paused!), { done: 120_000_000, total: 404_000_000 });
  assert.equal(cancelQuestion(pausedJob(paused!)),
    "Cancel? The 114 MB already downloaded is thrown away. A new download starts from zero.");
  assert.deepEqual(buttonWords(paused!), { words: "Paused", disabled: true, remove: false });
  assert.equal(pauseLabel("Seabed"), "Pause the download of Seabed");
  assert.equal(resumeLabel("Seabed"), "Resume the download of Seabed");
});

test("while a seabed map is converted, the row counts in percent, never in bytes per second", () => {
  const converting = job({ id: "seabed-z7", step: "Converting", done: 2730, total: 5461, speed: 40, left_s: 90 });
  assert.equal(progressWords(converting), "49% · about 2 min left");
  assert.equal(barValueWords(converting), "Converting: 49% · about 2 min left");
  assert.equal(progressWords({ ...converting, left_s: null }), "49%");
  assert.equal(progressWords(job({ step: "Downloading" })), "1.21 GB of 16.6 GB · 11.2 MB/s · about 23 min left");
});

// ------------------------------------------------------------------ Satellite

const satelliteRow = (more: Partial<MapRow> = {}): MapRow => row({
  id: "satellite-z10", group: "satellite", name: "Satellite", adds: ["satellite"], needs: ["street"],
  sharp_to: 10, sharp_words: "a region or a large city", bytes: 9_120_145_963,
  licence: "Open data (CC BY 4.0 and public domain), credit required",
  credit: "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory", publisher: "VersaTiles",
  recommended: true, resumable: true, ...more,
});

test("the Satellite look draws the deepest satellite pack, and appears only with a street map and a satellite map", () => {
  const street = pack("world-z5", 5, "vector");
  const satellite10 = pack("satellite-z10", 10, "webp", "satellite");
  const satellite9 = pack("satellite-z9", 9, "webp", "satellite");
  const terrain8 = pack("terrain-z8", 8, "webp", "terrain");
  const seabed7 = pack("seabed-z7", 7, "webp", "seabed");
  assert.equal(chooseSatellitePack([street, satellite9, satellite10])?.id, "satellite-z10");
  assert.equal(chooseSatellitePack([satellite10, satellite9])?.id, "satellite-z10");
  assert.equal(chooseSatellitePack([pack("satellite-z10", 10, "png", "satellite")])?.id, "satellite-z10", "the tests' PNG");
  assert.equal(chooseSatellitePack([pack("satellite-z10", 10, "jpeg", "satellite")]), undefined, "a tile type it never has");
  assert.equal(chooseSatellitePack([pack("satellite-z10", 10, "webp", "other")]), undefined, "the engine decides the kind");
  assert.equal(chooseSatellitePack([street, terrain8, seabed7]), undefined);
  assert.equal(chooseStreetPack([street, satellite10])?.id, "world-z5", "never the street map");
  assert.equal(chooseTerrainPack([satellite10]), undefined);
  assert.equal(chooseSeabedPack([satellite10]), undefined);
  assert.deepEqual(availableStyles([street, satellite10]), ["ops", "satellite"]);
  assert.deepEqual(availableStyles([street, seabed7, terrain8, satellite10]), ["ops", "satellite", "terrain", "seabed"]);
  assert.deepEqual(availableStyles([satellite10]), [], "no street map: no look at all");
  assert.equal(lookToDraw("satellite", street, undefined, undefined, satellite10), "satellite");
  assert.equal(lookToDraw("satellite", street, terrain8, seabed7, undefined), "ops");
  assert.equal(lookToDraw("satellite", undefined, undefined, undefined, satellite10), "ops");
  assert.equal(lookToDraw("terrain", street, undefined, undefined, satellite10), "ops", "no stand-in for Terrain");
  assert.equal(fallbackWords("satellite"), "The Satellite map is not installed: showing Operations.");
  assert.equal(SATELLITE_FALLBACK_WORDS, fallbackWords("satellite"));
});

test("the keys: 1 Operations, 2 Satellite, 5 Terrain, 6 Seabed; 3 and 4 are no look's", () => {
  assert.deepEqual(STYLE_KEYS, { ops: "1", satellite: "2", terrain: "5", seabed: "6" });
  assert.deepEqual(ALL_STYLES.map((id) => STYLE_KEYS[id]), ["1", "2", "5", "6"]);
  assert.ok(!Object.values(STYLE_KEYS).includes("3") && !Object.values(STYLE_KEYS).includes("4"));
});

test("the satellite rows: their group, in use, the words after a download and before a removal", () => {
  assert.equal(addedLook(satelliteRow()), "satellite");
  assert.equal(addedLook(row({ group: "other", adds: ["satellite"] })), "satellite");
  assert.equal(addedLook(row()), null, "a street map adds no look of its own");
  assert.equal(sharpWords(satelliteRow()), "Sharp to zoom 10 (a region or a large city)");
  assert.equal(rowSize(satelliteRow()), "8.49 GB");
  assert.equal(rowSize(satelliteRow({ bytes: 2_849_654_091 })), "2.65 GB");
  assert.equal(buttonWords(satelliteRow()).words, "Download · 8.49 GB");
  assert.equal(creditWords(satelliteRow()), "Open data (CC BY 4.0 and public domain), credit required · VersaTiles; "
    + "contains modified Copernicus Sentinel data; NASA Earth Observatory");
  assert.equal(publisherWords(satelliteRow()), "VersaTiles' page");
  assert.equal(linkLabel(satelliteRow()), "VersaTiles' page, for Satellite");
  assert.equal(useWords(satelliteRow({ state: "installed", in_use: true })), "In use");
  assert.equal(useWords(satelliteRow({ state: "installed" })), "Not used: a sharper satellite map is installed");
  const installed = satelliteRow({ state: "installed", in_use: true });
  assert.equal(endWords(job({ id: "satellite-z10", state: "done" }), installed).words,
    "Installed. The Satellite look is now in the map toolbar.");
  assert.equal(endWords(job({ id: "satellite-z9", state: "done" }), satelliteRow({ id: "satellite-z9", state: "installed" })).words,
    "Installed. Not used: a sharper satellite map is installed.");
  const small = satelliteRow({ id: "satellite-z9", name: "Satellite, small", state: "installed" });
  assert.equal(isOnlyTerrainMap({ maps: [installed, small] }, installed), false, "the small one stays");
  assert.equal(isOnlyTerrainMap({ maps: [installed, satelliteRow({ id: "satellite-z9" })] }, installed), true);
  assert.equal(isOnlyStreetMap({ maps: [installed], others: [] }, installed), false);
  assert.equal(removeQuestion({ ...installed, installed_bytes: null }, false, true),
    "Remove Satellite (8.49 GB)? You can download it again later. The Satellite look goes with it.");
});

test("the group words: what the Satellite group adds, and that Operations is drawn from the street map", () => {
  assert.equal(STREET_GROUP_WORDS, "Operations is drawn from it, and the other looks take their names and borders "
    + "from it; the sharpest one installed is used.");
  assert.equal(SATELLITE_GROUP_WORDS, "Adds the Satellite look to the map toolbar: photos of the earth from space. "
    + "Zoomed in close they fade into the street map, which also gives the names and borders, so it needs one; a "
    + "sharper street map shows more streets when zoomed in. While it downloads and is made, it needs about twice its "
    + "size free on the disk.");
  for (const words of [STREET_GROUP_WORDS, SATELLITE_GROUP_WORDS]) assert.doesNotMatch(words, /Dark|Neon|Light look/);
});
