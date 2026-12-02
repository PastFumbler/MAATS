"""Hong Kong: the Transport Department's traffic snapshot images.

Free, no key, DATA.GOV.HK terms (which include an indemnity towards the
Government: worth a line in the README). 1,013 cameras on roads, tunnels and
border crossings, a new picture about every two minutes.

Checked live on 1 December 2026: the list answered (HTTP 200, 405 kB, 1,013
entries, every picture on tdcctv.data.one.gov.hk), and one picture came back
as a JPEG that was 2 minutes old, with Access-Control-Allow-Origin *.

The list is plain XML (no namespaces), last changed in October 2026:

    <image-list>
      <image>
        <key>H429F</key>
        <region>Hong Kong Island</region>
        <district>Southern</district>
        <description>Aberdeen Praya Road near Fish Market [H429F]</description>
        <easting>833549</easting>
        <northing>812187</northing>
        <latitude>22.24845</latitude>
        <longitude>114.1505</longitude>
        <url>https://tdcctv.data.one.gov.hk/H429F.JPG</url>
      </image>
    </image-list>
"""

HONG_KONG = {
    "id": "hk",
    "label": "Hong Kong traffic cameras",
    "credit": "Traffic Snapshot Images, Transport Department, Hong Kong. "
              "Credit: the Government, the Relevant Organisations and DATA.GOV.HK",
    "link": "https://data.gov.hk/en/terms-and-conditions",
    "licence": "DATA.GOV.HK terms and conditions",
    "default_on": True,
    "hosts": ["static.data.gov.hk", "tdcctv.data.one.gov.hk"],
    "media_hosts": ["tdcctv.data.one.gov.hk"],
    "list_max_age": 7 * 24 * 3600,        # the file changes a few times a year

    "urls": ["https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml"],
    "max_bytes": 4 * 1024 * 1024,

    "format": "xml",
    "records": "image",
    "fields": {
        "id": "key",
        # "Aberdeen Praya Road near Fish Market [H429F]" without the code at the end
        "name": [{"from": "description", "regex": r"^(.*?)\s*(?:\[[^\]]*\])?\s*$"}, "key"],
        "lat": "latitude",
        "lon": "longitude",
        "url": "url",
        "extra": ["{district}, {region}", "region"],
    },
    "bounds": [113.7, 22.1, 114.6, 22.7],

    "kind": "city",
    "mode": "image",
    "refresh_s": 120,
}

SOURCES = [HONG_KONG]
