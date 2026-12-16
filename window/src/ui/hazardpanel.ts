// The details panel in its hazard form (docs/ARCHITECTURE.md, "Natural
// hazards"): one natural hazard, as its feed gave it. Its sign, what it is
// and how serious, where, when (in the PC's own time zone), the plain facts
// the engine read (a magnitude, a depth, a wind speed, the areas warned), who
// it comes from, and two buttons: "Show on map" (the map flies there and the
// spot is marked) and the source's page, which the ENGINE opens in the PC's
// browser (POST /api/open {"hazard": id}): the window never holds the address.
//
// A disease outbreak ("Disease outbreaks") has the same form: chosen on the
// map, its symbol's country; chosen in the Outbreaks list for a notice that
// is in the list only (worldwide, a region, a place not on the map), the
// notice itself, without "Show on map". Its rows are the agency's own level in
// the agency's own words, when it was posted or updated, where, what the
// agency says, and the other countries; never "How serious". "See all
// outbreaks" opens the list (ui/outbreakpanel.ts). A symbol that stands for
// other agencies' reports of the same disease in the same country lists them
// under "Also reported by", each with its own level words (or that it gives
// none), its date, what it says, WHO's cited address (as text), and an
// "Open <agency>'s page" button, which the engine opens as any other.
//
// Opening a hazard never changes what is tracked. Every word is plain text:
// a fact that looks like a web address (the feeds' words are copied as they
// came) is shown as words, never as a link.

import { api } from "../api";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { hazardSignSvg } from "../hazardglyphs";
import { hazardCard, outbreakCard } from "../hazardlogic";
import { membersOf, outbreakTone } from "../outbreaklogic";
import type { Hazard, HazardKind, OutbreakNotice } from "../protocol";
import { byId, el, fillPairs, icon, watch } from "./kit";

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
  const label = byId("hazard-label");
  const title = byId("hazard-title");
  const kindLine = byId("hazard-kind");
  const notice = byId("hazard-notice");
  const place = byId("hazard-place");
  const facts = byId("hazard-facts");
  const locate = byId<HTMLButtonElement>("hazard-locate");
  const open = byId<HTMLButtonElement>("hazard-open");
  const openText = byId("hazard-open-text");
  const outbreaks = byId<HTMLButtonElement>("hazard-outbreaks");
  const credit = byId("hazard-credit");
  const note = byId("hazard-note");
  const alsoBox = byId("hazard-also");
  const alsoFacts = byId("hazard-also-facts");
  const alsoPages = byId("hazard-also-pages");

  let shown: string | null = null;
  /** Where "Show on map" flies: the hazard on show, or the symbol that stands for the notice on show. */
  let spot: string | null = null;
  let signKind = "";
  let noticeTimer = 0;
  let refreshTimer = 0;

  function showNotice(text: string, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  /** What is on show: a hazard (an outbreak's symbol among them), or a notice that is in the list only. */
  function held(): { hazard: Hazard | null; outbreak: OutbreakNotice | null } | null {
    if (shown === null) return null;
    const brief = bus.latest("hazards");
    const hazard = brief?.hazards.find((one) => one.id === shown) ?? null;
    if (hazard) {
      const outbreak = hazard.kind === "outbreak"
        ? brief?.outbreaks.find((one) => one.id === hazard.notice) ?? null : null;
      return { hazard, outbreak };
    }
    const outbreak = brief?.outbreaks.find((one) => one.id === shown) ?? null;
    return outbreak ? { hazard: null, outbreak } : null;
  }

  function setSign(kind: HazardKind, severity: number, tone: number | null): void {
    sign.dataset.severity = String(severity);
    if (tone === null) delete sign.dataset.level;
    else sign.dataset.level = String(tone);
    if (signKind !== kind) {
      sign.replaceChildren(hazardSignSvg(kind));
      signKind = kind;
    }
  }

  function render(): void {
    if (shown === null) return;
    const found = held();
    if (!found) {
      // Gone from the engine's list (a warning ended, an event closed, a notice taken down): the card goes with it.
      closeHazard();
      return;
    }
    const { hazard, outbreak } = found;
    const now = engineNow();
    const all = bus.latest("hazards")?.hazards ?? [];
    const members = outbreak && hazard ? membersOf(hazard, bus.latest("hazards")?.outbreaks ?? []) : [];
    const card = outbreak ? outbreakCard(outbreak, hazard, all, now, members) : hazardCard(hazard!, now);
    const isOutbreak = outbreak !== null || hazard?.kind === "outbreak";
    setSign(isOutbreak ? "outbreak" : hazard!.kind, hazard?.severity ?? 1,
      isOutbreak ? outbreakTone(outbreak?.agency ?? hazard?.agency, outbreak?.level ?? hazard?.level) : null);
    label.textContent = isOutbreak ? "Disease outbreak" : "Natural hazard";
    title.textContent = card.title;
    kindLine.textContent = card.line;
    place.textContent = card.place ?? "";
    place.hidden = card.place === null;
    fillPairs(facts, card.rows, { plainText: true });
    // A notice that is in the list only has no spot on the map to show; one behind a notice of its own agency there
    // (CDC's Level 2 behind its Level 4) is shown at the symbol that stands for it.
    spot = hazard?.id ?? outbreak?.symbols.find((id) => all.some((one) => one.id === id)) ?? null;
    locate.hidden = spot === null;
    open.hidden = card.site === null;
    if (card.site !== null) {
      openText.textContent = outbreak ? `Open ${outbreak.agency_name}'s page` : `Open on ${card.site}`;
    }
    outbreaks.hidden = !isOutbreak;
    fillPairs(alsoFacts, card.also, { plainText: true });
    alsoBox.hidden = card.also.length === 0;
    const pagesKey = JSON.stringify(card.alsoPages);
    if (alsoPages.dataset.pages !== pagesKey) {
      alsoPages.dataset.pages = pagesKey;
      alsoPages.replaceChildren(...card.alsoPages.map((page) => {
        const button = el("button", "action hazard-also-page");
        button.type = "button";
        button.dataset.id = page.id;
        button.append(icon("open"), el("span", "", page.words));
        return button;
      }));
    }
    // Who the card's words come from: the lead's source, then each other agency's whose words are under "Also
    // reported by" (once each).
    credit.replaceChildren();
    const credits: { words: string; link: string | null }[] = card.credit ? [{ words: card.credit, link: card.creditLink }] : [];
    for (const member of members) {
      if (member.credit && !credits.some((one) => one.words === member.credit)) {
        credits.push({ words: member.credit, link: member.credit_link });
      }
    }
    if (credits.length) credit.append(credits.length === 1 ? "Source: " : "Sources: ");
    credits.forEach((one, at) => {
      if (at) credit.append("; ");
      if (one.link) {
        // A link that opens outside the window: target=_blank is handed to the PC's own browser.
        const link = el("a", "", one.words);
        link.href = one.link;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credit.append(link);
      } else credit.append(one.words);
    });
    credit.hidden = credits.length === 0;
    if (note.textContent !== card.note) note.textContent = card.note;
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
    spot = null;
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
  // A camera or a race chosen takes the panel from the hazard; so does the Outbreaks list.
  bus.on("camera:select", (selection) => { if (selection && shown !== null) closeHazard(); });
  bus.on("race:select", (selection) => { if (selection && shown !== null) closeHazard(); });
  bus.on("outbreaks:open", (selection) => { if (selection && shown !== null) closeHazard(); });
  bus.on("hazards", render);
  // The layer switched off: the form closes with it.
  watch("state", (state) => { if (state.layers.hazards !== true && shown !== null) closeHazard(); });

  locate.addEventListener("click", () => {
    if (shown !== null && spot !== null) bus.emit("hazard:locate", { id: spot });
  });
  outbreaks.addEventListener("click", () => {
    const found = held();
    const id = found?.outbreak?.id ?? found?.hazard?.notice ?? null;
    bus.emit("outbreaks:open", { id });
  });
  function openPage(id: string, button: HTMLButtonElement): void {
    if (button.disabled) return;
    button.disabled = true;
    api.openHazard(id).then(
      () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
      (error: unknown) => {
        const gone = error instanceof Error && error.message.endsWith(" 404");
        showNotice(gone ? "This hazard has no page to open just now." : "The page could not be opened.");
      },
    ).finally(() => { button.disabled = false; });
  }
  open.addEventListener("click", () => {
    if (shown !== null) openPage(shown, open);
  });
  // Another agency's page (a notice's id: the engine opens the address it read for it).
  alsoPages.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-id]") : null;
    if (button?.dataset.id) openPage(button.dataset.id, button);
  });
  byId("hazard-close").addEventListener("click", closeHazard);
}
