// The plain rules and words of the TL;DR in a news item's view (docs/ARCHITECTURE.md, "TL;DR in a news item"):
// checking the engine's answers, the labels, the reasons in plain words, and the Settings words. Nothing here
// touches the page; ui/tldr.ts and ui/settings.ts put the words in, always as plain text.

import { isNewsId } from "./newslogic";
import type { TldrAnswer, TldrFrom, TldrModels, TldrReason } from "./protocol";
import { windowsSize } from "./settingslogic";

/** How often the window asks where a TL;DR stands while it is made, and when it stops asking. */
export const POLL_MS = 700;
export const POLL_FOR_MS = 90_000;
/** After this long writing, the quiet line that the local AI can be slow. */
export const SLOW_AFTER_S = 8;

export const TLDR_HEAD = "TL;DR";
export const WRITING = "Writing a TL;DR...";
export const SLOW = "The local AI can take up to a minute on some PCs.";
export const READING = "Reading the notice's page...";
/** #newsitem-note for a press-kind item that has a TL;DR (the six official feeds). */
export const FULL_NOTICE_NOTE = "The full notice opens in your browser.";
export const GONE_WORDS = "This item is no longer in the news.";
export const NO_ANSWER_WORDS = "The engine did not answer.";

const AI_AT_MOST = 400;
const EXTRACT_AT_MOST = 350;

const REASONS: readonly TldrReason[] = [
  "ollama-absent", "ollama-elsewhere", "no-model", "model-missing", "ai-slow", "ai-failed", "ai-busy", "robots",
  "robots-unreadable", "moved", "not-allowed", "too-big", "unreachable", "not-a-page", "too-little", "failed",
];
const STATES: readonly TldrAnswer["state"][] = ["none", "working", "done", "failed"];

/** Why the local AI was not used, under an extract (only while "Use a local AI" is on). */
const WHY: Partial<Record<TldrReason, string>> = {
  "ollama-elsewhere": "Ollama is set to run on another computer. The TL;DR uses a local AI on this PC only.",
  "ollama-absent": "No local AI (Ollama) is running on this PC.",
  "no-model": "Ollama has no suitable model. Choose one in Settings, News.",
  "model-missing": "The model chosen in Settings is not installed in Ollama now.",
  "ai-slow": "The local AI took too long.",
  "ai-failed": "The local AI gave no usable answer.",
  "ai-busy": "The local AI is busy with the World briefing or an area summary. Try again in a minute.",
};

/** Why there is no TL;DR (state "failed"); the Open button stays. */
const FAILURES: Partial<Record<TldrReason, string>> = {
  robots: "This site asks apps not to read this page, so there is no TL;DR.",
  "robots-unreadable": "The site's rules for apps could not be read, so the page was not read.",
  moved: "The page moved to another site, so it was not read.",
  "not-allowed": "The page moved to another site, so it was not read.",
  "too-big": "The page is too large to read here.",
  unreachable: "The page could not be reached. Try again in a few minutes.",
  "not-a-page": "The page could not be read.",
  failed: "The page could not be read.",
  "too-little": "The page has too little text for a TL;DR.",
};

/** Plain text: control characters out, white space as single spaces, at most `atMost` characters. */
function plain(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  return value.slice(0, atMost * 2).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, atMost);
}

function reasonOf(value: unknown): TldrReason | null {
  return typeof value === "string" && (REASONS as readonly string[]).includes(value) ? value as TldrReason : null;
}

/** The engine's answer about a TL;DR, checked field by field; null when it cannot be used. */
export function cleanTldr(raw: unknown): TldrAnswer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const one = raw as Record<string, unknown>;
  if (!isNewsId(one.id) || !(STATES as readonly unknown[]).includes(one.state)) return null;
  if (one.from !== "held" && one.from !== "page") return null;
  const state = one.state as TldrAnswer["state"];
  const kind = one.kind === "ai" || one.kind === "extract" ? one.kind : null;
  const text = kind === null ? "" : plain(one.text, kind === "ai" ? AI_AT_MOST : EXTRACT_AT_MOST);
  if (state === "done" && kind !== null && text === "") return null;
  const since = typeof one.since === "number" && Number.isInteger(one.since) && one.since >= 0 && one.since <= 600
    ? one.since : null;
  return {
    id: one.id,
    state,
    step: state === "working" && (one.step === "reading" || one.step === "writing") ? one.step : null,
    since: state === "working" ? since : null,
    kind: state === "done" ? kind : null,
    from: one.from,
    text: state === "done" && text ? text : null,
    model: state === "done" && kind === "ai" ? plain(one.model, 60) || null : null,
    publisher: plain(one.publisher, 80),
    credit: plain(one.credit, 400),
    reason: reasonOf(one.reason),
  };
}

/** Settings' answer about the local AI, checked; null when it cannot be used. */
export function cleanTldrModels(raw: unknown): TldrModels | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const one = raw as Record<string, unknown>;
  if (one.ollama !== "running" && one.ollama !== "absent" && one.ollama !== "elsewhere") return null;
  const models: TldrModels["models"] = [];
  const seen = new Set<string>();
  for (const model of Array.isArray(one.models) ? one.models.slice(0, 200) : []) {
    if (typeof model !== "object" || model === null) continue;
    const name = (model as Record<string, unknown>).name;
    const bytes = (model as Record<string, unknown>).bytes;
    if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$/.test(name) || seen.has(name)) continue;
    seen.add(name);
    models.push({ name, bytes: typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0 });
  }
  const automatic = typeof one.automatic === "string" && seen.has(one.automatic) ? one.automatic : null;
  const sources = (Array.isArray(one.sources) ? one.sources.slice(0, 40) : [])
    .map((name) => plain(name, 80)).filter((name) => name !== "");
  return { ollama: one.ollama, automatic, models, sources };
}

/** The line under a TL;DR: who wrote it. */
export function tldrLabel(answer: Pick<TldrAnswer, "kind" | "model" | "publisher">, from: TldrFrom): string {
  if (answer.kind === "ai") {
    return answer.model ? `Summary written on this PC by ${answer.model} (local AI). It may contain mistakes.`
      : "Summary written on this PC by a local AI. It may contain mistakes.";
  }
  if (answer.kind === "extract") {
    return from === "held" ? `Opening lines of the notice below, from ${answer.publisher}.`
      : `Opening lines of the notice from ${answer.publisher}.`;
  }
  return "";
}

/** Why the local AI was not used, under an extract; "" when "Use a local AI" is off or there is no reason. */
export function tldrWhy(reason: TldrReason | null, aiOn: boolean): string {
  if (!aiOn || reason === null) return "";
  return WHY[reason] ?? "";
}

/** The words in place of a TL;DR that could not be made. */
export function tldrFailure(reason: TldrReason | null): string {
  return (reason !== null ? FAILURES[reason] : undefined) ?? FAILURES.failed!;
}

/** While a TL;DR is made: the words, and the quiet second line once writing has taken a while. */
export function tldrWorking(step: TldrAnswer["step"], since: number | null): [string, string] {
  return [step === "reading" ? READING : WRITING,
    step === "writing" && since !== null && since >= SLOW_AFTER_S ? SLOW : ""];
}

/** One model in Settings' list: its name and its size as Windows writes it. */
export function modelOption(name: string, bytes: number): string {
  return bytes > 0 ? `${name} (${windowsSize(bytes)})` : name;
}

/** The line under the model choice: how Ollama stands. */
export function modelStateWords(models: TldrModels): string {
  if (models.ollama === "elsewhere") return "Ollama is set to run on another computer, so it is not used.";
  if (models.ollama === "absent") return "Ollama is not running on this PC.";
  if (models.automatic) return `Ollama is running. Automatic uses ${models.automatic}.`;
  return "Ollama is running, but none of its models suits Automatic. Choose one here.";
}

/** "A", "A and B", "A, B and C". */
function joined(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Settings' sentence about which notices may get a TL;DR. */
export function sourcesWords(names: readonly string[]): string {
  return "When you open an official notice that has enough text, a short TL;DR can show above its Open button. "
    + `It can come from ${names.length ? joined(names) : "official sources"}. Press stories never get one.`;
}
