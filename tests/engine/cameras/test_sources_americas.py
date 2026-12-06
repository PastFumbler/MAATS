"""The camera sources of the Americas (engine/cameras/sources/: alertcalifornia,
iowa_dot, drivebc, austin, toronto, calgary, vancouver, usgs_ashcam,
aviationwx, noaa_buoys, iowa_mesonet, great_lakes).

Every sample is hand-made in the exact shape of the real answer (checked live
on 1 December 2026), with invented cameras. Nothing here touches the network.
"""

import json
import time
from datetime import datetime, timezone

import pytest

from engine.cameras import CameraStore, all_sources
from engine.cameras.sources.great_lakes import STATIONS

NOW = time.time()
FRESH = int(NOW) - 120                    # a picture two minutes old
OLD = int(NOW) - 400 * 86400              # a picture from over a year ago

OURS = ("us-alertca", "us-iowa", "ca-bc", "us-austin", "ca-toronto", "ca-calgary", "ca-vancouver",
        "us-ashcam", "us-aviationwx", "us-buoys", "us-iem", "us-glerl")


def source(source_id):
    return next(s for s in all_sources(strict=True) if s.id == source_id)


def as_bytes(value) -> bytes:
    return json.dumps(value).encode()


def by_id(cameras) -> dict:
    return {camera.id: camera for camera in cameras}


# ------------------------------------------------------------ all of them


@pytest.mark.parametrize("source_id", OURS)
def test_every_source_says_who_it_is_and_is_polite(source_id):
    s = source(source_id)
    assert s.default_on is True
    assert s.credit and s.label and s.licence and s.link.startswith("https://")
    assert s.list_max_age >= 24 * 3600                       # a list is fetched once a day at most
    assert all(host == host.lower() and "/" not in host and "*" not in host for host in s.hosts)
    assert set(s.page_hosts()) <= set(s.hosts)               # pictures only from declared hosts
    for url in getattr(s, "urls", []):
        assert url.startswith("https://") and "key" not in url.lower() and "token" not in url.lower()


def test_the_credit_lines_are_the_required_wording():
    credit = {s.id: s.credit for s in all_sources(strict=True)}
    assert credit["us-alertca"] == "ALERTCalifornia | UC San Diego"
    assert credit["us-iowa"] == "Iowa DOT"
    assert credit["ca-bc"] == "Contains information licensed under the Open Government Licence – British Columbia"
    assert credit["us-austin"] == "City of Austin"
    assert credit["ca-toronto"] == "Contains information licensed under the Open Government Licence – Toronto."
    assert credit["ca-calgary"] == \
        "Contains information licensed under the Open Government Licence – City of Calgary."
    assert credit["ca-vancouver"] == "Contains information licensed under the Open Government Licence – Vancouver"
    assert "U.S. Geological Survey" in credit["us-ashcam"] and "FAA" in credit["us-ashcam"]
    assert credit["us-aviationwx"] == "Weather data from AviationWX.org"
    assert credit["us-buoys"] == "NOAA National Data Buoy Center"
    assert credit["us-iem"] == "Iowa Environmental Mesonet of Iowa State University"
    assert credit["us-glerl"] == "NOAA GLERL"


# -------------------------------------------------------- ALERTCalifornia


def alert_feature(camera_id, name, lon, lat, last_frame):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat, 534]},
            "properties": {"id": camera_id, "name": name, "stream_ids": ["axis-" + camera_id],
                           "fov": 15.66, "az_current": 197.54, "tilt_current": 0.85, "zoom_current": 2001,
                           "ptz_updated_ts": last_frame, "state": "CA", "county": "nowhere", "isp": "sio",
                           "sponsor": "alertcalifornia", "region": "LAC", "last_frame_ts": last_frame}}


def test_alertcalifornia():
    s = source("us-alertca")
    cameras = s.read(as_bytes({"type": "FeatureCollection", "features": [
        alert_feature("testpeak-cam01", "Test Peak 1", -118.62, 34.12, FRESH),
        alert_feature("deadridge-cam02", "Dead Ridge 2", -119.0, 35.0, OLD),          # no frame for a year
        alert_feature("faraway-cam01", "Far Away 1", 10.0, 50.0, FRESH),              # not in the western USA
        {"type": "Feature", "geometry": None,                                         # no position
         "properties": {"id": "lost-cam01", "name": "Lost 1", "last_frame_ts": FRESH}},
    ]}))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:us-alertca:testpeak-cam01", "source": "us-alertca", "name": "Test Peak 1",
         "lat": 34.12, "lon": -118.62, "kind": "other", "mode": "image",
         "url": "https://cameras.alertcalifornia.org/public-camera-data/testpeak-cam01/latest-frame.jpg",
         "refresh_s": 60, "direction": None, "bearing": None, "extra": None, "page": None, "still": None}]
    assert s.report == {"records": 4, "cameras": 1, "dropped": {
        "filtered on properties.last_frame_ts": 1, "outside the source's area": 1, "no position": 1}}
    assert s.licence.startswith("CC BY-NC-ND 4.0")


# --------------------------------------------------------------- Iowa DOT


def iowa_feature(fid, desc, image_name, image, video, lon=-93.6, lat=41.6):
    return {"type": "Feature", "id": fid, "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"device_id": 59660000 + fid, "Desc_": desc, "UpdateDate": 20261201, "UpdateTime": 64258,
                           "UTCoffset": -600, "Route": "I-80", "ImageName": image_name, "ImageURL": image,
                           "VideoURL": video, "ORG": "IADOT", "latitude": lat, "longitude": lon,
                           "Type": "Iowa DOT", "FID": fid, "RECORDED": "E", "FUNCTION": "General"}}


IOWA = as_bytes({"type": "FeatureCollection", "crs": {"type": "name", "properties": {"name": "EPSG:4326"}}, "features": [
    iowa_feature(1, "Rest Area: I-80 EB MM 999 near Testville", "RA80EB999 - Center",
                 "https://atmsqf.iowadot.gov/snapshots/Public/RestAreas/RA80EB999-01-CENTER.jpg", None),
    iowa_feature(2, "I-80 @ Test Rd", "99tv001hd",                                    # with live video
                 "https://atmsqf.iowadot.gov/SNAPSHOTS/PUBLIC/Metro/99tv001hd.jpeg",
                 "https://video3.iowadot.gov:8888/testcity/99tv001lb/playlist.m3u8"),
    iowa_feature(3, "I-35 @ Stray Video", "99tv002hd",                                # video on a host we do not know
                 "https://atmsqf.iowadot.gov/SNAPSHOTS/PUBLIC/Metro/99tv002hd.jpeg",
                 "https://video.elsewhere.example:8888/x/playlist.m3u8"),
    iowa_feature(4, "I-35 @ Plain Video", "99tv003hd",                                # video without https
                 "https://atmsqf.iowadot.gov/SNAPSHOTS/PUBLIC/Metro/99tv003hd.jpeg",
                 "http://video2.iowadot.gov:8888/x/99tv003lb/playlist.m3u8"),
    iowa_feature(5, "Picture elsewhere", "odd", "https://pictures.elsewhere.example/odd.jpg", None),
    iowa_feature(6, "No picture", "none", None, None),
    iowa_feature(7, "Not in Iowa", "far", "https://atmsqf.iowadot.gov/snapshots/Public/Rural/far.jpg", None,
                 lon=-120.0, lat=10.0),
]})


def test_iowa_gives_stills_and_live_video():
    s = source("us-iowa")
    cameras = by_id(s.read(IOWA))
    assert sorted(cameras) == ["c:us-iowa:99tv001hd", "c:us-iowa:99tv002hd", "c:us-iowa:99tv003hd",
                               "c:us-iowa:RA80EB999-01-CENTER"]
    still = cameras["c:us-iowa:RA80EB999-01-CENTER"]
    assert still.to_dict() == {
        "id": "c:us-iowa:RA80EB999-01-CENTER", "source": "us-iowa",
        "name": "Rest Area: I-80 EB MM 999 near Testville", "lat": 41.6, "lon": -93.6, "kind": "road",
        "mode": "image", "url": "https://atmsqf.iowadot.gov/snapshots/Public/RestAreas/RA80EB999-01-CENTER.jpg",
        "refresh_s": 300, "direction": None, "bearing": None, "extra": "RA80EB999 - Center", "page": None, "still": None}
    video = cameras["c:us-iowa:99tv001hd"]
    assert video.mode == "hls" and video.refresh_s is None
    assert video.url == "https://video3.iowadot.gov:8888/testcity/99tv001lb/playlist.m3u8"
    assert video.still == "https://atmsqf.iowadot.gov/SNAPSHOTS/PUBLIC/Metro/99tv001hd.jpeg"  # to fall back on
    assert video.page is None
    # A playlist on an unknown host, or without https, is not used: the still is shown instead.
    assert cameras["c:us-iowa:99tv002hd"].mode == "image" and cameras["c:us-iowa:99tv003hd"].mode == "image"
    assert s.report == {"records": 7, "cameras": 4, "dropped": {
        "no id": 1, "outside the source's area": 1, "same id twice, or a host not declared": 1}}


def test_iowa_asks_for_the_list_in_pages_and_names_the_video_port():
    s = source("us-iowa")
    addresses = [address for address, _size in s._addresses(s.urls[0])][:2]
    assert addresses[0].endswith("resultRecordCount=1000&resultOffset=0")
    assert addresses[1].endswith("resultRecordCount=1000&resultOffset=1000")
    assert "orderByFields=FID" in addresses[0]
    assert s.paging["page_size"] == 1000
    assert s.policy() == {
        "img": ["https://atmsqf.iowadot.gov"], "frame": [],
        "media": ["https://video2.iowadot.gov:8888", "https://video3.iowadot.gov:8888",
                  "https://video4.iowadot.gov:8888"]}
    assert s.list_hosts == ("services.arcgis.com",)
    assert "services.arcgis.com" not in s.page_hosts()


# ---------------------------------------------------------------- DriveBC

BC = ("﻿" + "\r\n".join([
    '"id","cam_group","camName","links_camDetailsPage","links_imageURL","highway_number","caption","credit",'
    '"region_name","orientation","latitude","longitude","elevation"',
    '"9001","9001","Test Bypass - SE","https://www.drivebc.ca/cameras/9001","https://www.drivebc.ca/images/9001.jpg",'
    '"7","Highway 7 near Test Road, looking southeast.","","Lower Mainland","SE","49.211874","-122.602518","15"',
    '"9002","9002","Test Ferry","https://www.drivebc.ca/cameras/9002","https://www.drivebc.ca/images/9002.jpg",'
    '"23","Highway 23 at the ferry landing, looking north.","<a href=""https://www2.gov.bc.ca/x"" target=""_blank"">'
    'Ferry information</a>. Camera provided by Test Highway Services.<br>","Kootenay","N","50.6","-117.9","440"',
    '"9003","9003","No Position","https://www.drivebc.ca/cameras/9003","https://www.drivebc.ca/images/9003.jpg",'
    '"1","","","Interior","W","","","0"',
    '"9004","9004","Elsewhere","https://www.drivebc.ca/cameras/9004","https://other.example/9004.jpg",'
    '"1","","","Interior","W","50.1","-120.1","0"',
    '"9005","9005","Swapped","https://www.drivebc.ca/cameras/9005","https://www.drivebc.ca/images/9005.jpg",'
    '"1","","","Interior","E","-121.5","51.5","0"',
]) + "\r\n").encode("utf-8")


def test_drivebc():
    s = source("ca-bc")
    cameras = by_id(s.read(BC))
    assert sorted(cameras) == ["c:ca-bc:9001", "c:ca-bc:9002", "c:ca-bc:9005"]
    assert cameras["c:ca-bc:9001"].to_dict() == {
        "id": "c:ca-bc:9001", "source": "ca-bc", "name": "Test Bypass - SE", "lat": 49.211874, "lon": -122.602518,
        "kind": "road", "mode": "image", "url": "https://www.drivebc.ca/images/9001.jpg", "refresh_s": 900,
        "direction": "SE", "bearing": None, "extra": "Highway 7 near Test Road, looking southeast.",
        "page": "https://www.drivebc.ca/cameras/9001", "still": None}
    # The note column is shown after the caption, without its HTML.
    assert cameras["c:ca-bc:9002"].extra == ("Highway 23 at the ferry landing, looking north. "
                                             "Ferry information . Camera provided by Test Highway Services.")
    # Latitude and longitude the wrong way round are put right.
    assert (cameras["c:ca-bc:9005"].lat, cameras["c:ca-bc:9005"].lon) == (51.5, -121.5)
    assert s.report == {"records": 5, "cameras": 3, "dropped": {
        "no position": 1, "same id twice, or a host not declared": 1}}
    assert s.list_max_age == 7 * 24 * 3600


# ----------------------------------------------------------------- Austin


def test_austin_keeps_only_cameras_switched_on():
    s = source("us-austin")

    def row(camera_id, status, coordinates=(-97.7776, 30.1927)):
        return {"camera_id": camera_id, "location_name": " TEST DR / SAMPLE RD", "camera_status": status,
                "camera_mfg": "Advidia", "location_type": "ROADWAY", "id": "5d6938a54a139500124c0000",
                "screenshot_address": f"https://cctv.austinmobility.io/image/{camera_id}.jpg",
                "location": {"type": "Point", "coordinates": list(coordinates)},
                ":@computed_region_8spj_utxs": "2"}
    no_place = row("9005", "TURNED_ON")
    del no_place["location"]
    cameras = s.read(as_bytes([row("9001", "TURNED_ON"), row("9002", "DESIRED"), row("9003", "REMOVED"),
                               row("9004", "VOID"), no_place, row("9006", "TURNED_ON", (2.35, 48.85))]))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:us-austin:9001", "source": "us-austin", "name": "TEST DR / SAMPLE RD", "lat": 30.1927,
         "lon": -97.7776, "kind": "city", "mode": "image", "url": "https://cctv.austinmobility.io/image/9001.jpg",
         "refresh_s": 300, "direction": None, "bearing": None, "extra": None, "page": None, "still": None}]
    assert s.report == {"records": 6, "cameras": 1, "dropped": {
        "filtered on camera_status": 3, "no position": 1, "outside the source's area": 1}}


# ---------------------------------------------------------------- Toronto


def test_toronto_reads_the_one_point_of_a_multipoint():
    s = source("ca-toronto")

    def feature(rec, main, cross, geometry):
        base = "opendata.toronto.ca/transportation/tmc/rescucameraimages"
        return {"type": "Feature", "geometry": geometry,
                "properties": {"_id": rec - 9000, "REC_ID": rec, "IMAGEURL": f"https://{base}/CameraImages/loc{rec}.jpg",
                               "REFURL1": f"http://{base}/ComparisonImages/loc{rec}n.jpg", "DIRECTION1": "North",
                               "MAINROAD": main, "CROSSROAD": cross, "OBJECTID": str(rec - 9000)}}
    cameras = s.read(as_bytes({"type": "FeatureCollection", "features": [
        feature(9001, "TEST ST", "SAMPLE BLVD / EXAMPLE WAY",
                {"type": "MultiPoint", "coordinates": [[-79.3813860009273, 43.6431200069527]]}),
        feature(9002, "LONE RD", None, {"type": "MultiPoint", "coordinates": [[-79.4, 43.7]]}),
        feature(9003, "EMPTY ST", "X", {"type": "MultiPoint", "coordinates": []}),
        feature(9004, "NONE ST", "X", None),
    ]}))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:ca-toronto:9001", "source": "ca-toronto", "name": "TEST ST / SAMPLE BLVD / EXAMPLE WAY",
         "lat": 43.64312, "lon": -79.381386, "kind": "city", "mode": "image",
         "url": "https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/loc9001.jpg",
         "refresh_s": 300, "direction": None, "bearing": None, "extra": None, "page": None, "still": None},
        {"id": "c:ca-toronto:9002", "source": "ca-toronto", "name": "LONE RD", "lat": 43.7, "lon": -79.4,
         "kind": "city", "mode": "image",
         "url": "https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/loc9002.jpg",
         "refresh_s": 300, "direction": None, "bearing": None, "extra": None, "page": None, "still": None}]
    assert s.report == {"records": 4, "cameras": 2, "dropped": {"no position": 2}}


# ---------------------------------------------------------------- Calgary


def test_calgary_takes_the_id_from_the_picture_name():
    s = source("ca-calgary")

    def row(url, place, coordinates=(-114.0715855, 50.993989)):
        return {"camera_url": {"url": url, "description": "Camera 1"}, "quadrant": "SW/SE",
                "camera_location": place, "point": {"type": "Point", "coordinates": list(coordinates)},
                ":@computed_region_4a3i_ccfj": "1"}
    cameras = s.read(as_bytes([
        row("https://trafficcam.calgary.ca/loc900.jpg", "Test Trail / Sample Trail S"),
        row("https://trafficcam.calgary.ca/other.jpg", "No number in the name"),
        row("https://elsewhere.example/loc901.jpg", "Picture on another host"),
        {"quadrant": "NE", "camera_location": "No picture", "point": {"type": "Point", "coordinates": [-114.0, 51.0]}},
    ]))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:ca-calgary:900", "source": "ca-calgary", "name": "Test Trail / Sample Trail S", "lat": 50.993989,
         "lon": -114.071585, "kind": "city", "mode": "image", "url": "https://trafficcam.calgary.ca/loc900.jpg",
         "refresh_s": 120, "direction": None, "bearing": None, "extra": "Camera 1", "page": None, "still": None}]
    assert s.report == {"records": 4, "cameras": 1, "dropped": {
        "no id": 2, "same id twice, or a host not declared": 1}}


# -------------------------------------------------------------- Vancouver


def test_vancouver_is_markers_with_a_link_only():
    s = source("ca-vancouver")

    def row(mapid, name, url, lon=-123.0337, lat=49.2581):
        return {"geom": {"type": "Feature", "geometry": {"coordinates": [lon, lat], "type": "Point"}, "properties": {}},
                "mapid": mapid, "name": name, "url": url, "geo_local_area": "Testwood",
                "geo_point_2d": {"lon": lon, "lat": lat}}
    cameras = s.read(as_bytes({"total_count": 4, "results": [
        row("TCM901", "Test St and Sample Hwy", "https://trafficcams.vancouver.ca/test4.htm"),
        row("TCM902", "Somebody else's page", "https://elsewhere.example/cam.htm"),
        row("TCM903", "Plain http", "http://trafficcams.vancouver.ca/plain.htm"),
        row("TCM904", "Not in Vancouver", "https://trafficcams.vancouver.ca/far.htm", lon=-79.4, lat=43.7),
    ]}))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:ca-vancouver:TCM901", "source": "ca-vancouver", "name": "Test St and Sample Hwy", "lat": 49.2581,
         "lon": -123.0337, "kind": "city", "mode": "link", "url": "https://trafficcams.vancouver.ca/test4.htm",
         "refresh_s": None, "direction": None, "bearing": None, "extra": "Testwood", "page": None, "still": None}]
    assert s.report == {"records": 4, "cameras": 1, "dropped": {
        "filtered on url": 2, "outside the source's area": 1}}
    # MAATS reads the list only: the city's camera pages are never contacted, nothing is shown in the window.
    assert s.hosts == ("opendata.vancouver.ca",) and s.page_hosts() == ()
    pages = [address for address, _size in s._addresses(s.urls[0])][:3]
    assert [page.rsplit("&", 1)[-1] for page in pages] == ["offset=0", "offset=100", "offset=200"]


# ------------------------------------------------------------ USGS Ashcam


def ashcam_entry(code, name, lat, lon, faa, last, has_images="Y", external=None, volcano="Testvolcano"):
    base = f"https://avo-volcview.wr.usgs.gov/ashcam-api/images/webcams/{code}"
    return {"webcamCode": code, "webcamName": name, "latitude": lat, "longitude": lon, "elevationM": 67,
            "bearingDeg": 290, "externalUrl": external, "faaInd": faa, "vnum": "311320", "vName": volcano,
            "hasImages": has_images, "imageTotal": 721, "lastImageTimestamp": last,
            "currentImageUrl": f"{base}/current.jpg" if has_images == "Y" else None,
            "currentMediumImageUrl": f"{base}/current-medium.jpg" if has_images == "Y" else None,
            "newestImage": {"imageId": 1, "imageTimestamp": last, "isNighttimeInd": "N"},
            "timezone": "UTC", "suninfo": {"timezone": "UTC"}}


def test_ashcam_tells_airfields_from_volcanoes_and_drops_the_dead():
    s = source("us-ashcam")
    cameras = by_id(s.read(as_bytes({"webcams": [
        ashcam_entry("testvolc_aksd", "Testvolcano [AKS, 720 ft]", 54.11047, -165.6969, "N", FRESH),
        ashcam_entry("testField-N", "Test Field - N", 60.5, -150.2, "Y", FRESH,
                     external="https://weathercams.faa.gov/map/-150.2,60.5/cameraSite/999/details/camera"),
        ashcam_entry("overTheLine-W", "Over The Line - W", 52.0, 179.6, "Y", FRESH, external="://"),
        ashcam_entry("oldField-N", "Old Field - N", 61.0, -151.0, "Y", OLD),          # last picture a year ago
        ashcam_entry("Never Field-N", "Never Field - N", 61.5, -151.5, "Y", 0, has_images="N"),
        ashcam_entry("nowhere-N", "Nowhere - N", 0, 0, "N", FRESH),                   # position not filled in
    ], "meta": {"webcamTotal": 6}})))
    assert sorted(cameras) == ["c:us-ashcam:overTheLine-W", "c:us-ashcam:testField-N", "c:us-ashcam:testvolc_aksd"]
    assert cameras["c:us-ashcam:testvolc_aksd"].to_dict() == {
        "id": "c:us-ashcam:testvolc_aksd", "source": "us-ashcam", "name": "Testvolcano [AKS, 720 ft]",
        "lat": 54.11047, "lon": -165.6969, "kind": "other", "mode": "image",
        "url": "https://avo-volcview.wr.usgs.gov/ashcam-api/images/webcams/testvolc_aksd/current.jpg",
        "refresh_s": 600, "direction": None, "bearing": 290.0, "extra": "Volcano: Testvolcano", "page": None, "still": None}
    airfield = cameras["c:us-ashcam:testField-N"]
    assert airfield.kind == "airport" and airfield.extra == "FAA airfield weather camera"
    assert airfield.page == "https://weathercams.faa.gov/map/-150.2,60.5/cameraSite/999/details/camera"
    assert cameras["c:us-ashcam:overTheLine-W"].lon == 179.6             # east of the 180 degree line is fine
    assert cameras["c:us-ashcam:overTheLine-W"].page is None             # "://" is no address
    assert s.report == {"records": 6, "cameras": 3, "dropped": {
        "filtered on lastImageTimestamp": 1, "filtered on hasImages": 1,
        "not showable (position out of range, or a private address)": 1}}


# ------------------------------------------------------------- AviationWX


def test_aviationwx_makes_one_gentle_camera_per_view():
    s = source("us-aviationwx")

    def webcam(airport, index, name, heading, captured):
        url = f"https://api.aviationwx.org/v1/airports/{airport}/webcams/{index}/image"
        return {"index": index, "name": name, "image_url": url, "refresh_seconds": 60, "captured_at": captured,
                "approximate_heading": heading, "operator": "aviationwx",
                "images": [{"variant": "original", "height": None, "url": url, "format": "jpg"}],
                "history_enabled": True, "history_url": url.replace("/image", "/history")}

    def airport(airport_id, name, webcams, maintenance=False, unlisted=False):
        return {"id": airport_id, "name": name, "icao": None, "faa": airport_id.upper(), "lat": 44.55117,
                "lon": -115.30583, "country": "US", "maintenance": maintenance, "unlisted": unlisted,
                "has_webcams": True, "webcam_count": len(webcams), "url": f"https://{airport_id}.aviationwx.org/",
                "webcams": webcams}
    cameras = s.read(as_bytes({"success": True, "meta": {"attribution": "Weather data from AviationWX.org",
                                                           "total": 5, "webcam_count": 6}, "airports": [
        airport("99zz", "Test Ranch Airport", [webcam("99zz", 0, "99ZZ - North", 0, FRESH),
                                               webcam("99zz", 1, "99ZZ - South", 180, FRESH),
                                               webcam("99zz", 2, "99ZZ - Dead", 90, 0)]),     # never took a picture
        airport("test-ranch", "Hyphen Field", [webcam("test-ranch", 0, "Hyphen - West", 270, FRESH)]),
        airport("88yy", "Under Repair", [webcam("88yy", 0, "88YY - North", 0, FRESH)], maintenance=True),
        airport("77xx", "Hidden", [webcam("77xx", 0, "77XX - North", 0, FRESH)], unlisted=True),
        airport("66ww", "No Cameras", []),
    ]}))
    assert [camera.id for camera in cameras] == [
        "c:us-aviationwx:99zz-0", "c:us-aviationwx:99zz-1", "c:us-aviationwx:test-ranch-0"]
    assert cameras[1].to_dict() == {
        "id": "c:us-aviationwx:99zz-1", "source": "us-aviationwx", "name": "99ZZ - South", "lat": 44.55117,
        "lon": -115.30583, "kind": "airport", "mode": "image",
        "url": "https://api.aviationwx.org/v1/airports/99zz/webcams/1/image?size=720",
        "refresh_s": 300, "direction": None, "bearing": 180.0, "extra": "Test Ranch Airport",
        "page": "https://99zz.aviationwx.org/", "still": None}
    assert s.report == {"records": 5, "cameras": 3, "dropped": {
        "filtered on sub.captured_at": 1, "filtered on maintenance": 1, "filtered on unlisted": 1,
        "nothing in webcams": 1}}
    # Every picture counts against their 2,000 requests a day: reload slowly.
    assert s.refresh_s >= 300


# ------------------------------------------------------------- NOAA buoys


def test_noaa_buoys_drops_buoys_without_a_picture():
    s = source("us-buoys")
    cameras = s.read(as_bytes([
        {"id": "49901", "name": "TESTO - 41 NM Southeast of Sampleton, SC", "lat": 32.502, "lng": -79.099,
         "img": "Z20A_2026_12_01_2010.jpg", "width": 2880, "height": 300},
        {"id": "49902", "name": "Test Shoals, NC", "lat": 33.436, "lng": -77.764,
         "img": None, "width": None, "height": None},
        {"id": "51901", "name": "TEST HAWAII - 200 NM West", "lat": 19.2, "lng": -160.6,
         "img": "W11A_2026_12_01_2010.jpg", "width": 2880, "height": 300},
        {"id": "x&y=1", "name": "A bad id", "lat": 30.0, "lng": -80.0, "img": "a.jpg", "width": 1, "height": 1},
    ]))
    assert [camera.id for camera in cameras] == ["c:us-buoys:49901", "c:us-buoys:51901"]
    assert cameras[0].to_dict() == {
        "id": "c:us-buoys:49901", "source": "us-buoys", "name": "TESTO - 41 NM Southeast of Sampleton, SC",
        "lat": 32.502, "lon": -79.099, "kind": "weather", "mode": "image",
        "url": "https://www.ndbc.noaa.gov/buoycam.php?station=49901", "refresh_s": 3600, "direction": None,
        "bearing": None, "extra": "Panorama from a weather buoy, daylight only, about hourly",
        "page": "https://www.ndbc.noaa.gov/station_page.php?station=49901", "still": None}
    assert s.report == {"records": 4, "cameras": 2, "dropped": {"filtered on img": 1, "filtered on id": 1}}
    assert s.refresh_s >= 900                                # NOAA: not faster than every 15 minutes


# ----------------------------------------------------------- Iowa Mesonet


def test_iowa_mesonet_uses_the_address_of_the_newest_picture():
    s = source("us-iem")

    def feature(cid, name, valid, lon=-91.9098, lat=41.8001):
        archive = f"https://mesonet.agron.iastate.edu/archive/data/2026/12/01/camera/{cid}/{cid}_202612012055.jpg"
        return {"type": "Feature", "id": cid, "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {"valid": valid, "utc_valid": valid, "cid": cid, "name": name, "county": "Iowa",
                               "state": "IA", "angle": 121, "url": archive, "imgurl": archive}}
    fresh = datetime.fromtimestamp(FRESH, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    cameras = s.read(as_bytes({"type": "FeatureCollection", "valid_at": fresh, "count": 3, "features": [
        feature("KTST-901", "Test Colonies", fresh),
        feature("KTST-902", "Long Gone", "2019-06-01T12:00:00Z"),
        feature("KTST/../x", "A bad id", fresh),
    ]}))
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:us-iem:KTST-901", "source": "us-iem", "name": "Test Colonies", "lat": 41.8001, "lon": -91.9098,
         "kind": "weather", "mode": "image",
         "url": "https://mesonet.agron.iastate.edu/data/camera/stills/KTST-901.jpg",     # not the archive address
         "refresh_s": 300, "direction": None, "bearing": None, "extra": None, "page": None, "still": None}]
    assert s.report == {"records": 3, "cameras": 1, "dropped": {
        "filtered on properties.valid": 1, "filtered on properties.cid": 1}}


# ------------------------------------------------------------ Great Lakes


def glerl_stamp(seconds_ago: float) -> str:
    return datetime.fromtimestamp(NOW - seconds_ago, timezone.utc).strftime("%y%m%d%H%M")


def glerl_cell(camera: str, stamp: str) -> str:
    return (f'<td><a href="cams/{camera}.jpg?{stamp}"><img src="cams/{camera}-tns.jpg?{stamp}" width="180" '
            f'alt="{camera} webcam image"></a></td>')


def glerl_page() -> bytes:
    new, stale = glerl_stamp(1200), glerl_stamp(100 * 86400)
    return ("""<!DOCTYPE html><html><body><script>var stationListing = [
        ['Alpena Light', 45.060359, -83.422986, 'apn', 'blue', 7, 0, '<img src="cams/apn01-tns.jpg" width="160">' ]];
        </script><a name="webcams"><h2>Latest Webcam Images</h2><table summary="">
        <tr><td colspan="5"><a href="./apn/">Alpena</a></td></tr><tr>"""
            + glerl_cell("apn01", new) + glerl_cell("apn02", new)
            + '</tr><tr><td colspan="5"><a href="./mkg">Muskegon</a></td></tr><tr>'
            + glerl_cell("mkg01", "1304291527")                  # a camera that stopped in 2013
            + glerl_cell("mkglight06", new)
            + '</tr><tr><td colspan="5">Stannard Rock Light</td></tr><tr>'
            + glerl_cell("std01", stale)                         # down for months
            + glerl_cell("tol2-01", new)                         # a name with a dash in it
            + glerl_cell("zzz01", new)                           # a station we have no position for
            + glerl_cell("apn03", "2613450000")                  # not a date
            + "</tr></table></body></html>").encode()


def test_great_lakes_reads_the_page_and_drops_old_pictures():
    s = source("us-glerl")
    cameras = s.read(glerl_page(), now=NOW)
    assert [camera.id for camera in cameras] == [
        "c:us-glerl:apn01", "c:us-glerl:apn02", "c:us-glerl:mkglight06", "c:us-glerl:tol201"]
    assert cameras[0].to_dict() == {
        "id": "c:us-glerl:apn01", "source": "us-glerl", "name": "Alpena Light, camera 1", "lat": 45.060359,
        "lon": -83.422986, "kind": "port", "mode": "image", "url": "https://www.glerl.noaa.gov/metdata/cams/apn01.jpg",
        "refresh_s": 900, "direction": None, "bearing": None, "extra": None,
        "page": "https://www.glerl.noaa.gov/metdata/", "still": None}
    assert cameras[2].name == "Muskegon Pier Light, camera 6"
    assert s.report == {"records": 8, "cameras": 4, "dropped": {
        "the picture is old": 3, "a station Planeteer - MAATS has no position for": 1}}


def test_great_lakes_fails_in_plain_words_when_the_page_changes():
    from engine.cameras import SourceError
    with pytest.raises(SourceError, match="Great Lakes page"):
        source("us-glerl").read(b"<html><body>We have moved.</body></html>")


def test_great_lakes_positions_are_on_the_great_lakes():
    for name, lat, lon in STATIONS.values():
        assert name and 41.0 <= lat <= 49.0 and -92.5 <= lon <= -76.0


# -------------------------------------------------------- through the store


async def test_americas_sources_through_the_store(tmp_path):
    """End to end without the network: two of the sources, the store and its cache files."""
    iowa, lakes = source("us-iowa"), source("us-glerl")
    page = glerl_page()

    async def fetch_iowa(session):
        return iowa.read(IOWA)

    async def fetch_lakes(session):
        return lakes.read(page, now=NOW)
    iowa.fetch, lakes.fetch = fetch_iowa, fetch_lakes        # the downloads are replaced, nothing else
    store = CameraStore(tmp_path / "cameras", [iowa, lakes])
    await store.start()
    await store.first_round()
    try:
        in_iowa = store.query((-94.0, 41.0, -93.0, 42.0))
        assert sorted(camera.marker()[3] for camera in in_iowa) == ["hls", "image", "image", "image"]
        described = store.describe("c:us-iowa:99tv001hd")
        assert described["credit"] == "Iowa DOT" and described["mode"] == "hls"
        assert [camera.id for camera, _km in store.near(45.06, -83.42, km=2)] == ["c:us-glerl:apn01", "c:us-glerl:apn02"]
        assert store.describe("c:us-glerl:apn01")["credit"] == "NOAA GLERL"
        assert (tmp_path / "cameras" / "us-iowa.json").exists() and (tmp_path / "cameras" / "us-glerl.json").exists()
        assert "video3.iowadot.gov" in store.media_hosts() and "services.arcgis.com" not in store.media_hosts()
    finally:
        await store.stop()
