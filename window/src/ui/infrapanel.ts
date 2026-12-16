// The details panel in its port and airport form (docs/ARCHITECTURE.md, "Ports
// and airports on the map"): one port's or airport's card, as the engine read
// it from the place lists on this PC, with what it already holds near the
// place: planes within 20 km, ships within 10 km, the ships that name the port
// as their destination, the planes whose held route arrives here or leaves
// from here (within 100 km), the cameras and news near, and the weather while
// the Weather layer is on. It is asked again every few seconds while open.
//
// Every word is plain text (textContent). Each row of a list is a button that
// selects that ship, plane, camera or news item. The two link buttons have the
// ENGINE open the page (POST /api/open {"place": "wikipedia:<id>"}): the page
// holds only the host it will open, never the address.

import { api } from "../api";
import { bus } from "../bus";
import { MODE_WORDS } from "../camlogic";
import {
  BOARDS_WORDS, cleanInfraCard, headingWords, NO_LISTS_HINT, NO_LISTS_WORDS, planeRowFacts, planesWords, routesWords,
  runwayWords, shipsWords, weatherWords,
} from "../infralogic";
import type { InfraCard, InfraRoutes } from "../protocol";
import { distance, temperature, windSpeed } from "./format";
import { byId, el, fillPairs, watch } from "./kit";

/** The live counts are asked for again this often while the card is open. */
const REFRESH_MS = 10_000;
const OPENED_SHOWN_MS = 6000;

/** Closes the port and airport form, if it is open. True if it was. */
export function closeInfra(): boolean {
  if (!bus.latest("infra:select")) return false;
  bus.emit("infra:select", null);
  return true;
}

/** One button of a card's list: its name on the left, its facts on the right. */
function rowButton(data: Record<string, string>, name: string, facts: string, label: string): HTMLLIElement {
  const row = el("li");
  const choose = el("button", "near");
  choose.type = "button";
  for (const [key, value] of Object.entries(data)) choose.dataset[key] = value;
  choose.setAttribute("aria-label", label);
  choose.append(el("span", "near-name", name), el("span", "near-facts", facts));
  row.append(choose);
  return row;
}

/**
 * Fills a list only when what it says changed: a button under the keyboard is
 * not taken away for nothing. When it does change (a plane's distance does on
 * nearly every refresh), the keyboard stays where it was: on the same ship,
 * plane, camera or news item's new row, else on the row now in its place,
 * else (the list is empty) on the card itself, never dropped to the page.
 */
function fillRows(list: HTMLElement, key: string, rows: () => HTMLElement[]): void {
  if (list.dataset.rows === key) return;
  list.dataset.rows = key;
  const active = document.activeElement;
  const had = active instanceof HTMLElement && list.contains(active) ? active : null;
  const index = had ? [...list.querySelectorAll("button.near")].indexOf(had) : -1;
  list.replaceChildren(...rows());
  if (!had) return;
  // rowButton gives each row one key (plane, ship, camera or news): the row's id.
  const [name, value] = Object.entries(had.dataset)[0] ?? [];
  const same = name && value !== undefined
    ? list.querySelector<HTMLElement>(`button.near[data-${name}="${CSS.escape(value)}"]`) : null;
  const buttons = list.querySelectorAll<HTMLElement>("button.near");
  const target = same ?? buttons[Math.min(Math.max(index, 0), buttons.length - 1)]
    ?? list.closest<HTMLElement>("[tabindex='0']");
  target?.focus({ preventScroll: true });
}

export function initInfraPanel(): void {
  const iconUse = byId<SVGUseElement>("infra-icon");
  const label = byId("infra-label");
  const title = byId("infra-title");
  const kindLine = byId("infra-kind");
  const notice = byId("infra-notice");
  const form = byId("infra-form");
  const where = byId("infra-where");
  const facts = byId("infra-facts");
  const runwaysPart = byId("infra-runways-part");
  const runways = byId("infra-runways");
  const planes = byId("infra-planes");
  const ships = byId("infra-ships");
  const headingPart = byId("infra-heading-part");
  const headingWordsLine = byId("infra-heading-words");
  const heading = byId("infra-heading");
  const parts = {
    arriving: { part: byId("infra-arriving-part"), words: byId("infra-arriving-words"), list: byId("infra-arriving") },
    leaving: { part: byId("infra-leaving-part"), words: byId("infra-leaving-words"), list: byId("infra-leaving") },
  };
  const weather = byId("infra-weather");
  const camerasPart = byId("infra-cameras-part");
  const cameras = byId("infra-cameras");
  const newsPart = byId("infra-news-part");
  const news = byId("infra-news");
  const wikipedia = byId<HTMLButtonElement>("infra-wikipedia");
  const wikipediaText = byId("infra-wikipedia-text");
  const site = byId<HTMLButtonElement>("infra-site");
  const siteText = byId("infra-site-text");
  const boards = byId("infra-boards");
  const credit = byId("infra-credit");
  const closeText = byId("infra-close-text");

  let shown: { id: string; kind: "port" | "airport"; name: string } | null = null;
  let card: InfraCard | null = null;
  let asking: AbortController | null = null;
  let refreshTimer = 0;
  let noticeTimer = 0;

  function showNotice(text: string, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  const setText = (target: HTMLElement, words: string | null): void => {
    if (target.textContent !== (words ?? "")) target.textContent = words ?? "";
    target.hidden = words === null;
  };

  function heads(kind: "port" | "airport", name: string, size: string): void {
    iconUse.setAttribute("href", kind === "port" ? "#i-port" : "#i-airport");
    label.textContent = kind === "port" ? "Port" : "Airport";
    closeText.textContent = kind === "port" ? "Close port" : "Close airport";
    setText(title, name);
    kindLine.textContent = size;
  }

  function routeRows(which: "arriving" | "leaving", routes: InfraRoutes | null): void {
    const { part, words, list } = parts[which];
    part.hidden = routes === null;
    if (!routes) return;
    setText(words, routesWords(routes, which));
    words.classList.toggle("is-quiet", routes.count === 0);
    fillRows(list, JSON.stringify(routes.rows), () => routes.rows.map((row) => rowButton(
      { plane: row[0] }, row[1], planeRowFacts(row, which, distance),
      `Track ${row[1]}, ${planeRowFacts(row, which, distance)}`)));
    list.hidden = routes.rows.length === 0;
  }

  function render(): void {
    const one = card;
    if (!one) return;
    const units = bus.latest("state")?.settings.units ?? "metric";
    heads(one.kind, one.title, one.size);
    setText(where, one.where);
    fillPairs(facts, one.facts, { plainText: true });
    // Runways: only an airport's, and only when the lists say (a list built before them says nothing).
    runwaysPart.hidden = !one.runways || one.runways.length === 0;
    fillRows(runways, JSON.stringify([one.runways, units]), () => (one.runways ?? []).map((runway) => {
      const row = el("li", runway.closed ? "is-closed" : "", runwayWords(runway, units));
      return row;
    }));
    setText(planes, one.planes ? planesWords(one.planes) : null);
    planes.classList.toggle("is-quiet", !one.planes?.on);
    setText(ships, shipsWords(one.ships));
    ships.classList.toggle("is-quiet", !one.ships.on);
    headingPart.hidden = one.heading === null;
    if (one.heading) {
      const ahead = one.heading;
      setText(headingWordsLine, headingWords(ahead));
      headingWordsLine.classList.toggle("is-quiet", ahead.count === 0);
      fillRows(heading, JSON.stringify(ahead.rows), () => ahead.rows.map(([id, name, raw, km, conf]) => rowButton(
        { ship: id }, name, `"${raw}" · ${distance(km)}`,
        `Track ${name}: its destination "${raw}" names this port${conf === "probably" ? ", probably" : ""}, ${distance(km)} away`)));
      heading.hidden = ahead.rows.length === 0;
    }
    routeRows("arriving", one.arriving);
    routeRows("leaving", one.leaving);
    const said = weatherWords(one.weather);
    if (said !== null) setText(weather, said);
    else {
      const reading = one.weather.reading!;
      const parts = [temperature(reading.temp_c!, units)];
      if (reading.text) parts.push(reading.text.toLowerCase());
      if (reading.wind_kmh !== null) parts.push(`wind ${windSpeed(reading.wind_kmh, units)}`);
      setText(weather, `${parts.join(", ")} (the area in view)`);
    }
    weather.classList.toggle("is-quiet", said !== null);
    const near = one.cameras_near ?? [];
    camerasPart.hidden = near.length === 0;
    fillRows(cameras, JSON.stringify(near), () => near.map(([id, name, km, mode]) => rowButton(
      { camera: id }, name || "Camera", `${distance(km)}, ${(MODE_WORDS[mode] ?? "").toLowerCase()}`,
      `Show the camera ${name || ""}, ${distance(km)} away`)));
    const items = one.news_near ?? [];
    newsPart.hidden = items.length === 0;
    fillRows(news, JSON.stringify(items), () => items.map(([id, words, km]) => rowButton(
      { news: id }, words, km === null ? "names it" : distance(km), `Open the news item: ${words}`)));
    wikipedia.hidden = one.links.wikipedia === null;
    if (one.links.wikipedia) wikipediaText.textContent = `Wikipedia (${one.links.wikipedia})`;
    site.hidden = one.links.site === null;
    if (one.links.site) siteText.textContent = `Official site (${one.links.site})`;
    setText(boards, one.kind === "airport" ? one.boards ?? BOARDS_WORDS : null);
    setText(credit, one.credits.join(" · ") || null);
  }

  async function refresh(): Promise<void> {
    const want = shown;
    if (!want) return;
    asking?.abort();
    const ask = new AbortController();
    asking = ask;
    try {
      const fresh = cleanInfraCard(await api.getInfraCard(want.id, ask.signal));
      if (ask.signal.aborted || shown?.id !== want.id) return;
      if (!fresh) throw new Error("not a card");
      card = fresh;
      showNotice("");
      render();
    } catch (error) {
      if (ask.signal.aborted || shown?.id !== want.id) return;
      const gone = error instanceof Error && error.message.endsWith(" 404");
      const lists = bus.latest("infra:shown")?.lists;
      if (gone && lists === "none") showNotice(`${NO_LISTS_WORDS}. ${NO_LISTS_HINT}`);
      else showNotice(gone ? "This place is no longer in the lists." : "The engine did not answer. Trying again.");
    } finally {
      if (asking === ask) asking = null;
    }
  }

  function openCard(selection: { id: string; kind: "port" | "airport"; name: string }): void {
    shown = selection;
    card = null;
    showNotice("");
    // Until the engine answers: the name the map knew, and nothing else.
    heads(selection.kind, selection.name, "");
    for (const target of [where, planes, boards]) setText(target, null);
    setText(ships, "");
    setText(weather, "");
    setText(credit, null);
    for (const hidden of [runwaysPart, headingPart, parts.arriving.part, parts.leaving.part, camerasPart, newsPart,
      wikipedia, site]) hidden.hidden = true;
    facts.replaceChildren();
    delete facts.dataset.rows;
    form.scrollTop = 0;
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => void refresh(), REFRESH_MS);
    void refresh();
  }

  function close(): void {
    shown = null;
    card = null;
    asking?.abort();
    clearInterval(refreshTimer);
    showNotice("");
  }

  watch("infra:select", (selection) => {
    if (!selection) close();
    else {
      // The place takes the panel from the camera, the race or the hazard on show (the ship or plane stays tracked).
      if (bus.latest("camera:select")) bus.emit("camera:select", null);
      if (bus.latest("race:select")) bus.emit("race:select", null);
      if (bus.latest("hazard:select")) bus.emit("hazard:select", null);
      openCard(selection);
    }
  });
  // A camera, a race or a hazard chosen takes the panel from the place.
  for (const event of ["camera:select", "race:select", "hazard:select", "outbreaks:open"] as const) {
    bus.on(event, (selection) => { if (selection && shown !== null) closeInfra(); });
  }
  // A layer switched: the live parts change at once (the card closes with its own layer, infra.ts).
  let layersKey = "";
  bus.on("state", (state) => {
    const key = JSON.stringify(state.layers);
    if (key === layersKey) return;
    layersKey = key;
    if (shown !== null && card !== null) void refresh();
  });

  form.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("button.near") : null;
    if (!button) return;
    const { plane, ship, camera, news: item } = button.dataset;
    if (plane || ship) bus.emit("fleet:select", { id: (plane ?? ship)! });
    else if (camera) bus.emit("camera:select", { id: camera });
    else if (item) bus.emit("news:select", { id: item, from: "list" });
  });
  for (const [button, which] of [[wikipedia, "wikipedia"], [site, "site"]] as const) {
    button.addEventListener("click", () => {
      const id = shown?.id;
      if (!id || button.disabled) return;
      button.disabled = true;
      api.openPlace(which, id).then(
        () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
        (error: unknown) => {
          const gone = error instanceof Error && error.message.endsWith(" 404");
          showNotice(gone ? "There is no page to open for this place." : "The page could not be opened.");
        },
      ).finally(() => { button.disabled = false; });
    });
  }
  byId("infra-close").addEventListener("click", closeInfra);
}
