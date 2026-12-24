"""The guides: articles in guides/*.md, turned into pages at /guides/<slug>. Called by pages.py.

A small, strict kind of Markdown: headings (##), paragraphs, - and 1. lists, **bold**, *italics* and [links](/path).
[[Title|1982]] links to that film's page here, by title and year, and [[Ring|1998|Ringu]] says it another way; a film we
don't have stays as plain text, and the build says so. {{services:GB}} and {{free:US}} become tables counted from last night's streaming data (catalogue.py)."""
import html
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent
DOCS = ROOT / "docs"
PLACE = {"GB": ("uk", "the UK"), "US": ("us", "the US")}


def read(path):
    text = path.read_text(encoding="utf-8")
    _, head, body = text.split("---\n", 2)
    return dict(line.split(": ", 1) for line in head.strip().splitlines()), body.strip()


def table(kind, cc, tally):
    """Every service in a country by how much good horror it has: (all horror films, those scored 6.5 or more)."""
    rows = [(n, a, b) for n, (a, b, k) in (tally.get(cc) or {}).items() if (k == 1) == (kind == "free") and a >= 20]
    rows.sort(key=lambda r: (-r[2], -r[1]))
    if len(rows) < 3:
        return ""
    slug, place = PLACE[cc]
    esc = html.escape
    most, best = max(rows, key=lambda r: r[1]), rows[0]
    says = (f"{esc(best[0])} has the most horror worth watching in {place}, and the most overall." if most[0] == best[0]
            else f"{esc(most[0])} has the most horror in {place}, with {most[1]:,} films. {esc(best[0])} has the most that’s good.")
    head = "Service" if kind != "free" else "Free service"
    return (f"<p>{says}</p>" + f'<div class="tbl"><table><caption class="sr">Horror on each {head.lower()} in {place}</caption><thead><tr><th scope="col">{head}</th>'
            '<th scope="col">Horror films</th><th scope="col">Scored 6.5+</th></tr></thead><tbody>'
            + "".join(f"<tr><th scope='row'>{esc(n)}</th><td>{a:,}</td><td>{b:,}</td></tr>" for n, a, b in rows[:12]) + "</tbody></table></div>"
            + f'<p class="hint">Counted last night. Streaming data from <a href="https://www.justwatch.com" rel="noopener">JustWatch</a> by way of TMDB. <a href="/streaming/{slug}">Every service in {place}, with its best films</a>.</p>')


def build(P, find, tally, picture=lambda key, h, fs: None):
    films, missing = {}, []

    def inline(s):
        s = html.escape(s, quote=False)

        def film(m):
            title, year = html.unescape(m[1]), int(m[2])
            f = find(title, year)
            if not f:
                missing.append(f"{title} ({year})")
                return m[3] or m[1]
            films.setdefault(here, []).append(f)
            return f'<a href="/film/{f["id"]}">{m[3] or html.escape(f["t"], quote=False)}</a>'
        s = re.sub(r"\[\[([^|\]]+)\|(\d{4})(?:\|([^\]]+))?\]\]", film, s)
        s = re.sub(r"\[([^\]\[]+)\]\((/[^)\s]*|https://[^)\s]+)\)", lambda m: f'<a href="{html.escape(m[2])}"{"" if m[2].startswith("/") else chr(32) + "rel=" + chr(34) + "noopener" + chr(34)}>{m[1]}</a>', s)
        s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
        return re.sub(r"(?<![*\w])\*([^*\n]+?)\*(?![*\w])", r"<em>\1</em>", s)

    def blocks(body):
        out = []
        for b in re.split(r"\n\s*\n", body):
            lines = b.strip().splitlines()
            m = re.fullmatch(r"\{\{(services|free):([A-Z]{2})\}\}", b.strip())
            if m:
                out.append(table(m[1], m[2], tally))
            elif b.startswith("## "):
                out.append(f"<h2>{inline(b[3:].strip())}</h2>")
            elif all(x.startswith("- ") for x in lines):
                out.append("<ul>" + "".join(f"<li>{inline(x[2:])}</li>" for x in lines) + "</ul>")
            elif all(re.match(r"\d+\. ", x) for x in lines):
                out.append("<ol>" + "".join(f"<li>{inline(x.split('. ', 1)[1])}</li>" for x in lines) + "</ol>")
            else:
                out.append(f"<p>{inline(' '.join(lines))}</p>")
        return "\n".join(out)

    pages = []
    for path in sorted((ROOT / "guides").glob("*.md")):
        meta, body = read(path)
        here = meta["slug"]
        pages.append((meta, blocks(body)))
    esc = P.esc
    for meta, body in pages:
        url = f"/guides/{meta['slug']}"
        shown, ids = [], set()
        for f in films.get(meta["slug"], []):
            if f["id"] not in ids:
                ids.add(f["id"])
                shown.append(f)
        others = [m for m, _ in pages if m["slug"] != meta["slug"]]
        strip = "".join(f'<li><a href="/film/{f["id"]}">{P.poster(f, "hub-img", 60, 85)}<span>{esc(f["t"])} <small>{f["y"]}</small></span></a></li>' for f in shown[:24])
        html_body = f"""<p class="crumb"><a href="/guides">Guides</a></p>
<article class="guide"><h1 class="lp-h">{esc(meta["h1"])}</h1>
{body}</article>
{f'<section><h2>The films in this guide</h2><ul class="g-films">{strip}</ul></section>' if len(shown) >= 4 else ""}
<p class="btns left"><a class="btn" href="/#for">Find tonight’s film</a></p>
<section><h2>More guides</h2><ul class="lp-more">{"".join(f'<li><a href="/guides/{m["slug"]}">{esc(m["nav"])}</a></li>' for m in others)}</ul></section>"""
        ld = {"@context": "https://schema.org", "@type": "Article", "headline": meta["h1"], "description": meta["desc"], "url": P.SITE + url,
              "author": {"@type": "Organization", "name": "Dread List", "url": P.SITE + "/"}, "publisher": {"@type": "Organization", "name": "Dread List", "url": P.SITE + "/"}}
        (DOCS / "guides" / f"{meta['slug']}.html").write_text(P.page(f"{meta['title']} | Dread List", meta["desc"], url, html_body, kind="article",
                                                               image=(picture("guide-" + meta["slug"], meta["h1"], shown) if len(shown) >= 5 else None) or "/og.png",
                                                               ld=[ld, P.crumbs(("/guides", "Guides"), (url, meta["nav"]))]), encoding="utf-8")
    if pages:
        cards = "".join(f'<li><a href="/guides/{m["slug"]}"><b>{esc(m["h1"])}</b><small>{esc(m["desc"])}</small></a></li>' for m, _ in pages)
        (DOCS / "guides.html").write_text(P.page("Horror guides: where to start, what to watch and how scary it is | Dread List",
                                                 "Plain guides to horror: where to start, a plan for October, subgenres and certificates explained, and which streaming service has the best horror.",
                                                 "/guides", f'<h1 class="lp-h">Guides</h1>\n<p class="lede">Where to start, what to watch next, and how to know what you’re in for.</p>\n<ul class="hub">{cards}</ul>'), encoding="utf-8")
    if missing:
        print(f"  Guides: no page for {', '.join(sorted(set(missing)))}", file=sys.stderr)
    return (["/guides"] if pages else []) + [f"/guides/{m['slug']}" for m, _ in pages]
