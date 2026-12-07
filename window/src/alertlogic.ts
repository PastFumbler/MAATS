// Which news alerts flash, and how long the banner stays: plain reckoning, no
// page. The rules are those of docs/ARCHITECTURE.md, "Alerts". Kept apart so
// that they can be tested without a browser.
//
// The engine lists the serious items that ARRIVED while the News layer was
// on. The window shows an alert only when it turns up in a later message than
// the first one after the layer went on (or the page loaded, or the link came
// back): what was already there when one looked is not news to flash about.

import type { NewsAlert } from "./protocol";

/** How long a new alert flashes, in milliseconds (three flashes of one second). */
export const FLASH_MS = 3000;
/** A banner of warnings only (orange) goes by itself this long after its newest alert came. */
export const ALERT_QUIET_MS = 2 * 60 * 1000;
/** The list under a banner of several shows at most this many rows, then "and N more". */
export const LIST_AT_MOST = 5;
/** An AlertBook remembers at most this many ids; the oldest are forgotten first (the engine never lists one twice). */
export const SEEN_AT_MOST = 2000;

const A = { id: 0, severity: 1, kind: 2, title: 3, source: 4, published: 5, seen: 6, sinking: 7, lat: 8, lon: 9 } as const;
export { A as ALERT };

/** What the window remembers of the alerts it has been told about. */
export class AlertBook {
  private readonly seen = new Set<string>();
  private primed = false;

  /** How many ids it remembers (for the tests). */
  get remembered(): number {
    return this.seen.size;
  }

  /** The layer went on, the page loaded or the link came back: the next message's alerts are only remembered. */
  restart(): void {
    this.primed = false;
  }

  /**
   * The alerts of a message that arrived while the layer is on. Gives the
   * ones to show: those not seen before, never any of the first message.
   */
  take(alerts: readonly NewsAlert[]): NewsAlert[] {
    const fresh = this.primed ? alerts.filter((alert) => !this.seen.has(alert[A.id])) : [];
    for (const alert of alerts) {
      // Seen again: it moves to the newest end, so that what the engine still lists is never forgotten.
      this.seen.delete(alert[A.id]);
      this.seen.add(alert[A.id]);
    }
    for (const id of this.seen) {
      if (this.seen.size <= SEEN_AT_MOST) break;
      this.seen.delete(id);
    }
    this.primed = true;
    return fresh;
  }
}

/** The one banner: its alerts (sinkings and severe first, then newest first), and when each came (window clock, ms). */
export interface Banner { alerts: NewsAlert[]; cameAt: Map<string, number>; }

export const emptyBanner = (): Banner => ({ alerts: [], cameAt: new Map() });

/** 0 for a sinking or a severe (red) alert, 1 for the others: the gravest come first. */
const graveness = (alert: NewsAlert): number => (alert[A.sinking] || alert[A.severity] >= 3 ? 0 : 1);

/**
 * Sinkings and severe alerts first, then the others; newest first within each.
 * REVIEWED: newest first alone put a red alert below an orange one in the list.
 */
const graveFirst = (alerts: NewsAlert[]): NewsAlert[] =>
  alerts.sort((a, b) => graveness(a) - graveness(b) || b[A.seen] - a[A.seen] || (a[A.id] < b[A.id] ? -1 : 1));

/** The banner with new alerts joining it. */
export function bannerAdd(banner: Banner, fresh: readonly NewsAlert[], nowMs: number): Banner {
  if (fresh.length === 0) return banner;
  const cameAt = new Map(banner.cameAt);
  const held = new Set(banner.alerts.map((alert) => alert[A.id]));
  const alerts = [...banner.alerts];
  for (const alert of fresh) {
    if (held.has(alert[A.id])) continue;
    alerts.push(alert);
    cameAt.set(alert[A.id], nowMs);
  }
  return { alerts: graveFirst(alerts), cameAt };
}

/** The banner without some alerts (opened, or no longer in the engine's list). */
export function bannerDrop(banner: Banner, gone: (id: string) => boolean): Banner {
  const alerts = banner.alerts.filter((alert) => !gone(alert[A.id]));
  if (alerts.length === banner.alerts.length) return banner;
  const cameAt = new Map([...banner.cameAt].filter(([id]) => !gone(id)));
  return { alerts, cameAt };
}

/** A banner that holds a severe or a sinking alert stays until dismissed. */
export function staysUntilDismissed(banner: Banner): boolean {
  return banner.alerts.some((alert) => alert[A.severity] >= 3 || alert[A.sinking]);
}

/** When (window clock, ms) a banner of warnings only goes by itself; null when it stays, or is empty. */
export function bannerEndsAt(banner: Banner): number | null {
  if (banner.alerts.length === 0 || staysUntilDismissed(banner)) return null;
  const newest = Math.max(...banner.alerts.map((alert) => banner.cameAt.get(alert[A.id]) ?? 0));
  return newest + ALERT_QUIET_MS;
}

/** How the banner looks: the highest severity, whether a sinking is among them (its colour wins), how many. */
export function bannerLook(alerts: readonly NewsAlert[]): { severity: 0 | 2 | 3; sinking: boolean; count: number } {
  let severity: 0 | 2 | 3 = 0;
  for (const alert of alerts) if (alert[A.severity] >= 3) severity = 3; else if (alert[A.severity] >= 2 && severity < 2) severity = 2;
  // A sinking is serious whatever the engine called it.
  const sinking = alerts.some((alert) => alert[A.sinking]);
  if (sinking && severity === 0) severity = 2;
  return { severity, sinking, count: alerts.length };
}

/** "3 new alerts". */
export function countWords(count: number): string {
  return count === 1 ? "1 new alert" : `${count} new alerts`;
}

/** "and 2 more" under a list cut at LIST_AT_MOST rows; "" when all are shown. */
export function moreWords(count: number): string {
  return count > LIST_AT_MOST ? `and ${count - LIST_AT_MOST} more` : "";
}
