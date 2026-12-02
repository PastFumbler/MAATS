"""Compass words to degrees, for the sources that say which way a camera looks.

Not a source (the name starts with "_", so it is not looked at for SOURCES).
"""

from dataclasses import replace

_POINTS = {"n": 0.0, "ne": 45.0, "e": 90.0, "se": 135.0, "s": 180.0, "sw": 225.0, "w": 270.0, "nw": 315.0}


def bearing(words) -> float | None:
    """ "N", "N-E", "NorthEast", "south west" as degrees; None for anything else."""
    if not isinstance(words, str):
        return None
    short = words.lower().replace("-", "").replace(" ", "")
    for long_word, letter in (("north", "n"), ("south", "s"), ("east", "e"), ("west", "w")):
        short = short.replace(long_word, letter)
    return _POINTS.get(short)


def with_bearing(camera, record, sub):
    """A tidy function: fill in the bearing from the direction words."""
    return replace(camera, bearing=bearing(camera.direction))
