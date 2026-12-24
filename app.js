/* ==========================================================================
   Bafwire Bordeaux — front page, listings and article reader. T() and fmtDate() come from i18n.js
   ========================================================================== */

const CATEGORY_LABELS = {
  news: T("News"),
  business: T("Business"),
  jobs: T("Jobs & Visas"),
  whatson: T("What’s On"),
  culture: T("Culture"),
  tech: T("Science & Tech")
};

// How each story is known. Same keys in scripts/build_pages.py, scripts/add_article.py, worker/ and owner.js.
const SOURCE_LABELS = {
  official: T("Official source"),
  reported: T("Reported"),
  firsthand: T("Our reporting"),
  developing: T("Developing"),
  partner: T("Partner content")
};

// Filled from data/articles.json, data/topics.json and data/glossary.json at start-up
const ARTICLES = [];
let TOPICS = {};
let GLOSSARY = [];
let loadState = "loading"; // loading | ready | failed

/* ==========================================================================
   State Management
   ========================================================================== */
const state = {
  category: "all",
  search: "",
  showSavedOnly: false,
  activeArticleId: null,
  savedIds: new Set(JSON.parse(localStorage.getItem("bordeaux_saved") || "[]")),
  readIds: new Set(JSON.parse(localStorage.getItem("bordeaux_read") || "[]")),
  // Stories dated after the reader's previous visit get a "New" tag
  lastVisit: Number(localStorage.getItem("bordeaux_last_visit") || 0),
  theme: localStorage.getItem("bordeaux_theme") || "light"
};

let adsConfig = { enabled: false };

function persistSaved() {
  localStorage.setItem("bordeaux_saved", JSON.stringify([...state.savedIds]));
  const badge = document.getElementById("savedCount");
  badge.textContent = state.savedIds.size;
  badge.dataset.count = String(state.savedIds.size);
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.remove("show"), 2400);
}

/* ==========================================================================
   Theme Toggle
   ========================================================================== */
function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("bordeaux_theme", theme);
  const label = document.getElementById("themeLabel");
  if (label) label.textContent = T(theme === "dark" ? "Light mode" : "Dark mode");
  const btn = document.getElementById("themeToggleBtn");
  if (btn) btn.setAttribute("aria-label", T(theme === "dark" ? "Switch to light mode" : "Switch to dark mode"));
}

/* ==========================================================================
   Rendering helpers
   ========================================================================== */
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);

const CATEGORY_DESCRIPTIONS = {
  news: T("What is happening in Bordeaux, and what it means for people who live here."),
  business: T("Companies, the economy, property and money in the metropolitan area."),
  jobs: T("Work permits, visas, pay and hiring, explained in plain words."),
  whatson: T("Events, exhibitions, food and family days out."),
  culture: T("Heritage, art, music and the people behind them."),
  tech: T("Research, start-ups, space and the technology built or used in Bordeaux.")
};

const SOURCE_NOTES = {
  official: T("Based on an announcement, document or data from the organisation itself, linked above."),
  reported: T("Based on published reporting by an established news outlet or specialist firm, credited above."),
  firsthand: T("Reported by Bafwire Bordeaux from interviews or documents we gathered ourselves."),
  developing: T("An early account. Details may change and we update the story when they do."),
  partner: T("Paid for or supplied by a partner. It is not independent reporting.")
};

const HOME_RIVER_COUNT = 8;
const LISTING_PAGE_SIZE = 12;

const specLabel = a => SOURCE_LABELS[a.specLevel] || "";
const specNote = a => SOURCE_NOTES[a.specLevel] || "";

function parseDate(article) {
  const t = Date.parse(article.date);
  return Number.isNaN(t) ? 0 : t;
}

function byNewest(list) {
  return [...list].sort((a, b) => parseDate(b) - parseDate(a));
}

function escapeAttr(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/* Every story has a real page at /news/<id> (built by scripts/build_pages.py), which is what
   search engines index. Links point there; a normal click opens the reader in place and shows
   the same address. Opened from disk there are no such pages, so links fall back to #<id>. */
const REAL_URLS = /^https?:$/.test(location.protocol);
if (REAL_URLS) {
  // Keeps paths like assets/... and data/... working while the address bar shows /news/<id>
  const base = document.createElement("base");
  base.href = "/";
  document.head.prepend(base);
}

// French pages exist only for stories with a French version (localize() keeps the `fr` field)
const storyPath = article => (LANG === "fr" && article.fr ? "/fr/news/" : "/news/");

/* The story in the reader's language. Facts such as date, photo and source are shared. */
function localize(story) {
  const a = LANG === "fr" && story.fr ? { ...story, ...story.fr } : { ...story };
  if (a.readTime) a.readTime = T("{n} min read", { n: parseInt(a.readTime, 10) });
  return a;
}

function articleHref(article) {
  return `${REAL_URLS ? storyPath(article) : "#"}${encodeURIComponent(article.id)}`;
}

/* Story id in a path like /news/some-story or /fr/news/some-story, or "" */
function storyIdFromPath(pathname) {
  const m = pathname.match(/^(?:\/fr)?\/news\/([a-z0-9]+(?:-[a-z0-9]+)*)$/);
  return m ? m[1] : "";
}

function renderArt(article) {
  if (!article.image) return "";
  return `<img class="art-photo" src="${escapeAttr(article.image)}" alt="${escapeAttr(article.imageAlt || "")}" loading="lazy" decoding="async" />`;
}

function thumb(article) {
  return `<div class="thumb">${renderArt(article)}</div>`;
}

function isNewForReader(article) {
  if (!state.lastVisit || state.readIds.has(article.id)) return false;
  // Dates have no time of day, so "new" means published on a later day than the last visit
  const lastDay = new Date(state.lastVisit); lastDay.setHours(23, 59, 59, 999);
  return parseDate(article) > lastDay.getTime();
}

function readClass(article) {
  return state.readIds.has(article.id) ? "is-read" : "";
}

function createMetaRow(article, { showLabel = true } = {}) {
  const label = CATEGORY_LABELS[article.category] || article.category;
  const spec = specLabel(article);
  const status = isNewForReader(article)
    ? `<span class="new-tag">${T("New")}</span>`
    : state.readIds.has(article.id) ? `<span class="read-mark">${T("Read")}</span>` : "";
  const english = LANG === "fr" && !article.fr ? `<span class="read-mark">${T("In English")}</span>` : "";
  return `
    <div class="story-kicker">
      ${status}${english}
      <span class="cat-tag" data-cat="${article.category}">${label}</span>
      ${(showLabel || article.specLevel === "partner") && spec ? `<span class="spec-badge" data-level="${article.specLevel}" title="${escapeAttr(specNote(article))}">${spec}</span>` : ""}
    </div>
  `;
}

/* Partner content is always labelled, even where other source labels are hidden */
function partnerTag(article) {
  return article.specLevel === "partner" ? `<span class="spec-badge" data-level="partner">${SOURCE_LABELS.partner}</span>` : "";
}

function saveButton(article) {
  const isSaved = state.savedIds.has(article.id);
  return `
    <button type="button" class="bookmark-btn ${isSaved ? "saved" : ""}" data-save-id="${article.id}" aria-pressed="${isSaved}" aria-label="${T(isSaved ? "Remove from saved stories" : "Save story for later")}">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="${isSaved ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>
      </svg>
      ${T(isSaved ? "Saved" : "Save")}
    </button>
  `;
}

function byline(article, { withSave = false } = {}) {
  return `
    <div class="byline">
      <span class="b-date">${fmtDate(article.date)}</span>
      ${article.readTime ? `<span class="b-time">${article.readTime}</span>` : ""}
      ${withSave ? saveButton(article) : ""}
    </div>
  `;
}

function isHomeView() {
  return state.category === "all" && !state.topic && !state.search.trim() && !state.showSavedOnly;
}

function toggleSave(id, event) {
  if (event) { event.preventDefault(); event.stopPropagation(); }
  if (state.savedIds.has(id)) {
    state.savedIds.delete(id);
    showToast(T("Removed from saved stories"));
  } else {
    state.savedIds.add(id);
    showToast(T("Saved. Find it under Saved at the top of the page."));
    trackEvent("bookmark", { article_id: id });
  }
  persistSaved();
  renderAll();
  if (state.activeArticleId === id) updateModalSaveButton(id);
}

/* ==========================================================================
   Front page
   ========================================================================== */
const isPartner = a => a.specLevel === "partner";

/* Mix up to `max` partner stories into a news list: never first, then every few items. */
function mixPartner(news, partner, { max, every = 4, count }) {
  const out = [];
  const pool = partner.slice(0, max);
  let n = 0;
  for (const a of news) {
    if (out.length >= count) break;
    out.push(a);
    n++;
    if (pool.length && n % every === 0 && out.length < count) out.push(pool.shift());
  }
  return out;
}

// Keep the front page varied: `list` in order, but at most `perTopic` stories from one running
// topic and `perCat` from one section, counting what is already in `shown`.
function pickVaried(list, count, shown, { perTopic = 1, perCat = 3 } = {}) {
  const topics = {}, cats = {};
  shown.forEach(a => { if (a.topic) topics[a.topic] = (topics[a.topic] || 0) + 1; });
  const out = [];
  for (const a of list) {
    if (out.length >= count) break;
    if (shown.has(a)) continue;
    if (a.topic && (topics[a.topic] || 0) >= perTopic) continue;
    if ((cats[a.category] || 0) >= perCat) continue;
    if (a.topic) topics[a.topic] = (topics[a.topic] || 0) + 1;
    cats[a.category] = (cats[a.category] || 0) + 1;
    out.push(a);
  }
  return out;
}

// Partner content never leads or fills Top stories, and only one at a time is mixed into Latest.
function pickFrontPage() {
  const newest = byNewest(ARTICLES);
  const news = newest.filter(a => !isPartner(a));
  const lead = ARTICLES.find(a => a.featured && !isPartner(a)) || news[0] || newest[0];
  const shown = new Set([lead]);
  const secondary = pickVaried(news, 3, shown, { perCat: 1, perTopic: 0 });
  secondary.forEach(a => shown.add(a));
  const river = mixPartner(pickVaried(news, HOME_RIVER_COUNT, shown), newest.filter(isPartner),
    { max: 1, every: 3, count: HOME_RIVER_COUNT });
  river.forEach(a => shown.add(a));
  // Editor's picks: one strong story per section, not repeated from above
  const rank = a => (a.specLevel === "firsthand" ? 2 : a.specLevel === "developing" ? 0 : 1);
  const pool = news.filter(a => !a.topic).sort((x, y) => rank(y) - rank(x));
  const picks = [...pickVaried(pool, 5, shown, { perCat: 1 })];
  if (picks.length < 5) picks.push(...pickVaried(pool, 5 - picks.length, new Set([...shown, ...picks]), { perCat: 2 }));
  return { lead, secondary, river, picks, shown };
}

// Italicise the part after an em dash or colon, like a magazine cover line.
function heroTitleHtml(title) {
  const m = String(title).match(/^(.{12,}?)(\s*[—:–]\s*)(.{6,})$/);
  if (!m) return title;
  const sep = m[2].trim() === ":" ? (LANG === "fr" ? "\u00a0: " : ": ") : "—";
  return `${m[1]}${sep}<em>${m[3]}</em>`;
}

function heroStats() {
  const newest = Math.max(...ARTICLES.map(parseDate));
  const weekAgo = newest - 7 * 864e5;
  const thisWeek = ARTICLES.filter(a => parseDate(a) > weekAgo).length;
  const official = ARTICLES.filter(a => a.specLevel === "official").length;
  const pct = Math.round((official / ARTICLES.length) * 100);
  return [
    { value: thisWeek, label: T("Stories this week") },
    { value: `${pct}%`, label: T("From official sources") },
    { value: new Set(ARTICLES.map(a => a.source).filter(Boolean)).size, label: T("Sources cited") }
  ];
}

function renderHero(lead) {
  const hero = document.getElementById("hero");
  const today = new Date().toLocaleDateString(LANG === "fr" ? "fr-FR" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
  hero.innerHTML = `
    <div class="hero-media">${renderArt(lead).replace('loading="lazy"', 'loading="eager" fetchpriority="high"')}</div>
    <div class="container hero-inner">
      <div class="hero-copy">
        <p class="eyebrow"><span class="eyebrow-rule"></span><span>${today}</span><span class="hero-kicker">${CATEGORY_LABELS[lead.category] || ""}</span></p>
        <h1 class="hero-title ${lead.title.length > 72 ? "is-long" : lead.title.length > 46 ? "is-medium" : ""}"><a href="${articleHref(lead)}">${heroTitleHtml(lead.title)}</a></h1>
        <p class="hero-dek">${lead.excerpt}</p>
        <div class="hero-meta">
          ${isNewForReader(lead) ? `<span class="new-tag">${T("New")}</span>` : ""}
          <span>${lead.readTime || ""}</span>
          ${specLabel(lead) ? `<span class="spec-badge" data-level="${lead.specLevel}">${specLabel(lead)}</span>` : ""}
          ${saveButton(lead)}
        </div>
        <div class="hero-actions">
          <a class="btn btn-solid" href="${articleHref(lead)}">${T("Read the story")}</a>
          <a class="btn btn-outline" href="#section/whatson">${T("See what’s on")}</a>
        </div>
        <div class="hero-stats">
          ${heroStats().map(st => `<div class="hero-stat"><strong>${st.value}</strong><span>${st.label}</span></div>`).join("")}
        </div>
      </div>
    </div>
    ${lead.imageCredit ? `<div class="hero-credit">${lead.imageCredit}</div>` : ""}
  `;
}

function renderFrontTop(front) {
  const { lead, secondary, picks } = front;
  renderHero(lead);

  document.getElementById("secondaryStories").innerHTML = secondary.map(a => `
    <article class="secondary-item ${readClass(a)}">
      <a class="story-link" href="${articleHref(a)}" tabindex="-1" aria-hidden="true">${thumb(a)}</a>
      <div>
        ${createMetaRow(a, { showLabel: false })}
        <a class="story-link" href="${articleHref(a)}">
          <h3 class="headline">${a.title}</h3>
          <p class="dek">${a.excerpt}</p>
        </a>
        ${byline(a)}
      </div>
    </article>
  `).join("");

  // With few stories there is nothing left to pick: give the row to Top stories
  document.getElementById("frontTop").classList.toggle("no-picks", !picks.length);
  document.getElementById("trendingList").innerHTML = picks.map(a => `
    <li class="${readClass(a)}">
      <div>
        <a class="story-link" href="${articleHref(a)}"><h3 class="headline">${a.title}</h3></a>
        <div class="byline"><span class="cat-tag" data-cat="${a.category}">${CATEGORY_LABELS[a.category]}</span>${partnerTag(a)}</div>
      </div>
    </li>
  `).join("");
}

/* Running topics: one strip on the front page instead of many separate stories */
function topicStories(slug) {
  return byNewest(ARTICLES.filter(a => a.topic === slug));
}
function renderTopicStrip() {
  const box = document.getElementById("topicStrip");
  const live = Object.keys(TOPICS).map(slug => ({ slug, ...TOPICS[slug], stories: topicStories(slug) }))
    .filter(tp => tp.stories.length >= 3)
    .sort((x, y) => parseDate(y.stories[0]) - parseDate(x.stories[0])).slice(0, 2);
  box.hidden = !live.length;
  box.innerHTML = live.map(tp => `
    <div class="topic-block">
      <div class="topic-intro">
        <p class="eyebrow"><span class="eyebrow-rule"></span>${T("Running story")}</p>
        <h2 class="headline"><a href="#topic/${tp.slug}">${tp.title}</a></h2>
        <p class="dek">${tp.description}</p>
        <a class="topic-all" href="#topic/${tp.slug}">${T("All {n} stories ›", { n: tp.stories.length })}</a>
      </div>
      <ul class="topic-list">
        ${tp.stories.slice(0, 4).map(a => `<li><a class="story-link" href="${articleHref(a)}"><h3 class="headline">${a.title}</h3></a></li>`).join("")}
      </ul>
    </div>`).join("");
}

/* Picked for you: unread stories from the sections this reader opens most */
function renderForYou(front) {
  const box = document.getElementById("forYou");
  if (!state.readIds.size) { box.hidden = true; return; }
  const counts = {};
  ARTICLES.filter(a => state.readIds.has(a.id)).forEach(a => { counts[a.category] = (counts[a.category] || 0) + 1; });
  const ranked = Object.keys(counts).sort((x, y) => counts[y] - counts[x]);
  const onPage = new Set([front.lead, ...front.secondary]);
  const pool = byNewest(ARTICLES.filter(a => !state.readIds.has(a.id) && !onPage.has(a)));
  const picks = [...pool.filter(a => ranked.includes(a.category))
    .sort((x, y) => ranked.indexOf(x.category) - ranked.indexOf(y.category)), ...pool]
    .filter((a, i, arr) => arr.indexOf(a) === i).slice(0, 4);
  if (!picks.length) { box.hidden = true; return; }
  box.hidden = false;
  document.getElementById("forYouNote").textContent =
    T("Because you read {x}", { x: ranked.slice(0, 2).map(c => CATEGORY_LABELS[c]).join(T(" and ")) });
  document.getElementById("forYouGrid").innerHTML = picks.map(a => `
    <article>
      <a class="story-link" href="${articleHref(a)}">
        ${thumb(a)}
        <div>
          ${createMetaRow(a, { showLabel: false })}
          <h3 class="headline">${a.title}</h3>
        </div>
      </a>
    </article>
  `).join("");
}

function riverItem(article) {
  const d = new Date(parseDate(article));
  const dayLabel = parseDate(article)
    ? d.toLocaleDateString(LANG === "fr" ? "fr-FR" : "en-US", { month: "short", day: "numeric" })
    : article.date;
  return `
    <article class="river-item ${readClass(article)}">
      <div class="river-date"><strong>${dayLabel}</strong>${article.readTime || ""}</div>
      <div>
        ${createMetaRow(article)}
        <a class="story-link" href="${articleHref(article)}">
          <h3 class="headline">${article.title}</h3>
          <p class="dek">${article.excerpt}</p>
        </a>
        ${byline(article, { withSave: true })}
      </div>
      <a class="story-link" href="${articleHref(article)}" tabindex="-1" aria-hidden="true">${thumb(article)}</a>
    </article>
  `;
}

const storyCount = n => T(n === 1 ? "{n} story" : "{n} stories", { n });

function filteredList() {
  const query = state.search.trim().toLowerCase();
  return byNewest(ARTICLES.filter(article => {
    if (state.showSavedOnly && !state.savedIds.has(article.id)) return false;
    if (state.topic && article.topic !== state.topic) return false;
    if (state.category !== "all" && article.category !== state.category) return false;
    if (query) {
      const hay = `${article.title} ${article.excerpt} ${CATEGORY_LABELS[article.category]} ${specLabel(article)} ${(article.body || []).join(" ")}`.toLowerCase();
      return hay.includes(query);
    }
    return true;
  }));
}

function renderListingHeader(count) {
  const title = document.getElementById("listingTitle");
  const desc = document.getElementById("listingDesc");
  const q = state.search.trim();
  if (state.showSavedOnly) {
    title.textContent = T("Saved stories");
    desc.textContent = count
      ? T("Stories you saved on this device. They stay here until you remove them.")
      : T("Nothing saved yet. Use Save on any story to keep it for later.");
  } else if (state.topic && TOPICS[state.topic]) {
    title.textContent = TOPICS[state.topic].title;
    desc.textContent = TOPICS[state.topic].description;
  } else if (q) {
    title.textContent = T("Results for “{x}”", { x: q });
    desc.textContent = storyCount(count) + (state.category !== "all" ? T(" in {x}", { x: CATEGORY_LABELS[state.category] }) : "");
  } else {
    title.textContent = CATEGORY_LABELS[state.category];
    desc.textContent = CATEGORY_DESCRIPTIONS[state.category] || "";
    const unread = ARTICLES.filter(a => a.category === state.category && !state.readIds.has(a.id)).length;
    if (unread && state.readIds.size) desc.textContent += T(" {n} you haven’t read yet.", { n: unread });
  }
}

function renderRiver(list, { heading, total, showMore }) {
  document.getElementById("gridHeading").textContent = heading;
  document.getElementById("gridCount").textContent = total != null ? storyCount(total) : "";
  const grid = document.getElementById("articlesGrid");
  const more = document.getElementById("loadMoreBtn");
  more.hidden = !showMore;

  if (!list.length) {
    grid.innerHTML = `
      <div class="empty-state">
        <h3>${T(state.showSavedOnly ? "No saved stories yet" : "No stories found")}</h3>
        <p>${T(state.showSavedOnly ? "Use Save on any story to build your reading list." : "Try a different search, or pick another section.")}</p>
      </div>
    `;
    return;
  }
  grid.innerHTML = list.map(riverItem).join("");
}

function renderSidebarAd() {
  const slot = document.getElementById("sidebarAd");
  if (!slot) return;
  const ad = adsConfig?.enabled && adsConfig.inFeed;
  slot.innerHTML = ad ? `
    <div class="ad-label">${T("Advertisement")}</div>
    <aside class="ad-card" aria-label="${T("Advertisement")}">
      <span class="ad-card-badge">${T(ad.badge)}</span>
      <h3 class="ad-card-title">${T(ad.title)}</h3>
      <p class="ad-card-excerpt">${T(ad.excerpt)}</p>
      <a href="${ad.url}" target="_blank" rel="noopener sponsored" class="ad-card-cta" data-ad-slot="sidebar">${T(ad.cta)}</a>
    </aside>
  ` : "";
}

function renderSectionFronts(front) {
  const { shown } = front;
  const topBlock = new Set([front.lead, ...front.secondary]);
  const wrap = document.getElementById("sectionFronts");
  const blocks = CATEGORY_ORDER.map(cat => {
    // Prefer stories not already on the page; top up from the Latest list if a section is thin.
    const inCatAll = byNewest(ARTICLES.filter(a => a.category === cat && !topBlock.has(a)));
    const topicSeen = new Set();
    const inCat = inCatAll.filter(a => !a.topic || (!topicSeen.has(a.topic) && topicSeen.add(a.topic)));
    const ordered = [...inCat.filter(a => !shown.has(a)), ...inCat.filter(a => shown.has(a))];
    // At most two partner stories per section block, never as the main item.
    const items = mixPartner(ordered.filter(a => !isPartner(a)), ordered.filter(a => isPartner(a) && !shown.has(a)),
      { max: 2, every: 1, count: 4 });
    // A block needs enough stories to fill the row and at least one that is not on the page yet.
    if (items.length < 3 || items.every(i => shown.has(i))) return "";
    return `
      <section class="section-front reveal" aria-labelledby="sf-${cat}">
        <div class="section-rule">
          <h2 id="sf-${cat}"><button type="button" data-goto-cat="${cat}">${CATEGORY_LABELS[cat]}</button></h2>
          <button type="button" class="more-link" data-goto-cat="${cat}">${T("More in {x} ›", { x: CATEGORY_LABELS[cat] })}</button>
        </div>
        <div class="section-front-grid">
          ${items.map((a, i) => `
            <article class="sf-item ${i === 0 ? "sf-main" : ""} ${readClass(a)}">
              <a class="story-link" href="${articleHref(a)}" tabindex="-1" aria-hidden="true">${thumb(a)}</a>
              <div>
                ${isPartner(a) ? `<div class="story-kicker">${partnerTag(a)}</div>` : ""}
                <a class="story-link" href="${articleHref(a)}">
                  <h3 class="headline">${a.title}</h3>
                  ${i === 0 ? `<p class="dek">${a.excerpt}</p>` : ""}
                </a>
                ${byline(a)}
              </div>
            </article>
          `).join("")}
        </div>
      </section>
    `;
  }).join("");
  wrap.innerHTML = blocks;
}

function renderAll() {
  const home = isHomeView();
  document.getElementById("topicStrip").hidden = true;
  if (!ARTICLES.length) {
    // Nothing to show yet: keep the page quiet while loading, explain if loading failed
    ["frontTop", "hero", "forYou", "listingHeader", "sectionFronts"].forEach(id => { document.getElementById(id).hidden = true; });
    document.getElementById("loadMoreBtn").hidden = true;
    document.getElementById("articlesGrid").innerHTML = loadState === "failed"
      ? `<div class="empty-state"><h3>${T("The stories did not load")}</h3><p>${T('Check your connection and reload the page, or browse <a href="/news/">all stories</a>.')}</p></div>`
      : loadState === "ready" ? `<div class="empty-state"><h3>${T("The first stories are on their way")}</h3><p>${T("Bafwire Bordeaux is getting ready. Please come back soon.")}</p></div>` : "";
    renderSidebarAd();
    return;
  }
  document.getElementById("frontTop").hidden = !home;
  document.getElementById("hero").hidden = !home;
  if (!home) document.getElementById("forYou").hidden = true;
  document.getElementById("listingHeader").hidden = home;
  document.getElementById("sectionFronts").hidden = !home;

  if (home && ARTICLES.length) {
    const front = pickFrontPage();
    renderFrontTop(front);
    renderRiver(front.river, { heading: T("Latest"), showMore: false });
    renderTopicStrip();
    renderSectionFronts(front);
    renderForYou(front);
  } else {
    const list = filteredList();
    renderListingHeader(list.length);
    const page = list.slice(0, state.listLimit);
    const heading = T(state.showSavedOnly ? "Your list" : state.search.trim() ? "Results" : "Latest");
    renderRiver(page, { heading, total: list.length, showMore: list.length > page.length });
    document.getElementById("sectionFronts").innerHTML = "";
  }
  renderSidebarAd();
  syncNavState();
  observeReveals();
}

function syncNavState() {
  document.querySelectorAll(".nav-tab").forEach(tab => {
    const active = !state.showSavedOnly && !state.topic && tab.dataset.category === state.category;
    tab.classList.toggle("active", active);
    if (active) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
  });
  const savedBtn = document.getElementById("savedToggleBtn");
  savedBtn.setAttribute("aria-pressed", String(state.showSavedOnly));
}

function setView({ category = "all", saved = false, topic = "", keepSearch = false } = {}) {
  state.topic = topic;
  state.category = category;
  state.showSavedOnly = saved;
  state.listLimit = LISTING_PAGE_SIZE;
  if (!keepSearch) {
    state.search = "";
    document.getElementById("searchInput").value = "";
  }
  if (state.activeArticleId) closeModal({ silent: true });
  renderAll();
  window.scrollTo({ top: 0 });
}

/* ==========================================================================
   Article reader (full page, shown at /news/<article-id>)
   ========================================================================== */
function updateModalSaveButton(id) {
  const isSaved = state.savedIds.has(id);
  document.getElementById("modalSaveLabel").textContent = T(isSaved ? "Saved" : "Save");
  document.getElementById("modalSaveBtn").setAttribute("aria-pressed", String(isSaved));
}

// X posts load only after the reader asks for one (GDPR). The static pages use the same code: EMBED_SCRIPT in build_pages.py.
document.addEventListener("click", event => {
  const button = event.target.closest(".x-embed-gate button");
  if (!button) return;
  const gate = button.parentElement;
  const frame = document.createElement("iframe");
  frame.className = "x-embed-frame";
  frame.src = gate.dataset.src;
  frame.title = gate.dataset.title;
  frame.allowFullscreen = true;
  gate.replaceWith(frame);
  frame.focus();
});

function renderEmbeds(article) {
  if (!Array.isArray(article.embeds) || !article.embeds.length) return "";
  const dark = state.theme === "dark" ? "dark" : "light";
  const cards = article.embeds.map(embed => {
    const profile = `https://x.com/${String(embed.handle || "").replace(/^@/, "")}`;
    const status = `https://x.com/i/web/status/${embed.tweetId}`;
    const src = `https://platform.twitter.com/embed/Tweet.html?id=${encodeURIComponent(embed.tweetId)}&theme=${dark}&dnt=true`;
    return `
      <figure class="x-embed-card">
        <div class="x-embed-head">
          <span class="x-embed-badge">${T("Post on X")}</span>
          <span class="x-embed-credit">${T("Credit:")} <a href="${profile}" target="_blank" rel="noopener noreferrer">${embed.handle}</a></span>
        </div>
        <div class="x-embed-gate" data-src="${src}" data-title="Post by ${escapeAttr(embed.handle)} on X">
          <button type="button" class="btn btn-outline btn-sm">${T("Show post")}</button>
          <p>${T("Loading it connects you to X, which receives data such as your IP address.")} <a href="/privacy.html#x-posts">${T("Privacy")}</a></p>
        </div>
        ${embed.note ? `<figcaption class="x-embed-note">${embed.note}</figcaption>` : ""}
        <a class="x-embed-link" href="${status}" target="_blank" rel="noopener noreferrer">${T("View the original post on X")}</a>
      </figure>
    `;
  }).join("");
  return `<div class="x-embed-grid">${cards}</div>`;
}

// The next unread story in the same section, else the newest unread story anywhere
function upNextFor(article) {
  const unread = byNewest(ARTICLES.filter(a => a.id !== article.id && !state.readIds.has(a.id)));
  return unread.find(a => a.category === article.category) || unread[0] || null;
}

function markRead(id) {
  if (state.readIds.has(id)) return;
  state.readIds.add(id);
  // Keep the list bounded so localStorage never grows without limit
  const list = [...state.readIds].slice(-300);
  state.readIds = new Set(list);
  localStorage.setItem("bordeaux_read", JSON.stringify(list));
  renderAll();
}

/* Hand-picked related stories first, then the same running topic, then the same section */
function relatedFor(article) {
  const picked = (article.related || []).map(id => ARTICLES.find(a => a.id === id)).filter(Boolean);
  const topical = article.topic ? topicStories(article.topic).filter(a => a.id !== article.id) : [];
  const others = byNewest(ARTICLES.filter(a => a.id !== article.id));
  const same = others.filter(a => a.category === article.category);
  const rest = others.filter(a => a.category !== article.category);
  return [...new Set([...picked, ...topical, ...same, ...rest])].slice(0, 3);
}

/* Explain technical terms: the first use of each glossary term in a story becomes a small button
   that opens its definition. scripts/build_pages.py does the same for the static pages. */
const MAX_TERMS = 5;
function explainTerms(paragraphs) {
  const used = new Set();
  return paragraphs.map(p => {
    if (/^\s*<(figure|blockquote)\b/i.test(p)) return p;
    let inLink = false;
    return p.split(/(<[^>]+>)/).map(part => {
      if (part.startsWith("<")) {
        if (/^<a\b/i.test(part)) inLink = true;
        if (/^<\/a/i.test(part)) inLink = false;
        return part;
      }
      if (inLink) return part;
      for (const g of GLOSSARY) {
        if (used.size >= MAX_TERMS) break;
        if (used.has(g.id)) continue;
        const m = part.match(new RegExp(`(^|[^\\w-])(${g.match})(?![\\w-])`, "i"));
        if (!m) continue;
        used.add(g.id);
        const at = m.index + m[1].length;
        const html = `<button type="button" class="term" popovertarget="term-${g.id}">${m[2]}</button><span popover class="term-pop" id="term-${g.id}"><strong>${(LANG === "fr" && g.fr?.term) || g.term}</strong> ${(LANG === "fr" && g.fr?.text) || g.text}</span>`;
        // Only one term per run of text, so a definition is never searched for other terms
        return part.slice(0, at) + html + part.slice(at + m[2].length);
      }
      return part;
    }).join("");
  });
}

let lastFocusBeforeReader = null;
const BASE_TITLE = T(document.title);

function openModal(id) {
  const article = ARTICLES.find(a => a.id === id);
  if (!article) return;
  const reader = document.getElementById("articleModal");
  if (!state.activeArticleId) lastFocusBeforeReader = document.activeElement;
  state.activeArticleId = id;

  document.getElementById("modalMetaTop").innerHTML = createMetaRow(article);
  document.getElementById("modalTitle").textContent = article.title;
  document.getElementById("modalDek").innerHTML = article.excerpt || "";
  document.getElementById("modalByline").innerHTML =
    `${T("By")} <strong>${article.author}</strong><br>${fmtDate(article.date)}${article.updated && article.updated !== article.date ? ` · ${T("Updated")} ${fmtDate(article.updated)}` : ""}${article.readTime ? ` · ${article.readTime}` : ""}`;
  document.getElementById("modalArt").innerHTML = renderArt(article);
  document.getElementById("modalArtCredit").innerHTML = article.imageCreditUrl
    ? `<a href="${escapeAttr(article.imageCreditUrl)}" target="_blank" rel="noopener">${escapeAttr(article.imageCredit || "")}</a>`
    : escapeAttr(article.imageCredit || "");
  document.getElementById("modalArt").parentElement.hidden = !renderArt(article);

  const takeaways = Array.isArray(article.takeaways) ? article.takeaways : [];
  const tBox = document.getElementById("modalTakeaways");
  tBox.hidden = !takeaways.length;
  tBox.innerHTML = takeaways.length
    ? `<h2>${T("Key points")}</h2><ul>${takeaways.map(t => `<li>${t}</li>`).join("")}</ul>`
    : "";

  // Paragraphs that are already a <figure> or <blockquote> are used as they are.
  const paras = explainTerms(article.body || []).map(p => /^\s*<(figure|blockquote)\b/i.test(p) ? p : `<p>${p}</p>`);
  if (newsletterOpen && !isSubscribed() && paras.length >= 4) paras.splice(3, 0, inlineNewsletterCta());
  document.getElementById("modalProse").innerHTML = paras.join("") + renderEmbeds(article);

  const spec = specLabel(article);
  const sourceLine = article.sourceUrl
    ? `${T("Main source:")} <a href="${escapeAttr(article.sourceUrl)}" target="_blank" rel="noopener noreferrer">${article.source || "source"}</a>`
    : "";
  const evidence = spec
    ? `<span class="evidence-note"><span class="spec-badge" data-level="${article.specLevel}">${spec}</span>: ${specNote(article)} <a href="about.html#labels">${T("How we label sources")}</a></span>`
    : "";
  document.getElementById("modalSource").innerHTML = [article.correction ? `<span class="correction"><strong>${T("Correction")}, ${fmtDate(article.updated || article.date)}.</strong> ${article.correction}</span>` : "", sourceLine, evidence].filter(Boolean).join("<br>");

  const modalSponsor = document.getElementById("modalSponsor");
  if (adsConfig?.enabled && adsConfig.articleModal) {
    const m = adsConfig.articleModal;
    modalSponsor.innerHTML = `
      <div class="modal-sponsor-box" aria-label="${T("Advertisement")}">
        <div class="modal-sponsor-copy">
          <span class="ad-card-badge">${T(m.badge)}</span>
          <h4>${T(m.title)}</h4>
          <p>${T(m.description)}</p>
        </div>
        <a href="${m.url}" target="_blank" rel="noopener sponsored" class="ad-card-cta" data-ad-slot="article">${T(m.cta)}</a>
      </div>
    `;
  } else {
    modalSponsor.innerHTML = "";
  }

  document.getElementById("relatedHeading").textContent = T("Related stories");
  const topicLink = document.getElementById("modalTopic");
  topicLink.hidden = !TOPICS[article.topic];
  topicLink.innerHTML = TOPICS[article.topic]
    ? `${T("Part of a running story:")} <a href="#topic/${article.topic}">${TOPICS[article.topic].title}, ${T("all {n} stories", { n: topicStories(article.topic).length })}</a>` : "";
  document.getElementById("relatedStories").innerHTML = relatedFor(article).map(a => `
    <article>
      <a class="story-link" href="${articleHref(a)}">
        ${thumb(a)}
        <div>
          ${createMetaRow(a, { showLabel: false })}
          <h3 class="headline">${a.title}</h3>
        </div>
      </a>
    </article>
  `).join("");

  const next = upNextFor(article);
  document.getElementById("upNext").innerHTML = next ? `
    <a href="${articleHref(next)}">
      ${thumb(next)}
      <div>
        <p class="eyebrow"><span class="eyebrow-rule"></span>${T("Up next")}</p>
        <h3 class="headline">${next.title}</h3>
        <div class="byline"><span class="cat-tag" data-cat="${next.category}">${CATEGORY_LABELS[next.category]}</span>${partnerTag(next)}<span>${next.readTime || ""}</span></div>
      </div>
    </a>` : "";

  state.readerMinutes = parseInt(article.readTime, 10) || Math.max(1, Math.round((article.body || []).join(" ").split(/\s+/).length / 230));
  markRead(id);

  updateModalSaveButton(id);
  reader.hidden = false;
  reader.scrollTop = 0;
  updateReadingProgress();
  document.body.classList.add("reader-open");
  document.title = `${article.title} — Bafwire Bordeaux`;
  reader.focus({ preventScroll: true });
  trackEvent("articleOpen", { article_id: id, category: article.category });
}

function closeModal({ silent = false } = {}) {
  if (!state.activeArticleId) return;
  state.activeArticleId = null;
  document.getElementById("articleModal").hidden = true;
  document.body.classList.remove("reader-open");
  document.title = BASE_TITLE;
  if (storyIdFromPath(location.pathname)) {
    history.replaceState(null, "", "/");
  } else if (location.hash && location.hash !== "#") {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!silent && lastFocusBeforeReader && document.contains(lastFocusBeforeReader)) {
    lastFocusBeforeReader.focus({ preventScroll: true });
  }
}

function updateReadingProgress() {
  const reader = document.getElementById("articleModal");
  const bar = document.getElementById("readerProgress");
  const article = reader.querySelector(".reader-article");
  const max = Math.max(1, article.offsetTop + article.offsetHeight - reader.clientHeight);
  const progress = Math.min(1, Math.max(0, reader.scrollTop / max));
  bar.style.width = `${progress * 100}%`;
  const left = Math.ceil((state.readerMinutes || 0) * (1 - progress));
  document.getElementById("readerTimeLeft").textContent =
    progress > 0.98 ? T("Finished") : left > 0 ? T("{n} min left", { n: left }) : "";
}

function routeFromHash() {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (!id) { closeModal(); return; }
  if (id === "newsletter") {
    closeModal({ silent: true });
    if (!newsletterOpen) return;
    const box = document.getElementById("newsletter");
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    box.classList.remove("flash"); void box.offsetWidth; box.classList.add("flash");
    setTimeout(() => document.getElementById("newsletterEmail").focus({ preventScroll: true }), 400);
    return;
  }
  const section = id.match(/^section\/([a-z]+)$/);
  if (section && CATEGORY_LABELS[section[1]]) {
    history.replaceState(null, "", location.pathname + location.search);
    setView({ category: section[1] });
    return;
  }
  const topic = id.match(/^topic\/([a-z0-9-]+)$/);
  if (topic && TOPICS[topic[1]]) {
    history.replaceState(null, "", location.pathname + location.search);
    setView({ topic: topic[1] });
    return;
  }
  if (id === "saved") {
    history.replaceState(null, "", location.pathname + location.search);
    setView({ saved: true });
    return;
  }
  const story = ARTICLES.find(a => a.id === id);
  if (story) {
    if (REAL_URLS) history.replaceState(null, "", articleHref(story));
    openModal(id);
  }
}

/* Back and Forward between the front page and stories */
function routeFromPath() {
  const id = storyIdFromPath(location.pathname);
  if (!id) {
    if (!location.hash) closeModal();
    return;
  }
  if (id === state.activeArticleId) return;
  if (ARTICLES.some(a => a.id === id)) openModal(id);
  else if (loadState !== "loading") location.reload();
}

function renderHeaderSponsor() {
  const strip = document.getElementById("sponsorStrip");
  if (!strip) return;
  if (!adsConfig?.enabled || !adsConfig.headerSponsor) {
    strip.style.display = "none";
    return;
  }
  const h = adsConfig.headerSponsor;
  strip.style.display = "block";
  strip.innerHTML = `
    <div class="container sponsor-strip-inner">
      <span class="sponsor-pill">${T("Sponsored")} · ${T(h.label)}</span>
      <span class="sponsor-strip-text">${T(h.text)}</span>
      <a href="${h.url}" target="_blank" rel="noopener sponsored" class="sponsor-strip-cta" data-ad-slot="header">${T(h.cta)}</a>
    </div>
  `;
}

async function loadAdsConfig() {
  try {
    const res = await fetch("data/ads.json", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data && typeof data === "object") {
      adsConfig = data;
      renderHeaderSponsor();
      renderAll();
    }
  } catch (_) {
    // No ads when the settings do not load
  }
}

// Analytics and the cookie choice live in analytics.js, which every page loads. It provides trackEvent().

/* ==========================================================================
   Newsletter: sign-up forms (sidebar and inside stories). worker/newsletter.js does the rest.
   ========================================================================== */
const NEWSLETTER_KEY = "bordeaux_newsletter"; // "1" once this browser has signed up, so we stop asking
let newsletterOpen = false;

const isSubscribed = () => localStorage.getItem(NEWSLETTER_KEY) === "1";

// The forms stay hidden until the server says that it can take sign-ups
async function loadNewsletter() {
  try {
    newsletterOpen = Boolean((await loadJson("/api/newsletter/status")).open);
  } catch (_) {
    newsletterOpen = false;
  }
  document.querySelectorAll("#newsletter, [data-newsletter-link]").forEach(el => { el.hidden = !newsletterOpen; });
  if (newsletterOpen && location.hash === "#newsletter") routeFromHash();
}

function inlineNewsletterCta() {
  return `
    <aside class="inline-cta" aria-label="${T("Newsletter sign-up")}">
      <h3>${T("Get the next story by email")}</h3>
      <p>${T("The Bordeaux newsletter: new stories in one free email, in the morning when there is news.")}</p>
      <form data-newsletter="article">
        <label class="visually-hidden" for="ctaEmail">${T("Email address")}</label>
        <input type="email" id="ctaEmail" placeholder="${T("Email address")}" autocomplete="email" required />
        <input type="text" name="website" class="newsletter-hp" tabindex="-1" autocomplete="off" aria-hidden="true" />
        <button type="submit" class="btn btn-solid btn-sm">${T("Sign up")}</button>
      </form>
      <div class="newsletter-msg" role="status" aria-live="polite"></div>
      <p class="newsletter-fine">${T("By signing up you agree to receive this newsletter. Unsubscribe any time.")} <a href="/privacy.html">${T("Privacy policy")}</a></p>
    </aside>
  `;
}

async function submitNewsletter(form) {
  const input = form.querySelector('input[type="email"]');
  const btn = form.querySelector('button[type="submit"]');
  const msg = form.parentElement.querySelector(".newsletter-msg");
  const say = (text, isError) => { msg.textContent = text; msg.classList.toggle("is-error", Boolean(isError)); };
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = T("Sending…");
  try {
    const res = await fetch("/api/newsletter/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: input.value.trim(), website: form.elements.website.value })
    });
    const data = await res.json().catch(() => ({}));
    if (data.ok) {
      localStorage.setItem(NEWSLETTER_KEY, "1");
      input.value = "";
      say(T(data.message));
    } else {
      say(T(data.message || "Something went wrong. Please try again in a moment."), true);
    }
  } catch (_) {
    say(T("No connection. Please try again."), true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/* Fade in blocks below the fold as they scroll into view */
let revealObserver = null;
function observeReveals() {
  const items = document.querySelectorAll(".reveal:not(.in)");
  if (!("IntersectionObserver" in window)) { items.forEach(el => el.classList.add("in")); return; }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver(entries => {
      entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add("in"); revealObserver.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -8% 0px" });
  }
  items.forEach(el => revealObserver.observe(el));
}

/* ==========================================================================
   Initialization
   ========================================================================== */
async function loadJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

async function loadArticles() {
  // Topics and the glossary are extras: the stories still show if either is missing
  const [stories, topics, glossary] = await Promise.allSettled(
    ["data/articles.json", "data/topics.json", "data/glossary.json"].map(loadJson));
  if (topics.status === "fulfilled") TOPICS = Object.fromEntries(Object.entries(topics.value).map(([k, t]) => [k, LANG === "fr" ? { ...t, ...t.fr } : t]));
  if (glossary.status === "fulfilled") GLOSSARY = glossary.value;
  if (stories.status === "fulfilled" && Array.isArray(stories.value)) {
    ARTICLES.length = 0;
    stories.value.forEach(item => ARTICLES.push(localize(item)));
    loadState = "ready";
  } else {
    loadState = "failed";
  }
  renderAll();
  if (loadState !== "loading" && storyIdFromPath(location.pathname)) routeFromPath();
  else if (loadState === "ready" && location.hash) routeFromHash();
}

document.addEventListener("DOMContentLoaded", () => {
  state.listLimit = LISTING_PAGE_SIZE;
  applyTheme(state.theme);
  persistSaved();

  const now = new Date();
  document.getElementById("footerYear").textContent = now.getFullYear();
  // Remember this visit (after a short read) so the next one can flag new stories
  setTimeout(() => localStorage.setItem("bordeaux_last_visit", String(Date.now())), 8000);

  renderHeaderSponsor();
  renderAll();
  routeFromHash();
  loadArticles();
  loadAdsConfig();
  loadNewsletter();
  document.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-newsletter]");
    if (!form) return;
    e.preventDefault();
    submitNewsletter(form);
  });

  // Section navigation
  document.querySelectorAll(".nav-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      setView({ category: tab.dataset.category });
      if (tab.dataset.category !== "all") trackEvent("categoryFilter", { category: tab.dataset.category });
    });
  });

  // Links back to the front page
  document.querySelectorAll("#brandHome, #readerBrand").forEach(el => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      setView({ category: "all" });
      window.scrollTo({ top: 0 });
    });
  });

  // Delegated clicks: save buttons, section links, ad clicks
  document.addEventListener("click", (e) => {
    const saveBtn = e.target.closest("[data-save-id]");
    if (saveBtn) { toggleSave(saveBtn.dataset.saveId, e); return; }

    const goto = e.target.closest("[data-goto-cat], [data-footer-cat]");
    if (goto) {
      e.preventDefault();
      setView({ category: goto.dataset.gotoCat || goto.dataset.footerCat });
      if (goto.dataset.footerCat) window.scrollTo({ top: 0 });
      return;
    }

    const ad = e.target.closest("[data-ad-slot]");
    if (ad) trackEvent("adClick", { slot: ad.dataset.adSlot });

    // Story links: open the reader in place. New-tab clicks and stories not loaded here use the real page.
    const link = e.target.closest("a[href]");
    if (!link || link.target || e.defaultPrevented) return;
    if (!REAL_URLS) {
      if (link.matches('.story-link[href^="#"]')) state.readerFromLink = true;
      return;
    }
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.origin !== location.origin) return;
    const id = storyIdFromPath(link.pathname);
    const story = id && ARTICLES.find(a => a.id === id);
    if (!story) return;
    e.preventDefault();
    if (id === state.activeArticleId) return;
    // Remember that the reader was opened from inside the site, so Back can use history
    state.readerFromLink = true;
    history.pushState(null, "", articleHref(story));
    openModal(id);
  });

  // "More stories" on section / search listings
  document.getElementById("loadMoreBtn").addEventListener("click", () => {
    state.listLimit += LISTING_PAGE_SIZE;
    renderAll();
  });

  // Search panel
  let searchTimer;
  const searchInput = document.getElementById("searchInput");
  const searchPanel = document.getElementById("searchPanel");
  const searchToggle = document.getElementById("searchToggleBtn");
  const openSearch = () => {
    searchPanel.hidden = false;
    searchToggle.setAttribute("aria-expanded", "true");
    searchInput.focus();
  };
  const closeSearch = () => {
    searchPanel.hidden = true;
    searchToggle.setAttribute("aria-expanded", "false");
  };
  searchToggle.addEventListener("click", () => (searchPanel.hidden ? openSearch() : closeSearch()));
  searchInput.addEventListener("input", (e) => {
    state.search = e.target.value;
    state.listLimit = LISTING_PAGE_SIZE;
    renderAll();
    clearTimeout(searchTimer);
    if (state.search.trim()) searchTimer = setTimeout(() => trackEvent("search", { term_length: state.search.trim().length }), 900);
  });
  document.getElementById("searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    searchInput.blur();
    document.getElementById("frontPage").scrollIntoView({ block: "start" });
  });

  // Saved list
  document.getElementById("savedToggleBtn").addEventListener("click", () => {
    setView({ category: "all", saved: !state.showSavedOnly });
  });

  // Theme
  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  // Reader controls
  const reader = document.getElementById("articleModal");
  document.getElementById("modalCloseBtn").addEventListener("click", () => {
    if (state.readerFromLink && history.length > 1) {
      state.readerFromLink = false;
      history.back();
    } else {
      closeModal();
    }
  });
  reader.addEventListener("scroll", updateReadingProgress, { passive: true });
  document.getElementById("modalSaveBtn").addEventListener("click", () => {
    if (state.activeArticleId) toggleSave(state.activeArticleId);
  });
  document.getElementById("modalShareBtn").addEventListener("click", async () => {
    if (!state.activeArticleId) return;
    const article = ARTICLES.find(a => a.id === state.activeArticleId);
    const shareUrl = REAL_URLS
      ? `${location.origin}${articleHref(article)}`
      : `${location.origin}${location.pathname}#${encodeURIComponent(state.activeArticleId)}`;
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ title: article?.title, url: shareUrl }); return; } catch (_) { /* fall back to copy */ }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(T("Link copied"));
    } catch (_) {
      showToast(T("Copy the address bar to share this story"));
    }
  });

  window.addEventListener("hashchange", routeFromHash);
  window.addEventListener("popstate", routeFromPath);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.activeArticleId) { document.getElementById("modalCloseBtn").click(); return; }
    if (e.key === "Escape" && !searchPanel.hidden) {
      if (!searchInput.value) closeSearch(); else { searchInput.value = ""; state.search = ""; renderAll(); }
      return;
    }
    if (e.key === "/" && !state.activeArticleId && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      openSearch();
    }
  });
});
