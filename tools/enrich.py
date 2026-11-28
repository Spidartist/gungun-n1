"""Annotate vocabulary with verb group / transitivity and adverb particle usage.

Sources: JMdict (EDRDG, CC BY-SA 4.0) for POS tags, the textbook's own example sentences
(what follows the bolded adverb), form-based rules, and manual overrides.

Usage:
  python -P tools/enrich.py           (reads private/data.json, private/jmdict_hits.json,
                                       tools/adverb_overrides.json; writes private/enrich.json)
private/jmdict_hits.json is produced by tools/jmdict_hits.py from JMdict_e.gz.
"""
import json
import os
import re
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GODAN = re.compile(r"^v5")
TAG_GROUP = [("vk", "3"), ("vs-i", "3"), ("vs-s", "3"), ("vs-c", "3"), ("vz", "3"), ("v1", "2"), ("v1-s", "2")]


def forms_of(w):
    w = re.sub(r"[（(][^）)]*[）)]", "", w).strip("・ 　")
    return [x.strip("・ 　").replace("〜", "").replace("～", "") for x in re.split(r"[／/・]", w) if x.strip("・ 　")]


def kata2hira(s):
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def load():
    data = json.load(open(os.path.join(ROOT, "private", "data.json"), encoding="utf-8"))
    hits = json.load(open(os.path.join(ROOT, "private", "jmdict_hits.json"), encoding="utf-8"))
    by_k, by_r = {}, {}
    for h in hits:
        for k in h["k"]:
            by_k.setdefault(k, []).append(h)
        for r in h["r"]:
            by_r.setdefault(r, []).append(h)
    return data, by_k, by_r


def candidates(form, reading, by_k, by_r):
    """JMdict entries matching a textbook headword (+ reading when it has kanji)."""
    has_kanji = any("一" <= c <= "鿿" or c == "々" for c in form)
    if has_kanji:
        cs = [h for h in by_k.get(form, []) if not reading or reading in h["r"]]
        return cs or by_k.get(form, [])
    return by_r.get(form, []) + by_r.get(kata2hira(form), [])


def verb_info(entries, want_suru):
    groups, trans = Counter(), set()
    for h in entries:
        for s in h["s"]:
            pos = s["pos"]
            is_verb = any(p.startswith("v") and p not in ("vt", "vi") for p in pos)
            if want_suru and "vs" not in pos and not any(p.startswith("vs") for p in pos):
                continue
            if not is_verb:
                continue
            for p in pos:
                if GODAN.match(p):
                    groups["1"] += 1
                for tag, g in TAG_GROUP:
                    if p == tag:
                        groups[g] += 1
                if p == "vs":
                    groups["3"] += 1
            if "vt" in pos:
                trans.add("tha")
            if "vi" in pos:
                trans.add("tự")
    g = groups.most_common(1)[0][0] if groups else None
    t = "tự/tha" if trans == {"tự", "tha"} else (trans.pop() if trans else None)
    return g, t


def guess_group(reading):
    """Fallback when JMdict has no match (compound expressions)."""
    if reading.endswith("する"):
        return "3"
    if reading.endswith("くる") and len(reading) <= 2:
        return "3"
    if reading.endswith("る") and len(reading) >= 2 and reading[-2] in "いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ":
        return None  # ambiguous: needs a dictionary
    return "1"


# ---------------------------------------------------------------- adverbs
ADV_RULES = {
    "R1": "Hán tự + 然 (平然, 呆然, 整然…): làm phó từ phải thêm <b>と</b> (平然と答える); bổ nghĩa danh từ dùng <b>たる / とした</b> (歴然たる差, 平然とした態度).",
    "R2": "Chữ Hán lặp 々 (淡々, 刻々, 沸々…): thường thêm <b>と</b>; ngoại lệ 徐々<b>に</b>. Một số từ 々 chỉ mức độ/thời gian dùng trực tiếp (薄々, 散々, 代わる代わる).",
    "R3": "Từ láy ABAB (じわじわ, そわそわ, ざらざら…): dùng trực tiếp hoặc thêm <b>と</b> (thường lược được); thêm <b>する</b> để thành động từ (そわそわする); chỉ trạng thái kết quả thì dùng <b>に / の / だ</b> (すべすべの肌).",
    "R4": "Dạng AっBり / Aんり (ずっしり, ひっそり, うんざり…): <b>と</b> tùy chọn; phần lớn đi được với <b>する</b> (うんざりする).",
    "R5": "Dạng Aり / Aっと (ぼそり, けろり, ちらっと…): dạng 〜り thường thêm <b>と</b> (ぼそりと); dạng 〜っと / 〜りと đã gồm sẵn と.",
    "R6": "Phó từ thông thường (概ね, 専ら, 頗る, 到底…): đứng trực tiếp trước từ được bổ nghĩa, không cần trợ từ.",
    "R7": "Tính từ đuôi な dùng làm phó từ (僅か, 遥か, 存分…): thêm <b>に</b> (遥かに良い); bổ nghĩa danh từ dùng <b>な</b>.",
    "R8": "Từ đã gồm sẵn trợ từ/đuôi (徐々に, 敢えて, 往々にして…): dùng nguyên dạng.",
}
MIMETIC_ABAB = re.compile(r"^([぀-ゟ]{2})\1$")
SOKUON_RI = re.compile(r"^[぀-ゟ]っ[぀-ゟ]り$|^[぀-ゟ]ん[぀-ゟ]り$")


def adverb_info(v, entries, ov):
    w = forms_of(v["w"])[0]
    # evidence from the book: what follows the bolded word in its own examples
    ev = Counter()
    for e in v["ex"]:
        for m in re.finditer(r"<b>(.*?)</b>(.)?", e["ja"]):
            base = re.sub(r"<rt>.*?</rt>|<[^>]+>", "", m.group(1))
            nxt = m.group(2) or ""
            if base.endswith(("と", "に")) and base != w:
                ev[base[-1]] += 1
            elif nxt in ("と", "に"):
                ev[nxt] += 1
            elif base.endswith("して") or nxt == "し":
                ev["する"] += 1
            else:
                ev["-"] += 1
    tags = set()
    for h in entries:
        for s in h["s"]:
            tags |= set(s["pos"])
    suru = "vs" in tags or ev["する"] > 0
    if w in ov:
        o = dict(ov[w])
        o.setdefault("suru", suru)
        return o
    kana = w.replace("（と）", "")
    if re.search(r"(に|にして|と|て)$", w) and len(w) >= 3 or w in ("敢えて", "強いて", "至って", "まして", "かつて", "かねて"):
        return {"use": "nguyên dạng", "rule": "R8", "suru": "vs" in tags}
    if re.fullmatch(r"[一-鿿]然", w):
        return {"use": "＋と", "rule": "R1", "suru": False}
    if re.fullmatch(r"[一-鿿]々", w):
        return {"use": "＋と" if ev["と"] or "adv-to" in tags else "trực tiếp", "rule": "R2", "suru": False}
    if MIMETIC_ABAB.match(kana):
        return {"use": "(＋と)", "rule": "R3", "suru": suru}
    if SOKUON_RI.match(kana):
        return {"use": "(＋と)", "rule": "R4", "suru": suru}
    if re.fullmatch(r"[぀-ゟ]+(り|っと|りと)", kana) and len(kana) <= 4:
        return {"use": "＋と" if kana.endswith("り") else "nguyên dạng", "rule": "R5", "suru": suru}
    if "adj-na" in tags and ev["に"]:
        return {"use": "＋に", "rule": "R7", "suru": False}
    return {"use": "trực tiếp", "rule": "R6", "suru": suru}


def main():
    data, by_k, by_r = load()
    ov = json.load(open(os.path.join(ROOT, "tools", "adverb_overrides.json"), encoding="utf-8"))
    vov = json.load(open(os.path.join(ROOT, "tools", "verb_overrides.json"), encoding="utf-8"))
    out = {}
    miss_v, amb = [], []
    for v in data["vocab"]:
        pos = v["pos"]
        fs = forms_of(v["w"])
        ents = []
        for f in fs:
            ents += candidates(f, v["r"], by_k, by_r)
        info = {}
        is_verb = "(V" in pos or "/V" in pos
        is_suru = "する" in pos
        if is_verb:
            g, t = verb_info(ents, False)
            if not g:
                g = guess_group(v["r"])
            info["vg"] = g
            info["vt"] = t
            if not g or not t:
                miss_v.append(f"{v['id']} {v['w']} {v['r']} g={g} t={t}")
        elif is_suru:
            _, t = verb_info(ents, True)
            info["vg"] = "3"
            info["vt"] = t
        if "vg" in info:
            o = vov.get(f"{fs[0]}|{v['r']}") or vov.get(f"{fs[0]}|*")
            if o:
                info.update(o)
                miss_v = [m for m in miss_v if not m.startswith(v["id"] + " ")]
            info = {k: x for k, x in info.items() if x is not None}
        if "PT" in pos:
            info["adv"] = adverb_info(v, ents, ov)
        if info:
            out[v["id"]] = info
    json.dump({"vocab": out, "adv_rules": ADV_RULES}, open(os.path.join(ROOT, "private", "enrich.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    c = Counter((x.get("vg"), x.get("vt")) for x in out.values() if "vg" in x)
    print("verb/suru annotations:", sum(c.values()), c.most_common())
    print("adverbs:", Counter(x["adv"]["rule"] for x in out.values() if "adv" in x))
    print("verbs needing manual check:", len(miss_v))
    for m in miss_v:
        print("  ", m)


if __name__ == "__main__":
    main()
