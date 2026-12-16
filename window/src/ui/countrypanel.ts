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
//
// Its Travel advice (round AD4; countrycardlogic.ts cardAdvice): from the
// travel advice the page already holds while that layer is on, never asked
// for the card; each government's Open button and each notice's have the
// ENGINE open the page (POST /api/open {"advisory": "<gov or kind>:<KEY>"}):
// no address is ever in the page. "Show in Travel advice" lights the row in
// the panel (bus "advisory:select").
//
// Its Disease outbreaks (round OB2; countrycardlogic.ts cardOutbreaks): from
// the hazards the page already holds while Hazards is on, never asked for
// the card: one line per outbreak on the map in the country, its other
// agencies ("Also reported by"), "Show" (the outbreak's card on the map) and
// "Open page" (the ENGINE opens the lead agency's page, POST /api/open
// {"hazard": <notice id>}); then the worldwide and regional notices that name
// the country. Every word is plain text.

import { ADVISORIES_WORDS } from "../advisorylogic";
import { api } from "../api";
import { bus } from "../bus";
import {
  aboutWords, cardAdvice, cardOutbreaks, cleanCountryCard, creditWords, flagAddress, moreWords, newsRowFacts, newsShown,
  newsWords, OUTBREAKS_CARD_NOTE, paragraphsOf, planesWords, refreshAfter, shipsWords,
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
  const adviceWords = byId("country-advice-words");
  const adviceOn = byId<HTMLButtonElement>("country-advice-on");
  const adviceList = byId<HTMLUListElement>("country-advice");
  const adviceNotices = byId("country-advice-notices");
  const adviceShow = byId<HTMLButtonElement>("country-advice-show");
  byId("country-advice-note").textContent = ADVISORIES_WORDS;
  const outbreaksWords = byId("country-outbreaks-words");
  const outbreaksOn = byId<HTMLButtonElement>("country-outbreaks-on");
  const outbreaksList = byId<HTMLUListElement>("country-outbreaks");
  const outbreaksNamed = byId("country-outbreaks-named");
  byId("country-outbreaks-note").textContent = OUTBREAKS_CARD_NOTE;

  let shown: { key: string; name: string } | null = null;
  let card: CountryCard | null = null;
  let asking: AbortController | null = null;
  let refreshTimer = 0;
  let noticeTimer = 0;
  /** "More" was pressed: every news row the engine sent shows, until another country opens. */
  let showAll = false;
  let creditKey = "";
  /** The governments whose parts were unfolded with "More" (until another country opens). */
  const partsOpen = new Set<string>();
  /** The outbreaks whose "Also reported by" line was unfolded with "More" (until another country opens). */
  const alsoOpen = new Set<string>();

  /**
   * The Disease outbreaks section, from the hazards the page holds: rebuilt only when what it says changes, the
   * keyboard kept on the same button when it is.
   */
  function fillOutbreaks(): void {
    const want = shown;
    if (!want) return;
    const state = bus.latest("state");
    const made = cardOutbreaks(state?.layers.hazards === true, bus.latest("hazards") ?? null, state?.sources ?? [], want.key);
    setText(outbreaksWords, made.words || null);
    const onHadFocus = document.activeElement === outbreaksOn;
    outbreaksOn.hidden = made.state !== "off";
    if (onHadFocus && outbreaksOn.hidden) form.focus({ preventScroll: true });
    setText(outbreaksNamed, made.named || null);
    const key = JSON.stringify([want.key, made, [...alsoOpen].sort()]);
    if (outbreaksList.dataset.rows === key) return;
    outbreaksList.dataset.rows = key;
    const active = document.activeElement;
    const had = active instanceof HTMLElement && outbreaksList.contains(active)
      ? `${active.className}|${active.dataset.id ?? ""}` : null;
    outbreaksList.replaceChildren(...made.lines.map((line) => {
      const item = el("li", "country-outbreak-line");
      item.dataset.level = String(line.tone);
      item.dataset.symbol = line.symbol;
      const buttons = el("span", "country-outbreak-buttons");
      const show = el("button", "country-outbreak-show", "Show");
      show.type = "button";
      show.dataset.id = line.select;
      show.dataset.spot = line.symbol;   // not data-locate: that is the news rows' "Show on map"
      show.setAttribute("aria-label", `Show ${line.disease} on the map`);
      const page = el("button", "country-outbreak-page", "Open page");
      page.type = "button";
      page.dataset.id = line.notice;
      page.setAttribute("aria-label", `Open ${line.agency}'s page on ${line.disease}`);
      setTip(page, `Open ${line.agency}'s own page`);
      buttons.append(show, page);
      item.append(el("span", "country-outbreak-disease", line.disease), buttons,
        el("span", "country-outbreak-words", line.words));
      if (line.also) {
        const unfolded = alsoOpen.has(line.symbol) || line.alsoShort === null;
        const also = el("p", "country-outbreak-also", unfolded ? line.also : line.alsoShort!);
        if (line.alsoShort !== null) {
          const toggle = el("button", "country-outbreak-more", unfolded ? "Less" : "More");
          toggle.type = "button";
          toggle.dataset.id = line.symbol;
          toggle.setAttribute("aria-expanded", String(unfolded));
          also.append(" ", toggle);
        }
        item.append(also);
      }
      // WHO's terms: its article's address goes with what is shown of it (as words, never a link).
      if (line.cite) item.append(el("p", "country-outbreak-cite", line.cite));
      return item;
    }));
    outbreaksList.hidden = made.lines.length === 0;
    if (had) {
      const again = [...outbreaksList.querySelectorAll<HTMLElement>("button")]
        .find((one) => `${one.className}|${one.dataset.id ?? ""}` === had);
      (again ?? form).focus({ preventScroll: true });
    }
  }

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

  /**
   * The Travel advice section, from what the page holds: rebuilt only when what it says changes, the keyboard kept
   * on the same button when it is.
   */
  function fillAdvice(): void {
    const want = shown;
    if (!want) return;
    const state = bus.latest("state");
    const on = state?.layers.advisories === true;
    const brief = bus.latest("advisories") ?? { rev: 0, govs: [], rows: [], alerts: [], notices: null };
    const sources = state?.sources.filter((source) => source.kind === "advisories") ?? [];
    const made = cardAdvice(on, brief, sources, want.key);
    setText(adviceWords, made.words || null);
    const onHadFocus = document.activeElement === adviceOn;
    adviceOn.hidden = made.state !== "off";
    adviceShow.hidden = !made.show;
    // The keyboard stays in the card when "Turn on Travel advice" hides itself.
    if (onHadFocus && adviceOn.hidden) (adviceShow.hidden ? form : adviceShow).focus({ preventScroll: true });
    const key = JSON.stringify([want.key, made, [...partsOpen].sort()]);
    if (adviceList.dataset.rows === key) return;
    adviceList.dataset.rows = key;
    const active = document.activeElement;
    const had = active instanceof HTMLElement && adviceNotices.parentElement!.contains(active)
      && (adviceList.contains(active) || adviceNotices.contains(active))
      ? active.className + (active.dataset.gov ?? active.dataset.kind ?? "") : null;
    const name = card?.name ?? want.name;
    adviceList.replaceChildren(...made.lines.map((line) => {
      const item = el("li", "country-advice-line");
      item.dataset.gov = line.gov;
      item.dataset.level = String(line.level ?? 0);
      item.append(el("span", "country-advice-gov", line.name), el("span", "country-advice-words", line.words));
      if (line.reading) {
        item.dataset.reading = "true";
        return item;
      }
      if (line.page) {
        const open = el("button", "country-advice-page");
        open.type = "button";
        open.dataset.gov = line.gov;
        open.append(icon("open"));
        open.setAttribute("aria-label", `Open the ${line.name} government's page on ${name}`);
        setTip(open, `Open the ${line.name} government's own page on ${name}`);
        item.append(open);
      }
      if (line.date) item.append(el("span", "country-advice-date", line.date));
      if (line.parts) {
        const unfolded = partsOpen.has(line.gov) || line.partsShort === null;
        const parts = el("p", "country-advice-parts", unfolded ? line.parts : line.partsShort!);
        if (line.partsShort !== null) {
          const toggle = el("button", "country-advice-more", unfolded ? "Less" : "More");
          toggle.type = "button";
          toggle.dataset.gov = line.gov;
          toggle.setAttribute("aria-expanded", String(unfolded));
          parts.append(" ", toggle);
        }
        item.append(parts);
      }
      return item;
    }));
    adviceList.hidden = made.lines.length === 0;
    adviceNotices.hidden = !made.noticesShown;
    const head = adviceNotices.querySelector<HTMLElement>(".country-advice-head")!;
    const note = adviceNotices.querySelector<HTMLElement>(".country-advice-note")!;
    const list = adviceNotices.querySelector<HTMLUListElement>(".country-advice-notice-list")!;
    head.textContent = made.noticesHead;
    note.textContent = made.noticesWords ? `${made.noticesNote} ${made.noticesWords}` : made.noticesNote;
    list.setAttribute("aria-label", `${made.noticesHead}: official notices about ${name}`);
    list.hidden = made.notices.length === 0;
    list.replaceChildren(...made.notices.map((line) => {
      const item = el("li");
      item.dataset.kind = line.kind;
      const words = el("span", "", line.words);
      setTip(words, line.tip);
      item.append(words);
      if (line.page) {
        const open = el("button", "country-advice-notice-page");
        open.type = "button";
        open.dataset.kind = line.kind;
        open.append(icon("open"));
        const whose = line.words.split(":")[0];
        open.setAttribute("aria-label", `Open ${whose}'s own page (${name})`);
        setTip(open, `Open ${whose}'s own page`);
        item.append(open);
      }
      return item;
    }));
    if (had) {
      const again = [...adviceList.querySelectorAll<HTMLElement>("button"), ...list.querySelectorAll<HTMLElement>("button")]
        .find((one) => one.className + (one.dataset.gov ?? one.dataset.kind ?? "") === had);
      (again ?? form).focus({ preventScroll: true });
    }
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
    fillAdvice();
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
    partsOpen.clear();
    delete adviceList.dataset.rows;
    fillAdvice();
    alsoOpen.clear();
    delete outbreaksList.dataset.rows;
    fillOutbreaks();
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
  // The travel advice the page holds (only while its layer is on), and the layer on or off.
  bus.on("advisories", fillAdvice);
  bus.on("state", fillAdvice);
  adviceOn.addEventListener("click", () => bus.emit("layers:set", { advisories: true }));
  // The hazards the page holds (only while Hazards is on), and the layer and the sources switched.
  bus.on("hazards", fillOutbreaks);
  bus.on("state", fillOutbreaks);
  outbreaksOn.addEventListener("click", () => bus.emit("layers:set", { hazards: true }));
  adviceShow.addEventListener("click", () => { if (shown) bus.emit("advisory:select", { key: shown.key }); });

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
    // Travel advice: a government's page or a notice's source page, opened by the engine; More / Less of the parts.
    const page = target?.closest<HTMLButtonElement>("button.country-advice-page, button.country-advice-notice-page");
    const which = page?.dataset.gov ?? page?.dataset.kind;
    if (page && which && shown && !page.disabled) {
      page.disabled = true;
      api.openAdvisory(which, shown.key).then(
        () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
        () => showNotice("The page could not be opened."),
      ).finally(() => { page.disabled = false; });
      return;
    }
    // Disease outbreaks: "Show" opens the outbreak's card on the map; "Open page" has the engine open the lead
    // agency's page; More / Less of the "Also reported by" line.
    const showOutbreak = target?.closest<HTMLButtonElement>("button.country-outbreak-show");
    if (showOutbreak?.dataset.id) {
      bus.emit("hazard:select", { id: showOutbreak.dataset.id, from: "list" });
      bus.emit("hazard:locate", { id: showOutbreak.dataset.spot ?? showOutbreak.dataset.id });
      return;
    }
    const outbreakPage = target?.closest<HTMLButtonElement>("button.country-outbreak-page");
    if (outbreakPage?.dataset.id && !outbreakPage.disabled) {
      outbreakPage.disabled = true;
      api.openHazard(outbreakPage.dataset.id).then(
        () => showNotice("Opened in your browser.", OPENED_SHOWN_MS),
        () => showNotice("The page could not be opened."),
      ).finally(() => { outbreakPage.disabled = false; });
      return;
    }
    const alsoToggle = target?.closest<HTMLButtonElement>("button.country-outbreak-more");
    if (alsoToggle?.dataset.id) {
      const id = alsoToggle.dataset.id;
      if (alsoOpen.has(id)) alsoOpen.delete(id);
      else alsoOpen.add(id);
      fillOutbreaks();
      return;
    }
    const toggle = target?.closest<HTMLButtonElement>("button.country-advice-more");
    if (toggle?.dataset.gov) {
      const gov = toggle.dataset.gov;
      if (partsOpen.has(gov)) partsOpen.delete(gov);
      else partsOpen.add(gov);
      fillAdvice();
    }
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
