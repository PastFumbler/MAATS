// Tests of the races reckoning: the checking of what arrives (hostile input
// too), the markers (one per track and weekend, across the 180 degree line),
// the tags, the looks of each state, and the words in two time zones. Run
// with "npm test". Every race, track and address here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkedWords, cleanNext, cleanRace, cleanRaces, daysUntil, daysWords, dayWords, eventDaysWords, isDay, kmBetween, labelOf, looksOf,
  noteWords, pulseAt, RACES_AT_MOST, readWords, sessionRows, SESSIONS_AT_MOST, spotsOf, statusWords, switchWords, tagOf,
  timeWords, watchOffer, whenWords, whereWords,
} from "./raceslogic";
import type { Race, SourceStatus } from "./protocol";

const HELSINKI = "Europe/Helsinki";
const LOS_ANGELES = "America/Los_Angeles";
/** Sunday 6 December 2026, 13:00 UTC (15:00 in Helsinki, 05:00 in Los Angeles). */
const RACE_START = Date.UTC(2026, 11, 6, 13, 0) / 1000;
const HOUR = 3600, DAY = 86400;

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "r:fake-races:test-gp", series: "f1", tag: "F1", series_name: "Formula 1", kind: "circuit",
    name: "Test Grand Prix", place: "Testring Nord", country: "Testland", lat: 52, lon: 9, located: "source",
    first_day: "2026-12-04", last_day: "2026-12-06",
    start: RACE_START - 2 * DAY, end: RACE_START + 2 * HOUR,
    sessions: [
      { name: "Practice 1", kind: "practice", start: RACE_START - 2 * DAY, minutes: 60 },
      { name: "Qualifying", kind: "qualifying", start: RACE_START - DAY, minutes: 60 },
      { name: "Race", kind: "race", start: RACE_START, minutes: 120 },
    ],
    status: "confirmed", state: "weekend", on_now: null, stream: null,
    credit: "Calendar: made-up data", credit_link: "https://calendar.example.org/", source_id: "fake-races",
    read_at: RACE_START - 3 * DAY, checked: null, ...more,
  };
}

const race = (more: Record<string, unknown> = {}): Race => {
  const made = cleanRace(raw(more));
  assert.ok(made, "the made-up race was not taken");
  return made;
};

const source = (id: string, state: SourceStatus["state"]): SourceStatus => ({
  id, label: id, kind: "races", state, detail: "", count: 0, age: null, credit: "", link: "", credit_detail: "",
});

// ---------------------------------------------------------------- checking

test("a race in the contract's shape is taken as it is", () => {
  const made = race();
  assert.equal(made.id, "r:fake-races:test-gp");
  assert.equal(made.sessions.length, 3);
  assert.equal(made.credit_link, "https://calendar.example.org/");
  assert.equal(made.source_id, "fake-races");
});

test("hostile or broken races are refused, each alone", () => {
  for (const bad of [
    { id: "r:fake-races:Has Caps" }, { id: "n:fake-races:test" }, { id: "r::x" }, { id: 7 },
    { name: "" }, { name: "   " }, { tag: "" }, { series: "F 1" },
    { lat: 91 }, { lon: -181 }, { lat: Number.NaN }, { lat: "52" }, { lon: Infinity },
    { start: "soon" }, { end: RACE_START - 3 * DAY },
    { first_day: "2026-02-30" }, { last_day: "2026-12-03" }, { first_day: "4 Dec" },
    { state: "live" }, { state: null },
  ]) {
    assert.equal(cleanRace(raw(bad)), null, `taken: ${JSON.stringify(bad)}`);
  }
  assert.equal(cleanRace(null), null);
  assert.equal(cleanRace("r:fake-races:x"), null);
  assert.deepEqual(cleanRaces("nothing"), []);
  assert.deepEqual(cleanRaces({ races: [] }), []);
});

test("markup stays words, control characters go, long words are cut, an address that is not https is dropped", () => {
  const made = race({
    name: "<img src=x onerror=alert(1)>\u0000 Grand\nPrix", place: "x".repeat(300), credit_link: "javascript:alert(1)",
    country: 5, on_now: { name: "Race" },
  });
  assert.equal(made.name, "<img src=x onerror=alert(1)> Grand Prix");
  assert.equal(made.place?.length, 80);
  assert.equal(made.credit_link, null);
  assert.equal(made.country, null);
  assert.equal(made.on_now, null);
  assert.equal(race({ credit_link: "http://calendar.example.org/" }).credit_link, null);
});

test("sessions: bad ones are dropped, the rest put in time order, at most fifteen", () => {
  const made = race({
    sessions: [
      { name: "Race", kind: "race", start: RACE_START, minutes: 120 },
      { name: "Warm-up", kind: "warm", start: RACE_START - HOUR, minutes: 15 },
      { name: "", kind: "race", start: RACE_START, minutes: 10 },
      { name: "Broken", kind: "race", start: "noon", minutes: 10 },
      { name: "Endless", kind: "race", start: RACE_START, minutes: 99999 },
      "Qualifying",
    ],
  });
  assert.deepEqual(made.sessions.map((session) => [session.name, session.kind]), [["Warm-up", "practice"], ["Race", "race"]]);
  const many = Array.from({ length: 40 }, (_, n) => ({ name: `Practice ${n}`, kind: "practice", start: RACE_START + n * HOUR, minutes: 30 }));
  assert.equal(race({ sessions: many }).sessions.length, SESSIONS_AT_MOST);
  assert.deepEqual(race({ sessions: "none" }).sessions, []);
});

test("a cancelled event is never 'now' and its stream never opens", () => {
  const made = race({
    status: "cancelled", state: "now", on_now: "Race",
    stream: { channel: "Example GT", free: "races", open: true, blocked_in: null, site: "www.youtube.com" },
  });
  assert.equal(made.state, "weekend");
  assert.equal(made.on_now, null);
  assert.equal(made.stream?.open, false);
  assert.equal(watchOffer(made)?.enabled, false);
  assert.equal(race({ status: "maybe" }).status, "confirmed");
});

test("the stream holds no address and is checked", () => {
  const made = race({ stream: { channel: "Example GT", free: "races", open: true, blocked_in: "USA", site: "www.youtube.com",
    url: "https://www.youtube.com/@x/live" } });
  assert.deepEqual(made.stream, { channel: "Example GT", free: "races", open: true, blocked_in: "USA", site: "www.youtube.com" });
  assert.equal(race({ stream: { channel: "Example GT", free: "always", open: true } }).stream, null);
  assert.equal(race({ stream: { channel: "", free: "races", open: true } }).stream, null);
  assert.equal(race({ stream: { channel: "Example GT", free: "races", open: "yes" } }).stream?.open, false);
});

test("cleanRaces: each id once, at most 200, in the order of their start", () => {
  const list = [raw({ id: "r:fake-races:b", start: RACE_START, end: RACE_START + 1 }),
    raw({ id: "r:fake-races:a", start: RACE_START, end: RACE_START + 1 }),
    raw({ id: "r:fake-races:b", name: "Again" }),
    raw({ id: "r:fake-races:early" })];
  assert.deepEqual(cleanRaces(list).map((one) => one.id), ["r:fake-races:early", "r:fake-races:a", "r:fake-races:b"]);
  const crowd = Array.from({ length: 500 }, (_, n) => raw({ id: `r:fake-races:n${n}` }));
  assert.equal(cleanRaces(crowd).length, RACES_AT_MOST);
});

test("the next event and the days", () => {
  assert.deepEqual(cleanNext({ id: "r:fake-races:opener", name: "Test Season Opener", tag: "F1", start: RACE_START, x: 1 }),
    { id: "r:fake-races:opener", name: "Test Season Opener", tag: "F1", start: RACE_START, first_day: null });
  assert.equal(cleanNext({ id: "r:fake-races:opener", name: "x", tag: "WRC", start: 1, first_day: "2027-01-21" })!.first_day, "2027-01-21");
  assert.equal(cleanNext({ id: "r:fake-races:opener", name: "x", tag: "WRC", start: 1, first_day: "21 Jan" })!.first_day, null);
  assert.equal(cleanNext({ id: "opener", name: "x", start: 1 }), null);
  assert.equal(cleanNext(null), null);
  assert.ok(isDay("2028-02-29"));
  assert.ok(!isDay("2027-02-29"));
  assert.equal(race({ checked: "yesterday" }).checked, null);
});

// ---------------------------------------------------------------- markers

test("tags: one, joined, and with more than three the first and how many more", () => {
  assert.equal(tagOf([{ tag: "F1" }]), "F1");
  assert.equal(tagOf([{ tag: "F1" }, { tag: "F2" }]), "F1 · F2");
  // In the order of the series table, whichever comes first.
  assert.equal(tagOf([{ tag: "F2" }, { tag: "F1" }]), "F1 · F2");
  assert.equal(tagOf([{ tag: "GT4" }, { tag: "Other" }, { tag: "GT3" }]), "GT3 · GT4 · Other");
  assert.equal(tagOf([{ tag: "GT3" }, { tag: "GT3" }, { tag: "GT4" }]), "GT3 · GT4");
  assert.equal(tagOf([{ tag: "F1" }, { tag: "F2" }, { tag: "F3" }]), "F1 · F2 · F3");
  assert.equal(tagOf([{ tag: "F1" }, { tag: "F2" }, { tag: "F3" }, { tag: "F1A" }]), "F1 +3");
  assert.equal(labelOf({ tag: "F1 · F2", state: "now" }), "F1 · F2 · NOW");
  assert.equal(labelOf({ tag: "WEC", state: "upcoming" }), "WEC");
});

test("one marker per track and weekend; the same track another weekend is another marker", () => {
  const f1 = race({ id: "r:fake-races:f1", state: "weekend" });
  const f2 = race({ id: "r:fake-races:f2", tag: "F2", lat: 52.003, lon: 9.004, state: "now", on_now: "Feature race" });
  const later = race({ id: "r:fake-races:later", first_day: "2026-12-18", last_day: "2026-12-20", state: "upcoming" });
  const far = race({ id: "r:fake-races:far", tag: "WEC", lat: 52.02, lon: 9, state: "weekend" });
  const spots = spotsOf([f1, f2, later, far]);
  assert.equal(spots.length, 3);
  const joined = spots.find((spot) => spot.races.length === 2)!;
  // "now" first: the marker shows the most pressing state; its tag is in the order of the series table.
  assert.deepEqual(joined.races.map((one) => one.id), ["r:fake-races:f2", "r:fake-races:f1"]);
  assert.equal(joined.state, "now");
  assert.equal(joined.tag, "F1 · F2");
  assert.equal(joined.key, "r:fake-races:f2");
  assert.ok(spots.some((spot) => spot.key === "r:fake-races:later"));
  assert.ok(kmBetween(52, 9, 52.02, 9) > 1);
});

test("the 180 degree line: two races either side of it, 400 m apart, share a marker", () => {
  const east = race({ id: "r:fake-races:east", lat: -17.7, lon: 179.999 });
  const west = race({ id: "r:fake-races:west", tag: "F2", lat: -17.7, lon: -179.9975 });
  assert.ok(kmBetween(-17.7, 179.999, -17.7, -179.9975) < 1);
  const spots = spotsOf([east, west]);
  assert.equal(spots.length, 1);
  assert.equal(spots[0]!.races.length, 2);
  assert.equal(spotsOf([]).length, 0);
});

test("a race with no point is kept in the list and has no marker", () => {
  // An automatic round the calendar gives no point (it wrote 0, 0; 4 December 2026): the engine sends null.
  const nowhere = race({ id: "r:fake-races:nowhere", lat: null, lon: null });
  assert.equal(nowhere.lat, null);
  assert.equal(nowhere.lon, null);
  const placed = race({ id: "r:fake-races:placed" });
  assert.deepEqual(cleanRaces([raw({ id: "r:fake-races:nowhere", lat: null, lon: null }), raw()]).map((one) => one.id),
    ["r:fake-races:nowhere", "r:fake-races:test-gp"]);
  const spots = spotsOf([nowhere, placed]);
  assert.deepEqual(spots.map((spot) => spot.key), ["r:fake-races:placed"]);
  assert.equal(spotsOf([nowhere]).length, 0);
  // Only both null means "no point": one of them null, or anything else, is still refused.
  for (const bad of [{ lat: null }, { lon: null }, { lat: null, lon: 9 }, { lat: undefined, lon: undefined }]) {
    assert.equal(cleanRace(raw(bad)), null, `taken: ${JSON.stringify(bad)}`);
  }
});

test("looks: faded upcoming, bright weekend with a still ring, green pulse now, faded done with a tick", () => {
  assert.deepEqual(looksOf("upcoming"), { opacity: 0.55, ring: "none", tick: false });
  assert.deepEqual(looksOf("weekend"), { opacity: 1, ring: "still", tick: false });
  assert.deepEqual(looksOf("now"), { opacity: 1, ring: "pulse", tick: false });
  assert.deepEqual(looksOf("done"), { opacity: 0.45, ring: "none", tick: true });
  const early = pulseAt(100), late = pulseAt(1900);
  assert.ok(early.grow < late.grow && early.alpha > late.alpha);
  assert.deepEqual(pulseAt(-100), pulseAt(1900));
});

// ---------------------------------------------------------------- words, in two time zones

test("times are the PC's own: the same moment in Helsinki and in Los Angeles", () => {
  assert.equal(timeWords(RACE_START, HELSINKI), "15:00");
  assert.equal(timeWords(RACE_START, LOS_ANGELES), "05:00");
  assert.equal(dayWords(RACE_START, HELSINKI), "Sun 6 Dec");
  // Late in the evening UTC is the next morning in Helsinki and the same afternoon in Los Angeles.
  const late = Date.UTC(2026, 11, 5, 23, 30) / 1000;
  assert.equal(dayWords(late, HELSINKI), "Sun 6 Dec");
  assert.equal(dayWords(late, LOS_ANGELES), "Sat 5 Dec");
  assert.equal(daysUntil(late, late - 2 * HOUR, HELSINKI), 1);
  assert.equal(daysUntil(late, late - 2 * HOUR, LOS_ANGELES), 0);
});

test("the hover's words for each state", () => {
  const onNow = race({ state: "now", on_now: "Race" });
  assert.equal(whenWords(onNow, RACE_START + 20 * 60, HELSINKI), "Scheduled now: Race, started 15:00");
  assert.equal(whenWords(onNow, RACE_START + 20 * 60, LOS_ANGELES), "Scheduled now: Race, started 05:00");
  const weekend = race({ state: "weekend" });
  assert.equal(whenWords(weekend, RACE_START - DAY - HOUR, HELSINKI), "Next: Qualifying, Sat 5 Dec 15:00");
  assert.equal(whenWords(weekend, RACE_START - DAY - HOUR, LOS_ANGELES), "Next: Qualifying, Sat 5 Dec 05:00");
  assert.equal(whenWords(race({ state: "weekend", sessions: [] }), RACE_START, HELSINKI), "Race weekend: Fri 4 to Sun 6 Dec");
  const upcoming = race({ state: "upcoming" });
  assert.equal(whenWords(upcoming, RACE_START - 2 * DAY - 12 * DAY, HELSINKI), "In 12 days, Fri 4 Dec");
  assert.equal(whenWords(race({ state: "done" }), RACE_START + DAY, HELSINKI), "Finished Sun 6 Dec");
  assert.equal(whenWords(race({ state: "upcoming", status: "cancelled" }), RACE_START - 20 * DAY, HELSINKI),
    "Cancelled. It was to start Fri 4 Dec");
  // An event without session times is named by its days as the series gives them, not by its widened start
  // (12 hours early): 21 Jan in every zone.
  const typed = race({ sessions: [], first_day: "2027-01-21", last_day: "2027-01-24", state: "upcoming",
    start: Date.UTC(2027, 0, 20, 12) / 1000, end: Date.UTC(2027, 0, 25, 12) / 1000 });
  const before = Date.UTC(2027, 0, 9, 12) / 1000;
  assert.equal(whenWords(typed, before, HELSINKI), "In 12 days, Thu 21 Jan");
  assert.equal(whenWords(typed, before, LOS_ANGELES), "In 12 days, Thu 21 Jan");
  assert.equal(whenWords({ ...typed, status: "cancelled" }, before, LOS_ANGELES), "Cancelled. It was to start Thu 21 Jan");
  assert.equal(whenWords({ ...typed, state: "done" }, Date.UTC(2027, 0, 26) / 1000, LOS_ANGELES), "Finished Sun 24 Jan");
  for (const one of [onNow, weekend, upcoming]) assert.doesNotMatch(whenWords(one, RACE_START, HELSINKI), /live/i);
});

test("an automatic event's days agree with its session rows in every zone; a typed event's days are as given", () => {
  // Made up: sessions at 16:00 UTC on Saturday 10 July and at 00:00 UTC on Sunday 11 July 2027.
  const sat = Date.UTC(2027, 6, 10, 16) / 1000, sun = Date.UTC(2027, 6, 11, 0) / 1000;
  const late = race({
    first_day: "2027-07-10", last_day: "2027-07-11", start: sat, end: sun + 2 * HOUR, state: "weekend",
    sessions: [{ name: "Qualifying", kind: "qualifying", start: sat, minutes: 60 },
      { name: "Race", kind: "race", start: sun, minutes: 120 }],
  });
  const CHICAGO = "America/Chicago", TOKYO = "Asia/Tokyo";
  // In Chicago both rows are Saturday (11:00, 19:00); in Tokyo both are Sunday (01:00, 09:00).
  assert.deepEqual(sessionRows(late, sat - DAY, CHICAGO).map((row) => row.day), ["Sat 10 Jul", "Sat 10 Jul"]);
  assert.equal(eventDaysWords(late, CHICAGO), "Sat 10 Jul");
  assert.deepEqual(sessionRows(late, sat - DAY, TOKYO).map((row) => row.day), ["Sun 11 Jul", "Sun 11 Jul"]);
  assert.equal(eventDaysWords(late, TOKYO), "Sun 11 Jul");
  assert.equal(eventDaysWords(late, "UTC"), "Sat 10 to Sun 11 Jul");
  assert.equal(eventDaysWords(late, HELSINKI), "Sat 10 to Sun 11 Jul");      // 19:00 Sat, 03:00 Sun
  // The hover's "Race weekend" line, once every session has started, says the same.
  assert.equal(whenWords(late, sun + HOUR, TOKYO), "Race weekend: Sun 11 Jul");
  // A typed event without times keeps the days the series gives, in every zone.
  const typed = race({ sessions: [], first_day: "2027-07-09", last_day: "2027-07-11" });
  assert.equal(eventDaysWords(typed, TOKYO), "Fri 9 to Sun 11 Jul");
  assert.equal(eventDaysWords(typed, CHICAGO), "Fri 9 to Sun 11 Jul");
  // A typed event with only its race's start keeps its given days too (they are not the race's UTC day).
  const longer = race({ first_day: "2027-07-09", last_day: "2027-07-11", start: sat, end: sat + DAY,
    sessions: [{ name: "Race", kind: "race", start: sat, minutes: 1440 }] });
  assert.equal(eventDaysWords(longer, TOKYO), "Fri 9 to Sun 11 Jul");
});

test("the sessions list: past rows, the one on now, those to come; in the zone given", () => {
  const rows = sessionRows(race({ state: "now" }), RACE_START + 30 * 60, LOS_ANGELES);
  assert.deepEqual(rows.map((row) => [row.day, row.time, row.name, row.when]), [
    ["Fri 4 Dec", "05:00", "Practice 1", "past"],
    ["Sat 5 Dec", "05:00", "Qualifying", "past"],
    ["Sun 6 Dec", "05:00", "Race", "now"],
  ]);
  assert.equal(sessionRows(race(), RACE_START - 3 * DAY)[0]!.when, "later");
});

test("days, place, status and source words", () => {
  assert.equal(daysWords({ first_day: "2026-12-04", last_day: "2026-12-06" }), "Fri 4 to Sun 6 Dec");
  assert.equal(daysWords({ first_day: "2026-11-30", last_day: "2026-12-01" }), "Mon 30 Nov to Tue 1 Dec");
  assert.equal(daysWords({ first_day: "2026-12-06", last_day: "2026-12-06" }), "Sun 6 Dec");
  assert.equal(daysWords({ first_day: "2026-12-31", last_day: "2027-01-02" }), "Thu 31 Dec 2026 to Sat 2 Jan 2027");
  assert.equal(whereWords({ place: "Testring Nord", country: "Testland" }), "Testring Nord, Testland");
  assert.equal(whereWords({ place: null, country: "Testland" }), "Testland");
  assert.equal(statusWords("confirmed"), null);
  assert.equal(statusWords("provisional"), "Provisional");
  assert.equal(statusWords("tbc"), "To be confirmed");
  assert.equal(statusWords("cancelled"), "Cancelled");
  assert.equal(readWords(null, RACE_START), null);
  assert.equal(readWords(RACE_START - 2 * HOUR - 5, RACE_START), "Last read 2 hours ago");
  assert.equal(readWords(RACE_START - 30, RACE_START), "Last read just now");
  assert.equal(checkedWords({ checked: "2026-12-03", credit: "Dates typed from example.org" }), "Checked 3 Dec 2026");
  assert.equal(checkedWords({ checked: "2026-12-03", credit: "Dates typed from example.org, checked 3 Dec 2026" }), null);
});

test("the Watch button: only for a free stream, enabled only while the engine says it opens", () => {
  assert.equal(watchOffer(race()), null);
  const gt = watchOffer(race({ stream: { channel: "Example GT", free: "races", open: true, blocked_in: "USA", site: "www.youtube.com" } }))!;
  assert.equal(gt.label, "Watch on YouTube");
  assert.equal(gt.enabled, true);
  assert.equal(gt.note, "Free stream on the series' YouTube channel (Example GT). May be blocked in some countries (here: USA). "
    + "If nothing is live, the channel page opens.");
  const practice = watchOffer(race({ stream: { channel: "Example E", free: "practice", open: false, blocked_in: null, site: "www.youtube.com" } }))!;
  assert.equal(practice.label, "Watch practice on YouTube");
  assert.equal(practice.enabled, false);
  assert.match(practice.note, /^Free practice stream .*countries\. If nothing/);
});

test("the map note and the switch's words", () => {
  const next = { id: "r:fake-races:opener", name: "Test Season Opener", tag: "F1", start: RACE_START, first_day: null };
  assert.equal(noteWords(false, [], next, HELSINKI), null);
  assert.equal(noteWords(true, [race()], next, HELSINKI), null);
  assert.equal(noteWords(true, [], next, HELSINKI), "No race in the next 30 days. Next: Test Season Opener (F1), Sun 6 Dec");
  // With session times (no `first_day`), the day of its start in the PC's zone: 23:30 UTC on Thursday
  // 4 March is Friday morning in Tokyo.
  const lateNext = { ...next, start: Date.UTC(2027, 2, 4, 23, 30) / 1000 };
  assert.equal(noteWords(true, [], lateNext, "Asia/Tokyo"), "No race in the next 30 days. Next: Test Season Opener (F1), Fri 5 Mar");
  assert.equal(noteWords(true, [], lateNext, LOS_ANGELES), "No race in the next 30 days. Next: Test Season Opener (F1), Thu 4 Mar");
  assert.equal(noteWords(true, [], null), "No race calendar has been read yet");
  // With its first day, that day as the series gives it (a typed event's start is 12 hours early).
  const rally = { ...next, name: "Test Rally", tag: "WRC", start: Date.UTC(2027, 0, 20, 12) / 1000, first_day: "2027-01-21" };
  assert.equal(noteWords(true, [], rally, LOS_ANGELES), "No race in the next 30 days. Next: Test Rally (WRC), Thu 21 Jan");
  assert.equal(switchWords([], [source("example-calendar", "connecting")]), "loading");
  assert.equal(switchWords([], [source("example-calendar", "live")]), "0");
  assert.equal(switchWords([race(), race({ id: "r:fake-races:b", state: "now" })], []), "1 now");
  assert.equal(switchWords([race(), race({ id: "r:fake-races:b" })], []), "2");
});
