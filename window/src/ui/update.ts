// Knowing about updates (docs/ARCHITECTURE.md, "Installing", "Knowing about
// updates"): the quiet line in the top strip, "Version 0.2.1 is available ·
// What's new · Later", and the Updates part of Settings > About (the switch,
// Check now, what the last check found). The rules and words are in
// updatelogic.ts.
//
// - The line never flashes, makes no sound and never takes the keyboard.
// - It takes room only from the line of news: `fit` measures the strip and
//   shows the widest form that fits (or waits for room).
// - The page never talks to GitHub: the engine asks; "What's new" asks the
//   engine to open the release's page in the PC's browser.
// - The one-button update is built later: until then there is no Update
//   button, in an installed copy or a developer copy.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { saveSettingsNow } from "../net";
import { SAID_FOR_MS } from "../settingslogic";
import {
  aboutResult, CHECK_ABOUT_WORDS, cleanUpdate, copyWords, lineForm, showsWhatsNew, updateLine,
} from "../updatelogic";
import type { LineForm } from "../updatelogic";
import { byId, watch } from "./kit";
import { setTip } from "./tooltip";

const NO_ENGINE = "Could not reach the engine. Nothing was changed.";

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function refusalWords(error: unknown): string {
  if (error instanceof EngineSaid) return error.sentence ?? `The engine refused this (${error.status}).`;
  return NO_ENGINE;
}

/** Called once by ui/index.ts. */
export function initUpdate(): void {
  // The top strip's line.
  const line = byId("update-line");
  const words = byId("update-words");
  const whatsNew = byId<HTMLButtonElement>("update-whatsnew");
  const later = byId<HTMLButtonElement>("update-later");
  const strip = byId("strip-top");
  const news = byId("news");
  const weather = byId("weather");
  const weatherWords = byId("weather-text");
  /** The line's sentence for screen readers, whatever its form (outside the strip). */
  const spoken = byId("update-said");
  // Settings > About.
  const copy = byId("settings-copy");
  const flip = byId<HTMLButtonElement>("settings-check-updates");
  const flipSaid = flip.parentElement!.querySelector<HTMLElement>(".setting-said")!;
  const checkNow = byId<HTMLButtonElement>("settings-update-check");
  const aboutWhatsNew = byId<HTMLButtonElement>("settings-update-whatsnew");
  const result = byId("settings-update-result");
  byId("settings-check-updates-note").textContent = CHECK_ABOUT_WORDS;

  /** A sentence of ours in the result line (a refusal, or a browser that did not open), until the next answer. */
  let said: { words: string; refused: boolean } | null = null;
  let asking = false;
  let flipWished: boolean | null = null;
  let saidTimer = 0;

  function sayBeside(words: string, refused = false, forMs = 0): void {
    clearTimeout(saidTimer);
    setText(flipSaid, words);
    flipSaid.classList.toggle("is-refused", refused);
    if (forMs > 0) saidTimer = window.setTimeout(() => { if (flipSaid.textContent === words) setText(flipSaid, ""); }, forMs);
  }

  /** Whether the line is on offer (a newer version, Later not said to it); it shows when it also fits. */
  let wanted = false;
  /** What the line said when it was last fitted: a new sentence is fitted again. */
  let fitted = "";
  /** A fit put off while the keyboard is on one of the line's buttons (hiding the line would drop it). */
  let fitLater = false;

  /**
   * Shows the line in the widest form that fits in the room the top strip has left, or hides it
   * when not even the smallest fits. "Fits": the strip does not overflow, and nothing in it but
   * the line of news is narrower than without the line (the name, the counters, the weather and
   * the clock keep their room). Measured, because that room depends on what the readouts say.
   */
  function fit(): void {
    if (!wanted) {
      line.hidden = true;
      strip.classList.remove("is-update-tight");
      return;
    }
    if (line.contains(document.activeElement)) {
      fitLater = true;
      return;
    }
    fitLater = false;
    // What must keep its room: every part of the strip but the line of news, and inside the
    // weather every part but its words (which may give way last, see lineForm).
    const kept = [...strip.children].flatMap((part) => (part === line || part === news ? []
      : part === weather ? [...weather.children].filter((inner) => inner !== weatherWords) : [part]));
    line.hidden = true;
    strip.classList.remove("is-update-tight");
    const widths = kept.map((part) => part.getBoundingClientRect().width);
    const wordsWidth = weatherWords.getBoundingClientRect().width;
    const over = strip.scrollWidth - strip.clientWidth;
    line.hidden = false;
    const fits = (form: LineForm, wordsMayGo: boolean): boolean => {
      line.dataset.form = form;
      strip.classList.toggle("is-update-tight", wordsMayGo);
      return strip.scrollWidth - strip.clientWidth <= Math.max(0, over) + 1
        && kept.every((part, at) => part.getBoundingClientRect().width >= widths[at]! - 0.5)
        && (wordsMayGo ? weather.scrollWidth <= weather.clientWidth + 1
          : weatherWords.getBoundingClientRect().width >= wordsWidth - 0.5);
    };
    // (lineForm tries the forms in order: the last one tried is the one that fitted, or none did.)
    const form = lineForm(fits);
    if (form === null) {
      line.hidden = true;
      strip.classList.remove("is-update-tight");
    } else if (line.dataset.form !== form) {
      line.dataset.form = form;
    }
  }

  let fitting = 0;
  function fitSoon(): void {
    if (wanted && fitting === 0) fitting = requestAnimationFrame(() => { fitting = 0; fit(); });
  }
  // The room changes with the window and with what the readouts say (counts, the weather, the line of news).
  const watcher = new ResizeObserver(fitSoon);
  watcher.observe(strip);
  for (const part of strip.children) if (part !== line) watcher.observe(part);
  line.addEventListener("focusout", () => { if (fitLater) window.setTimeout(fitSoon, 0); });

  function render(): void {
    const update = bus.latest("update");
    const shown = updateLine(update);
    setText(spoken, shown?.words ?? "");
    if (shown) {
      setText(words, shown.words);
      if (words.dataset.tip !== shown.tip) setTip(words, shown.tip);
      later.dataset.version = shown.version;
      setText(whatsNew.querySelector<HTMLElement>(".update-short")!, shown.short);
      const whatsNewTip = `${shown.words}. Opens its page on GitHub in your browser.`;
      if (whatsNew.dataset.tip !== whatsNewTip) setTip(whatsNew, whatsNewTip);
    }
    wanted = shown !== null;
    const sentence = shown ? `${shown.words}|${shown.short}` : "";
    if (sentence !== fitted || !wanted) {
      fitted = sentence;
      fit();
    }
    // About.
    setText(copy, copyWords(update));
    const on = flipWished ?? (bus.latest("state")?.settings.check_updates !== false);
    if (flip.getAttribute("aria-checked") !== String(on)) flip.setAttribute("aria-checked", String(on));
    setText(flip.querySelector<HTMLElement>(".switch-word")!, on ? "On" : "Off");
    flip.disabled = flipWished !== null;
    checkNow.disabled = asking || update?.check === "checking";
    aboutWhatsNew.hidden = !showsWhatsNew(update);
    setText(result, said?.words ?? aboutResult(update, new Date()));
    result.classList.toggle("is-refused", said?.refused === true);
  }

  function openReleasePage(): void {
    api.openLink("release").then(
      () => {
        const opened = { words: "Opened in your browser.", refused: false };
        said = opened;
        render();
        window.setTimeout(() => { if (said === opened) { said = null; render(); } }, SAID_FOR_MS * 2);
      },
      (error) => { said = { words: refusalWords(error), refused: true }; render(); },
    );
  }

  whatsNew.addEventListener("click", openReleasePage);
  aboutWhatsNew.addEventListener("click", openReleasePage);

  later.addEventListener("click", () => {
    const version = later.dataset.version;
    if (!version) return;
    // Hidden at once; the engine's answer is the truth (it remembers "Later" between starts).
    line.hidden = true;
    api.dismissUpdate(version).then(
      (answer) => {
        const update = cleanUpdate(answer);
        if (update) bus.emit("update", update);
      },
      (error) => {
        console.warn("could not put the update off", error);
        // Back as it was (fitted again: the room may have changed meanwhile).
        line.hidden = false;
        fitSoon();
        render();
      },
    );
  });

  checkNow.addEventListener("click", () => {
    if (asking) return;
    asking = true;
    said = null;
    render();
    api.checkUpdate().then(
      (answer) => {
        const update = cleanUpdate(answer);
        if (update) bus.emit("update", update);
      },
      (error) => { said = { words: refusalWords(error), refused: true }; },
    ).finally(() => {
      asking = false;
      render();
    });
  });

  flip.addEventListener("click", () => {
    if (flipWished !== null) return;
    const on = bus.latest("state")?.settings.check_updates !== false;
    flipWished = !on;
    render();
    sayBeside("Saving");
    saveSettingsNow({ check_updates: !on }).then(
      () => sayBeside("Saved", false, SAID_FOR_MS),
      (error) => sayBeside(refusalWords(error), true),
    ).finally(() => {
      flipWished = null;
      render();
    });
  });

  watch("update", () => {
    // A new answer of the engine replaces a sentence of ours.
    said = null;
    render();
  });
  watch("state", render);
  // "today at 16:40" becomes "yesterday at 16:40" without anything else changing.
  window.setInterval(render, 60_000);
  render();
}
