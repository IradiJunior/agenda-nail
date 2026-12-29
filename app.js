"use strict";
/* Sua agenda, leve — programa da nail designer (versão hospedável).
   Banco e login: Supabase (REST + Auth direto do navegador).
   Só a chave pública (publishable) fica aqui; ela é feita para o navegador.
   A segurança dos dados é o RLS: cada designer só alcança as próprias linhas.
   Exclusão é sempre soft delete (deleted_at). Nada aqui toca a Google Agenda. */

const SUPABASE_URL = "https://gwynrmkoscndlnyhyryb.supabase.co";
const SUPABASE_KEY = "sb_publishable_xc7juckXWpQhHIM4jPYciA_XT19m0Zd";
const SESSION_KEY = "agenda-nail-session";
const DISMISS_KEY = "agenda-nail-encaixe-dispensados";

const state = {
  session: null, user: null, designer: null, config: null,
  clientes: [], agendamentos: [], atendimentos: [], recusas: [],
  view: "hoje", day: startOfDay(new Date()), search: "", agendaMode: "semana",
  link: { ready: null, liberados: [], pedidos: [], convites: [], convitesReady: null },
  novoConvite: null,
  loading: true, error: "", loginError: "", busy: false,
};

/* ---------------- utilidades ---------------- */
function $(sel, root) { return (root || document).querySelector(sel); }
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function sameDay(a, b) { return startOfDay(a).getTime() === startOfDay(b).getTime(); }
function pad(n) { return String(n).padStart(2, "0"); }
function fmtTime(d) { const x = new Date(d); return pad(x.getHours()) + ":" + pad(x.getMinutes()); }
function fmtDate(d) {
  return new Date(d).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" });
}
function fmtDateLong(d) {
  return new Date(d).toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
}
function fmtMoney(v) {
  return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function firstName(nome) { return String(nome || "").trim().split(/\s+/)[0] || ""; }
function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / 86400000); }
function toast(msg, cls, ms) {
  const t = document.createElement("div");
  t.className = "toast" + (cls ? " " + cls : ""); t.textContent = msg;
  $("#toast-root").appendChild(t);
  setTimeout(() => t.remove(), ms || 4200);
}
/* ---------- parabéns por tempo (só comemora, nunca cobra) ---------- */
function fmtDuracao(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (m < 60) return m + "min";
  const h = Math.floor(m / 60), r = m % 60;
  return r ? h + "h" + pad(r) : h + "h";
}
function normServico(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
}
/* Serviço de um atendimento: o do agendamento ligado; sem ele, a técnica
   gravada no atendimento. */
function servicoDoAtendimento(t, agendamentos) {
  const a = (agendamentos || state.agendamentos).find((x) => x.id === t.agendamento_id);
  return (a && (a.servico || a.tecnica)) || t.tecnica || "";
}
/* Durações reais anteriores da mesma cliente e do mesmo serviço,
   em ordem cronológica. */
function historicoTempo(clienteId, servico, atendimentos, agendamentos, excludeId) {
  const alvo = normServico(servico);
  if (!alvo) return [];
  return (atendimentos || state.atendimentos)
    .filter((t) => t.cliente_id === clienteId && t.id !== excludeId &&
      t.finalizado_em && Number(t.duracao_real_min) > 0 &&
      normServico(servicoDoAtendimento(t, agendamentos)) === alvo)
    .sort((x, y) => new Date(x.finalizado_em || x.iniciado_em) -
      new Date(y.finalizado_em || y.iniciado_em))
    .map((t) => Math.round(Number(t.duracao_real_min)));
}
/* Mensagem de comemoração ao finalizar, ou null. Só comemora: mais
   rápido que a última vez (5+ min) e/ou novo recorde com a cliente
   naquele serviço. Igual ou mais lento: null, sem comparação. */
function celebracaoTempo(clienteNome, servico, duracaoMin, historico) {
  const dur = Math.round(Number(duracaoMin) || 0);
  const hist = (historico || []).filter((v) => Number(v) > 0);
  if (!dur || !hist.length) return null;
  const nome = firstName(clienteNome);
  const ultima = hist[hist.length - 1];
  const ganho = ultima - dur;
  const recorde = dur < Math.min.apply(null, hist);
  if (ganho < 5 && !recorde) return null;
  const serv = String(servico || "atendimento").trim();
  const servMin = serv.charAt(0).toLowerCase() + serv.slice(1);
  let msg = "";
  if (ganho >= 5)
    msg = "🎉 Parabéns! Você fez " + servMin + (nome ? " da " + nome : "") +
      " em " + fmtDuracao(dur) + " — " + ganho + " min mais rápido que da última vez (" +
      fmtDuracao(ultima) + ").";
  if (recorde)
    msg += (msg ? " " : "") + "🏆 Novo recorde" + (nome ? " com a " + nome : "") +
      ": " + fmtDuracao(dur) + "!";
  return msg;
}
/* Evolução de tempo para a ficha: serviço com mais registros da cliente
   (empate: o mais recente), últimas 5 durações em ordem cronológica.
   Null quando há menos de 2 registros. */
function evolucaoTempo(clienteId, atendimentos, agendamentos) {
  const grupos = {};
  (atendimentos || state.atendimentos)
    .filter((t) => t.cliente_id === clienteId && t.finalizado_em &&
      Number(t.duracao_real_min) > 0)
    .forEach((t) => {
      const servico = servicoDoAtendimento(t, agendamentos);
      const chave = normServico(servico);
      if (!chave) return;
      (grupos[chave] = grupos[chave] || { servico, itens: [] }).itens.push(t);
    });
  let melhor = null;
  Object.keys(grupos).forEach((chave) => {
    const g = grupos[chave];
    g.itens.sort((x, y) => new Date(x.finalizado_em || x.iniciado_em) -
      new Date(y.finalizado_em || y.iniciado_em));
    const ultimo = new Date(g.itens[g.itens.length - 1].finalizado_em).getTime();
    if (!melhor || g.itens.length > melhor.itens.length ||
        (g.itens.length === melhor.itens.length && ultimo > melhor.ultimo))
      melhor = { servico: g.servico, itens: g.itens, ultimo };
  });
  if (!melhor || melhor.itens.length < 2) return null;
  return {
    servico: melhor.servico,
    duracoes: melhor.itens.slice(-5)
      .map((t) => Math.round(Number(t.duracao_real_min))),
  };
}
function friendlyError(err) {
  const m = String((err && err.message) || err || "");
  if (/missing OAuth secret|Unsupported provider/i.test(m))
    return "O login com o Google ainda não está completo no servidor: falta salvar a chave secreta do Google no Supabase (Authentication → Sign In / Providers → Google → Client Secret → Save). Avise o dono do programa.";
  if (/convites_agendamento/i.test(m))
    return "O link de uso único ainda não foi ativado no banco. O dono precisa rodar de novo o arquivo link-agendamento.sql no SQL Editor do Supabase.";
  if (/horarios_liberados|pedidos_agendamento|link_token|link_ativo|estudio_nome|servicos/i.test(m))
    return "O link de agendamento ainda não foi ativado no banco. O dono precisa rodar uma vez o arquivo link-agendamento.sql no SQL Editor do Supabase. O resto do programa continua normal.";
  if (/suporte_mensagens|PGRST205|42P01|relation .* does not exist|Could not find the table/i.test(m))
    return "O suporte ainda não foi ativado no servidor. Tente de novo mais tarde. O resto do programa continua normal.";
  if (/permission denied|42501/i.test(m))
    return "O banco ainda não liberou as tabelas para o programa. O dono precisa rodar uma vez o arquivo permissoes-api.sql no SQL Editor do Supabase.";
  if (/23P01|exclusion|overlap|sobrepos/i.test(m))
    return "Esse horário bate com outro atendimento já marcado. Escolha outro horário.";
  if (/23503|foreign key/i.test(m))
    return "Não consegui salvar porque algum dado ligado não foi encontrado. Atualize a tela e tente de novo.";
  if (/JWT|token|401|403/i.test(m))
    return "Sua sessão expirou. Entre de novo com o Google.";
  if (/Failed to fetch|NetworkError/i.test(m))
    return "Sem conexão com o servidor agora. Confira a internet e tente de novo.";
  /* Erro cru do banco/servidor nunca aparece para a designer:
     detalhe técnico só no console. */
  if (/violates|constraint|relation |column |duplicate key|syntax error|invalid input|PGRST|HTTP \d|23\d{3}|22P02|42P01|42501/i.test(m)) {
    console.error("[agenda] erro técnico:", m);
    return "Algo não deu certo aqui. Tenta de novo 💅";
  }
  return m || "Algo não deu certo. Tente de novo.";
}

/* ---------------- sessão / Auth ---------------- */
function saveSession(s) {
  state.session = s;
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch (e) { return null; }
}
function captureAuthRedirect() {
  if (!location.hash || location.hash.length < 2) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  const access = p.get("access_token");
  const errDesc = p.get("error_description") || p.get("error");
  if (access) {
    saveSession({
      access_token: access,
      refresh_token: p.get("refresh_token") || "",
      expires_at: Date.now() + Number(p.get("expires_in") || 3600) * 1000,
    });
    history.replaceState(null, "", location.pathname + location.search);
    return true;
  }
  if (errDesc) {
    state.loginError = friendlyError(new Error(decodeURIComponent(errDesc.replace(/\+/g, " "))));
    history.replaceState(null, "", location.pathname + location.search);
  }
  return false;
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
  const redirectTo = location.origin + location.pathname;
  const url = SUPABASE_URL + "/auth/v1/authorize?provider=google&redirect_to=" +
    encodeURIComponent(redirectTo);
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
  state.user = null; state.designer = null; state.config = null;
  state.clientes = []; state.agendamentos = []; state.atendimentos = []; state.recusas = [];
  state.link = { ready: null, liberados: [], pedidos: [], convites: [], convitesReady: null };
  state.novoConvite = null;
  render();
}
async function fetchUser() {
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + state.session.access_token },
  });
  if (!r.ok) throw new Error("JWT inválido");
  return r.json();
}

/* ---------------- REST (PostgREST) ---------------- */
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

async function loadAll() {
  const uid = state.user.id;
  const [designers, configs, clientes, agendamentos, atendimentos, recusas] = await Promise.all([
    api("designers?id=eq." + q(uid) + "&select=*"),
    api("configuracoes?designer_id=eq." + q(uid) + "&select=*"),
    api("clientes?designer_id=eq." + q(uid) + "&deleted_at=is.null&order=nome.asc&select=*"),
    api("agendamentos?designer_id=eq." + q(uid) + "&deleted_at=is.null&order=inicio.asc&limit=2000&select=*"),
    api("atendimentos?designer_id=eq." + q(uid) + "&deleted_at=is.null&order=iniciado_em.desc&limit=2000&select=*"),
    api("encaixe_recusas?designer_id=eq." + q(uid) + "&deleted_at=is.null&order=created_at.desc&limit=500&select=*"),
  ]);
  state.designer = designers[0] || null;
  state.config = configs[0] || null;
  if (!state.designer) {
    const created = await api("designers", {
      method: "POST",
      body: {
        id: uid,
        nome: (state.user.user_metadata && state.user.user_metadata.full_name) || "",
        email: state.user.email || "",
      },
    });
    state.designer = created[0];
  }
  if (!state.config) {
    const created = await api("configuracoes", { method: "POST", body: { designer_id: uid } });
    state.config = created[0];
  }
  state.clientes = clientes;
  aplicarRetornosPersonalizados();
  state.agendamentos = agendamentos;
  state.atendimentos = atendimentos;
  state.recusas = recusas;
  await syncCalcOnLoad();
  await loadLinkData();
}
/* Link público: carrega separado para não derrubar o programa
   inteiro se o SQL do link ainda não tiver rodado no banco. */
async function loadLinkData() {
  try {
    const uid = state.user.id;
    const [liberados, pedidos] = await Promise.all([
      api("horarios_liberados?designer_id=eq." + q(uid) +
        "&deleted_at=is.null&order=inicio.asc&limit=500&select=*"),
      api("pedidos_agendamento?designer_id=eq." + q(uid) +
        "&deleted_at=is.null&order=created_at.desc&limit=500&select=*"),
    ]);
    state.link = { ready: true, liberados, pedidos, convites: [], convitesReady: null };
    await reativarLinksSePausado();
    await loadConvites();
    await syncLinkProfile();
  } catch (e) {
    state.link = { ready: false, liberados: [], pedidos: [], convites: [], convitesReady: null };
  }
}
/* Não existe mais chave Pausar/Ativar: convite funciona sempre.
   Conta que ficou pausada na versão antiga é reativada sozinha
   ao carregar (a designer pode editar a própria linha), para
   nenhum convite dela ficar morto sem botão para destravar. */
async function reativarLinksSePausado() {
  if (!state.user || !state.designer || state.designer.link_ativo !== false) return;
  try {
    const updated = await api("designers?id=eq." + q(state.user.id),
      { method: "PATCH", body: { link_ativo: true } });
    if (updated[0]) state.designer = updated[0];
    else state.designer.link_ativo = true;
  } catch (e) { /* tenta de novo no próximo carregamento */ }
}
/* Preços e nome do estúdio moram neste aparelho; para a página
   pública enxergar, espelha no banco para a cliente ver. */
async function syncLinkProfile() {
  if (!state.link.ready || !state.user) return;
  try {
    const servicos = servicePrices();
    const atual = (state.config && state.config.servicos) || [];
    if (JSON.stringify(atual) !== JSON.stringify(servicos)) {
      const updated = await api("configuracoes?designer_id=eq." + q(state.user.id),
        { method: "PATCH", body: { servicos } });
      if (updated[0]) state.config = updated[0];
    }
    const estudio = studioProfile().nome || "";
    if (state.designer && (state.designer.estudio_nome || "") !== estudio) {
      const updated = await api("designers?id=eq." + q(state.user.id),
        { method: "PATCH", body: { estudio_nome: estudio } });
      if (updated[0]) state.designer = updated[0];
    }
  } catch (e) { /* espelho é opcional; não trava o programa */ }
}
/* Convites de uso único carregam separados: se o SQL novo ainda
   não rodou, só essa parte avisa; o resto segue normal. */
async function loadConvites() {
  try {
    state.link.convites = await api("convites_agendamento?designer_id=eq." +
      q(state.user.id) + "&order=created_at.desc&limit=30&select=*");
    state.link.convitesReady = true;
  } catch (e) {
    state.link.convites = [];
    state.link.convitesReady = false;
  }
}
function pendingPedidos() {
  return (state.link.pedidos || []).filter((p) =>
    p.status === "pendente" || p.status === "troca_perguntando");
}
function agendarUrl(token) {
  if (!token) return "";
  return location.origin + location.pathname.replace(/[^/]*$/, "") +
    "agendar.html?d=" + encodeURIComponent(token);
}
function conviteUrl(convite) {
  return agendarUrl(convite && convite.token);
}
/* Estado do convite para a lista: aguardando / usado / vencido /
   cancelado. Abrir o link não muda nada: só o envio queima. */
function conviteEstado(c, agora) {
  if (!c) return "cancelado";
  if (c.deleted_at) return "cancelado";
  if (c.usado_em) return "usado";
  if (new Date(c.expira_em) <= (agora || new Date())) return "vencido";
  return "aguardando";
}
function msgConviteWhats(url) {
  return "Oi! 💖 Separei um link para você escolher seu horário:\n" + url +
    "\nEle vale por 24 horas e é de uso único, tá? Depois que você " +
    "enviar o pedido, ele fecha. 💅";
}
async function reload() {
  try { await loadAll(); state.error = ""; }
  catch (e) { state.error = friendlyError(e); }
  render();
}

/* ---------------- consultas locais ---------------- */
function clienteById(id) { return state.clientes.find((c) => c.id === id) || null; }
/* Só estes aparecem nas telas de agenda (semana, mês, dia, Hoje,
   contadores). Desmarcou/faltou/remarcar e soft-deleted somem da
   grade — o horário vago continua existindo por dentro para a
   sugestão de encaixe (openSlots), mas não vira bloco. Finalizado
   continua visível como feito. */
function visibleAppt(a) {
  return !a.deleted_at &&
    ["agendado", "confirmado", "finalizado"].includes(a.status);
}
function apptsOfDay(day) {
  return state.agendamentos
    .filter((a) => visibleAppt(a) && sameDay(a.inicio, day))
    .sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
}
function activeAppts() {
  return state.agendamentos.filter((a) =>
    !a.deleted_at && ["agendado", "confirmado"].includes(a.status));
}
function futureApptOf(clienteId) {
  const now = Date.now();
  return activeAppts()
    .filter((a) => a.cliente_id === clienteId && new Date(a.inicio).getTime() > now)
    .sort((a, b) => new Date(a.inicio) - new Date(b.inicio))[0] || null;
}
function lastVisit(cliente) {
  if (cliente.ultima_visita_em) return new Date(cliente.ultima_visita_em);
  const done = state.atendimentos.find((t) => t.cliente_id === cliente.id && t.finalizado_em);
  return done ? new Date(done.finalizado_em) : null;
}
function openAtendimento(agendamentoId) {
  return state.atendimentos.find(
    (t) => t.agendamento_id === agendamentoId && !t.finalizado_em) || null;
}
function durationOf(cliente) {
  return (cliente && cliente.duracao_media_min) || 120;
}
function workWindow(day) {
  const cfg = state.config || {};
  const [hi, mi] = String(cfg.horario_inicio || "08:00").split(":").map(Number);
  const [hf, mf] = String(cfg.horario_fim || "19:00").split(":").map(Number);
  const start = new Date(day); start.setHours(hi, mi || 0, 0, 0);
  const end = new Date(day); end.setHours(hf, mf || 0, 0, 0);
  return { start, end };
}
function isWorkDay(day) {
  const dias = (state.config && state.config.dias_trabalho) || [1, 2, 3, 4, 5, 6];
  return dias.includes(day.getDay());
}
/* Horários livres reais de um dia para uma duração (min), respeitando
   atendimentos ativos e o respiro entre eles. Passo de 30 min. */
/* Respiro configurado; sem configuração, 10 min (mesmo padrão do
   banco). Zero explícito é respeitado. Fonte única para todas as
   validações de horário. */
function respiroMin() {
  const v = state.config && state.config.respiro_min;
  return v == null ? 10 : v;
}
function freeTimes(day, durMin, ignoreApptId) {
  const { start, end } = workWindow(day);
  const respiro = respiroMin();
  const busy = activeAppts()
    .filter((a) => sameDay(a.inicio, day) && a.id !== ignoreApptId)
    .map((a) => [new Date(a.inicio).getTime(), new Date(a.fim).getTime()]);
  const out = [];
  const now = Date.now();
  for (let t = start.getTime(); t + durMin * 60000 <= end.getTime(); t += 30 * 60000) {
    if (sameDay(day, new Date()) && t < now) continue;
    const fim = t + durMin * 60000;
    const clash = busy.some(([bi, bf]) => t < bf + respiro * 60000 && fim + respiro * 60000 > bi);
    if (!clash) out.push(new Date(t));
  }
  return out;
}

/* Fora do expediente NÃO bloqueia o agendamento manual: só avisa e
   pede confirmação. Conflito com outra cliente é outra coisa e
   continua bloqueando (slotFits). Link público não usa isto: lá só
   valem os períodos liberados. */
function foraDoExpediente(inicio, fim) {
  const { start, end } = workWindow(inicio);
  if (!isWorkDay(inicio)) return "folga";
  if (inicio < start) return "antes";
  if (inicio >= end) return "depois";
  if (fim > end) return "termina-depois";
  return null;
}
function avisoForaExpediente(inicio, fim) {
  const tipo = foraDoExpediente(inicio, fim);
  if (!tipo) return "";
  const { start, end } = workWindow(inicio);
  const faixa = fmtTime(start) + " às " + fmtTime(end);
  if (tipo === "folga")
    return "Este dia está fora dos seus dias de atendimento (" + faixa +
      "). Quer continuar mesmo assim?";
  if (tipo === "antes")
    return "Este horário está antes do seu expediente (" + faixa +
      "). Quer continuar mesmo assim?";
  if (tipo === "depois")
    return "Este horário está depois do seu expediente (" + faixa +
      "). Quer continuar mesmo assim?";
  return "Este atendimento termina depois do seu expediente (" + faixa +
    "). Quer continuar mesmo assim?";
}
function slotFits(inicio, fim, ignoreApptId) {
  return !activeAppts().some((a) =>
    a.id !== ignoreApptId &&
    new Date(a.inicio) < fim && inicio < new Date(a.fim));
}

/* ---------------- mensagens prontas (editáveis, com emoji) ---------------- */
function msgRetorno7(cliente, appt) {
  return "Oi, " + firstName(cliente.nome) + "! 💅 Semana que vem já é sua manutenção, " +
    fmtDate(appt.inicio) + " às " + fmtTime(appt.inicio) +
    ". Quer que eu deixe esse horário reservado pra você? 🌸";
}
function msgConfirmacao1(cliente, appt) {
  return "Oi, " + firstName(cliente.nome) + "! 💅 Passando pra confirmar seu horário " +
    (sameDay(appt.inicio, addDays(new Date(), 1)) ? "amanhã" : fmtDate(appt.inicio)) +
    " às " + fmtTime(appt.inicio) + ". Te espero! 🌸";
}
function msgRetornoMarcado(cliente, appt) {
  return "Oi, " + firstName(cliente.nome) + "! 💅 Sua manutenção ficou marcada para " +
    fmtDate(appt.inicio) + " às " + fmtTime(appt.inicio) +
    ". Qualquer coisa me avisa por aqui. Até lá! 🌸";
}
function msgAniversario(cliente) {
  return "Oi, " + firstName(cliente.nome) + "! 🎂 Hoje é seu dia e eu não podia deixar passar em branco. " +
    "Feliz aniversário! Que seu novo ano seja tão lindo quanto você merece. " +
    "Obrigada por confiar suas unhas a mim 💅🌸";
}
function msgAnoCliente(cliente, anos) {
  return "Oi, " + firstName(cliente.nome) + "! 💅 Hoje faz " +
    (anos === 1 ? "um ano" : anos + " anos") +
    " que você faz as unhas comigo, sabia? Queria te agradecer pela confiança de todo esse tempo. " +
    "Cliente assim a gente guarda no coração 🌸";
}
function msgSumida(cliente, dias) {
  if (dias >= 60)
    return "Oi, " + firstName(cliente.nome) + "! 💅 Senti sua falta por aqui. " +
      "Faz um tempinho que a gente não se vê e suas unhas merecem esse cuidado. " +
      "Quer que eu veja um horário bom pra você essa semana? 🌸";
  return "Oi, " + firstName(cliente.nome) + "! 💅 Já deu o tempo da sua manutenção e lembrei de você. " +
    "Quer que eu deixe um horário reservado essa semana? 🌸";
}
function msgEncaixe(cliente, inicio, motivo) {
  return "Oi, " + firstName(cliente.nome) + "! 💅 Abriu um horário " + fmtDate(inicio) +
    " às " + fmtTime(inicio) + " e pensei em você primeiro" +
    (motivo ? ", " + motivo : "") + ". Quer aproveitar? 🌸";
}
function msgReparo(cliente, naGarantia, preco, inicio) {
  const quando = inicio ? " Consigo te encaixar " + fmtDate(inicio) + " às " + fmtTime(inicio) + "." : "";
  if (naGarantia)
    return "Oi, " + firstName(cliente.nome) + "! 💅 Que pena que quebrou. " +
      "Você ainda está na garantia, então o reparo não tem custo." + quando + " Pode ser? 🌸";
  return "Oi, " + firstName(cliente.nome) + "! 💅 Que pena que quebrou. " +
    "Como já passou da garantia, o reparo fica " + fmtMoney(preco) + "." + quando + " Pode ser? 🌸";
}
function msgRemarcar(cliente, opcoes) {
  const lista = opcoes.map((d) => fmtDate(d) + " às " + fmtTime(d)).join(", ");
  return "Oi, " + firstName(cliente.nome) + "! 💅 Sem problema remarcar. " +
    "Consigo te atender: " + lista + ". Qual fica melhor pra você? 🌸";
}
function fmtHoraTroca(d) {
  const x = new Date(d);
  return x.getMinutes() ? x.getHours() + "h" + pad(x.getMinutes()) : x.getHours() + "h";
}
function fmtQuandoTroca(d, comArtigo) {
  // Dia da semana + dia do mês, sempre explícito para não confundir
  // (nada de "hoje"/"amanhã"): "na terça, dia 29, às 8h" /
  // "segunda, dia 28, às 17h30".
  const x = new Date(d);
  const dia = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"][x.getDay()];
  const artigo = comArtigo ? (x.getDay() === 0 || x.getDay() === 6 ? "no " : "na ") : "";
  return artigo + dia + ", dia " + x.getDate() + ", às " + fmtHoraTroca(x);
}
function msgTroca(cliente, alvo, opcoes) {
  // Texto carinhoso + opções uma embaixo da outra: no máximo 2,
  // exibidas em ordem cronológica. Se a sugestão é para depois do
  // horário original (atraso sugerido, regra de 28/12/2026), a
  // pergunta é de troca, nunca "adiantar".
  const duas = (opcoes || []).slice(0, 2).sort((a, b) => a - b);
  const original = new Date(alvo.inicio).getTime();
  const posterior = duas.some((d) => new Date(d).getTime() > original);
  return "Oi, " + firstName(cliente.nome) + "! 💅\n" +
    "Surgiu uma cliente que precisa muito do seu horário " +
    fmtQuandoTroca(alvo.inicio, true) + ".\n" +
    (posterior
      ? "Você conseguiria trocar para algum destes horários?\n"
      : "Você conseguiria adiantar para algum destes horários?\n") +
    duas.map((d) => "• " + fmtQuandoTroca(d)).join("\n") + "\n\n" +
    "Se nenhum funcionar pra você, tudo bem — seu horário continua seu, " +
    "mantemos ele normalmente. 🌸";
}

/* ---------------- modal / toast de ação ---------------- */
function openModal(html) {
  $("#modal-root").innerHTML =
    '<div class="modal-back" id="modal-back"><div class="modal" role="dialog" aria-modal="true">' +
    '<button class="close" id="modal-close" aria-label="Fechar">✕</button>' + html + "</div></div>";
  $("#modal-close").onclick = closeModal;
  $("#modal-back").addEventListener("click", (e) => { if (e.target.id === "modal-back") closeModal(); });
}
function closeModal() { $("#modal-root").innerHTML = ""; }
async function act(fn, okMsg, errMsg) {
  if (state.busy) return;
  state.busy = true;
  try {
    await fn();
    if (okMsg) toast(okMsg);
    await reload();
  } catch (e) {
    console.error("[agenda]", e);
    toast(errMsg || friendlyError(e));
  } finally { state.busy = false; }
}
/* Mensagem pronta e editável. O botão abre a conversa no WhatsApp com o
   texto preenchido; quem envia é a designer, tocando em enviar por lá. */
function openMessage(title, cliente, text, onRegistered, extraButtonsHtml) {
  const hasPhone = Boolean(whatsappLink(cliente, text));
  openModal(
    "<h2>" + esc(title) + "</h2>" +
    '<p class="sub">Mensagem pronta e editável para ' + esc(cliente.nome) +
    ". Confira, edite se quiser e abra o WhatsApp dela.</p>" +
    '<textarea class="f" id="msg-text">' + esc(text) + "</textarea>" +
    (hasPhone
      ? '<div class="row"><button class="btn btn-primary" id="msg-wa">Abrir WhatsApp com esta mensagem</button></div>'
      : '<p class="small mt">Esta cliente ainda não tem WhatsApp cadastrado. ' +
        "Copie a mensagem para colar na conversa dela, ou cadastre o número aqui:</p>" +
        '<div class="grid2"><div><label class="f">WhatsApp da cliente</label>' +
        '<input class="f" id="msg-phone" type="tel" inputmode="tel" placeholder="(27) 99999-9999"></div>' +
        '<div><label class="f">&nbsp;</label>' +
        '<button class="btn btn-soft" id="msg-phone-save">Salvar número</button></div></div>') +
    '<div class="row"><button class="btn btn-soft" id="msg-copy">Copiar mensagem para o WhatsApp</button></div>' +
    '<div class="row"><button class="btn btn-soft" id="msg-send">Já enviei — registrar</button></div>' +
    (extraButtonsHtml || "") +
    '<p class="small mt">O programa não envia sozinho: ele abre a conversa com o texto pronto ' +
    "e você toca em enviar no WhatsApp.</p>"
  );
  const waBtn = $("#msg-wa");
  if (waBtn) waBtn.onclick = () => {
    const link = whatsappLink(cliente, $("#msg-text").value);
    const opened = link && window.open(link, "_blank", "noopener");
    if (!opened) toast("O navegador bloqueou a abertura. Toque de novo ou copie a mensagem.");
  };
  const phoneSave = $("#msg-phone-save");
  if (phoneSave) phoneSave.onclick = () => act(async () => {
    const digits = $("#msg-phone").value.replace(/\D/g, "");
    const local = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
    if (local.length < 10 || local.length > 11)
      throw new Error("Confira o número: precisa do DDD + número, ex. (27) 99999-9999.");
    const updated = await api("clientes?id=eq." + q(cliente.id), {
      method: "PATCH", body: { whatsapp: local },
    });
    cliente.whatsapp = local;
    const inState = clienteById(cliente.id);
    if (inState) inState.whatsapp = local;
    if (!updated.length) throw new Error("Não consegui salvar o número. Atualize a tela e tente de novo.");
    openMessage(title, cliente, $("#msg-text").value, onRegistered, extraButtonsHtml);
  }, "WhatsApp salvo. Agora dá para abrir a conversa direto.");
  $("#msg-copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#msg-text").value);
      toast("Mensagem copiada. Cole na conversa dela no WhatsApp.");
    } catch (e) { toast("Não consegui copiar. Selecione o texto e copie manualmente."); }
  };
  $("#msg-send").onclick = () => act(async () => {
    if (onRegistered) await onRegistered($("#msg-text").value);
    closeModal();
  }, "Envio registrado.");
}

/* ---------------- encaixe inteligente ---------------- */
function dismissedSlots() {
  try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]"); } catch (e) { return []; }
}
function dismissSlot(id) {
  const list = dismissedSlots(); list.push(id);
  localStorage.setItem(DISMISS_KEY, JSON.stringify(list.slice(-100)));
}
function usualPattern(clienteId) {
  const past = state.agendamentos.filter((a) =>
    a.cliente_id === clienteId && ["finalizado", "agendado", "confirmado"].includes(a.status));
  if (!past.length) return null;
  const byDay = {};
  past.forEach((a) => {
    const d = new Date(a.inicio).getDay();
    byDay[d] = (byDay[d] || 0) + 1;
  });
  const bestDay = Number(Object.entries(byDay).sort((a, b) => b[1] - a[1])[0][0]);
  return { day: bestDay };
}
function encaixeCandidates(vago) {
  const inicio = new Date(vago.inicio), fim = new Date(vago.fim);
  const gapMin = Math.round((fim - inicio) / 60000);
  const refusedHere = new Set(state.recusas
    .filter((r) => r.agendamento_vago_id === vago.id).map((r) => r.cliente_id));
  const refusalCount = {};
  state.recusas.forEach((r) => { refusalCount[r.cliente_id] = (refusalCount[r.cliente_id] || 0) + 1; });
  return state.clientes
    .filter((c) => c.id !== vago.cliente_id && !refusedHere.has(c.id))
    .filter((c) => durationOf(c) <= gapMin)
    .map((c) => {
      let score = 0; const motivos = [];
      const pattern = usualPattern(c.id);
      if (pattern && pattern.day === inicio.getDay()) {
        score += 40; motivos.push("é o dia que você costuma vir");
      }
      const lv = lastVisit(c);
      if (lv) {
        const due = addDays(lv, c.retorno_intervalo_dias || 21);
        const diff = daysBetween(inicio, due);
        if (diff >= -7 && diff <= 10) { score += 35; motivos.push("sua manutenção já está chegando"); }
        else if (diff < -7) { score += 20; motivos.push("sua manutenção já venceu"); }
      }
      const future = futureApptOf(c.id);
      if (future && pattern && new Date(future.inicio).getDay() !== pattern.day &&
          inicio.getDay() === pattern.day) {
        score += 30; motivos.push("você volta para o seu dia de costume");
      }
      if (!future) score += 10;
      score -= (refusalCount[c.id] || 0) * 8;
      return { cliente: c, score, motivo: motivos[0] || "", future };
    })
    .sort((a, b) => b.score - a.score);
}
function openSlots() {
  const dismissed = new Set(dismissedSlots());
  const now = Date.now();
  return state.agendamentos.filter((a) =>
    !a.deleted_at && clienteById(a.cliente_id) &&
    ["desmarcou", "faltou"].includes(a.status) &&
    new Date(a.fim).getTime() > now && !dismissed.has(a.id))
    .sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
}

/* ---------------- perfil da designer / estúdio ----------------
   Foto e nome vêm da conta Google; nome do estúdio e logo ficam
   guardados neste aparelho (por conta) até ganharem coluna própria. */
function profilePhotoUrl() {
  const meta = (state.user && state.user.user_metadata) || {};
  return meta.avatar_url || meta.picture || "";
}
function designerName() {
  const meta = (state.user && state.user.user_metadata) || {};
  return (state.designer && state.designer.nome) || meta.full_name || meta.name || "";
}
function initialsOf(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "✿";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
function studioKey() { return "agenda-leve-studio:" + ((state.user && state.user.id) || "anon"); }
function studioProfile() {
  try { return JSON.parse(localStorage.getItem(studioKey()) || "{}") || {}; }
  catch (e) { return {}; }
}
function saveStudioProfile(patch) {
  const next = Object.assign({}, studioProfile(), patch);
  try { localStorage.setItem(studioKey(), JSON.stringify(next)); return true; }
  catch (e) { return false; }
}
function avatarHtml(sizeClass) {
  const studio = studioProfile();
  const img = studio.logo || profilePhotoUrl();
  if (img) return '<img class="avatar ' + (sizeClass || "") + '" src="' + esc(img) +
    '" alt="" referrerpolicy="no-referrer">';
  return '<span class="avatar avatar-initials ' + (sizeClass || "") + '">' +
    esc(initialsOf(designerName())) + "</span>";
}

/* Tabela de preços da designer (por enquanto neste aparelho, como a logo). */
const DEFAULT_SERVICES = [
  { nome: "Manutenção fibra", preco: 180, duracao: 120 },
  { nome: "Alongamento em gel", preco: 250, duracao: 150 },
  { nome: "Banho de gel", preco: 200, duracao: 120 },
  { nome: "Blindagem", preco: 180, duracao: 90 },
  { nome: "Esmaltação em gel", preco: 120, duracao: 90 },
];
function pricesKey() { return "agenda-leve-precos:" + ((state.user && state.user.id) || "anon"); }
function servicePrices() {
  try {
    const saved = JSON.parse(localStorage.getItem(pricesKey()) || "null");
    if (Array.isArray(saved) && saved.length) return saved;
  } catch (e) { /* usa o padrão */ }
  return DEFAULT_SERVICES.map((x) => Object.assign({}, x));
}
function saveServicePrices(list) {
  try { localStorage.setItem(pricesKey(), JSON.stringify(list)); return true; }
  catch (e) { return false; }
}
function priceForService(nome) {
  const n = String(nome || "").trim().toLowerCase();
  if (!n) return null;
  return servicePrices().find((x) => x.nome.trim().toLowerCase() === n) || null;
}

/* Calculadora de preço + Meus materiais.
   Sem "meta de ganho por hora": era um número abstrato que ela
   não sabia preencher e gerava veredito falso. Mostra o ganho
   por hora REAL de cada serviço; a meta opcional é concreta:
   "quanto você quer tirar por mês?".
   Materiais: catálogo simples (sem estoque/validade). Consumível
   rende X clientes; equipamento dura X meses e o valor é dividido
   pelos atendimentos do período, nunca entra inteiro numa cliente.
   Guarda no banco em configuracoes.mensagens.calculadora (jsonb,
   sem SQL novo, mesmo padrão das sumidas) e neste aparelho. */
const MATERIAL_SUGESTOES = [
  { nome: "Gel construtor", tipo: "uso" }, { nome: "Gel base / base coat", tipo: "uso" },
  { nome: "Top coat", tipo: "uso" }, { nome: "Primer / desidratador", tipo: "uso" },
  { nome: "Prep", tipo: "uso" }, { nome: "Lixa", tipo: "uso" },
  { nome: "Broca", tipo: "uso" }, { nome: "Molde", tipo: "uso" },
  { nome: "Tips", tipo: "uso" }, { nome: "Fibra de vidro", tipo: "uso" },
  { nome: "Esmalte em gel", tipo: "uso" }, { nome: "Removedor / acetona", tipo: "uso" },
  { nome: "Algodão", tipo: "uso" }, { nome: "Palito de laranjeira", tipo: "uso" },
  { nome: "Luvas", tipo: "uso" }, { nome: "Máscara", tipo: "uso" },
  { nome: "Álcool 70", tipo: "uso" }, { nome: "Óleo de cutícula", tipo: "uso" },
  { nome: "Motor", tipo: "equip" }, { nome: "Cabine", tipo: "equip" },
  { nome: "Aspirador / coletor de pó", tipo: "equip" }, { nome: "Luminária", tipo: "equip" },
  { nome: "Alicate", tipo: "equip" }, { nome: "Espátula", tipo: "equip" },
];
const FIXO_SUGESTOES = ["Aluguel", "Luz", "Internet", "Limpeza", "Água", "Telefone"];
function calcKey() { return "agenda-leve-calc:" + ((state.user && state.user.id) || "anon"); }
function numCalc(v, min, max) {
  const n = Number(String(v == null ? "" : v).replace(",", "."));
  if (!isFinite(n)) return 0;
  return Math.max(min || 0, Math.min(max || 1e9, n));
}
/* Aceita o formato antigo {material, fixos, clientesDia, diasMes,
   metaHora} e preserva os valores dela; metaHora antiga é
   descartada de propósito (não vira meta mensal inventada). */
function normalizeCalc(raw) {
  const r = (raw && typeof raw === "object") ? raw : {};
  const materiais = (Array.isArray(r.materiais) ? r.materiais : []).map((m, i) => ({
    id: String((m && m.id) || ("m" + i)),
    nome: String((m && m.nome) || "").trim(),
    tipo: m && m.tipo === "equip" ? "equip" : "uso",
    valor: numCalc(m && m.valor),
    rende: numCalc(m && m.rende),
    duraMeses: numCalc(m && m.duraMeses),
  })).filter((m) => m.nome);
  const fixosItens = (Array.isArray(r.fixosItens) ? r.fixosItens : []).map((f) => ({
    nome: String((f && f.nome) || "").trim(), valor: numCalc(f && f.valor),
  })).filter((f) => f.nome);
  return {
    material: r.material == null ? 25 : numCalc(r.material),
    fixos: r.fixos == null ? 800 : numCalc(r.fixos),
    fixosItens,
    clientesDia: Math.max(1, Math.min(30, numCalc(r.clientesDia) || 5)),
    diasMes: Math.max(1, Math.min(31, numCalc(r.diasMes) || 22)),
    querMes: numCalc(r.querMes),
    materiais,
    atualizado_em: r.atualizado_em || null,
  };
}
/* Banco x aparelho: vale o mais recente; sem carimbo dos dois
   lados, o banco manda (é o que sincroniza entre aparelhos). */
function mergeCalcData(doBanco, doAparelho) {
  if (!doBanco && !doAparelho) return normalizeCalc(null);
  if (!doBanco) return normalizeCalc(doAparelho);
  if (!doAparelho) return normalizeCalc(doBanco);
  const tb = Date.parse(doBanco.atualizado_em || "") || 0;
  const ta = Date.parse(doAparelho.atualizado_em || "") || 0;
  return normalizeCalc(ta > tb ? doAparelho : doBanco);
}
function calcDoAparelho() {
  try { return JSON.parse(localStorage.getItem(calcKey()) || "null"); }
  catch (e) { return null; }
}
function priceCalc() {
  const doBanco = state.config && state.config.mensagens &&
    state.config.mensagens.calculadora;
  return mergeCalcData(doBanco || null, calcDoAparelho());
}
async function savePriceCalc(v) {
  const dados = normalizeCalc(Object.assign({}, v,
    { atualizado_em: new Date().toISOString() }));
  let local = false;
  try { localStorage.setItem(calcKey(), JSON.stringify(dados)); local = true; }
  catch (e) { /* segue para o banco */ }
  let banco = false;
  try {
    const mensagens = Object.assign({}, (state.config && state.config.mensagens) || {},
      { calculadora: dados });
    const updated = await api("configuracoes?designer_id=eq." + q(state.user.id), {
      method: "PATCH", body: { mensagens },
    });
    if (updated[0]) state.config = updated[0];
    else if (state.config) state.config.mensagens = mensagens;
    banco = true;
  } catch (e) {
    console.error("[agenda] calculadora guardada só no aparelho:", e);
    if (state.config) state.config.mensagens = Object.assign({},
      state.config.mensagens || {}, { calculadora: dados });
  }
  return { local, banco, dados };
}
/* Ao carregar: se só existe neste aparelho (formato antigo ou
   salvamento sem rede), sobe para o banco para sincronizar. */
async function syncCalcOnLoad() {
  try {
    const doBanco = state.config && state.config.mensagens &&
      state.config.mensagens.calculadora;
    const doAparelho = calcDoAparelho();
    if (!doAparelho) return;
    const tb = Date.parse((doBanco && doBanco.atualizado_em) || "") || 0;
    const ta = Date.parse(doAparelho.atualizado_em || "") || 0;
    if (!doBanco || ta > tb) await savePriceCalc(normalizeCalc(doAparelho));
  } catch (e) { /* reserva no aparelho continua valendo */ }
}
function materialCustoAtend(m, atendMes) {
  if (!m || !(m.valor > 0)) return 0;
  if (m.tipo === "equip") {
    if (!(m.duraMeses > 0)) return 0;
    return m.valor / (m.duraMeses * Math.max(1, atendMes || 1));
  }
  if (!(m.rende > 0)) return 0;
  return m.valor / m.rende;
}
function materialCompleto(m) { return materialCustoAtend(m, 1) > 0; }
function calcResumo(c) {
  const atendMes = Math.max(1, c.clientesDia * c.diasMes);
  const itens = c.materiais.map((m) => ({
    nome: m.nome, tipo: m.tipo, custo: materialCustoAtend(m, atendMes),
    completo: materialCompleto(m),
  }));
  const comCusto = itens.filter((i) => i.custo > 0);
  const materialDetalhado = comCusto.reduce((s, i) => s + i.custo, 0);
  const detalhado = comCusto.length > 0;
  const material = detalhado ? materialDetalhado : c.material;
  const fixosItensTotal = c.fixosItens.reduce((s, f) => s + f.valor, 0);
  const fixos = fixosItensTotal > 0 ? fixosItensTotal : c.fixos;
  return {
    atendMes, itens, detalhado, material, materialDetalhado,
    incompletos: itens.filter((i) => !i.completo).length,
    fixos, fixosDetalhado: fixosItensTotal > 0,
    fixoPorAtend: fixos / atendMes,
    sobraNecessaria: c.querMes > 0 ? c.querMes / atendMes : null,
  };
}
function calcRows(c, servicos) {
  c = c || priceCalc();
  const r = calcResumo(c);
  const custo = r.material + r.fixoPorAtend;
  return (servicos || servicePrices()).map((sv) => {
    const horas = Math.max(0.25, (sv.duracao || 120) / 60);
    const sobra = sv.preco - custo;
    const minimo = r.sobraNecessaria == null ? null : custo + r.sobraNecessaria;
    return {
      nome: sv.nome, preco: sv.preco, duracao: sv.duracao || 120,
      material: r.material, fixoPorAtend: r.fixoPorAtend, custo, sobra,
      ganhoHora: sobra / horas, minimo,
      abaixo: minimo == null ? null : sv.preco < minimo,
    };
  }).sort((a, b) => b.ganhoHora - a.ganhoHora);
}
function calcHtml() {
  const c = priceCalc();
  const r = calcResumo(c);
  const rows = calcRows(c);
  const sobraDia = rows.length
    ? rows.reduce((s, x) => s + x.sobra, 0) / rows.length * c.clientesDia : 0;
  const field = (id, label, val, step, ph) =>
    '<div><label class="f">' + label + '</label><input class="f" type="number" min="0" step="' +
    step + '" id="' + id + '" value="' + (val || "") + '" placeholder="' + (ph || "") +
    '" inputmode="decimal"></div>';
  const fixoRows = c.fixosItens.map((f, i) =>
    '<div class="mat-row" data-fixo-row="' + i + '">' +
    '<input class="f fixo-nome" value="' + esc(f.nome) + '" placeholder="Ex.: Aluguel" aria-label="Nome do gasto fixo">' +
    '<div class="grid2"><div><label class="f">Por mês (R$)</label>' +
    '<input class="f fixo-val" type="number" min="0" step="0.01" inputmode="decimal" value="' +
    (f.valor || "") + '" placeholder="0,00" aria-label="Valor mensal em reais"></div>' +
    '<div class="mat-del-cell"><button class="price-del" data-fixo-del="' + i + '">Apagar</button></div></div></div>'
  ).join("");
  const fixoSugestoes = FIXO_SUGESTOES.filter((n) =>
    !c.fixosItens.some((f) => f.nome.toLowerCase() === n.toLowerCase()))
    .map((n) => '<button class="sug-chip" data-fixo-sug="' + esc(n) + '">+ ' + esc(n) + "</button>").join("");
  return '<h2 class="sec">Calculadora de preço</h2>' +
    '<div class="card"><p class="small">Veja quanto sobra de verdade em cada ' +
    "atendimento e quanto você ganha por hora em cada serviço. É sugestão, " +
    "quem decide o preço é você.</p>" +
    '<div class="kv"><span>Meus materiais</span><b>' +
    (c.materiais.length
      ? c.materiais.length + (c.materiais.length === 1 ? " cadastrado" : " cadastrados") +
        " · " + esc(fmtMoney(r.materialDetalhado)) + "/atendimento"
      : "nenhum ainda") + "</b></div>" +
    (r.incompletos
      ? '<p class="small">⚠ ' + r.incompletos + (r.incompletos === 1
          ? " material está sem valor ou rendimento e ficou fora da conta."
          : " materiais estão sem valor ou rendimento e ficaram fora da conta.") + "</p>" : "") +
    '<div class="row"><button class="btn btn-soft" id="mat-open">' +
    (c.materiais.length ? "Abrir Meus materiais" : "Cadastrar meus materiais") + "</button></div>" +
    (r.detalhado
      ? '<p class="small">Material por atendimento somado item a item dos seus ' +
        "materiais: <b>" + esc(fmtMoney(r.material)) + "</b>.</p>"
      : '<label class="f">Produtos por atendimento, por alto (R$)</label>' +
        '<input class="f" type="number" min="0" step="0.01" inputmode="decimal" id="calc-material" value="' +
        (c.material || "") + '" placeholder="Ex.: 25">' +
        '<p class="small">Sem materiais cadastrados, vale esse valor por alto. ' +
        "Cadastrando em Meus materiais, a conta passa a somar item a item.</p>") +
    '<div class="grid2">' +
    field("calc-clientes", "Clientes por dia", c.clientesDia, "1") +
    field("calc-dias", "Dias trabalhados no mês", c.diasMes, "1") +
    "</div>" +
    (r.fixosDetalhado || c.fixosItens.length
      ? '<label class="f">Gastos fixos do mês, item a item</label>' + fixoRows +
        (fixoSugestoes ? '<div class="sug-row">' + fixoSugestoes + "</div>" : "") +
        '<div class="row"><button class="btn btn-ghost" id="fixo-add">+ Outro gasto fixo</button></div>' +
        '<div class="kv"><span>Total dos gastos fixos</span><b>' + esc(fmtMoney(r.fixos)) +
        "/mês</b></div>"
      : '<label class="f">Gastos fixos no mês (R$)</label>' +
        '<input class="f" type="number" min="0" step="0.01" inputmode="decimal" id="calc-fixos" value="' +
        (c.fixos || "") + '" placeholder="Ex.: 800">' +
        '<p class="small">Aluguel, luz, internet e o resto, somados. Quer detalhar? ' +
        "Toque numa sugestão:</p>" +
        '<div class="sug-row">' + fixoSugestoes + "</div>") +
    '<label class="f">Quanto você quer tirar por mês? (R$, opcional)</label>' +
    '<input class="f" type="number" min="0" step="0.01" inputmode="decimal" id="calc-quer" value="' +
    (c.querMes || "") + '" placeholder="Deixe vazio se não quiser meta">' +
    (r.sobraNecessaria == null ? "" :
      '<p class="small">Para tirar ' + esc(fmtMoney(c.querMes)) + " atendendo " +
      r.atendMes + " clientes no mês, cada atendimento precisa sobrar " +
      esc(fmtMoney(r.sobraNecessaria)) + " depois dos custos.</p>") +
    '<div class="row"><button class="btn btn-primary" id="calc-save">Calcular e salvar</button></div>' +
    (rows.length ? '<p class="small"><b>Seu ganho por hora em cada serviço</b> ' +
      "(do que mais rende para o que menos rende):</p>" : "") +
    rows.map((x, i) =>
      '<div class="kv"><span>' + esc(x.nome) + " · " + esc(fmtMoney(x.preco)) +
      (i === 0 && rows.length > 1 ? ' <span class="chip ok">mais rende/hora</span>' : "") +
      "</span><b>" + esc(fmtMoney(x.ganhoHora)) + "/hora</b></div>" +
      '<p class="small">material ' + esc(fmtMoney(x.material)) + " + gasto fixo " +
      esc(fmtMoney(x.fixoPorAtend)) + " = custo " + esc(fmtMoney(x.custo)) +
      " · sobra " + esc(fmtMoney(x.sobra)) + " por atendimento" +
      (x.minimo == null ? "" :
        " · para sua meta, mínimo " + esc(fmtMoney(x.minimo)) +
        (x.abaixo ? " — abaixo da meta, vale pensar em subir" : " — dentro da meta, muito bem")) +
      "</p>").join("") +
    '<div class="kv"><span>Sobra média por dia</span><b>' + esc(fmtMoney(sobraDia)) + "</b></div>" +
    '<div class="kv"><span>Sobra média por mês</span><b>' +
    esc(fmtMoney(sobraDia * c.diasMes)) + "</b></div>" +
    '<p class="small">Conta simples, com os valores que você informou. ' +
    "Não inclui imposto.</p></div>";
}
/* Meus materiais em tela própria (modal espaçoso, como Preços):
   sugestões tocáveis + escrever o próprio; nome em largura total,
   valor e rendimento abaixo, nada espremido no iPhone. */
function openMateriais() {
  const c = priceCalc();
  const r = calcResumo(c);
  const jaTem = (nome) => c.materiais.some((m) =>
    m.nome.toLowerCase() === nome.toLowerCase());
  const sug = (tipo) => MATERIAL_SUGESTOES.filter((s) => s.tipo === tipo).map((s) =>
    jaTem(s.nome)
      ? '<span class="sug-chip done">✓ ' + esc(s.nome) + "</span>"
      : '<button class="sug-chip" data-mat-sug="' + esc(s.nome) + '" data-mat-tipo="' +
        s.tipo + '">+ ' + esc(s.nome) + "</button>").join("");
  openModal(
    "<h2>Meus materiais</h2>" +
    '<p class="sub">O que você usa no atendimento, com quanto pagou. ' +
    "A calculadora divide pelo rendimento e soma sozinha o custo de cada cliente. " +
    "Sem controle de estoque: cadastra uma vez e só edita quando o preço mudar.</p>" +
    (c.materiais.length
      ? '<div class="kv"><span>Custo de material por atendimento</span><b>' +
        esc(fmtMoney(r.materialDetalhado)) + "</b></div>" : "") +
    c.materiais.map((m, i) => {
      const custo = materialCustoAtend(m, r.atendMes);
      const aberto = !(custo > 0);
      return '<div class="price-card mat-card' + (aberto ? " open" : "") +
        '" data-mat-row="' + i + '">' +
        '<button type="button" class="mat-head" data-mat-toggle="' + i +
        '" aria-expanded="' + aberto + '">' +
        '<span class="mat-head-nome">' + esc(m.nome || "Material sem nome") + "</span>" +
        '<span class="mat-head-custo">' + (custo > 0
          ? esc(fmtMoney(custo)) + " por atendimento" : "falta preencher") + "</span>" +
        '<span class="acc-chev">›</span></button>' +
        '<div class="mat-body"' + (aberto ? "" : " hidden") + ">" +
        '<label class="f">Material</label>' +
        '<input class="f mat-nome" value="' + esc(m.nome) + '" placeholder="Nome do material" aria-label="Nome do material">' +
        '<label class="f">Tipo</label><select class="f mat-tipo" aria-label="Tipo do material">' +
        '<option value="uso"' + (m.tipo === "uso" ? " selected" : "") + ">Acaba usando (gel, lixa...)</option>" +
        '<option value="equip"' + (m.tipo === "equip" ? " selected" : "") + ">Equipamento (motor, cabine...)</option></select>" +
        '<div class="grid2"><div><label class="f">Quanto pagou (R$)</label>' +
        '<input class="f mat-valor" type="number" min="0" step="0.01" inputmode="decimal" value="' +
        (m.valor || "") + '" placeholder="0,00" aria-label="Quanto pagou em reais"></div>' +
        (m.tipo === "equip"
          ? '<div><label class="f">Dura quantos meses?</label>' +
            '<input class="f mat-dura" type="number" min="0" step="1" inputmode="numeric" value="' +
            (m.duraMeses || "") + '" placeholder="Ex.: 24" aria-label="Dura quantos meses"></div>'
          : '<div><label class="f">Rende quantas clientes?</label>' +
            '<input class="f mat-rende" type="number" min="0" step="1" inputmode="numeric" value="' +
            (m.rende || "") + '" placeholder="Ex.: 30" aria-label="Rende quantas clientes"></div>') +
        "</div>" +
        '<p class="small">' + (custo > 0
          ? "= " + esc(fmtMoney(custo)) + " por atendimento"
          : "Preencha valor e " + (m.tipo === "equip" ? "quantos meses dura" : "quantas clientes rende") +
            " para entrar na conta.") + "</p>" +
        '<div class="price-del-row"><button class="price-del" data-mat-del="' + i +
        '">Apagar este material</button></div></div></div>';
    }).join("") +
    '<label class="f">Adicionar das sugestões — consumíveis</label>' +
    '<div class="sug-row">' + sug("uso") + "</div>" +
    '<label class="f">Adicionar das sugestões — equipamentos</label>' +
    '<div class="sug-row">' + sug("equip") + "</div>" +
    '<label class="f">Ou escreva o seu material</label>' +
    '<input class="f" id="mat-novo-nome" placeholder="Ex.: Gel de outra marca" aria-label="Nome do novo material">' +
    '<div class="row"><button class="btn btn-soft" id="mat-add-uso">+ Acaba usando</button>' +
    '<button class="btn btn-soft" id="mat-add-equip">+ Equipamento</button></div>' +
    '<div class="row"><button class="btn btn-primary" id="mat-save">Salvar materiais</button></div>'
  );
  const readMateriais = () => Array.from(document.querySelectorAll("[data-mat-row]")).map((row, i) => ({
    id: (c.materiais[i] && c.materiais[i].id) || ("m" + Date.now() + "-" + i),
    nome: row.querySelector(".mat-nome").value.trim(),
    tipo: row.querySelector(".mat-tipo").value === "equip" ? "equip" : "uso",
    valor: numCalc(row.querySelector(".mat-valor").value),
    rende: row.querySelector(".mat-rende") ? numCalc(row.querySelector(".mat-rende").value) : 0,
    duraMeses: row.querySelector(".mat-dura") ? numCalc(row.querySelector(".mat-dura").value) : 0,
  })).filter((m) => m.nome);
  const persistir = async (materiais, msg) => {
    const atual = priceCalc();
    atual.materiais = materiais;
    const res = await savePriceCalc(atual);
    toast(res.local || res.banco ? msg : "Não consegui salvar neste aparelho.");
    return res;
  };
  /* Material preenchido recolhe para a linha resumo; tocar expande.
     Novo ou incompleto já abre para preencher. */
  document.querySelectorAll("[data-mat-toggle]").forEach((b) => {
    b.onclick = () => {
      const card = b.closest("[data-mat-row]");
      const body = card.querySelector(".mat-body");
      const abrir = body.hidden;
      body.hidden = !abrir;
      card.classList.toggle("open", abrir);
      b.setAttribute("aria-expanded", String(abrir));
      if (!abrir) {
        const m = readMateriais()[Number(b.dataset.matToggle)];
        if (m) {
          const custo = materialCustoAtend(m, r.atendMes);
          card.querySelector(".mat-head-nome").textContent = m.nome || "Material sem nome";
          card.querySelector(".mat-head-custo").textContent = custo > 0
            ? fmtMoney(custo) + " por atendimento" : "falta preencher";
        }
      }
    };
  });
  document.querySelectorAll("[data-mat-sug]").forEach((b) => {
    b.onclick = async () => {
      const materiais = readMateriais();
      materiais.push({ id: "m" + Date.now(), nome: b.dataset.matSug,
        tipo: b.dataset.matTipo, valor: 0, rende: 0, duraMeses: 0 });
      await persistir(materiais, b.dataset.matSug + " adicionado. Preencha o valor.");
      openMateriais();
      const valores = document.querySelectorAll(".mat-valor");
      const ultimo = valores[valores.length - 1];
      if (ultimo) { ultimo.focus(); ultimo.scrollIntoView({ block: "center" }); }
    };
  });
  const addCustom = (tipo) => async () => {
    const nome = $("#mat-novo-nome").value.trim();
    if (!nome) { toast("Escreva o nome do material primeiro."); $("#mat-novo-nome").focus(); return; }
    const materiais = readMateriais();
    materiais.push({ id: "m" + Date.now(), nome, tipo, valor: 0, rende: 0, duraMeses: 0 });
    await persistir(materiais, nome + " adicionado. Preencha o valor.");
    openMateriais();
    const valores = document.querySelectorAll(".mat-valor");
    const ultimo = valores[valores.length - 1];
    if (ultimo) { ultimo.focus(); ultimo.scrollIntoView({ block: "center" }); }
  };
  $("#mat-add-uso").onclick = addCustom("uso");
  $("#mat-add-equip").onclick = addCustom("equip");
  document.querySelectorAll("[data-mat-del]").forEach((b) => {
    b.onclick = async () => {
      const materiais = readMateriais();
      materiais.splice(Number(b.dataset.matDel), 1);
      await persistir(materiais, "Material apagado.");
      openMateriais();
    };
  });
  document.querySelectorAll(".mat-tipo").forEach((sel) => {
    sel.onchange = async () => {
      await persistir(readMateriais(), "Tipo trocado. Confira o rendimento.");
      openMateriais();
    };
  });
  $("#mat-save").onclick = async () => {
    const res = await persistir(readMateriais(), "Materiais salvos.");
    if (res.local || res.banco) { closeModal(); render(); }
  };
}

/* ---------------- telas ---------------- */
function render() {
  const root = $("#app");
  document.body.classList.toggle("wide",
    Boolean(state.user) && state.view === "agenda" &&
    (state.agendaMode === "semana" || state.agendaMode === "mes"));
  if (state.loading) {
    root.innerHTML = '<div class="boot"><div class="boot-flower">✿</div><p>Carregando sua agenda…</p></div>';
    return;
  }
  if (!state.user) { root.innerHTML = loginHtml(); bindLogin(); return; }
  const views = { hoje: hojeHtml, agenda: agendaHtml, clientes: clientesHtml, resumo: resumoHtml, mais: maisHtml };
  root.innerHTML =
    '<header class="top"><div><h1>' + viewTitle() + "</h1>" +
    '<div class="small">' + esc(fmtDateLong(state.day)) + "</div></div>" +
    '<button class="who" id="who-profile" aria-label="Abrir meu perfil">' + avatarHtml("avatar-sm") +
    '<span class="who-text"><b>' + esc(studioProfile().nome || designerName()) + "</b><small>" +
    esc(state.user.email || "") + "</small></span></button></header>" +
    (state.error ? '<div class="alert bad">' + esc(state.error) +
      '<div class="row"><button class="btn btn-soft" id="retry">Tentar de novo</button></div></div>' : "") +
    (views[state.view] || hojeHtml)() +
    '<button class="fab" id="fab-add" aria-label="Adicionar cliente ou horário">＋</button>' +
    tabsHtml();
  bindShell();
  const binders = { hoje: bindHoje, agenda: bindAgenda, clientes: bindClientes, resumo: bindResumo, mais: bindMais };
  (binders[state.view] || bindHoje)();
  const retry = $("#retry");
  if (retry) retry.onclick = reload;
}
function viewTitle() {
  return { hoje: "Hoje", agenda: "Agenda", clientes: "Clientes", resumo: "Resumo", mais: "Mais" }[state.view] || "Hoje";
}
function tabsHtml() {
  const tabs = [
    ["hoje", "✿", "Hoje"], ["agenda", "▦", "Agenda"], ["clientes", "♡", "Clientes"],
    ["resumo", "☰", "Resumo"], ["mais", "···", "Mais"],
  ];
  const pendentes = pendingTomorrowConfirmations().length;
  const pedidosPendentes = pendingPedidos().length;
  return '<nav class="tabs">' + tabs.map(([v, ic, label]) =>
    '<button data-view="' + v + '" class="' + (state.view === v ? "on" : "") + '">' +
    (v === "hoje" && pendentes
      ? '<span class="tab-badge" aria-label="' + pendentes + ' confirmações de amanhã pendentes">' +
        pendentes + "</span>" : "") +
    (v === "mais" && pedidosPendentes
      ? '<span class="tab-badge" aria-label="' + pedidosPendentes + ' pedidos do link aguardando">' +
        pedidosPendentes + "</span>" : "") +
    '<span class="ic">' + ic + "</span>" + label + "</button>").join("") + "</nav>";
}
function bindShell() {
  document.querySelectorAll("nav.tabs button").forEach((b) => {
    b.onclick = () => { state.view = b.dataset.view; render(); window.scrollTo(0, 0); };
  });
  const fab = $("#fab-add");
  if (fab) fab.onclick = () => {
    openModal("<h2>Adicionar</h2>" +
      '<p class="sub">O que você quer fazer agora?</p>' +
      '<div class="row"><button class="btn btn-primary" id="fab-new-client">♡ Nova cliente</button></div>' +
      '<div class="row"><button class="btn btn-soft" id="fab-new-appt">＋ Agendar horário</button></div>');
    $("#fab-new-client").onclick = () => openClientForm(null);
    $("#fab-new-appt").onclick = () => openApptForm(null);
  };
  const who = $("#who-profile");
  if (who) who.onclick = () => { state.view = "mais"; render(); window.scrollTo(0, 0); };
}
function loginHtml() {
  const redirect = location.origin + location.pathname;
  return '<section class="login">' +
    '<div class="flower">✿</div><h1>Sua agenda, leve.</h1>' +
    '<p class="sub">Entre com o Google e veja só a sua agenda: suas clientes, seus horários e seus retornos. Sem senha nova para decorar.</p>' +
    (state.loginError ? '<div class="alert bad">' + esc(state.loginError) + "</div>" : "") +
    '<button class="btn btn-google" id="btn-google"><span class="g">G</span>Entrar com o Google</button>' +
    '<p class="note">O login abre na tela do Google e volta para cá sozinho.</p>' +
    "</section>";
}
function bindLogin() {
  $("#btn-google").onclick = signInWithGoogle;
  const copy = $("#copy-redirect");
  if (copy) copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname);
      toast("Endereço copiado.");
    } catch (e) { toast("Não consegui copiar automaticamente."); }
  };
}

/* ---------- aviso visível: confirmar as clientes de amanhã ---------- */
function whatsappLink(cliente, text) {
  let digits = String((cliente && cliente.whatsapp) || "").replace(/\D/g, "");
  if (digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10 || digits.length === 11) digits = "55" + digits;
  if (digits.length < 12) return null;
  // api.whatsapp.com/send direto: o redirect do wa.me troca emoji por ◆
  return "https://api.whatsapp.com/send?phone=" + digits + "&text=" + encodeURIComponent(text);
}
function pendingTomorrowConfirmations() {
  const tomorrow = addDays(startOfDay(new Date()), 1);
  return activeAppts()
    .filter((a) => sameDay(a.inicio, tomorrow) && !a.lembrete_1d_enviado_em && clienteById(a.cliente_id))
    .sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
}
function tomorrowNoticeHtml() {
  const list = pendingTomorrowConfirmations();
  if (!list.length) return "";
  return '<section class="tomorrow-notice" aria-label="Clientes de amanhã para confirmar">' +
    "<h2>🔔 Amanhã: " + list.length + " cliente" + (list.length === 1 ? "" : "s") +
    " para confirmar</h2>" +
    "<p>A mensagem já está pronta. Toque em <b>Abrir WhatsApp</b>, confira e envie por lá. " +
    "Depois toque em <b>Já enviei</b> aqui para o aviso sair.</p>" +
    list.map((a) => {
      const c = clienteById(a.cliente_id);
      const hasPhone = Boolean(whatsappLink(c, "oi"));
      return '<div class="tomorrow-row"><div class="tomorrow-who"><b>' + esc(c.nome) +
        "</b><span>amanhã às " + esc(fmtTime(a.inicio)) +
        (a.servico ? " · " + esc(a.servico) : "") + "</span></div>" +
        '<div class="tomorrow-actions">' +
        (hasPhone
          ? '<button class="btn btn-primary" data-wa-open="' + a.id + '">Abrir WhatsApp</button>'
          : '<button class="btn btn-primary" data-wa-cadastrar="' + c.id + '">Cadastrar WhatsApp</button>') +
        '<button class="btn btn-soft" data-wa-message="' + a.id + '">Ver mensagem</button>' +
        '<button class="btn btn-ghost" data-wa-sent="' + a.id + '">Já enviei</button>' +
        "</div></div>";
    }).join("") + "</section>";
}
function bindTomorrowNotice() {
  document.querySelectorAll("[data-wa-open]").forEach((b) => {
    b.onclick = () => {
      const a = state.agendamentos.find((x) => x.id === b.dataset.waOpen);
      const c = a && clienteById(a.cliente_id);
      if (!a || !c) return;
      const link = whatsappLink(c, msgConfirmacao1(c, a));
      if (!link) { toast("Cadastre o WhatsApp da " + c.nome + " primeiro."); openClientForm(c); return; }
      const opened = window.open(link, "_blank", "noopener");
      if (!opened) toast("O navegador bloqueou a abertura. Toque de novo ou use Ver mensagem para copiar.");
      else toast("WhatsApp aberto com a mensagem pronta. Envie por lá e toque em Já enviei aqui.");
    };
  });
  document.querySelectorAll("[data-wa-cadastrar]").forEach((b) => {
    b.onclick = () => { const c = clienteById(b.dataset.waCadastrar); if (c) openClientForm(c); };
  });
  document.querySelectorAll("[data-wa-message]").forEach((b) => {
    b.onclick = () => {
      const a = state.agendamentos.find((x) => x.id === b.dataset.waMessage);
      const c = a && clienteById(a.cliente_id);
      if (!a || !c) return;
      openMessage("Confirmar amanhã", c, msgConfirmacao1(c, a), async () => {
        await api("agendamentos?id=eq." + q(a.id), {
          method: "PATCH", body: { lembrete_1d_enviado_em: new Date().toISOString() },
        });
      });
    };
  });
  document.querySelectorAll("[data-wa-sent]").forEach((b) => {
    b.onclick = () => act(async () => {
      await api("agendamentos?id=eq." + q(b.dataset.waSent), {
        method: "PATCH", body: { lembrete_1d_enviado_em: new Date().toISOString() },
      });
    }, "Confirmação registrada. O aviso saiu.");
  });
}

/* ---------- Hoje ---------- */
function alertsHtml() {
  const today = startOfDay(new Date());
  let html = "";
  // Encaixes de horários vagos
  openSlots().slice(0, 3).forEach((vago) => {
    const cand = encaixeCandidates(vago)[0];
    const quem = clienteById(vago.cliente_id);
    html += '<div class="card"><h3>Horário vago ' + esc(fmtDate(vago.inicio)) +
      " às " + esc(fmtTime(vago.inicio)) + "</h3>" +
      '<div class="meta">' + esc(quem ? quem.nome : "Cliente") + " " +
      (vago.status === "faltou" ? "faltou" : "desmarcou") + ".</div>";
    if (cand) {
      html += '<p class="reason"><b>' + esc(cand.cliente.nome) + "</b> pode ocupar" +
        (cand.motivo ? " — " + esc(cand.motivo) : "") +
        ". A mensagem já está pronta.</p>" +
        '<div class="row">' +
        '<button class="btn btn-primary" data-encaixe-enviar="' + vago.id + '">Enviar</button>' +
        '<button class="btn btn-soft" data-encaixe-proximo="' + vago.id + '">Próximo</button>' +
        '<button class="btn btn-ghost" data-encaixe-agora-nao="' + vago.id + '">Agora não</button></div>';
    } else {
      html += '<p class="reason">Nenhuma cliente cabe nesse horário agora.</p>' +
        '<div class="row"><button class="btn btn-ghost" data-encaixe-agora-nao="' +
        vago.id + '">Agora não</button></div>';
    }
    html += "</div>";
  });
  // Lembretes 7d / 1d
  activeAppts().forEach((a) => {
    const diff = daysBetween(today, a.inicio);
    const c = clienteById(a.cliente_id);
    if (!c) return;
    if (diff === 7 && !a.lembrete_7d_enviado_em) {
      html += reminderCard(a, c, "Lembrete de 1 semana", "lembrete_7d_enviado_em", msgRetorno7(c, a));
    }
    /* O lembrete de 1 dia aparece no aviso visível de amanhã, sem duplicar aqui. */
  });
  // Aniversários e anos de cliente
  state.clientes.forEach((c) => {
    if (c.aniversario_dia === today.getDate() && c.aniversario_mes === today.getMonth() + 1) {
      html += '<div class="card"><h3>🎂 Aniversário da ' + esc(c.nome) + "</h3>" +
        '<p class="reason">Mensagem de parabéns já elaborada, pronta para enviar.</p>' +
        '<div class="row"><button class="btn btn-primary" data-msg-aniv="' + c.id + '">Enviar parabéns</button></div></div>';
    }
    const first = state.atendimentos
      .filter((t) => t.cliente_id === c.id && t.finalizado_em)
      .sort((a, b) => new Date(a.iniciado_em) - new Date(b.iniciado_em))[0];
    if (first) {
      const start = new Date(first.iniciado_em);
      const anos = today.getFullYear() - start.getFullYear();
      if (anos >= 1 && start.getDate() === today.getDate() && start.getMonth() === today.getMonth()) {
        html += '<div class="card"><h3>💅 ' + esc(c.nome) + " faz " +
          (anos === 1 ? "1 ano" : anos + " anos") + " de cliente hoje</h3>" +
          '<div class="row"><button class="btn btn-primary" data-msg-ano="' + c.id +
          '" data-anos="' + anos + '">Enviar mensagem</button></div></div>';
      }
    }
  });
  // Sumidas 45/60 (quem já foi chamada nos últimos 30 dias sai da lista)
  state.clientes.forEach((c) => {
    if (!clienteSumida(c, today)) return;
    const lv = lastVisit(c);
    const dias = daysBetween(lv, today);
    if (dias >= 45) {
      html += '<div class="card"><h3>' + esc(c.nome) + " sumiu há " + dias + " dias</h3>" +
        '<div class="meta">Última visita em ' + esc(fmtDate(lv)) + ".</div>" +
        '<div class="row"><button class="btn btn-primary" data-msg-sumida="' + c.id +
        '" data-dias="' + dias + '">Chamar de volta</button></div></div>';
    }
  });
  return html;
}

/* Cliente sumida chamada: registra a data para o cartão sair da
   tela Hoje por 30 dias. Guarda no banco, no jsonb mensagens das
   configurações (sem precisar de SQL novo), e também neste
   aparelho como reserva se a rede falhar. */
const SUMIDA_SNOOZE_DIAS = 30;
function sumidaKey() { return "agenda-leve-sumidas:" + ((state.user && state.user.id) || "anon"); }
function sumidasChamadas() {
  const doBanco = (state.config && state.config.mensagens &&
    state.config.mensagens.sumidas_chamadas) || {};
  let doAparelho = {};
  try { doAparelho = JSON.parse(localStorage.getItem(sumidaKey()) || "{}"); } catch (e) { /* ignora */ }
  return Object.assign({}, doBanco, doAparelho);
}
function sumidaChamadaRecente(cliente, agora) {
  const quando = sumidasChamadas()[cliente.id];
  if (!quando) return false;
  /* "agora" pode vir como o começo do dia (tela Hoje): registro feito
     hoje mais tarde daria dias negativos e o cartão não sumiria. */
  const dias = ((agora || new Date()).getTime() - new Date(quando).getTime()) / 86400000;
  return dias > -1 && dias < SUMIDA_SNOOZE_DIAS;
}
async function registrarSumidaChamada(cliente) {
  const agora = new Date().toISOString();
  const mapa = sumidasChamadas();
  mapa[cliente.id] = agora;
  try { localStorage.setItem(sumidaKey(), JSON.stringify(mapa)); } catch (e) { /* segue */ }
  try {
    const mensagens = Object.assign({}, (state.config && state.config.mensagens) || {},
      { sumidas_chamadas: mapa });
    const updated = await api("configuracoes?designer_id=eq." + q(state.user.id), {
      method: "PATCH", body: { mensagens },
    });
    if (updated[0]) state.config = updated[0];
    else if (state.config) state.config.mensagens = mensagens;
  } catch (e) {
    /* Sem rede/banco: fica guardado neste aparelho e o cartão some
       do mesmo jeito; na próxima chamada a data atualiza. */
    console.error("[agenda] sumida guardada só no aparelho:", e);
    if (state.config) {
      state.config.mensagens = Object.assign({}, state.config.mensagens || {},
        { sumidas_chamadas: mapa });
    }
  }
}
function clienteSumida(cliente, today) {
  const lv = lastVisit(cliente);
  return Boolean(lv) && daysBetween(lv, today) >= 45 &&
    !futureApptOf(cliente.id) && !sumidaChamadaRecente(cliente, today);
}
function reminderCard(a, c, title, field, text) {
  return '<div class="card"><h3>' + esc(title) + ": " + esc(c.nome) + "</h3>" +
    '<div class="meta">' + esc(fmtDate(a.inicio)) + " às " + esc(fmtTime(a.inicio)) +
    (a.servico ? " · " + esc(a.servico) : "") + "</div>" +
    '<div class="row"><button class="btn btn-primary" data-reminder="' + a.id +
    '" data-field="' + field + '">Mensagem pronta</button></div></div>';
}
function apptCard(a) {
  const c = clienteById(a.cliente_id);
  const open = openAtendimento(a.id);
  const statusChip = {
    agendado: '<span class="chip salmon">Agendado</span>',
    confirmado: '<span class="chip ok">Confirmado</span>',
    desmarcou: '<span class="chip bad">Desmarcou</span>',
    faltou: '<span class="chip bad">Faltou</span>',
    finalizado: '<span class="chip ok">Finalizado</span>',
    remarcar: '<span class="chip warn">Remarcar</span>',
  }[a.status] || "";
  const tipoChip = a.tipo === "retorno" ? '<span class="chip">Retorno</span>'
    : a.tipo === "reparo" ? '<span class="chip warn">Reparo</span>' : "";
  let actions = "";
  if (["agendado", "confirmado"].includes(a.status)) {
    if (open) {
      actions = '<div class="row"><button class="btn btn-primary" data-finalizar="' + a.id +
        '">Finalizei</button></div>' +
        '<p class="small mt">Atendendo desde ' + esc(fmtTime(open.iniciado_em)) +
        ' · <span class="timer" data-timer="' + esc(open.iniciado_em) + '">--:--</span></p>';
    } else {
      actions = '<div class="row">' +
        '<button class="btn btn-primary" data-iniciar="' + a.id + '">Iniciar atendimento</button>' +
        '<button class="btn btn-soft" data-finalizar-direto="' + a.id + '">Finalizei, marcar retorno</button></div>' +
        '<div class="row">' +
        '<button class="btn btn-soft" data-status="' + a.id + ':desmarcou">Desmarcou</button>' +
        '<button class="btn btn-soft" data-status="' + a.id + ':faltou">Faltou</button>' +
        '<button class="btn btn-soft" data-remarcar="' + a.id + '">Remarcar</button></div>';
    }
  }
  return '<div class="card"><div class="appt">' +
    '<div class="time"><b>' + esc(fmtTime(a.inicio)) + "</b><span>até " + esc(fmtTime(a.fim)) + "</span></div>" +
    '<div class="body"><h3>' + esc(c ? c.nome : "Cliente") + "</h3>" +
    '<div class="meta">' + esc(a.servico || a.tecnica || "Atendimento") +
    (Number(a.valor) ? " · " + esc(fmtMoney(a.valor)) : "") + "</div>" +
    "<div>" + statusChip + tipoChip + "</div>" + actions +
    "</div></div></div>";
}
/* Faixinha compacta: pedidos do link aguardando aprovação. */
function pedidosNoticeHtml() {
  const n = pendingPedidos().length;
  if (!n) return "";
  return '<button class="pedidos-strip" id="pedidos-strip">' +
    '<span class="acc-badge">' + n + "</span> " +
    (n === 1 ? "1 novo pedido de agendamento" : n + " novos pedidos de agendamento") +
    " — toque para verificar ›</button>";
}
function hojeHtml() {
  const list = apptsOfDay(state.day);
  let html = pedidosNoticeHtml() + tomorrowNoticeHtml();
  html += dateNavHtml();
  if (sameDay(state.day, new Date())) html += alertsHtml();
  html += '<h2 class="sec">' + (sameDay(state.day, new Date()) ? "Atendimentos de hoje" : "Atendimentos") + "</h2>";
  if (!state.clientes.length) {
    html += '<div class="card empty"><div class="big">✿</div>' +
      "<p>Sua agenda começa vazia, do seu jeito.</p>" +
      '<div class="row"><button class="btn btn-primary" id="first-client">Cadastrar primeira cliente</button></div>' +
      '<div class="row"><button class="btn btn-soft" id="import-ics-empty">Importar agenda do Google (.ics)</button></div>' +
      '<div class="row"><button class="btn btn-soft" id="load-examples">Carregar clientes de exemplo</button></div>' +
      '<p class="small mt">Exemplos vêm rotulados e podem ser apagados depois.</p></div>';
  } else if (!list.length) {
    html += '<div class="card empty"><div class="big">✿</div><p>Nenhum atendimento neste dia.</p></div>';
  } else {
    html += list.map(apptCard).join("");
  }
  html += '<div class="row"><button class="btn btn-primary" id="new-appt">+ Agendar horário</button></div>';
  return html;
}
function dateNavHtml() {
  const isToday = sameDay(state.day, new Date());
  return '<div class="date-nav"><button id="day-prev" aria-label="Dia anterior">‹</button>' +
    '<div class="label">' + esc(isToday ? "Hoje" : fmtDate(state.day)) +
    "<small>" + esc(fmtDateLong(state.day)) + "</small></div>" +
    '<button id="day-next" aria-label="Próximo dia">›</button></div>';
}
function bindDateNav() {
  const prev = $("#day-prev"), next = $("#day-next");
  if (prev) prev.onclick = () => { state.day = addDays(state.day, -1); render(); };
  if (next) next.onclick = () => { state.day = addDays(state.day, 1); render(); };
}
function bindHoje() {
  const strip = $("#pedidos-strip");
  if (strip) strip.onclick = () => {
    if (!state.openSections) state.openSections = new Set();
    state.openSections.add("Link de agendamento");
    state.view = "mais";
    render();
    const sec = document.querySelector('details.acc[data-acc="Link de agendamento"]');
    if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  bindTomorrowNotice();
  bindDateNav(); bindApptActions(); bindAlerts();
  const fc = $("#first-client"); if (fc) fc.onclick = () => openClientForm(null);
  const imp = $("#import-ics-empty"); if (imp) imp.onclick = openImportIcs;
  const ex = $("#load-examples"); if (ex) ex.onclick = loadExamples;
  const na = $("#new-appt"); if (na) na.onclick = () => openApptForm(null);
}
function bindAlerts() {
  document.querySelectorAll("[data-reminder]").forEach((b) => {
    b.onclick = () => {
      const a = state.agendamentos.find((x) => x.id === b.dataset.reminder);
      const c = a && clienteById(a.cliente_id);
      if (!a || !c) return;
      const text = b.dataset.field === "lembrete_7d_enviado_em" ? msgRetorno7(c, a) : msgConfirmacao1(c, a);
      openMessage("Lembrete pronto", c, text, async () => {
        await api("agendamentos?id=eq." + q(a.id), {
          method: "PATCH", body: { [b.dataset.field]: new Date().toISOString() },
        });
      });
    };
  });
  document.querySelectorAll("[data-msg-aniv]").forEach((b) => {
    b.onclick = () => { const c = clienteById(b.dataset.msgAniv); if (c) openMessage("Parabéns", c, msgAniversario(c)); };
  });
  document.querySelectorAll("[data-msg-ano]").forEach((b) => {
    b.onclick = () => {
      const c = clienteById(b.dataset.msgAno);
      if (c) openMessage("Aniversário de cliente", c, msgAnoCliente(c, Number(b.dataset.anos)));
    };
  });
  document.querySelectorAll("[data-msg-sumida]").forEach((b) => {
    b.onclick = () => {
      const c = clienteById(b.dataset.msgSumida);
      if (c) openMessage("Chamar de volta", c, msgSumida(c, Number(b.dataset.dias)),
        async () => { await registrarSumidaChamada(c); });
    };
  });
  document.querySelectorAll("[data-encaixe-enviar]").forEach((b) => {
    b.onclick = () => openEncaixe(b.dataset.encaixeEnviar);
  });
  document.querySelectorAll("[data-encaixe-proximo]").forEach((b) => {
    b.onclick = () => nextCandidate(b.dataset.encaixeProximo);
  });
  document.querySelectorAll("[data-encaixe-agora-nao]").forEach((b) => {
    b.onclick = () => { dismissSlot(b.dataset.encaixeAgoraNao); render(); };
  });
}
function openEncaixe(vagoId) {
  const vago = state.agendamentos.find((a) => a.id === vagoId);
  if (!vago) return;
  const cand = encaixeCandidates(vago)[0];
  if (!cand) { toast("Nenhuma cliente cabe nesse horário agora."); return; }
  const c = cand.cliente;
  openMessage("Encaixe inteligente", c,
    msgEncaixe(c, new Date(vago.inicio), cand.motivo), null,
    '<div class="row"><button class="btn btn-primary" id="encaixe-aceitou">Ela aceitou — encaixar</button></div>');
  $("#encaixe-aceitou").onclick = () => act(async () => {
    const dur = durationOf(c);
    const inicio = new Date(vago.inicio);
    const fim = new Date(Math.min(new Date(vago.fim).getTime(), inicio.getTime() + dur * 60000));
    if (!slotFits(inicio, fim, vago.id)) throw new Error("Esse horário acabou de ser ocupado.");
    await api("agendamentos", {
      method: "POST",
      body: {
        designer_id: state.user.id, cliente_id: c.id, tipo: "retorno",
        servico: c.tecnica_padrao || "Manutenção",
        inicio: inicio.toISOString(), fim: fim.toISOString(), status: "confirmado",
      },
    });
    if (cand.future) {
      await api("agendamentos?id=eq." + q(cand.future.id), {
        method: "PATCH",
        body: { status: "remarcar", deleted_at: new Date().toISOString() },
      });
    }
    dismissSlot(vago.id);
    closeModal();
  }, c.nome + " encaixada no horário vago.");
}
function nextCandidate(vagoId) {
  const vago = state.agendamentos.find((a) => a.id === vagoId);
  if (!vago) return;
  const cand = encaixeCandidates(vago)[0];
  if (!cand) { dismissSlot(vagoId); render(); return; }
  act(async () => {
    await api("encaixe_recusas", {
      method: "POST",
      body: {
        designer_id: state.user.id, cliente_id: cand.cliente.id,
        agendamento_vago_id: vago.id, motivo: "Próximo candidato pedido pela designer",
      },
    });
  });
}

/* Retorno personalizado: o banco só aceita 14/21/28/35 na coluna
   retorno_intervalo_dias (check constraint). O prazo escolhido pela
   designer para cada cliente mora no jsonb configuracoes.mensagens
   (retornos_personalizados: { cliente_id: dias }), sem SQL novo, e é
   aplicado por cima da coluna ao carregar. Escolher um prazo padrão
   apaga o personalizado daquela cliente. */
const RETORNOS_PADRAO = [14, 21, 28, 35];
function retornosPersonalizados() {
  return (state.config && state.config.mensagens &&
    state.config.mensagens.retornos_personalizados) || {};
}
function aplicarRetornosPersonalizados() {
  const mapa = retornosPersonalizados();
  (state.clientes || []).forEach((cl) => {
    const dias = Number(mapa[cl.id]);
    if (dias >= 1 && dias <= 365) cl.retorno_intervalo_dias = dias;
  });
}
async function salvarRetornoCliente(clienteId, dias) {
  dias = Math.max(1, Math.min(365, Math.round(Number(dias) || 21)));
  const padrao = RETORNOS_PADRAO.includes(dias);
  const mapa = Object.assign({}, retornosPersonalizados());
  if (padrao) delete mapa[clienteId]; else mapa[clienteId] = dias;
  const mensagens = Object.assign({}, (state.config && state.config.mensagens) || {},
    { retornos_personalizados: mapa });
  const updated = await api("configuracoes?designer_id=eq." + q(state.user.id),
    { method: "PATCH", body: { mensagens } });
  if (updated[0]) state.config = updated[0];
  else if (state.config) state.config.mensagens = mensagens;
  await api("clientes?id=eq." + q(clienteId), {
    method: "PATCH",
    body: { retorno_intervalo_dias: padrao ? dias : 21 },
  });
  const cl = clienteById(clienteId);
  if (cl) cl.retorno_intervalo_dias = dias;
  return dias;
}

/* ---------- ações do atendimento ---------- */
function bindApptActions() {
  document.querySelectorAll("[data-iniciar]").forEach((b) => {
    b.onclick = () => startAppt(b.dataset.iniciar);
  });
  document.querySelectorAll("[data-finalizar]").forEach((b) => {
    b.onclick = () => finishAppt(b.dataset.finalizar, false);
  });
  document.querySelectorAll("[data-finalizar-direto]").forEach((b) => {
    b.onclick = () => finishAppt(b.dataset.finalizarDireto, true);
  });
  document.querySelectorAll("[data-status]").forEach((b) => {
    b.onclick = () => {
      const [id, status] = b.dataset.status.split(":");
      const alvo = state.agendamentos.find((a) => a.id === id);
      let aviso = status === "desmarcou"
        ? "Marcado como desmarcou. Veja a sugestão de encaixe." : "Marcado como falta.";
      act(async () => {
        await api("agendamentos?id=eq." + q(id), { method: "PATCH", body: { status } });
        if (status === "desmarcou" && alvo) {
          /* Horário liberado pela desmarcação entra sozinho no link
             de agendamento (sem nome de ninguém); a designer pode
             remover depois em Mais → Link de agendamento. */
          try {
            if (await liberarHorarioDesmarcado(alvo))
              aviso = "Desmarcado. Esse horário já ficou livre no seu link de agendamento.";
          } catch (e) {
            aviso = "Desmarcado, mas não consegui liberar o horário no link. " +
              "Libere em Mais → Link de agendamento.";
          }
        }
      }, null).then(() => toast(aviso));
    };
  });
  document.querySelectorAll("[data-remarcar]").forEach((b) => {
    b.onclick = () => openReschedule(b.dataset.remarcar);
  });
  startTimers();
}
let timerHandle = null;
function startTimers() {
  if (timerHandle) clearInterval(timerHandle);
  const tick = () => {
    document.querySelectorAll("[data-timer]").forEach((el) => {
      const diff = Math.max(0, Date.now() - new Date(el.dataset.timer).getTime());
      const min = Math.floor(diff / 60000), sec = Math.floor((diff % 60000) / 1000);
      el.textContent = pad(Math.floor(min / 60)) + ":" + pad(min % 60) + ":" + pad(sec);
    });
  };
  tick();
  timerHandle = setInterval(tick, 1000);
}
function startAppt(id) {
  const a = state.agendamentos.find((x) => x.id === id);
  if (!a) return;
  act(async () => {
    const now = new Date();
    const atraso = Math.round((now - new Date(a.inicio)) / 60000);
    await api("atendimentos", {
      method: "POST",
      body: {
        designer_id: state.user.id, cliente_id: a.cliente_id, agendamento_id: a.id,
        iniciado_em: now.toISOString(),
        atraso_min: Math.max(-60, Math.min(240, atraso)),
        tecnica: a.tecnica || a.servico || null, valor: a.valor || 0,
      },
    });
  }, "Atendimento iniciado. Bom trabalho!");
}
async function finishAppt(id, direct) {
  const a = state.agendamentos.find((x) => x.id === id);
  if (!a) return;
  const c = clienteById(a.cliente_id);
  const now = new Date();
  let open = openAtendimento(a.id);
  let jaFinalizado = null;
  if (!open) {
    jaFinalizado = state.atendimentos.find((t) =>
      t.agendamento_id === a.id && t.finalizado_em) || null;
  }
  try {
    if (!open && !jaFinalizado) {
      /* Finalizar direto, sem ter iniciado: começa no horário marcado,
         mas nunca no futuro (o banco exige fim >= início). */
      const inicio = new Date(Math.min(new Date(a.inicio).getTime(), now.getTime()));
      const created = await api("atendimentos", {
        method: "POST",
        body: {
          designer_id: state.user.id, cliente_id: a.cliente_id, agendamento_id: a.id,
          iniciado_em: inicio.toISOString(), atraso_min: 0,
          tecnica: a.tecnica || a.servico || null, valor: a.valor || 0,
        },
      });
      open = created[0];
    }
    const registro = open || jaFinalizado;
    const dur = jaFinalizado
      ? Math.max(1, Number(jaFinalizado.duracao_real_min) || 1)
      : Math.max(1, Math.round((now - new Date(open.iniciado_em)) / 60000));
    const durBanco = Math.min(720, dur);
    /* Compara com o histórico ANTES de recarregar (o atendimento atual
       ainda não está finalizado no estado). Só comemora, nunca cobra. */
    let celebracao = null;
    try {
      const servicoAtual = a.servico || a.tecnica || registro.tecnica || "";
      celebracao = celebracaoTempo(c && c.nome, servicoAtual, durBanco,
        historicoTempo(a.cliente_id, servicoAtual, null, null, registro.id));
    } catch (e) { console.error("[agenda] celebração:", e); }
    if (open) {
      await api("atendimentos?id=eq." + q(open.id), {
        method: "PATCH",
        body: { finalizado_em: now.toISOString(), duracao_real_min: durBanco },
      });
    }
    await api("agendamentos?id=eq." + q(a.id), { method: "PATCH", body: { status: "finalizado" } });
    if (c) {
      /* Aprendizado (média de duração/atraso) é secundário: se falhar,
         NÃO pode derrubar a finalização nem travar o retorno. As
         médias vão limitadas às faixas que o banco aceita — média
         abaixo de 5 min (teste rápido) era recusada e dava erro. */
      try {
        const mine = state.atendimentos.filter((t) =>
          t.cliente_id === c.id && t.duracao_real_min && t.id !== registro.id);
        const durs = mine.map((t) => Number(t.duracao_real_min)).concat(durBanco);
        const atrasos = mine.map((t) => t.atraso_min || 0).concat(registro.atraso_min || 0);
        const mediaDur = Math.round(durs.reduce((sv, v) => sv + v, 0) / durs.length);
        const mediaAtraso = Math.round(atrasos.reduce((sv, v) => sv + v, 0) / atrasos.length);
        await api("clientes?id=eq." + q(c.id), {
          method: "PATCH",
          body: {
            ultima_visita_em: now.toISOString(),
            duracao_media_min: Math.max(5, Math.min(600, mediaDur)),
            atraso_medio_min: Math.max(-60, Math.min(240, mediaAtraso)),
          },
        });
      } catch (e) { console.error("[agenda] médias da cliente:", e); }
    }
    await loadAll();
    if (celebracao) toast(celebracao, "celebra", 8000);
    else toast("Finalizado em " + dur + " min. Agora o retorno:");
    openReturnFlow(a, c, registro.id);
  } catch (e) {
    console.error("[agenda] finalizar:", e);
    /* O atendimento continua aberto no banco, então o cronômetro
       segue contando do início e nada se perde: é só tentar de novo.
       Se já tinha finalizado, tocar de novo não duplica o registro. */
    toast("Não consegui finalizar agora. O tempo continua contando e não se perde: " +
      "confira a internet e toque em Finalizar de novo. (" + friendlyError(e) + ")");
    try { await loadAll(); } catch (e2) { /* mantém a tela como está */ }
    render();
  }
}
/* Retorno: 14/21/28/35, horários livres reais, aprovar na frente da cliente. */
function openReturnFlow(appt, cliente, atendimentoId) {
  if (!cliente) { render(); return; }
  let interval = cliente.retorno_intervalo_dias || 21;
  let customMode = !RETORNOS_PADRAO.includes(interval);
  let chosenDay = addDays(startOfDay(new Date()), interval);
  let chosenTime = null;
  const dur = durationOf(cliente);
  function draw() {
    const times = freeTimes(chosenDay, dur, null);
    if (chosenTime && !times.some((t) => t.getTime() === chosenTime.getTime())) chosenTime = null;
    const pill = (d, label, cls) =>
      '<button class="pill ' + (interval === d ? "on" : "") + '" data-interval="' + d + '">' +
      d + " dias" + (label ? '<small class="' + cls + '">' + label + "</small>" : "") + "</button>";
    openModal(
      "<h2>Marcar retorno da " + esc(firstName(cliente.nome)) + "</h2>" +
      '<p class="sub">Escolha o prazo com ela, o horário livre e toque em Aprovar. ' +
      "Ela sai daqui com a manutenção já marcada.</p>" +
      '<div class="pills">' +
      pill(14, "", "") + pill(21, "Recomendado", "rec") +
      pill(28, "Recomendado", "rec") + pill(35, "Não recomendado", "nrec") +
      '<button class="pill ' + (customMode ? "on" : "") + '" id="ret-custom-pill">' +
      'Personalizado<small>você escolhe os dias</small></button></div>' +
      (customMode
        ? '<div class="grid2"><div><label class="f">Retorno a cada quantos dias?</label>' +
          '<input class="f" type="number" id="ret-custom-dias" min="1" max="365" ' +
          'inputmode="numeric" placeholder="Ex.: 18" value="' +
          (RETORNOS_PADRAO.includes(interval) ? "" : interval) + '"></div>' +
          '<div><label class="f">&nbsp;</label>' +
          '<button class="btn btn-soft" id="ret-custom-ok">Usar esses dias</button></div></div>'
        : "") +
      '<label class="f">Data do retorno</label>' +
      '<input class="f" type="date" id="ret-date" value="' +
      chosenDay.getFullYear() + "-" + pad(chosenDay.getMonth() + 1) + "-" + pad(chosenDay.getDate()) + '">' +
      '<label class="f">Horários livres em ' + esc(fmtDate(chosenDay)) + "</label>" +
      (times.length
        ? '<div class="times">' + times.map((t) =>
            '<button class="pill ' + (chosenTime && t.getTime() === chosenTime.getTime() ? "on" : "") +
            '" data-time="' + t.getTime() + '">' + fmtTime(t) + "</button>").join("") + "</div>"
        : '<p class="small">Nenhum horário livre nesse dia para ' + dur + " min. Escolha outra data.</p>") +
      '<div class="row"><button class="btn btn-primary" id="ret-approve" ' +
      (chosenTime ? "" : "disabled") + ">Aprovar retorno</button></div>" +
      '<div class="row"><button class="btn btn-ghost" id="ret-skip">Agora não</button></div>'
    );
    document.querySelectorAll("[data-interval]").forEach((b) => {
      b.onclick = () => {
        interval = Number(b.dataset.interval);
        customMode = false;
        chosenDay = addDays(startOfDay(new Date()), interval);
        chosenTime = null; draw();
      };
    });
    $("#ret-custom-pill").onclick = () => { customMode = true; draw();
      const inp = $("#ret-custom-dias"); if (inp) inp.focus(); };
    const customOk = $("#ret-custom-ok");
    if (customOk) customOk.onclick = () => {
      const dias = Math.round(Number($("#ret-custom-dias").value));
      if (!(dias >= 1 && dias <= 365)) {
        toast("Escolha de 1 a 365 dias para o retorno personalizado."); return;
      }
      interval = dias;
      chosenDay = addDays(startOfDay(new Date()), interval);
      chosenTime = null; draw();
    };
    $("#ret-date").onchange = (e) => {
      const [y, m, d] = e.target.value.split("-").map(Number);
      if (y) { chosenDay = new Date(y, m - 1, d); chosenTime = null; draw(); }
    };
    document.querySelectorAll("[data-time]").forEach((b) => {
      b.onclick = () => { chosenTime = new Date(Number(b.dataset.time)); draw(); };
    });
    $("#ret-skip").onclick = () => { closeModal(); render(); };
    $("#ret-approve").onclick = () => act(async () => {
      const fim = new Date(chosenTime.getTime() + dur * 60000);
      if (!slotFits(chosenTime, fim, null)) throw new Error("Esse horário acabou de ser ocupado.");
      const created = await api("agendamentos", {
        method: "POST",
        body: {
          designer_id: state.user.id, cliente_id: cliente.id, tipo: "retorno",
          servico: appt.servico || cliente.tecnica_padrao || "Manutenção",
          tecnica: appt.tecnica || cliente.tecnica_padrao || null,
          inicio: chosenTime.toISOString(), fim: fim.toISOString(),
          valor: appt.valor || 0, status: "confirmado",
        },
      });
      await salvarRetornoCliente(cliente.id, interval);
      if (atendimentoId) {
        /* A coluna do atendimento também só aceita 14/21/28/35:
           no personalizado ela fica de fora, sem travar a aprovação. */
        const bodyAt = { proximo_retorno_em: chosenTime.toISOString().slice(0, 10) };
        if (RETORNOS_PADRAO.includes(interval))
          bodyAt.retorno_intervalo_dias = interval;
        await api("atendimentos?id=eq." + q(atendimentoId),
          { method: "PATCH", body: bodyAt });
      }
      closeModal();
      await loadAll();
      openMessage("Retorno marcado", cliente, msgRetornoMarcado(cliente, created[0]));
    }, "Retorno aprovado.");
  }
  draw();
}
function openReschedule(id) {
  const a = state.agendamentos.find((x) => x.id === id);
  if (!a) return;
  const c = clienteById(a.cliente_id);
  const dur = Math.round((new Date(a.fim) - new Date(a.inicio)) / 60000) || durationOf(c);
  const options = [];
  for (let i = 0; i < 14 && options.length < 3; i++) {
    const day = addDays(startOfDay(new Date()), i);
    if (!isWorkDay(day)) continue;
    freeTimes(day, dur, a.id).slice(0, 2).forEach((t) => {
      if (options.length < 3) options.push(t);
    });
  }
  openModal(
    "<h2>Procurar próximo horário</h2>" +
    '<p class="sub">Opções livres para ' + esc(c ? c.nome : "a cliente") +
    ". Toque numa opção para remarcar, ou envie as opções para ela escolher.</p>" +
    (options.length
      ? '<div class="times">' + options.map((t) =>
          '<button class="pill" data-opt="' + t.getTime() + '">' +
          esc(fmtDate(t)) + "<small>" + esc(fmtTime(t)) + "</small></button>").join("") + "</div>"
      : '<p class="small">Sem horários livres nos próximos dias.</p>') +
    (c && options.length
      ? '<div class="row"><button class="btn btn-soft" id="resched-msg">Mensagem com as opções</button></div>'
      : "")
  );
  document.querySelectorAll("[data-opt]").forEach((b) => {
    b.onclick = () => act(async () => {
      const inicio = new Date(Number(b.dataset.opt));
      const fim = new Date(inicio.getTime() + dur * 60000);
      if (!slotFits(inicio, fim, a.id)) throw new Error("Esse horário acabou de ser ocupado.");
      await api("agendamentos?id=eq." + q(a.id), {
        method: "PATCH",
        body: {
          inicio: inicio.toISOString(), fim: fim.toISOString(), status: "confirmado",
          lembrete_7d_enviado_em: null, lembrete_1d_enviado_em: null,
        },
      });
      closeModal();
    }, "Remarcado.");
  });
  const msgBtn = $("#resched-msg");
  if (msgBtn) msgBtn.onclick = () => openMessage("Opções de horário", c, msgRemarcar(c, options));
}

/* ---------- Agenda: grade semanal visual + lista do dia ---------- */
const WEEK_HOUR_PX = 56;
function startOfWeek(day) {
  const x = startOfDay(day);
  x.setDate(x.getDate() - x.getDay());
  return x;
}
function weekDays(day) {
  const start = startOfWeek(day);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}
function fmtWeekLabel(days) {
  const a = days[0], b = days[6];
  const mes = (d) => d.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
  if (a.getMonth() === b.getMonth())
    return a.getDate() + " – " + b.getDate() + " de " +
      a.toLocaleDateString("pt-BR", { month: "long" }) + " de " + b.getFullYear();
  return a.getDate() + " " + mes(a) + " – " + b.getDate() + " " + mes(b) + " " + b.getFullYear();
}
/* Faixa de horas da grade: horário de trabalho, esticada para caber
   qualquer atendimento da semana fora dele (ex.: 07:00 ou até 20:30). */
function weekHourRange(days) {
  const cfg = state.config || {};
  let startHour = Number(String(cfg.horario_inicio || "08:00").split(":")[0]);
  let endHour = Number(String(cfg.horario_fim || "19:00").split(":")[0]);
  if (!Number.isFinite(startHour)) startHour = 8;
  if (!Number.isFinite(endHour)) endHour = 19;
  const weekStart = days[0].getTime(), weekEnd = addDays(days[6], 1).getTime();
  state.agendamentos.forEach((a) => {
    if (!visibleAppt(a)) return;
    const ini = new Date(a.inicio), fim = new Date(a.fim);
    if (fim.getTime() <= weekStart || ini.getTime() >= weekEnd) return;
    startHour = Math.min(startHour, ini.getHours());
    endHour = Math.max(endHour, fim.getHours() + (fim.getMinutes() > 0 ? 1 : 0));
  });
  startHour = Math.max(0, Math.min(22, startHour));
  endHour = Math.max(startHour + 4, Math.min(24, endHour));
  return { startHour, endHour };
}
/* Divide atendimentos sobrepostos do mesmo dia em colunas lado a lado. */
function layoutDayAppts(list) {
  const sorted = list.slice().sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
  const layout = {};
  let cluster = [], clusterEnd = 0;
  const flush = () => {
    const laneEnds = [];
    cluster.forEach((a) => {
      const ini = new Date(a.inicio).getTime(), fim = new Date(a.fim).getTime();
      let lane = laneEnds.findIndex((end) => end <= ini);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(fim); }
      else laneEnds[lane] = fim;
      layout[a.id] = { lane, lanes: 1 };
    });
    cluster.forEach((a) => { layout[a.id].lanes = Math.max(1, laneEnds.length); });
    cluster = []; clusterEnd = 0;
  };
  sorted.forEach((a) => {
    const ini = new Date(a.inicio).getTime(), fim = new Date(a.fim).getTime();
    if (cluster.length && ini >= clusterEnd) flush();
    cluster.push(a);
    clusterEnd = Math.max(clusterEnd, fim);
  });
  if (cluster.length) flush();
  return layout;
}
function weekGridHtml() {
  const days = weekDays(state.day);
  const { startHour, endHour } = weekHourRange(days);
  const height = (endHour - startHour) * WEEK_HOUR_PX;
  const today = new Date();
  const dow = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"];
  let html = '<div class="week-wrap"><div class="week-grid" role="grid" aria-label="Agenda da semana">';
  html += '<div class="week-head"><div class="week-corner"></div>' + days.map((d, i) =>
    '<button class="week-day-head' + (sameDay(d, today) ? " today" : "") +
    '" data-week-day="' + d.getTime() + '" title="Ver este dia em lista">' +
    "<span>" + dow[i] + '</span><b class="' + (sameDay(d, today) ? "today-dot" : "") + '">' +
    d.getDate() + "</b></button>").join("") + "</div>";
  html += '<div class="week-body" id="week-body">';
  html += '<div class="week-gutter" style="height:' + height + 'px">';
  for (let h = startHour; h <= endHour; h++) {
    html += '<span class="week-hour-label" style="top:' + ((h - startHour) * WEEK_HOUR_PX) +
      'px">' + pad(h) + ":00</span>";
  }
  html += "</div>";
  days.forEach((d) => {
    const list = apptsOfDay(d);
    const layout = layoutDayAppts(list);
    const isToday = sameDay(d, today);
    html += '<div class="week-col' + (isToday ? " today" : "") +
      (d.getDay() === 0 || d.getDay() === 6 ? " weekend" : "") +
      '" data-week-col="' + d.getTime() + '" style="height:' + height + 'px" ' +
      'title="Toque num horário livre para agendar">';
    if (isToday) {
      const nowMin = today.getHours() * 60 + today.getMinutes();
      if (nowMin >= startHour * 60 && nowMin <= endHour * 60) {
        html += '<div class="now-line" style="top:' +
          ((nowMin - startHour * 60) / 60 * WEEK_HOUR_PX) + 'px"></div>';
      }
    }
    list.forEach((a) => {
      const c = clienteById(a.cliente_id);
      const ini = new Date(a.inicio), fim = new Date(a.fim);
      const top = Math.max(0, (ini.getHours() * 60 + ini.getMinutes() - startHour * 60) / 60 * WEEK_HOUR_PX);
      const blockH = Math.max(30, (fim - ini) / 60000 / 60 * WEEK_HOUR_PX - 3);
      const lay = layout[a.id] || { lane: 0, lanes: 1 };
      const left = "calc(" + (lay.lane * 100 / lay.lanes) + "% + 3px)";
      const width = "calc(" + (100 / lay.lanes) + "% - 6px)";
      const movable = ["agendado", "confirmado"].includes(a.status);
      html += '<button class="week-block st-' + esc(a.status) + (movable ? " movable" : "") +
        '" data-week-appt="' + a.id + '" style="top:' + top + "px;height:" + blockH +
        "px;left:" + left + ";width:" + width + '" title="' +
        esc((c ? c.nome : "Cliente") + " · " + fmtTime(ini) + "–" + fmtTime(fim)) + '">' +
        '<b>' + esc(c ? c.nome : "Cliente") + "</b>" +
        "<span>" + esc(fmtTime(ini) + " – " + fmtTime(fim)) + "</span>" +
        (blockH >= 74 && (a.servico || a.tecnica)
          ? "<small>" + esc(a.servico || a.tecnica) + "</small>" : "") +
        "</button>";
    });
    html += "</div>";
  });
  html += "</div></div></div>";
  const weekCount = days.reduce((s, d) => s + apptsOfDay(d).length, 0);
  if (!weekCount)
    html += '<div class="card empty"><div class="big">✿</div>' +
      "<p>Nenhum atendimento nesta semana. Toque num horário livre da grade para agendar.</p></div>";
  html += '<p class="week-hint">Toque num bloco para abrir a cliente. ' +
    "No computador, arraste o bloco para outro dia ou horário. " +
    "Toque num horário livre para agendar ali.</p>" +
    '<p class="week-hint keys">Teclas: <kbd>←</kbd> <kbd>→</kbd> navegar · ' +
    "<kbd>T</kbd> hoje · <kbd>N</kbd> novo horário · <kbd>S</kbd> semana · <kbd>D</kbd> dia</p>";
  return html;
}
/* ---------- Agenda: grade mensal visual ---------- */
function addMonths(day, n) {
  const x = startOfDay(day);
  const targetDay = x.getDate();
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  const lastDay = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(targetDay, lastDay));
  return x;
}
function monthDays(day) {
  const first = new Date(day.getFullYear(), day.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
function fmtMonthLabel(day) {
  const label = day.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}
function monthGridHtml() {
  const days = monthDays(state.day);
  const today = new Date();
  const dow = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"];
  let html = '<div class="month-wrap"><div class="month-grid" role="grid" aria-label="Agenda do mês">';
  html += dow.map((d) => '<div class="month-dow">' + d + "</div>").join("");
  days.forEach((d) => {
    const list = apptsOfDay(d);
    const otherMonth = d.getMonth() !== state.day.getMonth();
    const isToday = sameDay(d, today);
    html += '<div class="month-cell' + (otherMonth ? " other" : "") +
      (isToday ? " today" : "") + (sameDay(d, state.day) ? " selected" : "") +
      '" data-month-day="' + d.getTime() + '" role="button" tabindex="0" ' +
      'aria-label="' + esc(fmtDateLong(d)) + ", " + list.length + ' atendimento(s)">' +
      '<span class="month-num' + (isToday ? " today-dot" : "") + '">' + d.getDate() + "</span>";
    list.slice(0, 3).forEach((a) => {
      const c = clienteById(a.cliente_id);
      html += '<button class="month-chip st-' + esc(a.status) + '" data-month-appt="' + a.id +
        '" title="' + esc((c ? c.nome : "Cliente") + " · " + fmtTime(a.inicio) + "–" + fmtTime(a.fim)) + '">' +
        "<b>" + esc(fmtTime(a.inicio)) + "</b> " + esc(c ? firstName(c.nome) : "Cliente") + "</button>";
    });
    if (list.length > 3)
      html += '<span class="month-more">+' + (list.length - 3) + " mais</span>";
    html += "</div>";
  });
  html += "</div></div>";
  const monthCount = days
    .filter((d) => d.getMonth() === state.day.getMonth())
    .reduce((s, d) => s + apptsOfDay(d).length, 0);
  html += '<p class="week-hint">' + monthCount + " atendimento" + (monthCount === 1 ? "" : "s") +
    " neste mês. Toque num dia para ver a lista dele, ou numa cliente para abrir.</p>" +
    '<p class="week-hint keys">Teclas: <kbd>←</kbd> <kbd>→</kbd> navegar · ' +
    "<kbd>T</kbd> hoje · <kbd>N</kbd> novo horário · <kbd>M</kbd> mês · <kbd>S</kbd> semana · <kbd>D</kbd> dia</p>";
  return html;
}
function bindMonthGrid() {
  document.querySelectorAll("[data-month-appt]").forEach((chip) => {
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      openWeekAppt(chip.dataset.monthAppt);
    });
  });
  document.querySelectorAll("[data-month-day]").forEach((cell) => {
    const open = () => {
      state.day = new Date(Number(cell.dataset.monthDay));
      state.agendaMode = "dia";
      render();
    };
    cell.addEventListener("click", open);
    cell.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  });
}
function agendaToolbarHtml() {
  const mode = state.agendaMode;
  const label = mode === "mes" ? fmtMonthLabel(state.day)
    : mode === "semana" ? fmtWeekLabel(weekDays(state.day)) : fmtDate(state.day);
  const prevLabel = mode === "mes" ? "Mês anterior" : mode === "semana" ? "Semana anterior" : "Dia anterior";
  const nextLabel = mode === "mes" ? "Próximo mês" : mode === "semana" ? "Próxima semana" : "Próximo dia";
  const modeBtn = (m, text) =>
    '<button data-agenda-mode="' + m + '" class="' + (mode === m ? "on" : "") + '">' + text + "</button>";
  return '<div class="agenda-toolbar">' +
    '<div class="agenda-nav">' +
    '<button class="tool-btn" id="agenda-prev" aria-label="' + prevLabel + '">‹</button>' +
    '<button class="tool-btn wide-btn" id="agenda-today">Hoje</button>' +
    '<button class="tool-btn" id="agenda-next" aria-label="' + nextLabel + '">›</button>' +
    '<div class="agenda-label">' + esc(label) + "</div></div>" +
    '<div class="agenda-actions">' +
    '<div class="segmented" role="tablist" aria-label="Modo da agenda">' +
    modeBtn("mes", "Mês") + modeBtn("semana", "Semana") + modeBtn("dia", "Dia") + "</div>" +
    '<button class="btn btn-primary agenda-new" id="new-appt">+ Agendar</button>' +
    "</div></div>";
}
function agendaHtml() {
  let html = tomorrowNoticeHtml();
  html += agendaToolbarHtml();
  if (state.agendaMode === "mes") {
    html += monthGridHtml();
    return html;
  }
  if (state.agendaMode === "semana") {
    html += weekGridHtml();
    return html;
  }
  const list = apptsOfDay(state.day);
  html += list.length ? list.map(apptCard).join("")
    : '<div class="card empty"><div class="big">✿</div><p>Nenhum atendimento neste dia.</p></div>';
  const upcoming = activeAppts()
    .filter((a) => new Date(a.inicio) > addDays(startOfDay(new Date()), 1))
    .sort((a, b) => new Date(a.inicio) - new Date(b.inicio)).slice(0, 10);
  if (upcoming.length) {
    html += '<h2 class="sec">Próximos dias</h2>' + upcoming.map((a) => {
      const c = clienteById(a.cliente_id);
      return '<div class="card"><h3>' + esc(c ? c.nome : "Cliente") + "</h3>" +
        '<div class="meta">' + esc(fmtDate(a.inicio)) + " às " + esc(fmtTime(a.inicio)) +
        (a.servico ? " · " + esc(a.servico) : "") + "</div></div>";
    }).join("");
  }
  return html;
}
let suppressWeekClickUntil = 0;
function openWeekAppt(id) {
  const a = state.agendamentos.find((x) => x.id === id);
  if (!a) return;
  const c = clienteById(a.cliente_id);
  openModal(
    "<h2>" + esc(c ? c.nome : "Cliente") + "</h2>" +
    '<p class="sub">' + esc(fmtDateLong(a.inicio)) + " · " +
    esc(fmtTime(a.inicio) + " – " + fmtTime(a.fim)) + "</p>" +
    apptCard(a) +
    '<p class="small">Para mover: no computador, arraste o bloco na grade. ' +
    "No celular, use o botão Remarcar.</p>"
  );
  bindApptActions();
  document.querySelectorAll(".modal [data-iniciar], .modal [data-status], .modal [data-finalizar]")
    .forEach((b) => b.addEventListener("click", () => closeModal()));
}
function moveApptTo(appt, newStart) {
  const dur = new Date(appt.fim) - new Date(appt.inicio);
  const newEnd = new Date(newStart.getTime() + dur);
  const respiro = respiroMin() * 60000;
  const clash = activeAppts().some((a) =>
    a.id !== appt.id &&
    newStart.getTime() < new Date(a.fim).getTime() + respiro &&
    newEnd.getTime() + respiro > new Date(a.inicio).getTime());
  if (clash) {
    toast("Esse horário bate com outro atendimento (ou fica sem respiro). Não movi.");
    render();
    return;
  }
  if (newStart.getTime() < Date.now() && new Date(appt.inicio).getTime() >= Date.now()) {
    toast("Não dá para mover um atendimento futuro para o passado.");
    render();
    return;
  }
  const mover = () => {
    state.day = startOfDay(newStart);
    act(async () => {
      await api("agendamentos?id=eq." + q(appt.id), {
        method: "PATCH",
        body: {
          inicio: newStart.toISOString(), fim: newEnd.toISOString(),
          lembrete_7d_enviado_em: null, lembrete_1d_enviado_em: null,
        },
      });
    }, "Horário movido para " + fmtDate(newStart) + " às " + fmtTime(newStart) + ".");
  };
  const aviso = avisoForaExpediente(newStart, newEnd);
  if (aviso) {
    openModal(
      "<h2>Fora do expediente</h2>" +
      '<p class="sub">' + esc(aviso) + "</p>" +
      '<div class="row"><button class="btn btn-primary" id="move-fora-ok">Continuar mesmo assim</button></div>' +
      '<div class="row"><button class="btn btn-ghost" id="move-fora-no">Não mover</button></div>'
    );
    $("#move-fora-ok").onclick = () => { closeModal(); mover(); };
    $("#move-fora-no").onclick = () => { closeModal(); render(); };
    return;
  }
  mover();
}
function bindWeekGrid() {
  document.querySelectorAll("[data-week-day]").forEach((b) => {
    b.onclick = () => {
      state.day = new Date(Number(b.dataset.weekDay));
      state.agendaMode = "dia";
      render();
    };
  });
  document.querySelectorAll("[data-week-col]").forEach((col) => {
    col.addEventListener("click", (e) => {
      if (Date.now() < suppressWeekClickUntil) return;
      if (e.target.closest("[data-week-appt]")) return;
      const rect = col.getBoundingClientRect();
      const { startHour } = weekHourRange(weekDays(state.day));
      const minutes = Math.round(((e.clientY - rect.top) / WEEK_HOUR_PX * 60) / 30) * 30;
      const when = new Date(Number(col.dataset.weekCol));
      when.setMinutes(startHour * 60 + Math.max(0, minutes), 0, 0);
      if (when.getTime() < Date.now()) {
        toast("Esse horário já passou. Toque num horário livre daqui para frente.");
        return;
      }
      state.day = startOfDay(when);
      openApptForm(null, when);
    });
  });
  document.querySelectorAll("[data-week-appt]").forEach((block) => {
    block.addEventListener("click", () => {
      if (Date.now() < suppressWeekClickUntil) return;
      openWeekAppt(block.dataset.weekAppt);
    });
    block.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      const appt = state.agendamentos.find((x) => x.id === block.dataset.weekAppt);
      if (!appt || !["agendado", "confirmado"].includes(appt.status)) return;
      const body = $("#week-body");
      if (!body) return;
      const colWidth = (body.getBoundingClientRect().width - 54) / 7;
      const startX = e.clientX, startY = e.clientY;
      let dragging = false;
      const onMove = (ev) => {
        const dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (!dragging && Math.hypot(dx, dy) < 6) return;
        dragging = true;
        block.classList.add("dragging");
        block.style.transform = "translate(" + dx + "px," + dy + "px)";
      };
      const onUp = (ev) => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        if (!dragging) return;
        suppressWeekClickUntil = Date.now() + 350;
        block.classList.remove("dragging");
        block.style.transform = "";
        const deltaDays = Math.round((ev.clientX - startX) / colWidth);
        const deltaMin = Math.round(((ev.clientY - startY) / WEEK_HOUR_PX * 60) / 15) * 15;
        if (!deltaDays && !deltaMin) { render(); return; }
        const newStart = new Date(new Date(appt.inicio).getTime() +
          deltaDays * 86400000 + deltaMin * 60000);
        moveApptTo(appt, newStart);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  });
}
function bindAgendaKeys() {
  if (state._agendaKeysBound) return;
  state._agendaKeysBound = true;
  document.addEventListener("keydown", (e) => {
    if (state.view !== "agenda" || !state.user) return;
    if ($("#modal-root").innerHTML) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" || t.isContentEditable)) return;
    const key = e.key.toLowerCase();
    const navigate = (dir) => {
      state.day = state.agendaMode === "mes" ? addMonths(state.day, dir)
        : addDays(state.day, dir * (state.agendaMode === "semana" ? 7 : 1));
      render();
    };
    if (e.key === "ArrowLeft") navigate(-1);
    else if (e.key === "ArrowRight") navigate(1);
    else if (key === "t") { state.day = startOfDay(new Date()); render(); }
    else if (key === "n") { openApptForm(null); }
    else if (key === "m") { state.agendaMode = "mes"; render(); }
    else if (key === "s") { state.agendaMode = "semana"; render(); }
    else if (key === "d") { state.agendaMode = "dia"; render(); }
    else return;
    e.preventDefault();
  });
}
function bindAgenda() {
  bindTomorrowNotice();
  bindApptActions();
  bindAgendaKeys();
  const navigate = (dir) => {
    state.day = state.agendaMode === "mes" ? addMonths(state.day, dir)
      : addDays(state.day, dir * (state.agendaMode === "semana" ? 7 : 1));
    render();
  };
  const prev = $("#agenda-prev"), next = $("#agenda-next"), today = $("#agenda-today");
  if (prev) prev.onclick = () => navigate(-1);
  if (next) next.onclick = () => navigate(1);
  if (today) today.onclick = () => { state.day = startOfDay(new Date()); render(); };
  document.querySelectorAll("[data-agenda-mode]").forEach((b) => {
    b.onclick = () => { state.agendaMode = b.dataset.agendaMode; render(); };
  });
  const na = $("#new-appt"); if (na) na.onclick = () => openApptForm(null);
  if (state.agendaMode === "semana") bindWeekGrid();
  if (state.agendaMode === "mes") bindMonthGrid();
}

/* Busca de cliente no Agendar: digita e filtra, sem rolar a lista
   inteira. Sem acento e sem caixa: "aline" acha "Aline", "joao"
   acha "João". Quem começa com o texto vem primeiro. */
function normBusca(v) {
  return String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}
function filtrarClientes(clientes, termo, limite) {
  const t = normBusca(termo);
  const ordenadas = (clientes || []).slice()
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  if (!t) return ordenadas.slice(0, limite || 8);
  return ordenadas
    .filter((c) => normBusca(c.nome).includes(t))
    .sort((a, b) => {
      const ai = normBusca(a.nome).startsWith(t) ? 0 : 1;
      const bi = normBusca(b.nome).startsWith(t) ? 0 : 1;
      return ai - bi || a.nome.localeCompare(b.nome, "pt-BR");
    })
    .slice(0, limite || 8);
}
function openApptForm(clienteId, preset) {
  if (!state.clientes.length) { toast("Cadastre uma cliente primeiro."); openClientForm(null); return; }
  const day = preset ? startOfDay(preset) : state.day;
  openModal(
    "<h2>Agendar horário</h2>" +
    '<p class="sub">Escolha a cliente e um horário livre de verdade.</p>' +
    '<label class="f">Cliente</label>' +
    '<input class="f" id="ap-cliente-busca" type="search" autocomplete="off" ' +
    'placeholder="Digite o nome da cliente…" value="' +
    esc((clienteById(clienteId) || {}).nome || "") + '">' +
    '<div class="ap-results" id="ap-cliente-resultados"></div>' +
    '<p class="ap-chosen" id="ap-cliente-escolhida"></p>' +
    '<div class="grid2"><div><label class="f">Data</label>' +
    '<input class="f" type="date" id="ap-date" value="' +
    day.getFullYear() + "-" + pad(day.getMonth() + 1) + "-" + pad(day.getDate()) + '"></div>' +
    '<div><label class="f">Duração (min)</label>' +
    '<input class="f" type="number" id="ap-dur" min="10" max="600" step="5" value="120"></div></div>' +
    '<label class="f">Horários livres</label><div id="ap-times"></div>' +
    '<div class="grid2"><div><label class="f">Ou outro horário</label>' +
    '<input class="f" type="time" id="ap-manual"></div>' +
    '<div><label class="f">&nbsp;</label>' +
    '<button class="btn btn-soft" id="ap-manual-use">Usar esse horário</button></div></div>' +
    '<div id="ap-fora"></div>' +
    '<div class="grid2"><div><label class="f">Serviço</label>' +
    '<select class="f" id="ap-servico">' +
    servicePrices().map((sv) => '<option value="' + esc(sv.nome) + '">' +
      esc(sv.nome) + " · " + esc(fmtMoney(sv.preco)) + "</option>").join("") +
    '<option value="">Outro serviço</option></select></div>' +
    '<div><label class="f">Valor (R$)</label>' +
    '<input class="f" type="number" id="ap-valor" min="0" step="0.01" placeholder="150"></div></div>' +
    '<div class="row"><button class="btn btn-primary" id="ap-save" disabled>Agendar</button></div>'
  );
  let chosen = null;
  let chosenManual = false;
  let foraConfirmado = false;
  let firstDraw = true;
  let selectedClienteId = clienteId || null;
  function durAtual() { return Number($("#ap-dur").value) || 120; }
  function updateForaAviso() {
    const box = $("#ap-fora");
    if (!box) return;
    if (!chosen) { box.innerHTML = ""; return; }
    const fim = new Date(chosen.getTime() + durAtual() * 60000);
    const aviso = avisoForaExpediente(chosen, fim);
    if (!aviso) { box.innerHTML = ""; return; }
    if (foraConfirmado) {
      box.innerHTML = '<p class="small mt">Horário fora do expediente confirmado: ' +
        esc(fmtTime(chosen)) + ". Pode agendar.</p>";
      return;
    }
    box.innerHTML = '<div class="alert">' + esc(aviso) +
      '<div class="row"><button class="btn btn-primary" id="ap-fora-ok">Continuar mesmo assim</button></div></div>';
    $("#ap-fora-ok").onclick = () => {
      foraConfirmado = true;
      updateForaAviso();
      $("#ap-save").disabled = !selectedClienteId;
    };
  }
  function saveDisabled() {
    if (!chosen || !selectedClienteId) return true;
    const fim = new Date(chosen.getTime() + durAtual() * 60000);
    return Boolean(avisoForaExpediente(chosen, fim)) && !foraConfirmado;
  }
  function drawTimes() {
    const [y, m, d] = $("#ap-date").value.split("-").map(Number);
    const dur = Number($("#ap-dur").value) || 120;
    const cliente = clienteById(selectedClienteId);
    if (cliente && cliente.duracao_media_min && !drawTimes.touched) {
      $("#ap-dur").value = cliente.duracao_media_min;
    }
    const times = y ? freeTimes(new Date(y, m - 1, d), Number($("#ap-dur").value) || dur, null) : [];
    if (firstDraw && preset) {
      const fimPreset = new Date(preset.getTime() + durAtual() * 60000);
      if (slotFits(preset, fimPreset, null)) {
        chosen = new Date(preset.getTime());
        chosenManual = !times.some((t) => t.getTime() === preset.getTime());
        if (chosenManual) $("#ap-manual").value = fmtTime(preset);
      }
    } else if (!(chosenManual && chosen && y &&
        sameDay(chosen, new Date(y, m - 1, d)))) {
      chosen = null; chosenManual = false; foraConfirmado = false;
    }
    firstDraw = false;
    $("#ap-save").disabled = saveDisabled();
    updateForaAviso();
    $("#ap-times").innerHTML = times.length
      ? '<div class="times">' + times.map((t) =>
          '<button class="pill' + (chosen && t.getTime() === chosen.getTime() ? " on" : "") +
          '" data-t="' + t.getTime() + '">' + fmtTime(t) + "</button>").join("") + "</div>"
      : '<p class="small">Nenhum horário livre nesse dia.</p>';
    document.querySelectorAll("#ap-times [data-t]").forEach((b) => {
      b.onclick = () => {
        chosen = new Date(Number(b.dataset.t));
        chosenManual = false; foraConfirmado = false;
        document.querySelectorAll("#ap-times .pill").forEach((p) => p.classList.remove("on"));
        b.classList.add("on");
        $("#ap-save").disabled = saveDisabled();
        updateForaAviso();
      };
    });
  }
  const applyService = () => {
    const sv = priceForService($("#ap-servico").value);
    if (sv) {
      $("#ap-valor").value = sv.preco;
      if (!drawTimes.touched) $("#ap-dur").value = sv.duracao;
    }
  };
  $("#ap-servico").onchange = () => { applyService(); drawTimes(); };
  const buscaEl = $("#ap-cliente-busca");
  const resultadosEl = $("#ap-cliente-resultados");
  const escolhidaEl = $("#ap-cliente-escolhida");
  function drawClienteResults() {
    const termo = buscaEl.value;
    const atual = clienteById(selectedClienteId);
    if (atual && normBusca(termo) === normBusca(atual.nome)) {
      resultadosEl.innerHTML = "";
      escolhidaEl.textContent = "Cliente escolhida: " + atual.nome;
      return;
    }
    escolhidaEl.textContent = "";
    const achadas = filtrarClientes(state.clientes, termo, 8);
    resultadosEl.innerHTML = achadas.length
      ? achadas.map((c) =>
          '<button class="ap-result" data-ap-cliente="' + c.id + '"><b>' + esc(c.nome) + "</b>" +
          (c.tecnica_padrao ? "<small>" + esc(c.tecnica_padrao) + "</small>" : "") + "</button>").join("")
      : '<p class="small" style="padding:12px 14px">Nenhuma cliente com esse nome. ' +
        "Confira a escrita ou cadastre a cliente primeiro.</p>";
    resultadosEl.querySelectorAll("[data-ap-cliente]").forEach((b) => {
      b.onclick = () => {
        selectedClienteId = b.dataset.apCliente;
        const cliente = clienteById(selectedClienteId);
        buscaEl.value = cliente ? cliente.nome : "";
        drawTimes.touched = false;
        const sv = cliente && priceForService(cliente.tecnica_padrao);
        if (sv) $("#ap-servico").value = sv.nome;
        applyService();
        drawClienteResults();
        drawTimes();
      };
    });
  }
  buscaEl.oninput = () => {
    const atual = clienteById(selectedClienteId);
    if (!atual || normBusca(buscaEl.value) !== normBusca(atual.nome)) selectedClienteId = null;
    drawClienteResults();
    drawTimes();
  };
  buscaEl.onfocus = drawClienteResults;
  drawClienteResults();
  { const cliente = clienteById(selectedClienteId);
    const sv = cliente && priceForService(cliente.tecnica_padrao);
    if (sv) $("#ap-servico").value = sv.nome;
    applyService(); }
  $("#ap-date").onchange = drawTimes;
  $("#ap-dur").onchange = () => { drawTimes.touched = true; drawTimes(); };
  $("#ap-manual-use").onclick = () => {
    const [y, m, d] = $("#ap-date").value.split("-").map(Number);
    const [hh, mm] = String($("#ap-manual").value || "").split(":").map(Number);
    if (!y || Number.isNaN(hh)) { toast("Escolha o horário no campo ao lado."); return; }
    const inicio = new Date(y, m - 1, d, hh, mm || 0, 0, 0);
    const fim = new Date(inicio.getTime() + durAtual() * 60000);
    if (!slotFits(inicio, fim, null)) {
      toast("Esse horário bate com outro atendimento. Escolha outro horário.");
      return;
    }
    chosen = inicio; chosenManual = true; foraConfirmado = false;
    document.querySelectorAll("#ap-times .pill").forEach((p) => p.classList.remove("on"));
    $("#ap-save").disabled = saveDisabled();
    updateForaAviso();
    if (!avisoForaExpediente(inicio, fim))
      toast("Horário escolhido: " + fmtTime(inicio) + ". Toque em Agendar.");
  };
  drawTimes();
  $("#ap-save").onclick = () => act(async () => {
    if (!chosen) throw new Error("Escolha um horário livre.");
    const dur = Number($("#ap-dur").value) || 120;
    const fim = new Date(chosen.getTime() + dur * 60000);
    if (!slotFits(chosen, fim, null)) throw new Error("Esse horário bate com outro atendimento.");
    const cliente = clienteById(selectedClienteId);
    if (!cliente) throw new Error("Escolha a cliente na busca primeiro.");
    await api("agendamentos", {
      method: "POST",
      body: {
        designer_id: state.user.id, cliente_id: cliente.id, tipo: "atendimento",
        servico: $("#ap-servico").value.trim() || cliente.tecnica_padrao || "Atendimento",
        tecnica: cliente.tecnica_padrao || null,
        inicio: chosen.toISOString(), fim: fim.toISOString(),
        valor: Number($("#ap-valor").value) || 0, status: "agendado",
      },
    });
    state.day = startOfDay(chosen);
    closeModal();
  }, "Horário agendado.");
}

/* ---------- Clientes / ficha ---------- */
function clientesHtml() {
  const term = state.search.trim().toLowerCase();
  const list = state.clientes
    .filter((c) => !term || c.nome.toLowerCase().includes(term))
    .slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  let html = '<input class="search" id="client-search" type="search" placeholder="Buscar cliente…" value="' +
    esc(state.search) + '">';
  html += '<p class="small client-count">' + list.length +
    (list.length === 1 ? " cliente" : " clientes") +
    (term ? " com esse nome" : " na base") + " · toque numa cliente para abrir a ficha</p>";
  if (!list.length) {
    html += '<div class="card empty"><div class="big">♡</div><p>' +
      (state.clientes.length ? "Nenhuma cliente com esse nome." : "Nenhuma cliente ainda.") + "</p></div>";
  }
  html += '<div class="client-list">' + list.map((c) => {
    const future = futureApptOf(c.id);
    const sub = [c.tecnica_padrao,
      future ? "próximo " + fmtDate(future.inicio) + " " + fmtTime(future.inicio)
        : "sem horário marcado"].filter(Boolean).join(" · ");
    return '<button class="client-row" data-client-open="' + c.id + '">' +
      '<span class="client-ini">' + esc(initialsOf(c.nome)) + "</span>" +
      '<span class="client-main"><b>' + esc(c.nome) +
      (c.alergia ? ' <span class="client-allergy" title="Alergia: ' + esc(c.alergia) + '">⚠</span>' : "") +
       '</b><small class="' + (future ? "has-next" : "no-next") + '">' + esc(sub) + "</small></span>" +
      '<span class="client-chev">›</span></button>';
  }).join("") + "</div>";
  return html;
}
function bindClientes() {
  const s = $("#client-search");
  if (s) s.oninput = () => {
    state.search = s.value;
    const pos = s.selectionStart;
    render();
    const again = $("#client-search");
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  };
  document.querySelectorAll("[data-client-open]").forEach((b) => {
    b.onclick = () => openClientDetail(b.dataset.clientOpen);
  });
}
function openClientForm(cliente) {
  const c = cliente || {};
  const others = state.clientes.filter((x) => x.id !== c.id);
  openModal(
    "<h2>" + (cliente ? "Editar ficha" : "Nova cliente") + "</h2>" +
    '<p class="sub">Ficha simples: o que você precisa lembrar na próxima visita.</p>' +
    '<label class="f">Nome *</label><input class="f" id="cf-nome" value="' + esc(c.nome || "") + '">' +
    '<label class="f">WhatsApp</label><input class="f" id="cf-whats" inputmode="tel" placeholder="(27) 99999-9999" value="' + esc(c.whatsapp || "") + '">' +
    '<div class="grid2"><div><label class="f">Aniversário — dia</label>' +
    '<input class="f" type="number" id="cf-aniv-dia" min="1" max="31" value="' + (c.aniversario_dia || "") + '"></div>' +
    '<div><label class="f">Aniversário — mês</label>' +
    '<input class="f" type="number" id="cf-aniv-mes" min="1" max="12" value="' + (c.aniversario_mes || "") + '"></div></div>' +
    '<label class="f">Alergia / sensibilidade</label><input class="f" id="cf-alergia" placeholder="Ex.: gel de uma marca específica" value="' + esc(c.alergia || "") + '">' +
    '<div class="grid2"><div><label class="f">Técnica padrão</label>' +
    '<input class="f" id="cf-tecnica" placeholder="Manutenção fibra" value="' + esc(c.tecnica_padrao || "") + '"></div>' +
    '<div><label class="f">Produto usado</label>' +
    '<input class="f" id="cf-produto" value="' + esc(c.produto_padrao || "") + '"></div></div>' +
    '<label class="f">Cor / formato preferido</label><input class="f" id="cf-cor" placeholder="Nude, almond" value="' + esc(c.cor_formato_preferido || "") + '">' +
    '<label class="f">Retorno a cada</label><select class="f" id="cf-retorno">' +
    [14, 21, 28, 35].map((d) =>
      '<option value="' + d + '"' + ((c.retorno_intervalo_dias || 21) === d ? " selected" : "") + ">" +
      d + " dias" + (d === 21 || d === 28 ? " (recomendado)" : d === 35 ? " (não recomendado)" : "") +
      "</option>").join("") +
    '<option value="personalizado"' +
    (RETORNOS_PADRAO.includes(c.retorno_intervalo_dias || 21) ? "" : " selected") +
    ">Personalizado (você escolhe os dias)</option></select>" +
    '<div id="cf-retorno-custom"' +
    (RETORNOS_PADRAO.includes(c.retorno_intervalo_dias || 21) ? " hidden" : "") +
    '><label class="f">Retorno a cada quantos dias?</label>' +
    '<input class="f" type="number" id="cf-retorno-dias" min="1" max="365" ' +
    'inputmode="numeric" placeholder="Ex.: 18" value="' +
    (RETORNOS_PADRAO.includes(c.retorno_intervalo_dias || 21)
      ? "" : (c.retorno_intervalo_dias || "")) + '"></div>' +
    '<label class="f">Veio por indicação de</label><select class="f" id="cf-indicada">' +
    '<option value="">Ninguém</option>' +
    others.map((o) => '<option value="' + o.id + '"' + (c.indicada_por === o.id ? " selected" : "") +
      ">" + esc(o.nome) + "</option>").join("") + "</select>" +
    '<label class="f">Observações</label><textarea class="f" id="cf-obs">' + esc(c.observacoes || "") + "</textarea>" +
    '<div class="row"><button class="btn btn-primary" id="cf-save">' +
    (cliente ? "Salvar ficha" : "Cadastrar cliente") + "</button></div>"
  );
  $("#cf-retorno").onchange = () => {
    const custom = $("#cf-retorno").value === "personalizado";
    $("#cf-retorno-custom").hidden = !custom;
    if (custom) $("#cf-retorno-dias").focus();
  };
  $("#cf-save").onclick = () => act(async () => {
    const nome = $("#cf-nome").value.trim();
    if (!nome) throw new Error("Informe o nome da cliente.");
    const retornoSel = $("#cf-retorno").value;
    const retornoDias = retornoSel === "personalizado"
      ? Math.round(Number($("#cf-retorno-dias").value))
      : Number(retornoSel);
    if (!(retornoDias >= 1 && retornoDias <= 365))
      throw new Error("Escolha de 1 a 365 dias para o retorno personalizado.");
    const dia = Number($("#cf-aniv-dia").value) || null;
    const mes = Number($("#cf-aniv-mes").value) || null;
    if ((dia === null) !== (mes === null)) throw new Error("Aniversário precisa de dia e mês.");
    const body = {
      designer_id: state.user.id, nome,
      whatsapp: $("#cf-whats").value.trim() || null,
      aniversario_dia: dia, aniversario_mes: mes,
      alergia: $("#cf-alergia").value.trim() || null,
      tecnica_padrao: $("#cf-tecnica").value.trim() || null,
      produto_padrao: $("#cf-produto").value.trim() || null,
      cor_formato_preferido: $("#cf-cor").value.trim() || null,
      retorno_intervalo_dias: RETORNOS_PADRAO.includes(retornoDias) ? retornoDias : 21,
      indicada_por: $("#cf-indicada").value || null,
      observacoes: $("#cf-obs").value.trim() || null,
    };
    let clienteId = cliente && cliente.id;
    if (cliente) await api("clientes?id=eq." + q(cliente.id), { method: "PATCH", body });
    else {
      const created = await api("clientes", { method: "POST", body });
      clienteId = created[0] && created[0].id;
    }
    if (clienteId) await salvarRetornoCliente(clienteId, retornoDias);
    closeModal();
  }, cliente ? "Ficha salva." : "Cliente cadastrada.");
}
function evolucaoTempoHtml(clienteId) {
  const ev = evolucaoTempo(clienteId);
  if (!ev) return "";
  return '<div class="kv"><span>Evolução do tempo</span><b>' +
    esc(ev.servico) + ": " +
    ev.duracoes.map(fmtDuracao).join(" → ") + "</b></div>";
}

/* Excluir cliente: soft delete. Sai da lista, horários futuros cancelados,
   histórico passado fica no banco (fora das telas). */
function futureApptsOf(clienteId) {
  const now = Date.now();
  return state.agendamentos.filter((a) =>
    a.cliente_id === clienteId && !a.deleted_at &&
    ["agendado", "confirmado"].includes(a.status) &&
    new Date(a.inicio).getTime() >= now);
}
function pedidosPendentesDaCliente(cliente) {
  const alvoIds = new Set(state.agendamentos
    .filter((a) => a.cliente_id === cliente.id).map((a) => a.id));
  const fone = String(cliente.whatsapp || "").replace(/\D/g, "");
  return (state.link.pedidos || []).filter((p) =>
    (p.status === "pendente" || p.status === "troca_perguntando") &&
    (alvoIds.has(p.agendamento_alvo_id) ||
      (fone && String(p.whatsapp || "").replace(/\D/g, "").endsWith(fone.slice(-9)))));
}
async function excluirCliente(cliente) {
  const now = new Date().toISOString();
  /* Ordem segura: primeiro os horários futuros e a cliente; os pedidos
     pendentes só são recusados depois que a exclusão deu certo. Se algo
     falhar no meio, a cliente continua na lista com os horários dela.
     Status "desmarcou" é o mesmo do botão Desmarcou (o banco não aceita
     "cancelado": check agendamentos_status_check). */
  const futuros = futureApptsOf(cliente.id);
  const cancelados = await api("agendamentos?cliente_id=eq." + q(cliente.id) +
    "&deleted_at=is.null&status=in.(agendado,confirmado)&inicio=gte." + q(now),
    { method: "PATCH", body: { status: "desmarcou", deleted_at: now } });
  try {
    await api("clientes?id=eq." + q(cliente.id),
      { method: "PATCH", body: { deleted_at: now } });
  } catch (e) {
    // Volta os horários para como estavam: nada fica pela metade.
    for (const a of (cancelados && cancelados.length ? cancelados : futuros)) {
      const original = futuros.find((f) => f.id === a.id);
      try {
        await api("agendamentos?id=eq." + q(a.id), { method: "PATCH",
          body: { status: (original && original.status) || "agendado", deleted_at: null } });
      } catch (e2) { console.error("[agenda] rollback exclusão:", e2); }
    }
    throw e;
  }
  /* Horário futuro dela que já estava desmarcou/faltou/remarcar
     (ex.: designer clicou Desmarcou antes de excluir) também sai
     de cena, senão sobra bloco/sugestão com nome genérico. */
  try {
    await api("agendamentos?cliente_id=eq." + q(cliente.id) +
      "&deleted_at=is.null&status=in.(desmarcou,faltou,remarcar)&inicio=gte." + q(now),
      { method: "PATCH", body: { deleted_at: now } });
  } catch (e) { /* telas já filtram inativos; exclusão já concluída */ }
  // Exclusão feita: agora sim recusa pedidos pendentes envolvendo ela.
  for (const p of pedidosPendentesDaCliente(cliente)) {
    try {
      await api("pedidos_agendamento?id=eq." + q(p.id),
        { method: "PATCH", body: { status: "recusado" } });
    } catch (e) { /* link pode não estar ativado; exclusão já concluída */ }
  }
}
function openExcluirCliente(cliente) {
  const futuros = futureApptsOf(cliente.id).length;
  openModal(
    "<h2>Excluir " + esc(cliente.nome) + "?</h2>" +
    '<p class="sub">Ela sai da sua lista de clientes' +
    (futuros
      ? " e " + (futuros === 1 ? "o horário futuro dela é cancelado" :
          "os " + futuros + " horários futuros dela são cancelados")
      : "") +
    ". Ela não recebe mais lembretes nem convites de encaixe.</p>" +
    '<div class="row"><button class="btn btn-soft" id="del-back">Voltar</button></div>' +
    '<div class="row"><button class="btn btn-danger" id="del-confirm">Excluir mesmo assim</button></div>'
  );
  $("#del-back").onclick = () => openClientDetail(cliente.id);
  $("#del-confirm").onclick = () => act(async () => {
    await excluirCliente(cliente);
    closeModal();
    state.view = "clientes";
  }, "Cliente excluída.", "Não consegui excluir agora, tenta de novo 💅");
}
function openClientDetail(id) {
  const c = clienteById(id);
  if (!c) return;
  const history = state.atendimentos.filter((t) => t.cliente_id === id && t.finalizado_em);
  const totalValor = history.reduce((s, t) => s + Number(t.valor || 0), 0);
  const totalMin = history.reduce((s, t) => s + (t.duracao_real_min || 0), 0);
  const porHora = totalMin > 0 ? totalValor / (totalMin / 60) : 0;
  const future = futureApptOf(id);
  const indicada = c.indicada_por ? clienteById(c.indicada_por) : null;
  openModal(
    "<h2>" + esc(c.nome) + "</h2>" +
    '<p class="sub">Ficha simples da cliente</p>' +
    '<div class="kv"><span>WhatsApp</span><b>' + esc(c.whatsapp || "—") + "</b></div>" +
    '<div class="kv"><span>Aniversário</span><b>' +
    (c.aniversario_dia ? pad(c.aniversario_dia) + "/" + pad(c.aniversario_mes) : "—") + "</b></div>" +
    '<div class="kv"><span>Alergia / sensibilidade</span><b>' + esc(c.alergia || "Nenhuma registrada") + "</b></div>" +
    '<div class="kv"><span>Técnica / produto</span><b>' +
    esc([c.tecnica_padrao, c.produto_padrao].filter(Boolean).join(" · ") || "—") + "</b></div>" +
    '<div class="kv"><span>Cor / formato</span><b>' + esc(c.cor_formato_preferido || "—") + "</b></div>" +
    '<div class="kv"><span>Retorno</span><b>a cada ' + (c.retorno_intervalo_dias || 21) + " dias</b></div>" +
    '<div class="kv"><span>Tempo médio dela</span><b>' +
    (c.duracao_media_min ? c.duracao_media_min + " min" : "ainda aprendendo") + "</b></div>" +
    evolucaoTempoHtml(id) +
    '<div class="kv"><span>Atraso médio</span><b>' +
    ((c.atraso_medio_min || 0) > 0 ? c.atraso_medio_min + " min" : "pontual") + "</b></div>" +
    '<div class="kv"><span>Atendimentos</span><b>' + history.length + "</b></div>" +
    (porHora ? '<div class="kv"><span>Ganho por hora com ela</span><b>' + esc(fmtMoney(porHora)) + "</b></div>" : "") +
    (indicada ? '<div class="kv"><span>Indicada por</span><b>' + esc(indicada.nome) + "</b></div>" : "") +
    '<div class="kv"><span>Próximo horário</span><b>' +
    (future ? esc(fmtDate(future.inicio)) + " às " + esc(fmtTime(future.inicio)) : "nenhum") + "</b></div>" +
    (c.observacoes ? '<p class="small mt">' + esc(c.observacoes) + "</p>" : "") +
    '<div class="row"><button class="btn btn-primary" id="cd-appt">Agendar</button>' +
    '<button class="btn btn-soft" id="cd-edit">Editar ficha</button></div>' +
    '<div class="row"><button class="btn btn-soft" id="cd-reparo">Reparo / garantia</button></div>' +
    '<div class="client-delete-row"><button class="client-delete-link" id="cd-delete">Excluir cliente</button></div>'
  );
  $("#cd-appt").onclick = () => openApptForm(id);
  $("#cd-edit").onclick = () => openClientForm(c);
  $("#cd-reparo").onclick = () => openReparo(id);
  $("#cd-delete").onclick = () => openExcluirCliente(c);
}
/* Reparo: garantia, preço e encaixe rápido de 10–15 min. */
function openReparo(clienteId) {
  const c = clienteById(clienteId);
  if (!c) return;
  const cfg = state.config || {};
  const lv = lastVisit(c);
  const dias = lv ? daysBetween(lv, new Date()) : null;
  const garantia = cfg.garantia_dias != null ? cfg.garantia_dias : 7;
  const naGarantia = dias !== null && dias <= garantia;
  const preco = Number(cfg.preco_reparo || 0);
  const options = [];
  for (let i = 0; i < 4 && options.length < 6; i++) {
    const day = addDays(startOfDay(new Date()), i);
    if (!isWorkDay(day)) continue;
    freeTimes(day, 15, null).slice(0, 3).forEach((t) => {
      if (options.length < 6) options.push(t);
    });
  }
  let chosen = options[0] || null;
  function draw() {
    openModal(
      "<h2>Reparo da " + esc(firstName(c.nome)) + "</h2>" +
      '<p class="sub">' +
      (dias === null ? "Sem atendimento anterior registrado."
        : "Último atendimento há " + dias + " dia" + (dias === 1 ? "" : "s") + ". ") +
      (naGarantia
        ? "Está dentro da garantia de " + garantia + " dias: reparo sem custo."
        : "Passou da garantia de " + garantia + " dias: reparo de " + fmtMoney(preco) + ".") +
      "</p>" +
      '<label class="f">Encaixe rápido (15 min)</label>' +
      (options.length
        ? '<div class="times">' + options.map((t) =>
            '<button class="pill ' + (chosen && t.getTime() === chosen.getTime() ? "on" : "") +
            '" data-opt="' + t.getTime() + '">' + esc(fmtDate(t)) +
            "<small>" + esc(fmtTime(t)) + "</small></button>").join("") + "</div>"
        : '<p class="small">Nenhum encaixe rápido nos próximos dias sem atrasar a próxima cliente.</p>') +
      '<div class="row"><button class="btn btn-primary" id="rep-save" ' +
      (chosen ? "" : "disabled") + ">Agendar reparo e preparar mensagem</button></div>"
    );
    document.querySelectorAll("[data-opt]").forEach((b) => {
      b.onclick = () => { chosen = new Date(Number(b.dataset.opt)); draw(); };
    });
    $("#rep-save").onclick = () => act(async () => {
      const fim = new Date(chosen.getTime() + 15 * 60000);
      if (!slotFits(chosen, fim, null)) throw new Error("Esse encaixe acabou de ser ocupado.");
      await api("agendamentos", {
        method: "POST",
        body: {
          designer_id: state.user.id, cliente_id: c.id, tipo: "reparo",
          servico: "Reparo de unha", inicio: chosen.toISOString(), fim: fim.toISOString(),
          valor: naGarantia ? 0 : preco, status: "confirmado",
        },
      });
      closeModal();
      await loadAll();
      openMessage("Mensagem do reparo", c, msgReparo(c, naGarantia, preco, chosen));
    }, "Reparo agendado.");
  }
  draw();
}

/* ---------- Resumo ---------- */
function resumoHtml() {
  const today = startOfDay(new Date());
  const weekStart = addDays(today, -today.getDay());
  const weekEnd = addDays(weekStart, 7);
  const doneWeek = state.atendimentos.filter((t) =>
    t.finalizado_em && new Date(t.finalizado_em) >= weekStart && new Date(t.finalizado_em) < weekEnd);
  const valorSemana = doneWeek.reduce((s, t) => s + Number(t.valor || 0), 0);
  const retornosSemana = state.agendamentos.filter((a) =>
    a.tipo === "retorno" && a.status === "finalizado" &&
    new Date(a.inicio) >= weekStart && new Date(a.inicio) < weekEnd).length;
  const tomorrow = apptsOfDay(addDays(today, 1)).filter((a) =>
    ["agendado", "confirmado"].includes(a.status));
  let vagos = 0;
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today, i);
    if (isWorkDay(day)) vagos += freeTimes(day, 120, null).length;
  }
  const sumidas = state.clientes.filter((c) => clienteSumida(c, today)).length;
  return '<h2 class="sec">Resumo da semana</h2>' +
    '<div class="stats">' +
    '<div class="stat"><b>' + doneWeek.length + "</b><span>clientes atendidas</span></div>" +
    '<div class="stat"><b>' + esc(fmtMoney(valorSemana)) + "</b><span>entrou na semana</span></div>" +
    '<div class="stat"><b>' + retornosSemana + "</b><span>retornos feitos</span></div>" +
    '<div class="stat"><b>' + sumidas + "</b><span>clientes sumidas</span></div></div>" +
    '<div class="card mt"><h3>Amanhã</h3><p class="reason">' +
    (tomorrow.length
      ? "Você tem " + tomorrow.length + " atendimento" + (tomorrow.length === 1 ? "" : "s") + ": " +
        tomorrow.map((a) => {
          const c = clienteById(a.cliente_id);
          return esc(c ? firstName(c.nome) : "Cliente") + " às " + esc(fmtTime(a.inicio));
        }).join(", ") + "."
      : "Nenhum atendimento marcado para amanhã.") + "</p>" +
    '<p class="small">Na próxima semana ainda cabem cerca de ' + vagos +
    " horários de atendimento. Horário vago se preenche chamando a cliente certa no privado, nunca anunciando agenda vazia.</p></div>" +
    '<div class="card"><h3>O que o programa fez por você</h3>' +
    '<div class="kv"><span>Lembretes prontos aguardando</span><b>' +
    activeAppts().filter((a) => {
      const d = daysBetween(today, a.inicio);
      return (d === 7 && !a.lembrete_7d_enviado_em) || (d === 1 && !a.lembrete_1d_enviado_em);
    }).length + "</b></div>" +
    '<div class="kv"><span>Horários vagos com sugestão</span><b>' + openSlots().length + "</b></div>" +
    '<div class="kv"><span>Clientes na sua base</span><b>' + state.clientes.length + "</b></div></div>";
}
function bindResumo() {}

/* ---------- Mais: planos, ajustes, conta ---------- */
/* Mais em sanfona: cada seção fechada, toca para expandir.
   Ordem das seções definida pelo Junior (28/12/2026): o que ela
   usa todo dia primeiro, conta/plano/sobre no fim. */
const ORDEM_MAIS = ["Link de agendamento", "Atalhos", "Preços",
  "Calculadora de preço", "Seus ajustes", "Importar do Google Agenda",
  "Como usar", "Meu plano", "Suporte e sugestões", "Sua conta",
  "Sobre o programa"];
/* Vídeo da Ingrid usando o programa e explicando cada botão.
   Quando o vídeo existir, é só colar o endereço aqui. */
const VIDEO_COMO_USAR_URL = "";
function comoUsarHtml() {
  const sub = (titulo, corpo) =>
    '<details class="acc acc-sub"><summary><span>' + titulo +
    '</span><span class="acc-chev">›</span></summary>' +
    '<div class="acc-body"><div class="guia">' + corpo + "</div></div></details>";
  const video = VIDEO_COMO_USAR_URL
    ? '<div class="row"><a class="btn btn-primary" href="' + esc(VIDEO_COMO_USAR_URL) +
      '" target="_blank" rel="noopener">▶ Assista ao vídeo</a></div>' +
      '<p class="small">A Ingrid usando o programa e explicando cada botão.</p>'
    : '<div class="row"><button class="btn btn-soft" disabled>' +
      "▶ Assista ao vídeo — em breve</button></div>" +
      '<p class="small">Vídeo em breve: a Ingrid usando o programa e ' +
      "explicando cada botão. Enquanto isso, o passo a passo aqui embaixo " +
      "mostra tudo.</p>";
  return '<h2 class="sec">Como usar</h2>' +
    '<div class="card"><p class="small">Um passo a passo rapidinho para ' +
    "usar o programa no dia a dia. Toque em cada assunto para abrir.</p>" +
    video +
    sub("Para que serve cada aba",
      "<p><b>Hoje</b> — o seu dia de um olhar só: quem você atende hoje, " +
      "quem precisa confirmar para amanhã e quais clientes sumiram e dá " +
      "para chamar de volta.</p>" +
      "<p><b>Agenda</b> — seus horários no mês, na semana e no dia. Toque " +
      "num horário livre para agendar e toque num atendimento para " +
      "remarcar, desmarcar ou ver os detalhes.</p>" +
      "<p><b>Clientes</b> — a ficha de cada cliente: WhatsApp, alergia, " +
      "técnica, cor e formato preferidos, prazo de retorno e histórico. " +
      "Use a busca para achar pelo nome.</p>" +
      "<p><b>Mais</b> — o resto do programa: link de agendamento, preços, " +
      "calculadora, seus ajustes de horário, importar do Google Agenda, " +
      "suporte e sua conta.</p>") +
    sub("Agendar uma cliente",
      "<p>1. Toque no botão <b>+</b> (ou num horário livre da Agenda).</p>" +
      "<p>2. Busque a cliente pelo nome e toque nela. Se for nova, " +
      "cadastre na hora.</p>" +
      "<p>3. Escolha o serviço, o dia e um horário livre. O valor e a " +
      "duração vêm da sua tabela de preços.</p>" +
      "<p>Se você marcar fora do seu expediente, o programa avisa e " +
      "pergunta se quer continuar assim mesmo — você não precisa mudar " +
      "seus ajustes. Horário que bate com outra cliente ele não deixa, " +
      "para ninguém ficar esperando.</p>") +
    sub("Iniciar, finalizar e marcar o retorno",
      "<p>1. A cliente chegou? Toque em <b>Iniciar</b>. O cronômetro " +
      "começa e o programa aprende o tempo real de cada cliente.</p>" +
      "<p>2. Terminou? Toque em <b>Finalizar</b>.</p>" +
      "<p>3. Escolha o prazo do retorno com ela na sua frente: 14, 21, " +
      "28, 35 dias ou <b>Personalizado</b>, com os dias que você achar " +
      "melhor para aquela cliente.</p>" +
      "<p>4. Toque num horário livre e em <b>Aprovar retorno</b>. Ela já " +
      "sai daqui com a próxima manutenção marcada, e a mensagem pronta " +
      "fica disponível para você enviar no WhatsApp. 🌸</p>") +
    sub("Confirmar as clientes de amanhã",
      "<p>Todo dia aparece um aviso no topo das abas <b>Hoje</b> e " +
      "<b>Agenda</b> com quem vem amanhã.</p>" +
      "<p>Toque em <b>Abrir WhatsApp</b>: a mensagem de confirmação já " +
      "vai escrita e você pode editar antes de enviar. 💅🌸</p>" +
      "<p>Depois de enviar, toque em <b>Já enviei</b> para o aviso sair " +
      "da tela. Se a cliente ainda não tem WhatsApp cadastrado, você " +
      "cadastra ali mesmo.</p>") +
    sub("Chamar cliente sumida de volta",
      "<p>Quem passou do prazo de retorno aparece na aba <b>Hoje</b> " +
      "como cliente sumida, com a mensagem pronta para chamar de volta " +
      "no WhatsApp. 💅</p>" +
      "<p>Enviou? Toque em <b>Já enviei — registrar</b>: ela sai da " +
      "lista por 30 dias, para você não chamar a mesma pessoa toda hora.</p>") +
    sub("Link de agendamento para a cliente",
      "<p>Em <b>Mais → Link de agendamento</b>, libere só os períodos " +
      "que você quiser oferecer, por exemplo sexta de manhã.</p>" +
      "<p>Depois gere um <b>link de uso único</b> e mande para a cliente " +
      "no WhatsApp. Ele vale por 24 horas e fecha depois que ela envia " +
      "o pedido.</p>" +
      "<p>Para ela, o resto da sua agenda aparece como <b>Ocupado</b>, " +
      "mesmo estando vazio, e nenhum nome de outra cliente aparece. O " +
      "pedido cai aqui para você <b>aprovar</b> antes de entrar na agenda.</p>" +
      "<p>Se alguém desmarcar, aquele horário fica livre no link " +
      "sozinho. Se não quiser oferecer, é só remover o período em " +
      "<b>Liberar horários</b>.</p>" +
      "<p>Se uma cliente pedir um horário ocupado, o pedido de " +
      "<b>troca</b> cai aqui para você aprovar. O programa sugere " +
      "primeiro horários para <b>adiantar</b> a cliente daquele " +
      "horário; se não houver vaga, sugere a <b>próxima vaga</b> " +
      "disponível em até 14 dias. É só sugestão: ela pode recusar " +
      "e o horário continua dela.</p>") +
    sub("Preços e calculadora de preço",
      "<p>Em <b>Mais → Preços</b> fica sua tabela de serviços, com " +
      "preço e duração de cada um.</p>" +
      "<p>Na <b>Calculadora de preço</b>, cadastre seus materiais em " +
      "<b>Meus materiais</b> (gel, lixa, motor, cabine...), com quanto " +
      "pagou e quantas clientes cada um rende. Ela soma o custo de cada " +
      "atendimento e mostra quanto cada serviço rende por hora de " +
      "verdade, para você saber se está cobrando certo.</p>") +
    sub("Trazer sua agenda do Google Agenda",
      "<p>Se suas clientes já estão na Google Agenda, você traz tudo de " +
      "uma vez, sem recadastrar uma por uma:</p>" +
      "<p>1. No computador, abra a <b>Google Agenda</b>.</p>" +
      "<p>2. Clique na engrenagem <b>Configurações</b>.</p>" +
      "<p>3. No menu, clique em <b>Importar e exportar</b>.</p>" +
      "<p>4. Em <b>Exportar</b>, clique no botão e baixe o arquivo " +
      "<b>.zip</b>.</p>" +
      "<p>5. Abra o .zip e guarde o arquivo <b>.ics</b> do calendário " +
      "dos seus atendimentos.</p>" +
      "<p>6. Aqui no programa, vá em <b>Mais → Importar do Google " +
      "Agenda</b> e escolha esse arquivo .ics.</p>" +
      "<p>7. Confira a prévia e desmarque o que não for cliente " +
      "(consulta, curso, compromisso pessoal) antes de importar.</p>" +
      "<p><b>Nada é apagado nem alterado na sua Google Agenda</b>: a " +
      "importação só lê o arquivo e copia para cá. Como é uma cópia " +
      "única, atendimento novo que você criar depois no Google não " +
      "aparece aqui sozinho — o ideal é passar a agendar direto no " +
      "programa.</p>") +
    "</div>";
}
/* Sobre o programa: explicação clara do que ele faz no dia a dia,
   em blocos curtos para ler no celular. Só o que já existe hoje;
   promessa é tempo e vida facilitada, sem falar em "recuperado". */
function sobreHtml() {
  const bloco = (titulo, texto) =>
    '<div class="about-item"><h3>' + titulo + "</h3><p>" + texto + "</p></div>";
  return '<h2 class="sec">Sobre o programa</h2>' +
    '<div class="card about">' +
    '<p class="about-lead">Ele faz o trabalho de secretária que hoje toma ' +
    "seu tempo: organizar a agenda, lembrar as clientes e não deixar horário " +
    "bom ficar vazio. Você atende; ele cuida da organização.</p>" +
    bloco("Sua agenda na tela",
      "Mês, semana ou dia, do jeito que você preferir ver. Remarcar é tocar " +
      "no horário novo, e o programa não deixa uma cliente bater na outra.") +
    bloco("Retorno marcado na hora",
      "Ao finalizar o atendimento, você já marca o retorno dela, em 14, 21, " +
      "28, 35 dias ou personalizado, na frente da cliente. E o programa aprende quanto " +
      "tempo você leva com cada uma, para a agenda ficar realista.") +
    bloco("Confirmação de amanhã sem esforço",
      "Todo dia ele mostra quem vem amanhã, com a mensagem de confirmação " +
      "pronta para o WhatsApp. Você só toca e envia: o programa não manda " +
      "nada sozinho.") +
    bloco("Link de agendamento do seu jeito",
      "Você libera os horários que quer oferecer, a cliente pede pelo link " +
      "e você aprova antes de virar agendamento. Ela não vê o nome de " +
      "nenhuma outra cliente.") +
    bloco("Nenhuma cliente esquecida",
      "Se uma cliente some, ele avisa e deixa a mensagem pronta para chamar " +
      "de volta. Se alguém desmarca, ele sugere quem encaixa naquele horário.") +
    bloco("Ficha de cada cliente",
      "Técnica, alergia, cor e formato preferidos guardados, para você não " +
      "precisar lembrar de cabeça nem perguntar tudo de novo no retorno.") +
    bloco("Preço certo, sem chute",
      "Sua tabela de preços, seus materiais e a calculadora mostram o custo " +
      "de cada atendimento e quanto você ganha por hora de verdade, para " +
      "cobrar certo.") +
    '<div class="about-trust"><h3>Seus dados, suas regras</h3><ul>' +
    "<li><b>Suas clientes são suas.</b> Exporte quando quiser.</li>" +
    "<li><b>Sua Google Agenda intacta.</b> Nada é apagado nem alterado nela.</li>" +
    "<li><b>Só você vê os seus dados.</b> Cada designer enxerga apenas os próprios.</li>" +
    "<li><b>Suporte dentro do programa.</b> Dúvida ou sugestão, é só usar " +
    "“Suporte e sugestões” aqui na aba Mais.</li>" +
    "</ul></div></div>";
}function accordionMais(html) {
  const parts = html.split('<h2 class="sec">');
  if (parts.length < 2) return html;
  const secoes = parts.slice(1).map((part, idx) => {
    const end = part.indexOf("</h2>");
    return { title: part.slice(0, end), body: part.slice(end + 5), idx };
  }).sort((a, b) => {
    const pa = ORDEM_MAIS.indexOf(a.title), pb = ORDEM_MAIS.indexOf(b.title);
    return (pa < 0 ? ORDEM_MAIS.length : pa) - (pb < 0 ? ORDEM_MAIS.length : pb) ||
      a.idx - b.idx;
  });
  let out = parts[0];
  for (const { title, body } of secoes) {
    const open = state.openSections && state.openSections.has(title) ? " open" : "";
    const pedidos = title === "Link de agendamento" ? pendingPedidos().length : 0;
    const badge = pedidos
      ? ' <span class="acc-badge" aria-label="' + pedidos +
        ' pedidos do link aguardando">' + pedidos + "</span>" : "";
    out += '<details class="acc" data-acc="' + esc(title) + '"' + open +
      '><summary><span>' + title + badge + '</span><span class="acc-chev">›</span></summary>' +
      '<div class="acc-body">' + body + "</div></details>";
  }
  return out;
}

function maisHtml() {
  const plano = (state.designer && state.designer.plano) || "essencial";
  const cfg = state.config || {};
  const planCard = (key, nome, preco, items) =>
    '<div class="card plan ' + (plano === key ? "current" : "") + '">' +
    "<h3>" + nome + (plano === key ? ' <span class="chip salmon">Seu plano</span>' : "") + "</h3>" +
    '<div class="price">' + preco + "<small>/mês</small></div><ul>" +
    items.map((i) => "<li>" + i + "</li>").join("") + "</ul>" +
    (plano === key ? "" :
      '<div class="row"><button class="btn btn-primary" data-plan="' + key + '">Escolher ' + nome + "</button></div>") +
    "</div>";
  const studio = studioProfile();
  const hojeCount = apptsOfDay(new Date()).length;
  const pendentes = pendingTomorrowConfirmations().length;
  const shortcut = (id, icon, title, sub) =>
    '<button class="shortcut" id="' + id + '"><span class="shortcut-ic">' + icon +
    "</span><b>" + title + "</b><small>" + sub + "</small></button>";
  const maisBody = '<section class="profile-card">' + avatarHtml("avatar-lg") +
    '<div class="profile-info"><h2>' + esc(studio.nome || designerName() || "Minha agenda") + "</h2>" +
    (studio.nome && designerName() ? "<p>" + esc(designerName()) + "</p>" : "") +
    "<p>" + esc(state.user.email || "") + "</p></div>" +
    '<button class="btn btn-soft profile-edit" id="edit-profile" aria-expanded="false">Editar</button></section>' +
    '<div class="stats profile-stats">' +
    '<div class="stat"><b>' + state.clientes.length + "</b><span>clientes na base</span></div>" +
    '<div class="stat"><b>' + hojeCount + "</b><span>atendimentos hoje</span></div>" +
    '<div class="stat"><b>' + pendentes + "</b><span>para confirmar amanhã</span></div>" +
    '<div class="stat"><b>' + activeAppts().filter((a) => new Date(a.inicio) >= startOfDay(new Date())).length +
    "</b><span>horários marcados</span></div></div>" +
    '<h2 class="sec">Atalhos</h2><div class="shortcuts">' +
    shortcut("sc-new-client", "♡", "Nova cliente", "cadastrar ficha") +
    shortcut("sc-new-appt", "＋", "Agendar horário", "marcar cliente") +
    shortcut("sc-clients", "☰", "Minhas clientes", state.clientes.length + " na base") +
    shortcut("sc-agenda", "▦", "Ver agenda", "mês, semana e dia") +
    shortcut("sc-resumo", "✿", "Resumo", "como foi a semana") +
    shortcut("sc-support", "?", "Suporte", "dúvida ou sugestão") +
    "</div>" +
    '<div id="studio-box" hidden><h2 class="sec2">Meu estúdio</h2>' +
    '<div class="card"><div class="studio-row">' + avatarHtml("avatar-md") +
    '<div><b>' + esc(studio.nome || "Sua marca aqui") + "</b>" +
    '<p class="small">A logo e o nome do estúdio aparecem no topo do programa. ' +
    "Por enquanto ficam guardados neste aparelho.</p></div></div>" +
    '<label class="f">Seu nome</label><input class="f" id="profile-nome" value="' +
    esc(designerName()) + '" placeholder="Seu nome">' +
    '<label class="f">Nome do estúdio</label><input class="f" id="studio-nome" value="' +
    esc(studio.nome || "") + '" placeholder="Ex.: Ingrid Freitas Nails">' +
    '<div class="row"><label class="btn btn-soft file-btn">Enviar logo' +
    '<input type="file" id="studio-logo" accept="image/*" hidden></label>' +
    (studio.logo ? '<button class="btn btn-ghost" id="studio-logo-remove">Remover logo</button>' : "") +
    '</div><div class="row"><button class="btn btn-primary" id="profile-save">Salvar perfil</button></div></div></div>' +
    '<h2 class="sec">Meu plano</h2>' +
    '<div class="card"><p class="small">Seu plano atual e os planos disponíveis ' +
    "ficam guardados aqui, sem ficar aparecendo toda hora.</p>" +
    '<div class="row"><button class="btn btn-soft" id="toggle-plans" aria-expanded="false">' +
    "Ver meu plano e os planos disponíveis</button></div></div>" +
    '<div id="plans-box" hidden>' +
    '<div class="kv"><span>Seu plano atual</span><b>' +
    (plano === "full" ? "Full" : "Básico") + "</b></div>" +
    planCard("essencial", "Básico", "R$ 19,90", [
      "Agenda do dia e retorno marcado na frente da cliente",
      "Lembrete pronto para WhatsApp",
      "Ficha simples com alergia, técnica e cor/formato",
      "Aniversário da cliente com parabéns pronto",
    ]) +
    planCard("full", "Full", "R$ 39,90", [
      "Tudo do Básico",
      "Encaixe inteligente quando alguém desmarca",
      "Lembrete 1 semana e 1 dia antes",
      "Cliente sumida, reparo/garantia e resumo de domingo",
      "Tempo real e atraso de cada cliente aprendidos",
    ]) +
    '<p class="small">Sem fidelidade e sem multa. Reembolso em até 7 dias se não gostar. ' +
    "Seus dados nunca ficam bloqueados.</p></div>" +
    linkHtml() +
    '<h2 class="sec">Preços</h2>' +
    '<div class="card"><p class="small">Sua tabela de preços (' +
    servicePrices().length + ' serviços). Ao agendar, o programa ' +
    "já preenche o valor e a duração pelo serviço escolhido. " +
    "Por enquanto fica guardada neste aparelho.</p>" +
    '<div class="row"><button class="btn btn-primary" id="price-open">Abrir tabela de preços</button></div></div>' +
    calcHtml() +
    '<h2 class="sec">Seus ajustes</h2>' +
    '<div class="card">' +
    '<div class="grid2"><div><label class="f">Começa às</label>' +
    '<input class="f" type="time" id="cfg-inicio" value="' + esc(String(cfg.horario_inicio || "08:00").slice(0, 5)) + '"></div>' +
    '<div><label class="f">Termina às</label>' +
    '<input class="f" type="time" id="cfg-fim" value="' + esc(String(cfg.horario_fim || "19:00").slice(0, 5)) + '"></div></div>' +
    '<div class="grid2"><div><label class="f">Respiro entre clientes (min)</label>' +
    '<input class="f" type="number" id="cfg-respiro" min="0" max="60" value="' + (cfg.respiro_min != null ? cfg.respiro_min : 10) + '"></div>' +
    '<div><label class="f">Garantia (dias)</label>' +
    '<input class="f" type="number" id="cfg-garantia" min="0" max="60" value="' + (cfg.garantia_dias != null ? cfg.garantia_dias : 7) + '"></div></div>' +
    '<label class="f">Preço do reparo fora da garantia (R$)</label>' +
    '<input class="f" type="number" id="cfg-reparo" min="0" step="0.01" value="' + Number(cfg.preco_reparo || 0) + '">' +
    '<div class="row"><button class="btn btn-primary" id="cfg-save">Salvar ajustes</button></div></div>' +
    '<h2 class="sec">Importar do Google Agenda</h2>' +
    '<div class="card"><p class="small">Suas clientes já estão na Google Agenda? ' +
    "Traga tudo de uma vez pelo arquivo <b>.ics</b>, sem recadastrar uma por uma. " +
    "A importação só lê o arquivo: <b>nada é apagado nem alterado na sua Google Agenda</b>.</p>" +
    '<div class="row"><button class="btn btn-primary" id="import-ics">Importar agenda do Google (.ics)</button></div></div>' +
    comoUsarHtml() +
    '<h2 class="sec">Suporte e sugestões</h2>' +
    '<div class="card"><p class="small">Achou um problema, tem uma dúvida ou uma ideia ' +
    "para melhorar o programa? Conte aqui, que a gente lê e responde pelo andamento.</p>" +
    '<div class="row"><button class="btn btn-primary" id="open-support">Suporte e sugestões</button></div></div>' +
    '<h2 class="sec">Sua conta</h2>' +
    '<div class="card"><div class="kv"><span>Nome</span><b>' + esc(designerName() || "—") + "</b></div>" +
    '<div class="kv"><span>E-mail de login</span><b>' + esc(state.user.email || "—") + "</b></div>" +
    '<div class="row"><button class="btn btn-soft" id="export-csv">Exportar minhas clientes</button></div>' +
    '<div class="row"><button class="btn btn-soft" id="load-examples2">Carregar clientes de exemplo</button></div>' +
    '<div class="row"><button class="btn btn-danger" id="delete-examples">Apagar clientes de exemplo</button></div>' +
    '<div class="row"><button class="btn btn-ghost" id="sign-out">Sair da conta</button></div></div>' +
    sobreHtml();
  return accordionMais(maisBody);
}
/* Preços em tela própria (modal espaçoso): um serviço por cartão,
   nome em largura total, preço e duração abaixo. Antes era uma
   grade espremida no Mais e os nomes cortavam no iPhone. */
function openPrices() {
  openModal(
    "<h2>Tabela de preços</h2>" +
    '<p class="sub">Nome do serviço, preço e duração. Ao agendar, o programa ' +
    "preenche valor e duração pelo serviço escolhido.</p>" +
    servicePrices().map((sv, i) =>
      '<div class="price-card" data-price-row="' + i + '">' +
      '<label class="f">Serviço</label>' +
      '<input class="f price-name" value="' + esc(sv.nome) + '" placeholder="Nome do serviço" aria-label="Nome do serviço">' +
      '<div class="grid2"><div><label class="f">Preço (R$)</label>' +
      '<input class="f price-val" type="number" min="0" step="0.01" value="' + Number(sv.preco || 0) + '" aria-label="Preço em reais"></div>' +
      '<div><label class="f">Duração (min)</label>' +
      '<input class="f price-dur" type="number" min="10" max="600" step="5" value="' + Number(sv.duracao || 120) + '" aria-label="Duração em minutos"></div></div>' +
      '<div class="price-del-row"><button class="price-del" data-price-del="' + i + '">Apagar este serviço</button></div></div>'
    ).join("") +
    '<div class="row"><button class="btn btn-soft" id="price-add">+ Novo serviço</button></div>' +
    '<div class="row"><button class="btn btn-primary" id="price-save">Salvar preços</button></div>'
  );
  const readPrices = () => Array.from(document.querySelectorAll("[data-price-row]")).map((row) => ({
    nome: row.querySelector(".price-name").value.trim(),
    preco: Math.max(0, Number(row.querySelector(".price-val").value) || 0),
    duracao: Math.max(10, Math.min(600, Number(row.querySelector(".price-dur").value) || 120)),
  })).filter((x) => x.nome);
  $("#price-save").onclick = () => {
    const list = readPrices();
    if (!list.length) { toast("Deixe pelo menos um serviço na tabela."); return; }
    const ok = saveServicePrices(list);
    toast(ok ? "Preços salvos." : "Não consegui salvar os preços neste aparelho.");
    if (ok) { closeModal(); syncLinkProfile().then(render); }
  };
  $("#price-add").onclick = () => {
    const list = readPrices();
    list.push({ nome: "Novo serviço", preco: 0, duracao: 120 });
    saveServicePrices(list);
    openPrices();
    const names = document.querySelectorAll(".price-name");
    const last = names[names.length - 1];
    if (last) { last.focus(); last.select(); last.scrollIntoView({ block: "center" }); }
  };
  document.querySelectorAll("[data-price-del]").forEach((b) => {
    b.onclick = () => {
      const list = readPrices();
      list.splice(Number(b.dataset.priceDel), 1);
      if (!list.length) { toast("Deixe pelo menos um serviço na tabela."); return; }
      saveServicePrices(list);
      openPrices();
    };
  });
}

function bindMais() {
  if (!state.openSections) state.openSections = new Set();
  /* Acordeão exclusivo: abrir uma seção fecha as outras do mesmo
     nível (vale para as seções da Mais e para os assuntos do
     Como usar), para não virar rolagem infinita. */
  document.querySelectorAll("details.acc").forEach((d) => {
    d.ontoggle = () => {
      if (d.open) {
        document.querySelectorAll("details.acc").forEach((o) => {
          if (o !== d && o.parentElement === d.parentElement) o.open = false;
        });
        if (d.dataset.acc) state.openSections.add(d.dataset.acc);
      } else if (d.dataset.acc) state.openSections.delete(d.dataset.acc);
    };
  });

  const go = (view) => () => { state.view = view; render(); window.scrollTo(0, 0); };
  const sc = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  sc("#sc-new-client", () => openClientForm(null));
  sc("#sc-new-appt", () => openApptForm(null));
  sc("#sc-clients", go("clientes"));
  sc("#sc-agenda", go("agenda"));
  sc("#sc-resumo", go("resumo"));
  sc("#sc-support", openSupport);
  const editProfile = $("#edit-profile");
  if (editProfile) editProfile.onclick = () => {
    const box = $("#studio-box");
    if (!box) return;
    box.hidden = !box.hidden;
    const acc = box.closest("details.acc");
    if (acc && !box.hidden) acc.open = true;
    editProfile.setAttribute("aria-expanded", String(!box.hidden));
    editProfile.textContent = box.hidden ? "Editar" : "Fechar";
    if (!box.hidden) box.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const logoInput = $("#studio-logo");
  if (logoInput) logoInput.onchange = () => {
    const file = logoInput.files && logoInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 320;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const ok = saveStudioProfile({ logo: canvas.toDataURL("image/png") });
        toast(ok ? "Logo guardada. Ela já aparece no topo." :
          "Não consegui guardar a logo neste aparelho. Tente uma imagem menor.");
        if (ok) render();
      };
      img.onerror = () => toast("Não consegui ler essa imagem. Tente outra logo.");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };
  const logoRemove = $("#studio-logo-remove");
  if (logoRemove) logoRemove.onclick = () => {
    saveStudioProfile({ logo: "" });
    toast("Logo removida.");
    render();
  };
  const profileSave = $("#profile-save");
  if (profileSave) profileSave.onclick = () => act(async () => {
    const nome = $("#profile-nome").value.trim();
    if (!nome) throw new Error("Informe seu nome.");
    const updated = await api("designers?id=eq." + q(state.user.id), {
      method: "PATCH", body: { nome },
    });
    if (!updated.length) throw new Error("Não consegui salvar o nome. Atualize e tente de novo.");
    if (!saveStudioProfile({ nome: $("#studio-nome").value.trim() }))
      throw new Error("Nome salvo, mas o nome do estúdio não coube neste aparelho.");
  }, "Perfil salvo.");
  const togglePlans = $("#toggle-plans");
  if (togglePlans) togglePlans.onclick = () => {
    const box = $("#plans-box");
    if (!box) return;
    box.hidden = !box.hidden;
    const acc = box.closest("details.acc");
    if (acc && !box.hidden) acc.open = true;
    togglePlans.setAttribute("aria-expanded", String(!box.hidden));
    togglePlans.textContent = box.hidden ?
      "Ver meu plano e os planos disponíveis" : "Esconder os planos";
    if (!box.hidden) box.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  document.querySelectorAll("[data-plan]").forEach((b) => {
    b.onclick = () => act(async () => {
      const updated = await api("designers?id=eq." + q(state.user.id), {
        method: "PATCH", body: { plano: b.dataset.plan },
      });
      if (!updated.length) throw new Error("Não consegui trocar o plano. Atualize e tente de novo.");
    }, "Plano atualizado.");
  });
  const priceOpen = $("#price-open");
  if (priceOpen) priceOpen.onclick = () => openPrices();
  const matOpen = $("#mat-open");
  if (matOpen) matOpen.onclick = () => openMateriais();
  const readCalcForm = () => {
    const atual = priceCalc();
    const fixoRows = Array.from(document.querySelectorAll("[data-fixo-row]"));
    return {
      material: $("#calc-material") ? numCalc($("#calc-material").value) : atual.material,
      fixos: $("#calc-fixos") ? numCalc($("#calc-fixos").value) : atual.fixos,
      fixosItens: fixoRows.length ? fixoRows.map((row) => ({
        nome: row.querySelector(".fixo-nome").value.trim(),
        valor: numCalc(row.querySelector(".fixo-val").value),
      })).filter((f) => f.nome) : atual.fixosItens,
      clientesDia: Math.max(1, numCalc($("#calc-clientes").value) || 1),
      diasMes: Math.max(1, numCalc($("#calc-dias").value) || 1),
      querMes: numCalc($("#calc-quer").value),
      materiais: atual.materiais,
    };
  };
  const calcSave = $("#calc-save");
  if (calcSave) calcSave.onclick = async () => {
    const res = await savePriceCalc(readCalcForm());
    toast(res.local || res.banco
      ? "Calculado. Veja o ganho por hora de cada serviço."
      : "Não consegui salvar neste aparelho.");
    render();
  };
  document.querySelectorAll("[data-fixo-sug]").forEach((b) => {
    b.onclick = async () => {
      const v = readCalcForm();
      v.fixosItens = (v.fixosItens || []).concat([{ nome: b.dataset.fixoSug, valor: 0 }]);
      await savePriceCalc(v);
      render();
      const vals = document.querySelectorAll(".fixo-val");
      const ultimo = vals[vals.length - 1];
      if (ultimo) { ultimo.focus(); ultimo.scrollIntoView({ block: "center" }); }
    };
  });
  const fixoAdd = $("#fixo-add");
  if (fixoAdd) fixoAdd.onclick = async () => {
    const v = readCalcForm();
    v.fixosItens = (v.fixosItens || []).concat([{ nome: "", valor: 0 }]);
    /* nome vazio é filtrado na normalização; usa rótulo editável */
    v.fixosItens[v.fixosItens.length - 1].nome = "Outro gasto";
    await savePriceCalc(v);
    render();
    const nomes = document.querySelectorAll(".fixo-nome");
    const ultimo = nomes[nomes.length - 1];
    if (ultimo) { ultimo.focus(); ultimo.select(); ultimo.scrollIntoView({ block: "center" }); }
  };
  document.querySelectorAll("[data-fixo-del]").forEach((b) => {
    b.onclick = async () => {
      const v = readCalcForm();
      v.fixosItens.splice(Number(b.dataset.fixoDel), 1);
      await savePriceCalc(v);
      render();
    };
  });
  const save = $("#cfg-save");
  if (save) save.onclick = () => act(async () => {
    await api("configuracoes?designer_id=eq." + q(state.user.id), {
      method: "PATCH",
      body: {
        horario_inicio: $("#cfg-inicio").value || "08:00",
        horario_fim: $("#cfg-fim").value || "19:00",
        respiro_min: Math.max(0, Math.min(60, Number($("#cfg-respiro").value) || 0)),
        garantia_dias: Math.max(0, Math.min(60, Number($("#cfg-garantia").value) || 0)),
        preco_reparo: Math.max(0, Number($("#cfg-reparo").value) || 0),
      },
    });
  }, "Ajustes salvos.");
  const exp = $("#export-csv");
  if (exp) exp.onclick = exportCsv;
  const imp = $("#import-ics"); if (imp) imp.onclick = openImportIcs;
  const ex = $("#load-examples2"); if (ex) ex.onclick = loadExamples;
  const del = $("#delete-examples"); if (del) del.onclick = deleteExamples;
  const out = $("#sign-out"); if (out) out.onclick = signOut;
  const sup = $("#open-support"); if (sup) sup.onclick = openSupport;
  bindLink();
}
/* ---------- link público de agendamento ----------
   A designer libera períodos; a cliente só vê esses como livres
   e o resto como "Ocupado". Pedido cai pendente para aprovar.
   Troca: só horário ocupado de verdade, e ninguém fala com a
   outra cliente sem a designer aprovar antes. */
function normWhats(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return d;
}
function clienteByWhats(whats) {
  const alvo = normWhats(whats);
  return state.clientes.find((c) => normWhats(c.whatsapp) === alvo) || null;
}
/* FONTE ÚNICA DE VERDADE da troca: um começo só é válido se couber
   inteiro num período liberado, não for passado/próximo demais, não
   bater (contando o respiro) com agendamento ativo — exceto o da
   própria cliente que vai adiantar — nem com pedido pendente.
   As opções oferecidas (mensagem e tela de registrar) E a conclusão
   da troca usam exatamente esta função: opção oferecida é opção
   aceitável, sem depender da trava do banco para descobrir. */
function slotLiberadoValido(inicio, durMin, ignoreApptId) {
  const t = new Date(inicio).getTime();
  const fim = t + durMin * 60000;
  if (t < Date.now() + 30 * 60000) return false;
  const dentroDoLiberado = (state.link.liberados || []).some((l) =>
    t >= new Date(l.inicio).getTime() && fim <= new Date(l.fim).getTime());
  if (!dentroDoLiberado) return false;
  const respiro = respiroMin() * 60000;
  const busy = activeAppts().filter((a) => a.id !== ignoreApptId)
    .map((a) => [new Date(a.inicio).getTime(), new Date(a.fim).getTime()]);
  (state.link.pedidos || [])
    .filter((p) => p.tipo === "agendamento" && p.status === "pendente")
    .forEach((p) => busy.push([new Date(p.inicio_desejado).getTime(),
      new Date(p.fim_desejado).getTime()]));
  return !busy.some(([bi, bf]) => t < bf + respiro && bi < fim + respiro);
}
function trocaSlotValido(alvo, inicio) {
  if (!alvo || !inicio) return false;
  const t = new Date(inicio).getTime();
  const original = new Date(alvo.inicio).getTime();
  if (t === original) return false;
  // Regra de 28/12/2026 (Ingrid/Junior): adiantar é o preferido,
  // mas sem vaga anterior a próxima vaga depois também pode ser
  // sugerida, até 14 dias depois do horário original — cliente
  // às vezes atrasa a manutenção até umas duas semanas. É só
  // sugestão: ela pode recusar e o horário continua dela.
  if (t > original + 14 * 24 * 60 * 60000) return false;
  const durMin = Math.round((new Date(alvo.fim) - new Date(alvo.inicio)) / 60000);
  return slotLiberadoValido(inicio, durMin, alvo.id);
}
/* Começos candidatos dentro dos períodos liberados (passo de
   30 min, sem duplicar quando períodos se sobrepõem). Quem decide
   se o candidato vale é trocaSlotValido. */
function liberatedFreeStarts(durMin, ignoreApptId) {
  const seen = new Set();
  const out = [];
  (state.link.liberados || []).forEach((l) => {
    let t = Math.ceil(new Date(l.inicio).getTime() / (30 * 60000)) * (30 * 60000);
    const fimLib = new Date(l.fim).getTime();
    for (; t + durMin * 60000 <= fimLib; t += 30 * 60000) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (slotLiberadoValido(new Date(t), durMin, ignoreApptId)) out.push(new Date(t));
    }
  });
  return out.sort((a, b) => a - b);
}
/* Regra da troca (28/12/2026): preferencialmente ADIANTAR
   (período liberado antes ou no mesmo dia dela). Sem vaga para
   adiantar, oferece a próxima vaga disponível depois, até 14
   dias após o horário original, como sugestão que ela pode
   recusar. Ver trocaOpcoes. */
/* Segunda perna da troca: quem pediu entra no horário da cliente
   atual, mas com a duração do SERVIÇO QUE ELA PEDIU (inicio_desejado
   até fim_desejado). Se esse serviço é mais longo que o horário e
   invade o atendimento seguinte, a trava do banco recusa a criação
   DEPOIS de mover a cliente atual — e o aviso genérico parecia culpar
   o horário novo dela (bug real 28/12/2026: alvo 15h-16h30, próxima
   cliente 16h45, serviço pedido de 2h até 17h). Por isso a troca só
   anda se as DUAS pernas couberem. */
function trocaPedidoConflito(pedido, alvo) {
  if (!pedido || !alvo) return null;
  const ini = new Date(pedido.inicio_desejado).getTime();
  const fim = new Date(pedido.fim_desejado).getTime();
  if (!(fim > ini)) return null;
  return activeAppts().find((a) => a.id !== alvo.id &&
    ini < new Date(a.fim).getTime() && new Date(a.inicio).getTime() < fim) || null;
}
function trocaNaoCabeMsg(pedido, alvo) {
  const conflito = trocaPedidoConflito(pedido, alvo);
  if (!conflito) return "";
  return "O serviço pedido (" + (pedido.servico || "serviço") + ", até " +
    fmtTime(pedido.fim_desejado) + ") não cabe no horário dela: bate com o " +
    "atendimento das " + fmtTime(conflito.inicio) + ". Essa troca não dá " +
    "para concluir assim — recuse o pedido ou peça para a cliente " +
    "escolher um serviço mais curto ou outro horário.";
}
function trocaOpcoes(alvo) {
  if (!alvo) return [];
  const durAlvo = Math.round((new Date(alvo.fim) - new Date(alvo.inicio)) / 60000);
  const original = new Date(alvo.inicio).getTime();
  const fimDoDiaDela = addDays(startOfDay(new Date(alvo.inicio)), 1).getTime();
  const validas = liberatedFreeStarts(durAlvo, alvo.id)
    .filter((d) => trocaSlotValido(alvo, d));
  // Preferência: adiantar (antes ou no mesmo dia), da mais perto
  // do horário original. Só sem nenhuma dessas é que entra a
  // próxima vaga depois, da mais cedo para a mais tarde.
  const adiantadas = validas.filter((d) => d.getTime() < fimDoDiaDela)
    .sort((a, b) => Math.abs(a - original) - Math.abs(b - original));
  if (adiantadas.length) return adiantadas;
  return validas.filter((d) => d.getTime() >= fimDoDiaDela)
    .sort((a, b) => a - b);
}
function trocaEhPosterior(alvo, opcoes) {
  if (!alvo || !opcoes || !opcoes.length) return false;
  const fimDoDiaDela = addDays(startOfDay(new Date(alvo.inicio)), 1).getTime();
  return opcoes[0].getTime() >= fimDoDiaDela;
}
function pedidoQuando(p) {
  return fmtDate(p.inicio_desejado) + " às " + fmtTime(p.inicio_desejado);
}
/* Link de uso único: convite por cliente, vale 24h e morre quando
   ela envia o pedido. Assim ela não fica abrindo o mesmo link
   toda hora vigiando a agenda. */
function convitesHtml() {
  const prontos = state.link.convitesReady !== false;
  const novo = state.novoConvite;
  const novoUrl = novo ? conviteUrl(novo) : "";
  /* Só convite AGUARDANDO aparece na lista (Junior, 28/12/2026):
     cancelado/usado/vencido some — cancelou, sumiu. */
  const aguardando = (state.link.convites || [])
    .filter((c) => conviteEstado(c) === "aguardando").slice(0, 5);
  return (prontos ? "" :
      '<div class="alert">Para ativar o link de uso único, o dono do ' +
      "programa precisa rodar de novo o arquivo <b>link-agendamento.sql</b> " +
      "no SQL Editor do Supabase.</div>") +
    '<div class="row"><button class="btn btn-primary" id="convite-gerar">' +
    "Gerar link de uso único</button></div>" +
    '<p class="small">Vale 24 horas e fecha depois que ela enviar o pedido.</p>' +
    (novoUrl
      ? '<p class="link-url">' + esc(novoUrl) + "</p>" +
        '<div class="row"><button class="btn btn-soft" id="convite-copy">' +
        "Copiar link de uso único</button></div>" +
        '<div class="row"><button class="btn btn-soft" id="convite-wa">' +
        "Enviar pelo WhatsApp</button></div>"
      : "") +
    (aguardando.length
      ? aguardando.map((c) =>
          '<div class="kv"><span>Convite de ' + esc(fmtDate(c.created_at)) +
          " às " + esc(fmtTime(c.created_at)) +
          ' <span class="chip salmon">aguardando</span>' +
          '<br><small>vence ' + esc(fmtDate(c.expira_em)) + " às " +
          esc(fmtTime(c.expira_em)) + "</small></span></div>" +
          '<div class="row">' +
          '<button class="btn btn-soft" data-convite-copy="' + c.id + '">Copiar</button>' +
          '<button class="btn btn-soft" data-convite-wa="' + c.id + '">WhatsApp</button>' +
          '<button class="btn btn-ghost" data-convite-del="' + c.id + '">Cancelar</button>' +
          "</div>"
        ).join("")
      : "");
}
function linkHtml() {
  const head = '<h2 class="sec">Link de agendamento</h2>';
  if (!state.link.ready) {
    return head + '<div class="card"><p class="small">Seu link para a cliente ' +
      "agendar sozinha, só nos horários que você liberar. O resto da agenda " +
      "aparece como <b>Ocupado</b> para ela, mesmo estando vazio.</p>" +
      '<div class="alert">Para ativar, o dono do programa precisa rodar uma vez ' +
      "o arquivo <b>link-agendamento.sql</b> no SQL Editor do Supabase. " +
      "Depois é só atualizar esta tela.</div></div>";
  }
  const futuros = (state.link.liberados || [])
    .filter((l) => new Date(l.fim) > new Date());
  const pendentes = (state.link.pedidos || []).filter((p) => p.status === "pendente");
  const trocas = (state.link.pedidos || [])
    .filter((p) => p.tipo === "troca" && p.status === "troca_perguntando");
  const today = startOfDay(new Date());
  const dateVal = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
  return head + '<div class="card">' +
    '<p class="small">Gere um link de uso único para a cliente. Ela só ' +
    "enxerga livre o que você liberar; o resto aparece <b>Ocupado</b>. " +
    "O pedido cai aqui para você aprovar. Se alguém desmarcar, aquele " +
    "horário fica livre no link sozinho — remova abaixo se não quiser " +
    "oferecer.</p>" +
    convitesHtml() +
    "<h3 class=\"sec2\">Liberar horários</h3>" +
    '<label class="f" for="lib-data">Dia</label>' +
    '<input class="f" type="date" id="lib-data" value="' + dateVal + '">' +
    '<div class="grid2"><div><label class="f" for="lib-inicio">Das</label>' +
    '<input class="f" type="time" id="lib-inicio" value="08:00"></div>' +
    '<div><label class="f" for="lib-fim">Até</label>' +
    '<input class="f" type="time" id="lib-fim" value="12:00"></div></div>' +
    '<div class="row"><button class="btn btn-primary" id="lib-add">Liberar esse período</button></div>' +
    (futuros.length
      ? futuros.map((l) =>
          '<div class="kv"><span>' + esc(fmtDate(l.inicio)) + " · " +
          esc(fmtTime(l.inicio)) + "–" + esc(fmtTime(l.fim)) + "</span>" +
          '<button class="btn btn-ghost" data-lib-del="' + l.id + '">Remover</button></div>'
        ).join("")
      : '<p class="small">Nenhum período liberado ainda. Libere, por exemplo, ' +
        "sexta de manhã ou sábado à tarde.</p>") +
    "</div>" +
    '<div class="card"><h3>Pedidos aguardando você' +
    (pendentes.length ? ' <span class="chip salmon">' + pendentes.length + "</span>" : "") +
    "</h3>" +
    (pendentes.length
      ? pendentes.map((p) => {
          const alvo = p.tipo === "troca"
            ? state.agendamentos.find((a) => a.id === p.agendamento_alvo_id) : null;
          const dona = alvo && clienteById(alvo.cliente_id);
          const naoCabe = p.tipo === "troca" && alvo ? trocaNaoCabeMsg(p, alvo) : "";
          const opcoesTroca = p.tipo === "troca" && alvo ? trocaOpcoes(alvo) : [];
          const semAdiantar = p.tipo === "troca" && alvo && !opcoesTroca.length;
          const posteriorTroca = trocaEhPosterior(alvo, opcoesTroca);
          const alvoHtml = p.tipo === "troca"
            ? '<p class="small">Horário de <b>' +
              esc(dona ? dona.nome : "outra cliente") + "</b>" +
              (alvo && alvo.servico ? " · " + esc(alvo.servico) : "") +
              " · " + esc(pedidoQuando(p)) + "</p>" +
              (naoCabe
                ? '<p class="small"><b>Não cabe nesse horário:</b> ' + esc(naoCabe) + "</p>"
                : semAdiantar
                ? '<p class="small"><b>Sem vaga para adiantar nem próxima vaga:</b> ' +
                  "não há período liberado antes do dia dela nem nos 14 dias " +
                  "seguintes. Libere um período para poder sugerir a troca.</p>"
                : posteriorTroca
                ? '<p class="small"><b>Sem vaga para adiantar; próxima vaga: ' +
                  esc(fmtDate(opcoesTroca[0])) + " às " + esc(fmtTime(opcoesTroca[0])) +
                  ".</b> É um atraso sugerido: ela pode recusar e o horário " +
                  "original continua dela.</p>"
                : "") : "";
          return '<div class="pedido-row"><b>' + esc(p.nome) + "</b> " +
          '<span class="chip ' + (p.tipo === "troca" ? "warn" : "salmon") + '">' +
          (p.tipo === "troca" ? "pediu troca" : "quer agendar") + "</span>" +
          alvoHtml +
          '<p class="small">' + esc(p.servico) + " · " + esc(fmtMoney(p.preco)) +
          " · " + esc(pedidoQuando(p)) + " · WhatsApp " + esc(p.whatsapp) + "</p>" +
          '<div class="row"><button class="btn btn-primary" data-pedido-ok="' + p.id + '"' +
          ((semAdiantar || naoCabe) ? " disabled" : "") + ">" +
          (p.tipo === "troca" ? "Aprovar e perguntar à outra cliente" : "Aprovar e agendar") +
          '</button></div><div class="row"><button class="btn btn-ghost" data-pedido-no="' +
          p.id + '">Recusar</button></div></div>';
        }).join("")
      : '<p class="small">Nenhum pedido novo. Quando uma cliente pedir pelo link, ' +
        "ele aparece aqui e o número acende na aba Mais.</p>") +
    "</div>" +
    (trocas.length
      ? '<div class="card"><h3>Trocas em andamento</h3>' +
        trocas.map((p) => {
          const alvo = state.agendamentos.find((a) => a.id === p.agendamento_alvo_id);
          const dona = alvo && clienteById(alvo.cliente_id);
          const naoCabe = alvo ? trocaNaoCabeMsg(p, alvo) : "";
          return '<div class="pedido-row"><b>' + esc(p.nome) + "</b> quer o horário de " +
            esc(pedidoQuando(p)) +
            (dona ? " (hoje é da " + esc(firstName(dona.nome)) + ")" : "") +
            '<p class="small">' + esc(p.servico || "") + " · até " +
            esc(fmtTime(p.fim_desejado)) + "</p>" +
            (naoCabe
              ? '<p class="small"><b>Não cabe nesse horário:</b> ' + esc(naoCabe) + "</p>"
              : '<p class="small">Envie a mensagem pronta para a cliente do horário. ' +
                "Se ela topar, registre o aceite aqui e o programa faz a troca.</p>" +
                '<div class="row"><button class="btn btn-soft" data-troca-msg="' + p.id +
                '">Mensagem pronta para a outra cliente</button></div>' +
                '<div class="row"><button class="btn btn-primary" data-troca-aceite="' + p.id +
                '">Ela topou — registrar a troca</button></div>') +
            '<div class="row"><button class="btn btn-ghost" data-pedido-no="' + p.id +
            '">Ela não topou / cancelar troca</button></div></div>';
        }).join("") + "</div>"
      : "");
}
async function ensureClienteDoPedido(p) {
  const existente = clienteByWhats(p.whatsapp);
  if (existente) return existente;
  const created = await api("clientes", {
    method: "POST",
    body: { designer_id: state.user.id, nome: p.nome, whatsapp: p.whatsapp },
  });
  return created[0];
}
/* Ao desmarcar um atendimento futuro, o período dele vira horário
   liberado no link público. Não libera passado, não duplica período
   já liberado que cubra o horário, e conflito com outra cliente
   continua bloqueando no servidor (publico_pedir). */
function periodoLiberadoCobre(inicio, fim) {
  return (state.link.liberados || []).some((l) => !l.deleted_at &&
    new Date(l.inicio) <= inicio && new Date(l.fim) >= fim);
}
async function liberarHorarioDesmarcado(appt) {
  if (!state.link.ready || !appt) return false;
  const agora = new Date();
  let inicio = new Date(appt.inicio);
  const fim = new Date(appt.fim);
  if (!(fim > agora)) return false;
  if (inicio < agora) inicio = agora;
  if (periodoLiberadoCobre(inicio, fim)) return false;
  await api("horarios_liberados", {
    method: "POST",
    body: { designer_id: state.user.id,
      inicio: inicio.toISOString(), fim: fim.toISOString() },
  });
  return true;
}
function bindLink() {
  if (!state.link.ready) return;
  const gerar = $("#convite-gerar");
  if (gerar) gerar.onclick = () => {
    if (state.link.convitesReady === false) {
      toast("O link de uso único ainda não foi ativado no banco. " +
        "O dono precisa rodar de novo o link-agendamento.sql no Supabase.");
      return;
    }
    act(async () => {
      const created = await api("convites_agendamento", {
        method: "POST", body: { designer_id: state.user.id },
      });
      state.novoConvite = created[0] || null;
      if (!state.novoConvite) throw new Error("Não consegui gerar o link. Tente de novo.");
    }, "Link de uso único gerado. Vale por 24 horas. 🌸");
  };
  const copiarConvite = async (convite) => {
    try {
      await navigator.clipboard.writeText(conviteUrl(convite));
      toast("Link de uso único copiado. Cole no WhatsApp da cliente. 🌸");
    } catch (e) { toast("Não consegui copiar. Segure o link e copie manualmente."); }
  };
  const whatsConvite = (convite) => {
    const url = conviteUrl(convite);
    if (!url) return;
    const opened = window.open(
      "https://api.whatsapp.com/send?text=" +
        encodeURIComponent(msgConviteWhats(url)), "_blank", "noopener");
    if (!opened) toast("O navegador bloqueou a abertura. Copie o link e cole no WhatsApp.");
  };
  const conviteCopy = $("#convite-copy");
  if (conviteCopy) conviteCopy.onclick = () => copiarConvite(state.novoConvite);
  const conviteWa = $("#convite-wa");
  if (conviteWa) conviteWa.onclick = () => whatsConvite(state.novoConvite);
  const convitePorId = (id) =>
    (state.link.convites || []).find((c) => c.id === id) || null;
  document.querySelectorAll("[data-convite-copy]").forEach((b) => {
    b.onclick = () => copiarConvite(convitePorId(b.dataset.conviteCopy));
  });
  document.querySelectorAll("[data-convite-wa]").forEach((b) => {
    b.onclick = () => whatsConvite(convitePorId(b.dataset.conviteWa));
  });
  document.querySelectorAll("[data-convite-del]").forEach((b) => {
    b.onclick = () => act(async () => {
      await api("convites_agendamento?id=eq." + q(b.dataset.conviteDel),
        { method: "PATCH", body: { deleted_at: new Date().toISOString() } });
      if (state.novoConvite && state.novoConvite.id === b.dataset.conviteDel)
        state.novoConvite = null;
    }, "Convite cancelado. Aquele link não abre mais.");
  });
  const add = $("#lib-add");
  if (add) add.onclick = () => act(async () => {
    const dia = $("#lib-data").value;
    const ini = $("#lib-inicio").value, fim = $("#lib-fim").value;
    if (!dia || !ini || !fim) throw new Error("Escolha o dia e os horários.");
    const inicio = new Date(dia + "T" + ini + ":00");
    const fimD = new Date(dia + "T" + fim + ":00");
    if (!(fimD > inicio)) throw new Error("O horário final precisa ser depois do inicial.");
    if (fimD < new Date()) throw new Error("Esse período já passou. Escolha um dia futuro.");
    await api("horarios_liberados", {
      method: "POST",
      body: { designer_id: state.user.id,
        inicio: inicio.toISOString(), fim: fimD.toISOString() },
    });
  }, "Período liberado. Já aparece livre no seu link.");
  document.querySelectorAll("[data-lib-del]").forEach((b) => {
    b.onclick = () => act(async () => {
      await api("horarios_liberados?id=eq." + q(b.dataset.libDel),
        { method: "PATCH", body: { deleted_at: new Date().toISOString() } });
    }, "Período removido do link.");
  });
  document.querySelectorAll("[data-pedido-no]").forEach((b) => {
    b.onclick = () => act(async () => {
      await api("pedidos_agendamento?id=eq." + q(b.dataset.pedidoNo),
        { method: "PATCH", body: { status: "recusado" } });
    }, "Pedido recusado. Se quiser, avise a cliente no WhatsApp.");
  });
  document.querySelectorAll("[data-pedido-ok]").forEach((b) => {
    b.onclick = () => {
      const p = (state.link.pedidos || []).find((x) => x.id === b.dataset.pedidoOk);
      if (!p) return;
      if (p.tipo === "troca") {
        const alvoTroca = state.agendamentos.find((a) => a.id === p.agendamento_alvo_id);
        if (alvoTroca && trocaNaoCabeMsg(p, alvoTroca)) {
          toast(trocaNaoCabeMsg(p, alvoTroca));
          return;
        }
        if (!alvoTroca || !trocaOpcoes(alvoTroca).length) {
          toast("Sem vaga para adiantar nem próxima vaga em até 14 dias: libere um período primeiro.");
          return;
        }
        act(async () => {
          await api("pedidos_agendamento?id=eq." + q(p.id),
            { method: "PATCH", body: { status: "troca_perguntando" } });
        }, "Troca aprovada por você. Agora envie a mensagem pronta à outra cliente.");
        return;
      }
      act(async () => {
        const cliente = await ensureClienteDoPedido(p);
        const created = await api("agendamentos", {
          method: "POST",
          body: { designer_id: state.user.id, cliente_id: cliente.id,
            tipo: "atendimento", servico: p.servico,
            inicio: p.inicio_desejado, fim: p.fim_desejado,
            valor: p.preco, status: "agendado" },
        });
        await api("pedidos_agendamento?id=eq." + q(p.id), {
          method: "PATCH",
          body: { status: "aprovado", cliente_id: cliente.id,
            agendamento_criado_id: created[0].id },
        });
      }, "Agendado! Avise a " + firstName(p.nome) + " no WhatsApp que está confirmado. 💅");
    };
  });
  document.querySelectorAll("[data-troca-msg]").forEach((b) => {
    b.onclick = () => {
      const p = (state.link.pedidos || []).find((x) => x.id === b.dataset.trocaMsg);
      const alvo = p && state.agendamentos.find((a) => a.id === p.agendamento_alvo_id);
      const dona = alvo && clienteById(alvo.cliente_id);
      if (!p || !alvo || !dona) { toast("Não achei a cliente desse horário."); return; }
      if (trocaNaoCabeMsg(p, alvo)) { toast(trocaNaoCabeMsg(p, alvo)); return; }
      const opcoes = trocaOpcoes(alvo);
      if (!opcoes.length) {
        toast("Sem vaga para adiantar nem próxima vaga em até 14 dias: " +
          "libere um período para poder sugerir a troca.");
        return;
      }
      openMessage("Perguntar sobre a troca", dona, msgTroca(dona, alvo, opcoes));
    };
  });
  document.querySelectorAll("[data-troca-aceite]").forEach((b) => {
    b.onclick = () => abrirRegistrarTroca(b.dataset.trocaAceite);
  });
}
/* Registrar a troca com dados FRESCOS: recarrega antes de mostrar as
   opções e de novo ao clicar, revalidando com trocaSlotValido (a
   mesma função que gerou as opções). Assim, horário ocupado depois
   que a tela abriu não vira erro seco do banco: a tela reabre já
   só com horários que a conclusão aceita. */
async function abrirRegistrarTroca(pedidoId) {
  try { await loadAll(); } catch (e) { /* segue com o que já tem */ }
  const p = (state.link.pedidos || []).find((x) => x.id === pedidoId);
  const alvo = p && state.agendamentos.find((a) => a.id === p.agendamento_alvo_id);
  if (!p || !alvo) { toast("Não achei o horário da troca."); return; }
  if (trocaNaoCabeMsg(p, alvo)) {
    closeModal();
    toast(trocaNaoCabeMsg(p, alvo));
    render();
    return;
  }
  const opcoes = trocaOpcoes(alvo).slice(0, 12).sort((a, b) => a - b);
  if (!opcoes.length) {
    closeModal();
    toast("Sem vaga para adiantar nem próxima vaga em até 14 dias: " +
      "libere um período para poder sugerir a troca.");
    render();
    return;
  }
  openModal("<h2>Registrar a troca</h2>" +
    '<p class="sub">Para qual horário liberado a cliente atual vai? ' +
    "O horário dela passa para " + esc(firstName(p.nome)) + ".</p>" +
    '<div class="pills">' + opcoes.map((d) =>
      '<button type="button" class="pill" data-troca-novo="' + d.getTime() + '">' +
      esc(fmtDate(d)) + "<small>" + esc(fmtTime(d)) + "</small></button>").join("") +
    "</div>");
  document.querySelectorAll("[data-troca-novo]").forEach((btn) => {
    btn.onclick = () => act(async () => {
      const novoInicio = new Date(Number(btn.dataset.trocaNovo));
      // Dados frescos + mesma validação das opções oferecidas.
      await loadAll();
      const pFresco = (state.link.pedidos || []).find((x) => x.id === pedidoId);
      const alvoFresco = pFresco &&
        state.agendamentos.find((a) => a.id === pFresco.agendamento_alvo_id);
      if (!pFresco || !alvoFresco) throw new Error("Não achei o horário da troca.");
      if (trocaNaoCabeMsg(pFresco, alvoFresco)) {
        closeModal(); render();
        throw new Error(trocaNaoCabeMsg(pFresco, alvoFresco));
      }
      if (!trocaSlotValido(alvoFresco, novoInicio)) {
        await abrirRegistrarTroca(pedidoId);
        throw new Error("Esse horário acabou de ficar ocupado. " +
          "Escolha um dos horários livres aqui em cima.");
      }
      const p = pFresco, alvo = alvoFresco;
      const durAlvo = Math.round((new Date(alvo.fim) - new Date(alvo.inicio)) / 60000);
      const novoFim = new Date(novoInicio.getTime() + durAlvo * 60000);
      // Move a cliente atual primeiro; se a nova marcação falhar, volta.
      await api("agendamentos?id=eq." + q(alvo.id), {
        method: "PATCH",
        body: { inicio: novoInicio.toISOString(), fim: novoFim.toISOString() },
      });
      try {
        const cliente = await ensureClienteDoPedido(p);
        const created = await api("agendamentos", {
          method: "POST",
          body: { designer_id: state.user.id, cliente_id: cliente.id,
            tipo: "atendimento", servico: p.servico,
            inicio: p.inicio_desejado, fim: p.fim_desejado,
            valor: p.preco, status: "agendado" },
        });
        await api("pedidos_agendamento?id=eq." + q(p.id), {
          method: "PATCH",
          body: { status: "concluido", cliente_id: cliente.id,
            agendamento_criado_id: created[0].id },
        });
      } catch (e) {
        await api("agendamentos?id=eq." + q(alvo.id), {
          method: "PATCH",
          body: { inicio: alvo.inicio, fim: alvo.fim },
        }).catch(() => {});
        throw e;
      }
      closeModal();
    }, "Troca feita! Avise as duas clientes no WhatsApp. 🌸");
  });
}

/* ---------- suporte e sugestões ----------
   A designer grava em suporte_mensagens e vê só as próprias mensagens. */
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
async function openSupport() {
  openModal(
    "<h2>Suporte e sugestões</h2>" +
    '<p class="sub">Conte o problema, a dúvida ou a ideia. A gente lê tudo e o andamento aparece aqui embaixo.</p>' +
    '<label class="f">Tipo</label>' +
    '<div class="pills" id="sup-types">' +
    Object.keys(SUPPORT_TYPES).map((k, i) =>
      '<button type="button" class="pill' + (i === 0 ? " on" : "") + '" data-sup-type="' + k + '">' +
      SUPPORT_TYPES[k] + "</button>").join("") + "</div>" +
    '<label class="f" for="sup-text">Sua mensagem</label>' +
    '<textarea class="f" id="sup-text" maxlength="2000" placeholder="Ex.: quando desmarco uma cliente, queria que..."></textarea>' +
    '<div class="row"><button class="btn btn-primary" id="sup-send">Enviar</button></div>' +
    '<div id="sup-feedback"></div>' +
    '<h3 class="sec">Minhas mensagens</h3><div id="sup-list"><p class="small">Carregando...</p></div>'
  );
  let tipo = "problema";
  document.querySelectorAll("[data-sup-type]").forEach((b) => {
    b.onclick = () => {
      tipo = b.dataset.supType;
      document.querySelectorAll("[data-sup-type]").forEach((x) =>
        x.classList.toggle("on", x === b));
    };
  });
  async function drawMine() {
    const box = $("#sup-list");
    if (!box) return;
    try {
      const rows = await api("suporte_mensagens?designer_id=eq." + q(state.user.id) +
        "&order=created_at.desc&limit=100&select=*");
      box.innerHTML = rows.length
        ? rows.map((m) => supportItemHtml(m)).join("")
        : '<p class="small">Você ainda não enviou nenhuma mensagem.</p>';
    } catch (e) {
      box.innerHTML = '<div class="alert">' + esc(friendlyError(e)) + "</div>";
    }
  }
  $("#sup-send").onclick = async () => {
    const texto = $("#sup-text").value.trim();
    const feedback = $("#sup-feedback");
    if (!texto) { toast("Escreva sua mensagem antes de enviar."); return; }
    const btn = $("#sup-send");
    btn.disabled = true;
    try {
      await api("suporte_mensagens", {
        method: "POST",
        body: { designer_id: state.user.id, tipo, texto, status: "nova" },
      });
      $("#sup-text").value = "";
      feedback.innerHTML = '<div class="alert ok">Recebido, obrigada! Sua mensagem já está com a gente.</div>';
      toast("Recebido, obrigada!");
      await drawMine();
    } catch (e) {
      feedback.innerHTML = '<div class="alert bad">' + esc(friendlyError(e)) + "</div>";
    } finally { btn.disabled = false; }
  };
  drawMine();
}
function exportCsv() {
  const rows = [["nome", "whatsapp", "tecnica", "retorno_dias", "ultima_visita"]];
  state.clientes.forEach((c) => {
    const lv = lastVisit(c);
    rows.push([c.nome, c.whatsapp || "", c.tecnica_padrao || "",
      c.retorno_intervalo_dias || 21, lv ? lv.toISOString().slice(0, 10) : ""]);
  });
  const csv = rows.map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(";")).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "minhas-clientes.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Lista de clientes exportada.");
}

/* ---------- importação do Google Agenda (.ics) ----------
   O arquivo é lido só neste navegador. Nada é apagado nem alterado na
   Google Agenda; a gravação vai apenas para o banco da própria designer. */
let importState = null; // {parsed, plan, period, fileName}
function openImportIcs() {
  importState = null;
  openModal(
    "<h2>Importar agenda do Google</h2>" +
    '<p class="sub">Traga suas clientes e horários pelo arquivo <b>.ics</b> da sua Google Agenda, sem recadastrar.</p>' +
    '<div class="card"><h3>Como pegar o arquivo</h3>' +
    '<p class="small mt">1. No computador, abra a <b>Google Agenda</b>.<br>' +
    "2. Clique na engrenagem <b>Configurações</b>.<br>" +
    "3. No menu, clique em <b>Importar e exportar</b>.<br>" +
    "4. Em <b>Exportar</b>, clique no botão e baixe o arquivo <b>.zip</b>.<br>" +
    "5. Abra o .zip e escolha aqui o arquivo <b>.ics</b> do seu calendário.</p></div>" +
    '<p class="small">O arquivo é processado só neste aparelho. Nada é enviado para fora ' +
    "além do seu próprio banco aqui do programa, e <b>nada é apagado nem alterado na sua Google Agenda</b>. " +
    "Você confere tudo numa prévia antes de gravar.</p>" +
    '<label class="f">Período para importar</label>' +
    '<select class="f" id="imp-period">' +
    '<option value="padrao" selected>Últimos 90 dias até 6 meses à frente</option>' +
    '<option value="futuros">Só horários futuros</option>' +
    '<option value="tudo">Tudo do arquivo (até 6 meses à frente)</option></select>' +
    '<label class="f">Arquivo .ics</label>' +
    '<input class="f" type="file" id="imp-file" accept=".ics,text/calendar">' +
    '<div id="imp-preview"></div>'
  );
  $("#imp-period").onchange = () => { if (importState) renderImportPreview(); };
  $("#imp-file").onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const box = $("#imp-preview");
    box.innerHTML = '<p class="small mt">Lendo o arquivo…</p>';
    try {
      const text = await file.text();
      if (!/BEGIN:VCALENDAR|BEGIN:VEVENT/i.test(text))
        throw new Error("Esse arquivo não parece um calendário .ics. Confira se escolheu o arquivo certo dentro do .zip.");
      const parsed = window.IcsImport.parseIcs(text, {});
      importState = { parsed, fileName: file.name };
      renderImportPreview();
    } catch (err) {
      importState = null;
      box.innerHTML = '<div class="alert bad">' + esc(friendlyError(err)) + "</div>";
    }
  };
}
function renderImportPreview() {
  const period = $("#imp-period").value;
  const plan = window.IcsImport.buildPlan(
    importState.parsed.occurrences, state.clientes, state.agendamentos, period, new Date());
  importState.plan = plan;
  importState.period = period;
  const r = plan.resumo, p = importState.parsed;
  const ignorados = p.cancelled + p.invalid + plan.foraDoPeriodo;
  let html = '<h2 class="sec">Prévia da importação</h2>' +
    '<div class="card">' +
    '<div class="kv"><span>Arquivo</span><b>' + esc(importState.fileName) + "</b></div>" +
    '<div class="kv"><span>Eventos lidos no arquivo</span><b>' + p.totalEvents + "</b></div>" +
    '<div class="kv"><span>Clientes novas</span><b>' + r.clientesNovas + "</b></div>" +
    '<div class="kv"><span>Atendimentos futuros</span><b>' + r.futuros + "</b></div>" +
    '<div class="kv"><span>Histórico (passados)</span><b>' + r.historico + "</b></div>" +
    '<div class="kv"><span>Duplicados (já existem)</span><b>' + r.duplicados + "</b></div>" +
    '<div class="kv"><span>Dia inteiro (desmarcados)</span><b>' + r.diaInteiro + "</b></div>" +
    '<div class="kv"><span>Ignorados (cancelados/fora do período)</span><b>' + ignorados + "</b></div>" +
    '<p class="small mt">Desmarque o que não quiser trazer. Eventos de dia inteiro vêm desmarcados ' +
    "porque costumam ser feriado ou lembrete; se marcar, entram às 9h. Nada grava até você confirmar.</p>" +
    '<div class="row"><button class="btn btn-soft" id="imp-all">Marcar todos</button>' +
    '<button class="btn btn-soft" id="imp-none">Desmarcar todos</button></div></div>' +
    '<div class="imp-list">' +
    plan.items.map((it, i) =>
      '<label class="imp-item' + (it.duplicado ? " dup" : "") + '">' +
      '<input type="checkbox" data-imp="' + i + '"' +
      (it.selecionado ? " checked" : "") + (it.duplicado ? " disabled" : "") + ">" +
      '<span class="imp-body"><b>' + esc(it.nome) + "</b>" +
      (it.nomeIncerto ? ' <span class="chip warn">conferir nome</span>' : "") +
      (it.valorIncerto ? ' <span class="chip warn">conferir valor</span>' : "") +
      (it.allDay ? ' <span class="chip">dia inteiro</span>' : "") +
      (it.duplicado ? ' <span class="chip">duplicado</span>' : "") +
      (it.passado ? ' <span class="chip">histórico</span>' : "") +
      '<small>' + esc(fmtDate(it.inicio)) + " · " +
      (it.allDay ? "dia inteiro" : esc(fmtTime(it.inicio))) +
      (it.tecnica ? " · " + esc(it.tecnica) : "") +
      (it.valor ? " · " + esc(fmtMoney(it.valor)) : "") +
      (it.whatsapp ? " · " + esc(it.whatsapp) : "") +
      "</small></span></label>").join("") +
    "</div>" +
    '<div id="imp-progress"></div>' +
    '<div class="row"><button class="btn btn-primary" id="imp-confirm"></button></div>' +
    '<div class="row"><button class="btn btn-ghost" id="imp-cancel">Cancelar</button></div>';
  $("#imp-preview").innerHTML = html;
  const updateBtn = () => {
    const n = document.querySelectorAll("[data-imp]:checked").length;
    const b = $("#imp-confirm");
    b.textContent = n ? "Importar " + n + (n === 1 ? " atendimento" : " atendimentos")
      : "Nada selecionado para importar";
    b.disabled = !n;
  };
  document.querySelectorAll("[data-imp]").forEach((cb) => { cb.onchange = updateBtn; });
  $("#imp-all").onclick = () => {
    document.querySelectorAll("[data-imp]:not(:disabled)").forEach((cb) => { cb.checked = true; });
    updateBtn();
  };
  $("#imp-none").onclick = () => {
    document.querySelectorAll("[data-imp]").forEach((cb) => { cb.checked = false; });
    updateBtn();
  };
  $("#imp-cancel").onclick = closeModal;
  $("#imp-confirm").onclick = runImport;
  updateBtn();
}
async function runImport() {
  if (state.busy || !importState || !importState.plan) return;
  const items = importState.plan.items.filter((it, i) => {
    const cb = document.querySelector('[data-imp="' + i + '"]');
    return cb && cb.checked && !it.duplicado;
  });
  if (!items.length) return;
  state.busy = true;
  const btn = $("#imp-confirm"), prog = $("#imp-progress");
  btn.disabled = true;
  const setProg = (msg, pct) => {
    prog.innerHTML = '<p class="small mt">' + esc(msg) + "</p>" +
      '<div class="imp-bar"><div style="width:' + Math.max(0, Math.min(100, pct)) + '%"></div></div>';
  };
  let clientesCriadas = 0, importados = 0, pulados = 0;
  try {
    // 1) clientes que faltam (sem sobrescrever ficha de quem já existe)
    const byNorm = new Map(state.clientes.map((c) => [window.IcsImport.norm(c.nome), c]));
    const novas = new Map();
    items.forEach((it) => {
      const key = window.IcsImport.norm(it.nome);
      if (byNorm.has(key)) return;
      if (!novas.has(key)) novas.set(key, { nome: it.nome, whatsapp: "", tecnica: "", ultima: null });
      const n = novas.get(key);
      if (!n.whatsapp && it.whatsapp) n.whatsapp = it.whatsapp;
      if (!n.tecnica && it.tecnica) n.tecnica = it.tecnica;
      if (it.passado && (!n.ultima || it.inicio > n.ultima)) n.ultima = it.inicio;
    });
    const novasList = Array.from(novas.values());
    for (let i = 0; i < novasList.length; i += 50) {
      setProg("Criando clientes… " + Math.min(i + 50, novasList.length) + " de " + novasList.length,
        novasList.length ? (i / (novasList.length + items.length)) * 100 : 0);
      const batch = novasList.slice(i, i + 50).map((n) => ({
        designer_id: state.user.id, nome: n.nome.slice(0, 120),
        whatsapp: n.whatsapp || null,
        tecnica_padrao: n.tecnica || null,
        ultima_visita_em: n.ultima ? n.ultima.toISOString() : null,
      }));
      const created = await api("clientes", { method: "POST", body: batch });
      created.forEach((c) => byNorm.set(window.IcsImport.norm(c.nome), c));
      clientesCriadas += created.length;
    }
    // 2) atendimentos em lotes; conflito pula só aquele item
    const rows = items.map((it) => {
      const cliente = byNorm.get(window.IcsImport.norm(it.nome));
      let inicio = new Date(it.inicio), fim = new Date(it.fim);
      if (it.allDay) { inicio.setHours(9, 0, 0, 0); fim = new Date(inicio.getTime() + 3600000); }
      if (!(fim > inicio)) fim = new Date(inicio.getTime() + 3600000);
      if (fim - inicio > 12 * 3600000) fim = new Date(inicio.getTime() + 2 * 3600000);
      return {
        designer_id: state.user.id, cliente_id: cliente.id, tipo: "atendimento",
        servico: it.tecnica || "Atendimento importado do Google Agenda",
        tecnica: it.tecnica || null,
        inicio: inicio.toISOString(), fim: fim.toISOString(),
        valor: it.valor || 0,
        status: inicio < new Date() ? "finalizado" : "agendado",
      };
    });
    for (let i = 0; i < rows.length; i += 50) {
      const batch = rows.slice(i, i + 50);
      setProg("Importando atendimentos… " + Math.min(i + 50, rows.length) + " de " + rows.length,
        ((novasList.length + i) / (novasList.length + rows.length)) * 100);
      try {
        const created = await api("agendamentos", { method: "POST", body: batch });
        importados += created.length;
      } catch (batchErr) {
        for (const row of batch) {
          try { await api("agendamentos", { method: "POST", body: row }); importados++; }
          catch (e) { pulados++; }
        }
      }
    }
    setProg("Pronto!", 100);
    await loadAll(); render();
    $("#imp-preview").innerHTML =
      '<div class="card"><h3>Importação concluída 🌸</h3>' +
      '<div class="kv"><span>Clientes criadas</span><b>' + clientesCriadas + "</b></div>" +
      '<div class="kv"><span>Atendimentos importados</span><b>' + importados + "</b></div>" +
      '<div class="kv"><span>Duplicados/conflitos pulados</span><b>' + pulados + "</b></div>" +
      '<p class="small mt">Sua Google Agenda continua do mesmo jeito: nada foi apagado nem alterado lá.</p>' +
      '<div class="row"><button class="btn btn-primary" id="imp-done">Ver minha agenda</button></div></div>';
    $("#imp-done").onclick = closeModal;
    toast("Importação concluída: " + importados + " atendimentos.");
  } catch (e) {
    prog.innerHTML = '<div class="alert bad">' + esc(friendlyError(e)) +
      "<br>Até aqui: " + clientesCriadas + " clientes criadas, " + importados +
      " atendimentos importados. Você pode importar de novo: o que já entrou é reconhecido como duplicado e pulado.</div>";
    btn.disabled = false;
    try { await loadAll(); render(); } catch (e2) { /* mantém a prévia */ }
  } finally { state.busy = false; }
}

/* ---------- exemplos rotulados ---------- */
async function loadExamples() {
  await act(async () => {
    if (state.clientes.some((c) => /\(exemplo\)/i.test(c.nome)))
      throw new Error("Os exemplos já estão carregados.");
    const today = startOfDay(new Date());
    const mk = async (nome, extra) => {
      const created = await api("clientes", {
        method: "POST",
        body: Object.assign({
          designer_id: state.user.id, nome: nome + " (exemplo)",
          tecnica_padrao: "Manutenção fibra", cor_formato_preferido: "Nude, almond",
          retorno_intervalo_dias: 21, duracao_media_min: 120,
        }, extra || {}),
      });
      return created[0];
    };
    const maria = await mk("Maria", {
      aniversario_dia: today.getDate(), aniversario_mes: today.getMonth() + 1,
      ultima_visita_em: addDays(today, -21).toISOString(),
    });
    const camila = await mk("Camila", { ultima_visita_em: addDays(today, -50).toISOString() });
    const beatriz = await mk("Beatriz", {
      alergia: "Sensibilidade a um gel específico",
      ultima_visita_em: addDays(today, -14).toISOString(),
    });
    const appt = (cliente, day, hour, status) => {
      const inicio = new Date(day); inicio.setHours(hour, 0, 0, 0);
      const fim = new Date(inicio.getTime() + 120 * 60000);
      return api("agendamentos", {
        method: "POST",
        body: {
          designer_id: state.user.id, cliente_id: cliente.id, tipo: "retorno",
          servico: "Manutenção fibra", inicio: inicio.toISOString(), fim: fim.toISOString(),
          valor: 150, status: status || "agendado",
        },
      });
    };
    await appt(maria, today, 9);
    await appt(beatriz, addDays(today, 1), 14);
    await appt(camila, addDays(today, 7), 10);
  }, "Exemplos carregados. Apague quando quiser em Mais.");
}
async function deleteExamples() {
  const exemplos = state.clientes.filter((c) => /\(exemplo\)/i.test(c.nome));
  if (!exemplos.length) { toast("Não há clientes de exemplo."); return; }
  if (!confirm("Apagar as " + exemplos.length + " clientes de exemplo e os horários delas?")) return;
  await act(async () => {
    const now = new Date().toISOString();
    for (const c of exemplos) {
      await api("agendamentos?cliente_id=eq." + q(c.id) + "&deleted_at=is.null",
        { method: "PATCH", body: { deleted_at: now } });
      await api("clientes?id=eq." + q(c.id), { method: "PATCH", body: { deleted_at: now } });
    }
  }, "Exemplos apagados.");
}

/* ---------- início ---------- */
async function boot() {
  captureAuthRedirect();
  state.session = state.session || loadSession();
  if (!state.session) { state.loading = false; render(); return; }
  try {
    if (!(await ensureFreshSession())) throw new Error("JWT expirado");
    state.user = await fetchUser();
    await loadAll();
  } catch (e) {
    saveSession(null);
    state.user = null;
    state.loginError = friendlyError(e);
  }
  state.loading = false;
  render();
}
boot();
