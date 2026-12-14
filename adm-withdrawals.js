/* ============================================================
   Painel admin — Saques Pix ("Indique e ganhe")
   Quem decide é o servidor /rewards-worker: ele só aceita a conta do
   Firebase cujo e-mail está em ADMIN_EMAILS. Por isso é preciso estar
   logado nA Agenda ViewGo  com a conta de administrador neste navegador.
   ============================================================ */
(function () {
  'use strict';

  const API_URL = String(window.AGENDA_REWARDS_URL || 'https://agenda-rewards.viewgoagenda.workers.dev').replace(/\/+$/, '');
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (cents) => ((+cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const fmt = (ms) => ms ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const PIX = { cpf: 'CPF/CNPJ', phone: 'Celular', email: 'E-mail', random: 'Aleatória' };
  const STATUS = { pending: 'Saque em análise', approved: 'Saque aprovado', rejected: 'Saque rejeitado' };

  const A = { status: 'pending', items: [], totals: {}, busy: false, user: null };

  async function call(path, body) {
    if (!A.user) throw Object.assign(new Error('login'), { code: 'login' });
    const token = await A.user.getIdToken();
    const res = await fetch(API_URL + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.status), { code: data.error || `http_${res.status}` });
    return data;
  }

  function message(code) {
    switch (code) {
      case 'login': return 'Entre nA Agenda ViewGo  com a conta de administrador neste navegador para validar os saques.';
      case 'forbidden': return 'Esta conta não é de administrador. Entre nA Agenda ViewGo  com a conta de administrador.';
      case 'already_decided': return 'Este pedido já foi validado por outra pessoa. A lista foi atualizada.';
      default: return 'Não foi possível falar com o servidor de saques. Tente de novo.';
    }
  }

  async function load() {
    const list = $('wd-list');
    if (!list) return;
    list.innerHTML = '<p class="wd-empty">Carregando…</p>';
    try {
      const data = await call('/admin/withdrawals', { status: A.status });
      A.items = data.items || [];
      A.totals = data.totals || {};
      render();
    } catch (err) {
      list.innerHTML = `<p class="wd-empty wd-error">${esc(message(err.code))}</p>`;
    }
  }

  function render() {
    ['pending', 'approved', 'rejected'].forEach(s => {
      const tab = document.querySelector(`#wd-tabs [data-status="${s}"]`);
      if (!tab) return;
      const t = A.totals[s];
      tab.classList.toggle('active', s === A.status);
      tab.querySelector('.wd-tab-count').textContent = t ? `${t.count} · ${money(t.cents)}` : '0';
    });
    const list = $('wd-list');
    if (!A.items.length) {
      list.innerHTML = `<p class="wd-empty">${A.status === 'pending' ? 'Nenhum saque esperando validação.' : 'Nada por aqui ainda.'}</p>`;
      return;
    }
    list.innerHTML = A.items.map(w => `
      <article class="wd-card wd-${w.status}" data-id="${w.id}">
        <header>
          <div>
            <strong>${esc(w.name || 'Sem nome')}</strong>
            <small>${esc(w.email)} · código ${esc(w.code)}</small>
          </div>
          <span class="wd-amount">${money(w.amountCents)}</span>
        </header>
        <div class="wd-pix">
          <span class="wd-pix-type">${esc(PIX[w.pixType] || w.pixType)}</span>
          <code>${esc(w.pixKey)}</code>
          <button type="button" class="btn btn-outline wd-copy" data-copy="${esc(w.pixKey)}">
            <span class="material-symbols-outlined">content_copy</span>Copiar
          </button>
        </div>
        <div class="wd-facts">
          <span>Pedido em ${esc(fmt(w.createdAt))}</span>
          <span>Indicações confirmadas: <b>${w.refCredited}</b> de ${w.refTotal}</span>
          <span>Total ganho: <b>${money(w.earnedCents)}</b></span>
        </div>
        ${w.status === 'pending' ? `
          <label class="wd-note-label" for="wd-note-${w.id}">Justificativa (opcional)</label>
          <textarea id="wd-note-${w.id}" class="wd-note" maxlength="300" rows="2" placeholder="Ex.: Pix enviado em 08/12 / Chave Pix não pertence ao titular"></textarea>
          <div class="wd-actions">
            <button type="button" class="btn wd-reject" data-decide="rejected"><span class="material-symbols-outlined">close</span>Rejeitar</button>
            <button type="button" class="btn wd-approve" data-decide="approved"><span class="material-symbols-outlined">check</span>Aprovar</button>
          </div>` : `
          <div class="wd-decided">
            <span class="wd-status">${esc(STATUS[w.status])}</span>
            <small>${esc(fmt(w.decidedAt))}${w.decidedBy ? ` por ${esc(w.decidedBy)}` : ''}</small>
            ${w.note ? `<p>Justificativa: ${esc(w.note)}</p>` : ''}
          </div>`}
      </article>`).join('');
  }

  async function decide(card, decision) {
    if (A.busy) return;
    const id = Number(card.dataset.id);
    const item = A.items.find(w => w.id === id);
    const note = (card.querySelector('.wd-note') || {}).value || '';
    const verb = decision === 'approved' ? 'APROVAR' : 'REJEITAR';
    const extra = decision === 'approved'
      ? '\n\nConfirme que você JÁ ENVIOU o Pix para a chave mostrada.'
      : '\n\nO valor volta para o saldo disponível do usuário.';
    if (!confirm(`${verb} o saque de ${money(item ? item.amountCents : 0)} para ${item ? item.name || item.email : ''}?${extra}`)) return;
    A.busy = true;
    card.classList.add('wd-busy');
    try {
      await call('/admin/decide', { id, decision, note });
    } catch (err) {
      alert(message(err.code));
    } finally {
      A.busy = false;
      load();
    }
  }

  function init() {
    if (!$('wd-section')) return;
    $('wd-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-status]');
      if (!tab) return;
      A.status = tab.dataset.status;
      load();
    });
    $('wd-refresh').onclick = load;
    $('wd-list').addEventListener('click', async (e) => {
      const copy = e.target.closest('[data-copy]');
      if (copy) {
        try { await navigator.clipboard.writeText(copy.dataset.copy); copy.lastChild.textContent = 'Copiado!'; } catch (err) { /* sem suporte */ }
        setTimeout(() => { copy.lastChild.textContent = 'Copiar'; }, 1500);
        return;
      }
      const btn = e.target.closest('[data-decide]');
      if (btn) decide(btn.closest('.wd-card'), btn.dataset.decide);
    });
    $('btn-open-withdrawals').onclick = () => $('wd-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    firebase.auth().onAuthStateChanged((user) => {
      A.user = user;
      load();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
