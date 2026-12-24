// Owner Studio: the team, drafts waiting for approval, photo uploads and publishing.
// worker.js handles sign-in and calls handleStudio() with the signed-in person (`me`).
//
// Roles
//   owner   OWNER_EMAIL, does everything.
//   editor  runs the newsroom: sees, improves and sends back every journalist's story. May publish
//           only when the owner has switched that on in the Team tab (off by default). Can never
//           delete stories, change settings or manage people.
//   writer  a journalist: writes and sends own stories for approval.
//
// KV keys: team:members (one JSON list) · settings:editorsPublish ("1" = on) · draft:<id> · photo:<file name>
// Drafts and photos stay in KV, out of the repository, until the owner publishes the story.
import { cleanStory, cleanText, SLUG_RE, UPLOAD_RE } from "./sanitize.js";

const TEAM_KEY = "team:members";
const EDITORS_PUBLISH_KEY = "settings:editorsPublish";
const ROLES = ["editor", "writer"];
const ARTICLES_PATH = "data/articles.json";
const UPLOAD_DIR = "assets/img/uploads/";
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
const PHOTO_TTL = 365 * 24 * 3600;
const PHOTO_TTL_PUBLISHED = 14 * 24 * 3600;

// Everything a writer may call. Any route not listed here is for the owner only.
const WRITER_ROUTES = [
  ["GET", /^\/owner\/session$/],
  ["GET", /^\/owner\/files$/],
  ["GET", /^\/owner\/drafts(\/[a-z0-9-]+)?$/],
  ["POST", /^\/owner\/drafts$/],
  ["POST", /^\/owner\/drafts\/delete$/],
  ["POST", /^\/owner\/photos$/],
  ["GET", /^\/owner\/photos\/[a-z0-9.-]+$/]
];

// Added for editors. Publishing is checked again in handleStudio(), against the owner's switch.
const EDITOR_ROUTES = [
  ["POST", /^\/owner\/drafts\/return$/],
  ["POST", /^\/owner\/stories$/]
];

export function mayCall(me, method, route) {
  if (me.role === "owner") return true;
  const routes = me.role === "editor" ? [...WRITER_ROUTES, ...EDITOR_ROUTES] : WRITER_ROUTES;
  return routes.some(([m, re]) => m === method && re.test(route));
}

const editorsPublish = async (env) => Boolean(env.STUDIO_KV) && (await env.STUDIO_KV.get(EDITORS_PUBLISH_KEY)) === "1";

export async function mayPublish(env, me) {
  return me.role === "owner" || (me.role === "editor" && (await editorsPublish(env)));
}

export async function teamMembers(env) {
  if (!env.STUDIO_KV) return [];
  try {
    const list = JSON.parse((await env.STUDIO_KV.get(TEAM_KEY)) || "[]");
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

/* Who an email belongs to, or null. Asked on every request, so removing a person signs them out. */
export async function findPerson(env, email, owner) {
  if (!email) return null;
  if (owner && email === owner) return { email, role: "owner", name: "" };
  const m = (await teamMembers(env)).find((x) => x.email === email);
  return m ? { email, role: ROLES.includes(m.role) ? m.role : "writer", name: m.name || "" } : null;
}

const randomId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

function bytesToB64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function sniffImage(buffer) {
  const b = new Uint8Array(buffer.slice(0, 12));
  const ascii = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (ascii.startsWith("\x89PNG\r\n")) return { ext: "png", type: "image/png" };
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  return null;
}

/* ------------------------------- Handler -------------------------------- */

export async function handleStudio(request, env, route, me, h) {
  const { json, esc, resend, parseJson, normalizeEmail, rateLimited, ghRequest, utf8ToB64, b64ToUtf8, ownerEmail, validateArticlesData, SITE_URL, REPLY_TO } = h;
  const kv = env.STUDIO_KV;
  const method = request.method;
  const isOwner = me.role === "owner";
  const isEditor = me.role === "editor";
  const fail = (status, error, message, extra) => json({ ok: false, error, message, ...extra }, status);

  async function mail(to, subject, heading, paragraphs, button) {
    const html = `<!DOCTYPE html><html lang="en"><body style="margin:0;background:#FAF9F6;padding:32px 12px;">
<div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E1D8;padding:30px 32px;color:#141413;">
<p style="margin:0 0 20px;font-family:Georgia,serif;font-size:24px;font-weight:700;">Bafwire<span style="color:#C83E2B;">.</span> Bordeaux</p>
<h1 style="margin:0 0 12px;font-family:Georgia,serif;font-size:24px;line-height:1.3;font-weight:400;">${esc(heading)}</h1>
${paragraphs.map((p) => `<p style="margin:0 0 14px;font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#4A4843;white-space:pre-line;">${esc(p)}</p>`).join("\n")}
<a href="${SITE_URL}/owner#stories" style="display:inline-block;margin-top:6px;padding:12px 22px;background:#141413;color:#FFFFFF;font-family:Arial,sans-serif;font-size:14px;font-weight:700;text-decoration:none;">${esc(button)}</a>
</div></body></html>`;
    const r = await resend(env, "/emails", "POST", {
      from: env.MAIL_FROM,
      to: [to],
      reply_to: REPLY_TO,
      subject,
      html,
      text: `${heading}\n\n${paragraphs.join("\n\n")}\n\n${SITE_URL}/owner`
    });
    return r.ok;
  }

  /* ---- GitHub: read the stories and write them with their new photos in ONE commit ---- */

  async function gh(path, verb, body) {
    const r = await ghRequest(env, path, verb, body);
    if (!r.ok) {
      const err = new Error((r.data && r.data.message) || "GitHub error");
      err.status = r.status;
      throw err;
    }
    return r.data;
  }

  async function changeStories(edit, message) {
    const branch = env.GITHUB_BRANCH || "main";
    for (let attempt = 0; ; attempt++) {
      const head = (await gh(`/git/ref/heads/${branch}`)).object.sha;
      const baseTree = (await gh(`/git/commits/${head}`)).tree.sha;
      const file = await gh(`/contents/${ARTICLES_PATH}?ref=${head}`);
      // The contents API leaves files over 1 MB empty; the blob always has them
      const content = file.content || (await gh(`/git/blobs/${file.sha}`)).content;
      const stories = JSON.parse(b64ToUtf8(content));

      const result = edit(stories);
      if (result.error) return result;
      const invalid = validateArticlesData(result.stories);
      if (invalid) return { error: fail(400, "invalid_data", invalid) };

      const tree = [];
      const names = result.story ? [...new Set([...JSON.stringify(result.story).matchAll(UPLOAD_RE)].map((m) => m[1]))] : [];
      for (const name of names) {
        const photo = await kv.getWithMetadata(`photo:${name}`, "arrayBuffer");
        if (photo.value && !(photo.metadata && photo.metadata.published)) {
          const blob = await gh("/git/blobs", "POST", { content: bytesToB64(photo.value), encoding: "base64" });
          tree.push({ path: UPLOAD_DIR + name, mode: "100644", type: "blob", sha: blob.sha });
        } else if (!photo.value) {
          const there = await ghRequest(env, `/contents/${UPLOAD_DIR}${name}?ref=${head}`);
          if (!there.ok) return { error: fail(400, "photo_missing", "One of the photos is no longer stored. Remove it and upload it again.") };
        }
      }
      const json2 = await gh("/git/blobs", "POST", { content: utf8ToB64(`${JSON.stringify(result.stories, null, 2)}\n`), encoding: "base64" });
      tree.push({ path: ARTICLES_PATH, mode: "100644", type: "blob", sha: json2.sha });
      const newTree = await gh("/git/trees", "POST", { base_tree: baseTree, tree });
      const commit = await gh("/git/commits", "POST", { message, tree: newTree.sha, parents: [head] });
      try {
        await gh(`/git/refs/heads/${branch}`, "PATCH", { sha: commit.sha, force: false });
      } catch (err) {
        // Someone else saved in between: start again from the new version
        if ((err.status === 422 || err.status === 409) && attempt < 3) continue;
        throw err;
      }
      // Keep a copy for a while: the website needs a few minutes to deploy the new files
      for (const t of tree.slice(0, -1)) {
        const name = t.path.slice(UPLOAD_DIR.length);
        const photo = await kv.getWithMetadata(`photo:${name}`, "arrayBuffer");
        if (photo.value) await kv.put(`photo:${name}`, photo.value, { metadata: { ...photo.metadata, published: true }, expirationTtl: PHOTO_TTL_PUBLISHED });
      }
      return result;
    }
  }

  const githubFail = (err) => {
    console.error("studio github error", err && err.stack ? err.stack : err);
    return fail(502, "github_error", `The story was not saved: GitHub answered “${err.message}”. Please try again.`);
  };

  /* ---- Drafts ---- */

  const loadDraft = async (id) => (SLUG_RE.test(id || "") ? JSON.parse((await kv.get(`draft:${id}`)) || "null") : null);
  const canSee = (d) => d && (isOwner || d.email === me.email || (isEditor && d.email !== ownerEmail(env)));
  const summary = (d) => ({ id: d.id, title: cleanText(d.story.title, 140), status: d.status, email: d.email, name: d.name, at: d.at, originalId: d.originalId || "", note: d.note ? cleanText(d.note, 80) : "" });
  const storeDraft = (d) => kv.put(`draft:${d.id}`, JSON.stringify(d), { metadata: summary(d) });

  if (!kv) return fail(500, "not_configured", "KV storage is not configured.");

  if (route === "/owner/drafts" && method === "GET") {
    const drafts = [];
    let cursor;
    do {
      const page = await kv.list({ prefix: "draft:", cursor });
      for (const k of page.keys) if (k.metadata && canSee(k.metadata)) drafts.push(k.metadata);
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    drafts.sort((a, b) => b.at - a.at);
    return json({ ok: true, drafts });
  }

  if (route === "/owner/drafts" && method === "POST") {
    const body = await parseJson(request, 400000);
    if (!body || typeof body.story !== "object" || !body.story) return fail(400, "bad_request", "Invalid or oversized story.");
    const old = body.id ? await loadDraft(body.id) : null;
    if (body.id && !old) return fail(404, "not_found", "This draft no longer exists. It may have been published or deleted.");
    if (old && !canSee(old)) return fail(403, "forbidden", "This draft belongs to someone else.");
    if (old && body.rev !== old.rev) return fail(409, "conflict", "Someone else changed this draft while you had it open. Copy your changes, then open it again.");
    const story = cleanStory(body.story);
    if (me.role === "writer") delete story.featured;
    // A plain save never moves a story on or back: one that is waiting for approval stays waiting
    const status = body.submit ? "review" : old ? old.status : "draft";
    if (status === "review" && (!story.title || !story.excerpt || !story.body.length)) return fail(400, "incomplete", "Add a headline, a summary and some text first.");
    const draft = {
      id: old ? old.id : randomId(),
      rev: old ? old.rev + 1 : 1,
      story,
      status,
      email: old ? old.email : me.email,
      name: old ? old.name : me.name,
      at: Date.now(),
      note: old && status !== "review" ? old.note || "" : "",
      originalId: old ? old.originalId : SLUG_RE.test(body.originalId || "") ? body.originalId : "",
      base: old ? old.base : typeof body.base === "string" ? body.base.slice(0, 200000) : ""
    };
    await storeDraft(draft);
    let notified = false;
    if (status === "review" && !isOwner && (!old || old.status !== "review")) {
      const text = [`${me.name || me.email} sent ${draft.originalId ? "an edit of a published story" : "a story"} for approval.`, story.excerpt];
      const editors = (await teamMembers(env)).filter((m) => m.role === "editor" && m.email !== me.email).map((m) => m.email);
      const sent = await Promise.all([ownerEmail(env), ...editors].map((to) => mail(to, `For approval: ${story.title}`, story.title, text, "Review the story")));
      notified = sent[0];
    }
    return json({ ok: true, draft, notified });
  }

  if (route === "/owner/drafts/return" && method === "POST") {
    const body = await parseJson(request, 8192);
    const d = body && (await loadDraft(body.id));
    if (!d) return fail(404, "not_found", "This draft no longer exists.");
    if (!canSee(d)) return fail(403, "forbidden", "This draft belongs to someone else.");
    d.status = "changes";
    d.note = String(body.note || "").trim().slice(0, 2000);
    d.rev += 1;
    d.at = Date.now();
    await storeDraft(d);
    const notified = d.email !== me.email && (await mail(d.email, `Changes requested: ${d.story.title}`, d.story.title,
      ["Your story was sent back with a note:", d.note || "Please have another look."], "Open the story"));
    return json({ ok: true, draft: d, notified });
  }

  if (route === "/owner/drafts/delete" && method === "POST") {
    const body = await parseJson(request, 1024);
    const d = body && (await loadDraft(body.id));
    if (d && !canSee(d)) return fail(403, "forbidden", "This draft belongs to someone else.");
    if (d) await kv.delete(`draft:${d.id}`);
    return json({ ok: true });
  }

  if (route.startsWith("/owner/drafts/") && method === "GET") {
    const d = await loadDraft(route.slice("/owner/drafts/".length));
    if (!canSee(d)) return fail(404, "not_found", "This draft no longer exists. It may have been published or deleted.");
    return json({ ok: true, draft: d });
  }

  /* ---- Photos ---- */

  if (route === "/owner/photos" && method === "POST") {
    if (await rateLimited(env, `rl:photo:${me.email}:${Math.floor(Date.now() / 3600000)}`, 80, 3600)) return fail(429, "rate_limited", "Too many uploads this hour. Please wait a little.");
    if (Number(request.headers.get("content-length") || 0) > PHOTO_MAX_BYTES) return fail(413, "too_large", "This photo is too large (6 MB at most).");
    const data = await request.arrayBuffer();
    if (data.byteLength > PHOTO_MAX_BYTES) return fail(413, "too_large", "This photo is too large (6 MB at most).");
    const kind = sniffImage(data);
    if (!kind) return fail(400, "not_an_image", "Only JPEG, PNG and WebP photos can be uploaded.");
    const wanted = (new URL(request.url).searchParams.get("name") || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
    const name = `${wanted || "photo"}-${randomId().slice(0, 8)}.${kind.ext}`;
    await kv.put(`photo:${name}`, data, { metadata: { type: kind.type, by: me.email }, expirationTtl: PHOTO_TTL });
    return json({ ok: true, path: UPLOAD_DIR + name });
  }

  if (route.startsWith("/owner/photos/") && method === "GET") {
    const photo = await kv.getWithMetadata(`photo:${route.slice("/owner/photos/".length)}`, "arrayBuffer");
    if (!photo.value) return fail(404, "not_found", "Photo not found.");
    return new Response(photo.value, {
      headers: { "content-type": (photo.metadata && photo.metadata.type) || "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600", "access-control-allow-origin": "*" }
    });
  }

  /* ---- Publishing (the owner, and editors when the owner allows it) ---- */

  if (route === "/owner/stories" && method === "POST") {
    if (!(await mayPublish(env, me))) return fail(403, "approval_needed", "Only the owner can publish. Send the story for approval.");
    const body = await parseJson(request, 600000);
    if (!body || typeof body.story !== "object" || !body.story) return fail(400, "bad_request", "Invalid or oversized story.");
    const story = cleanStory(body.story);
    const originalId = body.originalId || "";
    if (originalId) story.id = originalId; // a published address never changes
    const draft = body.draftId ? await loadDraft(body.draftId) : null;
    if (draft && !canSee(draft)) return fail(403, "forbidden", "This draft belongs to someone else.");
    if (body.draftId && !draft) return fail(404, "not_found", "This draft no longer exists. It may have been published already.");
    let result;
    try {
      result = await changeStories((stories) => {
        const at = stories.findIndex((s) => s.id === story.id);
        if (originalId && at < 0) return { error: fail(404, "not_found", "This story is no longer on the site.") };
        if (!originalId && at >= 0) return { error: fail(400, "duplicate_id", `Another story already uses the address “${story.id}”. Change the web address.`) };
        if (originalId && body.base && !body.force && JSON.stringify(stories[at]) !== body.base) {
          return { error: fail(409, "conflict", "The published story changed after this edit was started.") };
        }
        const ids = new Set(stories.map((s) => s.id));
        if (story.related) story.related = story.related.filter((r) => ids.has(r) && r !== story.id);
        const next = stories.slice();
        if (at >= 0) next[at] = story;
        else next.unshift(story);
        if (story.featured) next.forEach((s, i) => { if (s.id !== story.id && s.featured) { next[i] = { ...s }; delete next[i].featured; } });
        return { stories: next, story };
      }, `content(studio): ${originalId ? "update" : "add"} ${story.id}${draft && draft.name ? `\n\nWritten by ${cleanText(draft.name, 80)}` : ""}`);
    } catch (err) {
      return githubFail(err);
    }
    if (result.error) return result.error;
    let notified = false;
    if (draft) {
      await kv.delete(`draft:${draft.id}`);
      if (draft.email !== me.email) {
        notified = await mail(draft.email, `Published: ${story.title}`, story.title, [`Your story was approved. It appears on Bafwire Bordeaux in a few minutes: ${SITE_URL}/news/${story.id}`], "Open Owner Studio");
      }
    }
    return json({ ok: true, story, stories: result.stories, notified });
  }

  if (route === "/owner/stories/delete" && method === "POST") {
    const body = await parseJson(request, 1024);
    const id = body && body.id;
    if (!SLUG_RE.test(id || "")) return fail(400, "bad_request", "Invalid request.");
    try {
      const result = await changeStories((stories) => {
        if (!stories.some((s) => s.id === id)) return { error: fail(404, "not_found", "This story is no longer on the site.") };
        return {
          stories: stories.filter((s) => s.id !== id).map((s) => (s.related && s.related.includes(id) ? { ...s, related: s.related.filter((r) => r !== id) } : s))
        };
      }, `content(studio): remove ${id}`);
      return result.error || json({ ok: true, stories: result.stories });
    } catch (err) {
      return githubFail(err);
    }
  }

  /* ---- Team (owner only) ---- */

  if (route === "/owner/team" && method === "GET") {
    return json({ ok: true, owner: ownerEmail(env), members: await teamMembers(env), editorsPublish: await editorsPublish(env) });
  }

  if (route === "/owner/team" && method === "POST") {
    const body = await parseJson(request, 2048);
    const email = body && normalizeEmail(body.email);
    const name = body && cleanText(body.name, 80);
    const role = body && ROLES.includes(body.role) ? body.role : "writer";
    if (!email) return fail(400, "invalid_email", "Enter a valid email address.");
    if (!name) return fail(400, "invalid_name", "Enter the person's name. It is used as their byline.");
    if (email === ownerEmail(env)) return fail(400, "is_owner", "That is the owner account.");
    const members = await teamMembers(env);
    if (members.length >= 50) return fail(400, "too_many", "The team can have up to 50 people.");
    const known = members.find((m) => m.email === email);
    if (known) Object.assign(known, { name, role });
    else members.push({ email, name, role, addedAt: Date.now() });
    await kv.put(TEAM_KEY, JSON.stringify(members));
    const notified = await mail(email, role === "editor" ? "You are now an editor of Bafwire Bordeaux" : "You can now write for Bafwire Bordeaux", `Welcome to Bafwire Bordeaux, ${name}`,
      ["You have been invited to Owner Studio, where Bafwire Bordeaux stories are written.", `Sign in with this email address (${email}). There is no password: you get a 6-digit code by email each time.`, role === "editor" ? "As an editor you see every journalist's story, can improve it or send it back with a note, and write your own." : "When a story is ready, send it for approval. You get an email when it is published or when changes are needed."], "Open Owner Studio");
    return json({ ok: true, members, notified, editorsPublish: await editorsPublish(env) });
  }

  if (route === "/owner/team/publishing" && method === "POST") {
    const body = await parseJson(request, 1024);
    if (!body || typeof body.enabled !== "boolean") return fail(400, "bad_request", "Send { enabled: true } or { enabled: false }.");
    await kv.put(EDITORS_PUBLISH_KEY, body.enabled ? "1" : "0");
    return json({ ok: true, editorsPublish: body.enabled });
  }

  if (route === "/owner/team/remove" && method === "POST") {
    const body = await parseJson(request, 2048);
    const members = (await teamMembers(env)).filter((m) => m.email !== (body && body.email));
    await kv.put(TEAM_KEY, JSON.stringify(members));
    return json({ ok: true, members, editorsPublish: await editorsPublish(env) });
  }

  return null;
}
