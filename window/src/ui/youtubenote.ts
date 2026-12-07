// The one-time note on YouTube's player (docs/ARCHITECTURE.md, "The note
// before the first stream"). YouTube's rules for an app that shows its
// player ask for a link to YouTube's Terms of Service, a word that using the
// player means agreeing to them, and a note on privacy that the user agrees
// to. The note shows in the player's place when Play is pressed for the first
// time: its "Play" agrees (saved as the setting youtube_note_ok) and plays,
// "Not now" plays nothing. Settings, Cameras shows it again.
//
// The player is never called "cookie-free": YouTube's privacy-enhanced mode
// is not a promise of no cookies inside an app.

import { bus } from "../bus";
import { saveSettingsNow } from "../net";
import { el } from "./kit";
import { setTip } from "./tooltip";

export const YOUTUBE_TERMS = "https://www.youtube.com/t/terms";
export const GOOGLE_PRIVACY = "https://policies.google.com/privacy";

/** The note's heading. */
export const NOTE_HEAD = "Before the first stream";

/**
 * A link that opens in the PC's own browser: the window hands every
 * target=_blank link there, as it does the panel's credit links.
 */
export function browserLink(words: string, address: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  setTip(link, new URL(address).host.replace(/^www\./, ""));
  return link;
}

/** The note's words, as paragraphs. Each call makes new ones. */
export function noteWords(): HTMLElement[] {
  const first = el("p", "", "The player is YouTube's own. YouTube sees which stream you watch, and may set cookies in "
    + "this app's window. This window forgets them when it closes.");
  const second = el("p");
  second.append("What Google does with this: ", browserLink("Google Privacy Policy", GOOGLE_PRIVACY),
    ". By playing a stream you agree to ", browserLink("YouTube's Terms of Service", YOUTUBE_TERMS), ".");
  return [first, second];
}

/** True once the user agreed to the note (saved in the engine's settings). */
export function noteAgreed(): boolean {
  return bus.latest("state")?.settings.youtube_note_ok === true;
}

/** Saves that the user agreed. Should that fail, the note only shows once more next time. */
export function agreeToNote(): void {
  if (noteAgreed()) return;
  saveSettingsNow({ youtube_note_ok: true }).catch((error: unknown) => {
    console.warn("could not save that the note on YouTube's player was agreed", error instanceof Error ? error.message : error);
  });
}
