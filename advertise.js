/* The request form on /advertise. worker/adrequest.js emails it to the owner. */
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
      body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), lang: LANG })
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
