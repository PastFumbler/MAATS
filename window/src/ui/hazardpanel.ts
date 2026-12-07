// The details panel in its hazard form (docs/ARCHITECTURE.md, "Natural
// hazards"): one natural hazard, as its feed gave it. Its sign, what it is
// and how serious, where, when (in the PC's own time zone), the plain facts
// the engine read (a magnitude, a depth, a wind speed, the areas warned), who
// it comes from, and two buttons: "Show on map" (the map flies there and the
// spot is marked) and the source's page, which the ENGINE opens in the PC's
// browser (POST /api/open {"hazard": id}): the window never holds the address.
//
// Opening a hazard never changes what is tracked. Every word is plain text:
// a fact that looks like a web address (the feeds' words are copied as they
// came) is shown as words, never as a link.

import { api } from "../api";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { hazardSignSvg } from "../hazardglyphs";
import { hazardCard } from "../hazardlogic";
import type { Hazard } from "../protocol";
import { byId, el, fillPairs, watch } from "./kit";

/** The words (an age, "Ends in ...") are written again this often. */
const REFRESH_MS = 30_000;
const OPENED_SHOWN_MS = 6000;

/** Closes the hazard form, if it is open. True if it was. */
export function closeHazard(): boolean {
  if (!bus.latest("hazard:select")) return false;
  bus.emit("hazard:select", null);
  return true;
}

export function initHazardPanel(): void {
  const sign = byId("hazard-sign");
  const title = byId("hazard-title");
  const kindLine = byId("hazard-kind");
  const notice = byId("hazard-notice");
  const place = byId("hazard-place");
  const facts = byId("hazard-facts");
  const locate = byId<HTMLButtonElement>("hazard-locate");
  const open = byId<HTMLButtonElement>("hazard-open");
  const openText = byId("hazard-open-text");
  const credit = byId("hazard-credit");

  let shown: string | null = null;
  let signKind = "";
  let noticeTimer = 0;
  let refreshTimer = 0;

  function showNotice(text: string, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  const held = (): Hazard | undefined =>
    shown === null ? undefined : bus.latest("hazards")?.hazards.find((hazard) => hazard.id === shown);

  function render(): void {
    if (shown === null) return;
    const hazard = held();
    if (!hazard) {
      // Gone from the engine's list (a warning ended, an event closed): the card goes with it.
      closeHazard();
      return;
    }
    const card = hazardCard(hazard, engineNow());
    sign.dataset.severity = String(hazard.severity);
    if (signKind !== hazard.kind) {
      sign.replaceChildren(hazardSignSvg(hazard.kind));
      signKind = hazard.kind;
    }
    title.textContent = card.title;
    kindLine.textContent = `${card.kind}, ${card.severity.toLowerCase()}`;
    place.textContent = card.place ?? "";
    place.hidden = card.place === null;
    fillPairs(facts, card.rows, { plainText: true });
    open.hidden = card.site === null;
    if (card.site !== null) openText.textContent = `Open on ${card.site}`;
    credit.replaceChildren();
    if (card.credit) {
      credit.append("Source: ");
      if (card.creditLink) {
        // A link that opens outside the window: target=_blank is handed to the PC's own browser.
        const link = el("a", "", card.credit);
        link.href = card.creditLink;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credit.append(link);
      } else credit.append(card.credit);
    }
    credit.hidden = !card.credit;
  }

  function openCard(id: string): void {
    shown = id;
    showNotice("");
    byId("hazard-form").scrollTop = 0;
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(render, REFRESH_MS);
    render();
  }

  function close(): void {
    shown = null;
    clearInterval(refreshTimer);
    showNotice("");
  }

  watch("hazard:select", (selection) => {
    if (!selection) close();
    else {
      // The hazard takes the panel from the camera or the race on show (the ship or plane stays tracked underneath).
      if (bus.latest("camera:select")) bus.emit("camera:select", null);
      if (bus.latest("race:select")) bus.emit("race:select", null);
      openCard(selection.id);
    }
  });
  // A camera or a race chosen takes the panel from the hazard.
  bus.on("camera:select", (selection) => { if (selection && shown !== null) closeHazard(); });
  bus.on("race:select", (selection) => { if (selection && shown !== null) closeHazard(); });
  bus.on("hazards", render);
  // The layer switched off: the form closes with it.
  watch("state", (state) => { if (state.layers.hazards !== true && shown !== null) closeHazard(); });

  locate.addEventListener("click", () => {
    if (shown !== null) bus.emit("hazard:locate", { id: shown });
  });
  open.addEventListener("click", () => {
    const id = shown;
    if (id === null || open.disabled) return;
    open.disabled = true;
    api.openHazard(id).then(
      () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
      (error: unknown) => {
        const gone = error instanceof Error && error.message.endsWith(" 404");
        showNotice(gone ? "This hazard has no page to open just now." : "The page could not be opened.");
      },
    ).finally(() => { open.disabled = false; });
  });
  byId("hazard-close").addEventListener("click", closeHazard);
}
