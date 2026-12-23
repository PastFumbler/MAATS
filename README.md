<img src="docs/logo/planeteer-maats-logo.svg" width="96" height="96" alt="Planeteer - MAATS logo: a globe with a ship and a plane">

# Planeteer - MAATS

Planeteer - MAATS is a live tracker of ships and planes for the Windows
desktop, with the feel of a
management game: a dark operations-room map, toolbars on both sides, dots that
become ship outlines and plane shapes as you zoom in (a four-engine jet, a
twin turboprop, a helicopter, a balloon: each plane its own), a card when you
hover and a details panel when you click.

**Not for navigation.** Planeteer - MAATS is a hobby viewer. Positions can be late, wrong
or missing. Never use it to steer a ship, fly a plane or make a safety decision.

It is an independent hobby project with no connection to any company.

The data folder (`%LOCALAPPDATA%\MAATS`) and the technical names (the name the app gives to online services, `MAATS/<version>`, the code's packages, files and folders) stay "MAATS".

## State: real ships and planes, cameras, a weather readout, news, market figures

What works today:

- The window opens in about two seconds, empty, with both toolbars. Nothing
  is fetched from anywhere until you switch a layer on, with one exception
  you can switch off: once a day the app asks GitHub whether a newer version
  exists (see "Updates" below). Until something is on, a **start card** at
  the top middle of the map offers Show ships, Show planes, Show news and
  Take the tour (and Get a map when there is none).
- The map is drawn from a map file on your own disk, in the
  **Operations** look, plus **Satellite** (photos of the whole earth from
  space, fading into the street map as you zoom in to a city) once a
  satellite map is downloaded too, **Terrain** (shaded mountains, contour
  lines and height colours) once a terrain map is, and **Seabed** (the sea
  floor's depths, shading and depth contours) once a seabed map is. With a
  seabed map, Terrain draws the sea floor beneath its land too. (The Dark,
  Light and Neon looks were taken out in 0.3.26.)
- **Tectonic plates** (key **E**): where the earth's plates meet, ridges,
  trenches and faults, with the plates' names, over any look, once the
  small plates map is downloaded.
- **Ships** and **Planes** show the real world, from free public feeds that
  need no key and no account (see "Where the data comes from").
- Objects glide smoothly between their sparse reports. Hover shows a card;
  click tracks the object, draws its trail and opens the details panel with
  everything the feeds know about it.
- What you track is named on the **tracking strip** at the top of the side
  panel: "Tracking NAME", "Following" or "Not following", with **Stop**.
  Stop (or **Esc**) lets it go and says "Stopped tracking NAME." with
  **Undo** for 8 seconds. A cross at the top of every other card in the
  side panel closes that card and never stops the tracking.
- While you track something you can **look around**: drag the map (or use
  the arrow keys, or turn it) and the map stays where you put it; the ship
  or plane stays selected. The strip then says "Not following" and shows
  **Center**: click it (or press **T** or **Esc**) and the map glides back
  to it and follows it again. Zooming (the mouse wheel, a double-click,
  **+** and **-**, or the map's own zoom buttons) keeps following and zooms
  round what you track, so nothing jumps. If you move the map while it is
  still flying to something you chose in the find box (or while it glides
  back), it stops where you put it, and the same button takes you there.
- The map has its own **buttons** at the bottom right: Zoom in, Zoom out
  and North up (greyed while north is up), with a **scale** beside them.
- A plain **click on bare map** (with Country outlines off) names the place
  on a **place bar** at the bottom middle: "France, 48.86 N 2.35 E", with
  Country card, Weather here (one line of the weather there; with Weather
  off it switches Weather on and says so, with Undo), News here (with News
  on), More and a cross. Where the bar is short of room, News here and
  Weather here move into More. The next click on bare map puts it away
  (with Country outlines on too: that click opens the country's card).
- **Right-click** (or the Menu key, or Shift+F10) on the map, a ship, a
  plane, a camera, a news circle, a hazard, a race, a port or an airport for
  a short menu of what you can do there: Track, Stop tracking, Center, Add
  to Favourites, Copy its name, Open its card, Country card, Weather here,
  Copy the position, Country outlines on or off, North up. Dragging with the
  right button still turns the map. The hover card ends "Click to track.
  Right-click for more."
- Notes and alerts no longer pile up over the map: the filter lines and a
  passing note (8 seconds, at most three waiting) share one line at the top
  left; the alert banner, the update line and the Moon's bar take turns at
  the top middle. No button prints a key any more; every key still works.
- A ship's **destination** is read into a place: "NLRTM - Rotterdam,
  Netherlands" or "*probably* Harwich, United Kingdom" instead of only the
  letters the crew typed (which always stay in sight underneath). Click it
  and the map shows that place with a white ping, a dashed straight line
  from the ship and the distance; Center (or Esc) returns. This
  needs the free place lists, downloaded once (see "Ship destinations").
- The **find box** at the top, always open (click it, or press **/** or
  **Ctrl+F**), finds a ship or plane
  transmitting now, and also **places**: countries, towns and cities,
  ports (by name or port code such as "NLRTM"), airports (by name, or codes
  such as "LHR" and "EGLL"), seas, straits and gulfs, and a **typed
  position** ("51.5, -0.1", "51°30'N 0°7'W"). Choose a place and the map
  flies there and pings it; the place stays on the map, with its place bar
  and Remove, until you put it away; whatever you were tracking stays
  selected and Center brings it back (see "Search"). A star on each ship and
  plane row adds it to Favourites (or takes it out) without choosing it.
- A **ship filter** (the Filter button under the Ships switch, or **F**)
  shows only the ships you choose by flag, type, where they are registered
  and AIS class. A line over the map then says "Filtered: 1,204 of 18,900
  ships" with a Clear button, and the filter is remembered between starts
  (see "Ship filter").
- A **plane filter** (the Filter button under the Planes switch; the same
  panel, on its Planes side) shows only the planes you choose by airline,
  type, the country of its radio address, kind (airliner, cargo, business jet, light
  aircraft, helicopter, military, ...) and altitude band (see "Plane filter").
- Zoomed in, every plane is drawn as **its own shape**: four-engine jet,
  wide-body twin jet, twin jet, jet with engines at the tail, twin or
  four-engine turboprop, single-engine or light twin propeller plane,
  helicopter, fast military jet, glider, balloon or airship, drone, and a
  plain plane when nothing is known. Zoomed far in, a plane is drawn at its
  real wingspan (see "Plane shapes").
- At the top of the details panel stands one **photo** of the ship or plane
  you clicked, when a free photo service has one: most planes, a minority of
  ships (big sea-going ones mostly; in one small trial 6 of 7 planes and 5
  of 12 large ships). Beneath it are the photographer's
  credit and the licence; a click on the picture or the credit opens the
  photo's own page in your browser. The photo is looked up only when you
  click a ship or plane, never for the whole map, and the picture is loaded
  straight from the photo service and never saved. No photo is a small quiet
  line, not a fault. The picture is of that very ship or plane as a
  photographer once saw it; it is not a live view, and it can be years old.
- **Cameras** (off until you press **C**) puts public webcams on the map from
  zoom 9 inward (the hand-picked live streams at ports and airports from
  zoom 5): about 21,000 of them from 27 sources, more with your own
  Windy key (see "Cameras"). Click one and the details panel shows its
  picture (renewed at the owner's pace), YouTube's own player for a live
  stream, or, for a camera that is only a link, a button that opens the
  owner's page in your browser. Always with the owner's credit and licence.
  A camera whose live stream plays inside the app is drawn in deep crimson
  with a pale outline, and its card says "Live". Its player stops (and is
  taken away) when you press Stop, close the panel, open the News tab, open
  something over it, or hide or minimise the window; it never starts again
  by itself.
  Click a picture to see it large over the map. Where one mast has several
  cameras they share a marker, and the panel lists the views.
  Where cameras stand so close on the map that one would hide another, they
  become one marker with a number on it. Rest the pointer on it (or click it,
  or reach it with the Tab key and press Enter) and a small ring of buttons
  opens round it, one per camera with its name; pick one to see it. At the
  edge of the map the buttons stand in a short column beside the marker
  instead. More than eight: the last button, "+N more", opens a short list of
  the rest. Zoom in and the cameras come apart.
  A tracked ship or plane lists the cameras within 10 km.
- **Weather** (off until you press **W**) adds one line to the top strip: the
  average temperature of the area in view, the wind and the conditions in
  plain words. Leave the mouse still over the map for a moment and a small
  card shows the weather at that very spot (see "The weather readout").
- **Weather maps** (right toolbar, **H** Temperature and **U** Rain) colour
  the whole map with NOAA's forecast, from now to 48 hours ahead, under the
  place names; Rain can show the live **rain radar** (RainViewer) instead,
  and **B** Wind draws the forecast wind as moving lines, over either map or
  alone (see "Weather maps").
- **Globe** (right toolbar, under the map styles, or **G**) shows the earth
  as a ball in space, with a thin glow of air on its edge; zoom in and it
  turns into the flat map by itself. Ships, planes, cameras, news, races,
  the weather maps and the terrain all sit on the ball, and what is on the
  far side is hidden. The choice is remembered. On the ball the weather
  maps' poles, from 84 degrees, are one even colour (flat map tiles stop at
  85 degrees): the forecast's average temperature, and rain only where most
  of the cap is wet; the forecast fades into it from 80 degrees. The flat
  map's weather maps are unchanged.
- **The sky round the globe:** behind the ball, the bright stars (about
  1,450, to magnitude 4.9) at their true places, turning with the earth;
  the real Moon, with NASA's pictures of its surface, in the direction it
  really is now, lit by the Sun and drawn much nearer than it is so that it
  fits on the screen (it can pass in front of the earth; click it to look
  closer); and the Sun as a pale glowing disc drawn at the Moon's scale,
  seen beside the ball when you look at the night side; point at either for
  where it is overhead. All worked out on this PC. **Spin:** fling the
  globe (drag it and let go while still moving) and it keeps turning that
  way, slowing down to about once in four minutes, until you click or zoom;
  pointing at a ship, a plane, a marker or a hazard (or one turning in
  under the resting mouse) pauses it while you read its card, and it goes
  on when you move away (see "Sky and spin").
- **Day and night** (right toolbar, under Globe, or **D**) shades the side
  of the world where it is night now, like Google Earth: a deep blue-black
  night, a soft dusk along the line between day and night, and city
  lights glowing on the dark side. On the flat map and on the globe; the
  choice is remembered (see "Day and night").
- **Countries** (Settings, Display, "Country outlines", or **Y**; off until
  you switch it on, then remembered) draws every country's outline; point at
  a country to light it up, click it to choose it (its name shows) and its
  card opens: its flag, a short description and key facts from Wikipedia
  (read once and kept on your PC), the ships flagged there and planes
  registered there, and the news that mentions it. **Esc** lets it go. The
  outlines come with the app (Natural Earth, public domain), so they work
  straight after install; when the place lists are on your PC their copy is
  used (see "Countries").
- **Travel advice** (its switch on the left under Hazards, Settings,
  Display, or **V**; off until you switch it on, then remembered) opens a panel over the top right of the map with
  the official travel advice of three governments, side by side: the US
  State Department's level (1 to 4), Canada's (from "Exercise normal
  security precautions" to "Avoid all travel") and the UK Foreign Office's
  (from no advice against travel to "advises against all travel", to the
  whole country or to the parts it names), each in its own words, with the
  date it last changed and a button that opens that government's own page.
  Sort and filter by any one government's level. It is advice to
  travellers, not a military alert state, and the three are never added up.
  Switch on Map colours in the panel (or Settings, Display) to tint each
  country by the highest level of the governments you choose; stripes mean
  a higher level for only part of a country. Click a country to see its
  Travel advice on its card, with each government's level, the airspace
  and sea notices, and links to each government's page.
  A country that rises to "do not travel" while the app runs flashes on
  the alert banner (see "Travel advice"). Under each country, a group
  "For ships and planes" counts the official notices that matter to
  shipping and flying: EASA's conflict-zone bulletins for airlines, the
  FAA's flight prohibitions and security notices for US operators, and the
  navigational warnings (NGA) and UKMTO security reports within 200
  nautical miles of its land, each with a link: counts of notices, not a
  measure of danger.
- **News** (off until you press **N**) gathers what affects the movement of
  cargo: headlines from twelve shipping, air-cargo and oil trade publishers,
  official alerts (strong earthquakes, storms and floods, navigation
  warnings, US airport ground stops), how many ships a day pass twelve
  chokepoints such as Suez, Hormuz and Panama, and the daily Brent oil
  price. What has a place and is a disruption gets a pinging circle on the
  map. For a press story Planeteer - MAATS shows only the headline, the publisher, the
  age and a button that opens the article in your browser (notices from
  HM Coastguard, the MAIB, the AAIB, the RAIB, EMSA and EASA, which come
  through the same feeds, can also show a short TL;DR: see "TL;DR"); the
  official alerts and the chokepoint facts are shown in full inside the app
  (see "News").
- **Markets** (off until you press **M**) adds a slim ribbon along the
  bottom with ten figures that move the cost of moving cargo: five energy
  prices (Brent, WTI, natural gas, diesel, jet fuel), the US dollar against
  the euro, the pound, the yen and the yuan, and the broad dollar index.
  None of them is a live quote and each is shown with the day it is for
  (see "Market figures").
- **Races** (off until you press **R**) puts a small chequered flag on each
  track with a motor race in the next 30 days (F1, F2, F3, F1 Academy,
  Formula E, IndyCar, MotoGP, GT3, GT4, IMSA, WEC, NASCAR and WRC). Click a
  flag for the sessions in your own time, the outline of the track on the
  map where one is known, and, where the series streams for free on its own
  YouTube channel, a button that opens it in your browser (see "Races").
  After an F1 race or sprint, its card shows the final result; no series
  has live timing that may be shown, and every card without a table says
  so (see "Races", "Standings and results").
- **From satellites** (a button in the bottom bar, or **K**, opens its card;
  each of its four switches off until you switch it on, then remembered):
  **Live clouds** (infrared pictures from the GOES and Himawari weather
  satellites, day and night, about half an hour old, and, over Europe,
  Africa and the Indian Ocean, NOAA's hourly world mosaic), **Fire hot spots**
  (heat that satellites spotted in the last 24 hours, mostly fires), **Volcanic ash**
  (aviation warnings of ash clouds, with their heights) and **Aurora**
  (NOAA's aurora forecast, the storm level and, as an option, where
  long-range radio may fade). See "From satellites".
- **Hazards** (off until you press **Z**; remembered once switched on)
  shows natural hazards on the map: earthquakes (USGS), wildfires, storms
  and cyclones, volcanoes, floods and icebergs (NASA EONET), and tornado
  and flood warnings in the United States (US Weather Service), each kind
  with its own symbol in the colour of how serious it is, and the
  warnings' areas outlined. Click one for its card. A big new one (an
  earthquake of magnitude 6 or more, a hurricane-strength storm, a tornado
  warning, a flash flood emergency) flashes on the alert banner, once (see
  "Natural hazards"). The **Filter** button under the Hazards switch
  chooses which kinds show and how serious they must be (see "Hazard
  filters"). Disease outbreaks from CDC's travel health notices and the
  UK's TravelHealthPro (and, if you switch it on, WHO's Disease Outbreak
  News) show there too, one sign for each disease in each country, in the
  colour of CDC's own Level 1 to 4 or grey for an agency that gives no
  levels; the **Outbreaks** button (a germ sign) beside Filter opens the
  list of every notice, worldwide and regional ones too (see "Disease
  outbreaks").
  Where hazards and news lie so close on the map that one would hide
  another (an earthquake and the news of it), they become one marker with
  a number on it, as cameras do: rest the pointer on it, click it, or reach
  it with Tab and press Enter, and a small ring of buttons opens round it,
  one per hazard or news item with its sign and title; pick one to open it.
  An unread news item among them still pulses round the marker. Zoom in
  and they come apart.
- **Ports** and **Airports** (off until you press **O** or **A**;
  remembered once switched on) put the ports and airports of the place
  lists on the map: rings and names for ports, a small plane sign, the
  code and the name for airports, with the airports' outlines and runways
  drawn on the street map. Click one for its card (see "Ports and
  airports").
- The bottom bar starts with one **Feeds** button whose light and words say
  whether the data is arriving ("All 14 feeds live", "1 feed failing:
  Planes", "Engine connection lost"); a click opens a pop-up with the engine
  line and one row per feed, trouble first, with a sentence of why under a
  feed in trouble (the Cameras row's Sources opens the list of camera
  sources). **Latest** (arrivals and departures) stands beside it, then the
  credits that must stay in sight (the map's, the weather's, Windy's). The
  **Credits** button at its right end opens a panel that lists everybody
  whose data is on show at that moment, in full and with links (Esc closes
  it). A feed that has something to tell you (a hint, or why it failed)
  says so in the line of notes at the top left of the map.
- **Settings** (the gear at the foot of the right toolbar, or the **,**
  key) opens a window in the middle of the screen, over everything else,
  and brings the switches together in one place: the map style and units,
  one switch per news source and per camera source, your own Windy webcams
  key and Open Waters token, what is stored on this PC with its size, and a
  button that downloads the place lists (see "Settings").
- The switches on the left show a number or a word under their name only
  while they are on (how many ships, "loading", and so on); an off switch
  is simply unlit.
- **The clock** at the top right shows the time in UTC, your own time
  ("Local") and, after them, the time **where the map is looking**: the
  city of that time zone ("Tokyo", "London"), "Sea" out at sea, or
  "Antarctica". It changes when the map comes to rest; its tooltip names
  the time zone and its difference from UTC, and says so when the view is
  so wide that this is only the time at its middle. When the top strip
  runs short of room the weather's words (also in its tooltip) make room
  for it first; only in a narrow window does this third time give way. It
  is worked out on your PC: nothing is asked of anyone.
- Panels over the map (Settings, the credits, the ship filter, Travel
  advice, the camera sources, a market chart, the tour, the details panel)
  **slide in and out** quickly, like a game's. If Windows is set to show
  fewer animations, they simply appear and go.

What does not exist yet: charts other than the market figures', kinds of map other than the street
map, the satellite map, the terrain map, the seabed map and the tectonic plates, and what the foot of each toolbar lists as "later". `docs/ARCHITECTURE.md` is
the contract the code is built
against; `docs/KNOWN-ISSUES.md` lists what is known to be unfinished.

## Download and install

For Windows 10 or 11, 64-bit. No administrator rights needed, and no Python
or Node: the zip brings its own.

1. Download **[MAATS-windows-x64.zip](https://github.com/PastFumbler/MAATS/releases/latest/download/MAATS-windows-x64.zip)**
   (about 16 MB). This link always gives the newest version.
2. Optional, saves a warning later: right-click the zip, **Properties**,
   tick **Unblock**, **OK**.
3. Right-click the zip, **Extract All**, **Extract**.
4. In the extracted folder, double-click **Install**. Windows may say
   "Windows protected your PC", because the app is new and not signed with
   a paid certificate: click **More info**, then **Run anyway**.
5. A small black window installs the app (a few seconds), asks whether you
   want a desktop shortcut (Enter means yes), and offers to start it. You can delete the zip
   and the extracted folder afterwards.

Start it from the Start menu: **Planeteer - MAATS**.

**The first time** the map is empty, because maps are big and you choose
which one to download: open **Settings** (the gear), **Data**, **Map
library**, and press **Download** on a street map ("Detailed", 7.56 GB, is
the one we recommend). For ships' destinations, also press **Download
place lists** on the same tab (about 42 MB); the Ports and Airports
switches need them too.

**Updates.** Once a day the app asks GitHub whether there is a newer
version. If there is, a quiet line at the top says so ("Version 0.2.1 is
available · What's new · Update · Later"). Press **Update** once: the app
downloads the new version from GitHub, checks it, closes, and opens again
on the new version a few seconds later. Your maps, settings and keys stay.
If the new version does not start, the app goes back to the one you had and
says so, and nothing of yours is changed. Have only one Planeteer - MAATS
window open when you update; if something is in the way, the line says what
to close. **What's new** shows, in a few lines, what that version brings
(from its release on GitHub; if the release has no such lines, it opens the
version's page in your browser); **Later** hides the line until an even
newer one comes out. GitHub sees only your internet address and the app's
version. You can switch the check off, ask at once, or press Update in
**Settings, About**. (Downloading the zip again and running Install works
too, and keeps your maps, settings and keys.)

**What's new.** The first time the app starts on a newer version, a small
panel in the middle of the map lists what changed since the version you had,
a few plain lines per version. It shows once; close it with Esc, the cross,
**Close** or a click on the map. **Settings, About, What's new** shows it
again, with every version's changes. A new install shows nothing (the tour
opens instead).

**Uninstall** in Windows **Settings, Apps, Installed apps, Planeteer -
MAATS, Uninstall**. Your maps, settings and keys (in `%LOCALAPPDATA%\MAATS`)
are kept unless you type YES when asked. Installing a newer zip the same way
replaces the program and keeps them too.

**The new name (6 December 2026).** Until version 0.2.3 the app was called
"Planitir - MAATS". From 0.3.0 it is "Planeteer - MAATS". If you have the
old one, press **Update** as usual: the app moves itself to the new name
(the folder `%LOCALAPPDATA%\Programs\Planeteer-MAATS`, the Start menu entry
and desktop shortcut **Planeteer - MAATS**, and the entry in Settings, Apps)
and opens again; your maps, settings and keys stay where they are. If
something is in the way it updates in place and keeps the old names, which
still work. Running Install from the new zip replaces the old copy too, and
says so. The folder inside the zip is still named `Planitir-MAATS` for now,
so that older versions can recognise the update.

**Windows' warnings.** The app is not signed with a paid certificate, so
two parts of Windows may hold it up:

- *SmartScreen* ("Windows protected your PC") may show once, when you start
  Install from a zip downloaded with a browser: click **More info**, then
  **Run anyway**. Ticking **Unblock** in the zip's Properties before
  extracting (step 2) usually avoids it.
- *Smart App Control* (Windows 11, in Windows Security, App & browser
  control), when it is on, blocks programs that are not signed, and some of
  the app's parts are not: the window then cannot open, and the app shows a
  message naming Smart App Control. It cannot be told to allow just one
  app.

**If it does not start.** Smart App Control (above) is the likely cause on
Windows 11. On some older Windows 10 PCs Microsoft's free *WebView2* is
missing: the installer says so and opens Microsoft's download page. A log
of each run is in `%LOCALAPPDATA%\MAATS\logs`.

## Set up from a clone

You need Windows 10 or 11 (with the WebView2 runtime, which Windows 11 has),
Python 3.12 (3.14 works too: it is the one the installed app runs on) and
Node 24. A copy set up this way never updates itself: the app only tells
you that a new version is on GitHub. Use `git pull` and rebuild.

```powershell
# 1. Python: the engine
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt

# 2. Node: the page shown in the window
cd window
npm ci
npm run build
cd ..

# 3. The place lists, for ships' destinations, ports and airports (about 42 MB to download,
#    a 66 to 72 MB file; a few minutes). Optional: without them a port code
#    still gives its country. Run it again later to fill in what was missing.
#    (Or later, inside the app: Settings, Data, "Download place lists".)
.venv\Scripts\python.exe tools\get_places.py

# 4. Run, with the real feeds. The first time there is no map yet: press
#    Maps in the right toolbar (or L; it opens Settings, Data, Map library)
#    and press Download on a street
#    map ("Detailed", 7.56 GB, is the size the plan recommends: ports,
#    airports and towns are sharp). See "Maps" below.
.venv\Scripts\python.exe run.py
```

**The first time it opens**, a short tour of eight small cards shows you
around: the layer switches, search, tracking, the map looks and the Maps
button, the filters, Settings, and the two free keys (where to get them and
where to paste them). Each card stands beside the control it is about, and
moves off a panel you open while it is showing (a filter, the search box).
While Settings (or the Map library in it) is open the tour waits out of
sight, and comes back on the same card when Settings closes.
**Back**, **Next** and **Skip tour** are on every card, and **Esc** skips
it (in the find box, Esc first closes the list). It shows only once (finished, skipped or closed half-way); **Settings →
About → Show the tour again** brings it back. It never opens by itself with
`--source fake` (the tests' made-up world); `--tour` makes it do so there
too, and `--no-tour` keeps it from opening by itself anywhere. A settings.json from before the tour has no record of it, so after an
upgrade it shows once.

The window starts empty. Press **S** for ships and **P** for planes (or use
the switches on the left); only then does Planeteer - MAATS contact a feed, and switching
a layer off closes its connections again. Clicking a ship or plane also asks
a photo service for one photo of it (Planespotters.net, Wikimedia Commons or
Airport-Data.com): that service then sees your internet address and which
ship or plane you looked at, and it is told the app's name and the project's
public address, nothing about you. **C** shows cameras (zoom in to
see them) and **W** the weather readout and the weather under the mouse; **H** and **U** the temperature and rain maps, **B** the wind. **1** chooses the Operations look
(**2** is Satellite, **5** Terrain and **6** Seabed, once their maps are installed; **3** and **4** do nothing now), **G** switches between the globe and the flat map,
**D** shades the night side (Day and night), **Z** shows natural hazards,
**O** the ports and **A** the airports, **Y** the country outlines, **V** the travel advice, **E** the tectonic plates,
**K** opens the From satellites card,
**/** (or Ctrl+F) opens the search: a ship by its name, IMO or MMSI number
or call sign ("IMO 1111117" works as well as the bare number), a plane by
its callsign, registration or ICAO address. Only what is sending its
position right now can be found; a plane far from the map is looked up once
at adsb.fi when its callsign, registration or address is typed in full and
nothing on the map already matches it (typed again a minute later, it is
looked up again). **Esc** lets go of what you are tracking or closes the
camera on show; while Center shows on the tracking strip, the first Esc (or
**T**) takes the map back to what you track instead, and the next Esc lets
go. While the ring of a camera group, or of a group of hazards and news,
is open, Esc closes it first; while Settings is open, Esc closes Settings
before anything else. A ship's
destination, when it can be read, is a link in
its details: a click flies the map to that place (see "Ship destinations").
**F** (while Ships or Planes is on) opens and closes the filter panel, on
the side you used last (Ships or Planes). **,** (or
**Ctrl+,**) opens and closes Settings (while it is open, **J**, **K**,
**V**, **/** and **Ctrl+F** close it first and then do as usual; the
layer keys still work under it). **L** opens the Map library, as the
**Maps** button under the map styles does. **\*** stars the ship or plane
whose details are open (or takes its star away), and **J** opens and closes
the Favourites list (see "Favourites").

`run.py --source fake` runs the same window with a made-up fleet (3,000 ships,
1,500 planes), made-up cameras, made-up weather and made-up photos, and no internet at all;
the strip then says "Test data".

The map and everything else Planeteer - MAATS stores live in `%LOCALAPPDATA%\MAATS`, never
in this folder. `docs/PACKS.md` explains the map files. Without a map Planeteer - MAATS
still runs, on a plain dark background.

## Maps

The map is drawn from files on your own disk, downloaded once: nothing
streams from the internet while you use it (unless you were given a map
pass for a MAATS server: see "Maps from your MAATS server" below). Press **Maps** in the right
toolbar, under the map styles (or the key **L**, or "No map installed"):
it opens **Settings → Data → Map library**. While a map downloads, a small
amber dot shows on the Maps button and its tooltip says how far it has
got. Each map has its size (written the way Windows writes sizes),
what it shows, how sharp it is, its licence and credit, a link to the
publisher's page, and one button:

| Street map | Size | Sharp to |
|---|---|---|
| Basic | 534 MB | zoom 8: countries, coastlines, big cities |
| Standard | 3.53 GB | zoom 10: regions, large ports and airports |
| Detailed | 7.56 GB | zoom 11: ports, airports, rivers, towns |
| Very detailed | 16.6 GB | zoom 12: town streets, harbour shapes |
| Street level | 33.7 GB | zoom 13: harbour basins, runways, main streets |

- **Download** starts it. A bar shows the bytes, the speed, the time left and
  the step in words (finding the newest map, measuring, downloading,
  checking, installing). One map downloads at a time. It carries on while
  Settings is closed, and stops when Planeteer - MAATS closes.
- Before it starts, the disk must have room for the map plus 4.65 GB (5 GB
  in the publisher's units) to stay free; otherwise the button says how
  much is needed and how much is free.
- **Cancel** asks first, inside the row. A street map is cut from a world
  file on the publisher's server and cannot pause or resume: cancelling
  throws away what arrived, and a new download starts from zero.
- **The new map is used at once**, without a restart: the map always draws
  the sharpest street map installed. A smaller one stays installed (and
  says "Not used") until you remove it.
- **Installed · Remove** asks first, inside the row. If Windows still holds
  the file, it is removed at the next start.

**Satellite** (the Satellite group) adds a look of photos of the whole
earth from space, with the street map's names, borders and roads on top.
Zoomed in past the satellite map's sharpest zoom, the photos fade into the
plain street map (from zoom 10 to 11.5 with the recommended map, 9 to 10.5
with the small one): a sharper street map shows more streets there. It
needs a street map too, so its button waits for one. The pictures are
VersaTiles' world file (the Sentinel-2 Global Mosaic, CC BY 4.0, and NASA's
Blue Marble; the credit is shown while Satellite is on).

| Satellite map | Download | Kept on disk | Sharp to |
|---|---|---|---|
| Satellite, small | 2.65 GB | about 2.65 GB | zoom 9: countries and regions |
| **Satellite** (recommended) | 8.49 GB | about 8.49 GB | zoom 10: a region or a large city |

- Only the parts of VersaTiles' world file that the map needs are
  downloaded (three ranges, from `download.versatiles.org`), then the
  pictures are copied unchanged into one map file **on this PC** (the bar
  says "Converting"). While it is converted the disk holds the download and
  the map at once: about 5.30 GB (small) or 16.9 GB, plus the 4.65 GB that
  must stay free. The download is deleted afterwards.
- It can **Pause** and **Resume**, as the seabed map can (below): it
  carries on where it stopped, also after Planeteer - MAATS was closed. If
  VersaTiles rebuilt its file meanwhile, it starts again from zero and says
  so. A rebuilt file more than a quarter bigger than the catalogue says is
  refused (the download would grow on a metered line) until a newer
  Planeteer - MAATS knows it.
- If the satellite map is removed while Satellite is chosen, the map shows
  Operations and says so once.

**Terrain** (the Landscape group) adds a look to the map toolbar:
shaded mountains, contour lines every 500, 200 or 100 m depending on the
zoom, and gentle height colours, with the street map's names and borders on
top. It needs a street map for those names, so its button waits for one.
The heights come from Mapterhorn (open data from many national surveys and
the Copernicus world model; the credit is shown while Terrain is on). It is
land only: the sea floor is flat.

| Terrain map | Size | Sharp to |
|---|---|---|
| Terrain, small | 904 MB | zoom 7: continents and countries |
| **Terrain** (recommended) | 2.98 GB | zoom 8: country and region views |
| Terrain, sharp | 9.79 GB | zoom 9: a region at a glance |

- Like a street map, it is cut from one big file on the publisher's server:
  Cancel only, no pause.
- Two switches in **Settings → Display → Terrain**: **Contour lines** and
  **Height colours** (both on). They change the map at once.
- The contour lines are worked out on this PC from the terrain map itself,
  in a background worker of the page: nothing more is downloaded. They can
  arrive a moment after the shading. If that worker cannot run, Terrain is
  shown without them, and the toolbar says so once.
- If the terrain map's tiles cannot be read (a damaged file), the toolbar
  says once that it looks damaged: remove it and download it again.
- If the terrain map is removed while Terrain is chosen, the map shows
  Operations and says so once; Terrain comes back by itself when a terrain
  map is installed again.

**Seabed** (the Sea group) adds a look: the sea floor's depths as
colours (light blue shelves to a deep navy at 11,000 m), its shading, and
depth contours every 200 m (every 1,000 m when zoomed out) with the
1,000 m lines labelled in metres. On land it shows the Terrain map's land
when one is installed, else the plain street map's; borders, rivers and
names lie on top. It needs a street map too. With a seabed map installed,
the Terrain look also draws the sea floor beneath its land (switch **Sea
floor in Terrain**). The depths are GEBCO's world grid (public domain; the
credit is shown while the sea floor is drawn). **Depths are for looking,
not for navigation**: GEBCO's grid is not a chart.

| Seabed map | Download | Kept on disk | Sharp to |
|---|---|---|---|
| Seabed, small | 0.98 GB | about 480 MB | zoom 6: ocean and sea views |
| **Seabed** (recommended) | 3.13 GB | about 1.5 GB | zoom 7: a sea or a coast at a glance |

- Only the parts of GEBCO's grid that the map needs are downloaded (in
  ranges, from the public copy on Source Cooperative), then **converted on
  this PC** (the bar says "Converting" with a percentage; about 5 to 8
  minutes for the small one, 25 to 35 for the other, on an ordinary PC).
  The download is deleted afterwards. While it is converted the disk needs
  about 2.24 GB (small) or 7.08 GB more for a while (the download, the
  tiles and the map at once), plus the 4.65 GB that must stay free.
- So it can **Pause** and **Resume**: Pause keeps what has arrived; the
  row keeps its bar with **Resume** and **Cancel**. It carries on from
  where it stopped, also after Planeteer - MAATS was closed. If GEBCO's
  files changed meanwhile, it starts again from zero and says so. A
  dropped connection is tried again three times (after 30 s, 2 min and 5
  min), then the download pauses and says why.
- Switches in **Settings → Display**: **Depth contours** (Seabed) and **Sea
  floor in Terrain** (Terrain), both on.
- If the seabed map is removed while Seabed is chosen, the map shows
  Operations and says so once.

**Tectonic plates** (the Geology group, about 870 KB to download, 330 KB
kept): Peter Bird's plate boundaries (PB2002), as lines by kind, spreading
ridges solid red, trenches purple with teeth on the side of the plate on
top, transform faults dotted, other collisions orange dashes, and the
plates' names when zoomed out. Two small files are downloaded, checked
against their fingerprints (SHA-256) and turned into one map file on this
PC. The **Tectonic plates** switch (Settings → Display, or the key **E**;
off at first) draws them over any look, on the globe too.

**By hand, instead of the button** (the same tool the button runs, with the
same catalogue):

```powershell
.venv\Scripts\python.exe tools\get_pack.py --pack world-z11 --dry-run   # only the size
.venv\Scripts\python.exe tools\get_pack.py --pack world-z11
.venv\Scripts\python.exe tools\get_pack.py --pack satellite-z10      # the satellite map (--resume carries one on)
.venv\Scripts\python.exe tools\get_pack.py --pack terrain-z8         # the terrain map
.venv\Scripts\python.exe tools\get_pack.py --pack seabed-z7          # the seabed map (--resume carries one on)
.venv\Scripts\python.exe tools\get_pack.py --pack plates-pb2002      # the tectonic plates
.venv\Scripts\python.exe tools\get_pack.py list
```

`--maxzoom N` still works and means the map `world-zN`. More in
[tools/README.md](tools/README.md) and [docs/PACKS.md](docs/PACKS.md).

### Maps from your MAATS server

The owner of a MAATS server can give a **map pass** (it starts with
`maats-pass:`) to the people they choose. Only people with a pass see the
server's maps; without one the maps work as before and nothing is asked
of any server. Paste it in **Settings → Your keys → Server maps** and press
**Test and save**: it is saved only when the server accepts it, and its
address and key are never shown again. You may also paste the key alone,
with the server's address in the second box.

- The street map (sharp to zoom 13) and Satellite (zoom 10) then come from
  the server, a little at a time as you look around, without the big
  download. A map on this PC that is just as sharp is always used first: it
  works offline and uses no traffic.
- The block **From your MAATS server**, at the top of the Map library, says
  how the server stands and which of its maps are in use, has the switch
  **Use maps from the server**, and keeps up to **1 GB** or **2 GB** of its
  map pictures on this PC (**Empty map cache** clears them).
- If the server cannot be reached, the maps on this PC are drawn at once,
  without a reload, and one quiet line over the map says so. With no street
  map on this PC the map is then blank: the block offers **Download Basic**
  (534 MB). The street map from the server needs the map's fonts and
  symbols on this PC: **Fetch fonts and symbols** gets only those.
- The credits list each map's own credit and licence, and "Delivered by
  your MAATS server". The row **Your server** in the Feeds pop-up says
  online, connecting, not reachable, limit reached or key refused; click
  it ("Settings") to open Settings where the server is set up.
- The server is asked for the map pictures of the places you look at, so
  its owner could tell where you look (a MAATS server keeps no access log).
  The map cache keeps those pictures on this PC until you press **Empty map
  cache**, also after you remove the pass.
- Remove the pass in Your keys to stop every request to the server.

## Settings

The **Settings** button (a gear, at the foot of the right toolbar), the
**,** key or **Ctrl+,** opens a window in the middle of the screen, over
everything else; the rest is dimmed behind it. Ships move, the tracking and
the details panel carry on underneath, but the map does not move under the
window. **,**, **Ctrl+,**, the cross, **Esc** or a click outside the window
close it. While it is open the keyboard stays inside it (**Tab** goes round
it), and goes back to where you opened it from when it closes. Its size
stays the same whichever tab is in front; a long tab scrolls inside it.
Opening it contacts nothing: a service is asked
only when you press **Test**, **Test and save**, **Download place
lists** or a map's **Download**. It has eight tabs:

- **Display**: the map style (the toolbar's looks; Satellite, Terrain and
  Seabed are listed always, and each says where to get it until its map is
  installed),
  the Terrain look's switches (**Contour lines**, **Height colours**, **Sea
  floor in Terrain**), the Seabed look's (**Depth contours**), the Countries
  switch (**Country outlines**, see "Countries"), the **Tectonic plates**
  switch (see "Maps"), and the units:
  metric, nautical or imperial. For now the units change only the weather
  readout in the top strip, the weather card under the mouse and the weather
  maps' legend; speeds of ships and planes are always in knots.
- **Ships**: whether a ship filter is on, and a button that opens the ship
  filter (see "Ship filter").
- **News**: the alerts switch (the same as the bell in the News panel), the
  TL;DR group (TL;DR in news items on or off, whether to use a local AI,
  and which AI model; see "TL;DR"), the
  topics shown in the list and on the map (the same tick boxes as the News
  panel's), and one switch per news source, in six groups: trade press,
  regional and local news, US trucking, official alerts, chokepoints and
  the oil price.
  GDACS, the EIA articles, the Panama Canal Authority's feed, seven feeds
  of 7 December 2026 (their terms allow personal use only), ten feeds of
  10 December 2026 (personal-use or websites-only terms, terms that could
  not be read, or a news agency with no terms to be found), UKMTO (its host turns the app away) and the US diesel price (EIA's website turned plain requests away when it was checked) start off, each row saying why
  (see "News"); you can switch them on here.
- **Hazards**: the hazard filters (folded until you open them; see "Hazard
  filters"), what flashes as an alert, and one switch per hazard source
  (USGS, NASA EONET, the US Weather Service).
- **Cameras**: one switch per camera source, with its licence, and the note
  on YouTube's player for live streams: read it again, or be asked again
  before the next stream.
- **Your keys**: your own Windy webcams key and Open Waters token (below).
- **Data**: the **Map library** (see "Maps": download, cancel and remove
  maps), and what is kept on this PC and how big it is (map packs, place
  lists, camera lists, your favourites' recorded positions, the market
  charts' history, the map tool), with an **Open folder** button. The
  camera lists can be cleared (only while Cameras is off; each is fetched
  again, at most once a day, when you next switch Cameras on), and so can
  your favourites' recorded positions (your favourites stay); apart from
  maps, nothing else can be deleted from here. **Download
  place lists** (or **Update place lists**) runs the same steps as
  `tools\get_places.py`: about 42 MB, a few minutes, with a progress bar;
  it carries on if you close the panel, and the new lists are used from the
  next start of Planeteer - MAATS.
- **About**: the version, where the program is installed (or that it was
  set up from the source), the licence, the credits and the project page;
  and **Updates**: the **Check for updates** switch (on at first: once a
  day the app asks GitHub whether there is a newer version, and GitHub sees
  your internet address and the app's version, nothing else), **Check now**
  (at most once a minute; it asks even when the switch is off), what the
  last check found, and **Update** when a newer version is on offer (in a
  copy installed from the zip);
  **Show the tour again** (the first-open tour); and **What's new**: what
  changed in each version, newest first.

A switch takes effect at once and says "Saved" beside it for two seconds;
if the engine refuses a change, its reason shows in red instead. The data
folder is written `%LOCALAPPDATA%\MAATS`, never as a full path, because the
full path holds your Windows user name.

**Your keys.** Both are optional; Planeteer - MAATS works without them.

- Paste the key into its box (**Show** lets you check what you pasted) and
  press **Save** (or Enter). The box is emptied the moment the engine
  answers, whatever the answer, and a saved key is never shown again: the
  row says only "Set · ends a1b2" (its last four characters, for a key of 20
  characters or more), "Set" or "Not set". Closing the panel, or leaving the
  tab, empties the boxes too.
- **Test** asks the key's own service once whether it accepts the key in
  the box, and saves nothing. With an empty box it tests the key already
  saved. One test per key every 30 seconds; a line under the buttons counts
  down the wait.
- **Windy webcams key**: saved without a test, because a new Windy key may
  take a few minutes to work. Saving the first one reloads the window once
  (that is what lets Windy's pictures in): the tracking stops and the
  details panel closes, the layers stay on, the map stays where it was, and
  Settings opens again at Your keys.
- **Open Waters token**: the button reads **Test and save**. The token is
  saved only if Open Waters accepts it, so a wrong token can never stop the
  ships. With Ships on, the Open Waters ships reload for a moment with the
  new token. Because it asks Open Waters, **Test and save** waits out the
  same 30 seconds as **Test**, except right after **Test** accepted a
  token: paste that same token again and press **Test and save**, and it
  is saved at once. If Open Waters refuses a token you know is right, too
  many connections may be open (another copy of Planeteer - MAATS, for
  example): close it and try again in a minute.
- **Remove** asks in the row ("Remove" or "Keep"), then deletes the key
  from this PC.
- **Windy map forecast key (not used yet)**: listed with its state and a
  Remove button only. Planeteer - MAATS does not use it.
- The keys are kept in `%LOCALAPPDATA%\MAATS\keys.json`, as plain text on
  this PC. Saving or removing a key changes only that one entry and keeps
  everything else in the file as it was; if the file cannot be read,
  nothing is changed and the panel says so. A key never goes back to the
  page, a log line or an error message. Writing the file by hand still
  works (see "Cameras" and "Where the data comes from").

## Where the data comes from

| Layer | Feed | What it covers |
|---|---|---|
| Planes | [adsb.fi](https://adsb.fi) | The area in view, plus military planes and planes in an emergency world-wide |
| Ships | [Open Waters AIS](https://openwaters.io/ais/) | The world as a sample; every ship once you zoom in |
| Ships | [Digitraffic](https://www.digitraffic.fi/en/marine-traffic/) (Fintraffic) | Finland and the Baltic around it, about 900 ships, always complete |

| Cameras | 27 public sources, listed under "Cameras" | Roads, ports, airports and city views in about twenty countries |
| Cameras | [Windy Webcams](https://www.windy.com/webcams), only with your own key | World-wide, the area in view |
| Weather | [Open-Meteo](https://open-meteo.com/) | The area in view, and the spot under the mouse |
| Weather maps | [NOAA GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) on AWS Open Data | Temperature, rain and wind forecasts of the whole world, now to 48 hours ahead |
| Rain radar | [RainViewer](https://www.rainviewer.com/) ("Weather data by RainViewer") | Rain and snow seen by weather radars in the last minutes, where there are radars |
| News | 41 trade, official, regional and local feeds (among them the UK's three accident investigation branches, HM Coastguard, the European Maritime Safety Agency, EASA's news, and regional news from Latin America, Africa, Asia, the Pacific and Europe; 18 more, the Panama Canal Authority's and other publishers' whose terms allow personal use only, allow websites only, or could not be read or found, off until you switch them on), GDACS, USGS, NOAA (hurricanes and tsunami messages), NASA EONET, NGA, UKMTO, EASA, FAA, US EIA, IMF PortWatch, and for US trucking the [Federal Register](https://www.federalregister.gov/agencies/federal-motor-carrier-safety-administration) (FMCSA rules, public domain) and the [EIA's weekly diesel price](https://www.eia.gov/petroleum/gasdiesel/) (public domain), each read at most every 6 hours (see "News" and "US trucking") | Cargo news world-wide; alerts and chokepoints with positions |
| World today | [Wikipedia's Current events](https://en.wikipedia.org/wiki/Portal:Current_events) (English), its page read at most every 30 minutes while News is on (CC BY-SA 4.0) | Short world events of today and the two days before, under the busiest places in the News tab |
| Races | [f1calendar.com's open data](https://github.com/sportstimes/f1) (F1, F2, F3, F1 Academy, Formula E, IndyCar, MotoGP), read once a day; a list typed by hand from each series' own calendar for the others (see "Races"); track outlines from [f1-circuits](https://github.com/bacinger/f1-circuits) (once) and OpenStreetMap (once per track clicked) | Published race schedules world-wide |
| Race results | [Jolpica F1 API](https://github.com/jolpica/jolpica-f1) (CC BY-NC-SA 4.0), asked only after an F1 race or sprint has finished, every 10 minutes until the result is in | F1 race and sprint results; no series has live timing that may be shown (see "Races", "Standings and results") |
| Hazards | [USGS earthquakes](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php), [NASA EONET](https://eonet.gsfc.nasa.gov/) (wildfires, storms, volcanoes, floods, ice) and the [US National Weather Service](https://www.weather.gov/documentation/services-web-api) (tornado and flood warnings); disease outbreaks from [CDC Travelers' Health travel health notices](https://wwwnc.cdc.gov/travel/notices) (public domain in the US), [TravelHealthPro (UK)](https://travelhealthpro.org.uk/outbreaks) (Open Government Licence v3.0) and, off at start, [WHO Disease Outbreak News](https://www.who.int/emergencies/disease-outbreak-news) (extracts for private study only) | Earthquakes of magnitude 2.5 and up and natural events world-wide; warnings in the United States; CDC's current travel health notices, the UK's latest outbreak reports and WHO's latest outbreak news world-wide |
| Travel advice | The [US State Department's travel advisories](https://cadataapi.state.gov/) (public domain), [Global Affairs Canada's travel advice](https://open.canada.ca/data/en/dataset/bef2ebb3-ca9a-485f-aaff-5dc36eb89426) (Open Government Licence - Canada) and the [UK Foreign, Commonwealth & Development Office's foreign travel advice](https://www.gov.uk/foreign-travel-advice), read from the [GOV.UK Content API](https://content-api.publishing.service.gov.uk/) (Open Government Licence v3.0), each read at most every 6 hours while the panel is on (the UK's only the countries that changed); for ships and planes, the [FAA's Prohibitions, Restrictions and Notices](https://www.faa.gov/air_traffic/publications/us_restrictions) (public domain, read at most once a day while the panel is on) and the News sources EASA, NGA and UKMTO | Each government's level of advice for travellers, country by country; counts of official notices for ships and planes |
| Countries | [Wikipedia](https://en.wikipedia.org/) (English), the country's article page, read once when its card first opens and again after 30 days; flags from [flag-icons](https://github.com/lipis/flag-icons), built in | A country's description, capital, population, currency and languages |
| Places | [GeoNames](https://www.geonames.org/), [Wikidata](https://www.wikidata.org/), [Natural Earth](https://www.naturalearthdata.com/), [OurAirports](https://ourairports.com/data/), downloaded once by `tools\get_places.py` | Towns, port codes, ports, airports, seas and country outlines, for reading ships' destinations and for the place search; nothing is asked online while the app runs |
| Satellite pictures | [VersaTiles](https://versatiles.org/sources/)' satellite-raster world file (Sentinel-2 Global Mosaic, CC BY 4.0; NASA Blue Marble, public domain), downloaded once by the Map library | Photos of the whole earth, about 76 m a pixel at zoom 10; fades into the street map past it |
| Sea floor | [GEBCO_2026 Grid](https://www.gebco.net/) (public domain), its public copy on [Source Cooperative](https://source.coop/), downloaded once by the Map library and converted on this PC | Depths of the whole world's seas, about 460 m apart; not for navigation |
| Tectonic plates | [PB2002](https://github.com/fraxen/tectonicplates) by Peter Bird, as data by Hugo Ahlenius and Nordpil (ODC-By 1.0), downloaded once by the Map library | The boundaries of 52 plates by kind, and the plates' names |
| Live clouds | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/), pictures from GOES-West and GOES-East (NOAA) and Himawari (JMA); over Europe, Africa and the Indian Ocean [NOAA/NESDIS GMGSI](https://registry.opendata.aws/noaa-gmgsi/) on AWS Open Data, which includes EUMETSAT Meteosat data | The whole world between about 70 N and 70 S; the Americas, the Pacific and Asia every 10 minutes, Europe, Africa and the Indian Ocean hourly |
| Fire hot spots | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) (VIIRS on NOAA-20 and NOAA-21) | The whole world, the last 24 hours |
| Volcanic ash | [NOAA Aviation Weather Center](https://aviationweather.gov/) (international SIGMETs) | Ash cloud warnings for aviation in force now |
| Aurora | [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/) (OVATION, NOAA scales, Kp, D-RAP) | Aurora forecast, storm levels, where long-range radio may fade |

All of them are free, and all but Windy need no key and no sign-up. They are
used politely: Planeteer - MAATS stays well under each service's published limits and
backs off when a service is in trouble.

The honest limits:

- **Planes are only live for the area you are looking at.** adsb.fi answers
  for one circle of 460 km radius at a time, one request a second. From about
  zoom 6 inward (a country) you see every plane it has. Zoomed further out
  you see only one area about 1,300 km across, and a note saying which:
  round the plane you follow, else round the place you last zoomed in on,
  else round the middle of the map. Over the rest of the world there are
  only military planes (the red ones), which are shown world-wide at any
  zoom. A whole-world live plane picture is not possible with a free feed.
- **One copy per internet connection.** adsb.fi allows one request a second
  per internet address. A second copy of Planeteer - MAATS, or another adsb.fi tool, on
  the same connection shares that, and the plane feed will then pause for
  half a minute now and then.
- **Ships depend on volunteers.** Open Waters and adsb.fi are fed by people
  running receivers at home. Europe and North America are dense; much of
  Asia, Africa and the open ocean is thin or empty, and that is the feed, not
  a fault in Planeteer - MAATS. At world zoom the ship dots are a sample (about 10,000
  ships); zoom in to an area the size of the English Channel to get every one.
  The "known" count in the top strip is everything loaded so far: the sample
  plus every ship of the places you looked at closely in the last ten
  minutes, so it grows as you browse and shrinks again afterwards.
- **Positions are as old as the last report.** A plane's is usually seconds
  old. A ship's can be minutes old, and a moored ship's hours. Planeteer - MAATS moves
  each object along its last course for a while (3 minutes for ships, 1 for
  planes), then stops it and dims it.
- **Ships send their own details by hand**, so destinations, arrival times
  and even speeds can be stale or plain wrong.
- **Routes of planes** (from, to, airline) are looked up by callsign at
  adsbdb.com and can be out of date.
- **Trails**: a ship's trail reaches back 24 hours where Open Waters has it;
  a plane's starts when Planeteer - MAATS first sees it.
- **These services owe nobody anything.** They are hobby-run, with no
  guarantee. Open Waters in particular is young. If one is down, its row in
  the Feeds pop-up (the bottom bar's Feeds button) says "failing", with a line saying when Planeteer - MAATS tries again.

Open Waters offers a free personal token that raises its limits. Planeteer - MAATS never
needs one. If you have one, paste it in **Settings, Your keys, Open Waters
token** and press **Test and save**: it is saved only if Open Waters
accepts it. (By hand instead: add `"openwaters_token": "your token"` to
`%LOCALAPPDATA%\MAATS\keys.json`. A token written in `settings.json`, as
earlier versions asked, is moved to `keys.json` at the next start.) Never
put it in this folder.

## Ship destinations

Crews type their destination by hand, as a port code ("NLRTM", "NL RTM"), a
name ("ROTTERDAM"), a trip ("FI HEL > EE TLL") or anything else ("FOR
ORDERS"). Planeteer - MAATS reads that text into a place and shows it in the
ship's details, for example:

- "NLRTM - Rotterdam, Netherlands": a port code it found;
- "Rotterdam, Netherlands (NLRTM)": a name it found, with the place's code;
- "*probably* Harwich, United Kingdom": a name that matched, but not
  certainly (the word "probably" stands in italics before it);
- "FIQHV - Finland": a code whose country is known but whose town is not
  (not clickable; the small note under it says why, and "probably a port
  code" when the text may not be a code at all);
- for a ferry that types both ends ("EEVAN<>FIHEL"), the end it is heading
  for, judged by its course, with a note saying so; or, when that cannot be
  told (moored, slow, sailing across), "*probably* between ... and ...",
  not clickable;
- the text alone, as typed, when it cannot be read.

Under it, in small grey letters, stays what the ship sent (`as sent:
"FI HEL > EE TLL"`), and "from ..." when the text names where it came
from. **Click the place** and the map lets go of the ship (it stays
selected, its panel stays open), flies to show both the ship and the place
(or the place alone, when they are too far apart to fit), and a white ring
pings there for about six seconds with the place's name. A dashed white
line runs from the ship to the place, with the distance and the words "in
a straight line" and "not the sea route"; for a ship under way also a
rough time ("about 11 h at 10.0 kn (rough, straight line)"). The button
**Center** on the tracking strip (or **T** or **Esc**) flies
back and follows the ship again.

**The place lists.** The names come from four free lists that
`tools\get_places.py` downloads once into `%LOCALAPPDATA%\MAATS\places\`
(never into this folder) and builds into one file, `places.sqlite`:

| List | What it gives | Terms |
|---|---|---|
| [GeoNames](https://www.geonames.org/) cities1000 | about 172,000 towns and cities with their country and region | CC BY 4.0: the credit "GeoNames" is shown in the Credits panel |
| [Wikidata](https://www.wikidata.org/) | about 46,000 port codes (UN/LOCODE) with a point | CC0 |
| [Natural Earth](https://www.naturalearthdata.com/) | about 1,000 ports, country outlines (also carried by the app itself), about 300 seas, straits and gulfs with their outlines | public domain |
| [OurAirports](https://ourairports.com/data/) | about 49,000 airports with their codes and runways, for the place search and the airports on the map (never matched to a ship) | public domain |

`get_places.py --dry-run` says what it would download, `list` what is
installed, `--build-only` rebuilds from what is already here, `--refresh`
fetches everything again. Run it again after 30 days to bring the lists up
to date, or whenever it said a part was missing: it then asks only for what
is missing. Its last line says "SUCCESS" when everything arrived, and
"SUCCESS, with gaps: run the tool again later for what is missing" when
something did not (a part of Wikidata's list, or a file that arrived but
could not be read; such a file is fetched again on the next run). Only one
run at a time: a second one stops at once. If Planeteer - MAATS is open
while it builds, the new file is used from the next start.

The honest limits:

- **About four in ten destination texts stay unread**, on purpose: when
  the text is not clearly one place, Planeteer - MAATS shows it as typed
  rather than guess. Small harbours that are in no list (many Dutch ones,
  Port Fourchon), anchorage codes, fishing grounds and junk such as
  "XX XXX>?? ???" are the usual ones.
- **"probably" means a name matched.** Planeteer - MAATS picks the matching
  port nearest the ship, and refuses when two places of that name are both
  plausible, or when a town of that name is much nearer than any port of it
  ("NEWCASTLE" off England is not sent to Australia; the price: "ROTTERDAM"
  typed by a ship just off New York, where a Rotterdam lies inland, is left
  as typed). A country's name alone ("PANAMA") is never more than
  "probably". It can still be wrong: a text that looks like a code may be a
  village's name.
- **Wikidata is slow to answer** the code list; the tool asks it in six
  parts and names any part that did not arrive. Codes of a missing part
  then give only their country until the tool is run again.
- **The line is not the route.** It is a straight line over the globe,
  across land if need be; the time is that line at today's speed.
- Nothing is asked online to read a destination: only the file on this PC.

## Search

Click the find box at the top (always open: "Ship, plane, place or
position"), or press **/** (or **Ctrl+F**), and type. The list shows, as you type:

- **ships and planes transmitting now**, by name, call sign, IMO or MMSI
  number, registration or ICAO address (only those of a layer that is on);
- **places**, from the place lists on this PC, under the heading "Places":
  countries, towns and cities, ports (by name, or by port code: "NLRTM",
  "NL RTM"), airports (by name, or by their codes: "LHR", "EGLL"), seas,
  straits and gulfs (and, with the downloaded lists, the well-known straits
  and canals the news follows, such as Hormuz and Suez). Each row says what
  the place is and where: "City · South Holland, Netherlands · NLRTM".
  Several places share a name: the region and the country tell them apart,
  and "Portland, US" narrows to one country, "Portland, ME" or "Paris,
  Texas" to one region. "St" and "Saint" are the same word. A place found
  only by another of its names comes after the places of that name and
  says so ("City · Hong Kong · also called Victoria");
- a **typed position**, read before anything else: "51.5, -0.1",
  "51.5N 0.1W", "51°30'N 0°7'W", "51 30 N 0 7 W", "53-36.00S 036-23.00W".
  Two whole numbers ("12 34") and a single number (an MMSI) are not
  positions.

**The order.** Codes and exact names come first: "Rotterdam" lists the
city and the port before a ship called ROTTERDAM EXPRESS, but a ship called
exactly ROTTERDAM comes before the city, and "9234567" or a callsign lists
the craft first. Whichever section is in front shows at most five rows
before the other, so nothing is buried. Down, Up and Enter choose, as for
ships.

**Choosing a place** closes the box and flies the map there: a country or a
sea to fit the screen, a city or town close in, a port or an airport closer
still, a typed position at zoom 10. A white ring pings it with its name. If
you were tracking a ship or plane, it stays selected and **Center** on the
tracking strip (or **T** or **Esc**) takes you back to it. The place stays on
the map, named on the place bar at the bottom middle with **Remove**; its
cross, a click on bare map or **Esc** takes the place's ring and name off the
map.

**Without the place lists** the line under the box says so ("Places are
not searched: the place lists are not downloaded...") and points to
Settings, Data, **Download place lists**; typed positions work all the
same. Nothing is asked online while you type: places come only from the
file on this PC.
A place file built before 4 December 2026 finds an airport by its
four-letter code but not by its three-letter one (the line under the box
says so when you type three letters), and shows a sea at its
middle instead of its whole outline: press **Update place lists** in Settings, Data (or
run `tools\get_places.py --build-only`, which needs no internet) to add
both.

## Ship filter

The **Filter** button straight under the Ships switch (or **F**) opens a
small panel over the map with four tabs. Each is a list of tick boxes, each
box with the number of ships held that have it, and "All" and "None":

- **Flag**: the country of the ship's MMSI number, known for nearly every
  ship. A find box narrows the long list ("gre" finds Greece; capitals and
  accents do not matter).
- **Type**: ten groups (cargo, tanker, passenger, fishing, tug or service,
  pleasure, high-speed, military or law enforcement, other, not reported);
  the "+" beside a group shows its detailed kinds ("Cargo ship, hazard
  category A", ...), each with its own box.
- **Registered in**: where the ship is registered, which can differ from its
  flag. **Known only for ships whose details you opened**: Open Waters gives
  it only in a ship's own record, fetched when you click the ship, and
  Digitraffic never gives it. The tab always says for how many ships it is
  known, and "Not known" is a box of its own. It is never guessed from the
  flag.
- **AIS class**: A (ships) or B (small craft), from the kind of transponder.
  Digitraffic does not say; its ships get a class only when Open Waters hears
  them too, otherwise "Not known".

A tick changes the map at once. Ships that do not pass are not drawn, take
no hover card and no click, and are not counted: the Ships counters count
only the ships that pass (the top strip then says "filtered" instead of
"known"). With the panel closed, a line in the top left corner of the map
says "Filtered: 1,204 of 18,900 ships"; its **Clear** shows every ship
again. The search still finds every ship and marks a hidden one "hidden by
your filter"; choose it and the map flies there and tracks it, so it shows
while you track it. The filter is saved in `settings.json` as `ship_filter`
and kept between starts (a broken one is ignored: no filter). Esc, the cross
or **F** closes the panel; a click on the map does not, so you can pan and
watch the dots change.

What a new kind of value does depends on how you got there: if you started
from everything and unticked some boxes, a flag (or type, or registry) that
shows up later is shown, and its box comes ticked; if you pressed **None**
and ticked some, a newcomer stays hidden, its box unticked. So unticking
"Not known" under Registered in means "only ships whose registry is known":
a ship joins as soon as you open its details and its registry arrives.

## Plane filter

The **Filter** button straight under the Planes switch opens the same panel
on its **Planes** side (the switch at the top of the panel turns it between
Ships and Planes). It works like the ship filter: tick boxes with the number
of planes held, "All" and "None", a tick changes the map at once, and a line
over the map says "Filtered: 97 of 783 planes" with **Clear** (under the
ships' line when both are set). Five tabs:

- **Airline**: from the first three letters of the callsign ("BAW123" is
  British Airways). Names come from a small list taken from Wikidata (public
  domain); an airline code missing from it is shown as itself, "NAX (name
  not in the list)". Planes flying under their registration or a crew's
  word ("GABCD", "SAVAGE92") are **Private or unknown**, at once when a
  plane changes to such a callsign; a plane that stops sending a callsign
  keeps its airline. A find box finds an airline by name or code. In a
  minute around London, 84 in 100 airline flights had a name. With the
  made-up test fleet the names are made up and the panel says so.
- **Type**: families (narrow-body and wide-body airliners, regional
  airliners, business jets, light aircraft, helicopters, military, gliders
  and balloons, other types, not reported); the "+" shows the type codes
  ("A320", "B38M") inside a family, each with its own box ("Not reported"
  has no "+": there is nothing inside it).
- **Country**: the country that gave the plane its radio address (each
  country hands out its own block of addresses), the same names as the
  ships' flags. Nothing is looked up anywhere else; an address that is not a
  real one is "Not known".
- **Kind**: airliner, cargo airline (only airlines known to fly cargo only),
  business jet, light aircraft, helicopter, military, glider/balloon/drone,
  other, from what the plane says about its size and the military marks.
- **Altitude**: on the ground, below 10,000 ft, 10,000 to 30,000 ft, above
  30,000 ft. A plane climbing into another band is judged again with its
  next report.

A plane you track is always shown, and its details say so when the filter
would hide it; the search still finds every plane and marks a hidden one.
Planes hidden at their owner's request stay exactly as the feed shows them.
Saved as `plane_filter` in `settings.json`.

## Plane shapes

Zoomed out, every plane is a small dot, coloured by what kind of plane it
is: thousands of them stay quick and readable. From zoom 8.5 on (a region
the size of a big city), each plane becomes its own shape, pointing the way
it flies, in the same colour:

| Shape | What it means | For example |
|---|---|---|
| Four-engine jet | four engines under swept wings | Airbus A380, Boeing 747, A340, Il-76 |
| Twin-engine wide-body jet | two big engines, a broad body | Boeing 777, 787, 767, Airbus A330, A350 |
| Twin-engine jet | two engines under the wings | Airbus A320 family, Boeing 737, 757 |
| Jet with engines at the tail | no engines on the wings | CRJ, ERJ-145, MD-80, Fokker 100, business jets |
| Twin turboprop | two propeller engines, straight wings | ATR, Dash 8, Saab 340, King Air |
| Four-engine turboprop | four propeller engines | C-130 Hercules, A400M |
| Single-engine propeller plane | one propeller at the nose | Cessna, Piper, Cirrus, PC-12 |
| Light twin propeller plane | two small propeller engines | Baron, Seneca, Diamond DA42 |
| Helicopter | crossed rotor blades | every helicopter |
| Fast military jet | short swept wings, a pointed nose | F-16, Typhoon, Rafale |
| Glider | very long thin wings | gliders |
| Balloon or airship | a round envelope | balloons and airships |
| Drone | four rotors | unmanned aircraft |
| Plain plane | the shape is not known | no type and no size sent |

The shape comes from the plane's type when the app's small table of about
380 types knows it, else from the size category the plane itself sends,
else from what kind of plane it is. A military plane whose type is not known
is drawn as a fast jet only when it says it is one. Zoomed far in, a plane
is drawn at its real wingspan, but never smaller than about 26 pixels; the
hover card and the details panel name the shape in words. The shape is only
how a plane is drawn: the plane filter's "Kind" is unchanged. Every shape is
drawn by the app itself.

## Favourites

Star the ships and planes you care about, and keep an eye on them in one
list.

- **Starring.** Open a ship's or a plane's details and press the star by its
  name (or press **\***). Press it again to take the star away. Only what the
  app receives at that moment can be starred, up to 200 favourites. A plane
  that sends no fixed address cannot be starred: it could not be told apart
  from the next one. The hover card says "In your Favourites" for a starred
  one.
- **The list.** The star button under the Planes switch (or **J**) opens
  the Favourites list on the left. Each row says whether the favourite is
  live (moving, with its speed, or stopped) and near which port or town, or,
  when the app does not receive it now, when and where it was last seen
  ("Out of range": planes are received only round the area on screen, ships
  in view or in the live streams; "Ships are off" or "Planes are off" when
  that layer is switched off). A click on a live one tracks it, a click on
  one out of range shows where it was last seen; the cross removes it.
  **Esc** closes the list.
- **Where they have been.** While Planeteer - MAATS runs, the positions of
  your favourites are written to a file on this PC,
  `%LOCALAPPDATA%\MAATS\favourites\favourites.sqlite`: a ship's at most once a
  minute and a plane's about every 15 seconds while it moves, much less
  often while it stays put. They come only from what the app already
  receives for the map: no feed is asked anything more for them, and nothing
  is recorded while the app is closed. Nothing is sent anywhere. Positions
  older than a year go, and so do the oldest when there are more than
  200,000 for one favourite, 1,000,000 in all, or the file passes about
  80 MB. **Settings → Data → Favourites' recorded positions → Clear**
  (pressed twice, as it cannot be undone) deletes every position, and any
  copy of an unreadable favourites file that was set aside; your favourites
  stay. Removing a favourite deletes its positions too.
- **Planes hidden at their owner's request are never kept.** A plane whose
  owner has asked for it not to be shown publicly cannot be starred. If one
  you starred becomes hidden, recording stops and every position kept of it
  is deleted as soon as the app next receives it (it learns of the owner's
  request only from what it receives); its row then says only that it is
  hidden, and you can remove it.
- **Moving them to another PC, or keeping a copy.** **Settings → Data →
  Move your favourites → Export favourites…** opens Windows' own Save box:
  your favourites and every position recorded for them go into one file
  (`.json.gz`), where you choose. **Import favourites…** opens Windows' Open
  box and adds such a file to what you have: favourites not here are added,
  a name changed more recently wins, positions are added to those you have
  (nothing of yours is lost), and the line under the buttons says how many
  ("Added 3 favourites, updated 1, 12,400 positions added."). A plane
  hidden at its owner's request goes into the file only as hidden, with no
  position, and never gets positions from a file. Positions older than a
  year and the caps above apply as usual; a file from a newer version of
  the app is refused, and an import that would make more than 200
  favourites imports nothing. The file is not locked or encrypted: anyone
  who has it can see where your favourites have been. Export and Import
  work only in the app's own window (not in a browser).
- **Trips and tracks.** In the Favourites list, the button beside a
  favourite's star opens its trips in the list's place: for a ship its
  voyages and port stays ("Voyage: Port of Rotterdam → Helsinki", "Stay
  near Helsinki, 3 d"), for a plane its flights (from take-off to landing,
  with how high it flew), newest first, each with when, how long and how
  far. They are worked out from the positions the app recorded, so a part
  it did not see (the app was closed, or the ship or plane was out of range)
  says "part not seen", and an end it did not see says "Start not seen" or
  "landing not seen". A ship counts as staying somewhere when it keeps
  within 2 km for at least 2 hours; a plane is on the ground when the feed
  says so (or it is slower than 40 knots with no height). Places are named
  after the nearest port (or airport) or town in the place lists on this PC
  (**Settings → Data**); without them a place is shown as a point.
  **Show track** draws where it went on the map, with dates along the way
  and a faint line across the parts not seen; press a trip to see only that
  part, press it again for the whole track. **All favourites** goes back to
  the list; closing the list takes the track away.
- **Saving one favourite as a file.** Under its trips, choose Positions or
  Trips and press **CSV…** (for a spreadsheet) or **GPX…** (for map and GPS
  programs): Windows' own Save box opens and the file goes where you choose,
  with a line crediting where the positions (and place names) came from.
  Times are in UTC. With a trip chosen, only that part is saved. A plane
  hidden at its owner's request has no trips, no track and no file. This
  too works only in the app's own window.

## Cameras

Planeteer - MAATS shows only cameras whose owners publish them for everyone, under terms
that allow it. It keeps no picture, never touches a list of unsecured
cameras, and builds nothing for a source whose terms say no. Nothing is
fetched until you switch **Cameras** on. The first time, the lists of all
sources arrive in under a minute; they are then kept in
`%LOCALAPPDATA%\MAATS\cameras` and asked for again at most once a day.

What is covered ("Sources" on the Cameras row of the Feeds pop-up opens the full list, with
each source's state and a switch):

- **Still pictures**, shown inside Planeteer - MAATS: Finland (2,276), ALERTCalifornia
  (1,258), British Columbia (1,045), Hong Kong (1,013), Austin (824), London
  (804), Iowa (560), Iceland (499), Madrid (357), Toronto (336), Calgary
  (221), Alaska's volcano and airfield cameras (196), Queensland (135),
  AviationWX airfields (106), NOAA buoys (63), Bizkaia (60), the Great Lakes
  (39), Iowa Mesonet (31), Lyon (15).
- **Live streams** in YouTube's own player: 33 hand-picked ones at ports,
  canals and airports, drawn in deep crimson on the map from zoom 5. Each
  says who runs its camera, in plain words: the port or airport itself
  ("Run by the Port of Rotterdam"), a webcam channel or broadcaster ("Run
  by StreamTime Live, not by the port"), or "Who runs this camera is not
  known". Dublin Port's streams say "The video runs about 10 minutes behind
  real time", as the port delays them on purpose. Nothing is fetched
  from YouTube until you press play. A stream uses data all the time it
  plays (often 0.5 to 1.5 GB an hour), so it plays only while you can see
  it: Stop, closing the panel, the News tab, something opened over the
  player, or the window hidden or minimised stops it, and it waits for you
  to press play again.
  The player is YouTube's own. Before the first stream plays, a short note
  says so, once: YouTube sees which stream you watch and may set cookies in
  the app's window (the window forgets them when it closes), with links to
  [Google's Privacy Policy](https://policies.google.com/privacy) and
  [YouTube's Terms of Service](https://www.youtube.com/t/terms). Its Play
  button agrees, and Settings, Cameras shows the note again. A link to
  YouTube's Terms sits beside the player, and YouTube's own links in the
  player open in your browser. Planeteer - MAATS itself tracks no one: no
  analytics, and its only cookie is the window's own sign-in key, which goes
  only to the app's engine on this PC.
- **Links only** (a marker and a button that opens the owner's page in your
  browser; Planeteer - MAATS has not checked those pages): OpenStreetMap's webcam links
  (9,901), Quebec (683), Vancouver (221), Luxembourg (94), New South Wales
  harbour entrances (23).
- **Off unless you switch it on** in the list of sources (or in Settings,
  Cameras): Spain's DGT (1,982
  pictures; its legal notice speaks of personal and private use, so the
  choice is yours) and New South Wales roads (its pictures did not load when
  checked).

The honest limits:

- Markers appear from zoom 9 (the live streams from zoom 5). A crowded view
  shows 500 at most and says so.
- A link-only camera opens a page Planeteer - MAATS has never looked at. Planeteer - MAATS refuses
  the links it can tell are a camera's own server or a directory of
  unsecured cameras, names the site the button leads to, and says when the
  page is not a secure one; it cannot vouch for what the page shows.
- A picture is as fresh as its owner makes it: a new one every minute to
  every fifteen, depending on the source. Planeteer - MAATS says when it loaded the
  picture, and never asks more often than every 30 seconds.
- **Iowa's 690 live-video cameras show a still picture**: Planeteer - MAATS cannot play
  that kind of video yet.
- YouTube positions are set by hand and can be a few hundred metres off. A
  stream whose owner restarts it may stop playing until the list is updated.
- Hong Kong's terms include an indemnity; Planeteer - MAATS is a free viewer, and the
  credit they ask for is shown with every picture.
- ALERTCalifornia's licence is non-commercial: fine for this free app.

### More cameras with your own Windy key (optional)

[Windy Webcams](https://www.windy.com/webcams) lists tens of thousands of
cameras world-wide. Planeteer - MAATS ships no key. If you want them, make a free
Webcams API key at [api.windy.com](https://api.windy.com/keys) (Settings,
Your keys, "Get a free key at api.windy.com" opens that page) and paste it
in **Settings, Your keys, Windy webcams key**, then **Save**. **Test** asks
Windy once whether it accepts the key. The window reloads once after the
first key, and Windy's cameras show from zoom 9 while Cameras is on.

By hand instead, the same key goes in a file `keys.json` in the data folder:

```
%LOCALAPPDATA%\MAATS\keys.json
{"windy_webcams": "your key"}
```

Never put a key in this folder. Planeteer - MAATS then adds a "Windy Webcams" source: it
asks Windy for the area in view (from zoom 9), keeps each area for six hours
in memory, and stays at a fifth of Windy's own request limit. Windy's player
in the panel is always its time-lapse; where a camera also has a live stream
of its own, the panel offers "Open the live stream in your browser"
instead of playing it inside the app. The key is used
only by the engine, in a request header to api.windy.com: it never reaches
the page, a log line or an error message. On the free tier the pictures are
small (400 by 224), and Windy asks for its line "Webcams provided by
Windy.com" and a link back with each picture; Planeteer - MAATS shows both,
the line right under Windy's picture and player where its time-lapse player
is there, else under Credit with the other credits.

## The weather readout

With **Weather** on, the top strip shows the temperature, the wind (speed
and an arrow pointing where it blows to) and the conditions of the area in
view. It is the average of nine points spread over the view, fetched from
[Open-Meteo](https://open-meteo.com/) in one request when the view comes to
rest, and again every 15 minutes. When the view is wider than about 1,500 km
an average would mean nothing: the readout then gives the weather at the
middle of the map and says "at centre". It is the model's current weather,
not a measurement at a station, and not for navigation. Open-Meteo's free
service is for non-commercial use; Planeteer - MAATS stays far inside its limits.

**Weather under the mouse.** While Weather is on, leave the mouse still over
the map for a moment and a small card appears beside it with the weather at
that spot: the temperature, what it feels like, the wind (where it blows
from, and how strong) and its gusts, the sky (clear, rain, snow...), the
chance of rain, the humidity and the local time there. It works on the flat
map and on the globe.

- It is asked from Open-Meteo only when the mouse rests, never while it
  moves, for a square of about 5 km around the spot, and remembered for 15
  minutes: coming back to the same place asks nothing.
- There is no card over ships, planes, cameras or any other marker (they
  have their own card), over panels, or in space beside the globe; none
  while you drag, zoom or spin the map, or on a touch screen. While you
  track a ship or plane the card still comes, and stays while the map
  follows it.
- Move the mouse and the card goes; **Esc** puts it away until the mouse
  moves on (that Esc closes nothing else). Switching Weather off stops it
  at once.
- If the weather could not be read, the card says when it will try again,
  and does so if the mouse is still there.
- The card and the readout share one daily allowance, well inside
  Open-Meteo's free limit. After a great deal of pointing the card may say
  it is paused for a little while, or on a heavy day for the rest of the
  day; the readout keeps a share of its own and goes on.

## Weather maps

Under **Weather maps** in the right toolbar, **Temperature** (key **H**) and
**Rain** (key **U**) colour the whole map with a forecast, one at a time,
under the place names and borders so that those stay readable. A card at the
bottom left of the map has the legend (in °C or °F, mm/h or inches an hour,
as Settings' units say), a **time slider** from now to 48 hours ahead in
3-hour steps, an **opacity** slider (it is remembered), the model run ("GFS
run 06 UTC, valid 14:00 your time") and how old the forecast is.

- The forecast is NOAA's Global Forecast System (GFS), from NOAA's open
  data on Amazon's servers: free, public domain, no key. Planeteer - MAATS
  asks only while a weather map is on, and only for the one field on show
  at the time chosen: an index file and one piece of the big forecast file,
  about 0.7 to 0.9 MB. A new run is fetched at most every 6 hours; "now"
  moves on in 3-hour steps.
- The fields are kept in the data folder (`weather\gfs\`), the newest two
  runs only (about 1 MB per colour map and time, half that for the wind: a
  few MB as a rule, about 96 MB at the very most if every time of all three
  maps of both runs was looked at),
  so the maps open without the
  internet. If NOAA cannot be reached the saved forecast is shown and the
  card says how old it is ("Saved on this PC, 14 h old"). With nothing saved
  yet, the card says what went wrong and when it tries again; a time NOAA has
  not published yet is said so ("NOAA has not published this time yet") and
  does not hold up the other times.
- **Rain** is all that falls, snow counted as the water it melts to (the card
  says "Rain and snow forecast"): in winter a band over Russia or Canada is
  mostly snow.
- It is a forecast of a world model about 28 km apart, not a measurement:
  local showers are smoothed out, and a run is ready about 4 to 5 hours
  after its hour, so "now" comes from a run 5 to 11 hours old. Not for
  navigation.
- **Wind** (key **B**) draws the forecast wind 10 m above the ground as
  thin moving lines with short fading trails, over Temperature or Rain or
  alone, under the ships and planes; the card adds its legend in km/h,
  knots or mph (Settings' units). Its time is the slider's, as for the
  colour maps. While you drag or zoom the map the lines pause, and start
  again when it rests. If Windows is set to show less motion (Settings,
  Accessibility, Visual effects, Animation effects off), or if the lines
  would make the map too slow on this PC, still arrows are drawn instead.
  It is fetched from the same NOAA forecast, only while Wind is on (one
  more piece of the forecast file per time). For a time NOAA has not
  published yet no wind is drawn (the card says so), never the wind of
  another time.
- **Rain radar:** with Rain on, the card offers **Forecast** and
  **Radar**. Radar shows the rain and snow weather radars saw in the last
  minutes, from RainViewer (free, no key; credited "Weather data by
  RainViewer" on the card), with its time ("Radar, 15:20"); the newest
  picture is looked for every 10 minutes while it is on. Only places with
  weather radars have it (not the open sea), and RainViewer draws no detail
  closer than its zoom 7, so close in the pictures are enlarged. Pictures
  are fetched by Planeteer - MAATS itself, at most 100 a minute (a fifth of
  what RainViewer allows), and kept in memory only. "No radar now" means RainViewer had no picture to give.
  If RainViewer asks Planeteer - MAATS to slow down, new radar pictures stay
  blank for a while, and the card says so in the warning colour and when
  they come back.

## Day and night

**Day and night** (right toolbar, under Globe, or the key **D**; off until
you switch it on, then remembered) shows which part of the world is in
daylight and which is in night, as Google Earth does:

- **The night side** is gently darkened in a deep blue-black, a little
  darker on the Operations and Satellite looks. Day is left as it is.
- **Dusk** is a soft band along the line between day and night: the map
  darkens bit by bit from sunset until the sun is 12 degrees below the
  horizon (when the sky is dark), so there is no hard edge.
- **City lights** glow on the dark side, warm and soft, brighter for
  bigger cities, coming on through dusk. They fade away as you zoom in
  (from zoom 5, gone by zoom 8), so they do not cover the streets; the
  night shading stays. They come from the free place
  lists (Settings, Data; the same download as place search): the towns of
  20,000 people and more. Without the place lists there are no lights, and
  the switch's tooltip says so; the shading works the same. If the lights
  could not be read for a moment, the tooltip says that instead, and they
  are tried again every minute.
- **The time:** the real time, moved on every minute. While the forecast
  (Temperature, Rain or Wind) is on, its card says "Day and night follows
  this time"; choose a later time there and the night of that time is
  shown; back to now when you choose "now" or switch the maps off.
  The switch's tooltip says which time is shown.
- It lies under the place names, borders and weather colours, and under
  the ships, planes and everything else drawn on the map. It works on the
  flat map (across the 180 degree line too) and on the globe.
- Nothing is downloaded for it: the sun's place is worked out on this PC.

## Sky and spin

On the globe (not the flat map), zoomed out far enough for space to show
round the ball:

- **Stars:** the 1,446 brightest stars (to magnitude 4.9), each at its true
  place in the sky, bigger and brighter by its brightness, a little fainter
  on the lighter looks. They turn with the earth: the sky makes one turn in
  23 hours 56 minutes, and they move with the ball when you drag or turn
  it. They are always behind the earth, never over it, the ships or the
  panels.
- **The Moon:** the real Moon, with NASA's pictures of its surface and its
  hills and craters, in the direction it really is from the earth's centre
  now and lit by the Sun as it really is, but drawn much nearer than it is
  (otherwise it would show only when straight behind the earth). It can be
  in front of the earth or half hidden behind its edge. While you drag or
  turn the globe, a Moon over the earth fades to a quarter so that you can
  see what is under it, and comes back once the globe rests. Point at it
  for a small card: "The Moon is overhead at 25.85 S, 164.67 E", its true
  distance, and "Click to look closer". The card needs a pointer: the
  keyboard does not reach it yet. Without WebGL2 it is the old plain grey
  sphere behind the earth.
- **Looking at the Moon:** click it and the map flies out to it, the Moon
  half the window high. You see it as it really is from out there, often
  its far side, which never faces the earth. Drag to turn it, scroll (or
  pinch, or press + and -) to come nearer or go back, and the arrow keys
  turn it too; Home undoes your turning. "Turn to the side we see from
  Earth" brings round the face we know. Esc, a click on the earth or "Back
  to Earth" take you back to the view you were at. Searching for a place
  or choosing a ship closes it where the map is going.
- **The Sun:** a pale yellow-white disc with a soft glow, in the direction
  it really is now, brought in and enlarged by the same amounts as the
  Moon, so the two look about the same size from the earth, as they really
  do. It is behind the earth when you look at the night side, so that is
  when it shows, just beside the ball (looking at the day side, it is
  behind you). Point at it (or click it) for its card: where it is
  overhead and its true distance. This works on any part of it you can see,
  even when it is half hidden at the edge of the ball. The card needs a
  pointer: the keyboard does not reach it.
- **Spin:** fling the globe to set it turning: drag it sideways and let go
  while you are still moving it. It keeps turning the way you flung it,
  fast at first, then slower and slower down to about once in four minutes
  zoomed out (slower closer in), and keeps that speed and that way. Only
  the sideways part of the fling counts: the globe does not tip up or
  down. A drag you let go of slowly leaves the globe still, with the
  map's usual short glide. Pointing the mouse at something that shows a
  card (a ship, a plane, a camera, a news pin, a race, a hazard, a port or
  an airport, the Moon or the Sun) or at a group of markers pauses it, so
  that you can read the card; so does a group's menu while it is open, or
  the keyboard on a group. Move away and it goes on after a moment, at the
  slow speed, the same way; moving from one marker to the next close by
  keeps it paused. Pausing never starts a globe that is still, and a touch
  screen has no pointing, so a finger never pauses it. It stops, and stays still until the next fling,
  when you click or press on the map, scroll or zoom, use a key that moves
  the map, when anything else moves the map (a flight to a news item, a
  search), when a ship or plane is selected, when you open the Moon's
  close-up, and on the flat map. Moving
  the mouse over the map does not stop it, and nor does resizing the
  window or opening a side panel. While the window is hidden or minimised
  it waits, and goes on at the slow speed when you are back.
  There is no switch for it in Settings any more. If Windows is set to
  show less motion it never turns; if this PC draws the map too slowly
  while it turns, it stops, and a fling does not start it again until the
  app is opened again.
- Nothing is downloaded for it: the stars and the Moon's pictures come with
  the app, and the Moon's and the Sun's places and the turning of the earth
  are worked out on this PC.

## News

With **News** on, the right-hand panel gains a News tab: a list, newest
first (with the few gravest items that are on the map repeated above it,
under "Most serious on the map"), that can be narrowed by topic (sinking, strike, closure, port, canal or strait,
weather, conflict and security, accident, oil and fuel, rates and trade, air
cargo, other) or to what is on the map. Nothing is fetched until you switch it on;
everything stops when you switch it off. No key, no sign-up, no account.

**Busiest places** (0.3.36), beside **Newest** at the top of the News tab,
lists the countries and named seas with the most separate stories in the
last 24 hours: each with its count, a dot in the colour of its most serious
story, and its newest headline. A story told by several publishers counts
once; it is a plain count, not a danger level. Click a place to see its
stories in the list and on the map, and "Back to busiest places" to return.
Nothing new is fetched for it: it counts the news the app already holds, with
the same topics and sources.

**Busy places on the map** (0.3.48): while News is on, soft violet rings
mark the ten busiest places on the map. The bigger the ring, the more
stories; the count stands on a small tag at the top of each ring. Point at a
tag for the place's name, its count and how serious its most serious story
is, a notice or a warning (never a headline). Click the tag, or right-click it and choose **Open
its card**, to see that place's news in the News tab, as if you had chosen it
under Busiest places; "Back to busiest places" takes you to its row. Closer in
than zoom 7 only the tags stay. Each place under Busiest places also has a
**Watch** button: it opens the naming step of **Watched areas** (below) with
the place's box. For a country that is the box round it, so news close by
counts too; a country too wide or too tall is cut to its middle part, and one
that reaches a pole cannot be watched (draw a part of it instead). For a sea,
only the waters near its point are watched: draw a larger area for the whole
sea. A very small country gets a box a little larger than itself. Check the
name and press **Save**. The rings are on unless you hide them: to hide
them, switch off **Show the busiest places on the map** in **Settings,
News**. Nothing new is fetched or kept for the rings: they count the news the
app already holds, and only that setting is saved (a place you watch is kept
like any other watched area).

**World today, from Wikipedia** (0.3.37) stands under the busiest places:
short world events from Wikipedia's
[Current events](https://en.wikipedia.org/wiki/Portal:Current_events) page,
grouped as Wikipedia groups them ("Armed conflicts and attacks", "Disasters
and accidents" and so on), one day at a time: today, yesterday or the day
before (Wikipedia's days are UTC days; early in the day it opens on yesterday
until today's page fills). A line under the busiest places' heading leads
down to it. Each event shows its topic, Wikipedia's sentence as
written (three lines, "More" for the rest; a very long entry is shortened),
the outlets it cites, up to four
place buttons that fly the map there, and "On Wikipedia", which opens that
day's page in your browser. An event whose places lie together (a town, a
port, an airport or a stretch of water) gets a small white diamond on the
map (events at one place share one); one that names only a country, or
places far apart, gets none. Clicking an event's words brings its diamond
into view. "On the
map" hides the diamonds. The page is read at most every 30 minutes while
News is on, and only then; the last copy is kept on this PC
(`news\world-today.json` in the data folder, today and the two days before,
nothing older) so
that it shows at once next time. These events are not counted in the busiest
places, the newest list, the alerts or the country cards. The text is by
Wikipedia's contributors, under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), credited
under the group; volunteers keep the page up and it may change during the day.
Switch it off in **Settings, Sources** (the "World today" group).

There are three kinds of item, and the difference matters:

- **Press headlines.** From the RSS feeds of gCaptain, Splash247, The
  Maritime Executive, MarineLink, Seatrade Maritime, the Journal of Commerce,
  Container News, Marine Insight, Air Cargo News, STAT Times, OilPrice.com
  and The Loadstar, each asked at most every 15 minutes. Planeteer - MAATS shows **only
  the headline as published, the publisher's name, the age, and a button
  that opens the article in your own browser**. No article text, no excerpt,
  no summary, no picture. That is not laziness: not one of these publishers
  permits its text, a summary of it or its picture inside another app, and a
  machine-made summary is still made from their text
  (each one's terms were read). Planeteer - MAATS does not even
  keep the rest of the feed in memory. When two publishers carry the same
  story in much the same words it is shown once, with "also in".
  The **Panama Canal Authority**'s own news feed is there too, but **off
  until you switch it on** in **Settings, News**: its terms allow personal,
  non-commercial use only, and Planeteer - MAATS does not decide that for
  you. Switched on, it is asked at most once an hour (it publishes a few
  items a month and asks programs to wait between visits). The Journal of
  Commerce, MarineLink, Seatrade, STAT Times and OilPrice.com also say
  "personal use" in their terms; they stay on, as before.
  **More feeds (7 December 2026)**, to fill the thinner topics: the UK's
  Marine, Air and Rail Accident Investigation Branches (GOV.UK, Open
  Government Licence), the European Maritime Safety Agency, Ports Europe
  and LNG Prime, on from the start; Railway Gazette International,
  RailFreight.com, RailwayPRO, Transport Topics, Logistics Manager, The
  Waterways Journal and Offshore Engineer, **off until you switch them
  on**: their terms allow personal use only; and Baird Maritime, Global
  Trade Magazine, DC Velocity, Land Line, CargoForwarder Global and Payload
  Asia, on from the start: no terms page granting or refusing use could be
  found, and the owner chose to have them on, like gCaptain, Splash247,
  The Maritime Executive and Air Cargo News, which have none either. Each
  was checked by hand, one by one, before it was added (the details are in
  `docs/ARCHITECTURE.md`, "More news sources (7 December 2026)").
  **More feeds (10 December 2026)**, so that the Area button finds more of
  the world: HM Coastguard (GOV.UK, Open Government Licence), EASA's news,
  Ships & Ports (Nigeria), Freight News (South Africa) and Maritime Gateway
  (India), and, in a new group "Regional and local news", MercoPress,
  Mexico News Daily, The Tico Times, Buenos Aires Times, Agência Brasil (in
  Portuguese), Premium Times (Nigeria), Ukrinform, ERR News
  (Estonia), Notes from Poland, Iceland Review, VnExpress International and
  Post-Courier (Papua New Guinea), all on from the start. **Off until you
  switch them on**: the Maritime and Port Authority of Singapore, Logistics
  Update Africa, ANTARA News, Middle East Eye, Africanews, Egypt Independent
  and EconomyNext (personal use only), the Bangkok Post (its feed is for
  websites; its international news and AP, AFP and Reuters stories are left
  out), Manifold Times (its terms could not be read) and Anadolu Agency (no
  terms of use found, and it sells its news). Regional headlines never set
  off the alert banner, except a ship sinking. Names written the local way
  ("Brasil", "Türkiye", "Polska") count when you look for news in an area.
- **Official alerts**, which may be shown in full and carry their own
  position: disaster alerts from GDACS (orange and red, still running; off until you
  switch it on, see below),
  earthquakes of magnitude 6 and more from the USGS, tropical storms from
  NOAA's hurricane centre, navigation warnings from the US NGA (only those
  about something adrift, wrecked or in distress, mines, firing and rocket
  areas, attacks, and satellite-navigation interference), the Royal Navy's
  UKMTO reports of attacks, hijackings and suspicious approaches on ships
  (each with its position; mostly the Red Sea, the Gulf of Aden and the
  Strait of Hormuz; the last 7 days), the EU air safety agency EASA's
  advice to airlines on war-zone airspace (a circle only where EASA gives a
  point; the others are in the list), ground stops and
  ground delay programmes at large US airports from the FAA, the US
  Energy Information Administration's short daily articles about oil and
  fuel, and (since 10 December 2026) the messages of NOAA's two tsunami
  warning centres, each at its earthquake (public domain), and NASA EONET's
  wildfires, storms, volcanoes and floods going on now, read for the whole
  world once an hour and found by the Area button where they are (no circle
  of their own in News: the Hazards layer draws them; a point far from the
  place its title names is left out). This is the in-app "summary": the service's own words or figures.
  Not every one of them is on the map: an earthquake gets a circle only
  when the USGS itself expects damage (or a port, strait or cargo airport
  lies within 100 km), and a ground delay programme is in the list only.
  Such items are labelled "Official report", not "Official alert".
- **Chokepoint facts**, which Planeteer - MAATS works out itself from IMF PortWatch's
  daily counts: "Suez Canal: 31 ships a day last week, 45 % below the same
  week a year ago". A chokepoint running under 70 % of a year ago is a
  warning on the map, under 50 % a severe one. Always with the date the
  counts reach, the IMF's credit, and the words that the comparison is
  calculated by Planeteer - MAATS. The newest day PortWatch lists is left out, because it is
  often still being counted; the item says which days were counted.

The **oil price** in the panel's header is the official daily Brent spot
price, read from the US Energy Information Administration's own web page
(public domain). It is **about a week old**, because the EIA releases the
week's figures once a week, and is always shown with its date. No same-day
oil price exists that may be used without a key or an account, and Planeteer - MAATS
signs up for nothing. (It was first read from FRED, the St. Louis Fed's
data service; FRED's terms ask apps to use its keyed API, so Planeteer - MAATS no
longer contacts FRED.) If the EIA changes its page, the oil line goes
missing until Planeteer - MAATS is adjusted; it never shows a guessed price.

In the window: **N** switches the news on and the right-hand panel gets two
tabs, **Details** (the ship, plane or camera you clicked, as before) and
**News**. Clicking a ship, plane or camera always brings Details to the
front; reading the news never stops the tracking and never moves a map that
is following something. A circle on the map is a disruption with a known
place: yellow for a notice, orange for a warning (a strike, a closure, an
attack, a sinking, a chokepoint well below last year), red for severe (a
hurricane, a red alert, a chokepoint under half of last year), with a
calm ring every 2.4 seconds (a still ring if Windows is set to reduce
motion). Hover names it; a click opens it in the News tab, and when several
items share the spot the item lists the others under "Also at this spot on
the map". A small "News"
button at the edge of the map brings the panel back after you close it.

**Symbols: what happened.** Every circle carries a small dark symbol for
WHAT happened; its colour still says HOW SERIOUS it is. The set: earthquake,
tsunami, tropical storm, flood, wildfire, volcano, weather (fog, gales, ice,
heat), strike, closure, collision or accident, sinking ship, conflict and
security, piracy, port, canal or strait, oil and fuel, rates and trade, air
cargo, and other. A tropical storm is called by the name of its sea:
hurricane in the Atlantic and the north-east Pacific, typhoon in the
north-west Pacific, cyclone in the Indian Ocean and the South Pacific (a
storm its own service calls a tropical storm or depression stays "Tropical
storm"). The hover card and the opened item say it first ("Typhoon.
Official alert, severe"), the list shows the same sign as the map, and the
**Symbols** button in the News panel opens a legend of them all. The
symbol is worked out from the headline's words, with the same care as the
topics: "tsunami of orders", "flood of imports", "storm of criticism",
"earthquake drill", "political earthquake", "fire sale" and "software
piracy" are not hazards, and the tests make sure of it. The 12 topic tick
boxes are unchanged and the symbol is extra information, not a filter;
a few headlines now get a better topic than before (`docs/KNOWN-ISSUES.md`,
"News symbols", says which). Only English words are read: a headline in
another language mostly gets the symbol "Other".
The symbols were drawn for Planeteer - MAATS (no icon library); they cost
no frames.

**What shows at which zoom.** Zoomed out, only the most breaking news is
on the map: at most 10 circles over the whole world, the most severe first
and then the newest, and never two so close that their rings touch. Each
zoom level in doubles that (20, 40, 80), and from zoom 6 every circle
shows. Sinking ships, anything in the alert banner, and the item you have
open show whatever the zoom (as long as one of their topics is ticked, see
below); an item you have just closed stays, as a read dot, until you next
move the map. The choice is made again only when the map comes to rest,
so nothing blinks in and out while you look, and after a short pan the
circles already there keep their place.

**Topics.** The "Topics" button in the News panel opens twelve tick boxes
(all ticked at first, with All and None). They filter the list AND the map:
an item shows when any of its topics is ticked, so "Strike" alone shows
every strike, and "Conflict and security" covers wars and attacks. With
none ticked the map shows no news at all, alerts included (the alert
banner itself is not filtered). Your
choice is remembered between starts, and the same tick boxes are in
**Settings, News** (apart from the sources, which decide what is fetched at
all).

**Show on map.** Every item with a position has a small map-pin button
beside its row (in the list and in the "Most serious on the map" block),
and a "Show on map" button when you open it: the map flies
there (to zoom 6 to 8) and marks the spot with a white ring for six
seconds. If you are tracking a ship or plane, the map lets go of it and the
Center button on the tracking strip brings it back. A plain
click on a row only opens the item, as before.

**Read and unread.** Once you have opened an item and closed it again, its
circle stops pulsing and stays as a still, slightly paler dot, so new
circles stand out from the ones you have read. Planeteer - MAATS remembers
this between starts (only which items, in the small file `news-read.json`
in the data folder; nothing of the news itself is kept). If an item comes
back worse (an orange storm turned red) it pulses again. With Windows set to
reduce motion, an unread circle has a still ring and a read one has none.

**A ship sinking** (a headline or official report of a ship that sank,
capsized, foundered, is taking on water, listing heavily, abandoned, or
aground and breaking up) gets a marker of its own: a ship heeled over, in
deep magenta, with a slow ring, and the "Sinking" topic. It stands at the
named ship's last known position when Planeteer - MAATS holds exactly one
ship of that name, else at the port, strait or sea the headline names,
else at the approximate sea area, else it is in the list only; the item
says which. Headlines about "sinking freight rates" or a "capsized deal"
are not sinkings, and the tests make sure of it.

**Alerts.** While the app is open with News on, a serious (orange) or
severe (red) item, or any sinking, that ARRIVES makes a banner flash at
the top of the map for about three seconds; it then stays quietly (an
orange one for two minutes, a red one or a sinking until you close it).
Nothing flashes for what is already there when you switch News on, there
is never a sound, and the banner never takes the keyboard or moves the
map. The News tab shows how many alerts came until you open it. The
"Alerts" switch in the News panel turns the banner off.

Tried with the real feeds on 2 December 2026: about 245 items a minute
after switching on (224 headlines after 12 stories told twice were folded
together, 9 official items, 12 chokepoint facts), and the circles cost no
frames. After two reviews the map is quieter and weightier than at first:
that day's four earthquakes (all rated "no damage expected" by the USGS)
and three routine airport delays are in the list without a circle; what
pulses is the Strait of Hormuz at 1 ship a day (red), two more chokepoints
and a dozen located headlines, the attacks, the hijacking and the grounding
in orange.

The honest limits:

- **Most press headlines have no place, so most get no circle, and that
  includes most real incidents.** A headline is put on the map only when it
  names one port, strait, canal, sea or cargo airport on Planeteer - MAATS's own list
  of about 470 places knows, and nothing suggests the name belongs to a
  ship or a company. A country alone is not a place. "Off Bulgaria" or "off
  the Yemeni coast" gives the sea off that short coast, marked
  "(approximate area)"; "off Egypt" (two seas) gives nothing. In one live
  run 27 of 224 press headlines had a place and 12 of those were
  disruptions with a circle; a ship sunk off Egypt, an explosion in
  Colombia and two blockade stories were in the list only. The map shows a
  minority of the day's incidents: read the list. The item says "Place named in the
  headline", because that is all it is: the headline's word, not a
  position anyone measured.
- **Keyword rules, not understanding.** Topics are given by plain word lists.
  An opinion piece about a closure gets the same "closure" tag, and the same
  circle, as the closure itself. About half the trade headlines match no
  topic and are filed under "Other". Some tags will simply be wrong; the
  lists were corrected once after a reviewer read a whole day's headlines
  tag by tag (`docs/KNOWN-ISSUES.md` says what was found and what is left).
  The symbols are word rules too: a headline will now and then get the
  wrong one.
- **Two sources start switched off because of their robots files.** The
  EIA's asks robots to stay out of `/rss`, where its article feed lives;
  GDACS's (the disaster alerts) asks for visits only between 04:00 and
  06:45 UTC. To have them anyway, switch them on in **Settings, News**
  (or, by hand, take `"eia"` and `"gdacs"` out of `"news_off"` in
  `settings.json`); Planeteer - MAATS then reads the EIA feed
  every 6 hours and GDACS every 30 minutes. `docs/KNOWN-ISSUES.md` has the
  reasoning.
- **"Closure" stays thin, "Other" is press only.** No official service
  gives port closures in a form a program may read, so the Closure topic
  is filled by headlines and the odd official notice; "Other" is filled by
  press headlines alone. With `--source fake` (test mode) every topic has
  at least one made-up item.
- **UKMTO's address is not a published service.** It is the one UKMTO's
  own web page reads; if UKMTO moves it, the UKMTO light shows an error and
  everything else carries on.
- **Official does not mean checked.** GDACS's alerts are produced by
  algorithms and "should not be used for decision making without prior
  confirmation". The navigation warnings are **not for navigation**. The
  chokepoint counts are estimates from ships' position signals, a few days
  behind, and the newest days can still be revised. An earthquake's weight
  on the map is the USGS's automatic damage estimate, which can change.
- **The US bias is real.** Airport stops are US only; storms from NOAA cover
  the Atlantic and the eastern Pacific (elsewhere they come through GDACS).
  Strikes, attacks and closures anywhere else reach Planeteer - MAATS only as press
  headlines: no public feed of strikes or port closures exists.
- **Look for news in this area.** Zoomed in (zoom 4 or more, about a few
  countries across), a button **Look for news in this area** shows at the
  top of the map. Press it and the News tab lists the news Planeteer - MAATS
  already holds that names a country, region, larger town, port or sea in
  view (taken from the place lists on your PC), or that stands in view on
  the map, each with the names it holds; the map shows just those circles.
  **Back to all news** (or closing the news) returns to the usual list. It
  works on the flat map, on the globe and across the 180 degree line. It
  does not search the publishers' websites: none of them clearly allows a
  program to, so only what the feeds already brought in is searched.
- **Nothing is kept.** The news lives in memory only, at most 300 items and a
  week of press. Close Planeteer - MAATS and it is gone; the next start fills it again
  in about a minute. (The World briefing, Watched areas and their summaries
  are deliberate exceptions: see World briefing and Watched areas below.)
- **Feeds come and go.** Each publisher and service has its own line in the
  status list; one that stops answering is tried again later and the rest
  carry on. To leave a publisher out for good, switch it off in
  **Settings, News**: it stays off between starts. (By hand instead, add
  its id to `"news_off"` in `%LOCALAPPDATA%\MAATS\settings.json`, for
  example `"news_off": ["press-loadstar"]`; the ids are in
  `docs/ARCHITECTURE.md`, "News".)

### TL;DR

When you open an official notice that has enough text, a short **TL;DR**
(two or three sentences) shows above its **Open** button. It can come from
UKMTO, the NGA, NOAA, the USGS, the FAA, EASA, the US EIA, and the notices
of HM Coastguard, the MAIB, the AAIB, the RAIB, EMSA and EASA news. Press
stories never get one: they still show only the headline.

- **Written on your PC, or the opening lines.** If you have **Ollama**
  running (a free program that runs AI models on your own PC; install it
  from its website and add a small model, for example `qwen2.5:3b`), the
  TL;DR is written by that model, and the line under it says so and that
  it may contain mistakes. Without Ollama you get the notice's own opening
  lines instead (a short notice whose full text is already shown gets
  none). Ollama is optional: nothing else needs it. Only an Ollama
  on this PC is ever used.
- **Some notices' pages are read.** For HM Coastguard, the MAIB, the AAIB,
  the RAIB, EMSA, EASA news and the EIA articles, the notice's own page is
  read once when you open the item (only on that publisher's own site, and
  only when its robots.txt allows it). Where a site says no, the item says
  so and the Open button stays.
- **Nothing is kept or sent.** The page's text and the TL;DR stay in memory
  on this PC while the app runs: never saved, never logged, never sent
  anywhere (only to your own Ollama, on this PC).
- **Switch it off or choose the model** in **Settings, News**: "TL;DR in
  news items", "Use a local AI (Ollama) when it is running" and "Model"
  (Automatic picks the smallest suitable model you have installed).
- **On a PC without a graphics card the AI can be slow** (often 20 to 45
  seconds). After 45 seconds the opening lines are shown instead. See
  `docs/KNOWN-ISSUES.md`, "TL;DR".

### World briefing

In **News**, choose **Busiest places**: at the top is the **World
briefing**. Press **Make today's briefing** and the app gathers up to 60
numbered facts from what it already holds: official alerts and natural
hazards, disease outbreak notices, travel advice that changed lately,
market figures, the shipping lanes (chokepoints), World today from
Wikipedia, and where your favourites are or were last seen. Each fact is a
short sentence the app writes itself, with its source, its own date and how
old it is.

- **Only what is on.** It uses only the layers that are on (News, Markets,
  Hazards, Travel advice) and switches nothing on; the briefing says which
  were off. A publisher's headline or article text is never given to the
  AI. A plane hidden at its owner's request is never named.
- **Written on your PC, then checked.** If Ollama is running on this PC,
  its model groups the facts under a few themes and writes 1 to 3 short
  sentences under each, with a short opening line. Each sentence, the
  opening line too, ends with the numbers of the facts it rests on: hold the
  pointer on a number to see that fact's source, date and age, and press a
  number whose fact has a place to show that place on the map. Each fact's
  own sentence is in **Show all** below the themes. The app checks every
  sentence against those facts: each number
  (also numbers written as words, percentages and dates), each name and
  place, words such as "today" and "now", words of direction such as "rose"
  or "fell", and words of cause, forecast or advice must all be in the facts
  it cites. A sentence that fails is not shown: its facts are shown in its
  place, marked, and the line at the top says how many were replaced (the
  opening line counted) and how many were left out because they named no
  fact the app holds. A sentence that speaks of your favourites must cite
  a favourite's fact. If more than a third fail, the text is set aside and
  the facts are shown in the AI's order. The line at the top names the
  model and says "A machine summary; can be wrong. Not for decisions."
- **How the briefing is written**, in **Settings, News**: "Written by the AI,
  checked" (the default) or "Facts only, put in order", where the model only
  chooses and orders the facts and every sentence you see is the app's own.
- **In the press.** Under a theme, the app (never the AI) may put up to 3
  stories from the publishers the app already shows, matched by place or
  topic, with their headlines word for word, the publisher, how old they
  are and **Read at** (it opens the story in your browser). Headlines are
  never given to the AI and never saved: a kept day keeps only the story's
  link and publisher, so a past day shows "A story from" the publisher.
- **Show on the map.** A fact with a place (a country, a sea, a strait, a
  port) has **Show on the map**, and its number under a sentence does the
  same.
- **Past briefings** lists the days kept (up to 30), each saying what was
  shown: the AI's sentences, the facts in its order, its text set aside, or
  a plain list of facts. One opens read only in the same block, and
  **Back to today** returns.
- **Stop.** While a briefing is being made the button reads **Stop**: it ends
  the request to the local AI and keeps nothing of that briefing. A press
  counts from half a second after the briefing started, so a double-click
  on the button does not stop it at once.
- **Make one each day at**, in **Settings, News**: off unless you choose a
  time. It runs only while the app is open, News is on and the PC is plugged
  in (never on battery, nor when the app cannot tell); not if a briefing was
  made already that day; and if the app opens later that day, it makes one
  then. A time that has already passed when you choose it starts the next
  day. It uses the same local AI, so while it writes (up to 4 minutes) a
  TL;DR you open shows the notice's opening lines and says the AI is busy.
- **The same switch and model as the TL;DR**, in **Settings, News**: "Use a
  local AI (Ollama) when it is running" and "Model" (the Model can be
  changed only while "TL;DR in news items" is on). Automatic picks the
  smallest suitable model you have, for example `qwen2.5:3b`; a larger one
  such as `llama3.1:8b` is slower. Models that run online, not on this PC,
  are never used. The app never starts Ollama and never adds, removes or
  changes a model.
- **Without Ollama** you get the plain list, **Today's figures**, with one
  line saying why (for example that Ollama is not running: start it, then
  press the button again).
- **Kept on this PC for 30 days.** Unlike the news, each briefing is saved
  on purpose: one file a day in the `briefings` folder of the data folder
  (`%LOCALAPPDATA%\MAATS\briefings`), with its facts, the model's name, how
  long it took, its checked sentences and what the checker left out, plus a
  small file of that day's figures and levels so the next day's briefing can
  say what changed, and a tiny file with the last day the daily run ran
  (and a time you chose after it had passed that day, so that day waits).
  Files older than 30 days are removed when you next make a briefing. No
  publisher's headline or article text is ever written there. This is a
  deliberate exception to "nothing is kept". Where your favourites are is
  shown in the day's briefing but never written to these files: it is gone
  when the app closes, and a favourite you remove, or a plane hidden later,
  leaves the briefing at once. A day is your PC's own day.
- **It can take a minute or more** on a PC without a graphics card, and up
  to 4 minutes for a written one. While it is being written, a TL;DR you
  open shows the notice's opening lines and says the local AI is busy with
  the World briefing (see
  `docs/KNOWN-ISSUES.md`, "World briefing" and "World briefing, part 2").

### Watched areas

In the **News** tab, above the list (under **Newest** and under **Busiest
places** alike), the **Watched areas** block keeps a list of
places you care about. Press **Draw an area**, choose **Box** or
**Freehand**, and draw on the map: for a box, drag from one corner to the
other; for a freehand shape, hold the mouse button down, draw round the
area and let go. **Escape** or **Cancel** stops. Then give the area a name
and press **Save**. From then on the app keeps looking for news there.

- **Only the news it already has.** An area is matched against the news the
  app already holds, the same way as **Look for news in this area**: an item
  counts if it names a country, region, larger town, port or sea in the
  area, or if it stands inside the area on the map. A freehand shape keeps
  only the places whose point is inside it; a country counts when its
  largest town in view is inside the shape. No publisher's website is ever
  searched and nothing new is fetched.
- **The list.** Each area shows how many items are new since you last
  looked: published since then, or found by the app since then (a feed that
  answered late, for example). When the app opens, the top of the block says
  how many new items your areas have. Press an area's name to see **While
  you were away** (the new items) and **Earlier**; **Mark as seen** clears
  the new count. While the app is still looking in an area, it says so and
  **Mark as seen** waits a moment. **Show on map** moves
  the map to it, **Rename** and **Redraw** change it, and **Remove** stops
  watching it (it asks first). An item opens like any other news item.
- **Show my areas on the map.** A switch in the block (once you have an
  area) draws your areas as thin blue outlines with their names, on the
  flat map and on the globe, across the 180 degree line too. It is
  remembered between starts.
- **News must be on.** The block, and what came in while you were away,
  show only while the News layer is on. Headlines are shown only from
  publishers that are switched on.
- **What is kept.** The areas are saved in `areas.json` in the data folder
  (`%LOCALAPPDATA%\MAATS\areas.json`): each area's name, shape and times,
  and for each item found there only its id, its publisher's id, when it was
  published and its `https` link. A record goes once the news no longer
  holds the item, and in any case 14 days after it was published once the
  item is gone; while the news still holds it (its publisher switched off,
  for example) it stays. No headline or article text is ever written there;
  the news itself still lives in memory only. A file whose contents cannot
  be read is set aside with a new name and the app starts with no areas. A
  file that another program holds for a moment is read again, and is never
  written over before it has been read.
- **Limits.** At most 20 areas, each with its own name (up to 60 letters).
  An area must not be too small or too large, must not cross itself and
  cannot go round the North or South Pole.
- **Write a summary.** An open area has **Write a summary**: if Ollama is
  running on this PC, its model writes a short opening line and up to 4
  short sentences about what is new in the area since you last looked (or,
  when nothing is new, in the last 48 hours). It writes only from official
  notices in the area (alerts, the shipping lanes, hazards, outbreak notices
  and travel advice for the area's countries, from the layers that are on)
  and from the app's own facts: its counts of the news ("3 new stories name
  Port of Rotterdam.") and where your favourites in the area are. A publisher's headline or article text is never given to
  the AI, and neither is the area's name. Each sentence is checked against
  its facts the same way as the World briefing's, and ends with the numbers
  of its facts: an official fact's number opens its notice, a count's number
  lists the stories it counts, a favourite's number shows its place on the
  map. **Show the facts** lists every fact, each
  with **Show on the map**, **Open the notice** or **Show the stories** where
  it has one. Under the summary, the app (never the AI) lists up to 5 new
  press stories from the area with their headlines word for word, their
  publisher and age; each opens like any other news item. While a summary
  is being written its step ("The local AI is writing.") is read out as it
  changes. A summary started when the app opened, or in another window, is
  found when you open the area's row and each time the news changes, with
  its **Stop**.
- **One at a time.** The summary, the World briefing and the TL;DR share
  the local AI: while one is being written, the others wait or say the AI
  is busy. **Stop** ends the request and keeps nothing of it. Without
  Ollama you get the plain list of the area's facts, with one line saying
  why.
- **Write area summaries when the app opens**, in **Settings, News** (off
  unless you switch it on): once each time the app opens, for each area
  with new items that has no summary of them yet. Only while the PC is
  plugged in (never on battery, nor when the app cannot tell), News is on
  and the local AI is free; it waits a few minutes after the app opens.
- **What a summary keeps.** The latest summary of each area is saved in the
  `area-summaries` folder of the data folder
  (`%LOCALAPPDATA%\MAATS\area-summaries`), one small file per area: its
  facts, the model's name, its checked sentences, and for each press story
  only its number, its publisher and its `https` link. No headline or article
  text is ever written there, and where your favourites are is never written
  there either. The line at the top of a summary says when it was made ("Made
  on 10 Dec at 14:20."), and on a later day its press stories are headed "In
  the press when it was made", and the layers that were off then are named as
  off when it was made. A summary older than 14 days is not shown and its file
  goes; a new shape or **Remove** takes the area's file away at once (a read
  of the old file that was under way then is not shown). Renaming an area
  keeps its summary.

### US trucking

In the **News** tab, under **Newest**, the **US trucking** part (0.3.49)
gathers road freight news for the United States. It is folded at first:
**Show** opens it with the count of its stories, **Hide** folds it again,
and **Show all** lists more than the first eight. It holds:

- **Land Line** headlines (the magazine of the Owner-Operator Independent
  Drivers Association), each with its publisher, its age and a button that
  opens the article in your browser, as for other press stories. No article
  text, no summary. Land Line stories no longer set off the alert banner.
- **FMCSA rules**: final and proposed rules of the US Federal Motor Carrier
  Safety Administration from the last 30 days, read from the
  [Federal Register API](https://www.federalregister.gov/developers/documentation/api/v1)
  at most every 6 hours (US government work, no key). Each shows the
  document's own short summary, its number and a link to it on the Federal
  Register. Exemptions granted to single companies are left out. FMCSA rules
  never get a pin on the map, and they are not given to the local AI.
- **The US diesel price**: the weekly average pump price of No. 2 diesel
  across the US, all taxes included, from the
  [U.S. Energy Information Administration](https://www.eia.gov/petroleum/gasdiesel/),
  read at most every 6 hours, with its week and the change from the week
  before. Point at it for the full date and the credit. A figure more than
  21 days old is not shown. It is the price at the pump, not the wholesale
  diesel price in the markets ribbon. EIA publishes it once a week, usually
  on Monday or Tuesday. It is **off at first**: when EIA's website was
  checked, it turned plain requests away (HTTP 403), so it may not answer
  the app. Switch it on in **Settings**, **News**, **US trucking**.

A story that names a US city and tells of a closure, a crash, a strike or
bad weather gets a pin on the map like other news. A state alone ("Texas")
never gets a pin. The app knows about ninety US freight towns, written by
hand; a town whose name is also used elsewhere (Springfield, Columbus,
Phoenix) counts only with its state ("Columbus, Ohio").

Each source has its own switch in **Settings, News**, in the group **US
trucking**; the part shows only while one of them is on. Transport Topics
stays in the trade press group, off until you switch it on, and is not part
of US trucking. Nothing of this is written to disk: the headlines and the
figure are kept in memory only.

## Market figures

With **Markets** on (key **M**), a ribbon along the bottom of the window
shows ten figures. Nothing is fetched until you switch it on; everything
stops when you switch it off, and while it is off the ribbon takes no room.
No key, no sign-up, no account. Each figure shows its short name, its value
and unit, the change since the figure before it (an arrow and a colour, up
or down), and **the day it is for**.

Ten figures do not fit an ordinary window (not even one 1,920 pixels
wide), so the ribbon moves slowly as a ticker. It stops while the pointer is on it, and
the mouse wheel then pushes the figures along, forwards or backwards. Point
at a figure for its card (full name, date, the figure before it, a note
where there is one, and the credit); click to keep the card open, and
click again or press Esc to put it away. If Windows is set to show less
motion, nothing moves: two small arrow buttons at the ends of the ribbon
then show that there are more figures and bring them into sight (the
wheel and the arrow keys do the same). "Sources: ..." at the right end of
the ribbon opens the Credits panel at the market sources. The Markets row
in the Feeds pop-up says "answering" rather than "live" when the services
answer, because none of the figures is of this moment.

| On the ribbon | What it is | From | How old it usually is |
|---|---|---|---|
| Brent, WTI | crude oil spot prices, US dollars a barrel | U.S. Energy Information Administration (EIA) | 1 to 8 days |
| Nat gas | natural gas at Henry Hub, US dollars per million Btu | EIA | 1 to 8 days |
| Diesel, Jet fuel | New York Harbor diesel and US Gulf Coast jet fuel, US dollars a US gallon | EIA | 1 to 8 days |
| USD/EUR, USD/GBP, USD/JPY, USD/CNY | how many euros, pounds, yen and yuan one US dollar buys | European Central Bank | 1 day (3 over a weekend) |
| USD index | the Federal Reserve's broad dollar index (January 2006 = 100) | Federal Reserve | 3 to 10 days |

What to know about them:

- **None is a live price.** EIA publishes a week's daily prices once a week
  (on Wednesday), the Federal Reserve its index once a week (on Monday), the
  European Central Bank one rate each working day at about 16:00 Central
  European time. That is why every figure carries its date, and why a figure
  older than its source normally runs is dimmed. Planeteer - MAATS asks each service a
  few times a day at most ("only if changed"), which is as often as the
  figures change.
- **"Up" always means a stronger dollar.** The exchange rates are written as
  the amount of the other currency that ONE US dollar buys (0.9168 euros),
  not the traders' way round (1.0907 dollars for a euro). The European
  Central Bank publishes rates per euro; Planeteer - MAATS recalculates them per dollar
  and says so in the credit, as the bank's terms ask.
- **Diesel and jet fuel are US wholesale prices**, good for the direction of
  fuel costs. They are not what a ship pays for bunker fuel in Rotterdam or
  Singapore.
- **The Brent price is the same figure the News panel shows.** The engine
  reads it in one place for both.
- **If the European Central Bank cannot be reached at all** (this happened
  once on the PC Planeteer - MAATS was built on: a certificate that Python could not
  check), the same rates are fetched through Frankfurter
  (`api.frankfurter.dev`), a free open service that republishes them; the
  figures and the status line then say so.
- **A figure that cannot be read goes missing; it is never guessed.** If a
  service changes the layout of its page, that figure disappears from the
  ribbon and the status line says which source is in trouble.
- **A chart of each figure.** The figure's card has a **Chart** button
  beside its source. It opens a line chart of that figure over 1 month, 3
  months, 1 year or 5 years, with the same source and date as the card. The
  past prices come from the same three services (EIA's own history page of
  each price, the European Central Bank's history file, and the Federal
  Reserve's page of the daily dollar index): no new service, no key.
  They are fetched only when you first open a chart, and then at most
  once a day; the oil and fuel charts reuse the EIA page the ribbon has
  already fetched, so they usually cost no download of their own. Click a figure
  on the ribbon to keep its card open, then **Chart**. Move the pointer
  along the line (or, with the line selected, use the arrow keys, Home and
  End) to read the price of any day. Under the line: the last price, the
  change over the range (in the ribbon's colours, with an arrow), and the
  highest and lowest. Switching between 1M, 3M, 1Y and 5Y asks nobody. A
  range the source cannot fill is greyed out and says why when you point at
  it, or shows what there is and says from when. Esc closes the chart. When
  a service cannot be reached, the chart shows the copy kept on this PC and
  says so; opening the chart again later checks for a newer one.
- **What is kept.** The figures on the ribbon live in memory only. The
  charts' past prices are kept on this PC, in
  `%LOCALAPPDATA%\MAATS\markets\history\` (seven small files, about 300 kB
  together, never more than five years and a month), so that a chart opens
  at once the next time and the services are not asked again that day.
  Once you have opened the dollar index's chart, each new dollar index
  figure the ribbon shows is also written there, so that the chart still
  has something to show if the Federal Reserve's page stops working.
  Deleting that folder is harmless: it is fetched again when a chart asks.
- **Not there, because nobody offers them free and with permission:** a
  same-day oil price, bunker (ship fuel) prices, and freight indexes such as
  the Baltic Dry Index or the Freightos, Drewry and Shanghai container
  indexes. Those are sold products. Also left out because they need a key or
  an account: EIA's own API, FRED, and the keyed price services.

## Races

With **Races** on (key **R**), a small black-and-white chequered flag stands
on each track with a race in the next 30 days. Nothing is fetched until you
switch it on. No key, no sign-up, no account.

- **Where the dates come from.** F1, F2, F3, F1 Academy, Formula E, IndyCar
  and MotoGP come from the open data behind
  [f1calendar.com](https://github.com/sportstimes/f1) (MIT licence), a small
  file per series and year, read at most once a day and only "if changed".
  The files are kept on this PC in `%LOCALAPPDATA%\MAATS\races\`, so a
  start asks nobody when they are less than a day old. The GT3 series (GT
  World Challenge Europe and America, the Intercontinental GT Challenge),
  GT4 European, IMSA, WEC, NASCAR Cup and WRC come from a short list typed
  by hand from each series' own published calendar
  (`engine/races/calendar.json`), each event with its page and the day it
  was checked. A series whose next season is not published yet simply has
  no flag yet. Today that list holds the 2027 seasons of these series (101
  events, checked on 3 December 2026); none of them had a race left in
  December 2026.
- **"Scheduled now", never "live".** No free service may be used to tell
  that a race is running. A flag pulses green while a session is scheduled
  to be running (its published start, plus its usual length), so a delay or
  a red flag does not show.
- **What the flags say.** A tag under each flag names the series ("F1",
  "GT3"); series that share a track on one weekend share one flag ("F1 ·
  F2"). A faded flag is a race more than three days away; a bright one with
  a white ring is on its race weekend; a green pulsing ring and "NOW" mean a
  session is scheduled right now (a still double green ring if Windows is
  set to show less motion); a faded flag with a tick finished in the last
  two days. Point at a flag for a short card; click it for the panel on the
  right: every session's day and time, the track and country, where the
  dates come from, and the Watch button where there is one. Esc closes it.
  Opening a race never changes what you are tracking.
- **The track's outline.** When you click a flag, the map flies to the
  track, close enough to see all of it, and draws its outline as a clear
  line, with a small chequered square on the start/finish line where it is
  known. A line at the top of the race panel says where the shape comes
  from. The outline stays while the race panel is open; Esc, another flag,
  a ship, a plane or a camera chosen, or switching Races off takes it away.
  If you were tracking a ship or plane, the map lets go of it for the
  flight, and Center on the tracking strip brings you back.
  - The shapes of the 40 Formula 1 tracks come from
    [f1-circuits](https://github.com/bacinger/f1-circuits) (MIT licence):
    one small file (about 116 kB), downloaded once into
    `%LOCALAPPDATA%\MAATS\races\tracks\` with its licence, the first time
    you switch Races on. F2, F3, F1 Academy and most other series racing at
    one of those tracks get the Formula 1 layout, and the panel says so.
  - Other tracks (NASCAR ovals, GT tracks and so on) are looked up on
    OpenStreetMap, with one small question for that track only, the first
    time you click its flag; the answer (even "nothing found") is kept in
    the same folder, so it is asked only once. The longest closed loop
    found is drawn as the track, other pieces (pit lane, other layouts)
    thinner.
  - Where a series races a different layout of a track, a short list in
    the app says which: NASCAR gets the oval itself (at Daytona and
    Indianapolis too, not the road course or the Formula 1 layout) and its
    own shorter layouts at COTA, Watkins Glen and Sonoma; the Rolex 24 gets
    Daytona's road course.
  - Rallies have no outline: they run on many road stages around their base
    town. Some races have no outline either, and the panel says "No track
    outline available" and the map stays where it is: street circuits that
    OpenStreetMap does not hold as a race track (Formula E, Macau), and
    the 24 Hours of Le Mans and of the Nürburgring, whose long tracks
    OpenStreetMap does not hold as one loop (rather than draw the short
    Bugatti or Grand Prix circuit instead).
- **Times are in your PC's own time zone**, and the panel names the zone.
  For the seven series read from f1calendar.com, the days of an event are
  the days of its sessions in your time zone too, so they agree with the
  times under them. For the series typed by hand (no session times), the
  days are written as the series gives them. The track's own time comes
  later.
- **Free streams.** Only some series show their races free on their own
  YouTube channel: GT World (every GT3 and GT4 series above) and IMSA
  (outside the USA); Formula E shows its practice sessions there. For those
  the race's panel has a "Watch on YouTube" button during the race
  weekend. It opens the channel's live page in your browser; if nothing is
  on, YouTube shows the channel. Planeteer - MAATS never asks YouTube anything
  and plays nothing inside the app. F1, F2, F3, NASCAR, WRC, WEC, MotoGP
  and IndyCar do not stream their races free on YouTube.
- **Rallies** (WRC) have no single track: the flag stands on the town of
  the rally's service park (for most 2027 rallies the usual town of recent
  years, still to be confirmed).
- **Where a flag stands.** On the track for the typed series, and where
  the calendar data puts it for the others. That is the track for almost
  every round, but for Abu Dhabi it is the city centre, about 25 km from
  the Yas Marina circuit (see docs/KNOWN-ISSUES.md). Its outline is still
  drawn on the circuit itself, and the map flies there.
  Some rounds come with
  no point at all (the files write 0, 0 for them: every IndyCar round of
  2026, F2 Miami and Montreal): such a round stands on its track when the
  round's name names one Planeteer - MAATS knows (Long Beach, Indianapolis,
  Detroit, Road America), and otherwise has no flag on the map. It is still
  counted with the races, never a flag in the sea off West Africa. The
  engine's log counts them in one line per calendar file ("14 rounds
  without a place are listed but not on the map").
- **Quiet months.** After the last race of a season the map can stay empty
  for weeks; a line over the map then names the next race Planeteer - MAATS
  knows of.

### Standings and results

The race panel shows a race's standings where a series' timing may be read
by a program for free, without a key or an account, under its terms. Each
series was checked on 7 December 2026 (the table and the quotes are in
docs/ARCHITECTURE.md, "Live race standings"):

| Series | What the race panel shows | Why |
|---|---|---|
| F1 | the final result of its latest race or sprint, for two days after it: position, number, driver and team, gap, laps; no live table | the [Jolpica F1 API](https://github.com/jolpica/jolpica-f1) is free for non-commercial use (data under CC BY-NC-SA 4.0) but has no live timing; F1's own live timing is for personal use only, and OpenF1's live data costs money |
| F2, F3, F1 Academy, Formula E, IndyCar, MotoGP, NASCAR, WEC, IMSA, GT World Challenge Europe and America, Intercontinental GT Challenge, GT4 European Series, WRC | "No live timing that may be shown here." | no free source whose terms let a program read it: forbidden to programs (IndyCar, MotoGP, Formula E's own service), or no terms that could be read or that give permission (the others) |

- **Only while Races is on, and only after the finish.** The result is
  asked for when the race's published time is over, every 10 minutes until
  it is in (hourly after six hours), then never again. Nothing is kept on
  disk.
- **The right race, found by its day.** The season's list of races is
  asked for once a day, and the result is that of the race held on the
  calendar's days, even where the two number the rounds differently. If no
  race of the list falls on those days, the race status says so, naming the
  race.
- **The credit under the result** reads "Result: Jolpica F1 API (CC
  BY-NC-SA 4.0); gaps of lapped cars shown as laps": the source and the
  licence are links, and the last words say what was changed (Jolpica
  gives a lapped car a time that is no gap to the winner). A long name,
  team or reason cut short shows whole in its tooltip.
- **Live tables are ready** for a series whose timing may be shown one
  day: they refresh every 5 seconds while a session is on, say how old
  they are ("Updated 4 s ago"), and turn into the "Final result" after the
  finish. With `--source fake` a made-up F1 race shows one.

## Natural hazards

With **Hazards** on (key **Z**, on the left under Races), natural
hazards stand on the map, each kind with its own sign on a small diamond:
yellow for minor, orange for serious, red for severe. Nothing is fetched
until you switch it on; once on, it is on again the next time the app
opens, until you switch it off. No key, no sign-up, no account. It is not
a warning service: for your safety, follow your local authorities.

| Kind | Where it comes from | How often |
|---|---|---|
| Earthquakes, magnitude 2.5 and up in the past day, and the week's significant ones | [USGS](https://earthquake.usgs.gov/) (public domain; credit: U.S. Geological Survey) | every 5 minutes |
| Wildfires (the past 14 days), storms and cyclones (with their track), volcanoes, floods, icebergs and sea ice | [NASA EONET](https://eonet.gsfc.nasa.gov/), with each event's own source named (hurricane centres, InciWeb, the Smithsonian's volcano programme, the US National Ice Center and others) | every 30 minutes |
| Tornado warnings, flash flood warnings and flood warnings in the United States, with their areas outlined | the [US National Weather Service](https://www.weather.gov/) (open data, free to use for any purpose) | every 2 minutes |
| Disease outbreaks (see "Disease outbreaks") | [CDC Travelers' Health travel health notices](https://wwwnc.cdc.gov/travel/notices) (works of the US Government, public domain in the US; credit: CDC) | every 6 hours at most |
| Disease outbreak reports (see "Disease outbreaks") | [TravelHealthPro](https://travelhealthpro.org.uk/outbreaks), the website of the UK's National Travel Health Network and Centre (NaTHNaC), a service commissioned by the UK Health Security Agency ("Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)"; credit: TravelHealthPro (UK)) | every 6 hours at most |
| Disease outbreak news, off at start (see "Disease outbreaks") | [WHO Disease Outbreak News](https://www.who.int/emergencies/disease-outbreak-news) (WHO's copyright notice allows extracts for research or private study only, with WHO named as the source; credit: WHO) | every 6 hours at most, only once you switch it on |

- **Point at a sign** for what it is, where and when; **click** it for its
  card on the right: how serious, when it happened or was issued (in your
  PC's time), when a warning ends, the facts the source gives (magnitude
  and depth, wind speed, burnt area, the counties warned), who it comes
  from, **Show on map**, and a button that opens the source's own page in
  your browser.
- **Alerts.** A big new hazard flashes on the banner at the top of the map,
  once, like serious news: an earthquake of magnitude 6 or more (or one
  USGS expects to do damage), a storm with winds of 64 knots or more, a
  tornado warning, or a flash flood emergency. What is already there when
  you switch Hazards on never flashes. The news alert switch ("Flash a
  banner when serious news arrives", or the bell) covers them too.
- **Far out, crowded signs are thinned** as the news pins are, the most
  serious kept; zoom in to see every one.
- **Close together:** a sign that lies on another sign or a news circle is
  drawn as one marker with a number, and a small ring of buttons lets you
  pick the one you want (see "Hazards" above).
- **Left out on purpose:** severe thunderstorm warnings (there can be
  hundreds on a spring afternoon), watches (they have no area), planned
  burns, and wildfires and icebergs not reported for a while. GDACS is not
  asked at all.
- **Settings, Hazards** has one switch per source.

## Disease outbreaks

With **Hazards** on, the CDC's travel health notices show as disease
outbreaks: a germ sign on a diamond at each country a notice names in its
title, in the colour of the CDC's own level: **Level 1** "Practice Usual
Precautions" (blue-grey), **Level 2** "Practice Enhanced Precautions"
(yellow), **Level 3** "Reconsider Nonessential Travel" (orange) and **Level
4** "Avoid All Travel" (red). The app makes up no severity of its own, no
case count and no death rate: what it shows is each agency's level, where
it has any, and each agency's own words.

Three agencies can report outbreaks:

- **CDC** (US), with its Level 1 to 4, on from the start.
- **TravelHealthPro (UK)**, the outbreak reports of the UK's National
  Travel Health Network and Centre, on from the start. It gives no levels:
  its reports are grey and say "Report", never a level made up for it.
  Its feed holds only its 20 latest reports, with no page of their own, so
  **Open TravelHealthPro (UK)'s page** opens its Outbreak surveillance page.
- **WHO Disease Outbreak News**, **off at start**: WHO's copyright notice
  allows extracts of its pages for research or private study only, not for
  sale or commercial use. Switched on (**Settings, Hazards**), it shows each
  report's title, date, place and a short extract in WHO's own words, with
  the address of WHO's article; it gives no levels either.

- **One outbreak, several agencies.** When two or three agencies report
  the same disease in the same country, the map shows one sign: the one of
  the agency that gives levels (the CDC) leads, and its card lists **Also
  reported by** each other agency, in its own words and with its own date,
  each with a button that opens that agency's page. Pointing at the sign
  says "+ 1 more agency". Diseases are matched by a fixed list of their
  names or by the very same words; one written another way shows apart.
  When one agency has several notices of the same outbreak in a country
  (a CDC Level 4 for some provinces and a Level 2 for the country), the
  sign shows its highest level; the others keep their own rows in the
  list and their own lines on the country's card. Wherever WHO's words are
  shown, the address of its article goes with them.
- UK and WHO reports older than 90 days are left out, and an agency's
  older reports of the same disease in the same place are folded into its
  newest.

- **Click a sign** for the notice's card: the CDC's level and its words,
  the date the notice was posted or last updated (not when the outbreak
  began), where, what the CDC says, the other countries the same notice
  names, **Show on map**, **See all outbreaks**, and **Open CDC's page**,
  which opens the notice in your browser.
- **The Outbreaks button** (the germ sign beside Filter, under the Hazards
  switch) opens the list of every notice, also the worldwide ones ("Global ...") and
  those for a region ("... in Africa"), which have no sign on the map; their
  cards list the countries the CDC names. Each row starts with the agency's
  name; another agency's report of the same outbreak is folded under the
  row that leads it ("Also reported by TravelHealthPro (UK)"). Sort it by
  **Newest** or by **Level** (the CDC's levels first, highest first, then
  the reports that have no level, agency by agency, newest first); the choice is kept
  (`outbreak_sort` in `settings.json`). Click a row for its card; one on
  the map flies there.
- **A country's card** (click a country with **Countries** on) has a
  **Disease outbreaks** section while Hazards is on: one line for each
  outbreak on the map there, with its agencies, **Show** and **Open page**,
  and the worldwide or regional notices that name the country. With
  Hazards off it says so, with a **Turn on Hazards** button.
- A notice for part of a country ("... in parts of Greece") is shown at
  the country. Each agency's list is read at most every 6 hours, only while
  Hazards is on and that source is switched on; the last list read is kept
  on this PC, so the signs are there at once when the app starts again.
- Outbreaks never flash the alert banner. Unticking **Disease outbreaks** in
  the filters hides their signs but not the list; **How serious** never
  hides them (a CDC level is not a severity).
- Shown for awareness only. The CDC's notices are works of the US
  Government (public domain in the US); TravelHealthPro's reports are under
  the Open Government Licence v3.0 ("Contains public sector information
  licensed under the Open Government Licence v3.0"); WHO's are extracts for
  private study. The app credits and links each agency, and none of them
  endorses it. Switch each one on or off in **Settings, Hazards** ("CDC
  travel health notices", "UK TravelHealthPro outbreak reports", "WHO
  Disease Outbreak News (private study only)").

## Hazard filters

The **Filter** button straight under the Hazards switch (greyed while
Hazards is off) opens **Settings, Hazards** with its **Filters** unfolded:

- **Kinds**: a tick box for each kind (earthquakes, tornado warnings, floods
  and flood warnings, storms, wildfires, volcanoes, icebergs and sea ice,
  disease outbreaks), each with its sign and how many are held, and **All**
  and **None**. All are ticked at first.
- **How serious**: **All**, **Serious and up** (orange and red) or **Severe
  only** (red). It never leaves out disease outbreaks, whose agencies'
  levels are not a severity: only their tick box does.

A change shows on the map at once. A hazard you filtered out is not drawn
(nor its track or outline), cannot be pointed at or clicked, is not counted
on the Hazards switch (which then says "12 of 16"; the Filter button turns
amber) and does not flash on the
alert banner, not even later when you let it back in. The one whose card is
open stays until you close the card. The filters only choose what you see:
the source switches below them still decide what is fetched. The choice is
saved as `hazard_filter` in `settings.json` and kept between starts (a
broken one is ignored: no filter). There is no earthquake magnitude choice:
the sources' magnitude reaches the app only as words on the card.

## Ports and airports

With **Ports** on (key **O**) the ports stand on the map as rings, larger
for larger ports, with their names; with **Airports** on (key **A**) the
airports show as a small plane sign with their code, then their name as
you zoom in, and the street map draws their grounds and runways. The
largest show from far out, the smaller as you zoom in; a name that would
overlap another is left out until there is room, and a ship's or plane's
name gives way to it; point at a mark for its name and code. Ships and
planes stay on top: a click near a ship still picks the ship. Both come
from the place
lists on your PC (**Settings, Data, Place lists**); nothing more is
downloaded, and until the lists are there the switches say "no lists".

**Click** a port or an airport for its card on the right:

- **An airport**: where it is, its size and whether it has scheduled
  flights, its elevation and codes, its runways (length, surface, lit or
  closed), the planes within 20 km now (on the ground and low), and
  **Arriving** and **Leaving**: the planes within 100 km whose planned
  route ends or starts there. A plane's route is known only once its
  details have been opened (the route look-up of adsb.fi), and it is the
  flight number's usual route, which may be out of date; the card says how
  many routes are known. There are no departure or arrival boards: no free
  source offers them.
- **A port**: where it is, its size, its port codes, the ships within 10 km
  now (stopped and moving), the planes within 20 km now, and the ships on
  the map whose own destination names this port.
- Both: the cameras and news nearby when those layers are on, the weather
  there when Weather is on, and buttons that open the airport's Wikipedia
  page or website in your browser (only plain https addresses, opened by
  the app).
- A plane's details now show where its planned route goes ("Planned route,
  may be out of date"); click it to fly there.

## Countries

With **Country outlines** on (Settings, Display, or the key **Y**) every
country is outlined on the map, on every map look and on the globe, a little
stronger than the look's own borders and under the ships, planes, names and
panels. Point at a country and it lights up; **click** it to choose it: it
is filled and edged in amber and its name is written on it. **Esc** lets it
go, and so does choosing a ship, a plane or anything else that opens in the
details panel; a click on the sea, or on the country already chosen, changes
nothing, and a double-click still zooms. A ship, a plane, a news circle, a
camera, a hazard, a race, a port or an airport over a country is always
clicked first. The outlines are Natural Earth's countries (public domain),
the file that came with the place lists (**Settings, Data, Place lists**):
nothing more is downloaded, and until the lists are there the switch says
so. They show the borders as Natural Earth draws them (where a border is
disputed, the line drawn where it is held).

Choosing a country opens its **card** beside the map:

- its **flag** (from the flag-icons collection that comes with the app;
  a few places have none);
- a short **description** and the **key facts**: capital, population (with
  its year), currency and languages, from the country's article on the
  English [Wikipedia](https://en.wikipedia.org/), with the credit its
  licence asks for (CC BY-SA 4.0) and buttons that open the article and the
  licence in your browser. Each country's article is read only the first
  time its card opens (one at a time, a few a minute at most), kept on your
  PC (Settings, Data, "Country descriptions") and read again after 30
  days; without the internet the card shows what is kept, or says that
  nothing could be read yet;
- the **ships** flying its flag and the **planes** registered there, in
  numbers, among those the app holds now (planes hidden at their owner's
  request are never counted);
- the **news** the app holds that names the country or happened in it,
  newest first, each with **Show on map** (while News is on); a few rows,
  then **More**.

**Esc** or "Close country" closes it.

## Travel advice

With **Travel advice** on (its switch on the left, under Hazards; Settings,
Display; or the key **V**) a panel over
the top right of the map lists every country three governments give travel
advice for: the **US State Department** (levels 1 to 4, "Exercise Normal
Precautions" to "Do Not Travel"), **Global Affairs Canada** ("Exercise
normal security precautions", "Exercise a high degree of caution", "Avoid
non-essential travel", "Avoid all travel") and the UK's **Foreign,
Commonwealth & Development Office** (FCDO: "No advice against travel",
"Advises against travel to parts", "Advises against all but essential
travel to the whole country", "Advises against all travel to the whole
country"). This is government travel advice for travellers, not a military
alert state.

Each country has one line per government: that government's level in its
own words, the date it last changed its advice, and a button that opens
that government's own page for the country in your browser. Where one
government says nothing about a country, its line says so. The
governments' scales are not the same and are **never added up or
averaged**: there is no combined score. Where the US gives separate advice
for parts of one country (the West Bank and Gaza), the line shows the
highest and lists the parts under it. The UK's line says, in the UK's
words, whether it advises against all travel or all but essential travel
to the whole country or to parts of it, and lists the parts as its page
names them ("North Sinai: Advises against all travel"); where its page
names no part it can read, "Some areas" stands in.

- **Sort** by name, by the last change, or by one government's level
  (on its own scale only).
- **Filter** by each government's level: for example only the countries at
  the US's Level 4, at Canada's "Avoid all travel", or where the UK advises
  against travel to parts or more.
- **Find a country** by name or two-letter code.
- The arrow folds the panel to its head line (the advice stays on); the
  cross, or **V** again, switches it off. **Esc** in the panel folds it.
  The sort and the filter are remembered.

A country, or a part of one with advice of its own (Gaza, the Canary
Islands, an area the UK names), whose advice **rises** to "do not travel"
(US Level 4, Canada's "Avoid all travel", or the UK's "advises against all
travel") while the panel is on flashes on the alert banner, the same banner the news uses; choose it and the panel shows that
country. Nothing flashes for the advice already there when the panel is
switched on, for what changed while it was off, nor for what was kept from
an earlier run: only a rise seen between two readings. The switch "Flash a banner when serious news
arrives" (Settings, News) also turns these off.

Each government's list is read at most every 6 hours, one request at a
time, only while the panel is on, and kept on your PC (Settings, Data,
"Travel advice") so the panel shows at once next time. The UK publishes a
page per country: the app reads its list of pages, then only the pages that
changed since the last reading, at most one every 2 seconds (sharing that
pace with the news feeds), in rounds of 40 a few seconds apart. The first
reading of all of them (about 230 pages) takes about ten minutes or more,
so the UK's lines fill in over that time; meanwhile a country not read yet
says "Not read yet: its pages are still being read (70 of 226 so far)". Nothing about you is sent: only
the app's name. The US list is public domain (a work of the US Government);
Canada's is published under the [Open Government Licence -
Canada](https://open.canada.ca/en/open-government-licence-canada) and
"Contains information licensed under the Open Government Licence -
Canada"; the UK's "Contains public sector information licensed under the
[Open Government Licence
v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)."
No government endorses Planeteer - MAATS.

### Map colours and the country card

**Map colours** (the button in the Travel advice panel, or Settings,
Display, Travel advice; off until you switch it on, then remembered) tints
each country by the travel advice of the US, Canada and UK governments: yellow for "take extra
care", orange for "reconsider travel, or essential travel only", red for
"do not travel", nothing for usual care or no advice. Each government has
four steps, lowest first, with "do not travel" on top; a country takes the
highest step among the governments you choose (press US, Canada or UK in
the legend to leave one out; at least one stays). Nothing is added up or
averaged. Where a government's advice is higher for only part of a country
(an area the UK names, the US's West Bank and Gaza), the country keeps its
colour and gets thin stripes in the part's colour: the app has no outlines
of regions, so the country's card names the parts in words. Switching Map
colours on also switches on Travel advice and Country outlines if they are
off, because it needs both; the legend in the panel says what each
colour means.

**On a country's card** (click a country with Country outlines on), a
section **Travel advice** shows each government's level in its own words,
the date it last changed, the parts it names, the counts "For ships and
planes", buttons that open each government's own page, and "Show in Travel
advice". With Travel advice off it says so and offers to turn it on;
nothing is read while it is off.

### For ships and planes

Under a country's three lines, a group **For ships and planes** lists what
official bodies publish about its airspace and nearby seas, as counts with
a link (a country with none shows nothing extra):

- **EASA**: how many of the EU air safety agency's active Conflict Zone
  Information Bulletins name the country ("EASA: 1 conflict-zone bulletin
  for airlines"); hover for their names. Advice to airlines, not for flight
  planning. The button opens EASA's page of bulletins.
- **FAA**: whether the US Federal Aviation Administration forbids certain
  flights by US operators there, and under which rule ("FAA: US flight
  prohibition (SFAR 114)"), and how many of its security notices (KICZ
  NOTAMs) for US operators name the country. Read from the FAA's page
  [Prohibitions, Restrictions and
  Notices](https://www.faa.gov/air_traffic/publications/us_restrictions)
  at most once a day; the button opens that page at the country. Areas the
  FAA lists that are no single country (the Persian Gulf and Gulf of Oman,
  for one) are listed in the notes above the rows, never given to a
  country.
- **Navigational warnings (NGA)**: how many of the US NGA's navigational
  warnings in force, of the kinds the news shows (attacks, mines, firing,
  GPS interference, wrecks and things adrift), give a position within 200
  nautical miles of the country's land. No button: NGA's own site is not
  opened.
- **UKMTO**: how many UKMTO security reports of the last 30 days give a
  position within 200 nautical miles of the country's land. The button
  opens UKMTO's page of recent incidents.

"Within 200 NM of the country's land" is measured to the country outlines
the map draws (the place lists' Natural Earth outlines, borders included,
so a country without a coast can have sea counts; Somaliland counts as
Somalia): it is not the country's own waters. Without the place lists the
sea counts are not shown, and the panel says so. One line above the rows
says "For ships and planes: Counts of official notices, not a measure of
danger."; click it for what is counted, how far, and any source that is
not live. These are **counts of official notices, not a
measure of danger**: they are never added up, never turned into a level,
and they do not change the head line, the sort, the filters or the alert
banner.

EASA, NGA and UKMTO are the News layer's own sources: what one reads, the
other uses. While News is off, the panel asks them itself, as often as News
would and only while the panel is on, and News then starts with what was
read. A source switched off in the News sources (UKMTO is off until you
switch it on there, as its service turns the app away) is not asked for
the panel either.

## From satellites

The **From satellites** button is in the bottom bar, just left of
**Credits** (on narrow windows it reads just **Satellites**); a small dot
on it shows for each of its layers that is on.
Click it or press **K** to open its card over the bottom right of the map;
click it again, press **K**, or press **Esc** with the keyboard in the card
to fold it. It has four
switches, all off until you switch them on (then remembered). Nothing is
fetched for a layer while it is off. No key, no sign-up, no account.

- **Live clouds**: the newest infrared pictures from NASA (GIBS) of the
  GOES-West, GOES-East and Himawari weather satellites, every 10 minutes,
  day and night, as one layer of white cloud (the higher and colder, the
  whiter). The card gives each satellite's picture time and how old it is
  (about 30 minutes). Over Europe, Africa and the Indian Ocean the pictures
  come from NOAA's world mosaic (GMGSI, which includes the Meteosat
  satellites' pictures): once an hour, 40 to 105 minutes old, its own line
  on the card; each update is about 7 MB and is fetched only while Live
  clouds is on (see docs/KNOWN-ISSUES.md). The polar regions are not
  available.
- **Fire hot spots**: what the VIIRS instruments on NOAA-20 and NOAA-21
  saw as hot spots in the last 24 hours (NASA FIRMS), coloured by fire power.
  Point at one for when it was seen and how strong; click it for its card.
  They can include gas flares, volcanoes and factories.
- **Volcanic ash**: the aviation warnings of volcanic ash clouds in force
  now (NOAA Aviation Weather Center), with the volcano's name and the
  heights on the label. Click the label or its mark for the whole warning. It shows
  where an ash cloud is, not where ash falls.
- **Aurora**: NOAA's aurora forecast as a soft green-to-red shading, the
  geomagnetic storm level and Kp (how disturbed the earth's magnetic field
  is, 0 to 9). Its option **Where long-range radio
  fades** shades where shortwave radio may fade.

Each layer's credit shows on the card and in the Credits panel.

## Tests

```powershell
# The engine (pytest; no network, no window)
.venv\Scripts\python.exe -m pytest

# The window's own arithmetic, and the type check
cd window
npm test
npm run typecheck

# The whole thing: the real engine, the real page in headless Edge
npm run test:window
```

No test contacts a feed, a camera service, the weather service or a news
service: the engine tests run the real code against stand-ins with hand-made
samples (and a made-up key), and the window tests use the fake fleet, made-up
cameras, made-up photos, made-up news and made-up races (shown in Tokyo
time, to prove that every time is turned into the PC's own), and fail if the page asks for
anything outside this PC. No real headline and no real article address is in
the repository: the tests' publishers live on example hosts. The tests never
need the place lists: `--source fake` brings a tiny made-up list of its own.
No test downloads a real map: the Map library's tests use tiny made-up map
files, a stand-in for the publisher's server on this PC and a stand-in for
the pmtiles tool. The Terrain tests use a small made-up terrain map of two
cone-shaped mountains (`tests/helpers/tinypacks.py`), made on the spot; the
Seabed tests made-up depths, made-up GEBCO files (`tests/helpers/madecog.py`)
and a stand-in for Source Cooperative's server on this PC; the Satellite
tests a small made-up VersaTiles file of noise pictures
(`tests/helpers/madeversatiles.py`) and a stand-in for VersaTiles' server
on this PC; the plates tests made-up boundaries and a stand-in for GitHub's.
The server maps tests use a made-up MAATS server inside the engine (any key
with "accept" in it is let in) and stand-in servers on this PC.
No real forecast is in the repository: the weather map tests play NOAA's
server on this PC with made-up forecast files written by
`tests/helpers/gribmaker.py`, and the window uses the engine's made-up fields.
The first-open tour never opens in the window tests, except in its own
(`tour.test.mjs`), which starts the engine with `--tour` in a scratch data
folder. The plane shapes are checked on the made-up flight line
(`planeicons.test.mjs`): every plane on a screenshot must look most like its
own shape. The Favourites test (`favourites.test.mjs`) starts the engine in
a data folder of its own, so its recorded positions never mix with yours,
and deletes that folder afterwards.

`npm run test:window` needs Microsoft Edge and a small test map, fetched once
(15 MB plus fonts) with:

```powershell
.venv\Scripts\python.exe tools\get_pack.py --home tests\data --maxzoom 5
```

It saves a screenshot of every step to `tests\artifacts\window\`.

Three more commands make pictures rather than verdicts: `npm run showcase`
(the map you really have installed, at famous places, in
`tests\artifacts\showcase\`), `npm run real-window` (opens the real
application window with the fake fleet for a few seconds and measures how
fast it opened) and `npm run live-window` (opens the real window with the
**real feeds** for about twenty seconds and saves pictures to
`tests\artifacts\live\`). Pictures of real positions stay on your PC:
`tests\artifacts\` is never committed.

## Building the release zip

```powershell
.venv\Scripts\python.exe tools\make_release.py
```

builds `dist-release\MAATS-windows-x64.zip` and `SHA256SUMS.txt` (both
git-ignored: the zip is built, never stored in the repository). It refuses
uncommitted changes (`--allow-dirty` makes a trial), downloads python.org's
small Python 3.14 and the packages of `requirements-runtime.txt`, each
checked against the SHA-256 written down for it (once: they are kept in
`dist-release\cache`), builds the page without source maps, refuses the zip
if anything private got in, and ends by starting the zip's own engine once
with made-up data. Needs git, `window\node_modules` and Microsoft Edge (the
app's icon is made from the logo, `docs/logo/planeteer-maats-logo.svg`, by
`tools\make_icon.py`, which draws it with Edge; run that tool once in a copy
set up from a clone to see the icon on the window too). See
`docs/ARCHITECTURE.md`, "Installing". Nothing is published by it.

On GitHub, `.github/workflows/tests.yml` runs the engine's tests (Python
3.12 and 3.14) and the window's own tests on every push, and
`.github/workflows/release.yml` builds and publishes a release when a tag
`vX.Y.Z` that matches the version in `engine/__init__.py` is pushed: the
tests, the same build, then the release with `MAATS-windows-x64.zip` and
`SHA256SUMS.txt`. A tag is pushed only when the owner says so.

**Every version needs its notes.** `engine/data/whats-new.json` holds a few
plain lines per version, newest first; the app shows them in What's new, and
the release's text on GitHub is made from them
(`tools\make_release.py --release-notes vX.Y.Z` writes
`dist-release\release-notes.md`). The build and the release refuse a version
with no entry at the top of that file.

## Licence

The code is under the MIT licence (the `LICENSE` file). That covers the code
only. The data Planeteer - MAATS shows belongs to its sources and comes under their
terms, which the app follows and the credits below name. Several of them
allow only personal or non-commercial use: adsb.fi (planes), Open Waters
(ships, "personal use"), Open-Meteo (weather), RainViewer (rain radar,
"personal and small-scale use"), ALERTCalifornia's cameras
(CC BY-NC-ND) and the Jolpica F1 API (F1 results, CC BY-NC-SA 4.0). Anyone who builds on this code for a commercial purpose needs
other data sources or the services' own permission. Windy's cameras need
each user's own key and come under Windy's terms.

**YouTube.** The live streams play in YouTube's embedded player. By using
that player inside Planeteer - MAATS you agree to be bound by the
[YouTube Terms of Service](https://www.youtube.com/t/terms). What YouTube
and Google do with what you watch is in the
[Google Privacy Policy](https://policies.google.com/privacy). The app asks
you to agree once, before the first stream plays.

## Credits

- Plane positions: [adsb.fi](https://adsb.fi), a network of volunteer
  receivers. Plane routes by callsign: [adsbdb.com](https://www.adsbdb.com).
- Ship positions: [Open Waters AIS](https://openwaters.io/ais/#license) and
  the networks and receivers it gathers from; Planeteer - MAATS shows the credit line
  Open Waters sends with each ship in that ship's details, and lists them all
  in the Credits panel.
- Ship positions around Finland: Source: Fintraffic / digitraffic.fi, license
  CC 4.0 BY.
- Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0).
- Weather maps: forecast based on NOAA GFS data ([NOAA's Global Forecast
  System](https://registry.opendata.aws/noaa-gfs-bdp-pds/), public domain,
  from the NOAA Open Data Dissemination Program on AWS). Planeteer - MAATS
  rounds and colours the numbers, so they are not NOAA's original data.
- Rain radar: Weather data by [RainViewer](https://www.rainviewer.com/)
  (its free weather maps, for personal and small-scale use). Planeteer -
  MAATS fetches the pictures itself and keeps them in memory only.
- Photos of planes: [Planespotters.net](https://www.planespotters.net/) and
  its photographers, each named beside the picture, which links to the
  photo's page there; [Airport-Data.com](https://airport-data.com/) and its
  photographers (a small thumbnail and a link, when nobody else has a photo).
  Photos of ships, and of planes too: [Wikimedia
  Commons](https://commons.wikimedia.org/), each under its own free licence,
  with its author, the licence and a link to both beneath it; which picture
  belongs to a ship is looked up in [Wikidata](https://www.wikidata.org/)
  (CC0) or comes with the ship's Open Waters record. All rights in the
  Planespotters and Airport-Data photos stay with their photographers. Planeteer - MAATS
  never copies or stores a photo: the window loads it from the service and
  shows it with the credit the service asks for.
- Place names: [GeoNames](https://www.geonames.org/) (towns and cities,
  CC BY 4.0), [Wikidata](https://www.wikidata.org/) (port codes, CC0),
  [Natural Earth](https://www.naturalearthdata.com/) (ports and country
  outlines, public domain) and [OurAirports](https://ourairports.com/data/)
  (airports and runways, public domain), downloaded once by `tools\get_places.py`;
  the same lists draw the ports and airports and the country outlines on the map.
- Country descriptions and facts: from the articles of the English
  [Wikipedia](https://en.wikipedia.org/) by their contributors, under
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); each card
  names its article and links to it, and says it was shortened. World today:
  the events of Wikipedia's
  [Current events](https://en.wikipedia.org/wiki/Portal:Current_events) page,
  by Wikipedia's contributors, under CC BY-SA 4.0, shown as written (except
  that very long entries are shortened and the outlets cited are listed
  apart, as the credit says) with the credit and a link to each day's page.
  Country
  flags: [flag-icons](https://github.com/lipis/flag-icons), MIT licence,
  Copyright (c) 2013 Panayiotis Lipiridis (its licence text is in
  THIRD-PARTY-LICENSES.txt).
- Market figures: Source: [U.S. Energy Information
  Administration](https://www.eia.gov/petroleum/) (oil, gas and fuel spot
  prices), each figure with its date, as EIA asks. Source: [European Central
  Bank](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html),
  euro foreign exchange reference rates, recalculated per US dollar by
  Planeteer - MAATS.
  Source: [Board of Governors of the Federal Reserve
  System](https://www.federalreserve.gov/releases/h10/current/default.htm)
  (release H.10; public domain). When the European Central Bank cannot be
  reached, its rates are fetched through
  [Frankfurter](https://frankfurter.dev/).
- Race calendars: f1calendar.com data
  ([github.com/sportstimes/f1](https://github.com/sportstimes/f1)), MIT
  licence, Copyright (c) 2021 Andrew Yates, Si Jobling, Andy Higgs. Race
  dates of the other series typed by Planeteer - MAATS from each series' own
  published calendar. Streams open on YouTube, on each series' own channel.
- F1 race and sprint results: [Jolpica F1
  API](https://github.com/jolpica/jolpica-f1) (api.jolpi.ca), the data under
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/),
  used without charge and not for sale; the gaps of lapped cars are shown
  as laps.
- Track outlines of the Formula 1 circuits: f1-circuits
  ([github.com/bacinger/f1-circuits](https://github.com/bacinger/f1-circuits)),
  MIT licence, Copyright (c) 2019-2025 Tomislav Bacinger (its full licence
  is downloaded with it and kept beside it); unofficial, not
  approved or endorsed by Formula One Licensing B.V. Other track outlines:
  © OpenStreetMap contributors,
  [ODbL](https://www.openstreetmap.org/copyright). Both are downloaded to
  this PC only, never kept in this repository.
- News headlines: each publisher is named beside its own headline, which
  links to its article: [gCaptain](https://gcaptain.com/),
  [Splash247](https://splash247.com/), [The Maritime
  Executive](https://maritime-executive.com/),
  [MarineLink](https://www.marinelink.com/), [Seatrade
  Maritime](https://www.seatrade-maritime.com/), the [Journal of
  Commerce](https://www.joc.com/), [Container
  News](https://container-news.com/), [Marine
  Insight](https://www.marineinsight.com/), [Air Cargo
  News](https://www.aircargonews.net/), [STAT
  Times](https://www.stattimes.com/), [OilPrice.com](https://oilprice.com/)
  and [The Loadstar](https://theloadstar.com/); since 7 December 2026 also
  the [Marine Accident Investigation
  Branch](https://www.gov.uk/government/organisations/marine-accident-investigation-branch),
  the [Air Accidents Investigation
  Branch](https://www.gov.uk/government/organisations/air-accidents-investigation-branch)
  and the [Rail Accident Investigation
  Branch](https://www.gov.uk/government/organisations/rail-accident-investigation-branch)
  (GOV.UK; contains public sector information licensed under the Open
  Government Licence v3.0), the [European Maritime Safety
  Agency](https://www.emsa.europa.eu/), [Baird
  Maritime](https://www.bairdmaritime.com/), [Ports
  Europe](https://www.portseurope.com/), [LNG Prime](https://lngprime.com/),
  [Global Trade Magazine](https://www.globaltrademag.com/), [DC
  Velocity](https://www.dcvelocity.com/), [Land
  Line](https://landline.media/), [CargoForwarder
  Global](https://cargoforwarder.eu/), [Payload
  Asia](https://payloadasia.com/), [Railway Gazette
  International](https://www.railwaygazette.com/),
  [RailFreight.com](https://www.railfreight.com/),
  [RailwayPRO](https://www.railwaypro.com/), [Transport
  Topics](https://www.ttnews.com/), [Logistics
  Manager](https://www.logisticsmanager.com/), [The Waterways
  Journal](https://www.waterwaysjournal.net/) and [Offshore
  Engineer](https://www.oedigital.com/). The headlines and articles
  are theirs; Planeteer - MAATS shows the headline and sends you to them.
- Chokepoint counts: Source: International Monetary Fund,
  [PortWatch](https://portwatch.imf.org/). The averages and the comparison
  with a year before are calculated by Planeteer - MAATS, not by the IMF.
- Oil price: Source: [U.S. Energy Information
  Administration](https://www.eia.gov/dnav/pet/hist/RBRTED.htm), Europe
  Brent Spot Price FOB, shown with its date.
- Alerts: [GDACS](https://www.gdacs.org/) (United Nations and European
  Commission; produced automatically, not for decisions without
  confirmation); earthquakes by the [U.S. Geological
  Survey](https://earthquake.usgs.gov/); tropical storms by the NOAA/NWS
  [National Hurricane Center](https://www.nhc.noaa.gov/) (Planeteer - MAATS is not
  endorsed by NOAA and its wording of NOAA's figures is not an official
  product); navigation warnings by [NGA Maritime Safety
  Information](https://msi.nga.mil/) (not for navigation); shipping security
  reports by [UK Maritime Trade Operations (UKMTO)](https://www.ukmto.org/)
  ("Contains public sector information licensed under the Open Government
  Licence v3.0.", [the licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/);
  Planeteer - MAATS is not associated with or endorsed by UKMTO); airspace
  advice to airlines: Source: [European Union Aviation Safety Agency
  (EASA)](https://www.easa.europa.eu/en/domains/air-operations/czibs),
  Conflict Zone Information Bulletin (not for flight planning); US airport status
  by the [FAA](https://nasstatus.faa.gov/); oil and fuel articles by the
  [U.S. Energy Information Administration](https://www.eia.gov/todayinenergy/).
- Travel advice: the [US State Department](https://travel.state.gov/)
  (public domain); [Global Affairs Canada](https://travel.gc.ca/) ("Contains
  information licensed under the Open Government Licence - Canada."); the
  UK [Foreign, Commonwealth & Development
  Office](https://www.gov.uk/foreign-travel-advice) ("Contains public sector
  information licensed under the Open Government Licence v3.0."). For ships
  and planes: Prohibitions, Restrictions and Notices for US operators by the
  [Federal Aviation
  Administration](https://www.faa.gov/air_traffic/publications/us_restrictions)
  (public domain, a work of the US Government; not for flight planning),
  and the EASA, NGA and UKMTO notices credited under Alerts above. No
  government or agency endorses Planeteer - MAATS.
- Natural hazards: earthquakes by the [U.S. Geological
  Survey](https://earthquake.usgs.gov/) (public domain); wildfires, storms,
  volcanoes, floods and ice by [NASA's Earth Observatory Natural Event
  Tracker (EONET)](https://eonet.gsfc.nasa.gov/), each event with its own
  sources named on its card; tornado and flood warnings by the [US National
  Weather Service](https://www.weather.gov/) (api.weather.gov, open data).
  Planeteer - MAATS is not endorsed by any of them, and its wording of their
  figures is not an official product.
- From satellites: clouds - we acknowledge the use of imagery provided by
  services from NASA's Global Imagery Browse Services (GIBS), part of
  NASA's Earth Science Data and Information System (ESDIS); pictures from
  GOES-West and GOES-East (NOAA) and Himawari (Japan Meteorological
  Agency); over Europe, Africa and the Indian Ocean, NOAA/NESDIS's Global
  Mosaic of Geostationary Satellite Imagery ([GMGSI](https://registry.opendata.aws/noaa-gmgsi/),
  from the NOAA Open Data Dissemination Program on AWS), which includes
  Meteosat data from EUMETSAT. Planeteer - MAATS recolours these pictures,
  so they are not NOAA's original data. Fire hot spots: [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/).
  Volcanic ash: [NOAA Aviation Weather Center](https://aviationweather.gov/).
  Aurora and space weather: [NOAA SWPC](https://www.swpc.noaa.gov/). None
  of them endorses Planeteer - MAATS.
- Webcams provided by [Windy.com](https://www.windy.com/webcams)
  ([add a webcam](https://www.windy.com/webcams/add)), only when you use your
  own Windy key.
- Cameras, each credited in the words its owner asks for, shown with every
  picture: Source: Fintraffic / digitraffic.fi, license CC 4.0 BY ·
  ALERTCalifornia | UC San Diego · Iowa DOT · Contains information licensed
  under the Open Government Licence – British Columbia · Traffic Snapshot
  Images, Transport Department, Hong Kong (credit: the Government, the
  Relevant Organisations and DATA.GOV.HK) · City of Austin · Powered by TfL
  Open Data; contains OS data © Crown copyright and database rights 2016 and
  Geomni UK Map data © and database rights [2019] · Icelandic Road and
  Coastal Administration (Vegagerðin), CC BY 4.0 · Ayuntamiento de Madrid ·
  Contains information licensed under the Open Government Licence – Toronto ·
  Contains information licensed under the Open Government Licence – City of
  Calgary · U.S. Geological Survey (airfield cameras: FAA) · State of
  Queensland (Department of Transport and Main Roads) · Weather data from
  AviationWX.org · NOAA National Data Buoy Center · Open Data Euskadi, Basque
  Government (pictures: Bizkaiko Foru Aldundia) · NOAA GLERL · Iowa
  Environmental Mesonet of Iowa State University · Métropole de Lyon ·
  © OpenStreetMap contributors · Ministère des Transports et de la Mobilité
  durable du Québec (Québec 511) · Contains information licensed under the
  Open Government Licence – Vancouver · CITA / Administration des Ponts et
  Chaussées · Transport for NSW · DGT (Dirección General de Tráfico). Live
  streams play in YouTube's own player and belong to the channels named with
  them. `engine/cameras/README.md` has each source's licence.
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors, as packaged by [Protomaps](https://protomaps.com) (basemap
  tiles, styles, fonts and symbols). Fonts: Noto Sans, SIL Open Font License.
- Terrain heights (the Terrain look, when its map is downloaded): ©
  [Mapterhorn](https://mapterhorn.com/attribution). Terrain data: various
  open-data sources, see mapterhorn.com/attribution. Produced using
  Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space
  GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all
  rights reserved. The contour lines are the project's own code, worked out
  from those heights on the PC.
- Sea floor (the Seabed look, and the Terrain look's sea floor, when a seabed
  map is downloaded): GEBCO Compilation Group (2026) GEBCO_2026 Grid
  (doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation.
  Public domain; converted into map tiles on the PC (land set to 0 m from
  GEBCO's Type Identifier grid). Depths are for looking, not for navigation.
  The app is not endorsed by GEBCO, IHO or IOC.
- Satellite pictures (the Satellite look, when its map is downloaded):
  Imagery: [VersaTiles](https://versatiles.org/sources/) · Contains
  modified Copernicus Sentinel data (Sentinel-2 Global Mosaic, CC BY 4.0) ·
  NASA Earth Observatory (Blue Marble). VersaTiles uses open sources only;
  nearly all of the aerial photos some places have at closer zooms are left
  out (the maps stop at zoom 10). Copied unchanged into one map file on the PC.
- Plate boundaries (when the tectonic plates are downloaded): Bird (2003),
  data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0
  ([fraxen/tectonicplates](https://github.com/fraxen/tectonicplates); Bird,
  P. (2003), An updated digital model of plate boundaries, Geochemistry
  Geophysics Geosystems, 4(3), 1027). Converted into one file of lines by
  kind and the plates' names on the PC.
- Stars of the globe's sky: [HYG Database](https://codeberg.org/astronexus/hyg)
  v4.4 by Astronexus,
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); reduced to
  the stars of magnitude 4.9 and brighter, with position and brightness
  only (`window/src/hygstars.ts`, which alone is under CC BY-SA 4.0; see
  `window/licences/hyg-database.txt`). HYG is built largely from ESA's
  Hipparcos catalogue. The Moon's place: the Astronomical Almanac's
  low-precision formulas; the Sun's: NOAA's solar calculator and Jean
  Meeus's "Astronomical Algorithms"; worked out on this PC.
- The Moon's surface: [NASA's Scientific Visualization Studio, CGI Moon
  Kit](https://svs.gsfc.nasa.gov/4720/) (the LRO LROC WAC colour mosaic and
  LOLA elevation; NASA/GSFC/Arizona State University). Public domain, as
  [the Scientific Visualization Studio's help page](https://svs.gsfc.nasa.gov/help/) says; shrunk, and the
  elevation turned into a relief map, by `tools/make_moon.py` (see
  `window/licences/nasa-moon.txt`). NASA does not endorse this app.
- The time zone at the middle of the map:
  [@photostructure/tz-lookup](https://github.com/photostructure/tz-lookup)
  (CC0 1.0), its zone shapes from Evan Siroky's
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder),
  built from © OpenStreetMap contributors
  ([ODbL](https://www.openstreetmap.org/copyright)).
- Drawn with [MapLibre GL JS](https://maplibre.org), [deck.gl](https://deck.gl)
  and [PMTiles](https://github.com/protomaps/PMTiles); shown in a window by
  [pywebview](https://pywebview.flowrl.com); served by
  [aiohttp](https://docs.aiohttp.org).
- The test fleet is invented. Its ship names, callsigns and airlines belong to
  nobody; its ports, airports and aircraft types are real. Its cameras,
  weather, news (publishers, headlines, alerts, counts and oil price) and
  races (events and circuits) are invented too. The samples the tests feed to the real connectors
  are hand-made.
