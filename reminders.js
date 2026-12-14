/* ============================================================
   Agenda ViewGo — Resumo do dia (UMA notificação por dia)
   ------------------------------------------------------------
   Só funciona dentro do aplicativo Android, que abre o canal
   "AgendaReminder" (agenda_flutter/lib/daily_reminder.dart).
   Aqui se calcula o resumo dos próximos dias; o celular agenda e
   mostra, mesmo com o aplicativo fechado e sem internet.
   No navegador (ou em versão antiga do app) o botão nem aparece.
   ============================================================ */
(function () {
  'use strict';

  const DAYS_AHEAD = 30;
  const MAX_LINES = 8;
  const PREFS_KEY = 'agenda_daily_prefs';
  const ASKED_KEY = 'agenda_daily_asked';
  const TODAY_KEY = 'agenda_daily_today'; // { date, at }: horário já combinado para hoje

  const $id = (id) => document.getElementById(id);
  const t = (k, vars) => {
    let s = i18n.t(k);
    if (vars) Object.keys(vars).forEach(v => { s = s.split(`{${v}}`).join(vars[v]); });
    return s;
  };
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)) || null; } catch (e) { return null; } };
  const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* sem espaço */ } };

  const available = () => !!(window.AgendaReminder && typeof window.AgendaReminder.postMessage === 'function');
  const post = (msg) => { if (available()) window.AgendaReminder.postMessage(JSON.stringify(msg)); };

  function prefs() {
    const p = { enabled: true, time: '07:00', showValues: false, ...(read(PREFS_KEY) || {}) };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time)) p.time = '07:00';
    return p;
  }

  const loaded = { events: false, transactions: false };
  let timer = null;
  let lastSent = '';

  // ---------- resumo de um dia ----------
  const plural = (n, key) => t(n === 1 ? `${key}_one` : `${key}_many`, { n });

  function summaryFor(date, showValues) {
    const events = getEventsForDate(date)
      .filter(e => !e.isIgnored && !e.completed)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const money = getTransactionsForDate(date)
      .filter(x => !x.isIgnored && !x.checked && !isPostponedTransaction(x));
    const bills = money.filter(x => x.type === 'expense');
    const income = money.filter(x => x.type === 'income');
    if (!events.length && !bills.length && !income.length) return null;

    const parts = [];
    if (events.length) parts.push(plural(events.length, 'daily_n_events'));
    if (bills.length) parts.push(plural(bills.length, 'daily_n_bills'));
    if (income.length) parts.push(plural(income.length, 'daily_n_income'));

    const value = (x) => showValues ? ` ${formatVal(x.amount)}` : '';
    const name = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const lines = [
      ...events.map(e => `${e.time ? e.time + ' ' : '• '}${name(e.title)}`),
      ...bills.map(x => `${t('daily_to_pay')}: ${name(x.desc)}${value(x)}`),
      ...income.map(x => `${t('daily_to_receive')}: ${name(x.desc)}${value(x)}`)
    ];
    const extra = lines.length - MAX_LINES;
    const body = lines.slice(0, MAX_LINES);
    if (extra > 0) body.push(t('daily_more', { n: extra }));
    return { date: toDateStr(date), title: `${t('daily_title')}: ${parts.join(', ')}`, body: body.join('\n') };
  }

  // ---------- envio para o celular ----------
  function sync() {
    if (!available() || typeof S === 'undefined' || !S.currentUser) return;
    if (!loaded.events || !loaded.transactions) return;
    const p = prefs();
    if (!p.enabled) { cancel(); return; }

    const now = new Date();
    const today = toDateStr(now);
    const [hour, minute] = p.time.split(':').map(Number);

    // Hoje já teve o resumo (ou está saindo agora): mudar o horário não gera um segundo
    const rec = read(TODAY_KEY);
    const doneToday = !!(rec && rec.date === today && rec.at <= now.getTime());

    const days = [];
    for (let i = doneToday ? 1 : 0; i < DAYS_AHEAD; i++) {
      const day = summaryFor(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i), p.showValues);
      if (day) days.push(day);
    }

    if (!doneToday) {
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).getTime();
      if (days.length && days[0].date === today && at > now.getTime()) write(TODAY_KEY, { date: today, at });
      else localStorage.removeItem(TODAY_KEY);
    }

    const msg = { type: 'schedule', hour, minute, days, keepToday: doneToday, channel: t('daily_menu') };
    const key = JSON.stringify(msg);
    if (key === lastSent) return;
    lastSent = key;
    const ask = !localStorage.getItem(ASKED_KEY);
    if (ask) localStorage.setItem(ASKED_KEY, '1');
    post({ ...msg, ask });
  }

  function syncSoon() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { sync(); } catch (e) { console.error('[Resumo do dia]', e); }
    }, 1500);
  }

  function cancel() {
    clearTimeout(timer);
    lastSent = '';
    const rec = read(TODAY_KEY);
    if (rec && rec.at > Date.now()) localStorage.removeItem(TODAY_KEY);
    post({ type: 'cancel' });
  }

  // app.js avisa quando eventos/transações chegam do banco (e a cada alteração)
  function dataReady(kind) {
    loaded[kind] = true;
    syncSoon();
  }

  // Saiu da conta: nenhum lembrete do usuário anterior pode continuar agendado
  function stop() {
    loaded.events = loaded.transactions = false;
    cancel();
  }

  // ---------- janela de configuração ----------
  function fillForm() {
    const p = prefs();
    $id('daily-enabled').checked = p.enabled;
    $id('daily-time').value = p.time;
    $id('daily-values').checked = p.showValues;
    $id('daily-options').classList.toggle('hidden', !p.enabled);
  }

  function onChange() {
    write(PREFS_KEY, {
      enabled: $id('daily-enabled').checked,
      time: $id('daily-time').value || prefs().time,
      showValues: $id('daily-values').checked
    });
    fillForm();
    syncSoon();
  }

  function openSettings() {
    play('click');
    toggleSideMenu(false);
    fillForm();
    openModal('modal-daily');
    post({ type: 'status' });
  }

  // Resposta do aplicativo
  function onNative(state) {
    $id('daily-blocked')?.classList.toggle('hidden', !!(state && state.granted));
  }

  function init() {
    if (!available() || !$id('modal-daily')) return;
    $id('btn-open-daily').classList.remove('hidden');
    $id('btn-open-daily').onclick = openSettings;
    $id('btn-close-daily').onclick = () => { play('click'); closeModal('modal-daily'); };
    $id('btn-daily-allow').onclick = () => { play('click'); post({ type: 'permission' }); };
    ['daily-enabled', 'daily-time', 'daily-values'].forEach(id => $id(id).addEventListener('change', onChange));
    document.addEventListener('langchange', syncSoon);
    // App voltou à tela: pode ser outro dia, ou a permissão pode ter mudado
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      syncSoon();
      if (!$id('modal-daily').classList.contains('hidden')) post({ type: 'status' });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.DailyReminder = { dataReady, stop, onNative };
})();
