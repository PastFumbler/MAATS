// The news in the window: the real page in headless Edge against the real
// engine with the fake fleet. What these tests say is what the WINDOW does
// with the contract in docs/ARCHITECTURE.md, "News": the fifth switch, the two
// tabs of the docked panel, the list, the item view, the circles on the map.
//
// WHERE THE NEWS COMES FROM HERE. The contract gives `--source fake` seventeen
// fixed made-up items: the twelve of "News" and the five sinking ships of
// "Sinking ships" (d1 to d5; their own tests are in alerts.test.mjs). This file works both ways and finds out by itself:
//
//   - if the engine already answers the news (its /api/state has a "news"
//     layer), everything goes to the engine untouched and what the page shows
//     is what the engine really said;
//   - if it does not yet, a stand-in written here answers in its place with
//     the same twelve items, copied from the contract's table. Every such
//     place is marked "STAGED (no engine news yet)". When the engine's news is
//     in, nothing needs re-pointing: `stage.real` turns true by itself and the
//     marked branches are simply no longer taken. The run prints which it was.
//
// A few things are staged in BOTH cases, because the fake engine cannot do
// them (each is marked "staged" where it is used):
//
//   - POST /api/open is noted and answered here and never reaches the engine,
//     which would otherwise open a tab in this PC's own browser;
//   - a list that changes (the fake's never does: its `rev` stays 1), an item
//     that is gone, thirty circles at once, and answers the engine never
//     gives (markup in a headline, an article's text, an address that is not
//     https): the window must not trust the engine blindly;
//   - one made-up camera, to see the camera form under the Details tab.
//
// THE ENGINE TELLS LATE. The engine sends a "news" message at most every five
// seconds (NEWS_PUSH_SECONDS), so a change made in one step (an item read)
// can reach the page seconds later, in the middle of the next test. While a
// staged list stands in for the engine's, the engine's own "news" messages
// are held back (they would put its circles back over the staged ones), and
// a test that counts the page's readings of the list first waits for
// `caughtUp()`. Without that, whether such a test passed depended on how
// fast this PC happened to run the tests before it.
//
//   cd window && npm run test:window
//
// Every step saves a screenshot to tests/artifacts/news/.
// Every headline, publisher, credit and address is made up.

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, pictureFacts, shot, sleep,
  startTestEngine, stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "news";
/** The smallest window MAATS is meant for: the list must be readable in it. */
const VIEWPORT = { width: 1366, height: 768 };
const START = { center: [10, 25], zoom: 1.6 };

// ------------------------------------------------- the made-up news of the contract

const MIN = 60, HOUR = 3600, DAY = 86400;
const P = (n) => `n:fake-press:0000000000a${n}`;
const A = (n) => `n:fake-alerts:0000000000b${n}`;
const C = (n) => `n:fake-chokepoints:0000000000c${n}`;
/** The sinking ships of "Sinking ships": d1 to d4 are press headlines, d5 an official alert. */
const D = (n) => (n === 5 ? `n:fake-alerts:0000000000d${n}` : `n:fake-press:0000000000d${n}`);
/** 16 December 2026: the made-up stories of "Busiest places in the news" (in the list only, no position). */
const E = (n) => `n:fake-press:0000000000e${n}`;
/** The news circles. */
const ON_MAP = [P(1), P(3), A(1), A(2), A(3), C(1), C(3)];
/** The sinking items with a position: on the map too, as sinking markers, not circles (d4 is in the list only). */
const SINKING_ON_MAP = [D(1), D(5), D(2), D(3)];
/** Every row "on the map". */
const ON_MAP_ROWS = [...ON_MAP, ...SINKING_ON_MAP];
/** Newest first, ties by id: the order of the list. */
const ORDER = [P(1), A(1), D(1), P(2), D(5), A(2), P(3), P(4), D(2), A(3), P(5), P(6), D(3),
  E(1), E(2), E(3), E(4), E(5), E(6), E(7), E(8), D(4),
  // 7 December 2026: the made-up news of two areas, found by "Look for news in this area" (in the list only).
  P(8), P(9), P("a"), P("b"),
  C(1), C(2), C(3),
  // 4 December 2026: one item each for Other, Conflict and security, and Closure (the oldest, in the list only).
  P(7), A(4), A(5)];
const TOTAL = String(ORDER.length);
const TITLE_WITH_SIGNS = "Fuel costs: is $90 < the new normal? Owners & traders disagree";
const TAG_LABELS = {
  sinking: "Sinking", strike: "Strike", closure: "Closure", port: "Port", chokepoint: "Canal or strait", weather: "Weather and hazards",
  security: "Conflict and security", accident: "Accident", oil: "Oil and fuel", trade: "Rates and trade",
  air: "Air cargo", other: "Other",
};
const TAG_ORDER = Object.keys(TAG_LABELS);
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** STAGED (no engine news yet): the twelve items of docs/ARCHITECTURE.md, "--source fake". */
function fakeItems(start) {
  const press = (id, title, source, age, tags, site, more = {}) => ({
    id, kind: "press", title, source, source_id: "fake-press", also: [], published: start - age, data_date: null,
    tags, severity: 0, lat: null, lon: null, place: null, located: null, ping: false, link_site: site,
    text: null, credit: source, credit_link: `https://${site}/`, ...more,
  });
  const alert = (id, title, age, tags, severity, lat, lon, place, site, text, more = {}) => ({
    id, kind: "alert", title, source: "Test alerts", source_id: "fake-alerts", also: [], published: start - age,
    data_date: null, tags, severity, lat, lon, place, located: "source", ping: true, link_site: site, text,
    credit: "Test alerts (made-up data)", credit_link: null, ...more,
  });
  const sinking = { sinking: true, severity: 2, ping: true, ship_id: null, ship_name: null, ship_ts: null };
  const counted = day(start - 2 * DAY);
  const chokepoint = (id, title, severity, lat, lon, place, lines) => ({
    id, kind: "chokepoint", title, source: "Test chokepoints", source_id: "fake-chokepoints", also: [],
    published: start - 2 * DAY, data_date: counted, tags: ["chokepoint"], severity, lat, lon, place, located: "fixed",
    ping: severity >= 2, link_site: null, text: `${lines}\nCounted to ${counted}.`,
    credit: "Test chokepoints (made-up data). The comparison is calculated by Planeteer - MAATS.", credit_link: null,
  });
  return [
    press(P(1), "Dock workers walk out at the Port of Rotterdam", "Example Shipping Daily", 12 * MIN, ["strike", "port"],
      "news.example.com", { severity: 1, lat: 51.95, lon: 4.14, place: "Port of Rotterdam", located: "headline", ping: true }),
    press(P(2), "Container rates ease on Asia to Europe lanes", "Example Freight Wire", 45 * MIN, ["trade"], "freight.example.org"),
    press(P(3), "Tanker and bulk carrier collide in the Singapore Strait", "Example Shipping Daily", 2 * HOUR,
      ["chokepoint", "accident"], "news.example.com", { also: ["Example Freight Wire"], severity: 1, lat: 1.20, lon: 103.85,
        place: "Singapore Strait", located: "headline", ping: true }),
    press(P(4), "Air freight volumes rise ahead of the holidays", "Example Air Cargo", 3 * HOUR, ["air"], "aircargo.example.net"),
    press(P(5), TITLE_WITH_SIGNS, "Example Freight Wire", 5 * HOUR, ["oil"], "freight.example.org"),
    press(P(6), "New cranes arrive at the Port of Mombasa", "Example Shipping Daily", 6 * HOUR, ["port"], "news.example.com",
      { lat: -4.05, lon: 39.65, place: "Port of Mombasa", located: "headline" }),
    alert(A(1), "Red alert: tropical cyclone TESTONE in the South China Sea", 20 * MIN, ["weather"], 3, 18.5, 116.0,
      "South China Sea", "alerts.example.org",
      "This is made-up test data.\n\nTropical cyclone TESTONE is moving west across the South China Sea.\n\n"
      + "Ships in the area are advised to keep clear.", { symbol: "storm", storm_name: "typhoon" }),
    alert(A(2), "Earthquake of magnitude 6.4 east of Honshu", 90 * MIN, ["weather"], 2, 38.3, 142.4, null, null,
      "This is made-up test data: an earthquake of magnitude 6.4, 60 km east of Honshu."),
    alert(A(3), "Navigation warning: drifting containers west of Gibraltar", 4 * HOUR, ["accident"], 1, 36.0, -6.5, null,
      "alerts.example.org", "This is made-up test data: several containers are adrift west of Gibraltar."),
    chokepoint(C(1), "Suez Canal: 31 ships a day last week, 45 % below the same week a year ago", 2, 30.46, 32.35,
      "Suez Canal", "Last 7 days: 31 ships a day.\nThe same days a year ago: 56 ships a day."),
    chokepoint(C(2), "Panama Canal: 34 ships a day last week, about the same as a year ago", 0, 9.08, -79.68,
      "Panama Canal", "Last 7 days: 34 ships a day.\nThe same days a year ago: 35 ships a day."),
    chokepoint(C(3), "Strait of Hormuz: 12 ships a day last week, 68 % below the same week a year ago", 3, 26.57, 56.25,
      "Strait of Hormuz", "Last 7 days: 12 ships a day.\nThe same days a year ago: 38 ships a day."),
    // "Sinking ships", --source fake. (d1 stands at the fake ship SILVER TESTWAVE while Ships is on.)
    press(D(1), "Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay", "Example Shipping Daily",
      30 * MIN, ["sinking", "accident"], "news.example.com",
      { ...sinking, lat: 45.5, lon: -4.5, place: "Bay of Biscay", located: "headline", placement: "headline" }),
    press(D(2), "Tug capsizes and sinks in the Kiel Canal", "Example Freight Wire", 3 * HOUR, ["sinking", "accident"],
      "freight.example.org", { ...sinking, lat: 54.17, lon: 9.45, place: "Kiel Canal", located: "headline", placement: "headline" }),
    press(D(3), "Fishing vessel foundered off Malta, four crew rescued", "Example Shipping Daily", 8 * HOUR,
      ["sinking", "accident"], "news.example.com",
      { ...sinking, lat: 35.8, lon: 14.8, place: "Sea off Malta (approximate area)", located: "headline", placement: "area" }),
    press(D(4), "MV Testmoor Grace aground and breaking up; crew taken off", "Example Freight Wire", DAY,
      ["sinking", "accident"], "freight.example.org", { ...sinking, ping: false, placement: "list" }),
    alert(D(5), "Navigation warning: vessel reported sinking south of Crete", HOUR, ["sinking", "accident"], 2, 34.2, 24.8,
      null, "alerts.example.org", "This is made-up test data: a vessel is reported sinking south of Crete.",
      { ...sinking, placement: "source" }),
    // 4 December 2026: every topic has an item (these three have no position).
    press(P(7), "Example Lines names a new chief executive", "Example Freight Wire", 3 * DAY, ["other"], "freight.example.org"),
    // 7 December 2026: found by the names they hold ("News for an area"); no position.
    press(P(8), "Navutoka port extends its hours as cyclone season nears", "Example Shipping Daily", 26 * HOUR, ["port"],
      "news.example.com", { symbol: "port" }),
    press(P(9), "Ferry services between Fiji and Tonga cut back after engine failures", "Example Freight Wire", 30 * HOUR,
      ["accident"], "freight.example.org", { severity: 1, symbol: "collision" }),
    press(P("a"), "Truck drivers block the ring road around Brodvice", "Example Freight Wire", 36 * HOUR, ["strike"],
      "freight.example.org", { severity: 2, symbol: "strike" }),
    press(P("b"), "Rail freight through the Brodsko Uplands slowed by track works", "Example Shipping Daily", 40 * HOUR,
      ["other"], "news.example.com", { symbol: "other" }),
    // 16 December 2026: they name made-up countries for "Busiest places in the news"; no position.
    press(E(1), "Greece: ferry crews strike for a second day, island sailings cancelled", "Example Shipping Daily", 9 * HOUR,
      ["strike"], "news.example.com", { severity: 2, symbol: "strike" }),
    press(E(2), "Container volumes through Greece climb for a fifth month", "Example Freight Wire", 11 * HOUR, ["port"],
      "freight.example.org", { symbol: "port" }),
    press(E(3), "Greece and Norway sign a short-sea shipping agreement", "Example Shipping Daily", 13 * HOUR, ["trade"],
      "news.example.com", { symbol: "trade" }),
    press(E(4), "Norway asks coastal tankers to slow down in winter fjord traffic", "Example Freight Wire", 15 * HOUR, ["oil"],
      "freight.example.org", { symbol: "oil" }),
    press(E(5), "Finland sends icebreakers north as Bothnian ice thickens early", "Example Shipping Daily", 17 * HOUR,
      ["weather"], "news.example.com", { severity: 1, symbol: "weather" }),
    press(E(6), "Netherlands barge operators warn of low water on the Rhine", "Example Freight Wire", 19 * HOUR, ["weather"],
      "freight.example.org", { severity: 1, symbol: "weather" }),
    press(E(7), "South Africa reopens the coal rail line to its export terminal", "Example Shipping Daily", 21 * HOUR,
      ["other"], "news.example.com", { symbol: "other" }),
    press(E(8), "France: air cargo handlers at Paris airports call off their walkout", "Example Air Cargo", 22 * HOUR, ["air"],
      "aircargo.example.net", { severity: 1, symbol: "air" }),
    alert(A(4), "Security report: suspicious approach to a cargo ship in the Gulf of Testland", 4 * DAY, ["security"], 1,
      null, null, null, null, "This is made-up test data: a small boat approached a cargo ship.",
      { located: null, ping: false, symbol: "piracy" }),
    alert(A(5), "Notice: Testhaven anchorage closed to all traffic", 5 * DAY, ["closure"], 1, null, null, null, null,
      "This is made-up test data: the anchorage of Testhaven is closed.", { located: null, ping: false, symbol: "closure" }),
  ];
}

const rowOf = ({ text: _text, credit: _credit, credit_link: _link, ...row }) => row;
const newestFirst = (items) => [...items].sort((a, b) => b.published - a.published || (a.id < b.id ? -1 : 1));
// A sinking item is no circle: it has its own marker ("sinkings").
const pinsOf = (items) => newestFirst(items).filter((item) => item.ping && !item.sinking)
  .map((item) => [item.id, item.lat, item.lon, item.severity, item.kind, item.title.slice(0, 120)]);
const sinkingsOf = (items) => newestFirst(items).filter((item) => item.sinking && item.lat !== null)
  .map((item) => [item.id, item.lat, item.lon, item.severity, item.kind, item.title.slice(0, 120), item.placement,
    item.ship_id ?? null]);
const tagsOf = (items) => TAG_ORDER.map((tag) => [tag, TAG_LABELS[tag], items.filter((item) => item.tags.includes(tag)).length]);
/** An answer of GET /api/news for a set of items. */
const listOf = (items, rev, oil) => ({
  on: true, rev, total: items.length, items: newestFirst(items).map(rowOf), tags: tagsOf(items), oil,
});
/** A "news" message for a set of items. */
const briefOf = (items, rev, oil) => ({
  t: "news", rev, total: items.length, pins: pinsOf(items), oil, alerts: [], sinkings: sinkingsOf(items),
});

function gate() {
  let open;
  const waiting = new Promise((resolve) => { open = resolve; });
  return { waiting, open };
}

function makeStage() {
  const start = Date.now() / 1000;
  const stage = {
    /** True once the engine is seen to answer the news itself; then nothing marked STAGED is used. */
    real: false,
    /** STAGED (no engine news yet): the stand-in's own switch, items and oil price. */
    on: false,
    items: fakeItems(start),
    oil: { brent: 80.25, previous: 79.9, date: day(start - 7 * DAY), credit: "Test oil price (made-up data)", link: null },
    /** staged: a list in place of the engine's (one that changed, or one the engine never gives). */
    listInstead: null,
    /** staged: id -> a full item the engine never gives, or `{status: 404}`. */
    itemInstead: new Map(),
    /** staged: id -> a gate the answer waits behind. */
    held: new Map(),
    /** staged: what "the engine" answers to POST /api/open. */
    openStatus: 204,
    /** What the page asked for. */
    asked: { list: [], item: [], open: [], layers: [] },
    /** The last report of every ship and plane the engine sent, by id. */
    objects: new Map(),
    /** The last "news" message the engine itself sent (real engine only). */
    lastBrief: null,
    /** The counter of the last list the engine gave the page (real engine only). */
    listRev: null,
    lastStatus: null,
    socket: null,

    /** STAGED (no engine news yet): the four status entries of the contract. */
    sources() {
      return [["fake-press", "Test press"], ["fake-alerts", "Test alerts"], ["fake-chokepoints", "Test chokepoints"],
        ["fake-oil", "Test oil price"]].map(([id, label]) => ({
        id, label, kind: "news", state: stage.on ? "live" : "off", detail: "", age: stage.on ? 0 : null, enabled: true,
        count: !stage.on ? 0 : id === "fake-oil" ? 1 : stage.items.filter((item) => item.source_id === id).length,
        credit: "", link: "", credit_detail: "",
      }));
    },
    /** The engine's own status; STAGED (no engine news yet): with the stand-in's news layer and sources added. */
    status(real) {
      if (stage.real) return real;
      return { ...real, layers: { ...real.layers, news: stage.on },
        sources: [...real.sources.filter((source) => source.kind !== "news"), ...stage.sources()] };
    },
    /** The "news" message that describes the engine's news as it is. */
    brief() {
      if (stage.real) return stage.lastBrief ?? { t: "news", rev: 0, total: 0, pins: [], oil: null };
      // STAGED (no engine news yet).
      return stage.on ? briefOf(stage.items, 1, stage.oil) : { t: "news", rev: 0, total: 0, pins: [], oil: null };
    },
    send(message) {
      stage.socket?.send(JSON.stringify(message));
    },
    /** staged: makes the page see another list (and its circles), as if the engine's news had changed. */
    change(items, rev, oil = stage.oil) {
      stage.listInstead = listOf(items, rev, oil);
      stage.send(briefOf(items, rev, oil));
    },
    /** Back to what the engine really holds. */
    restore() {
      stage.listInstead = null;
      stage.itemInstead.clear();
      // A `rev` the page has not seen, so that it reads the list again; the engine's own follows by itself later.
      stage.send({ ...stage.brief(), rev: 900 + stage.asked.list.length });
    },
  };

  stage.install = async (page) => {
    await page.routeWebSocket(/\/ws$/, (socket) => {
      const server = socket.connectToServer();
      stage.socket = socket;
      let greeted = false;
      server.onMessage((text) => {
        const message = JSON.parse(text);
        if (message.t === "upd") for (const item of message.items) stage.objects.set(item[0], item);
        if (message.t === "gone") for (const id of message.ids) stage.objects.delete(id);
        if (message.t === "news") {
          stage.lastBrief = message;
          // staged: while a list stands in for the engine's, the engine's own news (sent up to five
          // seconds late) must not put its circles back; restore() hands the page what it holds.
          if (stage.listInstead) return;
        }
        if (message.t !== "status") return socket.send(text);
        stage.lastStatus = { layers: message.layers, sources: message.sources };
        socket.send(JSON.stringify({ t: "status", ...stage.status(stage.lastStatus) }));
        // STAGED (no engine news yet): the contract sends the news after the status to a window that connects.
        if (!stage.real && stage.on && !greeted) stage.send(stage.brief());
        greeted = true;
      });
      socket.onMessage((text) => server.send(text));
    });

    await page.route(/\/api\/state$/, async (route) => {
      const real = await (await route.fetch()).json();
      // This is where the file finds out whether the engine has the news yet.
      stage.real = "news" in real.layers;
      stage.lastStatus = { layers: real.layers, sources: real.sources };
      await route.fulfill({ json: { ...real, ...stage.status(real) } });
    });
    await page.route(/\/api\/layers$/, async (route) => {
      const wanted = route.request().postDataJSON();
      stage.asked.layers.push(wanted);
      if (stage.real) return route.continue();
      // STAGED (no engine news yet): the News switch stays here; the engine is only told about the rest.
      const { news, ...rest } = wanted;
      const real = await (await route.fetch({ postData: JSON.stringify(rest) })).json();
      if (news !== undefined) stage.on = news;
      await route.fulfill({ json: { ...real, news: stage.on } });
      if (stage.lastStatus) stage.send({ t: "status", ...stage.status(stage.lastStatus) });
      if (news !== undefined) stage.send(stage.brief());
    });
    await page.route(/\/api\/news(\?.*)?$/, async (route) => {
      stage.asked.list.push(new URL(route.request().url()).search);
      if (stage.listInstead) return route.fulfill({ json: stage.listInstead });
      if (stage.real) {
        const answer = await route.fetch();
        const json = await answer.json();
        stage.listRev = json.rev;
        return route.fulfill({ response: answer, json });
      }
      // STAGED (no engine news yet).
      await route.fulfill({
        json: stage.on ? listOf(stage.items, 1, stage.oil)
          : { on: false, rev: 0, total: 0, items: [], tags: tagsOf([]), oil: null },
      });
    });
    await page.route(/\/api\/news\/[^/?]+$/, async (route) => {
      const id = decodeURIComponent(route.request().url().split("/").pop());
      stage.asked.item.push(id);
      await stage.held.get(id)?.waiting;
      const instead = stage.itemInstead.get(id);
      if (instead?.status) return route.fulfill({ status: instead.status, json: { error: "staged refusal" } });
      if (instead) return route.fulfill({ json: instead });
      if (stage.real) return route.continue();
      // STAGED (no engine news yet).
      const found = stage.on ? stage.items.find((item) => item.id === id) : undefined;
      if (found) await route.fulfill({ json: found });
      else await route.fulfill({ status: 404, json: { error: "unknown news item" } });
    });
    // staged, always: nothing may open a tab in this PC's browser.
    await page.route(/\/api\/open$/, async (route) => {
      stage.asked.open.push(route.request().postDataJSON());
      if (stage.openStatus === 204) await route.fulfill({ status: 204 });
      else await route.fulfill({ status: stage.openStatus, json: { error: "staged refusal" } });
    });
    // staged, always: one made-up camera that is only a link, to see the camera form under the Details tab.
    await page.route(/\/api\/camera\/c%3Astaged%3A1$|\/api\/camera\/c:staged:1$/, (route) => route.fulfill({
      json: {
        id: STAGED_CAMERA, name: "Made-up harbour camera", mode: "link", kind: "port", lat: 1, lon: 2,
        url: "https://cameras.example.org/harbour", still_url: null, refresh_s: null, direction: null,
        source: "Stand-in cameras", credit: "Stand-in cameras", credit_link: "https://cameras.example.org/",
        licence: "made up", page: null,
      },
    }));
    // The page must never open a window by itself either.
    await page.addInitScript(() => {
      window.__openedByPage = [];
      window.open = (...what) => { window.__openedByPage.push(what); return null; };
    });
  };
  return stage;
}

const STAGED_CAMERA = "c:staged:1";

// ---------------------------------------------------------------- the tests

let port, engine, browser, page, external, errors, stage;

const save = (name, locator) => shot(page, FOLDER, name, locator);
const text = async (selector) => (await page.textContent(selector)).replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const mapOnly = () => page.locator("#map");
const tab = () => attr("#details", "data-tab");
const rowIds = () => page.$$eval("#newspanel-list .news-row", (rows) => rows.map((row) => row.dataset.news));
const tracked = () => page.evaluate(() => ({ id: window.__maats.fleet.selectedId, following: window.__maats.fleet.following }));
const spots = () => page.evaluate(() => window.__maats.news.spots());
const moving = () => page.evaluate(() => window.__maats.news.moving());
const view = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
const rectOf = (selector) => page.locator(selector).evaluate((node) => {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
});

/** Waits for something this file keeps count of, and gives up after ten seconds. */
async function until(happened, complaint) {
  const deadline = Date.now() + 10000;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, complaint);
    await sleep(50);
  }
}

const listShows = (ids) => until(async () => JSON.stringify(await rowIds()) === JSON.stringify(ids),
  `the list never showed ${ids.length} rows in the expected order`);

/**
 * Waits until the page has had every change of the engine's news so far: its
 * last "news" message and the last list it read both carry the engine's
 * counter of now. (The engine tells of a change up to five seconds late.) The
 * counter is asked for outside the page, so the page's readings stay counted
 * as they were.
 */
async function caughtUp() {
  let rev = null;
  await until(async () => {
    rev = (await (await page.request.get(`http://127.0.0.1:${port}/api/news`)).json()).rev;
    return stage.lastBrief?.rev === rev && stage.listRev === rev;
  }, `the page never had the engine's news of now (counter ${rev})`);
}

/** Chooses an item in the list and waits for the engine's answer to be on show. */
async function choose(id) {
  const asked = stage.asked.item.length;
  await page.click(`#newspanel-list .news-row[data-news="${id}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${id}"]`, { state: "visible" });
  await until(() => stage.asked.item.length > asked, "the item was never asked for");
  await page.waitForFunction(() => document.getElementById("newsitem-credit").childElementCount > 0
    || !document.getElementById("newsitem-notice").hidden);
}

async function backToList() {
  await page.click("#newsitem-back");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  assert.ok(await visible("#newspanel-list"));
}

async function pointAt(spot) {
  await page.mouse.move(spot.x - 40, spot.y - 40);
  await page.mouse.move(spot.x, spot.y, { steps: 4 });
}

/** Only this machine was asked for anything. */
function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

/** Errors of the page, less the refusals this file staged itself. */
function pageErrors() {
  return errors.filter((line) => !/\/api\/news\/|\/api\/open|Failed to load resource/.test(line));
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
  // Which items were read is kept by the engine between starts: these tests begin with none read.
  rmSync(join(TEST_HOME, "news-read.json"), { force: true });
  port = await freePort();
  engine = await startTestEngine(port);
  browser = await launchBrowser();
  stage = makeStage();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, stage.install));
  console.log(stage.real
    ? "news: answered by the ENGINE's own made-up news (--source fake)"
    : "news: answered by the STAND-IN in this file (the engine has no news layer yet)");
  // The engine's news is built: these tests are about the window WITH the real
  // engine, and must not pass quietly against the stand-in if the engine's news
  // ever goes missing. (The branches marked STAGED are kept for reading only.)
  assert.ok(stage.real, "the engine does not answer the news itself: /api/state has no \"news\" layer");
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  // The read marks this file made stay out of the shared test data folder, and so do the settings.
  rmSync(join(TEST_HOME, "news-read.json"), { force: true });
  rmSync(join(TEST_HOME, "settings.json"), { force: true });
});

test("a: News is a fifth switch, off at the start, and nothing is asked for", async () => {
  await mapSettled(page);
  const button = '#toolbar-left [data-layer="news"]';
  assert.equal(await attr(button, "aria-pressed"), "false");
  assert.equal(await text(`${button} .tool-value`), "");
  assert.equal(await attr(button, "data-keys"), "N");
  assert.equal(await attr(button, "data-tip"), "Show or hide news that affects cargo");
  assert.equal(await page.locator("#toolbar-left .tool").count(), 11);   // (Markets, Races, Hazards, Travel advice, Ports and Airports came after it)
  // (The start card names no layer and no key any more: it says the map is empty and offers four buttons.)
  assert.equal(await text("#start-words"), "Nothing is on the map yet.");
  assert.equal(await text("#start-news"), "Show news");
  // The panel is what it always was: no tabs, no handle, hidden.
  assert.ok(await hidden("#details"));
  assert.ok(await hidden("#dock-tabs"));
  assert.ok(await hidden("#dock-handle"));
  assert.equal(await tab(), "details");
  assert.deepEqual(await page.evaluate(() => [window.__maats.news.pins().length, window.__maats.news.spots().length,
    window.__maats.news.moving()]), [0, 0, 0]);
  await sleep(600);
  assert.deepEqual(stage.asked.list, [], "the news was asked for before the layer was switched on");
  assert.deepEqual(stage.asked.item, []);
  await save("a-off");
  nothingLeftThisPc();
});

test("b: the key N switches it on: the News tab opens with the list, newest first, readable at 1366 by 768", async () => {
  const pressed = Date.now();
  await page.keyboard.press("n");
  await listShows(ORDER);
  // The list is there at once: a question that overtook the switch is asked again
  // as soon as the engine's "news" message is in, not four seconds later.
  assert.ok(Date.now() - pressed < 3000, `the list took ${Date.now() - pressed} ms to show`);
  assert.deepEqual(stage.asked.layers.at(-1), { news: true });
  assert.equal(await attr('#toolbar-left [data-layer="news"]', "aria-pressed"), "true");
  assert.equal(await text('#toolbar-left [data-layer="news"] .tool-value'), TOTAL);
  assert.ok(await hidden("#start-hint"));
  // The two tabs, News in front.
  assert.ok(await visible("#dock-tabs"));
  assert.equal(await tab(), "news");
  assert.equal(await attr("#tab-news", "aria-selected"), "true");
  assert.equal(await attr("#tab-details", "aria-selected"), "false");
  assert.equal(await text("#tab-news-count"), TOTAL);
  assert.ok(await hidden("#dock-handle"));
  assert.ok(await hidden("#newspanel-empty"));
  // The list is read without options: the window filters it itself.
  assert.ok(stage.asked.list.length >= 1 && stage.asked.list.length <= 2, `the list was read ${stage.asked.list.length} times`);
  assert.ok(stage.asked.list.every((query) => query === ""));

  // Ages, on the engine's clock.
  const age = (id) => text(`.news-row[data-news="${id}"] .news-age`);
  assert.equal(await age(P(1)), "12 min");
  assert.equal(await age(A(2)), "1 h");
  assert.equal(await age(P(4)), "3 h");
  assert.equal(await age(C(1)), "2 days");

  // The oil price, with its date and whose figure it is. The made-up one has no link.
  const oil = await text("#newspanel-oil");
  assert.match(oil, /^Brent 80\.25 USD a barrel, \d{1,2} [A-Z][a-z]{2}/);
  assert.match(oil, /up 0\.35/);
  assert.match(oil, /Test oil price \(made-up data\)/);
  assert.equal(await page.locator("#newspanel-oil a").count(), 0);

  // The bottom strip: ONE light for all news sources, and the test-data badge.
  assert.equal(await page.locator('#sources li[data-source="news"]').count(), 1);
  assert.equal(await attr('#sources li[data-source="news"]', "data-state"), "live");
  assert.equal(await page.locator('#sources li[data-source^="fake-"][data-source$="press"]').count(), 0);
  assert.match(await attr('#sources li[data-source="news"]', "data-tip"), /Test press, Test alerts, Test chokepoints, Test oil price/);
  assert.ok(await visible("#credits .credit-test"));

  // Readable in the smallest window: nothing is cut off sideways, the words are of a size to read,
  // and several whole rows are in sight without scrolling.
  const facts = await page.evaluate(() => {
    const list = document.getElementById("newspanel-list");
    const box = list.getBoundingClientRect();
    const titles = [...list.querySelectorAll(".news-title")];
    return {
      sideways: list.scrollWidth - list.clientWidth,
      cut: titles.filter((title) => title.scrollWidth > title.clientWidth + 1).length,
      outside: titles.filter((title) => title.getBoundingClientRect().right > box.right + 0.5).length,
      size: parseFloat(getComputedStyle(titles[0]).fontSize),
      small: Math.min(...[...list.querySelectorAll(".news-source, .news-age")].map((part) => parseFloat(getComputedStyle(part).fontSize))),
      inSight: [...list.querySelectorAll(".news-row")].filter((row) => row.getBoundingClientRect().bottom <= box.bottom + 0.5).length,
      panel: document.getElementById("details").getBoundingClientRect().width,
    };
  });
  assert.equal(facts.sideways, 0, "the list can be pushed sideways");
  assert.equal(facts.cut, 0, "a headline is cut off");
  assert.equal(facts.outside, 0);
  assert.ok(facts.size >= 13, `headlines are written at ${facts.size} px`);
  assert.ok(facts.small >= 11, `the smallest words of a row are ${facts.small} px`);
  // (Two since stage R1: the tracking strip takes the panel's top 64 px, and the bars are 9 px taller. R3a gives
  // the news a drawer of its own.)
  assert.ok(facts.inSight >= 2, `only ${facts.inSight} whole rows are in sight`);

  // Above the newest-first list: first the sinking ships on the map (newest first, at most three),
  // then the gravest items that are on the map, the most severe first and then the newest: five in
  // all, one line each. They are not rows of the list: each stands in the list below too.
  assert.equal(await text("#newspanel-list .news-top-label"), "Most serious on the map");
  const top = await page.$$eval("#newspanel-list > li.news-top .news-top-row", (rows) => rows.map((row) => ({
    id: row.dataset.top, severity: row.dataset.severity, words: row.querySelector(".news-top-title").textContent,
    oneLine: row.getBoundingClientRect().height < 40, sign: !!row.querySelector(".news-pin"),
  })));
  assert.deepEqual(top.map((row) => row.id), [D(1), D(5), D(2), A(1), C(3)]);
  assert.deepEqual(top.map((row) => row.severity), ["2", "2", "2", "3", "3"]);
  assert.deepEqual(await page.$$eval(".news-top-row", (rows) => rows.map((row) => row.dataset.sinking)),
    ["true", "true", "true", "false", "false"]);
  assert.ok(top.every((row) => row.oneLine && row.sign && row.words.length > 10));
  assert.equal(await page.locator("#newspanel-list > li.news-top").count(), 1);
  assert.equal(await page.locator("#newspanel-list > li:first-child.news-top").count(), 1, "the block is not on top");
  assert.equal(await page.locator(".news-top .news-row").count(), 0);
  // Choosing one opens the item like a row does.
  await page.click(`.news-top-row[data-top="${C(3)}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${C(3)}"]`, { state: "visible" });
  assert.match(await text("#newsitem-title"), /^Strait of Hormuz: 12 ships a day/);
  await backToList();
  console.log(`news list at 1366 by 768: ${facts.inSight} whole rows in sight, headlines at ${facts.size} px, `
    + `panel ${Math.round(facts.panel)} px wide`);
  await save("b-list");
  await save("b-list-panel", page.locator("#details"));
  nothingLeftThisPc();
});

test("c: a press story is its headline, its publisher and its age; signs in a headline are shown as written", async () => {
  const press = await page.$$eval('#newspanel-list .news-row[data-kind="press"]', (rows) => rows.map((row) => ({
    id: row.dataset.news,
    parts: [...row.children].map((child) => child.getAttribute("class")),
    title: row.querySelector(".news-title").textContent,
    titleMarkup: row.querySelector(".news-title").childElementCount,
    source: row.querySelector(".news-source").textContent,
    age: row.querySelector(".news-age").textContent,
    tags: [...row.querySelectorAll(".news-tag")].map((tag) => tag.textContent),
    all: row.textContent,
  })));
  assert.equal(press.length, 23);
  const expected = Object.fromEntries(fakeItems(0).filter((item) => item.kind === "press").map((item) => [item.id, item]));
  for (const row of press) {
    const item = expected[row.id];
    assert.equal(row.title, item.title);
    assert.equal(row.titleMarkup, 0);
    assert.equal(row.source, item.also.length ? `${item.source}, also in ${item.also.join(", ")}` : item.source);
    assert.deepEqual(row.tags, item.tags.map((tag) => TAG_LABELS[tag]));
    // Nothing else is written in the row: headline, publisher, age, and MAATS's own topic words.
    assert.equal(row.all, row.title + row.source + row.age + row.tags.join(""), `row ${row.id} says more than it may`);
    assert.deepEqual(row.parts.filter((name) => !/news-pin/.test(name)), ["news-title", "news-facts"]);
  }
  assert.equal(press.find((row) => row.id === P(5)).title, TITLE_WITH_SIGNS);
  assert.equal(press.find((row) => row.id === P(3)).source, "Example Shipping Daily, also in Example Freight Wire");
  // The marker glyph is on exactly the rows whose item is a circle on the map.
  const marked = await page.$$eval("#newspanel-list .news-row", (rows) => rows.filter((row) => row.querySelector(".news-pin"))
    .map((row) => [row.dataset.news, row.dataset.onmap]));
  assert.deepEqual(marked.map(([id]) => id).sort(), [...ON_MAP_ROWS].sort());
  assert.ok(marked.every(([, onmap]) => onmap === "true"));
  assert.equal(await page.locator('#newspanel-list .news-row[data-onmap="false"]').count(), ORDER.length - ON_MAP_ROWS.length);
  assert.equal(await attr(`.news-row[data-news="${A(1)}"]`, "data-severity"), "3");
  // No picture, no frame and no link anywhere in the list: a row is a button.
  assert.equal(await page.locator("#newspanel-list :is(img, iframe, a, video, object)").count(), 0);
});

test("d: the list can be filtered by topics (tick boxes) and by what is on the map", async () => {
  const boxes = () => page.$$eval("#newspanel-filters input[data-tag]", (all) => all.map((box) => [box.dataset.tag, box.checked]));
  const topIds = () => page.$$eval(".news-top-row", (rows) => rows.map((row) => row.dataset.top));
  // Hormuz, read in b, reaches the page as a change up to five seconds later, and the list is read again for
  // it: that reading is the engine's doing, not the filters'.
  await caughtUp();
  const asked = stage.asked.list.length;
  // Folded away under one button until asked for; then twelve tick boxes in the fixed order, all ticked, with counts.
  assert.ok(await hidden("#newspanel-filters"));
  assert.equal(await text("#newspanel-topics-open"), "Topics: all");
  await page.click("#newspanel-topics-open");
  assert.equal(await attr("#newspanel-topics-open", "aria-expanded"), "true");
  assert.deepEqual((await boxes()).map(([tag]) => tag), TAG_ORDER);
  assert.ok((await boxes()).every(([, on]) => on));
  assert.equal(await text('#newspanel-filters label[data-tag="chokepoint"]'), "Canal or strait 4");
  // Every topic has an item in the made-up news (4 December 2026: Closure, Conflict and security and Other
  // were 0 before, which is what the owner saw in test mode). A topic with nothing in it stays, greyed, so
  // that it can be chosen before such news comes: newslogic.test.ts checks that rule.
  // (16 December 2026: "e7" of "Busiest places" is a third Other.)
  for (const [tag, words] of [["closure", "Closure 1"], ["security", "Conflict and security 1"], ["other", "Other 3"]]) {
    assert.equal(await text(`#newspanel-filters label[data-tag="${tag}"]`), words);
    assert.notEqual(await attr(`#newspanel-filters label[data-tag="${tag}"]`, "data-empty"), "true", tag);
  }

  await page.click('#newspanel-filters [data-topics="none"]');
  await listShows([]);
  assert.equal(await text("#newspanel-empty"), "Nothing matches these filters");
  assert.equal(await text("#newspanel-topics-words"), "Topics: none");
  await page.check('#newspanel-filters input[data-tag="strike"]');
  // (Since 7 December 2026 the made-up news has a second strike, "aa", for "News for an area", and since
  // 16 December 2026 a third, "e1", for "Busiest places in the news".)
  await listShows([P(1), E(1), P("a")]);
  assert.equal(await text("#newspanel-topics-words"), "Topics: 1 of 12");
  await page.check('#newspanel-filters input[data-tag="chokepoint"]');
  // Any tag ticked shows the item: P(3) is tagged chokepoint and accident.
  await listShows([P(1), P(3), E(1), P("a"), C(1), C(2), C(3)]);
  // The block of the most serious stands over what the topics let through.
  assert.deepEqual(await topIds(), [C(3), C(1)]);
  await save("d-filter-topic", page.locator("#details"));

  assert.equal(await attr("#newspanel-onmap", "aria-pressed"), "false");
  await page.click("#newspanel-onmap");
  assert.equal(await attr("#newspanel-onmap", "aria-pressed"), "true");
  await listShows([P(1), P(3), C(1), C(3)]);
  assert.equal(await page.locator("#newspanel-list .news-top").count(), 0);
  await page.uncheck('#newspanel-filters input[data-tag="strike"]');
  await page.uncheck('#newspanel-filters input[data-tag="chokepoint"]');
  await page.check('#newspanel-filters input[data-tag="trade"]');
  await listShows([]);
  assert.ok(await hidden("#newspanel-list"));
  assert.equal(await text("#newspanel-empty"), "Nothing matches these filters");
  await save("d-filter-nothing", page.locator("#details"));

  await page.click('#newspanel-filters [data-topics="all"]');
  await listShows(ORDER.filter((id) => ON_MAP_ROWS.includes(id)));
  assert.equal(await text("#newspanel-topics-words"), "Topics: all");
  await page.click("#newspanel-onmap");
  await listShows(ORDER);
  await page.click("#newspanel-topics-open");
  assert.ok(await hidden("#newspanel-filters"));
  // Filtering asks nobody for the list.
  assert.equal(stage.asked.list.length, asked, "the filters asked for the list");
});

test("e: every disruption with a position is a circle on the map; hover names it, a click opens it", async () => {
  assert.deepEqual((await page.evaluate(() => window.__maats.news.pins().map((pin) => pin[0]))).sort(), [...ON_MAP].sort());
  const drawn = await spots();
  assert.deepEqual(drawn.map((spot) => spot.id).sort(), [...ON_MAP].sort());
  // Most severe first, then newest.
  assert.deepEqual(drawn.map((spot) => spot.severity), [3, 3, 2, 2, 1, 1, 1]);
  // Hormuz was opened and closed in b: it is read and has stopped pulsing; the six others move.
  assert.deepEqual(drawn.filter((spot) => spot.read).map((spot) => spot.id), [C(3)]);
  assert.equal(await moving(), 6);

  // The rings move: the map does not look the same from one moment to the next.
  const first = await save("e-circles", mapOnly());
  await sleep(700);
  const later = await save("e-circles-later", mapOnly());
  assert.ok((await pictureFacts(page, first, later)).changed > 0, "nothing on the map moved: the rings stand still");

  const suez = drawn.find((spot) => spot.id === C(1));
  const map = await rectOf("#map");
  assert.ok(suez.x > map.left && suez.x < map.right && suez.y > map.top && suez.y < map.bottom);
  await pointAt(suez);
  await page.waitForSelector("#hover-card", { state: "visible" });
  assert.match(await attr("#hover-card", "class"), /is-news/);
  assert.equal(await text("#hover-card .card-name"), "Suez Canal: 31 ships a day last week, 45 % below the same week a year ago");
  // ("News symbols": what happened comes first.)
  assert.equal(await text("#hover-card .card-kind"), "Canal or strait. Ship traffic count, warning");
  assert.equal(await text("#hover-card .card-foot"), "Click to read");
  const cursor = await page.evaluate(() => window.__maats.map.getCanvas().style.cursor);
  assert.equal(cursor, "pointer");
  await save("e-hover");

  const asked = stage.asked.item.length;
  await page.mouse.click(suez.x, suez.y);
  await page.waitForSelector(`#newspanel-item[data-news="${C(1)}"]`, { state: "visible" });
  await page.waitForFunction(() => !document.getElementById("newsitem-text").hidden);
  assert.equal(await tab(), "news");
  assert.equal(await attr("#newspanel-item", "data-kind"), "chokepoint");
  assert.ok(await hidden("#newspanel-listview"));
  assert.equal(await text("#newsitem-title"), "Suez Canal: 31 ships a day last week, 45 % below the same week a year ago");
  assert.match(await text("#newsitem-meta"), /Test chokepoints.*2 days.*Canal or strait/);
  assert.match(await text("#newsitem-place"), /^Position of the Suez Canal/);
  // MAATS's own sentences about the counts, the date of the data, the credit.
  const words = await page.textContent("#newsitem-text");
  assert.match(words, /Counted to \d{4}-\d{2}-\d{2}\./);
  assert.ok(words.split("\n").length >= 3, "the lines of the text are not kept apart");
  assert.equal(await page.locator("#newsitem-text").evaluate((node) => getComputedStyle(node).whiteSpace), "pre-wrap");
  assert.match(await text("#newsitem-credit"),
    /Test chokepoints \(made-up data\)\. The comparison is calculated by Planeteer - MAATS\..*Data to \d{1,2} [A-Z][a-z]{2} \d{4}/);
  assert.equal(await page.locator("#newsitem-credit a").count(), 0);
  // Nothing to open, and no line about articles: this is not a press story.
  assert.ok(await hidden("#newsitem-open"));
  assert.ok(await hidden("#newsitem-note"));
  assert.deepEqual(stage.asked.item.slice(asked), [C(1)], "the item is read once, when it is chosen");
  // A click on a circle tracks nothing.
  assert.equal((await tracked()).id, null);
  await page.mouse.move(suez.x + 120, suez.y + 90);
  await page.waitForSelector("#hover-card", { state: "hidden" });
  await save("e-item-chokepoint");

  // The same circle again: nothing is asked a second time.
  await page.mouse.click(suez.x, suez.y);
  await sleep(300);
  assert.deepEqual(stage.asked.item.slice(asked), [C(1)]);
  // Esc leads back to the list.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  assert.ok(await visible("#newspanel-list"));
  assert.equal(await tab(), "news");
  nothingLeftThisPc();
});

test("f: a press item shows the headline, the publisher, the age and one button; the engine opens the article", async () => {
  await choose(P(1));
  assert.equal(await attr("#newspanel-item", "data-kind"), "press");
  assert.equal(await text("#newsitem-title"), "Dock workers walk out at the Port of Rotterdam");
  assert.match(await text("#newsitem-meta"), /^Example Shipping Daily ?1[2-4] min ?Strike ?Port$/);
  assert.match(await text("#newsitem-place"), /^Place named in the headline: Port of Rotterdam/);
  // No text of the article, in any form.
  assert.ok(await hidden("#newsitem-text"));
  assert.equal(await page.textContent("#newsitem-text"), "");
  // One button, which names the site, and one quiet line.
  assert.ok(await visible("#newsitem-open"));
  assert.equal(await text("#newsitem-open"), "Open at news.example.com");
  assert.equal(await text("#newsitem-note"), "The article opens in your browser. Planeteer - MAATS shows only the headline.");
  // The credit is the publisher, as a link to its home page that opens outside the window.
  const credit = page.locator("#newsitem-credit a");
  assert.equal(await credit.count(), 1);
  assert.equal(await credit.textContent(), "Example Shipping Daily");
  assert.equal(await credit.getAttribute("href"), "https://news.example.com/");
  assert.equal(await credit.getAttribute("target"), "_blank");
  assert.match(await credit.getAttribute("rel"), /noopener/);
  // Everything written in the item view is one of: kind, headline, publisher, age, topics, place, button, note, credit.
  const all = await text("#newsitem-body");
  const rest = ["Strike. Press headline, notice", "Dock workers walk out at the Port of Rotterdam", "Example Shipping Daily",
    "Strike", "Port", "Place named in the headline: Port of Rotterdam", "Show on map", "Open at news.example.com",
    "The article opens in your browser. Planeteer - MAATS shows only the headline.", "Example Shipping Daily"]
    .reduce((left, part) => left.replace(part, ""), all).replace(/\d+ min|\d+\.\d+° [NSEW],?/g, "").trim();
  assert.equal(rest, "", `the press item says more than it may: "${rest}"`);
  // No address of the article is anywhere in the page.
  assert.equal(await page.locator('#newspanel a[href*="news.example.com/"]:not([href="https://news.example.com/"])').count(), 0);
  await save("f-item-press");
  await save("f-item-press-panel", page.locator("#details"));

  // The button: only the id is sent, and the window itself goes nowhere.
  const address = page.url();
  await page.click("#newsitem-open");
  await until(() => stage.asked.open.length === 1, "the engine was never asked to open the page");
  assert.deepEqual(stage.asked.open, [{ news: P(1) }]);
  await page.waitForFunction(() => document.getElementById("newsitem-notice").textContent === "Opened in your browser.");
  assert.equal(page.url(), address);
  assert.deepEqual(await page.evaluate(() => window.__openedByPage), []);
  await save("f-opened", page.locator("#details"));
  // staged: the engine could not start the browser; and the item is gone.
  stage.openStatus = 500;
  await page.click("#newsitem-open");
  await page.waitForFunction(() => document.getElementById("newsitem-notice").textContent === "The browser could not be opened.");
  stage.openStatus = 404;
  await page.click("#newsitem-open");
  await page.waitForFunction(() => document.getElementById("newsitem-notice").textContent === "This item is no longer in the news.");
  stage.openStatus = 204;
  assert.deepEqual(stage.asked.open, [{ news: P(1) }, { news: P(1) }, { news: P(1) }]);

  // The story two feeds carried.
  await backToList();
  await choose(P(3));
  assert.match(await text("#newsitem-meta"), /^Example Shipping Daily, also in Example Freight Wire/);
  // A headline with a place but no disruption: its place is said, and that it has no circle.
  await backToList();
  await choose(P(6));
  assert.match(await text("#newsitem-place"), /^Place named in the headline: Port of Mombasa.*No circle on the map/);
  // A headline without a place.
  await backToList();
  await choose(P(5));
  assert.equal(await text("#newsitem-title"), TITLE_WITH_SIGNS);
  assert.ok(await hidden("#newsitem-place"));
  assert.equal(await text("#newsitem-open"), "Open at freight.example.org");
  await backToList();
});

test("g: an official alert is shown in full, with its credit; one without a page has no button", async () => {
  await choose(A(1));
  assert.equal(await attr("#newspanel-item", "data-kind"), "alert");
  assert.equal(await text("#newsitem-kind"), "Typhoon. Official alert, severe");
  assert.equal(await text("#newsitem-title"), "Red alert: tropical cyclone TESTONE in the South China Sea");
  assert.match(await text("#newsitem-place"), /^Position given by Test alerts: South China Sea/);
  const words = await page.textContent("#newsitem-text");
  assert.ok(await visible("#newsitem-text"));
  assert.ok(words.startsWith("This is made-up test data."));
  assert.equal(words.split("\n\n").length, 3, "the three paragraphs are not kept apart");
  assert.equal(await text("#newsitem-credit"), "Test alerts (made-up data)");
  assert.equal(await text("#newsitem-open"), "Open at alerts.example.org");
  assert.ok(await hidden("#newsitem-note"), "the line about articles belongs to press stories only");
  await save("g-item-alert");
  await save("g-item-alert-panel", page.locator("#details"));
  await backToList();
  // After "back" the keyboard stands on the row it came from.
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.news), A(1));

  await choose(A(2));
  assert.match(await text("#newsitem-place"), /^Position given by Test alerts ?38\.3000° N, 142\.4000° E$/);
  assert.ok(await hidden("#newsitem-open"), "an item without a page must not have a button");
  await backToList();
});

test("h: choosing an item in the list eases the map to its circle when that is out of view, and never zooms", async () => {
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await mapSettled(page);
  const before = await view();
  // Honshu is beyond the right edge of the map at this zoom.
  const honshu = (await spots()).find((spot) => spot.id === A(2));
  assert.ok(honshu.x > (await rectOf("#map")).right, "the circle to ease to is already in view");
  await choose(A(2));
  await page.waitForFunction(() => Math.abs(window.__maats.map.getCenter().lng - 142.4) < 0.01 && !window.__maats.map.isMoving());
  const eased = await view();
  assert.ok(Math.abs(eased.lat - 38.3) < 0.01);
  assert.equal(eased.zoom, before.zoom, "the zoom changed");
  await mapSettled(page);
  await save("h-eased-to-item");
  await backToList();

  // An item whose circle is in view moves nothing; neither does one without a circle.
  for (const id of [A(1), P(2)]) {
    await choose(id);
    await sleep(500);
    assert.deepEqual(await view(), eased, `choosing ${id} moved the map`);
    await backToList();
  }
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await mapSettled(page);
});

test("i: with reduced motion no ring moves: every unread circle has one still ring", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await moving(), 0);
  assert.equal((await spots()).length, 7);
  await sleep(300);
  const first = await save("i-reduced-motion", mapOnly());
  await sleep(700);
  const later = await page.locator("#map").screenshot();
  assert.equal((await pictureFacts(page, first, later)).changed, 0, "something on the map still moves");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Only the circles not yet read move (most were opened and closed above).
  const unread = (await spots()).filter((spot) => !spot.read).length;
  assert.ok(unread >= 1 && unread < 7, `${unread} unread circles`);
  assert.equal(await moving(), unread);
  // (On a light ground the dots keep their dark rim and the rings are drawn deeper: the test data folder has no
  // picture map, so that is checked in newsicons.test.mjs and newsmap.test.mjs.)
});

test("j: the tabs never take a tracked ship away: Details and News side by side", async () => {
  await page.keyboard.press("s");
  await until(() => [...stage.objects.values()].filter((item) => item[1] === 0).length > 100, "no ships arrived");
  const id = await findLoneObject(page, stage.objects, 0, 9);
  await sleep(300);
  const at = await whereOnScreen(page, stage.objects, id);
  assert.equal(await tab(), "news", "the News tab should be in front before the ship is clicked");

  // Rule 1: clicking a ship brings up Details, as before, and tracks it.
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => document.querySelectorAll("#details-fields dt").length > 0);
  assert.equal(await tab(), "details");
  assert.equal(await attr("#tab-details", "aria-selected"), "true");
  assert.deepEqual(await tracked(), { id, following: true });
  assert.ok(await visible("#details-title"));
  assert.ok(await visible("#dock-tabs"));
  assert.ok(await hidden("#newspanel"));
  const name = await text("#details-title");
  assert.ok(name.length > 0);
  await save("j-details-in-front");

  // The News tab: the ship stays tracked and followed, its panel waits under Details.
  await page.click("#tab-news");
  assert.equal(await tab(), "news");
  assert.ok(await visible("#newspanel-list"));
  assert.ok(await hidden("#details-title"));
  assert.deepEqual(await tracked(), { id, following: true });

  // Rule 2: choosing a news item whose circle is far away does not take the map from the ship.
  const zoom = (await view()).zoom;
  await choose(A(2));
  await sleep(1300);
  assert.deepEqual(await tracked(), { id, following: true });
  const apart = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const ship = map.project(fleet.positionOf(id)), middle = map.project(map.getCenter());
    return Math.hypot(ship.x - middle.x, ship.y - middle.y);
  }, id);
  assert.ok(apart < 40, `the map left the ship it follows: ${apart.toFixed(0)} px`);
  assert.equal((await view()).zoom, zoom);
  await save("j-news-in-front-while-tracking");

  // Rule 3: a "news" message changes neither the tab nor the item on show.
  stage.send({ ...stage.brief(), rev: 71 });
  await sleep(500);
  assert.equal(await tab(), "news");
  assert.equal(await attr("#newspanel-item", "data-news"), A(2));
  assert.ok(await visible("#newspanel-item"));
  assert.deepEqual(await tracked(), { id, following: true });

  // Rule 5: Esc on the News tab goes back a step at a time and never stops the tracking.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#newspanel-item", { state: "hidden" });
  assert.equal(await tab(), "news");
  assert.deepEqual(await tracked(), { id, following: true });
  await page.keyboard.press("Escape");
  assert.equal(await tab(), "details");
  assert.ok(await visible("#details"));
  assert.equal(await text("#details-title"), name);
  assert.deepEqual(await tracked(), { id, following: true });
  // Now Details is in front and Esc does what it always did.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.equal((await tracked()).id, null);

  // The panel is put away: the handle at the edge of the map brings the news back.
  assert.ok(await visible("#dock-handle"));
  assert.equal(await text("#dock-handle"), `News ${TOTAL}`);
  await save("j-handle");
  await page.click("#dock-handle");
  assert.ok(await visible("#details"));
  assert.equal(await tab(), "news");
  assert.ok(await hidden("#dock-handle"));

  // The same ship again while the News tab is in front: Details comes up (rule 1).
  const again = await whereOnScreen(page, stage.objects, id);
  await page.mouse.click(again.x, again.y);
  await page.waitForFunction((name) => document.getElementById("details-title").textContent === name, name);
  assert.equal(await tab(), "details");
  assert.deepEqual(await tracked(), { id, following: true });
  // A news circle chosen on the map (rule 2): News in front, the ship still tracked.
  await page.evaluate((item) => window.__maats.bus.emit("news:select", { id: item, from: "map" }), C(3));
  await page.waitForSelector(`#newspanel-item[data-news="${C(3)}"]`, { state: "visible" });
  assert.equal(await tab(), "news");
  assert.deepEqual(await tracked(), { id, following: true });
  // A click on the tracked ship once more while its panel is hidden behind News: Details again.
  const third = await whereOnScreen(page, stage.objects, id);
  await page.mouse.click(third.x, third.y);
  await until(async () => (await tab()) === "details", "a click on the tracked ship did not bring Details up");
  // Another ship clicked while Details is in front and the news side is open: Details stays in
  // front (it once went to News: the panel emptied itself for a moment between the two ships).
  // (The camera lets go of the first ship first, or it would pull the map back to it.)
  await page.evaluate(() => window.__maats.fleet.letGo());
  const other = await findLoneObject(page, stage.objects, 0, 9, (item) => item[0] !== id);
  const otherAt = await whereOnScreen(page, stage.objects, other);
  await page.mouse.click(otherAt.x, otherAt.y);
  await until(async () => (await tracked()).id === other, "the second ship was not tracked");
  await sleep(300);
  assert.equal(await tab(), "details");
  assert.ok(await visible("#details-title"));
  // Back to the first ship for what follows.
  await page.evaluate((ship) => window.__maats.bus.emit("fleet:select", { id: ship }), id);
  await page.waitForFunction((name) => document.getElementById("details-title").textContent === name, name);
  assert.equal(await tab(), "details");

  // "Stop tracking" with the news side open: the News tab comes to the front, the panel stays.
  await page.click("#details-stop");
  assert.equal((await tracked()).id, null);
  assert.ok(await visible("#details"));
  assert.equal(await tab(), "news");
  await page.keyboard.press("Escape");   // from the item to the list
  await page.waitForSelector("#newspanel-item", { state: "hidden" });

  // The Details tab with nothing on it says so.
  await page.click("#tab-details");
  assert.equal(await tab(), "details");
  assert.equal(await text("#details-empty"), "Nothing is selected. Click a ship, a plane or a camera on the map.");
  assert.ok(await hidden("#details-title"));
  assert.ok(await hidden("#camera-title"));
  await save("j-details-empty", page.locator("#details"));
  await page.click("#tab-news");

  // A camera (staged: one made-up camera) comes up under Details like a ship does.
  await page.evaluate((camera) => window.__maats.bus.emit("camera:select", { id: camera }), STAGED_CAMERA);
  await page.waitForFunction(() => document.getElementById("camera-title").textContent === "Made-up harbour camera");
  assert.equal(await tab(), "details");
  assert.equal(await attr("#details", "data-form"), "camera");
  assert.ok(await visible("#camera-title"));
  await page.click("#tab-news");
  assert.ok(await hidden("#camera-title"));
  await page.keyboard.press("Escape");   // closes the news side, not the camera
  assert.equal(await tab(), "details");
  assert.ok(await visible("#camera-title"));
  assert.deepEqual(await page.evaluate(() => window.__maats.bus.latest("camera:select")), { id: STAGED_CAMERA });
  await page.keyboard.press("Escape");   // now the camera
  await page.waitForSelector("#details", { state: "hidden" });
  assert.ok(await visible("#dock-handle"));
  nothingLeftThisPc();
});

test("k: the cost in frames: thirty circles over the fake ships and planes", async () => {
  await page.keyboard.press("p");
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  await until(() => page.evaluate(() => window.__maats.fleet.size().planes > 100), "no planes arrived");
  // staged: thirty circles in view at once, five rows of six, a third of each severity. Close enough
  // together to be in view at zoom 4, where the budget (40) lets every one of them show ("News on the map").
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [-37.5, 47], zoom: 4 }));
  const thirty = [];
  for (let row = 0; row < 5; row++) {
    for (let column = 0; column < 6; column++) {
      const n = row * 6 + column;
      thirty.push({
        ...stage.items.find((item) => item.id === A(1)), id: `n:fake-alerts:0000000001${n.toString(16).padStart(2, "0")}`,
        title: `Made-up alert number ${n + 1}`, lat: 52 - row * 2.5, lon: -45 + column * 3, severity: 1 + (n % 3),
        published: Date.now() / 1000 - n * 60, place: null,
      });
    }
  }
  stage.change(thirty, 80);
  await until(async () => (await spots()).length === 30, "the thirty circles are not on the map");
  await mapSettled(page);
  const map = await rectOf("#map");
  const drawn = await spots();
  assert.ok(drawn.every((spot) => spot.x > map.left && spot.x < map.right && spot.y > map.top && spot.y < map.bottom),
    "not all thirty circles are in view");
  // At most twenty rings move at once; the others keep their dot.
  assert.equal(await moving(), 20);
  assert.equal(await text("#dock-handle"), "News 30");
  const size = await page.evaluate(() => window.__maats.fleet.size());

  const withNews = await frameTimes(page, 5);
  await save("k-thirty-circles");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await moving(), 0);
  const still = await frameTimes(page, 5);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // The same picture without the news: the circles are taken away, the ships and planes stay.
  stage.change([], 81);
  await until(async () => (await spots()).length === 0, "the circles did not go");
  const without = await frameTimes(page, 5);
  const line = (name, f) => `${name}: median ${f.median.toFixed(1)} ms, 99th percentile ${f.p99.toFixed(1)} ms, `
    + `worst ${f.worst.toFixed(1)} ms over ${f.frames} frames`;
  console.log(`frames at zoom 4 with ${size.ships} ships and ${size.planes} planes, 1366 by 768:`);
  console.log(line("  without news circles", without));
  console.log(line("  with 30 circles, 20 rings moving", withNews));
  console.log(line("  with 30 circles, reduced motion", still));
  assert.ok(withNews.median <= 20, `with the circles the median frame took ${withNews.median.toFixed(1)} ms`);
  assert.ok(withNews.median <= without.median + 3,
    `the circles cost frames: ${withNews.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  assert.ok(withNews.p99 <= without.p99 + 12,
    `the circles make frames stumble: 99th percentile ${withNews.p99.toFixed(1)} ms against ${without.p99.toFixed(1)} ms`);
  await page.evaluate((start) => window.__maats.map.jumpTo(start), START);
  stage.restore();
  await until(async () => (await spots()).length === 7, "the engine's own circles did not come back");
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await until(() => page.evaluate(() => window.__maats.fleet.size().ships + window.__maats.fleet.size().planes === 0),
    "the ships and planes did not go");
});

test("l: a changed list is read again only when the News tab needs it; an item that is gone says so", async () => {
  await page.click("#dock-handle");
  await listShows(ORDER);
  const base = stage.real ? null : stage.items;
  // staged: the list changes. One story leaves, a new one arrives on top.
  const items = (base ?? fakeItems(Date.now() / 1000)).filter((item) => item.id !== P(2));
  const fresh = { ...items.find((item) => item.id === P(4)), id: "n:fake-press:0000000000f1",
    title: "Made-up story that has just arrived", published: Date.now() / 1000 - 30 };
  let asked = stage.asked.list.length;
  stage.change([fresh, ...items], 90);
  await listShows([fresh.id, ...ORDER.filter((id) => id !== P(2))]);
  assert.equal(stage.asked.list.length, asked + 1, "one change, one reading of the list");
  assert.equal(await tab(), "news");
  assert.equal(await text("#tab-news-count"), TOTAL);
  assert.equal(await text(`.news-row[data-news="${fresh.id}"] .news-age`), "now");

  // An item is open when it leaves the news: the view stays, readable, and says so.
  await choose(P(4));
  asked = stage.asked.list.length;
  stage.change([fresh, ...items.filter((item) => item.id !== P(4))], 91);
  await page.waitForFunction(() => document.getElementById("newsitem-notice").textContent === "This item is no longer in the news.");
  assert.ok(await visible("#newspanel-item"));
  assert.equal(await attr("#newspanel-item", "data-news"), P(4));
  assert.equal(await text("#newsitem-title"), "Air freight volumes rise ahead of the holidays");
  assert.equal(await tab(), "news");
  assert.equal(stage.asked.list.length, asked + 1);
  await save("l-item-gone", page.locator("#details"));
  await backToList();
  await listShows([fresh.id, ...ORDER.filter((id) => id !== P(2) && id !== P(4))]);

  // staged: an item the engine no longer knows when it is chosen (404).
  stage.itemInstead.set(A(3), { status: 404 });
  await page.click(`#newspanel-list .news-row[data-news="${A(3)}"]`);
  await page.waitForFunction(() => document.getElementById("newsitem-notice").textContent === "This item is no longer in the news.");
  // What the row said is still there to read.
  assert.equal(await text("#newsitem-title"), "Navigation warning: drifting containers west of Gibraltar");
  assert.ok(await hidden("#newsitem-text"));
  stage.itemInstead.clear();
  await backToList();

  // With Details in front a change is not read at all, until the News tab is.
  await page.click("#tab-details");
  asked = stage.asked.list.length;
  stage.change(items, 92);
  await sleep(700);
  assert.equal(stage.asked.list.length, asked, "the list was read while the News tab was not in front");
  assert.equal(await tab(), "details");
  assert.equal(await text("#tab-news-count"), String(ORDER.length - 1));
  await page.click("#tab-news");
  await listShows(ORDER.filter((id) => id !== P(2)));
  assert.equal(stage.asked.list.length, asked + 1);

  // With the panel put away a change opens nothing and asks nothing; the handle shows the count.
  await page.click("#newspanel-close");
  assert.ok(await hidden("#details"));
  asked = stage.asked.list.length;
  stage.change([fresh, ...items], 93);
  await page.waitForFunction((total) => document.getElementById("dock-handle-count").textContent === total, TOTAL);
  await sleep(500);
  assert.ok(await hidden("#details"), "a news message opened the panel");
  assert.equal(stage.asked.list.length, asked);

  // No oil price (staged: the engine found none usable): the line is not there at all.
  await page.click("#dock-handle");
  stage.change(items, 94, null);
  await page.waitForSelector("#newspanel-oil", { state: "hidden" });
  // An oil price whose source has a page: the credit is a link that opens outside the window.
  stage.change(items, 95, { brent: 81.1, previous: 82, date: "2026-11-20", credit: "An official price office",
    link: "https://prices.example.org/brent" });
  await page.waitForSelector("#newspanel-oil a");
  assert.match(await text("#newspanel-oil"), /^Brent 81\.10 USD a barrel, 20 Nov ?down 0\.90 ?An official price office$/);
  assert.equal(await attr("#newspanel-oil a", "href"), "https://prices.example.org/brent");
  assert.equal(await attr("#newspanel-oil a", "target"), "_blank");
  await save("l-oil-with-link", page.locator("#details"));

  stage.restore();
  await listShows(ORDER);
  await page.waitForFunction(() => document.querySelectorAll("#newspanel-oil a").length === 0);
});

test("m: what a feed might send is never trusted: markup stays words, no article text, only https links", async () => {
  const base = fakeItems(Date.now() / 1000);
  const marked = '<img src=x onerror="window.__hacked=1"><b>Bold</b> claims in a made-up headline';
  // staged: answers the engine never gives.
  const hostilePress = { ...base[1], id: "n:fake-press:0000000000e1", title: marked, published: Date.now() / 1000 - 5,
    source: '<i>Example</i> "Wire"', link_site: "evil.example.com/path?x=<script>" };
  const nowhere = { lat: null, lon: null, place: null, located: null, ping: false, severity: 0 };
  const hostileAlert = { ...base[8], ...nowhere, id: "n:fake-alerts:0000000000e2", published: Date.now() / 1000 - 6,
    title: "Made-up alert with an unsafe credit", credit: "<u>Unsafe</u> alerts", credit_link: "javascript:alert(1)",
    text: '<script>window.__hacked=2</script>First line.\n<a href="https://evil.example.com/">a link in the text</a>' };
  const httpAlert = { ...base[8], ...nowhere, id: "n:fake-alerts:0000000000e3", published: Date.now() / 1000 - 7,
    title: "Made-up alert whose credit is not a secure page", credit_link: "http://alerts.example.org/" };
  const near = { ...base[8], id: "n:fake-alerts:0000000000e4", published: Date.now() / 1000 - 8, lat: 36.01, lon: -6.49,
    severity: 3, title: "Made-up second alert on the same spot" };
  stage.itemInstead.set(hostilePress.id, { ...hostilePress, text: "THE WHOLE ARTICLE, WHICH MUST NOT BE SHOWN",
    credit: "Example Wire", credit_link: "https://freight.example.org/" });
  stage.itemInstead.set(hostileAlert.id, hostileAlert);
  stage.itemInstead.set(httpAlert.id, httpAlert);
  stage.change([hostilePress, hostileAlert, httpAlert, near, ...base], 96);
  await until(async () => (await rowIds()).length === ORDER.length + 4, "the staged list did not arrive");

  // The headline is shown as it was written, signs and all, and makes no element.
  assert.equal(await page.textContent(`.news-row[data-news="${hostilePress.id}"] .news-title`), marked);
  assert.equal(await page.textContent(`.news-row[data-news="${hostilePress.id}"] .news-source`), '<i>Example</i> "Wire"');
  assert.equal(await page.locator("#newspanel :is(img, script, iframe, b, i, u)").count(), 0);
  await save("m-markup-in-a-headline", page.locator("#details"));

  // A press item that arrives with an article's text: the text is dropped.
  await choose(hostilePress.id);
  assert.equal(await page.textContent("#newsitem-title"), marked);
  assert.ok(await hidden("#newsitem-text"));
  assert.ok(!(await page.textContent("#newspanel")).includes("WHOLE ARTICLE"));
  // A site that is not a plain host name: no button at all.
  assert.ok(await hidden("#newsitem-open"));
  await backToList();

  // An alert whose text holds markup: shown as words. Its credit's address is not https: no link.
  await choose(hostileAlert.id);
  assert.equal(await page.textContent("#newsitem-text"), hostileAlert.text);
  assert.equal(await page.locator("#newsitem-body :is(script, a, u)").count(), 0);
  assert.equal(await text("#newsitem-credit"), "<u>Unsafe</u> alerts");
  await backToList();
  await choose(httpAlert.id);
  assert.equal(await page.locator("#newsitem-credit a").count(), 0);
  assert.equal(await text("#newsitem-credit"), "Test alerts (made-up data)");
  await backToList();
  assert.equal(await page.evaluate(() => window.__hacked), undefined);

  // Two items on one spot are one circle, in the colour of the worse; the card says there are more.
  await page.click("#newspanel-close");
  // The map grows into the panel's place: wait until the circles stand still on the page,
  // or the pointer is sent to where the circle was (and a card that did appear is taken
  // away again when the map moves under the resting pointer).
  let stood = "";
  await until(async () => {
    const now = JSON.stringify((await spots()).map((spot) => [Math.round(spot.x), Math.round(spot.y)]));
    const still = now === stood;
    stood = now;
    if (!still) await sleep(150);
    return still;
  }, "the map never came to rest after the panel closed");
  await sleep(150);
  const drawn = await spots();
  const shared = drawn.find((spot) => spot.ids.length === 2);
  assert.ok(shared, "the two alerts west of Gibraltar are drawn apart");
  assert.deepEqual(shared.ids, [near.id, A(3)]);
  assert.equal(shared.severity, 3);
  await pointAt(shared);
  await page.waitForSelector("#hover-card", { state: "visible" });
  assert.equal(await text("#hover-card .card-name"), "Made-up second alert on the same spot");
  assert.equal(await text("#hover-card .card-foot"), "and 1 more here. Click to read");
  await save("m-two-on-one-spot");
  // A click chooses the most severe, and the item names the other one of the circle:
  // the card promised "1 more here", and here it is.
  await page.mouse.click(shared.x, shared.y);
  await page.waitForSelector(`#newspanel-item[data-news="${near.id}"]`, { state: "visible" });
  await page.mouse.move(shared.x + 150, shared.y + 150);
  await page.waitForSelector("#newsitem-also", { state: "visible" });
  assert.equal(await text("#newsitem-also .section-label"), "Also at this spot on the map");
  assert.deepEqual(await page.$$eval("#newsitem-also-list .news-mate", (mates) => mates.map((mate) => [
    mate.dataset.mate, mate.textContent.trim()])),
    [[A(3), "Navigation warning: drifting containers west of Gibraltar"]]);
  assert.equal(await page.locator("#newsitem-also :is(a, img, script)").count(), 0);
  // The companion's glyph has the colour of ITS severity (a yellow notice), not of the severe item on show.
  const colours = await page.evaluate(() => [
    getComputedStyle(document.querySelector("#newsitem-also .news-mate .news-pin")).color,
    getComputedStyle(document.querySelector("#newsitem-kind .news-pin")).color]);
  assert.equal(colours[0], "rgb(255, 221, 87)");
  assert.notEqual(colours[0], colours[1]);
  await save("m-also-at-this-spot", page.locator("#details"));
  // Choosing it shows that item, which names the first in turn; the map and the tracking are left alone.
  const before = await view();
  await page.click(`#newsitem-also-list .news-mate[data-mate="${A(3)}"]`);
  await page.waitForSelector(`#newspanel-item[data-news="${A(3)}"]`, { state: "visible" });
  assert.equal(await text("#newsitem-title"), "Navigation warning: drifting containers west of Gibraltar");
  assert.deepEqual(await page.$$eval("#newsitem-also-list .news-mate", (mates) => mates.map((mate) => mate.dataset.mate)),
    [near.id]);
  assert.deepEqual(await view(), before);
  assert.equal((await tracked()).id, null);
  // An item alone on its spot names nobody.
  await backToList();
  await choose(A(1));
  assert.ok(await hidden("#newsitem-also"));

  stage.restore();
  await page.keyboard.press("Escape");
  await listShows(ORDER);
  nothingLeftThisPc();
});

test("n: switching it off takes the tabs, the handle and the circles away, and everything stops", async () => {
  await choose(A(1));
  await page.keyboard.press("n");
  await page.waitForSelector("#details", { state: "hidden" });
  assert.deepEqual(stage.asked.layers.at(-1), { news: false });
  assert.equal(await attr('#toolbar-left [data-layer="news"]', "aria-pressed"), "false");
  assert.equal(await text('#toolbar-left [data-layer="news"] .tool-value'), "");
  assert.ok(await hidden("#dock-tabs"));
  assert.ok(await hidden("#dock-handle"));
  assert.equal(await tab(), "details");
  assert.deepEqual(await page.evaluate(() => [window.__maats.news.pins().length, window.__maats.news.spots().length,
    window.__maats.news.moving()]), [0, 0, 0]);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("news:select")), null);
  assert.equal(await attr('#sources li[data-source="news"]', "data-state"), "off");
  assert.ok(await visible("#start-hint"));
  assert.equal(await page.locator("#newspanel-list .news-row").count(), 0, "the news is still held in the page");
  const asked = [stage.asked.list.length, stage.asked.item.length];
  await sleep(1500);
  assert.deepEqual([stage.asked.list.length, stage.asked.item.length], asked, "the news was asked for with the layer off");
  // A message that is still on its way must not bring the circles back.
  stage.send(briefOf(fakeItems(Date.now() / 1000), 99, null));
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.news.spots().length), 0);
  assert.ok(await hidden("#details"));
  await save("n-off-again");

  // On again by its button: the list, not the item that was open before.
  await page.click('#toolbar-left [data-layer="news"]');
  await listShows(ORDER);
  assert.ok(await hidden("#newspanel-item"));
  assert.equal((await spots()).length, 7);
  await page.click('#toolbar-left [data-layer="news"]');
  await page.waitForSelector("#details", { state: "hidden" });
});

test("z: nothing left this PC and the page reported no errors", async () => {
  nothingLeftThisPc();
  assert.deepEqual(pageErrors(), []);
  assert.deepEqual(await page.evaluate(() => window.__openedByPage), [], "the page opened a window by itself");
  // Every request to open something carried a news id and nothing else.
  assert.ok(stage.asked.open.every((body) => Object.keys(body).length === 1 && /^n:[a-z0-9-]+:[0-9a-f]{12}$/.test(body.news)));
});
