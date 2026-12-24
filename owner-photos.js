"use strict";

/* Owner Studio photos: upload from the computer or phone, search Wikimedia Commons, or reuse one
   from a published story. Uploads are made smaller in the browser first, which also removes the
   location data phones add. They stay private in the Worker until the story is published. */
(() => {
  const S = window.Studio;
  const { $, api, toast, escapeHtml } = S;
  const MAX_WIDTH = 1800;
  const SMALL_WIDTH = 1000;
  const COMMONS = "https://commons.wikimedia.org/w/api.php";
  const FREE_LICENCE = /^(cc0|cc[ -]by([ -]sa)?[ -]\d|public domain|pdm|no restrictions)/i;
  const dialog = $("photoDialog");
  const urls = new Map(); // photo path -> Promise of an address the browser can show
  let finish = null;
  let picked = null; // { file, preview, width, credit, creditUrl, alt } or { path, … } for one already on the site
  let results = [];

  /* ------------------------------- Showing ------------------------------- */

  function photoUrl(path) {
    if (!path) return Promise.resolve("");
    if (/^(https?:|blob:|data:)/.test(path)) return Promise.resolve(path);
    const clean = path.replace(/^\//, "");
    const m = clean.match(/^assets\/img\/uploads\/([a-z0-9.-]+)$/);
    if (!m) return Promise.resolve(`/${clean}`);
    if (!urls.has(clean)) {
      // Not on the website until the story is published and deployed, so ask the Worker first
      urls.set(clean, api(`/owner/photos/${m[1]}`, { blob: true }).then((b) => URL.createObjectURL(b)).catch(() => `/${clean}`));
    }
    return urls.get(clean);
  }

  /* Fills in every <img data-photo="path"> inside `root` */
  function showPhotos(root) {
    root.querySelectorAll("img[data-photo]").forEach(async (img) => {
      const src = await photoUrl(img.dataset.photo);
      if (img.getAttribute("src") !== src) img.src = src;
    });
  }

  /* ------------------------------ Preparing ------------------------------ */

  async function shrink(file) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (_) {
      throw new Error("This file could not be opened as a photo. Use a JPEG, PNG or WebP file. iPhone HEIC photos must be exported as JPEG first.");
    }
    const scale = Math.min(1, MAX_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    return { blob, width: bitmap.width, height: bitmap.height };
  }

  async function useFile(file, details = {}) {
    if (!file) return;
    showBusy("Preparing the photo…");
    try {
      const { blob, width, height } = await shrink(file);
      picked = { file: blob, name: details.name || file.name.replace(/\.[^.]+$/, ""), preview: URL.createObjectURL(blob), width, height, credit: "", creditUrl: "", alt: "", ...details };
      showDetails();
    } catch (err) {
      showSource("upload", err.message);
    }
  }

  /* ----------------------------- The dialog ------------------------------ */

  const frame = (inner) => {
    dialog.innerHTML = `<div class="photo-head"><h2 id="photoTitle">Add a photo</h2><button class="btn btn-ghost btn-sm" type="button" data-close>Close</button></div>${inner}`;
  };

  function showBusy(text) {
    frame(`<div class="photo-busy"><span class="spinner" aria-hidden="true"></span> ${escapeHtml(text)}</div>`);
  }

  function showSource(tab, error) {
    const tabs = [["upload", "Upload"], ["free", "Search free photos"], ["site", "Used on this site"]];
    frame(`<div class="photo-tabs" role="tablist">${tabs.map(([k, label]) => `<button type="button" role="tab" class="tab ${k === tab ? "is-active" : ""}" aria-selected="${k === tab}" data-source="${k}">${label}</button>`).join("")}</div>
      ${error ? `<p class="ed-error" role="alert">${escapeHtml(error)}</p>` : ""}
      <div class="photo-pane">${tab === "upload" ? uploadPane() : `<form class="inline-form" data-search="${tab}">
        <input class="input" type="search" placeholder="${tab === "free" ? "What should it show? For example: Place de la Bourse at night" : "Search headlines"}" aria-label="Search photos" />
        ${tab === "free" ? '<button class="btn btn-primary" type="submit">Search</button>' : ""}
      </form>
      ${tab === "free" ? '<p class="hint">Photos from Wikimedia Commons that may be reused. The credit is filled in for you.</p>' : ""}
      <div class="photo-grid" id="photoGrid"></div>`}</div>`);
    if (tab === "site") searchSite("");
    const input = dialog.querySelector("input[type=search]");
    if (input) input.focus();
  }

  const uploadPane = () => `<label class="photo-drop" id="photoDrop">
      <input type="file" accept="image/jpeg,image/png,image/webp,image/*" class="visually-hidden" id="photoFile" />
      <strong>Drop a photo here, or choose a file</strong>
      <span class="hint">You can also paste one. Landscape photos work best, at least 1200 pixels wide. Only use photos you took or may reuse.</span>
    </label>`;

  function grid(html) {
    const g = $("photoGrid");
    if (g) g.innerHTML = html;
    return g;
  }

  const tile = (r, i) => `<button type="button" class="photo-tile" data-pick="${i}" title="${escapeHtml(r.alt || r.name || "")}"><img ${r.path ? `data-photo="${escapeHtml(r.path)}"` : `src="${escapeHtml(r.thumb)}"`} alt="${escapeHtml(r.alt || r.name || "")}" loading="lazy" /><span>${escapeHtml(r.credit)}</span></button>`;

  function searchSite(q) {
    const seen = new Set();
    results = S.stories().filter((s) => s.image && !seen.has(s.image) && seen.add(s.image) && `${s.title} ${s.imageAlt || ""}`.toLowerCase().includes(q.toLowerCase())).slice(0, 60)
      .map((s) => ({ path: s.image, credit: s.imageCredit || "", creditUrl: s.imageCreditUrl || "", alt: s.imageAlt || "" }));
    S.showPhotos(grid(results.length ? results.map(tile).join("") : '<p class="empty">No photos match.</p>'));
  }

  async function commons(params) {
    const query = new URLSearchParams({ action: "query", format: "json", origin: "*", prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiextmetadatafilter: "Artist|LicenseShortName|ImageDescription", iiextmetadatalanguage: "en", ...params });
    // A refusal for too many searches can also arrive as a plain network error
    const res = await fetch(`${COMMONS}?${query}`).catch(() => ({ status: 429 }));
    if (!res.ok) throw new Error(res.status === 429 ? "Wikimedia Commons is busy. Wait a few seconds and try again." : `Wikimedia Commons did not answer (${res.status}).`);
    const data = await res.json();
    if (data.error) throw new Error(`Wikimedia Commons could not search: ${data.error.info || data.error.code}`);
    return Object.values((data.query && data.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  }

  const plain = (html) => (new DOMParser().parseFromString(html || "", "text/html").body.textContent || "").replace(/\s+/g, " ").trim();

  async function searchFree(q) {
    if (!q) return;
    grid('<p class="empty"><span class="spinner" aria-hidden="true"></span> Searching…</p>');
    try {
      const pages = await commons({ generator: "search", gsrnamespace: "6", gsrlimit: "40", gsrsearch: `${q} filetype:bitmap`, iiurlwidth: "500" });
      results = pages.map((p) => {
        const i = p.imageinfo && p.imageinfo[0];
        const meta = (i && i.extmetadata) || {};
        const licence = plain(meta.LicenseShortName && meta.LicenseShortName.value);
        // Photos only: JPEG, wide enough, and a licence that allows reuse on a commercial site
        if (!i || i.mime !== "image/jpeg" || i.width < SMALL_WIDTH || !FREE_LICENCE.test(licence)) return null;
        const artist = plain(meta.Artist && meta.Artist.value).slice(0, 80) || "Unknown author";
        return {
          title: p.title,
          name: p.title.replace(/^File:|\.[^.]+$/g, ""),
          thumb: i.thumburl,
          credit: `Photo: ${artist} / Wikimedia Commons, ${/^(public|pdm|no )/i.test(licence) ? "public domain" : licence}`,
          creditUrl: i.descriptionurl,
          alt: plain(meta.ImageDescription && meta.ImageDescription.value).slice(0, 250)
        };
      }).filter(Boolean);
      grid(results.length ? results.map(tile).join("") : '<p class="empty">No reusable photos found. Try other or fewer words, in English.</p>');
    } catch (err) {
      grid(`<p class="empty">${escapeHtml(err.message)}</p>`);
    }
  }

  async function pick(r) {
    if (r.path) {
      picked = { ...r, preview: await photoUrl(r.path) };
      return showDetails();
    }
    showBusy("Fetching the photo…");
    try {
      const [page] = await commons({ titles: r.title, iiurlwidth: "1920" });
      const info = page.imageinfo[0];
      const res = await fetch(info.thumburl || info.url).catch(() => null);
      if (!res || !res.ok) throw new Error("The photo could not be fetched from Wikimedia Commons. Try again in a few seconds.");
      await useFile(await res.blob(), { name: r.name, credit: r.credit, creditUrl: r.creditUrl, alt: r.alt });
    } catch (err) {
      showSource("free", err.message);
    }
  }

  function showDetails() {
    const small = picked.width && picked.width < SMALL_WIDTH;
    const tall = picked.height && picked.height > picked.width;
    frame(`<form class="photo-details" id="photoDetails">
      <img src="${escapeHtml(picked.preview)}" alt="" />
      ${small ? '<p class="notice">This photo is small and may look blurry at the top of a story.</p>' : ""}
      ${tall ? '<p class="notice">This is a portrait photo. At the top of a story, the top and bottom are cut off.</p>' : ""}
      <label class="field"><span class="label">Credit</span><input class="input" name="credit" value="${escapeHtml(picked.credit || (S.state.me.name ? `Photo: ${S.state.me.name}` : ""))}" placeholder="Photo: who took it" required /></label>
      <label class="field"><span class="label">What does it show?</span><textarea class="input" name="alt" rows="2" placeholder="One sentence, read aloud to blind readers and used by Google" required>${escapeHtml(picked.alt)}</textarea></label>
      ${picked.creditUrl ? `<p class="hint">Credit links to <a href="${escapeHtml(picked.creditUrl)}" target="_blank" rel="noopener">the photo’s page</a>. Check that the description fits what you see.</p>` : ""}
      <div class="modal-actions"><button class="btn btn-ghost" type="button" data-back>Choose another</button><button class="btn btn-primary" type="submit">Use this photo</button></div>
    </form>`);
    dialog.querySelector(picked.credit ? "[name=alt]" : "[name=credit]").focus();
  }

  async function onDetails(form) {
    const photo = { path: picked.path, credit: form.credit.value.trim(), creditUrl: picked.creditUrl || "", alt: form.alt.value.trim() };
    if (!photo.credit || !photo.alt) return toast("Add who took the photo and what it shows.", "error");
    if (!photo.path) {
      const btn = form.querySelector("[type=submit]");
      try {
        const res = await S.withLoading(btn, "Uploading…", () => api(`/owner/photos?name=${encodeURIComponent(picked.name)}`, { method: "POST", file: picked.file }));
        photo.path = res.path;
        urls.set(res.path, Promise.resolve(picked.preview));
      } catch (err) {
        if (!err.unauthorized) toast(err.message, "error");
        return;
      }
    }
    close(photo);
  }

  function close(photo) {
    const done = finish;
    finish = null;
    if (dialog.open) dialog.close();
    if (done) done(photo || null);
  }

  /* Opens the picker. Resolves to { path, credit, creditUrl, alt } or null. */
  function choosePhoto(file) {
    close(null);
    return new Promise((resolve) => {
      finish = resolve;
      picked = null;
      dialog.showModal();
      if (file) useFile(file);
      else showSource("upload");
    });
  }

  const firstImage = (dt) => Array.from((dt && dt.files) || []).find((f) => f.type.startsWith("image/"));

  dialog.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if ("close" in t.dataset) close(null);
    else if (t.dataset.source) showSource(t.dataset.source);
    else if ("back" in t.dataset) showSource("upload");
    else if (t.dataset.pick) pick(results[Number(t.dataset.pick)]);
  });
  dialog.addEventListener("change", (e) => { if (e.target.id === "photoFile") useFile(e.target.files[0]); });
  dialog.addEventListener("input", (e) => { if (e.target.closest("[data-search=site]")) searchSite(e.target.value.trim()); });
  dialog.addEventListener("submit", (e) => {
    e.preventDefault();
    if (e.target.id === "photoDetails") onDetails(e.target);
    else if (e.target.dataset.search === "free") searchFree(e.target.querySelector("input").value.trim());
  });
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); close(null); });
  dialog.addEventListener("paste", (e) => {
    const f = firstImage(e.clipboardData);
    if (f) { e.preventDefault(); useFile(f); }
  });
  dialog.addEventListener("dragover", (e) => e.preventDefault());
  dialog.addEventListener("drop", (e) => { e.preventDefault(); useFile(firstImage(e.dataTransfer)); });

  Object.assign(S, { photoUrl, showPhotos, choosePhoto, firstImage, closePhotos: () => close(null) });
})();
