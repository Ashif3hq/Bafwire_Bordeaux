"use strict";

(() => {
  // Through a bafwire.com address the main site's Worker could not reach GitHub (error 525); on its
  // workers.dev address it could. If the Worker gets another name, change this address.
  const WORKERS_DEV = "https://bafwire-bordeaux.videohqyoutub.workers.dev";
  const API = (/(^|\.)bafwire\.com$/.test(location.hostname) ? WORKERS_DEV : "") + "/api";
  const TOKEN_KEY = "bordeaux_owner_token";
  const EMAIL_KEY = "bordeaux_owner_email";

  const CATEGORY_OPTIONS = [
    ["news", "News"],
    ["business", "Business"],
    ["jobs", "Jobs & Visas"],
    ["whatson", "What’s On"],
    ["sport", "Sport"],
    ["culture", "Culture"],
    ["tech", "Science & Tech"]
  ];
  // specLevel, label and explanation, as shown to readers
  const EVIDENCE_OPTIONS = [
    ["official", "Official source", "Announced by the ministry, company or organiser itself"],
    ["reported", "Reported", "An established news outlet or specialist firm"],
    ["firsthand", "Our reporting", "Interviews or documents we gathered ourselves"],
    ["developing", "Developing", "An early account that may still change"],
    ["partner", "Partner content", "Paid for or supplied by a partner"]
  ];
  const EVENT_LABELS = {
    articleOpen: "Article opened",
    categoryFilter: "Category filter",
    adClick: "Ad click",
    search: "Search",
    bookmark: "Bookmark"
  };
  const ADS_SECTION_LABELS = {
    headerSponsor: "Header sponsor bar",
    inFeed: "In-feed card",
    articleModal: "Article modal"
  };
  const ADS_FIELD_LABELS = {
    label: "Label",
    badge: "Badge",
    title: "Title",
    text: "Text",
    excerpt: "Excerpt",
    description: "Description",
    cta: "Button text",
    url: "Link URL"
  };
  const ADS_LONG_FIELDS = ["title", "text", "excerpt", "description"];
  const TABS = ["stories", "team", "newsletter", "settings"];
  const DEFAULT_EVENT_KEYS = ["articleOpen", "categoryFilter", "adClick", "search", "bookmark"];

  const state = {
    token: null,
    email: null,
    pendingEmail: null,
    files: null,
    analyticsDraft: null,
    adsDraft: null,
    me: null, // { email, role: "owner" | "editor" | "writer", name, mayPublish }
    drafts: [],
    modalResolve: null,
    resendTimer: null
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString("en-US");
  }

  function fmtDateTime(raw) {
    if (!raw) return "—";
    const s = String(raw).trim();
    let d = new Date(s);
    if (isNaN(d.getTime())) {
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(.*)$/);
      if (m) {
        const ms = (m[7] || "0").slice(0, 3).padEnd(3, "0");
        let tz = (m[8] || "").trim();
        if (!tz || tz === "+00" || tz === "-00" || tz === "+00:00" || tz === "-00:00" || tz === "+0000" || tz === "-0000") {
          tz = "Z";
        } else {
          tz = tz.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
        }
        d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${ms}${tz}`);
      }
    }
    if (isNaN(d.getTime())) return s;
    try {
      return new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
        hour: "numeric",
        minute: "2-digit"
      }).format(d);
    } catch (_) {
      return d.toLocaleString();
    }
  }

  function humanizeEvent(key) {
    if (EVENT_LABELS[key]) return EVENT_LABELS[key];
    return String(key)
      .replace(/([A-Z])/g, " $1")
      .replace(/^./, (c) => c.toUpperCase())
      .trim();
  }

  function slugify(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80)
      .replace(/-+$/g, "");
  }

  /* ------------------------------ Toasts -------------------------------- */

  function toast(message, type) {
    const wrap = $("toasts");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "toast" + (type === "error" ? " toast-error" : type === "info" ? " toast-info" : "");
    el.setAttribute("role", type === "error" ? "alert" : "status");
    el.textContent = message;
    wrap.appendChild(el);
    const ttl = type === "error" ? 6500 : 4500;
    setTimeout(() => {
      el.classList.add("is-leaving");
      setTimeout(() => el.remove(), 260);
    }, ttl);
  }

  async function withLoading(btn, label, fn) {
    const original = btn.innerHTML;
    const wasDisabled = btn.disabled;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>${escapeHtml(label)}`;
    try {
      return await fn();
    } finally {
      btn.innerHTML = original;
      btn.disabled = wasDisabled;
    }
  }

  /* -------------------------------- API ---------------------------------- */

  class ApiError extends Error {
    constructor(message, status, code, data) {
      super(message);
      this.status = status;
      this.code = code;
      this.data = data;
    }
  }

  function clearSession() {
    state.token = null;
    state.email = null;
    state.pendingEmail = null;
    state.files = null;
    state.analyticsDraft = null;
    state.adsDraft = null;
    state.me = null;
    state.drafts = [];
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(EMAIL_KEY);
    } catch (_) {}
    window.Studio.closeEditor();
    hideModal();
  }

  async function api(path, opts) {
    const options = opts || {};
    const method = options.method || "GET";
    const auth = options.auth !== false;
    const headers = {};
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.file) headers["content-type"] = options.file.type;
    if (auth && state.token) headers.authorization = `Bearer ${state.token}`;

    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers,
        body: options.file || (options.body !== undefined ? JSON.stringify(options.body) : undefined)
      });
    } catch (_) {
      throw new ApiError("Network error — check your connection and try again.", 0, "network", null);
    }

    if (options.blob && res.ok) return res.blob();
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = {};
      }
    }

    if (!res.ok || data.ok === false) {
      const status = res.ok ? (data.status || 500) : res.status;
      let msg = data.message;
      if (!msg && typeof data.error === "string") {
        msg = data.error.replace(/[_-]+/g, " ");
        msg = msg.charAt(0).toUpperCase() + msg.slice(1) + (msg.endsWith(".") ? "" : ".");
      }
      if (status === 404 && !data.error) {
        // An HTML 404 from the static site (not the Worker): the API route is not attached to this domain.
        msg = "The sign-in service is not connected to this domain yet (404). Deploy the Worker, then try again.";
      }
      if (!msg) msg = `Request failed (${status}).`;
      const err = new ApiError(msg, status, data.error || null, data);
      if (status === 401 && auth && !path.startsWith("/owner/auth/")) {
        handleSessionExpired();
        err.unauthorized = true;
      }
      throw err;
    }

    return data;
  }

  function handleSessionExpired() {
    const hadToken = Boolean(state.token);
    if (!hadToken) return;
    clearSession();
    showLogin("Your session expired. Please sign in again.");
  }

  /* ------------------------------- Login --------------------------------- */

  function setLoginStep(step) {
    const code = step === "code";
    $("loginStepEmail").classList.toggle("hidden", code);
    $("loginStepCode").classList.toggle("hidden", !code);
    showLoginError("");
    if (code) {
      $("otpCode").value = "";
      $("otpCode").focus();
    } else {
      const email = state.pendingEmail || state.email || "";
      if (email) $("loginEmail").value = email;
      $("loginEmail").focus();
    }
  }

  function showLoginError(message) {
    const el = $("loginError");
    if (message) {
      el.textContent = message;
      el.classList.remove("hidden");
    } else {
      el.textContent = "";
      el.classList.add("hidden");
    }
  }

  function showLogin(message) {
    window.Studio.closeEditor();
    hideModal();
    $("boot").classList.add("hidden");
    $("studioView").classList.add("hidden");
    $("loginView").classList.remove("hidden");
    let remembered = "";
    try {
      remembered = localStorage.getItem(EMAIL_KEY) || "";
    } catch (_) {}
    if (remembered) $("loginEmail").value = remembered;
    setLoginStep("email");
    showLoginError(message || "");
  }

  function stopResendCooldown() {
    if (state.resendTimer) {
      clearInterval(state.resendTimer);
      state.resendTimer = null;
    }
    const btn = $("resendOtpBtn");
    btn.disabled = false;
    btn.textContent = "Resend code";
  }

  function startResendCooldown(seconds) {
    stopResendCooldown();
    const btn = $("resendOtpBtn");
    let left = seconds;
    btn.disabled = true;
    btn.textContent = `Resend code (${left}s)`;
    state.resendTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        stopResendCooldown();
      } else {
        btn.textContent = `Resend code (${left}s)`;
      }
    }, 1000);
  }

  async function requestOtp(email) {
    $("otpEmailEcho").textContent = email;
    await withLoading($("otpRequestBtn"), "Sending code…", async () => {
      await api("/owner/auth/request", {
        method: "POST",
        body: { email },
        auth: false
      });
    });
    state.pendingEmail = email;
    try {
      localStorage.setItem(EMAIL_KEY, email);
    } catch (_) {}
    showLoginError("");
    setLoginStep("code");
    startResendCooldown(30);
    toast(`Sign-in code sent to ${email}.`, "success");
  }

  async function onOtpRequestSubmit(event) {
    event.preventDefault();
    const email = $("loginEmail").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showLoginError("Enter a valid email address.");
      $("loginEmail").focus();
      return;
    }
    showLoginError("");
    try {
      await requestOtp(email);
    } catch (err) {
      showLoginError(err.message);
    }
  }

  async function onOtpVerifySubmit(event) {
    event.preventDefault();
    const code = $("otpCode").value.replace(/\D/g, "");
    if (code.length !== 6) {
      showLoginError("Enter the 6-digit code from the email.");
      $("otpCode").focus();
      return;
    }
    const email = state.pendingEmail || $("loginEmail").value.trim().toLowerCase();
    showLoginError("");
    let result;
    try {
      result = await withLoading($("otpVerifyBtn"), "Verifying…", () =>
        api("/owner/auth/verify", {
          method: "POST",
          body: { email, code },
          auth: false
        })
      );
    } catch (err) {
      showLoginError(err.message);
      $("otpCode").focus();
      $("otpCode").select();
      return;
    }
    stopResendCooldown();
    state.pendingEmail = null;
    state.token = result.token;
    state.email = result.email;
    try {
      localStorage.setItem(TOKEN_KEY, state.token);
      localStorage.setItem(EMAIL_KEY, state.email);
    } catch (_) {}
    $("otpCode").value = "";
    if (await openSession()) toast("You are signed in.", "success");
  }

  async function onResendOtp() {
    const btn = $("resendOtpBtn");
    if (btn.disabled) return;
    const email = state.pendingEmail || $("loginEmail").value.trim().toLowerCase();
    showLoginError("");
    try {
      await withLoading(btn, "Sending…", () =>
        api("/owner/auth/request", { method: "POST", body: { email }, auth: false })
      );
      toast(`New sign-in code sent to ${email}.`, "success");
      startResendCooldown(30);
    } catch (err) {
      showLoginError(err.message);
      stopResendCooldown();
    }
  }

  function onChangeEmail() {
    stopResendCooldown();
    state.pendingEmail = null;
    setLoginStep("email");
  }

  /* ------------------------------- Shell --------------------------------- */

  function enterStudio() {
    $("boot").classList.add("hidden");
    $("loginView").classList.add("hidden");
    $("studioView").classList.remove("hidden");
    $("whoEmail").textContent = state.email || "";
    const owner = state.me.role === "owner";
    document.querySelectorAll("[data-owner-only]").forEach((el) => el.classList.toggle("hidden", !owner));
    const { role, mayPublish } = state.me;
    $("storiesIntro").textContent = mayPublish
      ? "Write, edit and approve stories. A published story is on the site in about 2–3 minutes."
      : role === "editor"
        ? "Improve the stories journalists send in, return them with a note, and write your own. The owner publishes."
        : "Write your story, add photos, then send it for approval. You get an email when it is published.";
    const initialTab = (location.hash || "").replace(/^#/, "");
    switchTab(owner && TABS.includes(initialTab) ? initialTab : "stories");
    if (owner) { loadTeam(); loadNewsletter(); }
    loadFiles();
    loadDrafts();
    window.Studio.offerRestore();
  }

  /* Asks the server who is signed in, then opens the studio */
  async function openSession() {
    try {
      const session = await api("/owner/session");
      state.email = session.email;
      state.me = { email: session.email, role: session.role, name: session.name || "", mayPublish: Boolean(session.mayPublish) };
      enterStudio();
      return true;
    } catch (err) {
      if (err.unauthorized) return false;
      clearSession();
      showLogin("We couldn’t verify your saved session. Please sign in again.");
      return false;
    }
  }

  function logout() {
    stopResendCooldown();
    clearSession();
    showLogin("");
  }

  function switchTab(name) {
    const tabs = document.querySelectorAll(".tab[data-tab]");
    tabs.forEach((t) => t.classList.toggle("is-active", t.dataset.tab === name));
    TABS.forEach((n) => {
      const panel = $(`tab-${n}`);
      if (panel) panel.classList.toggle("hidden", n !== name);
    });
    try {
      const url = name === "stories" ? location.pathname + location.search : `#${name}`;
      history.replaceState(null, "", url);
    } catch (_) {}
  }

  /* ------------------------------- Stories ------------------------------- */

  function stories() {
    return state.files && state.files.articles && Array.isArray(state.files.articles.data)
      ? state.files.articles.data
      : [];
  }

  function renderStories() {
    const list = $("storiesList");
    const all = stories();
    if (!state.files) {
      if (!list.querySelector(".empty")) {
        list.innerHTML = '<div class="empty">Loading stories…</div>';
      }
      return;
    }
    const q = $("storySearch").value.trim().toLowerCase();
    const cat = $("storyCategoryFilter").value;
    const filtered = all.filter((s) => {
      if (cat && s.category !== cat) return false;
      if (!q) return true;
      return [s.title, s.excerpt, s.source, s.author, s.id, s.category, s.specLevel]
        .some((v) => typeof v === "string" && v.toLowerCase().includes(q));
    });
    $("storyCount").textContent = `${filtered.length} of ${all.length} stor${all.length === 1 ? "y" : "ies"}`;

    if (!filtered.length) {
      list.innerHTML = all.length
        ? '<div class="empty">No stories match your search or filter.</div>'
        : '<div class="empty">No stories yet. Click “Write a story” to write the first one.</div>';
      return;
    }

    const owner = state.me.role === "owner";
    list.innerHTML = filtered
      .map((s) => {
        const catLabel = (CATEGORY_OPTIONS.find(([v]) => v === s.category) || [s.category, s.category])[1];
        const meta = [s.date, s.author, s.readTime, s.source].filter((v) => typeof v === "string" && v.trim());
        return `<article class="story-row">
          ${thumbHtml(s)}
          <div>
            <div class="story-pills">
              <span class="cat-pill" data-cat="${escapeHtml(s.category || "")}">${escapeHtml(catLabel)}</span>
              ${s.featured ? '<span class="featured-pill">Front-page lead</span>' : ""}
            </div>
            <h3 class="story-title">${escapeHtml(s.title || "(untitled)")}</h3>
            <div class="story-meta">${escapeHtml(meta.join(" · "))}</div>
          </div>
          <div class="story-actions">
            <a class="btn btn-ghost btn-sm" href="/news/${escapeHtml(s.id)}" target="_blank" rel="noopener">View</a>
            <button class="btn btn-sm" type="button" data-action="edit" data-id="${escapeHtml(s.id)}">${state.me.mayPublish ? "Edit" : "Suggest an edit"}</button>
            ${owner ? `<button class="btn btn-danger-ghost btn-sm" type="button" data-action="delete" data-id="${escapeHtml(s.id)}">Delete</button>` : ""}
          </div>
        </article>`;
      })
      .join("");
    window.Studio.showPhotos(list);
  }

  function thumbHtml(story) {
    return `<div class="story-thumb">${story.image ? `<img data-photo="${escapeHtml(story.image)}" alt="" loading="lazy" />` : ""}</div>`;
  }

  /* ------------------------ Drafts and approval -------------------------- */

  const STATUS_LABELS = { draft: "Draft", review: "Waiting for approval", changes: "Changes requested" };

  async function loadDrafts() {
    try {
      state.drafts = (await api("/owner/drafts")).drafts;
    } catch (err) {
      if (!err.unauthorized) toast(err.message, "error");
    }
    renderDrafts();
  }

  /* The server's list can lag a little behind a save, so the saved draft is put in by hand */
  function rememberDraft(d) {
    state.drafts = state.drafts.filter((x) => x.id !== d.id);
    state.drafts.unshift({ id: d.id, title: d.story.title || "", status: d.status, email: d.email, name: d.name, at: d.at, originalId: d.originalId, note: d.note });
    renderDrafts();
  }

  function forgetDraft(id) {
    state.drafts = state.drafts.filter((x) => x.id !== id);
    renderDrafts();
  }

  function renderDrafts() {
    const panel = $("draftsPanel");
    panel.classList.toggle("hidden", !state.drafts.length);
    if (!state.drafts.length || !state.me) return;
    const reviewer = state.me.role !== "writer";
    const row = (d) => {
      const mine = d.email === state.me.email;
      const action = reviewer && !(mine && !state.me.mayPublish) && d.status === "review" ? "Review" : "Continue";
      const meta = [mine ? "" : `By ${d.name || d.email}`, d.originalId ? "Edit of a published story" : "", `Saved ${fmtDateTime(new Date(d.at).toISOString())}`].filter(Boolean).join(" · ");
      return `<article class="draft-row">
        <div>
          <span class="draft-status" data-status="${escapeHtml(d.status)}">${STATUS_LABELS[d.status] || ""}</span>
          <h3 class="story-title">${escapeHtml(d.title || "Untitled story")}</h3>
          <div class="story-meta">${escapeHtml(meta)}</div>
        </div>
        <div class="story-actions">
          <button class="btn btn-sm ${action === "Review" ? "btn-primary" : ""}" type="button" data-draft="${escapeHtml(d.id)}">${action}</button>
          <button class="btn btn-danger-ghost btn-sm" type="button" data-draft-delete="${escapeHtml(d.id)}">Delete</button>
        </div>
      </article>`;
    };
    const waiting = reviewer ? state.drafts.filter((d) => d.status === "review") : [];
    const rest = state.drafts.filter((d) => !waiting.includes(d));
    panel.innerHTML =
      (waiting.length ? `<h2 class="list-heading">${state.me.mayPublish ? "Waiting for your approval" : "Waiting for approval"}</h2>${waiting.map(row).join("")}` : "") +
      (rest.length ? `<h2 class="list-heading">${reviewer ? "Drafts" : "Your stories in progress"}</h2>${rest.map(row).join("")}` : "");
  }

  async function onDraftClick(event) {
    const open = event.target.closest("[data-draft]");
    const del = event.target.closest("[data-draft-delete]");
    if (open) {
      try {
        const { draft } = await withLoading(open, "Opening…", () => api(`/owner/drafts/${open.dataset.draft}`));
        window.Studio.openEditor({ draft });
      } catch (err) {
        if (err.unauthorized) return;
        if (err.status === 404) forgetDraft(open.dataset.draft);
        toast(err.message, "error");
      }
    } else if (del) {
      const d = state.drafts.find((x) => x.id === del.dataset.draftDelete);
      const ok = await confirmDialog({ title: "Delete this draft?", body: `“${d.title || "Untitled story"}” will be gone for good.`, confirmLabel: "Delete draft", danger: true });
      if (!ok) return;
      try {
        await api("/owner/drafts/delete", { method: "POST", body: { id: d.id } });
        forgetDraft(d.id);
      } catch (err) {
        if (!err.unauthorized) toast(err.message, "error");
      }
    }
  }

  /* -------------------------------- Team --------------------------------- */

  /* ----------------------------- Newsletter ------------------------------ */

  let newsletter = null;

  async function loadNewsletter() {
    try {
      newsletter = await api("/owner/newsletter");
    } catch (err) {
      if (!err.unauthorized) $("nlStories").innerHTML = `<div class="empty">${escapeHtml(err.message)}</div>`;
      return;
    }
    const { subscribers, stories, last, auto } = newsletter;
    const unfinished = Boolean(last && !last.done);
    $("nlCount").textContent = subscribers;
    $("nlLast").textContent = last ? new Date(last.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "None yet";
    $("nlLastSub").textContent = last ? `${last.sent} emails, ${last.stories} stories${unfinished ? ". Not finished" : ""}` : "";
    $("nlStories").innerHTML = stories.length
      ? `<ul>${stories.map((s) => `<li>${escapeHtml(s.title)}</li>`).join("")}</ul>`
      : '<div class="empty">No new stories since the last newsletter.</div>';
    $("nlSend").textContent = unfinished ? "Continue the last newsletter" : "Send to subscribers";
    $("nlSend").disabled = !subscribers || !(stories.length || unfinished);
    $("nlTest").disabled = !stories.length;
    $("nlAuto").checked = auto;
    $("nlAuto").disabled = false;
  }

  async function onNewsletterSend() {
    const n = newsletter.subscribers;
    const ok = await confirmDialog({ title: "Send the newsletter?", body: `It goes to ${n} subscriber${n === 1 ? "" : "s"} now and cannot be taken back.`, confirmLabel: "Send", danger: true });
    if (!ok) return;
    try {
      const res = await withLoading($("nlSend"), "Sending…", () => api("/owner/newsletter/send", { method: "POST" }));
      toast(res.left ? `Sent to ${res.sent}. ${res.left} still to go: press Continue.` : `Sent to ${res.sent} subscriber${res.sent === 1 ? "" : "s"}.`, "success");
    } catch (err) {
      if (err.unauthorized) return;
      toast(err.message, "error");
    }
    await loadNewsletter();
  }

  async function onNewsletterTest() {
    try {
      const res = await withLoading($("nlTest"), "Sending…", () => api("/owner/newsletter/test", { method: "POST" }));
      toast(`Test sent to ${res.to}.`, "success");
    } catch (err) {
      if (!err.unauthorized) toast(err.message, "error");
    }
  }

  async function onNewsletterAuto() {
    const box = $("nlAuto");
    const enabled = box.checked;
    box.disabled = true;
    try {
      await api("/owner/newsletter/auto", { method: "POST", body: { enabled } });
      toast(enabled ? "The newsletter goes out every morning with new stories." : "Automatic sending is off.", "success");
    } catch (err) {
      if (err.unauthorized) return;
      box.checked = !enabled;
      toast(err.message, "error");
    }
    box.disabled = false;
  }

  async function loadTeam() {
    try {
      renderTeam(await api("/owner/team"));
    } catch (err) {
      if (!err.unauthorized) $("teamList").innerHTML = `<div class="empty">${escapeHtml(err.message)}</div>`;
    }
  }

  const roleLabel = (m) => (m.role === "editor" ? `Editor, ${$("editorsPublish").checked ? "can publish" : "needs approval"}` : "Journalist, needs approval");

  function renderTeam(data) {
    $("editorsPublish").checked = data.editorsPublish;
    $("editorsPublish").disabled = false;
    const rows = data.members.map((m) => `<tr>
      <td class="cell-strong">${escapeHtml(m.name)}</td>
      <td>${escapeHtml(m.email)}</td>
      <td>${roleLabel(m)}</td>
      <td class="cell-nowrap"><button class="btn btn-danger-ghost btn-sm" type="button" data-remove="${escapeHtml(m.email)}" data-name="${escapeHtml(m.name)}">Remove</button></td>
    </tr>`).join("");
    $("teamList").innerHTML = `<table class="data">
      <thead><tr><th>Name</th><th>Email</th><th>Access</th><th></th></tr></thead>
      <tbody><tr><td class="cell-strong">You</td><td>${escapeHtml(state.me.email)}</td><td>Owner, everything</td><td></td></tr>${rows}</tbody>
    </table>`;
  }

  async function onInvite(event) {
    event.preventDefault();
    const name = $("inviteName").value.trim();
    const email = $("inviteEmail").value.trim();
    const role = $("inviteRole").value;
    try {
      const res = await withLoading($("inviteBtn"), "Sending…", () => api("/owner/team", { method: "POST", body: { name, email, role } }));
      renderTeam(res);
      $("inviteForm").reset();
      toast(res.notified ? `Invitation sent to ${email}.` : `${name} has access, but the email could not be sent. Tell them to sign in at bordeaux.bafwire.com/owner.`, res.notified ? "success" : "error");
    } catch (err) {
      if (!err.unauthorized) toast(err.message, "error");
    }
  }

  async function onEditorsPublish() {
    const box = $("editorsPublish");
    const enabled = box.checked;
    box.disabled = true;
    try {
      await api("/owner/team/publishing", { method: "POST", body: { enabled } });
      await loadTeam();
      toast(enabled ? "Editors can now publish without your approval." : "Editors now need your approval.", "success");
    } catch (err) {
      if (err.unauthorized) return;
      box.checked = !enabled;
      toast(err.message, "error");
    } finally {
      box.disabled = false;
    }
  }

  async function onRemovePerson(event) {
    const btn = event.target.closest("[data-remove]");
    if (!btn) return;
    const ok = await confirmDialog({ title: `Remove ${btn.dataset.name}?`, body: "They are signed out within about a minute and cannot sign in again. Their published stories and their drafts stay.", confirmLabel: "Remove", danger: true });
    if (!ok) return;
    try {
      renderTeam(await api("/owner/team/remove", { method: "POST", body: { email: btn.dataset.remove } }));
      toast(`${btn.dataset.name} no longer has access.`, "success");
    } catch (err) {
      if (!err.unauthorized) toast(err.message, "error");
    }
  }

  function findStory(id) {
    return stories().findIndex((s) => s && s.id === id);
  }

  function setStories(list) {
    state.files.articles.data = list;
    renderStories();
  }

  async function deleteStory(id) {
    const story = stories()[findStory(id)];
    if (!story) return;
    const ok = await confirmDialog({
      title: "Delete this story?",
      body: `“${story.title}” will be removed from the site and its link will stop working.`,
      confirmLabel: "Delete story",
      danger: true
    });
    if (!ok) return;
    try {
      setStories((await api("/owner/stories/delete", { method: "POST", body: { id } })).stories);
    } catch (err) {
      if (!err.unauthorized) toast(err.message || "Could not delete the story.", "error");
      return;
    }
    toast(`Deleted “${story.title}”. The site updates in about 2–3 minutes.`, "success");
  }

  /* ------------------------------- Files --------------------------------- */

  async function loadFiles(notify, tries = 3) {
    try {
      const res = await api("/owner/files");
      state.files = res.files;
      renderStories();
      if (state.me && state.me.role === "owner") {
        loadAnalyticsForm();
        loadAdsForm();
      }
      if (notify) toast("Site files reloaded from GitHub.", "success");
    } catch (err) {
      if (err.unauthorized) return;
      // The connection to GitHub can fail for a moment
      if (err.code === "github_error" && tries > 1) return new Promise((done) => setTimeout(done, 2000)).then(() => loadFiles(notify, tries - 1));
      const msg = err.message || "Could not load site files from GitHub.";
      if (!state.files) {
        $("storiesList").innerHTML = `<div class="empty">${escapeHtml(msg)}</div>`;
        $("storyCount").textContent = "";
        $("adsForms").innerHTML = `<div class="empty">${escapeHtml(msg)}</div>`;
        $("saveAnalyticsBtn").disabled = true;
        $("saveAdsBtn").disabled = true;
        $("analyticsDirtyHint").textContent = "Settings unavailable until site files load.";
        $("adsDirtyHint").textContent = "";
      }
      toast(msg, "error");
    }
  }

  async function onReloadFiles() {
    const dirty = isAnalyticsDirty() || isAdsDirty();
    if (dirty && state.files) {
      const ok = await confirmDialog({
        title: "Reload from GitHub?",
        body: "Reloading fetches the latest stories and settings. Your unsaved analytics or ad changes will be lost.",
        confirmLabel: "Discard and reload",
        danger: true
      });
      if (!ok) return;
    }
    await Promise.all([loadFiles(true), loadDrafts()]);
  }

  /* ----------------------------- Analytics ------------------------------- */

  function analyticsSaved() {
    return state.files && state.files.analytics ? state.files.analytics.data : null;
  }

  function isAnalyticsDirty() {
    const saved = analyticsSaved();
    return Boolean(saved && state.analyticsDraft) && JSON.stringify(state.analyticsDraft) !== JSON.stringify(saved);
  }

  function updateAnalyticsDirty() {
    const has = Boolean(analyticsSaved() && state.analyticsDraft);
    const dirty = isAnalyticsDirty();
    $("analyticsDirtyHint").textContent = !has ? "" : dirty ? "You have unsaved changes." : "All changes saved.";
    $("saveAnalyticsBtn").disabled = !has || !dirty;
    $("analyticsEnabled").disabled = !has;
    $("analyticsProvider").disabled = !has;
  }

  function updateProviderFields() {
    const provider = $("analyticsProvider").value;
    $("gtmField").classList.toggle("hidden", provider === "plausible");
    $("ga4Field").classList.toggle("hidden", provider === "plausible");
    $("plausibleField").classList.toggle("hidden", provider !== "plausible");
  }

  function loadAnalyticsForm() {
    const saved = analyticsSaved();
    if (!saved) return;
    state.analyticsDraft = clone(saved);
    const d = state.analyticsDraft;
    if (d.provider !== "plausible") d.provider = d.provider || "ga4";
    if (!isPlainObject(d.trackEvents)) d.trackEvents = {};

    $("analyticsEnabled").checked = Boolean(d.enabled);
    $("analyticsEnabledLabel").textContent = d.enabled ? "Enabled" : "Paused";
    $("analyticsProvider").value = d.provider;
    $("gtmId").value = d.gtmContainerId || "";
    $("ga4Id").value = d.ga4MeasurementId || "";
    $("plausibleDomain").value = d.plausibleDomain || "";
    updateProviderFields();

    const keys = Object.keys(d.trackEvents);
    DEFAULT_EVENT_KEYS.forEach((k) => {
      if (!keys.includes(k)) keys.push(k);
    });
    $("trackEventsGrid").innerHTML = keys
      .map((k) => `<label class="event-item">
        <input type="checkbox" data-event="${escapeHtml(k)}" ${d.trackEvents[k] ? "checked" : ""} />
        <span>${escapeHtml(humanizeEvent(k))}</span>
      </label>`)
      .join("");

    updateAnalyticsDirty();
  }

  function onAnalyticsInput() {
    const d = state.analyticsDraft;
    if (!d) return;
    d.enabled = $("analyticsEnabled").checked;
    $("analyticsEnabledLabel").textContent = d.enabled ? "Enabled" : "Paused";
    d.provider = $("analyticsProvider").value;
    d.gtmContainerId = $("gtmId").value.trim();
    d.ga4MeasurementId = $("ga4Id").value.trim();
    d.plausibleDomain = $("plausibleDomain").value.trim();
    updateProviderFields();
    updateAnalyticsDirty();
  }

  function onTrackEventChange(event) {
    const input = event.target.closest("input[data-event]");
    if (!input || !state.analyticsDraft) return;
    if (!isPlainObject(state.analyticsDraft.trackEvents)) state.analyticsDraft.trackEvents = {};
    state.analyticsDraft.trackEvents[input.dataset.event] = input.checked;
    updateAnalyticsDirty();
  }

  async function onSaveAnalytics() {
    const d = state.analyticsDraft;
    const saved = state.files && state.files.analytics;
    if (!d || !saved) return;
    if (d.gtmContainerId && !/^GTM-[A-Z0-9]{4,12}$/.test(d.gtmContainerId)) {
      toast("Tag Manager ID should look like GTM-XXXXXXX.", "error");
      $("gtmId").focus();
      return;
    }
    if (d.ga4MeasurementId && !/^G-[A-Za-z0-9]{4,30}$/.test(d.ga4MeasurementId)) {
      toast("GA4 measurement ID should look like G-XXXXXXXXXX.", "error");
      $("ga4Id").focus();
      return;
    }
    if (d.plausibleDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d.plausibleDomain)) {
      toast("Plausible domain should look like example.com.", "error");
      $("plausibleDomain").focus();
      return;
    }
    const payload = clone(d);
    if (!isPlainObject(payload.trackEvents)) payload.trackEvents = {};
    try {
      const res = await withLoading($("saveAnalyticsBtn"), "Saving…", () =>
        api("/owner/files/analytics", {
          method: "PUT",
          body: {
            data: payload,
            sha: saved.sha,
            message: "chore(admin): update analytics settings"
          }
        })
      );
      state.files.analytics = {
        path: saved.path,
        sha: res.sha || saved.sha,
        data: payload
      };
      state.analyticsDraft = clone(payload);
      toast("Analytics settings saved. Live in about 2–3 minutes.", "success");
    } catch (err) {
      if (err.unauthorized) return;
      toast(err.message, "error");
    } finally {
      updateAnalyticsDirty();
    }
  }

  /* -------------------------------- Ads ---------------------------------- */

  function adsSaved() {
    return state.files && state.files.ads ? state.files.ads.data : null;
  }

  function isAdsDirty() {
    const saved = adsSaved();
    return Boolean(saved && state.adsDraft) && JSON.stringify(state.adsDraft) !== JSON.stringify(saved);
  }

  function updateAdsDirty() {
    const has = Boolean(adsSaved() && state.adsDraft);
    const dirty = isAdsDirty();
    $("adsDirtyHint").textContent = !has ? "" : dirty ? "You have unsaved changes." : "All changes saved.";
    $("saveAdsBtn").disabled = !has || !dirty;
    $("adsEnabled").disabled = !has;
  }

  function adSections(draft) {
    const preferred = ["headerSponsor", "inFeed", "articleModal"];
    const keys = Object.keys(draft).filter((k) => k !== "enabled" && isPlainObject(draft[k]));
    preferred.forEach((k) => {
      if (keys.includes(k)) keys.splice(keys.indexOf(k), 1);
      if (isPlainObject(draft[k])) keys.unshift(k);
    });
    const ordered = [];
    preferred.forEach((k) => {
      if (keys.includes(k)) ordered.push(k);
    });
    keys.forEach((k) => {
      if (!ordered.includes(k)) ordered.push(k);
    });
    return ordered;
  }

  function loadAdsForm() {
    const saved = adsSaved();
    if (!saved) return;
    state.adsDraft = clone(saved);
    const d = state.adsDraft;
    $("adsEnabled").checked = Boolean(d.enabled);
    $("adsEnabledLabel").textContent = d.enabled ? "Enabled" : "Paused";

    const sections = adSections(d);
    if (!sections.length) {
      $("adsForms").innerHTML = '<div class="empty">No ad sections found in data/ads.json.</div>';
      updateAdsDirty();
      return;
    }

    $("adsForms").innerHTML = sections
      .map((section) => {
        const fields = Object.keys(d[section]).filter((k) => typeof d[section][k] === "string");
        const inputs = fields
          .map((key) => {
            const value = d[section][key];
            const label = ADS_FIELD_LABELS[key] || humanizeEvent(key);
            const long = ADS_LONG_FIELDS.includes(key);
            const control = long
              ? `<textarea class="input" rows="2" data-ad-section="${escapeHtml(section)}" data-ad-key="${escapeHtml(key)}" aria-label="${escapeHtml(label)}">${escapeHtml(value)}</textarea>`
              : `<input class="input" type="text" data-ad-section="${escapeHtml(section)}" data-ad-key="${escapeHtml(key)}" value="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" ${key === "url" ? 'spellcheck="false" autocomplete="off"' : ""} />`;
            return `<div class="field ${long ? "span-2" : ""}">
              <label class="label">${escapeHtml(label)}</label>
              ${control}
            </div>`;
          })
          .join("");
        return `<div class="subcard">
          <h3>${escapeHtml(ADS_SECTION_LABELS[section] || humanizeEvent(section))}</h3>
          <div class="form-grid">${inputs}</div>
        </div>`;
      })
      .join("");

    updateAdsDirty();
  }

  function onAdsInput(event) {
    const target = event.target;
    if (target === $("adsEnabled")) {
      if (!state.adsDraft) return;
      state.adsDraft.enabled = target.checked;
      $("adsEnabledLabel").textContent = target.checked ? "Enabled" : "Paused";
      updateAdsDirty();
      return;
    }
    const section = target.dataset ? target.dataset.adSection : null;
    const key = target.dataset ? target.dataset.adKey : null;
    if (!section || !key || !state.adsDraft || !isPlainObject(state.adsDraft[section])) return;
    state.adsDraft[section][key] = target.value;
    updateAdsDirty();
  }

  async function onSaveAds() {
    const d = state.adsDraft;
    const saved = state.files && state.files.ads;
    if (!d || !saved) return;
    const payload = clone(d);
    try {
      const res = await withLoading($("saveAdsBtn"), "Saving…", () =>
        api("/owner/files/ads", {
          method: "PUT",
          body: {
            data: payload,
            sha: saved.sha,
            message: "chore(admin): update ads"
          }
        })
      );
      state.files.ads = {
        path: saved.path,
        sha: res.sha || saved.sha,
        data: payload
      };
      state.adsDraft = clone(payload);
      toast("Ad settings saved. Live in about 2–3 minutes.", "success");
    } catch (err) {
      if (err.unauthorized) return;
      toast(err.message, "error");
    } finally {
      updateAdsDirty();
    }
  }

  /* ------------------------------- Modal --------------------------------- */

  function hideModal() {
    const overlay = $("modalOverlay");
    if (!overlay) return;
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
    const resolve = state.modalResolve;
    state.modalResolve = null;
    if (resolve) resolve(false);
    document.body.style.overflow = "";
  }

  function closeModalWith(value) {
    const overlay = $("modalOverlay");
    const resolve = state.modalResolve;
    state.modalResolve = null;
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    if (resolve) resolve(value);
  }

  /* Resolves to true or false; with opts.input, read the typed text from #modalInput */
  function confirmDialog(opts) {
    const options = opts || {};
    return new Promise((resolve) => {
      $("modalTitle").textContent = options.title || "Are you sure?";
      $("modalBody").textContent = options.body || "";
      const input = $("modalInput");
      input.classList.toggle("hidden", !options.input);
      input.value = "";
      input.placeholder = options.input || "";
      $("modalConfirmBtn").textContent = options.confirmLabel || "Confirm";
      $("modalConfirmBtn").className = "btn " + (options.danger ? "btn-danger" : "btn-primary");
      $("modalCancelBtn").textContent = options.cancelLabel || "Cancel";
      const overlay = $("modalOverlay");
      overlay.classList.remove("hidden");
      overlay.setAttribute("aria-hidden", "false");
      document.body.style.overflow = "hidden";
      state.modalResolve = resolve;
      (options.input ? input : $("modalCancelBtn")).focus();
    });
  }

  /* ------------------------------- Events -------------------------------- */

  function bindEvents() {
    $("otpRequestForm").addEventListener("submit", onOtpRequestSubmit);
    $("otpVerifyForm").addEventListener("submit", onOtpVerifySubmit);
    $("resendOtpBtn").addEventListener("click", onResendOtp);
    $("changeEmailBtn").addEventListener("click", onChangeEmail);
    $("otpCode").addEventListener("input", () => {
      const input = $("otpCode");
      input.value = input.value.replace(/\D/g, "").slice(0, 6);
    });

    document.querySelectorAll(".tab[data-tab]").forEach((tab) => {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab));
    });
    $("logoutBtn").addEventListener("click", logout);

    $("storySearch").addEventListener("input", renderStories);
    $("storyCategoryFilter").addEventListener("change", renderStories);
    $("newStoryBtn").addEventListener("click", () => window.Studio.openEditor({}));
    $("reloadFilesBtn").addEventListener("click", onReloadFiles);

    $("storiesList").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      if (btn.dataset.action === "edit") {
        const story = stories()[findStory(id)];
        if (story) window.Studio.openEditor({ story });
      } else if (btn.dataset.action === "delete") {
        deleteStory(id);
      }
    });

    $("draftsPanel").addEventListener("click", onDraftClick);
    $("inviteForm").addEventListener("submit", onInvite);
    $("teamList").addEventListener("click", onRemovePerson);
    $("editorsPublish").addEventListener("change", onEditorsPublish);
    $("nlSend").addEventListener("click", onNewsletterSend);
    $("nlTest").addEventListener("click", onNewsletterTest);
    $("nlAuto").addEventListener("change", onNewsletterAuto);

    $("analyticsEnabled").addEventListener("change", onAnalyticsInput);
    $("analyticsProvider").addEventListener("change", onAnalyticsInput);
    $("gtmId").addEventListener("input", onAnalyticsInput);
    $("ga4Id").addEventListener("input", onAnalyticsInput);
    $("plausibleDomain").addEventListener("input", onAnalyticsInput);
    $("trackEventsGrid").addEventListener("change", onTrackEventChange);
    $("saveAnalyticsBtn").addEventListener("click", onSaveAnalytics);

    $("adsEnabled").addEventListener("change", onAdsInput);
    $("adsForms").addEventListener("input", onAdsInput);
    $("saveAdsBtn").addEventListener("click", onSaveAds);

    $("modalCancelBtn").addEventListener("click", () => closeModalWith(false));
    $("modalConfirmBtn").addEventListener("click", () => closeModalWith(true));
    $("modalOverlay").addEventListener("click", (e) => {
      if (e.target === $("modalOverlay")) closeModalWith(false);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!$("modalOverlay").classList.contains("hidden")) {
        closeModalWith(false);
      }
    });

    window.addEventListener("beforeunload", (e) => {
      if (isAnalyticsDirty() || isAdsDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  function setupSelects() {
    const catFilter = $("storyCategoryFilter");
    catFilter.innerHTML =
      '<option value="">All categories</option>' +
      CATEGORY_OPTIONS.map(([v, label]) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`).join("");
  }

  async function boot() {
    setupSelects();
    bindEvents();

    let token = "";
    try {
      token = localStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {}
    if (!token) {
      showLogin("");
      return;
    }
    state.token = token;
    await openSession();
  }

  // Shared with owner-photos.js and owner-editor.js, which add openEditor, closeEditor, showPhotos…
  window.Studio = {
    $, state, api, toast, withLoading, confirmDialog, escapeHtml, slugify, clone, stories, setStories, rememberDraft, forgetDraft,
    CATEGORY_OPTIONS, EVIDENCE_OPTIONS
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
