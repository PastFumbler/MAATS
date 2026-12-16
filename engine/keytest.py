"""The Test button of the Settings panel: one request to a key's own service.

docs/ARCHITECTURE.md, "Settings panel", "The engine". Each tester asks its
service ONCE, with the key in a header, waits 10 s at most, follows no
redirect, and answers one of "accepted", "refused" or "no answer". Nothing
of the service's answer is passed on: the sentences are the engine's own
(`SAID`). Errors are logged by their type and status only, never repr():
aiohttp's repr of a refused request carries the request's headers, and with
them the key.

The Server maps key (the map pass of the user's own MAATS server) is tested
the same way, with ask_maats_server: ONE GET of the server's index.json, and
the engine's own sentence for what came back (the maps it offers, a refused
key, not reachable, a licence check not yet recorded, an allowance used up).

Only --source live asks a real service. With --source fake a made-up tester
answers (a key containing "accept" is accepted, one containing "silent" gets
no answer, any other is refused); with --source none nothing is asked.
"""

import asyncio
import json
import logging
import re
from urllib.parse import urlsplit

import aiohttp

from . import serverlink, user_agent

log = logging.getLogger(__name__)

TEST_SECONDS = 10.0
ACCEPTED, REFUSED, NO_ANSWER = "accepted", "refused", "no answer"
FAKE_SECONDS = 0.3

WINDY_API = "https://api.windy.com/webcams/api/v3"
WINDY_KEY_HEADER = "x-windy-api-key"
OPENWATERS_BASE = "https://ais.openwaters.io"
OPENWATERS_REFUSED_CLOSE = 1008      # "a bad token ... is followed by close 1008"

# The sentence of a test, by key name and result (the panel shows it as it comes).
SAID = {
    ("windy_webcams", ACCEPTED): "Windy accepted this key.",
    ("windy_webcams", REFUSED): "Windy refused this key. A key made in the last few minutes may not work yet.",
    ("windy_webcams", NO_ANSWER): "Windy did not answer. Try again later.",
    ("openwaters_token", ACCEPTED): "Open Waters accepted this token.",
    # Open Waters closes with the same code for a bad token and for too many
    # connections at once, so the sentence says both.
    ("openwaters_token", REFUSED): ("Open Waters refused this token. If it is right, too many connections "
                                    "may be open: close any other copy of Planeteer - MAATS and try again "
                                    "in a minute."),
    ("openwaters_token", NO_ANSWER): "Open Waters did not answer. Try again later.",
}
# When Open Waters names its reason (its "error" frame or the close's reason),
# the engine's own sentence for that reason is shown instead of the one that
# says both. Only these fixed sentences are passed on, never the service's words.
OPENWATERS_INVALID = ("Open Waters says this is not a valid token. Copy the whole token again from "
                      "openwaters.io/ais/token: it starts with ak1. and is long (the short station id "
                      "on that page is not the token).")
OPENWATERS_BUSY = ("Open Waters says too many connections are open with this token or from this "
                   "internet address. Close any other copy of Planeteer - MAATS and try again in a minute.")


def _clean(words: object, token: str) -> str:
    """A service's short reason, safe to show: the token and anything token-like
    taken out, plain characters only, at most 80 of them; "" if nothing is left."""
    if not isinstance(words, str):
        return ""
    if token:
        words = words.replace(token, " ")
    words = re.sub(r"ak1\.\S*|Bearer\s*\S*", " ", words)
    words = re.sub(r"[^A-Za-z0-9 ,.:'()/-]", " ", words)
    words = " ".join(words.split())[:80].strip()
    return words if len(words) >= 2 else ""


def openwaters_reason(words: object) -> str | None:
    """The engine's sentence for a reason Open Waters gave, or None if it is not one it knows."""
    if not isinstance(words, str):
        return None
    words = words.lower()
    if "invalid token" in words or "unknown token" in words or "expired" in words:
        return OPENWATERS_INVALID
    if "too many" in words or "connection limit" in words or "connections" in words:
        return OPENWATERS_BUSY
    return None
NONE_SAID = "No service is asked with --source none."

# The Server maps key (docs/ARCHITECTURE.md, "Maps from your server").
SERVER_REFUSED = ("Your server refused this key. Paste the whole map pass again; a key unused for 90 days "
                  "expires, and the owner may have revoked it.")
SERVER_UNREACHABLE = ("Your server could not be reached. Check the address in the map pass and the internet "
                      "connection, then try again.")
SERVER_NOT_READY = "Your server answered but is not ready (maintenance, or a map is missing). Try again later."
SERVER_WAIT = "Your server asked to wait a moment. Try again in a minute."
SERVER_TOO_NEW = "Your server is newer than this app: update Planeteer - MAATS to use its maps."
SERVER_ODD = "Your server's answer could not be read. Check the address in the map pass."
SERVER_ALLOWANCE = {
    "daily": ("Your server accepted this key, but today's map allowance is used up: the maps on this PC are used "
              "until tomorrow."),
    "monthly": ("Your server accepted this key, but this month's map allowance is used up: the maps on this PC "
                "are used until the 1st."),
}
WHY_WORDS = {"licence-check": "its licence check is not recorded on the server yet",
             "missing": "it is not on the server yet", "damaged": "its file on the server needs mending",
             "maintenance": "the server is being looked after"}


def server_said(index: "serverlink.Index") -> str:
    """The sentence for an accepted key: the maps the server offers, and the ones it does not yet."""
    ready = [f"{info.name} (sharp to zoom {info.maxzoom})" for info in index.maps.values() if info.ready]
    waiting = [f"{info.name} is not offered yet: {WHY_WORDS.get(info.why or '', 'it is not ready')}."
               for info in index.maps.values() if not info.ready]
    said = "Your server accepted this key. "
    said += ("Maps it offers: " + ", ".join(ready) + "." if ready else "It offers no map yet.")
    return " ".join([said, *waiting])


async def ask_maats_server(address: str, key: str, fetch=None, base: str | None = None,
                           seconds: float = TEST_SECONDS) -> tuple[str, str]:
    """ONE GET of <https://address>/maps/v1/index.json with the key as a Bearer header, no redirect, no cookie,
    at most 64 kB: (result, the engine's sentence). `fetch` is --source fake's made-up server; `base` a test's
    stand-in on 127.0.0.1 (only the tests set it)."""
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json", "User-Agent": user_agent()}
    try:
        async with asyncio.timeout(seconds):
            if fetch is not None:
                status, answer_headers, body = await fetch(serverlink.INDEX_PATH, headers)
            else:
                address_url = (base.rstrip("/") if base else f"https://{address}") + serverlink.INDEX_PATH
                if not serverlink.url_allowed(address_url):
                    return NO_ANSWER, SERVER_UNREACHABLE
                async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar()) as session:
                    # Read as the link reads it: to its end (an answer may come in pieces), as sent (not
                    # unpacked), at most INDEX_MOST.
                    async with session.get(address_url, headers=headers, allow_redirects=False,
                                           auto_decompress=False) as answer:
                        status, answer_headers = answer.status, {"Retry-After": answer.headers.get("Retry-After")}
                        body = await serverlink._body(answer, serverlink.INDEX_MOST)
    except (aiohttp.ClientError, OSError, asyncio.TimeoutError) as error:
        log.info("key test: your server could not be asked: %s", _words(error))
        return NO_ANSWER, SERVER_UNREACHABLE
    if status == 401:
        return REFUSED, SERVER_REFUSED
    if body is None:                            # more than INDEX_MOST: not the index this app knows
        log.info("key test: your server's answer was too long")
        return NO_ANSWER, SERVER_ODD
    if status == 429:
        why = serverlink._why_of(body)
        if why in SERVER_ALLOWANCE:
            return ACCEPTED, SERVER_ALLOWANCE[why]
        return NO_ANSWER, SERVER_WAIT
    if status >= 500:
        log.info("key test: your server answered HTTP %d", status)
        return NO_ANSWER, SERVER_NOT_READY
    if status != 200 or len(body) > serverlink.INDEX_MOST:
        log.info("key test: your server answered HTTP %d", status)
        return NO_ANSWER, SERVER_ODD
    try:
        index = serverlink.read_index(body)
    except serverlink.TooNew:
        return NO_ANSWER, SERVER_TOO_NEW
    except serverlink.IndexProblem:
        return NO_ANSWER, SERVER_ODD
    return ACCEPTED, server_said(index)


def _address_allowed(address: str) -> bool:
    """https, or plain http to a stand-in on this PC (the tests only)."""
    parts = urlsplit(address)
    if parts.scheme in ("https", "wss"):
        return bool(parts.hostname)
    return parts.scheme in ("http", "ws") and parts.hostname == "127.0.0.1"


def _words(error: BaseException) -> str:
    """An error for the log: its type and status, nothing it carries."""
    status = getattr(error, "status", None)
    return type(error).__name__ + (f" (status {status})" if isinstance(status, int) else "")


async def ask_windy(key: str, api: str = WINDY_API, seconds: float = TEST_SECONDS) -> str:
    """GET <api>/webcams?limit=1 with the key in x-windy-api-key: 200 accepted,
    401 or 403 refused, anything else no answer."""
    address = api.rstrip("/") + "/webcams?limit=1"
    if not _address_allowed(address):
        return NO_ANSWER
    timeout = aiohttp.ClientTimeout(total=seconds)
    headers = {WINDY_KEY_HEADER: key, "Accept": "application/json", "User-Agent": user_agent()}
    try:
        async with aiohttp.ClientSession(timeout=timeout, cookie_jar=aiohttp.DummyCookieJar()) as session:
            async with session.get(address, headers=headers, allow_redirects=False) as answer:
                status = answer.status
    except (aiohttp.ClientError, OSError, asyncio.TimeoutError) as error:
        log.info("key test: Windy could not be asked: %s", _words(error))
        return NO_ANSWER
    if status == 200:
        return ACCEPTED
    if status in (401, 403):
        return REFUSED
    log.info("key test: Windy answered HTTP %d", status)
    return NO_ANSWER


async def ask_openwaters(token: str, base: str = OPENWATERS_BASE, budget=None,
                          seconds: float = TEST_SECONDS, said: list | None = None) -> str:
    """Its OWN short connection to the stream, with the token as a Bearer
    header: the first frame "welcome" = accepted (unless its role is
    "anonymous"); a refused handshake (401, 403) or a close with code 1008
    (a bad token, or too many connections) = refused; anything else = no answer. It
    hangs up at once. When Open Waters names a reason it knows
    (openwaters_reason), its sentence is put in `said`. `budget` (the Open Waters source's stream budget) is
    taken first, so that the source and the tests together never connect
    more often than the source alone may."""
    address = base.rstrip("/").replace("http", "ws", 1) + "/v1/stream"
    if not _address_allowed(address):
        return NO_ANSWER
    headers = {"User-Agent": user_agent(with_address=True)}
    heard = ""
    try:
        async with asyncio.timeout(seconds):
            if budget is not None:
                await budget.take()
            async with aiohttp.ClientSession(headers=headers,
                                             cookie_jar=aiohttp.DummyCookieJar()) as session:
                async with session.ws_connect(address, headers={"Authorization": f"Bearer {token}"},
                                              autoping=True, max_msg_size=1 << 20) as ws:
                    while True:
                        message = await ws.receive()
                        if message.type == aiohttp.WSMsgType.TEXT:
                            try:
                                frame = json.loads(message.data)
                            except ValueError:
                                continue
                            if isinstance(frame, dict) and frame.get("type") == "welcome":
                                # A token is never let in as "anonymous"; were it, it was not accepted.
                                if frame.get("role") == "anonymous":
                                    _tell(said, "Open Waters let the app in only as a visitor without a "
                                                "token, so it did not take this one as a token.")
                                    return REFUSED
                                return ACCEPTED
                            if isinstance(frame, dict) and frame.get("type") == "error":
                                spoken = frame.get("error")
                                _tell(said, openwaters_reason(spoken))
                                heard = _clean(spoken, token)
                            continue            # an "error" frame: the close that follows says what it was
                        if message.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSING,
                                            aiohttp.WSMsgType.CLOSED):
                            code = message.data if message.type == aiohttp.WSMsgType.CLOSE else ws.close_code
                            extra = message.extra if message.type == aiohttp.WSMsgType.CLOSE else None
                            _tell(said, openwaters_reason(extra))
                            if code != OPENWATERS_REFUSED_CLOSE:
                                log.info("key test: Open Waters closed with code %s", code)
                                return NO_ANSWER
                            heard = heard or _clean(extra, token)
                            log.info("key test: Open Waters refused the token (close %s, reason: %s)",
                                     code, heard or "none given")
                            _tell(said, "Open Waters closed the connection and said: “" + heard + "”."
                                  if heard else "Open Waters closed the connection without saying why.")
                            return REFUSED
                        if message.type == aiohttp.WSMsgType.ERROR:
                            return NO_ANSWER
    except aiohttp.WSServerHandshakeError as error:
        if error.status in (401, 403):
            log.info("key test: Open Waters turned the connection away (HTTP %d)", error.status)
            _tell(said, f"Open Waters turned the connection away (HTTP {error.status}): it does not take "
                        "this token from this app.")
            return REFUSED
        log.info("key test: Open Waters could not be asked: %s", _words(error))
        return NO_ANSWER
    except (aiohttp.ClientError, OSError, asyncio.TimeoutError) as error:
        log.info("key test: Open Waters could not be asked: %s", _words(error))
        return NO_ANSWER


def _tell(said: list | None, sentence: str | None) -> None:
    """Keeps the first sentence found for this test (a known reason comes before a general one)."""
    if said is not None and sentence and not said:
        said.append(sentence)


async def ask_fake(key: str) -> str:
    """--source fake: contacts nothing."""
    await asyncio.sleep(FAKE_SECONDS)
    if "accept" in key:
        return ACCEPTED
    if "silent" in key:
        return NO_ANSWER
    return REFUSED
