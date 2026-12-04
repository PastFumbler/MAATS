// Top strip: the live counters, the latest arrival or departure, and the clock.

import { bus, type Events } from "../bus";
import { isFiltering, readoutTip } from "../filterlogic";
import { isPlaneFiltering, planeReadoutTip } from "../planefilterlogic";
import type { Layers } from "../protocol";
import { count, kindName, NO_VALUE } from "./format";
import { byId, watch } from "./kit";
import { setTip } from "./tooltip";

type CountName = "ships" | "shipsInView" | "planes" | "planesInView";
const COUNTERS: readonly { layer: keyof Layers; names: readonly CountName[] }[] = [
  { layer: "ships", names: ["ships", "shipsInView"] },
  { layer: "planes", names: ["planes", "planesInView"] },
];

function initCounters(): void {
  const strip = byId("strip-top");
  const outputs = new Map<CountName, HTMLElement>();
  for (const output of strip.querySelectorAll<HTMLElement>("output[data-count]")) {
    outputs.set(output.dataset.count as CountName, output);
  }
  // While a ship filter is set, the Ships readout counts only the ships that
  // pass: its word "known" says "filtered", and its tip says of how many.
  const shipsOutput = outputs.get("ships");
  const shipsWord = shipsOutput?.nextElementSibling as HTMLElement | null | undefined;
  const shipsTip = shipsOutput?.dataset.tip ?? "";
  // The same for the Planes readout and the plane filter.
  const planesOutput = outputs.get("planes");
  const planesWord = planesOutput?.nextElementSibling as HTMLElement | null | undefined;
  const planesTip = planesOutput?.dataset.tip ?? "";

  function render(): void {
    const layers = bus.latest("state")?.layers;
    const counts = bus.latest("fleet:counts");
    for (const { layer, names } of COUNTERS) {
      const on = layers?.[layer] ?? false;
      strip.querySelector(`.readout[data-layer="${layer}"]`)?.classList.toggle("is-on", on);
      for (const name of names) {
        const output = outputs.get(name);
        // A layer that is off has no count, which is not the same as a count of zero.
        if (output) output.textContent = on && counts ? count(counts[name]) : NO_VALUE;
      }
    }
    const filtering = (layers?.ships ?? false) && isFiltering(bus.latest("ship-filter:set") ?? {});
    if (shipsWord) {
      const word = filtering ? "filtered" : "known";
      if (shipsWord.textContent !== word) shipsWord.textContent = word;
    }
    if (shipsOutput) {
      const tip = filtering && counts ? readoutTip(counts.ships, counts.shipsHeld ?? counts.ships) : shipsTip;
      if (shipsOutput.dataset.tip !== tip) setTip(shipsOutput, tip);
    }
    const planesFiltering = (layers?.planes ?? false) && isPlaneFiltering(bus.latest("plane-filter:set") ?? {});
    if (planesWord) {
      const word = planesFiltering ? "filtered" : "known";
      if (planesWord.textContent !== word) planesWord.textContent = word;
    }
    if (planesOutput) {
      const tip = planesFiltering && counts ? planeReadoutTip(counts.planes, counts.planesHeld ?? counts.planes) : planesTip;
      if (planesOutput.dataset.tip !== tip) setTip(planesOutput, tip);
    }
  }

  watch("state", render);
  watch("fleet:counts", render);
  watch("ship-filter:set", render);
  watch("plane-filter:set", render);
  render();
}

const utcTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium", timeZone: "UTC" });
/** How long the newest line of news stays lit, in milliseconds. */
const NEWS_FRESH_MS = 4000;
/**
 * A line of news stays at least this long before the next one replaces it.
 * Real feeds can bring several a second; a line that changes that fast cannot
 * be read. Of those that arrive meanwhile only the newest is shown.
 */
const NEWS_HOLD_MS = 4000;
/**
 * A line nothing has replaced is taken away after this long. It names one
 * object at one moment; minutes later, with the map somewhere else, it reads
 * as noise.
 */
const NEWS_SHOWN_MS = 30000;

function initNews(): void {
  const line = byId("news");
  const time = byId("news-time");
  const text = byId("news-text");
  let dimTimer = 0;
  let hideTimer = 0;
  let shownAt = -Infinity;
  let waiting: Events["fleet:news"] | null = null;
  let waitTimer = 0;

  function show(news: Events["fleet:news"]): void {
    shownAt = performance.now();
    time.textContent = utcTime.format(new Date(news.at * 1000));
    text.textContent = `${kindName(news.kind)} ${news.name ?? news.id.slice(2).toUpperCase()} `
      + (news.what === "appeared" ? "appeared" : "left the picture");
    line.hidden = false;
    line.classList.add("is-fresh");
    clearTimeout(dimTimer);
    dimTimer = window.setTimeout(() => line.classList.remove("is-fresh"), NEWS_FRESH_MS);
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => { line.hidden = true; }, NEWS_SHOWN_MS);
  }

  bus.on("fleet:news", (news) => {
    const wait = shownAt + NEWS_HOLD_MS - performance.now();
    if (wait <= 0 && !waitTimer) {
      show(news);
      return;
    }
    waiting = news;
    waitTimer ||= window.setTimeout(() => {
      waitTimer = 0;
      if (waiting) show(waiting);
      waiting = null;
    }, Math.max(0, wait));
  });
  // With every layer off there is no picture for the news to be about.
  watch("state", (state) => {
    if (state.layers.ships || state.layers.planes) return;
    line.hidden = true;
    waiting = null;
  });
}

function initClock(): void {
  const utc = byId("clock-utc");
  const local = byId("clock-local");
  const localTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" });

  function tick(): void {
    const now = new Date();
    utc.textContent = utcTime.format(now);
    local.textContent = localTime.format(now);
    // Aim just past the next whole second so the clock never skips one.
    setTimeout(tick, 1000 - now.getMilliseconds() + 5);
  }
  tick();
}

export function initTopStrip(): void {
  initCounters();
  initNews();
  initClock();
}
