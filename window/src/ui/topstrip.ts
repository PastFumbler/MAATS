// Top strip: the live counters, the latest arrival or departure, and the clock.

import tzlookup from "@photostructure/tz-lookup";

import { bus, type Events } from "../bus";
import { isFiltering, readoutTip } from "../filterlogic";
import { wrapLon } from "../motion";
import { isPlaneFiltering, planeReadoutTip } from "../planefilterlogic";
import type { Layers } from "../protocol";
import { count, kindName, NO_VALUE } from "./format";
import { byId, watch } from "./kit";
import { setTip } from "./tooltip";
import { centreLabel, centreTip, isWideView, zoneOffsetMinutes } from "../zonelogic";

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

/** The time zone at a point, or null where the lookup cannot say (it never should on the map). */
function zoneAt(lon: number, lat: number): string | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  try {
    return tzlookup(Math.max(-90, Math.min(90, lat)), wrapLon(lon));
  } catch {
    return null;
  }
}

/** What gives way in the strip, step by step, before the clock's third time does (styles.css; fit below). */
const GIVE_WAY = ["is-centre-tight", "is-centre-tighter"] as const;

function initClock(): void {
  const utc = byId("clock-utc");
  const local = byId("clock-local");
  const localTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" });
  // The time at the middle of the map (docs/ARCHITECTURE.md, "The clock"): its zone is looked up when the map
  // comes to rest ("view"), never while it moves; the time itself ticks with the other two.
  const centre = byId("clock-centre");
  const centreName = byId("clock-centre-name");
  const centreTime = byId("clock-centre-time");
  const strip = byId("strip-top");
  const news = byId("news");
  const clock = centre.parentElement!;
  let zone: string | null = null;
  let zoneTime: Intl.DateTimeFormat | null = null;
  let label = "";
  let lat = 0;
  let wide = false;
  /** The minute the tooltip's offset was last told for (it changes with daylight saving time). */
  let toldMinute = -1;

  /**
   * The third time is the first thing in the strip to give way: shown only where it fits, that is where the
   * strip does not overflow and nothing in it but the line of news is narrower for it (the name, the counters,
   * the search, the weather and the update line keep their room). Where it does not fit so, the weather's
   * name and its "average in view" give way for it first (strip class is-centre-tight), as they do in any
   * window of 1500 pixels or less, then its words ("Overcast": is-centre-tighter), as in one of 1250 or less
   * (all of them are in the weather's tooltip); only where it does not fit even then does it go. Measured, as
   * the update line is (ui/update.ts), because that room depends on what the readouts say.
   */
  function fit(): void {
    strip.classList.remove(...GIVE_WAY);
    if (zoneTime === null) {
      centre.hidden = true;
      centre.dataset.room = "false";
      return;
    }
    const kept = [...strip.children].filter((part) => part !== news && part !== clock);
    /** With the third time hidden: the kept parts' widths, and how far the strip overflows. */
    const without = (): { widths: number[]; over: number } => {
      centre.hidden = true;
      const widths = kept.map((part) => part.getBoundingClientRect().width);
      const over = strip.scrollWidth - strip.clientWidth;
      centre.hidden = false;
      return { widths, over };
    };
    /** With it shown: no more overflow than `over`, and no kept part narrower than `widths` says. */
    const fitsBeside = (widths: readonly number[], over: number): boolean =>
      strip.scrollWidth - strip.clientWidth <= Math.max(0, over) + 1
      && kept.every((part, at) => part.getBoundingClientRect().width >= widths[at]! - 0.5);
    const plain = without();
    let fits = fitsBeside(plain.widths, plain.over);
    for (const step of GIVE_WAY) {
      if (fits) break;
      strip.classList.add(step);
      const tight = without();
      fits = fitsBeside(tight.widths, plain.over);
    }
    if (!fits) strip.classList.remove(...GIVE_WAY);
    centre.hidden = !fits;
    centre.dataset.room = String(fits);
  }
  let fitting = 0;
  const fitSoon = (): void => {
    if (fitting === 0) fitting = requestAnimationFrame(() => { fitting = 0; fit(); });
  };
  // The room changes with the window and with what the readouts say (counts, the weather, the update line).
  const watcher = new ResizeObserver(fitSoon);
  watcher.observe(strip);
  for (const part of strip.children) if (part !== clock) watcher.observe(part);

  /**
   * The tooltip, with the zone's offset now: it changes with daylight saving time, so it is told again whenever
   * the minute has changed since (whatever the seconds: a hidden window's clock ticks only now and then).
   */
  function tell(now: Date): void {
    if (zone === null) return;
    toldMinute = Math.floor(now.getTime() / 60_000);
    const tip = centreTip(zone, zoneOffsetMinutes(zone, now), wide, lat);
    if (centre.dataset.tip !== tip) setTip(centre, tip);
  }

  function place(view: Events["view"]): void {
    const found = zoneAt(view.center[0], view.center[1]);
    lat = view.center[1];
    wide = isWideView(view.bbox);
    centre.dataset.wide = String(wide);
    if (found !== zone) {
      zone = found;
      try {
        zoneTime = zone === null ? null : new Intl.DateTimeFormat("en-GB", { timeStyle: "medium", timeZone: zone });
      } catch {
        // A zone this browser does not know: no third time rather than a wrong one.
        zoneTime = null;
      }
      centre.dataset.zone = zoneTime ? zone ?? "" : "";
    }
    const now = new Date();
    if (zoneTime) centreTime.textContent = zoneTime.format(now);
    tell(now);
    // Its room is measured again only when its word changes (or it comes or goes): a "view" comes a few times a
    // second while the map follows a ship, and the time's own digits are all as wide. The strip's other changes
    // (the window, the readouts) the watcher above sees.
    const word = zone && zoneTime ? centreLabel(zone, lat) : "";
    if (word !== label) {
      label = word;
      centreName.textContent = word;
      fit();
    }
  }

  function tick(): void {
    const now = new Date();
    utc.textContent = utcTime.format(now);
    local.textContent = localTime.format(now);
    if (zoneTime) {
      centreTime.textContent = zoneTime.format(now);
      if (Math.floor(now.getTime() / 60_000) !== toldMinute) tell(now);
    }
    // Aim just past the next whole second so the clock never skips one.
    setTimeout(tick, 1000 - now.getMilliseconds() + 5);
  }
  watch("view", place);
  tick();
}

export function initTopStrip(): void {
  initCounters();
  initNews();
  initClock();
}
