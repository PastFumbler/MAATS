"""The Tectonic plates of the Map library, engine side (docs/ARCHITECTURE.md, "Tectonic plates (Map
library)").

Every data folder is a test folder (MAATS_HOME). GitHub's raw files are a
stand-in on 127.0.0.1 serving a made-up list of steps and made-up plates in
PB2002's own form; their SHA-256 are given to the tool with --test-pins
(tests only: the catalogue pins the real files). The conversion runs for
real. Nothing leaves this PC and no real plate data is ever used.
"""

import asyncio
import hashlib
import json
import subprocess
import sys

import pytest
from aiohttp import web

from conftest import next_message, open_ws
from engine import mapcatalog
from engine.mapjob import MapJobs
from engine.packs import list_packs, plates_pack
from test_maplib import GB, ROOT, answer, page, until, wait_for_map_job
from tinypacks import plates_file, tiny_pack

PLATES = "plates-pb2002"
PLATES_PATH = "/fraxen/tectonicplates/master/GeoJSON/PB2002_plates.json"
STEPS_PATH = "/fraxen/tectonicplates/master/original/PB2002_steps.csv"
RAW = "https://raw.githubusercontent.com/fraxen/tectonicplates/master/"
CREDIT_DETAIL = "Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0"
HEADER = ("SeqNum,PlateBoundIdentifer,PlateBoundContinuity,StartLong,StartLat,FinalLong,FinalLat,StepLength(km),"
          "AzimuthCenter,VelocityLeft,VelocityAzimuth,VelocityDivergent,VelocityRightLateral,Elevation,SeafloorAge,"
          "StepClass,StepContinuity,Orogen")

# Made-up steps: (identifier, continuity, start lon, start lat, end lon, end lat, speed, class).
MADE_UP_STEPS = [
    ("AA-BB", ":", -30.0, -10.0, -29.5, -5.0, 20.0, "OSR"),     # a ridge of three steps, joined
    ("AA-BB", "TRUE", -29.5, -5.0, -29.0, 0.0, 22.0, "OSR"),
    ("AA-BB", "TRUE", -29.0, 0.0, -29.2, 5.0, 24.0, "CRB"),     # CRB is a ridge too: the same line
    ("AA-BB", "FALSE", -10.0, 30.0, -9.0, 31.0, 10.0, "OSR"),   # not connected: a line of its own
    ("CC/DD", ":", 140.0, 30.0, 141.0, 35.0, 80.0, "SUB"),      # a trench: DD goes under CC
    ("CC/DD", "TRUE", 141.0, 35.0, 142.0, 40.0, 90.0, "SUB"),
    ("EE\\FF", ":", -75.0, -30.0, -74.0, -20.0, 60.0, "SUB"),   # the other way round: reversed
    ("EE\\FF", "TRUE", -74.0, -20.0, -73.0, -10.0, 70.0, "SUB"),
    ("AA-CC", ":", -100.0, 5.0, -95.0, 5.0, 30.0, "OTF"),       # transform, then a CTF: another kind? no, same
    ("AA-CC", "TRUE", -95.0, 5.0, -90.0, 5.0, 30.0, "CTF"),
    ("BB-DD", ":", 60.0, 25.0, 70.0, 30.0, 15.0, "CCB"),        # convergent
    ("BB-DD", "TRUE", 70.0, 30.0, 80.0, 28.0, 15.0, "OTF"),     # the kind changes: a new line
    ("GG-HH", ":", 179.5, -50.0, -179.5, -51.0, 40.0, "OCB"),   # across the 180 degree line
    ("GG-HH", "TRUE", -179.5, -51.0, -178.5, -52.0, 40.0, "OCB"),
]


def made_up_steps(steps=MADE_UP_STEPS) -> bytes:
    rows = [HEADER]
    for number, (name, continuity, lon1, lat1, lon2, lat2, speed, kind) in enumerate(steps, 1):
        rows.append(f"{number},{name},{continuity},{lon1},{lat1},{lon2},{lat2},100,0,{speed},0,0,0,0,0,{kind},,")
    return ("\r\n".join(rows) + "\r\n").encode()


def square(west, south, east, north):
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


def made_up_plates() -> bytes:
    """Three made-up plates in PB2002's form: one square, one in two parts across the 180 degree line (named
    once, in its larger part), and one round the north pole."""
    features = [
        {"type": "Feature", "properties": {"LAYER": "plate", "Code": "SQ", "PlateName": "Square"},
         "geometry": {"type": "Polygon", "coordinates": [square(10, -10, 30, 10)]}},
        {"type": "Feature", "properties": {"LAYER": "plate", "Code": "TW", "PlateName": "Twofold"},
         "geometry": {"type": "Polygon", "coordinates": [square(170, 20, 180, 40)]}},
        {"type": "Feature", "properties": {"LAYER": "plate", "Code": "TW", "PlateName": "Twofold"},
         "geometry": {"type": "Polygon", "coordinates": [square(-180, 20, -150, 40)]}},
        {"type": "Feature", "properties": {"LAYER": "plate", "Code": "NP", "PlateName": "Northern"},
         "geometry": {"type": "Polygon", "coordinates": [[[-180 + 30 * at, 60 + (at % 2)] for at in range(13)]]}},
    ]
    return json.dumps({"type": "FeatureCollection", "features": features}).encode()


def sha(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


class GitHubRaw:
    """Plays raw.githubusercontent.com for the two files."""

    def __init__(self):
        self.files = {PLATES_PATH: made_up_plates(), STEPS_PATH: made_up_steps()}
        self.requests: list[dict] = []
        self.slow = False
        self.slow_path = None                # this file alone is answered after 3 s

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get(path, self._file) for path in self.files])
        return app

    async def _file(self, request):
        self.requests.append({"method": request.method, "path": request.path,
                              "agent": request.headers.get("User-Agent", "")})
        if self.slow:
            await asyncio.sleep(0.3)
        if request.path == self.slow_path:
            await asyncio.sleep(3)
        return web.Response(body=self.files[request.path], content_type="text/plain")

    def pins(self) -> str:
        return f"plates={sha(self.files[PLATES_PATH])},steps={sha(self.files[STEPS_PATH])}"


@pytest.fixture
async def github(aiohttp_server):
    host = GitHubRaw()
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    return host


def run_tool(home, host, *arguments, pins=True):
    command = [sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", PLATES, *arguments,
               "--home", str(home), "--base-url", host.base]
    if pins:
        command += ["--test-pins", host.pins()]
    return subprocess.run(command, capture_output=True, text=True, encoding="utf-8", timeout=60)


def convert(tmp_path, steps: bytes, plates: bytes = None):
    (tmp_path / "steps.csv").write_bytes(steps)
    (tmp_path / "plates.json").write_bytes(plates if plates is not None else made_up_plates())
    out = tmp_path / "plates.geojson"
    done = subprocess.run([sys.executable, str(ROOT / "tools" / "make_plates.py"), "--plates",
                           str(tmp_path / "plates.json"), "--steps", str(tmp_path / "steps.csv"), "--out", str(out)],
                          capture_output=True, text=True, encoding="utf-8", timeout=60)
    return done, out


def files(home) -> list[str]:
    return sorted(path.name for path in (home / "packs").iterdir() if path.name.startswith("plates"))


INSTALLED = ["plates-pb2002.geojson", "plates-pb2002.json"]


# ------------------------------------------------------------- the catalogue


def test_the_plates_entry_is_complete_pinned_and_credits_bird_and_nordpil():
    entry = mapcatalog.entry(PLATES)
    assert [one["id"] for one in mapcatalog.ENTRIES if one["group"] == "geology"] == [PLATES]
    assert mapcatalog.GROUPS["geology"] == "Geology"
    assert (entry["kind"], entry["tiles"], entry["ext"], entry["method"]) == ("plates", "geojson", "geojson",
                                                                              "files+convert")
    assert mapcatalog.file_name(PLATES) == "plates-pb2002.geojson" and not mapcatalog.can_resume(entry)
    assert entry["address"]["files"] == [
        {"part": "plates", "url": RAW + "GeoJSON/PB2002_plates.json",
         "bytes": 327_718, "sha256": "922918f970baf7e645821a4a728b945dbb5eeac1337d71d087fba021bcc79e21"},
        {"part": "steps", "url": RAW + "original/PB2002_steps.csv",
         "bytes": 558_825, "sha256": "840dd47195723826ad5c918925edf66734e5227d776a6f027bcb02d28cb5865a"}]
    assert entry["bytes"] == 327_718 + 558_825
    assert all(one["url"].split("/")[2] in mapcatalog.HOSTS for one in entry["address"]["files"])
    assert entry["link"] == "https://github.com/fraxen/tectonicplates"
    assert entry["link"].split("/")[2] in mapcatalog.HOSTS
    assert entry["licence"] == "Open data (ODC-By 1.0), credit required" and entry["publisher"] == "Nordpil"
    assert entry["credit"] == "Bird (2003); Hugo Ahlenius, Nordpil and Peter Bird"
    assert mapcatalog.PLATES_CREDIT_DETAIL == CREDIT_DETAIL
    assert entry["adds"] == ["plates"] and entry["needs"] == [] and entry["ready"] is True
    assert entry["recommended"] is False


def test_test_pins_are_for_a_stand_in_only(home):
    done = subprocess.run([sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", PLATES, "--home", str(home),
                           "--test-pins", "plates=00,steps=00"], capture_output=True, text=True, timeout=30)
    assert done.returncode == 2 and "--test-pins is for tests only" in done.stderr


# ------------------------------------------------------------- the conversion


def test_made_up_steps_become_lines_grouped_by_kind(tmp_path):
    done, out = convert(tmp_path, made_up_steps())
    assert done.returncode == 0, done.stdout
    assert done.stdout.splitlines()[-1] == "SUCCESS"
    assert "8 boundary lines (2 ridge, 2 trench, 2 transform, 2 convergent), 3 plates" in done.stdout
    collection = json.loads(out.read_text(encoding="utf-8"))
    assert collection["type"] == "FeatureCollection" and collection["attribution"] == CREDIT_DETAIL
    lines = [one for one in collection["features"] if one["geometry"]["type"] == "LineString"]
    by = {(one["properties"]["plates"], one["properties"]["kind"]): one for one in lines}
    # The three ridge steps (OSR, OSR, CRB) are one line; the step not connected is another.
    ridge = [one for one in lines if one["properties"]["plates"] == "AA-BB"]
    assert [len(one["geometry"]["coordinates"]) for one in ridge] == [4, 2]
    assert ridge[0]["properties"]["mm_a"] == 22.0
    # "/": as PB2002 runs it; "\": reversed, so the overriding plate is always on the left.
    assert by[("CC/DD", "trench")]["geometry"]["coordinates"] == [[140.0, 30.0], [141.0, 35.0], [142.0, 40.0]]
    assert by[("EE\\FF", "trench")]["geometry"]["coordinates"] == [[-73.0, -10.0], [-74.0, -20.0], [-75.0, -30.0]]
    # OTF then CTF: both transform, one line. CCB then OTF: the kind changes, two lines.
    assert len(by[("AA-CC", "transform")]["geometry"]["coordinates"]) == 3
    assert ("BB-DD", "convergent") in by and ("BB-DD", "transform") in by
    # Across the 180 degree line the longitudes run on (no line across the whole map).
    assert by[("GG-HH", "convergent")]["geometry"]["coordinates"] == [[179.5, -50.0], [180.5, -51.0], [181.5, -52.0]]
    # The names: one a plate, inside it; the plate in two parts named in its larger part; the polar plate's name
    # well inside it and below 75 degrees.
    names = {one["properties"]["code"]: one for one in collection["features"] if one["properties"]["kind"] == "plate"}
    assert set(names) == {"SQ", "TW", "NP"}
    assert names["SQ"]["properties"]["name"] == "Square Plate"
    lon, lat = names["SQ"]["geometry"]["coordinates"]
    assert 15 <= lon <= 25 and -5 <= lat <= 5
    lon, lat = names["TW"]["geometry"]["coordinates"]
    assert -180 <= lon <= -150 and 20 < lat < 40
    assert 61 < names["NP"]["geometry"]["coordinates"][1] <= 75


def test_files_that_are_not_pb2002_are_refused_and_nothing_is_kept(tmp_path):
    for steps, plates, said in (
            (b"a,b,c\r\n1,2,3\r\n", None, "not PB2002's list of steps"),
            (made_up_steps([("AA-BB", ":", 0, 0, 1, 1, 1, "XYZ")]), None, "a step of an unknown class"),
            (made_up_steps([("AA-BB", ":", "nan", 0, 1, 1, 1, "OSR")]), None, "a step without its StartLong"),
            (made_up_steps([]), None, "holds no steps"),
            (made_up_steps(), b"<html>", "not GeoJSON"),
            (made_up_steps(), b'{"type": "FeatureCollection", "features": []}', "holds no plates")):
        done, out = convert(tmp_path, steps, plates)
        assert done.returncode == 1 and done.stdout.splitlines()[-1].startswith("FAILED: "), done.stdout
        assert said in done.stdout and not out.exists()


# ------------------------------------------------------------------ the kinds


def test_the_plates_file_is_listed_as_its_own_kind_and_served_as_geojson(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    plates_file(folder / "plates-pb2002.geojson")
    (folder / "elsewhere.geojson").write_text("{}", encoding="utf-8")         # not the catalogue's: not listed
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert packs[PLATES] == {"id": PLATES, "file": "plates-pb2002.geojson", "kind": "plates", "tiles": "geojson",
                             "minzoom": 0, "maxzoom": 0, "bytes": (folder / "plates-pb2002.geojson").stat().st_size,
                             "catalog": PLATES, "build": None}
    assert "elsewhere" not in packs
    assert plates_pack(list(packs.values()))["id"] == PLATES
    # An empty file or one past 16 MB is not listed.
    (folder / "plates-pb2002.geojson").write_bytes(b"")
    assert PLATES not in {pack["id"] for pack in list_packs(folder)}


async def test_the_plates_row_is_in_use_the_file_is_served_and_remove_deletes_it(start, home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    plates_file(folder / "plates-pb2002.geojson")
    (folder / "plates-pb2002.json").write_text(json.dumps({"catalog": PLATES, "build": "20261209"}), encoding="utf-8")
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    client.engine.remove_wait = 0.05
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    rows = {row["id"]: row for row in body["maps"]}
    assert (rows[PLATES]["state"], rows[PLATES]["in_use"], rows[PLATES]["group"]) == ("installed", True, "geology")
    assert rows[PLATES]["resumable"] is False and rows[PLATES]["blocked"] is None
    state = await (await client.get("/api/state")).json()
    assert {pack["id"]: pack["kind"] for pack in state["packs"]}[PLATES] == "plates"
    served = await client.get("/packs/plates-pb2002.geojson")
    assert served.status == 200 and served.headers["Content-Type"].startswith("application/geo+json")
    assert json.loads(await served.read())["type"] == "FeatureCollection"
    status, said = await answer(await client.delete(f"/api/maps/{PLATES}", headers=page(client)))
    assert status == 200, said
    assert files(home) == []


# ----------------------------------------------- the download, against stand-ins


async def test_the_plates_are_downloaded_checked_converted_and_installed(start, home, github):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="live")
    client.engine.maps_base_url = github.base
    client.engine.map_jobs.test_pins = github.pins()
    client.engine.free_space = lambda path: 500 * GB
    ws = await open_ws(client)
    status, body = await answer(await client.post("/api/maps/download", json={"id": PLATES}, headers=page(client)))
    assert status == 202 and body["job"]["can_pause"] is False
    job, _seen = await wait_for_map_job(client)
    assert job["state"] == "done", job
    assert files(home) == INSTALLED
    sidecar = json.loads((home / "packs" / "plates-pb2002.json").read_text(encoding="utf-8"))
    assert sidecar["catalog"] == PLATES and sidecar["source"] == "pb2002"
    collection = json.loads((home / "packs" / "plates-pb2002.geojson").read_text(encoding="utf-8"))
    assert len([one for one in collection["features"] if one["properties"]["kind"] != "plate"]) == 8
    # Two GETs, one a file; a plain User-Agent naming the app and its public home; no fonts were needed.
    assert [(one["method"], one["path"]) for one in github.requests] == [("GET", PLATES_PATH), ("GET", STEPS_PATH)]
    assert all(one["agent"] == "MAATS-get-pack/0.1 (+https://github.com/PastFumbler/MAATS)" for one in github.requests)
    message = await next_message(ws, "packs")
    assert {pack["id"]: pack["kind"] for pack in message["packs"]}[PLATES] == "plates"
    await ws.close()


async def test_files_that_are_not_the_pinned_ones_are_refused_and_nothing_is_kept(home, github):
    done = await asyncio.to_thread(run_tool, home, github, pins=False)
    assert done.returncode == 1, done.stdout
    assert done.stdout.splitlines()[-1] == ("FAILED: the map's server sent a different file than the one this app"
                                            " knows; nothing was installed (a newer version of the app may know"
                                            " the new file)")
    assert files(home) == [] and not (home / "packs" / "download.lock").exists()
    # The tool by hand, with the stand-in's pins: every step said, then installed.
    done = await asyncio.to_thread(run_tool, home, github, "--progress")
    assert done.returncode == 0, done.stdout
    steps = []
    for line in done.stdout.splitlines():
        if line.startswith("@progress ") and line.split(" ", 3)[3] not in steps:
            steps.append(line.split(" ", 3)[3])
    assert steps == ["Checking the disk", "Downloading", "Checking", "Converting", "Installing"]
    assert files(home) == INSTALLED
    # Installed: a second run says so and fetches nothing.
    before = len(github.requests)
    done = await asyncio.to_thread(run_tool, home, github)
    assert done.returncode == 0 and "already installed" in done.stdout and len(github.requests) == before


async def test_a_cancel_keeps_nothing(home, github):
    github.slow = True
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.test_pins = github.base, github.pins()
    job = jobs.start(mapcatalog.entry(PLATES))
    await until(lambda: github.requests, timeout=20)
    await jobs.cancel()
    await until(lambda: job.state != "running", timeout=20)
    assert job.state == "cancelled", job.line
    assert files(home) == [] and jobs.paused(mapcatalog.entry(PLATES)) is None


async def test_a_cancel_after_the_first_file_keeps_none_of_the_parts(home, github):
    github.slow_path = STEPS_PATH
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.test_pins = github.base, github.pins()
    job = jobs.start(mapcatalog.entry(PLATES))
    packs = home / "packs"
    # The plates file is whole and the steps file asked for: then Cancel.
    await until(lambda: (packs / "plates-pb2002.plates.part").is_file()
                and any(one["path"] == STEPS_PATH for one in github.requests), timeout=20)
    await jobs.cancel()
    await until(lambda: job.state != "running", timeout=20)
    assert job.state == "cancelled", job.line
    assert files(home) == []
    # Left by a crash: every part goes at the next start.
    names = ["plates-pb2002.geojson.part", "plates-pb2002.plates.part", "plates-pb2002.steps.part"]
    assert mapcatalog.part_names(mapcatalog.entry(PLATES)) == names
    for name in names:
        (packs / name).write_bytes(b"made up")
    assert sorted(MapJobs(home, "live", scrub=lambda text: text).clean_left_parts()) == names
    assert files(home) == []
