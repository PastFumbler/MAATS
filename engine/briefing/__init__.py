"""The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)"): numbered facts from what the app holds
(facts.py), put in order by the local model when Ollama runs on this PC (prompt.py, check.py), kept on this
PC for 30 days (folder.py), made one at a time (service.py)."""

from .facts import Held
from .service import BriefingBusy, BriefingService

__all__ = ["BriefingBusy", "BriefingService", "Held"]
