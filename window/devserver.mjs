// A stand-in for the engine, for working on the window alone. It serves
// window/dist and speaks the contract in docs/ARCHITECTURE.md with a made-up
// fleet. Throwaway development tool: the real engine is engine/app.py.
//
//   node devserver.mjs [--port 8766] [--token dev] [--count 5000] [--packs <folder>]
//
// then open http://127.0.0.1:8766/?token=dev

import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const here = dirname(fileURLToPath(import.meta.url));

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
}

const PORT = Number(option("port", 8766));
const TOKEN = option("token", "dev");
const COUNT = Number(option("count", 5000));
const PACKS = option("packs", "") && resolve(option("packs", ""));
const DIST = join(here, "dist");
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".map": "application/json", ".json": "application/json", ".png": "image/png",
  ".pbf": "application/x-protobuf", ".pmtiles": "application/octet-stream", ".webp": "image/webp",
};

// ---------------------------------------------------------------- the made-up fleet

const RAD = Math.PI / 180;
const EARTH_M = 6371008.8;
const now = () => Date.now() / 1000;
const pick = (low, high) => low + Math.random() * (high - low);

function move(object, seconds) {
  if (object.course === null || object.speed < 0.3) return;
  const angle = object.speed * (1852 / 3600) * seconds / EARTH_M;
  const lat1 = object.lat * RAD, bearing = object.course * RAD;
  const sinLat2 = Math.sin(lat1) * Math.cos(angle) + Math.cos(lat1) * Math.sin(angle) * Math.cos(bearing);
  const lon2 = object.lon * RAD + Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(lat1),
    Math.cos(angle) - Math.sin(lat1) * sinLat2);
  object.lat = Math.asin(sinLat2) / RAD;
  object.lon = ((lon2 / RAD + 540) % 360) - 180;
}

/** Where object number `n` starts: half in a busy box over the Channel, a few at the awkward places. */
function startingPlace(n) {
  if (n % 2 === 0) return [pick(48, 56), pick(-6, 10)];
  if (n % 97 === 1) return [pick(84, 89.9), pick(-180, 180)];
  if (n % 53 === 1) return [pick(-40, 40), pick(179.2, 180.8) - (Math.random() < 0.5 ? 360 : 0)];
  return [pick(-65, 72), pick(-180, 180)];
}

function makeObject(n) {
  const plane = n % 5 < 2;
  const [lat, lon] = startingPlace(n);
  const moored = !plane && n % 6 === 0;
  return {
    id: plane ? `p:${(0x400000 + n).toString(16)}` : `s:${200000000 + n}`,
    kind: plane ? 1 : 0,
    lat, lon: ((lon + 540) % 360) - 180,
    speed: plane ? pick(140, 520) : moored ? 0 : pick(5, 23),
    course: moored ? null : pick(0, 360),
    cls: plane ? n % 6 : n % 8,
    name: n % 11 === 0 ? null : plane ? `MTS${1000 + (n % 9000)}` : `TEST VESSEL ${n}`,
    size: n % 13 === 0 ? null : plane ? Math.round(pick(10, 65)) : Math.round(pick(18, 400)),
    alt: plane ? Math.round(pick(2000, 41000) / 25) * 25 : null,
    every: plane ? pick(1, 4) : pick(6, 20),
    movedAt: now(),
    reportAt: now() + pick(0, plane ? 4 : 20),
    trail: [],
  };
}

const fleet = new Map();
for (let n = 0; n < COUNT; n++) {
  const object = makeObject(n);
  fleet.set(object.id, object);
}

/** Brings an object up to date and words its report, slightly off as real fixes are. */
function report(object, time) {
  move(object, time - object.movedAt);
  object.movedAt = time;
  if (object.course !== null) object.course = (object.course + pick(-2, 2) + 360) % 360;
  const noise = (object.kind ? 60 : 15) / 111195;
  const lat = Math.max(-90, Math.min(90, object.lat + pick(-noise, noise)));
  const lon = object.lon + pick(-noise, noise) / Math.max(0.05, Math.cos(lat * RAD));
  object.trail.push([lat, lon, time]);
  if (object.trail.length > 120) object.trail.shift();
  const heading = object.course === null ? null : Math.round(object.course);
  return [object.id, object.kind, lat, ((lon + 540) % 360) - 180, Math.round(object.speed * 10) / 10,
    object.course, time, heading, object.cls, object.name, object.size, object.alt];
}

// ---------------------------------------------------------------- state and sockets

const layers = { ships: false, planes: false };
// tour_seen: the stand-in never offers the first-open tour (and sends no tour_auto either).
const settings = { map_style: "ops", chart: "none", units: "metric", tour_seen: true };
const sockets = new Set();
const kindOn = (kind) => (kind ? layers.planes : layers.ships);
const ofKind = (kind) => [...fleet.values()].filter((object) => object.kind === kind);

function sources() {
  return [["fake-ships", "Test ships", "ships", 0], ["fake-planes", "Test planes", "planes", 1]]
    .map(([id, label, kind, code]) => ({
      id, label, kind, state: layers[kind] ? "live" : "off", detail: "",
      count: layers[kind] ? ofKind(code).length : 0, age: layers[kind] ? 0 : null,
    }));
}

function broadcast(message, only) {
  const text = JSON.stringify(message);
  for (const socket of only ? [only] : sockets) socket.send(text);
}

/** The whole picture of one kind, as ordinary upd batches. */
function sendPicture(kind, only) {
  const time = now();
  const items = ofKind(kind).map((object) => report(object, time));
  for (let at = 0; at < items.length; at += 2000) {
    broadcast({ t: "upd", now: time, items: items.slice(at, at + 2000) }, only);
  }
}

function setLayers(patch) {
  for (const [name, kind] of [["ships", 0], ["planes", 1]]) {
    if (typeof patch[name] !== "boolean" || patch[name] === layers[name]) continue;
    layers[name] = patch[name];
    if (layers[name]) sendPicture(kind);
    else broadcast({ t: "gone", ids: ofKind(kind).map((object) => object.id) });
  }
  broadcast({ t: "status", layers, sources: sources() });
}

// Changes go out about four times a second.
setInterval(() => {
  const time = now();
  const items = [];
  for (const object of fleet.values()) {
    if (object.reportAt > time) continue;
    object.reportAt = time + object.every;
    if (kindOn(object.kind)) items.push(report(object, time));
  }
  if (items.length > 0) broadcast({ t: "upd", now: time, items });
}, 250);

// ---------------------------------------------------------------- HTTP

async function listPacks() {
  if (!PACKS) return [];
  const packs = [];
  for (const file of await readdir(PACKS)) {
    if (!file.endsWith(".pmtiles")) continue;
    const handle = await open(join(PACKS, file));
    // A PMTiles header keeps its tile type in byte 99 and its zoom range in bytes 100 and 101.
    // Only a vector pack is a street map ("basemap"), as the engine says (docs/ARCHITECTURE.md, "Map library").
    const { buffer } = await handle.read(Buffer.alloc(127), 0, 127, 0);
    const { size } = await handle.stat();
    await handle.close();
    const tiles = { 1: "vector", 2: "png", 3: "jpeg", 4: "webp", 5: "avif" }[buffer[99]] ?? "unknown";
    packs.push({ id: file.slice(0, -8), file, kind: tiles === "vector" ? "basemap" : "other", tiles,
      minzoom: buffer[100], maxzoom: buffer[101], bytes: size });
  }
  return packs;
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

async function body(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text || "{}");
}

/** Serves a file from under `root`, with byte ranges, refusing anything outside it. */
async function file(request, response, root, path) {
  const full = normalize(join(root, path));
  const info = full.startsWith(root + sep) ? await stat(full).catch(() => null) : null;
  if (!info?.isFile()) return json(response, 404, { error: "not found" });
  const headers = {
    "Content-Type": TYPES[extname(full)] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  if (!range) {
    response.writeHead(200, { ...headers, "Content-Length": info.size });
    return createReadStream(full).pipe(response);
  }
  const last = info.size - 1;
  const start = range[1] === "" ? Math.max(0, info.size - Number(range[2])) : Number(range[1]);
  const end = range[1] === "" || range[2] === "" ? last : Math.min(last, Number(range[2]));
  if (start > end) {
    response.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    return response.end();
  }
  response.writeHead(206, {
    ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${info.size}`,
  });
  return createReadStream(full, { start, end }).pipe(response);
}

function describe(object) {
  const report = object.trail.at(-1) ?? [object.lat, object.lon, object.movedAt];
  return {
    id: object.id, kind: object.kind, name: object.name,
    fields: [["Name", object.name ?? "unknown"], ["Speed", `${object.speed.toFixed(1)} kn`],
      ["Size", object.size === null ? "unknown" : `${object.size} m`]],
    lat: report[0], lon: report[1], speed_kn: object.speed, course: object.course, ts: report[2],
    source: object.kind ? "fake-planes" : "fake-ships", trail: object.trail,
  };
}

const hasCookie = (request) => (request.headers.cookie ?? "").split(/;\s*/).includes(`maats=${TOKEN}`);

const server = createServer(async (request, response) => {
  const url = new URL(request.url, ORIGIN);
  const path = decodeURIComponent(url.pathname);
  try {
    if (path === "/" && url.searchParams.get("token") === TOKEN) {
      response.setHeader("Set-Cookie", `maats=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`);
      return await file(request, response, DIST, "index.html");
    }
    if (!hasCookie(request)) return json(response, 401, { error: "no token" });
    if (path === "/") return await file(request, response, DIST, "index.html");
    if (path.startsWith("/assets/")) return await file(request, response, DIST, path.slice(8));
    if (path.startsWith("/packs/") && PACKS) return await file(request, response, PACKS, path.slice(7));
    if (path === "/api/state") {
      return json(response, 200, { version: "dev", layers, sources: sources(), packs: await listPacks(), settings });
    }
    if (path === "/api/layers" && request.method === "POST") {
      setLayers(await body(request));
      return json(response, 200, layers);
    }
    if (path === "/api/settings" && request.method === "PUT") {
      return json(response, 200, Object.assign(settings, await body(request)));
    }
    if (path.startsWith("/api/object/")) {
      const object = fleet.get(path.slice(12));
      return object ? json(response, 200, describe(object)) : json(response, 404, { error: "unknown" });
    }
    return json(response, 404, { error: "not found" });
  } catch (error) {
    return json(response, 500, { error: String(error) });
  }
});

const websockets = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  if (request.url !== "/ws" || !hasCookie(request) || request.headers.origin !== ORIGIN) {
    socket.destroy();
    return;
  }
  websockets.handleUpgrade(request, socket, head, (ws) => {
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    ws.on("message", (data) => console.log("from window:", String(data)));
    broadcast({ t: "hello", v: 1, now: now() }, ws);
    broadcast({ t: "status", layers, sources: sources() }, ws);
    for (const kind of [0, 1]) if (kindOn(kind)) sendPicture(kind, ws);
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`${ORIGIN}/?token=${TOKEN}  (${COUNT} objects)`));
