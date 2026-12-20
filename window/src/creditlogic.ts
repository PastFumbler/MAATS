// What the credits panel lists: every credit for what is on at this moment,
// in full, grouped by layer. Plain reckoning, no page: tested without a
// browser. See docs/ARCHITECTURE.md, "The credits panel".
//
// Every word here came from a source's own status entry (or a photo's answer)
// by way of the engine. Words stay words; an address becomes a link only when
// it is https.

import { NOT_FOR_NAVIGATION_WORDS } from "./maplibrarylogic";
import { creditedNews, isHttps } from "./newslogic";
import type { PlaceCredit, Places, ServerPack, SourceStatus, State } from "./protocol";

/** The News layer's sources whose notices the Travel advice panel counts too ("For ships and planes"). */
export const NOTICE_NEWS_IDS = ["easa", "nga", "ukmto"] as const;

export const CREDIT_GROUPS = [
  "map", "ships", "planes", "cameras", "weather", "fromspace", "photos", "news", "markets", "races", "hazards", "advisories",
  "places", "countries",
] as const;
export type CreditGroupName = typeof CREDIT_GROUPS[number];

export function isCreditGroup(name: unknown): name is CreditGroupName {
  return typeof name === "string" && (CREDIT_GROUPS as readonly string[]).includes(name);
}

const HEADINGS: Record<CreditGroupName, string> = {
  map: "Map", ships: "Ships", planes: "Planes", cameras: "Cameras", weather: "Weather", fromspace: "From satellites",
  photos: "Photos",
  news: "News", markets: "Markets", races: "Races", hazards: "Hazards", advisories: "Travel advice", places: "Places",
  countries: "Countries",
};

/** One credit: whose it is, what its terms ask to be said, and where they are written. */
export interface CreditLine {
  /** The source's id (`data-source`). */
  source: string;
  words: string;
  /** The licence, where the source has one to state, and where it is written out. */
  licence?: string;
  licenceLink?: string | null;
  /** An https address, or null for plain words. */
  link: string | null;
  /** What the link says. */
  linkWords: string;
  /** Cameras: this source's cameras are on the map right now. */
  inView?: boolean;
  /** Photos: the ship or plane whose photo it is; its page is opened through the engine. */
  photoOf?: string;
  /** Countries: the country whose Wikipedia article it is; the article is opened through the engine. */
  countryOf?: string;
}

/** A line that only heads the lines after it ("In view now"). */
export interface CreditHead {
  head: string;
  /**
   * Set where the lines after it (this many) are folded away behind one click:
   * a long list of camera sources that are in use but not on the map must not
   * push Weather, Photos, News and Markets three screens down.
   */
  fold?: number;
}

/** More lines than this under "Other sources in use" are folded. */
export const FOLD_ABOVE = 3;

export interface CreditGroup {
  name: CreditGroupName;
  heading: string;
  rows: (CreditLine | CreditHead)[];
}

/** The photo now on show in the details panel, as `photo:shown` carries it. */
export interface PhotoShown {
  id: string; credit: string; licence: string | null; licence_link: string | null; source: string;
  /** The photo's own page (https), where the engine gave one. */
  page?: string | null;
}

/** The country card on show (`country:credit`): the Wikipedia article its words are from, and its flag. */
export interface CountryCredit {
  key: string; name: string;
  /** The article's title, null while the card shows no words of Wikipedia's. */
  title: string | null;
  /** The card's words were shortened from the article's lead (the licence asks for changes to be said). */
  shortened: boolean;
  /** A flag picture is on show. */
  flag: boolean;
  /** The words on show are made up (--source fake): credited as test data, never to Wikipedia. */
  madeUp?: boolean;
}

export const TEST_DATA_WORDS = "Test data: made up by Planeteer - MAATS, from nobody.";

export const WIKIPEDIA_LICENCE_LINK = "https://creativecommons.org/licenses/by-sa/4.0/";
export const FLAGS_WORDS = "Flags: flag-icons, © 2013 Panayiotis Lipiridis";
export const FLAGS_LINK = "https://github.com/lipis/flag-icons";

/**
 * The address of an English Wikipedia article, from its title, for the credits panel's link (a click has the
 * engine open the article it keeps, as a photo's page is). Null for a title no article could have.
 */
export function articleAddress(title: string): string | null {
  if (!title || title.length > 120 || /[#<>[\]{}|/\u0000-\u001f]/.test(title)) return null;
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_")).replace(/%2C/g, ",")}`;
}

/** The lines of the Countries group: the article the open card's words are from (or "Test data"), and the flags. */
export function countryRows(country: CountryCredit | null | undefined): CreditLine[] {
  if (!country) return [];
  const rows: CreditLine[] = [];
  const page = country.title && !country.madeUp ? articleAddress(country.title) : null;
  if (country.madeUp) {
    rows.push({ source: "fake-countries", words: TEST_DATA_WORDS, link: null, linkWords: "" });
  } else if (country.title && page) {
    rows.push({
      source: "wikipedia", countryOf: country.key, link: page, linkWords: `The article "${country.title}" on Wikipedia`,
      words: `${country.name}: description and facts from the Wikipedia article "${country.title}" by its contributors`
        + ` (${country.shortened ? "shortened, " : ""}footnotes left out)`,
      licence: "CC BY-SA 4.0", licenceLink: WIKIPEDIA_LICENCE_LINK,
    });
  }
  if (country.flag) {
    rows.push({ source: "flag-icons", words: FLAGS_WORDS, licence: "MIT", link: FLAGS_LINK,
      linkWords: siteWords(FLAGS_LINK) });
  }
  return rows;
}

const isFake = (source: SourceStatus): boolean => source.id.startsWith("fake");
const inUse = (source: SourceStatus): boolean => source.state !== "off";

/** An address as it is nice to read on a link: "openwaters.io/ais", never longer than a short line. */
export function siteWords(address: string): string {
  let shown = address.replace(/^https:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
  try {
    shown = decodeURI(shown);
  } catch {
    // not a tidy address: shown as it is
  }
  return shown.length > 40 ? shown.split("/")[0]! : shown;
}

function lineOf(source: SourceStatus, words: string): CreditLine {
  const link = isHttps(source.link) ? source.link : null;
  return { source: source.id, words, link, linkWords: link ? siteWords(link) : "" };
}

/** Made-up sources say so in one line; the others are listed. */
function rowsOf(sources: readonly SourceStatus[], line: (source: SourceStatus) => CreditLine | null): CreditLine[] {
  const rows: CreditLine[] = [];
  const fake = sources.find(isFake);
  if (fake) rows.push({ source: fake.id, words: TEST_DATA_WORDS, link: null, linkWords: "" });
  for (const source of sources) {
    if (isFake(source)) continue;
    const made = line(source);
    if (made) rows.push(made);
  }
  return rows;
}

const full = (source: SourceStatus): CreditLine | null =>
  (source.credit ? lineOf(source, source.credit_detail || source.credit) : null);

/** The Terrain look's credits (docs/ARCHITECTURE.md, "Terrain"), word for word; the engine's catalogue holds the same. */
export const TERRAIN_STRIP_WORDS = "Terrain: © Mapterhorn, Copernicus";
export const MAPTERHORN_LINK = "https://mapterhorn.com/attribution";
export const TERRAIN_SOURCES_WORDS = "Terrain data: various open-data sources, see mapterhorn.com/attribution";
export const COPERNICUS_WORDS = "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and "
  + "Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.";

/** The lines the Map group adds while the Terrain look is drawn. */
export function terrainCreditLines(): CreditLine[] {
  return [
    { source: "mapterhorn", words: "© Mapterhorn", link: MAPTERHORN_LINK, linkWords: "mapterhorn.com/attribution" },
    { source: "mapterhorn-sources", words: TERRAIN_SOURCES_WORDS, link: null, linkWords: "" },
    { source: "copernicus", words: COPERNICUS_WORDS, link: null, linkWords: "" },
  ];
}

/**
 * The sea floor's credit (docs/ARCHITECTURE.md, "Seabed (Map library)"), in the words GEBCO asks for; the engine's
 * catalogue holds the same. It names the source and nothing more: GEBCO does not endorse the app.
 */
export const SEABED_STRIP_WORDS = "Sea floor: GEBCO";
export const GEBCO_LINK = "https://doi.org/10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa";
export const SEABED_WORDS = "Sea floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid "
  + "(doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation.";

/** The lines the Map group adds while the sea floor is drawn (the Seabed look, or Terrain with its sea floor). */
export function seabedCreditLines(): CreditLine[] {
  return [
    { source: "gebco", words: SEABED_WORDS, link: GEBCO_LINK, linkWords: "doi.org/10.5285/4f68d5c7" },
    { source: "gebco-note", words: NOT_FOR_NAVIGATION_WORDS, link: null, linkWords: "" },
  ];
}

/**
 * The Satellite look's credit (docs/ARCHITECTURE.md, "Satellite (Map library)"), word for word; the engine's
 * catalogue and the pack's own attribution hold the same. The strip keeps the words the Sentinel data's terms ask
 * for; the full line is in its tooltip and the credits panel.
 */
export const SATELLITE_STRIP_WORDS = "Contains modified Copernicus Sentinel data · VersaTiles · NASA";
export const SATELLITE_LINK = "https://versatiles.org/sources/";
export const SATELLITE_WORDS = "Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel "
  + "data (Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)";

/** The line the Map group adds while the Satellite look is drawn (OpenStreetMap and Protomaps stay: the streets). */
export function satelliteCreditLines(): CreditLine[] {
  return [{ source: "versatiles", words: SATELLITE_WORDS, link: SATELLITE_LINK, linkWords: "versatiles.org/sources" }];
}

/** The tectonic plates' credit (docs/ARCHITECTURE.md, "Tectonic plates (Map library)"), as ODC-By 1.0 asks. */
export const PLATES_STRIP_WORDS = "Plates: Bird (2003)";
export const PLATES_LINK = "https://github.com/fraxen/tectonicplates";
export const PLATES_CREDIT_WORDS = "Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, "
  + "ODC-By 1.0";

/** The line the Map group adds while the plates are drawn. */
export function platesCreditLines(): CreditLine[] {
  return [{ source: "pb2002", words: PLATES_CREDIT_WORDS, link: PLATES_LINK, linkWords: "github.com/fraxen/tectonicplates" }];
}

/**
 * The globe's stars (docs/ARCHITECTURE.md, "Sky and spin"), as CC BY-SA 4.0 asks: who made them, where they
 * come from, the licence and its address, and what was changed. In the Map group while the globe is drawn.
 */
export const STARS_LINK = "https://codeberg.org/astronexus/hyg";
export const STARS_LICENCE_LINK = "https://creativecommons.org/licenses/by-sa/4.0/";
export const STARS_WORDS = "Stars: HYG Database v4.4 by Astronexus. Reduced to the stars of magnitude 4.9 and brighter, "
  + "with position and brightness only.";

export function starsCreditLine(): CreditLine {
  return {
    source: "hyg", words: STARS_WORDS, link: STARS_LINK, linkWords: "codeberg.org/astronexus/hyg",
    licence: "CC BY-SA 4.0", licenceLink: STARS_LICENCE_LINK,
  };
}

/**
 * The Moon's surface on the globe (docs/ARCHITECTURE.md, "The Moon"): NASA's CGI Moon Kit, in the public domain, with
 * the credit its page asks for. In the Map group while the globe is drawn, beside the stars' line.
 */
export const MOON_LINK = "https://svs.gsfc.nasa.gov/4720/";
export const MOON_LICENCE_LINK = "https://svs.gsfc.nasa.gov/help/";
export const MOON_WORDS = "Moon surface: NASA's Scientific Visualization Studio, CGI Moon Kit (LRO LROC WAC colour "
  + "mosaic and LOLA elevation; NASA/GSFC/Arizona State University).";

export function moonCreditLine(): CreditLine {
  return {
    source: "nasa-moon", words: MOON_WORDS, link: MOON_LINK, linkWords: "svs.gsfc.nasa.gov/4720",
    licence: "Public domain", licenceLink: MOON_LICENCE_LINK,
  };
}

/**
 * The maps of the user's own MAATS server drawn now (docs/ARCHITECTURE.md, "Maps from your server"): each in the
 * server's own credit words (its index.json's, as the engine passed them on), with its licence and link, and
 * one line that says who delivered them. Never the server's address.
 */
export const SERVER_DELIVERED_WORDS = "Delivered by your MAATS server";
const SERVER_MAP_NAMES: Record<string, string> = { "server-street": "Street map", "server-satellite": "Satellite" };

export function serverCreditLines(served: readonly ServerPack[] | undefined): CreditLine[] {
  const rows: CreditLine[] = [];
  for (const pack of served ?? []) {
    if (!pack.credit) continue;
    const link = isHttps(pack.link) ? pack.link : null;
    const line: CreditLine = { source: pack.id, words: `${SERVER_MAP_NAMES[pack.id] ?? "Map"}: ${pack.credit}`, link,
      linkWords: link ? siteWords(link) : "" };
    if (pack.licence) line.licence = pack.licence;
    rows.push(line);
  }
  if ((served ?? []).length) rows.push({ source: "maats-server", words: SERVER_DELIVERED_WORDS, link: null, linkWords: "" });
  return rows;
}

export interface CreditsInput {
  /** `places` (the place lists that read the ships' destinations) is optional: an older engine does not send it. */
  state: Pick<State, "layers" | "sources"> & { places?: Places | null };
  /**
   * The look the map draws now ("map:look"); Satellite, Terrain and Seabed add their own credits. Optional: before
   * the map says.
   */
  look?: State["settings"]["map_style"];
  /**
   * The heights the look draws ("map:look"): the Seabed look can draw the Terrain pack's land, and Terrain the sea
   * floor. Left out: worked out from the look alone.
   */
  heights?: { terrain: boolean; seabed: boolean };
  /** The tectonic plates are drawn over the map ("plates:shown"). */
  plates?: boolean;
  /** The maps of the user's own server drawn now ("map:look" `served`). */
  served?: readonly ServerPack[];
  /** The map is drawn as the ball: its stars and the Moon add their credits. */
  globe?: boolean;
  /** The ids of the camera sources whose cameras are on the map now. */
  camerasInView: readonly string[];
  photo: PhotoShown | null;
  /** The country card on show; optional (null or left out: none). */
  country?: CountryCredit | null;
}

/** The groups that have something to say, in the fixed order. */
export function creditGroups(
  { state, camerasInView, photo, look, heights, plates, globe, country, served }: CreditsInput,
): CreditGroup[] {
  const { layers, sources } = state;
  const groups: CreditGroup[] = [];
  const add = (name: CreditGroupName, rows: (CreditLine | CreditHead)[]): void => {
    if (rows.length) groups.push({ name, heading: HEADINGS[name], rows });
  };
  const used = (kind: SourceStatus["kind"]): SourceStatus[] =>
    sources.filter((source) => source.kind === kind && inUse(source));

  // The map is always on show.
  add("map", [
    { source: "openstreetmap", words: "© OpenStreetMap contributors",
      link: "https://www.openstreetmap.org/copyright", linkWords: "openstreetmap.org/copyright" },
    { source: "protomaps", words: "Protomaps", link: "https://protomaps.com/", linkWords: "protomaps.com" },
    ...(look === "satellite" ? satelliteCreditLines() : []),
    ...serverCreditLines(served),
    ...((heights ? heights.terrain : look === "terrain") ? terrainCreditLines() : []),
    ...((heights ? heights.seabed : look === "seabed") ? seabedCreditLines() : []),
    ...(plates ? platesCreditLines() : []),
    ...(globe ? [starsCreditLine(), moonCreditLine()] : []),
  ]);
  add("ships", rowsOf(used("ships"), full));
  add("planes", rowsOf(used("planes"), full));

  if (layers.cameras) {
    const cameraLine = (source: SourceStatus): CreditLine | null => {
      if (!source.credit) return null;
      const made = lineOf(source, source.credit);
      if (source.licence) made.licence = source.licence;
      if (camerasInView.includes(source.id)) made.inView = true;
      return made;
    };
    const all = rowsOf(used("cameras"), cameraLine);
    const seen = all.filter((row) => row.inView);
    const rest = all.filter((row) => !row.inView);
    const folded = rest.length > FOLD_ABOVE;
    const second: CreditHead = { head: seen.length ? "Other sources in use" : "Sources in use, none on the map now" };
    if (folded) second.fold = rest.length;
    add("cameras", [
      ...(seen.length ? [{ head: "In view now" }, ...seen] : []),
      // The second heading only where there is a first to tell it from, or a long list to fold.
      ...(rest.length && (seen.length || folded) ? [second] : []),
      ...rest,
    ]);
  }

  add("weather", rowsOf(used("weather"), full));
  // From satellites: each layer's service while it is on (docs/ARCHITECTURE.md, "From satellites").
  add("fromspace", rowsOf(used("fromspace"), full));

  if (photo && photo.credit) {
    const page = isHttps(photo.page) ? photo.page : null;
    const line: CreditLine = {
      source: photo.source || "photo", words: photo.credit, link: page,
      linkWords: page ? `The photo's page at ${photo.source || siteWords(page).split("/")[0]}` : "", photoOf: photo.id,
    };
    if (photo.licence) {
      line.licence = photo.licence;
      line.licenceLink = isHttps(photo.licence_link) ? photo.licence_link : null;
    }
    if (!page && photo.source) line.words = `${photo.credit} (${photo.source})`;
    add("photos", [line]);
  }

  if (layers.news) {
    const news = used("news");
    const official = rowsOf(news.filter((source) => isFake(source) || creditedNews([source]).length > 0), full);
    // Publishers are named, each with the way to its own site: the headline is theirs.
    const press = news.filter((source) => source.id.startsWith("press-") && source.count > 0)
      .map((source) => lineOf(source, source.credit || source.label));
    add("news", [...official, ...(press.length ? [{ head: "Headlines from:" }, ...press] : [])]);
  }

  if (layers.markets) add("markets", rowsOf(used("markets"), full));
  // The race calendars, the typed list and YouTube, each in its own full words (the MIT notice word for word);
  // the F1 results with their licence, linked to where it is written out (CC BY-NC-SA asks for its address).
  if (layers.races) {
    add("races", rowsOf(used("races"), (source) => {
      const made = full(source);
      if (made && source.licence) {
        made.licence = source.licence;
        made.licenceLink = isHttps(source.licence_link) ? source.licence_link : null;
      }
      return made;
    }));
  }
  // The natural hazards' services, each in its own words (each event's own sources are named on its card), with the
  // licence a source states linked to where it is written out (TravelHealthPro's Open Government Licence asks for it).
  if (layers.hazards) {
    add("hazards", rowsOf(used("hazards"), (source) => {
      const made = full(source);
      if (made && source.licence) {
        made.licence = source.licence;
        made.licenceLink = isHttps(source.licence_link) ? source.licence_link : null;
      }
      return made;
    }));
  }
  // The governments' travel advice, each in its own full words, with its licence linked to where it is written out
  // (Canada's Open Government Licence asks for its statement; docs/ARCHITECTURE.md, "Travel advice").
  // For ships and planes, the panel also counts the notices of the News layer's EASA, NGA and UKMTO, each while it
  // is switched on in the News sources (whether or not News is on): credited here too, in their own full words.
  if (layers.advisories) {
    add("advisories", [...rowsOf(used("advisories"), (source) => {
      const made = full(source);
      if (made && source.licence) {
        made.licence = source.licence;
        made.licenceLink = isHttps(source.licence_link) ? source.licence_link : null;
      }
      return made;
    }), ...rowsOf(sources.filter((source) => source.kind === "news" && (NOTICE_NEWS_IDS as readonly string[])
      .includes(source.id) && source.enabled !== false), full)]);
  }
  // The place lists read the ships' destinations: credited while the Ships layer is on.
  if (layers.ships) add("places", placeRows(state.places));
  // The open country card: Wikipedia's words with their licence, and the flags.
  add("countries", countryRows(country));
  return groups;
}

/** A credit of the place lists, as one line: its full words, its licence, its link. */
function placeLine(credit: PlaceCredit): CreditLine | null {
  const words = credit.credit_detail || credit.credit;
  if (typeof words !== "string" || !words) return null;
  const link = isHttps(credit.link) ? credit.link : null;
  const line: CreditLine = { source: String(credit.id), words, link, linkWords: link ? siteWords(link) : "" };
  if (typeof credit.licence === "string" && credit.licence) line.licence = credit.licence;
  return line;
}

/** The lines of the Places group: none without lists, one "Test data" line for the made-up list. */
export function placeRows(places: Places | null | undefined): CreditLine[] {
  if (!places || typeof places !== "object" || !Array.isArray(places.credits)) return [];
  if (places.lists === "fake") {
    const fake = places.credits.find((credit) => typeof credit?.id === "string" && credit.id.startsWith("fake"));
    return [{ source: fake?.id ?? "fake-places", words: TEST_DATA_WORDS, link: null, linkWords: "" }];
  }
  if (places.lists !== "full") return [];
  return places.credits.flatMap((credit) => {
    if (typeof credit !== "object" || credit === null || typeof credit.id !== "string") return [];
    const line = placeLine(credit);
    return line ? [line] : [];
  });
}

/**
 * A credit's words, cut where a web address stands in them, so that the panel
 * can make each address a link (Open Waters asks for AISHub to be credited
 * "with a link"). Only https addresses; brackets and full stops around one are
 * left as words.
 */
export function wordsAndLinks(words: string): { text: string; link: string | null }[] {
  const parts: { text: string; link: string | null }[] = [];
  let at = 0;
  for (const found of words.matchAll(/https:\/\/[^\s<>"'()]+/g)) {
    const address = found[0].replace(/[.,;:]+$/, "");
    if (!isHttps(address)) continue;
    if (found.index > at) parts.push({ text: words.slice(at, found.index), link: null });
    parts.push({ text: siteWords(address), link: address });
    at = found.index + address.length;
  }
  if (at < words.length) parts.push({ text: words.slice(at), link: null });
  return parts;
}

/** A key that changes exactly when the panel would look different. */
export function creditsKey(groups: readonly CreditGroup[]): string {
  return JSON.stringify(groups);
}
