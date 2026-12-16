// The details panel in its From satellites form (docs/ARCHITECTURE.md, "From
// satellites"): one fire hot spot or one volcanic ash warning chosen on the
// map. A hot spot's facts came with the click (when the satellite saw it,
// which one, its confidence and fire power, day or night, where); an ash
// warning is read from the latest answer: its heights, how long it holds, who
// issued it, how it moves, and its full text in a block that opens on a click.
// The card closes when its layer goes off or the warning is gone. Every word
// is plain text. Opening one never changes what is tracked.

import { bus, type Events } from "../bus";
import { engineNow } from "../clock";
import { ashTitle, ashWords, fireMoreWords, fireRows, WORDS } from "../fromspacelogic";
import type { AshArea } from "../fromspacelogic";
import { byId, fillPairs, watch } from "./kit";

/** The age words are written again this often while the card is open. */
const REFRESH_MS = 30_000;

/** Closes the From satellites form, if it is open. True if it was. */
export function closeSpacePanel(): boolean {
  if (!bus.latest("space:select")) return false;
  bus.emit("space:select", null);
  return true;
}

export function initSpacePanel(): void {
  const form = byId("spacepanel-form");
  const iconUse = byId("spacepanel-icon");
  const title = byId("spacepanel-title");
  const kindLine = byId("spacepanel-kind");
  const facts = byId("spacepanel-facts");
  const more = byId("spacepanel-more");
  const raw = byId<HTMLDetailsElement>("spacepanel-raw");
  const rawText = byId("spacepanel-raw-text");
  const note = byId("spacepanel-note");
  const credit = byId("spacepanel-credit");
  const closeText = byId("spacepanel-close-text");

  let shown: NonNullable<Events["space:select"]> | null = null;
  let refreshTimer = 0;

  const areaOf = (id: string): AshArea | undefined => bus.latest("space")?.ash.areas.find((area) => area.id === id);

  function render(): void {
    if (shown === null) return;
    const now = engineNow();
    if (shown.fire) {
      const fire = shown.fire;
      iconUse.setAttribute("href", "#i-fire");
      title.textContent = "Fire hot spot";
      kindLine.textContent = "Seen from space";
      fillPairs(facts, fireRows(fire, now), { plainText: true });
      const words = fireMoreWords(fire.hidden);
      more.textContent = words;
      more.hidden = words === "";
      raw.hidden = true;
      note.textContent = `${WORDS.fireNote} ${WORDS.fireLow}`;
      credit.textContent = `Source: ${WORDS.creditFires}`;
      closeText.textContent = "Close hot spot";
      return;
    }
    const area = areaOf(shown.id);
    if (!area) {
      // The warning ran out or was withdrawn: its card goes with it.
      closeSpacePanel();
      return;
    }
    iconUse.setAttribute("href", "#i-ash");
    title.textContent = ashTitle(area);
    kindLine.textContent = "Volcanic ash warning for aviation";
    fillPairs(facts, ashWords(area, now, bus.latest("state")?.settings.units ?? "metric"), { plainText: true });
    more.hidden = true;
    raw.hidden = area.raw === "";
    if (rawText.textContent !== area.raw) rawText.textContent = area.raw;
    note.textContent = WORDS.ashNote;
    credit.textContent = `Source: ${WORDS.creditAsh}`;
    closeText.textContent = "Close ash warning";
  }

  function open(selection: NonNullable<Events["space:select"]>): void {
    const same = shown?.id === selection.id;
    shown = selection;
    if (!same) {
      raw.open = false;
      form.scrollTop = 0;
    }
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(render, REFRESH_MS);
    render();
  }

  function close(): void {
    shown = null;
    clearInterval(refreshTimer);
  }

  watch("space:select", (selection) => {
    if (!selection) {
      close();
      return;
    }
    // It takes the panel from the camera, the race, the hazard, the place or the country on show (the ship or plane
    // stays tracked); those take it back when chosen (below).
    for (const other of ["camera:select", "race:select", "hazard:select", "infra:select", "country:select",
      "outbreaks:open"] as const) {
      if (bus.latest(other)) bus.emit(other, null);
    }
    open(selection);
  });
  for (const other of ["camera:select", "race:select", "hazard:select", "infra:select", "country:select",
    "outbreaks:open"] as const) {
    bus.on(other, (selection) => { if (selection && shown !== null) closeSpacePanel(); });
  }
  bus.on("space", render);
  // Its layer switched off: the card closes with it.
  watch("state", (state) => {
    if (shown === null) return;
    const layer = shown.fire ? "fires" : "ash";
    if (state.layers[layer] !== true) closeSpacePanel();
  });
  byId("spacepanel-close").addEventListener("click", closeSpacePanel);
}
