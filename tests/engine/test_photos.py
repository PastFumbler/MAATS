"""The photo in the details panel: where the engine looks, what it hands to the
page, what it remembers, how it paces itself, and the routes.

No network: Planespotters, Wikimedia Commons, Wikidata and Airport-Data are
played by one small server on this PC that answers in the shape of the real
services. Every registration, name, number and address in here is made up;
the picture addresses are never fetched by anybody.
"""

import asyncio
import json
import os

import pytest
from aiohttp import web

from conftest import TOKEN
from engine import PLAIN_USER_AGENT, PRODUCT, PROJECT_URL
from engine import photos as photos_module
from engine.photos import (CEILINGS, KEEP_SECONDS, KEEP_UNSURE_SECONDS, NOT_FOUND, PAGE_HOSTS, SHIP_REQUESTS,
                           PICTURE_HOSTS, FakePhotos, NoPhotos, Photos, address_on, airportdata_photo,
                           clean_name, commons_photo, commons_title, imo_of, make_photos,
                           licence_address, planespotters_photo, real_hex, registration_of, sample_picture,
                           tidy_hints, wikidata_names)
from engine.policy import PHOTO_HOSTS, page_policy

PLANE = "p:4ca123"                    # a made-up address
REG = "OH-TST"                        # a made-up registration
SHIP = "s:230990010"
IMO = "1111117"                       # seven digits whose last one checks the others


# ------------------------------------------------- answers in the real shapes

def planespotters_answer(photographer="Test Spotter", host="t.plnspttrs.net", number="1000001"):
    return {"photos": [{
        "id": number,
        "thumbnail": {"src": f"https://{host}/10000/{number}_abcdef0123_t.jpg",
                      "size": {"width": 200, "height": 133}},
        "thumbnail_large": {"src": f"https://{host}/10000/{number}_abcdef0123_280.jpg",
                            "size": {"width": 420, "height": 280}},
        "link": f"https://www.planespotters.net/photo/{number}/oh-tst-test-air-sample-100?utm_source=api",
        "photographer": photographer}]}


def commons_page(number, title, artist='<a href="//commons.wikimedia.org/wiki/User:Sample">Sam Sample</a>',
                 licence="CC BY-SA 4.0", licence_url="https://creativecommons.org/licenses/by-sa/4.0",
                 required="true", mime="image/jpeg", host="thumb.wikimedia.org", width=500, height=333):
    name = title[len("File:"):].replace(" ", "_")
    meta = {"AttributionRequired": {"value": required, "source": "commons-desc-page", "hidden": ""}}
    if artist is not None:
        meta["Artist"] = {"value": artist, "source": "commons-desc-page"}
    if licence is not None:
        meta["LicenseShortName"] = {"value": licence, "source": "commons-desc-page", "hidden": ""}
    if licence_url is not None:
        meta["LicenseUrl"] = {"value": licence_url, "source": "commons-desc-page"}
    return {"pageid": number, "ns": 6, "title": title, "imagerepository": "local", "imageinfo": [{
        "size": 2000000, "width": 2400, "height": 1600,
        "thumburl": f"https://{host}/wikipedia/commons/thumb/a/a0/{name}/500px-{name}"
                    "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "thumbwidth": width, "thumbheight": height,
        "url": f"https://upload.wikimedia.org/wikipedia/commons/a/a0/{name}",
        "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{name}",
        "extmetadata": meta, "mime": mime}]}


def commons_answer(*pages):
    return {"batchcomplete": "", "query": {"pages": {str(page["pageid"]): page for page in pages}}}


def subcategory(number, name):
    return {"pageid": number, "ns": 14, "title": f"Category:{name}"}


def wikidata_answer(file=None, category=None):
    row = {"item": {"type": "uri", "value": "http://www.wikidata.org/entity/Q1"}}
    if file:
        row["img"] = {"type": "uri",
                      "value": "http://commons.wikimedia.org/wiki/Special:FilePath/" + file.replace(" ", "%20")}
    if category:
        row["cat"] = {"type": "literal", "value": category}
    return {"head": {"vars": ["item", "img", "cat"]}, "results": {"bindings": [row]}}


def airportdata_answer(photographer="Test Snapper"):
    return {"status": 200, "count": 1, "data": [{
        "image": "https://airport-data.com/images/aircraft/thumbnails/001/000/001000001.jpg",
        "link": "https://airport-data.com/aircraft/photo/001000001",
        "photographer": photographer}]}


# ------------------------------------------------------------ pure functions

def test_a_name_given_as_html_becomes_plain_text():
    assert clean_name('<bdi><a href="https://example.invalid/q"><span title="a photographer">'
                      "Sam  Sample</span></a></bdi>") == "Sam Sample"
    assert clean_name("Tom &amp; Tim &lt;b&gt;") == "Tom & Tim b"
    assert clean_name("<script>alert(1)</script>") == "alert(1)"
    assert clean_name(None) == "" and clean_name(12) == "" and clean_name("  ") == ""
    long = clean_name("x" * 200)
    assert len(long) == 60 and long.endswith("…")
    # Nothing unseen stays in a name: no mark that turns the reading direction
    # round, no zero-width space, no control character. The joiners that some
    # scripts are written with do stay.
    assert clean_name("Bob\u202eevil\u200b") == "Bobevil"
    assert clean_name("\u2066Sam\u2069\x00 \x07Sample\u200f\ufeff\x1b[31m") == "Sam Sample[31m"
    assert clean_name("\u202e\u200b") == ""
    assert clean_name("\u0646\u0645\u0648\u0646\u0647\u200c\u0647\u0627") == "\u0646\u0645\u0648\u0646\u0647\u200c\u0647\u0627"


def test_a_licence_page_given_as_plain_http_is_linked_as_https():
    # Commons gives the older licences so ("http://creativecommons.org/licenses/by-sa/3.0/").
    assert licence_address("http://creativecommons.org/licenses/by-sa/3.0/") \
        == "https://creativecommons.org/licenses/by-sa/3.0/"
    assert licence_address("https://www.creativecommons.org/licenses/by/2.0/") \
        == "https://www.creativecommons.org/licenses/by/2.0/"
    assert licence_address("http://www.gnu.org/copyleft/fdl.html") == "https://www.gnu.org/copyleft/fdl.html"
    assert licence_address("https://creativecommons.org/publicdomain/zero/1.0/") \
        == "https://creativecommons.org/publicdomain/zero/1.0/"
    for bad in ("http://licences.elsewhere.example/by", "http://creativecommons.org.evil.example/by",
                "http://user@creativecommons.org/", "javascript:alert(1)", "ftp://creativecommons.org/x",
                "http://http://creativecommons.org/", "", None, 5):
        assert licence_address(bad) is None, bad
    photo, _ = commons_photo(commons_answer(commons_page(
        21, "File:Older.jpg", licence="CC BY-SA 3.0", licence_url="http://creativecommons.org/licenses/by-sa/3.0/")))
    assert photo["licence"] == "CC BY-SA 3.0"
    assert photo["licence_link"] == "https://creativecommons.org/licenses/by-sa/3.0/"


def test_only_plain_https_addresses_on_the_named_hosts_pass():
    hosts = ("t.plnspttrs.net",)
    good = "https://t.plnspttrs.net/1/2_280.jpg?x=1"
    assert address_on(good, hosts) == good                       # unchanged, to the letter
    for bad in ("http://t.plnspttrs.net/1.jpg", "https://evil.example/1.jpg",
                "https://t.plnspttrs.net.evil.example/1.jpg", "https://user@t.plnspttrs.net/1.jpg",
                "https://t.plnspttrs.net:8443/1.jpg", "https://t.plnspttrs.net/a b.jpg",
                "https://t.plnspttrs.net/a\".jpg", "javascript:alert(1)", "//t.plnspttrs.net/1.jpg",
                " https://t.plnspttrs.net/1.jpg", "https://T.PLNSPTTRS.NET@evil.example/", None, 5, ""):
        assert address_on(bad, hosts) is None, bad


def test_which_plane_addresses_and_registrations_are_believed():
    assert real_hex("p:4CA123") == "4ca123"
    for junk in ("p:~4ca123", "p:000000", "p:000001", "p:0000ff", "p:ffffff", "p:4ca12", "p:4ca12g",
                 "s:230990010", "4ca123", None):
        assert real_hex(junk) is None, junk
    assert registration_of(" oh-tst ") == "OH-TST" and registration_of("N123AB") == "N123AB"
    for junk in ("", "A", "OH TST", "OH-TST/../x", "OH-TST?x=1", "TOOLONGTOBEONE", None, 7):
        assert registration_of(junk) is None, junk


def test_which_ship_numbers_and_commons_names_are_believed():
    assert imo_of("1111117") == "1111117" and imo_of(1111117) == "1111117"
    for junk in ("1111110", "111111", "11111179", "IMO 1111117", None, True, 9.0):
        assert imo_of(junk) is None, junk
    assert commons_title("https://commons.wikimedia.org/wiki/File:Sample_Ship_(2020).jpg", "File") \
        == "Sample Ship (2020).jpg"
    assert commons_title("https://commons.wikimedia.org/wiki/Category:IMO_1111117", "Category") == "IMO 1111117"
    assert commons_title("File:Sample Ship.jpg", "File") == "Sample Ship.jpg"
    assert commons_title("IMO 1111117", "Category") == "IMO 1111117"
    assert commons_title("https://commons.wikimedia.org/wiki/Special:FilePath/Sample%20Ship.jpg", "File") \
        == "Sample Ship.jpg"
    for junk in ("https://evil.example/wiki/File:Sample.jpg", "https://commons.wikimedia.org/w/index.php?x",
                 "https://commons.wikimedia.org/wiki/Category:Sample", "Sample|Other.jpg", "A#b.jpg",
                 "", "x" * 700, None):
        assert commons_title(junk, "File") is None, junk


def test_hints_are_checked_before_anything_is_asked():
    assert tidy_hints(PLANE, {"registration": "oh-tst", "imo": IMO}) == {"hex": "4ca123", "registration": REG}
    assert tidy_hints("p:~4ca123", {"registration": REG}) == {"registration": REG}
    assert tidy_hints("p:~4ca123", {}) == {}
    assert tidy_hints(SHIP, {"imo": IMO, "registration": REG,
                             "commons_file": "https://commons.wikimedia.org/wiki/File:Sample.jpg",
                             "commons_category": "https://commons.wikimedia.org/wiki/Category:IMO_1111117"}) \
        == {"imo": IMO, "file": "Sample.jpg", "category": "IMO 1111117"}
    assert tidy_hints(SHIP, {"imo": "1234560"}) == {} and tidy_hints(SHIP, None) == {}
    assert tidy_hints("c:fake-cameras:1", {"imo": IMO}) == {}


def test_a_planespotters_answer_is_read_and_its_addresses_are_left_as_they_are():
    answer = planespotters_answer()
    assert planespotters_photo(answer) == {
        "found": True, "url": "https://t.plnspttrs.net/10000/1000001_abcdef0123_280.jpg",
        "width": 420, "height": 280, "credit": "Photo: Test Spotter / Planespotters.net",
        "licence": None, "licence_link": None,
        "page": "https://www.planespotters.net/photo/1000001/oh-tst-test-air-sample-100?utm_source=api",
        "source": "Planespotters.net"}
    # Only the small thumbnail is usable: that one is taken.
    small = planespotters_answer()
    small["photos"][0]["thumbnail_large"]["src"] = "https://elsewhere.example/big.jpg"
    assert planespotters_photo(small)["url"].endswith("_t.jpg") and planespotters_photo(small)["width"] == 200
    # No photographer, no page of its own, or a picture somewhere else: no photo.
    for spoil in ({"photographer": ""}, {"photographer": None}, {"link": "https://evil.example/photo/1"},
                  {"link": "http://www.planespotters.net/photo/1"}):
        assert planespotters_photo({"photos": [{**answer["photos"][0], **spoil}]}) is None, spoil
    assert planespotters_photo(planespotters_answer(host="cdn.elsewhere.example")) is None
    for odd in ({"photos": []}, {"photos": None}, {"photos": ["x", 3]}, {}, [], None, "no"):
        assert planespotters_photo(odd) is None


def test_a_commons_answer_gives_author_licence_and_page():
    answer = commons_answer(commons_page(11, "File:Sample Air OH-TST at Testfield.jpg"))
    photo, sub = commons_photo(answer)
    assert sub is None and photo == {
        "found": True,
        "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Sample_Air_OH-TST_at_Testfield.jpg/"
               "500px-Sample_Air_OH-TST_at_Testfield.jpg"
               "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "width": 500, "height": 333, "credit": "Photo: Sam Sample / Wikimedia Commons",
        "licence": "CC BY-SA 4.0", "licence_link": "https://creativecommons.org/licenses/by-sa/4.0",
        "page": "https://commons.wikimedia.org/wiki/File:Sample_Air_OH-TST_at_Testfield.jpg",
        "source": "Wikimedia Commons"}


def test_commons_pictures_that_may_not_be_shown_are_passed_over():
    usable = commons_page(15, "File:Fifth.jpg")
    spoiled = [
        commons_page(10, "File:No licence.jpg", licence=None),
        commons_page(11, "File:No author.jpg", artist=None),                     # attribution required
        commons_page(12, "File:A drawing.svg", mime="image/svg+xml"),
        commons_page(13, "File:A film.webm", mime="video/webm"),
        commons_page(14, "File:Elsewhere.jpg", host="pictures.elsewhere.example"),
    ]
    assert commons_photo(commons_answer(*spoiled)) == (None, None)
    photo, _ = commons_photo(commons_answer(*spoiled, usable))
    assert photo["page"].endswith("File:Fifth.jpg")
    # No author is fine where the licence asks for none; a strange licence page is not linked.
    free, _ = commons_photo(commons_answer(commons_page(
        16, "File:Old.jpg", artist=None, required="false", licence="Public domain",
        licence_url="https://licences.elsewhere.example/pd")))
    assert free["credit"] == "Photo: Wikimedia Commons" and free["licence"] == "Public domain"
    assert free["licence_link"] is None


def test_of_several_commons_pictures_the_one_named_after_the_vehicle_wins():
    answer = commons_answer(commons_page(1, "File:An airport in the rain.jpg"),
                            commons_page(2, "File:Sample Air OH-TST landing.jpg"),
                            commons_page(3, "File:Another OH-TST.jpg"))
    assert commons_photo(answer, "oh-tst")[0]["page"].endswith("Sample_Air_OH-TST_landing.jpg")
    assert commons_photo(answer, "")[0]["page"].endswith("An_airport_in_the_rain.jpg")
    assert commons_photo(answer, "ZZ-ZZZ")[0]["page"].endswith("An_airport_in_the_rain.jpg")


def test_a_category_of_sub_categories_names_the_first():
    answer = commons_answer(subcategory(5, "Sample Ship (ship, 2018)"), subcategory(6, "Other"))
    assert commons_photo(answer) == (None, "Sample Ship (ship, 2018)")
    for odd in ({"batchcomplete": ""}, {"query": {}}, {"query": {"pages": []}}, None, []):
        assert commons_photo(odd) == (None, None)


def test_wikidata_and_airport_data_answers():
    assert wikidata_names(wikidata_answer("Sample Ship (cropped).jpg", "IMO 1111117")) \
        == ("Sample Ship (cropped).jpg", "IMO 1111117")
    assert wikidata_names(wikidata_answer(category="IMO 1111117")) == (None, "IMO 1111117")
    assert wikidata_names({"results": {"bindings": []}}) == (None, None)
    assert wikidata_names(None) == (None, None)

    assert airportdata_photo(airportdata_answer()) == {
        "found": True, "url": "https://airport-data.com/images/aircraft/thumbnails/001/000/001000001.jpg",
        "width": None, "height": None, "credit": "Photo: Test Snapper / Airport-Data.com",
        "licence": None, "licence_link": None,
        "page": "https://airport-data.com/aircraft/photo/001000001", "source": "Airport-Data.com"}
    full_size = airportdata_answer()
    full_size["data"][0]["image"] = "https://airport-data.com/images/aircraft/001/000/001000001.jpg"
    assert airportdata_photo(full_size) is None                  # only the thumbnail may be shown
    # Nor an address that names the thumbnails' folder and then climbs out of it again.
    for climbing in ("https://airport-data.com/images/aircraft/thumbnails/../001/1.jpg",
                     "https://airport-data.com/images/aircraft/thumbnails/%2e%2e/001/1.jpg",
                     "https://airport-data.com/images/aircraft/thumbnails/%2E%2E/001/1.jpg",
                     "https://airport-data.com/images/aircraft/thumbnails/..%2f001/1.jpg",
                     "https://airport-data.com/x/thumbnails//../../images/aircraft/001/1.jpg"):
        full_size["data"][0]["image"] = climbing
        assert airportdata_photo(full_size) is None, climbing
    assert airportdata_photo(airportdata_answer(photographer="")) is None
    assert airportdata_photo({"status": 404, "error": "Aircraft thumbnail not found."}) is None


def test_the_policy_names_exactly_the_hosts_pictures_may_come_from():
    named = [entry for entry, why in PHOTO_HOSTS]
    assert all(why for _, why in PHOTO_HOSTS)
    assert sorted(named) == sorted(f"https://{host}" for hosts in PICTURE_HOSTS.values() for host in hosts)
    assert sorted(named) == sorted(Photos().picture_sources())
    assert not any("*" in entry for entry in named)

    with_photos = page_policy(51234, None, Photos().picture_sources())
    img = next(part for part in with_photos.split("; ") if part.startswith("img-src"))
    assert img == ("img-src 'self' data: https://t.plnspttrs.net https://thumb.wikimedia.org "
                   "https://upload.wikimedia.org https://airport-data.com")
    # Pictures only: no other directive grows, and nobody can add a host of his own.
    without = page_policy(51234)
    assert [part for part in with_photos.split("; ") if not part.startswith("img-src")] \
        == [part for part in without.split("; ") if not part.startswith("img-src")]
    assert page_policy(51234, None, ["https://evil.example", "*", "https:"]) == without
    assert FakePhotos().picture_sources() == [] and NoPhotos().picture_sources() == []


# ------------------------------------------------------- the stand-in services

class Services:
    """Plays the four services on one port. What each answers is set by the test."""

    def __init__(self):
        self.asked = []                    # (service, path, query, headers) of every request
        self.planespotters = {}            # "hex/4ca123" or "reg/OH-TST" -> answer
        self.commons = {}                  # "Category:..." or "File:..." -> answer
        self.wikidata = {}                 # IMO number -> answer
        self.airportdata = {}              # hex in capitals -> answer
        self.fail = {}                     # service -> (status, headers)
        self.delay = 0.0

    def count(self, service=None):
        return sum(1 for name, *_ in self.asked if service in (None, name))

    async def _answer(self, service, request, found, missing):
        self.asked.append((service, request.path, dict(request.query), dict(request.headers)))
        if self.delay:
            await asyncio.sleep(self.delay)
        if service in self.fail:
            status, headers = self.fail[service]
            return web.Response(status=status, headers=headers, text="no")
        if found is None:
            if isinstance(missing, int):
                return web.Response(status=missing, text="{}", content_type="application/json")
            found = missing
        if isinstance(found, str):
            return web.Response(text=found, content_type="application/json")
        return web.json_response(found)

    async def planespotters_route(self, request):
        key = f"{request.match_info['by']}/{request.match_info['what']}"
        return await self._answer("planespotters", request, self.planespotters.get(key), {"photos": []})

    async def commons_route(self, request):
        key = request.query.get("gcmtitle") or request.query.get("titles")
        return await self._answer("commons", request, self.commons.get(key), {"batchcomplete": ""})

    async def wikidata_route(self, request):
        number = request.query["query"].split('"')[1]
        return await self._answer("wikidata", request, self.wikidata.get(number),
                                  {"head": {"vars": []}, "results": {"bindings": []}})

    async def airportdata_route(self, request):
        return await self._answer("airportdata", request, self.airportdata.get(request.query.get("m")), 404)

    def app(self):
        app = web.Application()
        app.add_routes([web.get("/ps/{by}/{what}", self.planespotters_route),
                        web.get("/commons", self.commons_route),
                        web.get("/wikidata", self.wikidata_route),
                        web.get("/ad", self.airportdata_route)])
        return app


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
async def services(aiohttp_server):
    services = Services()
    server = await aiohttp_server(services.app())
    services.base = f"http://127.0.0.1:{server.port}"
    return services


def photos_for(services, clock=None):
    base = services.base
    photos = Photos(clock or Clock(), apis={"planespotters": base + "/ps", "commons": base + "/commons",
                                            "wikidata": base + "/wikidata", "airportdata": base + "/ad"})
    for service in photos.services.values():
        service.gap_seconds = 0.0          # the tests do not wait a second between requests
    return photos


@pytest.fixture
async def photos(services):
    clock = Clock()
    photos = photos_for(services, clock)
    photos.clock = clock
    yield photos
    await photos.stop()


# ------------------------------------------------------------------- planes

async def test_a_plane_is_found_at_planespotters_with_one_request(services, photos):
    services.planespotters["hex/4ca123"] = planespotters_answer()
    answer = await photos.look(PLANE, {"registration": REG})
    assert answer["found"] and answer["source"] == "Planespotters.net"
    assert answer["url"] == "https://t.plnspttrs.net/10000/1000001_abcdef0123_280.jpg"
    assert set(answer) == {"found", "url", "width", "height", "credit", "licence", "licence_link",
                           "page", "source"}
    assert [(name, path) for name, path, _, _ in services.asked] == [("planespotters", "/ps/hex/4ca123")]
    assert photos.page_of(PLANE) == answer["page"]


async def test_the_chain_goes_on_until_somebody_has_a_photo(services, photos):
    services.commons[f"Category:{REG} (aircraft)"] = commons_answer(commons_page(7, f"File:{REG} at Testfield.jpg"))
    answer = await photos.look(PLANE, {"registration": REG})
    assert answer["source"] == "Wikimedia Commons" and answer["licence"] == "CC BY-SA 4.0"
    assert [name for name, *_ in services.asked] == ["planespotters", "commons"]
    query = services.asked[1][2]
    assert query["gcmtype"] == "file" and query["iiurlwidth"] == "500" and query["action"] == "query"

    other = "p:4ca456"
    services.airportdata["4CA456"] = airportdata_answer()
    answer = await photos.look(other, {"registration": "OH-TSU"})
    assert answer["source"] == "Airport-Data.com" and answer["width"] is None
    assert [name for name, *_ in services.asked[2:]] == ["planespotters", "commons", "airportdata"]
    assert services.asked[-1][2] == {"m": "4CA456", "n": "1", "r": "OH-TSU"}

    # Nobody has one: three requests, and the answer is "none".
    assert await photos.look("p:4ca789", {"registration": "OH-TSV"}) == NOT_FOUND
    assert services.count() == 8 and photos.page_of("p:4ca789") is None


async def test_what_is_not_known_is_not_asked(services, photos):
    # No registration: Planespotters by address only; Commons and Airport-Data are left alone.
    assert await photos.look(PLANE, {}) == NOT_FOUND
    assert [name for name, *_ in services.asked] == ["planespotters"]
    # An address that is not a real one: Planespotters by registration, Commons, never Airport-Data.
    services.asked.clear()
    assert await photos.look("p:~4ca123", {"registration": REG}) == NOT_FOUND
    assert [(name, path) for name, path, _, _ in services.asked] == [
        ("planespotters", f"/ps/reg/{REG}"), ("commons", "/commons")]
    # Neither: nobody is asked at all. The same for junk addresses, ships without a number, and nonsense.
    services.asked.clear()
    for object_id, hints in (("p:~4ca123", {}), ("p:000001", {}), (SHIP, {}), (SHIP, {"imo": "123"}),
                             ("c:fake-cameras:1", {"registration": REG}), ("", {}), (None, None)):
        assert await photos.look(object_id, hints) == NOT_FOUND
    assert services.asked == []


async def test_every_answer_is_remembered_found_or_not(services, photos):
    services.planespotters["hex/4ca123"] = planespotters_answer()
    first = await photos.look(PLANE, {"registration": REG})
    assert await photos.look("p:4ca999", {}) == NOT_FOUND
    assert services.count() == 2
    for _ in range(3):
        assert await photos.look(PLANE, {"registration": REG}) == first
        assert await photos.look("p:4ca999", {}) == NOT_FOUND
    assert services.count() == 2                                 # reopening the panel costs nothing
    # A day later (Planespotters lets an answer be kept 24 hours) it is asked again.
    photos.clock.now += KEEP_SECONDS + 1
    assert photos.page_of(PLANE) is None
    await photos.look(PLANE, {"registration": REG})
    assert services.count() == 3


async def test_two_panels_asking_at_once_share_one_look_up(services, photos):
    services.delay = 0.1
    services.planespotters["hex/4ca123"] = planespotters_answer()
    answers = await asyncio.gather(*(photos.look(PLANE, {"registration": REG}) for _ in range(4)))
    assert all(answer == answers[0] and answer["found"] for answer in answers)
    assert services.count() == 1


async def test_a_slow_service_does_not_hold_the_answer_up_for_ever(services, photos):
    services.delay = 0.4
    services.planespotters["hex/4ca123"] = planespotters_answer()
    photos.wait_seconds = 0.05
    assert await photos.look(PLANE, {}) == NOT_FOUND             # given up on, for now
    await asyncio.sleep(0.6)
    assert (await photos.look(PLANE, {}))["found"]               # the look-up went on, and is remembered
    assert services.count() == 1


async def test_a_picture_or_page_on_a_strange_host_is_never_handed_out(services, photos):
    services.planespotters["hex/4ca123"] = planespotters_answer(host="cdn.strangers.example")
    services.commons[f"Category:{REG} (aircraft)"] = commons_answer(
        commons_page(7, "File:Elsewhere.jpg", host="thumb.strangers.example"))
    assert await photos.look(PLANE, {"registration": REG}) == NOT_FOUND
    assert photos.page_of(PLANE) is None


# -------------------------------------------------------------------- ships

async def test_a_ship_is_found_through_the_file_its_record_names(services, photos):
    services.commons["File:Sample Ship (2020).jpg"] = commons_answer(
        commons_page(3, "File:Sample Ship (2020).jpg", width=500, height=225))
    answer = await photos.look(SHIP, {
        "imo": IMO, "commons_file": "https://commons.wikimedia.org/wiki/File:Sample_Ship_(2020).jpg",
        "commons_category": "https://commons.wikimedia.org/wiki/Category:IMO_1111117"})
    assert answer["found"] and (answer["width"], answer["height"]) == (500, 225)
    assert answer["credit"] == "Photo: Sam Sample / Wikimedia Commons"
    assert [(name, query.get("titles")) for name, _, query, _ in services.asked] == [
        ("commons", "File:Sample Ship (2020).jpg")]


async def test_a_ship_is_found_through_its_category_and_the_sub_category_in_it(services, photos):
    services.commons["Category:IMO 1111117"] = commons_answer(subcategory(5, "Sample Ship (ship, 2018)"))
    services.commons["Category:Sample Ship (ship, 2018)"] = commons_answer(
        commons_page(8, "File:A quay.jpg"), commons_page(9, "File:Sample Ship IMO 1111117 leaving.jpg"))
    answer = await photos.look(SHIP, {"imo": IMO, "commons_category": "Category:IMO 1111117"})
    assert answer["page"].endswith("Sample_Ship_IMO_1111117_leaving.jpg")    # the one that names the ship
    assert [query.get("gcmtitle") for _, _, query, _ in services.asked] == [
        "Category:IMO 1111117", "Category:Sample Ship (ship, 2018)"]
    assert services.asked[0][2]["gcmtype"] == "file|subcat"


async def test_a_picture_named_after_another_ships_number_is_passed_over(services, photos):
    # Wikidata files a namesake's picture under this ship; the category holds one of each.
    services.wikidata[IMO] = wikidata_answer("Sample Ship IMO 1234567 at a quay.jpg", "Sample Ship (ship, 2018)")
    services.commons["Category:Sample Ship (ship, 2018)"] = commons_answer(
        commons_page(8, "File:Sample Ship IMO_1234567 leaving.jpg"), commons_page(9, "File:Sample Ship from astern.jpg"))
    answer = await photos.look(SHIP, {"imo": IMO})
    assert answer["page"].endswith("Sample_Ship_from_astern.jpg")
    # The wrongly named file was not even asked for.
    assert [(name, query.get("titles") or query.get("gcmtitle")) for name, _, query, _ in services.asked][1:] == [
        ("commons", "Category:Sample Ship (ship, 2018)")]
    # A name with this ship's own number, or with no number at all, is fine; a plane has no such rule.
    assert not photos_module.names_another_ship("Sample Ship IMO 1111117.jpg", IMO)
    assert not photos_module.names_another_ship("Sample Ship.jpg", IMO)
    assert photos_module.names_another_ship("Sample Ship (IMO 1234567).jpg", IMO)
    assert not photos_module.names_another_ship("Sample Ship IMO 1234567.jpg", "")


async def test_a_ship_known_only_by_its_imo_number_is_looked_up_at_wikidata(services, photos):
    services.wikidata[IMO] = wikidata_answer("Sample Ship (cropped).jpg", "IMO 1111117")
    services.commons["File:Sample Ship (cropped).jpg"] = commons_answer(
        commons_page(3, "File:Sample Ship (cropped).jpg"))
    answer = await photos.look(SHIP, {"imo": IMO})
    assert answer["found"] and answer["source"] == "Wikimedia Commons"
    assert [name for name, *_ in services.asked] == ["wikidata", "commons"]
    assert f'wdt:P458 "{IMO}"' in services.asked[0][2]["query"]

    # Wikidata names only a category: that is looked into instead.
    other, number = "s:230990011", "9074731"
    assert imo_of(number)
    services.wikidata[number] = wikidata_answer(category="IMO 9074731")
    services.commons["Category:IMO 9074731"] = commons_answer(commons_page(4, "File:Other Ship.jpg"))
    assert (await photos.look(other, {"imo": number}))["found"]
    # Wikidata knows nothing: one request, no photo.
    services.asked.clear()
    assert await photos.look("s:230990012", {"imo": "9074743"}) == NOT_FOUND
    assert [name for name, *_ in services.asked] == ["wikidata"]


async def test_what_the_record_named_is_not_asked_a_second_time_after_wikidata(services, photos):
    services.wikidata[IMO] = wikidata_answer("Gone.jpg", "IMO 1111117")
    assert await photos.look(SHIP, {"imo": IMO, "commons_file": "File:Gone.jpg",
                                    "commons_category": "IMO 1111117"}) == NOT_FOUND
    assert [name for name, *_ in services.asked] == ["commons", "commons", "wikidata"]


# ------------------------------------------------- what is sent, and manners

async def test_the_services_are_told_the_app_and_its_public_address_and_nothing_else(services, photos, home):
    before = sorted(str(path) for path in home.rglob("*"))
    services.planespotters["hex/4ca123"] = {"photos": []}
    await photos.look(PLANE, {"registration": REG})
    await photos.look(SHIP, {"imo": IMO, "commons_file": "File:Sample.jpg"})
    by_service = {name: headers for name, _, _, headers in services.asked}
    assert set(by_service) == {"planespotters", "commons", "wikidata", "airportdata"}
    for name in ("planespotters", "commons", "wikidata"):
        assert by_service[name]["User-Agent"] == f"{PRODUCT} ({PROJECT_URL})"
    assert by_service["airportdata"]["User-Agent"] == PLAIN_USER_AGENT
    user = os.environ.get("USERNAME", "") or "no-user-name"
    for _, path, query, headers in services.asked:
        sent = json.dumps([path, query, headers])
        assert "@" not in sent                                   # no email address, ever
        assert user.lower() not in sent.lower() or user.lower() in PROJECT_URL.lower()
        assert "Cookie" not in headers and "Authorization" not in headers and "Referer" not in headers
    # Nothing of the photo services is written to the data folder.
    assert sorted(str(path) for path in home.rglob("*")) == before


async def test_a_refusal_rests_that_service_and_the_others_carry_on(services, photos):
    services.fail["planespotters"] = (403, {})
    services.commons[f"Category:{REG} (aircraft)"] = commons_answer(commons_page(7, "File:Sample.jpg"))
    assert (await photos.look(PLANE, {"registration": REG}))["source"] == "Wikimedia Commons"
    assert services.count("planespotters") == 1
    # The next plane: Planespotters is not asked while it rests (five minutes the first time).
    assert await photos.look("p:4ca456", {}) == NOT_FOUND
    assert services.count("planespotters") == 1
    photos.clock.now += 299
    assert not photos.services["planespotters"].ready()
    photos.clock.now += 2
    assert photos.services["planespotters"].ready()
    # Refused again: ten minutes now.
    assert await photos.look("p:4ca457", {}) == NOT_FOUND
    assert services.count("planespotters") == 2
    assert photos.services["planespotters"].paused_until == pytest.approx(photos.clock.now + 600)


async def test_not_found_while_a_service_rested_is_kept_only_ten_minutes(services, photos):
    services.fail["planespotters"] = (500, {})
    assert await photos.look(PLANE, {}) == NOT_FOUND             # failed: a minute's rest
    del services.fail["planespotters"]
    services.planespotters["hex/4ca123"] = planespotters_answer()
    assert await photos.look(PLANE, {}) == NOT_FOUND             # remembered, nobody asked
    assert services.count() == 1
    photos.clock.now += KEEP_UNSURE_SECONDS + 1
    assert (await photos.look(PLANE, {}))["found"]               # asked again, and there it is
    assert services.count() == 2


async def test_failures_back_off_longer_each_time_and_slow_down_is_obeyed(services, photos):
    planespotters = photos.services["planespotters"]
    services.fail["planespotters"] = (500, {})
    for number, pause in enumerate((60, 120, 240, 480, 960, 1800, 1800)):
        await photos.look(f"p:4cb00{number}", {})
        assert planespotters.paused_until == pytest.approx(photos.clock.now + pause)
        photos.clock.now += pause + 1
    # One good answer and the count starts over.
    del services.fail["planespotters"]
    await photos.look("p:4cb0aa", {})
    services.fail["planespotters"] = (429, {"Retry-After": "900"})
    await photos.look("p:4cb0ab", {})
    assert planespotters.paused_until == pytest.approx(photos.clock.now + 900)
    # An answer that is not JSON, or an error written inside an ordinary Commons answer, counts as a failure.
    photos.clock.now += 901
    del services.fail["planespotters"]
    services.planespotters["hex/4cb0ac"] = "<html>down for maintenance</html>"
    services.commons["Category:OH-TSW (aircraft)"] = {"error": {"code": "ratelimited", "info": "slow down"}}
    assert await photos.look("p:4cb0ac", {"registration": "OH-TSW"}) == NOT_FOUND
    assert not planespotters.ready() and not photos.services["commons"].ready()


async def test_an_error_inside_an_ordinary_answer_backs_off_longer_each_time(services, photos):
    # This is how Commons says "too many requests": HTTP 200 with an error written inside.
    commons = photos.services["commons"]
    for number, pause in enumerate((60, 120, 240, 480, 960, 1800, 1800)):
        registration = f"OH-TX{number}"
        services.commons[f"Category:{registration} (aircraft)"] = {
            "error": {"code": "ratelimited", "info": "slow down"}, "servedby": "mw-test"}
        assert await photos.look(f"p:~{number}", {"registration": registration}) == NOT_FOUND
        assert commons.paused_until == pytest.approx(photos.clock.now + pause), number
        photos.clock.now += pause + 1
    assert services.count("commons") == 7
    # One good answer and the count starts over.
    assert await photos.look("p:~8", {"registration": "OH-TX8"}) == NOT_FOUND
    services.commons["Category:OH-TX9 (aircraft)"] = {"error": {"code": "internal"}}
    await photos.look("p:~9", {"registration": "OH-TX9"})
    assert commons.paused_until == pytest.approx(photos.clock.now + 60)


async def test_an_answer_nested_too_deep_to_read_is_a_failure_like_any_other(services, photos):
    services.planespotters["hex/4ca123"] = "[" * 100000 + "]" * 100000
    assert await photos.look(PLANE, {}) == NOT_FOUND
    planespotters = photos.services["planespotters"]
    assert planespotters.paused_until == pytest.approx(photos.clock.now + 60)     # it rests
    assert await photos.look(PLANE, {}) == NOT_FOUND                               # and the answer is remembered
    assert services.count("planespotters") == 1
    assert len(photos._kept) == 1


async def test_a_photo_found_while_a_better_service_could_not_be_asked_is_kept_only_ten_minutes(services, photos):
    services.fail["planespotters"] = (500, {})
    services.airportdata["4CA123"] = airportdata_answer()
    first = await photos.look(PLANE, {"registration": REG})
    assert first["source"] == "Airport-Data.com" and set(first) == {
        "found", "url", "width", "height", "credit", "licence", "licence_link", "page", "source"}
    del services.fail["planespotters"]
    services.planespotters["hex/4ca123"] = planespotters_answer()
    assert await photos.look(PLANE, {"registration": REG}) == first              # remembered for now
    assert services.count() == 3
    photos.clock.now += KEEP_UNSURE_SECONDS + 1
    # The page of the photo on show can still be opened, though the answer itself has run out.
    assert photos.page_of(PLANE) == first["page"]
    # The next opening: the better service gets its turn, and its answer is kept the full day.
    assert (await photos.look(PLANE, {"registration": REG}))["source"] == "Planespotters.net"
    assert services.count() == 4
    photos.clock.now += KEEP_SECONDS - 5
    assert (await photos.look(PLANE, {"registration": REG}))["source"] == "Planespotters.net"
    assert services.count() == 4
    # A photo from the first in line, with nobody skipped, never had the short keeping.
    photos.clock.now += 10
    assert photos.page_of(PLANE) is None


async def test_one_ship_never_costs_more_than_five_requests(services, photos):
    # The record names a file and a category, Wikidata names another file and another
    # category, each category holds only a sub-category, and nobody has a picture.
    assert SHIP_REQUESTS == 5
    services.commons["Category:Record category"] = commons_answer(subcategory(5, "Record sub"))
    services.wikidata[IMO] = wikidata_answer("Other file.jpg", "Other category")
    services.commons["Category:Other category"] = commons_answer(subcategory(6, "Other sub"))
    services.commons["Category:Other sub"] = commons_answer(commons_page(9, "File:Too far.jpg"))
    hints = {"imo": IMO, "commons_file": "File:Record file.jpg", "commons_category": "Record category"}
    assert await photos.look(SHIP, hints) == NOT_FOUND
    assert [(name, query.get("titles") or query.get("gcmtitle") or "") for name, _, query, _ in services.asked] == [
        ("commons", "File:Record file.jpg"), ("commons", "Category:Record category"),
        ("commons", "Category:Record sub"), ("wikidata", ""), ("commons", "File:Other file.jpg")]
    # It is an answer like any other: remembered, and the services are not resting because of it.
    assert await photos.look(SHIP, hints) == NOT_FOUND and services.count() == 5
    assert all(service.ready() for service in photos.services.values())
    # The count is each look-up's own: the next ship has its five.
    services.commons["File:Sample.jpg"] = commons_answer(commons_page(3, "File:Sample.jpg"))
    assert (await photos.look("s:230990011", {"imo": "9074731", "commons_file": "File:Sample.jpg"}))["found"]


async def test_a_service_that_is_missing_altogether_is_just_no_photo(photos):
    for name in photos._apis:
        photos._apis[name] = "http://127.0.0.1:9/nobody"         # nothing listens there
    assert await photos.look(PLANE, {"registration": REG}) == NOT_FOUND
    assert await photos.look(SHIP, {"imo": IMO}) == NOT_FOUND


async def test_each_service_has_a_ceiling_a_minute_and_a_day(services, photos):
    per_minute, per_day = CEILINGS["planespotters"]
    for number in range(per_minute + 5):
        await photos.look(f"p:4cc{number:03x}", {})
    assert services.count("planespotters") == per_minute         # the rest were not asked
    photos.clock.now += 61
    await photos.look("p:4ccfff", {})
    assert services.count("planespotters") == per_minute + 1
    # The day's ceiling: pretend most of it is used up.
    planespotters = photos.services["planespotters"]
    planespotters._asked.extend([photos.clock.now - 3600] * (per_day - len(planespotters._asked)))
    assert not planespotters.ready()
    photos.clock.now += 86400
    assert planespotters.ready()
    assert all(minute <= 20 and day <= 2000 for minute, day in CEILINGS.values())
    assert CEILINGS["commons"][0] <= 10      # even an app that does not name itself is allowed 10 a minute


async def test_requests_to_one_service_keep_their_distance(services):
    photos = photos_for(services, clock=None)
    photos = Photos(apis=photos._apis)                           # the real clock, the real spacing rule
    for service in photos.services.values():
        service.gap_seconds = 0.25
    try:
        started = asyncio.get_running_loop().time()
        await asyncio.gather(photos.look("p:4cd001", {}), photos.look("p:4cd002", {}),
                             photos.look("p:4cd003", {}))
        assert asyncio.get_running_loop().time() - started >= 0.45   # three requests, two gaps
        assert services.count("planespotters") == 3
    finally:
        await photos.stop()


async def test_the_real_spacing_is_a_second_and_the_real_addresses_are_https(services):
    photos = Photos()
    try:
        assert all(service.gap_seconds >= 1.0 and not service.allow_http for service in photos.services.values())
        assert {name: service.host for name, service in photos.services.items()} == {
            "planespotters": "api.planespotters.net", "commons": "commons.wikimedia.org",
            "wikidata": "query.wikidata.org", "airportdata": "airport-data.com"}
        assert all(address.startswith("https://") for address in photos._apis.values())
    finally:
        await photos.stop()


async def test_after_stop_nobody_is_asked(services, photos):
    await photos.stop()
    assert await photos.look(PLANE, {"registration": REG}) == NOT_FOUND
    assert services.asked == []


# ------------------------------------------------- the made-up photos (--source fake)

async def test_the_flag_chooses_the_kind_of_photos():
    assert type(make_photos("live")) is Photos
    assert type(make_photos("fake")) is FakePhotos
    assert type(make_photos("none")) is NoPhotos and type(make_photos("anything")) is NoPhotos


async def test_made_up_photos_follow_the_last_character_of_the_id():
    photos = FakePhotos()
    seen = {}
    for last in "0123456789abcdef":
        answer = await photos.look(f"p:4ca12{last}")
        seen[last] = answer
        variant = int(last, 16) % 8
        if variant == 6:
            assert answer == NOT_FOUND and photos.page_of(f"p:4ca12{last}") is None
            continue
        assert set(answer) == {"found", "url", "width", "height", "credit", "licence", "licence_link",
                               "page", "source"}
        assert answer["source"] == "Test photos" and answer["credit"].endswith("/ Test photos")
        assert answer["url"].startswith("/api/photo-sample/") and answer["url"].endswith(".svg")
        assert answer["page"] == f"https://photos.maats.invalid/photo/p-4ca12{last}"
        assert photos.page_of(f"p:4ca12{last}") == answer["page"]
        assert (answer["width"], answer["height"]) == {
            3: (None, None), 4: (400, 600), 5: (900, 300)}.get(variant, (600, 400))
        assert answer["url"].endswith("small.svg") is (variant == 3)
        assert answer["url"].endswith("missing.svg") is (variant == 7)
    assert seen["0"] == {**seen["8"], "page": seen["0"]["page"]}             # worked out from the id alone
    assert seen["0"]["licence"] == "CC BY-SA 4.0" and seen["0"]["licence_link"].startswith("https://licences.maats.invalid/")
    assert seen["1"]["licence"] is None and seen["1"]["licence_link"] is None
    assert seen["4"]["licence"] == "Public domain" and seen["4"]["licence_link"] is None
    assert (await photos.look("s:230990010"))["found"] and await photos.look("s:230990016") == NOT_FOUND
    for odd in ("c:fake-cameras:1", "p:", "p:xyz", "", None):
        assert await photos.look(odd) == NOT_FOUND
    # Every address in a made-up answer is on a host that does not exist, or on the engine itself.
    assert ".invalid/" in json.dumps(seen) and "https://creativecommons" not in json.dumps(seen)


def test_the_sample_pictures_are_drawings_of_the_size_they_say():
    for name, (width, height) in photos_module.SAMPLES.items():
        picture = sample_picture(name + ".svg").decode()
        assert picture.startswith("<svg") and f'width="{width}" height="{height}"' in picture
        assert "<script" not in picture and "href" not in picture and "http" not in picture.replace(
            "http://www.w3.org/2000/svg", "")
    assert sample_picture("missing.svg") is None and sample_picture("../app.js") is None


# -------------------------------------------------------------- the routes

async def fake_ids(client, kind):
    """Ids of the made-up fleet, by the last character's kind of photo."""
    await client.post("/api/layers", json={kind: True})
    for _ in range(100):
        if client.engine.world.items:
            break
        await asyncio.sleep(0.05)
    by_variant = {}
    for object_id in client.engine.world.items:
        by_variant.setdefault(int(object_id[-1], 16) % 8, object_id)
    return by_variant


async def test_the_photo_route_with_the_made_up_fleet(start):
    client = await start(source="fake")
    for kind in ("planes", "ships"):
        ids = await fake_ids(client, kind)
        assert {0, 6, 7} <= set(ids)
        reply = await client.get(f"/api/photo/{ids[0]}")
        assert reply.status == 200 and reply.content_type == "application/json"
        photo = await reply.json()
        assert photo["found"] is True and photo["url"] == "/api/photo-sample/landscape.svg"
        assert photo == await (await client.get(f"/api/photo/{ids[0]}")).json()
        assert await (await client.get(f"/api/photo/{ids[6]}")).json() == {"found": False}

        # The picture itself comes from the engine; the one meant to fail is not there.
        picture = await client.get(photo["url"])
        assert picture.status == 200 and picture.content_type == "image/svg+xml"
        assert (await picture.text()).startswith("<svg")
        broken = await (await client.get(f"/api/photo/{ids[7]}")).json()
        assert broken["found"] and (await client.get(broken["url"])).status == 404
        await client.post("/api/layers", json={kind: False})
    # An object that is not on the map (any more): no photo, and no error either.
    for unknown in ("p:ffffff", "s:000000000", "c:fake-cameras:00-0", "nonsense"):
        reply = await client.get(f"/api/photo/{unknown}")
        assert reply.status == 200 and await reply.json() == {"found": False}


async def test_the_photo_route_is_behind_the_same_lock_as_the_rest(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/photo/p:4ca123")).status == 401
    assert (await client.get("/api/photo-sample/landscape.svg")).status == 401
    await client.get(f"/?token={TOKEN}")
    assert (await client.get("/api/photo/p:4ca123", headers={"Origin": "https://evil.example"})).status == 403
    assert (await client.get("/api/photo-sample/landscape.svg")).status == 200
    assert (await client.get("/api/photo-sample/unknown.svg")).status == 404


async def test_without_a_source_there_are_no_photos(start):
    client = await start(source="none")
    assert await (await client.get("/api/photo/p:4ca123")).json() == {"found": False}
    assert (await client.get("/api/photo-sample/landscape.svg")).status == 404
    assert (await client.post("/api/open", json={"photo": "p:4ca123"})).status == 404
    img = next(part for part in (await client.get(f"/?token={TOKEN}")).headers["Content-Security-Policy"]
               .split("; ") if part.startswith("img-src"))
    assert img == "img-src 'self' data:"


async def test_the_photo_page_is_opened_by_the_engine_from_what_it_holds(start):
    client = await start(source="fake")
    opened = []
    client.engine.open_in_browser = opened.append
    ids = await fake_ids(client, "planes")
    # Nothing was answered for this plane yet: there is nothing to open.
    assert (await client.post("/api/open", json={"photo": ids[0]})).status == 404
    photo = await (await client.get(f"/api/photo/{ids[0]}")).json()
    assert (await client.post("/api/open", json={"photo": ids[0]})).status == 204
    assert opened == [photo["page"]]

    # An address sent by the page is never opened; nor is anything for an object without a photo.
    for body in ({"photo": ids[0], "camera": "c:fake-cameras:00-0"}, {"photo": 5}, {"photo": None}, {}):
        assert (await client.post("/api/open", json=body)).status == 400, body
    assert (await client.post("/api/open", json={"photo": ids[0], "url": "https://evil.example/",
                                                 "page": "file:///C:/Windows/win.ini"})).status == 204
    assert opened == [photo["page"]] * 2
    await client.get(f"/api/photo/{ids[6]}")
    for nothing in (ids[6], "p:ffffff", "https://evil.example/", ""):
        assert (await client.post("/api/open", json={"photo": nothing})).status == 404
    assert opened == [photo["page"]] * 2

    # A page the look-up holds on a host that is no photo service's: not opened.
    client.engine.photos._pages[ids[0]] = (float("inf"), "https://evil.example/photo/1")
    assert (await client.post("/api/open", json={"photo": ids[0]})).status == 404
    assert opened == [photo["page"]] * 2

    def broken(address):
        raise OSError("no browser")
    client.engine.photos._pages[ids[0]] = (float("inf"), photo["page"])
    client.engine.open_in_browser = broken
    assert (await client.post("/api/open", json={"photo": ids[0]})).status == 500


async def test_the_real_look_up_gets_its_hints_from_the_feeds(start, services):
    """The engine with the real look-up (against the stand-ins) and the made-up
    fleet: the registration and the IMO number come from the detail rows, the
    rest from the feed's photo_hints()."""
    client = await start(source="fake")
    engine = client.engine
    engine.photos = photos_for(services)
    try:
        plane = (await fake_ids(client, "planes"))[0]
        registration = dict((await (await client.get(f"/api/object/{plane}")).json())["fields"])["Registration"]
        services.planespotters[f"hex/{plane[2:]}"] = {"photos": []}
        services.commons[f"Category:{registration.upper()} (aircraft)"] = commons_answer(
            commons_page(7, f"File:{registration} somewhere.jpg"))
        photo = await (await client.get(f"/api/photo/{plane}")).json()
        assert photo["found"] and photo["source"] == "Wikimedia Commons"
        opened = []
        engine.open_in_browser = opened.append
        assert (await client.post("/api/open", json={"photo": plane})).status == 204
        assert opened == [photo["page"]] and opened[0].startswith("https://commons.wikimedia.org/wiki/File:")

        await client.post("/api/layers", json={"planes": False, "ships": True})
        for _ in range(100):
            if any(key.startswith("s:") for key in engine.world.items):
                break
            await asyncio.sleep(0.05)
        ships = [key for key in engine.world.items if key.startswith("s:")]
        with_imo = None
        for ship in ships:
            rows = dict((await (await client.get(f"/api/object/{ship}")).json())["fields"])
            if "IMO" in rows:
                with_imo = (ship, rows["IMO"])
                break
        assert with_imo is not None
        ship, number = with_imo
        services.asked.clear()
        assert await (await client.get(f"/api/photo/{ship}")).json() == {"found": False}
        assert [name for name, *_ in services.asked] == ["wikidata"]
        assert f'"{number}"' in services.asked[0][2]["query"]

        # Another ship, whose feed says where on Commons its picture is.
        other = next(key for key in ships if key != ship)
        source = next(s for s in engine.sources if s.kind == "ships")
        source.photo_hints = lambda object_id: (
            {"commons_file": "https://commons.wikimedia.org/wiki/File:Sample_Ship.jpg"}
            if object_id == other else {})
        services.commons["File:Sample Ship.jpg"] = commons_answer(commons_page(3, "File:Sample Ship.jpg"))
        assert (await (await client.get(f"/api/photo/{other}")).json())["credit"] == "Photo: Sam Sample / Wikimedia Commons"
    finally:
        await engine.photos.stop()


async def test_the_details_and_the_photo_share_one_description(start, services):
    """The panel asks for both at once. A feed that fetches its own record of
    a ship is asked once, and the photo waits for what that brings."""
    client = await start(source="fake")
    engine = client.engine
    engine.photos = photos_for(services)
    try:
        plane = (await fake_ids(client, "planes"))[0]
        source = next(s for s in engine.sources if s.kind == "planes")
        described, real = [], source.describe

        async def slow_describe(object_id):
            described.append(object_id)
            await asyncio.sleep(0.2)
            return await real(object_id)
        source.describe = slow_describe
        details, photo = await asyncio.gather(client.get(f"/api/object/{plane}"),
                                              client.get(f"/api/photo/{plane}"))
        assert details.status == 200 and photo.status == 200
        assert described == [plane]
        assert engine._describing == {}
        # A feed that cannot describe the object at all: still no error, only no photo.

        async def broken(object_id):
            raise RuntimeError("the feed fell over")
        source.describe = broken
        other = next(key for key in engine.world.items if key != plane)
        reply = await client.get(f"/api/photo/{other}")
        assert reply.status == 200 and "found" in await reply.json()
    finally:
        await engine.photos.stop()


async def test_the_live_engine_lets_the_picture_hosts_into_the_page_and_nothing_else(start):
    client = await start(source="live")                          # nothing is contacted: every layer is off
    policy = (await client.get(f"/?token={TOKEN}")).headers["Content-Security-Policy"]
    parts = {part.split(" ")[0]: part.split(" ")[1:] for part in policy.split("; ")}
    for host in ("https://t.plnspttrs.net", "https://thumb.wikimedia.org", "https://upload.wikimedia.org",
                 "https://airport-data.com"):
        assert host in parts["img-src"]
        assert all(host not in entries for name, entries in parts.items() if name != "img-src")
    # The services the ENGINE asks are not the page's business.
    for api in ("api.planespotters.net", "commons.wikimedia.org", "query.wikidata.org"):
        assert api not in policy
    assert "*" not in policy
    # And an object nobody knows asks nobody.
    assert await (await client.get("/api/photo/p:4ca123")).json() == {"found": False}
    assert all(service.requests == 0 for service in client.engine.photos.services.values())
    assert set(PAGE_HOSTS) == set(PICTURE_HOSTS)
