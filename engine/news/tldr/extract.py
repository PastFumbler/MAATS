"""A notice's page turned into its body text, its opening lines, and the AI's answer cleaned.

    body_text(html, allowance, title)   the body's paragraphs, menus and the like left out
    opening_lines(text)                 2 or 3 opening sentences (the extract)
    clean_answer(text)                  the local AI's answer as one plain paragraph

Only the standard library (html.parser). The page is parsed off the event
loop (page.py hands it to a thread). Everything here works on text in
memory: nothing is written, logged or sent.
"""

import re
import unicodedata
from collections import Counter
from html.parser import HTMLParser

from ..model import _UNSEEN

TEXT_KEPT_MAX = 20_000          # characters of page text kept in memory per item
EXTRACT_MAX = 350               # characters of an extract
AI_ANSWER_MAX = 400             # characters of an AI summary shown
STACK_MOST = 256                # open elements followed at most (a deeper page is read flat)
BODY_MIN = 200                  # a body container needs this much paragraph text
LEAD_MIN = 40

SKIPPED_TAGS = frozenset((
    "script", "style", "noscript", "template", "svg", "math", "iframe", "object", "canvas", "nav", "header",
    "footer", "aside", "form", "button", "select", "textarea", "label", "figure", "figcaption", "dialog"))
SKIPPED_ROLES = frozenset(("navigation", "banner", "contentinfo", "complementary", "search", "dialog", "menu"))
BLOCK_TAGS = frozenset((
    "p", "div", "li", "dd", "dt", "dl", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "section", "article",
    "main", "td", "th", "tr", "table", "ul", "ol", "pre", "body", "address", "details", "summary", "center"))
VOID_TAGS = frozenset((
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track",
    "wbr", "keygen"))

NOISE_STARTS = ("data source:", "source:", "sources:", "note:", "notes:", "principal contributor", "tags:",
                "share this", "related", "video:")
CUT_FROM = frozenset(("press office", "media enquiries", "notes to editors", "further information",
                      "contact us", "background"))
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")
_SPACES = re.compile(r"\s+")


class _Node:
    __slots__ = ("tag", "classes", "role", "order")

    def __init__(self, tag: str, classes: frozenset, role: str, order: int):
        self.tag, self.classes, self.role, self.order = tag, classes, role, order


class _Parser(HTMLParser):
    """Paragraphs, each with the chain of its block ancestors (one shared tuple per block start)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        # Each open element: (tag, the block chain before it, skipped?)
        self.stack: list[tuple[str, tuple, bool]] = []
        self.chain: tuple = ()
        self.skipping = 0
        self.deep = Counter()           # start tags past STACK_MOST, not followed: their end tags are ignored
        self.deep_skips = Counter()     # ... and those of them that are skipped with their content
        self.buffer: list[str] = []
        self.paragraphs: list[tuple[tuple, str]] = []
        self.nodes: list[_Node] = []
        self.most = 0                   # the deepest the stack went (for the tests)

    def _flush(self) -> None:
        if self.buffer:
            text = "".join(self.buffer)
            self.buffer = []
            if text.strip():
                self.paragraphs.append((self.chain, text))

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in VOID_TAGS:
            if tag == "br" and not self.skipping:
                self._flush()
            return
        values = {name.lower(): (value or "") for name, value in attrs}
        role = values.get("role", "").strip().lower()
        skipped = (tag in SKIPPED_TAGS or role in SKIPPED_ROLES or "hidden" in values
                   or values.get("aria-hidden", "").strip().lower() == "true")
        if len(self.stack) >= STACK_MOST:
            if skipped:
                self.deep_skips[tag] += 1
                self.skipping += 1
            else:
                self.deep[tag] += 1
            return
        before = self.chain
        if skipped:
            self._flush()
        elif tag in BLOCK_TAGS or role == "main":
            self._flush()
            if not self.skipping:
                node = _Node(tag, frozenset(values.get("class", "").lower().split()), role, len(self.nodes))
                self.nodes.append(node)
                self.chain = before + (node,)
        self.stack.append((tag, before, skipped))
        self.most = max(self.most, len(self.stack))
        if skipped:
            self.skipping += 1

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.deep_skips[tag] > 0:
            self.deep_skips[tag] -= 1
            self.skipping -= 1
            return
        if self.deep[tag] > 0:
            self.deep[tag] -= 1
            return
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                break
        else:
            return                      # no such open element: ignored
        while len(self.stack) > index:
            open_tag, before, skipped = self.stack.pop()
            if open_tag in BLOCK_TAGS or before is not self.chain:
                self._flush()
            if skipped:
                self.skipping -= 1
            self.chain = before

    def handle_data(self, data):
        if not self.skipping:
            self.buffer.append(data)

    def close(self):
        super().close()
        self._flush()


def _has(chain: tuple, node: _Node) -> bool:
    return any(one is node for one in chain)


def _first(nodes: list[_Node], tag: str, word: str) -> _Node | None:
    return next((node for node in nodes if node.tag == tag and word in node.classes), None)


def _under(paragraphs, node: _Node) -> list[str]:
    return [text for chain, text in paragraphs if _has(chain, node)]


def _size(texts: list[str]) -> int:
    return sum(len(_SPACES.sub(" ", text).strip()) for text in texts)


def _container(parser: _Parser, allowance) -> list[str]:
    paragraphs, nodes = parser.paragraphs, parser.nodes
    # a. the site's own hints, in order
    for tag, word in getattr(allowance, "body", ()) or ():
        node = _first(nodes, tag, word)
        if node is not None:
            texts = _under(paragraphs, node)
            if _size(texts) >= BODY_MIN:
                return texts
    # b. the <article> holding the most text (each paragraph's text counted once for every article
    #    holding it, in one pass: a page of thousands of articles stays quick)
    sizes: dict[int, int] = {}
    for chain, text in paragraphs:
        length = len(_SPACES.sub(" ", text).strip())
        for node in chain:
            if node.tag == "article":
                sizes[node.order] = sizes.get(node.order, 0) + length
    if sizes:
        best_order = max(sizes, key=lambda key: (sizes[key], -key))
        if sizes[best_order] >= BODY_MIN:
            return _under(paragraphs, nodes[best_order])
    # c. <main>
    node = next((node for node in nodes if node.tag == "main" or node.role == "main"), None)
    if node is not None:
        texts = _under(paragraphs, node)
        if _size(texts) >= BODY_MIN:
            return texts
    # d. the element whose own <p> children hold the most text (a menu of links is never chosen)
    counts: dict[int, int] = {}
    by_order: dict[int, _Node] = {}
    for chain, text in paragraphs:
        for index in range(len(chain) - 1, 0, -1):
            if chain[index].tag == "p":
                parent = chain[index - 1]
                counts[parent.order] = counts.get(parent.order, 0) + len(_SPACES.sub(" ", text).strip())
                by_order[parent.order] = parent
                break
    if counts:
        order = max(counts, key=lambda key: (counts[key], -key))
        return _under(paragraphs, by_order[order])
    # e. no <p> at all (or too deep to follow): every paragraph, in order.
    return [text for _chain, text in paragraphs]


def _clean(text: str) -> str:
    """One paragraph as one plain line: control and unseen characters out, white space collapsed. The
    parser already decoded the entities, once: nothing is decoded or taken out as markup again."""
    return _SPACES.sub(" ", _visible(text[:20_000])).strip()[:5000]


def _same(a: str, b: str) -> bool:
    return _SPACES.sub(" ", a).strip().casefold() == _SPACES.sub(" ", b).strip().casefold()


def _sentence_like(text: str) -> bool:
    return text.rstrip("\"'”’)]").endswith((".", "!", "?"))


def body_text(html: str, allowance, title: str = "") -> str:
    """The body's paragraphs, cleaned, joined with an empty line, cut at TEXT_KEPT_MAX."""
    parser = _Parser()
    parser.feed(html if isinstance(html, str) else "")
    parser.close()
    texts = _container(parser, allowance)
    lead = getattr(allowance, "lead", None)
    if lead:
        node = _first(parser.nodes, *lead)
        if node is not None:
            lead_texts = _under(parser.paragraphs, node)
            joined = _clean(" ".join(lead_texts))
            if (len(joined) >= LEAD_MIN and _sentence_like(joined)
                    and not any(_same(joined, text) for text in texts)):
                texts = [joined, *texts]
    kept: list[str] = []
    for raw in texts:
        text = _clean(raw)
        if not text:
            continue
        if text.lower().rstrip(":").strip() in CUT_FROM:
            break
        if title and _same(text, title):
            continue
        if text.lower().startswith(NOISE_STARTS) or _EMAIL.search(text):
            continue
        if len(text) < LEAD_MIN and not _sentence_like(text):
            continue
        kept.append(text)
    return "\n\n".join(kept)[:TEXT_KEPT_MAX]


# ------------------------------------------------------------ opening lines

ABBREVIATIONS = frozenset((
    "Mr", "Mrs", "Ms", "Dr", "St", "No", "Nos", "approx", "e.g", "i.e", "etc", "U.S", "U.K", "Jan", "Feb",
    "Mar", "Apr", "Jun", "Jul", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec", "Fig", "vs"))
_BOUNDARY = re.compile(r"[.!?][\"'”’)\]]?(?=\s+[\"'“‘(]?[A-Z0-9])")
_ENDS = re.compile(r"[.!?][\"'”’)\]]?(\s|$)")


def _abbreviation(before: str) -> bool:
    word = before.rsplit(None, 1)[-1] if before.strip() else ""
    word = word.lstrip("\"'“‘([")
    return word in ABBREVIATIONS or (len(word) == 1 and word.isupper())


def sentences(line: str) -> list[str]:
    """The sentences of one line; a last piece without an end is dropped."""
    found, start = [], 0
    for match in _BOUNDARY.finditer(line):
        if line[match.start()] == "." and _abbreviation(line[start:match.start()]):
            continue
        found.append(line[start:match.end()].strip())
        start = match.end()
    rest = line[start:].strip()
    if rest and _sentence_like(rest):
        found.append(rest)
    return [sentence for sentence in found if sentence]


def _usable(sentence: str) -> bool:
    """Long enough, not a lead-in to a list, not a note, and not the tail of a list (starts with a small letter)."""
    return (len(sentence) >= 25 and not sentence.rstrip().endswith(":")
            and not sentence[0].islower()
            and not sentence.lower().startswith(NOISE_STARTS))


def _word_cut(text: str, most: int) -> str:
    cut = text[:most - 3]
    space = cut.rfind(" ")
    if space > most * 0.6:
        cut = cut[:space]
    return cut.rstrip(" ,;:.-") + "..."


def opening_lines(text, most: int = EXTRACT_MAX) -> str:
    """The first 1 to 3 usable sentences, within `most` characters; "" when none."""
    if not isinstance(text, str):
        return ""
    chosen: list[str] = []
    total = 0
    for line in text.split("\n"):
        line = _SPACES.sub(" ", line).strip()
        if not line or not _ENDS.search(line):
            continue                    # a heading, a list entry, a position line
        for sentence in sentences(line):
            if not _usable(sentence):
                continue
            if not chosen:
                if len(sentence) > most:
                    return _word_cut(sentence, most)
                chosen.append(sentence)
                total = len(sentence)
            else:
                if total + 1 + len(sentence) > most:
                    return " ".join(chosen)
                chosen.append(sentence)
                total += 1 + len(sentence)
            if len(chosen) == 3:
                return " ".join(chosen)
    return " ".join(chosen)


# ------------------------------------------------------------ the AI's answer

_THINK = re.compile(r"(?is)<think>.*?</think>|<think>.*\Z")
_LEADING_LINE = re.compile(r"(?i)^\s*here(?: is|'s| are)\b[^\n]*\n")
_LEADING_WORD = re.compile(r"(?i)^\s*(?:summary|tl;?dr)\s*[:\-]\s*")


def _visible(text: str) -> str:
    text = _UNSEEN.sub("", text)
    kept = []
    for character in text:
        if unicodedata.category(character) in ("Cc", "Cf", "Cs", "Co", "Cn"):
            kept.append(" ")
        else:
            kept.append(character)
    return "".join(kept)


def clean_answer(text) -> str:
    """The AI's answer as one plain paragraph of at most AI_ANSWER_MAX characters. Angle brackets are
    kept as characters: the window shows it as text, never as markup."""
    if not isinstance(text, str):
        return ""
    text = _THINK.sub("", text[:20_000])
    text = re.sub(r"[*_#`]", "", text)
    text = _LEADING_LINE.sub("", text.lstrip(), count=1)
    text = _LEADING_WORD.sub("", text, count=1)
    text = "\n".join(re.sub(r"^\s*-\s+", "", line) for line in text.split("\n"))
    text = _SPACES.sub(" ", _visible(text).replace("\n", " ")).strip()
    if len(text) <= AI_ANSWER_MAX:
        return text
    cut = text[:AI_ANSWER_MAX]
    ends = [match.end() for match in re.finditer(r"[.!?][\"'”’)\]]?(?=\s|$)", cut)]
    if ends and ends[-1] >= AI_ANSWER_MAX * 0.4:
        return cut[:ends[-1]].strip()
    return _word_cut(text, AI_ANSWER_MAX)
