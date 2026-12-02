"""Plain helpers for AIS, the radio system ships report themselves with.

Every ship source (Open Waters, Digitraffic, ...) gets the same raw material:
an MMSI number, a ship-type number, a navigational-status number, and values
that use special numbers for "not available" (speed 102.3, course 360, heading
511, latitude 91, longitude 181). These functions turn that into what MAATS
shows. They are pure: no network, no clock, no state.

Units: every function here takes values already decoded to everyday units
(knots, degrees, metres), which is how the JSON feeds deliver them. Nothing
here reads raw radio sentences.
"""

import json
import math
import re
from functools import cache
from pathlib import Path

from ..protocol import SHIP_FILTER_TEXT_MOST, SHIP_TYPE_GROUPS

_DATA = Path(__file__).resolve().parent.parent / "data"

# ----------------------------------------------------------------- numbers


# Values beyond these are a transmitter set up wrongly, not a ship. Seen live on
# 1 December 2026: a cargo ship "doing" 84 knots, a tug 1,022 metres long.
MAX_SPEED_KN = 70.0      # the fastest ferries do about 58
MAX_LENGTH_M = 500.0     # the longest ship ever built was 458 m
MAX_BEAM_M = 100.0


def _number(value) -> float | None:
    """The value as a real, finite number, or None (True and False are not numbers)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def speed_kn(raw) -> float | None:
    """Speed over ground in knots, or None. AIS sends 102.3 for "not available"
    and 102.2 for "102.2 or faster". No ship does that, or anything over
    MAX_SPEED_KN: such values are sent by mistake, and the map would send the
    ship flying."""
    value = _number(raw)
    if value is None or value < 0 or value > MAX_SPEED_KN:
        return None
    return round(value, 1)


def course_deg(raw) -> float | None:
    """Course over ground, 0 up to 360 degrees, or None. AIS sends 360 for "not available"."""
    value = _number(raw)
    if value is None or value < 0 or value >= 360:
        return None
    return round(value, 1)


def heading_deg(raw) -> float | None:
    """Where the bow points, 0 to 359 degrees, or None. AIS sends 511 for "not available"."""
    value = _number(raw)
    if value is None or value < 0 or value >= 360:
        return None
    return float(round(value))


def valid_position(lat, lon) -> bool:
    """True for a usable position. AIS sends latitude 91 and longitude 181 for
    "not available", and a receiver without a fix reports exactly 0, 0."""
    lat, lon = _number(lat), _number(lon)
    if lat is None or lon is None:
        return False
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return False
    return not (abs(lat) < 1e-4 and abs(lon) < 1e-4)


def draught_m(raw) -> float | None:
    """Draught in metres, or None. AIS sends 0 for "not available"; 25.5 is the most it can say."""
    value = _number(raw)
    if value is None or value <= 0 or value > 25.5:
        return None
    return round(value, 1)


def length_beam(to_bow, to_stern, to_port, to_starboard) -> tuple[float | None, float | None]:
    """(length, beam) in metres from the four distances between the ship's
    antenna and its bow, stern and sides. A side that is not reported is 0, and
    then that measure is unknown (None); so is one too large to be a ship."""
    def total(first, second, most):
        first, second = _number(first), _number(second)
        if first is None or second is None or first < 0 or second < 0:
            return None
        return plausible_size(first + second, most)
    return total(to_bow, to_stern, MAX_LENGTH_M), total(to_port, to_starboard, MAX_BEAM_M)


def plausible_size(raw, most: float = MAX_LENGTH_M) -> float | None:
    """A length or beam in metres, or None when it is missing, zero or too
    large to be a ship."""
    value = _number(raw)
    return value if value is not None and 0 < value <= most else None


def rate_of_turn_text(raw, speed: float | None = None) -> str | None:
    """The AIS rate-of-turn number (-128 to 127) as words, or None when the
    ship does not report it. The number is not degrees: it is 4.733 times the
    square root of degrees per minute.

    127 means "turning, and this ship has no turn indicator to say how fast".
    Many ships without one send it all the time, at anchor too, so it is said
    as that and no more, and left out for a ship that is hardly moving
    (`speed` in knots, when known)."""
    value = _number(raw)
    if value is None or not -127 <= value <= 127:
        return None
    side = "to starboard" if value > 0 else "to port"
    if abs(value) == 127:
        if speed is not None and speed < 1.0:
            return None
        return f"Turning {side} (no turn indicator)"
    per_minute = (abs(value) / 4.733) ** 2
    if per_minute < 0.5:
        return "Not turning"
    return f"{per_minute:.0f}°/min {side}"


def eta_text(month, day, hour, minute) -> str | None:
    """A ship's own estimated arrival as "12 Aug 14:30 UTC", or None. AIS sends
    no year, and uses month 0, day 0, hour 24 and minute 60 for "not available"."""
    parts = [_number(part) for part in (month, day, hour, minute)]
    if None in parts:
        return None
    month, day, hour, minute = (int(part) for part in parts)
    if not (1 <= month <= 12 and 1 <= day <= 31):
        return None
    months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    if not (0 <= hour <= 23):
        return f"{day} {months[month - 1]}"
    if not (0 <= minute <= 59):
        minute = 0
    return f"{day} {months[month - 1]} {hour:02d}:{minute:02d} UTC"


def valid_imo(number) -> bool:
    """True for a real IMO ship number: seven digits whose last digit checks the first six."""
    if isinstance(number, str) and number.isdigit():
        number = int(number)
    if isinstance(number, bool) or not isinstance(number, int) or not 1000000 <= number <= 9999999:
        return False
    digits = [int(d) for d in str(number)]
    return sum(d * weight for d, weight in zip(digits, range(7, 1, -1))) % 10 == digits[6]


# -------------------------------------------------------------------- text

_SPACES = re.compile(r"\s+")
# Junk some feeds append ("EEKND????0", "SYDBORG??0"): question marks, and a
# digit or two after them, at the very end. One "?" alone is kept.
_JUNK_END = re.compile(r"(?:\?{2,}[0-9]{0,2}|\?+[0-9]{1,2})$")


def clean_text(s) -> str | None:
    """A name, call sign or destination as sent, tidied: AIS pads with "@" and
    spaces, and some transmitters send rubbish. None when nothing is left."""
    if not isinstance(s, str):
        return None
    s = s.split("@", 1)[0]                       # everything after the padding is noise
    s = "".join(c if c.isprintable() else " " for c in s)
    s = _SPACES.sub(" ", s).strip()
    # A field that was never filled in: only dots, dashes, zeros or question marks.
    if not s.strip(".-_?*0 "):
        return None
    # Junk at the end ("EEKND????0"): cut, when a letter is left before it
    # (added by the fixer: the same ship's row flipped between "EEKND" and "EEKND????0").
    cut = _JUNK_END.sub("", s).rstrip()
    if cut != s and re.search(r"[A-Za-z]", cut):
        s = cut
    return s


def registry_text(raw) -> str | None:
    """Where a ship is registered, as a register writes it ("The Bahamas"),
    tidied and cut to what the ship filter takes (80 characters); None when
    not given. Never worked out from the MMSI: that is the flag."""
    text = clean_text(raw)
    return text[:SHIP_FILTER_TEXT_MOST].rstrip() if text else None


# -------------------------------------------------------------------- MMSI


def _mmsi_digits(m) -> str | None:
    """The MMSI as nine digits, or None if it cannot be one."""
    if isinstance(m, bool):
        return None
    if isinstance(m, int):
        return f"{m:09d}" if 0 < m <= 999999999 else None
    if isinstance(m, str) and len(m) == 9 and m.isdigit():
        return m
    return None


def mmsi_kind(m) -> str | None:
    """What kind of station an MMSI belongs to, by its leading digits:
    "ship", "coast" (a shore station), "group" (several ships called at once),
    "aircraft" (search and rescue), "aid" (a buoy or lighthouse), "craft" (a
    boat belonging to a ship), "handheld" (a portable radio), "beacon" (a
    distress transmitter), or None for a number that is no MMSI at all."""
    digits = _mmsi_digits(m)
    if digits is None:
        return None
    if digits.startswith("00"):
        return "coast"
    if digits.startswith("0"):
        return "group"
    if digits.startswith("111"):
        return "aircraft"
    if digits.startswith(("970", "972", "974")):
        return "beacon"
    if digits.startswith("99"):
        return "aid"
    if digits.startswith("98"):
        return "craft"
    if digits.startswith("8"):
        return "handheld"
    if digits[0] in "234567" and 201 <= int(digits[:3]) <= 775:
        return "ship"
    return None


def valid_mmsi(m) -> bool:
    """True for the MMSI of a ship (nine digits starting with a country number
    from 201 to 775). Shore stations, buoys, aircraft and test numbers are not ships."""
    return mmsi_kind(m) == "ship"


@cache
def _mid_table() -> dict[str, list[str]]:
    """Country number -> [two-letter country code, country name] (the ITU's "MID" list)."""
    return json.loads((_DATA / "mid.json").read_text(encoding="utf-8"))


def _mid_of(m) -> str | None:
    """The three digits of an MMSI that name the country, wherever they sit."""
    digits, kind = _mmsi_digits(m), mmsi_kind(m)
    if kind is None or kind == "beacon":
        return None
    skip = {"ship": 0, "group": 1, "handheld": 1, "coast": 2, "aid": 2, "craft": 2, "aircraft": 3}
    start = skip[kind]
    return digits[start:start + 3]


def flag_of(mmsi) -> str | None:
    """The country a ship is registered in, by name, from its MMSI. None if unknown."""
    entry = _mid_table().get(_mid_of(mmsi) or "")
    return entry[1] if entry else None


def flag_code(mmsi) -> str | None:
    """The same country as a two-letter code ("FI"), for a flag picture. None if unknown."""
    entry = _mid_table().get(_mid_of(mmsi) or "")
    return entry[0] if entry else None


# --------------------------------------------------------------- ship type

# The first digit of the two-digit AIS ship-type number names the group; in
# these groups the second digit says what dangerous cargo is carried, if any.
_TYPE_GROUPS = {2: "Wing-in-ground craft", 4: "High-speed craft", 6: "Passenger ship",
                7: "Cargo ship", 8: "Tanker", 9: "Other type of ship"}
_HAZARD = {1: "A", 2: "B", 3: "C", 4: "D"}
_TYPE_SINGLE = {
    30: "Fishing vessel", 31: "Towing vessel", 32: "Towing vessel with a long tow",
    33: "Dredger or underwater works", 34: "Diving support vessel", 35: "Military vessel",
    36: "Sailing vessel", 37: "Pleasure craft",
    50: "Pilot vessel", 51: "Search and rescue vessel", 52: "Tug", 53: "Port tender",
    54: "Anti-pollution vessel", 55: "Law enforcement vessel", 56: "Local vessel",
    57: "Local vessel", 58: "Medical transport", 59: "Ship of a neutral state",
}
# Class codes of the contract: 0 other, 1 cargo, 2 tanker, 3 passenger,
# 4 fishing, 5 tug or service, 6 pleasure, 7 high-speed.
_CLASS_SINGLE = {30: 4, 31: 5, 32: 5, 33: 5, 34: 5, 36: 6, 37: 6}
_CLASS_GROUP = {4: 7, 5: 5, 6: 3, 7: 1, 8: 2}


def _type_number(type_no) -> int | None:
    value = _number(type_no)
    if value is None or value != int(value) or not 1 <= value <= 99:
        return None
    return int(value)


def type_number(type_no) -> int:
    """The AIS ship-type number as a ship's ITEM carries it: 1 to 99, or 0
    when it is not reported (missing, 0, not a whole number, or outside 1 to 99)."""
    return _type_number(type_no) or 0


_GROUP_OF = {number: group_id for group_id, _, numbers in SHIP_TYPE_GROUPS for number in numbers}


def type_group(type_no) -> str:
    """The id of the ship filter's type group ("cargo", "military", "none", ...)
    for an AIS ship-type number; anything not reported is "none"."""
    return _GROUP_OF[type_number(type_no)]


def ship_class(type_no) -> int:
    """The class code (0 to 7, see protocol.SHIP_CLASSES) for an AIS ship-type
    number. Anything unknown, missing or out of range is 0, "other"."""
    number = _type_number(type_no)
    if number is None:
        return 0
    if number in _CLASS_SINGLE:
        return _CLASS_SINGLE[number]
    if 30 <= number <= 39:
        return 0
    return _CLASS_GROUP.get(number // 10, 0)


def ship_type_text(type_no) -> str:
    """The AIS ship-type number in words, for example "Cargo ship" or
    "Tanker, hazard category B". An empty string when the type is not given."""
    number = _type_number(type_no)
    if number is None:
        return ""
    if number in _TYPE_SINGLE:
        return _TYPE_SINGLE[number]
    group = _TYPE_GROUPS.get(number // 10)
    if group is None:
        return ""
    hazard = _HAZARD.get(number % 10)
    return f"{group}, hazard category {hazard}" if hazard else group


# ------------------------------------------------------ navigational status

_NAV_STATUS = {
    0: "Under way using engine", 1: "At anchor", 2: "Not under command",
    3: "Restricted in her ability to manoeuvre", 4: "Constrained by her draught",
    5: "Moored", 6: "Aground", 7: "Engaged in fishing", 8: "Under way sailing",
    11: "Towing astern", 12: "Pushing ahead or towing alongside",
    14: "Distress beacon active",
}
# Statuses in which a ship stays where it is.
_STOPPED = (1, 5, 6)


def nav_status_text(n) -> str:
    """The AIS navigational-status number (0 to 15) in words. An empty string
    for "not defined" (15), the reserved numbers and anything else."""
    value = _number(n)
    if value is None or value != int(value):
        return ""
    return _NAV_STATUS.get(int(value), "")


def is_stopped(n) -> bool:
    """True when the navigational status says the ship is anchored, moored or aground."""
    value = _number(n)
    return value is not None and value in _STOPPED
