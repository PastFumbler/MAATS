"""The World briefing (docs/ARCHITECTURE.md, "World briefing (part 1)" and "(part 2)"): numbered facts from what
the app holds (facts.py, with their places: places.py), written up or put in order by the local model when Ollama
runs on this PC (prompt.py), every sentence checked against its facts (check.py), press headlines put under its
themes by the app and never by the model (press.py), kept on this PC for 30 days (folder.py), made one at a time
(service.py), by the button or once a day at a chosen time (daily.py, power.py).

Area summaries (docs/ARCHITECTURE.md, "Watched areas (part 2)"): the same checks for one watched area at a time,
from the official material inside it and the app's own counts of its news (area.py, summaries.py), by the button or
when the app opens (areaopen.py). The model's steps are shared (asking.py)."""

from .areaopen import AreaOpenRun
from .daily import DailyRun
from .facts import Held
from .power import on_mains
from .service import BriefingBusy, BriefingService
from .summaries import AreaSummaries, SummaryBusy

__all__ = ["AreaOpenRun", "AreaSummaries", "BriefingBusy", "BriefingService", "DailyRun", "Held", "SummaryBusy",
           "on_mains"]
