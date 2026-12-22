"""Trend library: every viral reel, split into its parts (opener, hook, format, sound), scored by how fresh it is.

One database for ALL products. Data: Downloads\\Research\\_trend_library\\library.db (helpers may write there).
Uses only Python's standard library. Never deletes a reel; a later import never blanks a field that was filled.

  python library.py add <reels.json>          add / update reels (a list of objects, fields = FIELDS below; only "sc" or "url" needed)
  python library.py import-p7 <competitor_reels.db>      an older reel database (read only)
  python library.py import-apify <file.json> --product X --niche Y
  python library.py top [--part opener|hook_type|format|audio|reels] [--niche N] [--product P] [--age hot,warm] [--n 10]
  python library.py todo [--n 30]             viral reels, newest first, that still miss hook / format / sound
  python library.py page                      writes page.html
  python library.py stats
Options for every command: --dir <data folder>, --today YYYY-MM-DD

VIRAL  = over 1M views, or over 100K and at least 5x that account's median (only when the account has 10+ reels here).
AGE    = days since it was posted: HOT up to 14, WARM 15-45, OLD 46+.
TOO NEW = not viral, but read less than 2 days after posting: not counted as a miss.
"""
import argparse, datetime as D, json, math, os, re, shutil, sqlite3, statistics, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(os.environ.get("ENSEMBLE_FOLDER") or os.path.join(os.path.expanduser("~"), "Downloads"), "Research", "_trend_library")
HOT, WARM = 14, 45
VIRAL_VIEWS, VIRAL_X, VIRAL_FLOOR, MIN_ACCOUNT = 1_000_000, 5, 100_000, 10
HALF_LIFE = 21  # days after which a viral reel counts half as much

PARTS = ["opener", "hook_type", "format", "audio"]
TEXT = ["acct", "url", "product", "niche", "caption", "cta", "opener", "hook_text", "hook_type", "spoken_start", "format", "pacing",
        "audio", "audio_id", "audio_rights", "why", "used_in", "sheet", "source", "tagged_by"]
NUMS = ["duration", "likes", "comments", "tile", "own"]
FIELDS = ["sc", "views", "seen_on", "posted_at"] + TEXT + NUMS
RIGHTS = {"safe", "risky", "unknown"}

SCHEMA = f"""
create table if not exists reels(sc text primary key, posted_at text not null, views int, seen_on text,
  {", ".join(f + " text" for f in TEXT)}, {", ".join(f + " real" for f in NUMS)});
create table if not exists views_history(sc text, seen_on text, views int, primary key(sc, seen_on));
"""

ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def posted_from_sc(sc):
    """Instagram puts the post time inside the reel id (checked on 46 reels: never more than 5 minutes off)."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", sc or ""):
        raise ValueError(f"not an Instagram reel id: {sc!r}")
    n = 0
    for ch in sc:
        n = n * 64 + ALPHA.index(ch)
    return D.datetime.fromtimestamp(((n >> 23) + 1314220021721) / 1000, D.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def con(data):
    os.makedirs(data, exist_ok=True)
    c = sqlite3.connect(os.path.join(data, "library.db"), timeout=20)
    c.row_factory = sqlite3.Row
    c.executescript(SCHEMA)
    return c


def add(c, r, today):
    r = {k: v for k, v in r.items() if v not in (None, "")}
    unknown = set(r) - set(FIELDS)
    if unknown:
        raise ValueError(f"unknown fields {sorted(unknown)}; allowed: {FIELDS}")
    m = re.search(r"/(?:reels?|p)/([A-Za-z0-9_-]{11})", r.get("url", ""))
    sc = r.get("sc") or (m and m.group(1))
    posted = posted_from_sc(sc)
    if r.get("audio_rights") and r["audio_rights"] not in RIGHTS:
        raise ValueError(f"audio_rights must be one of {sorted(RIGHTS)}")
    r.setdefault("url", f"https://www.instagram.com/reel/{sc}/")
    c.execute("insert or ignore into reels(sc, posted_at) values(?,?)", (sc, r.get("posted_at", posted)))
    for f in TEXT + NUMS:
        if f in r:
            c.execute(f"update reels set {f}=? where sc=?", (r[f], sc))
    if "views" in r:
        day = r.get("seen_on", today)
        D.date.fromisoformat(day)
        c.execute("insert or replace into views_history values(?,?,?)", (sc, day, int(r["views"])))
        c.execute("""update reels set (views, seen_on) =
          (select views, seen_on from views_history where sc=? order by seen_on desc limit 1) where sc=?""", (sc, sc))
    return sc


# The older database's one-letter opener codes -> names that make sense for any product
P7_OPENERS = {
    "S": "Plugging in / remote click", "D": "Drive-by, already lit", "R": "Store reveal", "X": "Store aisle reaction",
    "I": "Placing it indoors", "B": "Gift box / unboxing", "O": "'Back in 1950' slapstick", "F": "Burning-box reveal",
    "C": "Concept vs product", "L": "Lifestyle, no product", "N": "Neighbours / family react", "H": "Holding it to camera",
    "A": "Church setting", "M": "Off-topic", "P": None, "U": None}


def import_p7(c, db, data, today):
    src = sqlite3.connect("file:" + os.path.abspath(db).replace("\\", "/") + "?mode=ro", uri=True)
    sheets = os.path.join(os.path.dirname(os.path.abspath(db)), "sheets")
    os.makedirs(os.path.join(data, "sheets"), exist_ok=True)
    n = 0
    for sc, acct, code, why, used, sheet, tile in src.execute(
            "select shortcode, acct, opener_code, reason_override, used_in, sheet_file, tile_index from reels").fetchall():
        dst = os.path.join(data, "sheets", sheet or "")
        if sheet and not os.path.exists(dst) and os.path.exists(os.path.join(sheets, sheet)):
            shutil.copy(os.path.join(sheets, sheet), dst)
        # a name someone filled in by hand wins over the letter code
        had = c.execute("select opener from reels where sc=?", (sc,)).fetchone()
        rec = dict(sc=sc, acct=acct, why=why, sheet=sheet, tile=tile, source="P7 reel_db", niche="unknown",
                   used_in=used or ("own" if code == "U" else None))
        if code != "P":
            rec["product"] = "Christmas yard lights"
        if not (had and had["opener"]):
            rec["opener"] = P7_OPENERS.get(code)
        add(c, rec, today)
        for day, v in src.execute("select seen_on, views from views_history where shortcode=?", (sc,)).fetchall():
            add(c, dict(sc=sc, views=v, seen_on=day), today)
        n += 1
    return n


def import_apify(c, file, product, niche, today):
    stamp = re.search(r"(\d{4}-\d\d-\d\d)_\d\d-", os.path.basename(file))
    n = 0
    for r in json.load(open(file, encoding="utf-8")):
        if not r.get("shortCode"):
            continue
        mus = r.get("musicInfo") or {}
        original = mus.get("uses_original_audio") or mus.get("song_name") == "Original audio"
        song = None if original else " - ".join(x for x in (mus.get("song_name"), mus.get("artist_name")) if x)
        cap = r.get("caption") or ""
        cta = re.search(r"comment\s+[\"“'‘]?(\w+)", cap, re.I)
        tr = r.get("transcript")
        add(c, dict(sc=r["shortCode"], acct=r.get("ownerUsername"), views=r.get("videoPlayCount"), seen_on=stamp.group(1) if stamp else today,
                    duration=r.get("videoDuration"), caption=cap[:500], cta=f"Comment {cta.group(1).upper()}" if cta else None,
                    likes=r["likesCount"] if (r.get("likesCount") or -1) >= 0 else None, comments=r.get("commentsCount"),
                    audio=song or None, audio_id=str(mus.get("audio_id") or "") or None,
                    audio_rights="risky" if song else "unknown",
                    spoken_start=tr[:120] if isinstance(tr, str) else None,  # often song words, so never shown as "the hook"
                    product=product, niche=niche, source="old scrape"), today)
        n += 1
    return n


def scored(c, today):
    """Every reel with views, plus age, account multiple, viral yes/no and age label."""
    rows = [dict(r) for r in c.execute("select * from reels where views is not null")]
    by = {}
    for r in rows:
        by.setdefault(r["acct"], []).append(r["views"])
    med = {a: statistics.median(v) for a, v in by.items() if a and len(v) >= MIN_ACCOUNT}
    now = D.date.fromisoformat(today)
    hist = {}
    for sc, day, v in c.execute("select sc, seen_on, views from views_history order by seen_on"):
        hist.setdefault(sc, []).append((D.date.fromisoformat(day), v))
    for r in rows:
        posted = D.date.fromisoformat(r["posted_at"][:10])
        read = D.date.fromisoformat(r["seen_on"])
        r["age"] = max(0, (now - posted).days)
        r["x"] = round(r["views"] / med[r["acct"]], 1) if med.get(r["acct"]) else None
        r["viral"] = r["views"] >= VIRAL_VIEWS or (r["views"] >= VIRAL_FLOOR and (r["x"] or 0) >= VIRAL_X)
        r["label"] = "hot" if r["age"] <= HOT else "warm" if r["age"] <= WARM else "old"
        r["too_new"] = not r["viral"] and (read - posted).days < 2
        h = hist.get(r["sc"], [])
        # two readings = real current speed; one reading = average since it was posted
        if len(h) >= 2:
            r["per_day"], r["speed_is"] = max(0, round((h[-1][1] - h[-2][1]) / (h[-1][0] - h[-2][0]).days)), "now"
        else:
            r["per_day"], r["speed_is"] = round(r["views"] / max(1, (read - posted).days)), "average"
        r["fresh"] = 0.5 ** (r["age"] / HALF_LIFE)
    return rows


def ideas(rows, part):
    """One line per idea. Several accounts winning with it counts more than one account repeating it."""
    out = []
    groups = {}
    for r in rows:
        if r.get(part) and not r["too_new"]:
            groups.setdefault(r[part], []).append(r)
    # A win rate only means something when the reels that did NOT go viral are tagged too.
    lost = [r for r in rows if not r["viral"] and not r["too_new"]]
    rate_ok = bool(lost) and sum(bool(r.get(part)) for r in lost) >= 0.8 * len(lost)
    for name, rs in groups.items():
        v = [r for r in rs if r["viral"]]
        per = {}
        for r in v:
            per[r["acct"]] = per.get(r["acct"], 0) + r["fresh"]
        newest = min((r["age"] for r in v), default=None)
        out.append(dict(name=name, tried=len(rs), viral=len(v), hit=round(100 * len(v) / len(rs)) if rate_ok else None, accounts=len(per),
                        newest=newest, label=None if newest is None else "hot" if newest <= HOT else "warm" if newest <= WARM else "old",
                        score=round(sum(math.sqrt(s) for s in per.values()), 2), best=max(r["views"] for r in rs),
                        rights=next((r["audio_rights"] for r in rs if r.get("audio_rights")), None) if part == "audio" else None,
                        examples=[r["sc"] for r in sorted(v or rs, key=lambda r: -r["fresh"] * r["views"])[:4]]))
    return sorted(out, key=lambda i: (-i["score"], -i["best"]))


def pick(rows, a):
    if a.niche:
        rows = [r for r in rows if a.niche.lower() in (r["niche"] or "").lower()]
    if a.product:
        rows = [r for r in rows if a.product.lower() in (r["product"] or "").lower()]
    return rows


def missing(r):
    return [p for p in ("hook_text", "hook_type", "format") if not r.get(p)] + ([] if r.get("audio") or r.get("audio_id") else ["audio"])


def page(c, data, today):
    rows = scored(c, today)
    keep = ["sc", "acct", "url", "product", "niche", "views", "x", "viral", "label", "age", "per_day", "speed_is", "too_new", "fresh", "seen_on",
            "posted_at", "cta", "why", "used_in", "sheet", "tile", "duration", "audio_rights", "hook_text", "own"] + PARTS
    d = dict(today=today, last=max((r["seen_on"] for r in rows), default=None), reels=[{k: r[k] for k in keep if r[k] not in (None, "", False)} for r in rows],
             rules=dict(hot=HOT, warm=WARM, views=VIRAL_VIEWS, x=VIRAL_X, floor=VIRAL_FLOOR, acct=MIN_ACCOUNT))
    js = json.dumps(d, ensure_ascii=False).replace("<", "\\u003c").replace("\u2028", "").replace("\u2029", "")
    html = open(os.path.join(HERE, "page-template.html"), encoding="utf-8").read().replace("/*DATA*/null", js)
    out = os.path.join(data, "page.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    return out, len(rows)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("cmd", choices=["add", "import-p7", "import-apify", "top", "todo", "page", "stats"])
    p.add_argument("file", nargs="?")
    p.add_argument("--dir", default=DATA)
    p.add_argument("--today", default=D.date.today().isoformat())
    p.add_argument("--part", default="opener", choices=PARTS + ["reels"])
    p.add_argument("--age", default="")
    p.add_argument("--n", type=int, default=10)
    p.add_argument("--product", default="")
    p.add_argument("--niche", default="")
    a = p.parse_args(argv)
    c = con(a.dir)
    if a.cmd in ("add", "import-p7", "import-apify") and not a.file:
        p.error(f"{a.cmd} needs a file")
    if a.cmd == "add":
        items = json.load(open(a.file, encoding="utf-8"))
        for i, r in enumerate(items):  # all or nothing: one bad row stores nothing
            try:
                add(c, r, a.today)
            except (ValueError, TypeError) as e:
                c.close(); sys.exit(f"row {i + 1}: {e}. Nothing was saved.")
        c.commit(); print("saved", len(items))
    elif a.cmd == "import-p7":
        n = import_p7(c, a.file, a.dir, a.today); c.commit(); print("imported", n)
    elif a.cmd == "import-apify":
        n = import_apify(c, a.file, a.product, a.niche, a.today); c.commit(); print("imported", n)
    elif a.cmd == "page":
        print("%s  (%d reels)" % page(c, a.dir, a.today))
    else:
        rows = pick(scored(c, a.today), a)
        ages = {x for x in a.age.lower().split(",") if x}
        if a.cmd == "stats":
            v = [r for r in rows if r["viral"]]
            print(f"{len(rows)} reels, {len({r['acct'] for r in rows})} accounts, {len(v)} viral:",
                  ", ".join(f"{sum(r['label'] == l for r in v)} {l}" for l in ("hot", "warm", "old")))
            print("viral reels with each part filled:", ", ".join(f"{k} {sum(bool(r[k]) for r in v)}/{len(v)}" for k in PARTS + ["hook_text"]))
            print("last read:", max((r["seen_on"] for r in rows), default="never"))
        elif a.cmd == "todo":
            for r in sorted((r for r in rows if r["viral"] and missing(r)), key=lambda r: (r["age"], -r["views"]))[:a.n]:
                print(f"{r['sc']} | {r['acct']} | {r['views']:,} | {r['age']}d | missing: {', '.join(missing(r))} | {r['url']}")
        elif a.part == "reels":
            for r in sorted((r for r in rows if r["viral"] and (not ages or r["label"] in ages)), key=lambda r: -r["fresh"] * r["views"])[:a.n]:
                print(f"{r['label'].upper()} | {r['views']:,} ({r['x'] or '?'}x) | {r['age']}d | {r['acct']} | {r['opener'] or '-'} | {r['hook_text'] or '-'} | {r['format'] or '-'} | {r['audio'] or '-'} | {r['url']}")
        else:
            for i in [i for i in ideas(rows, a.part) if i["viral"] and (not ages or i["label"] in ages)][:a.n]:
                print(f"{i['label'].upper()} | {i['name']} | viral {i['viral']}" + (f" of {i['tried']} ({i['hit']}%)" if i["hit"] is not None else " (win rate unknown)") + f" | {i['accounts']} accounts | newest {i['newest']}d | best {i['best']:,} | {' '.join(i['examples'][:3])}"
                      + (f" | sound: {i['rights']}" if i["rights"] else ""))
    c.close()


if __name__ == "__main__":
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8")
    main()
