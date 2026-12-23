"""The aiohttp application: the page, the API, the websocket and the map packs.

Besides the feeds of ships and planes it holds the camera store
(engine/cameras, layer "cameras"), the weather readout and the weather under the pointer (weather.py, layer
"weather"), the news (engine/news, layer "news"), the market figures
(engine/markets, layer "markets"), the motor races (engine/races, layer
"races"), the natural hazards (engine/hazards, layer "hazards"), the government
travel advice (engine/advisories, layer "advisories"), the weather maps (wxmaps.py, layers "temperature", "rain" and
"wind"; wxradar.py, layer "radar"), the From satellites layers (engine/fromspace, layers "clouds", "fires", "ash"
and "aurora"),
the photo look-up for the details
panel (photos.py), the notes of each version (whatsnew.py, "What's new"), the search of the top strip (search.py), the city
lights of Day and night (lights.py, from the place lists), the country
outlines (countries.py, from the place lists' Natural Earth file or the app's own copy) and the
Favourites (engine/favourites: the starred ships and planes, and where each was seen while the app ran,
from what it already receives). The user's
own keys (keys.py) never leave it: the Settings panel can send a key in, and
nothing ever sends one back (keytest.py tests one; storage.py, placejob.py
and the Map library's mapcatalog.py and mapjob.py are the panel's Data tab).

See docs/ARCHITECTURE.md for every route and message. One Engine object holds
all the state; `serve` runs it on a socket until told to stop.
"""

import asyncio
import hmac
import json
import logging
import math
import os
import re
import shutil
import socket
import sqlite3
import threading
import time
import webbrowser
from datetime import date as datetime_date, timedelta
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import WSCloseCode, WSMsgType, web

from . import PROJECT_URL, __version__
from . import keytest
from .cameras import CameraSource, CameraStore, all_sources
from .cameras.fake import FakeCameras
from .cameras.links import why_not
from .cameras.sources import windy
from .config import WINDOW_DIST, Settings, data_home
from .destination import DestinationReader
from .favourites import Favourites
from .favourites import exchange as favourites_exchange
from .favourites import EXPORT_TYPES as FAVOURITE_EXPORT_TYPES
from .favourites import TRIPS_LIMIT as FAVOURITE_TRIPS_LIMIT
from .favourites.trips import TRIPS_MOST as FAVOURITE_TRIPS_MOST
from .favourites import FILE_BOX_WORDS
from .favourites import SWEEP_S as FAVOURITES_SWEEP_S
from .keys import (BY_NAME as KEY_NAMES, KNOWN as KNOWN_KEYS, Keys, KeysFileUnreadable, key_shape_ok,
                   load_keys, read_keys_file, save_keys)
from .markets import RANGES as MARKET_RANGES, make_markets
from .markets.base import BY_ID as MARKET_FIGURES
from .markets.fake import TEST_MODES as MARKET_TEST_MODES
from .news import make_news
from .news.area import area_keywords, bbox_problem
from .news.fake import CROWD_MOST as NEWS_CROWD_MOST, TEST_KINDS as NEWS_TEST_KINDS
from .news.busiest import Busiest
from .news.model import ID_PATTERN as NEWS_ID, TAG_IDS as NEWS_TAGS
from .news.places import load_places as builtin_places
from .news.store import busiest_off, world_off
from .news.worldtoday import WorldPlaces
from .news.readmarks import ReadMarks
from .news import watched as watched_areas
from .news.watched import AREA_ID, Watcher, WatchedAreas
from .news.tldr import Gone as TldrGone, NotOffered as TldrNotOffered, make_tldr
from .news.tldr.ollama import loopback_base
from . import mapcatalog
from . import mapjob
from . import serverlink
from .mapserver import MapServer
from .mapjob import MapJobs
from .packs import (file_response, is_reparse, list_packs, plates_pack, resolve_inside, satellite_pack, seabed_pack,
                    street_pack, terrain_pack)
from .photos import NOT_FOUND, make_photos
from .hazards import ID_PATTERN as HAZARD_ID, make_hazards
from .fromspace import LAYERS as SPACE_LAYERS, SpaceBusy, make_fromspace
from .fromspace.fake import MODES as SPACE_TEST_MODES
from .advisories import ID_PATTERN as ADVISORY_ID, make_advisories
from .briefing import (AreaOpenRun, AreaSummaries, BriefingBusy, BriefingService, DailyRun, Held as BriefingHeld,
                       SummaryBusy, on_mains)
from .briefing import summaries as area_summaries
from .briefing.area import AreaInput, PressItem, area_points
from .briefing.facts import LAYERS as BRIEFING_LAYERS, local_day as briefing_day, piece as briefing_piece
from .briefing.folder import KEEP_DAYS as BRIEFING_KEEP_DAYS
from .briefing.places import BusyWhere
from .briefing.press import CANDIDATES_MOST as BRIEFING_PRESS_MOST
from .news.busiest import counted as busy_counted, snapshot as busy_snapshot
from . import infra
from .countries import countries_answer
from .countrycard import CountryShapes, country_card
from .countryfacts import KEY as COUNTRY_KEY, LICENCE_LINK as COUNTRY_LICENCE_LINK, make_country_facts
from .lights import lights_answer
from .placedb import none_state as no_places, open_places
from .placejob import PlaceJobs
from .placesearch import PlaceSearch
from .policy import WORKER_FILES, WORKER_POLICY, page_policy
from .races import make_races
from .races.base import ID_PATTERN as RACE_ID
from .races.tracks import TRACK_WAIT_SECONDS, answer as track_answer
from .protocol import (BUSIEST_KEY, CAMERA_FIRST_ZOOM, CAMERA_MIN_ZOOM, I_CLS, I_COURSE, I_ID, I_KIND, I_LAT, I_LON, I_NAME, I_PLANE_SHAPE, I_SPEED,
                       I_TS, KIND_PLANE, KIND_SHIP, LAYERS, MARKETS_PUSH_SECONDS, NEWS_GROUPS, NEWS_LIMIT, NEWS_PUSH_SECONDS,
                       NEWS_READ_MOST, PROTOCOL_VERSION, RACES_PUSH_SECONDS, HAZARDS_PUSH_SECONDS, ADVISORIES_PUSH_SECONDS,
                       SPACE_PUSH_SECONDS, plane_types,
                       STANDINGS_PUSH_SECONDS,
                       ship_types)
from .search import LIMIT_DEFAULT, LIMIT_MAX, Q_MAX, Search
from .sources import make_sources, planefacts
from .sources.fake import fake_airline_names
from .sources.openwaters import OpenWaters
from .storage import CLEARABLE, clear_camera_lists, folder_words, storage as storage_of, windows_size
from .install import icon_path
from .updates import (SAID_ASK_MAP, SAID_ASK_PLACES, SAID_NOT_WITH_NONE, SAID_NOTHING_NEWER, SAID_TOO_SOON,
                      STATE_FILE as UPDATE_STATE_FILE, UpdateCheck)
from .whatsnew import is_newer as version_is_newer, load_notes, resolve_seen
from .weather import cell_of, make_weather
from .wxmaps import AHEAD_MOST, STEP_HOURS, make_wxmaps
from .wxmaps import LAYERS as WX_FIELDS
from .wxradar import RadarBusy, make_radar
from .wxtiles import LAYERS as WX_LAYERS
from .world import World

log = logging.getLogger(__name__)

# The version the made-up note of an update that did not happen names (--source fake, POST /api/test/update).
FAKE_FAILED_VERSION = "9.9.9"

COOKIE = "maats"
BROADCAST_SECONDS = 0.25
# The type tree of the ship filter, the same for every answer of GET /api/state.
SHIP_TYPES = ship_types()
# The plane filter's type families, the same for every answer (docs/ARCHITECTURE.md, "Plane filters").
PLANE_TYPES = plane_types()
# The most camera markers one answer carries; "more" says when there were more.
CAMERA_LIMIT = 500
# "Cameras near" in a ship's or plane's details: how far, and how many.
NEAR_KM = 10.0
NEAR_LIMIT = 5
# Cameras that stand on one spot (several views from one mast) are drawn as
# one marker; a camera's record names the others. How near counts as one spot.
SAME_PLACE_KM = 0.016
SAME_PLACE_LIMIT = 24
# A window that takes longer than this to accept a message has hung; it is
# dropped rather than allowed to hold everything up.
SEND_TIMEOUT_SECONDS = 5.0
# On the way out, how long a request still being answered may take.
SHUTDOWN_SECONDS = 2.0
# How long the details panel waits for a feed's description of an object.
DESCRIBE_SECONDS = 10.0
# Detail rows that are about one feed's own report of an object. They are shown
# when that feed's report is the one on the map, never borrowed from another feed.
OWN_REPORT_ROWS = ("Heard through", "Ship details reported", "Position from")
CREDIT_ROW = "Data credit"

# ------------------------------------------- the Settings panel (its section)
# Every route of the panel needs this header (another site's page could send
# it only after a CORS preflight, which the engine never answers).
PAGE_HEADER = "X-MAATS-Page"
OPENWATERS_TOKEN, WINDY_WEBCAMS = "openwaters_token", windy.KEY_NAME
MAATS_SERVER = serverlink.KEY_NAME      # Server maps: the map pass of the user's own MAATS server
TEST_GAP_SECONDS = 30.0         # one test per key name per 30 s, whoever asked
# The fixed addresses POST /api/open {"link": ...} may open; nothing else. (And
# "release": the page of the newest release the update check holds, only
# under the project's releases; see "Installing", "Knowing about updates".)
LINKS = {"windy-keys": "https://api.windy.com/keys", "openwaters-token": "https://openwaters.io/ais/",
         "project": PROJECT_URL,
         # The first-open tour's "Get an Open Waters token" (docs/ARCHITECTURE.md, "The first-open tour").
         "openwaters-token-page": "https://openwaters.io/ais/token"}
RELEASE_LINK = "release"
SAID_SHAPE = "A key is 8 to 1,024 letters, digits or signs, with no spaces."
SAID_UNREADABLE = "keys.json could not be read, so nothing was changed. Fix or delete it by hand."
SAID_PASS_UNREADABLE = ("The saved map pass cannot be read: paste the whole map pass again under Your keys, "
                        "Server maps.")
SAID_UNWRITABLE = "keys.json could not be written, so nothing was changed."
SAID_RELOADS = " Ships from Open Waters reload for a moment."
SAID_SETTINGS_UNWRITABLE = ("settings.json could not be written, so nothing was changed. "
                            "Close any program that has it open, then try again.")
# The Map library (docs/ARCHITECTURE.md, "Map library").
REMOVE_AT_START = "remove-at-start.txt"
REMOVE_WAIT_SECONDS = 1.0       # after the page was told, before the file is deleted
REMOVE_TRIES_SECONDS = 2.0      # how long Windows may hold the file before it waits for the next start
SAID_ANOTHER_MAP = "Another map is downloading"
SAID_NO_DOWNLOADS = "Nothing is downloaded with --source none"
SAID_LATER = "Removed when Planeteer - MAATS next starts."
SAID_THROUGH_LINK = "This map is reached through a link: remove it by hand."
SAID_BEING_REMOVED = "This map is being removed."
SAID_NEEDS_STREET = "Needs a street map first"
SAID_PAUSED = "This map's download is paused: press Resume, or Cancel to throw it away."
SAID_NOTHING_PAUSED = "Nothing is paused for this map"
SAID_CANNOT_PAUSE = "This download cannot pause: only Cancel"
# The weather maps' tile addresses: a run (YYYYMMDDHH) and small whole numbers.
WX_RUN = re.compile(r"[0-9]{10}")
WX_NUMBER = re.compile(r"[0-9]{1,3}")
# A zoom, x or y of a server map's tile (/maptiles): a plain whole number, no leading zero.
TILE_NUMBER = re.compile(r"0|[1-9][0-9]{0,7}")


def _wikipedia_page(address) -> bool:
    """A Wikipedia page address a World briefing kept for its credit: https on en.wikipedia.org only."""
    if not isinstance(address, str) or len(address) > 600 or any(ord(char) < 33 for char in address):
        return False
    try:
        parts = urlsplit(address)
    except ValueError:
        return False
    return parts.scheme == "https" and parts.netloc == "en.wikipedia.org" and parts.path.startswith("/wiki/")


def _free_space(path: Path) -> int:
    """Free bytes of the disk a folder is on (a junction followed: its real disk)."""
    return shutil.disk_usage(path).free


# --source fake: the made-up free space of the Map library (2 TB), so that no test depends on the disk it runs on.
FAKE_FREE_BYTES = 2_000_000_000_000


def _fake_free_space(path: Path) -> int:
    """--source fake: a made-up free space (MAATS_FAKE_FREE_BYTES, digits only, else 2 TB), never this PC's
    disk, so that no test depends on the disk it runs on. Read on every answer."""
    raw = os.environ.get("MAATS_FAKE_FREE_BYTES", "").strip()
    return int(raw) if raw.isascii() and raw.isdigit() and len(raw) <= 16 else FAKE_FREE_BYTES


SAID_TOKEN_STAYS = ("Not removed: settings.json still holds a copy of the token and could not be changed, "
                    "so the token would come back at the next start. Close any program that has "
                    "settings.json open, then try again.")


def _compact(message: dict) -> str:
    return json.dumps(message, separators=(",", ":"))


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _seed_point(one) -> bool:
    """A made-up position of the fake-only seed (POST /api/test/favourites): [t, lat, lon, speed_kn, course, alt_ft]."""
    if not isinstance(one, list) or len(one) != 6 or type(one[0]) is not int or one[0] <= 0:
        return False
    if not all(_is_number(value) for value in one[1:3]) or not (-90 <= one[1] <= 90 and -180 <= one[2] <= 180):
        return False
    return all(value is None or _is_number(value) for value in one[3:5]) and (one[5] is None or type(one[5]) is int)


def _too_soon_words(seconds: float) -> str:
    return f"Tested a moment ago. Try again in {max(1, math.ceil(seconds))} s."


def make_camera_sources(choice: str, keys: Keys) -> list[CameraSource]:
    """The camera sources for the --source flag. Nothing here contacts
    anything: a source is only asked once the Cameras layer is on."""
    if choice == "fake":
        return [FakeCameras()]
    if choice != "live":
        return []
    sources = all_sources()
    key = keys.get(windy.KEY_NAME)
    if key:
        # Windy exists only for a user who has put his own key in keys.json.
        sources.append(windy.WindyWebcams(key, redact=keys.redact))
    return sources


class Engine:
    def __init__(self, token: str, source: str = "none", seed: int = 0,
                 dist: Path = WINDOW_DIST, tour: bool = False, no_tour: bool = False,
                 updated_from: str | None = None, whats_new: bool = False, no_whats_new: bool = False):
        home = data_home()
        self.home = home
        # Nothing of an earlier version on this PC: the first start ever ("What's new", below).
        first_start = not any((home / name).exists() for name in ("settings.json", UPDATE_STATE_FILE))
        self.token = token
        self.dist = dist
        # Whether the page opens the first-open tour by itself while `tour_seen` is false
        # (docs/ARCHITECTURE.md, "The first-open tour"): never with the made-up world of
        # the tests, unless run.py was given --tour; never with --no-tour (pictures taken
        # with the real data folder, which must not use up the one tour).
        self.tour_auto = (source != "fake" or tour) and not no_tour
        self.packs_dir = home / "packs"
        self.settings = Settings(home / "settings.json")
        self.world = World()
        # The user's own keys, loaded BEFORE the sources are made. They stay
        # in the engine: every text that leaves it (answers, messages) goes
        # through self.keys.redact.
        self.keys = load_keys(home)
        self._move_openwaters_token()
        self.sources = make_sources(source, self.world, seed, self.keys)
        # The airlines' names for the plane filter: the made-up airlines of the made-up planes
        # with --source fake (no made-up flight is shown under a real airline's name).
        self._airline_names = fake_airline_names() if source == "fake" else planefacts.airline_names()
        self._airline_names_from = "made-up" if source == "fake" else "wikidata"
        # The Settings panel: the last test of each key (memory only), when
        # each was last tested, and the place-list download.
        self._tests: dict[str, dict] = {}
        self._tested_at: dict[str, float] = {}
        # A token the Test button just had accepted, so that "Test and save"
        # of the same token within 30 s saves without asking again: only a
        # salted hash of it, and when (memory only, forgotten once used).
        self._accepted: dict[str, tuple[bytes, float]] = {}
        self._accepted_salt = os.urandom(32)
        self.place_jobs = PlaceJobs(home, source, redact=self.keys.redact)
        # The Map library: one map download at a time; maps being removed stay
        # out of every list; the free space of the data folder's real disk, or
        # with --source fake a made-up one (the tests put their own function here).
        self.map_jobs = MapJobs(home, source, self.place_jobs.scrub, on_finished=self._map_job_ended)
        self.free_space = _fake_free_space if source == "fake" else _free_space
        # Maps from your server (docs/ARCHITECTURE.md, "Maps from your server"): the server's two maps as
        # packs of the PACK list while it is reachable, their tiles through /maptiles and the map cache. Its
        # map pass is a key (keys.json "maats_server"); nothing is asked without one, nor with --source none.
        self.mapserver = MapServer(home, self.packs_dir, source, self.keys.get(MAATS_SERVER),
                                   self.settings.values["map_server_on"], self.settings.values["map_cache_mb"],
                                   free_space=lambda folder: self.free_space(folder))
        self.mapserver.on_change = self._server_maps_changed
        self._server_packs_sent: list | None = None
        self.remove_wait = REMOVE_WAIT_SECONDS
        self._removing: set[str] = set()         # out of every list: being removed, or at the next start
        self._removing_now: set[str] = set()     # being removed by a request that has not answered yet
        self._finish_removals()
        for name in self.map_jobs.clean_left_parts():
            log.info("deleted %s, left by a download that did not finish", name)
        # Where the key tests go. Only the tests change these, to a stand-in on 127.0.0.1.
        self.windy_api = keytest.WINDY_API
        self.openwaters_base = keytest.OPENWATERS_BASE
        # What opens the data folder in Windows' Explorer (the tests put their own here).
        self.open_folder = getattr(os, "startfile", None)
        self.camera_sources = make_camera_sources(source, self.keys)
        self.cameras = CameraStore(home / "cameras", self.camera_sources,
                                   switched_on=self.settings.values["cameras_on"],
                                   switched_off=self.settings.values["cameras_off"])
        self.cameras.on_change = self._status_changed
        self.weather = make_weather(source)
        self.weather.on_change = self._weather_changed
        # The weather maps (docs/ARCHITECTURE.md, "Weather maps"): NOAA is asked only
        # while Temperature or Rain is on; the forecast fields are kept in weather/.
        self.wxmaps = make_wxmaps(source, home)
        self.wxmaps.on_change = self._wxmaps_changed
        # The rain radar (the same section, "Radar"): RainViewer is asked only while Radar is on;
        # its pictures are kept in memory only.
        self.wxradar = make_radar(source)
        self.wxradar.on_change = self._wxradar_changed
        # From satellites (docs/ARCHITECTURE.md, "From satellites"): live clouds, fire hot spots, volcanic ash and
        # the aurora, each asked only while its layer is on; everything is kept in memory only.
        self.space = make_fromspace(source, seed)
        self.space.on_change = self._space_changed
        self.space.want_radio(self.settings.values["aurora_radio"])
        self._space_sent = 0.0                       # when the "space" message last went out
        self._space_waiting = False
        # One photo of a ship or plane, looked for when its details panel opens.
        self.photos = make_photos(source)
        # The place lists on this PC (docs/ARCHITECTURE.md, "Places and ship
        # destinations"): opened once, read-only, kept open; the made-up
        # list with --source fake. None without a download. Never online.
        self.places = open_places(home, source)
        self.destinations = DestinationReader(self.places)
        # The city lights of Day and night (docs/ARCHITECTURE.md, "Day and night"): made from the
        # place lists the first time the page asks, then kept in memory (engine/lights.py).
        self._lights: dict | None = None
        self._lights_lock = asyncio.Lock()
        # The country outlines (docs/ARCHITECTURE.md, "Countries"): read from the place lists' Natural
        # Earth file (else the app's own copy) the first time the page asks, then kept in memory as the JSON sent (engine/countries.py).
        self._countries: str | None = None
        self._country_shapes: CountryShapes | None = None
        self._country_lists = "none"
        self._countries_lock = asyncio.Lock()
        # Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): made from the same
        # outlines and the built-in place list the first time the window asks, then kept (engine/news/busiest.py).
        self._busiest: Busiest | None = None
        self._busiest_lock = asyncio.Lock()
        # World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): the places its events
        # name, worked out with the busiest places' own matching and the place lists (engine/news/worldtoday.py).
        self._world_places: WorldPlaces | None = None
        # --source fake opens no page of World today: it only notes the address.
        self.world_open = source != "fake"
        self.world_opened: list[str] = []
        # Nor a press story or Wikipedia page of a World briefing: noted only.
        self.briefing_open = source != "fake"
        self.briefing_opened: list[str] = []
        # A country's card ("Countries", "The card"): its description and facts from its Wikipedia article, asked
        # only when a card opens for a country with nothing kept (or kept over 30 days), and kept in the data
        # folder's countries\ (engine/countryfacts.py). --source fake makes them up; --source none asks nothing.
        self.country_facts = make_country_facts(source, home / "countries")
        # --source fake opens no article: it only notes the address.
        self.countries_open = source != "fake"
        self.countries_opened: list[str] = []
        # News that affects cargo: held in memory only, asked for only while its layer is on. (World today keeps
        # its last good copy in the data folder's news\, the one stated exception: "World today from Wikipedia".)
        self.news = make_news(source, switched_off=self.settings.values["news_off"],
                              switched_on=self.settings.values["news_on"], places=self.places,
                              world_folder=home / "news")
        self.news.on_change = self._news_changed
        self.news.world = self.world                 # a sinking ship's news is placed at the ship
        # Which items the user has read: only their ids, kept between starts ("News on the map").
        self.news.marks = ReadMarks(home / "news-read.json")
        # Watched areas ("Watched areas (part 1)"): the user's own areas and, per area, only the ids, source ids,
        # publish times and addresses of the items found there (areas.json), never a headline. The matching runs
        # in a thread a few seconds after the news changes, on the news already held: nobody else is asked.
        self.areas = WatchedAreas(home / watched_areas.FILE_NAME)
        self.watch = Watcher(self.news, self.areas, lambda: self.places)
        self.source_choice = source
        # A TL;DR in a news item's view: made when the item is opened, kept in memory only (news/tldr).
        self.tldr = make_tldr(self.news, self.settings, source)
        self._news_sent = 0.0                        # when the "news" message last went out
        self._news_waiting = False                   # one is due as soon as the 5 seconds are over
        # Market figures for the bottom ribbon: in memory only, asked for only
        # while their layer is on. Handed the news: ONE reader of the Brent
        # page and ONE polite queue for both.
        self.markets = make_markets(source, self.news)
        self.markets.on_change = self._markets_changed
        self._markets_sent = 0.0                     # when the "markets" message last went out
        self._markets_waiting = False
        # Motor races: the calendars are read only while their layer is on,
        # through the news's one polite queue. The fake's open route opens nothing.
        self.races = make_races(source, self.news)
        self.races.on_change = self._races_changed
        self._races_sent = 0.0                       # when the "races" message last went out
        self._races_waiting = False
        # Their live standings and results ("Live race standings"): asked only while the layer is on.
        self.races.standings.on_change = self._standings_changed
        self._standings_sent = 0.0                   # when the "standings" message last went out
        self._standings_waiting = False
        # Natural hazards: asked for only while their layer is on, through the same polite queue.
        # The fake's open route opens nothing. The disease outbreaks' last good list is kept in the data
        # folder's hazards\, and their symbols stand at the countries of "Countries" (the same outlines).
        self.hazards = make_hazards(source, self.news, switched_off=self.settings.values["hazards_off"],
                                    places=self.places, folder=home / "hazards", outlines=self._load_countries,
                                    switched_on=self.settings.values["hazards_opt_in"])
        self.hazards.on_change = self._hazards_changed
        self._hazards_sent = 0.0                     # when the "hazards" message last went out
        self._hazards_waiting = False
        # Government travel advice (docs/ARCHITECTURE.md, "Travel advice"): asked for only while its layer is on,
        # every 6 hours at most, through the same polite queue; what was read is kept in the data folder's
        # advisories\ for the next start. The fake's open route opens nothing.
        # Beside it, what matters to ships and planes: the FAA's list (asked here, once a day at most), and the
        # News layer's EASA, NGA and UKMTO objects (shared), placed with the outlines of "Countries".
        self.advisories = make_advisories(source, self.news, home / "advisories", outlines=self._load_countries)
        self.advisories.on_change = self._advisories_changed
        self._advisories_sent = 0.0                  # when the "advisories" message last went out
        self._advisories_waiting = False
        # Descriptions being made right now, by object id: the details and the
        # photo of one object are asked for together and share one of them.
        self._describing: dict[str, asyncio.Task] = {}
        # What opens an address in the PC's own browser (the tests put their own here).
        self.open_in_browser = webbrowser.open
        # Ports and airports: --source fake opens no place's page, it only notes the address.
        self.places_open = source != "fake"
        self.places_opened: list[str] = []
        self.layers = {layer: False for layer in LAYERS}
        # Favourites (docs/ARCHITECTURE.md, "Favourites (part 1)"): the starred ships and planes, and where
        # each is seen while the app runs, from the ITEMs sent to the window anyway (_send_changes): no feed is
        # asked anything for them. Its file (favourites\favourites.sqlite) is read at start if there is one, and
        # made at the first star; every job on it runs on one worker thread of its own.
        self.favourites = Favourites(home / "favourites", self.world, self._owner_of, self.layers,
                                     places=self.places)
        self.favourites.on_change = self._favourites_changed
        # The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)"): made when the user
        # presses its button, or once a day at a time the user chose (daily, below), from what the layers that are
        # on hold (nothing is switched on), written up (every sentence checked) or put in order by the TL;DR's
        # Ollama client when it runs on this PC. Press headlines are put under its themes by the engine, never
        # given to the model and never written. One file a day in the data folder's briefings\, kept 30 days:
        # the one deliberate exception to "nothing of the news is kept". Nothing at all with --source none.
        self.briefing = BriefingService(home / "briefings", enabled=source != "none",
                                        ollama=lambda: self.tldr.ollama, settings=self.settings,
                                        gather=self._briefing_held, still_shown=self._briefing_favourite_shown,
                                        press_ok=self._briefing_press_ok,
                                        other_busy=lambda: self.summaries.running)
        # "Make one each day at" (the setting briefing_daily, off at first): only while the app is open, on mains
        # power and with News on; at most once a day (engine/briefing/daily.py). It waits while an area summary is
        # being written or the local AI is busy.
        self.daily = DailyRun(self.briefing, setting=lambda: self.settings.values.get("briefing_daily", ""),
                              news_on=lambda: bool(self.layers.get("news")), power=on_mains,
                              busy=lambda: self.summaries.running or self.tldr.ollama.busy)
        # Area summaries ("Watched areas (part 2)"): a short summary of what is new in one watched area, written by
        # the same local AI from the official material inside it and the app's own counts of its news (never a
        # headline), checked as the briefing is, one at a time; the latest of each area kept in area-summaries\
        # (never a headline, never a favourite), removed with the area or after 14 days.
        self.summaries = AreaSummaries(home / area_summaries.FOLDER, enabled=source != "none",
                                       ollama=lambda: self.tldr.ollama, settings=self.settings,
                                       gather=self._area_summary_input, still=self._area_still,
                                       rows=self._summary_rows, alive=self._area_ids,
                                       still_shown=self._briefing_favourite_shown, opens_ok=self._summary_opens_ok,
                                       briefing_busy=lambda: self.briefing.running)
        # "Write area summaries when the app opens" (off at first): one per area with new items, once per start,
        # only on mains power, never while the briefing, a summary or a TL;DR has the local AI.
        self.area_open = AreaOpenRun(self.summaries,
                                     setting=lambda: self.settings.values.get("area_summaries_on_open") is True,
                                     news_on=lambda: bool(self.layers.get("news")),
                                     areas=lambda: [area.id for area in self.areas.areas],
                                     has_new=self._area_has_new, briefing_running=lambda: self.briefing.running,
                                     ai_busy=lambda: self.tldr.ollama.busy, ai_ready=self.summaries.ai_ready,
                                     settling=lambda: self.news.waiting() or self.watch.looking(), power=on_mains)
        # A favourite's facts are never written to its files; a plane hidden now leaves the day's briefing and every
        # area summary at once.
        self.favourites.on_hidden = self._favourite_hidden
        # Their export and import ("Favourites (part 1b)"): Windows' own Save and Open boxes, opened over the app's
        # window BY THE ENGINE, never by the page (which never names or receives a path). run.py hands them over
        # once the window is made (use_file_boxes); with --no-window there are none, and both are refused.
        self.file_boxes = None
        self._file_box_open = False
        # The search of the top strip: what the world holds, and one plane looked up remotely.
        # Places too, from the place lists on this PC; its index of notable places is
        # made in a thread at start ("Place search").
        self.search = Search(self.world, self.sources, self.layers,
                             places=PlaceSearch(self.places, self.destinations))
        self.search.places.start()
        self._tasks: set[asyncio.Task] = set()       # small jobs started from callbacks
        # Each connected window, with its connection so that a hung one can be cut.
        self._clients: dict[web.WebSocketResponse, asyncio.BaseTransport | None] = {}
        # Layer switches run one at a time: stopping a real feed takes a while,
        # and a second switch overtaking it would leave the layer on but empty.
        self._switching = asyncio.Lock()
        self._status_sent: dict | None = None
        # Remembered so a feed started later knows what the user is looking at.
        self._view: tuple | None = None
        self._followed: str | None = None
        # Knowing about updates: one question to GitHub about once a day while
        # the setting is on (docs/ARCHITECTURE.md, "Starting", AMENDED a third time).
        self.updates = UpdateCheck(home, source, on=self.settings.values["check_updates"])
        self.updates.on_change = self._update_changed
        # The one-button update closes the app once the swap is under way (run.py
        # puts what closes the window, or ends the engine alone, here).
        self.quit = lambda: None
        self.updates.jobs.quit = lambda: self.quit()
        # The engine's own event loop while it serves: the native window's thread
        # hands it what the window says (window_minimised).
        self._loop: asyncio.AbstractEventLoop | None = None
        self.updates.jobs.before_restart = self._stop_downloads_for_update
        # What's new (docs/ARCHITECTURE.md, "What's new"): the notes of each version, shipped in
        # engine/data/whats-new.json, and the version whose notes this user had seen when this run started.
        # The page opens them by itself only in an installed copy (or with --whats-new, the tests), never
        # with --no-whats-new (pictures with the real data folder): a copy set up from the source shares the
        # data folder with the installed one, and must not use up its notes.
        self.whats_new_notes, self.whats_new_problem = load_notes(__version__)
        self.whats_new_auto = (self.updates.installed or whats_new) and not no_whats_new
        self.whats_new_since = self._whats_new_since(
            updated_from, first_start, may_save=self.updates.installed and source == "live" and not no_whats_new)

    def _whats_new_since(self, updated_from: str | None, first_start: bool, may_save: bool) -> str:
        """The version whose notes were seen when this run started: the setting whats_new_seen when
        settings.json has it, else worked out once (whatsnew.resolve_seen) and, in an installed copy,
        saved. Not saved when the notes could not be read (they then show once they can)."""
        stored = self.settings.values.get("whats_new_seen")
        if stored is not None:
            return stored
        if updated_from is not None and not version_is_newer(__version__, updated_from):
            log.warning("--updated-from %r is not an older version: left aside", str(updated_from)[:20])
            updated_from = None
        seen = resolve_seen(__version__, [entry["version"] for entry in self.whats_new_notes], updated_from,
                            first_start)
        if may_save and self.whats_new_problem is None:
            try:
                self.settings.merge({"whats_new_seen": seen})
            except OSError as error:
                # Kept in memory for this run; worked out again at the next start.
                log.warning("settings.json could not be written: %s", type(error).__name__)
        return seen

    def build_app(self) -> web.Application:
        app = web.Application(middlewares=[self._guard])
        app.add_routes([
            web.get("/api/keys", self._get_keys),
            web.put("/api/keys/{name}", self._put_key),
            web.post("/api/keys/{name}/test", self._test_key),
            web.delete("/api/keys/{name}", self._delete_key),
            web.get("/api/storage", self._get_storage),
            web.post("/api/storage/clear", self._clear_storage),
            web.post("/api/places/download", self._start_places),
            web.get("/api/places/download", self._get_places_job),
            web.get("/api/maps", self._get_maps),
            web.post("/api/maps/download", self._start_map),
            web.get("/api/maps/download", self._get_map_job),
            web.post("/api/maps/download/cancel", self._cancel_map),
            web.post("/api/maps/download/pause", self._pause_map),
            web.post("/api/maps/download/resume", self._resume_map),
            web.delete("/api/maps/{id}", self._delete_map),
            web.get("/api/update", self._get_update),
            web.get("/api/whats-new", self._get_whats_new),
            web.post("/api/update/check", self._check_update),
            web.post("/api/update/dismiss", self._dismiss_update),
            web.post("/api/update/install", self._install_update),
            web.get("/favicon.ico", self._favicon),
            web.get("/", self._page),
            web.get("/assets/{path:.*}", self._asset),
            web.get("/api/state", self._get_state),
            web.post("/api/layers", self._post_layers),
            web.put("/api/settings", self._put_settings),
            web.get("/api/object/{id}", self._get_object),
            web.get("/api/favourites", self._get_favourites),
            web.post("/api/favourites", self._post_favourites),
            web.delete("/api/favourites/{id}", self._delete_favourite),
            web.post("/api/favourites/export", self._export_favourites),
            web.post("/api/favourites/import", self._import_favourites),
            web.get("/api/favourites/{id}/path", self._get_favourite_path),
            web.get("/api/favourites/{id}/trips", self._get_favourite_trips),
            web.post("/api/favourites/{id}/export", self._export_favourite),
            web.get("/api/cameras", self._get_cameras),
            web.get("/api/camera/{id}", self._get_camera),
            web.post("/api/open", self._post_open),
            web.get("/api/photo/{id}", self._get_photo),
            web.get("/api/photo-sample/{name}", self._photo_sample),
            web.get("/api/weather", self._get_weather),
            web.get("/api/weather/at", self._get_weather_at),
            web.get("/api/wx", self._get_wx),
            web.post("/api/wx/time", self._post_wx_time),
            web.get("/wx/map/{layer}/{run}/{hour}/{z}/{x}/{name}", self._get_wx_tile),
            web.get("/api/wx/field/{layer}/{run}/{hour}", self._get_wx_field),
            web.get("/wx/radar/{frame}/{z}/{x}/{name}", self._get_wx_radar),
            web.get("/api/space", self._get_space),
            web.get("/api/space/fires/{name}", self._get_space_fires),
            web.get("/space/{kind}/{stamp}/{z}/{x}/{name}", self._get_space_tile),
            web.get("/api/news", self._get_news),
            # (Before "/api/news/{id}": "busiest" is no news id.)
            web.get("/api/news/busiest", self._get_news_busiest),
            web.get("/api/news/busiest/{key}", self._get_news_busy_place),
            web.get("/api/news/world", self._get_news_world),
            web.get("/api/news/{id}", self._get_news_item),
            web.post("/api/news/read", self._post_news_read),
            web.post("/api/news/area", self._post_news_area),
            web.post("/api/news/{id}/tldr", self._post_news_tldr),
            web.get("/api/news/{id}/tldr", self._get_news_tldr),
            web.post("/api/news/{id}/tldr/cancel", self._cancel_news_tldr),
            web.get("/api/tldr/models", self._get_tldr_models),
            web.get("/api/areas", self._get_areas),
            web.post("/api/areas", self._post_areas),
            web.get("/api/areas/{id}", self._get_area),
            web.put("/api/areas/{id}/name", self._put_area_name),
            web.put("/api/areas/{id}/shape", self._put_area_shape),
            web.post("/api/areas/{id}/seen", self._post_area_seen),
            web.delete("/api/areas/{id}", self._delete_area),
            web.post("/api/areas/{id}/summary/make", self._post_area_summary_make),
            web.get("/api/areas/{id}/summary/make", self._get_area_summary_make),
            web.get("/api/areas/{id}/summary", self._get_area_summary),
            web.post("/api/areas/{id}/summary/stop", self._post_area_summary_stop),
            web.post("/api/briefing/make", self._post_briefing_make),
            web.get("/api/briefing/make", self._get_briefing_make),
            web.get("/api/briefing", self._get_briefing),
            web.post("/api/briefing/stop", self._post_briefing_stop),
            web.get("/api/briefing/days", self._get_briefing_days),
            web.get("/api/briefing/day/{day}", self._get_briefing_day),
            web.get("/api/markets", self._get_markets),
            web.get("/api/markets/history/{id}", self._get_market_history),
            web.get("/api/races", self._get_races),
            web.get("/api/races/standings", self._get_race_standings),
            web.get("/api/races/{id}/track", self._get_race_track),
            web.get("/api/hazards", self._get_hazards),
            web.get("/api/advisories", self._get_advisories),
            web.get("/api/infra", self._get_infra),
            web.get("/api/infra/{id}", self._get_infra_card),
            web.get("/api/search", self._get_search),
            web.get("/api/lights", self._get_lights),
            web.get("/api/countries", self._get_countries),
            web.get("/api/country/{key}", self._get_country),
            web.get("/packs/{path:.*}", self._pack_file),
            web.get("/maptiles/{map}/{z}/{x}/{name}", self._get_map_tile),
            web.get("/api/server", self._get_server),
            web.post("/api/server/cache/clear", self._clear_server_cache),
            web.post("/api/server/assets", self._fetch_map_assets),
            web.get("/ws", self._websocket),
        ])
        if self.source_choice == "fake":
            # Made-up news that arrives now, for the tests of the alerts. With
            # any other source this route does not exist.
            app.add_routes([web.post("/api/test/news", self._post_test_news),
                            web.post("/api/test/markets-history", self._post_test_market_history),
                            web.post("/api/test/races", self._post_test_races),
                            web.post("/api/test/hazards", self._post_test_hazards),
                            web.post("/api/test/advisories", self._post_test_advisories),
                            web.post("/api/test/space", self._post_test_space),
                            web.post("/api/test/update", self._post_test_update),
                            web.post("/api/test/tldr", self._post_test_tldr),
                            web.post("/api/test/favourites", self._post_test_favourites),
                            web.post("/api/test/server", self._post_test_server)])
        app.cleanup_ctx.append(self._lifetime)
        app.on_shutdown.append(self._close_down)
        return app

    async def _lifetime(self, app: web.Application):
        self._loop = asyncio.get_running_loop()
        await self.favourites.start()
        await self.mapserver.start()
        broadcaster = asyncio.create_task(self._broadcast_forever())
        favourites = asyncio.create_task(self._favourites_forever())
        self.updates.start()
        if self.briefing.enabled:
            self.daily.start()
        if self.summaries.enabled:
            alive = self._area_ids()
            if alive is not None:
                try:
                    await self.summaries.prune(alive)
                except Exception as error:
                    log.warning("Area summaries could not be pruned: %s", type(error).__name__)
            self.area_open.start()
        yield
        self._loop = None
        broadcaster.cancel()
        favourites.cancel()
        await asyncio.gather(broadcaster, favourites, return_exceptions=True)

    async def _close_down(self, app: web.Application) -> None:
        """Stop the feeds and hang up on the windows. This runs before aiohttp
        waits for open connections to finish, and a websocket never finishes
        by itself: left for later, it would hold the shutdown up for as long
        as a page stays open."""
        # First, while the stores it reads are still open: the daily run's timer, then a briefing being made stops
        # (its file is written whole or not at all; a draft left behind goes at the next make).
        await self.area_open.stop()
        await self.daily.stop()
        await self.briefing.stop()
        await self.summaries.stop()
        for source in self.sources:
            await source.stop()
        # What waits of the favourites' positions is written, and their file closed: early, while the window's
        # few seconds of grace last (the feeds have stopped, so nothing new comes in after it).
        try:
            await self.favourites.close()
        except Exception:
            log.exception("the favourites could not be closed")
        await self.cameras.stop()
        await self.weather.stop()
        await self.wxmaps.stop()
        await self.wxradar.stop()
        await self.space.close()
        # The watched areas first, while the news is still held: no pass after this; what waits is written.
        await self.watch.stop()
        await self.news.stop()
        await self.tldr.close()
        await self.markets.stop()
        await self.markets.history.stop()
        await self.races.stop()
        await self.hazards.stop()
        await self.advisories.stop()
        await self.photos.stop()
        await self.country_facts.stop()
        await self.search.close()
        await self.place_jobs.stop()
        await self.map_jobs.stop()
        await self.mapserver.stop()
        await self.updates.stop()
        if self.places is not None:
            self.places.close()
            self.places = None
            self.destinations = DestinationReader(None)
        tasks = list(self._tasks) + list(self._describing.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.gather(*(self._hang_up(client) for client in list(self._clients)))

    def window_minimised(self) -> None:
        """The native window was minimised. Called on a thread of the window's
        own, so the message is handed to the engine's loop. The page is told
        ({"t": "window", "state": "minimised"}) and a live stream playing in it
        stops: YouTube's rules do not let its player play where it cannot be
        seen. Nothing is said when the window comes back: a stream never starts
        again by itself (docs/ARCHITECTURE.md, "A live stream in the panel")."""
        loop = self._loop
        if loop is None:
            return
        try:
            loop.call_soon_threadsafe(self._tell_minimised)
        except RuntimeError:  # the loop has closed: the app is ending
            pass

    def _tell_minimised(self) -> None:
        self._soon(self._send({"t": "window", "state": "minimised"}))

    def _soon(self, work) -> None:
        """Start a small job from a plain callback, and keep hold of it until it is done."""
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _text(self, message) -> str:
        """JSON for the window. Whatever is in it, no key leaves the engine
        (blanked inside its string values, never in the JSON text itself)."""
        return self.keys.redact_json(message, _compact)

    def _reply(self, data, status: int = 200) -> web.Response:
        return web.Response(text=self._text(data), status=status, content_type="application/json")

    async def _hang_up(self, client: web.WebSocketResponse) -> None:
        try:
            async with asyncio.timeout(SHUTDOWN_SECONDS):
                await client.close(code=WSCloseCode.GOING_AWAY)
        except (ConnectionError, RuntimeError, TimeoutError):
            self._cut(client)

    def _cut(self, client: web.WebSocketResponse) -> None:
        """Drop a window without waiting for it to agree: one that has hung never would."""
        transport = self._clients.pop(client, None)
        if transport is not None:
            transport.abort()

    # ------------------------------------------------------------ safety

    def _token_matches(self, offered: str | None) -> bool:
        return offered is not None and hmac.compare_digest(offered.encode(), self.token.encode())

    @web.middleware
    async def _guard(self, request: web.Request, handler):
        """Only the page opened with the right token gets in without the cookie.

        And only as itself: a request that names another site as its origin,
        or that reached this port under another name, is refused whatever
        cookie it carries. The cookie is then not the only lock on the door."""
        port = request.transport.get_extra_info("sockname")[1]
        own = f"127.0.0.1:{port}"
        origin = request.headers.get("Origin")
        if request.headers.get("Host") != own or (origin is not None and origin != f"http://{own}"):
            return web.json_response({"error": "wrong origin"}, status=403)
        signed_in = self._token_matches(request.cookies.get(COOKIE))
        opening = request.path == "/" and self._token_matches(request.query.get("token"))
        # The app's icon is the one thing anyone on this PC may have: it says nothing.
        icon = request.path == "/favicon.ico" and request.method in ("GET", "HEAD")
        if not (signed_in or opening or icon):
            return web.json_response({"error": "not signed in"}, status=401)
        return await handler(request)

    # ------------------------------------------------------- page and files

    async def _page(self, request: web.Request) -> web.StreamResponse:
        try:
            reply = file_response(self.dist, "index.html", cache_control="no-cache")
        except web.HTTPNotFound:
            # The window has not been built yet. Still sign the caller in, so
            # the API can be used from a plain browser or a test.
            reply = web.Response(status=404, text="The window is not built: window/dist/index.html is missing.")
        if self._token_matches(request.query.get("token")):
            reply.set_cookie(COOKIE, self.token, httponly=True, samesite="Strict", path="/")
        # What the page may load, and from where: see policy.py, the one place to adjust it.
        port = request.transport.get_extra_info("sockname")[1]
        reply.headers["Content-Security-Policy"] = page_policy(port, self.cameras.page_policy(),
                                                            self.photos.picture_sources())
        return reply

    async def _asset(self, request: web.Request) -> web.StreamResponse:
        # no-cache: the page is rebuilt often and the files are local anyway.
        reply = file_response(self.dist, request.match_info["path"], cache_control="no-cache")
        if request.match_info["path"] in WORKER_FILES:
            # The contour worker follows the policy sent with its own file: the engine only.
            reply.headers["Content-Security-Policy"] = WORKER_POLICY
        elif (resolve_inside(self.dist, request.match_info["path"]) or Path()).suffix.lower() == ".svg":
            # A drawing (a country's flag, from flag-icons): opened by itself it may load and run nothing. Decided
            # by the file found, not the address as written: "Flags/FJ.SVG" and "flagsj.svg" find the same file.
            reply.headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'"
        return reply

    async def _favicon(self, request: web.Request) -> web.StreamResponse:
        """The app's icon (planeteer.ico, made by tools/make_icon.py from the logo)
        as the page's icon; 204, nothing, when this copy has none."""
        icon = icon_path()
        if icon is None:
            return web.Response(status=204, headers={"Cache-Control": "no-cache"})
        return web.FileResponse(icon, headers={"Content-Type": "image/x-icon", "Cache-Control": "no-cache"})

    async def _pack_file(self, request: web.Request) -> web.StreamResponse:
        path = request.match_info["path"]
        # A pack can be replaced by a newer download under the same name; the
        # map must never mix cached pieces of the old file with the new one.
        no_store = path.lower().endswith(".pmtiles")
        return file_response(self.packs_dir, path, cache_control="no-store" if no_store else None)

    # ----------------------------------------------------------------- API

    def _status(self) -> dict:
        sources = [s.status() for s in self.sources]
        slow = self.cameras.status() + ([self.weather.status()] if self.weather.listed else [])
        slow += [self.wxmaps.status()] if self.wxmaps.listed else []
        slow += [self.wxradar.status()] if self.wxradar.listed else []
        slow += self.news.status() + self.markets.status() + self.races.status() + self.hazards.status()
        slow += self.advisories.status() + self.space.status()
        server = self.mapserver.status()            # only while a server's map pass is set
        slow += [server] if server is not None else []
        for entry in slow:
            # Camera lists are hours old, the weather, the news and the markets minutes: say the
            # age in whole minutes, or the status would be sent again every second.
            if entry["age"] is not None:
                entry["age"] -= entry["age"] % 60
        return {"layers": dict(self.layers), "sources": sources + slow}

    async def _get_state(self, request: web.Request) -> web.Response:
        return self._reply({
            "version": __version__, **self._status(),
            "packs": self._all_packs(), "settings": dict(self.settings.values),
            "places": self.places.state() if self.places is not None else no_places(),
            # The ship filter's type groups and detailed types (docs/ARCHITECTURE.md, "Ship filters").
            "ship_types": SHIP_TYPES,
            # The plane filter's type families and the airlines' names by designator
            # (docs/ARCHITECTURE.md, "Plane filters"): the made-up airlines with --source fake.
            "plane_types": PLANE_TYPES,
            "plane_airlines": self._airline_names,
            "plane_airlines_from": self._airline_names_from,
            # Whether a newer version is published (docs/ARCHITECTURE.md, "Knowing about updates").
            "update": self.updates.answer(),
            # Open the first-open tour by itself while tour_seen is false ("The first-open tour").
            "tour_auto": self.tour_auto,
            # Open What's new by itself after the app starts on a newer version ("What's new").
            "whats_new_auto": self.whats_new_auto,
        })

    async def _json_object(self, request: web.Request) -> dict:
        # Only JSON, said to be JSON: a form on some other web page cannot send that.
        if request.content_type != "application/json":
            raise web.HTTPUnsupportedMediaType(
                text=_compact({"error": "the body must be sent as application/json"}),
                content_type="application/json")
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise web.HTTPBadRequest(text=_compact({"error": "the body must be a JSON object"}),
                                     content_type="application/json")
        return body

    async def _post_layers(self, request: web.Request) -> web.Response:
        wanted = await self._json_object(request)
        for layer, on in wanted.items():
            if layer not in LAYERS or not isinstance(on, bool):
                return self._reply({"error": f"bad layer switch: {layer[:40]}"}, 400)
        async with self._switching:
            news_switched = "news" in wanted and self.layers["news"] != wanted["news"]
            markets_switched = "markets" in wanted and self.layers["markets"] != wanted["markets"]
            races_switched = "races" in wanted and self.layers["races"] != wanted["races"]
            hazards_switched = "hazards" in wanted and self.layers["hazards"] != wanted["hazards"]
            advisories_switched = "advisories" in wanted and self.layers["advisories"] != wanted["advisories"]
            wx_switched = any(layer in wanted and self.layers[layer] != wanted[layer]
                              for layer in (*WX_FIELDS, "radar"))
            space_switched = any(layer in wanted and self.layers[layer] != wanted[layer] for layer in SPACE_LAYERS)
            # A weather map switched off goes last: Temperature to Rain in one request then never passes
            # through "all off", which would put the time back to "now" and forget what was read.
            for layer, on in sorted(wanted.items(), key=lambda item: item[0] in (*WX_FIELDS, "radar") and not item[1]):
                if self.layers[layer] != on:
                    self.layers[layer] = on
                    await self._switch(layer, on)
            await self._send_changes()  # at once: a switched-off layer should vanish without delay
            await self._send_status()
            if news_switched:
                await self._send_news()  # at once as well, after the status
            if markets_switched:
                await self._send_markets()
            if races_switched:
                await self._send_races()
                await self._send_standings()
            if hazards_switched:
                await self._send_hazards()
            if advisories_switched:
                await self._send_advisories()
            if wx_switched:
                await self._send({"t": "wxmaps", **self._wx_answer()})
            if space_switched:
                await self._send_space()
            return self._reply(self.layers)

    async def _switch(self, layer: str, on: bool) -> None:
        if layer == "cameras":
            # start() returns at once: the lists arrive in the background.
            await (self.cameras.start() if on else self.cameras.stop())
            return
        if layer == "weather":
            if on:
                if self._view:
                    self.weather.set_view(*self._view)
                await self.weather.start()
            else:
                await self.weather.stop()
            return
        if layer == "news":
            # start() returns at once: the feeds are asked in the background, one at a time.
            if not on:
                self.tldr.cancel_all()  # its cache stays, in memory only, until the app closes
            await (self.news.start() if on else self.news.stop())
            # start() moves `rev` on without telling on_change: the watched areas look again now.
            if on:
                self.watch.poke()
                self.area_open.poke()
            # The Brent page changes hands: the markets ask it while the news does not.
            self.markets.poke()
            # So do EASA, NGA and UKMTO: Travel advice asks them while the news does not.
            self.advisories.poke()
            return
        if layer == "markets":
            # start() returns at once too: the figures arrive in the background.
            await (self.markets.start() if on else self.markets.stop())
            return
        if layer == "races":
            # start() returns at once: the calendars are read in the background.
            await (self.races.start() if on else self.races.stop())
            return
        if layer == "hazards":
            # start() returns at once: the feeds are asked in the background, one at a time.
            await (self.hazards.start() if on else self.hazards.stop())
            return
        if layer == "advisories":
            # start() returns once the kept advice is read back: the services are asked in the background.
            # Should it ever fail, the layer is put back off (never flagged on with nothing running), and
            # the rest of the switches asked for still go ahead.
            try:
                await (self.advisories.start() if on else self.advisories.stop())
            except Exception:
                log.exception("the travel advice could not be switched %s", "on" if on else "off")
                if on:
                    self.layers["advisories"] = False
                    try:
                        await self.advisories.stop()
                    except Exception:
                        log.exception("the travel advice could not be stopped either")
            return
        if layer in WX_FIELDS:
            # Returns at once: the forecast is fetched in the background, one field at a time.
            await self.wxmaps.switch(layer, on)
            return
        if layer == "radar":
            # Returns at once too: RainViewer's index is read in the background.
            await self.wxradar.switch(on)
            return
        if layer in SPACE_LAYERS:
            # Returns at once: the feed is asked in the background (docs/ARCHITECTURE.md, "From satellites").
            await self.space.switch(layer, on)
            return
        if layer in ("ports", "airports"):
            # Nothing to start: their marks come from the place lists on this PC, per view.
            return
        for source in self.sources:
            if source.kind != layer:
                continue
            if on:
                if self._view:
                    source.set_view(*self._view)
                source.set_follow(self._followed)
                await source.start()
            else:
                await source.stop()
                # Queues a "gone" for everything the feed had brought in.
                self.world.drop_source(source.id)
        if layer == "ships":
            # A sinking ship's news follows the ship (or keeps its last known position).
            self.news.ships_changed()

    async def _put_settings(self, request: web.Request) -> web.Response:
        patch = await self._json_object(request)
        try:
            values = self.settings.merge(patch)
        except ValueError as error:
            return self._reply({"error": str(error)}, 400)
        except OSError as error:
            # The type only: the error names the file's full path. Nothing was changed.
            log.warning("settings.json could not be written: %s", type(error).__name__)
            return self._reply({"error": SAID_SETTINGS_UNWRITABLE}, 500)
        if "cameras_on" in patch or "cameras_off" in patch:
            self.cameras.set_switches(values["cameras_on"], values["cameras_off"])
            self._status_changed()
        if "news_off" in patch or "news_on" in patch:
            self.news.set_switches(values["news_off"], values["news_on"])
            self.markets.poke()         # "oil" switched off or on there: who asks the Brent page changes
            self.advisories.poke()      # and who asks EASA, NGA and UKMTO (Travel advice's notices)
            self._status_changed()
        if "tldr_on" in patch and not values["tldr_on"]:
            self.tldr.forget()          # every TL;DR out of memory at once
        if "hazards_off" in patch:
            self.hazards.set_switches(values["hazards_off"])
            self._status_changed()
        if "hazards_opt_in" in patch:
            self.hazards.set_opt_in(values["hazards_opt_in"])
            self._status_changed()
        if "check_updates" in patch:
            self.updates.set_on(values["check_updates"])
        if "briefing_daily" in patch:
            await self.daily.changed()
        if "area_summaries_on_open" in patch:
            self.area_open.poke()
        if "map_server_on" in patch:
            self.mapserver.configure(self.keys.get(MAATS_SERVER), values["map_server_on"])
        if "map_cache_mb" in patch:
            await self.mapserver.set_cache_mb(values["map_cache_mb"])
        if "aurora_radio" in patch:
            # The Aurora layer's option "Where long-range radio fades": D-RAP is asked only while both are on.
            # Under the layers' lock, as the layer switches are: two quick PUTs never overlap.
            async with self._switching:
                await self.space.set_radio(values["aurora_radio"])
        return self._reply(values)

    async def _get_object(self, request: web.Request) -> web.Response:
        object_id = request.match_info["id"]
        source = next((s for s in self.sources if s.id == self.world.owner(object_id)), None)
        if source is None:
            raise web.HTTPNotFound()
        fields, told_by = await self._describe_once(source, object_id)
        item = self.world.items.get(object_id)  # asked again: describing may have taken a while
        if item is None:
            raise web.HTTPNotFound()
        # The stored trail is thinned; make it end where the object was last reported.
        trail = self.world.trail(object_id)
        if not trail or trail[-1][2] < item[I_TS]:
            trail.append([item[I_LAT], item[I_LON], item[I_TS]])
        # The cameras that may show it, nearest first (none while that layer is off).
        near = [[camera.id, camera.name, km, camera.mode]
                for camera, km in self.cameras.near(item[I_LAT], item[I_LON], NEAR_KM, NEAR_LIMIT)]
        return self._reply({
            "id": object_id, "kind": item[I_KIND], "cls": item[I_CLS], "name": item[I_NAME],
            "fields": fields,
            "lat": item[I_LAT], "lon": item[I_LON], "speed_kn": item[I_SPEED],
            "course": item[I_COURSE], "ts": item[I_TS],
            "source": ", ".join(told_by), "trail": trail, "cameras_near": near,
            "destination": self._destination(item, fields),
            # What the map draws a plane as (docs/ARCHITECTURE.md, "Plane shapes"); null for a ship.
            "shape": item[I_PLANE_SHAPE] if item[I_KIND] == KIND_PLANE and len(item) > I_PLANE_SHAPE else None,
            # Its star ("Favourites (part 1)"): starred, whether the star may be pressed, and why not.
            "favourite": self.favourites.object_field(object_id),
        })

    def _owner_of(self, object_id: str):
        """The feed whose report of this object is held, or None."""
        owner = self.world.owner(object_id)
        return next((s for s in self.sources if s.id == owner), None) if owner is not None else None

    # ------------------------------------------------------------ favourites

    async def _get_favourites(self, request: web.Request) -> web.Response:
        """GET /api/favourites (docs/ARCHITECTURE.md, "Favourites (part 1)"): every favourite and how it stands."""
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply(await self.favourites.answer())

    async def _post_favourites(self, request: web.Request) -> web.Response:
        """POST /api/favourites {"id"}: stars a ship or plane held now. 201 with the list; 400, 404 or 409
        with the words of the refusal (a plane hidden at its owner's request is refused)."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        if set(body) != {"id"}:
            return self._reply({"error": 'wanted: {"id": "<the id of a ship or plane>"}'}, 400)
        status, words = await self.favourites.star(body["id"])
        if words is not None:
            return self._reply({"error": words}, status)
        return self._reply(await self.favourites.answer(), 201)

    async def _delete_favourite(self, request: web.Request) -> web.Response:
        """DELETE /api/favourites/<id>: removes one, and every position kept of it. 200 with the list."""
        refused = self._page_only(request)
        if refused:
            return refused
        status, words = await self.favourites.unstar(request.match_info["id"])
        if words is not None:
            return self._reply({"error": words}, status)
        return self._reply(await self.favourites.answer())

    def use_file_boxes(self, boxes) -> None:
        """run.py hands over Windows' Save and Open boxes of the app's own window (engine/shell.py, FileBoxes):
        an object with save(name, file_types) and open(file_types), each answering the path chosen or None."""
        self.file_boxes = boxes

    async def _file_box(self, which: str, *args) -> str | None:
        """Opens one box and waits for the user, on a thread of its own: the box holds it until closed, and an
        app closing meanwhile must not wait for it. The path chosen, or None (Cancel)."""
        loop = asyncio.get_running_loop()
        done = loop.create_future()
        boxes = self.file_boxes

        def settle(result, error) -> None:
            if done.done():
                return
            if error is not None:
                done.set_exception(error)
            else:
                done.set_result(result)

        def ask() -> None:
            try:
                result, error = getattr(boxes, which)(*args), None
            except Exception as failed:
                result, error = None, failed
            try:
                loop.call_soon_threadsafe(settle, result, error)
            except RuntimeError:                         # the loop has closed: the app is ending
                pass

        threading.Thread(target=ask, name="file-box", daemon=True).start()
        chosen = await done
        if isinstance(chosen, (list, tuple)):
            chosen = chosen[0] if chosen else None
        return chosen if isinstance(chosen, str) and chosen else None

    async def _favourites_file(self, request: web.Request, which: str) -> web.Response:
        """Export ("save") or Import ("open") of the favourites (docs/ARCHITECTURE.md, "Favourites (part 1b)"):
        the engine opens Windows' own box, the user chooses, and only the counts and plain words come back.
        The page sends {} and never names or receives a path; the path is never logged either."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        if body:
            return self._reply({"error": "wanted: {}"}, 400)
        words = FILE_BOX_WORDS[which]
        if self.file_boxes is None:
            return self._reply({"error": words["none"]}, 409)
        if self._file_box_open:
            return self._reply({"error": FILE_BOX_WORDS["busy"]}, 409)
        favourites = self.favourites
        refusal = favourites.export_refusal() if which == "save" else favourites.import_refusal()
        if refusal is not None:
            return self._reply({"error": refusal[1]}, refusal[0])
        self._file_box_open = True
        try:
            try:
                if which == "save":
                    path = await self._file_box("save", favourites_exchange.suggested_name(time.time()),
                                                favourites_exchange.FILE_TYPES)
                else:
                    path = await self._file_box("open", favourites_exchange.FILE_TYPES)
            except Exception as error:
                log.warning("the %s box could not be opened: %s", which, type(error).__name__)
                return self._reply({"error": words["failed"]}, 500)
            if path is None:
                return self._reply({"cancelled": True, "said": words["cancelled"]})
            if which == "save":
                status, answer = await favourites.export_to(path)
            else:
                status, answer = await favourites.import_from(path)
        finally:
            self._file_box_open = False
        return self._reply(answer, status)

    async def _export_favourites(self, request: web.Request) -> web.Response:
        """POST /api/favourites/export {}: every favourite and its positions, into the file the user chooses in
        Windows' Save box. 200 {favourites, points, said} or {cancelled: true, said}; 409 with no box here
        (--no-window), a box already open, no favourite or a newer file; 500 not read or not written."""
        return await self._favourites_file(request, "save")

    async def _import_favourites(self, request: web.Request) -> web.Response:
        """POST /api/favourites/import {}: merges the file the user chooses in Windows' Open box. 200 {added,
        updated, points, said} or {cancelled: true, said}; 400 not a favourites file (or a newer format); 409 with
        no box here, a box already open, too many favourites or a newer file; 500 not saved (nothing changed)."""
        return await self._favourites_file(request, "open")

    # One favourite's trips, path and file (docs/ARCHITECTURE.md, "Favourites (part 2)").

    @staticmethod
    def _utc_query(request: web.Request, name: str) -> tuple[int | None, bool]:
        """A time of the query (whole UTC seconds since 1970), or None when it is not given; False when it is not
        one."""
        raw = request.query.get(name)
        if raw is None or raw == "":
            return None, True
        if not re.fullmatch(r"[0-9]{1,11}", raw):
            return None, False
        return int(raw), True

    async def _get_favourite_path(self, request: web.Request) -> web.Response:
        """GET /api/favourites/<id>/path?from=&to=: one favourite's positions between two times (UTC seconds,
        either may be left out), at most 5,000 (thinned), each [t, lat, lon, alt_ft]. A plane hidden at its owner's
        request answers only that it is hidden."""
        refused = self._page_only(request)
        if refused:
            return refused
        t_from, good_from = self._utc_query(request, "from")
        t_to, good_to = self._utc_query(request, "to")
        if not (good_from and good_to) or (t_from is not None and t_to is not None and t_from > t_to):
            return self._reply({"error": "from and to: whole UTC seconds since 1970, from not after to"}, 400)
        status, answer = await self.favourites.path(request.match_info["id"], t_from, t_to)
        return self._reply(answer, status)

    async def _get_favourite_trips(self, request: web.Request) -> web.Response:
        """GET /api/favourites/<id>/trips?limit=: one favourite's voyages and port stays (a ship) or flights (a
        plane), newest first (at most limit, 1 to 500; 100 when not given). A hidden plane: only that it is hidden."""
        refused = self._page_only(request)
        if refused:
            return refused
        raw = request.query.get("limit")
        if raw is None or raw == "":
            limit = FAVOURITE_TRIPS_LIMIT
        elif re.fullmatch(r"[0-9]{1,3}", raw) and 1 <= int(raw) <= FAVOURITE_TRIPS_MOST:
            limit = int(raw)
        else:
            return self._reply({"error": f"limit: a whole number from 1 to {FAVOURITE_TRIPS_MOST}"}, 400)
        status, answer = await self.favourites.trips(request.match_info["id"], limit)
        return self._reply(answer, status)

    def _favourite_credit(self, object_id: str) -> str:
        """The credit line of one favourite's file: the feeds of its kind this app takes positions from, and the
        place lists its places are named from."""
        layer = "ships" if object_id.startswith("s:") else "planes"
        feeds = []
        for source in self.sources:
            if source.kind != layer:
                continue
            try:
                words = source.credit_text() or source.label
            except Exception:
                words = source.label
            if words and words not in feeds:
                feeds.append(words)
        credit = "Credit: positions as received from " + ("; ".join(feeds) if feeds else "the app's live feeds") + "."
        places = self.places
        if places is not None:
            lists = [one["credit_detail"] for one in places.credits() if one.get("credit_detail")]
            if lists:
                credit += " Place names: " + "; ".join(lists) + "."
        return " ".join(credit.split())

    async def _export_favourite(self, request: web.Request) -> web.Response:
        """POST /api/favourites/<id>/export {"format": "csv" | "gpx", "what": "path" | "trips", "from"?, "to"?}: one
        favourite's positions or trips into the file the user chooses in Windows' Save box (the engine opens it; the
        page never names or receives a path). 200 {points, trips, said} or {cancelled: true, said}; 409 with no box
        here (--no-window), a box already open, a plane hidden at its owner's request, or nothing recorded; 404 not
        starred; 500 not read or not written."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        times = [body.get(name) for name in ("from", "to")]
        if (not set(body) <= {"format", "what", "from", "to"} or body.get("format") not in FAVOURITE_EXPORT_TYPES
                or body.get("what") not in ("path", "trips")
                or any(value is not None and (type(value) is not int or not 0 <= value < 2 ** 40) for value in times)
                or (None not in times and times[0] > times[1])):
            return self._reply({"error": 'wanted: {"format": "csv" or "gpx", "what": "path" or "trips", '
                                         '"from": UTC seconds or null, "to": UTC seconds or null}'}, 400)
        words = FILE_BOX_WORDS["save"]
        if self.file_boxes is None:
            return self._reply({"error": words["none"]}, 409)
        if self._file_box_open:
            return self._reply({"error": FILE_BOX_WORDS["busy"]}, 409)
        object_id, fmt, what = request.match_info["id"], body["format"], body["what"]
        self._file_box_open = True
        try:
            status, prepared = await self.favourites.prepare_export(object_id, *times)
            if status != 200:
                return self._reply({"error": prepared}, status)
            try:
                path = await self._file_box("save", self.favourites.export_name(object_id, fmt, what),
                                            FAVOURITE_EXPORT_TYPES[fmt])
            except Exception as error:
                log.warning("the save box could not be opened: %s", type(error).__name__)
                return self._reply({"error": words["failed"]}, 500)
            if path is None:
                return self._reply({"cancelled": True, "said": words["cancelled"]})
            status, answer = await self.favourites.export_one(prepared, path, fmt, what,
                                                              self._favourite_credit(object_id))
        finally:
            self._file_box_open = False
        return self._reply(answer, status)

    async def _post_test_favourites(self, request: web.Request) -> web.Response:
        """--source fake only: {"hide": "<plane id>"} or {"show": ...} marks a made-up plane hidden at its
        owner's request (or not) from now on; {"drop": "<id>"} puts a made-up ship or plane out of range (gone
        from the picture until {"back": ...}); {"flush": true} writes the waiting positions now; {"boxes": {"save":
        name or null, "open": name or null}} puts made-up Save and Open boxes in (each answers that file of the data
        folder's test-boxes\\ at once, or Cancel for null; no real box is ever opened), {"boxes": null} takes them
        out (as --no-window has none); {"seed": {"id": "<a starred id>", "points": [[t, lat, lon, speed_kn, course,
        alt_ft], ...]}} writes made-up positions for it, as the recorder would have ("Favourites (part 2)": its
        trips and track). The list."""
        body = await self._json_object(request)
        if set(body) == {"seed"}:
            seed = body["seed"]
            points = seed.get("points") if isinstance(seed, dict) and set(seed) == {"id", "points"} else None
            if not isinstance(points, list) or len(points) > 50_000 or not all(_seed_point(one) for one in points):
                return web.json_response({"error": 'wanted: {"seed": {"id": id, "points": [[t, lat, lon, speed_kn, '
                                                   'course, alt_ft], ...]}}'}, status=400)
            if not await self.favourites.seed_for_tests(seed["id"], [tuple(one) for one in points]):
                return web.json_response({"error": "not one of the favourites"}, status=400)
            return self._reply(await self.favourites.answer())
        if set(body) == {"boxes"}:
            boxes = body["boxes"]
            if boxes is None:
                self.file_boxes = None
            elif favourites_exchange.FolderBoxes.wanted(boxes):
                self.file_boxes = favourites_exchange.FolderBoxes(self.home / "test-boxes", boxes.get("save"),
                                                                  boxes.get("open"))
            else:
                return web.json_response({"error": 'wanted: {"boxes": {"save": name or null, "open": name or null}}'},
                                         status=400)
            return self._reply(await self.favourites.answer())
        wanted = ("hide", "show", "drop", "back")
        if len(body) != 1 or not (any(isinstance(body.get(name), str) for name in wanted) or body.get("flush") is True):
            return web.json_response(
                {"error": 'wanted: {"hide": id}, {"show": id}, {"drop": id}, {"back": id} or {"flush": true}'},
                status=400)
        if body.get("flush") is True:
            await self.favourites.flush()
        elif "drop" in body or "back" in body:
            object_id = body.get("drop") or body.get("back")
            fakes = [source for source in self.sources if hasattr(source, "drop")]
            done = [(source.drop if "drop" in body else source.back)(object_id) for source in fakes]
            if not any(done):
                return web.json_response({"error": "not a made-up ship or plane held now"}, status=400)
        else:
            plane = body.get("hide") or body.get("show")
            planes = [source for source in self.sources if source.kind == "planes" and hasattr(source, "hide")]
            if not plane.startswith("p:") or not planes:
                return web.json_response({"error": "not a made-up plane"}, status=400)
            for source in planes:
                (source.hide if "hide" in body else source.show)(plane)
            self.favourites.check_hidden()
        return self._reply(await self.favourites.answer())

    def _favourites_changed(self) -> None:
        """The starred set or a plane's hidden state changed: every window hears it (the hover card's star)."""
        if self._loop is not None:
            self._soon(self._send(self.favourites.message()))

    async def _favourites_forever(self) -> None:
        """Every few seconds: the hiding rule over the starred planes held, a write when one is due, the trim."""
        while True:
            await asyncio.sleep(FAVOURITES_SWEEP_S)
            try:
                await self.favourites.sweep()
            except Exception:
                log.exception("the favourites' sweep failed")

    def _destination(self, item: list, fields: list) -> dict | None:
        """Where a ship says it is going, read (docs/ARCHITECTURE.md, "Places
        and ship destinations"); for a plane, where the route its feed already
        holds says it is going ("Ports and airports on the map", "planned");
        None when it says nothing. Read from the lists on this PC only."""
        if item[I_KIND] == KIND_PLANE:
            source = next((s for s in self.sources if s.id == self.world.owner(item[I_ID])), None)
            try:
                if source is None or source.hidden(item[I_ID]):
                    return None
                return infra.plane_destination(self.places, source.route_of(item[I_ID]),
                                               item[I_LAT], item[I_LON], item[I_SPEED])
            except Exception:  # a broken place file must not cost the panel its other rows
                log.exception("could not read the route of %s", item[I_ID])
                return None
        raw = next((value for label, value in fields if label == "Destination"), None)
        if item[I_KIND] != KIND_SHIP or not isinstance(raw, str) or not raw:
            return None
        try:
            return self.destinations.read(raw, item[I_LAT], item[I_LON], item[I_SPEED], item[I_COURSE])
        except Exception:  # a broken place file must not cost the panel its other rows
            log.exception("could not read the destination %r", raw)
            return None

    async def _describe_once(self, owner, object_id: str) -> tuple[list, list[str]]:
        """_describe, shared: whoever asks about an object while it is being
        described waits for that same description. (The panel asks for the
        details and the photo together; a feed that fetches its record of a
        ship must have it in hand before the photo is looked for.)"""
        task = self._describing.get(object_id)
        if task is None:
            task = asyncio.get_running_loop().create_task(self._describe(owner, object_id))
            self._describing[object_id] = task

            def done(finished: asyncio.Task) -> None:
                if self._describing.get(object_id) is finished:
                    del self._describing[object_id]
            task.add_done_callback(done)
        # Shielded: one caller going away must not take the description from the other.
        return await asyncio.shield(task)

    async def _describe(self, owner, object_id: str) -> tuple[list, list[str]]:
        """The detail rows of an object, and the labels of the feeds they came
        from. The feed whose report is on the map speaks first; any other
        running feed of the same layer that knows the object adds the rows the
        first one lacks (a second ship feed may know the owner or the photo)."""
        others = [s for s in self.sources
                  if s is not owner and s.kind == owner.kind and s.state != "off"]

        async def ask(source) -> list:
            try:
                async with asyncio.timeout(DESCRIBE_SECONDS):
                    return [tuple(row) for row in await source.describe(object_id)]
            except Exception:  # one feed's trouble must not empty the panel
                log.exception("source %s could not describe %s", source.id, object_id)
                return []

        answers = await asyncio.gather(*(ask(source) for source in [owner, *others]))
        fields, told_by = list(answers[0]), [owner.label]
        have = {label for label, _ in fields}
        for source, rows in zip(others, answers[1:]):
            added = False
            for label, value in rows:
                if label == CREDIT_ROW or label in OWN_REPORT_ROWS or label in have:
                    continue
                fields.append((label, value))
                have.add(label)
                added = True
            if not added:
                continue
            told_by.append(source.label)
            # What was borrowed is credited too: one credit row, at the foot,
            # naming everybody once (one feed's credit may include the other's).
            first = next((row for row in fields if row[0] == CREDIT_ROW), None)
            if first is not None:
                fields.remove(first)
            names: list[str] = []
            for credit in (first[1] if first else "", dict(rows).get(CREDIT_ROW, "")):
                names += [name for name in credit.split(". ") if name and name not in names]
            if names:
                fields.append((CREDIT_ROW, ". ".join(names)))
        return fields, told_by

    # -------------------------------------------------------------- photos

    async def _get_photo(self, request: web.Request) -> web.Response:
        """One photo of a ship or plane, for the top of its details panel
        (shape in docs/ARCHITECTURE.md, "Photos"). Asked only when a panel
        opens. Whatever goes wrong, the answer is "none found", never an error."""
        object_id = request.match_info["id"]
        owner = next((s for s in self.sources if s.id == self.world.owner(object_id)), None)
        if owner is None:
            return self._reply(NOT_FOUND)
        hints: dict = {}
        if self.photos.needs_hints:
            # What the feeds know of it: the registration, the IMO number, and
            # where a feed's own record says a picture is.
            try:
                fields, _ = await self._describe_once(owner, object_id)
            except Exception:
                log.exception("could not describe %s for its photo", object_id)
                fields = []
            rows = {row[0]: row[1] for row in fields}
            hints = {"registration": rows.get("Registration"), "imo": rows.get("IMO")}
            for source in self.sources:
                if source.kind != owner.kind or source.state == "off":
                    continue
                try:
                    hints.update({k: v for k, v in source.photo_hints(object_id).items() if v})
                except Exception:
                    log.exception("source %s gave no photo hints for %s", source.id, object_id)
        return self._reply(await self.photos.look(object_id, hints))

    async def _photo_sample(self, request: web.Request) -> web.Response:
        """A made-up picture for the made-up photos of --source fake (404 otherwise)."""
        picture = self.photos.sample(request.match_info["name"])
        if picture is None:
            raise web.HTTPNotFound()
        return web.Response(body=picture, content_type="image/svg+xml", headers={
            "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
            # A drawing, nothing else: opened by itself it may load and run nothing.
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})

    # ------------------------------------------------- cameras and weather

    async def _get_cameras(self, request: web.Request) -> web.Response:
        """The camera markers inside a box: nothing while the layer is off or
        the map is zoomed out further than CAMERA_FIRST_ZOOM; between that and
        CAMERA_MIN_ZOOM only the sources shown from further out (each
        source's min_zoom: the hand-picked YouTube streams)."""
        try:
            bbox = [float(value) for value in request.query.get("bbox", "").split(",")]
            zoom = float(request.query.get("zoom", ""))
        except ValueError:
            bbox, zoom = [], math.nan
        if len(bbox) != 4 or not all(map(math.isfinite, [*bbox, zoom])):
            return web.json_response(
                {"error": "wanted: bbox=west,south,east,north and zoom, as numbers"}, status=400)
        found = []
        if self.layers["cameras"] and zoom >= CAMERA_FIRST_ZOOM:
            # A source that is asked per view (Windy) fetches what it lacks
            # here first; a slow one is not waited for long.
            await self.cameras.look(bbox, zoom)
            found = self.cameras.query(bbox, CAMERA_LIMIT + 1, zoom)
        # The name rides along as a sixth value, so that the window's hover
        # card needs no request of its own (for Windy it would cost one of theirs).
        return self._reply({"cameras": [[*camera.marker(), camera.name] for camera in found[:CAMERA_LIMIT]],
                            "more": len(found) > CAMERA_LIMIT, "min_zoom": CAMERA_MIN_ZOOM,
                            "first_zoom": CAMERA_FIRST_ZOOM})

    async def _get_camera(self, request: web.Request) -> web.Response:
        """Everything the details panel shows of one camera."""
        record = await self.cameras.describe_fresh(request.match_info["id"])
        if record is None:
            raise web.HTTPNotFound()
        credit = record["credit"]
        if record["mode"] == "youtube" and record["extra"]:
            # A stream belongs to its channel, which is named in `extra`.
            credit = f"{record['extra']}. {credit}".rstrip(". ")
        # The other cameras on the same spot (they share one marker), this one included.
        same = sorted([other.id, other.name, other.mode, other.direction] for other, _ in
                      self.cameras.near(record["lat"], record["lon"], SAME_PLACE_KM, SAME_PLACE_LIMIT))
        return self._reply({
            "id": record["id"], "name": record["name"], "mode": record["mode"],
            "kind": record["kind"], "lat": record["lat"], "lon": record["lon"],
            "url": record["url"], "still_url": record["still"], "refresh_s": record["refresh_s"],
            "direction": record["direction"], "source": record["source_label"],
            "credit": credit, "credit_link": record["credit_link"], "licence": record["licence"],
            "page": record["page"],
            # Beyond the contract's list; each may be null.
            "source_id": record["source"], "bearing": record["bearing"], "extra": record["extra"],
            "list_fetched": record["list_fetched"],      # when the source's list was fetched
            "player": record.get("player"),              # the owner's player, to show in a frame (Windy)
            "updated": record.get("updated"),            # when the picture was taken, where the source says
            "reask": record.get("reask", False),         # true: ask again for each new picture (addresses expire)
            "credit_also": record.get("credit_also"),    # a second credit link the terms ask for (Windy)
            "live_link": record.get("live_link"),        # the owner's live stream, for the PC's browser only (Windy)
            "runs_it": record.get("runs_it"),            # who runs the camera: owner, channel or unknown (YouTube)
            "operator": record.get("operator"),          # its short name (YouTube)
            "delay_min": record.get("delay_min"),        # minutes the stream is behind live (YouTube), or null
            "same_place": same if len(same) > 1 else [],  # [[id, name, mode, direction], ...]
        })

    async def _post_open(self, request: web.Request) -> web.Response:
        """Open a camera's own page, the page of a ship's or plane's photo,
        the page of a news item, one of the Settings panel's fixed
        addresses, or the YouTube channel of a race's series in the PC's
        browser; or the data folder in Explorer. The window names the
        camera, the object, the item, the link, the race or the folder; the
        address is the one the engine holds or builds for it, never one the
        window sends."""
        body = await self._json_object(request)
        camera_id, photo_of, news_id = body.get("camera"), body.get("photo"), body.get("news")
        folder, link, race_id = body.get("folder"), body.get("link"), body.get("race")
        hazard_id, place, country = body.get("hazard"), body.get("place"), body.get("country")
        advisory, world, briefing = body.get("advisory"), body.get("world"), body.get("briefing")
        named = [value for value in (camera_id, photo_of, news_id, folder, link, race_id, hazard_id, place, country,
                                     advisory, world, briefing)
                 if value is not None]
        if (len(named) != 1 or not isinstance(named[0], str)
                or (folder is not None and folder != "data")
                or (link is not None and link not in LINKS and link != RELEASE_LINK
                    and self._map_link(link) is None)):
            return web.json_response(
                {"error": 'wanted exactly one of: {"camera": "<id>"}, {"photo": "<object id>"}, '
                          '{"news": "<id>"}, {"folder": "data"}, '
                          '{"link": "windy-keys" | "openwaters-token" | "openwaters-token-page" | "project" '
                          '| "release" | "map:<id>"}, '
                          '{"race": "<id>"}, {"hazard": "<id>"}, '
                          '{"place": "wikipedia:<id>" | "site:<id>"}, '
                          '{"country": "wikipedia:<key>" | "licence"}, {"advisory": "<gov>:<key>"}, '
                          '{"world": "page:<day>" | "<event id>/link:<n>" | "<event id>/topic:<n>" | "licence" '
                          '| "portal"}, {"briefing": "<day>/press:<n>" | "<day>/wiki:<n>"}'}, status=400)
        if briefing is not None:
            return await self._open_briefing_link(briefing)
        if world is not None:
            return await self._open_world_page(world)
        if advisory is not None:
            return await self._open_advisory_page(advisory)
        if country is not None:
            return await self._open_country_page(country)
        if place is not None:
            return await self._open_place_page(place)
        if hazard_id is not None:
            return await self._open_hazard_page(hazard_id)
        if race_id is not None:
            return await self._open_race_stream(race_id)
        if photo_of is not None:
            return await self._open_photo_page(photo_of)
        if news_id is not None:
            return await self._open_news_page(news_id)
        if folder is not None:
            return await self._open_data_folder()
        if link is not None:
            address = LINKS.get(link) or self._map_link(link)
            if link == RELEASE_LINK:
                # The newest release's page, only under the project's releases (updates.py checks it).
                address = self.updates.release_page()
                if address is None:
                    return web.json_response({"error": "there is no release page to open"}, status=404)
            try:
                await asyncio.to_thread(self.open_in_browser, address)
            except Exception:
                log.exception("could not open the browser for the link %s", link)
                return web.json_response({"error": "the browser could not be opened"}, status=500)
            return web.Response(status=204)
        camera = self.cameras.get(camera_id)
        if camera is None:
            raise web.HTTPNotFound()
        # A link-only camera's `url` IS its page (its `page`, if it has one,
        # is only a page about it, such as its OpenStreetMap entry).
        address = camera.url if camera.mode == "link" else camera.page
        if address is None or why_not(address) is not None:
            return web.json_response({"error": "this camera has no page to open"}, status=404)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for camera %s", camera_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _open_photo_page(self, object_id: str) -> web.Response:
        """The page of the photo last answered for this object: only one the
        photo look-up holds, and only on a photo service's own page host
        (photos.page_of checks both)."""
        address = self.photos.page_of(object_id)
        if address is None:
            return web.json_response({"error": "there is no photo page to open"}, status=404)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for the photo of %s", object_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _open_data_folder(self) -> web.Response:
        """The data folder in Windows' Explorer: that one fixed folder, never a path from the page."""
        if self.open_folder is None:
            return web.json_response({"error": "the folder could not be opened"}, status=500)
        try:
            self.home.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(self.open_folder, str(self.home))
        except Exception as error:
            # The type only: an error about a folder names its full path, and with it the user's name.
            log.warning("could not open the data folder: %s", type(error).__name__)
            return web.json_response({"error": "the folder could not be opened"}, status=500)
        return web.Response(status=204)

    async def _get_weather(self, request: web.Request) -> web.Response:
        return self._reply(self.weather.reading())

    async def _get_weather_at(self, request: web.Request) -> web.Response:
        """The weather of the spot under the resting pointer (docs/ARCHITECTURE.md,
        "Weather under the pointer"). The spot is never logged: where the user points is theirs."""
        query = request.query
        try:
            if set(query) != {"lat", "lon"} or len(query) != 2:
                raise ValueError
            lat, lon = float(query["lat"]), float(query["lon"])
            if not (math.isfinite(lat) and math.isfinite(lon)):
                raise ValueError
        except ValueError:
            return self._reply({"error": "wanted: lat and lon"}, 400)
        if cell_of(lat, lon) is None:                 # not a place on Earth: refused whether Weather is on or off
            return self._reply({"error": "wanted: lat and lon"}, 400)
        if not self.layers["weather"]:
            return self._reply({"error": "the Weather layer is off"}, 409)

        def wanted() -> bool:
            # The window gave up (the pointer moved on): its request is not sent to Open-Meteo after all.
            transport = request.transport
            return transport is not None and not transport.is_closing()

        try:
            return self._reply(await self.weather.here(lat, lon, wanted))
        except ValueError:
            return self._reply({"error": "wanted: lat and lon"}, 400)

    # ------------------------------------------------------- weather maps

    def _wx_answer(self) -> dict:
        """WXMAPS: the forecast maps, with the radar's RADAR in it. `rev` covers both: each part's
        own rev only grows, so their sum grows with every change of either (the page keeps the
        newest it has seen, whichever way it came)."""
        made = self.wxmaps.answer()
        return {**made, "rev": made["rev"] + self.wxradar.rev, "radar": self.wxradar.answer()}

    async def _get_wx(self, request: web.Request) -> web.Response:
        return self._reply(self._wx_answer())

    async def _post_wx_time(self, request: web.Request) -> web.Response:
        body = await self._json_object(request)
        ahead = body.get("ahead")
        if (set(body) != {"ahead"} or not isinstance(ahead, int) or isinstance(ahead, bool)
                or not 0 <= ahead <= AHEAD_MOST or ahead % STEP_HOURS):
            return self._reply({"error": f"ahead must be one of 0, {STEP_HOURS}, ... {AHEAD_MOST}"}, 400)
        if not self.wxmaps.on:
            return self._reply({"error": "no forecast map is on"}, 409)
        self.wxmaps.set_ahead(ahead)
        return self._reply(self._wx_answer())

    async def _get_wx_tile(self, request: web.Request) -> web.StreamResponse:
        info = request.match_info
        layer, run, name = info["layer"], info["run"], info["name"]
        numbers = (info["hour"], info["z"], info["x"], name[:-4])
        if (layer not in WX_LAYERS or not WX_RUN.fullmatch(run) or not name.endswith(".png")
                or not all(WX_NUMBER.fullmatch(number) for number in numbers)):
            raise web.HTTPNotFound()
        hour, z, x, y = (int(number) for number in numbers)
        # ?globe=1: the globe's tile, with its polar caps (docs/ARCHITECTURE.md, "Globe"); nothing else is asked.
        query = list(request.query.items())
        if query not in ([], [("globe", "1")]):
            raise web.HTTPNotFound()
        made = await self.wxmaps.tile(layer, run, hour, z, x, y, globe=bool(query))
        if made is None:
            raise web.HTTPNotFound()
        # The address names the run and the hour: its picture never changes.
        return web.Response(body=made, content_type="image/png",
                            headers={"Cache-Control": "private, max-age=86400"})

    async def _get_wx_field(self, request: web.Request) -> web.StreamResponse:
        """The wind's numbers for the page's moving lines (docs/ARCHITECTURE.md, "Weather maps", "Wind")."""
        info = request.match_info
        layer, run, hour = info["layer"], info["run"], info["hour"]
        if layer != "wind" or not WX_RUN.fullmatch(run) or not WX_NUMBER.fullmatch(hour) or request.query:
            raise web.HTTPNotFound()
        made = await self.wxmaps.field(layer, run, int(hour))
        if made is None:
            raise web.HTTPNotFound()
        # The address names the run and the hour: its numbers never change.
        return web.Response(body=made, content_type="application/octet-stream",
                            headers={"Cache-Control": "private, max-age=86400"})

    async def _get_wx_radar(self, request: web.Request) -> web.StreamResponse:
        """One radar picture, fetched by the engine from RainViewer (docs/ARCHITECTURE.md, "Radar")."""
        info = request.match_info
        frame, name = info["frame"], info["name"]
        numbers = (info["z"], info["x"], name[:-4])
        if (not WX_RUN.fullmatch(frame) or not name.endswith(".png") or request.query
                or not all(WX_NUMBER.fullmatch(number) for number in numbers)):
            raise web.HTTPNotFound()
        z, x, y = (int(number) for number in numbers)
        try:
            made = await self.wxradar.tile(int(frame), z, x, y)
        except RadarBusy:
            return web.Response(status=503, headers={"Retry-After": "60", "Cache-Control": "no-store"})
        if made is None:
            raise web.HTTPNotFound()
        # A frame's pictures never change; RainViewer drops a frame after about two hours.
        return web.Response(body=made, content_type="image/png", headers={"Cache-Control": "private, max-age=3600"})

    def _wxmaps_changed(self) -> None:
        self._soon(self._send({"t": "wxmaps", **self._wx_answer()}))
        self._status_changed()

    def _wxradar_changed(self) -> None:
        self._soon(self._send({"t": "wxmaps", **self._wx_answer()}))
        self._status_changed()

    # ------------------------------------------------------ from satellites

    async def _get_space(self, request: web.Request) -> web.Response:
        """The four From satellites layers (docs/ARCHITECTURE.md, "From satellites")."""
        return self._reply(self.space.answer())

    async def _get_space_fires(self, request: web.Request) -> web.Response:
        """The fire hot spots of one data version, as the small binary the map reads (docs/ARCHITECTURE.md, "From
        satellites", "Fire hot spots"); another version (older, or not yet), or the layer off: 404."""
        name = request.match_info["name"]
        body = self.space.fires_data(name[:-4]) if name.endswith(".bin") and not request.query else None
        if body is None:
            raise web.HTTPNotFound()
        return web.Response(body=body, content_type="application/octet-stream",
                            headers={"Cache-Control": "private, max-age=86400"})

    async def _get_space_tile(self, request: web.Request) -> web.StreamResponse:
        """One tile of the live clouds, the aurora or the radio fade (docs/ARCHITECTURE.md, "From satellites")."""
        info = request.match_info
        kind, stamp, name = info["kind"], info["stamp"], info["name"]
        numbers = (info["z"], info["x"], name[:-4])
        if (kind not in ("clouds", "aurora", "radio") or not name.endswith(".png") or request.query
                or not all(WX_NUMBER.fullmatch(number) for number in numbers)):
            raise web.HTTPNotFound()
        z, x, y = (int(number) for number in numbers)
        try:
            made = await self.space.tile(kind, stamp, z, x, y)
        except SpaceBusy:
            return web.Response(status=503, text="busy", headers={"Retry-After": "60", "Cache-Control": "no-store"})
        if made is None:
            raise web.HTTPNotFound()
        body, cache = made
        return web.Response(body=body, content_type="image/png", headers={"Cache-Control": cache})

    async def _post_test_space(self, request: web.Request) -> web.Response:
        """--source fake only: the made-up layers' mode ({} changes nothing), and how many rounds each made."""
        body = await self._json_object(request)
        mode = body.get("mode")
        if set(body) - {"mode"} or (mode is not None and mode not in SPACE_TEST_MODES):
            return web.json_response({"error": f"wanted: {{}} or {{\"mode\": one of {', '.join(SPACE_TEST_MODES)}}}"},
                                     status=400)
        return self._reply(self.space.test(mode))

    def _space_changed(self) -> None:
        """The From satellites layers' on_change: tell the windows, but at most every 5 seconds."""
        self._status_changed()
        if self._space_waiting:
            return
        self._space_waiting = True
        self._soon(self._send_space_when_due())

    async def _send_space_when_due(self) -> None:
        try:
            wait = self._space_sent + SPACE_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._space_waiting = False
        if self.space.any_on():
            await self._send_space()

    async def _send_space(self) -> None:
        """The "space" message: the four layers' parts (a layer that is off: {"on": false})."""
        self._space_sent = time.monotonic()
        await self._send(self.space.message())

    # ------------------------------------------------------ the Settings panel
    # docs/ARCHITECTURE.md, "Settings panel", "Routes". Every answer of these
    # routes, errors included, goes through _reply, and so through Keys.redact.

    def _move_openwaters_token(self) -> None:
        """At start, before the sources are made: a token found in settings.json
        moves to keys.json (docs/ARCHITECTURE.md, "The real feeds", AMENDED).
        Nothing here says the token itself, in a log line or anywhere."""
        old = self.settings.private(OPENWATERS_TOKEN)
        if old is None:
            return
        self.keys.watch(old)                    # blanked from now on, whatever happens to it
        if not key_shape_ok(old):
            log.warning("settings.json: openwaters_token does not look like a token; it is not used")
            return
        if not self.keys.file_readable:
            # Nothing is moved; the token is used from settings.json, as before.
            if not self.keys.has(OPENWATERS_TOKEN):
                self.keys.set(OPENWATERS_TOKEN, old)
            log.warning("keys.json could not be read: the Open Waters token stays in settings.json")
            return
        held = self.keys.get(OPENWATERS_TOKEN)
        if held is None:
            try:
                save_keys(self.home, OPENWATERS_TOKEN, old)
            except (KeysFileUnreadable, OSError) as error:
                self.keys.set(OPENWATERS_TOKEN, old)
                log.warning("the Open Waters token could not be moved to keys.json (%s); "
                            "it stays in settings.json", type(error).__name__)
                return
            self.keys.set(OPENWATERS_TOKEN, old)
            if self.settings.drop_private(OPENWATERS_TOKEN):
                log.info("the Open Waters token moved from settings.json to keys.json")
            else:
                log.warning("the Open Waters token was copied to keys.json, but settings.json could not "
                            "be changed; the copy there is unused and taken out at a later start")
        elif held == old:
            if self.settings.drop_private(OPENWATERS_TOKEN):
                log.info("the Open Waters token was in both files; taken out of settings.json")
            else:
                log.warning("the Open Waters token is in both files and settings.json could not be "
                            "changed; the copy there is unused and taken out at a later start")
        else:
            log.info("settings.json holds a different Open Waters token; the one in keys.json "
                     "is used and the other is left where it is, unused")

    def _page_only(self, request: web.Request) -> web.Response | None:
        """The extra rules of the panel's routes: the page's own header on
        every request, and on a write an Origin that is there and is ours."""
        if request.headers.get(PAGE_HEADER) != "1":
            return self._reply({"error": "not from the page"}, 403)
        if request.method in ("PUT", "POST", "DELETE"):
            port = request.transport.get_extra_info("sockname")[1]
            if request.headers.get("Origin") != f"http://127.0.0.1:{port}":
                return self._reply({"error": "wrong origin"}, 403)
        return None

    async def _page_body(self, request: web.Request) -> tuple[dict | None, web.Response | None]:
        """The JSON object of a panel request, or the answer that refuses it."""
        try:
            return await self._json_object(request), None
        except web.HTTPException as refused:
            return None, self._reply({"error": "the body must be a JSON object sent as application/json"},
                                     refused.status)

    def _key_row(self, name: str) -> dict:
        """KEYROW of the contract: whether set, and the last four characters of
        a long key. Nothing else of a key, ever."""
        known = KEY_NAMES[name]
        return {"name": name, "label": known.label, "set": self.keys.has(name),
                "ends": None if name == MAATS_SERVER else self.keys.ends(name),
                "used": known.used, "testable": known.testable, "test": self._tests.get(name)}

    def _map_pass_of(self, body: dict) -> tuple[str | None, web.Response | None]:
        """Server maps: the canonical map pass from {"value": pass} or {"value": key, "address": address}, or the
        answer that refuses it (plain words). A pass that can be used is blanked from every answer from now on."""
        value, address = body.get("value"), body.get("address")
        if address is not None and not isinstance(address, str):
            return None, self._reply({"error": "The address must be text."}, 400)
        try:
            made = serverlink.pass_from(value, address)
        except serverlink.PassProblem as problem:
            return None, self._reply({"error": str(problem)}, 400)   # never the words sent, and nothing kept
        self.keys.watch(made)                   # the pass, and with it its address and its key on their own
        return made, None

    def _known_key(self, name: str) -> web.Response | None:
        return None if name in KEY_NAMES else self._reply({"error": "unknown key name"}, 400)

    def _too_soon(self, name: str) -> web.Response | None:
        """429 within 30 s of the last test of this name; else the test is counted now."""
        now = time.monotonic()
        last = self._tested_at.get(name)
        if last is not None and now - last < TEST_GAP_SECONDS:
            return self._reply({"error": _too_soon_words(TEST_GAP_SECONDS - (now - last))}, 429)
        self._tested_at[name] = now
        return None

    def _openwaters_source(self) -> OpenWaters | None:
        return next((source for source in self.sources if isinstance(source, OpenWaters)), None)

    async def _ask_service(self, name: str, key: str) -> dict:
        """One test of one key: TEST of the contract (kept as the last test of that name)."""
        said = None
        if name == MAATS_SERVER:
            # The map pass (already in its canonical shape): one ask of the server's index.json.
            try:
                address, bare = serverlink.parse_pass(key)
            except serverlink.PassProblem:      # a saved pass spoilt by hand in keys.json
                address = bare = None
            if address is None or bare is None:
                result, said = keytest.NO_ANSWER, SAID_PASS_UNREADABLE
            elif self.source_choice == "fake":
                result, said = await keytest.ask_maats_server(address, bare, fetch=self.mapserver.made_up.fetch)
            elif self.source_choice != "live":
                result, said = keytest.NO_ANSWER, keytest.NONE_SAID
            else:
                result, said = await keytest.ask_maats_server(address, bare, base=self.mapserver.link.base_override)
        elif self.source_choice == "fake":
            result = await keytest.ask_fake(key)
        elif self.source_choice != "live":
            result, said = keytest.NO_ANSWER, keytest.NONE_SAID
        elif name == WINDY_WEBCAMS:
            result = await keytest.ask_windy(key, self.windy_api)
        else:
            source = self._openwaters_source()
            reasons: list[str] = []
            result = await keytest.ask_openwaters(
                key, self.openwaters_base, budget=source.stream_budget if source is not None else None,
                said=reasons)
            if result == keytest.REFUSED and reasons:
                said = reasons[0]          # Open Waters named its reason: the engine's sentence for it
        test = {"result": result, "said": said or keytest.SAID[(name, result)], "at": time.time()}
        self._tests[name] = test
        if result == keytest.ACCEPTED:
            self._accepted[name] = (self._fingerprint(key), time.monotonic())
        else:
            self._accepted.pop(name, None)
        log.info("key test of %s: %s", name, result)
        return test

    def _fingerprint(self, key: str) -> bytes:
        return hmac.new(self._accepted_salt, key.encode(), "sha256").digest()

    def _just_accepted(self, name: str, key: str) -> dict | None:
        """The test that accepted this very key less than 30 s ago, or None. Used once."""
        held = self._accepted.pop(name, None)
        if held is None or time.monotonic() - held[1] >= TEST_GAP_SECONDS:
            return None
        if not hmac.compare_digest(held[0], self._fingerprint(key)):
            return None
        test = self._tests.get(name)
        return test if test is not None and test.get("result") == keytest.ACCEPTED else None

    def _keys_file_problem(self) -> web.Response | None:
        try:
            read_keys_file(self.home)
        except KeysFileUnreadable:
            return self._reply({"error": SAID_UNREADABLE}, 409)
        return None

    def _write_key(self, name: str, value: str | None) -> web.Response | None:
        """keys.json changed for one name; the answer that refuses, or None."""
        try:
            save_keys(self.home, name, value)
        except KeysFileUnreadable:
            return self._reply({"error": SAID_UNREADABLE}, 409)
        except OSError as error:
            # The type only: the error names the file's full path, and with it the user's name.
            log.warning("keys.json could not be written: %s", type(error).__name__)
            return self._reply({"error": SAID_UNWRITABLE}, 500)
        return None

    def _set_windy(self, key: str | None) -> bool:
        """Windy's camera source follows the key (--source live only): added,
        replaced or removed at once. Answers whether it was just created."""
        if self.source_choice != "live":
            return False
        existed = self.cameras.has_source(windy.SOURCE_ID)
        if key:
            self.cameras.add_source(windy.WindyWebcams(key, redact=self.keys.redact))
        else:
            self.cameras.remove_source(windy.SOURCE_ID)
        self._status_changed()
        return bool(key) and not existed

    async def _set_openwaters(self, token: str | None) -> bool:
        """The Open Waters feed takes the token now: with Ships on it is
        stopped and started again (its ships blink out for a moment). Answers
        whether it was restarted."""
        source = self._openwaters_source()
        if source is None:
            return False
        async with self._switching:
            source.set_token(token)
            if not self.layers["ships"]:
                return False
            await source.stop()
            self.world.drop_source(source.id)
            if self._view:
                source.set_view(*self._view)
            source.set_follow(self._followed)
            await source.start()
        self.news.ships_changed()
        self._status_changed()
        return True

    async def _get_keys(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply({"keys": [self._key_row(known.name) for known in KNOWN_KEYS]})

    async def _put_key(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        value = body.get("value")
        name = request.match_info["name"]
        # A value refused here goes nowhere (not sent, saved or logged) and is not
        # remembered by the redaction: a plain word sent by mistake must not be
        # blanked out of every later answer.
        refused = self._known_key(name)
        if refused:
            return refused
        if not KEY_NAMES[name].testable:
            return self._reply({"error": "This key is not used by Planeteer - MAATS yet"}, 400)
        if name == MAATS_SERVER:
            value, refused = self._map_pass_of(body)
            if refused:
                return refused
        if not isinstance(value, str) or not key_shape_ok(value.strip()):
            return self._reply({"error": SAID_SHAPE}, 400)
        value = value.strip()
        refused = self._keys_file_problem()
        if refused:
            return refused
        if name == WINDY_WEBCAMS:
            self.keys.watch(value)              # before anything is done with it
            was_set = self.keys.has(name)
            refused = self._write_key(name, value)
            if refused:
                return refused
            self.keys.set(name, value)
            self._tests.pop(name, None)         # a test of the key it replaced says nothing of this one
            created = self._set_windy(value)
            reload = created if self.source_choice == "live" else not was_set
            said = ("Saved. The window reloads once to let Windy's pictures in." if reload
                    else "Saved. Windy's cameras use the new key from now on.")
            return self._reply({"saved": True, "key": self._key_row(name), "test": None,
                                "reload": reload, "said": said})
        # The Open Waters token: tested first, saved only when Open Waters accepted it.
        # The very token the Test button had accepted less than 30 s ago is not asked again.
        test = self._just_accepted(name, value)
        if test is None:
            refused = self._too_soon(name)
            if refused:
                return refused
            self.keys.watch(value)              # before it is sent anywhere
            test = await self._ask_service(name, value)
        if test["result"] != keytest.ACCEPTED:
            if name == MAATS_SERVER:
                said = "Not saved: " + test["said"] + (" The maps on this PC are used as before."
                                                       if self.source_choice in ("live", "fake") else "")
            elif self.source_choice not in ("live", "fake"):
                said = "Not saved: no service is asked with --source none, so the token could not be checked."
            elif test["result"] == keytest.REFUSED:
                said = "Not saved: " + test["said"] + " Ships carry on as before."
            else:
                said = "Not saved: Open Waters did not answer, so the token could not be checked. Try again later."
            return self._reply({"saved": False, "key": self._key_row(name), "test": test,
                                "reload": False, "said": said})
        refused = self._write_key(name, value)
        if refused:
            return refused
        self.keys.set(name, value)
        if name == MAATS_SERVER:
            # The new pass replaces the old one whole: the old key never goes to the new address, nor the other
            # way round. The link starts over with it.
            self.mapserver.configure(value, self.settings.values["map_server_on"])
            self._server_let_in(test)           # the same pass again: a refused link checks again at once
            return self._reply({"saved": True, "key": self._key_row(name), "test": test, "reload": False,
                                "said": test["said"] + " Saved."})
        restarted = await self._set_openwaters(value)
        said = "Open Waters accepted the token. Saved." + (SAID_RELOADS if restarted else "")
        return self._reply({"saved": True, "key": self._key_row(name), "test": test,
                            "reload": False, "said": said})

    async def _test_key(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        value = body.get("value")
        name = request.match_info["name"]
        refused = self._known_key(name)
        if refused:
            return refused
        if not KEY_NAMES[name].testable:
            return self._reply({"error": "This key cannot be tested"}, 400)
        if name == MAATS_SERVER and value is not None:
            value, refused = self._map_pass_of(body)
            if refused:
                return refused
        if value is not None:
            if not isinstance(value, str) or not key_shape_ok(value.strip()):
                return self._reply({"error": SAID_SHAPE}, 400)
            key = value.strip()
        else:
            key = self.keys.get(name)
            if key is None:
                return self._reply({"error": "No key is set to test"}, 400)
        refused = self._too_soon(name)
        if refused:
            return refused
        self.keys.watch(key)                    # before it is sent anywhere
        test = await self._ask_service(name, key)
        if name == MAATS_SERVER and key == self.keys.get(name):
            self._server_let_in(test)           # the saved pass let in again: the link checks again at once
        return self._reply({"key": self._key_row(name), "test": test, "said": test["said"]})

    def _server_let_in(self, test: dict) -> None:
        """The server just accepted the saved map pass (not only "allowance used up"): a link that was
        refused, too new, not reachable or limited checks again now, without a restart."""
        if test["result"] == keytest.ACCEPTED and test["said"] not in keytest.SERVER_ALLOWANCE.values():
            self.mapserver.link.start_over()

    async def _delete_key(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        name = request.match_info["name"]
        refused = self._known_key(name)
        if refused:
            return refused
        # A copy the move could not take goes first: were it left in settings.json,
        # the token would move back into keys.json at the next start.
        if name == OPENWATERS_TOKEN and not self.settings.drop_private(OPENWATERS_TOKEN):
            log.warning("settings.json could not be changed: the Open Waters token was not removed")
            return self._reply({"error": SAID_TOKEN_STAYS}, 500)
        refused = self._write_key(name, None)
        if refused:
            return refused
        self.keys.remove(name)
        self._tests.pop(name, None)
        self._accepted.pop(name, None)
        said = "Removed from this PC."
        if name == WINDY_WEBCAMS:
            self._set_windy(None)
            said += " Windy's cameras are gone."
        elif name == MAATS_SERVER:
            self.mapserver.configure(None, self.settings.values["map_server_on"])
            said += " The maps on this PC are used; the map cache stays until you empty it."
        elif name == OPENWATERS_TOKEN:
            if await self._set_openwaters(None):
                said += SAID_RELOADS
        return self._reply({"key": self._key_row(name), "said": said})

    async def _get_storage(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply(await asyncio.to_thread(storage_of, self.home))

    async def _clear_storage(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        if body.get("what") not in CLEARABLE or len(body) != 1:
            return self._reply({"error": "only the camera lists, the favourites' positions and the map cache can "
                                         "be cleared"}, 400)
        if body["what"] == "map-cache":
            await self.mapserver.clear_cache()
            log.info("the map cache was emptied")
            return self._reply(await asyncio.to_thread(storage_of, self.home))
        if body["what"] == "favourites":
            # Every position recorded for the favourites goes; the favourites stay. Nothing to do without a file.
            if not await self.favourites.clear():
                return self._reply({"error": "The positions could not be cleared just now. Try again in a minute."},
                                   500)
            return self._reply(await asyncio.to_thread(storage_of, self.home))
        async with self._switching:
            if self.layers["cameras"]:
                return self._reply({"error": "Switch Cameras off first"}, 409)
            gone = await asyncio.to_thread(clear_camera_lists, self.home)
            self.cameras.forget_lists()
        log.info("camera lists cleared: %d files", gone)
        return self._reply(await asyncio.to_thread(storage_of, self.home))

    async def _start_places(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        _body, refused = await self._page_body(request)
        if refused:
            return refused
        if self.source_choice not in ("live", "fake"):
            return self._reply({"error": "Nothing is downloaded with --source none"}, 409)
        if self.place_jobs.running:
            return self._reply({"error": "The place lists are already being downloaded"}, 409)
        job = self.place_jobs.start()
        log.info("place-list download started")
        return self._reply({"job": job.answer()}, 202)

    async def _get_places_job(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        job = self.place_jobs.job
        return self._reply({"job": job.answer() if job is not None else None})

    @property
    def places_base_url(self) -> str | None:
        """Tests only: where the place-list tool downloads from (a stand-in on 127.0.0.1)."""
        return self.place_jobs.base_url

    @places_base_url.setter
    def places_base_url(self, address: str | None) -> None:
        self.place_jobs.base_url = address

    # ------------------------------------------------------- maps from your server
    # docs/ARCHITECTURE.md, "Maps from your server". The tiles behind the guard like every map route; the
    # panel's routes behind the panel's rules. The server's address is in no answer, message or log line.

    async def _get_map_tile(self, request: web.Request) -> web.StreamResponse:
        """One tile of a server map, through the map cache (engine/mapserver.py). Never logged."""
        info = request.match_info
        map_id, name = info["map"], info["name"]
        stem, _, ending = name.partition(".")
        known = serverlink.MAPS.get(map_id)
        numbers = (info["z"], info["x"], stem)
        if (known is None or ending != known["ext"] or not all(TILE_NUMBER.fullmatch(number) for number in numbers)
                or len(request.query) != 1 or "b" not in request.query):
            return web.Response(status=404, headers={"Cache-Control": "no-store"})
        z, x, y = (int(number) for number in numbers)
        made = await self.mapserver.tile(map_id, z, x, y, request.query["b"])
        return web.Response(status=made.status, body=made.body or None, headers=made.headers)

    async def _get_server(self, request: web.Request) -> web.Response:
        """SERVERINFO: the server maps as they stand (never the address)."""
        refused = self._page_only(request)
        if refused:
            return refused
        await self.mapserver.refresh_assets()
        return self._reply(self._server_answer())

    def _server_answer(self) -> dict:
        return self.mapserver.answer(self.keys.has(MAATS_SERVER), None, self._packs())     # no ending: the pass stays unseen

    async def _clear_server_cache(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        _body, refused = await self._page_body(request)
        if refused:
            return refused
        await self.mapserver.clear_cache()
        log.info("the map cache was emptied")
        return self._reply(self._server_answer())

    async def _fetch_map_assets(self, request: web.Request) -> web.Response:
        """"Fetch fonts and symbols": the street map from the user's server needs them on this PC. One job of the
        Map library's kind (only the fonts and symbols, tools/get_pack.py --assets-only); 202 + MAPJOB."""
        refused = self._page_only(request)
        if refused:
            return refused
        _body, refused = await self._page_body(request)
        if refused:
            return refused
        if self.source_choice not in ("live", "fake"):
            return self._reply({"error": SAID_NO_DOWNLOADS}, 409)
        if self.map_jobs.running:
            return self._reply({"error": SAID_ANOTHER_MAP}, 409)
        if await self.mapserver.refresh_assets():
            return self._reply({"error": "The fonts and symbols are already on this PC."}, 409)
        # Asked again after the wait, with no await from here to start(): a second press or a map Download in that
        # gap gets the plain sentence, not a 500.
        if self.map_jobs.running:
            return self._reply({"error": SAID_ANOTHER_MAP}, 409)
        job = self.map_jobs.start(mapjob.ASSETS_ENTRY)
        log.info("the fonts and symbols are being fetched")
        return self._reply({"job": job.answer()}, 202)

    async def _post_test_server(self, request: web.Request) -> web.Response:
        """--source fake only: switches the made-up server ({"reachable": bool, "refuse": bool, "limit": null |
        "rate" | "daily" | "monthly", "build": str, "satellite_ready": bool}); the link looks again at once.
        Answers the made-up server's switches and SERVERINFO."""
        body = await self._json_object(request)
        kinds = {"reachable": bool, "refuse": bool, "build": str, "satellite_ready": bool}
        for name, value in body.items():
            fits = (value in (None, "rate", "daily", "monthly") if name == "limit"
                    else name in kinds and isinstance(value, kinds[name]))
            if not fits or (name == "build" and not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", value)):
                return web.json_response({"error": f"bad switch: {str(name)[:40]}"}, status=400)
        switches = self.mapserver.made_up.switch(body)
        if "limit" in body and body["limit"] is None:
            self.mapserver.link.start_over()      # a lifted limit: not the hour a real one waits
        self.mapserver.link.check_soon()
        return self._reply({"server": switches, **self._server_answer()})

    # ------------------------------------------------------- the Map library
    # docs/ARCHITECTURE.md, "Map library". Behind the panel's rules, like the
    # routes above. The engine opens a catalogue entry's own link, deletes only
    # a catalogue entry's own files, and never through a link or junction.

    @property
    def maps_base_url(self) -> str | None:
        """Tests only: where the map tool finds the build list and the build (a stand-in on 127.0.0.1)."""
        return self.map_jobs.base_url

    @maps_base_url.setter
    def maps_base_url(self, address: str | None) -> None:
        self.map_jobs.base_url = address

    @property
    def maps_tool(self) -> str | None:
        """Tests only: a stand-in for the pmtiles command."""
        return self.map_jobs.tool

    @maps_tool.setter
    def maps_tool(self, path: str | None) -> None:
        self.map_jobs.tool = path

    def _packs(self) -> list[dict]:
        """The packs in the folder, but those being removed."""
        return list_packs(self.packs_dir, self._removing)

    @staticmethod
    def _map_link(link: str) -> str | None:
        """POST /api/open {"link": "map:<id>"}: that catalogue entry's own address."""
        entry = mapcatalog.entry(link[4:]) if isinstance(link, str) and link.startswith("map:") else None
        return entry["link"] if entry is not None else None

    def _later_list(self) -> Path:
        return self.packs_dir / REMOVE_AT_START

    def _read_later(self) -> list[str]:
        """The names in remove-at-start.txt that the catalogue names (anything else is ignored)."""
        known = {mapcatalog.file_name(entry["id"]) for entry in mapcatalog.ENTRIES}
        known |= {entry["id"] + ".json" for entry in mapcatalog.ENTRIES}
        try:
            if is_reparse(self._later_list()) or self._later_list().stat().st_size > 64 * 1024:
                return []
            lines = self._later_list().read_text(encoding="utf-8").splitlines()
        except (OSError, ValueError):
            return []
        return [line.strip() for line in lines if line.strip() in known]

    def _write_later(self, names: list[str]) -> None:
        path = self._later_list()
        try:
            if not names:
                if path.is_file() and not is_reparse(path):
                    path.unlink()
                return
            staging = path.with_name(path.name + ".tmp")
            staging.write_text("".join(f"{name}\n" for name in sorted(set(names))), encoding="utf-8")
            os.replace(staging, path)
        except OSError as error:
            log.warning("could not write %s: %s", REMOVE_AT_START, error.strerror)

    def _finish_removals(self) -> None:
        """At start: the maps Windows would not let go of last time are deleted now."""
        if not self.packs_dir.is_dir() or is_reparse(self.packs_dir):
            return
        names = self._read_later()
        if not names:
            if self._later_list().is_file():
                self._write_later([])
            return
        still = []
        for name in names:
            path = self.packs_dir / name
            try:
                if path.is_file() and not is_reparse(path):
                    path.unlink()
                    log.info("removed %s, as asked at the last start", name)
            except OSError:
                still.append(name)
        self._write_later(still)
        self._removing.update(name for name in still if name.endswith((".pmtiles", ".geojson")))

    def _map_job_ended(self, job) -> None:
        """Every map download ends here: the page is told what is in the folder now."""
        self._soon(self._send_packs(look_at_assets=True))

    async def _send_packs(self, look_at_assets: bool = False) -> None:
        if look_at_assets:
            await self.mapserver.refresh_assets()   # a download may have brought the fonts and symbols
        packs = self._all_packs()
        self._server_packs_sent = [pack for pack in packs if pack.get("via") == "server"]
        await self._send({"t": "packs", "packs": packs})

    def _all_packs(self) -> list[dict]:
        """The PACK list the page draws from: the packs in the folder and, while the user's own server is
        reachable, its maps where they are sharper than this PC's ("Maps from your server")."""
        local = self._packs()
        return local + self.mapserver.virtual_packs(local)

    def _free_bytes(self) -> int | None:
        """Free space of the disk the packs folder is on: its nearest folder that exists."""
        folder = self.packs_dir
        while not folder.exists() and folder.parent != folder:
            folder = folder.parent
        try:
            free = self.free_space(folder)
        except OSError:
            return None
        return int(free) if isinstance(free, (int, float)) and free >= 0 else None

    @staticmethod
    def _needs_words(size: int, free: int) -> str:
        return f"Needs {windows_size(size + mapcatalog.SPARE_BYTES)} free; only {windows_size(free)} is free"

    def _map_rows(self, packs: list[dict], free: int | None) -> list[dict]:
        """MAPROW of the contract, one per entry offered."""
        by_file = {pack["file"]: pack for pack in packs}
        # What each look draws: the deepest street map, satellite map (Satellite), terrain map (Terrain) and
        # seabed map (Seabed, and Terrain beneath its land); and the tectonic plates' file (the overlay).
        drawn = {"basemap": street_pack(packs), "satellite": satellite_pack(packs), "terrain": terrain_pack(packs),
                 "seabed": seabed_pack(packs), "plates": plates_pack(packs)}
        job = self.map_jobs.job if self.map_jobs.running else None
        rows = []
        for entry in mapcatalog.ready():
            name = mapcatalog.file_name(entry["id"])
            pack = by_file.get(name)
            installed = pack is not None and pack["catalog"] == entry["id"]
            # A resumable download paused (now, or before a restart): offered for Resume.
            paused = None if installed else self.map_jobs.paused(entry)
            if job is not None and job.id == entry["id"]:
                state = "downloading"
            elif name in self._removing:
                state = "removing"
            elif installed:
                state = "installed"
            elif paused is not None:
                state = "paused"
            else:
                state = "available"
            blocked = None
            if state in ("available", "paused"):
                room = mapcatalog.room_needed(entry) - (paused["done"] if paused else 0)
                if self.source_choice not in ("live", "fake"):
                    blocked = SAID_NO_DOWNLOADS
                elif job is not None:
                    blocked = SAID_ANOTHER_MAP
                elif pack is not None:
                    blocked = f"Another file called {name} is in the packs folder"
                elif "street" in entry["needs"] and drawn["basemap"] is None:
                    blocked = SAID_NEEDS_STREET
                elif free is not None and free < room + mapcatalog.SPARE_BYTES:
                    blocked = self._needs_words(room, free)
            rows.append({
                "id": entry["id"], "group": entry["group"], "name": entry["name"], "about": entry["about"],
                "sharp_to": entry["sharp_to"], "sharp_words": entry["sharp_words"], "bytes": entry["bytes"],
                "licence": entry["licence"], "credit": entry["credit"], "publisher": entry["publisher"],
                "adds": list(entry["adds"]), "needs": list(entry["needs"]), "state": state,
                "recommended": entry["recommended"] is True,
                "in_use": (installed and drawn.get(entry["kind"]) is not None
                           and drawn[entry["kind"]]["file"] == name and state == "installed"),
                "blocked": blocked, "installed_bytes": pack["bytes"] if installed else None,
                # Pause and Resume: only a map downloaded in ranges (the seabed, the satellite). What a paused one
                # holds so far.
                "resumable": mapcatalog.can_resume(entry),
                "paused_bytes": paused["done"] if paused else None,
                "paused_total": paused["total"] if paused else None,
            })
        return rows

    def _maps_answer(self) -> dict:
        packs = self._packs()
        free = self._free_bytes()
        job = self.map_jobs.job
        return {"maps": self._map_rows(packs, free),
                "others": [pack for pack in packs if pack["catalog"] is None],
                "job": job.answer() if job is not None else None,
                "used": sum(pack["bytes"] for pack in packs), "free": free,
                "spare": mapcatalog.SPARE_BYTES, "folder": folder_words()}

    async def _get_maps(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply(await asyncio.to_thread(self._maps_answer))

    async def _start_map(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        entry = mapcatalog.entry(body.get("id"))
        if entry is None or len(body) != 1:
            return self._reply({"error": "unknown map"}, 400)
        refused = self._map_start_refused(entry)
        if refused:
            return refused
        free = await asyncio.to_thread(self._free_bytes)
        # Asked again after the wait: another press may have started a download meanwhile.
        refused = self._map_start_refused(entry)
        if refused:
            return refused
        room = mapcatalog.room_needed(entry)
        if free is not None and free < room + mapcatalog.SPARE_BYTES:
            return self._reply({"error": self._needs_words(room, free)}, 507)
        job = self.map_jobs.start(entry)
        log.info("map download started: %s", entry["id"])
        return self._reply({"job": job.answer()}, 202)

    def _map_start_refused(self, entry: dict, resume: bool = False) -> web.Response | None:
        """Why this map cannot start downloading now, or None. No await in
        here, so that nothing can start between these checks and the start."""
        if self.source_choice not in ("live", "fake"):
            return self._reply({"error": SAID_NO_DOWNLOADS}, 409)
        if self.map_jobs.running:
            return self._reply({"error": SAID_ANOTHER_MAP}, 409)
        name = mapcatalog.file_name(entry["id"])
        if name in self._removing_now:
            return self._reply({"error": SAID_BEING_REMOVED}, 409)
        if name in self._removing:
            return self._reply({"error": f"{SAID_LATER[:-1]}: download it again after that."}, 409)
        if (self.packs_dir / name).exists():
            return self._reply({"error": "Already installed"}, 409)
        if "street" in entry["needs"] and street_pack(self._packs()) is None:
            return self._reply({"error": SAID_NEEDS_STREET}, 409)
        if not resume and self.map_jobs.paused(entry) is not None:
            return self._reply({"error": SAID_PAUSED}, 409)
        return None

    async def _get_map_job(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        job = self.map_jobs.job
        return self._reply({"job": job.answer() if job is not None else None})

    async def _cancel_map(self, request: web.Request) -> web.Response:
        """{}: the running download; {"id"}: that map's download, running or paused (a paused one is thrown
        away: its download and its note)."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        if body:
            entry = mapcatalog.entry(body.get("id"))
            if entry is None or len(body) != 1:
                return self._reply({"error": "unknown map"}, 400)
            running = self.map_jobs.job if self.map_jobs.running else None
            if running is None or running.id != entry["id"]:
                if not await self.map_jobs.discard(entry):
                    return self._reply({"error": "Nothing is downloading or paused for this map"}, 409)
                log.info("paused map download thrown away: %s", entry["id"])
                self._soon(self._send_packs())
                job = self.map_jobs.job
                return self._reply({"job": job.answer() if job is not None and job.id == entry["id"] else None,
                                    "said": mapjob.CANCELLED_LINE})
        job = await self.map_jobs.cancel()
        if job is None:
            return self._reply({"error": "No map is downloading"}, 409)
        log.info("map download cancelled: %s", job.id)
        return self._reply({"job": job.answer()})

    async def _pause_map(self, request: web.Request) -> web.Response:
        """Pause the running download of a map that can resume (the seabed): it is kept for Resume."""
        refused = self._page_only(request)
        if refused:
            return refused
        _body, refused = await self._page_body(request)
        if refused:
            return refused
        if not self.map_jobs.running:
            return self._reply({"error": "No map is downloading"}, 409)
        job = await self.map_jobs.pause()
        if job is None:
            return self._reply({"error": SAID_CANNOT_PAUSE}, 409)
        log.info("map download paused: %s", job.id)
        return self._reply({"job": job.answer()})

    async def _resume_map(self, request: web.Request) -> web.Response:
        """{"id"}: carry on that map's paused download, from where it stopped."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        entry = mapcatalog.entry(body.get("id"))
        if entry is None or len(body) != 1:
            return self._reply({"error": "unknown map"}, 400)
        paused = await asyncio.to_thread(self.map_jobs.paused, entry)
        if paused is None:
            return self._reply({"error": SAID_NOTHING_PAUSED}, 409)
        refused = self._map_start_refused(entry, resume=True)
        if refused:
            return refused
        free = await asyncio.to_thread(self._free_bytes)
        refused = self._map_start_refused(entry, resume=True)
        if refused:
            return refused
        room = mapcatalog.room_needed(entry) - paused["done"]
        if free is not None and free < room + mapcatalog.SPARE_BYTES:
            return self._reply({"error": self._needs_words(room, free)}, 507)
        job = self.map_jobs.start(entry, resume=True)
        log.info("map download resumed: %s", entry["id"])
        return self._reply({"job": job.answer()}, 202)

    async def _delete_map(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        entry = mapcatalog.entry(request.match_info["id"])
        if entry is None:
            return self._reply({"error": "unknown map"}, 400)
        name = mapcatalog.file_name(entry["id"])
        job = self.map_jobs.job
        if job is not None and job.state == "running" and job.id == entry["id"]:
            return self._reply({"error": "This map is downloading: cancel it first."}, 409)
        if name in self._removing_now:
            return self._reply({"error": SAID_BEING_REMOVED}, 409)
        if name in self._removing:
            return self._reply({"error": SAID_LATER}, 409)
        path = self.packs_dir / name
        if is_reparse(self.packs_dir) or is_reparse(path):
            return self._reply({"error": SAID_THROUGH_LINK}, 409)
        if not path.is_file():
            return self._reply({"error": "Not installed"}, 409)
        size = path.stat().st_size
        # The page stops drawing it first, then the file goes.
        self._removing.add(name)
        self._removing_now.add(name)
        try:
            await self._send_packs()
            await asyncio.sleep(self.remove_wait)
            files = [path, path.with_suffix(".json")]
            left = await self._delete_files(files)
        except BaseException:
            # Say, the engine closing meanwhile: the map stays, and is listed again.
            self._removing.discard(name)
            self._soon(self._send_packs())
            raise
        finally:
            self._removing_now.discard(name)
        if left:
            self._write_later(self._read_later() + [one.name for one in left])
        if path in left:
            log.warning("%s is held by Windows: removed at the next start", name)
            said, later = SAID_LATER, True
        else:
            self._removing.discard(name)
            said, later = f"Removed. {windows_size(size)} freed.", False
            log.info("map removed: %s", entry["id"])
        answer = await asyncio.to_thread(self._maps_answer)
        return self._reply({"maps": answer["maps"], "later": later, "said": said})

    async def _delete_files(self, files: list[Path]) -> list[Path]:
        """Deletes the regular files given (a missing one counts as gone), trying
        for up to 2 s while Windows holds one. Answers those still there."""
        deadline = time.monotonic() + REMOVE_TRIES_SECONDS
        left = list(files)
        while True:
            still = []
            for path in left:
                try:
                    if is_reparse(path):
                        continue                     # never deleted through; and not ours
                    path.unlink(missing_ok=True)
                except OSError:
                    still.append(path)
            left = still
            if not left or time.monotonic() >= deadline:
                return left
            await asyncio.sleep(0.25)

    # ------------------------------------------------------- day and night

    async def _get_lights(self, request: web.Request) -> web.Response:
        """The city lights of Day and night (docs/ARCHITECTURE.md, "Day and night"): the
        larger towns of the place lists on this PC, thinned, as [longitude, latitude, people];
        none without the place lists. Worked out once, in a thread, then kept in memory."""
        if request.query:
            raise web.HTTPNotFound()
        async with self._lights_lock:
            if self._lights is None:
                try:
                    self._lights = await asyncio.to_thread(lights_answer, self.places, self.source_choice)
                except sqlite3.Error as error:
                    log.warning("lights: the place lists could not be read (%s); no city lights", error)
                    self._lights = {"lists": "none", "lights": []}
                log.info("lights: %d city lights from the %s place lists", len(self._lights["lights"]),
                         self._lights["lists"])
        reply = self._reply(self._lights)
        reply.headers["Cache-Control"] = "no-cache"
        return reply

    # ----------------------------------------------------------- countries

    async def _get_countries(self, request: web.Request) -> web.Response:
        """The country outlines (docs/ARCHITECTURE.md, "Countries"): Natural Earth's countries from
        the place lists on this PC, else the app's own copy, trimmed. Read once, in
        a thread, and kept: the page asks only while its Countries switch is on."""
        if request.query:
            raise web.HTTPNotFound()
        await self._load_countries()
        reply = web.Response(text=self._countries, content_type="application/json")
        reply.headers["Cache-Control"] = "no-cache"
        return reply

    async def _load_countries(self) -> CountryShapes:
        """The country outlines, read once (in a thread) and kept: as the JSON sent, and ready for the cards."""
        async with self._countries_lock:
            if self._countries is None or self._country_shapes is None:
                answer = await asyncio.to_thread(countries_answer, self.places, self.home, self.source_choice)
                log.info("countries: %d country outlines (%s)", len(answer["countries"]), answer["lists"])
                # (Through the same guard as every answer, once: about 1.5 MB, the same each time.)
                self._countries = await asyncio.to_thread(self._text, answer)
                self._country_shapes = await asyncio.to_thread(CountryShapes, answer["countries"])
                self._country_lists = answer["lists"]
            return self._country_shapes

    async def _get_country(self, request: web.Request) -> web.Response:
        """GET /api/country/<key> (docs/ARCHITECTURE.md, "Countries", "The card"): one country's card. 404
        for a key that is not one, or for a country the outlines do not hold. Served whether the Countries switch
        is on or off: the window's place bar opens a country's card with the outlines off (stage R1).
        Its description and facts are what is kept on this PC; the first time (or after 30 days) the engine asks
        Wikipedia in the background, and the card says so until the next ask."""
        key = request.match_info["key"]
        if request.query or not COUNTRY_KEY.match(key):
            raise web.HTTPNotFound()
        shapes = await self._load_countries()
        country = shapes.get(key)
        if country is None:
            raise web.HTTPNotFound()
        about = self.country_facts.about(key, country["name"])
        owners = {source.id: source for source in self.sources}

        def hidden(object_id: str) -> bool:
            source = owners.get(self.world.owner(object_id))
            return source is not None and source.hidden(object_id)

        flags = self.dist / "flags"
        # On the engine's own thread: the card reads the world and the news as they are (a few ms for 20,000).
        answer = country_card(country, about, self.world.items, hidden, dict(self.layers), self.news, shapes,
                              flags if flags.is_dir() else None, self._country_lists)
        return self._reply(answer)

    async def _open_country_page(self, which: str) -> web.Response:
        """A country card's links: its Wikipedia article (the address the engine kept, built again from its
        title: https://en.wikipedia.org/wiki/...) or the page of its licence, CC BY-SA 4.0. Whether the Countries
        switch is on or off: the place bar opens a country's card with the outlines off (stage R1)."""
        kind, _, key = which.partition(":")
        address = None
        if kind == "wikipedia" and COUNTRY_KEY.match(key):
            address = self.country_facts.page_of(key)
        elif kind == "licence" and not key:
            address = COUNTRY_LICENCE_LINK
        if address is None:
            return web.json_response({"error": "there is no page to open for this country"}, status=404)
        if not self.countries_open:
            self.countries_opened.append(address)     # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for the country page %s", which)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    # -------------------------------------------------------------- search

    async def _get_search(self, request: web.Request) -> web.Response:
        """Find a ship or a plane held now (docs/ARCHITECTURE.md, "Search")."""
        query = request.query
        q = query.get("q")
        limit, remote = LIMIT_DEFAULT, False
        problem = q is None or len(q) > Q_MAX
        if "limit" in query:
            raw = query["limit"]
            problem = problem or not (raw.isascii() and raw.isdigit() and 1 <= int(raw) <= LIMIT_MAX)
            limit = int(raw) if not problem else limit
        if "remote" in query:
            problem = problem or query["remote"] not in ("0", "1")
            remote = query.get("remote") == "1"
        if problem:
            return web.json_response(
                {"error": f"wanted: q=<text of at most {Q_MAX} characters>, and optionally "
                          f"limit=1 to {LIMIT_MAX} and remote=1"}, status=400)
        return self._reply(await self.search.answer(q, limit, remote))

    # ---------------------------------------------------------------- news

    async def _get_news(self, request: web.Request) -> web.Response:
        """The news list (docs/ARCHITECTURE.md, "News"): newest first, with
        the optional filters bbox, tag, map, limit and group (group=trucking:
        the US trucking part, with the diesel price). As if there were
        nothing while the layer is off."""
        query = request.query
        bbox = tag = group = None
        map_only, limit = False, NEWS_LIMIT
        try:
            if "bbox" in query:
                bbox = [float(value) for value in query["bbox"].split(",")]
                if (len(bbox) != 4 or not all(map(math.isfinite, bbox)) or bbox[1] > bbox[3]
                        or abs(bbox[1]) > 90 or abs(bbox[3]) > 90):
                    raise ValueError
            if "tag" in query:
                tag = query["tag"]
                if tag not in NEWS_TAGS:
                    raise ValueError
            if "map" in query:
                if query["map"] != "1":
                    raise ValueError
                map_only = True
            if "limit" in query:
                if not query["limit"].isascii() or not query["limit"].isdigit():
                    raise ValueError
                limit = int(query["limit"])
                if not 1 <= limit <= NEWS_LIMIT:
                    raise ValueError
            if "group" in query:
                group = query["group"]
                if group not in NEWS_GROUPS:
                    raise ValueError
        except ValueError:
            return web.json_response(
                {"error": "wanted, all optional: bbox=west,south,east,north as numbers, "
                          f"tag=one of {', '.join(NEWS_TAGS)}, map=1, limit=1 to {NEWS_LIMIT}, "
                          f"group={' or '.join(NEWS_GROUPS)}"},
                status=400)
        if group is None:
            return self._reply(self.news.listing(bbox, tag, map_only, limit))
        return self._reply(self.news.listing(bbox, tag, map_only, limit, group=group))

    async def _get_news_item(self, request: web.Request) -> web.Response:
        """Everything the News tab shows of one item, and whether it may get a TL;DR
        (`tldr`: "held", "page" or null). 404 while the layer is off."""
        item = self.news.get(request.match_info["id"])
        if item is None:
            raise web.HTTPNotFound()
        item["tldr"] = self.tldr.offer(self.news.item(request.match_info["id"]))
        return self._reply(item)

    # ---------------------------------------------------- busiest places (news/busiest.py)

    async def _load_busiest(self) -> Busiest:
        """The counting of the busiest places: made once the country outlines are read (in a thread), with the
        built-in place list, and kept."""
        shapes = await self._load_countries()
        async with self._busiest_lock:
            if self._busiest is None or self._busiest.shapes is not shapes:
                self._busiest = await asyncio.to_thread(Busiest, shapes, builtin_places())
            return self._busiest

    def _topics_off(self) -> tuple[str, ...]:
        """The News topics the user unticked (the setting `news_topics_off`): the list's own rule."""
        return tuple(self.settings.values.get("news_topics_off") or ())

    async def _busy_ready(self) -> Busiest:
        """The counting, with every story that counts worked out: the new ones in a thread (the first time
        up to 3,000 of them, about a second), then the rest is a few milliseconds on the engine's own loop."""
        busy = await self._load_busiest()
        pending = self.news.busy_pending(busy, self._topics_off())
        if pending or not busy.ready:
            await asyncio.to_thread(busy.prepare, pending)
        return busy

    async def _get_news_busiest(self, request: web.Request) -> web.Response:
        """The News tab's "Busiest places" (docs/ARCHITECTURE.md, "Busiest places in the news"): the places
        with the most stories held of the last 24 hours. Nobody is asked: only the news held is counted. As if
        there were nothing while the layer is off."""
        if request.query:
            return web.json_response({"error": "wanted: nothing after the address"}, status=400)
        if not self.layers["news"]:
            return self._reply(busiest_off(self._country_lists))
        busy = await self._busy_ready()
        return self._reply(self.news.busiest(busy, self._topics_off(), self._country_lists))

    async def _get_news_busy_place(self, request: web.Request) -> web.Response:
        """One busiest place's stories of the last 24 hours, in the shape of "News for an area". 404 for a key
        that is no place, 409 while the News layer is off."""
        key = request.match_info["key"]
        if request.query:
            return web.json_response({"error": "wanted: nothing after the address"}, status=400)
        if not BUSIEST_KEY.match(key):
            raise web.HTTPNotFound()
        if not self.layers["news"]:
            return web.json_response({"error": "the News layer is off"}, status=409)
        busy = await self._busy_ready()
        answer = self.news.busy_place(busy, key, self._topics_off(), self._country_lists)
        if answer is None:
            raise web.HTTPNotFound()
        return self._reply(answer)

    # ---------------------------------------------------- World today (news/worldtoday.py)

    async def _load_world_places(self) -> WorldPlaces:
        """The matching of World today's places: the busiest places' own (the same outlines and built-in
        list) and the place lists on this PC, made once and kept."""
        busy = await self._load_busiest()
        if self._world_places is None or self._world_places.busy is not busy or self._world_places.places is not self.places:
            self._world_places = WorldPlaces(busy, self.places)
        return self._world_places

    async def _get_news_world(self, request: web.Request) -> web.Response:
        """The News tab's World today (docs/ARCHITECTURE.md, "World today from Wikipedia"): the days held of
        Wikipedia's Current events, each event with the places it names. Nobody is asked here: the source is
        run by the news store. As if there were nothing while the layer is off."""
        if request.query:
            return web.json_response({"error": "wanted: nothing after the address"}, status=400)
        source = self.news.world_source()
        if not self.layers["news"]:
            return self._reply(world_off(source is not None and self.news.enabled(source), time.time(),
                                         self._country_lists))
        places = await self._load_world_places()
        pending = places.pending(self.news.world_events())
        if pending:
            await asyncio.to_thread(places.prepare, pending)
        return self._reply(self.news.world_today(places, self._country_lists))

    async def _open_world_page(self, which: str) -> web.Response:
        """World today's links: a day's page, an article an event links (or a topic above it), the portal or
        the licence. The address is built by the engine (store.world_address), only on en.wikipedia.org or the
        licence's own page, and only while the layer is on."""
        address = self.news.world_address(which) if self.layers["news"] else None
        if address is None:
            return web.json_response({"error": "there is no World today page to open for this"}, status=404)
        if not self.world_open:
            self.world_opened.append(address)         # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for World today")
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    # ---------------------------------------------------- TL;DR (news/tldr)

    def _tldr_reply(self, data, status: int = 200) -> web.Response:
        """Every TL;DR answer, error or not: never kept in a browser's cache."""
        reply = self._reply(data, status)
        reply.headers["Cache-Control"] = "no-store"
        return reply

    def _tldr_call(self, request: web.Request, work) -> web.Response:
        """Runs start or state for the item named in the address. An error is logged by its type
        only: a message could hold words of a page."""
        item_id = request.match_info["id"]
        if not NEWS_ID.match(item_id):
            return self._tldr_reply({"error": "not a news item id"}, 400)
        try:
            return self._tldr_reply(work(item_id))
        except TldrGone:
            return self._tldr_reply({"error": "this news item is not held"}, 404)
        except TldrNotOffered as refused:
            return self._tldr_reply({"error": "this news item gets no TL;DR", "reason": refused.code}, 409)
        except Exception as error:
            log.warning("TL;DR route failed: %s", type(error).__name__)
            return self._tldr_reply({"error": "The TL;DR could not be made."}, 500)

    async def _post_news_tldr(self, request: web.Request) -> web.Response:
        """Start the TL;DR of an item (its view was opened), or join the one being made."""
        return self._tldr_call(request, self.tldr.start)

    async def _get_news_tldr(self, request: web.Request) -> web.Response:
        """Where the TL;DR of an item stands (the window asks every 0.7 seconds while it is made)."""
        return self._tldr_call(request, self.tldr.state)

    async def _cancel_news_tldr(self, request: web.Request) -> web.Response:
        """The item's view closed: its TL;DR stops being made."""
        item_id = request.match_info["id"]
        if not NEWS_ID.match(item_id):
            return self._tldr_reply({"error": "not a news item id"}, 400)
        try:
            self.tldr.cancel(item_id)
        except Exception as error:
            log.warning("TL;DR cancel failed: %s", type(error).__name__)
        return web.Response(status=204, headers={"Cache-Control": "no-store"})

    async def _get_tldr_models(self, request: web.Request) -> web.Response:
        """Settings, News: is a local AI running, its models, and the publishers whose notices may
        get a TL;DR. The local Ollama is asked only here (when that tab is shown) and by a TL;DR."""
        try:
            return self._tldr_reply(await self.tldr.models_answer())
        except Exception as error:
            log.warning("TL;DR models failed: %s", type(error).__name__)
            return self._tldr_reply({"error": "The TL;DR could not be made."}, 500)

    async def _post_test_tldr(self, request: web.Request) -> web.Response:
        """--source fake only: the address of a test's own fake Ollama (loopback, http, with a
        port), or null for none; "forget": every TL;DR and the kept model list out of memory.
        Without this the made-up engine has no Ollama at all: it never asks OLLAMA_HOST or the
        usual address."""
        wanted = 'wanted: {"ollama": "http://127.0.0.1:<port>" | null, "forget": true} (either or both)'
        try:
            body = await self._json_object(request)
        except web.HTTPException as refused:
            return self._tldr_reply({"error": wanted}, refused.status)
        if not body or not set(body) <= {"ollama", "forget"} or ("forget" in body and body["forget"] is not True):
            return self._tldr_reply({"error": wanted}, 400)
        if "ollama" in body:
            address, base = body["ollama"], None
            if address is not None:
                if isinstance(address, str) and address.startswith("http://"):
                    base = loopback_base(address)
                try:
                    has_port = base is not None and urlsplit(address).port is not None
                except ValueError:
                    has_port = False
                if not has_port:
                    return self._tldr_reply({"error": wanted}, 400)
            self.tldr.set_test_ollama(base)
        if body.get("forget"):
            self.tldr.forget()
        return self._tldr_reply({"ollama": self.tldr.ollama.test_address if self.tldr.ollama else None})

    # ---------------------------------------------------- World briefing (engine/briefing)

    def _briefing_reply(self, data, status: int = 200) -> web.Response:
        """Every answer of the World briefing's routes: never kept in a browser's cache."""
        reply = self._reply(data, status)
        reply.headers["Cache-Control"] = "no-store"
        return reply

    def _briefing_refused(self, request: web.Request) -> web.Response | None:
        refused = self._page_only(request)
        if refused is not None:
            refused.headers["Cache-Control"] = "no-store"
        return refused

    async def _briefing_held(self, now: float, *, world: bool = True, press: bool = True) -> BriefingHeld:
        """What the layers that are on hold now, for the briefing's facts. Nothing is switched on and nobody
        is asked: each store gives what it holds (World today's places are worked out in a thread, as for
        GET /api/news/world). A favourite hidden at its owner's request is left out here already.

        The press stories that may go under its themes (part 2): only while News is on, only of the sources
        switched on, of the last 24 hours and with a topic that is ticked (the busiest places' own rule), with
        an address the engine may open. Each with the places it is about (the busiest places' own matching).
        Memory only: their headlines are never given to the model and never written.

        An area summary asks for neither World today (`world`) nor the press entries (`press`): it counts its own."""
        on = {layer: bool(self.layers.get(layer)) for layer in BRIEFING_LAYERS}
        with_world, with_press = world, press
        news, world, usgs_in_news, press, where = [], None, False, [], None
        busy = None
        try:
            busy = await self._busy_ready() if on["news"] else await self._load_busiest()
            where = BusyWhere(busy)
        except Exception as error:
            log.warning("World briefing: the places could not be worked out: %s", type(error).__name__)
            busy = None
        if on["news"]:
            news = self.news.brief_items()
            off = self._topics_off()
            stories = [item for item in news if item.kind == "press" and item.title
                       and busy_counted(item, now, off)][:BRIEFING_PRESS_MOST] if with_press else []
            for item in stories:
                if self.news.link_of(item.id) is None:
                    continue
                try:
                    keys = tuple(key for key, _how in busy.where(busy_snapshot(item))) if busy is not None else ()
                except Exception:
                    keys = ()
                press.append({"news_id": item.id, "source_id": item.source_id,
                              "publisher": briefing_piece(item.source, 80), "title": item.title,
                              "published": item.published, "tags": tuple(item.tags or ()), "keys": keys,
                              "link": item.link})
            if with_world:
                places = await self._load_world_places()
                pending = places.pending(self.news.world_events())
                if pending:
                    await asyncio.to_thread(places.prepare, pending)
                world = self.news.world_brief(places, days=1)
            usgs = self.news.source_of("usgs")
            usgs_in_news = usgs is not None and self.news.enabled(usgs)
        hazards, outbreaks, outbreak_sources = [], [], {}
        if on["hazards"]:
            listing = self.hazards.listing()
            hazards, outbreaks = listing.get("hazards") or [], listing.get("outbreaks") or []
            outbreak_sources = {source.id: source.label for source in self.hazards.sources
                                if getattr(source, "notices", None) is not None and self.hazards.enabled(source)
                                and source.answered is not None}
        favourites = [row for row in (await self.favourites.answer())["items"]
                      if row["state"] != "hidden" and not self.favourites.hidden_now(row["id"])]
        return BriefingHeld(
            now=now, off=tuple(layer for layer in BRIEFING_LAYERS if not on[layer]), news=news,
            figures=self.markets.figures() if on["markets"] else [], hazards=hazards, outbreaks=outbreaks,
            outbreak_sources=outbreak_sources, advisories=self.advisories.listing() if on["advisories"] else None,
            world=world, favourites=favourites, usgs_in_news=usgs_in_news, made_up=self.source_choice == "fake",
            press=press, where=where)

    def _briefing_press_ok(self, source_id, link) -> bool:
        """A press story's headline may still be shown: News is on, and its publisher is still a source switched
        on, with the address still allowed."""
        return bool(self.layers.get("news")) and self.news.press_link(source_id, link) is not None

    def _briefing_favourite_shown(self, object_id: str) -> bool:
        """A favourite of a stored briefing may still be named: still a favourite, and not hidden now."""
        return object_id in self.favourites.starred() and not self.favourites.hidden_now(object_id)

    async def _post_briefing_make(self, request: web.Request) -> web.Response:
        """Make today's World briefing: 202 with its job; it runs by itself (GET the same address for it)."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            refused.headers["Cache-Control"] = "no-store"
            return refused
        if body != {}:
            return self._briefing_reply({"error": "wanted: {}"}, 400)
        if not self.briefing.enabled:
            return self._briefing_reply({"error": "Nothing is gathered with --source none."}, 409)
        try:
            job = self.briefing.start()
        except BriefingBusy as busy:
            if busy.other:
                return self._briefing_reply({"error": area_summaries.BRIEFING_REFUSED}, 409)
            return self._briefing_reply({"error": "A briefing is being made already. Please wait for it to finish."},
                                        409)
        except Exception as error:
            log.warning("World briefing route failed: %s", type(error).__name__)
            return self._briefing_reply({"error": "The briefing could not be made."}, 500)
        log.info("World briefing started")
        return self._briefing_reply({"job": job.answer(time.monotonic())}, 202)

    async def _get_briefing_make(self, request: web.Request) -> web.Response:
        """Where the briefing being made (or the last one made) stands: {"job": JOB | null}."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        if request.query:
            return self._briefing_reply({"error": "wanted: nothing after the address"}, 400)
        return self._briefing_reply({"job": self.briefing.job_answer()})

    async def _get_briefing(self, request: web.Request) -> web.Response:
        """Today's World briefing (the PC's own day): {"briefing": BRIEFING | null}."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        if request.query:
            return self._briefing_reply({"error": "wanted: nothing after the address"}, 400)
        try:
            return self._briefing_reply({"briefing": await self.briefing.today()})
        except Exception as error:
            log.warning("World briefing route failed: %s", type(error).__name__)
            return self._briefing_reply({"error": "The briefing could not be read."}, 500)

    async def _post_briefing_stop(self, request: web.Request) -> web.Response:
        """Stop the briefing being made: its request to the local AI ends and nothing of it is kept."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            refused.headers["Cache-Control"] = "no-store"
            return refused
        if body != {}:
            return self._briefing_reply({"error": "wanted: {}"}, 400)
        outcome = await self.briefing.cancel()
        if outcome == "none":
            return self._briefing_reply({"error": "No briefing is being made."}, 409)
        if outcome == "saving":
            return self._briefing_reply(
                {"error": "The briefing is being saved now, so it can no longer be stopped."}, 409)
        log.info("World briefing stopped")
        return self._briefing_reply({"job": self.briefing.job_answer()})

    async def _get_briefing_days(self, request: web.Request) -> web.Response:
        """The briefings kept on this PC, newest first, in short: {"days": [...]}."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        if request.query:
            return self._briefing_reply({"error": "wanted: nothing after the address"}, 400)
        try:
            return self._briefing_reply({"days": await self.briefing.days()})
        except Exception as error:
            log.warning("World briefing route failed: %s", type(error).__name__)
            return self._briefing_reply({"error": "The past briefings could not be read."}, 500)

    def _briefing_kept_day(self, text) -> tuple[str | None, int]:
        """(an ISO day of the KEEP_DAYS kept, else None; 400 for no day at all, 404 for a day not kept)."""
        if not isinstance(text, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            return None, 400
        try:
            day = datetime_date.fromisoformat(text)
        except ValueError:
            return None, 400
        today = datetime_date.fromisoformat(briefing_day(time.time()))
        if not today - timedelta(days=BRIEFING_KEEP_DAYS - 1) <= day <= today:
            return None, 404
        return day.isoformat(), 200

    async def _get_briefing_day(self, request: web.Request) -> web.Response:
        """One kept day's briefing, read only, as its file holds it (never a headline): {"briefing": BRIEFING}.
        The day is checked strictly; it never makes a path of anything else."""
        refused = self._briefing_refused(request)
        if refused:
            return refused
        if request.query:
            return self._briefing_reply({"error": "wanted: nothing after the address"}, 400)
        day, status = self._briefing_kept_day(request.match_info.get("day"))
        if status == 400:
            return self._briefing_reply({"error": "wanted: a day as YYYY-MM-DD"}, 400)
        gone = {"error": "There is no briefing for that day."}
        if day is None:
            return self._briefing_reply(gone, 404)
        try:
            found = await self.briefing.day(day)
        except Exception as error:
            log.warning("World briefing route failed: %s", type(error).__name__)
            return self._briefing_reply({"error": "The briefing could not be read."}, 500)
        return self._briefing_reply({"briefing": found} if found is not None else gone, 200 if found else 404)

    async def _open_briefing_link(self, which: str) -> web.Response:
        """A World briefing's press story ("<day>/press:<n>") or credited Wikipedia page ("<day>/wiki:<n>"): the
        address its day holds, checked again here (a story: its publisher still switched on and the address on
        one of its hosts; a page: https on en.wikipedia.org only). --source fake only notes it."""
        found = re.fullmatch(r"(\d{4}-\d{2}-\d{2})/(press|wiki):(\d{1,2})", which)
        day, _status = self._briefing_kept_day(found.group(1)) if found else (None, 400)
        address = None
        if day is not None and found.group(2) == "press":
            story = await self.briefing.press_link(day, int(found.group(3)))
            address = self.news.press_link(*story) if story else None
        elif day is not None:
            page = await self.briefing.wiki_page(day, int(found.group(3)))
            address = page if isinstance(page, str) and _wikipedia_page(page) else None
        if address is None:
            words = "this story has no page to open" if found and found.group(2) == "press" \
                else "there is no page to open for this"
            return web.json_response({"error": words}, status=404)
        if not self.briefing_open:
            self.briefing_opened.append(address)      # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for a World briefing")
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _open_news_page(self, news_id: str) -> web.Response:
        """The page of a news item (a press article, an alert's own page):
        only the address the news store holds for that id, https, on a host
        its source declares, and passed by links.py once more (link_of)."""
        address = self.news.link_of(news_id) if NEWS_ID.match(news_id) else None
        if address is None:
            return web.json_response({"error": "this news item has no page to open"}, status=404)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for news item %s", news_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _post_news_read(self, request: web.Request) -> web.Response:
        """Marks items read (their item view was opened and closed): their
        circles stop pulsing (docs/ARCHITECTURE.md, "News on the map")."""
        body = await self._json_object(request)
        ids = body.get("ids")
        if (set(body) != {"ids"} or not isinstance(ids, list) or not 1 <= len(ids) <= NEWS_READ_MOST
                or not all(isinstance(one, str) and NEWS_ID.match(one) for one in ids)
                or len(set(ids)) != len(ids)):
            return self._reply({"error": f'wanted: {{"ids": [1 to {NEWS_READ_MOST} different news ids]}}'}, 400)
        return self._reply({"read": self.news.mark_read(ids)})

    async def _post_news_area(self, request: web.Request) -> web.Response:
        """The "Look for news in this area" button (docs/ARCHITECTURE.md, "News
        for an area"): the names of what lies in the box, from the place lists
        on this PC (made in a thread), matched against the news held. Nobody
        is asked: 409 while the News layer is off."""
        body = await self._json_object(request)
        bbox = body.get("bbox")
        problem = "wanted: {\"bbox\": [west, south, east, north]}" if set(body) != {"bbox"} else bbox_problem(bbox)
        if problem is not None:
            return web.json_response({"error": problem}, status=400)
        if not self.layers["news"]:
            return web.json_response({"error": "the News layer is off"}, status=409)
        bbox = [float(value) for value in bbox]
        try:
            keywords = await asyncio.to_thread(area_keywords, bbox, self.places)
            lists = "none" if self.places is None else self.places.lists
        except sqlite3.Error as error:
            log.warning("news for an area: the place lists could not be read (%s); built-in list only", error)
            keywords = await asyncio.to_thread(area_keywords, bbox, None)
            lists = "none"
        return self._reply(self.news.area(bbox, keywords, lists))

    # ---------------------------------------------------- Watched areas (engine/news/watched.py)

    def _areas_reply(self, data, status: int = 200) -> web.Response:
        """Every answer of the watched areas' routes: never kept in a browser's cache."""
        reply = self._reply(data, status)
        reply.headers["Cache-Control"] = "no-store"
        return reply

    def _areas_refused(self, request: web.Request) -> web.Response | None:
        """The page's own routes only; and nothing may follow the address."""
        refused = self._page_only(request)
        if refused is None and request.query:
            refused = self._reply({"error": watched_areas.NOTHING_AFTER}, 400)
        if refused is not None:
            refused.headers["Cache-Control"] = "no-store"
        return refused

    async def _areas_body(self, request: web.Request, keys: set[str], wanted: str):
        """The JSON object of a write with exactly these keys, or the refusal."""
        body, refused = await self._page_body(request)
        if refused is not None:
            refused.headers["Cache-Control"] = "no-store"
            return None, refused
        if set(body) != keys:
            return None, self._areas_reply({"error": wanted}, 400)
        return body, None

    def _area_id(self, request: web.Request) -> str | None:
        area_id = request.match_info["id"]
        return area_id if AREA_ID.match(area_id) and self.areas.get(area_id) is not None else None

    async def _areas_list(self, status: int = 200, **more) -> web.Response:
        return self._areas_reply({**self.watch.listing(), **more}, status)

    async def _get_areas(self, request: web.Request) -> web.Response:
        """The watched areas, each with how many items of the news held lie in it and how many are new."""
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        await self.areas.again()                # areas.json could not be read at start: tried again now
        await self.watch.fresh()
        return await self._areas_list()

    async def _post_areas(self, request: web.Request) -> web.Response:
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        body, refused = await self._areas_body(request, {"name", "shape"}, watched_areas.WANT_NEW)
        if refused is not None:
            return refused
        status, words, area = await self.areas.create(body["name"], body["shape"])
        if area is None:
            return self._areas_reply({"error": words}, status)
        # What already lies in it counts as seen: the first pass looks now.
        self.watch.poke()
        await self.watch.fresh()
        return await self._areas_list(201, made=area.id)

    async def _get_area(self, request: web.Request) -> web.Response:
        """One area's items held now: those new since the user last looked at it, and the others."""
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        area_id = self._area_id(request)
        if area_id is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        await self.watch.fresh()
        answer = self.watch.items_of(area_id)
        if answer is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        return self._areas_reply(answer)

    async def _put_area_name(self, request: web.Request) -> web.Response:
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        area_id = self._area_id(request)
        if area_id is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        body, refused = await self._areas_body(request, {"name"}, watched_areas.WANT_NAME)
        if refused is not None:
            return refused
        status, words = await self.areas.rename(area_id, body["name"])
        if words is not None:
            return self._areas_reply({"error": words}, status)
        return await self._areas_list()

    async def _put_area_shape(self, request: web.Request) -> web.Response:
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        area_id = self._area_id(request)
        if area_id is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        body, refused = await self._areas_body(request, {"shape"}, watched_areas.WANT_SHAPE)
        if refused is not None:
            return refused
        status, words = await self.areas.reshape(area_id, body["shape"])
        if words is not None:
            return self._areas_reply({"error": words}, status)
        self.watch.forget(area_id)
        # Its summary was of the old shape: it goes (a summary being written for it ends).
        await self.summaries.drop(area_id)
        self.watch.poke()
        await self.watch.fresh()
        return await self._areas_list()

    async def _post_area_seen(self, request: web.Request) -> web.Response:
        """"Mark as seen": the user looked at the area's list at `at` (the engine's clock, from its answer)."""
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        area_id = self._area_id(request)
        if area_id is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        body, refused = await self._areas_body(request, {"at"}, watched_areas.WANT_SEEN)
        if refused is not None:
            return refused
        at = body["at"]
        if isinstance(at, bool) or not isinstance(at, (int, float)) or abs(at) > 1e12 or not math.isfinite(at):
            return self._areas_reply({"error": watched_areas.WANT_SEEN}, 400)
        status, words = await self.areas.seen(area_id, at, self.watch.still_fresh)
        if words is not None:
            return self._areas_reply({"error": words}, status)
        return await self._areas_list()

    async def _delete_area(self, request: web.Request) -> web.Response:
        refused = self._areas_refused(request)
        if refused is not None:
            return refused
        area_id = self._area_id(request)
        if area_id is None:
            return self._areas_reply({"error": watched_areas.GONE}, 404)
        status, words = await self.areas.remove(area_id)
        if words is not None:
            return self._areas_reply({"error": words}, status)
        self.watch.forget(area_id)
        # Its summary goes with it, file and all (a summary being written for it ends; one being saved first ends).
        await self.summaries.drop(area_id)
        return await self._areas_list()

    # ---------------------------------------------------- Area summaries (engine/briefing/summaries.py)

    def _area_ids(self) -> set | None:
        """The ids of the areas watched now; None while areas.json could not be read (nothing is pruned then)."""
        return {area.id for area in self.areas.areas} if self.areas.loaded else None

    def _area_still(self, area_id: str, key: str) -> bool:
        area = self.areas.get(area_id)
        return area is not None and area.shape.key == key

    def _favourite_hidden(self, object_id: str) -> None:
        self.briefing.forget(object_id)
        self.summaries.forget(object_id)

    async def _area_summary_input(self, area_id: str, now: float) -> AreaInput | None:
        """What an area summary is made from, gathered on the loop (the selection runs in a thread): what the
        layers that are on hold (as for the World briefing, without World today and its press entries), the area's
        press stories (memory only: for counting, and to be listed under the summary), its places and the
        countries with land inside it. Nothing is switched on and nobody is asked. None: the area is gone."""
        if self.areas.get(area_id) is None:
            return None
        await self.watch.fresh()
        held = await self._briefing_held(now, world=False, press=False)
        area = self.areas.get(area_id)
        if area is None:
            return None
        keywords = await self.watch.keywords_for(area)
        area = self.areas.get(area_id)
        if area is None:
            return None
        off = frozenset(self._topics_off())
        press, links = [], {}
        if self.layers.get("news"):
            for record in area.found.values():
                item = self.news.item(record.n)
                if item is None or item.kind != "press" or not item.title:
                    continue
                if off and not any(tag not in off for tag in item.tags or ()):
                    continue
                link = self.news.link_of(item.id)
                if link is None:
                    continue
                press.append(PressItem(item.id, item.source_id, item.title, item.place, item.lat, item.lon,
                                       float(item.published), item.seen, tuple(item.tags or ())))
                links[item.id] = {"source_id": item.source_id, "publisher": briefing_piece(item.source, 80),
                                  "link": link}
        press.sort(key=lambda one: (-one.published, one.id))
        points = area_points(area.shape)
        countries: set[str] = set()
        if held.where is not None:
            spots = list(points) + [(keyword.lat, keyword.lon) for keyword in keywords
                                    if area.shape.contains(keyword.lat, keyword.lon)]
            for lat, lon in spots[:80]:
                countries.update(held.where.at(lat, lon))
        return AreaInput(area_id=area.id, key=area.shape.key, bbox=tuple(area.shape.bbox),
                         contains=area.shape.contains, points=points, last_looked=area.last_looked,
                         found=dict(area.found), fresh=frozenset(area.fresh), held=held, press=tuple(press),
                         links=links, keywords=tuple(keywords), countries=frozenset(countries), topics_off=off,
                         new_now=self.watch.summary(area)["new"])

    def _summary_rows(self, area_id: str, stories: list) -> list:
        """(n, ROW) of a summary's press stories that are held now, with their publisher still switched on and
        the address still allowed: by the item's id while the summary is in memory, else by its address among the
        area's records (a file keeps no id)."""
        area = self.areas.get(area_id)
        if area is None or not self.layers.get("news"):
            return []
        by_link = {(record.s, record.l): record.n for record in area.found.values() if record.l}
        found = []
        for entry in stories:
            n, source_id, link = entry.get("n"), entry.get("source_id"), entry.get("link")
            if not isinstance(n, int) or isinstance(n, bool) or not isinstance(source_id, str) \
                    or not isinstance(link, str):
                continue
            item_id = entry.get("news_id") if isinstance(entry.get("news_id"), str) else by_link.get((source_id, link))
            if item_id is None or self.news.item(item_id) is None or self.news.press_link(source_id, link) is None:
                continue
            found.append((n, item_id))
        rows = self.news.rows_of([item_id for _n, item_id in found])
        by_id = {row["id"]: row for row in rows if isinstance(row, dict)}
        return [(n, by_id[item_id]) for n, item_id in found if item_id in by_id]

    def _summary_opens_ok(self, opens: dict) -> bool:
        """A fact's notice can be opened now: a news item held, a hazard or notice shown, a government's page."""
        if "news" in opens:
            return isinstance(opens["news"], str) and self.news.item(opens["news"]) is not None
        if "hazard" in opens:
            return bool(self.layers.get("hazards")) and self.hazards.open_address(opens["hazard"]) is not None
        if "advisory" in opens:
            which = opens["advisory"]
            return bool(self.layers.get("advisories")) and isinstance(which, str) and ADVISORY_ID.match(which) \
                is not None and self.advisories.open_address(which) is not None
        return False

    async def _area_has_new(self, area_id: str) -> bool:
        """For the run when the app opens: the area has new items, and no summary of them was made already (one
        made after the user last looked, when the area had as many new items)."""
        area = self.areas.get(area_id)
        if area is None:
            return False
        new = self.watch.summary(area)["new"]
        if new <= 0:
            return False
        doc = await self.summaries.latest_of(area_id)
        return not (isinstance(doc, dict) and isinstance(doc.get("made"), (int, float))
                    and doc["made"] > area.last_looked and doc.get("new_then") == new)

    async def _summary_route(self, request: web.Request, write: bool):
        """(area id, None) or (None, the refusal) of the summary routes: the page's own, nothing after the
        address, an area watched now, and for a write exactly {}."""
        refused = self._areas_refused(request)
        if refused is not None:
            return None, refused
        area_id = self._area_id(request)
        if area_id is None:
            return None, self._areas_reply({"error": watched_areas.GONE}, 404)
        if write:
            _body, refused = await self._areas_body(request, set(), area_summaries.WANT_NOTHING)
            if refused is not None:
                return None, refused
        return area_id, None

    async def _post_area_summary_make(self, request: web.Request) -> web.Response:
        """Write a short summary of what is new in the area: 202 with its job; it runs by itself."""
        area_id, refused = await self._summary_route(request, True)
        if refused is not None:
            return refused
        if not self.summaries.enabled:
            return self._areas_reply({"error": area_summaries.OFF_WORDS}, 409)
        if not self.layers.get("news"):
            return self._areas_reply({"error": area_summaries.NEWS_OFF}, 409)
        try:
            job = self.summaries.start(area_id)
        except SummaryBusy as busy:
            if busy.why == "briefing":
                words = area_summaries.BRIEFING_BUSY
            elif busy.why == "other":
                other = self.areas.get(busy.area)
                words = area_summaries.busy_other(other.name) if other is not None else area_summaries.BUSY
            else:
                words = area_summaries.BUSY
            return self._areas_reply({"error": words}, 409)
        except Exception as error:
            log.warning("Area summary route failed: %s", type(error).__name__)
            return self._areas_reply({"error": area_summaries.FAILED}, 500)
        log.info("Area summary started")
        return self._areas_reply({"job": job.answer(time.monotonic())}, 202)

    async def _get_area_summary_make(self, request: web.Request) -> web.Response:
        """Where the area's summary being written (or the last one) stands: {"job": JOB | null}."""
        area_id, refused = await self._summary_route(request, False)
        if refused is not None:
            return refused
        return self._areas_reply({"job": self.summaries.job_for(area_id)})

    async def _get_area_summary(self, request: web.Request) -> web.Response:
        """The area's latest summary: {"summary": SUMMARY | null}."""
        area_id, refused = await self._summary_route(request, False)
        if refused is not None:
            return refused
        try:
            return self._areas_reply({"summary": await self.summaries.public(area_id)})
        except Exception as error:
            log.warning("Area summary route failed: %s", type(error).__name__)
            return self._areas_reply({"error": area_summaries.UNREAD}, 500)

    async def _post_area_summary_stop(self, request: web.Request) -> web.Response:
        """Stop the area's summary being written: its request to the local AI ends and nothing of it is kept."""
        area_id, refused = await self._summary_route(request, True)
        if refused is not None:
            return refused
        outcome = await self.summaries.cancel(area_id)
        if outcome == "none":
            return self._areas_reply({"error": area_summaries.NONE}, 409)
        if outcome == "saving":
            return self._areas_reply({"error": area_summaries.SAVING}, 409)
        log.info("Area summary stopped")
        return self._areas_reply({"job": self.summaries.job_for(area_id)})

    async def _post_test_news(self, request: web.Request) -> web.Response:
        """--source fake only: made-up items that arrive now ("Alerts"), a
        crowd of made-up pins ("News on the map"), or the changed copy of the
        made-up World today ({"world": "next"})."""
        body = await self._json_object(request)
        if "world" in body:
            if set(body) != {"world"} or body["world"] != "next":
                return web.json_response({"error": 'wanted: {"world": "next"}'}, status=400)
            if not self.layers["news"]:
                return web.json_response({"error": "the News layer is off"}, status=409)
            return self._reply({"events": self.news.world_next()})
        crowd = body.get("crowd")
        if set(body) == {"crowd"}:
            if isinstance(crowd, bool) or not isinstance(crowd, int) or not 1 <= crowd <= NEWS_CROWD_MOST:
                return web.json_response({"error": f'wanted: {{"crowd": 1 to {NEWS_CROWD_MOST}}}'}, status=400)
            if not self.layers["news"]:
                return web.json_response({"error": "the News layer is off"}, status=409)
            return self._reply({"ids": self.news.add_crowd(crowd)})
        kinds = body.get("add")
        if (set(body) != {"add"} or not isinstance(kinds, list) or not 1 <= len(kinds) <= 5
                or not all(isinstance(kind, str) and kind in NEWS_TEST_KINDS for kind in kinds)):
            return web.json_response(
                {"error": f'wanted: {{"add": [1 to 5 of {", ".join(NEWS_TEST_KINDS)}]}}'}, status=400)
        if not self.layers["news"]:
            return web.json_response({"error": "the News layer is off"}, status=409)
        return self._reply({"ids": self.news.add_test(kinds)})

    def _news_changed(self) -> None:
        """The news store's on_change: tell the windows, but at most every 5 seconds. The watched areas
        look again a few seconds later too, in a thread."""
        self.watch.poke()
        if self._news_waiting:
            return
        self._news_waiting = True
        self._soon(self._send_news_when_due())

    async def _send_news_when_due(self) -> None:
        try:
            wait = self._news_sent + NEWS_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._news_waiting = False
        if self.layers["news"]:
            await self._send_news()

    async def _send_news(self) -> None:
        """The "news" message: the counter, the count and the pins. Never the list."""
        self._news_sent = time.monotonic()
        await self._send(self.news.message())

    # -------------------------------------------------------------- markets

    async def _get_markets(self, request: web.Request) -> web.Response:
        """The market figures (docs/ARCHITECTURE.md, "Markets"), in their
        fixed order. As if there were none while the layer is off."""
        return self._reply(self.markets.listing())

    async def _get_market_history(self, request: web.Request) -> web.Response:
        """The past of one figure, for its chart (docs/ARCHITECTURE.md,
        "History and the chart"). Fetched only now, at most once a day."""
        figure_id = request.match_info["id"]
        if figure_id not in MARKET_FIGURES:
            return web.json_response({"error": "unknown figure"}, status=404)
        range_name = request.query.get("range", "5y")
        if range_name not in MARKET_RANGES:
            return web.json_response({"error": "range must be one of 1m, 3m, 1y, 5y"}, status=400)
        if not self.layers["markets"]:
            return web.json_response({"error": "the Markets layer is off"}, status=409)
        status, answer = await self.markets.history.answer(figure_id, range_name)
        return self._reply(answer, status)

    async def _post_test_market_history(self, request: web.Request) -> web.Response:
        """--source fake only: every history answer from now on at once, slow, or failing."""
        body = await self._json_object(request)
        mode = body.get("mode")
        if set(body) != {"mode"} or mode not in MARKET_TEST_MODES:
            return web.json_response(
                {"error": f'wanted: {{"mode": one of {", ".join(MARKET_TEST_MODES)}}}'}, status=400)
        self.markets.history.set_mode(mode)
        return self._reply({"mode": mode})

    def _markets_changed(self) -> None:
        """The markets store's on_change: tell the windows, but at most every 5 seconds."""
        if self._markets_waiting:
            return
        self._markets_waiting = True
        self._soon(self._send_markets_when_due())

    async def _send_markets_when_due(self) -> None:
        try:
            wait = self._markets_sent + MARKETS_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._markets_waiting = False
        if self.layers["markets"]:
            await self._send_markets()

    async def _send_markets(self) -> None:
        """The "markets" message: the counter and the whole list (ten small objects)."""
        self._markets_sent = time.monotonic()
        await self._send(self.markets.message())

    # ---------------------------------------------------------------- races

    async def _get_races(self, request: web.Request) -> web.Response:
        """The motor races of the next 30 days (docs/ARCHITECTURE.md,
        "Races"). As if there were none while the layer is off."""
        return self._reply(self.races.listing())

    async def _get_race_standings(self, request: web.Request) -> web.Response:
        """The live standings and results the engine holds (docs/ARCHITECTURE.md,
        "Live race standings"). As if there were none while the layer is off."""
        return self._reply(self.races.standings.listing())

    async def _get_race_track(self, request: web.Request) -> web.Response:
        """The outline of a race's track (docs/ARCHITECTURE.md, "Races",
        "Track outlines"): only while the layer is on and the race is in the
        list. The first time it may wait for the one download it needs; after
        TRACK_WAIT_SECONDS it answers "failed" while the download goes on."""
        race_id = request.match_info["id"]
        if not RACE_ID.match(race_id) or not self.layers["races"]:
            return web.json_response({"error": "no such race on the map"}, status=404)
        try:
            async with asyncio.timeout(TRACK_WAIT_SECONDS):
                track = await self.races.track(race_id)
        except TimeoutError:
            track = track_answer(race_id, "failed")
        if track is None:
            return web.json_response({"error": "no such race on the map"}, status=404)
        return self._reply(track)

    async def _open_race_stream(self, race_id: str) -> web.Response:
        """The YouTube channel of a race's series: only while the layer is
        on and the race's stream is open; the address is the one the engine
        builds from its own channel list (engine/races/streams.py), never one
        from the page. The made-up races open nothing."""
        address = self.races.stream_address(race_id) if RACE_ID.match(race_id) else None
        if address is None or not self.layers["races"]:
            return web.json_response({"error": "there is no stream to open for this race now"}, status=404)
        if not self.races.opens:
            self.races.opened.append(address)       # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for race %s", race_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _post_test_races(self, request: web.Request) -> web.Response:
        """--source fake only: every race taken off the map (`next` kept), or brought back."""
        body = await self._json_object(request)
        empty = body.get("empty")
        if set(body) != {"empty"} or not isinstance(empty, bool):
            return web.json_response({"error": 'wanted: {"empty": true | false}'}, status=400)
        if not self.layers["races"]:
            return web.json_response({"error": "the Races layer is off"}, status=409)
        self.races.set_empty(empty)
        return self._reply({"empty": empty})

    # --------------------------------------------------------------- hazards

    async def _get_hazards(self, request: web.Request) -> web.Response:
        """The natural hazards on the map (docs/ARCHITECTURE.md, "Natural
        hazards"). As if there were none while the layer is off."""
        return self._reply(self.hazards.listing())

    async def _open_hazard_page(self, hazard_id: str) -> web.Response:
        """A hazard's page at its source: only while the layer is on and the
        hazard is on the map; the address the engine read from the feed (or
        built, for a warning: the Weather Service's forecast page of the
        place), never one from the page. The made-up hazards open nothing."""
        address = self.hazards.open_address(hazard_id) if HAZARD_ID.match(hazard_id) else None
        if address is None or not self.layers["hazards"]:
            return web.json_response({"error": "there is no page to open for this hazard"}, status=404)
        if not self.hazards.opens:
            self.hazards.opened.append(address)     # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for hazard %s", hazard_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    # --------------------------------------------------------------- travel advice

    async def _get_advisories(self, request: web.Request) -> web.Response:
        """The government travel advice (docs/ARCHITECTURE.md, "Travel advice"): one row per country,
        each government's advice in its own column. As if there were none while the layer is off."""
        return self._reply(self.advisories.listing())

    async def _open_advisory_page(self, which: str) -> web.Response:
        """A government's own page of its advice for a country ("us:IR"): only while the layer is on and
        that government's column holds the country; the address read from its feed, never one from the page.
        The made-up advice opens nothing."""
        address = self.advisories.open_address(which) if ADVISORY_ID.match(which) else None
        if address is None or not self.layers["advisories"]:
            return web.json_response({"error": "there is no page to open for this travel advice"}, status=404)
        if not self.advisories.opens:
            self.advisories.opened.append(address)      # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for the travel advice %s", which)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _post_test_advisories(self, request: web.Request) -> web.Response:
        """--source fake only: one made-up country's advice rises to the top level now (an alert)."""
        body = await self._json_object(request)
        if body != {"rise": True}:
            return web.json_response({"error": 'wanted: {"rise": true}'}, status=400)
        if not self.layers["advisories"]:
            return web.json_response({"error": "the Travel advice layer is off"}, status=409)
        risen = self.advisories.rise()
        if risen is None:
            return web.json_response({"error": "the made-up advice has not come in yet, or has nothing left to raise"},
                                     status=409)
        return self._reply(risen)

    def _advisories_changed(self) -> None:
        """The advisories store's on_change: tell the windows, but at most every 5 seconds."""
        if self._advisories_waiting:
            return
        self._advisories_waiting = True
        self._soon(self._send_advisories_when_due())

    async def _send_advisories_when_due(self) -> None:
        try:
            wait = self._advisories_sent + ADVISORIES_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._advisories_waiting = False
        if self.layers["advisories"]:
            await self._send_advisories()

    async def _send_advisories(self) -> None:
        """The "advisories" message: the counter, every row and the alerts."""
        self._advisories_sent = time.monotonic()
        await self._send(self.advisories.message())

    # --------------------------------------------------------------- ports and airports

    def _infra_on(self) -> tuple[bool, bool]:
        return bool(self.layers["ports"]), bool(self.layers["airports"])

    async def _get_infra(self, request: web.Request) -> web.Response:
        """GET /api/infra?bbox=&zoom= (docs/ARCHITECTURE.md, "Ports and airports
        on the map"): the marks of the layers that are on, inside the box, at
        this zoom. Read from the place lists on this PC; nobody is asked."""
        try:
            bbox = [float(value) for value in request.query.get("bbox", "").split(",")]
            zoom = float(request.query.get("zoom", ""))
        except ValueError:
            bbox, zoom = [], math.nan
        problem = infra.bbox_problem(bbox, zoom)
        if problem is not None:
            return web.json_response({"error": problem}, status=400)
        ports, airports = self._infra_on()
        places = self.places
        try:
            answer = await asyncio.to_thread(infra.view, places, tuple(bbox), zoom, ports, airports)
        except sqlite3.Error:
            log.exception("the place file could not be read for the map's ports and airports")
            answer = infra.view(None, tuple(bbox), zoom, ports, airports)
            answer["lists"] = "broken"
        return self._reply(answer)

    async def _get_infra_card(self, request: web.Request) -> web.Response:
        """GET /api/infra/<place id>: one port's or airport's card; 404 while its
        layer is off, or for a place the lists do not hold."""
        place_id = request.match_info["id"]
        if not infra.PLACE_ID.match(place_id) or self.places is None:
            raise web.HTTPNotFound()
        ports, airports = self._infra_on()
        if not (airports if place_id.startswith("a:") else ports):
            raise web.HTTPNotFound()
        card = infra.Card(self.places, self.world, {source.id: source for source in self.sources},
                          self.destinations, dict(self.layers), cameras_near=self._cameras_near,
                          news_near=self.news.near, weather=self._weather_at)
        try:
            # On the engine's own thread: the card reads the world, the cameras and the news as they are.
            answer = card.answer(place_id)
        except sqlite3.Error:
            log.exception("the place file could not be read for the card of %s", place_id)
            raise web.HTTPNotFound()
        if answer is None or answer["kind"] != ("airport" if place_id.startswith("a:") else "port"):
            raise web.HTTPNotFound()
        return self._reply(answer)

    def _cameras_near(self, lat: float, lon: float, km: float, most: int) -> list[list]:
        return [[camera.id, camera.name, km_away, camera.mode] for camera, km_away in self.cameras.near(lat, lon, km, most)]

    def _weather_at(self, lat: float, lon: float) -> dict:
        """The weather of the view (one reading for the whole view, "Weather"),
        given only while the layer is on and the place lies in that view."""
        on = bool(self.layers["weather"])
        in_view = False
        if on and self._view:
            west, south, east, north = self._view[0]
            inside_lon = (west <= lon <= east) if west <= east else (lon >= west or lon <= east)
            in_view = south <= lat <= north and (east - west >= 360 or inside_lon)
        reading = self.weather.reading() if on and in_view else None
        if reading is not None and reading.get("temp_c") is None:
            reading = None
        return {"on": on, "in_view": in_view, "reading": reading}

    async def _open_place_page(self, place: str) -> web.Response:
        """A port's or airport's Wikipedia page or official site: only the
        address the place list gives, checked again (infra.link_ok: https
        only, no backslash, name or port, a public host; Wikipedia only on
        a wikipedia.org host), and only while that place's layer is on."""
        which, _, place_id = place.partition(":")
        on = self.layers["airports"] if place_id.startswith("a:") else self.layers["ports"]
        address = infra.link_of(self.places, place_id, which) if on else None
        if address is None:
            return web.json_response({"error": "there is no page to open for this place"}, status=404)
        if not self.places_open:
            self.places_opened.append(address)     # --source fake: noted, never opened
            return web.Response(status=204)
        try:
            await asyncio.to_thread(self.open_in_browser, address)
        except Exception:
            log.exception("could not open the browser for the place %s", place_id)
            return web.json_response({"error": "the browser could not be opened"}, status=500)
        return web.Response(status=204)

    async def _post_test_hazards(self, request: web.Request) -> web.Response:
        """--source fake only: one strong made-up earthquake arrives now (an alert)."""
        body = await self._json_object(request)
        if body != {"arrive": True}:
            return web.json_response({"error": 'wanted: {"arrive": true}'}, status=400)
        if not self.layers["hazards"]:
            return web.json_response({"error": "the Hazards layer is off"}, status=409)
        record = self.hazards.arrive()
        if record is None:
            return web.json_response({"error": "the made-up hazards have not come in yet"}, status=409)
        return self._reply({"id": record["id"]})

    def _hazards_changed(self) -> None:
        """The hazards store's on_change: tell the windows, but at most every 5 seconds."""
        if self._hazards_waiting:
            return
        self._hazards_waiting = True
        self._soon(self._send_hazards_when_due())

    async def _send_hazards_when_due(self) -> None:
        try:
            wait = self._hazards_sent + HAZARDS_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._hazards_waiting = False
        if self.layers["hazards"]:
            await self._send_hazards()

    async def _send_hazards(self) -> None:
        """The "hazards" message: the counter, the whole list and the alerts."""
        self._hazards_sent = time.monotonic()
        await self._send(self.hazards.message())

    async def _post_test_update(self, request: web.Request) -> web.Response:
        """--source fake only: the engine plays an installed copy (so that the window tests see
        the Update button; its job is made up and installs nothing), or this copy again;
        and a note of the one-button update ("updated", "start", "busy", "closed") to show.
        With "notes": the lines the made-up 9.9.9 brings from now on ([]: a release with none),
        read back through the markers of its text as a real release's are ("What's new")."""
        body = await self._json_object(request)
        installed, note, notes = body.get("installed"), body.get("note"), body.get("notes")
        if (not set(body) <= {"installed", "note", "notes"} or not isinstance(installed, bool)
                or note not in (None, "updated", "start", "busy", "closed", "refused")
                or (notes is not None and not (isinstance(notes, list) and len(notes) <= 20
                                               and all(isinstance(line, str) and len(line) <= 1000 for line in notes)))):
            return web.json_response({"error": 'wanted: {"installed": true | false, "note": null | "updated" '
                                               '| "start" | "busy" | "closed" | "refused", '
                                               '"notes": [up to 20 lines] (optional)}'}, status=400)
        if notes is not None:
            self.updates.set_fake_notes(notes)
        self.updates.installed = installed
        self.updates.after_update = self.updates.current if note == "updated" else None
        self.updates.not_updated = ({"version": FAKE_FAILED_VERSION, "why": note}
                                    if note not in (None, "updated") else None)
        self._update_changed()
        return self._reply(self.updates.answer())

    def _races_changed(self) -> None:
        """The races store's on_change: tell the windows, but at most every 5 seconds."""
        if self._races_waiting:
            return
        self._races_waiting = True
        self._soon(self._send_races_when_due())

    async def _send_races_when_due(self) -> None:
        try:
            wait = self._races_sent + RACES_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._races_waiting = False
        if self.layers["races"]:
            await self._send_races()

    async def _send_races(self) -> None:
        """The "races" message: the counter, the whole list and `next`."""
        self._races_sent = time.monotonic()
        await self._send(self.races.message())

    def _standings_changed(self) -> None:
        """The standings' on_change: tell the windows, but at most every 2 seconds."""
        if self._standings_waiting:
            return
        self._standings_waiting = True
        self._soon(self._send_standings_when_due())

    async def _send_standings_when_due(self) -> None:
        try:
            wait = self._standings_sent + STANDINGS_PUSH_SECONDS - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        finally:
            self._standings_waiting = False
        if self.layers["races"]:
            await self._send_standings()

    async def _send_standings(self) -> None:
        """The "standings" message: the counter and every table held."""
        self._standings_sent = time.monotonic()
        await self._send(self.races.standings.message())

    # ------------------------------------------------------- knowing about updates
    # docs/ARCHITECTURE.md, "Installing", "Knowing about updates". Behind the
    # panel's rules, like the routes of the Settings panel.

    def _update_changed(self) -> None:
        """The update check's on_change: every window gets the new UPDATE at once."""
        self._soon(self._send({"t": "update", **self.updates.answer()}))

    async def _get_update(self, request: web.Request) -> web.Response:
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply(self.updates.answer())

    async def _get_whats_new(self, request: web.Request) -> web.Response:
        """What's new (docs/ARCHITECTURE.md, "What's new"): this version, the version whose notes were
        seen when this run started, and the notes of every version up to this one, newest first; or
        none, and the sentence that says they could not be read."""
        refused = self._page_only(request)
        if refused:
            return refused
        return self._reply({"current": __version__, "since": self.whats_new_since, "notes": self.whats_new_notes,
                            "problem": self.whats_new_problem})

    async def _check_update(self, request: web.Request) -> web.Response:
        """Settings > About's "Check now": asks GitHub now (at most once a minute,
        whoever asked) and answers when GitHub has; also while the setting is off."""
        refused = self._page_only(request)
        if refused:
            return refused
        _body, refused = await self._page_body(request)
        if refused:
            return refused
        if self.source_choice not in ("live", "fake"):
            return self._reply({"error": SAID_NOT_WITH_NONE}, 409)
        wait = self.updates.too_soon()
        if wait is not None:
            return self._reply({"error": SAID_TOO_SOON.format(seconds=max(1, math.ceil(wait)))}, 429)
        await self.updates.check_now()
        return self._reply(self.updates.answer())

    async def _dismiss_update(self, request: web.Request) -> web.Response:
        """"Later": the line is hidden until a newer version than this one appears."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        if set(body) != {"version"} or not self.updates.dismiss(body["version"]):
            return self._reply({"error": SAID_NOTHING_NEWER}, 400)
        return self._reply(self.updates.answer())

    async def _install_update(self, request: web.Request) -> web.Response:
        """The Update button: downloads, checks and unpacks the version on offer,
        then hands over to the swap and closes the app (updatejob.py). 202 JOB.
        A map or place-list download running is stopped only when the body says
        so ("Update now"); otherwise 428 with the question to ask."""
        refused = self._page_only(request)
        if refused:
            return refused
        body, refused = await self._page_body(request)
        if refused:
            return refused
        version, stop = body.get("version"), body.get("stop_downloads", False)
        if not set(body) <= {"version", "stop_downloads"} or not isinstance(version, str) or not isinstance(stop, bool):
            return self._reply({"error": 'wanted: {"version": "X.Y.Z", "stop_downloads": true | false}'}, 400)
        problem = self.updates.install_problem(version)
        if problem is not None:
            status, sentence = problem
            return self._reply({"error": sentence}, status)
        if not stop and (self.map_jobs.running or self.place_jobs.running):
            return self._reply({"error": SAID_ASK_MAP if self.map_jobs.running else SAID_ASK_PLACES,
                                "ask": True}, 428)
        job = self.updates.start_update()
        return self._reply({"job": job}, 202)

    async def _stop_downloads_for_update(self) -> None:
        """Just before the app closes for an update: a map or place-list download stops
        (the user said "Update now"; closing would stop it anyway)."""
        if self.map_jobs.running:
            await self.map_jobs.cancel()
        if self.place_jobs.running:
            await self.place_jobs.stop()

    def _status_changed(self) -> None:
        """The camera store's on_change: tell the windows now rather than at the next round."""
        self._soon(self._send_status_if_new())

    def _server_maps_changed(self) -> None:
        """The server maps changed (reachable or not, a new build, the switch): the page gets "packs" again
        when what it draws changed, and the status."""
        if self._loop is None:
            return
        local = self._packs()
        if self.mapserver.virtual_packs(local) != self._server_packs_sent:
            self._soon(self._send_packs())
        self._status_changed()

    async def _send_status_if_new(self) -> None:
        if self._status() != self._status_sent:
            await self._send_status()

    def _weather_changed(self, reading: dict) -> None:
        self._soon(self._send({"t": "weather", **reading}))

    # ----------------------------------------------------------- websocket

    async def _websocket(self, request: web.Request) -> web.StreamResponse:
        # Any web page in the user's browser may open a websocket to this
        # port; only our own page, served from this very socket, is let in.
        port = request.transport.get_extra_info("sockname")[1]
        if request.headers.get("Origin") != f"http://127.0.0.1:{port}":
            return web.json_response({"error": "wrong origin"}, status=403)

        ws = web.WebSocketResponse(heartbeat=30)
        await ws.prepare(request)
        try:
            await ws.send_str(_compact({"t": "hello", "v": PROTOCOL_VERSION, "now": time.time()}))
            await ws.send_str(self._text({"t": "status", **self._status()}))
            if self.layers["weather"]:
                await ws.send_str(self._text({"t": "weather", **self.weather.reading()}))
            if self.layers["news"]:
                await ws.send_str(self._text(self.news.message()))
            if self.layers["markets"]:
                await ws.send_str(self._text(self.markets.message()))
            if self.layers["races"]:
                await ws.send_str(self._text(self.races.message()))
                await ws.send_str(self._text(self.races.standings.message()))
            if self.layers["hazards"]:
                await ws.send_str(self._text(self.hazards.message()))
            if self.layers["advisories"]:
                await ws.send_str(self._text(self.advisories.message()))
            if self.wxmaps.on or self.wxradar.on:
                await ws.send_str(self._text({"t": "wxmaps", **self._wx_answer()}))
            if self.space.any_on():
                await ws.send_str(self._text(self.space.message()))
            await ws.send_str(self._text({"t": "update", **self.updates.answer()}))
            # Which ships and planes are starred (and not hidden): the hover card's star.
            await ws.send_str(self._text(self.favourites.message()))
            # The first page after an update tells the swap that the new version works.
            self.updates.page_connected()
            # A page opened or reloaded while layers are on gets the whole
            # picture. It joins the others in the same breath as the picture is
            # taken: were it to join after the (slow) send, the changes
            # broadcast meanwhile would never reach it.
            picture = _compact(
                {"t": "upd", "now": time.time(), "items": list(self.world.items.values())})
            self._clients[ws] = request.transport
            if self.world.items:
                await ws.send_str(picture)
            async for frame in ws:
                if frame.type == WSMsgType.TEXT:
                    self._from_window(frame.data)
        finally:
            self._clients.pop(ws, None)
        return ws

    def _from_window(self, text: str) -> None:
        """Handle a "view" or "follow" message; anything malformed is ignored."""
        try:
            message = json.loads(text)
        except ValueError:
            return
        if not isinstance(message, dict):
            return
        if message.get("t") == "view":
            bbox, zoom = message.get("bbox"), message.get("zoom")
            if (isinstance(bbox, list) and len(bbox) == 4 and all(map(_is_number, bbox))
                    and _is_number(zoom)):
                # The middle of the screen as [lon, lat]: optional, and left out when malformed.
                centre = message.get("center")
                if (isinstance(centre, list) and len(centre) == 2 and all(map(_is_number, centre))
                        and -90 <= centre[1] <= 90):
                    centre = (centre[1], centre[0])
                else:
                    centre = None
                self._view = (tuple(bbox), zoom, centre)
                for source in self.sources:
                    source.set_view(*self._view)
                self.weather.set_view(*self._view)       # costs nothing while its layer is off
        elif message.get("t") == "follow":
            followed = message.get("id")
            if followed is None or isinstance(followed, str):
                self._followed = followed
                for source in self.sources:
                    source.set_follow(followed)

    async def _send(self, message: dict) -> None:
        text = self._text(message)
        await asyncio.gather(*(self._send_to(client, text) for client in list(self._clients)))

    async def _send_to(self, client: web.WebSocketResponse, text: str) -> None:
        """Each window on its own, so that one that has stopped reading cannot
        keep the others waiting."""
        try:
            async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
                await client.send_str(text)
        except (ConnectionError, RuntimeError, TimeoutError):  # it closed under us, or hung
            self._cut(client)

    async def _send_status(self) -> None:
        self._status_sent = self._status()
        await self._send({"t": "status", **self._status_sent})

    async def _send_changes(self) -> None:
        items, gone = self.world.drain()
        # The favourites' positions are kept from these very ITEMs: nothing is asked for them.
        try:
            self.favourites.see(items)
        except Exception:
            log.exception("the favourites could not take the changes")
        if gone:
            await self._send({"t": "gone", "ids": gone})
        if items:
            await self._send({"t": "upd", "now": time.time(), "items": items})

    async def _broadcast_forever(self) -> None:
        """About four times a second, send what changed in the world; and the
        status whenever it differs from the one last sent."""
        while True:
            await asyncio.sleep(BROADCAST_SECONDS)
            try:
                await self._send_changes()
                if self._status() != self._status_sent:
                    await self._send_status()
            except Exception:
                log.exception("broadcast failed")


async def serve(engine: Engine, sock: socket.socket, on_ready=None,
                stop: asyncio.Event | None = None) -> None:
    """Run the engine on an already bound socket until `stop` is set (or for ever)."""
    # No access log: the first request carries the token in its address.
    runner = web.AppRunner(engine.build_app(), access_log=None, shutdown_timeout=SHUTDOWN_SECONDS)
    await runner.setup()
    try:
        await web.SockSite(runner, sock).start()
        if on_ready:
            on_ready()
        await (stop or asyncio.Event()).wait()
    finally:
        await runner.cleanup()
