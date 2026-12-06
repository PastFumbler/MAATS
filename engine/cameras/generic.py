"""One connector for every source that is just a list: JSON, GeoJSON, CSV, KML or XML.

A source is described by a short dict (its "description") and needs no code:

    GenericSource({
        # who it is (see base.py for what each means)
        "id": "fi", "label": "...", "credit": "...", "link": "...", "licence": "...",
        "default_on": True,
        "hosts": ["tie.digitraffic.fi", "weathercam.digitraffic.fi"],
        "media_hosts": ["weathercam.digitraffic.fi"],     # optional
        "list_hosts": ["tie.digitraffic.fi"],             # optional: the only hosts the ENGINE
                                                          # may ask (default: all of "hosts")
        "page_policy": {"img": [...], "media": [...]},    # optional, see base.py
        "list_max_age": 86400,                            # seconds; default one day

        # where the list is
        "urls": ["https://tie.digitraffic.fi/api/weathercam/v1/stations"],
        "headers": {"Digitraffic-User": PRODUCT},          # optional: what the service asks for
        "paging": {"param": "resultOffset", "start": 0, "step": 1000,
                   "max_pages": 10},                      # optional, see _addresses
        "max_bytes": 4_000_000, "max_cameras": 5000,      # optional, lower than the defaults

        # how to read it
        "format": "geojson",              # json | geojson | csv | kml | xml
        "records": "features",            # json: path to the list ("" = the answer itself)
                                          # xml: the tag name of one record, at any depth
                                          # geojson ("features"), kml ("Placemark"), csv: not needed
        "each": "properties.presets",     # optional: a list inside a record; one camera per item
        "fields": {                       # where each value of a camera is (see "Fields")
            "id": "sub.id",
            "name": "properties.name",
            "url": "https://weathercam.digitraffic.fi/{sub.id}.jpg",
        },
        "filters": [{"field": "sub.inCollection", "equals": True}],   # optional, see "Filters"
        "bounds": [19.0, 59.5, 31.6, 70.1],   # optional: west, south, east, north of the area

        # what the cameras are
        "kind": "road", "mode": "image", "refresh_s": 600,
        "tidy": some_function,            # optional last word, see "Tidy"
    })

Fields. A field is written as one of:
    "properties.name"            a path: keys joined by dots, numbers for list places
                                 ("geometry.coordinates.0"). Inside "each", "sub" is
                                 the item and "sub.id" a value of it. XML attributes
                                 are "@name", an element's own text is "#text".
    "https://x.example/{id}.jpg" a template: every {path} is filled in (and made safe
                                 for an address); the field is empty if any is missing
    "=Some fixed text"           the text after "=" as it stands
    {"from": "description", "regex": "src=\"([^\"]+)\""}
                                 a value, then the first group the pattern finds in it
    ["a", "b"]                   several of the above: the first that gives a value
The fields: id, name, url (all needed), lat and lon (or coords: a pair in a
list or in text; "coord_order": "lonlat" (default) or "latlon"), and
optionally page, direction, bearing, extra, still. GeoJSON and KML know where their
coordinates are, so those need no lat, lon or coords. A KML record offers
"id", "name", "description", "lat", "lon" and "data.<name>" (ExtendedData).

Coordinates may be numbers or text, with a decimal point or comma. With
"bounds", a camera outside the area is tried with latitude and longitude
swapped (lists do get this wrong) and dropped if it is still outside.

Filters. Every filter must pass for a record to be kept:
    {"field": path, "equals": value}        also "not_equals"
    {"field": path, "in": [values]}         also "not_in"
    {"field": path, "present": True}        or False
    {"field": path, "matches": "pattern"}   a regular expression, searched
    {"field": path, "max_age_s": 3600}      the value is a time (ISO text, or seconds
                                            or milliseconds since 1970) no older than this

Tidy. "tidy" is a function (camera, record, sub) -> Camera or None, called
for each camera after the description has been applied. Use it for the one
thing a description cannot say (a name to clean, a kind that depends on the
record); return None to drop the camera. dataclasses.replace() makes the
changed copy.

Missing fields, bad rows and broken numbers cost that one camera, never the
list. `source.report` says what the last reading kept and why it dropped the
rest. Reading is separate from downloading: read(payload) turns the bytes of
one answer into cameras, which is what the tests use.
"""

import asyncio
import csv
import io
import json
import logging
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit
from xml.parsers import expat

from .base import HARD_MAX_BYTES, MAX_BYTES, MAX_CAMERAS, CameraSource, SourceError, get_bytes
from .model import Camera, make_camera, number

log = logging.getLogger(__name__)

FORMATS = ("json", "geojson", "csv", "kml", "xml")
PAUSE_SECONDS = 1.0          # between two requests of one source (several addresses, pages)
MAX_PAGES = 50               # however the paging is described
MAX_XML_DEPTH = 64
MAX_XML_NODES = 2_000_000
# Files shipped with MAATS (a list that is not downloaded), for "files" in a description.
DATA_FOLDER = Path(__file__).resolve().parent / "data"

_PLACEHOLDER = re.compile(r"\{([^{}]+)\}")
_ADDRESS_FIELDS = ("url", "page", "still")
_KNOWN_FIELDS = ("id", "name", "lat", "lon", "coords", "url", "page", "direction", "bearing", "extra", "still")
_KNOWN_FILTERS = ("equals", "not_equals", "in", "not_in", "present", "matches", "max_age_s")


class GenericSource(CameraSource):
    """A camera source made from a description (see the top of this file)."""

    def __init__(self, description: dict):
        d = dict(description)
        self.description = d
        try:
            self.id = d["id"]
            self.label = d["label"]
            self.credit = d["credit"]
            self.hosts = tuple(d["hosts"])
            self.format = d["format"]
            self.kind = d["kind"]
            self.mode = d["mode"]
            self.fields = dict(d["fields"])
        except KeyError as missing:
            raise ValueError(f"camera source {d.get('id', '?')}: the description lacks {missing}") from None
        self.link = d.get("link", "")
        self.licence = d.get("licence", "")
        self.default_on = bool(d.get("default_on", True))
        self.media_hosts = tuple(d["media_hosts"]) if "media_hosts" in d else None
        self.list_hosts = tuple(d["list_hosts"]) if "list_hosts" in d else self.hosts
        self.page_policy = d.get("page_policy")
        self.list_max_age = float(d.get("list_max_age", CameraSource.list_max_age))
        self.max_cameras = int(d.get("max_cameras", MAX_CAMERAS))
        self.max_bytes = min(int(d.get("max_bytes", MAX_BYTES)), HARD_MAX_BYTES)
        self.urls = list(d.get("urls") or ([d["url"]] if d.get("url") else []))
        self.files = list(d.get("files") or [])
        self.headers = dict(d.get("headers") or {})
        self.paging = d.get("paging")
        self.allow_http = bool(d.get("allow_http", False))   # the tests' stand-in server only
        self.records = d.get("records", "features" if self.format == "geojson" else "")
        self.each = d.get("each")
        self.filters = list(d.get("filters") or [])
        self.bounds = d.get("bounds")
        self.coord_order = d.get("coord_order", "lonlat")
        self.refresh_s = d.get("refresh_s")
        self.tidy = d.get("tidy")
        self.report: dict = {}
        self._check_description()

    def _check_description(self) -> None:
        """Catch a slip in a description when the program starts, not at the first fetch."""
        def fail(why: str):
            raise ValueError(f"camera source {self.id}: {why}")
        if self.format not in FORMATS:
            fail(f"format must be one of {', '.join(FORMATS)}")
        if not self.urls and not self.files:
            fail("the description needs urls or files")
        for key in self.fields:
            if key not in _KNOWN_FIELDS:
                fail(f"unknown field {key!r}")
        for key in ("id", "url"):
            if key not in self.fields:
                fail(f"the fields need {key!r}")
        if self.format == "xml" and not self.records:
            fail("xml needs records: the tag name of one record")
        if self.coord_order not in ("lonlat", "latlon"):
            fail("coord_order must be lonlat or latlon")
        if self.bounds is not None and len(self.bounds) != 4:
            fail("bounds must be west, south, east, north")
        for rule in self.filters:
            if "field" not in rule or not any(key in rule for key in _KNOWN_FILTERS):
                fail(f"a filter needs a field and one of {', '.join(_KNOWN_FILTERS)}")
        if self.tidy is not None and not callable(self.tidy):
            fail("tidy must be a function")
        if any(host not in self.hosts for host in self.list_hosts):
            fail("list_hosts must be some of hosts")

    # ------------------------------------------------------------ downloading

    async def fetch(self, session) -> list[Camera]:
        cameras: list[Camera] = []
        for name in self.files:
            path = Path(name)
            path = path if path.is_absolute() else DATA_FOLDER / path
            cameras += self.read(await asyncio.to_thread(_read_file, path, self.max_bytes))
        first = True
        for url in self.urls:
            for address, page_size in self._addresses(url):
                if not first:
                    await asyncio.sleep(PAUSE_SECONDS)
                first = False
                payload = await get_bytes(session, address, self.list_hosts, headers=self.headers,
                                          max_bytes=self.max_bytes, allow_http=self.allow_http)
                found = self.read(payload)
                cameras += found
                # A page with nothing on it, or a short one, is the last page.
                if not self.report.get("records") or (page_size and self.report["records"] < page_size):
                    break
                if len(cameras) >= self.max_cameras:
                    break
        return self.accept(cameras)

    def _addresses(self, url: str):
        """The addresses to ask for one list: just `url`, or one per page.

        "paging": {"param": "resultOffset", "start": 0, "step": 1000} asks
        ...&resultOffset=0, then 1000, 2000 and so on (use "step": 1 for a
        page number). It stops at the first page with no records, at a page
        with fewer than "page_size" records if that is given, and after
        "max_pages" pages (default 10).
        """
        if not self.paging:
            yield url, None
            return
        paging = self.paging
        pages = max(1, min(int(paging.get("max_pages", 10)), MAX_PAGES))
        parts = urlsplit(url)
        query = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
                 if key != paging["param"]]
        for page in range(pages):
            value = int(paging.get("start", 0)) + page * int(paging.get("step", 1))
            address = urlunsplit(parts._replace(query=urlencode(query + [(paging["param"], str(value))])))
            yield address, paging.get("page_size")

    # ---------------------------------------------------------------- reading

    def read(self, payload: bytes) -> list[Camera]:
        """Turn the bytes of one answer into cameras. Raises SourceError if the
        answer as a whole cannot be read; a bad record only costs itself."""
        records = self._records(payload)
        dropped: dict[str, int] = {}
        cameras: list[Camera] = []
        seen = 0
        for record in records:
            seen += 1
            if not isinstance(record, dict):
                _count(dropped, "not a record")
                continue
            subs = [None]
            if self.each:
                found = _dig(record, self.each)
                subs = found if isinstance(found, list) else []
                if not subs:
                    _count(dropped, "nothing in " + self.each)
            for sub in subs:
                look = _Look(record, sub)
                why = self._filtered(look)
                if why:
                    _count(dropped, why)
                    continue
                camera, why = self._camera(look)
                if camera is not None and self.tidy is not None:
                    try:
                        camera, why = self.tidy(camera, record, sub), "dropped by tidy"
                    except Exception:     # a slip in a tidy function costs one camera, not the list
                        log.debug("camera source %s: tidy failed", self.id, exc_info=True)
                        camera, why = None, "tidy failed"
                if camera is None:
                    _count(dropped, why)
                    continue
                cameras.append(camera)
            if len(cameras) >= self.max_cameras:
                break
        kept = self.accept(cameras)
        if len(kept) < len(cameras):
            dropped["same id twice, or a host not declared"] = len(cameras) - len(kept)
        self.report = {"records": seen, "cameras": len(kept), "dropped": dropped}
        return kept

    def _records(self, payload: bytes) -> list:
        """The list of records in one answer, each a dict, whatever the format."""
        try:
            if self.format in ("json", "geojson"):
                found = _dig(json.loads(payload), self.records) if self.records else json.loads(payload)
                if isinstance(found, dict):       # cameras keyed by their id
                    found = [{**value, "_key": key} for key, value in found.items() if isinstance(value, dict)]
                if not isinstance(found, list):
                    raise SourceError("the answer does not hold a list where one was expected")
                return found
            if self.format == "csv":
                return _csv_rows(payload, self.description.get("delimiter", ","))
            tree = parse_xml(payload)
            if self.format == "kml":
                return [_placemark(mark) for mark in find_all(tree, "Placemark")]
            return list(find_all(tree, self.records))
        except SourceError:
            raise
        except (ValueError, RecursionError, UnicodeError, csv.Error, expat.ExpatError) as error:
            raise SourceError(f"the answer is not readable {self.format} ({type(error).__name__})") from None

    def _filtered(self, look: "_Look") -> str | None:
        """Why the filters drop this record, or None if they keep it."""
        for rule in self.filters:
            if not _passes(rule, look.value(rule["field"], raw=True)):
                return f"filtered on {rule['field']}"
        return None

    def _camera(self, look: "_Look") -> tuple[Camera | None, str]:
        """One camera from one record, or None and the reason."""
        field = lambda name: look.value(self.fields.get(name), address=name in _ADDRESS_FIELDS)  # noqa: E731
        their_id, url = field("id"), field("url")
        if their_id is None:
            return None, "no id"
        if url is None:
            return None, "no picture address"
        lat, lon = self._position(look)
        if lat is None or lon is None:
            return None, "no position"
        if self.bounds and not _inside(lat, lon, self.bounds):
            if not _inside(lon, lat, self.bounds):
                return None, "outside the source's area"
            lat, lon = lon, lat
        camera = make_camera(
            self.id, their_id, field("name"), lat, lon, kind=self.kind, mode=self.mode, url=url,
            refresh_s=self.refresh_s, direction=field("direction"), bearing=field("bearing"),
            extra=field("extra"), page=field("page"), still=field("still"))
        return camera, "not showable (position out of range, or a private address)"

    def _position(self, look: "_Look") -> tuple[float | None, float | None]:
        fields = self.fields
        if "lat" in fields or "lon" in fields:
            return number(look.value(fields.get("lat"))), number(look.value(fields.get("lon")))
        if "coords" in fields:
            pair, order = look.value(fields["coords"], raw=True), self.coord_order
        elif self.format == "geojson":
            pair, order = _dig(look.record, "geometry.coordinates"), "lonlat"
        elif self.format == "kml":
            return number(look.record.get("lat")), number(look.record.get("lon"))
        else:
            return None, None
        if isinstance(pair, str):
            pair = [part for part in re.split(r"[,;\s]+", pair.strip()) if part] if "." in pair else \
                   [part for part in re.split(r"[;\s]+", pair.strip()) if part]
        if not isinstance(pair, (list, tuple)) or len(pair) < 2:
            return None, None
        first, second = number(pair[0]), number(pair[1])
        return (second, first) if order == "lonlat" else (first, second)


# -------------------------------------------------------- finding values


class _Look:
    """One record (and the item of its "each" list, if any), ready to be asked for values."""

    def __init__(self, record: dict, sub=None):
        self.record = record
        self.sub = sub

    def path(self, path: str):
        """The value at a path, as it is in the record (None if there is none)."""
        if path == "sub":
            return self.sub
        if path.startswith("sub.") and path not in self.record:
            return _dig(self.sub, path[4:])
        return _dig(self.record, path)

    def value(self, spec, raw: bool = False, address: bool = False):
        """The value a field description points at; text unless `raw`. None if missing."""
        if spec is None:
            return None
        if isinstance(spec, (list, tuple)):
            for choice in spec:
                found = self.value(choice, raw, address)
                if found is not None:
                    return found
            return None
        if isinstance(spec, dict):
            found = self.value(spec.get("from"))
            if found is None or "regex" not in spec:
                return found
            match = re.search(spec["regex"], found)
            if not match:
                return None
            return _plain(match.group(1) if match.groups() else match.group(0))
        if spec.startswith("="):
            return spec[1:]
        if "{" in spec:
            missing = False

            def fill(match):
                nonlocal missing
                found = _plain(self.path(match.group(1).strip()))
                if found is None:
                    missing = True
                    return ""
                return quote(found, safe="") if address else found
            filled = _PLACEHOLDER.sub(fill, spec)
            return None if missing else filled
        found = self.path(spec)
        return found if raw else _plain(found)


def _dig(record, path: str):
    """Walk a dotted path through dicts and lists. A key that itself holds a
    dot (a CSV column, say) is found whole before the path is split."""
    if record is None or path is None:
        return None
    if path == "":
        return record
    if isinstance(record, dict) and path in record:
        return record[path]
    here = record
    for step in path.split("."):
        if isinstance(here, dict):
            here = here.get(step)
        elif isinstance(here, list):
            try:
                here = here[int(step)]
            except (ValueError, IndexError):
                return None
        else:
            return None
        if here is None:
            return None
    return here


def _plain(value) -> str | None:
    """A value as one piece of text, or None if it is missing or not a single value."""
    if isinstance(value, dict):
        value = value.get("#text")       # an XML element with attributes: its own text
    if value is None or isinstance(value, (dict, list)):
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value == int(value) and abs(value) < 1e15:
        return str(int(value))           # 12.0 as an id or in an address is "12"
    found = str(value).strip()
    return found or None


def _count(tally: dict, why: str) -> None:
    tally[why] = tally.get(why, 0) + 1


def _inside(lat: float, lon: float, bounds) -> bool:
    west, south, east, north = bounds
    return south <= lat <= north and west <= lon <= east


# ---------------------------------------------------------------- filters


def _passes(rule: dict, value) -> bool:
    if isinstance(value, dict):
        value = value.get("#text")
    if "present" in rule and (_plain(value) is not None) != bool(rule["present"]):
        return False
    if "equals" in rule and not _same(value, rule["equals"]):
        return False
    if "not_equals" in rule and _same(value, rule["not_equals"]):
        return False
    if "in" in rule and not any(_same(value, choice) for choice in rule["in"]):
        return False
    if "not_in" in rule and any(_same(value, choice) for choice in rule["not_in"]):
        return False
    if "matches" in rule and not re.search(rule["matches"], _plain(value) or ""):
        return False
    if "max_age_s" in rule:
        when = _when(value)
        if when is None or time.time() - when > float(rule["max_age_s"]):
            return False
    return True


def _same(value, wanted) -> bool:
    """Equal, the forgiving way: "true" is True, "12" is 12, spaces around do not count."""
    if isinstance(wanted, bool):
        if isinstance(value, bool):
            return value is wanted
        return (_plain(value) or "").lower() in (("true", "1", "yes") if wanted else ("false", "0", "no"))
    if wanted is None:
        return _plain(value) is None
    return _plain(value) == _plain(wanted)


def _when(value) -> float | None:
    """A time as seconds since 1970, from ISO text or a count of seconds or milliseconds."""
    counted = number(value)
    if counted is not None:
        return counted / 1000.0 if counted > 1e11 else counted
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


# ------------------------------------------------------------ the formats


def _read_file(path: Path, max_bytes: int) -> bytes:
    with open(path, "rb") as file:
        payload = file.read(max_bytes + 1)
    if len(payload) > max_bytes:
        raise SourceError(f"{path.name} is larger than {max_bytes // 1024} kB")
    return payload


def _decode(payload: bytes) -> str:
    """Text from bytes: UTF-8 (with or without its mark), else Latin-1, which never fails."""
    try:
        return payload.decode("utf-8-sig")
    except UnicodeDecodeError:
        return payload.decode("latin-1")


def _csv_rows(payload: bytes, delimiter: str) -> list[dict]:
    """The rows of a CSV file as dicts by column name (names trimmed)."""
    reader = csv.reader(io.StringIO(_decode(payload), newline=""), delimiter=delimiter)
    rows = []
    names = None
    for cells in reader:
        if names is None:
            names = [name.strip() for name in cells]
            continue
        if not any(cell.strip() for cell in cells):
            continue                      # an empty line
        # A row with more cells than columns is broken: which value is which
        # cannot be trusted, so it counts as "not a record". A short row
        # simply lacks its last values.
        rows.append(dict(zip(names, cells)) if len(cells) <= len(names) else None)
    return rows


def parse_xml(payload: bytes) -> dict:
    """XML as plain dicts, read safely: {root tag: element}.

    An element becomes its text if it has no attributes and no children,
    otherwise a dict: children by tag name (a list where a tag repeats),
    attributes as "@name", its own text as "#text". Namespace prefixes are
    cut off ("d2:latitude" is "latitude").

    Safe means: a document with a DOCTYPE or any entity declaration is refused
    outright, so there are no external entities and no "billion laughs"; and
    depth and size are capped.
    """
    parser = expat.ParserCreate()
    root: dict = {}
    stack: list[tuple[str, dict, list]] = [("", root, [])]
    nodes = 0

    def refuse(*_args):
        raise SourceError("the XML declares a DOCTYPE or entities, which Planeteer - MAATS refuses to read")

    def start(tag: str, attributes: dict):
        nonlocal nodes
        nodes += 1
        if len(stack) > MAX_XML_DEPTH or nodes > MAX_XML_NODES:
            raise SourceError("the XML is too deep or too large")
        node = {"@" + _local(key): value for key, value in attributes.items()
                if not key.startswith("xmlns")}
        stack.append((_local(tag), node, []))

    def end(_tag: str):
        tag, node, pieces = stack.pop()
        own = "".join(pieces).strip()
        value = own if not node else node
        if node and own:
            node["#text"] = own
        parent = stack[-1][1]
        if tag not in parent:
            parent[tag] = value
        elif isinstance(parent[tag], list):
            parent[tag].append(value)
        else:
            parent[tag] = [parent[tag], value]

    parser.StartDoctypeDeclHandler = refuse
    parser.EntityDeclHandler = refuse
    parser.UnparsedEntityDeclHandler = refuse
    parser.ExternalEntityRefHandler = refuse
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = lambda data: stack[-1][2].append(data)
    parser.buffer_text = True
    parser.Parse(payload, True)
    return root


def _local(tag: str) -> str:
    return tag.rsplit(":", 1)[-1]


def find_all(tree, tag: str):
    """Every element with this tag name, at any depth (not looking inside a match)."""
    if isinstance(tree, list):
        for item in tree:
            yield from find_all(item, tag)
    elif isinstance(tree, dict):
        for key, value in tree.items():
            if key == tag:
                for item in value if isinstance(value, list) else [value]:
                    if isinstance(item, dict):
                        yield item
            else:
                yield from find_all(value, tag)


def _placemark(mark: dict) -> dict:
    """A KML Placemark as a flat record: id, name, description, lat, lon, data.<name>."""
    record = dict(mark)
    record["id"] = mark.get("@id")
    record["lat"] = record["lon"] = None
    for point in find_all(mark, "Point"):
        parts = [part for part in re.split(r"[,\s]+", _plain(point.get("coordinates")) or "") if part]
        if len(parts) >= 2:
            record["lon"], record["lat"] = parts[0], parts[1]     # KML is always lon,lat[,height]
        break
    data = {}
    for item in find_all(mark.get("ExtendedData"), "Data"):
        if item.get("@name"):
            # <value> by the book; some files (Madrid) write <Value>.
            data[item["@name"]] = _plain(item.get("value")) or _plain(item.get("Value"))
    for item in find_all(mark.get("ExtendedData"), "SimpleData"):
        if item.get("@name"):
            data[item["@name"]] = _plain(item.get("#text"))
    record["data"] = data
    return record
