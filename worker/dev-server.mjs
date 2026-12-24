// Owner Studio on your own computer: `node worker/dev-server.mjs`, then open
// http://localhost:8787/owner. Runs the real Worker with a pretend GitHub, mail service and
// database in memory, so nothing you do here reaches the live site. Sign-in codes are printed.
// test.mjs uses the same pretend services.
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "./worker.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

export function memoryKv() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k).value : null; },
    async getWithMetadata(k) { const e = m.get(k); return { value: e ? e.value : null, metadata: e ? e.metadata : null }; },
    async put(k, value, o = {}) { m.set(k, { value, metadata: o.metadata ? JSON.parse(JSON.stringify(o.metadata)) : null }); },
    async delete(k) { m.delete(k); },
    async list({ prefix }) { return { keys: [...m].filter(([k]) => k.startsWith(prefix)).map(([name, e]) => ({ name, metadata: e.metadata })), list_complete: true }; }
  };
}

/* Just enough of GitHub's REST API for reading files and making commits */
export function fakeGithub(files) {
  const objects = new Map();
  const put = (type, value) => {
    const sha = createHash("sha1").update(type + JSON.stringify(value)).digest("hex");
    objects.set(sha, value);
    return sha;
  };
  const tree = {};
  for (const [path, text] of Object.entries(files)) tree[path] = put("blob", Buffer.from(text).toString("base64"));
  const gh = { head: put("commit", { tree: put("tree", tree), message: "start", parents: [] }), beforeRefUpdate: null, commits: 0 };
  gh.tree = () => objects.get(objects.get(gh.head).tree);
  gh.read = (path) => (gh.tree()[path] ? Buffer.from(objects.get(gh.tree()[path]), "base64") : null);
  gh.message = () => objects.get(gh.head).message;
  gh.commit = (path, text) => {
    gh.head = put("commit", { tree: put("tree", { ...gh.tree(), [path]: put("blob", Buffer.from(text).toString("base64")) }), message: "outside", parents: [gh.head] });
  };
  gh.answer = (path, method, body) => {
    let m;
    if (path.startsWith("/git/ref/heads/")) return [200, { object: { sha: gh.head } }];
    if ((m = path.match(/^\/git\/commits\/(\w+)$/))) return [200, { tree: { sha: objects.get(m[1]).tree } }];
    if ((m = path.match(/^\/contents\/([^?]+)/))) {
      const sha = gh.tree()[m[1]];
      if (method === "PUT") {
        if (body.sha !== sha) return [409, { message: "does not match" }];
        gh.commit(m[1], Buffer.from(body.content, "base64"));
        return [200, { content: { sha: gh.tree()[m[1]] } }];
      }
      return sha ? [200, { sha, content: objects.get(sha) }] : [404, { message: "Not Found" }];
    }
    if (path === "/git/blobs") return [201, { sha: put("blob", body.content) }];
    if (path === "/git/trees") return [201, { sha: put("tree", { ...objects.get(body.base_tree), ...Object.fromEntries(body.tree.map((t) => [t.path, t.sha])) }) }];
    if (path === "/git/commits") return [201, { sha: put("commit", body) }];
    if (path.startsWith("/git/refs/heads/")) {
      if (gh.beforeRefUpdate) { const f = gh.beforeRefUpdate; gh.beforeRefUpdate = null; f(); }
      if (objects.get(body.sha).parents[0] !== gh.head) return [422, { message: "Update is not a fast forward" }];
      gh.head = body.sha;
      gh.commits += 1;
      return [200, {}];
    }
    return [404, { message: `not faked: ${method} ${path}` }];
  };
  return gh;
}

/* Sends the Worker's calls to GitHub and Resend to the pretend ones */
export function fakeServices(files) {
  const github = fakeGithub(files);
  const mails = [];
  const services = { github, mails, failMails: null }; // failMails(path) → true makes the mail service refuse
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const reply = (status, data) => new Response(JSON.stringify(data), { status });
    if (u.startsWith("https://api.github.com/repos/")) return reply(...github.answer(u.replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, ""), init.method || "GET", body));
    if (u.startsWith("https://api.resend.com/")) {
      if (services.failMails?.(u.slice("https://api.resend.com".length))) return reply(500, { message: "refused" });
      if (u.endsWith("/emails") && init.method === "POST") { mails.push(body); return reply(200, { id: "mail" }); }
      if (u.endsWith("/emails/batch")) { mails.push(...body); return reply(200, { data: body.map(() => ({ id: "mail" })) }); }
      return reply(200, { data: [] });
    }
    return realFetch(url, init);
  };
  const ASSETS = { fetch: async (req) => new Response(github.read(new URL(req.url).pathname.slice(1))) };
  const env = { ASSETS, STUDIO_KV: memoryKv(), RESEND_API_KEY: "x", TOKEN_SECRET: "local-only", GITHUB_TOKEN: "x", GITHUB_REPO: "x/x", OWNER_EMAIL: "owner@example.com", MAIL_FROM: "Bafwire Bordeaux <test@example.com>" };
  return Object.assign(services, { env });
}

export const siteFiles = () => Object.fromEntries(["articles", "analytics", "ads"].map((n) => [`data/${n}.json`, readFileSync(join(ROOT, `data/${n}.json`), "utf8")]));

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2" };

export function serve(port, services) {
  const { env, github, mails } = services;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const before = mails.length;
      const out = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) }), env);
      mails.slice(before).forEach((m) => console.log(`[mail to ${m.to}] ${m.subject}`));
      res.writeHead(out.status, Object.fromEntries(out.headers));
      return res.end(Buffer.from(await out.arrayBuffer()));
    }
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, "") || "index.html";
    if (path.endsWith("/")) path += "index.html";
    if (!extname(path)) path += ".html";
    const committed = github.read(path);
    const file = join(ROOT, path);
    if (!committed && !(existsSync(file) && statSync(file).isFile())) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    return res.end(committed || readFileSync(file));
  }).listen(port, "127.0.0.1");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const services = fakeServices(siteFiles());
  serve(8787, services);
  console.log("Owner Studio: http://localhost:8787/owner  (owner: owner@example.com, codes are printed here)");
}
