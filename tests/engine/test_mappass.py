"""The map pass of "Maps from your server" (docs/ARCHITECTURE.md, "Maps from your server", "The app's engine side"):
one thing to paste that holds the server's web address and the access key; the address rules; and the
pass's address and key blanked on their own wherever a pass is known. Every address and key is made up."""

import io
import logging
import sys
from pathlib import Path

import pytest

from engine import serverlink
from engine.keys import HIDDEN, KeyGuard, Keys, load_keys
from engine.serverlink import PassProblem, address_ok, make_pass, parse_pass, pass_from

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "helpers"))
from standin_server import ADDRESS, KEY, OTHER_KEY, PASS  # noqa: E402


@pytest.mark.parametrize("given, kept", [
    ("maps.example.org", "maps.example.org"),
    ("  MAPS.Example.ORG ", "maps.example.org"),
    ("https://maps.example.org/", "maps.example.org"),
    ("HTTPS://maps.example.org", "maps.example.org"),
    ("maps.example.org:443", "maps.example.org"),
    ("maps.example.org:8443", "maps.example.org:8443"),
    ("https://my-maps.example.org:8443/", "my-maps.example.org:8443"),
])
def test_addresses_that_are_taken(given, kept):
    assert address_ok(given) == kept


@pytest.mark.parametrize("given", [
    "", "   ", None, 5, "http://maps.example.org", "ftp://maps.example.org", "maps", "localhost",
    "127.0.0.1", "203.0.113.7", "203.0.113.7:8443", "[2001:db8::1]", "2001:db8::1",
    "ada@maps.example.org", "https://ada:secret@maps.example.org", "maps.example.org/tiles",
    "https://maps.example.org/maps/", "maps.example.org?x=1", "maps.example.org#top", "maps.example.org:0",
    "maps.example.org:70000", "maps.example.org:port", "maps.-example.org", "maps..example.org",
    "maps example.org", "a" * 64 + ".example.org", ("a" * 60 + ".") * 4 + "org",
    "0x7f.0x1", "0x7f.1.0x0", "0xc0.0xa8.0x1.0x7",                 # an IP address written in other numbers
])
def test_addresses_that_are_refused_in_plain_words(given):
    with pytest.raises(PassProblem) as refused:
        address_ok(given)
    words = str(refused.value)
    assert words.endswith(".") and len(words) < 160
    if isinstance(given, str) and given.strip() not in ("", "maps", "maps.example.org"):
        assert given.strip() not in words                     # never the address back (but the example's)


def test_a_pass_holds_the_address_and_the_key():
    assert make_pass(ADDRESS, KEY) == PASS
    assert parse_pass(PASS) == (ADDRESS, KEY)
    assert parse_pass("  " + PASS.replace("maats-pass:", "MAATS-PASS:") + "\n") == (ADDRESS, KEY)
    assert parse_pass(f"maats-pass:{ADDRESS}:8443:{KEY}") == (f"{ADDRESS}:8443", KEY)
    # From the page: the whole pass, or the key with the address beside it; always kept the same way.
    assert pass_from(PASS) == PASS
    assert pass_from(f"  {KEY} ", f"https://{ADDRESS.upper()}/") == PASS
    assert pass_from(KEY, f"{ADDRESS}:8443") == f"maats-pass:{ADDRESS}:8443:{KEY}"


@pytest.mark.parametrize("value, address", [
    (KEY, None), (KEY, ""), ("maats-pass:", None), (f"maats-pass:{ADDRESS}", None),
    (f"maats-pass:{ADDRESS}:mts_short", None), (f"maats-pass:203.0.113.7:{KEY}", None),
    (f"maats-pass:{ADDRESS}:{KEY}x", None), ("mts_short", ADDRESS), (KEY, "http://maps.example.org"),
    (None, ADDRESS), (f"https://{ADDRESS}#{KEY}", None),
])
def test_passes_that_are_refused(value, address):
    with pytest.raises(PassProblem) as refused:
        pass_from(value, address)
    assert KEY not in str(refused.value) and ADDRESS not in str(refused.value)


def test_the_pass_its_address_and_its_key_are_blanked_wherever_a_pass_is(home):
    (home / "keys.json").write_text(f'{{"maats_server": "{PASS}"}}', encoding="utf-8")
    keys = load_keys(home)
    assert keys.get("maats_server") == PASS and keys.ends("maats_server") == KEY[-4:]
    text = f"asked https://{ADDRESS}/maps/v1/index.json with Bearer {KEY}; the pass was {PASS}"
    blanked = keys.redact(text)
    assert KEY not in blanked and ADDRESS not in blanked and "maats-pass" not in blanked
    assert blanked.count(HIDDEN) >= 3
    assert keys.redact(f"{ADDRESS}:8443") == f"{HIDDEN}:8443"
    assert repr(keys) == "Keys(maats_server)"
    # A pass only tested (watched) is blanked the same way; the old one stays blanked after a change.
    other = make_pass("other.example.org", OTHER_KEY)
    keys.watch(other)
    assert OTHER_KEY not in keys.redact(OTHER_KEY) and "other.example.org" not in keys.redact("other.example.org")
    keys.remove("maats_server")
    assert KEY not in keys.redact(KEY)
    # And in every log line, whoever wrote it.
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.addFilter(KeyGuard(keys))
    logger = logging.getLogger("test.mappass")
    logger.addHandler(handler)
    try:
        logger.warning("could not reach %s with %s", ADDRESS, KEY)
    finally:
        logger.removeHandler(handler)
    assert ADDRESS not in stream.getvalue() and KEY not in stream.getvalue()


def test_a_short_host_and_a_pass_written_by_hand_are_blanked_as_the_link_uses_them():
    short = Keys({"maats_server": f"maats-pass:ab.io:{KEY}"})
    assert short.redact("host=ab.io url=https://ab.io/maps") == f"host={HIDDEN} url=https://{HIDDEN}/maps"
    # keys.json edited by hand: the address as written, and as the link uses it (lower case, no https://).
    by_hand = Keys({"maats_server": f"maats-pass:https://Maps.Example.org:{KEY}"})
    assert parse_pass(by_hand.get("maats_server")) == (ADDRESS, KEY)
    for text in (f"https://{ADDRESS}/maps/v1/index.json", "Maps.Example.org", KEY):
        blanked = by_hand.redact(text)
        assert ADDRESS not in blanked and "Maps.Example.org" not in blanked and KEY not in blanked, blanked
    assert by_hand.redact("https and http") == "https and http"  # the scheme alone is not a secret


def test_only_passes_have_their_parts_blanked():
    keys = Keys({"windy_webcams": "MADEUP-windy-key-0000:abcdefgh"})
    assert keys.redact("abcdefgh") == "abcdefgh"            # a colon in another key splits nothing


def test_the_owner_s_command_prints_a_pass_the_app_reads(tmp_path):
    """server/admin.py new-key --address prints the key inside a map pass; the engine reads it whole."""
    from server import admin
    settings = tmp_path / "server.toml"
    settings.write_text(f'[server]\ndatabase = "{(tmp_path / "data" / "maats.db").as_posix()}"\n'
                        f'state = "{(tmp_path / "state").as_posix()}"\n[maps]\nfolder = "{tmp_path.as_posix()}"\n',
                        encoding="utf-8")

    def run(*arguments):
        out = io.StringIO()
        return admin.run(["--config", str(settings), *arguments], out=out), out.getvalue()

    assert run("add-person", "Ada")[0] == 0
    code, said = run("new-key", "Ada", "--label", "Laptop", "--address", f"https://{ADDRESS.upper()}/")
    assert code == 0
    line = said.splitlines()[1]
    address, key = parse_pass(line)
    assert address == ADDRESS and serverlink.KEY_SHAPE.fullmatch(key) and line == make_pass(ADDRESS, key)
    assert said.count(key) == 1 and "shown only this once" in said and "Server maps" in said
    # Without --address: the key alone, and how to make the pass.
    code, said = run("new-key", "Ada", "--label", "PC")
    lines = said.splitlines()
    assert code == 0 and serverlink.KEY_SHAPE.fullmatch(lines[1]) and "maats-pass:" in lines[2]
    # A bad address: refused before any key is made.
    code, said = run("new-key", "Ada", "--label", "Tablet", "--address", "203.0.113.7")
    assert code == 2 and "mts_" not in said and "not an IP address" in said
    code, said = run("new-key", "Ada", "--label", "Tablet", "--address", "0x7f.0x1")
    assert code == 2 and "mts_" not in said and "not an IP address" in said
    code, listed = run("keys")
    assert len(listed.strip().splitlines()) == 2
