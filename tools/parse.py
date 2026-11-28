"""Parse the GUNGUN JOUTATSU N1 (chặng 1) PDFs into structured study data.

Usage:  python -P tools/parse.py "<folder with the chapter PDFs>" private/data.json
Output stays local (private/ is gitignored) — build.py encrypts it for the site.
"""
import glob
import html
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from pdfkit import build_lines, clean_ja, clean_vi, open_doc, page_spans  # noqa: E402

HEADER_Y = 47
FOOTER_Y = 798

CIRC_EX = "①②③④⑤⑥⑦⑧⑨⑩"
CIRC_TR = "⓵⓶⓷⓸⓹⓺⓻⓼⓽⓾"
CIRC_HEAD = "❶❷❸❹❺❻❼❽❾❿➊➋➌➍➎➏➐➑➒➓➀➁➂➃➄➅➆➇➈➉"


def head_num(c):
    i = CIRC_HEAD.index(c)
    return i % 10 + 1


def page_kind(t):
    if "Bảng tổng hợp Kanji" in t:
        return "K"
    if "Đáp án tham khảo" in t:
        return "A"
    if "NGỮ PHÁP thường gặp" in t:
        return "C"
    if re.search(r"(^|\n)NGỮ PHÁP\n", t):
        return "G"
    if "TỪ VỰNG" in t and "BÀI" in t:
        return "V"
    return "?"


def lesson_of(spans):
    for s in spans:
        if s.y0 < 50:
            m = re.search(r"BÀI\s*(\d)", s.text)
            if m:
                return int(m.group(1))
    return None


def body(spans):
    return [s for s in spans if HEADER_Y < s.y0 < FOOTER_Y]


def join_ja(parts):
    return clean_ja("".join(parts))


# ---------------------------------------------------------------- vocabulary
def parse_vocab_pages(pages, chap, lesson, out):
    """pages: list of PyMuPDF pages (in order) for one lesson's vocab section."""
    cur = None
    for pg in pages:
        sp = [s for s in body(page_spans(pg)) if not re.match(r"^\s*TỪ VỰNG", s.text) and s.color != 0xFFFFFF]
        boxes = sorted([s for s in sp if s.text.strip() == "□" and s.x0 < 62], key=lambda s: s.y0)
        sp = [s for s in sp if s not in boxes]
        cuts = []
        for bx in boxes:
            w = [s for s in sp if "GenJyuu" in s.font and s.size >= 12.5 and 60 < s.x0 < 145 and bx.y0 - 32 <= s.y0 <= bx.y0 + 6]
            cuts.append((min(s.y0 for s in w) if w else bx.y0 - 12) - 4)
        regions = []
        # continuation of previous page's entry
        first = cuts[0] if cuts else 1e9
        regions.append((None, -1, first))
        for i, b in enumerate(boxes):
            regions.append((b, cuts[i], cuts[i + 1] if i + 1 < len(cuts) else 1e9))
        for box, ya, yb in regions:
            rs = [s for s in sp if ya <= s.y0 < yb]
            if box is not None:
                cur = {"c": chap, "l": lesson, "w": "", "r": "", "pos": "", "hv": "", "m": [], "ex": [], "notes": []}
                out.append(cur)
            if cur is None or not rs:
                continue
            fill_vocab(cur, rs, new=box is not None)


def fill_vocab(e, rs, new):
    left = [s for s in rs if s.x0 < 226]
    right = [s for s in rs if s.x0 >= 226]
    if new:
        top = min(s.y0 for s in left) if left else 0
        word = [s for s in left if s.size >= 12.5 and s.x0 < 145 and s.y0 < top + 14 and "❖" not in s.text]
        if word:
            wy1 = max(s.y1 for s in word)
            e["w"] = clean_ja("".join(s.text for s in sorted(word, key=lambda s: s.x0)))
            rd = [s for s in left if 7.5 <= s.size < 10 and s.x0 < 145 and wy1 - 3 < s.y0 < wy1 + 14 and s not in word]
            e["r"] = clean_ja("".join(s.text for s in sorted(rd, key=lambda s: s.x0)))
            used = set(map(id, word + rd))
        else:
            used = set()
        wx1 = max((s.x1 for s in word), default=120)
        pos = [s for s in left if max(125, wx1 - 2) <= s.x0 < 226 and s.size < 10.5 and s.y0 < top + 22
               and id(s) not in used and s.color == 0x231F20 and "❖" not in s.text]
        if pos:
            ln = build_lines(pos)
            ps = clean_vi(" ".join(l.text for l in ln)).replace(" )", ")")
            ps = re.sub(r"\(\s+", "(", ps)
            ps = re.sub(r"(?<=[NA])\s*(する|な)", r" \1", ps)
            if ps.count("(") > ps.count(")"):
                ps += ")"
            e["pos"] = ps
            used |= set(map(id, pos))
        hv = [s for s in left if s.x0 >= 168 and s.color == 0x58595B and s.y0 < top + 40 and id(s) not in used]
        if hv:
            e["hv"] = clean_vi(" ".join(s.text for s in sorted(hv, key=lambda s: (s.y0, s.x0))))
            used |= set(map(id, hv))
        left = [s for s in left if id(s) not in used]
    # meanings
    for ln in build_lines(left):
        t = ln.text.strip()
        if not t:
            continue
        if t.startswith("❖") or t.startswith("◦"):
            e["m"].append({"t": clean_vi(t.lstrip("❖◦ ")), "n": ""})
        elif ln.main.size < 11 or ln.main.italic:
            if e["m"]:
                m = e["m"][-1]
                m["n"] = clean_vi((m["n"] + " " + t))
            else:
                e["notes"].append(html.escape(clean_vi(t)))
        else:
            if e["m"]:
                e["m"][-1]["t"] = clean_vi(e["m"][-1]["t"] + " " + t)
            else:
                e["m"].append({"t": clean_vi(t), "n": ""})
    # examples
    in_note = False
    for ln in build_lines(right):
        ja_spans = [s for s in ln.spans if not s.italic]
        vi_spans = [s for s in ln.spans if s.italic]
        txt = ln.text.strip()
        if txt.startswith("*") or txt.startswith("＊"):
            e["notes"].append(html.escape(clean_vi(txt)))
            in_note = True
            continue
        if in_note and not txt.startswith("・") and not txt.startswith("•") and e["notes"]:
            e["notes"][-1] = clean_vi(e["notes"][-1] + " " + html.escape(txt))
            continue
        in_note = False
        if ja_spans and "".join(s.text for s in ja_spans).strip():
            sub = type(ln)(ja_spans)
            sub.ruby = [r for r in ln.ruby] if len(ja_spans) == len(ln.spans) else recompute_ruby(ln, ja_spans)
            h = sub.html()
            plain = sub.text.strip()
            if plain.startswith("・") or plain.startswith("•") or not e["ex"]:
                h = re.sub(r"^\s*(<b>)?\s*[・•]\s*(</b>)?", "", h)
                e["ex"].append({"ja": h, "vi": ""})
            else:
                e["ex"][-1]["ja"] += h
            e["ex"][-1]["ja"] = clean_ja(e["ex"][-1]["ja"])
        if vi_spans:
            v = clean_vi(" ".join(s.text for s in vi_spans))
            if not e["ex"]:
                e["notes"].append(html.escape(v))
            else:
                e["ex"][-1]["vi"] = clean_vi(e["ex"][-1]["vi"] + " " + v)


def recompute_ruby(ln, subset):
    """Map ruby ranges from full line to a prefix subset of spans (ja spans precede vi spans)."""
    chs = ln.chars()
    keep = [i for i, c in enumerate(chs) if c[3] in subset]
    remap = {old: new for new, old in enumerate(keep)}
    out = []
    for a, b, r in ln.ruby:
        if a in remap and (b - 1) in remap:
            out.append((remap[a], remap[b - 1] + 1, r))
    return out


# ---------------------------------------------------------------- kanji
def parse_kanji_page(pg, out, gid_start):
    sp = [s for s in page_spans(pg) if 44 < s.y0 < FOOTER_Y and "Bảng tổng hợp" not in s.text]
    title = " ".join(s.text for s in sp if "Bảng tổng hợp" in s.text)
    m = re.search(r"Kanji\s*(\d+)\.(\d+)", title)
    if not m:
        # title sits above HEADER_Y
        for s in page_spans(pg):
            mm = re.search(r"Kanji\s*(\d+)\.(\d+)", s.text)
            if mm:
                m = mm
                break
    chap, lesson = int(m.group(1)), int(m.group(2))
    seps = []
    for dr in pg.get_drawings():
        r = dr["rect"]
        col = dr.get("color") or (1, 1, 1)
        if r.width > 300 and r.height < 3 and not dr.get("dashes", "").startswith("[ 0") and len(dr["items"]) == 1 and sum(col) < 1.0:
            seps.append(r.y0)
    seps.sort()
    rows = []
    for ln in build_lines(sp):
        pass
    kan = sorted([s for s in sp if s.size >= 14 and s.x0 < 100], key=lambda s: s.y0)
    for i, k in enumerate(kan):
        y_next = kan[i + 1].y0 if i + 1 < len(kan) else 1e9
        cell = [s for s in sp if k.y0 - 4 <= s.y0 < y_next - 4 and s is not k]
        hv = " ".join(s.text.strip() for s in sorted(cell, key=lambda s: s.y0) if 95 <= s.x0 < 168 and s.color == 0x58595B)
        mean_l = [s for s in cell if s.x0 >= 168]
        lines = build_lines(mean_l)
        mean = clean_vi(" ".join(l.text for l in lines)).lstrip("❖◦ ")
        group_idx = sum(1 for y in seps if y < k.y0)
        rows.append({"k": k.text.strip(), "hv": clean_vi(hv), "m": mean, "c": chap, "l": lesson, "g": f"{chap}.{lesson}.{group_idx}"})
    out.extend(rows)


# ---------------------------------------------------------------- grammar
def parse_grammar_page(pg, chap, lesson, items):
    sp = body(page_spans(pg))
    title_sp = [s for s in sp if s.y0 < 115 and ((s.size >= 18 and s.color != 0xFFFFFF) or (s.size >= 13 and s.color == 0x064140))]
    num_sp = [s for s in sp if s.size >= 15 and s.y0 < 115 and s.color == 0xFFFFFF]
    lines_all = build_lines(sp)
    if title_sp:
        ty1 = max(s.y1 for s in title_sp)
        tl = build_lines([s for s in sp if s.y0 < ty1 + 2 and s.y1 > min(x.y0 for x in title_sp) - 12 and s.x0 > 80 and s.color != 0xFFFFFF and (s in title_sp or s.size <= 7.2)])
        title_html = clean_ja(" ".join(l.html(keep_bold=False) for l in tl))
        title_plain = clean_ja(" ".join(l.text for l in tl))
        g = {"c": chap, "l": lesson, "n": len([x for x in items if x["c"] == chap and x["l"] == lesson]) + 1,
             "title": title_html, "tp": title_plain, "meaning": "", "struct": {"cols": [], "extra": []},
             "notes": [], "ex": [], "tr": []}
        if num_sp:
            ch = num_sp[0].text.strip()[:1]
            if ch in CIRC_HEAD:
                g["n"] = head_num(ch)
        prev = items[-1] if items else None
        if prev and prev["c"] == chap and prev["l"] == lesson and prev["tp"] == title_plain and prev["n"] == g["n"]:
            g = prev  # same grammar point continued on a second page
            cont = True
        else:
            items.append(g)
            cont = False
        rest = [s for s in sp if s.y0 >= ty1 - 1 and s not in title_sp and not (s.size <= 7.2 and s.y1 <= ty1 + 2 and s.y0 < ty1)]
    else:
        if not items:
            return
        g = items[-1]
        rest = sp
        ty1 = HEADER_Y
        cont = True
    # find where the "body" (notes/examples) starts
    body_lines = build_lines(rest)
    first_body = None
    for ln in body_lines:
        t = ln.text.strip()
        if t[:1] in "❖◦" + CIRC_EX + CIRC_TR or t.startswith("Dịch những câu") or (t[:1] in CIRC_HEAD and ln.y0 > ty1 + 40):
            first_body = ln.y0
            break
    if first_body is None:
        first_body = 1e9
    top = [s for s in rest if s.y0 < first_body - 2]
    bot = [s for s in rest if s.y0 >= first_body - 2]
    if title_sp and not cont:
        star = [s for s in top if "mini-conven" in s.font or s.text.strip() == "☆"]
        if star:
            sy = min(s.y0 for s in star) - 8
            mean = [s for s in top if "Proxima" in s.font and s.x0 < 300 and s.y0 >= sy]
        else:
            mean = []
        g["meaning"] = clean_vi(" ".join(l.text for l in build_lines(mean)))
        st = [s for s in top if s not in mean and s not in star]
        g["struct"] = parse_struct(pg, st)
    # body
    mode = None
    tr_on = False
    for ln in build_lines(bot):
        t = ln.text.strip()
        if not t or set(t) <= set(". "):
            continue
        h = ln.html()
        if t.startswith("Dịch những câu"):
            mode = "tr"
            tr_on = True
            continue
        viet = any("Proxima" in x.font and len(x.text.strip()) > 2 for x in ln.spans)
        c0 = t[:1]
        if c0 in CIRC_HEAD:
            mode = "sub"
            g.setdefault("subs", []).append(clean_vi(h))
            g["notes"].append("<b class=sub>" + clean_vi(h) + "</b>")
        elif c0 in "❖◦":
            mode = "notes"
            g["notes"].append(clean_vi(re.sub(r"^\s*[❖◦]\s*", "", h)))
        elif c0 in "•・" and mode == "notes":
            g["notes"].append(clean_vi(re.sub(r"^\s*[•・]\s*", "", h)))
        elif c0 in "*＊" and ln.main.size < 13.5 and "Proxima" in ln.main.font:
            mode = "xnote"
            g["notes"].append(clean_vi(h.lstrip("*＊ ")))
        elif (c0 in CIRC_EX and viet) or (c0 in CIRC_TR and not tr_on):
            mode = "notes"
            g["notes"].append(clean_vi(h))
        elif c0 in CIRC_EX:
            mode = "ex"
            g["ex"].append(clean_ja(re.sub(r"^\s*[①-⑩]\s*", "", h)))
        elif c0 in CIRC_TR:
            mode = "tr"
            g["tr"].append({"vi": clean_vi(re.sub(r"^\s*[⓵-⓾]\s*", "", ln.text)), "ja": ""})
        else:
            if mode == "notes" and g["notes"]:
                g["notes"][-1] = clean_vi(g["notes"][-1] + " " + h)
            elif mode == "xnote" and g["notes"]:
                g["notes"][-1] = clean_vi(g["notes"][-1] + " " + h)
            elif mode == "ex" and g["ex"]:
                sep = "<br>" if re.match(r"^[A-ZＡ-Ｚ][：:]", t) else ""
                g["ex"][-1] = clean_ja(g["ex"][-1] + sep + h)
            elif mode == "tr" and g["tr"]:
                g["tr"][-1]["vi"] = clean_vi(g["tr"][-1]["vi"] + " " + ln.text)
            elif "Proxima" in ln.main.font:
                g["notes"].append(clean_vi(h))
                mode = "notes"
            else:
                g["struct"]["extra"].append(clean_ja(h))


def parse_struct(pg, st):
    if not st:
        return {"cols": [], "extra": []}
    x0 = min(s.x0 for s in st) - 4
    x1 = max(s.x1 for s in st) + 4
    y0 = min(s.y0 for s in st) - 4
    y1 = max(s.y1 for s in st) + 4
    vs = []
    for dr in pg.get_drawings():
        r = dr["rect"]
        if r.width < 3 and r.height > 12 and x0 < r.x0 < x1 and r.y1 > y0 and r.y0 < y1:
            vs.append(r)
    lines = build_lines(st)
    if not vs:
        return {"cols": [], "extra": [clean_ja(l.html()) for l in lines]}
    vs.sort(key=lambda r: r.x0)
    # merge near-duplicate separators
    xs = []
    for r in vs:
        if not xs or r.x0 - xs[-1][0] > 4:
            xs.append([r.x0, r.y0, r.y1])
        else:
            xs[-1][1] = min(xs[-1][1], r.y0)
            xs[-1][2] = max(xs[-1][2], r.y1)
    sy0 = min(x[1] for x in xs) - 6
    sy1 = max(x[2] for x in xs) + 6
    cuts = [x[0] for x in xs]
    ncol = len(cuts) + 1
    cols = [[] for _ in range(ncol)]
    extra = []
    for ln in lines:
        cy = (ln.y0 + ln.y1) / 2
        if not (sy0 <= cy <= sy1):
            extra.append(clean_ja(ln.html()))
            continue
        # split line spans across columns
        buckets = {}
        for s in ln.spans:
            cx = (s.x0 + s.x1) / 2
            ci = sum(1 for c in cuts if c < cx)
            buckets.setdefault(ci, []).append(s)
        for ci, ss in buckets.items():
            sub = type(ln)(ss)
            chs_all = ln.chars()
            keep = [i for i, c in enumerate(chs_all) if c[3] in ss]
            remap = {old: new for new, old in enumerate(keep)}
            sub.ruby = [(remap[a], remap[b - 1] + 1, r) for a, b, r in ln.ruby if a in remap and (b - 1) in remap]
            cols[ci].append((ln.y0, clean_ja(sub.html())))
    cols = [[h for _, h in sorted(c)] for c in cols if c]
    return {"cols": [tidy_items(c) for c in cols], "extra": tidy_items(extra)}


def tidy_items(items):
    """Drop leftover furigana, glue a lone '＋' onto the next item, re-join wrapped sentences."""
    out = []
    pending = ""
    for h in items:
        p = re.sub(r"<rt>.*?</rt>|<[^>]+>", "", h).strip()
        if re.fullmatch(r"[\u3040-\u309f]{1,4}", p) and out and "<rt>" + p in "".join(out + items):
            continue  # furigana already shown as ruby elsewhere in the box
        if p in ("＋", "+"):
            pending += h
            continue
        if out and re.match(r"^[a-zàáảãạăâđèéẻẽẹêìíỉĩịòóỏõọôơùúủũụưỳýỷỹỵ]", p):
            out[-1] = out[-1] + " " + h
            continue
        out.append(pending + h)
        pending = ""
    if pending:
        out.append(pending)
    return out


def parse_answers(pg, chap, lesson, items):
    sp = body(page_spans(pg))
    lesson_items = [g for g in items if g["c"] == chap and g["l"] == lesson]
    cur = None
    k = -1
    for ln in build_lines(sp):
        t = ln.text.strip()
        if not t or "Đáp án tham khảo" in t or "NGỮ PHÁP" in t or re.match(r"^\d+\s*\|", t):
            continue
        c0 = t[:1]
        if c0 in CIRC_HEAD:
            n = head_num(c0)
            cur = next((g for g in lesson_items if g["n"] == n), None)
            if cur is None and n - 1 < len(lesson_items):
                cur = lesson_items[n - 1]
            k = -1
            continue
        if cur is None:
            continue
        h = ln.html(keep_bold=False)
        parts = re.split(r"([⓵-⓾])", h)
        if parts[0].strip() and k >= 0:
            cur["tr"][k]["ja"] = clean_ja(cur["tr"][k]["ja"] + parts[0])
        for j in range(1, len(parts), 2):
            k = CIRC_TR.index(parts[j])
            while len(cur["tr"]) <= k:
                cur["tr"].append({"vi": "", "ja": ""})
            cur["tr"][k]["ja"] = clean_ja(parts[j + 1])


POS_RE = re.compile(r"^\((N|V|A|PT|LT|Tiền)[^)]*\)$")
JA_ONLY = re.compile(r"^[　-ヿ一-鿿＀-￯々〆／/・ー]+$")
KANA_ONLY = re.compile(r"^[぀-ヿー・ ]+$")


TYPOS = {"剥げす": "剥げる"}  # misprints in the textbook itself


def fix_vocab(v):
    # stray decorative "・" picked up on one chapter-3 page
    v["w"] = TYPOS.get(v["w"].strip("・ "), v["w"].strip("・ "))
    for mm in v["m"]:
        mm["t"] = clean_vi(re.sub(r"\s*・\s*(?=\s|$)|(?<=\s)・\s*", " ", mm["t"]).strip("・ "))
    v["m"] = [mm for mm in v["m"] if mm["t"]]
    m = v["m"]
    if not v["pos"] and m and POS_RE.match(m[0]["t"]):
        v["pos"] = m.pop(0)["t"]
    if m and JA_ONLY.match(m[0]["t"]) and (not m[0]["n"] or KANA_ONLY.match(m[0]["n"])):
        first = m.pop(0)
        v["w"] = clean_ja(v["w"] + first["t"])
        if first["n"]:
            v["r"] = first["n"] if not v["r"] or len(first["n"]) > len(v["r"]) else v["r"] + first["n"]
    if not v["w"] and v["notes"]:
        pass
    if v["pos"] == "する":
        v["pos"] = "(N/N する)"


# ---------------------------------------------------------------- driver
def main(src, dst):
    vocab, kanji, grammar = [], [], []
    files = []
    for p in glob.glob(os.path.join(src, "*.pdf")):
        m = re.match(r"(\d+)\.", os.path.basename(p))
        if m and 1 <= int(m.group(1)) <= 9:
            files.append((int(m.group(1)), p))
    for chap, p in sorted(files):
        d = open_doc(p)
        kinds = [page_kind(pg.get_text("text")) for pg in d]
        lesson = 0
        vpages = []
        prev = None
        for i, pg in enumerate(d):
            k = kinds[i]
            if k == "V":
                if prev != "V":
                    vpages = []
                    lesson += 1
                    hdr = lesson_of(page_spans(pg))
                    if hdr and hdr != lesson:
                        print(f"  note: ch{chap} p{i+1} header says BÀI {hdr}, sequence says {lesson}")
                vpages.append(pg)
                if i + 1 >= len(d) or kinds[i + 1] != "V":
                    parse_vocab_pages(vpages, chap, lesson, vocab)
            elif k == "K":
                parse_kanji_page(pg, kanji, 0)
            elif k == "G":
                parse_grammar_page(pg, chap, lesson, grammar)
            elif k == "A":
                parse_answers(pg, chap, lesson, grammar)
            prev = k
        print(f"chapter {chap}: vocab={sum(1 for v in vocab if v['c']==chap)} kanji={sum(1 for v in kanji if v['c']==chap)} grammar={sum(1 for v in grammar if v['c']==chap)}")
    for v in vocab:
        fix_vocab(v)
    for i, v in enumerate(vocab):
        v["id"] = f"v{v['c']}.{v['l']}.{i}"
    for i, k in enumerate(kanji):
        k["id"] = f"k{k['c']}.{k['l']}.{i}"
    for g in grammar:
        g["id"] = f"g{g['c']}.{g['l']}.{g['n']}"
        # a note that is only a Japanese sentence is the tail of the previous note's example
        merged = []
        for n in g["notes"]:
            p = re.sub(r"<rt>.*?</rt>|<[^>]+>", "", n)
            if merged and p and not re.search(r"[A-Za-zÀ-ỹ]", p):
                merged[-1] = merged[-1] + " " + n
            else:
                merged.append(n)
        g["notes"] = merged
        st = g["struct"]
        lead = []
        for col in st["cols"] + [st["extra"]]:
            for item in list(col):
                if re.sub(r"<[^>]+>", "", item).strip()[:1] in CIRC_HEAD:
                    col.remove(item)
                    lead.append(item)
        st["cols"] = [c for c in st["cols"] if c]
        if lead:
            g["subs"] = lead + g.get("subs", [])
            g["notes"] = ["<b class=sub>" + x + "</b>" for x in lead] + g["notes"]
        if not g["meaning"]:
            ms = []
            for n in g["notes"]:
                plain = re.sub(r"<[^>]+>", "", n)
                mm = re.search(r"Ý nghĩa\s*:\s*(.+)", plain)
                if mm:
                    ms.append(mm.group(1).strip())
            for sb in g.get("subs", []):
                plain = re.sub(r"<[^>]+>", "", sb)
                mm = re.search(r"[(（](.+)[)）]", plain)
                if mm:
                    ms.append(mm.group(1).strip())
                else:
                    ms.append(plain.strip().lstrip(CIRC_HEAD).strip())
            g["meaning"] = " ; ".join(ms)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    json.dump({"vocab": vocab, "kanji": kanji, "grammar": grammar}, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("total", len(vocab), len(kanji), len(grammar))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
