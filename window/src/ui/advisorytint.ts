// "Map colours" of the travel advice (docs/ARCHITECTURE.md, "On the map and
// the country card"): its two switches (the first tool of the Travel advice
// panel, and a row in Settings, Display, under Travel advice), always showing
// the same; the legend at the top of the panel while the colours are drawn;
// and the choice of the governments the colours follow. countries.ts draws
// the colours; tintlogic.ts works them out.
//
// Government travel advice for travellers, not a military alert or threat
// level: the legend says so. Every word is plain text.

import { advisoriesLoading, govName } from "../advisorylogic";
import { EngineSaid } from "../api";
import { bus } from "../bus";
import { saveSettingsNow } from "../net";
import { ADVISORY_GOVS } from "../protocol";
import type { AdvisoryGov, State } from "../protocol";
import {
  cleanTintOff, legendSteps, LEGEND_TITLE, NOT_MILITARY_WORDS, STRIPES_WORDS, TINT_COLOURS, tintGovs, tintNote,
  tintStateWords, tintSwitchPatch,
} from "../tintlogic";
import type { TintSet } from "../tintlogic";
import { byId, el, watch } from "./kit";
import { setTip } from "./tooltip";

const SAID_FOR_MS = 3000;
const NO_ENGINE = "Could not reach the engine. Nothing was changed.";
const PANEL_TIP = "Colour each country on the map by the US, Canada and UK governments' travel advice. Stripes: higher for "
  + "part of the country.";
const SETTINGS_WORDS = "Colours each country on the map by the highest whole-country level of the governments you "
  + "choose. Stripes mark a higher level for part of a country. Government travel advice, not a military alert or "
  + "threat level.";
const GOVS_TIP = "Colours follow these governments. Press one to leave it out.";
const LAST_GOV_TIP = "At least one government colours the map";

export function initAdvisoryTint(): void {
  const button = byId<HTMLButtonElement>("advisories-tint");
  const flip = byId<HTMLButtonElement>("settings-advisories-tint-switch");
  const flipSaid = flip.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const stateLine = byId("settings-advisories-tint-state");
  const legend = byId("advisories-legend");
  const steps = byId<HTMLUListElement>("advisories-legend-steps");
  const stripesSwatch = legend.querySelector<HTMLElement>(".tint-swatch.is-striped")!;
  const govGroup = byId("advisories-legend-govs");
  const govButtons = [...govGroup.querySelectorAll<HTMLButtonElement>("button[data-gov]")];

  byId("settings-advisories-tint-words").textContent = SETTINGS_WORDS;
  byId("advisories-legend-title").textContent = LEGEND_TITLE;
  byId("advisories-legend-stripes-words").textContent = STRIPES_WORDS;
  byId("advisories-legend-not").textContent = NOT_MILITARY_WORDS;
  button.setAttribute("aria-label", "Map colours: colour the countries on the map by travel advice");
  govGroup.setAttribute("aria-label", "Governments the map colours follow");
  setTip(govGroup, GOVS_TIP);

  /** While a press is being saved: the switches show what was asked for, whatever a state on its way says. */
  let wished: boolean | null = null;
  let saidTimer = 0;
  let stepsKey = "";

  const say = (words: string, lastsMs = 0): void => {
    clearTimeout(saidTimer);
    if (flipSaid.textContent !== words) flipSaid.textContent = words;
    if (lastsMs) saidTimer = window.setTimeout(() => say(""), lastsMs);
  };

  function setSwitches(on: boolean): void {
    if (flip.getAttribute("aria-checked") !== String(on)) flip.setAttribute("aria-checked", String(on));
    const word = flip.querySelector(".switch-word");
    if (word && word.textContent !== (on ? "On" : "Off")) word.textContent = on ? "On" : "Off";
    if (button.getAttribute("aria-pressed") !== String(on)) button.setAttribute("aria-pressed", String(on));
  }

  function render(): void {
    const state = bus.latest("state");
    const on = wished ?? state?.settings.advisories_tint_on === true;
    setSwitches(on);
    const tint = bus.latest("countries:tint") ?? { drawn: false, coloured: 0, striped: 0, set: "dark" as TintSet };
    const shown = bus.latest("countries:shown") ?? { state: "off" as const, count: 0 };
    const sources = state?.sources ?? [];
    const rows = bus.latest("advisories")?.rows ?? [];
    const words = tintStateWords(on, state?.layers.advisories === true, state?.settings.countries === true, shown.state,
      tint.coloured, tint.striped, rows.length === 0 && advisoriesLoading(sources));
    if (stateLine.textContent !== words) stateLine.textContent = words;
    setTip(button, tint.drawn || !words ? PANEL_TIP : `${PANEL_TIP} ${words}`);
    legend.hidden = !tint.drawn;
    if (tint.drawn) fillLegend(state, tint.set);
  }

  /** The four steps in the colours drawn, and the governments' buttons (the last one on cannot be pressed off). */
  function fillLegend(state: State | undefined, set: TintSet): void {
    const govs = bus.latest("advisories")?.govs ?? [];
    const made = legendSteps(govs);
    const key = JSON.stringify([made, set]);
    if (key !== stepsKey) {
      stepsKey = key;
      // The stripes in the map's own colour set (the orange step; the map's stripes may be any step above).
      stripesSwatch.style.background = `repeating-linear-gradient(135deg, ${TINT_COLOURS[set][3]} 0 2px, transparent 2px 5px)`;
      steps.replaceChildren(...made.map(({ step, words, tip }) => {
        const item = el("li", "advisories-legend-step");
        item.dataset.step = String(step);
        const swatch = el("span", "tint-swatch");
        swatch.setAttribute("aria-hidden", "true");
        if (step > 1) swatch.style.background = TINT_COLOURS[set][step as 2 | 3 | 4];
        item.append(swatch, el("span", "advisories-legend-word", words));
        // Each government's own words are read out too, not only shown on hover.
        item.setAttribute("aria-label", tip);
        setTip(item, tip);
        return item;
      }));
    }
    const off = cleanTintOff(state?.settings.advisories_tint_off);
    const following = tintGovs(off);
    for (const one of govButtons) {
      const gov = one.dataset.gov as AdvisoryGov;
      const pressed = following.includes(gov);
      const last = pressed && following.length === 1;
      const name = govName(govs, gov);
      if (one.textContent !== name) one.textContent = name;
      one.setAttribute("aria-pressed", String(pressed));
      one.setAttribute("aria-disabled", String(last));
      one.setAttribute("aria-label", `${name}'s travel advice in the map colours`);
      setTip(one, last ? LAST_GOV_TIP : pressed ? `${name}'s travel advice colours the map. Press to leave it out.`
        : `${name}'s travel advice is left out of the map colours. Press to follow it.`);
    }
  }

  /** One press of either switch: saved (with Country outlines when off), then Travel advice switched on if off. */
  async function press(): Promise<void> {
    const state = bus.latest("state");
    if (!state || wished !== null) return;
    const turnOn = state.settings.advisories_tint_on !== true;
    const patch = tintSwitchPatch(turnOn, state);
    const before = { layer: state.layers.advisories === true, countries: state.settings.countries === true };
    wished = turnOn;
    render();
    say("Saving");
    try {
      await saveSettingsNow(patch.settings);
    } catch (error) {
      wished = null;
      say(error instanceof EngineSaid ? error.sentence ?? `The engine refused this (${error.status}).` : NO_ENGINE);
      setTip(button, `${PANEL_TIP} Could not save.`);
      render();
      return;
    }
    wished = null;
    say("Saved", SAID_FOR_MS);
    // Only after the save answered: two saves at once could each publish settings without the other's change.
    if (patch.layers) bus.emit("layers:set", patch.layers);
    const note = turnOn ? tintNote(before) : null;
    if (note) bus.emit("map:note", { words: note });
    render();
  }

  button.addEventListener("click", () => void press());
  flip.addEventListener("click", () => void press());
  govGroup.addEventListener("click", (event) => {
    const one = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-gov]") : null;
    const state = bus.latest("state");
    if (!one || !state || one.getAttribute("aria-disabled") === "true") return;
    const gov = one.dataset.gov as AdvisoryGov;
    const off = cleanTintOff(state.settings.advisories_tint_off);
    const next = off.includes(gov) ? off.filter((other) => other !== gov) : [...off, gov];
    if (next.length >= ADVISORY_GOVS.length) return;
    // Shown at once; the colours follow the state the save brings back.
    one.setAttribute("aria-pressed", String(off.includes(gov)));
    bus.emit("settings:set", { advisories_tint_off: ADVISORY_GOVS.filter((one) => next.includes(one)) });
  });

  watch("state", render);
  bus.on("countries:tint", render);
  bus.on("countries:shown", render);
  bus.on("advisories", render);
  render();
}
