"""For ships and planes: the counts of official notices beside each country's
travel advice (docs/ARCHITECTURE.md, "Travel advice", "For ships and
planes"): the FAA's list (its reader, its pacing, its kept file), EASA's
bulletins matched to countries, the distance rule for NGA's warnings and
UKMTO's reports, the store's per-country summary, the News layer's sources
shared (asked by Travel advice only while News does not run them, never
twice for one need) and the routes with --source fake.

No network: every service is played by a stand-in on 127.0.0.1. Every page,
warning, report, rule number and country outline below is made up, small,
and in the shape of the real ones; no real list is copied here.
"""

import asyncio
import json
import random
from datetime import datetime, timedelta, timezone

import pytest
from aiohttp import web

from engine.advisories import AdvisoriesStore, FaaRestrictions, Notices
from engine.advisories.base import AdvisorySource, entry, merge
from engine.advisories.faa import area_ok, entry_ok, place_of, read_restrictions
from engine.advisories.notices import KM_PER_NM, OUTLINES_RETRY_SECONDS, REACH_NM, easa_keys
from engine.advisories.reach import Reach
from engine.cameras.base import SourceError
from engine.countries import trim
from engine.countrycard import CountryShapes
from engine.news.fetch import Fetcher
from engine.news.sources.easa import PAGE as EASA_PAGE, Easa
from engine.news.sources.nga import Nga
from engine.news.sources.ukmto import PAGE as UKMTO_PAGE, Ukmto
from engine.news.store import NewsStore

from conftest import next_message, open_ws

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc).timestamp()
HOUR = 3600.0
DAY = 24 * HOUR
LOCAL = ("127.0.0.1",)


# ------------------------------------------------------------- made-up answers

FAA_PAGE = """<!DOCTYPE html><html><body><nav><h2 class="sr-only">Main navigation</h2><ul><li>Home</li></ul></nav>
<main role="main"><h1>Prohibitions, Restrictions and Notices</h1>
<p>This information may apply to U.S. or foreign-registered aircraft.</p>
<h2>Domestic Security NOTAMs (KFDC) and FAA Routing Requirements</h2>
<ul><li><a href="#US">United States</a></li></ul>
<h2>International Security <abbr>NOTAMs</abbr> (<abbr>KICZ</abbr>)</h2>
<ul><li><a href="#Iraq">Iraq</a></li><li><a href="#NKorea">Korea, North</a></li></ul>
<h2>The following acronyms are used</h2><ul><li>SFAR Special Federal Aviation Regulation</li>
<li>NOTAM Notice to Airmen</li></ul>
<h2 id="restrictUS">United States<a class="ck-anchor" id="US"></a></h2>
<ul><li><a href="/media/1">Flight Routing Authorization Requirements for Made-up Land in United States Territorial
Airspace</a></li><li>KICZ NOTAM A0900/26 made-up domestic line</li></ul>
<h2 id="restrictIZ">Iraq<a class="ck-anchor" id="Iraq"></a></h2>
<ul><li><a href="/x.pdf">Special Federal Aviation Regulation (SFAR)901 - Prohibition Against Certain Flights in the
Made-up Flight Information Region (FIR)</a></li>
<li><a href="/y.pdf">KICZ NOTAM A0901/26 &mdash; Security &mdash; Made-up Pointer</a></li></ul>
<h2 id="restrictKN">Korea, North&nbsp;<a class="ck-anchor" id="NKorea"></a></h2>
<ul><li>Special Federal Aviation Regulation ( <abbr>SFAR</abbr> ) 902 &ndash; Prohibition Against Certain Flights</li></ul>
<h2><a class="ck-anchor" id="Haiti"></a>Haiti</h2>
<ul><li>KICZ NOTAM A0903/26 - Security - United States of America Prohibition Against Certain Flights in the
Territory and Airspace of Made-up Haiti</li></ul>
<h2 class="more"><a class="ck-anchor" id="central-america"></a>Central America</h2>
<ul><li class="more">KICZ NOTAM A0904/26 - United States of America Advisory for a Made-up Situation</li></ul>
<h2>Saudi Arabia<a id="saudi_arabia"></a></h2>
<p class="more"><a href="/z.pdf">KICZ NOTAM A0905/26 - Security - United States of America Advisory for a
Made-up Situation</a></p><p class="more"><a href="#content">Back to top</a></p>
<h2 id="restrictSY">Syria&nbsp;<a class="ck-anchor" id="Syria"></a></h2>
<ul><li>Special Federal Aviation Regulation ( SFAR ) 903 &mdash; Prohibition Against Certain Flights</li>
<li>KICZ NOTAM A0907/26 &mdash; Security &mdash; Made-up Pointer</li>
<li>KICZ NOTAM A0906/26 &mdash; Security &mdash; United States of America Advisory for Made-up Airspace</li></ul>
<h2 id="restrictCA">Canada<a class="ck-anchor" id="Canada"></a></h2>
<ul><li>14 <abbr>CFR</abbr> 91.707 Flights between Canada and the United States</li></ul>
</main><footer><h2>U.S. Department of Transportation</h2><ul><li>Contact Us</li></ul>
<div>Last updated: Tuesday, October 13, 2026</div></footer></body></html>
""".encode()


def easa_body(*zones) -> bytes:
    return json.dumps({"conflict_zones": [
        {"Nid": nid, "name": name, "status": status, "country": country, "coordinates": "",
         "issued_date": "2026-11-01T00:00:00+0200", "valid_until_date": until,
         "updated": '<time datetime="2026-11-16T09:43:12+02:00">16 Nov</time>'}
        for nid, name, status, country, until in zones]}).encode()


def when(moment: datetime) -> str:
    """"051200Z DEC 26", as NGA writes a time."""
    return moment.strftime("%d%H%MZ %b %y").upper()


AGO = lambda days: datetime.fromtimestamp(NOW, timezone.utc) - timedelta(days=days)     # noqa: E731

NGA_BODY = "\n\n".join([
    "HYDROLANT IN FORCE AS OF 091200Z DEC 26",
    f"{when(AGO(4))}\nHYDROLANT 9001/26.\nMADE-UP SEA.\n1. ATTACK REPORTED IN 10-00.00N 047-00.00E.\n"
    f"2. CANCEL THIS MSG {when(AGO(-20))}.",
    f"{when(AGO(60))}\nHYDROLANT 9002/26.\nMADE-UP SEA.\n1. MINES REPORTED IN AREA BOUND BY\n"
    "   10-00.00N 046-00.00E, 10-30.00N 046-30.00E.",
    f"{when(AGO(2))}\nHYDROLANT 9003/26.\nMADE-UP SEA.\n1. SURVEY OPERATIONS IN 10-00.00N 047-00.00E.",
    f"{when(AGO(10))}\nHYDROLANT 9004/26.\nMADE-UP SEA.\n1. MINES REPORTED IN 10-00.00N 047-00.00E.\n"
    f"2. CANCEL THIS MSG {when(AGO(1))}.",
    f"{when(AGO(3))}\nHYDROLANT 9005/26.\nFAR MADE-UP SEA.\n1. MISSILE FIRING IN 60-00.00S 100-00.00W.",
]).encode()


def ukmto_body(*reports) -> bytes:
    return json.dumps([
        {"incidentNumber": number, "utcDateOfIncident": AGO(days).strftime("%Y-%m-%dT%H:%M:%SZ"),
         "incidentTypeName": "Attack", "pinColour": "Yellow", "locationLatitude": lat, "locationLongitude": lon,
         "place": "Made-up Gulf", "region": "IO", "vesselType": "Tanker", "otherDetails": "Made-up report.",
         "hideFromTicker": hidden}
        for number, days, lat, lon, hidden in reports]).encode()


# Made-up outlines in the shape of Natural Earth's (engine/countries.py): plain boxes.
def box(west, south, east, north):
    return [[[west, south], [east, south], [east, north], [west, north], [west, south]]]


def made_up_shapes(*countries) -> CountryShapes:
    """Keys "A3:XYZ" are lands with no two-letter code (as Natural Earth's Somaliland is)."""
    def properties(key):
        if key.startswith("A3:"):
            return {"ISO_A2": "-99", "ISO_A2_EH": "-99", "ADM0_A3": key[3:], "NAME_EN": f"Made-up {key}"}
        return {"ISO_A2": key, "ISO_A2_EH": key, "ADM0_A3": key + "X", "NAME_EN": f"Made-up {key}"}

    features = [{"type": "Feature", "properties": properties(key),
                 "geometry": {"type": "MultiPolygon", "coordinates": parts}} for key, parts in countries]
    return CountryShapes(trim({"type": "FeatureCollection", "features": features}))


SHAPES = (("YE", [box(42, 12, 52, 18)]), ("SA", [box(36, 18, 55, 32)]), ("FR", [box(0, 40, 10, 50)]),
          ("SY", [box(36, 33, 42, 37)]))


# ------------------------------------------------------------------ stand-in

class StandIn:
    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.seen: list[web.Request] = []
        self.busy = 0
        self.overlapped = False

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        self.busy += 1
        self.overlapped = self.overlapped or self.busy > 1
        try:
            await asyncio.sleep(0.01)
            body = self.files.get(request.path)
            if body is None:
                return web.Response(status=404)
            tag = f'"{abs(hash(body)) % 10 ** 12}"'
            if request.headers.get("If-None-Match") == tag:
                return web.Response(status=304)
            return web.Response(body=body, headers={"ETag": tag, "Last-Modified": "Wed, 09 Dec 2026 11:00:00 GMT"})
        finally:
            self.busy -= 1

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    stand_in.files.update({
        "/faa": FAA_PAGE,
        "/easa": easa_body(("901", "Airspace of Syria", "Active", "Syria", "30/04/2027"),
                           ("902", "Airspace of Yemen", "Active", "Yemen", ""),
                           ("903", "Airspace of France", "Withdrawn", "France", ""),
                           ("904", "Airspace of Made-up Region", "Active", "Made-up Region", "")),
        "/nga/DailyMemLAN.txt": NGA_BODY,
        "/ukmto": ukmto_body((1, 3, 10.5, 47.5, False), (2, 20, 10.0, 46.0, False), (3, 40, 10.0, 46.0, False),
                             (4, 2, 10.0, 46.0, True), (5, 1, -60.0, -100.0, False)),
    })
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


async def wait_for(check, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(0.01)


def placed(store) -> bool:
    """The outlines are read and every sea notice held is placed."""
    notices = store.notices
    return notices.reach is not None and all(name in notices._near for _kind, name, _points in notices._sea(NOW))


class MadeUpGov(AdvisorySource):
    """A government's column, made up, asking nobody: so that the rows exist."""
    id, gov, name = "made-up-gov", "us", "US"
    label, credit = "Made-up advice", "Made-up"
    levels = ("One", "Two", "Three", "Four")

    async def fetch(self, fetcher, now):
        self.entries = merge({key: [entry(name=f"Made-up {key}", level=2, words="Two", changed=NOW, link=None,
                                          hosts=(), own=True)] for key in ("YE", "SA", "SY", "FR")})


def faa_of(service) -> FaaRestrictions:
    faa = FaaRestrictions()
    faa.url, faa.hosts = f"{service.base}/faa", LOCAL
    return faa


def news_of(service, clock, fetcher, switched_on=("ukmto",), switched_off=()) -> NewsStore:
    easa, nga, ukmto = Easa(), Nga(), Ukmto()
    easa.url, nga.base, ukmto.url = f"{service.base}/easa", f"{service.base}/nga/", f"{service.base}/ukmto"
    easa.hosts = nga.hosts = ukmto.hosts = LOCAL
    return NewsStore([easa, nga, ukmto], switched_off=switched_off, switched_on=switched_on, clock=clock,
                     fetcher=fetcher)


def store_of(service, clock, fetcher, news, folder=None, shapes=True) -> AdvisoriesStore:
    faa = faa_of(service)

    async def loader():
        return made_up_shapes(*SHAPES) if shapes else None

    return AdvisoriesStore([MadeUpGov(), faa], folder=folder, fetcher=fetcher, clock=clock,
                           notices=Notices(news, faa, loader=loader))


# ------------------------------------------------------------------ the FAA's list

def test_the_faa_reader():
    entries, areas, updated = read_restrictions(FAA_PAGE)
    assert set(entries) == {"IQ", "KP", "HT", "SA", "SY"}          # not the US, not Canada, not the index
    assert entries["IQ"] == {"name": "Iraq", "anchor": "Iraq", "rules": ["SFAR 901"], "notices": []}  # the pointer
    assert entries["KP"]["name"] == "Korea, North" and entries["KP"]["anchor"] == "NKorea"
    assert entries["KP"]["rules"] == ["SFAR 902"]
    assert entries["HT"]["rules"] == ["NOTAM A0903/26"] and entries["HT"]["notices"] == []    # a ban by NOTAM
    assert entries["SA"] == {"name": "Saudi Arabia", "anchor": "saudi_arabia", "rules": [], "notices": ["A0905/26"]}
    assert entries["SY"]["rules"] == ["SFAR 903"] and entries["SY"]["notices"] == ["A0906/26"]
    assert areas == [["Central America", False, 1]]                  # an area, never given to a country
    assert updated == datetime(2026, 10, 13, tzinfo=timezone.utc).timestamp()
    assert place_of("Korea, North") == "KP" and place_of("Russian Federation") == "RU"
    assert place_of("Persian Gulf and Gulf of Oman") is None
    for body in (b"<html><main>nothing</main></html>", b"not html", b"<main>KICZ</main>"):
        with pytest.raises(SourceError):
            read_restrictions(body)


def test_a_kept_faa_entry_is_checked_field_by_field():
    good = {"name": "Iraq", "anchor": "Iraq", "rules": ["SFAR 901"], "notices": ["A0901/26"]}
    assert entry_ok(good) == good
    for bad in ({**good, "rules": ["DROP TABLE"]}, {**good, "anchor": "a b"}, {**good, "notices": "A0901/26"},
                {**good, "rules": [], "notices": []}, {**good, "name": ""}, "Iraq", None):
        assert entry_ok(bad) is None
    assert area_ok(["Made-up Gulf", False, 1]) == ["Made-up Gulf", False, 1]
    assert area_ok(["Made-up Gulf", "no", 1]) is None and area_ok(["x"]) is None


async def test_the_faa_is_asked_once_a_day_with_its_validators_and_kept(service, fetcher, tmp_path):
    clock = Clock()
    folder = tmp_path / "advisories"
    news = news_of(service, clock, fetcher, switched_on=(), switched_off=("easa", "nga"))
    store = store_of(service, clock, fetcher, news, folder=folder)
    faa = store.sources[1]
    assert service.paths() == []                                    # nothing before the layer is on
    await store.start()
    try:
        await wait_for(lambda: faa.fetched)
        assert service.paths() == ["/faa"]
        assert service.seen[0].headers["User-Agent"].startswith("MAATS/")
        assert "If-None-Match" not in service.seen[0].headers
        # Never again within the day, however often the store looks.
        clock.now += 23 * HOUR
        store.poke()
        await asyncio.sleep(0.2)
        assert service.paths() == ["/faa"]
        # A day later: asked "only if changed", and the 304 keeps what is held.
        clock.now += 2 * HOUR
        store.poke()
        await wait_for(lambda: len(service.seen) == 2)
        assert service.seen[1].headers.get("If-None-Match") and service.seen[1].headers.get("If-Modified-Since")
        await wait_for(lambda: faa.answered == clock.now)
        assert set(faa.entries) == {"IQ", "KP", "HT", "SA", "SY"}
        await wait_for(lambda: (folder / "faa-restrictions.json").exists())
    finally:
        await store.stop()
    # Its status entry: kind advisories, public domain, credited.
    status = {entry["id"]: entry for entry in store.status()}["faa-restrictions"]
    assert status["kind"] == "advisories" and status["licence"] == "Public domain (US Government work)"
    # The next start shows what was kept and asks nobody before the day is up.
    later = store_of(service, clock, fetcher, news, folder=folder)
    await later.start()
    try:
        await asyncio.sleep(0.2)
        assert len(service.seen) == 2
        assert set(later.sources[1].entries) == {"IQ", "KP", "HT", "SA", "SY"}
        assert later.sources[1].areas == [["Central America", False, 1]]
    finally:
        await later.stop()


def test_the_faa_page_is_opened_at_the_country():
    faa = FaaRestrictions()
    faa.entries = read_restrictions(FAA_PAGE)[0]
    assert faa.address("KP") == "https://www.faa.gov/air_traffic/publications/us_restrictions#NKorea"
    assert faa.address("FR") is None
    assert faa.notices_of("SY") == {"rules": ["SFAR 903"], "notices": 1, "page": True}


# ------------------------------------------------------------------ EASA's bulletins

def test_easa_bulletins_are_matched_by_their_own_country_and_name():
    assert easa_keys({"name": "Airspace of Syria", "country": "Syria"}) == {"SY"}
    assert easa_keys({"name": "Airspace of Russia and Belarus", "country": "Russia, Belarus"}) == {"RU", "BY"}
    assert easa_keys({"name": "Airspace of Iraq", "country": ""}) == {"IQ"}
    assert easa_keys({"name": "Airspace of the Made-up Region", "country": "Made-up Region"}) == set()
    assert easa_keys({"name": "Middle East", "country": None}) == set()


def test_easa_long_official_names_are_never_the_wrong_country():
    # The UN's long names, turned round or in brackets: North Korea is never South Korea, the Democratic
    # Republic of the Congo never the Republic of the Congo.
    for field in ("Korea (Democratic People's Republic of)", "Korea, Democratic People's Republic of",
                  "Democratic People's Republic of Korea", "DPRK", "Korea (DPRK)"):
        assert easa_keys({"name": "Airspace of made-up places", "country": field}) == {"KP"}, field
    for field in ("Congo (Democratic Republic of the)", "Congo, The Democratic Republic of the",
                  "Congo, Democratic Republic of the", "Democratic Republic of the Congo", "Congo (DRC)", "DR Congo"):
        assert easa_keys({"name": "Airspace of made-up places", "country": field}) == {"CD"}, field
    assert easa_keys({"name": "x", "country": "Republic of the Congo"}) == {"CG"}
    assert easa_keys({"name": "x", "country": "Syrian Arab Republic"}) == {"SY"}
    assert easa_keys({"name": "x", "country": "Iran (Islamic Republic of)"}) == {"IR"}
    assert easa_keys({"name": "x", "country": "Republic of Moldova"}) == {"MD"}
    # A list: each piece on its own, a name with "and" in it kept whole.
    assert easa_keys({"name": "Airspace of Bosnia and Herzegovina, Serbia", "country": ""}) == {"BA", "RS"}
    assert easa_keys({"name": "Airspace of Republic of the Congo and Democratic Republic of the Congo",
                      "country": ""}) == {"CG", "CD"}
    # A bare "Korea" or "Congo" out of a longer field that says "Democratic" names nothing.
    assert easa_keys({"name": "x", "country": "Korea; Democratic Made-up Republic"}) == set()
    assert place_of("Congo, Democratic Republic of the") == "CD" and place_of("Korea, South") == "KR"


# ------------------------------------------------------------------ the distance rule

def test_the_distance_rule():
    reach = Reach(made_up_shapes(("FR", [box(0, 40, 10, 50)]), ("RU", [box(170, 60, 180, 70)])),
                  km=REACH_NM * 1.852)
    assert reach.near(45.0, 5.0) == {"FR"}                          # inside its land
    # 150 NM east of the made-up coast at 45 N (1 degree of longitude there is about 78.6 km): near.
    assert reach.near(45.0, 10.0 + 150 * 1.852 / 78.62) == {"FR"}
    assert 270 < reach.distance("FR", 45.0, 10.0 + 150 * 1.852 / 78.62) < 286
    # 250 NM out: not near.
    assert reach.near(45.0, 10.0 + 250 * 1.852 / 78.62) == set()
    # North of the box: 3 degrees of latitude is about 334 km, 180 NM.
    assert reach.near(53.0, 5.0) == {"FR"} and reach.near(54.0, 5.0) == set()
    # The 180 degree line is a cut of the map, not a coast: a point just across it is measured to the real
    # edges (5 degrees of latitude away, about 556 km), not to the cut 235 km away.
    assert reach.near(65.0, -175.0) == set()
    assert reach.distance("RU", 65.0, -175.0) > 500
    assert reach.distance("ZZ", 0.0, 0.0) is None


def test_a_land_with_no_code_counts_for_the_country_its_advice_covers():
    # Made-up "Somaliland" (no two-letter code, as Natural Earth's) beside made-up Somalia: a point off its
    # coast is near Somalia, whose governments' advice includes it; the land itself is inside Somalia.
    reach = Reach(made_up_shapes(("SO", [box(41, -1, 51, 8)]), ("A3:SOL", [box(43, 8, 49, 11)]),
                                 ("A3:ZZZ", [box(0, 0, 1, 1)])), km=REACH_NM * KM_PER_NM)
    assert reach.near(11.5, 45.0) == {"SO"}                         # off the north coast, 3.5 degrees from SO's own
    assert reach.distance("SO", 10.0, 45.0) == 0.0                  # inside the folded-in land
    assert len(reach) == 1 and reach.near(0.5, 0.5) == set()        # another land with no code: no row, not measured


def test_the_index_of_countries_never_misses_one():
    # Every country within the distance, by the index, as by measuring to every country (`distance`),
    # including across the 180 degree line and near the poles.
    shapes = made_up_shapes(("FR", [box(0, 40, 10, 50)]), ("RU", [box(170, 60, 180, 70), box(-180, 60, -170, 70)]),
                            ("FJ", [box(177, -19, 180, -16), box(-180, -19, -178, -16)]),
                            ("AQ", [box(-180, -90, 180, -70)]), ("GL", [box(-60, 70, -20, 83)]),
                            ("YE", [box(42, 12, 52, 18)]), ("DJ", [box(41, 11, 43, 12.5)]))
    km = REACH_NM * KM_PER_NM
    reach = Reach(shapes, km=km)
    spots = random.Random(5)
    points = [(spots.uniform(-89.5, 89.5), spots.uniform(-180, 180)) for _ in range(1500)]
    points += [(spots.uniform(-25, 75), spots.choice((179.9, -179.9, 175.0, -175.0))) for _ in range(200)]
    for lat, lon in points:
        every = {key for key in ("FR", "RU", "FJ", "AQ", "GL", "YE", "DJ") if reach.distance(key, lat, lon) <= km}
        assert reach.near(lat, lon) == every, (lat, lon)
        assert reach.near(lat, lon, known={"FR"}) == every - {"FR"}


# ------------------------------------------------------------------ the store

async def test_the_rows_carry_counts_of_notices_and_nothing_else_changes(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    store = store_of(service, clock, fetcher, news)
    await store.start()
    try:
        # News is off: Travel advice asks EASA, NGA and UKMTO itself (UKMTO is switched on in News here).
        await wait_for(lambda: all(source.answered for source in news.sources) and store.sources[1].fetched)
        await wait_for(lambda: placed(store))
        await asyncio.sleep(0.1)
        listing = store.listing()
    finally:
        await store.stop()
    assert not service.overlapped                                   # one request at a time
    assert sorted(set(service.paths())) == ["/easa", "/faa", "/nga/DailyMemARC.txt", "/nga/DailyMemIV.txt",
                                            "/nga/DailyMemLAN.txt", "/nga/DailyMemPAC.txt", "/nga/DailyMemXII.txt",
                                            "/ukmto"]
    assert len(service.paths()) == len(set(service.paths()))       # each once
    rows = {row["key"]: row for row in listing["rows"]}
    # The governments' columns are as they were: one government, no other column, no score.
    assert [gov["id"] for gov in listing["govs"]] == ["us"]
    assert all(set(row) <= {"key", "name", "advice", "notices"} and set(row["advice"]) == {"us"} for row in rows.values())
    # EASA: the active bulletins, by their own country; the withdrawn one and the one naming no country count nowhere.
    assert rows["SY"]["notices"]["easa"] == {"count": 1, "names": ["Airspace of Syria"], "page": True}
    assert rows["YE"]["notices"]["easa"]["count"] == 1
    assert "notices" not in rows["FR"]
    # The FAA's list: the countries it names that have a row.
    assert rows["SY"]["notices"]["faa"] == {"rules": ["SFAR 903"], "notices": 1, "page": True}
    assert rows["SA"]["notices"] == {"faa": {"rules": [], "notices": 1, "page": True}}
    # NGA: in force, of the kinds taken, within 200 NM of the land (made-up Yemen's south coast is 2 degrees,
    # about 120 NM, away): the attack and the mines of 60 days ago; not the survey, not the one cancelled,
    # not the one in the far south. No page (nothing of NGA's is opened).
    assert rows["YE"]["notices"]["nga"] == {"count": 2, "page": False}
    # UKMTO: the last 30 days with a position near: 3 and 20 days ago; not 40 days ago, not the hidden one.
    assert rows["YE"]["notices"]["ukmto"] == {"count": 2, "page": True}
    assert "nga" not in rows["SA"]["notices"] and "ukmto" not in rows["SA"]["notices"]     # 8 degrees away
    notes = listing["notices"]
    assert notes["reach_nm"] == 200 and notes["days"] == 30 and notes["outlines"] == "ready"
    assert notes["sources"] == [["easa", "EASA", "live"], ["faa", "FAA", "live"], ["nga", "NGA", "live"],
                                ["ukmto", "UKMTO", "live"]]
    assert notes["areas"] == [["Central America", False, 1]] and notes["made_up"] is False


async def test_the_open_route_opens_only_the_notices_a_row_has(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    store = store_of(service, clock, fetcher, news)
    store.sources[1].url = "https://www.faa.gov/air_traffic/publications/us_restrictions"
    store.sources[1].entries = read_restrictions(FAA_PAGE)[0]
    store.sources[1].next_at = NOW + DAY                            # held: not asked
    await store.start()
    try:
        await wait_for(lambda: all(source.answered for source in news.sources))
        await wait_for(lambda: placed(store))
        assert store.open_address("easa:SY") == EASA_PAGE
        assert store.open_address("ukmto:YE") == UKMTO_PAGE
        assert store.open_address("faa:SY") == "https://www.faa.gov/air_traffic/publications/us_restrictions#Syria"
        for none in ("nga:YE", "easa:FR", "ukmto:SA", "faa:FR", "tension:YE"):
            assert store.open_address(none) is None
    finally:
        await store.stop()
    assert store.open_address("easa:SY") is None                    # the layer is off


async def test_a_source_switched_off_in_news_is_neither_asked_nor_shown(service, fetcher):
    clock = Clock()
    # UKMTO is opt-in: not switched on in News, it is not asked here either. EASA switched off: the same.
    news = news_of(service, clock, fetcher, switched_on=(), switched_off=("easa",))
    store = store_of(service, clock, fetcher, news)
    await store.start()
    try:
        await wait_for(lambda: news.sources[1].answered and store.sources[1].fetched)
        await wait_for(lambda: placed(store))
        await asyncio.sleep(0.1)
        listing = store.listing()
    finally:
        await store.stop()
    assert "/ukmto" not in service.paths() and "/easa" not in service.paths()
    rows = {row["key"]: row for row in listing["rows"]}
    assert "ukmto" not in rows["YE"]["notices"] and "easa" not in rows["YE"]["notices"]
    assert rows["YE"]["notices"]["nga"]["count"] == 2
    assert dict((one[0], one[2]) for one in listing["notices"]["sources"]) == {
        "easa": "off", "faa": "live", "nga": "live", "ukmto": "off"}


async def test_while_news_runs_a_source_travel_advice_asks_nobody_for_it(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    await news.start()
    store = store_of(service, clock, fetcher, news)
    try:
        await wait_for(lambda: all(source.answered for source in news.sources))
        asked = len(service.seen)
        await store.start()
        await wait_for(lambda: store.sources[1].fetched)
        await wait_for(lambda: placed(store))
        await asyncio.sleep(0.2)
        # Only the FAA's list was asked by Travel advice: EASA, NGA and UKMTO are the News layer's to ask.
        assert service.paths()[asked:] == ["/faa"]
        rows = {row["key"]: row for row in store.listing()["rows"]}
        assert rows["YE"]["notices"]["nga"]["count"] == 2 and rows["YE"]["notices"]["ukmto"]["count"] == 2
    finally:
        await store.stop()
        await news.stop()


async def test_what_travel_advice_asked_is_handed_to_news_never_asked_twice(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    store = store_of(service, clock, fetcher, news)
    await store.start()
    try:
        await wait_for(lambda: all(source.answered for source in news.sources))
        await asyncio.sleep(0.1)
        asked = len(service.seen)
        # The News layer comes on: it takes in what was read (as a first answer: no alert) and asks nobody.
        await news.start()
        await wait_for(lambda: {item["source_id"] for item in news.listing()["items"]} == {"easa", "nga", "ukmto"})
        await asyncio.sleep(0.2)
        assert len(service.seen) == asked
        assert news.alerts() == []                                  # a fill: nothing flashes
        # Due again (13 hours on): News asks them, once each; Travel advice does not ask them as well.
        clock.now += 13 * HOUR
        store.poke()
        news._poke.set()
        await wait_for(lambda: {"/easa", "/ukmto"} <= set(service.paths()[asked:]))
        await asyncio.sleep(0.3)
        later = [path for path in service.paths()[asked:] if path != "/faa"]
        assert len(later) == len(set(later)), later
    finally:
        await news.stop()
        await store.stop()


async def test_nothing_is_asked_while_travel_advice_is_off(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    store = store_of(service, clock, fetcher, news)
    await store.start()
    await wait_for(lambda: all(source.answered for source in news.sources) and store.sources[1].fetched)
    await store.stop()
    asked = len(service.seen)
    clock.now += 3 * DAY
    await asyncio.sleep(0.2)
    assert len(service.seen) == asked
    assert store.listing() == {"on": False, "rev": 0, "govs": [], "rows": [], "alerts": []}


async def test_without_the_outlines_the_sea_is_not_counted_and_the_panel_is_told(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher)
    store = store_of(service, clock, fetcher, news, shapes=False)
    await store.start()
    try:
        await wait_for(lambda: all(source.answered for source in news.sources))
        await wait_for(lambda: store.notices.outlines == "none")
        listing = store.listing()
    finally:
        await store.stop()
    rows = {row["key"]: row for row in listing["rows"]}
    assert listing["notices"]["outlines"] == "none"
    assert "nga" not in rows["YE"]["notices"] and "ukmto" not in rows["YE"]["notices"]
    assert rows["YE"]["notices"]["easa"]["count"] == 1               # EASA needs no outline


async def test_the_outlines_are_looked_for_again_later(service, fetcher):
    # Not on this PC at first (the place lists not installed): looked for again an hour later, then counted.
    clock = Clock()
    news = news_of(service, clock, fetcher)
    there = []

    async def loader():
        there.append(clock.now)
        return made_up_shapes(*SHAPES) if len(there) > 1 else None

    faa = faa_of(service)
    store = AdvisoriesStore([MadeUpGov(), faa], fetcher=fetcher, clock=clock, notices=Notices(news, faa, loader=loader))
    await store.start()
    try:
        await wait_for(lambda: store.notices.outlines == "none" and all(source.answered for source in news.sources))
        store.poke()
        await asyncio.sleep(0.2)
        assert len(there) == 1                                      # not again before the hour is up
        clock.now += OUTLINES_RETRY_SECONDS + 1
        store.poke()
        await wait_for(lambda: placed(store))
        rows = {row["key"]: row for row in store.listing()["rows"]}
        assert len(there) == 2 and store.listing()["notices"]["outlines"] == "ready"
        assert rows["YE"]["notices"]["ukmto"]["count"] == 2
    finally:
        await store.stop()


class StubNews:
    """The News layer as Notices sees it: every source switched on, none run by News."""
    def __init__(self, *sources):
        self.sources = list(sources)
        self.woken = 0

    def source_of(self, source_id):
        return next((source for source in self.sources if source.id == source_id), None)

    def enabled(self, source):
        return True

    def runs(self, source):
        return False

    def wake(self):
        self.woken += 1


async def test_a_report_moved_under_the_same_number_is_placed_again():
    ukmto = Ukmto()
    ukmto.reports = [{"id": "7-2026", "at": NOW - DAY, "lat": 10.0, "lon": 47.0}]          # off made-up Yemen
    notices = Notices(StubNews(ukmto), None, loader=None)
    notices.reach = Reach(made_up_shapes(*SHAPES), km=REACH_NM * KM_PER_NM)
    assert await notices.place(NOW)
    assert notices.summary(NOW)["YE"]["ukmto"]["count"] == 1
    assert not await notices.place(NOW)                             # placed once: not again
    ukmto.reports = [{"id": "7-2026", "at": NOW - DAY, "lat": 45.0, "lon": 12.0}]          # corrected: off France
    assert await notices.place(NOW)
    summary = notices.summary(NOW)
    assert "YE" not in summary and summary["FR"]["ukmto"]["count"] == 1


async def test_a_fault_in_the_counts_never_stops_the_governments_advice(caplog):
    class Broken(Notices):
        async def place(self, now):
            raise ValueError("a made-up fault in the sea counts")

    class BrokenSummary(Notices):
        def summary(self, now):
            raise ValueError("a made-up fault in the counts")

    for broken in (Broken(None, None), BrokenSummary(None, None)):
        store = AdvisoriesStore([MadeUpGov()], notices=broken, clock=Clock())
        await store.start()
        try:
            await wait_for(lambda: store.sources[0].fetched)
            await asyncio.sleep(0.1)
            listing = store.listing()
            assert not store._task.done()                           # the loop goes on
            assert [entry["state"] for entry in store.status()] == ["live"]
            assert len(listing["rows"]) == 4 and all("notices" not in row for row in listing["rows"])
            assert listing["notices"]["fault"] is True and listing["notices"]["sources"] == []
        finally:
            await store.stop()
    # Switched on again: the counts are tried afresh.
    store = AdvisoriesStore([MadeUpGov()], notices=Notices(None, None), clock=Clock())
    store.notices.fault = True
    await store.start()
    try:
        assert store.listing()["notices"]["fault"] is False
    finally:
        await store.stop()


async def test_a_fault_while_asking_a_shared_source_stops_only_the_counts():
    easa = Easa()

    async def broken(*_args, **_kwargs):
        raise ValueError("made-up")

    notices = Notices(StubNews(easa), None)
    notices.shared["easa"].poll = broken                            # a bug outside the source's own guard
    store = AdvisoriesStore([MadeUpGov()], notices=notices, clock=Clock())
    await store.start()
    try:
        await wait_for(lambda: notices.fault and store.sources[0].fetched)
        await asyncio.sleep(0.1)
        assert not store._task.done() and len(store.listing()["rows"]) == 4
        assert store._askable() == store.sources                    # the shared source is not tried again
    finally:
        await store.stop()


async def test_the_news_loop_waits_while_travel_advice_asks_and_wakes_when_it_is_done(service, fetcher):
    clock = Clock()
    news = news_of(service, clock, fetcher, switched_on=())
    easa = news.sources[0]
    turns = 0
    adopt = news._adopt

    def counting(now):
        nonlocal turns
        turns += 1
        return adopt(now)

    news._adopt = counting
    easa.asking, easa.next_at = True, 0.0                           # Travel advice's request is in the queue
    for other in news.sources[1:]:
        other.next_at = NOW + DAY
    await news.start()
    try:
        await asyncio.sleep(0.5)
        assert turns <= 3, turns                                    # not spinning while it waits
        assert service.paths() == []                                # and never asking it as well
        # Travel advice's answer comes: News is woken, takes it in and asks nobody.
        notices = Notices(news, None)
        easa.asking = False
        easa.url = f"{service.base}/easa"

        async def answered(fetcher_, now):
            return []

        easa.fetch = answered
        await notices.shared["easa"].poll(fetcher, clock)
        before = turns
        await wait_for(lambda: turns > before, timeout=1.0)
        assert service.paths() == []
    finally:
        await news.stop()


def test_the_faa_status_entry_says_it_is_no_government():
    store = AdvisoriesStore([MadeUpGov(), FaaRestrictions()])
    assert [(entry["id"], entry["notice"]) for entry in store.status()] == [
        ("made-up-gov", False), ("faa-restrictions", True)]


# ------------------------------------------------------------------ the routes (--source fake)

async def test_the_made_up_notices_and_their_route(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"advisories": True})
    message = await next_message(ws, "advisories")
    while not any(row["key"] == "YE" and "faa" in row.get("notices", {}) for row in message["rows"]):
        message = await next_message(ws, "advisories", timeout=8)
    rows = {row["key"]: row for row in message["rows"]}
    assert rows["YE"]["notices"]["faa"] == {"rules": ["SFAR 901"], "notices": 1, "page": True}
    assert rows["YE"]["notices"]["nga"] == {"count": 3, "page": False}
    assert "notices" not in rows["FR"]
    assert [gov["id"] for gov in message["govs"]] == ["us", "ca", "uk"]          # no column for the notices
    assert message["notices"]["made_up"] is True and message["notices"]["areas"] == [["Made-up Gulf", False, 1]]
    assert (await client.post("/api/open", json={"advisory": "ukmto:YE"})).status == 204
    assert (await client.post("/api/open", json={"advisory": "nga:YE"})).status == 404
    assert (await client.post("/api/open", json={"advisory": "faa:FR"})).status == 404
    assert client.engine.advisories.opened == ["https://advice.example/notices/ukmto/ye"]
    await ws.close()
