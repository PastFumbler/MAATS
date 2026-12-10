// Pictures of MAATS with the map pack that is really installed (the real data
// folder, MAATS_HOME unset) and the fake fleet, at two window sizes. Not a
// test, though it does stop if the page asks for anything outside this machine.
//
//   cd window && npm run showcase
//
// The pictures go to tests/artifacts/showcase/.

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, shot, sleep, startEngine, stopEngine,
} from "./harness.mjs";

const FOLDER = "showcase";
const SIZES = [{ width: 1920, height: 1080 }, { width: 3440, height: 1440 }];
const PLACES = [
  { name: "english-channel", lon: 1.45, lat: 50.95, zoom: 8.4 },
  { name: "singapore", lon: 103.85, lat: 1.2, zoom: 10 },
  { name: "new-york", lon: -73.98, lat: 40.6, zoom: 9.6 },
  { name: "rotterdam-close", lon: 4.0, lat: 51.98, zoom: 12 },
];

const home = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "MAATS");
if (!home || !existsSync(join(home, "packs"))) {
  console.log("No map pack is installed in the real data folder; nothing to show.");
  process.exit(0);
}
// The run chooses map styles, which the engine saves: put the owner's own choice back afterwards.
const settingsFile = join(home, "settings.json");
const settingsBefore = existsSync(settingsFile) ? readFileSync(settingsFile) : null;

const port = await freePort();
const engine = await startEngine(
  ["--no-window", "--source", "fake", "--port", String(port), "--token", "test", "--seed", "1"],
  { home: null, ready: "MAATS engine running" });
const browser = await launchBrowser();
try {
  for (const size of SIZES) {
    const tag = `${size.width}x${size.height}`;
    const { page, context, external, items } = await openPage(browser, port, size);
    const save = (name) => shot(page, FOLDER, `${name}-${tag}`);
    await page.keyboard.press("1");
    await mapSettled(page);
    await save("empty-start");

    await page.keyboard.press("s");
    await page.keyboard.press("p");
    await page.waitForFunction(() => {
      const known = window.__maats.fleet.size();
      return known.ships === 3000 && known.planes === 1500;
    });
    await sleep(1200);
    await save("world-ops");
    for (const place of PLACES) {
      await goTo(page, place.lon, place.lat, place.zoom);
      await sleep(1100);
      await save(`${place.name}-ops`);
    }

    // The other looks whose maps are installed, at the place with most to see.
    await goTo(page, PLACES[0].lon, PLACES[0].lat, PLACES[0].zoom);
    for (const style of ["satellite", "terrain", "seabed"]) {
      if (!(await page.isVisible(`#toolbar-right [data-style="${style}"]`))) continue;
      await page.keyboard.press(LOOK_KEYS[style]);
      await mapSettled(page);
      await save(`${PLACES[0].name}-${style}`);
    }
    await page.keyboard.press("1");

    // A ship under way, tracked: ring, trail, details panel, and the card of a neighbour.
    const ship = [...items.values()].find((item) => item[1] === 0 && item[8] === 1 && item[4] > 10
      && item[2] > 49 && item[2] < 52 && item[3] > -4 && item[3] < 3);
    if (ship) {
      await goTo(page, ship[3], ship[2], 9.5);
      await page.evaluate((id) => window.__maats.bus.emit("fleet:select", { id }), ship[0]);
      await sleep(2500);
      await mapSettled(page);
      await save("tracking-a-ship");
    }
    await page.keyboard.press("Escape");
    // Off again, so that the next size also starts from an empty map.
    await page.keyboard.press("s");
    await page.keyboard.press("p");
    await page.waitForFunction(() => window.__maats.fleet.size().ships + window.__maats.fleet.size().planes === 0);

    assert.deepEqual(external, [], "the page asked for something outside this machine");
    await context.close();
  }
} finally {
  await browser.close();
  await stopEngine(engine);
  if (settingsBefore) writeFileSync(settingsFile, settingsBefore);
  else rmSync(settingsFile, { force: true });
}
console.log("Pictures saved to tests/artifacts/showcase/. Nothing left this machine.");
