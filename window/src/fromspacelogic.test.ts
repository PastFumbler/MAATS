// Tests of the From satellites layers' plain rules (docs/ARCHITECTURE.md,
// "From satellites"): checking the engine's answer, the clouds' bands, the
// card's words, the colours, and where the layers go in a style. Run with
// "npm test". Every number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { countriesBefore } from "./countrylogic";
import { creditGroups } from "./creditlogic";
import {
  ashBefore, ashHeightWords, ashLabel, ashTitle, ashWords, FIRE_HIGH, FIRE_NIGHT, FIRE_SATELLITE, fireMoreWords, firePoint,
  fireRows, fireZoomStep, frpStep, FRP_STEPS, frpWords, readFires, thinFires, utcDay, AURORA_LABELS, AURORA_STEPS, auroraWords, bandOf, BANDS, cleanSpace, cloudPaint, cloudWords, creditWords,
  kpWords, nightBefore, NO_SPACE, RADIO_LABELS, RADIO_STEPS, radioWords, scaleWords, spaceAny, spaceBefore, stepsGradient,
  STRIP_WORDS, troubleWords, utcClock, WORDS,
} from "./fromspacelogic";
import type { AshArea, FireData } from "./fromspacelogic";
import type { SourceStatus } from "./protocol";
import { wxBeforeLayer } from "./wxlogic";

const NOW = Date.UTC(2026, 11, 10, 12, 0) / 1000;           // a made-up moment
const STAMP = "202612101130-202612101130-202612101140-202612101000";
const EUROPE = { id: "gmgsi", words: "Europe, Africa and the Indian Ocean", time: NOW - 7200, hourly: true, older: null, partial: false };

const goodClouds = {
  on: true, loading: false, tiles: `/space/clouds/${STAMP}/{z}/{x}/{y}.png`, maxzoom: 5,
  parts: [
    { id: "goes-west", words: "Pacific", time: NOW - 1800, hourly: false, older: null, partial: false },
    { id: "goes-east", words: "Americas", time: NOW - 1800, hourly: false, older: null, partial: false },
    { id: "himawari", words: "Asia", time: NOW - 2400, hourly: false, older: null, partial: false }, EUROPE,
  ],
  missing: [], gap: null, trouble: "", retry_at: null, fetched: NOW - 60,
};

const goodAurora = {
  on: true, loading: false, tiles: "/space/aurora/202612101235-0a1b2c3d/{z}/{x}/{y}.png", maxzoom: 4,
  observed: NOW - 600, forecast: NOW + 2100, scales: { R: { scale: 0, text: "none" }, S: { scale: 0, text: "none" },
    G: { scale: 1, text: "minor" } }, kp: 4.33, kp_time: NOW - 60, trouble: "", retry_at: null, fetched: NOW - 60,
  radio: { on: true, loading: false, tiles: "/space/radio/202612101150-00ff00ff/{z}/{x}/{y}.png", maxzoom: 4,
    time: NOW - 600, top_mhz: 24.6, trouble: "" },
};

// ------------------------------------------------------------------ U1 the engine's answer

test("the engine's answer is checked: good fields kept, bad ones dropped", () => {
  const made = cleanSpace({ rev: 7, clouds: goodClouds, fires: { on: false }, ash: { on: false }, aurora: goodAurora });
  assert.equal(made.rev, 7);
  assert.equal(made.clouds.tiles, goodClouds.tiles);
  assert.deepEqual(made.clouds.parts.map((part) => part.id), ["goes-west", "goes-east", "himawari", "gmgsi"]);
  assert.deepEqual(made.clouds.parts[3], EUROPE);
  assert.equal(made.clouds.parts[0]!.hourly, false);
  assert.equal(made.clouds.gap, null);
  // The hourly part's "older": only a whole number earlier than its time.
  for (const [older, kept] of [[NOW - 10800, NOW - 10800], [NOW - 7200, null], [NOW, null], [NOW - 10800.5, null],
    ["soon", null], [undefined, null]] as const) {
    const one = cleanSpace({ clouds: { ...goodClouds, parts: [{ ...EUROPE, older }] } }).clouds.parts[0]!;
    assert.equal(one.older, kept, String(older));
  }
  assert.equal(cleanSpace({ clouds: { ...goodClouds, parts: [{ ...EUROPE, hourly: "yes" }] } }).clouds.parts[0]!.hourly, false);
  assert.equal(cleanSpace({ clouds: { ...goodClouds, gap: "no-reader" } }).clouds.gap, "no-reader");
  assert.deepEqual(cleanSpace({ clouds: { ...goodClouds, parts: [], missing: ["gmgsi", "x"] } }).clouds.missing, ["gmgsi"]);
  assert.equal(made.clouds.maxzoom, 5);
  assert.equal(made.aurora.kp, 4.33);
  assert.equal(made.aurora.radio.top_mhz, 24.6);
  assert.equal(made.fires.on, false);
  // Tiles that are not the engine's own address are refused.
  for (const tiles of ["https://elsewhere.example/{z}/{x}/{y}.png", "/wx/radar/1/{z}/{x}/{y}.png",
    `/space/clouds/${STAMP}/{z}/{x}/{y}.jpg`, "/space/other/1/{z}/{x}/{y}.png", `//space/clouds/${STAMP}/{z}/{x}/{y}.png`, 7]) {
    assert.equal(cleanSpace({ clouds: { ...goodClouds, tiles } }).clouds.tiles, null, String(tiles));
  }
  const odd = cleanSpace({
    rev: -3, clouds: { ...goodClouds, parts: [{ id: "meteosat", time: NOW }, { id: "goes-west", time: "soon" }, 5,
      { id: "himawari", words: "Asia", time: NOW }], missing: ["goes-west", "elsewhere"], maxzoom: 40 },
    aurora: { ...goodAurora, kp: 12, scales: { G: { scale: 9 } }, radio: "yes" },
    fires: { on: true, data: "https://elsewhere.example/x.bin", count: -5 },
    ash: { on: true, areas: [{ id: "x" }, { id: "a:00ff", geometry: { type: "Point", coordinates: [1, 2] }, label: [1, 2] }] },
  });
  assert.equal(odd.rev, 0);
  assert.deepEqual(odd.clouds.parts.map((part) => part.id), ["himawari"]);
  assert.deepEqual(odd.clouds.missing, ["goes-west"]);
  assert.equal(odd.clouds.maxzoom, 5);
  assert.equal(odd.aurora.kp, null);
  assert.equal(odd.aurora.scales?.G.scale, 0);
  assert.equal(odd.aurora.radio.on, false);
  assert.equal(odd.fires.data, null);
  assert.equal(odd.fires.count, 0);
  assert.deepEqual(odd.ash.areas.map((area) => area.id), ["a:00ff"]);
  assert.deepEqual(cleanSpace(null), NO_SPACE);
  assert.deepEqual(cleanSpace("space"), NO_SPACE);
  // A layer that is off keeps only its trouble words (the none source: "Not available with this source.").
  const none = cleanSpace({ clouds: { on: false, trouble: "Not available with this source." } });
  assert.equal(none.clouds.on, false);
  assert.equal(none.clouds.trouble, "Not available with this source.");
});

// ------------------------------------------------------------------ U2 the bands

test("the clouds' bands meet where the engine's do", () => {
  assert.deepEqual(BANDS["goes-west"], [-178.25, -106.2]);
  assert.equal(bandOf(-178.25), "goes-west");
  assert.equal(bandOf(-178.26), "himawari");
  assert.equal(bandOf(-179), "himawari");
  assert.equal(bandOf(-106.21), "goes-west");
  assert.equal(bandOf(-106.2), "goes-east");
  assert.equal(bandOf(-5.01), "goes-east");
  assert.equal(bandOf(-5), "gmgsi");
  assert.equal(bandOf(70.49), "gmgsi");
  assert.equal(bandOf(70.5), "himawari");
  assert.equal(bandOf(180), "himawari");
  assert.equal(bandOf(540), "himawari");
  assert.equal(bandOf(-360 + 20), "gmgsi");
  assert.deepEqual(BANDS.gmgsi, [-5.0, 70.5]);
  // Every longitude is drawn by one part: the bands meet end to end.
  for (let lon = -180; lon < 180; lon += 0.25) assert.ok(bandOf(lon) in BANDS, String(lon));
});

// ------------------------------------------------------------------ U3 the clouds' words

test("the clouds' lines: four parts, one missing, all missing, the hourly strip, loading and trouble", () => {
  const clouds = cleanSpace({ clouds: goodClouds }).clouds;
  const europe = "Europe, Africa and the Indian Ocean: 10:00 UTC, hourly, about 120 min old.";
  // The 10-minute parts' age is theirs alone; the hourly strip says its own.
  assert.deepEqual(cloudWords(clouds, NOW), ["Clouds: Pacific 11:30, Americas 11:30, Asia 11:20 UTC, about 40 min old.", europe]);
  const parts = goodClouds.parts.slice(0, 3);
  const older = cleanSpace({ clouds: { ...goodClouds, parts: [...parts, { ...EUROPE, older: NOW - 10800 }] } }).clouds;
  assert.equal(cloudWords(older, NOW)[1],
    "Europe, Africa and the Indian Ocean: 10:00 UTC (parts from 09:00), hourly, about 120 min old.");
  // Parts with no picture at all now (Meteosat's files missing for hours): said on a line of its own.
  const partial = cleanSpace({ clouds: { ...goodClouds, parts: [...parts, { ...EUROPE, partial: true }] } }).clouds;
  assert.equal(partial.parts[3]!.partial, true);
  assert.deepEqual(cloudWords(partial, NOW).slice(1), [europe, "Parts of Europe, Africa and the Indian Ocean: not available now."]);
  assert.equal(cleanSpace({ clouds: { ...goodClouds, parts: [{ ...EUROPE, partial: "yes" }] } }).clouds.parts[0]!.partial, false);
  const gone = cleanSpace({ clouds: { ...goodClouds, parts, missing: ["gmgsi"] } }).clouds;
  assert.deepEqual(cloudWords(gone, NOW).slice(1), ["Europe, Africa and the Indian Ocean: not available now."]);
  const noReader = cleanSpace({ clouds: { ...goodClouds, parts, gap: "no-reader" } }).clouds;
  assert.deepEqual(cloudWords(noReader, NOW).slice(1), ["Europe, Africa and the Indian Ocean: not available in this copy of the app."]);
  // Not decided yet (the first round, or its part still to come): no line for the strip.
  assert.deepEqual(cloudWords(cleanSpace({ clouds: { ...goodClouds, parts } }).clouds, NOW).length, 1);
  const one = cleanSpace({ clouds: { ...goodClouds, parts: goodClouds.parts.slice(1), missing: ["goes-west"] } }).clouds;
  assert.equal(cloudWords(one, NOW)[0], "Clouds: Pacific not available now, Americas 11:30, Asia 11:20 UTC, about 40 min old.");
  // The three 10-minute parts missing, the strip shown: both said, and nothing is loading.
  const onlyEurope = cleanSpace({ clouds: { ...goodClouds, parts: [EUROPE], missing: ["goes-west", "goes-east", "himawari"] } }).clouds;
  assert.deepEqual(cloudWords(onlyEurope, NOW), ["Clouds: Pacific, Americas and Asia not available now.", europe]);
  const none = cleanSpace({ clouds: { ...goodClouds, tiles: null, parts: [],
    missing: ["goes-west", "goes-east", "himawari", "gmgsi"] } }).clouds;
  assert.deepEqual(cloudWords(none, NOW), ["Clouds: Pacific, Americas and Asia not available now.",
    "Europe, Africa and the Indian Ocean: not available now."]);
  const loading = cleanSpace({ clouds: { ...goodClouds, tiles: null, parts: [], loading: true, fetched: null } }).clouds;
  assert.deepEqual(cloudWords(loading, NOW), [WORDS.loading]);
  const trouble = cleanSpace({ clouds: { ...goodClouds, trouble: "The service did not answer.", retry_at: NOW + 110 } }).clouds;
  assert.deepEqual(cloudWords(trouble, NOW).slice(1), [europe, "The service did not answer. Trying again in 2 min."]);
  assert.deepEqual(cloudWords(cleanSpace({ clouds: { on: false } }).clouds, NOW), []);
  // Some pictures could not be fetched lately (GIBS busy or refusing): said under the times.
  const held = cleanSpace({ clouds: { ...goodClouds, held_back: true } }).clouds;
  assert.deepEqual(cloudWords(held, NOW).slice(1), [europe, "Some cloud pictures could not be fetched just now."]);
  assert.equal(cleanSpace({ clouds: goodClouds }).clouds.held_back, false);
  assert.match(WORDS.cloudNote, /The far north and south are not seen\.$/);
  assert.equal(troubleWords("The service is busy", null, NOW), "The service is busy.");
  assert.equal(troubleWords("The service is busy.", NOW + 1, NOW), "The service is busy. Trying again in 1 min.");
  assert.equal(utcClock(NOW + 65), "12:01");
  assert.equal(WORDS.gap, "Europe, Africa and the Indian Ocean: not available in this copy of the app.");
  assert.equal(WORDS.creditClouds, "Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari); over Europe, "
    + "Africa and the Indian Ocean, NOAA/NESDIS GMGSI, which includes EUMETSAT Meteosat data, recoloured here and not "
    + "endorsed by NOAA.");
});

// ------------------------------------------------------------------ U7 the colours

test("the aurora's and the radio fade's colours are the pinned numbers (the engine reads the same text)", () => {
  assert.deepEqual(AURORA_STEPS.map((step) => [step.value, step.colour, step.alpha]), [
    [10, "#46dc78", 0.25], [30, "#3ce66e", 0.45], [50, "#b4e646", 0.55], [70, "#f0b43c", 0.62], [90, "#eb5046", 0.7]]);
  assert.deepEqual(RADIO_STEPS.map((step) => [step.value, step.colour, step.alpha]), [
    [1, "#b89cf0", 0.25], [5, "#9a6ff0", 0.4], [10, "#7d4ae6", 0.5], [20, "#5a28c8", 0.6], [30, "#3c148c", 0.65]]);
  assert.deepEqual(AURORA_LABELS, ["10%", "30%", "50%", "70%", "90%"]);
  assert.deepEqual(RADIO_LABELS, ["1", "5", "10", "20", "30 MHz"]);
  assert.equal(stepsGradient(AURORA_STEPS.slice(0, 2)), "linear-gradient(to right, rgba(70, 220, 120, 0.25), rgba(60, 230, 110, 0.45))");
});

// ------------------------------------------------------------------ U10 scales and Kp

test("storm words and Kp", () => {
  assert.equal(scaleWords("G", 0), "none");
  assert.deepEqual([1, 2, 3, 4, 5].map((level) => scaleWords("G", level)),
    ["G1 minor", "G2 moderate", "G3 strong", "G4 severe", "G5 extreme"]);
  assert.equal(scaleWords("R", 3), "R3 strong");
  assert.equal(scaleWords("S", 1), "S1 minor");
  assert.equal(scaleWords("G", 9), "G5 extreme");
  assert.equal(kpWords(4.33), "Kp 4.3 (magnetic activity, 0 to 9)");
  assert.equal(kpWords(5), "Kp 5.0 (magnetic activity, 0 to 9)");
  const aurora = cleanSpace({ aurora: goodAurora }).aurora;
  assert.deepEqual(auroraWords(aurora, NOW), [
    "Aurora forecast for 12:35 UTC. Geomagnetic storm: G1 minor. Kp 4.3 (magnetic activity, 0 to 9)."]);
  const stormy = cleanSpace({ aurora: { ...goodAurora, scales: { R: { scale: 2 }, S: { scale: 1 }, G: { scale: 0 } }, kp: null } }).aurora;
  assert.deepEqual(auroraWords(stormy, NOW), [
    "Aurora forecast for 12:35 UTC. Geomagnetic storm: none. Radio blackout: R2 moderate. Solar radiation storm: S1 minor."]);
  const waiting = cleanSpace({ aurora: { ...goodAurora, tiles: null, forecast: null } }).aurora;
  assert.deepEqual(auroraWords(waiting, NOW), [WORDS.loading]);
  assert.equal(radioWords(aurora.radio),
    "Long-range (shortwave) radio may fade in the shaded areas (up to 25 MHz), 11:50 UTC.");
  assert.equal(radioWords(cleanSpace({ aurora: { ...goodAurora, radio: { on: false } } }).aurora.radio), "");
  // Nothing reaches the first shaded step: no "up to 0 MHz" over an empty map.
  for (const top of [0, 0.4, null]) {
    assert.equal(radioWords(cleanSpace({ aurora: { ...goodAurora, radio: { ...goodAurora.radio, top_mhz: top } } }).aurora.radio),
      "No long-range radio fading now, 11:50 UTC.");
  }
  assert.equal(radioWords(cleanSpace({ aurora: { ...goodAurora, radio: { ...goodAurora.radio, trouble: "The radio map could not be read." } } })
    .aurora.radio), "The radio map could not be read.");
  assert.deepEqual(creditWords({ clouds: true, aurora: true }), [WORDS.creditClouds, WORDS.creditAurora]);
  // Without the reader nothing of GMGSI is drawn: the credit names NASA GIBS alone.
  const noReader = cleanSpace({ clouds: { ...goodClouds, gap: "no-reader" } }).clouds;
  assert.deepEqual(creditWords({ clouds: true }, noReader), ["Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari)."]);
  assert.deepEqual(creditWords({ clouds: true }, cleanSpace({ clouds: goodClouds }).clouds), [WORDS.creditClouds]);
  assert.deepEqual(creditWords({}), []);
});

// ------------------------------------------------------------------ U11, U12 where they go in a style

test("where the pictures, the night side and the ash go in a style", () => {
  const style = [
    { id: "earth", type: "fill" }, { id: "daynight-shade", type: "raster" }, { id: "space-clouds", type: "raster" },
    { id: "space-aurora", type: "raster" }, { id: "wxmap", type: "raster" }, { id: "countries-fill", type: "fill" },
    { id: "ash-areas-fill", type: "fill" }, { id: "hazard-areas-fill", type: "fill" }, { id: "boundaries", type: "line" },
    { id: "places", type: "symbol" },
  ];
  // The pictures go under the weather colours; with none, where those would go.
  assert.equal(spaceBefore(style), "wxmap");
  const noWx = style.filter((one) => one.id !== "wxmap");
  assert.equal(spaceBefore(noWx), "countries-fill");
  assert.equal(spaceBefore([{ id: "earth", type: "fill" }, { id: "places", type: "symbol" }]), "places");
  // The night side goes under the pictures; with none of them, under the weather colours.
  assert.equal(nightBefore(style), "space-clouds");
  assert.equal(nightBefore(style.filter((one) => !/^space-/.test(one.id))), "wxmap");
  // The ash goes over the countries, under the hazards, the borders and the names.
  assert.equal(ashBefore(style), "hazard-areas-fill");
  assert.equal(ashBefore(style.filter((one) => !/^hazard/.test(one.id))), "boundaries");
  assert.equal(ashBefore([{ id: "earth", type: "fill" }]), undefined);
  // The countries go over the pictures and under the ash.
  const plain = style.filter((one) => one.id !== "countries-fill");
  assert.equal(countriesBefore(plain), "ash-areas-fill");
  assert.equal(countriesBefore([{ id: "earth", type: "fill" }, { id: "space-clouds", type: "raster" },
    { id: "infra-port-fill", type: "fill" }]), "infra-port-fill");
  // Every look has the airports (infra-) before its first border line: the pictures go under them, and the ash goes
  // over the pictures whichever was switched on first.
  const look = [
    { id: "earth", type: "fill" }, { id: "infra-aerodrome-fill", type: "fill" }, { id: "infra-runways", type: "line" },
    { id: "boundaries_country", type: "line" }, { id: "places", type: "symbol" },
  ];
  assert.equal(spaceBefore(look), "infra-aerodrome-fill");
  const cloudsFirst = [look[0]!, { id: "space-clouds", type: "raster" }, ...look.slice(1)];
  assert.equal(ashBefore(cloudsFirst), "infra-aerodrome-fill");
  const ashFirst = [look[0]!, { id: "ash-areas-fill", type: "fill" }, { id: "ash-areas-line", type: "line" }, ...look.slice(1)];
  assert.equal(spaceBefore(ashFirst), "ash-areas-fill");
  // An ash layer found below a picture (an older order) is never a stop for the ash: it goes above the pictures.
  assert.equal(ashBefore([{ id: "earth", type: "fill" }, { id: "infra-x", type: "fill" }, { id: "space-clouds", type: "raster" },
    { id: "boundaries_country", type: "line" }]), "boundaries_country");
  assert.equal(nightBefore(look), "infra-aerodrome-fill");
  assert.equal(wxBeforeLayer([{ id: "earth", type: "fill" }, { id: "ash-areas-fill", type: "fill" },
    { id: "places", type: "symbol" }]), "ash-areas-fill");
});

test("the clouds are painted to suit each look", () => {
  assert.deepEqual(cloudPaint("ops"), { "raster-opacity": 0.85, "raster-brightness-max": 1 });
  assert.deepEqual(cloudPaint(undefined), { "raster-opacity": 0.85, "raster-brightness-max": 1 });
  assert.equal(cloudPaint("satellite")["raster-opacity"], 0.75);
  assert.deepEqual(cloudPaint("terrain"), { "raster-opacity": 0.8, "raster-brightness-max": 0.85 });
  assert.equal(cloudPaint("seabed")["raster-opacity"], 0.8);
});

// ------------------------------------------------------------------ U13, U14, U15

test("the credits list the From satellites group only while one of its sources is on", () => {
  const entry = (id: string, state: SourceStatus["state"]): SourceStatus => ({
    id, label: "Test clouds", kind: "fromspace", state, detail: "", count: 3, age: 60,
    credit: "Made-up clouds", link: "", credit_detail: "Made-up cloud pictures for trying the app out.",
  } as SourceStatus);
  const groupsOf = (state: SourceStatus["state"]) => creditGroups({
    state: { layers: { clouds: state !== "off" } as never, sources: [entry("fake-gibs", state)] }, camerasInView: [], photo: null,
  });
  const group = groupsOf("live").find((one) => one.name === "fromspace");
  assert.ok(group);
  assert.equal(group.heading, "From satellites");
  assert.equal(groupsOf("off").find((one) => one.name === "fromspace"), undefined);
});

test("any of the four switches on, and the bottom strip's short words", () => {
  assert.equal(spaceAny(undefined), false);
  assert.equal(spaceAny({ ships: true, wind: true }), false);
  for (const layer of ["clouds", "fires", "ash", "aurora"] as const) assert.equal(spaceAny({ [layer]: true }), true);
  assert.deepEqual(
    ["nasa-gibs", "fake-gibs", "nasa-firms", "fake-firms", "awc-ash", "fake-ash", "noaa-swpc", "fake-swpc"].map((id) => STRIP_WORDS[id]),
    ["Clouds", "Clouds", "Fires", "Fires", "Ash", "Ash", "Aurora", "Aurora"]);
});

// ------------------------------------------------------------------ PART B: fire hot spots and volcanic ash

/** The engine's binary (engine/fromspace/fires.py pack) of made-up hot spots: [lon, lat, time, frp, flags]. */
function binary(points: [number, number, number, number, number][], magic = "MAFR", format = 1): ArrayBuffer {
  const n = points.length;
  const buffer = new ArrayBuffer(16 + 17 * n);
  const view = new DataView(buffer);
  [...magic].forEach((char, at) => view.setUint8(at, char.charCodeAt(0)));
  view.setUint32(4, format, true);
  view.setUint32(8, n, true);
  points.forEach(([lon, lat, time, frp, flags], at) => {
    view.setFloat32(16 + 8 * at, lon, true);
    view.setFloat32(16 + 8 * at + 4, lat, true);
    view.setUint32(16 + 8 * n + 4 * at, time, true);
    view.setFloat32(16 + 12 * n + 4 * at, frp, true);
    view.setUint8(16 + 16 * n + at, flags);
  });
  return buffer;
}

test("U4: the fire power steps and their words", () => {
  assert.deepEqual([0, 9.99, 10, 49.99, 50, 199.99, 200, 5000].map(frpStep), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual(FRP_STEPS.map((step) => step.words), ["under 10 MW", "10 to 50 MW", "50 to 200 MW", "200 MW or more"]);
  assert.deepEqual(FRP_STEPS.map((step) => step.radius), [2.5, 3.5, 5, 7]);
  assert.equal(WORDS.firePower, "Fire power");
  assert.equal(WORDS.fireNote, "Hot spots seen from space in the last 24 hours; can include gas flares, volcanoes and factories.");
  assert.equal(frpWords(12.345), "12.3 MW");
  assert.equal(frpWords(456.4), "456 MW");
});

test("U5: the hot spots' binary is read, and a wrong one is refused", () => {
  const read = readFires(binary([[10.5, -20.25, NOW - 600, 3.5, 0], [11, 21, NOW - 60, 250, FIRE_SATELLITE | FIRE_HIGH]]));
  assert.ok(read);
  assert.equal(read.count, 2);
  assert.deepEqual([...read.lonlat], [10.5, -20.25, 11, 21]);
  assert.deepEqual([...read.time], [NOW - 600, NOW - 60]);
  assert.deepEqual([...read.frp], [3.5, 250]);
  assert.deepEqual([...read.flags], [0, 3]);
  assert.equal(readFires(binary([], "MAFR"))?.count, 0);
  assert.equal(readFires(binary([[1, 2, 3, 4, 0]], "XXXX")), null);
  assert.equal(readFires(binary([[1, 2, 3, 4, 0]], "MAFR", 2)), null);
  assert.equal(readFires(binary([[1, 2, 3, 4, 0]]).slice(0, 20)), null);
  assert.equal(readFires(new ArrayBuffer(4)), null);
});

test("U6: thinned to one per degree below zoom 3, one per quarter degree below 5, all from 5", () => {
  // Sorted by fire power as the engine sends them: in each square the last is the strongest.
  const fires = readFires(binary([
    [10.1, 10.1, NOW, 1, 0], [10.6, 10.6, NOW, 2, 0], [10.9, 10.2, NOW, 3, 0], [40.5, -5.5, NOW, 4, 0], [10.15, 10.12, NOW, 5, 0],
  ])) as FireData;
  assert.deepEqual([fireZoomStep(2.9), fireZoomStep(3), fireZoomStep(4.99), fireZoomStep(5), fireZoomStep(9)], [0, 1, 1, 2, 2]);
  const z2 = thinFires(fires, 2);
  assert.deepEqual([...z2.keep], [3, 4]);
  assert.deepEqual([...z2.hidden], [0, 3]);
  const z4 = thinFires(fires, 4);
  // Quarter degrees: (10.1, 10.1) and (10.15, 10.12) share one; (10.6, 10.6) and (10.9, 10.2) their own.
  assert.deepEqual([...z4.keep], [1, 2, 3, 4]);
  assert.deepEqual([...z4.hidden], [0, 0, 0, 1]);
  const z5 = thinFires(fires, 5);
  assert.deepEqual([...z5.keep], [0, 1, 2, 3, 4]);
  assert.ok([...z5.hidden].every((count) => count === 0));
  assert.equal(fireMoreWords(0), "");
  assert.equal(fireMoreWords(1), "And 1 more hot spot near here; zoom in to see each.");
  assert.equal(fireMoreWords(3), "And 3 more hot spots near here; zoom in to see each.");
});

test("a hot spot's rows: when, which satellite, confidence, fire power, day or night, where", () => {
  const fires = readFires(binary([[25, -8, NOW - 3 * 3600 - 300, 250, FIRE_SATELLITE | FIRE_HIGH | FIRE_NIGHT]])) as FireData;
  const fire = firePoint(fires, 0, 4);
  assert.equal(fire.hidden, 4);
  assert.equal(utcDay(NOW), "10 Dec 12:00 UTC");
  assert.deepEqual(fireRows(fire, NOW), [
    ["Seen", "10 Dec 08:55 UTC (3 h 05 min ago)"], ["Satellite", "NOAA-21 (VIIRS)"], ["Confidence", "High"],
    ["Fire power", "250 MW"], ["Day or night", "Night"], ["Where", "8.0000° S, 25.0000° E"],
  ]);
  const plain = firePoint(readFires(binary([[1, 1, NOW, 5, 0]])) as FireData, 0);
  const rows = Object.fromEntries(fireRows(plain, NOW));
  assert.equal(rows.Satellite, "NOAA-20 (VIIRS)");
  assert.equal(rows.Confidence, "Normal");
  assert.equal(rows["Day or night"], "Day");
});

const sheveluch: AshArea = {
  id: "a:0123456789abcdef", name: "Sheveluch", geometry: { type: "Polygon", coordinates: [] }, label: [161.6, 56.2],
  base_ft: 0, top_ft: 25000, from: NOW - 3600, until: NOW + 2 * 3600, fir: "PETROPAVLOVSK-KAMCHATSKY", issued_by: "UHPP",
  moving: "Towards the east at 20 knots", raw: "UHPP SIGMET 2 ...",
};

test("U8: the ash heights in words, and the map label's two lines", () => {
  assert.equal(ashHeightWords(0, 25000, "metric"), "From the ground to FL250 (about 7,600 m)");
  assert.equal(ashHeightWords(0, 25000, "imperial"), "From the ground to FL250 (about 25,000 ft)");
  assert.equal(ashHeightWords(0, 25000, "nautical"), "From the ground to FL250 (about 25,000 ft)");
  assert.equal(ashHeightWords(10000, 18000, "metric"), "From FL100 to FL180 (about 3,000 to 5,500 m)");
  assert.equal(ashHeightWords(null, 25000, "metric"), "Up to FL250 (about 7,600 m)");
  assert.equal(ashHeightWords(null, null, "metric"), "Not given");
  assert.deepEqual(ashLabel(sheveluch), ["Ash: Sheveluch", "Ground to FL250, until 14:00 UTC"]);
  const semeru = { ...sheveluch, name: "", base_ft: 10000, top_ft: 18000 };
  assert.deepEqual(ashLabel(semeru), ["Ash", "FL100 to FL180, until 14:00 UTC"]);
  assert.deepEqual(ashLabel({ ...semeru, top_ft: null }), ["Ash", "Until 14:00 UTC"]);
  assert.equal(ashTitle(sheveluch), "Ash: Sheveluch");
});

test("U9: an ash warning's rows: heights, valid until, from, issued by, moving", () => {
  assert.deepEqual(ashWords(sheveluch, NOW, "metric"), [
    ["Heights", "From the ground to FL250 (about 7,600 m)"],
    ["Valid", "Until 10 Dec 14:00 UTC (2 h 00 min left)"],
    ["From", "10 Dec 11:00 UTC"],
    ["Issued by", "Petropavlovsk-Kamchatsky (UHPP)"],
    ["Moving", "Towards the east at 20 knots"],
  ]);
  const still = Object.fromEntries(ashWords({ ...sheveluch, moving: "Not moving", issued_by: "" }, NOW, "metric"));
  assert.equal(still.Moving, "Not moving");
  assert.equal(still["Issued by"], "Petropavlovsk-Kamchatsky");
  const none = Object.fromEntries(ashWords({ ...sheveluch, moving: "" }, NOW, "metric"));
  assert.equal(none.Moving, undefined);
  assert.equal(WORDS.ashNote, "An aviation warning of an ash cloud area, not a forecast of where ash falls.");
  assert.equal(WORDS.ashRaw, "Full warning text");
});
