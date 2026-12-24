/* Cookie choice and visitor statistics, loaded by every public page (static story pages included).
   Nothing is requested from Google or Plausible until the reader accepts (GDPR / CNIL).
   Settings: data/analytics.json, editable in Owner Studio. */
(function () {
  const CONSENT_KEY = "bordeaux_consent";
  const script = document.currentScript;
  const THIRTEEN_MONTHS = 395 * 24 * 60 * 60; // the longest life CNIL recommends for a statistics cookie
  let config = null;
  let loaded = false;

  const hasConsent = () => localStorage.getItem(CONSENT_KEY) === "all";
  // Pull-request previews and local copies must not count as visits
  const isLiveSite = location.hostname === "bordeaux.bafwire.com";

  function addScript(src, attrs = {}) {
    const s = document.createElement("script");
    s.async = true;
    s.src = src;
    Object.entries(attrs).forEach(([k, v]) => s.setAttribute(k, v));
    document.head.appendChild(s);
  }

  function load() {
    if (loaded || !isLiveSite || !config?.enabled || !hasConsent()) return;
    loaded = true;

    if (config.provider === "plausible") {
      if (config.plausibleDomain) addScript("https://plausible.io/js/script.js", { "data-domain": config.plausibleDomain.trim() });
      return;
    }
    const gtmId = (config.gtmContainerId || "").trim();
    const ga4Id = (config.ga4MeasurementId || "").trim();
    if (!gtmId && !ga4Id) return;

    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
    // The reader agreed to statistics only, so advertising storage stays off
    window.gtag("consent", "default", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied"
    });
    // With "set", not in "config": Google's script ignores cookie settings given there and
    // would write its cookies for all of bafwire.com, where refusing could not delete them.
    window.gtag("set", { cookie_domain: location.hostname, cookie_expires: THIRTEEN_MONTHS, cookie_update: false, cookie_flags: "SameSite=Lax;Secure" });
    if (gtmId) {
      // Tag Manager wins over a direct GA4 ID, so visits are never counted twice.
      // The gtm.js event is what fires the container's page view triggers.
      window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      addScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtmId)}`);
    } else {
      window.gtag("js", new Date());
      window.gtag("config", ga4Id);
      addScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4Id)}`);
    }
  }

  window.trackEvent = function trackEvent(name, params = {}) {
    if (!loaded || !hasConsent() || config.trackEvents?.[name] === false) return;
    if (typeof window.plausible === "function") window.plausible(name, { props: params });
    else if (config.provider !== "plausible" && config.gtmContainerId) window.dataLayer.push({ event: name, ...params });
    else if (typeof window.gtag === "function") window.gtag("event", name, params);
  };

  function deleteAnalyticsCookies() {
    const host = location.hostname;
    const domains = ["", `; domain=${host}`]; // never .bafwire.com: those cookies belong to the main site
    document.cookie.split(";").map(c => c.split("=")[0].trim()).filter(n => /^_(ga|gid|gat)/.test(n))
      .forEach(n => domains.forEach(d => { document.cookie = `${n}=; path=/; max-age=0${d}`; }));
  }

  function choose(choice) {
    localStorage.setItem(CONSENT_KEY, choice);
    document.getElementById("consentBanner").classList.remove("show");
    if (choice === "all") {
      load();
    } else {
      deleteAnalyticsCookies();
      // A running Google script can only be stopped by leaving the page
      if (loaded) { location.reload(); return; }
    }
    if (typeof window.showToast === "function") {
      window.showToast(T(choice === "all" ? "Preferences saved: analytics cookies enabled" : "Preferences saved: essential storage only"));
    }
  }

  /* The question is only asked when there is something to accept */
  function askForConsent() {
    if (!config?.enabled) return;
    if (!(config.provider === "plausible" ? config.plausibleDomain : config.gtmContainerId || config.ga4MeasurementId)) return;
    const vendor = config.provider === "plausible" ? "Plausible" : "Google Analytics";
    (document.querySelector(".skip-link") || script).insertAdjacentHTML("afterend", `
  <div class="consent-banner" id="consentBanner" role="region" aria-label="${T("Cookie and privacy preferences")}">
    <div class="container consent-inner">
      <p class="consent-text"><strong>${T("Your privacy.")}</strong> ${T("Your theme and reading list are stored on this device. {vendor} loads only if you accept.", { vendor })} <a href="/privacy.html">${T("Privacy policy")}</a></p>
      <div class="consent-actions">
        <button type="button" class="consent-btn" id="consentRejectBtn">${T("Essential only")}</button>
        <button type="button" class="consent-btn" id="consentAcceptBtn">${T("Accept all")}</button>
      </div>
    </div>
  </div>`);
    const banner = document.getElementById("consentBanner");
    const rejectBtn = document.getElementById("consentRejectBtn");
    if (!localStorage.getItem(CONSENT_KEY)) banner.classList.add("show");
    document.getElementById("consentAcceptBtn").addEventListener("click", () => choose("all"));
    rejectBtn.addEventListener("click", () => choose("essential"));

    document.querySelector(".subpage-footer-links, .footer-col[data-cookie-settings]")
      ?.insertAdjacentHTML("beforeend", `<button type="button" id="cookiePrefsBtn">${T("Cookie settings")}</button>`);
    document.getElementById("cookiePrefsBtn")?.addEventListener("click", () => {
      banner.classList.add("show");
      banner.scrollIntoView({ block: "center" });
      rejectBtn.focus({ preventScroll: true });
    });
  }

  // Google's script can write a cookie again while the page closes after a refusal
  if (!hasConsent()) deleteAnalyticsCookies();

  const domReady = new Promise(done => {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", done);
    else done();
  });
  fetch("/data/analytics.json", { cache: "no-store" })
    .then(res => (res.ok ? res.json() : null))
    .then(async data => { config = data; await domReady; askForConsent(); load(); })
    .catch(() => {});
})();
