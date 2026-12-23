// The clock's third time, at the middle of the map (docs/ARCHITECTURE.md, "The
// clock"): the real page in headless Edge against the real engine with
// --source fake. Over Tokyo it says "Tokyo" and Tokyo's time; over London,
// London's; in the middle of the Atlantic, "Sea" and the nautical zone's time
// (Etc/GMT+2); it changes when the map comes to rest, not while it moves; a
// wide view says so in its tooltip; the strip still fits at 1000 pixels wide,
// and the weather's words give way for the third time before it goes (1536
// wide: a 1920 by 1080 screen at 125%); in Antarctica it says "Antarctica".
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/clock/.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, openPage, shot, sleep, startTestEngine, stopEngine,
} from "./harness.mjs";

const FOLDER = "clock";
const VIEWPORT = { width: 1600, height: 900 };

let port, engine, browser, page, external, errors;

// ---------------------------------------------------------------- helpers

/** What the third time shows: its zone, its word, its time, its tooltip, whether the view is wide and it is on show. */
const centre = () => page.evaluate(() => {
  const box = document.getElementById("clock-centre");
  return {
    zone: box.dataset.zone, wide: box.dataset.wide, name: document.getElementById("clock-centre-name").textContent,
    time: document.getElementById("clock-centre-time").textContent, tip: box.dataset.tip, shown: box.checkVisibility(),
  };
});

/** The time in a zone now, as the clock writes it ("23:41:58"), and a second later (the clock may be about to tick). */
const timesIn = (zone) => {
  const format = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium", timeZone: zone });
  const now = Date.now();
  return [format.format(new Date(now - 1000)), format.format(new Date(now)), format.format(new Date(now + 1000))];
};

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** The map to a place, and the clock's zone there once it has come to rest. */
async function lookAt(lon, lat, zoom, zone) {
  await goTo(page, lon, lat, zoom);
  await until(async () => (await centre()).zone === zone, async () => `not ${zone}: ${JSON.stringify(await centre())}`);
  return centre();
}

/** Whether the top strip fits: nothing overflows and the name keeps its whole width. */
const stripFits = () => page.evaluate(() => {
  const strip = document.getElementById("strip-top");
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const word = document.querySelector(".wordmark").getBoundingClientRect().width;
  const clock = document.querySelector(".clock").getBoundingClientRect();
  return { over: strip.scrollWidth - strip.clientWidth, word: +(word / rem).toFixed(2),
    clockInside: clock.right <= window.innerWidth + 0.5 };
});

// ---------------------------------------------------------------- the tests

before(async () => {
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT));
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
});

test("a: over Tokyo the third time says Tokyo and Tokyo's time, its zone and offset in the tooltip, next to UTC and Local", async () => {
  const seen = await lookAt(139.69, 35.68, 8, "Asia/Tokyo");
  assert.equal(seen.name, "Tokyo");
  assert.equal(seen.wide, "false");
  assert.ok(seen.shown, "the time at the middle of the map is not on show at 1600 wide");
  assert.ok(timesIn("Asia/Tokyo").includes(seen.time), `${seen.time} is not Tokyo's time`);
  assert.equal(seen.tip, "Time at the middle of the map: Asia/Tokyo, UTC+9.");
  assert.equal(await page.getAttribute("#clock-centre", "aria-description"), seen.tip);
  // Third, after UTC and Local, in the same clock.
  assert.deepEqual(await page.$$eval(".clock > *", (all) => all.map((one) => one.id || one.textContent)),
    ["UTC", "clock-utc", "Local", "clock-local", "clock-centre"]);
  // It ticks, every second.
  const before = seen.time;
  await until(async () => (await centre()).time !== before, "the time does not tick", 2500);
  await shot(page, FOLDER, "a-tokyo", page.locator("#strip-top"));
});

test("b: over London, London (Greenwich time in December, summer time in July, by the browser's own zone data)", async () => {
  const seen = await lookAt(-0.12, 51.5, 8, "Europe/London");
  assert.equal(seen.name, "London");
  assert.ok(timesIn("Europe/London").includes(seen.time), `${seen.time} is not London's time`);
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/London", timeZoneName: "longOffset" })
    .formatToParts(new Date()).find((part) => part.type === "timeZoneName").value;
  // Node's own zone data says "GMT" (or "GMT+00:00") in winter, "GMT+01:00" in summer.
  assert.equal(seen.tip, `Time at the middle of the map: Europe/London, ${/^GMT([+-]00:00)?$/.test(offset) ? "UTC+0" : "UTC+1"}.`);
});

test("c: in the middle of the Atlantic, Sea: the nautical zone's time (two hours behind UTC), said in the tooltip", async () => {
  const seen = await lookAt(-35, 30, 7, "Etc/GMT+2");
  assert.equal(seen.name, "Sea");
  assert.ok(timesIn("Etc/GMT+2").includes(seen.time), `${seen.time} is not two hours behind UTC`);
  assert.equal(seen.tip, "Time at the middle of the map: at sea, the nautical time zone Etc/GMT+2, UTC−2.");
  await shot(page, FOLDER, "c-sea", page.locator("#strip-top"));
});

test("d: it changes when the map comes to rest, not while it moves", async () => {
  await lookAt(139.69, 35.68, 6, "Asia/Tokyo");
  const during = await page.evaluate(async () => {
    const { map } = window.__maats;
    const box = document.getElementById("clock-centre");
    map.flyTo({ center: [-0.12, 51.5], zoom: 6, duration: 2500 });
    const zones = new Set();
    const started = performance.now();
    while (map.isMoving() && performance.now() - started < 6000) {
      zones.add(box.dataset.zone);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return [...zones];
  });
  assert.deepEqual(during, ["Asia/Tokyo"], `the zone changed while the map moved: ${during}`);
  await until(async () => (await centre()).zone === "Europe/London", "it did not change once the map came to rest");
});

test("e: a wide view still shows the time at its middle, and says so in the tooltip", async () => {
  const seen = await lookAt(-0.12, 51.5, 2, "Europe/London");
  assert.equal(seen.wide, "true");
  assert.match(seen.tip, /^Time at the middle of the map: Europe\/London, UTC\+[01]\. The view is wide: this is the time at its middle only\.$/);
  const narrow = await lookAt(139.69, 35.68, 8, "Asia/Tokyo");
  assert.equal(narrow.wide, "false");
  assert.doesNotMatch(narrow.tip, /wide/);
});

test("f: the strip still fits from 1000 pixels wide: under 1280 the bar takes its compact form without the third time; the name keeps its room", async () => {
  await lookAt(139.69, 35.68, 8, "Asia/Tokyo");
  try {
    for (const weather of [false, true]) {
      if (weather) {
        await page.mouse.move(400, 500);
        await page.keyboard.press("w");
        await until(() => page.evaluate(() => document.getElementById("weather").classList.contains("is-on")
          || document.getElementById("weather").classList.contains("is-stale")), "the weather did not come", 15000);
      }
      for (const width of [1000, 1100, 1250, 1279, 1280, 1366, 1500, 1536, 1600, 1920]) {
        await page.setViewportSize({ width, height: 700 });
        await sleep(250);
        const fits = await stripFits();
        const seen = await centre();
        const where = `${width} wide, weather ${weather ? "on" : "off"}: ${JSON.stringify({ fits, seen })}`;
        assert.ok(fits.over <= 0 && fits.clockInside, `the strip overflows at ${where}`);
        assert.ok(fits.word >= 5.9, `the name gave up its room at ${where}`);
        // One fixed break, set in the styles: from 1280 the full form with the third time, under it the compact form.
        assert.equal(seen.shown, width >= 1280, `the third time ${seen.shown ? "shows" : "is gone"} at ${where}`);
        if (weather) {
          const words = await page.evaluate(() => document.getElementById("weather-text").checkVisibility());
          const said = await page.evaluate(() => !document.getElementById("weather-text").hidden);
          if (said) assert.equal(words, width >= 1280, `the weather's words ${words ? "show" : "are gone"} at ${where}`);
        }
        if (width === 1536 && weather) await shot(page, FOLDER, "f-1536-weather", page.locator("#strip-top"));
        if (width === 1000 || width === 1366) await shot(page, FOLDER, `f-${width}${weather ? "-weather" : ""}`, page.locator("#strip-top"));
      }
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
});

test("f2: in Antarctica, on a mainland's zone, it says Antarctica, and why in its tooltip; a station's own zone keeps its name", async () => {
  const lent = await lookAt(0, -75, 5, "Africa/Johannesburg");
  assert.equal(lent.name, "Antarctica");
  assert.match(lent.tip, /^Time at the middle of the map: Antarctica, on the time of Africa\/Johannesburg, UTC\+2\. Antarctica has no time zones of its own/);
  assert.ok(timesIn("Africa/Johannesburg").includes(lent.time));
  const station = await lookAt(166.67, -77.85, 5, "Antarctica/McMurdo");
  assert.equal(station.name, "McMurdo");
  await goTo(page, 139.69, 35.68, 8);
});

test("g: nothing left this PC, no page error", async () => {
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
