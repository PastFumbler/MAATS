// Tests of the rules of the first-open tour. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Box, Size } from "./tourlogic";
import {
  clampStep, countWords, GAP, KEY_HELP, keysWords, LOOKS, MARGIN, NO_MAP_WORDS, nextWords, opensByItself, overlap, placeCard,
  RING_PAD, ringBox, STEPS, stepWords, unionBox,
} from "./tourlogic";

test("eight steps, in the decided order, each with its title and words", () => {
  assert.deepEqual(STEPS.map((step) => step.id),
    ["welcome", "layers", "search", "tracking", "maps", "filters", "settings", "keys"]);
  for (const step of STEPS) {
    assert.ok(step.title.length > 0 && step.words.length > 0, step.id);
    for (const line of step.words) assert.ok(line.length > 10 && line.length < 260, `${step.id}: ${line}`);
  }
  assert.equal(new Set(STEPS.map((step) => step.id)).size, STEPS.length);
});

test("every step but the welcome points at a control of the page; the welcome stands in the middle", () => {
  const targets = Object.fromEntries(STEPS.map((step) => [step.id, step.targets]));
  assert.deepEqual(targets.welcome, []);
  assert.deepEqual(targets.layers, ["#toolbar-left"]);
  // The search box too, while it is open: the card stands off it and its help line.
  assert.deepEqual(targets.search, ["#search", "#search-box"]);
  assert.deepEqual(targets.tracking, ["#map"]);
  assert.ok(targets.maps!.includes("#maps-open") && targets.maps!.includes("#no-map"));
  assert.deepEqual(targets.filters, ["#ship-filter-open", "#plane-filter-open"]);
  assert.deepEqual(targets.settings, ["#settings-open"]);
  assert.deepEqual(targets.keys, ["#settings-open"]);
  assert.equal(STEPS[0]!.placing, "middle");
  assert.equal(STEPS.find((step) => step.id === "tracking")!.placing, "inside-top");
  assert.deepEqual(STEPS.map((step) => step.extra), ["none", "none", "none", "none", "maps", "none", "none", "keys"]);
});

test("the counter and the forward button's words", () => {
  assert.equal(countWords(0), "Step 1 of 8");
  assert.equal(countWords(7), "Step 8 of 8");
  assert.equal(nextWords(0), "Next");
  assert.equal(nextWords(6), "Next");
  assert.equal(nextWords(7), "Done");
});

test("the Maps step says first that no map is installed, only when none is", () => {
  const maps = STEPS.find((step) => step.id === "maps")!;
  const shown = maps.words.map((line) => line.replace(LOOKS, "key 1"));
  assert.deepEqual(stepWords(maps, true), shown);
  assert.deepEqual(stepWords(maps, false), [NO_MAP_WORDS, ...shown]);
  assert.match(NO_MAP_WORDS, /^No map is installed yet/);
  // The other steps do not change.
  const layers = STEPS.find((step) => step.id === "layers")!;
  assert.deepEqual(stepWords(layers, false), [...layers.words]);
  // The words handed out are a copy: changing them changes no step.
  stepWords(layers, true).push("changed");
  assert.equal(layers.words.length, 2);
});

test("the Maps step names the keys of the looks the toolbar shows: key 1, keys 1 and 2, keys 1, 2, 5 and 6", () => {
  assert.equal(keysWords(["1"]), "key 1");
  assert.equal(keysWords(["1", "2"]), "keys 1 and 2");
  assert.equal(keysWords(["1", "5"]), "keys 1 and 5");
  assert.equal(keysWords(["1", "2", "5", "6"]), "keys 1, 2, 5 and 6");
  assert.equal(keysWords([]), "key 1", "Operations is always there");
  const maps = STEPS.find((step) => step.id === "maps")!;
  assert.equal(stepWords(maps, true, ["1"])[0], "Choose how the map looks here (key 1).");
  assert.equal(stepWords(maps, true, ["1", "2"])[0], "Choose how the map looks here (keys 1 and 2).");
  assert.equal(stepWords(maps, true, ["1", "2", "5", "6"])[0], "Choose how the map looks here (keys 1, 2, 5 and 6).");
  assert.equal(stepWords(maps, false, ["1"])[1], "Choose how the map looks here (key 1).");
  // No step's words show the stand-in.
  for (const step of STEPS) {
    for (const line of stepWords(step, false, ["1", "5"])) assert.ok(!line.includes(LOOKS), `${step.id}: ${line}`);
  }
});

test("the search step says when ships, planes and places are found", () => {
  const search = STEPS.find((step) => step.id === "search")!.words.join(" ");
  assert.match(search, /Ships and planes are found while their layer is on\./);
  assert.match(search, /Places need the free place lists \(Settings, Data\)\./);
});

test("the two key lines read alike", () => {
  assert.deepEqual(KEY_HELP.map((help) => help.adds), ["adds more ships at once.", "adds Windy's cameras."]);
});

test("the words say what was decided: layers fetch nothing until on, the keys and where to get them", () => {
  const all = (id: string) => STEPS.find((step) => step.id === id)!.words.join(" ");
  assert.match(all("layers"), /Nothing is fetched from the internet until you switch a layer on\./);
  assert.match(all("search"), /place/);
  assert.match(all("tracking"), /Center button/);
  assert.match(all("tracking"), /press T/);
  assert.match(all("tracking"), /Esc stops tracking/);
  assert.match(all("settings"), /, key/);
  const [openwaters, windy] = KEY_HELP;
  assert.equal(openwaters!.link, "openwaters-token-page");
  assert.match(openwaters!.how, /starts with ak1\./);
  assert.match(openwaters!.how, /Test and save/);
  assert.match(openwaters!.how, /No account needed/);
  assert.equal(windy!.link, "windy-keys");
  assert.match(windy!.how, /api\.windy\.com\/keys/);
  // No marketing words.
  for (const words of [...STEPS.flatMap((step) => step.words), ...KEY_HELP.flatMap((help) => [help.how, help.adds])]) {
    assert.doesNotMatch(words, /amazing|powerful|seamless|cutting-edge|!|unlock/i, words);
  }
});

test("it opens by itself only when the engine offers it and it was never seen, once per page", () => {
  const state = (tour_auto: boolean | undefined, tour_seen: boolean | undefined) =>
    ({ tour_auto, settings: { map_style: "ops", chart: "none", units: "metric", tour_seen } } as const);
  assert.equal(opensByItself(state(true, false), false), true);
  assert.equal(opensByItself(state(true, false), true), false);
  assert.equal(opensByItself(state(true, true), false), false);
  assert.equal(opensByItself(state(false, false), false), false);
  // An older engine that sends neither, or only one of them: never.
  assert.equal(opensByItself(state(undefined, undefined), false), false);
  assert.equal(opensByItself(state(true, undefined), false), false);
  assert.equal(opensByItself(state(undefined, false), false), false);
  assert.equal(opensByItself(undefined, false), false);
});

test("a step number stays inside the tour", () => {
  assert.equal(clampStep(-1), 0);
  assert.equal(clampStep(3.7), 3);
  assert.equal(clampStep(99), STEPS.length - 1);
  assert.equal(clampStep(Number.NaN), 0);
});

test("the union of the targets that can be seen, the ring and overlaps", () => {
  assert.equal(unionBox([]), null);
  assert.equal(unionBox([{ left: 5, top: 5, width: 0, height: 10 }]), null);
  assert.deepEqual(unionBox([{ left: 10, top: 20, width: 30, height: 40 }, { left: 0, top: 50, width: 5, height: 5 },
    { left: 900, top: 900, width: 0, height: 0 }]), { left: 0, top: 20, width: 40, height: 40 });
  assert.deepEqual(ringBox({ left: 10, top: 10, width: 20, height: 20 }, { width: 100, height: 100 }),
    { left: 10 - RING_PAD, top: 10 - RING_PAD, width: 20 + 2 * RING_PAD, height: 20 + 2 * RING_PAD });
  // Cut to the window.
  assert.deepEqual(ringBox({ left: 0, top: 0, width: 100, height: 100 }, { width: 100, height: 100 }),
    { left: 0, top: 0, width: 100, height: 100 });
  assert.equal(overlap({ left: 0, top: 0, width: 10, height: 10 }, { left: 10, top: 0, width: 10, height: 10 }), 0);
  assert.equal(overlap({ left: 0, top: 0, width: 10, height: 10 }, { left: 5, top: 5, width: 10, height: 10 }), 25);
});

// The page's layout at the two window sizes the tour must fit, roughly as headless Edge lays it out
// (13 px to the rem: toolbars 78 px wide, top strip 34 px, bottom strip 27 px).
function layout(view: Size): Record<string, Box> {
  const bar = 78, top = 34, foot = 27;
  return {
    map: { left: bar, top, width: view.width - 2 * bar, height: view.height - top - foot },
    "#toolbar-left": { left: 0, top, width: bar, height: view.height - top - foot },
    "#search": { left: 330, top: 4, width: 90, height: 26 },
    "#maps": { left: view.width - bar, top: top + 10, width: bar, height: 300 },
    "#ship-filter-open": { left: 6, top: top + 70, width: 66, height: 24 },
    "#plane-filter-open": { left: 6, top: top + 150, width: 66, height: 24 },
    "#settings-open": { left: view.width - bar, top: view.height - foot - 60, width: bar, height: 56 },
  };
}

const TARGET_OF: Record<string, string> = {
  layers: "#toolbar-left", search: "#search", maps: "#maps", settings: "#settings-open", keys: "#settings-open",
};

for (const view of [{ width: 1000, height: 560 }, { width: 1366, height: 768 }]) {
  test(`at ${view.width} x ${view.height} every card is inside the window and never on its ring`, () => {
    const boxes = layout(view);
    for (const step of STEPS) {
      for (const card of [{ width: 299, height: 180 }, { width: 299, height: 300 }, { width: 299, height: 420 }]) {
        let target: Box | null = null;
        if (step.id === "tracking") target = boxes.map!;
        else if (step.id === "filters") target = unionBox([boxes["#ship-filter-open"]!, boxes["#plane-filter-open"]!]);
        else if (TARGET_OF[step.id]) target = boxes[TARGET_OF[step.id]!]!;
        const ring = target && ringBox(target, view);
        const at = placeCard(view, card, ring, step, boxes.map!);
        const placed = { ...at, ...card };
        const where = `${step.id} ${card.height}: ${JSON.stringify(at)}`;
        assert.ok(at.left >= MARGIN && at.left + card.width <= view.width - MARGIN, `sideways: ${where}`);
        assert.ok(at.top >= MARGIN && at.top + card.height <= view.height - MARGIN, `up or down: ${where}`);
        if (ring && step.placing === "beside") assert.equal(overlap(placed, ring), 0, `on the ring: ${where}`);
        if (step.id === "layers" || step.id === "filters") assert.equal(at.side, "right", where);
        if (step.id === "maps" || step.id === "settings" || step.id === "keys") assert.equal(at.side, "left", where);
        if (step.id === "search") assert.equal(at.side, "below", where);
        if (step.id === "welcome") assert.equal(at.side, "middle", where);
        if (step.id === "tracking") {
          assert.equal(at.side, "inside");
          assert.ok(at.left >= boxes.map!.left && at.left + card.width <= boxes.map!.left + boxes.map!.width, where);
        }
      }
    }
  });
}

// The panels a step may lead the user to open, as headless Edge lays them out (13 px to the rem).
function panels(view: Size): Record<string, Box> {
  const bar = 78, top = 34, foot = 27;
  const settingsWidth = Math.min(442, view.width - 2 * bar - 13);
  return {
    settings: { left: view.width - bar - settingsWidth, top, width: settingsWidth, height: view.height - top - foot },
    filter: { left: bar + 6.5, top: top + 6.5, width: 286, height: view.height - top - foot - 13 },
  };
}

for (const view of [{ width: 1000, height: 560 }, { width: 1366, height: 768 }]) {
  test(`at ${view.width} x ${view.height} the card stands off an open panel and still off its ring`, () => {
    const boxes = layout(view);
    const open = panels(view);
    for (const card of [{ width: 299, height: 180 }, { width: 299, height: 300 }, { width: 299, height: 420 }]) {
      const check = (id: string, panel: Box, target: Box | null, side: string) => {
        const step = STEPS.find((one) => one.id === id)!;
        const ring = target && ringBox(target, view);
        const at = placeCard(view, card, ring, step, boxes.map!, [panel]);
        const placed = { ...at, ...card };
        const where = `${id} ${card.height} with a panel at ${JSON.stringify(panel)}: ${JSON.stringify(at)}`;
        assert.ok(at.left >= MARGIN && at.left + card.width <= view.width - MARGIN, `sideways: ${where}`);
        assert.ok(at.top >= MARGIN && at.top + card.height <= view.height - MARGIN, `up or down: ${where}`);
        assert.equal(overlap(placed, panel), 0, `on the panel: ${where}`);
        if (ring && step.placing === "beside") assert.equal(overlap(placed, ring), 0, `on the ring: ${where}`);
        assert.equal(at.side, side, where);
      };
      // Settings (or the Map library) opened from the Maps step, the gear, or the last step.
      check("maps", open.settings!, boxes["#maps"]!, "left");
      check("settings", open.settings!, boxes["#settings-open"]!, "left");
      check("keys", open.settings!, boxes["#settings-open"]!, "left");
      // The ship filter opened from the Filters step: the card stands past it, on the map.
      check("filters", open.filter!,
        unionBox([boxes["#ship-filter-open"]!, boxes["#plane-filter-open"]!]), "right");
      // Settings left open under the welcome or the tracking step: the card moves sideways off it.
      check("welcome", open.settings!, null, "middle");
      check("tracking", open.settings!, boxes.map!, "inside");
      const inMap = placeCard(view, card, ringBox(boxes.map!, view), STEPS[3]!, boxes.map!, [open.settings!]);
      assert.ok(inMap.left >= boxes.map!.left, "the tracking card left the map");
    }
  });
}

test("the search step's ring takes in the open box: the card stands below the box, off its help line", () => {
  for (const view of [{ width: 1000, height: 560 }, { width: 1366, height: 768 }]) {
    const boxes = layout(view);
    const box = { left: 324, top: 4, width: 416, height: 120 };
    const ring = ringBox(unionBox([boxes["#search"]!, box])!, view);
    for (const card of [{ width: 299, height: 180 }, { width: 299, height: 300 }]) {
      const at = placeCard(view, card, ring, STEPS[2]!, boxes.map!);
      assert.equal(at.side, "below");
      assert.equal(overlap({ ...at, ...card }, box), 0);
      assert.ok(at.top >= box.top + box.height + GAP);
    }
  }
});

test("with no room off a panel, the card still stays inside the window and off the ring first", () => {
  const view = { width: 1000, height: 560 };
  const area = { left: 78, top: 34, width: 844, height: 499 };
  const ring = { left: 922, top: 400, width: 78, height: 64 };
  // A panel over nearly the whole window.
  const panel = { left: 20, top: 20, width: 900, height: 520 };
  const card = { width: 299, height: 300 };
  const at = placeCard(view, card, ring, { sides: ["left", "above"], placing: "beside" }, area, [panel]);
  assert.ok(at.left >= MARGIN && at.left + card.width <= view.width - MARGIN);
  assert.ok(at.top >= MARGIN && at.top + card.height <= view.height - MARGIN);
  assert.equal(overlap({ ...at, ...card }, ring), 0);
  // The middle: kept where it was when neither side has room.
  const middle = placeCard(view, card, null, { sides: [], placing: "middle" }, area, [panel]);
  assert.ok(middle.left >= MARGIN && middle.top >= MARGIN);
  // A panel with no size counts for nothing.
  assert.deepEqual(placeCard(view, card, ring, STEPS[6]!, area, [{ left: 0, top: 0, width: 0, height: 0 }]),
    placeCard(view, card, ring, STEPS[6]!, area));
});

test("beside a ring the card keeps its gap, and takes the next side when the first has no room", () => {
  const view = { width: 1000, height: 560 };
  const card = { width: 300, height: 200 };
  const area = { left: 78, top: 34, width: 844, height: 499 };
  const ring = { left: 20, top: 200, width: 60, height: 40 };
  const right = placeCard(view, card, ring, { sides: ["right"], placing: "beside" }, area);
  assert.deepEqual(right, { left: 80 + GAP, top: 120, side: "right" });
  // No room on the left of a ring at the left edge: the next side that has room.
  const fallback = placeCard(view, card, ring, { sides: ["left"], placing: "beside" }, area);
  assert.equal(fallback.side, "right");
  // No room anywhere: the place that covers the least of the ring, inside the window.
  const huge = placeCard(view, { width: 980, height: 540 }, { left: 400, top: 200, width: 200, height: 100 },
    { sides: ["left"], placing: "beside" }, area);
  assert.ok(huge.left >= 0 && huge.top >= 0);
});
