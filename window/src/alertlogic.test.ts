// Tests of which news alerts flash and how long the banner stays. Run with "npm test".
// Every headline and publisher here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALERT_QUIET_MS, AlertBook, bannerAdd, bannerDrop, bannerEndsAt, bannerLook, countWords, emptyBanner, LIST_AT_MOST,
  moreWords, staysUntilDismissed,
} from "./alertlogic";
import { cleanAlerts } from "./newslogic";
import type { NewsAlert } from "./protocol";

const id = (n: number): string => `n:fake-press:${n.toString(16).padStart(12, "0")}`;

function alert(n: number, severity: 0 | 1 | 2 | 3 = 2, sinking = false, seen = 1764600000 + n): NewsAlert {
  return [id(n), severity, "press", `Test warning ${n}: dock workers walk out at the Port of Example`,
    "Example Shipping Daily", seen - 30, seen, sinking, 51.2, 4.4];
}

test("nothing of the first message after the layer went on flashes; what comes later does, once", () => {
  const book = new AlertBook();
  assert.deepEqual(book.take([alert(1), alert(2)]), [], "the first message only primes");
  assert.deepEqual(book.take([alert(3), alert(1), alert(2)]).map((one) => one[0]), [id(3)]);
  assert.deepEqual(book.take([alert(3), alert(1)]), [], "an alert is shown once");
  book.restart();
  assert.deepEqual(book.take([alert(4), alert(3)]), [], "after a restart the first message primes again");
  assert.deepEqual(book.take([alert(5), alert(4)]).map((one) => one[0]), [id(5)]);
  // An empty first message primes too: what comes after it is new.
  const fresh = new AlertBook();
  assert.deepEqual(fresh.take([]), []);
  assert.deepEqual(fresh.take([alert(6)]).map((one) => one[0]), [id(6)]);
});

test("a restart keeps what was seen: an earlier alert listed again after it never flashes", () => {
  const book = new AlertBook();
  book.take([alert(1)]);
  book.take([alert(2), alert(1)]);
  book.restart();
  assert.deepEqual(book.take([]), [], "the first message after the restart primes");
  assert.deepEqual(book.take([alert(2), alert(1)]), [], "the earlier alerts are still remembered");
  assert.equal(book.remembered, 2);
  assert.deepEqual(book.take([alert(3), alert(2)]).map((one) => one[0]), [id(3)]);
});

test("one banner gathers the alerts, newest first, and lets them go", () => {
  let banner = bannerAdd(emptyBanner(), [alert(1)], 1000);
  banner = bannerAdd(banner, [alert(3), alert(2), alert(1)], 2000);
  assert.deepEqual(banner.alerts.map((one) => one[0]), [id(3), id(2), id(1)]);
  assert.equal(banner.cameAt.get(id(1)), 1000, "an alert keeps the moment it first came");
  banner = bannerDrop(banner, (one) => one === id(2));
  assert.deepEqual(banner.alerts.map((one) => one[0]), [id(3), id(1)]);
  assert.equal(banner.cameAt.has(id(2)), false);
  const same = bannerDrop(banner, () => false);
  assert.equal(same, banner, "nothing dropped: the same banner");
});

test("in the list, sinkings and severe alerts come before warnings, newest first within each", () => {
  // REVIEWED: newest first alone put the red alert last, under an orange one.
  const banner = bannerAdd(emptyBanner(), [alert(1, 3), alert(2, 2, true), alert(3, 2), alert(4, 3), alert(5, 2)], 1000);
  assert.deepEqual(banner.alerts.map((one) => one[0]), [id(4), id(2), id(1), id(5), id(3)]);
});

test("warnings only go after two minutes; a severe or a sinking alert stays until dismissed", () => {
  const orange = bannerAdd(emptyBanner(), [alert(1, 2)], 5000);
  assert.equal(staysUntilDismissed(orange), false);
  assert.equal(bannerEndsAt(orange), 5000 + ALERT_QUIET_MS);
  const later = bannerAdd(orange, [alert(2, 2)], 65000);
  assert.equal(bannerEndsAt(later), 65000 + ALERT_QUIET_MS, "counted from the newest alert");
  const red = bannerAdd(orange, [alert(3, 3)], 9000);
  assert.equal(bannerEndsAt(red), null);
  const sinking = bannerAdd(emptyBanner(), [alert(4, 2, true)], 9000);
  assert.equal(bannerEndsAt(sinking), null);
  assert.equal(bannerEndsAt(emptyBanner()), null);
});

test("the banner's look: the highest severity, and the sinking colour wins", () => {
  assert.deepEqual(bannerLook([alert(1, 2)]), { severity: 2, sinking: false, count: 1 });
  assert.deepEqual(bannerLook([alert(1, 2), alert(2, 3)]), { severity: 3, sinking: false, count: 2 });
  assert.deepEqual(bannerLook([alert(1, 2), alert(2, 1, true)]), { severity: 2, sinking: true, count: 2 });
  assert.deepEqual(bannerLook([alert(1, 0, true)]), { severity: 2, sinking: true, count: 1 });
  assert.deepEqual(bannerLook([]), { severity: 0, sinking: false, count: 0 });
  assert.equal(countWords(1), "1 new alert");
  assert.equal(countWords(3), "3 new alerts");
  assert.equal(moreWords(LIST_AT_MOST), "");
  assert.equal(moreWords(LIST_AT_MOST + 2), "and 2 more");
});

test("alerts are checked on arrival", () => {
  const good = alert(1);
  assert.deepEqual(cleanAlerts([good]), [good]);
  assert.deepEqual(cleanAlerts("nothing"), []);
  const bad: unknown[] = [
    ["n:bad", 2, "press", "t", "s", 1, 2, false, null, null],
    [id(2), 2, "rumour", "t", "s", 1, 2, false, null, null],
    [id(3), 2, "press", "", "s", 1, 2, false, null, null],
    [id(4), 2, "press", "t", "s", "soon", 2, false, null, null],
    [id(5), 2, "press", "t", "s", 1, null, false, null, null],
    { id: id(6) },
  ];
  assert.deepEqual(cleanAlerts(bad), []);
  const odd = cleanAlerts([[id(7), 9, "alert", "x".repeat(300), 42, 1, 2, "yes", 95, 10]])[0]!;
  assert.equal(odd[1], 3);
  assert.equal(odd[3].length, 120, "the title is cut like a pin's");
  assert.equal(odd[4], "Unnamed source");
  assert.equal(odd[7], false, "only true is true");
  assert.deepEqual([odd[8], odd[9]], [null, null], "no half or impossible positions");
  assert.equal(cleanAlerts([alert(1), alert(1)]).length, 1, "no twins");
  assert.equal(cleanAlerts(Array.from({ length: 30 }, (_, n) => alert(n + 1))).length, 20);
});
