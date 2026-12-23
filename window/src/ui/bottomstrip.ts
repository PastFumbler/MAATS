// Bottom bar: the credits that must stay in sight, the button that opens all the others, and the From
// satellites button (ui/spacecard.ts: its card, and the dots of its layers that are on). Its Feeds button
// (ui/feeds.ts) opens the Feeds pop-up, whose rows are built here: the link to the engine (#link) and one row
// per feed (#sources), made by feedRows (feedslogic.ts), sorted in the page itself trouble first, so that Tab
// and a screen reader meet them in the order they are seen. A row in trouble says why under it.
// What a source has to say in words (a hint, or why it failed) is also written in the Notes slot over the map,
// where there is room to read it. The camera sources are many: they share one row, whose "Sources" opens a
// list of them beside the pop-up. The news sources (a dozen publishers and a handful of official services)
// share one row too, and so do the markets sources, and so do the governments' travel advice services; who
// they are is in the row's tooltip.
//
// Three credits must be in sight for as long as their data is: the map's always, Open-Meteo's while the
// weather readout shows, and Windy's while its cameras are on the map. Those are kept in the bar
// (#credits-kept), which gives way to nothing. Every other credit is in the credits panel (creditspanel.ts),
// opened with the "Credits" button. #credits holds only the "Test data" badge.
//
// The user's own MAATS server ("Your server", kind "maps": docs/ARCHITECTURE.md, "Maps from your server") has
// a row of its own while a map pass is set: its words say online, not reachable or limit reached, and only a
// server that cannot be used now says so over the map (the maps on this PC are drawn then).

import { bus } from "../bus";
import { summariseCameras, switchCameraSource } from "../camlogic";
import {
  COPERNICUS_WORDS, GEBCO_LINK, MAPTERHORN_LINK, PLATES_CREDIT_WORDS, PLATES_LINK, PLATES_STRIP_WORDS,
  SATELLITE_LINK, SATELLITE_STRIP_WORDS, SATELLITE_WORDS, SEABED_STRIP_WORDS, SEABED_WORDS, SERVER_DELIVERED_WORDS,
  TERRAIN_SOURCES_WORDS,
  TERRAIN_STRIP_WORDS,
} from "../creditlogic";
import { ADVISORIES_TIP } from "../advisorylogic";
import { HAZARDS_TIP } from "../hazardlogic";
import { summariseMarkets } from "../marketlogic";
import { summariseNews } from "../newslogic";
import { RACES_ANSWERING, RACES_TIP } from "../raceslogic";
import { feedRows, SHARED_KINDS } from "../feedslogic";
import type { FeedRow } from "../feedslogic";
import { CAMERAS_FROM_ZOOM, LIVE_CAMERAS_FROM_ZOOM } from "../protocol";
import type { SourceStatus, State } from "../protocol";
import { ago, count } from "./format";
import { byId, el, icon, watch } from "./kit";
import { slidePanel } from "./slide";
import { openSettings } from "./settings";
import { setTip } from "./tooltip";

const STATE_WORDS: Record<SourceStatus["state"], string> = {
  off: "off", connecting: "connecting", live: "live", stale: "old list", error: "failing",
};
/** A live source whose newest report is older than this says so in its row. */
const QUIET_SECONDS = 30;
/** Your server's light: the link's own state, in a word or two. */
const SERVER_WORDS: Record<string, string> = {
  off: "off", checking: "connecting", online: "online", unreachable: "not reachable", limited: "limit reached",
  refused: "key refused", old: "update the app",
};
/** Weather sources whose credit stands on their own card over the map (ui/wxcard.ts), not in the strip. */
const CREDITED_ON_CARD = new Set(["gfs", "fake-gfs", "rainviewer", "fake-rainviewer"]);
/** Why a row in trouble is in trouble, in a sentence under it (the last child of its row). */
function withReason(item: HTMLLIElement, row: FeedRow): HTMLLIElement {
  if ((row.state === "error" || row.state === "stale") && row.detail) item.append(el("span", "source-reason", row.detail));
  return item;
}

/** A source's own row. Its state is the row's (Your server's: by its link's state, feedslogic.ts). */
function sourceLight(source: SourceStatus, row: FeedRow): HTMLLIElement {
  const item = el("li");
  item.dataset.state = row.state;
  item.dataset.source = source.id;
  // Every row takes the keyboard: its tooltip says all it knows.
  item.tabIndex = 0;
  item.append(
    icon(`state-${row.state}`),
    el("span", "source-label", source.label),
    // What the source is for ("Ships"): the name the Feeds button's face uses. Not shown: the row has its own name.
    el("span", "source-short", row.name),
    el("span", "source-state", stateWords(source)),
  );

  // The row shows the count, and how old the newest report is once that is worth knowing. What the source
  // says in words is over the map (see notes), in the tooltip, and, for a row in trouble, under it.
  const facts: string[] = [];
  // The weather is one reading, not a number of things on the map.
  const counted = source.state === "live" && source.kind !== "weather" && source.kind !== "maps";
  if (counted) facts.push(count(source.count));
  const newest = source.age !== null && source.state !== "off" ? `newest ${ago(source.age)}` : "";
  if (newest && source.age! >= QUIET_SECONDS && source.kind !== "weather") facts.push(newest);
  if (facts.length) item.append(el("span", "source-detail", facts.join(", ")));
  const told = [source.label, stateWords(source), counted ? count(source.count) : "", source.detail, newest];
  // Your server's row is a button (DESIGN.md 9.1): "Settings" opens Settings where the server is set up.
  if (source.kind === "maps") {
    item.classList.add("is-button");
    item.setAttribute("role", "button");
    item.dataset.go = "settings";
    item.append(el("span", "feeds-go", "Settings"));
    setTip(item, `${told.filter(Boolean).join(", ")}. Click to open Settings, where your server is set up.`);
    return item;
  }
  setTip(item, told.filter(Boolean).join(", "));
  return item;
}

/** A light's state word: Your server's own words for its link; for the others, live, off, old list and so on. */
function stateWords(source: SourceStatus): string {
  if (source.kind === "maps") return SERVER_WORDS[source.server_state ?? ""] ?? STATE_WORDS[source.state];
  return STATE_WORDS[source.state];
}

const sourcesWord = (n: number): string => (n === 1 ? "1 source" : `${n} sources`);

const camerasOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "cameras");

/** The one row all camera sources share. It is a button ("Sources"): it opens the list of them beside the pop-up. */
function cameraLight(sources: SourceStatus[], listOpen: boolean): HTMLLIElement {
  const sum = summariseCameras(sources);
  const item = el("li", "is-button");
  item.dataset.state = sum.state;
  item.dataset.source = "cameras";
  item.tabIndex = 0;
  item.setAttribute("role", "button");
  item.setAttribute("aria-expanded", String(listOpen));
  item.setAttribute("aria-controls", "camera-sources");
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "Cameras"),
    el("span", "source-state", STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(sum.count)} from ${sourcesWord(sum.used)}`] : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  if (sum.failing) facts.push(`${sum.failing} not answering`);
  item.append(el("span", "source-detail", facts.join(", ")), el("span", "feeds-go", "Sources"));
  const told = sum.used
    ? `${count(sum.count)} cameras known, from ${sum.used} of ${sourcesWord(sum.total)}`
      + (sum.loading ? `; ${sum.loading} lists are still being fetched` : "")
      + (sum.failing ? `; ${sum.failing} did not answer` : "")
    : `${sum.total === 1 ? "1 camera source" : `${sum.total} camera sources`}, not in use while Cameras is off`;
  setTip(item, `${told}. Click for the list of sources.`);
  return item;
}

const newsOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "news");

/** The one light all news sources share: how many of them have answered, and who they are. */
function newsLight(sources: SourceStatus[], total: number): HTMLLIElement {
  const sum = summariseNews(sources);
  const item = el("li");
  item.dataset.state = sum.state;
  item.dataset.source = "news";
  item.tabIndex = 0;
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "News"),
    el("span", "source-state", STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(total)} from ${sum.answered} of ${sourcesWord(sum.used)}`] : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  item.append(el("span", "source-detail", facts.join(", ")));
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale")
    .map((source) => source.label);
  const told = sum.used
    ? `${count(total)} news items from ${sum.answered} of ${sourcesWord(sum.used)}: ${sum.names.join(", ")}`
      + (sum.loading ? `. ${sum.loading} ${sum.loading === 1 ? "has" : "have"} not answered yet` : "")
      + (quiet.length ? `. Not answering just now: ${quiet.join(", ")}` : "")
    : `${sum.total === 1 ? "1 news source" : `${sum.total} news sources`}, not in use while News is off`;
  setTip(item, `${told}.`);
  return item;
}

const marketsOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "markets");
/** The Markets light's word for sources that answer. */
export const MARKETS_ANSWERING = "answering";

/** The one light all markets sources share: how many figures from how many of them, and who they are. */
function marketsLight(sources: SourceStatus[], figures: number): HTMLLIElement {
  const sum = summariseMarkets(sources);
  const item = el("li");
  item.dataset.state = sum.state;
  item.dataset.source = "markets";
  item.tabIndex = 0;
  // Not "live": the sources are answering, but no figure of theirs is of this moment.
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "Markets"),
    el("span", "source-state", sum.state === "live" ? MARKETS_ANSWERING : STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(figures)} from ${sum.answered} of ${sourcesWord(sum.used)}`] : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  item.append(el("span", "source-detail", facts.join(", ")));
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale");
  // What a source says although it answered (a figure it left out, the stand-by it used).
  const noted = sources.filter((source) => source.state === "live" && source.detail)
    .map((source) => source.detail.replace(/\.$/, ""));
  const told = sum.used
    ? `${figures === 1 ? "1 market figure" : `${count(figures)} market figures`} from ${sum.answered} of ${sourcesWord(sum.used)}: ${sum.names.join(", ")}`
      + (sum.loading ? `. ${sum.loading} ${sum.loading === 1 ? "has" : "have"} not answered yet` : "")
      // Why, in the source's own words: there is no line over the map for one source of several.
      + (quiet.length ? `. Not answering just now: ${quiet.map((source) =>
        (source.detail ? `${source.label} (${source.detail.replace(/\.$/, "")})` : source.label)).join(", ")}` : "")
      + (noted.length ? `. ${noted.join(". ")}` : "")
      + ". None of these figures is live: each carries its date"
    : `${sum.total === 1 ? "1 markets source" : `${sum.total} markets sources`}, not in use while Markets is off`;
  setTip(item, `${told}.`);
  return item;
}

const racesOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "races");
const hazardsOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "hazards");
const advisoriesOf = (state: State): SourceStatus[] => state.sources.filter((source) => source.kind === "advisories");

/**
 * The one light the governments' travel advice shares: for how many countries, from how many governments
 * (docs/ARCHITECTURE.md, "Travel advice"). Never a level: the levels are each government's own.
 */
function advisoriesLight(sources: SourceStatus[], countries: number): HTMLLIElement {
  const sum = summariseNews(sources);
  const item = el("li");
  item.dataset.state = sum.state;
  item.dataset.source = "advisories";
  item.tabIndex = 0;
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "Travel advice"),
    el("span", "source-state", STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(countries)} countries from ${sum.answered} of ${sourcesWord(sum.used)}`]
    : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  item.append(el("span", "source-detail", facts.join(", ")));
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale");
  const told = sum.used
    ? `Travel advice for ${countries === 1 ? "1 country" : `${count(countries)} countries`} from ${sum.answered} of `
      + `${sourcesWord(sum.used)}: ${sum.names.join(", ")}`
      + (sum.loading ? `. ${sum.loading} ${sum.loading === 1 ? "has" : "have"} not answered yet` : "")
      + (quiet.length ? `. ${quiet.map((source) =>
        (source.detail ? `${source.label}: ${source.detail.replace(/\.$/, "")}` : `${source.label} is not answering`)).join(". ")}` : "")
      + `. ${ADVISORIES_TIP}`
    : `${sum.total === 1 ? "1 travel advice source" : `${sum.total} travel advice sources`}, not in use while Travel advice `
      + `is off. ${ADVISORIES_TIP}`;
  setTip(item, told.endsWith(".") ? told : `${told}.`);
  return item;
}

/** The one light the natural hazards' sources share: how many hazards from how many of them. */
function hazardsLight(sources: SourceStatus[], hazards: number): HTMLLIElement {
  const sum = summariseNews(sources);
  const item = el("li");
  item.dataset.state = sum.state;
  item.dataset.source = "hazards";
  item.tabIndex = 0;
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "Hazards"),
    el("span", "source-state", STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(hazards)} from ${sum.answered} of ${sourcesWord(sum.used)}`] : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  item.append(el("span", "source-detail", facts.join(", ")));
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale");
  const told = sum.used
    ? `${hazards === 1 ? "1 hazard" : `${count(hazards)} hazards`} from ${sum.answered} of ${sourcesWord(sum.used)}: `
      + sum.names.join(", ")
      + (sum.loading ? `. ${sum.loading} ${sum.loading === 1 ? "has" : "have"} not answered yet` : "")
      + (quiet.length ? `. ${quiet.map((source) =>
        (source.detail ? `${source.label}: ${source.detail.replace(/\.$/, "")}` : `${source.label} is not answering`)).join(". ")}` : "")
      + `. ${HAZARDS_TIP}`
    : `${sum.total === 1 ? "1 hazard source" : `${sum.total} hazard sources`}, not in use while Hazards is off. ${HAZARDS_TIP}`;
  setTip(item, told.endsWith(".") ? told : `${told}.`);
  return item;
}

/**
 * The one light all races sources share: how many races from how many of them, that race times are
 * published schedules, and that standings show only where a series' timing may be shown.
 */
function racesLight(sources: SourceStatus[], races: number): HTMLLIElement {
  const sum = summariseNews(sources);
  const item = el("li");
  item.dataset.state = sum.state;
  item.dataset.source = "races";
  item.tabIndex = 0;
  // Not "live": published schedules, never a live timing feed.
  item.append(icon(`state-${sum.state}`), el("span", "source-label", "Races"),
    el("span", "source-state", sum.state === "live" ? RACES_ANSWERING : STATE_WORDS[sum.state]));
  const facts = sum.used ? [`${count(races)} from ${sum.answered} of ${sourcesWord(sum.used)}`] : [sourcesWord(sum.total)];
  if (sum.loading) facts.push(`${sum.loading} still loading`);
  item.append(el("span", "source-detail", facts.join(", ")));
  const quiet = sources.filter((source) => source.state === "error" || source.state === "stale");
  const told = sum.used
    ? `${races === 1 ? "1 race" : `${count(races)} races`} from ${sum.answered} of ${sourcesWord(sum.used)}: ${sum.names.join(", ")}`
      + (sum.loading ? `. ${sum.loading} ${sum.loading === 1 ? "has" : "have"} not answered yet` : "")
      + (quiet.length ? `. ${quiet.map((source) =>
        (source.detail ? `${source.label}: ${source.detail.replace(/\.$/, "")}` : `${source.label} is not answering`)).join(". ")}` : "")
      + `. ${RACES_TIP}`
    : `${sum.total === 1 ? "1 races source" : `${sum.total} races sources`}, not in use while Races is off. ${RACES_TIP}`;
  setTip(item, told.endsWith(".") ? told : `${told}.`);
  return item;
}

/** A Feeds row's element: a source's own, or the one a shared kind's sources share. */
function lightOf(state: State, row: FeedRow): HTMLLIElement {
  const latest = (on: boolean | undefined, figure: number | undefined): number => (on ? figure ?? 0 : 0);
  switch (row.id) {
    case "cameras": return cameraLight(camerasOf(state), listOpenNow());
    case "news": return newsLight(newsOf(state), latest(state.layers.news, bus.latest("news")?.total));
    case "markets": return marketsLight(marketsOf(state), latest(state.layers.markets, bus.latest("markets")?.figures.length));
    case "races": return racesLight(racesOf(state), latest(state.layers.races, bus.latest("races")?.races.length));
    case "hazards": return hazardsLight(hazardsOf(state), latest(state.layers.hazards, bus.latest("hazards")?.hazards.length));
    case "advisories":
      return advisoriesLight(advisoriesOf(state), latest(state.layers.advisories, bus.latest("advisories")?.rows.length));
    default: {
      const source = state.sources.find((one) => one.id === row.id && !SHARED_KINDS.includes(one.kind));
      return source ? sourceLight(source, row) : el("li");
    }
  }
}

/** The list behind the Cameras light: every source, its state, what went wrong, and its switch. */
function cameraList(sources: SourceStatus[]): HTMLElement[] {
  const sum = summariseCameras(sources);
  const head = el("header");
  // Its own cross, top right (DESIGN.md 5.7: a pop-up never needs Esc).
  const cross = el("button", "icon-button");
  cross.type = "button";
  cross.id = "camera-sources-close";
  cross.setAttribute("aria-label", "Close the camera sources");
  cross.append(icon("close"));
  head.append(el("h2", "section-label", "Camera sources"),
    el("p", "", sum.used
      ? `${count(sum.count)} cameras from ${sum.used} of ${sourcesWord(sum.total)}`
      : "Switch Cameras on at the left to fetch the lists"), cross);
  const list = el("ul");
  for (const source of sources) {
    const row = el("li");
    row.dataset.state = source.state;
    row.dataset.source = source.id;
    const facts: string[] = [];
    if (source.state === "live" || source.state === "stale") {
      facts.push(count(source.count));
      if (source.age !== null) facts.push(`list from ${ago(source.age)}`);
    }
    row.append(icon(`state-${source.state}`), el("span", "source-label", source.label),
      el("span", "source-detail", facts.join(", ")), el("span", "source-state", STATE_WORDS[source.state]));
    // Without the engine's word on whether a source is in use there is nothing to switch.
    if (source.enabled !== undefined) {
      const flip = el("button", "source-switch", source.enabled ? "in use" : "not used");
      flip.type = "button";
      flip.setAttribute("role", "switch");
      flip.setAttribute("aria-checked", String(source.enabled));
      flip.setAttribute("aria-label", `Use ${source.label}`);
      flip.dataset.switch = source.id;
      row.append(flip);
    }
    // Why it failed; and for a source that is off unless asked for, the reason it is.
    const words = [source.error || source.detail, source.default_on === false ? source.licence : ""]
      .filter(Boolean).join(" ");
    if (words) row.append(el("p", "source-words", words));
    setTip(row, [source.credit, source.licence ? `Licence: ${source.licence}` : ""].filter(Boolean).join(". "));
    list.append(row);
  }
  return [head, list];
}

/** One line over the map for each running source that has something to say. */
function notes(state: State): HTMLElement[] {
  const line = (id: string, label: string, words: string, error = false): HTMLElement => {
    const made = el("p", error ? "is-error" : "");
    made.dataset.source = id;
    if (label) made.append(el("b", "", label));
    made.append(words);
    return made;
  };
  const lines = state.sources
    // The camera sources would fill the map with lines, and so would the news and the markets sources: they share the ones below.
    .filter((source) => source.detail && source.state !== "off" && !SHARED_KINDS.includes(source.kind))
    // Your server says something over the map only when it cannot be used now (its light says the rest).
    .filter((source) => source.kind !== "maps" || source.state === "stale" || source.state === "error")
    // Its words already start with "Your server": no name before them.
    .map((source) => line(source.id, source.kind === "maps" ? "" : source.label, source.detail, source.state === "error"));
  if (state.layers.cameras) {
    const zoom = bus.latest("view")?.zoom;
    const shown = bus.latest("cameras:shown");
    if (zoom !== undefined && zoom < LIVE_CAMERAS_FROM_ZOOM) {
      lines.push(line("cameras", "Cameras", "Zoom in to see cameras"));
    } else if (zoom !== undefined && zoom < CAMERAS_FROM_ZOOM) {
      lines.push(line("cameras", "Cameras", "Only the live streams out here: zoom in to see every camera"));
    } else if (shown?.more) {
      lines.push(line("cameras", "Cameras", "Too many here to show them all: zoom in to see the rest"));
    }
    // One source or two not answering is in the strip's light and its list;
    // only when none of them answered is it said here, over the map.
    const sum = summariseCameras(camerasOf(state));
    // Lists still on their way (the first start, or the daily fetch): an
    // empty map then does not mean that there are no cameras here.
    if (sum.loading) {
      lines.push(line("cameras-loading", "Cameras",
        `Fetching the camera lists: ${sum.used - sum.loading} of ${sum.used} are in`));
    }
    if (sum.state === "error") {
      lines.push(line("cameras-failing", "Cameras",
        "No camera source answered. Click Feeds at the bottom left, then Sources, to see why", true));
    }
  }
  if (state.layers.news) {
    // One publisher not answering is in the light's tooltip; only when nobody answered is it said here.
    const sum = summariseNews(newsOf(state));
    if (sum.state === "error") {
      lines.push(line("news-failing", "News", "No news source answered. Planeteer - MAATS keeps trying", true));
    }
  }
  if (state.layers.markets) {
    // One source not answering is in the light's tooltip; only when none answered is it said here.
    if (summariseMarkets(state.sources).state === "error") {
      lines.push(line("markets-failing", "Markets", "No market source answered. Planeteer - MAATS keeps trying", true));
    }
  }
  if (state.layers.races) {
    // One calendar not answering is in the light's tooltip; only when none answered is it said here.
    if (summariseNews(racesOf(state)).state === "error") {
      lines.push(line("races-failing", "Races", "No race calendar could be read. Planeteer - MAATS keeps trying", true));
    }
  }
  if (state.layers.hazards) {
    if (summariseNews(hazardsOf(state)).state === "error") {
      lines.push(line("hazards-failing", "Hazards", "No hazards source answered. Planeteer - MAATS keeps trying", true));
    }
  }
  if (state.layers.advisories) {
    if (summariseNews(advisoriesOf(state)).state === "error") {
      lines.push(line("advisories-failing", "Travel advice",
        "No government's travel advice could be read. Planeteer - MAATS keeps trying", true));
    }
  }
  return lines;
}

/** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
function creditLink(words: string, address: string, tip: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  setTip(link, tip);
  return link;
}

/** The id of the Windy Webcams source (it exists only with the user's own key). */
const WINDY = "windy";

/** The credits that must never be out of sight while their data is on show. */
function keptCredits(state: State): HTMLElement[] {
  const map = el("span", "credit-group", "Map: © OpenStreetMap contributors, Protomaps");
  map.dataset.credit = "map";
  const lines: HTMLElement[] = [map];
  // The Terrain pack's heights: Mapterhorn and Copernicus, while they are drawn (docs/ARCHITECTURE.md, "Terrain"):
  // the Terrain look, or the Seabed look's land.
  const look = bus.latest("map:look");
  // Maps from the user's own server: the same publishers' data; who delivered it is in the tooltip and the panel.
  if (look?.served?.length) {
    map.dataset.served = "true";
    setTip(map, `© OpenStreetMap contributors, Protomaps. ${SERVER_DELIVERED_WORDS}.`);
  }
  // The Satellite look's photos: VersaTiles, Copernicus Sentinel, NASA, while they are drawn (docs/ARCHITECTURE.md,
  // "Satellite (Map library)"); the full line is in its tip and the credits panel.
  if (look?.style === "satellite") {
    const satellite = el("span", "credit-group");
    satellite.dataset.credit = "satellite";
    satellite.append(creditLink(SATELLITE_STRIP_WORDS, SATELLITE_LINK, SATELLITE_WORDS));
    lines.push(satellite);
  }
  if (look?.heights ? look.heights.terrain : look?.style === "terrain") {
    const terrain = el("span", "credit-group");
    terrain.dataset.credit = "terrain";
    terrain.append(creditLink(TERRAIN_STRIP_WORDS, MAPTERHORN_LINK, `${TERRAIN_SOURCES_WORDS}. ${COPERNICUS_WORDS}`));
    lines.push(terrain);
  }
  // The sea floor: GEBCO, while it is drawn (docs/ARCHITECTURE.md, "Seabed (Map library)"); the full words and
  // "not for navigation" are in its tip and the credits panel.
  if (look?.heights ? look.heights.seabed : look?.style === "seabed") {
    const seabed = el("span", "credit-group");
    seabed.dataset.credit = "seabed";
    seabed.append(creditLink(SEABED_STRIP_WORDS, GEBCO_LINK, SEABED_WORDS));
    lines.push(seabed);
  }
  // The tectonic plates, while they are drawn: switched on and installed (docs/ARCHITECTURE.md,
  // "Tectonic plates (Map library)").
  const platesShown = bus.latest("plates:shown");
  if (platesShown?.on && platesShown.installed) {
    const plates = el("span", "credit-group");
    plates.dataset.credit = "plates";
    plates.append(creditLink(PLATES_STRIP_WORDS, PLATES_LINK, PLATES_CREDIT_WORDS));
    lines.push(plates);
  }
  // The weather's credit says what it is by itself ("Weather data by Open-Meteo.com"). The weather
  // maps' is not here: their card, in sight whenever a map is drawn, carries it in full (and the
  // credits panel); in the strip even "NOAA GFS" cut every light to a few letters at 1366 x 768 on Terrain.
  for (const source of state.sources) {
    if (source.kind !== "weather" || !source.credit || source.state === "off" || CREDITED_ON_CARD.has(source.id)) continue;
    const group = el("span", "credit-group");
    group.dataset.credit = source.id;
    group.append(/^https:\/\//.test(source.link)
      ? creditLink(source.credit, source.link, source.credit_detail || source.credit) : source.credit);
    lines.push(group);
  }
  // Windy's terms ask for its line, in its own words, wherever its cameras are shown.
  const inView = state.layers.cameras ? bus.latest("cameras:shown")?.sources ?? [] : [];
  const windy = camerasOf(state).find((source) => source.id === WINDY && source.credit);
  if (windy && inView.includes(WINDY)) {
    const group = el("span", "credit-group");
    group.dataset.credit = WINDY;
    const tip = [windy.credit, windy.licence ? `Licence: ${windy.licence}` : ""].filter(Boolean).join(". ");
    group.append(/^https:\/\//.test(windy.link) ? creditLink(windy.credit, windy.link, tip) : windy.credit);
    lines.push(group);
  }
  return lines;
}

/** What is left of the strip's other credits: the badge that says the data on show is made up. */
function testBadge(state: State): HTMLElement[] {
  const testData = state.sources.some((source) => source.id.startsWith("fake") && source.state !== "off");
  return testData ? [el("span", "credit-test", "Test data")] : [];
}

/** Rebuilds a list only when what it says has changed, so that a tooltip or a
 *  keyboard focus on it survives the status messages that arrive every second. */
function fill(target: HTMLElement, children: HTMLElement[]): void {
  const html = children.map((child) => child.outerHTML).join("");
  if (target.dataset.shown === html) return;
  target.dataset.shown = html;
  target.replaceChildren(...children);
}

let closeList: () => boolean = () => false;
let listOpenNow: () => boolean = () => false;

/** Closes the list of camera sources if it is open. True if it was. */
export function closeCameraSources(): boolean {
  return closeList();
}

export function initBottomStrip(): void {
  const strip = byId("strip-bottom");
  const link = byId("link");
  const linkIcon = byId<SVGUseElement>("link-icon");
  const linkText = byId("link-text");
  const sources = byId("sources");
  const creditArea = byId("credits");
  const keptArea = byId("credits-kept");
  const popup = byId("feeds-popup");
  const noteArea = byId("source-notes");
  const listArea = byId("camera-sources");
  let listOpen = false;

  function render(): void {
    const state = bus.latest("state");
    if (!state) return;
    const cameras = camerasOf(state);
    if (!cameras.length) listOpen = false;
    // One row per feed, in the order feedRows gives: trouble first. Built in that order, so that the page (Tab,
    // a screen reader) has them in the order they are seen.
    const lights = feedRows(state.sources).map((row) => withReason(lightOf(state, row), row));
    // A rebuilt list must not take the keyboard away from the switch just pressed.
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.switch : undefined;
    const crossFocused = document.activeElement?.id === "camera-sources-close";
    // Nor from the row the keyboard is on (every row takes it): the counts change every few seconds.
    const rowFocused = document.activeElement instanceof HTMLElement && sources.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>("li[data-source]")?.dataset.source : undefined;
    fill(sources, lights);
    if (rowFocused && !sources.contains(document.activeElement)) {
      sources.querySelector<HTMLElement>(`li[data-source="${CSS.escape(rowFocused)}"]`)?.focus({ preventScroll: true });
    }
    // It rises from the strip and sinks back into it (ui/slide.ts); emptied once it has gone.
    if (listOpen) fill(listArea, cameraList(cameras));
    slidePanel(listArea, listOpen, { side: "bottom", clip: true, closed: () => { if (!listOpen) fill(listArea, []); } });
    if (focused) listArea.querySelector<HTMLElement>(`[data-switch="${CSS.escape(focused)}"]`)?.focus();
    if (crossFocused && listOpen) byId("camera-sources-close").focus({ preventScroll: true });
    if (listOpen) placeList();
    fill(keptArea, keptCredits(state));
    fill(creditArea, testBadge(state));
    const lines = notes(state);
    fill(noteArea, lines);
    noteArea.hidden = lines.length === 0;
  }

  /**
   * The list stands on the bottom bar beside the Feeds pop-up, to its right, never on it (styles.css,
   * --sources-left). Only in a window too narrow for both side by side (under 20rem beside it) does it stand
   * over the pop-up, which stays open under it; Esc or its cross closes the list first.
   */
  function placeList(): void {
    const box = popup.hidden ? null : popup.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const left = box ? Math.round(box.right) : 0;
    const room = window.innerWidth - left - 8;
    listArea.style.setProperty("--sources-left", `${room < 20 * rem ? 0 : left}px`);
  }

  function setOpen(open: boolean): void {
    if (open === listOpen) return;
    listOpen = open;
    render();
  }
  listOpenNow = () => listOpen;
  closeList = () => {
    if (!listOpen) return false;
    setOpen(false);
    return true;
  };

  const onLight = (event: Event): boolean => event.target instanceof Element
    && event.target.closest('li[data-source="cameras"]') !== null;
  /** Your server's row: Settings, Keys, with its key row in sight. */
  const onServer = (event: Event): boolean => event.target instanceof Element
    && event.target.closest('li[data-go="settings"]') !== null;
  const serverSettings = (byKeyboard: boolean): void => {
    openSettings("keys", byKeyboard);
    document.querySelector('#settings-key-list li[data-key="maats_server"]')?.scrollIntoView({ block: "nearest" });
  };
  sources.addEventListener("click", (event) => {
    if (onLight(event)) setOpen(!listOpen);
    else if (onServer(event)) serverSettings(false);
  });
  sources.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (onLight(event)) {
      event.preventDefault();
      setOpen(!listOpen);
    } else if (onServer(event)) {
      event.preventDefault();
      serverSettings(true);
    }
  });
  // A click anywhere else puts the list away.
  document.addEventListener("mousedown", (event) => {
    if (listOpen && event.target instanceof Node && !listArea.contains(event.target) && !onLight(event)) setOpen(false);
  });
  window.addEventListener("resize", () => {
    if (listOpen) placeList();
  });
  // The switches: a source is put in or taken out of the two lists in the settings.
  listArea.addEventListener("click", (event) => {
    // Its cross: closed, and the keyboard back on the Cameras row.
    if (event.target instanceof Element && event.target.closest("#camera-sources-close")) {
      setOpen(false);
      sources.querySelector<HTMLElement>('li[data-source="cameras"]')?.focus({ preventScroll: true });
      return;
    }
    const flip = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-switch]") : null;
    const state = bus.latest("state");
    const source = state?.sources.find((one) => one.kind === "cameras" && one.id === flip?.dataset.switch);
    if (!flip || !state || !source) return;
    bus.emit("settings:set", switchCameraSource(state.settings, source, flip.getAttribute("aria-checked") !== "true"));
  });

  watch("state", render);
  bus.on("view", render);
  bus.on("cameras:shown", render);
  bus.on("map:look", render);
  bus.on("plates:shown", render);
  bus.on("news", render);
  bus.on("markets", render);
  bus.on("races", render);
  bus.on("hazards", render);
  bus.on("advisories", render);

  watch("net:link", ({ up }) => {
    link.dataset.link = up ? "up" : "down";
    linkIcon.setAttribute("href", up ? "#i-link" : "#i-warn");
    linkText.textContent = up
      ? "Engine connected"
      : "Engine connection lost. Positions are no longer updating.";
    setTip(link, linkText.textContent);
    strip.classList.toggle("is-stale", !up);
  });
}
