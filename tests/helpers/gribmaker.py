"""Made-up GRIB2 messages for the tests of the weather maps (tests only).

Writes tiny fields in the shape NOAA's GFS files have: GRIB edition 2, a
latitude/longitude grid (template 3.0), a product of template 4.0, and the
values packed one of three ways: simple packing (5.0), complex packing (5.2)
or complex packing with spatial differencing of order 1 or 2 (5.3, what GFS
uses), optionally with a bitmap or missing values. Every number in them is
made up; no real forecast is ever written into the repository.

    message(values, ni, nj, ...) -> bytes
    idx_line(number, offset, run, what, level, time) -> str
"""

import math
import struct
from datetime import datetime, timezone


def _signed(value: int, octets: int) -> bytes:
    """GRIB2's signed numbers: a sign bit, then the size."""
    bits = octets * 8
    assert abs(value) < 1 << (bits - 1), value
    raw = abs(value) | ((1 << (bits - 1)) if value < 0 else 0)
    return raw.to_bytes(octets, "big")


def _u(value: int, octets: int) -> bytes:
    return int(value).to_bytes(octets, "big")


class _Bits:
    def __init__(self):
        self.parts: list[str] = []

    def add(self, value: int, width: int) -> None:
        if width:
            assert 0 <= value < 1 << width, (value, width)
            self.parts.append(format(value, f"0{width}b"))

    def pad(self) -> None:
        used = sum(map(len, self.parts)) % 8
        if used:
            self.parts.append("0" * (8 - used))

    def bytes(self) -> bytes:
        self.pad()
        text = "".join(self.parts)
        return int(text, 2).to_bytes(len(text) // 8, "big") if text else b""


def _section(number: int, body: bytes) -> bytes:
    return _u(len(body) + 5, 4) + bytes([number]) + body


def _angle(degrees: float) -> bytes:
    return _signed(round(degrees * 1e6), 4)


def message(values, ni: int, nj: int, *, la1: float = 90.0, lo1: float = 0.0, la2: float | None = None,
            lo2: float | None = None, di: float | None = None, dj: float | None = None, scanning: int = 0,
            discipline: int = 0, category: int = 0, number: int = 0,
            run: datetime = datetime(2026, 12, 4, 6, tzinfo=timezone.utc), hour: int = 3,
            packing: int = 3, order: int = 2, decimal: int = 1, binary: int = 0, group: int | str = 7,
            bitmap: bool = False, missing_management: int = 0, grid_template: int = 0,
            data_template: int | None = None) -> bytes:
    """One GRIB2 message. `values` are ni * nj numbers, row after row as the
    scanning mode says; None is a point without a value (with `bitmap`, or
    `missing_management` 1 for complex packing)."""
    values = list(values)
    assert len(values) == ni * nj
    dj = dj if dj is not None else (180.0 / (nj - 1) if nj > 1 else 1.0)
    di = di if di is not None else 360.0 / ni
    la2 = la2 if la2 is not None else (la1 - dj * (nj - 1) if scanning == 0 else la1 + dj * (nj - 1))
    lo2 = lo2 if lo2 is not None else lo1 + di * (ni - 1)

    present = [value for value in values if value is not None]
    if bitmap:
        packed_values = present
    else:
        assert missing_management or len(present) == len(values)
        packed_values = values

    factor = 10.0 ** decimal / 2.0 ** binary
    scaled = [None if value is None else round(value * factor) for value in packed_values]
    known = [value for value in scaled if value is not None] or [0]
    reference = min(known)
    ints = [None if value is None else value - reference for value in scaled]

    # R is in the scaled units times 2^E: Y = (R + X * 2^E) / 10^D, with X = scaled - reference.
    head = struct.pack(">f", float(reference * 2.0 ** binary)) + _signed(binary, 2) + _signed(decimal, 2)

    if packing == 0:
        assert all(value is not None for value in ints)
        nbits = max(ints).bit_length() if ints else 0
        bits = _Bits()
        for value in ints:
            bits.add(value, nbits)
        five = _u(len(ints), 4) + _u(0, 2) + head + bytes([nbits, 0])
        seven = bits.bytes()
    else:
        five, seven = _complex(ints, head, packing, order, group, missing_management)
    if data_template is not None:
        five = five[:4] + _u(data_template, 2) + five[6:]

    body1 = (_u(7, 2) + _u(0, 2) + bytes([2, 1, 1]) + _u(run.year, 2)
             + bytes([run.month, run.day, run.hour, run.minute, run.second, 0, 1]))
    body3 = (bytes([0]) + _u(ni * nj, 4) + bytes([0, 0]) + _u(grid_template, 2)
             + bytes([6, 0]) + _u(0, 4) + bytes([0]) + _u(0, 4) + bytes([0]) + _u(0, 4)
             + _u(ni, 4) + _u(nj, 4) + _u(0, 4) + _u(0xFFFFFFFF, 4)
             + _angle(la1) + _angle(lo1 % 360.0) + bytes([48]) + _angle(la2) + _angle(lo2 % 360.0)
             + _u(round(di * 1e6), 4) + _u(round(dj * 1e6), 4) + bytes([scanning]))
    body4 = (_u(0, 2) + _u(0, 2) + bytes([category, number, 2, 0, 96]) + _u(0, 2) + bytes([0, 1])
             + _u(hour, 4) + bytes([103, 0]) + _u(2, 4) + bytes([255, 0]) + _u(0, 4))
    if bitmap:
        flags = _Bits()
        for value in values:
            flags.add(0 if value is None else 1, 1)
        body6 = bytes([0]) + flags.bytes()
    else:
        body6 = bytes([255])
    sections = (_section(1, body1) + _section(3, body3) + _section(4, body4) + _section(5, five)
                + _section(6, body6) + _section(7, seven))
    total = 16 + len(sections) + 4
    return b"GRIB" + b"\0\0" + bytes([discipline, 2]) + _u(total, 8) + sections + b"7777"


def _complex(ints, head: bytes, packing: int, order: int, group: int, missing_management: int):
    """Sections 5 and 7 bodies of complex packing (5.2) or with spatial differencing (5.3)."""
    missing = [value is None for value in ints]
    work = [value for value in ints if value is not None]
    firsts: list[int] = []
    minimum = 0
    if packing == 3:
        assert not any(missing), "the made-up 5.3 fields have no missing values"
        firsts = work[:order]
        if order == 1:
            diffs = [work[k] - work[k - 1] for k in range(1, len(work))]
        else:
            diffs = [work[k] - 2 * work[k - 1] + work[k - 2] for k in range(2, len(work))]
        minimum = min(diffs) if diffs else 0
        stored = [0] * order + [value - minimum for value in diffs]
    else:
        stored = list(ints)

    if group == "runs":
        # Each run of equal values one group (at most 65,535 long): a smooth field packs into a few kilobytes.
        groups, at = [], 0
        while at < len(stored):
            end = at + 1
            while end < len(stored) and stored[end] == stored[at] and end - at < 65535:
                end += 1
            groups.append(stored[at:end])
            at = end
    else:
        groups = [stored[k:k + group] for k in range(0, len(stored), group)]
    refs, widths, lengths = [], [], []
    for chunk in groups:
        real = [value for value in chunk if value is not None]
        if not real:
            refs.append(None)
            widths.append(0)
        else:
            low = min(real)
            refs.append(low)
            top = max(real) - low
            width = top.bit_length()
            if missing_management:
                width = (top + 1).bit_length()        # all ones is kept for "missing", in every group
            widths.append(width)
        lengths.append(len(chunk))
    nbits = max([ref for ref in refs if ref is not None] + [0]).bit_length()
    if missing_management and any(ref is None for ref in refs):
        nbits = max(nbits, 1)
        if any(ref is not None and ref == (1 << nbits) - 1 for ref in refs):
            nbits += 1
    refs = [(1 << nbits) - 1 if ref is None else ref for ref in refs]
    width_ref = min(widths)
    width_bits = max(width - width_ref for width in widths).bit_length()
    length_ref = min(lengths[:-1]) if len(lengths) > 1 else lengths[0]
    scaled_lengths = [length - length_ref for length in lengths[:-1]] + [0]
    length_bits = max(scaled_lengths).bit_length()

    bits = _Bits()
    if packing == 3:
        octets = max(1, math.ceil((max(abs(value) for value in firsts + [minimum]).bit_length() + 1) / 8))
        extras = b"".join(_signed(value, octets) for value in firsts + [minimum])
        for byte in extras:
            bits.add(byte, 8)
    for ref in refs:
        bits.add(ref, nbits)
    bits.pad()
    for width in widths:
        bits.add(width - width_ref, width_bits)
    bits.pad()
    for length in scaled_lengths:
        bits.add(length, length_bits)
    bits.pad()
    for chunk, ref, width in zip(groups, refs, widths):
        for value in chunk:
            bits.add((1 << width) - 1 if value is None else value - ref, width)
    five = (_u(len(work) if packing == 3 else len(ints), 4) + _u(packing, 2) + head + bytes([nbits, 0])
            + bytes([1, missing_management]) + _u(0, 4) + _u(0, 4) + _u(len(groups), 4)
            + bytes([width_ref, width_bits]) + _u(length_ref, 4) + bytes([1]) + _u(lengths[-1], 4)
            + bytes([length_bits]))
    if packing == 3:
        five += bytes([order, octets])
    return five, bits.bytes()


def idx_line(number: int, offset: int, run: datetime, what: str, level: str, time: str) -> str:
    """One line of a made-up .idx file, as NOAA writes them."""
    return f"{number}:{offset}:d={run:%Y%m%d%H}:{what}:{level}:{time}:\n"
