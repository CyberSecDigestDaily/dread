"""The ranked pages: the Top 100, the best of each year, decade and country, directors, and what's worth watching on each
streaming service in the bigger English-speaking countries. Called by pages.py.

The order comes from TMDB members' scores, weighted so a handful of votes can't put a film at the top, plus a small nudge
for films picked by hand here. Where films stream is TMDB's data too, which it gets from JustWatch; every page that uses it
says so. Nothing on these pages comes from our own JustWatch feed. Without the nightly TMDB files (docs/where,
cache/world.json.gz) this builds nothing, and pages.py carries on with the hand-written lists."""
import collections
import datetime as dt
import gzip
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent
DOCS = ROOT / "docs"
TODAY = dt.date.today()
MONTH = TODAY.strftime("%B %Y")

PLACES = [("US", "us", "the US"), ("GB", "uk", "the UK"), ("CA", "canada", "Canada"), ("AU", "australia", "Australia"),
          ("IE", "ireland", "Ireland"), ("NZ", "new-zealand", "New Zealand"), ("IN", "india", "India"), ("ZA", "south-africa", "South Africa")]
SHORT = {"US": "US", "GB": "UK", "NZ": "NZ"}
SERVICE_MIN, SERVICE_TOP, PER_COUNTRY = 24, 40, 16

COUNTRIES = [
    ("british-horror", "British", ["GB"], "Hammer’s crypts, haunted council flats, folk rites on the edge of the village. British horror does manners and menace better than anyone."),
    ("irish-horror", "Irish", ["IE"], "Old stories under new housing. Irish horror has had a remarkable run, and most of it knows exactly what’s buried in the garden."),
    ("canadian-horror", "Canadian", ["CA"], "Snow, body horror and some of the nastiest low budgets in the business. David Cronenberg set the tone, and it stuck."),
    ("australian-horror", "Australian", ["AU"], "A lot of empty road and nobody to hear you. Australian horror runs from outback nightmares to grief that won’t stay buried."),
    ("new-zealand-horror", "New Zealand", ["NZ"], "Splatter with a grin. New Zealand gave horror some of its messiest comedies, and a few proper chillers besides."),
    ("japanese-horror", "Japanese", ["JP"], "Curses that spread like a virus, long black hair, and the quietest bad news in cinema."),
    ("korean-horror", "Korean", ["KR"], "Shamans, trains and families under a curse. Korean horror swings between tones faster than anything else, and lands it."),
    ("spanish-horror", "Spanish", ["ES"], "Orphanages, quarantined tower blocks and ghosts with unfinished business. Spain has one of the best records in modern horror."),
    ("french-horror", "French", ["FR", "BE"], "From masked surgeons to the extreme wave of the 2000s. French horror tends to go further than you expected."),
    ("italian-horror", "Italian", ["IT"], "Black gloves, impossible colours and a synth score. Italian horror is the genre at its most stylish, and often its most unhinged."),
    ("german-horror", "German", ["DE", "AT"], "Where horror cinema more or less began, with painted shadows and a rat-faced count, and still turning out unnerving work."),
    ("nordic-horror", "Nordic", ["NO", "SE", "DK", "FI", "IS"], "Long nights, deep snow, old gods and trolls. Norway, Sweden, Denmark, Finland and Iceland, together."),
    ("mexican-horror", "Mexican", ["MX"], "Ghosts, witches and Catholic guilt, with a few of the most inventive directors in the genre."),
    ("indonesian-horror", "Indonesian", ["ID"], "Village curses, vengeful mothers and prayers that don’t work. Indonesian horror is having its moment, and it’s merciless."),
    ("thai-horror", "Thai", ["TH"], "Ghosts with a grudge and a wicked sense of timing. Thai horror is a jump-scare masterclass."),
    ("indian-horror", "Indian", ["IN"], "Greedy gods, haunted mansions and folklore on a grand scale."),
    ("hong-kong-and-taiwanese-horror", "Hong Kong and Taiwanese", ["HK", "TW"], "Hopping vampires, haunted flats and curses that look straight at you."),
]
# Files its keywords or genres put under horror that nobody would call a horror film.
NOT_HORROR = {"tt0091251"}  # Come and See
# No "start here" pages for men convicted of sexual offences against children. Their films are still listed elsewhere.
NO_PAGE = {"Victor Salva", "Roman Polanski"}
DECADES = [
    (1920, "Silent horror, and the shapes everything since has been drawn from: tilted sets, long fingers, faces you don’t forget."),
    (1930, "Universal’s monsters arrive, sound comes in, and horror gets its castles, laboratories and lightning."),
    (1940, "Horror learns to leave things out. Shadows, suggestion and Val Lewton’s run of small, uneasy films."),
    (1950, "Radiation, giant insects, things from space, and Hammer putting blood on screen in colour."),
    (1960, "A shower, a farmhouse and an apartment building. The monsters start to look like the neighbours."),
    (1970, "For many people, the best decade horror has had: possession, chainsaws, a shark and something in the vents."),
    (1980, "Latex, sequels and masks. The golden age of practical effects, and of a new nightmare every Friday."),
    (1990, "Horror goes quiet, gets clever, then goes viral with three students and a camcorder."),
    (2000, "Remakes and torture on one side; Japan, Korea, Spain and France on the other, doing some of the best work of the century."),
    (2010, "Haunted houses come back, found footage peaks, and slow, grief-soaked horror wins over people who said they hated it."),
    (2020, "A strong decade already: folk horror everywhere, new voices every year, and horror carrying the cinemas."),
]


def load_tmdb(films):
    """Adds TMDB's score, votes, synopsis and Wikidata genres to the pool, and brings in the deep cuts. Returns the deep
    cuts, or None when the nightly files aren't there."""
    try:
        with gzip.open(ROOT / "cache" / "world.json.gz", "rt", encoding="utf-8") as fh:
            state = json.load(fh)
        more = json.loads((DOCS / "more.json").read_text(encoding="utf-8"))["films"]
    except (OSError, ValueError, KeyError):
        return None
    known, wiki = state.get("films") or {}, state.get("wiki") or {}
    for f in films + more:
        k = known.get(str(f.get("tid") or f.get("tm") or ""), {})
        f["cast"], f["tr"] = (k.get("cast") or [])[:5], k.get("tr") or ""
        f["v"], f["vc"], f["td"] = k.get("v") or 0, k.get("vc") or 0, k.get("d") or ""
        # Horror first and foremost, for the ranked lists: TMDB files plenty of thrillers and action films under horror too.
        f["sure"] = bool(f.get("w") or 27 in (k.get("g") or [])[:2] or "horror" in wiki.get(f.get("imdb") or "", "") or "horror" in " ".join(k.get("k") or [])) and f.get("imdb") not in NOT_HORROR
    return [m for m in more if re.fullmatch(r"tmdb-\d+", m["id"]) and m.get("t") and m.get("y")]


def score(f, prior=500, middle=6.3):
    n = f.get("vc") or 0
    return (n * (f.get("v") or 0) + prior * middle) / (n + prior) + (0.25 if f.get("cur") else 0.1 if f.get("w") else 0)


def places():
    """Each country we have a file for: (code, slug, name, services, {tmdb id: [service key]}, new arrivals)."""
    out = []
    for cc, slug, name in PLACES:
        try:
            d = json.loads((DOCS / "where" / f"{cc}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        keys = [s[0] for s in d["svc"]]
        on = {t: [keys[int(i, 36)] for i in row.split("|")[0].split(".") if i] for t, row in d["f"].items()}
        out.append((cc, slug, name, d["svc"], on, d.get("n") or {}))
    return out


def slug(name):
    import unicodedata
    s = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", "-", s.replace("+", " plus ").replace("&", " and ").replace("'", "")).strip("-")


CREDIT = ('<p class="hint">Scores from <a href="https://www.themoviedb.org" rel="noopener">TMDB</a> members. This product uses the TMDB API but is not '
          "endorsed or certified by TMDB.</p>")
STREAM_CREDIT = ('<p class="hint">Streaming data from <a href="https://www.justwatch.com" rel="noopener">JustWatch</a>, by way of TMDB, checked every night. '
                 "Scores from TMDB members. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>")


def build(P, films, deep, picture=lambda key, h, fs: None):
    """P is the pages module, picture(key, heading, films) draws a share picture. Writes the pages and returns
    [(path, title, group, first films, count)], the countries, and a count of every service's films."""
    esc, everything = P.esc, films + deep
    ranked = sorted((f for f in everything if f["vc"] >= 100), key=score, reverse=True)
    sure = [f for f in ranked if f["sure"]]
    made = []

    def listing(fs):
        return f'<ol class="lp">{"".join(P.item(f, i + 1) for i, f in enumerate(fs))}</ol>'

    def ld(name, path, fs):
        return {"@context": "https://schema.org", "@type": "ItemList", "name": name, "url": P.SITE + path, "numberOfItems": len(fs),
                "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": f["t"], "url": f"{P.SITE}/film/{f['id']}"} for i, f in enumerate(fs)]}

    def put(path, title, h, intro, fs, group, how="", crumb=("/lists", "Horror lists"), button=("/#for", "See which are on your services"), label=None, extra="", desc=None):
        body = f"""<p class="crumb"><a href="{crumb[0]}">{esc(crumb[1])}</a></p>
<h1 class="lp-h">{esc(h)}</h1>
<p class="lede">{esc(intro)}</p>
<p class="btns left"><a class="btn" href="{button[0]}">{esc(button[1])}</a></p>
{extra}{listing(fs)}
<section class="lp-how"><h2>How this list works</h2>
<p>{how or "Ranked by TMDB members’ scores, weighted so that a handful of votes can’t put a film at the top, with a small nudge for films we’ve picked ourselves. It’s a starting point: score five films in <a href='/'>the Dread List</a> and it re-ranks everything around your own taste."}</p>
{CREDIT}</section>"""
        out = DOCS / (path.strip("/") + ".html")
        out.parent.mkdir(parents=True, exist_ok=True)
        og = picture(path.strip("/").replace("/", "-"), h, fs) if group in ("Top lists", "By decade", "By country") else None
        out.write_text(P.page(f"{title} | Dread List", P.cut(desc or intro, 158), path, body, image=og or "/og.png",
                              ld=[ld(h, path, fs), P.crumbs(crumb, (path, label or h))]), encoding="utf-8")
        made.append((path, label or h, group, fs[:4], len(fs)))

    # ---------- The Top 100 ----------
    top = [f for f in sure if f["y"] and f["y"] < TODAY.year and not {"action", "animated"} & set((f.get("tg") or []) + (f.get("ta") or []))][:100]
    if len(top) == 100:
        put("/lists/top-100-horror-films", "The 100 best horror films, ranked", "The 100 best horror films",
            f"A century of horror, from {min(f['y'] for f in top)} to {max(f['y'] for f in top)}, in order. Argue with it, then make your own.", top, "Top lists",
            how="Ranked by TMDB members’ scores, weighted so that a few hundred votes can’t beat ten thousand, with a small nudge for films we’ve picked ourselves. Films need to be at least a year old, so opening-weekend enthusiasm has worn off. "
                "It’s a starting point: score five films in <a href='/'>the Dread List</a> and it re-ranks everything around your own taste.")

    # ---------- Years, decades and countries ----------
    for y in range(TODAY.year, 1999, -1):
        fs = [f for f in sure if f["y"] == y][:25]
        if len(fs) >= 12 and y != 2026:  # 2026 has a hand-written list
            put(f"/lists/best-horror-films-{y}", f"The best horror films of {y}, ranked", f"The best horror films of {y}",
                f"{fs[0]['t']} leads {y}, ahead of {fs[1]['t']} and {fs[2]['t']}. The {len(fs)} horror films from that year most worth your time, in order.", fs, "By year", label=str(y))
    for d, line in DECADES:
        fs = [f for f in sure if d <= f["y"] <= d + 9][:40 if d >= 1960 else 25]
        if len(fs) >= 8:
            put(f"/lists/best-horror-films-{d}s", f"The best horror films of the {d}s, ranked", f"The best horror films of the {d}s", line, fs, "By decade", label=f"{d}s")
    for sl, name, codes, line in COUNTRIES:
        # Where a film is from: its first country, or an only-just co-production in the country's own language.
        home = [f for f in sure if (f.get("co") or [""])[0] in codes or (f.get("lg") and set(codes) & set(f.get("co") or []))]
        if name in ("British", "Irish", "Canadian", "Australian", "New Zealand"):
            home = [f for f in home if "US" not in (f.get("co") or [])]
        else:
            home = [f for f in home if f.get("lg")]
        if len(home) >= 8:
            put(f"/lists/{sl}", f"The best {name} horror films", f"The best {name} horror films", line, home[:30], "By country", label=name)

    # ---------- Directors ----------
    by = collections.defaultdict(list)
    for f in ranked:
        for d in (f.get("dir") or [])[:2]:
            by[d].append(f)
    directors = []
    for name, fs in by.items():
        good = [f for f in fs if f["vc"] >= 300]
        if name not in NO_PAGE and len(fs) >= 4 and len(good) >= 3 and sum(1 for f in fs if f["sure"]) >= 3:
            directors.append((name, fs, sum(f["vc"] for f in fs)))
    directors.sort(key=lambda x: -x[2])
    taken = set()
    for name, fs, _ in directors[:110]:
        sl = slug(name)
        if not sl or sl in taken:
            continue
        taken.add(sl)
        ys = [f["y"] for f in fs]
        first = fs[0]
        intro = (f"{len(fs)} horror films from {min(ys)} to {max(ys)}, best first. New to {name}? Start with {first['t']} ({first['y']})"
                 + (f", then {fs[1]['t']} ({fs[1]['y']})." if len(fs) > 1 else "."))
        put(f"/director/{sl}", f"{name}’s horror films, ranked", f"{name}’s horror films, ranked", intro, fs, "Directors", crumb=("/directors", "Directors"), label=name)

    # ---------- Actors ----------
    by, ds = collections.defaultdict(list), {d for d, _, _ in directors}
    for f in ranked:
        if f["sure"]:
            for i, a in enumerate(f.get("cast") or []):
                by[a].append((f, i))
    actors = []
    for name, parts in by.items():
        lead = sum(1 for _, i in parts if i < 3)
        if name not in NO_PAGE and name not in ds and len(parts) >= 5 and lead >= 4 and sum(1 for f, _ in parts if f["vc"] >= 300) >= 4:
            actors.append((name, [f for f, _ in parts], sum(min(f["vc"], 3000) / (1 + i / 2) for f, i in parts)))
    actors.sort(key=lambda x: -x[2])
    taken = set()
    for name, fs, _ in actors[:150]:
        sl = slug(name)
        if not sl or sl in taken:
            continue
        taken.add(sl)
        ys = [f["y"] for f in fs]
        put(f"/actor/{sl}", f"{name}’s horror films, ranked", f"{name}’s horror films, ranked",
            f"{len(fs)} horror films from {min(ys)} to {max(ys)}, best first. Start with {fs[0]['t']} ({fs[0]['y']}), then {fs[1]['t']} ({fs[1]['y']}).", fs, "Actors",
            crumb=("/actors", "Actors"), label=name)

    # ---------- Streaming services ----------
    by_tid = {str(f.get("tid") or f.get("tm")): f for f in everything if f.get("tid") or f.get("tm")}
    countries, tally = [], {}
    for cc, csl, cname, svc, on, new in places():
        short = SHORT.get(cc, cname)
        rows, names = [], {k: n for k, n, _, _ in svc}
        free_keys = {k for k, _, kind, _ in svc if kind == 1}
        per = collections.defaultdict(list)
        for t, keys in on.items():
            f = by_tid.get(t)
            if f:
                for k in keys:
                    per[k].append(f)
                if free_keys & set(keys):
                    per["*free"].append(f)
        tally[cc] = {names[k]: (len(fs), sum(1 for f in fs if f["vc"] >= 100 and f["v"] >= 6.5), kind) for k, _, kind, _ in svc if (fs := per.get(k))}
        others = [(k, n, kind) for k, n, kind, _ in svc if len(per.get(k, [])) >= SERVICE_MIN and not k.startswith("free:")]
        others.sort(key=lambda s: -sum(score(f) for f in sorted(per[s[0]], key=score, reverse=True)[:25]))
        used = set()
        for k, n, kind in others[:PER_COUNTRY]:
            sl = slug(n)
            if sl in used:
                continue
            used.add(sl)
            fs = sorted((f for f in per[k] if f["sure"]), key=score, reverse=True)[:SERVICE_TOP]
            if len(fs) < 15:
                continue
            fresh = [by_tid[t] for t, (day, key) in new.items() if key == k and t in by_tid and by_tid[t]["vc"] >= 40]
            fresh = sorted(fresh, key=score, reverse=True)[:12]
            extra = f'<section><h2>New on {esc(n)} this fortnight</h2>{listing(fresh)}</section><h2>The best of the rest</h2>' if len(fresh) >= 2 else ""
            total = len(per[k])
            what = "with a library card" if kind == 2 else "for free" if kind == 1 else "right now"
            put(f"/streaming/{csl}/{sl}", f"The best horror films on {n} in {cname} ({MONTH})", f"The best horror on {n} in {cname}",
                f"{n} has {total:,} horror films in {cname} {what}. These are the {len(fs)} most worth your time, checked last night.", fs, csl,
                how=f"Every film in the Dread List that streams on {esc(n)} in {esc(cname)} today, ranked by TMDB members’ scores with a small nudge for films we’ve picked ourselves. "
                    "In <a href='/'>the app</a> you can tick the services you pay for and get one list, ranked for you.",
                crumb=(f"/streaming/{csl}", f"Horror streaming in {cname}"), button=("/#for", "Rank these for my taste"), label=n, extra=extra)
            rows.append((sl, n, kind, total, fs))
        free = sorted((f for f in per["*free"] if f["sure"]), key=score, reverse=True)[:SERVICE_TOP]
        if len(free) >= 15:
            on_free = [names[k] for k in sorted(free_keys, key=lambda k: -len(per.get(k, []))) if not k.startswith("free:") and per.get(k) and "," not in names[k]][:5]
            put(f"/streaming/{csl}/free", f"The best free horror films to stream in {cname} ({MONTH})", f"The best free horror films in {cname}",
                f"No subscription needed: {len(per['*free']):,} horror films stream free in {cname}, mostly on {', '.join(on_free[:-1]) + ' and ' + on_free[-1] if len(on_free) > 1 else on_free[0]}. Start with these.", free, csl,
                how=f"Every film in the Dread List that’s free to stream in {esc(cname)} today, usually with adverts, ranked by TMDB members’ scores with a small nudge for films we’ve picked ourselves.",
                crumb=(f"/streaming/{csl}", f"Horror streaming in {cname}"), button=("/#for", "Rank these for my taste"), label="Free")
            rows.insert(0, ("free", "Free, with adverts", 1, len(per["*free"]), free))
        if len(rows) < 3:
            continue
        # The country's own page: every service, by how much good horror it has.
        table = "".join(f'<tr><th scope="row"><a href="/streaming/{csl}/{sl}">{esc(n)}</a></th><td>{total:,}</td><td>{sum(1 for f in per[k2] if f["vc"] >= 100 and f["v"] >= 6.5):,}</td><td>{esc(fs[0]["t"])}</td></tr>'
                        for sl, n, kind, total, fs in rows for k2 in ["*free" if sl == "free" else next(k for k, m, _ in others if m == n)])
        best = max((r for r in rows if r[0] != "free"), key=lambda r: r[3])
        body = f"""<p class="crumb"><a href="/streaming">Horror by streaming service</a></p>
<h1 class="lp-h">Where to stream horror in {esc(cname)}</h1>
<p class="lede">{esc(best[1])} has the most horror in {esc(cname)}, with {best[3]:,} films. Here’s every service with enough to matter, how much of it is any good, and where to start on each.</p>
<div class="tbl"><table><caption class="sr">Horror films by streaming service in {esc(cname)}</caption><thead><tr><th scope="col">Service</th><th scope="col">Horror films</th><th scope="col">Scored 6.5+</th><th scope="col">Top pick</th></tr></thead><tbody>{table}</tbody></table></div>
<p class="btns left"><a class="btn" href="/#for">Tick your services and get one list</a></p>
<section class="lp-how"><h2>How this is counted</h2><p>Horror films in the Dread List that stream on each service in {esc(cname)}, counted last night. “Scored 6.5+” means at least 100 TMDB members have scored it and the average is 6.5 or more.</p>{STREAM_CREDIT}</section>"""
        out = DOCS / "streaming" / f"{csl}.html"
        out.parent.mkdir(parents=True, exist_ok=True)
        path = f"/streaming/{csl}"
        out.write_text(P.page(f"Where to stream horror in {cname}: every service compared ({MONTH}) | Dread List",
                              P.cut(f"Which streaming service has the most and the best horror in {cname}? {len(rows)} compared, with the top films on each. Checked last night.", 158), path, body), encoding="utf-8")
        countries.append((path, cname, len(rows), sum(1 for keys in on.values() if keys), best[1]))
    if countries:
        cards = "".join(f'<li><a href="{p}"><b>Horror in {esc(n)}</b><small>{total:,} films streaming across {k} services. Most on {esc(best)}.</small></a></li>' for p, n, k, total, best in countries)
        body = f"""<h1 class="lp-h">Horror by streaming service</h1>
<p class="lede">What’s actually worth watching on each service, country by country, checked every night. Pick where you are.</p>
<ul class="hub">{cards}</ul>
<section class="lp-how"><h2>Somewhere else?</h2><p><a href="/#for">The Dread List app</a> covers more than 130 countries. It picks yours for you, and you can change it in Settings.</p>{STREAM_CREDIT}</section>"""
        (DOCS / "streaming.html").write_text(P.page("The best horror on every streaming service, by country | Dread List",
                                                    "The best horror films on Netflix, Prime Video, Shudder, Hulu, Disney+ and more, in the US, UK, Canada, Australia, Ireland and beyond. Checked every night.",
                                                    "/streaming", body), encoding="utf-8")

    # ---------- Actors' front page ----------
    stars = [m for m in made if m[2] == "Actors"]
    if stars:
        cards = "".join(f'<li><a href="{p}"><span class="hub-p" aria-hidden="true">{"".join(P.poster(f, "hub-img", 60, 85) for f in fs)}</span><b>{esc(n)}</b><small>{plural(k)}, starting with {esc(fs[0]["t"])}</small></a></li>' for p, n, _, fs, k in stars)
        body = f"""<p class="crumb"><a href="/lists">Horror lists</a></p><h1 class="lp-h">Faces of horror</h1>
<p class="lede">{len(stars)} actors who keep coming back to horror, with their films ranked and the one to watch first.</p><ul class="hub">{cards}</ul>{CREDIT}"""
        (DOCS / "actors.html").write_text(P.page(f"{len(stars)} horror actors and their best films | Dread List",
                                                 f"{', '.join(n for _, n, *_ in stars[:5])} and {len(stars) - 5} more: their horror films ranked, and the one to watch first.", "/actors", body), encoding="utf-8")

    # ---------- Directors' front page ----------
    ds = [m for m in made if m[2] == "Directors"]
    if ds:
        cards = "".join(f'<li><a href="{p}"><span class="hub-p" aria-hidden="true">{"".join(P.poster(f, "hub-img", 60, 85) for f in fs)}</span><b>{esc(n)}</b><small>{plural(k)}, starting with {esc(fs[0]["t"])}</small></a></li>' for p, n, _, fs, k in ds)
        body = f"""<p class="crumb"><a href="/lists">Horror lists</a></p><h1 class="lp-h">Horror directors</h1>
<p class="lede">{len(ds)} directors with a real body of horror behind them, and where to start with each.</p><ul class="hub">{cards}</ul>{CREDIT}"""
        (DOCS / "directors.html").write_text(P.page(f"{len(ds)} horror directors and where to start with each | Dread List",
                                                    f"{', '.join(n for _, n, *_ in ds[:5])} and {len(ds) - 5} more horror directors: their films ranked, and the one to watch first.", "/directors", body), encoding="utf-8")
    return made, countries, tally


def plural(n, one="film"):
    return f"{n:,} {one}{'' if n == 1 else 's'}"
