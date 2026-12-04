// The weather maps' switches and card (docs/ARCHITECTURE.md, "Weather maps"):
// Temperature and Rain in the right toolbar (one at a time), and the card
// over the bottom left of the map while one is on: the legend in the user's
// units, the time slider (now to +48 h in 3-hour steps), the opacity, the
// model run and how old the forecast is, and the credit. Every word is put
// in with textContent.

import { bus } from "../bus";
import {
  AHEAD_STEP, ageWarns, ageWords, legendView, opacityOf, runWords, TEST_WORDS, TITLES, whenWords, WX_LAYERS, wxShown, wxSwitch,
} from "../wxlogic";
import type { WxLayer, WxMaps } from "../wxlogic";
import { byId, el, watch } from "./kit";

/** How long the slider must rest before the engine is asked for that step. */
const ASK_AFTER_MS = 250;
const SAVE_AFTER_MS = 300;
const AGE_EVERY_MS = 30_000;

/** Temperature or Rain pressed (or its key): that map on and the other off, or this one off. */
export function toggleWxMap(layer: WxLayer): void {
  const state = bus.latest("state");
  if (state) bus.emit("layers:set", wxSwitch(state.layers, layer));
}

export function initWxCard(): void {
  const toolbar = byId("toolbar-right");
  const buttons = WX_LAYERS.map((layer) => {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[data-wxmap="${layer}"]`);
    if (!button) throw new Error(`index.html has no weather map switch for ${layer}`);
    button.addEventListener("click", () => toggleWxMap(layer));
    return { layer, button };
  });

  const card = byId("wxcard");
  const title = byId("wxcard-title");
  const bar = byId("wxcard-bar");
  const ticks = byId("wxcard-ticks");
  const unit = byId("wxcard-unit");
  const slider = byId<HTMLInputElement>("wxcard-time");
  const when = byId("wxcard-when");
  const opacity = byId<HTMLInputElement>("wxcard-opacity");
  const opacityWords = byId("wxcard-opacity-value");
  const run = byId("wxcard-run");
  const age = byId("wxcard-age");
  const credit = byId("wxcard-credit");

  /** The step the user has chosen and the engine has not answered yet. */
  let asked: number | null = null;
  let askTimer: number | undefined;
  let saveTimer: number | undefined;
  /** The opacity being dragged, shown before the engine has saved it. */
  let dragged: number | null = null;

  const setText = (node: HTMLElement, text: string): void => {
    if (node.textContent !== text) node.textContent = text;
  };

  function render(): void {
    const state = bus.latest("state");
    const layer = wxShown(state?.layers);
    for (const { layer: name, button } of buttons) {
      button.setAttribute("aria-pressed", String(state?.layers[name] === true));
    }
    card.hidden = layer === null;
    if (layer === null) return;
    const wx: WxMaps | undefined = bus.latest("wxmaps");
    const nowSeconds = Date.now() / 1000;
    setText(title, TITLES[layer]);
    card.dataset.layer = layer;

    // The legend, in Settings' units.
    const legend = legendView(layer, wx?.legends[layer] ?? { unit: "", stops: [] }, state?.settings.units);
    if (bar.style.backgroundImage !== legend.gradient) bar.style.backgroundImage = legend.gradient;
    const tickKey = legend.ticks.map((tick) => `${tick.share}:${tick.words}`).join(" ");
    if (ticks.dataset.key !== tickKey) {
      ticks.dataset.key = tickKey;
      ticks.replaceChildren(...legend.ticks.map((tick) => {
        const mark = el("span", "wx-tick", tick.words);
        mark.style.left = `${(tick.share * 100).toFixed(1)}%`;
        return mark;
      }));
    }
    setText(unit, legend.unit);

    // The time: the slider follows the engine unless the user has just moved it.
    const steps = wx?.steps ?? [];
    slider.disabled = steps.length === 0;
    slider.max = String(Math.max(0, steps.length - 1));
    const engineAhead = wx?.ahead ?? 0;
    if (asked !== null && asked === engineAhead) asked = null;
    const ahead = asked ?? engineAhead;
    if (document.activeElement !== slider || asked === null) slider.value = String(ahead / AHEAD_STEP);
    const shown = wx?.layers[layer];
    const chosen = steps.find((one) => one.ahead === ahead);
    // The time of the picture on show (with NOAA out of reach, the nearest saved step: never
    // called "now"); while another step is chosen and on its way, the time chosen.
    let valid = chosen?.valid ?? null;
    let saidAhead = ahead;
    if (asked === null && shown?.valid != null) {
      valid = shown.valid;
      if (shown.valid !== chosen?.valid) saidAhead = -1;
    }
    setText(when, valid === null ? "" : whenWords(valid, nowSeconds, saidAhead));
    slider.setAttribute("aria-valuetext", when.textContent ?? "");

    // The opacity.
    const percent = dragged ?? opacityOf(state?.settings);
    if (document.activeElement !== opacity || dragged === null) opacity.value = String(percent);
    setText(opacityWords, `${percent}%`);

    // Where it is from.
    setText(run, wx?.run_at != null ? runWords(wx.run_at, shown?.valid ?? null, nowSeconds) : "");
    setText(age, wx ? (asked !== null ? "Loading the forecast…" : ageWords(wx, layer, nowSeconds)) : "Loading the forecast…");
    card.dataset.offline = String(wx?.offline === true);
    // Something wrong (NOAA out of reach, a time not published yet, a field that cannot be read): the warning colour.
    card.dataset.warn = String(wx !== undefined && asked === null && ageWarns(wx, layer));
    const creditKey = `${wx?.on === true} ${wx?.credit ?? ""} ${wx?.link ?? ""}`;
    if (credit.dataset.key !== creditKey) {
      credit.dataset.key = creditKey;
      if (wx?.credit && wx.link) {
        const link = el("a", "credit-link", wx.credit);
        link.href = wx.link;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credit.replaceChildren(link);
      } else {
        credit.replaceChildren(wx?.credit || (wx?.on ? TEST_WORDS : ""));
      }
    }
  }

  slider.addEventListener("input", () => {
    asked = Number(slider.value) * AHEAD_STEP;
    render();
    window.clearTimeout(askTimer);
    askTimer = window.setTimeout(() => {
      if (asked !== null) bus.emit("wxmaps:time", { ahead: asked });
    }, ASK_AFTER_MS);
  });

  opacity.addEventListener("input", () => {
    dragged = Number(opacity.value);
    render();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      const value = dragged;
      if (value !== null) bus.emit("settings:set", { wxmap_opacity: value });
    }, SAVE_AFTER_MS);
  });

  watch("state", (state) => {
    if (dragged !== null && opacityOf(state.settings) === dragged) dragged = null;
    if (wxShown(state.layers) === null) {
      asked = null;
      dragged = null;
    }
    render();
  });
  watch("wxmaps", render);
  window.setInterval(() => { if (!card.hidden) render(); }, AGE_EVERY_MS);
}
