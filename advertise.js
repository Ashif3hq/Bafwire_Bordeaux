/* The request form on /advertise. worker/adrequest.js emails it to ADS_EMAIL. */
// Where the visitor pressed the link (added to it by i18n.js), else the page of ours they came from
const AD_ORIGIN = (() => {
  const params = new URLSearchParams(location.search);
  if (params.get("from")) return { from: params.get("from"), spot: params.get("spot") || "" };
  const before = document.referrer && new URL(document.referrer);
  return before && before.origin === location.origin && !before.pathname.startsWith("/advertise") ? { from: before.pathname, spot: "" } : {};
})();

document.getElementById("adForm").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("button");
  const msg = document.getElementById("adMsg");
  const say = (text, isError) => { msg.textContent = T(text); msg.classList.toggle("is-error", Boolean(isError)); };
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = T("Sending…");
  say("");
  try {
    const res = await fetch("/api/advertise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...AD_ORIGIN, lang: LANG })
    });
    const data = await res.json().catch(() => ({}));
    if (data.ok) {
      form.hidden = true;
      say("Thank you. Your request has been sent, and we will answer you by email.");
    } else {
      say(data.message || "Something went wrong. Please try again in a moment.", true);
    }
  } catch (_) {
    say("No connection. Please try again.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});
