"""Luxembourg: the motorway cameras of CITA (Administration des Ponts et Chaussées).

Free, no key. 94 cameras on the motorways (96 in the file, two of them
commented out by CITA), a new picture about every minute.

The open licence (CC0) covers the LIST of cameras, not clearly the pictures,
so MAATS does not show the picture itself: each marker is a link to CITA's
own small viewer page for that camera, opened in the user's browser. (If
MAATS ever gets a mode that shows an owner's page in a frame, this is the
source for it: change "mode" and declare www.cita.lu as the media host.)

Checked live on 1 December 2026: the list answered (HTTP 200, 67 kB, 94
placemarks in use), and the viewer page of camera 3 answered with a small page
holding one picture and its time, 1 minute old.

The list is KML:

    <Placemark id="camera_3">
      <name>A6 - Camera 3</name>
      <description><![CDATA[<iframe class="cam-frame" src="https://www.cita.lu/webcam/map/3"
          height="245" width="270" scrolling="no" ></iframe>]]></description>
      <Point><coordinates>5.921276000000001,49.63694099999999,0</coordinates></Point>
    </Placemark>

The file was last changed in August 2025, so a week between fetches is plenty.
"""

LUXEMBOURG = {
    "id": "lu",
    "label": "Luxembourg motorway cameras (CITA)",
    "credit": "CITA / Administration des Ponts et Chaussées",
    "link": "https://www.cita.lu/",
    "licence": "CC0 for the list of cameras; the pictures stay on CITA's own page",
    "default_on": True,
    "hosts": ["www.cita.lu"],
    "media_hosts": [],                     # nothing is loaded by the window
    "list_max_age": 7 * 24 * 3600,

    "urls": ["https://www.cita.lu/kml/cameras.kml"],
    "max_bytes": 2 * 1024 * 1024,

    "format": "kml",
    "fields": {
        "id": {"from": "id", "regex": r"^camera_(\d+)$"},
        "name": "name",
        "url": {"from": "description", "regex": r'src="(https://www\.cita\.lu/webcam/map/\d+)"'},
    },
    "bounds": [5.6, 49.3, 6.6, 50.3],

    "kind": "road",
    "mode": "link",
}

SOURCES = [LUXEMBOURG]
