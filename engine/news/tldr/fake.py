"""The made-up pages of --source fake: a transport for PageReader that contacts nobody.

It serves only https://alerts.example.org/ (the made-up alerts' host):
    /robots.txt     User-agent: * / Disallow: /alert/d5
    /alert/b3       a hand-written page in the shape of a GOV.UK news page
                    (a header with a menu, a lead paragraph, a body, a press
                    office line at the end, a footer), made-up words only
    anything else   404
Any other host is "unreachable". `asked` lists every address asked, for the tests.
"""

from .page import Unreachable

HOST = "alerts.example.org"
ROBOTS = "User-agent: *\nDisallow: /alert/d5\n"

B3_TITLE = "Navigation warning: drifting containers west of Gibraltar"
B3_PAGE = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>{B3_TITLE} - Test alerts</title>
<script>var flumbertonMenu = "<article>Flumberton menu</article>";</script></head>
<body>
<header class="site-header">
  <nav aria-label="Menu"><ul><li><a href="/">Flumberton menu</a></li><li><a href="/alerts">Wobbleton alerts</a></li>
  <li><a href="/about">About the Snorkhaven office</a></li></ul></nav>
</header>
<main id="content">
  <h1>{B3_TITLE}</h1>
  <p class="notice-lead">This is made-up test data. Twenty test containers are drifting west of Gibraltar.</p>
  <div class="notice-body">
    <p>The containers fell from the made-up ship Quibblewick Star during a storm on the night before this notice.
    Most of them float low in the water and are hard to see at night or in a swell.</p>
    <p>Ships passing west of Gibraltar are asked to keep a sharp lookout, to slow down where the containers were
    last seen, and to report every sighting to the made-up coast station on channel sixteen.</p>
    <p>A made-up salvage tug left Testhaven this morning to collect the containers. The notice will be updated
    when the area is clear.</p>
    <h2>Press office</h2>
    <p>Email press.office@alerts.example.org</p>
    <p>Out of hours the made-up duty officer answers the telephone.</p>
  </div>
</main>
<footer><p>All content is made-up test data of Planeteer - MAATS. Flumberton menu repeated in the footer.</p></footer>
</body>
</html>
"""

PAGES = {"/robots.txt": (200, "text/plain; charset=utf-8", ROBOTS),
         "/alert/b3": (200, "text/html; charset=utf-8", B3_PAGE)}


class FakeWeb:
    def __init__(self):
        self.asked: list[str] = []

    async def get(self, url, headers: dict, seconds: float, max_bytes: int) -> tuple[int, dict, bytes]:
        if (url.host or "").lower() != HOST or url.scheme != "https":
            raise Unreachable()
        self.asked.append(url.path)
        del self.asked[:-200]
        status, kind, body = PAGES.get(url.path, (404, "text/html; charset=utf-8", "<p>Not found</p>"))
        return status, {"content-type": kind}, body.encode("utf-8") if status == 200 else b""

    async def close(self) -> None:
        return None
