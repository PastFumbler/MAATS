Hand-made samples in the exact shape of the real answers (checked against the
live services on 1 December 2026). Every aircraft here is invented: the
addresses come from a block that is not given out to any country, and the
airline "Borealis Air" (BRL) does not exist. Never put a saved real answer here.

point.json          GET opendata.adsb.fi/api/v3/lat/<lat>/lon/<lon>/dist/<nm>
hex.json            GET opendata.adsb.fi/api/v2/hex/<hex>
mil.json            GET opendata.adsb.fi/api/v2/mil
empty.json          any of the above with nothing to report (also /v2/sqk/<code>)
route.json          GET api.adsbdb.com/v0/callsign/<callsign>     (HTTP 200)
route_unknown.json  the same for a callsign it has no route for  (HTTP 404)
