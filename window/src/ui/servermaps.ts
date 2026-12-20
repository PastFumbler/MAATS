// "Maps from your server" in the window (docs/ARCHITECTURE.md, "Maps from your
// server"): ONE block, #server-maps, in the Map library (Settings, Data), built
// here whole so that it can move as one piece. It says how the user's own MAATS
// server stands, each of its maps and whether it is drawn (a map on this PC as
// sharp wins), the switch "Use maps from the server" (map_server_on), the map
// cache's size (1 GB or 2 GB) and "Empty map cache", the Basic tip when no
// street map is on this PC (nothing downloads by itself), and "Fetch fonts and
// symbols" when the street map from the server cannot be drawn without them.
// The map pass itself is a key: Your keys, Server maps (ui/settings.ts).
//
// The engine never tells the page the server's address or its key; every word
// is put in as plain text. The words and checks are in serverlogic.ts.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { cleanMapJobAnswer, failedWords } from "../maplibrarylogic";
import { saveSettingsNow } from "../net";
import type { ServerInfo } from "../protocol";
import {
  ASSETS_BUTTON_WORDS, ASSETS_ID, ASSETS_WORDS, assetsTipShown, BASIC_BUTTON_WORDS, BASIC_ID, BASIC_WORDS,
  basicTipShown, CACHE_NOTE_WORDS, cacheWords, choiceMb, choiceWords, cleanServerInfo, EMPTY_CACHE_WORDS, mapWords,
  NO_ENGINE_WORDS, SERVER_HEAD_WORDS, serverKey, stateWords, SWITCH_WORDS, TO_KEYS_WORDS,
} from "../serverlogic";
import { SAID_FOR_MS } from "../settingslogic";
import { byId, el } from "./kit";

/** What the Settings panel tells the block, as it tells the Map library. */
export interface ServerMaps {
  /** The Data tab came to the front (or the panel opened on it). */
  shown(): void;
  /** The Data tab is no longer in front, or the panel closed. */
  left(): void;
  /** The state changed (every status message): the block follows the server's light and the packs. */
  stateChanged(): void;
}

export interface ServerMapsOptions {
  /** Whether the block is on show (the Data tab in front of an open panel). */
  isFront(): boolean;
  /** Your keys, Server maps: where the map pass is pasted. */
  openKeys(byKeyboard: boolean): void;
  /** The Map library's own Download of a map (the same row, bar and questions); the refusal's words, or null. */
  download(id: string): Promise<string | null>;
  /** A job was started here (the fonts and symbols): the Map library follows it, as its own. */
  jobStarted(): void;
}

function refusalWords(error: unknown): string {
  if (error instanceof EngineSaid) return error.sentence ?? `The engine refused this (${error.status}).`;
  return NO_ENGINE_WORDS;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function button(className: string, words: string): HTMLButtonElement {
  const made = el("button", `settings-button ${className}`, words);
  made.type = "button";
  return made;
}

export function initServerMaps(options: ServerMapsOptions): ServerMaps {
  const root = byId("server-maps");
  const head = el("h4", "", SERVER_HEAD_WORDS);
  head.id = "server-maps-head";
  root.setAttribute("aria-labelledby", head.id);
  const stateLine = el("p", "server-maps-state");
  stateLine.setAttribute("role", "status");
  const toKeys = el("button", "link-button server-maps-keys", TO_KEYS_WORDS);
  toKeys.type = "button";
  const list = el("ul", "server-maps-list");
  // Decision D9: Basic, by the user's own press.
  const basic = el("div", "server-maps-tip server-maps-basic");
  const basicButton = button("server-maps-basic-get", BASIC_BUTTON_WORDS);
  basic.append(el("p", "", BASIC_WORDS), basicButton);
  // The fonts and symbols, by the user's own press.
  const assets = el("div", "server-maps-tip server-maps-assets");
  const assetsWords = el("p", "", ASSETS_WORDS);
  const assetsButton = button("server-maps-assets-get", ASSETS_BUTTON_WORDS);
  assets.append(assetsWords, assetsButton);
  // The switch, as Settings' other switches.
  const row = el("div", "setting-row server-maps-switch-row");
  const switchName = el("span", "setting-name", SWITCH_WORDS);
  switchName.id = "server-maps-switch-label";
  const onSwitch = el("button", "setting-switch server-maps-switch");
  onSwitch.type = "button";
  onSwitch.setAttribute("role", "switch");
  onSwitch.setAttribute("aria-labelledby", switchName.id);
  const switchWord = el("span", "switch-word", "On");
  onSwitch.append(el("span", "switch-track"), switchWord);
  onSwitch.querySelector(".switch-track")?.setAttribute("aria-hidden", "true");
  row.append(switchName, onSwitch);
  // The map cache: its size, the two sizes to choose from, and Empty.
  const cache = el("div", "server-maps-cache");
  const cacheLine = el("p", "server-maps-cache-line");
  const choices = el("div", "server-maps-choices");
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-label", "Map cache size");
  const empty = button("server-maps-empty", EMPTY_CACHE_WORDS);
  const cacheButtons = el("div", "server-maps-cache-buttons");
  cacheButtons.append(choices, empty);
  cache.append(cacheLine, cacheButtons, el("p", "settings-note", CACHE_NOTE_WORDS));
  const said = el("p", "setting-said server-maps-said");
  said.setAttribute("role", "status");
  root.replaceChildren(head, stateLine, toKeys, list, basic, assets, row, cache, said);

  let info: ServerInfo | null = null;
  let asked = 0;
  let busy = false;
  let seen = "";
  let saidTimer = 0;
  let assetsRunning = false;

  function say(words: string, refused = false, forMs = 0): void {
    clearTimeout(saidTimer);
    setText(said, words);
    said.classList.toggle("is-refused", refused);
    if (forMs > 0) saidTimer = window.setTimeout(() => { if (said.textContent === words) setText(said, ""); }, forMs);
  }

  function render(): void {
    root.hidden = info === null;
    if (!info) return;
    const packs = bus.latest("state")?.packs;
    root.dataset.state = info.set ? info.state : "none";
    setText(stateLine, stateWords(info));
    toKeys.hidden = info.set;
    const lines = info.set ? info.maps.map((map) => {
      const item = el("li", "", mapWords(map, info!, packs));
      item.dataset.map = map.id;
      item.dataset.used = String(map.used);
      return item;
    }) : [];
    const shownLines = JSON.stringify(lines.map((line) => [line.dataset.map, line.textContent]));
    if (list.dataset.shown !== shownLines) {
      list.dataset.shown = shownLines;
      list.replaceChildren(...lines);
    }
    list.hidden = lines.length === 0;
    basic.hidden = !basicTipShown(info, packs);
    assets.hidden = !assetsTipShown(info);
    assetsButton.disabled = busy || assetsRunning;
    setText(assetsWords, assetsRunning ? "Fetching the fonts and symbols…" : info.assets_said || ASSETS_WORDS);
    basicButton.disabled = busy;
    row.hidden = !info.set;
    onSwitch.setAttribute("aria-checked", String(info.on));
    setText(switchWord, info.on ? "On" : "Off");
    onSwitch.disabled = busy;
    // The cache: while a pass is set, or while it still holds pictures of one removed.
    cache.hidden = !info.set && info.cache.bytes === 0;
    setText(cacheLine, cacheWords(info.cache));
    const most = info.cache.most;
    const wanted = info.cache.choices.map(String).join();
    if (choices.dataset.shown !== wanted) {
      choices.dataset.shown = wanted;
      choices.replaceChildren(...info.cache.choices.map((bytes) => {
        const one = el("button", "server-maps-choice", choiceWords(bytes));
        one.type = "button";
        one.setAttribute("role", "radio");
        one.dataset.bytes = String(bytes);
        return one;
      }));
    }
    for (const one of choices.querySelectorAll<HTMLButtonElement>("button")) {
      const chosen = Number(one.dataset.bytes) === most;
      one.setAttribute("aria-checked", String(chosen));
      one.tabIndex = chosen ? 0 : -1;
      one.disabled = busy;
    }
    empty.disabled = busy || (info.cache.bytes === 0 && info.cache.tiles === 0);
  }

  async function load(): Promise<void> {
    const mine = ++asked;
    try {
      const fresh = cleanServerInfo(await api.getServer());
      if (mine !== asked) return;
      if (fresh) info = fresh;
    } catch {
      // An engine without server maps (or one that cannot say): the block stays as it was, or hidden.
      if (mine !== asked) return;
    }
    render();
  }

  /** One change: the controls rest until the engine has answered, then the block is asked for again. */
  async function act(work: () => Promise<string>): Promise<void> {
    if (busy) return;
    // The controls rest while busy, the focused one too: the keyboard is given back to it (or, once it rests for
    // good, as Empty map cache does when the cache is empty, to the chosen cache size) when the engine answers.
    const focused = document.activeElement instanceof HTMLButtonElement && root.contains(document.activeElement)
      ? document.activeElement : null;
    busy = true;
    render();
    try {
      say(await work(), false, SAID_FOR_MS * 2);
    } catch (error) {
      say(refusalWords(error), true);
    } finally {
      busy = false;
      await load();
      if (focused) {
        const back = focused.isConnected && !focused.disabled && !focused.closest("[hidden]") ? focused
          : choices.querySelector<HTMLButtonElement>('button[aria-checked="true"]');
        back?.focus();
      }
    }
  }

  onSwitch.addEventListener("click", () => {
    if (!info) return;
    const on = !info.on;
    void act(async () => {
      await saveSettingsNow({ map_server_on: on });
      return on ? "Saved: the server's maps are used where they are sharper." : "Saved: only the maps on this PC are used.";
    });
  });
  choices.addEventListener("click", (event) => {
    const one = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-bytes]") : null;
    if (!one || !info || Number(one.dataset.bytes) === info.cache.most) return;
    const bytes = Number(one.dataset.bytes);
    void act(async () => {
      await saveSettingsNow({ map_cache_mb: choiceMb(bytes) });
      return `Saved: the map cache keeps up to ${choiceWords(bytes)}.`;
    });
  });
  // Arrow keys move the choice, as in Settings' other radio groups.
  choices.addEventListener("keydown", (event) => {
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...choices.querySelectorAll<HTMLButtonElement>("button")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(Math.max(0, at) + step + buttons.length) % buttons.length];
    next?.focus();
    next?.click();
  });
  empty.addEventListener("click", () => {
    void act(async () => {
      const answer = cleanServerInfo(await api.clearServerCache());
      if (answer) info = answer;
      return "The map cache is empty.";
    });
  });
  toKeys.addEventListener("click", (event) => options.openKeys(event.detail === 0));
  basicButton.addEventListener("click", () => {
    void options.download(BASIC_ID).then((refused) => {
      say(refused ?? "Basic is asked for: see its row under Street map.", refused !== null,
        refused ? 0 : SAID_FOR_MS * 3);
    });
  });
  assetsButton.addEventListener("click", () => {
    void act(async () => {
      const job = cleanMapJobAnswer(await api.fetchMapAssets());
      assetsRunning = job?.state === "running";
      if (job) bus.emit("maps:job", job);
      options.jobStarted();
      return "Fetching the fonts and symbols. The street map from your server follows once they are in.";
    });
  });
  // The fonts and symbols' job, as the Map library hears of it: its end is said here.
  bus.on("maps:job", (job) => {
    if (job?.id !== ASSETS_ID) return;
    const running = job.state === "running";
    if (assetsRunning && !running) {
      if (job.state === "failed") say(failedWords(job.line), true);
      else if (job.state === "done") say("The fonts and symbols are in.", false, SAID_FOR_MS * 3);
      if (options.isFront()) void load();
    }
    assetsRunning = running;
    render();
  });

  return {
    shown(): void {
      void load();
    },
    left(): void {
      clearTimeout(saidTimer);
      setText(said, "");
    },
    stateChanged(): void {
      const state = bus.latest("state");
      const key = serverKey(state?.sources, state?.packs);
      if (key === seen) return;
      seen = key;
      if (options.isFront()) void load();
      else render();
    },
  };
}
