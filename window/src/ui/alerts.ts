// The alert banner at the top of the map: a NEW serious news item (orange or
// red), and every sinking ship, that arrives while the app is open and the
// News layer is on; and a NEW big natural hazard (docs/ARCHITECTURE.md,
// "Natural hazards", "Alerts") while the Hazards layer is on. The rules are in
// docs/ARCHITECTURE.md, "Alerts"; which alerts are new, and how long the
// banner stays, is worked out in alertlogic.ts. A hazard's alert opens its
// card, not the News tab, and is not counted on the News tab. A country whose
// government travel advice RISES to that government's "do not travel" while
// the Travel advice layer is on flashes too (docs/ARCHITECTURE.md, "Travel
// advice", "Alerts"): its alert opens the Travel advice panel on that country.
// A hazard that
// the hazard filter leaves out ("Hazard filters") never flashes, not even
// later when the filter lets it in; one on show leaves the banner when the
// filter changes to leave it out.
//
// It draws the eye and then keeps quiet: three slow flashes of its colour
// (about three seconds; a steady thicker edge instead for those who asked for
// less motion), then a dark banner with a coloured edge. Never a sound. It
// never takes the keyboard, never changes the tab, never moves the map, never
// touches what is tracked or the camera on show: only a click on it does
// anything. Several alerts share ONE banner ("3 new alerts") that opens into
// a short list. Everything in it came from a feed: plain text only.

import {
  ALERT, AlertBook, bannerAdd, bannerDrop, bannerEndsAt, bannerLook, countWords, emptyBanner, FLASH_MS, LIST_AT_MOST,
  moreWords,
} from "../alertlogic";
import type { Banner } from "../alertlogic";
import { alertKey, asBannerAlert as asAdviceAlert, isAdvisoryId } from "../advisorylogic";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { alertPasses, NO_HAZARD_FILTER, nextHazardFacts } from "../hazardfilterlogic";
import type { HazardFacts } from "../hazardfilterlogic";
import { asBannerAlert } from "../hazardlogic";
import { newsAge } from "../newslogic";
import type { NewsAlert } from "../protocol";
import { byId, el, icon } from "./kit";
import { newsInFront, onDock } from "./newstabs";

/** The ages on show are written again this often. */
const AGES_EVERY_MS = 20 * 1000;

let dismiss: () => void = () => { /* not ready yet */ };

/** Puts away every alert of the banner (its cross, or Esc while the keyboard is in it). */
export function dismissAlerts(): void {
  dismiss();
}

/** A natural hazard's alert (its id is "h:..."), not a news item's. */
const isHazard = (id: string | undefined): boolean => id?.startsWith("h:") === true;

/** A rise of a government's travel advice (its id is "a:..."). */
const isAdvice = (id: string | undefined): boolean => isAdvisoryId(id);

/** The sign of an alert that is not a sinking: the hazards' warning sign, travel advice's, or the severity's ping. */
const signOf = (id: string | undefined): string => (isHazard(id) ? "hazards" : isAdvice(id) ? "advice" : "ping");

/** The glyph of an alert: the sinking sign, the hazards' warning sign, travel advice's sign, or the severity's ping. */
function glyphOf(alert: NewsAlert): SVGSVGElement {
  const sign = icon(alert[ALERT.sinking] ? "sinking" : signOf(alert[ALERT.id]));
  sign.classList.add("alert-glyph");
  return sign;
}

const ageOf = (alert: NewsAlert): string => newsAge(engineNow() - alert[ALERT.published]);

export function initAlerts(): void {
  const region = byId("alerts");
  const open = byId<HTMLButtonElement>("alert-open");
  const glyph = byId<SVGUseElement>("alert-glyph-use");
  const title = byId("alert-title");
  const meta = byId("alert-meta");
  const more = byId<HTMLButtonElement>("alert-more");
  const close = byId<HTMLButtonElement>("alert-close");
  const list = byId<HTMLUListElement>("alert-list");

  const book = new AlertBook();
  /** The same for the natural hazards' alerts: their own messages, their own layer. */
  const hazardBook = new AlertBook();
  /** The same for travel advice's rises. */
  const adviceBook = new AlertBook();
  /** The ids each list of the engine holds now: an alert that has left all three goes from the banner. */
  let newsHeld = new Set<string>();
  let hazardHeld = new Set<string>();
  let adviceHeld = new Set<string>();
  let advisoriesOn = false;
  /** The kind and severity of each hazard alert the engine lists or the banner holds (the filter judges by them). */
  let hazardFacts: HazardFacts = new Map();
  let hazardsOn = false;
  let banner: Banner = emptyBanner();
  /** Alerts that came since the News tab was last in front: the tab and the handle count them. */
  let unseen: NewsAlert[] = [];
  let layerOn = false;
  let linkUp = true;
  let flashTimer = 0;
  let quietTimer = 0;
  let expanded = false;

  const alertsOn = (): boolean => bus.latest("state")?.settings.news_alerts !== false;

  function tellTabs(): void {
    const look = bannerLook(unseen);
    bus.emit("news:alerts", { unseen: unseen.length, severity: look.severity, sinking: look.sinking });
  }

  function flash(): void {
    clearTimeout(flashTimer);
    // Off and on again, so that an alert joining a banner that is still flashing starts the three flashes anew.
    region.dataset.flash = "false";
    void region.offsetWidth;
    region.dataset.flash = "true";
    flashTimer = window.setTimeout(() => { region.dataset.flash = "false"; }, FLASH_MS);
  }

  function render(): void {
    const alerts = banner.alerts;
    region.hidden = alerts.length === 0;
    clearTimeout(quietTimer);
    if (alerts.length === 0) {
      expanded = false;
      clearTimeout(flashTimer);
      region.dataset.flash = "false";
      region.dataset.count = "0";
      list.replaceChildren();
      list.hidden = true;
      return;
    }
    const look = bannerLook(alerts);
    region.dataset.severity = String(look.severity);
    region.dataset.sinking = String(look.sinking);
    region.dataset.count = String(look.count);
    const one = alerts.length === 1 ? alerts[0]! : null;
    const sinking = one ? one[ALERT.sinking] : look.sinking;
    glyph.setAttribute("href", `#i-${sinking ? "sinking" : one ? signOf(one[ALERT.id]) : "ping"}`);
    if (one) {
      title.textContent = one[ALERT.title];
      meta.textContent = `${one[ALERT.source]} · ${ageOf(one)}`;
      meta.hidden = false;
      open.dataset.news = one[ALERT.id];
      open.setAttribute("aria-label", `${one[ALERT.title]}. ${one[ALERT.source]}. `
        + (isHazard(one[ALERT.id]) ? "Open its card"
          : isAdvice(one[ALERT.id]) ? "Show it in the Travel advice panel" : "Open in the News tab"));
      expanded = false;
    } else {
      title.textContent = countWords(alerts.length);
      meta.textContent = "";
      meta.hidden = true;
      delete open.dataset.news;
      open.setAttribute("aria-label", `${countWords(alerts.length)}. Show them`);
    }
    more.hidden = one !== null;
    more.setAttribute("aria-expanded", String(expanded));
    more.textContent = expanded ? "Hide" : "Show";
    list.hidden = one !== null || !expanded;
    if (!list.hidden) {
      const rows = alerts.slice(0, LIST_AT_MOST).map((alert) => {
        const row = el("li");
        const choose = el("button", "alert-row");
        choose.type = "button";
        choose.dataset.news = alert[ALERT.id];
        choose.dataset.severity = String(alert[ALERT.severity]);
        choose.dataset.sinking = String(alert[ALERT.sinking]);
        const age = el("span", "alert-row-age", ageOf(alert));
        choose.append(glyphOf(alert), el("span", "alert-row-title", alert[ALERT.title]), age);
        row.append(choose);
        return row;
      });
      const rest = moreWords(alerts.length);
      if (rest) rows.push(el("li", "alert-rest", rest));
      list.replaceChildren(...rows);
    }
    // A banner of warnings only goes by itself; a severe or sinking one stays until dismissed.
    const endsAt = bannerEndsAt(banner);
    if (endsAt !== null) {
      quietTimer = window.setTimeout(() => {
        banner = emptyBanner();
        render();
      }, Math.max(0, endsAt - performance.now()));
    }
  }

  /**
   * A "news" or "hazards" message: which of its alerts are new, and which have left the engine's lists.
   * `may`: whether a new one may flash (the hazard filter's say); every one is remembered as seen all the same.
   */
  function take(alerts: readonly NewsAlert[], from: "news" | "hazards" | "advisories",
    may: (id: string) => boolean = () => true): void {
    const fresh = (from === "news" ? book : from === "hazards" ? hazardBook : adviceBook).take(alerts)
      .filter((alert) => may(alert[ALERT.id]));
    const ids = new Set(alerts.map((alert) => alert[ALERT.id]));
    if (from === "news") newsHeld = ids;
    else if (from === "hazards") hazardHeld = ids;
    else adviceHeld = ids;
    const before = banner;
    // The engine lists an alert for 10 minutes only. A severe or sinking one stays on show
    // (and counted on the News tab) until the owner dismisses it or opens the News tab,
    // however long that takes; a warning goes by itself after 2 minutes anyway.
    const staying = new Set(banner.alerts
      .filter((alert) => alert[ALERT.severity] >= 3 || alert[ALERT.sinking])
      .map((alert) => alert[ALERT.id]));
    banner = bannerDrop(banner, (id) => !newsHeld.has(id) && !hazardHeld.has(id) && !adviceHeld.has(id) && !staying.has(id));
    if (fresh.length) {
      // (A hazard's alert, or travel advice's, is not news: the News tab does not count it.)
      if (from === "news" && !newsInFront()) {
        const counted = new Set(unseen.map((alert) => alert[ALERT.id]));
        unseen = [...fresh.filter((alert) => !counted.has(alert[ALERT.id])), ...unseen];
      }
      // The owner's switch is final: with alerts off, nothing shows (sinking banners included).
      if (alertsOn()) banner = bannerAdd(banner, fresh, performance.now());
    }
    if (banner !== before) {
      render();
      if (fresh.length && alertsOn()) flash();
    }
    tellTabs();
  }

  /** One layer went off: its alerts go from the banner (the other's stay); the news's from the tab too. */
  function clearOf(from: "news" | "hazards" | "advisories"): void {
    const kind = (id: string): string => (isHazard(id) ? "hazards" : isAdvice(id) ? "advisories" : "news");
    banner = bannerDrop(banner, (id) => kind(id) === from);
    if (from === "news") {
      unseen = [];
      newsHeld = new Set();
    } else if (from === "hazards") hazardHeld = new Set();
    else adviceHeld = new Set();
    render();
    tellTabs();
  }

  dismiss = () => {
    if (banner.alerts.length === 0) return;
    const hadKeyboard = region.contains(document.activeElement);
    banner = emptyBanner();
    render();
    if (hadKeyboard) (document.activeElement as HTMLElement | null)?.blur();
  };

  function choose(id: string | undefined): void {
    const alert = banner.alerts.find((one) => one[ALERT.id] === id);
    if (!alert) return;
    banner = bannerDrop(banner, (one) => one === alert[ALERT.id]);
    render();
    // As a choice in the list: the News tab comes to the front on that item; whatever is tracked stays tracked.
    // A natural hazard's alert opens its card instead, and the map eases to it.
    // Travel advice's opens its panel on that country.
    const country = alertKey(alert[ALERT.id]);
    if (isHazard(alert[ALERT.id])) bus.emit("hazard:select", { id: alert[ALERT.id], from: "alert" });
    else if (country) bus.emit("advisory:select", { key: country });
    else bus.emit("news:select", { id: alert[ALERT.id], from: "alert" });
  }

  bus.on("news", (brief) => {
    if (!layerOn || !linkUp) return;
    take(brief.alerts, "news");
  });
  const hazardFilter = () => bus.latest("hazard-filter:set") ?? NO_HAZARD_FILTER;
  bus.on("hazards", (brief) => {
    if (!hazardsOn || !linkUp) return;
    hazardFacts = nextHazardFacts(hazardFacts, new Set(banner.alerts.map((alert) => alert[ALERT.id])), brief.alerts);
    const filter = hazardFilter();
    take(brief.alerts.map(asBannerAlert), "hazards", (id) => alertPasses(filter, hazardFacts.get(id)));
  });
  bus.on("advisories", (brief) => {
    if (!advisoriesOn || !linkUp) return;
    take(brief.alerts.map(asAdviceAlert), "advisories");
  });
  // The hazard filter changed: an alert on show whose hazard it now leaves out goes from the banner.
  // (A news item's alert, or one whose facts are not known, stays.)
  bus.on("hazard-filter:set", (filter) => {
    const next = bannerDrop(banner, (id) => {
      const facts = isHazard(id) ? hazardFacts.get(id) : undefined;
      return facts !== undefined && !alertPasses(filter, facts);
    });
    if (next === banner) return;
    banner = next;
    render();
  });
  bus.on("state", (state) => {
    const on = state.layers.news === true;
    if (on !== layerOn) {
      layerOn = on;
      // On: the next message only primes; off: nothing of the news is kept.
      book.restart();
      if (!on) clearOf("news");
    }
    const hazards = state.layers.hazards === true;
    if (hazards !== hazardsOn) {
      hazardsOn = hazards;
      hazardBook.restart();
      if (!hazards) clearOf("hazards");
    }
    const advisories = state.layers.advisories === true;
    if (advisories !== advisoriesOn) {
      advisoriesOn = advisories;
      adviceBook.restart();
      if (!advisories) clearOf("advisories");
    }
    // Alerts switched off: a banner on show is put away (the tab still counts).
    if (!alertsOn() && banner.alerts.length) {
      banner = emptyBanner();
      render();
    }
  });
  bus.on("net:link", ({ up }) => {
    // Back after the link was down: what the engine lists now may have come meanwhile, unseen; it only primes.
    if (up && !linkUp) {
      book.restart();
      hazardBook.restart();
      adviceBook.restart();
    }
    linkUp = up;
  });
  // The News tab in front: everything there is seen.
  onDock(() => {
    if (newsInFront() && unseen.length) {
      unseen = [];
      tellTabs();
    }
  });

  open.addEventListener("click", () => {
    if (banner.alerts.length === 1) choose(banner.alerts[0]![ALERT.id]);
    else {
      expanded = !expanded;
      render();
    }
  });
  more.addEventListener("click", () => {
    expanded = !expanded;
    render();
  });
  list.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-news]") : null;
    if (row) choose(row.dataset.news);
  });
  close.addEventListener("click", () => dismiss());
  region.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // Esc in the banner puts it away and does nothing else (see shortcuts.ts).
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });

  window.setInterval(() => {
    if (region.hidden) return;
    const one = banner.alerts.length === 1 ? banner.alerts[0]! : null;
    if (one) meta.textContent = `${one[ALERT.source]} · ${ageOf(one)}`;
    for (const row of list.querySelectorAll<HTMLElement>(".alert-row")) {
      const alert = banner.alerts.find((each) => each[ALERT.id] === row.dataset.news);
      const age = row.querySelector(".alert-row-age");
      if (alert && age) age.textContent = ageOf(alert);
    }
  }, AGES_EVERY_MS);

  render();
  tellTabs();
}
