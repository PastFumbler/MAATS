"""The one page read of a TL;DR: a notice's own page, read when the user opens the item.

    reader = PageReader()
    page = await reader.read(url, allowance, title, deadline=...)   # PageText, or raises PageRefused(code)

The rules, all in code:
  - https only, and only a host the source's allowance names, the first
    address and every redirect alike (no user name, no other port); the host
    is checked with the same parser aiohttp uses (yarl) and the request is
    made with that checked address;
  - robots.txt first (robots.py): read through the same client, kept a few
    hours in memory; a robots file that cannot be read means no read;
  - one page read at a time, never two requests to one host within HOST_GAP
    seconds (or the site's Crawl-delay);
  - the app's plain User-Agent, no cookies, no Referer, nothing about the user;
  - about 10 seconds, at most 1.5 MB (decoded), HTML only.

The text is taken out on a thread (extract.py). Nothing is written anywhere;
an error message never holds the page's words.

Refusal codes: not-allowed, moved, robots, robots-unreadable, unreachable,
not-a-page, too-big, too-little.
"""

import asyncio
import re
import time
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

import aiohttp
import yarl

from ... import user_agent
from . import extract
from .robots import UNREACHABLE, UNREADABLE, RobotsCache, parse, verdict

PAGE_SECONDS = 10.0
PAGE_MAX_BYTES = 1_500_000          # decoded bytes
ROBOTS_MAX_BYTES = 512_000
MAX_REDIRECTS = 3
HOST_GAP = 1.0                      # seconds between two requests to one host
MAX_HEADER_BYTES = 64 * 1024
TOO_LITTLE = 200                    # characters of body text needed
URL_MOST = 2000

ACCEPT = "text/html,application/xhtml+xml;q=0.9"
_CHARSET = re.compile(rb"""<meta[^>]{0,200}?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]{1,40})""", re.I)


class PageRefused(Exception):
    """The page was not read. `code` says why; `remember` False: our own wait ran out, try again at once."""

    def __init__(self, code: str, remember: bool = True):
        super().__init__(code)
        self.code = code
        self.remember = remember


class TooBig(Exception):
    pass


class Unreachable(Exception):
    pass


@dataclass
class PageText:
    text: str
    host: str


class AiohttpTransport:
    """The real client: one aiohttp session, no cookies, no proxy from the environment, no redirects."""

    def __init__(self):
        self._session: aiohttp.ClientSession | None = None

    async def get(self, url, headers: dict, seconds: float, max_bytes: int) -> tuple[int, dict, bytes]:
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(), trust_env=False,
                                                  max_field_size=MAX_HEADER_BYTES,
                                                  max_line_size=MAX_HEADER_BYTES)
        try:
            async with self._session.get(url, headers=headers, allow_redirects=False,
                                         timeout=aiohttp.ClientTimeout(total=seconds)) as answer:
                sent = {name.lower(): value for name, value in answer.headers.items()
                        if name.lower() in ("location", "content-type", "retry-after")}
                if answer.status != 200:
                    return answer.status, sent, b""
                parts, size = [], 0
                async for chunk in answer.content.iter_chunked(64 * 1024):
                    size += len(chunk)
                    if size > max_bytes:
                        raise TooBig()
                    parts.append(chunk)
                return 200, sent, b"".join(parts)
        except (asyncio.TimeoutError, aiohttp.ClientError, OSError, ValueError):
            raise Unreachable() from None

    async def close(self) -> None:
        session, self._session = self._session, None
        if session is not None:
            await session.close()


class PageReader:
    def __init__(self, transport=None, allow_http: bool = False, seconds: float = PAGE_SECONDS,
                 clock=time.monotonic, gap: float | None = None):
        self.transport = transport if transport is not None else AiohttpTransport()
        self.allow_http = allow_http        # the tests' stand-in servers are plain http on 127.0.0.1
        self.seconds = seconds
        self.gap = HOST_GAP if gap is None else gap
        self._clock = clock
        self.robots = RobotsCache(clock)
        self.requests = 0                   # every request made (for the tests)
        self.asked: list[str] = []          # the hosts asked, in order (for the tests)
        self._lock = asyncio.Lock()
        self._last: dict[str, float] = {}   # host -> when it was last asked (time.monotonic)
        self._delays: dict[str, float] = {}  # host -> the Crawl-delay its robots file asks of us

    async def close(self) -> None:
        closing = getattr(self.transport, "close", None)
        if closing is not None:
            await closing()

    def forget(self) -> None:
        self.robots.clear()

    # ------------------------------------------------------------ checks

    def checked(self, url, allowance, code: str):
        """The address as a yarl.URL when it may be read, else raises PageRefused(code)."""
        if not isinstance(url, str) or not 0 < len(url) <= URL_MOST or "\\" in url:
            raise PageRefused(code)
        if any(ord(character) <= 32 or ord(character) == 127 for character in url):
            raise PageRefused(code)
        try:
            parts = urlsplit(url)
            scheme = parts.scheme.lower()
            host = (parts.hostname or "").lower()
            port = parts.port
            checked = yarl.URL(url)
        except (ValueError, TypeError):
            raise PageRefused(code) from None
        if scheme != "https" and not (self.allow_http and scheme == "http"):
            raise PageRefused(code)
        if "@" in parts.netloc or parts.username is not None or parts.password is not None:
            raise PageRefused(code)
        if checked.user is not None or checked.password is not None or checked.scheme != scheme:
            raise PageRefused(code)
        if not host or (checked.host or "").lower() != host or host not in getattr(allowance, "hosts", ()):
            raise PageRefused(code)
        if port is not None and not self.allow_http and port != 443:
            raise PageRefused(code)
        return checked

    def _left(self, deadline: float | None) -> float:
        if deadline is None:
            return float("inf")
        return deadline - self._clock()

    async def _ask(self, url: yarl.URL, deadline: float | None, max_bytes: int, accept: str):
        """One request, after the host's gap. Raises PageRefused("unreachable", remember=False) when our
        own wait would pass the deadline."""
        host = url.host or ""
        wait = self._last.get(host, float("-inf")) + self._gap_for(host) - time.monotonic()
        if wait > 0:
            if wait >= self._left(deadline):
                raise PageRefused("unreachable", remember=False)
            await asyncio.sleep(wait)
        left = self._left(deadline)
        if left <= 0:
            raise PageRefused("unreachable", remember=False)
        seconds = min(self.seconds, left)
        headers = {"User-Agent": user_agent(), "Accept": accept, "Accept-Language": "en",
                   "Accept-Encoding": "gzip, deflate"}
        self.requests += 1
        self.asked.append(host)
        del self.asked[:-200]
        self._last[host] = time.monotonic()
        try:
            return await self.transport.get(url, headers, seconds, max_bytes)
        except Unreachable:
            raise PageRefused("unreachable", remember=seconds >= self.seconds) from None
        finally:
            self._last[host] = time.monotonic()

    def _gap_for(self, host: str) -> float:
        return max(self.gap, self._delays.get(host, 0.0))

    # ------------------------------------------------------------ robots

    async def _robots_for(self, url: yarl.URL, allowance, deadline: float | None):
        host = (url.host or "").lower()
        held = self.robots.get(host)
        if held is not None:
            return held
        address = url.origin().with_path("/robots.txt")
        value = UNREADABLE
        for _hop in range(MAX_REDIRECTS + 1):
            try:
                status, sent, body = await self._ask(address, deadline, ROBOTS_MAX_BYTES, "text/plain")
            except TooBig:
                value = UNREADABLE
                break
            except PageRefused as refused:
                if not refused.remember:
                    raise
                value = UNREACHABLE
                break
            if status in (301, 302, 303, 307, 308) and sent.get("location"):
                try:
                    target = self.checked(urljoin(str(address), sent["location"]), allowance, "robots-unreadable")
                except PageRefused:
                    value = UNREADABLE
                    break
                if (target.host or "").lower() != host:
                    value = UNREADABLE
                    break
                address = target
                continue
            if status == 200:
                value = parse(body.decode("utf-8", errors="replace"))
            elif status in (404, 410):
                value = []
            elif status == 429 or 500 <= status <= 599:
                value = UNREACHABLE
            else:
                value = UNREADABLE
            break
        self.robots.put(host, value)
        return value

    # ------------------------------------------------------------ the read

    async def read(self, url, allowance, title: str = "", deadline: float | None = None) -> PageText:
        left = self._left(deadline)
        if left <= 0:
            raise PageRefused("unreachable", remember=False)
        try:
            if left == float("inf"):
                await self._lock.acquire()
            else:
                await asyncio.wait_for(self._lock.acquire(), left)
        except asyncio.TimeoutError:
            raise PageRefused("unreachable", remember=False) from None
        try:
            return await self._read(url, allowance, title, deadline)
        finally:
            self._lock.release()

    async def _read(self, url, allowance, title: str, deadline: float | None) -> PageText:
        current = self.checked(url, allowance, "not-allowed")
        for _hop in range(MAX_REDIRECTS + 1):
            host = (current.host or "").lower()
            groups = await self._robots_for(current, allowance, deadline)
            if groups == UNREACHABLE:
                raise PageRefused("unreachable")
            if groups == UNREADABLE:
                raise PageRefused("robots-unreadable")
            parts = urlsplit(str(current))
            path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            said, delay = verdict(groups, path)
            if said != "ok":
                raise PageRefused("robots")
            self._delays[host] = delay
            try:
                status, sent, body = await self._ask(current, deadline, PAGE_MAX_BYTES, ACCEPT)
            except TooBig:
                raise PageRefused("too-big") from None
            if status in (301, 302, 303, 307, 308):
                if not sent.get("location"):
                    raise PageRefused("not-a-page")
                current = self.checked(urljoin(str(current), sent["location"]), allowance, "moved")
                continue
            if status == 429 or 500 <= status <= 599:
                raise PageRefused("unreachable")
            if status != 200:
                raise PageRefused("not-a-page")
            kind = sent.get("content-type", "")
            media = kind.split(";", 1)[0].strip().lower()
            if media not in ("text/html", "application/xhtml+xml"):
                raise PageRefused("not-a-page")
            try:
                html = body.decode(_charset(kind, body), errors="replace")
            except (UnicodeError, LookupError):
                html = body.decode("utf-8", errors="replace")
            text = await asyncio.to_thread(extract.body_text, html, allowance, title)
            if len(text) < TOO_LITTLE:
                raise PageRefused("too-little")
            return PageText(text[:extract.TEXT_KEPT_MAX], host)
        raise PageRefused("moved")


def _charset(content_type: str, body: bytes) -> str:
    match = re.search(r"charset\s*=\s*[\"']?([A-Za-z0-9_.:-]{1,40})", content_type or "", re.I)
    name = match.group(1) if match else None
    if name is None:
        found = _CHARSET.search(body[:4096])
        name = found.group(1).decode("ascii", "replace") if found else None
        if name and re.match(r"(?i)^utf[-_]?(16|32)", name):
            return "utf-8"          # as a browser does: a page that says UTF-16 or UTF-32 in its own bytes is UTF-8
    if name:
        try:
            "".encode(name)
            return name
        except (LookupError, ValueError):
            pass
    return "utf-8"
