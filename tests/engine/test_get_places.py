"""tools/get_places.py against a stand-in server on 127.0.0.1, with tiny
made-up lists (every name, code and position here is invented; no real list
is copied). Nothing leaves this PC."""

import csv
import importlib.util
import io
import json
import sqlite3
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from engine import user_agent
from engine.destination import DestinationReader
from engine.placedb import open_real

ROOT = Path(__file__).resolve().parents[2]


def load_tool():
    spec = importlib.util.spec_from_file_location("get_places_under_test", ROOT / "tools" / "get_places.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ----------------------------------------------------------- made-up lists


def _town(gid, name, ascii_name, others, lat, lon, cc, admin1, population):
    return "\t".join([str(gid), name, ascii_name, others, str(lat), str(lon), "P", "PPL", cc, "", admin1,
                      "", "", "", str(population), "", "5", "Europe/Test", "2026-01-01"])


def made_up_files() -> dict[str, bytes]:
    towns = "\n".join([
        _town(9100001, "Testhaven", "Testhaven", "Testhavn,Тестхавен", 51.92, 4.30, "NL", "11", 120000),
        _town(9100002, "Koskela", "Koskela", "", 60.47, 26.92, "FI", "13", 5000),
        _town(9100003, "Lahtla", "Lahtla", "", 59.44, 24.73, "EE", "01", 8000),
        # A port point nearer a town across a border than its own town (added by the fixer).
        _town(9100005, "Grenzhafen", "Grenzhafen", "", 54.80, 9.43, "DE", "10", 4000),
        _town(9100006, "Nachbarby", "Nachbarby", "", 54.836, 9.451, "DK", "21", 2000),
        _town(9100004, "Sankt Testé", "Sankt Teste", "Saint Teste", 47.00, -2.20, "FR", "52", 3000),
    ]) + "\n"
    cities = io.BytesIO()
    with zipfile.ZipFile(cities, "w") as bundle:
        bundle.writestr("cities1000.txt", towns)
    wikidata = "\r\n".join([
        "item,code,name,coord,cc,port",
        "http://www.wikidata.org/entity/Q9200001,NLQTH,Port of Testhaven,Point(4.05 51.95),NL,true",
        "http://www.wikidata.org/entity/Q9200002,NLQTH,Testhaven,Point(4.30 51.92),NL,false",
        "http://www.wikidata.org/entity/Q9200003,FIQKO,Port of Koskela,Point(26.95 60.45),FI,true",
        "http://www.wikidata.org/entity/Q9200004,EEQOT,Old Test Harbour,Point(24.77 59.45),,true",
        "http://www.wikidata.org/entity/Q9200005,TOOLONG,Nowhere,Point(1 1),NL,false",   # not a code
    ]) + "\r\n"
    feature = lambda props, geometry: {"type": "Feature", "properties": props, "geometry": geometry}  # noqa: E731
    ports = {"type": "FeatureCollection", "features": [
        feature({"name": "Testhaven", "scalerank": 4, "ne_id": 9300001},
                {"type": "Point", "coordinates": [4.06, 51.96]}),
        feature({"name": "Far Testport", "scalerank": 8, "ne_id": 9300002},
                {"type": "Point", "coordinates": [-150.0, -40.0]}),
        feature({"name": "Grenzhafen", "scalerank": 9, "ne_id": 9300004},
                {"type": "Point", "coordinates": [9.45, 54.835]})]}
    countries = {"type": "FeatureCollection", "features": [
        feature({"ISO_A2_EH": "NL", "ISO_A2": "NL"},
                {"type": "Polygon", "coordinates": [[[3.3, 50.7], [7.2, 50.7], [7.2, 53.6], [3.3, 53.6], [3.3, 50.7]]]}),
        feature({"ISO_A2_EH": "FJ", "ISO_A2": "FJ"},     # across the 180 degree line
                {"type": "MultiPolygon", "coordinates": [[[[177.0, -19.0], [180.0, -19.0], [180.0, -16.0], [177.0, -19.0]]],
                                                         [[[-180.0, -17.0], [-179.0, -17.0], [-179.0, -16.5], [-180.0, -17.0]]]]})]}
    seas = {"type": "FeatureCollection", "features": [
        feature({"name": "Test Sea", "ne_id": 9300003, "label_x": 3.0, "label_y": 55.0},
                {"type": "Polygon", "coordinates": [[[1, 53], [5, 53], [5, 57], [1, 57], [1, 53]]]})]}
    return {
        "geonames/cities1000.zip": cities.getvalue(),
        "geonames/countryInfo.txt": b"#ISO\tISO3\nNL\tNLD\tNetherlands (made up)\n",
        "geonames/admin1CodesASCII.txt": "NL.11\tTest Holland\tTest Holland\t1\nFI.13\tTest Kymi\tTest Kymi\t2\n".encode(),
        "ourairports/airports.csv": (
            'id,ident,type,name,latitude_deg,longitude_deg,elevation_ft,continent,iso_country,iso_region,'
            'municipality,scheduled_service,gps_code,iata_code,local_code,home_link,wikipedia_link,keywords\n'
            '1,QQTA,medium_airport,Testhaven Airfield,51.90,4.40,-12,EU,NL,NL-ZH,Testhaven,yes,,qta,,'
            'https://www.testhaven-airfield.example/,https://en.wikipedia.org/wiki/Testhaven_Airfield,\n'
            '2,QQTB,closed,Old Field,51.0,4.0,0,EU,NL,NL-ZH,,no,,,,,,\n'
            '3,QQTC,small_airport,Test Strip,51.5,4.5,high,EU,NL,NL-ZH,,no,,,,http://test-strip.example/,'
            'https://user@en.wikipedia.org/wiki/Test_Strip,\n').encode(),
        # Runways (7 December 2026): one whole, one with a length that is no number, one of an
        # airport not kept, one with no airport, one of no name and no length, one cut short.
        "ourairports/runways.csv": (
            'id,airport_ref,airport_ident,length_ft,width_ft,surface,lighted,closed,le_ident,he_ident\n'
            '1,1,QQTA,6562,148,ASP,1,0,06,24\n'
            '2,1,QQTA,long,,Grass,0,1,18,36\n'
            '3,2,QQTB,3000,60,ASP,0,0,09,27\n'
            '4,9,,1000,30,ASP,0,0,01,19\n'
            '5,3,QQTC,,,,0,0,,\n'
            '6,3,QQTC,2100\n').encode(),
        "ourairports/regions.csv": ('id,code,local_code,name,continent,iso_country,wikipedia_link,keywords\n'
                                    '1,NL-ZH,ZH,Test South Holland,EU,NL,,\n').encode(),
        "naturalearth/ne_10m_ports.geojson": json.dumps(ports).encode(),
        "naturalearth/ne_50m_admin_0_countries.geojson": json.dumps(countries).encode(),
        "naturalearth/ne_10m_geography_marine_polys.geojson": json.dumps(seas).encode(),
        "wikidata": wikidata.encode(),
    }


# ------------------------------------------------------------- stand-in


class StandIn:
    """A tiny server on 127.0.0.1. `wikidata` is a list of what to do with
    each Wikidata question in turn: "ok", "timeout", "500", "empty", "cut",
    "403", or a callable(letters) -> one of those."""

    def __init__(self, files):
        self.files = dict(files)
        self.missing: set[str] = set()      # paths that answer 404
        self.short: set[str] = set()        # paths that say a longer length than they send
        self.wikidata = ["ok"]
        self.requests: list[tuple[str, str, str, str]] = []   # method, path, user agent, letters
        stand_in = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _answer(self, head):
                parts = urlsplit(self.path)
                path = parts.path.lstrip("/")
                letters = ""
                if path == "wikidata/sparql":
                    self.query = parse_qs(parts.query).get("query", [""])[0]
                    letters = _letters(self.query)
                stand_in.requests.append((self.command, path, self.headers.get("User-Agent", ""), letters))
                if path == "wikidata/sparql":
                    return self._wikidata(letters)
                if path in stand_in.missing or path not in stand_in.files:
                    self.send_response(404)
                    self.end_headers()
                    return
                body = stand_in.files[path]
                self.send_response(200)
                self.send_header("Content-Length", str(len(body) + (50 if path in stand_in.short else 0)))
                self.end_headers()
                if not head:
                    self.wfile.write(body)

            def _wikidata(self, letters):
                plan = stand_in.wikidata.pop(0) if stand_in.wikidata else "ok"
                if plan == "timeout":
                    time.sleep(1.5)
                    plan = "ok"
                if plan.isdigit():
                    self.send_response(int(plan))
                    self.end_headers()
                    return
                lines = stand_in.files["wikidata"].decode().splitlines()
                if "wdt:P279*" in self.query:                    # the port test
                    keep = [line.split(",")[0] for line in lines[1:] if line.endswith(",true")]
                    body = "\r\n".join(["item", *keep]) + "\r\n"
                else:                                            # one part of the code list
                    keep = [line.rsplit(",", 1)[0] for line in lines[1:] if line.split(",")[1][:1] in letters]
                    body = "\r\n".join(["item,code,name,coord,cc", *keep]) + "\r\n"
                body = body.encode()
                if plan == "empty":
                    body = b""
                if plan == "cut":
                    body = body + b"\r\nhttp://www.wikidata.org/entity/Q1,NLQ"
                self.send_response(200)
                self.send_header("Content-Type", "text/csv")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except ConnectionError:
                    pass

            def do_GET(self):
                self._answer(False)

            def do_HEAD(self):
                self._answer(True)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}/"

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def asked(self, path, method="GET"):
        return sum(1 for m, p, _, _ in self.requests if p == path and m == method)


def _letters(query: str) -> str:
    return "".join(part.split('"')[1] for part in query.split("STRSTARTS(?code, ")[1:])


@pytest.fixture
def tool(monkeypatch):
    module = load_tool()
    monkeypatch.setattr(module, "GAP_SECONDS", 0.0)
    monkeypatch.setattr(module, "PART_GAP_SECONDS", 0.0)
    monkeypatch.setattr(module, "WIKIDATA_SECONDS", 1.0)
    monkeypatch.setattr(module, "FILE_SECONDS", 2.0)
    return module


@pytest.fixture
def stand_in():
    server = StandIn(made_up_files())
    yield server
    server.close()


def places_folder(home):
    return home / "places"


def meta_of(path):
    connection = sqlite3.connect(path)
    try:
        return dict(connection.execute("SELECT key, value FROM meta"))
    finally:
        connection.close()


# ------------------------------------------------------------------ tests


def test_a_whole_run_downloads_politely_and_builds(tool, stand_in, home, capsys):
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert out.rstrip().endswith("SUCCESS")
    folder = places_folder(home)
    path = folder / "places.sqlite"
    assert path.is_file() and not (folder / "places-building.sqlite").exists()
    assert not list(folder.rglob("*.part"))
    # Every file once; Wikidata: the port test and six parts; nothing else.
    gets = [r for r in stand_in.requests if r[0] == "GET"]
    assert len(gets) == 16 and len({r[1] for r in gets}) == 10
    assert [r[3] for r in gets if r[1] == "wikidata/sparql"] ==         ["", "ABC", "DE", "FG", "HIJKL", "MNOPQRS", "TUVWXYZ"]
    for _, where, agent, _ in gets:
        assert agent == (user_agent(with_address=True) if where == "wikidata/sparql" else user_agent())
    meta = meta_of(path)
    assert meta["schema"] == "1" and meta["complete"] == "1" and meta["built"].endswith("Z")
    assert all(meta[f"source:{s}"].startswith("ok ") for s in ("geonames", "wikidata", "naturalearth", "ourairports"))
    assert meta["wikidata_missing"] == ""

    db = sqlite3.connect(path)
    places = {row[0]: row[1:] for row in db.execute("SELECT id, kind, name, cc, region, port, size FROM place")}
    assert places["g:9100001"] == ("town", "Testhaven", "NL", "NL.11", 0, 120000)
    assert places["q:9200001"] == ("port", "Port of Testhaven", "NL", None, 1, None)
    assert places["q:9200004"][2] == "EE"                       # no country given: the code's own
    assert "q:9200005" not in places                             # not a code: dropped
    assert places["n:9300001"][:3] == ("port", "Testhaven", "NL")  # the country of the nearest town
    assert places["n:9300002"][2] is None                        # no town within 100 km
    assert places["n:9300004"][2] == "DE"         # its own town's country, not the nearer town's (DK)
    assert places["n:9300003"][:2] == ("sea", "Test Sea")
    assert places["a:QQTA"][:2] == ("airport", "Testhaven Airfield") and "a:QQTB" not in places
    # Its facts and runways, for the airport card ("Ports and airports on the map"): an address
    # only when it is plain https; a cell that is no number is left empty; a row cut short, alone.
    assert sorted(db.execute("SELECT * FROM airport_info")) == [
        ("a:QQTA", "medium_airport", "Testhaven", -12, 1, "https://en.wikipedia.org/wiki/Testhaven_Airfield",
         "https://www.testhaven-airfield.example/"),
        ("a:QQTC", "small_airport", None, None, 0, None, None)]
    assert sorted(db.execute("SELECT * FROM runway"), key=repr) == sorted([
        ("a:QQTA", "06/24", 6562, 148, "ASP", 1, 0), ("a:QQTA", "18/36", None, None, "Grass", 0, 1),
        ("a:QQTC", None, 2100, None, None, 0, 0)], key=repr)
    # For the place search: an airport's codes (its four-letter ident as ICAO), a sea's box.
    assert sorted(db.execute("SELECT code, kind, place_id FROM airport_code")) == [
        ("QQTA", "icao", "a:QQTA"), ("QQTC", "icao", "a:QQTC"), ("QTA", "iata", "a:QQTA")]
    assert list(db.execute("SELECT * FROM place_box")) == [("n:9300003", 1.0, 53.0, 5.0, 57.0)]
    keys = {row[0] for row in db.execute("SELECT key FROM name WHERE place_id = 'g:9100001'")}
    assert keys == {"TESTHAVEN", "TESTHAVN"}                     # other scripts are left out
    assert {row[0] for row in db.execute("SELECT key FROM name WHERE place_id = 'q:9200001'")} == \
        {"PORT OF TESTHAVEN", "TESTHAVEN"}
    assert {row[0] for row in db.execute("SELECT key FROM name WHERE place_id = 'g:9100004'")} == \
        {"SANKT TESTE", "SAINT TESTE"}
    assert sorted(db.execute("SELECT code, place_id FROM locode WHERE code = 'NLQTH'")) == \
        [("NLQTH", "q:9200001"), ("NLQTH", "q:9200002")]
    assert dict(db.execute("SELECT code, name FROM region")) == {
        "NL.11": "Test Holland", "FI.13": "Test Kymi", "NL-ZH": "Test South Holland"}
    boxes = {row[0]: row[1:] for row in db.execute("SELECT * FROM country")}
    assert boxes["NL"] == (3.3, 50.7, 7.2, 53.6)
    west, _, east, _ = boxes["FJ"]
    assert west > east                                            # across the 180 degree line
    db.close()

    # The engine reads it, and reads destinations with it.
    opened = open_real(folder)
    try:
        assert opened.lists == "full" and [c["id"] for c in opened.credits()] == \
            ["geonames", "wikidata", "naturalearth", "ourairports"]
        reader = DestinationReader(opened)
        found = reader.read("NLQTH", 51.0, 3.0, 10.0)["to"]
        assert (found["conf"], found["label"], found["region"]) == \
            ("sure", "NLQTH - Testhaven, Netherlands", "Test Holland")
        found = reader.read("EEQOT", 51.0, 3.0, 10.0)["to"]
        assert found["label"] == "EEQOT - Lahtla, Estonia" and found["place"] == "Old Test Harbour"
        found = reader.read("SAINT TESTE", 47.5, -3.0, 0)["to"]
        assert found["label"] == "Sankt Testé, France" and found["conf"] == "probably"
    finally:
        opened.close()

    # A second run: everything is fresh, nothing is asked; the file is built again.
    stand_in.requests.clear()
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert stand_in.requests == []
    assert "already here" in capsys.readouterr().out


def test_a_failed_file_is_asked_once_and_the_rest_is_built(tool, stand_in, home, capsys):
    stand_in.missing.add("ourairports/airports.csv")
    stand_in.short.add("naturalearth/ne_10m_geography_marine_polys.geojson")
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert stand_in.asked("ourairports/airports.csv") == 1
    assert "OurAirports: failed (airports.csv failed (the server answered 404)); run the tool again later." in out
    assert "ne_10m_geography_marine_polys.geojson: failed (arrived incomplete" in out
    folder = places_folder(home)
    assert not list(folder.rglob("*.part"))
    assert not (folder / "raw" / "naturalearth" / "ne_10m_geography_marine_polys.geojson").exists()
    meta = meta_of(folder / "places.sqlite")
    assert meta["source:ourairports"].startswith("missing: airports.csv failed")
    assert meta["source:naturalearth"].startswith("ok ") and "without ne_10m_geography_marine_polys" in \
        meta["source:naturalearth"]
    opened = open_real(folder)
    assert [c["id"] for c in opened.credits()] == ["geonames", "wikidata", "naturalearth"]
    opened.close()


def test_a_missing_part_is_named_and_asked_alone_next_time(tool, stand_in, home, capsys):
    # Of the six parts, D to E runs out of time.
    stand_in.wikidata = ["ok", "ok", "timeout", "ok", "ok", "ok", "ok"]
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert stand_in.asked("wikidata/sparql") == 7                     # never more, never again
    assert "Port codes starting with D to E are missing; run the tool again later." in out
    folder = places_folder(home)
    meta = meta_of(folder / "places.sqlite")
    assert meta["wikidata_missing"] == "DE" and meta["source:wikidata"].startswith("ok")
    db = sqlite3.connect(folder / "places.sqlite")
    assert {row[0] for row in db.execute("SELECT code FROM locode")} == {"NLQTH", "FIQKO"}   # EEQOT: D to E
    db.close()

    # The next run asks only the port test and that part again; no file.
    stand_in.requests.clear()
    stand_in.wikidata = ["ok", "ok"]
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert [(r[1], r[3]) for r in stand_in.requests] == [("wikidata/sparql", ""), ("wikidata/sparql", "DE")]
    assert meta_of(folder / "places.sqlite")["wikidata_missing"] == ""
    assert not (folder / "raw" / "wikidata" / "locode.missing").exists()
    db = sqlite3.connect(folder / "places.sqlite")
    assert {row[0] for row in db.execute("SELECT code FROM locode")} == {"NLQTH", "FIQKO", "EEQOT"}
    assert dict(db.execute("SELECT id, port FROM place WHERE id LIKE 'q:%'")) == {
        "q:9200001": 1, "q:9200002": 0, "q:9200003": 1, "q:9200004": 1}
    db.close()


def test_without_the_port_test_the_codes_still_arrive(tool, stand_in, home, capsys):
    stand_in.wikidata = ["504"] + ["ok"] * 6
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert "Which coded places are ports is missing" in capsys.readouterr().out
    folder = places_folder(home)
    assert meta_of(folder / "places.sqlite")["wikidata_missing"] == "ports"
    db = sqlite3.connect(folder / "places.sqlite")
    assert {row[0] for row in db.execute("SELECT DISTINCT kind FROM place WHERE id LIKE 'q:%'")} == {"town"}
    db.close()
    stand_in.requests.clear()
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert [r[3] for r in stand_in.requests] == [""]                    # the port test alone
    assert meta_of(folder / "places.sqlite")["wikidata_missing"] == ""


@pytest.mark.parametrize("answer", ["500", "502", "504", "empty", "cut", "timeout"])
def test_a_slow_empty_or_broken_answer_is_not_asked_again(tool, stand_in, home, answer):
    stand_in.wikidata = ["ok", answer] + ["ok"] * 5
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert stand_in.asked("wikidata/sparql") == 7
    assert meta_of(places_folder(home) / "places.sqlite")["wikidata_missing"] == "ABC"


def test_when_wikidata_fails_everywhere_the_rest_is_still_built(tool, stand_in, home, capsys):
    stand_in.wikidata = ["timeout"] + ["500"] * 6
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert stand_in.asked("wikidata/sparql") == 7
    meta = meta_of(places_folder(home) / "places.sqlite")
    assert meta["source:wikidata"].startswith("missing")
    # A refusal is not a time-out: nothing more is asked in that run.
    stand_in.requests.clear()
    stand_in.wikidata = ["ok", "403"]
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert stand_in.asked("wikidata/sparql") == 2
    assert "missing: the service answered 403" in meta_of(places_folder(home) / "places.sqlite")["source:wikidata"]


def test_nothing_to_build_from_is_a_failure(tool, stand_in, home, capsys):
    stand_in.missing.update(path for path in stand_in.files)
    stand_in.wikidata = ["403"]
    assert tool.main(["--base-url", stand_in.base]) == 1
    assert "FAILED: no list could be used" in capsys.readouterr().out
    folder = places_folder(home)
    assert not (folder / "places.sqlite").exists() and not (folder / "places-building.sqlite").exists()


def test_build_only_asks_nobody(tool, stand_in, home):
    assert tool.main(["--base-url", stand_in.base]) == 0
    stand_in.requests.clear()
    (places_folder(home) / "places.sqlite").unlink()
    assert tool.main(["--build-only"]) == 0
    assert stand_in.requests == []
    assert meta_of(places_folder(home) / "places.sqlite")["complete"] == "1"


def test_dry_run_asks_sizes_only_and_writes_nothing(tool, stand_in, home, capsys):
    assert tool.main(["--dry-run", "--base-url", stand_in.base]) == 0
    assert [r[0] for r in stand_in.requests] == ["HEAD"] * 9          # Wikidata is not asked
    out = capsys.readouterr().out
    assert "would be fetched" in out and "SUCCESS: dry run only" in out
    assert not places_folder(home).exists() or not any(places_folder(home).rglob("*"))


def test_list_says_what_is_installed(tool, stand_in, home, capsys):
    assert tool.main(["list"]) == 0
    assert "No place lists are installed" in capsys.readouterr().out
    assert tool.main(["--base-url", stand_in.base]) == 0
    capsys.readouterr()
    stand_in.requests.clear()
    assert tool.main(["list"]) == 0
    out = capsys.readouterr().out
    assert "GeoNames: ok" in out and "port codes" in out and stand_in.requests == []


@pytest.mark.parametrize("argv", [["--base-url", "http://example.com/"], ["--base-url", "https://127.0.0.1:9/"],
                                  ["list", "--refresh"], ["--refresh", "--build-only"], ["nonsense"]])
def test_wrong_commands_are_refused(tool, argv):
    with pytest.raises(SystemExit) as stopped:
        tool.main(argv)
    assert stopped.value.code == 2


def test_a_file_in_use_is_not_replaced(tool, stand_in, home, capsys):
    assert tool.main(["--base-url", stand_in.base]) == 0
    folder = places_folder(home)
    opened = open_real(folder)                   # as the running app holds it
    try:
        assert tool.main(["--build-only"]) == 0
        assert "Close Planeteer - MAATS and start it again" in capsys.readouterr().out
        assert (folder / "places-new.sqlite").is_file()
    finally:
        opened.close()
    # The next start of the engine moves it in.
    again = open_real(folder)
    try:
        assert again is not None and not (folder / "places-new.sqlite").exists()
    finally:
        again.close()


def test_a_wikidata_answer_is_read_strictly(tool):
    good = "item,code,name,coord,cc\r\nhttp://www.wikidata.org/entity/Q1,NLQTH,X,Point(1 2),NL\r\n"
    assert tool.read_answer(good.encode(), tool.PART_COLUMNS) == \
        [["http://www.wikidata.org/entity/Q1", "NLQTH", "X", "Point(1 2)", "NL"]]
    header_only = b"item,code,name,coord,cc\r\n"
    assert tool.read_answer(header_only, tool.PART_COLUMNS, may_be_empty=True) == []
    for bad in (b"", b"item,code\r\n", good.encode() + b"x,y\r\n", header_only,
                good.encode() + b"java.util.concurrent.TimeoutException"):
        with pytest.raises(tool.Unanswered):
            tool.read_answer(bad, tool.PART_COLUMNS)
    rows = list(csv.reader(io.StringIO(good)))
    assert rows[0] == tool.PART_COLUMNS and tool.COLUMNS == tool.PART_COLUMNS + ["port"]
    # Each part asks for its first letters only.
    assert 'FILTER(STRSTARTS(?code, "D") || STRSTARTS(?code, "E"))' in tool.part_query("DE")

# ------------------------------------------------- added by the fixer


def test_a_file_that_cannot_be_read_is_fetched_again_next_time(tool, stand_in, home, capsys):
    assert tool.main(["--base-url", stand_in.base]) == 0
    capsys.readouterr()
    folder = places_folder(home)
    ports = folder / "raw" / "naturalearth" / "ne_10m_ports.geojson"
    ports.write_bytes(ports.read_bytes()[:40])                  # whole by size once, cut since
    stand_in.requests.clear()
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert "ne_10m_ports.geojson: already here" in out          # (this run cannot know yet)
    assert "Natural Earth: not used, the file could not be read" in out
    assert "it is downloaded again on the next run" in out
    assert out.rstrip().endswith("SUCCESS, with gaps: run the tool again later for what is missing")
    assert meta_of(folder / "places.sqlite")["source:naturalearth"].startswith("missing: could not be read")
    # The next run fetches that source's files again, and nothing else; all is well again.
    stand_in.requests.clear()
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert {r[1] for r in stand_in.requests} == {
        "naturalearth/ne_10m_ports.geojson", "naturalearth/ne_50m_admin_0_countries.geojson",
        "naturalearth/ne_10m_geography_marine_polys.geojson"}
    assert out.rstrip().endswith("SUCCESS") and "with gaps" not in out
    assert meta_of(folder / "places.sqlite")["source:naturalearth"].startswith("ok ")


def test_a_run_with_a_part_missing_does_not_say_plain_success(tool, stand_in, home, capsys):
    stand_in.wikidata = ["ok", "504"] + ["ok"] * 5
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert capsys.readouterr().out.rstrip().endswith(
        "SUCCESS, with gaps: run the tool again later for what is missing")


def test_a_failed_write_leaves_no_scrap(tool, stand_in, home, capsys, monkeypatch):
    def full_disk(*args, **kwargs):
        raise OSError(28, "No space left on device (made up)")
    monkeypatch.setattr(tool.csv, "writer", full_disk)
    assert tool.main(["--base-url", stand_in.base]) == 1
    assert "FAILED" in capsys.readouterr().out
    assert not list(places_folder(home).rglob("*.part"))


def test_two_runs_at_once_the_second_stops(tool, stand_in, home, capsys):
    assert tool.main(["--base-url", stand_in.base]) == 0
    capsys.readouterr()
    folder = places_folder(home)
    before = (folder / "places.sqlite").stat().st_mtime_ns
    stand_in.requests.clear()
    with tool.Lock(folder):                                      # as a first run still going would
        assert tool.main(["--base-url", stand_in.base, "--refresh"]) == 1
        assert "FAILED: the tool is already running" in capsys.readouterr().out
    assert stand_in.requests == [] and (folder / "places.sqlite").stat().st_mtime_ns == before
    # Once the first has finished, a run goes ahead, and leaves no lock behind.
    assert tool.main(["--build-only"]) == 0
    assert not (folder / tool.LOCK_FILE).exists()


@pytest.mark.parametrize("damage", [
    b"7,1,QQTA,3000,60,AS\xffP,0,0,09,27\n",                           # a byte that is no UTF-8
    b'7,1,QQTA,3000,60,"' + b"A" * (csv.field_size_limit() + 10) + b'",0,0,09,27\n'])   # a CSV error
def test_a_runway_file_that_cannot_be_read_is_left_out_alone(tool, stand_in, home, capsys, damage):
    """A damaged runways.csv (added 7 December 2026) costs the runways only:
    the airports and their credit stay, and only that file is fetched again."""
    stand_in.files["ourairports/runways.csv"] += damage
    assert tool.main(["--base-url", stand_in.base]) == 0
    out = capsys.readouterr().out
    assert "runways.csv left out, it could not be read" in out
    assert out.rstrip().endswith("SUCCESS, with gaps: run the tool again later for what is missing")
    folder = places_folder(home)
    meta = meta_of(folder / "places.sqlite")
    assert meta["source:ourairports"].startswith("ok ") and "(without runways.csv)" in meta["source:ourairports"]
    db = sqlite3.connect(folder / "places.sqlite")
    try:
        assert db.execute("SELECT COUNT(*) FROM runway").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM place WHERE kind = 'airport'").fetchone() == (2,)
        assert db.execute("SELECT COUNT(*) FROM airport_info").fetchone() == (2,)
    finally:
        db.close()
    raw = folder / "raw" / "ourairports"
    assert {path.name for path in raw.iterdir() if path.stat().st_mtime == 0} == {"runways.csv"}
    opened = open_real(folder)
    try:
        assert "ourairports" in [c["id"] for c in opened.credits()] and opened.runways_known is False
    finally:
        opened.close()
    # The next run fetches that one file again, and nothing else.
    stand_in.files["ourairports/runways.csv"] = stand_in.files["ourairports/runways.csv"].replace(damage, b"")
    stand_in.requests.clear()
    assert tool.main(["--base-url", stand_in.base]) == 0
    assert {r[1] for r in stand_in.requests} == {"ourairports/runways.csv"}
    assert capsys.readouterr().out.rstrip().endswith("SUCCESS")
    assert meta_of(folder / "places.sqlite")["source:ourairports"].startswith("ok ") and \
        "without" not in meta_of(folder / "places.sqlite")["source:ourairports"]
