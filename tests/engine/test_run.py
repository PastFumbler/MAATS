"""run.py: starting and stopping, with the native window replaced by a stand-in."""

import asyncio
import socket
import sys
import urllib.error
import urllib.request

import engine.shell
import run


def test_run_serves_the_window_its_address_and_stops_when_it_closes(monkeypatch):
    seen = {}

    def stand_in_window(url, debug_port, on_minimised=None, on_window=None):
        # What the real window does first: load the address it was given.
        seen["url"], seen["debug_port"] = url, debug_port
        try:
            with urllib.request.urlopen(url, timeout=5) as reply:
                seen["status"], seen["cookie"] = reply.status, reply.headers["Set-Cookie"]
        except urllib.error.HTTPError as error:  # 404 when window/dist is not built
            seen["status"], seen["cookie"] = error.code, error.headers["Set-Cookie"]

    monkeypatch.setattr(engine.shell, "open_window", stand_in_window)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "fake", "--seed", "3"])
    assert run.main() == 0

    assert seen["url"].startswith("http://127.0.0.1:") and "/?token=" in seen["url"]
    token = seen["url"].split("token=")[1]
    assert len(token) >= 32                      # random, and long enough not to be guessed
    assert seen["debug_port"] is None            # remote debugging is off unless asked for
    assert seen["status"] in (200, 404)
    assert seen["cookie"].startswith(f"maats={token};")


def test_each_start_makes_a_new_token(monkeypatch):
    urls = []
    monkeypatch.setattr(engine.shell, "open_window", lambda url, debug_port, **_: urls.append(url))
    monkeypatch.setattr(sys, "argv", ["run.py"])
    assert run.main() == 0 and run.main() == 0
    assert urls[0].split("token=")[1] != urls[1].split("token=")[1]


def test_a_port_already_in_use_is_reported_not_crashed_on(monkeypatch, capsys):
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        port = taken.getsockname()[1]
        monkeypatch.setattr(sys, "argv", ["run.py", "--no-window", "--port", str(port)])
        assert run.main() == 1
    assert f"port {port}" in capsys.readouterr().err


async def test_without_a_window_running_is_said_only_once_the_engine_takes_connections(monkeypatch):
    # Whoever waits for the line (the browser tests) asks at once: the port must take connections by then.
    from engine.app import Engine
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    maats = Engine(token="test", source="fake", seed=1)
    said = []

    def stand_in_print(text, flush=False):
        with socket.create_connection(("127.0.0.1", port), timeout=5):
            said.append(text)
        maats.quit()

    monkeypatch.setattr(run, "print", stand_in_print, raising=False)
    url = f"http://127.0.0.1:{port}/?token=test"
    await asyncio.wait_for(run.engine_alone(maats, sock, url), 60)
    assert said == [f"Planeteer - MAATS engine running. Open {url}"]


def test_the_app_is_called_planeteer_maats_where_people_see_it_and_maats_where_programs_do(monkeypatch, tmp_path):
    import engine
    import engine.config
    from pathlib import Path

    # What a person sees: the window's title bar and the page's title.
    assert engine.APP_NAME == "Planeteer - MAATS"
    assert engine.shell.WINDOW_TITLE == "Planeteer - MAATS"
    page = (Path(run.__file__).parent / "window" / "index.html").read_text(encoding="utf-8")
    assert "<title>Planeteer - MAATS</title>" in page
    assert 'aria-label="Planeteer - MAATS"' in page
    # What programs see stays: the services know the app as MAATS/<version>,
    # and the user's keys and maps stay in the MAATS data folder.
    assert engine.user_agent() == f"MAATS/{engine.__version__} (desktop tracker)"
    assert engine.user_agent(with_address=True) == f"MAATS/{engine.__version__} ({engine.PROJECT_URL})"
    monkeypatch.delenv("MAATS_HOME", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert engine.config.data_home() == tmp_path / "MAATS"
