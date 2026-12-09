// Tests of the words of the time at the middle of the map (docs/ARCHITECTURE.md,
// "The clock"): a zone's short name, its offset from UTC (daylight saving time
// from the browser's own zone data), the wide-view rule, and the tooltip.
// Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  centreLabel, centreTip, isBorrowedAntarctic, isSeaZone, isWideView, offsetWords, zoneLabel, zoneOffsetMinutes,
} from "./zonelogic";

test("a zone's word in the strip is the place it is named after, or Sea for a nautical zone", () => {
  assert.equal(zoneLabel("Asia/Tokyo"), "Tokyo");
  assert.equal(zoneLabel("Europe/London"), "London");
  assert.equal(zoneLabel("America/Argentina/Buenos_Aires"), "Buenos Aires");
  assert.equal(zoneLabel("America/Port-au-Prince"), "Port-au-Prince");
  assert.equal(zoneLabel("Antarctica/McMurdo"), "McMurdo");
  for (const sea of ["Etc/GMT+2", "Etc/GMT-12", "Etc/GMT", "Etc/UTC"]) {
    assert.equal(zoneLabel(sea), "Sea", sea);
    assert.ok(isSeaZone(sea));
  }
  assert.ok(!isSeaZone("Asia/Tokyo"));
  // Never empty.
  assert.equal(zoneLabel("UTC"), "UTC");
});

test("offsets in the words of the tooltip: whole hours, half hours, a true minus sign", () => {
  assert.equal(offsetWords(0), "UTC+0");
  assert.equal(offsetWords(540), "UTC+9");
  assert.equal(offsetWords(330), "UTC+5:30");
  assert.equal(offsetWords(345), "UTC+5:45");
  assert.equal(offsetWords(-120), "UTC−2");
  assert.equal(offsetWords(-570), "UTC−9:30");
});

test("a zone's offset comes from the browser's zone data, daylight saving time included", () => {
  const winter = new Date(Date.UTC(2026, 0, 15, 12));
  const summer = new Date(Date.UTC(2026, 6, 15, 12));
  assert.equal(zoneOffsetMinutes("Asia/Tokyo", winter), 540);
  assert.equal(zoneOffsetMinutes("Asia/Tokyo", summer), 540);
  assert.equal(zoneOffsetMinutes("Europe/London", winter), 0);
  assert.equal(zoneOffsetMinutes("Europe/London", summer), 60);
  assert.equal(zoneOffsetMinutes("America/New_York", winter), -300);
  assert.equal(zoneOffsetMinutes("America/New_York", summer), -240);
  assert.equal(zoneOffsetMinutes("Asia/Kolkata", winter), 330);
  assert.equal(zoneOffsetMinutes("Asia/Kathmandu", winter), 345);
  // The nautical zones' names have the sign the other way round (POSIX): Etc/GMT+2 is two hours behind UTC.
  assert.equal(zoneOffsetMinutes("Etc/GMT+2", winter), -120);
  assert.equal(zoneOffsetMinutes("Etc/GMT-12", winter), 720);
  assert.equal(zoneOffsetMinutes("Etc/GMT", winter), 0);
  assert.equal(zoneOffsetMinutes("Not/A_Zone", winter), null);
});

test("a wide view: the whole world, or more than 1,500 km across or high (the weather readout's rule)", () => {
  assert.ok(isWideView([-180, -85, 180, 85]));
  assert.ok(isWideView([-400, -60, 400, 60]));
  assert.ok(isWideView([-20, 30, 20, 60]));          // about 3,000 km across at 45 degrees north
  assert.ok(isWideView([0, 0, 1, 15]));               // 1,670 km high
  assert.ok(!isWideView([139, 35, 140.5, 36.2]));     // Tokyo and round it
  assert.ok(!isWideView([-1, 51, 1, 52]));            // London
  // Across the 180 degree line: narrow still.
  assert.ok(!isWideView([179, -17, -179, -16]));
  // Nothing to go by: wide.
  assert.ok(isWideView([Number.NaN, 0, 1, 1]));
});

test("the tooltip names the zone and its offset, says when it is a nautical zone, and when the view is wide", () => {
  assert.equal(centreTip("Asia/Tokyo", 540, false), "Time at the middle of the map: Asia/Tokyo, UTC+9.");
  assert.equal(centreTip("Etc/GMT+2", -120, false),
    "Time at the middle of the map: at sea, the nautical time zone Etc/GMT+2, UTC−2.");
  assert.equal(centreTip("Europe/London", 0, true),
    "Time at the middle of the map: Europe/London, UTC+0. The view is wide: this is the time at its middle only.");
  assert.equal(centreTip("Asia/Tokyo", null, false), "Time at the middle of the map: Asia/Tokyo.");
  assert.equal(centreTip("Africa/Johannesburg", 120, false, -75),
    "Time at the middle of the map: Antarctica, on the time of Africa/Johannesburg, UTC+2. Antarctica has no time zones "
    + "of its own: each station keeps the time it chooses.");
});

test("in Antarctica the strip says Antarctica, not the mainland city whose zone the data lends it", () => {
  // South of 60 degrees south, on a mainland's zone: Antarctica.
  assert.equal(centreLabel("Africa/Johannesburg", -75), "Antarctica");
  assert.equal(centreLabel("Australia/Perth", -70), "Antarctica");
  assert.equal(centreLabel("America/Argentina/Ushuaia", -62), "Antarctica");
  assert.ok(isBorrowedAntarctic("America/Argentina/Ushuaia", -60.5));
  // A station's own zone keeps its name, the sea is still Sea, and north of 60 degrees south the city is the city.
  assert.equal(centreLabel("Antarctica/McMurdo", -77.85), "McMurdo");
  assert.equal(centreLabel("Antarctica/Vostok", -80), "Vostok");
  assert.equal(centreLabel("Etc/GMT-3", -65), "Sea");
  assert.equal(centreLabel("America/Argentina/Ushuaia", -54.8), "Ushuaia");
  assert.ok(!isBorrowedAntarctic("America/Argentina/Ushuaia", -60));
  assert.equal(centreLabel("Asia/Tokyo", 35.7), "Tokyo");
  // Its tooltip says what it is; elsewhere the tooltip is as before.
  assert.match(centreTip("Australia/Perth", 480, false, -70),
    /^Time at the middle of the map: Antarctica, on the time of Australia\/Perth, UTC\+8\./);
  assert.equal(centreTip("Antarctica/McMurdo", 780, false, -77.85), "Time at the middle of the map: Antarctica/McMurdo, UTC+13.");
});
