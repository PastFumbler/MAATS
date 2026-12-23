// The docked details panel: opens when a ship or plane is selected, asks the
// engine for its full record and keeps that fresh until the selection is let go.
// The same panel shows a camera (camerapanel.ts fills that form in); while it
// does, the ship or plane stays tracked underneath and comes back afterwards.
// At its top stands one photo of the ship or plane (photo.ts), asked for once
// per opening and only after the words are in: a slow photo delays nothing.
// While the News layer is on the panel has two tabs (newstabs.ts): this is
// the "Details" one, and whether the panel is open is decided there.
//
// A ship's Destination row says where it is going in words a person reads
// ("FIQKO - Koskela, Finland"), as the engine read the ship's text, with the
// text as sent always beneath. When the place has a point the words are a
// button: a click shows the place on the map ("place:show"), and Center on the
// tracking strip (or T, or Esc) takes the map back (centerbutton.ts).
// See docs/ARCHITECTURE.md, "Places and ship destinations" and "Tracking and
// looking around".
//
// Its head has a star (docs/ARCHITECTURE.md, "Favourites (part 1)"): pressed, the ship or plane is added to the
// Favourites, pressed again taken out (and every position kept of it deleted). The engine says whether it may
// be starred ("favourite" in its record): a plane hidden at its owner's request never can, and the star is then
// disabled with the engine's words beside it. The * key presses it.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import { starButton } from "../favouritelogic";
import { stoppedWords } from "../followlogic";
import { cleanDestination, destinationRow, placeShowFor } from "../placelogic";
import type { DestinationRow } from "../placelogic";
import { withShapeRow } from "../planeshapelogic";
import { I, KIND_PLANE, type Destination, type Item, type ObjectDetail } from "../protocol";
import { MODE_WORDS } from "../camlogic";
import { ago, className, distance, kindIcon, kindName, latitude, longitude, secondsSince } from "./format";
import { byId, el, fillPairs, fillProse, valueCell, watch } from "./kit";
import { setDetailsShown, whenDockGone } from "./newstabs";
import { initPhoto } from "./photo";
import { note } from "./slots";
import { hideTooltip } from "./tooltip";

/** The row in which the engine names whose data this is. It is a sentence, not a value. */
const CREDIT_ROW = "Data credit";

const REFRESH_MS = 3000;

/** The row of the engine's fields that holds the ship's destination, as the ship sent it. */
const DESTINATION_ROW = "Destination";

let pressStarImpl: () => boolean = () => false;
let destinationImpl: () => HTMLButtonElement | null = () => null;

/** The tracked ship's destination can be shown on the map now (its Destination row is a button): the right-click menu. */
export function destinationShown(): boolean {
  return destinationImpl() !== null;
}

/** Shows the tracked ship's destination on the map, as a click on its Destination row does. */
export function showDestination(): void {
  destinationImpl()?.click();
}

/** The * key: presses the star of the ship or plane on show in the panel; nothing when none is. True if pressed. */
export function pressStar(): boolean {
  return pressStarImpl();
}

/**
 * Lets go of whatever is being followed (Stop on the tracking strip, or Esc in its turn). The panel closes itself
 * on the event. For 8 seconds the Notes slot says what was let go, with Undo, which tracks it again.
 */
export function stopFollowing(): void {
  const selection = bus.latest("fleet:select");
  if (!selection) return;
  const { id } = selection;
  const named = bus.latest("tracking:named");
  const name = named && named.id === id ? named.name : id.slice(2).toUpperCase();
  bus.emit("fleet:select", null);
  note(stoppedWords(name), { id: "stopped", button: { words: "Undo", run: () => bus.emit("fleet:select", { id }) } });
}

/** "probably", set apart from the words after it. */
function probablyMark(): HTMLSpanElement {
  return el("span", "dest-probably", "probably");
}

/**
 * The value of the Destination pair, read: a button that shows the place on
 * the map (or the words alone, when there is no place to show), the words the
 * ship sent beneath, and where it came from. Every word is plain text.
 */
function destinationCell(cell: HTMLElement, row: DestinationRow): void {
  const parts: (HTMLElement | string)[] = [];
  if (row.form === "unread") {
    // Not read: the text as sent, exactly as the row always showed it.
    parts.push(row.words);
  } else if (row.form === "go") {
    const go = el("button", "dest-go");
    go.type = "button";
    go.id = "details-dest";
    go.dataset.conf = row.probably ? "probably" : "sure";
    go.setAttribute("aria-label", row.aria);
    // (Only the tooltip: the button's aria-label already says it.)
    go.dataset.tip = "Show on the map";
    // To its left, over the row's name: below it would hide the text as sent.
    go.dataset.tipSide = "left";
    if (row.probably) go.append(probablyMark(), " ");
    go.append(row.words);
    parts.push(go);
    // (A two-way text: which end this is.)
    if (row.note) parts.push(el("span", "dest-note", row.note));
  } else {
    const words = el("span", "dest-words");
    words.id = "details-dest";
    words.dataset.conf = row.probably ? "probably" : "sure";
    if (row.probably) words.append(probablyMark(), " ");
    words.append(row.words);
    parts.push(words);
    if (row.note) parts.push(el("span", "dest-note", row.note));
  }
  if (row.sent) {
    const sent = el("span", "dest-raw", row.sent);
    sent.id = "details-dest-raw";
    parts.push(sent);
  }
  if (row.from) {
    const from = el("span", "dest-from", "from ");
    from.id = "details-dest-from";
    if (row.from.probably) from.append(probablyMark(), " ");
    from.append(row.from.words);
    parts.push(from);
  }
  cell.replaceChildren(...parts);
}

export function initDetails(): void {
  const panel = byId("details");
  const kindUse = byId<SVGUseElement>("details-icon");
  const title = byId("details-title");
  const kindLine = byId("details-kind");
  const notice = byId("details-notice");
  const fields = byId("details-fields");
  const position = byId("details-position");
  const data = byId("details-data");
  const credit = byId("details-credit");
  const nearLabel = byId("details-near-label");
  const nearList = byId("details-near");
  const stop = byId<HTMLButtonElement>("details-stop");
  const star = byId<HTMLButtonElement>("details-star");
  const starSaid = byId("details-star-said");
  const photo = initPhoto();
  /** A star press is on its way to the engine: the panel's refreshes leave the star alone meanwhile. */
  let starBusy = false;

  /** The ship's destination as the engine read it, checked; null when there is none to read. */
  let destination: Destination | null = null;
  /**
   * The Destination pair, kept from one refresh to the next: the rows round it
   * are built again, it stays in place, so that the keyboard stays on its button.
   */
  let destPair: { dt: HTMLElement; dd: HTMLElement; key: string } | null = null;

  /** A camera is on show in the panel, in place of the ship or plane. */
  let cameraShown = false;
  /** A race marker's races are on show in the panel (ui/racepanel.ts), in place of the ship or plane. */
  let raceShown = false;
  /** A natural hazard's card is on show in the panel (ui/hazardpanel.ts), in place of the ship or plane. */
  let hazardShown = false;
  /** A port's or airport's card is on show in the panel (ui/infrapanel.ts), in place of the ship or plane. */
  let infraShown = false;
  /** A country's card is on show in the panel (ui/countrypanel.ts), in place of the ship or plane. */
  let countryShown = false;
  /** A fire hot spot or a volcanic ash warning is on show in the panel (ui/spacepanel.ts), in place of the ship or plane. */
  let spaceShown = false;
  /** The Outbreaks list is on show in the panel (ui/outbreakpanel.ts), in place of the ship or plane. */
  let outbreaksShown = false;
  let selected: string | null = null;
  let detail: ObjectDetail | null = null;
  /** The photo of the object on show has been asked for: once per opening, not at every refresh. */
  let photoAsked = false;
  let refreshTimer = 0;
  let ageTimer = 0;
  // The detail record carries no class, but the object was almost always under
  // the pointer a moment before it was clicked: remember what the hover said.
  let lastHovered: Item | null = null;

  /** `cls` is the class code once the engine's record is in; before that the hover's is used. */
  function showHeading(kind: 0 | 1 | null, name: string, cls: number | null = null): void {
    title.textContent = name;
    // The tracking strip names it too (ui/tracking.ts), by the same name; said again only when it changed.
    if (selected !== null) {
      const said = bus.latest("tracking:named");
      if (!said || said.id !== selected || said.name !== name) {
        bus.emit("tracking:named", { id: selected, name, kind: selected.startsWith("p:") ? "plane" : "ship" });
      }
    }
    const known = lastHovered && lastHovered[I.id] === selected ? lastHovered : null;
    const shownKind = kind ?? known?.[I.kind] ?? null;
    if (shownKind === null) {
      kindLine.textContent = "";
      return;
    }
    kindUse.setAttribute("href", `#i-${kindIcon(shownKind)}`);
    const shownClass = cls ?? known?.[I.cls] ?? null;
    kindLine.textContent = shownClass === null
      ? kindName(shownKind)
      : `${kindName(shownKind)}, ${className(shownKind, shownClass).toLowerCase()}`;
  }

  function showData(): void {
    if (!detail) return;
    fillPairs(data, [["Last report", ago(secondsSince(detail.ts))], ["Source", detail.source]]);
  }

  /**
   * The Details tab has something to show while there is a camera or a tracked
   * object, the camera first. With the News layer off that alone decides
   * whether the panel is open; with it on, the news side may keep it open too.
   */
  function arrange(): void {
    // A camera, a race, a hazard, a port or airport and a country never share the panel: choosing one closes the others.
    const form = (): string => (cameraShown ? "camera" : raceShown ? "race" : hazardShown ? "hazard"
      : outbreaksShown ? "outbreaks" : infraShown ? "infra" : countryShown ? "country" : spaceShown ? "space" : "object");
    const shown = cameraShown || raceShown || hazardShown || outbreaksShown || infraShown || countryShown || spaceShown
      || selected !== null;
    if (shown) panel.dataset.form = form();
    setDetailsShown(shown);
    // Nothing left to show: the panel slides away as it was, and takes its plain form once it has gone.
    if (!shown) whenDockGone(() => { panel.dataset.form = form(); });
  }

  /** The cameras the engine found near the object: each a button that shows that camera. */
  function showNear(near: NonNullable<ObjectDetail["cameras_near"]>): void {
    const key = JSON.stringify(near);
    if (nearList.dataset.rows !== key) {
      nearList.dataset.rows = key;
      nearList.replaceChildren(...near.map(([id, name, km, mode]) => {
        const row = el("li");
        const choose = el("button", "near");
        choose.type = "button";
        choose.dataset.camera = id;
        choose.append(el("span", "near-name", name || "Camera"),
          el("span", "near-facts", `${distance(km)}, ${(MODE_WORDS[mode] ?? "").toLowerCase()}`));
        row.append(choose);
        return row;
      }));
    }
    nearLabel.hidden = nearList.hidden = near.length === 0;
  }

  /**
   * The engine's fields. With a destination the engine has read, its pair is
   * drawn as words a person reads (and a button), and kept in place across
   * refreshes; without one, or one of the wrong shape, the table is as it always was.
   */
  function fillFields(rows: [string, string][], read: Destination | null): void {
    const at = read ? rows.findIndex(([label]) => label === DESTINATION_ROW) : -1;
    if (!read || at < 0) {
      destination = null;
      destPair = null;
      fillPairs(fields, rows);
      return;
    }
    destination = read;
    const key = JSON.stringify([rows, read]);
    if (fields.dataset.rows === key && destPair && destPair.dd.parentNode === fields) return;
    fields.dataset.rows = key;
    if (!destPair || destPair.dd.parentNode !== fields) {
      destPair = { dt: el("dt", "", rows[at]![0]), dd: el("dd", "dest-cell"), key: "" };
    }
    const pair = destPair;
    // Drawn anew only when what it says changes, not at every new distance: a
    // button drawn anew under a resting pointer brought its tooltip back.
    const row = destinationRow(read);
    const readKey = JSON.stringify(row);
    if (pair.key !== readKey) {
      const hadKeyboard = pair.dd.contains(document.activeElement);
      destinationCell(pair.dd, row);
      pair.key = readKey;
      if (hadKeyboard) pair.dd.querySelector<HTMLElement>("#details-dest")?.focus({ preventScroll: true });
    }
    // Everything round the pair is built again; the pair itself is never taken out.
    for (const child of [...fields.children]) if (child !== pair.dt && child !== pair.dd) child.remove();
    if (pair.dt.parentNode !== fields) fields.append(pair.dt, pair.dd);
    const cells = ([label, value]: [string, string]): HTMLElement[] => [el("dt", "", label), valueCell(value)];
    pair.dt.before(...rows.slice(0, at).flatMap(cells));
    pair.dd.after(...rows.slice(at + 1).flatMap(cells));
  }

  /** While the map shows the destination of the ship on show, "Show on the map" would only cover the row's name. */
  function showBack(): void {
    const shown = bus.latest("place:show");
    const on = selected !== null && shown?.from?.id === selected;
    fields.toggleAttribute("data-tip-quiet", on);
    if (on) hideTooltip();
  }

  // Esc presses Center while it shows (the map has let go), else Stop: the key is told on that button.
  watch("fleet:camera", (offer) => {
    const centre = offer !== null;
    if (centre) stop.removeAttribute("aria-keyshortcuts");
    else stop.setAttribute("aria-keyshortcuts", "Escape");
  });

  function showDetail(record: ObjectDetail): void {
    detail = record;
    showHeading(record.kind, record.name ?? record.id.slice(2).toUpperCase(), record.cls ?? null);
    // A plane's shape in words, among the engine's rows ("Plane shapes").
    const rows = withShapeRow(record.fields.filter(([label]) => label !== CREDIT_ROW), record.kind === KIND_PLANE,
      record.shape);
    fillFields(rows, cleanDestination(record.destination));
    // The credit is a sentence or three: it gets the full width at the foot,
    // not the narrow right-hand column of the table.
    const credited = record.fields.filter(([label]) => label === CREDIT_ROW).map(([, value]) => value);
    fillProse(credit, credited.join(" "));
    credit.hidden = credited.length === 0;
    // Speed, course and the rest are among the engine's own fields above.
    fillPairs(position, [["Latitude", latitude(record.lat)], ["Longitude", longitude(record.lon)]]);
    showNear(record.cameras_near ?? []);
    showData();
  }

  /** The star as the engine's record says: pressed or not, whether it can be pressed, and its words. */
  function showStar(field: ObjectDetail["favourite"], said?: string): void {
    const look = starButton(field);
    star.setAttribute("aria-pressed", String(look.pressed));
    // While a press is on its way the star only says it is busy (aria-disabled): a disabled button would
    // drop the keyboard's focus to the page.
    star.disabled = look.disabled;
    star.setAttribute("aria-disabled", String(look.disabled || starBusy));
    if (star.getAttribute("aria-label") !== look.label) {
      star.setAttribute("aria-label", look.label);
      star.dataset.tip = look.label;
    }
    const words = said ?? look.said;
    if (starSaid.textContent !== words) starSaid.textContent = words;
    starSaid.hidden = words === "";
  }

  function showNotice(text: string): void {
    if (notice.textContent !== text) notice.textContent = text;
    notice.hidden = text === "";
  }

  async function refresh(): Promise<void> {
    const id = selected;
    if (id === null) return;
    try {
      const record = await api.getObject(id);
      if (selected !== id) return;   // the selection changed while we waited
      showDetail(record);
      if (!starBusy) showStar(record.favourite);
      showNotice("");
      if (!photoAsked) {
        // Only now, with the words on show: the engine's record of the object
        // is what tells it where to look for a photo.
        photoAsked = true;
        photo.look(id, record.name ?? id.slice(2).toUpperCase(), kindIcon(record.kind));
      }
    } catch (error) {
      if (selected !== id) return;
      // api.ts reports a refusal as "... answered <status>".
      const gone = error instanceof Error && error.message.endsWith(" 404");
      const what = detail ? "These are the last details received." : "";
      showNotice(gone
        ? `No longer in the picture: it left the area or stopped reporting. ${what}`
        : `The engine did not answer. Trying again. ${what}`);
      // Nothing is known of an object that is gone: there is no photo to look for.
      if (gone && !photoAsked) photo.rest();
    }
  }

  /** Forgets the object on show, without telling anyone the panel is empty. */
  function forget(): void {
    selected = null;
    detail = null;
    destination = null;
    destPair = null;
    photoAsked = false;
    photo.clear();
    clearInterval(refreshTimer);
    clearInterval(ageTimer);
  }

  function close(): void {
    forget();
    // Nothing is tracked any more: the tracking strip says so.
    if (bus.latest("tracking:named")) bus.emit("tracking:named", null);
    showBack();
    arrange();
  }

  function open(id: string): void {
    // Not close(): from one ship to the next the panel never reports itself
    // empty, or the News tab, when open, would take the front for good.
    forget();
    selected = id;
    showBack();
    for (const list of [fields, position, data]) {
      list.replaceChildren();
      delete list.dataset.rows;
    }
    fillProse(credit, "");
    credit.hidden = true;
    showNear([]);
    showNotice("");
    showStar(undefined);
    photo.wait();
    const known = lastHovered && lastHovered[I.id] === id ? lastHovered : null;
    showHeading(null, known?.[I.name] ?? id.slice(2).toUpperCase());
    // Another object was chosen: it takes the panel from the camera that was on show.
    if (cameraShown) bus.emit("camera:select", null);
    if (raceShown) bus.emit("race:select", null);
    if (hazardShown) bus.emit("hazard:select", null);
    if (infraShown) bus.emit("infra:select", null);
    if (spaceShown) bus.emit("space:select", null);
    if (outbreaksShown) bus.emit("outbreaks:open", null);
    arrange();
    void refresh();
    refreshTimer = window.setInterval(() => void refresh(), REFRESH_MS);
    ageTimer = window.setInterval(showData, 1000);
  }

  bus.on("fleet:hover", (hover) => {
    if (hover) lastHovered = hover.item;
  });
  // A tracked ship (plane) its filter would hide is shown while it is tracked: the panel says so.
  const filtered = byId("details-filtered");
  watch("fleet:counts", (counts) => {
    const hidden = selected !== null && counts.hiddenTracked === selected;
    if (hidden) {
      const words = `Hidden by your ${selected!.startsWith("p:") ? "plane" : "ship"} filter: shown while you track it.`;
      if (filtered.textContent !== words) filtered.textContent = words;
    }
    if (filtered.hidden === hidden) filtered.hidden = !hidden;
  });
  watch("fleet:select", (selection) => {
    if (selection === null || selection.id !== bus.latest("fleet:counts")?.hiddenTracked) filtered.hidden = true;
  });
  watch("fleet:select", (selection) => {
    if (selection === null) close();
    else if (selection.id !== selected) open(selection.id);
    else {
      // The object already tracked, chosen again (a card's row, the map, the search): the panel
      // goes back to it from the camera, race, hazard, port or airport on show (its details are still here).
      if (cameraShown) bus.emit("camera:select", null);
      if (raceShown) bus.emit("race:select", null);
      if (hazardShown) bus.emit("hazard:select", null);
      if (infraShown) bus.emit("infra:select", null);
      if (spaceShown) bus.emit("space:select", null);
      if (outbreaksShown) bus.emit("outbreaks:open", null);
    }
  });
  watch("camera:select", (selection) => {
    cameraShown = selection !== null;
    arrange();
  });
  watch("race:select", (selection) => {
    raceShown = selection !== null;
    arrange();
  });
  watch("hazard:select", (selection) => {
    hazardShown = selection !== null;
    arrange();
  });
  watch("infra:select", (selection) => {
    infraShown = selection !== null;
    arrange();
  });
  watch("country:select", (selection) => {
    countryShown = selection !== null;
    arrange();
  });
  watch("space:select", (selection) => {
    spaceShown = selection !== null;
    arrange();
  });
  watch("outbreaks:open", (selection) => {
    outbreaksShown = selection !== null;
    arrange();
  });
  nearList.addEventListener("click", (event) => {
    const id = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-camera]")?.dataset.camera : undefined;
    if (id) bus.emit("camera:select", { id });
  });
  stop.addEventListener("click", stopFollowing);

  star.addEventListener("click", () => {
    const id = selected;
    if (id === null || star.disabled || starBusy) return;
    const adding = star.getAttribute("aria-pressed") !== "true";
    starBusy = true;
    star.setAttribute("aria-disabled", "true");
    (adding ? api.addFavourite(id) : api.removeFavourite(id)).then(() => {
      starBusy = false;
      star.setAttribute("aria-disabled", String(star.disabled));
      if (selected === id) showStar({ starred: adding, can: true, why: null });
      void refresh();
    }, (error) => {
      starBusy = false;
      star.setAttribute("aria-disabled", String(star.disabled));
      if (selected !== id) return;
      const words = error instanceof EngineSaid && error.sentence ? error.sentence : "Could not reach the engine.";
      showStar(detail?.favourite, words);
    });
  });
  pressStarImpl = () => {
    if (selected === null || panel.hidden || panel.dataset.form !== "object" || star.disabled) return false;
    if (!starBusy) star.click();
    return true;
  };
  // The stars changed elsewhere (the Favourites list, another window): the star follows at once.
  bus.on("favourites", (message) => {
    if (selected === null || starBusy) return;
    if (message.starred.includes(selected) !== (star.getAttribute("aria-pressed") === "true")) void refresh();
  });

  // A click on the destination shows it on the map. The ship stays selected and this panel stays open.
  fields.addEventListener("click", (event) => {
    const go = event.target instanceof Element ? event.target.closest("button#details-dest") : null;
    if (!go || !destination || !detail || selected === null) return;
    const show = placeShowFor(destination, selected, detail.speed_kn);
    if (show) bus.emit("place:show", show);
  });
  bus.on("place:show", showBack);
  destinationImpl = () => (selected === null ? null : fields.querySelector<HTMLButtonElement>("button#details-dest"));
}
