"""Turn pytest's JUnit report into GitHub annotations, so a failed online run names its failing tests.

Used only by .github/workflows/tests.yml after a failed test step. Reads the report given as the first argument
and prints at most 20 "::error" lines (test name and the first lines of the reason).
"""
import sys
import xml.etree.ElementTree as ET


def clean(text: str) -> str:
    return text.replace("%", "%25").replace("\r", "").replace("\n", "%0A")


def main(path: str) -> None:
    shown = 0
    for case in ET.parse(path).getroot().iter("testcase"):
        for bad in list(case.findall("failure")) + list(case.findall("error")):
            name = f"{case.get('classname', '')}::{case.get('name', '')}"
            said = (bad.get("message") or "") + "\n" + "\n".join((bad.text or "").strip().splitlines()[-12:])
            print(f"::error title={clean(name)[:200]}::{clean(said)[:1500]}")
            shown += 1
            if shown >= 20:
                return


if __name__ == "__main__":
    main(sys.argv[1])
