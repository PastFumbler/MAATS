// Tests of the Feeds rows and the Feeds button's face (DESIGN.md 9.1; stage R1). Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import { feedRows, feedsFace, linkOf, rowRank, serverRowState, shortFace } from "./feedslogic";
import type { FeedRow } from "./feedslogic";
import type { SourceStatus } from "./protocol";

const source = (id: string, kind: SourceStatus["kind"], state: SourceStatus["state"], extra: Partial<SourceStatus> = {}):
  SourceStatus => ({
  id, label: `${id} label`, kind, state, detail: "", count: 0, age: null, credit: "", link: "", credit_detail: "", ...extra,
});

const row = (name: string, state: FeedRow["state"]): FeedRow =>
  ({ id: name.toLowerCase(), label: name, name, state, kind: "ships", detail: null });

test("twelve camera sources make one row, named Cameras, with the camera summary's state", () => {
  const cameras = Array.from({ length: 12 }, (_, n) => source(`cam-${n}`, "cameras", n < 3 ? "error" : "live"));
  const rows = feedRows(cameras);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.id, rows[0]!.label, rows[0]!.name, rows[0]!.state, rows[0]!.kind],
    ["cameras", "Cameras", "Cameras", "live", "cameras"]);
  // Three of twelve not answering: their reasons, in their own words.
  assert.match(rows[0]!.detail ?? "", /^cam-0 label is not answering\. cam-1 label/);
  // None answering: the row fails.
  assert.equal(feedRows(cameras.map((one) => ({ ...one, state: "error" as const })))[0]!.state, "error");
  // Every one off: off, with nothing to say.
  const off = feedRows(cameras.map((one) => ({ ...one, state: "off" as const })))[0]!;
  assert.deepEqual([off.state, off.detail], ["off", null]);
});

test("the shared kinds are one row each, in the order the lights stood", () => {
  const rows = feedRows([
    source("press-a", "news", "live"), source("press-b", "news", "connecting"),
    source("ecb", "markets", "live"), source("f1", "races", "live"), source("usgs", "hazards", "live"),
    source("gov-uk", "advisories", "live"), source("gov-us", "advisories", "live"),
    source("cam", "cameras", "live"),
  ]);
  assert.deepEqual(rows.map((one) => one.id), ["cameras", "news", "markets", "races", "hazards", "advisories"]);
  assert.deepEqual(rows.map((one) => one.name), ["Cameras", "News", "Markets", "Races", "Hazards", "Travel advice"]);
});

test("single sources are rows of their own, named by what they are for", () => {
  const rows = feedRows([
    source("ais", "ships", "live"), source("ais2", "ships", "live"), source("adsb", "planes", "live"),
    source("fake-gfs", "weather", "live"), source("nasa-gibs", "fromspace", "live"), source("odd", "weather", "live"),
  ]);
  assert.deepEqual(rows.map((one) => one.name), ["Ships 1", "Ships 2", "Planes", "Weather maps", "Clouds", "Weather"]);
  assert.deepEqual(rows.map((one) => one.label), ["ais label", "ais2 label", "adsb label", "fake-gfs label",
    "nasa-gibs label", "odd label"]);
  // What a source says (or why it failed) is its detail; nothing said is null.
  const said = feedRows([source("adsb", "planes", "error", { detail: "No answer from adsb.fi." })])[0]!;
  assert.equal(said.detail, "No answer from adsb.fi.");
  assert.equal(feedRows([source("adsb", "planes", "live")])[0]!.detail, null);
});

test("Your server is one row, its state from the link's own state", () => {
  const server = (state: NonNullable<SourceStatus["server_state"]>) =>
    feedRows([source("server", "maps", "live", { server_state: state })])[0]!;
  assert.equal(server("online").state, "live");
  assert.equal(server("checking").state, "connecting");
  assert.equal(server("unreachable").state, "stale");
  assert.equal(server("limited").state, "stale");
  assert.equal(server("refused").state, "error");
  assert.equal(server("old").state, "error");
  assert.equal(server("off").state, "off");
  assert.equal(server("online").name, "Your server");
  assert.equal(serverRowState({ state: "connecting" }), "connecting", "no link state: the engine's own");
});

test("the rows are sorted trouble first, then in their own order", () => {
  const rows = feedRows([
    source("ais", "ships", "live"), source("adsb", "planes", "error"), source("wx", "weather", "off"),
    source("rain", "weather", "stale"), source("cam", "cameras", "connecting"), source("press", "news", "error"),
    source("gibs", "fromspace", "live"),
  ]);
  assert.deepEqual(rows.map((one) => one.id), ["adsb", "news", "rain", "cameras", "ais", "gibs", "wx"]);
  assert.deepEqual([rowRank("error"), rowRank("stale"), rowRank("connecting"), rowRank("live"), rowRank("off")],
    [0, 1, 2, 3, 4]);
});

test("the engine's link: none yet is waiting", () => {
  assert.equal(linkOf(null), "waiting");
  assert.equal(linkOf(true), "up");
  assert.equal(linkOf(false), "lost");
});

test("the face: the engine's link outranks the feeds", () => {
  const rows = [row("Planes", "error")];
  assert.deepEqual(feedsFace(rows, "lost"), { words: "Engine connection lost", state: "lost" });
  assert.deepEqual(feedsFace(rows, "waiting"), { words: "Connecting to the engine", state: "connecting" });
  assert.deepEqual(feedsFace([], "up"), { words: "No feeds on", state: "off" });
  assert.deepEqual(feedsFace([row("Planes", "off")], "up"), { words: "No feeds on", state: "off" });
});

test("the face: feeds failing, two names at most", () => {
  assert.deepEqual(feedsFace([row("Ships", "live"), row("Planes", "error")], "up"),
    { words: "1 feed failing: Planes", state: "error" });
  assert.equal(feedsFace([row("Planes", "error"), row("News", "error")], "up").words, "2 feeds failing: Planes, News");
  assert.equal(feedsFace([row("Planes", "error"), row("News", "error"), row("Radar", "error"), row("Ships", "stale")], "up").words,
    "3 feeds failing: Planes, News, 1 more");
  assert.equal(feedsFace([row("A", "error"), row("B", "error"), row("C", "error"), row("D", "error")], "up").words,
    "4 feeds failing: A, B, 2 more");
});

test("the face: an old list, then connecting, then live", () => {
  assert.deepEqual(feedsFace([row("Cameras", "stale"), row("Ships", "connecting")], "up"),
    { words: "1 feed shows an old list: Cameras", state: "stale" });
  assert.equal(feedsFace([row("Cameras", "stale"), row("News", "stale")], "up").words,
    "2 feeds show an old list: Cameras, News");
  const starting = [row("A", "connecting"), row("B", "connecting"), row("C", "connecting"),
    ...Array.from({ length: 11 }, (_, n) => row(`L${n}`, "live")), row("Off", "off")];
  assert.deepEqual(feedsFace(starting, "up"), { words: "Connecting: 3 of 14", state: "connecting" });
  const live = Array.from({ length: 14 }, (_, n) => row(`L${n}`, "live"));
  assert.deepEqual(feedsFace([...live, row("Off", "off")], "up"), { words: "All 14 feeds live", state: "live" });
  assert.deepEqual(feedsFace([row("Ships", "live")], "up"), { words: "The feed is live", state: "live" });
});

test("the face short of room: the names go, never cut with dots", () => {
  assert.equal(shortFace(feedsFace([row("Planes", "error"), row("News", "error"), row("Radar", "error")], "up")), "3 feeds failing");
  assert.equal(shortFace(feedsFace([row("Cameras", "stale")], "up")), "1 feed shows an old list");
  assert.equal(shortFace(feedsFace([row("A", "live"), row("B", "live")], "up")), "All 2 feeds live");
  assert.equal(shortFace(feedsFace([], "lost")), "Engine connection lost");
  assert.equal(shortFace(feedsFace([row("A", "connecting"), row("B", "live")], "up")), "Connecting: 1 of 2");
});
