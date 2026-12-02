"""Madrid: the city's traffic cameras (Ayuntamiento de Madrid).

Free, no key, CC BY 4.0. 357 cameras, a new picture every few minutes.

Checked live on 1 December 2026: the list answered (HTTP 200, 239 kB, 357
placemarks, Access-Control-Allow-Origin *), and one picture came back as a
JPEG that was 9 minutes old.

The list is KML. The number and the name are in ExtendedData, the picture
address is inside the description (a scrap of HTML, with a "?v=" counter that
is left off here):

    <Placemark>
      <description>&lt;div align=center&gt;&lt;img src=https://informo.madrid.es/cameras/Camara06303.jpg?v=78763
          width=300 height=220/&gt;&lt;br/&gt;PLAZA DE CASTILLA (NORTE)&lt;/div&gt;</description>
      <ExtendedData>
        <Data name="Numero"><Value>06303</Value></Data>
        <Data name="Nombre"><Value>PLAZA DE CASTILLA (NORTE)</Value></Data>
      </ExtendedData>
      <Point><coordinates>-3.68894207537291,40.466063829633,10 </coordinates></Point>
    </Placemark>

Their <Value> has a capital V, which the generic "data.<name>" does not read,
so the name is taken by its place (the second Data), with the description as
the fallback. The number comes from the picture's file name.
"""

MADRID = {
    "id": "es-madrid",
    "label": "Madrid traffic cameras",
    "credit": "Ayuntamiento de Madrid",
    "link": "https://datos.madrid.es/",
    "licence": "CC BY 4.0",
    "default_on": True,
    "hosts": ["informo.madrid.es"],
    "list_max_age": 24 * 3600,

    "urls": ["https://informo.madrid.es/informo/tmadrid/CCTV.kml"],
    "max_bytes": 4 * 1024 * 1024,

    "format": "kml",
    "fields": {
        "id": {"from": "description", "regex": r"/cameras/Camara(\d+)\.jpg"},
        "name": ["ExtendedData.Data.1.Value", "data.Nombre",
                 {"from": "description", "regex": r"<br\s*/?>\s*([^<]+?)\s*</div>"}],
        "url": {"from": "description", "regex": r"src=(https://informo\.madrid\.es/cameras/Camara\d+\.jpg)"},
    },
    "bounds": [-4.0, 40.2, -3.4, 40.7],

    "kind": "city",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [MADRID]
