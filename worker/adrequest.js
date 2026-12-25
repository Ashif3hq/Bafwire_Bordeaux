// The advertising request form on /advertise. Each request goes by email to the owner (or to the
// optional secret ADS_EMAIL) and is stored nowhere. The answer to the reader never names that address.
const PLACES = {
  any: "Not sure yet",
  strip: "Sponsor strip (front page)",
  sidebar: "Sidebar box (front page and sections)",
  story: "End-of-story unit",
  partner: "Partner story"
};
const MAX_PER_DAY = 40; // all visitors together: the mail service's daily limit also carries the sign-in codes

const line = (v, max) => (typeof v === "string" ? v : "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim().slice(0, max);
const text = (v, max) => (typeof v === "string" ? v : "").replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").trim().slice(0, max);

export async function handleAdRequest(request, env, h) {
  const fail = (status, error, message) => h.json({ ok: false, error, message }, status);
  const to = String(env.ADS_EMAIL || env.OWNER_EMAIL || "").trim();
  const body = await h.parseJson(request, 16384);
  if (!body) return fail(400, "bad_request", "Something went wrong. Please try again in a moment.");
  const done = h.json({ ok: true });
  // A field people do not see. Only programs fill it in.
  if (line(body.website, 10)) return done;

  const name = line(body.name, 100);
  const email = h.normalizeEmail(body.email);
  const message = text(body.message, 3000);
  if (!name || !message) return fail(400, "missing", "Please fill in your name and your message.");
  if (!email) return fail(400, "invalid_email", "Please enter a valid email address.");
  if (!to || !env.STUDIO_KV || !env.RESEND_API_KEY) return fail(503, "not_open", "Your request could not be sent. Please write to us by email instead.");

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  if (await h.rateLimited(env, `rl:ads_ip:${ip}:${Math.floor(now / 3600000)}`, 5, 3600)) return fail(429, "rate_limited", "Too many requests. Please try again later.");
  if (await h.rateLimited(env, `rl:ads_day:${Math.floor(now / 86400000)}`, MAX_PER_DAY, 86400)) return fail(429, "rate_limited", "Your request could not be sent. Please write to us by email instead.");

  const business = line(body.business, 120);
  const rows = [
    ["Name", name],
    ["Business", business],
    ["Email", email],
    ["Phone", line(body.phone, 40)],
    ["Placement", Object.hasOwn(PLACES, body.place) ? PLACES[body.place] : PLACES.any],
    ["When", line(body.when, 120)],
    ["Page language", body.lang === "fr" ? "French" : "English"]
  ].filter(([, v]) => v);
  const foot = "Sent from the form on bordeaux.bafwire.com/advertise. Press Reply to answer this person. Their address has not been checked.";
  const sent = await h.resend(env, "/emails", "POST", {
    from: env.MAIL_FROM,
    to: [to],
    reply_to: email,
    subject: `Advertising request: ${business || name}`,
    text: `${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${message}\n\n${foot}`,
    html: `<div style="max-width:600px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#141413;">
<h1 style="font-family:Georgia,serif;font-size:24px;font-weight:400;">New advertising request</h1>
<table cellpadding="0" cellspacing="0">${rows.map(([k, v]) => `<tr><td style="padding:4px 18px 4px 0;color:#76736C;vertical-align:top;">${k}</td><td style="padding:4px 0;">${h.esc(v)}</td></tr>`).join("")}</table>
<p style="margin:18px 0;padding:16px 0;border-top:1px solid #E5E1D8;border-bottom:1px solid #E5E1D8;white-space:pre-wrap;">${h.esc(message)}</p>
<p style="font-size:12px;color:#76736C;">${foot}</p></div>`
  });
  if (!sent.ok) {
    console.error("advertising request not sent", sent.status);
    return fail(502, "email_failed", "Your request could not be sent. Please write to us by email instead.");
  }
  return done;
}
