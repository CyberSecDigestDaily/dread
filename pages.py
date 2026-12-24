#!/usr/bin/env python3
"""Build the Dread List's public pages: one page per film (docs/film/<id>.html), the themed lists (docs/lists.html and
docs/lists/<slug>.html), the ranked and streaming pages (catalogue.py), the guides (guides.py), docs/sitemap.xml, and the
pictures shown when a page is shared (docs/og/*.jpg).

Run after refresh.py, in the same workflow. Everything it writes is generated, so none of it is committed (.gitignore);
it goes straight to the deploy branch. The app at / doesn't depend on any of it.

What's on these pages is ours or plain fact: hand-written pitches (films.json, classics.json), tags, gore levels, fear
profiles, content notes, title, year, director, country, running time and certificate, plus synopses, scores and streaming
data from TMDB, with the credit TMDB asks for. Nothing from our own JustWatch feed. The Worker (worker/pages.js) adds
where each film streams as its page is served. Films with a hand-written pitch, and well-known ones, are offered to search
engines; the rest exist so that a shared link has a title and picture, and are marked noindex.

Python standard library, plus Pillow for the pictures (skipped if it isn't installed)."""
import datetime
import html
import json
import math
import pathlib
import re
import shutil
import sys
import unicodedata
import urllib.parse

import catalogue
import guides

ROOT = pathlib.Path(__file__).resolve().parent
DOCS = ROOT / "docs"
SITE = "https://dreadlist.co.uk"

TAGS = {"found-footage": "Found footage", "liminal": "Liminal", "claustrophobic": "Claustrophobic", "isolation": "Isolation",
        "creature": "Creatures", "body-horror": "Body horror", "paranoia": "Paranoia", "outbreak": "Outbreaks", "ghost": "Ghosts",
        "possession": "Possession", "occult": "Occult", "folk": "Folk horror", "cult": "Cults", "religious": "Religious",
        "witch": "Witches", "vampire": "Vampires", "cosmic": "Cosmic", "sci-fi": "Sci-fi", "space": "Space", "sea": "At sea",
        "period": "Period", "slasher": "Slashers", "home-invasion": "Home invasion", "psychological": "Psychological",
        "survival": "Survival", "comedy": "Comedy", "action": "Action", "anthology": "Anthology", "mystery": "Mystery",
        "grief": "Grief", "slow-burn": "Slow burn", "practical-fx": "Practical effects", "bleak": "Bleak", "jumpy": "Jump scares",
        "animated": "Animated"}
FLAGS = {"spiders": "spiders", "snakes": "snakes", "clowns": "clowns", "animal-harm": "harm to animals", "child-harm": "harm to children",
         "sexual-violence": "sexual violence", "self-injury": "self-harm or suicide", "torture": "torture", "cannibalism": "cannibalism"}
DIALS = ["Dread", "Jump scares", "Gore", "Weird", "Bleak", "Fun", "Pace"]
KNOWN_VOTES = 1500  # films this well known get a page search engines can list, even without a pitch of ours
GORE = {"L": ("Low", "Little or no blood."), "M": ("Medium", "Some blood and injury."), "H": ("High", "Bloody and violent."),
        "X": ("Extreme", "Graphic, and plenty of it."), "U": ("Not checked yet", "")}
COUNTRY = {"US": "USA", "GB": "UK", "IE": "Ireland", "CA": "Canada", "AU": "Australia", "NZ": "New Zealand", "KR": "South Korea",
           "JP": "Japan", "CN": "China", "HK": "Hong Kong", "TW": "Taiwan", "TH": "Thailand", "ID": "Indonesia", "PH": "Philippines",
           "MY": "Malaysia", "IN": "India", "FR": "France", "BE": "Belgium", "ES": "Spain", "IT": "Italy", "DE": "Germany",
           "AT": "Austria", "CH": "Switzerland", "NL": "Netherlands", "NO": "Norway", "SE": "Sweden", "DK": "Denmark", "FI": "Finland",
           "IS": "Iceland", "PL": "Poland", "CZ": "Czechia", "HU": "Hungary", "RU": "Russia", "UA": "Ukraine", "TR": "Turkey",
           "MX": "Mexico", "AR": "Argentina", "BR": "Brazil", "CL": "Chile", "CO": "Colombia", "UY": "Uruguay", "ZA": "South Africa",
           "LU": "Luxembourg", "GR": "Greece", "PT": "Portugal", "IL": "Israel", "IR": "Iran", "JO": "Jordan", "QA": "Qatar"}
LANG = {"ko": "Korean", "ja": "Japanese", "es": "Spanish", "fr": "French", "it": "Italian", "de": "German", "zh": "Chinese",
        "th": "Thai", "id": "Indonesian", "sv": "Swedish", "no": "Norwegian", "da": "Danish", "fi": "Finnish", "is": "Icelandic",
        "hi": "Hindi", "pt": "Portuguese", "ru": "Russian", "pl": "Polish", "nl": "Dutch", "cs": "Czech", "hu": "Hungarian",
        "tr": "Turkish", "fa": "Persian", "he": "Hebrew", "ga": "Irish", "eu": "Basque", "ca": "Catalan", "uk": "Ukrainian",
        "yue": "Cantonese", "tl": "Filipino", "ms": "Malay", "vi": "Vietnamese", "jv": "Javanese", "af": "Afrikaans"}

# The lists. tag: films with that tag; pick: any other test; like: films closest to one film, by title and year, after
# any that a person would name first.
LISTS = [
    dict(slug="found-footage-horror", nav="Found footage", tag="found-footage", h="Found footage horror films worth watching",
         intro="Found footage lives or dies on whether you believe someone would keep filming. These all clear that bar, from the "
               "tent in the woods that started it to Taiwanese curses, haunted livestreams and one very convincing fake BBC broadcast."),
    dict(slug="folk-horror", nav="Folk horror", tag="folk", h="The best folk horror films",
         intro="Old beliefs, older landscapes, and outsiders who should have read the room. Folk horror runs from The Wicker Man to "
               "Korean shamans, Indonesian villages and the Irish edgelands."),
    dict(slug="liminal-horror", nav="Liminal horror", tag="liminal", h="Liminal horror films, for anyone lost in the Backrooms",
         intro="Empty corridors, loops, and places that look right and aren’t. Liminal horror was a feeling long before the "
               "Backrooms gave it a name. Here’s where to go once those yellow rooms have you."),
    dict(slug="claustrophobic-horror", nav="Claustrophobic", tag="claustrophobic", h="Claustrophobic horror films",
         intro="Caves, bunkers, morgues and tower blocks under quarantine. These are the films that make you check where the door is."),
    dict(slug="body-horror", nav="Body horror", tag="body-horror", h="The best body horror films",
         intro="Bodies that change, open up or stop doing as they’re told. From David Cronenberg’s telepod to a Norwegian "
               "stepsister with a dream, this is horror you feel in your own skin."),
    dict(slug="monster-films", nav="Monsters", tag="creature", h="The best monster and creature horror films",
         intro="Monsters you can see, or very nearly see, with a soft spot for the ones somebody built by hand. Big, small, "
               "underwater, underground and occasionally Norwegian."),
    dict(slug="isolation-horror", nav="Isolation", tag="isolation", h="Isolation horror: cut off, snowed in, stranded",
         intro="An Antarctic base, a lighthouse, a cabin with no signal. Isolation horror takes the help away first and brings the "
               "threat in second."),
    dict(slug="cosmic-horror", nav="Cosmic horror", tag="cosmic", h="The best cosmic horror films",
         intro="Something vast, old and not remotely interested in you. Cosmic horror is hard to film, because the point is what "
               "can’t be shown. These get closest."),
    dict(slug="horror-at-sea", nav="At sea", tag="sea", h="Horror films set at sea",
         intro="No signal, no neighbours and a very long way down. Trawlers, drilling rigs, ghost ships and one famous shark."),
    dict(slug="low-gore-horror", nav="Low gore", pick=lambda f: f["g"] == "L", h="Scary films without the gore",
         intro="Proper scares, very little blood. Every film here is marked low gore, so dread, atmosphere and the odd jump do the "
               "work. A good place to start if splatter isn’t your thing."),
    dict(slug="slow-burn-horror", nav="Slow burn", tag="slow-burn", h="The best slow-burn horror films",
         intro="Films that take their time and make you pay for it. Give them a dark room and no phone, and the last half hour "
               "will do the rest."),
    dict(slug="ghost-films", nav="Ghosts", tag="ghost", h="The best ghost films",
         intro="Things that won’t leave, and people who can’t let them. Haunted houses, cursed tapes, and a few films that break "
               "your heart while they’re at it."),
    dict(slug="possession-films", nav="Possession", tag="possession", h="The best possession horror films",
         intro="Something else is driving. Priests, shamans, mediums and a couple of very bad ideas involving an embalmed hand."),
    dict(slug="zombie-and-outbreak-films", nav="Zombies", tag="outbreak", h="The best zombie and outbreak films",
         intro="Infections, sieges and the end of the world, from the farmhouse that started it all to Korean trains, Paris "
               "rooftops and London with nobody in it."),
    dict(slug="horror-comedies", nav="Horror comedy", tag="comedy", h="Horror comedies that are still scary",
         intro="Funny because they take the horror seriously. Nothing here winks so hard that the scares stop working."),
    dict(slug="cult-horror", nav="Cults", tag="cult", h="Horror films about cults",
         intro="The locals are friendly, the food is good, and nobody will say what the festival is for. Films about people who "
               "believe something terrible together."),
    dict(slug="slashers", nav="Slashers", tag="slasher", h="The slashers worth your time",
         intro="Masks, last survivors and a body count. The ones that wrote the rules, the ones that broke them, and a few that are "
               "simply very good at it."),
    dict(slug="space-horror", nav="Space horror", tag="space", h="The best space horror films",
         intro="The nearest help is years away. Derelict ships, bad signals and things that came aboard."),
    dict(slug="vampire-films", nav="Vampires", tag="vampire", h="The best vampire films",
         intro="From candlelit castles to a shared house in Wellington. Vampires with bite, style, or an argument about the washing-up."),
    dict(slug="horror-under-90-minutes", nav="Under 90 minutes", pick=lambda f: 0 < (f.get("rn") or 0) <= 90,
         h="Horror films under 90 minutes",
         intro="In by nine, done by half ten. Every film here runs to 90 minutes or less, because horror is usually better when it "
               "doesn’t hang about."),
    dict(slug="subtitled-horror", nav="Subtitled", pick=lambda f: bool(f.get("lg")), h="The best horror films not in English",
         intro="A good share of the best horror of the last thirty years has subtitles. Korean, Indonesian, Spanish, Japanese, "
               "French, Norwegian and more, picked for the ones that travel."),
    dict(slug="christmas-horror", nav="Christmas", pick=lambda f: bool(f.get("xmas")), h="Christmas horror films",
         intro="Snow, relatives, and something in the chimney. Christmas horror for when the washing-up’s done and the children "
               "are in bed."),
    dict(slug="new-horror-2026", nav="New in 2026", pick=lambda f: f.get("y") == 2026, h="The best new horror films of 2026",
         intro="The horror of 2026, picked rather than listed: big studio returns, festival finds, and a few small films that "
               "deserve more noise."),
    dict(slug="films-like-the-thing", nav="Like The Thing", like=("The Thing", 1982), h="Films like The Thing",
         first=[("Sea Fever", 2020), ("Black Mountain Side", 2016), ("Alien", 1979), ("The Fly", 1986), ("Splinter", 2008),
                ("The Void", 2016), ("Annihilation", 2018), ("Loop Track", 2023), ("The Cycle", 2026), ("Isolation", 2005),
                ("Color Out of Space", 2020), ("In the Mouth of Madness", 1995)],
         intro="The Thing runs on a crew cut off from help, a creature hiding in plain sight, nobody to trust, and effects you "
               "could touch. These share the most of that."),
    dict(slug="films-like-rec", nav="Like [REC]", like=("[REC]", 2007), h="Films like [REC]",
         intro="Handheld panic, a sealed building, something infectious inside. If [REC] is your idea of a good time, start at the top."),
    dict(slug="films-like-the-descent", nav="Like The Descent", like=("The Descent", 2005), h="Films like The Descent",
         first=[("The Deep Dark", 2023), ("As Above, So Below", 2014), ("Crawl", 2019), ("Underwater", 2020)],
         intro="Dark, wet, too tight to turn round in, and not empty. These get both halves right: the squeeze, then what’s waiting "
               "on the other side of it."),
    dict(slug="films-like-hereditary", nav="Like Hereditary", like=("Hereditary", 2018), h="Films like Hereditary",
         intro="Grief that curdles, a family with something in it, and dread that builds for an hour before it breaks."),
    dict(slug="films-like-midsommar", nav="Like Midsommar", like=("Midsommar", 2019), h="Films like Midsommar",
         first=[("The Wicker Man", 1973), ("Apostle", 2018), ("The Ritual", 2017), ("Kill List", 2011)],
         intro="Bright fields, smiling strangers, old customs. Folk horror and cults for anyone who finished Midsommar and still "
               "fancied the trip."),
    dict(slug="films-like-the-witch", nav="Like The Witch", like=("The Witch", 2015), h="Films like The Witch",
         first=[("The Lighthouse", 2019), ("You Are Not My Mother", 2022), ("The Damned", 2025), ("Impetigore", 2019)],
         intro="Period detail you can smell, faith under pressure, and something in the trees."),
    dict(slug="films-like-backrooms", nav="Like Backrooms", like=("Backrooms", 2026), h="Films like Backrooms",
         intro="Endless rooms, loops, and places that shouldn’t be there. What to watch once Backrooms has you checking the basement."),
    dict(slug="films-like-late-night-with-the-devil", nav="Like Late Night with the Devil", like=("Late Night with the Devil", 2024),
         h="Films like Late Night with the Devil",
         first=[("Ghostwatch", 1992), ("WNUF Halloween Special", 2013), ("Incantation", 2022)],
         intro="Fake broadcasts, cursed tapes and demons with good timing, for anyone who loved the format as much as the fright."),
    dict(slug="films-like-alien", nav="Like Alien", like=("Alien", 1979), h="Films like Alien",
         intro="Small crew, dark ship, something aboard. These know that the corridor is the scary part."),
    dict(slug="films-like-as-above-so-below", nav="Like As Above, So Below", like=("As Above, So Below", 2014),
         h="Films like As Above, So Below", intro="Underground, on camera, and getting less possible by the minute."),
]
LIST_MAX, LIST_MIN = 25, 7
PEOPLE = {}  # actors and directors with a page of their own: {name: path}


def esc(s):
    return html.escape(str(s if s is not None else ""), quote=True)


def fold(s):
    s = unicodedata.normalize("NFKD", (s or "").replace("’", "'").replace("'", "")).lower()
    return re.sub(r"[^a-z0-9]+", " ", "".join(c for c in s if not unicodedata.combining(c))).strip()


def runtime(m):
    return f"{m // 60}h {m % 60:02d}m" if m and m >= 60 else f"{m}m" if m else ""


def cut(text, limit):
    if len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(",;:.") + "…"


# ---------- Films ----------

def load():
    data = json.loads((DOCS / "data.json").read_text(encoding="utf-8"))
    films = [f for f in data["films"] if f.get("id") and f.get("t") and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,79}", f["id"])]
    index = {}
    for f in films:
        for n in (f["t"], f.get("ot"), f.get("aka")):
            if n and f.get("y"):
                index.setdefault((fold(n), f["y"]), f)

    def find(title, year):
        return next((index[(fold(title), year + d)] for d in (0, -1, 1) if (fold(title), year + d) in index), None)

    for c in json.loads((ROOT / "classics.json").read_text(encoding="utf-8"))["films"]:
        f = find(c["t"], c["y"])
        if not f:
            print(f"  classics.json: {c['t']} ({c['y']}) isn't in the pool", file=sys.stderr)
            continue
        for k in ("w", "tg", "fl", "xmas"):
            if c.get(k):
                f[k] = c[k]
        if c.get("g"):
            f["g"], f["ge"] = c["g"], 0
    for f in films:
        # Hand-picked films set at Christmas say so in their pitch (and some only come out then).
        if f.get("w") and re.search(r"\bchristmas\b", (f["w"] + " " + f["t"]).lower()) and "arrives" not in f["w"]:
            f["xmas"] = 1
        f["feats"] = features(f)
    return data, films, find


def features(f):
    out = {}
    for i, t in enumerate(f.get("tg") or []):
        out["t:" + t] = 1.0 if i < 3 else 0.8
    for t in f.get("ta") or []:
        out.setdefault("t:" + t, 0.45)
    for d in (f.get("dir") or [])[:2]:
        out["d:" + d] = 0.35
    if f.get("y"):
        out["e:" + ("old" if f["y"] < 1990 else "mid" if f["y"] < 2010 else "new")] = 0.25
    return out


def quality(f):
    clamp = lambda v, a, b: max(a, min(b, v))
    q = 0.0
    if isinstance(f.get("im"), (int, float)):
        q += 0.35 * clamp((f["im"] - 6.3) / 0.8, -2, 2) * min(1, (f.get("iv") or 0) / 6000 + 0.4)
    if isinstance(f.get("rt"), (int, float)):
        q += 0.2 * clamp((f["rt"] - 75) / 20, -2, 1.5)
    return q + (0.35 if f.get("p") else 0)


def similar(f, pool, idf, n):
    """Closest films by shared tags, rare tags counting for more, with director and era as tie-breakers."""
    a = f["feats"]
    norm = lambda v: math.sqrt(sum((w * idf.get(k, 1)) ** 2 for k, w in v.items())) or 1
    na, out = norm(a), []
    for g in pool:
        if g is f or g["id"] == f["id"]:
            continue
        shared = sum(w * a[k] * idf.get(k, 1) ** 2 for k, w in g["feats"].items() if k in a)
        if shared:
            out.append((shared / (na * norm(g["feats"])) + 0.06 * quality(g), g))
    out.sort(key=lambda x: -x[0])
    return [g for _, g in out[:n]]


# ---------- HTML ----------

def crumbs(*steps):
    """Where a page sits, for search engines: (path, name) from the top down."""
    return {"@context": "https://schema.org", "@type": "BreadcrumbList",
            "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": n, "item": SITE + p} for i, (p, n) in enumerate(steps)]}


def page(title, desc, path, body, *, index=True, image="/og.png", kind="website", ld=None):
    robots = "" if index else '<meta name="robots" content="noindex, follow">\n'
    data = f'<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False).replace("<", chr(92) + "u003c")}</script>\n' if ld else ""
    return f"""<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
{robots}<link rel="canonical" href="{SITE}{path}">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#12110C" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#E9E0AF" media="(prefers-color-scheme: light)">
<meta property="og:site_name" content="Dread List">
<meta property="og:type" content="{kind}">
<meta property="og:title" content="{esc(title.split(" | ")[0])}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{SITE}{path}">
<meta property="og:image" content="{SITE}{image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="en_GB">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/style.css">
{data}</head>
<body class="page pub">
<header class="top"><div class="top-in"><a class="brand" href="/"><i class="rec" aria-hidden="true"></i><span>Dread List</span></a>
<nav class="pnav" aria-label="Site"><a href="/lists">Lists</a><a href="/streaming">Streaming</a><a href="/directors">Directors</a><a href="/actors">Actors</a><a href="/guides">Guides</a></nav>
<a class="btn" href="/#for">Open the app</a></div></header>
<main>
{body}
</main>
<footer class="foot">
<p>The Dread List learns your taste in horror and shows you where each film streams tonight, wherever you are. Free, no ads, no tracking.</p>
<p><a href="/lists">All lists</a> · <a href="/streaming">By streaming service</a> · <a href="/directors">Directors</a> · <a href="/actors">Actors</a> · <a href="/guides">Guides</a> · <a href="/about">About</a> · <a href="/privacy">Privacy</a></p>
<p class="tmdb">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
</footer>
</body>
</html>
"""


def poster(f, cls, w, h, lazy=True):
    if f.get("pp") and f.get("tm"):
        return f'<img class="{cls}" src="/p/t{int(f["tm"])}.webp" alt="" width="{w}" height="{h}"{" loading=lazy" if lazy else ""} decoding="async">'
    if f.get("px") and re.fullmatch(r"[a-z]{1,4}\d{1,12}", str(f.get("jid") or "")):
        return f'<img class="{cls}" src="/p/{f["jid"]}.webp" alt="" width="{w}" height="{h}"{" loading=lazy" if lazy else ""} decoding="async">'
    return f'<span class="{cls} blank" aria-hidden="true">?</span>'


def facts(f, long=False):
    d = f.get("dir") or []
    bits = [("Directed by " if long else "") + " and ".join(d[:2])] if d else []
    if long and f.get("co"):
        bits.append(", ".join(COUNTRY.get(c, c) for c in f["co"][:3]))
    if f.get("rn"):
        bits.append(runtime(f["rn"]))
    if f.get("lg"):
        bits.append((LANG.get(f["lg"]) or "Not in English") + (", subtitled" if long else ""))
    if long and f.get("ce"):
        bits.append(f"Certificate {f['ce']}")
    if not long and f.get("g") in "LMHX":
        bits.append(f"{GORE[f['g']][0]} gore")
    return " · ".join(esc(b) for b in bits)


def item(f, n=None, level="h2"):
    num = f'<span class="lp-n" aria-hidden="true">{n:02d}</span>' if n else ""
    return (f'<li>{num}<a class="lp-p" href="/film/{f["id"]}" tabindex="-1" aria-hidden="true">{poster(f, "lp-img", 74, 105)}</a>'
            f'<div><{level}><a href="/film/{f["id"]}">{esc(f["t"])}</a> <span class="yr">{f.get("y") or ""}</span></{level}>'
            f'<p class="lp-f">{facts(f)}</p>' + (f'<p>{esc(line(f))}</p>' if line(f) else "") + "</div></li>")


def line(f):
    """What a film is about, in a line or two: our pitch, else TMDB's synopsis cut short."""
    return f.get("w") or cut(f.get("td") or "", 170)


def summary(f):
    """A line for films with no hand-written pitch: what it is, from plain facts."""
    tags = [TAGS[t].lower() for t in (f.get("tg") or f.get("ta") or [])[:3] if t in TAGS]
    who = f" from {f['dir'][0]}" if f.get("dir") else ""
    return f"{f.get('y') or ''} horror{who}".strip().capitalize() + (f": {', '.join(tags)}." if tags else ".")


def film_page(f, lists_for, sims, og, on=()):
    path, pitch = f"/film/{f['id']}", f.get("w")
    title = f"{f['t']} ({f['y']})" if f.get("y") else f["t"]
    crumb = lists_for[0] if lists_for else None
    tags = "".join(f'<li><a href="/lists/{TAG_LIST[t]}">{esc(TAGS[t])}</a></li>' if t in TAG_LIST else f"<li>{esc(TAGS[t])}</li>"
                   for t in (f.get("tg") or f.get("ta") or []) if t in TAGS)
    g, gtext = GORE.get(f.get("g") or "M", GORE["M"])
    flags = [FLAGS[x] for x in f.get("fl") or [] if x in FLAGS]
    imdb = f.get("imdb") if re.fullmatch(r"tt\d{5,10}", str(f.get("imdb") or "")) else ""
    rows = [f'<dt>Gore</dt><dd><b class="g-{esc(f.get("g") or "M")}">{g}.</b> {gtext}{" Estimated from its certificate, synopsis and keywords." if f.get("ge") else ""}</dd>']
    dog = f'<a href="https://www.doesthedogdie.com/search?q={urllib.parse.quote(f["t"])}" rel="noopener nofollow">Does the Dog Die</a>'
    rows.append(f"<dt>Worth knowing</dt><dd>Contains {esc(', '.join(flags[:-1]) + ' and ' + flags[-1] if len(flags) > 1 else flags[0])}. {dog} goes into detail.</dd>" if flags
                else f"<dt>Worth knowing</dt><dd>We don’t have content notes for this one. {dog} may.</dd>")
    if f.get("cast"):
        rows.append("<dt>Who’s in it</dt><dd>" + ", ".join(f'<a href="{PEOPLE[n]}">{esc(n)}</a>' if n in PEOPLE else esc(n) for n in f["cast"]) + "</dd>")
    if tags:
        rows.append(f'<dt>Kind of horror</dt><dd><ul class="fp-tags">{tags}</ul></dd>')
    profile = ""
    if re.fullmatch(r"\d{7}", f.get("pr") or ""):
        profile = ('<ul class="dials">' + "".join(f'<li><span class="lbl">{n}</span><span class="trk" aria-hidden="true"><i class="w{v}"></i></span><span class="v">{v}</span></li>'
                                                  for n, v in zip(DIALS, f["pr"])) + '</ul><p class="hint">Out of 9. Worked out from its tags, keywords, certificate and length, so treat it as a guide.</p>')
    also = [s for s in on if s is not crumb][:8]
    clip = f.get("tr") if re.fullmatch(r"[A-Za-z0-9_-]{11}", f.get("tr") or "") else ""
    trailer = f' <a class="btn ghost big" href="https://www.youtube.com/watch?v={clip}" rel="noopener">Watch the trailer</a>' if clip else ""
    body = f"""<p class="crumb"><a href="/lists">Horror lists</a>{f' <span aria-hidden="true">/</span> <a href="/lists/{crumb["slug"]}">{esc(crumb["nav"])}</a>' if crumb else ""}</p>
<article class="fp">
  {poster(f, "fp-img", 200, 284, lazy=False)}
  <div class="fp-t">
    <h1>{esc(f["t"])} <span class="yr">{f.get("y") or ""}</span></h1>
    <p class="fp-f">{facts(f, long=True)}</p>
    <p class="fp-w">{esc(pitch or summary(f))}</p>
    <p class="btns left"><a class="btn big" href="/#film={f["id"]}">Open in the Dread List</a>{trailer}</p>
    <p class="hint">See how well it matches your taste, and go straight to it on the service you pay for.</p>
  </div>
</article>
<div id="live"{f' data-imdb="{imdb}"' if imdb else ""}><section><h2>Where to watch in the UK</h2>
<p><a href="/#film={f["id"]}">Open it in the Dread List</a> to see where it’s streaming, what it costs to rent and when it leaves.</p></section></div>
<section><h2>How bad does it get?</h2>{profile}<dl class="fp-dl">{"".join(rows)}</dl></section>
{f'<section><h2>On these lists</h2><ul class="lp-more">{"".join(f"""<li><a href="{p}">{esc(n)}</a></li>""" for p, n in also)}</ul></section>' if also else ""}
{f'<section><h2>More like {esc(f["t"])}</h2><ol class="lp">{"".join(item(s, level="h3") for s in sims)}</ol></section>' if sims else ""}"""
    ld = {"@context": "https://schema.org", "@type": "Movie", "name": f["t"], "url": SITE + path, "genre": "Horror",
          "description": pitch or summary(f)}
    if f.get("y"):
        ld["dateCreated"] = str(f["y"])
    if f.get("dir"):
        ld["director"] = [{"@type": "Person", "name": d} for d in f["dir"][:2]]
    if f.get("cast"):
        ld["actor"] = [{"@type": "Person", "name": n} for n in f["cast"]]
    if f.get("rn"):
        ld["duration"] = f"PT{f['rn']}M"
    if f.get("ce"):
        ld["contentRating"] = f"BBFC {f['ce']}"
    if f.get("px"):
        ld["image"] = f"{SITE}/p/{f['jid']}.webp"
    if imdb:
        ld["sameAs"] = f"https://www.imdb.com/title/{imdb}/"
    about = pitch or (f"{cut(f['td'], 100)} " if f.get("td") else "") + f"Where to stream it, how gory and how scary it gets, and what it contains."
    return page(f"{title}: where to watch, gore and what to expect | Dread List", cut(about, 158), path, body,
                index=listed(f), image=og or "/og.png", kind="video.movie",
                ld=[ld, crumbs(("/lists", "Horror lists"), *([(f"/lists/{crumb['slug']}", crumb["nav"])] if crumb else []), (path, title))])


def listed(f):
    """Whether search engines are offered this film's page."""
    return bool(f.get("w") or ((f.get("vc") or 0) >= KNOWN_VOTES and f.get("td") and f.get("sure")))


def list_page(spec, films, og):
    path = f"/lists/{spec['slug']}"
    app = f"/#tag={spec['tag']}" if spec.get("tag") else "/#for"
    others = [s for s in LISTS if s["slug"] != spec["slug"] and s.get("ok")]
    body = f"""<p class="crumb"><a href="/lists">Horror lists</a></p>
<h1 class="lp-h">{esc(spec["h"])}</h1>
<p class="lede">{esc(spec["intro"])}</p>
<p class="btns left"><a class="btn" href="{app}">See which are on your services</a></p>
<ol class="lp">{"".join(item(f, i + 1) for i, f in enumerate(films))}</ol>
<section class="lp-how"><h2>How this list works</h2>
<p>Every film here has been picked and written up by hand, not scraped from a chart. The order weighs how much of the film the theme is, then how well it’s regarded. Yours will differ: score five films in <a href="/">the Dread List</a> and it ranks more than ten thousand around your own taste.</p></section>
<section><h2>More lists</h2><ul class="lp-more">{"".join(f'<li><a href="/lists/{s["slug"]}">{esc(s["nav"])}</a></li>' for s in others)}</ul></section>"""
    ld = {"@context": "https://schema.org", "@type": "ItemList", "name": spec["h"], "url": SITE + path, "numberOfItems": len(films),
          "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": f["t"], "url": f"{SITE}/film/{f['id']}"} for i, f in enumerate(films)]}
    return page(f"{spec['h']} | Dread List", cut(spec["intro"], 158), path, body, image=og or "/og.png", ld=ld)


def hub_page(built, made):
    def block(name, specs):
        return f'<section><h2>{name}</h2><ul class="hub">' + "".join(
            f'<li><a href="/lists/{s["slug"]}"><span class="hub-p" aria-hidden="true">{"".join(poster(f, "hub-img", 60, 85) for f in fs[:4])}</span>'
            f'<b>{esc(s["h"])}</b><small>{len(fs)} films, starting with {esc(fs[0]["t"])}</small></a></li>' for s, fs in specs) + "</ul></section>"
    def ranked(name, group):
        ms = [m for m in made if m[2] == group]
        return f'<section><h2>{name}</h2><ul class="lp-more">' + "".join(f'<li><a href="{p}">{esc(n)}</a></li>' for p, n, *_ in ms) + "</ul></section>" if ms else ""
    top = next((m for m in made if m[2] == "Top lists"), None)
    lead = (f'<p class="btns left"><a class="btn" href="{top[0]}">The 100 best horror films</a><a class="btn ghost" href="/streaming">Best on every streaming service</a>'
            '<a class="btn ghost" href="/directors">Directors</a>' + ('<a class="btn ghost" href="/actors">Actors</a>' if any(m[2] == "Actors" for m in made) else "") + "</p>") if top else ""
    themes = [(s, fs) for s, fs in built if not s.get("like")]
    likes = [(s, fs) for s, fs in built if s.get("like")]
    body = f"""<h1 class="lp-h">Horror film lists</h1>
<p class="lede">Hand-picked horror by mood, monster and film you already love, and a century of it ranked by year, decade and country.</p>
{lead}
{block("By kind", themes)}
{block("If you liked…", likes)}
{ranked("By decade", "By decade")}
{ranked("By country", "By country")}
{ranked("By year", "By year")}"""
    return page("Horror film lists: by subgenre, gore level and films you love | Dread List",
                "Hand-picked horror film lists: folk horror, found footage, liminal, low gore, under 90 minutes, and films like The Thing, Hereditary and [REC].",
                "/lists", body)


# ---------- Share pictures ----------

def cards(films, built):
    """1200x630 pictures for links to hand-written films, lists and guides, kept between runs (they're named by content).
    Returns the pictures made, a function that draws one more for a heading and some films, and one that clears old ones."""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        print("  Pillow isn't installed: pages use the general picture", file=sys.stderr)
        return {}, lambda key, h, fs: None, lambda: None
    fonts = DOCS / "fonts"
    osd, bold = fonts / "vt323-latin-400-normal.woff2", fonts / "ibm-plex-sans-latin-600-normal.woff2"
    reg = fonts / "ibm-plex-sans-latin-400-normal.woff2"
    if not (osd.exists() and bold.exists() and reg.exists()):
        print("  Fonts are missing: pages use the general picture", file=sys.stderr)
        return {}, lambda key, h, fs: None, lambda: None
    font = {}

    def face(path, size):
        if (path, size) not in font:
            font[(path, size)] = ImageFont.truetype(str(path), size)
        return font[(path, size)]

    BG, INK, HI, REC = "#12110C", "#EFE6B8", "#E9D66B", "#FF4433"
    out = DOCS / "og"
    out.mkdir(exist_ok=True)

    def wrap(draw, text, fnt, width, lines):
        got, cur = [], ""
        for word in text.split():
            trial = f"{cur} {word}".strip()
            if draw.textlength(trial, font=fnt) <= width or not cur:
                cur = trial
            else:
                got.append(cur)
                cur = word
        got.append(cur)
        if len(got) > lines:
            got = got[:lines]
            while got[-1] and draw.textlength(got[-1] + "…", font=fnt) > width:
                got[-1] = got[-1].rsplit(" ", 1)[0] if " " in got[-1] else got[-1][:-1]
            got[-1] = got[-1].rstrip(",;:. ") + "…"
        return got

    def base():
        im = Image.new("RGB", (1200, 630), BG)
        d = ImageDraw.Draw(im)
        for x, y, dx, dy in ((36, 36, 1, 1), (1164, 36, -1, 1), (36, 594, 1, -1), (1164, 594, -1, -1)):
            d.line([(x, y + dy * 40), (x, y), (x + dx * 40, y)], fill="#6E684C", width=3)
        d.ellipse((70, 543, 90, 563), fill=REC)
        d.text((104, 526), "dreadlist.co.uk", font=face(osd, 52), fill=INK)
        return im, d

    def thumb(f, w, h):
        src = DOCS / "p" / (f"t{f.get('tm')}.webp" if f.get("pp") else f"{f.get('jid')}.webp")
        if not (f.get("px") or f.get("pp")) or not src.exists():
            return None
        try:
            with Image.open(src) as p:
                return p.convert("RGB").resize((w, h), Image.LANCZOS)
        except OSError:
            return None

    made, keep = {}, set()

    def save(key, sig, draw_it):
        import hashlib
        name = f"{key}-{hashlib.sha256(('v1' + sig).encode()).hexdigest()[:10]}.jpg"
        keep.add(name)
        if not (out / name).exists():
            draw_it().save(out / name, "JPEG", quality=72, optimize=True)
        return f"/og/{name}"

    for f in films:
        def draw_film(f=f):
            im, d = base()
            p, x = thumb(f, 300, 426), 72
            if p:
                im.paste(p, (72, 72))
                x = 418
            y = 72
            for line in wrap(d, f["t"], face(bold, 62), 1128 - x, 2):
                d.text((x, y), line, font=face(bold, 62), fill=INK)
                y += 72
            meta = " · ".join(b for b in (str(f.get("y") or ""), runtime(f.get("rn")), f"{GORE[f['g']][0]} gore" if f.get("g") in ("L", "M", "H", "X") else "") if b)
            d.text((x, y + 6), meta, font=face(osd, 44), fill=HI)
            y += 76
            for line in wrap(d, f["w"], face(reg, 32), 1128 - x, max(2, (505 - y) // 44)):
                d.text((x, y), line, font=face(reg, 32), fill="#CFC69B")
                y += 44
            return im
        made[f["id"]] = save(f["id"], json.dumps([f["t"], f.get("y"), f.get("rn"), f.get("g"), f["w"], f.get("jid")]), draw_film)
    def picture(key, h, fs):
        def draw_list():
            im, d = base()
            y = 66
            for line in wrap(d, h, face(bold, 60), 1056, 2):
                d.text((72, y), line, font=face(bold, 60), fill=INK)
                y += 70
            x, y = 72, max(y + 26, 232)
            for p in [t for t in (thumb(f, 190, 270) for f in fs[:8]) if t][:5]:
                im.paste(p, (x, y))
                x += 214
            return im
        return save(key, json.dumps([h, [f.get("jid") or f.get("tm") for f in fs[:8]]]), draw_list)

    for s, fs in built:
        made["list:" + s["slug"]] = picture("list-" + s["slug"], s["h"], fs)

    def tidy():
        for old in out.glob("*.jpg"):
            if old.name not in keep:
                old.unlink()
    return made, picture, tidy


# ---------- A first helping, for new visitors ----------

def starters():
    """docs/start.json (the UK) and docs/start-pool.json (everywhere else): the few hundred films someone new sees first,
    so their page doesn't wait for all of them. The order is starterScore's in docs/app.js: change them together."""
    clamp = lambda v, a, b: max(a, min(b, v))
    today = catalogue.TODAY

    def q(f):
        out = 0.0
        if isinstance(f.get("im"), (int, float)):
            out += 0.35 * clamp((f["im"] - 6.3) / 0.8, -2, 2) * min(1, (f.get("iv") or 0) / 6000 + (1 if f.get("cur") or f.get("seed") else 0))
        if isinstance(f.get("rt"), (int, float)):
            out += 0.2 * clamp((f["rt"] - 75) / 20, -2, 1.5)
        return out

    def rank(f):
        s = q(f) + 0.55 * clamp(math.log10(max(f.get("iv") or 0, 1)) - 4.3, -1, 1.2)
        s += (0.9 if f.get("p") else 0) + (0.55 if f.get("cur") else 0.35 if f.get("tg") else 0)
        s -= 0.9 if (f.get("y") or 0) < 1970 else 0.25 if f["y"] < 1980 else 0
        s -= 1.5 if "animated" in (f.get("tg") or []) + (f.get("ta") or []) else 0
        return s - (1 if f.get("g") == "X" else 0) - (0 if f.get("ce") else 0.3)

    try:
        more = len(json.loads((DOCS / "more.json").read_text(encoding="utf-8"))["films"])
        more += len(json.loads((DOCS / "vault.json").read_text(encoding="utf-8"))["films"])
    except (OSError, ValueError, KeyError):
        more = 0
    for src, out in (("data.json", "start.json"), ("pool.json", "start-pool.json")):
        try:
            data = json.loads((DOCS / src).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        fs = sorted(data["films"], key=rank, reverse=True)
        soon, since = str(today + datetime.timedelta(days=31)), str(today - datetime.timedelta(days=15))
        pick = fs[:180 if src == "data.json" else 240]
        pick += sorted(fs, key=lambda f: -(f.get("iv") or 0))[:60]
        pick += sorted((f for f in fs if f.get("cur")), key=q, reverse=True)[:40]
        pick += [f for f in fs if (f.get("nw") or [""])[0] >= since][:16]
        pick += [f for f in fs if any(len(o) > 2 and o[2] and o[2] <= soon for o in f.get("o") or [])][:24]
        ids = {f["id"] for f in pick}
        body = {"v": 2, "checked": data.get("checked"), "total": len(fs) + more,
                "films": [{k: v for k, v in f.items() if k not in ("sim", "pop", "ls", "_k", "al")} for f in data["films"] if f["id"] in ids]}
        (DOCS / out).write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


# ---------- Build ----------

TAG_LIST = {s["tag"]: s["slug"] for s in LISTS if s.get("tag")}


def main():
    starters()
    data, films, find = load()
    deep = catalogue.load_tmdb(films)
    if deep is None:
        print("  No TMDB files (world.py): hand-written lists only", file=sys.stderr)
    for f in deep or []:
        f["feats"] = features(f)
    everything = films + (deep or [])
    written = [f for f in films if f.get("w")]
    n = len(written)
    df = {}
    for f in written:
        for k in f["feats"]:
            df[k] = df.get(k, 0) + 1
    idf = {k: math.log((n + 1) / (v + 1)) + 0.4 for k, v in df.items()}

    built = []
    for s in LISTS:
        if s.get("like"):
            src = find(*s["like"])
            first = [f for f in (find(*x) for x in s.get("first", [])) if f and f.get("w")]
            fs = (first + [f for f in similar(src, written, idf, 20) if f not in first])[:12] if src else []
        elif s.get("tag"):
            t = s["tag"]
            has = [f for f in written if t in (f.get("tg") or [])]
            lead = lambda f: {0: 0.75, 1: 0.5, 2: 0.25}.get(f["tg"].index(t), 0)
            fs = sorted(has, key=lambda f: -(quality(f) + lead(f)))[:LIST_MAX]
        else:
            fs = sorted([f for f in written if s["pick"](f)], key=lambda f: -quality(f))[:LIST_MAX]
        if len(fs) >= LIST_MIN:
            s["ok"] = True
            built.append((s, fs))
        else:
            print(f"  {s['slug']}: only {len(fs)} films, skipped", file=sys.stderr)

    pics, picture, tidy = cards(written, built)
    on = {}
    for s, fs in sorted(built, key=lambda x: bool(x[0].get("like"))):
        for f in fs:
            on.setdefault(f["id"], []).append(s)

    for d in ("film", "lists", "director", "actor", "streaming", "guides"):
        shutil.rmtree(DOCS / d, ignore_errors=True)
        (DOCS / d).mkdir()
    made, countries, tally = catalogue.build(sys.modules[__name__], films, deep, picture) if deep is not None else ([], [], {})
    global PEOPLE
    PEOPLE = {name: path for path, name, group, _, _ in made if group in ("Actors", "Directors")}
    also = {}
    for path, name, group, _, _ in made:
        for m in re.findall(r'href="/film/([a-z0-9-]+)" tabindex', (DOCS / (path.strip("/") + ".html")).read_text(encoding="utf-8")):
            if group in ("Top lists", "By decade", "By country", "Directors", "By year"):
                also.setdefault(m, []).append((path, "The 100 best" if group == "Top lists" else name if group != "By year" else f"Best of {name}"))
    names = {(fold(f["t"]), f["y"]): f for f in sorted(everything, key=lambda f: f.get("vc") or 0) if f.get("y")}
    written_guides = guides.build(sys.modules[__name__], lambda t, y: next((names[k] for k in ((fold(t), y + d) for d in (0, -1, 1)) if k in names), None), tally, picture)
    tidy()
    for f in everything:
        # The breadcrumb goes to the list for the film's leading tag, where there is one.
        lead = [s for t in f.get("tg") or [] for s, _ in built if s.get("tag") == t]
        places = [(f"/lists/{s['slug']}", s["nav"]) for s in on.get(f["id"], [])] + also.get(f["id"], [])
        text = film_page(f, lead or [s for s in on.get(f["id"], []) if not s.get("like")], similar(f, written, idf, 6), pics.get(f["id"]), places)
        (DOCS / "film" / f"{f['id']}.html").write_text(text, encoding="utf-8")
    for s, fs in built:
        (DOCS / "lists" / f"{s['slug']}.html").write_text(list_page(s, fs, pics.get("list:" + s["slug"])), encoding="utf-8")
    (DOCS / "lists.html").write_text(hub_page(built, made), encoding="utf-8")

    indexed = [f for f in everything if listed(f)]
    urls = (["/", "/lists", "/about"] + (["/streaming", "/directors"] if made else []) + (["/actors"] if any(m[2] == "Actors" for m in made) else []) + [f"/lists/{s['slug']}" for s, _ in built] + [c[0] for c in countries] +
            [m[0] for m in made] + written_guides + [f"/film/{f['id']}" for f in indexed])
    (DOCS / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                      + "".join(f"<url><loc>{SITE}{u}</loc>{f'<lastmod>{catalogue.TODAY}</lastmod>' if u.startswith('/streaming') else ''}</url>\n" for u in urls)
                                      + "</urlset>\n", encoding="utf-8")
    print(f"Pages: {len(everything)} films ({n} written up, {len(indexed)} offered to search engines), {len(built)} hand-made lists, {len(made)} ranked, "
          f"{len(countries)} countries, {len(written_guides)} guides, {len(pics)} share pictures, {len(urls)} addresses in the sitemap")
    if "--show" in sys.argv:
        for s, fs in built:
            print(f"\n{s['h']} ({len(fs)}): " + ", ".join(f"{f['t']} {f.get('y')}" for f in fs[:12]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
