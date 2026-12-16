"""Which disease a notice is about, so that the same disease in the same
country, reported by several agencies, shows as one outbreak
(docs/ARCHITECTURE.md, "Disease outbreaks").

Nothing here guesses. Each agency's own disease words are taken from its
title by a fixed rule (`disease_of`), written plainly (`normalise`) and
looked up in a small, explicit table of spellings (DISEASES): two notices
are about the same disease only when their words are spellings of the same
entry, or are exactly the same words. No fuzzy matching, no prefixes. A
spelling is added to the table only when it is surely the same disease.

    disease_of("cdc", "Global Measles")                         -> "Measles"
    disease_of("uk-thp", "Dengue in Testland")                  -> "Dengue"
    disease_of("who", "Ebola disease caused by Sudan virus- Testland") -> "Ebola disease caused by Sudan virus"
    disease_key("Ebola disease caused by Sudan virus")          -> "ebola"
    disease_key("Example Fever")                                -> "n:example fever"
"""

import re
import unicodedata

KEY_WORDS_MOST = 56                 # the words of a key made of words ("n:...")
DISEASE_MOST = 80                   # the disease words kept on a notice

# One entry per disease: its key and its spellings, already written as `normalise` writes them. Not grouped on
# purpose: plain "avian influenza" or "bird flu" (no subtype: not surely the same disease), "arboviral diseases"
# (several diseases), anything else (only the very same words).
DISEASES: dict[str, tuple[str, ...]] = {
    "ebola": ("ebola", "ebola disease", "ebola virus disease", "evd", "ebola disease caused by bundibugyo virus",
              "ebola disease caused by sudan virus", "ebola disease caused by zaire virus",
              "bundibugyo virus disease", "sudan virus disease", "ebola bundibugyo virus disease",
              "ebola sudan virus disease", "ebola zaire virus disease"),
    "marburg": ("marburg", "marburg virus disease"),
    "mpox": ("mpox", "clade i mpox", "clade ia mpox", "clade ib mpox", "clade ii mpox", "monkeypox",
             "mpox clade i", "mpox clade ia", "mpox clade ib", "mpox clade ii"),
    "polio": ("polio", "poliomyelitis", "poliovirus", "circulating vaccine derived poliovirus",
              "circulating vaccine derived poliovirus type 1", "circulating vaccine derived poliovirus type 2",
              "circulating vaccine derived poliovirus type 3", "circulating vaccine derived poliovirus type 1 cvdpv1",
              "circulating vaccine derived poliovirus type 2 cvdpv2",
              "circulating vaccine derived poliovirus type 3 cvdpv3", "wild poliovirus type 1"),
    "measles": ("measles",),
    "dengue": ("dengue", "dengue fever"),
    "chikungunya": ("chikungunya", "chikungunya virus disease", "chikungunya fever"),
    "zika": ("zika", "zika virus disease"),
    "oropouche": ("oropouche", "oropouche fever", "oropouche virus disease"),
    "yellow-fever": ("yellow fever",),
    "cholera": ("cholera",),
    "diphtheria": ("diphtheria",),
    "lassa": ("lassa fever",),
    "nipah": ("nipah", "nipah virus", "nipah virus disease", "nipah viral disease", "nipah virus infection"),
    "mers": ("mers", "mers cov", "middle east respiratory syndrome", "middle east respiratory syndrome mers",
             "middle east respiratory syndrome coronavirus", "middle east respiratory syndrome coronavirus mers cov"),
    "avian-flu-h5n1": ("influenza a h5n1", "avian influenza a h5n1", "h5n1", "avian influenza h5n1"),
    "rabies": ("rabies",),
    "plague": ("plague",),
    "rift-valley-fever": ("rift valley fever",),
    "cchf": ("crimean congo haemorrhagic fever", "crimean congo hemorrhagic fever"),
    "west-nile": ("west nile", "west nile fever", "west nile virus"),
    "meningococcal": ("meningococcal disease",),
    "pertussis": ("pertussis", "whooping cough"),
    "hepatitis-a": ("hepatitis a",),
    "typhoid": ("typhoid", "typhoid fever"),
}
_SPELLINGS = {spelling: key for key, spellings in DISEASES.items() for spelling in spellings}

_NOT_WORD = re.compile(r"[^a-z0-9]+")
# WHO's titles: "<disease> - <where>"; the dash may be an en or em dash, or glued to the word before ("virus- X").
WHO_DASH = re.compile(r"(?:\s+[-–—]\s+|(?<=\S)[-–]\s+)")


def normalise(words) -> str:
    """Lower case, accents and apostrophes dropped, every run of other characters one space."""
    if not isinstance(words, str):
        return ""
    plain = unicodedata.normalize("NFKD", words)
    plain = "".join(character for character in plain if not unicodedata.combining(character)).lower()
    plain = plain.replace("’", "").replace("'", "")
    return _NOT_WORD.sub(" ", plain).strip()


def who_split(title: str) -> tuple[str, str] | None:
    """(disease words, where words) of a WHO title at its LAST dash separator; None without one."""
    found = list(WHO_DASH.finditer(title))
    if not found:
        return None
    last = found[-1]
    return title[:last.start()].strip(), title[last.end():].strip()


def disease_of(style: str, title) -> str:
    """The agency's own disease words of a title: "cdc" (the title before its last " in ", a leading "Global "
    dropped; no " in ": the title), "uk" (before the last " in "), "who" (before the last dash)."""
    if not isinstance(title, str):
        return ""
    title = " ".join(title.split())
    if style == "who":
        split = who_split(title)
        words = split[0] if split else title
    else:
        words = title.rsplit(" in ", 1)[0] if " in " in title else title
        if style == "cdc" and words.lower().startswith("global "):
            words = words[7:]
    return words.strip()[:DISEASE_MOST]


def disease_key(words) -> str | None:
    """The table's key for the words, else "n:" and the words as written plainly (only the very same words
    match); None for no words (never grouped)."""
    plain = normalise(words)
    if not plain:
        return None
    return _SPELLINGS.get(plain) or "n:" + plain[:KEY_WORDS_MOST].strip()
