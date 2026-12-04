"""Builds engine/data/airlines.tsv: the airline ICAO designators (the three
letters a flight's callsign starts with, BAW for British Airways) and the
airlines' names, from Wikidata, whose data is in the public domain (CC0).

Only for the people who keep the repository: the app never runs it and never
asks Wikidata anything. Run it from the repository folder with the project's
own Python, then look at the difference before keeping it:

    .venv\\Scripts\\python.exe tools\\make_airlines.py

What is kept (docs/ARCHITECTURE.md, "Plane filters"):

- every item with a three-letter "ICAO airline designator" (P230) and an
  English name, unless it has a "dissolved, abolished or demolished date"
  (P576): a designator is handed out again once its airline has gone;
- a designator that several living items carry (KLM and KLM Asia, Lufthansa
  and Lufthansa Regional) is given to the oldest item (the lowest Q number),
  which in every case looked at was the airline people mean;
- "cargo" when the chosen item is an instance of "cargo airline" (Q1057026).
  Wikidata files only some cargo airlines so (FedEx and UPS yes, Cargolux and
  Atlas Air not), so the window says "known cargo airlines".

Python standard library only. The last line is SUCCESS or FAILED: <reason>.
"""

import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from engine import user_agent  # noqa: E402

OUT = ROOT / "engine" / "data" / "airlines.tsv"
ENDPOINT = "https://query.wikidata.org/sparql"
CARGO_AIRLINE = "Q1057026"
NAME_MOST = 60
QUERY = """
SELECT ?item ?code ?label ?end ?inst WHERE {
  ?item wdt:P230 ?code .
  ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
  OPTIONAL { ?item wdt:P576 ?end . }
  OPTIONAL { ?item wdt:P31 ?inst . }
}
"""

HEADER = """\
# Airline ICAO designators and names, for the plane filter (docs/ARCHITECTURE.md,
# "Plane filters"). Built by tools/make_airlines.py from Wikidata
# (https://www.wikidata.org), whose data is in the public domain: CC0 1.0
# (https://creativecommons.org/publicdomain/zero/1.0/). Built on {built}.
# One airline a line: designator, TAB, "cargo" or "-", TAB, name.
# Living airlines only; a designator several carry goes to the oldest item.
"""


def fetch() -> list[dict]:
    url = ENDPOINT + "?" + urllib.parse.urlencode({"query": QUERY, "format": "json"})
    request = urllib.request.Request(url, headers={
        "User-Agent": user_agent(with_address=True), "Accept": "application/sparql-results+json"})
    with urllib.request.urlopen(request, timeout=180) as answer:
        data = json.loads(answer.read())
    return data["results"]["bindings"]


def tidy(name: str) -> str:
    name = re.sub(r"\s+", " ", name.replace("\t", " ")).strip()
    return name[:NAME_MOST].rstrip()


def build(rows: list[dict]) -> dict[str, tuple[str, bool]]:
    items: dict[int, dict] = {}
    for row in rows:
        number = int(row["item"]["value"].rsplit("/Q", 1)[1])
        item = items.setdefault(number, {"codes": set(), "name": tidy(row["label"]["value"]),
                                         "ended": False, "kinds": set()})
        item["codes"].add(row["code"]["value"].strip().upper())
        if "end" in row:
            item["ended"] = True
        if "inst" in row:
            item["kinds"].add(row["inst"]["value"].rsplit("/", 1)[1])
    chosen: dict[str, tuple[str, bool]] = {}
    for number in sorted(items):                      # the oldest item first: it keeps a shared code
        item = items[number]
        if item["ended"] or not item["name"]:
            continue
        for code in sorted(item["codes"]):
            if re.fullmatch(r"[A-Z]{3}", code) and code not in chosen:
                chosen[code] = (item["name"], CARGO_AIRLINE in item["kinds"])
    return chosen


def main() -> int:
    import datetime
    try:
        rows = fetch()
    except (OSError, ValueError, KeyError) as error:
        print(f"FAILED: Wikidata did not answer ({error})")
        return 1
    table = build(rows)
    if len(table) < 500:
        print(f"FAILED: only {len(table)} airlines came back; the file is left as it was")
        return 1
    lines = [HEADER.format(built=datetime.date.today().isoformat())]
    for code in sorted(table):
        name, cargo = table[code]
        lines.append(f"{code}\t{'cargo' if cargo else '-'}\t{name}\n")
    OUT.write_text("".join(lines), encoding="utf-8", newline="\n")
    print(f"{len(table)} airlines, {sum(1 for _, c in table.values() if c)} of them cargo airlines")
    print("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
