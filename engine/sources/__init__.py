"""Feeds. `make_sources` turns the --source flag into the list of sources to run."""

from ..config import data_home
from ..world import World
from .adsbfi import AdsbFi
from .base import Source
from .digitraffic import Digitraffic
from .fake import FakeSource, PlaneFleet, ShipFleet
from .openwaters import OpenWaters, saved_token

SOURCE_CHOICES = ("live", "fake", "none")


def make_sources(choice: str, world: World, seed: int) -> list[Source]:
    """Nothing here contacts anything: a source only starts with its layer."""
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
            OpenWaters(world, token=saved_token(data_home())),
            Digitraffic(world),
            AdsbFi(world),
        ]
    raise ValueError(f"unknown source: {choice}")
