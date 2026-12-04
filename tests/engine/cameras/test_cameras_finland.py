"""Finland's cameras: the description in engine/cameras/sources/finland.py.

The sample is hand-made in the exact shape of the real answer of
https://tie.digitraffic.fi/api/weathercam/v1/stations (invented stations).
Nothing here touches the network.
"""

import json

from engine import PRODUCT
from engine.cameras import CameraStore, all_sources

SAMPLE = json.dumps({
    "type": "FeatureCollection",
    "dataUpdatedTime": "2026-12-01T19:21:19Z",
    "features": [
        {"type": "Feature", "id": "C91001",
         "geometry": {"type": "Point", "coordinates": [24.110000, 60.220000, 0.000000]},
         "properties": {"id": "C91001", "name": "vt1_Testikyla_Itapaa", "collectionStatus": "GATHERING",
                        "dataUpdatedTime": "2026-12-01T15:25:37Z", "state": None,
                        "presets": [{"id": "C9100101", "inCollection": True},
                                    {"id": "C9100102", "inCollection": True},
                                    {"id": "C9100109", "inCollection": False}]}},     # a view not collected
        {"type": "Feature", "id": "C91002",
         "geometry": {"type": "Point", "coordinates": [27.650000, 68.900000, 0.000000]},
         "properties": {"id": "C91002", "name": "kt99_Koeharju", "collectionStatus": "GATHERING",
                        "dataUpdatedTime": "2026-12-01T15:27:10Z", "state": "REPAIR_MAINTENANCE_DONE",
                        "presets": [{"id": "C9100201", "inCollection": True}]}},
        {"type": "Feature", "id": "C91003",                                             # a station taken out of use
         "geometry": {"type": "Point", "coordinates": [25.000000, 61.000000, 0.000000]},
         "properties": {"id": "C91003", "name": "st999_Poistettu", "collectionStatus": "REMOVED_PERMANENTLY",
                        "dataUpdatedTime": "2026-12-01T15:27:10Z", "state": None,
                        "presets": [{"id": "C9100301", "inCollection": True}]}},
        {"type": "Feature", "id": "C91004",                                             # a station with no views
         "geometry": {"type": "Point", "coordinates": [25.500000, 62.000000, 0.000000]},
         "properties": {"id": "C91004", "name": "vt4_Tyhja", "collectionStatus": "GATHERING",
                        "dataUpdatedTime": "2026-12-01T15:27:10Z", "state": None, "presets": []}},
        {"type": "Feature", "id": "C91005", "geometry": None,                           # a station with no position
         "properties": {"id": "C91005", "name": "vt5_Eksynyt", "collectionStatus": "GATHERING",
                        "dataUpdatedTime": "2026-12-01T15:27:10Z", "state": None,
                        "presets": [{"id": "C9100501", "inCollection": True}]}},
    ],
}).encode()


def finland():
    return next(source for source in all_sources(strict=True) if source.id == "fi")


def test_finland_says_who_it_is():
    source = finland()
    assert source.credit == "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY"
    assert source.licence == "CC BY 4.0" and source.default_on is True
    assert source.hosts == ("tie.digitraffic.fi", "weathercam.digitraffic.fi")
    assert source.page_hosts() == ("weathercam.digitraffic.fi",)
    assert source.urls == ["https://tie.digitraffic.fi/api/weathercam/v1/stations"]
    assert source.headers == {"Digitraffic-User": PRODUCT}
    assert source.list_max_age >= 12 * 3600                 # a list is fetched once a day, not more


def test_finland_makes_one_camera_per_view():
    source = finland()
    cameras = source.read(SAMPLE)
    assert [camera.to_dict() for camera in cameras] == [
        {"id": "c:fi:C9100101", "source": "fi", "name": "vt1 Testikyla Itapaa", "lat": 60.22, "lon": 24.11,
         "kind": "road", "mode": "image", "url": "https://weathercam.digitraffic.fi/C9100101.jpg",
         "refresh_s": 600, "direction": None, "bearing": None, "extra": "View 01", "page": None, "still": None},
        {"id": "c:fi:C9100102", "source": "fi", "name": "vt1 Testikyla Itapaa", "lat": 60.22, "lon": 24.11,
         "kind": "road", "mode": "image", "url": "https://weathercam.digitraffic.fi/C9100102.jpg",
         "refresh_s": 600, "direction": None, "bearing": None, "extra": "View 02", "page": None, "still": None},
        {"id": "c:fi:C9100201", "source": "fi", "name": "kt99 Koeharju", "lat": 68.9, "lon": 27.65,
         "kind": "road", "mode": "image", "url": "https://weathercam.digitraffic.fi/C9100201.jpg",
         "refresh_s": 600, "direction": None, "bearing": None, "extra": "View 01", "page": None, "still": None},
    ]
    assert source.report == {"records": 5, "cameras": 3, "dropped": {
        "filtered on sub.inCollection": 1, "filtered on properties.collectionStatus": 1,
        "nothing in properties.presets": 1, "no position": 1}}


async def test_finland_through_the_store(tmp_path):
    """End to end without the network: the store, the connector and the cache file."""
    source = finland()

    async def fetch(session):
        return source.read(SAMPLE)
    source.fetch = fetch                                     # the download is replaced, nothing else
    store = CameraStore(tmp_path / "cameras", [source])
    await store.start()
    await store.first_round()
    try:
        in_box = store.query((24.0, 60.0, 25.0, 61.0))
        assert sorted(camera.id for camera in in_box) == ["c:fi:C9100101", "c:fi:C9100102"]
        assert [camera.id for camera, _km in store.near(68.9, 27.65, km=1)] == ["c:fi:C9100201"]
        described = store.describe("c:fi:C9100201")
        assert described["credit"] == "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY"
        assert described["url"] == "https://weathercam.digitraffic.fi/C9100201.jpg"
        assert (tmp_path / "cameras" / "fi.json").exists()
        assert store.media_hosts() == ["weathercam.digitraffic.fi"]
    finally:
        await store.stop()
