// US trucking in the News tab (docs/ARCHITECTURE.md, "US trucking news"): the real page in headless Edge against the
// real engine with --source fake, whose made-up US trucking news ("fake-trucking") and made-up diesel price
// ("fake-diesel") are switched on in the data folder's settings.
//
//   a. with News off the block is not there, and nothing is asked for it;
//   b. News on, Newest: "US trucking", the diesel line with its week, its change and its credit (an https link),
//      folded at first with "Show (6)";
//   c. unfolded: the made-up stories word for word with publisher and age, the rule with its own source; an item
//      opens in the item view with no "no longer in the news", and back from it the keyboard is on its row;
//   d. Busiest places, and an area's news, hide the block; Newest shows it again;
//   e. the story that names Cheyenne has a circle on the map, the one without a place has none;
//   f. Settings, News: a "US trucking" group with a switch for each source; the stories off leave the heading and the
//      diesel line with no rows, on again "Show (6)"; the diesel price off takes the line away at once, both off hide
//      the block, on again bring it back (each by its switch in Settings);
//   g. at 1366 x 768 the list under the folded block is still in sight;
//   h. a failure while stories are held says they may be out of date (folded too); an empty answer says so, with the
//      diesel price "not available"; an engine that does not answer says so under the heading, folded, with no
//      count on the fold, and with only the diesel price on;
//   z. no page-policy violation, nothing left this PC, no error.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards). Every headline, place and figure here is
// made up. Screenshots go to tests/artifacts/trucking/.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/trucking.test.mjs

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "trucking";
const VIEWPORT = { width: 1366, height: 768 };
const NEWS = '#toolbar-left [data-layer="news"]';
const T = (n) => `n:fake-trucking:0000000000f${n}`;
const TITLES = [
  "Snow closes Interstate 80 near Cheyenne", "Drivers walk out at a Laredo truck yard",
  "Diesel demand slows as freight volumes ease", "Carriers add trucks ahead of the holiday rush",
  "Proposed rule: FMCSA proposes a new broker rule", "Truck parking survey opens for drivers",
];

let port, home, engine, browser, page, external, errors;
/** Every request of the US trucking answer. */
const asked = [];

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  p.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/news" && url.searchParams.get("group") === "trucking") {
      asked.push({ page: request.headers()["x-maats-page"] ?? null, query: url.search });
    }
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const settingsOpen = () => page.isVisible("#settings-panel");

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function newsLayer(on) {
  if ((await attr(NEWS, "aria-pressed")) !== String(on)) {
    await pointerAway();
    await page.keyboard.press("n");
  }
  await until(async () => (await engineState()).layers.news === on, `the News layer did not go ${on ? "on" : "off"}`);
  await until(async () => (await attr(NEWS, "aria-pressed")) === String(on), "the switch did not follow");
}

async function unfold() {
  if ((await attr("#newspanel-trucking-fold", "aria-expanded")) !== "true") await page.click("#newspanel-trucking-fold");
  await until(async () => (await attr("#newspanel-trucking-fold", "aria-expanded")) === "true", "it did not unfold");
}

const blockRows = () => page.$$eval("#newspanel-trucking-list .news-row", (rows) => rows.map((row) => ({
  id: row.dataset.news,
  title: row.querySelector(".news-title")?.textContent ?? "",
  source: row.querySelector(".news-source")?.textContent ?? "",
  age: row.querySelector(".news-age")?.textContent ?? "",
  published: row.querySelector(".news-age")?.dataset.published ?? null,
  links: row.querySelectorAll("a").length,
})));

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-trucking-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  // The made-up US trucking sources are opt-in: switched on here, as a user would in Settings.
  writeFileSync(join(home, "settings.json"), JSON.stringify({ news_on: ["fake-trucking", "fake-diesel"] }));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, -100, 38, 3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) {
    for (let tries = 0; tries < 80; tries++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
});

test("a: with News off the block is not there, and nothing is asked for it", async () => {
  assert.equal((await engineState()).layers.news, false);
  assert.equal(await page.getAttribute("#newspanel-trucking", "hidden"), "");
  await sleep(600);
  assert.deepEqual(asked, []);
});

test("b: News on, Newest: the heading, the diesel line with its week, change and credit, folded at first", async () => {
  await newsLayer(true);
  await until(async () => (await attr("#tab-news", "aria-selected")) === "true", "the News tab is not in front");
  await until(async () => !(await hidden("#newspanel-trucking")), "the block did not show");
  await until(async () => (await text("#newspanel-trucking-diesel-value")).startsWith("US diesel"), "no diesel line");
  assert.equal(await text("#newspanel-trucking-title"), "US trucking");
  assert.match(await text("#newspanel-trucking-diesel-value"), /^US diesel \$4\.786 a gallon, \d{1,2} [A-Z][a-z]{2}$/);
  assert.equal(await text("#newspanel-trucking-diesel-change"), "down 0.229 on the week before");
  assert.equal(await attr("#newspanel-trucking-diesel-change", "data-direction"), "down");
  const credit = "#newspanel-trucking-diesel-credit a";
  assert.equal(await text(credit), "Test EIA");
  assert.equal(await attr(credit, "href"), "https://diesel.example.org/");
  assert.equal(await attr(credit, "target"), "_blank");
  const tip = await attr("#newspanel-trucking-diesel", "data-tip");
  assert.match(tip, /^Average pump price of No\. 2 diesel across the US, all taxes included, for Monday \d/);
  assert.match(tip, /Test diesel price \(made-up data, .*\)\. EIA publishes it once a week\. This is not the wholesale/);
  // Folded at first: the stories wait behind "Show (6)".
  await until(async () => (await text("#newspanel-trucking-fold")) === "Show (6)", "the fold does not say Show (6)");
  assert.equal(await attr("#newspanel-trucking-fold", "aria-expanded"), "false");
  assert.equal(await hidden("#newspanel-trucking-body"), true);
  assert.match(await attr("#newspanel-trucking-fold", "data-tip"), /^Show the newest US trucking stories/);
  // In the Newest view, between the watched areas and the list.
  assert.ok(await page.evaluate(() => {
    const block = document.getElementById("newspanel-trucking");
    return block.previousElementSibling?.id === "newspanel-watch" && block.nextElementSibling?.id === "newspanel-busiest";
  }));
  assert.ok(asked.length >= 1 && asked.every((one) => /limit=40/.test(one.query)), JSON.stringify(asked));
  await shot(page, FOLDER, "b-folded", page.locator("#newspanel"));
});

test("c: unfolded, the stories word for word; one opens, and back puts the keyboard on its row", async () => {
  await unfold();
  assert.equal(await text("#newspanel-trucking-fold"), "Hide");
  const rows = await blockRows();
  assert.deepEqual(rows.map((row) => row.title), TITLES);
  assert.deepEqual(rows.map((row) => row.id), [1, 2, 3, 4, 5, 6].map(T));
  assert.deepEqual(rows.map((row) => row.source), ["Example Road Freight News", "Example Road Freight News",
    "Example Road Freight News", "Example Road Freight News", "Test trucking rules", "Example Road Freight News"]);
  assert.ok(rows.every((row) => row.age !== "" && row.published !== null && row.links === 0));
  assert.equal(rows[5].age, "5 days");
  assert.equal(await text("#newspanel-trucking-note"),
    "From Test US trucking. Choose sources in Settings, News, US trucking.");
  assert.equal(await hidden("#newspanel-trucking-more"), true);       // six rows: all of them fit
  assert.equal(await text("#newspanel-trucking-empty"), "");
  await shot(page, FOLDER, "c-open", page.locator("#newspanel"));
  // The rule: an official notice, its own text in the item view.
  await page.click(`#newspanel-trucking-list [data-news="${T(5)}"]`);
  await until(async () => (await text("#newsitem-title")) === TITLES[4], "the rule did not open");
  await until(async () => (await text("#newsitem-text")).startsWith("This is made-up test data."), "no rule text");
  assert.notEqual(await text("#newsitem-notice"), "This item is no longer in the news.");
  assert.ok(!(await hidden("#newsitem-open")), "the rule cannot be opened");
  assert.equal(await text("#newsitem-open"), "Open at rules.example.org");
  await page.click("#newsitem-back");
  await until(() => page.evaluate((id) => document.activeElement?.closest("#newspanel-trucking-list")
    && document.activeElement.dataset.news === id, T(5)), "the keyboard is not back on the rule's row in the block");
  // A press story: the headline only, and the engine opens its page.
  await page.click(`#newspanel-trucking-list [data-news="${T(6)}"]`);
  await until(async () => (await text("#newsitem-title")) === TITLES[5], "the story did not open");
  await sleep(400);
  assert.notEqual(await text("#newsitem-notice"), "This item is no longer in the news.");
  assert.equal(await text("#newsitem-text"), "");
  // Its publisher, its age and the button that opens the article (the engine opens it; the page holds no address).
  assert.match(await text("#newsitem-meta"), /^Example Road Freight News ?5 days/);
  assert.ok(!(await hidden("#newsitem-open")), "the story cannot be opened");
  assert.equal(await text("#newsitem-open"), "Open at trucking.example.com");
  await page.keyboard.press("Escape");
  await until(() => page.evaluate((id) => document.activeElement?.dataset.news === id
    && !!document.activeElement.closest("#newspanel-trucking"), T(6)), "the keyboard is not back on the story's row");
});

test("d: Busiest places and an area's news hide the block; Newest shows it again", async () => {
  await page.click("#newspanel-view-busiest");
  await until(async () => await hidden("#newspanel-trucking"), "the block stayed in Busiest places");
  await page.waitForSelector('#newspanel-busiest-list [data-place="GR"]', { timeout: 20000 });
  await page.click('#newspanel-busiest-list [data-place="GR"]');
  await until(async () => !(await hidden("#newspanel-area")), "the place's news did not show");
  assert.equal(await hidden("#newspanel-trucking"), true);
  await page.click("#newspanel-area-back");
  await until(async () => (await attr("#newspanel-view-busiest", "aria-pressed")) === "true", "not back in Busiest");
  assert.equal(await hidden("#newspanel-trucking"), true);
  await page.click("#newspanel-view-newest");
  await until(async () => !(await hidden("#newspanel-trucking")), "the block did not come back in Newest");
});

test("e: the story that names Cheyenne has a circle on the map; one without a place has none", async () => {
  await until(async () => (await page.evaluate(() => window.__maats.news.pins().map((pin) => pin[0]))).includes(T(1)),
    "the Cheyenne story has no circle");
  const pins = await page.evaluate(() => window.__maats.news.pins());
  const cheyenne = pins.find((pin) => pin[0] === T(1));
  assert.deepEqual([cheyenne[1], cheyenne[2]], [41.14, -104.82]);
  assert.ok(pins.some((pin) => pin[0] === T(2)), "the Laredo story has no circle");
  assert.ok(!pins.some((pin) => [T(3), T(4), T(5), T(6)].includes(pin[0])), "an item without a place has a circle");
  await mapSettled(page);
  await shot(page, FOLDER, "e-map");
});

async function newsSettings() {
  if (!(await settingsOpen())) {
    await page.click("#settings-open");
    await page.waitForSelector("#settings-panel", { state: "visible" });
  }
  await page.click("#settings-tab-news");
  await page.waitForSelector('#settings-news-list section[data-group="trucking"]');
}

async function closeSettings() {
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

/** Clicks a source's switch in Settings, News, US trucking, and waits for the engine's `news_on` to follow. */
async function flip(source, on) {
  await newsSettings();
  const toggle = `#settings-news-list section[data-group="trucking"] li[data-source="${source}"] [role=switch]`;
  assert.equal(await attr(toggle, "aria-checked"), String(!on));
  await page.click(toggle);
  await until(async () => (await engineState()).settings.news_on.includes(source) === on,
    `news_on did not ${on ? "take" : "lose"} ${source}`);
  await until(async () => (await attr(toggle, "aria-checked")) === String(on), "the switch did not follow");
  await closeSettings();
}

test("f: Settings, News: a US trucking group, a switch for each source, taking effect at once", async () => {
  // Folded, as at first.
  if ((await attr("#newspanel-trucking-fold", "aria-expanded")) === "true") await page.click("#newspanel-trucking-fold");
  await newsSettings();
  const group = '#settings-news-list section[data-group="trucking"]';
  assert.equal(await text(`${group} h4`), "US trucking");
  assert.deepEqual(await page.$$eval(`${group} li`, (rows) => rows.map((row) => row.dataset.source)),
    ["fake-trucking", "fake-diesel"]);
  assert.match(await text(`${group} .group-note`), /^Road freight news for the United States, .*get a pin on the map\./);
  // The groups in order: the US trucking group after the trade press (no regional news in the made-up list).
  assert.deepEqual(await page.$$eval("#settings-news-list section h4", (heads) => heads.map((head) => head.textContent)),
    ["Trade press", "US trucking", "Official alerts", "Chokepoints", "Oil price", "World today"]);
  await shot(page, FOLDER, "f-settings", page.locator("#settings-panel"));
  // The stories off, the diesel price on: the heading and the diesel line stay; no fold, no rows.
  await flip("fake-trucking", false);
  await until(async () => await hidden("#newspanel-trucking-fold"), "the fold stayed with the stories off", 4000);
  await until(async () => (await page.$$eval("#newspanel-trucking-list li", (rows) => rows.length)) === 0,
    "the stories stayed with their source off", 8000);
  assert.equal(await hidden("#newspanel-trucking-body"), true);
  assert.equal(await hidden("#newspanel-trucking"), false);
  assert.equal(await text("#newspanel-trucking-title"), "US trucking");
  assert.equal(await hidden("#newspanel-trucking-diesel"), false);
  assert.match(await text("#newspanel-trucking-diesel-value"), /^US diesel \$4\.786 a gallon/);
  assert.equal(await text("#newspanel-trucking-status"), "");
  // On again: the fold and its count come back.
  await flip("fake-trucking", true);
  await until(async () => (await text("#newspanel-trucking-fold")) === "Show (6)", "the stories did not come back", 8000);
  assert.equal(await hidden("#newspanel-trucking-fold"), false);
  // The diesel price off: the line goes at once, the block stays.
  await flip("fake-diesel", false);
  await until(async () => await hidden("#newspanel-trucking-diesel"), "the diesel line stayed", 4000);
  assert.equal(await hidden("#newspanel-trucking"), false);
  // Both off: the block goes whole.
  await flip("fake-trucking", false);
  await until(async () => await hidden("#newspanel-trucking"), "the block stayed with every source off", 4000);
  // On again: back, with its line and its stories.
  await flip("fake-trucking", true);
  await flip("fake-diesel", true);
  await until(async () => !(await hidden("#newspanel-trucking")), "the block did not come back");
  await until(async () => (await text("#newspanel-trucking-diesel-value")).startsWith("US diesel $4.786"),
    "the diesel line did not come back", 8000);
  await until(async () => (await text("#newspanel-trucking-fold")) === "Show (6)", "the stories did not come back", 8000);
  assert.equal(await settingsOpen(), false);
});

test("g: at 1366 x 768 the list under the folded block is in sight", async () => {
  if ((await attr("#newspanel-trucking-fold", "aria-expanded")) === "true") await page.click("#newspanel-trucking-fold");
  await until(async () => (await attr("#newspanel-trucking-fold", "aria-expanded")) === "false", "it did not fold");
  const facts = await page.evaluate(() => {
    const block = document.getElementById("newspanel-trucking").getBoundingClientRect();
    const list = document.getElementById("newspanel-list");
    const first = list.querySelector(".news-row")?.getBoundingClientRect();
    return { block: block.height, top: first?.top ?? null, bottom: first?.bottom ?? null, height: window.innerHeight };
  });
  assert.ok(facts.block <= 90, `the folded block is ${facts.block} px high`);
  assert.ok(facts.top !== null && facts.bottom <= facts.height, `the list's first row is out of sight: ${JSON.stringify(facts)}`);
  await shot(page, FOLDER, "g-1366", page.locator("#newspanel"));
});

async function fold() {
  if ((await attr("#newspanel-trucking-fold", "aria-expanded")) === "true") await page.click("#newspanel-trucking-fold");
  await until(async () => (await attr("#newspanel-trucking-fold", "aria-expanded")) === "false", "it did not fold");
}

const setOn = (ids) => page.evaluate((list) => window.__maats.bus.emit("settings:set", { news_on: list }), ids);

test("h: out of date, empty, not answering (folded, and with only the diesel price on)", async () => {
  const route = "**/api/news?group=trucking*";
  const status = "#newspanel-trucking-status";
  assert.equal(await attr(status, "role"), "status");
  await until(async () => (await text("#newspanel-trucking-fold")) === "Show (6)", "the stories are not held");
  assert.equal(await text(status), "");
  // A failure while stories are held: they stay, and the line under the heading says they may be out of date,
  // folded as at first.
  await fold();
  await page.route(route, (request) => request.abort("connectionrefused"));
  await setOn(["fake-trucking"]);
  await until(async () => (await text(status)) === "The engine did not answer, so this may be out of date. It will try again.",
    "the failure with stories held was not said");
  assert.equal(await hidden(status), false);
  assert.equal(await text("#newspanel-trucking-fold"), "Show (6)");
  await page.unroute(route);
  // An empty answer: no stories, and the diesel price "not available".
  await page.route(route, (request) => request.fulfill({ status: 200, contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify({ on: true, rev: 99, total: 0, items: [], tags: [], oil: null, group: "trucking", diesel: null }) }));
  await setOn(["fake-trucking", "fake-diesel"]);
  await until(async () => (await text("#newspanel-trucking-diesel-value")) === "US diesel price: not available at present.",
    "the missing price was not said");
  assert.equal(await text("#newspanel-trucking-fold"), "Show (0)");
  assert.equal(await text(status), "");
  await unfold();
  assert.equal(await text("#newspanel-trucking-empty"), "No US trucking stories at present.");
  assert.equal(await attr("#newspanel-trucking-empty", "role"), "status");
  await page.unroute(route);
  // Not answering, with nothing held (the layer off and on again), folded: said under the heading, and the fold
  // gives no count (it cannot know).
  await fold();
  await page.route(route, (request) => request.abort("connectionrefused"));
  await newsLayer(false);
  await newsLayer(true);
  await until(async () => !(await hidden("#newspanel-trucking")), "the block did not show");
  await until(async () => (await text(status)) === "The engine did not answer. It will try again.",
    "the failure was not said while folded");
  assert.equal(await hidden(status), false);
  assert.equal(await text("#newspanel-trucking-fold"), "Show");
  assert.equal(await hidden("#newspanel-trucking-body"), true);
  await shot(page, FOLDER, "h-failed-folded", page.locator("#newspanel-trucking"));
  await page.unroute(route);
  // Only the diesel price on, and the engine answering 500 with nothing held: the heading and the words under it.
  await page.route(route, (request) => request.fulfill({ status: 500, contentType: "application/json",
    body: JSON.stringify({ error: "made-up failure" }) }));
  await setOn(["fake-diesel"]);
  await newsLayer(false);
  await newsLayer(true);
  await until(async () => !(await hidden("#newspanel-trucking")), "the block did not show with only the diesel price on");
  await until(async () => (await text(status)) === "The engine did not answer. It will try again.",
    "the failure was not said with only the diesel price on");
  assert.equal(await text("#newspanel-trucking-title"), "US trucking");
  assert.equal(await hidden("#newspanel-trucking-fold"), true);
  assert.equal(await hidden("#newspanel-trucking-diesel"), true);
  await page.unroute(route);
  // Answering again: asked again by itself, and the words go.
  await until(async () => (await text("#newspanel-trucking-diesel-value")).startsWith("US diesel $4.786"),
    "the diesel line did not come back", 12000);
  assert.equal(await text(status), "");
  await setOn(["fake-trucking", "fake-diesel"]);
  await unfold();
  await until(async () => (await blockRows()).length === 6, "the stories did not come back", 12000);
  assert.equal(await text("#newspanel-trucking-empty"), "");
  assert.equal(await text(status), "");
});

test("z: no page-policy violation, nothing left this PC, no error", async () => {
  await newsLayer(false);
  await until(async () => await hidden("#newspanel-trucking"), "the block stayed with News off");
  assert.equal(await page.$$eval("#newspanel-trucking-list li", (rows) => rows.length), 0);
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  // (h made the trucking answer fail on purpose: its refusal is the one error allowed.)
  // (h also made it answer 500 on purpose.)
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)
    && !/^500 for .*\/api\/news\?group=trucking/.test(error)
    && !/net::ERR_CONNECTION_REFUSED|Failed to load resource/.test(error)), []);
  assert.ok(asked.length >= 4 && asked.every((one) => one.query === "?group=trucking&limit=40"));
  // Every id of the block is its own.
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("[id^='newspanel-trucking']")]
    .filter((node) => !document.getElementById("newspanel-trucking").contains(node) && node.id !== "newspanel-trucking")
    .length), 0);
});
