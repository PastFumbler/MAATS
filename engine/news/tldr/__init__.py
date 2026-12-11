"""TL;DR in a news item: a short summary of an official notice, made when the user opens it.

    tldr = make_tldr(news, settings, "live")    # fake | live | none
    tldr.offer(item)                            # "held" | "page" | None
    tldr.start(item_id) / tldr.state(item_id) / tldr.cancel(item_id)

Only the sources of allow.py's list get one: from the text the app already
holds, or from the notice's own page read once when the item is opened
(page.py, robots.txt obeyed). Written by a local AI (Ollama at a loopback
address only, ollama.py) when it is there, else the notice's opening
sentences (extract.py). Press stories never get one. Nothing of a page or a
TL;DR is ever kept on disk, logged or sent anywhere but the local Ollama.
docs/ARCHITECTURE.md ("TL;DR in a news item") is the contract.
"""

from .service import Gone, NotOffered, TldrService, make_tldr

__all__ = ["Gone", "NotOffered", "TldrService", "make_tldr"]
