"""The camera sources, one small file each. They are found automatically.

To add a source, add a file here that sets

    SOURCES = [ ... ]

where each entry is a description dict for the generic connector (see
../generic.py) or a ready CameraSource object. Nothing else needs editing:
all_sources() imports every file in this folder (except names starting with
"_") and collects what it finds, in file-name order.

Importing a source file must not contact anything or read the data folder.
"""

import importlib
import logging
import pkgutil

from ..base import CameraSource
from ..generic import GenericSource

log = logging.getLogger(__name__)


def all_sources(strict: bool = False) -> list[CameraSource]:
    """Every camera source MAATS knows, default and opt-in alike.

    A file that cannot be loaded is skipped (and logged), so one broken
    source never takes the camera layer down; `strict` raises instead, which
    is what the tests want.
    """
    found: dict[str, CameraSource] = {}
    for info in sorted(pkgutil.iter_modules(__path__), key=lambda module: module.name):
        if info.name.startswith("_"):
            continue
        try:
            module = importlib.import_module(f"{__name__}.{info.name}")
            for entry in getattr(module, "SOURCES", []):
                source = GenericSource(entry) if isinstance(entry, dict) else entry
                if not isinstance(source, CameraSource):
                    raise TypeError(f"{info.name}: {entry!r} is not a camera source")
                if source.id in found:
                    raise ValueError(f"{info.name}: the source id {source.id!r} is used twice")
                found[source.id] = source
        except Exception:
            if strict:
                raise
            log.exception("camera source file %s could not be loaded", info.name)
    return list(found.values())
