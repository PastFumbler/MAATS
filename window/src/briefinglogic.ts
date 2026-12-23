// The World briefing in the window (docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)"): the words of the
// one block at the top of the News tab's Busiest places view (#newspanel-briefing, built by ui/briefing.ts with
// ui/briefingthemes.ts and ui/briefingpast.ts), and the checking of what the engine answers. No DOM here.
//
// Everything the engine sends is untrusted: each field is checked and cut here, the facts' sentences, the model's
// checked sentences, the press headlines, sources and credits are shown as plain text only (textContent), and no
// address ever comes from the engine (a story or a day's Wikipedia page is opened by the engine itself, by number).

export const POLL_MS = 1000;
export const POLL_FOR_MS = 360_000;

export const HEAD_WORDS = "World briefing";
export const NOTE_WORDS = "Facts the app holds now about the news, markets, alerts and your favourites. "
  + "Ollama on this PC can write them up, checked against the facts.";
export const MAKE_WORDS = "Make today's briefing";
export const AGAIN_WORDS = "Make it again";
export const MAKE_TIP = "Gather today's facts and, if Ollama is running on this PC, let it write them up";
export const BUSY_WORDS = "A briefing is being made already. Please wait for it to finish.";
export const FAILED_WORDS = "The briefing could not be made. Please try again.";
export const NO_ENGINE_WORDS = "The engine did not answer. Please try again.";
export const TOO_LONG_WORDS = "The briefing is taking very long. Please try again later.";
export const SHEET_HEAD = "Today's figures";
export const PLAIN_LEAD = "Here are the facts the app holds, grouped by the local AI.";
export const HIDE_ALL_WORDS = "Hide the list of facts";
export const SINCE_NONE = "Changes since yesterday show from the next day you make a briefing.";
export const WIKI_CREDIT = "Text from Wikipedia, CC BY-SA 4.0.";
export const WIKI_PAGE_TIP = "Open the day's Current events page on Wikipedia in your browser";
export const WIKI_LICENCE = "CC BY-SA 4.0";
export const WIKI_LICENCE_TIP = "Open the CC BY-SA 4.0 licence in your browser";
export const WIKI_GONE_WORDS = "That day's page can be opened only while World today holds it and News is on.";
export const KEPT_WORDS = "Kept on this PC for 30 days, then removed.";
export const NOT_SAVED_WORDS = "This briefing could not be saved on this PC, so it is gone when the app closes.";
/** Said (and announced) when a briefing this view waited for is ready. */
export const READY_WORDS = "The briefing is ready.";
export const READY_PLAIN_WORDS = "The briefing is ready, as a plain list of facts.";
// Part 2.
export const STOP_WORDS = "Stop";
export const STOP_TIP = "Stop making the briefing. Nothing of it is kept.";
export const STOPPED_WORDS = "Stopped.";
export const PAST_WORDS = "Past briefings";
export const PAST_HIDE_WORDS = "Hide past briefings";
export const PAST_NONE_WORDS = "No past briefings yet. Each day's briefing is kept for 30 days.";
export const PAST_GONE_WORDS = "That briefing can no longer be read. It may be older than 30 days.";
export const BACK_WORDS = "Back to today";
export const REPLACED_LINE_WORDS = "The AI's sentence did not match its facts, so the facts are shown instead.";
/** In place of the AI's opening line when it did not match its facts (written mode). */
export const LEAD_REPLACED_WORDS = "The AI's opening line did not match its facts, so the facts are shown instead.";
/** After "Make today's briefing" is pressed, the same button says Stop; a press on it counts only after this long
 * (and once the engine has answered), so a double-click never starts and stops a briefing at once. */
export const STOP_GUARD_MS = 500;
export const MAP_WORDS = "Show on the map";
export const PRESS_HEAD = "In the press";
export const PRESS_NOTE = "Headlines are shown as their publishers wrote them, put here by the app, not by the AI.";
export const READ_TIP = "Open the story on the publisher's site in your browser";
export const PRESS_GONE_WORDS = "That story can no longer be opened from here.";
/** Under a written sentence that rests on World today: the credit Wikipedia's licence asks for, and that it changed. */
export const WIKI_CHANGED_WORDS = "Text from Wikipedia, CC BY-SA 4.0, put in other words by the local AI on this PC.";
export const DAILY_NOTE = "Only while the app is open, the PC is plugged in and News is on. Not if one was made "
  + "already that day. If the app opens later that day, it makes one then. A time that has already passed when you "
  + "choose it starts the next day.";
/** The zoom a fact's place is shown at when it has no box. */
export const FLY_ZOOM = 6;
export type BriefingMode = "written" | "facts";
export const MODE_CHOICES: readonly [BriefingMode, string][] = [
  ["written", "Written by the AI, checked"], ["facts", "Facts only, put in order"],
];

/** "count": the app's own count of news stories (area summaries, "Watched areas (part 2)"). */
export type FactKind = "change" | "market" | "chokepoint" | "alert" | "hazard" | "outbreak" | "advisory" | "world"
  | "favourite" | "count";
/** "ai-busy": the local AI was writing an area summary (area summaries and the briefing never run together). */
export type WhyCode = "ai-off" | "no-facts" | "ollama-elsewhere" | "ollama-absent" | "no-model" | "model-missing"
  | "model-cloud" | "ai-slow" | "ai-failed" | "discarded" | "lead-replaced" | "written-discarded" | "ai-busy";
export type Step = "gathering" | "asking" | "writing" | "checking" | "saving";
export type BriefLayer = "news" | "markets" | "hazards" | "advisories";

/** Where a fact is, for "Show on the map": a name, a point and, for a country or a sea, its box. */
export interface BriefingPlace {
  name: string; lat: number; lon: number; bbox: [number, number, number, number] | null;
}
export interface BriefingFact {
  id: string; kind: FactKind; level: string | null; source: string; date: string; age: string;
  /** Plain text: shown with textContent only. */
  text: string; credit: string; worldDay: string | null; place: BriefingPlace | null;
}
/** A sentence the local AI wrote, checked against its facts; `text` null when it failed and was replaced. */
export interface BriefingSentence { text: string | null; facts: string[]; replaced: boolean }
export interface BriefingTheme {
  title: string | null; kind: FactKind; facts: string[];
  /** Written mode only ([] in the order view). */
  sentences: BriefingSentence[];
  /** The numbers of the press stories the app put under it. */
  press: number[];
}
/** A press story put under a theme by the app: its headline only while the engine holds it (never in a file). */
export interface BriefingPress { n: number; publisher: string; title: string | null; age: string | null }
/** The opening line: the model's, checked. In written mode, when it did not match its facts, `text` is null and
 * `replaced` true: its facts are shown in its place, marked. */
export interface BriefingLead { text: string | null; facts: string[]; replaced: boolean }
export interface Briefing {
  day: string; made: number; gathered: number; seconds: number; model: string | null; why: WhyCode | null;
  chosen: string | null; models: string[]; lead: BriefingLead | null;
  themes: BriefingTheme[]; facts: BriefingFact[]; off: BriefLayer[]; since: string | null;
  wikipedia: { day: string; date: string; n: number }[];
  /** False when the engine could not write it to its file. */
  saved: boolean;
  mode: BriefingMode; by: "button" | "daily"; replaced: number; press: BriefingPress[];
  /** The AI's sentences left out whole: they named no fact the app holds (written mode). */
  leftOut: number;
}
export interface BriefingJob {
  state: "running" | "done" | "failed" | "stopped"; step: Step | null; seconds: number; model: string | null;
  by: "button" | "daily";
}
/** What a kept briefing showed: the AI's checked sentences, the facts in its order, the facts in its order because
 * its sentences were set aside, or the plain list of facts (no AI, or its answer could not be used). */
export type PastKind = "written" | "ordered" | "set-aside" | "plain";
/** One row of "Past briefings" (GET /api/briefing/days). */
export interface PastDay {
  day: string; date: string; made: number | null; model: string | null; mode: BriefingMode; by: "button" | "daily";
  replaced: number; kind: PastKind;
}

/** The kinds in the order the fact sheet groups them, and the heading of each group (and of a theme whose
 * title the checker took away). */
export const KIND_TITLES: Record<FactKind, string> = {
  change: "Since yesterday", market: "Markets", chokepoint: "Shipping lanes", alert: "Official alerts",
  hazard: "Natural hazards", outbreak: "Outbreaks", advisory: "Travel advice", world: "World today, from Wikipedia",
  favourite: "Your favourites", count: "Counted by the app",
};
const KINDS = Object.keys(KIND_TITLES) as FactKind[];
const WHYS: readonly WhyCode[] = ["ai-off", "no-facts", "ollama-elsewhere", "ollama-absent", "no-model",
  "model-missing", "model-cloud", "ai-slow", "ai-failed", "discarded", "lead-replaced", "written-discarded", "ai-busy"];
const STEPS: readonly Step[] = ["gathering", "asking", "writing", "checking", "saving"];
const PAST_KINDS: readonly PastKind[] = ["written", "ordered", "set-aside", "plain"];
export const LAYER_WORDS: Record<BriefLayer, string> = {
  news: "News", markets: "Markets", hazards: "Hazards", advisories: "Travel advice",
};
const STEP_WORDS: Record<Step, string> = {
  gathering: "Gathering the facts", asking: "Asking Ollama on this PC", writing: "The local AI is writing",
  checking: "Checking the AI's text", saving: "Saving the briefing",
};

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$/;
const FACT_ID = /^F\d{2}$/;
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_WORDS = /^\d{1,2} [A-Z][a-z]{2} \d{4}$/;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Plain text: control and direction-changing characters out, white space as single spaces, at most `atMost`. */
export function plain(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  return value.slice(0, atMost * 2).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, atMost);
}

/** A reason code the engine may send, or null. */
export function whyOf(value: unknown): WhyCode | null {
  return typeof value === "string" && (WHYS as readonly string[]).includes(value) ? value as WhyCode : null;
}

export function modelOf(value: unknown): string | null {
  return typeof value === "string" && MODEL.test(value) ? value : null;
}

export function factOf(raw: unknown): BriefingFact | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === "string" && FACT_ID.test(raw.id) ? raw.id : null;
  const kind = typeof raw.kind === "string" && (KINDS as string[]).includes(raw.kind) ? raw.kind as FactKind : null;
  const text = plain(raw.text, 400);
  const date = plain(raw.date, 20);
  if (!id || !kind || !text || !DATE_WORDS.test(date)) return null;
  const worldDay = typeof raw.world_day === "string" && DAY.test(raw.world_day) ? raw.world_day : null;
  return {
    id, kind, text, date, level: plain(raw.level, 20) || null, source: plain(raw.source, 60), age: plain(raw.age, 40),
    credit: plain(raw.credit, 300), worldDay, place: placeOf(raw.place),
  };
}

export function placeOf(raw: unknown): BriefingPlace | null {
  if (!isObject(raw)) return null;
  const name = plain(raw.name, 80);
  const { lat, lon } = raw;
  if (!name || !finite(lat) || !finite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  let bbox: BriefingPlace["bbox"] = null;
  if (Array.isArray(raw.bbox) && raw.bbox.length === 4 && raw.bbox.every(finite)) {
    const [west, south, east, north] = raw.bbox as [number, number, number, number];
    if (west >= -180 && west <= 180 && east >= -180 && east <= 180 && south >= -90 && north <= 90 && south <= north) {
      bbox = [west, south, east, north];
    }
  }
  return { name, lat, lon, bbox };
}

function pressOf(raw: unknown): BriefingPress[] {
  if (!Array.isArray(raw)) return [];
  const kept: BriefingPress[] = [];
  for (const one of raw.slice(0, 15)) {
    if (!isObject(one) || typeof one.n !== "number" || !Number.isInteger(one.n) || one.n < 0 || one.n > 14) continue;
    const n = one.n;
    const publisher = plain(one.publisher, 80);
    if (!publisher || kept.some((entry) => entry.n === n)) continue;
    kept.push({ n, publisher, title: plain(one.title, 300) || null, age: plain(one.age, 40) || null });
  }
  return kept;
}

/** At most `most` checked sentences (a theme's 3; an area summary's 4), each citing facts in `known`. */
export function sentencesOf(raw: unknown, known: Set<string>, most = 3): BriefingSentence[] {
  if (!Array.isArray(raw)) return [];
  const kept: BriefingSentence[] = [];
  for (const one of raw.slice(0, most)) {
    if (!isObject(one)) continue;
    const facts = citedOf(one.facts, known, 6);
    if (facts.length === 0) continue;
    const text = plain(one.text, 300) || null;
    kept.push({ text, facts, replaced: one.replaced === true || text === null });
  }
  return kept;
}

export function citedOf(value: unknown, known: Set<string>, most: number): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const one of value) {
    if (typeof one === "string" && known.has(one) && !kept.includes(one)) kept.push(one);
    if (kept.length >= most) break;
  }
  return kept;
}

/** The engine's answer of GET /api/briefing (the `briefing` in it), checked field by field; null when unusable. */
export function cleanBriefing(raw: unknown): Briefing | null {
  if (!isObject(raw) || typeof raw.day !== "string" || !DAY.test(raw.day) || !Array.isArray(raw.facts)) return null;
  if (!finite(raw.gathered) || !finite(raw.made)) return null;
  const press = pressOf(raw.press);
  const pressed = new Set<number>();
  const facts: BriefingFact[] = [];
  const known = new Set<string>();
  for (const one of raw.facts.slice(0, 80)) {
    const fact = factOf(one);
    if (fact && !known.has(fact.id)) {
      known.add(fact.id);
      facts.push(fact);
    }
  }
  const themes: BriefingTheme[] = [];
  for (const one of Array.isArray(raw.themes) ? raw.themes.slice(0, 5) : []) {
    if (!isObject(one)) continue;
    const sentences = sentencesOf(one.sentences, known);
    let cited: string[];
    if (sentences.length > 0) {
      // Written: a fact may rest under more than one sentence and more than one theme.
      cited = [...new Set(sentences.flatMap((sentence) => sentence.facts))].slice(0, 12);
    } else {
      cited = citedOf(one.facts, known, 12).filter((id) => !themes.some((theme) => theme.sentences.length === 0
        && theme.facts.includes(id)));
    }
    if (cited.length === 0) continue;
    const title = plain(one.title, 60) || null;
    const kind = facts.find((fact) => fact.id === cited[0])?.kind ?? "market";
    const mine: number[] = [];
    for (const n of Array.isArray(one.press) ? one.press : []) {
      if (typeof n === "number" && press.some((entry) => entry.n === n) && !pressed.has(n) && mine.length < 3) {
        pressed.add(n);
        mine.push(n);
      }
    }
    themes.push({ title, kind, facts: cited, sentences, press: mine });
  }
  let lead: Briefing["lead"] = null;
  if (isObject(raw.lead)) {
    const text = plain(raw.lead.text, 300);
    const cited = citedOf(raw.lead.facts, known, 6);
    const replaced = raw.lead.replaced === true;
    if (cited.length && (text || replaced)) lead = { text: replaced ? null : text, facts: cited, replaced };
  }
  const why = typeof raw.why === "string" && (WHYS as string[]).includes(raw.why) ? raw.why as WhyCode : null;
  const models = Array.isArray(raw.models) ? [...new Set(raw.models.map(modelOf).filter((one): one is string => one !== null))].slice(0, 20) : [];
  const off = Array.isArray(raw.off)
    ? (Object.keys(LAYER_WORDS) as BriefLayer[]).filter((layer) => (raw.off as unknown[]).includes(layer)) : [];
  // `n`: its place in the engine's list, which the engine is sent back to open that day's page ("wiki:<n>").
  const wikipedia = Array.isArray(raw.wikipedia)
    ? raw.wikipedia.map((one: unknown, n: number) => ({ one, n }))
      .filter((at): at is { one: Record<string, unknown>; n: number } => isObject(at.one)
        && typeof at.one.day === "string" && DAY.test(at.one.day))
      .map(({ one, n }) => ({ day: one.day as string, date: plain(one.date, 20), n })).slice(0, 3) : [];
  return {
    day: raw.day, made: raw.made, gathered: raw.gathered, seconds: finite(raw.seconds) ? Math.max(0, raw.seconds) : 0,
    model: modelOf(raw.model), why, chosen: modelOf(raw.chosen), models, lead, themes, facts, off,
    since: typeof raw.since === "string" && DAY.test(raw.since) ? raw.since : null, wikipedia,
    saved: raw.saved !== false,
    mode: raw.mode === "written" ? "written" : "facts", by: raw.by === "daily" ? "daily" : "button",
    replaced: typeof raw.replaced === "number" && Number.isInteger(raw.replaced) && raw.replaced >= 0
      ? Math.min(16, raw.replaced) : 0,
    press: press.filter((entry) => pressed.has(entry.n)),
    leftOut: typeof raw.left_out === "number" && Number.isInteger(raw.left_out) && raw.left_out >= 0
      ? Math.min(16, raw.left_out) : 0,
  };
}

/** The engine's answer of GET /api/briefing/days (the `days` in it), checked: at most 30 days, each once. */
export function cleanDays(raw: unknown): PastDay[] {
  if (!Array.isArray(raw)) return [];
  const kept: PastDay[] = [];
  for (const one of raw) {
    if (kept.length >= 30) break;
    if (!isObject(one) || typeof one.day !== "string" || !DAY.test(one.day)) continue;
    const date = plain(one.date, 20);
    if (!DATE_WORDS.test(date) || kept.some((day) => day.day === one.day)) continue;
    const model = modelOf(one.model);
    const mode: BriefingMode = one.mode === "written" ? "written" : "facts";
    // An engine of before "kind": worked out from the model and the mode as well as it can be.
    const kind: PastKind = (PAST_KINDS as unknown[]).includes(one.kind) ? one.kind as PastKind
      : model === null ? "plain" : mode === "written" ? "written" : "ordered";
    kept.push({
      day: one.day, date, made: finite(one.made) ? one.made : null, model,
      mode, by: one.by === "daily" ? "daily" : "button",
      replaced: typeof one.replaced === "number" && Number.isInteger(one.replaced) && one.replaced >= 0
        ? Math.min(99, one.replaced) : 0,
      kind: kind === "plain" || model !== null ? kind : "plain",
    });
  }
  return kept;
}

/** The engine's JOB of GET or POST /api/briefing/make (the `job` in it), checked; null when there is none. */
export function cleanJob(raw: unknown): BriefingJob | null {
  if (!isObject(raw)) return null;
  const state = raw.state === "running" || raw.state === "done" || raw.state === "failed" || raw.state === "stopped"
    ? raw.state : null;
  if (!state) return null;
  const step = typeof raw.step === "string" && (STEPS as string[]).includes(raw.step) ? raw.step as Step : null;
  const seconds = finite(raw.seconds) ? Math.max(0, Math.min(3600, Math.floor(raw.seconds))) : 0;
  return { state, step, seconds, model: modelOf(raw.model), by: raw.by === "daily" ? "daily" : "button" };
}

/** "14:05", in the PC's own time. */
export function clockWords(seconds: number): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
    .format(new Date(seconds * 1000));
}

const factCount = (n: number): string => (n === 1 ? "1 fact" : `${n} facts`);
const secondsWords = (n: number): string => (n === 1 ? "1 second" : `${n} seconds`);

/** "No sentence was replaced.", "1 sentence was replaced by its facts.", "3 sentences were replaced by their facts." */
export function replacedWords(n: number): string {
  if (n === 0) return "No sentence was replaced.";
  return n === 1 ? "1 sentence was replaced by its facts." : `${n} sentences were replaced by their facts.`;
}

/** "" with none; "1 sentence was left out, as it named no fact the app holds." */
export function leftOutWords(n: number): string {
  if (n <= 0) return "";
  return n === 1 ? "1 sentence was left out, as it named no fact the app holds."
    : `${n} sentences were left out, as they named no fact the app holds.`;
}

/** The line at the top of the AI's text; in written mode it also says how many sentences were replaced (the opening
 * line included) and how many were left out. */
export function bylineWords(model: string, n: number, at: number, replaced: number | null = null,
  leftOut = 0): string {
  return `Written by ${model} on this PC from ${factCount(n)} gathered at ${clockWords(at)}. `
    + "A machine summary; can be wrong. Not for decisions."
    + (replaced === null ? "" : ` ${replacedWords(replaced)}`)
    + (replaced !== null && leftOut > 0 ? ` ${leftOutWords(leftOut)}` : "");
}

export function sheetWords(n: number, at: number): string {
  return `${factCount(n)} gathered at ${clockWords(at)} from what the app holds.`;
}

/** The step part of the wait line (announced when it changes). */
export function waitStepWords(step: Step | null): string {
  return STEP_WORDS[step ?? "gathering"];
}

/** The time part of the wait line (not announced every second). */
export function waitTimeWords(seconds: number): string {
  return `: ${secondsWords(Math.max(0, Math.floor(seconds)))} so far.`;
}

export function waitWords(step: Step | null, seconds: number): string {
  return waitStepWords(step) + waitTimeWords(seconds);
}

const listWords = (names: string[]): string => (names.length ? names.join(", ") : "none");
const orWords = (names: string[]): string =>
  (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`);

/** One line saying why there is no machine text, or why the opening line is the app's; "" when nothing to say. */
export function whyWords(b: Pick<Briefing, "why" | "chosen" | "models"> & Partial<Pick<Briefing, "off">>): string {
  switch (b.why) {
    case "ai-off": return "The local AI is switched off. To use it, turn on \"Use a local AI (Ollama) when it is "
      + "running\" in Settings, News.";
    case "no-facts": {
      const off = (b.off ?? []).map((layer) => LAYER_WORDS[layer]);
      return off.length
        ? `The app holds no facts now. Switch on ${orWords(off)}, wait a minute, then press again.`
        : "The app holds no facts yet. Wait a minute, then press again.";
    }
    case "ollama-absent": return "Ollama is not running on this PC. Start it, then press Make it again.";
    case "ollama-elsewhere": return "Ollama is set to an address outside this PC, so it was not asked.";
    case "no-model": return `Ollama has no model the app can use. Models on this PC: ${listWords(b.models)}.`;
    case "model-missing": return `The model chosen in Settings, ${b.chosen ?? "unknown"}, is not on this PC. `
      + `Models on this PC: ${listWords(b.models)}.`;
    case "model-cloud": return `The model chosen in Settings, ${b.chosen ?? "unknown"}, runs online, not on this PC, `
      + "so it was not used.";
    case "ai-slow": return "The local AI took too long, so here are today's figures only.";
    case "ai-failed": return "The local AI gave no answer, so here are today's figures only.";
    case "discarded": return "The local AI's text could not be used, so here are today's figures.";
    case "lead-replaced": return "The AI's opening line could not be checked against its facts, so a plain one is "
      + "shown instead.";
    case "written-discarded": return "Too many of the AI's sentences did not match their facts, so its text was set "
      + "aside and the facts are shown in its order instead.";
    case "ai-busy": return "The local AI was busy writing an area summary, so here are today's figures only. Try "
      + "again in a minute.";
    default: return "";
  }
}

/** "Off now, so not in this briefing: Hazards and Travel advice."; "" when every layer was on. */
export function offWords(off: BriefLayer[]): string {
  const names = off.map((layer) => LAYER_WORDS[layer]);
  if (names.length === 0) return "";
  const listed = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Off now, so not in this briefing: ${listed}.`;
}

/** The small line under a fact: "F07 · USGS · 18 Dec 2026, 4 days old". */
export function chipWords(fact: Pick<BriefingFact, "id" | "source" | "date" | "age">): string {
  return `${fact.id} · ${fact.source} · ${fact.date}, ${fact.age}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "18 Dec 2026" of "2026-12-18" (as the engine writes dates). */
export function dayWords(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} ${MONTHS[(month ?? 1) - 1] ?? ""} ${year}`;
}

/** The ISO day before an ISO day. */
export function dayBefore(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (date ?? 1) - 1)).toISOString().slice(0, 10);
}

/** The heading of the facts of what changed: "Since yesterday", or since the day compared with. */
export function changeTitle(b: Pick<Briefing, "day" | "since">): string {
  return b.since === null || b.since === dayBefore(b.day) ? KIND_TITLES.change : `Since ${dayWords(b.since)}`;
}

/** A line when the briefing shown is not of the PC's today (made across midnight); "" when it is. */
export function dayChangedWords(b: Pick<Briefing, "day">, today: string): string {
  return b.day === today ? "" : `This briefing is for ${dayWords(b.day)}. The day has changed since, `
    + "so press Make it again for today's.";
}

/** The PC's own day of a moment, ISO. */
export function localDay(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Said when a briefing this view waited for is ready. */
export function readyWords(b: Pick<Briefing, "themes" | "model">): string {
  return hasMachineText(b) ? READY_WORDS : READY_PLAIN_WORDS;
}

/** Under the facts, until a day before has a snapshot to compare with; "" after that. */
export function sinceWords(b: Pick<Briefing, "since">): string {
  return b.since === null ? SINCE_NONE : "";
}

/** The button under a day's Wikipedia credit. */
export function wikiPageWords(date: string): string {
  return `Wikipedia's page for ${date}`;
}

export function allWords(n: number): string {
  return `Show all ${n} facts`;
}

/** Whether the local AI's grouping is on show (else the plain sheet is). */
export function hasMachineText(b: Pick<Briefing, "themes" | "model">): boolean {
  return b.themes.length > 0 && b.model !== null;
}

/** Whether the local AI's own checked sentences are on show (written mode, kept). */
export function isWritten(b: Pick<Briefing, "themes" | "model">): boolean {
  return b.model !== null && b.themes.some((theme) => theme.sentences.length > 0);
}

/** The opening line's words: the model's, checked; in the order view the app's plain one when it was dropped; in
 * written mode none when it was dropped or replaced by its facts (the block shows those, with LEAD_REPLACED_WORDS). */
export function leadWords(b: Pick<Briefing, "lead" | "themes" | "model">): string {
  if (!hasMachineText(b)) return "";
  if (isWritten(b)) return b.lead && !b.lead.replaced ? b.lead.text ?? "" : "";
  return b.lead?.text ?? PLAIN_LEAD;
}

/** The plain heading of a kind; the changes' says since when (`b`: the day and the day compared with). */
export function kindTitle(kind: FactKind, b?: Pick<Briefing, "day" | "since">): string {
  return kind === "change" && b ? changeTitle(b) : KIND_TITLES[kind];
}

/** The facts grouped by kind, in the sheet's order. */
export function sheetGroups(all: BriefingFact[], b?: Pick<Briefing, "day" | "since">)
  : { kind: FactKind; title: string; facts: BriefingFact[] }[] {
  return KINDS.map((kind) => ({ kind, title: kindTitle(kind, b), facts: all.filter((fact) => fact.kind === kind) }))
    .filter((group) => group.facts.length > 0);
}

/** A theme's heading: its checked title, or the plain heading of its first fact's kind. */
export function themeTitle(theme: BriefingTheme, b?: Pick<Briefing, "day" | "since">): string {
  return theme.title ?? kindTitle(theme.kind, b);
}

/** What a refusal says: the engine's own sentence (cleaned), else plain words. */
export function refusedWords(sentence: string | null | undefined, status: number | null): string {
  const said = plain(sentence, 300);
  if (said) return said;
  return status === null ? NO_ENGINE_WORDS : FAILED_WORDS;
}

// ------------------------------------------------------------ part 2

/** "Made at 07:00 by the daily run."; "" for one made by the button. */
export function dailyWords(b: Pick<Briefing, "by" | "made">): string {
  return b.by === "daily" ? `Made at ${clockWords(b.made)} by the daily run.` : "";
}

/** The map's "place:show" for a fact's place: its box when it has one, else its point at FLY_ZOOM. */
export function factShowOf(place: BriefingPlace): { lat: number; lon: number; label: string; sure: boolean;
  zoom?: number; bbox?: [number, number, number, number] } {
  return {
    lat: place.lat, lon: place.lon, label: place.name, sure: true,
    ...(place.bbox ? { bbox: place.bbox } : { zoom: FLY_ZOOM }),
  };
}

export function mapTip(name: string): string {
  return `Show ${name} on the map`;
}

/** The tip of a fact's number under a written sentence. */
export function citeTip(fact: Pick<BriefingFact, "id" | "source" | "date" | "age" | "place">): string {
  return fact.place ? `${chipWords(fact)}. Press to show ${fact.place.name} on the map.` : `${chipWords(fact)}.`;
}

/** "Example Daily, 3 hours old". */
export function storyByWords(p: Pick<BriefingPress, "publisher" | "age">): string {
  return p.age ? `${p.publisher}, ${p.age}` : p.publisher;
}

/** A past day's story, whose headline is never kept. */
export function pastStoryWords(publisher: string): string {
  return `A story from ${publisher}`;
}

export function readWords(publisher: string): string {
  return `Read at ${publisher}`;
}

/** The line above a past briefing. */
export function pastViewWords(day: string, made: number | null): string {
  return `A past briefing, from ${dayWords(day)}${made === null ? "" : ` at ${clockWords(made)}`}. `
    + "It is shown as it was kept.";
}

/** One row of the past list: "21 Dec 2026, 07:00 · qwen2.5:3b · 1 sentence replaced · daily run". It says what was
 * shown (the engine's "kind"), not only which model was asked: a model is named even when its text was not used. */
export function pastRowWords(d: PastDay): string {
  const parts = [`${d.date}${d.made === null ? "" : `, ${clockWords(d.made)}`}`];
  if (d.kind === "plain" || d.model === null) {
    parts.push("a plain list of facts");
  } else {
    parts.push(d.model);
    if (d.kind === "set-aside") parts.push("the AI's text set aside");
    else if (d.kind === "ordered") parts.push("facts put in order");
    else {
      parts.push(d.replaced === 0 ? "no sentence replaced"
        : d.replaced === 1 ? "1 sentence replaced" : `${d.replaced} sentences replaced`);
    }
  }
  if (d.by === "daily") parts.push("daily run");
  return parts.join(" · ");
}

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The choices of "Make one each day at": Off and every half hour; a saved time that is not one of them too. */
export function dailyChoices(saved: string): [string, string][] {
  const times: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
    times.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  }
  if (HHMM.test(saved) && !times.includes(saved)) {
    times.push(saved);
    times.sort();
  }
  return [["", "Off"], ...times.map((time): [string, string] => [time, time])];
}

/** The note of the briefing's model row in Settings, News: it is the TL;DR's. */
export function briefingModelWords(o: { tldrOn: boolean; aiOn: boolean; chosen: string }): string {
  if (!o.aiOn) {
    return "The local AI is off, so the briefing is a plain list of facts. Turn on \"Use a local AI (Ollama) when "
      + "it is running\" above to use it.";
  }
  return `The briefing uses the TL;DR model above: ${o.chosen || "Automatic"}.`
    + (o.tldrOn ? "" : " The model can be changed while TL;DR in news items is on.")
    + " A larger model such as llama3.1:8b writes better text than a small one such as qwen2.5:3b.";
}
