// Tests of the weather maps' plain rules (docs/ARCHITECTURE.md, "Weather
// maps"): checking the engine's answer, where the colours go in a style, the
// legend in each unit, and the card's words. Run with "npm test". Every
// number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { satelliteStyleLayers } from "./styles/satellite";
import { streetLayers } from "./styles/street";
import {
  ageWarns, ageWords, cleanWx, clockWords, keepsLastPicture, legendView, NO_WX, olderWx, opacityOf, radarWarns, radarWords,
  rainChoice, rainViewOf, runWords, TITLES, whenWords, WX_COUNTRY_INK, wxAny, wxBeforeLayer, wxColour, wxForecastOn,
  wxLabelInk, wxShown, wxSwitch, wxTilesFor,
} from "./wxlogic";

const RUN_AT = Date.UTC(2026, 11, 4, 6) / 1000;          // Friday 4 December 2026, 06 UTC
const NOW = RUN_AT + 8 * 3600;                            // 14:00 UTC
const ZONE = "Europe/Helsinki";                           // UTC + 2 in December

const sample = () => ({
  on: true, rev: 7, run: "2026120406", run_at: RUN_AT, ahead: 0, now: 9,
  steps: [{ ahead: 0, hour: 9, valid: RUN_AT + 9 * 3600 }, { ahead: 3, hour: 12, valid: RUN_AT + 12 * 3600 }],
  layers: {
    temperature: { on: true, loading: false, hour: 9, valid: RUN_AT + 9 * 3600,
      tiles: "/wx/map/temperature/2026120406/9/{z}/{x}/{y}.png", saved: [9] },
    rain: { on: false, loading: false, hour: null, valid: null, tiles: null, saved: [] },
  },
  fetched: NOW - 600, offline: false, maxzoom: 5,
  legends: {
    temperature: { unit: "°C", stops: [[-40, "#a35bd6"], [-20, "#3b6fe0"], [0, "#3fcfc4"], [20, "#f5ad3b"], [40, "#a3172f"]] },
    rain: { unit: "mm/h", stops: [[0.1, "#7cc4ff"], [1, "#2563eb"], [5, "#eab308"], [20, "#dc2626"], [100, "#f0abfc"]] },
  },
  credit: "Forecast based on NOAA GFS data", link: "https://registry.opendata.aws/noaa-gfs-bdp-pds/",
});

test("the engine's answer is checked: a good one passes whole", () => {
  const clean = cleanWx(sample());
  assert.equal(clean.run, "2026120406");
  assert.equal(clean.layers.temperature.tiles, "/wx/map/temperature/2026120406/9/{z}/{x}/{y}.png");
  assert.equal(clean.layers.temperature.hour, 9);
  assert.equal(clean.steps.length, 2);
  assert.equal(clean.credit, "Forecast based on NOAA GFS data");
});

test("an address that is not the engine's own tile address is never used", () => {
  for (const tiles of ["https://example.org/{z}/{x}/{y}.png", "/wx/map/rain/2026120406/9/{z}/{x}/{y}.png",
    "/wx/map/temperature/2026120406/9/{z}/{x}/{y}.png?x=1", "//example.org/wx/map/temperature/2026120406/9/{z}/{x}/{y}.png"]) {
    const raw = sample();
    raw.layers.temperature.tiles = tiles;
    const clean = cleanWx(raw);
    assert.equal(clean.layers.temperature.tiles, null, tiles);
    assert.equal(clean.layers.temperature.hour, null);
  }
  const raw = sample();
  raw.link = "javascript:alert(1)";
  (raw.legends.temperature.stops[0] as unknown[])[1] = "red; background: url(x)";
  const clean = cleanWx(raw);
  assert.equal(clean.link, "");
  assert.equal(clean.legends.temperature.stops.length, 4);
});

test("on the ball the globe's own tiles are drawn, on the flat map the forecast's as before", () => {
  const tiles = "http://127.0.0.1:8765/wx/map/temperature/2026120406/9/{z}/{x}/{y}.png";
  assert.equal(wxTilesFor(tiles, "globe"), `${tiles}?globe=1`);
  assert.equal(wxTilesFor(tiles, "mercator"), tiles);
});

test("an answer with both maps off, or no answer at all, is the empty one", () => {
  assert.deepEqual(cleanWx(null).layers, NO_WX.layers);
  assert.equal(cleanWx({ on: false, rev: 3 }).rev, 3);
  assert.equal(cleanWx({ ...sample(), on: "yes" }).on, false);
  assert.equal(cleanWx({ ...sample(), ahead: 4 }).ahead, 0);
});

test("one colour map at a time: pressing one switches the other off, pressing it again switches it off", () => {
  assert.deepEqual(wxSwitch({ temperature: false, rain: false }, "rain"), { temperature: false, rain: true, radar: false });
  assert.deepEqual(wxSwitch({ temperature: false, rain: true }, "temperature"), { temperature: true, rain: false, radar: false });
  assert.deepEqual(wxSwitch({ temperature: true, rain: false }, "temperature"), { temperature: false, rain: false, radar: false });
  assert.equal(wxShown({ temperature: false, rain: true }), "rain");
  assert.equal(wxShown(undefined), null);
});

test("Rain's radar view: Rain brings back the view chosen; Temperature takes either away; Wind is by itself", () => {
  assert.deepEqual(wxSwitch({}, "rain", "radar"), { temperature: false, rain: false, radar: true });
  assert.deepEqual(wxSwitch({ temperature: true }, "rain", "radar"), { temperature: false, rain: false, radar: true });
  assert.deepEqual(wxSwitch({ radar: true }, "rain", "radar"), { temperature: false, rain: false, radar: false });
  assert.deepEqual(wxSwitch({ radar: true }, "temperature"), { temperature: true, rain: false, radar: false });
  assert.deepEqual(wxSwitch({ rain: true, wind: true }, "wind"), { wind: false });
  assert.deepEqual(wxSwitch({ temperature: true }, "wind"), { wind: true });
  assert.deepEqual(rainChoice("radar"), { rain: false, radar: true });
  assert.deepEqual(rainChoice("forecast"), { rain: true, radar: false });
  assert.equal(rainViewOf({ radar: true }), "radar");
  assert.equal(rainViewOf({ rain: true }), "forecast");
  assert.equal(wxColour({ radar: true }), "radar");
  assert.equal(wxColour({ temperature: true, wind: true }), "temperature");
  assert.equal(wxColour({ wind: true }), null);
  assert.equal(wxShown({ radar: true }), null);
  assert.equal(wxForecastOn({ wind: true }), true);
  assert.equal(wxForecastOn({ radar: true }), false);
  assert.equal(wxAny({ radar: true }), true);
  assert.equal(wxAny({ ships: true } as never), false);
});

test("the wind's layer and the radar are checked as the rest", () => {
  const wind = { on: true, loading: false, hour: 9, valid: RUN_AT + 9 * 3600, tiles: null,
    field: "/api/wx/field/wind/2026120406/9", saved: [9] };
  const radar = { on: true, frame: 1796572200, tiles: "/wx/radar/1796572200/{z}/{x}/{y}.png", maxzoom: 7, frames: 13,
    loading: false, fetched: 1796572500, trouble: null, retry_at: null, credit: "Weather data by RainViewer",
    link: "https://www.rainviewer.com/" };
  const clean = cleanWx({ ...sample(), layers: { ...sample().layers, wind }, radar });
  assert.equal(clean.layers.wind.field, "/api/wx/field/wind/2026120406/9");
  assert.equal(clean.layers.wind.tiles, null);
  assert.equal(clean.layers.wind.hour, 9);
  assert.equal(clean.layers.temperature.field, null);
  assert.deepEqual(clean.radar, radar);
  // Another address of either is dropped, never shown.
  for (const field of ["/api/wx/field/temperature/2026120406/9", "https://elsewhere.example/x", "/api/wx/field/wind/2026/9"]) {
    const spoilt = cleanWx({ ...sample(), layers: { ...sample().layers, wind: { ...wind, field } } });
    assert.equal(spoilt.layers.wind.field, null, field);
    assert.equal(spoilt.layers.wind.hour, null, field);
  }
  for (const tiles of ["https://tilecache.rainviewer.com/v2/radar/x/256/{z}/{x}/{y}/2/1_1.png", "/wx/radar/1/{z}/{x}/{y}.png",
    "/wx/map/rain/2026120406/9/{z}/{x}/{y}.png"]) {
    assert.equal(cleanWx({ ...sample(), radar: { ...radar, tiles } }).radar.tiles, null, tiles);
  }
  assert.equal(cleanWx({ ...sample(), radar: { ...radar, maxzoom: 12 } }).radar.maxzoom, 7);
  assert.equal(cleanWx({ ...sample(), radar: { ...radar, link: "javascript:alert(1)" } }).radar.link, "");
  // The radar arrives also while no forecast is on.
  assert.equal(cleanWx({ on: false, rev: 2, radar }).radar.frame, 1796572200);
  assert.equal(cleanWx({ on: false, rev: 2 }).radar.on, false);
});

test("the radar's line: its frame's time, no radar now, or why not", () => {
  const radar = cleanWx({ on: false, radar: { on: true, frame: RUN_AT + 9 * 3600 + 1200,
    tiles: `/wx/radar/${RUN_AT + 9 * 3600 + 1200}/{z}/{x}/{y}.png`, frames: 13, fetched: NOW } }).radar;
  assert.equal(radarWords(radar, NOW, ZONE), "Radar, 17:20");
  assert.equal(radarWarns(radar), false);
  const none = { ...radar, frame: null, tiles: null, frames: 0 };
  assert.equal(radarWords(none, NOW, ZONE), "No radar now");
  assert.equal(radarWords({ ...none, loading: true, fetched: null }, NOW, ZONE), "Loading the radar…");
  const failed = { ...none, fetched: null, trouble: "RainViewer could not be reached", retry_at: NOW + 120 };
  assert.equal(radarWords(failed, NOW, ZONE), "RainViewer could not be reached. Trying again in 2 min.");
  assert.equal(radarWarns(failed), true);
  // An older frame still shown while RainViewer is out of reach: its time and why, in the warning colour.
  assert.equal(radarWords({ ...radar, trouble: "RainViewer could not be reached", retry_at: NOW + 60 }, NOW, ZONE),
    "Radar, 17:20. RainViewer could not be reached. Trying again in 1 min.");
  // RainViewer asked to slow down (a 429 for a picture): the frame stays, and the card says why new pictures are missing.
  const slowed = cleanWx({ on: false, radar: { on: true, frame: RUN_AT + 9 * 3600 + 1200,
    tiles: `/wx/radar/${RUN_AT + 9 * 3600 + 1200}/{z}/{x}/{y}.png`, frames: 13, fetched: NOW,
    trouble: "RainViewer asked to slow down", retry_at: NOW + 300 } }).radar;
  assert.equal(radarWords(slowed, NOW, ZONE), "Radar, 17:20. RainViewer asked to slow down. Trying again in 5 min.");
  assert.equal(radarWarns(slowed), true);
  assert.equal(TITLES.radar, "Rain and snow radar");
  assert.equal(TITLES.wind, "Wind forecast");
});

test("an answer older than the one held is put aside, the radar's changes counted too", () => {
  const held = cleanWx({ on: false, rev: 9, radar: { on: true, frame: null, tiles: null, loading: true } });
  // The radar alone (no forecast on): a GET answered before the newer message is older.
  assert.equal(olderWx(cleanWx({ on: false, rev: 8, radar: { on: true, loading: true } }), held), true);
  assert.equal(olderWx(cleanWx({ on: false, rev: 9, radar: { on: true, loading: true } }), held), false);
  assert.equal(olderWx(cleanWx({ on: false, rev: 10, radar: { on: true, loading: true } }), held), false);
  // The forecast on.
  const both = cleanWx({ ...sample(), rev: 12 });
  assert.equal(olderWx(cleanWx({ ...sample(), rev: 11 }), both), true);
  assert.equal(olderWx(cleanWx({ ...sample(), rev: 13 }), both), false);
  // Nothing held, or the empty one the page puts up as a switch goes off: any answer is taken.
  assert.equal(olderWx(cleanWx({ ...sample(), rev: 1 }), undefined), false);
  assert.equal(olderWx(cleanWx({ ...sample(), rev: 1 }), cleanWx(null)), false);
  // An answer with all off is never put aside (the switch went off).
  assert.equal(olderWx(cleanWx({ on: false, rev: 1 }), both), false);
});

test("the colours go under the first place name or border of every street look", () => {
  // Operations, the Light street layers, and the Satellite look (over its photos, under its borders and names).
  const looks = { ops: streetLayers("ops"), light: streetLayers("light"), satellite: satelliteStyleLayers({ from: 10, to: 11.5 }) };
  for (const [look, layers] of Object.entries(looks)) {
    const before = wxBeforeLayer(layers);
    assert.ok(before, look);
    const at = layers.findIndex((layer) => layer.id === before);
    // Everything after it is a name, a border, or what is drawn over borders: never land or water.
    assert.ok(!layers.slice(at).some((layer) => ["earth", "water", "background"].includes(layer.id)), look);
    assert.ok(layers.slice(at).some((layer) => layer.type === "symbol"), look);
    assert.ok(!layers.slice(0, at).some((layer) => layer.type === "symbol"), look);
    assert.ok(!layers.slice(at).some((layer) => layer.type === "raster"), `${look}: the photos are under the colours`);
  }
  assert.equal(wxBeforeLayer([{ id: "background", type: "background" }]), undefined);
});

test("the legend in degrees C, degrees F, mm/h and inches an hour", () => {
  const { legends } = cleanWx(sample());
  const metric = legendView("temperature", legends.temperature, "metric");
  assert.deepEqual(metric.ticks.map((tick) => tick.words), ["-40", "-20", "0", "20", "40"]);
  assert.equal(metric.unit, "°C");
  assert.match(metric.gradient, /^linear-gradient\(to right, #a35bd6 0\.0%, .* #a3172f 100\.0%\)$/);
  const imperial = legendView("temperature", legends.temperature, "imperial");
  assert.deepEqual(imperial.ticks.map((tick) => tick.words), ["-40", "-4", "32", "68", "104"]);
  assert.equal(imperial.unit, "°F");
  assert.equal(legendView("temperature", legends.temperature, "nautical").unit, "°C");
  const rain = legendView("rain", legends.rain, "metric");
  assert.deepEqual(rain.ticks.map((tick) => tick.words), ["0.1", "1", "5", "20", "100"]);
  assert.deepEqual(rain.ticks.map((tick) => tick.share), [0, 0.25, 0.5, 0.75, 1]);
  const inches = legendView("rain", legends.rain, "imperial");
  assert.equal(inches.unit, "in/h");
  // One figure each: short, so that the first two (a quarter of the bar apart) do not run together.
  assert.deepEqual(inches.ticks.map((tick) => tick.words), ["0.004", "0.04", "0.2", "0.8", "4"]);
  assert.ok(inches.ticks.every((tick) => tick.words.length <= 5));
});

test("the card's words: the time shown, the run, and how old it is", () => {
  assert.equal(clockWords(RUN_AT + 9 * 3600, ZONE), "Fri 17:00");
  assert.equal(whenWords(RUN_AT + 9 * 3600, NOW, 0, ZONE), "Fri 17:00, now");
  assert.equal(whenWords(RUN_AT + 30 * 3600, NOW, 21, ZONE), "Sat 14:00, in 22 h");
  assert.equal(whenWords(RUN_AT + 3 * 3600, NOW, 0, ZONE), "Fri 11:00, 5 h ago");
  assert.equal(runWords(RUN_AT, RUN_AT + 9 * 3600, NOW, ZONE), "GFS run 06 UTC, valid 17:00 your time");
  assert.equal(runWords(RUN_AT, RUN_AT + 30 * 3600, NOW, ZONE), "GFS run 06 UTC, valid Sat 14:00 your time");
  const wx = cleanWx(sample());
  assert.equal(ageWords(wx, "temperature", NOW), "Downloaded 10 min ago");
  assert.equal(ageWords({ ...wx, fetched: NOW - 30 }, "temperature", NOW), "Downloaded just now");
  assert.equal(ageWords({ ...wx, offline: true }, "temperature", NOW), "Saved on this PC, 8 h old: NOAA could not be reached");
  const loading = { ...wx, layers: { ...wx.layers, temperature: { ...wx.layers.temperature, loading: true } } };
  assert.equal(ageWords(loading, "temperature", NOW), "Loading the forecast…");
  // The wind alone: its numbers (no tiles) are what is shown, so its age is said, not "Loading".
  const windy = cleanWx({ ...sample(), layers: { ...sample().layers, wind: { on: true, loading: false, hour: 9,
    valid: RUN_AT + 9 * 3600, tiles: null, field: "/api/wx/field/wind/2026120406/9", saved: [9] } } });
  assert.equal(windy.layers.wind.field, "/api/wx/field/wind/2026120406/9");
  assert.equal(ageWords(windy, "wind", NOW), "Downloaded 10 min ago");
  assert.equal(ageWarns(windy, "wind"), false);
  const noWind = { ...windy, layers: { ...windy.layers, wind: { ...windy.layers.wind, field: null } } };
  assert.equal(ageWords(noWind, "wind", NOW), "Loading the forecast…");
});

test("when nothing can be shown the card says why, never 'Loading' for ever", () => {
  const wx = cleanWx(sample());
  const none = { ...wx.layers.temperature, hour: null, valid: null, tiles: null, saved: [] };
  // NOAA failed and nothing is on this PC: the engine's words, and when it tries again.
  const failed = cleanWx({ ...sample(), run: null, run_at: null, fetched: null, trouble: "NOAA has no recent forecast run",
    retry_at: NOW + 150, layers: { ...sample().layers, temperature: none } });
  assert.equal(failed.trouble, "NOAA has no recent forecast run");
  assert.equal(ageWords(failed, "temperature", NOW), "NOAA has no recent forecast run. Trying again in 3 min.");
  assert.equal(ageWords(failed, "temperature", NOW + 200), "NOAA has no recent forecast run. Trying again now.");
  assert.ok(ageWarns(failed, "temperature"));
  // A time NOAA has not published yet, and one it sent in a form that cannot be read.
  const missing = cleanWx({ ...sample(), layers: { ...sample().layers,
    temperature: { ...none, on: true, problem: "missing", again: NOW + 290 } } });
  assert.equal(missing.layers.temperature.problem, "missing");
  assert.equal(ageWords(missing, "temperature", NOW), "NOAA has not published this time yet. Trying again in 5 min.");
  assert.ok(ageWarns(missing, "temperature"));
  assert.equal(keepsLastPicture(missing.layers.temperature), false, "no other time's picture meanwhile");
  const unreadable = cleanWx({ ...sample(), layers: { ...sample().layers,
    temperature: { ...none, on: true, problem: "unreadable", again: 5 } } });
  assert.equal(unreadable.layers.temperature.again, null);
  assert.equal(ageWords(unreadable, "temperature", NOW), "NOAA sent this time in a form this app cannot read. Try another time.");
  // Saved on this PC while NOAA fails: the reason, in the middle of the sentence.
  const stale = cleanWx({ ...sample(), offline: true, trouble: "NOAA answered HTTP 500", retry_at: NOW + 60 });
  assert.equal(ageWords(stale, "temperature", NOW), "Saved on this PC, 8 h old: NOAA answered HTTP 500");
  const disk = cleanWx({ ...sample(), offline: true, trouble: "The forecast could not be saved on this PC" });
  assert.equal(ageWords(disk, "temperature", NOW), "Saved on this PC, 8 h old: the forecast could not be saved on this PC");
  // All is well: no warning, and an earlier picture may stay while the next step is on its way.
  assert.equal(ageWarns(wx, "temperature"), false);
  assert.equal(keepsLastPicture(wx.layers.temperature), true);
  assert.equal(cleanWx({ ...sample(), trouble: 12, retry_at: 5 }).trouble, null);
  assert.equal(cleanWx({ ...sample(), trouble: "x".repeat(500) }).trouble?.length, 160);
  assert.equal(cleanWx({ ...sample(), layers: { ...sample().layers,
    temperature: { ...sample().layers.temperature, problem: "<b>" } } }).layers.temperature.problem, null);
});

test("over the colours, the Light street layers' grey country names are darkened; the looks keep theirs", () => {
  const light = wxLabelInk(streetLayers("light"));
  assert.deepEqual(light, { id: "places_country", was: "#a3a3a3", ink: WX_COUNTRY_INK });
  assert.equal(wxLabelInk(streetLayers("ops")), null, "ops");
  // The Satellite look's names switch with the zoom (an expression): left as they are.
  assert.equal(wxLabelInk(satelliteStyleLayers({ from: 10, to: 11.5 })), null, "satellite");
  const terrainLike = { id: "places_country", type: "symbol", paint: { "text-color": "#5a534b", "text-halo-color": "#f4f1e8" } };
  assert.equal(wxLabelInk([terrainLike]), null, "Terrain's dark brown names already read well");
  assert.equal(wxLabelInk([{ id: "places_country", type: "symbol", paint: { "text-color": ["get", "x"] } }]), null);
  assert.equal(wxLabelInk([]), null);
});

test("the opacity is a whole number from 20 to 100, 60 when not said", () => {
  assert.equal(opacityOf(undefined), 60);
  assert.equal(opacityOf({ wxmap_opacity: 35 }), 35);
  assert.equal(opacityOf({ wxmap_opacity: 5 }), 20);
  assert.equal(opacityOf({ wxmap_opacity: 50.5 }), 60);
});
