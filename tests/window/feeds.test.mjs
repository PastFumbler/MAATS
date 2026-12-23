// The Feeds button at the left end of the bottom bar and its pop-up (docs/research/ui-overhaul/DESIGN.md 9.1;
// stage R1, step 2): the real page in headless Edge against the real engine with `--source fake`.
//
// The fake feeds never fail by themselves. To see a feed fail (or connect, or show an old list) the page's
// own bus is given the engine's status with that one source changed, every time the engine sends it (the
// engine's next status would otherwise put it right at once); everything else is the engine's own. The
// engine's link is cut by closing the page's websocket, as edge.test.mjs does.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/feeds/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "feeds";
const VIEWPORT = { width: 1366, height: 768 };

let port, home, engine, browser, page, external, errors;

const engineState = () => page.evaluate(async () => (await fetch("/api/state")).json());
const face = () => page.evaluate(() => window.__maats.feeds.face());
const rows = () => page.evaluate(() => window.__maats.feeds.rows());
const focusedId = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset.source || "");

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

/** Switches layers as the toolbars do, and waits for the engine's word. */
async function layers(change) {
  await page.evaluate((change) => window.__maats.bus.emit("layers:set", change), change);
  await until(async () => {
    const now = (await engineState()).layers;
    return Object.entries(change).every(([id, on]) => now[id] === on);
  }, `the layers did not become ${JSON.stringify(change)}`);
}

/**
 * From now on the page hears the engine's status with these sources changed (by id; `add`: sources added), and
 * hears it again at once. `null` puts everything back.
 */
async function pretend(changes, add = []) {
  await page.evaluate(([changes, add]) => {
    const { bus } = window.__maats;
    window.__pretend = changes === null ? null : (sources) => [
      ...sources.map((source) => (changes[source.id] ? { ...source, ...changes[source.id] } : source)),
      ...add.filter((one) => !sources.some((source) => source.id === one.id))];
    // The engine's last status, as it sent it, told again through the pretence.
    if (window.__engineSaid) bus.emit("state", window.__engineSaid);
  }, [changes, add]);
  await slidesSettled(page);
}

/** The pop-up's rows as the page has them: source, state, the state word, and the reason under it. */
const rowFacts = () => page.$$eval("#sources > li", (all) => all.map((li) => ({
  source: li.dataset.source, state: li.dataset.state,
  word: li.querySelector(".source-state")?.textContent ?? "",
  reason: li.querySelector(".source-reason")?.textContent ?? null,
  last: li.lastElementChild?.className ?? "",
})));

const box = async (selector) => {
  const found = await page.locator(selector).first().boundingBox();
  return found && { left: found.x, top: found.y, right: found.x + found.width, bottom: found.y + found.height, width: found.width, height: found.height };
};
const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

async function closeAll() {
  if (await page.isVisible("#camera-sources")) await page.keyboard.press("Escape");
  if (await page.isVisible("#feeds-popup")) await page.click("#feeds-close");
  if (await page.isVisible("#credits-panel")) await page.click("#credits-close");
  await slidesSettled(page);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own: the layers set here stay out of the shared one.
  home = mkdtempSync(join(tmpdir(), "maats-feeds-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, (page) => page.addInitScript(() => {
    // The page's websockets, kept where the test can reach them to cut one (as edge.test.mjs).
    window.__sockets = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.__sockets.push(this);
      }
    };
  })));
  await page.evaluate(() => document.fonts.ready);
  // Every status the engine sends goes through the pretence, when one is set.
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const emit = bus.emit;
    bus.emit = function (event, payload) {
      if (event === "state" && payload) {
        if (!payload.pretended) window.__engineSaid = payload;
        if (window.__pretend) payload = { ...payload, sources: window.__pretend(payload.sources), pretended: true };
      }
      return emit.call(this, event, payload);
    };
  });
  await goTo(page, 10, 25, 1.6);
  await layers({ ships: true, planes: true });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the face says whether the data is arriving, by a sign and words", async () => {
  try {
    // Ships and planes on, every fake feed live: every feed that is on counted, the cameras as one.
    await until(async () => (await face()).state === "live", async () => `the face never said live: ${JSON.stringify(await face())}`);
    const on = (await rowFacts()).filter((row) => row.state !== "off").length;
    assert.ok(on >= 2);
    assert.equal((await face()).words, `All ${on} feeds live`);
    assert.equal(await page.textContent("#feeds-words"), `All ${on} feeds live`);
    assert.equal(await page.getAttribute("#feeds", "data-state"), "live");
    assert.equal(await page.getAttribute("#feeds-icon", "href"), "#i-state-live");
    assert.equal(await page.textContent("#feeds-said"), `All ${on} feeds live`, "the words were not said to a screen reader");
    await shot(page, FOLDER, "a-all-live", page.locator("#strip-bottom"));

    // A feed connecting.
    await pretend({ "fake-ships": { state: "connecting" } });
    assert.deepEqual(await face(), { words: `Connecting: 1 of ${on}`, state: "connecting" });
    assert.equal(await page.getAttribute("#feeds-icon", "href"), "#i-state-connecting");

    // A feed failing: it is named on the face; the sign is the triangle.
    await pretend({ "fake-planes": { state: "error", detail: "No answer from the test planes since 14:02. Trying again shortly." } });
    assert.deepEqual(await face(), { words: "1 feed failing: Planes", state: "error" });
    assert.equal(await page.getAttribute("#feeds-icon", "href"), "#i-state-error");
    await shot(page, FOLDER, "a-one-failing", page.locator("#strip-bottom"));

    // Two failing and one with an old list: the failing ones are named, at most two.
    await pretend({
      "fake-planes": { state: "error", detail: "No answer." }, "fake-ships": { state: "error", detail: "No answer." },
      "fake-weather": { state: "stale", detail: "An old reading." },
    });
    assert.equal((await face()).words, "2 feeds failing: Ships, Planes");

    // Only an old list.
    await pretend({ "fake-ships": { state: "stale", detail: "The list is from an hour ago." } });
    assert.deepEqual(await face(), { words: "1 feed shows an old list: Ships", state: "stale" });
  } finally {
    await pretend(null);
  }
  await until(async () => (await face()).state === "live", "the face did not come back to live");
  assert.deepEqual(errors, []);
});

test("b: the engine's link lost outranks everything, and comes back", async () => {
  await page.evaluate(() => window.__sockets.at(-1).close());
  await page.waitForSelector('#feeds[data-state="lost"]', { timeout: 5000 });
  assert.equal(await page.textContent("#feeds-words"), "Engine connection lost");
  // Its own sign (a crossed circle, DESIGN.md 9.1), not the failing triangle.
  assert.equal(await page.getAttribute("#feeds-icon", "href"), "#i-state-lost");
  assert.equal(await page.getAttribute("#link", "data-link"), "down");
  await shot(page, FOLDER, "b-lost", page.locator("#strip-bottom"));
  await page.waitForSelector('#link[data-link="up"]', { state: "attached", timeout: 10000 });
  await until(async () => (await face()).state === "live", async () => `the face did not come back: ${JSON.stringify(await face())}`);
});

test("c: the pop-up opens on a click and on Enter, and closes by its cross, a click outside and Esc", async () => {
  try {
    // A click: it opens above the button, standing on the bar, nothing of it over the bar.
    await page.click("#feeds");
    await slidesSettled(page);
    assert.equal(await page.getAttribute("#feeds", "aria-expanded"), "true");
    assert.ok(await page.isVisible("#feeds-popup"));
    const popup = await box("#feeds-popup");
    const bar = await box("#strip-bottom");
    assert.ok(Math.abs(popup.bottom - bar.top) <= 1 && popup.left <= 0.5, `the pop-up stands at ${JSON.stringify([popup, bar])}`);
    // The engine line first, with its words at 1366 x 768.
    assert.ok(await page.isVisible("#link-text"), "the engine line's words are not in sight");
    assert.equal(await page.textContent("#link-text"), "Engine connected");
    const link = await box("#link");
    const first = await box("#sources > li");
    assert.ok(link.bottom <= first.top + 0.5, "the engine line is not first");
    // No row's name is cut.
    const cut = await page.$$eval("#sources .source-label", (all) => all.filter((label) => label.scrollWidth > label.clientWidth + 0.5)
      .map((label) => label.textContent));
    assert.deepEqual(cut, [], "a row's name is cut");
    // Rows are 32 px at least.
    const heights = await page.$$eval("#sources > li", (all) => all.map((li) => li.getBoundingClientRect().height));
    assert.ok(heights.every((height) => height >= 32), `a row is under 32 px: ${heights}`);
    await shot(page, FOLDER, "c-open");

    // Its cross closes it.
    await page.click("#feeds-close");
    await slidesSettled(page);
    assert.ok(!(await page.isVisible("#feeds-popup")));
    assert.equal(await page.getAttribute("#feeds", "aria-expanded"), "false");

    // A click outside it closes it.
    await page.click("#feeds");
    await slidesSettled(page);
    await page.mouse.click(900, 300);
    await slidesSettled(page);
    assert.ok(!(await page.isVisible("#feeds-popup")), "a click on the map left the pop-up open");

    // Enter on the button: the keyboard goes inside, to its first row; Esc closes it and gives the keyboard back.
    await page.focus("#feeds");
    await page.keyboard.press("Enter");
    await slidesSettled(page);
    assert.ok(await page.isVisible("#feeds-popup"));
    assert.equal(await focusedId(), (await rows())[0], "the keyboard did not go to the first row");
    await page.keyboard.press("Escape");
    await slidesSettled(page);
    assert.ok(!(await page.isVisible("#feeds-popup")), "Esc did not close the pop-up");
    assert.equal(await focusedId(), "feeds", "the keyboard did not come back to the button");
  } finally {
    await closeAll();
  }
  assert.deepEqual(errors, []);
});

test("d: the rows: trouble first in the page itself, the cameras one row, Your server one row, and why under a failing row", async () => {
  try {
    const server = {
      id: "server", label: "Your server", kind: "maps", state: "stale", server_state: "unreachable", detail: "Your server is not reachable. The maps on this PC are drawn.",
      count: 0, age: null, credit: "", link: "", credit_detail: "",
    };
    await pretend({ "fake-planes": { state: "error", detail: "No answer from the test planes since 14:02." } }, [server]);
    await page.click("#feeds");
    await slidesSettled(page);
    const seen = await rowFacts();
    // Failing first, then the old list (Your server, by its link's state), then live, then off: in the page's own order.
    assert.equal(seen[0].source, "fake-planes");
    assert.equal(seen[0].word, "failing");
    assert.equal(seen[0].reason, "No answer from the test planes since 14:02.");
    assert.equal(seen[0].last, "source-reason", "the reason is not the row's last part");
    assert.equal(seen[1].source, "server");
    assert.equal(seen[1].state, "stale");
    const ranks = { error: 0, stale: 1, connecting: 2, live: 3, off: 4 };
    // (A light's state is its own: the row of Your server stands by the link's state, "stale" here.)
    const order = seen.map((row) => ranks[row.source === "server" ? "stale" : row.state]);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `the rows are not trouble first: ${JSON.stringify(seen)}`);
    // Tab walks them in that order too.
    assert.deepEqual(await rows(), seen.map((row) => row.source));
    // Every camera source is one row; Your server one row; the shared kinds one each.
    const state = await engineState();
    assert.ok(state.sources.filter((source) => source.kind === "cameras").length >= 1);
    assert.equal(seen.filter((row) => row.source === "cameras").length, 1);
    assert.equal(seen.filter((row) => row.source === "server").length, 1);
    assert.equal(seen.filter((row) => row.source === "news").length, 1);
    assert.equal(seen.length, new Set(seen.map((row) => row.source)).size);
    // The live rows say nothing under them.
    assert.ok(seen.filter((row) => row.state === "live").every((row) => row.reason === null));
    await shot(page, FOLDER, "d-trouble-first");
  } finally {
    await pretend(null);
    await closeAll();
  }
});

test("e: the Cameras row's Sources opens the camera sources beside the pop-up; Esc closes the list, then the pop-up", async () => {
  try {
    await page.click("#feeds");
    await slidesSettled(page);
    assert.equal(await page.textContent('#sources li[data-source="cameras"] .feeds-go'), "Sources");
    assert.equal(await page.getAttribute('#sources li[data-source="cameras"]', "aria-controls"), "camera-sources");
    await page.click('#sources li[data-source="cameras"]');
    await page.waitForSelector("#camera-sources", { state: "visible" });
    await slidesSettled(page);
    const popup = await box("#feeds-popup");
    const list = await box("#camera-sources");
    assert.ok(!overlap(popup, list), `the list lies on the pop-up: ${JSON.stringify([popup, list])}`);
    assert.ok(Math.abs(list.left - popup.right) <= 1, "the list does not stand right of the pop-up");
    assert.ok(await page.isVisible("#feeds-popup"), "the pop-up closed when the list opened");
    await shot(page, FOLDER, "e-sources");
    // One Esc: the list; the next: the pop-up.
    await page.keyboard.press("Escape");
    await page.waitForSelector("#camera-sources", { state: "hidden" });
    assert.ok(await page.isVisible("#feeds-popup"));
    await page.keyboard.press("Escape");
    await page.waitForSelector("#feeds-popup", { state: "hidden" });

    // The list's own cross closes it, and the keyboard goes back to the Cameras row.
    await page.click("#feeds");
    await slidesSettled(page);
    await page.click('#sources li[data-source="cameras"]');
    await page.waitForSelector("#camera-sources", { state: "visible" });
    await slidesSettled(page);
    const cross = await box("#camera-sources-close");
    assert.ok(cross.width >= 32 && cross.height >= 32, `the list's cross is ${cross.width} x ${cross.height}`);
    await page.click("#camera-sources-close");
    await page.waitForSelector("#camera-sources", { state: "hidden" });
    assert.equal(await focusedId(), "cameras", "the keyboard did not go back to the Cameras row");
    await page.click("#feeds-close");
    await slidesSettled(page);

    // Closing the pop-up by its cross closes the list too; so does a click outside.
    for (const how of ["cross", "outside"]) {
      await page.click("#feeds");
      await slidesSettled(page);
      await page.click('#sources li[data-source="cameras"]');
      await page.waitForSelector("#camera-sources", { state: "visible" });
      await slidesSettled(page);
      if (how === "cross") await page.click("#feeds-close");
      else await page.mouse.click(1100, 200);
      await slidesSettled(page);
      assert.ok(!(await page.isVisible("#feeds-popup")), `the pop-up stayed after the ${how}`);
      assert.ok(!(await page.isVisible("#camera-sources")), `the camera sources stayed after the pop-up closed by the ${how}`);
    }
  } finally {
    await closeAll();
  }
});

test("f: Feeds and Credits are one at a time", async () => {
  try {
    await page.click("#feeds");
    await slidesSettled(page);
    await page.click("#credits-button");
    await slidesSettled(page);
    assert.ok(await page.isVisible("#credits-panel"));
    assert.ok(!(await page.isVisible("#feeds-popup")), "opening Credits left Feeds open");
    await page.click("#feeds");
    await slidesSettled(page);
    assert.ok(await page.isVisible("#feeds-popup"));
    assert.ok(!(await page.isVisible("#credits-panel")), "opening Feeds left Credits open");
    // By the keyboard too: Feeds is open, Credits is opened with Enter.
    await page.focus("#credits-button");
    await page.keyboard.press("Enter");
    await slidesSettled(page);
    assert.ok(await page.isVisible("#credits-panel"));
    assert.ok(!(await page.isVisible("#feeds-popup")), "opening Credits by the keyboard left Feeds open");
  } finally {
    await closeAll();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, [], "the page asked for something outside this machine");
});

test("g: the keyboard stays on a row while its counts change; Your server's row opens Settings", async () => {
  try {
    await pretend({ "fake-ships": { state: "live", count: 4321 } });
    await page.focus("#feeds");
    await page.keyboard.press("Enter");
    await slidesSettled(page);
    await page.focus('#sources li[data-source="fake-ships"]');
    assert.equal(await focusedId(), "fake-ships");
    // The next status changes the count: the rows are built again, and the keyboard stays where it was.
    await pretend({ "fake-ships": { state: "live", count: 4322 } });
    await until(async () => /4,322/.test(await page.textContent('#sources li[data-source="fake-ships"]')), "the count did not change");
    assert.equal(await focusedId(), "fake-ships", "the keyboard left the row when the rows were built again");
    await pretend({ "fake-ships": { state: "live", count: 4323 } });
    await until(async () => /4,323/.test(await page.textContent('#sources li[data-source="fake-ships"]')), "the count did not change");
    assert.equal(await focusedId(), "fake-ships", "the keyboard left the row at the second rebuild");
    await page.keyboard.press("Escape");
    await slidesSettled(page);

    // Your server's row: "Settings" opens Settings (DESIGN.md 9.1), at Keys, where the server is set up.
    const server = {
      id: "server", label: "Your server", kind: "maps", state: "stale", server_state: "refused", detail: "Your server refused the key.",
      count: 0, age: null, credit: "", link: "", credit_detail: "",
    };
    await pretend({}, [server]);
    await page.click("#feeds");
    await slidesSettled(page);
    assert.equal(await page.textContent('#sources li[data-source="server"] .feeds-go'), "Settings");
    assert.equal(await page.getAttribute('#sources li[data-source="server"]', "role"), "button");
    await page.click('#sources li[data-source="server"]');
    await page.waitForSelector("#settings-panel", { state: "visible", timeout: 5000 });
    await slidesSettled(page);
    assert.equal(await page.isVisible('#settings-key-list li[data-key="maats_server"]'), true, "the server's key row is not in sight");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#settings-panel", { state: "hidden", timeout: 5000 });
  } finally {
    await pretend(null);
    await closeAll();
  }
  assert.deepEqual(errors, []);
});

test("h: Esc closes Credits before the ship filter under it (DESIGN.md 10.4, step 5)", async () => {
  try {
    await page.click("#ship-filter-open");
    await page.waitForSelector('#ship-filter[data-open="true"]', { timeout: 5000 });
    await slidesSettled(page);
    await page.click("#credits-button");
    await slidesSettled(page);
    assert.ok(await page.isVisible("#credits-panel"));
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Escape");
    await slidesSettled(page);
    assert.ok(!(await page.isVisible("#credits-panel")), "Esc left Credits open");
    assert.equal(await page.getAttribute("#ship-filter", "data-open"), "true", "Esc closed the ship filter before Credits");
    await page.keyboard.press("Escape");
    await slidesSettled(page);
    assert.notEqual(await page.getAttribute("#ship-filter", "data-open"), "true", "the second Esc left the ship filter open");
  } finally {
    await closeAll();
  }
  assert.deepEqual(errors, []);
});

test("i: short of room at 1000 px, Latest goes first, then the face's names; the Test data badge stays, before Credits", async () => {
  await page.setViewportSize({ width: 1000, height: 600 });
  try {
    await pretend({
      "fake-planes": { state: "error", detail: "No answer from the test planes." },
      "fake-ships": { state: "error", detail: "No answer from the test ships." },
    });
    await until(async () => (await face()).state === "error", "the face did not say failing");
    // A long latest event.
    await page.evaluate(() => {
      document.getElementById("news").hidden = false;
      document.getElementById("news-text").textContent = "TESTWAVE PILOT arrived at Testharbour after a long and winding made-up voyage";
    });
    await sleep(300);
    const bar = await page.evaluate(() => {
      const strip = document.getElementById("strip-bottom");
      const words = document.getElementById("feeds-words");
      const badge = document.querySelector("#credits .credit-test");
      const credits = document.getElementById("credits-button").getBoundingClientRect();
      const satellites = document.getElementById("space-button").getBoundingClientRect();
      const latest = document.getElementById("news");
      return {
        overflow: strip.scrollWidth - strip.clientWidth, cut: words.scrollWidth - words.clientWidth, words: words.textContent,
        badge: badge ? badge.getBoundingClientRect().toJSON() : null, credits: credits.toJSON(), satellites: satellites.toJSON(),
        latest: latest.checkVisibility() ? latest.getBoundingClientRect().width : 0,
      };
    });
    assert.ok(bar.overflow <= 1, `the bottom bar overflows by ${bar.overflow} px`);
    assert.ok(bar.cut <= 1, `the Feeds words are cut with dots: "${bar.words}"`);
    assert.match(bar.words, /^2 feeds failing/);
    assert.ok(bar.latest === 0 || bar.latest >= 119, `Latest shows in ${bar.latest} px`);
    assert.ok(bar.badge && bar.badge.width > 0, "the Test data badge gave way");
    assert.ok(bar.badge.left >= bar.satellites.right - 0.5 && bar.badge.right <= bar.credits.left + 0.5,
      `the badge does not stand right before Credits: ${JSON.stringify(bar)}`);
    await shot(page, FOLDER, "i-1000-short", page.locator("#strip-bottom"));
  } finally {
    await pretend(null);
    await page.setViewportSize(VIEWPORT);
    await slidesSettled(page);
  }
  assert.deepEqual(errors, []);
});
