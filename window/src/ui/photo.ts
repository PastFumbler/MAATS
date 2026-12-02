// The photo at the top of the details panel: one picture of the ship or plane
// being tracked, with the photographer's credit, the licence and a link to the
// photo's own page. See docs/ARCHITECTURE.md, "Photos".
//
// The engine does the looking up (GET /api/photo/<id>); this page only loads
// the picture file, straight from the photo service, at the address given.
// Asked once each time a details panel opens for an object: never for hover.
//
// The picture's place is always the same shape and the credit keeps its room,
// so the panel does not jump whatever the answer is. The picture is shown
// whole: never cropped, never pulled out of shape.

import { api } from "../api";
import { bus } from "../bus";
import { siteOf } from "../camlogic";
import { isSmallPicture, licenceNeedsLine, usablePhoto, type ShownPhoto } from "../photologic";
import { byId, el, icon } from "./kit";

/** How long the engine may take to look, and a picture to arrive, before the place says it failed. */
const LOOKUP_WAIT_MS = 30000;
const PICTURE_WAIT_MS = 30000;

/** What the place shows: `data-state` on #details-photo. */
type PhotoState = "idle" | "looking" | "found" | "none" | "failed";

export interface PhotoPlace {
  /** A panel has opened: the place says it is looking. Nothing is asked for yet. */
  wait(): void;
  /** Asks the engine for this object's photo and shows the answer. `iconName`: "ship" or "plane". */
  look(id: string, name: string, iconName: string): void;
  /** Nothing to look up after all (the object is gone): the place stays, empty. */
  rest(): void;
  /** The panel closed or shows another object: the picture is taken off the page. */
  clear(): void;
}

export function initPhoto(): PhotoPlace {
  const figure = byId("details-photo");
  const stage = byId("details-photo-stage");
  const caption = byId("details-photo-credit");

  /** Goes up whenever the place is to show something else: late answers and late pictures are dropped. */
  let turn = 0;
  /** Gives up the question to the engine and the picture still on its way, if any. */
  let giveUp: (() => void) | null = null;

  function next(): number {
    giveUp?.();
    giveUp = null;
    return ++turn;
  }

  /** The place without a picture: a faint sign and a quiet line saying why. */
  function showBlank(state: PhotoState, iconName: string, text: string): void {
    figure.dataset.state = state;
    const blank = el("div", "photo-blank");
    if (iconName) blank.append(icon(iconName));
    if (text) blank.append(el("p", "", text));
    stage.replaceChildren(blank);
  }

  /**
   * A plain link to the photo's page (Planespotters' terms: no "nofollow").
   * A click asks the ENGINE to open the page in the PC's own browser, as the
   * camera panel does: only the object's id is sent, and the engine opens only
   * the page it holds itself for that photo. Should the engine refuse, the
   * link is opened as any other link in the window (target=_blank).
   */
  function pageLink(photo: ShownPhoto, id: string): HTMLAnchorElement {
    const link = el("a");
    link.href = photo.page;
    link.target = "_blank";
    link.rel = "noopener";
    link.title = `Open this photo's page at ${siteOf(photo.page) || photo.source || "its source"} in your browser`;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      api.openPhoto(id).catch(() => void window.open(photo.page, "_blank", "noopener"));
    });
    return link;
  }

  /** The credit, itself the link to the photo's page, and the licence beneath it. */
  function showCredit(photo: ShownPhoto, id: string): void {
    const who = pageLink(photo, id);
    who.className = "photo-credit";
    who.textContent = photo.credit;
    const lines: HTMLElement[] = [who];
    if (licenceNeedsLine(photo)) {
      const licence = el("span", "photo-licence");
      licence.append(el("b", "", "Licence "));
      if (photo.licenceLink) {
        const where = el("a", "", photo.licence ?? "");
        where.href = photo.licenceLink;
        where.target = "_blank";
        where.rel = "noopener";
        where.title = siteOf(photo.licenceLink);
        licence.append(where);
      } else {
        licence.append(photo.licence ?? "");
      }
      lines.push(licence);
    }
    caption.replaceChildren(...lines);
    // The credits panel lists the photo on show under "Photos".
    bus.emit("photo:shown", {
      id, credit: photo.credit, licence: photo.licence, licence_link: photo.licenceLink, source: photo.source,
      page: photo.page,
    });
  }

  /** No photo is on show (any more): said once. */
  function noPhoto(): void {
    if (bus.latest("photo:shown")) bus.emit("photo:shown", null);
  }

  /** Loads the picture off the page first: the place changes only once it has really arrived. */
  function loadPicture(photo: ShownPhoto, id: string, name: string, mine: number): void {
    const image = new Image();
    image.alt = `Photo of ${name}`;
    image.decoding = "async";
    let settled = false;
    const failed = (): void => {
      if (settled || mine !== turn) return;
      settled = true;
      clearTimeout(timer);
      // The credit stays: its link still leads to the photo's page.
      showCredit(photo, id);
      showBlank("failed", "warn", "The photo did not load");
    };
    const timer = window.setTimeout(() => {
      failed();
      image.src = "";
    }, PICTURE_WAIT_MS);
    giveUp = () => {
      settled = true;
      clearTimeout(timer);
      image.onload = image.onerror = null;
      image.src = "";
    };
    image.onload = () => {
      if (settled || mine !== turn) return;
      if (image.naturalWidth === 0) return failed();
      settled = true;
      clearTimeout(timer);
      if (isSmallPicture(image.naturalWidth, image.naturalHeight, stage.clientWidth, stage.clientHeight)) {
        image.className = "own-size";
      }
      // The picture itself is the link to its page, as the photo services ask.
      const link = pageLink(photo, id);
      link.className = "photo-link";
      link.append(image);
      stage.replaceChildren(link);
      showCredit(photo, id);
      figure.dataset.state = "found";
      figure.dataset.source = photo.source;
    };
    image.onerror = failed;
    // No referrer policy of its own: the photo services may see that a page asked.
    image.src = photo.url;
  }

  async function look(id: string, name: string, iconName: string): Promise<void> {
    const mine = next();
    delete figure.dataset.source;
    caption.replaceChildren();
    noPhoto();
    showBlank("looking", "", "Looking for a photo");
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), LOOKUP_WAIT_MS);
    giveUp = () => {
      clearTimeout(timer);
      stop.abort();
    };
    let answer: unknown;
    try {
      answer = await api.getPhoto(id, stop.signal);
    } catch {
      if (mine !== turn) return;
      clearTimeout(timer);
      showBlank("failed", "warn", "The photo could not be looked up");
      return;
    }
    if (mine !== turn) return;   // another object was chosen while the engine looked
    clearTimeout(timer);
    giveUp = null;
    const photo = usablePhoto(answer);
    if (!photo) {
      showBlank("none", iconName, "No photo found");
      return;
    }
    loadPicture(photo, id, name, mine);
  }

  function empty(state: PhotoState, text: string): void {
    next();
    delete figure.dataset.source;
    caption.replaceChildren();
    noPhoto();
    showBlank(state, "", text);
  }

  return {
    wait: () => empty("looking", "Looking for a photo"),
    look: (id, name, iconName) => void look(id, name, iconName),
    rest: () => empty("idle", ""),
    clear: () => empty("idle", ""),
  };
}
