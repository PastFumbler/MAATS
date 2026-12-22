// The World briefing in the window (docs/ARCHITECTURE.md, "World briefing (part 1)"): the words of the one block at
// the top of the News tab's Busiest places view (#newspanel-briefing, built by ui/briefing.ts), and the checking of
// what the engine answers. No DOM here.
//
// Everything the engine sends is untrusted: each field is checked and cut here, the facts' sentences, sources and
// credits are shown as plain text only (textContent), and no address ever comes from the engine (a day's Wikipedia
// page is opened by the engine itself, by name).

export const POLL_MS = 1000;
export const POLL_FOR_MS = 360_000;

export const HEAD_WORDS = "World briefing";
export const NOTE_WORDS = "Facts the app holds now about the news, markets, alerts and your favourites. "
  + "Ollama on this PC can put them in order.";
export const MAKE_WORDS = "Make today's briefing";
export const AGAIN_WORDS = "Make it again";
export const MAKE_TIP = "Gather today's facts and, if Ollama is running on this PC, let it put them in order";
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

export type FactKind = "change" | "market" | "chokepoint" | "alert" | "hazard" | "outbreak" | "advisory" | "world"
  | "favourite";
export type WhyCode = "ai-off" | "no-facts" | "ollama-elsewhere" | "ollama-absent" | "no-model" | "model-missing"
  | "model-cloud" | "ai-slow" | "ai-failed" | "discarded" | "lead-replaced";
export type Step = "gathering" | "asking" | "writing" | "checking" | "saving";
export type BriefLayer = "news" | "markets" | "hazards" | "advisories";

export interface BriefingFact {
  id: string; kind: FactKind; level: string | null; source: string; date: string; age: string;
  /** Plain text: shown with textContent only. */
  text: string; credit: string; worldDay: string | null;
}
export interface BriefingTheme { title: string | null; kind: FactKind; facts: string[] }
export interface Briefing {
  day: string; made: number; gathered: number; seconds: number; model: string | null; why: WhyCode | null;
  chosen: string | null; models: string[]; lead: { text: string; facts: string[] } | null;
  themes: BriefingTheme[]; facts: BriefingFact[]; off: BriefLayer[]; since: string | null;
  wikipedia: { day: string; date: string }[];
  /** False when the engine could not write it to its file. */
  saved: boolean;
}
export interface BriefingJob { state: "running" | "done" | "failed"; step: Step | null; seconds: number; model: string | null }

/** The kinds in the order the fact sheet groups them, and the heading of each group (and of a theme whose
 * title the checker took away). */
export const KIND_TITLES: Record<FactKind, string> = {
  change: "Since yesterday", market: "Markets", chokepoint: "Shipping lanes", alert: "Official alerts",
  hazard: "Natural hazards", outbreak: "Outbreaks", advisory: "Travel advice", world: "World today, from Wikipedia",
  favourite: "Your favourites",
};
const KINDS = Object.keys(KIND_TITLES) as FactKind[];
const WHYS: readonly WhyCode[] = ["ai-off", "no-facts", "ollama-elsewhere", "ollama-absent", "no-model",
  "model-missing", "model-cloud", "ai-slow", "ai-failed", "discarded", "lead-replaced"];
const STEPS: readonly Step[] = ["gathering", "asking", "writing", "checking", "saving"];
export const LAYER_WORDS: Record<BriefLayer, string> = {
  news: "News", markets: "Markets", hazards: "Hazards", advisories: "Travel advice",
};
const STEP_WORDS: Record<Step, string> = {
  gathering: "Gathering the facts", asking: "Asking Ollama on this PC", writing: "The local AI is writing",
  checking: "Checking the AI's text", saving: "Saving the briefing",
};

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$/;
const FACT_ID = /^F\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_WORDS = /^\d{1,2} [A-Z][a-z]{2} \d{4}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Plain text: control and direction-changing characters out, white space as single spaces, at most `atMost`. */
export function plain(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  return value.slice(0, atMost * 2).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, atMost);
}

function modelOf(value: unknown): string | null {
  return typeof value === "string" && MODEL.test(value) ? value : null;
}

function factOf(raw: unknown): BriefingFact | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === "string" && FACT_ID.test(raw.id) ? raw.id : null;
  const kind = typeof raw.kind === "string" && (KINDS as string[]).includes(raw.kind) ? raw.kind as FactKind : null;
  const text = plain(raw.text, 400);
  const date = plain(raw.date, 20);
  if (!id || !kind || !text || !DATE_WORDS.test(date)) return null;
  const worldDay = typeof raw.world_day === "string" && DAY.test(raw.world_day) ? raw.world_day : null;
  return {
    id, kind, text, date, level: plain(raw.level, 20) || null, source: plain(raw.source, 60), age: plain(raw.age, 40),
    credit: plain(raw.credit, 300), worldDay,
  };
}

function citedOf(value: unknown, known: Set<string>, most: number): string[] {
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
    const cited = citedOf(one.facts, known, 12).filter((id) => !themes.some((theme) => theme.facts.includes(id)));
    if (cited.length === 0) continue;
    const title = plain(one.title, 60) || null;
    const kind = facts.find((fact) => fact.id === cited[0])?.kind ?? "market";
    themes.push({ title, kind, facts: cited });
  }
  let lead: Briefing["lead"] = null;
  if (isObject(raw.lead)) {
    const text = plain(raw.lead.text, 300);
    const cited = citedOf(raw.lead.facts, known, 6);
    if (text && cited.length) lead = { text, facts: cited };
  }
  const why = typeof raw.why === "string" && (WHYS as string[]).includes(raw.why) ? raw.why as WhyCode : null;
  const models = Array.isArray(raw.models) ? [...new Set(raw.models.map(modelOf).filter((one): one is string => one !== null))].slice(0, 20) : [];
  const off = Array.isArray(raw.off)
    ? (Object.keys(LAYER_WORDS) as BriefLayer[]).filter((layer) => (raw.off as unknown[]).includes(layer)) : [];
  const wikipedia = Array.isArray(raw.wikipedia)
    ? raw.wikipedia.filter(isObject).filter((one) => typeof one.day === "string" && DAY.test(one.day))
      .map((one) => ({ day: one.day as string, date: plain(one.date, 20) })).slice(0, 3) : [];
  return {
    day: raw.day, made: raw.made, gathered: raw.gathered, seconds: finite(raw.seconds) ? Math.max(0, raw.seconds) : 0,
    model: modelOf(raw.model), why, chosen: modelOf(raw.chosen), models, lead, themes, facts, off,
    since: typeof raw.since === "string" && DAY.test(raw.since) ? raw.since : null, wikipedia,
    saved: raw.saved !== false,
  };
}

/** The engine's JOB of GET or POST /api/briefing/make (the `job` in it), checked; null when there is none. */
export function cleanJob(raw: unknown): BriefingJob | null {
  if (!isObject(raw)) return null;
  const state = raw.state === "running" || raw.state === "done" || raw.state === "failed" ? raw.state : null;
  if (!state) return null;
  const step = typeof raw.step === "string" && (STEPS as string[]).includes(raw.step) ? raw.step as Step : null;
  const seconds = finite(raw.seconds) ? Math.max(0, Math.min(3600, Math.floor(raw.seconds))) : 0;
  return { state, step, seconds, model: modelOf(raw.model) };
}

/** "14:05", in the PC's own time. */
export function clockWords(seconds: number): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
    .format(new Date(seconds * 1000));
}

const factCount = (n: number): string => (n === 1 ? "1 fact" : `${n} facts`);
const secondsWords = (n: number): string => (n === 1 ? "1 second" : `${n} seconds`);

export function bylineWords(model: string, n: number, at: number): string {
  return `Written by ${model} on this PC from ${factCount(n)} gathered at ${clockWords(at)}. `
    + "A machine summary; can be wrong. Not for decisions.";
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

/** The opening line shown: the model's, checked, or the app's plain one when it was dropped. */
export function leadWords(b: Pick<Briefing, "lead" | "themes" | "model">): string {
  if (!hasMachineText(b)) return "";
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
