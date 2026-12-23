"use strict";
/* Importação do Google Agenda via arquivo .ics — parser puro, sem biblioteca.
   Só lê o arquivo no navegador; nada aqui altera a Google Agenda da designer.
   Testável em Node: module.exports no fim (no navegador vira window.IcsImport). */
(function (global) {

  /* ---------- texto .ics ---------- */
  function unfoldLines(text) {
    const raw = String(text || "").replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
    const lines = [];
    for (const line of raw) {
      if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
      else lines.push(line);
    }
    return lines;
  }
  function unescapeText(s) {
    return String(s || "")
      .replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";")
      .replace(/\\\\/g, "\\").trim();
  }
  function parseProperty(line) {
    const idx = line.indexOf(":");
    if (idx < 0) return null;
    const left = line.slice(0, idx), value = line.slice(idx + 1);
    const parts = left.split(";");
    const params = {};
    for (let i = 1; i < parts.length; i++) {
      const eq = parts[i].indexOf("=");
      if (eq > 0) params[parts[i].slice(0, eq).toUpperCase()] =
        parts[i].slice(eq + 1).replace(/^"|"$/g, "");
    }
    return { name: parts[0].toUpperCase(), params, value };
  }
  function parseEvents(text) {
    const events = [];
    let cur = null;
    for (const line of unfoldLines(text)) {
      const t = line.trim();
      if (t === "BEGIN:VEVENT") { cur = { props: [] }; continue; }
      if (t === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
      if (cur) { const p = parseProperty(line); if (p) cur.props.push(p); }
    }
    return events.map((ev) => {
      const get = (n) => ev.props.filter((p) => p.name === n);
      const first = (n) => get(n)[0] || null;
      return {
        uid: first("UID") ? first("UID").value.trim() : "",
        summary: first("SUMMARY") ? unescapeText(first("SUMMARY").value) : "",
        description: first("DESCRIPTION") ? unescapeText(first("DESCRIPTION").value) : "",
        location: first("LOCATION") ? unescapeText(first("LOCATION").value) : "",
        status: first("STATUS") ? first("STATUS").value.trim().toUpperCase() : "",
        dtstart: first("DTSTART"), dtend: first("DTEND"),
        duration: first("DURATION") ? first("DURATION").value.trim() : "",
        rrule: first("RRULE") ? first("RRULE").value.trim() : "",
        exdates: get("EXDATE"),
        recurrenceId: first("RECURRENCE-ID"),
      };
    });
  }

  /* ---------- datas e fusos ---------- */
  // Converte horário de parede num fuso IANA para instante UTC, via Intl.
  function zonedToUtc(y, mo, d, h, mi, s, tz) {
    let guess = Date.UTC(y, mo - 1, d, h, mi, s);
    for (let i = 0; i < 3; i++) {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }).formatToParts(new Date(guess));
      const o = {};
      parts.forEach((p) => { o[p.type] = Number(p.value); });
      const asUtc = Date.UTC(o.year, o.month - 1, o.day, o.hour % 24, o.minute, o.second);
      const diff = Date.UTC(y, mo - 1, d, h, mi, s) - asUtc;
      if (!diff) break;
      guess += diff;
    }
    return new Date(guess);
  }
  // Retorna {date, allDay} ou null. Sem TZID e sem Z: horário local do aparelho.
  function parseIcsDate(prop) {
    if (!prop) return null;
    const v = prop.value.trim();
    let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m || (prop.params.VALUE || "").toUpperCase() === "DATE") {
      if (!m) return null;
      return { date: new Date(+m[1], +m[2] - 1, +m[3]), allDay: true };
    }
    m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
    if (!m) return null;
    const [y, mo, d, h, mi, s] = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)];
    if (m[7] === "Z") return { date: new Date(Date.UTC(y, mo - 1, d, h, mi, s)), allDay: false };
    const tz = prop.params.TZID;
    if (tz) {
      try { return { date: zonedToUtc(y, mo, d, h, mi, s, tz), allDay: false }; }
      catch (e) { /* fuso desconhecido: cai para horário local */ }
    }
    return { date: new Date(y, mo - 1, d, h, mi, s), allDay: false };
  }
  function parseDuration(v) {
    const m = String(v || "").match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
    if (!m) return null;
    return (((+m[1] || 0) * 7 + (+m[2] || 0)) * 24 * 60 +
      (+m[3] || 0) * 60 + (+m[4] || 0)) * 60000 + (+m[5] || 0) * 1000;
  }

  /* ---------- recorrência (RRULE simples) ---------- */
  function parseRrule(v) {
    const o = {};
    String(v || "").split(";").forEach((kv) => {
      const eq = kv.indexOf("=");
      if (eq > 0) o[kv.slice(0, eq).toUpperCase()] = kv.slice(eq + 1).toUpperCase();
    });
    return o;
  }
  const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  // Expande ocorrências de início dentro de [from, to]. COUNT/UNTIL contam
  // desde o DTSTART, mesmo as anteriores à janela. Teto de segurança: 3000.
  function expandStarts(start, rruleStr, from, to) {
    if (!rruleStr) return [start];
    const r = parseRrule(rruleStr);
    const freq = r.FREQ;
    if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return [start];
    const interval = Math.max(1, parseInt(r.INTERVAL, 10) || 1);
    const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
    let until = null;
    if (r.UNTIL) {
      const p = parseIcsDate({ value: r.UNTIL, params: {} });
      if (p) until = p.allDay ? new Date(p.date.getTime() + 86400000 - 1) : p.date;
    }
    const byday = r.BYDAY ? r.BYDAY.split(",")
      .map((d) => BYDAY[d.replace(/^[+-]?\d+/, "")]).filter((d) => d != null) : null;
    const out = [];
    let produced = 0, guard = 0;
    const push = (d) => {
      if (until && d > until) return false;
      produced++;
      if (produced > count) return false;
      if (d >= from && d <= to) out.push(new Date(d));
      return d <= to && produced < count;
    };
    if (freq === "WEEKLY" && byday && byday.length) {
      const week0 = new Date(start); week0.setDate(week0.getDate() - week0.getDay());
      outer:
      for (let w = 0; guard++ < 3000; w += interval) {
        for (const dow of byday.slice().sort((a, b) => a - b)) {
          const d = new Date(week0);
          d.setDate(d.getDate() + w * 7 + dow);
          d.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
          if (d < start) continue;
          if (!push(d)) break outer;
        }
        if (new Date(week0.getTime() + w * 7 * 86400000) > to && w > 0) break;
      }
      return out;
    }
    let cur = new Date(start);
    while (guard++ < 3000) {
      if (!push(cur)) break;
      const next = new Date(cur);
      if (freq === "DAILY") next.setDate(next.getDate() + interval);
      else if (freq === "WEEKLY") next.setDate(next.getDate() + 7 * interval);
      else if (freq === "MONTHLY") {
        const day = start.getDate();
        next.setDate(1); next.setMonth(next.getMonth() + interval);
        const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
        next.setDate(Math.min(day, last));
      } else next.setFullYear(next.getFullYear() + interval);
      if (next <= cur) break;
      cur = next;
    }
    return out;
  }

  /* ---------- extração: nome, valor, telefone, técnica ---------- */
  const TECNICAS = [
    "manutenção fibra de vidro", "manutenção fibra", "manutenção gel",
    "alongamento fibra de vidro", "alongamento em gel", "alongamento",
    "fibra de vidro", "esmaltação em gel", "banho de gel", "blindagem",
    "molde f1", "polygel", "acrílico", "postiça realista", "postiça",
    "decoração", "remoção", "reparo", "manutenção", "esmaltação",
    "pé e mão", "manicure", "pedicure", "unhas", "unha", "gel",
  ];
  function norm(s) {
    return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/\s+/g, " ").trim();
  }
  // Valor puro no fim do título, padrão real da agenda da Ingrid:
  // "Ana 180", "Dani 330", "Thatiana Esmaltação 150", "Elaine Spagnol 180".
  // Inteiro (ou milhar com ponto, "1.200") de 30 a 2000, precedido de palavra,
  // vira valor em reais. Telefone, horário e data não entram: o número não
  // pode estar colado em outro número por -, :, / ou . (ex.: 99999-1234,
  // 14:30, 23/12), nem ser seguido de letra (14h, 180g). Caso ambíguo ainda
  // extrai, mas marca incerto para a prévia mostrar "conferir valor".
  const VALOR_MIN = 30, VALOR_MAX = 2000;
  const PALAVRAS_GENERICAS = new Set(["plantao", "curso", "aula", "reuniao",
    "sala", "turma", "modulo", "capitulo", "dia", "mes", "ano", "cliente",
    "atendimento", "retorno", "horario", "lembrete", "compromisso", "evento"]);
  function plainTitleValue(summary) {
    let s = String(summary || "").trim();
    // tira pontuação de fechamento: "Ana 180)", "Ana 180."
    s = s.replace(/[\s)\].,;:]+$/, "");
    const m = s.match(/^(.*?)([\s\-–—|:(\[])(\d{1,3}(?:\.\d{3})+|\d{2,4})$/);
    if (!m) return null;
    const before = m[1].trim(), sep = m[2], token = m[3];
    if (/^0\d/.test(token)) return null; // 0180: código, não valor
    // colado em telefone/horário/data: "...99999-1234", "...14:30", "...23/180"
    if ((/[\-–—:/.]/.test(sep) && /\d$/.test(before)) || /^\d+$/.test(before)) return null;
    const valor = Number(token.replace(/\./g, ""));
    if (!(valor >= VALOR_MIN && valor <= VALOR_MAX)) return null;
    const words = before.split(/[\s\-–—|:;/()\[\]]+/).filter(Boolean);
    const letterWords = words.filter((w) => /[A-Za-zÀ-ÿ]/.test(w));
    if (!letterWords.length) return null; // só número: sem nome, não é atendimento
    const tecWords = new Set();
    TECNICAS.forEach((t) => norm(t).split(" ").forEach((w) => tecWords.add(w)));
    const nameWords = letterWords.filter((w) =>
      !tecWords.has(norm(w)) && !PALAVRAS_GENERICAS.has(norm(w)));
    const lastWord = norm(letterWords[letterWords.length - 1]);
    let incerto = false;
    if (!nameWords.length) incerto = true; // "Manutenção 180", "Curso 200": sem nome de cliente
    if (PALAVRAS_GENERICAS.has(lastWord)) incerto = true;
    if (valor < 100) incerto = true; // pode ser contagem/idade; reparo barato confere
    if (valor > 800) incerto = true; // acima do atendimento comum; pode ser curso/ano
    if (words.some((w) => /^\d+$/.test(w))) incerto = true; // outro número no título
    return { valor, incerto, fonte: "titulo" };
  }
  function extractValueInfo(summary, description) {
    const texts = [summary || "", description || ""];
    for (const t of texts) {
      const m = t.match(/R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
      if (m) return { valor: parseMoney(m[1]), incerto: false, fonte: "rs" };
    }
    for (const t of texts) {
      const m = t.match(/(?:^|[\s\-–—|:])(\d{2,4},\d{2})(?=$|[\s\-–—|).])/);
      if (m) return { valor: parseMoney(m[1]), incerto: false, fonte: "decimal" };
    }
    const plain = plainTitleValue(summary);
    if (plain) return plain;
    // descrição rotulada: "Valor: 180", "preço 150", "180 reais"
    const d = String(description || "");
    let m = d.match(/\b(?:valor|pre[çc]o|total)\s*[:\-]?\s*(?:R\$\s*)?(\d{2,4})(?!\d)/i) ||
      d.match(/(?:^|[\s\-–—|:(\[])(\d{2,4})\s+reais\b/i);
    if (m) {
      const valor = Number(m[1]);
      if (valor >= VALOR_MIN && valor <= VALOR_MAX)
        return { valor, incerto: false, fonte: "descricao" };
    }
    return { valor: 0, incerto: false, fonte: "" };
  }
  function extractValue(summary, description) {
    return extractValueInfo(summary, description).valor;
  }
  function parseMoney(s) {
    const v = parseFloat(String(s).replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
    return isFinite(v) && v > 0 && v <= 100000 ? Math.round(v * 100) / 100 : 0;
  }
  function extractPhone(summary, description) {
    const t = (description || "") + "\n" + (summary || "");
    const m = t.match(/(?:\+?55[\s.-]?)?\(?(\d{2})\)?[\s.-]?(9\d{4}|\d{4})[\s.-]?(\d{4})\b/);
    if (!m) return "";
    const ddd = m[1], a = m[2], b = m[3];
    if (!/^[1-9]\d$/.test(ddd)) return "";
    return "(" + ddd + ") " + a + "-" + b;
  }
  function extractTechnique(summary) {
    const n = norm(summary);
    for (const tec of TECNICAS) if (n.includes(norm(tec))) return tec;
    return "";
  }
  function extractClientName(summary) {
    let s = " " + String(summary || "") + " ";
    s = s.replace(/R\$\s*[\d.,]+/gi, " ");
    s = s.replace(/(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?(?:9\d{4}|\d{4})[\s.-]?\d{4}\b/g, " ");
    s = s.replace(/\b\d{2,4},\d{2}\b/g, " ");
    // remove palavras de técnica comparando sem acento/caixa
    const tecWords = new Set();
    TECNICAS.forEach((t) => norm(t).split(" ").forEach((w) => tecWords.add(w)));
    const noise = new Set(["cliente", "atendimento", "retorno", "horario", "marcado",
      "agendado", "confirmado", "de", "da", "do", "para", "com", "e", "em"]);
    const kept = s.split(/[\s\-–—|:;/()\[\]]+/).filter(Boolean).filter((w) => {
      const n = norm(w);
      return !tecWords.has(n) && !noise.has(n) && !/^\d+$/.test(n);
    });
    const name = kept.join(" ").replace(/\s+/g, " ").trim();
    if (name && name.length >= 2 && kept.length <= 5 && /[A-Za-zÀ-ÿ]/.test(name))
      return { nome: name.slice(0, 120), incerto: false };
    // fallback sem o valor puro do fim: "Manutenção 180" não vira nome com número
    const fallback = String(summary || "").replace(/\s+/g, " ").trim()
      .replace(/[\s\-–—|:(\[](\d{1,3}(?:\.\d{3})+|\d{2,4})[\s)\].,;:]*$/,
        (whole, token) => {
          const v = Number(token.replace(/\./g, ""));
          return v >= VALOR_MIN && v <= VALOR_MAX ? "" : whole;
        }).trim().slice(0, 120);
    return { nome: fallback || "Cliente importada", incerto: true };
  }

  /* ---------- arquivo -> ocorrências ---------- */
  // opts: {from, to} janela de expansão. Retorna ocorrências + contadores.
  function parseIcs(text, opts) {
    opts = opts || {};
    const now = opts.now || new Date();
    const from = opts.from || new Date(now.getTime() - 10 * 365 * 86400000);
    const to = opts.to || new Date(now.getTime() + 183 * 86400000);
    const events = parseEvents(text);
    let cancelled = 0, invalid = 0;
    // ocorrências substituídas por um evento com RECURRENCE-ID
    const overridden = new Set();
    events.forEach((ev) => {
      if (ev.recurrenceId && ev.uid) {
        const p = parseIcsDate(ev.recurrenceId);
        if (p) overridden.add(ev.uid + "|" + p.date.getTime());
      }
    });
    const occurrences = [];
    for (const ev of events) {
      if (ev.status === "CANCELLED") { cancelled++; continue; }
      const startP = parseIcsDate(ev.dtstart);
      if (!startP) { invalid++; continue; }
      const endP = parseIcsDate(ev.dtend);
      let durMs;
      if (endP && endP.date > startP.date) durMs = endP.date - startP.date;
      else if (ev.duration && parseDuration(ev.duration)) durMs = parseDuration(ev.duration);
      else durMs = startP.allDay ? 86400000 : 3600000;
      const ex = new Set();
      ev.exdates.forEach((prop) => {
        prop.value.split(",").forEach((v) => {
          const p = parseIcsDate({ value: v.trim(), params: prop.params });
          if (p) ex.add(p.date.getTime());
        });
      });
      const starts = ev.recurrenceId ? [startP.date]
        : expandStarts(startP.date, ev.rrule, from, to);
      const info = extractClientName(ev.summary);
      const valorInfo = extractValueInfo(ev.summary, ev.description);
      const valor = valorInfo.valor;
      const whatsapp = extractPhone(ev.summary, ev.description);
      const tecnica = extractTechnique(ev.summary);
      for (const st of starts) {
        if (st < from || st > to) continue;
        if (ex.has(st.getTime())) continue;
        if (!ev.recurrenceId && ev.uid && overridden.has(ev.uid + "|" + st.getTime())) continue;
        occurrences.push({
          uid: ev.uid, summary: ev.summary, description: ev.description,
          nome: info.nome, nomeIncerto: info.incerto,
          valor, valorIncerto: valorInfo.incerto, whatsapp, tecnica,
          inicio: st, fim: new Date(st.getTime() + durMs),
          allDay: startP.allDay, recorrente: !!ev.rrule,
        });
      }
    }
    occurrences.sort((a, b) => a.inicio - b.inicio);
    return { occurrences, totalEvents: events.length, cancelled, invalid };
  }

  /* ---------- plano de importação (prévia/dedupe) ---------- */
  // existingClientes: [{id,nome}], existingAppts: [{cliente_id,inicio}]
  // period: "padrao" (-90d..+6m) | "futuros" | "tudo"
  function buildPlan(occurrences, existingClientes, existingAppts, period, now) {
    now = now || new Date();
    const startToday = new Date(now); startToday.setHours(0, 0, 0, 0);
    const from = period === "futuros" ? startToday
      : period === "tudo" ? new Date(0)
      : new Date(now.getTime() - 90 * 86400000);
    const to = new Date(now.getTime() + 183 * 86400000);
    const clienteByNorm = new Map();
    (existingClientes || []).forEach((c) => clienteByNorm.set(norm(c.nome), c));
    const existingKeys = new Set((existingAppts || []).map((a) => {
      const c = (existingClientes || []).find((x) => x.id === a.cliente_id);
      return (c ? norm(c.nome) : a.cliente_id) + "|" + new Date(a.inicio).getTime();
    }));
    const seen = new Set();
    const items = [];
    let foraDoPeriodo = 0;
    for (const o of occurrences) {
      if (o.inicio < from || o.inicio > to) { foraDoPeriodo++; continue; }
      const key = norm(o.nome) + "|" + o.inicio.getTime();
      const duplicado = existingKeys.has(key) || seen.has(key);
      seen.add(key);
      items.push(Object.assign({}, o, {
        duplicado,
        clienteExistente: clienteByNorm.has(norm(o.nome)),
        passado: o.inicio < now,
        selecionado: !duplicado && !o.allDay,
      }));
    }
    const sel = items.filter((i) => i.selecionado);
    const novas = new Set(sel.filter((i) => !i.clienteExistente).map((i) => norm(i.nome)));
    return {
      items, foraDoPeriodo,
      resumo: {
        total: items.length,
        clientesNovas: novas.size,
        futuros: sel.filter((i) => !i.passado).length,
        historico: sel.filter((i) => i.passado).length,
        duplicados: items.filter((i) => i.duplicado).length,
        diaInteiro: items.filter((i) => i.allDay).length,
        selecionados: sel.length,
      },
    };
  }

  const api = { parseIcs, parseEvents, parseIcsDate, expandStarts, buildPlan,
    extractClientName, extractValue, extractValueInfo, extractPhone, extractTechnique, norm };
  global.IcsImport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
