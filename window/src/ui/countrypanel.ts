// The details panel in its country form (docs/ARCHITECTURE.md, "Countries",
// "The card"): the country chosen on the map, with its flag, a short
// description and its key facts as the engine read them from the English
// Wikipedia (once, then kept on this PC), the credit the licence asks for, the
// ships flagged there and the planes registered there among those the engine
// holds, and the news it holds that names the country or lies in it, each row
// with "Show on map". It is asked again every few seconds while open (sooner
// while the article is being read the first time).
//
// Every word is plain text (textContent). The flag is a picture of the page's
// own files, named by the engine only when it is there. The two link buttons
// have the ENGINE open the page (POST /api/open {"country": "wikipedia:<key>"}),
// the address it kept. (The credits panel shows the article's address too, built
// from its title by creditlogic.ts; its link also has the engine open it.)
// Made-up words (--source fake) are credited as test data, with no buttons.

import { api } from "../api";
import { bus } from "../bus";
import {
  aboutWords, cleanCountryCard, creditWords, flagAddress, moreWords, newsRowFacts, newsShown, newsWords, paragraphsOf,
  planesWords, refreshAfter, shipsWords,
} from "../countrycardlogic";
import type { CountryCredit } from "../creditlogic";
import type { CountryCard } from "../protocol";
import { ago, secondsSince } from "./format";
import { byId, el, fillPairs, icon, watch } from "./kit";
import { setTip } from "./tooltip";

const OPENED_SHOWN_MS = 6000;

/** Closes the country form (the country is let go on the map too; Esc does the same, ui/shortcuts.ts). */
function closeCountryCard(): void {
  if (bus.latest("country:select")) bus.emit("country:select", null);
}

export function initCountryPanel(): void {
  const flag = byId<HTMLImageElement>("country-flag");
  const globe = byId("country-icon");
  const title = byId("country-title");
  const short = byId("country-short");
  const notice = byId("country-notice");
  const form = byId("country-form");
  const state = byId("country-state");
  const description = byId("country-description");
  const facts = byId("country-facts");
  const credit = byId("country-credit");
  const actions = byId("country-actions");
  const wikipedia = byId<HTMLButtonElement>("country-wikipedia");
  const licence = byId<HTMLButtonElement>("country-licence");
  const ships = byId("country-ships");
  const planes = byId("country-planes");
  const newsLine = byId("country-news-words");
  const news = byId("country-news");
  const more = byId<HTMLButtonElement>("country-more");

  let shown: { key: string; name: string } | null = null;
  let card: CountryCard | null = null;
  let asking: AbortController | null = null;
  let refreshTimer = 0;
  let noticeTimer = 0;
  /** "More" was pressed: every news row the engine sent shows, until another country opens. */
  let showAll = false;
  let creditKey = "";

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

  /** The flag: its picture, or (none, or it would not load) the globe sign; never an error. */
  function showFlag(address: string | null, name: string): void {
    if (address === null) {
      flag.hidden = true;
      flag.removeAttribute("src");
    } else if (flag.getAttribute("src") !== address) {
      flag.hidden = true;
      flag.alt = `Flag of ${name}`;
      flag.src = address;
    }
    globe.classList.toggle("is-off", address !== null && !flag.hidden);
  }
  flag.addEventListener("load", () => {
    if (!flag.getAttribute("src")) return;
    flag.hidden = false;
    globe.classList.add("is-off");
  });
  flag.addEventListener("error", () => {
    flag.hidden = true;
    globe.classList.remove("is-off");
  });

  /** What the credits panel credits for the card on show: said only when it changes. */
  function tellCredit(credit: CountryCredit | null): void {
    const key = JSON.stringify(credit);
    if (key === creditKey) return;
    creditKey = key;
    bus.emit("country:credit", credit);
  }

  function fillNews(one: CountryCard): void {
    setText(newsLine, newsWords(one.news));
    newsLine.classList.toggle("is-quiet", one.news.count === 0);
    const rows = newsShown(one.news.rows, showAll);
    // Rebuilt only when what it says changes (each row's age is said in minutes): a button
    // under the keyboard is not taken away for nothing, and keeps the keyboard when it is.
    const ages = rows.map((row) => ago(secondsSince(row[3])));
    const key = JSON.stringify([rows, ages]);
    if (news.dataset.rows !== key) {
      news.dataset.rows = key;
      const active = document.activeElement;
      const had = active instanceof HTMLElement && news.contains(active)
        ? { id: active.dataset.news ?? active.dataset.locate, locate: active.dataset.locate !== undefined } : null;
      news.replaceChildren(...rows.map((row, index) => {
        const line = el("li");
        const choose = el("button", "near");
        choose.type = "button";
        choose.dataset.news = row[0];
        const said = newsRowFacts(row, ages[index]!);
        choose.setAttribute("aria-label", `Open the news item: ${row[1]} (${said})`);
        choose.append(el("span", "near-name", row[1]), el("span", "near-facts", said));
        // "Show on map": beside the row, never inside it (a button holds no button), as on the News tab.
        const find = el("button", "news-locate");
        find.type = "button";
        find.dataset.locate = row[0];
        find.setAttribute("aria-label", `Show on map: ${row[1]}`);
        setTip(find, "Show on map");
        find.append(icon("locate"));
        line.append(choose, find);
        return line;
      }));
      if (had?.id) {
        const again = news.querySelector<HTMLElement>(had.locate
          ? `button[data-locate="${CSS.escape(had.id)}"]` : `button[data-news="${CSS.escape(had.id)}"]`);
        (again ?? form).focus({ preventScroll: true });
      }
    }
    news.hidden = rows.length === 0;
    const words = showAll ? null : moreWords(one.news);
    setText(more, words);
  }

  function render(): void {
    const one = card;
    if (!one) return;
    setText(title, one.name);
    showFlag(flagAddress(one.flag), one.name);
    const about = one.about;
    setText(short, about.short);
    setText(state, aboutWords(about));
    const parts = paragraphsOf(about.description);
    const partsKey = JSON.stringify(parts);
    if (description.dataset.rows !== partsKey) {
      description.dataset.rows = partsKey;
      description.replaceChildren(...parts.map((part) => el("p", "", part)));
    }
    fillPairs(facts, about.facts, { plainText: true });
    const credited = creditWords(about);
    setText(credit, credited);
    actions.hidden = about.link !== "wikipedia";
    setText(ships, shipsWords(one));
    ships.classList.toggle("is-quiet", !one.counts.ships.on || one.cc === null);
    setText(planes, planesWords(one));
    planes.classList.toggle("is-quiet", !one.counts.planes.on || one.cc === null);
    fillNews(one);
    const madeUp = about.state === "kept" && about.made_up;
    tellCredit({ key: one.key, name: one.name, title: credited && !madeUp ? about.title : null,
      shortened: about.shortened, flag: one.flag !== null, madeUp });
  }

  function schedule(): void {
    clearTimeout(refreshTimer);
    if (shown) refreshTimer = window.setTimeout(() => void refresh(), refreshAfter(card));
  }

  async function refresh(): Promise<void> {
    const want = shown;
    if (!want) return;
    asking?.abort();
    const ask = new AbortController();
    asking = ask;
    try {
      const fresh = cleanCountryCard(await api.getCountryCard(want.key, ask.signal));
      if (ask.signal.aborted || shown?.key !== want.key) return;
      if (!fresh || fresh.key !== want.key) throw new Error("not a card");
      card = fresh;
      showNotice("");
      render();
    } catch (error) {
      if (ask.signal.aborted || shown?.key !== want.key) return;
      const gone = error instanceof Error && error.message.endsWith(" 404");
      showNotice(gone ? "This country's card is not available (is the Countries switch on?)."
        : "The engine did not answer. Trying again.");
    } finally {
      if (asking === ask) asking = null;
      if (shown?.key === want.key && !ask.signal.aborted) schedule();
    }
  }

  function openCard(selection: { key: string; name: string }): void {
    shown = { key: selection.key, name: selection.name };
    card = null;
    clearTimeout(refreshTimer);
    showAll = false;
    showNotice("");
    // Until the engine answers: the name the map knew, and nothing else.
    setText(title, selection.name);
    showFlag(null, selection.name);
    for (const target of [short, state, credit]) setText(target, null);
    setText(ships, "");
    setText(planes, "");
    setText(newsLine, "");
    setText(more, null);
    actions.hidden = true;
    for (const list of [description, facts, news]) {
      list.replaceChildren();
      delete list.dataset.rows;
    }
    news.hidden = true;
    form.scrollTop = 0;
    tellCredit({ key: selection.key, name: selection.name, title: null, shortened: false, flag: false });
    void refresh();
  }

  function close(): void {
    shown = null;
    card = null;
    asking?.abort();
    clearTimeout(refreshTimer);
    showNotice("");
    tellCredit(null);
  }

  watch("country:select", (selection) => {
    if (!selection) {
      close();
      return;
    }
    if (shown?.key === selection.key) return;
    // The country takes the panel from the camera, the race, the hazard or the place on show (the ship or plane stays
    // tracked); those let the country go in turn when chosen (countries.ts).
    if (bus.latest("camera:select")) bus.emit("camera:select", null);
    if (bus.latest("race:select")) bus.emit("race:select", null);
    if (bus.latest("hazard:select")) bus.emit("hazard:select", null);
    if (bus.latest("infra:select")) bus.emit("infra:select", null);
    openCard(selection);
  });
  // A layer switched: the counts and the news change at once.
  let layersKey = "";
  bus.on("state", (now) => {
    const key = JSON.stringify(now.layers);
    if (key === layersKey) return;
    layersKey = key;
    if (shown !== null && card !== null) void refresh();
  });

  form.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const find = target?.closest<HTMLElement>("button[data-locate]");
    if (find) {
      // "Show on map": the map flies to the item (its own position, else the country's) and marks the spot.
      const row = card?.news.rows.find((one) => one[0] === find.dataset.locate);
      if (row) bus.emit("news:locate", { id: row[0], lat: row[4], lon: row[5] });
      return;
    }
    const item = target?.closest<HTMLElement>("button[data-news]")?.dataset.news;
    if (item) bus.emit("news:select", { id: item, from: "list" });
  });
  more.addEventListener("click", () => {
    showAll = true;
    // The keyboard goes on to the first row "More" brought.
    const first = card ? newsShown(card.news.rows, false).length : 0;
    if (card) fillNews(card);
    news.querySelectorAll<HTMLElement>("button[data-news]")[first]?.focus({ preventScroll: false });
  });
  for (const [button, which] of [[wikipedia, "wikipedia"], [licence, "licence"]] as const) {
    button.addEventListener("click", () => {
      const key = shown?.key;
      if (!key || button.disabled) return;
      button.disabled = true;
      api.openCountry(which === "licence" ? "licence" : `wikipedia:${key}`).then(
        () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
        () => showNotice("The page could not be opened."),
      ).finally(() => { button.disabled = false; });
    });
  }
  byId("country-close").addEventListener("click", closeCountryCard);
}
