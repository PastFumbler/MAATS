"""keys.json: read safely, and never shown."""

import json
import logging

from engine.keys import HIDDEN, KeyGuard, Keys, load_keys

FAKE = "FAKEKEY0123456789abcdefFAKEKEY99"      # made up; no real key is ever in the repository


def test_no_file_means_no_keys(home):
    keys = load_keys(home)
    assert keys.names() == [] and keys.get("windy_webcams") is None
    assert keys.redact("nothing to hide") == "nothing to hide"


def test_keys_are_read_and_only_their_names_are_ever_shown(home, caplog):
    caplog.set_level(logging.INFO)
    (home / "keys.json").write_text(
        json.dumps({"windy_webcams": f"  {FAKE}\n", "windy_map_forecast": "OTHERKEY-abcdefgh"}),
        encoding="utf-8")
    keys = load_keys(home)
    assert keys.get("windy_webcams") == FAKE and keys.has("windy_map_forecast")
    assert keys.names() == ["windy_map_forecast", "windy_webcams"]
    for shown in (repr(keys), str(keys), f"{keys}", caplog.text):
        assert FAKE not in shown and "OTHERKEY" not in shown
    assert "windy_webcams" in caplog.text            # the name is said, so the user knows it was found


def test_a_file_saved_by_notepad_with_a_byte_order_mark_is_read(home):
    (home / "keys.json").write_bytes(b"\xef\xbb\xbf" + json.dumps({"windy_webcams": FAKE}).encode())
    assert load_keys(home).get("windy_webcams") == FAKE


def test_a_broken_file_means_no_keys_and_none_of_it_is_logged(home, caplog):
    path = home / "keys.json"
    for broken in ('{"windy_webcams": "' + FAKE,                  # cut off
                   json.dumps([FAKE]), json.dumps(FAKE), "",       # not an object
                   "\xff\xfe" + FAKE):                             # not UTF-8 JSON
        path.write_text(broken, encoding="latin-1")
        assert load_keys(home).names() == []
    path.write_bytes(b'{"windy_webcams": "' + FAKE.encode() + b'", "pad": "' + b"x" * 70000 + b'"}')
    assert load_keys(home).names() == []                            # absurdly large: not a key file
    assert FAKE not in caplog.text


def test_values_that_cannot_be_keys_are_left_out(home, caplog):
    (home / "keys.json").write_text(json.dumps({
        "windy_webcams": FAKE,
        "with_a_space": "abcd efgh ijkl",
        "with_a_line_break": "abcdefgh\r\nX-Injected: 1",
        "too_short": "abc", "a_number": 12345678, "empty": "", "nothing": None,
        "Bad Name": "abcdefghijkl",
    }), encoding="utf-8")
    keys = load_keys(home)
    assert keys.names() == ["windy_webcams"]
    assert "abcd efgh" not in caplog.text and "X-Injected" not in caplog.text


def test_redact_blanks_every_key_wherever_it_stands():
    keys = Keys({"a": FAKE, "b": FAKE + "-longer"})
    text = keys.redact(f"GET /x?key={FAKE} failed; header was {FAKE}-longer; {FAKE!r}")
    assert FAKE not in text and text.count(HIDDEN) == 3
    assert keys.redact(None) == "None"


def test_a_key_with_a_quote_or_a_backslash_is_blanked_in_json_as_well():
    tricky = 'Ab"c\\d/e+f=0123456789<x>&y'
    keys = Keys({"a": tricky})
    for as_json in (json.dumps({"name": f"Cam {tricky}"}), json.dumps([tricky], separators=(",", ":"))):
        cleaned = keys.redact(as_json)
        assert tricky not in cleaned and 'Ab\\"c' not in cleaned and HIDDEN in cleaned
        json.loads(cleaned)                                   # still sound JSON
    assert keys.redact(f"plain {tricky}") == f"plain {HIDDEN}"


def test_the_log_guard_cleans_messages_arguments_and_tracebacks():
    keys = Keys({"windy_webcams": FAKE})
    lines = []

    class Collect(logging.Handler):
        def emit(self, record):
            lines.append(self.format(record))

    handler = Collect()
    handler.addFilter(KeyGuard(keys))
    log = logging.getLogger("test-key-guard")
    log.addHandler(handler)
    log.propagate = False
    try:
        log.warning("plain %s", FAKE)
        log.warning("in a dict %s", {"x-windy-api-key": FAKE})
        try:
            raise RuntimeError(f"the service said: bad key {FAKE}")
        except RuntimeError:
            log.exception("it failed")
    finally:
        log.removeHandler(handler)
    assert len(lines) == 3 and "RuntimeError" in lines[2]
    assert all(FAKE not in line for line in lines)
    assert all(HIDDEN in line for line in lines)
