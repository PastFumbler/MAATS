// Tests of the #server-maps block's plain rules (docs/ARCHITECTURE.md, "Maps
// from your server"): the checking of GET /api/server, how the server stands,
// each map's line (a map on this PC as sharp wins), the map cache, the Basic
// tip and the fonts and symbols. Run with "npm test". Every figure is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Pack, ServerInfo, ServerMap, ServerPack } from "./protocol";
import {
  assetsTipShown, basicTipShown, cacheWords, choiceMb, choiceWords, cleanServerInfo, localSharpest, mapWords,
  NO_PASS_WORDS, serverKey, stateWords,
} from "./serverlogic";

const GB = 1024 ** 3;
const map = (id: ServerMap["id"], more: Partial<ServerMap> = {}): ServerMap => ({
  id, name: id === "street" ? "Street map" : "Satellite", kind: id === "street" ? "basemap" : "satellite",
  tiles: id === "street" ? "vector" : "webp", minzoom: 0, maxzoom: id === "street" ? 13 : 10, ready: true, why: null,
  build: "20261215", credit: "made up", link: "", licence: "made up", used: true, ...more,
});
const info = (more: Partial<ServerInfo> = {}): ServerInfo => ({
  set: true, ends: null, on: true, state: "online", said: "Your server: maps online", maps: [map("street"), map("satellite")],
  assets_ready: true, assets_said: "", cache: { on: true, bytes: 125_000_000, tiles: 1234, most: 2 * GB,
    choices: [GB, 2 * GB], writable: true }, fetched: 9, checked_at: 1, ...more,
});
const pack = (id: string, kind: string, maxzoom: number, tiles = "vector"): Pack =>
  ({ id, file: `${id}.pmtiles`, kind, minzoom: 0, maxzoom, bytes: 9, tiles });
const serverStreet: ServerPack = {
  id: "server-street", file: null, kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 13, bytes: null, catalog: null,
  build: "1", via: "server", tile_url: "/maptiles/street/{z}/{x}/{y}.mvt?b=1", tile_size: 512, credit: "", link: "",
  licence: "",
};

test("GET /api/server is checked: anything outside the contract is dropped, never an address or a key", () => {
  assert.equal(cleanServerInfo(null), null);
  assert.equal(cleanServerInfo({ set: "yes", cache: {} }), null);
  assert.equal(cleanServerInfo({ set: true }), null);
  const made = cleanServerInfo({
    set: true, ends: "ab\ncd", on: false, state: "nonsense", said: "Your\u0000 server", address: "maps.example.org",
    maps: [{ id: "street", name: "Street map", maxzoom: 13, ready: true, used: true, link: "javascript:alert(1)" },
      { id: "terrain", ready: true }, { id: "street", ready: false }, "junk"],
    assets_ready: "true", cache: { bytes: -5, tiles: 3.7, most: 2 * GB, choices: [GB, "x", 2 * GB], on: true }, fetched: 4,
  })!;
  assert.equal(made.ends, null);
  assert.equal(cleanServerInfo({ set: true, ends: "abcd", cache: {} })!.ends, null, "not even a clean ending is kept");
  assert.equal(made.on, false);
  assert.equal(made.state, "off", "an unknown state reads as off");
  assert.equal(made.said, "Your server");
  assert.equal(JSON.stringify(made).includes("example"), false);
  assert.deepEqual(made.maps.map((one) => one.id), ["street"], "one row a map, only the two this app knows");
  assert.equal(made.maps[0]!.link, "");
  assert.equal(made.assets_ready, false);
  assert.deepEqual(made.cache, { on: true, bytes: 0, tiles: 3, most: 2 * GB, choices: [GB, 2 * GB], writable: true });
});

test("the first line says how the server stands; without a pass, where to paste one", () => {
  assert.equal(stateWords(info()), "Your server: maps online");
  assert.equal(stateWords(info({ said: "", state: "unreachable" })),
    "Your server is not reachable: the maps on this PC are used.");
  assert.equal(stateWords(info({ said: "", state: "limited" })),
    "Your server's map allowance is used up: the maps on this PC are used until it renews.");
  assert.equal(stateWords(info({ set: false })), NO_PASS_WORDS);
  assert.match(NO_PASS_WORDS, /Your keys, Server maps/);
});

test("each server map's line: in use, why not (a map on this PC as sharp wins: D7), or why it is not offered", () => {
  const packs = [pack("world-z5", "basemap", 5)];
  assert.equal(mapWords(map("street"), info(), packs), "Street map: sharp to zoom 13 · In use");
  assert.equal(mapWords(map("street", { used: false }), info(), [pack("world-z13", "basemap", 13)]),
    "Street map: sharp to zoom 13 · Not used: the street map on this PC is as sharp (zoom 13). It works offline and "
    + "uses no traffic.");
  assert.equal(mapWords(map("satellite", { used: false }), info(), [pack("satellite-z10", "satellite", 10, "webp")]),
    "Satellite: sharp to zoom 10 · Not used: the Satellite map on this PC is as sharp (zoom 10). It works offline and "
    + "uses no traffic.");
  assert.equal(mapWords(map("street", { used: false }), info({ on: false }), packs),
    "Street map: sharp to zoom 13 · Not used: switched off below");
  assert.equal(mapWords(map("street", { used: false }), info({ assets_ready: false }), packs),
    "Street map: sharp to zoom 13 · Not used yet: it needs the fonts and symbols");
  assert.equal(mapWords(map("satellite", { used: false }), info({ state: "unreachable" }), packs),
    "Satellite: sharp to zoom 10 · Not used now: the maps on this PC are drawn");
  assert.equal(mapWords(map("satellite", { ready: false, maxzoom: null, why: "licence-check" }), info(), packs),
    "Satellite: not offered yet: its licence check is not recorded on the server yet.");
  assert.equal(mapWords(map("street", { ready: false, why: "odd" }), info(), packs),
    "Street map: not offered yet: it is not ready on the server.");
  // A satellite pack never counts as a street map, and the server's own maps never as this PC's.
  assert.equal(localSharpest([pack("satellite-z10", "satellite", 10, "webp"), serverStreet], "street"), -1);
  assert.equal(localSharpest([pack("world-z5", "basemap", 5), pack("terrain-z12", "basemap", 12, "png")], "street"), 5);
});

test("the map cache's line and its two sizes", () => {
  assert.equal(cacheWords(info().cache), "Map cache: 119 MB of 2 GB · 1,234 pictures");
  assert.equal(cacheWords({ ...info().cache, bytes: 0, tiles: 1, most: GB }), "Map cache: 0 bytes of 1 GB · 1 picture");
  assert.match(cacheWords({ ...info().cache, writable: false }), /Less than 5 GB is free on this disk: no new pictures/);
  assert.match(cacheWords({ ...info().cache, on: false }), /^The map cache is off for this run/);
  assert.deepEqual([GB, 2 * GB].map(choiceWords), ["1 GB", "2 GB"]);
  assert.deepEqual([GB, 2 * GB].map(choiceMb), [1024, 2048]);
});

test("Basic (D9) and the fonts and symbols are offered only with a map pass set, and only when missing", () => {
  assert.equal(basicTipShown(info(), [serverStreet]), true, "the server's street map is not one on this PC");
  assert.equal(basicTipShown(info(), [pack("world-z5", "basemap", 5), serverStreet]), false);
  assert.equal(basicTipShown(info({ set: false }), []), false);
  assert.equal(assetsTipShown(info({ assets_ready: false })), true);
  assert.equal(assetsTipShown(info()), false);
  assert.equal(assetsTipShown(info({ set: false, assets_ready: false })), false);
});

test("the block asks again only when the server's light or the packs drawn change", () => {
  const light = [{ kind: "maps", state: "live", detail: "Your server: maps online" }];
  const one = serverKey(light, [serverStreet]);
  assert.equal(serverKey([...light, { kind: "ships", state: "live", detail: "1" }], [serverStreet]), one);
  assert.notEqual(serverKey([{ ...light[0]!, state: "stale" }], [serverStreet]), one);
  assert.notEqual(serverKey(light, []), one);
});
