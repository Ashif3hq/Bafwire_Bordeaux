# Bafwire Bordeaux: map for AI agents

Local news site for Bordeaux, live since Dec 24, 2026 at https://bordeaux.bafwire.com, in **English and French**. The code comes from the Dubai edition (repo `Bafwire_Dubai`), which has the bafwire.com design. The sites share no storage or secrets. Publisher: a French business.
Plain HTML + CSS + vanilla JS, no framework. Stories live in `data/articles.json`. One Cloudflare Worker (`bafwire-bordeaux`) serves the site and the Owner Studio API. What the owner sets up on Cloudflare: `docs/setup.md`.

## Use few tokens (owner's rule)
The site grows every day; the cost of a day's work must not.
- Read this file first, then open only the files the task needs. Find the lines with `grep -n`, read that part, not the whole file.
- **Never open** `data/articles.json`, `news/`, `fr/news/` or the sitemaps. Use `python3 scripts/add_article.py --list 40` to see what exists.
- Adding stories needs no code file at all: only the template and the script below.
- Put several stories in one JSON file and run the script once. Look at each photo once, at a small size.
- After adding stories, `--check` is the test. Run the Worker tests and a browser only after changing code.
- When files or the structure change, update this map in the same commit. Keep it under about 100 lines: replace lines, do not append a history.

## Add or correct a story
1. Copy `docs/story-template.json` to a scratch file and fill it in. A JSON list adds several.
2. `python3 scripts/add_article.py /tmp/story.json` checks and saves it and rebuilds the pages. `--feature` makes the first story the front-page lead. The same `id` again replaces a story.
3. `python3 scripts/add_article.py --check` must print `OK`.
4. Commit `data/`, `assets/img/`, `news/`, `fr/news/`, `sitemap.xml` and `news-sitemap.xml`.

**Two languages, one record.** Facts, date, photo, source and links to other stories are stored once. Only the words are doubled: `title`, `excerpt`, `imageAlt`, `body`, `takeaways` in English, and the same fields under `fr`. Write both in one go from the same notes, with the same number of paragraphs. Do not make a second story or translate in a separate session.

**Rules**
- **Open every source** before using it. Every number, quote and date must be in it. `sourceUrl` is that page. Link the announcement itself when there is one.
- **Every story has a real, credited photo.** Take it yourself, or use Wikimedia Commons (public domain, CC0, CC BY, CC BY-SA). Look at it first. Save a copy about 1300px wide in `assets/img/photos/<id>.jpg`. If it shows something similar and not the actual thing, say so in `imageAlt` (both languages) and the credit.
- Say what is uncertain. Name who claims what. Plain words, short sentences, no hype, no emoji.
- **No criticising stories** (owner's rule). Write neutral, positive and interesting stories, and informative ones for newcomers. If a story only works by leaving out bad news that changes its meaning, pick another story.
- Ask the owner before covering politics, security, courts or religion.
- The script and Owner Studio refuse a story without a photo, a credit or a source (only `firsthand` and `partner` stories may lack a source). The script also requires `fr`.

Good first sources: bordeaux.fr (agenda, le-mag), bordeaux-metropole.fr, infotbm.com, bordeaux.aeroport.fr, u-bordeaux.fr, bordeaux-tourisme.com.

**Sport** (asked for by the owner, Dec 27, 2026): Union Bordeaux-Bègles (Top 14, Champions Cup) and the Girondins (Régional 1, sixth level: not in Ligue 1), then big Ligue 1 and Top 14 news. Results and what comes next, told neutrally: a defeat is a score, not a criticism. Check date, time and stadium on the club's own site, because kick-offs move after the league's first programme. No club logos, and no photos from club or press sites. Sources: top14.lnr.fr, ubbrugby.com, billetterie.girondins.com, ligue1.com.

| field | notes |
|---|---|
| `id` | `lowercase-words-with-dashes`. It is the address `/news/<id>` (French: `/fr/news/<id>`) and never changes. |
| `category` | `news` · `business` · `jobs` (Jobs & Visas) · `whatson` (What's On) · `sport` · `culture` · `tech` (Science & Tech) |
| `specLevel` | How we know it: `official` (announced by the organisation itself) · `reported` (established press or specialist firm) · `firsthand` (our own reporting) · `developing` (may still change) · `partner` (paid for or supplied; never leads the front page) |
| `date` | Exactly `Mon D, YYYY`, in English. Pages show it in the reader's language. Sorting uses it, newest first. |
| `body` | List of paragraphs, inline HTML allowed. An item starting with `<figure>` or `<blockquote>` is used as is. |
| `takeaways`, `related`, `topic` | Optional: key points, ids of related stories, slug from `data/topics.json`. |
| `updated`, `correction` | When fixing a published story: the date, and what was wrong (`fr.correction` too). Shown to readers. |
| `embeds` | Optional X posts: `[{ "handle": "@user", "tweetId": "123", "note": "what the post says" }]`. Loaded only after a tap. |
| `readTime` | Automatic. `featured` is set with `--feature`. |

## Where to change what
| task | open |
|---|---|
| A word of the interface | English: where it is used. French: `i18n.js`, between `/*FR*/` and `/*END*/` (pure JSON, English text as key; `scripts/build_pages.py` reads it too). |
| How the language is chosen | `i18n.js`: `/fr/` address, then the EN/FR button (`bordeaux_lang`), then the browser's languages, then English. In code use `T("English text")` and `fmtDate()`. |
| Front page, sections, search, saved list, reader | `index.html`, `app.js`, `styles.css` |
| Links to the other editions (footer row) | `class="editions"` in `index.html`, the four text pages and `footer_html()` in `scripts/build_pages.py`. A new edition goes in all six. |
| Christmas touch (front page) | `holiday.js`: holly on the logo, one greeting line. Stops by itself on the date in `ENDS`; after that it can be deleted with its script tag in `index.html`. |
| About, privacy, legal, advertise | `about.html`, `privacy.html`, `legal.html`, `advertise.html`: one `data-l="en"` and one `data-l="fr"` block each; change both. New localStorage keys go in `privacy.html`. |
| Story pages and sitemaps | `scripts/build_pages.py` writes `news/`, `fr/news/` and both sitemaps. Cloudflare runs it on every deploy. Never edit those files by hand. Every public page carries a robots `index` tag (owner's rule): give a new page one. Only `/owner` and the unsubscribe page are `noindex`. |
| Bing (IndexNow) | `scripts/indexnow.py`, run by `.github/workflows/indexnow.yml` after each push to main that changes `data/articles.json` (nightly merge or Owner Studio). Nothing to do by hand. The `<32 hex>.txt` file at the root is its public key; keep it. Link pages without `.html` (that address redirects). |
| Explained terms, running topics | `data/glossary.json` (`match` is a regular expression, `fr` holds the French text), `data/topics.json` |
| Labelled ads | `data/ads.json`: `headerSponsor`, `inFeed`, `articleModal`. Leave a slot out to hide it. |
| Advertising request form | `advertise.html` (`#request`), `advertise.js`, `worker/adrequest.js`. Emails each request to `ADS_EMAIL` (in `wrangler.jsonc`); stored nowhere. `i18n.js` adds the page and spot (`data-ad-spot`) to every link to the form; the names of the spots are in `adrequest.js`. Never show that address on the site. |
| Statistics | `analytics.js`, `data/analytics.json`. Google Analytics with this site's own ID (`G-JC48FYY1T6`); loads only after the reader accepts. Never use bafwire.com's IDs. Do not also fill in the Tag Manager ID: `GTM-KQFS4JLF` feeds the same property, but would miss our own events. |
| Owner Studio at /owner | `owner.html`, `owner.js`, `owner-editor.js`, `owner-photos.js`, `owner*.css` |
| Server | `worker/worker.js` (sign-in, settings), `studio.js` (team, drafts, approval, photos, publishing), `newsletter.js`, `sanitize.js` (cleans every saved story; a new story field must be added there) |
| Cloudflare | `wrangler.jsonc`, `.assetsignore` (files that must not be public), `_headers` (list every new page in it) |

Section names and source labels exist in six places: `app.js`, `scripts/build_pages.py`, `scripts/add_article.py`, `worker/worker.js`, `worker/newsletter.js`, `owner.js` (plus the menus in the HTML pages and the French in `i18n.js`). Change them together.

## Owner Studio: who can do what
- **Owner** (`OWNER_EMAIL`): everything, and alone the Newsletter tab.
- **Editor**: sees, improves and sends back journalists' stories, writes own ones. Publishes only when the owner switches on “Editors can publish without my approval” (off by default). Cannot delete stories, change settings or manage people.
- **Journalist**: own stories only, always needs approval.
- `WRITER_ROUTES` and `EDITOR_ROUTES` in `worker/studio.js` list what they may call. New routes are owner-only until added there.
- The French version is optional in the studio. A story without it is shown in English on the French pages, with a label.
- On bordeaux.bafwire.com the studio calls the Worker's workers.dev address (`WORKERS_DEV` in `owner.js`), because calls to GitHub failed with error 525 through bafwire.com. Keep `workers_dev: true`.

## Newsletter
- English only for now. Subscribers are in this Worker's KV (`subscriber:<email>`), never in Resend's contacts, which bafwire.com uses. Never touch bafwire.com's newsletter, and never add a route that lists addresses or the mail service's emails.
- Sign-up takes effect at once and sends a welcome email with an unsubscribe link. Unsubscribing deletes the address.
- An edition holds up to 8 stories of the last 8 days that no edition carried yet, without `partner` stories. The owner sends it. No daily timer: a sixth one in the Cloudflare account makes the deploy fail (free plan), so the automatic switch is hidden. How to add it back: `docs/setup.md`.
- The sign-up forms stay hidden until the three secrets are set (`/api/newsletter/status`). Never send to real people while testing: use the dev server.

## Design
Same look as bafwire.com (AJ chose it for all editions, Dec 26, 2026).
- **Header**: black bar in both themes, on every page and in the article reader, coral line under the active section, red Subscribe button (hidden on the front page while the newsletter is closed; a plain link on phones, gone below 376px).
- **Front page**: the lead photo fades down into the page (the owner loves this blend; only tune it), then section, serif headline, excerpt, facts, two `related` stories. "Latest" (6) stands beside it, below it on phones. Then Top stories (3, different sections), Editor's picks (5), More news (6). No story twice in these.
- White paper, black ink, hairline rules. Section headings are serif under a full-width thin black rule. Labels are in sentence case; colour only for section labels and the red accent.
- **Do not bring back**: number or statistics boxes, short coloured bars, letter-spaced capitals, status dots, numbered lists of stories, half-italic headlines, coloured borders on one side, rounded corners, paired big buttons, zoom, scroll or entrance animations. No glows, emoji or pill buttons.
- French emblem: blue “f”, a tricolour cockade as the full stop, a small flag strip under “Bordeaux” (`--fr-*` in `styles.css` and `owner.css`; lighter on black). `brand/`, `favicon.svg` and `assets/icons/` hold the image versions.
- Ads always carry a label. Check 1366, 1000, 390 and 340px, light and dark, English and French.

## Run and test
- Site and Owner Studio: `node worker/dev-server.mjs`, then http://localhost:8787 and /owner. Everything is pretend; sign-in codes are printed.
- `node --test worker/test.mjs`
