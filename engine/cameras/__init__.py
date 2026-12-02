"""Cameras: free, public, official cameras shown as markers on the map.

What is where (read engine/cameras/README.md before adding a source):

  model.py     the Camera record every source produces
  base.py      the CameraSource interface, and the one polite way to download
  generic.py   one connector for plain lists (JSON, GeoJSON, CSV, KML, XML),
               driven by a short description per source
  store.py     CameraStore: caches the lists on disk, refreshes them rarely,
               and answers "which cameras are in this box / near this point"
  links.py     which links are safe to offer (the link-only cameras)
  sources/     one small file per source; found automatically

Nothing in this package contacts anything until CameraStore.start() is called
(the cameras layer switched on), and then only the hosts each source declares.
No pictures are ever downloaded or stored here: the window loads a picture
straight from its owner.
"""

from .base import Busy, CameraSource, SourceError
from .generic import GenericSource
from .model import KINDS, MODES, Camera, camera_id
from .sources import all_sources
from .store import CameraStore

__all__ = [
    "Busy", "Camera", "CameraSource", "CameraStore", "GenericSource", "KINDS", "MODES",
    "SourceError", "all_sources", "camera_id",
]
