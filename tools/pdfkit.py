"""Low-level helpers: turn PyMuPDF spans into lines with <ruby> furigana and <b> emphasis."""
import html
import re

import pymupdf

FURI_MAX = 7.2  # furigana are set at <= ~6pt; subscripts (Aな, N1) are ~8pt

KANA_RE = re.compile(r"^[぀-ヿー・\s]+$")


def is_kanjiish(c):
    o = ord(c)
    return (0x4E00 <= o <= 0x9FFF) or (0x3400 <= o <= 0x4DBF) or c in "々〆ヶ〇" or (0xF900 <= o <= 0xFAFF)


def is_kana(c):
    return 0x3040 <= ord(c) <= 0x30FF


class Span:
    __slots__ = ("text", "x0", "y0", "x1", "y1", "size", "color", "font", "bold", "italic", "chars", "struck")

    def __init__(self, s):
        self.x0, self.y0, self.x1, self.y1 = s["bbox"]
        self.size = s["size"]
        self.color = s["color"]
        self.font = s["font"]
        self.bold = bool(s["flags"] & 16) or "Bold" in self.font or "Heavy" in self.font
        self.italic = bool(s["flags"] & 2) or "It" in self.font
        self.chars = [(c["c"], c["bbox"][0], c["bbox"][2]) for c in s.get("chars", [])]
        self.text = "".join(c[0] for c in self.chars) if self.chars else s.get("text", "")
        self.struck = set()  # x0 of characters crossed out in the PDF (e.g. Vない → drop ない)

    @property
    def cy(self):
        return (self.y0 + self.y1) / 2

    def __repr__(self):
        return f"<{self.x0:.0f},{self.y0:.0f} {self.size:.1f} {self.text!r}>"


def strike_segments(page):
    """Short thin dark horizontal strokes — the book crosses out endings to drop (V<s>ない</s>＋ぬ)."""
    segs = []
    for dr in page.get_drawings():
        r = dr["rect"]
        col = dr.get("color") or (1, 1, 1)
        if dr.get("type") == "s" and len(dr["items"]) == 1 and dr["items"][0][0] == "l" \
                and r.height < 1 and 3 < r.width < 80 and sum(col) < 1.2:
            segs.append((r.x0, r.x1, r.y0))
    return segs


def page_spans(page):
    out = []
    segs = strike_segments(page)
    for b in page.get_text("rawdict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                sp = Span(s)
                if sp.text.strip():
                    out.append(sp)
                    if segs:
                        y0, y1 = sp.y0, sp.y1
                        h = y1 - y0
                        for c, a, bx in sp.chars:
                            if c.isspace():
                                continue
                            mid = (a + bx) / 2
                            if any(x0 - 0.5 <= mid <= x1 + 0.5 and y0 + 0.3 * h <= sy <= y0 + 0.78 * h for x0, x1, sy in segs):
                                sp.struck.add(a)
    return out


class Line:
    def __init__(self, spans):
        self.spans = sorted(spans, key=lambda s: s.x0)
        self.anchor = (spans[0].y0, spans[0].y1) if spans else (0, 0)
        self.ruby = []  # (start_char_idx, end_char_idx_exclusive, reading)

    @property
    def x0(self):
        return min(s.x0 for s in self.spans)

    @property
    def x1(self):
        return max(s.x1 for s in self.spans)

    @property
    def y0(self):
        return min(s.y0 for s in self.spans)

    @property
    def y1(self):
        return max(s.y1 for s in self.spans)

    @property
    def main(self):
        """The dominant (largest) span — used for style classification."""
        return max(self.spans, key=lambda s: (s.size, len(s.text)))

    def chars(self):
        out = []
        for s in self.spans:
            if s.chars:
                for c, a, b in s.chars:
                    out.append((c, a, b, s))
            else:
                n = max(len(s.text), 1)
                w = (s.x1 - s.x0) / n
                for i, c in enumerate(s.text):
                    out.append((c, s.x0 + i * w, s.x0 + (i + 1) * w, s))
        return out

    @property
    def text(self):
        return "".join(c[0] for c in self.chars())

    def html(self, keep_bold=True, keep_ruby=True):
        chs = self.chars()
        ruby_at = {}
        if keep_ruby:
            for a, b, r in self.ruby:
                ruby_at[a] = (b, r)
        out = []
        i = 0
        bold = False
        while i < len(chs):
            c, a, _, s = chs[i]
            want_bold = keep_bold and s.bold
            if want_bold != bold:
                out.append("<b>" if want_bold else "</b>")
                bold = want_bold
            if i in ruby_at:
                b, r = ruby_at[i]
                base = "".join(x[0] for x in chs[i:b])
                out.append(f"<ruby>{html.escape(base)}<rt>{html.escape(r)}</rt></ruby>")
                i = b
                continue
            out.append(f"<s>{html.escape(c)}</s>" if a in s.struck else html.escape(c))
            i += 1
        if bold:
            out.append("</b>")
        return "".join(out).replace("</s><s>", "")


def _group(spans):
    spans = sorted(spans, key=lambda s: (s.y0, s.x0))
    lines = []
    for s in spans:
        for ln in lines:
            a0, a1 = ln.anchor
            ov = min(a1, s.y1) - max(a0, s.y0)
            h = min(a1 - a0, s.y1 - s.y0)
            if h > 0 and ov / h > 0.35:
                ln.spans.append(s)
                break
        else:
            lines.append(Line([s]))
    for ln in lines:
        ln.spans.sort(key=lambda s: s.x0)
    return lines


def _under(s, f):
    """Is span s the base text sitting directly beneath furigana span f?"""
    return s.y0 > f.y0 and -7 < s.y0 - f.y1 < 4 and s.x0 - 2 < f.x1 and s.x1 + 2 > f.x0 and s.size > f.size * 1.3


def _target(lines, f):
    # match on spans, not whole lines: in structure boxes, columns are vertically centred, so
    # one "line" can mix rows whose tops differ by half a line.
    for ln in lines:
        if any(_under(s, f) for s in ln.spans):
            return ln
    return None


def _ruby_idx(ln, f):
    chs = ln.chars()
    idx = [i for i, (c, a, b, s) in enumerate(chs)
           if _under(s, f) and is_kanjiish(c) and f.x0 - 1.5 <= (a + b) / 2 <= f.x1 + 1.5]
    if not idx and f.size <= FURI_MAX:
        idx = [i for i, (c, a, b, s) in enumerate(chs)
               if _under(s, f) and not is_kana(c) and not c.isspace() and min(b, f.x1) - max(a, f.x0) > 1]
    return idx


def _merge_subscripts(lines):
    """Attach a lone tiny line (subscript な/い of Aな, Aい) to the line it sits beside."""
    out = []
    lone = [ln for ln in lines if len(ln.spans) == 1 and ln.spans[0].size < 9.5 and len(ln.spans[0].text.strip()) <= 2]
    for ln in lines:
        if ln in lone:
            s = ln.spans[0]
            host = None
            best = 99
            for o in lines:
                if o is ln or o in lone or min(o.y1, s.y1) - max(o.y0, s.y0) <= 1:
                    continue
                # the subscript belongs to the character that ends just left of it (Aな, N1)
                for c, a, b, _ in o.chars():
                    gap = abs(b - s.x0)
                    if gap < 4 and gap < best:
                        best, host = gap, o
            if host is not None:
                host.spans.append(s)
                host.spans.sort(key=lambda x: x.x0)
                host.ruby = []
                continue
        out.append(ln)
    return out


def build_lines(spans):
    """Group spans into visual lines and attach furigana as ruby."""
    small = [s for s in spans if s.size <= 9 and KANA_RE.match(s.text)]
    base = [s for s in spans if s not in small]
    lines = _group(base)
    furi, extra = [], []
    for f in small:
        t = _target(lines, f)
        (furi if t is not None and _ruby_idx(t, f) else extra).append(f)
    if extra:
        lines = _group(base + extra)
    lines = _merge_subscripts(lines)
    for f in furi:
        t = _target(lines, f)
        if t is None:
            continue
        idx = _ruby_idx(t, f)
        if not idx:
            continue
        a, b = min(idx), max(idx) + 1
        for k, (ra, rb, rr) in enumerate(t.ruby):
            if ra == a and rb == b:
                t.ruby[k] = (ra, rb, rr + f.text.strip())
                break
        else:
            if not any(ra < b and a < rb for ra, rb, _ in t.ruby):
                t.ruby.append((a, b, f.text.strip()))
    lines.sort(key=lambda l: (round(l.y0, 0), l.x0))
    return lines


CJK_RE = r"[　-ヿ一-鿿＀-￯々〆]"


def clean_ja(s):
    s = s.replace("　", " ")
    s = re.sub(r"\(\s+", "(", s)
    s = re.sub(r"\s+\)", ")", s)
    s = re.sub(rf"(?<=[0-9A-Za-z])\s(?={CJK_RE})", "", s)
    s = re.sub(rf"(?<={CJK_RE})\s(?=[0-9])", "", s)
    s = re.sub(rf"(?<={CJK_RE})\s+(?={CJK_RE})", "", s)
    s = re.sub(rf"(?<={CJK_RE})\s+(?=<)", "", s)
    s = re.sub(rf"(?<=>)\s+(?={CJK_RE})", "", s)
    s = re.sub(r"(?<=[A-Za-zＡ-Ｚ0-9]) +(?=<s>)", "", s)  # "V <s>ない</s>" -> "V<s>ない</s>"
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip()


def clean_vi(s):
    s = s.replace("　", " ")
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip()


def open_doc(path):
    return pymupdf.open(path)
