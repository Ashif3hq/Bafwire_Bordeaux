// Run with: node --test worker/test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import { cleanHtml, cleanStory, cleanText } from "./sanitize.js";
import { fakeServices, siteFiles } from "./dev-server.mjs";

const OWNER = "owner@example.com";
const WRITER = "writer@example.com";
const EDITOR = "editor@example.com";
const story = (over = {}) => ({ id: "test-story", title: "A test story", excerpt: "What happened.", category: "culture", specLevel: "reported", date: "Dec 22, 2026", author: "Lea Martin", image: "assets/img/photos/x.jpg", imageCredit: "Photo: Test", source: "Ville de Bordeaux", sourceUrl: "https://www.wam.ae/en/x", body: ["First paragraph.", "Second paragraph."], ...over });
// The tests bring their own stories, so they do not depend on what is on the site
const PUBLISHED = [story({ id: "old-1", featured: true, related: ["old-3"] }), story({ id: "old-2" }), story({ id: "old-3" }), story({ id: "old-4" })];
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

async function setup() {
  const s = fakeServices({ ...siteFiles(), "data/articles.json": JSON.stringify(PUBLISHED) });
  const call = async (token, method, route, body, raw) => {
    const res = await worker.fetch(new Request(`https://bordeaux.bafwire.com/api/owner${route}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: raw || (body ? JSON.stringify(body) : undefined)
    }), s.env);
    const type = res.headers.get("content-type");
    return { status: res.status, type, ...(type.includes("json") ? await res.json() : {}) };
  };
  const signIn = async (email) => {
    const r = await call(null, "POST", "/auth/request", { email });
    if (!r.ok) return r;
    const code = s.mails.at(-1).subject.match(/\d{6}/)[0];
    return (await call(null, "POST", "/auth/verify", { email, code })).token;
  };
  const owner = await signIn(OWNER);
  await call(owner, "POST", "/team", { email: WRITER, name: "Lea Martin" });
  const writer = await signIn(WRITER);
  await call(owner, "POST", "/team", { email: EDITOR, name: "Sara Ali", role: "editor" });
  const editor = await signIn(EDITOR);
  const articles = () => JSON.parse(s.github.read("data/articles.json"));
  return Object.assign(s, { call, signIn, owner, writer, editor, articles });
}


test("only invited people can sign in, and removing them ends their session", async () => {
  const t = await setup();
  assert.equal((await t.signIn("stranger@example.com")).status, 403);
  assert.equal((await t.call(t.writer, "GET", "/session")).role, "writer");
  await t.call(t.owner, "POST", "/team/remove", { email: WRITER });
  assert.equal((await t.call(t.writer, "GET", "/session")).status, 401);
});

test("a writer cannot reach anything that belongs to the owner", async () => {
  const t = await setup();
  for (const [m, r] of [["PUT", "/files/analytics"], ["POST", "/team/publishing"], ["PUT", "/files/ads"], ["POST", "/stories"], ["POST", "/stories/delete"], ["GET", "/team"], ["POST", "/team"], ["POST", "/team/remove"], ["POST", "/drafts/return"]]) {
    assert.equal((await t.call(t.writer, m, r, m === "GET" ? undefined : {})).status, 403, `${m} ${r}`);
  }
  assert.deepEqual(Object.keys((await t.call(t.writer, "GET", "/files")).files), ["articles"]);
  assert.equal(t.github.commits, 0);
});

test("a story waits for approval, is sent back, then published with its photo in one commit", async () => {
  const t = await setup();
  const photo = await t.call(t.writer, "POST", "/photos?name=Lab bench.JPG", null, JPEG);
  assert.match(photo.path, /^assets\/img\/uploads\/lab-bench-jpg-[a-z0-9]{8}\.jpg$/);
  let d = (await t.call(t.writer, "POST", "/drafts", { story: story({ image: photo.path, featured: true }), submit: true })).draft;
  assert.equal(d.status, "review");
  assert.equal(d.story.featured, undefined);
  assert.deepEqual(t.mails.slice(-2).map((m) => m.to[0]).sort(), [EDITOR, OWNER]);
  assert.equal(t.github.commits, 0);

  d = (await t.call(t.owner, "POST", "/drafts/return", { id: d.id, note: "Add a source" })).draft;
  assert.equal(d.status, "changes");
  assert.deepEqual(t.mails.at(-1).to, [WRITER]);
  assert.equal((await t.call(t.writer, "POST", "/drafts", { id: d.id, rev: 1, story: story() })).status, 409);
  d = (await t.call(t.writer, "POST", "/drafts", { id: d.id, rev: d.rev, story: d.story, submit: true })).draft;

  const before = t.articles().length;
  const p = await t.call(t.owner, "POST", "/stories", { story: { ...d.story, featured: true }, draftId: d.id });
  assert.equal(p.ok, true, p.message);
  assert.equal(t.github.commits, 1);
  assert.equal(t.articles().length, before + 1);
  assert.deepEqual(t.articles().filter((a) => a.featured).map((a) => a.id), ["test-story"]);
  assert.deepEqual(new Uint8Array(t.github.read(photo.path)), JPEG);
  assert.equal((await t.call(t.owner, "GET", "/drafts")).drafts.length, 0);
  assert.match(t.mails.at(-1).subject, /^Published/);
  // Approving the same draft twice must not add it twice
  assert.equal((await t.call(t.owner, "POST", "/stories", { story: d.story, draftId: d.id })).status, 404);
});

test("writers only see their own drafts", async () => {
  const t = await setup();
  const d = (await t.call(t.owner, "POST", "/drafts", { story: story() })).draft;
  assert.equal((await t.call(t.writer, "GET", "/drafts")).drafts.length, 0);
  assert.equal((await t.call(t.writer, "GET", `/drafts/${d.id}`)).status, 404);
  assert.equal((await t.call(t.writer, "POST", "/drafts", { id: d.id, rev: 1, story: story() })).status, 403);
  assert.equal((await t.call(t.writer, "POST", "/drafts/delete", { id: d.id })).status, 403);
});

test("a save at the same moment as the daily run keeps both", async () => {
  const t = await setup();
  t.github.beforeRefUpdate = () => t.github.commit("data/articles.json", JSON.stringify([story({ id: "daily-story" }), ...t.articles()]));
  assert.equal((await t.call(t.owner, "POST", "/stories", { story: story() })).ok, true);
  assert.deepEqual(t.articles().slice(0, 2).map((a) => a.id), ["test-story", "daily-story"]);
});

test("editing: address is kept, a changed original is reported, duplicates are refused", async () => {
  const t = await setup();
  const old = t.articles()[3];
  const edit = (over) => t.call(t.owner, "POST", "/stories", { story: { ...old, id: "other", title: "New title" }, originalId: old.id, base: JSON.stringify(old), ...over });
  assert.equal((await edit({ base: "{}" })).status, 409);
  assert.equal((await edit()).ok, true);
  assert.equal(t.articles()[3].id, old.id);
  assert.equal(t.articles()[3].title, "New title");
  assert.equal((await t.call(t.owner, "POST", "/stories", { story: { ...story(), id: old.id } })).error, "duplicate_id");
});

test("deleting a story also removes links to it", async () => {
  const t = await setup();
  const target = t.articles().flatMap((a) => a.related || [])[0];
  assert.equal((await t.call(t.owner, "POST", "/stories/delete", { id: target })).ok, true);
  assert.ok(!t.articles().some((a) => a.id === target || (a.related || []).includes(target)));
});

test("uploads must be photos", async () => {
  const t = await setup();
  assert.equal((await t.call(t.writer, "POST", "/photos?name=x", null, "<svg onload=alert(1)>")).status, 400);
  const { path } = await t.call(t.writer, "POST", "/photos?name=x", null, JPEG);
  assert.equal((await t.call(t.writer, "GET", `/photos/${path.split("/").pop()}`)).type, "image/jpeg");
  assert.equal((await t.call(null, "GET", `/photos/${path.split("/").pop()}`)).status, 401);
});

test("scripts never survive, formatting does", () => {
  for (const bad of ["<script>alert(1)</script>hi", "<img src=x onerror=alert(1)>hi", "<a href=\"javascript:alert(1)\">hi</a>", "<a href='java&#115;cript:alert(1)'>hi</a>", "<svg/onload=alert(1)>hi", "<scr<script>x</script>ipt>hi", "<em onclick=\"x\">hi</em>", "<a href=\"https://a.b/\" onmouseover=\"x\">hi</a>", "<iframe srcdoc='<b>'>hi", "<b <img src=x onerror=alert(1)>hi"]) {
    for (const block of [true, false]) {
      const tags = cleanHtml(bad, { block }).match(/<[^>]*>/g) || [];
      assert.ok(tags.every((t) => /^<\/?(em|b|a)>$|^<a href="https:\/\/a\.b\/">$/.test(t)), `${bad} -> ${tags}`);
    }
  }
  assert.equal(cleanHtml("H<sub>2</sub>O at p < 0.05 <em>now"), "H<sub>2</sub>O at p &lt; 0.05 <em>now</em>");
  assert.equal(cleanText("<<b>img src=x onerror=1> p < 0.05"), "img src=x onerror=1> p < 0.05");
  assert.equal(cleanStory({ image: "javascript:x", sourceUrl: "javascript:x", body: [] }).image, undefined);
});

test("every published story survives a save unchanged", () => {
  // A save adds lazy loading and "/>" to photos, which changes nothing a reader sees
  const same = (x) => JSON.stringify(x).replaceAll(' loading=\\"lazy\\"', "").replaceAll(" />", ">");
  for (const a of JSON.parse(siteFiles()["data/articles.json"])) {
    const { readTime: _, ...clean } = cleanStory(a);
    const { readTime: __, ...orig } = a;
    for (const k of Object.keys(orig)) assert.equal(same(clean[k]), same(orig[k]), `${a.id}.${k}`);
  }
});

test("an editor handles journalists' stories, but the owner publishes until told otherwise", async () => {
  const t = await setup();
  const send = (token, body) => t.call(token, "POST", "/drafts", body);
  const own = (await send(t.owner, { story: story() })).draft;
  let d = (await send(t.writer, { story: story(), submit: true })).draft;
  assert.equal((await t.call(t.editor, "GET", "/session")).mayPublish, false);
  assert.deepEqual((await t.call(t.editor, "GET", "/drafts")).drafts.map((x) => x.id), [d.id]); // not the owner's
  assert.equal((await t.call(t.editor, "GET", `/drafts/${own.id}`)).status, 404);
  d = (await send(t.editor, { id: d.id, rev: d.rev, story: story({ title: "Better" }) })).draft;
  assert.equal(d.email, WRITER);
  assert.equal(d.status, "review");
  assert.equal((await t.call(t.editor, "POST", "/drafts/return", { id: own.id })).status, 403);
  d = (await t.call(t.editor, "POST", "/drafts/return", { id: d.id, note: "Add a photo" })).draft;
  assert.equal(d.status, "changes");

  const publish = (token) => t.call(token, "POST", "/stories", { story: story(), draftId: d.id });
  assert.equal((await publish(t.editor)).status, 403);
  assert.equal((await t.call(t.editor, "POST", "/team/publishing", { enabled: true })).status, 403);
  assert.equal(t.github.commits, 0);

  assert.equal((await t.call(t.owner, "POST", "/team/publishing", { enabled: true })).editorsPublish, true);
  assert.equal((await t.call(t.editor, "POST", "/stories", { story: story(), draftId: own.id })).status, 403);
  assert.equal((await publish(t.writer)).status, 403);
  assert.equal((await publish(t.editor)).ok, true);
  assert.equal((await t.call(t.editor, "POST", "/stories/delete", { id: "old-1" })).status, 403);
  await t.call(t.owner, "POST", "/team/publishing", { enabled: false });
  assert.equal((await t.call(t.editor, "POST", "/stories", { story: story({ id: "x" }) })).status, 403);
});

test("a story needs a credited photo and a source, unless it is our own reporting", async () => {
  const t = await setup();
  const publish = async (over) => (await t.call(t.owner, "POST", "/stories", { story: story(over) })).status;
  assert.equal(await publish({ image: "" }), 400);
  assert.equal(await publish({ imageCredit: "" }), 400);
  assert.equal(await publish({ sourceUrl: "" }), 400);
  assert.equal(await publish({ sourceUrl: "", source: "", specLevel: "firsthand" }), 200);
});

test("no route lists the mail service's emails or contacts", async () => {
  const t = await setup();
  assert.equal((await t.call(t.owner, "GET", "/overview")).status, 404);
  assert.equal((await t.call(t.owner, "PUT", "/files/articles", { data: [], sha: "x" })).status, 404);
});

const reader = (t, method, route, body, type = "application/json") =>
  worker.fetch(new Request(route.startsWith("http") ? route : `https://bordeaux.bafwire.com/api/newsletter${route}`, { method, headers: body ? { "content-type": type } : {}, body }), t.env);
const signUp = async (t, email, extra) => (await reader(t, "POST", "/subscribe", JSON.stringify({ email, website: "", ...extra }))).json();
const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const fresh = (t, stories) => t.github.commit("data/articles.json", JSON.stringify(stories));

test("newsletter: signing up works at once, unsubscribing deletes the address", async () => {
  const t = await setup();
  assert.equal((await signUp(t, "Reader@Example.com")).ok, true);
  assert.equal(t.mails.at(-1).to[0], "reader@example.com");
  const mails = t.mails.length;
  await signUp(t, "reader@example.com");
  assert.equal(t.mails.length, mails, "no second welcome email");
  assert.equal((await signUp(t, "not an address")).ok, false);
  await signUp(t, "robot@example.com", { website: "spam" });
  assert.equal((await t.call(t.owner, "GET", "/newsletter")).subscribers, 1);

  const link = t.mails.at(-1).headers["List-Unsubscribe"].slice(1, -1);
  assert.equal((await reader(t, "GET", link)).status, 200);
  assert.equal((await t.call(t.owner, "GET", "/newsletter")).subscribers, 1, "opening the link changes nothing");
  assert.equal((await reader(t, "GET", `${link}x`)).status, 400);
  // What a mail program sends for its own unsubscribe button
  await reader(t, "POST", link, "List-Unsubscribe=One-Click", "application/x-www-form-urlencoded");
  assert.equal((await t.call(t.owner, "GET", "/newsletter")).subscribers, 0);
});

test("newsletter: an address the mail service refuses is not kept", async () => {
  const t = await setup();
  t.failMails = (path) => path === "/emails";
  assert.equal((await signUp(t, "reader@example.com")).ok, false);
  assert.equal((await t.call(t.owner, "GET", "/newsletter")).subscribers, 0);
});

test("newsletter: each story goes out once, without partner stories, and the rest stays with the owner", async () => {
  const t = await setup();
  for (const token of [t.writer, t.editor]) {
    for (const [m, r] of [["GET", "/newsletter"], ["POST", "/newsletter/send"], ["POST", "/newsletter/test"], ["POST", "/newsletter/auto"]]) assert.equal((await t.call(token, m, r)).status, 403);
  }
  fresh(t, [story({ id: "new-1", title: "New one", date: today }), story({ id: "ad-1", title: "Paid one", specLevel: "partner", date: today }), story({ id: "old-1", date: "Jan 5, 2020" })]);
  assert.equal((await t.call(t.owner, "POST", "/newsletter/send")).error, "no_subscribers");
  for (const n of [1, 2]) await signUp(t, `reader${n}@example.com`);
  t.mails.length = 0;
  await t.call(t.owner, "POST", "/newsletter/test");
  assert.deepEqual(t.mails.map((m) => m.to[0]), [OWNER]);
  t.mails.length = 0;
  assert.equal((await t.call(t.owner, "POST", "/newsletter/send")).sent, 2);
  assert.deepEqual(t.mails.map((m) => m.to), [["reader1@example.com"], ["reader2@example.com"]], "nobody sees another address");
  assert.ok(t.mails[0].html.includes("New one") && !t.mails[0].html.includes("Paid one") && !t.mails[0].html.includes("{{"));
  assert.equal((await t.call(t.owner, "POST", "/newsletter/send")).error, "no_stories");
  assert.equal(t.mails.length, 2);
  assert.ok(!JSON.stringify(await t.call(t.owner, "GET", "/newsletter")).includes("reader1"), "addresses are not shown");
});

test("newsletter: an interrupted edition continues without sending twice", async () => {
  const t = await setup();
  fresh(t, [story({ id: "new-1", date: today })]);
  for (let i = 0; i < 150; i++) await t.env.STUDIO_KV.put(`subscriber:r${String(i).padStart(3, "0")}@example.com`, "{}");
  t.mails.length = 0;
  let calls = 0;
  t.failMails = (path) => path === "/emails/batch" && ++calls === 2;
  const first = await t.call(t.owner, "POST", "/newsletter/send");
  assert.deepEqual([first.ok, first.sent], [false, 100]);
  assert.equal((await t.call(t.owner, "POST", "/newsletter/send")).sent, 150);
  assert.equal(new Set(t.mails.map((m) => m.to[0])).size, 150);
  assert.equal(t.mails.length, 150);
});

test("newsletter: the morning run sends only when the owner has switched it on", async () => {
  const t = await setup();
  fresh(t, [story({ id: "new-1", date: today })]);
  await signUp(t, "reader@example.com");
  t.mails.length = 0;
  await worker.scheduled({}, t.env);
  assert.equal(t.mails.length, 0);
  await t.call(t.owner, "POST", "/newsletter/auto", { enabled: true });
  await worker.scheduled({}, t.env);
  await worker.scheduled({}, t.env);
  assert.equal(t.mails.length, 1);
});

test("newsletter: closed until the secrets are there", async () => {
  const t = await setup();
  delete t.env.RESEND_API_KEY;
  assert.equal((await (await reader(t, "GET", "/status")).json()).open, false);
  assert.equal((await signUp(t, "reader@example.com")).error, "not_open");
});

test("a refused sign-in email says why and does not use up the limit", async () => {
  const t = await setup();
  t.failMails = () => true;
  for (let i = 0; i < 4; i++) assert.match((await t.call(null, "POST", "/auth/request", { email: OWNER })).message, /Resend: 500/);
  t.failMails = null;
  assert.ok(await t.signIn(OWNER));
});

test("without its own secret, nobody can sign in", async () => {
  const t = await setup();
  delete t.env.TOKEN_SECRET;
  assert.equal((await t.call(t.owner, "GET", "/session")).status, 503);
});

test("the first story can be published on an empty site", async () => {
  const t = await setup();
  t.github.commit("data/articles.json", "[]");
  assert.equal((await t.call(t.owner, "POST", "/stories", { story: story() })).ok, true);
  assert.equal(t.articles().length, 1);
});

test("advertising request: emailed to the owner, safe to open, limited per visitor", async () => {
  const t = await setup();
  const start = t.mails.length;
  const ask = async (over = {}, ip = "1.1.1.1") => {
    const res = await worker.fetch(new Request("https://bordeaux.bafwire.com/api/advertise", { method: "POST", headers: { "cf-connecting-ip": ip }, body: JSON.stringify({ name: "Lea", business: "Cave\r\nBcc: x@example.com", email: "lea@example.com", place: "sidebar", message: "<b>Wine</b>\nin March", ...over }) }), t.env);
    return { status: res.status, ...(await res.json()) };
  };
  assert.deepEqual(await ask(), { status: 200, ok: true });
  const mail = t.mails.at(-1);
  assert.deepEqual(mail.to, [OWNER]);
  assert.equal(mail.reply_to, "lea@example.com");
  assert.equal(mail.subject, "Bafwire Bordeaux: advertising request from Cave Bcc: x@example.com");
  assert.match(mail.text, /Came from: Not known/);
  assert.match(mail.html, /&lt;b&gt;Wine&lt;\/b&gt;\nin March/);
  assert.match(mail.text, /Placement: Sidebar box/);

  assert.equal((await ask({ email: "nope" })).error, "invalid_email");
  assert.equal((await ask({ message: " " })).error, "missing");
  assert.equal((await ask({ website: "spam" })).ok, true);
  assert.equal(t.mails.length, start + 1);

  t.env.ADS_EMAIL = "ads@example.com";
  await ask({ from: "/fr/news/test-story", spot: "story" });
  assert.match(t.mails.at(-1).text, /Came from: https:\/\/bordeaux\.bafwire\.com\/fr\/news\/test-story \(the “Request/);
  assert.deepEqual(t.mails.at(-1).to, ["ads@example.com"]);
  for (const from of ["//evil.example", "/a b<c>", 5]) {
    await ask({ from });
    assert.match(t.mails.at(-1).text, /Came from: Not known/);
  }
  assert.equal((await ask()).status, 429);
  t.failMails = () => true;
  assert.equal((await ask({}, "2.2.2.2")).error, "email_failed");
});
