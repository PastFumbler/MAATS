"""The globe's engine side (docs/ARCHITECTURE.md, "Globe"): the setting
`projection`, and the weather tiles' polar caps that MapLibre's globe draws
out to the poles."""

import json
import math

import pytest

from engine import wxtiles
from engine.config import Settings
from engine.protocol import DEFAULT_SETTINGS, PROJECTIONS, projection_problem
from engine.wxtiles import HEIGHT, STEP, WIDTH


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


# ------------------------------------------------------------------- the setting

def test_the_flat_map_is_the_default():
    assert DEFAULT_SETTINGS["projection"] == "mercator"
    assert PROJECTIONS == ("mercator", "globe")
    assert projection_problem("globe") is None and projection_problem("mercator") is None


async def test_the_globe_is_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["projection"] == "mercator"
    reply = await client.put("/api/settings", json={"projection": "globe"})
    assert reply.status == 200
    assert (await reply.json())["projection"] == "globe"
    assert (await state(client))["settings"]["projection"] == "globe"
    # Kept in settings.json, and read back at the next start, next to the other settings.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["projection"] == "globe"
    assert Settings(home / "settings.json").values["projection"] == "globe"
    assert (await client.put("/api/settings", json={"projection": "mercator"})).status == 200
    assert Settings(home / "settings.json").values["projection"] == "mercator"


@pytest.mark.parametrize("wrong", ["Globe", "globe ", "vertical-perspective", "", None, True, 1, [], {}])
async def test_only_mercator_or_globe_is_taken(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"projection": wrong})
    assert reply.status == 400
    assert "projection must be mercator or globe" in await reply.text()
    assert (await state(client))["settings"]["projection"] == "mercator"


def test_a_hand_edited_projection_that_is_not_known_is_ignored(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"projection": "orthographic", "units": "nautical"}), encoding="utf-8")
    values = Settings(path).values
    assert values["projection"] == "mercator" and values["units"] == "nautical"
    # A settings.json from before the globe has no projection: the flat map, as before.
    path.write_text(json.dumps({"map_style": "dark"}), encoding="utf-8")
    assert Settings(path).values["projection"] == "mercator"
    path.write_text(json.dumps({"projection": "globe"}), encoding="utf-8")
    assert Settings(path).values["projection"] == "globe"


# ------------------------------------------------------------- the polar caps

def field(value_at) -> bytes:
    """A made-up field: value_at(row, column) gives each point's byte."""
    return bytes(value_at(row, column) for row in range(HEIGHT) for column in range(WIDTH))


def pixel_latitude(z: int, y: int, py: int) -> float:
    """The latitude of the middle of a tile's pixel row (Web Mercator)."""
    return math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y * 256 + py + 0.5) / (256 << z)))))


def forecast_byte(grid: bytes, z: int, x: int, y: int, px: int, py: int) -> int:
    """A tile pixel worked out here on its own from the four nearest points (as the flat map draws it)."""
    size = 256 << z
    lon = (x * 256 + px + 0.5) / size * 360.0 - 180.0
    column = (lon + 180.0) / STEP
    c0 = math.floor(column)
    cs = column - c0
    row = (90.0 - pixel_latitude(z, y, py)) / STEP
    r0 = min(max(math.floor(row), 0), HEIGHT - 1)
    rs = min(max(row - r0, 0.0), 1.0)
    r1 = min(r0 + 1, HEIGHT - 1)

    def across(r):
        a, b = grid[r * WIDTH + c0 % WIDTH], grid[r * WIDTH + (c0 + 1) % WIDTH]
        return a + (b - a) * cs
    upper, lower = across(r0), across(r1)
    return int(upper + (lower - upper) * rs + 0.5)


def wavy_temperature() -> bytes:
    # Temperature that changes with the longitude everywhere: on the globe the
    # edge row was drawn out to the pole as a fan of wedges.
    return field(lambda row, column: wxtiles.temperature_byte(-30.0 + 20.0 * math.sin(math.radians(column * STEP * 3))
                                                              + (10.0 if row > HEIGHT // 2 else 0.0)))


def test_the_flat_maps_tiles_are_the_forecast_up_to_their_edge():
    # The globe's caps are in the globe's own tiles only: the flat map's band from 84 to 85 degrees is the forecast.
    grid = wavy_temperature()
    for z, y in ((0, 0), (1, 0), (1, 1), (3, 0), (3, 7)):
        rows = wxtiles.tile_rows(grid, z, 0, y, "temperature")
        assert rows == wxtiles.tile_rows(grid, z, 0, y, "temperature", globe=False) == wxtiles.tile_rows(grid, z, 0, y)
        for py in (0, 3, 7, 128, 250, 255):
            for px in (0, 17, 100, 255):
                assert rows[py][px] == forecast_byte(grid, z, 0, y, px, py), (z, y, py, px)
    zoom0 = wxtiles.tile_rows(grid, 0, 0, 0, "temperature")
    assert all(len(set(zoom0[py])) > 3 for py in (0, 7, 248, 255))   # still changing along the row at the edges


def test_from_84_degrees_to_the_poles_the_globes_tiles_hold_one_value_each():
    grid = wavy_temperature()
    north_cap = wxtiles.cap_byte("temperature", grid, True)
    south_cap = wxtiles.cap_byte("temperature", grid, False)
    for z in (0, 1, 2, 3, 5):
        last = (1 << z) - 1
        for y in sorted({0, 1, last - 1, last} & set(range(1 << z))):
            capped = wxtiles.tile_rows(grid, z, 0, y, "temperature", globe=True)
            plain = wxtiles.tile_rows(grid, z, 0, y)
            for py in range(256):
                lat = pixel_latitude(z, y, py)
                if lat >= wxtiles.CAP_FROM:
                    assert set(capped[py]) == {north_cap}, (z, y, py, lat)
                elif lat <= -wxtiles.CAP_FROM:
                    assert set(capped[py]) == {south_cap}, (z, y, py, lat)
                elif abs(lat) <= wxtiles.FADE_FROM:
                    # The forecast as on the flat map, still changing along the row.
                    assert capped[py] == plain[py] and len(set(capped[py])) > 3, (z, y, py, lat)
                else:
                    # Between 80 and 84 degrees: on its way from the forecast to the cap.
                    cap = north_cap if lat > 0 else south_cap
                    share = wxtiles.fade_share(lat)
                    assert 0.0 < share < 1.0
                    for px in range(0, 256, 15):
                        expected = plain[py][px] + (cap - plain[py][px]) * share
                        assert abs(capped[py][px] - expected) <= 1, (z, y, py, px, lat)
    # At zoom 0 the cap is the top and bottom 8 pixel rows; a tile in the middle is untouched.
    assert sum(abs(pixel_latitude(0, 0, py)) >= wxtiles.CAP_FROM for py in range(256)) == 16
    assert wxtiles.tile_rows(grid, 3, 2, 3, "temperature", globe=True) == wxtiles.tile_rows(grid, 3, 2, 3)
    # The mean of a sine round the whole circle: its middle. The south 10 degrees warmer.
    assert abs(wxtiles.temperature_of(north_cap) - (-30.0)) < 0.5
    assert abs(wxtiles.temperature_of(south_cap) - (-20.0)) < 0.5


def test_the_globes_cap_has_no_hard_ring():
    # Very warm on one side, very cold on the other: a cap of one value from 84 degrees with no fade
    # drew a hard ring there. Down a column of a globe tile the colour now changes by a step at most.
    grid = field(lambda row, column: wxtiles.temperature_byte(5.0 if column < WIDTH // 2 else -45.0))
    worst_jump_without_fade = abs(wxtiles.temperature_byte(5.0) - wxtiles.cap_byte("temperature", grid, True))
    assert worst_jump_without_fade > 50
    for z in (0, 1, 2, 3):
        for y in sorted({0, (1 << z) - 1}):
            rows = wxtiles.tile_rows(grid, z, 0, y, "temperature", globe=True)
            for px in range(0, 256, 5):
                steps = [abs(rows[py + 1][px] - rows[py][px]) for py in range(255)]
                assert max(steps) <= max(6, 100 >> (z + 2)), (z, y, px, max(steps))
    assert [wxtiles.fade_share(lat) for lat in (0.0, 79.9, 80.0, 84.0, 89.0, -84.0, -79.0)] == [0, 0, 0, 1, 1, 1, 0]
    assert 0.49 < wxtiles.fade_share(-82.0) < 0.51
    assert wxtiles.fade_share(81.0) < 0.25 < 0.75 < wxtiles.fade_share(83.0)


def test_the_cap_is_the_area_weighted_mean_from_84_degrees():
    # 84 N to the pole: rows 0 to 24. Warm at the pole, cold at 84: the rows
    # nearer 84 cover more ground and weigh more.
    def temperature(latitude):
        return -40.0 + (latitude - 84.0) * 4.0

    def at(row, column):
        latitude = abs(90.0 - row * STEP)
        return wxtiles.temperature_byte(temperature(latitude)) if latitude >= 84.0 else wxtiles.temperature_byte(0.0)
    grid = field(at)
    rows = list(range(25))
    weights = [math.cos(math.radians(90.0 - k * STEP)) for k in rows]
    expected = sum(w * wxtiles.temperature_of(wxtiles.temperature_byte(temperature(90.0 - k * STEP)))
                   for w, k in zip(weights, rows)) / sum(weights)
    cap = wxtiles.temperature_of(wxtiles.cap_byte("temperature", grid, True))
    assert abs(cap - expected) < 0.45                                  # one byte is about 0.43 degrees
    assert cap < temperature(87.0)                                     # nearer the cold at 84 than a plain mean
    # Nothing nearer the equator than 84 degrees counts (it is all 0 degrees there).
    assert wxtiles.cap_byte("temperature", grid, True) == wxtiles.cap_byte("temperature", grid, False)


def test_temperature_skips_points_without_data():
    half = field(lambda row, column: wxtiles.temperature_byte(-25.0) if column % 2 else 0)
    assert abs(wxtiles.temperature_of(wxtiles.cap_byte("temperature", half, True)) - (-25.0)) < 0.45
    assert wxtiles.cap_byte("temperature", bytes(WIDTH * HEIGHT), True) == 0


def test_the_rain_cap_is_wet_only_where_most_of_it_is_wet():
    # Most of it wet (3 points in 4, 2 mm/h): the cap is the mean rate, dry points counted as dry.
    mostly_wet = field(lambda row, column: wxtiles.rain_byte(2.0) if column % 4 else 0)
    cap = wxtiles.cap_byte("rain", mostly_wet, True)
    assert abs(wxtiles.rain_of(cap) - 1.5) < 0.05
    rows = wxtiles.tile_rows(mostly_wet, 2, 1, 0, "rain", globe=True)
    assert set(rows[0]) == set(rows[20]) == {cap}
    # One point in four wet: the cap is see-through, as a dry area is (it is not a plug of rain).
    showers = field(lambda row, column: wxtiles.rain_byte(2.0) if column % 4 == 0 else 0)
    assert wxtiles.cap_byte("rain", showers, True) == 0
    # Drizzle too light to be drawn does not count as wet.
    drizzle = field(lambda row, column: wxtiles.rain_byte(0.07))
    assert wxtiles.colour_table("rain")[wxtiles.rain_byte(0.07)][3] == 0
    assert wxtiles.cap_byte("rain", drizzle, False) == 0
    assert wxtiles.colour_table("rain")[0][3] == 0


def test_dry_sectors_next_to_the_cap_stay_dry_and_showers_fade_out_into_it():
    # Two strong shower areas (20 mm/h) on 40 % of the longitudes north of 70 N, dry between them: the
    # cap is see-through, the dry sectors stay dry all the way to the pole, and the showers fade out
    # between 80 and 84 degrees instead of meeting a disc of another colour.
    def at(row, column):
        latitude = 90.0 - row * STEP
        lon = column * STEP - 180.0
        wet = latitude >= 70.0 and (-60.0 <= lon < 0.0 or 90.0 <= lon < 174.0)
        return wxtiles.rain_byte(20.0) if wet else 0
    grid = field(at)
    assert wxtiles.cap_byte("rain", grid, True) == 0
    table = wxtiles.colour_table("rain")
    for z in (0, 1, 2, 3):
        size = 256 << z
        for x in range(1 << z):
            rows = wxtiles.tile_rows(grid, z, x, 0, "rain", globe=True)
            flat = wxtiles.tile_rows(grid, z, x, 0, "rain")
            for py in range(0, 256, 3):
                lat = pixel_latitude(z, 0, py)
                for px in range(0, 256, 7):
                    lon = (x * 256 + px + 0.5) / size * 360.0 - 180.0
                    if flat[py][px] == 0:
                        assert rows[py][px] == 0, ("dry made wet", z, x, py, px, lat, lon)
                    if lat >= wxtiles.CAP_FROM:
                        assert table[rows[py][px]][3] == 0, ("cap not see-through", z, x, py, lat)
                    elif lat <= wxtiles.FADE_FROM:
                        assert rows[py][px] == flat[py][px]
                    else:
                        # Fading: never wetter than the forecast.
                        assert (wxtiles.rain_of(rows[py][px]) or 0.0) <= (wxtiles.rain_of(flat[py][px]) or 0.0) + 1e-9
    # Inside a shower area the rate falls smoothly: 20 mm/h at 80 N, about 10 at 82 N, see-through from 84.
    rows = wxtiles.tile_rows(grid, 3, 4, 0, "rain", globe=True)   # 0 to 45 E: dry
    assert all(set(row) == {0} for row in rows)
    rows = wxtiles.tile_rows(grid, 3, 3, 0, "rain", globe=True)   # 45 W to 0: wet
    by_lat = {round(pixel_latitude(3, 0, py), 1): wxtiles.rain_of(rows[py][128]) or 0.0 for py in range(256)}
    near = lambda target: by_lat[min(by_lat, key=lambda lat: abs(lat - target))]   # noqa: E731
    assert abs(near(79.0) - 20.0) < 1.0
    assert 7.0 < near(82.0) < 13.0
    assert near(84.5) == 0.0
