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

import { TEST_DATA_WORDS } from "./creditlogic";
import { isNewsId } from "./newslogic";
import type { CountriesAnswer, CountryAbout, CountryCard, CountryCount, CountryNewsRow } from "./protocol";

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
