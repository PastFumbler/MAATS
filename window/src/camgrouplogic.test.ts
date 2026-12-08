// Tests of the camera group rules. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  badgeText, CLEARANCE, entryWords, gatherNear, GROUP_PIXELS, groupSpots, groupsKey, groupWords, inKeepZone, keyStops, placeRing,
  RADIUS_BUTTONS_AT_MOST, ringArea, ringLabels, ringParts, ringSplit, ringStep, shortName, worldPoint,
} from "./camgrouplogic";
import type { Rect, RingSizes } from "./camgrouplogic";
import { spotsOf } from "./camlogic";
import type { CameraKind, CameraMarker, CameraMode } from "./protocol";

const ZOOM = 12;
const SIZES: RingSizes = { button: 30, gap: 9, labelGap: 4, labelHeight: 18 };

/** A marker `dx`, `dy` pixels (at ZOOM) from a place near Helsinki. */
function at(id: string, dx: number, dy: number, mode: CameraMode = "image", kind: CameraKind = "road"): CameraMarker {
  const [x0, y0] = worldPoint(60.17, 24.94, ZOOM);
  const size = 512 * 2 ** ZOOM;
  const lon = ((x0 + dx) / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * (y0 + dy)) / size;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return [id, lat, lon, mode, kind, `Camera ${id}`];
}

const keyed = (markers: CameraMarker[], zoom = ZOOM, radius = GROUP_PIXELS) =>
  groupSpots(spotsOf(markers), zoom, radius).map((group) => group.spots.map((spot) => spot.head[0]));

const rectIn = (inner: Rect, outer: Rect): boolean => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5
  && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
const overlapping = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const partsOf = ringParts;
const noClash = (rects: readonly Rect[]): boolean =>
  rects.every((rect, i) => rects.every((other, j) => j <= i || !overlapping(rect, other)));

test("the world measure is the map's own: 512 pixels at zoom 0, doubling with each level", () => {
  assert.deepEqual(worldPoint(0, 0, 0), [256, 256]);
  assert.deepEqual(worldPoint(0, -180, 1), [0, 512]);
  const [x, y] = worldPoint(60.17, 24.94, ZOOM);
  const [x2, y2] = worldPoint(60.17, 24.94, ZOOM + 1);
  assert.ok(Math.abs(x2 - 2 * x) < 1e-6 && Math.abs(y2 - 2 * y) < 1e-6);
});

test("markers closer than 24 px share a group; farther ones stand alone", () => {
  assert.deepEqual(keyed([at("c:a:1", 0, 0), at("c:a:2", 23, 0)]), [["c:a:1", "c:a:2"]]);
  assert.deepEqual(keyed([at("c:a:1", 0, 0), at("c:a:2", 25, 0)]), [["c:a:1"], ["c:a:2"]]);
  // Diagonal: measured as a distance, not a box.
  assert.deepEqual(keyed([at("c:a:1", 0, 0), at("c:a:2", 18, 18)]), [["c:a:1"], ["c:a:2"]]);
  assert.deepEqual(keyed([at("c:a:1", 0, 0), at("c:a:2", 16, 16)]), [["c:a:1", "c:a:2"]]);
  // A larger interface: the distance grows with it.
  assert.deepEqual(keyed([at("c:a:1", 0, 0), at("c:a:2", 28, 0)], ZOOM, GROUP_PIXELS * 1.3), [["c:a:1", "c:a:2"]]);
});

test("the best camera leads its group, and the group lists its spots best first", () => {
  const groups = groupSpots(spotsOf([
    at("c:a:1", 0, 0, "link"), at("c:a:2", 5, 0, "image"), at("c:a:3", 10, 0, "youtube"), at("c:a:4", 3, 3, "hls"),
  ]), ZOOM);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.key, "c:a:3", "the stream is drawn for the group");
  assert.deepEqual(groups[0]!.spots.map((spot) => spot.head[0]), ["c:a:3", "c:a:2", "c:a:4", "c:a:1"]);
  assert.equal(groups[0]!.count, 4);
});

test("cameras on one mast stay one spot inside a group, and the count holds every camera", () => {
  const groups = groupSpots(spotsOf([
    at("c:a:1", 0, 0), at("c:a:2", 0, 0), at("c:a:3", 0, 0), at("c:a:4", 12, 0),
  ]), ZOOM);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.spots.map((spot) => spot.ids), [["c:a:1", "c:a:2", "c:a:3"], ["c:a:4"]]);
  assert.equal(groups[0]!.count, 4);
  // A mast alone is a group of one spot: it behaves as it always did.
  const alone = groupSpots(spotsOf([at("c:a:1", 0, 0), at("c:a:2", 0, 0)]), ZOOM);
  assert.equal(alone.length, 1);
  assert.equal(alone[0]!.spots.length, 1);
});

test("zooming in splits a group; no two markers drawn lie closer than 24 px", () => {
  const markers = [at("c:a:1", 0, 0), at("c:a:2", 15, 0), at("c:a:3", 30, 0), at("c:a:4", 45, 0), at("c:a:5", 0, 20)];
  for (const [zoom, groups] of [[ZOOM, 2], [ZOOM + 1, 5], [ZOOM - 1, 1]] as const) {
    const made = groupSpots(spotsOf(markers), zoom);
    assert.equal(made.length, groups, `at zoom ${zoom}`);
    const points = made.map((group) => worldPoint(group.head[1], group.head[2], zoom));
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        assert.ok(Math.hypot(points[i]![0] - points[j]![0], points[i]![1] - points[j]![1]) >= GROUP_PIXELS);
      }
    }
    assert.equal(made.reduce((sum, group) => sum + group.count, 0), markers.length, "a camera was lost");
  }
});

test("across the 180 degree line two cameras are still neighbours", () => {
  const west: CameraMarker = ["c:a:1", -17, 179.9999, "image", "port"];
  const east: CameraMarker = ["c:a:2", -17, -179.9999, "image", "port"];
  assert.equal(groupSpots(spotsOf([west, east]), ZOOM).length, 1);
});

test("the same cameras always make the same groups, whatever order they come in", () => {
  const markers = Array.from({ length: 60 }, (_, i) => at(`c:a:${String(i).padStart(2, "0")}`, (i % 8) * 9, Math.floor(i / 8) * 11,
    (["image", "hls", "youtube", "link"] as const)[i % 4]));
  const once = groupsKey(groupSpots(spotsOf(markers), ZOOM));
  const shuffled = [...markers.slice(23), ...markers.slice(0, 23)].reverse();
  assert.equal(groupsKey(groupSpots(spotsOf(shuffled), ZOOM)), once);
});

test("2,000 cameras, many on one spot, are gathered in a few milliseconds", () => {
  const markers: CameraMarker[] = [];
  for (let i = 0; i < 2000; i++) {
    const stacked = i % 5 === 0;
    markers.push(at(`c:fake:${i}`, stacked ? 0 : (i * 37) % 1600, stacked ? 0 : (i * 53) % 900,
      (["image", "hls", "youtube", "link"] as const)[i % 4]));
  }
  const spots = spotsOf(markers);
  groupSpots(spots, ZOOM);
  const started = performance.now();
  for (let i = 0; i < 5; i++) groupSpots(spots, ZOOM);
  const each = (performance.now() - started) / 5;
  assert.ok(each < 25, `gathering took ${each.toFixed(1)} ms`);
  const groups = groupSpots(spots, ZOOM);
  assert.equal(groups.reduce((sum, group) => sum + group.count, 0), 2000);
  assert.ok(groups.some((group) => group.count >= 400), "the 400 cameras on one spot are one group");
});

test("the badge: the number of cameras, and 99+ beyond 99", () => {
  assert.equal(badgeText(2), "2");
  assert.equal(badgeText(99), "99");
  assert.equal(badgeText(100), "99+");
});

test("up to 8 in the ring; more is 7 and a list of the rest", () => {
  assert.deepEqual(ringSplit(2), { ring: 2, more: 0 });
  assert.deepEqual(ringSplit(8), { ring: 8, more: 0 });
  assert.deepEqual(ringSplit(9), { ring: 7, more: 2 });
  assert.deepEqual(ringSplit(40), { ring: 7, more: 33 });
});

test("a long name is shortened at a word, with an ellipsis", () => {
  assert.equal(shortName("Harbour"), "Harbour");
  assert.equal(shortName("  Town   square  "), "Town square");
  assert.equal(shortName("E18 Helsinki - Kehä I, towards Turku"), "E18 Helsinki - Kehä…");
  assert.equal(shortName("Vt 4 Oulu, Kempele, towards Liminka"), "Vt 4 Oulu, Kempele…");
  assert.equal(shortName("Supercalifragilisticexpialidocious camera"), "Supercalifragilisti…");
  assert.ok([...shortName("Ääkkösiä ja muita merkkejä täynnä oleva nimi")].length <= 20);
  assert.equal(shortName("Harbour live stream"), "Harbour live stream");
  assert.equal(shortName("Market square webcam"), "Market square webcam");
});

test("the words of the ring: short names, the kind where a name is missing, and no two alike", () => {
  assert.deepEqual(ringLabels([
    { name: "Mast camera", kind: "road" }, { name: "Mast camera", kind: "road" }, { name: null, kind: "port" },
    { name: "", kind: "airport" }, { name: "Mast camera", kind: "road" },
  ]), ["Mast camera", "Mast camera 2", "Port camera", "Airport camera", "Mast camera 3"]);
  const long = ringLabels([{ name: "Helsinki South Harbour west quay", kind: "port" }, { name: "Helsinki South Harbour west quay", kind: "port" }]);
  assert.equal(long[0], "Helsinki South…");
  assert.equal(long[1], "Helsinki South… 2");
  // Names that read the same once shortened keep the part that tells them apart.
  assert.deepEqual(ringLabels([
    { name: "Singapore test camera 1", kind: "port" }, { name: "Singapore test camera 6", kind: "road" },
    { name: "Singapore test camera 7", kind: "city" }, { name: "Harbour live stream", kind: "port" },
  ]), ["Singapore…camera 1", "Singapore…camera 6", "Singapore…camera 7", "Harbour live stream"]);
  assert.deepEqual(ringLabels([
    { name: "Kehä I eastbound at the Konala junction, camera north", kind: "road" },
    { name: "Kehä I eastbound at the Konala junction, camera south", kind: "road" },
  ]), ["Kehä I…camera north", "Kehä I…camera south"]);
  // Long names with no space to cut at, that differ only at the end: the end is kept.
  const spaceless = ringLabels([{ name: `${"A".repeat(30)}1`, kind: "road" }, { name: `${"A".repeat(30)}2`, kind: "road" }]);
  assert.ok(spaceless[0]!.endsWith("A1") && spaceless[1]!.endsWith("A2"), JSON.stringify(spaceless));
  assert.ok(spaceless.every((label) => [...label].length <= 20 && label.includes("…")));
  assert.ok(!spaceless[1]!.endsWith(" 2"), "told apart by a number, not by its name");
  assert.equal(entryWords({ id: "c:a:1", kind: "road", mode: "image", name: "Mast camera", count: 3 }),
    "Mast camera. Road camera, still picture, 3 views here");
  assert.equal(entryWords({ id: "c:a:1", kind: "city", mode: "link", name: null, count: 1 }), "City camera. City camera, link to its page");
  assert.equal(groupWords(5), "5 cameras close together: choose one");
});

test("arrow keys go round the ring", () => {
  assert.equal(ringStep(0, 5, "ArrowRight"), 1);
  assert.equal(ringStep(4, 5, "ArrowDown"), 0);
  assert.equal(ringStep(0, 5, "ArrowLeft"), 4);
  assert.equal(ringStep(2, 5, "ArrowUp"), 1);
  assert.equal(ringStep(3, 5, "Home"), 0);
  assert.equal(ringStep(1, 5, "End"), 4);
  assert.equal(ringStep(1, 5, "a"), null);
});

const MAP: Rect = { left: 100, top: 40, right: 1300, bottom: 840 };
const widths = (n: number, width = 90): number[] => Array.from({ length: n }, () => width);

test("in the open the whole ring stands round its marker, nothing lying on anything", () => {
  for (const n of [2, 3, 5, 8]) {
    const place = placeRing(700, 440, widths(n), MAP, SIZES);
    assert.equal(place.shape, "ring");
    assert.equal(place.moved, false);
    assert.deepEqual([place.cx, place.cy], [700, 440]);
    assert.ok(rectIn(place.box, MAP));
    const parts = partsOf(place);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      assert.ok(!overlapping(parts[i]!, parts[j]!), `${n} buttons: parts ${i} and ${j} lie on each other`);
    }
    // Clear of the marker and its badge.
    for (const item of place.items) assert.ok(Math.hypot(item.x - 700, item.y - 440) >= SIZES.button * 1.2 - 0.01);
    // The first at the top; words beside the buttons on the sides, above and below at the top and the foot.
    assert.ok(place.items[0]!.y < 440 && Math.abs(place.items[0]!.x - 700) < 0.01);
    assert.equal(place.items[0]!.side, "above");
  }
  const eight = placeRing(700, 440, widths(8), MAP, SIZES);
  assert.deepEqual(eight.items.map((item) => item.side), ["above", "right", "right", "right", "below", "left", "left", "left"]);
});

test("at an edge the ring flips into a half or a quarter ring, or a column, opening away from it", () => {
  const right = placeRing(1260, 440, widths(6), MAP, SIZES);
  assert.ok(["half", "column"].includes(right.shape));
  assert.equal(right.moved, false);
  assert.ok(rectIn(right.box, MAP));
  assert.ok(right.items.every((item) => item.x <= 1260 + 0.01), "the half ring does not open to the left");
  const top = placeRing(700, 60, widths(6), MAP, SIZES);
  assert.equal(top.shape, "half");
  assert.ok(top.items.every((item) => item.y >= 60 - 0.01));
  assert.ok(rectIn(top.box, MAP));
  const corner = placeRing(140, 800, widths(4, 70), MAP, SIZES);
  assert.ok(["half", "quarter", "column"].includes(corner.shape));
  assert.ok(rectIn(corner.box, MAP));
  assert.ok(corner.items.every((item) => item.x >= 140 - 0.01 && item.y <= 800 + 0.01), "it does not open into the corner");
  for (const place of [right, top, corner]) {
    const parts = partsOf(place);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) assert.ok(!overlapping(parts[i]!, parts[j]!));
  }
});

test("at every corner and edge of a small map it stays small and wholly inside, with nothing out of reach", () => {
  const most = SIZES.button * RADIUS_BUTTONS_AT_MOST;
  for (const map of [{ left: 0, top: 0, right: 900, bottom: 600 }, { left: 0, top: 0, right: 545, bottom: 640 }]) {
    const area = ringArea(map);
    const m = 14;
    const spots: [number, number][] = [
      [m, m], [map.right / 2, m], [map.right - m, m], [map.right - m, map.bottom / 2],
      [map.right - m, map.bottom - m], [map.right / 2, map.bottom - m], [m, map.bottom - m], [m, map.bottom / 2],
    ];
    // 8 cameras, and 30 (7 in the ring and "+23 more"); names of every length up to the longest a ring shows.
    for (const shown of [widths(8, 150), [...widths(7, 150), 60], [40, 150, 90, 150, 120, 60, 150, 60]]) {
      for (const [x, y] of spots) {
        const place = placeRing(x, y, shown, area, SIZES);
        const where = `${map.right}x${map.bottom} at ${x},${y}: ${place.shape}`;
        assert.ok(rectIn(place.box, area), `${where}: sticks out ${JSON.stringify(place.box)}`);
        assert.ok(place.radius <= most + 0.01, `${where}: radius ${place.radius}`);
        assert.ok(place.box.bottom - place.box.top <= 8 * (SIZES.button + SIZES.gap) + 2 * SIZES.labelHeight, `${where}: too tall`);
        assert.ok(noClash(partsOf(place)), `${where}: words lie on each other`);
        // Clear of the marker and its badge.
        for (const item of place.items) assert.ok(Math.hypot(item.x - x, item.y - y) >= SIZES.button * 1.2 - 0.01, `${where}: on the marker`);
      }
    }
  }
});

test("where nothing fits it is moved inside, and a line joins it to its marker", () => {
  const small: Rect = { left: 0, top: 0, right: 260, bottom: 150 };
  const place = placeRing(250, 140, widths(8, 100), small, SIZES);
  assert.equal(place.moved, true);
  assert.ok(place.box.left >= small.left - 0.5 && place.box.top >= small.top - 0.5);
  assert.ok(place.box.right <= small.right + 0.5, "pushed in on the right too");
  assert.ok(inKeepZone(250, 140, place, 250, 140), "the marker itself is in the zone");
  assert.ok(inKeepZone((place.cx + 250) / 2, (place.cy + 140) / 2, place, 250, 140), "the way to the ring is in the zone");
});

test("the ring keeps off what stands over the map: beside it, under it, above it, at any map size", () => {
  assert.deepEqual(ringArea(MAP), { left: 106, top: 46, right: 1294, bottom: 834 });
  const grow = (rect: Rect): Rect => ({ left: rect.left - CLEARANCE, top: rect.top - CLEARANCE, right: rect.right + CLEARANCE, bottom: rect.bottom + CLEARANCE });
  for (const map of [MAP, { left: 0, top: 40, right: 989, bottom: 741 }, { left: 0, top: 40, right: 640, bottom: 640 }]) {
    const width = map.right - map.left;
    const banner: Rect = { left: map.left + width * 0.3, top: map.top + 4, right: map.left + width * 0.7, bottom: map.top + 64 };
    const centre: Rect = { left: map.left + width * 0.4, top: map.bottom - 50, right: map.left + width * 0.6, bottom: map.bottom - 12 };
    const handle: Rect = { left: map.right - 90, top: map.top + 10, right: map.right - 4, bottom: map.top + 44 };
    const over = [banner, centre, handle];
    const area = ringArea(map);
    const spots: [string, number, number][] = [
      ["beside the banner", banner.right + 20, banner.top + 10], ["left of the banner", banner.left - 20, banner.top + 20],
      ["under the banner", (banner.left + banner.right) / 2, banner.bottom + 14],
      ["beside the Center button", centre.right + 18, (centre.top + centre.bottom) / 2],
      ["above the Center button", (centre.left + centre.right) / 2, centre.top - 14],
      ["under the handle", handle.left - 14, handle.bottom + 10], ["at the right edge", map.right - 12, (map.top + map.bottom) / 2],
      ["in the open", (map.left + map.right) / 2, (map.top + map.bottom) / 2],
    ];
    for (const shown of [widths(8, 150), widths(3, 120), [...widths(7, 150), 60]]) {
      for (const [name, x, y] of spots) {
        const place = placeRing(x, y, shown, area, SIZES, over);
        const where = `${map.right - map.left} px wide, ${name}, ${shown.length}: ${place.shape}`;
        assert.ok(rectIn(place.box, area), `${where}: sticks out of the map`);
        for (const thing of over) {
          assert.ok(partsOf(place).every((part) => !overlapping(part, grow(thing))), `${where}: lies on ${JSON.stringify(thing)}`);
        }
        assert.ok(noClash(partsOf(place)), `${where}: words lie on each other`);
      }
    }
  }
  // Something over the marker itself (the ring opened from the keyboard, or through a clear part of it): the
  // ring comes out from under it, joined to its marker by a line.
  const banner: Rect = { left: 500, top: 40, right: 900, bottom: 110 };
  const place = placeRing(700, 60, widths(8), ringArea(MAP), SIZES, [banner]);
  assert.ok(rectIn(place.box, ringArea(MAP)));
  assert.ok(partsOf(place).every((part) => !overlapping(part, banner)), "the ring lies under the banner");
  assert.equal(place.moved, true);
});

test("the pointer may travel from the marker to a button; elsewhere, even inside the ring's outline, it has left", () => {
  const place = placeRing(700, 440, widths(5), MAP, SIZES);
  assert.ok(inKeepZone(700, 440, place, 700, 440));
  for (const item of place.items) {
    assert.ok(inKeepZone(item.x, item.y, place, 700, 440));
    // Every step of the straight way there.
    for (let t = 0; t <= 1; t += 0.05) assert.ok(inKeepZone(700 + (item.x - 700) * t, 440 + (item.y - 440) * t, place, 700, 440));
  }
  for (const label of place.labels) assert.ok(inKeepZone(label.right + 8, (label.top + label.bottom) / 2, place, 700, 440));
  assert.ok(!inKeepZone(place.box.right + 40, 440, place, 700, 440));
  assert.ok(!inKeepZone(700, place.box.bottom + 60, place, 700, 440));
  // Inside the ring's outline but away from every button, name and the ways to them: the pointer passing by
  // is not held there. (Most of the outline is such room: the corners between the names.)
  const eight = placeRing(700, 440, widths(8), MAP, SIZES);
  let empty = 0, held = 0;
  for (let x = eight.box.left; x <= eight.box.right; x += 4) {
    for (let y = eight.box.top; y <= eight.box.bottom; y += 4) {
      const clear = { left: x - 30, top: y - 30, right: x + 30, bottom: y + 30 };
      if (partsOf(eight).some((part) => overlapping(part, clear)) || Math.hypot(x - 700, y - 440) < 60) continue;
      empty++;
      if (inKeepZone(x, y, eight, 700, 440)) held++;
    }
  }
  assert.ok(empty > 100, `only ${empty} empty points in the outline`);
  assert.equal(held, 0, "held in empty parts of the outline");
});

test("keyboard stops: those in view, the nearest the middle first, then in reading order", () => {
  const view: Rect = { left: 0, top: 0, right: 1000, bottom: 600 };
  const groups = [
    { key: "far", x: 990, y: 590 }, { key: "out", x: 1200, y: 300 }, { key: "b", x: 600, y: 300 },
    { key: "a", x: 400, y: 305 }, { key: "top", x: 500, y: 100 },
  ];
  assert.deepEqual(keyStops(groups, view, 500, 300).map((group) => group.key), ["top", "a", "b", "far"]);
  assert.deepEqual(keyStops(groups, view, 500, 300, 2).map((group) => group.key), ["a", "b"]);
});

// ---------------------------------------------------------------- gathering anything (the hazards and news use it too)

/** Points on a line, gathered with a plain rule: the lower name first. */
const gatherPoints = (points: [string, number, number][], radius = 24, wrap = Infinity) =>
  gatherNear(points, (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0), (point) => [point[1], point[2]], radius, wrap)
    .map((group) => group.members.map((member) => member[0]));

test("gathering anything: the best leads, each joins the nearest leader within the radius", () => {
  assert.deepEqual(gatherPoints([["b", 10, 0], ["a", 0, 0], ["c", 30, 0], ["d", 100, 0]]), [["a", "b"], ["c"], ["d"]]);
  // "c" is 23 px from "b" but "b" leads no group: only a group's first counts.
  assert.deepEqual(gatherPoints([["c", 33, 0], ["a", 0, 0], ["b", 50, 0]]), [["a"], ["b", "c"]]);
  // Nearer of two leaders wins.
  assert.deepEqual(gatherPoints([["a", 0, 0], ["b", 40, 0], ["c", 22, 0]]), [["a"], ["b", "c"]]);
});

test("gathering anything: the world wraps where asked, the screen does not", () => {
  const edge: [string, number, number][] = [["a", 2, 50], ["b", 1022, 50]];
  assert.deepEqual(gatherPoints(edge, 24, 1024), [["a", "b"]]);
  assert.deepEqual(gatherPoints(edge), [["a"], ["b"]]);
  // On the screen places may lie left of or above the map: still gathered.
  assert.deepEqual(gatherPoints([["a", -30, -40], ["b", -20, -45]]), [["a", "b"]]);
});

test("gathering anything: no two leaders closer than the radius, whatever the order", () => {
  const points: [string, number, number][] = Array.from({ length: 300 }, (_, i) =>
    [`p${String(i).padStart(3, "0")}`, (i * 37) % 400, (i * 53) % 300]);
  const once = gatherNear(points, (a, b) => (a[0] < b[0] ? -1 : 1), (point) => [point[1], point[2]], 24);
  for (let i = 0; i < once.length; i++) {
    for (let j = i + 1; j < once.length; j++) {
      const [a, b] = [once[i]!.head, once[j]!.head];
      assert.ok(Math.hypot(a[1] - b[1], a[2] - b[2]) >= 24);
    }
  }
  assert.equal(once.reduce((sum, group) => sum + group.members.length, 0), 300);
  const shuffled = [...points.slice(120), ...points.slice(0, 120)].reverse();
  assert.deepEqual(gatherPoints(shuffled), once.map((group) => group.members.map((member) => member[0])));
});

test("the ring's words may fall back on other words than the cameras' kinds", () => {
  assert.deepEqual(ringLabels([{ name: null, kind: "hazard" }, { name: "Quake", kind: "hazard" }], 20, () => "Natural hazard"),
    ["Natural hazard", "Quake"]);
});
