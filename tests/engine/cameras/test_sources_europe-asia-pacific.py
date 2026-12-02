"""The camera sources of Europe, Asia and Oceania, on hand-made samples.

London (TfL), Iceland, Madrid, Luxembourg, Lyon, the Basque Country, Hong
Kong, New South Wales (roads and harbours), Queensland, and Spain's DGT.

Every sample is hand-made in the exact shape of the real answer (seen live on
1 December 2026) with invented cameras. Nothing here touches the network.
"""

import json
import math

import pytest

from engine.cameras import CameraStore, all_sources
from engine.cameras.base import SourceError
from engine.cameras.sources import _compass, basque

MINE = ("gb-tfl", "is", "es-madrid", "lu", "fr-lyon", "es-basque", "hk",
        "au-nsw", "au-nsw-maritime", "au-qld", "es-dgt")


def source(source_id):
    return next(found for found in all_sources(strict=True) if found.id == source_id)


def camera(source_id, their_id, name, lat, lon, url, *, kind="road", mode="image", **more):
    """The full record a camera should come out as."""
    record = {"id": f"c:{source_id}:{their_id}", "source": source_id, "name": name, "lat": lat, "lon": lon,
              "kind": kind, "mode": mode, "url": url, "refresh_s": None, "direction": None,
              "bearing": None, "extra": None, "page": None, "still": None}
    record.update(more)
    return record


# ---------------------------------------------------------------- all of them


def test_every_source_is_there_and_says_who_it_is():
    found = {one.id: one for one in all_sources(strict=True)}
    for source_id in MINE:
        one = found[source_id]
        assert one.label and one.credit and one.licence and one.link.startswith("https://")
        assert one.hosts, source_id
        assert all(host == host.lower() and "/" not in host and "*" not in host for host in one.hosts)
        assert set(one.page_hosts()) <= set(one.hosts)
        assert one.list_max_age >= 24 * 3600               # lists are fetched once a day at most


def test_only_the_decided_sources_are_on_by_default():
    found = {one.id: one for one in all_sources(strict=True)}
    off = sorted(source_id for source_id in MINE if not found[source_id].default_on)
    # Spain DGT: the owner's decision (its legal notice says personal and private use).
    # New South Wales roads: its pictures were unavailable when checked live.
    assert off == ["au-nsw", "es-dgt"]
    assert "personal and private use" in found["es-dgt"].licence


def test_link_only_sources_let_the_window_load_nothing():
    for source_id in ("lu", "au-nsw-maritime"):
        assert source(source_id).page_hosts() == ()
        assert source(source_id).mode == "link"


def test_addresses_are_the_ones_from_the_research():
    urls = {source_id: source(source_id).urls for source_id in MINE if source_id != "es-basque"}
    assert urls["gb-tfl"] == ["https://api.tfl.gov.uk/Place/Type/JamCam"]
    assert urls["is"] == ["https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1"]
    assert urls["es-madrid"] == ["https://informo.madrid.es/informo/tmadrid/CCTV.kml"]
    assert urls["lu"] == ["https://www.cita.lu/kml/cameras.kml"]
    assert urls["fr-lyon"][0].startswith("https://data.grandlyon.com/geoserver/metropole-de-lyon/ows?SERVICE=WFS")
    assert "pvo_patrimoine_voirie.pvocameracriter" in urls["fr-lyon"][0]
    assert urls["hk"] == ["https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml"]
    assert urls["au-nsw"] == ["https://data.livetraffic.com/cameras/traffic-cam.json"]
    assert urls["au-nsw-maritime"][0].endswith("/download/maritime_web_camera.geojson")
    assert urls["au-qld"] == ["https://data.qldtraffic.qld.gov.au/webcameras.geojson"]
    assert urls["es-dgt"] == ["https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml"]
    assert basque.LIST == "https://api.euskadi.eus/traffic/v1.0/cameras?_page={page}"


def test_compass_words():
    assert _compass.bearing("N") == 0.0
    assert _compass.bearing("N-E") == 45.0
    assert _compass.bearing("NorthEast") == 45.0
    assert _compass.bearing("south west") == 225.0
    assert _compass.bearing("W") == 270.0
    assert _compass.bearing("Zoom - town centre") is None
    assert _compass.bearing(None) is None


# --------------------------------------------------------------------- London


def tfl_place(place_id, name, lat, lon, available="true", view="North", picture=None, place_type="JamCam"):
    number = place_id.replace("JamCams_", "")
    picture = picture or f"https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/{number}.jpg"

    def pair(category, key, value):
        return {"$type": "Tfl.Api.Presentation.Entities.AdditionalProperties, Tfl.Api.Presentation.Entities",
                "category": category, "key": key, "sourceSystemKey": "JamCams", "value": value,
                "modified": "2026-11-30T16:50:42.737Z"}
    return {"$type": "Tfl.Api.Presentation.Entities.Place, Tfl.Api.Presentation.Entities",
            "id": place_id, "url": f"/Place/{place_id}", "commonName": name, "placeType": place_type,
            "additionalProperties": [
                pair("payload", "available", available),
                pair("payload", "imageUrl", picture),
                pair("payload", "videoUrl", picture.replace(".jpg", ".mp4")),
                pair("cameraView", "view", view)],
            "children": [], "childrenUrls": [], "lat": lat, "lon": lon}


TFL_SAMPLE = json.dumps([
    tfl_place("JamCams_00009.01001", "A999 Test Rd / Sample St", 51.50100, -0.12000, view="West"),
    tfl_place("JamCams_00009.01002", "Invented Bridge", 51.52000, -0.10000, view=" East Facing  (Home) "),
    tfl_place("JamCams_00009.01003", "Switched Off Lane", 51.53000, -0.11000, available="false"),
    tfl_place("JamCams_00009.01004", "Elsewhere Host", 51.54000, -0.11000,
              picture="https://cams.example.org/00009.01004.jpg"),
    tfl_place("JamCams_00009.01005", "Far Away", 55.95000, -3.19000),                    # not in London
    tfl_place("BikePoints_77", "Not a camera", 51.50000, -0.10000, place_type="BikePoint"),
]).encode()


def test_london_reads_the_key_value_pairs():
    tfl = source("gb-tfl")
    cameras = tfl.read(TFL_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("gb-tfl", "00009.01001", "A999 Test Rd / Sample St", 51.501, -0.12,
               "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00009.01001.jpg",
               kind="city", refresh_s=300, direction="West"),
        camera("gb-tfl", "00009.01002", "Invented Bridge", 51.52, -0.1,
               "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00009.01002.jpg",
               kind="city", refresh_s=300, direction="East Facing (Home)"),
    ]
    dropped = tfl.report["dropped"]
    assert dropped["dropped by tidy"] == 1                   # marked not available
    assert dropped["filtered on sub.value"] == 1             # a picture that is not in TfL's folder
    assert dropped["outside the source's area"] == 1
    assert dropped["filtered on placeType"] == 4             # the four pairs of the bike point
    assert "TfL Open Data" in tfl.credit and "OS data" in tfl.credit and "Geomni" in tfl.credit


def test_london_takes_the_users_own_key_and_only_a_sound_one():
    tfl = source("gb-tfl")
    try:
        assert tfl.urls == ["https://api.tfl.gov.uk/Place/Type/JamCam"] and tfl.has_key is False
        tfl.set_key("  abcdef0123456789abcdef0123456789 ")
        assert tfl.urls == ["https://api.tfl.gov.uk/Place/Type/JamCam?app_key=abcdef0123456789abcdef0123456789"]
        assert tfl.has_key is True
        for bad in ("x&app_id=1", "short", "with space inside it", 12345678, None, ""):
            tfl.set_key(bad)
            assert tfl.urls == ["https://api.tfl.gov.uk/Place/Type/JamCam"] and tfl.has_key is False
    finally:
        tfl.set_key(None)


# -------------------------------------------------------------------- Iceland

ICELAND_SAMPLE = json.dumps([
    {"Maelist_nr": 9001, "Myndavel": "Prófheiði", "Vegheiti": "Hringvegur", "NrVegur": "1",
     "Skyring": "Prófheiði séð til vesturs",
     "Slod": "https://www.vegagerdin.is/vgdata/vefmyndavelar/profheidi_1.jpg",
     "PntX": 385465.0, "PntY": 392681.0, "Breidd": 64.018296, "Lengd": -21.342636},
    {"Maelist_nr": 9001, "Myndavel": "Prófheiði", "Vegheiti": "Hringvegur", "NrVegur": "1",   # same station
     "Skyring": None,
     "Slod": "https://www.vegagerdin.is/vgdata/vefmyndavelar/profheidi_2.jpg",
     "PntX": 385465.0, "PntY": 392681.0, "Breidd": 64.018296, "Lengd": -21.342636},
    {"Maelist_nr": 9002, "Myndavel": "Engin mynd", "Vegheiti": "Prófvegur", "NrVegur": "999",
     "Skyring": "Engin mynd", "Slod": None,
     "PntX": 1.0, "PntY": 1.0, "Breidd": 65.0, "Lengd": -20.0},
    {"Maelist_nr": 9003, "Myndavel": "Engin staða", "Vegheiti": "Prófvegur", "NrVegur": "999",
     "Skyring": "Engin staða", "Slod": "https://www.vegagerdin.is/vgdata/vefmyndavelar/enginstada_1.jpg",
     "PntX": 0.0, "PntY": 0.0, "Breidd": None, "Lengd": None},
    {"Maelist_nr": 9004, "Myndavel": "Annar þjónn", "Vegheiti": "Prófvegur", "NrVegur": "999",
     "Skyring": "Annar þjónn", "Slod": "https://cams.example.org/annar_1.jpg",
     "PntX": 1.0, "PntY": 1.0, "Breidd": 65.5, "Lengd": -19.0},
]).encode()


def test_iceland_makes_one_camera_per_view():
    iceland = source("is")
    cameras = iceland.read(ICELAND_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("is", "profheidi_1", "Prófheiði séð til vesturs", 64.018296, -21.342636,
               "https://www.vegagerdin.is/vgdata/vefmyndavelar/profheidi_1.jpg",
               refresh_s=300, extra="Hringvegur (1)"),
        camera("is", "profheidi_2", "Prófheiði", 64.018296, -21.342636,      # no line on the view: the place name
               "https://www.vegagerdin.is/vgdata/vefmyndavelar/profheidi_2.jpg",
               refresh_s=300, extra="Hringvegur (1)"),
    ]
    assert iceland.report == {"records": 5, "cameras": 2, "dropped": {"filtered on Slod": 2, "no position": 1}}
    assert "CC BY 4.0" in iceland.credit


# --------------------------------------------------------------------- Madrid


def madrid_mark(number, name, coordinates, picture=None):
    picture = picture or f"https://informo.madrid.es/cameras/Camara{number}.jpg?v=78763"
    return f"""
    <Placemark>
      <description>&lt;div align=center&gt;&lt;img src={picture}  width=300 height=220/&gt;&lt;br/&gt;{name}&lt;/div&gt;</description>
      <styleUrl>#m_ylw-pushpin</styleUrl>
      <ExtendedData>
        <Data name="Numero">
          <Value>{number}</Value>
        </Data>
        <Data name="Nombre">
          <Value>{name}</Value>
        </Data>
      </ExtendedData>
      <Point>
        <altitudeMode>relativeToGround</altitudeMode>
        <coordinates>{coordinates}</coordinates>
      </Point>
    </Placemark>"""


MADRID_SAMPLE = ("\ufeff" + """<kml xmlns="http://earth.google.com/kml/2.2">
  <Document>
    <NetworkLinkControl>
      <expires>onChange</expires>
    </NetworkLinkControl>
    <name>CCTV.kml</name>
    <drawOrder>4</drawOrder>
    <Style id="s_ylw-pushpin1">
      <IconStyle>
        <scale>1.3</scale>
        <Icon>
          <href>https://informo.madrid.es/informo/tmadrid/IMAGENES/ICO_CAM.gif</href>
        </Icon>
        <hotSpot x="0.2" y="0.2" xunits="fraction" yunits="fraction" />
        <ListStyle />
      </IconStyle>
    </Style>
    <StyleMap id="m_ylw-pushpin">
      <Pair>
        <key>normal</key>
        <styleUrl>#s_ylw-pushpin1</styleUrl>
      </Pair>
    </StyleMap>"""
    + madrid_mark("09901", "PLAZA DE PRUEBA (NORTE)", "-3.68894207537291,40.466063829633,10 ")
    + madrid_mark("09902", "CALLE INVENTADA - EJEMPLO", "-3.7000,40.4200,10 ")
    + madrid_mark("09903", "OTRO SERVIDOR", "-3.7100,40.4300,10 ",
                  picture="https://cams.example.org/cameras/Camara09903.jpg")
    + madrid_mark("09904", "SIN POSICION", "")
    + madrid_mark("09905", "LEJOS DE MADRID", "2.1700,41.3900,10 ")
    + """
  </Document>
</kml>""").encode("utf-8")


def test_madrid_finds_the_picture_inside_the_description():
    madrid = source("es-madrid")
    cameras = madrid.read(MADRID_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("es-madrid", "09901", "PLAZA DE PRUEBA (NORTE)", 40.466064, -3.688942,
               "https://informo.madrid.es/cameras/Camara09901.jpg", kind="city", refresh_s=300),
        camera("es-madrid", "09902", "CALLE INVENTADA - EJEMPLO", 40.42, -3.7,
               "https://informo.madrid.es/cameras/Camara09902.jpg", kind="city", refresh_s=300),
    ]
    assert madrid.report == {"records": 5, "cameras": 2, "dropped": {
        "no picture address": 1, "no position": 1, "outside the source's area": 1}}
    assert madrid.credit == "Ayuntamiento de Madrid" and madrid.licence == "CC BY 4.0"


# ----------------------------------------------------------------- Luxembourg

LUXEMBOURG_SAMPLE = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2" xmlns:kml="http://www.opengis.net/kml/2.2" xmlns:atom="http://www.w3.org/2005/Atom">
    <Document>
        <name>cita_cameras</name>
        <Style id="camera">
        </Style>
<Placemark id="camera_901">
                <name>A6 - Camera 901</name>
                <description><![CDATA[<iframe class="cam-frame" src="https://www.cita.lu/webcam/map/901" height="245" width="270" scrolling="no" ></iframe>]]>
                </description>
                <styleUrl>#camera</styleUrl>
                <Style>
                    <IconStyle>
                        <Icon>
				<href>https://www.cita.lu/images/kml/cams/cctv_185.png</href>
			</Icon>
                    </IconStyle>
                </Style>
                <Point>
                    <coordinates>5.921276000000001,49.63694099999999,0</coordinates>
                </Point>
            </Placemark>
            <!--<Placemark id="camera_902">
                <name>A3 - Camera 902</name>
                <Point>
                    <coordinates>6.1,49.5,0</coordinates>
                </Point>
            </Placemark>-->
            <Placemark id="camera_903">
                <name>A1 - Camera 903</name>
                <description><![CDATA[<iframe class="cam-frame" src="https://elsewhere.example.org/webcam/map/903" height="245" width="270" scrolling="no" ></iframe>]]>
                </description>
                <Point>
                    <coordinates>6.2,49.6,0</coordinates>
                </Point>
            </Placemark>
            <Placemark id="camera_904">
                <name>A13 - Camera 904</name>
                <description><![CDATA[<iframe class="cam-frame" src="https://www.cita.lu/webcam/map/904" height="245" width="270" scrolling="no" ></iframe>]]>
                </description>
                <Point>
                    <coordinates>6.3,49.5,0</coordinates>
                </Point>
            </Placemark>
    </Document>
</kml>""".encode("utf-8")


def test_luxembourg_is_a_link_to_citas_own_page():
    luxembourg = source("lu")
    cameras = luxembourg.read(LUXEMBOURG_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("lu", "901", "A6 - Camera 901", 49.636941, 5.921276,
               "https://www.cita.lu/webcam/map/901", mode="link"),
        camera("lu", "904", "A13 - Camera 904", 49.5, 6.3,
               "https://www.cita.lu/webcam/map/904", mode="link"),
    ]
    # The one inside a comment is not there at all; the one pointing elsewhere is dropped.
    assert luxembourg.report == {"records": 3, "cameras": 2, "dropped": {"no picture address": 1}}
    assert luxembourg.credit == "CITA / Administration des Ponts et Chaussées"


# ----------------------------------------------------------------------- Lyon


def lyon_feature(gid, name, long_name, code, lon, lat, **changes):
    properties = {
        "nom": name, "libellelong": long_name, "identifiant": 900 + gid, "numeromaintenance": code,
        "typecamera": "Web", "fournisseur": "CRITER", "observation": f"Direction : {name}",
        "url": f"https://download.data.grandlyon.com/files/rdata/pvo_patrimoine_voirie.pvocameracriter/{code}.JPG",
        "gid": gid, "last_update_fme": "2026-12-01T21:54:32.318+01:00", "last_update": "2026-12-01T21:54:02+01:00"}
    properties.update(changes)
    return {"type": "Feature", "id": f"pvo_patrimoine_voirie.pvocameracriter.{gid}",
            "geometry": {"type": "Point", "coordinates": [lon, lat]}, "geometry_name": "the_geom",
            "properties": properties, "bbox": [lon, lat, lon, lat]}


LYON_SAMPLE = json.dumps({
    "type": "FeatureCollection",
    "features": [
        lyon_feature(1, "A7 - Essai", "Tunnel sous Épreuve", "CWX9901", 4.80278803, 45.76352375),
        lyon_feature(2, "Porte d'Exemple", None, "CWX9902", 4.85, 45.74, observation=None),
        lyon_feature(3, "Sans image", "Quai Inventé", "CWX9903", 4.86, 45.75, url=None),
        lyon_feature(4, "Ailleurs", "Paris", "CWX9904", 2.35, 48.85),
    ],
    "totalFeatures": 4, "numberMatched": 4, "numberReturned": 4, "timeStamp": "2026-12-01T20:55:19.019Z",
    "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::4326"}},
    "bbox": [4.78129686, 45.72302422, 4.92956796, 45.78824635],
}).encode()


def test_lyon():
    lyon = source("fr-lyon")
    cameras = lyon.read(LYON_SAMPLE)
    folder = "https://download.data.grandlyon.com/files/rdata/pvo_patrimoine_voirie.pvocameracriter/"
    assert [one.to_dict() for one in cameras] == [
        camera("fr-lyon", "CWX9901", "Tunnel sous Épreuve: A7 - Essai", 45.763524, 4.802788,
               folder + "CWX9901.JPG", refresh_s=60, extra="Direction : A7 - Essai"),
        camera("fr-lyon", "CWX9902", "Porte d'Exemple", 45.74, 4.85, folder + "CWX9902.JPG", refresh_s=60),
    ]
    assert lyon.report == {"records": 4, "cameras": 2, "dropped": {
        "no picture address": 1, "outside the source's area": 1}}
    assert lyon.credit == "Métropole de Lyon"


# ------------------------------------------------------------- Basque Country


def basque_page(cameras, page=1, pages=1, items=None):
    return json.dumps({"totalItems": items if items is not None else len(cameras), "totalPages": pages,
                       "currentPage": page, "cameras": cameras}).encode()


BASQUE_ROWS = [
    # Bizkaia: UTM metres, "latitude" holding the northing; plain http on the old host.
    {"cameraId": "901", "sourceId": "2", "cameraName": "CCTV 900 - Nudo de Prueba",
     "urlImage": "http://www.bizkaimove.com/camaras/cam901.jpg",
     "latitude": "4794665.86", "longitude": "503178.8", "road": "BI-999", "kilometer": "008+500", "address": "Probaleku"},
    {"cameraId": "902", "sourceId": "2", "cameraName": "CCTV 901 - Rotonda Inventada",
     "urlImage": "http://www.bizkaimove.com/camaras/cam902.jpg?t=8760214",
     "latitude": "4797816.62", "longitude": "499855.46", "road": "BI-999", "kilometer": "013+500"},
    # Bizkaia, but no picture address at all.
    {"cameraId": "903", "sourceId": "2", "cameraName": "DOMO 999",
     "latitude": "4794032.11", "longitude": "502765.43", "road": "N - 999", "kilometer": "011+000", "address": "Probaleku"},
    # Other owners, whose pictures did not hold up live: left out.
    {"cameraId": "904", "sourceId": "5", "cameraName": "Asmatua/Proba",
     "urlImage": "https://www.bilbao.eus/camarastrafico/codec0904/snap_c1.jpg",
     "latitude": "43.25750273790335", "longitude": "-2.941314167775675", "address": "Asmatua/Proba"},
    {"cameraId": "905", "sourceId": "1", "cameraName": "Probaerri",
     "urlImage": "https://www.trafikoa.eus/static/files/tr/camaras/905.jpg",
     "latitude": "43.18725", "longitude": "-2.673754", "road": "A-8", "kilometer": "91.000"},
    {"cameraId": "906", "sourceId": "7", "cameraName": "Tunel Zaharra",
     "urlImage": "/imagenes/trafico/TunelZaharra/snap_c1.jpg", "latitude": "43.31", "longitude": "-1.98"},
    # Bizkaia's host, but a position that is nowhere near.
    {"cameraId": "907", "sourceId": "2", "cameraName": "Galduta",
     "urlImage": "http://www.bizkaimove.com/camaras/cam907.jpg", "latitude": "48.87984", "longitude": "-2.677959"},
    {"cameraId": "908", "sourceId": "2", "cameraName": "Zenbakirik gabe",
     "urlImage": "http://www.bizkaimove.com/camaras/cam908.jpg", "latitude": "", "longitude": "503178.8"},
    "not a record",
]


def test_basque_keeps_the_owner_whose_pictures_load_and_turns_metres_into_degrees():
    euskadi = source("es-basque")
    cameras = euskadi.read(basque_page(BASQUE_ROWS))
    assert [one.to_dict() for one in cameras] == [
        camera("es-basque", "2-901", "CCTV 900 - Nudo de Prueba", 43.304817, -2.960806,
               "https://www.bizkaimove.eus/camaras/cam901.jpg", refresh_s=300,
               extra="BI-999 km 008+500, Probaleku"),
        camera("es-basque", "2-902", "CCTV 901 - Rotonda Inventada", cameras[1].lat, cameras[1].lon,
               "https://www.bizkaimove.eus/camaras/cam902.jpg", refresh_s=300, extra="BI-999 km 013+500"),
    ]
    assert cameras[1].lat == pytest.approx(43.3332, abs=0.001)
    assert cameras[1].lon == pytest.approx(-3.0018, abs=0.001)
    assert euskadi.report == {"records": 9, "cameras": 2, "dropped": {
        "no picture address": 1, "picture host not in use": 3, "outside the source's area": 1,
        "no position": 1, "not a record": 1}}
    assert euskadi.page_hosts() == ("www.bizkaimove.eus",)


def test_basque_picture_addresses():
    assert basque._picture("http://www.bizkaimove.com/camaras/cam1.jpg") == "https://www.bizkaimove.eus/camaras/cam1.jpg"
    assert basque._picture("https://WWW.BIZKAIMOVE.EUS/camaras/cam1.jpg?t=1") == "https://www.bizkaimove.eus/camaras/cam1.jpg"
    for bad in ("https://www.bilbao.eus/x.jpg", "/imagenes/x.jpg", "ftp://www.bizkaimove.com/x.jpg",
                "http://user:secret@www.bizkaimove.com.example.org/x.jpg", "http://www.bizkaimove.com:8080/x.jpg",
                "http://[broken", "", None, 7):
        assert basque._picture(bad) is None


def _to_utm30(lat, lon):
    """Degrees to UTM zone 30 metres, by the textbook (Snyder) series: a
    different formula from the one under test, to check it against."""
    a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9996
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi, lam = math.radians(lat), math.radians(lon + 3.0)
    n = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    t, c, aa = math.tan(phi) ** 2, ep2 * math.cos(phi) ** 2, lam * math.cos(phi)
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    easting = 500000 + k0 * n * (aa + (1 - t + c) * aa ** 3 / 6
                                 + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * aa ** 5 / 120)
    northing = k0 * (m + n * math.tan(phi) * (aa ** 2 / 2 + (5 - t + 9 * c + 4 * c ** 2) * aa ** 4 / 24
                                              + (61 - 58 * t + t ** 2 + 600 * c - 330 * ep2) * aa ** 6 / 720))
    return easting, northing


@pytest.mark.parametrize("lat, lon", [(43.2630, -2.9350), (43.40, -3.40), (42.85, -2.67), (43.32, -1.80)])
def test_utm_conversion_agrees_with_the_textbook_formula(lat, lon):
    easting, northing = _to_utm30(lat, lon)
    back_lat, back_lon = basque.utm30_to_degrees(easting, northing)
    assert back_lat == pytest.approx(lat, abs=2e-6)          # about 20 cm
    assert back_lon == pytest.approx(lon, abs=2e-6)


def test_utm_on_the_middle_line_is_three_degrees_west():
    lat, lon = basque.utm30_to_degrees(500000.0, 4_790_000.0)
    assert lon == pytest.approx(-3.0, abs=1e-9) and 43.2 < lat < 43.3


def test_basque_positions_either_way_round_and_never_from_nonsense():
    assert basque._position({"latitude": "43.25", "longitude": "-2.94"}) == (43.25, -2.94)
    straight = basque._position({"latitude": "4794665.86", "longitude": "503178.8"})
    swapped = basque._position({"latitude": "503178.8", "longitude": "4794665.86"})
    assert straight == swapped and straight[0] == pytest.approx(43.3048, abs=0.001)
    for bad in ({"latitude": "1234567", "longitude": "503178.8"}, {"latitude": "4794665", "longitude": "12"},
                {"latitude": None, "longitude": "1"}, {"latitude": "x", "longitude": "y"}, {}):
        assert basque._position(bad) == (None, None)


async def test_basque_fetches_every_page_politely(monkeypatch):
    """Paging without the network: the download is replaced by three made-up pages."""
    euskadi = source("es-basque")
    asked = []
    pages = {
        1: basque_page(BASQUE_ROWS[:2], page=1, pages=3, items=5),
        2: basque_page(BASQUE_ROWS[2:4], page=2, pages=3, items=5),
        3: basque_page([dict(BASQUE_ROWS[0], cameraId="950")], page=3, pages=3, items=5),
    }

    async def fake_get_bytes(session, url, hosts, **limits):
        assert hosts == euskadi.hosts and url.startswith("https://api.euskadi.eus/traffic/v1.0/cameras?_page=")
        asked.append(int(url.rsplit("=", 1)[1]))
        return pages[asked[-1]]
    monkeypatch.setattr(basque, "get_bytes", fake_get_bytes)
    monkeypatch.setattr(euskadi, "pause", 0.0)
    cameras = await euskadi.fetch(None)
    assert asked == [1, 2, 3]
    assert [one.id for one in cameras] == ["c:es-basque:2-901", "c:es-basque:2-902", "c:es-basque:2-950"]
    assert euskadi.report == {"records": 5, "cameras": 3, "dropped": {
        "no picture address": 1, "picture host not in use": 1}}


async def test_basque_stops_at_an_empty_page_and_never_runs_away(monkeypatch):
    euskadi = source("es-basque")
    asked = []

    async def fake_get_bytes(session, url, hosts, **limits):
        asked.append(int(url.rsplit("=", 1)[1]))
        rows = [dict(BASQUE_ROWS[0], cameraId=str(asked[-1]))] if asked[-1] <= 2 else []
        return basque_page(rows, page=asked[-1], pages=100000)
    monkeypatch.setattr(basque, "get_bytes", fake_get_bytes)
    monkeypatch.setattr(euskadi, "pause", 0.0)
    assert len(await euskadi.fetch(None)) == 2
    assert asked == [1, 2, 3]

    asked.clear()

    async def endless(session, url, hosts, **limits):
        asked.append(int(url.rsplit("=", 1)[1]))
        return basque_page([dict(BASQUE_ROWS[0], cameraId=str(asked[-1]))], page=asked[-1], pages=100000)
    monkeypatch.setattr(basque, "get_bytes", endless)
    assert len(await euskadi.fetch(None)) == basque.MAX_PAGES
    assert asked == list(range(1, basque.MAX_PAGES + 1))


def test_basque_refuses_an_answer_that_is_not_a_list():
    euskadi = source("es-basque")
    for payload in (b"<html>down for maintenance</html>", b'{"totalPages": 3}', b'[1, 2]', b'{"cameras": "none"}'):
        with pytest.raises(SourceError):
            euskadi.read(payload)


# ------------------------------------------------------------------ Hong Kong


def hk_image(key, description, lat, lon, url=None, region="Kowloon", district="Test District"):
    url = url if url is not None else f"https://tdcctv.data.one.gov.hk/{key}.JPG"
    return f"""
	<image>
		<key>{key}</key>
		<region>{region}</region>
		<district>{district}</district>
		<description>{description}</description>
		<easting>833549</easting>
		<northing>812187</northing>
		<latitude>{lat}</latitude>
		<longitude>{lon}</longitude>
		<url>{url}</url>
	</image>"""


HONG_KONG_SAMPLE = ("""<?xml version="1.0" encoding="UTF-8"?>
<image-list>"""
    + hk_image("X901F", "Sample Praya Road near Test Market [X901F]", "22.24845", "114.1505",
               region="Hong Kong Island", district="Southern")
    + hk_image("X902F", "Invented Tunnel - Kowloon Side", "22.3100", "114.1800")
    + hk_image("X903F", "Elsewhere Road [X903F]", "22.3200", "114.1900", url="https://cams.example.org/X903F.JPG")
    + hk_image("X904F", "No Position Street [X904F]", "", "")
    + hk_image("X905F", "Swapped Avenue &amp; Lane [X905F]", "114.2000", "22.3300")
    + hk_image("X906F", "No Picture Road [X906F]", "22.3400", "114.2100", url="")
    + """
</image-list>""").encode("utf-8")


def test_hong_kong_reads_the_xml():
    hong_kong = source("hk")
    cameras = hong_kong.read(HONG_KONG_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("hk", "X901F", "Sample Praya Road near Test Market", 22.24845, 114.1505,
               "https://tdcctv.data.one.gov.hk/X901F.JPG", kind="city", refresh_s=120,
               extra="Southern, Hong Kong Island"),
        camera("hk", "X902F", "Invented Tunnel - Kowloon Side", 22.31, 114.18,
               "https://tdcctv.data.one.gov.hk/X902F.JPG", kind="city", refresh_s=120,
               extra="Test District, Kowloon"),
        camera("hk", "X905F", "Swapped Avenue & Lane", 22.33, 114.2,          # latitude and longitude put right
               "https://tdcctv.data.one.gov.hk/X905F.JPG", kind="city", refresh_s=120,
               extra="Test District, Kowloon"),
    ]
    assert hong_kong.report == {"records": 6, "cameras": 3, "dropped": {
        "no position": 1, "no picture address": 1, "same id twice, or a host not declared": 1}}
    assert "the Government, the Relevant Organisations and DATA.GOV.HK" in hong_kong.credit


def test_hong_kong_refuses_xml_with_entities():
    nasty = b"""<?xml version="1.0"?>
<!DOCTYPE image-list [<!ENTITY secret SYSTEM "file:///c:/windows/win.ini">]>
<image-list><image><key>X1</key><description>&secret;</description></image></image-list>"""
    with pytest.raises(SourceError):
        source("hk").read(nasty)


# ------------------------------------------------------------ New South Wales


def nsw_feature(uuid, title, lon, lat, direction, name, **changes):
    properties = {"region": "SYD_MET", "title": title,
                  "view": f"{title} looking somewhere towards the city.", "direction": direction,
                  "href": f"https://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/{name}.jpeg"}
    properties.update(changes)
    return {"type": "Feature", "id": uuid, "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": properties}


NSW_SAMPLE = json.dumps({
    "type": "FeatureCollection",
    "rights": {"copyright": "Transport for NSW",
               "licence": "https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras"},
    "features": [
        nsw_feature("00000000-aaaa-4000-8000-000000000001", "Sample Road (Testville)", 151.10533, -34.02977,
                    "W", "sample_road_testville"),
        nsw_feature("00000000-aaaa-4000-8000-000000000002", "Invented Drive (Mockton)", 151.161891, -33.933667,
                    "N-E", "invented_dr_mockton"),
        nsw_feature("00000000-aaaa-4000-8000-000000000003", "Made Up Highway (Closed Pass)", 150.2315, -33.582099,
                    "E", "x", href="https://data.livetraffic.com/cameras/closedpass_12.jpg"),
        nsw_feature("00000000-aaaa-4000-8000-000000000004", "Elsewhere Street", 151.2, -33.9,
                    "S", "x", href="https://cams.example.org/elsewhere.jpeg"),
        nsw_feature("00000000-aaaa-4000-8000-000000000005", "Plain Http Road", 151.2, -33.8,
                    "S", "x", href="http://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/plain.jpeg"),
        {"type": "Feature", "id": "00000000-aaaa-4000-8000-000000000006", "geometry": None,
         "properties": {"region": "SYD_MET", "title": "Nowhere", "view": "", "direction": "N",
                        "href": "https://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/nowhere.jpeg"}},
    ],
}).encode()


def test_new_south_wales_roads():
    nsw = source("au-nsw")
    cameras = nsw.read(NSW_SAMPLE)
    folder = "https://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/"
    assert [one.to_dict() for one in cameras] == [
        camera("au-nsw", "00000000-aaaa-4000-8000-000000000001", "Sample Road (Testville)", -34.02977, 151.10533,
               folder + "sample_road_testville.jpeg", refresh_s=60, direction="W", bearing=270.0,
               extra="Sample Road (Testville) looking somewhere towards the city."),
        camera("au-nsw", "00000000-aaaa-4000-8000-000000000002", "Invented Drive (Mockton)", -33.933667, 151.161891,
               folder + "invented_dr_mockton.jpeg", refresh_s=60, direction="N-E", bearing=45.0,
               extra="Invented Drive (Mockton) looking somewhere towards the city."),
        camera("au-nsw", "00000000-aaaa-4000-8000-000000000003", "Made Up Highway (Closed Pass)", -33.582099, 150.2315,
               "https://data.livetraffic.com/cameras/closedpass_12.jpg", refresh_s=60, direction="E", bearing=90.0,
               extra="Made Up Highway (Closed Pass) looking somewhere towards the city."),
    ]
    assert nsw.report == {"records": 6, "cameras": 3, "dropped": {
        "filtered on properties.href": 1, "no position": 1, "same id twice, or a host not declared": 1}}
    assert nsw.credit == "Transport for NSW"


NSW_MARITIME_SAMPLE = json.dumps({
    "type": "FeatureCollection", "name": "Maritime_Web_Camera",
    "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [149.9186463814, -36.8885642128]},
         "properties": {"LOCATION": "Sampleula",
                        "LINK": "https://roads-waterways.transport.nsw.gov.au/maritime/using-waterways/conditions/web-cameras/sampleula.html",
                        "WEB_CAMERA_ID": 91,
                        "LIVE_FEED": "https://widget.coastalcoms.com/video/00000000-8000-4d4e-9e87-5de98f2a15e0"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [150.0732056724, -36.4260499344]},
         "properties": {"LOCATION": "Testagui", "LINK": None, "WEB_CAMERA_ID": 92,
                        "LIVE_FEED": "https://widget.coastalcoms.com/video/11111111-b8f6-466d-be38-a561260a45cb"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [151.3, -33.8]},
         "properties": {"LOCATION": "Somebody Else", "LINK": None, "WEB_CAMERA_ID": 93,
                        "LIVE_FEED": "https://player.example.org/video/22222222-b8f6-466d-be38-a561260a45cb"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [151.4, -33.7]},
         "properties": {"LOCATION": "No Feed", "LINK": None, "WEB_CAMERA_ID": 94, "LIVE_FEED": None}},
    ],
}).encode()


def test_new_south_wales_harbours_are_port_links():
    maritime = source("au-nsw-maritime")
    cameras = maritime.read(NSW_MARITIME_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("au-nsw-maritime", "91", "Sampleula", -36.888564, 149.918646,
               "https://widget.coastalcoms.com/video/00000000-8000-4d4e-9e87-5de98f2a15e0", kind="port", mode="link",
               page="https://roads-waterways.transport.nsw.gov.au/maritime/using-waterways/conditions/web-cameras/sampleula.html"),
        camera("au-nsw-maritime", "92", "Testagui", -36.42605, 150.073206,
               "https://widget.coastalcoms.com/video/11111111-b8f6-466d-be38-a561260a45cb", kind="port", mode="link"),
    ]
    assert maritime.report == {"records": 4, "cameras": 2, "dropped": {"filtered on properties.LIVE_FEED": 2}}


# ----------------------------------------------------------------- Queensland


def qld_feature(camera_number, description, lon, lat, direction, picture, **changes):
    properties = {"id": camera_number, "url": f"https://api.qldtraffic.qld.gov.au/v1/webcams/{camera_number}",
                  "description": description, "direction": direction, "district": "Metropolitan",
                  "locality": "Testfield", "postcode": "4999",
                  "image_url": f"https://cameras.qldtraffic.qld.gov.au/Metropolitan/{picture}.jpg",
                  "image_sourced_from": None, "isCustom": False, "extra_info": None}
    properties.update(changes)
    return {"type": "Feature",
            "geometry": {"type": "Point", "crs": {"type": "name", "properties": {"name": "EPSG:7844"}},
                         "coordinates": [lon, lat]},
            "properties": properties}


QUEENSLAND_SAMPLE = json.dumps({
    "type": "FeatureCollection", "published": "2026-12-01T15:08:28.4396633+10:00",
    "rights": {"owner": "As per the respective provided_by details contained in the feed.",
               "disclaimer": "The State of Queensland makes no statements...",
               "copyright": "Copyright in material within this feed is owned by the State of Queensland..."},
    "features": [
        qld_feature(901, "Testfield - Sample Motorway & Invented Rd - North", 153.0086975, -27.5551796,
                    "NorthEast", "Testfield_Sample_Mwy_nth"),
        qld_feature(902, "Mockville - Made Up Hwy - South", 146.8, -19.26, "South", "Mockville_sth",
                    district="Northern", locality="Mockville"),
        qld_feature(903, "Council Camera", 153.02, -27.47, "West", "x",
                    image_sourced_from="Some Regional Council"),
        qld_feature(904, "No Picture", 153.03, -27.48, "East", "x", image_url=None),
        qld_feature(905, "Melbourne By Mistake", 144.96, -37.81, "East", "Melbourne"),
    ],
}).encode()


def test_queensland():
    queensland = source("au-qld")
    cameras = queensland.read(QUEENSLAND_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("au-qld", "901", "Testfield - Sample Motorway & Invented Rd - North", -27.55518, 153.008698,
               "https://cameras.qldtraffic.qld.gov.au/Metropolitan/Testfield_Sample_Mwy_nth.jpg",
               refresh_s=60, direction="NorthEast", bearing=45.0, extra="Testfield, Metropolitan"),
        camera("au-qld", "902", "Mockville - Made Up Hwy - South", -19.26, 146.8,
               "https://cameras.qldtraffic.qld.gov.au/Metropolitan/Mockville_sth.jpg",
               refresh_s=60, direction="South", bearing=180.0, extra="Mockville, Northern"),
    ]
    assert queensland.report == {"records": 5, "cameras": 2, "dropped": {
        "filtered on properties.image_sourced_from": 1, "no picture address": 1, "outside the source's area": 1}}
    assert queensland.credit == "State of Queensland (Department of Transport and Main Roads)"


# ------------------------------------------------------------------ Spain DGT


def dgt_device(device_id, road, km, province, lat, lon, destination=None, kind="camera", url=None):
    url = url if url is not None else f"https://etraffic.dgt.es/camarasEtraffic/{device_id}.jpg"
    towards = f"\n                    <loc:roadDestination>{destination}</loc:roadDestination>" if destination else ""
    return f"""
    <ns2:device xsi:type="fse:ExtendedDevice" id="{device_id}" version="2">
        <ns2:typeOfDevice>{kind}</ns2:typeOfDevice>
        <ns2:lastUpdateOfDeviceInformation>2025-10-28T14:19:42.000+01:00</ns2:lastUpdateOfDeviceInformation>
        <ns2:pointLocation>
            <loc:supplementaryPositionalDescription>
                <loc:roadInformation>{towards}
                    <loc:roadName>{road}</loc:roadName>
                </loc:roadInformation>
            </loc:supplementaryPositionalDescription>
            <loc:tpegPointLocation xsi:type="loc:TpegSimplePoint">
                <loc:tpegDirection>unknown</loc:tpegDirection>
                <loc:tpegSimplePointLocationType>nonLinkedPoint</loc:tpegSimplePointLocationType>
                <loc:point xsi:type="loc:TpegNonJunctionPoint">
                    <loc:pointCoordinates>
                        <loc:latitude>{lat}</loc:latitude>
                        <loc:longitude>{lon}</loc:longitude>
                    </loc:pointCoordinates>
                    <loc:_tpegNonJunctionPointExtension>
                        <loc:extendedTpegNonJunctionPoint>
                            <lse:kilometerPoint>{km}</lse:kilometerPoint>
                            <lse:province>{province}</lse:province>
                        </loc:extendedTpegNonJunctionPoint>
                    </loc:_tpegNonJunctionPointExtension>
                </loc:point>
                <loc:_tpegSimplePointExtension>
                    <loc:extendedTpegSimplePoint>
                        <lse:tpegDirectionRoad>negative</lse:tpegDirectionRoad>
                    </loc:extendedTpegSimplePoint>
                </loc:_tpegSimplePointExtension>
            </loc:tpegPointLocation>
        </ns2:pointLocation>
        <fse:deviceUrl>{url}</fse:deviceUrl>
    </ns2:device>"""


DGT_SAMPLE = ("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<d2:payload xsi:type="ns2:DevicePublication" lang="es" modelBaseVersion="3" profileName="ProfileDGT" profileVersion="1.0" xsi:schemaLocation="http://levelC/schema/3/d2Payload https://nap.dgt.es/datex2/v3/dgt/DevicePublication/xsd/3.7_1.0/LevelC_3_D2Payload.xsd" xmlns:com="http://levelC/schema/3/common" xmlns:loc="http://levelC/schema/3/locationReferencing" xmlns:cse="http://levelC/schema/3/commonSpanishExtension" xmlns:fse="http://levelC/schema/3/faultAndStatusSpanishExtension" xmlns:ns2="http://levelC/schema/3/faultAndStatus" xmlns:d2="http://levelC/schema/3/d2Payload" xmlns:ns3="http://levelC/schema/3/locationExtension" xmlns:lse="http://levelC/schema/3/locationReferencingSpanishExtension" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <com:feedDescription>
        <com:values>
            <com:value>Publicación del estado y funcionamiento de los dispositivos ITS conforme a DATEX II.</com:value>
        </com:values>
    </com:feedDescription>
    <com:publicationTime>2026-12-01T21:00:01.605+01:00</com:publicationTime>
    <com:publicationCreator>
        <com:country>es</com:country>
        <com:nationalIdentifier>DGT</com:nationalIdentifier>
    </com:publicationCreator>
    <ns2:headerInformation>
        <com:informationStatus>real</com:informationStatus>
    </ns2:headerInformation>"""
    + dgt_device("990001", "A-99", "25.3", "PRUEBA", "42.2624", "-3.9403", destination="CIUDAD INVENTADA")
    + dgt_device("990002", "N-999", "7.0", "EJEMPLO", "28.4600", "-16.2500")           # the Canaries, no destination
    + dgt_device("990003", "A-99", "30.0", "PRUEBA", "42.3000", "-3.9000", kind="vms")  # not a camera
    + dgt_device("990004", "A-99", "31.0", "PRUEBA", "42.3100", "-3.9100",
                 url="https://cams.example.org/camarasEtraffic/990004.jpg")
    + dgt_device("990005", "A-99", "32.0", "PRUEBA", "", "")
    + dgt_device("990006", "A-99", "33.0", "PRUEBA", "52.5200", "13.4000")              # Berlin
    + """
</d2:payload>""").encode("utf-8")


def test_spain_dgt_reads_datex():
    dgt = source("es-dgt")
    cameras = dgt.read(DGT_SAMPLE)
    assert [one.to_dict() for one in cameras] == [
        camera("es-dgt", "990001", "A-99 km 25.3 (PRUEBA)", 42.2624, -3.9403,
               "https://etraffic.dgt.es/camarasEtraffic/990001.jpg", refresh_s=300, direction="CIUDAD INVENTADA"),
        camera("es-dgt", "990002", "N-999 km 7.0 (EJEMPLO)", 28.46, -16.25,
               "https://etraffic.dgt.es/camarasEtraffic/990002.jpg", refresh_s=300),
    ]
    assert dgt.report == {"records": 6, "cameras": 2, "dropped": {
        "filtered on typeOfDevice": 1, "filtered on deviceUrl": 1, "no position": 1,
        "outside the source's area": 1}}


async def test_spain_dgt_is_off_until_switched_on(tmp_path):
    """Through the store: an opt-in source contacts nothing and shows nothing by default."""
    dgt, lyon = source("es-dgt"), source("fr-lyon")
    asked = []

    def stand_in(one, sample):
        async def fetch(session):
            asked.append(one.id)
            return one.read(sample)
        return fetch
    dgt.fetch, lyon.fetch = stand_in(dgt, DGT_SAMPLE), stand_in(lyon, LYON_SAMPLE)

    store = CameraStore(tmp_path / "off", [dgt, lyon])
    await store.start()
    await store.first_round()
    try:
        assert asked == ["fr-lyon"]
        assert store.get("c:es-dgt:990001") is None
        assert store.describe("c:fr-lyon:CWX9901")["credit"] == "Métropole de Lyon"
        states = {entry["id"]: entry for entry in store.status()}
        assert states["es-dgt"]["enabled"] is False and states["es-dgt"]["default_on"] is False
    finally:
        await store.stop()

    asked.clear()
    store = CameraStore(tmp_path / "on", [dgt, lyon], switched_on=["es-dgt"])
    await store.start()
    await store.first_round()
    try:
        assert sorted(asked) == ["es-dgt", "fr-lyon"]
        described = store.describe("c:es-dgt:990001")
        assert described["url"] == "https://etraffic.dgt.es/camarasEtraffic/990001.jpg"
        assert described["credit"] == "DGT (Dirección General de Tráfico)"
        assert [found.id for found in store.query((-17.0, 28.0, -16.0, 29.0))] == ["c:es-dgt:990002"]
    finally:
        await store.stop()
