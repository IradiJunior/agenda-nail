"use strict";
/* Painel do dono — página separada (dono.html), fora do programa das designers.
   Só a chave pública (publishable) fica aqui. A proteção de verdade é o RLS
   no banco (suporte-e-painel.sql): só o e-mail do dono lê designers para os
   números e as mensagens de suporte. Nenhuma tela daqui lê clientes,
   agendamentos ou atendimentos de nenhuma designer. */

const SUPABASE_URL = "https://gwynrmkoscndlnyhyryb.supabase.co";
const SUPABASE_KEY = "sb_publishable_xc7juckXWpQhHIM4jPYciA_XT19m0Zd";
const SESSION_KEY = "agenda-nail-session";
const OWNER_EMAIL = "junior.vixx@gmail.com";

const state = { session: null, user: null, loginError: "", redirectError: false };

function $(sel, root) { return (root || document).querySelector(sel); }
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function pad(n) { return String(n).padStart(2, "0"); }
function fmtTime(d) { const x = new Date(d); return pad(x.getHours()) + ":" + pad(x.getMinutes()); }
function fmtDate(d) {
  return new Date(d).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" });
}
function isOwnerEmail(email) {
  return String(email || "").trim().toLowerCase() === OWNER_EMAIL;
}
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg;
  $("#toast-root").appendChild(t);
  setTimeout(() => t.remove(), 4200);
}
function friendlyError(err) {
  const m = String((err && err.message) || err || "");
  if (/suporte_mensagens|PGRST205|42P01|relation .* does not exist|Could not find the table/i.test(m))
    return "O suporte ainda não foi ativado no servidor. Rode uma vez o arquivo suporte-e-painel.sql no SQL Editor do Supabase e abra o painel de novo.";
  if (/permission denied|42501/i.test(m))
    return "O banco ainda não liberou as tabelas. Rode uma vez o arquivo suporte-e-painel.sql no SQL Editor do Supabase.";
  if (/JWT|token|401|403/i.test(m))
    return "Sua sessão expirou. Entre de novo com o Google.";
  if (/Failed to fetch|NetworkError/i.test(m))
    return "Sem conexão com o servidor agora. Confira a internet e tente de novo.";
  return m || "Algo não deu certo. Tente de novo.";
}

/* ---------------- sessão / Auth (mesmo fluxo do programa) ---------------- */
function saveSession(s) {
  state.session = s;
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch (e) { return null; }
}
function pageUrl() { return location.origin + location.pathname; }
function captureAuthRedirect() {
  if (!location.hash || location.hash.length < 2) return;
  const p = new URLSearchParams(location.hash.slice(1));
  const access = p.get("access_token");
  const errDesc = p.get("error_description") || p.get("error");
  if (access) {
    saveSession({
      access_token: access,
      refresh_token: p.get("refresh_token") || "",
      expires_at: Date.now() + Number(p.get("expires_in") || 3600) * 1000,
    });
  } else if (errDesc) {
    const msg = decodeURIComponent(errDesc.replace(/\+/g, " "));
    state.loginError = msg;
    if (/redirect/i.test(msg)) state.redirectError = true;
  }
  history.replaceState(null, "", location.pathname + location.search);
}
async function refreshSession() {
  const s = state.session;
  if (!s || !s.refresh_token) return false;
  try {
    const r = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: s.refresh_token }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) return false;
    saveSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token || s.refresh_token,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    });
    return true;
  } catch (e) { return false; }
}
async function ensureFreshSession() {
  if (!state.session) return false;
  if (state.session.expires_at && state.session.expires_at - Date.now() > 60000) return true;
  return refreshSession();
}
function signInWithGoogle() {
  const url = SUPABASE_URL + "/auth/v1/authorize?provider=google&redirect_to=" +
    encodeURIComponent(pageUrl());
  location.href = url;
}
async function signOut() {
  try {
    if (state.session) {
      await fetch(SUPABASE_URL + "/auth/v1/logout", {
        method: "POST",
        headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + state.session.access_token },
      });
    }
  } catch (e) { /* sair localmente mesmo sem rede */ }
  saveSession(null);
  state.user = null;
  renderLogin();
}
async function fetchUser() {
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + state.session.access_token },
  });
  if (!r.ok) throw new Error("JWT inválido");
  return r.json();
}
async function api(path, opts) {
  opts = opts || {};
  if (!(await ensureFreshSession())) throw new Error("JWT expirado");
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    method: opts.method || "GET",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + state.session.access_token,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  if (!r.ok) {
    const msg = (data && (data.message || data.hint || data.code)) || ("HTTP " + r.status);
    throw new Error(msg + (data && data.code ? " (" + data.code + ")" : ""));
  }
  return data;
}
const q = encodeURIComponent;

/* ---------------- números (puro, testável) ---------------- */
function computeStats(designers, mensagens, agora) {
  const ativas = (designers || []).filter((d) => !d.deleted_at);
  const ref = agora || new Date();
  const novasDesde = (dias) => ativas.filter((d) =>
    new Date(d.created_at) >= addDays(startOfDay(ref), -(dias - 1))).length;
  return {
    total: ativas.length,
    hoje: novasDesde(1),
    seteDias: novasDesde(7),
    trintaDias: novasDesde(30),
    basico: ativas.filter((d) => d.plano !== "full").length,
    full: ativas.filter((d) => d.plano === "full").length,
    novas: (mensagens || []).filter((m) => m.status === "nova").length,
  };
}

/* ---------------- telas ---------------- */
function redirectHintHtml() {
  return '<details class="config"' + (state.redirectError ? " open" : "") + ">" +
    "<summary>Primeira vez nesta página? Libere o retorno do login</summary>" +
    "<p>Para o login voltar para cá, adicione este endereço no Supabase em " +
    "<b>Authentication → URL Configuration → Redirect URLs</b>:</p>" +
    "<code>" + esc(pageUrl()) + "</code>" +
    '<button class="btn btn-soft" id="copy-url">Copiar endereço</button></details>';
}
function bindCopyUrl() {
  const b = $("#copy-url");
  if (b) b.onclick = async () => {
    try { await navigator.clipboard.writeText(pageUrl()); toast("Endereço copiado."); }
    catch (e) { toast("Não consegui copiar automaticamente."); }
  };
}
function renderLogin() {
  $("#app").innerHTML =
    '<section class="login"><div class="flower">✿</div>' +
    "<h1>Painel do dono</h1>" +
    '<p class="sub">Área restrita do proprietário. Entre com a sua conta do Google.</p>' +
    (state.loginError ? '<div class="alert bad">' + esc(state.loginError) + "</div>" : "") +
    '<button class="btn btn-google" id="btn-google"><span class="g">G</span>Entrar com o Google</button>' +
    '<p class="note">O login abre na tela do Google e volta para cá sozinho.</p>' +
    redirectHintHtml() + "</section>";
  $("#btn-google").onclick = signInWithGoogle;
  bindCopyUrl();
}
function renderRestricted() {
  $("#app").innerHTML =
    '<section class="login"><div class="flower">✿</div>' +
    "<h1>Acesso restrito</h1>" +
    '<p class="sub">Esta página é só do proprietário do programa. ' +
    "A conta <b>" + esc(state.user.email || "") + "</b> não tem acesso aqui.</p>" +
    '<button class="btn btn-soft" id="sign-out">Sair desta conta</button></section>';
  $("#sign-out").onclick = signOut;
}
const SUPPORT_TYPES = { problema: "Problema", sugestao: "Sugestão", duvida: "Dúvida" };
const SUPPORT_STATUS = { nova: "Nova", lida: "Lida", resolvida: "Resolvida" };
function supportStatusChip(status) {
  const cls = status === "resolvida" ? "ok" : status === "lida" ? "warn" : "salmon";
  return '<span class="chip ' + cls + '">' + esc(SUPPORT_STATUS[status] || status || "Nova") + "</span>";
}
function supportItemHtml(m, whoHtml) {
  return '<div class="card support-item">' +
    '<div class="support-head"><b>' + esc(SUPPORT_TYPES[m.tipo] || m.tipo || "Mensagem") + "</b>" +
    supportStatusChip(m.status) + "</div>" +
    (whoHtml || "") +
    '<p class="support-text">' + esc(m.texto || "") + "</p>" +
    '<p class="small">' + esc(fmtDate(m.created_at)) + " às " + esc(fmtTime(m.created_at)) + "</p></div>";
}
async function renderPanel() {
  $("#app").innerHTML =
    '<header class="top"><h1>Painel do dono</h1>' +
    '<div class="who">' + esc(state.user.email || "") + "</div></header>" +
    '<p class="small">Números do negócio, sem agenda nem clientes de ninguém.</p>' +
    '<div class="row"><button class="btn btn-soft" id="refresh">Atualizar</button>' +
    '<button class="btn btn-ghost" id="sign-out">Sair</button></div>' +
    '<div id="owner-body"><p class="small mt">Carregando...</p></div>';
  $("#refresh").onclick = drawPanel;
  $("#sign-out").onclick = signOut;
  await drawPanel();
}
async function drawPanel() {
  const box = $("#owner-body");
  if (!box) return;
  let designers, mensagens;
  try {
    [designers, mensagens] = await Promise.all([
      api("designers?select=id,nome,email,plano,created_at,updated_at,deleted_at&order=created_at.desc&limit=5000"),
      api("suporte_mensagens?order=created_at.desc&limit=500&select=*"),
    ]);
  } catch (e) {
    box.innerHTML = '<div class="alert bad">' + esc(friendlyError(e)) + "</div>";
    return;
  }
  const st = computeStats(designers, mensagens);
  const porId = {};
  designers.forEach((d) => { porId[d.id] = d; });
  const stat = (valor, rotulo) =>
    '<div class="stat"><b>' + valor + "</b><span>" + rotulo + "</span></div>";
  box.innerHTML =
    '<div class="stats mt">' +
    stat(st.total, "designers cadastradas") +
    stat(st.novas, "mensagens novas") +
    stat(st.hoje, "cadastros hoje") +
    stat(st.seteDias, "cadastros em 7 dias") +
    stat(st.trintaDias, "cadastros em 30 dias") +
    stat(st.basico + " / " + st.full, "Básico / Full") +
    "</div>" +
    '<div class="card mt"><div class="kv"><span>Plano Básico (R$ 19,90)</span><b>' + st.basico + "</b></div>" +
    '<div class="kv"><span>Plano Full (R$ 39,90)</span><b>' + st.full + "</b></div>" +
    '<div class="kv"><span>Uso recente</span><b>ainda não medido</b></div>' +
    '<p class="small mt">Pagamento ainda não ligado: o plano mostra a escolha da designer, ' +
    "não uma compra confirmada. Como o programa é por link, não existe download: " +
    "cadastro é a métrica principal. Uso recente ainda não é medido porque não há " +
    "registro confiável de último acesso; quando houver, aparece aqui sem inventar número.</p></div>" +
    '<h2 class="sec">Suporte e sugestões' + (st.novas ? " (" + st.novas + " novas)" : "") + "</h2>" +
    (mensagens.length ? mensagens.map((m) => {
      const d = porId[m.designer_id] || {};
      const who = '<p class="small">' + esc(d.nome || "Designer") +
        (d.email ? " · " + esc(d.email) : "") + "</p>";
      const actions =
        (m.status === "nova"
          ? '<button class="btn btn-soft" data-sup-status="lida" data-sup-id="' + esc(m.id) + '">Marcar como lida</button>' : "") +
        (m.status !== "resolvida"
          ? '<button class="btn btn-primary" data-sup-status="resolvida" data-sup-id="' + esc(m.id) + '">Resolver</button>' : "");
      return supportItemHtml(m, who) +
        (actions ? '<div class="row support-actions">' + actions + "</div>" : "");
    }).join("") : '<p class="small">Nenhuma mensagem ainda.</p>');
  box.querySelectorAll("[data-sup-status]").forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try {
        const updated = await api("suporte_mensagens?id=eq." + q(b.dataset.supId), {
          method: "PATCH", body: { status: b.dataset.supStatus },
        });
        if (!updated.length) throw new Error("Não consegui atualizar. Atualize e tente de novo.");
        toast(b.dataset.supStatus === "resolvida" ? "Mensagem resolvida." : "Mensagem marcada como lida.");
        await drawPanel();
      } catch (e) {
        toast(friendlyError(e));
        b.disabled = false;
      }
    };
  });
}

async function init() {
  captureAuthRedirect();
  if (!state.session) state.session = loadSession();
  if (!state.session || !(await ensureFreshSession())) { renderLogin(); return; }
  try {
    state.user = await fetchUser();
  } catch (e) {
    saveSession(null);
    renderLogin();
    return;
  }
  if (!isOwnerEmail(state.user.email)) { renderRestricted(); return; }
  await renderPanel();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { isOwnerEmail, computeStats, esc, OWNER_EMAIL };
}
if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", init);
}
