"""Builds window/src/hygstars.ts: the bright stars the globe draws behind the
earth (docs/ARCHITECTURE.md, "Sky and spin"), from the HYG Database v4.4 by
Astronexus (https://codeberg.org/astronexus/hyg), licensed CC BY-SA 4.0
(https://creativecommons.org/licenses/by-sa/4.0/).

Only for the people who keep the repository: the app never runs it and never
fetches anything. Download the catalogue by hand (hyg_v44.csv.gz, from
https://codeberg.org/astronexus/hyg/media/branch/main/data/hyg/CURRENT/hyg_v44.csv.gz),
then run, from the repository folder, with the project's own Python:

    .venv\\Scripts\\python.exe tools\\make_stars.py <path of hyg_v44.csv.gz>

and look at the difference before keeping it.

What is kept: every star of visual magnitude MAG_LIMIT or brighter (the Sun
left out), with only its right ascension and declination (J2000, in degrees,
to 0.001) and its magnitude (to 0.01), brightest first. Nothing else of the
catalogue (names, distances, motions, colours) goes into the app.

Python standard library only. The last line is SUCCESS or FAILED: <reason>.
"""

import csv
import gzip
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "window" / "src" / "hygstars.ts"
MAG_LIMIT = 4.9
PER_LINE = 6

HEADER = """\
// The bright stars of the globe's sky (docs/ARCHITECTURE.md, "Sky and spin").
//
// From the HYG Database v4.4 by Astronexus (https://codeberg.org/astronexus/hyg),
// licensed CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).
// Changed: reduced to the {count} stars of magnitude {limit} and brighter (the Sun
// left out), with only their position and brightness, rounded; brightest first.
// This file alone is under CC BY-SA 4.0 (window/licences/hyg-database.txt); the
// rest of the app keeps its own licence.
//
// Made by tools/make_stars.py: do not edit by hand.

/**
 * Three numbers a star: right ascension and declination (J2000, degrees) and
 * visual magnitude (smaller is brighter).
 */
export const HYG_STARS: readonly number[] = [
"""


def main(path: str) -> None:
    stars = []
    with gzip.open(path, "rt", encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            if row["id"] == "0" or row["proper"] == "Sol" or not row["mag"]:
                continue
            mag = float(row["mag"])
            if mag > MAG_LIMIT:
                continue
            ra = float(row["ra"]) * 15         # hours to degrees
            dec = float(row["dec"])
            if not (0 <= ra < 360 and -90 <= dec <= 90):
                raise ValueError(f"star {row['id']} is not in the sky: {ra} {dec}")
            stars.append((mag, round(ra % 360, 3), round(dec, 3)))
    if not 500 <= len(stars) <= 2500:
        raise ValueError(f"{len(stars)} stars: not the catalogue expected")
    stars.sort()

    def number(value: float, places: int) -> str:
        text = f"{value:.{places}f}".rstrip("0").rstrip(".")
        return "0" if text in ("", "-0") else text

    lines = []
    for at in range(0, len(stars), PER_LINE):
        chunk = stars[at:at + PER_LINE]
        lines.append("  " + " ".join(f"{number(ra, 3)},{number(dec, 3)},{number(mag, 2)}," for mag, ra, dec in chunk))
    text = HEADER.format(count=len(stars), limit=MAG_LIMIT) + "\n".join(lines) + "\n];\n"
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"{len(stars)} stars written to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("give the path of hyg_v44.csv.gz")
        main(sys.argv[1])
    except Exception as error:  # noqa: BLE001 - one plain line for whoever runs it
        print(f"FAILED: {error}")
        sys.exit(1)
    print("SUCCESS")
