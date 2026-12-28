"use strict";
/* Página pública de agendamento (link da designer).
   A cliente só enxerga os horários que a designer liberou como
   livres; todo o resto aparece como "Ocupado", sem nome de
   ninguém. Pedido cai pendente para a designer aprovar.
   Sem login: só chama as funções publico_* do Supabase. */

const SUPABASE_URL = "https://gwynrmkoscndlnyhyryb.supabase.co";
const SUPABASE_KEY = "sb_publishable_xc7juckXWpQhHIM4jPYciA_XT19m0Zd";

/* ---------------- lógica pura (testável) ---------------- */
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function pad(n) { return String(n).padStart(2, "0"); }
function fmtTime(d) { const x = new Date(d); return pad(x.getHours()) + ":" + pad(x.getMinutes()); }
function overlaps(aIni, aFim, bIni, bFim) { return aIni < bFim && bIni < aFim; }

function workWindow(data, day) {
  const [hi, mi] = String(data.horario_inicio || "08:00").split(":").map(Number);
  const [hf, mf] = String(data.horario_fim || "19:00").split(":").map(Number);
  const start = new Date(day); start.setHours(hi || 0, mi || 0, 0, 0);
  const end = new Date(day); end.setHours(hf || 0, mf || 0, 0, 0);
  return { start, end };
}
function ranges(list) {
  return (list || []).map((x) => ({
    inicio: new Date(x.inicio).getTime(),
    fim: new Date(x.fim).getTime(),
    podeTroca: Boolean(x.pode_troca),
  })).filter((x) => x.fim > x.inicio);
}
/* Conflito com ocupado real/pendente, respiro dos dois lados. */
function slotBlocked(data, service, startMs) {
  const dur = Math.max(10, Number(service && service.duracao) || 120);
  const fim = startMs + dur * 60000;
  const respiro = (Number(data.respiro_min) || 0) * 60000;
  return ranges(data.ocupados).some((o) =>
    startMs < o.fim + respiro && o.inicio < fim + respiro);
}
function freeSlots(data, service, day, nowMs) {
  const { start, end } = workWindow(data, day);
  const dur = Math.max(10, Number(service && service.duracao) || 120);
  const out = [];
  // Começos a cada 30 min, alinhados ao relógio.
  let t = start.getTime();
  t = Math.ceil(t / (30 * 60000)) * (30 * 60000);
  for (; t + dur * 60000 <= end.getTime(); t += 30 * 60000) {
    if (t < (nowMs || Date.now()) + 30 * 60000) continue;
    const liberado = ranges(data.liberados)
      .some((l) => l.inicio <= t && l.fim >= t + dur * 60000);
    if (liberado && !slotBlocked(data, service, t)) out.push(new Date(t));
  }
  return out;
}
/* Grade do dia: segmentos livres (dentro do liberado e sem
   ocupado), ocupados de verdade (pode pedir troca) e ocupados
   "de fachada" (resto do expediente, mesmo vazio). */
function daySegments(data, day) {
  const { start, end } = workWindow(data, day);
  const ini = start.getTime(), fim = end.getTime();
  const liberados = ranges(data.liberados);
  const ocupados = ranges(data.ocupados);
  const points = new Set([ini, fim]);
  liberados.concat(ocupados).forEach((r) => {
    if (r.fim > ini && r.inicio < fim) {
      points.add(Math.max(ini, r.inicio));
      points.add(Math.min(fim, r.fim));
    }
  });
  const sorted = Array.from(points).sort((a, b) => a - b);
  const segs = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b <= a) continue;
    const real = ocupados.find((o) => o.podeTroca && overlaps(a, b, o.inicio, o.fim));
    const blocked = ocupados.some((o) => overlaps(a, b, o.inicio, o.fim));
    const liberado = liberados.some((l) => l.inicio <= a && l.fim >= b);
    let tipo = "ocupado";
    if (real) tipo = "ocupado_real";
    else if (liberado && !blocked) tipo = "livre";
    const alvoInicio = real ? real.inicio : null;
    const last = segs[segs.length - 1];
    if (last && last.tipo === tipo && last.alvoInicio === alvoInicio && last.fim === a) {
      last.fim = b;
    } else {
      segs.push({ tipo, inicio: a, fim: b, alvoInicio });
    }
  }
  return segs;
}

/* Grade de EXIBIÇÃO: como numa agenda de verdade cheia, cada
   atendimento real é um bloco próprio "Ocupado" e o tempo vazio
   não liberado (fachada) também aparece em blocos de tamanho
   plausível de atendimento — nunca um blocão do dia inteiro,
   nunca faixinha de respiro, e nenhum selo entregando qual é
   qual. Respiro curto entre clientes some dentro do bloco
   vizinho. Livre só aparece onde há começo que cabe no serviço
   escolhido. O alvo de troca (início real futuro) vai escondido
   no bloco e só age se a cliente tocar pedindo troca. */
function fatiasFachada(inicio, fim) {
  const totalMin = (fim - inicio) / 60000;
  if (totalMin <= 150) return [{ inicio, fim }];
  // Blocos de ~1h30–2h: reparte em unidades de 15 min o mais
  // igualmente possível, resto pequeno fundido nos primeiros.
  const n = Math.max(2, Math.round(totalMin / 105));
  const unidades = Math.floor(totalMin / 15);
  const base = Math.floor(unidades / n);
  const resto = unidades % n;
  const out = [];
  let t = inicio;
  for (let i = 0; i < n; i++) {
    const dur = (base + (i < resto ? 1 : 0)) * 15 * 60000;
    const ate = i === n - 1 ? fim : t + dur;
    out.push({ inicio: t, fim: ate });
    t = ate;
  }
  return out;
}
function displaySegments(data, service, day, nowMs) {
  const now = nowMs || Date.now();
  const slots = freeSlots(data, service, day, now);
  const { start, end } = workWindow(data, day);
  // Blocos livres: liberado sem ocupado e com começo que cabe.
  const livres = [];
  daySegments(data, day).forEach((seg) => {
    if (seg.tipo !== "livre") return;
    const starts = slots
      .filter((s) => s.getTime() >= seg.inicio && s.getTime() < seg.fim)
      .map((s) => s.getTime());
    if (!starts.length) return;
    const last = livres[livres.length - 1];
    if (last && last.fim === seg.inicio) {
      last.fim = seg.fim;
      last.starts = last.starts.concat(starts);
    } else {
      livres.push({ tipo: "livre", inicio: seg.inicio, fim: seg.fim, starts, alvos: [] });
    }
  });
  const reais = ranges(data.ocupados)
    .filter((o) => o.podeTroca)
    .sort((a, b) => a.inicio - b.inicio);
  const out = [];
  // Intervalos ocupados = expediente menos blocos livres.
  const intervalos = [];
  let cursor = start.getTime();
  livres.forEach((l) => {
    if (l.inicio > cursor) intervalos.push({ inicio: cursor, fim: l.inicio });
    cursor = Math.max(cursor, l.fim);
  });
  if (cursor < end.getTime()) intervalos.push({ inicio: cursor, fim: end.getTime() });
  intervalos.forEach((iv) => {
    const dentro = reais
      .filter((o) => overlaps(iv.inicio, iv.fim, o.inicio, o.fim))
      .map((o) => ({
        alvo: o.inicio,
        inicio: Math.max(iv.inicio, o.inicio),
        fim: Math.min(iv.fim, o.fim),
      }));
    // Respiro curto (até 45 min) some no bloco vizinho: estende o
    // atendimento anterior até o próximo começar; nas pontas do
    // intervalo, estende o primeiro/último bloco real.
    dentro.forEach((r, i) => {
      const antes = r.inicio - (i ? dentro[i - 1].fim : iv.inicio);
      if (antes > 0 && antes <= 45 * 60000) {
        if (i) dentro[i - 1].fim = r.inicio;
        else r.inicio = iv.inicio;
      }
    });
    const ultimo = dentro[dentro.length - 1];
    if (ultimo && iv.fim - ultimo.fim > 0 && iv.fim - ultimo.fim <= 45 * 60000)
      ultimo.fim = iv.fim;
    let t = iv.inicio;
    dentro.forEach((r) => {
      if (r.inicio > t)
        fatiasFachada(t, r.inicio).forEach((f) =>
          out.push({ tipo: "ocupado", inicio: f.inicio, fim: f.fim, starts: [], alvos: [] }));
      out.push({
        tipo: "ocupado", inicio: r.inicio, fim: r.fim, starts: [],
        alvos: r.alvo > now ? [r.alvo] : [],
      });
      t = Math.max(t, r.fim);
    });
    if (t < iv.fim)
      fatiasFachada(t, iv.fim).forEach((f) =>
        out.push({ tipo: "ocupado", inicio: f.inicio, fim: f.fim, starts: [], alvos: [] }));
  });
  return out.concat(livres).sort((a, b) => a.inicio - b.inicio);
}

/* Link de uso único morto (usado/vencido/cancelado): tela amigável,
   sem agenda nenhuma. Null para qualquer outro erro. */
function mensagemConviteMorto(erro, nome) {
  const quem = String(nome || "").trim() || "profissional";
  if (erro === "convite_usado")
    return { titulo: "Esse link já foi usado 💅",
      texto: "Ele era de uso único e já fechou. Peça um novo para a " +
        quem + " pelo WhatsApp." };
  if (erro === "convite_vencido")
    return { titulo: "Esse link venceu 💅",
      texto: "Ele valia por 24 horas. Peça um novo para a " +
        quem + " pelo WhatsApp." };
  if (erro === "convite_cancelado")
    return { titulo: "Esse link foi cancelado 💅",
      texto: "Peça um novo para a " + quem + " pelo WhatsApp." };
  return null;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { freeSlots, daySegments, displaySegments, slotBlocked,
    workWindow, fmtTime, mensagemConviteMorto };
}

/* ---------------- página (só no navegador) ---------------- */
if (typeof document !== "undefined") {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const money = (v) => Number(v || 0)
    .toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const token = new URLSearchParams(location.search).get("d") || "";
  const pub = { data: null, service: null, day: startOfDay(new Date()), choice: null, busy: false };

  async function rpc(name, body) {
    const r = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) {
      const msg = (data && (data.message || data.code)) || ("HTTP " + r.status);
      throw new Error(msg);
    }
    return data;
  }
  const ERROS = {
    link_invalido: "Este link não está ativo. Peça um link novo para a profissional.",
    nome_invalido: "Escreva seu nome para continuar.",
    whatsapp_invalido: "Confira seu WhatsApp com DDD, por favor.",
    horario_invalido: "Esse horário não está mais disponível. Escolha outro.",
    horario_nao_liberado: "Esse horário acabou de fechar. Escolha outro, por favor.",
    horario_ocupado: "Outra cliente acabou de pedir esse horário. Escolha outro, por favor.",
    horario_sem_troca: "Esse horário não aceita pedido de troca. Escolha um horário livre.",
    troca_ja_pedida: "Você já pediu troca para esse horário. A profissional vai te responder no WhatsApp.",
    muitos_pedidos: "Você já tem pedidos aguardando resposta. A profissional vai te chamar no WhatsApp, tá? 💅",
    servico_invalido: "Escolha um serviço da lista, por favor.",
    convite_usado: "Esse link já foi usado. Peça um novo para a profissional pelo WhatsApp.",
    convite_vencido: "Esse link venceu. Peça um novo para a profissional pelo WhatsApp.",
    convite_cancelado: "Esse link foi cancelado. Peça um novo para a profissional pelo WhatsApp.",
    servico_nao_cabe: "Esse serviço é mais longo que esse horário e bate no próximo atendimento. Escolha um serviço mais curto ou outro horário.",
  };

  function renderConviteMorto(erro, nome) {
    const m = mensagemConviteMorto(erro, nome);
    if (!m) return false;
    $("#app").innerHTML = '<section class="login"><div class="flower">✿</div>' +
      "<h1>" + esc(m.titulo) + "</h1>" +
      '<p class="sub">' + esc(m.texto) + "</p></section>";
    window.scrollTo(0, 0);
    return true;
  }
  function dayLabel(d) {
    return d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  }
  function render() {
    const root = $("#app");
    const data = pub.data;
    if (!data) return;
    const slots = freeSlots(data, pub.service, pub.day);
    const segs = displaySegments(data, pub.service, pub.day);
    const days = Array.from({ length: 14 }, (_, i) => addDays(startOfDay(new Date()), i));
    root.innerHTML =
      '<section class="pub-head"><div class="flower">✿</div>' +
      "<h1>" + esc(data.nome || "Agende seu horário") + "</h1>" +
      '<p class="sub">Escolha o serviço e um horário livre. ' +
      "A profissional confirma pelo WhatsApp. 💅</p></section>" +
      '<h2 class="sec">Serviço</h2><div class="pills">' +
      data.servicos.map((s, i) =>
        '<button type="button" class="pill' + (pub.service === s ? " on" : "") +
        '" data-service="' + i + '">' + esc(s.nome) +
        "<small>" + esc(money(s.preco)) + " · " + esc(s.duracao) + " min</small></button>"
      ).join("") + "</div>" +
      '<h2 class="sec">Dia</h2><div class="pub-days">' +
      days.map((d) =>
        '<button type="button" class="pub-day' +
        (startOfDay(d).getTime() === pub.day.getTime() ? " on" : "") +
        '" data-day="' + d.getTime() + '">' + esc(dayLabel(d)) + "</button>"
      ).join("") + "</div>" +
      '<h2 class="sec">Horários de ' + esc(dayLabel(pub.day)) + "</h2>" +
      '<div class="pub-grid">' +
      segs.map((seg, i) => {
        const label = fmtTime(seg.inicio) + "–" + fmtTime(seg.fim);
        if (seg.tipo === "livre") {
          return '<div class="pub-seg livre"><span>' + label + '</span><div class="pub-slots">' +
            seg.starts.map((s) =>
              '<button type="button" class="pub-slot" data-slot="' + s + '">' +
              fmtTime(s) + "</button>").join("") + "</div></div>";
        }
        // Todo ocupado é idêntico: mesmo visual, sem selo nenhum.
        return '<button type="button" class="pub-seg ocupado" data-ocupado="' + i +
          '"><span>' + label + '</span><b>Ocupado</b></button>';
      }).join("") + "</div>" +
      '<p class="pub-troca-dica"><strong>Precisa muito de um horário ocupado? ' +
      "Toque nele para pedir uma troca 💅</strong></p>" +
      (slots.length ? "" :
        '<p class="small">Nenhum horário livre neste dia para este serviço. ' +
        "Tente outro dia — ou toque num horário ocupado para pedir uma troca.</p>") +
      '<div id="pub-form"></div>' +
      '<p class="small pub-foot">Seu nome e WhatsApp vão só para a profissional. ' +
      "Nenhuma outra cliente vê seus dados.</p>";
    document.querySelectorAll("[data-service]").forEach((b) => {
      b.onclick = () => { pub.service = data.servicos[Number(b.dataset.service)]; pub.choice = null; render(); };
    });
    document.querySelectorAll("[data-day]").forEach((b) => {
      b.onclick = () => { pub.day = startOfDay(new Date(Number(b.dataset.day))); pub.choice = null; render(); };
    });
    document.querySelectorAll("[data-slot]").forEach((b) => {
      b.onclick = () => { pub.choice = { tipo: "agendamento", inicio: Number(b.dataset.slot) }; renderForm(); };
    });
    document.querySelectorAll("[data-ocupado]").forEach((b) => {
      b.onclick = () => tocarOcupado(segs[Number(b.dataset.ocupado)]);
    });
    if (pub.choice) renderForm();
  }
  /* Toque num bloco ocupado: se ele é atendimento de verdade,
     abre o pedido de troca daquele horário; se é fachada, aviso
     gentil e genérico, sem gerar pedido nem revelar nada. */
  function tocarOcupado(seg) {
    const box = $("#pub-form");
    if (!box || !seg) return;
    if (!seg.alvos.length) {
      pub.choice = null;
      box.innerHTML = '<div class="card pub-form"><p class="small">' +
        "Esse horário não pode ser trocado 💅 Escolha um horário livre " +
        "aqui em cima ou tente outro dia.</p></div>";
      box.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (seg.alvos.length === 1) {
      pub.choice = { tipo: "troca", inicio: seg.alvos[0] };
      renderForm();
      return;
    }
    pub.choice = null;
    box.innerHTML = '<div class="card pub-form"><h3>Qual horário você precisa?</h3>' +
      '<p class="small">Toque no horário que você quer pedir para trocar. ' +
      "A profissional pergunta para a cliente dele e te responde no WhatsApp.</p>" +
      '<div class="pub-slots pub-alvos">' +
      seg.alvos.map((a) =>
        '<button type="button" class="pub-slot" data-alvo="' + a + '">' +
        fmtTime(a) + "</button>").join("") + "</div></div>";
    box.scrollIntoView({ behavior: "smooth", block: "start" });
    box.querySelectorAll("[data-alvo]").forEach((b) => {
      b.onclick = () => {
        pub.choice = { tipo: "troca", inicio: Number(b.dataset.alvo) };
        renderForm();
      };
    });
  }
  function renderForm() {
    const box = $("#pub-form");
    if (!box || !pub.choice) return;
    const quando = new Date(pub.choice.inicio)
      .toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }) +
      " às " + fmtTime(pub.choice.inicio);
    box.innerHTML = '<div class="card pub-form"><h3>' +
      (pub.choice.tipo === "troca" ? "Pedir troca para " : "Agendar ") + esc(quando) + "</h3>" +
      '<p class="small">' + esc(pub.service.nome) + " · " + esc(money(pub.service.preco)) +
      (pub.choice.tipo === "troca"
        ? ". A profissional vai perguntar se a cliente desse horário topa trocar. " +
          "Você recebe a resposta no WhatsApp, sem compromisso."
        : ". O horário fica reservado enquanto a profissional confirma.") + "</p>" +
      '<label class="f" for="pub-nome">Seu nome</label>' +
      '<input class="f" id="pub-nome" autocomplete="name" maxlength="120" placeholder="Seu nome">' +
      '<label class="f" for="pub-whats">Seu WhatsApp com DDD</label>' +
      '<input class="f" id="pub-whats" autocomplete="tel" inputmode="tel" maxlength="20" placeholder="(27) 99999-9999">' +
      '<div id="pub-feedback"></div>' +
      '<div class="row"><button class="btn btn-primary" id="pub-send">' +
      (pub.choice.tipo === "troca" ? "Enviar pedido de troca" : "Enviar pedido de agendamento") +
      "</button></div></div>";
    box.scrollIntoView({ behavior: "smooth", block: "start" });
    $("#pub-send").onclick = async () => {
      if (pub.busy) return;
      const nome = $("#pub-nome").value.trim();
      const whats = $("#pub-whats").value.replace(/\D/g, "");
      const feedback = $("#pub-feedback");
      if (!nome) { feedback.innerHTML = '<div class="alert bad">' + ERROS.nome_invalido + "</div>"; return; }
      if (whats.length < 10) { feedback.innerHTML = '<div class="alert bad">' + ERROS.whatsapp_invalido + "</div>"; return; }
      pub.busy = true;
      $("#pub-send").disabled = true;
      try {
        const fn = pub.choice.tipo === "troca" ? "publico_pedir_troca" : "publico_pedir";
        const body = {
          p_token: token, p_nome: nome, p_whatsapp: whats,
          p_servico: pub.service.nome,
        };
        if (pub.choice.tipo === "troca") body.p_inicio_alvo = new Date(pub.choice.inicio).toISOString();
        else body.p_inicio = new Date(pub.choice.inicio).toISOString();
        const res = await rpc(fn, body);
        if (res && res.erro) {
          if (renderConviteMorto(res.erro, res.nome || (pub.data && pub.data.nome)))
            return;
          throw new Error(res.erro);
        }
        $("#app").innerHTML = '<section class="login"><div class="flower">✿</div>' +
          "<h1>Pedido enviado! 🌸</h1>" +
          '<p class="sub">Obrigada, ' + esc(nome.split(/\s+/)[0]) + ". A profissional vai " +
          "confirmar pelo seu WhatsApp. Se precisar mudar algo, é só chamar por lá." +
          (pub.data && pub.data.uso_unico
            ? " Este link era de uso único e já fechou. 💅" : "") +
          "</p></section>";
        window.scrollTo(0, 0);
      } catch (e) {
        const msg = ERROS[e.message] ||
          (/PGRST202|Could not find the function|404/.test(e.message)
            ? "Este link ainda não foi ativado. Avise a profissional, por favor."
            : "Não consegui enviar agora. Confira a internet e tente de novo.");
        feedback.innerHTML = '<div class="alert bad">' + esc(msg) + "</div>";
        pub.busy = false;
        const btn = $("#pub-send");
        if (btn) btn.disabled = false;
      }
    };
  }
  async function bootPublic() {
    const root = $("#app");
    if (!token) {
      root.innerHTML = '<section class="login"><div class="flower">✿</div>' +
        "<h1>Link incompleto</h1><p class=\"sub\">Peça o link de agendamento " +
        "para a profissional e abra por ele.</p></section>";
      return;
    }
    try {
      const data = await rpc("publico_agenda", { p_token: token });
      if (data && data.erro && renderConviteMorto(data.erro, data.nome)) return;
      if (!data || data.erro) throw new Error((data && data.erro) || "link_invalido");
      pub.data = data;
      pub.service = data.servicos[0];
      render();
    } catch (e) {
      const msg = ERROS[e.message] ||
        (/PGRST202|Could not find the function|404/.test(e.message)
          ? "Este link ainda não foi ativado. Avise a profissional, por favor."
          : "Não consegui carregar os horários agora. Confira a internet e tente de novo.");
      root.innerHTML = '<section class="login"><div class="flower">✿</div>' +
        "<h1>Ops…</h1><p class=\"sub\">" + esc(msg) + "</p></section>";
    }
  }
  bootPublic();
}
