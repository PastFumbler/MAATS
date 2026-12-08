// The ring menu of a camera group (docs/ARCHITECTURE.md, "Cameras close
// together: groups"). Where cameras lie too close on the map to be pointed at
// one by one, the map side draws one group marker and says so here
// ("camera:group"): a small ring of round buttons opens round it, one per
// camera (one per mast where several views share one), with its name beside
// it. Up to eight stand in the ring; with more, seven and "+N more", which
// opens a short list. Picking one shows that camera, exactly as a click on a
// single camera does ("camera:select").
//
// How the ring looks, where it goes, and when it opens and closes is shared
// with the ring of hazards and news close together (ui/ringmenu.ts). What is
// the cameras' own is here: the glyph of each camera in the colour of its
// kind (crimson for one that plays live here), its words, and the names
// asked for where a marker came without one.

import { api } from "../api";
import { bus } from "../bus";
import { entryWords, groupWords } from "../camgrouplogic";
import type { CameraGroupView, RingEntry } from "../camgrouplogic";
import { cameraColour, playsLive } from "../camlogic";
import type { CameraMode } from "../protocol";
import { icon, watch } from "./kit";
import { createRingMenu } from "./ringmenu";

/** Names asked for at once, at most (most markers carry their name; these are the others). */
const NAMES_ASKED_AT_MOST = 24;
const NAMES_KEPT = 2000;

const GLYPH_OF: Record<CameraMode, string> = { image: "cam-picture", hls: "cam-video", youtube: "cam-video", link: "cam-link" };

let shut: (fromEscape: boolean) => boolean = () => false;

/** Esc: closes the ring menu if it is open (the keyboard goes back to the group's stop). True if it was. */
export function closeCameraRing(): boolean {
  return shut(true);
}

export function initCameraGroups(): void {
  const names = new Map<string, string>();
  const nameOf = (entry: RingEntry): string | null => names.get(entry.id) || entry.name || null;
  const chosenId = (): string | null => bus.latest("camera:select")?.id ?? null;

  const menu = createRingMenu<CameraGroupView, RingEntry>({
    ids: { keys: "camera-group-keys", ring: "camera-ring", line: "camera-ring-line", more: "camera-ring-more", moreList: "camera-ring-more-list" },
    stopClass: "camera-group-key",
    dataKey: "camera",
    entries: (group) => group.cameras,
    idOf: (entry) => entry.id,
    labelOf: (entry) => ({ name: nameOf(entry), kind: entry.kind }),
    words: (entry) => entryWords({ ...entry, name: nameOf(entry) }),
    // The camera's glyph in the colour of its kind (crimson for one that plays live here).
    dress: (disc, item, entry) => {
      const colour = cameraColour(entry.kind, entry.mode);
      disc.style.color = `rgb(${colour.join(" ")})`;
      if (playsLive(entry.mode)) item.dataset.live = "true";
      disc.append(icon(GLYPH_OF[entry.mode] ?? "cam-link"));
    },
    countOf: (entry) => entry.count,
    groupWords: (group) => groupWords(group.count),
    chosenWords: ", the camera on show among them",
    moreWords: (rest) => `${rest.length} more cameras here`,
    isChosen: (entry) => entry.id === chosenId(),
    pick: (entry) => bus.emit("camera:select", { id: entry.id }),
    closed: () => bus.emit("camera:group", null),
    openFromKey: (group) => bus.emit("camera:group", { ...group, via: "key" }),
    askNames: (entries, renamed) => {
      const missing = entries.filter((entry) => !nameOf(entry) && !names.has(entry.id)).slice(0, NAMES_ASKED_AT_MOST);
      if (missing.length === 0) return;
      void Promise.allSettled(missing.map((entry) => api.getCamera(entry.id).then((detail) => {
        if (names.size >= NAMES_KEPT) names.clear();
        names.set(entry.id, detail.name ?? "");
      }))).then(renamed);
    },
  });
  shut = menu.shut;

  // What the map side says.
  watch("camera:group", (next) => {
    if (next) menu.show(next);
    else menu.hide();
  });
  watch("camera:groups", ({ groups }) => menu.setGroups(groups));
  // The camera on show changed: the ring marks it (and the group may close: a camera was picked elsewhere).
  bus.on("camera:select", () => menu.redraw());
}
