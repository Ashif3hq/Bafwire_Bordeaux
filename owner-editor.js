"use strict";

/* Owner Studio story editor: a full page that looks like the published story.
   A story's body is a list of strings (paragraphs, <figure> and <blockquote> items, see AGENTS.md).
   setBody() turns that list into editable content and getBody() turns it back. */
(() => {
  const S = window.Studio;
  const { $, state, api, toast, escapeHtml, confirmDialog, withLoading } = S;
  const UNSAVED_KEY = "bordeaux_studio_unsaved";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const body = $("edBody");
  let work = null; // the open story, see openEditor()
  let topics = null;
  let timer = null;
  let savedRange = null;

  /* ------------------------------- Dates --------------------------------- */

  const toLabel = (iso) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso); return m ? `${MONTHS[m[2] - 1]} ${Number(m[3])}, ${m[1]}` : ""; };
  const toIso = (label) => { const m = /^(\w{3}) (\d{1,2}), (\d{4})$/.exec(label || ""); return m ? `${m[3]}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}` : ""; };
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  /* --------------------- Text in and out of the editor ------------------- */

  const parse = (html) => new DOMParser().parseFromString(html, "text/html").body; // inert: nothing in it runs
  const safeLink = (href) => /^(https?:\/\/|mailto:|\/|#)/i.test(href || "");
  const KEEP = { B: "strong", STRONG: "strong", I: "em", EM: "em", SUB: "sub", SUP: "sup", CODE: "code", CITE: "em" };
  const BLOCKS = /^(P|DIV|H[1-6]|LI|UL|OL|SECTION|ARTICLE|TABLE|TBODY|TR|PRE|HEADER|FOOTER|MAIN)$/;

  /* The inside of a paragraph as clean HTML: only the formatting the site supports */
  function inline(node) {
    let out = "";
    node.childNodes.forEach((n) => {
      if (n.nodeType === 3) out += n.textContent.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\t\r\n]+/g, " ");
      if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TITLE|META)$/.test(n.tagName)) return;
      if (n.tagName === "BR") { out += "<br>"; return; }
      const inside = inline(n);
      // Google Docs wraps everything in <b style="font-weight:normal"> and marks bold with spans
      const weight = n.style.fontWeight;
      let tag = KEEP[n.tagName];
      if (tag === "strong" && /^(normal|400)$/.test(weight)) tag = "";
      if (!tag && n.tagName === "SPAN" && (weight === "bold" || Number(weight) >= 600)) tag = "strong";
      if (!tag && n.tagName === "SPAN" && n.style.fontStyle === "italic") tag = "em";
      if (n.tagName === "A" && safeLink(n.getAttribute("href")) && inside.trim()) {
        out += `<a href="${escapeHtml(n.getAttribute("href"))}"${n.target === "_blank" ? ' target="_blank" rel="noopener"' : ""}>${inside}</a>`;
      } else {
        out += tag && inside.trim() ? `<${tag}>${inside}</${tag}>` : inside;
      }
    });
    return out;
  }

  const tidy = (html) => html.replace(/^(\s|<br>|\u00a0)+|(\s|<br>|\u00a0)+$/g, "").replace(/ \u00a0|\u00a0 /g, " ");

  /* Any HTML as a list of paragraphs. Figures and quotes from our own editor are kept whole. */
  function paragraphs(root) {
    const out = [];
    let run = document.createElement("div");
    const flush = () => {
      const p = tidy(inline(run));
      if (p) out.push(p);
      run = document.createElement("div");
    };
    root.childNodes.forEach((n) => {
      if (n.nodeType === 1 && n.dataset && n.dataset.block) {
        flush();
        const html = blockHtml(n);
        if (html) out.push(html);
      } else if (n.nodeType === 1 && (BLOCKS.test(n.tagName) || /^(BLOCKQUOTE|FIGURE)$/.test(n.tagName) || Array.from(n.children).some((c) => BLOCKS.test(c.tagName)))) {
        flush();
        out.push(...paragraphs(n));
      } else {
        run.append(n.cloneNode(true));
      }
    });
    flush();
    return out;
  }

  function blockHtml(el) {
    const part = (name) => tidy(inline(el.querySelector(`[data-part=${name}]`)));
    if (el.dataset.block === "photo") {
      const img = el.querySelector("img");
      const caption = part("caption");
      return `<figure><img src="${escapeHtml(img.dataset.photo)}" alt="${escapeHtml(img.alt)}" loading="lazy" />${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
    }
    const quote = part("quote");
    const who = part("who");
    return quote ? `<blockquote>${quote}${who ? `<cite>${who}</cite>` : ""}</blockquote>` : "";
  }

  const TOOLS = '<div class="ed-block-tools"><button type="button" data-move="-1" aria-label="Move up" title="Move up">↑</button><button type="button" data-move="1" aria-label="Move down" title="Move down">↓</button><button type="button" data-remove-block>Remove</button></div>';

  function photoBlock({ path, alt, caption }) {
    const el = document.createElement("figure");
    el.dataset.block = "photo";
    el.contentEditable = "false";
    el.innerHTML = `${TOOLS}<img alt="" /><figcaption contenteditable="true" data-part="caption" data-placeholder="Caption and credit"></figcaption>`;
    const img = el.querySelector("img");
    img.dataset.photo = path;
    img.alt = alt || "";
    el.querySelector("figcaption").innerHTML = caption || "";
    S.showPhotos(el);
    return el;
  }

  function quoteBlock(quote, who) {
    const el = document.createElement("blockquote");
    el.dataset.block = "quote";
    el.contentEditable = "false";
    el.innerHTML = `${TOOLS}<div contenteditable="true" data-part="quote" data-placeholder="“The exact words”"></div><cite contenteditable="true" data-part="who" data-placeholder="Who said it"></cite>`;
    el.querySelector("[data-part=quote]").innerHTML = quote || "";
    el.querySelector("cite").innerHTML = who || "";
    return el;
  }

  function setBody(list) {
    body.textContent = "";
    list.forEach((item) => {
      const first = parse(item).firstElementChild;
      if (/^\s*<figure\b/i.test(item) && first.querySelector("img")) {
        const cap = first.querySelector("figcaption");
        const img = first.querySelector("img");
        body.append(photoBlock({ path: img.getAttribute("src"), alt: img.alt, caption: cap ? inline(cap) : "" }));
      } else if (/^\s*<blockquote\b/i.test(item)) {
        const cite = first.querySelector("cite");
        if (cite) cite.remove();
        body.append(quoteBlock(inline(first), cite ? inline(cite) : ""));
      } else {
        const p = document.createElement("p");
        p.innerHTML = inline(parse(item)) || "<br>";
        body.append(p);
      }
    });
    if (!body.lastElementChild || body.lastElementChild.dataset.block) addParagraph();
  }

  function addParagraph(after) {
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    if (after) after.after(p);
    else body.append(p);
    return p;
  }

  const getBody = () => (work.bodyTouched ? paragraphs(body) : work.story.body || []);

  /* ------------------------------ Inserting ------------------------------ */

  function topBlock(node) {
    while (node && node.parentNode !== body) node = node.parentNode;
    return node && node.nodeType === 1 ? node : null;
  }

  function rememberCaret() {
    const sel = getSelection();
    if (sel.rangeCount && body.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
  }

  function restoreCaret() {
    body.focus();
    if (!savedRange || !body.contains(savedRange.startContainer)) return;
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }

  /* Where a new photo or quote goes: after the paragraph with the cursor, or at the drop position */
  function insertBlock(el, y) {
    let after = null;
    if (y != null) {
      after = Array.from(body.children).filter((c) => { const r = c.getBoundingClientRect(); return r.top + r.height / 2 < y; }).pop() || null;
      if (!after) body.prepend(el);
    } else {
      after = (savedRange && topBlock(savedRange.startContainer)) || body.lastElementChild;
      if (after && after.tagName === "P" && !after.textContent.trim()) { after.replaceWith(el); after = null; }
    }
    if (after) after.after(el);
    if (!el.parentNode) body.append(el);
    if (!el.nextElementSibling) addParagraph(el);
    touchBody();
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  async function addPhoto(file, y) {
    const photo = await S.choosePhoto(file);
    if (!photo || !work) return;
    const credit = escapeHtml(photo.credit);
    insertBlock(photoBlock({ path: photo.path, alt: photo.alt, caption: photo.creditUrl ? `<a href="${escapeHtml(photo.creditUrl)}" target="_blank" rel="noopener">${credit}</a>` : credit }), y);
  }

  async function setLead(file) {
    const photo = await S.choosePhoto(file);
    if (!photo || !work) return;
    Object.assign(work.lead, { image: photo.path, imageCredit: photo.credit, imageCreditUrl: photo.creditUrl, imageAlt: photo.alt });
    renderLead();
    changed();
  }

  function renderLead() {
    const l = work.lead;
    $("edLead").innerHTML = l.image
      ? `<div class="ed-lead-photo"><img data-photo="${escapeHtml(l.image)}" alt="" /><div class="ed-block-tools"><button type="button" data-lead="replace">Replace</button><button type="button" data-lead="remove">Remove</button></div></div>
         <div class="ed-lead-fields">
           <label class="field"><span class="label">Photo credit</span><input class="input" data-lead-field="imageCredit" value="${escapeHtml(l.imageCredit)}" placeholder="Photo: who took it" /></label>
           <label class="field"><span class="label">What it shows</span><input class="input" data-lead-field="imageAlt" value="${escapeHtml(l.imageAlt)}" placeholder="One sentence for blind readers and Google" /></label>
         </div>`
      : `<button type="button" class="ed-lead-empty" data-lead="replace"><strong>Add the main photo</strong><span class="hint">Drop it here, upload it, or search free photos</span></button>`;
    S.showPhotos($("edLead"));
  }

  /* ------------------------------- Opening ------------------------------- */

  const blank = () => ({
    title: "", excerpt: "", category: "", specLevel: "", date: toLabel(todayIso()), body: [],
    author: state.me.name || "Bafwire Bordeaux"
  });

  /* { } = new story · { story } = edit a published one · { draft } = go on with a draft · { unsaved } = restore */
  function openEditor({ story, draft, unsaved }) {
    if (unsaved) {
      work = unsaved.work;
      work.story = unsaved.story;
    } else {
      const from = draft ? draft.story : story ? S.clone(story) : blank();
      work = {
        story: from,
        draftId: draft ? draft.id : "",
        rev: draft ? draft.rev : 0,
        status: draft ? draft.status : "",
        note: draft ? draft.note : "",
        by: draft && draft.email !== state.me.email ? draft.name || draft.email : "",
        originalId: draft ? draft.originalId : story ? story.id : "",
        base: draft ? draft.base : story ? JSON.stringify(story) : "",
        idTouched: Boolean(from.id)
      };
    }
    work.dirty = Boolean(unsaved);
    work.bodyTouched = false;
    work.lead = {};
    ["image", "imageCredit", "imageCreditUrl", "imageAlt"].forEach((k) => { work.lead[k] = work.story[k] || ""; });
    work.related = (work.story.related || []).slice();
    savedRange = null;
    fill();
    $("studioView").classList.add("hidden");
    $("editorView").classList.remove("hidden");
    showError("");
    grow($("edTitle"));
    grow($("edExcerpt"));
    window.scrollTo(0, 0);
    if (!work.story.title) $("edTitle").focus();
  }

  function fill() {
    const s = work.story;
    const { role, mayPublish } = state.me;
    renderLead();
    $("edTitle").value = s.title || "";
    $("edExcerpt").value = s.excerpt || "";
    setBody(s.body || []);
    $("edTakeaways").value = (s.takeaways || []).join("\n");
    const fr = s.fr || {};
    $("edFrTitle").value = fr.title || "";
    $("edFrExcerpt").value = fr.excerpt || "";
    $("edFrBody").value = (fr.body || []).join("\n\n");
    $("edFrTakeaways").value = (fr.takeaways || []).join("\n");
    $("edFrImageAlt").value = fr.imageAlt || "";
    $("edCategory").innerHTML = S.CATEGORY_OPTIONS.map(([v, label]) => `<label><input type="radio" name="edCat" value="${v}" ${v === s.category ? "checked" : ""} /><span>${escapeHtml(label)}</span></label>`).join("");
    $("edEvidence").innerHTML = S.EVIDENCE_OPTIONS.map(([v, label, text]) => `<label><input type="radio" name="edSpec" value="${v}" ${v === s.specLevel ? "checked" : ""} /><span><strong>${escapeHtml(label)}</strong><span class="hint">${escapeHtml(text)}</span></span></label>`).join("");
    $("edSource").value = s.source || "";
    $("edSourceUrl").value = s.sourceUrl || "";
    $("edAuthor").value = s.author || "";
    $("edDate").value = toIso(s.date) || todayIso();
    $("edFeatured").checked = Boolean(s.featured);
    $("edFeaturedRow").classList.toggle("hidden", role === "writer");
    $("edId").value = work.originalId || s.id || "";
    $("edId").disabled = Boolean(work.originalId);
    $("edIdHint").textContent = work.originalId ? "The address of a published story cannot change." : "Made from the headline. Shown as bordeaux.bafwire.com/news/…";
    $("edCorrectionBox").classList.toggle("hidden", !work.originalId);
    $("edCorrection").value = s.correction || "";
    $("edRelatedSearch").value = "";
    renderRelated();
    fillTopics();

    const reviewing = mayPublish && work.status === "review" && work.by;
    $("edReturn").classList.toggle("hidden", !(role !== "writer" && work.by));
    $("edSave").textContent = work.draftId ? "Save" : "Save draft";
    $("edPublish").textContent = mayPublish ? (reviewing ? "Approve and publish" : work.originalId ? "Publish changes" : "Publish") : work.status === "review" ? "Update for approval" : "Send for approval";
    const note = $("edNote");
    const lines = [];
    if (work.by) lines.push(`Written by ${work.by}.`);
    if (work.originalId) lines.push("This is an edit of a published story. The live version stays as it is until the edit is published.");
    if (!mayPublish && work.status === "review") lines.push("This story is waiting for approval. You can still improve it.");
    if (work.note) lines.push(`Note: ${work.note}`);
    note.textContent = lines.join(" ");
    note.classList.toggle("hidden", !lines.length);
    setStatus(work.dirty ? "Restored. Not saved as a draft yet" : "");
    refresh();
  }

  async function fillTopics() {
    const current = work.story.topic || "";
    if (!topics) {
      // Keep the story's own topic selected while the list loads
      $("edTopic").innerHTML = `<option value="${escapeHtml(current)}">${escapeHtml(current || "None")}</option>`;
      const opened = work;
      topics = await fetch("/data/topics.json").then((r) => r.json()).catch(() => ({}));
      if (work !== opened) return work ? fillTopics() : undefined;
    }
    if (current && !topics[current]) topics[current] = { title: current };
    $("edTopic").innerHTML = `<option value="">None</option>${Object.entries(topics).map(([k, t]) => `<option value="${escapeHtml(k)}">${escapeHtml(t.title)}</option>`).join("")}`;
    $("edTopic").value = current;
    return undefined;
  }

  function renderRelated() {
    const title = (id) => { const s = S.stories().find((x) => x.id === id); return s ? s.title : id; };
    $("edRelated").innerHTML = work.related.map((id) => `<div><span>${escapeHtml(title(id))}</span><button type="button" data-unrelate="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(title(id))}">✕</button></div>`).join("");
    const q = $("edRelatedSearch").value.trim().toLowerCase();
    const hits = q.length < 2 ? [] : S.stories().filter((s) => s.id !== work.originalId && !work.related.includes(s.id) && s.title.toLowerCase().includes(q)).slice(0, 5);
    $("edRelatedHits").innerHTML = hits.map((s) => `<button type="button" data-relate="${escapeHtml(s.id)}">${escapeHtml(s.title)}</button>`).join("");
  }

  /* ------------------------------- Reading ------------------------------- */

  function read() {
    const s = S.clone(work.story);
    const put = (k, v) => { if (v) s[k] = v; else delete s[k]; };
    const radio = (name) => { const el = document.querySelector(`input[name=${name}]:checked`); return el ? el.value : ""; };
    put("id", work.originalId || $("edId").value.trim().toLowerCase());
    s.title = $("edTitle").value.replace(/\s*\n\s*/g, " ").trim();
    s.excerpt = $("edExcerpt").value.replace(/\s*\n\s*/g, " ").trim();
    s.category = radio("edCat");
    s.specLevel = radio("edSpec");
    put("author", $("edAuthor").value.trim());
    s.date = toLabel($("edDate").value) || work.story.date;
    Object.entries(work.lead).forEach(([k, v]) => put(k, v.trim()));
    put("source", $("edSource").value.trim());
    put("sourceUrl", $("edSourceUrl").value.trim());
    s.body = getBody();
    const points = $("edTakeaways").value.split("\n").map((t) => t.trim()).filter(Boolean);
    put("takeaways", points.length ? points : null);
    put("related", work.related.length ? work.related : null);
    const lines = (id, sep) => $(id).value.split(sep).map((t) => t.trim()).filter(Boolean);
    const fr = { ...(s.fr || {}), title: $("edFrTitle").value.trim(), excerpt: $("edFrExcerpt").value.trim(), imageAlt: $("edFrImageAlt").value.trim(), body: lines("edFrBody", /\n\s*\n/), takeaways: lines("edFrTakeaways", "\n") };
    Object.keys(fr).forEach((k) => { if (!fr[k].length) delete fr[k]; });
    put("fr", Object.keys(fr).length ? fr : null);
    put("topic", $("edTopic").value);
    put("featured", $("edFeatured").checked);
    const correction = $("edCorrection").value.trim();
    if (correction && correction !== work.story.correction) s.updated = toLabel(todayIso());
    put("correction", correction);
    return s;
  }

  const words = (s) => s.body.filter((p) => !/^<figure/.test(p)).join(" ").replace(/<[^>]+>/g, "").split(/\s+/).filter(Boolean).length;

  /* [done, text, id of the field to go to, must be done before publishing] */
  function checks(s) {
    const n = words(s);
    const sourced = !["firsthand", "partner"].includes(s.specLevel); // the same rule as in worker.js
    return [
      [Boolean(s.title), "Headline", "edTitle", true],
      [Boolean(s.excerpt), "Summary", "edExcerpt", true],
      [n > 0, n && n < 150 ? `Story text (${n} words, a little short)` : "Story text", "edBody", true],
      [Boolean(s.category), "Section", "edCategory", true],
      [Boolean(s.specLevel), "How we know it", "edEvidence", true],
      [Boolean(s.image), "Main photo", "edLead", true],
      [Boolean(s.image && s.imageCredit), "Photo credit", "edLead", true],
      [Boolean(s.image && s.imageAlt), "Photo description", "edLead"],
      [/^https?:\/\/\S+$/i.test(s.sourceUrl || ""), "Link to the source", "edSourceUrl", sourced],
      [Boolean(s.source), "Name of the source", "edSource", sourced]
    ];
  }

  function refresh() {
    const s = read();
    $("edChecks").innerHTML = checks(s).map(([ok, text, id, must]) => `<li class="${ok ? "is-done" : ""}"><button type="button" data-goto="${id}"><span aria-hidden="true">${ok ? "✓" : "○"}</span> ${escapeHtml(text)}${!ok && must ? " <em>needed</em>" : ""}</button></li>`).join("");
    const n = words(s);
    $("edCount").textContent = n ? `${n} words · ${Math.max(1, Math.ceil(n / 230))} min` : "";
    markEmpty();
  }

  const setStatus = (t) => { $("edStatus").textContent = t; };

  function showError(message) {
    $("edError").textContent = message;
    $("edError").classList.toggle("hidden", !message);
  }

  function grow(el) {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  /* --------------------- Keeping work safe on this device ---------------- */

  function changed() {
    if (!work) return;
    work.dirty = true;
    showError("");
    setStatus("Not saved as a draft yet");
    clearTimeout(timer);
    timer = setTimeout(keepLocal, 600);
  }

  const markEmpty = () => body.classList.toggle("is-empty", !body.textContent.trim() && !body.querySelector("[data-block]"));

  function touchBody() {
    markEmpty();
    work.bodyTouched = true;
    changed();
  }

  function keepLocal() {
    if (!work || !work.dirty) return;
    refresh();
    const { story, lead, related, ...rest } = work;
    try {
      localStorage.setItem(UNSAVED_KEY, JSON.stringify({ email: state.me.email, at: Date.now(), story: read(), work: rest }));
    } catch (_) {}
  }

  const dropLocal = () => { try { localStorage.removeItem(UNSAVED_KEY); } catch (_) {} };

  function offerRestore() {
    const bar = $("restoreBar");
    let u = null;
    try { u = JSON.parse(localStorage.getItem(UNSAVED_KEY) || "null"); } catch (_) {}
    const show = Boolean(u && u.story && state.me && u.email === state.me.email);
    bar.classList.toggle("hidden", !show);
    if (!show) return;
    bar.innerHTML = `<span>You have unsaved work: <strong>${escapeHtml(u.story.title || "Untitled story")}</strong></span><button class="btn btn-sm btn-primary" type="button">Continue writing</button><button class="btn btn-sm btn-ghost" type="button">Discard</button>`;
    const [go, no] = bar.querySelectorAll("button");
    go.onclick = () => { bar.classList.add("hidden"); openEditor({ unsaved: u }); };
    no.onclick = () => { dropLocal(); bar.classList.add("hidden"); };
  }

  /* ------------------------- Saving and publishing ----------------------- */

  async function saveDraft(btn, submit) {
    showError("");
    const mine = work;
    mine.dirty = false; // typing during the save sets it again
    let res;
    try {
      res = await withLoading(btn, submit ? "Sending…" : "Saving…", () => api("/owner/drafts", {
        method: "POST",
        body: { id: mine.draftId, rev: mine.rev, story: read(), originalId: mine.originalId, base: mine.base, submit }
      }));
    } catch (err) {
      mine.dirty = true;
      throw err;
    }
    Object.assign(mine, { draftId: res.draft.id, rev: res.draft.rev, status: res.draft.status });
    S.rememberDraft(res.draft);
    if (mine.dirty) return res;
    clearTimeout(timer);
    dropLocal();
    setStatus(`Saved at ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
    return res;
  }

  function report(err) {
    if (err.unauthorized) return;
    showError(err.message);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function readyToGo() {
    const open = checks(read()).filter(([ok]) => !ok);
    const must = open.filter((c) => c[3]);
    if (must.length) {
      showError(`Still needed: ${must.map((c) => c[1].toLowerCase()).join(", ")}.`);
      goTo(must[0][2]);
      return false;
    }
    return !open.length || confirmDialog({ title: "Some things are missing", body: `This story has no ${open.map((c) => c[1].toLowerCase()).join(", no ")}. You can go on without them.`, confirmLabel: "Go on" });
  }

  async function onPublish() {
    showError("");
    if (!(await readyToGo())) return;
    const btn = $("edPublish");
    if (!state.me.mayPublish) {
      try {
        const res = await saveDraft(btn, true);
        leave();
        toast(res.notified ? "Sent for approval. You get an email when it is published or needs changes." : "Your story is waiting for approval.", "success");
      } catch (err) { report(err); }
      return;
    }
    const send = (force) => withLoading(btn, "Publishing…", () => api("/owner/stories", {
      method: "POST",
      body: { story: read(), originalId: work.originalId, base: work.base, draftId: work.draftId, force }
    }));
    try {
      let res;
      try {
        res = await send(false);
      } catch (err) {
        if (err.code !== "conflict") throw err;
        if (!(await confirmDialog({ title: "The published story has changed", body: "Someone changed the live version after this edit was started. If you go on, this version replaces it completely.", confirmLabel: "Replace it", danger: true }))) return;
        res = await send(true);
      }
      dropLocal();
      if (work.draftId) S.forgetDraft(work.draftId);
      S.setStories(res.stories);
      leave();
      toast("Published. It is on the site in about 2–3 minutes.", "success");
    } catch (err) { report(err); }
  }

  async function onReturn() {
    const ok = await confirmDialog({ title: `Send back to ${work.by}?`, body: "Tell them what to change. They get your note by email.", input: "For example: please add the ministry’s announcement as the source.", confirmLabel: "Send back" });
    if (!ok) return;
    const note = $("modalInput").value;
    try {
      if (work.dirty) await saveDraft($("edReturn"), false);
      const res = await withLoading($("edReturn"), "Sending…", () => api("/owner/drafts/return", { method: "POST", body: { id: work.draftId, note } }));
      S.rememberDraft(res.draft);
      const who = work.by;
      leave();
      toast(res.notified ? `Sent back to ${who}.` : `Sent back, but the email to ${who} failed. They see your note in Owner Studio.`, res.notified ? "success" : "error");
    } catch (err) { report(err); }
  }

  async function onBack() {
    if (work.dirty) {
      try {
        await saveDraft($("edBack"), false);
        toast("Saved in your drafts.", "success");
      } catch (err) {
        if (err.unauthorized) return;
        keepLocal();
        if (!(await confirmDialog({ title: "The draft could not be saved", body: `${err.message} Your text is kept on this device, so you can leave and continue later.`, confirmLabel: "Leave" }))) return;
      }
    }
    leave();
  }

  function closeEditor() {
    clearTimeout(timer);
    if (work && work.dirty && state.me) keepLocal();
    work = null;
    S.closePhotos();
    if ($("previewDialog").open) $("previewDialog").close();
    $("editorView").classList.add("hidden");
  }

  function leave() {
    if (work) work.dirty = false;
    closeEditor();
    $("studioView").classList.remove("hidden");
    window.scrollTo(0, 0);
    offerRestore();
  }

  /* ------------------------------- Preview ------------------------------- */

  async function preview() {
    const s = read();
    const label = (S.CATEGORY_OPTIONS.find(([v]) => v === s.category) || ["", "Section"])[1];
    const page = parse(`<main><article class="reader-article">
      <header class="reader-head"><p class="cat-tag" data-cat="${escapeHtml(s.category)}">${escapeHtml(label)}</p>
        <h1 class="modal-title">${escapeHtml(s.title || "Headline")}</h1><p class="reader-dek">${escapeHtml(s.excerpt)}</p>
        <div class="modal-byline">By <strong>${escapeHtml(s.author || "")}</strong><br>${escapeHtml(s.date)}</div></header>
      ${s.image ? `<figure class="reader-figure"><div class="modal-art"><img src="${escapeHtml(s.image)}" alt="" /></div><figcaption class="art-credit">${escapeHtml(s.imageCredit || "")}</figcaption></figure>` : ""}
      <div class="reader-body">
        ${s.takeaways ? `<aside class="takeaway-box"><h2>Key points</h2><ul>${s.takeaways.map((t) => `<li>${t}</li>`).join("")}</ul></aside>` : ""}
        <div class="modal-prose">${s.body.map((p) => (/^\s*<(figure|blockquote)\b/i.test(p) ? p : `<p>${p}</p>`)).join("")}</div>
        ${s.sourceUrl ? `<p class="reader-source">Main source: ${escapeHtml(s.source || s.sourceUrl)}</p>` : ""}
      </div></article></main>`);
    await Promise.all(Array.from(page.querySelectorAll("img")).map(async (img) => {
      img.setAttribute("src", await S.photoUrl(img.getAttribute("src")));
      img.removeAttribute("loading");
    }));
    // The frame is sandboxed without scripts, so nothing in a draft can run
    $("previewFrame").srcdoc = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><link rel="stylesheet" href="/styles.css"></head><body>${page.innerHTML}</body></html>`;
    $("previewDialog").showModal();
  }

  /* -------------------------------- Events ------------------------------- */

  function goTo(id) {
    const el = $(id);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    const field = el.matches("input, textarea, [contenteditable]") ? el : el.querySelector("input, button");
    if (field) field.focus({ preventScroll: true });
  }

  function command(cmd) {
    if (cmd === "photo") return addPhoto();
    if (cmd === "quote") {
      const q = quoteBlock();
      insertBlock(q);
      q.querySelector("[data-part=quote]").focus({ preventScroll: true });
      return undefined;
    }
    if (cmd === "link") {
      rememberCaret();
      const a = savedRange && savedRange.startContainer.parentElement.closest("a");
      if (!savedRange || (savedRange.collapsed && !a)) return toast("Select the words that should become the link first.", "info");
      if (a && savedRange.collapsed) savedRange.selectNodeContents(a);
      $("edLinkForm").classList.remove("hidden");
      $("edLinkUrl").value = a ? a.getAttribute("href") : "";
      $("edLinkUrl").focus();
      return undefined;
    }
    document.execCommand("styleWithCSS", false, false);
    document.execCommand(cmd);
    return touchBody();
  }

  function closeLink(url) {
    $("edLinkForm").classList.add("hidden");
    restoreCaret();
    if (url === undefined) return;
    document.execCommand(url ? "createLink" : "unlink", false, url || undefined);
    touchBody();
  }

  document.querySelector(".ed-tools").addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); }); // keep the selection
  document.querySelector(".ed-tools").addEventListener("click", (e) => { const b = e.target.closest("[data-cmd]"); if (b) command(b.dataset.cmd); });
  $("edLinkForm").addEventListener("submit", (e) => {
    e.preventDefault();
    let url = $("edLinkUrl").value.trim();
    if (url && !/^[a-z]+:|^[/#]/i.test(url)) url = `https://${url}`;
    if (!safeLink(url)) { toast("Enter a web address, for example https://www.bordeaux.fr/…", "error"); return; }
    closeLink(url);
  });
  $("edLinkRemove").addEventListener("click", () => closeLink(""));
  $("edLinkForm").addEventListener("keydown", (e) => { if (e.key === "Escape") closeLink(); });

  body.addEventListener("focus", () => document.execCommand("defaultParagraphSeparator", false, "p"));
  body.addEventListener("input", touchBody);
  document.addEventListener("selectionchange", () => { if (work && document.activeElement && body.contains(document.activeElement)) rememberCaret(); });
  body.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.dataset.part) { // captions and quotes are one line
      e.preventDefault();
      const block = topBlock(e.target);
      const next = block.nextElementSibling && !block.nextElementSibling.dataset.block ? block.nextElementSibling : addParagraph(block);
      const r = document.createRange();
      r.setStart(next, 0);
      body.focus();
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); command("link"); }
  });
  body.addEventListener("paste", (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const file = S.firstImage(e.clipboardData);
    if (file && !text) { addPhoto(file); return; }
    const list = html ? paragraphs(parse(html)) : text.split(/\n\s*\n|\r?\n/).map((t) => escapeHtml(t.trim())).filter(Boolean);
    if (!list.length) return;
    const single = list.length === 1 || e.target.closest("[data-part]");
    document.execCommand("insertHTML", false, single ? list.join(" ") : list.map((p) => `<p>${p}</p>`).join(""));
    touchBody();
  });
  body.addEventListener("click", (e) => {
    const b = e.target.closest(".ed-block-tools button");
    if (e.target.closest("a")) e.preventDefault();
    if (!b) return;
    const block = topBlock(b);
    if (b.dataset.move === "-1" && block.previousElementSibling) block.previousElementSibling.before(block);
    if (b.dataset.move === "1" && block.nextElementSibling) block.nextElementSibling.after(block);
    if ("removeBlock" in b.dataset) block.remove();
    if (!body.lastElementChild || body.lastElementChild.dataset.block) addParagraph();
    touchBody();
  });

  const editor = $("editorView");
  editor.addEventListener("dragover", (e) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    $("edLead").classList.toggle("is-over", $("edLead").contains(e.target));
    body.classList.toggle("is-over", body.contains(e.target));
  });
  const endDrag = () => { $("edLead").classList.remove("is-over"); body.classList.remove("is-over"); };
  editor.addEventListener("dragleave", (e) => { if (!editor.contains(e.relatedTarget)) endDrag(); });
  editor.addEventListener("drop", (e) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    endDrag();
    const file = S.firstImage(e.dataTransfer);
    if (!file) { toast("Only photos can be dropped here.", "error"); return; }
    if (body.contains(e.target)) addPhoto(file, e.clientY);
    else setLead(file);
  });

  $("edLead").addEventListener("click", (e) => {
    const b = e.target.closest("[data-lead]");
    if (!b) return;
    if (b.dataset.lead === "replace") { setLead(); return; }
    Object.keys(work.lead).forEach((k) => { work.lead[k] = ""; });
    renderLead();
    changed();
  });
  editor.addEventListener("input", (e) => {
    const t = e.target;
    if (body.contains(t) || t.id === "edLinkUrl") return;
    if (t.id === "edRelatedSearch") { renderRelated(); return; }
    if (t.dataset.leadField) work.lead[t.dataset.leadField] = t.value;
    if (t.classList.contains("ed-title") || t.classList.contains("ed-excerpt")) grow(t);
    if (t.id === "edId") work.idTouched = true;
    if (t.id === "edTitle" && !work.idTouched && !work.originalId) $("edId").value = S.slugify(t.value);
    changed();
  });
  editor.addEventListener("click", (e) => {
    const b = e.target.closest("[data-goto], [data-relate], [data-unrelate]");
    if (!b) return;
    if (b.dataset.goto) { goTo(b.dataset.goto); return; }
    if (b.dataset.relate) { work.related.push(b.dataset.relate); $("edRelatedSearch").value = ""; }
    if (b.dataset.unrelate) work.related = work.related.filter((id) => id !== b.dataset.unrelate);
    renderRelated();
    changed();
  });
  $("edTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("edExcerpt").focus(); } });
  window.addEventListener("resize", () => { if (work) { grow($("edTitle")); grow($("edExcerpt")); } });
  $("edBack").addEventListener("click", onBack);
  $("edPreview").addEventListener("click", preview);
  $("edSave").addEventListener("click", () => saveDraft($("edSave"), false).catch(report));
  $("edPublish").addEventListener("click", onPublish);
  $("edReturn").addEventListener("click", onReturn);
  $("previewClose").addEventListener("click", () => $("previewDialog").close());
  $("previewDialog").addEventListener("click", (e) => {
    const b = e.target.closest("[data-width]");
    if (!b) return;
    $("previewDialog").classList.toggle("is-phone", b.dataset.width === "phone");
    document.querySelectorAll("[data-width]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  });
  window.addEventListener("pagehide", keepLocal);

  Object.assign(S, { openEditor, closeEditor, offerRestore });
})();
