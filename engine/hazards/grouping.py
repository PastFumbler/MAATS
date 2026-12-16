"""The same disease in the same country, reported by several agencies, as one
outbreak on the map (docs/ARCHITECTURE.md, "Disease outbreaks", "Grouping").

    symbols, by_notice = group_outbreaks(sources)    # the sources switched on, in agency order (CDC, UK, WHO)

A group is (disease key, country key) (engine/hazards/diseases.py): a notice
whose disease has no key is never grouped. A group holds at most one notice
of each agency (that agency's highest level there, then its newest: CDC's
"Avoid All Travel" is never hidden behind a newer, lower notice of its own;
the window lists that agency's other notices there as rows and lines of
their own, never as "Also reported by"). One symbol stands for the group
on the map: its LEAD's own symbol (so its id stays put while others come and
go), with `also` naming the other members' notices, in agency order. The
lead is the first by: an agency with levels (CDC) before those without, then
agency order, then the higher level, then the newer, then the id. The other
members' own symbols are not shown. `by_notice` gives each notice the group
symbols that stand for its countries, so a list row always finds its symbol.
"""


def _country(symbol_id: str) -> str:
    return symbol_id.rsplit(".", 1)[1]


def _rank(member: tuple) -> tuple:
    symbol = member[1]
    return symbol["level"] or 0, symbol["time"], symbol["id"]


def group_outbreaks(sources) -> tuple[list[dict], dict[str, list[str]]]:
    """(the outbreak symbols on show: each group's lead with `also` filled in; {notice id: [group symbol
    ids, in its countries' order]}). `sources`: objects with `items` (symbols) and `notices`, in agency order.
    Pure: what the sources hold is not changed."""
    groups: dict[tuple, list[tuple]] = {}
    alone: list[tuple] = []
    notices: dict[str, dict] = {}
    for order, source in enumerate(sources):
        held = getattr(source, "notices", {}) or {}
        notices.update(held)
        for symbol in source.items.values():
            if symbol.get("kind") != "outbreak":
                continue
            notice = held.get(symbol.get("notice"))
            key = notice.get("disease_key") if notice else None
            member = (order, symbol, notice)
            if key is None:
                alone.append(member)
            else:
                groups.setdefault((key, _country(symbol["id"])), []).append(member)
    shown: list[dict] = []
    stands: dict[str, str] = {}             # a symbol id -> the id of the symbol that stands for it
    for member in alone:
        symbol = dict(member[1], also=[])
        shown.append(symbol)
        stands[symbol["id"]] = symbol["id"]
    for members in groups.values():
        chosen: dict[int, tuple] = {}         # each agency's member: its highest level, then its newest
        for member in members:
            held = chosen.get(member[0])
            if held is None or _rank(member) > _rank(held):
                chosen[member[0]] = member
        ranked = sorted(chosen.values(), key=lambda member: (
            member[1]["level"] is None, member[0], -(member[1]["level"] or 0), -member[1]["time"], member[1]["id"]))
        lead = ranked[0]
        others = sorted(ranked[1:], key=lambda member: member[0])
        symbol = dict(lead[1], also=[member[1]["notice"] for member in others])
        shown.append(symbol)
        for member in members:
            stands[member[1]["id"]] = symbol["id"]
    by_notice: dict[str, list[str]] = {}
    for notice_id, notice in notices.items():
        ids = [stands[symbol_id] for symbol_id in notice.get("symbols", []) if symbol_id in stands]
        by_notice[notice_id] = list(dict.fromkeys(ids))
    return shown, by_notice
