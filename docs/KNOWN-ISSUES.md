# Known issues

What is known to be unfinished or untested after Phase 1 (real ships and
planes), the cameras and weather step, and the news step. Remove an entry
when it is dealt with.

## To decide or do before the first push

- **The courtesy notes are not sent.** adsb.fi and Open Waters both say
  "personal use". Each person running Planeteer - MAATS on their own PC fits that
  wording, but neither service has confirmed it for a published app. PLAN
  section 8 calls for a short note to each before the code goes public.
- **Open Waters will refuse Planeteer - MAATS from 2027 unless it names a web address.**
  Its rules (openwaters.io/api/user-agent/, read 1 December 2026) ask every
  app for a User-Agent with the app's name, version and "a URL or email
  address where its author can be reached", and say requests without one get
  a 403 "in 2027". Planeteer - MAATS sends `MAATS/<version> (desktop tracker)`, which their page
  lists as not valid; it is still answered today. The project rule is "no
  contact details", so this is the owner's decision. What is prepared: put
  the public address of the repository (not a personal one) into
  `PROJECT_URL` in `engine/__init__.py`, and Open Waters is sent
  `MAATS/<version> (<address>)` (so are the photo services that ask for the same:
  see "Photos" below). Until then the world-wide ship feed is on borrowed
  time; when it is refused the strip says "Open Waters refused this app" and
  Planeteer - MAATS asks again only every 5 to 30 minutes. Digitraffic keeps working.
- **Windy's terms for a published app are not settled.** The Windy source
  works only with the user's own free key, and Planeteer - MAATS follows what Windy's
  Webcams API pages ask (the courtesy line, a link back with every picture,
  small pictures never stretched, addresses not kept). But the full legal
  terms of the API were not found (the "complete terms" link led to the
  website's viewer terms, which say they do not cover the API), and nothing
  says whether an app that anybody may download, each user with his own key,
  is what the free tier is meant for. The owner
  decided this is fine for a personal app that is not advertised.
- **Open-Meteo's free service is for non-commercial use.** Fine for this free
  app; a paid version would need their paid plan. ALERTCalifornia's licence
  (CC BY-NC-ND) is the same kind of limit for its cameras.
- **The 8 GB map.** The plan's 12 GB start uses the zoom 11 map (8 GB). The
  README recommends it; a PC that has the zoom 10 map keeps working, and the
  deepest map installed is the one drawn.
- **EIA's daily spot prices may belong to a data company** (LSEG). Whether
  EIA's "Protected materials" clause touches them is open; asking EIA
  settles it. See "Markets and the credits panel: after the two reviews".
  The chart of each figure's past (five years of EIA's daily prices, with
  EIA's credit and date) is the same kind of use and falls under the same
  open question; nothing has been decided about it.
- **The name "Planeteer" is one letter away from Palantir**, a large
  company in the business of tracking and surveillance software, whose
  name is a registered trademark. The README says the project has no
  connection to any company; that lowers the risk of a complaint but does
  not remove it. The owner's decision, knowingly, before going public.
- **Settled (4 December 2026): five press feeds that say "personal use"
  stay on by default** (JOC, MarineLink, Seatrade, STAT Times,
  OilPrice.com; see "News: decisions and their reasons"). The owner chose
  to keep them on. Only a NEW source whose terms allow personal use only
  starts off (today the Panama Canal Authority's feed and the seven
  personal-use feeds of 7 December 2026, and ten of 10 December 2026; see
  "More news sources (4 December 2026)", "News for an area and more
  sources" and "More news sources (round NEWS)"); the switch for that (`news_on`) works also
  for a user who already has a `settings.json`.
- **Two-way ferry texts use the ship's course** ("EEVAN<>FIHEL": the end
  the ship heads for). Keep, or always show "between ... and ..." instead.
  See "Ship destinations: the fixer's round".
- **The public address: done 4 December 2026.** The repository is public,
  and `PROJECT_URL` in `engine/__init__.py` now names it
  (https://github.com/PastFumbler/MAATS), as the map tool's client name in
  `tools/get_pack.py` already did. Still to do once: `npm ci`, `npm run
  build` and `npm test` on a clean copy (only the engine tests were tried
  on a clean copy); the installer round does this.

## The real feeds: limits that are not faults

- **Planes are live only for the area in view**, fully from about zoom 6
  inward (one 1080p screen needs 6 circles at zoom 6 and 20 at zoom 5; the
  budget is 15). A wider view shows one area about 1,300 km across and a
  note that says which: round the plane you follow, else round the place you
  last zoomed in on (while it is in view), else round the middle of the
  screen. Everything else on the map is the world-wide military list (about
  350 red dots, mostly over the USA). Started fully zoomed out and never
  zoomed in, the area is the middle of the map, which is then on the equator:
  the military list is all there is until you zoom in somewhere once.
- **adsb.fi counts requests per internet address.** Two copies of Planeteer - MAATS, or
  Planeteer - MAATS and another adsb.fi tool, on one connection share one request a
  second. The feed is then told to wait (429) now and then, pauses 30 s and
  carries on; planes stand still meanwhile and are dropped after 60 s.
- **Military and emergency planes ride on the Planes layer.** There is no
  switch of their own yet, and an emergency shows only in the details rows
  ("Squawk 7700 (emergency)"), not on the map.
- **Ships at world zoom are a sample** of about 10,000, thinned by the
  service, with positions rounded to about a kilometre. Zooming in to less
  than about 95 square degrees (the English Channel) brings every ship.
- **Coverage follows the volunteers.** Dense in Europe and North America,
  thin in much of Asia and Africa, empty mid-ocean.
- **Trails**: a plane's starts when Planeteer - MAATS first sees it. A ship's reaches back
  24 hours only when Open Waters knows the ship and its details were opened.
- **Routes of planes** come by callsign from adsbdb.com and can be out of
  date; nothing checks that the plane is anywhere near that route.
- **Ships send nonsense now and then.** A speed over 70 knots or a length over
  500 m is treated as "not known". A believable but wrong speed (an anchored
  tanker "doing" 30 knots was seen) is not caught, and the window carries
  that ship forward for up to three minutes before the next report corrects
  it. A wrong navigational status is shown as sent.
- **When a position's time is not known exactly.** Open Waters gives, for a
  ship in an area answer, the time of its last message of any kind. For a
  ship first seen that way whose last message was its name and size, the
  position may be up to six minutes older than Planeteer - MAATS believes, and the ship
  is drawn a little ahead of where it is until its next position arrives.
  (Once a position is held, the same spot with a later time no longer moves
  the ship.) For a plane, the first answers of a session can be stamped up to
  two seconds late, until a fresh one has shown how far the clocks are apart.
- **A plane without a ground speed** is drawn with its speed through the air
  (off by the wind), and says "0.0 kn" on its card when it sends neither.
- **A feed's "trying again in N s"** is the figure at the moment of the
  failure; it does not count down.

## Cameras and weather: limits that are not faults

- **Live video is not played.** Iowa's 690 video cameras show their still
  picture with a note. `hls.js` is not among the window's packages, and the
  page's policy lets no video host in (`engine/policy.py` says what to add).
- **Two sources are off by choice**: Spain's DGT (opt-in, its legal notice)
  and New South Wales roads (every picture asked for was an "unavailable"
  page). **Not switched in at all**: Wikidata's links (Wikimedia refuses a
  client without a contact address), Singapore (not built). The Basque
  Country shows Bizkaia's 60 cameras of about 390. See
  `engine/cameras/INTEGRATION.md`, section 9.
- **A crowded view shows 500 markers at most** and says "Too many here"; with
  the margin Planeteer - MAATS asks for round the view, London at zoom 11 already says so.
- **A camera that has gone stays on the map** until its source's list is
  fetched again (a day, for most), and its panel then says "Picture did not
  load".
- **Link-only cameras lead to pages Planeteer - MAATS has never looked at.** The panel
  says so, names the site, and says "(not a secure page)" for the 1,393 that
  are plain http. OpenStreetMap's 9,901 links are whatever mappers entered.
  `engine/cameras/links.py` refuses the kinds of address listed in
  `docs/ARCHITECTURE.md` ("Which links are offered"), directories of
  unsecured cameras among them, but it is a list of known names and
  patterns: a directory or a dynamic-DNS service it has never heard of
  passes, and so does a camera's own server behind an ordinary-looking name.
  In the list saved on 1 December 2026 the wider check drops 13 more links
  (five built-in camera pages, eight with a password in the address).
- **Several cameras on one spot share one marker** (a small stack); the panel
  lists them as buttons. Finland's cameras carry no direction and the same
  name for every view, so its buttons read "View 1", "View 2": which way
  each looks is only seen in its picture. Two spots a few pixels apart are
  still two markers; the one Planeteer - MAATS can show itself is on top.
- **Cameras are drawn under ships and planes.** In a busy port most markers
  are covered; only the camera on show is drawn again on top. "Cameras
  nearby" in a ship's panel is the way to the others.
- **A large picture is shown at its own size at the most** (Finland 1280 by
  720, DriveBC 800 by 468). Windy's pictures are never enlarged (its terms);
  a click on one opens its page on Windy instead.
- **Windy** (own key only): pictures are 400 by 224 at most; a one-degree
  square brings its 150 most viewed cameras at most; a Windy fetch slower
  than 3 s shows its cameras a moment later. A hop across six cities in half
  a minute cost 40 requests to Windy, under Planeteer - MAATS's own ceiling of 60 a
  minute (Windy allows 300); past the ceiling the source pauses and says so.
- **"Camera list fetched" is a date in UTC**, so late in the evening west of
  Greenwich, or after midnight east of it, it can differ from the local date.
- **The weather readout shows a dash for a moment** after the view moves to
  another place (2 s for the view to rest, then the request; up to 10 s when
  the view jumped twice in a row), because the reading of the old place is
  taken off the moment the view goes there. A small drag, or the details
  panel opening, no longer blanks it: the reading stays until the new one is
  in, and may then change by a tenth of a degree. While the map follows a
  ship or plane the reading is renewed every 30 s at most.
- **The first start fetches 25 camera lists** (about 40 s; the Basque list
  is the slowest). Meanwhile the map says "Fetching the camera lists: n of
  25 are in" and the Cameras switch reads "loading" while it has nothing to
  show; it does not say which place's list is still missing.
- **The weather is a model's current value** averaged over nine points, not a
  station's measurement; over mountains or a coastline the average hides
  large differences.
- **YouTube positions are set by hand** and can be a few hundred metres off.
  A stream whose owner restarted it under a new video id stops playing until
  `youtube_streams.json` is updated by hand (`python -m engine.cameras.tools.check_streams`
  says when a video is gone; it asks YouTube's oEmbed address only, so it
  cannot tell whether a stream is live now).
- **No stream's "Made For Kids" mark has been checked yet**: every entry's
  `made_for_kids` is null. A maintainer checks each by hand on YouTube before
  a release and takes out any that is Made For Kids (the engine never offers
  one marked true). Planeteer - MAATS itself tracks no one, which is what
  YouTube asks of an app for those videos.

## Cameras and weather: not verified

- **In the real window, pictures of eight sources were seen** (London,
  Finland, Hong Kong, British Columbia, Toronto with its mislabelled PNG,
  Iceland, Queensland, Windy) and one refresh after a minute (Queensland).
  The other eleven picture sources were fetched by Python only, never shown
  in the window.
- **One YouTube stream was played in the real window** (Port of Rotterdam,
  for about ten seconds, the picture advancing). The other 29 were only
  checked by the stream checker. Sound, full screen and a stream that has
  ended were not tried. WebView2 logs "Tracking Prevention blocked access to
  storage" for the player; it plays all the same.
- **Not yet tried in the real window**: the note before the first stream,
  YouTube's own links in the player (the logo, the title) opening in the
  PC's browser through the sandbox's `allow-popups`, and whether YouTube
  accepts the player with `widget_referrer`. The headless tests show the
  note, the links' `target="_blank"` and the sandbox, but not pywebview's
  hand-over to the browser.
- **Windy's picture addresses expiring** was never seen: the addresses
  carried no visible token, and nobody waited ten minutes with a panel open.
  A real 401, 429 or daily limit from Windy was never met either; those paths
  are tested against a stand-in. Windy's player was seen to load in its
  frame; pressing its own play button was not tried.
- **"Open in browser" was pressed once in the real window** (a Luxembourg
  camera): the PC's default browser opened the page. The credit links in the
  panel (`target="_blank"`) were not clicked.
- **Hours of running**: the 15-minute weather refresh, the six-hour Windy
  reuse and the daily refetch of the camera lists were tested with a made-up
  clock only. The longest live run was six minutes.
- **A first start without the saved camera lists inside the real window.**
  It was done once in headless Edge (all lists in about 40 s, one request
  per source, 25 for the Basque list); the real-window runs all had the
  lists on disk.
- **Open-Meteo's counting.** Whether a nine-point request counts as one call
  or nine is not stated; Planeteer - MAATS counts points and stops at 9,000 a day. No
  real failure or 429 from Open-Meteo was seen.
- **A Windy camera that doubles an official one** (the 30 m rule) was tested
  with invented cameras only.
- `window/devserver.mjs` (the stand-in engine for window development) does
  not speak the camera and weather routes.

## The real feeds: not verified

- **Hours of running.** The live checks lasted two to three minutes each.
  Memory over a day, a real outage and recovery, the stream reconnecting
  after a real network drop, a PC waking from sleep: covered only by tests
  against stand-ins.
- **A real refusal.** adsb.fi answered one real 429 during the reviews
  (several checks were using it from this address at once). It sent no
  Retry-After; Planeteer - MAATS stayed silent for 30 s and then carried on, with no
  error shown for the single stumble. Open Waters and Digitraffic never
  refused anything, so their back-off, and the handling of the 403 Open
  Waters has announced for 2027, are proven only against stand-ins. The
  wording of that 403 is a guess: Planeteer - MAATS takes a 403 that mentions
  "User-Agent" (or any 403 on a map tile) for it.
- **The Open Waters token.** No token was made (no sign-ups), so the Bearer
  header and the higher limits are untested against the real service.
- **Views across the 180 degree line and near the poles** with real feeds.
- **Emergency lists with content.** No plane was squawking 7700 during the
  checks.
- **The aircraft type table** (`engine/data/plane_types.txt`, 375 types) was
  written from memory of published figures. About 1 plane in 25 has no match
  and is drawn at a default size, with its class taken from the feed's size
  category.
- **The links** in the bottom strip and the details panel (`target="_blank"`)
  are meant to open in the PC's own browser; pywebview's code does that, but
  no link was clicked in the real window. (Camera pages are opened another
  way, by the engine, and that was tried: see above.)
- Frame rate, smooth motion, hover and click are measured in headless Edge,
  not inside the real window (with the real feeds: 10,600 ships and 400
  planes at 100 frames a second). The real window was checked for start-up
  time, layout, and pictures of both layers with real data.
- A cold start after a reboot, a map pack larger than 3.8 GB, and multi-range
  requests are untried.

## Photos: decisions and their reasons, limits, and what was not verified

Decided (change them if you disagree; each is one line of code):

- **The project's public address is now sent to three more services.**
  Planespotters, Wikimedia Commons and Wikidata are told
  `MAATS/<version> (<the project's address>)` with every photo look-up.
  Planespotters answers nobody without such an address; Wikimedia's rules ask
  for one. Every copy of Planeteer - MAATS sends the same name, so complaints about any
  copy arrive at that address, and one badly behaved copy could get all of
  them refused. No email address and nothing about the user is sent.
  **For the owner to decide:** a reviewer pointed out that this profile page
  gives a stranger no way to write to anybody (no email, no website, no
  project called Planeteer - MAATS where an issue could be opened). Planespotters asks
  for "a contact URL or email so we can reach you if needed" and Wikimedia
  for "some way of contacting you"; both accept the address today, but a
  contact that cannot be used invites a block instead of a warning. The
  simplest cure is a public Planeteer - MAATS project page, even an empty one, where
  people can open an issue, and `PROJECT_URL` in `engine/__init__.py`
  pointing at it. Nothing was changed here: it is the owner's name and the
  owner's choice, and no email address should go in without him.
- **Photos are on, with no switch to turn them off.** Opening the details of
  a ship or plane tells a photo service this PC's internet address and which
  ship or plane was looked at. photos.md suggested a setting ("Photos in
  details"); it is not built.
- **Airport-Data.com is used, last in line.** Its only permission is the
  site admin's word in a forum thread of 2015 (photos.md). To drop it: take
  `"airportdata"` out of `PLANE_ORDER` in `engine/photos.py` and its line out
  of `PHOTO_HOSTS` in `engine/policy.py`.
- **Nothing is kept on disk**, so the first opening after every start asks
  the service again. Answers live in memory for 24 hours.
- **After the review of 2 December 2026** (each a line or two of code):
  every credit now begins with "Photo:", Wikimedia's too; the credit is a
  little larger (0.85 of the panel's letter size instead of 0.8) and its
  place keeps room for three lines instead of two, so a long credit no
  longer pushes the words down when the photo arrives; one look-up for a
  ship stops after five requests (`SHIP_REQUESTS`); a photo found while a
  better service could not be asked is kept 10 minutes instead of 24 hours.
- **Only Planespotters' host `t.plnspttrs.net` is let into the page.** Its
  documentation shows `cdn.planespotters.net`; the real answers did not use
  it. If Planespotters moves its pictures to another host, its photos
  quietly stop and the next service is tried, until the host is added to
  `PHOTO_HOSTS` and `PICTURE_HOSTS`.

Limits that are not faults:

- **Most ships have no photo**: only those with an IMO number that Wikidata
  or Open Waters ties to a picture on Wikimedia Commons, which is mostly big
  sea-going ships. A ship that sends no IMO number and has no Open Waters
  record asks nobody. Looking a ship up by its MMSI alone is not built (it
  would add few ships, and an MMSI passes from ship to ship).
- **The photo can be of another vehicle.** A registration is handed to a new
  aircraft over the years, so a Commons category by registration can show
  the earlier holder; a Commons category of a ship can hold a picture of
  something else on the quay. The photo from Planespotters is by the
  aircraft's own address and is the least exposed to this. Seen in the trial
  of 2 December 2026: Wikidata named, for a dredger, the picture of another
  ship of the same name. Since then a ship's picture whose file name carries
  another ship's IMO number is passed over (the right picture was then found
  in the ship's category); a wrong picture whose name carries no number
  cannot be told apart.
- **The photo can be years old**, in an earlier livery or under an earlier
  name. Seen in the review: a sailing vessel showed a picture whose page
  carries her former name: the same ship (same IMO number). Right photo,
  but the name on its page differs from the panel's.
- **A ship's details still carry the "Photo" link row** from Open Waters,
  beside the picture itself. Harmless; it can go once the picture has proved
  itself.
- **A look-up that takes longer than about 12 seconds answers "none"** for
  that opening; it goes on in the background and the answer is there at the
  next opening.
- **When a service is resting** (after a failure, a refusal, at its
  ceiling, or with a long queue) the others are still asked; an answer
  reached that way, a photo or "none", is forgotten after 10 minutes
  instead of 24 hours. So while Planespotters rests, a plane whose photo
  came from Wikimedia or Airport-Data is looked up again each time its
  panel is opened more than 10 minutes later (the ceilings still hold).
- **A ship whose record and Wikidata name different pictures and
  categories, none of which has a usable picture, gets "No photo found"
  after five requests**, although a sixth or seventh might have found one.
  Rare, and it keeps one ship from using up Wikimedia's ten a minute.
- **A very long credit can still move the words.** Room is kept for a
  credit of two lines and a licence of one. The longest credit the engine
  hands out (a 60-character name) fitted in two lines in the test; a name
  set in wide capitals, or a licence name long enough to wrap, could need a
  line more and push the words down by one line.
- **Under a short credit there is now an empty gap of two lines** (three
  under "No photo found"): the price of the room kept for long ones.

Not verified:

- **A click on a photo in the real application window was not tried**: it
  that would have opened a tab in a browser on the PC. What was
  tried instead, in headless Edge against the real services with a recorder
  in place of the browser: a click on a real Planespotters picture made the
  engine "open" exactly that photo's page on `www.planespotters.net`, and
  the page itself opened nothing. The same engine route did open a camera's
  page in the real window on an earlier day.
- **How many planes and ships get a photo is known from one small trial
  only** (see "Tried for real" below): 19 vehicles, at three in the morning
  UTC, over England, Germany, the US east coast, the Strait of Dover, the
  Gulf of Finland and Rotterdam. photos.md's figures (three planes in four,
  10 to 18 ships in 100) are from an earlier 30-vehicle sample. The ships of
  the trial were picked large and named, so its 5 of 12 flatters ships.
- **Airport-Data and `upload.wikimedia.org` pictures were not seen in the
  window**: every plane photo of the trial came from Planespotters (the one
  plane it lacked had none at Airport-Data either) and every ship photo from
  `thumb.wikimedia.org`. A small picture without a stated size is shown by
  the tests with a made-up one.
- **A real refusal or "slow down" from a photo service was never seen.**
  The pauses (1 to 30 minutes, or as long as the service says) are tested
  against stand-ins only. What Planespotters calls "reasonable limits" is
  not published; Planeteer - MAATS keeps to 20 look-ups a minute and 1,000 a day.
- **Wikidata's own limits were not looked up**; Planeteer - MAATS keeps to 5 a minute.
- **Planes with a made-up address** (`p:~...`, looked up by registration)
  were not tried against the real services. A military plane, a light
  aircraft, a business jet and a helicopter were (see below).
- **Hours of running**: the 24-hour memory and the daily ceilings were
  tested with a made-up clock, not by waiting.

Tried for real on 2 December 2026 (headless Edge with the real feeds and the
real photo services, each vehicle opened once; then two short openings of
the real application window):

- **Planes: 6 of 7 had a photo**, every one from Planespotters: three
  airliners (0.4 to 1.4 s from the click to the picture on show), a US Air
  Force transport (0.3 s), a light twin (2.2 s) and a business jet (0.4 s).
  A French ambulance helicopter had none anywhere (1.1 s to "No photo
  found").
- **Ships: 5 of 12 had a photo**, every one from Wikimedia Commons: a
  container ship, a 299 m tanker, a cruise ship, a passenger and cargo
  ferry, and a dredger (0.7 to 2.2 s). None: two container ships, a second
  cruise ship, a cargo ship, a tanker, a tug and a dredger; one of them sent
  no IMO number, so nobody was asked.
- **Every picture was whole** inside its place (checked by measuring, and by
  looking at the screenshots in `tests/artifacts/photos/live-*.png`).
- **Requests in that trial**: the engine asked Planespotters 7 times,
  Wikimedia Commons 8, Wikidata 3 and Airport-Data once; the page loaded 7
  pictures from `t.plnspttrs.net` and 6 from `thumb.wikimedia.org` (one of
  each a second look at the same vehicle) and asked nothing else outside the
  PC. Nobody refused or said "slow down".
- **Wikidata was slow once** (no answer in 8 seconds). As designed it was
  then left alone for a minute, and the four ships opened in that minute
  were told "No photo found" without being asked about (an answer forgotten
  again after 10 minutes). Asked afterwards, none of the four had a photo,
  so the count above stands. In daily use this means: after a hiccup at
  Wikidata, a ship known only by its IMO number can show "No photo found"
  for up to 10 minutes although it has one.
- **The real window** (WebView2): a real plane photo and a real ship photo
  showed, with no violation of the page's policy and no error; ships,
  planes, the cameras (one London camera picture showed) and the weather
  readout all still worked.

## News: decisions and their reasons, limits, and what was not verified

Decided (change them if you disagree; where it is one line, the line is named):

- **Press stories are a headline and a link, nothing more.** The request
  asked for a "tldr inside the app". No publisher permits its text, an
  excerpt or a summary of it inside another app (each one's terms
  were read), so the in-app text exists only for the official alerts and
  for the chokepoint facts Planeteer - MAATS works out itself. The engine never reads
  the body of a press feed at all. If that is too thin, the remedy is more
  official sources, or asking a publisher in writing.
- **The Loadstar is in.** Its terms were read again on 2 December 2026: "You
  may use our RSS feeds to create links back to our website." Its ban on
  automated use speaks of AI training, scraping and data mining, and its
  "minimum claim of 1,000 pounds per infringed article" is about copying
  articles. Planeteer - MAATS shows its headline and a link. To leave it out:
  `"news_off": ["press-loadstar"]` in `settings.json`.
- **JOC and four others say "personal use".** JOC forbids "commercial or
  public use"; MarineLink, Seatrade, STAT Times and OilPrice.com say much
  the same. Each copy of Planeteer - MAATS reads the feeds on its user's own PC and
  passes nothing on, which is a feed reader's use. That is a reading of
  their terms, not a permission. It stops being true the day Planeteer - MAATS is sold
  or a shared server collects the news.
- **The FAA's terms were not read.** No terms could be found beside its
  status service; works of the US government are normally public domain.
  To leave it out: `"news_off": ["faa"]`.
- **NGA's terms could not be read** (its portal is under maintenance), for
  the same reason it is taken as public domain, with "Not for navigation"
  as its credit.
- **NGA's robots.txt could not be read either** (9 December 2026: 503, the
  maintenance page). The robots standard (RFC 9309) says to take a server
  error there as "everything disallowed"; the app still reads the five
  files the maintenance page itself serves to mariners, every 6 hours. An
  open question for the owner: skip NGA while its robots.txt cannot be read
  (a check before each round). To leave it out now: `"news_off": ["nga"]`
  (this stops the sea counts of Travel advice for NGA too).
- **The oil price comes from the EIA's own web page.** FRED, which has the
  same figures, asks apps to use its API, which needs an account; the US
  Energy Information Administration's own history page is used instead
  (its terms, and one open question about them, are under "Markets" below).
  To have no oil price at all: `"news_off": ["oil"]`.
- **Ground delay programmes are in the list, without a circle; ground
  stops get a circle**, at 52 large US airports whose positions Planeteer - MAATS
  holds. (At first both got a yellow circle; a reviewer found three
  routine delays at passenger airports pulsing on the map.) To drop the
  FAA altogether: `"news_off": ["faa"]`.
- **Only 30 navigation warnings, and only some kinds.** Of 93 Atlantic
  warnings in force, 19 spoke of something Planeteer - MAATS takes (adrift, wrecked or
  in distress; mines; firing, rockets and exercises; attacks;
  satellite-navigation interference); surveys, cables, icebergs and unlit
  buoys are left out. Each has severity 1 and a circle.
- **Chokepoint thresholds**: under 70 % of the same week a year ago is a
  warning, under 50 % severe (`WARNING_SHARE`, `SEVERE_SHARE` in
  `engine/news/sources/portwatch.py`). "A year ago" is 364 days back, so
  that weekdays match.
- **Settled (3 December 2026): the setting `news_off` now has switches.**
  The News tab of the Settings panel has one per source; the hand edit in
  `settings.json` still works.
- **Tags come from word lists** (`engine/news/topics.py`). They were tuned
  against one day of real headlines, which were not kept.

Limits that are not faults:

- **Most press headlines get no circle**, and that is the design. In the
  live run of 2 December 2026: 233 press headlines, 25 with a place, 9
  with a circle. A headline is placed only by a name in Planeteer - MAATS's own list of
  448 places (468 since the reviews, with the twenty "sea off ..."
  entries; then 27 of 224 had a place and 12 a circle); a country alone is
  never a place.
- **A circle can still be wrong or beside the point.** Seen that day: an
  opinion piece about a closure got the closure's circle; a headline naming
  two ports of one country was placed at the one Planeteer - MAATS knows. The matcher
  refuses ships' and companies' names by word lists ("MSC ...",
  "...-flagged", "... Shipping"), which cannot be complete.
- **Topics are rough.** 107 of 233 headlines (119 of 224 after the
  reviews' stricter word lists) matched nothing and are
  "Other". "Strike" is counted as a labour strike only beside words about
  work; some real strikes will be missed.
- **The same story twice.** Two publishers' headlines are merged only when
  their words overlap enough (the rule was loosened after the reviews: 12
  merged in place of 2 on the same day's list). Retellings in quite
  different words still stay apart; the window draws circles on one spot
  as one and lists the others under "Also at this spot on the map".
- **Chokepoint counts are late and soft.** PortWatch's newest day was three
  days back; the newest days can be revised upward later, which would make
  "last week" look lower than it was.
- **The oil price is about a week old** (the figure for 24 November on
  2 December) and is a daily spot price, not a market quote.
- **The first fill takes about 70 seconds**: 25 requests, one at a time, two
  seconds apart. Alerts and chokepoints come first, the press after.
- **At most 300 items.** The twelve feeds alone carried 233 that day; when
  the ceiling is reached the oldest press stories without a circle go.
- **Storms outside the Atlantic and eastern Pacific** come only through
  GDACS, and only once GDACS rates them orange or red.
- **Switching the layer off stops the asking at once.** (The one exception
  there was, an oil-price request in a worker thread, went with the second
  program.)

Not verified:

- **No storm and no GDACS alert was seen.** The hurricane season was over
  and every GDACS event was finished. Both readers are tested against
  made-up answers in the shape the services document; how a real storm
  reads is unseen. GDACS's shape was seen (56 finished events), NOAA's
  storm shape was not.
- **No FAA ground stop was seen**, only delay programmes; the stop's shape
  is the documented one.
- **Two of the five NGA lists were never fetched** (AMENDED, 4 December
  2026: it was four). Only the Atlantic list answered on 2 December; then
  the name `msi.nga.mil` stopped resolving (twice, and again in the live
  run, where the source showed "error ... trying again in 15 min" and
  everything else carried on). On 4 December it resolved again and the
  research saw the Pacific list (161 warnings) and the NAVAREA IV list
  (101) answer in the same shape (their header line no longer carries a
  year; each warning's own line, which is the one read, still does). The
  NAVAREA XII and Arctic lists are assumed to have the same shape.
- **The "nothing new" answer (HTTP 304)** was not seen from a real feed: the
  live run asked each feed once. It is tested against a stand-in. Three of
  the twelve feeds (JOC, Air Cargo News, OilPrice.com) give neither an ETag
  nor a Last-Modified and are fetched whole each time (16 to 40 kB every 15
  minutes).
- **A long run.** The live run lasted three minutes. A day of running, a
  feed that changes its format, a service that starts refusing: all unseen.
  Back-off and recovery are tested with scripted failures only.
- **The window side** has its own list just below ("News: the two halves
  tried together").
- **A press feed over plain http** or a feed that redirects to another host
  is refused by design; no real feed did either on the day.

## News: the two halves tried together (2 December 2026)

The engine and the window were built side by side and then run together:
all four test commands, five and a half minutes in a hidden Edge against the
real feeds, and two short openings of the real window (once with made-up
data, once with the real feeds). The browser was replaced by a recorder
throughout: no tab was opened.

What was seen with the real feeds:

- **254 items after 65 seconds**: 233 press headlines, 9 official items
  (4 USGS earthquakes, 3 FAA delay programmes, 2 EIA articles), 12
  chokepoint facts. 19 of 20 sources answered; NGA's name did not resolve
  and its light said so. GDACS and NOAA answered with nothing to show.
- **45 items had a position; 19 were circles** (9 press, 4 earthquakes,
  3 airports, 3 chokepoints): 12 yellow, 4 orange, 3 red. At world zoom the
  19 are drawn as 12, because six Hormuz headlines and the Hormuz count
  share one spot, and the hover card says "and 6 more here".
- **Oil line**: "Brent 91.80 USD a barrel, 24 Nov, up 0.60", credited then
  to the U.S. Energy Information Administration, via FRED (now to the EIA
  alone, whose page it is read from).
- **Requests**: none before the layer was on. 25 news requests in five
  minutes with it on, each host once (PortWatch's twice; NGA's five tries
  met no server), never two within 2 seconds. None in the 45 seconds after
  it went off, and none when it was switched on again (the 254 items were
  back at once). The page itself asked nothing of any news service; the
  page's policy reported no violation in the real window with every layer
  on.
- **Each kind of item** read as it should: a press item showed the
  headline, publisher, age, topics, the place named in the headline, the
  button "Open at maritime-executive.com" and the one quiet line, and
  nothing else; the button handed the recorder an https address on that
  same site. An earthquake, an airport delay, an EIA article and two
  chokepoint items showed their full text, credit and (chokepoints) "Data
  to 29 Nov 2026". Every topic filter showed exactly the number the engine
  counted; "On the map only" showed 19.
- **Tracking held.** A real ship was tracked; the News tab, a far-away
  news item, Esc on the News tab and the way back to Details left it
  tracked and followed, and the map did not move to the news item.
- **Frames.** Made-up fleet (3,000 ships, 1,500 planes) at 1366 by 768 in
  hidden Edge: median 6.9 ms, 99th percentile 7.4 ms without circles, the
  same with 30 circles of which 20 pulse, the same with reduced motion.
  In the real window (1584 by 861, a 144 Hz screen) with the real news
  only: median 6.9 ms, 99th percentile 7.3 ms. With about 10,000 real ships
  and every layer on, the 99th percentile was 14 ms (now and then a frame
  is missed) before the news list had filled as well as after, so that is
  the ships' cost, not the circles'.

Put right while the halves were joined:

- **"Fetching the news" could stand for four seconds** after pressing N
  although the count already showed: the window's first question could
  overtake the switch, and it then waited four seconds to ask again. It
  now asks again as soon as the engine's "news" message is in
  (`window/src/ui/newspanel.ts`); a window test holds it to three seconds.
- **Two tag rules, after reading the real headlines** (`engine/news/topics.py`):
  "closes" and "closing" about deals, gaps and years no longer count as a
  closure (three of that day's seven "closures" were a company closing an
  acquisition, a magazine closing the year and a carrier that "closes in"
  on another); and a ship that
  strikes or hits a pier, quay, bridge, crane or reef, or "grounds" off a
  coast, is now an accident (a bulk carrier that struck a pier at a named
  port had no "accident" tag and so no circle). With both changes the same
  day's list read 4 closures, 11 accidents and 20 circles in place of 7, 9
  and 19.
- The window tests now refuse to run against their own stand-in: they fail
  if the engine does not answer the news itself.

Ten real headlines read critically (the headlines themselves are not kept):

- Right place and right tags: a hijacking, placed in the gulf it named; a
  military strike on a boat in a strait (told by two publishers, not
  merged); a seafarer hurt in an attack in the same strait; a contract at a
  Baltic port (no circle, rightly); a terminal venture placed at the port
  whose district the headline named (no circle).
- Right place, circle beside the point: an opinion piece about what a
  strait's shutdown did to another continent's economy; an analysis of an
  attack on a port and the grain trade.
- Half right: a headline about explosions at two ports was placed at the
  one port Planeteer - MAATS's list knows (the other is 280 km away) and also tagged
  "accident".
- Wrong tags, no harm on the map: a cruise line's gift to military
  charities and a frigate contract are "Conflict and security"; a product
  that helps ships avoid collisions is "Accident"; an air-cargo
  publisher's story about an airport by its short name has no "Air cargo"
  tag.
- No headline was pinned to a wrong place among the 25 that had one.

Limits of the window, known and left:

- **All rings pulse in step**, on purpose (calm and cheap).
- **Circles lie under ships and planes by design**, so in a crowded port
  the dot can be covered. (Since the reviews the dot is a little larger
  than a plane's and has a dark middle, and the pointer finds a circle
  anywhere within 12 pixels of its middle; see the section below for what
  is still not reachable.)
- **The FAA's items lead the list for a while after News is switched on.**
  The FAA does not say when a programme began, so an item's time is when
  Planeteer - MAATS first saw it: "now" right after switching on, and honest from then
  on (it does not start again every half hour).
- (Put right after the reviews: an EIA article is now an "Official
  report"; a headline about a counted chokepoint stands on the count's own
  spot; NGA is tried once a round, not five times, while it cannot be
  reached.)
- (Put right on 7 December 2026: a camera's player now stops when the News
  tab is put in front of it; see docs/ARCHITECTURE.md, "A live stream in
  the panel".)
- **No switches for single news sources, no unread count, no ticker, no
  search**; the list shows at most 300 rows and the map the newest 200
  circles (since "News on the map", 3 December 2026: the 200 most severe,
  then newest). The "News" light in the bottom strip is not clickable. The
  topic buttons take up to four lines of the narrow panel.
- **The panel covers the east of the map** when it is open at world zoom
  (the Kamchatka and Aleutian earthquakes were under it).

Not verified:

- **A 60 Hz screen.** Every frame figure is from one PC at about 144 frames
  a second.
- **Reduced motion in the real window.** It was checked in hidden Edge
  only (no ring moves, one still ring each); the PC's own setting was off.
- **The light map in the real window**, and 200 circles or 300 rows of
  real news at once (the day gave 254 rows and 20 circles).
- **A real storm, GDACS alert, NGA warning or FAA ground stop in the
  window**: none existed, so their item views were seen with made-up data
  only.
- **A changing list.** In five minutes the real list did not change; a
  list that changes under an open item is tested with staged answers only.
- **"Open in browser" with the real browser.** Only the recorder was used,
  as instructed; that the PC's browser really opens the page is the same
  code path as the camera panel's button, which was tried earlier.

## News: after the two reviews (2 December 2026)

Two reviewers went through the news: one for safety, terms and politeness,
one for what the owner would see. Every finding was reproduced first. What
was done about each, in the reviewers' order.

**For the owner to decide** (nothing here was decided for good; each is one
line to undo):

- **Where the oil price comes from.** FRED's terms page says apps are
  welcome "through the free API" (which needs an account) and its short FAQ
  says "Don't do any data mining, scraping or extraction of FRED data";
  and FRED had not answered the engine's usual program, so a second one had
  been added to get through. That is too close to getting round a refusal.
  Planeteer - MAATS now reads the same official figures from the US Energy Information
  Administration's own page (`https://www.eia.gov/dnav/pet/hist/RBRTED.htm`):
  public domain ("You may use and/or distribute any of our data"), no key,
  not forbidden by EIA's robots.txt, and it answers the usual program. FRED
  is no longer contacted. The cost: this is a web page, not a data file.
  It is 454 kB (fetched whole about once a week; the checks in between are
  answered "not changed" in a few hundred bytes), and if EIA changes the
  page's layout the oil line simply goes missing until the reader is
  adjusted. The cleanest source would be EIA's own data service with the
  owner's own free key; Planeteer - MAATS signed up for nothing. To have no oil price:
  `"news_off": ["oil"]`.
- **EIA's site asks robots to stay out of `/rss`**, and the EIA's daily
  articles are read from `/rss/todayinenergy.xml`, every 6 hours. A feed is
  published to be read by feed readers, and the content is public domain,
  so this is taken as aimed at search engines. Strictly read, Planeteer - MAATS is a
  program fetching a path the site lists as off limits. Off by default since 2 December 2026 (the owner\'s choice); to
  have it, take `"eia"` out of `"news_off"`. (The oil page above is under `/dnav/`,
  which the robots file does not name.)
- **GDACS asks robots to visit only between 04:00 and 06:45 UTC**, at most
  one page a minute. Planeteer - MAATS now asks every 30 minutes (it was 15), and "only
  if changed" whenever GDACS gives something to ask with, but still round
  the clock: disaster alerts read once a night would be of no use. Those
  robots lines are written for crawlers of the whole site; Planeteer - MAATS asks one
  address. Off by default since 2 December 2026 (the owner's
  choice); to have it, take `"gdacs"` out of `"news_off"`.
- **Earthquakes and airport delays on the map.** See "What the map shows
  now" below; if that is too quiet or too loud, the numbers are at the top
  of `engine/news/sources/usgs.py` and `faa.py`.

**Put right, each with a test:**

- **NGA, told to slow down, asked the other four files anyway.** Now the
  first "too many requests" (or the first failure to reach the server at
  all) ends the round: one request, not five. Seen live: one try while the
  name does not resolve.
- **A feed in UTF-16 could slip a DOCTYPE past the check.** The check now
  holds in any encoding: UTF-16 and UTF-32 feeds are not read at all, and
  the XML reader itself stops at the first DOCTYPE or entity declaration.
- **One absurd date silenced a whole source for a round.** A story dated in
  the year 99999, an earthquake at time "NaN", a GDACS event dated in the
  year 1: each now costs that one date or that one item.
- **A picture's caption could be shown as the headline** when a feed put
  `<media:title>` before `<title>`. Only the story's own title is read now.
- **One real headline stood in the research note** (and one EIA article
  title). Both are now descriptions.
- **Circles for things that do not move cargo.** What the map shows now:
  an earthquake is as severe as USGS's own damage estimate says (green: in
  the list, no circle; yellow, orange, red: a circle of that weight), and
  gets a yellow circle at least when a port, strait, canal or cargo airport
  of Planeteer - MAATS's list lies within 100 km. A ground delay programme is in the
  list only; a ground stop keeps its circle. A press headline about a
  strike or a closure, or one that says something happened (attack,
  hijacking, explosion, sinking, grounding, ships hit), is now orange and
  no longer below everything official. On the day's real data: all four
  earthquakes (USGS: "green") and the three airport delays lost their
  circles; the hijacking, the attacks at Hormuz and the grounding off
  Bulgaria are orange; Hormuz at 1 ship a day is the only red.
- **PortWatch's newest day was a half-counted day** (Bosporus: 1 ship,
  where every other day had 21 to 69) and made "49 % below" read "58 %
  below", red in place of orange. The newest day listed is now always left
  out, and the item says which days were counted and which day was left
  out. Seen live: Bosporus 53 ships a day, 49 % below, orange.
- **The gravest items were buried** (the Hormuz count was row 179 of 254).
  Above the newest-first list there is now a short block, "Most serious on
  the map": up to five items that are orange or red on the map, the worst
  first. Seen live: Hormuz first. The list below is unchanged.
- **The same story several times.** The matching was loosened with care
  (see `engine/news/store.py`): 12 stories told by two publishers were
  merged on the day's real list, where 2 had been; one publisher's own
  second telling is merged when it is nearly the same and within 12 hours.
- **Wrong tags.** "Navy", "naval", "military", "warship" and "armed" no
  longer make a story "Conflict and security" by themselves; "gas",
  "spot", "ice", "drifts" and the "aircraft" of an aircraft carrier were
  dropped or narrowed; "blockade", a threat to ports, terminals or a
  strait, and "A-B strikes" now count as security; container and port
  charges as rates. Of the ten wrong security tags the reviewer listed,
  nine are gone on the same list.
- **Real incidents without a circle.** "Off Bulgaria", "off the Yemeni
  coast", "off Crete" and 17 more short coasts now give the sea
  off that coast, named as such ("Sea off Bulgaria (approximate area)").
  Three of the nine headlines the reviewer listed got a circle that way.
- **A circle that stands for several items let you read only one.** The
  item now lists the others under "Also at this spot on the map", each a
  button. Seen live: the Hormuz count named the five Hormuz headlines.
- **Circles hard to point at.** The dot is a little larger and has a dark
  middle; the pointer finds it within 12 pixels of its middle.
- **A failed source read "still loading" after News was switched off and
  on.** It now keeps saying that it failed, why, and when it tries again.
  Seen live with NGA. ("1 has not answered yet", not "1 have".)
- **Wording**: "the same week a year ago" (it compares one week); "1 ship
  a day"; an official item of severity 0 is an "Official report"; a
  headline about a counted chokepoint stands on the count's own spot.

**Not done, and why:**

- **Most incidents are still list-only.** The ship sunk "off Egypt" (two
  seas), the explosion "in Colombia", the blockade stories: a country or a
  long coast is still not a place, because a circle in the wrong sea is
  worse than none. Six of the reviewer's nine stayed without a circle.
- **"Congestion" does not make a circle.** It is now filed under "Port",
  but the fixed set of topics has no "delay" topic and port congestion is
  not a closure; adding a topic changes the contract and is the owner's
  call.
- **"Other" is not hidden by default**, and the header and topic buttons
  still take about 290 pixels of a 768-pixel window. With the new block
  four whole rows of the list are in sight there (five before).
- **An opinion piece still gets the circle of its subject** (an op-ed
  about a strait's shutdown is an orange "closure" at the strait). Keyword
  rules cannot tell telling from happening.
- **A circle under a parked plane** still cannot be clicked: the plane
  wins. The item is in the list. With ground delay programmes off the map
  this now needs a ground stop at a busy airport.
- **The FAA gives no starting time**, so its items read "now" just after
  switching on (see above).
- **Same-publisher repeats days apart** (a story published again after
  five days) stay two items, on purpose.

**Not verified:**

- **The oil page over weeks.** It was read twice on one day. That EIA
  really answers "not changed" between its weekly releases was seen once
  in a test stand-in, not live; a week with a holiday, or a changed
  layout, is unseen.
- **GDACS's "only if changed".** Whether GDACS gives an ETag or
  Last-Modified to ask with was not seen (one request, nothing running
  that day); without one it is a plain request every 30 minutes.
- **Earthquake severity on a damaging earthquake.** All four of the day
  were "green". Yellow, orange and red, the 100 km rule and an earthquake
  USGS has not rated yet are tested with made-up answers only.
- **A real ground stop, storm, GDACS alert or NGA warning**: still none
  existed.
- **The last live check used three of the twelve press feeds**, to spare
  the publishers a third request in one morning: 107 items, 12 on the map.
  The full twelve were run once on the code as it stood two small changes
  earlier (245 items, 18 on the map, 12 merged stories; the changes after
  it took the tsunami mark out of the earthquake rule and fixed "1 ships").
- **IMF's terms page** answered 403 to the safety reviewer, so PortWatch's
  wording still rests on the research note's earlier reading. The other
  eleven publishers' terms were not read again either.
- **A 60 Hz screen, the light map, reduced motion in the real window**:
  as before.

## Markets: the engine side (2 December 2026)

What was built: the layer "markets" in the engine (`engine/markets/`), the
route `GET /api/markets`, the websocket message `markets`, made-up figures
for `--source fake`. The ribbon itself is the window's half and is reported
on separately.

Tried with the real services, once, for two minutes, with only Markets on:
seven requests (five to `www.eia.gov`, one each to `www.ecb.europa.eu` and
`www.federalreserve.gov`), all ten figures on show after 15 seconds, every
source `live`, nothing asked again when the layer went off and on. The
figures that day: Brent 91.80 and WTI 82.24 US dollars a barrel, natural gas
3.30, diesel 3.79, jet fuel 3.40 (all for 24 November); one dollar bought
0.9168 euros, 0.7660 pounds, 159.87 yen and 6.6646 yuan (1 December); the
dollar index 123.99 (27 November, the day before it being 25 November
because 26 November was a US holiday).

Decided by the builder (each can be changed):

- **No answer in 40 seconds counts as "cannot be reached"** for the European
  Central Bank, like a failed connection or certificate: the stand-by
  (Frankfurter) is then asked. The contract named only connection and
  certificate failures.
- **A source whose round failed in part says `stale`**, also when the
  trouble is that one of its figures went missing (a page without its
  table), not only when an older figure is still on show. Its line names
  the page.
- **When the newest day's number cannot be used, the figure goes missing.**
  The day before is not shown in its place, although it would carry its own
  (older) date. Stricter than needed; the other choice is one line in
  `engine/markets/base.py` (`pick`).
- **Brent is not checked a second time by the markets.** It is the News
  panel's figure exactly as `engine/news/sources/oil.py` read it, so that
  the two cannot differ. Since the reviews `oil.py` itself applies the
  markets' rules to it (plain digits, a band, no day after today, no jump
  beyond twice or half), so both are protected alike.
- **One trouble with one EIA sibling page backs off all four** (15
  minutes, doubling up to 6 hours): the pages that are fine are then asked
  again sooner than every 6 hours, "only if changed", which costs each a
  few hundred bytes. The Brent page has its own back-off on its own object
  and, since the reviews, never resets the four others'.
- **The engine looks for a changed age every 30 seconds**, not once an hour
  as first written; it costs nothing and a figure turns a day older within
  half a minute of midnight UTC.
- **Two small changes to the news's own code**, needed for the sharing: the
  polite queue now counts who is using it and closes its connections when
  the last layer has left (before, the News layer going off closed them
  under the markets' feet); and the Brent reader lets two askers share one
  request. The news tests pass unchanged.

Limits that are not faults:

- **Ages are counted in UTC.** A figure for "yesterday" can say "2 days"
  for a user far east of Greenwich in his morning. The date beside it is
  always right.
- **A week with holidays makes figures older** (EIA and the Federal Reserve
  release late in such weeks). The figure is then dimmed as "old" after 10
  days; nothing else happens.
- **Frankfurter is one person's free service** with no promise of staying
  up. It is asked only when the European Central Bank cannot be reached;
  when both fail, the exchange rates are missing and the status says so.
- **The stand-by's figures can be a day ahead of or behind the bank's own
  file** for an hour or so around the daily release. Each carries its date.

Not verified:

- **The certificate trouble with the European Central Bank did not happen
  again** on this PC (it is "cured" since Windows fetched the certificate),
  so the stand-by was tested only against a stand-in server here, never
  against the real Frankfurter from the finished engine. The research asked
  the real Frankfurter three times and got the expected answer.
- **A weekly release arriving while Planeteer - MAATS runs** (the figure changing on
  the ribbon by itself) was tested with made-up pages only.
- **The pages in a holiday week and at the turn of the year**: the readers
  are tested for both with made-up pages in the real layout; the real pages
  were seen only as they were on 2 December 2026.
- **The Federal Reserve writes months in several ways** ("Nov.", "Sept.",
  "May"); the reader takes the first three letters. Only "Nov." was seen for
  real.
- **A second window, a reconnect and a long run (days)** with the real
  services.
- **The window's half** (the ribbon, the frame rate with it on, the credits
  panel) was not run by the engine builder. It is reported in the next
  section.

## Markets and the credits panel: the window side, and the two halves together (2 December 2026)

What was built in the window: the sixth switch "Markets" (key M), the
ribbon above the bottom strip with its ticker and the card of a figure, the
"Credits" button and the credits panel. The two halves were then put
together and every test command run: 957 engine tests, 103 unit tests of
the window, the type check, the build and 75 tests of the real page in
headless Edge against the engine's made-up figures, all passing. Nothing
had to be changed in either half to make them fit.

Frame time with 3,000 made-up ships and 1,500 planes at world zoom,
1366 x 768, headless Edge on this PC: median 6.9 ms with the ribbon off,
with it on and standing still, and with the ticker moving (99th percentile
7.3 to 7.6 ms in all of them). The ticker costs nothing that can be
measured.

Tried with the real services, once (2 December 2026):

- **In headless Edge, about six minutes, at 1920 x 1080, 1366 x 768 and
  1000 x 700.** Nothing was asked of anybody before a layer was on. With
  Markets on, all ten figures were on the ribbon after about 20 seconds,
  each with its value, its change and its date (the same figures as in the
  section above). Pointing at a figure showed its card and a click pinned
  it, at all three widths, the card wholly inside the window. With News on
  as well, the News panel said "Brent 91.80 USD a barrel, 24 Nov, up 0.60"
  and the ribbon "Brent 91.80 ... +0.60 ... 24 Nov": the same figure for
  the same day. With all six layers on over London the credits panel
  listed Map (2 lines), Ships (2), Planes (1), Cameras (26 sources; TfL,
  YouTube and Windy first under "In view now"), Weather (1), Photos (the
  tracked plane's photographer), News (4 and more as the press answered)
  and Markets (3); all 40 links were https and open in a new tab; the
  strip kept the map's credit, "Weather data by Open-Meteo.com" and
  "Webcams provided by Windy.com" in sight. Esc closed the panel and the
  tracked plane stayed tracked. The page's policy was not violated and the
  page reported no error.
- **Requests to the market services in the five minutes after Markets went
  on: seven.** Five to `www.eia.gov` (one of them the Brent page, asked
  once although News was on too), one to `www.ecb.europa.eu`, one to
  `www.federalreserve.gov`, none to Frankfurter. In the minute after
  Markets went off (every layer off): none to anybody.
- **In the real window, 48 seconds.** The ribbon and its card, the credits
  panel, ships (10,123), planes (223), cameras (462 and more over London),
  the weather readout (12.8 degrees C) and the news (18 items, with the
  same Brent line) all showed together; no policy violation and no page
  error were reported.
- No browser tab was opened in any of this: the engine's opener and the
  page's links were replaced by recorders, which noted the right
  addresses.

Decided (each can be changed):

- **The mouse wheel over the held ribbon pushes the figures along.** Half
  the round is out of sight at any moment; without this a user waits up to
  a minute for a figure.
- **The keyboard goes back to the button only when the credits panel was
  opened with the keyboard.** After a click, handing the focus back to the
  ribbon's "Sources" line kept the ticker waiting.
- **The unit is not repeated where the short name says it** ("USD/EUR
  0.9168", not "... EUR"); the card always gives it.
- **The "Test data" badge is shown whole or not at all**: above 1500 px
  always, from there down it gives way before a light loses a letter.
  (After the reviews the lights give up their figures and state words at
  every width before a name is cut; see the next section.)
- **The Cameras group has a second small heading**, "Other sources in
  use", after the sources whose cameras are in view.

Limits that are not faults:

- **With every layer on, the lights in the bottom strip were short of
  room at every width** (gone since stage R1, 22 December 2026: one Feeds
  button and its pop-up took the lights' place; see "The new look, stage
  R1" below) (the three credits that must stay in sight take
  640 to 710 px and never give way). Since the reviews they give up their
  figures first, then the state words, and at the narrowest a long name
  is replaced by what the source is for ("Ships", "Planes", "Weather");
  the tooltips and the credits panel have the names in full.
- **After the wheel has pushed the held ticker, the card of the figure now
  under the still pointer appears only when the mouse next moves.**
- **In a window about 430 px high** (lower than the real window allows) the
  lower switches of the left toolbar are cut off and a pinned card can lie
  over the toolbar. From 1000 x 560 everything fits.
- **With made-up data between about 1500 and 1620 px wide**, the lights'
  small figures are shortened by a few pixels to keep the "Test data" badge
  whole. Real data has no badge.

Not verified:

- **A screen reader, a touch screen, Windows display scaling other than
  100 %, and widths under 1000 px.**
- **Reduced motion in the real window** (the ribbon standing still and
  pushed by hand): tested in headless Edge only.
- **A credit link clicked in the real window.** The links are the same kind
  the strip has always had, which the native window hands to the PC's own
  browser; in this trial they were only read and recorded, so that no tab
  opened on the owner's PC.
- **The policy during the first second of the real window.** The trial
  began listening for violations once the page was up.
- **Two older tests misbehaved once each while the PC was busy** and passed
  in every run after: the camera test "a tracked ship lists the cameras
  near it" (a time-out) and a frame-rate test (20.7 ms). Both passed in the
  final run of everything. Frame-rate tests are sensitive to whatever else
  the PC is doing.

## Markets and the credits panel: after the two reviews, and the name (2 December 2026)

Two reviewers looked at the ribbon and the credits panel (one read the
code, the terms and the live figures and tried hostile answers against
stand-ins; the other used the page by hand at three widths). What they
found, and what was done:

- **Diesel's change was wrong.** EIA publishes diesel and jet fuel with
  three decimals; each day's price was rounded to two first, so the change
  could be overstated by half (-0.02 shown for EIA's -0.013). Fixed: the
  engine keeps the source's numbers unrounded until it makes the figure,
  and diesel and jet fuel are shown with three decimals, as EIA writes
  them. Brent has two at source and is unaffected.
- **A Brent page dated in the future was shown as today's figure.** Fixed
  in the Brent reader itself (`engine/news/sources/oil.py`): a day after
  today (UTC) is no day, for the News panel's oil line and the ribbon
  alike, so the two still cannot disagree.
- **Absurd numbers inside very wide limits reached the ribbon** ("Brent
  1.00, down 99.9 %"; "9e2" read as 900). Fixed: each figure has a band it
  can plausibly have and a largest step from one day to the next (the
  table is in ARCHITECTURE, "How the engine fetches"), and a cell counts
  only when it is plain digits with an optional point. A figure that fails
  goes missing and its source says why; Brent is checked by the same rules
  in its own reader.
- **One failing EIA page did not back off as promised**: every time the
  Brent page alone answered, the four other pages' count of failures was
  wiped and the light said "live". Fixed: a round that asked only the
  Brent page leaves the other pages' back-off and their word on what is
  wrong alone.
- **A redirect to a very long host name put tens of kilobytes of the
  server's text into the status line.** Fixed: the refused name is cut to
  60 characters (this was older than the ribbon: the news's queue).
- **Credit wording.** EIA's credit now carries the figure's date ("Source:
  U.S. Energy Information Administration (24 Nov 2026)"), as EIA's
  acknowledgment asks, and its credits-panel line starts with "Source:";
  the ribbon's short line says "ECB (recalculated)"; an https address
  inside a credit (Open Waters names AISHub's) is a link of its own in the
  panel. "Public domain" is no longer said of EIA's spot prices (see the
  open question below).
- **The Markets light said "live" for figures one to eight days old.** It
  says "answering" now; its tooltip still adds "None of these figures is
  live: each carries its date".
- **The lights in the bottom strip were cut short at every width** once
  the weather and Windy's cameras were on, even at 1920 px ("Ope... LIVE").
  Fixed: they give up their figures first, then the words "live" and
  "off", then every state word, and only at the narrowest a long name is
  replaced by what the source is for ("Ships", "Planes", "Weather").
- **A figure's card could come up by itself and freeze the ticker** after a
  click and Esc, when the list was built again (a wider window, new
  figures, midnight UTC). Fixed: a figure clicked with the mouse lets go
  of the focus, and a focus given back after a rebuild is not taken for
  the keyboard arriving. This also removes the focus box that rode along
  with the ticker.
- **With Windows animations switched off, six of the ten figures were out
  of sight with nothing to say so.** Fixed: while the ribbon stands still
  and holds more than fits, two small arrow buttons at its ends (and faded
  ends) show that there is more and bring it.
- **A pinned card could cover the credits that "Sources" opens.** Fixed:
  "Sources" puts the card away first.
- **In the credits panel, Weather, News and Markets sat below two dozen
  camera sources that are not on the map.** Fixed: more than three such
  sources are folded behind "Other sources in use (23)", opened with a
  click.
- **"= 0.00" for an unchanged figure** now reads "= unchanged"; the start
  hint on the empty map names Weather (W) and Markets (M) too.
- **The name.** See "The new name: Planeteer - MAATS" below.

Decided, each can be changed:

- **No "weekly" mark on the energy prices.** Every figure carries its date,
  slightly brighter as it ages, and the card says "8 days ago" in words.
- **The credits panel at 1000 px covers most of the map** while it is open
  (at 1366 the label of a tracked ship). It closes with Esc or a click
  outside, and the tracking is not disturbed.
- **The ship and plane credits are one click away from the map** (in the
  panel), as the owner chose; Open Waters' guidance allows the notice "with
  the map or in the caption or credits". Each ship's credit is still in its
  details panel.

Open, for the owner:

- **EIA's daily spot prices may be a data company's.** EIA's reuse page
  says its publications are public domain, but has a "Protected materials"
  clause for information others license to it, and EIA republishes these
  spot prices from LSEG (formerly Refinitiv, Thomson Reuters): its own
  notes page for them carries a switched-off LSEG source block and a
  Thomson Reuters logo. No third-party notice is visible on the pages
  today, so this is a question, not a proven limit. Showing one figure a
  day with EIA's credit and date is a small use; the way to settle it is
  to ask EIA (infoctr@eia.gov). The same question touches the News panel's
  Brent line, and the chart of each EIA figure's past (added later: up to
  five years of daily prices, shown with the same credit and date), which
  is the same kind of use over a longer time.
- **Frankfurter's version 1 address** (the stand-by for the ECB's rates)
  is marked "deprecated", though Frankfurter says it "remains available
  indefinitely". The stand-by should move to `/v2/providers/ecb/rates`
  some day; version 2 was not tried.

Not verified:

- **The self-appearing card at midnight UTC or when new figures arrive**:
  tested by making the window wider and by sending new figures; midnight
  itself was not waited for.
- **An engine test that measures timing failed twice and then passed
  every time** ("a view that drifts with a followed plane is not asked
  afresh each time", in `tests/engine/test_adsbfi.py`, untouched by this
  work): once in a full run while the window's tests ran at the same time,
  once alone. It counts requests made within 1.6 seconds and is sensitive
  to how busy the PC is.
- **The frame-rate figures of 2 December, afternoon, are not comparable
  with the morning's.** In every frame-rate test of the window (the
  ships and planes, the news circles, the ribbon) the median frame stayed
  at 10 ms, but about one frame in a hundred took 450 to 480 ms, with the
  ribbon off as much as on and with no news circles at all; in the morning
  the 99th percentile was 7 to 8 ms. Something on the PC (its power mode
  had just been changed) makes headless Edge stall now and then; it is
  not the ribbon. The news test that compares its two measurements failed
  once on this and passed when run again; the frame rate in the real
  window was not measured.
- **Two window tests were mended, not the code**: the test of the lights
  expected everything to fit at 2,560 px with staged names and figures
  that need about 2,600 px, and is now made at 3,200; and one test left
  the mouse where the next figure would slide under it, so that figure's
  card rightly came up (it now moves the mouse away first).

## The new name: Planitir - MAATS (2 December 2026)

Renamed again on 6 December 2026, to "Planeteer - MAATS": see "The rename
to Planeteer - MAATS (6 December 2026)" below. This entry is kept as it was.

- **Where the new name is:** the window's title bar, the page's title, the
  name in the top-left corner (PLANITIR, with a small, widely spaced MAATS
  under it, inside the left toolbar's width), the credits panel's title
  ("Planitir - MAATS credits"), every sentence the app writes in its own
  name (over the map, in the camera and news panels, in the credits it
  writes, in the made-up test data), the start message of
  `run.py --no-window`, `LICENSE`, the package description, and the
  headings and prose of README, PLAN, `docs/`, `tools/README.md` and the
  camera notes.
- **Decided: the technical names stay "MAATS".** The data folder
  `%LOCALAPPDATA%\MAATS` (so the keys and maps are not moved),
  `MAATS_HOME`, the name sent to the services (`MAATS/0.1`, including its
  "(desktop tracker)" part, which was left as it was checked live), the
  header `Digitraffic-User: MAATS/0.1`, the map tool's own name
  (`MAATS-get-pack/0.1`), the Python and npm package names, files,
  folders, element ids, CSS classes, settings keys, the Desktop folder and
  the GitHub address. Renaming the repository on GitHub is the owner's
  step; if it is renamed, `tools/get_pack.py` names
  `github.com/PastFumbler/MAATS` in its User-Agent and would want the new
  address.
- **Decided: comments in the code still say "MAATS".** Nobody using the
  app sees them; renaming them would touch some hundred lines for nothing
  a user sees.
- **Decided: in the documents the full name is used, even where it reads
  long** ("Planitir - MAATS's own list"). Code spans, file paths and quoted
  technical names were left as they were.
- **At 1000 px the strip is full.** With ships, planes and weather on, the
  top strip has no room to spare at 1000 px, as before the rename; the
  name gives up a little of its width there (it is narrower than the
  toolbar under it) and PLANITIR still fits. The counters stand exactly
  where they stood before the rename, at 1000, 1366 and 1920 px.
- **Checked:** a window test (in `tests/window/edge.test.mjs`) checks the
  page's title, the name in the corner, that it is not cut and that the
  counters did not move, at the three widths; an engine test checks the
  window's title and that the technical names stayed. The real window was
  opened once with made-up data: its title bar reads "Planitir - MAATS".
  Not checked: how the new name looks in the taskbar and Alt+Tab (the
  same title, so it should read the same).

## Search, alerts and sinking ships: the engine side (2 December 2026)

What the engine now does for the three new things the owner asked for
(the search box, flashing alerts for serious news, a separate ping for a
sinking ship). The window side is built separately, to the same contract
(`docs/ARCHITECTURE.md`, "Search", "Alerts", "Sinking ships").

- **Search speed, measured** (`tests/engine/test_search.py`, 15,000
  made-up ships and 2,000 made-up planes, on this PC): the index of all
  17,000 is made in about 145 to 170 ms (slowest seen 210 ms; the target
  was under 500 ms); 200 mixed searches took 1.2 to 1.7 ms in the middle,
  and 95 in 100 were under 4 to 5 ms (target: under 50 ms). While the
  whole engine test suite runs and the PC is busy, the same test measured
  about 350 ms for the index and 7 ms for 95 in 100 searches: still inside
  the targets, but like the adsb.fi timing test it could fail on a PC
  that is very busy at that moment. The slowest
  kind is a two-letter search that matches nearly everything (all 17,000
  made-up call signs start "QX"): about 40 ms. The very first search after
  the engine starts takes some 70 to 100 ms more, because the place list
  (for "12 km from Port of ...") is read then.
- **Only what transmits now can be found.** The engine has no register of
  ships or aircraft; it searches what it holds this moment. A ship that
  appeared a moment ago may be missing for up to 5 seconds (the index is
  made again at most that often). A ship's IMO number and call sign can
  only be found when its feed has sent them: Open Waters' wide view and
  Digitraffic send them now and then, so a ship seen only for a moment may
  be found by name and MMSI but not yet by IMO.
- **The plane lookup at adsb.fi, checked live today.** Four real requests
  through the engine's own adsb.fi line: one circle round Helsinki to find
  a plane in the air, then one lookup each by its callsign, its
  registration and its ICAO address. All three found that plane and put it
  on the map, 1.1 to 1.2 s each (adsb.fi's spacing). The contract writer's
  earlier try had found one oddity: a registration written WITHOUT a hyphen
  answered with a different aircraft that had no position. So the engine
  only takes an aircraft whose own callsign, registration or address is the
  one asked for and whose position is under a minute old; anything else in
  the answer is ignored.
- **Decided: how often adsb.fi is asked.** At most one lookup started in
  any 2 seconds (otherwise the answer says "busy" and asks nobody), each
  answer remembered for a minute, never more than 10 seconds of waiting,
  through the same queue as everything else adsb.fi is asked (1.2 s apart).
  A plane found this way stays on the map 2 minutes (longer while you
  follow it). A query is only sent when it is shaped like a registration,
  a callsign or a six-character address; a ship's name never is.
- **Known: a ship's call sign looks like a plane's.** "QX7TW" (a made-up
  ship call sign) is shaped like a callsign, and a six-digit number is
  shaped like an ICAO address. When no plane on the map matches, the window
  may then ask adsb.fi once (it waits 0.7 s after the last key). That is
  one harmless request, answered "none".
- **Decided: the made-up fleet still counts 3,000 ships and 1,500 planes.**
  The fixed test ships and planes (SILVER TESTWAVE and the others) are
  counted in, not added, so the README, the status line and the existing
  window tests stay right. The random ships' made-up IMO numbers now start
  with 1 (they started with 9, which is the range real ships use).
- **Alerts: nothing floods you at the start, and the price of that.** What
  a news source brings in its first answer after News is switched on never
  alerts. Each source keeps its own pace across off and on, so for a press
  feed asked just before you switched off, that first answer can come up to
  15 minutes after switching on; what it brings then does not alert either.
  A story more than 3 hours old when it arrives never alerts. The engine
  always sends the alerts; the "Alerts" switch (setting `news_alerts`,
  on unless you turn it off) is the window's.
- **Sinking ships: keyword rules, checked live today.** Four real press
  feeds were read once (95 headlines). Two were about a ship sinking, and
  both were tagged: a capsized tanker under tow, and a ro-ro ship presumed
  sunk after an attack. No other headline was tagged, and none of the 95
  with a sinking-like word in it was missed. Both were placed "in the list
  only": one names "a Spanish port" and the other "off Egypt", and neither
  is in the place list (a sea off Egypt is two seas, so it is left out on
  purpose). Nothing was saved. Some 25 made-up trap headlines ("sinking
  freight rates", "sinks deal", "capsized plans", "ship sinks 10 % in
  value", "unsinkable demand", "Houthis vow to see more ships sunk" ...)
  are in the tests and do not match. Keyword rules stay keyword rules: now
  and then a headline will be tagged wrongly.
- **Not verified: a sinking pinned at a real ship.** Pinning the news at
  the named ship's last known position was tested only with made-up ships.
  Real headlines often write every word with a capital ("Tanker Northern
  Star Sinks Off ..."), and then the engine does not guess a ship's name
  from them (it cannot tell "Sinks Off" from a name); a name in quotes or
  after "MV" or "MT" is still found. So expect "place named in the
  headline" or "list only" more often than "last known position".
- **Known: an attack that sinks a ship is tagged "accident" too.** The older
  accident words include "sunk", so "Tanker sunk in missile attack" carries
  Sinking, Conflict and security, and Accident.
- **Tests changed because the contract changed:** the made-up news grew
  from 12 to 17 items (the tag counts and the list in
  `tests/engine/test_news_api.py`), the tags from 11 to 12 (`sinking`
  first), the news message gained `alerts` and `sinkings`, the item gained
  five fields, and the settings gained `news_alerts`. The window's own
  tests that count the made-up news (`tests/window/news.test.mjs`) need the
  same change on the window side.
- **Engine tests:** new `tests/engine/test_search.py`,
  `test_search_api.py` (including a stand-in for adsb.fi on 127.0.0.1),
  `test_sinking.py` and `test_alerts_api.py`.

## Search, alerts and sinking ships: the window side (2 December 2026)

What the window now shows for the same three things. Everything below was
tried in the real page (headless Edge) against the real engine with the
made-up fleet and the made-up news; nothing here was tried with the real
feeds from the window.

- **The search box.** "/" or Ctrl+F (or a click on the magnifier after the
  Planes counter) opens a box over the top strip; results appear a quarter
  of a second after you stop typing (two letters or digits at least), and
  Up, Down, Enter and Esc work as expected. Each result says ship or plane
  (in its map colour), its name, its numbers (IMO, MMSI, call sign, flag; or
  registration, address, type, operator, the one that matched in amber),
  where it is ("15 km from Port of Helsinki", or the position) and how old
  its position is. Choosing one flies the map there (in to at least zoom 10
  for a ship, 8 for a plane) and tracks it exactly as a click on the map
  does. A plane found at adsb.fi says "found at adsb.fi"; adsb.fi is asked
  once per text, 0.7 s after the last key, and never for a ship's name.
  Measured with the made-up fleet (3,000 ships, 1,500 planes): a search
  answers in about 5 ms; the page shows it a quarter of a second after the
  last key.
- **Decided: the counters never move.** At 1500 px wide and less the strip
  is nearly full, so the closed search is the magnifier alone (the word is
  in its tooltip) and the little room it takes is given back, exactly, by
  tightening spacing that was always there (after the counters' small
  words, and in the clock). Checked at 1366 and 1000 px with Ships, Planes
  and Weather on: the counters stand to the pixel where they stood before.
  Wider than 1500 px the button also says "Search". Open, the box covers
  the weather and part of the strip until it is closed; that is meant.
- **Decided: when more match than are listed** (the engine lists the best
  20), the line under the box says "More match than are listed: type more
  of it to narrow the list". Example: "northern" matches many made-up
  ships before NORTHERN TESTER.
- **Fixed when the halves were put together (was: just after Ships or
  Planes is switched on, the search could find nothing for up to 5
  seconds).** The engine now makes its index again at once when a layer
  is switched, and otherwise as often as its cost allows (see "Search,
  alerts and sinking ships: the two halves together" below).
- **The alert banner.** A new orange or red item, or any sinking, that
  arrives while News is on shows one banner at the top of the map: it
  flashes its colour three times, slowly (about three seconds in all), then
  stays dark with a coloured edge. Several at once become "2 new alerts",
  which opens into a short list. A click opens the item in the News tab and
  takes the map there (in to at least zoom 5) unless something is being
  tracked. Nothing that is already there when News goes on, or when the
  page is reloaded, ever flashes. It never takes the keyboard, the tab, the
  map, the tracking or the camera. The News tab, or the small News button at
  the edge of the map, shows how many alerts came that were not yet seen
  there, until the News tab is opened. "Alerts" in the News panel switches
  the banner off (the count on the tab stays). With "less motion" set in
  Windows it does not flash: its edge is thicker for those three seconds.
- **Not watched in the real page:** an orange banner going by itself after
  2 minutes (the rule is tested on its own, with a made-up clock).
- **The sinking marker.** A white ship heeled over on a magenta disc, with
  a magenta ring that grows and fades once every 4 seconds (the news
  circles take 2.4 s and are yellow, orange or red). It is drawn above the
  circles and under ships, planes and cameras. The "Sinking" chip is the
  first after "All"; sinkings head "Most serious on the map" (at most
  three). The item says how its place was found, and an item placed at a
  ship has a "Track SHIPNAME" button. Cost measured: with six sinking
  markers and the circles on screen, a frame took 10 ms in the middle
  (60 frames a second).
- **Tests.** New: `tests/window/search.test.mjs` (9),
  `tests/window/alerts.test.mjs` (13), and the window's own reckoning in
  `src/searchlogic.test.ts` and `src/alertlogic.test.ts` plus sinking tests
  in `src/newslogic.test.ts` (126 unit tests now, from 105).
  `tests/window/news.test.mjs` now expects the 17 made-up items (it counted
  12). Screenshots: `tests/artifacts/search/` and `tests/artifacts/alerts/`.
- **Not verified:** the box and the banner on the owner's own screen and
  scaling; a real sinking headline shown in the window; a real plane looked
  up at adsb.fi from the box (the engine side tried the lookups live).

## Search, alerts and sinking ships: the two halves together (2 December 2026)

The window side and the engine side were put together and tried with the
real feeds. Two things were changed, both written into
`docs/ARCHITECTURE.md` as "BUILT SO":

- **The search index is made again sooner.** It used to be made at most
  every 5 seconds, so right after switching Ships or Planes on the box
  said "Nothing transmitting now matches" for a few seconds although the
  ship was on the map. Now it is made again at once when a layer is
  switched, and otherwise as often as its cost allows: 20 times what the
  last making took, between half a second and 5 seconds (about 3 s with
  15,000 ships, under 1 s with the made-up fleet). Measured in the window
  test: a ship found 0.8 s after Ships came back on, typing included.
- **A red or sinking alert now really stays until you close it.** The
  engine lists an alert for 10 minutes only, and the window used to drop
  the banner when the engine did: a red banner left alone for 10 minutes
  vanished without being seen. Now a red or sinking alert stays on the
  banner until dismissed, and every alert stays counted on the News tab
  until the News tab is opened. An orange banner still goes after 2
  minutes. A window test (`alerts.test.mjs`, k2) checks it.
- **Every test passes after the change**: engine 1,100 (one new), window
  unit tests 126, window page tests 104 (one new).

**Tried with the real feeds, headless Edge at 1920 x 1080 and 1366 x 768
(about 3.5 minutes, a scratch data folder with the small test map):**

- **Ships**, among 14,000 to 29,000 held: 6 ships picked across the
  world, each searched by name, MMSI and call sign, and one also by IMO
  (only 1 of the 6 had sent its IMO number yet): 19 searches, the ship
  first in every list, answers in 3 to 7 ms. Chosen through the box: by
  name, call sign, MMSI and part of a name, at both sizes. Each time the
  map flew there (zoom 10), the ship was tracked and its details opened;
  the list showed 0.3 to 0.8 s after the last key.
- **Planes**, 4 held near London, each by callsign, registration and ICAO
  address: 12 searches, the plane first every time, 2 to 7 ms. One chosen
  by registration: flown to (zoom 8), tracked, details open. Then the map
  was moved to Singapore and, once the London planes had left the
  engine's picture, two were found again at adsb.fi from the box (one by
  callsign, one by a registration with a hyphen): "found at adsb.fi",
  listed 1.8 to 2.3 s after the last key (0.7 s of waiting for the typing
  to stop, then adsb.fi's own spacing), flown to and tracked over the
  Atlantic. A third, a military plane, was still held (the world-wide
  military list keeps those), so no lookup was needed.
- **Nothing matches**: "Nothing transmitting now matches "...". Only ships
  and planes sending their position now can be found."
- **Requests in those 3.5 minutes**, by host: Open Waters 132, adsb.fi 92
  (73 circles, 10 emergency lists, 5 military lists, and only 4 single
  lookups: the followed plane once, and 3 from the box, of which one was a
  ship's call sign shaped like a flight's and answered "none", as
  expected), Digitraffic 3, adsbdb 3 (routes of the planes tracked),
  Planespotters 4 and Wikimedia Commons 1 (photos), and one or two
  requests to each news and price source. The smallest gap measured
  between two adsb.fi requests was 1.19 s (measured a moment after the
  engine's own 1.2 s queue lets each go; adsb.fi asks for 1 a second).
  Every request carried the plain app name; nothing personal.
- **Sinking items in the real news**: 3 of 241 items. One was placed at
  "the place named in the headline" (a sea), two in the list only (one
  names "a Spanish port", one "off Egypt"). None named a ship in a form
  the rules accept, so pinning at a real ship's position is still not
  seen live. One magenta marker was on the map, in its own place in "Most
  serious on the map".
- **Alerts**: no new serious item arrived in those minutes, so the banner
  was tried with the made-up news (`--source fake` and its test route) at
  1920 x 1080, 1366 x 768 and with reduced motion: one orange alert
  flashes then goes quiet; three at once become "3 new alerts" and open
  into a list (sinking colour wins); the News tab and the edge button show
  the count; a click opens the item in the News tab while the tracked ship
  stays tracked; reduced motion gives a steady, thicker edge and still
  sinking rings. Nothing ever took the keyboard.

**The real window, once (about 40 seconds, real feeds, the owner's own
data folder, put back exactly as it was afterwards):** no page policy
violation, no page error, nothing tried to open a tab. Ships (12,000),
planes, cameras (61 in view), weather, news (16 items after 38 s) and
markets (5 figures after 38 s) all came. A real ship was found by name in
the box, chosen, flown to and tracked. The banner was shown with two
made-up alerts handed to the page (STAGED: no real one can be made to
arrive), and flashed in the real window.

- **Known, small: the banner can cover the map's top-left notes.** With
  many layers on, the map shows short notes at its top left ("Open Waters
  AIS: a sample of the ships ..."). In the real window (1586 px wide at
  125 %) the banner, centred over the map, covers the right end of those
  notes while it is on show.
- **Not verified**: a real serious item arriving and flashing (none came);
  a real sinking pinned at a real ship; an orange banner leaving by itself
  after 2 minutes in a real page (tested with a made-up clock only); how it
  looks on the owner's own screen beyond this one opening.

## Search, alerts and sinking ships: after the two reviews (2 December 2026)

Two reviews (one reading the code, one using the app as the owner would)
found the things below. Each was checked, then fixed with a test, or is
left for the owner with the reason. `docs/ARCHITECTURE.md` marks each
change "REVIEWED".

**Fixed:**

- **"IMO 1111117" found nothing.** Only the bare digits worked, although
  the result rows write the number with its word. Now "IMO 1111117",
  "imo:1111117" and "MMSI 200000001" find the ship (ships only), and are
  never sent to adsb.fi.
- **An IMO with a wrong check digit** (a placeholder such as 9999999) was
  shown and matched first. Now it is shown as no IMO and found by nothing.
- **A callsign could be looked up at adsb.fi only once per session.** If
  adsb.fi did not answer, or said "no such plane" before take-off, or the
  plane found had left the view since, typing it again said "Nothing
  transmitting now matches" until the app was restarted. Now the window
  forgets a lookup after a minute (as the engine does), and forgets a
  failed one at once. It still asks only when you type or open the box:
  never in a loop.
- **Part of a callsign asked adsb.fi needlessly**, and put "adsb.fi knows
  no plane transmitting as EXS44 now" right above the plane you wanted
  (EXS44UW); six digits of an MMSI were sent as an aircraft address; a
  ship's call sign was sent as a flight's. Now adsb.fi is not asked when a
  plane on the map starts with what you typed, a ship has that call sign,
  or a ship's number starts with the digits.
- **"Nothing transmitting now matches" for about a second** before a plane
  was looked up. Now the line says "Looking up ... at adsb.fi" at once.
- **Making the search list paused the whole engine** for 0.1 to 0.3 s (feeds
  and map updates) with 15,000 to 30,000 ships. Now it is made 2,000 ships
  at a time with the rest of the engine let in between.
- **The same story flashed twice** when a slower publisher's earlier
  telling arrived later: it took the story's place under a new id. Now it
  keeps the story's id, so the window sees the same alert.
- **NGA notices about old, standing wrecks** ("DANGEROUS WRECK, VESSEL SUNK
  IN ...") became sinking banners and magenta markers. Now a sentence of an
  official notice that speaks of a wreck, "depth over" or "marked by" is not
  a sinking. The price: a real sinking reported in the same sentence as the
  word "wreck" is missed.
- **A sinking could be pinned to the wrong ship.** The engine holds only
  some of the world's ships, so "ferry Star sinks" was pinned to an
  unrelated tanker STAR on another ocean, and "BREAKING NEWS:" was read as a
  ship's name. Now a one-word name is used only when the headline also
  names a place and the ship is within 500 km of it; a longer name is not
  used when the ship is more than 1,000 km from the place named; a run of
  capitals at the start of a headline that ends with ":" is a label.
- **Sinking word rules: false alarms and misses.** On the reviewers'
  made-up headlines 8 of 33 traps were tagged ("Ferry operator sinks into
  the red", "Crew morale sinking", "'Titanic' musical sinks at the box
  office", "Abandoned ship becomes a tourist attraction" ...) and 4 of 33
  sinkings were missed ("Migrant boat overturns", "lost with all hands",
  "partially submerged", "ran aground and is breaking up", which the owner
  named). Now all 35 sinkings are found and none of 42 traps is tagged;
  the set stays in `tests/engine/test_sinking.py` and its result is printed
  on every run. These are still word rules: new headlines will find new
  mistakes.
- **In the list of several alerts, a red one could sit below an orange
  one.** Now sinkings and red alerts come first, then newest first.
- **After choosing a result, the Search button's tooltip opened and stayed
  over the alert banner.** Now the keyboard goes to the page after a
  choice, not back to the button. (Esc and the cross still give it back.)

**Left as they are, with the reason:**

- **For the owner to decide: with "Alerts" switched off, sinking banners
  are off too.** The request said "Sinking alerts always raise a banner";
  the build reads the switch as final. The News tab still counts them and
  the magenta marker is still on the map. The "Alerts" chip sits among the
  News panel's filter chips and could be taken for a filter. Say if sinking
  banners should show even with alerts off, or if the chip should read
  "Flash alerts: on/off".
- **One event can give two alerts**: an official notice and a press story
  about the same sinking are separate items (only press stories are merged
  with each other).
- **Switching News off clears even red banners** not yet dismissed. Kept:
  switching the layer off means "no news now".
- **A two-word ship name in a headline with no place** ("Ship carrying STAR
  BULK cargo sinks") can still be pinned to a held ship of that name, which
  may be another ship. Without a place there is nothing to check it against.
- **Under 1,500 px wide the Search button is the magnifier alone.** Kept as
  designed: it has an outline, a click area of about 26 px, a tooltip and
  the "/" shortcut, and the strip has no room for the word at 1366 px
  without moving the counters.
- **At 1000 x 750 the markets ribbon was seen covering the foot of the
  credits panel** by the reviewer. This layout is older than this work, which
  did not change it. In the run below the panel ended exactly where the
  ribbon began (both at 695 px), so it was not seen again and nothing was
  changed.

**Tried after the fixes** (every test command: engine 1,125 passed, window
unit tests 129, window page tests 104, typecheck and build clean):

- **Live, headless Edge, about 75 seconds, scratch data folder:** 18,900
  ships and 860 planes held. A real ship that had sent its IMO number was
  found first by "IMO 9…", "imo:9…" and "MMSI 2…". The first five letters of
  a plane's callsign listed that plane and sent nothing to adsb.fi. The
  first six digits of an MMSI listed the ships and sent nothing to adsb.fi.
  After choosing with Enter the keyboard was on the page and no tooltip was
  open. Staged alerts (made up, handed to the page) were listed with the
  red one first, although it was the oldest; the tracked ship stayed
  tracked. adsb.fi got 22 requests, at least 1.20 s apart, all with the
  plain app name.
- **Not verified live: a plane found at adsb.fi after the fixes.** The one
  try (a callsign that had left the view) answered "adsb.fi did not answer.
  Type it again in a moment to ask again": adsb.fi had stopped answering a
  few seconds before, so the engine did not queue a lookup behind a long
  pause (as designed). It was not tried again, to stay polite. The window
  tests check the whole path with a stand-in for adsb.fi, and the earlier
  live run found two planes this way.
- **The real window, once, about 14 seconds, made-up data, a scratch data
  folder (not yours):** "IMO 1111117" found the made-up SILVER TESTWAVE;
  Enter flew to it and tracked it, with no tooltip left open; a staged red
  alert, sinking and warning were listed red first, then the sinking; no
  page policy violation; nothing tried to open a tab. The two "Failed to
  fetch" lines it logged come from the test reloading the page while it was
  starting; the earlier real-window check logged the same two.

## Market charts: the engine side (2 December 2026)

What was built: the past of each market figure for its chart, in
`engine/markets/history.py` with a reader for each service (the whole EIA
page in `engine/news/sources/oil.py`, the ECB's history ZIP in `fx.py`, the
Federal Reserve's data download in `fed.py`), the route `GET
/api/markets/history/<id>?range=1m|3m|1y|5y`, made-up histories for
`--source fake` with a test route that makes them slow or failing, and an
answer that says "no history" for `--source none`. Tests:
`tests/engine/test_markets_history.py` and
`tests/engine/test_markets_history_api.py` (no network; stand-ins on this
PC and made-up prices only).

Tried with the real services, once, in a scratch data folder (not yours),
9 requests in all: each of the five EIA pages, the ECB's ZIP and the Fed's
download gave all four ranges in full, about 1,250 days for five years; the
ECB's ZIP and Brent's page each answered "not modified" when asked again,
so the daily re-check costs a few hundred bytes for those. The seven files
came to about 300 kB.

Decisions, and their reasons:

- **Five years and a month are kept, not five years and two weeks** (the
  plan said 1,841 days; it is 1,861). The dollar index is often 10 or more
  days behind, and with two weeks to spare its 5-year chart could have
  begun on a weekend just after the oldest day kept and been marked
  "partial" for nothing.
- **When a fetch takes longer than 45 seconds**, the chart is answered with
  the copy kept from before (marked as older, with a plain note) when there
  is one; "still being fetched, try again in a moment" only when there is
  none. The fetch goes on, and what it brings is kept.
- **The dollar index without the Fed's download.** If the download fails
  and none was ever kept, the chart shows the days Planeteer - MAATS has
  seen itself on the ribbon, and says so. Once a download is kept, a later
  failure shows that kept copy instead (marked as older), which is fuller.
- **The ECB's history file is read only as far as its first 4 MB.** The
  newest days come first, so five years lie in its first 600 kB; the file
  (1.9 MB today) can grow for many years without the chart breaking.
- **One bad point costs that point; many cost the whole answer.** If more
  than 5 % of an answer's points are not believable (not a plain number,
  outside what the figure can be, a day that is no day or lies in the
  future, a jump no day's trading makes), the whole answer is refused and
  the copy kept before stays. In the real files of 2 December, no point of
  Brent, the four exchange rates or the dollar index was refused.

Limits, and what was not verified:

- **The Federal Reserve's download cannot be asked "only if changed"**: it
  sends a new date every time and no tag. It is fetched whole (203 kB), at
  most once a day, and only when the dollar index's chart is opened.
- **Its address is the one the Fed's own download page builds** (a package
  of three dollar indexes, of which the broad one is read). If the Fed
  changes it, the chart falls back to the days seen, as above, and says so.
- **The stand-by for the ECB (Frankfurter) was not asked live for the
  history this time**; the shape of its five-year answer was recorded the
  same day and is what the tests use.
- **Not verified: a whole week's turn live.** The handing over of EIA's
  weekly page from the ribbon to the chart (so that the release reaches the
  chart without a second download) is tested with stand-ins only; it will
  first happen for real on EIA's next Wednesday release.
- **EIA's "Protected materials" question** covers the charts too (see "To
  decide or do before the first push").

## Market charts: the window side (2 December 2026)

What was built: the **Chart** button beside the source line of a figure's
card (every figure: the oil and fuel prices, the four exchange rates and the
dollar index), and the chart it opens: a panel in the middle of the map
with the figure's name and unit, the buttons 1M, 3M, 1Y and 5Y, the line
with light gridlines and a few dates, a crosshair that shows the day and
value under the pointer (or under the arrow keys), and under it the last
value, the change over the range (green up, red down, with an arrow and a
sign, as on the ribbon), and the highest and lowest. The same source and
date as the card stand at its foot. Files: `window/src/ui/marketchart.ts`,
`window/src/chartlogic.ts` and its test, small additions to `ribbon.ts`,
`api.ts`, `protocol.ts`, `bus.ts`, `shortcuts.ts`, `index.html` and
`styles.css`; tests in `tests/window/charts.test.mjs` (13 tests, part of
`npm run test:window`) and 21 unit tests in `chartlogic.test.ts`.

What it does, as checked by the tests against the engine with made-up
figures (the engine's own history answers, nothing staged):

- The chart asks the engine once, for five years, the first time it is
  opened for a figure; switching ranges, closing and reopening ask nothing
  more. Switching Markets off forgets it; a figure with a new day (or a new
  value the same day) asks once more, and so does reopening a chart that
  showed an older copy (see "Market charts: after review").
- The chart ends exactly on the ribbon's figure and day.
- A range the source cannot fill is greyed out and says why when pointed at
  ("No figures before 17 Oct 2026"), or is shown in part with "Figures from
  ... only." under the line. 1Y is shown first; a range you choose is kept
  for the next chart until the window closes.
- While the engine fetches, the chart says "Fetching the history of WTI";
  when it fails, it shows the engine's own sentence and "Try again".
- Esc closes the chart and puts the keyboard back on the Chart button; a
  second Esc puts the card away. The cross, a second press of the button,
  and a click outside the chart and the card close it too. Nothing of it
  moves the map, tracks anything or opens a tab.
- Nothing is cut at 1920 by 1080, 1366 by 768 and 1000 by 560; at narrow
  widths the summary goes to two columns. With 4,500 made-up ships and
  planes on the map, the frame time was the same with the chart open (5Y),
  and with the pointer sweeping over it, as with it closed (10 ms median).
- Markup in a name or credit stays plain words, a link that is not https is
  no link, and points that are not a real day with a number are left out.

Decisions, and their reasons:

- **A panel in the middle of the map, not a bigger card.** It is large
  enough for five years of daily prices to read, and the card stays where
  it is under it.
- **The panel stands above the card**, as planned. It covers the top of the
  pinned card (its name and value) at every size, and in a short window
  its Chart button too: seen at 600 and 560 pixels high, not at 700 or 768.
  Esc, the cross or a click outside closes it.
- **A new alert banner rises above the chart** while the chart is open, so
  that a warning or a sinking is never hidden behind it.
- **The dates along the bottom follow how long the line really is**: a
  range shown in part (made-up jet fuel has 39 days) gets weekly dates, not
  two lone ones.

Limits, and what was not verified:

- **Tried with the real services afterwards**: see "Market charts: put
  together and tried live" below.
- **Not tried with a screen reader.** The plot is a slider with the day and
  value in words, and every part has a name, but no screen reader was run.
- **The docked panel beside the chart** (the News tab open at the same
  time) was checked at 1366 by 768 only: the chart centres over the
  narrower map and stays off the panel. Other sizes with it docked were not
  checked.

## Market charts: put together and tried live (2 December 2026)

The window's chart tests now run against the engine's own history answers
only (the stand-in series they carried while both sides were built at the
same time is gone); only answers the engine never gives are still made up
in the tests. Every test command passes: 1,179 engine tests, 150 window
unit tests, the build, and 117 window tests.

Then tried for real, in a scratch data folder (not yours), with only the
Markets layer on, at 1920 by 1080, 1366 by 768 and 1000 by 700:

- **Every figure has its Chart button and its chart**, and every range of
  every figure was full: five years reach back to late November 2021. The
  pointer and the keys read any day; Esc closes and gives the keyboard back
  to the button. Nothing was cut at any of the three sizes.
- **The chart ends on the card's figure, word for word**, for all ten, with
  the same source line and link.
- **Opening a chart the first time** took 0.35 to 2.9 seconds (one download
  each, spaced 2 seconds apart to be polite); after the change below, on a
  day the ribbon has run, 0.04 to 0.14 seconds. Opening it again: under a
  tenth of a second, and nothing is downloaded, even after reloading the
  window or restarting the engine the same day.
- **Downloads, first time:** the ribbon's usual 7, then 7 for the charts
  (the ECB's history file is 644 kB, the Fed's 203 kB; each EIA page about
  11 kB on the wire). After the change below, the five oil and fuel charts
  cost nothing extra. What is kept on this PC came to 301 kB.
- **The real application window** (with made-up data) opened once: ships,
  planes, cameras, weather, news, search, the markets ribbon and the
  credits panel all worked, the chart opened and drew, and nothing broke
  the page's security rules or tried to open a tab.

Two things found and fixed while putting the two halves together:

- **The euro's chart said 0.9212 where the card said 0.9211.** The engine
  sent the day's rate with two more decimals than shown (0.92115), and the
  window rounded that a second time. The engine now sends the card's own
  figure for the card's two days.
- **The first chart of each oil or fuel price downloaded the same EIA page
  the ribbon had downloaded seconds before.** The engine now keeps that page
  in memory (not on disk) until the first chart of the day reads it, so no
  second download is needed. (The exchange rates and the dollar index come
  from other files than the ribbon's and still need their one download.)

Still not verified, or still open:

- **EIA's "Protected materials" question** still covers the charts: showing
  a chart of EIA's prices is the same kind of use as showing the figure.
  Nothing was decided (see "To decide or do before the first push").
- **The stand-by for the ECB (Frankfurter)** was not tried live for the
  history; the ECB answered.
- **EIA's weekly release reaching the chart** (the ribbon handing a new page
  to a chart already kept) is tested with stand-ins only; it first happens
  for real at EIA's next Wednesday release.
- **No screen reader** was tried.
- **The chart covers part of the pinned card**: its name and value at every
  size, and its Chart button too when the window is short (seen at 600 and
  560 pixels high; not at 700 or 768). Unchanged: Esc, the cross and a
  click outside close it. (Corrected after review: this used to say "at
  1000 by 560" only.)

## Market charts: after review (2 December 2026)

Two reviews of the charts found these; each is now fixed and has a test.

- **A chart could keep showing an older copy for days.** When the engine
  answered with the copy kept on this PC (the service was busy or could not
  be reached), or with only the dollar index's own days, the window kept
  that answer until the figure's day changed, which for the dollar index is
  about once a week, and opening the chart again asked nothing. Now such an
  answer is shown at once when the chart opens again, and the engine is
  asked again behind it; the newer answer replaces it in place. A full
  answer is still never asked again the same day. The window also asks
  again when a figure is revised the same day (its value changes, not only
  its day).
- **One wrong price could throw away a whole history.** The check against
  sudden jumps compared each day with the last day it had kept, so one wrong
  value on the oldest day, or a spike followed by a fall, made every later
  day look wrong and the whole history was refused. Now each day is compared
  with its own neighbours: one wrong day costs that day only, and a move
  that lasts two days or more is kept.
- **One bad exchange rate cost all four.** The euro, pound, yen and yuan
  come in one ECB file and were judged together. Now each is judged on its
  own: the good ones are taken, and the bad one shows its older copy with a
  note saying the ECB answered but that rate did not look right (or, with no
  older copy, says so and when it asks again). A note no longer says the ECB
  "could not be reached" when it did answer but sent something unusable.
- **The dollar index's own days were kept only when its chart was opened.**
  For the case where the Federal Reserve's download stops working, the app
  keeps the dollar index figures it sees itself. Now every new figure the
  ribbon brings is written down as it comes (no download, nothing asked),
  from the first time the dollar-index chart is opened on this PC.
- **The page could freeze** when drawing the dates under a chart two to
  three years long in a very narrow window (a loop that never ended). It
  cannot happen with today's real data, but could with a partial history;
  fixed.
- **A keyboard search left the chart over the ship it found.** Choosing a
  search result (by keyboard or mouse) now closes the chart.
- **"since 24 Nov 2025"** under Change no longer breaks in the middle of the
  date.
- **The price scale often started well below the lowest price** (Brent
  from 59.93 drawn from 40). Gridlines at a step of 2, 20, 0.02 and so on
  may now sit half a step over (50, 70, 90 ...) when that leaves less empty
  room.
- **Some test screenshots looked see-through**: they were taken during the
  panel's short fade. The tests now wait for it to end. The app itself was
  never see-through.

Left as it is, on purpose:

- **Clicking another figure on the ribbon closes the chart** (and pins that
  figure's card) rather than switching the chart to it. Press Chart on the
  new card to see its chart. Switching instead would be a small change if
  you prefer it.
- **Which rates were refused is remembered only while the engine runs.**
  After a restart the same day, a refused rate's older copy is shown
  without the note until the next day's download.

## Ship destinations: the two halves together (2 December 2026)

The engine reads a ship's destination text into a place, and the window
shows it in the Destination row and flies to it on a click. The window's
tests now use only the engine's own made-up destinations and made-up place
list (the stand-in answers they carried while both sides were built at
the same time are gone; a few answers the made-up list cannot give are
still changed on purpose inside the test). Every test command passes:
1,283 engine tests, 179 window unit tests, the type check, the build, and
133 window tests.

**The place lists in your data folder.** `tools\get_places.py` was run once
into `%LOCALAPPDATA%\MAATS\places\`, as you approved: 312 seconds in all,
15 requests (8 files, then 7 Wikidata questions, one at a time, none
repeated). Downloaded: 33.6 MB of files plus 2.0 MB from Wikidata, kept in
`places\raw\`; built in 18 seconds into `places.sqlite`, 65.7 MB (172,233
towns, 21,388 port codes, 1,617 ports, 237 countries, 295 seas, 49,346
airports). **Three of Wikidata's six parts did not arrive** (A to C and T
to Z answered "504", M to S "502": the service ran out of time), so about
half the port codes are missing. **Completed the same evening:** two more
runs (22:10 and 22:12, asking Wikidata only for the missing parts; the
second because T to Z timed out once more) brought the list to 45,869
port codes and 2,027 ports, 71.2 MB, and the last run said plain
"SUCCESS". That rebuild also stored Algeciras under Spain.

**Tried live**, in a scratch data folder with a copy of that file (never
your folder), headless Edge at 1920 by 1080 and 1366 by 768, only the Ships
layer on, five busy areas (Rotterdam, the Gulf of Finland, the Strait of
Dover, Singapore, Houston):

- **6,537 ships with a destination text**: 10.5% read "sure", 47.4%
  "probably" (15.1% only a country), 42.1% left as typed, 42.8% clickable.
  The engine builder's trial with the complete list had 18.3% sure, 55.8%
  clickable and 3.1% a country only. Read again with a complete list, the
  same texts' codes alone give a town 1,046 times instead of 220: most of
  the gap is the three missing Wikidata parts.
- **18 ships opened and read by eye**, for example "GBGLW - Glasgow, United
  Kingdom", "DZSKI - Skikda, Algeria", "DESTA - Hansestadt Stade, Germany"
  (typed "DE STA"), "GBHUL - Kingston upon Hull" with "from probably BEZEE -
  Belgium", "probably Breskens, Netherlands" from "probably Vlissingen"
  (a ferry between the two), "probably Rotterdam, Netherlands" for
  "ROTTERDAM YANGTZEKAN", "probably Port Said, Egypt (EGPSD)", "probably
  NLIJM - Netherlands / not in the place lists" (IJmuiden: a missing part),
  and "WORKSITE" and "FOR ORDERS" left as typed. Every country was right,
  and every town but one ("GBLGP", below); "probably" was shown wherever
  only a name matched. Of 30 more picked at random and the 12 farthest,
  none was clearly wrong but "GBTIL" (below).
- **The click** worked every time it was tried (7 clicks, 23 km to 3,283
  km): following stopped with the ship still selected and its panel open,
  both ship and place were in view, the white ring pinged, the dashed line
  and its words ("696 km in a straight line / not the sea route / about 1
  day 16 h at 9.4 kn (rough, straight line)") showed, and Esc and "Back to
  the ship" both flew back to the earlier zoom and followed the ship again.
  The pictures are in `tests\artifacts\destinations\live-*.png`.
- **Requests:** the page asked only the engine and, for the photos of the
  ships opened, thumb.wikimedia.org (10). The engine asked Open Waters
  (197: the feed itself and the details of the ships opened), Digitraffic
  (4), and for photos Wikimedia Commons (5) and Wikidata (4). Reading the
  destinations asked nothing. No policy violation, no page error.

Found and fixed while joining:

- **"N/A" was shown as going to "A", from "N".** The text was cut at its
  "/". Pieces of fewer than two letters are now dropped, so "N/A" stays as
  typed. A test covers it.

Still not right, or not verified:

- **"not in the place lists"** was what a country-only reading said even
  when the code was missing only because its Wikidata part did not arrive.
  FIXED in the fixer's round (below): it now says "town not known yet: part
  of the place lists did not download". Running the tool again fixes those
  codes.
- **The town that names a port code can be a big neighbour.** "GBTIL"
  (Tilbury) and "GBLGP" (London Gateway) read "Southend-on-Sea", because a
  city of 100,000 people or more within 30 km names a coded place whose
  own town is five times smaller. MOSTLY FIXED in the fixer's round: a town
  whose name stands in the port's own name now wins (Tilbury, Felixstowe,
  Sheerness, Larne...). "GBLGP" (London Gateway) still reads
  "Southend-on-Sea", and "EEMUG" (Muuga Harbour) "Tallinn": their names
  hold no town of the list. The point on the map is the port's own, and
  the code is always shown beside the name.
- **A long trip is still "probably" when only a name was typed**: "PORT
  SAID" for a container ship off Belgium, "CHARLESTON" for one in
  Singapore. That is the rule (a name alone is never "sure").
- **The real application window** was opened once with made-up data, not
  with the real lists; the real lists were tried in headless Edge only.
- **No screen reader** was tried.

## Ship destinations: the fixer's round (2 December 2026)

Two reviews of the destination work found eleven problems. Each was checked
on a scratch copy of your place file (your own folder was only read, never
written) and fixed, with tests that use made-up names and codes only.

**Fixed:**

- **Crew phrases were shown as port codes, "sure".** "TO SEA" read "TOSEA -
  Tonga", "NO ETA" "Norway", "AT ANC" "Austria", with or without the lists.
  Now a spaced code that the code list does not hold is left as typed when
  its last three letters are a crew word (SEA, ETA, TOW, ANC, OPL, TBA,
  ORD...) or its first two a short English word (TO, NO, AT, IN, BY, MY,
  SO). Any other spaced code the list does not hold is now "probably", not
  "sure" (without the lists it stays "sure", as before).
- **Country names were shown as another country.** "LIBYA - Liechtenstein",
  "NIGER - Nicaragua", "CHINA - Switzerland". A country's name is now never
  read as a code. Forty more five-letter port and town names (PERTH, GALLE,
  AMUAY, BONNY...) were added to the list of words that are never a code.
- **A port on another continent won over a nearer town of that name.**
  "NEWCASTLE" from the North Sea was Newcastle, Australia; "BOSTON" the
  American one; "GEORGETOWN" off Singapore Guyana. When a town of that name
  is less than half as far as the nearest port of it, the text is now left
  as typed. The price, on purpose: "ROTTERDAM" typed by a ship just off New
  York (Rotterdam, New York lies about 280 km inland) is now left as typed
  there; from mid-Atlantic onwards it is read as before.
- **Two-way ferry texts named the wrong end, "sure".** "EEVAN<>FIHEL" was
  always Helsinki, even for a ferry heading for Tallinn. Now the end within
  60 degrees of the ship's course is the destination (and the row says it
  is a two-way route); when that cannot be told (moored, slow, sailing
  across) the row says "probably between Tallinn, Estonia and Helsinki,
  Finland" and cannot be clicked. Neither end is ever "sure". **This uses
  the ship's course,** which the rules said was never used: only to choose
  between the two places the crew typed, never to guess one. Say if you
  would rather always show "between".
- **"Algeciras, Gibraltar".** A port point that a list put in the country
  next door now takes the country of the town of its own name beside it
  ("Algeciras, Spain"). The tool also builds it right from now on.
- **The big-neighbour naming** (above): mostly fixed.
- **"PANAMA" read "sure" as Panama City**, and "SINGAPORE" as "Singapore,
  Singapore". A country's name alone is now at most "probably", and a
  city-state is named once ("Singapore").
- **Junk such as "EEKND????0"** at the end of a ship's text or name is now
  cut, so the row no longer flips between two readings.
- **The row's note when part of the lists is missing** (above), and for a
  code that is only probably a code: "probably a port code; ..." instead of
  "probably" before a country that is not in doubt.
- **The tooltip "Show on the map"** no longer stays over the row's name
  after the click, during the ping, or after Esc.
- **The ping is easier to see:** a steady white ring stands for the six
  seconds and the pulses grow out of it, thicker than before.
- **"EETLL TALLINN"** (a code and its own name) is now read as the code.
  "DOV-CAL-DOV" stays as typed, as the review advised.
- **The tool:** a downloaded file that cannot be read is now fetched again
  on the next run (it was kept as "already here" for 30 days); the last
  line says plain "SUCCESS" only when nothing is missing, else "SUCCESS,
  with gaps"; a failed write leaves no scrap file; two runs at once: the
  second stops at once.
- The text as sent is now written letter for letter: "<>" was drawn as an
  arrow by the app's font.

**Not fixed, or not verified:**

- **The Algeciras fix inside your place file**: done by the rebuild of
  2 December 2026, 22:12 (see "The place lists in your data folder").
- **The World Port Index** was not tried again (no request was made).
- A really full disk, and two downloads at once against the real servers,
  were not tried; both were tried with stand-ins on this PC.

## Ship filters: the engine side (2 December 2026)

What the engine now does for the ship filter the owner asked for (flag,
type, registered in, AIS class). The window side is built separately, to
the same contract (`docs/ARCHITECTURE.md`, "Ship filters").

- **Every ship now carries four facts more** on its way to the window: its
  flag (the country of its MMSI number), its AIS type number, its AIS class
  (A or B) and where it is registered. Planes are unchanged. The filtering
  itself happens in the window.
- **The ship message is about a quarter bigger, measured.** The whole
  picture of 20,000 made-up ships was 1,802,525 bytes before and is
  2,302,548 bytes now (90.1 and 115.1 bytes a ship: +25 bytes, +27.7%).
  Turning it into text took about 65 ms either way. This is the big message
  a window gets when it opens; the updates four times a second carry only
  the ships that changed. Live, the growth should be a little smaller (live
  ships rarely have a registry).
- **"Registered in" is known only for ships whose details were opened.**
  Open Waters gives the registry only in a ship's own record, and the engine
  fetches that record only when the user opens the ship's details. Asking
  for every ship's record would mean thousands of requests. So the filter's
  "Registered in" mostly says "Not known", and the engine never guesses it
  from the flag (4 of 15 ships checked live were registered elsewhere than
  their flag says).
- **Digitraffic sends no AIS class and no registry.** Its ships get their
  class only when Open Waters hears them too (the engine then lends Open
  Waters' class to the ship Digitraffic has); otherwise their class is "not
  known".
- **Open Waters' close view has no class field.** There the class comes
  from the kind of radio message last heard; a ship heard only through an
  unusual message stays "not known" until it sends a normal one (105 of
  15,811 ships in the live trial).
- **A bad filter in settings.json is ignored at start** (no filter), as for
  every other setting; a bad one sent by the window is refused with the
  reason and nothing is saved.
- **The made-up test fleet's details panel keeps its old type words**: a
  made-up tug sent as "law enforcement" (type 55) still says "Tug" in its
  details. Only the test fleet; the filter goes by the number.
- **Not verified by the engine builder:** nothing was tried live in this
  step (the contract writer's live trial earlier the same day measured the
  real feeds); the window's frame times are the window builder's to
  measure.

## Ship filters: the two halves together (2 December 2026)

The ship filter you asked for ("flag, type, registered in, AIS class") is
built on both sides and joined. The window's test of it no longer gives any
answer in the engine's place: every count and fact comes from the engine's
own made-up fleet. Every test command passes: 1,364 engine tests, 193
window unit tests, the type check, the build, and 143 window tests.

**Tried in headless Edge**, against the engine of the build copy in a
scratch data folder (never your folder), at 1920 by 1080 and 1366 by 768:

- **The counts add up, exactly.** With the made-up fleet (3,000 ships), on
  all four tabs, each row's number was the number of ships the engine had
  sent with that value, and the rows added up to 3,000: 20 flags; the ten
  type groups (cargo 1,289, tanker 709, ... not reported 42); registry
  known for 885 ("Not known" 2,115); class A 2,631, B 288, not known 81.
- **Each filter alone and together.** Greece and Norway: 332 ships; Tanker:
  709; Tanker plus one detailed cargo kind (71): 779; Registered in "Not
  known": 2,115; class B: 288; class B, not Finland, not pleasure craft:
  104; all four at once: 104. Each time the map showed exactly the ships the
  engine's own data says pass, and the Ships counter, the Ships switch and
  "Filtered: 104 of 3,000 ships" said the same.
- **Hidden ships are gone**: not drawn (pictures
  `tests\artifacts\filters\trial-fake-*-k-baltic-all.png` and
  `-l-baltic-only-finland.png`), no hover card and no click on a hidden ship
  under the pointer (and the same ship took the card again once the filter
  was cleared), and "in view" counted only shown ships (46 and 39, counted
  by hand the same).
- **The search** found SILVER TESTWAVE while hidden and said "hidden by your
  filter"; choosing it flew there, tracked it and showed it, with "Hidden by
  your ship filter: shown while you track it." in its details; Esc let it go
  and it disappeared again.
- **Remembered**: saved in `settings.json` half a second after the tick;
  after the engine was stopped and started again the filter was in force at
  once; "Clear" on the map's line showed every ship and saved `{}` at once.
  The layers themselves are not remembered (the window starts empty, as
  before), so after a start the Filter button is greyed until you switch on
  Ships, but already says "Filter on".
- **Speed, 23,000 ships** (the 3,000 made-up ones plus 20,000 put into the
  page), two rounds: the work of each frame, middle value, 2.5 and 2.2 ms
  with every ship shown, 1.9 and 1.7 ms with a filter keeping 12,178; frames
  came every 10 ms (the screen's pace) either way. One change of the filter:
  3.2 ms in the middle of ten, the slowest 4.6 ms (the limit is 10 ms). The
  window test's own measurement: 2.7 ms (slowest 4.1 ms); work per frame
  1.9 ms without a filter, 1.7 ms with one. The whole-picture message is
  about 27% bigger (engine side, above).

**Tried live once** (about 90 seconds; Open Waters and Digitraffic, the world
and then the Strait of Dover in view; six ships' details opened, 3 s
apart):

- 10,368 ships held. Every row of every tab equal to the engine's own
  count. Flag: 144 countries, "Unknown flag" 57. Type "not reported" 419.
  Class A 9,201, B 647, not known 520.
- **Registered in: known for 0 ships at first, 1 after six ships' details
  were opened** (one Greek tanker, registered in Greece). That is how it
  works: Open Waters gives the registry only in a ship's own record. The tab
  says so ("Known for 1 of 10,459 ships. Only ships whose details you
  opened. Never guessed from the flag.").
- Class B alone: 652 ships, exactly the engine's; class B and the
  Netherlands: 2.
- Frames with 10,459 live ships: work per frame 2.0 ms in the middle with
  all shown, 1.7 ms with only cargo ships and tankers (3,959); frames every
  10 ms either way.
- The page asked for nothing outside this PC except the photo of one ship
  opened (thumb.wikimedia.org, as designed; the test browser blocks it).

**The real application window**, opened once from the build copy with
made-up data and a scratch data folder, then closed: no page-policy
violation; F opened the filter, class B kept 288 ships, the note, the
counters ("288 filtered") and the search's mark were right, a hidden ship
chosen from the search was shown while tracked, Clear brought all 3,000
back. Ships, planes, cameras, the weather readout, news, the search, a
destination click (ping, line, Esc, "Back to the ship"), an alert, the
markets ribbon, a chart and the credits all still worked. The page
reported one "name not resolved" error, the same one the previous round's
opening reported (from the made-up test data, not the filter).

**Limits and what was not verified:**

- **Registered in is nearly always "Not known" in real use**, until you open
  ships' details (and then only for about half of them). It is never guessed
  from the flag.
- **Digitraffic's ships have no AIS class** unless Open Waters hears them
  too: they count as "Not known".
- **The panel can cover part of the map**: about half of it at 1000 px wide,
  and the left end of the news alert banner while both are open.
- **A frame-time check in the window test** (a filtered frame may cost at
  most 0.5 ms more than an unfiltered one) could fail now and then on a busy
  PC for no real reason. It passed every time it ran.
- **Not tried:** a screen reader; a flag that no country owns in the made-up
  fleet (only the rule tests and the live run, where 57 ships had one); the
  real window with the real feeds (the live run was in headless Edge).

## Ship filters: after the two reviews (3 December 2026)

Two reviews looked at the ship filter. What they found, and what was done:

- **Fixed: unticking "Not known" under Registered in could empty the map
  for good.** Live, at first no ship's registry is known, so that tab holds
  one box, "Not known". Unticking it used to save "no registry passes": the
  map went empty, and stayed empty even for a ship whose registry arrived
  later, after every restart too, until Clear. Now it means "only ships
  whose registry is known", so a ship joins the map as soon as you open its
  details and its registry arrives. (Pressing None still means none.)
- **Changed: what happens to a value never seen before no longer depends on
  how many boxes are ticked.** Before, unticking 10 of 20 flags let a 21st
  flag through, and unticking 11 hid it. Now it follows what you did: start
  from everything and untick, and a newcomer is shown (its box comes
  ticked); press None and tick, and a newcomer stays hidden (its box
  unticked). README says so in two sentences.
- **Fixed: a ship's AIS class could flip between A and B.** Open Waters'
  long-range message (number 27) was taken as "class A", but small craft
  send it too. Such a boat would have switched A, B, A and blinked on and
  off the map with a class filter set. That message now leaves the class as
  it was (or "not known" if nothing else was heard). Not seen live before
  the fix; in the live trial after it, no ship switched (below).
- **Fixed: a tick made just before closing the window could be lost.** The
  filter is saved half a second after the last tick; if the page goes in
  that half second, the waiting save is now sent at once as it goes.
- **Fixed: a news alert banner could cover the "Filtered: ..." line and its
  Clear** on a narrow map (1000 px wide, or 1366 with a side panel open).
  The line now moves below the banner while one shows, and back when it
  goes. (The banner still covers the right end of the sources' own notes
  where it did before, as written further up.)
- **Fixed: never more than the engine takes.** A filter list is at most 400
  entries; when one would be longer, the other kind ("only" or "except")
  is saved if it fits. Only with more than 800 different values listed
  (never seen: there are about 250 countries) is the list cut.
- **The test fleet now has a few small craft with no known flag** (5 in 100
  of tugs, pilot boats and yachts), so the tests see "Unknown flag". Their
  details have no "Flag" row.
- **The test fleet's "Registered in" says "Only ships whose details you
  opened"** though about 885 of its 3,000 made-up ships have a made-up
  registry from the start. Only the test fleet; with the real feeds the
  words are true.
- **A search speed test failed on a busy PC** (the index of 17,000 objects
  took 0.61 s once, the limit was 0.5 s; alone it passed every time). It
  now holds the typical of five builds to half a second and the slowest to
  one second. Nothing in the filter changed how the index is built.

**Speed, before and after, measured in the page** (headless Edge, 1366 by
768, the previous version and this one each with its own engine, the same
20,000 made-up ships sent to the page as one message, three rounds each):

| | before (12 facts a ship) | after (16) |
|---|---|---|
| The message | 3.07 MB | 3.50 MB |
| Reading it | 5.4 to 5.6 ms | 6.2 to 7.0 ms |
| Taking the ships in | 18.9 to 19.4 ms | 19.7 to 28.4 ms |
| Work per frame, middle (95 in 100 under) | 1.1, 1.1, 1.9 ms (1.5 to 2.7) | 1.0, 1.0, 1.8 ms (1.5 to 2.7) |
| The same with a filter keeping two thirds | (no filter) | 0.9, 0.9, 1.4 ms |
| The page's JavaScript memory for the 20,000 | +2.5 to 2.6 MB | +2.7 to 2.8 MB |

So frames are no slower than before (the rule allows 0.5 ms more), and a
filter makes them a little cheaper. A change of the filter took 1.9 ms on
the map side (slowest of ten 3.2 ms), 2.1 ms with everything that listens,
and 3.3 ms (slowest 4.2 ms) with the panel open and counting; the limit is
10 ms. The same 20,000 reported again with half of them changing class:
18.6 ms. These made-up messages are larger than the engine's (their numbers
are not rounded); the engine's own measurement stands above (+25 bytes a
ship). The memory figure is the JavaScript heap only: the fleet's number
arrays and what the graphics card holds are not in it, and were not
measured.

**Every test command passes on the final code:** 1,365 engine tests, 197
window unit tests, the type check, the build, and 145 window tests (two
new: a ship whose class changes and a registry that arrives later; the
alert banner and the line).

**Tried live once** (about 50 seconds, Open Waters and Digitraffic, headless
Edge, a scratch data folder, no keys): 9,960 ships held, "Registered in"
known for 0 of them and the one box "Not known". Unticking it now saved
"only ships whose registry is known" and emptied the map. Three ships'
details were opened, 3 s apart; one brought its registry (United Kingdom),
and once let go that ship was on the map again, alone ("Known for 1 of
10,344 ships"). Of the 9,825 ships whose class was reported, none switched
between A and B during the run.

**The real window**, opened once from the build copy with made-up data and
a scratch data folder: no page-policy violation and no error; class B kept
288 ships, the line said "Filtered: 288 of 3,000 ships", Clear saved `{}`.
A tick followed at once by closing the window was found saved after it
closed. The window took 1.7 s to close, longer than the half-second wait,
so this does not prove which of the two saves carried it; the window test
(a tick and a reload at once) is what checks the new save on leaving.

**Not verified:** a screen reader; a real class B boat sending message 27
(none was singled out live); the real window with the real feeds.

## Settings panel: the two halves together (3 December 2026)

The gear at the foot of the right toolbar (or **,** or **Ctrl+,**) opens
Settings: Display, Ships, News, Cameras, Your keys, Data, About. The engine
half and the window half were built at the same time and then joined; the
window test of the panel no longer has a stand-in of its own and runs
against the engine's real answers. Nothing in either half had to change to
fit the other.

**Every test command passes on the final code:** 1,407 engine tests (42 of
them new, for the panel), 205 window unit tests, the type check, the build,
and 154 window tests (9 new for the panel). No flaky test failed this time.

**Tried live once, in headless Edge** (the real feeds, a scratch data
folder, made-up keys only, about 5 minutes; at 1920 by 1080 and 1366 by
768):

- The gear, **,** and **Ctrl+,** open and close the panel at both sizes.
- **Display:** Neon chosen in the panel is saved and the toolbar follows.
  The units change the live weather readout (7.6 °C and 6 km/h; 3 kn
  nautical; 45.7 °F and 4 mph imperial). (The Dark, Light and Neon looks were taken out in 0.3.26.)
- **News:** gCaptain switched off: its 12 headlines left the engine's list
  and the page at once; switched on again.
- **Cameras:** ALERTCalifornia (1,263 cameras) switched off and on; the
  engine reported it off in between.
- **Keys, against the real services, one request each:** a made-up Windy
  key on Test: "Windy refused this key. A key made in the last few minutes
  may not work yet." A made-up Open Waters token on Test and save: "Not
  saved: Open Waters refused this token. Ships carry on as before." Nothing
  was saved, and the ships kept flowing (10,120 before, 10,622 twelve
  seconds later, Open Waters still live).
- A made-up Windy key saved: the window reloaded once, Settings came back at
  Your keys with "Set · ends m3p8", the box was empty, the page's policy
  let Windy's picture hosts in, and the Windy camera source existed. Remove
  took the key and the source away. A made-up entry of another name in
  keys.json was kept exactly through both changes.
- **No made-up key anywhere:** not in any of 205 answers of the engine, 635
  websocket messages, the engine's log, the page (its text, its boxes, its
  storage), the console, or any file of the data folder.
- **Data:** every size the panel showed matched the scratch folder to the
  byte (map packs 31.3 MB in 1,034 files, camera lists 6.55 MB in 21 files,
  the map tool 56.2 MB). Clear emptied the camera lists. The download ran
  against a stand-in on this PC with made-up lists, 10 steps with its
  progress bar, and ended "Downloaded. Close Planeteer - MAATS and start it
  again to use the new lists." The data folder was named, never shown as a
  path. Open folder and Project page reached the engine, which had been
  told to note them instead of opening anything.
- No page-policy violation, no console error, nothing the page asked for
  outside this PC.

**The real application window**, opened once from the build copy with
made-up data, a scratch data folder and made-up keys (31 seconds, 1584 by
861): no page-policy violation. Settings opened with the gear, **,** and
**Ctrl+,**; Neon and the units were saved from it; a made-up Open Waters
token was refused and not saved; a made-up Windy key made the real window
reload once and come back at Your keys with "Set · ends r4w1"; Test and
Remove worked; the made-up download ran. Ships, planes, the ship filter
(class B: "Filtered: 288 of 3,000 ships"), a destination click, a camera,
the weather readout, news and an alert banner, the search, the markets
ribbon, a chart, the credits panel (which Settings closes) and Neon by the
key 4 all still worked. The page reported two errors, both harmless: one
"Failed to fetch" of the state while the page reloaded, and the one "name
not resolved" earlier openings also reported (from the made-up test data).

**Decisions taken while joining:**

- The window test of the panel keeps answering `POST /api/open` for the
  data folder and the three links itself, because the engine would open a
  real Explorer window or browser tab. The engine's own handling of them is
  covered by the engine tests.
- A Windy key is saved with the Cameras layer off in the live trial, so
  that a made-up key was never sent to Windy more than the one Test.

**Limits:**

- **keys.json is plain text on this PC**, as before. Anyone who can open
  your Windows account can read it.
- **The units change only the weather readout.** Speeds of ships and
  planes are always in knots; the panel says so.
- **The first Windy key reloads the window**: the tracking stops and the
  details panel closes. The layers stay on, and (since the review) the map
  comes back where it was. Replacing or removing a key never reloads.
- **A plain word saved or tested as a key is blanked everywhere.** The
  engine hides every key value from everything it sends. A word of 8 or
  more letters with no spaces (say "accepted" or "settings") that is saved
  as a key, or sent to Windy or Open Waters by Test or "Test and save", is
  blanked out of the engine's answers until the app closes, and parts of
  the page that show that word could stop working until then. Since the
  review it can no longer break the engine's answers as a whole, and a word
  refused before it reached a service (an unknown key name, a key of the
  wrong shape, a test too soon) is not blanked at all. Real keys are long
  random text.
- **Just after a download the Data tab says both "Not downloaded" and
  "Downloaded. Close Planeteer - MAATS and start it again"**, when there
  were no lists before: the new file is used from the next start, and the
  first line describes what is in use now. True, but it reads oddly.
- **The download button and a run of the tool by hand:** if the tool is
  already running by hand, the button's job fails at once with the tool's
  own sentence ("FAILED: the tool is already running ...").
- **The Display tab is mostly empty** on a large screen.

**Not verified:**

- A real key that Windy or Open Waters accepts (for the owner to try).
- Whether Open Waters refused the made-up token at the handshake or by
  closing the connection; both count as refused.
- The real place-list download from the internet through the button.
- Open folder really opening Explorer, and the "Get a free key", "Make one
  at openwaters.io" and "Project page" buttons really opening the browser:
  they were only seen to reach the engine.
- The real window with the real feeds; a screen reader.

### Settings panel: found in review and fixed (3 December 2026)

Two reviews of the finished panel (one of the code, one trying it as you
would) found the following. Each is fixed, with a test:

- **The app no longer fails to start when settings.json cannot be
  written** (read-only, or held for a moment by antivirus or a sync tool)
  while it moves the Open Waters token to keys.json. Before, it failed at
  every start until the file was fixed by hand. Now the token is copied and
  used, the old copy stays in settings.json unused, and it is taken out at
  a later start. A setting that cannot be saved now says so in plain words
  and is not half-changed. Removing the token when settings.json cannot be
  changed is refused, because the copy would bring it back at the next
  start.
- **A key, or a word tested as one, can no longer break the engine's
  answers.** Keys are now blanked inside the words the engine sends, never
  in the structure around them, and only values that really reached a
  service or keys.json are remembered for blanking (at most 32).
- **"Test", then "Test and save" of the same Open Waters token** now saves
  at once instead of "Tested a moment ago". During the 30-second wait
  "Test and save" waits too, with a countdown under the buttons, so a
  pasted token is no longer emptied by a refusal the panel knew was coming.
- **The map stays where it was** over the reload after the first Windy key.
- **Opening Settings closes a market chart**, which used to lie over the
  panel's left edge.
- **A place-list download can no longer stay "running" for good** if the
  tool prints something the engine cannot read; it ends as failed and can
  be started again.
- **"Open Waters refused this token" now adds** that too many open
  connections give the same answer (another copy of the app running), so a
  right token is not wrongly thought bad.
- **Two older routes** (switching layers, saving a setting) now answer
  through the key blanking too, and cut a long name they repeat.
- The tabs fit on one line at every size tried, down to 1000 by 700 (the
  design had expected two lines).

**Tests on the final code:** 1,416 engine tests (9 new): twice, 1,414
and then 1,415 passed; the ones that failed were timing tests (a place
lookup took 13 ms where 5 are allowed, and the search index once), which
passed when run alone (the lookup in 2.5 ms) and have nothing to do with
Settings; the PC was busy with other programs. The type check, 207 window
unit tests (2 new), the build, and all 155 window tests (1 new; the
filter speed test passed this time) passed.

**Tried live once, in headless Edge** (the real services, a scratch data
folder, made-up keys, every layer off): a made-up Windy key on Test was
refused cleanly ("Windy refused this key ..."), and a made-up Open Waters
token on Test and save was refused and not saved, with the new sentence;
one request each. The countdown showed and "Test and save" waited. No
made-up key in the page, its storage, the engine's 8 answers or its log;
no page-policy violation; the page asked nothing outside this PC.
**The real window**, opened once from the build copy with made-up data
and a made-up token (9 seconds): the token's Test was accepted with "To
save this token, paste it again ...", opening Settings closed a market
chart, and there was no page-policy violation.

**Not verified:** a real key that Windy or Open Waters accepts; whether
Open Waters really ever sends an "anonymous" welcome to a token (it is
documented not to); the map staying put over the reload in the real
window (checked in headless Edge only).

## Tracking and looking around (3 December 2026)

What the owner asked: moving the map while tracking must not jump back to
what is tracked, and a button must bring it back. The rules are in
docs/ARCHITECTURE.md, "Tracking and looking around".

**Why the map jumped back** (each case reproduced in a window test before
the change): the mouse wheel, a double-click and a two-finger pinch zoomed
round the pointer, and as soon as the zoom ended the camera pulled the
tracked object back to the middle (71 px, 273 px and 721 px in the tests);
the arrow keys never let go at all (the camera stopped their slide at once);
turning the map and Shift and a drag did not let go either. Now a slide or a
turn lets go and the map stays put, and while following every zoom goes
round the tracked object.

**Decisions and their reasons:**

- **The key is T, not C.** C already switches the Cameras layer; giving it a
  second meaning only while the button shows would make one key do two
  things. T is free ("track"). Esc does the same while the button shows.
- **Turning the map lets go**, although MapLibre turns round the middle and
  the object stays there for the moment: decided with the other hand moves
  (one simple rule: sliding or turning by hand lets go). The button then
  shows with the object still near the middle.
- **The camera never catches the object by itself** when the user brings it
  back near the middle by hand: that would grab the map while the user is
  still looking round. Only the button, T, Esc, a click on the object or
  the search box start following again.
- **Esc first brings the object back** whenever the button shows, also after
  the tracked object left the picture and came back (the camera had let go
  then too); the next Esc lets go. Two window tests that pressed Esc once to
  let go after a drag (`e2e.test.mjs` g, `edge.test.mjs` "tracked object
  left") now press it twice, on purpose.
- **"Back to the ship" is gone** from the details panel: the map's button
  is the one way back, also from a ship's destination. The destinations
  tests were changed to use it (c, d, f, h, j).
- **A ship or plane within 5 px wins over a news circle or a camera under
  the pointer**, for the click and the hover card. A click right on a news
  circle with a ship 4 px away therefore picks the ship; the circle is still
  reached anywhere else on it.

**Limits:**

- **A double tap with a finger** still zooms round the finger, and the
  camera then brings the object back to the middle: MapLibre offers no way
  to make that one zoom round the middle (it does for the wheel and the
  pinch). Not tried on a real touch screen.
- **A pinch that also slides** lets go (it is a slide too). Fingers were
  tried only through Edge's touch emulation in the tests, not on a real
  touch screen.
- **Shift and the up or down arrow tilt the map** although tilting is meant
  to be off (MapLibre's own keys, as before); it now lets go like any other
  hand move. (Fixed 5 December 2026: the map is made with `maxPitch: 0`,
  so those keys no longer tilt it; see "Globe".)
- **A fast plane**: the flight back aims at where the plane is when the
  button is pressed; the camera catches up the last few pixels in a
  fraction of a second when it lands.
- A news item's "Show on map" still does nothing while something is
  followed (unchanged); when it is made to move the map, it can let go and
  the same button brings the object back. (Done since: see "News on the
  map" below.)
- **The flight back stopped on the way** (a drag, an arrow key or the
  wheel during it): the camera stays let go and the button comes back. The
  first version of this change took such a stop for an arrival for a moment,
  so the next way back went to the zoom the stopped flight had reached
  instead of the zoom the map had when it first let go; fixed, and
  `freelook.test.mjs` "button e" checks the zoom after a drag and an arrow
  key. A wheel turn during the flight back now also leaves the button
  showing (before the fix the camera took the object again).
- **A flight from the search box stopped by a hand move** (pre-existing,
  the same kind of snap the owner described): the object used to be
  followed as soon as the flight ended, so a drag during the 1.5 s flight
  was undone. Now the object is still selected but not followed, and the
  button shows ("button j"). When the details panel opens on that selection
  the map narrows, and MapLibre drops a drag still under way when the map
  changes size: the map then stays where the flight stopped, still without
  a snap.

**Checked:** `tests/window/freelook.test.mjs` (20 tests: every hand move,
a hand move during the flight back and during a search flight, a long name,
the near miss, the button at 1000 by 700, 1366 by 768 and 1920 by 1080, with
the details panel, the alert banner and the markets ribbon, click, T, Esc,
reduced motion, the destination, the frame rate: 10.0 ms median with and
without the button). Live in headless Edge against the fake engine with a
scratch data folder: tracking a plane, the wheel kept it within half a pixel
of the middle; a drag showed "Center on VHFCC"; T brought it back. The real
window, opened once from the build copy with a scratch data folder (9 s): a
drag showed "Center on TESTWAVE PILOT", a click flew back and followed, no
page-policy violation, no error.

## News on the map (3 December 2026)

What the owner asked: zoomed out, only the most breaking news; more as you
zoom in; topics as tick boxes that also filter the map, all ticked at
first; a "Show on map" button for news in the side panel; and a ping that
stops once its news has been read. The rules are in docs/ARCHITECTURE.md,
"News on the map: what shows when, topics, read pins". How the news is
fetched and which sources are on did not change.

**Decisions and their reasons:**

- **How many pins at which zoom: 10 over the whole world, twice as many for
  every zoom level in, everything from zoom 6**, chosen by measuring (below):
  at world view 10 is about what fits without rings touching once pins
  cluster along the coasts, and the circles left are the severe ones. The
  pins are chosen among those in view (widened by a fifth on each side),
  most severe first, then newest; a pin closer than 44 px to one already
  kept is left out (rings are 42 px across at full size), one within 12 px
  shares its circle as before.
- **"Alerts at warning or worse always show" was read as the alert
  banner's items** (new in the last 10 minutes, orange, red or a sinking),
  not every orange pin: in the real feeds every strike and closure headline
  is orange, and showing all of them always would undo the level of detail.
  Sinking markers show whatever the zoom. The item open in the News tab and
  the item just shown with "Show on map" show whatever the zoom as well,
  and these push no other pin away. The topics still apply to all of them
  (unticking every topic empties the map, alerts of the banner included),
  except the item open and the item just shown, which the user asked for.
- **An item just closed stays on the map, now a still read dot, until the
  map next moves**, even when zoomed out too far for it to be chosen: so
  you see it turn read instead of seeing it vanish. Once the map has moved
  it takes its chance like any other, and a mild one is then usually left
  out at world view.
- **After a pan at the same zoom, the pins already drawn keep their place**
  ahead of other pins of the same severity, so a short pan does not swap
  one pin for another. A more severe pin coming into the area round the
  view still takes its place. New news or another zoom ranks everything
  afresh, newest first.
- **The engine sends the 200 most severe pins (then the newest), not just
  the newest 200**: with more than 200 items with a position, an older red
  item was missing from the map at every zoom before.
- **Which pins show is worked out again only when the map comes to rest**
  (150 ms after it stops), when the news, the topics or the item open
  change, and at most once a second while the camera follows a ship. During
  a long drag the pins of where it started stay; newly reached areas fill in
  when the map stops.
- **Topics are remembered as the ones UNticked** (`news_topics_off`), so a
  topic added in a later version starts ticked. The tick boxes are folded
  under one "Topics" button so that the list keeps its room at 1366 by 768.
  Topics with no items stay in the list, greyed, so that a choice can be
  made before such news comes.
- **"Show on map" uses the news circle's own marking, not the shared
  place:show**: place:show leaves a white dot and a label until it is put
  away, which suits a ship's destination but would linger after a news item
  is closed. The news marking (a white ring with a dark edge, and four rings
  growing out of it, like a place's) goes by itself after six seconds. It
  lets go of a followed ship the same way a drag does, keeping the zoom, so
  "Center on" returns at the zoom the ship was followed at. The button sits
  beside the row (a row is already a button, and a button cannot hold
  another), and it does not open the item.
- **Read is kept by the engine**, in `news-read.json` in the data folder:
  ids, the severity read at, and when; at most 2,000, none older than 40
  days, and the marks of items gone from a source that has answered since
  the start are dropped. The page talks only to the engine, so every window
  agrees. The page marks a circle read at once and does not wait for the
  engine's next message.
- **An item that comes back with a higher severity is unread again**; a
  lower one stays read.
- **A read circle keeps its colour at 75 % opacity with its rim**: on the
  four map styles a read dot still differs from the map beside it in 27 %
  (Operations), 45 % (Dark), 50 % (Light) and 46 % (Neon) of the pixels of
  an 18 px square round it (tests/window/newsmap.test.mjs i). (The Dark, Light and Neon looks were taken out in 0.3.26.)

**What was measured** (headless Edge, the made-up news and a made-up crowd
of 150 pins spread over the world, `tests/window/newsmap.test.mjs`):

- 1366 by 768, News panel open: world view (zoom 1.6) 7 circles, zoom 3
  13, zoom 4 10, zoom 5 3 (the view gets smaller as it comes in); no two
  rings touching at any zoom under 6.
- 1920 by 1080: world view (zoom 2.1) 8 circles (11 pins with those sharing
  a circle, of 115 in view), zoom 4 15; no rings touching.
- Frames at world view with 3,000 fake ships and 1,500 planes, 1366 by 768:
  median 10.0 ms and 99th percentile 11.1 ms with the news on (157 pins
  held), 10.0 ms and 11.2 ms with it off: no cost to speak of.

**Limits:**

- **Only pins in view are drawn further out than zoom 6.** While the map is
  dragged, a region coming into view stays without pins until the map stops
  (150 ms). From zoom 6 every pin is drawn, in view or not.
- **During a zoom** the pins chosen for the zoom it started at stay until
  it ends: zooming out briefly shows more than the budget, zooming in
  briefly fewer.
- **A short pan at zoom 3 can still change a pin that stays on screen**,
  when the pan brings a more severe pin into the area round the view (it
  takes the place) or takes one out of it (another comes in). Measured: six
  pans of 120 by 40 px at zoom 3 with a crowd of 200 changed 0 pins at 1000
  by 700, 2 at 1366 by 768 and 0 at 1920 by 1080 (before the fix: 0, 2 and
  3); at zoom 4.5 none. A still map never changes.
- **While the camera follows a ship**, the map counts as moving, so an item
  just closed may leave the map at the next once-a-second choice instead of
  staying as a read dot.
- **The read marks are per PC, not per person**: everyone using the same
  Windows account shares them.
- **Severity going up again cannot be tried with the made-up news** in the
  window (the made-up items never change); it is tested in the engine
  (`tests/engine/test_news_read.py`).
- With several items in one circle, the circle pulses until every one of
  them has been read: opening one of three leaves it pulsing.
- Whenever not every topic is ticked ("Topics: 11 of 12", "Topics: 10 of
  12", ... "Topics: none"), the three buttons above the list take two lines
  at 1366 by 768 (one line with all ticked).

**Changed in other tests, on purpose:** `news.test.mjs` d (tick boxes in
place of the topic buttons), e and i (a circle read earlier in the file no
longer pulses), f (the press item now also says "Show on map"), k (the
thirty staged circles now stand close together at zoom 4, since at world
view only ten show); `alerts.test.mjs` b (the Sinking tick box); both now
start with no item read; `settings.test.mjs` (the check that no text box
holds a key now skips tick boxes, whose value is always "on").

**Found in review and fixed:** unticking every topic left the alert
banner's pins on the map (now hidden like the rest; `newsmap.test.mjs` k);
past 200 pins the engine dropped older severe ones (`test_news_store.py`);
a mild item closed at world view vanished instead of turning read
(`newsmap.test.mjs` l); short pans swapped pins of the same severity
(`newslogic.test.ts`); the "Most serious on the map" rows had no "Show on
map" button, and a read sinking row looked unread (`newsmap.test.mjs` m).

**Checked:** `tests/window/newsmap.test.mjs` (14 tests), the engine's
`tests/engine/test_news_read.py` (28), the window's unit tests. Live in
headless Edge at 1920 by 1080 against the fake engine with a scratch data
folder: world view, zoom 4, "Show on map" for the Suez Canal, opened and
closed, read. The real window, opened once from the build copy with a
scratch data folder (7 s to ready): News on, a crowd of 100, "Show on map"
for the made-up earthquake east of Honshu, opened and closed: read; no
page error.

## News symbols (4 December 2026)

What the owner asked: "Make a set of news pings for main categories:
tsunami, earthquake, typhoon, cyclone, strike, closures, collisions, etc."
Every news circle now carries a small dark symbol for what happened; its
colour still says how serious. The rules are in ARCHITECTURE, "News
symbols: what happened, on every pin".

**Decided while building (on the owner's "go with your recommendations"):**

- **Nineteen symbols, one more than the list**: "Weather" (a cloud) for
  fog, gales, ice, heat and low water, which would otherwise have borrowed
  another sign. One symbol per item: the first rule that fits (a sinking;
  what an official source says; a hazard named in the headline; piracy;
  then the topics). So a typhoon that closes ports shows the storm, a
  strike that shuts a terminal shows the strike.
- **The dot grew from 12 to 16 pixels** to make room for a 12 pixel glyph,
  drawn in the dark of the old dark middle. The rings, the spacing, the
  12 pixel sharing of circles and the zoom budget are as before.
- **A storm by its sea, decided by the position** when the source gave it
  (GDACS says "tropical cyclone" everywhere); a press headline's own word
  comes first, because its position is a port it names (changed after the
  review, below). A storm the headline calls a tropical storm or a
  depression stays "Tropical storm" (it is not yet a hurricane or a
  typhoon).
- **The topics take the symbols' traps too.** "Tsunami of orders", "flood
  of imports", "storm of criticism", "earthquake drill", "political
  earthquake", "volcanic growth", "fire sale", "fires its chief", "software
  piracy" and "hijack the debate" used to give `weather`, `accident` or
  `security`, and could make a circle; now they do not. "Bomb cyclone" was
  tagged `security` by the old word "bomb"; it is weather now. And a
  headline in which a hazard is found is `weather` too ("Etna erupts").
- **The list's signs show the symbol as well**, the same sign as on the
  map (a disc in the severity's colour, the glyph, the ring); a sinking row
  keeps its own.

**What was measured** (headless Edge, the made-up news and a made-up crowd
in which every symbol takes its turn, `tests/window/newsicons.test.mjs`):

- **Each glyph on the map**, 12 pixels on its 16 pixel dot: between 10
  (the anchor) and 47 (the shield, the picket sign) dark pixels, and every
  two glyphs at least 12 pixels apart (the closest pair: the storm sign and
  the burst). Earlier drawings of the burst and the flame were too close to
  the drop of oil (6 and 9 pixels apart) and were redrawn.
- **Contrast of the glyph on its dot**, measured on the screenshots (the
  darker half of the glyph's pixels against the dot): yellow 10.0 to 11.3,
  orange 7.9, red 4.9 to 1, the same on all four map styles (the dot is the
  same whatever the map); worked out from the colours themselves: 13.8, 7.9
  and 5.5 to 1. Per glyph on the map, the lowest are the thin-lined ones on
  red and orange: trade 4.8, flood 5.0, collision 5.4 to 1.
- **Contrast of the dot (or its dark rim) against the map round it**:
  Operations 13.6, 7.8 and 5.8 (yellow, orange, red); Dark 11.8, 6.8, 3.7;
  Light 10.0, 10.0, 9.0; Neon 8.0, 8.0, 3.5. The weakest is a red dot on the
  Neon and Dark maps, where its dark rim is what shows it. (The Dark, Light and Neon looks were taken out in 0.3.26.)
- **Frames** with 3,000 fake ships, 1,500 planes and a crowd of 200 pins
  at 1366 by 768: world view median 10.0 ms with the news and its glyphs
  and 10.0 ms without; zoom 4 over Europe the same; 99th percentile 10.7 to
  11.2 ms either way. The atlas of glyphs is painted once per page, however
  often the news is switched off and on.

**Limits:**

- **Word rules, not understanding.** A headline will now and then get the
  wrong symbol, as it gets the wrong topic. The tests hold 30 made-up hazard
  headlines and 39 traps, 6 piracy headlines and 7 traps; all pass. A known
  oddity left as it is: "Fog delays pilot boarding at the port" is tagged
  `security` by the old word "boarding", so it shows the shield.
- **"Erupts" needs a volcano beside it**: "Etna erupts" and "Mount Testmore
  erupts" are volcanoes, but an eruption named only by a volcano missing
  from the short list of names ("Testpeak erupts") is not. GDACS's volcano
  alerts are not affected: GDACS says what they are.
- **Only English words are read.** "Taifun", "Tifón", "Huelga" or
  "Tsunami-Warnung" are not recognised: a headline in another language
  mostly gets "Other". The feeds are English.
- **The place of a press headline is a place it names**, not always where
  the story happens: "Hurricane Testa: Gulf ports shut, carriers reroute via
  Rotterdam" is pinned at Rotterdam (an older limit of the places; the
  storm's name now follows the headline's word, so it is at least called a
  hurricane there).
- **Plain "storm" as a figure of speech** ("a shipping storm brewing over
  emissions rules") is still `weather` and shows the cloud; and "close"
  (not "closes" or "closed") is not a closure word ("Hurricane-force winds
  close Rotterdam port" is a port story). Older word-rule limits, left.
- **History is left out roughly**: a year before the hazard word, or
  "anniversary", "years after", "years since", "remembering", "memorial"
  anywhere in the headline. A headline that names a current storm and an
  old one, or uses one of those words for another reason, gets no hazard
  symbol (it falls back to its topics).
- **12 pixels is small.** The thin-lined glyphs (the seismograph, the
  anchor, the trade arrow) read less well than the filled ones, most of all
  on red. Hover or the legend say what each is. Measured since the review
  on every colour (below): on red the anchor, the aeroplane and the
  newspaper measure 4.4 to 1, just under the 4.5 asked of text (the red dot
  itself allows at most 5.5 with the darkest ink) and well over the 3 asked
  of a symbol; on yellow the burst's thin points show as 9 dark pixels
  round a dark middle. Two shapes are like shapes known for other things:
  the storm sign like an S, the canal like a pause sign; the hover card
  says which it is.
- **Two circles 12 to 16 pixels apart now touch** (the dots are 16 pixels
  across); the one drawn later, the more severe, lies on top.
- **A circle shared by several items shows the symbol of the one a click
  chooses** (the most severe, then the newest), not one per item.
- **The alert banner keeps its plain ping sign**: the alerts of the `news`
  message carry no symbol (ALERT did not change). Opening the alert shows
  the symbol in the item view.

**After the review (4 December 2026).** A reviewer ran 80 made-up
headlines and 27 sea positions through the rules and looked at every glyph
on every colour. What was found and what was done (each with made-up test
headlines in `tests/engine/test_news_symbols.py`):

- **A false volcano from a capital "Mount"**: "TENSIONS MOUNT AS PROTESTS
  ERUPT", "Tensions Mount As Protests Erupt" (headlines with every word
  capitalised), "Protests erupt at Mount Maunganui wharf" (a real port
  town) and "Ash Wednesday sailings cancelled as row erupts" were
  volcanoes, and so `weather` too. Fixed: "Mount" counts only as "Mount
  Testa erupts" (the name right after Mount, erupts right after the name),
  never with a short word such as "As" or "Over" after Mount, never for
  Maunganui; and "ash" only as an ash cloud, plume, column or fall.
- **"Typhoon-hit", "quake-damaged", "flood-hit"** had no hazard (a word
  joined by a hyphen was another word); "Flood-hit Rhine barges stranded"
  was even on the map with the burst. Fixed: a hazard joined to -hit,
  -struck, -stricken, -battered, -ravaged, -damaged, -affected, -lashed,
  -triggered, -induced, -related, -warning or -alert is read as two words,
  by the symbols and the topics; "hurricane-force", "quake-proof" and
  "flood-resistant" stay traps.
- **A typhoon pinned at a far port was called a hurricane** ("Typhoon in
  Taiwan delays cargo to Rotterdam"). Fixed: the sea decides only for a
  position the source gave; a press headline's own word comes first.
- **"Armed robbers" and "sea robbers" never gave the piracy sign**: the
  topics had no such security word. Fixed: a piracy word is `security` too.
- **"Market flooded by cheap steel" was a flood.** Fixed: "flooded by"
  cheap goods, imports, steel and the like is a trap (it stays a trade
  story).
- **The storm's name at the edges**: the Mediterranean, the Black Sea and
  the Caspian were "hurricane" (now "Tropical storm"); 180 W and 180 E gave
  two names (now one); "Tropical Storm Testa: hurricane watch issued" was a
  hurricane (now it stays a tropical storm).
- **Stories of the past still got the cloud**: "Ten years after the
  tsunami, ..." and "2011 earthquake lessons ..." were `weather` by the
  topics. Fixed: the topics leave such a hazard out too. "Rates cool as
  typhoon season ends" was a storm; a season is now weather but no storm.
  "Engine room flooding forces crew to abandon bulker" was "Other"; water
  on board is now an accident.
- **The Symbols button wore the storm sign**, which beside the word looked
  like a dollar sign. It now has its own small key icon (three dots and
  lines). The storm and canal glyphs themselves are left as they are.
- **The test crowd tied each symbol to one colour.** Each round of the
  crowd now starts one symbol later, so a crowd of 108 shows every symbol on
  yellow, orange and red, and a new window test (b2) measures all 54. On
  yellow, orange and red (contrast of glyph to dot): the weakest are the
  anchor, the aeroplane and the newspaper on red, 4.4 to 1; on yellow
  everything is 8.8 to 13.8, on orange 5.9 to 7.9. A broader burst was
  tried (so that its points show better on yellow) and dropped: on the map
  it was only 6 pixels from the drop of oil.
- **The README said the topics were unchanged**: it now says the 12 tick
  boxes are, and that a few headlines get a better topic.
- **Other languages**: noted above (only English words are read).

**Changed in other tests, on purpose:** `news.test.mjs` e, f and g (the
card and the item view now name the symbol first, "Canal or strait. Ship
traffic count, warning", "Strike. Press headline, notice", "Typhoon.
Official alert, severe"); the engine's tests that compare a whole row or
pin (`test_news_api.py`, `test_news_read.py`, `test_news_sources.py`);
`newslogic.test.ts` (a pin's places 6 and 7).

**Checked:** `tests/engine/test_news_symbols.py` (122 tests),
`src/newsglyphs.test.ts` (7), `tests/window/newsicons.test.mjs` (10), and
every other test. Live in headless Edge at 1920 by 1080 against the fake
engine with a scratch data folder and a crowd of 54: the four map styles,
the typhoon's card, the legend; no request left the PC, no page error, no
breach of the page's policy, the atlas painted once. The real window,
opened once from the build copy with a scratch data folder (3.4 s to
ready): News on, a crowd of 36, the card "Typhoon. Official alert, severe"
over the made-up cyclone in the South China Sea, the legend with 19
symbols; no page error and no breach of the page's policy; closed after
14 s.

**Checked again after the review fixes:** the engine's tests (1,712, of
which `test_news_symbols.py` 165), the window's type check, unit tests
(273) and build, and the window tests (227: 225 passed on the full run;
two of `charts.test.mjs`, a frame-time measure and the test right after
it, failed under load and passed when that file was run alone, 16 of 16).
Live in headless Edge at 1920 by 1080 (scratch data folder, crowd of 54):
the typhoon's card, the Symbols button with its key icon, the legend of 19;
no request left the PC, no page error, the atlas painted once. The real
window from the build copy (scratch data folder, 3.3 s to ready): the same
card, icon and legend; no page error; closed after 16.5 s.

## Cameras close together (3 December 2026)

What the owner asked: where cameras stand so close that one of them cannot
be picked, gather them, and on hover show a small ring menu to pick one.
The rules are in docs/ARCHITECTURE.md, "Cameras", "Cameras close together:
groups". Ships, planes, news circles, sinking markers and places did not
change.

**Decisions and their reasons:**

- **24 px decides, measured from the markers themselves:** a camera glyph is
  13 to 19 px wide, the stack adds 4 px and the pointer finds a marker
  within 5 px; 24 px apart each can be pointed at, closer one hides the
  other. It grows with the interface scale on a wide screen.
- **The group is drawn on its best camera** (a stream before a picture
  before live video before a link, as before), and each camera joins the
  nearest group within 24 px of that one. So no two markers on the map are
  closer than 24 px, the same cameras always make the same groups, and the
  first button of the ring is the camera Planeteer - MAATS can show most of.
- **A mast stays one button.** Several views from one mast were already one
  marker whose panel lists the views; in a group the mast is one button with
  the number of its views, and picking it opens the panel as before. A mast
  alone, and a camera alone, behave exactly as before (hover card, click).
- **The number on a group counts cameras, not buttons** (a mast of three
  and one camera beside it says 4 and shows 2 buttons).
- **Hover opens, click keeps open.** The pointer must rest on the group for
  140 ms: passing over it on the way elsewhere opens nothing. A ring the
  pointer opened closes 300 ms after the pointer leaves the marker, the
  buttons, their names and the way from the marker to each button (not the
  whole outline of the ring, which would hold it open over ships and other
  markers); the mouse wheel over it zooms the map and closes it, as it
  does anywhere else. A click or tap on the group keeps it open
  until Esc, a press elsewhere, a map move or a pick, so a touch screen can
  use it. The keyboard reaches each group in view (at most 40) with Tab,
  right after the map.
- **Names are shortened to 20 characters at a word.** Where that makes two
  different names read the same (the made-up cameras are all "Singapore test
  camera 1, 2, ..."), the end that tells them apart is kept: "Singapore…camera
  6"; names with no space to cut at keep the start and the letters where
  they part ("AAAAA…AAAAAAAAAAAAA1"). The whole name is in the tooltip and
  for screen readers.
- **The ring stays small and wholly inside the map.** It may grow (to keep
  names off each other) only to about 105 to 130 px from its middle. Every
  button and name keeps off the map's edges, the alert banner, the News
  handle, the "Center on" button, the details panel and the other things
  over the map. In the open it is a whole ring; at an edge a half or
  quarter ring where the names fit, but at an edge or a corner with eight
  names it is usually a short column of buttons beside the marker, names on
  the far side (a half or quarter ring would have to grow large: that is
  what the first version did, up to 840 px tall, off the window). Where
  nothing fits as it is, it is moved the shortest way that fits, never over
  its marker, with a thin line to the marker when the move is more than
  12 px. The "+N more" list opens level with its button, beside the ring,
  never on the group's marker.

**Limits, and what was not verified:**

- **Groups are worked out when the map comes to rest.** While a zoom is
  under way, the groups of the last rest stay; they split or join when the
  map stops (as the owner's rule asked: never per frame).
- **The map following a ship moves the ring's marker:** the ring closes once
  its marker has moved 6 px from under it. On a slow ship that is a few
  seconds; on a fast plane it is soon.
- **The keyboard stops are only there while the map rests**, and a keyboard
  user cannot reach a group that is not in view. Shift+Tab or Tab out of a
  ring the keyboard opened closes it, unless the keyboard goes back to that
  group's own stop.
- **A very small map:** where the map is shorter than the column (about
  8 buttons, 320 to 380 px tall), the column is pushed inside from the top
  and its last buttons can still lie past the bottom. The window's smallest
  size (1000 by 600) leaves more room than that.
- **Only the buttons and names keep off the things over the map:** the empty
  room between them (where the map shows through, and clicks reach the map)
  may lie over the banner or the "Center on" button.
- **A group under the alert banner or another panel** cannot be pointed at
  (the banner is on top); it can be reached with the keyboard, and its ring
  then comes out from under the banner.
- **Real camera lists were not tried.** Only made-up cameras: the stand-in
  in the tests and the engine's own made-up cameras round the made-up
  ports. How often real places (a port with a dozen cameras, a motorway
  junction) end up grouped at zoom 9 to 12 was not looked at; nothing in
  the rule depends on where the cameras come from.
- **Touch was not tried on a touch screen.** A tap is a click to the map, so
  it opens the ring and keeps it open; the buttons are 2.3 rem (about 30 to
  39 px), a little under the usual 44 px for a finger.
- **A name the marker did not bring is asked for** when its ring opens (at
  most 24 at once). The engine sends names with its markers, so this should
  be rare; for a Windy camera each such question is one request to Windy.

**Changed in other tests, on purpose:** `cameras.test.mjs` i4: the stream
and the link lying on it are now one group; the test opens its ring and
checks that the stream comes first and opens from there, instead of
pointing at the stream's marker.

**Checked:** `tests/window/camgroups.test.mjs` (15 tests: groups with a
count, hover, pick, the group marked, single cameras and a mast unchanged,
a mast in a group, "+5 more", the ways it closes, edges with the Center
button, the alert banner and the details panel, the keyboard, zoom splitting
groups only at rest, the four map styles, 2,000 made-up cameras with 400
on one spot (686 markers, gathered in 2 to 4 ms, frames 10.0 ms at rest and
while the map moves, the same as with Cameras off), and, added after a
review: every corner and edge at 1000 by 700 and 1366 by 768 with 8 long
names and with 30 cameras ("+23 more" and its list), and the ring beside the
banner, the Center button, the News handle and the details panel, each
button checked to be clickable; passing over a group, the empty room of
the ring, the wheel; Shift+Tab), `camgrouplogic.test.ts` (20),
`cameras.test.mjs`. Live in headless Edge at 1600 by 900 against the
engine's made-up feeds with a scratch data folder: Singapore at zoom 9.1,
eight made-up cameras as two groups of 3 and two alone, a ring opened, a
camera picked, the group at the map's corner as a column wholly inside,
the wheel on a button zooming the map, apart at zoom 10.4. The real
window, opened from the build copy with a scratch data folder (3.2 s to the
map): the pointer resting on a group opened its ring, a camera was picked,
no page error.

**Changed after a review (3 December 2026):** at corners and side edges the
first version let a half or quarter ring grow until its names no longer
touched, up to 840 px tall, past the bottom of the window, so that its last
buttons (with "+N more") could not be clicked; beside the banner or the
Center button it could lie on the details panel, the banner or the Center
button. Now the ring may grow only a little, a short column is used where
no ring fits, and only buttons and names are checked against the map's
edges and everything over it. Also: hover waits 140 ms; the pointer is held
only on the marker, buttons, names and the way to them; the wheel over the
ring zooms the map; Shift+Tab onto another group closes the ring; the
"+N more" list opens level with its button and never on the marker; names
without spaces keep the letters that tell them apart.

**Earlier, not settled:** in the first full window run (201 tests, 193
passed) `newsmap.test.mjs` lost its headless browser part-way ("page,
context or browser has been closed", 8 tests failed); run alone it lost it
twice more, each time at another test, then passed twice in full. In the
two full runs since (201 and 204 tests) it passed every time. Nothing of the
news map uses the camera groups; the cause was not found.

## Races: the engine side (3 December 2026)

What was built: the layer "races" in the engine (`engine/races/`), the
route `GET /api/races`, the websocket message `races`, the sixth form of
`POST /api/open` (`{"race": id}`), the test route `POST /api/test/races`
and made-up races for `--source fake`. The map markers, the race panel, the
credits group and the "Races" light are the window's half and are reported
on separately.

Tried with the real service once (3 December 2026, about 21:10 local time),
from a scratch data folder, with two of the seven series: four requests to
`raw.githubusercontent.com` (F1 and F2, 2026 and 2027). Both 2026 files were
read without a fault; both 2027 files answered "not found", which is normal
today. On the map: the Abu Dhabi Grand Prix (F1) and the F2 round at Yas
Marina, both `weekend`, with every session. A second start asked nobody (the
kept files were fresh). A pretend "next day" asked the two F1 files again
with the file's ETag.

Decided by the builder (each can be changed):

- **An F1 round is named "<name> Grand Prix"** when the file's `slug` ends in
  `grand-prix` (the file says only "Abu Dhabi"). Every other series keeps the
  file's own name ("Abu Dhabi" for F2, "Thailand" for MotoGP).
- **The `track` field of the MotoGP file is not used**: on the day it was
  read it named the wrong circuit for some rounds. `location` is shown.
- **`count` of a races status entry is the races from it on the map now**,
  not every event it holds; `age` is given only for the automatic calendars.
- **A failed round says "trying again in 15 min"**, like the markets, rather
  than a clock time: the engine never writes a time for the user.
- **A file the service now answers "not found" for**: if it was read
  before, its kept copy stays in use and the light says "stale" (changed
  after review: it used to be deleted, and its races vanished). Only a file
  never read (next year's, before it is published) is quietly noted as
  missing.
- **The made-up races open nothing at all**: the open route answers 204 for
  the two races with an open stream and only notes the address for the
  tests. The real YouTube addresses are tested with a recorder in place of
  the browser.
- **A typed row with a start and no length** counts its race as 2 hours.
- **The typed list and the circuits were built empty** and filled when the
  halves were joined (see "Races: joined" below); `tests/engine/test_races.py`
  checks every row of the real files.

Limits that are not faults:

- **"Scheduled now" is not "live"**: a delay, a red flag or a cancelled
  session still shows as on.
- **The states move at most a minute late**: the engine looks at the clock
  every 60 seconds.
- **A typed event without a start time** counts its days in UTC widened by
  12 hours either side, since the track's time zone is not known: its flag
  can turn "weekend" or "done" up to half a day early or late.
- **f1calendar.com's data is kept by volunteers.** If it stops, the seven
  series keep the files already read and the status says they are stale.
- **The turn of the year**: next year's files are first asked within a day
  of New Year (UTC), not at the very minute.

Not verified:

- **A real "not modified" answer (304) from GitHub** was not seen from the
  engine: the pretend "next day" sent the ETag, but GitHub answers the
  engine's compressed requests with a weak ETag, and whether it then answers
  304 was not checked (it would cost one more request; a 200 costs about 10
  kB once a day).
- **The other five series' files** (F3, F1 Academy, Formula E, IndyCar,
  MotoGP) were read only by the research, not by the finished engine; the
  reader is tested on made-up files in their real shape (MotoGP's text
  positions and numbered qualifying sessions included).
- **A session that is really on**: nothing was running on 3 December; the
  first chance is the Abu Dhabi weekend (4 to 6 December).
- **The window's half** was not run by the engine builder.

## Races: the window side (3 December 2026)

What was built: the seventh switch "Races" under Markets (key R), the
chequered-flag markers with their series tag, the four looks (faded
upcoming, bright weekend with a white ring, green pulsing ring "NOW", faded
done with a tick), the hover card, the race form in the details panel
(every session in the PC's own time zone, named; status badge; the Watch
button through the engine's open route only; where the dates come from),
the map note when no race is within 30 days, the credits group and the
bottom strip's "Races" light. The reckoning is in `src/raceslogic.ts`
(18 unit tests, two time zones); `tests/window/races.test.mjs` (12 tests)
runs the page in the Asia/Tokyo time zone.

Decided by the window builder (each can be changed):

- **The race markers lie lowest of everything on the map**, under the news
  circles AND under the cameras (the contract wanted them over the cameras).
  The cameras were already above the news circles, so "under the news, over
  the cameras" was not possible without moving the cameras under the news.
  Cameras only show from zoom 9, so the two rarely meet.
- **"NOW" is added to the tag as " · NOW"** ("F1 · F2 · NOW"), in green.
- **The switch counts races, not markers**: "9" for nine races on eight
  flags; "1 now" counts the races with a session on.
- **The hover card's first line is the event's name; the tag and place are
  under it**, then "When"; a shared marker adds one line per other series.
- **The form's heading is the track's name** (or the event's name when no
  track is known), with the tags and the country under it.
- **The map note sits over the bottom left corner of the map** and adds the
  series tag: "No race in the next 30 days. Next: Test Season Opener (F1),
  Sat 17 Jan".
- **In a window lower than 700 pixels** each switch of the left toolbar puts
  its sign beside its name (the value under both), so that seven switches
  still fit down to 560 pixels high.
- **"Checked 3 Dec 2026"** is added to a typed race's source line only when
  the engine's credit does not already say "checked".

Limits that are not faults:

- **A typed event's days are written as the series gives them**, while a
  session time (if a typed row ever has one) is in the PC's own zone. For
  the seven automatic series this was changed after review: their days are
  the days of their sessions in the PC's own zone, so they agree with the
  rows (before, in Tokyo a Sunday race in Europe could be listed on Monday
  under days that ended on Sunday).
- **The joining dot in the tag is small** (the tag's text is 11 pixels).

Not verified:

- **The window against the engine's finished races**: done when the halves
  were joined (see "Races: joined" below); nothing of the engine's side is
  staged in `races.test.mjs` any more.
- **Changes to older window tests**: seven switches instead of six
  (`cameras`, `markets`, `news`), seven lights instead of six (`cameras`),
  and the races layer left aside in `edge` ("S and P pressed together").
  In the full run `filters` j (the alert banner) failed once and passed
  when run alone.
- **A real race weekend** in the window: Abu Dhabi (4 to 6 December) is the
  first chance.

## Races: joined (3 December 2026)

The two halves were joined and checked together; the engine's answers were
taken as the truth.

What changed when joining:

- **The typed list went in**: 101 events (WEC 9, IMSA 11, GT World Challenge
  Europe 10 and America 7, Intercontinental GT Challenge 5, GT4 European 6,
  NASCAR Cup 38, WRC 15) on 69 tracks and rally towns, all in 2027 (none of
  these series has a race left in December 2026). Every row passes the
  engine's own checks and every row's track is in `circuits.json`. The
  positions come from Wikidata. The helper's notes on each page and choice
  stay private.
- **The races window test answers nothing in the engine's place any more.**
  It listens in only; `POST /api/open` is still answered inside the test, as
  in every window test, so that no tab can open. The late message of test j
  is now the engine's own last message with races, sent again.
- **The map note and the hover card name a typed event's day as the series
  gives it.** A typed event without times starts 12 hours early in the
  engine (its track's time zone is not known), so the note said "Rallye
  Monte-Carlo (WRC), Wed 20 Jan" for a rally that starts on Thursday 21
  January. `next` now carries `first_day` too, and the window names that
  day; the hover card does the same for an event without session times
  ("In 12 days, Thu 21 Jan", "Finished Sun 24 Jan").
- **Joined tags follow the series table**: "F1 · F2", never "F2 · F1" (the
  F2 weekend starts first and was listed first). The same tag shared by two
  series shows once ("GT3", not "GT3 · GT3").

Tried live (3 December 2026, about 22:07 local time), in headless Edge
against the build copy's engine with a scratch data folder, Races only:

- The engine asked `raw.githubusercontent.com` once for each of the 14
  calendar files (7 series, 2026 and 2027): the seven 2026 files were read,
  the seven 2027 ones answered "not found", which is normal today. Nothing
  else was asked, and the page asked nothing outside the PC.
- On the map: one flag "F1 · F2" for the Abu Dhabi weekend (Formula 1 and
  Formula 2, both "weekend"), every session listed in the PC's own time and
  zone (checked against the PC's own clock, session by session). No Watch
  button, since neither series streams free. The credits group showed the
  MIT notice word for word. The light said "answering". The map note
  (shown by handing the page the engine's own message with the races taken
  out, since a real race was on the map) named the next event, the Rallye
  Monte-Carlo.

Open:

- **The Abu Dhabi flag stands in the city centre, about 25 km from the Yas
  Marina circuit.** The calendar data gives that point (all other rounds of
  this season checked against the typed tracks stand within a kilometre of
  their track, except the street races of Formula E and Las Vegas, which are
  not on those tracks). The cure is one row in `circuits.json` for Yas
  Marina with its Wikidata position and `"fix": [["f1", "Abu Dhabi"], ["f2",
  "Abu Dhabi"]]`; it needs one Wikidata look-up, which was not allowed in
  this check. Recommended before the weekend (4 to 6 December).
- **Ten rally towns are the usual ones of recent years**, not read from a
  2027 page (Gap, Umeå, Naivasha, Las Palmas, Toyota, Tartu, Jyväskylä,
  Encarnación, Concepción, Jeddah); Rijeka, Loutraki and Rome come from news
  about 2026. Only Aberdeen and Knoxville were read as 2027 bases. Each
  needs a check against its rally's 2027 guide.
- **IMSA's dates were read from IMSA's release as reposted on midohio.com**
  (imsa.com refused automatic reads); each row names IMSA's own page.
- **Two pages give the Spa 24 Hours different first days** (23 June by the
  Intercontinental GT Challenge, 24 June by GT World Challenge Europe); each
  row keeps its own page's days, and the two share one flag.
- **No typed row has a race start time**: no page published one, so the
  typed series show days only, and their state can turn up to half a day
  early or late.
- **Every typed row says "confirmed"**, also the rallies whose town is
  only the usual one of recent years. Their status is about the dates,
  which come from the series' own published 2027 calendars; the town (where
  the flag stands) is the uncertain part, and the form does not say so.
  Marking them "Provisional" would wrongly say the dates are in doubt. The
  cure is to check each town against its rally's 2027 guide (and IMSA's
  dates against imsa.com itself) before the first race in January.

## Races: after review (3 December 2026)

Found by the review and changed:

- **The days of an automatic event agree with its times.** The form's days
  line ("Tue 1 to Thu 3 Dec") used the world-clock (UTC) days of the
  sessions, while each session row was in the PC's own time, so near
  midnight the two disagreed. Now, for the seven series read from
  f1calendar.com, the days are those of the first and last session in the
  PC's own time zone. The map note's "Next: ..." day does the same: the
  engine sends `first_day` only for a typed event without times.
- **One wrong date in a calendar no longer keeps a race on the map for
  months.** A session more than 10 days from the middle of its round (a
  wrong month or year typed by the volunteers) is left out and named in the
  light's line; a round whose sessions disagree too much to tell is left
  out whole. The longest real round, the Indianapolis 500, spans 12 days
  and stays whole.
- **A calendar read before and now answered "not found" is kept** (see
  above), and the light says "stale" with the reason.
- **A damaged kept calendar file can no longer stop the Races switch**
  from turning on (a file nested thousands of levels deep was the case
  found); it is ignored and asked for again.

Looked at and left as it is:

- **The flags lie under the cameras** (see "Races: the window side"): the
  plan's "under the news circles and over the cameras" cannot both hold,
  because the cameras were already drawn over the news circles.

## Races: track outlines (4 December 2026)

What was built: a click on a race flag now also asks the engine for the
track's outline (`GET /api/races/<id>/track`). When one is found, the map
flies to fit the whole track (zoom 11 to 15) and draws it in the map's ring
colour on a dark edge (on the light map a white one), other pieces thinner,
and a small chequered square on the start/finish line where it is known. A
line at the top of the race form says where the shape comes from, or why
there is none. Esc, another flag, a ship, a plane or a camera chosen, or the
layer switched off take it away. While a ship or plane is tracked, the
camera lets go for the flight and "Center on" brings it back. Shapes: the
f1-circuits file (MIT licence, one commit pinned, downloaded once into the
data folder with its LICENSE.md when Races is first switched on); for other
tracks one OpenStreetMap (Overpass) question the first time a flag is
clicked, kept in the data folder for 180 days; rallies none. A status entry
`race-tracks` carries the credits (the MIT copyright line, with where the
full licence is kept, and "© OpenStreetMap contributors"). A short list of
layout rules in `circuits.json` says where a series races another layout
(see "Fixed after the review" below). docs/ARCHITECTURE.md, "Races", "Track
outlines", is the contract.

Decided while building (on the owner's standing "go with your
recommendations"):

- **No shape, no flight.** When there is no outline (or a rally), the map
  stays where it is and the form says so in one line; flying to a flag at
  zoom 13 with nothing to show would only lose the user's view.
- **The Formula 1 weekend's series are also matched by name.** The real
  2026 calendars put four rounds on the town, not the track (Abu Dhabi 26
  km from Yas Marina, Madrid 9 km, Las Vegas and Shanghai 5 km), so a
  matching by position alone (3 km) missed them. For F1, F2, F3 and F1
  Academy a track within 50 km whose name or place the race names is taken
  too; with that every round of those four series with a real point finds
  its track (checked against the kept 2026 files, offline). Formula E and
  the others are matched by position only, because Formula E races in the
  same towns on other tracks (São Paulo, Miami, Jeddah).
- **OpenStreetMap has no common start/finish tag**, so an outline from it
  has no start mark.
- **A failed download is not retried by itself.** Only a later click asks
  again, at most once every 30 minutes for the same track; the f1-circuits
  file is also tried again when Races is switched on.
- **The outline is drawn under the race markers**, the lowest of all, and
  cannot be pointed at.

Limits that are not faults:

- **Another series at an F1 track gets the Formula 1 layout** (MotoGP at
  Austin, GT3 at Spa, Formula E at Monaco), and the form says "the Formula 1
  layout". Some of them race on a shorter or longer layout. The worst cases
  have a layout rule (NASCAR at Indianapolis, COTA and Watkins Glen, the 24
  Hours of the Nürburgring); IMSA and GT World Challenge America at
  Indianapolis still get the Formula 1 road course of 2000 to 2007, which
  differs from theirs in the infield.
- **Street circuits that OpenStreetMap does not hold as a race track have
  no outline** ("No track outline available."); Bathurst and Macau were not
  checked. The 24 Hours of Le Mans and of the Nürburgring have none on
  purpose (their layout rule says "none"): OpenStreetMap, asked within 3 km,
  holds only the short Bugatti circuit at Le Mans (checked on a real answer
  in the review) and only part of the Nordschleife.
- **Found on the way, not changed (it is the calendar reader's):** the 2026
  files give some rounds the point 0, 0 (all IndyCar rounds, F2 Miami and
  Montréal), which the reader takes as a position, so such a flag would
  stand in the sea off West Africa. None of them is on the map now (they are
  past). For the outlines, a race at 0, 0 is answered "No track outline
  available" without asking anybody. Recommended: the reader should leave a
  round at 0, 0 out (or place it by `circuits.json`) before the 2027 files
  come.
- **The longest loop is a guess.** Where a track complex has several
  layouts and no layout rule names one, the longest closed loop is drawn as
  the track, and it takes every chicane and detour there is; a pit lane is
  never part of it when its name or tags say "pit". With a road course's
  length (a layout rule), small chicanes may be in or out: at Daytona the
  Rolex 24's loop came out without the "Bus Stop" chicane (5.73 km, the
  published length), and MotoGP's Bugatti loop at Le Mans includes the
  long-lap-penalty loop (4.20 km).
- **One NASCAR race may run on another layout than its circuit's rule**:
  the rules are per series and circuit, so if NASCAR's autumn race at
  Charlotte is on the "Roval" again, it is drawn as the oval like the
  Coca-Cola 600. Only Daytona's oval was checked on real OpenStreetMap data;
  at the other ovals, a loop that is not within 12 % of the published length
  gives "No track outline available" rather than another layout.
- **The flag can stand away from its outline** where the calendar puts it
  in the town (Abu Dhabi): the map flies to the outline, and the flag is
  then out of sight.

Tried live (4 December 2026, about 04:10 to 04:30 local time), from the
build copy with a scratch data folder:

- **f1-circuits**: downloaded once (2 requests to `raw.githubusercontent.com`:
  `LICENSE.md`, 1 kB, and `f1-circuits.geojson`, 116 kB, 40 tracks, from the
  pinned commit). The licence reads "Copyright (c) 2019-2025 Tomislav
  Bacinger", as the credits say. Later starts read it from the data folder
  and asked nobody.
- **The Abu Dhabi weekend in headless Edge** (Races only; the 14 calendar
  files read once from `raw.githubusercontent.com` as usual, then kept):
  the F1 · F2 flag clicked, "Track outline on the map: the Formula 1 layout
  of Yas Marina Circuit, from f1-circuits (MIT licence).", the map at zoom
  14.6 with the whole track in view beside the panel, the start mark on the
  start line. The credits group showed the new MIT notice and the
  OpenStreetMap line. The page asked nothing outside the PC.
- **The real window**, opened once from the build copy with the same scratch
  data folder (it asked nobody), showed the same, and was closed.
- **OpenStreetMap was NOT verified live.** Three Overpass questions were sent
  (one more than planned: the first test point for Abu Dhabi was the city
  centre, which the first matching rule did not tie to Yas Marina, so it
  asked OpenStreetMap; that led to the name rule above). All three failed on
  the server's side: two did not answer within 40 seconds and one answered
  "502". Each failure was left alone (no retry). How a real Overpass answer
  is read is tested only on made-up answers in its real shape
  (`tests/engine/test_race_tracks.py`). Recommended: one Daytona click on a
  calmer day, before the Daytona 24 Hours (late January).

Fixed after the review (4 December 2026). The review sent one Overpass
question of its own (Daytona and Le Mans together) and kept the answer
outside the repository; the fixes below were checked offline against it:

- **Le Mans would have drawn the 4 km Bugatti circuit** for the 24 Hours,
  as "the track outline from OpenStreetMap", while these notes said "no
  outline". Now a layout rule says "none" for every series at Le Mans but
  MotoGP, which races the Bugatti circuit (rule 4.185 km: a 4.20 km loop
  is drawn). The 24 Hours of the Nürburgring likewise.
- **NASCAR at Daytona would have got the road course with both chicanes**
  (5.78 km). Now NASCAR's rule takes the oval: of the loops near 4.023 km,
  the one enclosing the most. On the real answer: a 4.02 km loop of the
  ways named "Speedway" alone. The Rolex 24 gets the road course (5.73 km).
  Every NASCAR oval of the typed calendar has its published length.
- **NASCAR at Indianapolis, COTA and Watkins Glen got the Formula 1
  layout** (the Brickyard 400 on the 2000 to 2007 Grand Prix course). A
  layout rule now sends them to OpenStreetMap for their own layout.
- **A very branched answer could crash the loop search** (a chain of about
  1,000 junctions) and then be asked again at every click. The search no
  longer works by recursion (tested with 3,000 junctions), and any answer
  that cannot be worked out counts as a failed question, held back 30
  minutes.
- **One long raceway passing by widened the flight** (a 40 km hill climb
  made the box 44 km wide). The flight now fits the main line and only the
  other pieces' points within 2 km of it; everything is still drawn.
- **A "slow down" (429) from Overpass held back only that track.** Now it
  holds back every Overpass question for 5 minutes, or longer when the
  server says so.
- **A Formula E round placed on the town cost an Overpass question that
  could not find anything.** Such rounds now answer "No track outline
  available" at once; one placed on its circuit by `circuits.json` is
  asked as before.
- **The credits were said to carry "the MIT notice word for word"**: they
  carry the copyright line. The credit now also says that the full licence
  is kept beside the downloaded file (`races\tracks\LICENSE.md`).
- What is kept per OpenStreetMap track is now its ways, not the loop
  picked, so different series at one track share the one question. A file
  of the first kind (only ever written in test runs) is asked again once.

## More news sources (4 December 2026)

Asked by the owner after the topics Closure, Conflict and security and
Other showed 0: "Add more news sources to fill the empty categories".

**Why the three topics showed 0 (found first).** In test mode
(`--source fake`) they could not show anything else: the made-up news held
no item tagged `closure`, `security` or `other` (the contract's own table
said "closure 0, security 0, other 0"). Three made-up items now fill them
(a7 "Other", b4 "Conflict and security", b5 "Closure"; no position, so the
map is unchanged), and the real window in test mode shows every topic with
at least 1 (seen 4 December 2026, picture in `tests/artifacts/sources/`).
With the real feeds, the research of the same day saw the existing press
feeds carry closure, security and plenty of "other" headlines (one feed
alone: 4, 12 and 59), and the US NGA warnings, which fill "Conflict and
security" among the official sources, were not answering on 2 and 3
December. So a screen of the real feeds taken in those days, or within the
first minute after switching News on (alerts come first, the press after),
could show 0 as well. No fault was found in the counts or the filter.

Built:

- **UKMTO security reports** (`ukmto`, OFF at first since 4 Dec 2026: see below) and **EASA
  conflict-zone bulletins** (`easa`, on by default): official, each with
  its credit as the source asks; see docs/ARCHITECTURE.md, "More sources".
- **The Panama Canal Authority's news feed** (`press-pancanal`), OFF until
  the user switches it on: its terms forbid "commercial or lucrative"
  use. Asked at most once an hour (its robots file asks `Crawl-delay: 10`).
- **The opt-in switch** (`news_on`): a new source whose terms allow
  personal use only starts off also for a user who already has a
  `settings.json`. Only the Panama feed is opt-in. The five older
  personal-use feeds (JOC, MarineLink, Seatrade, STAT Times, OilPrice.com)
  stay on by default, as the owner chose; Marine Insight is unchanged.
- **Race flags in the sea.** f1calendar.com's files give some rounds the
  point 0, 0 (every IndyCar 2026 round, F2 Miami and Montreal). Until now
  these rounds would have stood at 0, 0, in the sea off West Africa: the
  old reader took 0, 0 as a real point (only a missing, unreadable or
  out-of-range point left a round out). Such a round now stands on its
  track when its name names a track of `circuits.json` (four IndyCar
  rounds: Long Beach, the Indianapolis 500, Detroit, Road America), else
  it has no flag and is still counted with the races. A missing,
  unreadable or out-of-range point is now treated the same way: the round
  is kept with no point instead of being left out.

Readings (decisions taken on the lead's recommendation; change them if you
disagree):

- **UKMTO is on by default although one line of its terms says "personal
  use".** Line 8 of www.ukmto.org's terms says the website "is maintained
  for your personal use"; line 20 puts its information under the Open
  Government Licence (reuse, also commercial, with the credit), and line
  22 says it offers its information "through feeds to third parties for
  use on websites or other applications". Line 8 is read as being about
  the website. Strictly read, UKMTO would start off like the Panama feed:
  one line, `opt_in = True` in the class in `engine/news/sources/ukmto.py`.
- **A red UKMTO report is a warning (orange banner that goes by itself),
  not severe.** About 20 red reports in two months would otherwise mean a
  red banner every few days.
- **EASA: a circle only where EASA gives a point** (7 of the 16 active
  bulletins on 4 December, a capital or a city); the others name only a
  country and are in the list only. No points were added by hand.
- **EASA's full text (its CSV) is not read.** The JSON gives the dates and
  the countries; the item's button opens EASA's page for the rest.

Found in the live check (one request to each new source from the engine,
scratch data folder, every other news source switched off):

- **UKMTO refuses the engine's own client.** The address answered 200 to a
  plain request by curl (twice, 4 December 2026), but the engine's client
  (aiohttp, with the same name and headers) got HTTP 403 and Cloudflare's
  "Attention Required!" page: the service's front door blocks it by the
  kind of program, not by anything the engine sends. As the plan says, the
  page's own client is NOT imitated and no way round the block is tried:
  the UKMTO light shows "the service answered HTTP 403; trying again in
  15 min" (then waiting longer each time, up to 6 hours), and everything
  else carries on. **So UKMTO's reports do not reach Planeteer - MAATS
  today.** What would change it: UKMTO letting the app through (asking
  them), or the owner switching the source off (Settings, News) to quiet
  its light. The reader itself was checked against the real answer as
  fetched once by curl (79 incidents, 5 of them in the last 7 days, all
  read, each with its position). **Open for the lead or the owner:**
  DECIDED (4 Dec 2026, the lead on the owner's standing "go with your
  recommendations"): UKMTO now starts off (`opt_in = True`), so nobody sees
  a permanent red light; its Settings note says why and that switching it
  on tries again. `opt_in` now means "starts off": personal-use terms, or
  a host that refuses the app. Asking UKMTO to let the app in is the
  owner's choice.
- **EASA answered**: 16 bulletins, 7 on the map, each "Airspace advice for
  airlines: <area> (EASA)", severity 1, symbol `security`, the credit as
  EASA asks. Every bulletin is tagged `security` and `air` (as planned),
  so all 16 count under the topic "Air cargo" too, although they are
  airspace advice, not cargo news; someone who ticks only "Air cargo"
  gets them. Open for the lead: keep it, tag EASA `security` only, or
  rename the topic (for example "Air cargo and airspace").
- **The Panama feed answered** (switched on through `news_on`): 1 headline
  of the last week ("The Panama Canal Announces Draft Adjustment ...").
  It has no circle and no place: the headline rule leaves out a place
  that "announces" (the authority speaking, not a spot on the map), and a
  draft cut is no closure by the topic words. That is the honest outcome.

Not verified:

- UKMTO through the engine (refused, above); so also its `If-Modified-Since`
  answer, a real hijack report, and whether its times ever come without
  "Z" (all read the same way in the tests).
- EASA's ETag answer (304) from the real service; a bulletin whose
  valid-until day passes while held.
- The Panama feed's 304 answer.
- That every IndyCar round named after a track is placed right: the four
  matched were checked by name against circuits.json; the other fourteen
  of 2026 (St. Petersburg, Arlington, Barber, the Indianapolis road course,
  Gateway, Mid-Ohio, Nashville, Portland, Markham, Washington, Milwaukee,
  Monterey and two named only after sponsors) have no flag. Their names do
  not name a track circuits.json holds (Barber and Gateway are in it, but
  the round names do not say so); a `fix` row per round would place them.
- The terms of NGA, gCaptain, Splash247, The Maritime Executive and Air
  Cargo News (no page exists or none was found; unchanged).

Left out, with the reason (each read on 4 December 2026): FAA flight
restrictions (mostly US stadium, VIP and security rings), ReliefWeb (an
approved app name needed; its robots file disallows the API), US MARAD and
the US Coast Guard (they refuse programs), the Suez Canal Authority (web
pages only, no terms), the Panama Canal's Advisories to Shipping (PDF
files only), NGA's piracy database (under maintenance), GDELT (as decided
before), and every new trade publisher looked at (terms, robots files,
paywalls or blocks).

## Map library, round 1: the street maps (4 December 2026)

Settings → Data → Map library, built to docs/ARCHITECTURE.md, "Map
library". What was and was not tried:

- **No real map was downloaded by a button.** Every download in the tests
  is a tiny made-up pack, from a stand-in build host on this PC through a
  stand-in pmtiles script. The real path was tried only this far: the
  Protomaps build list was read once (newest build 20261203), `pmtiles
  verify` was run on the real 15 MB test pack and, read only, on the
  installed 8 GB map (0.3 s: the Checking step costs nothing), and the
  Library was opened against the installed map through a junction, in
  headless Edge and once in the real window. The first real download by a
  button (try the 534 MB "Basic" first) is still to be watched by hand.
- **The real pmtiles progress bar was not seen by the new reader.** The
  tool turns pmtiles' "done/total" pair into bytes (any units, scaled to the
  measured size) and falls back on its percent; the pattern is the one the
  tool already used for its 15-second lines, and both forms ("1.7/3.8 GB"
  and "1.7 GB/3.8 GB") are tested. If the bar shows no pair, the bytes come
  from the percent (1 % steps: 80 MB on the 8 GB map).
- **A street map cannot pause or resume** (pmtiles extract has no way to):
  Cancel throws away what arrived, and a dropped connection or sleep near
  the end means starting again. The Cancel question says so. Pause and
  Resume come with the first whole-file map (round 3).
- **The sizes on the buttons are the catalogue's** (measured 3 December
  2026). The tool measures again before it downloads, and the progress bar
  uses that figure; the button is not updated by it.
- **The free-space rule uses the catalogue's size** before the start, and
  the measured size inside the tool. A map that grew past the rule between
  the two is refused by the tool with its own sentence.
- **Removing the map in use**: the page is told first and draws the next
  street map (or the plain background), then the file goes after 1 s. If
  Windows still holds it after 2 s more, it is removed at the next start
  ("Removed when Planeteer - MAATS next starts"); that path is tested with a
  made-up lock, not a real one.
- **A packs folder that is a link or junction** (a folder on another disk):
  downloads work, but Remove refuses ("remove it by hand"), and the
  clean-up of a left-over `.part` at start is skipped. This is the storage
  rule "never delete through a link".
- **Old maps stay until removed.** Downloading a sharper map does not
  remove the one before; its row then says "Not used: a sharper street map
  is installed", and both need disk space during the download.
- **The made-up job (`--source fake`) writes nothing**, and its rows show
  what really is in the packs folder. The window test puts a tiny made-up
  map in place while the made-up job runs, to see a new map used without a
  reload.
- **A pack that is not a street map** (a picture map, or one cut by hand at
  another zoom) is listed under the rows and never removed from the panel.
- **Pictures**: `tests/artifacts/maplib/` (the library, a download in
  progress, the two questions, an installed map; `live-*` against the
  installed map; `real-window-library` from the real window).
- **Fixed after review** (each with a test): two Download presses at the
  same moment started two downloads, and the second could be neither
  cancelled nor ended with the app; on a new PC the fonts came after the
  map, so a failure or a Cancel there spoke of a map that was in fact
  installed (they now come first); failures were Python errors ("<urlopen
  error [WinError 10061] ...>"), now plain sentences (no internet, an HTTP
  error, a full disk, a damaged map); a Cancel while Measuring or Checking
  left pmtiles running; the keyboard focus fell to the page after Download
  and after Cancel; the bar and the repeated buttons had no names for a
  screen reader; removing the only street map did not say the map would go
  blank; a second Remove during a removal was told "removed at the next
  start".
- **The plain failure sentences were tried with stand-ins only**: a closed
  port on this PC for "no internet", and stand-ins that answer 404, report a
  full disk or write a damaged file. pmtiles' own wording for a full disk
  or a lost connection is matched by a few phrases ("not enough space on
  the disk", "no such host", "connection reset" ...); anything else it says
  falls back to "the download stopped before the end".
- **A Cancel in the last instant** (after the map was put in place) keeps
  the map and says "Cancelled too late: the map was already installed, so it
  is kept." The window of time is the rename itself; it is tested with a
  stand-in tool, never seen with a real one.

## Map library, round 2: Terrain (4 December 2026)

The Landscape group (three terrain maps from Mapterhorn) and the Terrain
look, built to docs/ARCHITECTURE.md, "Terrain". What was and was not tried:

- **CONTOUR LINES ARE NOT DRAWN BY maplibre-contour.** The plan named that
  library, but it is not in the project, and this round added no copy of
  it. The contour lines are the project's own small code on the same plan
  (marching squares over the terrain map's heights, written as vector tiles
  for MapLibre: `src/contourlogic.ts`, about 400 lines with its tests). It
  draws 500, 200 and 100 m lines with labelled index lines, and it is
  tested on made-up hills, but it has never seen a real mountain. Adding
  maplibre-contour later, pinned, would be a choice for the owner.
- **No real terrain map was downloaded.** The real path was tried this far:
  Mapterhorn's world file was asked once for its first 127 bytes (a PMTiles
  file of WebP tiles, zoom 0 to 12, dated 11 September 2026: the tool's
  first step accepts it for all three sizes). Every cut in the tests comes
  from a stand-in on this PC through the stand-in pmtiles. The first real
  download (try the 904 MB "Terrain, small" first) is still to be watched by
  hand, and with it the real look: hillshade, colours and contours on real
  WebP tiles, which no test has drawn. The made-up terrain map is PNG.
- **The contour lines cost time in the worker, not on the screen.** In
  headless Edge and in the real window, a contour tile took 80 to 170 ms on
  average to make (the slowest about 280 ms, the first ones slower: they
  also read the map's header), in the contour worker. The frames while
  panning with hillshade, colours and contours on stayed at a median of
  10 ms (the same as the Light look), 99 % under 11 ms. On a real map with
  many more lines per tile, the lines may arrive a moment after the shading;
  measured on made-up cones only.
- **The contour worker has its own policy**: the engine sends
  `contour-worker.js` with `default-src 'none'; connect-src 'self'`. The
  page's policy is unchanged (no `blob:`). MapLibre's own worker has no
  policy of its own, as before.
- **If the worker cannot start**, the lines are made on the page's own
  thread (the console says so once). That way was written, but never
  needed in a test: the worker always started, in headless Edge and in the
  real window.
- **Terrain needs a street map**: the terrain rows say "Needs a street map
  first" until one is installed (the names and borders on top come from
  it). A terrain map installed without one is kept and used later.
- **The seams of the made-up map**: the made-up land ends in a straight
  cliff from 180 m to the sea, which shows as a thin shaded line in the
  pictures. It is the test map's, not the look's.
- **The height colours start at sea level and stop at 5,000 m**; anything
  below -50 m is not coloured. Mapterhorn has no sea floor, so the sea is
  the street map's flat blue.
- **The fallback is said once per page life, so again at each start**:
  with Terrain chosen and no terrain map, the map shows Operations and the
  toolbar says "The Terrain map is not installed: showing Operations." for
  8 seconds (and the Display tab says it too). The saved choice stays
  Terrain, so a terrain map that comes back is drawn again without asking;
  the price is that the line comes back at every start until another look
  is picked or a terrain map is installed. The plan allows only the two
  switches as new settings, so nothing remembers that it was said. Saying
  it only once in all would need a third setting: the owner's choice.
- **Review fixes (same day)**:
  - A terrain map with a good header but tiles that cannot be read used to
    draw a plain light map and say nothing. Now, after 4 failed tiles of the
    terrain map in use, the toolbar says once "The Terrain map looks
    damaged: remove it in Data → Map library and download it again."
    Tried with a made-up map whose tiles are garbage.
  - A street map copied by hand under a terrain name (say
    `terrain-z9.pmtiles`, vector tiles) used to become the street map when
    it was the deepest. A vector file named after a catalogue entry that is
    not a street map is now "other", never drawn.
  - A contour tile the map gives up (while panning) is now given up in the
    worker too, and the worker makes at most 6 tiles at once: a tile given
    up before its turn is never read or drawn.
  - If the contour worker cannot start, Terrain is now drawn without
    contour lines and the toolbar says once "Contour lines cannot be drawn
    on this PC: Terrain is shown without them." They used to be made on the
    page's own thread instead, which at these speeds would have stalled the
    map while panning. Tried by answering the worker's file with 404.
  - A unit test now covers a hill on the 180° line: the last tile of a row
    takes its neighbour from x = 0, and the lines meet.
- **A contour tile can take up to about 1 s** while the map pans fast with
  everything on (the review measured 415 to 544 ms on average, the slowest
  1,004 ms, on a made-up map with 512-pixel tiles; after the fixes above, 380
  to 500 ms on average and the slowest about 900 ms in the same trial). Most
  of it is reading the height tiles from the engine and decoding them, not
  drawing the lines (7 to 51 ms). The frames stay at 10 ms: only the lines
  arrive late.
- **A test was changed for a race it lost**: `maplib.test.mjs` checked the
  "Opened in your browser." line at the very moment the test saw the
  request, before the page had the answer; it now waits for the line. The
  Map library draws twice as many rows now, which made the race show.
  `markets.test.mjs` checked that every toolbar button is in sight, and
  counted the hidden Terrain button as covered; it now leaves hidden
  buttons out. `settings.test.mjs` also lists the fifth look.
- **Pictures**: `tests/artifacts/terrain/` (the library's Landscape group,
  Display with and without a terrain map, the look at two zooms, the
  switches, the credits, the fallback; `live-*` from the live check and
  `real-window-terrain` from the real window, all on the made-up map).

## Place search (4 December 2026)

The search box also finds places from the place lists on this PC, and reads
typed positions (`docs/ARCHITECTURE.md`, "Place search"). Nothing is asked
online for it.

- **Your place file needs one rebuild for two things.** The file on this PC
  was built on 2 December, before the build wrote airports' codes and seas'
  outlines. It works as it is, but until it is rebuilt an airport is found
  by its four-letter ICAO code and its name, not by its three-letter IATA
  code ("LHR" finds nothing, "EGLL" finds Heathrow), and a sea is shown at
  its middle at a fixed zoom instead of fitted to its outline. Worse than
  "nothing": a code like "LAX" then lists towns whose names start with LAX
  (Laxmangarh, Laxou ...; before the fixer's change Lahti, Finland, by one
  of its other names), and Enter flies to the first. Since the fixer's
  change the line under the box says so for any three-letter text: "Airport
  codes such as LAX need newer place lists: Settings > Data, Update place
  lists". The fix needs
  no internet: Settings, Data, **Update place lists**, or
  `.venv\Scripts\python.exe tools\get_places.py --build-only` (16 s on a
  scratch copy, 72.3 MB). It was NOT run on your PC by this round.
- **Speed, measured.** Engine alone, on scratch copies of your file (71 MB,
  690,000 names; read-only): 51 typical searches took 1.7 ms in the middle
  and 4 ms at most (two letters: at most 3.9 ms); on the rebuilt copy 2.7
  ms and 6.6 ms (two letters 5.7 ms). Through the engine from the page
  (headless Edge, `--source none`): 7 to 7.5 ms in the middle, 13 to 18 ms
  at most. With a made-up list of 356,000 names (the engine test): 2.8 ms
  in the middle, 12 ms at most. The index of notable places that keeps
  short searches fast is made in a thread at start (0.5 to 1.1 s); during
  that first second one or two letters find only exact names and codes.
  The ship-and-plane part of a search can take about 40 ms in its worst
  case (see "Search, alerts and sinking ships: the engine side"), so a
  two-letter search with 17,000 craft held stays under 50 ms, with little
  room.
- **Gaps in the lists.** Natural Earth's 294 sea areas lack some straits
  ships pass every day (Hormuz, Dover Strait): the 45 straits, canals and
  capes the news already knows (`engine/data/places.json`) fill in, with
  the downloaded lists only, and are flown to at a fixed zoom (no outline).
  The sea, strait and bay names of the map pack (the research's idea) are
  not read yet. Regions ("Texas", "Uusimaa") are not searched; after a
  comma a region narrows the list ("Portland, ME", "Paris, Texas"), but a
  Canadian province only by its name ("Victoria, British Columbia", not
  "Victoria, BC": GeoNames gives Canada's regions digits). Countries
  are found only when Natural Earth has their outline (237 of 250).
  French and other own names of straits are missing too: "la manche" and
  "pas de calais" find nothing, "Aalesund" misses Ålesund (written with Å).
- **Towns are found by the start of a name, not by a later word.**
  "janeiro" does not find Rio de Janeiro (its other spellings often help).
  Seas, ports, airports with scheduled-size runways and countries are found
  by a later word too ("heathrow" finds London Heathrow Airport).
- **Other spellings.** GeoNames gives many places other names, some odd
  ("Victoria" is one of Hong Kong's, "Moscow" one of Dalton, Ohio's). Since
  the fixer's change a place found only by another name comes after every
  place of that name, its row says which ("City · Hong Kong · also called
  Victoria") and its name is not in the accent colour; for one to three
  letters the start of another name is not offered ("xx" listed Oslo and
  Ottawa). Such rows still fill the list when few places have the name
  ("Peking" gives Beijing, then Kosciusko, Mississippi, both "also called
  Peking"). Places are never more than 8.
- **Codes that are words.** "sea" lists Seattle-Tacoma airport first (its
  code is SEA); a smaller airport's code ranks as a plain name, so "usa"
  gives the United States first. Four digits are never an airport code (it
  is how an MMSI starts).
- **A country's view is where its towns are.** France without its overseas
  departments, the United States without Alaska and Hawaii, Portugal
  without the Azores; also, as a price, Malaysia without Borneo and Russia
  without Kaliningrad (far parts with fewer than 15 % of the towns). A
  country with fewer than 20 towns keeps Natural Earth's outline box.
- **A typed position is one row and nothing else is searched with it.** Two
  whole numbers ("12 34", "1-2") are never a position, nor a call sign's
  shape with no space ("N1E2"); a ship called "N 1 E 2" would be read as
  one. A position is said to be near the biggest city within 15 km (London,
  not the borough of Lambeth), else the nearest town.
- **Ports of one name.** A port's region is that of the nearest town
  within 30 km ("Portland · Port · Maine, United States"); a port with no
  town that near shows its country only. Two names of one harbour where one
  is the other with more letters ("Antwerp", "Antwerpen") are one row; other
  pairs may still show twice.
- **A found place goes by itself** (CHANGED 4 December 2026, the owner:
  "after searching for djibouti, the ping on the map wont go away"): its
  dot and name stay 20 s after the 6 s ping, fade out in 1.5 s and go. Esc,
  a click on the map, opening the search box, or choosing a ship, a news
  item's "Show on map", a race or a camera puts it away at once. A ship's
  destination is not timed (unchanged). Not verified: whether 20 s suits
  the owner; it is one number, `PLACE_STAY_MS` in `src/placelogic.ts`.
- **Text in other letters** ("東京", "Москва") finds nothing: the line under
  the box says that names are searched in Latin letters.
- **At 1366 by 768 and at 1920 by 1080** the eighth row of a long list is
  cut by the list's height; the list scrolls.
- **Not verified:** a real screen reader. The headings are words with
  `role="presentation"` and each option is described by its heading
  (`aria-describedby`); the note about missing place lists is in the
  status line (`role="status"`). Checked only in the browser's
  accessibility tree. Checked by eye: the list at
  1366 by 768 and at 1000 by 560 with the real lists ("san jose", "lon"):
  every row inside the box, nothing cut, no sideways scroll.

## Letters on the map (4 December 2026)

The rule is in docs/ARCHITECTURE.md, "Rendering rules", "Letters on the map".

- **The cause** of "Djibouti" drawn as "D", a stray mark and an "I": deck.gl
  9.4.2 and the letter-drawing library it uses (@mapbox/tiny-sdf 2.3.0)
  disagreed on how wide a letter's room is. A "j" (ink starting left of
  the pen) spilled into the "k" beside it in deck.gl's shared picture of
  letters and the "k" was drawn over it; "y" and "z", "0" and "/" too.
  Ships' names share that picture, but are in capitals, which hid it. Fixed
  by our own renderer for every outlined label (`src/glyphs.ts`); not by
  pinning another tiny-sdf, which is deck.gl's own dependency.
- **`@mapbox/tiny-sdf` is imported directly** though `window/package.json`
  does not list it: it comes with `@deck.gl/layers` (so the renderer uses
  exactly the version deck.gl uses). Should an upgrade of deck.gl drop it,
  the build fails loudly.
- **deck.gl's `_getFontRenderer`** is an underscored (less settled) prop of
  TextLayer. A deck.gl upgrade must be checked with placesearch "l", which
  reads the picture of letters back.
- **A letter whose ink reaches left of the pen** ("j") stands at the
  pen with a little more room after it: its tail no longer tucks under the
  letter before. At label size that is about one pixel.
- **Right-to-left and joined writing** (Arabic, Hebrew, the Indian scripts,
  emoji) is drawn only for the place on show, as one picture; ships' names,
  race tags and the line's words are ASCII. The place lists' names are in
  Latin letters almost always: in a scratch copy of the owner's real lists
  (4 December 2026), 5 of 268,294 names need the picture; 44,934 carry
  accents and are drawn letter by letter. Djibouti's own name there is plain
  "Djibouti": the fault was the drawing, not the name.
- **Not verified:** a letter no font of the PC has (it shows as an empty
  box, as on any page), and names longer than about 70 letters in the
  picture form (drawn, not checked by eye). Checked by eye: the made-up
  names of placesearch "l" and "m" (screenshots in
  `tests/artifacts/placesearch/`, `l-name-*.png`, `m-picture-*.png`).
- **Small accents and hyphens are faint at 100 % screen scale** (reviewed 4
  December 2026, 23 names checked by eye): the acute of "ó", "ń", "í" and
  the hyphen of "Œuf-en-Ternois" are thin, about one pixel, at label size.
  They are there and sharp at 300 %. deck.gl's own drawing gives exactly the
  same strokes (compared side by side): it is how outlined letters look
  this small, not the new renderer. Not changed.
- **Picture names look a little bolder** than names drawn letter by letter
  (Arabic, Hebrew, Devanagari, Thai): the browser's halo round them is
  slightly heavier. Same size, same box, same place.

## Plane filters (4 December 2026)

The contract and the measurements are in docs/ARCHITECTURE.md, "Plane
filters". Limits that are not faults:

- **Airline names cover most flights, not all.** In about 30 s of the live
  feed round London, 530 of the 630 flights with an airline code (84 in 100)
  had a name. The list comes from Wikidata (public domain) and Wikidata does
  not know every code: "NAX" (Norwegian), "SHT" (British Airways' shuttle
  flights) and a few small operators show as "NAX (name not in the list)".
  A code that several living airlines carry in Wikidata goes to the oldest
  entry (Lufthansa, not Lufthansa Regional). A name may be out of date after
  an airline renames itself. `tools/make_airlines.py` builds the list again;
  the app itself never asks Wikidata.
- **"Private or unknown" is more than private planes.** Every callsign that
  is not three letters and a flight number lands there: registrations
  ("GABCD", "N964NK"), and military and police crews' words ("SAVAGE92",
  "BTNIA12"). A plane that changes to such a callsign moves there at once;
  one that stops sending a callsign keeps the airline its last one named
  (fixed after review, 4 Dec: before, a plane that went from "BAW123" to
  "GEUPA" stayed under British Airways).
- **Cargo is known only for some airlines.** "Cargo airline" means the
  airline is filed as a cargo airline in Wikidata (48 of them: FedEx and UPS
  yes, Cargolux and Atlas Air not). Freight flown by a passenger airline, or
  by an all-cargo airline Wikidata does not file so, is "Airliner". 4 of 779
  live planes were "cargo".
- **Country is the radio address's country, not the registration.** Each
  country hands out its own block of addresses; a plane keeps its address
  when it is leased abroad but usually not when it is re-registered.
  Territories that their state serves from its own block read as that state:
  Bermuda, the Cayman Islands, the Isle of Man and Guernsey as the United
  Kingdom, Hong Kong and Macao as China. The table is hand-written from ICAO
  Annex 10; a newer allocation not in it reads "Not known".
- **The type families know about 380 type codes.** A code not in
  `plane_types.txt` is under "Other types" (24 of 779 live planes). Military
  helicopters are under "Military", not "Helicopters", in the Type tab; the
  Kind tab calls them "Military" too.
- **A type code never seen before passes an "except" rule**, as a new flag
  does for ships: unticking "Other types" hides the codes held at that
  moment, not one that arrives later.
- **Kind "Military" is large in a live view**, because the world-wide
  military list is held as well as the planes round the view (129 of 779).
- **Altitude is the pressure altitude the plane sends.** A plane in the air
  that reports exactly 0 ft counts as "On the ground" (2 of 677 in the
  measured minute); one that sends no altitude is "Altitude not known".
- **The message grew.** The four facts add about 31 bytes a plane with the
  made-up fleet (+36%), about 35 live: the whole picture of 10,000 planes is
  about 1.2 MB instead of 0.86 MB.
- **The ships' line over the map now also shows while the panel is open on
  its Planes side** (and the planes' line while it is open on Ships): each
  line hides only while its own side is in front.
- **Settings** still has a line and a button for the ship filter only.
- **Fixed after review (4 Dec):** in the Type tab, a code of "Other types"
  that took another's place (one plane changing ZZZ1 to ZZZ2, or one code
  leaving as another arrives) could keep the old code's words and value
  with the new one's count, and a tick then changed the wrong code. The
  list is now built again whenever its codes change. "Not reported" lost
  its "+" (it opened one row saying the same thing). With the made-up fleet
  the Airline line no longer says "Names from Wikidata".
- **The window tests share a data folder.** `planefilters.test.mjs` now
  runs in a scratch data folder of its own, but a dozen older window test
  files still delete or rewrite the shared `tests\data\settings.json`, so
  two suites run at the same moment can still upset each other's saved
  filter. Not changed in this round.
- **Not verified:** a real screen reader on the side switch (a tab list
  above the choice tabs); the live feed in the real window (it was opened
  once with the made-up fleet); live areas other than London.

## Weather maps (4 December 2026)

Round W1: temperature and rain forecast maps from NOAA GFS (see
docs/ARCHITECTURE.md, "Weather maps"). Built and tried with the engine's
made-up fields and, once, with NOAA's real forecast.

- **No new Python package.** The plan named numpy and gribberish (about
  53 MB). They are not in the engine's environment, and this round was not
  to install anything into it, so the engine reads the two GRIB2 fields
  with its own small decoder (`engine/grib2.py`, plain Python, about 0.3 s a
  field) and draws the tiles with Python's own zlib (5 to 20 ms a tile). If
  NOAA ever packs these fields another way (JPEG 2000, template 5.40, as GFS
  did years ago), the decoder refuses it, that time is not asked for again
  for that run, and the card says "NOAA sent this time in a form this app
  cannot read"; numpy and a GRIB library would then be the way out. A field
  damaged on the way but of the right size is treated the same way: it is
  fetched again only with the next run (about 6 hours), not at every try.
- **Only the GFS world grid of 0.25 degrees is accepted**, and only the two
  fields by their `.idx` names (`TMP:2 m above ground`, `PRATE:surface`,
  the rate at that moment). A change of NOAA's file names or paths stops the
  maps with a plain error; the saved runs still show.
- **The slider fetches each step it stops on**, one field of about 0.7 to
  0.9 MB. Dragging over all 16 steps of one run fetches about 13 MB. Nothing
  is fetched in advance.
- **Pixels are worked out between forecast points** (one point every 28 km
  or so): close in, beyond zoom 5, the map enlarges the zoom-5 pictures, so
  a coastline does not cut the colours sharply. Rain under 0.1 mm/h is not
  drawn, and light rain is half see-through.
- **"Now" is the 3-hour step nearest the present** of a run 5 to 11 hours
  old, so a map labelled "now" may be for up to 90 minutes earlier or later.
- **"Rain" is all that falls**, snow counted as the water it melts to (GFS's
  precipitation rate): the card says "Rain and snow forecast", but the
  switch is still called "Rain" for room. Rain and snow are not told apart.
- **A time NOAA has not published yet** shows no picture, and the card says
  so and when it asks again (5, 10, 20, then every 30 minutes); the other
  times work meanwhile.
- **The NOAA credit is not in the bottom strip**: it is on the weather map's
  card (always in sight while a map is drawn) and in the credits panel. In
  the strip, beside the Map and Terrain credits, even "NOAA GFS" cut every
  source light to a few letters at 1366 x 768 on Terrain. If the card is
  ever made foldable, the credit must move back to the strip.
- **On the Light look the country names turn dark grey** while a weather map
  is on (their own pale grey vanished over the cyans and greens); they get
  their grey back when it goes. The other looks keep their names as they are.
  (The Light look was taken out in 0.3.26; on the Satellite look, past the
  fade, the same pale names are not darkened: see "Satellite (round SAT)".)
- **The forecasts folder** is a few MB as a rule, about 76 MB at the very
  most (every time of both maps looked at, for two runs; about 96 MB with
  the wind, since round W2).
- **The made-up fields of `--source fake`** are smooth stripes and bands that
  drift east; they look nothing like weather, on purpose.
- **The right toolbar is full at 1000 x 560** with all five looks and the two
  switches; a note under the looks ("The Terrain map is not installed") then
  makes it scroll a little. (Since 4 December 2026 the Maps button stands
  there too, and the toolbar still fits: see "The Maps button" below.)
- **Built since (round W2, 6 December 2026):** wind and the rain radar; see
  "Wind and rain radar" below. The "Now / +3 h / +24 h" buttons first
  thought of became one slider from now to +48 h in 3-hour steps, which
  holds all three.
- **Not verified:** a whole day with a map on (runs changing over, "now"
  moving on), and NOAA answering 429 or 503 for real (only the stand-in's
  were tried). The live check made eight requests to NOAA in all (three
  `.idx` files and five byte ranges).

## The Maps button, and the race calendar's log (4 December 2026)

The owner asked for "a button to view and download maps on the right
toolbar, under map styles" (see docs/ARCHITECTURE.md, "The Maps button").

- **To fit at 1000 x 560**, below 640 px high the Maps button and the "No
  map installed" note put their sign beside their words, and the looks'
  swatches are a little lower (1.35rem). Measured: 17 px to spare with five
  looks, 20 px with no map. The 8-second fallback line under the looks
  still makes the toolbar scroll there, as before. A terrain map installed
  without any street map (only possible by hand) shows five looks AND the
  note: about 25 px too many at 1000 x 560, so the toolbar scrolls then.
- **The dot is learnt by asking**, not told: the engine sends no message
  when a download starts or moves on, so the page asks every 2 seconds while
  one runs (every second while the Map library is open). A download started
  by `tools\get_pack.py` by hand is not a job of the engine and is not
  marked.
- **The Maps button never closes Settings**; Esc, the gear, `,` and ✕ do.
- **The race calendar's log** now says the rounds without a place in one
  line per calendar file ("race calendar f1calendar indycar 2026: 14 rounds
  without a place are listed but not on the map") instead of one line per
  round. The line comes again each time the files are read afresh (the
  start, once the circuits are known, and a fetch that changed a file).
- **`weathermaps.test.mjs` j is flaky** (seen on 4 December 2026 around
  20:00 UTC, with and without this change: 3 of 4 runs of the code before
  it failed): test c switches the temperature map on with H and at once off,
  and pictures still on their way get a 404 once the engine has switched
  the layer off; j then finds those 404s among the page's errors. Not
  touched here.

## Installing, round 1: a zip that installs (4 December 2026)

Built to docs/ARCHITECTURE.md, "Installing": the release zip, the installer
and the uninstaller, the version in one place, the log file and the message
boxes. What was and was not tried:

- **Nothing is published.** No tag, no release, nothing pushed. The README's
  "Download and install" section says "Coming with the first release": its
  link answers "not found" until the first release exists, so that section
  should go public together with (or after) the first release.
- **Built later**: asking GitHub about a newer version, the line saying one
  is available and the GitHub workflows came in round 2, the one-button
  update in round 3 (both below). Downloading the new zip and running
  Install again still works too (it replaces the program and keeps maps,
  settings and keys; tested).
- **Python 3.14 was tried first, and chosen.** The whole engine test suite
  (1,927 tests) passed on python.org's own Python 3.14.10 (the very
  "embeddable" package the zip carries, with the same packages), run from a
  fresh copy of the code with no built page and no test map: so the suite
  needs nothing that only this PC has. 3.12 gets no more Windows builds from
  python.org (its last, 3.12.10, carries an OpenSSL of February 2025); 3.14
  gets fixes until about October 2027. The developer copy keeps working on
  3.12.
- **Tried in a scratch folder only**: the zip was built on this PC (16.0 MB;
  534 files, 36.3 MB unpacked), unpacked, installed with Install.cmd into a
  scratch "Programs" folder with a scratch Start menu, desktop and a
  throwaway registry key (2 seconds), started once from the installed
  `Planeteer-MAATS.exe` with its window hidden and the data folder in scratch
  (the page was up in 1.5 s; 10 s in all for a first start, which also
  writes Python's compiled files: 39.4 MB installed afterwards), and
  uninstalled (program, shortcuts gone; data kept). The real
  `%LOCALAPPDATA%\Programs`, Start menu, desktop, Settings > Apps and
  `%LOCALAPPDATA%\MAATS` were never touched.
- **Not tried by hand**: double-clicking Install in Explorer (it was started
  through cmd, the same line), the visible window with its icon in the
  title bar and taskbar, starting from the Start menu entry, the entry in
  Windows' Settings > Apps and its Uninstall button (the entry was written
  to a throwaway key and checked there), and what Windows says about a zip
  downloaded with a browser (SmartScreen's "Windows protected your PC").
  These are the owner's first checks of the first release.
- **Smart App Control and code signing.** Nothing in the zip is signed by
  us; Python's own files are signed by the Python Software Foundation, the
  packages' compiled parts (aiohttp, cffi, pythonnet and others) are not
  signed at all. On a Windows 11 PC with Smart App Control on, the window
  can then not open, and the app says so in a box naming Smart App Control.
  Not tried: it is off on this PC. Only code signing would fix it (a paid
  certificate, or a free programme for open-source projects): the owner's
  decision, not taken now. The map tool `pmtiles.exe` that the app
  downloads for a map is not signed either, so Smart App Control may also
  stop map downloads; the download then fails with the tool's error.
- **The message boxes were tried with stand-ins**, not by breaking a real
  install: no WebView2, a window whose parts do not load (also after "try
  anyway" on the WebView2 box, when the box names WebView2 rather than
  Smart App Control), a background part that does not come up, an error at
  start. All but the WebView2 box name the log file (that one offers OK or
  Cancel instead). The installer's "WebView2 is missing" path was run for
  real with a registry key that does not exist.
- **Fixed after the review of this round**: (1) the installed app opened a
  black console window for each start of the map tool `pmtiles.exe`, one
  of them open for the whole map download (closing it stopped the
  download); it now starts with no window, tested for real with a
  windowless Python. (2) Uninstall removed the shortcuts and the Settings >
  Apps entry before the folder, so a folder still in use left nothing to
  uninstall with and blocked the next Install; it now moves the folder
  aside first and changes nothing when that fails, and Install takes over
  an empty leftover folder. Uninstall also failed every time when started
  from inside the program folder (its own current folder held it); fixed.
  (3) Install over a folder in use ended in a red PowerShell error and a
  window that closed at once; it now says what to do in plain words. (4)
  Install and uninstall replaced or removed any shortcut named "Planeteer -
  MAATS", also one set up by hand for a developer copy (the owner's
  desktop has one); now they touch only shortcuts that open the installed
  copy. (5) Twelve page packages and proxy_tools shipped without their
  licence texts; the texts are now kept in `window/licences/` and
  `tools/licences/` (copied from each project's repository) and a missing
  one stops the build. (6) The zip's dates were the commit time in this
  PC's time zone; they are now in UTC.
- **proxy_tools' licence**: its PyPI page names MIT, but the licence file in
  its repository is a BSD text (it builds on code by Armin Ronacher); the
  repository's file is what ships. That file ends with a stray line copied
  from the MIT text; it is kept word for word.
- **The zip is the same bytes when built again with the same Python** (on
  this PC: checked). A zip built on GitHub's machines (round 3) may differ
  byte for byte even from the same files, because another Python's zlib
  can pack differently; the dates and the "made on Windows" mark no longer
  differ.
- **Pinning the running window to the taskbar** was not tried. The window
  belongs to `Planeteer-MAATS.exe`, which Windows should match to the Start
  menu entry (same program); if a pin ever starts Python without the app,
  pin the Start menu entry instead.
- **The installer copies, then swaps the folder** (copy beside, rename the
  old one away, rename the new one in, remove the old one). Since round 3
  this is done by the one-button update's own swap code (`updater.py
  install`, run by the zip's own Python). Its "the app is open" check looks for any program running from the
  folder; it never closes anything by force. Anything else holding the
  folder (a window open in it, an antivirus scan) is waited for 5 seconds,
  then Install or Uninstall stops with "Something is still using ...
  Nothing was changed" (tested with a program sitting in the folder).
- **A shortcut of the same name that opens something else is left alone**:
  Install then makes no Start menu entry or desktop shortcut of its own and
  says so. Renaming the other shortcut and running Install again gives one.
- **The log file is written only when there is no console**, i.e. by the
  installed app (`%LOCALAPPDATA%\MAATS\logs\maats.log`); a developer copy
  started from a console logs there as before. Two installed copies open at
  once would share the file, and turning it over at 1 MB may then fail
  silently for one of them.
- **The name sent to the services changed** from `MAATS/0.1` to
  `MAATS/0.2.0` (and `Digitraffic-User` with it). Every service accepted the
  old one; the new one was not tried live. It is the same kind of name, so no
  service is expected to mind.
- **The icon is the logo** since round 2 (it was a drawn mark in round 1):
  see round 2 below. A developer copy shows Python's icon unless
  `python tools/make_icon.py` is run once. Another picture can replace it any
  time (`make_release.py --icon <file.ico>`).
- **The release build reads the page's sources from the working folder**
  (with its `window\node_modules`), which is why it refuses uncommitted
  changes. `requirements-runtime.txt` pins the Windows x64 / Python 3.14
  files only: `pip install -r` on it works only there (developers use
  requirements.txt). It pins idna 3.20, the developer copy's version (3.21
  exists).
- **The "No map installed" tip** still names `tools\get_pack.py`, which an
  installed copy's user cannot run. Left for the change that adds the map
  button to the right toolbar.

## Installing, round 2: knowing about updates (4 December 2026)

Built to docs/ARCHITECTURE.md, "Installing", "Knowing about updates" and
"Building and publishing a release", and the third amendment to
"Starting". Nothing is published: no tag, no release, nothing pushed, no
workflow run.

- **The update check is the one thing the app contacts without being
  asked.** Once a day (a minute after the start when the last question is
  over a day old), while Settings > About's "Check for updates" is on (the
  default), the engine asks GitHub's API for the newest published release.
  GitHub sees the internet address and `MAATS/<version>
  (https://github.com/PastFumbler/MAATS)`. "Starting" says so as its third
  amendment, and About says so beside the switch.
- **No Update button in round 2** (decided then: hidden, rather than shown
  greyed out). Round 3 (below) added it, in installed copies only.
- **Tried against a stand-in GitHub on this PC only** (aiohttp, 127.0.0.1):
  newer, same, older, odd tags, a release without the zip or with it
  elsewhere, 304 with the ETag, 404, 403 and 429 with their waiting times,
  a 502, a closed port, redirects inside and outside GitHub and round and
  round. The real address was asked once, by hand, from a scratch data
  folder on 4 December 2026: GitHub answered 404 (no release yet), read as
  "No version has been published yet". The real "available" answer can
  only be seen once a release exists. That a 304 still counts against
  GitHub's 60 questions an hour is GitHub's documentation, not measured.
- **The check never sees drafts or pre-releases** (GitHub leaves them out of
  "latest"). A pre-release to try an update with would not be offered.
- **A shared internet address** (an office, a phone network) shares GitHub's
  60 questions an hour; once a day per copy is far below it, and the worst
  case is "GitHub asks us to wait".
- **GitHub's text is never shown**: no release notes, no names; only the
  version number, read from a tag of the form vX.Y.Z, and the size. What's
  new opens the release's page in the browser.
- **"Later" is kept in update-check.json** in the data folder, so it holds
  across starts, and is forgotten only by a newer version. A developer copy
  and an installed copy share the data folder, and so share "Later".
- **With `--source fake`** the made-up "9.9.9" is asked for only by Check
  now, never by itself, so that the 33 minutes of window tests (all on the
  fake source) never meet a line they did not ask for.
- **The line takes room only from the line of news** in the top strip. A
  first version shrank it by the window's width alone and, with Ships,
  Planes and Weather on (real numbers, not dashes), pushed the app's name
  and the clock out of the strip from 1,251 to 1,600 px and squeezed the
  name at 1,000 px. Now the window measures the room actually left and
  shows the widest of three forms that fits: the whole sentence, "0.2.1 is
  out · Later", or just an arrow (What's new) and a cross (Later). Only for
  the arrow and the cross may the weather's words ("Partly cloudy") shorten
  to "Par…". In a 1,000 px window with Ships, Planes and Weather all on
  there is no room left at all, and the line waits (About still says it).
  Measured with those layers on at 1,000, 1,100, 1,280, 1,366, 1,600 and
  1,920 px, and with them off at 1,000 and 1,366 px (tests/window/update.test.mjs).
  The arrow and the cross sit near the search button and could be taken
  for part of it; their tooltips say what they do.
- **A newer version found stays on offer when a later question fails.** If
  the PC is offline, or GitHub has trouble or asks us to wait, the line and
  What's new stay, also after a restart, and About adds what happened to
  the last question. (A first version hid them until the next good answer,
  up to 6 hours, or a day for "wait".)
- **A release published without the zip** (made by hand, or an upload that
  failed) offers nothing: a version found before stays as it was, and with
  none About says "You have the newest version", which is not quite
  true in that case. The release workflow cannot cause it (it publishes the
  draft only once the zip is attached).
- **Versions are read with plain digits only** (0 to 9): a tag written with
  other scripts' digits is not a version. A tag like v00.3.0 still reads as
  0.3.0 (harmless: only the owner makes tags, and the zip's address must
  match the tag exactly).
- **The workflows are written, not run.** They run only on GitHub. Their
  actions are pinned by commit: actions/checkout v7.0.1, actions/setup-python
  v7.1.0, actions/setup-node v7.2.0 (the newest tags on 4 December 2026, read
  with `git ls-remote`; their age was not checked). The release job uses the
  runner's own Edge for the icon. That the engine tests pass on a clean
  GitHub machine was tried in round 1 from a fresh copy on this PC, not on
  GitHub; `tests.yml` will show it at the first push.
- **The icon is made from the logo** by headless Edge at seven sizes (16 to
  256 px; about 22 KB). The small sizes (16, 24 px) of so detailed a logo
  are soft: the plane is a few pixels. A simpler picture for the small sizes
  could be drawn later if the owner wants. Making the icon now needs Node,
  `window\node_modules` and Edge (the release build has them; a PC without
  them gets a plain "No icon made" and the build stops).
- **How the icon was checked**: every size of the zip's `planeteer.ico` was
  loaded by Windows' own icon loader and drawn back (see-through corners,
  the dark tile, the amber ring), and through the icon handle .NET makes,
  which is what the window and the taskbar use. Not seen by eye on the real
  window, the taskbar or the Start menu (no window was opened on this PC's
  desktop). .NET's own `Icon.ToBitmap` cannot read icons stored as PNG and
  draws noise; nothing in the app uses it.
- **The page's icon** (`/favicon.ico`) is the one route answered without the
  sign-in cookie: it is only the icon. Not visible in the app window itself
  (WebView2 shows no tab); it shows when the page is opened in a browser.

## Installing, round 3: the one-button update (4 December 2026)

Built to docs/ARCHITECTURE.md, "Installing", "The one-button update".
Nothing is published: no tag, no release, nothing pushed, no workflow run.

- **Tried end to end in a scratch folder, not with GitHub.** Two zips built
  by `make_release.py` from this working copy (0.2.0, and a 0.2.1 made only
  for the test), served by a stand-in GitHub on 127.0.0.1, the installed
  0.2.0 started through a small harness that points its two GitHub
  addresses at the stand-in (the shipped app has no such switch). The good
  update and the roll back both worked (ARCHITECTURE has the details). Not
  tried: GitHub's real download host and its redirect to
  `release-assets.githubusercontent.com` (only a redirect on the stand-in),
  GitHub's real `digest` field (the stand-in's), and a download over a slow
  or failing connection (tested with stand-ins: cut, too big, wrong host).
  The first real update is 0.2.0 to 0.2.1 once both are published (the
  owner's step 9).
- **The first release's update code stays for ever.** The swap that runs is
  the NEW version's `updater.py` (copied to `%TEMP%`), but the download and
  its checks are the OLD version's engine. A mistake there in 0.2.0 can only
  be mended by downloading the zip by hand: hence the end-to-end test before
  the first tag.
- **The checksums prove the download is the file GitHub published, not that
  the release is good.** Anyone who takes over the GitHub account could
  publish an "update" that every installed copy offers. The owner's
  protections (two-step sign-in, release immutability, a tag rule) matter
  for that; signing the checksums with a key kept off GitHub is the later
  answer if other people start using the app.
- **The new version is judged healthy when its page connects to its engine**
  within 90 s. A version that opens its window but breaks later is not
  rolled back (the old copy is kept only until the next start). A PC so slow
  that the first start takes over 90 s would be rolled back: the first start
  after an update also compiles Python's files (about 10 s here).
- **After a roll back, that version is never offered as Update again** (only
  What's new and the zip by hand), until a newer one comes out. A failure that
  was not the new version's fault (a file in use, the app not closing in
  time) does not count: Update can be pressed again.
- **A busy program folder** (an Explorer window open in it, an antivirus scan,
  a second Planeteer - MAATS window) is tried again for 30 s, then the update
  is put off and the old version started again with a note that names what
  to close. Tested with a program sitting in the folder.
- **The program folder is missing for a moment only.** The new copy is first
  moved aside as `.ready` (a file held in it, say by a virus scan of the new
  exe, is waited for while the program is still in place); then the two
  renames follow each other at once, the second given 2 s at most, else the
  old folder goes straight back. Measured (with the retry time shortened for
  the test): a file held in the new copy all through it left the program
  folder in place the whole time; freed
  after 1.5 s, the swap went through with the folder missing well under
  half a second.
- **What a cut-off update leaves** (the PC switched off mid-swap) is cleared by
  the next Install, the next update or Uninstall; the app itself removes
  `.old`, `.failed`, the download and the updater's copy named in
  `result.json` at the next start, and, with no `result.json` (the swap was
  cut off before it wrote one), a `.new` or `.ready` over an hour old and an
  updater's copy in `%TEMP%` over a day old. If the PC went off in the
  moment between the two renames, there is no `Planeteer-MAATS` folder and
  the Start menu entry does nothing: running Install from a downloaded zip
  puts the program back (and clears the leftovers). Not tried by switching
  a PC off. If the swap is cut off while it waits for the new version to
  start, and that version then cannot start, nothing rolls it back: the
  Start menu entry fails until Install is run from a zip (the old copy waits
  as `.old` until then).
- **The app does not close by itself for the update** (a window that does not
  close): after 10 s the line asks "Close it to finish the update"; closed
  within the minute the swap waits, the update goes on. After that the swap
  gives up, nothing is changed, the line says so and Update may be pressed
  again. Once the window has closed, the app's process ends at once (a
  worker still finishing does not keep the swap waiting). Tested with a
  stand-in app that never ends and an engine whose "close" does nothing; not
  with a real window that refuses to close.
- **One update at a time, whichever window**: two windows open (the app
  started twice) and Update pressed in both, the second is told "another
  Planeteer - MAATS window is already updating. Close this one." and never
  touches the first one's folders. The first one's swap then finds the
  second window still running from the program folder: busy, and the note
  says to close the other window. The lock is a file in
  `Planeteer-MAATS.update` (Windows lets go of it when the app ends, even
  after a crash).
- **The swap's log** (`%LOCALAPPDATA%\MAATS\logs\update.log`, folder names and
  steps only) is the one thing the update writes in the data folder.
  Install writes a line there too.
- **The reasons an update stops are said in plain words** ("there is not
  enough free disk space", "the download is not the file that was published
  (it may have been damaged on the way)", "the download does not look like
  a release of Planeteer - MAATS"); the technical detail (which file, which
  error, GitHub's answer) goes to `maats.log` only. A full disk while
  downloading or unpacking is tried with a made-up full disk, not a real
  one.
- **The update stops a map or place-list download** (after asking: "Update
  now / Not now"); the download is not resumed by itself afterwards.
- **No Cancel while the update downloads** (about 16 MB). Closing the app
  stops it and removes what was downloaded.
- **Install's messages are read as UTF-8** from the swap code; a folder name
  with letters outside the PC's code page is shown as it is. Not tried with
  such a name.
- **With `--source fake` an Update button shows only when the window tests
  make the engine play an installed copy** (`POST /api/test/update`, a
  route that exists only with the fake source); its job is made up.
- **The note after an update** ("Updated to 0.2.1", "The update to 0.2.1 did
  not start; …") shows for the run that follows the update; closed with the
  cross it stays closed for that window, also after a reload (kept in the
  window's session storage, gone when the app closes). A second window
  opened on the same engine (only the tests do that) shows it again.
- **In a narrow window the notes keep short words**: "0.2.1 did not start",
  "0.2.1: program in use", "Updated to 0.2.1", "Downloading 0.2.1" with its
  bar, in place of the arrow; the whole sentence is in the tooltip and in
  Settings > About. Measured at 1000 px with no layers on (every note
  showed its words) and at 1366 px. With Ships, Planes and Weather all on
  at 1000 px the strip has no room left at all, and the line waits (About
  still says it), as the offer already did.

## The first-open tour (4 December 2026)

The owner asked for "a little first open tutorial" that can be skipped at
any point and appears only once (see docs/ARCHITECTURE.md, "The first-open
tour"). It ships in the release after the first installer.

- **"Only once" is kept by a setting**, `tour_seen` in settings.json. It is
  saved when the tour is finished, skipped (button or Esc), left through
  Open the Map library or Open Your keys, or when the window closes or
  reloads while it is open. If that last save does not reach the engine
  (the app is killed, not closed), the tour shows again at the next start.
- **An upgrade shows it once.** A settings.json written before the tour has
  no `tour_seen`, which reads as "not seen". Deleting settings.json (or the
  data folder) also brings it back.
- **Never by itself with `--source fake`**, so the window tests stay as they
  were; only `tour.test.mjs` (with the new flag `--tour`) sees it. With
  `--source none` it does open by itself.
- **The Open Waters button opens `openwaters.io/ais/token`**, a new fixed
  address of the engine (`openwaters-token-page`). It was not opened from
  here (no internet in the tests); it is the page the engine's own
  "copy the whole token again" sentence already names. Settings' own
  button still opens `openwaters.io/ais/`.
- **Not modal on purpose**: the map, the switches and every key keep
  working while it is open, and a click on the map does not close it. A
  user who switches layers on during the tour sees them come. The ring and
  the card are placed again whenever the engine's state changes or the
  window or the map changes size, and when Settings (with the Map library),
  the ship filter, the credits or the search box opens or closes: the card
  then stands off that panel, and the shade goes while a panel is open
  (fixed 5 December 2026 after review; before, the card stood on the Map
  library or Settings that its own step had just told the user to open).
  Something that moves for another reason (a toolbar scrolled by hand) is
  caught up with at the next of those. If a window is too small for the
  card to stand beside both the ring and an open panel, it keeps off the
  ring and covers the least of the panel.
- **The card may cover the start hint or the map credit line for a step.**
  At some sizes step 4 or 6 lies on "Nothing is shown yet ..." and steps 7
  and 8 on the right end of the bottom strip (the map credit). Neither is
  what the step describes, and both show again as soon as the tour moves on
  or ends; left as it is.
- **Esc in the search box closes the search, not the tour.** The box keeps
  its own Esc while the keyboard is in it; the next Esc skips the tour.
- **Step 4 (tracking) points at the map itself**: the Center button only
  exists while something is tracked, so the card stands inside the map at
  its top and the ring goes round the whole map.
- **Not tried:** a screen reader (the card is a labelled dialog, its words
  are its description, each new step is said through a polite live line,
  and the keyboard stays on the button pressed); a window lower than 560 px
  (the card then scrolls inside itself); a second screen with another scale.
- **`camgroups.test.mjs` l (the frame-time test of 2,000 cameras) is
  flaky**: it failed in the full window run (the engine tests ran at the
  same time) and in 1 of 3 runs alone afterwards, and passed in the other 2
  (13.8 ms against 7.0 ms in the failed run, 7.0 and 6.9 ms in the passes).
  The tour adds nothing per frame and never opens there. On 5 December
  2026 (after the review fixes) it failed in the full run and in 5 runs
  alone (13.8 or 13.9 ms against 6.9 ms, another build copy's window suite
  running at the same time for most of them), and also once with the tour
  switched off completely in a trial build: so the tour is not the cause.
  The two numbers are one frame and two frames at about 144 per second.

## Plane shapes (5 December 2026)

The owner asked for "custom icons for aircraft. 4/2 engine jets, propeler,
helicopter, etc." Each plane is now drawn as one of thirteen shapes, or a
plain plane when nothing is known (see docs/ARCHITECTURE.md, "Plane
shapes").

- **The shape is only as good as the type.** It comes from the app's own
  table of 377 types (hand-assigned from the makers' public facts), else
  from the plane's ADS-B size category, else from its class. A type missing
  from the table gets the category's guess: a small (A2) plane is drawn as a
  twin turboprop even when it is a business jet, a large one (A3) as a twin
  jet even when it is a 727; a plane that sends neither type nor category,
  and a military plane without a known type that does not say A6, is the
  plain plane. Three-engine jets are drawn by where most engines hang (the
  MD-11 as a wide-body twin, the 727 and the Falcons as tail-engine jets),
  the six-engine An-225 and the eight-engine B-52 as four-engine jets, the
  V-22 tiltrotor as a twin turboprop, the U-2 and the B-2 as fast military
  jets.
- **Below zoom 8.5 planes are still dots**, as before: shapes there would
  crowd and tell little. From 8.5 a plane is at least about 20 px across,
  growing to 26 px by zoom 11.5 (it was 16 to 22 px: the shapes need the
  room). Where many planes stand close together (an apron, a holding
  stack) they may overlap at those sizes.
- **At the smallest size, close relatives look alike.** At 20 to 26 px the
  twin jet and the jet with engines at the tail, or the single-engine and
  the light twin propeller plane, differ by a few pixels (the engines). The
  four-engine jet now shows two small bumps on each wing's front edge and
  the wide-body a fatter body than the twin jet (after the review), but
  these are still only a pixel or two; zoomed in they are clear. All planes
  are drawn at the same smallest size whatever their class: deck.gl takes
  one smallest size for the whole layer, so a bigger smallest size for the
  heavies would need work per plane on every zoom change or a change to the
  drawing code. The hover card and the details always say the shape in
  words. Measured: close up each made-up plane matches its own shape best,
  in the last run by 0.09 of its pixels or more (the test asks for 0.04;
  see ARCHITECTURE, "What was measured").
- **A name label may lie on a big plane zoomed far in.** Labels start a
  fixed 20 px right of the plane, as before; an A380 at zoom 16 is wider
  than that, so its name is written over its right wing. Not changed in
  this round.
- **The made-up fleet changed**: fourteen parked planes (the flight line,
  north of Helsinki, QXSHA to QXSHN) take fourteen of the 1,500 places, and
  some made-up airliners and light aircraft fly other types. The random
  fleet's own draws are as before, but with fourteen fewer random planes its
  later reports come at other moments than before.
- **Globe**: nothing in the shapes depends on the flat map (they are an
  IconLayer flat on the ground in metres, as before). Tried on the globe on
  5 December 2026 (zoom 9 over the North Sea: every lone plane and ship
  picked where the map puts it; see "Globe" below).
- **The hover card has one row more** for a plane ("Shape"), so it is a
  line taller.
- **The rarer shapes only stand on the flight line in the made-up fleet.**
  Helicopters, military jets, gliders, balloons, drones and four-engine
  turboprops each appear once, parked; none flies elsewhere, so pictures of
  ordinary made-up traffic show mostly jets. The fourteen parked planes are
  300 m apart: from zoom 8.5 to 11 they run together, and at zoom 12.5 their
  names overlap. Left so: the window tests need the whole line in one view
  at zoom 14.5, and more flying kinds would change the made-up fleet's
  numbers that other tests count on.

**What the review found, and what was done:**

- **Fixed: a made-up business jet that lost its type code was drawn and
  named "Twin turboprop"** while its details said Challenger 350, business
  jet. A business jet (class 5) is only ever known from the type table, so
  its class now comes before the size category's guess (A2). Real planes
  were hardly touched: adsb.fi gives class 5 only with a known type, whose
  shape came first already.
- **Improved: zoomed far in, big planes had soft edges.** The shapes are a
  painted picture, and an A380 at its real size was that picture stretched
  up to about 2.8 times (soft edges 2 to 3 px wide at zoom 17.5). The
  picture is now painted at twice the size (384 px a shape), so at zoom 18
  in Finland it is stretched at most 1.4 times. Not perfectly sharp at the
  very last zoom levels or far north; truly sharp edges would need the
  shapes drawn as distance fields, as the map's words are. The bigger
  picture costs about 50 ms once at start and about 23 MB more on the
  graphics card.
- **Improved a little: the jets looked alike at mid zoom** (see above).
- **Fixed: with an engine older than the shapes, the hover card said
  "Shape: Not known" for every plane while the details had no Shape row.**
  Now neither has the row in that case.
- **Guarded: the shapes rely on a column inside deck.gl that is not public**
  (`instanceIconDefs`). `npm test` now reads deck.gl's code and fails if a
  deck.gl upgrade renames or changes it, instead of every plane quietly
  becoming the plain plane.

## Globe (5 December 2026)

The owner asked to "Queue globe mode" and to "make sure the weather layers
draw properly on the globe". The map can now be a ball (the Globe button
under the map styles, or G; see docs/ARCHITECTURE.md, "Globe").

- **Dots and rings near the edge of the ball** (fixed after the review, the
  same day). The first build drew deck.gl's circles lying flat on the
  ground, so on the ball they were squeezed towards its edge: the ship and
  plane dots of the world zoom vanished in its outer part and could not be
  pointed at, and the news, race and place rings became thin ellipses. The
  first build's note here blamed an undocumented deck.gl rule; the cause
  was deck.gl's own default, `billboard: false`. Every circle now faces the
  viewer (`billboard: true`) and keeps its size to the edge of the ball;
  the globe test checks every lone dot within 15 degrees of the edge. The
  ship and plane shapes (from zoom 8.5) still lie flat on purpose, so that
  a heading stays a heading; at those zooms the edge of the ball is far
  outside the window.
- **The polar caps of the weather maps on the ball are one even colour
  from 84 degrees.** Map tiles stop at 85 degrees; the globe fills the caps
  by stretching the tiles' edge, which drew a fan of wedges. On the ball
  the page asks for the engine's globe tiles (`?globe=1`): each cap shows
  the forecast's average temperature from 84 degrees to the pole, and for
  rain it is see-through unless at least half of the cap is wet (then the
  average rate). From 80 to 84 degrees the forecast fades into the cap, so
  there is no hard ring, and a dry gap between showers stays dry. The
  detail north of 84 degrees is what is given up, on the ball only.
  (Fixed after the review: the first build put one average into every
  tile, so the rain cap was a solid plug of rain over dry sectors and the
  flat map showed the average as a band from 84 to 85 degrees. The flat
  map's tiles are now exactly as before the globe.)
- **The Antarctic ice shelf near the 180 degree line, on the ball.** The
  street map draws the Ross Ice Shelf as sea, and it touches the edge of
  the map tiles (85.05 S); MapLibre stretched that edge to the pole, so a
  wedge of sea ran across the ice to the pole (found by the review). On the
  ball a band of the look's ice colour now covers 84.75 S to the edge, all
  the way round, so the pole is one even ice colour; the last 0.3 degree of
  the ice shelf is drawn as ice there. Tried with the test pack only; the
  owner's real street packs come from the same Protomaps build and are
  expected to look the same, but were not tried. A pack whose landcover
  layer has no "glacier" colour gets no band (and may show the wedge).
- **Shift+Up and Shift+Down no longer tilt the map** (fixed after the
  review): on the ball a tilt put the "in view" counts on the wrong part of
  the ball. The map is made with `maxPitch: 0`, which also fixes the older
  flat-map note above.
- **`map.project` on the ball** can give a place inside the window for a
  point behind the ball or far out of view (MapLibre's own answer). Nothing
  is drawn there by mistake: deck.gl draws and picks with its own view. New
  code that works out pixel places itself must check `nearSide` first (see
  docs/ARCHITECTURE.md, "Globe").
- **The air round the ball is MapLibre's atmosphere,** lit from the upper
  left as MapLibre lights it: a thin glow on that edge only, not all round.
  It fades out by zoom 6. Its colour is MapLibre's own (blue on every look);
  only its strength and the dark of space are per look.
- **The globe is not in the Settings panel.** It is the toolbar button and
  G only (the setting is saved as `projection`).
- **The frame times could not tell the ball from the flat map** in the
  window test on this PC: headless Edge draws at 100 frames a second, and
  both gave a median of 10.0 ms with the made-up fleet (3,000 ships, 1,500
  planes) panning. With that cap lifted (vsync off, by hand) the ball costs
  about 0.5 to 1 ms more a frame at zoom 3.5 to 9 (for example 2.0 against
  1.4 ms at 1366 x 768) and less at world zoom; see docs/ARCHITECTURE.md,
  "Globe". A slower graphics card may show a larger difference.
- **Between zoom 10 and 12** MapLibre blends the ball into the flat map;
  deck.gl does not blend and switches to its flat drawing at 12. Measured:
  the two agree to well under a pixel at those zooms (the curve of the earth
  across one window is far below a pixel there).
- **Not verified:** the real window over a long session on the globe, real
  feeds on the globe (only the made-up world was used), and a real NOAA
  forecast's caps (the made-up fields were used).

## The rename to Planeteer - MAATS (6 December 2026)

The owner, 5 December 2026: "Rename every mention of planitir to
Planeteer". Version 0.3.0. Details in docs/ARCHITECTURE.md, "The rename to
Planeteer".

- **Renamed:** every name a person sees (the window, PLANETEER in the
  corner, every sentence and credit, the installer and uninstaller, the
  Start menu entry and desktop shortcut "Planeteer - MAATS", the entry in
  Settings > Apps, the release's title on GitHub, the logo file
  `docs/logo/planeteer-maats-logo.svg` and its text, the documents). New
  installs go to `%LOCALAPPDATA%\Programs\Planeteer-MAATS`.
- **Kept, on purpose, for the copies already installed (0.2.x):** the
  zip's top folder is still `Planitir-MAATS` (seen only when the zip is
  extracted by hand: Install puts it in `Planeteer-MAATS`), and the zip
  also holds `runtime\Planitir-MAATS.exe` and `app\planitir.ico`. 0.2.x
  checks for exactly those before it updates; without them no copy
  installed so far could update to 0.3.0. From 0.3.0 the check takes
  either name, so a later release can drop them once every copy is on
  0.3.0 or newer (nothing tells when that is: the app does not report
  home; a few weeks after 0.3.0 is the reasonable guess).
- **Moving an installed copy:** the update moves a copy in
  `Programs\Planitir-MAATS` to `Programs\Planeteer-MAATS` with its
  shortcuts and its entry in Settings > Apps, and puts all of it back if
  the new version does not start. Tried end to end in a scratch folder
  with the published 0.2.3 (see ARCHITECTURE). When something stands in
  the way (a folder named `Planeteer-MAATS` already there, a shortcut
  named "Planeteer - MAATS" that opens something else, shortcuts that
  cannot be read), the copy is updated in place as before and keeps the
  old names, which keep working; the next update tries again.
- **The name in the corner is set a little smaller.** PLANETEER is about a
  fifth wider than the old word at the same size and did not fit the
  toolbar's width (the window test said "the name is cut at 1920 px"); it
  is now 0.85rem with closer letters (0.03em), about 79 px wide, the room
  the old word took. The window test passes at 1000, 1366 and 1920 px.
- **A Start menu entry comes back.** The move makes a Start menu entry
  "Planeteer - MAATS" even when the old one had been removed by hand (as
  Install always makes one); a desktop shortcut only where there was one.
  The owner's own copy had its Start menu entry dragged out: after its
  update it has one again (it can be removed again by hand).
- **Not moved:** a taskbar pin or any other shortcut made by hand to the
  old folder stops working when the old copy is removed at the next
  start (pin the new one again). Shortcuts that open something else are
  never touched.
- **Seen in the trial, not from this round:** the first run after any
  update (started by the swap with no console) writes its log lines
  nowhere, because the swap gives it an empty output instead of none;
  from its next start the log file is written as usual. Not changed here.
- **Not verified:** the move on a PC whose desktop is in OneDrive (the
  desktop is found as Windows names it, as Install does), and with an
  antivirus holding the new files (the same retries as every update).

## Wind and rain radar (6 December 2026)

Round W2 of the weather maps: Wind (moving lines) and Rain's radar view.
Details in docs/ARCHITECTURE.md, "Weather maps", "Wind (round W2)" and
"Radar (round W2)".

- **The radar has no colour key.** Its colours are RainViewer's own
  (scheme 2); what each colour means in mm/h was not checked against
  RainViewer's documents this round, so the card shows no legend rather
  than a guessed one. The forecast's legend is unchanged.
- **Only the newest radar picture is shown,** not the last two hours as a
  loop; the time slider is hidden while the radar is on.
- **Rain's view (Forecast or Radar) is remembered for the session only:**
  every switch is off at start, and Rain then opens on the forecast again.
- **Close in, the radar is blurred:** RainViewer draws nothing finer than
  its zoom 7 (about 1.2 km a pixel at the equator), and the map enlarges
  those pictures.
- **While RainViewer asks to slow down** (a 429 or 503), the map's missing
  radar pictures stay empty until the pause is over (at least a minute,
  doubling with each pause, at most 30 minutes); the card says so in the
  warning colour, with the frame's time and when new pictures come, and the
  Radar light is "stale", until the pause ends. Never seen for real: only
  the stand-in's 429 was tried.
- **A wind time NOAA has not published yet** draws no wind (the card says
  so), as the colour maps draw no picture then; a time merely on its way
  keeps the lines of the time before until it comes.
- **The still arrows lie on the ground:** they are worked out for the view
  and a margin around it and kept while the map stays inside it, so they
  do not slide with the screen while the map follows a ship or plane. On a
  very large screen (more than about 1,500 arrows' room) they stand a
  little further apart.
- **The wind's lines pause while the map moves,** and start again from new
  places when it rests (so a drag does not smear them); the arrows stay in
  place while the map moves.
- **"Too slow" is decided once:** the first 90 frames after Wind comes on
  are watched; a median over 34 ms (or the particles' own work over 6 ms a
  step) gives still arrows until Wind is switched off and on again. A PC
  that is busy for a moment just then gets arrows for that while.
- **Frame times on this PC were noisy this round** (headless Edge, made-up
  fleet of about 4,500 ships and planes): at rest without Wind the median
  frame was 7 ms in one run and 21 ms in another; with Wind it was the same
  in some runs and one screen refresh (about 7 ms) more in others. The
  window test measures each case twice and keeps the better.
- **The right toolbar at 1000 x 560:** the looks and the weather switches
  are a little smaller below 640 pixels high, so that the third switch
  fits; about 13 px to spare with all five looks. The note "The Terrain map
  is not installed" still makes it scroll a little there, as before.
- **Not verified:** a real wind field from NOAA (the byte range of the two
  adjacent fields and its size were tried only with made-up files and the
  stand-in NOAA; no live NOAA request was made this round); RainViewer's
  pictures for real in the window (the live check read its index once, and
  its API page once; the window was tried with `--source fake`); a whole
  day with the radar on. RainViewer's terms of use were not read again
  this round: its free maps are for personal and small-scale use, with the
  credit "Weather data by RainViewer" and a link, which the card carries.

## Day and night (6 December 2026)

The night side of the world, its dusk and city lights (round 17d). Details
in docs/ARCHITECTURE.md, "Day and night".

- **The air's bending of light near the horizon is left out:** the line
  between day and night is where the sun's centre is on the horizon, about
  50 km from where sunset is seen. It lies inside the soft dusk band, so it
  does not show.
- **The city lights are the place lists' towns, not a picture of the earth
  at night:** each town of 20,000 people and more is one soft glow sized by
  its people (towns within a quarter degree joined), so the lights follow
  where people live, not how lit a place really is (a large poor town glows
  as much as a rich one; roads, ports and gas flares do not glow).
- **Lights only with the place lists:** without them there are none (the
  switch's tooltip says so). After the place lists are downloaded the
  lights come at the next start, as place search does.
- **On the Operations and Satellite looks the night is subtle:** the map is
  dark already; the night there is darkened nearly to black at a little
  more strength, and the lights make the dark side stand out. On the
  Terrain and Seabed looks it is plain to see. (The Dark, Light and Neon looks were taken out in 0.3.26.)
- **The made-up lights of `--source fake`** are scattered over rough boxes
  of land, so some lie over the sea; only the tests and trials use them.
- **The time drawn moves by whole minutes:** the night side steps once a
  minute (about a quarter of a degree, some 28 km at the equator).
- **The weather card's time is followed only while the forecast is on**
  (Temperature, Rain's forecast or Wind): with the radar alone, which
  shows its newest picture, the night is that of now.

## Natural hazards (7 December 2026)

Earthquakes, storms, wildfires, volcanoes, floods, ice and US tornado and
flood warnings on the map (round W3). Details in docs/ARCHITECTURE.md,
"Natural hazards".

- **Tried against the real services only by hand, once each, on 6 December
  2026**, to read their formats and terms; the tests use stand-in answers
  and the made-up hazards. The real window with the real feeds has not
  been looked at for a day (`npm run live-window` does not switch Hazards
  on yet).
- **Not a warning service.** Warnings come every 2 minutes at best, and an
  earthquake shows a few minutes after it happens; USGS's automatic
  figures (magnitude, place) change in the first hour. Said in the light's
  tooltip.
- **Severe thunderstorm warnings and watches are left out** on purpose
  (see the architecture); a tornado only "possible" in a thunderstorm
  warning is not shown.
- **Outside the United States there are no warnings,** only EONET's events,
  which come late (EONET gathers them from other services, sometimes a day
  later) and say little: a flood or a volcano has no size, so all are
  "serious"; ice is always "minor".
- **EONET's wildfires come mostly from North American fire services**;
  big fires elsewhere show only when EONET lists them.
- **A storm's track is its last 40 reported points**, not its forecast
  path; the forecast cone is not drawn.
- **The symbol of a warning stands in the middle of its largest outline**
  (the one with the most points), which for an odd shape can lie just
  outside it.
- **Hazards is the one layer remembered over a start** (the owner asked for
  "default off, and remembered"); the others still start off.
- **The left toolbar now sits its switches side by side from 740 pixels
  high** (700 before), so that the eighth fits; at 700 to 740 pixels the
  switches sit side by side and are a little smaller than before.
- **In a narrow window the bottom strip drops the lights of layers that are
  off** (when even the short names do not fit beside the credits); the
  toolbar still says they are off, and their sources are in Settings.

## News for an area and more sources (7 December 2026)

The button "Look for news in this area" and nineteen more news feeds
(round 17n). Details in docs/ARCHITECTURE.md, "News for an area" and "More
news sources (7 December 2026)".

- **No publisher's search is asked.** The button only looks through the
  news the engine already holds (from every source switched on), against
  the names of the places in view. None of the sources says in its terms
  that a program may send it searches, and the robots files of several
  forbid exactly that (Port Strategy, Offshore Technology, gCaptain), so
  the second half of the request (searching the feeds themselves) was not
  built. An area with little in the news of the last days finds little.
- **The names come only from the place lists.** Without the downloaded
  place lists only the built-in ports, seas, straits and cargo airports are
  looked for (no countries, regions or towns); the answer says so ("only
  news placed on the map here is shown" when nothing is named). Names in
  other languages than the lists' are not looked for.
- **Matching is by words, not meaning.** A headline that names a place
  only in passing ("rates from Fiji to Asia") is found; one about a place
  under a name the lists do not hold is not. Ship and company names made
  of a place name are left out by rules (a word before or after, quotes,
  "-flagged"); one written without any of those marks still counts.
  Words that are both ship-name words and ordinary words ("Star",
  "Leader", "Queen", "Highway") bar a ship's name only in headlines in
  sentence case, so in a headline in Title Case "Tonga Star Rescued"
  counts as Tonga; and an adjective of a country before a place that is
  not on the short list of other places ("Indian Ocean", "French
  Polynesia", "German Bight"...) counts as the country.
  Single-word names that are ordinary words ("Mobile", "Split", "Reading")
  count only in a longer form ("Port of Mobile").
- **An item found by name is pinged at the place it names,** inside the
  view: a country or region at its largest town in view, not at where the
  story happened. Two items naming the same place share one circle.
- **A sinking ship's item found by the button has no circle of its own**:
  it keeps its sinking marker (if it has a place).
- **Six of the new feeds have no terms page that could be found** (Baird
  Maritime, Global Trade Magazine, DC Velocity, Land Line, CargoForwarder
  Global, Payload Asia). Their robots files let programs read the feed,
  and only the headline and a link are shown. They start on, by the
  owner's choice (7 December 2026), like gCaptain, Splash247, The Maritime
  Executive and Air Cargo News, also without a terms page and on since
  2 December 2026; each row in Settings says its terms could not be found.
- **Seven new feeds say personal use only** (Railway Gazette International,
  RailFreight.com, RailwayPRO, Transport Topics, Logistics Manager, The
  Waterways Journal, Offshore Engineer): they start off, like the Panama
  Canal Authority's.
- **Each new feed was fetched once, on 7 December 2026, to check it**; the
  tests use made-up samples. The real window with all 42 sources on has not
  been looked at for a day. Baird Maritime's feed held only 3 items.
- **Frame times** with an area's circles over the made-up fleet, on this
  PC (1366 x 768): at rest 6.9 ms median against 6.9 ms with the usual
  circles, panning 7.0 ms against 7.0 ms.

## Live race standings (7 December 2026)

Standings in the race card where a series' timing may be shown (round
17r). Details, with each series' terms quoted, in docs/ARCHITECTURE.md,
"Live race standings".

- **No series has live timing that may be shown.** Each was checked on 7
  December 2026 for a source that is free, needs no key or account, and
  whose terms or robots rules let a program read it; none was found for
  live timing. **Series with no allowed source at all** (schedule and
  stream button only; the card says "No live timing that may be shown
  here."): F2, F3, F1 Academy, Formula E, IndyCar, MotoGP, NASCAR Cup,
  WEC, IMSA, GT World Challenge Europe and America, the Intercontinental
  GT Challenge, the GT4 European Series and WRC.
- **F1 has its result only, after the finish,** from the Jolpica F1 API
  (free for non-commercial use, data under CC BY-NC-SA 4.0). Its live
  timing is not shown: F1's own is for personal use only, and OpenF1's
  live data is paid. When Jolpica publishes a result is up to its
  volunteers; the card says "The result shows here once it is published"
  until then, for up to two days.
- **Non-commercial data.** The Jolpica licence (CC BY-NC-SA 4.0) does not
  allow selling the data; if Planeteer - MAATS were ever sold, this source
  would have to go or be licensed (as for adsb.fi, Open Waters and the
  others named in the README's "Licence").
- **The result follows the calendar's session times.** It is first asked
  for when the race's published time is over (start plus its usual
  length); a long red flag only means a few more questions that answer
  "not in yet". Only races and sprints, never qualifying.
- **A Jolpica round is found by its day, not its number.** The calendar
  and Jolpica may number a season differently (after a race is called off,
  say), so the season's list of races is asked for once and kept in memory
  for a day (an hour when a race could not be found in it): one more
  question a season, through the same polite queue. The round is the one
  whose race falls on the calendar's days (one day either side). If none
  does, no result is asked for and the race status says so, naming the race
  ("its 2026 list has no race on the days of Abu Dhabi Grand Prix"); the
  answer's own season, round and day are still checked, and a wrong one is
  refused rather than showing another race's result.
- **The credit says what was changed.** CC BY-NC-SA 4.0 asks for the
  licence's address and for changes to be indicated: the line under a
  result reads "Result: Jolpica F1 API (CC BY-NC-SA 4.0); gaps of lapped
  cars shown as laps", the licence linked to its page, and the credits
  panel names and links the licence too.
- **The live table is tried only with made-up data** (`--source fake`); the
  real Jolpica service was asked once, by hand, for the Abu Dhabi result of
  6 December 2026, and the reader was tried on that answer.
- **The table is tall** (about 30 pixels a car, the team under each name):
  a 20-car result pushes the sessions below it down the panel, which
  scrolls. A long name or team ends in an ellipsis in the narrow side
  panel; the pointer on it shows it whole in its tooltip. Why a car is out
  takes a second line instead.
- **Frame times** over the made-up fleet on this PC (1366 x 768): median
  6.9 ms without the table and 6.9 ms with the live table open.

## Ports and airports (7 December 2026)

The Ports and Airports layers and their cards (round 19). Details in
docs/ARCHITECTURE.md, "Ports and airports on the map".

- **No port outlines.** The place lists hold a point per port, not its
  area, and the street map has no port areas to draw; a port is a ring.
- **No departure or arrival boards.** No free source with terms that allow
  it was found; the card says "Departure and arrival boards are not
  available from free sources."
- **Arriving and Leaving know only the routes already looked up.** In live
  mode a plane's route is read (adsbdb, through adsb.fi's details) only
  when its details are opened, so a fresh airport card often says "No
  route is known for the ... planes within 100 km". The route is the
  flight number's usual one and may be out of date; the plane's
  destination row says so ("Planned route, may be out of date").
- **The airport outlines need a street map that goes to zoom 6 and more.**
  They are drawn from the map pack's own aerodrome land (from zoom 6) and
  runways (from zoom 8); where the installed map stops sooner, or has no
  such land, only the marks show.
- **"Not downloaded yet" is tried only in the engine tests.** The window
  test runs with the made-up lists, so the switches' "no lists" and the
  map's note are checked against the engine's answer, not on screen.
- **A port code's place may sit off the water.** Wikidata's coded ports
  without a Natural Earth twin are drawn where Wikidata puts the item,
  sometimes the town's middle; within 3 km of a Natural Earth port they
  are drawn once, at the Natural Earth point.
- **A ship "heading here" is read from its own Destination text** by the
  rules of "Places and ship destinations"; a misspelt or unknown text is
  not counted.
- **Frame times** over the made-up fleet on this PC (1366 x 768): median
  7.0 ms at rest and 7.0 ms panning without the two layers, 7.0 ms and
  7.1 ms with both on.

## Countries: the card (8 December 2026)

A country's card (round 19d). Details in docs/ARCHITECTURE.md, "Countries",
"The card".

- **The article page, not Wikipedia's APIs: decided, and why.** The
  description and facts would come most simply from the REST API
  (`/api/rest_v1/page/summary/<title>`) or the Action API (`/w/api.php`),
  and Wikidata's for the facts. But en.wikipedia.org's robots.txt disallows
  `/w/` and `/api/` for every robot, and the engine is one; article pages
  (`/wiki/`) are not disallowed. Wikimedia's robot policy asks for a
  User-Agent that names the client and a contact, one request at a time,
  gzipped. So the engine reads the article page itself, once per
  country opened and again after 30 days, and picks the words and facts
  out of it. If the page's layout changes, the description or a fact may
  go missing (the card then says less, never something wrong): the reader
  is tested on made-up pages in the real layout, and was checked by hand
  on eight real articles (Kenya, France, Ivory Coast, Monaco, Somaliland,
  United States, Antarctica, Bouvet Island) on 8 December 2026.
- **Wikidata is not used.** Everything comes from the article (so only
  Wikipedia's CC BY-SA 4.0 credit is needed); a fact the infobox lacks is
  left out.
- **The infobox's own words.** A capital, currency or language is written
  as the article writes it ("Nairobi", "Kenyan shilling (KES)", "English,
  Swahili"); some articles name several capitals or a "de facto" one, and
  the card says what the article says.
- **The population's year** is the one beside the first figure the
  infobox gives with a year, which is usually its newest ("2026 estimate",
  "2019 census"); a few articles give none, and the card says "(year not
  given)".
- **Chosen with the mouse only.** A country is chosen, and its card
  opened, only by a click on the map: there is no keyboard way yet, and a
  country found by place search is shown on the map, not chosen. (Countries
  1 said this would come with the card; it has not.)
- **"200 a day" is counted while the engine runs.** The day's count of
  requests to Wikipedia is kept in memory, so a new start counts afresh;
  the one-second gap and the 10 a minute hold all the same, and each card
  asks at most once per country (then once in 30 days).
- **Counted from what is held.** The ships and planes of a country are
  those the engine holds now: the area in view for planes, Open Waters'
  sample for ships far out. It is not a world total, and the card says
  "held".
- **News names, not meanings.** An item is the country's if its words name
  the country (or a usual short form: US, UK, Holland) or its own position
  lies inside the outline. A headline about a person or a ship that shares
  the name is taken too; one about a town is not unless it names the
  country. A name inside a longer one is the longer one's when that is
  another country on the map ("American Samoa" is not Samoa's) or a known
  place ("Northern Ireland" is not Ireland's); a longer place name of any
  other kind may still count for the country.
- **The flags are the flag-icons package's**, MIT; some are simplified
  drawings, and a few places (Natural Earth's places with no two-letter
  code) have none.

## Seabed and tectonic plates (9 December 2026)

The Map library's Seabed look and the tectonic plates. Atlas, Explorer and
Satellite were taken off the plan by the owner (Satellite came back in
0.3.26: "Satellite (round SAT)"). Details in
docs/ARCHITECTURE.md, "Seabed (Map library)" and "Tectonic plates (Map
library)".

- **The real seabed download and conversion were never tried.** Only a
  HEAD and the first 256 kB of GEBCO's two files were read, which gave the
  layout and the download sizes (3.37 GB for Seabed, 1.06 GB for Seabed,
  small). The converter and the download were tried on made-up grids and a
  stand-in server on this PC. The first real download (about 3.4 GB, 54
  ranges) is the first real test.
- **The pack sizes are estimates.** "About 1.5 GB" (Seabed) and "about 480
  MB" (Seabed, small) come from a made-up grid; the real sea floor has more
  detail and could make the packs about 30 % larger or smaller. The disk
  check counts the larger case.
- **How long converting takes is an estimate.** A made-up grid of 10,800 x
  5,400 cells to zoom 4 took 26 s with 4 threads on a 20-thread PC (59 s
  with one; at most 194 MB of memory). The real Seabed (21,845 tiles)
  should take about 18 minutes on that PC and 25 to 35 on an ordinary one;
  Seabed, small about 5 to 8.
- **Pause while converting starts the conversion again.** Pause can be
  pressed until "Installing". Paused while it converts (also while the pack
  is being written, its last minute), the download is kept but the
  conversion's work is not: Resume converts from the start, without asking
  the server anything.
- **The disk needs room for the download, the tiles and the pack at once.**
  The download is deleted only once the pack is in place, so that a Pause,
  a close or a full disk while the pack is written never loses it: about
  7.1 GB more for a while (Seabed; 2.2 GB for Seabed, small), plus the
  4.65 GB that must stay free.
- **A weak ETag is not used to ask for a range.** If the server's ETag is
  weak (`W/...`), each range is asked with `If-Range: <Last-Modified>`
  instead (or with none, if there is no Last-Modified), and a piece whose
  `Content-Range` names another file size starts the download again.
- **Seabed, small reads GEBCO's coarser level** (30 arc seconds, about 926
  m) to download a third as much; at zoom 6 that is as sharp as a pixel.
- **At the coast the depths are GEBCO's, not the street map's.** The land
  is set to 0 m from GEBCO's Type Identifier grid and the colours are clear
  at 0 m, but the two coastlines differ a little: close in (zoom 8 and
  beyond, past the pack's zoom 7) a thin band of light blue can lie over
  the street map's shore, or a little of the sea stay plain.
- **The made-up job (`--source fake`) pauses in memory only**: it forgets a
  paused download when the engine stops. The real one keeps it on disk.
- **The plates' names are always drawn** while the switch is on (to zoom
  5), over whatever name is there: MapLibre would otherwise hide most of
  them behind the countries' names, which lie above. Where a plate's name
  and a country's meet, both are drawn, one over the other.
- **The trenches' teeth are short dashes beside the line**, not triangles:
  MapLibre has no line pattern that follows the line's side without a
  picture, and a picture would need a sprite of the app's own. They are on
  the side of the plate on top, as `make_plates.py` turns every trench.
- **The plates file is read from GitHub's `master` branch**, pinned by
  SHA-256: if fraxen/tectonicplates ever changes the two files, the download
  stops with "the map's server sent a different file than the one this app
  knows" until the app learns the new fingerprints.
- **Key E** is the tectonic plates' (P is Planes). The Contour lines'
  notice is now "Contour lines cannot be drawn on this PC: the map is shown
  without them." (it also covers the Seabed look's depth contours).

## Travel advice (9 December 2026)

The US State Department's and Global Affairs Canada's travel advice, side by
side (round AD1), and the UK Foreign, Commonwealth & Development Office's
(round AD2). Details in docs/ARCHITECTURE.md, "Travel advice".

- **Checked before use, 9 December 2026.** Both lists are answered to a
  program with no key. Neither data host has a `robots.txt` (404 on
  `cadataapi.state.gov` and on `data.international.gc.ca`). Canada's list is
  published on open.canada.ca under the Open Government Licence - Canada
  2.0, which allows any use with its attribution statement (in the credit)
  and no suggestion of endorsement. The US list is a work of the US
  Government (public domain); the service's own front page lists the
  address. **Not verified:** state.gov's copyright page and travel.state.gov
  answer a program with 403 or a browser check (Cloudflare); they were not
  got round, so their terms were not read by the engine's kind of client.
  The engine never asks travel.state.gov or travel.gc.ca for anything: their
  pages are only opened in the PC's browser when the user presses a row's
  button (travel.gc.ca's `robots.txt` disallows `/travel-voyage/` and
  addresses with a query, which the engine never fetches).
- **The US list is read in full each time.** It sends no ETag or
  Last-Modified, so every read (at most every 6 hours, only while the panel
  is on) is the whole list. Canada's is asked conditionally.
- **The two scales are not the same**, so the panel never adds, averages or
  compares them: each government is sorted and filtered on its own scale,
  and its level is coloured on its own steps 1 to 4. Canada's four levels
  are ranked 1 to 4 for that, which is the order Canada gives them.
- **One country, several US entries.** The US gives separate advice for
  some parts of a country (the West Bank and Gaza, both under `PS`); the
  column shows the highest and lists the parts. Canada's regional advice
  inside a country is only flagged (`regional`), not listed.
- **The US `Category` is not one code per place.** On 9 December 2026 the
  Department filed Gaza and the West Bank under Israel's FIPS code `IS`,
  Bonaire and Saba both under `A1`, and used a few letters of its own (`TA`
  for Tonga's newer page, `SR` for Switzerland, `MF` for Saint Martin where
  FIPS has Mayotte). So the page address comes first, the code only where
  one advisory alone carries it, and the name last.
- **Entries no country key fits are left out** and counted in the source's
  line (the US's "French West Indies", for one, is several territories).
- **Dates are each government's own** and shown as a day in UTC: a change
  late in the evening in Ottawa or Washington may show the next day.
  Canada's `date-published` also moves for changes that do not touch the
  level (wording, contacts).
- **Alerts only for a rise seen while the panel is on.** The advice kept
  from an earlier run and the first answer after the layer goes on never
  flash, so a rise that happened while the app was closed, or the panel
  off, is shown in the panel but not on the banner. The banner follows the switch "Flash a banner when serious
  news arrives".
- **The left toolbar's switch came later** (9 December 2026, with the
  toolbar's steps measured again for eleven switches): before that the
  layer was only the key V, the switch in Settings, Display, and the
  panel's own cross. In the smaller steps the switch is called "Advice"
  (its whole name would take two lines); screen readers hear "Travel
  advice".
- **The made-up advice of `--source fake` names real countries** with
  invented levels (and, in the UK-shaped column, invented parts); it is
  credited as test data.

### The UK's column (round AD2)

- **Checked before use, 9 December 2026.** GOV.UK's `robots.txt` disallows
  only `/*/print$` and `/search/all*` to every agent (and names a few
  crawlers, none of them this app); the
  Content API's paths (`/api/content/...`) are allowed. The Content API is
  documented as public, for "building services, tools and products which
  incorporate content from GOV.UK", with no key, no sign-up and "a maximum
  limit of 10 requests per second per client"; the app asks one every 2
  seconds at most. The advice is under the Open Government Licence v3.0:
  the credit carries its statement "Contains public sector information
  licensed under the Open Government Licence v3.0.", links the licence and
  says the FCDO does not endorse the app. The licence page's host
  (nationalarchives.gov.uk) is only linked, never asked by the engine.
- **The first reading is long and large.** GOV.UK's index of the advice
  carries no level, only each page's date, so every country's page (226 on
  9 December 2026, 60 to 135 kB each, about 25 MB in all) is read once, in
  rounds of 40 five seconds apart, each page waiting its turn in the queue
  shared with the news feeds (2 seconds between any two requests): about
  ten minutes or more before the UK's lines are all there (the source's
  line counts the countries still to read, and a country not read yet says
  "Not read yet: its pages are still being read (70 of 226 so far)", not
  "No advice published"). Until 0.3.20 the rounds were a minute apart and
  a country not read yet said "No advice published for this country". After that only the pages whose date changed are read, and the
  index is asked "only if changed". The pages offer an ETag too, but a page
  is only asked when its date says it changed, so it is not sent.
- **A change the UK does not date is missed until the next dated one.** The
  index gives `public_updated_at`, which the FCDO moves for changes it
  publishes; a page edited without it (its `updated_at` moves, seen on some
  pages) is not read again. A change of the level itself has always come
  with a published change note in what was seen, but that is not promised.
- **The parts are read from the page's headings.** The flags say only
  "parts" or "the whole country"; which parts is read from the headings
  under "Areas where FCDO advises against ... travel" in the page's
  "Warnings and insurance" part, with the advice the text under each gives.
  Their wording is the FCDO's and not always a place name ("All parts",
  "Parts further than 50km from the border with Belarus", "All other
  regions of Ukraine"). A heading under which the page gives both kinds of
  advice (Kenya's "Kenya-Somalia border and northern parts of the east
  coast" on 9 December 2026) is taken at "all travel", and "Some areas"
  stands in for the other kind when no heading of its own gives it. The
  flags, never the text, set the column's step: a part the text gives an
  advice no flag confirms is left out.
- **A part newly named at "all travel" does not flash.** As in AD1, only a
  part in both readings counts as a rise (a part's name is its key; a name
  longer than 40 characters is told by its start and a digest of the
  whole). "Some areas" is a part of its own at each advice, so it does
  not flash when a named part at "all travel" can no longer be read. When
  the FCDO adds an area at "all travel" under a new heading, the panel
  shows it but the banner does not; when an existing area moves up to "all
  travel" under the same heading, it flashes. A renamed heading is a new
  part.
- **Israel and Palestine both list the same areas.** The UK's two pages
  (one row each, `IL` and `PS`) named the same areas on 9 December 2026
  (Gaza, the West Bank, northern Israel and the occupied Golan Heights), so
  both rows list them and a rise there would flash twice, named "Gaza
  (Israel)" and "Gaza (Palestine)" after the page it came from. The app
  repeats the UK's pages as they are and does not judge which country an
  area belongs to.
- **Pages about several places fill several rows.** The UK's one page for
  the Cook Islands, Tokelau and Niue gives each of the three rows the same
  advice, as does the one for St Martin and St Barthelemy. Places the UK
  covers inside another country's page (Greenland and the Faroe Islands on
  Denmark's, Puerto Rico and Guam on the USA's, the Canary Islands on
  Spain's) have no UK line of their own: the page's other names are not
  used to place it, as some are not countries at all ("Sahel") or name
  another place ("Christmas Island" on Kiribati's).
- **A page with an unknown flag is left out**, not shown as "no advice",
  and counted in the source's line, until the app knows the flag.
- **A page that keeps failing is left for 6 hours.** A UK page that fails
  goes to the back of the queue; after three failures it is left until
  the next reading of the index, 6 hours on, and counted in the source's
  line meanwhile. Its country keeps what was held for it (or has no UK
  line yet). While any page was missed, that next reading asks for the
  whole index (about 300 kB) rather than "only if changed", so the page is
  asked again; the same happens for a page that is gone, cannot be read,
  or reads older than the index said (GOV.UK can serve an older copy of a
  page for a few minutes after a change): such a page is seen up to 6
  hours late.
- **A whole-country rise on a page about several places flashes once per
  row**, each named as its row is ("Cook Islands", "Tokelau", "Niue"):
  each row's advice did rise.
- **The UK's top is the whole country.** The head line and the filter's
  last step count only "against all travel to the whole country"; a
  country where the UK advises against all travel to parts is at step 2
  (or 3 with "all but essential" to the whole country), and its parts at
  "all travel" are listed under the line.

### For ships and planes (round AD3)

- **A reversed long name inside a list of EASA countries is lost.** A
  field such as "Congo, Democratic Republic of the; Rwanda" gives only
  Rwanda, because the list is cut at commas before the reversed form is
  tried. EASA was not seen writing such a list (9 December 2026); the single
  reversed names, and "Korea (DPRK)" or "Congo (DRC)", are read right.
- **The FAA's list is read from its web page.** There is no feed: the
  engine reads the page's headings and list items. If the FAA changes the
  page's shape, the list shows nothing (and its light says it could not be
  read) until the app is changed. The page was read once by hand on
  9 December 2026; its `robots.txt` allows it.
- **The FAA's areas are not given to countries.** Central America, the
  Pacific Ocean and the Persian Gulf and Gulf of Oman are listed in the
  notes above the rows (folded out) as areas; the countries around them show nothing for them. Sections
  with nothing that bans or warns (the Bahamas, Canada, Cuba, the United
  States) count nothing.
- **"Within 200 NM" is measured to the land, not to the waters.** The
  distance is to the country's outline as the map draws it (Natural Earth
  at 1:50 million, small islands may be missing), not to its territorial
  sea or economic zone, and is worked out on a flat map around each point
  (within about 1%). A warning near two countries counts for both. Without
  the place lists ("Countries" not installed in full) there are no sea
  counts at all, and the panel says so (they are looked for again every
  hour).
- **UKMTO counts only when switched on in News.** UKMTO is a News source
  the user must switch on; while it is off (or switched off, like EASA or
  NGA, in the News sources), the panel says so and counts nothing for it.
  UKMTO's site has refused the app before; then its counts are missing and
  its state shows the error.
- **NGA has no link.** Nothing of NGA's is opened (as in News); the line
  only counts. Only the kinds of warning the News layer takes are counted
  (attacks, mines, interference, things adrift, firing and exercises), not
  every warning in force.
- **Counts only show on a country with government advice.** A country that
  no government's column names has no row, so its notices are not shown.
- **An EASA bulletin that names no country** (a region) counts nowhere.
- **The made-up notices name real countries** (Yemen, Russia, Egypt,
  Kenya, Palestine, India) with made-up counts, under "These notices are
  made up (test data)."
- **The light counts the FAA's list as a source.** The bottom strip's
  Travel advice light now says "from 4 of 4 sources" when all are live.
  (The panel's words when no government's advice has come look at the
  three governments only.)
- **A country without a coast gets sea counts too.** "Within 200 NM of the
  land" is measured to the whole outline, borders included: Ethiopia counts
  the Bab el-Mandeb and Gulf of Aden reports, Jordan some points off
  Cyprus. The rule is the one the panel states; no list of coasts is kept.
- **Somaliland is counted as Somalia, Northern Cyprus as Cyprus** (and the
  Siachen Glacier as India): the map has them as lands of their own with no
  country code, and the governments' advice for Somalia and Cyprus covers
  them.
- **The FAA's "only if changed" seldom saves a download.** The page's ETag
  and Last-Modified change whenever the site rebuilds it (twice in one hour
  on 9 December 2026), so the daily ask nearly always fetches the page
  again (22 kB compressed). The checks are still sent.
- **The FAA's site may refuse the app** as it refused a plain made-up
  program name (403) on 9 December 2026 while it answered the app's own
  name. Then the list shows the error and asks again after 15 minutes,
  doubling up to a day; nothing tries to get round it.
- **Placing many warnings at once costs some seconds.** The first placement
  after a start runs in a thread at about 0.2 ms a position (a few tenths
  of a second for a usual day's warnings); the most the caps allow (4 files
  of 400 warnings with 40 positions each) would take about 13 seconds,
  less with the positions of one warning sharing their finds.
- **A fault in the counts stops them until Travel advice is switched off
  and on.** The governments' advice goes on; the fold-out above the rows
  says the counts stopped. Not seen; guarded against.

## Globe spin by a fling (9 December 2026)

- **No way to set the globe turning from the keyboard.** A fling needs a
  mouse, a pen or a finger. The old Settings switch could be reached with
  the keyboard; it is gone, as the owner asked.
- **Tried with a mouse only.** A finger's fling goes through the same
  MapLibre drag events, but no touch screen was tried. In the browser tests
  Playwright's mouse moves come about 35 ms apart, so how fast a fling
  starts there depends on the PC's load (350 to 1,370 pixels a second in
  the runs so far); the cap at 1,400 itself is tested in the unit tests
  only.
- **The engine still keeps `globe_spin`.** Nothing reads it now; it stays so
  that settings files that have it load as before.
- **The fast start is not judged on a slow PC.** Only the frames at the slow
  speed are watched, so a PC that draws the fast start badly stutters for
  those few seconds after each fling. Judging the fast start (when tiles
  come in quickly) stopped flings for good on PCs that turn the globe well
  at the slow speed, so it was left.
- **The wind's still arrows are worked out again while the globe turns.**
  On a PC that fell back to the arrows, Spin's turning carries the view
  out of the arrows' box a few times a second in a fling's fast start, and
  they are worked out afresh each time (MapLibre does not count Spin's
  steps as a move, so the "only at rest" rule does not hold them back).

## The polish round (9 December 2026)

No "off" under the left switches, Travel advice on the left, city lights
fading with zoom, panels sliding in and out, and the time at the middle of
the map. Details in docs/ARCHITECTURE.md, "Travel advice", "Day and
night", "Panels slide in and out" and "The clock: the time at the middle
of the map".

- **The third time gives way after the weather's words.** Where the top
  strip has no room for it, the weather readout's name, its "average in
  view" and then its conditions ("Overcast") are hidden for it first (they
  are in the readout's tooltip); only where it does not fit even then is
  the time at the middle of the map not shown, rather than squeezing the
  name or the counters. Its room is measured, so whether it shows at a
  given width depends on what the readouts say at that moment: with every
  readout on it showed from 1080 pixels wide up, and below that sometimes
  (measured over Tokyo and Buenos Aires).
- **The zone is the one at the exact middle of the map.** Near a border
  the time shown is the zone of the point at the centre, which may not be
  the one most of the view lies in; in a wide view it is only the time at
  the middle, and the tooltip says so. The zone shapes in the lookup are
  simplified, so within a few kilometres of a zone border, and in a few
  small enclaves, it can name the neighbour's zone. Out at sea it shows
  the nautical zone (one hour per 15 degrees), which ships may not keep.
- **Disputed borders follow the zone data, which takes no side but has to
  draw a line.** Where a border is disputed the zone shown is whichever
  the data puts there: at Kargil, in Ladakh, where clocks keep India's
  UTC+5:30, it shows "Karachi", UTC+5; the sea off the Paracel Islands
  shows "Shanghai". The data comes from OpenStreetMap's lines, through
  timezone-boundary-builder.
- **Antarctica has no time zones of its own.** The zone data lends parts
  of it a mainland's zone (South Africa's, Western Australia's,
  Argentina's); south of 60 degrees south the strip then says
  "Antarctica", with that zone's time and a note in the tooltip, and a
  station's own zone ("McMurdo", "Vostok") keeps its name. The time shown
  is still only the zone data's, not the station's nearest.
- **The zone names a city, not the place.** "Tokyo" stands for the whole
  of Japan's time, "Paris" for France's; the tooltip gives the zone's full
  name. A long city name is cut with "...".
- **The lights fade by zoom, not by how busy the streets are**: from zoom
  5 to 8 for every town alike.
- **Slides, and the panels' own content.** A panel's list or chart is let
  go only once it has slid away (190 ms), not at the moment it closes. A
  panel that closes is closed for the keyboard, the pointer and screen
  readers at once; only its picture lingers. Tests wait for `data-slide`
  to settle before measuring a panel.
- **The weather card, the alert banner and the search box do not slide**;
  the large camera picture only comes in (it goes at once).
- **The map jumps sideways when the details panel opens or closes.** The
  map gives the panel its room, or takes it back, at once (about 150
  pixels for a map centred on the window), while the panel slides; for
  the first few frames of a slide in, a strip of the window's dark
  background shows between the map and the panel. The jump was there
  before the slide; the slide makes it easier to see.
- **A slide in a window drawing no frames** (hidden or minimised) is called
  done 1.5 seconds after its length; a page so busy that its first frame
  comes later than that also has it come to rest at once.

## What's new (10 December 2026, 0.3.24)

A few plain lines per version, shown once after an update, again from
Settings, About, and for a version on offer. Details in
docs/ARCHITECTURE.md, "What's new".

- **0.3.23 and older offer 0.3.24 the old way.** Their What's new opens the
  release's page in the browser; only from 0.3.24 on does an offer show
  what the new version brings in the window. After the update to 0.3.24
  the panel shows by itself, as it should.
- **Going back below 0.3.24 forgets what was seen.** An older version does
  not know the setting `whats_new_seen` and drops it the next time it saves
  the settings; updated again later, the notes since the version updated
  from show once more. (Going back to 0.3.24 or later keeps it: a version
  gone back to never shows by itself.)
- **Only the newest release's notes show in the offer.** GitHub's answer
  names one release; a copy several versions behind sees the newest one's
  lines on offer, and every version's after the update.
- **"Start now? N" in Install gives no hint.** Running Install over an older
  copy and answering N, the next start by hand has no `--updated-from`: the
  engine then takes the newest version below this one as seen (so only
  this version's notes show), unless settings.json already says otherwise.
- **A copy set up from the source never opens it by itself.** It shares the
  data folder with an installed copy and would mark the notes as seen for
  it; Settings, About, What's new works there as everywhere.

## The Moon (round MOON)

The real Moon in true depth and its close-up (10 December 2026, 0.3.25).
Details in docs/ARCHITECTURE.md, "The Moon" and "Looking at the Moon".

- **No way in by the keyboard yet.** The Moon's card and its close-up need
  a pointer; the owner chose to add the keyboard's way in a later round.
  Inside the close-up the arrows, Home, + and - and Esc work.
- **A Moon in front covers what is under it.** At rest and at full
  strength, a ship or plane under the Moon cannot be pointed at or clicked
  there (the Moon's card shows instead). Dragging the globe fades the Moon
  to a quarter; moving the map a little brings the ship out from under it.
- **Simplified sky.** The Moon's axis is taken as the ecliptic's pole (the
  true one is about 1.5 degrees off), with no libration, and the earth's
  shadow is not drawn on it (an eclipse of the Moon shows as a full Moon).
  Its size and distance are made up so that it fits on the screen, as
  before.
- **The seam at 180 degrees.** The pictures wrap round without a line, but
  WebP's compression leaves the two edges a few levels apart; looked at
  very closely in the close-up, a faint straight line may show on the far
  side.
- **Not tested in a window test:** the slow-PC rule (the close-up drawn at
  1x pixels with the 2K map after 60 slow frames; its rule is unit-tested),
  WebGL lost and given back, and the two-finger pinch on a touch screen.
  The headless browser draws with a software GPU, so what the Moon costs
  on a real graphics card was not measured.
- **The sharp picture stays in memory.** The 4K colour map (about 45 MB of
  graphics memory) is loaded as soon as the pointer is on a Moon that can
  be clicked, so that its upload does not hold up the flight into the
  close-up, and it is kept until the app closes (letting it go would mean
  loading it again at the next close-up).
- **The pictures add about 1.5 MB to the install** (2K and 4K colour maps
  and the 2K relief map, WebP). `tools/make_moon.py`, which makes them, needs
  `tifffile` and `imagecodecs` installed by hand; the app never runs it.

## Satellite (round SAT)

The Satellite look and its two maps in the Map library, and the Dark, Light
and Neon looks taken out (10 December 2026, 0.3.26). Details in
docs/ARCHITECTURE.md, "Satellite (Map library)".

- **The real download and conversion were tried by the developers once.**
  Every test uses a small made-up VersaTiles file on a stand-in server on
  this PC. On 10 December 2026 the real "Satellite, small" map (2.85 GB)
  was downloaded end to end with the app's own code, paused once and
  resumed: about 9.3 minutes on a connection of about 3 to 8 MB a second,
  and about 8 seconds to copy into the pack on an SSD. The 9.12 GB
  "Satellite" map was not downloaded for real; it uses the same code and
  the same single run of bytes.
- **Copying the pictures is slower on an older hard disk.** The pictures
  are copied in the order the pack needs, which jumps about inside one part
  of the download at a time: quick on an SSD, slower on a spinning disk.
- **VersaTiles may rebuild its satellite file** (it is marked "Alpha"). The
  sizes shown may then drift a little; a download is not refused for that,
  and the app says so. A rebuilt file more than 25 % bigger than this
  version of the app offers is refused until a newer version offers it. If
  the file changes during a download or while it is paused, the download
  starts again from zero.
- **Near coasts, a square edge may show in the water** while the photos
  fade out (zoom 10 to 11.5 with the bigger map, 9 to 10.5 with the small
  one). The open sea's photos come from zoom 8 and lie under the coast's
  photos of zoom 9 or 10; while they fade, both are half see-through, so
  inside a coast photo's square the photo fades more slowly than in the
  open sea next to it (at zoom 10.75 about three quarters of the photo
  against a half). Fading the street map's water from the photo's own sea
  colour keeps the step small, but it cannot remove it. It was seen on a
  real coast (Lisbon, about half way through the fade) as a straight edge
  in the sea that shows only while zooming through. The planned fix, for a
  later round, is to keep the photos solid and fade the street map in
  above them instead.
- **Airport outlines keep the colours meant for dark maps** (lavender) on
  the Satellite look, also past zoom 11.5 where the pale street map shows.
  They stay readable there.
- **With a small street map the streets are few.** Past zoom 11.5 the
  Satellite look shows the street map; with the Basic street map (zoom 8)
  it is stretched and shows few streets. A sharper street map shows more.
  The fade does not move for it.
- **An app update stops a running satellite download**, as it does any
  download: press Resume afterwards. It carries on from where it stopped.
- **The open sea past zoom 8 needs the file's sea pictures to zoom 8.** If
  VersaTiles changes that, the sea past zoom 8 shows the street map's pale
  blue.
- **The photos look a little soft at their top zoom** on screens scaled to
  125 % to 200 %.
- **The street map's pale country names are not darkened over the weather
  colours on the Satellite look** (past zoom 10.75, where they show): the
  rule that darkens them reads plain colours only.
- **On the globe, the ice band lies under the photos**, so it does not show
  on the Satellite look.
- **Keys 3 and 4 do nothing now.** They were the Dark, Light and Neon looks'
  (with 2); nothing says so on the map (there is no room for a line in the
  toolbar); What's new tells.
- **No Satellite without a street map:** like Terrain and Seabed it takes
  its names and borders from the street map, so a fresh install needs a
  street map first.

## More news sources (round NEWS)

Twenty-nine more news sources (10 December 2026, 0.3.27): a coast guard, EASA's
news, ports, regional and local news from Latin America, Africa, the
Middle East, Asia, the Pacific and Europe, NOAA's tsunami messages and
NASA's natural events. Nineteen start on, ten start off. Details, with the
before and after of what the Area button can find, in docs/ARCHITECTURE.md,
"More news sources (10 December 2026)".

- **Gaps left.** Nordic countries: only Iceland Review. Yle and Radio
  Sweden block AI bots; the Norwegian and Danish broadcasters were not
  checked. Oceania: only Post-Courier (Papua New Guinea); RNZ and ABC block
  AI bots, Islands Business forbids bots, Samoa Observer blocks. India: the
  government's PIB is held, because its English address turns into the
  Hindi one for a plain program; only Maritime Gateway (ports) covers
  India. The polar seas have no news source.
- **Left out:** CNA (Mediacorp's terms, 7.1 (g), forbid any robot or
  automatic device), Panamá América (its feed holds only opinion columns
  and a cartoon), Asharq Al-Awsat (300 items a read: too heavy).
- **Al-Monitor** was planned, but its site turned the app away on 11
  December 2026, so it is left out; it can be looked at again later.
- **Anadolu Agency starts off:** no terms of use could be found, and it
  sells its news; its "Information Policy" page was not read. **Manifold
  Times starts off:** its terms could not be read (its site answered 403).
- **Bangkok Post** (off until switched on): its feed does not mark agency
  stories. The app leaves out links under /world/ and titles that name AP,
  AFP or Reuters, which may miss some.
- **Agência Brasil:** headlines in Portuguese; only country names are
  matched in Portuguese (towns and regions as the lists write them);
  partner-agency stories are known only by their by-line. Its headlines
  are filed under the topic Other: the topic words are English only, so a
  Portuguese headline gets no symbol and never sets off the alert banner,
  even for a ship sinking. "Irã" (Iran) is found as "Ira" with its capital,
  so an English headline naming a person Ira counts for Iran too. It starts
  on by the lead's decision (the owner's standing "follow your own
  recommendations"): its English page allows reuse with credit, but its
  Portuguese page limits reuse to media outlets for journalism, and the EBC
  portal's terms speak of personal use only (all three quoted in
  ARCHITECTURE). Only the headline and link are shown.
- **Regional news never sets off the alert banner,** except a ship
  sinking: a real emergency in a regional headline is in the list only
  (unless a trade feed tells the same story worse: the worse telling
  counts).
- **Regional items can crowd the News map.** Items of severity 1 that name
  a place and a disruption get a circle; a busy war feed (Ukrinform) can
  put many circles up, and they share the limit of 200 pins.
- **NASA EONET:** no written terms (NASA's own work is usually free of
  copyright in the US; not confirmed for EONET). The bad-point check needs
  the place lists: without them every point is kept. It is loose on
  purpose (a town of the named region within about 1,000 km). A wrong point
  whose title names no checkable region is kept, and so is one whose title
  names only a country (country names are not checked, because volcano
  titles name the ruling country of overseas islands). Icebergs are on the
  Hazards layer only, not in the News list. The News asks for at most 200
  events of the last 30 days: in a very busy fire season the oldest open
  ones may be missing. With News and Hazards both on, EONET is asked up to
  5 times an hour.
- **Tsunami messages** come only from the two US centres (the Pacific, and
  the US, Canadian and Caribbean coasts). This is not a warning service:
  follow your local authorities.
- **The store holds up to 3,000 items, 100 a feed,** and the News list
  shows the newest 300. A very busy feed keeps only its last hours (Premium
  Times, Anadolu Agency).
- **The first switch-on of News asks about 70 sources one after another,**
  2 seconds apart: the list fills over about 3 minutes.
- **Each new feed was fetched once, on 9 or 10 December 2026, to check it;** the
  tests use small made-up feeds in the same formats. The real window with
  all 71 sources on has not been looked at by a person.

## TL;DR (round TLDR)

A short TL;DR above the Open button of an official notice (11 December
2026, 0.3.28): written on this PC by a local AI (Ollama) when one is
running, or else the notice's opening lines. Details in
docs/ARCHITECTURE.md, "TL;DR in a news item".

- **The AI may be slow on a small PC.** Without a graphics card a small
  model often takes 20 to 45 seconds. After 45 seconds for the AI, or 70
  seconds for the whole TL;DR, the opening lines are shown instead (or
  nothing, for a short notice whose text is already shown).
- **Each TL;DR loads the model and unloads it at once** (`keep_alive` "0"),
  a few seconds each time. That also unloads the model if another program
  on the PC had the same model loaded; it loads again when that program
  next asks. The app asks with a context size of 2048, so if that model is
  already loaded with another context size Ollama loads it again (slower
  that once).
- **If Ollama is started after a TL;DR was made without it,** that TL;DR
  is reused for a minute before the app asks Ollama again.
- **Left out:** Agência Brasil (its Portuguese page limits reuse to news
  media for journalism, its English page allows reproduction with credit:
  a question for the owner later); every press source; NASA EONET (its
  terms were not verified), GDACS and IMF PortWatch.
- **NGA and the FAA** are taken as US government works in the public
  domain; no written terms were found for either.
- **Taking the text out of a page may miss** on an unusual page. There are
  hints for GOV.UK, EMSA, EASA and the EIA; if a site changes its page
  layout, a TL;DR may say "too little text" or use the wrong block.
- **The app's own fact lists** (USGS, NOAA's hurricane centre, the FAA,
  EASA's bulletins) are usually under 200 characters and get no TL;DR.
- **A notice text of 200 to 699 characters gets a TL;DR only from the AI:**
  its opening lines would repeat the text shown just below.
- **UKMTO starts off and its site refuses the app** (HTTP 403), so its
  TL;DR is rarely seen. **The EIA's TL;DR shows only when EIA is switched
  on** (its feed address is disallowed by its robots.txt, which is why it
  starts off).
- **A page that could not be reached** (or whose robots.txt could not be
  reached) is tried again only after 10 minutes.
- **While the pointer rests on or right next to a control below the
  TL;DR** (Open, Show on map, a link), a finished TL;DR that would change the block's height
  waits until the pointer moves off it, so that nothing jumps under it.
  With the pointer resting on Open, the block may say "Writing a TL;DR..."
  until the pointer moves.
- **The tests use made-up pages and a fake Ollama.** The real window has
  not yet been tried by a person against real notices' pages and a real
  AI model.

## Travel advice on the map (round AD4)

Map colours and a Travel advice section on the country card (13 December
2026, 0.3.29). Details in docs/ARCHITECTURE.md, "Travel advice", "On the
map and the country card". Government travel advice for travellers, not a
military alert or threat level.

- **Parts are stripes over the whole country.** The app has no outlines of
  regions, so where a government's advice is higher for only part of a
  country, the whole country gets thin stripes in the part's colour over
  its whole-country colour. The card names the parts in words.
- **The colour is the highest level among the governments chosen,** their
  steps lined up by position (each has four, "do not travel" on top). The
  UK has no whole-country step 2 (its step 2 is "travel to parts"), so with
  only the UK chosen a country is uncoloured, orange or red, plus stripes.
- **Canada's "regional advisories" carry no level** in its feed: no stripes
  come from them. The card shows Canada's own words, which say "(with
  regional advisories)".
- **The colours need Country outlines** (Settings, Display). The outlines
  come with the app since 0.3.30, so the place lists are no longer needed
  for them.
- **The first start after the update asks the US's and Canada's advice
  again once:** their kept files had no whole-country level. The UK's kept
  file is worked out again from what was kept and is not asked again early.
- **A country is coloured on Natural Earth's outline for its two letters.**
  Advice for a place with letters of its own but no outline of its own is
  in the Travel advice panel only (nothing to colour, and no card). Natural Earth draws
  France together with French Guiana, Guadeloupe, Martinique, Reunion and
  Mayotte, Norway with Svalbard, and the Netherlands with Bonaire, Saba and
  St Eustatius, so those places take the mainland's colour even where a
  government gives them a level of their own (their own level is in the
  panel). Somaliland, Northern Cyprus and Siachen have outlines but no
  government publishes advice under their own name, so they get no colour
  (never a neighbour's). The US's advice for the West Bank and Gaza (it has
  none for the whole of Palestine) shows as stripes only.
- **With a weather map on, the map colours lie over it.** Switch Map colours
  off to read the weather colours exactly.
- **The legend's swatches are solid, the map's colours see-through,** so
  over the map the colours look lighter (on Terrain and Seabed the red step
  looks pink) or darker (on Operations the yellow looks olive) than in the
  legend. Each step is still told apart.
- **Where the US or Canada gives a part a higher level,** the panel's row
  shows that part's level (its highest), while the card shows the whole
  country's level with "(higher for part of the country: see Parts)", as
  the map colours it.

## Satellite layers (round SAT1)

The From satellites card: Live clouds, Fire hot spots, Volcanic ash and
Aurora (0.3.31). Details in docs/ARCHITECTURE.md, "From
satellites (round SAT1)". All four are off until switched on.

- **Europe, Africa and the Indian Ocean get hourly pictures, and older
  ones** (0.3.33). NASA has no pictures of the strip from 5 degrees west to
  70.5 degrees east, so its live clouds come from NOAA's world mosaic
  (GMGSI), which includes the Meteosat satellites' pictures. They come once
  an hour and are 40 to 105 minutes old (25 to 35 elsewhere), and they are
  coarser, about 8 km a pixel. At 5 degrees west (through Britain, Spain and
  West Africa) and at 70.5 degrees east (Pakistan and west India) the
  pictures on each side can be up to about 105 minutes apart, so moving
  cloud can jump at those lines. A file that arrives with parts missing is
  filled from the hour before (and when parts are missing several hours
  running, from the last good picture, at most 3 hours older), and the
  card then says "parts from" that hour; parts with no picture within 3
  hours stay empty, and the card says "Parts of Europe, Africa and the
  Indian Ocean: not available now." Each update is about 7 MB (about 175
  MB a day if Live clouds is left on all day); nothing is fetched while it
  is off. The strip's pictures end at about 72.7 degrees north and south,
  so from about 72 degrees it fades out sooner than its neighbours. In the
  far north and south, where NASA's GOES-East and Himawari pictures end
  before the joins, the hourly pictures fill in under them, so those
  places are hourly too.
- **Cloud can look a little different across the joins** at 5 degrees west
  and 70.5 degrees east. The hourly pictures' colours were matched to
  NASA's on one evening hour (15 December 2026), and NASA's pictures see
  the joins at a slant, near the edge of what their satellites can see,
  where cloud looks colder and so whiter. Moving the joins halfway between
  the satellites would make this smaller, but more of the map would then
  be hourly; for now they stay where they are.
- **How old each layer is.** The clouds are about 25 to 35 minutes old,
  and 40 to 105 minutes over Europe, Africa and the Indian Ocean (the card
  says how old). Fire hot spots cover the last 24 hours, and a
  spot can be several hours old; the files are read at most every 30
  minutes. Each ash warning holds for up to about 6 hours from when it was
  issued. The aurora map is a forecast for 30 to 90 minutes ahead.
- **The clouds are infrared pictures shown as white:** the higher and
  colder the cloud, the whiter. Thin or low cloud, and fog, may not show.
  Areas past about 70 to 75 degrees north or south are left empty (the
  satellites see them too slanted). The pictures are sharp up to zoom 5
  and then get softer: GIBS lists these pictures only up to zoom 5, though
  the satellites' pictures are a little finer. In one try GIBS did serve
  the two GOES satellites at one zoom more, but not Himawari. When GIBS is busy or
  refuses some pictures, the card says "Some cloud pictures could not be
  fetched just now." and those parts stay empty for a while.
- **In winter, frozen ground can look like cloud.** The pictures are
  infrared: very cold ground, such as Alaska or Siberia in winter, looks
  as cold as high cloud, so those areas can show as solid cloud up to the
  fade near 70 to 75 degrees.
- **The NASA FIRMS licence page could not be read** during the build (it
  refused the request); the hot spots are credited to NASA FIRMS, as NASA's
  open data usually asks.
- **Hot spots are not all fires.** Satellites see heat: gas flares,
  volcanoes and factories show too. Detections the satellites marked as low
  confidence are left out. One fire can show as two spots when both
  satellites saw it (they pass about 50 minutes apart). Zoomed out, the
  spots are thinned to the strongest in each area; zoom in to see each.
- **Ash areas are aviation warnings** of where an ash cloud is and how
  high, not a forecast of where ash falls. Only international warnings are
  read: an ash warning issued only in the United States' own (domestic)
  format may not show. Click the label of an area or its mark (not the area itself) for its details
  and the full warning text.
- **The radio fade map's file layout was checked once against the live
  file** and matched; if it ever cannot be read the card says "The radio map
  could not be read." and the aurora still shows.
- **No layers panel.** The four switches are on their own card, opened
  from the "From satellites" button in the bottom bar (key K), as both
  toolbars are full.
- **Some live cloud pictures can be 10 or 20 minutes older than the
  newest.** NASA lists a new picture a little before all of it is ready;
  until it is, that part is drawn from the picture before, and the card's
  time says which picture is shown. After the map moves away from such a
  part, the card may still name the older picture for up to 10 minutes.

## Weather under the mouse (round WC1)

The small weather card that shows where the mouse rests while Weather is on
(0.3.32). Details in docs/ARCHITECTURE.md, "Weather under the pointer
(round WC1)".

- **It is the model's current weather for a square of about 5 km,** not a
  reading at a weather station, and not for navigation. Two spots in the
  same square get the same card.
- **The local time is Open-Meteo's time zone for the spot.** Out at sea
  it is the nautical zone (one hour per 15 degrees), as in the top strip's
  clock. Within a few kilometres of a zone border it can name the
  neighbour's zone (the square on top of Everest answers China's UTC+8, not
  Nepal's UTC+5:45). Both the time zone and the rain chance were checked
  against the live service on 15 December 2026; if the rain chance ever
  does not come, that row is simply left out.
- **While the map moves on its own the card stays only as long as the
  mouse is over the same 5 km square.** Following a ship or plane keeps it
  for minutes; a spinning globe or a fling soon carries another square under
  the mouse and the card goes. Once the map stops, move the mouse a little
  for a new card.
- **No card on touch screens:** a long press there drags or zooms the map.
  Mouse and pen work.
- **The card and the readout share one daily allowance** (9,000 points a
  day, inside Open-Meteo's 10,000, and 4,500 in any hour). A great deal of
  pointing can pause the card for a little while ("Weather here is paused
  for a little while...", until the hour's share frees up) or, on a heavy
  day, for the rest of that day ("Weather here is paused for today...");
  the readout keeps the last 1,000 points of the day for itself and goes
  on.
- **The daily allowance is counted while the app runs.** Closing and
  reopening it starts the count again, so a day of heavy pointing with
  restarts could go past Open-Meteo's free 10,000.

## Disease outbreaks (round OB1)

The CDC's travel health notices in the Hazards layer, with CDC's own Level
1 to 4 (0.3.34). Details in docs/ARCHITECTURE.md, "Disease outbreaks".

- **CDC's feed sends no ETag and no Last-Modified.** The app asks "has it
  changed?" with the date of CDC's own last answer, which CDC answered with
  "not changed" when tried on 16 December 2026. If it ever stops doing so,
  each round reads the whole feed again (about 24 kB, 5 kB as sent), at
  most every 6 hours and only while Hazards is on; an answer that is the
  same as the last one is not read again.
- **CDC's general page about reuse was not read.** It is on www.cdc.gov,
  which refuses the app ("403 Access Denied"), so the app never asks it. The
  notice pages say nothing about reuse themselves; they are works of the US
  Government, public domain in the United States, and the app credits and
  links the CDC anyway. The owner may want to read that page in a browser.
- **A notice for a province or two is shown at the middle of the country.**
  "... in the North and East Provinces of Testland" stands at the country's
  label point, not at the provinces; the card's title says where.
- **Places without an outline of their own are in the list only,** except
  France's five overseas regions (French Guiana, Guadeloupe, Martinique,
  Reunion and Mayotte), whose points are written into the app. Another
  territory folded into its country's outline in the built-in country file
  would not get a symbol; its notice says "(not on the map)" in the list.
- **Outbreaks never flash the alert banner,** not even a new Level 4. The
  levels are travel advice, not warnings of something happening now; this
  can be changed later if wanted.
- **The date is CDC's,** when the notice was posted or last updated, not
  when the outbreak began. CDC gives a date without a time (always midnight
  US Eastern), so the card shows the day only. A notice without a date the
  app can read is left out (Settings says how many could not be read).
- **"Also in" uses the map's country names,** not CDC's words: a notice
  for "Finland, Norway, and Czechia" lists "Czech Republic" on Norway's
  card. The title above it is CDC's own.

## Disease outbreaks (round OB2)

The UK's TravelHealthPro and, if switched on, WHO's Disease Outbreak News
join the CDC's notices; the same disease in the same country is one
outbreak (0.3.35). Details in docs/ARCHITECTURE.md, "Disease outbreaks",
"More agencies".

- **Canada's travel health notices are not shown.** No feed or data file
  exists, and the terms page they point to is on www.canada.ca, which
  refused the app (the connection was reset, 16 December 2026), so the
  terms could not be read. The owner may read
  https://www.canada.ca/en/transparency/terms.html in a browser; a later
  round could add them.
- **TravelHealthPro's feed holds only its 20 latest reports, with no links
  of their own:** "Open TravelHealthPro (UK)'s page" goes to its Outbreak
  surveillance page, not to the report. It sends no ETag or Last-Modified
  and ignores "has it changed?", so its list (about 10 kB) is read each
  time, at most every 6 hours and only while Hazards is on.
- **TravelHealthPro and WHO give no levels.** Their reports are grey and say
  "Report"; they are never ranked against CDC's levels. Sorted by level,
  they come after CDC's notices.
- **WHO's outbreak news is off at start.** WHO's copyright notice allows
  extracts for research or private study only, so it is switched on by the
  user only, and only an extract of at most 300 characters is shown, cut at
  the end of a sentence and never reworded, with the article's address.
- **WHO's article addresses are usually its news number,** but one was seen
  made of the title's words instead; the app accepts any plain address of
  letters, digits and dashes there and always opens it on www.who.int.
- **Disease names are matched only through a fixed table or the very same
  words.** A disease one agency writes another way shows as a separate
  outbreak until the table learns that spelling. Words that name several
  diseases ("avian influenza" without its type) are never matched to one.
- **Reports older than 90 days leave the list,** even if the outbreak goes
  on, and an agency's older reports of the same disease in the same place
  are folded into its newest.
- **TravelHealthPro's own words include case and death counts.** The app
  shows them as written and computes nothing from them.
- **Grouping is by country.** Two agencies' reports of the same disease in
  different parts of one country are one outbreak; one worldwide or
  regional notice is never grouped with a country's.
- **One sign per outbreak in a country.** When one agency has several
  notices of the same disease in one country (the CDC's Level 4 for two
  provinces and its Level 2 for the country), the map shows only the
  highest level; the others are rows of their own in the list and lines of
  their own on the country's card, whose **Show** opens their own card.
- **WHO's yearly reports are left out.** A WHO item whose title ends in a
  year ("... Activities - 2025") is not an outbreak, so it is not shown and
  not counted.

## Busiest places in the news (round W1)

The News tab's "Busiest places" view counts the stories of the last 24
hours by country and named sea (0.3.36). Details in docs/ARCHITECTURE.md,
"Busiest places in the news".

- **It is a count of headlines, not a measure of danger.** A place many
  publishers write about is not more dangerous for it; the colour is only
  that of its most serious story.
- **Only what the app holds is counted:** the switched-on sources, the
  ticked topics, and stories the feeds still carry. A quiet feed or a
  source switched off makes a place look quieter.
- **A headline naming only a town or a region, with no position, is not
  counted for its country,** and a story at sea with no named sea counts
  for nobody. The footnote says how many stories name no place.
- **Names can mislead.** A country is counted when a headline names it, so
  a story about trade with Greece counts for Greece. Ships named after a
  country, and the names of seas ("Gulf of Guinea" is not Guinea, "Sea of
  Japan" not Japan), are refused, but other uses of a name may slip
  through: "Michael Jordan" counts for Jordan, "Turkey prices rise before
  Thanksgiving" for Turkey, "Savannah, Georgia" for the country Georgia,
  and "Halifax, West Yorkshire" is placed at the port
  of Halifax in Canada.
- **A country's card still counts a sea's name for the country** ("Gulf of
  Guinea" for Guinea); only this view leaves the sea's name out.
- **A named sea counts when its name is written as a name** ("Red Sea",
  "Gulf of Mexico"); written in small letters ("the red sea") it is not
  counted.
- **Stories that only name a country are all shown at the country's
  centre,** so several may look like one circle on the map.
- **A place with more than 100 stories** opens with its newest 100; the
  count line says so ("140 stories ..., the newest 100 shown").
- **A port just outside the country outlines** counts for the nearest
  country within 50 km; a port on a border could be given to the
  neighbour.
- **A country's card can show another count.** The card counts every story
  it holds that names the country or lies in it (up to 7 days old), not
  only the last 24 hours, and has no port rule.
- **A place's news is taken at the click** and is not refreshed while it
  is on show; go back to the list for the latest count.
- **Just after a topic is ticked,** the list may for a moment show the old
  count, until the setting reaches the engine (about half a second).
- **One story can count for several places** (a country and the sea it
  lies in, or two countries it names), so the counts do not add up to the
  number of stories.

## World today (16 December 2026)

Short world events from Wikipedia's Current events page, under the busiest
places in the News tab (0.3.37). Details in docs/ARCHITECTURE.md, "World
today from Wikipedia".

- **It is Wikipedia's page, as volunteers keep it.** Events are added,
  reworded and removed during the day; the app shows the copy it read last
  (at most every 30 minutes) and an edited event comes back as a new one.
  Some events may be missing or worded differently from the page as you see
  it now; "On Wikipedia" opens the day's page itself.
- **Early in the day (UTC) today is often empty:** the group then opens on
  yesterday and says "Nothing yet for today". Wikipedia's days are UTC
  days, so "Today" can differ from your own date in the evening or the
  morning.
- **The page's layout can change.** The app reads the page as Wikipedia
  lays it out today (and the older way it was laid out); if that changes so
  that no event can be read in any of its seven days, the app says the page
  was not understood and keeps showing, and keeping, the last copy it read
  until a new version of the app reads the new layout. A change that loses
  only some events cannot be told from a quiet day.
- **The text is shown as written, with two changes the credit names:** an
  entry over 600 characters is shortened (ending in "…"), and the outlets
  it cites are listed apart under it ("Cited: ...") instead of in its
  sentence.
- **The places are found from names and links,** with the busiest places'
  rules: a water's name is no country's, and a town counts only inside a
  country the event names. A town needs a link to its article: "Nyala,
  Sudan" or "Portland, Maine" is looked for only in that country or region,
  and a title with anything else in brackets ("Georgia (U.S. state)") or
  that is the name of a region ("Florida") is not taken for a town of that
  name elsewhere. Of two towns of one name, the bigger is taken only when it
  is ten times the other; otherwise neither, so some events get no town.
  The Gaza Strip, the West Bank, England, Scotland, Wales and Northern
  Ireland count as their country when linked. The topics above an event
  add countries only, never a sea. An event that names a place only in
  passing ("talks in Geneva about Sudan") gets a chip for it. No marker is
  drawn for an event naming only countries, or places more than 100 km
  apart; several events at one place share one marker.
- **Without the place lists** almost no markers are drawn: only events whose
  own sentence names one of the built-in seas or straits (2 of 56 events in
  the week checked). Countries are still found.
- **The diamonds are small and lie under the news circles,** which win the
  pointer where both stand.
- **The last copy is kept on this PC** (`news\world-today.json` in the
  data folder, at most three days, replaced each time): the one thing of
  the news kept besides the read marks. It is not removed when the source
  is switched off; it is simply not shown.
- **maxlag is not used:** it is a parameter of Wikipedia's programming
  interface only, and the app reads the ordinary (cached) article page.
- **Checked against the live page on 16 December 2026** (by the engine's own
  reader, outside the app: all seven days and their events matched), but
  not yet shown in the window with live data; the tests use a made-up page
  in the same shape.

## Favourites, part 1 (16 December 2026)

- **Recorded only while the app runs.** Nothing is recorded while
  Planeteer - MAATS is closed, so a favourite's positions have gaps for
  every time the app was not running.
- **Only what the app already receives.** No feed is asked anything for a
  favourite. Planes are received only round the area on screen and ships
  in view or in the live streams, so a favourite far from the map shows as
  "Out of range" with when and where it was last seen, and nothing is
  recorded for it meanwhile.
- **Planes hidden at their owner's request are never kept.** One cannot be
  starred; one that becomes hidden after it was starred loses every
  position kept of it at once, and its row shows only that it is hidden.
  If the feed later stops saying it is hidden, recording starts again from
  nothing.
- **A plane is known to be hidden only once the app receives it.** The app
  learns of an owner's request from what the feed sends with the plane. A
  starred plane that becomes hidden while it is out of range, or while the
  app is closed, keeps its recorded positions, and its row keeps saying
  "Out of range" with when and where it was last seen, until the app
  receives it again (which may never happen within the year they are kept).
  The same holds when its positions could not be deleted even at closing
  (the file locked by another program).
- **The cap on all positions does not share fairly.** Past 1,000,000
  positions in all the oldest tenth go, whichever favourite they belong to.
  Many starred planes in view (each kept every 15 seconds) can therefore
  take the older history of ships that report far less often, well before
  the year is up. A fairer share per favourite is for a later part.
- **An MMSI can pass to another ship** (a ship is sold or a number reused).
  This is not detected yet: the new ship's positions would follow the old
  one's under the same favourite.
- **No tracks on the map, no voyages and no export yet.** The positions are
  kept for the next rounds; part 1 shows only the list and the star.
  (AMENDED 0.3.41: export and import are there now; see part 1b below.)
  (AMENDED 0.3.42: trips, the track on the map and CSV/GPX files of one
  favourite are there now; see part 2 below.)
- **Settings, Data counts the whole favourites folder,** the database's
  write-ahead file included, so the size can stay a little above what the
  positions alone take until SQLite folds that file back in.

## Favourites, part 1b: export and import (20 December 2026)

- **Not tried with the real Save and Open boxes in the tests.** Every test
  uses stand-ins (the engine tests' own, and the fake-only test route's
  made-up boxes in the browser test); the real boxes of pywebview over the
  app's window were not opened by this round's checks.
- **The file is plain.** It is packed JSON, neither locked nor encrypted:
  anyone who has it can read the names and every position of your
  favourites. It holds a hidden plane's address (only as hidden, with no
  name, time or place), so that the PC it goes to deletes what it holds of
  that plane.
- **A hidden mark from a file lasts only until the feed says otherwise.**
  As in part 1, when the feed on this PC later receives the plane and does
  not say it is hidden, recording starts again from nothing.
- **Positions are left out at the edges.** Positions older than a year, and
  any more than 10 minutes ahead of this PC's clock (another PC's clock set
  wrong), are not imported. The caps run during the import, so the oldest
  positions may go at once; the answer counts those inserted.
- **More than 200 favourites imports nothing.** An import that would pass
  the most there can be is refused whole, rather than taking some of the
  file; remove some favourites first.
- **Ships are keyed by MMSI as the app names them,** up to nine digits (the
  feeds give a few ships fewer), not only nine. The MMSI reuse noted in
  part 1 applies to imported favourites too.
- **Only one Save or Open box at a time,** and only in the app's own
  window: `--no-window` and a browser are refused in plain words.
- **The biggest file takes memory while it is read.** A file of the most
  positions there can be (1,000,000) takes a few hundred MB of memory for
  a moment while it is checked; a file that would take more (many tiny
  values) is refused as too big before it is read.
- **A ship marked hidden refuses the whole file.** Only planes are hidden
  at their owner's request, so such a file is not one this app wrote.
- **Import, a star, a removal and Clear wait for each other.** One
  of them asked while another runs (a large import takes a few seconds)
  starts when the other is done.

## Favourites, part 2: trips, tracks and files (20 December 2026)

- **Trips are worked out, not known.** They come only from the positions
  the app recorded while it ran. A voyage or flight whose start or end
  was not seen says so; one with a gap of more than 6 hours (a ship) or
  30 minutes (a plane) says "part not seen". Across a gap of more than 3
  days (a ship) or 18 hours (a plane), or one a plane could not have
  flown across without landing, nothing is guessed: the trip ends there
  and the next begins "not seen". So a ship that called at a port while
  the app was closed shows one long voyage with a part not seen, not two.
- **Port stays are by place and time only.** A ship that keeps within
  2 km for 2 hours is "staying", whether in a port, at anchor or drifting
  at sea; one that creeps along (under about half a knot) can look like
  a stay too. A move of under 3 km (another berth) does not end a stay.
  At the very start or end of the record a shorter stay (15 minutes)
  counts only when most of its positions report under 1 knot; with no
  speeds reported it needs the full 2 hours, so a ship seen there only
  briefly and without a speed shows no stay.
- **Place names are approximate.** No list of port or airport positions
  was downloaded for this: a place is named after the nearest port (10 km)
  or airport (8 km), else town (30 km), in the place lists already on
  this PC (Settings, Data). Without those lists, or far from any, it is
  shown as a point. The name is the nearest, not necessarily the one the
  ship or plane used.
- **A plane on the ground is known only from the feed.** A plane is on the
  ground when the feed says so (or reports under 40 knots with no
  height). Where the feed does not cover an airport, take-off and landing
  are "not seen", or named after the first or last low point seen (2,000
  ft or less).
- **The track shows at most 5,000 positions.** A longer one is thinned
  evenly (the ends and both sides of every gap kept); the files always
  hold every position.
- **Dates on the map are in this PC's time, the files in UTC.**
- **Not tried with the real Save box in the tests,** as in part 1b: every
  test uses stand-ins, and the browser test the fake-only test boxes.
- **A change while the Save box is open refuses the export.** Clear, a
  removal (even when starred again) or the plane hidden at its owner's
  request while the box is open: nothing is written and the window says
  so; press the button again.

## World briefing, part 2 (22 December 2026, 0.3.44)

- **Words for order are not checked.** "First", "second" or "third" in a
  sentence are not compared with the facts, so a sentence may put things in
  an order the facts do not give.
- **A sentence can mislead with true numbers.** The checker makes sure every
  number, name and date is in the facts the sentence cites, not that the
  sentence joins them the right way: "Oil rose 2 percent at Suez" can pass
  when one fact gives the 2 percent and another names Suez.
- **Facts can be mixed.** A sentence may cite up to 4 facts and put them
  together in a way none of them says. Hold the pointer on a fact's number
  to see its source, date and age, and open **Show all** to read each
  fact's own sentence. Pressing a number only shows its place on the map,
  and a fact without a place has no button.
- **A story matched by country may be about something else in that
  country**, and one matched by topic (oil, shipping lanes) may be off the
  point. The app matches by place and topic only; it never reads the story.
- **A daily run skipped on battery is not tried again that day.** If the PC
  was on battery, or Windows could not say, at the set time, there is no
  briefing from the daily run that day; press the button.
- **A TL;DR opened while a briefing is being written gets no AI for up to
  4 minutes** (a written briefing may take that long). It shows the notice's
  opening lines and says the AI is busy.
- **Small models and PCs without a graphics card** may take too long
  ("ai-slow") or have many sentences replaced, or the whole text set aside.
  A larger model such as `llama3.1:8b` writes better sentences.
- **Some words of cause are not checked.** "After", "as", "so" and
  "following" are too common to refuse, so a sentence may join two facts
  with one of them as if one caused the other.

## World briefing, part 1 (22 December 2026, 0.3.43)

- **A TL;DR opened while a briefing is being written gets no AI.** Both use
  the one Ollama client and one request at a time; rather than wait, the
  TL;DR shows the notice's opening lines and tries the AI again after a
  minute.
- **A model chosen for the TL;DR that runs online now reads as not
  installed** in Settings, News: such models are never listed or used.
- **The checker is simple.** It knows names only by their capital letter,
  so a lead or title in an unusual style can be replaced by the app's plain
  one even when it was right; and a first word that happens to be an
  unknown name is caught only when it is not an everyday word.
- **No press headlines, no map links, no past days and no timed run yet.**
  Those come in part 2; part 1 is made only when you press the button.
- **"Since yesterday" needs a briefing made yesterday** (or within the
  last 7 days); a layer that was off, or still loading, on either day is not
  compared.
- **Your favourites are not in a briefing after a restart.** Where they are
  is never written to the briefing's file, so after the app restarts the
  day's briefing shows without them until you make it again.
- **A briefing begun just before midnight** belongs to the day it was begun
  on. It shows for ten minutes after it is made, with a line saying the day
  has changed; after that, press the button again for the new day's.

## Settings in the middle; the globe stops under the mouse (16 December 2026)

- **Settings is a window in the middle, over everything.** Measured: 832 x
  508 px at 1000 x 560, 832 x 648 at 1000 x 700, 833 x 677 at 1366 x 768
  and 922 x 749 at 1920 x 1080, the same room left and right, above and
  below. The rest is dimmed and takes no pointer while it is open.
- **An alert banner that arrives while Settings is open waits under the
  dim** (its close button out of reach) until Settings closes.
- **The layer keys still change the map under the window** (S, P, Z and
  the others, the looks 1, 2, 5 and 6, Y, E, G, D, T and the star key):
  what they change shows in Settings where it has a switch, and on the map
  behind the dim. J, K, V, / and Ctrl+F close Settings first and then do
  as usual; Ctrl+F typed in one of Settings' text boxes does nothing, so a
  half-typed key is never lost.
- **The tour waits while Settings is open.** The bigger window leaves no
  room for the tour's card beside it at 1000 x 560 or 1366 x 768, so the
  card and its ring are out of sight, Esc closes Settings (not the tour),
  and the card comes back on the same step when Settings closes.
- **A drag on the dim closes Settings like a click** (pressed and let go
  outside the window). A press that starts inside the window and ends
  outside does not.
- **After a pause the globe goes on at the slow speed,** even when it was
  still in a fling's fast start.
- **Only groups of markers have a keyboard stop,** so the keyboard pauses
  the globe only on a group (or in its menu); single markers have none.
- **A touch screen has no pointing,** so a finger never pauses the globe.
- **The Moon and the Sun pause it too:** they show a card.
- **A marker that turns in under a resting mouse pauses the globe a moment
  late.** The map is told of the resting mouse again only every 150 ms
  while the globe turns, so the pause can come up to that much after the
  marker arrives. The mouse that let go of a fling is not watched this way
  until it moves again, so a fling is never cut short by what turns in
  under the hand that threw it.

## Maps from your server (16 December 2026, 0.3.40)

- **Tried only against made-up servers.** The window's tests use the
  engine's made-up server (`--source fake`) and the engine's tests a
  stand-in server on this PC and the real server program with made-up maps.
  No real map pass and no real server address is in the repository.
- **The pass cannot be read back.** Once saved, neither its address nor its
  key is shown anywhere in the app. To use it on another PC, keep the pass
  the owner gave you, or ask them for another.
- **One server at a time.** A new pass for another server, or another key,
  empties the map cache first.
- **The line over the map shared its corner** with the hint that names
  the layers when none is on (gone since stage R1: the line is in the
  Notes slot and the start card in the Alert slot, which never overlap).
- **The cache's size line is read when the Map library is shown** and when
  the server's state or the maps drawn change, not after every picture.
- **When the server goes away the map is drawn again from this PC,** so a
  place seen sharp from the server turns as coarse as the map on this PC
  until the server is back.
- **The second box is for a key alone.** A whole map pass with an address
  in the second box as well is refused in plain words; empty the second box
  and save again.

## The new look, stage R1 (22 December 2026)

Stage R1 of the new design ("Hands on the map"; `docs/research/ui-overhaul/DESIGN.md`) gave the map its own
buttons and scale, the place bar, the right-click menu, the tracking strip with Stop and Undo, the slots for
notes and alerts, one Feeds button and an always-open find box. What it leaves out, on purpose or for later:

- **No "Try now" in the Feeds pop-up.** The engine has no call that asks one feed again, and switching a layer
  off and on would drop its objects and let go of a tracked ship. A failing feed says why; the engine asks
  again by itself.
- **The right-click menu has no "Show only" and no "All layers"**: they come with the rail and the drawers
  (stage R2).
- **The menus of things other than ships and planes are short.** Each has its title ("Camera: NAME", "Port:
  NAME", "News story: HEADLINE..."), one entry of its own (Open its card, or Open the story for a news circle),
  Weather here and Copy the position. Missing, for later stages (DESIGN.md 7.3): a camera's Show it large, Open in
  the browser and Switch this source off; a news circle's Open at SITE, News here and Stop showing this source; a
  hazard's Open the agency's page; a race's Show the track and Watch; a port's or airport's Official site and On
  Wikipedia; a fire hot spot's or ash warning's Full warning text. Their cards have these links meanwhile. A
  camera whose name has not been fetched yet (the pointer did not rest on it) is titled "Camera" alone.
- **No menu on a group marker** (cameras, hazards, news close together): a right-click there opens nothing;
  a left click still opens the group's ring menu. "Open the group" comes later.
- **No menu on the Moon**, neither on the Moon drawn in front of the ball nor in its close-up, nor in the sky
  or beside the ball: a right-click there opens nothing.
- **No cross on the tracked thing's own card.** Stop on the strip just above stops the tracking; the card's
  cross shows for the other cards. Its head row stays (empty), so no card's title moves. With one card stack
  (stage R3b) it can come.
- **No "Keep the pin" on the place bar.** A place named by a click goes when the bar goes; a found place stays
  with its bar until Remove, its cross, a click on bare map or Esc.
- **News here only while News is on**, on the place bar and in the menu. While the map is too far out it goes
  behind the bar's More, whose entry says "News here: zoom in first". Switching News on for it comes with the
  News drawer (stage R3a).
- **With Country outlines on, a click on the map chooses the country** (its card opens) and names no place, as
  before stage R1; it still puts away a place bar on show and a found place's pin. The place bar of a point
  comes from the right-click menu's Weather here then.
- **Temporary rules until things move** (see ARCHITECTURE.md, "Until it moves"): `#space` and `#races-note`
  stand left of the map's buttons and above the scale, and the place bar beside or above the weather card
  (R3a); "Look for news in this area" (`#area-news`) has its own line under the Alert slot (R3a); the Notes
  slot starts beside an open ship filter or Favourites (R2) and ends left of the Travel advice panel (R3a); the
  Travel advice panel ends above the map's buttons, so it is shorter than before; on a window up to 640 px tall it
  stands left of them instead, a little narrower (R3a). In a page narrower than the app's smallest window (1000 px)
  it keeps its height from before and may lie over the buttons.
- **The toolbars are still there**, and Globe, Day and night, Maps and Settings may be under 28 px high
  (`SMALL_UNTIL_LATER`: 20 to 31.6 px measured at 1366 x 768 and 1000 x 560 with Weather on), and the left
  toolbar's switches too in the smallest window with the markets' ribbon on (23.6 px); the rail replaces them in
  stage R2. The Travel advice panel's own controls are small until its drawer comes (R3a). With a plane filter set, the Planes row's "Filter on" is cut to "Filter o" beside
  the Favourites star (older than stage R1; the filter chip says it in full; R2 moves it into the Filter tab). The other controls under 28 px are listed in `STILL_SMALL` in
  `tests/window/layout.test.mjs`, and the ship filter's rows are still small (its drawer comes in R2), so the
  layout test checks only what stands over the map while it is open.
- **"Position copied" can hold back the next note of the app's own.** Own notes queue: "Stopped tracking NAME.
  Undo" waits behind a "Position copied" from the menu for up to 8 seconds (less if the pointer is not on it), so its Undo
  shows late in that case. It is never dropped.
- **The menu's Copy the position copies the point under the pointer**, which stands on a whole pixel: at
  close zoom two right-clicks a hair apart give the same figures, far out they can differ in the third
  decimal.
- **The menu key and Shift+F10 open the menu only while the keyboard is on the map** (Tab to the map first),
  at the tracked thing or the map's middle; a right-drag turns the map and opens no menu, as before.

## Busy places on the map (23 December 2026, 0.3.48)

- **Tags can hide each other.** A ring's count tag can lie under a news
  circle, a group's marker or another place's tag, and then cannot be
  pointed at there. The tags stand on the rings' top edges and the busiest is
  drawn on top; the list under Busiest places always has every place.
- **Rings cannot be reached by the keyboard.** The Busiest places list is
  the keyboard's way to the same places and their Watch buttons.
- **A watched country is a box.** Watch takes the box round the country, so
  it also holds bits of its neighbours, and a country wider than 149.5
  degrees keeps only its middle part. A country that reaches a pole cannot be
  watched as one area.
- **A watched sea is small.** A sea's box is about 1.5 degrees round its
  point, so most of the stories its ring counted lie outside it. The naming
  step says so; draw a larger area for the whole sea.
- **Watching a place twice** asks for another name: there is no "already
  watched" mark on the button.

## News: US trucking (23 December 2026, 0.3.49)

- **One trade source only.** Land Line is the only trade press source in
  the US trucking part. Every other US trucking publisher that was checked
  is out on its own terms (see `docs/ARCHITECTURE.md`, "US trucking news"),
  so the part leans on FMCSA's rules, which come a few a month.
- **Transport Topics: the owner's question.** It stays where it was, in the
  trade press group, off until switched on. Its robots file blocks two AI
  crawlers by name, and its terms ask for express permission for any use
  but personal reading, including displaying the content. Should it be
  removed altogether (and added to the banned list)?
- **Overdrive and CCJ are undecided.** Their feeds answer, but their terms
  and robots files cannot be read without getting round a block. They stay
  out until their terms can be read or the publisher says yes.
- **No FMCSA emergency declarations.** FMCSA's own site turns programs
  away, and its regional emergency declarations and waivers are only there.
  Only rules and proposed rules come in, through the Federal Register.
  Notices (exemptions, information collections) are left out.
- **The Federal Register's rate limits could not be read.** Its developer
  pages send programs to a notice page. The app asks at most every 6 hours,
  a small read each time.
- **FMCSA rules never get a pin**, even when their title names a town. The
  Area button still finds them by the town.
- **A short list of US towns.** About ninety freight towns, written by hand.
  A town not on it gets no pin, nor does a state alone ("Texas sues"). A
  town whose name is used elsewhere counts only with its state ("Columbus,
  Ohio").
- **The diesel price starts off.** On 23 December 2026 a plain request
  from the PC this was built on got a 403 from EIA's front door for every
  page, robots.txt included. EIA's robots.txt, its reuse page and the table
  were read through a separate fetch tool instead. The check with the
  app's own client is still to come: its first live read. Until that read
  works, the US diesel price is off until you switch it on in
  Settings, News, US trucking.
- **The diesel page was not read live by this build.** The reader was
  written from a description of the EIA page of 23 December 2026, and the
  build used no network. If the page looks different, the line says the
  price is not available, and the status light shows the failure.
- **EIA may turn some networks away.** If EIA answers 403, the diesel
  price shows as not available and is asked again later, with the usual
  back-off. Nothing tries to get round it.
- **The diesel price is weekly.** EIA publishes it once a week, usually on
  Monday or Tuesday; the credit gives the page's own release date. Older
  than 10 days it says so; older than 21 days it is not shown.
- **A Land Line story told by another paper too shows twice** in the main
  list: once from Land Line (also in the US trucking part) and once from
  the other paper. They are not merged, so that the US trucking part keeps
  its own sources' stories and shows no one else's.
- **"United States" may rise in Busiest places.** US trucking stories that
  name a US town count for the United States like any other story.
- **The existing EIA articles source (off at first)** reads a feed under a
  path that EIA's robots file asks programs to keep away from (`/rss`). It
  is off by default; the owner may want to remove it.

## Behaviour

- **A photo is looked up once each time a details panel opens** and not
  again while it stays open: a photo that failed to load, or a look-up that
  failed, is tried again only when the ship or plane is clicked again. The
  window gives a look-up 30 seconds and a picture 30 seconds before saying
  it failed.
- **A click on the photo or its credit asks the engine to open the photo's
  page** (`POST /api/open` with `{"photo": id}`), the way the camera panel's
  "Open in browser" does, because that way was seen to work in the real
  window and the plain `target="_blank"` links were never clicked there. The
  picture and the credit are still plain links, as Planespotters' terms ask.
  If the engine refuses, the window opens the link itself. There is no
  "Opened in your browser" notice as the camera panel has.
- **Two ship feeds around Finland.** A ship both feeds know belongs to the
  one whose report is on the map, and changes hands only for a report at
  least 30 seconds newer. The per-source counts in the bottom strip therefore
  drift as ships change hands, and add up to the number of ships. When the
  feed that has a ship drops it as stale, the ship goes even if the other
  feed still lists it, until that feed reports it again.
- **Switching Ships off and on many times a minute** no longer costs the
  services more: the request budgets, the spacing of stream connections and
  any pause a service asked for outlive the switch, and Digitraffic's last
  snapshot is reused for a minute. The price: after much flipping, the map
  can take up to a minute to fill again.
- **The "Latest" line is quiet with the real feeds.** It reports an arrival or
  a departure only inside the view, only in batches of three or fewer, never
  within 20 seconds of a larger batch or of a layer being switched on, never
  within 15 seconds of the user moving the map; it holds each line at least
  4 seconds and takes it away after 30. In a two-minute watch of the Strait
  of Dover with both layers on (headless Edge) it said nothing. It may be too
  quiet to be useful; an event feed proper is Phase 3.
- **The "known" ship count grows as you browse**: it is the world sample plus
  every ship of the close views of the last ten minutes (a ship not heard of
  for ten minutes is dropped). Its tooltip says so. Hours of browsing were
  not watched.
- A window that stops reading is dropped after 5 seconds; until then the
  other windows' updates wait once for it. Only matters with more than one
  page open on one engine.
- With two windows on one engine, the map style tick in one does not follow a
  choice made in the other.
- A tracked object that leaves keeps its details panel, which says so within
  about 3 seconds (the panel's refresh interval), not at once. For the same
  reason "Last report" in the panel can lag a few seconds.
- A plane you track is asked about every few seconds wherever the view goes;
  the planes around it are not, once they leave the view.
- Dragging the map stops the camera following but keeps the object tracked;
  clicking the object again re-centres. There is no "centre again" button.
- The status is sent to the window about once a second while feeds run
  (the "age" figure changes); the strip only redraws when its words change.
  Cameras and weather alone do not cause that: their ages count in minutes.
- Switching Cameras off closes the camera on show.
- Esc steps back one thing at a time: the list of camera sources, then a
  picture shown large, then the camera on show, then the tracking.
- The Windy player and YouTube's player are small in the details panel (it is
  23 rem wide; the player's place is at least 200 px high, YouTube's
  smallest player); "Open its page in browser" is the way to a large player.
  Still pictures (not Windy's) are enlarged with a click.
- The local server refuses requests that name another site as their origin
  or another name as their host, and reads only JSON bodies. A tool that
  talks to the engine from outside the page (curl, a script) must send
  `Host: 127.0.0.1:<port>`, no foreign `Origin`, and
  `Content-Type: application/json`.

## Looks

- **The photo's place is always there for a ship or plane, also when there
  is no photo** (the usual case for ships): a dark 3:2 box with a faint
  outline and "No photo found". It keeps the panel from jumping when a photo
  does come, at the price of pushing the first rows of words down by about a
  third of the panel. Folding the place away once the answer is "none" would
  give the room back but make the panel jump; left for the owner to choose.
- **A photo much smaller than its place is shown at its own size**, in the
  middle of the box, not blown up (Airport-Data's thumbnails are 150 px
  wide). It looks small; enlarged it would look blurred.
- **A photo cannot be shown large.** A click on it opens its page at the
  photo service in the browser, which is what the services' terms ask of the
  picture; there is no "enlarge over the map" as the cameras have.
- **Settled: with every layer on, the credits did not all fit in the bottom
  strip.** The owner chose a credits panel (2 December 2026) and it is
  built: the "Credits" button at the right end of the bottom strip opens a
  panel with every credit for what is on, in full and with links, grouped
  Map, Ships, Planes, Cameras, Weather, Photos, News, Markets. Three
  credits stay in sight in the strip whatever the width (tested at 1920,
  1600, 1366 and 1000 px), because their terms ask for it: the map's,
  "Weather data by Open-Meteo.com" while the weather shows, and Windy's
  line while its cameras are on the map. The market figures' sources stand
  at the right end of the ribbon. Nothing scrolls sideways in the strip any
  more. Each camera's credit is still in its panel and each ship's or
  plane's in its details. What is left: with every layer on the source
  lights are short of room at every width and give up their figures and
  state words, and at the narrowest their long names (the tooltip has them
  in full).
- At world zoom the 10,000 ship dots pile up in the North Sea and the Baltic.
- Ships and planes are dots until zoom 8.5 and shapes from there, small at
  first (9 px for a ship, about 20 px for a plane) and growing to 18 px (26 px
  for a plane) by zoom 11.5. In the very
  busiest ports (Rotterdam, Antwerp) shapes still overlap at zoom 9 to 11;
  they are true to size from about zoom 13.
- The fake fleet packs each port's ships into a few kilometres, and some sit
  on land. It is test data.
- In the Operations style the coastline is faint; over open water at close
  zoom there is little to orient by.

## Housekeeping

- The bundle contains an unused unpkg.com address inside a deck.gl dependency.
  No test run requested it, and the page's Content-Security-Policy would now
  refuse it.
- The page's policy allows inline styles (`style-src 'unsafe-inline'`):
  MapLibre's stylesheet is put into the page as a style element. Inline
  scripts are not allowed.
- The Open Waters and Digitraffic sources each carry their own small helper
  for degrees in words; they could share it.
