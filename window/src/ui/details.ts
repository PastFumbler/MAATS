// The docked details panel: opens when a ship or plane is selected, asks the
// engine for its full record and keeps that fresh until the selection is let go.
// The same panel shows a camera (camerapanel.ts fills that form in); while it
// does, the ship or plane stays tracked underneath and comes back afterwards.
// At its top stands one photo of the ship or plane (photo.ts), asked for once
// per opening and only after the words are in: a slow photo delays nothing.
// While the News layer is on the panel has two tabs (newstabs.ts): this is
// the "Details" one, and whether the panel is open is decided there.

import { api } from "../api";
import { bus } from "../bus";
import { I, type Item, type ObjectDetail } from "../protocol";
import { MODE_WORDS } from "../camlogic";
import { ago, className, distance, kindIcon, kindName, latitude, longitude, secondsSince } from "./format";
import { byId, el, fillPairs, fillProse, watch } from "./kit";
import { setDetailsShown } from "./newstabs";
import { initPhoto } from "./photo";

/** The row in which the engine names whose data this is. It is a sentence, not a value. */
const CREDIT_ROW = "Data credit";

const REFRESH_MS = 3000;

/** Lets go of whatever is being followed. The panel closes itself on the event. */
export function stopFollowing(): void {
  if (bus.latest("fleet:select")) bus.emit("fleet:select", null);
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
  const photo = initPhoto();

  /** A camera is on show in the panel, in place of the ship or plane. */
  let cameraShown = false;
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
    panel.dataset.form = cameraShown ? "camera" : "object";
    setDetailsShown(cameraShown || selected !== null);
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

  function showDetail(record: ObjectDetail): void {
    detail = record;
    showHeading(record.kind, record.name ?? record.id.slice(2).toUpperCase(), record.cls ?? null);
    fillPairs(fields, record.fields.filter(([label]) => label !== CREDIT_ROW));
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

  function close(): void {
    selected = null;
    detail = null;
    photoAsked = false;
    photo.clear();
    clearInterval(refreshTimer);
    clearInterval(ageTimer);
    arrange();
  }

  function open(id: string): void {
    close();
    selected = id;
    for (const list of [fields, position, data]) {
      list.replaceChildren();
      delete list.dataset.rows;
    }
    fillProse(credit, "");
    credit.hidden = true;
    showNear([]);
    showNotice("");
    photo.wait();
    const known = lastHovered && lastHovered[I.id] === id ? lastHovered : null;
    showHeading(null, known?.[I.name] ?? id.slice(2).toUpperCase());
    // Another object was chosen: it takes the panel from the camera that was on show.
    if (cameraShown) bus.emit("camera:select", null);
    arrange();
    void refresh();
    refreshTimer = window.setInterval(() => void refresh(), REFRESH_MS);
    ageTimer = window.setInterval(showData, 1000);
  }

  bus.on("fleet:hover", (hover) => {
    if (hover) lastHovered = hover.item;
  });
  watch("fleet:select", (selection) => {
    if (selection === null) close();
    else if (selection.id !== selected) open(selection.id);
  });
  watch("camera:select", (selection) => {
    cameraShown = selection !== null;
    arrange();
  });
  nearList.addEventListener("click", (event) => {
    const id = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-camera]")?.dataset.camera : undefined;
    if (id) bus.emit("camera:select", { id });
  });
  byId("details-stop").addEventListener("click", stopFollowing);
}
