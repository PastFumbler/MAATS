"""Travel advice on the map and the country card, the engine side (round AD4;
docs/ARCHITECTURE.md, "On the map and the country card"): each government's
column says its whole-country level (`whole`) and the highest level of a part
when that is higher (`part`), so that the map never colours a whole country at
a part's level; kept files from before carry them or are asked again; the two
settings of the map colours; and the made-up advice shows every state on the
made-up outlines. Every advisory here is made up.
"""

import asyncio
import json
from pathlib import Path

import pytest

from engine.advisories import TOP, AdvisoriesStore, uk
from engine.advisories import canada, us
from engine.advisories.base import PARTS_MOST, entry, merge, public
from engine.advisories.fake import FakeAdvisories
from engine.advisories.store import CACHE_FORMAT, _column_ok
from engine.config import Settings
from engine.protocol import DEFAULT_SETTINGS, advisory_tint_off_problem

from test_advisories import (NOW, Clock, advice, advisory, areas, ca_body, live_sources, uk_page, us_body,  # noqa: F401
                             fetcher, service)

HOSTS = ("advice.example",)
FAKE_OUTLINES = Path(__file__).resolve().parents[2] / "engine" / "data" / "fake_countries.json"


def made(name, level, own, part=None):
    return entry(name=name, level=level, words=f"Made-up level {level}", changed=None, link=None, hosts=HOSTS,
                 own=own, part=part)


# ------------------------------------------------------------------ E-a merge()

def test_merge_says_the_whole_country_level_and_the_higher_part():
    one = merge({"FR": [made("France", 2, True)]})["FR"]
    assert (one["whole"], one["part"]) == (2, None)
    higher = merge({"FR": [made("France", 2, True), made("A made-up area", 3, False)]})["FR"]
    assert (higher["whole"], higher["part"]) == (2, 3) and higher["level"] == 3
    lower = merge({"FR": [made("France", 3, True), made("A made-up area", 2, False)]})["FR"]
    assert (lower["whole"], lower["part"]) == (3, None)
    no_own = merge({"PS": [made("Gaza-like", 4, False), made("Hills-like", 3, False)]})["PS"]
    assert (no_own["whole"], no_own["part"]) == (None, 4)
    # Eight parts at the top and the whole country at 1: the cut to PARTS_MOST never loses the whole country's level.
    many = [made(f"Area {n}", 4, False) for n in range(8)] + [made("Chadland", 1, True)]
    column = merge({"TD": many})["TD"]
    assert (column["whole"], column["part"]) == (1, 4)
    assert column["name"] == "Chadland" and len(column["parts"]) <= PARTS_MOST


# ------------------------------------------------------------------ E-b, E-c, E-d the three readers

def test_the_us_reader_gives_no_whole_level_where_it_advises_only_on_parts():
    columns, _ = us.read_advisories(us_body(advisory("Gaza", 4, "xgz", "IS"), advisory("The West Bank", 3, "xwb", "IS"),
                                            advisory("Israel", 3, "isr", "IS")))
    assert (columns["PS"]["whole"], columns["PS"]["part"]) == (None, 4)
    assert (columns["IL"]["whole"], columns["IL"]["part"]) == (3, None)


def test_the_canada_reader_gives_a_higher_subdivision_as_the_part():
    columns, _ = canada.read_advice(ca_body(advice("PT", "Portugal", 0), advice("PT-20", "Azores", 1),
                                            advice("FR", "France", 2)))
    assert (columns["PT"]["whole"], columns["PT"]["part"]) == (1, 2)
    assert (columns["FR"]["whole"], columns["FR"]["part"]) == (columns["FR"]["level"], None)


def test_the_uk_whole_country_and_its_parts():
    plain = uk.read_page(uk_page("france", "France", []), "france")
    assert (plain["whole"], plain["part"]) == (1, None)
    israel = uk.read_page(uk_page("israel", "Israel", [uk.ALL_PARTS], areas(["North Testarea"])), "israel")
    assert israel["level"] == 2 and (israel["whole"], israel["part"]) == (1, TOP)
    kenya = uk.read_page(uk_page("kenya", "Kenya", [uk.ESSENTIAL_PARTS], "<p>No headings.</p>"), "kenya")
    assert kenya["parts"][0][0] == "Some areas" and (kenya["whole"], kenya["part"]) == (1, 3)
    ukraine = uk.read_page(uk_page("ukraine", "Ukraine", [uk.ESSENTIAL_WHOLE, uk.ALL_PARTS], areas(["Crimea-like"])),
                           "ukraine")
    assert (ukraine["whole"], ukraine["part"]) == (3, TOP)
    russia = uk.read_page(uk_page("russia", "Russia", [uk.ALL_WHOLE]), "russia")
    assert (russia["whole"], russia["part"]) == (TOP, None)
    # One page for several keys: each row's copy keeps them (the copies are made through JSON).
    copy = json.loads(json.dumps(israel))
    assert (copy["whole"], copy["part"]) == (1, TOP)


# ------------------------------------------------------------------ E-e public()

def test_the_rows_carry_whole_and_part_never_the_address():
    column = merge({"CZ": [made("Czechia", 2, True), made("Made-up mountains", 3, False)]})["CZ"]
    column["link"] = "https://advice.example/us/cz"
    shown = public(column)
    assert (shown["whole"], shown["part"]) == (2, 3) and shown["page"] is True
    assert "link" not in shown and "advice.example" not in json.dumps(shown)


# ------------------------------------------------------------------ E-f kept files

def older(column: dict) -> dict:
    """The column as 0.3.28 kept it: no whole, no part."""
    return {name: value for name, value in column.items() if name not in ("whole", "part")}


def test_a_kept_column_is_checked_for_whole_and_part():
    column = merge({"CZ": [made("Czechia", 2, True), made("Made-up mountains", 3, False)]})["CZ"]
    kept = json.loads(json.dumps(column))
    assert (_column_ok(kept, HOSTS)["whole"], _column_ok(kept, HOSTS)["part"]) == (2, 3)
    for whole, part in ((5, None), ("2", None), (True, None), (2, 2), (3, 2), (None, 0), (2, 4.0)):
        assert _column_ok(dict(kept, whole=whole, part=part), HOSTS) is None
    assert _column_ok(dict(kept, whole=None, part=4), HOSTS)["part"] == 4
    # From before: the US's and Canada's cannot be worked out (None, None); the UK's can, from its pieces.
    assert (_column_ok(older(kept), HOSTS)["whole"], _column_ok(older(kept), HOSTS)["part"]) == (None, None)
    israel = uk.read_page(uk_page("israel", "Israel", [uk.ALL_PARTS], areas(["North Testarea"])), "israel")
    old_uk = json.loads(json.dumps(older(israel)))
    checked = _column_ok(old_uk, uk.ForeignOffice.page_hosts, uk_shaped=True)
    assert (checked["whole"], checked["part"]) == (1, TOP)
    old_uk["pieces"].pop(uk.WHOLE)
    assert _column_ok(old_uk, uk.ForeignOffice.page_hosts, uk_shaped=True) is None


async def test_a_kept_file_from_before_is_asked_again_only_where_it_must(service, fetcher, tmp_path):
    folder = tmp_path / "advisories"
    clock = Clock()
    store = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await asyncio.wait_for(_wait(lambda: (folder / "us-state.json").exists() and (folder / "ca-travel.json").exists()),
                               5)
    finally:
        await store.stop()
    # Written by this version: whole and part kept, read back, not asked before its period is up.
    kept = json.loads((folder / "us-state.json").read_text(encoding="utf-8"))
    assert kept["entries"]["EG"]["whole"] == 3 and kept["entries"]["EG"]["part"] is None
    again = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    again._load(again.sources[0])
    assert again.sources[0].entries["EG"]["whole"] == 3 and again.sources[0].due_at() > NOW
    # A US file from 0.3.28 (no whole, no part): shown with None, asked again at once, in full.
    kept["entries"] = {key: older(column) for key, column in kept["entries"].items()}
    kept["etag"] = "\"made-up\""
    (folder / "us-state.json").write_text(json.dumps(kept), encoding="utf-8")
    before = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    before._load(before.sources[0])
    source = before.sources[0]
    assert set(source.entries) == {"FR", "EG", "MX"} and source.entries["EG"]["whole"] is None
    assert source.due_at() == 0 and source.validators == {"etag": None, "modified": None}
    # A column with a bad whole: that column refused, the rest shown and asked again.
    good = json.loads((folder / "ca-travel.json").read_text(encoding="utf-8"))
    good["entries"]["MX"]["whole"] = 5
    (folder / "ca-travel.json").write_text(json.dumps(good), encoding="utf-8")
    partly = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    partly._load(partly.sources[1])
    assert set(partly.sources[1].entries) == {"FR", "EG"} and partly.sources[1].due_at() == 0


def test_a_uk_kept_file_from_before_is_not_asked_again(tmp_path):
    folder = tmp_path / "advisories"
    folder.mkdir()
    israel = uk.read_page(uk_page("israel", "Israel", [uk.ALL_PARTS], areas(["North Testarea"])), "israel")
    office = uk.ForeignOffice()
    body = {"format": CACHE_FORMAT, "source": office.id, "answered": NOW - 3600, "etag": None, "modified": None,
            "complete": True, "entries": {"IL": older(json.loads(json.dumps(israel)))}}
    (folder / f"{office.id}.json").write_text(json.dumps(body), encoding="utf-8")
    store = AdvisoriesStore([office], folder=folder, clock=Clock())
    store._load(office)
    assert (office.entries["IL"]["whole"], office.entries["IL"]["part"]) == (1, TOP)
    assert office.due_at() == NOW - 3600 + office.period


async def _wait(check):
    while not check():
        await asyncio.sleep(0.01)


# ------------------------------------------------------------------ E-g the settings

def test_the_tint_settings_are_off_and_empty_at_first():
    assert DEFAULT_SETTINGS["advisories_tint_on"] is False and DEFAULT_SETTINGS["advisories_tint_off"] == []
    for good in ([], ["uk"], ["us", "ca"], ["ca", "uk"]):
        assert advisory_tint_off_problem(good) is None
    assert "list" in advisory_tint_off_problem("uk")
    assert "unknown government" in advisory_tint_off_problem(["xx"])
    assert "twice" in advisory_tint_off_problem(["us", "us"])
    assert "at least one" in advisory_tint_off_problem(["us", "ca", "uk"])


async def test_the_tint_settings_are_checked_saved_and_kept(start, home):
    client = await start(source="fake")
    settings = (await (await client.get("/api/state")).json())["settings"]
    assert settings["advisories_tint_on"] is False and settings["advisories_tint_off"] == []
    for good in ({"advisories_tint_on": True}, {"advisories_tint_off": []}, {"advisories_tint_off": ["uk"]},
                 {"advisories_tint_off": ["us", "ca"]}):
        assert (await client.put("/api/settings", json=good)).status == 200
    for bad in ({"advisories_tint_on": "yes"}, {"advisories_tint_on": None}, {"advisories_tint_off": ["xx"]},
                {"advisories_tint_off": ["us", "us"]}, {"advisories_tint_off": ["us", "ca", "uk"]},
                {"advisories_tint_off": "uk"}, {"advisories_tint_off": None}):
        reply = await client.put("/api/settings", json=bad)
        assert reply.status == 400 and "advisories_tint_o" in await reply.text()
    settings = (await (await client.get("/api/state")).json())["settings"]
    assert settings["advisories_tint_on"] is True and settings["advisories_tint_off"] == ["us", "ca"]
    kept = Settings(home / "settings.json").values
    assert kept["advisories_tint_on"] is True and kept["advisories_tint_off"] == ["us", "ca"]


# ------------------------------------------------------------------ E-h the made-up advice

async def test_the_made_up_advice_shows_every_state_on_the_made_up_outlines():
    store = FakeAdvisories()
    await store.start()
    try:
        await asyncio.wait_for(_wait(lambda: all(source.fetched for source in store.sources)), 5)
        rows = {row["key"]: row["advice"] for row in store.listing()["rows"]}
    finally:
        await store.stop()
    assert len(rows) == 19
    assert rows["FI"]["us"]["whole"] == 3 and rows["FI"]["ca"]["whole"] == 3 and rows["FI"]["uk"]["whole"] == 1
    czechia = rows["CZ"]["us"]
    assert (czechia["level"], czechia["whole"], czechia["part"]) == (3, 2, 3)
    assert czechia["parts"][0] == ["Made-up mountains", 3, "Level 3: Reconsider Travel"]
    assert all(rows["RU"][gov]["whole"] == TOP for gov in ("us", "ca", "uk"))
    assert all(rows["NO"][gov]["whole"] == 1 for gov in ("us", "ca", "uk"))
    assert "NL" not in rows and "GR" not in rows
    outlines = json.loads(FAKE_OUTLINES.read_text(encoding="utf-8"))
    keys = {feature["properties"]["ISO_A2_EH"] for feature in outlines["features"]}
    assert set(rows) & keys == {"AU", "CZ", "FI", "FR", "NO", "RU", "ZA"}
    # Every column, from every government, carries both (an int 1-4 or None).
    for advice_of in rows.values():
        for column in advice_of.values():
            assert column["whole"] in (None, 1, 2, 3, 4) and column["part"] in (None, 1, 2, 3, 4)


def test_settings_from_before_have_the_tint_off(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"advisories_on": True}), encoding="utf-8")
    values = Settings(path).values
    assert values["advisories_tint_on"] is False and values["advisories_tint_off"] == []
    path.write_text(json.dumps({"advisories_tint_on": "yes", "advisories_tint_off": ["us", "us"]}), encoding="utf-8")
    values = Settings(path).values
    assert values["advisories_tint_on"] is False and values["advisories_tint_off"] == []


@pytest.mark.parametrize("value", [["uk"], ["us", "ca"]])
def test_a_good_choice_is_read_back(home, value):
    path = home / "settings.json"
    path.write_text(json.dumps({"advisories_tint_on": True, "advisories_tint_off": value}), encoding="utf-8")
    assert Settings(path).values["advisories_tint_off"] == value
