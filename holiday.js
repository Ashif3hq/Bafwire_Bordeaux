/* Christmas touch on the front page: holly leaves on the logo's cockade, and a one-line greeting (same as bafwire.com).
   Shows only until ENDS, then does nothing. To reuse it next year, change ENDS. */
(() => {
  const ENDS = "2027-01-02T00:00:00+01:00"; // end of New Year's Day, Paris time
  if (Date.now() >= Date.parse(ENDS)) return;

  const header = document.getElementById("siteHeader");
  const fullStop = document.querySelector("#brandHome span");
  if (!header || !fullStop) return;

  const LEAF = "M0 0Q4-2 4.5-6Q8-3.5 11.5-7.5Q13-4 18-5.5Q18.5-2 25 0Q18.5 2 18 5.5Q13 4 11.5 7.5Q8 3.5 4.5 6Q4 2 0 0Z";
  const leaf = (angle) => `<g transform="rotate(${angle})"><path d="${LEAF}"/><path class="holly-vein" d="M3 0H20"/></g>`;

  document.head.insertAdjacentHTML("beforeend", `<style>
    .holly { fill: var(--jobs); overflow: visible; pointer-events: none; }
    .holly-vein { fill: none; stroke: var(--bg); stroke-width: 1; }
    .holly-berry { fill: var(--accent); }
    #brandHome .holly-anchor { position: relative; }
    #brandHome .holly { position: absolute; left: -0.15em; bottom: -0.85em; width: 1.3em; height: 1.3em; }
    .holiday-line { border-bottom: 1px solid var(--border); background: var(--bg); }
    .holiday-line p { display: flex; align-items: center; justify-content: center; gap: 14px; padding-top: 9px; padding-bottom: 9px;
      font-family: var(--font-display); font-style: italic; font-size: 1.08rem; line-height: 1.3; color: var(--ink); text-align: center; }
    .holiday-line .holly { width: 34px; height: 14px; flex-shrink: 0; }
    @media (max-width: 800px) { .holiday-line p { font-size: 1rem; gap: 10px; } .holiday-from { display: none; } .holiday-line .holly { width: 26px; height: 11px; } }
  </style>`);

  // The cockade is the berry. It clips its content, so the leaves hang on an empty element just after it.
  fullStop.insertAdjacentHTML("afterend",
    `<em class="holly-anchor"><svg class="holly" viewBox="0 0 100 100" aria-hidden="true">${leaf(-118)}${leaf(-52)}</svg></em>`);

  const sprig = `<svg class="holly" viewBox="-28 -8 56 16" aria-hidden="true">${leaf(0)}${leaf(180)}<circle class="holly-berry" r="4"/></svg>`;
  const greeting = `${T("Merry Christmas and a happy New Year")}<span class="holiday-from"> ${T("from Bafwire Bordeaux")}</span>`;
  header.insertAdjacentHTML("afterend",
    `<div class="holiday-line"><p class="container">${sprig}<span>${greeting}</span>${sprig}</p></div>`);
})();
