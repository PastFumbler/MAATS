// The news topics the user ticks (docs/ARCHITECTURE.md, "News on the map: what
// shows when, topics, read pins"): ONE state for the News tab's tick boxes,
// the Settings panel's and the map. An item shows when any of its tags is
// ticked. Remembered between starts as the setting `news_topics_off` (the
// topics UNticked, so that a topic added later is ticked), saved half a
// second after the last tick; the list and the map follow every tick at once
// through the bus event "news:topics".

import { api } from "../api";
import { bus } from "../bus";
import { cleanTopicsOff, switchTopic, TAG_LABELS } from "../newslogic";
import { NEWS_TAGS } from "../protocol";
import type { NewsTag } from "../protocol";
import { el } from "./kit";

/** A tick is saved this long after the last one: a few quick ticks make one save. */
const SAVE_AFTER_MS = 500;

let off: NewsTag[] = [];
/** The topics of the settings have been taken in (once, from the first state). */
let started = false;
let saveTimer = 0;
/** When this window last changed the topics (performance.now()). */
let changedAt = -Infinity;
/** For this long after a tick here, a state still on its way from an earlier save cannot undo it. */
const OWN_CHANGE_MS = 3000;

/** The topics unticked now. */
export function topicsOff(): NewsTag[] {
  return off;
}

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = 0;
  bus.emit("settings:set", { news_topics_off: off });
}

/** A new set of unticked topics: on the list and the map at once, saved a moment later. */
export function setTopicsOff(next: readonly NewsTag[]): void {
  const clean = cleanTopicsOff(next);
  if (clean.join() === off.join()) return;
  off = clean;
  changedAt = performance.now();
  bus.emit("news:topics", { off });
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, SAVE_AFTER_MS);
}

/** One topic ticked or unticked. */
export function setTopic(tag: NewsTag, on: boolean): void {
  setTopicsOff(switchTopic(off, tag, on));
}

/** "All" (every topic ticked) or "None". */
export function setAllTopics(on: boolean): void {
  setTopicsOff(on ? [] : [...NEWS_TAGS]);
}

/**
 * Twelve tick boxes, one per topic in the fixed order, and "All" and "None",
 * put into `holder` once and afterwards only brought up to date (so that the
 * keyboard keeps its place). `counts`: how many items held carry each topic,
 * or null to show none; a topic with no items stays, greyed.
 */
export function showTopicBoxes(holder: HTMLElement, counts: ReadonlyMap<NewsTag, number> | null): void {
  if (!holder.querySelector("input[data-tag]")) {
    const boxes = NEWS_TAGS.map((tag) => {
      const label = el("label", "news-topic");
      label.dataset.tag = tag;
      const box = el("input");
      box.type = "checkbox";
      box.dataset.tag = tag;
      label.append(box, el("span", "news-topic-name", TAG_LABELS[tag]), " ", el("span", "news-topic-count"));
      return label;
    });
    const all = el("div", "news-topic-all");
    for (const [which, words] of [["all", "All"], ["none", "None"]] as const) {
      const button = el("button", "news-topic-button", words);
      button.type = "button";
      button.dataset.topics = which;
      all.append(button);
    }
    holder.replaceChildren(...boxes, all);
    holder.addEventListener("change", (event) => {
      const box = event.target instanceof HTMLInputElement ? event.target : null;
      const tag = box?.dataset.tag;
      if (box && tag && (NEWS_TAGS as readonly string[]).includes(tag)) setTopic(tag as NewsTag, box.checked);
    });
    holder.addEventListener("click", (event) => {
      const which = event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-topics]")?.dataset.topics : undefined;
      if (which === "all" || which === "none") setAllTopics(which === "all");
    });
  }
  for (const box of holder.querySelectorAll<HTMLInputElement>("input[data-tag]")) {
    const tag = box.dataset.tag as NewsTag;
    const ticked = !off.includes(tag);
    if (box.checked !== ticked) box.checked = ticked;
    const label = box.parentElement!;
    const count = label.querySelector<HTMLElement>(".news-topic-count")!;
    const n = counts?.get(tag) ?? 0;
    const words = counts ? String(n) : "";
    if (count.textContent !== words) count.textContent = words;
    label.dataset.empty = String(counts !== null && n === 0);
  }
  for (const button of holder.querySelectorAll<HTMLButtonElement>("[data-topics]")) {
    button.disabled = button.dataset.topics === "all" ? off.length === 0 : off.length === NEWS_TAGS.length;
  }
}

export function initNewsTopics(): void {
  bus.emit("news:topics", { off });
  bus.on("state", (state) => {
    const stored = cleanTopicsOff(state.settings.news_topics_off);
    // The first state brings what was saved; later, a change made elsewhere (another
    // window) is taken in, unless a tick of this one is still waiting to be saved.
    if (started && (saveTimer !== 0 || performance.now() - changedAt < OWN_CHANGE_MS)) return;
    started = true;
    if (stored.join() === off.join()) return;
    off = stored;
    bus.emit("news:topics", { off });
  });
  // The window closes (or reloads) within half a second of a tick: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    if (saveTimer === 0) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    api.saveSettingsOnLeave({ news_topics_off: off });
  });
}
