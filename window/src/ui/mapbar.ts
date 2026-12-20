// Right toolbar, "the map": the map style chooser, the Globe and Day and night
// switches, and the "no map installed" note.
// A look's button shows only while the map it needs is installed (Satellite:
// a satellite map; Terrain: a terrain map; Seabed: a seabed map;
// docs/ARCHITECTURE.md, "Satellite (Map library)", "Terrain" and "Seabed").
// Operations is always there. When the chosen look cannot
// be drawn, the map draws Operations and #style-said says so, once. The same
// line carries the map's own notes ("map:note": a damaged picture map, no contour lines).

import { bus } from "../bus";
import { otherProjection, projectionOf } from "../globelogic";
import { ALL_STYLES, availableStyles, chooseStreetPack, fallbackWords, PICTURE_STYLES, serverFallbackIn } from "../maplibrarylogic";
import type { Projection, Settings } from "../protocol";
import { dayNightTip } from "../sunlogic";
import { byId, watch } from "./kit";
import { retip, setTip } from "./tooltip";

type StyleId = Settings["map_style"];
/** Every look, in the order of the toolbar; their keys are STYLE_KEYS (1, 2, 5, 6). */
export const STYLE_IDS: readonly StyleId[] = ALL_STYLES;
/** How long the fallback line stays in the toolbar. */
const SAID_FOR_MS = 8000;

function mapInstalled(): boolean {
  return chooseStreetPack(bus.latest("state")?.packs) !== undefined;
}

/** Whether a look can be drawn now (its maps are installed). */
export function styleAvailable(id: StyleId): boolean {
  return availableStyles(bus.latest("state")?.packs).includes(id);
}

export function chooseStyle(id: StyleId): void {
  // With no map there is nothing a style could change; a look whose map is missing is not offered.
  if (mapInstalled() && styleAvailable(id)) bus.emit("style:set", id);
}

/** The flat map or the ball, as last chosen (or saved). */
export function projectionShown(): Projection {
  return bus.latest("projection:set") ?? projectionOf(bus.latest("state")?.settings);
}

/** The Globe button and the key G: the ball, or the flat map again (docs/ARCHITECTURE.md, "Globe"). */
export function toggleGlobe(): void {
  bus.emit("projection:set", otherProjection(projectionShown()));
}

/** Whether Day and night is on, as last chosen (or saved; docs/ARCHITECTURE.md, "Day and night"). */
export function dayNightShown(): boolean {
  return bus.latest("daynight:set") ?? bus.latest("state")?.settings.daynight === true;
}

/** The Day and night button and the key D: the night side shaded, or not. */
export function toggleDayNight(): void {
  if (bus.latest("state")) bus.emit("daynight:set", !dayNightShown());
}

/** The look the toolbar marks: the one the map draws (Operations while Satellite, Terrain or Seabed falls back). */
export function styleShown(): StyleId | undefined {
  return bus.latest("map:look")?.style ?? bus.latest("style:set") ?? bus.latest("state")?.settings.map_style;
}

export function initMapBar(): void {
  const toolbar = byId("toolbar-right");
  const noMap = byId("no-map");
  const said = byId("style-said");
  let fallbackSaid = false;
  let saidTimer = 0;

  const buttons = STYLE_IDS.map((id) => {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[data-style="${id}"]`);
    if (!button) throw new Error(`index.html has no button for the ${id} style`);
    button.addEventListener("click", () => chooseStyle(id));
    return { id, button };
  });
  // The Globe button, under the looks: pressed while the map is a ball.
  const globe = byId("globe-toggle");
  globe.addEventListener("click", toggleGlobe);
  const showGlobe = (): void => globe.setAttribute("aria-pressed", String(projectionShown() === "globe"));
  bus.on("projection:set", showGlobe);
  watch("state", showGlobe);
  // Day and night, under the Globe: pressed while on; its tooltip says the time drawn.
  const dayNight = byId("daynight-toggle");
  dayNight.addEventListener("click", toggleDayNight);
  const showDayNight = (): void => dayNight.setAttribute("aria-pressed", String(dayNightShown()));
  bus.on("daynight:set", showDayNight);
  watch("state", showDayNight);
  bus.on("daynight:shown", (shown) => {
    setTip(dayNight, dayNightTip(shown));
    retip(dayNight);
  });

  function show(): void {
    const current = styleShown();
    const available = availableStyles(bus.latest("state")?.packs);
    for (const { id, button } of buttons) {
      button.setAttribute("aria-pressed", String(id === current));
      // Operations is always there (disabled without a map); the others only with their map.
      const always = !PICTURE_STYLES.includes(id);
      button.hidden = !always && !available.includes(id);
    }
  }

  // The state's settings are the truth at start. A later choice is not echoed
  // back as a "state" event (only status messages are merged into it), so the
  // chooser also follows "style:set" itself, and the look the map draws.
  const say = (words: string): void => {
    said.textContent = words;
    said.hidden = false;
    clearTimeout(saidTimer);
    saidTimer = window.setTimeout(() => {
      said.hidden = true;
      said.textContent = "";
    }, SAID_FOR_MS);
  };
  bus.on("style:set", show);
  bus.on("map:look", (look) => {
    show();
    // Once per page life: the chosen look's map is not installed, Operations is shown.
    if (!look.fellBack || fallbackSaid) return;
    // While the server is still being asked its maps may yet come: nothing is said, and the once is kept.
    const server = serverFallbackIn(bus.latest("state")?.sources);
    if (server === "waiting") return;
    fallbackSaid = true;
    say(fallbackWords(look.wanted, server === "away"));
  });
  // A picture map looks damaged, or contour lines cannot be drawn: the sender says each once.
  bus.on("map:note", (note) => say(note.words));
  watch("state", () => {
    show();
    noMap.hidden = mapInstalled();
    for (const { button } of buttons) button.setAttribute("aria-disabled", String(!mapInstalled()));
  });
}
