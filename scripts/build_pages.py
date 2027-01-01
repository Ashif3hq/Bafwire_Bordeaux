#!/usr/bin/env python3
"""
Build the search-engine pages from data/articles.json.

  python3 scripts/build_pages.py

Writes (and overwrites):
  news/<id>.html      one real page per story, served at /news/<id>
  fr/news/<id>.html   its French page, if the story has a "fr" version
                      (title, description, canonical, Open Graph, Twitter card,
                      NewsArticle JSON-LD and the full story text)
  news/topic-<slug>.html  one page per running topic in data/topics.json
  news/index.html     archive of every story, served at /news/
  sitemap.xml         every page Google should know about
  news-sitemap.xml    Google News sitemap (stories from the last 2 days)

Pages in news/ and fr/news/ whose story no longer exists are deleted. Stdlib only.
add_article.py and every Cloudflare deploy (wrangler.jsonc) call this automatically, so you only
need to run it by hand after editing data/articles.json some other way.
"""

import html
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data" / "articles.json"
TOPICS_PATH = ROOT / "data" / "topics.json"
GLOSSARY_PATH = ROOT / "data" / "glossary.json"
I18N_PATH = ROOT / "i18n.js"
LANGS = ("en", "fr")

SITE = "https://bordeaux.bafwire.com"
SITE_NAME = "Bafwire Bordeaux"
PUBLISHER = "Bafwire Bordeaux"  # publication name; AshifLabs is the parent company
PUBLISHER_LOGO = f"{SITE}/brand/bafwire-logo-square.png"
NEWS_SITEMAP_DAYS = 2  # Google News only reads stories from the last 48 hours

CATEGORY_LABELS = {
    "news": "News",
    "business": "Business",
    "jobs": "Jobs & Visas",
    "whatson": "What’s On",
    "sport": "Sport",
    "culture": "Culture",
    "tech": "Science & Tech",
}
# Same texts as SOURCE_LABELS and SOURCE_NOTES in app.js
SPEC_LABELS = {
    "official": "Official source",
    "reported": "Reported",
    "firsthand": "Our reporting",
    "developing": "Developing",
    "partner": "Partner content",
}
SPEC_NOTES = {
    "official": "Based on an announcement, document or data from the organisation itself, linked above.",
    "reported": "Based on published reporting by an established news outlet or specialist firm, credited above.",
    "firsthand": "Reported by Bafwire Bordeaux from interviews or documents we gathered ourselves.",
    "developing": "An early account. Details may change and we update the story when they do.",
    "partner": "Paid for or supplied by a partner. It is not independent reporting.",
}
MAX_TERMS = 5  # glossary explanations per story

TOPICS = json.loads(TOPICS_PATH.read_text(encoding="utf-8")) if TOPICS_PATH.exists() else {}
GLOSSARY = json.loads(GLOSSARY_PATH.read_text(encoding="utf-8")) if GLOSSARY_PATH.exists() else []

# The French interface texts live in i18n.js only
FR_TEXT = json.loads(re.search(r"/\*FR\*/(.*?)/\*END\*/", I18N_PATH.read_text(encoding="utf-8"), re.S).group(1))
LANG = "en"  # language of the page being written; build() switches it
MONTHS_FR = "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split()


def T(text, **values):
    out = FR_TEXT.get(text, text) if LANG == "fr" else text
    for k, v in values.items():
        out = out.replace("{" + k + "}", str(v))
    return out


def show_date(date):
    if LANG != "fr":
        return date
    d = datetime.strptime(date, "%b %d, %Y")
    return f"{'1er' if d.day == 1 else d.day} {MONTHS_FR[d.month - 1]} {d.year}"


def prefix(a=None):
    """/fr for French pages. A story without a French version keeps its English address."""
    return "/fr" if LANG == "fr" and (a is None or a.get("fr")) else ""


def localized(a):
    """The story in LANG: facts are shared, the texts come from its "fr" field."""
    return {**a, **a["fr"]} if LANG == "fr" and a.get("fr") else a


def read_time(a):
    return T("{n} min read", n=a["readTime"].split()[0]) if a.get("readTime") else ""


TAG_RE = re.compile(r"<[^>]+>")


def plain(text):
    """Inline HTML -> plain text (for meta tags and JSON-LD)."""
    return re.sub(r"\s+", " ", html.unescape(TAG_RE.sub("", text or ""))).strip()


def category(a):
    return T(CATEGORY_LABELS.get(a["category"], a["category"]))


def spec_label(a):
    return T(SPEC_LABELS.get(a["specLevel"], ""))


def spec_note(a):
    return T(SPEC_NOTES.get(a["specLevel"], ""))


def explain_terms(paragraphs):
    """First use of each glossary term becomes a button with a pop-up definition (same as app.js)."""
    used, out = set(), []

    def mark(part):
        for g in GLOSSARY:
            if len(used) >= MAX_TERMS:
                break
            if g["id"] in used:
                continue
            m = re.search(rf"(^|[^\w-])({g['match']})(?![\w-])", part, re.I | re.A)
            if not m:
                continue
            used.add(g["id"])
            own = {**g, **g.get("fr", {})} if LANG == "fr" else g
            pop = (f'<button type="button" class="term" popovertarget="term-{g["id"]}">{m.group(2)}</button>'
                   f'<span popover class="term-pop" id="term-{g["id"]}"><strong>{own["term"]}</strong> {own["text"]}</span>')
            return part[:m.start(2)] + pop + part[m.end(2):]
        return part

    for p in paragraphs:
        if re.match(r"^\s*<(figure|blockquote)\b", p, re.I):
            out.append(p)
            continue
        in_link, parts = False, []
        for part in re.split(r"(<[^>]+>)", p):
            if part.startswith("<"):
                if re.match(r"<a\b", part, re.I):
                    in_link = True
                elif re.match(r"</a", part, re.I):
                    in_link = False
                parts.append(part)
            else:
                parts.append(part if in_link else mark(part))
        out.append("".join(parts))
    return out


def attr(text):
    return html.escape(plain(text), quote=True)


def story_date(a):
    return datetime.strptime(a["date"], "%b %d, %Y").replace(tzinfo=timezone.utc)


def updated_iso(a):
    return datetime.strptime(a.get("updated") or a["date"], "%b %d, %Y").date().isoformat()


def page_url(a):
    return f"{SITE}{prefix(a)}/news/{a['id']}"


def alternates(path):
    """Tells search engines that both languages exist. i18n.js uses the "fr" link for French browsers."""
    return "".join(f'\n  <link rel="alternate" hreflang="{code}" href="{SITE}{pre}{path}" />'
                   for code, pre in (("en", ""), ("fr", "/fr"), ("x-default", "")))


def absolute(url):
    """Make a repo-relative asset path absolute for meta tags."""
    if not url:
        return ""
    if re.match(r"^https?://", url):
        return url
    return f"{SITE}/{url.lstrip('/')}"


def root_relative(fragment):
    """Story HTML uses paths like assets/... relative to the site root; pages live in /news/."""
    return re.sub(r'(\b(?:src|href)=")(?!https?:|/|#|mailto:)', r"\1/", fragment)


def author_name(a):
    return a.get("author") or f"{SITE_NAME} Desk"


def json_ld(a):
    published = story_date(a).date().isoformat()
    data = {
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        "mainEntityOfPage": {"@type": "WebPage", "@id": page_url(a)},
        "headline": plain(a["title"]),
        "description": plain(a["excerpt"]),
        "datePublished": published,
        "dateModified": updated_iso(a),
        "articleSection": category(a),
        "inLanguage": LANG,
        "author": {"@type": "Organization", "name": author_name(a), "url": SITE},
        "publisher": {
            "@type": "Organization",
            "name": PUBLISHER,
            "url": SITE,
            "parentOrganization": {"@type": "Organization", "name": "AshifLabs", "url": "https://ashiflabs.com"},
            "logo": {"@type": "ImageObject", "url": PUBLISHER_LOGO},
        },
        "isAccessibleForFree": True,
    }
    if a.get("image"):
        data["image"] = [absolute(a["image"])]
    if a.get("sourceUrl"):
        data["citation"] = a["sourceUrl"]
    # "</" inside a <script> block would end it early
    return json.dumps(data, ensure_ascii=False, indent=2).replace("</", "<\\/")


def header_html():
    tabs = "".join(
        f'\n        <a class="nav-tab" href="/#section/{c}">{html.escape(T(label))}</a>' for c, label in CATEGORY_LABELS.items()
    )
    return f"""  <header class="site-header">
    <div class="container header-inner">
      <a href="/" class="brand" aria-label="{T("Bafwire Bordeaux front page")}">Ba<i>f</i><b>wire</b><span>.</span><small>Bordeaux</small></a>
      <nav class="nav-tabs" aria-label="{T("Sections")}">
        <a class="nav-tab" href="/">{T("Home")}</a>{tabs}
      </nav>
      <div class="header-tools"><button type="button" class="tool-btn lang-btn" data-lang-switch>{"EN" if LANG == "fr" else "FR"}</button><a href="/#newsletter" class="btn btn-solid btn-sm header-subscribe">{T("Subscribe")}</a></div>
    </div>
  </header>"""


def footer_html():
    year = datetime.now(timezone.utc).year
    return f"""  <footer class="site-footer subpage-footer">
    <div class="container">
      <nav class="editions" aria-label="{T("Our editions")}">
        <strong>{T("Our editions")}</strong>
        <a href="https://bafwire.com">{T("Global")}</a>
        <a href="https://dubai.bafwire.com">{T("Dubai")}</a>
        <a href="https://bahrain.bafwire.com">{T("Bahrain")}</a>
        <a href="https://india.bafwire.com">{T("India")}</a>
        <a href="https://bordeaux.bafwire.com" aria-current="true">Bordeaux</a>
        <a href="https://paris.bafwire.com">Paris</a>
      </nav>
      <div class="footer-bottom">
        <a href="/" class="footer-brand">Ba<i>f</i><b>wire</b><span>.</span><small>Bordeaux</small></a>
        <nav class="subpage-footer-links" aria-label="Site">
          <a href="{prefix()}/news/">{T("All stories")}</a>
          <a href="/about">{T("About")}</a>
          <a href="/#newsletter">{T("Newsletter")}</a>
          <a href="/advertise">{T("Advertise")}</a>
          <a href="/privacy">{T("Privacy")}</a>
          <a href="/legal">{T("Legal notice")}</a>
        </nav>
        <span>© {year} AshifLabs</span>
      </div>
    </div>
  </footer>"""


HEAD_COMMON = """  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" href="/favicon.ico" sizes="32x32" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="icon" type="image/png" sizes="32x32" href="/assets/icons/favicon-32.png" />
  <link rel="icon" type="image/png" sizes="16x16" href="/assets/icons/favicon-16.png" />
  <link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png" />
  <link rel="manifest" href="/site.webmanifest" />
  <meta name="theme-color" content="#121212" />
  <link rel="preload" href="/assets/fonts/newsreader-normal.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/styles.css" />"""

# The front page opens stories in place at the same /news/<id> address. After a reload there, Back only
# changes the address, so load the page that belongs to it.
BACK_SCRIPT = '  <script>(function(p){addEventListener("popstate",function(){if(location.pathname!==p)location.reload()})})(location.pathname);</script>'

# X posts load only after the reader asks for one (GDPR). Same behaviour as the click handler above renderEmbeds() in app.js.
EMBED_SCRIPT = """<script>
document.addEventListener("click",function(e){var b=e.target.closest(".x-embed-gate button");if(!b)return;
var g=b.parentElement,f=document.createElement("iframe");f.className="x-embed-frame";f.title=g.dataset.title;f.allowFullscreen=true;
f.src=document.documentElement.dataset.theme==="dark"?g.dataset.src.replace("theme=light","theme=dark"):g.dataset.src;g.replaceWith(f);f.focus();});
</script>"""

THEME_SCRIPT = '  <script>document.documentElement.setAttribute("data-theme", localStorage.getItem("bordeaux_theme") || "light");</script>\n  <script src="/analytics.js"></script>'


def thumb(a):
    if not a.get("image"):
        return ""
    return f'<div class="thumb"><img class="art-photo" src="{html.escape(root_relative_url(a["image"]), quote=True)}" alt="{attr(a.get("imageAlt", ""))}" loading="lazy" decoding="async" /></div>'


def root_relative_url(url):
    return url if re.match(r"^(https?:)?/", url) else "/" + url


def kicker(a):
    spec = spec_label(a)
    return (f'<div class="story-kicker"><span class="cat-tag" data-cat="{a["category"]}">'
            f'{html.escape(category(a))}</span>'
            f'<span class="spec-badge" data-level="{a["specLevel"]}">{spec}</span></div>')


def embeds_html(a):
    """The X posts of a story. Same markup as renderEmbeds() in app.js."""
    out = []
    for e in a.get("embeds") or []:
        handle = html.escape(str(e.get("handle", "")), quote=True)
        tweet = html.escape(str(e.get("tweetId", "")), quote=True)
        note = f'<figcaption class="x-embed-note">{e["note"]}</figcaption>' if e.get("note") else ""
        out.append(f"""
        <figure class="x-embed-card">
          <div class="x-embed-head">
            <span class="x-embed-badge">{T("Post on X")}</span>
            <span class="x-embed-credit">{T("Credit:")} <a href="https://x.com/{handle.lstrip('@')}" target="_blank" rel="noopener noreferrer">{handle}</a></span>
          </div>
          <div class="x-embed-gate" data-src="https://platform.twitter.com/embed/Tweet.html?id={tweet}&amp;theme=light&amp;dnt=true" data-title="Post by {handle} on X">
            <button type="button" class="btn btn-outline btn-sm">{T("Show post")}</button>
            <p>{T("Loading it connects you to X, which receives data such as your IP address.")} <a href="/privacy#x-posts">{T("Privacy")}</a></p>
          </div>
          {note}
          <a class="x-embed-link" href="https://x.com/i/web/status/{tweet}" target="_blank" rel="noopener noreferrer">{T("View the original post on X")}</a>
        </figure>""")
    return f'<div class="x-embed-grid">{"".join(out)}</div>{EMBED_SCRIPT}' if out else ""


def related(a, stories, n=3):
    by_id = {s["id"]: s for s in stories}
    picked = [by_id[i] for i in a.get("related") or [] if i in by_id]
    picked += [s for s in stories if a.get("topic") and s.get("topic") == a["topic"] and s["id"] != a["id"]]
    same = [s for s in stories if s["id"] != a["id"] and s["category"] == a["category"]]
    other = [s for s in stories if s["id"] != a["id"] and s["category"] != a["category"]]
    return list({s["id"]: s for s in picked + same + other}.values())[:n]


def page_title(title):
    """Search engines cut long titles: a long headline goes without the site name."""
    full = f"{title} — {SITE_NAME}"
    return full if len(full) <= 70 else title


def story_page(a, stories):
    title = plain(a["title"])
    desc = plain(a["excerpt"])
    url = page_url(a)
    image = absolute(a.get("image", ""))
    published = story_date(a).date().isoformat()
    section = category(a)

    og_image = ""
    if image:
        og_image = (f'\n  <meta property="og:image" content="{html.escape(image, quote=True)}" />'
                    f'\n  <meta name="twitter:image" content="{html.escape(image, quote=True)}" />')

    figure = ""
    if a.get("image"):
        credit_text = html.escape(a.get("imageCredit", ""))
        if a.get("imageCreditUrl"):
            credit_text = f'<a href="{html.escape(a["imageCreditUrl"])}" rel="noopener">{credit_text}</a>'
        credit = f'<figcaption class="art-credit">{credit_text}</figcaption>' if credit_text else ""
        figure = f"""
      <figure class="reader-figure">
        <div class="modal-art"><img class="art-photo" src="{html.escape(root_relative_url(a["image"]), quote=True)}" alt="{attr(a.get("imageAlt", ""))}" decoding="async" fetchpriority="high" /></div>
        {credit}
      </figure>"""

    takeaways = a.get("takeaways") or []
    t_html = ""
    if takeaways:
        t_html = '<aside class="takeaway-box"><h2>' + T("Key points") + '</h2><ul>' + "".join(f"<li>{t}</li>" for t in takeaways) + "</ul></aside>"

    paras = "".join(p if re.match(r"^\s*<(figure|blockquote)\b", p, re.I) else f"<p>{p}</p>" for p in explain_terms(a["body"]))
    paras = root_relative(paras + embeds_html(a))

    source = ""
    if a.get("correction"):
        source += (f'<span class="correction"><strong>{T("Correction")}, {html.escape(show_date(a.get("updated") or a["date"]))}.</strong> '
                   f'{a["correction"]}</span><br>')
    if a.get("sourceUrl"):
        source += (f'{T("Main source:")} <a href="{html.escape(a["sourceUrl"], quote=True)}" rel="noopener noreferrer">'
                  f'{html.escape(a.get("source") or "source")}</a><br>')
    spec = spec_label(a)
    evidence = (f'<span class="evidence-note"><span class="spec-badge" data-level="{a["specLevel"]}">{spec}</span>: '
                f'{spec_note(a)} <a href="/about#labels">{T("How we label sources")}</a></span>')

    rel = "".join(f"""
          <article>
            <a class="story-link" href="{prefix(r)}/news/{r['id']}">
              {thumb(r)}
              <div>{kicker(r)}<h3 class="headline">{r['title']}</h3></div>
            </a>
          </article>""" for r in related(a, stories))

    updated = f" · {T('Updated')} {html.escape(show_date(a['updated']))}" if a.get("updated") and a["updated"] != a["date"] else ""
    topic = ""
    if a.get("topic") in TOPICS:
        count = sum(1 for s in stories if s.get("topic") == a["topic"])
        topic = (f'<p class="reader-topic">{T("Part of a running story:")} <a href="{prefix()}/news/topic-{a["topic"]}">'
                 f'{topic_text(a["topic"])["title"]}, {T("all {n} stories", n=count)}</a></p>')
    minutes = f" · {read_time(a)}" if a.get("readTime") else ""

    return f"""<!DOCTYPE html>
<html lang="{LANG}">
<head>
{HEAD_COMMON}
  <title>{html.escape(page_title(title))}</title>
  <meta name="description" content="{attr(desc)}" />
  <link rel="canonical" href="{url}" />{alternates("/news/" + a["id"]) if a.get("fr") else ""}
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="{SITE_NAME}" />
  <meta property="og:title" content="{attr(title)}" />
  <meta property="og:description" content="{attr(desc)}" />
  <meta property="og:url" content="{url}" />{og_image}
  <meta property="article:published_time" content="{published}" />
  <meta property="article:modified_time" content="{updated_iso(a)}" />
  <meta property="article:section" content="{html.escape(section)}" />
  <meta name="twitter:card" content="{'summary_large_image' if image else 'summary'}" />
  <meta name="twitter:title" content="{attr(title)}" />
  <meta name="twitter:description" content="{attr(desc)}" />
  <meta property="og:locale" content="{'fr_FR' if LANG == 'fr' else 'en_GB'}" />
  <script type="application/ld+json">
{json_ld(a)}
  </script>
  <script src="/i18n.js"></script>
{BACK_SCRIPT}
</head>
<body>
{THEME_SCRIPT}
{header_html()}
  <main>
    <article class="reader-article">
      <header class="reader-head">
        {kicker(a)}
        <h1 class="modal-title">{a['title']}</h1>
        <p class="reader-dek">{a['excerpt']}</p>
        <div class="modal-byline">{T("By")} <strong>{html.escape(author_name(a))}</strong><br><time datetime="{published}">{html.escape(show_date(a['date']))}</time>{updated}{minutes}</div>
      </header>{figure}
      <div class="reader-body">
        {t_html}
        <div class="modal-prose">{paras}</div>
        {topic}
        <p class="reader-source">{source}{evidence}</p>
        <p class="ad-invite"><span>{T("Would you like your business to appear here?")}</span> <a href="/advertise#request" data-ad-spot="story">{T("Request an advertisement")}</a></p>
      </div>
    </article>
    <section class="reader-related" aria-labelledby="relatedHeading">
      <div class="reader-related-inner">
        <h2 class="rail-heading" id="relatedHeading">{T("Related stories")}</h2>
        <div class="related-grid">{rel}
        </div>
      </div>
    </section>
  </main>
{footer_html()}
</body>
</html>
"""


def topic_text(slug):
    tp = TOPICS[slug]
    return {**tp, **tp.get("fr", {})} if LANG == "fr" else tp


def topic_page(slug, stories):
    tp = topic_text(slug)
    url = f"{SITE}{prefix()}/news/topic-{slug}"
    items = "".join(f"""
      <article class="topic-page-item">
        <a class="story-link" href="{prefix(a)}/news/{a['id']}">{thumb(a)}</a>
        <div>{kicker(a)}<a class="story-link" href="{prefix(a)}/news/{a['id']}"><h2 class="headline">{a['title']}</h2><p class="dek">{a['excerpt']}</p></a>
        <div class="byline">{html.escape(show_date(a['date']))}</div></div>
      </article>""" for a in stories if a.get("topic") == slug)
    return f"""<!DOCTYPE html>
<html lang="{LANG}">
<head>
{HEAD_COMMON}
  <title>{attr(tp['title'])} — {SITE_NAME}</title>
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta name="description" content="{attr(tp['description'])}" />
  <link rel="canonical" href="{url}" />{alternates("/news/topic-" + slug)}
  <script src="/i18n.js"></script>
</head>
<body>
{THEME_SCRIPT}
{header_html()}
  <main class="subpage-wrap topic-page">
    <p class="label">{T("Running story")}</p>
    <h1>{tp['title']}</h1>
    <p class="subpage-lead">{tp['description']}</p>{items}
  </main>
{footer_html()}
</body>
</html>
"""


def archive_page(stories):
    items = "".join(
        f'\n      <li><a href="{prefix(a)}/news/{a["id"]}">{a["title"]}</a> <span class="archive-meta">'
        f'{html.escape(category(a))} · {html.escape(show_date(a["date"]))}</span></li>'
        for a in stories
    )
    desc = T("Every story published on Bafwire Bordeaux: news, business, jobs and visas, events, sport, culture, science and technology.")
    return f"""<!DOCTYPE html>
<html lang="{LANG}">
<head>
{HEAD_COMMON}
  <title>{T("All stories")} — {SITE_NAME}</title>
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta name="description" content="{desc}" />
  <link rel="canonical" href="{SITE}{prefix()}/news/" />{alternates("/news/")}
  <script src="/i18n.js"></script>
</head>
<body>
{THEME_SCRIPT}
{header_html()}
  <main class="subpage-wrap">
    <p class="label">{T("Archive")}</p>
    <h1>{T("All stories")}</h1>
    <p class="subpage-lead">{desc}</p>
    <ul class="archive-list">{items}
    </ul>
  </main>
{footer_html()}
</body>
</html>
"""


def sitemap(stories):
    newest = max(story_date(a) for a in stories).date().isoformat() if stories else None
    urls = [(f"{SITE}/", newest), (f"{SITE}/news/", newest)]
    urls += [(f"{SITE}/fr/news/", newest)]
    urls += [(f"{SITE}{pre}/news/{a['id']}", updated_iso(a)) for a in stories for pre in ("", "/fr") if not pre or a.get("fr")]
    urls += [(f"{SITE}{pre}/news/topic-{slug}", newest) for slug in TOPICS for pre in ("", "/fr")]
    urls += [(f"{SITE}/{p}", None) for p in ("about", "advertise", "privacy", "legal")]
    rows = "".join(
        f"\n  <url><loc>{html.escape(u)}</loc>{f'<lastmod>{d}</lastmod>' if d else ''}</url>" for u, d in urls
    )
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{rows}\n</urlset>\n'


def news_sitemap(stories, now):
    cutoff = (now - timedelta(days=NEWS_SITEMAP_DAYS)).date()
    recent = [a for a in stories if story_date(a).date() >= cutoff]
    entries = [("en", "", a) for a in recent] + [("fr", "/fr", {**a, **a["fr"]}) for a in recent if a.get("fr")]
    rows = "".join(f"""
  <url>
    <loc>{SITE}{pre}/news/{a['id']}</loc>
    <news:news>
      <news:publication><news:name>{SITE_NAME}</news:name><news:language>{lang}</news:language></news:publication>
      <news:publication_date>{story_date(a).date().isoformat()}</news:publication_date>
      <news:title>{html.escape(plain(a['title']))}</news:title>
    </news:news>
  </url>""" for lang, pre, a in entries)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
            f'xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">{rows}\n</urlset>\n')


def build(now=None):
    now = now or datetime.now(timezone.utc)
    stories = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    stories = sorted(stories, key=story_date, reverse=True)  # stable: keeps file order within a day
    pages = removed = 0
    global LANG
    for LANG in LANGS:
        news_dir = ROOT / ("fr/news" if LANG == "fr" else "news")
        news_dir.mkdir(parents=True, exist_ok=True)
        local = [localized(a) for a in stories]
        out = {f"{a['id']}.html": story_page(a, local) for a in local if LANG == "en" or a.get("fr")}
        pages += len(out)
        out.update({f"topic-{slug}.html": topic_page(slug, local) for slug in TOPICS})
        out["index.html"] = archive_page(local)
        for name, text in out.items():
            (news_dir / name).write_text(text, encoding="utf-8")
        for f in news_dir.glob("*.html"):
            if f.name not in out:
                f.unlink()
                removed += 1
    LANG = "en"

    (ROOT / "sitemap.xml").write_text(sitemap(stories), encoding="utf-8")
    (ROOT / "news-sitemap.xml").write_text(news_sitemap(stories, now), encoding="utf-8")
    print(f"built {pages} story pages in news/ and fr/news/ ({removed} removed), sitemap.xml, news-sitemap.xml")


if __name__ == "__main__":
    build()
    sys.exit(0)
