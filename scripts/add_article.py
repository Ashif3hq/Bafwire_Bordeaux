#!/usr/bin/env python3
"""
Add (or replace) stories in data/articles.json without opening that file.

Usage:
  python3 scripts/add_article.py new_story.json            # add one story (object) or several (list)
  python3 scripts/add_article.py new_story.json --feature  # also make it the front-page lead
  python3 scripts/add_article.py --check                   # only validate data/articles.json
  python3 scripts/add_article.py --list [N]                # print id | date | category | title (N newest)

After saving, the story pages (news/<id>.html, fr/news/<id>.html) and both sitemaps are rebuilt
by scripts/build_pages.py, so commit data/articles.json, news/, fr/ and the sitemaps.

Rules mirror validateArticlesData() in worker/worker.js, so a file
that passes here will also pass the Owner Studio save. Stdlib only.
"""

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data" / "articles.json"

CATEGORIES = ["news", "business", "jobs", "whatson", "sport", "culture", "tech"]
SPEC_LEVELS = ["official", "reported", "firsthand", "developing", "partner"]
REQUIRED = ["id", "title", "excerpt", "category", "specLevel", "date", "image", "imageCredit"]
NO_SOURCE_NEEDED = ["firsthand", "partner"]  # every other story must link what it is based on
OPTIONAL_STR = ["author", "readTime", "source", "sourceUrl", "imageCreditUrl", "imageAlt", "topic", "updated", "correction"]
WORDS_PER_MINUTE = 230
ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_STORIES = 500


def validate_story(a, label):
    errors = []
    if not isinstance(a, dict):
        return [f"{label}: not an object"]
    for k in REQUIRED:
        if not isinstance(a.get(k), str) or not a[k].strip():
            errors.append(f"{label}: missing \"{k}\"")
    if isinstance(a.get("id"), str) and not ID_RE.match(a["id"]):
        errors.append(f"{label}: id must be lowercase-words-with-dashes")
    if a.get("category") not in CATEGORIES:
        errors.append(f"{label}: category must be one of {CATEGORIES}")
    if a.get("specLevel") not in SPEC_LEVELS:
        errors.append(f"{label}: specLevel must be one of {SPEC_LEVELS}")
    body = a.get("body")
    if not isinstance(body, list) or not body or any(not isinstance(p, str) or not p.strip() for p in body):
        errors.append(f"{label}: body must be a non-empty list of paragraph strings")
    if "takeaways" in a and (not isinstance(a["takeaways"], list) or any(not isinstance(t, str) for t in a["takeaways"])):
        errors.append(f"{label}: takeaways must be a list of strings")
    for k in OPTIONAL_STR:
        if k in a and not isinstance(a[k], str):
            errors.append(f"{label}: \"{k}\" must be a string")
    if a.get("specLevel") not in NO_SOURCE_NEEDED:
        for k in ("source", "sourceUrl"):
            if not a.get(k):
                errors.append(f"{label}: missing \"{k}\" (every story links its source)")
    if "fr" in a:
        fr = a["fr"] if isinstance(a["fr"], dict) else {}
        if not (fr.get("title") and fr.get("excerpt") and isinstance(fr.get("body"), list) and fr["body"]):
            errors.append(f"{label}: \"fr\" needs title, excerpt and body")
    if "related" in a and (not isinstance(a["related"], list) or any(not isinstance(r, str) for r in a["related"])):
        errors.append(f"{label}: related must be a list of story ids")
    if "featured" in a and not isinstance(a["featured"], bool):
        errors.append(f"{label}: featured must be true/false")
    if "embeds" in a and not isinstance(a["embeds"], list):
        errors.append(f"{label}: embeds must be a list")
    for k in ("date", "updated"):
        if not isinstance(a.get(k), str):
            continue
        try:
            datetime.strptime(a[k], "%b %d, %Y")
        except ValueError:
            errors.append(f"{label}: {k} must look like \"Dec 21, 2026\" (it drives sorting)")
    return errors


def read_time(a):
    """Reading time counted from the text itself, so the label is always true."""
    text = " ".join([a["excerpt"], *a.get("takeaways", []), *a["body"]])
    words = len(re.sub(r"<[^>]+>", "", text).split())
    return f"{max(1, -(-words // WORDS_PER_MINUTE))} min read"


def validate_all(stories):
    errors = []
    if not isinstance(stories, list):
        return ["articles.json must be a list"]
    if len(stories) > MAX_STORIES:
        errors.append(f"too many stories ({len(stories)} > {MAX_STORIES})")
    seen = set()
    for i, a in enumerate(stories):
        errors += validate_story(a, f"story {i + 1} ({a.get('id', '?') if isinstance(a, dict) else '?'})")
        if isinstance(a, dict):
            if a.get("id") in seen:
                errors.append(f"duplicate id: {a.get('id')}")
            seen.add(a.get("id"))
    for a in stories:
        for r in (a.get("related") or []) if isinstance(a, dict) else []:
            if r not in seen:
                errors.append(f"{a.get('id')}: related story does not exist: {r}")
    if sum(1 for a in stories if isinstance(a, dict) and a.get("featured")) > 1:
        errors.append("more than one story has \"featured\": true (only the lead should)")
    return errors


def load():
    return json.loads(DATA_PATH.read_text(encoding="utf-8"))


def save(stories):
    DATA_PATH.write_text(json.dumps(stories, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def tidy(a):
    """French spacing (no line break before : ; ? ! » € % or inside numbers), and %27 for ' in links,
    which the Owner Studio refuses."""
    def fr(x):
        if isinstance(x, list):
            return [fr(i) for i in x]
        if not isinstance(x, str):
            return x
        x = re.sub(r" (?=[:;?!»€%])", "\u00a0", x).replace("« ", "«\u00a0")
        return re.sub(r"(?<=\d) (?=\d{3}(?!\d))", "\u00a0", x)

    a["fr"] = {k: fr(v) for k, v in a["fr"].items()}
    for k in ("sourceUrl", "imageCreditUrl"):
        if a.get(k):
            a[k] = a[k].replace("'", "%27")


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    stories = load()

    if argv[0] == "--list":
        if len(argv) > 1:
            stories = sorted(stories, key=lambda a: datetime.strptime(a["date"], "%b %d, %Y"), reverse=True)[:int(argv[1])]
        for a in stories:
            star = "*" if a.get("featured") else " "
            print(f"{star} {a['id']} | {a['date']} | {a['category']} | {a['title']}")
        return 0

    if argv[0] == "--check":
        errors = validate_all(stories)
        print("\n".join(errors) if errors else f"OK: {len(stories)} stories valid")
        return 1 if errors else 0

    incoming = json.loads(Path(argv[0]).read_text(encoding="utf-8"))
    if isinstance(incoming, dict):
        incoming = [incoming]
    feature = "--feature" in argv[1:]

    errors = []
    for i, a in enumerate(incoming):
        errors += validate_story(a, f"new story {i + 1}")
        if isinstance(a, dict) and "fr" not in a:
            errors.append(f"new story {i + 1}: missing \"fr\" (every new story is in English and French)")
        elif isinstance(a, dict) and len(a["fr"].get("body", [])) != len(a.get("body", [])):
            errors.append(f"new story {i + 1}: French and English need the same number of paragraphs")
    if errors:
        print("\n".join(errors))
        return 1

    for a in incoming:
        tidy(a)
        a["readTime"] = read_time(a)

    by_id = {a["id"]: i for i, a in enumerate(stories)}
    for a in reversed(incoming):
        if a["id"] in by_id:
            stories[by_id[a["id"]]] = a          # replace in place (edit/correction)
            print(f"replaced {a['id']}")
        else:
            stories.insert(0, a)                 # newest first
            print(f"added {a['id']}")
        by_id = {s["id"]: i for i, s in enumerate(stories)}

    if feature:
        lead_id = incoming[0]["id"]
        for s in stories:
            s.pop("featured", None)
        stories[by_id[lead_id]]["featured"] = True
        print(f"lead story is now {lead_id}")

    errors = validate_all(stories)
    if errors:
        print("Not saved:\n" + "\n".join(errors))
        return 1
    save(stories)
    print(f"saved {len(stories)} stories to data/articles.json")
    import build_pages  # same folder: writes news/<id>.html, sitemap.xml, news-sitemap.xml
    build_pages.build()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
