"""Disease outbreaks from more agencies (docs/ARCHITECTURE.md, "Disease
outbreaks"): TravelHealthPro's outbreak reports (the UK) and WHO's Disease
Outbreak News read, the same disease in the same country grouped across
the agencies, WHO off at start (the setting `hazards_opt_in`), each asked
politely and kept on disk.

No network: each agency is played by a stand-in server on 127.0.0.1. Every
report below is made up, in the shape of the real answers; only the disease
names of the table's tests are real names (they are what it matches).
"""

import asyncio
import json
from datetime import datetime, timezone
from email.utils import formatdate
from pathlib import Path

import pytest
from aiohttp import web

from engine import user_agent
from engine.cameras.base import SourceError
from engine.hazards import FAKE_OPT_IN_IDS, OPT_IN_IDS, HazardsStore, make_hazards
from engine.hazards import cdc, thp, who
from engine.hazards.base import HazardSource
from engine.hazards.diseases import DISEASES, disease_key, disease_of, normalise
from engine.hazards.fake import THP_REPORTS, WHO_NEWS
from engine.hazards.grouping import group_outbreaks
from engine.hazards.notices import REPORT_DAYS, place_words, sha_of
from engine.hazards.store import OUTBREAK_SYMBOLS_MOST
from engine.news.fetch import Fetcher

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc).timestamp()
HOUR = 3600.0
DAY = 24 * HOUR
LOCAL = ("127.0.0.1",)
LABELS = {"GR": (22.0, 39.0), "NO": (9.0, 61.0), "FI": (26.0, 64.0), "CU": (-79.0, 21.6), "XK": (20.9, 42.6),
          "TW": (121.0, 23.7), "CD": (23.6, -2.9), "KE": (37.8, 0.5), "NG": (8.0, 9.6), "MM": (96.0, 21.0),
          "HK": (114.2, 22.3), "MY": (102.0, 4.0), "LC": (-61.0, 13.9), "SA": (45.0, 24.0), "KN": (-62.7, 17.3)}
CDC_HOST = "https://wwwnc.cdc.gov/travel/notices"


# ------------------------------------------------------------------ made-up answers

def uk_item(title, when=NOW - DAY, words="Cases of a made-up illness were reported. See our made-up page."):
    day = when // DAY * DAY
    return (f"<item><title>{title}</title><description>{words}</description>"
            f"<pubDate>{formatdate(day, usegmt=True)}</pubDate></item>")


def uk_feed(*items, built=NOW) -> bytes:
    return ('<?xml version="1.0" encoding="UTF-8" ?><rss version="2.0"><channel><title>Made-up reports</title>'
            f"<link>https://reports.example/</link><lastBuildDate>{formatdate(built, usegmt=True)}</lastBuildDate>"
            f"{''.join(items)}</channel></rss>").encode("utf-8")


def who_item(number, title, when=NOW - DAY, override=None, words=None, name=None):
    stamp = datetime.fromtimestamp(when, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    don = f"2026-DON{number}"
    return {"DonId": don, "UrlName": name or don, "Title": title, "OverrideTitle": override or title,
            "UseOverrideTitle": override is not None, "PublicationDate": stamp, "LastModified": stamp,
            "Summary": words or "A made-up report.\r\nMore made-up words."}


def who_body(*items) -> bytes:
    return json.dumps({"@odata.context": "https://reports.example/$metadata", "value": list(items)}).encode("utf-8")


def cdc_item(level, title, slug, when=NOW - 2 * DAY):
    link = f"{CDC_HOST}/level{level}/{slug}"
    return (f"<item><title>Level {level} - {title}</title><description>Made up.</description><link>{link}</link>"
            f"<pubDate>{formatdate(when, usegmt=True)}</pubDate><guid>{link}</guid></item>")


def cdc_feed(*items) -> bytes:
    return ('<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Made-up</title>'
            f"<link>{CDC_HOST}</link>{''.join(items)}</channel></rss>").encode("utf-8")


# ------------------------------------------------------------------ diseases

def test_disease_words_are_written_plainly():
    assert normalise("  Crimean\u2013Congo H\u00e9morrhagic  Fever ") == "crimean congo hemorrhagic fever"
    assert normalise("Influenza A(H5N1)") == "influenza a h5n1"
    assert normalise("Nipah’s virus") == "nipahs virus" and normalise(None) == ""
    assert normalise("Fièvre") == "fievre"


def test_the_table_keys_each_disease_from_its_spellings():
    for key, spellings in DISEASES.items():
        assert all(disease_key(spelling) == key for spelling in spellings), key
    assert all(len(spellings) >= 1 for spellings in DISEASES.values())
    assert disease_key("Ebola disease caused by Bundibugyo virus") == disease_key("Ebola") == "ebola"
    assert disease_key("Circulating vaccine-derived poliovirus type 1") == disease_key("Polio") == "polio"
    assert disease_key("Middle East respiratory syndrome (MERS)") == disease_key("MERS-CoV") == "mers"
    assert disease_key("Influenza A(H5N1)") == disease_key("Avian influenza A(H5N1)") == "avian-flu-h5n1"
    assert disease_key("Clade Ib mpox") == disease_key("Mpox") == "mpox"
    assert disease_key("Chikungunya virus disease") == disease_key("Chikungunya") == "chikungunya"
    assert disease_key("Crimean-Congo Haemorrhagic Fever") == disease_key("Crimean-Congo hemorrhagic fever") == "cchf"
    # The agencies' own word orders and short forms, as each writes them.
    assert disease_key("Ebola Bundibugyo Virus Disease") == disease_key("Ebola Sudan Virus Disease") == "ebola"
    assert disease_key("Ebola Zaire Virus Disease") == "ebola"
    assert disease_key("Mpox clade Ib") == disease_key("Mpox clade I") == disease_key("Mpox clade II") == "mpox"
    assert disease_key("Nipah virus infection") == "nipah"
    assert disease_key("Circulating vaccine-derived poliovirus type 2 (cVDPV2)") == "polio"
    assert disease_key("Circulating vaccine-derived poliovirus type 1 (cVDPV1)") == "polio"
    assert disease_key("Circulating vaccine-derived poliovirus type 3 (cVDPV3)") == "polio"
    assert disease_key("Circulating vaccine-derived poliovirus type 3") == "polio"


def test_nothing_is_guessed():
    assert disease_key("Avian influenza") == "n:avian influenza"            # no subtype: never H5N1
    assert disease_key("Bird flu") == "n:bird flu"
    assert disease_key("Arboviral diseases (chikungunya, dengue, Zika)").startswith("n:arboviral diseases")
    assert disease_key("Example Fever") == disease_key("example  fever") == "n:example fever"
    assert disease_key("Example Fevers") != disease_key("Example Fever")    # no prefixes, no plurals
    assert disease_key("") is None and disease_key("  ") is None and disease_key(None) is None
    assert len(disease_key("Made-up " * 20)) <= 2 + 56


def test_each_agencys_disease_words():
    assert disease_of("cdc", "Example Fever in parts of Testland") == "Example Fever"
    assert disease_of("cdc", "Global Example Disease") == "Example Disease"
    assert disease_of("cdc", "Example Disease") == "Example Disease"
    assert disease_of("uk", "Example fever in Testland") == "Example fever"
    assert disease_of("uk", "Global Example in Testland") == "Global Example"
    assert disease_of("who", "Example virus disease - Testland") == "Example virus disease"
    assert disease_of("who", "Example virus disease caused by Sample virus- Testland, Otherland") == \
        "Example virus disease caused by Sample virus"
    assert disease_of("who", "Example syndrome (EXS) – Testland") == "Example syndrome (EXS)"
    assert disease_of("who", "Made-up - fever - Testland") == "Made-up - fever"         # the last dash
    assert disease_of("who", "Made-up-fever in Testland") == "Made-up-fever in Testland"  # no dash separator


# ------------------------------------------------------------------ places

def test_where_words_point_to_countries_or_not():
    assert place_words("Myanmar (Burma)")[2] == ["MM"]
    assert place_words("Hong Kong (China)")[2] == ["HK"]
    assert place_words("Borneo (Malaysia)")[2] == ["MY"]
    assert place_words("Caribbean Islands (France)") == ("unplaced", "Caribbean Islands (France)", [])
    assert place_words("Madeira (Portugal)")[0] == "unplaced"
    assert place_words("St Lucia")[2] == ["LC"] and place_words("St. Kitts and Nevis")[2] == ["KN"]
    assert place_words("Kingdom of Saudi Arabia")[2] == ["SA"]
    assert place_words("Global") == ("world", "Worldwide", [])
    assert place_words("Multi-country")[0] == "world" and place_words("Worldwide")[0] == "world"
    assert place_words("WHO African Region") == ("region", "WHO African Region", [])
    assert place_words("WHO Region of the Americas")[0] == "region"
    assert place_words("African Region") == ("region", "African Region", [])          # WHO's, without "WHO "
    assert place_words("Region of the Americas")[0] == "region"
    assert place_words("WHO Eastern Mediterranean Region")[0] == "region"
    assert place_words("Made-up Region")[0] == "unplaced"                                # only WHO's six
    assert place_words("Global situation") == ("world", "Worldwide", [])
    assert who.where_of("Cholera – Global situation")[0] == "world"
    assert who.where_of("Mpox – African Region")[0] == "region"
    assert who.where_of("Example virus disease - Region of the Americas")[0] == "region"
    assert place_words("2025") == ("unplaced", "2025", [])
    assert place_words("Democratic Republic of the Congo, Kenya and Nigeria")[2] == ["CD", "KE", "NG"]
    assert place_words("the Russian Federation")[2] == ["RU"] and place_words("USA")[2] == ["US"]
    assert place_words("DRC")[2] == ["CD"] and place_words("")[0] == "unplaced"
    assert who.where_of("Example Activities – 2025") == ("unplaced", "2025", [])
    assert who.where_of("No dash at all") == ("unplaced", "", [])


# ------------------------------------------------------------------ the UK's reader

def test_the_uk_reports_are_read():
    long_title = "Example " + "Made-up " * 10 + "Fever in Greece"
    body = uk_feed(uk_item("Example Fever in Greece", NOW - DAY), uk_item("Example Fever in Greece", NOW - 5 * DAY),
                   uk_item("Test Rash in Norway &amp; more", NOW - 2 * DAY), uk_item(long_title, NOW - 3 * DAY),
                   uk_item("Undated Fever in Finland").replace("<pubDate>", "<pubDate>not a date"),
                   uk_item("Old Fever in Finland", NOW - (REPORT_DAYS + 1) * DAY),
                   uk_item("Example Cough in Atlantis", NOW - 4 * DAY))
    cores, unreadable = thp.parse(body)
    assert unreadable == 1                                  # the one without a date that can be read
    by = {core["slug"]: core for core in cores}
    assert set(by) == {"example-fever-in-greece", "test-rash-in-norway-more", by[next(
        slug for slug in by if slug.startswith("example-made-up"))]["slug"], "old-fever-in-finland",
        "example-cough-in-atlantis"}
    assert by["example-fever-in-greece"]["time"] == NOW // DAY * DAY - DAY        # the newer of the two
    long_slug = next(slug for slug in by if slug.startswith("example-made-up"))
    assert len(long_slug) == thp.SLUG_MOST and long_slug[-9] == "-"
    assert all(core["link"] == thp.PAGE and core["level"] is None for core in cores)
    notices, symbols, counts = thp.ThpOutbreaks().place(cores, LABELS, unreadable, NOW)
    assert counts["older"] == 1 and counts["unplaced"] == 2 and counts["unreadable"] == 1     # Atlantis, "& more"
    greece = notices["h:thp-outbreaks:example-fever-in-greece"]
    assert (greece["level"], greece["levels"], greece["level_words"], greece["agency"]) == (None, 0, "", "uk-thp")
    assert greece["agency_name"] == "TravelHealthPro (UK)" and greece["credit"] == "TravelHealthPro (NaTHNaC, UK)"
    assert (greece["disease"], greece["disease_key"], greece["cite"]) == ("Example Fever", "n:example fever", None)
    assert greece["where"] == "Greece" and greece["countries"] == ["GR"] and greece["site"] == "travelhealthpro.org.uk"
    symbol = symbols["h:thp-outbreaks:example-fever-in-greece.GR"]
    assert symbol["level"] is None and symbol["also"] == [] and symbol["facts"] == [["TravelHealthPro (UK)",
                                                                                     "Gives no level"]]
    assert "h:thp-outbreaks:old-fever-in-finland" not in notices
    assert notices["h:thp-outbreaks:example-cough-in-atlantis"]["scope"] == "unplaced"


def test_a_new_build_time_alone_is_the_same_answer():
    one = uk_feed(uk_item("Example Fever in Greece"), built=NOW)
    two = uk_feed(uk_item("Example Fever in Greece"), built=NOW + HOUR)
    assert one != two and sha_of(thp.parse(one)[0]) == sha_of(thp.parse(two)[0])
    three = uk_feed(uk_item("Example Fever in Greece", words="New made-up words."))
    assert sha_of(thp.parse(three)[0]) != sha_of(thp.parse(one)[0])


def test_what_is_not_the_uk_feed_is_refused():
    with pytest.raises(SourceError, match="not the outbreak reports feed"):
        thp.parse(b'{"value": []}')
    with pytest.raises(SourceError, match="declares entities"):
        thp.parse(b'<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "b">]><rss><channel><item>&a;</item></channel></rss>')
    assert thp.ThpOutbreaks.max_bytes == 256 * 1024 and thp.ThpOutbreaks.opt_in is False


# ------------------------------------------------------------------ WHO's reader

def test_the_who_news_is_read():
    words = ("<p>Example fever is spreading in a made-up place.</p>\r\n" + "Made-up teams are on the ground. " * 12
             + "The end.")
    body = who_body(
        who_item(901, "Example Fever, Greece", NOW - DAY, override="Example Fever - Greece", words=words),
        who_item(900, "Example Fever- Greece", NOW - 9 * DAY),
        who_item(902, "Made-up Pox - Kosovo and Taiwan", NOW - 2 * DAY),
        who_item(903, "Test Cough - Global", NOW - 3 * DAY),
        who_item(904, "Old Chills - Finland", NOW - (REPORT_DAYS + 2) * DAY),
        who_item(905, "Words - Finland", NOW - DAY, name="made-up-words---finland"),
        {**who_item(906, "Bad id - Finland"), "DonId": "DON906"},
        {**who_item(907, "Bad name - Finland"), "UrlName": "../elsewhere"},
        {**who_item(908, "No date - Finland"), "PublicationDate": "soon"},
        who_item(909, "Example Activities – 2025", NOW - DAY),
        "not an item")
    cores, unreadable = who.parse(body)
    assert unreadable == 4                                  # the yearly report (909) is left out, not counted
    by = {core["slug"]: core for core in cores}
    assert set(by) == {"2026-don901", "2026-don900", "2026-don902", "2026-don903", "2026-don904", "2026-don905"}
    first = by["2026-don901"]
    assert first["title"] == "Example Fever - Greece"                       # OverrideTitle, as asked
    assert first["link"] == "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON901"
    assert "<p>" not in first["summary"] and len(first["summary"]) <= 300 and first["summary"].endswith(".")
    assert by["2026-don905"]["link"].endswith("/item/made-up-words---finland")
    notices, symbols, counts = who.WhoDon().place(cores, LABELS, unreadable, NOW)
    assert counts["folded"] == 1 and counts["older"] == 1 and counts["list_only"] == 1
    assert "h:who-don:2026-don900" not in notices                             # folded into the newer report
    greece = notices["h:who-don:2026-don901"]
    assert greece["cite"] == first["link"] and greece["level"] is None and greece["levels"] == 0
    assert greece["credit"] == "WHO Disease Outbreak News" and greece["agency_name"] == "WHO"
    assert greece["disease_key"] == "n:example fever" and greece["countries"] == ["GR"]
    assert notices["h:who-don:2026-don902"]["countries"] == ["XK", "TW"]
    assert symbols["h:who-don:2026-don902.XK"]["place"] == "Kosovo"         # a name the built-in names leave out
    assert notices["h:who-don:2026-don903"]["scope"] == "world"
    assert set(symbols) == {"h:who-don:2026-don901.GR", "h:who-don:2026-don902.XK", "h:who-don:2026-don902.TW",
                            "h:who-don:2026-don905.FI"}


def test_what_is_not_the_who_list_is_refused():
    for body in (b"[]", b"{}", b'{"value": 3}', b"<html></html>", b"\xff\xfe"):
        with pytest.raises(SourceError, match="not the outbreak news list"):
            who.parse(body)
    assert who.parse(who_body()) == ([], 0)
    assert who.WhoDon.opt_in is True and who.WhoDon.max_bytes == 1024 * 1024
    assert who.URL == ("https://www.who.int/api/news/diseaseoutbreaknews?$select=DonId,UrlName,Title,OverrideTitle,"
                       "UseOverrideTitle,PublicationDate,LastModified,Summary&$orderby=PublicationDate%20desc&$top=20")


# ------------------------------------------------------------------ grouping

class Held:
    """A source's notices and symbols, as the store sees them."""

    def __init__(self, notices, symbols):
        self.notices, self.items = notices, symbols


def three_agencies():
    cdc_notices, cdc_symbols, _ = cdc.read(cdc_feed(cdc_item(4, "Example Fever in parts of Greece", "fever-greece"),
                                                    cdc_item(2, "Made-up Pox in Finland and Norway", "pox")), LABELS)
    uk_cores, _ = thp.parse(uk_feed(uk_item("Example Fever in Greece"), uk_item("Made-up Pox in Norway"),
                                    uk_item("Test Rash in Cuba")))
    uk = Held(*thp.ThpOutbreaks().place(uk_cores, LABELS, 0, NOW)[:2])
    midnight = NOW // DAY * DAY - DAY                                    # the UK's date: one time for all three
    who_cores, _ = who.parse(who_body(who_item(901, "Example Fever - Greece", midnight),
                                      who_item(902, "Test Rash - Cuba", midnight)))
    world = Held(*who.WhoDon().place(who_cores, LABELS, 0, NOW)[:2])
    return Held(cdc_notices, cdc_symbols), uk, world


def test_the_same_disease_in_the_same_country_is_one_symbol():
    first, uk, world = three_agencies()
    shown, by_notice = group_outbreaks([first, uk, world])
    by = {record["id"]: record for record in shown}
    greece = by["h:cdc-notices:fever-greece.GR"]
    assert greece["also"] == ["h:thp-outbreaks:example-fever-in-greece", "h:who-don:2026-don901"]
    assert greece["level"] == 4 and "h:thp-outbreaks:example-fever-in-greece.GR" not in by
    assert by["h:cdc-notices:pox.NO"]["also"] == ["h:thp-outbreaks:made-up-pox-in-norway"]
    assert by["h:cdc-notices:pox.FI"]["also"] == []
    cuba = by["h:thp-outbreaks:test-rash-in-cuba.CU"]                       # no level: the UK leads (agency order)
    assert cuba["level"] is None and cuba["also"] == ["h:who-don:2026-don902"]
    assert len(shown) == 4
    assert by_notice["h:thp-outbreaks:made-up-pox-in-norway"] == ["h:cdc-notices:pox.NO"]
    assert by_notice["h:who-don:2026-don901"] == ["h:cdc-notices:fever-greece.GR"]
    assert by_notice["h:cdc-notices:pox"] == ["h:cdc-notices:pox.FI", "h:cdc-notices:pox.NO"]
    # What the sources hold is untouched.
    assert first.items["h:cdc-notices:fever-greece.GR"]["also"] == []
    # CDC switched off: the UK leads Greece, with its own symbol's id.
    shown, _ = group_outbreaks([uk, world])
    by = {record["id"]: record for record in shown}
    assert by["h:thp-outbreaks:example-fever-in-greece.GR"]["also"] == ["h:who-don:2026-don901"]
    # One member per agency: the newer of two CDC notices of one disease in one country at the same level.
    two, symbols, _ = cdc.read(cdc_feed(cdc_item(2, "Example Fever in Greece", "old-fever", NOW - 9 * DAY),
                                        cdc_item(2, "Example fever in Greece", "new-fever", NOW - DAY)), LABELS)
    shown, by_notice = group_outbreaks([Held(two, symbols), uk])
    assert [record["id"] for record in shown if record["id"].endswith(".GR")] == ["h:cdc-notices:new-fever.GR"]
    assert by_notice["h:cdc-notices:old-fever"] == ["h:cdc-notices:new-fever.GR"]


def test_an_agencys_highest_level_leads_never_its_newest():
    # CDC's Level 4 is older than its Level 2 of the same disease in the same country: the Level 4 leads.
    two, symbols, _ = cdc.read(cdc_feed(cdc_item(4, "Example Fever in Greece", "grave-fever", NOW - 9 * DAY),
                                        cdc_item(2, "Example fever in Greece", "milder-fever", NOW - DAY)), LABELS)
    _, uk, _ = three_agencies()
    shown, by_notice = group_outbreaks([Held(two, symbols), uk])
    greece = [record for record in shown if record["id"].endswith(".GR")]
    assert [record["id"] for record in greece] == ["h:cdc-notices:grave-fever.GR"]
    assert greece[0]["level"] == 4 and greece[0]["also"] == ["h:thp-outbreaks:example-fever-in-greece"]
    assert by_notice["h:cdc-notices:milder-fever"] == ["h:cdc-notices:grave-fever.GR"]


def test_cdc_ebola_groups_with_the_uk_and_who():
    # CDC's own word order ("Ebola Bundibugyo Virus Disease"), its Level 4 for parts of a country older than
    # its Level 2: one symbol, CDC's Level 4 leading, the UK and WHO under "Also reported by".
    title = "Ebola Bundibugyo Virus Disease in Ituri and Nord-Kivu Provinces of the Democratic Republic of the Congo"
    first, symbols, _ = cdc.read(cdc_feed(cdc_item(4, title, "ebola-provinces", NOW - 9 * DAY),
                                          cdc_item(2, "Ebola Bundibugyo Virus Disease in DRC", "ebola-drc", NOW - DAY)),
                                 LABELS)
    assert first["h:cdc-notices:ebola-provinces"]["disease_key"] == "ebola"
    assert first["h:cdc-notices:ebola-provinces"]["countries"] == ["CD"]
    uk = Held(*thp.ThpOutbreaks().place(thp.parse(uk_feed(uk_item("Ebola disease in DRC")))[0], LABELS, 0, NOW)[:2])
    world = Held(*who.WhoDon().place(who.parse(who_body(who_item(
        903, "Ebola disease caused by Bundibugyo virus - Democratic Republic of the Congo")))[0], LABELS, 0, NOW)[:2])
    shown, by_notice = group_outbreaks([Held(first, symbols), uk, world])
    congo = [record for record in shown if record["id"].endswith(".CD")]
    assert [record["id"] for record in congo] == ["h:cdc-notices:ebola-provinces.CD"]
    assert congo[0]["also"] == ["h:thp-outbreaks:ebola-disease-in-drc", "h:who-don:2026-don903"]
    assert by_notice["h:cdc-notices:ebola-drc"] == ["h:cdc-notices:ebola-provinces.CD"]


def test_a_disease_without_words_is_never_grouped():
    first, uk, _ = three_agencies()
    for notice in uk.notices.values():
        notice["disease_key"] = None
    shown, _ = group_outbreaks([first, uk])
    assert "h:thp-outbreaks:example-fever-in-greece.GR" in {record["id"] for record in shown}


async def test_the_store_groups_rewrites_the_symbols_and_cuts_after_grouping():
    first, uk, world = three_agencies()

    class Source(HazardSource):
        def __init__(self, source_id, held, opt_in=False):
            super().__init__()
            self.id, self.label, self.opt_in = source_id, source_id, opt_in
            self.notices, self.items = held.notices, held.items

    sources = [Source("cdc-notices", first), Source("thp-outbreaks", uk), Source("who-don", world, True)]
    store = HazardsStore(sources, clock=lambda: NOW)
    hazards, _, notices = store._picture(NOW)
    assert "h:who-don:2026-don902" not in {notice["id"] for notice in notices}           # WHO is opt-in: off
    assert {record["id"]: record["also"] for record in hazards}["h:cdc-notices:fever-greece.GR"] == [
        "h:thp-outbreaks:example-fever-in-greece"]
    store.set_opt_in(["who-don"])
    hazards, _, notices = store._picture(NOW)
    by = {notice["id"]: notice for notice in notices}
    assert by["h:who-don:2026-don901"]["symbols"] == ["h:cdc-notices:fever-greece.GR"]
    assert by["h:thp-outbreaks:made-up-pox-in-norway"]["symbols"] == ["h:cdc-notices:pox.NO"]
    assert [notice["agency"] for notice in notices if notice["time"] == notices[0]["time"]] == ["uk-thp"] * 3 + [
        "who"] * 2                                                       # the newest first, then agency order
    store.set_switches(["cdc-notices"])
    hazards, _, notices = store._picture(NOW)
    assert "h:thp-outbreaks:example-fever-in-greece.GR" in {record["id"] for record in hazards}
    # The cut comes after grouping, the levelled first.
    many = {f"h:who-don:2026-don{number}.GR": {**world.items["h:who-don:2026-don901.GR"], "notice": None,
                                               "id": f"h:who-don:2026-don{number}.GR"} for number in range(400)}
    sources[2].items = many
    store.set_switches([])
    hazards, _, _ = store._picture(NOW)
    outbreaks = {record["id"] for record in hazards if record["kind"] == "outbreak"}
    assert len(outbreaks) == OUTBREAK_SYMBOLS_MOST
    assert {"h:cdc-notices:fever-greece.GR", "h:cdc-notices:pox.FI", "h:cdc-notices:pox.NO"} <= outbreaks


# ------------------------------------------------------------------ stand-ins

class StandIn:
    def __init__(self):
        self.uk = uk_feed(uk_item("Example Fever in Greece"), uk_item("Made-up Pox in Norway"))
        self.who = who_body(who_item(901, "Example Fever - Greece"))
        self.status: int | None = None
        self.headers: dict = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        if self.status:
            return web.Response(status=self.status, headers=self.headers)
        if request.path.startswith("/rss"):
            return web.Response(body=self.uk, content_type="application/xml")
        return web.Response(body=self.who, content_type="application/json")


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


class Shapes:
    def __init__(self):
        self.by_key = {key: {"label": list(point)} for key, point in LABELS.items()}


async def load_shapes():
    return Shapes()


def uk_source(service, folder=None):
    source = thp.ThpOutbreaks(folder, load_shapes)
    source.url = f"{service.base}/rss-outbreaks.php"
    source.hosts = LOCAL
    return source


def who_source(service, folder=None):
    source = who.WhoDon(folder, load_shapes)
    source.url = service.base + who.URL.split("www.who.int", 1)[1]
    source.hosts = LOCAL
    return source


async def wait_for(check, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(0.01)


# ------------------------------------------------------------------ opt-in and pacing

async def test_who_is_asked_only_once_switched_on(service, fetcher):
    uk, world = uk_source(service), who_source(service)
    store = HazardsStore([uk, world], fetcher=fetcher, switched_off=[], clock=Clock())
    await store.start()
    try:
        await wait_for(lambda: store.status()[0]["state"] == "live")
        await asyncio.sleep(0.2)
        assert [request.path for request in service.seen] == ["/rss-outbreaks.php"]
        entries = {entry["id"]: entry for entry in store.status()}
        assert entries["who-don"]["state"] == "off" and entries["who-don"]["enabled"] is False
        assert entries["who-don"]["opt_in"] is True and entries["thp-outbreaks"]["opt_in"] is False
        assert entries["thp-outbreaks"]["licence"] == "Open Government Licence v3.0"
        assert entries["thp-outbreaks"]["licence_link"] == thp.LICENCE_LINK and "licence" not in entries["who-don"]
        assert "Open Government Licence v3.0" in entries["thp-outbreaks"]["credit_detail"]
        assert "private study" in entries["who-don"]["credit_detail"] and "private study" in entries["who-don"]["label"]
        store.set_opt_in(["who-don"])
        await wait_for(lambda: store.status()[1]["state"] == "live")
        request = service.seen[-1]
        assert request.raw_path == ("/api/news/diseaseoutbreaknews?$select=DonId,UrlName,Title,OverrideTitle,"
                                    "UseOverrideTitle,PublicationDate,LastModified,Summary&$orderby=PublicationDate"
                                    "%20desc&$top=20")
        assert request.headers["User-Agent"] == user_agent() and request.headers["Accept"] == "application/json"
        listing = store.listing()
        greece = next(record for record in listing["hazards"] if record["id"].endswith(".GR"))
        assert greece["id"] == "h:thp-outbreaks:example-fever-in-greece.GR"
        assert greece["also"] == ["h:who-don:2026-don901"]
        assert store.open_address("h:who-don:2026-don901") == \
            "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON901"     # WHO's article
        store.set_opt_in([])
        assert all(notice["agency"] != "who" for notice in store.listing()["outbreaks"])
    finally:
        await store.stop()


async def test_each_new_agency_every_6_hours_with_its_back_off(service, fetcher):
    clock = Clock()
    uk, world = uk_source(service), who_source(service)
    store = HazardsStore([uk, world], fetcher=fetcher, clock=clock, switched_on=["who-don"])
    store._task = object()
    try:
        for source in (uk, world):
            await store._poll(source)
            assert source.due_at() == clock.now + 6 * HOUR and source.reads == 1
        service.uk = uk_feed(uk_item("Example Fever in Greece"), uk_item("Made-up Pox in Norway"), built=NOW + 9)
        clock.now += 6 * HOUR
        await store._poll(uk)                               # a new build time only: not placed again
        assert uk.reads == 1 and len(service.seen) == 3
        service.status = 500
        pauses = []
        for _ in range(7):
            await store._poll(world)
            pauses.append(world.due_at() - clock.now)
        assert pauses == [900, 1800, 3600, 7200, 14400, 6 * HOUR, 6 * HOUR]
        assert store._state(world)[0] == "stale" and len(world.notices) == 1
        service.status, service.headers = 429, {"Retry-After": "7200"}
        await store._poll(uk)
        assert uk.due_at() - clock.now == 7200
        service.status, service.headers = 503, {"Retry-After": str(int(30 * HOUR))}
        await store._poll(uk)
        assert uk.due_at() - clock.now <= 6 * HOUR                   # honoured up to 6 hours
        service.status = None
        service.uk = b"<rss><channel><item>" + b"x" * (300 * 1024) + b"</item></channel></rss>"
        clock.now = uk.due_at()
        await store._poll(uk)
        assert uk.problem.startswith("the answer is larger than")
    finally:
        store._task = None


async def test_a_report_grown_too_old_leaves_while_the_agency_fails(service, fetcher):
    clock = Clock()
    uk = uk_source(service)
    store = HazardsStore([uk], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(uk)
        assert len(uk.notices) == 2 and len(store.listing()["outbreaks"]) == 2
        service.status = 500
        clock.now = NOW + (REPORT_DAYS + 2) * DAY
        await store._poll(uk)
        assert uk.problem and uk.notices == {} and uk.items == {}
        assert store.listing()["outbreaks"] == []
    finally:
        store._task = None


async def test_each_agency_keeps_its_last_good_list(service, fetcher, tmp_path):
    folder = tmp_path / "hazards"
    clock = Clock()
    uk, world = uk_source(service, folder), who_source(service, folder)
    store = HazardsStore([uk, world], fetcher=fetcher, clock=clock, switched_on=["who-don"])
    store._task = object()
    try:
        await store._poll(uk)
        await store._poll(world)
    finally:
        store._task = None
    for name, count in (("thp-outbreaks.json", 2), ("who-don.json", 1)):
        kept = json.loads((folder / name).read_text(encoding="utf-8"))
        assert kept["format"] == 1 and kept["read"] == NOW and len(kept["notices"]) == count
        assert len(kept["sha256"]) == 64 and "lastBuildDate" not in (folder / name).read_text(encoding="utf-8")
    asked = len(service.seen)
    clock.now = NOW + 2 * HOUR
    again_uk, again_who = uk_source(service, folder), who_source(service, folder)
    store = HazardsStore([again_uk, again_who], fetcher=fetcher, clock=clock, switched_on=["who-don"])
    await store.start()
    try:
        await wait_for(lambda: len(store.listing()["outbreaks"]) == 3)
        assert len(service.seen) == asked and again_who.notices["h:who-don:2026-don901"]["cite"].startswith("http")
    finally:
        await store.stop()
    (folder / "who-don.json").write_text(json.dumps({"format": 1, "read": NOW, "notices": [
        {"slug": "2026-don1", "level": 2, "title": "x", "summary": "", "time": NOW, "named": [], "named_more": 0,
         "link": "https://elsewhere.example/item/2026-DON1"}]}), encoding="utf-8")
    damaged = who_source(service, folder)
    assert await damaged.prepare(NOW) is False and damaged.notices == {}
    (folder / "thp-outbreaks.json").write_text("{not json", encoding="utf-8")
    broken = uk_source(service, folder)
    assert await broken.prepare(NOW) is False and broken.notices == {}


async def test_the_opt_in_setting(start):
    assert OPT_IN_IDS == ("who-don",) and FAKE_OPT_IN_IDS == ("fake-who",)
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["hazards_opt_in"] == []
    for good in ({"hazards_opt_in": ["who-don"]}, {"hazards_opt_in": ["fake-who"]}, {"hazards_opt_in": []},
                 {"hazards_off": ["thp-outbreaks", "who-don", "fake-thp", "fake-who"]}):
        assert (await client.put("/api/settings", json=good)).status == 200, good
    for bad in ({"hazards_opt_in": ["cdc-notices"]}, {"hazards_opt_in": ["who"]}, {"hazards_opt_in": "who-don"},
                {"hazards_opt_in": ["who-don", "who-don"]}, {"hazards_opt_in": [3]}):
        assert (await client.put("/api/settings", json=bad)).status == 400, bad


# ------------------------------------------------------------------ --source fake

async def test_every_agency_has_made_up_reports(start):
    client = await start(source="fake")
    store = client.engine.hazards
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: len(store.listing()["outbreaks"]) == 13, timeout=8)
    listing = store.listing()
    agencies = [notice["agency"] for notice in listing["outbreaks"]]
    assert agencies.count("cdc") == 8 and agencies.count("uk-thp") == len(THP_REPORTS) - 1 and "who" not in agencies
    greece = next(record for record in listing["hazards"] if record["id"] == "h:fake-outbreaks:example-fever-greece.GR")
    assert greece["also"] == ["h:fake-thp:example-fever-in-greece"]
    netherlands = next(record for record in listing["hazards"] if record["id"].endswith(".NL"))
    assert netherlands["level"] is None and netherlands["also"] == []
    entry = next(entry for entry in store.status() if entry["id"] == "fake-who")
    assert entry["state"] == "off" and entry["opt_in"] is True
    assert (await client.put("/api/settings", json={"hazards_opt_in": ["fake-who"]})).status == 200
    await wait_for(lambda: len(store.listing()["outbreaks"]) == 18, timeout=8)
    listing = store.listing()
    greece = next(record for record in listing["hazards"] if record["id"] == "h:fake-outbreaks:example-fever-greece.GR")
    assert greece["also"] == ["h:fake-thp:example-fever-in-greece", "h:fake-who:2026-don901"]
    by = {notice["id"]: notice for notice in listing["outbreaks"]}
    assert "h:fake-who:2026-don900" not in by                          # folded into the newer report
    assert by["h:fake-who:2026-don903"]["scope"] == "world" and by["h:fake-who:2026-don904"]["scope"] == "region"
    assert by["h:fake-who:2026-don905"]["scope"] == "unplaced"
    assert by["h:fake-who:2026-don901"]["cite"] == \
        "https://hazards.example/emergencies/disease-outbreak-news/item/2026-DON901"
    assert by["h:fake-outbreaks:global-example-disease"]["named_keys"][:3] == ["FI", "XK", "TW"]
    assert by["h:fake-who:2026-don905"]["where"] == "Example Island" and "h:fake-who:2026-don906" not in by
    assert len(WHO_NEWS) == 7 and client.engine.news.fetcher.requests == 0
    assert (await client.post("/api/open", json={"hazard": "h:fake-thp:test-rash-in-netherlands"})).status == 204
    assert store.opened[-1] == "https://hazards.example/outbreaks"
    assert (await client.post("/api/open", json={"hazard": "h:fake-who:2026-don902"})).status == 204
    assert store.opened[-1] == "https://hazards.example/emergencies/disease-outbreak-news/item/2026-DON902"


def test_live_has_the_three_agencies_in_order():
    store = make_hazards("live", type("News", (), {"fetcher": Fetcher()})())
    ids = [source.id for source in store.sources]
    assert ids[-3:] == ["cdc-notices", "thp-outbreaks", "who-don"]
    assert not store.enabled(store.sources[-1]) and store.enabled(store.sources[-2])
    opted = make_hazards("live", type("News", (), {"fetcher": Fetcher()})(), switched_on=["who-don"])
    assert opted.enabled(opted.sources[-1])


def test_the_0_3_35_whats_new_entry_tells_of_the_agencies():
    # Later versions go on top; this round's entry stays, with its day.
    path = Path(__file__).resolve().parents[2] / "engine" / "data" / "whats-new.json"
    entries = json.loads(path.read_text(encoding="utf-8"))
    entry = next(entry for entry in entries["notes"] if entry["version"] == "0.3.35")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-16" and "TravelHealthPro" in words and "WHO" in words
    assert "private study" in words and "Also reported by" in words and "country's card" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")
