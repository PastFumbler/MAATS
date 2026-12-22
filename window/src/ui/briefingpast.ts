// "Past briefings" in the World briefing's block (docs/ARCHITECTURE.md, "World briefing (part 2)"): a button that
// folds out the list of the briefings kept on this PC (up to 30 days), each opened read only in the block by
// ui/briefing.ts. It asks the engine only when the list is opened, never on a timer. Plain text only.

import { api } from "../api";
import { cleanDays, PAST_HIDE_WORDS, PAST_NONE_WORDS, PAST_WORDS, pastRowWords } from "../briefinglogic";
import { el } from "./kit";

export interface BriefingPast {
  /** Fold the list away. */
  close(): void;
  /** Ask again for the list, when it is open. */
  refresh(): Promise<void>;
}

export function initBriefingPast(button: HTMLButtonElement, box: HTMLElement, open: (day: string) => void,
  today: () => string, failed: () => void): BriefingPast {
  let showing = false;
  /** Goes up whenever the list is folded or asked again: a late answer is then dropped. */
  let turn = 0;
  button.setAttribute("aria-expanded", "false");
  box.hidden = true;

  function close(): void {
    showing = false;
    turn++;
    box.hidden = true;
    box.replaceChildren();
    button.setAttribute("aria-expanded", "false");
    button.textContent = PAST_WORDS;
  }

  async function refresh(): Promise<void> {
    if (!showing) return;
    const mine = ++turn;
    let answer: unknown;
    try {
      answer = await api.getBriefingDays();
    } catch (error) {
      if (mine !== turn) return;
      console.warn("could not read the past briefings", error);
      close();
      failed();
      return;
    }
    if (mine !== turn) return;
    const raw = answer && typeof answer === "object" ? (answer as { days?: unknown }).days : null;
    const days = cleanDays(raw).filter((day) => day.day !== today());
    if (days.length === 0) {
      box.replaceChildren(el("p", "news-briefing-small", PAST_NONE_WORDS));
      return;
    }
    const list = el("ul", "news-briefing-days");
    for (const day of days) {
      const item = el("li");
      const row = el("button", "news-briefing-day", pastRowWords(day));
      row.type = "button";
      row.dataset.day = day.day;
      row.addEventListener("click", () => open(day.day));
      item.append(row);
      list.append(item);
    }
    box.replaceChildren(list);
  }

  button.addEventListener("click", () => {
    if (showing) {
      close();
      return;
    }
    showing = true;
    box.hidden = false;
    button.setAttribute("aria-expanded", "true");
    button.textContent = PAST_HIDE_WORDS;
    void refresh();
  });

  return { close, refresh };
}
