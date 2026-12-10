"""The Planeteer - MAATS engine: feeds, the live picture, the map file server, settings.

The app's name is "Planeteer - MAATS" wherever a person sees it (the window's
title, the name in the top strip, every sentence and credit it writes in its own
name). The technical names stay "MAATS": the data folder %LOCALAPPDATA%\\MAATS
(the user's keys and maps live there and are not moved), MAATS_HOME, the name
given to the services (PLAIN_USER_AGENT below: they already know it, and a
product token cannot hold spaces), package, file and folder names. Comments in
the code still say "MAATS" for short.
"""

# The one true version of the app: the release zip, its release.json, the
# name given to the services and Settings > About all take it from here.
# X.Y.Z, only ever going up (docs/ARCHITECTURE.md, "Installing"). Every version
# has its entry at the top of engine/data/whats-new.json ("What's new"): the
# tests and the release build refuse a version without one.
__version__ = "0.3.26"

APP_NAME = "Planeteer - MAATS"

# The project's public home on the web, once it has one (the GitHub address of
# the repository, or the public profile while the repository is private).
# Open Waters asks every app to name such an address in its User-Agent, and
# says it will refuse apps that do not from 2027 (see docs/KNOWN-ISSUES.md).
PROJECT_URL = "https://github.com/PastFumbler/MAATS"

# The app's name and version as services see them: "MAATS/0.2.3".
PRODUCT = f"MAATS/{__version__}"

PLAIN_USER_AGENT = f"{PRODUCT} (desktop tracker)"


def user_agent(with_address: bool = False) -> str:
    """How MAATS names itself to a service: the app and its version, nothing
    about the user. `with_address` adds the project's home for the services
    that ask for one, when there is one."""
    if with_address and PROJECT_URL:
        return f"{PRODUCT} ({PROJECT_URL})"
    return PLAIN_USER_AGENT
