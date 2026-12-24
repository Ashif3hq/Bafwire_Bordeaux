// Cleans everything the Owner Studio saves. Story text is inserted as HTML on bordeaux.bafwire.com,
// which is also where Owner Studio keeps its sign-in, so only this short list of tags may pass.

const INLINE = ["a", "em", "strong", "i", "b", "sub", "sup", "br", "code"];
const BLOCK = [...INLINE, "figure", "figcaption", "blockquote", "cite", "img"];
const VOID = ["br", "img"];

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DATE_RE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}$/;
export const UPLOAD_RE = /assets\/img\/uploads\/([a-z0-9-]+\.(?:jpg|png|webp))/g;

const LINK_RE = /^(https?:\/\/|mailto:|\/|#)/i;
const IMAGE_RE = /^(https:\/\/[^\s]+|\/?assets\/img\/[\w./-]+)$/i;

const escAttr = (s) => String(s).replace(/&(?![a-z0-9#]+;)/gi, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escText = (s) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function safeImage(src) {
  const s = String(src || "").trim();
  return IMAGE_RE.test(s) && !s.includes("..") ? s : "";
}

function attrs(raw) {
  const out = {};
  for (const m of raw.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

function openTag(tag, raw) {
  if (tag === "a") {
    const a = attrs(raw);
    const href = (a.href || "").trim();
    if (!LINK_RE.test(href)) return null;
    return `<a href="${escAttr(href)}"${a.target === "_blank" ? ' target="_blank" rel="noopener"' : ""}>`;
  }
  if (tag === "img") {
    const a = attrs(raw);
    const src = safeImage(a.src);
    return src ? `<img src="${escAttr(src)}" alt="${escAttr(a.alt || "")}" loading="lazy" />` : null;
  }
  return `<${tag}>`;
}

/* Rebuilds the text from scratch: allowed tags are written again with checked attributes,
   anything else loses its tag, and every stray < or > becomes plain text. */
export function cleanHtml(input, { block = false } = {}) {
  const allowed = block ? BLOCK : INLINE;
  const src = String(input == null ? "" : input).replace(/<(script|style|iframe)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const tagRe = /<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi;
  const open = [];
  let out = "";
  let at = 0;
  for (const m of src.matchAll(tagRe)) {
    out += escText(src.slice(at, m.index));
    at = m.index + m[0].length;
    const tag = m[2].toLowerCase();
    if (!allowed.includes(tag)) continue;
    if (m[1]) {
      const i = open.lastIndexOf(tag);
      if (i < 0) continue;
      while (open.length > i) out += `</${open.pop()}>`;
    } else {
      const html = openTag(tag, m[3]);
      if (!html) continue;
      out += html;
      if (!VOID.includes(tag)) open.push(tag);
    }
  }
  out += escText(src.slice(at));
  while (open.length) out += `</${open.pop()}>`;
  return out.trim();
}

/* Headlines, names and credits: plain text only. A lone "<" as in "p < 0.05" is kept. */
export function cleanText(input, max = 600) {
  let s = String(input == null ? "" : input).replace(/[ \t\r\n]+/g, " ").trim().slice(0, max);
  for (let prev = null; prev !== s; ) {
    prev = s;
    s = s.replace(/<[a-z/!?][^>]*>/gi, "").replace(/<(?=[a-z/!?])/gi, "");
  }
  return s.trim();
}

const wordCount = (s) => s.replace(/<[^>]+>/g, "").split(/\s+/).filter(Boolean).length;

/* Same rule as read_time() in scripts/add_article.py */
export function readTime(story) {
  const words = wordCount([story.excerpt, ...(story.takeaways || []), ...story.body].join(" "));
  return `${Math.max(1, Math.ceil(words / 230))} min read`;
}

/* Returns a story that only has known fields with safe values. Missing fields are fine here
   (drafts are unfinished); validateArticlesData() decides if it can be published. */
export function cleanStory(raw) {
  const s = cleanFields(raw);
  // The French version: only the texts. Photo, date, source and section are shared with the English story.
  if (raw.fr && typeof raw.fr === "object") {
    const f = cleanFields(raw.fr);
    const fr = {};
    for (const k of ["title", "excerpt", "imageAlt", "body", "takeaways", "correction"]) if (f[k] && f[k].length) fr[k] = f[k];
    if (Object.keys(fr).length) s.fr = fr;
  }
  return s;
}

function cleanFields(raw) {
  const s = {};
  const text = (k, max) => {
    const v = cleanText(raw[k], max);
    if (v) s[k] = v;
  };
  const oneOf = (k, re) => {
    if (typeof raw[k] === "string" && re.test(raw[k].trim())) s[k] = raw[k].trim();
  };
  const url = (k) => {
    const v = String(raw[k] || "").trim();
    if (/^https?:\/\/[^\s"'<>]+$/i.test(v)) s[k] = v;
  };
  oneOf("id", SLUG_RE);
  text("title", 220);
  text("excerpt", 700);
  oneOf("category", /^[a-z]+$/);
  oneOf("specLevel", /^[a-z]+$/);
  text("author", 120);
  oneOf("date", DATE_RE);
  const image = safeImage(raw.image);
  if (image) s.image = image;
  text("imageCredit", 300);
  url("imageCreditUrl");
  text("imageAlt", 500);
  text("source", 200);
  url("sourceUrl");
  s.body = (Array.isArray(raw.body) ? raw.body : [])
    .filter((p) => typeof p === "string")
    .map((p) => cleanHtml(p, { block: /^\s*<(figure|blockquote)\b/i.test(p) }))
    .filter(Boolean);
  const takeaways = (Array.isArray(raw.takeaways) ? raw.takeaways : []).filter((t) => typeof t === "string").map((t) => cleanHtml(t)).filter(Boolean);
  if (takeaways.length) s.takeaways = takeaways;
  const related = (Array.isArray(raw.related) ? raw.related : []).filter((r) => typeof r === "string" && SLUG_RE.test(r));
  if (related.length) s.related = related;
  oneOf("topic", SLUG_RE);
  oneOf("updated", DATE_RE);
  const correction = cleanHtml(raw.correction);
  if (correction) s.correction = correction;
  s.readTime = readTime({ excerpt: s.excerpt || "", takeaways: s.takeaways, body: s.body });
  if (raw.featured === true) s.featured = true;
  const embeds = (Array.isArray(raw.embeds) ? raw.embeds : [])
    .filter((e) => e && /^@?\w{1,30}$/.test(e.handle || "") && /^\d{5,25}$/.test(e.tweetId || ""))
    .map((e) => ({ tweetId: e.tweetId, handle: e.handle, ...(e.note ? { note: cleanHtml(e.note) } : {}) }));
  if (embeds.length) s.embeds = embeds;
  return s;
}
