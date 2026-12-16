// A country's card (docs/ARCHITECTURE.md, "Countries", "The card"): the
// page's own reckoning, pure, so that it can be tested without a browser
// (countrycardlogic.test.ts).
//
// - What arrives from GET /api/country/<key> is checked here
//   (cleanCountryCard): every word is plain text with a length it cannot
//   pass, a flag is two small letters or nothing, a news row is a known id
//   with a point on the Earth.
// - The card's sentences: how its description stands (being read, kept, none,
//   could not be read), the credit the Wikipedia licence asks for, the ships
//   and planes of that country, and its news.
// - Its Travel advice (round AD4; cardAdvice): each government's own level
//   in its own words, the date and its page, the parts it names, and the
//   counts for ships and planes, from the travel advice the page already
//   holds while that layer is on (nothing is asked while it is off).
// - Its Disease outbreaks (round OB2; cardOutbreaks): one line per outbreak
//   on the map in the country (the same disease reported by several agencies
//   is one line, "Also reported by"), and the worldwide or regional notices
//   that name it, from the hazards the page already holds while Hazards is
//   on (outbreaklogic.ts outbreaksFor; nothing is asked for the card).

import {
  advisoriesLoading, changedWords, govName, LOADING_WORDS, noColumnWords, noticeLines, NOTICES_HEAD, NOTICES_WORDS,
  partWords, stateWords,
} from "./advisorylogic";
import type { NoticeLine } from "./advisorylogic";
import { TEST_DATA_WORDS } from "./creditlogic";
import { isNewsId } from "./newslogic";
import { alsoWords, citeLine, memberWords, outbreaksFor, outbreakTone, OUTBREAK_SOURCES } from "./outbreaklogic";
import { ADVISORY_GOVS } from "./protocol";
import type {
  AdvisoriesBrief, AdvisoryColumn, AdvisoryGov, AdvisoryGovInfo, AdvisoryLevel, CountriesAnswer, CountryAbout, CountryCard, CountryCount, CountryNewsRow,
  HazardsBrief, SourceStatus,
} from "./protocol";

/** A card's news shows this many rows, then "More" shows the rest the engine sent. */
export const NEWS_FIRST = 5;
/** The engine sends at most this many news rows (the count says how many in all). */
export const NEWS_AT_MOST = 30;
/** How often an open card is asked again, and how often while its article is being read the first time. */
export const REFRESH_MS = 10_000;
export const FETCHING_REFRESH_MS = 1500;

/** The licence of Wikipedia's words, as its terms ask it to be named. */
export const WIKIPEDIA_LICENCE = "CC BY-SA 4.0";

const KEY = /^(?:[A-Z]{2}|A3:[A-Z0-9]{3})$/;
const CC = /^[A-Z]{2}$/;
const FLAG = /^[a-z]{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LISTS: readonly CountriesAnswer["lists"][] = ["full", "fake", "none", "missing", "broken"];
const STATES: readonly CountryAbout["state"][] = ["kept", "none", "fetching", "failed", "off"];
const NAME_AT_MOST = 80;
const TITLE_AT_MOST = 120;
const SHORT_AT_MOST = 120;
const DESCRIPTION_AT_MOST = 1200;
const PARAGRAPHS_AT_MOST = 3;
const LABEL_AT_MOST = 40;
const VALUE_AT_MOST = 160;
const FACTS_AT_MOST = 8;
const WHY_AT_MOST = 200;
const NEWS_TITLE_AT_MOST = 300;
const SOURCE_AT_MOST = 80;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): number => (finite(value) && value >= 0 ? Math.round(value) : 0);

/** One line of plain words: spaces made single, cut with "…" at `most`; null when there are none. */
function line(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  // Nothing that steers the text (bidi marks, controls) survives: the words read as they are.
  const tidy = value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim();
  if (tidy === "") return null;
  return tidy.length > most ? `${tidy.slice(0, most - 1).trimEnd()}…` : tidy;
}

/** The description: at most a few paragraphs (a blank line between them), each plain words. */
function paragraphs(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.split(/\n\s*\n/).map((part) => line(part, DESCRIPTION_AT_MOST)).filter((part) => part !== null);
  if (parts.length === 0) return null;
  const text = parts.slice(0, PARAGRAPHS_AT_MOST).join("\n\n");
  return text.length > DESCRIPTION_AT_MOST ? `${text.slice(0, DESCRIPTION_AT_MOST - 1).trimEnd()}…` : text;
}

function about(raw: unknown): CountryAbout {
  const a = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const state = (STATES as readonly unknown[]).includes(a.state) ? a.state as CountryAbout["state"] : "failed";
  const facts: [string, string][] = [];
  if (Array.isArray(a.facts)) {
    for (const one of a.facts) {
      if (!Array.isArray(one) || one.length !== 2) continue;
      const label = line(one[0], LABEL_AT_MOST), value = line(one[1], VALUE_AT_MOST);
      if (label && value && facts.length < FACTS_AT_MOST) facts.push([label, value]);
    }
  }
  const words = state === "kept";
  const madeUp = words && a.made_up === true;
  return {
    state,
    why: state === "failed" ? line(a.why, WHY_AT_MOST) : null,
    old: words && a.old === true, refreshing: words && a.refreshing === true,
    title: words ? line(a.title, TITLE_AT_MOST) : null,
    short: words ? line(a.short, SHORT_AT_MOST) : null,
    description: words ? paragraphs(a.description) : null,
    shortened: words && a.shortened === true,
    facts: words ? facts : [],
    fetched: words && typeof a.fetched === "string" && DAY.test(a.fetched) ? a.fetched : null,
    link: words && !madeUp && a.link === "wikipedia" && line(a.title, TITLE_AT_MOST) !== null ? "wikipedia" : null,
    made_up: madeUp,
  };
}

function countOf(raw: unknown): CountryCount {
  const c = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const on = c.on === true;
  const held = on ? whole(c.held) : 0;
  return { on, count: on ? Math.min(whole(c.count), held) : 0, held };
}

function newsRow(raw: unknown): CountryNewsRow | null {
  if (!Array.isArray(raw) || raw.length !== 7) return null;
  const [id, title, source, published, lat, lon, why] = raw as unknown[];
  const words = line(title, NEWS_TITLE_AT_MOST);
  if (!isNewsId(id) || words === null || !finite(published) || !finite(lat) || !finite(lon)
    || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (why !== "in" && why !== "names")) return null;
  return [id, words, line(source, SOURCE_AT_MOST) ?? "", published, lat, lon, why];
}

/** GET /api/country/<key>, checked; null when it is not of the right shape at all. */
export function cleanCountryCard(raw: unknown): CountryCard | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  const name = line(c.name, NAME_AT_MOST);
  if (typeof c.key !== "string" || !KEY.test(c.key) || name === null) return null;
  const counts = (typeof c.counts === "object" && c.counts !== null ? c.counts : {}) as Record<string, unknown>;
  const news = (typeof c.news === "object" && c.news !== null ? c.news : {}) as Record<string, unknown>;
  const newsOn = news.on === true;
  const rows: CountryNewsRow[] = [];
  const seen = new Set<string>();
  if (newsOn && Array.isArray(news.rows)) {
    for (const one of news.rows.slice(0, NEWS_AT_MOST)) {
      const row = newsRow(one);
      if (row && !seen.has(row[0])) {
        seen.add(row[0]);
        rows.push(row);
      }
    }
  }
  // Newest first, whatever order they came in.
  rows.sort((a, b) => b[3] - a[3]);
  return {
    key: c.key, cc: typeof c.cc === "string" && CC.test(c.cc) ? c.cc : null, name,
    flag: typeof c.flag === "string" && FLAG.test(c.flag) ? c.flag : null,
    lists: (LISTS as readonly unknown[]).includes(c.lists) ? c.lists as CountryCard["lists"] : "none",
    about: about(c.about),
    counts: { ships: countOf(counts.ships), planes: countOf(counts.planes) },
    news: { on: newsOn, count: newsOn ? Math.max(whole(news.count), rows.length) : 0, rows },
  };
}

// ---------------------------------------------------------------- the card's words

/** The flag picture in the page's own files, or null (no picture, no error). */
export function flagAddress(flag: string | null): string | null {
  return flag !== null && FLAG.test(flag) ? `/assets/flags/${flag}.svg` : null;
}

/** The description's paragraphs, each its own block of words. */
export function paragraphsOf(description: string | null): string[] {
  return description ? description.split("\n\n").filter((part) => part !== "") : [];
}

/** "8 December 2026" from "2026-12-08"; the text as it is if it is not such a day. */
export function dayWords(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
    "November", "December"];
  return year && month && date && months[month - 1] ? `${date} ${months[month - 1]} ${year}` : day;
}

/**
 * How the description stands, in words, or null when there is nothing to say
 * (it is kept and fresh). Each state says plainly what the reader sees and why.
 */
export function aboutWords(about: CountryAbout): string | null {
  switch (about.state) {
    case "fetching":
      return "Reading this country's article on Wikipedia…";
    case "failed":
      return `No description yet: ${about.why ?? "Wikipedia could not be asked just now."} `
        + "It is read once, then kept on this PC.";
    case "none":
      return "Wikipedia has no article for this place.";
    case "off":
      return "No descriptions with this data source.";
    case "kept":
      if (about.refreshing) return "Being read again from Wikipedia (the kept copy is over 30 days old).";
      if (about.old) return "Kept on this PC; over 30 days old, could not be read again just now.";
      return null;
  }
}

/**
 * The credit CC BY-SA 4.0 asks for (the title, the authors, the licence, and
 * that it was changed): said under the words, with the article and the
 * licence one button away. Null when no article is shown. Made-up words
 * (--source fake) are credited as test data, never to Wikipedia.
 */
export function creditWords(about: CountryAbout): string | null {
  if (about.state === "kept" && about.made_up) return TEST_DATA_WORDS;
  if (about.state !== "kept" || about.title === null) return null;
  const when = about.fetched ? `, read ${dayWords(about.fetched)}` : "";
  const changed = about.shortened ? "shortened, footnotes left out" : "footnotes left out";
  return `From the Wikipedia article "${about.title}" by its contributors${when} (${changed}). `
    + `Licence: ${WIKIPEDIA_LICENCE}.`;
}

const number = (n: number): string => n.toLocaleString("en-GB");
const plural = (n: number, one: string, many = `${one}s`): string => `${number(n)} ${n === 1 ? one : many}`;

/** "12 of the 3,400 ships held fly its flag", or why nothing is counted. */
export function shipsWords(card: Pick<CountryCard, "cc" | "counts">): string {
  const ships = card.counts.ships;
  if (!ships.on) return "Ships: the Ships layer is off.";
  if (card.cc === null) return "Ships: no flag of its own to count.";
  return `Ships: ${number(ships.count)} of the ${plural(ships.held, "ship")} held fly its flag.`;
}

/** "3 of the 900 planes held are registered here", or why nothing is counted. Hidden planes are never in either number. */
export function planesWords(card: Pick<CountryCard, "cc" | "counts">): string {
  const planes = card.counts.planes;
  if (!planes.on) return "Planes: the Planes layer is off.";
  if (card.cc === null) return "Planes: no register of its own to count.";
  return `Planes: ${number(planes.count)} of the ${plural(planes.held, "plane")} held are registered here.`;
}

/** The line above the card's news. */
export function newsWords(news: CountryCard["news"]): string {
  if (!news.on) return "Turn on the News layer to see the news that names this country.";
  if (news.count === 0) return "No news held names this country or lies in it.";
  if (news.count === 1) return "1 news item held names this country or lies in it.";
  return `${plural(news.count, "news item")} held name this country or lie in it, newest first.`;
}

/** A news row's small words: its source, its age, and why it is here. */
export function newsRowFacts(row: CountryNewsRow, ageWords: string): string {
  const why = row[6] === "in" ? "in it" : "names it";
  return [row[2], ageWords, why].filter((part) => part !== "").join(" · ");
}

/** How many news rows show: the first few, or all of them after "More". */
export function newsShown(rows: readonly CountryNewsRow[], more: boolean): readonly CountryNewsRow[] {
  return more ? rows : rows.slice(0, NEWS_FIRST);
}

/** What "More" says: how many more rows it shows, and how many the engine holds beyond those. */
export function moreWords(news: CountryCard["news"]): string | null {
  const hidden = news.rows.length - NEWS_FIRST;
  if (hidden <= 0) return null;
  return `More (${number(hidden)})`;
}

/** How soon an open card is asked again: soon while its article is being read, else every few seconds. */
export function refreshAfter(card: CountryCard | null): number {
  return card?.about.state === "fetching" || card?.about.refreshing ? FETCHING_REFRESH_MS : REFRESH_MS;
}

// ------------------------------------------------------------- travel advice

/** The parts a government names are cut to this many characters (on a word, with "…"); "More" shows the rest. */
export const PARTS_SHORT = 140;
export const ADVICE_OFF_WORDS = "Travel advice is off.";
export const ADVICE_ON_WORDS = "Turn on Travel advice";
export const NO_ADVICE_WORDS = "No travel advice published for this country.";
/** A place with an outline but no two letters of its own (Somaliland, Northern Cyprus, Siachen). */
export const NO_OWN_ADVICE_WORDS = "Governments publish no travel advice under this place's own name.";
export const NO_NOTICES_WORDS = "No airspace or sea notices counted for this country.";
export const NOTICES_FAULT_WORDS = "The counts for ships and planes stopped after a fault. Switch Travel advice off and on "
  + "to try again.";
export const LOADING_ADVICE_WORDS = LOADING_WORDS;

/** One government's line on the card. */
export interface CardAdviceLine {
  gov: AdvisoryGov; name: string;
  /** Its own level (null on a "Not read yet" line). */
  level: AdvisoryLevel | null;
  /** Its own words ("Level 3: Reconsider Travel"), or the "Not read yet" words. */
  words: string;
  /** "Updated 1 Dec 2026" / "Date not given"; null on a "Not read yet" line. */
  date: string | null;
  /** "Parts: a; b" in full, and cut when longer than PARTS_SHORT (else null); "" when it names none. */
  parts: string; partsShort: string | null;
  /** Its own page can be opened (through the engine). */
  page: boolean;
  /** Its pages are still being read and it says nothing of this country yet. */
  reading: boolean;
}

/** The card's Travel advice section. */
export interface CardAdvice {
  state: "off" | "loading" | "none" | "shown";
  /** The state line (empty when the lines are shown). */
  words: string;
  lines: CardAdviceLine[];
  /** For ships and planes: shown at all (the engine counts them), the lines, and the words in their place. */
  noticesShown: boolean; notices: NoticeLine[]; noticesWords: string | null;
  noticesHead: string; noticesNote: string;
  /** "Show in Travel advice": only with a row to show. */
  show: boolean;
}

/** Text cut to `most` characters on a word, with "…"; null when it already fits. */
export function cutWords(text: string, most: number): string | null {
  if (text.length <= most) return null;
  const cut = text.slice(0, most);
  const space = cut.lastIndexOf(" ");
  return `${(space > most * 0.6 ? cut.slice(0, space) : cut).replace(/[\s;,:]+$/, "")}…`;
}

/** A column's parts as one line ("Parts: Gaza: Level 4: Do Not Travel; ..."), and that line cut when long. */
export function partsWords(parts: readonly [string, AdvisoryLevel, string][], most = PARTS_SHORT):
  { full: string; short: string | null } {
  if (!parts.length) return { full: "", short: null };
  const full = `Parts: ${parts.map(partWords).join("; ")}`;
  return { full, short: cutWords(full, most) };
}

/** Added to a line whose own words are for the whole country while a part of it has a higher level. */
export const HIGHER_PART_WORDS = " (higher for part of the country: see Parts)";
/** Added to a line whose only level is for a part of the country (the US for the West Bank and Gaza). */
export const PART_ONLY_WORDS = " (for part of the country)";

/**
 * A line's headline, as the map colours it: the US's and Canada's words are their highest entry, which can be a part's;
 * then the whole country's level in the government's own words, with a note that a part is higher. The UK's words
 * already say "parts" when they are about parts.
 */
export function headWords(gov: AdvisoryGov, column: AdvisoryColumn, govs: readonly AdvisoryGovInfo[]):
  { level: AdvisoryLevel; words: string } {
  if (gov === "uk" || column.part === null) return { level: column.level, words: column.words };
  if (column.whole === null) return { level: column.level, words: `${column.words}${PART_ONLY_WORDS}` };
  if (column.part <= column.whole) return { level: column.level, words: column.words };
  const own = govs.find((one) => one.id === gov)?.levels[column.whole - 1];
  if (!own) return { level: column.level, words: column.words };
  return { level: column.whole, words: `${gov === "us" ? `Level ${column.whole}: ` : ""}${own}${HIGHER_PART_WORDS}` };
}

/**
 * What the card says about a country's travel advice: off (with a button to turn it on), still loading, none
 * published, or each government's line in the panel's order (US, Canada, UK), then the counts for ships and planes.
 */
export function cardAdvice(on: boolean, brief: AdvisoriesBrief, sources: readonly SourceStatus[], key: string): CardAdvice {
  const quiet = { lines: [], noticesShown: false, notices: [], noticesWords: null, noticesHead: NOTICES_HEAD,
    noticesNote: NOTICES_WORDS, show: false };
  if (!on) return { state: "off", words: ADVICE_OFF_WORDS, ...quiet };
  const row = brief.rows.find((one) => one.key === key);
  if (!row) {
    // Nothing read yet (still loading, or every government failed): the panel's own words, never "none published".
    if (!brief.rows.length) {
      return advisoriesLoading(sources) ? { state: "loading", words: LOADING_ADVICE_WORDS, ...quiet }
        : { state: "none", words: stateWords(true, brief, sources), ...quiet };
    }
    if (key.startsWith("A3:")) return { state: "none", words: NO_OWN_ADVICE_WORDS, ...quiet };
    const reading = brief.govs.find((gov) => gov.reading);
    if (reading?.reading) {
      const [read, all] = reading.reading;
      return { state: "none", ...quiet,
        words: `No travel advice for this country yet: the ${reading.name}'s pages are still being read (${read} of ${all} so far).` };
    }
    return { state: "none", words: NO_ADVICE_WORDS, ...quiet };
  }
  const lines: CardAdviceLine[] = [];
  for (const gov of ADVISORY_GOVS) {
    const column = row.advice[gov];
    const name = govName(brief.govs, gov);
    if (!column) {
      if (brief.govs.find((one) => one.id === gov)?.reading) {
        lines.push({ gov, name, level: null, words: noColumnWords(brief.govs, gov), date: null, parts: "", partsShort: null,
          page: false, reading: true });
      }
      continue;
    }
    const parts = partsWords(column.parts);
    const head = headWords(gov, column, brief.govs);
    lines.push({ gov, name, level: head.level, words: head.words, date: changedWords(column), parts: parts.full,
      partsShort: parts.short, page: column.page, reading: false });
  }
  const notes = brief.notices ?? null;
  const notices = notes && !notes.fault ? noticeLines(row.notices, notes) : [];
  return {
    state: "shown", words: "", lines, noticesShown: notes !== null, notices,
    noticesWords: notes === null ? null : notes.fault ? NOTICES_FAULT_WORDS : notices.length ? null : NO_NOTICES_WORDS,
    noticesHead: NOTICES_HEAD, noticesNote: NOTICES_WORDS, show: true,
  };
}

// ------------------------------------------------------------- disease outbreaks

export const OUTBREAKS_OFF_WORDS = "Hazards is off.";
export const OUTBREAKS_ON_WORDS = "Turn on Hazards";
export const NO_OUTBREAK_SOURCE_WORDS = "No source of disease outbreaks is switched on.";
export const NO_OUTBREAKS_WORDS = "No outbreak notices name this country.";
export const NO_OUTBREAKS_PLACE_WORDS = "No outbreak notices name this place.";
export const LOADING_OUTBREAKS_WORDS = "Reading the disease outbreak notices…";
/** The note under the section: the Outbreaks list's, short. */
export const OUTBREAKS_CARD_NOTE = "For awareness only, in each agency's own words and levels. Read the agency's own "
  + "page before you travel.";
/** An "Also reported by" line longer than this is cut, with More and Less. */
export const ALSO_SHORT = 140;

/** One outbreak on the map in the country: its disease, its lead agency's words, the other agencies. */
export interface CardOutbreakLine {
  /** The symbol on the map (where "Show" flies) and the line's notice ("Open page"). */
  symbol: string; notice: string;
  /**
   * What "Show" opens: the symbol's card; for a notice behind a notice of its own agency there (CDC's Level 2
   * behind its Level 4), that notice's own card.
   */
  select: string;
  /** WHO's article addresses, as its terms ask ("Source: WHO, https://..."), or "". */
  cite: string;
  disease: string; words: string; tone: number;
  also: string; alsoShort: string | null;
  /** The lead agency's name, for the button's words. */
  agency: string;
}

/** The card's Disease outbreaks section. */
export interface CardOutbreaks {
  state: "off" | "none" | "loading" | "empty" | "shown";
  /** The line in place of the outbreaks ("" when there are some). */
  words: string;
  lines: CardOutbreakLine[];
  /** "Also named in: Global Example Disease (CDC, level 1)", or "". */
  named: string;
}

/**
 * What the card says about a country's disease outbreaks: Hazards off (with a button to turn it on), no outbreak
 * source switched on, still loading, none, or one line per outbreak on the map there and the notices that name
 * it in a worldwide or regional list. `key`: the country's key (a place that is not a country, a key that is not
 * two letters, is never named by a notice).
 */
export function cardOutbreaks(on: boolean, brief: Pick<HazardsBrief, "hazards" | "outbreaks"> | null,
  sources: readonly SourceStatus[], key: string): CardOutbreaks {
  const empty = { lines: [], named: "" };
  if (!on) return { state: "off", words: OUTBREAKS_OFF_WORDS, ...empty };
  const ours = sources.filter((source) => source.kind === "hazards" && OUTBREAK_SOURCES.includes(source.id)
    && source.enabled !== false);
  if (ours.length === 0) return { state: "none", words: NO_OUTBREAK_SOURCE_WORDS, ...empty };
  const notices = brief?.outbreaks ?? [];
  if (notices.length === 0 && ours.every((source) => source.state === "connecting")) {
    return { state: "loading", words: LOADING_OUTBREAKS_WORDS, ...empty };
  }
  if (!/^[A-Z]{2}$/.test(key)) return { state: "empty", words: NO_OUTBREAKS_PLACE_WORDS, ...empty };
  const found = outbreaksFor(key, notices, brief?.hazards ?? []);
  if (found.groups.length === 0 && found.named.length === 0) return { state: "empty", words: NO_OUTBREAKS_WORDS, ...empty };
  const lines = found.groups.map(({ disease, symbol, lead, members, leads }) => {
    const also = alsoWords(members);
    return { symbol, notice: lead.id, select: leads ? symbol : lead.id, disease, words: memberWords(lead),
      tone: outbreakTone(lead.agency, lead.level), also, alsoShort: cutWords(also, ALSO_SHORT), agency: lead.agency_name,
      cite: citeLine([lead, ...members]) };
  });
  const named = found.named.length ? `Also named in: ${found.named.map((notice) => `${notice.title} (${notice.agency_name}`
    + `${notice.level === null ? "" : `, level ${notice.level}`}${notice.cite ? `, ${notice.cite}` : ""})`).join("; ")}` : "";
  return { state: "shown", words: "", lines, named };
}
