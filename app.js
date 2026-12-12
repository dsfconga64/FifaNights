// Noches de Fifa/Fafa: app logic. Settings live in config.js.
const REMOTE = !!(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_KEY);
const COLORS = ["#4dc3ff", "#ff8a4d", "#7ee081", "#c58cff", "#ff5fa2", "#ffffff"];
const LS_KEY = "fifa-night-v1", LS_PLAYERS = "fifa-night-players-v1";

/* ---------- storage: Supabase REST or localStorage ---------- */
let memStore = {};
const clone = o => JSON.parse(JSON.stringify(o));
function lsRead(key, empty) { try { return JSON.parse(localStorage.getItem(key)) ?? empty; } catch { return clone(memStore[key] ?? empty); } }
function lsWrite(key, o) { memStore[key] = clone(o); try { localStorage.setItem(key, JSON.stringify(o)); } catch {} }
const lsLoad = () => lsRead(LS_KEY, {}), lsStore = o => lsWrite(LS_KEY, o);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "p" + Date.now() + Math.random().toString(16).slice(2));

function sbHeaders(extra = {}) {
  const h = { apikey: CONFIG.SUPABASE_KEY, "Content-Type": "application/json", ...extra };
  if (CONFIG.SUPABASE_KEY.startsWith("eyJ")) h.Authorization = "Bearer " + CONFIG.SUPABASE_KEY; // legacy anon key
  return h;
}
const sbUrl = (table, q) => CONFIG.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/" + table + q;
async function sbFetch(q, opts = {}, table = "nights") {
  const r = await fetch(sbUrl(table, q), { ...opts, headers: sbHeaders(opts.headers) });
  if (!r.ok) throw new Error((await r.text()) || r.status);
  return r.status === 204 || r.headers.get("content-length") === "0" ? null : r.json().catch(() => null);
}

const db = {
  async all() {
    if (!REMOTE) return Object.values(lsLoad());
    return (await sbFetch("?select=data&order=id.desc")).map(x => x.data);
  },
  async get(id) {
    if (!REMOTE) return lsLoad()[id] || null;
    const rows = await sbFetch("?select=data&id=eq." + encodeURIComponent(id));
    return rows && rows[0] ? rows[0].data : null;
  },
  async save(night) {
    if (!REMOTE) { const all = lsLoad(); all[night.id] = night; lsStore(all); return; }
    await sbFetch("", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ id: night.id, data: night, updated_at: new Date().toISOString() }]),
    });
  },
  async remove(id) {
    if (!REMOTE) { const all = lsLoad(); delete all[id]; lsStore(all); return; }
    await sbFetch("?id=eq." + encodeURIComponent(id), { method: "DELETE", headers: { Prefer: "return=minimal" } });
  },
};

const playersDb = {
  async all() {
    if (!REMOTE) return lsRead(LS_PLAYERS, []);
    return sbFetch("?select=id,name,active,created_at&order=created_at.asc", {}, "players");
  },
  async add(name) {
    const p = { id: uid(), name, active: true, created_at: new Date().toISOString() };
    if (!REMOTE) { lsWrite(LS_PLAYERS, [...lsRead(LS_PLAYERS, []), p]); return; }
    await sbFetch("", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([p]) }, "players");
  },
  async setActive(id, active) {
    if (!REMOTE) { lsWrite(LS_PLAYERS, lsRead(LS_PLAYERS, []).map(p => (p.id === id ? { ...p, active } : p))); return; }
    await sbFetch("?id=eq." + encodeURIComponent(id), {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ active }),
    }, "players");
  },
};

/* ---------- state ---------- */
let nights = [], tab = "tonight", loading = true, error = "", busy = false;
let players = [], byId = {}, playersError = "";
let draft = { off: new Set() }; // off = players unticked for tonight
let pending = null;            // night waiting for confirmation in the pop-up
let editing = new Set();

/* ---------- helpers ---------- */
const $app = document.getElementById("app");
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const activePlayers = () => players.filter(p => p.active);
// Nights store player ids. Older nights stored names, so match those to a player by name.
function pid(x) {
  if (byId[x]) return x;
  const p = players.find(q => q.name.toLowerCase() === String(x).toLowerCase());
  return p ? p.id : x;
}
const pname = x => (byId[pid(x)] ? byId[pid(x)].name : x);
const pairKey = ps => ps.map(pid).sort().join("|");
const pairName = key => key.split("|").map(pname).sort((a, b) => a.localeCompare(b)).join(" & ");
const teamName = t => (t ? t.players.map(pname).join(" & ") : "?");
const played = m => Number.isInteger(m.hg) && Number.isInteger(m.ag);
const fmtDate = iso => new Date(iso).toLocaleDateString("es-CR", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const teamOf = (n, id) => (n.teams || []).find(t => t.id === id);
const colorOf = (n, id) => COLORS[(n.teams || []).findIndex(t => t.id === id) % COLORS.length];
const dot = c => `<span class="dot" style="--c:${c}"></span>`;
const pct = s => (s.MP ? Math.round((100 * s.W) / s.MP) : 0);
const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
const av = (x, cls = "av-xs") => `<img class="${cls}" src="${avatarSrc(byId[pid(x)] || { name: x })}" alt="">`;

// Older nights used fixed couples ("teams"); newer nights rotate partners every match.
const isLegacy = n => Array.isArray(n.teams) && n.teams.length > 0 && n.format !== "rotate";
// The two sides of a match, as lists of player ids/names.
function sides(n, m) {
  if (Array.isArray(m.home)) return [m.home, m.away];
  return [(teamOf(n, m.home) || { players: [] }).players, (teamOf(n, m.away) || { players: [] }).players];
}
const sideName = ps => ps.map(pname).join(" & ");

/* ---------- WhatsApp sharing ---------- */
// Plain-text summary of a night, using WhatsApp formatting (*bold*).
function shareText(n) {
  const legacy = isLegacy(n), rows = standings(n);
  const who = r => (legacy ? teamName(r.team) : pname(r.id));
  const medal = i => ["🥇", "🥈", "🥉"][i] || `${i + 1}.`;
  const games = n.matches.filter(played);
  const lines = [`⚽🦙 *Noches de Fifa/Fafa* · ${fmtDate(n.date)}`];
  if (n.finished) {
    const champs = (n.champions || []).map(id => (legacy ? teamName(teamOf(n, id)) : pname(id)));
    lines.push(`🏆 ${champs.length > 1 ? "Campeones" : "Campeón"}: *${champs.join(" / ")}*`);
  } else {
    const rec = legacy ? 0 : recommendedFor(n);
    lines.push(`⏱️ Tabla en vivo · ${plural(games.length, "partido jugado", "partidos jugados")}${rec ? ` de ${rec} recomendados` : ""}`);
  }
  lines.push("", "*Tabla*");
  rows.forEach((r, i) => lines.push(`${medal(i)} ${who(r)} — ${r.Pts} pts (${r.W}G ${r.D}E ${r.L}P, DG ${r.GD > 0 ? "+" : ""}${r.GD})`));
  if (games.length) {
    lines.push("", "*Partidos*");
    games.forEach(m => { const [h, a] = sides(n, m); lines.push(`${sideName(h)} ${m.hg}–${m.ag} ${sideName(a)}`); });
  }
  if (location.protocol.startsWith("http")) lines.push("", location.origin + location.pathname);
  return lines.join("\n");
}
// wa.me opens the WhatsApp app on phones and WhatsApp Web on computers, with the text ready to send.
const waBtn = (n, label = "Compartir por WhatsApp", small = false) =>
  `<a class="btn wa ${small ? "small" : "big"}" href="${esc("https://wa.me/?text=" + encodeURIComponent(shareText(n)))}" target="_blank" rel="noopener">📲 ${label}</a>`;
const nightPlayers = n => n.players || [...new Set((n.teams || []).flatMap(t => t.players))];
function champNames(n) {
  const c = n.champions || [];
  if (!c.length) return "—";
  return c.map(id => esc(isLegacy(n) ? teamName(teamOf(n, id)) : pname(id))).join(" / ");
}

/* ---------- recommended games + random matchup ----------
   Recommended games: the fewest matches in which every pair of players can team up at least once
   and everyone plays the same number of games. 4 players → 3, 5 → 5, 6 → 9, 8 → 14. */
function recommendedGames(count) {
  if (count < 4) return 0;
  let games = Math.ceil((count * (count - 1)) / 4);   // each match uses 2 of the possible couples
  while ((4 * games) % count !== 0) games++;          // ...and everyone plays the same number of games
  return games;
}
const recommendedFor = n => n.recommended || recommendedGames(nightPlayers(n).length);
function* combos(arr, k, start = 0, acc = []) {
  if (acc.length === k) { yield acc; return; }
  for (let i = start; i < arr.length; i++) yield* combos(arr, k, i + 1, [...acc, arr[i]]);
}
const lastMatch = n => n.matches[n.matches.length - 1];
// Couples (as pair keys) that have already been put together tonight, with how many times.
function couplesTonight(n) {
  const together = new Map();
  n.matches.forEach(m => sides(n, m).forEach(ps => together.set(pairKey(ps), (together.get(pairKey(ps)) || 0) + 1)));
  return together;
}
// Couples who haven't played together yet tonight.
function missingCouples(n) {
  const together = couplesTonight(n);
  return [...combos(nightPlayers(n).map(pid), 2)].map(pairKey).filter(k => !together.has(k));
}
// 🎲 Al azar: a random matchup that never repeats either couple from the previous match.
// Among the allowed options it prefers players with fewer games, players who rested last match,
// and couples who haven't teamed up yet tonight.
function suggestMatch(n) {
  const ids = nightPlayers(n).map(pid), last = lastMatch(n);
  const lastCouples = new Set(last ? sides(n, last).map(pairKey) : []);
  const lastIn = new Set(last ? sides(n, last).flat().map(pid) : []);
  const games = Object.fromEntries(ids.map(i => [i, 0])), together = couplesTonight(n);
  n.matches.forEach(m => sides(n, m).flat().forEach(p => (games[pid(p)] = (games[pid(p)] || 0) + 1)));
  const options = [];
  for (const four of combos(ids, 4)) {
    const [a, b, c, d] = four;
    for (const [p, q] of [[[a, b], [c, d]], [[a, c], [b, d]], [[a, d], [b, c]]]) {
      if (lastCouples.has(pairKey(p)) || lastCouples.has(pairKey(q))) continue; // never repeat the previous couples
      let score = 0;
      four.forEach(x => { score -= 3 * games[x]; if (last && !lastIn.has(x)) score += 4; });
      [p, q].forEach(x => { const t = together.get(pairKey(x)) || 0; score += t ? -3 * t : 6; });
      options.push({ p, q, score });
    }
  }
  if (!options.length) return null;
  const best = Math.max(...options.map(o => o.score));
  const top = options.filter(o => o.score >= best - 1);           // a little randomness among the best options
  const pick = top[Math.floor(Math.random() * top.length)];
  return Math.random() < 0.5 ? [pick.p, pick.q] : [pick.q, pick.p];
}

/* ---------- standings ---------- */
function addResult(row, gf, ga) {
  row.P++; row.GF += gf; row.GA += ga;
  if (gf > ga) { row.W++; row.Pts += CONFIG.POINTS_WIN; }
  else if (gf < ga) row.L++;
  else { row.D++; row.Pts += CONFIG.POINTS_DRAW; }
}
const blankRow = extra => ({ ...extra, P: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0, Pts: 0 });
const sortRows = rows => {
  rows.forEach(r => (r.GD = r.GF - r.GA));
  return rows.sort((x, y) => y.Pts - x.Pts || y.GD - x.GD || y.GF - x.GF);
};
const sameRank = (a, b) => a.Pts === b.Pts && a.GD === b.GD && a.GF === b.GF;

// Per couple (older nights)
function teamStandings(n) {
  const rows = n.teams.map(t => blankRow({ team: t }));
  const by = Object.fromEntries(rows.map(r => [r.team.id, r]));
  n.matches.filter(played).forEach(m => {
    if (by[m.home]) addResult(by[m.home], m.hg, m.ag);
    if (by[m.away]) addResult(by[m.away], m.ag, m.hg);
  });
  return sortRows(rows);
}
// Per player
function playerStandings(n) {
  const by = {};
  nightPlayers(n).forEach(p => (by[pid(p)] = blankRow({ id: pid(p) })));
  n.matches.filter(played).forEach(m => {
    const [h, a] = sides(n, m);
    h.forEach(p => addResult((by[pid(p)] ??= blankRow({ id: pid(p) })), m.hg, m.ag));
    a.forEach(p => addResult((by[pid(p)] ??= blankRow({ id: pid(p) })), m.ag, m.hg));
  });
  return sortRows(Object.values(by));
}
const standings = n => (isLegacy(n) ? teamStandings(n) : playerStandings(n));

function tableHtml(n, rows) {
  const anyPlayed = rows.some(r => r.P), legacy = isLegacy(n);
  return `<div class="scroll"><table>
    <tr><th>#</th><th>${legacy ? "Pareja" : "Jugador"}</th><th>PJ</th><th>G</th><th>E</th><th>P</th><th>GF</th><th>GC</th><th>DG</th><th>Pts</th></tr>
    ${rows.map((r, i) => `<tr class="${anyPlayed && sameRank(r, rows[0]) ? "lead" : ""}">
      <td>${i + 1}</td><td class="who">${legacy ? dot(colorOf(n, r.team.id)) + esc(teamName(r.team)) : av(r.id) + esc(pname(r.id))}</td>
      <td>${r.P}</td><td>${r.W}</td><td>${r.D}</td><td>${r.L}</td><td>${r.GF}</td><td>${r.GA}</td>
      <td>${r.GD > 0 ? "+" : ""}${r.GD}</td><td class="pts">${r.Pts}</td></tr>`).join("")}
  </table></div>`;
}

/* ---------- views ---------- */
function viewSetup() {
  const all = activePlayers();
  const sel = all.filter(p => !draft.off.has(p.id));
  const ok = sel.length >= 4;
  const last = nights.find(n => n.finished);
  return `
  ${last ? `<div class="card champ"><div class="muted small">${(last.champions || []).length > 1 ? "Campeones" : "Campeón"} de la última noche · ${fmtDate(last.date)}</div>
     <div class="trophy">🏆</div><b>${champNames(last)}</b>
     <div class="share">${waBtn(last, "Compartir resultados")}</div></div>` : ""}
  <section class="card">
    <h2>¿Quiénes juegan hoy?</h2>
    ${all.length ? `<div class="chips">${all.map(p => `<button class="chip ${draft.off.has(p.id) ? "" : "on"}" data-action="toggle" data-p="${esc(p.id)}">${av(p.id, "av-chip")}${esc(p.name)}</button>`).join("")}</div>`
      : `<p class="muted">Todavía no hay jugadores.</p>`}
    <div class="row"><button class="btn small ghost" data-action="tab" data-tab="players">👥 Agregar o quitar jugadores</button></div>
    <p class="muted small">${sel.length} seleccionados${ok ? ` · recomendado: ${plural(recommendedGames(sel.length), "partido", "partidos")}` : " · se necesitan al menos 4"} · Ustedes eligen las parejas de cada partido</p>
    <button class="btn primary big" data-action="ask-start" ${ok ? "" : "disabled"}>⚽ Empezar la noche</button>
  </section>`;
}

function sideHtml(ps, right) {
  return `<span class="tname ${right ? "right" : ""}"><span class="duo">${ps.map(p => av(p, "av-s")).join("")}</span>
    <span class="names">${ps.map(p => `<span>${esc(pname(p))}</span>`).join("")}</span></span>`;
}

function matchHtml(n, m, label, next) {
  const isEdit = !played(m) || editing.has(m.id);
  const [h, a] = sides(n, m);
  const inMatch = new Set([...h, ...a].map(pid));
  const resting = nightPlayers(n).filter(p => !inMatch.has(pid(p)));
  const isNext = next && m.id === next.id;
  return `<div class="match ${isNext ? "next" : ""} ${isEdit ? "" : "done"}">
    <div class="mhead"><span>${label}</span>
      ${isNext ? `<span class="tag">SIGUIENTE</span>` : ""}
      ${!played(m) && resting.length ? `<span>· Descansa${resting.length > 1 ? "n" : ""}: ${resting.map(p => esc(pname(p))).join(", ")}</span>` : ""}
    </div>
    <div class="mrow">
      ${sideHtml(h, false)}
      ${isEdit
        ? `<span class="scorein"><input id="hg-${m.id}" type="number" inputmode="numeric" min="0" max="99" value="${played(m) ? m.hg : ""}">–<input id="ag-${m.id}" type="number" inputmode="numeric" min="0" max="99" value="${played(m) ? m.ag : ""}"></span>`
        : `<span class="score">${m.hg} – ${m.ag}</span>`}
      ${sideHtml(a, true)}
    </div>
    <div class="mactions">
      ${isEdit
        ? `${!played(m) ? `<button class="btn small ghost" data-action="remove-match" data-id="${m.id}">Quitar</button>` : ""}
           ${editing.has(m.id) ? `<button class="btn small ghost" data-action="cancel-edit" data-id="${m.id}">Cancelar</button>` : ""}
           <button class="btn small primary" data-action="save-match" data-id="${m.id}">Guardar marcador</button>`
        : `<button class="btn small ghost" data-action="edit" data-id="${m.id}">Editar</button>`}
    </div>
  </div>`;
}

function viewNight(n) {
  const rows = standings(n);
  const next = n.matches.find(m => !played(m));
  const legacy = isLegacy(n), rec = legacy ? 0 : recommendedFor(n);
  const playedN = n.matches.filter(played).length;
  // Older nights were split into rounds; new nights are one list of matches.
  const rounds = [...new Set(n.matches.map(m => m.round || 1))].sort((x, y) => x - y);
  let k = 0;
  const list = ms => ms.map(m => matchHtml(n, m, "Partido " + ++k, next)).join("");
  const blocks = rounds.length > 1
    ? rounds.map(r => `<section class="card"><h2>Ronda ${r}</h2>${list(n.matches.filter(m => (m.round || 1) === r))}</section>`).join("")
    : `<section class="card"><h2>Partidos</h2>${n.matches.length ? list(n.matches) : `<p class="muted">Todavía no hay partidos. Elijan las parejas abajo o usen 🎲 Al azar.</p>`}</section>`;

  const missing = legacy ? [] : missingCouples(n);
  const progress = rec ? `<section class="card">
    <div class="h2row"><h2>Progreso</h2><span class="muted small">${playedN} de ${rec} recomendados</span></div>
    <div class="bar"><span style="width:${Math.min(100, Math.round((100 * playedN) / rec))}%"></span></div>
    <p class="muted small" style="margin-bottom:0">${playedN >= rec
      ? `✅ ¡Ya jugaron los ${rec} partidos recomendados!${missing.length ? "" : " Todos jugaron con todos."} Pueden seguir o terminar la noche.`
      : missing.length
        ? `Faltan por jugar juntos: ${missing.map(x => esc(pairName(x))).join(", ")}`
        : "Todos ya jugaron con todos."}</p>
  </section>` : "";

  const pool = nightPlayers(n).map(pid);
  const sel = id => `<select id="${id}"><option value="">— jugador —</option>${pool.map(p => `<option value="${esc(p)}">${esc(pname(p))}</option>`).join("")}</select>`;
  const last = lastMatch(n);
  const newMatch = legacy ? "" : `<section class="card new-match" id="newmatch">
      <h2>Nuevo partido</h2>
      <div class="xgrid">
        <div><div class="muted small">Pareja A</div>${sel("xa1")}${sel("xa2")}</div>
        <div class="vs">vs</div>
        <div><div class="muted small">Pareja B</div>${sel("xb1")}${sel("xb2")}</div>
      </div>
      <p class="muted small">${last ? `Partido anterior: ${esc(sideName(sides(n, last)[0]))} vs ${esc(sideName(sides(n, last)[1]))}. 🎲 Al azar no repite esas parejas.` : "🎲 Al azar elige un partido por ustedes."}</p>
      <div class="mactions"><button class="btn" data-action="random-match">🎲 Al azar</button><button class="btn primary" data-action="add-match">Agregar partido</button></div>
    </section>`;

  return `
  <section class="card">
    <div class="h2row"><h2>Tabla · ${fmtDate(n.date)}</h2>${waBtn(n, "Compartir", true)}</div>
    ${tableHtml(n, rows)}
    <p class="muted small" style="margin-bottom:0">Victoria ${CONFIG.POINTS_WIN} pts, empate ${CONFIG.POINTS_DRAW} · Cada jugador suma lo que hace su equipo</p>
  </section>
  ${progress}
  ${blocks}
  ${newMatch}
  <button class="btn ${rec && playedN >= rec ? "primary" : ""} big" data-action="finish">🏁 Terminar la noche y coronar al campeón</button>
  <div class="row end"><button class="btn small danger" data-action="delete" data-id="${n.id}">Cancelar esta noche</button></div>`;
}

function viewTonight() {
  const cur = nights.find(n => !n.finished);
  return cur ? viewNight(cur) : viewSetup();
}

function viewHistory() {
  const done = nights.filter(n => n.finished);
  if (!done.length) return `<div class="card empty">Todavía no hay noches terminadas.<br>Jueguen una y va a aparecer aquí.</div>`;
  return done.map(n => {
    const games = n.matches.filter(played);
    return `<details class="card night">
      <summary><div><div class="muted small">${fmtDate(n.date)}</div><div>🏆 <b>${champNames(n)}</b></div></div>
        <span class="muted small">${plural(games.length, "partido", "partidos")} ▾</span></summary>
      ${tableHtml(n, standings(n))}
      <div style="margin-top:12px">${games.map(m => { const [h, a] = sides(n, m); return `<div class="hm"><span>${esc(sideName(h))}</span><b>${m.hg} – ${m.ag}</b><span>${esc(sideName(a))}</span></div>`; }).join("")}</div>
      <div class="row end">${waBtn(n, "Compartir", true)}<button class="btn small ghost" data-action="reopen" data-id="${n.id}">Reabrir</button>
        <button class="btn small danger" data-action="delete" data-id="${n.id}">Borrar</button></div>
    </details>`;
  }).join("") + `<div class="row end"><button class="btn small ghost" data-action="backup">⬇ Descargar respaldo</button></div>`;
}

function computeStats() {
  const P = {}, C = {};
  const get = (o, k) => (o[k] ??= { key: k, name: o === C ? pairName(k) : pname(k), nights: 0, titles: 0, MP: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0 });
  nights.forEach(n => {
    const champs = new Set(n.finished ? n.champions || [] : []);
    const winners = new Set(isLegacy(n)
      ? n.teams.filter(t => champs.has(t.id)).flatMap(t => t.players.map(pid))
      : [...champs].map(pid));
    nightPlayers(n).forEach(p => { const s = get(P, pid(p)); s.nights++; if (winners.has(pid(p))) s.titles++; });
    n.matches.filter(played).forEach(m => {
      const [h, a] = sides(n, m);
      [[h, m.hg, m.ag], [a, m.ag, m.hg]].forEach(([ps, gf, ga]) => {
        const res = gf > ga ? "W" : gf < ga ? "L" : "D";
        const rows = ps.map(p => get(P, pid(p)));
        if (ps.length === 2) rows.push(get(C, pairKey(ps)));
        rows.forEach(s => { s.MP++; s[res]++; s.GF += gf; s.GA += ga; });
      });
    });
  });
  const gd = s => s.GF - s.GA;
  return {
    players: Object.values(P).sort((x, y) => y.titles - x.titles || pct(y) - pct(x) || gd(y) - gd(x) || y.MP - x.MP),
    couples: Object.values(C).sort((x, y) => pct(y) - pct(x) || gd(y) - gd(x) || y.MP - x.MP),
  };
}

function viewStats() {
  const { players: ps, couples } = computeStats();
  if (!ps.length) return `<div class="card empty">Todavía no hay estadísticas.</div>`;
  const gd = s => { const d = s.GF - s.GA; return (d > 0 ? "+" : "") + d; };
  return `<section class="card"><h2>Jugadores · histórico</h2><div class="scroll"><table>
    <tr><th>#</th><th>Jugador</th><th>🏆</th><th>Noches</th><th>PJ</th><th>G-E-P</th><th>% Vic.</th><th>DG</th></tr>
    ${ps.map((s, i) => `<tr class="${i === 0 && s.titles ? "lead" : ""}"><td>${i + 1}</td><td class="who">${av(s.key)}${esc(s.name)}</td><td class="pts">${s.titles}</td>
      <td>${s.nights}</td><td>${s.MP}</td><td>${s.W}-${s.D}-${s.L}</td><td>${pct(s)}%</td><td>${gd(s)}</td></tr>`).join("")}
  </table></div></section>
  <section class="card"><h2>Mejores parejas · histórico</h2>${couples.length ? `<div class="scroll"><table>
    <tr><th>#</th><th>Pareja</th><th>PJ</th><th>G-E-P</th><th>% Vic.</th><th>DG</th></tr>
    ${couples.map((s, i) => `<tr class="${i === 0 && s.W ? "lead" : ""}"><td>${i + 1}</td><td>${esc(s.name)}</td>
      <td>${s.MP}</td><td>${s.W}-${s.D}-${s.L}</td><td>${pct(s)}%</td><td>${gd(s)}</td></tr>`).join("")}
  </table></div>` : `<p class="muted">Sin partidos todavía.</p>`}</section>
  <p class="muted small">Jugadores: ordenados por noches ganadas (🏆), luego % de victorias y diferencia de goles. Parejas: por % de victorias jugando juntos.</p>`;
}

function viewPlayers() {
  const { players: st } = computeStats();
  const info = id => st.find(x => x.key === id);
  const row = (p, btn) => {
    const s = info(p.id);
    return `<div class="plist"><img class="avatar" src="${avatarSrc(p)}" alt=""><div class="pinfo"><div class="pn">${esc(p.name)}</div>
      <div class="muted small">${s ? `${plural(s.nights, "noche", "noches")} · ${s.titles} 🏆` : "Sin partidos todavía"}</div></div>${btn}</div>`;
  };
  const act = activePlayers(), gone = players.filter(p => !p.active);
  return `
  <section class="card">
    <h2>Agregar jugador</h2>
    <form class="row" data-form="player"><input id="newplayer" placeholder="Nombre" maxlength="20" style="flex:1" autocomplete="off">
      <button class="btn primary">Agregar</button></form>
  </section>
  <section class="card">
    <h2>Jugadores (${act.length})</h2>
    ${act.length ? act.map(p => row(p, `<button class="btn small danger" data-action="remove-player" data-id="${esc(p.id)}">Quitar</button>`)).join("")
      : `<p class="muted">Agreguen a los jugadores del grupo arriba.</p>`}
  </section>
  ${gone.length ? `<section class="card"><h2>Quitados</h2>
    ${gone.map(p => row(p, `<button class="btn small ghost" data-action="restore-player" data-id="${esc(p.id)}">Volver a agregar</button>`)).join("")}
  </section>` : ""}
  <p class="muted small">Quitar a alguien solo lo saca de la lista de jugadores de la noche. Sus partidos, títulos y estadísticas se mantienen.</p>`;
}

// Pop-up shown before the night starts, with the recommended number of games. Nothing is saved until "Empezar".
function modalHtml() {
  if (!pending) return "";
  const rec = recommendedGames(pending.ids.length), per = (rec * 4) / pending.ids.length;
  return `<div class="modal-bg"><div class="modal" role="dialog" aria-modal="true">
    <div class="trophy">⚽</div>
    <h3>Empezar la noche</h3>
    <p>Para que todos jueguen con todos recomendamos</p>
    <div class="bignum">${rec} <span>partidos</span></div>
    <p class="muted small">${pending.ids.length} jugadores · cada uno juega ${per} y descansa ${rec - per}.
      Ustedes eligen las parejas de cada partido, o usan 🎲 Al azar.</p>
    <div class="modal-actions">
      <button class="btn ghost" data-action="start-cancel">Cancelar</button>
      <button class="btn primary" data-action="start-accept">Empezar</button>
    </div>
  </div></div>`;
}

/* ---------- render ---------- */
function render() {
  const vals = {};
  $app.querySelectorAll("input[id], select[id]").forEach(el => (vals[el.id] = el.value));
  const focused = document.activeElement && document.activeElement.id;
  $app.innerHTML = (loading ? `<div class="card empty">Cargando…</div>` : { tonight: viewTonight, history: viewHistory, stats: viewStats, players: viewPlayers }[tab]()) + modalHtml();
  Object.entries(vals).forEach(([id, v]) => { const el = document.getElementById(id); if (el && v !== "") el.value = v; });
  if (focused) document.getElementById(focused)?.focus();
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
  document.getElementById("banner").innerHTML =
    (error ? `<div class="banner err">${esc(error)}</div>` : "") +
    (playersError ? `<div class="banner err">${esc(playersError)}</div>` : "") +
    (!REMOTE ? `<div class="banner">Modo local: los resultados solo se guardan en este dispositivo. Agreguen la URL y la llave de Supabase en config.js para compartirlos con todos.</div>` : "");
}

async function reload() {
  const [n, p] = await Promise.allSettled([db.all(), playersDb.all()]);
  if (n.status === "fulfilled") { nights = n.value.filter(Boolean).sort((a, b) => b.id.localeCompare(a.id)); error = ""; }
  else error = "No se pudo conectar con la base de datos: " + n.reason.message;
  if (p.status === "fulfilled") { players = p.value || []; playersError = ""; }
  else playersError = /players/.test(p.reason.message)
    ? "Falta la tabla de jugadores en Supabase: corran players.sql en el SQL Editor."
    : "No se pudieron cargar los jugadores: " + p.reason.message;
  byId = Object.fromEntries(players.map(x => [x.id, x]));
  loading = false;
  render();
}

// Always re-read the night before changing it, so two phones don't overwrite each other.
async function updateNight(id, fn) {
  const n = (await db.get(id)) || clone(nights.find(x => x.id === id));
  if (!n) throw new Error("Esa noche ya no existe.");
  fn(n);
  await db.save(n);
}

async function withBusy(fn) {
  if (busy) return;
  busy = true; document.body.classList.add("busy");
  try { await fn(); } catch (e) { error = e.message || String(e); render(); }
  finally { busy = false; document.body.classList.remove("busy"); }
}

/* ---------- events ---------- */
const val = id => document.getElementById(id)?.value ?? "";

document.addEventListener("click", e => {
  const b = e.target.closest("[data-action]"); if (!b) return;
  const a = b.dataset.action, id = b.dataset.id;
  const cur = nights.find(n => !n.finished);

  switch (a) {
    case "tab": tab = b.dataset.tab; render(); window.scrollTo(0, 0); return;
    case "refresh": loading = !nights.length; withBusy(reload); return;
    case "toggle": {
      const p = b.dataset.p; draft.off.has(p) ? draft.off.delete(p) : draft.off.add(p);
      render(); return;
    }
    case "ask-start": {
      const ids = activePlayers().filter(p => !draft.off.has(p.id)).map(p => p.id);
      if (ids.length < 4) { alert("Se necesitan al menos 4 jugadores."); return; }
      pending = { ids }; render(); return;
    }
    case "start-cancel": pending = null; render(); return;
    case "start-accept": {
      const p = pending; pending = null;
      return withBusy(async () => {
        await db.save({ id: "n" + Date.now(), date: new Date().toISOString(), format: "rotate", players: p.ids,
          recommended: recommendedGames(p.ids.length), matches: [], finished: false, champions: null });
        await reload(); window.scrollTo(0, 0);
      });
    }
    case "remove-player": {
      if (!confirm(`¿Quitar a ${byId[id]?.name} de la lista de jugadores?`)) return;
      return withBusy(async () => { await playersDb.setActive(id, false); draft.off.delete(id); await reload(); });
    }
    case "restore-player": {
      const p = byId[id];
      if (activePlayers().some(x => x.name.toLowerCase() === p.name.toLowerCase())) { alert(`Ya hay un ${p.name} en la lista.`); return; }
      return withBusy(async () => { await playersDb.setActive(id, true); await reload(); });
    }
    case "edit": editing.add(id); render(); return;
    case "cancel-edit": editing.delete(id); render(); return;
    case "save-match": {
      const hs = val("hg-" + id).trim(), as = val("ag-" + id).trim();
      const hg = Number(hs), ag = Number(as);
      if (hs === "" || as === "" || !Number.isInteger(hg) || !Number.isInteger(ag) || hg < 0 || ag < 0) {
        alert("Ingresen los dos marcadores (números enteros)."); return;
      }
      return withBusy(async () => {
        await updateNight(cur.id, n => { const m = n.matches.find(x => x.id === id); if (m) { m.hg = hg; m.ag = ag; } });
        editing.delete(id);
        ["hg-", "ag-"].forEach(p => { const el = document.getElementById(p + id); if (el) el.value = ""; });
        await reload();
      });
    }
    case "remove-match": return withBusy(async () => {
      await updateNight(cur.id, n => { n.matches = n.matches.filter(m => m.id !== id); }); await reload();
    });
    case "random-match": {
      const pick = suggestMatch(cur);
      if (!pick) { alert("No hay otra combinación sin repetir las parejas del partido anterior."); return; }
      const [[a1, a2], [b1, b2]] = pick;
      Object.entries({ xa1: a1, xa2: a2, xb1: b1, xb2: b2 }).forEach(([k, v]) => (document.getElementById(k).value = v));
      return;
    }
    case "add-match": {
      const home = [val("xa1"), val("xa2")], away = [val("xb1"), val("xb2")];
      if ([...home, ...away].some(x => !x)) { alert("Elijan los 4 jugadores del partido."); return; }
      if (new Set([...home, ...away]).size < 4) { alert("Elijan 4 jugadores diferentes."); return; }
      const last = lastMatch(cur);
      const repeated = last ? [home, away].filter(c => sides(cur, last).some(s2 => pairKey(s2) === pairKey(c))) : [];
      if (repeated.length && !confirm(repeated.length > 1
        ? `Las parejas ${repeated.map(sideName).join(" y ")} ya jugaron en el partido anterior. ¿Agregar igual?`
        : `La pareja ${sideName(repeated[0])} ya jugó en el partido anterior. ¿Agregar igual?`)) return;
      return withBusy(async () => {
        await updateNight(cur.id, n => n.matches.push({ id: "m" + Date.now().toString(36), home, away, hg: null, ag: null }));
        ["xa1", "xa2", "xb1", "xb2"].forEach(k => (document.getElementById(k).value = ""));
        await reload();
      });
    }
    case "finish": {
      const rows = standings(cur);
      if (!rows.some(r => r.P)) { alert("¡Primero jueguen al menos un partido!"); return; }
      const left = cur.matches.filter(m => !played(m)).length;
      if (left && !confirm(`Falta${left > 1 ? "n" : ""} ${plural(left, "partido", "partidos")} por jugar. ¿Terminar de todos modos?`)) return;
      const top = rows.filter(r => sameRank(r, rows[0]));
      const topNames = top.map(r => (isLegacy(cur) ? teamName(r.team) : pname(r.id))).join(" y ");
      if (top.length > 1 && !confirm(`¡Empate en el primer lugar entre ${topNames}! Aceptar para compartir el título, o Cancelar para agregar un partido de desempate.`)) {
        document.getElementById("newmatch")?.scrollIntoView({ behavior: "smooth" }); return;
      }
      return withBusy(async () => {
        await updateNight(cur.id, n => { n.finished = true; n.finishedAt = new Date().toISOString(); n.champions = top.map(r => (isLegacy(n) ? r.team.id : r.id)); });
        editing.clear(); await reload(); window.scrollTo(0, 0);
      });
    }
    case "reopen": {
      if (cur) { alert("Primero terminen o cancelen la noche actual."); return; }
      return withBusy(async () => {
        await updateNight(id, n => { n.finished = false; n.champions = null; });
        tab = "tonight"; await reload();
      });
    }
    case "delete": {
      if (!confirm("¿Borrar esta noche y todos sus resultados? No se puede deshacer.")) return;
      return withBusy(async () => { await db.remove(id); await reload(); });
    }
    case "backup": {
      const blob = new Blob([JSON.stringify({ players, nights }, null, 2)], { type: "application/json" });
      const link = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(blob), download: `respaldo-noches-fifa-fafa-${new Date().toISOString().slice(0, 10)}.json`,
      });
      document.body.appendChild(link); link.click(); link.remove();
      return;
    }
  }
});

document.addEventListener("submit", e => {
  e.preventDefault();
  if (e.target.dataset.form !== "player") return;
  const input = document.getElementById("newplayer"), name = input.value.trim().replace(/\s+/g, " ");
  if (!name) return;
  const same = players.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (same && same.active) { alert(`${same.name} ya está en la lista.`); return; }
  withBusy(async () => {
    if (same) await playersDb.setActive(same.id, true); // was removed before: bring them back
    else await playersDb.add(name);
    input.value = ""; await reload();
  });
});

// Keep everyone's phone in sync: refresh when the page comes back into view, and every 20s while idle.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && REMOTE && !busy && !pending) reload(); });
setInterval(() => {
  const typing = ["INPUT", "SELECT"].includes(document.activeElement?.tagName);
  if (REMOTE && document.visibilityState === "visible" && !typing && !busy && !pending) reload();
}, 20000);

render();
reload();
