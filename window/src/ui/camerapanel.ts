// The details panel in its camera form: the picture (asked for again at the
// source's own pace), YouTube's or the owner's own player once the user asks
// for it, or for a camera that is only a link, a button that has the engine
// open its page in the PC's browser. Always with the credit and the licence.
//
// A click on a picture shows it at its own size over the map (once more: back
// into the panel). A Windy picture is a link to its page on Windy instead, as
// Windy's terms ask, and its credit stands right under its picture and
// player while its player is there (else under Credit). Windy's player is always its time-lapse; a camera's own live stream
// is only a link for the PC's browser ("Open the live stream in your
// browser"), never a frame. Cameras that share one spot are listed as views to
// step through.
//
// A hand-picked YouTube stream says who runs the camera, in plain words: the
// port, airport or city itself, or a webcam channel or broadcaster (and then
// "not by the port"), or that it is not known; and, where the owner delays
// the video on purpose (Dublin Port), how far it runs behind real time.
//
// Nothing here ever sends the app window itself anywhere: pictures are image
// elements, players are closed-in frames, and pages are opened by the engine.
//
// A player plays only while it can be seen (docs/ARCHITECTURE.md, "A live
// stream in the panel"): its place is at least 200 by 200 px and stays at the
// top of the panel; nothing is drawn over it (playerguard.ts); and it stops,
// its frame taken away, the moment the panel closes, the News tab covers it,
// the window is hidden or minimised, or anything comes to lie over it. It
// never starts again by itself: Play must be pressed once more.
//
// YouTube's rules for its player (docs/ARCHITECTURE.md, "The note before the
// first stream"): before the first stream plays, a short note on what YouTube
// sees and on its Terms, agreed to once (youtubenote.ts); a link to YouTube's
// Terms of Service beside the player; and its own links (the logo, the title)
// open in the PC's browser, never in this window.

import { api } from "../api";
import { bus } from "../bus";
import {
  delayWords, isPictureAddress, isPlainHttp, isWebAddress, isYouTubePlayer, KIND_WORDS, MODE_WORDS, pictureAddress,
  playerFrame, reloadSeconds, retrySeconds, runByWords, siteOf, viewLabels, youtubeFrame,
} from "../camlogic";
import type { CameraDetail } from "../protocol";
import { age, ago, latitude, longitude, secondsSince } from "./format";
import { byId, el, fillPairs, icon, watch } from "./kit";
import { playerUnseen, setPlayerStage } from "./playerguard";
import type { Unseen } from "./playerguard";
import { setTip } from "./tooltip";
import { agreeToNote, browserLink, GOOGLE_PRIVACY, NOTE_HEAD, noteAgreed, noteWords, YOUTUBE_TERMS } from "./youtubenote";

/** While the window is not on screen no picture is asked for; this often it looks again. */
const HIDDEN_CHECK_S = 30;
/** How long "Opened in your browser" stays. */
const OPENED_SHOWN_MS = 6000;
/** While a player plays, it is looked at this often whatever happens, and on every frame this long after anything starts to move. */
const GUARD_EVERY_MS = 1000;
const GUARD_MOVING_MS = 1200;

/** Why a player stopped, in words (screen readers hear them as well). */
const STOPPED_WORDS: Record<Unseen | "minimised" | "button" | "blocked", string> = {
  button: "Stopped.",
  hidden: "Stopped: the window was hidden. Press play to watch again.",
  minimised: "Stopped: the window was minimised. Press play to watch again.",
  unseen: "Stopped: the player could no longer be seen. Press play to watch again.",
  covered: "Stopped: something was shown over the player. Press play to watch again.",
  blocked: "Not started: something lies over the player's place. Close it, then press play.",
};
/** Beside the Play button of a live stream: what it costs in data. */
const DATA_WORDS = "A live stream uses data all the time it plays, often 0.5 to 1.5 GB an hour.";

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

let shrink: () => boolean = () => false;

/** Puts a picture shown large over the map back into the panel. True if one was. */
export function shrinkCamera(): boolean {
  return shrink();
}

/** Closes the camera on show, if there is one. True if there was. */
export function closeCamera(): boolean {
  if (!bus.latest("camera:select")) return false;
  bus.emit("camera:select", null);
  return true;
}

export function initCameraPanel(): void {
  const title = byId("camera-title");
  const kindLine = byId("camera-kind");
  const notice = byId("camera-notice");
  const media = byId("camera-media");
  const views = byId("camera-views");
  const ageLine = byId("camera-age");
  const actions = byId("camera-actions");
  const note = byId("camera-note");
  const facts = byId("camera-facts");
  const credit = byId("camera-credit");
  const closeText = byId("camera-close-text");
  const closeIcon = byId("camera-close-icon");
  const stage = byId("camera-stage");
  const playState = byId("camera-play-state");
  const terms = byId("camera-terms");
  const about = byId("camera-about");

  let shown: string | null = null;
  let record: CameraDetail | null = null;
  /** Goes up whenever the panel shows something else: late answers of an earlier camera are dropped. */
  let turn = 0;
  /** When the picture on show arrived (performance.now()), or null while there is none. */
  let loadedAt: number | null = null;
  let failed = false;
  let reloads = 0;
  let lastUrl = "";
  let reloadTimer = 0;
  let ageTimer = 0;
  let noticeTimer = 0;
  /** The player on show while one plays: its frame, and what puts the panel back once it stops. */
  let playing: { frame: HTMLIFrameElement; after: () => void } | null = null;
  let guardTimer = 0;
  let movingUntil = 0;
  let movingFrame = 0;

  function showNotice(text: string, lastsMs = 0): void {
    clearTimeout(noticeTimer);
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
    if (lastsMs) noticeTimer = window.setTimeout(() => showNotice(""), lastsMs);
  }

  /** Shows the picture large over the map, or puts it back into the panel. */
  function setLarge(large: boolean): void {
    media.classList.toggle("is-large", large);
    const image = media.querySelector("img");
    if (image?.classList.contains("can-enlarge")) image.title = large ? "Click to put it back" : "Click to enlarge";
  }
  shrink = () => {
    if (!media.classList.contains("is-large")) return false;
    setLarge(false);
    return true;
  };

  /** Asks the engine to open the camera's page. Only the camera's id is sent. */
  function openPage(done?: () => void): void {
    const id = shown, mine = turn;
    if (id === null) return;
    api.openCamera(id).then(
      () => { if (mine === turn) showNotice("Opened in your browser.", OPENED_SHOWN_MS); },
      () => { if (mine === turn) showNotice("The page could not be opened."); },
    ).finally(() => done?.());
  }

  /** What a click on the picture does: Windy's leads to its page; any other is shown large. */
  function makeClickable(image: HTMLImageElement, camera: CameraDetail): void {
    let act: (() => void) | null = null;
    if (camera.reask) {
      if (!camera.page) return;
      image.classList.add("opens-page");
      image.title = `Open this camera's page at ${siteOf(camera.page) || "its owner"} in your browser`;
      act = () => openPage();
    } else if (image.naturalWidth > media.clientWidth + 1 || image.naturalHeight > media.clientHeight + 1
      || media.classList.contains("is-large")) {
      // Only a picture that has more to show than the panel's box has room for.
      image.classList.add("can-enlarge");
      image.title = media.classList.contains("is-large") ? "Click to put it back" : "Click to enlarge";
      act = () => setLarge(!media.classList.contains("is-large"));
    }
    if (!act) return;
    const run = act;
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.addEventListener("click", run);
    image.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      run();
    });
  }

  /** A box in the picture's place that says in words why there is none. */
  function showBlank(iconName: string, headline: string, words: string): void {
    setLarge(false);
    const blank = el("div", "camera-blank");
    blank.append(icon(iconName), el("p", "camera-blank-head", headline));
    if (words) blank.append(el("p", "", words));
    media.replaceChildren(blank);
  }

  function showAge(): void {
    const every = record ? reloadSeconds(record.mode, record.refresh_s) : null;
    let text = "";
    if (loadedAt !== null) {
      const loaded = ago((performance.now() - loadedAt) / 1000);
      // Where the source says when the picture was taken, that is said too.
      const taken = record?.updated ? `Picture taken ${ago(secondsSince(record.updated))}, loaded ${loaded}`
        : `Picture loaded ${loaded}`;
      text = failed
        ? `A newer picture did not load. This one was loaded ${loaded}.`
        : `${taken}${every === null ? "" : `, a new one every ${age(every)}`}`;
    }
    if (ageLine.textContent !== text) ageLine.textContent = text;
    ageLine.hidden = text === "";
    ageLine.classList.toggle("is-alarm", failed);
  }

  function schedule(seconds: number | null, what: () => void): void {
    clearTimeout(reloadTimer);
    if (seconds !== null) reloadTimer = window.setTimeout(what, seconds * 1000);
  }

  /** Loads the camera's picture. The one on show stays until the new one has really arrived. */
  function loadPicture(): void {
    const camera = record;
    if (!camera) return;
    const url = camera.mode === "hls" ? camera.still_url : camera.url;
    if (!isPictureAddress(url)) {
      showBlank("camera", "No picture for this camera", "");
      return;
    }
    const mine = turn;
    const image = new Image();
    // The owner of the picture is not told which page asked for it.
    image.referrerPolicy = "no-referrer";
    image.alt = `Picture from ${camera.name ?? "this camera"}`;
    // Windy's terms: its pictures are shown at their own size or smaller, never stretched.
    if (camera.reask) image.className = "own-size";
    // A picture that arrives while a player plays is not shown: the player keeps its place.
    image.onload = () => {
      if (mine !== turn || playing) return;
      makeClickable(image, camera);
      media.replaceChildren(image);
      loadedAt = performance.now();
      failed = false;
      showAge();
      schedule(reloadSeconds(camera.mode, camera.refresh_s), reload);
    };
    image.onerror = () => {
      if (mine !== turn || playing) return;
      failed = true;
      // Owners answer a missing picture in odd ways; it is no fault of the user's.
      if (loadedAt === null) {
        showBlank("warn", "Picture did not load",
          "The camera's owner sent no picture just now. Planeteer - MAATS tries again in a while.");
      }
      showAge();
      schedule(retrySeconds(camera.mode, camera.refresh_s), reload);
    };
    image.src = pictureAddress(url, reloads, url !== lastUrl);
    lastUrl = url;
  }

  /** Time for a new picture. The record is read again first: some addresses expire. */
  async function reload(): Promise<void> {
    const id = shown, mine = turn;
    // While a player plays, no picture is wanted; the picture comes back when it stops.
    if (id === null || playing) return;
    if (document.hidden) {
      schedule(HIDDEN_CHECK_S, reload);
      return;
    }
    reloads++;
    try {
      const fresh = await api.getCamera(id);
      if (mine !== turn) return;
      record = fresh;
    } catch {
      if (mine !== turn) return;
      // The engine did not answer; the address already known may still work.
    }
    if (playing) return;
    loadPicture();
  }

  /** Says (and shows) whether a player plays: "Playing", or "Stopped" and why. */
  function sayPlaying(words: string): void {
    if (playState.textContent !== words) playState.textContent = words;
  }

  /**
   * Puts a player's frame in the picture's place. YouTube's frame may open a
   * new window (allow-popups, handed to the PC's browser), but no frame can
   * send this window anywhere (no allow-top-navigation).
   * `after` puts the panel back as it was once the player stops. Nothing is
   * started where something already lies over the player's place.
   */
  function play(address: string, label: string, after: () => void): void {
    setLarge(false);
    clearTimeout(reloadTimer);
    loadedAt = null;
    failed = false;
    showAge();
    stage.classList.add("is-player", "is-playing");
    if (playerUnseen(stage) !== null) {
      stage.classList.remove("is-playing");
      sayPlaying(STOPPED_WORDS.blocked);
      after();
      return;
    }
    const frame = el("iframe", "camera-frame");
    frame.title = label;
    // YouTube's player refuses to play without knowing which site shows it.
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    // YouTube's own links (its logo, the title) open a new window, which the
    // window hands to the PC's browser: allow-popups lets them. Still no
    // allow-top-navigation: the player can never send this window anywhere.
    frame.setAttribute("sandbox", isYouTubePlayer(address)
      ? "allow-scripts allow-same-origin allow-presentation allow-popups"
      : "allow-scripts allow-same-origin allow-presentation");
    frame.src = address;
    media.replaceChildren(frame);
    playing = { frame, after };
    setPlayerStage(stage);
    const stop = button("stop", "Stop", () => {
      stopPlaying("button");
      focusPlayerButton();
    });
    stop.dataset.act = "stop";
    actions.prepend(stop);
    sayPlaying("Playing. Press Stop to end the stream.");
    guard.observe(document.body, { attributes: true, childList: true, subtree: true });
    guardTimer = window.setInterval(() => checkPlayer(), GUARD_EVERY_MS);
  }

  /** Stops the player: its frame is taken off the page (the stream ends with it) and the panel says why. */
  function stopPlaying(why: Unseen | "minimised" | "button"): void {
    const was = playing;
    if (!was) return;
    endPlaying();
    sayPlaying(STOPPED_WORDS[why]);
    was.after();
  }

  /** Whatever a playing player left behind goes: the frame, the Stop button, the watching. */
  function endPlaying(): void {
    playing?.frame.remove();
    playing = null;
    setPlayerStage(null);
    guard.disconnect();
    clearInterval(guardTimer);
    cancelAnimationFrame(movingFrame);
    // Back to none, or the next player would never be looked at every frame again.
    movingFrame = 0;
    movingUntil = 0;
    stage.classList.remove("is-playing");
    actions.querySelector('[data-act="stop"]')?.remove();
  }

  /**
   * After a Play or Stop press, the keyboard goes to whichever player button
   * is now there (the pressed one is gone). Only for presses: a player that
   * stops by itself does not move the keyboard.
   */
  function focusPlayerButton(): void {
    (actions.querySelector<HTMLElement>('[data-act="stop"]')
      ?? media.querySelector<HTMLElement>('[data-act="play"]')
      ?? actions.querySelector<HTMLElement>('[data-act="play"]:not([hidden])'))?.focus();
  }

  /** Looks whether the player can still be seen whole with nothing over it; stops it where not. */
  function checkPlayer(): void {
    if (!playing) return;
    const why = playerUnseen(stage);
    if (why !== null) stopPlaying(why);
  }
  // Any change to the page is looked at before it is drawn (a mutation's answer
  // comes before the next paint)...
  const guard = new MutationObserver(() => checkPlayer());
  // ...and while anything slides or fades in, every frame.
  const whileMoving = (): void => {
    if (!playing) return;
    movingUntil = performance.now() + GUARD_MOVING_MS;
    if (movingFrame) return;
    const step = (): void => {
      movingFrame = 0;
      checkPlayer();
      if (playing && performance.now() < movingUntil) movingFrame = requestAnimationFrame(step);
    };
    movingFrame = requestAnimationFrame(step);
  };
  for (const name of ["transitionrun", "animationstart"]) document.addEventListener(name, whileMoving, true);
  document.addEventListener("visibilitychange", () => checkPlayer());
  window.addEventListener("resize", () => checkPlayer());
  document.addEventListener("scroll", () => checkPlayer(), { capture: true, passive: true });
  bus.on("window:minimised", () => stopPlaying("minimised"));

  function button(iconName: string, words: string, onClick: () => void): HTMLButtonElement {
    const made = el("button", "action");
    made.type = "button";
    if (iconName) made.append(icon(iconName));
    made.append(el("span", "", words));
    made.addEventListener("click", onClick);
    return made;
  }

  function openButton(words: string): HTMLButtonElement {
    const made = button("open", words, () => {
      if (shown === null) return;
      made.disabled = true;
      openPage(() => { made.disabled = false; });
    });
    made.dataset.act = "open";
    return made;
  }

  /** The cameras that share this one's spot: a button each, the one on show marked. */
  function showViews(camera: CameraDetail): void {
    const same = camera.same_place ?? [];
    if (same.length < 2) {
      views.hidden = true;
      views.replaceChildren();
      return;
    }
    const labels = viewLabels(same);
    const row = el("div", "view-row");
    same.forEach(([id, name], index) => {
      const choose = el("button", "view", labels[index]);
      choose.type = "button";
      choose.dataset.camera = id;
      // A tooltip of the page, not the browser's own: those are kept off a playing player.
      if (name) setTip(choose, name);
      choose.setAttribute("aria-pressed", String(id === camera.id));
      row.append(choose);
    });
    views.replaceChildren(el("p", "view-count", `${same.length} cameras at this place`), row);
    views.hidden = false;
  }

  /**
   * The player's place with a play button and a line on data use: the player
   * is only fetched when the user asks. It comes back the same once the
   * player stops.
   */
  function showPlayOffer(address: string, words: string, small: string): void {
    stage.classList.add("is-player");
    stage.classList.remove("is-note");
    const offer = el("div", "camera-blank");
    const again = (): void => showPlayOffer(address, words, small);
    // YouTube's player: the note first, until it was agreed to once.
    const start = button("play", words, () => {
      if (isYouTubePlayer(address) && !noteAgreed()) {
        showNote(address, words, again);
      } else {
        play(address, words, again);
        focusPlayerButton();
      }
    });
    start.dataset.act = "play";
    offer.append(start, el("p", "", small), el("p", "camera-data", DATA_WORDS));
    media.replaceChildren(offer);
  }

  /**
   * The one-time note (youtubenote.ts) in the player's place, before the
   * first stream: "Play" agrees and plays, "Not now" goes back to the Play
   * button. Nothing is asked of YouTube until "Play". The place grows to
   * hold the words.
   */
  function showNote(address: string, words: string, again: () => void): void {
    stage.classList.add("is-note");
    const box = el("div", "camera-blank youtube-note");
    box.setAttribute("role", "group");
    box.setAttribute("aria-labelledby", "camera-yt-note-head");
    const head = el("p", "camera-blank-head", NOTE_HEAD);
    head.id = "camera-yt-note-head";
    head.tabIndex = -1;
    const agree = button("play", "Play", () => {
      agreeToNote();
      stage.classList.remove("is-note");
      play(address, words, again);
      focusPlayerButton();
    });
    agree.dataset.act = "agree";
    const later = button("", "Not now", () => {
      again();
      focusPlayerButton();
    });
    later.dataset.act = "not-now";
    const row = el("div", "note-buttons");
    row.append(agree, later);
    box.append(head, ...noteWords(), row);
    media.replaceChildren(box);
    head.focus();
  }

  /**
   * Beside YouTube's player, before and while it plays: its Terms and Google's
   * Privacy Policy. Beside an owner's player (Windy's): the owner's credit,
   * as its terms ask ("Webcams provided by Windy.com · add a webcam"); it is
   * then said only here, not once more under Credit.
   */
  function showTerms(camera: CameraDetail | null): void {
    if (camera?.mode === "youtube") {
      terms.replaceChildren("YouTube's player: ", browserLink("YouTube Terms of Service", YOUTUBE_TERMS), " · ",
        browserLink("Google Privacy Policy", GOOGLE_PRIVACY));
      terms.hidden = false;
    } else if (camera && creditBesidePlayer(camera)) {
      terms.replaceChildren(creditLine(camera));
      terms.hidden = false;
    } else {
      terms.replaceChildren();
      terms.hidden = true;
    }
  }

  /** A camera with its owner's player has the owner's credit beside the player. */
  function creditBesidePlayer(camera: CameraDetail): boolean {
    return camera.mode === "image" && playerFrame(camera.player) !== null
      && (!!camera.credit || isWebAddress(camera.credit_link));
  }

  /** Who runs the camera and how late its stream is, in plain words; the owner's live stream as a link for the browser. */
  function showAbout(camera: CameraDetail): void {
    const lines: HTMLElement[] = [];
    const runBy = runByWords(camera);
    if (runBy) lines.push(el("p", "camera-run-by", runBy));
    const delay = delayWords(camera.delay_min);
    if (delay) lines.push(el("p", "camera-delay", delay));
    // Never in a frame: only https, and handed to the PC's browser.
    if (isWebAddress(camera.live_link)) {
      const line = el("p", "camera-live-link");
      line.append(outsideLink("Open the live stream in your browser", camera.live_link));
      lines.push(line);
    }
    about.replaceChildren(...lines);
    about.hidden = lines.length === 0;
  }

  /** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
  function outsideLink(words: string, address: string): HTMLAnchorElement {
    const link = el("a", "", words || siteOf(address));
    link.href = address;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    setTip(link, siteOf(address));
    return link;
  }

  /** "Credit" and the words the source's terms ask for, linked where it gives a link. */
  function creditLine(camera: CameraDetail): HTMLElement {
    const who = el("span", "credit-line");
    who.append(el("b", "", "Credit "),
      isWebAddress(camera.credit_link) ? outsideLink(camera.credit, camera.credit_link) : camera.credit);
    const also = camera.credit_also;
    if (also && isWebAddress(also.link)) who.append(" · ", outsideLink(also.text, also.link));
    return who;
  }

  function showCredit(camera: CameraDetail): void {
    const lines: HTMLElement[] = [];
    // (Only the engine's made-up test cameras have nobody to credit.) Said once: beside an owner's player, not here.
    if ((camera.credit || isWebAddress(camera.credit_link)) && !creditBesidePlayer(camera)) lines.push(creditLine(camera));
    if (camera.licence) {
      const licence = el("span", "credit-line");
      licence.append(el("b", "", "Licence "), camera.licence);
      lines.push(licence);
    }
    // Some terms ask for the date the list was obtained beside the credit.
    if (camera.list_fetched) {
      lines.push(el("span", "credit-line", `Camera list fetched ${day.format(new Date(camera.list_fetched * 1000))}`));
    }
    credit.replaceChildren(...lines);
  }

  function show(camera: CameraDetail): void {
    record = camera;
    title.textContent = camera.name || "Camera";
    kindLine.textContent = `${KIND_WORDS[camera.kind] ?? KIND_WORDS.other}, ${camera.source}`;
    const rows: [string, string][] = [["Shows", MODE_WORDS[camera.mode] ?? ""]];
    if (camera.direction) rows.push(["Looks", camera.direction]);
    rows.push(["Latitude", latitude(camera.lat)], ["Longitude", longitude(camera.lon)], ["Source", camera.source]);
    fillPairs(facts, rows);
    showCredit(camera);
    showViews(camera);
    showTerms(camera);
    showAbout(camera);

    const buttons: HTMLElement[] = [];
    let words = "";
    const page = camera.mode === "link" ? camera.url : camera.page;
    const pageSite = siteOf(page);
    if (camera.mode === "image") {
      loadPicture();
      const player = playerFrame(camera.player);
      if (player) {
        const start = button("play", "Play in the owner's player", () => {
          start.hidden = true;
          play(player, `Player of ${camera.source}`, () => {
            // Back to the picture, and to the button.
            stage.classList.remove("is-player");
            start.hidden = false;
            loadPicture();
          });
          focusPlayerButton();
        });
        start.dataset.act = "play";
        buttons.push(start);
      }
    } else if (camera.mode === "hls") {
      loadPicture();
      words = "This camera has live video. Planeteer - MAATS cannot play it yet and shows its still picture instead.";
    } else if (camera.mode === "youtube") {
      const frame = youtubeFrame(camera.url);
      if (frame) {
        showPlayOffer(frame, "Play the live stream",
          "In YouTube's own player. Nothing is fetched from YouTube until you press play.");
      } else {
        showBlank("camera", "This stream cannot be shown here", "");
      }
    } else {
      showBlank("open", "No picture inside Planeteer - MAATS", "This camera is only a link to its owner's page.");
      words = "Planeteer - MAATS has not checked that page.";
    }
    if (camera.mode === "link") {
      buttons.push(openButton("Open in browser"));
    } else if (page) {
      buttons.push(openButton(camera.mode === "youtube" ? "Open on YouTube in browser" : "Open its page in browser"));
    }
    if (page && pageSite) {
      words = `The button opens ${pageSite}${isPlainHttp(page) ? " (not a secure page)" : ""} in your browser. ${words}`;
    }
    actions.replaceChildren(...buttons);
    note.textContent = words.trim();
    note.hidden = note.textContent === "";
  }

  function clear(): void {
    turn++;
    // A player stops with its panel, and the next camera starts with nothing said.
    endPlaying();
    stage.classList.remove("is-player", "is-note");
    sayPlaying("");
    showTerms(null);
    about.replaceChildren();
    about.hidden = true;
    clearTimeout(reloadTimer);
    clearInterval(ageTimer);
    showNotice("");
    record = null;
    loadedAt = null;
    failed = false;
    reloads = 0;
    lastUrl = "";
    // Takes the picture and any player's frame off the page: a stream stops with its panel.
    // (The row of views stays until the next camera's record is in: stepping
    // through the views of one spot must not make the panel jump.)
    setLarge(false);
    media.replaceChildren();
    actions.replaceChildren();
    credit.replaceChildren();
    facts.replaceChildren();
    delete facts.dataset.rows;
    note.hidden = true;
    showAge();
  }

  async function open(id: string): Promise<void> {
    clear();
    shown = id;
    const mine = turn;
    title.textContent = "Camera";
    kindLine.textContent = "";
    ageTimer = window.setInterval(showAge, 1000);
    try {
      const camera = await api.getCamera(id);
      if (mine === turn) show(camera);
    } catch (error) {
      if (mine !== turn) return;
      // api.ts reports a refusal as "... answered <status>".
      views.hidden = true;
      views.replaceChildren();
      const gone = error instanceof Error && error.message.endsWith(" 404");
      showBlank("warn", gone ? "Camera not found" : "No answer", "");
      showNotice(gone
        ? "This camera is no longer in its source's list."
        : "The engine did not answer. Close the camera and choose it again.");
    }
  }

  /** The foot's button leads back to what is being tracked, if anything is. */
  function showWayBack(): void {
    const tracked = bus.latest("fleet:select");
    const name = document.getElementById("details-title")?.textContent;
    closeText.textContent = tracked ? `Back to ${name || "what you track"}` : "Close camera";
    closeIcon.toggleAttribute("hidden", !tracked);
  }

  watch("camera:select", (selection) => {
    if (selection === null) {
      shown = null;
      clear();
      views.hidden = true;
      views.replaceChildren();
    } else if (selection.id !== shown) {
      void open(selection.id);
    }
    showWayBack();
  });
  bus.on("fleet:select", showWayBack);
  byId("camera-close").addEventListener("click", closeCamera);
  views.addEventListener("click", (event) => {
    const id = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-camera]")?.dataset.camera : undefined;
    if (id && id !== shown) bus.emit("camera:select", { id });
  });
}
