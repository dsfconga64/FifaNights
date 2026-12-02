// Generated cartoon avatars for players (placeholder until real photos are added).
// The same player always gets the same avatar, because it's built from their id.
(function () {
  const BG = ["#1e5bb8", "#f7b500", "#2a9d8f", "#e76f51", "#8e6cd1", "#d1495b", "#3a86ff", "#6a994e"];
  const SKIN = ["#f6d3b3", "#e8b98f", "#c98c5f", "#a8693f", "#7a4a2a", "#f1c7a1"];
  const HAIR = ["#1b1b1b", "#4a2c17", "#8a5a2b", "#d9a441", "#6b6b6b", "#b5462f"];
  const SHIRT = ["#003a80", "#f7b500", "#ffffff", "#d62828", "#1b998b", "#111111", "#7b2cbf"];

  function hash(str) {
    let h = 2166136261;
    for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  function avatarSvg(seed) {
    let h = hash(seed);
    const pick = arr => { const v = arr[h % arr.length]; h = Math.floor(h / arr.length) + 7919 * (h % 13); return v; };
    const bg = pick(BG), skin = pick(SKIN), hair = pick(HAIR);
    let shirt = pick(SHIRT); if (shirt === bg) shirt = "#ffffff";
    const style = pick([0, 1, 2, 3, 4]), beard = pick([0, 0, 0, 1]), mouth = pick([0, 1]);

    const hairShapes = [
      `<path d="M19 27c0-10 6-15 13-15s13 5 13 15c-3-5-8-7-13-7s-10 2-13 7z" fill="${hair}"/>`,                    // short
      `<path d="M19 26l2-11 4 5 3-8 4 7 4-7 3 8 4-5 2 11c-4-4-9-6-13-6s-9 2-13 6z" fill="${hair}"/>`,               // spiky
      `<g fill="${hair}"><circle cx="21" cy="21" r="5"/><circle cx="27" cy="16" r="5"/><circle cx="34" cy="15" r="5"/><circle cx="41" cy="18" r="5"/><circle cx="44" cy="24" r="4"/><circle cx="20" cy="26" r="3"/></g>`, // curly
      `<path d="M18 34c-2-14 4-22 14-22s16 8 14 22l-3-1c0-6-2-11-11-12-9 1-11 6-11 12z" fill="${hair}"/>`,          // long
      `<path d="M21 22c3-5 7-7 11-7s8 2 11 7c-3-2-7-3-11-3s-8 1-11 3z" fill="${hair}" opacity=".55"/>`,              // buzz cut
    ];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <circle cx="32" cy="32" r="32" fill="${bg}"/>
      <clipPath id="c"><circle cx="32" cy="32" r="32"/></clipPath>
      <g clip-path="url(#c)">
        <path d="M8 66c2-14 11-21 24-21s22 7 24 21z" fill="${shirt}" stroke="rgba(0,0,0,.15)"/>
        <path d="M26 45l6 7 6-7" fill="none" stroke="${shirt === "#ffffff" ? "#003a80" : "#ffffff"}" stroke-width="2.5"/>
        <rect x="27" y="36" width="10" height="10" rx="4" fill="${skin}"/>
      </g>
      <circle cx="32" cy="27" r="13" fill="${skin}"/>
      ${beard ? `<path d="M20 29c1 9 6 12 12 12s11-3 12-12c-2 4-6 6-12 6s-10-2-12-6z" fill="${hair}"/>` : ""}
      ${hairShapes[style]}
      <circle cx="27" cy="27" r="1.7" fill="#1b1b1b"/><circle cx="37" cy="27" r="1.7" fill="#1b1b1b"/>
      ${mouth ? `<path d="M27.5 32.5q4.5 4 9 0" fill="none" stroke="#1b1b1b" stroke-width="1.6" stroke-linecap="round"/>`
              : `<path d="M28 33h8" stroke="#1b1b1b" stroke-width="1.6" stroke-linecap="round"/>`}
    </svg>`;
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }

  // Hand-drawn avatars, matched by player name (accents and capitals ignored). Files live in img/players/.
  const CUSTOM = {
    emiliano: "img/players/emiliano.svg",
    juan: "img/players/juan.svg",
    will: "img/players/will.svg",
    matias: "img/players/matias.svg",
    bufa: "img/players/bufa.svg",
  };
  const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

  // Order: a real photo (player.photo = image URL) → a hand-drawn avatar → a generated one.
  window.avatarSrc = p => (p && p.photo) || CUSTOM[norm(p && p.name)] || avatarSvg(p ? p.id || p.name : "?");
})();
