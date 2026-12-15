// Tests of the weather under the pointer's plain rules (docs/ARCHITECTURE.md, "Weather under the pointer"): the
// square a spot is rounded to, when the pointer counts as resting, the card's words in each unit, and the window's
// memory. Run with "npm test". Every number and place here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { WeatherHere } from "./protocol";
import {
  cellKey, HereMemory, hereFoot, hereMessage, hereRows, hereTitle, KEPT_MOST, KEPT_MS, localTimeWords, movedFar,
  wantsWeatherHere,
} from "./wxherelogic";

const NOW = Date.UTC(2026, 11, 15, 18, 15) / 1000;        // Tuesday 15 December 2026, 18:15 UTC

const answer = (changes: Partial<WeatherHere> = {}): WeatherHere => ({
  state: "ok", kept: false, lat: 12.35, lon: -140.05, temp_c: 24.5, feels_c: 26, wind_kmh: 18.3, wind_deg: 225,
  gust_kmh: 30, code: 61, text: "Light rain", rain_pct: 35, humidity_pct: 81, utc_offset_s: 9 * 3600, at: NOW - 180,
  ...changes,
});

test("a spot is rounded to its square the engine's way", () => {
  assert.equal(cellKey(12.3434, -140.0461), "12.35,-140.05");
  assert.equal(cellKey(-33.3249, 80.0251), "-33.30,80.05");
  assert.equal(cellKey(0.024, -0.024), "0.00,0.00");             // never "-0.00"
  // Round the world: one square at the 180 line, 190 east is 170 west.
  assert.equal(cellKey(10, 180), "10.00,-180.00");
  assert.equal(cellKey(10, -180), "10.00,-180.00");
  assert.equal(cellKey(10, 179.99), "10.00,-180.00");
  assert.equal(cellKey(10, 190), "10.00,-170.00");
  assert.equal(cellKey(10, -190), "10.00,170.00");
  // The poles are squares too.
  assert.equal(cellKey(90, 0), "89.95,0.00");
  assert.equal(cellKey(-90, 5), "-89.95,5.00");
  // Spots in the same square share it; the next square does not.
  assert.equal(cellKey(12.33, -140.07), cellKey(12.37, -140.03));
  assert.notEqual(cellKey(12.33, -140.07), cellKey(12.38, -140.07));
  // On a square's very edge, the engine's (Python's) rounding: a half goes to the even square, not always up.
  assert.equal(cellKey(12.125, 0.125), "12.10,0.10");
  assert.equal(cellKey(0.025, 0.075), "0.00,0.05");
  assert.equal(cellKey(0.075, -0.025), "0.05,-0.05");
  // As sent (four decimals): 12.12504 goes as 12.1250, on the edge, and the engine files it under 12.10.
  assert.equal(cellKey(12.12504, 0.12504), "12.10,0.10");
  assert.equal(cellKey(12.12506, 0.12506), "12.15,0.15");
});

test("the pointer rests while it stays within a few pixels", () => {
  assert.equal(movedFar({ x: 100, y: 100 }, { x: 103, y: 102 }), false);
  assert.equal(movedFar({ x: 100, y: 100 }, { x: 104, y: 100 }), false);
  assert.equal(movedFar({ x: 100, y: 100 }, { x: 104, y: 1 }), true);
  assert.equal(movedFar({ x: 100, y: 100 }, { x: 97, y: 97 }), true);
});

test("the weather under the pointer is wanted only with Weather on, a still mouse, a still map, on the map", () => {
  const yes = { weatherOn: true, touch: false, buttons: 0, moving: false, onMap: true };
  assert.equal(wantsWeatherHere(yes), true);
  assert.equal(wantsWeatherHere({ ...yes, weatherOn: false }), false);
  assert.equal(wantsWeatherHere({ ...yes, touch: true }), false);
  assert.equal(wantsWeatherHere({ ...yes, buttons: 1 }), false);
  assert.equal(wantsWeatherHere({ ...yes, buttons: 2 }), false);
  assert.equal(wantsWeatherHere({ ...yes, moving: true }), false);
  assert.equal(wantsWeatherHere({ ...yes, onMap: false }), false);
});

test("the card's words in each unit", () => {
  const metric = hereRows(answer(), "metric", NOW);
  assert.equal(hereTitle(answer(), "metric"), "24.5 °C, Light rain");
  assert.deepEqual(metric.map(([label]) => label),
    ["Feels like", "Wind from", "Gusts", "Rain chance", "Humidity", "Local time"]);
  assert.equal(metric[0]![1], "26.0 °C");
  assert.equal(metric[1]![1], "SW 225°, 18 km/h");
  assert.equal(metric[2]![1], "30 km/h");
  assert.equal(metric[3]![1], "35%");
  assert.equal(metric[4]![1], "81%");
  assert.match(metric[5]![1], /^Wed .*03.15.*\(UTC\+9\)$/);
  const nautical = hereRows(answer(), "nautical", NOW);
  assert.equal(hereTitle(answer(), "nautical"), "24.5 °C, Light rain");
  assert.equal(nautical[1]![1], "SW 225°, 10 kn");
  assert.equal(nautical[2]![1], "16 kn");
  const imperial = hereRows(answer(), "imperial", NOW);
  assert.equal(hereTitle(answer(), "imperial"), "76.1 °F, Light rain");
  assert.equal(imperial[0]![1], "78.8 °F");
  assert.equal(imperial[1]![1], "SW 225°, 11 mph");
  assert.equal(imperial[2]![1], "19 mph");
});

test("what is not known is left out", () => {
  const sparse = answer({ feels_c: null, wind_deg: null, gust_kmh: null, rain_pct: undefined, humidity_pct: null,
    utc_offset_s: null });
  assert.deepEqual(hereRows(sparse, "metric", NOW), [["Wind", "18 km/h"]]);
  assert.deepEqual(hereRows(answer({ wind_kmh: null, feels_c: null, gust_kmh: null, rain_pct: null, humidity_pct: null,
    utc_offset_s: null }), "metric", NOW), []);
  assert.equal(hereTitle(answer({ text: null }), "metric"), "24.5 °C");
  assert.equal(hereTitle(answer({ temp_c: null }), "metric"), "Light rain");
  assert.equal(hereTitle(answer({ temp_c: null, text: null }), "metric"), "Weather here");
});

// (The PC's own 12 or 24 hour clock is used: either is accepted.)
test("the local time at the spot, across midnight and in half hours", () => {
  assert.match(localTimeWords(NOW, 0)!, /^Tue .*(18|06).15.*\(UTC\+0\)$/);
  assert.match(localTimeWords(NOW, 9 * 3600)!, /^Wed .*03.15/);          // past midnight there
  assert.match(localTimeWords(NOW, -10 * 3600)!, /^Tue .*08.15.*\(UTC−10\)$/);
  assert.match(localTimeWords(NOW, 5.5 * 3600)!, /^Tue .*(23|11).45.*\(UTC\+5:30\)$/);
  assert.match(localTimeWords(Date.UTC(2026, 11, 15, 2, 0) / 1000, -3.5 * 3600)!, /^Mon .*10.30.*\(UTC−3:30\)$/);
  assert.equal(localTimeWords(NOW, null), null);
  assert.equal(localTimeWords(NOW, undefined), null);
});

test("the card's last line says how old the reading is and for how big a place", () => {
  assert.equal(hereFoot(answer(), NOW, false), "Read 3 min ago, for about 5 km around");
  assert.equal(hereFoot(answer({ at: NOW }), NOW, false), "Read just now, for about 5 km around");
  assert.equal(hereFoot(answer({ at: NOW - 3700 }), NOW, true), "Read 1 h 01 min ago, for about 5 km around, test weather");
  assert.equal(hereFoot(answer({ at: null }), NOW, false), "Read just now, for about 5 km around");
});

test("paused and failed say so in one sentence; the rest say nothing", () => {
  assert.match(hereMessage({ state: "paused" })!, /paused for today.*Open-Meteo's free daily limit/);
  assert.match(hereMessage({ state: "paused", why: "day" })!, /paused for today/);
  assert.equal(hereMessage({ state: "paused", why: "hour" }),
    "Weather here is paused for a little while to stay inside Open-Meteo's free limits. "
    + "The top strip may still show the area's weather.");
  assert.equal(hereMessage({ state: "failed", retry_s: 60 }),
    "The weather here could not be read just now. Trying again in 1 min.");
  assert.match(hereMessage({ state: "failed", retry_s: 125 })!, /Trying again in 3 min\.$/);
  assert.match(hereMessage({ state: "failed", retry_s: 5 })!, /Trying again in 1 min\.$/);
  for (const state of ["ok", "skipped", "off", "none"] as const) assert.equal(hereMessage({ state }), null);
});

test("the window remembers the last squares for 15 minutes from their reading", () => {
  const memory = new HereMemory();
  const nowMs = NOW * 1000;
  const first = answer({ at: NOW });
  memory.remember("1.00,2.00", first, nowMs);
  assert.equal(memory.recall("1.00,2.00", nowMs + 60_000), first);
  assert.equal(memory.recall("1.05,2.00", nowMs), null);
  assert.equal(memory.recall("1.00,2.00", nowMs + KEPT_MS - 1), first);
  assert.equal(memory.recall("1.00,2.00", nowMs + KEPT_MS), null);          // too old: gone
  assert.equal(memory.size, 0);
  // An answer the engine had kept for 10 minutes is good for 5 more here.
  memory.remember("3.00,4.00", answer({ at: NOW - 600 }), nowMs);
  assert.ok(memory.recall("3.00,4.00", nowMs + 4 * 60_000));
  assert.equal(memory.recall("3.00,4.00", nowMs + 5 * 60_000), null);
  // At most KEPT_MOST squares: the one used longest ago goes first.
  memory.clear();
  for (let number = 0; number < KEPT_MOST; number++) memory.remember(`k${number}`, answer({ at: NOW }), nowMs);
  assert.ok(memory.recall("k0", nowMs));                                     // k0 used now: k1 is the oldest
  memory.remember("new", answer({ at: NOW }), nowMs);
  assert.equal(memory.size, KEPT_MOST);
  assert.ok(memory.recall("k0", nowMs));
  assert.equal(memory.recall("k1", nowMs), null);
  assert.ok(memory.recall("new", nowMs));
});
