"""Spain: the DGT traffic cameras on the state roads. OPT-IN: off until switched on.

Free, no key. 1,982 cameras on Spanish state roads (not Catalonia or the
Basque Country), a new picture every few minutes.

Why it is off by default: the dataset page says "Creative Commons
Attribution", but the legal notice it links to allows reproduction without
permission only "para uso personal y privado". A person looking at pictures
straight from DGT for himself fits both, so the owner of MAATS decided the
user must switch it on himself. MAATS never stores or passes on a picture.

Checked live on 1 December 2026: the list answered (HTTP 200, 3.8 MB, 1,982
devices, all of type "camera", every picture on etraffic.dgt.es), and one
picture came back as a JPEG that was 4 minutes old. The list is published
once an hour; this source fetches it once a day.

The list is DATEX II version 3 XML. The generic reader cuts the namespace
prefixes off, so <loc:latitude> is "latitude":

    <d2:payload xsi:type="ns2:DevicePublication" lang="es" ...>
      <com:publicationTime>2026-12-01T21:00:01.605+01:00</com:publicationTime>
      <ns2:device xsi:type="fse:ExtendedDevice" id="176130" version="2">
        <ns2:typeOfDevice>camera</ns2:typeOfDevice>
        <ns2:lastUpdateOfDeviceInformation>2025-10-28T14:19:42.000+01:00</ns2:lastUpdateOfDeviceInformation>
        <ns2:pointLocation>
          <loc:supplementaryPositionalDescription>
            <loc:roadInformation>
              <loc:roadDestination>BURGOS</loc:roadDestination>      (about half have this)
              <loc:roadName>A-62</loc:roadName>
            </loc:roadInformation>
          </loc:supplementaryPositionalDescription>
          <loc:tpegPointLocation xsi:type="loc:TpegSimplePoint">
            <loc:tpegDirection>unknown</loc:tpegDirection>
            <loc:tpegSimplePointLocationType>nonLinkedPoint</loc:tpegSimplePointLocationType>
            <loc:point xsi:type="loc:TpegNonJunctionPoint">
              <loc:pointCoordinates>
                <loc:latitude>42.2624</loc:latitude>
                <loc:longitude>-3.9403</loc:longitude>
              </loc:pointCoordinates>
              <loc:_tpegNonJunctionPointExtension>
                <loc:extendedTpegNonJunctionPoint>
                  <lse:kilometerPoint>25.3</lse:kilometerPoint>
                  <lse:province>BURGOS</lse:province>
                </loc:extendedTpegNonJunctionPoint>
              </loc:_tpegNonJunctionPointExtension>
            </loc:point>
            ...
          </loc:tpegPointLocation>
        </ns2:pointLocation>
        <fse:deviceUrl>https://etraffic.dgt.es/camarasEtraffic/176130.jpg</fse:deviceUrl>
      </ns2:device>
"""

_ROAD = "pointLocation.supplementaryPositionalDescription.roadInformation"
_POINT = "pointLocation.tpegPointLocation.point"
_MORE = _POINT + "._tpegNonJunctionPointExtension.extendedTpegNonJunctionPoint"

SPAIN_DGT = {
    "id": "es-dgt",
    "label": "Spain road cameras (DGT)",
    "credit": "DGT (Dirección General de Tráfico)",
    "link": "https://nap.dgt.es/",
    "licence": "Creative Commons Attribution on the dataset page, but DGT's legal notice says "
               "personal and private use only: off until you switch it on",
    "default_on": False,                   # the owner's decision, see the top of this file
    "hosts": ["nap.dgt.es", "etraffic.dgt.es"],
    "media_hosts": ["etraffic.dgt.es"],
    "list_max_age": 24 * 3600,

    "urls": ["https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml"],
    "max_bytes": 16 * 1024 * 1024,        # the real list is just under 4 MB

    "format": "xml",
    "records": "device",
    "fields": {
        "id": "@id",
        "name": ["{%s.roadName} km {%s.kilometerPoint} ({%s.province})" % (_ROAD, _MORE, _MORE),
                 "{%s.roadName} ({%s.province})" % (_ROAD, _MORE),
                 _ROAD + ".roadName"],
        "lat": _POINT + ".pointCoordinates.latitude",
        "lon": _POINT + ".pointCoordinates.longitude",
        "url": "deviceUrl",
        "direction": _ROAD + ".roadDestination",    # the town the road leads to
    },
    "filters": [
        {"field": "typeOfDevice", "equals": "camera"},
        {"field": "deviceUrl", "matches": r"^https://etraffic\.dgt\.es/"},
    ],
    "bounds": [-18.5, 27.4, 4.6, 44.0],   # mainland, Balearics, Canaries, Ceuta and Melilla

    "kind": "road",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [SPAIN_DGT]
