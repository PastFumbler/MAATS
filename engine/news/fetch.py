"""The one polite queue every news request goes through.

    fetcher = Fetcher()
    answer = await fetcher.get(url, hosts, etag=..., modified=...)
    answer.changed          False: the service said "nothing new" (HTTP 304)
    answer.body             the bytes (empty when not changed)
    answer.etag, .modified  what to send next time
    answer.date             the answer's own Date (a source may send it back as If-Modified-Since)

One request at a time, never two within GAP_SECONDS, whatever the source.
Only https; only the hosts the source declares, and a redirect is followed
only to such a host (never more than three); never more than `max_bytes`;
no cookies kept; `engine.user_agent()` and nothing about the user.

The market figures (engine/markets) go through this same queue object. Each
store says `fetcher.join(self)` when its layer comes on and `await
fetcher.leave(self)` when it goes off; the connections are closed when the
last one has left, so one layer going off never cuts the other's request.

A failure to reach the server at all (no connection, a certificate that
cannot be checked, no answer in time) is marked `unreachable` on the
SourceError, for the sources that then do something else.

There is ONE client (aiohttp). A second one (Python's urllib) existed for a
day, because FRED did not answer aiohttp; a service that does not answer the
engine's client is now simply not used (see sources/oil.py).
"""

import asyncio
import logging
import time
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

import aiohttp

from .. import user_agent
from ..cameras.base import Busy, SourceError, _retry_after, host_allowed

log = logging.getLogger(__name__)

GAP_SECONDS = 2.0                   # between any two news requests
REQUEST_SECONDS = 40.0
MAX_BYTES = 2 * 1024 * 1024         # one answer; a source may ask for more (PortWatch: 4 MB)
HARD_MAX_BYTES = 8 * 1024 * 1024
MAX_REDIRECTS = 3
# Some publishers send a very long Content-Security-Policy header with their
# feed (JOC: 8,945 bytes, over aiohttp's usual limit of 8,190).
MAX_HEADER_BYTES = 64 * 1024


@dataclass
class Answer:
    changed: bool
    body: bytes = b""
    etag: str | None = None
    modified: str | None = None
    date: str | None = None


def _validator(value) -> str | None:
    """An ETag or Last-Modified worth sending back: short, one line, printable."""
    if not isinstance(value, str) or not 0 < len(value) <= 200:
        return None
    if any(ord(character) < 32 or ord(character) > 126 for character in value):
        return None
    return value


class Fetcher:
    def __init__(self, allow_http: bool = False, gap: float = GAP_SECONDS):
        self.allow_http = allow_http        # the tests' stand-in servers are plain http
        self.gap = gap
        self.requests = 0                   # how many were ever made (for the tests and the report)
        self.asked: list[str] = []          # the hosts asked, in order (for the tests)
        self._session: aiohttp.ClientSession | None = None
        self._one_at_a_time = asyncio.Lock()
        self._last = 0.0
        self._users: set[int] = set()       # the stores whose layer is on

    def join(self, user) -> None:
        self._users.add(id(user))

    async def leave(self, user) -> None:
        """Close the connections unless another store is still using them."""
        self._users.discard(id(user))
        if not self._users:
            await self.close()

    async def close(self) -> None:
        session, self._session = self._session, None
        if session is not None:
            await session.close()

    async def get(self, url: str, hosts, *, etag: str | None = None, modified: str | None = None,
                  max_bytes: int = MAX_BYTES, accept: str | None = None,
                  with_address: bool = False) -> Answer:
        """One request, in its turn. Raises SourceError (Busy for 429 and 503)."""
        max_bytes = max(1, min(int(max_bytes), HARD_MAX_BYTES))
        headers = {"User-Agent": user_agent(with_address=with_address),
                   "Accept-Encoding": "gzip, deflate"}
        if accept:
            headers["Accept"] = accept
        if _validator(etag):
            headers["If-None-Match"] = etag
        if _validator(modified):
            headers["If-Modified-Since"] = modified
        async with self._one_at_a_time:
            for _hop in range(MAX_REDIRECTS + 1):
                parts = urlsplit(url)
                if parts.scheme != "https" and not (self.allow_http and parts.scheme == "http"):
                    raise SourceError("the address is not https")
                if not host_allowed(parts.hostname or "", hosts):
                    # (The name is the other side's text: only its first 60 characters are repeated.)
                    host = parts.hostname or "this address"
                    host = host if len(host) <= 60 else host[:60] + "..."
                    raise SourceError(f"{host} is not one of this source's hosts")
                wait = self._last + self.gap - time.monotonic()
                if wait > 0:
                    await asyncio.sleep(wait)
                self._last = time.monotonic()
                self.requests += 1
                self.asked.append(parts.hostname or "")
                del self.asked[:-200]
                status, sent, body = await self._ask(url, headers, max_bytes)
                self._last = time.monotonic()
                if status in (301, 302, 303, 307, 308) and sent.get("location"):
                    url = urljoin(url, sent["location"])
                    continue
                if status == 304:
                    return Answer(False, b"", _validator(etag), _validator(modified))
                if status in (429, 503):
                    raise Busy(_retry_after(sent.get("retry-after")))
                if status != 200:
                    refused = SourceError(f"the service answered HTTP {status}")
                    refused.status = status
                    raise refused
                return Answer(True, body, _validator(sent.get("etag")), _validator(sent.get("last-modified")),
                              _validator(sent.get("date")))
        raise SourceError("the service sent us elsewhere too many times")

    async def _ask(self, url: str, headers: dict, max_bytes: int) -> tuple[int, dict, bytes]:
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(),
                                                  max_field_size=MAX_HEADER_BYTES,
                                                  max_line_size=MAX_HEADER_BYTES)
        try:
            async with self._session.get(url, headers=headers, allow_redirects=False,
                                         timeout=aiohttp.ClientTimeout(total=REQUEST_SECONDS)) as answer:
                sent = {name.lower(): value for name, value in answer.headers.items()
                        if name.lower() in ("location", "retry-after", "etag", "last-modified", "date")}
                if answer.status != 200:
                    return answer.status, sent, b""
                parts, size = [], 0
                async for chunk in answer.content.iter_chunked(64 * 1024):
                    size += len(chunk)
                    if size > max_bytes:
                        raise SourceError(f"the answer is larger than {max_bytes // 1024} kB")
                    parts.append(chunk)
                return 200, sent, b"".join(parts)
        except asyncio.TimeoutError:
            failure = SourceError("the service did not answer in time")
            failure.unreachable = True
            raise failure from None
        except aiohttp.ClientError as error:
            failure = SourceError(f"could not reach the service ({type(error).__name__})")
            failure.unreachable = isinstance(error, aiohttp.ClientConnectionError)
            raise failure from None
