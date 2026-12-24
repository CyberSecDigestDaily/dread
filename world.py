#!/usr/bin/env python3
"""Streaming info for every country, and the deep cuts. Runs after refresh.py, before pages.py.

refresh.py builds the pool from the UK's point of view. This looks every film in it up on TMDB, which passes on where
JustWatch says each one streams, country by country, and adds a few thousand lesser-known horror films from TMDB. The
TMDB key stays in the Worker: requests go through dreadlist.co.uk/api/build, which only answers this repository's own
workflow runs (worker/build.js).

Writes, all under docs/ and none of it committed:
  where/<CC>.json   what streams where in one country: services, films, certificates and new arrivals
  where/index.json  the countries we have, with how many films stream in each
  pool.json         the pool without the UK's offers, for everywhere else (the UK uses data.json)
  more.json         the deep cuts, a few hundred bytes each; lines.json holds their one-line synopses
  vault.json        the vault: thousands more that only a few people have voted on, loaded last
  where/<CC>-v.json what streams where, for the vault
  people.json       who's in each film, and its trailer on YouTube
  links.json        direct addresses of films on Netflix, Disney+ and others, from Wikidata

If TMDB or the Worker can't be reached, the last run's files (kept in the workflow's cache) go out again.
Python standard library only.
"""
import collections
import concurrent.futures as cf
import datetime as dt
import gzip
import http.client
import io
import json
import os
import pathlib
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

import dials
import refresh as R

ROOT = pathlib.Path(__file__).resolve().parent
DOCS = ROOT / "docs"
WHERE = DOCS / "where"
STATE = ROOT / "cache" / "world.json.gz"
SITE = os.environ.get("DREAD_SITE", "https://dreadlist.co.uk")
TODAY = dt.date.today()
HOME = "GB"
# Films per request. Cloudflare's free plan gives a visit 10ms of work, and passing on eight films takes about 12.
BATCH, WORKERS = 5, 5
MIN_FILMS = 150        # a country needs this many streaming films to be offered
DETAILS_DAYS = 30      # a film's fixed details are asked for again after this long; where it streams, every night
WIKI_DAYS = 21
NEW_DAYS = 14
# Deep cuts: horror on TMDB that enough people have voted on to trust the score.
MORE_VOTES, MORE_SCORE, MORE_RUNTIME = 40, 4.8, 62
# The vault: everything else on TMDB that at least a few people have seen. Shown below better-known films (app.js).
VAULT_VOTES, VAULT_SCORE, VAULT_RUNTIME, VAULT_MAX = 5, 3.0, 60, 9000
FAMILY, DOCUMENTARY, ANIMATION, ACTION, HORROR = 10751, 99, 16, 28, 27

NAMES = json.loads((ROOT / "worker" / "services.json").read_text(encoding="utf-8"))
ENDING = re.compile(NAMES["ending"], re.I)
STREAM = [(re.compile(p), key, name) for p, key, name in NAMES["stream"]]
STORE = [(re.compile(row[0]), row[1]) for row in NAMES["store"]]
LIBRARY, PAID, FIRST = set(NAMES["library"]), set(NAMES["paid"]), NAMES["first"]
log = R.log


# ---------- TMDB, by way of the Worker ----------

_token = {"value": None, "at": 0.0}
_lock, _gate = threading.Lock(), threading.Lock()
_next = [0.0]


def pace():
    """Keep under the site's own limit of 50 API requests in ten seconds from one address."""
    with _gate:
        wait = max(0.0, _next[0] - time.time())
        _next[0] = max(time.time(), _next[0]) + 0.26
    time.sleep(wait)


def token():
    """GitHub's signed proof that this is a run of our own workflow. Good for a few minutes, so renewed as we go."""
    with _lock:
        if time.time() - _token["at"] > 180:
            url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=" + urllib.parse.quote(SITE, safe="")
            req = urllib.request.Request(url, headers={"authorization": "Bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
            with urllib.request.urlopen(req, timeout=30) as resp:
                _token.update(value=json.load(resp)["value"], at=time.time())
        return _token["value"]


def ask(path, params):
    url = f"{SITE}/api/build{path}?{urllib.parse.urlencode(params)}"
    for attempt in range(5):
        pace()
        try:
            req = urllib.request.Request(url, headers={"authorization": "Bearer " + token(), "user-agent": R.UA, "accept-encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=120) as resp:
                try:
                    raw = resp.read()
                except http.client.IncompleteRead as exc:
                    if path != "/films":
                        raise
                    # Cut off part-way: the whole films in it still count.
                    raw = exc.partial
                return zlib.decompressobj(31).decompress(raw) if resp.headers.get("content-encoding") == "gzip" else raw
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            log(f"  {path} answered {exc.code}")
            if exc.code == 401:
                _token["at"] = 0.0
            time.sleep(11 if exc.code == 429 else 3 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException, zlib.error) as exc:
            log(f"  {path} failed: {exc}")
            time.sleep(3 * (attempt + 1))
    return None


def discover(pages, **params):
    """Films from TMDB's discover list: horror, no adult titles."""
    params = {"with_genres": HORROR, "include_adult": "false", "include_video": "false", "language": "en-US", **params}

    def page(n):
        raw = ask("/tmdb/discover/movie", {**params, "page": n})
        return json.loads(raw) if raw else {}

    first = page(1)
    rest = range(2, min(pages, first.get("total_pages") or 1, 500) + 1)
    with cf.ThreadPoolExecutor(WORKERS) as ex:
        answers = [first, *ex.map(page, rest)]
    return [r for a in answers for r in a.get("results") or []], first.get("total_results") or 0


def films(ids, append):
    """TMDB's record of each film, by TMDB or IMDb id: {id: record}. Films TMDB doesn't have are left out."""
    def batch(some):
        raw = ask("/films", {"ids": ",".join(map(str, some)), "append": ",".join(append)})
        out = {}
        for line in (raw or b"").split(b"\n"):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except ValueError:  # cut off part-way: those films wait for tomorrow
                continue
            if row.get("m"):
                out[row["id"]] = row["m"]
        return out

    got, left = {}, list(ids)
    for size in (BATCH, 3, 2, 1):  # whatever went missing is asked for again, fewer at a time
        with cf.ThreadPoolExecutor(WORKERS) as ex:
            for part in ex.map(batch, list(R.chunks(left, size))):
                got.update(part)
        left = [i for i in left if str(i) not in got and i not in got]
        if len(left) < 5:
            break
        log(f"  {len(left)} of {len(ids)} didn't come back; asking again")
    return got


# ---------- Service names ----------

def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("+", " plus ")).strip("-")[:30].strip("-")


def service(name):
    """(key, name) for a streaming service as TMDB names it, or None to leave it out."""
    base = ENDING.sub("", (name or "").strip()).strip()
    low = base.lower()
    for pattern, key, label in STREAM:
        if pattern.search(low):
            return (key, label) if key else None
    key = slug(base)
    return (key, base) if len(key) > 1 else None


def store(name):
    low = (name or "").lower().strip()
    for pattern, label in STORE:
        if pattern.search(low):
            return label
    return (name or "").strip() or None


def offers(m):
    """{country: {"s": services it's on by subscription, "f": free, "r": rent, "b": buy}} from one TMDB record."""
    out = {}
    for cc, w in ((m.get("watch/providers") or {}).get("results") or {}).items():
        got = {"s": [], "f": [], "r": [], "b": []}
        for kind, where in (("flatrate", "s"), ("free", "f"), ("ads", "f")):
            for p in w.get(kind) or []:
                hit = service(p.get("provider_name"))
                if not hit:
                    continue
                # Prime Video and the like stay subscriptions even when TMDB files their cheaper tiers under "ads".
                to = "s" if hit[0] in PAID or hit[0] in LIBRARY else where
                if hit not in got[to]:
                    got[to].append(hit)
        got["s"] = [h for h in got["s"] if h not in got["f"]]
        for kind, where in (("rent", "r"), ("buy", "b")):
            for p in w.get(kind) or []:
                name = store(p.get("provider_name"))
                if name and name not in got[where]:
                    got[where].append(name)
        if any(got.values()):
            out[cc] = got
    return out


# ---------- One country's file ----------

def country(cc, by_film, certs, before):
    """The file for one country. by_film: {tid: offers there}. before: the last run's file, for what's new."""
    subs, free, label = collections.Counter(), collections.Counter(), {}
    for o in by_film.values():
        for where, count in (("s", subs), ("f", free)):
            for key, name in o[where]:
                count[key] += 1
                label.setdefault(key, name)
    # A service that mostly shows films free counts as free there. One that mostly doesn't lists its free films apart.
    is_free = {k for k in label if free[k] and free[k] >= subs[k] and k not in PAID and k not in LIBRARY}
    streams = {}
    for tid, o in by_film.items():
        keys = [k for k, _ in o["s"]] + [k if k in is_free else "free:" + label[k] for k, _ in o["f"]]
        streams[tid] = list(dict.fromkeys(keys))
    n = collections.Counter(k for ks in streams.values() for k in ks)
    n = collections.Counter({k: c for k, c in n.items() if c >= 3})  # a service with one or two horror films is noise
    rank = {k: i for i, k in enumerate(FIRST)}
    order = sorted(n, key=lambda k: (k in is_free or k.startswith("free:"), rank.get(k, 99), -n[k], k))
    at = {k: i for i, k in enumerate(order)}
    shops = [s for s, _ in collections.Counter(s for o in by_film.values() for s in o["r"] + o["b"]).most_common(20)]
    shop_at = {s: i for i, s in enumerate(shops)}
    row = lambda ids: ".".join(b36(i) for i in sorted(ids))
    out = {}
    for tid, o in by_film.items():
        cells = [row(at[k] for k in streams[tid] if k in at), row(shop_at[s] for s in o["r"] if s in shop_at),
                 row(shop_at[s] for s in o["b"] if s in shop_at and s not in o["r"])]
        text = "|".join(cells).rstrip("|")
        if text:
            out[tid] = text
    # New here: on a service today, and not on it last time we looked, though we had the film and the service.
    fresh = {}
    if before:
        old_keys = [s[0] for s in before.get("svc", [])]
        cutoff = (TODAY - dt.timedelta(days=NEW_DAYS)).isoformat()
        for tid, (day, key) in (before.get("n") or {}).items():
            if day >= cutoff and key in streams.get(tid, []):
                fresh[tid] = [day, key]
        for tid, ks in streams.items():
            if tid not in before.get("f", {}) or tid in fresh:
                continue
            was = {old_keys[int(i, 36)] for i in before["f"][tid].split("|")[0].split(".") if i}
            new = [k for k in ks if k in at and k in old_keys and k not in was]
            if new:
                fresh[tid] = [TODAY.isoformat(), new[0]]
    kind = lambda k: 1 if k in is_free or k.startswith("free:") else 2 if k in LIBRARY else 0
    return {"v": 1, "cc": cc, "at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "svc": [[k, label.get(k, k[5:]), kind(k), n[k]] for k in order], "shop": shops, "f": out,
            "c": {t: c for t, c in certs.items() if t in out}, "n": fresh}


# ---------- Film details ----------

US_TO_UK = {"G": "U", "PG": "PG", "PG-13": "12", "R": "15", "NC-17": "18", "X": "18", "UNRATED": None, "NR": None}
GENRE_TAGS = {878: "sci-fi", 35: "comedy", 28: "action", 36: "period", 37: "period", 10752: "period", 16: "animated", 9648: "mystery"}
KEEP_CERTS = {"GB", "US", "CA", "AU", "IE", "NZ", "DE", "FR", "ES", "IT", "NL", "SE", "DK", "NO", "FI", "BR", "MX", "IN", "PT", "PL", "JP", "ZA"}


def certificates(m):
    """{country: certificate}, the cinema release's where there are several."""
    out = {}
    for r in (m.get("release_dates") or {}).get("results") or []:
        cc = r.get("iso_3166_1")
        if cc in KEEP_CERTS:
            rows = sorted((x for x in r.get("release_dates") or [] if x.get("certification")), key=lambda x: (x.get("type") != 3, x.get("type") or 9))
            if rows and len(rows[0]["certification"]) <= 8:
                out[cc] = rows[0]["certification"].strip()
    return out


def fixed(m):
    """The parts of a TMDB record that don't change from day to day, as kept between runs."""
    crew = (m.get("credits") or {}).get("crew") or []
    year = (m.get("release_date") or "")[:4]
    return {
        "at": TODAY.isoformat(), "t": m.get("title") or "", "ot": m.get("original_title") or "", "y": int(year) if year.isdigit() else None,
        "lg": m.get("original_language") or "", "rn": m.get("runtime") or None, "d": R.short(m.get("overview"), 170),
        "g": [g["id"] for g in m.get("genres") or []], "k": [k["name"].lower() for k in (m.get("keywords") or {}).get("keywords") or []][:40],
        "co": [c["iso_3166_1"] for c in m.get("production_countries") or []][:3],
        "dir": [c["name"] for c in crew if c.get("job") == "Director"][:2],
        "imdb": m.get("imdb_id") or (m.get("external_ids") or {}).get("imdb_id") or None,
        "p": m.get("poster_path"), "c": certificates(m),
        "cast": [c["name"] for c in sorted((m.get("credits") or {}).get("cast") or [], key=lambda c: c.get("order", 99)) if c.get("name")][:6],
        "tr": trailer(m), "vid": "videos" in m,
        "rec": [r["id"] for r in (m.get("recommendations") or {}).get("results") or [] if HORROR in (r.get("genre_ids") or [])][:20],
    }


def trailer(m):
    """The YouTube id of a film's trailer: an official one if there is one, else a teaser."""
    vids = [v for v in (m.get("videos") or {}).get("results") or [] if v.get("site") == "YouTube" and v.get("type") in ("Trailer", "Teaser")
            and re.fullmatch(r"[A-Za-z0-9_-]{11}", v.get("key") or "")]
    vids.sort(key=lambda v: (v["type"] != "Trailer", not v.get("official"), v.get("published_at") or ""))
    return vids[0]["key"] if vids else None


def b36(i):
    return "0123456789abcdefghijklmnopqrstuvwxyz"[i] if i < 36 else b36(i // 36) + b36(i % 36)


def by_hand():
    films = json.loads((ROOT / "notes.json").read_text(encoding="utf-8"))["films"]
    return {(R.norm(k.rsplit("|", 1)[0]), int(k.rsplit("|", 1)[1])): v for k, v in films.items()}


NOTED = by_hand()
PITCHES = {(R.norm(c["t"]), c["y"]): c["w"] for c in json.loads((ROOT / "classics.json").read_text(encoding="utf-8"))["films"] if c.get("w")}


def enrich(rec, f):
    """What TMDB's keywords add to any film: content notes, a better guess at an unchecked gore level, and the fear
    profile (dials.py). rec is a pool film or a deep cut; f is its TMDB record as kept, or {}."""
    keys, year = f.get("k") or [], rec.get("y") or 0
    known = next((NOTED[k] for k in ((R.norm(rec["t"]), year + d) for d in (0, -1, 1)) if k in NOTED), [])
    flags = set(rec.get("fl") or []) | dials.notes(keys) | set(known)
    if flags:
        rec["fl"] = sorted(flags)
    if keys and rec.get("ge") and rec.get("g"):
        rec["g"] = dials.better_gore(rec["g"], keys)
    rec["pr"] = dials.profile(rec.get("tg") or [], rec.get("ta") or [], keys, rec.get("g"), rec.get("y"), rec.get("rn"))
    return rec


def deep_record(tid, f, wd):
    """A deep cut in the shape the page uses for its pool, minus the synopsis (lines.json) and anything empty."""
    text = " ".join([f["t"], f.get("d") or "", *f["k"]]).lower()
    known = wd.get(f.get("imdb") or "", "")
    tags, flags, splatter = set(), set(), False
    for rules, against in ((R.TXT_RULES, text), (R.WD_RULES, known)):
        for pattern, tag in rules:
            if against and re.search(pattern, against):
                if tag == "_splatter":
                    splatter = True
                elif tag.startswith("f:"):
                    flags.add(tag[2:])
                else:
                    tags.add(tag)
    tags |= {GENRE_TAGS[g] for g in f["g"] if g in GENRE_TAGS}
    if "space" in tags and not re.search(r"\bocean|at sea\b|\bboat|underwater|trawler|submarine", text):
        tags.discard("sea")  # that ship was a spaceship
    cert = f["c"].get("GB") or US_TO_UK.get((f["c"].get("US") or "").upper())
    lang = {"cn": "zh"}.get(f["lg"], f["lg"])
    rec = {
        "id": f"tmdb-{tid}", "tm": int(tid), "t": f["t"][:200], "y": f["y"], "ot": f["ot"][:200] if R.norm(f["ot"]) != R.norm(f["t"]) else None,
        "lg": lang if lang != "en" else None, "rn": f["rn"], "co": f["co"], "dir": f["dir"], "imdb": f["imdb"],
        "ta": sorted(tags), "fl": sorted(flags), "g": R.gore_estimate(cert, tags, text, splatter), "ge": 1, "tp": f["p"],
        "v": f.get("v"), "vc": f.get("vc"),
    }
    return enrich({k: v for k, v in rec.items() if v not in (None, [], "", 0)}, f)


def people(films):
    """Who's in what: names once each, then for each film the places of its first five in that list, and its trailer.
    {"p": [name…], "f": {tid: "3.1f.20|<YouTube id>"}}, places in base 36."""
    n = collections.Counter(p for f in films.values() for p in (f.get("cast") or [])[:5])
    names = [p for p, _ in n.most_common()]
    at = {p: b36(i) for i, p in enumerate(names)}
    rows = {t: (".".join(at[p] for p in (f.get("cast") or [])[:5]) + "|" + (f.get("tr") or "")).rstrip("|") for t, f in films.items()}
    return {"v": 1, "p": names, "f": {t: r for t, r in rows.items() if r}}


def fetch_posters(deep):
    """Small posters for the deep cuts, served from here like the rest (docs/p/t<id>.webp). Returns the ids we have."""
    try:
        from PIL import Image
    except ImportError:
        log("Pillow isn't installed: deep cuts keep using the site's image proxy")
        return set()
    R.POSTERS.mkdir(parents=True, exist_ok=True)

    def get(item):
        t, f = item
        out = R.POSTERS / f"t{t}.webp"
        if out.exists() and out.stat().st_size > 400:
            return t
        if not re.fullmatch(r"/[A-Za-z0-9_-]{6,64}\.(jpg|png)", f.get("p") or ""):
            return None
        try:
            req = urllib.request.Request("https://image.tmdb.org/t/p/w154" + f["p"], headers={"user-agent": R.UA})
            with urllib.request.urlopen(req, timeout=30) as resp:
                blob = resp.read()
            with Image.open(io.BytesIO(blob)) as im:
                im.convert("RGB").save(out, "WEBP", quality=68, method=4)
            return t
        except Exception:
            return None

    with cf.ThreadPoolExecutor(12) as ex:
        return {t for t in ex.map(get, deep.items()) if t}


def is_horror(f, wd, shortest=MORE_RUNTIME):
    """TMDB calls plenty of things horror. Leave out what refresh.py would: documentaries, family films, and animated
    action that Wikidata doesn't call horror."""
    known = wd.get(f.get("imdb") or "", "")
    g = set(f["g"])
    if HORROR not in g or DOCUMENTARY in g or FAMILY in g:
        return False
    if ANIMATION in g and "horror" not in known:
        return False
    return (f.get("rn") or 0) >= shortest and bool(f.get("y")) and bool(f.get("p"))


# ---------- Direct addresses, from Wikidata ----------

LINKS = {"nf": ("P1874", r"\d{5,10}"), "dp": ("P7595", r"[A-Za-z0-9-]{6,40}"), "dpb": ("P13902", r"[a-z0-9-]{10,60}"), "hulu": ("P6466", r"[A-Za-z0-9-]{6,120}"),
         "hbo": ("P8298", r"[A-Za-z0-9/:_-]{6,120}"), "pv": ("P14462", r"amzn1\.dv\.gti\.[0-9a-f-]{36}"), "atv": ("P9586", r"umc\.cmc\.[a-z0-9]{10,40}"),
         "tubi": ("P7760", r"\d{3,9}"), "kanopy": ("P7985", r"[A-Za-z0-9-]{3,120}"), "mubi": ("P7299", r"\d{1,8}"), "criterion": ("P9584", r"\d{1,6}[a-z0-9-]*"),
         "peacock": ("P11815", r"[A-Za-z0-9/-]{6,160}"), "lb": ("P6127", r"[a-z0-9-]{1,120}")}


def addresses(imdb_ids):
    """{imdb id: {service: its id for the film}} from Wikidata's statements, which anyone may use."""
    out = {}
    for batch in R.chunks(sorted(imdb_ids), 150):
        values = "VALUES ?imdb { " + " ".join(json.dumps(i) for i in batch) + " } ?film wdt:P345 ?imdb . "
        rows = R.sparql_rows("SELECT ?imdb " + " ".join(f"(SAMPLE(?{k}_) AS ?{k})" for k in LINKS) + " WHERE { " + values +
                             " ".join(f"OPTIONAL {{ ?film wdt:{p} ?{k}_ }}" for k, (p, _) in LINKS.items()) + " } GROUP BY ?imdb")
        for b in rows or []:
            got = {k: b[k]["value"] for k, (_, ok) in LINKS.items() if k in b and re.fullmatch(ok, b[k]["value"])}
            if got:
                out[b["imdb"]["value"]] = got
        time.sleep(1)
    return out


# ---------- What the Worker needs for alerts ----------

def alerts(pool, page_id, places):
    """docs/alerts/<CC>.json: what's leaving in the next week (only the UK's data has dates) and what has just arrived, by
    film. Small, because the Worker reads it every hour (worker/push.js)."""
    out = DOCS / "alerts"
    out.mkdir(exist_ok=True)
    soon, since = (TODAY + dt.timedelta(days=8)).isoformat(), (TODAY - dt.timedelta(days=4)).isoformat()
    for cc in places:
        where = json.loads((WHERE / f"{cc}.json").read_text(encoding="utf-8"))
        names = {s[0]: s[1] for s in where["svc"]}
        news = {"new": {page_id[t]: [key, day] for t, (day, key) in where["n"].items() if t in page_id and day >= since}}
        if cc == HOME:
            names, leave, fresh = {}, {}, {}
            for f in pool:
                going = [[o[0], o[2]] for o in f.get("o") or [] if len(o) > 2 and o[2] and o[2] <= soon]
                if going:
                    leave[f["id"]] = going
                    stay = [o[0] for o in f["o"] if not (len(o) > 2 and o[2] and o[2] <= soon)]
                    if stay:
                        leave[f["id"]].append(["*", stay])
                if f.get("nw") and f["nw"][0] >= since:
                    fresh[f["id"]] = [f["nw"][1], f["nw"][0]]
            news = {"leave": leave, "new": fresh}
        used = {v[0] for v in news["new"].values()}
        write(out / f"{cc}.json", {"names": {k: n for k, n in names.items() if k in used}, **news})


# ---------- Main ----------

def load_state():
    try:
        with gzip.open(STATE, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, json.JSONDecodeError, EOFError):
        return {}


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def save(state):
    STATE.parent.mkdir(exist_ok=True)
    with gzip.open(STATE, "wt", encoding="utf-8", compresslevel=6) as fh:
        json.dump(state, fh, ensure_ascii=False, separators=(",", ":"))


def stale(day, days):
    return not day or day < (TODAY - dt.timedelta(days=days)).isoformat()


def main():
    data = json.loads((DOCS / "data.json").read_text(encoding="utf-8"))
    pool = data["films"]
    state = load_state()
    known, tid_of, wiki, links = state.get("films") or {}, state.get("tid") or {}, state.get("wiki") or {}, state.get("links") or {}
    if not os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL"):
        log("Not a workflow run, so TMDB can't be asked. Keeping whatever is in docs/where.")
        return 0

    # 1. Which films: everything in the pool, plus the deep cuts. The full list of those is a weekly job; new releases
    #    and whatever's popular are looked at every night.
    found, total = {}, state.get("total") or 0
    by_votes = {"sort_by": "vote_count.desc", "vote_count.gte": MORE_VOTES}
    if stale(state.get("listed"), 7) or not state.get("deep"):
        rows, _ = discover(500, **by_votes)
        if len(rows) > 3000:
            found = {str(r["id"]): r for r in rows}
            state["listed"] = TODAY.isoformat()
            state.pop("vault", None)
    else:
        found = {t: None for t in state["deep"]}
        for extra in ({"primary_release_date.gte": (TODAY - dt.timedelta(days=500)).isoformat(), **by_votes}, {"sort_by": "popularity.desc", "vote_count.gte": MORE_VOTES}):
            rows, _ = discover(15, **extra)
            found.update({str(r["id"]): r for r in rows})
    _, count = discover(1, sort_by="popularity.desc")
    total = count or total
    if not found and not known:
        log("TMDB unreachable and nothing saved; leaving the other countries as they are.")
        return 0
    wanted = [t for t, r in found.items() if not r or (r.get("vote_average") or 0) >= MORE_SCORE and not {DOCUMENTARY, FAMILY} & set(r.get("genre_ids") or [])]
    log(f"TMDB: {len(found)} horror films with {MORE_VOTES}+ votes, {len(wanted)} worth a look")
    if not state.get("vault"):
        # TMDB lists 10,000 films a question at most, so ask in two halves.
        rows = []
        for when in ({"primary_release_date.lte": "2011-12-31"}, {"primary_release_date.gte": "2012-01-01"}):
            rows += discover(400, sort_by="vote_count.desc", **{"vote_count.gte": VAULT_VOTES, "vote_count.lte": MORE_VOTES - 1}, **when)[0]
        rows.sort(key=lambda r: -(r.get("vote_count") or 0))
        state["vault"] = list(dict.fromkeys(str(r["id"]) for r in rows if (r.get("vote_average") or 0) >= VAULT_SCORE and r.get("poster_path") and r.get("overview")
                                            and not {DOCUMENTARY, FAMILY} & set(r.get("genre_ids") or [])))[:VAULT_MAX]
        log(f"The vault: {len(state['vault'])} of {len(rows)} worth a look")
    quiet = set(state["vault"]) - set(wanted)

    # 2. Where everything streams tonight, and the fixed details of films we haven't seen lately.
    imdb_ids = [f["imdb"] for f in pool if f.get("imdb")]
    fixed_parts = ["release_dates", "keywords", "credits", "external_ids", "recommendations", "videos"]
    pool_ids = {tid_of.get(i) or i for i in imdb_ids}
    every = pool_ids | set(wanted) | quiet
    old = {i for i in every if stale((known.get(i) or {}).get("at"), DETAILS_DAYS) or not known[i].get("vid")}
    started = time.time()
    where, seen, by_name = {}, set(), {}
    for ids, parts in ((sorted(old), ["watch/providers", *fixed_parts]), (sorted(every - old), ["watch/providers"])):
        for asked, m in films(ids, parts).items():
            tid = str(m["id"])
            if asked.startswith("tt"):
                tid_of[asked] = tid
            if len(parts) > 1:
                known[tid] = fixed(m)
            if tid in known:
                known[tid].update(v=round(m.get("vote_average") or 0, 1), vc=m.get("vote_count") or 0)
            where[tid] = offers(m)
            seen.add(tid)
    log(f"Looked up {len(seen)} of {len(every)} films in {time.time() - started:.0f}s ({len(old)} in full)")
    if len(seen) < 0.6 * len(every):
        log("Too many lookups failed to trust; keeping the last run's files, and what did arrive for next time.")
        save({**state, "films": known})
        return 0

    # 3. Which of them are deep cuts: horror by our own reading, and not in the pool already.
    in_pool = {tid_of[i] for i in imdb_ids if i in tid_of}
    # A pool film TMDB doesn't know by its IMDb id (JustWatch has a few wrong) is matched by title and year instead.
    named = {}
    for t in wanted:
        if t in known and known[t].get("y"):
            named.setdefault((R.norm(known[t]["t"]), known[t]["y"]), t)
    for f in pool:
        if tid_of.get(f.get("imdb") or "") or not f.get("y"):
            continue
        t = next((named[k] for k in ((R.norm(n), f["y"] + d) for n in (f["t"], f.get("ot")) if n for d in (0, 1, -1)) if k in named and named[k] not in in_pool), None)
        if t:
            in_pool.add(t)
            by_name[f["id"]] = t
            if known[t].get("imdb"):
                f["imdb"] = known[t]["imdb"]
    log(f"Matched by title: {len(by_name)}")
    pool_imdb = {f["imdb"] for f in pool if f.get("imdb")}
    cand = {t: known[t] for t in wanted if t in known and t not in in_pool and known[t].get("imdb") not in pool_imdb}
    ask_wiki = {f["imdb"] for f in cand.values() if f.get("imdb")}
    if stale(state.get("wikied"), WIKI_DAYS) or len(ask_wiki - set(wiki)) > 400:
        text, _ = R.wikidata(ask_wiki)
        if text:
            wiki = text
            state["wikied"] = TODAY.isoformat()
    elif ask_wiki - set(wiki):
        wiki.update(R.wikidata(ask_wiki - set(wiki))[0])
    deep = {t: f for t, f in cand.items() if is_horror(f, wiki)}
    log(f"Deep cuts: {len(deep)} of {len(cand)}")
    deep_imdb = {f["imdb"] for f in deep.values() if f.get("imdb")}
    vault = {t: known[t] for t in quiet if t in known and t not in in_pool and t not in deep and known[t].get("imdb") not in pool_imdb | deep_imdb
             and known[t].get("d") and is_horror(known[t], wiki, VAULT_RUNTIME)}
    log(f"The vault: {len(vault)} of {len(quiet)}. Films in all: {len(pool) + len(deep) + len(vault)}")

    # 4. The pool with TMDB ids, for matching films to countries.
    tid = {f["id"]: tid_of[f["imdb"]] for f in pool if f.get("imdb") in tid_of} | by_name
    for f in pool:
        if f["id"] in tid:
            f["tid"] = int(tid[f["id"]])
        enrich(f, known.get(tid.get(f["id"]), {}))
        if not f.get("w"):  # what we've written about well-known films, for the app as well as their pages
            line = next((PITCHES[k] for k in ((R.norm(f["t"]), (f.get("y") or 0) + d) for d in (0, -1, 1)) if k in PITCHES), None)
            if line:
                f["w"] = line
    checked = data.get("checked")
    (DOCS / "data.json").write_text('{"v":2,"checked":"' + str(checked) + '","source":"JustWatch UK, Wikidata","films":[\n' +
                                    ",\n".join(json.dumps(f, ensure_ascii=False, separators=(",", ":")) for f in pool) + "\n]}\n", encoding="utf-8")
    uk_only = {"o", "rent", "buy", "nw", "jw", "cin", "ce", "pop", "ls", "_k"}
    write(DOCS / "pool.json", {"v": 2, "checked": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "source": "TMDB, JustWatch, Wikidata",
                               "films": [{**{k: v for k, v in f.items() if k not in uk_only}, "o": []} for f in pool]})
    pictured = fetch_posters(deep)
    log(f"Deep cut posters: {len(pictured)} of {len(deep)}")
    page_id = {t: i for i, t in tid.items()} | {t: f"tmdb-{t}" for t in deep}
    more, lines = [], {}
    for t, f in sorted(deep.items(), key=lambda kv: -(kv[1].get("vc") or 0)):
        r = deep_record(t, f, wiki)
        sim = [page_id[str(x)] for x in f["rec"] if str(x) in page_id][:8]
        if sim:
            r["sim"] = sim
        if t in pictured:
            r["pp"] = 1
        more.append(r)
        if f.get("d"):
            lines[r["id"]] = f["d"]
    write(DOCS / "more.json", {"v": 1, "total": total, "films": more})
    write(DOCS / "lines.json", lines)
    write(DOCS / "vault.json", {"v": 1, "films": [deep_record(t, f, wiki) for t, f in sorted(vault.items(), key=lambda kv: -(kv[1].get("vc") or 0))]})
    write(DOCS / "people.json", people({t: known[t] for t in in_pool | set(deep) | set(vault) if t in known}))

    # 5. A file per country.
    here = in_pool | set(deep) | set(vault)
    by_cc = collections.defaultdict(dict)
    for t in here & set(where):
        for cc, o in where[t].items():
            by_cc[cc][t] = o
    index, before_dir = [], {p.stem: p for p in WHERE.glob("??.json")}
    kept = set()
    for cc, films_there in sorted(by_cc.items()):
        streaming = sum(1 for t, o in films_there.items() if t not in vault and (o["s"] or o["f"]))
        if streaming < MIN_FILMS:
            continue
        before = json.loads(before_dir[cc].read_text(encoding="utf-8")) if cc in before_dir else None
        certs = {t: known[t]["c"][cc] for t in films_there if t in known and cc in known[t].get("c", {})}
        whole = country(cc, films_there, certs, before)
        # The vault's rows go in a file of their own, read with the vault, so nobody waits for them.
        write(WHERE / f"{cc}-v.json", {part: {t: x for t, x in whole[part].items() if t in vault} for part in ("f", "c")})
        for part in ("f", "c", "n"):
            whole[part] = {t: x for t, x in whole[part].items() if t not in vault}
        write(WHERE / f"{cc}.json", whole)
        index.append([cc, streaming])
        kept.add(cc)
    for cc, p in before_dir.items():
        if cc not in kept:
            p.unlink()
            (WHERE / f"{cc}-v.json").unlink(missing_ok=True)
    write(WHERE / "index.json", {"v": 1, "countries": sorted(index, key=lambda r: -r[1])})
    alerts(pool, page_id, kept)
    log(f"Countries: {len(index)}. Most films: " + ", ".join(f"{cc} {n}" for cc, n in sorted(index, key=lambda r: -r[1])[:12]))

    # 6. Direct addresses.
    all_imdb = pool_imdb | {f["imdb"] for f in deep.values() if f.get("imdb")}
    if stale(state.get("linked"), WIKI_DAYS) or len(all_imdb - set(state.get("asked") or [])) > 300:
        got = addresses(all_imdb)
        if got:
            links = got
            state["linked"], state["asked"] = TODAY.isoformat(), sorted(all_imdb)
    of = {i: t for i, t in tid_of.items()} | {f["imdb"]: t for t, f in deep.items() if f.get("imdb")}
    write(DOCS / "links.json", {of[i]: v for i, v in sorted(links.items()) if i in of})
    log("Direct addresses: " + ", ".join(f"{k} {sum(1 for v in links.values() if k in v)}" for k in LINKS))

    live = in_pool | set(deep) | set(wanted) | quiet
    state.update(films={t: f for t, f in known.items() if t in live}, tid={i: t for i, t in tid_of.items() if i in pool_imdb},
                 wiki=wiki, links=links, deep=sorted(wanted), total=total)
    save(state)
    size = lambda p: len(gzip.compress(p.read_bytes(), 6)) // 1024
    log("Sizes, compressed: " + ", ".join(f"{p.name} {size(p)}KB" for p in [DOCS / n for n in ("data.json", "pool.json", "more.json", "lines.json", "links.json", "vault.json", "people.json")] +
                                          [WHERE / f"{cc}.json" for cc in ("US", "GB", "DE") if cc in kept]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
