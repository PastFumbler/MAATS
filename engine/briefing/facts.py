"""The World briefing's fact sheet (docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)").

    held = Held(now=..., off=("markets",), news=[...], ...)    # what the engine holds now (app.py gathers it)
    facts = build(held, before, before_day, today)              # at most MOST_FACTS numbered Facts, F01..
    snap = snapshot_of(held, today)                             # levels and figures only, for "since yesterday"

Every fact is one finished plain sentence made here, by the app, with its
kind, its source, its own date and its age in words. It is useful with no
model at all ("Today's figures"); a local model only chooses and orders them
(prompt.py, check.py).

Only official material and the app's own computed facts become facts. A
publisher's headline or article text never does: every item of kind "press"
(and every source whose id starts "press-") is refused first, and GDACS,
NASA EONET and WHO's Disease Outbreak News are refused by name. Nothing is
switched on here: a layer that is off gives nothing, and is named in `off`.
A favourite hidden at its owner's request is never named or counted.

A fact may carry a place (part 2): its name, point and box, for the window's
"Show on the map", and the country and water keys and news topics it is about,
used only to put press headlines under the right theme (press.py). The keys
and topics are never sent and never written.

Text from the feeds is untrusted: every piece goes through clean() (control
and format characters out, the prompt's markers out, at most UNTRUSTED_MOST
characters) before it is put in a sentence, and the sentence is cleaned again.
"""

import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from ..markets.base import BY_ID as MARKET_SPECS

MOST_FACTS = 60
# (kind, at most this many): the numbering follows this order. Together they make MOST_FACTS.
QUOTAS = (("change", 6), ("market", 10), ("chokepoint", 6), ("alert", 10), ("hazard", 6),
          ("outbreak", 5), ("advisory", 7), ("world", 6), ("favourite", 4))
KINDS = tuple(kind for kind, _most in QUOTAS)
MOST = dict(QUOTAS)
UNTRUSTED_MOST = 200                # characters of one piece of text from a feed
SENTENCE_MOST = 300                 # characters of one finished fact
LAYERS = ("news", "markets", "hazards", "advisories")
CHANGED_DAYS = 7                    # travel advice changed this lately is a fact
BEFORE_DAYS = 7                     # a snapshot older than this is not compared
TOP = 4                             # the top of every government's scale

# The official sources whose items may become facts (a press item never does).
ALERT_IDS = ("usgs", "nhc", "tsunami", "faa", "nga", "ukmto", "easa", "eia")
CHOKEPOINT_IDS = ("portwatch",)
HAZARD_SOURCES = {"usgs-quakes": "USGS", "nws-alerts": "US National Weather Service"}
OUTBREAK_IDS = ("cdc-notices", "thp-outbreaks")
# --source fake's made-up ones.
MADE_UP_ALERT_IDS = ("fake-alerts",)
MADE_UP_CHOKEPOINT_IDS = ("fake-chokepoints",)
MADE_UP_HAZARD_SOURCES = {"fake-hazards": "Test hazards"}
MADE_UP_OUTBREAK_IDS = ("fake-outbreaks", "fake-thp")
# Never, whatever else says so.
NEVER_IDS = frozenset(("gdacs", "eonet", "nasa-eonet", "who-don", "fake-who"))

WORLD_SOURCE = "Wikipedia, Current events"
WORLD_CREDIT = "Text from Wikipedia, CC BY-SA 4.0"
FAVOURITES_SOURCE = "Your favourites"
FAVOURITES_CREDIT = "Positions as this app received them. Your list is kept on this PC."
OWN_SOURCE = "Planeteer - MAATS"

UNIT_WORDS = {"USD/bbl": "US dollars a barrel", "USD/MMBtu": "US dollars per million BTU",
              "USD/gal": "US dollars a gallon", "EUR": "euros for one US dollar", "GBP": "pounds for one US dollar",
              "JPY": "yen for one US dollar", "CNY": "yuan for one US dollar",
              "index": "points (January 2006 = 100)"}
GOVERNMENTS = {"us": "The US government's", "ca": "The Canadian government's", "uk": "The UK government's"}
LEVEL_WORDS = {3: "serious", 2: "notable"}
# PortWatch's ratings (news/sources/portwatch.py severity_of: 0, 2 or 3).
SEVERITY_WORDS = {0: "at least 70 % of last year's traffic", 2: "under 70 % of last year's traffic",
                  3: "under half of last year's traffic"}

ZONE = None                         # the PC's own time zone; a test may set a fixed one

_MARKERS = re.compile(r"(?i:<<<\s*facts|facts\s*>>>)|<{2,}|>{2,}")
_SPACE = re.compile(r"\s+")


@dataclass(frozen=True)
class Held:
    """What the engine holds now, for the layers that are on (app.py gathers it; nothing is switched on)."""
    now: float                                          # Unix seconds
    off: tuple = ()                                     # of LAYERS, in that order: the layers off now
    news: list = field(default_factory=list)            # NewsItems (news.brief_items()); [] while News is off
    figures: list = field(default_factory=list)         # markets.figures()
    hazards: list = field(default_factory=list)         # hazards.listing()["hazards"]
    outbreaks: list = field(default_factory=list)       # hazards.listing()["outbreaks"]
    outbreak_sources: dict = field(default_factory=dict)  # source id -> label, of the notice lists that answered
    advisories: dict | None = None                      # advisories.listing() while Travel advice is on
    world: dict | None = None                           # news.world_brief(places, days=1) while News is on
    favourites: list = field(default_factory=list)      # favourites' rows, the hidden ones already left out
    usgs_in_news: bool = False                          # USGS earthquakes come with the news too: not twice
    made_up: bool = False
    press: list = field(default_factory=list)           # press entries for press.attach: MEMORY ONLY, never a fact
    where: object | None = None                         # a places.Where, or None: no keys, no described places


@dataclass(frozen=True)
class Fact:
    id: str
    kind: str
    level: str | None
    source: str
    day: str                        # the day the fact is FOR (ISO)
    date: str                       # that day in words, "18 Dec 2026"
    age: str                        # "3 days old"
    age_days: int
    text: str
    credit: str
    world_day: str | None = None    # a World today fact: the day of its Wikipedia page
    ref: str | None = None          # a favourite's: its object id (kept by the engine, never sent)
    place: dict | None = None       # {"name", "lat", "lon", "bbox": [w, s, e, n] | None}: "Show on the map"
    keys: tuple = ()                # country and water keys it is about: press matching only, never sent
    tags: tuple = ()                # news topics it is about: press matching only, never sent

    def answer(self, stored: bool = False) -> dict:
        found = {"id": self.id, "kind": self.kind, "level": self.level, "source": self.source, "day": self.day,
                 "date": self.date, "age": self.age, "age_days": self.age_days, "text": self.text,
                 "credit": self.credit, "world_day": self.world_day, "place": self.place}
        if stored:
            found["ref"] = self.ref
        return found


# ------------------------------------------------------------ words

def clean(text, most: int = UNTRUSTED_MOST, end: bool = True) -> str:
    """Plain text from outside: control and format characters out (bidi and zero-width marks too), the
    prompt's markers out, spaces folded, at most `most` characters (cut at a word, ending "…"). With
    `end`, a sentence ending: "." added after a letter, digit or ")"."""
    if not isinstance(text, str):
        return ""
    text = text[:most * 8]
    text = "".join(" " if unicodedata.category(char) in ("Cc", "Cf", "Cs", "Co", "Cn") else char for char in text)
    while True:
        bare = _MARKERS.sub("", text)
        if bare == text:
            break
        text = bare
    text = _SPACE.sub(" ", text).strip()
    if len(text) > most:
        cut = text[:most - 1]
        space = cut.rfind(" ")
        if space > most // 2:
            cut = cut[:space]
        text = cut.rstrip(" ,;:.-") + "…"
    if end and text and (text[-1].isalnum() or text[-1] == ")"):
        text += "."
    return text


def piece(text, most: int = 80) -> str:
    """A piece put inside a sentence: cleaned, no sentence ending of its own."""
    return clean(text, most, end=False).rstrip(" .")


def local_time(seconds: float) -> datetime:
    """A moment on the PC's own clock (ZONE when a test sets one)."""
    return datetime.fromtimestamp(seconds, ZONE) if ZONE is not None else datetime.fromtimestamp(seconds)


def local_day(seconds: float) -> str:
    """The PC's own day of a moment, ISO: what "today" and "yesterday" of a briefing mean."""
    return local_time(seconds).date().isoformat()


def day_of(seconds: float) -> str:
    """The day of a moment, ISO, on the same clock as the briefing's own day (the PC's): one day for the
    whole sheet, so that no fact is dated after the briefing's day."""
    return local_day(seconds)


def day_before(day: str) -> str:
    return (date.fromisoformat(day) - timedelta(days=1)).isoformat()


def date_words(day: str) -> str:
    """"18 Dec 2026"."""
    on = date.fromisoformat(day)
    return f"{on.day} {on:%b %Y}"


def _iso(day) -> str | None:
    if not isinstance(day, str) or len(day) != 10:
        return None
    try:
        return date.fromisoformat(day).isoformat()
    except ValueError:
        return None


def age_words(now: float, *, seconds: float | None = None, day: str | None = None) -> tuple[str, int]:
    """(words, days back): the words by the moment when known, else by the day; the days back always by the
    PC's own calendar (0: from the briefing's own day), which is what "today" means to the checker."""
    if seconds is not None:
        back = max(0, (date.fromisoformat(local_day(now)) - date.fromisoformat(local_day(min(seconds, now)))).days)
        gone = max(0.0, now - seconds)
        if gone < 3600:
            return "under an hour old", back
        if gone < 86400:
            hours = int(gone // 3600)
            return ("1 hour old" if hours == 1 else f"{hours} hours old"), back
        days = int(gone // 86400)
        return ("1 day old" if days == 1 else f"{days} days old"), max(back, days)
    days = (date.fromisoformat(local_day(now)) - date.fromisoformat(day)).days if day else 0
    if days <= 0:
        return "from today", 0
    return ("1 day old" if days == 1 else f"{days} days old"), days


def _number(value, decimals: int) -> str:
    return f"{value:.{decimals}f}"


# ------------------------------------------------------------ allow-lists

def _ids(held: Held, real: tuple, made_up: tuple) -> tuple:
    return real + made_up if held.made_up else real


def _hazard_sources(held: Held) -> dict:
    return {**HAZARD_SOURCES, **MADE_UP_HAZARD_SOURCES} if held.made_up else dict(HAZARD_SOURCES)


def official(item) -> bool:
    """Never a press item (a publisher's headline), never a source refused by name."""
    source_id = getattr(item, "source_id", "") or ""
    return getattr(item, "kind", "") != "press" and not source_id.startswith("press-") and source_id not in NEVER_IDS


# ------------------------------------------------------------ the parts (each a list of fact parts, best first)

def _part(kind, text, source, day, now, *, seconds=None, level=None, credit="", world_day=None, ref=None,
          place=None, keys=(), tags=()) -> dict:
    age, age_days = age_words(now, seconds=seconds, day=day)
    return {"kind": kind, "level": level, "source": piece(source, 60), "day": day, "date": date_words(day),
            "age": age, "age_days": age_days, "text": clean(text, SENTENCE_MOST),
            "credit": clean(credit, SENTENCE_MOST, end=False) if credit else "", "world_day": world_day, "ref": ref,
            "place": place, "keys": tuple(keys), "tags": tuple(tags)}


# ------------------------------------------------------------ places (part 2)

KEYS_MOST = 8
OIL_UNITS = ("USD/bbl", "USD/gal", "USD/MMBtu")


def _point(lat, lon) -> bool:
    return (isinstance(lat, (int, float)) and isinstance(lon, (int, float)) and not isinstance(lat, bool)
            and not isinstance(lon, bool) and math.isfinite(lat) and math.isfinite(lon)
            and -90 <= lat <= 90 and -180 <= lon <= 180)


def _box(bbox) -> list | None:
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
               for value in bbox):
        return None
    west, south, east, north = bbox
    if not (-180 <= west <= 180 and -180 <= east <= 180 and -90 <= south <= north <= 90):
        return None
    return [round(float(value), 4) for value in bbox]


def place_of(name, lat, lon, bbox=None) -> dict | None:
    """A fact's place for "Show on the map", or None: a name and a real point."""
    name = piece(name, 80)
    if not name or not _point(lat, lon):
        return None
    return {"name": name, "lat": round(float(lat), 4), "lon": round(float(lon), 4), "bbox": _box(bbox)}


def _located(held: Held, *, lat=None, lon=None, name="", words="", keys=()) -> tuple[dict | None, tuple]:
    """(place, keys) of a fact: the keys given, then the countries at its point, then the places its words name
    (at most KEYS_MOST, no repeats); the place from its point, else from its first key described. A place lookup
    never fails a briefing (places.py catches everything)."""
    found: list[str] = []

    def add(more) -> None:
        for key in more or ():
            if isinstance(key, str) and key and key not in found and len(found) < KEYS_MOST:
                found.append(key)

    add(keys)
    where = held.where
    if where is not None:
        if _point(lat, lon):
            add(where.at(lat, lon))
        if words:
            add(where.named(words))
    place = None
    if _point(lat, lon):
        label = name
        if not piece(label, 80) and where is not None and found:
            described = where.describe(found[0])
            label = described.get("name") if isinstance(described, dict) else ""
        place = place_of(label, lat, lon)
    elif where is not None and found:
        described = where.describe(found[0])
        if isinstance(described, dict):
            place = place_of(described.get("name"), described.get("lat"), described.get("lon"),
                             described.get("bbox"))
    return place, tuple(found)


def _markets(held: Held) -> list[dict]:
    found = []
    for figure in held.figures:
        day = _iso(figure.get("date"))
        decimals = figure.get("decimals")
        value = figure.get("value")
        if day is None or not isinstance(value, (int, float)) or not isinstance(decimals, int):
            continue
        unit = UNIT_WORDS.get(figure.get("unit"), piece(figure.get("unit"), 40))
        change = ""
        previous, previous_day = figure.get("previous"), _iso(figure.get("previous_date"))
        if isinstance(previous, (int, float)) and previous_day is not None:
            moved = figure.get("change") or 0
            if moved == 0:
                change = f", the same as on {date_words(previous_day)}"
            else:
                pct = figure.get("change_pct")
                pct_words = f" ({abs(pct):.2f} %)" if isinstance(pct, (int, float)) else ""
                change = (f", {'up' if moved > 0 else 'down'} {_number(abs(moved), decimals)}{pct_words} "
                          f"from {_number(previous, decimals)} on {date_words(previous_day)}")
        text = f"{piece(figure.get('short'), 40)}: {_number(value, decimals)} {unit} on {date_words(day)}{change}."
        note = clean(figure.get("note")) if figure.get("note") else ""
        if note:
            text += " " + note
        tags = ("oil",) if figure.get("unit") in OIL_UNITS else ("trade",)
        found.append(_part("market", text, figure.get("source") or "", day, held.now,
                           credit=figure.get("credit") or "", tags=tags))
    return found


def _news_of(held: Held, ids: tuple) -> list:
    return [item for item in held.news if official(item) and item.source_id in ids]


def _chokepoints(held: Held) -> list[dict]:
    items = _news_of(held, _ids(held, CHOKEPOINT_IDS, MADE_UP_CHOKEPOINT_IDS))
    items = [item for item in items if item.kind == "chokepoint"]
    items.sort(key=lambda item: (-item.severity, item.title))
    # Cut to the quota BEFORE the place lookups: those cost time on the engine's loop.
    items = [item for item in items if clean(item.title)][:MOST["chokepoint"]]
    found = []
    for item in items:
        day = _iso(item.data_date) or day_of(item.published)
        place, keys = _located(held, lat=item.lat, lon=item.lon, name=_chokepoint_name(item.title), words=item.title)
        found.append(_part("chokepoint", clean(item.title), item.source, day, held.now, credit=item.credit,
                           place=place, keys=keys,
                           tags=("chokepoint", "closure", "port", "trade") + tuple(item.tags or ())))
    return found


def _alerts(held: Held) -> list[dict]:
    items = _news_of(held, _ids(held, ALERT_IDS, MADE_UP_ALERT_IDS))
    items = [item for item in items if item.kind == "alert"]
    items.sort(key=lambda item: (-item.severity, -item.published, item.id))
    items = [item for item in items if clean(item.title)][:MOST["alert"]]
    found = []
    for item in items:
        name = item.place or ""
        place, keys = _located(held, lat=item.lat, lon=item.lon, name=name,
                               words=f"{item.title} {item.place or ''}")
        if place is None and _point(item.lat, item.lon):
            place = place_of(piece(item.title, 60), item.lat, item.lon)
        found.append(_part("alert", clean(item.title), item.source, day_of(item.published), held.now,
                           seconds=item.published, level=LEVEL_WORDS.get(item.severity), credit=item.credit,
                           place=place, keys=keys, tags=tuple(item.tags or ())))
    return found


def _hazards(held: Held) -> list[dict]:
    sources = _hazard_sources(held)
    records = [record for record in held.hazards
               if record.get("kind") != "outbreak" and record.get("source_id") in sources
               and record.get("source_id") not in NEVER_IDS
               and not (held.usgs_in_news and record.get("source_id") == "usgs-quakes")
               and isinstance(record.get("time"), (int, float))]
    records.sort(key=lambda record: (-(record.get("severity") or 0), -record["time"], record.get("id") or ""))
    # A winter-storm day can hold thousands of alerts: only the few kept are looked up.
    records = records[:MOST["hazard"]]
    found = []
    for record in records:
        title = piece(record.get("title"), 80)
        place = piece(record.get("place"), 80) if record.get("place") else ""
        text = f"{title} ({place})." if place and place not in title else f"{title}."
        spot, keys = _located(held, lat=record.get("lat"), lon=record.get("lon"), name=place or title,
                              words=f"{title} {place}")
        found.append(_part("hazard", text, sources[record["source_id"]], day_of(record["time"]), held.now,
                           seconds=record["time"], level=LEVEL_WORDS.get(record.get("severity")),
                           credit=record.get("credit") or "", place=spot, keys=keys, tags=("weather",)))
    return found


def _outbreaks(held: Held) -> list[dict]:
    allowed = _ids(held, OUTBREAK_IDS, MADE_UP_OUTBREAK_IDS)
    notices = [notice for notice in held.outbreaks
               if notice.get("source_id") in allowed and notice.get("source_id") not in NEVER_IDS
               and isinstance(notice.get("time"), (int, float))]
    notices.sort(key=lambda notice: (-notice["time"], notice.get("id") or ""))
    notices = notices[:MOST["outbreak"]]
    found = []
    for notice in notices:
        agency = piece(notice.get("agency_name"), 60) or piece(notice.get("source_id"), 40)
        text = f"{agency}: {clean(notice.get('title'))}"
        if notice.get("level") is not None:
            text += f" Level {int(notice['level'])}: {piece(notice.get('level_words'), 80)}."
        day = day_of(notice["time"])
        countries = tuple(key for key in notice.get("countries") or () if isinstance(key, str))[:KEYS_MOST]
        place, keys = None, countries
        if held.where is not None and len(countries) == 1:
            place, keys = _located(held, keys=countries)
        found.append(_part("outbreak", text, agency, day, held.now, credit=notice.get("credit") or "",
                           place=place, keys=keys))
    return found


def government(gov: dict) -> str:
    return GOVERNMENTS.get(gov.get("id"), f"The {piece(gov.get('name'), 40)} government's")


def _advice(held: Held) -> list[dict]:
    listing = held.advisories
    if not isinstance(listing, dict):
        return []
    govs = [gov for gov in listing.get("govs") or () if isinstance(gov, dict) and gov.get("id")]
    rows = listing.get("rows") or ()
    highest, changed = [], []
    for gov in govs:
        levels = gov.get("levels") or ["", "", "", ""]
        whole_top = [row for row in rows if ((row.get("advice") or {}).get(gov["id"]) or {}).get("whole") == TOP]
        # Counted only from a whole list: not while it is still being read page by page (the UK's).
        if whole_top and gov.get("answered") is not None and gov.get("reading") is None:
            n = len(whole_top)
            whole = "1 whole country" if n == 1 else f"{n} whole countries"
            text = f"{government(gov)} travel advice puts {whole} at its highest level: {piece(levels[3], 80)}."
            highest.append(_part("advisory", text, gov.get("source") or gov.get("name") or "",
                                 day_of(gov["answered"]), held.now, seconds=gov["answered"],
                                 credit=gov.get("source") or ""))
        for row in rows:
            column = (row.get("advice") or {}).get(gov["id"])
            if not column or not isinstance(column.get("changed"), (int, float)):
                continue
            if held.now - column["changed"] > CHANGED_DAYS * 86400:
                continue
            changed.append((column["changed"], gov, row, column))
    changed.sort(key=lambda found: -found[0])
    # Only the changes that can still be kept are looked up (the place lookups cost time on the engine's loop).
    parts = []
    for when, gov, row, column in changed[:max(0, MOST["advisory"] - len(highest))]:
        day = day_of(when)
        text = (f"{government(gov)} travel advice for {piece(row.get('name'), 80)} changed on {date_words(day)}: "
                f"{piece(column.get('words'), 120)} (its level {int(column.get('level') or 0)}).")
        key = row.get("key")
        place, keys = _located(held, keys=(key,) if isinstance(key, str) else ())
        parts.append(_part("advisory", text, gov.get("source") or gov.get("name") or "", day, held.now,
                           credit=gov.get("source") or "", place=place, keys=keys, tags=("security",)))
    return highest + parts


def _world(held: Held) -> list[dict]:
    world = held.world
    if not isinstance(world, dict) or not world.get("days"):
        return []
    newest = world["days"][0]
    day = _iso(newest.get("day"))
    if day is None:
        return []
    events = [event for group in newest.get("groups") or () for event in group.get("events") or ()]
    events = [event for event in events if event.get("places")] + [event for event in events if not event.get("places")]
    found = []
    for event in events:
        if not clean(event.get("text")):
            continue
        spot = event.get("spot") if isinstance(event.get("spot"), dict) else {}
        place = place_of(spot.get("name"), spot.get("lat"), spot.get("lon"), spot.get("bbox")) if spot else None
        keys = tuple(key for key in event.get("keys") or () if isinstance(key, str))[:KEYS_MOST]
        found.append(_part("world", clean(event.get("text")), WORLD_SOURCE, day, held.now, credit=WORLD_CREDIT,
                           world_day=day, place=place, keys=keys))
    return found


def _favourites(held: Held) -> list[dict]:
    rows = [row for row in held.favourites
            if row.get("state") in ("live", "away", "off") and isinstance(row.get("seen"), (int, float))]
    rows.sort(key=lambda row: (row["state"] != "live", -row["seen"], row.get("id") or ""))
    found = []
    for row in rows:
        kind = "plane" if row.get("kind") == "plane" else "ship"
        name = piece(row.get("name") or row.get("ident"), 60) or "with no name"
        where = ""
        if row.get("near"):
            where = f" near {piece(row['near'], 80)}"
        elif isinstance(row.get("lat"), (int, float)) and isinstance(row.get("lon"), (int, float)):
            where = f" at {row['lat']:.2f}, {row['lon']:.2f}"
        day = day_of(row["seen"])
        if row["state"] == "live":
            speed = ""
            if row.get("moving") is True and isinstance(row.get("speed_kn"), (int, float)):
                speed = f", moving at {row['speed_kn']:.0f} knots"
            elif row.get("moving") is False:
                speed = ", not moving"
            text = f"Your favourite {kind} {name} is live now{where}{speed}."
        else:
            text = f"Your favourite {kind} {name} was last seen{where} on {date_words(day)}."
        # Its place lives in memory only, as the fact itself (never written; never used to match press).
        place = place_of(name, row.get("lat"), row.get("lon"))
        found.append(_part("favourite", text, FAVOURITES_SOURCE, day, held.now, seconds=row["seen"],
                           credit=FAVOURITES_CREDIT, ref=row.get("id"), place=place))
    return found


# ------------------------------------------------------------ the snapshot and what changed

def _chokepoint_name(title: str) -> str:
    return piece(title.split(":", 1)[0], 60)


def snapshot_of(held: Held, today: str) -> dict:
    """Levels and figures only (no title, no text, no headline): what "since yesterday" compares. A
    section is null when its layer is off or its data has not arrived yet; it is then not compared."""
    markets = {figure["id"]: [figure["value"], figure["date"]] for figure in held.figures
               if isinstance(figure.get("id"), str) and isinstance(figure.get("value"), (int, float))
               and _iso(figure.get("date"))}
    advice = None
    if isinstance(held.advisories, dict):
        advice = {}
        for gov in held.advisories.get("govs") or ():
            if gov.get("answered") is None or gov.get("reading") is not None:
                continue                # not read yet, or still being read page by page (the UK's)
            levels = {}
            for row in held.advisories.get("rows") or ():
                column = (row.get("advice") or {}).get(gov["id"])
                if column and isinstance(column.get("level"), int):
                    levels[row["key"]] = [column["level"], piece(row.get("name"), 80)]
            advice[gov["id"]] = {"name": piece(gov.get("name"), 40), "levels": levels}
    chokepoints = {}
    for item in _news_of(held, _ids(held, CHOKEPOINT_IDS, MADE_UP_CHOKEPOINT_IDS)):
        if item.kind == "chokepoint":
            chokepoints[item.key] = [item.severity, _chokepoint_name(item.title), "year ago" in item.title]
    outbreaks = {}
    allowed = _ids(held, OUTBREAK_IDS, MADE_UP_OUTBREAK_IDS)
    for source_id, label in held.outbreak_sources.items():
        if source_id not in allowed or source_id in NEVER_IDS:
            continue
        mine = [notice for notice in held.outbreaks if notice.get("source_id") == source_id]
        name = piece(mine[0].get("agency_name"), 60) if mine else piece(label, 60)
        outbreaks[source_id] = {"name": name, "ids": sorted({notice["id"] for notice in mine if notice.get("id")})}
    return {"format": 1, "day": today, "taken": held.now,
            "markets": markets or None, "advice": advice or None,
            "chokepoints": chokepoints or None, "outbreaks": outbreaks or None}


def changes(before: dict | None, before_day: str | None, now_snap: dict, today: str) -> list[dict]:
    """The facts of what moved since the earlier snapshot, worked out by the app; [] with none."""
    if not isinstance(before, dict) or not before_day:
        return []
    yesterday = before_day == day_before(today)
    when = "yesterday" if yesterday else date_words(before_day)            # "since ..."
    then_words = "yesterday" if yesterday else f"on {date_words(before_day)}"  # "not there ..."
    found, compared = [], []

    def both(name):
        old, new = before.get(name), now_snap.get(name)
        return (old, new) if isinstance(old, dict) and isinstance(new, dict) else (None, None)

    old, new = both("advice")
    if old is not None:
        shared = [gov for gov in new if gov in old]
        if shared:
            compared.append("travel advice level")
        for gov in shared:
            then, now = old[gov].get("levels") or {}, new[gov].get("levels") or {}
            for key in sorted(set(then) & set(now), key=lambda key: now[key][1]):
                if then[key][0] != now[key][0]:
                    possessive = GOVERNMENTS.get(gov, f"The {new[gov].get('name') or gov} government's")
                    found.append(f"{possessive} travel advice for {now[key][1]} moved from its level {then[key][0]} "
                                 f"to level {now[key][0]} since {when}.")
    old, new = both("markets")
    if old is not None:
        shared = [key for key in new if key in old and key in MARKET_SPECS]
        if shared:
            compared.append("market figure")
        for key in shared:
            spec = MARKET_SPECS[key]
            (value, day), (old_value, old_day) = new[key], old[key]
            if day != old_day and _iso(day) and _iso(old_day):
                unit = UNIT_WORDS.get(spec.unit, spec.unit)
                found.append(f"{spec.short} has a new figure since {when}: {_number(value, spec.decimals)} {unit} "
                             f"for {date_words(day)}, against {_number(old_value, spec.decimals)} for "
                             f"{date_words(old_day)}.")
    old, new = both("chokepoints")
    if old is not None:
        shared = [key for key in new if key in old and new[key][2] and old[key][2]]
        if shared:
            compared.append("chokepoint rating")
        for key in shared:
            if old[key][0] != new[key][0] and old[key][0] in SEVERITY_WORDS and new[key][0] in SEVERITY_WORDS:
                found.append(f"{new[key][1]} moved from {SEVERITY_WORDS[old[key][0]]} to "
                             f"{SEVERITY_WORDS[new[key][0]]} since {when}.")
    old, new = both("outbreaks")
    if old is not None:
        shared = [key for key in new if key in old]
        if shared:
            compared.append("outbreak list")
        for key in shared:
            fresh = set(new[key].get("ids") or ()) - set(old[key].get("ids") or ())
            if fresh:
                n = len(fresh)
                what = "1 outbreak notice that was not there" if n == 1 else f"{n} outbreak notices that were not there"
                found.append(f"{new[key].get('name') or key} has {what} {then_words}.")
    if not found and compared:
        listed = compared[0] if len(compared) == 1 else ", ".join(compared[:-1]) + " or " + compared[-1]
        found.append(f"No {listed} changed since {when}.")
    credit = f"Worked out by Planeteer - MAATS from its own snapshot of {date_words(before_day)}."
    return [{"kind": "change", "level": None, "source": OWN_SOURCE, "day": today, "date": date_words(today),
             "age": "from today", "age_days": 0, "text": clean(text, SENTENCE_MOST), "credit": credit,
             "world_day": None, "ref": None, "place": None, "keys": (), "tags": ()} for text in found]


# ------------------------------------------------------------ the sheet

def build(held: Held, before: dict | None = None, before_day: str | None = None,
          today: str | None = None) -> list[Fact]:
    """At most MOST_FACTS facts, numbered F01.. in QUOTAS order, each kind at most its quota."""
    today = today or local_day(held.now)
    parts = {
        "change": changes(before, before_day, snapshot_of(held, today), today),
        "market": _markets(held), "chokepoint": _chokepoints(held), "alert": _alerts(held),
        "hazard": _hazards(held), "outbreak": _outbreaks(held), "advisory": _advice(held),
        "world": _world(held), "favourite": _favourites(held),
    }
    facts: list[Fact] = []
    for kind, most in QUOTAS:
        for part in [part for part in parts[kind] if part["text"]][:most]:
            if len(facts) >= MOST_FACTS:
                break
            facts.append(Fact(id=f"F{len(facts) + 1:02d}", **part))
    return facts
