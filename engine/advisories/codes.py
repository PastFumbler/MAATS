"""Which country each government's travel advice is about: the two-letter
country keys of the rest of the app (engine/countries.py, "Countries").

The State Department's advisories name their country by the three letters
in their page's address (".../destination.irn.html"), read through ISO
3166-1, with the few places the Department writes with letters of its own
(Kosovo, the West Bank, Gaza, Saba and Sint Eustatius) given here by hand.
An advisory whose page has another shape (".../tonga-travel-advisory.html")
is placed by its `Category`, the old FIPS 10-4 code (Iran is "IR" there,
Ireland "EI"), where that code is its alone in the answer, else by its name.

Canada's feed is keyed by two letters already; its few entries for a part
of a country ("PT-20", the Azores; "IC", the Canary Islands) belong to that
country's row (PARENTS).

The UK's pages (the FCDO's, on GOV.UK) are named by the last word of their
address ("/foreign-travel-advice/the-gambia") and by a name ("The Gambia").
A page is placed by that word where UK_SLUGS gives it (the names the place
lists do not know, the renamed and the shared: "Naoero", "Czechia", one page
for the Cook Islands, Tokelau and Niue), else by its name, else by the word
read as a name. The UK keeps Israel and Palestine on pages of their own
("israel", "palestine"), each a row of its own, whatever parts each page
names.
"""

import re
from urllib.parse import urlsplit, urlunsplit

from ..destination import country_spellings
from ..placedb import normalise

# ISO 3166-1: alpha-3 -> alpha-2 (every officially assigned code).
_ISO = """
ABW AW AFG AF AGO AO AIA AI ALA AX ALB AL AND AD ARE AE ARG AR ARM AM ASM AS ATA AQ ATF TF ATG AG AUS AU AUT AT
AZE AZ BDI BI BEL BE BEN BJ BES BQ BFA BF BGD BD BGR BG BHR BH BHS BS BIH BA BLM BL BLR BY BLZ BZ BMU BM BOL BO
BRA BR BRB BB BRN BN BTN BT BVT BV BWA BW CAF CF CAN CA CCK CC CHE CH CHL CL CHN CN CIV CI CMR CM COD CD COG CG
COK CK COL CO COM KM CPV CV CRI CR CUB CU CUW CW CXR CX CYM KY CYP CY CZE CZ DEU DE DJI DJ DMA DM DNK DK DOM DO
DZA DZ ECU EC EGY EG ERI ER ESH EH ESP ES EST EE ETH ET FIN FI FJI FJ FLK FK FRA FR FRO FO FSM FM GAB GA GBR GB
GEO GE GGY GG GHA GH GIB GI GIN GN GLP GP GMB GM GNB GW GNQ GQ GRC GR GRD GD GRL GL GTM GT GUF GF GUM GU GUY GY
HKG HK HMD HM HND HN HRV HR HTI HT HUN HU IDN ID IMN IM IND IN IOT IO IRL IE IRN IR IRQ IQ ISL IS ISR IL ITA IT
JAM JM JEY JE JOR JO JPN JP KAZ KZ KEN KE KGZ KG KHM KH KIR KI KNA KN KOR KR KWT KW LAO LA LBN LB LBR LR LBY LY
LCA LC LIE LI LKA LK LSO LS LTU LT LUX LU LVA LV MAC MO MAF MF MAR MA MCO MC MDA MD MDG MG MDV MV MEX MX MHL MH
MKD MK MLI ML MLT MT MMR MM MNE ME MNG MN MNP MP MOZ MZ MRT MR MSR MS MTQ MQ MUS MU MWI MW MYS MY MYT YT NAM NA
NCL NC NER NE NFK NF NGA NG NIC NI NIU NU NLD NL NOR NO NPL NP NRU NR NZL NZ OMN OM PAK PK PAN PA PCN PN PER PE
PHL PH PLW PW PNG PG POL PL PRI PR PRK KP PRT PT PRY PY PSE PS PYF PF QAT QA REU RE ROU RO RUS RU RWA RW SAU SA
SDN SD SEN SN SGP SG SGS GS SHN SH SJM SJ SLB SB SLE SL SLV SV SMR SM SOM SO SPM PM SRB RS SSD SS STP ST SUR SR
SVK SK SVN SI SWE SE SWZ SZ SXM SX SYC SC SYR SY TCA TC TCD TD TGO TG THA TH TJK TJ TKL TK TKM TM TLS TL TON TO
TTO TT TUN TN TUR TR TUV TV TWN TW TZA TZ UGA UG UKR UA UMI UM URY UY USA US UZB UZ VAT VA VCT VC VEN VE VGB VG VIR VI
VNM VN VUT VU WLF WF WSM WS YEM YE ZAF ZA ZMB ZM ZWE ZW
"""
_PAIRS = _ISO.split()
ISO3 = dict(zip(_PAIRS[0::2], _PAIRS[1::2]))

# The State Department's own three letters for places ISO 3166-1 has no code for (or one it does not use).
ISO3.update({
    "XKS": "XK",        # Kosovo (the key Natural Earth uses too)
    "XGZ": "PS",        # Gaza: a part of Palestine's row
    "XWB": "PS",        # the West Bank: the same
    "XQX": "BQ",        # Saba and Sint Eustatius: the Caribbean Netherlands, with Bonaire
})

# The State Department's `Category`: FIPS 10-4 codes (the US Government's old country codes, not
# ISO's: Iran is "IR", Ireland "EI"), with a few letters of the Department's own. Used only where an
# advisory's page address names no country, and only for a code that ONE advisory of the answer carries:
# the Department files Gaza and the West Bank under Israel's "IS", and Bonaire with Saba under "A1".
_FIPS = """
AA AW AC AG AE AE AF AF AG DZ AJ AZ AL AL AM AM AN AD AO AO AQ AS AR AR AS AU AT AU AU AT AV AI AY AQ BA BH
BB BB BC BW BD BM BE BE BF BS BG BD BH BZ BK BA BL BO BM MM BN BJ BO BY BP SB BR BR BT BT BU BG BV BV BX BN
BY BI CA CA CB KH CD TD CE LK CF CG CG CD CH CN CI CL CJ KY CK CC CM CM CN KM CO CO CQ MP CS CR CT CF CU CU
CV CV CW CK CY CY DA DK DJ DJ DO DM DR DO EC EC EG EG EI IE EK GQ EN EE ER ER ES SV ET ET EZ CZ FG GF FI FI
FJ FJ FK FK FM FM FO FO FP PF FR FR FS TF GA GM GB GA GG GE GH GH GI GI GJ GD GK GG GL GL GM DE GP GP GQ GU
GR GR GT GT GV GN GY GY GZ PS HA HT HK HK HM HM HO HN HR HR HU HU IC IS ID ID IM IM IN IN IO IO IR IR IS IL
IT IT IV CI IZ IQ JA JP JE JE JM JM JO JO KE KE KG KG KN KP KR KI KS KR KT CX KU KW KV XK KZ KZ LA LA LE LB
LG LV LH LT LI LR LO SK LS LI LT LS LU LU LY LY MA MG MB MQ MC MO MD MD MG MN MH MS MI MW MJ ME MK MK ML ML
MN MC MO MA MP MU MR MR MT MT MU OM MV MV MX MX MY MY MZ MZ NC NC NE NU NF NF NG NE NH VU NI NG NL NL NN SX
NO NO NP NP NR NR NS SR NU NI NZ NZ OD SS PA PY PC PN PE PE PK PK PL PL PM PA PO PT PP PG PS PW PU GW QA QA
RE RE RI RS RM MH RN MF RO RO RP PH RQ PR RS RU RW RW SA SA SB PM SC KN SE SC SF ZA SG SN SH SH SI SI SL SL
SM SM SN SG SO SO SP ES ST LC SU SD SV SJ SW SE SX GS SY SY SZ CH TB BL TD TT TH TH TI TJ TK TC TL TK TN TO
TO TG TP ST TS TN TT TL TU TR TV TV TW TW TX TM TZ TZ UC CW UG UG UK GB UP UA US US UV BF UY UY UZ UZ VC VC
VE VE VI VG VM VN VQ VI VT VA WA NA WE PS WF WF WI EH WS WS WZ SZ YM YE ZA ZM ZI ZW
"""
_FIPS_PAIRS = _FIPS.split()
FIPS = dict(zip(_FIPS_PAIRS[0::2], _FIPS_PAIRS[1::2]))
# The Department's own letters, where they differ from FIPS 10-4 (seen in its answers).
FIPS.update({
    "A1": "BQ",         # Bonaire, Saba and Sint Eustatius
    "A2": "GF",         # French Guiana (FIPS "FG")
    "GW": "GW",         # Guinea-Bissau (FIPS "PU")
    "MF": "MF",         # French Saint Martin (FIPS "RN"; FIPS "MF" is Mayotte)
    "MQ": "MQ",         # Martinique (FIPS "MB"; FIPS "MQ" is Midway)
    "NT": "BL",         # Saint Barthelemy (FIPS "TB")
    "SR": "CH",         # Switzerland (FIPS "SZ")
    "TA": "TO",         # Tonga, its newer page (FIPS "TN")
})

# Canada's entries for a part of a country: the country whose row they join.
PARENTS = {"IC": "ES"}              # the Canary Islands, Spain
# The UK's pages that their name alone does not place (or that are pinned here so that a change of
# the place lists' spellings cannot move them): the last word of the page's address -> its keys.
# A page about several places fills a row for each.
UK_SLUGS = {
    "the-gambia": ("GM",), "the-bahamas": ("BS",), "naoero": ("NR",), "federated-states-of-micronesia": ("FM",),
    "kosovo": ("XK",), "democratic-republic-of-the-congo": ("CD",), "congo": ("CG",),
    "israel": ("IL",), "palestine": ("PS",), "western-sahara": ("EH",),
    "usa": ("US",), "czechia": ("CZ",), "myanmar": ("MM",), "cape-verde": ("CV",), "eswatini": ("SZ",),
    "turkey": ("TR",), "cote-d-ivoire": ("CI",), "timor-leste": ("TL",), "north-korea": ("KP",),
    "south-korea": ("KR",), "macao": ("MO",), "hong-kong": ("HK",), "taiwan": ("TW",),
    "pitcairn-island": ("PN",), "st-kitts-and-nevis": ("KN",), "st-lucia": ("LC",),
    "st-pierre-and-miquelon": ("PM",), "st-vincent-and-the-grenadines": ("VC",),
    "st-helena-ascension-and-tristan-da-cunha": ("SH",), "bonaire-sint-eustatius-saba": ("BQ",),
    "st-martin-and-st-barthelemy": ("MF", "BL"), "cook-islands-tokelau-and-niue": ("CK", "TK", "NU"),
    "antarctica-british-antarctic-territory": ("AQ",), "curacao": ("CW",), "sint-maarten": ("SX",),
    "reunion": ("RE",),
}
# Official long names (the UN's, ICAO's) that the place lists do not hold, as notices about airspace write
# them: their words (normalised) -> the country's key. A name written "Korea, Democratic People's Republic
# of" or "Korea (Democratic People's Republic of)" is read turned round first (`name_key`).
OFFICIAL_NAMES = {
    "DEMOCRATIC PEOPLE S REPUBLIC OF KOREA": "KP", "DPRK": "KP", "REPUBLIC OF KOREA": "KR",
    "DEMOCRATIC REPUBLIC OF THE CONGO": "CD", "DEMOCRATIC REPUBLIC OF CONGO": "CD", "DRC": "CD",
    "CONGO KINSHASA": "CD", "REPUBLIC OF THE CONGO": "CG", "REPUBLIC OF CONGO": "CG", "CONGO BRAZZAVILLE": "CG",
    "SYRIAN ARAB REPUBLIC": "SY", "ISLAMIC REPUBLIC OF IRAN": "IR", "REPUBLIC OF MOLDOVA": "MD",
    "BOLIVARIAN REPUBLIC OF VENEZUELA": "VE", "PLURINATIONAL STATE OF BOLIVIA": "BO",
    "LAO PEOPLE S DEMOCRATIC REPUBLIC": "LA", "UNITED REPUBLIC OF TANZANIA": "TZ", "STATE OF LIBYA": "LY",
    "STATE OF PALESTINE": "PS", "KOSOVO": "XK",
}
# A bare word that names one country in the place lists but is half the name of two ("Korea", "Congo"):
# never read alone out of a longer name that also says "Democratic" (it would be the other one).
AMBIGUOUS = frozenset({"KOREA", "CONGO"})
_BRACKETED = re.compile(r"^(.+?)\s*\((.+)\)\s*$")
_THE = re.compile(r"^THE\s+")
_UK_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+){0,12}$")
_SUBDIVISION = re.compile(r"^([A-Z]{2})-[A-Z0-9]{1,3}$")    # "PT-20", the Azores
_TWO = re.compile(r"^[A-Z]{2}$")
_DESTINATION = re.compile(r"/destination\.([a-z]{3})\.html$", re.IGNORECASE)


def us_page(link) -> str | None:
    """An advisory's page address as the engine keeps it: https on travel.state.gov only (an http address
    there is the same page, and is upgraded); None for anything else."""
    if not isinstance(link, str) or len(link) > 400:
        return None
    try:
        parts = urlsplit(link.strip())
        if parts.scheme not in ("http", "https") or (parts.hostname or "").lower() != "travel.state.gov":
            return None
        if parts.port is not None or parts.username or parts.password:
            return None
    except ValueError:
        return None
    return urlunsplit(("https", "travel.state.gov", parts.path or "/", parts.query, ""))


def us_key(link, fips, name=None, fips_alone: bool = True) -> str | None:
    """The country key of one State Department advisory: from the three letters of its page's address
    (".../destination.irn.html"); else from its `Category` (FIPS 10-4), only when no other advisory of the
    answer carries the same code (`fips_alone`); else from its own name ("Tonga"); None when it cannot be
    placed (such as "French West Indies", whose islands have advisories of their own)."""
    page = us_page(link)
    if page is not None:
        found = _DESTINATION.search(urlsplit(page).path)
        if found and found.group(1).upper() in ISO3:
            return ISO3[found.group(1).upper()]
    if isinstance(fips, str) and fips_alone and fips in FIPS:
        return FIPS[fips]
    if isinstance(name, str) and name.strip():
        return country_spellings().get(normalise(name)) or None
    return None


def canada_key(code) -> str | None:
    """The country key of one entry of Canada's feed (its own key in the feed)."""
    if not isinstance(code, str):
        return None
    if code in PARENTS:
        return PARENTS[code]
    if _TWO.match(code):
        return code
    part = _SUBDIVISION.match(code)
    return part.group(1) if part else None


def uk_keys(slug, name=None) -> tuple[str, ...]:
    """The country keys of one of the UK's pages: by the last word of its address where UK_SLUGS gives it,
    else by its name ("Ghana"), else by that word read as a name ("sierra-leone"); none when it cannot be
    placed. Never by the page's other names (its "synonyms": Kiribati's "Christmas Island" is not Australia's)."""
    if not isinstance(slug, str) or not _UK_SLUG.match(slug):
        return ()
    if slug in UK_SLUGS:
        return UK_SLUGS[slug]
    spellings = country_spellings()
    for words in (name, slug.replace("-", " ")):
        if isinstance(words, str) and words.strip():
            key = spellings.get(normalise(words))
            if key:
                return (key,)
    return ()


def name_key(words) -> str | None:
    """The country key of a country's name as notices write it: "Syria", "Russian Federation", "Korea,
    North" or "Korea (Democratic People's Republic of)" (read turned round: "Democratic People's Republic
    of Korea"), "Congo, The Democratic Republic of the"; None for anything else (an area, a region)."""
    if not isinstance(words, str) or not words.strip():
        return None
    words = words.strip()
    forms = [words]
    bracketed = _BRACKETED.match(words)
    if bracketed:
        forms.append(f"{bracketed.group(2)} {bracketed.group(1)}")
    if words.count(",") == 1:
        first, second = (part.strip() for part in words.split(","))
        forms.append(f"{second} {first}")
    spellings = country_spellings()
    for form in forms:
        plain_form = normalise(form)
        for written in (plain_form, _THE.sub("", plain_form)):
            # "... Republic of the" turned round ends in "of the": read without it as well.
            for each in (written, re.sub(r"\s+(?:OF|OF THE)$", "", written)):
                key = OFFICIAL_NAMES.get(each) or spellings.get(each)
                if isinstance(key, str) and _TWO.match(key):
                    return key
    return None
