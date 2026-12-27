// The Bafwire Bordeaux newsletter: sign-up, unsubscribe, and the edition.
// worker.js calls handleNewsletter() for readers, handleNewsletterAdmin() for the owner's
// Newsletter tab and runSchedule() every morning (time: `triggers` in /wrangler.jsonc).
//
// It shares nothing with bafwire.com. Subscribers are kept in this Worker's own STUDIO_KV, never in
// the mail service's contact list, which both sites could read. No route returns an address: the
// owner sees how many subscribers there are, not who they are.
//
// KV keys: subscriber:<email> · newsletter:auto ("1" = send every morning, off by default) ·
//          newsletter:sent (story ids already sent) · newsletter:edition (the last or unfinished edition)
const SUBSCRIBER = "subscriber:";
const AUTO_KEY = "newsletter:auto";
const SENT_KEY = "newsletter:sent";
const EDITION_KEY = "newsletter:edition";

const NAME = "Bafwire Bordeaux newsletter";
const UNSUBSCRIBE_TTL = 5 * 365 * 24 * 3600;
const STORY_DAYS = 8;
const MAX_STORIES = 8;
const BATCH = 100; // the most the mail service takes in one call
const MAX_BATCHES = 10; // per run; a longer list continues with the next run

const CATEGORY_LABELS = { news: "News", business: "Business", jobs: "Jobs & Visas", whatson: "What’s On", sport: "Sport", culture: "Culture", tech: "Science & Tech" };

const isOpen = (env) => Boolean(env.TOKEN_SECRET && env.STUDIO_KV && env.RESEND_API_KEY);

async function readJson(env, key, fallback) {
  try {
    return JSON.parse(await env.STUDIO_KV.get(key)) ?? fallback;
  } catch (_) {
    return fallback;
  }
}

async function subscribers(env) {
  const emails = [];
  let cursor;
  do {
    const page = await env.STUDIO_KV.list({ prefix: SUBSCRIBER, cursor });
    emails.push(...page.keys.map((k) => k.name.slice(SUBSCRIBER.length)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return emails.sort();
}

/* ------------------------------ Stories --------------------------------- */

async function siteStories(env, h) {
  const res = await env.ASSETS.fetch(new Request(`${h.SITE_URL}/data/articles.json`));
  if (!res.ok) throw new Error(`stories not readable: ${res.status}`);
  return res.json();
}

/* New stories no edition has carried yet, the front-page lead first. Paid stories stay out. */
async function newStories(env, h) {
  const sent = new Set(await readJson(env, SENT_KEY, []));
  const since = Date.now() - STORY_DAYS * 86400000;
  return (await siteStories(env, h))
    .filter((a) => a.specLevel !== "partner" && !sent.has(a.id) && Date.parse(a.date) >= since)
    .sort((x, y) => Boolean(y.featured) - Boolean(x.featured) || Date.parse(y.date) - Date.parse(x.date))
    .slice(0, MAX_STORIES);
}

/* ------------------------------- Emails --------------------------------- */

const SERIF = "font-family:Georgia,'Times New Roman',serif;";
const SANS = "font-family:Arial,Helvetica,sans-serif;";

function emailShell(h, title, preview, inner, foot) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>${h.esc(title)}</title></head>
<body style="margin:0;padding:0;background:#FFFFFF;">
<div style="display:none;max-height:0;overflow:hidden;">${h.esc(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
<tr><td style="padding:0 0 14px;border-bottom:1px solid #141413;"><a href="${h.SITE_URL}" style="${SERIF}font-size:26px;font-weight:700;color:#141413;text-decoration:none;">Bafwire<span style="color:#C83E2B;">.</span></a> <span style="${SANS}font-size:11px;letter-spacing:2px;color:#76736C;">BORDEAUX</span></td></tr>
${inner}
<tr><td style="padding:18px 0 0;border-top:1px solid #E5E1D8;${SANS}font-size:12px;line-height:1.6;color:#76736C;">${foot}
Published by AshifLabs · <a href="${h.SITE_URL}/legal" style="color:#76736C;">Legal notice</a> · <a href="${h.SITE_URL}/privacy" style="color:#76736C;">Privacy</a></td></tr>
</table></td></tr></table></body></html>`;
}

const button = (h, href, text) =>
  `<a href="${h.esc(href)}" style="display:inline-block;padding:13px 24px;background:#141413;color:#FFFFFF;${SANS}font-size:14px;font-weight:700;text-decoration:none;">${h.esc(text)}</a>`;

const footnote = 'You receive this because this address was entered on bordeaux.bafwire.com. <a href="{{UNSUBSCRIBE}}" style="color:#76736C;">Unsubscribe</a><br />';

function welcomeEmail(h) {
  return {
    subject: `Welcome to the ${NAME}`,
    html: emailShell(h, `Welcome to the ${NAME}`, "You are subscribed.", `<tr><td style="padding:26px 0;">
<h1 style="margin:0 0 12px;${SERIF}font-size:26px;font-weight:400;color:#141413;">You are subscribed</h1>
<p style="margin:0 0 20px;${SERIF}font-size:16px;line-height:1.6;color:#4A4843;">You will get the new stories from Bafwire Bordeaux in one free email, in the morning when there is news.</p>
${button(h, h.SITE_URL, "Read the latest stories")}
<p style="margin:20px 0 0;${SANS}font-size:13px;line-height:1.6;color:#76736C;">You did not sign up? <a href="{{UNSUBSCRIBE}}" style="color:#76736C;">Unsubscribe here</a> and your address is deleted.</p></td></tr>`, footnote),
    text: `You are subscribed to the ${NAME}.\n\nYou will get the new stories in one free email, in the morning when there is news.\n\nYou did not sign up? Unsubscribe here and your address is deleted:\n{{UNSUBSCRIBE}}\n\nLegal notice: ${h.SITE_URL}/legal`
  };
}

/* {{UNSUBSCRIBE}} is filled in for every reader */
function edition(h, stories) {
  const [lead, ...rest] = stories;
  const url = (a) => `${h.SITE_URL}/news/${encodeURIComponent(a.id)}`;
  const label = (a) => `<p style="margin:0 0 6px;${SANS}font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#8A6D1F;">${h.esc(CATEGORY_LABELS[a.category] || "News")}</p>`;
  const row = (a, big) => `<tr><td style="padding:22px 0;${big ? "" : "border-top:1px solid #E5E1D8;"}">
${big && a.image ? `<a href="${h.esc(url(a))}"><img src="${h.esc(new URL(a.image, `${h.SITE_URL}/`).href)}" width="600" alt="${h.esc(a.imageAlt || "")}" style="display:block;width:100%;height:auto;border:0;" /></a><p style="margin:6px 0 16px;${SANS}font-size:11px;color:#76736C;">${h.esc(a.imageCredit || "")}</p>` : ""}
${label(a)}<h2 style="margin:0 0 8px;${SERIF}font-size:${big ? 27 : 20}px;line-height:1.25;font-weight:${big ? 400 : 700};"><a href="${h.esc(url(a))}" style="color:#141413;text-decoration:none;">${h.esc(a.title)}</a></h2>
<p style="margin:0;${SERIF}font-size:16px;line-height:1.55;color:#4A4843;">${h.esc(a.excerpt)}</p></td></tr>`;
  return {
    subject: lead.title,
    html: emailShell(h, NAME, lead.excerpt, row(lead, true) + rest.map((a) => row(a, false)).join("") + `<tr><td style="padding:6px 0 26px;">${button(h, h.SITE_URL, "Read more on the site")}</td></tr>`,
      footnote),
    text: `${stories.map((a) => `${a.title}\n${a.excerpt}\n${url(a)}`).join("\n\n")}\n\nUnsubscribe: {{UNSUBSCRIBE}}\nLegal notice: ${h.SITE_URL}/legal`
  };
}

async function letterTo(env, h, email, letter) {
  const token = await h.createToken(email, env.TOKEN_SECRET, UNSUBSCRIBE_TTL, "unsubscribe");
  const link = `${h.SITE_URL}/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`;
  return {
    from: env.MAIL_FROM,
    to: [email],
    reply_to: h.REPLY_TO,
    subject: letter.subject,
    html: letter.html.replaceAll("{{UNSUBSCRIBE}}", link),
    text: letter.text.replaceAll("{{UNSUBSCRIBE}}", link),
    headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
  };
}

/* ------------------------------- Sending -------------------------------- */

/* Sends the new stories to everyone, in groups. The place reached is saved after each group, so an
   interrupted edition continues where it stopped and nobody gets it twice. */
async function sendEdition(env, h) {
  let ed = await readJson(env, EDITION_KEY, null);
  if (!ed || ed.done) {
    const stories = await newStories(env, h);
    if (!stories.length) return { ok: false, error: "no_stories", message: "There are no new stories since the last newsletter." };
    ed = { id: crypto.randomUUID(), stories: stories.map((a) => a.id), after: "", sent: 0, at: new Date().toISOString(), done: false };
  }
  const waiting = (await subscribers(env)).filter((e) => e > ed.after);
  if (!waiting.length && !ed.sent) return { ok: false, error: "no_subscribers", message: "Nobody has subscribed yet." };

  const all = await siteStories(env, h);
  const stories = ed.stories.map((id) => all.find((a) => a.id === id)).filter(Boolean);
  // Saved before anything goes out, so a second run continues this edition instead of starting another
  const save = () => env.STUDIO_KV.put(EDITION_KEY, JSON.stringify(ed));
  await save();

  if (stories.length) {
    const letter = edition(h, stories);
    for (let n = 0; n < MAX_BATCHES && waiting.length; n++) {
      const group = waiting.splice(0, BATCH);
      const letters = await Promise.all(group.map((email) => letterTo(env, h, email, letter)));
      // The key makes the mail service ignore a repeat of the same group
      const res = await h.resend(env, "/emails/batch", "POST", letters, { "idempotency-key": `bordeaux-${ed.id}-${ed.sent}` });
      if (!res.ok) {
        console.error("newsletter group failed", res.status, JSON.stringify(res.data).slice(0, 300));
        return { ok: false, error: "email_failed", message: `The mail service stopped after ${ed.sent} emails (error ${res.status}). Send again to continue from there.`, sent: ed.sent };
      }
      ed.after = group.at(-1);
      ed.sent += group.length;
      await save();
    }
  }
  if (waiting.length) return { ok: true, sent: ed.sent, left: waiting.length };

  const sentIds = await readJson(env, SENT_KEY, []);
  await env.STUDIO_KV.put(SENT_KEY, JSON.stringify([...new Set([...ed.stories, ...sentIds])].slice(0, 500)));
  ed.done = true;
  await save();
  return { ok: true, sent: ed.sent, left: 0 };
}

export async function runSchedule(env, h) {
  if (!isOpen(env) || (await env.STUDIO_KV.get(AUTO_KEY)) !== "1") return { ok: true, skipped: true };
  return sendEdition(env, h);
}

/* ------------------------------- Readers -------------------------------- */

function page(h, title, inner, status = 200) {
  return new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><meta name="robots" content="noindex" /><title>${h.esc(title)} — Bafwire Bordeaux</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<style>body{margin:0;background:#fff;color:#141413;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;line-height:1.6}main{max-width:560px;margin:0 auto;padding:48px 22px}.brand{font-family:Georgia,serif;font-size:1.6rem;font-weight:700;color:inherit;text-decoration:none}.brand span{color:#C83E2B}h1{font-family:Georgia,serif;font-weight:400;font-size:2rem;line-height:1.2;margin:34px 0 12px;padding-top:24px;border-top:1px solid #E5E1D8}p{color:#4A4843}.btn{display:inline-block;margin-top:8px;padding:13px 24px;border:0;background:#141413;color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}</style></head>
<body><main><a class="brand" href="/">Bafwire<span>.</span> Bordeaux</a><h1>${h.esc(title)}</h1>${inner}</main></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY" }
  });
}

const home = '<a class="btn" href="/">Go to the front page</a>';

async function subscribe(request, env, h) {
  const body = await h.parseJson(request, 4096);
  if (!body) return h.json({ ok: false, error: "bad_request", message: "Invalid request." }, 400);
  // A field people do not see. Only programs fill it in.
  if (typeof body.website === "string" && body.website.trim()) return h.json({ ok: true, message: "You are subscribed." });
  const email = h.normalizeEmail(body.email);
  if (!email) return h.json({ ok: false, error: "invalid_email", message: "Please enter a valid email address." }, 400);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (await h.rateLimited(env, `rl:newsletter_ip:${ip}:${Math.floor(Date.now() / 3600000)}`, 10, 3600)) {
    return h.json({ ok: false, error: "rate_limited", message: "Too many requests. Please try again later." }, 429);
  }
  const done = h.json({ ok: true, message: "You are subscribed. A welcome email is on its way." });
  // The same answer whether or not the address is known, so nobody can test who subscribes
  if (await env.STUDIO_KV.get(SUBSCRIBER + email)) return done;
  if (await h.rateLimited(env, `rl:newsletter_email:${email}`, 3, 3600)) {
    return h.json({ ok: false, error: "rate_limited", message: "Too many requests. Please try again later." }, 429);
  }
  // The owner chose sign-up without a confirmation link (Dec 24, 2026). The welcome email tells the
  // person whose address it is, and an address that the mail service refuses is not kept.
  const sent = await h.resend(env, "/emails", "POST", await letterTo(env, h, email, welcomeEmail(h)));
  if (!sent.ok) return h.json({ ok: false, error: "email_failed", message: "We could not sign you up. Please check the address or try again later." }, 502);
  // The date is kept as proof that the reader agreed
  await env.STUDIO_KV.put(SUBSCRIBER + email, JSON.stringify({ subscribedAt: new Date().toISOString() }));
  return done;
}

/* The token is in the address when the link is opened (and for the mail program's own unsubscribe
   button), and in the form when the button on our page is pressed. Opening the link changes
   nothing, because mail scanners open links too. */
async function unsubscribe(request, env, h) {
  let token = new URL(request.url).searchParams.get("token") || "";
  if (request.method === "POST") token = new URLSearchParams((await request.text()).slice(0, 4096)).get("token") || token;
  const email = await h.verifyToken(token, env.TOKEN_SECRET, "unsubscribe");
  if (!email) return page(h, "This link no longer works", `<p>Write to <a href="mailto:${h.REPLY_TO}">${h.REPLY_TO}</a> and we will take you off the list.</p>`, 400);
  if (request.method === "GET") {
    return page(h, "Unsubscribe", `<p>Stop sending the ${NAME} to <strong>${h.esc(email)}</strong>?</p><form method="POST" action="/api/newsletter/unsubscribe"><input type="hidden" name="token" value="${h.esc(token)}" /><button class="btn" type="submit">Unsubscribe</button></form>`);
  }
  await env.STUDIO_KV.delete(SUBSCRIBER + email);
  return page(h, "You are unsubscribed", `<p>Your address has been deleted from our list.</p>${home}`);
}

export async function handleNewsletter(request, env, route, h) {
  const method = request.method;
  // The site shows the sign-up form only when this says it is open
  if (route === "/newsletter/status" && method === "GET") return h.json({ ok: true, open: isOpen(env) });
  if (!isOpen(env)) return h.json({ ok: false, error: "not_open", message: "The newsletter is not open yet." }, 503);
  if (route === "/newsletter/subscribe" && method === "POST") return subscribe(request, env, h);
  if (route === "/newsletter/unsubscribe" && ["GET", "POST"].includes(method)) return unsubscribe(request, env, h);
  return null;
}

/* ------------------ Owner Studio, Newsletter tab (owner only) ------------------- */

export async function handleNewsletterAdmin(request, env, route, me, h) {
  const { json } = h;
  if (route === "/owner/newsletter" && request.method === "GET") {
    const [emails, stories, auto, last] = await Promise.all([subscribers(env), newStories(env, h), env.STUDIO_KV.get(AUTO_KEY), readJson(env, EDITION_KEY, null)]);
    return json({
      ok: true,
      open: isOpen(env),
      subscribers: emails.length,
      auto: auto === "1",
      stories: stories.map((a) => ({ id: a.id, title: a.title, category: a.category })),
      last: last && { at: last.at, sent: last.sent, done: last.done, stories: last.stories.length }
    });
  }
  if (route === "/owner/newsletter/auto" && request.method === "POST") {
    const body = await h.parseJson(request, 1024);
    if (!body || typeof body.enabled !== "boolean") return json({ ok: false, error: "bad_request", message: "Invalid request." }, 400);
    await env.STUDIO_KV.put(AUTO_KEY, body.enabled ? "1" : "0");
    return json({ ok: true, auto: body.enabled });
  }
  if (route === "/owner/newsletter/test" && request.method === "POST") {
    const stories = await newStories(env, h);
    if (!stories.length) return json({ ok: false, error: "no_stories", message: "There are no new stories since the last newsletter." }, 409);
    const letter = await letterTo(env, h, me.email, edition(h, stories));
    const sent = await h.resend(env, "/emails", "POST", { ...letter, subject: `[TEST] ${letter.subject}` });
    return sent.ok ? json({ ok: true, to: me.email }) : json({ ok: false, error: "email_failed", message: "The mail service did not accept the test email." }, 502);
  }
  if (route === "/owner/newsletter/send" && request.method === "POST") {
    const result = await sendEdition(env, h);
    return json(result, result.ok ? 200 : result.error === "email_failed" ? 502 : 409);
  }
  return null;
}
