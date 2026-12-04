"""A small GRIB2 reader: just enough for the weather maps' forecast fields.

The weather maps (docs/ARCHITECTURE.md, "Weather maps") need two fields of
NOAA's GFS forecast: the temperature 2 m above the ground and the rain rate.
They arrive as GRIB2 messages, one per field. Rather than add numpy and a
GRIB library to the engine, this file reads the few parts of GRIB2 those
messages use, in plain Python:

  * edition 2 only, one message at a time;
  * grid template 3.0 (a latitude/longitude grid), scanning mode 0 or 64;
  * data templates 5.0 (simple packing), 5.2 (complex packing) and 5.3
    (complex packing with spatial differencing of order 1 or 2), which is
    what GFS uses; with or without a bitmap (section 6).

Anything else is refused with Grib2Error. Nothing here touches the network
or the disk.

    message = read(data)                    # the first message in `data`
    message.category, message.number        # what the field is
    field_bytes(message, convert)           # one byte per point, convert(value) -> 0..255

Decoding a whole 0.25-degree field (1,038,240 points) takes about a third of
a second on the owner's PC: the engine runs it in a worker thread.
"""

import struct
from dataclasses import dataclass
from datetime import datetime, timezone
from itertools import accumulate

MISSING_ANGLE = 0xFFFFFFFF
CHUNK = 256                     # values unpacked from one integer at a time
TABLE_MOST = 1 << 21            # the largest packed number a lookup table is made for


class Grib2Error(ValueError):
    """The data is not a GRIB2 message this reader can read."""


@dataclass
class Message:
    discipline: int
    category: int
    number: int
    reference_time: int          # Unix seconds (UTC)
    ni: int                      # points along a row
    nj: int                      # rows
    la1: float                   # latitude of the first point, degrees
    lo1: float
    la2: float
    lo2: float
    di: float                    # degrees between points along a row
    dj: float
    scanning: int
    points: int                  # points in the grid
    template: int                # data representation template (0, 2 or 3)
    section5: bytes
    bitmap: bytes | None         # one bit per point (1: has a value), or None: every point has one
    data: bytes                  # section 7, after its five-byte head


def _signed(raw: int, bits: int) -> int:
    """GRIB2 writes signed numbers as a sign bit and a size."""
    top = 1 << (bits - 1)
    return -(raw & (top - 1)) if raw & top else raw


def _u(data: bytes, at: int, size: int) -> int:
    return int.from_bytes(data[at:at + size], "big")


def _angle(raw: int, unit: float) -> float:
    return _signed(raw, 32) * unit


def read(data: bytes) -> Message:
    """The first GRIB2 message in `data`. Raises Grib2Error."""
    if len(data) < 16 or data[:4] != b"GRIB":
        raise Grib2Error("not a GRIB message")
    if data[7] != 2:
        raise Grib2Error(f"GRIB edition {data[7]}, not 2")
    total = _u(data, 8, 8)
    if total > len(data) or total < 16 + 4:
        raise Grib2Error("the message is cut short")
    if data[total - 4:total] != b"7777":
        raise Grib2Error("the message does not end with 7777")
    discipline = data[6]
    at = 16
    sections: dict[int, bytes] = {}
    while at < total - 4:
        if at + 5 > total:
            raise Grib2Error("a section is cut short")
        length, number = _u(data, at, 4), data[at + 4]
        if length < 5 or at + length > total - 4:
            raise Grib2Error(f"section {number} has a wrong length")
        if number in sections and number != 2:
            raise Grib2Error("more than one field in the message")   # GFS sends one field per message
        sections[number] = data[at:at + length]
        at += length
    for number in (1, 3, 4, 5, 6, 7):
        if number not in sections:
            raise Grib2Error(f"section {number} is missing")

    one = sections[1]
    if len(one) < 19:
        raise Grib2Error("section 1 is too short")
    try:
        when = datetime(_u(one, 12, 2), one[14], one[15], one[16], one[17], one[18], tzinfo=timezone.utc)
    except ValueError:
        raise Grib2Error("the reference time is not a date") from None

    three = sections[3]
    if len(three) < 72:
        raise Grib2Error("section 3 is too short")
    if three[5] != 0:
        raise Grib2Error("the grid is not given by a template")
    template3 = _u(three, 12, 2)
    if template3 != 0:
        raise Grib2Error(f"grid template 3.{template3} is not read")
    if three[10] != 0:
        raise Grib2Error("grids with a list of row lengths are not read")
    points = _u(three, 6, 4)
    ni, nj = _u(three, 30, 4), _u(three, 34, 4)
    basic, subdivisions = _u(three, 38, 4), _u(three, 42, 4)
    unit = 1e-6 if basic in (0, MISSING_ANGLE) or subdivisions in (0, MISSING_ANGLE) else basic / subdivisions
    la1, lo1 = _angle(_u(three, 46, 4), unit), _angle(_u(three, 50, 4), unit)
    la2, lo2 = _angle(_u(three, 55, 4), unit), _angle(_u(three, 59, 4), unit)
    di, dj = _u(three, 63, 4) * unit, _u(three, 67, 4) * unit
    scanning = three[71]
    if scanning not in (0, 64):
        raise Grib2Error(f"scanning mode {scanning} is not read")
    if ni * nj != points or ni == 0 or nj == 0:
        raise Grib2Error("the grid's size does not add up")

    four = sections[4]
    if len(four) < 11:
        raise Grib2Error("section 4 is too short")
    template4 = _u(four, 7, 2)
    if template4 > 15:
        raise Grib2Error(f"product template 4.{template4} is not read")

    five = sections[5]
    if len(five) < 21:
        raise Grib2Error("section 5 is too short")
    template5 = _u(five, 9, 2)
    if template5 not in (0, 2, 3):
        raise Grib2Error(f"data template 5.{template5} is not read")
    if template5 == 2 and len(five) < 47 or template5 == 3 and len(five) < 49:
        raise Grib2Error("section 5 is too short")

    six = sections[6]
    if len(six) < 6:
        raise Grib2Error("section 6 is too short")
    if six[5] == 255:
        bitmap = None
    elif six[5] == 0:
        bitmap = bytes(six[6:])
        if len(bitmap) * 8 < points:
            raise Grib2Error("the bitmap is too short")
    else:
        raise Grib2Error("a bitmap defined elsewhere is not read")

    return Message(discipline=discipline, category=four[9], number=four[10],
                   reference_time=int(when.timestamp()), ni=ni, nj=nj, la1=la1, lo1=lo1, la2=la2, lo2=lo2,
                   di=di, dj=dj, scanning=scanning, points=points, template=template5,
                   section5=bytes(five), bitmap=bitmap, data=bytes(sections[7][5:]))


def read_bits(data: bytes, start: int, width: int, count: int) -> list[int]:
    """`count` numbers of `width` bits each, packed one after another from bit `start`."""
    if count <= 0:
        return []
    if width == 0:
        return [0] * count
    if start + width * count > len(data) * 8:
        raise Grib2Error("the packed data is cut short")
    mask = (1 << width) - 1
    out: list[int] = []
    done = 0
    while done < count:
        n = min(CHUNK, count - done)
        first = start + done * width
        last = first + n * width                      # one past the last bit
        lo, hi = first >> 3, (last + 7) >> 3
        chunk = int.from_bytes(data[lo:hi], "big") >> ((hi << 3) - last)
        out.extend([(chunk >> shift) & mask for shift in range((n - 1) * width, -1, -width)])
        done += n
    return out


def _complex(message: Message) -> tuple[list[int], bytearray | None]:
    """The scaled whole numbers of templates 5.2 and 5.3, and which of them are missing."""
    five, data = message.section5, message.data
    nbits = five[19]
    missing_management = five[22]
    groups = _u(five, 31, 4)
    width_ref, width_bits = five[35], five[36]
    length_ref, length_step = _u(five, 37, 4), five[41]
    last_length, length_bits = _u(five, 42, 4), five[46]
    order = octets = 0
    if message.template == 3:
        order, octets = five[47], five[48]
        if order not in (1, 2):
            raise Grib2Error(f"spatial differencing of order {order} is not read")
        if octets == 0:
            raise Grib2Error("spatial differencing without its first values")
    if missing_management not in (0, 1, 2):
        raise Grib2Error("this way of marking missing values is not read")
    if groups == 0:
        raise Grib2Error("no groups")

    at = 0                                            # in bits
    firsts: list[int] = []
    minimum = 0
    if order:
        bits = octets * 8
        for _ in range(order):
            firsts.append(_signed(_u(data, at // 8, octets), bits))
            at += bits
        minimum = _signed(_u(data, at // 8, octets), bits)
        at += bits

    def padded(bits_used: int) -> int:
        return (bits_used + 7) // 8 * 8

    references = read_bits(data, at, nbits, groups)
    at += padded(nbits * groups)
    widths = [width + width_ref for width in read_bits(data, at, width_bits, groups)]
    at += padded(width_bits * groups)
    lengths = [length * length_step + length_ref for length in read_bits(data, at, length_bits, groups)]
    at += padded(length_bits * groups)
    lengths[-1] = last_length
    wanted = message.points if message.bitmap is None else _present(message)
    if sum(lengths) != wanted:
        raise Grib2Error("the groups do not add up to the field")
    if at + sum(width * length for width, length in zip(widths, lengths)) > len(data) * 8:
        raise Grib2Error("the packed data is cut short")

    values: list[int] = []
    missing: bytearray | None = bytearray(wanted) if missing_management else None
    extend = values.extend
    for reference, width, length in zip(references, widths, lengths):
        if width == 0:
            extend([reference] * length)
        else:
            extend([reference + value for value in read_bits(data, at, width, length)])
        if missing is not None:
            first = len(values) - length
            if width == 0:
                if reference == (1 << nbits) - 1 or missing_management == 2 and reference == (1 << nbits) - 2:
                    missing[first:first + length] = b"\x01" * length
            else:
                top = (1 << width) - 1
                for k in range(length):
                    raw = values[first + k] - reference
                    if raw == top or missing_management == 2 and raw == top - 1:
                        missing[first + k] = 1
        at += width * length

    if order:
        if missing is not None:
            kept = [value for value, gone in zip(values, missing) if not gone]
        else:
            kept = values
        kept = _undifference(kept, order, firsts, minimum)
        if missing is not None:
            filled = iter(kept)
            values = [0 if gone else next(filled) for gone in missing]
        else:
            values = kept
    return values, missing


def _undifference(values: list[int], order: int, firsts: list[int], minimum: int) -> list[int]:
    """Spatial differencing taken back: the original scaled numbers."""
    if not values:
        return values
    if order == 1:
        steps = [firsts[0]] + [value + minimum for value in values[1:]]
        return list(accumulate(steps))
    if len(values) == 1:
        return [firsts[0]]
    # Order 2: each value is the change of the change. The changes first, then the values.
    changes = list(accumulate([firsts[1] - firsts[0]] + [value + minimum for value in values[2:]]))
    return list(accumulate([firsts[0]] + changes))


def _present(message: Message) -> int:
    """How many points the bitmap gives a value."""
    bitmap = message.bitmap
    full, rest = divmod(message.points, 8)
    count = sum(bin(byte).count("1") for byte in bitmap[:full])
    if rest:
        count += bin(bitmap[full] >> (8 - rest)).count("1")
    return count


def _scaled(message: Message) -> tuple[list[int], bytearray | None, float, int, int]:
    """(the scaled whole numbers of the points that have a value, which are missing, R, E, D)."""
    five = message.section5
    reference = struct.unpack(">f", five[11:15])[0]
    binary, decimal = _signed(_u(five, 15, 2), 16), _signed(_u(five, 17, 2), 16)
    if message.template == 0:
        nbits = five[19]
        count = message.points if message.bitmap is None else _present(message)
        values = read_bits(message.data, 0, nbits, count)
        missing = None
    else:
        values, missing = _complex(message)
    return values, missing, reference, binary, decimal


def field_bytes(message: Message, convert) -> bytes:
    """One byte per point of the grid, in the file's own order: `convert(value)`
    (a whole number 0 to 255) for each point that has a value, 0 for the others.

    `convert` is called once per different packed number, not once per point,
    whenever the packed numbers are few enough for a table."""
    values, missing, reference, binary, decimal = _scaled(message)
    scale = 2.0 ** binary
    divide = 10.0 ** decimal

    def value_of(packed: int) -> int:
        byte = int(convert((reference + packed * scale) / divide))
        return 0 if byte < 0 else 255 if byte > 255 else byte

    if values:
        low, high = min(values), max(values)
    else:
        low = high = 0
    if low >= 0 and high < TABLE_MOST:
        table = bytes(value_of(packed) for packed in range(high + 1))
        out = bytes(map(table.__getitem__, values))
    else:
        out = bytes(value_of(packed) for packed in values)
    if missing is not None:
        out = bytes(0 if gone else byte for byte, gone in zip(out, missing))
    if message.bitmap is None:
        return out
    # Spread the values over the points the bitmap marks; the others are 0.
    full = bytearray(message.points)
    bitmap, filled = message.bitmap, iter(out)
    for point in range(message.points):
        if bitmap[point >> 3] & (0x80 >> (point & 7)):
            full[point] = next(filled)
    return bytes(full)


def field_values(message: Message) -> list[float | None]:
    """Every point's value (None where there is none). Slow on a large grid: for tests and checks."""
    values, missing, reference, binary, decimal = _scaled(message)
    scale, divide = 2.0 ** binary, 10.0 ** decimal
    present = [None if missing is not None and missing[k] else (reference + value * scale) / divide
               for k, value in enumerate(values)]
    if message.bitmap is None:
        return present
    out: list[float | None] = [None] * message.points
    filled = iter(present)
    for point in range(message.points):
        if message.bitmap[point >> 3] & (0x80 >> (point & 7)):
            out[point] = next(filled)
    return out
