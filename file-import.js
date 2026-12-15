/* ============================================================
   Agenda ViewGo — Enviar Arquivo (despesas e receitas por IA)
   ------------------------------------------------------------
   Entradas: botão flutuante "Enviar Arquivo" e "Compartilhar" do
   celular (agenda_flutter/lib/shared_files.dart → canal AgendaFiles).
   1. O arquivo é aberto aqui mesmo (PDF, imagem, Excel, Word, CSV, OFX,
      texto) e dividido em partes pequenas.
   2. Cada parte vai para o Worker (/scanner-worker, rota /extract). A IA só
      transcreve; parcelas pagas/que faltam e datas são calculadas aqui.
   3. Nada é gravado sem a pessoa conferir e tocar em "Lançar".
   ============================================================ */
(function () {
  'use strict';

  // ==========================================================
  // CÁLCULOS (sem tela: testáveis fora do navegador)
  // ==========================================================
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const DAY = 86400000;
  const MAX_INSTALLMENTS = 600;

  function parseIso(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2] - 1, d = +m[3];
    if (y < 1990 || y > 2090 || mo < 0 || mo > 11 || d < 1 || d > new Date(y, mo + 1, 0).getDate()) return null;
    return { y, m: mo, d };
  }
  const utc = (p) => Date.UTC(p.y, p.m, p.d);
  const daysBetween = (a, b) => Math.round((utc(parseIso(b)) - utc(parseIso(a))) / DAY);

  // Data da série n períodos depois (ou antes) — mesma regra do calendário do app:
  // o dia do vencimento é mantido e encolhe só nos meses mais curtos.
  function addPeriods(date, n, rec, dueDay) {
    const p = parseIso(date);
    if (!p) return '';
    if (rec === 'daily' || rec === 'weekly') {
      const x = new Date(utc(p) + n * (rec === 'weekly' ? 7 : 1) * DAY);
      return iso(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
    }
    if (rec === 'monthly' || rec === 'yearly') {
      const months = p.y * 12 + p.m + n * (rec === 'yearly' ? 12 : 1);
      const y = Math.floor(months / 12), m = months % 12;
      return iso(y, m, Math.min(dueDay || p.d, new Date(y, m + 1, 0).getDate()));
    }
    return date;
  }

  function periodsBetween(a, b, rec) {
    const p = parseIso(a), q = parseIso(b);
    if (rec === 'daily') return daysBetween(a, b);
    if (rec === 'weekly') return Math.round(daysBetween(a, b) / 7);
    const months = (q.y - p.y) * 12 + (q.m - p.m);
    return rec === 'yearly' ? Math.round(months / 12) : months;
  }

  const normDesc = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\b(parcela|parc)\b\.?/g, ' ').replace(/\b\d{1,3}\s*(\/|de)\s*\d{1,3}\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();

  // Uma linha lida pela IA → parcela k de n, quantas já foram pagas
  function readPlan(it) {
    let { k, total, paidCount, left } = it;
    if (left != null && !total) total = (paidCount != null ? paidCount : (k ? (it.paid ? k : k - 1) : 0)) + left;
    if (left != null && paidCount == null && total >= left) paidCount = total - left;
    if (total && paidCount != null && paidCount > total) paidCount = total;
    const isPlan = total > 1 || k > 1;
    if (!isPlan) return null;
    if (!k) k = total ? Math.min(total, (paidCount || 0) + 1) : 1;
    const paid = Math.max(k - 1, paidCount || 0, it.paid ? k : 0);
    return { k, total: total || null, paid };
  }

  function mostCommon(list) {
    const count = new Map();
    list.forEach(v => count.set(v, (count.get(v) || 0) + 1));
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  const TOLERANCE = { daily: 0, weekly: 2, monthly: 5, yearly: 5 };
  function sameStart(a, b, rec) {
    if (!a || !b) return a === b;
    return Math.abs(daysBetween(a, b)) <= (TOLERANCE[rec] || 0);
  }

  /**
   * Junta o que a IA leu em todas as partes de UM documento e devolve os
   * lançamentos prontos para conferência.
   * parts: [{ doc, items }] na ordem do documento.
   */
  function buildEntries(parts) {
    const doc = { type: 'other', due: null, ref: null };
    parts.forEach(p => {
      if (doc.type === 'other' && p.doc && p.doc.type) doc.type = p.doc.type;
      if (!doc.due && p.doc && p.doc.due) doc.due = p.doc.due;
      if (!doc.ref && p.doc && /^\d{4}-\d{2}$/.test(p.doc.ref || '')) doc.ref = p.doc.ref;
    });
    const payslip = doc.type === 'payslip';

    const out = [];
    let order = 0;      // posição no documento, para conferir na mesma sequência
    const plans = [];   // parcelados
    const repeats = []; // repetem sem número de parcelas
    parts.forEach(p => (p.items || []).forEach(raw => {
      const it = { ...raw };
      const charged = doc.type === 'card_bill' || doc.type === 'bill';
      // Na fatura, tudo sai no vencimento dela
      if (doc.type === 'card_bill' && doc.due) it.date = doc.due;
      else if (!it.date && charged) it.date = doc.due;
      if (doc.type === 'card_bill') it.paid = false;
      if (payslip) {
        // Totais e líquido do contracheque não são lançamentos
        if (/^(totais|total|l[ií]quido|valor l[ií]quido|sal[aá]rio l[ií]quido)\b/i.test(String(it.desc || '').trim())) return;
        it.paid = true; // o que está no contracheque já foi descontado ou recebido
      }

      const base = { order: order++, type: it.type, desc: it.desc, amount: it.amount, evidence: [it.evidence], uncertain: !!it.uncertain, amounts: {} };
      const plan = readPlan(it);
      if (plan) {
        const rec = it.freq && it.freq !== 'none' ? it.freq : 'monthly';
        const day = it.date && parseIso(it.date).d;
        const start = it.date ? addPeriods(it.date, 1 - plan.k, rec, day) : '';
        plans.push({ ...base, rec, ...plan, date: it.date || '', start, ks: new Map([[plan.k, it]]) });
      } else if (it.freq && it.freq !== 'none') {
        repeats.push({ ...base, rec: it.freq, date: it.date || '', paid: it.paid ? 1 : 0 });
      } else {
        out.push({ ...base, rec: 'none', date: it.date || '', dueDay: null, total: 0, paid: it.paid ? 1 : 0 });
      }
    }));

    // Parcelas da mesma dívida em linhas (ou páginas) separadas viram uma série só.
    // Precisam começar na mesma época: duas compras na mesma loja não se misturam.
    const groups = [];
    plans.forEach(x => {
      const g = groups.find(y => y.type === x.type && y.rec === x.rec && y.total === x.total && x.total &&
        normDesc(y.desc) === normDesc(x.desc) && !y.ks.has(x.k) && sameStart(y.start, x.start, x.rec));
      if (!g) { groups.push(x); return; }
      g.ks.set(x.k, x.ks.get(x.k));
      g.paid = Math.max(g.paid, 0);
      g.uncertain = g.uncertain || x.uncertain;
      if (g.evidence.length < 3) g.evidence.push(x.evidence[0]);
      g.merged = true;
    });
    groups.forEach(g => {
      const ks = [...g.ks.keys()].sort((a, b) => a - b);
      const items = ks.map(k => g.ks.get(k));
      const amount = mostCommon(items.map(i => i.amount));
      const amounts = {};
      ks.forEach((k, n) => { if (items[n].amount !== amount) amounts[k] = items[n].amount; });

      let paid = g.paid;
      if (g.merged) {
        // Antes da primeira listada: já pagas. Depois, conta as marcadas em sequência.
        paid = Math.max(ks[0] - 1, ...items.map(i => i.paidCount || 0));
        while (g.ks.has(paid + 1) && g.ks.get(paid + 1).paid) paid++;
      }
      const dated = ks.filter(k => g.ks.get(k).date);
      let start = '', dueDay = null;
      if (dated.length) {
        dueDay = mostCommon(dated.map(k => parseIso(g.ks.get(k).date).d));
        start = addPeriods(g.ks.get(dated[0]).date, 1 - dated[0], g.rec, dueDay);
      }
      out.push({
        order: g.order, type: g.type, desc: g.desc, amount, amounts, evidence: g.evidence, uncertain: g.uncertain,
        rec: g.rec, date: start, dueDay, total: g.total, paid: g.total ? Math.min(paid, g.total) : paid,
        anchorK: dated.length ? null : ks[0] // sem data: a data informada depois é a da parcela ks[0]
      });
    });

    // Mesma cobrança repetida no documento (ex.: assinatura em 3 meses do extrato)
    const pending = repeats.slice();
    while (pending.length) {
      const first = pending.shift();
      const same = [first];
      for (let i = pending.length - 1; i >= 0; i--) {
        const x = pending[i];
        if (x.type === first.type && x.rec === first.rec && normDesc(x.desc) === normDesc(first.desc)) same.push(pending.splice(i, 1)[0]);
      }
      const single = (x, rec) => out.push({ ...x, rec, dueDay: x.date ? parseIso(x.date).d : null, total: 0 });
      if (same.length === 1) { single(first, first.rec); continue; }
      same.sort((a, b) => a.date.localeCompare(b.date));
      const start = same[0].date;
      const inOrder = same.every((x, n) => x.date && periodsBetween(start, x.date, first.rec) === n &&
        sameStart(addPeriods(start, n, first.rec), x.date, first.rec));
      if (!inOrder) { same.forEach(x => single(x, 'none')); continue; }
      const amount = same[same.length - 1].amount; // o valor mais recente vale para os próximos
      const amounts = {};
      same.forEach((x, n) => { if (x.amount !== amount) amounts[n + 1] = x.amount; });
      let paid = 0;
      while (paid < same.length && same[paid].paid) paid++;
      out.push({
        ...same[same.length - 1], amount, amounts, date: start, dueDay: parseIso(start).d, total: 0, paid,
        evidence: same.slice(0, 3).map(x => x.evidence[0]), uncertain: same.some(x => x.uncertain)
      });
    }

    out.sort((a, b) => a.order - b.order);
    out.forEach(e => {
      if (e.rec !== 'monthly' && e.rec !== 'yearly') e.dueDay = null;
      if (!e.anchorK) e.anchorK = null;
      delete e.ks; delete e.merged; delete e.start; delete e.k;
    });
    return { doc, entries: out };
  }

  // Data informada para um lançamento que veio sem data. Em parcelado sem data,
  // a data é a da parcela que aparece no documento (ex.: 026/096 → parcela 26).
  // fifth: lança no 5º dia útil do mês da data (como a opção do formulário de finanças)
  function placeAt(e, date, fifth) {
    const p = parseIso(date);
    e.fifthBiz = !!fifth && canFifthBiz(e);
    if (!p) { e.date = ''; e.dueDay = null; return; }
    const monthly = e.rec === 'monthly' || e.rec === 'yearly';
    const back = e.rec !== 'none' && e.anchorK > 1 ? 1 - e.anchorK : 0;
    if (e.fifthBiz) {
      e.dueDay = null;
      const m = parseIso(addPeriods(iso(p.y, p.m, 1), back, e.rec, 1));
      e.date = fifthBizOf(m.y, m.m);
      return;
    }
    e.dueDay = monthly ? p.d : null;
    e.date = back ? addPeriods(date, back, e.rec, p.d) : date;
  }

  const canFifthBiz = (e) => e.rec === 'none' || e.rec === 'monthly' || e.rec === 'yearly';

  // 5º dia útil do mês: usa o cálculo do app (com feriados); fora dele, só fins de semana
  function fifthBizOf(y, m) {
    if (typeof getFifthBusinessDay === 'function') return getFifthBusinessDay(y, m);
    let count = 0;
    for (let d = 1; d <= 31; d++) {
      const x = new Date(Date.UTC(y, m, d));
      if (x.getUTCMonth() !== m) break;
      const w = x.getUTCDay();
      if (w >= 1 && w <= 5 && ++count === 5) return iso(y, m, d);
    }
    return null;
  }

  function occurrence(e, n) { // n começa em 1
    if (e.fifthBiz && parseIso(e.date)) {
      const p = parseIso(e.date);
      const m = parseIso(addPeriods(iso(p.y, p.m, 1), n - 1, e.rec, 1));
      return fifthBizOf(m.y, m.m);
    }
    return addPeriods(e.date, n - 1, e.rec, e.dueDay);
  }

  function entryProblem(e) {
    if (!String(e.desc || '').trim()) return 'desc';
    if (!(e.amount > 0)) return 'amount';
    if (!parseIso(e.date)) return 'date';
    if (e.rec !== 'none' && e.total == null) return 'total';
    return null;
  }

  // Formato gravado no banco (o mesmo do formulário de finanças)
  function toRecord(e, id, createdAt) {
    const r = {
      id, type: e.type, desc: e.desc.trim(), amount: e.amount, date: e.date,
      recurrence: e.rec, installments: e.rec === 'none' ? 0 : (e.total || 0),
      fifthBizDay: !!e.fifthBiz && canFifthBiz(e), createdAt, source: 'file'
    };
    const canPay = e.type === 'expense'; // o app só marca despesas como pagas
    if (e.rec === 'none') {
      if (canPay && e.paid) r.checked = true;
      return r;
    }
    if (!r.fifthBizDay && e.dueDay && e.dueDay !== parseIso(e.date).d) r.dueDay = e.dueDay;
    const overrides = {};
    const put = (n, data) => { const d = occurrence(e, n); overrides[d] = { ...(overrides[d] || {}), ...data }; };
    if (canPay) for (let n = 1; n <= e.paid; n++) put(n, { checked: true });
    Object.keys(e.amounts || {}).forEach(n => { if (!e.total || +n <= e.total) put(+n, { amount: e.amounts[n] }); });
    if (Object.keys(overrides).length) r.overrides = overrides;
    return r;
  }

  // Texto em pedaços que cabem num pedido, sem cortar linhas no meio
  function splitText(text, max) {
    const chunks = [];
    let cur = '';
    String(text).split('\n').forEach(line => {
      while (line.length > max) {
        if (cur) { chunks.push(cur); cur = ''; }
        chunks.push(line.slice(0, max));
        line = line.slice(max);
      }
      if (cur && cur.length + line.length + 1 > max) { chunks.push(cur); cur = ''; }
      cur += (cur ? '\n' : '') + line;
    });
    if (cur.trim()) chunks.push(cur);
    return chunks.filter(c => c.trim());
  }

  function ofxToText(raw) {
    const field = (block, tag) => {
      const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
      return m ? m[1].trim() : '';
    };
    const rows = raw.split(/<STMTTRN>/i).slice(1).map(b => {
      const d = field(b, 'DTPOSTED');
      const desc = [field(b, 'NAME'), field(b, 'MEMO')].filter(Boolean).join(' - ');
      return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} | ${desc} | ${field(b, 'TRNAMT')}`;
    });
    if (!rows.length) return '';
    const card = /<CREDITCARDMSGSRSV1>/i.test(raw);
    return `${card ? 'Lançamentos de cartão de crédito' : 'Extrato bancário'} (data | descrição | valor; negativo = saída)\n${rows.join('\n')}`;
  }

  // "1.234,56", "1234.56", "R$ 50" → número
  function parseMoney(s) {
    let v = String(s == null ? '' : s).replace(/[^\d.,]/g, '');
    if (v.includes(',') && v.lastIndexOf(',') > v.lastIndexOf('.')) v = v.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, '');
    else v = v.replace(/,/g, '');
    const n = Math.round(Number(v) * 100) / 100;
    return n > 0 ? n : 0;
  }

  // ---------- texto de PDF com colunas ----------
  // No texto corrido a coluna de cada valor se perde (no contracheque, VANTAGENS
  // e DESCONTOS ficam lado a lado). Pela posição na página, cada valor da tabela
  // ganha o nome da sua coluna antes de ir para a IA.
  const COLUMNS = [
    { key: 'r', re: /^(vantagens?|proventos?|cr[eé]ditos?|rendimentos?|receitas?)$/i, name: 'receita' },
    { key: 'e', re: /^(descontos?|d[eé]bitos?|dedu[cç](?:ões|oes|ão|ao)|despesas?)$/i, name: 'despesa' },
    { key: 'p', re: /^(parc\.?|parcelas?|prazo|presta[cç](?:ão|ao|ões|oes))$/i, name: 'parcela' }
  ];
  const MONEY_RE = /^-?(\d{1,3}(\.\d{3})+|\d+),\d{2}-?$/;
  const PARC_RE = /^\d{1,3}\/\d{1,3}$/;
  const tableEnd = (text) => /TOTA(L|IS)|L[IÍ]QUIDO|LIQUIDO/i.test(text.replace(/\s+/g, ''));

  // items: [{ s, x, y, w, h }] como vêm do pdf.js
  function layoutText(items) {
    // Palavra por palavra, com a posição aproximada de cada uma
    const words = [];
    items.filter(i => i.s && i.s.trim()).forEach(i => {
      const cw = i.s.length ? i.w / i.s.length : 0;
      const re = /\S+/g;
      let m;
      while ((m = re.exec(i.s))) words.push({ s: m[0], x: i.x + m.index * cw, w: m[0].length * cw, y: i.y, h: i.h });
    });
    words.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    words.forEach(i => {
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.y - i.y) <= Math.max(2, i.h * 0.4)) line.items.push(i);
      else lines.push({ y: i.y, items: [i] });
    });
    const join = (list) => {
      let s = '', end = null;
      list.forEach(i => {
        const gap = end == null ? 0 : i.x - end;
        s += (end == null ? '' : gap > i.h * 1.5 ? '   ' : gap > i.h * 0.15 ? ' ' : '') + i.s;
        end = i.x + i.w;
      });
      return s.trim();
    };

    let cols = null;  // colunas da tabela aberta
    let quiet = 0;    // linhas seguidas sem valor nenhum
    return lines.map(l => {
      l.items.sort((a, b) => a.x - b.x);
      const found = [];
      l.items.forEach(i => {
        const c = COLUMNS.find(c => c.re.test(i.s));
        if (c && !found.some(f => f.key === c.key)) found.push({ key: c.key, name: c.name, label: i.s.toUpperCase(), cx: i.x + i.w / 2 });
      });
      const text = join(l.items);
      if (found.some(f => f.key === 'r') && found.some(f => f.key === 'e')) {
        cols = found;
        quiet = 0;
        return `TABELA (cada valor abaixo já vem marcado com a coluna em que está): ${text}`;
      }
      if (!cols) return text;
      if (tableEnd(text)) { cols = null; return `FIM DA TABELA. ${text}`; }

      const near = (i, keys) => {
        const cx = i.x + i.w / 2;
        let best = null;
        cols.forEach(c => { if (keys.includes(c.key) && (!best || Math.abs(c.cx - cx) < Math.abs(best.cx - cx))) best = c; });
        return best;
      };
      const rest = [], tags = [];
      l.items.forEach(i => {
        let c = null;
        if (MONEY_RE.test(i.s)) c = near(i, ['r', 'e']);
        else if (PARC_RE.test(i.s) && cols.some(x => x.key === 'p')) {
          const p = near(i, ['p']), m = near(i, ['r', 'e', 'p']);
          if (p === m) c = p;
        }
        if (c) tags.push(`[${c.name} (${c.label}): ${i.s}]`);
        else rest.push(i);
      });
      if (!tags.length && ++quiet > 25) cols = null;
      if (tags.length) quiet = 0;
      return [join(rest), ...tags].filter(Boolean).join('   ');
    }).join('\n');
  }

  const core = { parseIso, addPeriods, buildEntries, occurrence, entryProblem, toRecord, splitText, ofxToText, parseMoney, layoutText, placeAt };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }

  // ==========================================================
  // TELA E LEITURA DOS ARQUIVOS
  // ==========================================================
  const API_URL = String(window.AGENDA_SCANNER_URL || 'https://agenda-scanner.viewgoagenda.workers.dev').replace(/\/+$/, '');
  const MAX_FILE = 15 * 1024 * 1024;
  const CHUNK_CHARS = 3200;
  const MAX_PARTS = 40;
  const MAX_IMAGE_PAGES = 12;
  const REQUEST_TIMEOUT = 75000;

  const $id = (id) => document.getElementById(id);
  const t = (k, vars) => {
    let s = i18n.t(k);
    if (vars) Object.keys(vars).forEach(v => { s = s.split(`{${v}}`).join(vars[v]); });
    return s;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const fail = (code) => { const e = new Error(code); e.code = code; return e; };
  const today = () => toDateStr(new Date());
  const isOpen = () => !$id('modal-import').classList.contains('hidden');

  const state = {
    view: 'pick',     // pick | working | password | problem | review
    run: 0,           // muda ao cancelar: respostas antigas são ignoradas
    queue: [],        // arquivos esperando
    docs: [],         // documentos lidos: { name, units: [{ text|image, result, error }] }
    entries: [],      // lançamentos para conferir
    notes: [],        // avisos sobre a leitura
    bulkDate: '',     // data única para os lançamentos sem data
    bulkFifth: false, // ...ou o 5º dia útil do mês dela
    closedByUser: false,
    askPassword: null
  };

  // ---------- telas ----------
  function setView(view) {
    state.view = view;
    ['pick', 'working', 'password', 'problem', 'review'].forEach(v => $id(`import-${v}`).classList.toggle('hidden', v !== view));
    $id('import-footer').classList.toggle('hidden', view !== 'review');
  }

  function openImport() {
    state.closedByUser = false;
    if (isOpen()) return;
    lastModalOpen = 0; // openModal ignora aberturas em sequência
    openModal('modal-import');
  }

  function progress(title, detail, ratio) {
    $id('import-working-title').textContent = title;
    $id('import-working-detail').textContent = detail || '';
    $id('import-bar').style.width = `${Math.round(Math.max(0.04, Math.min(1, ratio || 0)) * 100)}%`;
  }

  // Terminou enquanto a janela estava fechada
  function surface() {
    if (isOpen()) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
    if (state.closedByUser || typing) showToast(t('imp_ready_toast'), 5000);
    else openImport();
  }

  function showProblem(title, text, { retry = false, partial = false } = {}) {
    $id('import-problem-title').textContent = title;
    $id('import-problem-text').textContent = text;
    $id('btn-import-retry').classList.toggle('hidden', !retry);
    $id('btn-import-partial').classList.toggle('hidden', !partial);
    $id('btn-import-other').classList.toggle('hidden', partial);
    setView('problem');
    surface();
  }

  function errorText(code) {
    const key = {
      offline: 'imp_err_offline', network: 'imp_err_offline', unauthorized: 'imp_err_login',
      too_big: 'imp_err_big', unsupported: 'imp_err_type', empty: 'imp_err_empty', broken: 'imp_err_broken',
      password: 'imp_err_password', not_found: 'imp_err_server', server_not_configured: 'imp_err_server',
      rate_limited: 'imp_err_busy', ai_busy: 'imp_err_busy', timeout: 'imp_err_busy'
    }[code];
    return t(key || 'imp_err_generic');
  }

  // ---------- abrir arquivos ----------
  const scripts = {};
  function loadScript(src) {
    return scripts[src] || (scripts[src] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => { delete scripts[src]; s.remove(); rej(fail('network')); };
      document.head.appendChild(s);
    }));
  }

  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { /* arquivo antigo */ }
    return new TextDecoder('windows-1252').decode(bytes);
  }

  function canvasToJpeg(canvas) {
    let data = canvas.toDataURL('image/jpeg', 0.85);
    if (data.length > 2500000) data = canvas.toDataURL('image/jpeg', 0.65);
    if (data.length > 2500000) data = canvas.toDataURL('image/jpeg', 0.45);
    return data;
  }

  async function readImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(fail('broken'));
        im.src = url;
      });
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) throw fail('broken');
      const draw = (sy, sh) => {
        const scale = Math.min(1, 2000 / Math.max(w, sh));
        const c = document.createElement('canvas');
        c.width = Math.round(w * scale); c.height = Math.round(sh * scale);
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, sy, w, sh, 0, 0, c.width, c.height);
        return { image: canvasToJpeg(c) };
      };
      // Captura de tela muito comprida: em partes, senão a letra fica ilegível
      const tall = w * 2.6;
      if (h <= tall) return [draw(0, h)];
      const n = Math.min(MAX_IMAGE_PAGES, Math.ceil(h / (w * 2)));
      return Array.from({ length: n }, (_, i) => draw(Math.round(i * h / n), Math.round(h / n)));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Texto da página na ordem de leitura, uma linha por altura
  async function pdfPageText(page) {
    const content = await page.getTextContent();
    return layoutText(content.items.filter(i => i.str && i.str.trim())
      .map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || i.height || 8 })));
  }

  // Página escaneada ou com fonte embaralhada não tem texto aproveitável
  function usableText(s) {
    const letters = (s.match(/[\p{L}\p{N}]/gu) || []).length;
    const strange = (s.match(/[-�\u0000-\u0008]/g) || []).length;
    return letters >= 60 && /\d/.test(s) && strange < letters * 0.05;
  }

  function askPassword(wrong) {
    return new Promise((res, rej) => {
      state.askPassword = { res, rej };
      $id('import-password-error').classList.toggle('hidden', !wrong);
      $id('import-password-input').value = '';
      setView('password');
      surface();
      setTimeout(() => $id('import-password-input').focus(), 300);
    });
  }

  async function readPdf(bytes, notes) {
    await loadScript('vendor/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    // isEvalSupported: false — um PDF malicioso não pode executar código na página
    const task = pdfjsLib.getDocument({ data: bytes, isEvalSupported: false });
    let cancelled = false;
    task.onPassword = (update, reason) => {
      askPassword(reason === 2).then(p => { setView('working'); update(p); }, () => { cancelled = true; task.destroy(); });
    };
    let pdf;
    try { pdf = await task.promise; } catch (e) { throw fail(cancelled ? 'password' : 'broken'); }
    try {
      const units = [];
      let text = '';
      let images = 0, skipped = 0;
      const flush = () => { splitText(text, CHUNK_CHARS).forEach(c => units.push({ text: c })); text = ''; };
      for (let n = 1; n <= pdf.numPages; n++) {
        if (units.length >= MAX_PARTS) { skipped += pdf.numPages - n + 1; break; }
        progress(t('imp_opening'), t('imp_page', { n, total: pdf.numPages }), 0.05 + 0.1 * n / pdf.numPages);
        const page = await pdf.getPage(n);
        const s = await pdfPageText(page);
        if (usableText(s)) {
          text += (text ? '\n' : '') + s;
        } else if (images < MAX_IMAGE_PAGES) {
          flush();
          images++;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(4, 1900 / Math.max(base.width, base.height)) });
          const c = document.createElement('canvas');
          c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
          await page.render({ canvasContext: c.getContext('2d'), viewport, background: '#fff' }).promise;
          units.push({ image: canvasToJpeg(c) });
        } else {
          skipped++;
        }
        page.cleanup();
      }
      flush();
      if (skipped) notes.push(t('imp_note_skipped', { n: skipped }));
      return units;
    } finally {
      task.destroy();
    }
  }

  function readDocx(zip) {
    const entry = XLSX.CFB.find(zip, '/word/document.xml');
    if (!entry) throw fail('unsupported');
    const xml = decodeText(new Uint8Array(entry.content));
    const box = document.createElement('textarea'); // só para decodificar &amp; etc.
    return xml.replace(/<w:tab\/>/g, ' ').replace(/<\/w:tc>/g, ' | ').replace(/<\/w:tr>/g, '\n')
      .replace(/<w:br[^>]*>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
      .replace(/&[#\w]+;/g, (e) => { box.innerHTML = e; return box.value; })
      .replace(/\n\s*\|/g, ' |').replace(/\n{2,}/g, '\n');
  }

  async function readSheetOrDoc(bytes, name) {
    await loadScript('vendor/xlsx.full.min.js');
    try {
      const cfb = XLSX.CFB.read(bytes, { type: 'array' });
      if (XLSX.CFB.find(cfb, '/word/document.xml')) return readDocx(cfb);
    } catch (e) { if (e.code) throw e; }
    if (/\.(docx?|pptx?|zip|jar|apk)$/i.test(name)) throw fail('unsupported');
    let wb;
    try { wb = XLSX.read(bytes, { type: 'array', dateNF: 'yyyy-mm-dd' }); } catch (e) { throw fail('broken'); }
    return wb.SheetNames.map(n => {
      const csv = XLSX.utils.sheet_to_csv(wb.Sheets[n], { FS: ' | ', blankrows: false, dateNF: 'yyyy-mm-dd' });
      return csv.replace(/[ |]+$/gm, '').trim() ? `Planilha: ${n}\n${csv.replace(/[ |]+$/gm, '')}` : '';
    }).filter(Boolean).join('\n');
  }

  async function readFile(file, notes) {
    if (file.size > MAX_FILE) throw fail('too_big');
    if (!file.size) throw fail('empty');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const name = file.name || '';
    const head = String.fromCharCode(...bytes.slice(0, 1024));
    let text;
    if (head.includes('%PDF-')) return readPdf(bytes, notes);
    if (/^\x89PNG|^\xFF\xD8\xFF|^GIF8|^BM|^RIFF[\s\S]{4}WEBP|^[\s\S]{4}ftyp(heic|heix|mif1|avif)/.test(head)) return readImage(file);
    if (/^PK\x03\x04|^\xD0\xCF\x11\xE0/.test(head)) text = await readSheetOrDoc(bytes, name);
    else if (head.includes('\x00')) throw fail('unsupported');
    else {
      text = decodeText(bytes);
      if (/<OFX>/i.test(text)) text = ofxToText(text);
      else if (/^\s*<(!doctype html|html)/i.test(text)) {
        text = new DOMParser().parseFromString(text, 'text/html').body.innerText || '';
      }
    }
    const units = splitText(text.replace(/\r\n?/g, '\n').replace(/[ \t]{4,}/g, '   '), CHUNK_CHARS).map(c => ({ text: c }));
    if (!units.length) throw fail('empty');
    if (units.length > MAX_PARTS) {
      notes.push(t('imp_note_long'));
      units.length = MAX_PARTS;
    }
    return units;
  }

  // ---------- IA ----------
  async function callExtract(payload) {
    if (navigator.onLine === false) throw fail('offline');
    const user = firebase.auth().currentUser;
    if (!user) throw fail('unauthorized');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`${API_URL}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw fail(data.error || `http_${res.status}`);
      if (!Array.isArray(data.items)) throw fail('ai_failed');
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') throw fail('timeout');
      if (e && e.code && typeof e.code === 'string' && !/^auth\//.test(e.code)) throw e;
      throw fail(navigator.onLine === false ? 'offline' : 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  const PERMANENT = ['unauthorized', 'not_found', 'server_not_configured', 'origin_not_allowed', 'bad_text', 'bad_image', 'image_too_large', 'offline'];

  async function askUnit(doc, unit, isFirst, run) {
    const known = doc.units.map(u => u.result && u.result.doc).filter(Boolean);
    const first = doc.units[0];
    const payload = {
      today: today(),
      doc: {
        type: (known.find(d => d.type !== 'other') || {}).type,
        due: (known.find(d => d.due) || {}).due,
        ref: (known.find(d => d.ref) || {}).ref
      }
    };
    if (unit.image) payload.image = unit.image;
    else {
      payload.text = unit.text;
      if (!isFirst && first.text) payload.context = first.text.slice(0, 700);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await callExtract(payload);
        // Resposta cortada por ser grande: divide a parte em duas e lê de novo
        if (r.truncated && unit.text && unit.text.length > 500 && unit.text.includes('\n') && run === state.run) {
          const halves = splitText(unit.text, Math.ceil(unit.text.length / 2) + 80);
          if (halves.length > 1) {
            const results = [];
            for (const h of halves) {
              const sub = { text: h };
              await askUnit(doc, sub, false, run);
              if (sub.error) throw fail(sub.error);
              results.push(sub.result);
            }
            unit.result = {
              doc: r.doc, items: results.flatMap(x => x.items),
              dropped: results.reduce((s, x) => s + x.dropped, 0), truncated: results.some(x => x.truncated)
            };
            unit.error = null;
            return;
          }
        }
        unit.result = r;
        unit.error = null;
        return;
      } catch (e) {
        const code = (e && e.code) || 'ai_failed';
        if (attempt >= 3 || PERMANENT.includes(code) || run !== state.run) { unit.error = code; return; }
        await wait(code === 'rate_limited' ? 20000 : [2000, 6000, 12000][attempt]);
      }
    }
  }

  async function readDocument(doc, run) {
    const todo = doc.units.filter(u => !u.result);
    let done = doc.units.length - todo.length;
    const show = () => progress(t('imp_reading'), doc.units.length > 1 ? t('imp_part', { n: Math.min(done + 1, doc.units.length), total: doc.units.length }) : doc.name,
      0.15 + 0.85 * done / doc.units.length);
    show();
    const next = async () => {
      while (todo.length && run === state.run) {
        const u = todo.shift();
        await askUnit(doc, u, u === doc.units[0], run);
        if (run !== state.run) return;
        done++;
        show();
      }
    };
    // A primeira parte diz o tipo e o vencimento do documento: as outras esperam por ela
    if (todo[0] === doc.units[0]) {
      const u = todo.shift();
      await askUnit(doc, u, true, run);
      if (run !== state.run) return;
      if (u.error && PERMANENT.includes(u.error)) { todo.forEach(x => { x.error = u.error; }); return; }
      done++;
      show();
    }
    await Promise.all([next(), next()]);
  }

  let running = false;
  async function work() {
    if (running) return;
    running = true;
    const run = state.run;
    try {
      const unreadable = [];
      while (state.queue.length && run === state.run) {
        const file = state.queue.shift();
        setView('working');
        progress(t('imp_opening'), file.name, 0.05);
        try {
          const units = await readFile(file, state.notes);
          if (run !== state.run) return;
          if (!units.length) throw fail('empty');
          state.docs.push({ name: file.name || t('imp_file'), units, built: false });
        } catch (e) {
          if (run !== state.run) return;
          if (!(e && e.code)) console.error('[Enviar Arquivo] erro ao abrir:', e);
          unreadable.push({ name: file.name, code: (e && e.code) || 'broken' });
        }
      }
      for (const doc of state.docs) {
        if (doc.built) continue;
        setView('working');
        await readDocument(doc, run);
        if (run !== state.run) return;
      }
      unreadable.forEach(u => state.notes.push(`${u.name}: ${errorText(u.code)}`));
      const pending = state.docs.filter(d => !d.built);
      const failed = pending.flatMap(d => d.units).filter(u => !u.result);
      if (failed.length) {
        const total = pending.flatMap(d => d.units).length;
        const partial = failed.length < total || state.entries.length > 0;
        showProblem(
          partial ? t('imp_partial_title') : t('imp_fail_title'),
          (total > 1 && partial ? `${t('imp_partial_text', { n: failed.length, total })} ` : '') + errorText(failed[0].error),
          { retry: true, partial }
        );
        return;
      }
      if (!pending.length && !state.entries.length) {
        const u = unreadable[0];
        state.notes = [];
        showProblem(t('imp_fail_title'), errorText(u ? u.code : 'empty'));
        return;
      }
      finish();
    } finally {
      running = false;
      // Chegou arquivo novo enquanto terminava, ou o anterior foi cancelado
      if (state.queue.length) setTimeout(work, 0);
    }
  }

  function finish() {
    state.docs.filter(d => !d.built).forEach(doc => {
      const parts = doc.units.filter(u => u.result).map(u => u.result);
      const { doc: info, entries } = buildEntries(parts);
      entries.forEach(e => {
        e.uid = `e${Math.random().toString(36).slice(2, 10)}`;
        // Sem data no documento (ex.: contracheque): uma data só vale para todos
        e.needsDate = !parseIso(e.date);
        e.ref = info.type === 'payslip' ? info.ref : null;
        if (e.needsDate && state.bulkDate) placeAt(e, state.bulkDate, state.bulkFifth);
        checkDuplicate(e);
        e.selected = !e.duplicate;
        // Falta só a data e há a caixa de data única: não abre o formulário
        const problem = entryProblem(e);
        e.editing = !!problem && !(problem === 'date' && e.needsDate);
        state.entries.push(e);
      });
      const dropped = parts.reduce((s, p) => s + (p.dropped || 0), 0);
      if (dropped) state.notes.push(t(dropped === 1 ? 'imp_note_dropped_one' : 'imp_note_dropped_many', { n: dropped }));
      if (parts.some(p => p.truncated)) state.notes.push(t('imp_note_truncated'));
      doc.built = true;
      doc.units = []; // libera a memória das páginas
    });
    if (!state.entries.length) {
      const note = state.notes.join(' ');
      reset();
      showProblem(t('imp_none_title'), `${t('imp_none_text')} ${note}`.trim());
      return;
    }
    renderReview();
    setView('review');
    surface();
  }

  function reset() {
    state.run++;
    state.queue = []; state.docs = []; state.entries = []; state.notes = []; state.bulkDate = ''; state.bulkFifth = false;
    if (state.askPassword) { state.askPassword.rej(); state.askPassword = null; }
  }

  function addFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    state.queue.push(...list);
    if (state.view !== 'password') setView('working');
    openImport();
    if (!running) work();
  }

  // ---------- conferência ----------
  const nextOccurrence = (e) => {
    if (e.rec === 'none') return 1;
    return e.total ? Math.min(e.total, e.paid + 1) : e.paid + 1;
  };

  // Já existe na agenda um lançamento igual no mesmo dia?
  function checkDuplicate(e) {
    e.duplicate = false;
    if (entryProblem(e)) return;
    const n = nextOccurrence(e);
    const date = occurrence(e, n);
    const value = (e.amounts && e.amounts[n]) || e.amount;
    e.duplicate = getTransactionsForDate(normalizeDate(date))
      .some(x => x.type === e.type && !x.isIgnored && Math.abs(roundAmount(x.amount) - value) < 0.005);
  }

  const fmtDate = (s) => { const p = parseIso(s); return p ? `${pad(p.d)}/${pad(p.m + 1)}/${p.y}` : '—'; };
  const recName = (r) => t(`imp_rec_${r}`);

  function planText(e) {
    const bits = [];
    if (e.rec === 'none') {
      bits.push(fmtDate(e.date) + (e.fifthBiz && e.date ? ` (${t('imp_fifth_short')})` : ''));
      if (e.type === 'expense') bits.push(t(e.paid ? 'imp_paid' : 'imp_unpaid'));
    } else if (e.total) {
      const left = e.total - e.paid;
      bits.push(recName(e.rec), t('imp_n_installments', { n: e.total }));
      if (e.fifthBiz) bits.push(t('imp_fifth_short'));
      if (e.paid) bits.push(t('imp_n_paid', { n: e.paid }));
      bits.push(left ? t('imp_n_left', { n: left }) : t('imp_all_paid'));
      if (left && parseIso(e.date)) bits.push(t('imp_next', { n: e.paid + 1, total: e.total, date: fmtDate(occurrence(e, e.paid + 1)) }));
    } else {
      bits.push(recName(e.rec), t('imp_since', { date: fmtDate(e.date) }));
      if (e.fifthBiz) bits.push(t('imp_fifth_short'));
      if (e.total === 0) bits.push(t('imp_no_end'));
      if (e.paid && e.type === 'expense') bits.push(t('imp_n_paid', { n: e.paid }));
    }
    return bits.join(' · ');
  }

  function warnings(e) {
    const w = [];
    const p = entryProblem(e);
    if (p) w.push(t(`imp_need_${p}`));
    if (e.duplicate) w.push(t('imp_duplicate'));
    if (e.uncertain) w.push(t('imp_uncertain'));
    if (Object.keys(e.amounts || {}).length) w.push(t('imp_varies'));
    return w.map(x => `<p class="imp-warn"><span class="material-symbols-outlined">info</span>${esc(x)}</p>`).join('');
  }

  function headHtml(e) {
    return `
      <div class="imp-line"><strong>${esc(e.desc || t('imp_no_desc'))}</strong>
        <b class="${e.type}">${e.type === 'income' ? '+' : '−'} ${esc(formatVal(e.amount || 0))}</b></div>
      <small>${esc(planText(e))}</small>`;
  }

  function cardHtml(e) {
    const opt = (v, cur, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
    const id = (f) => `${e.uid}-${f}`;
    const series = e.rec !== 'none';
    return `
      <div class="imp-top">
        <input type="checkbox" data-f="selected" aria-label="${esc(t('imp_select'))}"${e.selected ? ' checked' : ''} />
        <button type="button" class="imp-head" data-act="edit" aria-expanded="${e.editing}">
          <span class="imp-head-text">${headHtml(e)}</span>
          <span class="material-symbols-outlined">${e.editing ? 'expand_less' : 'edit'}</span>
        </button>
      </div>
      <div class="imp-warns">${warnings(e)}</div>
      ${e.editing ? `<div class="imp-form">
        <label class="wide" for="${id('desc')}">${esc(t('quick_desc_label'))}
          <input type="text" id="${id('desc')}" data-f="desc" class="field-input" maxlength="80" autocomplete="off" value="${esc(e.desc)}" /></label>
        <label for="${id('type')}">${esc(t('imp_type'))}
          <select id="${id('type')}" data-f="type" class="field-input">${opt('expense', e.type, t('imp_expense'))}${opt('income', e.type, t('imp_income'))}</select></label>
        <label for="${id('amount')}">${esc(t(e.total ? 'imp_amount_each' : 'quick_amount_label'))}
          <input type="text" id="${id('amount')}" data-f="amount" class="field-input" inputmode="decimal" autocomplete="off" value="${e.amount ? e.amount.toFixed(2).replace('.', ',') : ''}" /></label>
        <label for="${id('rec')}">${esc(t('imp_repeats'))}
          <select id="${id('rec')}" data-f="rec" class="field-input">${['none', 'daily', 'weekly', 'monthly', 'yearly'].map(r => opt(r, e.rec, recName(r))).join('')}</select></label>
        <label for="${id('date')}">${esc(series && e.anchorK > 1 ? t('imp_date_of_k', { k: e.anchorK }) : t(series ? 'imp_first_date' : 'imp_date'))}
          <input type="date" id="${id('date')}" data-f="date" class="field-input" value="${esc(shownDate(e))}" /></label>
        ${canFifthBiz(e) ? `<label class="wide imp-check" for="${id('fifth')}">
          <input type="checkbox" id="${id('fifth')}" data-f="fifth"${e.fifthBiz ? ' checked' : ''} />
          <span>${esc(t('imp_fifth'))}</span></label>` : ''}
        ${series ? `<label for="${id('total')}">${esc(t('imp_total'))}
          <input type="number" id="${id('total')}" data-f="total" class="field-input" inputmode="numeric" min="0" max="${MAX_INSTALLMENTS}" placeholder="${esc(t('imp_total_ph'))}" value="${e.total || ''}" /></label>` : ''}
        ${series && e.type === 'expense' ? `<label for="${id('paid')}">${esc(t('imp_paid_count'))}
          <input type="number" id="${id('paid')}" data-f="paid" class="field-input" inputmode="numeric" min="0" max="${MAX_INSTALLMENTS}" value="${e.paid}" /></label>` : ''}
        ${!series && e.type === 'expense' ? `<label for="${id('done')}">${esc(t('imp_already_paid'))}
          <select id="${id('done')}" data-f="paid" class="field-input">${opt('0', String(e.paid ? 1 : 0), t('imp_no'))}${opt('1', String(e.paid ? 1 : 0), t('imp_yes'))}</select></label>` : ''}
        ${e.evidence.filter(Boolean).length ? `<div class="wide imp-evidence"><span>${esc(t('imp_evidence'))}</span>${e.evidence.filter(Boolean).map(x => `<q>${esc(x)}</q>`).join('')}</div>` : ''}
      </div>` : ''}`;
  }

  // Em parcelado sem data no documento, o campo mostra a data da parcela do documento
  const shownDate = (e) => (e.rec !== 'none' && e.anchorK > 1 && parseIso(e.date) ? occurrence(e, e.anchorK) : e.date);

  function renderBulk() {
    const box = $id('import-bulk');
    const waiting = state.entries.filter(e => e.needsDate);
    box.classList.toggle('hidden', !waiting.length);
    if (!waiting.length) { box.innerHTML = ''; return; }
    const ref = waiting.map(e => e.ref).find(Boolean);
    const month = ref ? `${ref.slice(5, 7)}/${ref.slice(0, 4)}` : '';
    const plans = waiting.some(e => e.anchorK > 1);
    const shown = state.bulkDate && state.bulkFifth ? fifthBizOf(parseIso(state.bulkDate).y, parseIso(state.bulkDate).m) : state.bulkDate;
    box.innerHTML = `
      <label for="import-bulk-date">${esc(t(waiting.length === 1 ? 'imp_bulk_one' : 'imp_bulk_many', { n: waiting.length }))}</label>
      <input type="date" id="import-bulk-date" class="field-input" value="${esc(shown || '')}" />
      <label class="imp-check" for="import-bulk-fifth">
        <input type="checkbox" id="import-bulk-fifth"${state.bulkFifth ? ' checked' : ''} />
        <span>${esc(t('imp_fifth'))}</span></label>
      <small>${esc([state.bulkFifth && t(state.bulkDate ? 'imp_fifth_on' : 'imp_fifth_pick', { date: fmtDate(shown) }), month && t('imp_bulk_ref', { month }), plans && t('imp_bulk_plans')].filter(Boolean).join(' '))}</small>`;
  }

  // 5º dia útil sem data escolhida: o mês seguinte ao do contracheque (o salário
  // de um mês é pago no 5º dia útil do mês seguinte); sem mês de referência, o mês atual
  function defaultFifthMonth() {
    const ref = state.entries.filter(e => e.needsDate).map(e => e.ref).find(Boolean);
    if (ref) return addPeriods(`${ref}-01`, 1, 'monthly', 1);
    const now = new Date();
    return iso(now.getFullYear(), now.getMonth(), 1);
  }

  function applyBulkDate(v, fifth) {
    if (fifth && !parseIso(v)) v = defaultFifthMonth();
    state.bulkDate = parseIso(v) ? v : '';
    state.bulkFifth = !!fifth;
    renderBulk();
    state.entries.filter(e => e.needsDate).forEach(e => {
      placeAt(e, state.bulkDate, state.bulkFifth);
      checkDuplicate(e);
      if (!entryProblem(e)) e.editing = false;
      paintCard(e);
    });
    renderSummary();
  }

  function paintCard(e) {
    const card = $id(`imp-${e.uid}`);
    if (!card) return;
    card.className = `imp-card${e.selected ? '' : ' off'}${entryProblem(e) ? ' bad' : ''}`;
    card.innerHTML = cardHtml(e);
  }

  function renderSummary() {
    const sel = state.entries.filter(e => e.selected);
    const sum = (type) => sel.filter(e => e.type === type).reduce((s, e) => s + (e.amount || 0), 0);
    $id('import-found').textContent = t(state.entries.length === 1 ? 'imp_found_one' : 'imp_found_many', { n: state.entries.length });
    $id('import-sum-expense').textContent = formatVal(sum('expense'));
    $id('import-sum-income').textContent = formatVal(sum('income'));
    $id('import-all').checked = sel.length === state.entries.length;
    $id('btn-import-save').disabled = !sel.length;
    $id('btn-import-save-text').textContent = sel.length ? t('imp_launch_n', { n: sel.length }) : t('imp_launch_none');
  }

  function renderReview() {
    $id('import-notes').innerHTML = [...new Set(state.notes)].map(n => `<p class="imp-warn"><span class="material-symbols-outlined">info</span>${esc(n)}</p>`).join('');
    $id('import-list').innerHTML = state.entries.map(e => `<div id="imp-${e.uid}" data-uid="${e.uid}"></div>`).join('');
    renderBulk();
    state.entries.forEach(paintCard);
    renderSummary();
  }

  const entryOf = (el) => {
    const card = el.closest('[data-uid]');
    return card && state.entries.find(e => e.uid === card.dataset.uid);
  };

  function onFieldChange(ev) {
    const f = ev.target.dataset.f;
    const e = f && entryOf(ev.target);
    if (!e) return;
    const v = ev.target.value;
    const int = (x) => Math.max(0, Math.min(MAX_INSTALLMENTS, parseInt(x, 10) || 0));
    if (f === 'selected') e.selected = ev.target.checked;
    else if (f === 'desc') e.desc = v;
    else if (f === 'type') e.type = v;
    else if (f === 'amount') { e.amount = parseMoney(v); e.amounts = {}; }
    else if (f === 'paid') e.paid = int(v);
    else if (f === 'total') e.total = int(v); // vazio = sem fim
    else if (f === 'fifth') {
      const shown = shownDate(e) || (ev.target.checked ? state.bulkDate || defaultFifthMonth() : '');
      placeAt(e, shown, ev.target.checked);
      if (e.needsDate && shown) { e.needsDate = false; renderBulk(); }
    } else if (f === 'date') {
      placeAt(e, v, e.fifthBiz);
      if (e.needsDate) { e.needsDate = false; renderBulk(); } // agora tem data própria
    } else if (f === 'rec') {
      const shown = shownDate(e);
      if (v === 'none' || e.rec === 'none') { e.total = 0; e.paid = Math.min(e.paid, 1); e.amounts = {}; }
      e.rec = v;
      placeAt(e, shown, e.fifthBiz);
    }
    if (e.total) e.paid = Math.min(e.paid, e.total);
    if (f !== 'selected') { e.uncertain = false; checkDuplicate(e); }

    if (f === 'type' || f === 'rec' || f === 'fifth') paintCard(e);
    else {
      // Atualiza os textos sem recriar os campos (não fecha o teclado nem perde o toque)
      const card = $id(`imp-${e.uid}`);
      card.className = `imp-card${e.selected ? '' : ' off'}${entryProblem(e) ? ' bad' : ''}`;
      card.querySelector('.imp-head-text').innerHTML = headHtml(e);
      card.querySelector('.imp-warns').innerHTML = warnings(e);
      const paid = card.querySelector('input[data-f="paid"]');
      if (paid && paid !== document.activeElement) paid.value = e.paid;
    }
    renderSummary();
  }

  let saving = false;
  async function save() {
    if (saving) return;
    const chosen = state.entries.filter(e => e.selected);
    if (!chosen.length) return;
    const bad = chosen.find(entryProblem);
    if (bad) {
      bad.editing = true;
      paintCard(bad);
      $id(`imp-${bad.uid}`).scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast(t(`imp_need_${entryProblem(bad)}`), 4000);
      return;
    }
    if (navigator.onLine === false) { showToast(t('imp_err_offline'), 4000); return; }
    saving = true;
    play('click');
    $id('btn-import-save').disabled = true;
    showLoading('loading_saving');
    const createdAt = new Date().toISOString();
    const stamp = Date.now();
    const records = chosen.map((e, n) => toRecord(e, `file-${stamp}-${n}`, createdAt));
    const updates = {};
    records.forEach(r => { updates[r.id] = r; });
    try {
      // Uma gravação só: ou entra tudo, ou não entra nada. Sem resposta em 20s a
      // internet caiu; o Firebase guarda e envia sozinho quando ela voltar.
      const confirmed = await Promise.race([
        userRef('transactions').update(updates).then(() => true),
        wait(20000).then(() => false)
      ]);
      records.forEach(r => { if (!S.transactions.some(x => x.id === r.id)) S.transactions.push(r); });
      S.lastRenderedYear = null;
      refreshCalendar();
      reset();
      setView('pick');
      closeModal('modal-import');
      showToast(confirmed ? t(records.length === 1 ? 'imp_saved_one' : 'imp_saved_many', { n: records.length }) : t('imp_saved_later'), 4000);
    } catch (err) {
      console.error('[Enviar Arquivo] erro ao gravar:', err);
      showToast(t('imp_err_save'), 5000);
    } finally {
      hideLoading();
      saving = false;
      renderSummary();
    }
  }

  // ---------- arquivos compartilhados pelo celular (Flutter) ----------
  const native = () => window.AgendaFiles && typeof window.AgendaFiles.postMessage === 'function';
  const post = (msg) => { if (native()) window.AgendaFiles.postMessage(JSON.stringify(msg)); };
  let announced = false;
  let incoming = null;

  // app.js avisa quando as finanças do usuário chegam: só então o app pode entregar arquivos
  function ready() {
    if (announced || !native()) return;
    announced = true;
    setTimeout(() => { if (announced) post({ type: 'ready' }); }, 600);
  }

  // Saiu da conta: nada do usuário anterior fica na memória
  function stop() {
    announced = false;
    incoming = null;
    post({ type: 'pause' });
    reset();
    setView('pick');
  }

  function nativeBegin(info) {
    incoming = { info, parts: [] };
    if (state.view === 'pick' || state.view === 'problem') {
      setView('working');
      progress(t('imp_receiving'), info.name, 0.04);
    }
    openImport();
  }
  function nativeChunk(b64) {
    if (!incoming) return;
    const bin = atob(b64);
    const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    incoming.parts.push(a);
  }
  function nativeEnd() {
    if (!incoming) return;
    const { info, parts } = incoming;
    incoming = null;
    post({ type: 'received', id: info.id });
    addFiles([new File(parts, info.name, { type: info.mime || '' })]);
  }
  function nativeError(code) {
    incoming = null;
    if (state.view === 'review' || running) { showToast(errorText(code), 5000); return; }
    openImport();
    showProblem(t('imp_fail_title'), errorText(code));
  }

  // ---------- ligações ----------
  function open() {
    if (state.view === 'problem' && !state.docs.length) setView('pick');
    openImport();
  }

  function init() {
    if (!$id('modal-import')) return;
    const pickFrom = (id) => { play('click'); $id(id).click(); };
    $id('btn-import-file').onclick = () => pickFrom('import-input');
    $id('btn-import-camera').onclick = () => pickFrom('import-camera');
    ['import-input', 'import-camera'].forEach(id => {
      $id(id).addEventListener('change', (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        addFiles(files);
      });
    });
    $id('btn-close-import').onclick = () => { play('click'); state.closedByUser = true; closeModal('modal-import'); };
    $id('btn-import-cancel').onclick = () => { play('click'); reset(); setView('pick'); closeModal('modal-import'); };
    $id('btn-import-other').onclick = () => { play('click'); reset(); setView('pick'); };
    $id('btn-import-retry').onclick = () => { play('click'); setView('working'); work(); };
    $id('btn-import-partial').onclick = () => {
      play('click');
      const missing = state.docs.flatMap(d => d.units).filter(u => !u.result).length;
      state.notes.push(t(missing === 1 ? 'imp_note_missing_one' : 'imp_note_missing_many', { n: missing }));
      finish();
    };
    $id('import-password-form').onsubmit = (e) => {
      e.preventDefault();
      const v = $id('import-password-input').value;
      const ask = state.askPassword;
      if (!v || !ask) return;
      state.askPassword = null;
      $id('import-password-input').blur();
      ask.res(v);
    };
    $id('btn-import-password-cancel').onclick = () => {
      play('click');
      const ask = state.askPassword;
      state.askPassword = null;
      if (ask) ask.rej();
    };
    $id('import-list').addEventListener('change', onFieldChange);
    $id('import-bulk').addEventListener('change', (ev) => {
      if (ev.target.id === 'import-bulk-date') applyBulkDate(ev.target.value, state.bulkFifth);
      else if (ev.target.id === 'import-bulk-fifth') { play('click'); applyBulkDate(state.bulkDate, ev.target.checked); }
    });
    $id('import-list').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act="edit"]');
      const e = b && entryOf(b);
      if (!e) return;
      play('click');
      e.editing = !e.editing;
      paintCard(e);
    });
    $id('import-all').addEventListener('change', (ev) => {
      state.entries.forEach(e => { e.selected = ev.target.checked; paintCard(e); });
      renderSummary();
    });
    $id('btn-import-save').onclick = save;
    $id('btn-import-discard').onclick = () => {
      play('click');
      reset();
      setView('pick');
      closeModal('modal-import');
      showToast(t('imp_discarded'), 3000);
    };
    document.addEventListener('langchange', () => { if (state.view === 'review') renderReview(); });
    setView('pick');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.FileImport = { open, ready, stop, nativeBegin, nativeChunk, nativeEnd, nativeError, _core: core };
})();
