"""Ports and airports: the hand-picked YouTube streams and the three link-only sources.

    engine/cameras/sources/youtube_streams.py (+ .json)   mode "youtube"
    engine/cameras/sources/quebec511_links.py             mode "link"
    engine/cameras/sources/osm_webcam_links.py            mode "link"
    engine/cameras/sources/wikidata_links.py              mode "link" (finished, not switched in)
    engine/cameras/tools/check_streams.py                 the maintainer's checker

Every sample is hand-made in the exact shape of the real answer, with
invented cameras. Nothing here touches the network: the one test that
downloads does so from a stand-in server on 127.0.0.1.
"""

import json
import re

import aiohttp
import pytest
from aiohttp import web

from engine import PLAIN_USER_AGENT
from engine.cameras import CameraStore, GenericSource, SourceError, all_sources
from engine.cameras import links as _links
from engine.cameras.sources import osm_webcam_links, wikidata_links, youtube_streams
from engine.cameras.tools import check_streams


def the(source_id: str):
    return next(source for source in all_sources(strict=True) if source.id == source_id)


def wikidata():
    """Wikidata is finished but not switched in (Wikimedia refuses MAATS's downloader
    for now, see the top of wikidata_links.py), so it is built here from its description."""
    return GenericSource(wikidata_links.WIKIDATA)


# ------------------------------------------------------------ which links are safe


@pytest.mark.parametrize("url", [
    "https://www.example.org/webcam/",
    "http://harbour.example.co.uk/cams/quay.jpg",
    "https://example.org:443/live",
    "http://example.org:80/live",
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://example.org/page?mail=someone@example.org",       # an "@" in the question part is no password
    "https://example.org/go?url=https%3A%2F%2Fwww.example.com%2Fwebcam",   # wraps an ordinary page
    "https://www.example.org/webcams/harbour?lang=en&view=large",
    "https://webcams.example.org/viewer/Single?user=startpage&id=A003_005",   # a user name alone is no sign-in
])
def test_an_ordinary_page_is_a_good_link(url):
    assert _links.why_not(url) is None
    assert _links.first_good_link(url) == (url, None)


@pytest.mark.parametrize("url, why", [
    ("ftp://example.org/cam.jpg", "not a public web address"),
    ("rtsp://example.org/stream", "not a public web address"),
    ("example.org/webcam", "not a public web address"),
    ("unknown", "not a public web address"),
    ("http://192.168.1.20/view.html", "not a public web address"),          # inside a home network
    ("http://10.0.0.5:8080/", "not a public web address"),
    ("http://localhost/cam", "not a public web address"),
    ("http://camera.local/", "not a public web address"),
    ("http://viewer:secret@cam.example.org/snap.jpg", "not a public web address"),
    ("http://203.0.113.9/", "not a public web address"),                    # a documentation range: not public
    ("http://8.8.4.4/jpeg", "a bare number address"),                       # public, but a bare number
    ("http://8.8.4.4:8081/", "a bare number address"),
    ("https://[2001:4860:4860::8888]/cam", "a bare number address"),
    ("https://cam.example.org:8200/chan-1/index.m3u8", "an unusual port"),
    ("http://example.org:8080/", "an unusual port"),
    ("http://myhouse.dyndns.org/", "a home-connection name"),
    ("https://garden.duckdns.org/cam", "a home-connection name"),
    ("http://cam.example.org/axis-cgi/mjpg/video.cgi", "a camera's own built-in page"),
    ("http://cam.example.org/view/index.shtml", "a camera's own built-in page"),
    ("http://cam.example.org/cgi-bin/snapshot.cgi?chn=1", "a camera's own built-in page"),
    ("http://cam.example.org/mjpg/1/video.mjpg", "a camera's own built-in page"),
    # Directories of unsecured cameras, and the search engines for open devices: never.
    ("https://insecam.org/en/view/1/", "a directory of unsecured cameras"),
    ("http://www.insecam.org/en/view/123/", "a directory of unsecured cameras"),
    ("https://insecam.example.org/view/5", "a directory of unsecured cameras"),
    ("https://www.shodan.io/host/1.2.3.4", "a directory of unsecured cameras"),
    ("https://www.opentopia.com/webcam/1", "a directory of unsecured cameras"),
    ("https://search.censys.io/hosts/1.2.3.4", "a directory of unsecured cameras"),
    # Names that stand for whatever number is written into them, or for this PC.
    ("https://192.168.1.5.nip.io/", "a name that stands for any number"),
    ("https://10-0-0-7.sslip.io/cam", "a name that stands for any number"),
    ("https://localtest.me/", "a name that stands for any number"),
    ("https://lvh.me/admin", "a name that stands for any number"),
    ("https://home.myds.me/", "a home-connection name"),
    ("https://garage.ngrok-free.app/", "a home-connection name"),
    ("http://shed.hik-online.com/", "a home-connection name"),
    ("https://example.com/snapshot.jpg?user=admin&pwd=1234", "sign-in details in the address"),
    ("https://example.com/videostream.asf?user=a&pwd=b", "sign-in details in the address"),
    ("https://example.com/view?Password=x", "sign-in details in the address"),
    ("https://example.com/jpg/image.jpg", "a camera's own built-in page"),
    ("https://example.com/jpg/1/image.jpg", "a camera's own built-in page"),
    ("https://example.com/control/faststream.jpg?stream=full", "a camera's own built-in page"),
    ("http://cam1.example.org/local/viewer/cam_inner_v2.html", "a camera's own built-in page"),
    ("https://example.com/videostream.cgi", "a camera's own built-in page"),
    ("https://example.com/oneshotimage1", "a camera's own built-in page"),
    ("https://example.com/cgi-bin/image.jpg", "a camera's own built-in page"),
    # A page that only wraps a camera's own server.
    ("https://example.org/kaamera.php3?cam=http://8.8.4.4:81/pic?size=CIF", "it wraps a bare number address"),
    ("https://example.org/go?url=http%3A%2F%2F8.8.4.4%2Fx", "it wraps a bare number address"),
    ("https://example.org/go?url=https://cam.example.org:8200/live", "it wraps an unusual port"),
    ("https://example.org/go?to=https://garden.duckdns.org/", "it wraps a home-connection name"),
    ("https://example.org/go?to=https://insecam.org/en/view/1/", "it wraps a directory of unsecured cameras"),
    ("https://example.org/go?to=http://192.168.1.20/view.html", "it wraps an address that is not public"),
])
def test_a_bad_link_is_refused(url, why):
    assert _links.why_not(url) == why
    assert _links.first_good_link(url)[0] is None


def test_the_first_good_address_of_several_is_taken():
    value = "https://cam.example.org:8200/chan-1/index.m3u8;https://roads.example.org/map/Cctv/770"
    assert _links.first_good_link(value) == ("https://roads.example.org/map/Cctv/770", None)
    assert _links.first_good_link(" https://a.example.org/x ; https://b.example.org/y ")[0] == "https://a.example.org/x"


def test_a_password_anywhere_spoils_the_whole_value():
    value = "https://www.example.org/webcam;http://admin:Secret123@8.8.4.4:8888/cgi-bin/snapshot.cgi"
    assert _links.first_good_link(value) == (None, "a password in the address")


@pytest.mark.parametrize("value", [None, "", "   ", 5, ["https://example.org"], ";;"])
def test_no_address_at_all(value):
    assert _links.first_good_link(value) == (None, "no address")


# ------------------------------------------------------------------------- Quebec

QUEBEC_SAMPLE = json.dumps({
    "type": "FeatureCollection", "numberMatched": 6, "name": "infos_cameras",
    "bbox": [-79.018080, 45.012670, -57.107680, 52.817930],
    "features": [
        {"type": "Feature", "id": 9001,
         "properties": {"IDEcamera": "9001", "NumeroCamera": "Q99901",
                        "DescriptionLocalisationFr": "Route 999 à la hauteur du chemin de l'Essai (Sainte-Épreuve)",
                        "DescriptionLocalisationEn": "Route 999 at chemin de l'Essai (Sainte-Épreuve)",
                        "DateDebutDiffusion": "2020/12/11", "NumeroRoute": "00999",
                        "NomRegionDiffusion": "Bas-Saint-Laurent—Gaspésie—Îles-de-la-Madeleine",
                        "OrdreAffichage": "0", "NomPosteFrontalier": "", "NomPontFrontalier": "",
                        "URL_FLUX_DONNEE": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9001"},
         "bbox": [-69.39384, 47.54148, -69.39384, 47.54148],
         "geometry": {"type": "Point", "coordinates": [-69.39384, 47.54148]}},
        {"type": "Feature", "id": 9002,                                    # a border crossing, no English text
         "properties": {"IDEcamera": "9002", "NumeroCamera": "F99902",
                        "DescriptionLocalisationFr": "Autoroute 15 au poste frontalier",
                        "DescriptionLocalisationEn": "",
                        "DateDebutDiffusion": "2019/01/01", "NumeroRoute": "00015",
                        "NomRegionDiffusion": "Montérégie", "OrdreAffichage": "1",
                        "NomPosteFrontalier": "Poste d'Essai", "NomPontFrontalier": "",
                        "URL_FLUX_DONNEE": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9002"},
         "geometry": {"type": "Point", "coordinates": [-73.45, 45.01]}},
        {"type": "Feature", "id": 9003,                                    # a link to somewhere else
         "properties": {"IDEcamera": "9003", "NumeroCamera": "X1", "DescriptionLocalisationEn": "Elsewhere",
                        "NomRegionDiffusion": "Outaouais", "NomPosteFrontalier": "", "NomPontFrontalier": "",
                        "URL_FLUX_DONNEE": "http://203.0.113.7:8080/video"},
         "geometry": {"type": "Point", "coordinates": [-75.7, 45.4]}},
        {"type": "Feature", "id": 9004,                                    # no link
         "properties": {"IDEcamera": "9004", "NumeroCamera": "X2", "DescriptionLocalisationEn": "No link",
                        "NomRegionDiffusion": "Outaouais", "URL_FLUX_DONNEE": ""},
         "geometry": {"type": "Point", "coordinates": [-75.7, 45.4]}},
        {"type": "Feature", "id": 9005, "geometry": None,                  # no position
         "properties": {"IDEcamera": "9005", "NumeroCamera": "X3", "DescriptionLocalisationEn": "Lost",
                        "URL_FLUX_DONNEE": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9005"}},
        {"type": "Feature", "id": 9006,                                    # far outside Quebec
         "properties": {"IDEcamera": "9006", "NumeroCamera": "X4", "DescriptionLocalisationEn": "Astray",
                        "URL_FLUX_DONNEE": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9006"},
         "geometry": {"type": "Point", "coordinates": [2.35, 48.85]}},
    ],
}).encode()


def test_quebec_says_who_it_is():
    source = the("ca-qc")
    assert source.licence == "CC BY 4.0" and source.default_on is True
    assert "Québec" in source.credit
    assert source.hosts == ("ws.mapserver.transports.gouv.qc.ca",)
    assert source.page_hosts() == ()                       # nothing is ever shown inside MAATS
    assert source.mode == "link"
    assert source.urls == [
        "https://ws.mapserver.transports.gouv.qc.ca/swtq?service=wfs&version=2.0.0&request=getfeature"
        "&typename=ms:infos_cameras&outputformat=geojson&srsname=EPSG:4326"]
    assert source.list_max_age >= 24 * 3600


def test_quebec_makes_link_only_cameras():
    source = the("ca-qc")
    cameras = source.read(QUEBEC_SAMPLE)
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:ca-qc:9001", "source": "ca-qc", "name": "Route 999 at chemin de l'Essai (Sainte-Épreuve)",
         "lat": 47.54148, "lon": -69.39384, "kind": "road", "mode": "link",
         "url": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9001",
         "refresh_s": None, "direction": None, "bearing": None,
         "extra": "Bas-Saint-Laurent—Gaspésie—Îles-de-la-Madeleine", "page": None, "still": None},
        {"id": "c:ca-qc:9002", "source": "ca-qc", "name": "Autoroute 15 au poste frontalier",
         "lat": 45.01, "lon": -73.45, "kind": "road", "mode": "link",
         "url": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=9002",
         "refresh_s": None, "direction": None, "bearing": None, "extra": "Poste d'Essai", "page": None, "still": None},
    ]
    assert source.report == {"records": 6, "cameras": 2, "dropped": {
        "filtered on properties.URL_FLUX_DONNEE": 2, "no position": 1, "outside the source's area": 1}}


# ----------------------------------------------------------------------- Wikidata


def binding(number, label, coord, url, types="", lang="en"):
    """One row of a SPARQL answer, as query.wikidata.org writes it."""
    row = {
        "item": {"type": "uri", "value": f"http://www.wikidata.org/entity/Q{number}"},
        "itemLabel": {"type": "literal", "value": label},
        "coord": {"datatype": "http://www.opengis.net/ont/geosparql#wktLiteral", "type": "literal", "value": coord},
        "url": {"type": "uri", "value": url},
        "types": {"type": "literal", "value": types},
    }
    if lang:
        row["itemLabel"]["xml:lang"] = lang
    return row


WIKIDATA_SAMPLE = json.dumps({
    "head": {"vars": ["item", "itemLabel", "coord", "url", "types"]},
    "results": {"bindings": [
        binding(90000001, "Testport Airport", "Point(14.26 50.1008)", "https://www.airport.example/webcam",
                "Q1248784 Q644371"),
        binding(90000002, "Port of Example", "Point(12.0833 54.15)", "http://port.example/webcams.html", "Q44782"),
        binding(90000003, "Old Sample Square", "Point(-3.7038 40.4168)", "https://city.example/cam", "Q174782"),
        binding(90000004, "Sample Pass", "Point(8.5 46.5)", "https://pass.example/cam", "Q133056"),
        binding(90000005, "Q90000005", "Point(139.7 35.6)", "https://shrine.example/live", "Q845945", lang=None),
        binding(90000006, "Sample Hut", "Point(23.3 42.7)", "https://huts.example/a", "Q182676"),
        binding(90000006, "Sample Hut", "Point(23.3 42.7)", "https://huts.example/b", "Q182676"),   # a second page
        binding(90000007, "Crater on the Moon",
                "<http://www.wikidata.org/entity/Q405> Point(10.0 20.0)", "https://moon.example/cam"),
        binding(90000008, "Bare number", "Point(1.0 2.0)", "http://8.8.4.4:8080/view/index.shtml"),
        binding(90000009, "With a password", "Point(1.0 2.0)", "http://admin:Secret123@cam.example.org/"),
        binding(90000010, "Home network", "Point(1.0 2.0)", "http://192.168.0.9/"),
        binding(90000011, "Not a web page", "Point(1.0 2.0)", "rtsp://cam.example.org/live"),
        {"item": {"type": "uri", "value": "http://www.wikidata.org/entity/Q90000012"},              # no position
         "itemLabel": {"type": "literal", "value": "Nowhere"},
         "url": {"type": "uri", "value": "https://nowhere.example/cam"}},
    ]},
}).encode()


def test_wikidata_is_not_switched_in_yet():
    assert wikidata_links.SOURCES == []
    assert "wikidata" not in [source.id for source in all_sources(strict=True)]


def test_wikidata_says_who_it_is():
    source = wikidata()
    assert source.credit == "Wikidata" and source.licence == "CC0" and source.default_on is True
    assert source.hosts == ("query.wikidata.org",) and source.page_hosts() == ()
    assert source.list_max_age >= 30 * 24 * 3600            # at most once a month
    assert len(source.urls) == 1                            # one query
    assert source.urls[0].startswith("https://query.wikidata.org/sparql?format=json&query=SELECT")
    assert "P4238" in source.urls[0] and "P625" in source.urls[0]
    assert source.headers == {"Accept": "application/sparql-results+json"}


def test_wikidata_makes_link_only_cameras():
    source = wikidata()
    cameras = source.read(WIKIDATA_SAMPLE)
    assert [(camera.id, camera.name, camera.kind, camera.lat, camera.lon, camera.url) for camera in cameras] == [
        ("c:wikidata:Q90000001", "Testport Airport", "airport", 50.1008, 14.26, "https://www.airport.example/webcam"),
        ("c:wikidata:Q90000002", "Port of Example", "port", 54.15, 12.0833, "http://port.example/webcams.html"),
        ("c:wikidata:Q90000003", "Old Sample Square", "city", 40.4168, -3.7038, "https://city.example/cam"),
        ("c:wikidata:Q90000004", "Sample Pass", "road", 46.5, 8.5, "https://pass.example/cam"),
        ("c:wikidata:Q90000005", "Webcam", "other", 35.6, 139.7, "https://shrine.example/live"),
        ("c:wikidata:Q90000006", "Sample Hut", "other", 42.7, 23.3, "https://huts.example/a"),
    ]
    assert all(camera.mode == "link" for camera in cameras)
    assert cameras[0].page == "http://www.wikidata.org/entity/Q90000001"
    assert source.report == {"records": 13, "cameras": 6, "dropped": {
        "filtered on coord.value": 2,                                       # the Moon, and no position
        "dropped by tidy": 1,                                               # the bare number address
        "not showable (position out of range, or a private address)": 2,    # the password, the home network
        "filtered on url.value": 1,                                         # rtsp
        "same id twice, or a host not declared": 1}}                        # the hut's second page


def test_wikidata_kinds():
    assert wikidata_links.kind_of("Q94993988") == "airport"
    assert wikidata_links.kind_of("Q1 Q283202 Q2") == "port"
    assert wikidata_links.kind_of("Q1248784 Q44782") == "airport"           # both: the airport wins
    assert wikidata_links.kind_of("") == "other" and wikidata_links.kind_of(None) == "other"


# ------------------------------------------------------------------ OpenStreetMap


def node(number, lat, lon, **tags):
    return {"type": "node", "id": number, "lat": lat, "lon": lon,
            "tags": {key.replace("__", ":"): value for key, value in tags.items()}}


OSM_ELEMENTS = [
    # Kept.
    node(9000000001, -29.2668683, -177.907636, contact__webcam="https://images.example.org/latest/island.jpg",
         man_made="surveillance", surveillance="webcam", surveillance__type="camera",
         surveillance__zone="volcano", camera__direction="270", name="Sample Island", operator="GeoSample"),
    {"type": "way", "id": 900000002, "center": {"lat": 37.6992146, "lon": -123.0018288},
     "tags": {"contact:webcam": "https://www.example.org/webcams/island/", "man_made": "lighthouse",
              "name": "Sample Light", "seamark:type": "landmark"}},
    {"type": "relation", "id": 9000003, "center": {"lat": 50.05, "lon": 15.8},
     "tags": {"contact:webcam": "https://www.aeroklub.example/webkamera_rwy_31/;https://www.aeroklub.example/rukav/",
              "aeroway": "aerodrome", "name": "Letiště Zkouška"}},
    node(9000000004, 53.54, 9.93, contact__webcam="https://hafen.example/cam", man_made="surveillance",
         surveillance="public", surveillance__zone="harbour", camera__direction="NE"),
    node(9000000005, 47.6, -122.3, contact__webcam="https://images.roads.example/sr5/005vc00123.jpg",
         man_made="surveillance", surveillance="traffic", surveillance__zone="traffic",
         name="SR 5 at MP 1.2: Airport Way", operator="Sample DOT"),
    node(9000000006, 43.07, -89.5, contact__webcam="https://apps.example.gov/hivis/camera/Branch_at_Airport_Road",
         man_made="monitoring_station", monitoring__water_level="yes", name="Sample Branch at Airport Road"),
    node(9000000007, 44.5, -1.25, contact__webcam="https://pv.example.com/1234", name="Webcam Port de l'Essai",
         man_made="surveillance", surveillance="outdoor"),
    node(9000000008, 48.1, 11.57, contact__webcam="https://stadt.example/marktplatz", man_made="surveillance",
         surveillance="public", surveillance__zone="town", camera__direction="0 - 360"),
    node(9000000009, 46.0, 7.7, contact__webcam="https://berg.example/cam", tourism="viewpoint"),
    # Dropped by what the object says about itself.
    node(9000000010, 1.0, 1.0, contact__webcam="https://shop.example/cam", surveillance="indoor"),
    node(9000000011, 1.0, 1.0, contact__webcam="https://home.example/cam", surveillance="private"),
    node(9000000012, 1.0, 1.0, contact__webcam="https://plates.example/cam", surveillance__type="ALPR"),
    node(9000000013, 1.0, 1.0, contact__webcam="https://bank.example/cam", surveillance__zone="atm"),
    # Dropped by the link.
    node(9000000014, 1.0, 1.0, contact__webcam="http://8.8.4.4:8081/"),
    node(9000000015, 1.0, 1.0, contact__webcam="http://admin:Secret123@8.8.4.4:8888/cgi-bin/snapshot.cgi"),
    node(9000000016, 1.0, 1.0, contact__webcam="unknown"),
    node(9000000017, 1.0, 1.0, contact__webcam="http://192.168.1.64/"),
    node(9000000018, 1.0, 1.0, contact__webcam="https://live.example.com:444/marina/main_playlist.m3u8"),
    node(9000000019, 1.0, 1.0, contact__webcam="http://garden.dyndns.org/"),
    node(9000000020, 1.0, 1.0, contact__webcam="http://cam.example.org/axis-cgi/mjpg/video.cgi"),
    # Dropped for other reasons.
    {"type": "node", "id": 9000000021, "tags": {"contact:webcam": "https://lost.example/cam"}},     # no position
    {"type": "way", "id": 900000022, "tags": {"contact:webcam": "https://lost.example/cam2"}},      # no middle point
    {"type": "node", "id": 9000000023, "lat": 1.0, "lon": 1.0},                                     # no tags
    {"type": "area", "id": 9000000024, "lat": 1.0, "lon": 1.0, "tags": {"contact:webcam": "https://x.example/"}},
    "not an object",
    node(9000000001, 2.0, 2.0, contact__webcam="https://twice.example/cam"),                         # same id twice
]


def osm_answer(elements, remark=None) -> bytes:
    answer = {
        "version": 0.6, "generator": "Overpass API 0.7.62.4 2390de5a",
        "osm3s": {"timestamp_osm_base": "2026-12-01T21:04:20Z",
                  "copyright": "The data included in this document is from www.openstreetmap.org. "
                               "The data is made available under ODbL."},
        "elements": elements,
    }
    if remark:
        answer["remark"] = remark
    return json.dumps(answer).encode()


def postpass_answer(elements) -> bytes:
    """The same objects as Postpass writes them: GeoJSON, the type as one letter."""
    features = []
    for element in elements:
        if not isinstance(element, dict):
            features.append(element)
            continue
        middle = element.get("center", element)
        geometry = None
        if "lat" in middle:
            geometry = {"type": "Point", "coordinates": [middle["lon"], middle["lat"]]}
        properties = {"osm_type": {"node": "N", "way": "W", "relation": "R"}.get(element["type"], "X"),
                      "osm_id": element["id"]}
        if "tags" in element:
            properties["tags"] = element["tags"]
        features.append({"type": "Feature", "geometry": geometry, "properties": properties})
    return json.dumps({"postpass_properties": {"generator": "Postpass API 0.2", "timestamp": "2026-12-01T21:20:23Z"},
                       "type": "FeatureCollection", "features": features}).encode()


def test_osm_says_who_it_is():
    source = the("osm")
    assert source.credit == "© OpenStreetMap contributors" and source.licence == "ODbL"
    assert source.link == "https://www.openstreetmap.org/copyright"
    assert source.default_on is True
    assert source.hosts == ("postpass.geofabrik.de", "overpass-api.de") and source.page_hosts() == ()
    assert source.list_max_age >= 30 * 24 * 3600            # at most once a month
    assert all(address.startswith("https://") for address, _query, _seconds in osm_webcam_links.SERVERS)
    # The store gives one source 300 seconds in all.
    assert sum(seconds for _address, _query, seconds in osm_webcam_links.SERVERS) < 300


def test_osm_asks_for_webcam_pages_and_never_for_security_cameras():
    assert osm_webcam_links.OVERPASS_QUERY == '[out:json][timeout:120];nwr["contact:webcam"];out tags center qt;'
    assert osm_webcam_links.POSTPASS_QUERY == (
        "SELECT osm_type, osm_id, tags, ST_PointOnSurface(geom) AS geom "
        "FROM postpass_pointpolygon WHERE tags ? 'contact:webcam'")
    for _address, query, _seconds in osm_webcam_links.SERVERS:
        assert "contact:webcam" in query and "surveillance" not in query


def test_osm_reads_both_services_alike():
    """Postpass (GeoJSON) and Overpass (its own JSON) give the very same cameras."""
    one, other = osm_webcam_links.OsmWebcams(), osm_webcam_links.OsmWebcams()
    from_overpass = one.read(osm_answer(OSM_ELEMENTS))
    from_postpass = other.read(postpass_answer(OSM_ELEMENTS))
    assert [camera.to_dict() for camera in from_postpass] == [camera.to_dict() for camera in from_overpass]
    assert other.report == one.report
    assert other.read(postpass_answer([])) == []


def test_osm_makes_link_only_cameras():
    source = osm_webcam_links.OsmWebcams()
    cameras = source.read(osm_answer(OSM_ELEMENTS))
    assert [camera.to_dict() for camera in cameras[:2]] == [
        {"id": "c:osm:n9000000001", "source": "osm", "name": "Sample Island", "lat": -29.266868, "lon": -177.907636,
         "kind": "weather", "mode": "link", "url": "https://images.example.org/latest/island.jpg",
         "refresh_s": None, "direction": None, "bearing": 270.0, "extra": "GeoSample",
         "page": "https://www.openstreetmap.org/node/9000000001", "still": None},
        {"id": "c:osm:w900000002", "source": "osm", "name": "Sample Light", "lat": 37.699215, "lon": -123.001829,
         "kind": "other", "mode": "link", "url": "https://www.example.org/webcams/island/",
         "refresh_s": None, "direction": None, "bearing": None, "extra": None,
         "page": "https://www.openstreetmap.org/way/900000002", "still": None},
    ]
    assert [(camera.id, camera.name, camera.kind, camera.bearing, camera.url) for camera in cameras[2:]] == [
        ("c:osm:r9000003", "Letiště Zkouška", "airport", None, "https://www.aeroklub.example/webkamera_rwy_31/"),
        ("c:osm:n9000000004", "Webcam", "port", 45.0, "https://hafen.example/cam"),
        ("c:osm:n9000000005", "SR 5 at MP 1.2: Airport Way", "road", None,
         "https://images.roads.example/sr5/005vc00123.jpg"),
        ("c:osm:n9000000006", "Sample Branch at Airport Road", "weather", None,
         "https://apps.example.gov/hivis/camera/Branch_at_Airport_Road"),
        ("c:osm:n9000000007", "Webcam Port de l'Essai", "port", None, "https://pv.example.com/1234"),
        ("c:osm:n9000000008", "Webcam", "city", None, "https://stadt.example/marktplatz"),
        ("c:osm:n9000000009", "Webcam", "other", None, "https://berg.example/cam"),
    ]
    assert all(camera.mode == "link" for camera in cameras)
    assert source.report == {"records": 26, "cameras": 9, "dropped": {
        "marked private or indoor": 2, "a number-plate reader": 1, "watches a door, a shop or the like": 1,
        "link refused: a bare number address": 1, "link refused: a password in the address": 1,
        "link refused: not a public web address": 2, "link refused: an unusual port": 1,
        "link refused: a home-connection name": 1, "link refused: a camera's own built-in page": 1,
        "no position": 2, "not a map object": 3, "same id twice, or over the limit": 1}}


def test_osm_kinds_from_nearby_tags():
    kind = osm_webcam_links.kind_of
    assert kind({"aeroway": "aerodrome"}) == "airport"
    assert kind({"surveillance:zone": "airport"}) == "airport"
    assert kind({"harbour": "yes"}) == "port"
    assert kind({"seamark:type": "harbour"}) == "port"
    assert kind({"leisure": "marina"}) == "port"
    assert kind({"amenity": "ferry_terminal"}) == "port"
    assert kind({"surveillance:zone": "Harbour"}) == "port"
    assert kind({"name": "Flugplatz Beispiel Webcam"}) == "airport"
    assert kind({"name": "Port of Sample - Berth 23"}) == "port"
    assert kind({"name": "Sample Harbor River at Somewhere", "man_made": "monitoring_station"}) == "weather"
    assert kind({"name": "Airport Road", "surveillance": "traffic"}) == "road"
    assert kind({"name": "Sportplatz"}) == "other"                          # "port" inside a word is no port
    assert kind({}) == "other"


def test_osm_refuses_an_answer_it_cannot_trust():
    source = osm_webcam_links.OsmWebcams()
    with pytest.raises(SourceError):
        source.read(osm_answer(OSM_ELEMENTS)[:500])                         # cut short on the way
    with pytest.raises(SourceError):
        source.read(b"# 502 Gateway Timeout\n\nThis Overpass API server is currently at capacity.")
    with pytest.raises(SourceError):
        source.read(b'{"version": 0.6}')
    with pytest.raises(SourceError):                                        # gave up half way: a part list
        source.read(osm_answer(OSM_ELEMENTS[:3], remark="runtime error: Query timed out in \"query\" at line 1"))
    assert source.read(osm_answer([])) == []                                # empty is empty; the store calls that a failure


class Overpass:
    """A stand-in for two Overpass servers: /full is at capacity, /good answers."""

    def __init__(self):
        self.asked: list[tuple[str, dict]] = []
        self.app = web.Application()
        self.app.router.add_get("/full/api/interpreter", self.full)
        self.app.router.add_get("/busy/api/interpreter", self.busy)
        self.app.router.add_get("/good/api/interpreter", self.good)
        self.app.router.add_get("/postpass/api/interpreter", self.postpass)
        self.app.router.add_get("/away/api/interpreter", self.away)

    def note(self, request):
        self.asked.append((request.path, dict(request.query), request.headers.get("User-Agent")))

    async def full(self, request):
        self.note(request)
        return web.Response(status=502, text="# 502 Gateway Timeout\n\nThis Overpass API server is at capacity.")

    async def busy(self, request):
        self.note(request)
        return web.Response(status=429, text="Too many requests")

    async def good(self, request):
        self.note(request)
        return web.Response(body=osm_answer(OSM_ELEMENTS), content_type="application/json")

    async def postpass(self, request):
        self.note(request)
        return web.Response(body=postpass_answer(OSM_ELEMENTS), content_type="application/json")

    async def away(self, request):
        self.note(request)
        raise web.HTTPFound("https://elsewhere.example.net/api/interpreter")


@pytest.fixture
async def overpass(aiohttp_server):
    stand_in = Overpass()
    server = await aiohttp_server(stand_in.app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


def osm_against(overpass, *paths):
    source = osm_webcam_links.OsmWebcams()
    source.servers = tuple((f"{overpass.base}/{path}/api/interpreter", f"question for {path}", 5.0)
                           for path in paths)
    source.hosts = ("127.0.0.1",)
    source.allow_http = True
    source.pause = 0.0
    return source


async def test_osm_tries_the_second_server_when_the_first_is_full(overpass):
    source = osm_against(overpass, "full", "good")
    async with aiohttp.ClientSession() as session:
        cameras = await source.fetch(session)
    assert len(cameras) == 9
    assert [path for path, _query, _agent in overpass.asked] == ["/full/api/interpreter", "/good/api/interpreter"]
    assert [query for _path, query, _agent in overpass.asked] == [
        {"data": "question for full"}, {"data": "question for good"}]       # each service its own question
    assert all(agent == PLAIN_USER_AGENT for _path, _query, agent in overpass.asked)


async def test_osm_asks_only_one_server_when_it_answers(overpass):
    source = osm_against(overpass, "postpass", "good")
    async with aiohttp.ClientSession() as session:
        assert len(await source.fetch(session)) == 9
    assert [path for path, _query, _agent in overpass.asked] == ["/postpass/api/interpreter"]


async def test_osm_fails_in_plain_words_when_no_server_answers(overpass):
    async with aiohttp.ClientSession() as session:
        with pytest.raises(SourceError, match="HTTP 502"):
            await osm_against(overpass, "full", "full").fetch(session)
        with pytest.raises(SourceError, match="slow down"):                 # a "slow down" is passed on to the store
            await osm_against(overpass, "busy", "full").fetch(session)
        with pytest.raises(SourceError, match="sent us elsewhere"):                  # a redirect is never followed
            await osm_against(overpass, "away").fetch(session)


async def test_osm_contacts_only_its_own_hosts_and_only_https(overpass):
    source = osm_against(overpass, "good")
    source.hosts = ("postpass.geofabrik.de", "overpass-api.de")             # the stand-in is not one of them
    async with aiohttp.ClientSession() as session:
        with pytest.raises(SourceError, match="not one of this source's hosts"):
            await source.fetch(session)
        source = osm_against(overpass, "good")
        source.allow_http = False
        with pytest.raises(SourceError, match="not https"):
            await source.fetch(session)
    assert overpass.asked == []


# ------------------------------------------------------------------------ YouTube

STREAMS_SAMPLE = json.dumps({
    "about": "a hand-made sample", "checked": "2026-12-01",
    "streams": [
        {"id": "sample-port", "name": "Port of Sample: the locks", "place": "Sample, Nowhere",
         "lat": 54.3655, "lon": 10.144, "kind": "port", "channel": "Sample Harbour TV",
         "channel_id": "UC" + "a" * 22, "video_id": "abcdefghijk", "embed": "video", "point": "the locks",
         "title": "LIVE: Sample locks", "live_since": "2026-07-09T09:03:36+00:00", "checked": "2026-12-01"},
        {"id": "sample-airport", "name": "Sample Airport", "lat": -32.923, "lon": 151.783, "kind": "airport",
         "channel": "Sample Airport", "channel_id": "UC" + "b" * 22, "video_id": "ABCDEFG-_12",
         "embed": "channel"},
        {"id": "bad-video", "name": "x", "lat": 1, "lon": 1, "kind": "port", "channel": "x",
         "channel_id": "UC" + "c" * 22, "video_id": "https://www.youtube.com/watch?v=abcdefghijk", "embed": "video"},
        {"id": "bad-channel", "name": "x", "lat": 1, "lon": 1, "kind": "port", "channel": "x",
         "channel_id": "@handle", "video_id": "abcdefghijk", "embed": "channel"},
        {"id": "Bad Id!", "name": "x", "lat": 1, "lon": 1, "kind": "port", "channel": "x",
         "channel_id": "UC" + "d" * 22, "video_id": "abcdefghijk", "embed": "video"},
        {"id": "no-credit", "name": "x", "lat": 1, "lon": 1, "kind": "port", "channel": " ",
         "channel_id": "UC" + "e" * 22, "video_id": "abcdefghijk", "embed": "video"},
        {"id": "no-position", "name": "x", "kind": "port", "channel": "x",
         "channel_id": "UC" + "f" * 22, "video_id": "abcdefghijk", "embed": "video"},
        {"id": "odd-kind", "name": "x", "lat": 1, "lon": 1, "kind": "volcano", "channel": "x",
         "channel_id": "UC" + "g" * 22, "video_id": "abcdefghijk", "embed": "video"},
        "not an entry",
        {"id": "sample-port", "name": "Twice", "lat": 2, "lon": 2, "kind": "port", "channel": "x",
         "channel_id": "UC" + "h" * 22, "video_id": "abcdefghijk", "embed": "video"},
    ],
}).encode()


def test_youtube_says_who_it_is():
    source = the("youtube")
    assert source.default_on is True
    assert source.hosts == ()                               # the list ships with MAATS: nothing to contact
    assert source.page_hosts() == ("www.youtube-nocookie.com", "www.youtube.com")
    assert "channel" in source.credit
    # A short list: shown from zoom 5, where every other source waits for zoom 9.
    assert source.min_zoom == 5
    assert {other.min_zoom for other in all_sources() if other.id != "youtube"} == {9}


def test_youtube_makes_cameras_that_carry_an_id_not_an_address():
    source = youtube_streams.YouTubeStreams()
    cameras = source.read(STREAMS_SAMPLE)
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:youtube:sample-port", "source": "youtube", "name": "Port of Sample: the locks",
         "lat": 54.3655, "lon": 10.144, "kind": "port", "mode": "youtube", "url": "abcdefghijk",
         "refresh_s": None, "direction": None, "bearing": None, "extra": "YouTube channel: Sample Harbour TV",
         "page": "https://www.youtube.com/watch?v=abcdefghijk", "still": None},
        {"id": "c:youtube:sample-airport", "source": "youtube", "name": "Sample Airport",
         "lat": -32.923, "lon": 151.783, "kind": "airport", "mode": "youtube", "url": "UC" + "b" * 22,
         "refresh_s": None, "direction": None, "bearing": None, "extra": "YouTube channel: Sample Airport",
         "page": "https://www.youtube.com/watch?v=ABCDEFG-_12", "still": None},
    ]
    assert source.report == {"records": 10, "cameras": 2, "dropped": {
        "no video id": 1, "no channel id": 1, "no usable id": 1, "no channel name to credit": 1,
        "no position, or an unknown kind": 2, "not an entry": 1, "same id twice": 1}}


def test_youtube_refuses_a_broken_list():
    source = youtube_streams.YouTubeStreams()
    for payload in (b"", b"not json", b"[]", b'{"streams": "none"}'):
        with pytest.raises(SourceError):
            source.read(payload)


async def test_youtube_reads_its_file_and_contacts_nothing(tmp_path):
    path = tmp_path / "streams.json"
    path.write_bytes(STREAMS_SAMPLE)
    source = youtube_streams.YouTubeStreams(path)
    assert len(await source.fetch(None)) == 2               # no session is needed: nothing is downloaded
    with pytest.raises(SourceError, match="missing"):
        await youtube_streams.YouTubeStreams(tmp_path / "gone.json").fetch(None)


def test_the_shipped_list_is_sound():
    """The real youtube_streams.json: every entry complete, and every entry becomes a camera."""
    listing = json.loads(youtube_streams.LIST_FILE.read_text(encoding="utf-8"))
    streams = listing["streams"]
    assert 30 <= len(streams) <= 40
    assert re.fullmatch(r"\d{4}-\d\d-\d\d", listing["checked"]) and listing["how_checked"]
    for stream in streams:
        assert re.fullmatch(r"[a-z0-9-]{3,48}", stream["id"]), stream
        assert re.fullmatch(r"[A-Za-z0-9_-]{11}", stream["video_id"]), stream
        assert re.fullmatch(r"UC[A-Za-z0-9_-]{22}", stream["channel_id"]), stream
        assert stream["embed"] in ("video", "channel"), stream
        assert stream["kind"] in ("port", "airport", "city"), stream
        assert stream["name"].strip() and stream["channel"].strip() and stream["place"].strip(), stream
        assert -90 <= stream["lat"] <= 90 and -180 <= stream["lon"] <= 180, stream
        assert re.fullmatch(r"\d{4}-\d\d-\d\d", stream["checked"]), stream
        # Who runs it, always said, in one of three words; a name for anybody named.
        assert stream["runs_it"] in ("owner", "channel", "unknown"), stream
        assert isinstance(stream["operator"], str) and stream["operator"].strip(), stream
        assert stream.get("delay_min") in (None, 10), stream
        assert stream["made_for_kids"] in (None, False), stream
    for field in ("runs_it", "operator", "delay_min", "made_for_kids", "live_since"):
        assert field in listing["fields"], field
    assert len({stream["id"] for stream in streams}) == len(streams)
    assert len({stream["video_id"] for stream in streams}) == len(streams)
    # A channel may be played "by channel" only if it has one stream in the list.
    by_channel = [stream["channel_id"] for stream in streams if stream["embed"] == "channel"]
    for channel in by_channel:
        assert sum(1 for stream in streams if stream["channel_id"] == channel) == 1
    kinds = [stream["kind"] for stream in streams]
    assert kinds.count("port") >= 10 and kinds.count("airport") >= 5
    source = the("youtube")
    cameras = source.read(youtube_streams.LIST_FILE.read_bytes())
    assert len(cameras) == len(streams) and source.report["dropped"] == {}
    assert all(camera.mode == "youtube" and camera.extra.startswith("YouTube channel: ") for camera in cameras)
    # What the window is told is what the file says: nothing was turned into "unknown" on the way.
    for stream, camera in zip(streams, cameras):
        told = source.more_about(camera)
        assert told == {"runs_it": stream["runs_it"], "operator": stream["operator"],
                        "delay_min": stream.get("delay_min")}, stream["id"]


def test_the_shipped_list_after_round_6():
    """8 December 2026: three streams added (each run by the port itself, both doubters agreeing),
    none dropped (no doubter found a stream that only re-broadcasts somebody else's camera), and
    where the two doubters did not agree, who runs it is "unknown"."""
    streams = {stream["id"]: stream for stream in
               json.loads(youtube_streams.LIST_FILE.read_text(encoding="utf-8"))["streams"]}
    assert len(streams) == 33
    for added, video in (("dublin-port-poolbeg-lighthouse", "jy3fkOBIolk"), ("dublin-port-city-view", "K_ye7QHXosQ"),
                         ("rotterdam-amazonehaven-west", "M09NaBVPjAI")):
        stream = streams[added]
        assert stream["video_id"] == video and stream["embed"] == "video" and stream["runs_it"] == "owner"
        assert stream["made_for_kids"] is None and stream["checked"] == "2026-12-08" and "live_since" not in stream
    # The three Dublin Port streams run about ten minutes late, on purpose.
    assert sorted(key for key, stream in streams.items() if stream.get("delay_min")) == \
        ["dublin-port", "dublin-port-city-view", "dublin-port-poolbeg-lighthouse"]
    assert all(streams[key]["delay_min"] == 10 for key in ("dublin-port", "dublin-port-city-view"))
    owners = sorted(key for key, stream in streams.items() if stream["runs_it"] == "owner")
    assert owners == ["dublin-port", "dublin-port-city-view", "dublin-port-poolbeg-lighthouse", "newcastle-nsw-port",
                      "rotterdam-amazonehaven-west", "rotterdam-nieuwe-waterweg"]
    unknown = sorted(key for key, stream in streams.items() if stream["runs_it"] == "unknown")
    assert unknown == ["prague-airport", "rotterdam-cruise-terminal", "tokyo-shibuya-crossing"]
    # The channels whose names sound official are said to be channels.
    assert streams["vancouver-harbour"]["runs_it"] == "channel"
    assert streams["st-maarten-airport"]["operator"] == "Flightradar24"
    # The Prague airport's own stream is off the air: SlowTV's stays, its runner unknown.
    assert "prague-airport" in streams


@pytest.mark.parametrize("given, told", [
    ({"runs_it": "owner", "operator": "the Port of Sample"}, ("owner", "the Port of Sample", None)),
    ({"runs_it": "channel", "operator": "  Sample\tCams\n ", "delay_min": 10}, ("channel", "Sample Cams", 10)),
    ({"runs_it": "unknown", "operator": "Somebody"}, ("unknown", "Somebody", None)),
    ({}, ("unknown", None, None)),
    ({"runs_it": "rebroadcast", "operator": "x"}, ("unknown", "x", None)),       # not one of the three words
    ({"runs_it": "OWNER", "operator": "x"}, ("unknown", "x", None)),
    ({"runs_it": True, "operator": "x"}, ("unknown", "x", None)),
    ({"runs_it": "owner"}, ("unknown", None, None)),                              # nobody to name
    ({"runs_it": "channel", "operator": "   "}, ("unknown", None, None)),
    ({"runs_it": "owner", "operator": 42}, ("unknown", None, None)),
    ({"runs_it": "owner", "operator": "x" * 300}, ("owner", "x" * 80, None)),
    ({"delay_min": True}, ("unknown", None, None)),
    ({"delay_min": 0}, ("unknown", None, None)),
    ({"delay_min": 121}, ("unknown", None, None)),
    ({"delay_min": 10.5}, ("unknown", None, None)),
    ({"delay_min": "10"}, ("unknown", None, None)),
    ({"delay_min": 120}, ("unknown", None, 120)),
    ("not an entry", ("unknown", None, None)),
])
def test_who_runs_a_stream_is_one_of_three_words_and_a_bad_value_is_dropped(given, told):
    found = youtube_streams.about(given)
    assert (found["runs_it"], found["operator"], found["delay_min"]) == told


def test_a_stream_entry_with_a_bad_runs_it_is_still_offered():
    """Unlike a bad made_for_kids (which drops the stream), a bad runs_it only costs itself."""
    source = youtube_streams.YouTubeStreams()
    listing = json.loads(STREAMS_SAMPLE)
    listing["streams"][0].update(runs_it="maybe", operator="Sample Harbour TV", delay_min=-3)
    cameras = source.read(json.dumps(listing).encode())
    assert len(cameras) == 2
    assert source.more_about(cameras[0]) == {"runs_it": "unknown", "operator": "Sample Harbour TV", "delay_min": None}


def test_who_runs_it_is_known_even_before_the_list_was_read(tmp_path):
    """The store may show cameras from its saved copy of the list before this source read its
    file: the details then read the file (shipped with MAATS; nothing is contacted)."""
    path = tmp_path / "streams.json"
    listing = json.loads(STREAMS_SAMPLE)
    listing["streams"][0].update(runs_it="owner", operator="the Port of Sample", delay_min=10)
    path.write_text(json.dumps(listing), encoding="utf-8")
    camera = youtube_streams.YouTubeStreams(path).read(path.read_bytes())[0]
    fresh = youtube_streams.YouTubeStreams(path)
    assert fresh.more_about(camera) == {"runs_it": "owner", "operator": "the Port of Sample", "delay_min": 10}
    # A file that cannot be read: nothing known, nothing guessed.
    gone = youtube_streams.YouTubeStreams(tmp_path / "gone.json")
    assert gone.more_about(camera) == {"runs_it": "unknown", "operator": None, "delay_min": None}


# ------------------------------------------------- the maintainer's stream checker


def oembed_answer(title="LIVE: Sample {locks}; ships", channel="Sample Harbour TV") -> str:
    """A hand-made oEmbed answer, in the shape YouTube sends for an embeddable video."""
    return json.dumps({
        "title": title, "author_name": channel, "author_url": "https://www.youtube.com/@sampleharbour",
        "type": "video", "height": 113, "width": 200, "version": "1.0", "provider_name": "YouTube",
        "provider_url": "https://www.youtube.com/", "thumbnail_height": 360, "thumbnail_width": 480,
        "thumbnail_url": "https://i.ytimg.com/vi/abcdefghijk/hqdefault_live.jpg",
        "html": '<iframe width="200" height="113" src="https://www.youtube.com/embed/abcdefghijk?feature=oembed"'
                ' frameborder="0" allowfullscreen title="x"></iframe>'})


LISTED = {"id": "sample-port", "video_id": "abcdefghijk", "channel_id": "UC" + "a" * 22, "embed": "video",
          "channel": "Sample Harbour TV", "made_for_kids": False}


class StandInYouTube:
    """Stands in for aiohttp's session: answers from a table, writes down every request. No network."""

    def __init__(self, answers):
        self.answers = answers
        self.asked = []

    def get(self, url, **options):
        self.asked.append((url, options))
        status, text = self.answers.get(url, (404, "Not Found"))
        return _Answer(status, text)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False


class _Answer:
    def __init__(self, status, text):
        self.status, self._text = status, text

    async def text(self, errors="strict"):
        return self._text

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False


def test_the_checker_reads_an_oembed_answer():
    assert check_streams.read_oembed(200, oembed_answer()) == {
        "status": 200, "embeddable": True, "title": "LIVE: Sample {locks}; ships", "channel": "Sample Harbour TV"}
    for status, text in ((401, "Unauthorized"), (403, "Forbidden"), (404, "Not Found"), (0, ""),
                         (200, ""), (200, "<html>Before you continue to YouTube</html>"), (200, "[]"),
                         (200, json.dumps({"type": "video"})), (200, json.dumps({"type": "photo", "html": "x"}))):
        found = check_streams.read_oembed(status, text)
        assert found["embeddable"] is False and found["title"] is None and found["status"] == status


def test_the_checker_passes_an_embeddable_stream():
    good, words = check_streams.verdict(LISTED, check_streams.read_oembed(200, oembed_answer()))
    assert good is True and words == "embeddable"
    unchecked = {**LISTED, "made_for_kids": None, "embed": "channel"}
    good, words = check_streams.verdict(unchecked, check_streams.read_oembed(200, oembed_answer()))
    assert good is True and "Made For Kids not checked yet" in words and "Live tab by hand" in words


@pytest.mark.parametrize("stream, status, text, expected", [
    (LISTED, 401, "Unauthorized", "embedding is switched off"),
    (LISTED, 403, "Forbidden", "embedding is switched off"),
    (LISTED, 404, "Not Found", "gone or private"),
    (LISTED, 0, "", "oEmbed answered HTTP 0"),
    (LISTED, 500, "", "oEmbed answered HTTP 500"),
    (LISTED, 200, "<html>no answer here</html>", "could not be read"),
    (LISTED, 200, oembed_answer(channel="Someone Else"), "names the channel 'Someone Else'"),
    ({**LISTED, "made_for_kids": True}, 200, oembed_answer(), "Made For Kids: take it out"),
])
def test_the_checker_fails_a_stream_and_says_why(stream, status, text, expected):
    good, words = check_streams.verdict(stream, check_streams.read_oembed(status, text))
    assert good is False and expected in words


def test_the_checker_records_only_what_passed():
    listing = {"checked": "2026-01-01", "streams": [
        {"id": "still-good", "video_id": "abcdefghijk", "title": "old title", "checked": "2026-01-01"},
        {"id": "embedding-off", "video_id": "abcdefghijk", "title": "kept", "checked": "2026-01-01"},
        {"id": "not-checked-this-time", "video_id": "abcdefghijk", "checked": "2026-01-01"},
    ]}
    results = [
        {"id": "still-good", "good": True, "oembed": check_streams.read_oembed(200, oembed_answer(title="New"))},
        {"id": "embedding-off", "good": False, "oembed": check_streams.read_oembed(401, "")},
    ]
    assert check_streams.record(listing, results, "2026-12-07") == 1
    by_id = {stream["id"]: stream for stream in listing["streams"]}
    assert by_id["still-good"] == {"id": "still-good", "video_id": "abcdefghijk", "title": "New",
                                   "checked": "2026-12-07"}
    # A failed stream is left exactly as it was, for a person to look at; nothing is ever renewed by itself.
    assert by_id["embedding-off"] == {"id": "embedding-off", "video_id": "abcdefghijk", "title": "kept",
                                      "checked": "2026-01-01"}
    assert by_id["not-checked-this-time"]["checked"] == "2026-01-01"
    assert listing["checked"] == "2026-12-07"


def test_the_checker_asks_only_youtubes_oembed_address():
    assert check_streams.oembed_address("abcDEF12_-x") == (
        "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DabcDEF12_-x&format=json")
    assert check_streams.LIST_FILE == youtube_streams.LIST_FILE


def test_the_checker_names_itself_honestly_and_sends_no_cookie():
    assert check_streams.HEADERS == {"User-Agent": PLAIN_USER_AGENT, "Accept": "application/json"}
    agent = check_streams.HEADERS["User-Agent"]
    assert agent.startswith("MAATS/") and "@" not in agent
    assert not re.search(r"Mozilla|Chrome|Safari|Edg/|Gecko", agent)          # never passes for a browser
    assert not any(name.lower() == "cookie" for name in check_streams.HEADERS)
    # No trace of the old watch-page reading, or of the cookie that answered YouTube's consent question.
    source = open(check_streams.__file__, encoding="utf-8").read()
    for gone in ("SOCS", "ytInitialPlayerResponse", "read_watch", "/live\"", "playableInEmbed"):
        assert gone not in source, gone


async def test_the_checker_run_asks_oembed_once_per_stream_and_nothing_else(monkeypatch):
    monkeypatch.setattr(check_streams, "PAUSE_SECONDS", 0)
    streams = [
        {**LISTED, "id": "good", "video_id": "abcdefghijk"},
        {**LISTED, "id": "off", "video_id": "zzzzzzzzzzz"},
        {**LISTED, "id": "kids", "video_id": "kkkkkkkkkkk", "made_for_kids": True},
    ]
    youtube = StandInYouTube({
        check_streams.oembed_address("abcdefghijk"): (200, oembed_answer()),
        check_streams.oembed_address("zzzzzzzzzzz"): (401, "Unauthorized"),
        check_streams.oembed_address("kkkkkkkkkkk"): (200, oembed_answer()),
    })
    results = await check_streams.check(streams, youtube)
    assert [(result["id"], result["good"]) for result in results] == [("good", True), ("off", False), ("kids", False)]
    assert [url for url, _options in youtube.asked] == [check_streams.oembed_address(stream["video_id"])
                                                         for stream in streams]
    for url, options in youtube.asked:
        assert url.startswith("https://www.youtube.com/oembed?url=") and url.endswith("&format=json")
        assert options["headers"] == check_streams.HEADERS and options["allow_redirects"] is False


def test_the_checker_writes_the_list_without_the_network(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(check_streams, "PAUSE_SECONDS", 0)
    path = tmp_path / "streams.json"
    path.write_text(json.dumps({"checked": "2026-01-01", "streams": [
        {**LISTED, "id": "good", "title": "old", "checked": "2026-01-01", "made_for_kids": None}]}), encoding="utf-8")
    youtube = StandInYouTube({check_streams.oembed_address("abcdefghijk"): (200, oembed_answer(title="New"))})
    made = []

    def session(**options):
        made.append(options)
        return youtube
    monkeypatch.setattr(check_streams.aiohttp, "ClientSession", session)
    assert check_streams.main(["--file", str(path), "--write"]) == 0
    # The session keeps no cookie between requests.
    assert isinstance(made[0]["cookie_jar"], aiohttp.DummyCookieJar)
    written = json.loads(path.read_text(encoding="utf-8"))["streams"][0]
    assert written["title"] == "New" and written["checked"] != "2026-01-01" and written["made_for_kids"] is None
    said = capsys.readouterr().out
    assert "1 of 1 streams are embeddable." in said and "1 still need their Made For Kids mark checked by hand" in said
    assert len(youtube.asked) == 1


# --------------------------------------------------------- all four, through the store


async def test_the_link_and_stream_sources_through_the_store(tmp_path):
    """End to end without the network: four sources, the store, the cache files."""
    samples = {"ca-qc": QUEBEC_SAMPLE, "wikidata": WIKIDATA_SAMPLE, "osm": osm_answer(OSM_ELEMENTS),
               "youtube": STREAMS_SAMPLE}
    # Fresh objects for the two sources that are built once at import, so that
    # replacing their download here cannot leak into another test.
    sources = [the("ca-qc"), wikidata(), osm_webcam_links.OsmWebcams(), youtube_streams.YouTubeStreams()]

    def stand_in(source):
        async def fetch(session):
            return source.read(samples[source.id])
        return fetch
    for source in sources:
        source.fetch = stand_in(source)                      # the download is replaced, nothing else
    store = CameraStore(tmp_path / "cameras", sources)
    await store.start()
    await store.first_round()
    try:
        assert {entry["id"]: entry["count"] for entry in store.status()} == {
            "ca-qc": 2, "wikidata": 6, "osm": 9, "youtube": 2}
        assert all(entry["state"] == "live" for entry in store.status())
        # Only YouTube's player may ever be loaded by the window; links open in the user's browser.
        assert store.media_hosts() == ["www.youtube-nocookie.com", "www.youtube.com"]
        hamburg = store.query((9.0, 53.0, 11.0, 55.0))
        assert sorted(camera.id for camera in hamburg) == ["c:osm:n9000000004", "c:youtube:sample-port"]
        described = store.describe("c:osm:n9000000004")
        assert described["credit"] == "© OpenStreetMap contributors" and described["mode"] == "link"
        assert store.describe("c:youtube:sample-port")["url"] == "abcdefghijk"
        assert store.get("c:wikidata:Q90000001").marker() == ["c:wikidata:Q90000001", 50.1008, 14.26, "link", "airport"]
        for source_id in samples:
            assert (tmp_path / "cameras" / f"{source_id}.json").exists()
    finally:
        await store.stop()
