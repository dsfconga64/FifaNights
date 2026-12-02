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
let draft = { off: new Set(), legs: 2, teams: null }; // off = players unticked for tonight
let editing = new Set(), showExtra = false;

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
const teamOf = (n, id) => n.teams.find(t => t.id === id);
const colorOf = (n, id) => COLORS[n.teams.findIndex(t => t.id === id) % COLORS.length];
const dot = c => `<span class="dot" style="--c:${c}"></span>`;
const champNames = n => (n.champions || []).map(id => esc(teamName(teamOf(n, id)))).join(" / ") || "—";
const pct = s => (s.MP ? Math.round((100 * s.W) / s.MP) : 0);

function shuffle(a) {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Random couples, trying not to repeat the couples from the last night.
function makeTeams(players) {
  const last = nights.find(n => n.teams && n.teams.length);
  const lastPairs = new Set(last ? last.teams.map(t => pairKey(t.players)) : []);
  let best = null, bestScore = Infinity;
  for (let i = 0; i < 300 && bestScore > 0; i++) {
    const s = shuffle(players), teams = [];
    for (let k = 0; k < s.length; k += 2) teams.push({ id: "t" + (k / 2 + 1), players: [s[k], s[k + 1]] });
    const score = teams.filter(t => lastPairs.has(pairKey(t.players))).length;
    if (score < bestScore) { best = teams; bestScore = score; }
  }
  return best;
}

// Round robin (circle method). Each "leg" every couple plays every other couple once.
function roundRobin(ids, legs) {
  const arr0 = [...ids]; if (arr0.length % 2) arr0.push(null);
  const n = arr0.length, rounds = [];
  let arr = arr0;
  for (let r = 0; r < n - 1; r++) {
    const round = [];
    for (let i = 0; i < n / 2; i++) { const a = arr[i], b = arr[n - 1 - i]; if (a && b) round.push([a, b]); }
    rounds.push(round);
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  const out = [];
  for (let l = 0; l < legs; l++) rounds.forEach(rd => rd.forEach(([a, b]) => out.push(l % 2 ? [b, a] : [a, b])));
  return out.map(([home, away], i) => ({ id: "m" + (i + 1), home, away, hg: null, ag: null }));
}

function standings(n) {
  const rows = n.teams.map(t => ({ team: t, P: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0, Pts: 0 }));
  const by = Object.fromEntries(rows.map(r => [r.team.id, r]));
  n.matches.filter(played).forEach(m => {
    const h = by[m.home], a = by[m.away]; if (!h || !a) return;
    h.P++; a.P++; h.GF += m.hg; h.GA += m.ag; a.GF += m.ag; a.GA += m.hg;
    if (m.hg > m.ag) { h.W++; a.L++; h.Pts += CONFIG.POINTS_WIN; }
    else if (m.hg < m.ag) { a.W++; h.L++; a.Pts += CONFIG.POINTS_WIN; }
    else { h.D++; a.D++; h.Pts += CONFIG.POINTS_DRAW; a.Pts += CONFIG.POINTS_DRAW; }
  });
  rows.forEach(r => (r.GD = r.GF - r.GA));
  rows.sort((x, y) => y.Pts - x.Pts || y.GD - x.GD || y.GF - x.GF);
  return rows;
}
const sameRank = (a, b) => a.Pts === b.Pts && a.GD === b.GD && a.GF === b.GF;

function tableHtml(n, rows) {
  const anyPlayed = rows.some(r => r.P);
  return `<div class="scroll"><table>
    <tr><th>#</th><th>Pareja</th><th>PJ</th><th>G</th><th>E</th><th>P</th><th>GF</th><th>GC</th><th>DG</th><th>Pts</th></tr>
    ${rows.map((r, i) => `<tr class="${anyPlayed && sameRank(r, rows[0]) ? "lead" : ""}">
      <td>${i + 1}</td><td>${dot(colorOf(n, r.team.id))}${esc(teamName(r.team))}</td>
      <td>${r.P}</td><td>${r.W}</td><td>${r.D}</td><td>${r.L}</td><td>${r.GF}</td><td>${r.GA}</td>
      <td>${r.GD > 0 ? "+" : ""}${r.GD}</td><td class="pts">${r.Pts}</td></tr>`).join("")}
  </table></div>`;
}

/* ---------- views ---------- */
function viewSetup() {
  const all = activePlayers();
  const sel = all.filter(p => !draft.off.has(p.id));
  const ok = sel.length >= 4 && sel.length % 2 === 0;
  const last = nights.find(n => n.finished);
  const nMatches = draft.teams ? roundRobin(draft.teams.map(t => t.id), draft.legs).length : 0;
  return `
  ${last ? `<div class="card champ"><div class="muted small">Campeones actuales · ${fmtDate(last.date)}</div>
     <div class="trophy">🏆</div><b>${champNames(last)}</b></div>` : ""}
  <section class="card">
    <h2>¿Quiénes juegan hoy?</h2>
    ${all.length ? `<div class="chips">${all.map(p => `<button class="chip ${draft.off.has(p.id) ? "" : "on"}" data-action="toggle" data-p="${esc(p.id)}">${esc(p.name)}</button>`).join("")}</div>`
      : `<p class="muted">Todavía no hay jugadores.</p>`}
    <div class="row"><button class="btn small ghost" data-action="tab" data-tab="players">👥 Agregar o quitar jugadores</button></div>
    <p class="muted small">${sel.length} seleccionados${ok ? "" : " · tiene que ser un número par (4, 6, 8…)"}</p>
    <label class="row">Partidos contra cada pareja:
      <select id="legs">${[1, 2, 3, 4].map(n => `<option value="${n}" ${n == draft.legs ? "selected" : ""}>${n}</option>`).join("")}</select>
    </label>
    <button class="btn ${draft.teams ? "" : "primary"} big" data-action="make-teams" ${ok ? "" : "disabled"}>🎲 ${draft.teams ? "Volver a sortear" : "Sortear parejas"}</button>
  </section>
  ${draft.teams ? `<section class="card">
    <h2>Parejas de hoy</h2>
    ${draft.teams.map((t, i) => `<div class="team">${dot(COLORS[i % COLORS.length])}${esc(teamName(t))}</div>`).join("")}
    <p class="muted small">${nMatches} partidos programados · se evita repetir las parejas de la última noche</p>
    <button class="btn primary big" data-action="start">Empezar la noche ⚽</button>
  </section>` : ""}`;
}

function viewNight(n) {
  const rows = standings(n);
  const next = n.matches.find(m => !played(m));
  const left = n.matches.filter(m => !played(m)).length;
  const tName = id => `${dot(colorOf(n, id))}<span>${esc(teamName(teamOf(n, id)))}</span>`;
  let num = 0;
  const matches = n.matches.map(m => {
    const isEdit = !played(m) || editing.has(m.id);
    const label = m.extra ? "Partido extra" : "Partido " + ++num;
    const resting = n.teams.filter(t => t.id !== m.home && t.id !== m.away);
    return `<div class="match ${next && m.id === next.id ? "next" : ""} ${isEdit ? "" : "done"}">
      <div class="mhead"><span>${label}</span>
        ${next && m.id === next.id ? `<span class="tag">SIGUIENTE</span>` : ""}
        ${!played(m) && resting.length ? `<span>· Descansa: ${resting.map(t => esc(teamName(t))).join(", ")}</span>` : ""}
      </div>
      <div class="mrow">
        <span class="tname">${tName(m.home)}</span>
        ${isEdit
          ? `<span class="scorein"><input id="hg-${m.id}" type="number" inputmode="numeric" min="0" max="99" value="${played(m) ? m.hg : ""}">–<input id="ag-${m.id}" type="number" inputmode="numeric" min="0" max="99" value="${played(m) ? m.ag : ""}"></span>`
          : `<span class="score">${m.hg} – ${m.ag}</span>`}
        <span class="tname right">${tName(m.away)}</span>
      </div>
      <div class="mactions">
        ${isEdit
          ? `${m.extra && !played(m) ? `<button class="btn small ghost" data-action="remove-match" data-id="${m.id}">Quitar</button>` : ""}
             ${editing.has(m.id) ? `<button class="btn small ghost" data-action="cancel-edit" data-id="${m.id}">Cancelar</button>` : ""}
             <button class="btn small primary" data-action="save-match" data-id="${m.id}">Guardar marcador</button>`
          : `<button class="btn small ghost" data-action="edit" data-id="${m.id}">Editar</button>`}
      </div>
    </div>`;
  }).join("");

  return `
  <section class="card">
    <h2>Tabla · ${fmtDate(n.date)}</h2>
    ${tableHtml(n, rows)}
    <p class="muted small" style="margin-bottom:0">${left ? `${left} partido${left > 1 ? "s" : ""} por jugar` : "¡Ya se jugaron todos los partidos! Terminen la noche para coronar a los campeones."} · Victoria ${CONFIG.POINTS_WIN} pts, empate ${CONFIG.POINTS_DRAW}</p>
  </section>
  <section class="card">
    <h2>Partidos</h2>
    ${matches}
    ${showExtra ? `<div class="match"><div class="mhead">Agregar partido extra (desempate, revancha…)</div>
      <div class="split">
        <select id="xa">${n.teams.map(t => `<option value="${t.id}">${esc(teamName(t))}</option>`).join("")}</select>
        <span class="muted">vs</span>
        <select id="xb">${n.teams.map((t, i) => `<option value="${t.id}" ${i === 1 ? "selected" : ""}>${esc(teamName(t))}</option>`).join("")}</select>
      </div>
      <div class="mactions"><button class="btn small ghost" data-action="extra-toggle">Cancelar</button><button class="btn small primary" data-action="extra-add">Agregar partido</button></div>
    </div>` : `<button class="btn ghost" style="width:100%" data-action="extra-toggle">+ Partido extra</button>`}
  </section>
  <button class="btn primary big" data-action="finish">🏁 Terminar la noche y coronar campeones</button>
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
        <span class="muted small">${games.length} partidos ▾</span></summary>
      ${tableHtml(n, standings(n))}
      <div style="margin-top:12px">${games.map(m => `<div class="hm"><span>${esc(teamName(teamOf(n, m.home)))}</span><b>${m.hg} – ${m.ag}</b><span>${esc(teamName(teamOf(n, m.away)))}</span></div>`).join("")}</div>
      <div class="row end"><button class="btn small ghost" data-action="reopen" data-id="${n.id}">Reabrir</button>
        <button class="btn small danger" data-action="delete" data-id="${n.id}">Borrar</button></div>
    </details>`;
  }).join("") + `<div class="row end"><button class="btn small ghost" data-action="backup">⬇ Descargar respaldo</button></div>`;
}

function computeStats() {
  const P = {}, C = {};
  const get = (o, k) => (o[k] ??= { key: k, name: o === C ? pairName(k) : pname(k), nights: 0, titles: 0, MP: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0 });
  nights.forEach(n => {
    const champs = new Set(n.finished ? n.champions || [] : []);
    n.teams.forEach(t => {
      const c = get(C, pairKey(t.players)); c.nights++; if (champs.has(t.id)) c.titles++;
      t.players.forEach(p => { const s = get(P, pid(p)); s.nights++; if (champs.has(t.id)) s.titles++; });
    });
    n.matches.filter(played).forEach(m => {
      [[m.home, m.hg, m.ag], [m.away, m.ag, m.hg]].forEach(([tid, gf, ga]) => {
        const t = teamOf(n, tid); if (!t) return;
        const res = gf > ga ? "W" : gf < ga ? "L" : "D";
        [get(C, pairKey(t.players)), ...t.players.map(p => get(P, pid(p)))].forEach(s => { s.MP++; s[res]++; s.GF += gf; s.GA += ga; });
      });
    });
  });
  const sort = a => a.sort((x, y) => y.titles - x.titles || pct(y) - pct(x) || (y.GF - y.GA) - (x.GF - x.GA) || y.MP - x.MP);
  return { players: sort(Object.values(P)), couples: sort(Object.values(C)) };
}

function viewStats() {
  const { players, couples } = computeStats();
  if (!players.length) return `<div class="card empty">Todavía no hay estadísticas.</div>`;
  const gd = s => { const d = s.GF - s.GA; return (d > 0 ? "+" : "") + d; };
  const tbl = (list, label) => `<div class="scroll"><table>
    <tr><th>#</th><th>${label}</th><th>🏆</th><th>Noches</th><th>PJ</th><th>G-E-P</th><th>% Vic.</th><th>DG</th></tr>
    ${list.map((s, i) => `<tr class="${i === 0 && s.titles ? "lead" : ""}"><td>${i + 1}</td><td>${esc(s.name)}</td><td class="pts">${s.titles}</td>
      <td>${s.nights}</td><td>${s.MP}</td><td>${s.W}-${s.D}-${s.L}</td><td>${pct(s)}%</td><td>${gd(s)}</td></tr>`).join("")}
  </table></div>`;
  return `<section class="card"><h2>Jugadores · histórico</h2>${tbl(players, "Jugador")}</section>
          <section class="card"><h2>Parejas · histórico</h2>${tbl(couples, "Pareja")}</section>
          <p class="muted small">Orden: noches ganadas (🏆), luego % de victorias y luego diferencia de goles.</p>`;
}

function viewPlayers() {
  const { players: st } = computeStats();
  const info = id => st.find(x => x.key === id);
  const row = (p, btn) => {
    const s = info(p.id);
    return `<div class="plist"><div><div class="pn">${esc(p.name)}</div>
      <div class="muted small">${s ? `${s.nights} noche${s.nights === 1 ? "" : "s"} · ${s.titles} 🏆` : "Sin partidos todavía"}</div></div>${btn}</div>`;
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
  <p class="muted small">Quitar a alguien solo lo saca de la lista para sortear parejas. Sus partidos, títulos y estadísticas se mantienen.</p>`;
}

/* ---------- render ---------- */
function render() {
  const vals = {};
  $app.querySelectorAll("input[id], select[id]").forEach(el => (vals[el.id] = el.value));
  const focused = document.activeElement && document.activeElement.id;
  $app.innerHTML = loading ? `<div class="card empty">Cargando…</div>` : { tonight: viewTonight, history: viewHistory, stats: viewStats, players: viewPlayers }[tab]();
  Object.entries(vals).forEach(([id, v]) => { const el = document.getElementById(id); if (el && v !== "") el.value = v; });
  if (focused) document.getElementById(focused)?.focus();
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
  document.getElementById("banner").innerHTML =
    (error ? `<div class="banner err">${esc(error)}</div>` : "") +
    (playersError ? `<div class="banner err">${esc(playersError)}</div>` : "") +
    (!REMOTE ? `<div class="banner">Modo local: los resultados solo se guardan en este dispositivo. Agreguen la URL y la llave de Supabase en el CONFIG para compartirlos con todos.</div>` : "");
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
      draft.teams = null; render(); return;
    }
    case "make-teams": {
      const ids = activePlayers().filter(p => !draft.off.has(p.id)).map(p => p.id);
      draft.teams = makeTeams(ids); render(); return;
    }
    case "start": return withBusy(async () => {
      const night = {
        id: "n" + Date.now(), date: new Date().toISOString(), legs: draft.legs,
        teams: draft.teams, matches: roundRobin(draft.teams.map(t => t.id), draft.legs),
        finished: false, champions: null,
      };
      await db.save(night); draft.teams = null; await reload();
    });
    case "remove-player": {
      if (!confirm(`¿Quitar a ${byId[id]?.name} de la lista de jugadores?`)) return;
      return withBusy(async () => { await playersDb.setActive(id, false); draft.off.delete(id); draft.teams = null; await reload(); });
    }
    case "restore-player": {
      const p = byId[id];
      if (activePlayers().some(x => x.name.toLowerCase() === p.name.toLowerCase())) { alert(`Ya hay un ${p.name} en la lista.`); return; }
      return withBusy(async () => { await playersDb.setActive(id, true); draft.teams = null; await reload(); });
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
    case "extra-toggle": showExtra = !showExtra; render(); return;
    case "extra-add": {
      const home = val("xa"), away = val("xb");
      if (home === away) { alert("Escojan dos parejas diferentes."); return; }
      return withBusy(async () => {
        await updateNight(cur.id, n => n.matches.push({ id: "x" + Date.now(), home, away, hg: null, ag: null, extra: true }));
        showExtra = false; await reload();
      });
    }
    case "finish": {
      const rows = standings(cur);
      if (!rows.some(r => r.P)) { alert("¡Primero jueguen al menos un partido!"); return; }
      const left = cur.matches.filter(m => !played(m)).length;
      if (left && !confirm(`Falta${left > 1 ? "n" : ""} ${left} partido${left > 1 ? "s" : ""} por jugar. ¿Terminar de todos modos?`)) return;
      const top = rows.filter(r => sameRank(r, rows[0]));
      if (top.length > 1 && !confirm("¡Hay empate en el primer lugar! Presionen Cancelar para agregar un partido de desempate, o Aceptar para compartir el título.")) {
        showExtra = true; render(); return;
      }
      return withBusy(async () => {
        await updateNight(cur.id, n => { n.finished = true; n.finishedAt = new Date().toISOString(); n.champions = top.map(r => r.team.id); });
        editing.clear(); await reload();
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
      const blob = new Blob([JSON.stringify(nights, null, 2)], { type: "application/json" });
      const link = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(blob), download: `respaldo-noche-fifa-${new Date().toISOString().slice(0, 10)}.json`,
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
    input.value = ""; draft.teams = null; await reload();
  });
});

document.addEventListener("change", e => {
  if (e.target.id === "legs") { draft.legs = Number(e.target.value); render(); }
});

// Keep everyone's phone in sync: refresh when the page comes back into view, and every 20s while idle.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && REMOTE && !busy) reload(); });
setInterval(() => {
  const typing = ["INPUT", "SELECT"].includes(document.activeElement?.tagName);
  if (REMOTE && document.visibilityState === "visible" && !typing && !busy) reload();
}, 20000);

render();
reload();
