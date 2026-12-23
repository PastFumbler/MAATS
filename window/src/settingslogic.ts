// The plain rules of the Settings panel (docs/ARCHITECTURE.md, "Settings
// panel"), kept apart from the page so that they can be tested without a
// browser: the news sources' groups and plain names, the words for the ship
// filter's state, sizes in Windows' wording, the words for a key's state, the
// words of the Data tab, and the checking of what the engine answers.
//
// Everything that comes from the engine is untrusted: anything that is not in
// the shape of the contract is dropped. No answer of the engine carries a key,
// and nothing here could put one anywhere: a key row holds at most the last
// four characters the engine chose to send.

import { CHOICE_WORDS, CHOICES, isFiltering } from "./filterlogic";
import { KEY_NAMES } from "./protocol";
import type {
  KeyAnswer, KeyName, KeyRow, KeyTest, LinkId, Pack, PlacesJob, Places, ShipFilter, SourceStatus, Storage, StoragePart,
} from "./protocol";

export const SECTIONS = ["display", "ships", "news", "hazards", "cameras", "keys", "data", "about"] as const;
export type Section = typeof SECTIONS[number];

export function isSection(value: unknown): value is Section {
  return typeof value === "string" && (SECTIONS as readonly string[]).includes(value);
}

/** "Saved" stays beside a switch this long. */
export const SAID_FOR_MS = 2000;
/** At most one test of a key in this long (the engine counts too). */
export const TEST_EVERY_MS = 30_000;
/** After the sentence of a first Windy key, the page reloads after this long. */
export const RELOAD_AFTER_MS = 1500;
/** The note kept in sessionStorage over that reload: Settings opens again at Your keys. */
export const RELOAD_MARK = "maats-settings-after-reload";
/** The line shown after that reload. */
export const WINDY_SAVED_WORDS = "Windy webcams key saved. Windy's cameras show from zoom 9 while Cameras is on.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Plain text of at most `most` characters, on one line; anything else is null. */
function plain(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  // Control characters are taken out; the page puts every word in as plain text anyway.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return [...text].slice(0, most).join("");
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// ---------------------------------------------------------------- the keys

export interface KeyPlace {
  name: KeyName;
  /** What the row is called. */
  shownAs: string;
  /** What the key adds, in one line. */
  adds: string;
  /** Where to get one: the button's words and the fixed address the engine opens. Null: nowhere. */
  get: { words: string; link: LinkId } | null;
  /** Whether a new key can be typed in (and tested) from the page. */
  entry: boolean;
  placeholder: string;
  /** The words of the save button. */
  saveWords: string;
  /** The question asked in the row before a removal. */
  removeAsk: string;
  /**
   * A second box for the service's address, for a key pasted alone (Server maps: a map pass holds both). Like the
   * key, what is typed in it is sent once and never shown again.
   */
  address?: { placeholder: string; note: string };
}

/** The rows of Your keys, in their order. */
export const KEY_PLACES: readonly KeyPlace[] = [
  {
    name: "windy_webcams", shownAs: "Windy webcams key", adds: "Tens of thousands more cameras, from zoom 9.",
    get: { words: "Get a free key at api.windy.com", link: "windy-keys" }, entry: true,
    placeholder: "Paste a new key", saveWords: "Save", removeAsk: "Remove the Windy webcams key from this PC?",
  },
  {
    name: "openwaters_token", shownAs: "Open Waters token",
    adds: "Higher limits for ships world-wide: a larger area at a time. Ships work without it.",
    get: { words: "Make one at openwaters.io: in your browser, no account", link: "openwaters-token" }, entry: true,
    placeholder: "Paste a new token", saveWords: "Test and save", removeAsk: "Remove the Open Waters token from this PC?",
  },
  {
    // docs/ARCHITECTURE.md, "Maps from your server": only people the server's owner gives a map pass to see its maps.
    name: "maats_server", shownAs: "Server maps",
    adds: "Sharp street and satellite maps from a MAATS server, for the people its owner gives a map pass to. "
      + "Without one, the maps on this PC are used.",
    get: null, entry: true, placeholder: "Paste the map pass (maats-pass:...)", saveWords: "Test and save",
    removeAsk: "Remove the map pass from this PC? The maps on this PC are used again.",
    address: {
      placeholder: "Server address, only with a key alone",
      note: "Paste the whole map pass the owner gave you, or its key alone with the server's address in the second box. "
        + "It is saved only when the server accepts it, and never shown again here.",
    },
  },
  {
    name: "windy_map_forecast", shownAs: "Windy map forecast key (not used yet)",
    adds: "Planeteer - MAATS does not use this key. Its free version is for development only.",
    get: null, entry: false, placeholder: "", saveWords: "", removeAsk: "Remove the Windy map forecast key from this PC?",
  },
];

export function isKeyName(value: unknown): value is KeyName {
  return typeof value === "string" && (KEY_NAMES as readonly string[]).includes(value);
}

const TEST_RESULTS = ["accepted", "refused", "no answer"] as const;

export function cleanTest(raw: unknown): KeyTest | null {
  if (!isObject(raw)) return null;
  if (!(TEST_RESULTS as readonly unknown[]).includes(raw.result) || !finite(raw.at)) return null;
  return { result: raw.result as KeyTest["result"], said: plain(raw.said, 300) ?? "", at: raw.at };
}

/** The last four characters the engine sends of a long key: exactly four visible characters, or nothing. */
function cleanEnds(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const characters = [...value];
  return characters.length === 4 && /^[\x21-\x7e]{4}$/.test(value) ? value : null;
}

export function cleanKeyRow(raw: unknown): KeyRow | null {
  if (!isObject(raw) || !isKeyName(raw.name) || typeof raw.set !== "boolean") return null;
  const place = KEY_PLACES.find((one) => one.name === raw.name)!;
  return {
    name: raw.name,
    label: plain(raw.label, 80) || place.shownAs,
    set: raw.set,
    // Server maps: nothing of the map pass is shown once saved, not even its last characters (its key's).
    ends: raw.set && raw.name !== "maats_server" ? cleanEnds(raw.ends) : null,
    used: typeof raw.used === "boolean" ? raw.used : place.entry,
    testable: typeof raw.testable === "boolean" ? raw.testable : place.entry,
    test: cleanTest(raw.test),
  };
}

/** GET /api/keys: the rows, by name. A row that is not in the contract's shape is left out. */
export function cleanKeyList(raw: unknown): Map<KeyName, KeyRow> {
  const rows = new Map<KeyName, KeyRow>();
  if (!isObject(raw) || !Array.isArray(raw.keys)) return rows;
  for (const one of raw.keys) {
    const row = cleanKeyRow(one);
    if (row && !rows.has(row.name)) rows.set(row.name, row);
  }
  return rows;
}

/** The answer of a save, a test or a removal; null when it is not the contract's shape. */
export function cleanKeyAnswer(raw: unknown): KeyAnswer | null {
  if (!isObject(raw)) return null;
  const key = cleanKeyRow(raw.key);
  if (!key) return null;
  return {
    key,
    said: plain(raw.said, 300) ?? "",
    saved: typeof raw.saved === "boolean" ? raw.saved : null,
    test: cleanTest(raw.test),
    reload: raw.reload === true,
  };
}

const twoDigits = (n: number): string => String(n).padStart(2, "0");

/** "14:02", on this PC's clock. */
export function localTime(at: number): string {
  const date = new Date(at * 1000);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

/** "Set · ends a1b2 · accepted 14:02", "Set", "Not set". */
export function keyStateWords(row: KeyRow | null, time: (at: number) => string = localTime): string {
  if (!row) return "Not known";
  const words = [row.set ? "Set" : "Not set"];
  if (row.set && row.ends) words[0] = `Set · ends ${row.ends}`;
  if (row.test) words.push(`${row.test.result} ${time(row.test.at)}`);
  return words.join(" · ");
}

/** How long to wait before testing again, from a refusal such as "Try again in 25 s". */
export function waitFromSentence(sentence: string | null): number | null {
  const found = sentence?.match(/in (\d{1,3}) s\b/);
  return found ? Number(found[1]) * 1000 : null;
}

/**
 * Whether "Test and save" waits as well as Test. Saving an Open Waters token
 * asks Open Waters first, so it is held to the same one test every 30 s; but
 * the very token the Test button just had accepted is saved without asking
 * again (the engine checks it is the same token), so after an accepted test
 * the button stays ready. A Windy key is saved without a test: never held.
 */
export function saveWaits(name: KeyName, waitMs: number, acceptedJustNow: boolean): boolean {
  return asksFirst(name) && waitMs > 0 && !acceptedJustNow;
}

/** The keys saved only once their service accepted them: the Open Waters token, and Server maps' map pass. */
export function asksFirst(name: KeyName): boolean {
  return name === "openwaters_token" || name === "maats_server";
}

/** The line under a key's buttons while the 30-second wait runs; "" when there is none. */
export function waitWords(name: KeyName, waitMs: number, acceptedJustNow: boolean): string {
  if (waitMs <= 0) return "";
  const seconds = Math.max(1, Math.ceil(waitMs / 1000));
  if (!asksFirst(name)) return `One test every 30 seconds: you can test again in ${seconds} s.`;
  const server = name === "maats_server";
  if (acceptedJustNow) {
    return `To save this ${server ? "map pass" : "token"}, paste it again${server ? " (and the server's address, if you typed one)" : ""} `
      + "and press Test and save. "
      + `Another test in ${seconds} s.`;
  }
  return `${server ? "Your server" : "Open Waters"} is asked once every 30 seconds: you can test or save again in `
    + `${seconds} s.`;
}

/** The map's view kept in sessionStorage over the reload of a first Windy key. */
export const RELOAD_VIEW = "maats-settings-view-before-reload";

export interface KeptView {
  center: [number, number];
  zoom: number;
}

/** The note of the map's view, or null for a view that makes no sense. */
export function viewNote(center: [number, number], zoom: number): string | null {
  return readViewNote(JSON.stringify({ center, zoom }), 0, 24) ? JSON.stringify({ center, zoom }) : null;
}

/** The view kept over the reload, checked: anything odd is null and the map starts as usual. */
export function readViewNote(text: string | null, minZoom: number, maxZoom: number): KeptView | null {
  if (text === null || text.length > 200) return null;
  let note: unknown;
  try {
    note = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(note) || !Array.isArray(note.center) || note.center.length !== 2) return null;
  const [lon, lat] = note.center as unknown[];
  const zoom = note.zoom;
  if (!finite(lon) || !finite(lat) || !finite(zoom)) return null;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 85.06 || zoom < minZoom || zoom > maxZoom) return null;
  return { center: [lon, lat], zoom };
}

// ---------------------------------------------------------------- the ship filter

/** "Off: every ship is shown"; "On (Flag, Type): showing 1,204 of 18,900 ships"; or what Ships being off means. */
export function filterStateWords(filter: ShipFilter, shipsOn: boolean, shown: number, held: number): string {
  const filtering = isFiltering(filter);
  if (!shipsOn) {
    return filtering ? "Ships are off. Your filter is kept for when you switch them on." : "Ships are off. No filter is set.";
  }
  if (!filtering) return "Off: every ship is shown";
  const choices = CHOICES.filter((choice) => filter[choice] !== undefined).map((choice) => CHOICE_WORDS[choice]);
  const number = new Intl.NumberFormat();
  return `On (${choices.join(", ")}): showing ${number.format(shown)} of ${number.format(held)} ${held === 1 ? "ship" : "ships"}`;
}

// ---------------------------------------------------------------- the news sources

export type NewsGroupId = "press" | "regional" | "trucking" | "alerts" | "chokepoints" | "oil" | "world" | "other";

export interface NewsSourceRow {
  id: string; name: string;
  /** On: not in `news_off`; for an opt-in source, also in `news_on`. */
  on: boolean;
  /**
   * Starts off (its terms allow personal use only, or its host refuses
   * the app): its switch saves `news_on`.
   */
  optIn: boolean;
  state: SourceStatus["state"];
  age: number | null;
  /** A line about the source under its row, or "". */
  note: string;
}

export interface NewsGroup { id: NewsGroupId; heading: string; note: string; rows: NewsSourceRow[]; }

const GROUP_HEADINGS: Record<NewsGroupId, string> = {
  press: "Trade press", regional: "Regional and local news", trucking: "US trucking", alerts: "Official alerts",
  chokepoints: "Chokepoints",
  oil: "Oil price", world: "World today", other: "Other",
};
const GROUP_NOTES: Partial<Record<NewsGroupId, string>> = {
  press: "Planeteer - MAATS shows only the headline and a link to the article. JOC, MarineLink, Seatrade, "
    + "STAT Times, OilPrice.com and the Panama Canal Authority allow personal use only. "
    + "The Panama Canal Authority starts off: switching it on is your choice. "
    + "Seven feeds whose terms say the same start off too: Railway Gazette International, RailFreight.com, "
    + "RailwayPRO, Transport Topics, Logistics Manager, The Waterways Journal and Offshore Engineer. "
    + "The Maritime and Port Authority of Singapore and Logistics Update Africa start off for the same reason, "
    + "and Manifold Times because its terms could not be read. "
    + "Notices from HM Coastguard, the MAIB, the AAIB, the RAIB, EMSA and EASA news can also get a TL;DR when you "
    + "open one (see TL;DR above).",
  world: "Short world events from Wikipedia's Current events page, by Wikipedia's contributors (CC BY-SA 4.0), "
    + "shown under the busiest places. Read at most every 30 minutes while the News layer is on.",
  trucking: "Road freight news for the United States, also gathered in its own US trucking part of the News tab. "
    + "Stories that name a US city and tell of a closure, crash, strike or bad weather get a pin on the map. "
    + "Land Line shows only the headline and a link to the article.",
  regional: "General news from local and regional publishers, so that the Area button finds more. Planeteer - "
    + "MAATS shows only the headline and a link to the article. These headlines never set off the alert banner, "
    + "except for a ship sinking. Feeds whose terms allow personal use only or websites only, and a news agency "
    + "with no terms to be found, start off: switching them on is your choice.",
};
/**
 * The regional and local news feeds (10 December 2026): the engine's press.GENERAL, the same ids (a test
 * compares the two). Their headlines never set off the alert banner.
 */
export const REGIONAL_NEWS: readonly string[] = [
  "press-mercopress", "press-mexico-news-daily", "press-tico-times", "press-batimes", "press-agencia-brasil",
  "press-premium-times", "press-africanews", "press-egypt-independent", "press-aa", "press-middle-east-eye",
  "press-ukrinform", "press-err", "press-notes-from-poland", "press-iceland-review", "press-vnexpress",
  "press-bangkok-post", "press-antara", "press-economynext", "press-post-courier",
];
/**
 * US trucking (23 December 2026): the engine's sources.TRUCKING_IDS and its made-up ones, the same ids in the same
 * order (a test compares the two). Checked before the "press-" rule, so Land Line is in this group, not the trade press.
 */
export const TRUCKING_NEWS: readonly string[] = [
  "press-land-line", "fmcsa", "diesel-retail", "fake-trucking", "fake-diesel",
];
/** Feeds added on 7 and 10 December 2026: personal use only by their terms, or no terms to be found. */
const PERSONAL_USE = "Off at first: its terms allow personal use only.";
const NO_TERMS = "Its terms could not be found; its robots file lets programs read its feed.";
/** Feeds added on 10 December 2026 whose terms say nothing about their feed. */
const TERMS_SILENT = "Its terms say nothing about its feed; its robots file lets programs read it.";

/** The official services, in the panel's order, with their plain names. */
const OFFICIAL: readonly (readonly [string, string])[] = [
  ["usgs", "USGS earthquakes"], ["tsunami", "NOAA tsunami warning centres"], ["nhc", "NOAA hurricane centre"],
  ["eonet", "NASA natural events (EONET)"], ["nga", "NGA navigation warnings"],
  ["ukmto", "UKMTO shipping security reports"], ["easa", "EASA conflict-zone airspace advice"],
  ["faa", "FAA airport status"], ["gdacs", "GDACS disaster alerts"], ["eia", "EIA energy articles"],
];
const NAMES: Record<string, string> = {
  ...Object.fromEntries(OFFICIAL), portwatch: "IMF PortWatch", oil: "Brent oil price in the News panel",
  wikipedia: "Wikipedia: Current events (World today)",
  fmcsa: "FMCSA rules (Federal Register)", "diesel-retail": "US diesel price (EIA)",
};
const NOTES: Record<string, string> = {
  gdacs: "Off at first. This site's robots file asks programs to stay away: visits only 04:00 to 06:45 UTC. "
    + "Switching it on is your choice.",
  eia: "Off at first. This site's robots file asks programs to stay away from its articles feed. "
    + "Switching it on is your choice.",
  faa: "Its terms could not be found; US government work is normally public domain.",
  ukmto: "Off at first: its website turns this app away at the moment (HTTP 403). Royal Navy reports "
    + "of attacks, hijackings and suspicious approaches, each with its position; switch it on to try again.",
  easa: "The EU air safety agency's advice to airlines on war-zone airspace. Bulletins that name only a "
    + "country are in the list without a place on the map.",
  "press-pancanal": "Off at first: its terms allow personal use only. Asked at most once an hour.",
  "press-railway-gazette": PERSONAL_USE, "press-railfreight": PERSONAL_USE, "press-railwaypro": PERSONAL_USE,
  "press-transport-topics": PERSONAL_USE, "press-logistics-manager": PERSONAL_USE,
  "press-waterways-journal": PERSONAL_USE, "press-offshore-engineer": PERSONAL_USE,
  "press-baird": NO_TERMS, "press-global-trade": NO_TERMS, "press-dc-velocity": NO_TERMS, "press-land-line": NO_TERMS,
  "press-cargoforwarder": NO_TERMS, "press-payload-asia": NO_TERMS,
  // 10 December 2026.
  tsunami: "Messages from the two US tsunami warning centres, each at its earthquake. A message that there is "
    + "no danger is in the list without a circle. For what to do where you are, follow your local authorities.",
  eonet: "Wildfires, storms, volcanoes and floods that NASA lists as going on, read for the whole world once an "
    + "hour. The Area button finds them where they are; the Hazards layer draws them, and icebergs too. A point "
    + "far from the place its title names is left out.",
  "press-mca": "News from HM Coastguard and the UK Maritime and Coastguard Agency. Open Government Licence.",
  "press-easa-news": "The EU air safety agency's news. A city in its headlines means its airport.",
  "press-agencia-brasil": "In Portuguese. Brazil's public news agency. Its English page allows reuse with credit; "
    + "its other pages speak of personal use or journalism. Stories it marks as from partner agencies are left out.",
  "press-ukrinform": "Its terms page was not checked; it asks for a link to its own site, which every headline "
    + "here gives.",
  "press-maritime-gateway": TERMS_SILENT, "press-iceland-review": TERMS_SILENT,
  "press-bangkok-post": "Off at first: its terms allow its feed on websites only. International news and stories "
    + "from AP, AFP and Reuters are left out where the feed shows them.",
  "press-manifold-times": "Off at first: its terms could not be read (its site turned the check away).",
  "press-aa": "Off at first: no terms of use could be found, and this news agency sells its news.",
  "press-mpa": PERSONAL_USE, "press-antara": PERSONAL_USE, "press-middle-east-eye": PERSONAL_USE,
  "press-africanews": PERSONAL_USE, "press-egypt-independent": PERSONAL_USE, "press-logupdate-africa": PERSONAL_USE,
  "press-economynext": PERSONAL_USE,
  "press-ships-and-ports": NO_TERMS, "press-freight-news": NO_TERMS, "press-mercopress": NO_TERMS,
  "press-mexico-news-daily": NO_TERMS, "press-tico-times": NO_TERMS,
  "press-err": NO_TERMS, "press-batimes": NO_TERMS, "press-premium-times": NO_TERMS, "press-post-courier": NO_TERMS,
  "press-notes-from-poland": NO_TERMS, "press-vnexpress": NO_TERMS,
  oil: "The Markets ribbon has its own Brent figure and keeps it; to hide the ribbon, switch Markets off.",
  // 23 December 2026: US trucking.
  fmcsa: "Official US trucking rules and proposed rules, read through the Federal Register's public service. "
    + "US government work, free to use.",
  "diesel-retail": "Off at first: when it was checked, its website turned plain requests away (HTTP 403), so it may "
    + "not answer this app. The weekly average pump price of diesel across the US, from the U.S. Energy Information "
    + "Administration. US government work, free to use with credit.",
};

/** Which group a news source belongs to, by its id. */
export function newsGroupOf(id: string): NewsGroupId {
  if (REGIONAL_NEWS.includes(id)) return "regional";
  if (TRUCKING_NEWS.includes(id)) return "trucking";
  if (id === "fake-press" || id.startsWith("press-")) return "press";
  if (id === "fake-alerts" || OFFICIAL.some(([known]) => known === id)) return "alerts";
  if (id === "fake-chokepoints" || id === "portwatch") return "chokepoints";
  if (id === "fake-oil" || id === "oil") return "oil";
  if (id === "fake-world" || id === "wikipedia") return "world";
  return "other";
}

/**
 * The News tab's sources, in their groups (and "Other" for an id the window
 * does not know), from the status entries of kind `news`: every source is
 * listed whether the News layer is on or off.
 */
export function newsGroups(sources: readonly SourceStatus[], newsOff: readonly string[] | undefined,
  newsOn?: readonly string[]): NewsGroup[] {
  const off = new Set(newsOff ?? []);
  const switchedOn = new Set(newsOn ?? []);
  const groups = new Map<NewsGroupId, NewsSourceRow[]>();
  const order = (id: string): number => {
    const at = OFFICIAL.findIndex(([known]) => known === id);
    return at < 0 ? OFFICIAL.length : at;
  };
  const news = sources.filter((source) => source.kind === "news");
  for (const source of news) {
    const group = newsGroupOf(source.id);
    const rows = groups.get(group) ?? [];
    const optIn = source.opt_in === true;
    rows.push({
      id: source.id, name: NAMES[source.id] ?? (source.label || source.id),
      on: !off.has(source.id) && (!optIn || switchedOn.has(source.id)), optIn,
      state: source.state, age: source.age, note: NOTES[source.id] ?? "",
    });
    groups.set(group, rows);
  }
  const alerts = groups.get("alerts");
  // The official services in a fixed order (a stable sort keeps the others as the engine lists them).
  if (alerts) alerts.sort((a, b) => order(a.id) - order(b.id));
  return (Object.keys(GROUP_HEADINGS) as NewsGroupId[])
    .filter((id) => groups.has(id))
    .map((id) => ({ id, heading: GROUP_HEADINGS[id], note: GROUP_NOTES[id] ?? "", rows: groups.get(id)! }));
}

/** The setting `news_off` after one source is switched; the others keep their place. */
export function switchNewsSource(newsOff: readonly string[] | undefined, id: string, on: boolean): string[] {
  const without = (newsOff ?? []).filter((one) => one !== id);
  return on ? without : [...without, id];
}

/**
 * The two settings after one news source is switched (copied from the cameras'
 * switchCameraSource). An opt-in source is switched with `news_on` (and taken
 * out of `news_off` when switched on, so that it really comes on); it is never
 * added to `news_off`. Every other source is switched with `news_off`, as
 * before. The others keep their place in both lists.
 */
export function switchNews(settings: { news_off?: readonly string[]; news_on?: readonly string[] },
  source: { id: string; optIn: boolean }, on: boolean): { news_off: string[]; news_on: string[] } {
  const without = (list: readonly string[] | undefined) => (list ?? []).filter((one) => one !== source.id);
  if (source.optIn) {
    return {
      news_off: on ? without(settings.news_off) : [...(settings.news_off ?? [])],
      news_on: on ? [...without(settings.news_on), source.id] : without(settings.news_on),
    };
  }
  return { news_off: switchNewsSource(settings.news_off, source.id, on), news_on: [...(settings.news_on ?? [])] };
}

/**
 * The two hazard settings after one hazard source is switched, as switchNews: an opt-in source (WHO's outbreak
 * news, off at start) is switched with `hazards_opt_in` (and taken out of `hazards_off` when switched on); every
 * other one with `hazards_off`.
 */
export function switchHazards(settings: { hazards_off?: readonly string[]; hazards_opt_in?: readonly string[] },
  source: { id: string; optIn: boolean }, on: boolean): { hazards_off: string[]; hazards_opt_in: string[] } {
  const made = switchNews({ news_off: settings.hazards_off, news_on: settings.hazards_opt_in }, source, on);
  return { hazards_off: made.news_off, hazards_opt_in: made.news_on };
}

/** The note under an opt-in hazard source in Settings (WHO's terms allow extracts for private study only). */
export const HAZARD_OPT_IN_NOTE = "Off at start. WHO allows extracts of its pages for research or private study only, "
  + "not for sale or commercial use.";

// ---------------------------------------------------------------- sizes and the Data tab

const UNITS = ["KB", "MB", "GB", "TB"] as const;

/** Cut, not rounded, to `places` decimals. */
function cut(value: number, places: number): string {
  const factor = 10 ** places;
  return (Math.floor(value * factor + 1e-9) / factor).toFixed(places);
}

/**
 * A size in Windows' wording: powers of 1024 named KB, MB, GB, TB, three
 * significant figures, cut rather than rounded ("7.56 GB", "56.0 MB",
 * "118 KB"), and whole bytes under 1 KB ("118 bytes"). Like Explorer, a size of
 * 1000 or more of a unit is written in the next one ("0.97 MB").
 */
export function windowsSize(bytes: number): string {
  const whole = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  if (whole < 1024) return whole === 1 ? "1 byte" : `${whole} bytes`;
  let value = whole / 1024;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 100 ? cut(value, 0) : value >= 10 ? cut(value, 1) : cut(value, 2);
  return `${text} ${UNITS[unit]}`;
}

/** "26 files". */
export function fileCount(files: number): string {
  return files === 1 ? "1 file" : `${new Intl.NumberFormat().format(files)} files`;
}

/** "world-z11 · zoom 0 to 11 · 7.56 GB". */
export function packLine(pack: Pick<Pack, "id" | "minzoom" | "maxzoom" | "bytes">): string {
  return `${pack.id} · zoom ${pack.minzoom} to ${pack.maxzoom} · ${windowsSize(pack.bytes)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2 Dec 2026", on this PC's calendar, or null for a date that cannot be read. */
export function localDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** What the place lists are: the state line, whether a newer download waits, and the button's words. */
export function placesWords(places: Places | undefined, part: StoragePart | undefined):
  { state: string; waiting: boolean; button: string } {
  const lists = places?.lists ?? "none";
  const waiting = part?.waiting === true;
  if (lists === "none") {
    return { state: "Not downloaded. Ships' destinations show the port code's country only.", waiting,
      button: "Download place lists" };
  }
  if (lists === "fake") return { state: "Made-up lists (test data)", waiting, button: "Update place lists" };
  const built = localDate(places?.built);
  const when = built ? `Built ${built}` : "Built";
  if (places?.partial) return { state: `${when}, with gaps: Update fetches what is missing`, waiting, button: "Update place lists" };
  return { state: part ? `${when} · ${windowsSize(part.bytes)}` : when, waiting, button: "Update place lists" };
}

export const PLACES_WAITING_WORDS = "A newer download is waiting: it is used from the next start.";
export const PLACES_ABOUT_WORDS = "About 42 MB, once, from GeoNames, Wikidata, OurAirports and Natural Earth. "
  + "Takes a few minutes. Used from the next start of Planeteer - MAATS.";

/** The line under the download button for a job: its progress, how it ended, or why it failed. */
export function jobWords(job: PlacesJob | null, lists: Places["lists"] | undefined): string {
  if (!job) return "";
  if (job.state === "running") return job.line || "Starting the download";
  if (job.state === "failed") return job.line || "The download failed.";
  // A made-up job (--source fake) says itself that nothing was downloaded.
  if (lists === "fake" && job.line) return job.line;
  return job.gaps
    ? "Downloaded, with gaps: some parts did not arrive; Update later fetches them. "
      + "Close Planeteer - MAATS and start it again to use the new lists."
    : "Downloaded. Close Planeteer - MAATS and start it again to use the new lists.";
}

/**
 * What the Clear button of a part of the data folder says (its tip, its tip while it must wait for a layer to be
 * switched off, null when it never waits), what is said when it must be pressed twice (null when once is enough)
 * and what is said once it has cleared. The camera lists wait for Cameras off and are simply fetched again; the
 * favourites' recorded positions never wait, but cannot be got back, so Clear is pressed twice for them
 * (docs/ARCHITECTURE.md, "Favourites (part 1)").
 */
export interface ClearWords { tip: string; offTip: string | null; confirm: string | null; cleared: string }

/** How long a Clear pressed once waits for the second press. */
export const CONFIRM_MS = 5000;
/** The button's word while it waits for the second press. */
export const CONFIRM_BUTTON = "Press again";

export const CLEAR_WORDS: Readonly<Record<string, ClearWords>> = {
  "camera-lists": {
    tip: "Delete the camera lists kept on this PC", offTip: "Switch Cameras off first", confirm: null,
    cleared: "Cleared. Each list is fetched again, at most once a day, when you next switch Cameras on.",
  },
  favourites: {
    tip: "Delete every position recorded for your favourites. They stay in your Favourites.", offTip: null,
    confirm: "Press Clear again within 5 seconds to delete every recorded position. This cannot be undone.",
    cleared: "Cleared. Your favourites stay; their positions are recorded again from now while the app runs.",
  },
};

/** The words of a part's Clear button (plain ones for a part this window does not know). */
export function clearWords(part: string): ClearWords {
  return CLEAR_WORDS[part]
    ?? { tip: "Delete what is kept on this PC for this part", offTip: null, confirm: null, cleared: "Cleared." };
}

/** The two ways the engine names the data folder. Anything else is never shown: it could be a full path. */
const FOLDERS = ["%LOCALAPPDATA%\\MAATS", "the folder named by MAATS_HOME"] as const;

export function cleanStorage(raw: unknown): Storage | null {
  if (!isObject(raw) || !Array.isArray(raw.parts)) return null;
  const folder = (FOLDERS as readonly unknown[]).includes(raw.folder) ? raw.folder as string : "the data folder";
  const parts: StoragePart[] = [];
  for (const one of raw.parts) {
    if (!isObject(one)) continue;
    const id = plain(one.id, 40);
    if (!id || !/^[a-z0-9-]+$/.test(id) || parts.some((part) => part.id === id)) continue;
    if (!finite(one.bytes) || one.bytes < 0 || !finite(one.files) || one.files < 0) continue;
    parts.push({
      id, label: plain(one.label, 80) || id, bytes: Math.floor(one.bytes), files: Math.floor(one.files),
      clear: one.clear === true, note: plain(one.note, 300) || null, waiting: one.waiting === true,
    });
  }
  return { folder, parts };
}

const JOB_STATES = ["running", "done", "failed"] as const;

/** A JOB of the engine, or null (none, or not the contract's shape). */
export function cleanJob(raw: unknown): PlacesJob | null {
  if (!isObject(raw) || !(JOB_STATES as readonly unknown[]).includes(raw.state)) return null;
  const whole = (value: unknown): number => (finite(value) && value >= 0 ? Math.floor(value) : 0);
  const of = whole(raw.of);
  return {
    state: raw.state as PlacesJob["state"],
    step: Math.min(whole(raw.step), of),
    of,
    line: plain(raw.line, 200) ?? "",
    gaps: raw.gaps === true,
    started: finite(raw.started) ? raw.started : 0,
    ended: finite(raw.ended) ? raw.ended : null,
    restart: raw.restart === true,
  };
}

/** `{job}` of GET and POST /api/places/download. */
export function cleanJobAnswer(raw: unknown): PlacesJob | null {
  return isObject(raw) ? cleanJob(raw.job) : null;
}
