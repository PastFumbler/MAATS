"""The Camera record: what is tidied, and what is refused."""

import pytest

from engine.cameras.base import CameraSource, host_allowed
from engine.cameras.model import Camera, camera_id, make_camera, number, public_address


def make(**changes):
    values = dict(source="xx", their_id="A1", name="Bridge", lat=60.1, lon=24.9,
                  kind="road", mode="image", url="https://img.example.org/A1.jpg")
    values.update(changes)
    return make_camera(values.pop("source"), values.pop("their_id"), values.pop("name"),
                       values.pop("lat"), values.pop("lon"), **values)


def test_a_plain_camera():
    camera = make(refresh_s="600", direction=" North ", bearing=370, extra="View\n01",
                  page="https://example.org/cam/A1")
    assert camera == Camera(
        id="c:xx:A1", source="xx", name="Bridge", lat=60.1, lon=24.9, kind="road", mode="image",
        url="https://img.example.org/A1.jpg", refresh_s=600, direction="North", bearing=10.0,
        extra="View 01", page="https://example.org/cam/A1")
    assert camera.marker() == ["c:xx:A1", 60.1, 24.9, "image", "road"]
    assert Camera.from_dict(camera.to_dict()) == camera


def test_ids_are_safe_in_an_address():
    assert camera_id("xx", " a/b c?d ") == "c:xx:a_b_c_d"
    assert make(their_id=12).id == "c:xx:12"
    assert make(their_id="") is None and make(their_id=None) is None and make(their_id={"a": 1}) is None


def test_numbers_come_as_numbers_or_text():
    assert number("60,5") == 60.5 and number(" 60.5 ") == 60.5 and number(3) == 3.0
    assert number("abc") is None and number(True) is None and number(float("nan")) is None
    assert make(lat="60,1", lon=" 24.9 ").lat == 60.1


@pytest.mark.parametrize("lat, lon", [(None, 24.9), ("", ""), (91, 24.9), (60.1, 181), (0, 0), ("x", "y")])
def test_a_camera_without_a_sound_position_is_refused(lat, lon):
    assert make(lat=lat, lon=lon) is None


@pytest.mark.parametrize("url", [
    "http://192.168.1.20/cam.jpg", "http://10.0.0.5/snap", "http://127.0.0.1/x.jpg", "http://localhost/x.jpg",
    "https://admin:12345@cams.example.org/x.jpg", "https://user@cams.example.org/x.jpg",
    "rtsp://cams.example.org/live", "ftp://cams.example.org/x.jpg", "javascript:alert(1)",
    "http://nas/x.jpg", "http://camera.local/x.jpg", "http://[fe80::1]/x.jpg", "http://169.254.1.1/x.jpg",
    "https://cams.example.org:port/x.jpg", "", None, 5, "https://cams.example.org/a b.jpg",
])
def test_private_and_password_addresses_are_refused(url):
    assert public_address(url) is None
    assert make(url=url) is None
    assert make(mode="link", url=url) is None


def test_public_addresses_pass():
    assert public_address("http://cams.example.org/x.jpg") == "http://cams.example.org/x.jpg"
    assert public_address("https://8.8.8.8/x.jpg") is not None
    # A bad page link is left out; it does not cost the camera.
    assert make(page="http://192.168.1.1/").page is None


def test_kind_and_mode_must_be_known():
    assert make(kind="secret") is None and make(mode="rtsp") is None
    assert make(source="Not An Id") is None


def test_youtube_cameras_carry_an_id_not_an_address():
    assert make(mode="youtube", url="dQw4w9WgXcQ").url == "dQw4w9WgXcQ"
    assert make(mode="youtube", url="UC" + "a" * 22) is not None
    assert make(mode="youtube", url="https://www.youtube.com/watch?v=dQw4w9WgXcQ") is None
    assert make(mode="youtube", url="short") is None


def test_a_broken_cache_record_is_refused():
    good = make().to_dict()
    assert Camera.from_dict({**good, "id": "c:other:A1"}) is None
    assert Camera.from_dict({**good, "url": "http://10.1.1.1/x.jpg"}) is None
    assert Camera.from_dict("nonsense") is None and Camera.from_dict({}) is None


def test_host_names_match_exactly_or_by_star():
    assert host_allowed("IMG.example.org", ["img.example.org"])
    assert not host_allowed("evil-img.example.org", ["img.example.org"])
    assert host_allowed("a.b.example.org", ["*.example.org"])
    assert not host_allowed("example.org", ["*.example.org"])
    assert not host_allowed("badexample.org", ["*.example.org"])


def test_a_source_only_accepts_its_own_cameras_on_its_own_hosts():
    class Source(CameraSource):
        id, label, credit = "xx", "Test", "Test credit"
        hosts = ("api.example.org", "img.example.org")
        media_hosts = ("img.example.org",)
        max_cameras = 3

        async def fetch(self, session):
            return []

    source = Source()
    kept = source.accept([
        make(),
        make(),                                                  # the same id again
        make(their_id="B", url="https://elsewhere.example.net/B.jpg"),   # a host not declared
        make(their_id="C", url="https://api.example.org/C.jpg"),         # the list host is not a picture host
        make(their_id="D", source="yy"),                         # another source's camera
        "not a camera", None,
        make(their_id="E", mode="link", url="https://anywhere.example.net/E"),   # links may point anywhere
        make(their_id="F", mode="hls", url="https://img.example.org/F.m3u8"),
        make(their_id="G"),                                      # past the cap of 3
    ])
    assert [camera.id for camera in kept] == ["c:xx:A1", "c:xx:E", "c:xx:F"]
