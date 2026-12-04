// Right toolbar, "the map": the map style chooser and the "no map installed" note.

import { bus } from "../bus";
import { chooseStreetPack } from "../maplibrarylogic";
import type { Settings } from "../protocol";
import { byId, watch } from "./kit";

type StyleId = Settings["map_style"];
export const STYLE_IDS: readonly StyleId[] = ["ops", "dark", "light", "neon"];

function mapInstalled(): boolean {
  return chooseStreetPack(bus.latest("state")?.packs) !== undefined;
}

export function chooseStyle(id: StyleId): void {
  // With no map there is nothing a style could change.
  if (mapInstalled()) bus.emit("style:set", id);
}

export function initMapBar(): void {
  const toolbar = byId("toolbar-right");
  const noMap = byId("no-map");

  const buttons = STYLE_IDS.map((id) => {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[data-style="${id}"]`);
    if (!button) throw new Error(`index.html has no button for the ${id} style`);
    button.addEventListener("click", () => chooseStyle(id));
    return { id, button };
  });

  function show(current: StyleId): void {
    for (const { id, button } of buttons) button.setAttribute("aria-pressed", String(id === current));
  }

  // The state's settings are the truth at start. A later choice is not echoed
  // back as a "state" event (only status messages are merged into it), so the
  // chooser also follows "style:set" itself.
  bus.on("style:set", show);
  watch("state", (state) => {
    show(bus.latest("style:set") ?? state.settings.map_style);
    noMap.hidden = mapInstalled();
    for (const { button } of buttons) button.setAttribute("aria-disabled", String(!mapInstalled()));
  });
}
