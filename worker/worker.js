// Bafwire Bordeaux: the site and Owner Studio in one Cloudflare Worker.
// Pages and files are static assets (see /wrangler.jsonc). Only /api/* and unknown addresses run this code.
//
// Bindings: ASSETS (the site), STUDIO_KV (sign-in codes, team, drafts, photos, newsletter subscribers)
// Secrets:  TOKEN_SECRET (signs sessions), GITHUB_TOKEN (stories), RESEND_API_KEY (sign-in emails, newsletter, advertising requests),
//           ADS_EMAIL (optional: where advertising requests go, instead of OWNER_EMAIL)
// Vars:     OWNER_EMAIL, MAIL_FROM, GITHUB_REPO, GITHUB_BRANCH
//
// The newsletter (newsletter.js) is this site's own. No route may ever list emails or contacts from the mail service.

import { handleStudio, findPerson, mayCall, mayPublish } from "./studio.js";
import { handleAdRequest } from "./adrequest.js";
import { handleNewsletter, handleNewsletterAdmin, runSchedule } from "./newsletter.js";

const SITE_URL = "https://bordeaux.bafwire.com";
const REPLY_TO = "hello@ashiflabs.com";

const enc = new TextEncoder();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
      "cache-control": "no-store"
    }
  });
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(str) {
  const pad = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return b64url(new Uint8Array(sig));
}

async function createToken(email, secret, ttlSeconds, purpose) {
  const payload = b64url(
    enc.encode(JSON.stringify({ e: email, p: purpose, x: Math.floor(Date.now() / 1000) + ttlSeconds }))
  );
  return `${payload}.${await hmac(secret, payload)}`;
}

async function verifyToken(token, secret, purpose) {
  if (!token || typeof token !== "string" || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = await hmac(secret, payload);
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const obj = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if (typeof obj.e !== "string" || obj.p !== purpose) return null;
    if (typeof obj.x !== "number" || obj.x < Date.now() / 1000) return null;
    return obj.e.toLowerCase();
  } catch (_) {
    return null;
  }
}

function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) {
    return null;
  }
  return email;
}

async function resend(env, path, method = "POST", body, headers = {}, attempt = 0) {
  const res = await fetch(`https://api.resend.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${String(env.RESEND_API_KEY || "").trim()}`,
      "content-type": "application/json",
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (res.status === 429 && attempt < 2) {
    await sleep(600 * (attempt + 1));
    return resend(env, path, method, body, headers, attempt + 1);
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

/* Why the mail service refused, in words the owner can act on. Never repeats the service's own
   text, which can hold account details: this is shown before sign-in. */
function mailProblem({ status, data }) {
  const name = /^[a-z_]{3,40}$/.test(data?.name || "") ? data.name : "unknown";
  const code = ` (Resend: ${status} ${name})`;
  if (/domain/i.test(data?.message || "")) return `The mail key may not send from this site's address. Its domain must be verified in the same Resend account.${code}`;
  if (["missing_api_key", "invalid_api_key", "restricted_api_key"].includes(name) || /api key/i.test(data?.message || "")) return `RESEND_API_KEY on the Worker is not a valid Resend key.${code}`;
  if (status === 429) return `The mail service's sending limit is reached.${code}`;
  return `Please try again shortly.${code}`;
}

async function rateLimited(env, key, limit, ttl) {
  if (!env.STUDIO_KV) return false;
  const current = parseInt((await env.STUDIO_KV.get(key)) || "0", 10);
  if (current >= limit) return true;
  await env.STUDIO_KV.put(key, String(current + 1), { expirationTtl: ttl });
  return false;
}

/* ==========================================================================
   Owner Studio: sign-in with an emailed code, site files, settings
   ========================================================================== */

const ARTICLE_CATEGORIES = ["news", "business", "jobs", "whatson", "culture", "tech"];
const ARTICLE_SPEC_LEVELS = ["official", "reported", "firsthand", "developing", "partner"];
const NO_SOURCE_NEEDED = ["firsthand", "partner"];
const OWNER_SESSION_TTL = 12 * 60 * 60;
const OTP_TTL_SECONDS = 10 * 60;

const ARTICLES_PATH = "data/articles.json";
// Settings the owner can save. Stories are only written by studio.js, which cleans them first.
const OWNER_FILES = {
  analytics: { path: "data/analytics.json", validate: validateAnalyticsData, commit: "chore(admin): update analytics settings" },
  ads: { path: "data/ads.json", validate: validateAdsData, commit: "chore(admin): update house ads" }
};

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownerEmail(env) {
  return String(env.OWNER_EMAIL || "").trim().toLowerCase();
}

function ctEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function utf8ToB64(str) {
  const bytes = enc.encode(str);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function b64ToUtf8(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function sha256hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function parseJson(request, maxBytes) {
  try {
    const raw = await request.text();
    if (raw.length > maxBytes) return null;
    const value = raw ? JSON.parse(raw) : {};
    return isPlainObject(value) ? value : null;
  } catch (_) {
    return null;
  }
}

function otpEmailHtml(code) {
  const digits = esc(code).split("").join("&nbsp;&nbsp;");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Your Bafwire Bordeaux Owner Studio code</title></head>
<body style="margin:0;padding:0;background:#FAF9F6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAF9F6;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#FFFFFF;border:1px solid #E5E1D8;border-radius:12px;">
        <tr><td style="padding:30px 32px 8px;">
          <a href="${SITE_URL}" style="font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:800;color:#141413;text-decoration:none;">Bafwire<span style="color:#C83E2B;">.</span> Bordeaux</a>
          <p style="margin:6px 0 0;font-family:Arial,sans-serif;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#76736C;">Owner Studio sign-in</p>
        </td></tr>
        <tr><td style="padding:14px 32px 6px;font-family:Georgia,'Times New Roman',serif;color:#141413;">
          <h1 style="margin:0 0 12px;font-size:25px;line-height:1.25;">Your sign-in code</h1>
          <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#4A4843;font-family:Arial,sans-serif;">Enter this 6-digit code in Owner Studio. It expires in 10 minutes and can be used once.</p>
          <div style="margin:0 0 18px;padding:18px 12px;background:#FAF9F6;border:1px solid #E5E1D8;border-radius:10px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:4px;color:#141413;">${digits}</div>
          <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#76736C;font-family:Arial,sans-serif;">If you didn't try to sign in, you can safely ignore this email — nobody can access Owner Studio without this code.</p>
        </td></tr>
        <tr><td style="padding:18px 32px 26px;border-top:1px solid #E5E1D8;font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#76736C;">
          Bafwire Bordeaux Owner Studio · <a href="${SITE_URL}/owner" style="color:#76736C;">Open Owner Studio</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function validateArticlesData(data) {
  if (!Array.isArray(data) || data.length > 500) return "Stories must be a list (max 500).";
  const ids = new Set();
  for (let i = 0; i < data.length; i++) {
    const a = data[i];
    if (!isPlainObject(a)) return `Story ${i + 1} is not an object.`;
    for (const k of ["id", "title", "excerpt", "category", "specLevel", "date", "image", "imageCredit"]) {
      if (typeof a[k] !== "string" || !a[k].trim()) return `Story ${i + 1} is missing "${k}".`;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.id)) return `Story "${a.id}" has an invalid id (use lowercase letters, numbers and dashes).`;
    if (ids.has(a.id)) return `Duplicate story id: "${a.id}".`;
    ids.add(a.id);
    if (!ARTICLE_CATEGORIES.includes(a.category)) return `Story "${a.id}" has unknown category "${a.category}".`;
    if (!ARTICLE_SPEC_LEVELS.includes(a.specLevel)) return `Story "${a.id}" has unknown source label "${a.specLevel}".`;
    if (!NO_SOURCE_NEEDED.includes(a.specLevel) && !(a.source && a.sourceUrl)) return `Story "${a.id}" needs a source and a link to it.`;
    if (!Array.isArray(a.body) || !a.body.length || a.body.some((p) => typeof p !== "string" || !p.trim())) return `Story "${a.id}" needs at least one paragraph in "body".`;
    if (a.takeaways !== undefined && (!Array.isArray(a.takeaways) || a.takeaways.some((t) => typeof t !== "string"))) return `Story "${a.id}" has invalid "takeaways".`;
    for (const k of ["author", "readTime", "source", "sourceUrl"]) {
      if (a[k] !== undefined && typeof a[k] !== "string") return `Story "${a.id}" has an invalid "${k}" value.`;
    }
    if (a.fr !== undefined && (!isPlainObject(a.fr) || !a.fr.title || !a.fr.excerpt || !Array.isArray(a.fr.body) || !a.fr.body.length)) return `Story "${a.id}" needs a French headline, summary and text, or no French version at all.`;
    if (a.featured !== undefined && typeof a.featured !== "boolean") return `Story "${a.id}" has invalid "featured".`;
    if (a.embeds !== undefined && !Array.isArray(a.embeds)) return `Story "${a.id}" has invalid "embeds".`;
  }
  return null;
}

function validateAnalyticsData(d) {
  if (!isPlainObject(d)) return "Analytics settings must be an object.";
  if (typeof d.enabled !== "boolean") return "\"enabled\" must be true or false.";
  if (d.provider !== undefined && !["ga4", "plausible"].includes(d.provider)) return "Provider must be ga4 or plausible.";
  if (d.ga4MeasurementId !== undefined && (typeof d.ga4MeasurementId !== "string" || (d.ga4MeasurementId && !/^G-[A-Za-z0-9]{4,30}$/.test(d.ga4MeasurementId)))) return "GA4 measurement ID should look like G-XXXXXXXXXX.";
  if (d.plausibleDomain !== undefined && (typeof d.plausibleDomain !== "string" || (d.plausibleDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d.plausibleDomain)))) return "Plausible domain should look like example.com.";
  if (d.trackEvents !== undefined && (!isPlainObject(d.trackEvents) || Object.values(d.trackEvents).some((v) => typeof v !== "boolean"))) return "trackEvents must be a map of true/false values.";
  return null;
}

function validateAdsData(d) {
  if (!isPlainObject(d)) return "Ad settings must be an object.";
  if (typeof d.enabled !== "boolean") return "\"enabled\" must be true or false.";
  for (const sec of ["headerSponsor", "inFeed", "articleModal"]) {
    if (d[sec] === undefined) continue;
    if (!isPlainObject(d[sec])) return `"${sec}" must be an object.`;
    for (const [k, v] of Object.entries(d[sec])) {
      if (typeof v !== "string") return `"${sec}.${k}" must be text.`;
    }
  }
  return null;
}

const NO_ACCESS = "That email does not have access to Owner Studio. Ask the owner to invite you.";

async function requestOwnerOtp(request, env) {
  const body = await parseJson(request, 2048);
  if (!body) return json({ ok: false, error: "bad_request", message: "Invalid request." }, 400);
  const email = normalizeEmail(body.email);
  if (!email) return json({ ok: false, error: "invalid_email", message: "Please enter a valid email address." }, 400);
  const owner = ownerEmail(env);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (await rateLimited(env, `rl:owner_otp_ip:${ip}:${Math.floor(Date.now() / 3600000)}`, 10, 3600)) {
    return json({ ok: false, error: "rate_limited", message: "Too many requests. Please try again later." }, 429);
  }
  if (!(await findPerson(env, email, owner))) return json({ ok: false, error: "not_owner", message: NO_ACCESS }, 403);
  if (!env.STUDIO_KV) return json({ ok: false, error: "not_configured", message: "Sign-in is not configured on the server." }, 500);
  if (await rateLimited(env, `rl:owner_otp_email:${email}`, 3, 900)) {
    return json({ ok: false, error: "rate_limited", message: "Too many codes requested. Please wait a few minutes and try again." }, 429);
  }

  const rnd = new Uint32Array(1);
  crypto.getRandomValues(rnd);
  const code = String(rnd[0] % 1000000).padStart(6, "0");
  const hash = await sha256hex(`${code}:${email}:${env.TOKEN_SECRET}`);
  const record = { h: hash, exp: Date.now() + OTP_TTL_SECONDS * 1000, tries: 0 };
  await env.STUDIO_KV.put(`otp:${email}`, JSON.stringify(record), { expirationTtl: OTP_TTL_SECONDS + 120 });

  const send = await resend(env, "/emails", "POST", {
    from: env.MAIL_FROM,
    to: [email],
    reply_to: REPLY_TO,
    subject: `Your Bafwire Bordeaux Owner Studio code is ${code}`,
    html: otpEmailHtml(code),
    text: `Your Bafwire Bordeaux Owner Studio sign-in code is ${code}\n\nIt expires in 10 minutes and can be used once.\n\nIf you didn't try to sign in, ignore this email.\n\n${SITE_URL}/owner`
  });
  if (!send.ok) {
    await env.STUDIO_KV.delete(`otp:${email}`);
    // A code that never left does not count towards the limit
    await env.STUDIO_KV.delete(`rl:owner_otp_email:${email}`);
    console.error("sign-in email refused", send.status, JSON.stringify(send.data).slice(0, 300));
    return json({ ok: false, error: "email_failed", message: `We couldn't send the sign-in code. ${mailProblem(send)}` }, 502);
  }
  return json({ ok: true, email, message: "Sign-in code sent. Check your inbox." });
}

async function verifyOwnerOtp(request, env) {
  const body = await parseJson(request, 2048);
  if (!body) return json({ ok: false, error: "bad_request", message: "Invalid request." }, 400);
  const email = normalizeEmail(body.email);
  const owner = ownerEmail(env);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (await rateLimited(env, `rl:owner_verify_ip:${ip}`, 25, 900)) {
    return json({ ok: false, error: "rate_limited", message: "Too many attempts. Please wait a few minutes." }, 429);
  }
  const person = await findPerson(env, email, owner);
  if (!person) return json({ ok: false, error: "not_owner", message: NO_ACCESS }, 403);
  if (!env.STUDIO_KV) return json({ ok: false, error: "not_configured", message: "Sign-in is not configured on the server." }, 500);

  const code = String(body.code == null ? "" : body.code).replace(/\D/g, "");
  if (code.length !== 6) return json({ ok: false, error: "invalid_code", message: "Enter the 6-digit code from the email." }, 400);

  const raw = await env.STUDIO_KV.get(`otp:${email}`);
  if (!raw) return json({ ok: false, error: "invalid_code", message: "That code is invalid or has expired. Request a new one." }, 400);
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (_) {
    rec = null;
  }
  if (!rec || typeof rec.h !== "string" || typeof rec.exp !== "number") {
    await env.STUDIO_KV.delete(`otp:${email}`);
    return json({ ok: false, error: "invalid_code", message: "That code is invalid or has expired. Request a new one." }, 400);
  }
  if (Date.now() > rec.exp) {
    await env.STUDIO_KV.delete(`otp:${email}`);
    return json({ ok: false, error: "code_expired", message: "That code has expired. Request a new one." }, 400);
  }
  if ((rec.tries || 0) >= 5) {
    await env.STUDIO_KV.delete(`otp:${email}`);
    return json({ ok: false, error: "too_many_attempts", message: "Too many incorrect attempts. Request a new code." }, 429);
  }

  const hash = await sha256hex(`${code}:${email}:${env.TOKEN_SECRET}`);
  if (!ctEqual(hash, rec.h)) {
    const tries = (rec.tries || 0) + 1;
    if (tries >= 5) {
      await env.STUDIO_KV.delete(`otp:${email}`);
      return json({ ok: false, error: "too_many_attempts", message: "Too many incorrect attempts. Request a new code." }, 429);
    }
    const ttl = Math.max(60, Math.ceil((rec.exp - Date.now()) / 1000));
    await env.STUDIO_KV.put(`otp:${email}`, JSON.stringify({ ...rec, tries }), { expirationTtl: ttl + 60 });
    return json({ ok: false, error: "invalid_code", message: `Incorrect code. ${5 - tries} attempt${5 - tries === 1 ? "" : "s"} left.` }, 400);
  }

  await env.STUDIO_KV.delete(`otp:${email}`);
  const token = await createToken(email, env.TOKEN_SECRET, OWNER_SESSION_TTL, "owner");
  return json({ ok: true, token, email, role: person.role, name: person.name, expiresAt: Date.now() + OWNER_SESSION_TTL * 1000 });
}

/* The signed-in person ({ email, role, name }) or null */
async function requirePerson(request, env) {
  const auth = request.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const email = await verifyToken(m[1].trim(), env.TOKEN_SECRET, "owner");
  return findPerson(env, email, ownerEmail(env));
}

async function ghRequest(env, path, method = "GET", body) {
  if (!env.GITHUB_TOKEN) return { ok: false, status: 500, data: { message: "GITHUB_TOKEN is not configured on the Worker" } };
  const repo = env.GITHUB_REPO;
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN.trim()}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "bafwire-bordeaux-studio",
      ...(body ? { "content-type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { message: text };
  }
  return { ok: res.ok, status: res.status, data };
}

async function ghGetJson(env, filePath) {
  const branch = env.GITHUB_BRANCH || "main";
  const r = await ghRequest(env, `/contents/${filePath}?ref=${encodeURIComponent(branch)}`);
  if (!r.ok) return { ok: false, status: r.status, error: r.data && r.data.message ? r.data.message : "github_error" };
  let content = r.data.content;
  if (!content && r.data.sha) {
    // The contents API leaves files over 1 MB empty; the blob always has them
    const blob = await ghRequest(env, `/git/blobs/${r.data.sha}`);
    content = blob.ok ? blob.data.content : "";
  }
  let data;
  try {
    data = JSON.parse(b64ToUtf8(content || ""));
  } catch (_) {
    return { ok: false, status: 502, error: "Invalid JSON in repository file" };
  }
  return { ok: true, sha: r.data.sha, data };
}

async function ghPutJson(env, filePath, data, sha, message) {
  const branch = env.GITHUB_BRANCH || "main";
  const content = utf8ToB64(`${JSON.stringify(data, null, 2)}\n`);
  const r = await ghRequest(env, `/contents/${filePath}`, "PUT", { message, content, sha, branch });
  if (!r.ok) return { ok: false, status: r.status, error: r.data && r.data.message ? r.data.message : "github_error" };
  return { ok: true, sha: r.data && r.data.content ? r.data.content.sha : "" };
}

async function handleOwner(request, env, route, me) {
  const method = request.method;
  if (!mayCall(me, method, route)) return json({ ok: false, error: "forbidden", message: "Only the owner can do this." }, 403);

  if (route === "/owner/session" && method === "GET") {
    return json({ ok: true, email: me.email, role: me.role, name: me.name, mayPublish: await mayPublish(env, me) });
  }

  if (route === "/owner/files" && method === "GET") {
    if (me.role !== "owner") {
      const own = await ghGetJson(env, ARTICLES_PATH);
      if (!own.ok) return json({ ok: false, error: "github_error", message: "Could not load the stories from GitHub." }, 502);
      return json({ ok: true, files: { articles: { path: ARTICLES_PATH, sha: own.sha, data: own.data } } });
    }
    const [articles, analytics, ads] = await Promise.all([
      ghGetJson(env, ARTICLES_PATH),
      ghGetJson(env, OWNER_FILES.analytics.path),
      ghGetJson(env, OWNER_FILES.ads.path)
    ]);
    const failed = { articles, analytics, ads };
    const errors = Object.entries(failed).filter(([, v]) => !v.ok).map(([k, v]) => `${k}: ${v.error || v.status}`);
    if (errors.length) {
      return json({ ok: false, error: "github_error", message: `Could not load site files from GitHub (${errors.join("; ")}).`, details: errors }, 502);
    }
    return json({
      ok: true,
      files: {
        articles: { path: ARTICLES_PATH, sha: articles.sha, data: articles.data },
        analytics: { path: OWNER_FILES.analytics.path, sha: analytics.sha, data: analytics.data },
        ads: { path: OWNER_FILES.ads.path, sha: ads.sha, data: ads.data }
      }
    });
  }

  if (route.startsWith("/owner/files/") && method === "PUT") {
    const key = route.slice("/owner/files/".length);
    const spec = OWNER_FILES[key];
    if (!spec) return json({ ok: false, error: "not_found" }, 404);
    const body = await parseJson(request, 2000000);
    if (!body) return json({ ok: false, error: "bad_request", message: "Invalid or oversized request." }, 400);
    const err = spec.validate(body.data);
    if (err) return json({ ok: false, error: "invalid_data", message: err }, 400);
    if (typeof body.sha !== "string" || !body.sha.trim()) {
      return json({ ok: false, error: "missing_sha", message: "Missing file version. Reload the page and try again." }, 400);
    }
    const message = typeof body.message === "string" && body.message.trim() ? body.message.trim().slice(0, 120) : spec.commit;
    const put = await ghPutJson(env, spec.path, body.data, body.sha.trim(), message);
    if (!put.ok) {
      if (put.status === 409 || put.status === 422) {
        return json({ ok: false, error: "conflict", message: "This file changed on GitHub since you loaded it. Reload and try again." }, 409);
      }
      return json({ ok: false, error: "github_error", message: `GitHub rejected the save (${put.status}): ${put.error}` }, 502);
    }
    return json({ ok: true, key, sha: put.sha, message });
  }

  if (route.startsWith("/owner/newsletter")) {
    return (await handleNewsletterAdmin(request, env, route, me, newsletterTools)) || json({ ok: false, error: "not_found" }, 404);
  }

  const answer = await handleStudio(request, env, route, me, {
    json, esc, resend, parseJson, normalizeEmail, rateLimited, ghRequest, utf8ToB64, b64ToUtf8, ownerEmail, validateArticlesData, SITE_URL, REPLY_TO
  });
  return answer || json({ ok: false, error: "not_found" }, 404);
}

const newsletterTools = { json, esc, resend, parseJson, normalizeEmail, rateLimited, createToken, verifyToken, SITE_URL, REPLY_TO };

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const route = path.replace(/^\/api/, "") || "/";

  // Not an API call: hand back what the static site has (its "not found" answer for unknown pages)
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type, authorization",
        "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
        "access-control-max-age": "86400"
      }
    });
  }

  try {
    if (route === "/status" && request.method === "GET") return json({ ok: true, service: "bafwire-bordeaux" });
    if (route === "/advertise" && request.method === "POST") return await handleAdRequest(request, env, newsletterTools);
    if (route.startsWith("/newsletter/")) {
      return (await handleNewsletter(request, env, route, newsletterTools)) || json({ ok: false, error: "not_found" }, 404);
    }
    // Without its own secret, sessions could be forged: refuse everything until it is set
    if (!env.TOKEN_SECRET || !env.STUDIO_KV) return json({ ok: false, error: "not_configured", message: "Owner Studio is not set up yet. See docs/setup.md." }, 503);
    if (route === "/owner/auth/request" && request.method === "POST") return await requestOwnerOtp(request, env);
    if (route === "/owner/auth/verify" && request.method === "POST") return await verifyOwnerOtp(request, env);
    if (route.startsWith("/owner/")) {
      const me = await requirePerson(request, env);
      if (!me) return json({ ok: false, error: "unauthorized", message: "Your session has expired. Please sign in again." }, 401);
      return await handleOwner(request, env, route, me);
    }
    return json({ ok: false, error: "not_found" }, 404);
  } catch (err) {
    console.error("studio error", err && err.stack ? err.stack : err);
    return json({ ok: false, error: "server_error" }, 500);
  }
}

export default {
  async fetch(request, env) {
    return handle(request, env);
  },
  async scheduled(event, env) {
    const result = await runSchedule(env, newsletterTools);
    if (!result.ok) console.log("newsletter not sent:", result.message);
  }
};
