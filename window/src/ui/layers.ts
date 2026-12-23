// Left toolbar, "what to show": the Ships, Planes, Cameras, Weather, News,
// Markets, Races, Hazards, Travel advice, Ports and Airports switches, and the start card over the empty map
// (in the Alert slot: ui/slots.ts shows it when nothing of higher rank is up).
//
// A switch that is off says nothing under its name (its look and aria-pressed say off); one that is on
// says what it holds (a count, "loading", "zoom in"), or nothing when there is nothing more to say.

import { switchWords as advisorySwitchWords } from "../advisorylogic";
import { bus } from "../bus";
import { summariseCameras } from "../camlogic";
import { isFiltering, NO_HAZARD_FILTER, passingCount } from "../hazardfilterlogic";
import { switchWords as hazardSwitchWords } from "../hazardlogic";
import { switchWords as infraSwitchWords } from "../infralogic";
import { switchWords } from "../marketlogic";
import { CAMERAS_FROM_ZOOM, LIVE_CAMERAS_FROM_ZOOM } from "../protocol";
import type { Layers } from "../protocol";
import { switchWords as raceSwitchWords } from "../raceslogic";
import { spaceAny } from "../fromspacelogic";
import { wxAny } from "../wxlogic";
import { count } from "./format";
import { byId, watch } from "./kit";
import { openMapLibrary } from "./settings";
import { openTour } from "./tour";

/**
 * The left toolbar's switches (the weather maps are in the right toolbar, ui/wxcard.ts; the From satellites layers
 * on their own card over the map, ui/spacecard.ts). Travel advice is the
 * layer "advisories", the same one as the key V and its switch in Settings (ui/advisorypanel.ts).
 */
type LayerName = Exclude<keyof Layers, "temperature" | "rain" | "wind" | "radar" | "clouds" | "fires" | "ash" | "aurora">;
const LAYER_NAMES: readonly LayerName[] = ["ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards",
  "advisories", "ports", "airports"];

/** Asks for a layer to be flipped. The switch itself moves when net.ts publishes the new state. */
export function toggleLayer(name: keyof Layers): void {
  const state = bus.latest("state");
  if (state) bus.emit("layers:set", { [name]: !state.layers[name] });
}

/** Closes the start card as its cross does; set up by initLayers. */
let closeStart: () => boolean = () => false;

/**
 * Esc while the keyboard is in the start card (ui/shortcuts.ts): it closes as its cross does, and the keyboard
 * goes to the map. True if it showed and closed.
 */
export function closeStartCard(): boolean {
  return closeStart();
}

export function initLayers(): void {
  const toolbar = byId("toolbar-left");
  const hint = byId("start-hint");
  const noMap = byId("no-map");
  const startNoMap = byId("start-nomap");
  /** The start card's cross was pressed: it stays away until the app is started again. */
  let closed = false;

  const buttons = LAYER_NAMES.map((name) => {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[data-layer="${name}"]`);
    const value = button?.querySelector<HTMLElement>(".tool-value");
    if (!button || !value) throw new Error(`index.html has no switch for ${name}`);
    button.addEventListener("click", () => toggleLayer(name));
    return { name, button, value };
  });
  const hazardsButton = buttons.find((one) => one.name === "hazards")!.button;

  function render(): void {
    const layers = bus.latest("state")?.layers;
    const counts = bus.latest("fleet:counts");
    /** What a switch that is on says under its name: "" when there is nothing more to say than "on". */
    const told = (name: LayerName): string => {
      if (name === "weather") return "";
      if (name === "advisories") {
        // How many countries; "loading" while the governments are on their first answer.
        return advisorySwitchWords(bus.latest("advisories")?.rows.length ?? 0, bus.latest("state")?.sources ?? []);
      }
      if (name === "news") {
        // How many items are held. None yet while the sources are on their first answer: that is not "no news".
        const total = bus.latest("news")?.total ?? 0;
        const waiting = bus.latest("state")?.sources
          .some((source) => source.kind === "news" && source.state === "connecting") ?? false;
        return total === 0 && waiting ? "loading" : count(total);
      }
      if (name === "markets") {
        // How many figures are held; none yet while a source is on its first answer.
        return switchWords(bus.latest("markets")?.figures.length ?? 0, bus.latest("state")?.sources ?? []);
      }
      if (name === "races") {
        // "1 now" while a session is scheduled to be running, else how many races are on the map.
        return raceSwitchWords(bus.latest("races")?.races ?? [], bus.latest("state")?.sources ?? []);
      }
      if (name === "hazards") {
        // How many hazards are on the map; "loading" while the sources are on their first answer;
        // "12 of 16" while the hazard filter leaves some out ("Hazard filters").
        const held = bus.latest("hazards")?.hazards ?? [];
        const filter = bus.latest("hazard-filter:set") ?? NO_HAZARD_FILTER;
        return hazardSwitchWords(held, bus.latest("state")?.sources ?? [],
          isFiltering(filter) ? passingCount(held, filter) : null);
      }
      if (name === "ports" || name === "airports") {
        // How many are drawn in view; "no lists" while the place lists are not on this PC (infra.ts says so on the map).
        const shown = bus.latest("infra:shown");
        return infraSwitchWords(shown?.[name] ?? 0, shown?.lists ?? null, bus.latest("view")?.zoom ?? 0);
      }
      if (name !== "cameras") return count(counts?.[name] ?? 0);
      // Cameras are only drawn close in (the live streams from zoom 5, the rest from 9); the number is of those in view.
      const zoom = bus.latest("view")?.zoom ?? 0;
      if (zoom < LIVE_CAMERAS_FROM_ZOOM) return "zoom in";
      const shown = bus.latest("cameras:shown");
      // No camera yet while lists are still on their way: that is not "none here".
      const sources = bus.latest("state")?.sources.filter((source) => source.kind === "cameras") ?? [];
      if (!shown?.count && summariseCameras(sources).loading) return "loading";
      // Under 9 with no live stream in view: not "0", as if there were no cameras here at all.
      if (zoom < CAMERAS_FROM_ZOOM && !shown?.count) return "zoom in";
      return `${count(shown?.count ?? 0)}${shown?.more ? "+" : ""}`;
    };
    for (const { name, button, value } of buttons) {
      const on = layers?.[name] ?? false;
      button.setAttribute("aria-pressed", String(on));
      const text = on ? told(name) : "";
      if (value.textContent !== text) value.textContent = text;
    }
    // The Hazards switch says when the hazard filter is set, whether the layer is on or off.
    const filtered = String(isFiltering(bus.latest("hazard-filter:set") ?? NO_HAZARD_FILTER));
    if (hazardsButton.dataset.filtered !== filtered) hazardsButton.dataset.filtered = filtered;
    // A weather map, the wind or the radar (right toolbar) is something shown too.
    // So is a From satellites layer (its card opens from the bottom strip).
    const away = closed || !layers || LAYER_NAMES.some((name) => layers[name]) || wxAny(layers) || spaceAny(layers);
    if (away && hint.contains(document.activeElement)) toMap();
    if (hint.hidden !== away) hint.hidden = away;
  }

  /** The keyboard to the map: the card and the button just pressed are about to go. */
  function toMap(): void {
    document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas")?.focus({ preventScroll: true });
  }

  // The start card: three layers, the tour, and (while no map is installed) the Map library.
  for (const [id, name] of [["start-ships", "ships"], ["start-planes", "planes"], ["start-news", "news"]] as const) {
    byId<HTMLButtonElement>(id).addEventListener("click", () => toggleLayer(name));
  }
  const tour = byId<HTMLButtonElement>("start-tour");
  tour.addEventListener("click", (event) => openTour(event.detail === 0, tour));
  byId<HTMLButtonElement>("start-map").addEventListener("click", (event) => openMapLibrary(event.detail === 0));
  const startClose = byId<HTMLButtonElement>("start-close");
  startClose.addEventListener("click", () => {
    closed = true;
    render();
  });
  closeStart = () => {
    if (hint.hidden || hint.classList.contains("is-waiting")) return false;
    startClose.click();
    return true;
  };
  // "No map is installed yet": while the right toolbar's own note says so (ui/mapbar.ts shows and hides it).
  const tellNoMap = (): void => {
    if (startNoMap.hidden !== noMap.hidden) startNoMap.hidden = noMap.hidden;
  };
  new MutationObserver(tellNoMap).observe(noMap, { attributes: true, attributeFilter: ["hidden"] });
  tellNoMap();

  watch("state", render);
  watch("fleet:counts", render);
  watch("view", render);
  watch("cameras:shown", render);
  watch("news", render);
  watch("markets", render);
  watch("races", render);
  watch("hazards", render);
  watch("hazard-filter:set", render);
  watch("infra:shown", render);
  watch("advisories", render);
}
