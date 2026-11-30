"""Bundle parsed data + authored clusters, gzip and encrypt them for the static site.

Usage:  python -P tools/build.py            (password read from private/password.txt)
Output: docs/data.bin  =  b"GGN1" | salt(16) | iv(12) | AES-256-GCM(gzip(json))
Key   : PBKDF2-HMAC-SHA256(password, salt, ITER) — mirrored in docs/app.js.
"""
import gzip
import json
import os
import secrets
import sys

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ITER = 210_000


def is_kanji(c):
    return 0x4E00 <= ord(c) <= 0x9FFF or 0x3400 <= ord(c) <= 0x4DBF


def main():
    data = json.load(open(os.path.join(ROOT, "private", "data.json"), encoding="utf-8"))
    clusters = json.load(open(os.path.join(ROOT, "tools", "clusters.json"), encoding="utf-8"))
    gids = {g["id"] for g in data["grammar"]}
    seen = set()
    for c in clusters:
        for m in c["members"]:
            if m["id"] not in gids:
                sys.exit(f"cluster {c['id']}: unknown grammar id {m['id']}")
            seen.add(m["id"])
    loose = [g["id"] + " " + g["tp"] for g in data["grammar"] if g["id"] not in seen]
    print(f"clusters: {len(clusters)}, grammar covered {len(seen)}/{len(gids)}; not in any cluster: {loose}")

    # word-class annotations (tools/enrich.py) and authored grammar supplements
    enrich_p = os.path.join(ROOT, "private", "enrich.json")
    if os.path.exists(enrich_p):
        en = json.load(open(enrich_p, encoding="utf-8"))
        for v in data["vocab"]:
            info = en["vocab"].get(v["id"])
            if not info:
                continue
            for k in ("vg", "vt", "adv"):
                if info.get(k):
                    v[k] = info[k]
            if info.get("note"):
                v["vnote"] = info["note"]
        data["advRules"] = en["adv_rules"]
        print(f"word-class annotations merged: {len(en['vocab'])}")
    supp_p = os.path.join(ROOT, "tools", "grammar_supp.json")
    if os.path.exists(supp_p):
        supp = {x["id"]: x["add"] for x in json.load(open(supp_p, encoding="utf-8"))}
        bad = [k for k in supp if k not in gids]
        if bad:
            sys.exit(f"grammar_supp.json: unknown ids {bad}")
        for g in data["grammar"]:
            if g["id"] in supp:
                g["supp"] = supp[g["id"]]
        print(f"grammar supplements merged: {len(supp)}")

    fix_p = os.path.join(ROOT, "tools", "grammar_fixes.json")
    if os.path.exists(fix_p):
        fixes = json.load(open(fix_p, encoding="utf-8"))
        G = {g["id"]: g for g in data["grammar"]}
        for gid, f in fixes.items():
            g = G[gid]
            for a, b in f.get("replace", []):
                hit = False
                for key in ("notes", "ex"):
                    for i, x in enumerate(g[key]):
                        if a in x:
                            g[key][i] = x.replace(a, b)
                            hit = True
                if not hit:
                    sys.exit(f"grammar_fixes: '{a}' not found in {gid}")
            if "meaning" in f:
                g["meaning"] = f["meaning"]
            if "title" in f:
                g["title"] = g["tp"] = f["title"]
            if "struct" in f:
                g["struct"] = f["struct"]
            if "fixnote" in f:
                g["fixnote"] = f["fixnote"]
        print(f"grammar fixes applied: {len(fixes)}")

    # progress snapshot uploaded to Firestore the first time the cloud copy is empty (see Sync in app.js)
    seed_p = os.path.join(ROOT, "private", "seed_progress.json")
    if os.path.exists(seed_p):
        seed = json.load(open(seed_p, encoding="utf-8"))
        data["seed"] = {"srs": seed.get("srs", {}), "star": seed.get("star", []), "daylog": seed.get("daylog", {})}
        print(f"progress seed: {len(data['seed']['srs'])} cards")

    # strip parser-only fields
    for g in data["grammar"]:
        g.pop("subs", None)
    data["clusters"] = clusters
    data["built"] = __import__("datetime").date.today().isoformat()

    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz = gzip.compress(raw, 9)
    pw_path = os.path.join(ROOT, "private", "password.txt")
    if not os.path.exists(pw_path):
        words = ["sakura", "fuji", "kaze", "hoshi", "yama", "sora", "umi", "tsuki", "hana", "mori"]
        pw = f"{secrets.choice(words)}-{secrets.choice(words)}-{secrets.randbelow(9000) + 1000}"
        open(pw_path, "w", encoding="utf-8").write(pw)
    pw = open(pw_path, encoding="utf-8").read().strip()
    salt = secrets.token_bytes(16)
    iv = secrets.token_bytes(12)
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITER).derive(pw.encode("utf-8"))
    ct = AESGCM(key).encrypt(iv, gz, None)
    out = os.path.join(ROOT, "docs", "data.bin")
    with open(out, "wb") as f:
        f.write(b"GGN1" + salt + iv + ct)
    print(f"json {len(raw)/1024:.0f} KB -> gzip {len(gz)/1024:.0f} KB -> {out} ({os.path.getsize(out)/1024:.0f} KB)")


if __name__ == "__main__":
    main()
