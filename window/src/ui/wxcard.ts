// The weather maps' switches and card (docs/ARCHITECTURE.md, "Weather maps"):
// Temperature and Rain in the right toolbar (one at a time), Wind beside them
// (over either, or alone), and the card over the bottom left of the map while
// any is on: Rain's view (the forecast or the radar), the legends in the
// user's units, the time slider (now to +48 h in 3-hour steps), the opacity,
// the model run or the radar's frame, how old it is, and the credits. Parts
// of the card not in use are hidden. Every word is put in with textContent.

import { bus } from "../bus";
import { DAYNIGHT_CARD_WORDS } from "../sunlogic";
import { windLegend } from "../windlogic";
import {
  AHEAD_STEP, ageWarns, ageWords, legendView, NO_RADAR, opacityOf, radarWarns, radarWords, rainChoice, rainViewOf, runWords,
  TEST_WORDS, TITLES, whenWords, WIND_WORDS, wxAny, wxColour, wxForecastOn, wxShown, wxSwitch,
} from "../wxlogic";
import type { RainView, WxField, WxMaps } from "../wxlogic";
import { byId, el, watch } from "./kit";

/** How long the slider must rest before the engine is asked for that step. */
const ASK_AFTER_MS = 250;
const SAVE_AFTER_MS = 300;
const AGE_EVERY_MS = 30_000;
const SWITCHES: readonly WxField[] = ["temperature", "rain", "wind"];

/** The view Rain was last shown in, this session: Rain pressed again brings it back. */
let rainView: RainView = "forecast";

/** Temperature, Rain or Wind pressed (or its key): see wxSwitch. */
export function toggleWxMap(layer: WxField): void {
  const state = bus.latest("state");
  if (state) bus.emit("layers:set", wxSwitch(state.layers, layer, rainView));
}

/** Rain's forecast or radar, chosen in the card while Rain is on. */
export function chooseRainView(view: RainView): void {
  rainView = view;
  const state = bus.latest("state");
  if (state && rainViewOf(state.layers) !== view && (state.layers.rain || state.layers.radar)) {
    bus.emit("layers:set", rainChoice(view));
  }
}

/** A legend's numbers under its bar, kept as they are while they do not change. */
function putTicks(node: HTMLElement, ticks: { share: number; words: string }[]): void {
  const key = ticks.map((tick) => `${tick.share}:${tick.words}`).join(" ");
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren(...ticks.map((tick) => {
    const mark = el("span", "wx-tick", tick.words);
    mark.style.left = `${(tick.share * 100).toFixed(1)}%`;
    return mark;
  }));
}

function creditLink(words: string, link: string): HTMLAnchorElement {
  const made = el("a", "credit-link", words);
  made.href = link;
  made.target = "_blank";
  made.rel = "noopener noreferrer";
  return made;
}

export function initWxCard(): void {
  const toolbar = byId("toolbar-right");
  const buttons = SWITCHES.map((layer) => {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[data-wxmap="${layer}"]`);
    if (!button) throw new Error(`index.html has no weather map switch for ${layer}`);
    button.addEventListener("click", () => toggleWxMap(layer));
    return { layer, button };
  });

  const card = byId("wxcard");
  const title = byId("wxcard-title");
  const views = byId("wxcard-rainview");
  const viewButtons = [...views.querySelectorAll<HTMLButtonElement>("button[data-view]")];
  const legendBox = byId("wxcard-legend");
  const bar = byId("wxcard-bar");
  const ticks = byId("wxcard-ticks");
  const unit = byId("wxcard-unit");
  const windBox = byId("wxcard-wind");
  const windTitle = byId("wxcard-wind-title");
  const windBar = byId("wxcard-wind-bar");
  const windTicks = byId("wxcard-wind-ticks");
  const windUnit = byId("wxcard-wind-unit");
  const timeRow = byId("wxcard-time-row");
  const slider = byId<HTMLInputElement>("wxcard-time");
  const when = byId("wxcard-when");
  const opacityRow = byId("wxcard-opacity-row");
  const opacity = byId<HTMLInputElement>("wxcard-opacity");
  const opacityWords = byId("wxcard-opacity-value");
  const run = byId("wxcard-run");
  const radarLine = byId("wxcard-radar");
  const dayNightLine = byId("wxcard-daynight");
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
  const show = (node: HTMLElement, shown: boolean): void => {
    if (node.hidden === shown) node.hidden = !shown;
  };

  for (const button of viewButtons) {
    button.addEventListener("click", () => chooseRainView(button.dataset.view === "radar" ? "radar" : "forecast"));
    // The arrow keys move between the two, as in any group of radio buttons.
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const other = viewButtons.find((one) => one !== button);
      other?.focus();
      other?.click();
    });
  }

  function render(): void {
    const state = bus.latest("state");
    const layers = state?.layers;
    const colour = wxColour(layers);
    const forecast = wxForecastOn(layers);
    const windOn = layers?.wind === true;
    for (const { layer, button } of buttons) {
      const on = layer === "rain" ? layers?.rain === true || layers?.radar === true : layers?.[layer] === true;
      button.setAttribute("aria-pressed", String(on));
    }
    card.hidden = !wxAny(layers);
    if (card.hidden) return;
    const wx: WxMaps | undefined = bus.latest("wxmaps");
    const nowSeconds = Date.now() / 1000;
    const units = state?.settings.units;
    setText(title, TITLES[colour ?? "wind"]);
    card.dataset.layer = colour ?? "wind";
    card.dataset.wind = String(windOn);

    // Rain's two views.
    const raining = colour === "rain" || colour === "radar";
    show(views, raining);
    if (raining) {
      const view = rainViewOf(layers);
      rainView = view;
      for (const button of viewButtons) {
        const checked = button.dataset.view === view;
        button.setAttribute("aria-checked", String(checked));
        button.tabIndex = checked ? 0 : -1;
      }
    }

    // The colour map's legend, in Settings' units (the radar's colours are RainViewer's: no numbers).
    const shownMap = wxShown(layers);
    show(legendBox, shownMap !== null);
    if (shownMap !== null) {
      const legend = legendView(shownMap, wx?.legends[shownMap] ?? { unit: "", stops: [] }, units);
      if (bar.style.backgroundImage !== legend.gradient) bar.style.backgroundImage = legend.gradient;
      putTicks(ticks, legend.ticks);
      setText(unit, legend.unit);
    }

    // The wind's legend: its lines' strength, with speeds in km/h, knots or mph.
    show(windBox, windOn);
    if (windOn) {
      const legend = windLegend(units);
      setText(windTitle, WIND_WORDS);
      if (windBar.style.backgroundImage !== legend.gradient) windBar.style.backgroundImage = legend.gradient;
      putTicks(windTicks, legend.ticks);
      setText(windUnit, legend.unit);
    }

    // The time (the forecast's only: the radar is always the newest frame).
    show(timeRow, forecast);
    show(slider, forecast);
    const steps = wx?.steps ?? [];
    slider.disabled = steps.length === 0;
    slider.max = String(Math.max(0, steps.length - 1));
    const engineAhead = wx?.ahead ?? 0;
    if (asked !== null && asked === engineAhead) asked = null;
    const ahead = asked ?? engineAhead;
    if (document.activeElement !== slider || asked === null) slider.value = String(ahead / AHEAD_STEP);
    // The forecast layer the card's time and age lines speak for: the colour map, or the wind alone.
    const speaking: WxField | null = shownMap ?? (windOn ? "wind" : null);
    const shown = speaking ? wx?.layers[speaking] : undefined;
    const chosen = steps.find((one) => one.ahead === ahead);
    // The time of the picture on show (with NOAA out of reach, the nearest saved step: never
    // called "now"); while another step is chosen and on its way, the time chosen.
    let valid = chosen?.valid ?? null;
    let saidAhead = ahead;
    if (asked === null && shown?.valid != null) {
      valid = shown.valid;
      if (shown.valid !== chosen?.valid) saidAhead = -1;
    }
    setText(when, valid === null || !forecast ? "" : whenWords(valid, nowSeconds, saidAhead));
    slider.setAttribute("aria-valuetext", when.textContent ?? "");

    // The opacity (of the colour map or the radar).
    show(opacityRow, colour !== null);
    show(opacity, colour !== null);
    const percent = dragged ?? opacityOf(state?.settings);
    if (document.activeElement !== opacity || dragged === null) opacity.value = String(percent);
    setText(opacityWords, `${percent}%`);

    // Where it is from.
    show(run, forecast);
    setText(run, forecast && wx?.run_at != null ? runWords(wx.run_at, shown?.valid ?? null, nowSeconds) : "");
    const radar = wx?.radar;
    const radarOn = colour === "radar";
    show(radarLine, radarOn);
    setText(radarLine, radarOn ? radarWords(radar ?? { ...NO_RADAR, on: true, loading: true }, nowSeconds) : "");
    radarLine.dataset.warn = String(radarOn && radar !== undefined && radarWarns(radar));
    // Day and night on: its night side is drawn for the time chosen here (docs/ARCHITECTURE.md, "Day and night").
    const dayNightOn = forecast && bus.latest("daynight:shown")?.on === true;
    show(dayNightLine, dayNightOn);
    setText(dayNightLine, dayNightOn ? DAYNIGHT_CARD_WORDS : "");
    let ageText = "";
    if (forecast && speaking) {
      ageText = wx ? (asked !== null ? "Loading the forecast…" : ageWords(wx, speaking, nowSeconds)) : "Loading the forecast…";
    }
    show(age, ageText !== "");
    setText(age, ageText);
    card.dataset.offline = String(wx?.offline === true);
    // Something wrong (NOAA out of reach, a time not published yet, a field that cannot be read): the warning colour.
    card.dataset.warn = String(forecast && speaking !== null && wx !== undefined && asked === null && ageWarns(wx, speaking));

    // The credits: NOAA's while a forecast is drawn, RainViewer's (mandatory) while the radar is.
    const credits: { words: string; link: string }[] = [];
    if (forecast && wx?.on) credits.push({ words: wx.credit, link: wx.link });
    if (radarOn && radar?.on) credits.push({ words: radar.credit, link: radar.link });
    const creditKey = credits.map((one) => `${one.words} ${one.link}`).join("|");
    if (credit.dataset.key !== creditKey) {
      credit.dataset.key = creditKey;
      const parts: (Node | string)[] = [];
      let tested = false;
      for (const one of credits) {
        if (one.words && one.link) {
          if (parts.length) parts.push(" · ");
          parts.push(creditLink(one.words, one.link));
        } else if (one.words) {
          if (parts.length) parts.push(" · ");
          parts.push(one.words);
        } else if (!tested) {
          tested = true;
          if (parts.length) parts.push(" · ");
          parts.push(TEST_WORDS);
        }
      }
      credit.replaceChildren(...parts);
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
    if (!wxForecastOn(state.layers)) asked = null;
    if (!wxAny(state.layers)) dragged = null;
    render();
  });
  watch("wxmaps", render);
  bus.on("daynight:shown", render);
  window.setInterval(() => { if (!card.hidden) render(); }, AGE_EVERY_MS);
}
