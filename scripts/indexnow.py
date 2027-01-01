#!/usr/bin/env python3
"""
Tell Bing (and the other IndexNow engines) which pages changed. Stdlib only.
.github/workflows/indexnow.yml runs it after every push to main that changes stories,
so it covers both the nightly pull request and Owner Studio.

  python3 scripts/indexnow.py --since <commit>   pages of the stories changed since that commit
  python3 scripts/indexnow.py --all              every page in sitemap.xml
  add --dry-run to only list the addresses

Cloudflare needs a few minutes to deploy, so it first waits until the live pages match the built ones.
The key is public by design: IndexNow checks it at <site>/<key>.txt.
"""

import argparse
import json
import re
import subprocess
import time
import urllib.error
import urllib.request

import build_pages

KEY = "c36cdadc653c9daaf1fed7c76daf0b60"
SITE = build_pages.SITE
ROOT = build_pages.ROOT
ENDPOINT = "https://api.indexnow.org/indexnow"
WAIT_SECONDS = 15 * 60


def git_show(commit, path):
    r = subprocess.run(["git", "show", f"{commit}:{path}"], cwd=ROOT, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def changed_urls(old, new):
    """Addresses of the stories that differ between two lists, with their topic and list pages."""
    strip = lambda s: {k: v for k, v in s.items() if k != "featured"}
    before = {s["id"]: strip(s) for s in old}
    after = {s["id"]: strip(s) for s in new}
    urls = []
    for i in dict.fromkeys([*after, *before]):
        a, b = after.get(i), before.get(i)
        if a == b:
            continue
        versions = [s for s in (a, b) if s]
        prefixes = ["", "/fr"] if any(s.get("fr") for s in versions) else [""]
        urls += [f"{SITE}{p}/news/{i}" for p in prefixes]
        urls += [f"{SITE}{p}/news/topic-{s['topic']}" for s in versions if s.get("topic") for p in ("", "/fr")]
    if urls:
        urls += [f"{SITE}/", f"{SITE}/news/", f"{SITE}/fr/news/"]
    return list(dict.fromkeys(urls))


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Bafwire-IndexNow/1.0", "Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except (urllib.error.URLError, TimeoutError):
        return 0, ""


def main_part(page):
    m = re.search(r"<main\b.*?</main>", page, re.S)
    return m.group(0) if m else page


def is_live(url):
    """True once the site serves what this commit builds. Lists and the front page are not compared."""
    path = url[len(SITE):]
    if path.endswith("/") or "/news/topic-" in path:
        return True
    local = ROOT / (f"{KEY}.txt" if path == f"/{KEY}.txt" else f"{path.lstrip('/')}.html")
    status, body = fetch(url)
    if not local.exists():
        return status in (404, 410)  # a removed story
    return status == 200 and main_part(body).strip() == main_part(local.read_text(encoding="utf-8")).strip()


def wait_until_live(urls):
    waiting = [f"{SITE}/{KEY}.txt", *urls]
    end = time.time() + WAIT_SECONDS
    while True:
        waiting = [u for u in waiting if not is_live(u)]
        if not waiting:
            return
        if time.time() > end:
            print("Still not as built, sending anyway:", *waiting, sep="\n  ")
            return
        time.sleep(30)


def submit(urls):
    body = json.dumps({"host": SITE.split("//")[1], "key": KEY, "keyLocation": f"{SITE}/{KEY}.txt", "urlList": urls[:10000]})
    req = urllib.request.Request(ENDPOINT, data=body.encode(), headers={"Content-Type": "application/json; charset=utf-8"})
    with urllib.request.urlopen(req, timeout=30) as r:  # any refusal raises, and the run shows as failed
        print(f"IndexNow answered {r.status} for {len(urls)} addresses")


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--since", default="")
    args.add_argument("--all", action="store_true")
    args.add_argument("--dry-run", action="store_true")
    args = args.parse_args()

    build_pages.build()
    old = git_show(args.since, "data/articles.json") if args.since else None
    # The first run (this script is new), or no usable earlier commit: send the whole site once
    if args.all or old is None or git_show(args.since, "scripts/indexnow.py") is None:
        urls = re.findall(r"<loc>(.*?)</loc>", (ROOT / "sitemap.xml").read_text(encoding="utf-8"))
        to_check = []  # all but the key file are already live
    else:
        urls = changed_urls(json.loads(old), json.loads((ROOT / "data" / "articles.json").read_text(encoding="utf-8")))
        to_check = urls
    if not urls:
        print("No page changed")
        return
    print(*urls, sep="\n")
    if not args.dry_run:
        wait_until_live(to_check)
        submit(urls)


if __name__ == "__main__":
    main()
