"""Feeds. `make_sources` turns the --source flag into the list of sources to run."""

from ..keys import Keys
from ..world import World
from .adsbfi import AdsbFi
from .base import Source
from .digitraffic import Digitraffic
from .fake import FakeSource, PlaneFleet, ShipFleet
from .openwaters import OpenWaters

SOURCE_CHOICES = ("live", "fake", "none")


def make_sources(choice: str, world: World, seed: int, keys: Keys | None = None) -> list[Source]:
    """Nothing here contacts anything: a source only starts with its layer.
    The Open Waters token, if the user has one, comes from `keys`."""
    if choice == "none":
        return []
    if choice == "fake":
        return [
            FakeSource(world, "fake-ships", "Test ships", "ships", ShipFleet, seed),
            FakeSource(world, "fake-planes", "Test planes", "planes", PlaneFleet, seed),
        ]
    if choice == "live":
        return [
            # Ships: the world-wide feed, and Finland's own for the Baltic around it.
            OpenWaters(world, token=keys.get("openwaters_token") if keys is not None else None),
            Digitraffic(world),
            AdsbFi(world),
        ]
    raise ValueError(f"unknown source: {choice}")
