// Knowing about updates and the one-button update (docs/ARCHITECTURE.md,
// "Installing", "Knowing about updates", "The one-button update"): the quiet
// line in the top strip, "Version 0.2.1 is available · What's new · Update ·
// Later", its progress while the update runs and its notes after it, and the
// Updates part of Settings > About (the switch, Check now, Update, what the
// last check found). The rules and words are in updatelogic.ts.
//
// - The line never flashes, makes no sound and never takes the keyboard.
// - It takes room only from the line of news: `fit` measures the strip and
//   shows the widest form that fits (or waits for room).
// - The page never talks to GitHub: the engine asks and downloads. "What's
//   new" opens the What's new panel (ui/whatsnew.ts): after an update, what
//   changed; on an offer, what the new version brings (its release's notes,
//   plain text). An offer with no notes, or "Download it by hand", asks the
//   engine to open the release's page in the PC's browser.
// - Update shows only in an installed copy (the engine says `can_update`); a
//   developer copy never replaces itself.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { saveSettingsNow } from "../net";
import { SAID_FOR_MS } from "../settingslogic";
import {
  aboutResult, CHECK_ABOUT_WORDS, cleanUpdate, copyWords, lineForm, offered, showsInstall, showsWhatsNew, updateLine,
} from "../updatelogic";
import type { LineForm, UpdateLine } from "../updatelogic";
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

const CLOSED_KEY = "maats-update-notes-closed";

/** The notes closed in this window before a reload; none when the browser keeps nothing. */
function readClosed(): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(CLOSED_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((key): key is string => typeof key === "string").slice(-50) : [];
  } catch {
    return [];
  }
}

function keepClosed(closed: ReadonlySet<string>): void {
  try {
    sessionStorage.setItem(CLOSED_KEY, JSON.stringify([...closed].slice(-50)));
  } catch {
    // Not kept: the note shows again after a reload, nothing worse.
  }
}

/** Called once by ui/index.ts. */
export function initUpdate(): void {
  // The top strip's line.
  const line = byId("update-line");
  const words = byId("update-words");
  const brief = byId("update-brief");
  const bar = byId("update-bar");
  const barFill = byId("update-bar-fill");
  const whatsNew = byId<HTMLButtonElement>("update-whatsnew");
  const whatsNewLong = whatsNew.querySelector<HTMLElement>(".update-long")!;
  const install = byId<HTMLButtonElement>("update-install");
  const later = byId<HTMLButtonElement>("update-later");
  const laterLong = later.querySelector<HTMLElement>(".update-long")!;
  const close = byId<HTMLButtonElement>("update-close");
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
  const aboutWhatsNewIcon = aboutWhatsNew.querySelector<SVGElement>(".icon")!;
  const aboutInstall = byId<HTMLButtonElement>("settings-update-install");
  const result = byId("settings-update-result");
  byId("settings-check-updates-note").textContent = CHECK_ABOUT_WORDS;

  /** A sentence of ours in the result line (a refusal, or a browser that did not open), until the next answer. */
  let said: { words: string; refused: boolean } | null = null;
  let asking = false;
  let flipWished: boolean | null = null;
  let saidTimer = 0;
  /**
   * The notes closed with the cross in this window (UpdateLine.key). Kept for a reload of the window
   * (sessionStorage: this window only, gone when the app closes; the engine keeps the last update's
   * note until then), so that a note closed once stays closed.
   */
  const closed = new Set<string>(readClosed());
  /** The version whose Update the engine answered with the question about a running download ("Update now"). */
  let askingFor: string | null = null;
  /** An Update on its way to the engine. */
  let installing = false;
  /** The line on show (null: none), for what its What's new does. */
  let lineShown: UpdateLine | null = null;

  function sayBeside(words: string, refused = false, forMs = 0): void {
    clearTimeout(saidTimer);
    setText(flipSaid, words);
    flipSaid.classList.toggle("is-refused", refused);
    if (forMs > 0) saidTimer = window.setTimeout(() => { if (flipSaid.textContent === words) setText(flipSaid, ""); }, forMs);
  }

  /** Whether the line is on offer (a newer version, Later not said to it; or the update or a note); it shows when it also fits. */
  let wanted = false;
  /** The line's shape when it was last fitted (the sentence with its digits as 0, the buttons): a new shape is fitted again. */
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

  function showButton(button: HTMLButtonElement, label: HTMLElement, words: string | null): void {
    button.hidden = words === null;
    if (words !== null) setText(label, words);
  }

  function render(): void {
    const update = bus.latest("update");
    const shown = updateLine(update, closed, askingFor);
    lineShown = shown;
    setText(spoken, shown?.words ?? "");
    if (shown) {
      line.dataset.kind = shown.kind;
      setText(words, shown.words);
      if (words.dataset.tip !== shown.tip) setTip(words, shown.tip);
      setText(brief, shown.brief);
      bar.hidden = shown.share === null;
      if (shown.share !== null) {
        barFill.style.width = `${Math.round(shown.share * 100)}%`;
        bar.setAttribute("aria-hidden", "true");
      }
      showButton(whatsNew, whatsNewLong, shown.whatsNew);
      setText(whatsNew.querySelector<HTMLElement>(".update-short")!, shown.whatsNewShort);
      const whatsNewTip = whatsNewOpens(shown) === "since" ? `What changed in ${shown.version}`
        : whatsNewOpens(shown) === "coming" ? `What ${shown.version} brings`
          : shown.whatsNew === "What's new" ? `Version ${shown.version}: opens its page on GitHub in your browser.`
            : `Opens the page of ${shown.version} on GitHub, with the zip to download.`;
      if (whatsNew.dataset.tip !== whatsNewTip) setTip(whatsNew, whatsNewTip);
      showButton(install, install, shown.install);
      install.disabled = installing;
      later.dataset.version = shown.version;
      showButton(later, laterLong, shown.later);
      close.hidden = !shown.close;
      close.dataset.key = shown.key;
    }
    wanted = shown !== null;
    const shape = shown ? [shown.kind, shown.words.replace(/\d/g, "0"), shown.brief.replace(/\d/g, "0"), shown.whatsNew,
      shown.whatsNewShort, shown.install, shown.later, shown.close, shown.share !== null].join("|") : "";
    if (shape !== fitted || !wanted) {
      fitted = shape;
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
    // With the offered version's notes it opens What's new in the window; without, its page in the browser.
    const notes = update?.latest?.notes != null;
    aboutWhatsNewIcon.style.display = notes ? "none" : "";
    const aboutTip = notes ? `What ${offered(update) ?? ""} brings` : "Opens the new version's page on GitHub in your browser";
    if (aboutWhatsNew.dataset.tip !== aboutTip) setTip(aboutWhatsNew, aboutTip);
    aboutInstall.hidden = !showsInstall(update);
    setText(aboutInstall, askingFor !== null && askingFor === offered(update) ? "Update now" : "Update");
    aboutInstall.disabled = installing;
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

  /**
   * Update (or "Update now" after the question): the engine starts the job and the line becomes
   * its progress. A download running: the engine asks first (428), and the line asks the same.
   */
  function startUpdate(): void {
    const update = bus.latest("update");
    const version = offered(update);
    if (installing || version === null) return;
    const stopDownloads = askingFor === version;
    installing = true;
    said = null;
    render();
    api.installUpdate(version, stopDownloads).then(
      () => {
        askingFor = null;
        // The job's progress arrives in the next UPDATE; until then, nothing more is said here.
      },
      (error) => {
        if (error instanceof EngineSaid && error.status === 428) {
          // The same question in About, where the button now says "Update now".
          askingFor = version;
          said = { words: refusalWords(error), refused: false };
        } else {
          askingFor = null;
          said = { words: refusalWords(error), refused: true };
        }
      },
    ).finally(() => {
      installing = false;
      render();
    });
  }

  /**
   * What the line's What's new opens: "since" after an update (what changed); "coming" for a version on offer
   * whose release has notes (what it brings); "page" for its page on GitHub (no notes, or the zip by hand).
   */
  function whatsNewOpens(shown: UpdateLine | null): "since" | "coming" | "page" {
    if (shown?.kind === "updated") return "since";
    const update = bus.latest("update");
    if (shown?.whatsNew === "What's new" && offered(update) === shown.version && update?.latest?.notes) return "coming";
    return "page";
  }

  whatsNew.addEventListener("click", (event) => {
    const opens = whatsNewOpens(lineShown);
    if (opens === "page") openReleasePage();
    else bus.emit("whatsnew:open", { mode: opens, byKeyboard: event.detail === 0, from: whatsNew });
  });
  aboutWhatsNew.addEventListener("click", (event) => {
    if (bus.latest("update")?.latest?.notes) {
      bus.emit("whatsnew:open", { mode: "coming", byKeyboard: event.detail === 0, from: aboutWhatsNew });
    } else {
      openReleasePage();
    }
  });
  // Update pressed in What's new: as this line's own Update, for the version it showed.
  bus.on("update:install", ({ version }) => {
    if (offered(bus.latest("update")) === version) startUpdate();
  });
  // What changed since the update was shown (by itself, or from the line): the "Updated to" note has done its work.
  bus.on("whatsnew:closed", ({ mode }) => {
    const after = bus.latest("update")?.after_update;
    if (mode !== "since" || !after || closed.has(`updated:${after}`)) return;
    closed.add(`updated:${after}`);
    keepClosed(closed);
    render();
  });
  install.addEventListener("click", startUpdate);
  aboutInstall.addEventListener("click", startUpdate);

  close.addEventListener("click", () => {
    const key = close.dataset.key;
    if (!key) return;
    closed.add(key);
    keepClosed(closed);
    render();
  });

  later.addEventListener("click", () => {
    const version = later.dataset.version;
    if (!version) return;
    if (askingFor !== null) {
      // "Not now": the question goes, and the line offers the version again.
      askingFor = null;
      render();
      return;
    }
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
