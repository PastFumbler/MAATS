// The From satellites card (docs/ARCHITECTURE.md, "From satellites"): over the
// bottom right of the map, opened and folded by its button in the bottom strip
// (#space-button, a dot for each layer that is on) or the key K. Its four
// switches (Live clouds, Fire hot spots, Volcanic ash, Aurora) are the four
// layers, all off at first and remembered (net.ts saves them); the Aurora's
// option "Where long-range radio fades" is the setting aurora_radio. Under
// each switch that is on: its time, its legend and its notes; at the foot,
// the credits of what is on. Every word is put in with textContent. The card
// re-words its age lines every 30 seconds, only while a layer is on.

import { bus } from "../bus";
import {
  AURORA_LABELS, AURORA_STEPS, auroraWords, cloudWords, creditWords, FIRE_RIM, FRP_STEPS, NO_SPACE, RADIO_LABELS,
  RADIO_STEPS, radioWords, SPACE_LAYERS, spaceAny, stepsGradient, troubleWords, utcClock, WORDS,
} from "../fromspacelogic";
import type { SpaceAnswer, SpaceLayer, SpaceStep } from "../fromspacelogic";
import { ago } from "./format";
import { byId, el, watch } from "./kit";
import { saveSettingsNow } from "../net";

const AGE_EVERY_MS = 30_000;
const NAMES: Record<SpaceLayer, string> = { clouds: WORDS.clouds, fires: WORDS.fires, ash: WORDS.ash, aurora: WORDS.aurora };

/** The 30-second timer that re-words the age lines; it exists only while a layer is on. */
let ageTimer: number | undefined;
let toggleCard: (focus: boolean) => void = () => undefined;
let foldCard: () => boolean = () => false;

/** The age timer's id, or null while none runs (for the tests: window.__maats.space().timers). */
export function spaceAgeTimer(): number | null {
  return ageTimer ?? null;
}

/** K: the card opens (the keyboard on its first switch) or folds. */
export function toggleSpaceCard(): void {
  toggleCard(true);
}

/** Esc with the keyboard in the open card: it folds, the keyboard back on its button. True if it did. */
export function foldSpace(): boolean {
  return foldCard();
}

function switchButton(words: string, sub = false): HTMLButtonElement {
  const button = el("button", sub ? "space-switch space-sub" : "space-switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", "false");
  const track = el("span", "switch-track");
  track.setAttribute("aria-hidden", "true");
  button.append(el("span", "space-name", words), track);
  return button;
}

function legend(title: string, steps: readonly SpaceStep[], labels: readonly string[]): HTMLElement {
  const box = el("div", "space-legend");
  const bar = el("div", "space-bar");
  bar.style.backgroundImage = stepsGradient(steps);
  bar.setAttribute("aria-hidden", "true");
  const ticks = el("div", "space-ticks");
  ticks.append(...labels.map((label) => el("span", "", label)));
  box.append(el("span", "space-legend-title", title), bar, ticks);
  return box;
}

/** The fire power legend (S15 .. S19): a dot of each step's colour and size, and its words. */
function fireLegend(): HTMLElement {
  const box = el("div", "space-legend space-fire-legend");
  const list = el("ul", "space-steps");
  for (const step of FRP_STEPS) {
    const item = el("li");
    const dot = el("span", "space-fire-dot");
    dot.setAttribute("aria-hidden", "true");
    const size = `${(2 * step.radius + 2) / 16}rem`;
    dot.style.width = dot.style.height = size;
    dot.style.background = `rgb(${step.colour.join(", ")})`;
    dot.style.borderColor = `rgb(${FIRE_RIM.join(", ")})`;
    item.append(dot, el("span", "", step.words));
    list.append(item);
  }
  box.append(el("span", "space-legend-title", WORDS.firePower), list);
  return box;
}

interface Line { text: string; warn?: boolean }

/** A box of lines, rebuilt only when what it says changes. */
function putLines(box: HTMLElement, lines: readonly Line[]): void {
  const key = lines.map((line) => `${line.warn ? "!" : ""}${line.text}`).join("\n");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...lines.map((line) => {
    const made = el("p", "space-line", line.text);
    if (line.warn) made.dataset.warn = "true";
    return made;
  }));
}

interface Row { layer: SpaceLayer; button: HTMLButtonElement; more: HTMLElement; lines: HTMLElement }

export function initSpaceCard(): void {
  const card = byId("space");
  const opener = byId<HTMLButtonElement>("space-button");
  const dots = byId("space-dots");
  const body = byId("space-body");
  const fold = byId<HTMLButtonElement>("space-fold");
  const rowsBox = byId("space-rows");
  const credit = byId("space-credit");

  const rows: Row[] = SPACE_LAYERS.map((layer) => {
    const row = el("div", "space-row");
    row.dataset.layer = layer;
    const button = switchButton(NAMES[layer]);
    button.dataset.space = layer;
    const more = el("div", "space-more");
    more.hidden = true;
    const lines = el("div", "space-lines");
    lines.id = `space-lines-${layer}`;
    more.append(lines);
    row.append(button, more);
    rowsBox.append(row);
    button.addEventListener("click", () => {
      const state = bus.latest("state");
      if (state) bus.emit("layers:set", { [layer]: state.layers[layer] !== true });
    });
    return { layer, button, more, lines };
  });
  const byLayer = Object.fromEntries(rows.map((row) => [row.layer, row])) as Record<SpaceLayer, Row>;

  // Each row's own notes and legends, made once.
  byLayer.clouds.more.append(el("p", "space-note", WORDS.cloudNote));
  byLayer.fires.more.append(fireLegend(), el("p", "space-note", WORDS.fireNote), el("p", "space-note", WORDS.fireLow));
  byLayer.ash.more.append(el("p", "space-note", WORDS.ashNote), el("p", "space-note", WORDS.ashClick));
  byLayer.aurora.more.append(legend(WORDS.auroraLegend, AURORA_STEPS, AURORA_LABELS));
  const radioButton = switchButton(WORDS.radio, true);
  radioButton.dataset.space = "radio";
  const radioMore = el("div", "space-more space-radio");
  radioMore.hidden = true;
  const radioLine = el("div", "space-lines");
  radioLine.id = "space-lines-radio";
  radioMore.append(radioLine, legend("Highest frequency that may fade", RADIO_STEPS, RADIO_LABELS));
  byLayer.aurora.more.append(radioButton, radioMore);
  /** The radio option as just pressed, until the saved settings say so. */
  let radioWish: boolean | null = null;
  radioButton.addEventListener("click", () => {
    const now = radioWish ?? bus.latest("state")?.settings.aurora_radio === true;
    const wish = !now;
    radioWish = wish;
    // Not saved (the engine refused, or could not be reached): the switch goes back to what is saved.
    saveSettingsNow({ aurora_radio: wish }).catch((error: unknown) => {
      console.error("could not save the radio option", error);
      if (radioWish === wish) {
        radioWish = null;
        render();
      }
    });
    render();
  });

  const isOpen = (): boolean => card.dataset.open === "true";
  function setOpen(open: boolean, focus: boolean): void {
    card.dataset.open = String(open);
    body.hidden = !open;
    opener.setAttribute("aria-expanded", String(open));
    if (open && focus) rows[0]!.button.focus();
    if (!open && focus) opener.focus();
  }
  toggleCard = (focus) => setOpen(!isOpen(), focus);
  foldCard = () => {
    if (!isOpen() || !card.contains(document.activeElement)) return false;
    setOpen(false, true);
    return true;
  };
  opener.addEventListener("click", () => setOpen(!isOpen(), true));
  fold.addEventListener("click", () => setOpen(false, true));

  function render(): void {
    const state = bus.latest("state");
    const layers = state?.layers;
    const answer: SpaceAnswer = bus.latest("space") ?? NO_SPACE;
    const nowSeconds = Date.now() / 1000;
    const on = (layer: SpaceLayer): boolean => layers?.[layer] === true;

    for (const row of rows) {
      const shown = on(row.layer);
      row.button.setAttribute("aria-checked", String(shown));
      if (row.more.hidden === shown) row.more.hidden = !shown;
      // A switch that is on is described by its time line (a screen reader reads both together).
      if (shown) row.button.setAttribute("aria-describedby", row.lines.id);
      else row.button.removeAttribute("aria-describedby");
    }

    // Live clouds: each satellite's picture time, how old, the gap.
    if (on("clouds")) {
      const clouds = answer.clouds;
      const lines = clouds.on ? cloudWords(clouds, nowSeconds) : [clouds.trouble || WORDS.loading];
      const warns = (text: string): boolean => clouds.trouble !== "" && text.startsWith(clouds.trouble);
      putLines(byLayer.clouds.lines, lines.map((text) => ({ text, warn: warns(text) })));
    }

    // Fire hot spots: how many, and the newest.
    if (on("fires")) {
      const fires = answer.fires;
      let lines: Line[];
      if (!fires.on) lines = [{ text: fires.trouble || WORDS.loading, warn: Boolean(fires.trouble) }];
      else if (fires.loading) lines = [{ text: WORDS.loading }];
      else if (fires.count > 0 && fires.newest !== null) {
        const many = fires.count === 1 ? "1 hot spot" : `${fires.count.toLocaleString("en-GB")} hot spots`;
        lines = [{ text: `${many} in the last 24 hours, newest ${utcClock(fires.newest)} UTC (${ago(Math.max(0, nowSeconds - fires.newest))}).` }];
      } else lines = [{ text: WORDS.noFires }];
      if (fires.on && fires.trouble) lines.push({ text: troubleWords(fires.trouble, fires.retry_at, nowSeconds), warn: true });
      putLines(byLayer.fires.lines, lines);
    }

    // Volcanic ash: how many warnings are in force.
    if (on("ash")) {
      const ash = answer.ash;
      let lines: Line[];
      if (!ash.on) lines = [{ text: ash.trouble || WORDS.loading, warn: Boolean(ash.trouble) }];
      else if (ash.loading) lines = [{ text: WORDS.loading }];
      else if (ash.areas.length === 1) lines = [{ text: "1 ash warning in force." }];
      else if (ash.areas.length > 1) lines = [{ text: `${ash.areas.length} ash warnings in force.` }];
      else lines = [{ text: WORDS.noAsh }];
      if (ash.on && ash.trouble) lines.push({ text: troubleWords(ash.trouble, ash.retry_at, nowSeconds), warn: true });
      putLines(byLayer.ash.lines, lines);
    }

    // Aurora: the forecast time, the storm level, Kp; and its option, the radio fade.
    const radioOn = radioWish ?? state?.settings.aurora_radio === true;
    if (radioWish !== null && state?.settings.aurora_radio === radioWish) radioWish = null;
    radioButton.setAttribute("aria-checked", String(radioOn));
    if (on("aurora")) {
      const aurora = answer.aurora;
      const lines = aurora.on ? auroraWords(aurora, nowSeconds) : [aurora.trouble || WORDS.loading];
      putLines(byLayer.aurora.lines, lines.map((text) => ({ text, warn: Boolean(aurora.trouble) && text.startsWith(aurora.trouble) })));
      const radioShown = radioOn;
      if (radioMore.hidden === radioShown) radioMore.hidden = !radioShown;
      if (radioShown) {
        const words = aurora.radio.on ? radioWords(aurora.radio) : WORDS.loading;
        putLines(radioLine, [{ text: words, warn: aurora.radio.on && aurora.radio.trouble !== "" }]);
      }
      if (radioShown) radioButton.setAttribute("aria-describedby", radioLine.id);
      else radioButton.removeAttribute("aria-describedby");
    } else if (!radioMore.hidden) {
      radioMore.hidden = true;
    }

    // The button's dots: one per layer that is on.
    const dotKey = SPACE_LAYERS.filter(on).join(",");
    if (dots.dataset.key !== dotKey) {
      dots.dataset.key = dotKey;
      dots.replaceChildren(...SPACE_LAYERS.filter(on).map((layer) => {
        const dot = el("span", "space-dot");
        dot.dataset.layer = layer;
        return dot;
      }));
    }
    card.dataset.on = dotKey;
    // The dots are hidden from screen readers: the button's name says which layers are on.
    const onNames = SPACE_LAYERS.filter(on).map((layer) => NAMES[layer]);
    const openerName = onNames.length ? `${WORDS.title}, on: ${onNames.join(", ")}` : `${WORDS.title}, all off`;
    if (opener.getAttribute("aria-label") !== openerName) opener.setAttribute("aria-label", openerName);

    const credits = creditWords(layers, answer.clouds).join(" ");
    if (credit.textContent !== credits) credit.textContent = credits;

    // The age lines' timer: only while a layer is on.
    const anyOn = spaceAny(layers);
    if (anyOn && ageTimer === undefined) ageTimer = window.setInterval(render, AGE_EVERY_MS);
    if (!anyOn && ageTimer !== undefined) {
      window.clearInterval(ageTimer);
      ageTimer = undefined;
    }
  }

  watch("state", render);
  watch("space", render);
}
