/* ============================================================
   Painel admin — Uso e acessos (gráficos)
   Fontes, dentro de users/{uid}/stats:
   - accessLog/{AAAA-MM-DD}/{id}: { at, p: app|mobile|desktop, m: login, s: segundos }
     (gravado por recordUserAccess em app.js)
   - dailyActions/{AAAA-MM-DD}/{tela}: já existia; dá histórico de dias ativos
   ============================================================ */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (n) => Number(n || 0).toLocaleString('pt-BR');
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const short = (k) => `${k.slice(8)}/${k.slice(5, 7)}`;
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;

  const PLATFORM = { app: 'Aplicativo Android', mobile: 'Navegador no celular', desktop: 'Computador' };
  const METHOD = { 'google.com': 'Google', password: 'E-mail e senha' };
  const SCREENS = {
    'modal-day': 'Detalhes do dia', view_day_details: 'Detalhes do dia', 'modal-event': 'Evento', 'modal-finances': 'Finanças', view_finances: 'Finanças',
    'modal-transaction': 'Formulário de finança', 'modal-quick-trans': 'Lançamento rápido', 'modal-cart': 'Lista de compras', 'modal-cart-item': 'Produto da lista',
    'modal-cart-finish': 'Fechar compra', 'modal-cart-check': 'Conferir nota fiscal', 'modal-scanner': 'Leitor de etiquetas', 'modal-profile': 'Perfil',
    'modal-withdraw': 'Saque Pix', 'modal-daily': 'Resumo do dia', 'modal-import': 'Enviar arquivo', 'modal-search': 'Busca', 'modal-scale': 'Escala', save_scale: 'Salvou a escala',
    'modal-bible': 'Bíblia', 'modal-lang': 'Idioma', open_ai_agent: 'Agente de IA', 'modal-logout': 'Sair da conta', 'modal-confirm': 'Confirmação',
    'modal-recurrence-choice': 'Alterar repetição', 'modal-settings': 'Configurações', 'modal-install-app': 'Instalar aplicativo', 'modal-onboarding-sound': 'Boas-vindas (som)'
  };
  const screenName = (a) => {
    const k = a.replace(/^open_modal_/, '');
    return SCREENS[k] || k.replace(/^modal-/, '').replace(/[-_]/g, ' ');
  };
  // Abrir Finanças ou o dia grava duas ações (tela e janela): conta uma vez só
  const REPEATED = new Set(['open_modal_modal-day', 'open_modal_modal-finances']);

  const M = { users: {}, days: 30, shown: 0, log: [] };
  const LOG_PAGE = 20;

  function duration(sec) {
    if (!sec) return '—';
    if (sec < 60) return 'menos de 1 min';
    const m = Math.round(sec / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
  }

  // ---------- cálculos ----------
  function compute(users, days, now = new Date()) {
    const todayKey = dayKey(now);
    const start = addDays(now, 1 - days);
    const startKey = dayKey(start);
    const inRange = (k) => k >= startKey && k <= todayKey;

    // 90 dias: uma coluna por semana, senão as colunas ficam finas demais
    const size = days > 31 ? 7 : 1;
    const buckets = [];
    for (let i = days; i > 0; i -= size) {
      const from = addDays(now, 1 - i);
      const to = addDays(from, Math.min(size, i) - 1);
      buckets.push({ from: dayKey(from), to: dayKey(to), access: 0, active: new Set(), created: 0 });
    }
    const bucketOf = (k) => buckets.find(b => k >= b.from && k <= b.to);

    const r = {
      buckets, weekly: size > 1, startKey, total: 0, created: 0, accessToday: 0, access: 0,
      active: new Set(), activeToday: new Set(), hours: Array(24).fill(0), platforms: {}, screens: {}, top: [], log: [], firstLog: null, avg: 0
    };
    let seconds = 0, timed = 0;

    Object.entries(users || {}).forEach(([uid, u]) => {
      if (!u || typeof u !== 'object') return;
      r.total++;
      const mark = (k) => {
        if (k === todayKey) r.activeToday.add(uid);
        if (!inRange(k)) return;
        r.active.add(uid);
        bucketOf(k).active.add(uid);
      };
      const born = u.createdAt ? new Date(u.createdAt) : null;
      if (born && !isNaN(born)) {
        const k = dayKey(born);
        if (inRange(k)) { r.created++; bucketOf(k).created++; }
      }
      const stats = u.stats || {};
      Object.entries(stats.dailyActions || {}).forEach(([k, actions]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
        mark(k);
        if (!inRange(k)) return;
        Object.entries(actions || {}).forEach(([a, n]) => {
          if (REPEATED.has(a)) return;
          const name = screenName(a);
          r.screens[name] = (r.screens[name] || 0) + (Number(n) || 0);
        });
      });
      let mine = 0;
      Object.values(stats.accessLog || {}).forEach(day => Object.values(day || {}).forEach(e => {
        const at = Number(e && e.at);
        if (!(at > 0)) return;
        const d = new Date(at), k = dayKey(d);
        if (!r.firstLog || at < r.firstLog) r.firstLog = at;
        r.log.push({ uid, at, p: e.p, m: e.m, s: Number(e.s) || 0 });
        mark(k);
        if (k === todayKey) r.accessToday++;
        if (!inRange(k)) return;
        mine++;
        r.access++;
        bucketOf(k).access++;
        r.hours[d.getHours()]++;
        const p = PLATFORM[e.p] || 'Não identificado';
        r.platforms[p] = (r.platforms[p] || 0) + 1;
        if (e.s > 0) { seconds += Number(e.s); timed++; }
      }));
      if (mine) r.top.push({ uid, name: u.displayName || u.email || 'Sem nome', n: mine });
    });
    r.avg = timed ? seconds / timed : 0;
    r.top.sort((a, b) => b.n - a.n);
    r.log.sort((a, b) => b.at - a.at);
    return r;
  }

  // ---------- gráficos ----------
  function niceMax(v) {
    if (v <= 4) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    const step = [1, 2, 4, 5, 10].find(s => s * p >= v);
    return step * p;
  }

  function table(head, rows) {
    return `<details class="mx-table"><summary>Ver em tabela</summary><div><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  }

  // data: [{ label (eixo), full (dica), value }]
  function columns(id, data, unit, head, emptyText) {
    const el = $(id);
    const total = data.reduce((s, d) => s + d.value, 0);
    if (!total) { el.innerHTML = `<p class="mx-empty">${esc(emptyText)}</p>`; return; }
    const W = Math.max(280, Math.round(el.clientWidth || 520)), H = 200, L = 34, R = 4, T = 14, B = 24;
    const max = niceMax(Math.max(...data.map(d => d.value)));
    const band = (W - L - R) / data.length;
    const bw = Math.max(2, Math.min(24, band - 2));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const every = Math.ceil(data.length / Math.max(2, Math.floor((W - L) / 52)));
    const peak = data.reduce((m, d, i) => d.value > data[m].value ? i : m, 0);
    const grid = [0, .25, .5, .75, 1].map(f => f * max).filter(Number.isInteger)
      .map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="${v ? 'mx-grid' : 'mx-base'}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${nf(v)}</text>`).join('');
    const bars = data.map((d, i) => {
      const x = L + band * i + (band - bw) / 2, top = y(d.value), h = y(0) - top, r = Math.min(4, bw / 2, h);
      const bar = d.value ? `<path class="mx-bar" d="M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>` : '';
      const label = i === peak ? `<text class="mx-peak" x="${Math.min(W - 10, Math.max(L + 8, x + bw / 2))}" y="${top - 4}" text-anchor="middle">${nf(d.value)}</text>` : '';
      const tick = i % every === 0 ? `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>` : '';
      return `<g data-tip="${esc(d.full)}|${esc(plural(d.value, unit[0], unit[1]))}">${bar}${label}${tick}<rect x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}" fill="transparent"/></g>`;
    }).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(`${head[1]}: total de ${nf(total)}. Maior valor: ${nf(data[peak].value)}, ${data[peak].full}.`)}">${grid}${bars}</svg>`
      + table(head, data.map(d => [d.full, nf(d.value)]));
  }

  // rows: [{ label, value, uid? }]
  function bars(id, rows, unit, emptyText) {
    const el = $(id);
    if (!rows.length) { el.innerHTML = `<p class="mx-empty">${esc(emptyText)}</p>`; return; }
    const max = Math.max(...rows.map(r => r.value));
    const total = rows.reduce((s, r) => s + r.value, 0);
    el.innerHTML = rows.map(r => {
      const tag = r.uid ? 'button type="button"' : 'div';
      return `<${tag} class="mx-row"${r.uid ? ` data-uid="${esc(r.uid)}"` : ''} data-tip="${esc(r.label)}|${esc(plural(r.value, unit[0], unit[1]))} (${Math.round(100 * r.value / total)}%)">
        <span class="mx-row-label">${esc(r.label)}</span><span class="mx-track"><i style="width:${Math.max(1, 100 * r.value / max)}%"></i></span><b>${nf(r.value)}</b></${r.uid ? 'button' : 'div'}>`;
    }).join('');
  }

  // ---------- tela ----------
  function kpi(label, value, note) {
    return `<div class="mx-kpi"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`;
  }

  function renderLog(more) {
    if (!more) M.shown = 0;
    M.shown = Math.min(M.log.length, M.shown + LOG_PAGE);
    $('mx-log').innerHTML = M.log.length ? `<table><thead><tr><th>Usuário</th><th>Quando</th><th>Onde</th><th>Entrou com</th><th>Tempo</th></tr></thead><tbody>${M.log.slice(0, M.shown).map(e => {
      const u = M.users[e.uid] || {};
      return `<tr><td><button type="button" data-uid="${esc(e.uid)}">${esc(u.displayName || u.email || 'Sem nome')}</button></td>
        <td>${esc(new Date(e.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }))}</td>
        <td>${esc(PLATFORM[e.p] || '—')}</td><td>${esc(METHOD[e.m] || '—')}</td><td>${esc(duration(e.s))}</td></tr>`;
    }).join('')}</tbody></table>` : '<p class="mx-empty">Nenhum acesso registrado ainda.</p>';
    $('mx-log-more').classList.toggle('hidden', M.shown >= M.log.length);
    $('mx-log-count').textContent = M.log.length ? `Mostrando ${nf(M.shown)} de ${nf(M.log.length)}` : '';
  }

  function render(users) {
    if (users) M.users = users;
    if (!$('mx-section')) return;
    const r = compute(M.users, M.days);
    M.log = r.log;
    const period = `últimos ${M.days} dias`;
    document.querySelectorAll('#mx-period [data-days]').forEach(b => {
      const on = +b.dataset.days === M.days;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on);
    });

    $('mx-kpis').innerHTML =
      kpi('Acessos hoje', nf(r.accessToday), `${nf(r.access)} nos ${period}`) +
      kpi('Usuários ativos hoje', nf(r.activeToday.size), `de ${nf(r.total)} cadastrados`) +
      kpi('Usuários ativos', nf(r.active.size), `${r.total ? Math.round(100 * r.active.size / r.total) : 0}% dos cadastrados, ${period}`) +
      kpi('Novos usuários', nf(r.created), period) +
      kpi('Tempo médio por acesso', duration(r.avg), period);

    $('mx-since').textContent = r.firstLog
      ? `O registro de cada acesso começou em ${new Date(r.firstLog).toLocaleDateString('pt-BR')}. Antes disso só há dados de usuários ativos, telas e cadastros.`
      : 'O registro de cada acesso começa quando esta versão da Agenda for publicada. Usuários ativos, telas e cadastros já usam o histórico existente.';

    const by = r.weekly ? 'por semana' : 'por dia';
    ['access', 'active', 'created'].forEach(k => { $(`mx-by-${k}`).textContent = by; });
    const series = (get) => r.buckets.map(b => ({
      label: short(b.from), value: get(b),
      full: r.weekly && b.from !== b.to ? `${short(b.from)} a ${short(b.to)}` : fromKey(b.from).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })
    }));
    const when = r.weekly ? 'Semana' : 'Dia';
    const noLog = 'Ainda não há acessos registrados neste período.';
    columns('mx-access', series(b => b.access), ['acesso', 'acessos'], [when, 'Acessos'], noLog);
    columns('mx-active', series(b => b.active.size), ['usuário', 'usuários'], [when, 'Usuários ativos'], 'Nenhum usuário ativo neste período.');
    columns('mx-created', series(b => b.created), ['cadastro', 'cadastros'], [when, 'Novos usuários'], 'Nenhum cadastro neste período.');
    columns('mx-hours', r.hours.map((value, h) => ({ label: `${h}h`, full: `Das ${h}h às ${h}h59`, value })), ['acesso', 'acessos'], ['Horário', 'Acessos'], noLog);
    const sorted = (o) => Object.entries(o).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
    bars('mx-platforms', sorted(r.platforms), ['acesso', 'acessos'], noLog);
    bars('mx-screens', sorted(r.screens).slice(0, 10), ['vez', 'vezes'], 'Nenhuma tela aberta neste período.');
    bars('mx-top', r.top.slice(0, 10).map(x => ({ label: x.name, value: x.n, uid: x.uid })), ['acesso', 'acessos'], noLog);
    renderLog();
  }

  // ---------- dica ao passar o mouse ou tocar ----------
  function bindTips(section) {
    const tip = $('mx-tip');
    const move = (e) => {
      const g = e.target.closest('[data-tip]');
      if (!g) { tip.classList.add('hidden'); return; }
      const [a, b] = g.dataset.tip.split('|');
      tip.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = b;
      tip.append(strong, a);
      tip.classList.remove('hidden');
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - w / 2))}px`;
      tip.style.top = `${e.clientY - h - 14 < 8 ? e.clientY + 18 : e.clientY - h - 14}px`;
    };
    section.addEventListener('pointermove', move);
    section.addEventListener('pointerdown', move);
    section.addEventListener('pointerleave', () => tip.classList.add('hidden'));
    window.addEventListener('scroll', () => tip.classList.add('hidden'), { passive: true, capture: true });
  }

  function init() {
    const section = $('mx-section');
    if (!section) return;
    $('mx-period').addEventListener('click', (e) => {
      const b = e.target.closest('[data-days]');
      if (b) { M.days = +b.dataset.days; render(); }
    });
    section.addEventListener('click', (e) => {
      const b = e.target.closest('[data-uid]');
      if (b && typeof openUserModal === 'function') openUserModal(b.dataset.uid);
    });
    $('mx-log-more').onclick = () => renderLog(true);
    $('mx-refresh').onclick = () => loadDashboard();
    bindTips(section);
    let timer;
    let width = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === width) return; // no celular a barra do navegador muda só a altura
      width = window.innerWidth;
      clearTimeout(timer);
      timer = setTimeout(() => render(), 200);
    });
  }

  init();
  window.AdminMetrics = { render, compute };
})();
