/* ============================================================
   Agenda ViewGo — Perfil, "Indique e ganhe" e saques Pix
   ------------------------------------------------------------
   O saldo NÃO é guardado no Firebase: ele vive no servidor
   /rewards-worker (Cloudflare Worker + D1). Aqui só se mostra e se pede.
   - Link de convite: https://www.agenda.viewgo.com.br/?ref=CODIGO
     (o código fica guardado até a pessoa entrar/cadastrar).
   - Campo "Código de convite" no cadastro.
   ============================================================ */
(function () {
  'use strict';

  const API_URL = String(window.AGENDA_REWARDS_URL || 'https://agenda-rewards.viewgoagenda.workers.dev').replace(/\/+$/, '');
  const SITE_URL = 'https://www.agenda.viewgo.com.br/';
  const REF_KEY = 'agenda_ref_code';
  const PING_KEY = 'agenda_rewards_ping';
  const TIERS = [10, 100, 1000];

  const $id = (id) => document.getElementById(id);
  const t = (k, vars) => {
    let s = (typeof i18n !== 'undefined') ? i18n.t(k) : k;
    if (vars) Object.keys(vars).forEach(v => { s = s.split(`{${v}}`).join(vars[v]); });
    return s;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (cents) => (typeof formatVal === 'function') ? formatVal((+cents || 0) / 100) : `R$ ${((+cents || 0) / 100).toFixed(2)}`;
  const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const click = () => { if (typeof play === 'function') play('click'); };
  const toast = (msg) => { if (typeof showToast === 'function') showToast(msg, 2600); };
  const fmtDate = (ms) => ms ? new Date(ms).toLocaleDateString((typeof i18n !== 'undefined' && i18n.lang() === 'en') ? 'en-US' : 'pt-BR') : '';
  const fmtInt = (n) => (+n || 0).toLocaleString('pt-BR');
  function open(id) {
    try { lastModalOpen = 0; } catch (e) { /* app.js ausente */ }
    openModal(id);
  }

  const W = { data: null, loading: false, error: '', pixType: 'cpf', sending: false };

  // ---------- código de convite vindo do link ----------
  try {
    const params = new URLSearchParams(location.search);
    const code = cleanCode(params.get('ref') || params.get('convite'));
    if (code) {
      localStorage.setItem(REF_KEY, code);
      params.delete('ref'); params.delete('convite');
      const qs = params.toString();
      history.replaceState(history.state, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    }
  } catch (e) { /* navegador sem suporte */ }

  // ---------- servidor ----------
  function apiError(code) { const e = new Error(code); e.code = code; return e; }

  async function call(path, body) {
    if (navigator.onLine === false) throw apiError('offline');
    const user = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth().currentUser : null;
    if (!user) throw apiError('unauthorized');
    const token = await user.getIdToken();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
    try {
      const res = await fetch(API_URL + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body || {}),
        signal: ctrl ? ctrl.signal : undefined
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw apiError(data.error || `http_${res.status}`);
      return data;
    } catch (err) {
      if (err && err.code) throw err;
      throw apiError(navigator.onLine === false ? 'offline' : 'network');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function errorText(err) {
    switch (err && err.code) {
      case 'offline': return t('rw_err_offline');
      case 'rate_limited': return t('rw_err_rate');
      case 'invalid_pix': return t('rw_err_pix');
      case 'below_minimum': return t('rw_err_min', { min: money(W.data ? W.data.minWithdrawCents : 500) });
      case 'already_pending': return t('rw_err_pending');
      default: return t('rw_err_generic');
    }
  }

  function handleNotices(notices) {
    (notices || []).forEach(n => {
      if (n === 'code_ok') toast(t('rw_code_applied'));
      else if (n === 'code_invalid') toast(t('rw_code_invalid'));
      else if (n === 'code_own') toast(t('rw_code_own'));
      else if (n === 'code_too_late') toast(t('rw_code_too_late'));
    });
  }

  // Chamado no initApp: aplica o código guardado e registra o dia de uso (1x por dia)
  async function start() {
    const uid = (typeof S !== 'undefined' && S.currentUser) || '';
    if (!uid) return;
    const refCode = cleanCode(localStorage.getItem(REF_KEY));
    const today = new Date().toISOString().slice(0, 10);
    if (!refCode && localStorage.getItem(PING_KEY) === `${uid}|${today}`) return;
    try {
      const data = await call('/rewards/me', refCode ? { refCode } : {});
      W.data = data;
      localStorage.setItem(PING_KEY, `${uid}|${today}`);
      if (refCode) localStorage.removeItem(REF_KEY);
      handleNotices(data.notices);
    } catch (err) {
      console.warn('[Indique e ganhe] não foi possível falar com o servidor:', err && err.code);
    }
  }

  function stop() {
    W.data = null;
  }

  // ---------- página de perfil ----------
  async function openProfile() {
    click();
    if (typeof toggleSideMenu === 'function') toggleSideMenu(false);
    open('modal-profile');
    await refresh();
  }

  async function refresh(extra) {
    W.loading = !W.data;
    W.error = '';
    render();
    try {
      const data = await call('/rewards/me', extra || {});
      W.data = data;
      handleNotices(data.notices);
    } catch (err) {
      W.error = errorText(err);
    } finally {
      W.loading = false;
      render();
    }
  }

  function inviteLink() {
    return W.data ? `${SITE_URL}?ref=${W.data.code}` : SITE_URL;
  }

  function inviteMessage() {
    return t('rw_share_text', { code: W.data ? W.data.code : '', link: inviteLink() });
  }

  function nextTier(credited) {
    return TIERS.find(n => credited < n) || null;
  }

  function render() {
    const body = $id('profile-body');
    if (!body) return;
    const user = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth().currentUser : null;
    const name = (user && user.displayName) || '';
    const email = (user && user.email) || '';
    const head = `
      <div class="pf-head">
        <div class="pf-avatar">${esc((name || email || '?').trim().charAt(0).toUpperCase())}</div>
        <div class="pf-id"><strong>${esc(name || t('rw_no_name'))}</strong><span>${esc(email)}</span></div>
      </div>`;

    if (W.loading) {
      body.innerHTML = head + `<div class="pf-loading"><div class="check-spinner"></div><span>${esc(t('rw_loading'))}</span></div>`;
      return;
    }
    if (!W.data) {
      body.innerHTML = head + `
        <div class="check-alert check-alert-error"><span class="material-symbols-outlined">error</span><span>${esc(W.error || t('rw_err_generic'))}</span></div>
        <button type="button" class="btn btn-outline btn-full" data-act="retry"><span class="material-symbols-outlined">refresh</span><span>${esc(t('rw_retry'))}</span></button>`;
      return;
    }

    const d = W.data;
    const pending = d.withdrawals.find(w => w.status === 'pending');
    const canWithdraw = !pending && d.balanceCents >= d.minWithdrawCents;
    const withdrawHint = pending
      ? t('rw_hint_pending')
      : d.balanceCents >= d.minWithdrawCents ? t('rw_hint_ready')
        : t('rw_hint_missing', { missing: money(d.minWithdrawCents - d.balanceCents), min: money(d.minWithdrawCents) });

    const credited = d.referrals.credited;
    const goal = nextTier(credited);
    const prevGoal = goal ? (TIERS[TIERS.indexOf(goal) - 1] || 0) : TIERS[TIERS.length - 1];
    const pct = goal ? Math.min(100, Math.round(((credited - prevGoal) / (goal - prevGoal)) * 100)) : 100;

    body.innerHTML = head + `
      ${W.error ? `<div class="check-alert check-alert-error"><span class="material-symbols-outlined">error</span><span>${esc(W.error)}</span></div>` : ''}

      <section class="pf-wallet">
        <span class="pf-wallet-label">${esc(t('rw_available'))}</span>
        <strong class="pf-wallet-value">${money(d.balanceCents)}</strong>
        <div class="pf-wallet-row">
          <div><span>${esc(t('rw_in_review'))}</span><b>${money(d.pendingCents)}</b></div>
          <div><span>${esc(t('rw_total_earned'))}</span><b>${money(d.earnedCents)}</b></div>
        </div>
        <button type="button" class="btn pf-withdraw-btn" data-act="withdraw" ${canWithdraw ? '' : 'disabled'}>
          <span class="material-symbols-outlined">pix</span><span>${esc(t('rw_withdraw_btn'))}</span>
        </button>
        <small class="pf-wallet-hint">${esc(withdrawHint)}</small>
      </section>

      <section class="pf-promo">
        <div class="pf-promo-badge"><span class="material-symbols-outlined">redeem</span>${esc(t('rw_promo_badge'))}</div>
        <h3>${esc(t('rw_promo_title'))}</h3>
        <p>${esc(t('rw_promo_sub', { value: money(d.rewardCents) }))}</p>
        <div class="pf-tiers">
          ${TIERS.map(n => `
            <div class="pf-tier ${credited >= n ? 'done' : ''}">
              <span class="pf-tier-n">${esc(t('rw_tier_people', { n: fmtInt(n) }))}</span>
              <strong>${money(n * d.rewardCents)}</strong>
              <small>${esc(t(n === 10 ? 'rw_tier_10' : n === 100 ? 'rw_tier_100' : 'rw_tier_1000'))}</small>
            </div>`).join('')}
        </div>
        <div class="pf-progress">
          <div class="pf-progress-bar"><span style="width:${pct}%"></span></div>
          <small>${esc(goal
            ? t('rw_progress', { n: fmtInt(credited), goal: fmtInt(goal), value: money(goal * d.rewardCents) })
            : t('rw_progress_max', { n: fmtInt(credited) }))}</small>
        </div>

        <div class="pf-code">
          <div><span>${esc(t('rw_your_code'))}</span><strong>${esc(d.code)}</strong></div>
          <button type="button" class="btn btn-ghost" data-act="copy-code" aria-label="${esc(t('rw_copy'))}"><span class="material-symbols-outlined">content_copy</span></button>
        </div>
        <div class="pf-share">
          <button type="button" class="btn pf-share-wpp" data-act="share-wpp"><span class="material-symbols-outlined">chat</span><span>${esc(t('rw_share_wpp'))}</span></button>
          <button type="button" class="btn btn-outline" data-act="share"><span class="material-symbols-outlined">content_copy</span><span>${esc(t('rw_share'))}</span></button>
        </div>
        <p class="pf-rule">${esc(t('rw_rule', { value: money(d.rewardCents), days: d.activeDaysToCredit, min: money(d.minWithdrawCents) }))}</p>
      </section>

      ${d.canUseCode ? `
      <section class="pf-section pf-claim">
        <div class="pf-section-title">${esc(t('rw_have_code'))}</div>
        <div class="pf-claim-row">
          <input type="text" id="pf-claim-input" class="field-input" maxlength="12" autocomplete="off" placeholder="${esc(t('rw_code_ph'))}" />
          <button type="button" class="btn btn-primary" data-act="claim">${esc(t('rw_apply'))}</button>
        </div>
      </section>` : ''}

      <section class="pf-section">
        <div class="pf-section-title">${esc(t('rw_referrals_title', { n: fmtInt(d.referrals.total) }))}</div>
        ${d.referrals.list.length ? d.referrals.list.map(r => `
          <div class="pf-row">
            <span class="material-symbols-outlined pf-row-icon ${r.credited ? 'ok' : ''}">${r.credited ? 'check_circle' : 'hourglass_top'}</span>
            <div class="pf-row-main"><strong>${esc(r.name || t('rw_friend'))}</strong><small>${esc(fmtDate(r.at))}</small></div>
            <span class="pf-chip ${r.credited ? 'ok' : 'wait'}">${esc(r.credited ? t('rw_ref_ok', { value: money(d.rewardCents) }) : t('rw_ref_wait'))}</span>
          </div>`).join('') : `<p class="pf-empty">${esc(t('rw_referrals_empty'))}</p>`}
      </section>

      <section class="pf-section">
        <div class="pf-section-title">${esc(t('rw_withdrawals_title'))}</div>
        ${d.withdrawals.length ? d.withdrawals.map(w => `
          <div class="pf-row pf-wd">
            <div class="pf-row-main">
              <strong>${money(w.amountCents)}</strong>
              <small>${esc(fmtDate(w.createdAt))} · ${esc(t('rw_pix_' + w.pixType))} ${esc(w.pixKey)}</small>
              ${w.note ? `<small class="pf-note">${esc(t('rw_reason', { note: w.note }))}</small>` : ''}
            </div>
            <span class="pf-chip ${w.status}">${esc(t('rw_status_' + w.status))}</span>
          </div>`).join('') : `<p class="pf-empty">${esc(t('rw_withdrawals_empty'))}</p>`}
      </section>`;
  }

  async function copyText(text) {
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { copied = document.execCommand('copy'); } catch (err) { /* sem suporte */ }
      ta.remove();
    }
    toast(t(copied ? 'rw_copied' : 'rw_copy_failed'));
    return copied;
  }

  async function onProfileClick(e) {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'retry': click(); refresh(); break;
      case 'withdraw': click(); openWithdraw(); break;
      case 'copy-code': click(); copyText(W.data.code); break;
      case 'share-wpp':
        click();
        window.open(`https://wa.me/?text=${encodeURIComponent(inviteMessage())}`, '_blank');
        break;
      case 'share':
        click();
        copyText(inviteLink());
        break;
      case 'claim': {
        const input = $id('pf-claim-input');
        const code = cleanCode(input && input.value);
        if (!code) { input && input.focus(); return; }
        click();
        refresh({ refCode: code });
        break;
      }
    }
  }

  // ---------- saque Pix ----------
  function openWithdraw() {
    if (!W.data) return;
    W.pixType = 'cpf';
    $id('withdraw-amount').textContent = money(W.data.balanceCents);
    $id('withdraw-key').value = '';
    $id('withdraw-error').classList.add('hidden');
    syncPixType();
    open('modal-withdraw');
    setTimeout(() => $id('withdraw-key').focus(), 300);
  }

  function syncPixType() {
    document.querySelectorAll('#withdraw-types [data-type]').forEach(b => b.classList.toggle('active', b.dataset.type === W.pixType));
    const input = $id('withdraw-key');
    input.placeholder = t('rw_pix_ph_' + W.pixType);
    input.inputMode = W.pixType === 'cpf' || W.pixType === 'phone' ? 'numeric' : W.pixType === 'email' ? 'email' : 'text';
  }

  async function onWithdrawSubmit(e) {
    e.preventDefault();
    if (W.sending) return;
    const key = $id('withdraw-key').value.trim();
    const err = $id('withdraw-error');
    if (!key) { err.textContent = t('rw_err_pix'); err.classList.remove('hidden'); return; }
    W.sending = true;
    click();
    if (typeof showLoading === 'function') showLoading('loading_saving');
    try {
      const data = await call('/rewards/withdraw', { pixKey: key, pixType: W.pixType });
      W.data = { ...data, notices: [] };
      if (typeof hideLoading === 'function') hideLoading();
      closeModal('modal-withdraw');
      open('modal-profile');
      render();
      toast(t('rw_withdraw_sent'));
    } catch (error) {
      if (typeof hideLoading === 'function') hideLoading();
      err.textContent = errorText(error);
      err.classList.remove('hidden');
    } finally {
      W.sending = false;
    }
  }

  // ---------- cadastro: campo do código ----------
  function prefillRegisterCode() {
    const input = $id('inp-ref-code');
    const code = cleanCode(localStorage.getItem(REF_KEY));
    if (input && code && !input.value) input.value = code;
  }

  // O app.js chama isto ao cadastrar: guarda o código para aplicar após o login
  function rememberRegisterCode() {
    const code = cleanCode($id('inp-ref-code') && $id('inp-ref-code').value);
    if (code) localStorage.setItem(REF_KEY, code);
  }

  function init() {
    if (!$id('modal-profile')) return;
    $id('profile-body').addEventListener('click', onProfileClick);
    $id('btn-close-profile').onclick = () => { click(); closeModal('modal-profile'); };
    $id('btn-open-profile').onclick = openProfile;
    $id('withdraw-form').addEventListener('submit', onWithdrawSubmit);
    $id('btn-close-withdraw').onclick = () => { click(); closeModal('modal-withdraw'); open('modal-profile'); };
    $id('withdraw-types').addEventListener('click', (e) => {
      const b = e.target.closest('[data-type]');
      if (!b) return;
      click();
      W.pixType = b.dataset.type;
      $id('withdraw-error').classList.add('hidden');
      syncPixType();
      $id('withdraw-key').focus();
    });
    prefillRegisterCode();
    document.addEventListener('langchange', () => { if (!$id('modal-profile').classList.contains('hidden')) render(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.Rewards = { start, stop, openProfile, rememberRegisterCode, prefillRegisterCode };
})();
