"""Every camera source together, and the rules that hold across all of them.

No network: the real source objects are looked at, never asked to fetch; the
store tests use made-up sources that hand over lists from memory.
"""

import re

import aiohttp
import pytest
from aiohttp import web

from engine.cameras import KINDS, MODES, CameraStore, all_sources
from engine.cameras.base import CameraSource, SourceError, get_bytes
from engine.cameras.generic import GenericSource
from engine.cameras.model import make_camera

# The owner's decisions: these two are off until switched on, everything else is on.
# es-dgt because of its legal notice; au-nsw because its pictures did not load when checked.
OFF_BY_DEFAULT = ["au-nsw", "es-dgt"]
LINK_ONLY = ["au-nsw-maritime", "ca-qc", "ca-vancouver", "lu", "osm"]


def by_id():
    return {source.id: source for source in all_sources(strict=True)}


def cam(source, their_id, lat, lon, **more):
    values = dict(kind="road", mode="image", url=f"https://img.{source}.example.org/{their_id}.jpg")
    values.update(more)
    return make_camera(source, their_id, f"Camera {their_id}", lat, lon, **values)


class Made(CameraSource):
    def __init__(self, source_id, cameras):
        self.id, self.label, self.credit = source_id, f"Test {source_id}", f"Credit {source_id}"
        self.hosts = (f"api.{source_id}.example.org", f"img.{source_id}.example.org")
        self.media_hosts = (f"img.{source_id}.example.org",)
        self.cameras = cameras

    async def fetch(self, session):
        return list(self.cameras)


class Clock:
    now = 1_800_000_000.0

    def __call__(self):
        return self.now


async def started(tmp_path, sources) -> CameraStore:
    store = CameraStore(tmp_path / "cameras", sources, clock=Clock())
    await store.start()
    await store.first_round()
    return store


# ------------------------------------------------------------ all the sources


def test_every_source_says_who_it_is_and_whom_to_credit():
    sources = all_sources(strict=True)
    assert len(sources) == 27 and len({source.id for source in sources}) == 27
    for source in sources:
        assert re.fullmatch(r"[a-z0-9-]{1,24}", source.id), source.id
        assert source.label.strip() and source.credit.strip() and source.licence.strip(), source.id
        assert source.link.startswith("https://"), source.id
        assert source.list_max_age >= 3600.0, source.id
        for host in (*source.hosts, *source.page_hosts()):
            # Exact, lower-case names only: no "*." and no bare number addresses.
            assert re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", host) and not host.replace(".", "").isdigit(), host
        assert set(source.page_hosts()) <= set(source.hosts) or source.id == "youtube", source.id


def test_only_the_decided_sources_are_off_until_switched_on():
    assert sorted(source.id for source in all_sources(strict=True) if not source.default_on) == OFF_BY_DEFAULT


def test_link_only_sources_give_the_window_nothing_to_load():
    sources = by_id()
    for source_id in LINK_ONLY:
        assert sources[source_id].page_hosts() == (), source_id
        assert sources[source_id].policy() == {"img": [], "media": [], "frame": []}, source_id


def test_no_source_is_built_for_the_lists_that_were_ruled_out():
    names = " ".join(f"{source.id} {source.label} {' '.join(source.hosts)}".lower()
                     for source in all_sources(strict=True))
    for word in ("insecam", "shodan", "windy", "wsdot", "511on", "earthcam", "skyline", "opentopia"):
        assert word not in names


async def test_all_sources_fit_in_one_store_and_nothing_is_contacted_before_start(tmp_path):
    store = CameraStore(tmp_path / "cameras", all_sources(strict=True))
    assert store.count() == 0 and not (tmp_path / "cameras").exists()
    states = {entry["id"]: entry for entry in store.status()}
    assert len(states) == 27 and all(entry["state"] == "off" for entry in states.values())
    assert [source_id for source_id, entry in states.items() if not entry["enabled"]] == OFF_BY_DEFAULT


def test_the_page_policy_names_each_host_once_and_in_the_right_part(tmp_path):
    policy = CameraStore(tmp_path, all_sources(strict=True)).page_policy()
    assert sorted(policy) == ["connect-src", "frame-src", "img-src", "media-src"]
    assert policy["frame-src"] == ["https://www.youtube-nocookie.com", "https://www.youtube.com"]
    # Iowa's video is on port 8888; without the port the page would block it.
    assert policy["media-src"] == policy["connect-src"] == [
        "https://video2.iowadot.gov:8888", "https://video3.iowadot.gov:8888", "https://video4.iowadot.gov:8888"]
    pictures = policy["img-src"]
    assert len(pictures) == len(set(pictures)) == 22
    assert all(re.fullmatch(r"https://[a-z0-9.-]+(/[a-z0-9./-]+/)?", entry) for entry in pictures)
    # TfL's pictures are in a folder of Amazon's shared host: the folder, never the host.
    assert "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/" in pictures
    assert "https://s3-eu-west-1.amazonaws.com" not in pictures
    # The hosts of lists (asked by the engine) and of link-only pages are not for the page.
    for stranger in ("api.tfl.gov.uk", "tie.digitraffic.fi", "youtube", "cita.lu", "quebec511", "postpass",
                     "overpass", "coastalcoms", "vancouver"):
        assert not any(stranger in entry for entry in pictures)
    # An opt-in source is in the policy from the start (the page need not be loaded again) ...
    assert "https://etraffic.dgt.es" in pictures
    # ... unless only the sources in use are asked for.
    assert "https://etraffic.dgt.es" not in CameraStore(tmp_path, all_sources()).page_policy(True)["img-src"]


def test_the_engine_itself_asks_only_list_hosts():
    sources = by_id()
    assert sources["gb-tfl"].list_hosts == ("api.tfl.gov.uk",)
    assert sources["us-iowa"].list_hosts == ("services.arcgis.com",)
    assert sources["fi"].list_hosts == sources["fi"].hosts          # the default: all declared hosts
    with pytest.raises(ValueError, match="list_hosts"):
        GenericSource({"id": "zz", "label": "Z", "credit": "Z", "hosts": ["a.example.org"],
                       "list_hosts": ["b.example.org"], "urls": ["https://a.example.org/list"],
                       "format": "json", "kind": "road", "mode": "image",
                       "fields": {"id": "id", "url": "url"}})


# ------------------------------------------------------- accept(): last word


def test_a_link_to_a_cameras_own_web_server_is_dropped_whatever_the_source():
    source = Made("aa", [])
    good = cam("aa", "good", 60.0, 25.0, mode="link", url="https://www.harbour.example.org/webcam")
    bare = cam("aa", "bare", 60.0, 25.0, mode="link", url="http://8.8.8.8/view.html")
    port = cam("aa", "port", 60.0, 25.0, mode="link", url="http://cam.example.org:8080/")
    home = cam("aa", "home", 60.0, 25.0, mode="link", url="http://mycam.dyndns.org/")
    built_in = cam("aa", "axis", 60.0, 25.0, mode="link", url="https://cam.example.org/axis-cgi/mjpg/video.cgi")
    assert all(camera is not None for camera in (good, bare, port, home, built_in))
    assert [camera.id for camera in source.accept([good, bare, port, home, built_in])] == ["c:aa:good"]


def test_a_bad_page_or_still_is_taken_off_the_camera_not_the_camera_off_the_list():
    source = Made("aa", [])
    camera = cam("aa", "1", 60.0, 25.0, page="http://8.8.4.4:8081/")
    assert camera.page is not None
    assert source.accept([camera])[0].page is None
    video = cam("aa", "2", 60.0, 25.0, mode="hls", url="https://img.aa.example.org/2/playlist.m3u8",
                still="https://elsewhere.example.net/2.jpg")
    kept = cam("aa", "3", 60.0, 25.0, mode="hls", url="https://img.aa.example.org/3/playlist.m3u8",
               still="https://img.aa.example.org/3.jpg")
    found = {camera.id: camera for camera in source.accept([video, kept])}
    assert found["c:aa:2"].still is None and found["c:aa:3"].still == "https://img.aa.example.org/3.jpg"


def test_a_still_is_kept_only_beside_live_video():
    assert cam("aa", "1", 60.0, 25.0, still="https://img.aa.example.org/1.jpg").still is None
    assert cam("aa", "1", 60.0, 25.0, mode="hls", still="http://192.168.1.4/1.jpg").still is None


def test_kinds_and_modes_are_the_ones_the_window_knows():
    assert KINDS == ("road", "city", "port", "airport", "weather", "other")
    assert MODES == ("image", "hls", "youtube", "link")


# ------------------------------------------------------------------ the store


async def test_cameras_shown_in_the_app_come_before_link_only_ones(tmp_path):
    links = Made("links", [cam("links", n, 10.0 + n * 0.01, 10.0, mode="link",
                               url=f"https://pages.example.org/{n}") for n in range(40)])
    pictures = Made("pics", [cam("pics", n, 10.005 + n * 0.01, 10.2) for n in range(10)])
    store = await started(tmp_path, [links, pictures])
    try:
        found = store.query((9.0, 9.0, 11.0, 11.0), limit=15)
        assert len(found) == 15 and sum(camera.mode == "image" for camera in found) == 10
        assert [camera.id for camera in found] == [camera.id for camera in store.query((9.0, 9.0, 11.0, 11.0), 15)]
    finally:
        await store.stop()


async def test_a_link_only_double_of_an_in_app_camera_is_left_out(tmp_path):
    official = Made("official", [cam("official", "bridge", 60.0, 25.0)])
    directory = Made("directory", [
        cam("directory", "same-spot", 60.0001, 25.0001, mode="link", url="https://pages.example.org/a"),   # 12 m
        cam("directory", "next-street", 60.001, 25.0, mode="link", url="https://pages.example.org/b"),     # 111 m
        cam("directory", "far-north", 89.99, 25.0, mode="link", url="https://pages.example.org/c")])
    # A source's own link beside its own picture is not a double.
    mixed = Made("mixed", [cam("mixed", "pic", 10.0, 10.0),
                           cam("mixed", "link", 10.0, 10.0, mode="link", url="https://pages.example.org/d")])
    store = await started(tmp_path, [official, directory, mixed])
    try:
        assert store.get("c:directory:same-spot") is None and store.hidden_doubles() == 1
        assert store.get("c:directory:next-street") is not None and store.get("c:mixed:link") is not None
        assert [camera.id for camera in store.query((24.9, 59.9, 25.1, 60.1))] == [
            "c:official:bridge", "c:directory:next-street"]
        # The count of the source itself still says what its list holds.
        assert next(entry for entry in store.status() if entry["id"] == "directory")["count"] == 3
        assert store.describe("c:official:bridge")["list_fetched"] == Clock.now
    finally:
        await store.stop()


# ------------------------------------------------------------ the downloader


@pytest.fixture
async def service(aiohttp_server):
    async def moved(request):
        raise web.HTTPFound("/list")

    async def listing(request):
        return web.Response(text="[]")
    app = web.Application()
    app.add_routes([web.get("/moved", moved), web.get("/list", listing)])
    return await aiohttp_server(app)


async def test_a_source_may_refuse_every_redirect(service):
    url = f"http://127.0.0.1:{service.port}/moved"
    async with aiohttp.ClientSession() as session:
        assert await get_bytes(session, url, ["127.0.0.1"], allow_http=True) == b"[]"
        with pytest.raises(SourceError, match="sent us elsewhere"):
            await get_bytes(session, url, ["127.0.0.1"], allow_http=True, redirects=0)
