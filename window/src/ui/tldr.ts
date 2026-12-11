// The TL;DR block of a news item's view (docs/ARCHITECTURE.md, "TL;DR in a news item"): only for an item the
// engine says may have one (its `tldr` field), started when the item is opened, asked about every 0.7 seconds
// while it is made, cancelled when the item's view closes.
//
// - Every word is put in as plain text (textContent), the AI's answer included: never as markup.
// - Nothing under the pointer moves: the block keeps the room it took and never shrinks while the same item is
//   on show, and an answer that would change its height (hiding it included) waits while the pointer, in the
//   item at or below the block's top edge, rests on or next to a control (Open, Show on map, a link...) or on the spot
//   a control below the block would be moved to; it goes in as soon as the pointer leaves such a place. Over
//   plain text it goes in at once (a reader resting the mouse on the notice never waits for it).
// - It has no controls of its own: the keyboard goes past it. Its heading names it; one live region (polite)
//   says the working words once and the result once. No aria-busy anywhere in it (that would silence them).
//
// Nothing of a TL;DR is kept by the page beyond what is on show.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import type { TldrAnswer, TldrFrom } from "../protocol";
import {
  cleanTldr, GONE_WORDS, NO_ANSWER_WORDS, POLL_FOR_MS, POLL_MS, TLDR_HEAD, tldrFailure, tldrLabel, tldrWhy,
  tldrWorking,
} from "../tldrlogic";
import { byId } from "./kit";

/** What the block shows. */
interface Look {
  hidden: boolean; working: boolean; text: string; quiet: boolean;
  label: string; why: string; wait: string; credit: string;
}

interface Parts {
  section: HTMLElement; head: HTMLElement; text: HTMLElement; label: HTMLElement; why: HTMLElement; wait: HTMLElement; credit: HTMLElement;
}

/** What a pointer may click by mistake if it moves under it. */
const CONTROLS = "a[href], button, select, input, textarea, summary, [role='button'], [role='link']";
/** How near a control (in pixels) the pointer still counts as on it. */
const NEAR = 12;

const HIDDEN: Look = { hidden: true, working: false, text: "", quiet: false, label: "", why: "", wait: "", credit: "" };

export interface TldrBlock {
  /** Starts (or keeps) the TL;DR of this item. `itemCredit` gives the item's own credit line, read when needed. */
  show(id: string, from: TldrFrom, itemCredit: () => string): void;
  /** The item's view is no longer in front: the wait is cancelled and the block hidden and emptied. */
  stop(): void;
  /** The item whose TL;DR is on show or being made, or null. */
  showing(): string | null;
}

function partsOf(root: HTMLElement): Parts {
  const find = (id: string): HTMLElement => (root.id === id ? root : root.querySelector<HTMLElement>(`#${id}`))!;
  return {
    section: root, head: find("newsitem-tldr-head"), text: find("newsitem-tldr-text"), label: find("newsitem-tldr-label"),
    why: find("newsitem-tldr-why"), wait: find("newsitem-tldr-wait"), credit: find("newsitem-tldr-credit"),
  };
}

function setText(node: HTMLElement, words: string): void {
  if (node.textContent !== words) node.textContent = words;
}

function paint(parts: Parts, look: Look): void {
  if (parts.section.hidden !== look.hidden) parts.section.hidden = look.hidden;
  // A hidden block holds no words at all (not even its heading): the item view says only what is on show.
  setText(parts.head, look.hidden ? "" : TLDR_HEAD);
  parts.section.classList.toggle("is-working", look.working);
  setText(parts.text, look.text);
  parts.text.classList.toggle("is-quiet", look.quiet);
  for (const [node, words] of [[parts.label, look.label], [parts.why, look.why], [parts.wait, look.wait],
    [parts.credit, look.credit]] as const) {
    setText(node, words);
    if (node.hidden !== (words === "")) node.hidden = words === "";
  }
}

export function initTldr(body: HTMLElement): TldrBlock {
  const section = byId("newsitem-tldr");
  const real = partsOf(section);

  let itemId: string | null = null;
  let from: TldrFrom = "held";
  let creditOf: () => string = () => "";
  /** The last state the engine said; null when nothing is on show. */
  let lastState: TldrAnswer["state"] | null = null;
  /** Goes up whenever the block starts again or stops: late answers are dropped. */
  let turn = 0;
  let timer = 0;
  let asking: AbortController | null = null;
  let began = 0;
  let startedAgain = false;
  /** An answer kept back while the pointer rests on a control at or below the block, and how much it would
   *  change the block's height. */
  let pending: Look | null = null;
  let pendingChange = 0;
  let pointer: { x: number; y: number } | null = null;

  /** Is a control of the item (outside the block) at this point of the page, or within NEAR pixels of it (the
   *  gap a pointer crosses between two buttons counts)? By its box, so that a strip drawn over the panel's
   *  edge does not hide it. */
  function controlAt(x: number, y: number): boolean {
    for (const control of body.querySelectorAll<HTMLElement>(CONTROLS)) {
      if (section.contains(control)) continue;
      for (const box of control.getClientRects()) {
        if (x >= box.left - NEAR && x <= box.right + NEAR && y >= box.top - NEAR && y <= box.bottom + NEAR) return true;
      }
    }
    return false;
  }

  /** Would a height change of `change` pixels move a control away from under the pointer, or bring one under
   *  it? Only for a pointer in the item's body at or below the block's top edge. */
  function inHoldZone(change: number): boolean {
    if (pointer === null || section.hidden) return false;
    const area = body.getBoundingClientRect();
    if (pointer.x < area.left || pointer.x > area.right || pointer.y < area.top || pointer.y > area.bottom) return false;
    const block = section.getBoundingClientRect();
    if (pointer.y < block.top) return false;
    if (controlAt(pointer.x, pointer.y)) return true;
    // What is now `change` pixels above (growing) or below (shrinking) the pointer comes under it; only what
    // lies below the block moves.
    const from = pointer.y - change;
    return from >= block.bottom && from <= area.bottom && controlAt(pointer.x, from);
  }

  /** The block's height with this look: measured in an unseen copy at the same width. */
  function heightWith(look: Look): number {
    if (look.hidden) return 0;
    const copy = section.cloneNode(true) as HTMLElement;
    const parts = partsOf(copy);
    for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("[id]")]) node.removeAttribute("id");
    copy.setAttribute("aria-hidden", "true");
    copy.removeAttribute("aria-labelledby");
    copy.hidden = false;
    Object.assign(copy.style, {
      position: "absolute", visibility: "hidden", left: "-10000px", top: "0",
      width: `${section.getBoundingClientRect().width}px`,
    });
    paint(parts, look);
    section.parentElement!.append(copy);
    const height = copy.offsetHeight;
    copy.remove();
    return height;
  }

  function apply(look: Look): void {
    pending = null;
    const now = section.hidden ? 0 : section.offsetHeight;
    const change = heightWith(look) - now;
    if (change !== 0 && inHoldZone(change)) {
      pending = look;
      pendingChange = change;
      return;
    }
    paint(real, look);
    // Never shrinks while the same item is on show (hiding is the one exception).
    section.style.minHeight = look.hidden ? "" : `${section.offsetHeight}px`;
  }

  function release(): void {
    if (pending !== null && !inHoldZone(pendingChange)) apply(pending);
  }

  // The pointer is followed on the whole page: a click on the list's row (outside the item) counts as where
  // it rests when the item opens under it.
  document.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    release();
  }, { passive: true });
  body.addEventListener("pointerleave", () => {
    pointer = null;
    release();
  });
  // "TL;DR in news items" switched off: what is on show goes at once (the engine has forgotten it already).
  bus.on("state", (state) => {
    if (state.settings?.tldr_on === false && itemId !== null) stop();
  });

  const aiOn = (): boolean => bus.latest("state")?.settings.tldr_ai !== false;

  function workingLook(step: TldrAnswer["step"], since: number | null): Look {
    const [words, wait] = tldrWorking(step, since);
    return { ...HIDDEN, hidden: false, working: true, text: words, wait };
  }

  function failureLook(words: string): Look {
    return { ...HIDDEN, hidden: false, text: words, quiet: true };
  }

  function doneLook(answer: TldrAnswer): Look {
    const credit = answer.credit && !creditOf().includes(answer.credit) ? answer.credit : "";
    return {
      ...HIDDEN, hidden: false, text: answer.text ?? "", label: tldrLabel(answer, answer.from),
      why: answer.kind === "extract" ? tldrWhy(answer.reason, aiOn()) : "", credit,
    };
  }

  function giveUp(words: string | null): void {
    lastState = "failed";
    clearTimeout(timer);
    apply(words === null ? HIDDEN : failureLook(words));
  }

  function take(mine: number, raw: unknown): void {
    if (mine !== turn || itemId === null) return;
    const answer = cleanTldr(raw);
    if (answer === null || answer.id !== itemId) {
      giveUp(NO_ANSWER_WORDS);
      return;
    }
    if (answer.state === "none") {
      // The engine holds nothing for it any more (its cache let it go): asked to start once more.
      if (startedAgain) {
        giveUp(NO_ANSWER_WORDS);
        return;
      }
      startedAgain = true;
      lastState = "working";
      api.startTldr(itemId).then((next) => take(mine, next), (error) => refused(mine, error));
      return;
    }
    lastState = answer.state;
    if (answer.state === "working") {
      apply(workingLook(answer.step, answer.since));
      later(mine);
    } else if (answer.state === "failed") {
      apply(failureLook(tldrFailure(answer.reason)));
    } else {
      // Done. Nothing to add (a short notice shown just below, and no AI): the block goes.
      apply(answer.kind === null ? HIDDEN : doneLook(answer));
    }
  }

  function later(mine: number): void {
    clearTimeout(timer);
    if (performance.now() - began > POLL_FOR_MS) {
      const id = itemId;
      if (id !== null) api.cancelTldr(id).catch(() => undefined);
      giveUp(NO_ANSWER_WORDS);
      return;
    }
    timer = window.setTimeout(() => {
      if (mine !== turn || itemId === null) return;
      asking = new AbortController();
      api.getTldr(itemId, asking.signal).then((raw) => take(mine, raw), (error) => refused(mine, error));
    }, POLL_MS);
  }

  function refused(mine: number, error: unknown): void {
    if (mine !== turn) return;
    if (error instanceof DOMException && error.name === "AbortError") return;
    const status = error instanceof EngineSaid ? error.status : 0;
    // 409: no TL;DR for this item now (switched off, or the item changed): the block goes.
    giveUp(status === 409 ? null : status === 404 ? GONE_WORDS : NO_ANSWER_WORDS);
  }

  function stop(): void {
    const id = itemId;
    const working = lastState === "working";
    turn++;
    clearTimeout(timer);
    asking?.abort();
    asking = null;
    itemId = null;
    lastState = null;
    pending = null;
    startedAgain = false;
    if (id !== null && working) api.cancelTldr(id).catch(() => undefined);
    paint(real, HIDDEN);
    section.style.minHeight = "";
  }

  function show(id: string, mode: TldrFrom, itemCredit: () => string): void {
    if (itemId === id && lastState !== null) return;
    stop();
    itemId = id;
    from = mode;
    creditOf = itemCredit;
    began = performance.now();
    lastState = "working";
    const mine = turn;
    // At once: the room it needs while working is taken now, so the answer moves nothing below it.
    paint(real, workingLook(from === "page" ? "reading" : "writing", 0));
    section.style.minHeight = `${section.offsetHeight}px`;
    api.startTldr(id).then((raw) => take(mine, raw), (error) => refused(mine, error));
  }

  return { show, stop, showing: () => itemId };
}
