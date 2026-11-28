# usage: python -I jmdict_hits.py <JMdict_e.gz> <data.json> <out.json>
import gzip, re, json, sys
import xml.etree.ElementTree as ET
src, data_p, out_p = sys.argv[1:4]
data = json.load(open(data_p, encoding="utf-8"))
def norm_forms(w):
    w = re.sub(r"[（(][^）)]*[）)]", "", w).strip("・ 　")
    return [x.strip("・ 　") for x in re.split(r"[／/・]", w) if x.strip("・ 　")]
want = set()
for v in data["vocab"]:
    for f in norm_forms(v["w"]) + [v["r"]]:
        f = f.replace("〜", "").replace("～", "")
        if f:
            want |= {f, f + "と", f + "に", f + "たる"}
raw = gzip.open(src, "rt", encoding="utf-8").read()
raw = re.sub(r"<!DOCTYPE.*?\]>", "", raw, flags=re.S)
raw = re.sub(r"&([\w-]+);", r"\1", raw)
root = ET.fromstring(raw)
hits = []
for e in root.iter("entry"):
    kebs = [k.text for k in e.findall("k_ele/keb")]
    rebs = [r.text for r in e.findall("r_ele/reb")]
    if not (want & set(kebs) or want & set(rebs)):
        continue
    senses, last = [], []
    for s in e.findall("sense"):
        pos = [p.text for p in s.findall("pos")] or last
        last = pos
        senses.append({"pos": pos, "misc": [m.text for m in s.findall("misc")],
                       "g": "; ".join(g.text for g in s.findall("gloss")[:3] if g.text)})
    hits.append({"k": kebs, "r": rebs, "s": senses})
json.dump(hits, open(out_p, "w", encoding="utf-8"), ensure_ascii=False)
print("entries:", len(hits))
