/* ============================================================
   LISTA DE COMPRAS — carrinho + leitura de etiquetas por IA
   ------------------------------------------------------------
   - Carrinho salvo no Firebase: users/{uid}/shoppingCart
       { budget, items/{id}: { desc, unitPrice, qty, unit:'un'|'kg', createdAt } }
   - Histórico p/ sugestões: users/{uid}/shoppingHistory/{chave}
       { desc, price, unit, count, last }
   - "Finalizar compra" cria UMA despesa de hoje com os itens dentro (items[]).
   - Leitura: a foto vai para o Worker (/scanner-worker), que chama a IA
     (Groq) e devolve descrição + preços. A IA não pode inventar preço;
     se houver mais de um preço do mesmo produto, o usuário escolhe.
     Câmera ao vivo (getUserMedia) com moldura; se não houver, usa a
     câmera do sistema (<input capture>) e, por fim, digitação manual.
   Depende de app.js: S, userRef, openModal, closeModal, lastModalOpen,
   formatVal, toDateStr, roundAmount, refreshCalendar, play, showToast,
   showLoading, hideLoading, updateFinanceUI.
   ============================================================ */
(function () {
  'use strict';

  // Leitor de etiquetas por IA (Cloudflare Worker em /scanner-worker).
  // A chave da IA fica no Worker; aqui vai só a URL pública dele.
  // Pode ser sobrescrita definindo window.AGENDA_SCANNER_URL antes deste script.
  const SCANNER_API_URL = String(window.AGENDA_SCANNER_URL || 'https://agenda-scanner.viewgoagenda.workers.dev').replace(/\/+$/, '');
  const SCANNER_TIMEOUT_MS = 30000;
  const HISTORY_LIMIT = 300;

  // ---------- utilidades ----------
  const $id = (id) => document.getElementById(id);
  const t = (k, vars) => {
    let s = (typeof i18n !== 'undefined') ? i18n.t(k) : k;
    if (vars) Object.keys(vars).forEach(v => { s = s.split(`{${v}}`).join(vars[v]); });
    return s;
  };
  const money = (v) => (typeof formatVal === 'function') ? formatVal(+v || 0) : `R$ ${(+v || 0).toFixed(2)}`;
  const round2 = (v) => Math.round((+v || 0) * 100) / 100;
  const round3 = (v) => Math.round((+v || 0) * 1000) / 1000;
  const locale = () => ((typeof i18n !== 'undefined' && i18n.lang && i18n.lang() === 'en') ? 'en-US' : 'pt-BR');
  const fmtQty = (q, unit) => (+q || 0).toLocaleString(locale(), { maximumFractionDigits: unit === 'kg' ? 3 : 2 });
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normDesc = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const click = () => { if (typeof play === 'function') play('click'); };

  // Abre um modal ignorando a trava de 400ms do openModal (troca encadeada de modais)
  function open(id) {
    try { lastModalOpen = 0; } catch (e) { /* app.js ausente */ }
    openModal(id);
  }

  // ---------- estado e sincronização ----------
  const C = { uid: null, ref: null, items: {}, budget: 0, history: {}, editingId: null };
  let purchaseEditSession = null;
  let scannerHistoryEntry = false;
  let scannerSheetHistoryEntry = false;
  let scannerKeyboardPinned = false;
  let scannerKeyboardBaselineHeight = 0;
  let cartSearchQuery = '';
  let cartHistoryEntry = false;
  let cartCloseConfirmationActive = false;
  let skipNextShoppingPop = false;
  const SHOPPING_HISTORY_KEY = 'viewgoShoppingLayer';

  function pushShoppingHistory(layer) {
    try {
      history.pushState({ ...(history.state || {}), [SHOPPING_HISTORY_KEY]: layer }, '', location.href);
      return true;
    } catch (e) {
      return false;
    }
  }

  function replaceShoppingHistory(layer) {
    try {
      const state = { ...(history.state || {}) };
      if (layer) state[SHOPPING_HISTORY_KEY] = layer;
      else delete state[SHOPPING_HISTORY_KEY];
      history.replaceState(state, '', location.href);
    } catch (e) { /* WebView sem suporte à alteração de histórico */ }
  }

  function start() {
    if (typeof S === 'undefined' || !S.currentUser || C.uid === S.currentUser) return;
    stop();
    C.uid = S.currentUser;
    C.ref = userRef('shoppingCart');
    C.ref.on('value', (snap) => {
      const d = snap.val() || {};
      C.items = d.items || {};
      C.budget = +d.budget || 0;
      renderAll();
    });
    userRef('shoppingHistory').once('value').then((s) => { C.history = s.val() || {}; }).catch(() => { });
  }

  function stop() {
    if (C.ref) C.ref.off();
    C.uid = null; C.ref = null; C.items = {}; C.budget = 0; C.history = {};
    renderAll();
  }

  function cartRef() { start(); return C.ref; }

  const activeItems = () => purchaseEditSession ? purchaseEditSession.items : C.items;
  const itemsArr = () => Object.entries(activeItems())
    .map(([id, it]) => ({ id, ...it }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const lineTotal = (it) => round2((+it.unitPrice || 0) * (+it.qty || 0));
  const cartTotal = () => round2(itemsArr().reduce((s, i) => s + lineTotal(i), 0));
  const cartCount = () => Object.keys(activeItems()).length;

  // ---------- operações do carrinho ----------
  function newId() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function addItem(item) {
    const items = activeItems();
    const ref = purchaseEditSession ? null : cartRef();
    if (!purchaseEditSession && !ref) return;
    const key = normDesc(item.desc);
    const dup = itemsArr().find(i => normDesc(i.desc) === key && round2(i.unitPrice) === round2(item.unitPrice) && (i.unit || 'un') === item.unit);
    if (dup) {
      const qty = round3((+dup.qty || 0) + item.qty);
      items[dup.id] = { ...items[dup.id], qty };
      if (ref) ref.child(`items/${dup.id}/qty`).set(qty).catch(writeError);
      snack(t('shop_merged', { qty: fmtQty(qty, item.unit), unit: item.unit }));
      renderAll();
      remember(item);
      return dup.id;
    } else {
      const id = newId();
      const data = { desc: item.desc, unitPrice: item.unitPrice, qty: item.qty, unit: item.unit, createdAt: Date.now() };
      items[id] = data;
      if (ref) ref.child(`items/${id}`).set(data).catch(writeError);
      snack(t('shop_added', { total: money(cartTotal()) }));
      renderAll();
      remember(item);
      return id;
    }
  }

  function updateItem(id, patch) {
    const items = activeItems();
    const ref = purchaseEditSession ? null : cartRef();
    if ((!purchaseEditSession && !ref) || !items[id]) return;
    items[id] = { ...items[id], ...patch };
    if (ref) ref.child(`items/${id}`).update(patch).catch(writeError);
    renderAll();
  }

  function removeItem(id) {
    const items = activeItems();
    const ref = purchaseEditSession ? null : cartRef();
    const old = items[id];
    if ((!purchaseEditSession && !ref) || !old) return;
    delete items[id];
    if (ref) ref.child(`items/${id}`).remove().catch(writeError);
    renderAll();
    snack(t('shop_removed'), t('shop_undo'), () => {
      items[id] = old;
      if (ref) ref.child(`items/${id}`).set(old).catch(writeError);
      renderAll();
    });
  }

  function writeError(err) {
    console.error('[Lista de compras] erro ao salvar:', err);
    snack(t('shop_save_error'));
  }

  // Histórico de produtos (sugestões de descrição/preço)
  function remember(item) {
    const key = normDesc(item.desc).replace(/ /g, '_').slice(0, 60);
    if (!key || !C.uid) return;
    const prev = C.history[key] || {};
    const rec = { desc: item.desc, price: item.unitPrice, unit: item.unit, count: (prev.count || 0) + 1, last: Date.now() };
    C.history[key] = rec;
    userRef(`shoppingHistory/${key}`).set(rec).catch(() => { });
  }

  function historyMatch(desc) {
    const k = normDesc(desc).replace(/ /g, '_');
    return k ? C.history[k] : null;
  }

  // ---------- aviso rápido (com "Desfazer") ----------
  let snackTimer = null;
  function snack(msg, actionLabel, onAction) {
    let el = $id('shop-snack');
    if (!el) {
      el = document.createElement('div');
      el.id = 'shop-snack';
      el.className = 'shop-snack';
      document.body.appendChild(el);
    }
    el.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}`;
    const btn = el.querySelector('button');
    if (btn) btn.onclick = () => { el.classList.remove('show'); click(); onAction && onAction(); };
    el.classList.add('show');
    clearTimeout(snackTimer);
    snackTimer = setTimeout(() => el.classList.remove('show'), actionLabel ? 4500 : 2200);
  }

  // ---------- renderização ----------
  function renderAll() {
    renderCart();
    renderBadges();
    if (typeof renderCheck === 'function' && $id('modal-cart-check') && !$id('modal-cart-check').classList.contains('hidden')) renderCheck();
  }

  function renderBadges() {
    const n = cartCount();
    [$id('quick-fab-cart-badge'), $id('quick-fab-cart-action-badge')].forEach(badge => {
      if (!badge) return;
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', n === 0);
    });
    if ($id('scanner-cart-count')) $id('scanner-cart-count').textContent = String(n);
    if ($id('scanner-cart-total')) $id('scanner-cart-total').textContent = money(cartTotal());
  }

  function renderCart() {
    const list = $id('cart-list');
    if (!list) return;
    const isEditingPurchase = !!purchaseEditSession;
    const items = itemsArr();
    const searchWrap = $id('cart-search-wrap');
    const searchInput = $id('cart-search');
    if (searchWrap) searchWrap.classList.toggle('hidden', items.length === 0);
    if (searchInput) {
      searchInput.placeholder = t('shop_search_ph');
      searchInput.setAttribute('aria-label', t('shop_search_ph'));
    }
    if (!items.length) {
      cartSearchQuery = '';
      if (searchInput) searchInput.value = '';
    }
    const total = cartTotal();
    const title = $id('modal-cart')?.querySelector('.cart-title [data-i18n]');
    if (title) {
      const key = isEditingPurchase ? 'shop_edit_purchase_title' : 'shop_title';
      title.setAttribute('data-i18n', key);
      title.textContent = t(key);
    }
    const finishText = $id('btn-cart-finish')?.querySelector('[data-i18n]');
    if (finishText) {
      const key = isEditingPurchase ? 'shop_save_purchase_items' : 'shop_finish';
      finishText.setAttribute('data-i18n', key);
      finishText.textContent = t(key);
    }
    $id('btn-cart-budget')?.classList.toggle('hidden', isEditingPurchase);
    $id('btn-cart-clear')?.classList.toggle('hidden', isEditingPurchase);

    $id('cart-total').textContent = money(total);
    $id('cart-count').textContent = items.length
      ? t(items.length === 1 ? 'shop_count_one' : 'shop_count_many', { n: items.length })
      : '';

    // orçamento
    const bar = $id('cart-budget-bar');
    const fill = $id('cart-budget-fill');
    const btxt = $id('cart-budget-text');
    if (!isEditingPurchase && C.budget > 0) {
      const pct = Math.min(100, (total / C.budget) * 100);
      const left = round2(C.budget - total);
      bar.classList.remove('hidden');
      fill.style.width = pct + '%';
      bar.classList.toggle('over', total > C.budget);
      bar.classList.toggle('near', total <= C.budget && pct >= 85);
      btxt.removeAttribute('data-i18n');
      btxt.textContent = left >= 0
        ? t('shop_budget_left', { value: money(left), budget: money(C.budget) })
        : t('shop_budget_over', { value: money(-left), budget: money(C.budget) });
      $id('btn-cart-budget').classList.toggle('over', left < 0);
    } else {
      bar.classList.add('hidden');
      btxt.setAttribute('data-i18n', 'shop_budget_set');
      btxt.textContent = t('shop_budget_set');
      $id('btn-cart-budget').classList.remove('over');
    }

    $id('btn-cart-finish').disabled = items.length === 0;
    $id('btn-cart-clear').disabled = items.length === 0;

    if (!items.length) {
      list.innerHTML = `
        <div class="cart-empty">
          <span class="material-symbols-outlined">shopping_cart</span>
          <strong>${esc(t('shop_empty_title'))}</strong>
          <p>${esc(t('shop_empty_desc'))}</p>
        </div>`;
      return;
    }

    const normalizedQuery = cartSearchQuery.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
    const visibleItems = normalizedQuery
      ? items.filter(it => String(it.desc || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().includes(normalizedQuery))
      : items;
    if (!visibleItems.length) {
      list.innerHTML = `<div class="cart-search-empty">${esc(t('shop_search_empty'))}</div>`;
      return;
    }

    list.innerHTML = visibleItems.map(it => {
      const unit = it.unit || 'un';
      return `
      <div class="cart-item" data-id="${esc(it.id)}">
        <div class="cart-item-info" data-act="edit">
          <div class="cart-item-desc">${esc(it.desc)}</div>
          <div class="cart-item-meta">${fmtQty(it.qty, unit)} ${unit} × ${money(it.unitPrice)}</div>
        </div>
        <div class="cart-item-right">
          <div class="cart-item-sub">${money(lineTotal(it))}</div>
          <div class="cart-item-actions">
            <div class="qty-stepper">
              <button type="button" data-act="dec" aria-label="-"><span class="material-symbols-outlined">remove</span></button>
              <span class="qty-value">${fmtQty(it.qty, unit)}</span>
              <button type="button" data-act="inc" aria-label="+"><span class="material-symbols-outlined">add</span></button>
            </div>
            <button type="button" class="cart-icon-btn" data-act="edit" aria-label="Editar"><span class="material-symbols-outlined">edit</span></button>
            <button type="button" class="cart-icon-btn danger" data-act="del" aria-label="Remover"><span class="material-symbols-outlined">delete</span></button>
          </div>
        </div>
      </div>`;
    }).join('');
  }

  // ---------- formulário de produto (usado no scanner e no modal manual) ----------
  function buildItemForm(form, p, withRetry) {
    form.innerHTML = `
      <div class="field-group">
        <label class="field-label" for="${p}-desc">${esc(t('shop_desc'))}</label>
        <input type="text" id="${p}-desc" class="field-input" maxlength="60" autocomplete="off" placeholder="${esc(t('shop_desc_ph'))}" />
      </div>
      <div class="shop-row">
        <div class="field-group shop-price">
          <label class="field-label" for="${p}-price">${esc(t('shop_price'))}</label>
          <input type="number" id="${p}-price" class="field-input" step="0.01" min="0" inputmode="decimal" placeholder="0,00" />
        </div>
        <div class="field-group shop-unit">
          <span class="field-label">${esc(t('shop_unit'))}</span>
          <div class="shop-unit-toggle" id="${p}-unit">
            <button type="button" data-unit="un">un</button>
            <button type="button" data-unit="kg">kg</button>
          </div>
        </div>
      </div>
      <div class="shop-row shop-qty-row">
        <div class="field-group">
          <label class="field-label" for="${p}-qty" id="${p}-qty-label">${esc(t('shop_qty'))}</label>
          <div class="qty-stepper big">
            <button type="button" data-step="-1" aria-label="-"><span class="material-symbols-outlined">remove</span></button>
            <input type="number" id="${p}-qty" min="0" step="1" inputmode="decimal" value="1" />
            <button type="button" data-step="1" aria-label="+"><span class="material-symbols-outlined">add</span></button>
          </div>
        </div>
        <div class="shop-subtotal">
          <span>${esc(t('shop_subtotal'))}</span>
          <strong id="${p}-sub">${money(0)}</strong>
        </div>
      </div>
      <p id="${p}-error" class="quick-trans-error hidden"></p>
      <div class="shop-actions">
        ${withRetry ? `<button type="button" class="btn btn-ghost shop-retry" data-act="retry">
          <span class="material-symbols-outlined">refresh</span><span>${esc(t('shop_retry'))}</span></button>` : ''}
        <button type="submit" class="btn btn-primary shop-submit" id="${p}-submit">
          <span class="material-symbols-outlined">add_shopping_cart</span><span id="${p}-submit-text">${esc(t('shop_add'))}</span>
        </button>
      </div>`;

    const unitBox = $id(`${p}-unit`);
    const qty = $id(`${p}-qty`);
    unitBox.addEventListener('click', (e) => {
      const b = e.target.closest('[data-unit]');
      if (!b) return;
      setUnit(p, b.dataset.unit);
      click();
    });
    form.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => {
      const unit = getUnit(p);
      const step = unit === 'kg' ? 0.1 : 1;
      const min = unit === 'kg' ? 0.005 : 1;
      let v = parseFloat(qty.value.replace(',', '.')) || 0;
      v = round3(Math.max(min, v + step * (+b.dataset.step)));
      qty.value = String(v);
      updateSubtotal(p);
      click();
    }));
    [`${p}-price`, `${p}-qty`].forEach(id => $id(id).addEventListener('input', () => {
      $id(`${p}-error`).classList.add('hidden');
      updateSubtotal(p);
    }));
    const desc = $id(`${p}-desc`);
    // Sugestão do histórico: ao escolher uma descrição conhecida, preenche preço/unidade vazios
    desc.addEventListener('change', () => {
      const h = historyMatch(desc.value);
      if (h && !$id(`${p}-price`).value) {
        $id(`${p}-price`).value = h.price;
        setUnit(p, h.unit || 'un');
        updateSubtotal(p);
      }
    });
  }

  function getUnit(p) {
    return $id(`${p}-unit`)?.querySelector('.active')?.dataset.unit || 'un';
  }

  function setUnit(p, unit) {
    const box = $id(`${p}-unit`);
    if (!box) return;
    box.querySelectorAll('[data-unit]').forEach(b => b.classList.toggle('active', b.dataset.unit === unit));
    const qty = $id(`${p}-qty`);
    qty.step = unit === 'kg' ? '0.005' : '1';
    $id(`${p}-qty-label`).textContent = t(unit === 'kg' ? 'shop_weight' : 'shop_qty');
    updateSubtotal(p);
  }

  function updateSubtotal(p) {
    const v = getFormValues(p);
    $id(`${p}-sub`).textContent = money(round2(v.unitPrice * v.qty));
  }

  function setFormValues(p, { desc = '', unitPrice = '', qty = 1, unit = 'un' } = {}) {
    $id(`${p}-desc`).value = desc;
    $id(`${p}-price`).value = (unitPrice === '' || unitPrice == null || +unitPrice === 0) ? '' : String(unitPrice);
    $id(`${p}-qty`).value = String(qty);
    $id(`${p}-error`).classList.add('hidden');
    setUnit(p, unit);
  }

  function getFormValues(p) {
    const num = (id) => parseFloat(String($id(id).value).replace(',', '.')) || 0;
    return {
      desc: $id(`${p}-desc`).value.trim().replace(/\s+/g, ' '),
      unitPrice: round2(num(`${p}-price`)),
      qty: round3(num(`${p}-qty`)),
      unit: getUnit(p)
    };
  }

  function validate(p) {
    const v = getFormValues(p);
    const err = $id(`${p}-error`);
    let msg = '';
    if (!(v.unitPrice > 0)) msg = t('shop_err_price');
    else if (!(v.qty > 0)) msg = t('shop_err_qty');
    if (msg) {
      err.textContent = msg;
      err.classList.remove('hidden');
      $id(!(v.unitPrice > 0) ? `${p}-price` : `${p}-qty`).focus();
      return null;
    }
    if (!v.desc) v.desc = t('shop_item_default');
    return v;
  }

  // ---------- carrinho (modal) ----------
  function openCart() {
    start();
    renderAll();
    if (!cartHistoryEntry) cartHistoryEntry = pushShoppingHistory('cart');
    open('modal-cart');
  }

  function reopenPurchase(trans) {
    if (!trans || !trans.id || trans.source !== 'shopping') return;
    const rawItems = Array.isArray(trans.items) ? trans.items : Object.values(trans.items || {});
    const items = {};
    rawItems.forEach((item, index) => {
      const id = item.id || `purchase-${index + 1}`;
      items[id] = {
        desc: String(item.desc || ''),
        unitPrice: round2(item.unitPrice),
        qty: round3(item.qty),
        unit: item.unit || 'un',
        createdAt: item.createdAt || Date.now() + index
      };
    });
    purchaseEditSession = { transaction: { ...trans }, items };
    C.editingId = null;
    closeModal('modal-transaction');
    openCart();
  }

  async function savePurchaseEdit() {
    const session = purchaseEditSession;
    if (!session || finishing || !session.transaction.id) return;
    finishing = true;
    const items = itemsArr().map(i => ({
      desc: i.desc,
      unitPrice: round2(i.unitPrice),
      qty: round3(i.qty),
      unit: i.unit || 'un'
    }));
    const updated = { ...session.transaction, amount: cartTotal(), items };
    showLoading('loading_saving');
    try {
      await userRef(`transactions/${updated.id}`).update({ amount: updated.amount, items: updated.items });
      const index = S.transactions.findIndex(t => t.id === updated.id);
      if (index >= 0) S.transactions[index] = updated;
      purchaseEditSession = null;
      S.lastRenderedYear = null;
      refreshCalendar();
      if (!$id('modal-finances').classList.contains('hidden')) updateFinanceUI();
      closeCart();
      if (typeof window.openTransactionForm === 'function') window.openTransactionForm(null, updated);
      hideLoading();
      showToast(t('shop_purchase_updated'));
    } catch (err) {
      console.error('[Lista de compras] erro ao atualizar produtos da compra:', err);
      hideLoading();
      snack(t('shop_save_error'));
    } finally {
      finishing = false;
    }
  }

  function onCartFinishClick() {
    if (purchaseEditSession) savePurchaseEdit();
    else openFinish();
  }

  function confirmCloseCart() {
    cartCloseConfirmationActive = true;
    const editingPurchase = purchaseEditSession;
    const titleKey = editingPurchase ? 'shop_discard_purchase_edit_title' : 'shop_close_cart_title';
    const descKey = editingPurchase ? 'shop_discard_purchase_edit_desc' : 'shop_close_cart_desc';
    const confirmAction = editingPurchase ? 'shop_discard_purchase_edit_confirm' : 'shop_close_cart_confirm';
    const cancelAction = editingPurchase ? 'shop_continue_editing' : 'shop_continue_shopping';
    window.showConfirmModal(titleKey, descKey, () => {
      cartCloseConfirmationActive = false;
      cartHistoryEntry = false;
      cartConfirmationHistoryEntry = false;
      replaceShoppingHistory(null);
      if (editingPurchase && purchaseEditSession) {
        const transaction = purchaseEditSession.transaction;
        purchaseEditSession = null;
        if (typeof window.openTransactionForm === 'function') window.openTransactionForm(null, transaction);
      }
    }, { cancel: cancelAction, confirm: confirmAction });
    // Só depois de abrir: abrir o modal fecha os outros e o closeModal tira esta classe
    // (botões um abaixo do outro no celular)
    $id('modal-confirm')?.classList.add('cart-close-confirm');
    cartConfirmationHistoryEntry = pushShoppingHistory('cart-confirm');

    const cancel = $id('btn-cancel-confirm');
    if (cancel) cancel.onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      closeModal('modal-confirm');
      cartCloseConfirmationActive = false;
      cartConfirmationHistoryEntry = false;
      replaceShoppingHistory('cart');
      cartHistoryEntry = true;
      openCart();
    };
  }

  let cartConfirmationHistoryEntry = false;

  function closeCart() {
    if (purchaseEditSession) {
      if (cartHistoryEntry) history.back();
      else confirmCloseCart();
      return;
    }
    closeModal('modal-cart');
    if (cartHistoryEntry) {
      cartHistoryEntry = false;
      skipNextShoppingPop = true;
      history.back();
    }
  }

  function onCartListClick(e) {
    const btn = e.target.closest('[data-act]');
    const row = e.target.closest('.cart-item');
    if (!btn || !row) return;
    const id = row.dataset.id;
    const it = activeItems()[id];
    if (!it) return;
    const unit = it.unit || 'un';
    const step = unit === 'kg' ? 0.1 : 1;
    switch (btn.dataset.act) {
      case 'inc':
        click();
        updateItem(id, { qty: round3((+it.qty || 0) + step) });
        break;
      case 'dec': {
        click();
        const q = round3((+it.qty || 0) - step);
        if (q <= 0) removeItem(id); else updateItem(id, { qty: q });
        break;
      }
      case 'edit':
        click();
        openItemModal(id);
        break;
      case 'del':
        click();
        removeItem(id);
        break;
    }
  }

  function toggleBudgetEditor() {
    const box = document.querySelector('#modal-cart .cart-summary');
    let ed = $id('cart-budget-edit');
    if (ed) { ed.remove(); return; }
    ed = document.createElement('form');
    ed.id = 'cart-budget-edit';
    ed.className = 'cart-budget-edit';
    ed.innerHTML = `
      <input type="number" id="cart-budget-input" class="field-input" step="0.01" min="0" inputmode="decimal"
        placeholder="${esc(t('shop_budget_ph'))}" value="${C.budget > 0 ? C.budget : ''}" />
      <button type="submit" class="btn btn-primary"><span class="material-symbols-outlined">check</span></button>
      ${C.budget > 0 ? `<button type="button" class="btn btn-ghost" data-act="clear-budget"><span class="material-symbols-outlined">delete</span></button>` : ''}`;
    box.appendChild(ed);
    const input = $id('cart-budget-input');
    setTimeout(() => input.focus(), 50);
    ed.onsubmit = (e) => {
      e.preventDefault();
      const v = round2(parseFloat(String(input.value).replace(',', '.')) || 0);
      C.budget = v;
      cartRef()?.child('budget').set(v > 0 ? v : null).catch(writeError);
      ed.remove();
      renderAll();
      click();
    };
    const clr = ed.querySelector('[data-act="clear-budget"]');
    if (clr) clr.onclick = () => {
      C.budget = 0;
      cartRef()?.child('budget').remove().catch(writeError);
      ed.remove();
      renderAll();
      click();
    };
  }

  function confirmClear() {
    window.showConfirmModal('shop_clear_title', 'shop_clear_desc', async () => {
      C.items = {};
      renderAll();
      await cartRef()?.child('items').remove().catch(writeError);
      open('modal-cart');
    });
    // Cancelar volta para o carrinho
    const cancel = $id('btn-cancel-confirm');
    if (cancel) cancel.onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      closeModal('modal-confirm');
      open('modal-cart');
    };
  }

  // ---------- modal de produto (manual / edição) ----------
  function openItemModal(id) {
    C.editingId = id || null;
    const it = id ? activeItems()[id] : null;
    const title = $id('cart-item-title');
    const key = it ? 'shop_edit_item' : 'shop_add_item';
    title.setAttribute('data-i18n', key);
    title.textContent = t(key);
    setFormValues('ci', it ? { desc: it.desc, unitPrice: it.unitPrice, qty: it.qty, unit: it.unit || 'un' } : {});
    $id('ci-submit-text').textContent = t(it ? 'shop_save' : 'shop_add');
    open('modal-cart-item');
    if (!it) setTimeout(() => $id('ci-desc')?.focus(), 350);
  }

  function onItemFormSubmit(e) {
    e.preventDefault();
    const v = validate('ci');
    if (!v) return;
    click();
    if (C.editingId && activeItems()[C.editingId]) {
      updateItem(C.editingId, v);
      remember(v);
    } else {
      addItem(v);
    }
    C.editingId = null;
    closeModal('modal-cart-item');
    open('modal-cart');
  }

  // ---------- finalizar compra ----------
  function openFinish() {
    if (!cartCount()) return;
    const n = cartCount();
    $id('cart-finish-amount').textContent = money(cartTotal());
    $id('cart-finish-items').textContent = t(n === 1 ? 'shop_count_one' : 'shop_count_many', { n });
    $id('cart-finish-store').value = '';
    open('modal-cart-finish');
  }

  let finishing = false;
  async function onFinishSubmit(e) {
    e.preventDefault();
    if (finishing || !cartCount()) return;
    finishing = true;
    const store = $id('cart-finish-store').value.trim();
    const items = itemsArr().map(i => ({ desc: i.desc, unitPrice: round2(i.unitPrice), qty: round3(i.qty), unit: i.unit || 'un' }));
    const id = Date.now().toString();
    const data = {
      id,
      type: 'expense',
      desc: store ? t('shop_tx_desc_store', { store }) : t('shop_tx_desc'),
      amount: cartTotal(),
      date: toDateStr(new Date()),
      recurrence: 'none',
      installments: 0,
      createdAt: new Date().toISOString(),
      source: 'shopping',
      items
    };
    click();
    showLoading('loading_saving');
    try {
      await userRef(`transactions/${id}`).set(data);
      if (!S.transactions.some(x => x.id === id)) S.transactions.push(data);
      await cartRef().remove();
      C.items = {}; C.budget = 0;
      renderAll();
      S.lastRenderedYear = null;
      refreshCalendar();
      hideLoading();
      closeModal('modal-cart-finish');
      setTimeout(() => showToast(t('shop_finished', { total: money(data.amount) }), 2600), 150);
    } catch (err) {
      console.error('[Lista de compras] erro ao finalizar:', err);
      hideLoading();
      snack(t('shop_save_error'));
    } finally {
      finishing = false;
    }
  }

  // ============================================================
  // SCANNER: câmera + leitura por IA
  // ============================================================
  let stream = null;
  let reading = false;

  const scannerConfigured = () => /^https:\/\//.test(SCANNER_API_URL) && !/SEU-SUBDOMINIO/.test(SCANNER_API_URL);

  function scanError(code) { const e = new Error(code); e.code = code; return e; }

  // Envia a foto ao Worker, que consulta a IA e devolve descrição + preços lidos
  async function callScanner(image) {
    return callWorker('/scan', { image }, SCANNER_TIMEOUT_MS);
  }

  async function callWorker(route, payload, timeoutMs) {
    if (!scannerConfigured()) throw scanError('not_configured');
    if (navigator.onLine === false) throw scanError('offline');
    const user = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth().currentUser : null;
    if (!user) throw scanError('unauthorized');
    const token = await user.getIdToken();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(`${SCANNER_API_URL}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw scanError(data.error || `http_${res.status}`);
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw scanError('timeout');
      if (err && err.code) throw err;
      throw scanError(navigator.onLine === false ? 'offline' : 'network');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function scanErrorNote(err) {
    switch (err && err.code) {
      case 'not_configured': return t('shop_ai_not_configured');
      case 'offline': return t('shop_ai_offline');
      case 'unauthorized': return t('shop_ai_unauthorized');
      case 'rate_limited': return t('shop_ai_rate');
      case 'image_too_large': return t('shop_ai_too_large');
      default: return t('shop_ai_failed');
    }
  }

  async function openScanner() {
    start();
    renderBadges();
    hideSheet();
    setBusy(false);
    const scannerWasOpen = !$id('modal-scanner').classList.contains('hidden');
    open('modal-scanner');
    if (!scannerWasOpen && !$id('modal-scanner').classList.contains('hidden')) {
      scannerHistoryEntry = pushShoppingHistory('scanner');
    }
    await startCamera();
  }

  // reason: chave i18n com o motivo (mostrado ao usuário)
  function showFallback(on, reason) {
    const sc = document.querySelector('#modal-scanner .scanner');
    sc?.classList.toggle('no-live', on);
    $id('scanner-fallback').classList.toggle('hidden', !on);
    const r = $id('scanner-fallback-reason');
    if (r) r.textContent = on && reason ? t(reason) : '';
  }

  // Traduz o erro do getUserMedia num motivo compreensível
  function cameraErrorReason(err) {
    switch (err && err.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
      case 'SecurityError': return 'shop_cam_err_denied';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
      case 'OverconstrainedError': return 'shop_cam_err_notfound';
      case 'NotReadableError':
      case 'TrackStartError':
      case 'AbortError': return 'shop_cam_err_busy';
      default: return 'shop_cam_err_generic';
    }
  }

  async function startCamera() {
    stopCamera();
    if (!window.isSecureContext) { showFallback(true, 'shop_cam_err_https'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showFallback(true, 'shop_cam_err_unsupported'); return; }
    try {
      let s;
      try {
        s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false
        });
      } catch (e1) {
        // Alguns aparelhos/WebViews recusam as preferências: tenta a câmera "simples"
        if (e1 && (e1.name === 'OverconstrainedError' || e1.name === 'NotFoundError' || e1.name === 'NotReadableError')) {
          s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else throw e1;
      }
      // O usuário pode ter fechado o scanner enquanto a permissão era pedida
      if ($id('modal-scanner').classList.contains('hidden')) { s.getTracks().forEach(tr => tr.stop()); return; }
      stream = s;
      const v = $id('scanner-video');
      v.srcObject = stream;
      await v.play().catch(() => { });
      showFallback(false);
      // Foco contínuo, quando o aparelho permite
      const track = stream.getVideoTracks()[0];
      const caps = track && track.getCapabilities ? track.getCapabilities() : null;
      if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => { });
      }
    } catch (err) {
      console.warn('[Lista de compras] câmera ao vivo indisponível:', err && err.name, err && err.message);
      showFallback(true, cameraErrorReason(err));
    }
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach(tr => tr.stop());
    stream = null;
    const v = $id('scanner-video');
    if (v) v.srcObject = null;
  }

  function setBusy(on, text) {
    $id('scanner-busy')?.classList.toggle('hidden', !on);
    const preview = $id('scanner-capture-preview');
    const showPreview = !!(on && preview?.getAttribute('src'));
    preview?.classList.toggle('hidden', !showPreview);
    $id('scanner-stage')?.classList.toggle('capturing', showPreview);
    if (text) setBusyText(text);
    $id('btn-scanner-shoot')?.toggleAttribute('disabled', !!on);
  }
  function setBusyText(text) { const el = $id('scanner-busy-text'); if (el) el.textContent = text; }

  // Recorta a área da moldura (considerando o object-fit: cover do vídeo)
  function captureFrame() {
    const v = $id('scanner-video');
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const vr = v.getBoundingClientRect();
    const fr = $id('scanner-frame').getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh);
    const ox = (vr.width - vw * scale) / 2;
    const oy = (vr.height - vh * scale) / 2;
    let sx = (fr.left - vr.left - ox) / scale;
    let sy = (fr.top - vr.top - oy) / scale;
    let sw = fr.width / scale;
    let sh = fr.height / scale;
    // Margem de 12% em volta da moldura: a IA aproveita o contexto
    const mx = sw * 0.12, my = sh * 0.12;
    sx -= mx; sy -= my; sw += mx * 2; sh += my * 2;
    sx = Math.max(0, sx); sy = Math.max(0, sy);
    sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
    return prepareImage(v, sx, sy, sw, sh, 1280);
  }

  // Recorta/redimensiona mantendo as cores (lado maior até maxSide)
  function prepareImage(src, sx, sy, sw, sh, maxSide) {
    const k = Math.min(1.6, maxSide / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(32, Math.round(sw * k));
    c.height = Math.max(32, Math.round(sh * k));
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  async function shoot() {
    if (reading) return;
    const canvas = captureFrame();
    if (!canvas) return;
    click();
    flash();
    await runAI(canvas);
  }

  function flash() {
    const st = $id('scanner-stage');
    st.classList.remove('flash');
    void st.offsetWidth;
    st.classList.add('flash');
  }

  async function onFilePicked(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || reading) return;
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = url;
      });
      const canvas = prepareImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 1600);
      await runAI(canvas);
    } catch (err) {
      console.error('[Lista de compras] erro ao ler a foto:', err);
      openSheet({}, null, t('shop_ai_failed'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function runAI(canvas) {
    reading = true;
    let image = null;
    try { image = canvas.toDataURL('image/jpeg', 0.82); } catch (e) { /* ignore */ }
    const preview = $id('scanner-capture-preview');
    if (preview && image) preview.src = image;
    setBusy(true, t('shop_ai_reading'));
    try {
      if (!image) throw scanError('bad_image');
      const r = await callScanner(image);
      if ($id('modal-scanner').classList.contains('hidden')) return;
      const options = priceOptions(r);
      const desc = typeof r.description === 'string' ? r.description.trim() : '';
      let note;
      if (options.length > 1) note = t('shop_ai_choose', { n: options.length });
      else if (options.length === 1) note = desc ? t('shop_ai_ok') : t('shop_ai_no_desc');
      else note = desc ? t('shop_ai_no_price') : t('shop_ai_nothing');
      openSheet({
        desc,
        price: options.length === 1 ? options[0].value : null,
        unit: options.length === 1 ? options[0].unit : (r.soldByWeight ? 'kg' : 'un'),
        minQty: options.length === 1 ? options[0].minQty : null,
        options: options.length > 1 ? options : null
      }, image, note);
    } catch (err) {
      console.error('[Lista de compras] erro na leitura por IA:', err && err.code, err);
      if (!$id('modal-scanner').classList.contains('hidden')) {
        openSheet({}, image, scanErrorNote(err));
      }
    } finally {
      reading = false;
      setBusy(false);
    }
  }

  // Monta as opções de preço que o usuário pode escolher.
  // A IA só devolve preços com evidência na foto (o Worker descarta o resto).
  function priceOptions(r) {
    const all = (Array.isArray(r && r.prices) ? r.prices : [])
      .filter(x => x && Number(x.value) > 0)
      .map(x => ({
        value: round2(x.value),
        kind: x.kind || 'regular',
        label: String(x.label || '').trim() || t(`shop_kind_${x.kind || 'regular'}`),
        minQty: Number.isInteger(x.minQty) && x.minQty > 1 ? x.minQty : null,
        unit: (x.kind === 'per_kg' || (r.soldByWeight && x.kind !== 'reference')) ? 'kg' : 'un'
      }));
    // Preço "de referência" (R$/kg de produto embalado) só entra se não houver outro
    const payable = all.filter(x => x.kind !== 'reference');
    const list = payable.length ? payable : all.map(x => ({ ...x, unit: 'kg' }));
    // Mesmo valor repetido: fica uma opção só
    const seen = new Set();
    return list.filter(x => {
      const k = `${x.value.toFixed(2)}|${x.unit}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  // ---------- conferência (painel sobre a câmera) ----------
  function openSheet(r, thumb, note) {
    const sheet = $id('scanner-sheet');
    const wasHidden = sheet.classList.contains('hidden');
    const img = $id('scanner-thumb');
    if (thumb) { img.src = thumb; img.classList.remove('hidden'); } else img.classList.add('hidden');
    $id('scanner-ocr-note').textContent = note || '';
    // Produto já conhecido: completa só a DESCRIÇÃO/unidade; nunca inventa preço quando a IA
    // achou mais de um (o usuário escolhe) ou nenhum (o usuário digita)
    const h = r.desc ? historyMatch(r.desc) : null;
    setFormValues('sc', {
      desc: r.desc || '',
      unitPrice: r.price != null ? r.price : '',
      qty: r.minQty || 1,
      unit: r.unit || (h && h.unit) || 'un'
    });
    renderPriceOptions(r.options || null);
    scannerKeyboardPinned = true;
    scannerKeyboardBaselineHeight = Math.max(window.innerHeight, window.visualViewport?.height || 0);
    const descInput = $id('sc-desc');
    descInput?.setAttribute('inputmode', 'text');
    sheet.classList.remove('hidden');
    if (wasHidden && !scannerSheetHistoryEntry) {
      scannerSheetHistoryEntry = pushShoppingHistory('scanner-product');
    }
    document.querySelector('#modal-scanner .scanner').classList.add('sheet-open');
    // Mantém a descrição editável e abre o teclado enquanto a conferência estiver aberta.
    setTimeout(() => {
      if (scannerKeyboardPinned && !sheet.classList.contains('hidden')) {
        descInput?.focus({ preventScroll: true });
        try { window.navigator.virtualKeyboard?.show(); } catch (error) { /* navegador sem suporte */ }
        descInput?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }, 250);
  }

  // Lista de preços encontrados para o mesmo produto: o usuário precisa escolher um
  function renderPriceOptions(options) {
    let box = $id('scanner-price-options');
    if (!box) {
      box = document.createElement('div');
      box.id = 'scanner-price-options';
      box.className = 'price-options';
      const form = $id('scanner-form');
      form.parentNode.insertBefore(box, form);
      box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-price]');
        if (!b) return;
        click();
        box.querySelectorAll('[data-price]').forEach(x => x.classList.toggle('active', x === b));
        $id('sc-price').value = b.dataset.price;
        setUnit('sc', b.dataset.unit || 'un');
        const minQty = Number(b.dataset.min || 0);
        const qty = $id('sc-qty');
        if (minQty > 1 && (parseFloat(qty.value) || 0) < minQty) qty.value = String(minQty);
        $id('sc-error').classList.add('hidden');
        updateSubtotal('sc');
      });
    }
    box.dataset.required = options ? '1' : '';
    if (!options) { box.innerHTML = ''; box.classList.add('hidden'); return; }
    box.innerHTML = `<div class="price-options-title">${esc(t('shop_ai_choose_title'))}</div>` +
      options.map(o => `
        <button type="button" class="price-option" data-price="${o.value}" data-unit="${o.unit}" data-min="${o.minQty || ''}">
          <strong>${money(o.value)}${o.unit === 'kg' ? ' /kg' : ''}</strong>
          <span>${esc(o.label)}${o.minQty ? ` · ${esc(t('shop_kind_min', { n: o.minQty }))}` : ''}</span>
        </button>`).join('');
    box.classList.remove('hidden');
  }

  function hideSheet(fromHistory = false) {
    const wasOpen = !$id('scanner-sheet')?.classList.contains('hidden');
    scannerKeyboardPinned = false;
    if ($id('scanner-price-options')) renderPriceOptions(null);
    $id('scanner-sheet')?.classList.add('hidden');
    document.querySelector('#modal-scanner .scanner')?.classList.remove('sheet-open');
    try { window.navigator.virtualKeyboard?.hide(); } catch (error) { /* navegador sem suporte */ }
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (wasOpen && scannerSheetHistoryEntry) {
      scannerSheetHistoryEntry = false;
      if (!fromHistory) {
        skipNextShoppingPop = true;
        history.back();
      }
    }
  }

  function onScannerFormSubmit(e) {
    e.preventDefault();
    const box = $id('scanner-price-options');
    if (box && box.dataset.required === '1' && !box.querySelector('.active') && !$id('sc-price').value) {
      const err = $id('sc-error');
      err.textContent = t('shop_err_choose_price');
      err.classList.remove('hidden');
      return;
    }
    const v = validate('sc');
    if (!v) return;
    click();
    addItem(v);
    hideSheet(); // volta direto para a câmera, pronta para o próximo
  }

  function closeScanner(fromHistory = false) {
    const historySteps = (scannerSheetHistoryEntry ? 1 : 0) + (scannerHistoryEntry ? 1 : 0);
    scannerSheetHistoryEntry = false;
    scannerHistoryEntry = false;
    hideSheet(true);
    closeModal('modal-scanner');
    stopCamera();
    if (!fromHistory && historySteps) {
      if (cartHistoryEntry) {
        skipNextShoppingPop = true;
        history.go(-historySteps);
      } else {
        cartHistoryEntry = true;
        replaceShoppingHistory('cart');
      }
    }
    openCart();
  }

  function handleShoppingBack() {
    if (skipNextShoppingPop) {
      skipNextShoppingPop = false;
      return;
    }

    if (cartCloseConfirmationActive && !$id('modal-confirm').classList.contains('hidden')) {
      cartCloseConfirmationActive = false;
      cartConfirmationHistoryEntry = false;
      closeModal('modal-confirm');
      cartHistoryEntry = false;
      openCart();
      return;
    }

    if (!$id('modal-scanner').classList.contains('hidden')) {
      if (!$id('scanner-sheet').classList.contains('hidden')) {
        hideSheet(true);
        return;
      }
      if (scannerHistoryEntry) {
        scannerHistoryEntry = false;
        closeScanner(true);
      }
      return;
    }

    if (!$id('modal-cart').classList.contains('hidden') && cartHistoryEntry) {
      cartHistoryEntry = false;
      confirmCloseCart();
    }
  }

  // ============================================================
  // CONFERIR COMPRA: fotos da nota fiscal × produtos lançados
  // A IA lê a nota e diz qual linha é qual produto (pelo significado; descrição
  // diferente é normal e NÃO é divergência). As divergências são calculadas aqui:
  // quantidade, preço, produto lançado que não está na nota e item da nota não lançado.
  // ============================================================
  const CHECK_MAX_PHOTOS = 4;
  const CHECK_TIMEOUT_MS = 90000;
  const K = { photos: [], result: null, busy: false, error: '', ignored: new Set(), diffs: [] };

  function openCheck() {
    if (!cartCount()) return;
    click();
    K.photos = []; K.result = null; K.error = ''; K.ignored = new Set(); K.diffs = [];
    renderCheck();
    open('modal-cart-check');
  }

  function closeCheck() {
    closeModal('modal-cart-check');
    if (purchaseEditSession) {
      // Compra já lançada: volta ao carrinho, onde o botão Salvar grava as correções
      openCart();
      if (K.result) snack(t('shop_check_save_hint'));
    } else if (cartCount()) openFinish();
    else openCart();
  }

  async function fileToReceiptImage(f) {
    const url = URL.createObjectURL(f);
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = url;
      });
      const canvas = prepareImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 2400);
      // Cada foto vai num pedido próprio: pode ter mais qualidade (limite ~3,9 MB por foto)
      let data = canvas.toDataURL('image/jpeg', 0.85);
      if (data.length > 2500000) data = canvas.toDataURL('image/jpeg', 0.7);
      if (data.length > 2500000) data = canvas.toDataURL('image/jpeg', 0.55);
      return data;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function addCheckPhotos(files) {
    const list = Array.from(files || []);
    for (const f of list) {
      if (K.photos.length >= CHECK_MAX_PHOTOS) { snack(t('shop_check_max', { n: CHECK_MAX_PHOTOS })); break; }
      try { K.photos.push(await fileToReceiptImage(f)); } catch (e) { snack(t('shop_check_photo_err')); }
    }
    K.result = null; K.error = '';
    renderCheck();
  }

  function checkErrorNote(err) {
    switch (err && err.code) {
      case 'not_configured': case 'offline': case 'unauthorized': case 'rate_limited': case 'image_too_large':
        return scanErrorNote(err);
      default: return t('shop_check_failed');
    }
  }

  async function runCheck() {
    if (K.busy || !K.photos.length) return;
    click();
    K.busy = true; K.error = '';
    renderCheck();
    try {
      // Uma foto por pedido, em paralelo: cada leitura fica menor e mais precisa
      const settled = await Promise.allSettled(K.photos.map(image =>
        callWorker('/receipt', { images: [image] }, CHECK_TIMEOUT_MS)));
      const parts = [];
      let failed = 0;
      let firstErr = null;
      settled.forEach(s => {
        if (s.status === 'fulfilled') {
          (s.value.parts || []).forEach(p => parts.push(p));
          failed += +s.value.failed || 0;
        } else {
          failed++;
          firstErr = firstErr || s.reason;
        }
      });
      console.info('[Conferir compra] leitura por foto:', parts.map(p => p.debug), 'fotos com falha:', failed);
      if (!parts.length) throw firstErr || scanError('ai_failed');
      const merged = mergeReceiptParts(parts);
      if (merged.lines.length) {
        setCheckBusyText(t('shop_check_matching'));
        await linkReceiptLines(merged.lines, itemsArr());
      }
      if (!merged.lines.length) {
        K.error = t(parts.every(p => p.notReceipt) ? 'shop_check_not_receipt' : 'shop_check_nothing');
      } else {
        K.result = { lines: merged.lines.map((l, n) => ({ ...l, n })), total: merged.total, unreadable: merged.unreadable, failed, truncated: merged.truncated };
        K.ignored = new Set();
      }
    } catch (err) {
      console.error('[Lista de compras] erro ao conferir a nota:', err);
      K.error = checkErrorNote(err);
    } finally {
      K.busy = false;
      renderCheck();
    }
  }

  // ---------- juntar as fotos da nota (trechos repetidos entre fotos contam uma vez) ----------
  function receiptLineKey(l) {
    const code = (String(l.evidence || '').match(/^\d{3,14}/) || [''])[0];
    const name = normDesc(l.desc).replace(/[^a-z]/g, '').slice(0, 10);
    return `${code || name}|${Math.round((+l.total || 0) * 100)}`;
  }

  // Melhor encaixe de B sobre A: B[i] corresponde a A[i + d]
  function bestOverlap(A, B) {
    let best = null;
    for (let d = -(B.length - 1); d <= A.length - 1; d++) {
      const from = Math.max(0, -d);
      const to = Math.min(B.length, A.length - d);
      let ov = 0, m = 0;
      for (let i = from; i < to; i++) { ov++; if (A[i + d].key === B[i].key) m++; }
      if (m >= 3 && m / ov >= 0.6 && (!best || m > best.m || (m === best.m && ov < best.ov))) best = { d, m, ov };
    }
    return best;
  }

  function mergeReceiptParts(parts) {
    const seqs = parts
      .filter(p => Array.isArray(p.lines) && p.lines.length)
      .map(p => p.lines.map(l => ({ ...l, key: receiptLineKey(l) })))
      .sort((a, b) => b.length - a.length);
    let merged = seqs.shift() || [];
    while (seqs.length) {
      let choice = null;
      seqs.forEach((B, idx) => {
        const o = bestOverlap(merged, B);
        if (o && (!choice || o.m > choice.o.m)) choice = { idx, o };
      });
      // Foto sem trecho em comum com as outras: entra inteira
      if (!choice) { merged = merged.concat(seqs.shift()); continue; }
      const B = seqs.splice(choice.idx, 1)[0];
      const d = choice.o.d;
      for (let i = Math.max(0, -d); i < Math.min(B.length, merged.length - d); i++) {
        const a = merged[i + d], b = B[i];
        if (a.key !== b.key) continue;
        if (!a.verified && b.verified) Object.assign(a, b, { match: a.match || b.match });
        else if (!a.match && b.match) a.match = b.match;
      }
      merged = [...(d < 0 ? B.slice(0, -d) : []), ...merged, ...B.slice(Math.max(0, merged.length - d))];
    }
    const total = (parts.find(p => p.total != null) || {}).total;
    return {
      lines: merged.map(({ key, ...l }) => l),
      total: total != null ? +total : null,
      unreadable: Math.max(0, ...parts.map(p => +p.unreadable || 0)),
      truncated: parts.filter(p => p.truncated).length
    };
  }

  // Quantidade, valor pago e preço unitário de uma ou mais linhas da nota (mesmo produto)
  function receiptFigures(ls) {
    const qty = round3(ls.reduce((s, l) => s + (+l.qty || 0), 0));
    const paid = round2(ls.reduce((s, l) => s + (+l.total || 0) - (+l.discount || 0), 0));
    const discount = round2(ls.reduce((s, l) => s + (+l.discount || 0), 0));
    const unit = ls.some(l => l.unit === 'kg') ? 'kg' : 'un';
    const one = ls.length === 1 ? ls[0] : null;
    const printed = one && !one.discount && one.unitPrice && Math.abs(round2(one.unitPrice * one.qty) - one.total) <= 0.02 ? +one.unitPrice : null;
    const unitPrice = printed || (qty > 0 ? round2(paid / qty) : 0);
    const verified = ls.every(l => l.verified !== false);
    return { qty, paid, discount, unit, unitPrice, verified, desc: ls.map(l => l.desc).join(' + ') };
  }

  // ---------- ligar itens da nota aos produtos lançados ----------
  // Abreviações comuns em cupons fiscais (usado quando a IA não liga um item)
  const RECEIPT_ABBR = {
    lte: 'leite', cond: 'condensado', lv: 'longa vida', int: 'integral', desn: 'desnatado', fer: 'fermentado',
    sab: 'sabonete sabao', beb: 'bebida', lac: 'lactea', refr: 'refrigerante', ref: 'refrigerante', iog: 'iogurte',
    qjo: 'queijo', muss: 'mussarela', parm: 'parmesao', ral: 'ralado', cr: 'creme', dent: 'dental',
    far: 'farinha', faro: 'farofa', az: 'azeite', vde: 'verde', mac: 'macarrao', inst: 'instantaneo',
    desod: 'desodorante', amac: 'amaciante', limp: 'limpador', desinf: 'desinfetante', ag: 'agua',
    sanit: 'sanitaria', hig: 'higienico', toal: 'toalha', pap: 'papel', alum: 'aluminio', mant: 'manteiga',
    marg: 'margarina', req: 'requeijao', bat: 'batata', tor: 'torrada', mol: 'molho', ferm: 'fermento',
    nect: 'nectar suco', espon: 'esponja', det: 'detergente', bicarb: 'bicarbonato', inset: 'inseticida',
    fgo: 'frango', tilap: 'tilapia', fatiad: 'fatiado', cong: 'congelado', franc: 'frances', p: 'papel'
  };
  const MATCH_STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'sem', 'para', 'e', 'em', 'tipo']);
  const listTokens = (s) => normDesc(s).split(' ')
    .filter(w => w.length >= 3 && !MATCH_STOP.has(w) && !/^\d/.test(w))
    .map(w => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
  // Abreviações de duas palavras que mudam o sentido (antes das de uma palavra)
  const RECEIPT_PAIRS = [
    [/\baz vde\b/g, 'azeitona verde'], [/\baz pta\b/g, 'azeitona preta'], [/\bp hig\b/g, 'papel higienico'],
    [/\btoal pap\b/g, 'papel toalha'], [/\bag sanit\b/g, 'agua sanitaria'], [/\bcr dent\b/g, 'creme dental'],
    [/\bcr lte\b/g, 'creme de leite'], [/\blava roupa\b/g, 'lava roupa sabao liquido'], [/\bpao franc\b/g, 'pao frances']
  ];
  const receiptTokens = (s) => {
    const out = [];
    let text = normDesc(s);
    RECEIPT_PAIRS.forEach(([re, full]) => { text = text.replace(re, full); });
    text.split(' ').forEach(w => {
      if (!w || /^\d/.test(w)) return;
      out.push(w);
      if (RECEIPT_ABBR[w]) RECEIPT_ABBR[w].split(' ').forEach(x => out.push(x));
    });
    return out;
  };
  const tokenHit = (t, words) => words.some(w => w === t ||
    (Math.min(w.length, t.length) >= 3 && (w.startsWith(t) || t.startsWith(w))));

  // Produto da lista cujo nome inteiro aparece no item da nota (o mais específico ganha)
  function localMatch(desc, items, minTokens) {
    const words = receiptTokens(desc);
    let best = null;
    items.forEach(it => {
      const toks = listTokens(it.desc);
      if (toks.length < minTokens || !toks.every(t => tokenHit(t, words))) return;
      if (!best || toks.length > best.n) best = { id: it.id, n: toks.length, tie: false };
      else if (toks.length === best.n) best.tie = true;
    });
    return best && !best.tie ? best.id : null;
  }

  // A IA liga as descrições (uma vez cada) aos produtos; o dicionário local completa o que faltar
  async function linkReceiptLines(lines, items) {
    const uniq = [];
    const index = new Map();
    lines.forEach(l => {
      const k = normDesc(l.desc);
      if (!index.has(k)) { index.set(k, uniq.length); uniq.push(l.desc); }
    });
    let ai = null;
    try {
      const r = await callWorker('/match', { lines: uniq, items: items.map(i => ({ id: i.id, desc: i.desc, unit: i.unit || 'un' })) }, 45000);
      if (Array.isArray(r.matches)) ai = r.matches;
    } catch (err) {
      console.warn('[Conferir compra] ligação pela IA falhou; usando só o dicionário local:', err);
    }
    const ids = new Set(items.map(i => i.id));
    const byDesc = uniq.map((desc, n) => {
      const fromAi = ai && ids.has(ai[n]) ? ai[n] : null;
      // Sem IA: aceita nome com 1+ palavra; com IA dizendo "nenhum": só nomes bem específicos (2+ palavras)
      return fromAi || localMatch(desc, items, ai ? 2 : 1);
    });
    lines.forEach(l => { l.match = byDesc[index.get(normDesc(l.desc))] || null; });
  }

  // ---------- divergências ----------
  // Só interessa ao usuário: (1) item da nota que ele não lançou (produto inteiro ou unidades
  // a mais) e (2) preço diferente do lançado. Descrição diferente nunca é divergência, e
  // produto lançado que não aparece na nota não é avisado.
  function computeCheck() {
    const R = K.result;
    const items = itemsArr();
    const byId = new Map(items.map(i => [i.id, i]));
    const groups = new Map();
    const extraGroups = new Map();
    R.lines.forEach(l => {
      if (l.match && byId.has(l.match)) {
        if (!groups.has(l.match)) groups.set(l.match, []);
        groups.get(l.match).push(l);
      } else {
        const r1 = receiptFigures([l]);
        const k = `${normDesc(l.desc)}|${r1.unit}|${r1.unitPrice}`;
        if (!extraGroups.has(k)) extraGroups.set(k, []);
        extraGroups.get(k).push(l);
      }
    });
    const all = [];
    const ok = [];
    items.forEach(it => {
      const ls = groups.get(it.id);
      if (!ls) return; // lançado mas não está na nota: não avisa
      const r = receiptFigures(ls);
      const unit = it.unit || 'un';
      const sameUnit = r.unit === unit;
      let priceDiff, moreQty;
      if (sameUnit) {
        // centavos de arredondamento em produto pesado não contam
        priceDiff = Math.abs(r.unitPrice - round2(it.unitPrice)) >= 0.01 &&
          Math.abs(round2((+it.unitPrice || 0) * r.qty) - r.paid) > 0.02;
        moreQty = r.qty - (+it.qty || 0) > 0.0005;
      } else {
        // lançou por unidade e a nota cobrou por kg (ou o contrário): compara o valor pago
        priceDiff = Math.abs(lineTotal(it) - r.paid) > 0.02;
        moreQty = false;
      }
      if (priceDiff || moreQty) all.push({ key: 'item:' + it.id, type: 'diff', item: it, r, priceDiff, moreQty, sameUnit });
      else ok.push({ item: it, r });
    });
    extraGroups.forEach((ls, k) => all.push({ key: 'extra:' + k, type: 'extra', lines: ls, line: ls[0], r: receiptFigures(ls) }));
    const diffs = all.filter(d => !K.ignored.has(d.key));
    return { diffs, ok, ignored: all.length - diffs.length };
  }

  const niceDesc = (s) => String(s || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()).slice(0, 60);

  function fixDiff(d) {
    if (d.type === 'extra') {
      const id = addItem({ desc: niceDesc(d.line.desc), unitPrice: d.r.unitPrice, qty: d.r.qty, unit: d.r.unit });
      if (id) d.lines.forEach(l => { l.match = id; });
      return;
    }
    const patch = {};
    if (!d.sameUnit) Object.assign(patch, { qty: d.r.qty, unit: d.r.unit, unitPrice: d.r.unitPrice });
    else {
      if (d.priceDiff) patch.unitPrice = d.r.unitPrice;
      if (d.moreQty) patch.qty = d.r.qty;
    }
    updateItem(d.item.id, patch);
  }

  function qtyPrice(qty, unit, price) {
    return `${fmtQty(qty, unit)} ${esc(unit)} × ${money(price)}`;
  }

  function checkCard(d) {
    let tag, cls, title, sub, compare, action;
    if (d.type === 'extra') {
      tag = t('shop_check_tag_extra'); cls = 'extra';
      title = esc(niceDesc(d.line.desc));
      sub = esc(t('shop_check_extra_hint'));
      compare = `<div class="check-compare"><div class="is-receipt"><span>${esc(t('shop_check_on_receipt'))}</span><strong>${qtyPrice(d.r.qty, d.r.unit, d.r.unitPrice)}</strong><em>${money(d.r.paid)}</em></div></div>`;
      action = t('shop_check_add');
    } else {
      const unit = d.item.unit || 'un';
      cls = 'diff';
      tag = t(d.priceDiff && d.moreQty ? 'shop_check_tag_both' : d.priceDiff ? 'shop_check_tag_price' : 'shop_check_tag_qty');
      title = esc(d.item.desc);
      const missingQty = d.moreQty ? round3(d.r.qty - (+d.item.qty || 0)) : 0;
      sub = esc(t('shop_check_as', { desc: d.r.desc })) +
        (d.moreQty ? `<br><b>${esc(t('shop_check_more_qty', { n: fmtQty(missingQty, unit), unit }))}</b>` : '');
      const disc = d.r.discount > 0 ? `<small>${esc(t('shop_check_discount', { v: money(d.r.discount) }))}</small>` : '';
      compare = `<div class="check-compare">
          <div><span>${esc(t('shop_check_on_list'))}</span><strong>${qtyPrice(d.item.qty, unit, d.item.unitPrice)}</strong><em>${money(lineTotal(d.item))}</em></div>
          <div class="is-receipt"><span>${esc(t('shop_check_on_receipt'))}</span><strong>${qtyPrice(d.r.qty, d.r.unit, d.r.unitPrice)}</strong><em>${money(d.r.paid)}</em>${disc}</div>
        </div>`;
      action = t(d.priceDiff && d.moreQty ? 'shop_check_use_receipt' : d.priceDiff ? 'shop_check_use_price' : 'shop_check_use_qty');
    }
    return `<div class="check-card check-card-${cls}">
        <span class="check-tag">${esc(tag)}</span>
        <div class="check-card-title">${title}</div>
        <div class="check-card-sub">${sub}</div>
        ${compare}
        ${d.r && d.r.verified === false ? `<div class="check-unverified"><span class="material-symbols-outlined">visibility</span>${esc(t('shop_check_unverified'))}</div>` : ''}
        <div class="check-card-actions">
          <button type="button" class="btn btn-ghost" data-ignore="${esc(d.key)}">${esc(t('shop_check_ignore'))}</button>
          <button type="button" class="btn btn-primary" data-fix="${esc(d.key)}">${esc(action)}</button>
        </div>
      </div>`;
  }

  function setCheckBusyText(text) { const el = $id('check-busy-text'); if (el) el.textContent = text; }

  function renderCheck() {
    const body = $id('cart-check-body');
    if (!body) return;
    if (K.busy) {
      body.innerHTML = `<div class="check-busy"><div class="check-spinner"></div><strong id="check-busy-text">${esc(t('shop_check_reading'))}</strong><span>${esc(t('shop_check_reading_hint'))}</span></div>`;
      return;
    }
    if (!K.result) {
      const n = K.photos.length;
      body.innerHTML = `
        <p class="shop-hint check-intro">${esc(t('shop_check_intro'))}</p>
        <div class="check-photos">
          ${K.photos.map((p, i) => `<div class="check-photo"><img src="${p}" alt=""><button type="button" class="check-photo-del" data-del="${i}" aria-label="${esc(t('shop_check_remove_photo'))}"><span class="material-symbols-outlined">close</span></button><span class="check-photo-n">${i + 1}</span></div>`).join('')}
          ${n < CHECK_MAX_PHOTOS ? `
            <button type="button" class="check-photo-add" data-act="camera"><span class="material-symbols-outlined">photo_camera</span><span>${esc(t('shop_check_take'))}</span></button>
            <button type="button" class="check-photo-add" data-act="gallery"><span class="material-symbols-outlined">photo_library</span><span>${esc(t('shop_check_gallery'))}</span></button>` : ''}
        </div>
        <p class="check-count">${esc(t('shop_check_count', { n, max: CHECK_MAX_PHOTOS }))}</p>
        ${K.error ? `<div class="check-alert check-alert-error"><span class="material-symbols-outlined">error</span><span>${esc(K.error)}</span></div>` : ''}
        <button type="button" class="btn btn-primary shop-submit" data-act="run" ${n ? '' : 'disabled'}>
          <span class="material-symbols-outlined">fact_check</span><span>${esc(t('shop_check_run'))}</span>
        </button>`;
      return;
    }

    const R = K.result;
    const { diffs, ok, ignored } = computeCheck();
    K.diffs = diffs;
    const listTotal = cartTotal();
    const readSum = round2(R.lines.reduce((s, l) => s + (+l.total || 0) - (+l.discount || 0), 0));
    const notes = [];
    if (R.truncated > 0) notes.push(t('shop_check_truncated'));
    if (R.failed > 0) notes.push(t(R.failed === 1 ? 'shop_check_photo_failed_one' : 'shop_check_photo_failed_many', { n: R.failed }));
    if (R.unreadable > 0) notes.push(t(R.unreadable === 1 ? 'shop_check_unreadable_one' : 'shop_check_unreadable_many', { n: R.unreadable }));
    if (R.total != null && Math.abs(readSum - R.total) > 0.05) notes.push(t('shop_check_sum_warn', { sum: money(readSum) }));
    else if (!diffs.length && R.total != null && Math.abs(listTotal - R.total) > 0.02) notes.push(t('shop_check_total_diff'));
    if (ignored) notes.push(t('shop_check_ignored', { n: ignored }));

    body.innerHTML = `
      <div class="check-summary ${diffs.length ? 'has-diffs' : 'all-ok'}">
        <span class="material-symbols-outlined">${diffs.length ? 'report' : 'verified'}</span>
        <strong>${esc(diffs.length ? t(diffs.length === 1 ? 'shop_check_found_one' : 'shop_check_found_many', { n: diffs.length }) : t('shop_check_all_ok'))}</strong>
      </div>
      <div class="check-totals">
        <div><span>${esc(t('shop_check_receipt_total'))}</span><strong>${R.total != null ? money(R.total) : '—'}</strong></div>
        <div><span>${esc(t('shop_check_list_total'))}</span><strong>${money(listTotal)}</strong></div>
      </div>
      ${notes.map(n => `<div class="check-alert"><span class="material-symbols-outlined">info</span><span>${esc(n)}</span></div>`).join('')}
      ${diffs.length > 1 ? `<button type="button" class="btn btn-primary check-fix-all" data-act="fixall"><span class="material-symbols-outlined">done_all</span><span>${esc(t('shop_check_fix_all'))}</span></button>` : ''}
      <div class="check-list">${diffs.map(checkCard).join('')}</div>
      ${ok.length ? `<details class="check-ok"${diffs.length ? '' : ' open'}>
        <summary>${esc(t('shop_check_ok', { n: ok.length }))}</summary>
        ${ok.map(o => `<div class="check-ok-row">
            <span class="material-symbols-outlined">check_circle</span>
            <div><strong>${esc(o.item.desc)}</strong><small>${esc(o.r.desc)}</small></div>
            <em>${money(lineTotal(o.item))}</em>
          </div>`).join('')}
      </details>` : ''}
      <div class="shop-actions">
        <button type="button" class="btn btn-outline" data-act="restart"><span class="material-symbols-outlined">restart_alt</span><span>${esc(t('shop_check_restart'))}</span></button>
        <button type="button" class="btn btn-primary" style="flex:1 1 auto" data-act="done"><span class="material-symbols-outlined">check</span><span>${esc(t('shop_check_done'))}</span></button>
      </div>`;
  }

  function onCheckClick(e) {
    const del = e.target.closest('[data-del]');
    if (del) { click(); K.photos.splice(+del.dataset.del, 1); K.error = ''; renderCheck(); return; }
    const fix = e.target.closest('[data-fix]');
    if (fix) {
      const d = K.diffs.find(x => x.key === fix.dataset.fix);
      if (d) { click(); fixDiff(d); renderCheck(); }
      return;
    }
    const ign = e.target.closest('[data-ignore]');
    if (ign) { click(); K.ignored.add(ign.dataset.ignore); renderCheck(); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'camera': click(); $id('cart-check-camera').click(); break;
      case 'gallery': click(); $id('cart-check-gallery').click(); break;
      case 'run': runCheck(); break;
      case 'fixall':
        click();
        K.diffs.slice().forEach(fixDiff);
        renderCheck();
        snack(t('shop_check_fixed'));
        break;
      case 'restart': click(); K.result = null; K.error = ''; K.photos = []; K.ignored = new Set(); renderCheck(); break;
      case 'done': click(); closeCheck(); break;
    }
  }

  // ============================================================
  // INICIALIZAÇÃO
  // ============================================================
  function init() {
    if (!$id('modal-cart')) return;

    const scannerModal = $id('modal-scanner');
    const scanner = scannerModal?.querySelector('.scanner');
    let scannerLastFocusedInput = null;
    let scannerKeyboardWasVisible = false;
    let scannerKeyboardReopenPending = false;
    const requestScannerKeyboard = () => {
      const input = scannerLastFocusedInput || $id('sc-desc');
      if (!input || !scannerKeyboardPinned || $id('scanner-sheet').classList.contains('hidden')) return;
      input.focus({ preventScroll: true });
      try { window.navigator.virtualKeyboard?.show(); } catch (error) { /* navegador sem suporte */ }
    };
    const updateScannerKeyboardLayout = () => {
      if (!scannerModal || !scanner) return;
      const viewport = window.visualViewport;
      if (viewport) {
        scannerModal.style.setProperty('--scanner-vv-height', `${Math.round(viewport.height)}px`);
        scannerModal.style.setProperty('--scanner-vv-top', `${Math.round(viewport.offsetTop)}px`);
      }
      const sheetOpen = !$id('scanner-sheet').classList.contains('hidden');
      const shouldPinKeyboard = sheetOpen && scannerKeyboardPinned;
      const visibleHeight = viewport?.height || window.innerHeight;
      const keyboardVisible = !!viewport && (window.innerHeight - viewport.height > 100 ||
        (scannerKeyboardBaselineHeight > 0 && visibleHeight < scannerKeyboardBaselineHeight - 100));
      if (shouldPinKeyboard && !keyboardVisible) {
        scannerKeyboardBaselineHeight = Math.max(scannerKeyboardBaselineHeight, window.innerHeight, visibleHeight);
      }
      scannerModal.classList.toggle('scanner-keyboard-open', shouldPinKeyboard);
      scanner.classList.toggle('keyboard-open', shouldPinKeyboard);

      // Se o sistema dispensar o teclado por uma mudança de viewport, tente restaurar o foco.
      // O navegador pode impedir essa reabertura se o usuário dispensou o teclado manualmente.
      if (shouldPinKeyboard && scannerKeyboardWasVisible && !keyboardVisible && !scannerKeyboardReopenPending) {
        scannerKeyboardReopenPending = true;
        setTimeout(() => {
          requestScannerKeyboard();
          scannerKeyboardReopenPending = false;
        }, 80);
      }
      if (keyboardVisible) scannerKeyboardReopenPending = false;
      scannerKeyboardWasVisible = keyboardVisible;
    };
    let scannerFocusoutTimer = null;
    document.addEventListener('focusin', (event) => {
      if (event.target?.matches('#scanner-form input, #scanner-form textarea, #scanner-form select')) {
        clearTimeout(scannerFocusoutTimer);
        scannerLastFocusedInput = event.target;
        if (scannerKeyboardPinned) {
          try { window.navigator.virtualKeyboard?.show(); } catch (error) { /* navegador sem suporte */ }
        }
        updateScannerKeyboardLayout();
      }
    });
    document.addEventListener('focusout', (event) => {
      if (event.target?.matches('#scanner-form input, #scanner-form textarea, #scanner-form select')) {
        clearTimeout(scannerFocusoutTimer);
        scannerFocusoutTimer = setTimeout(() => {
          if (scannerKeyboardPinned && !$id('scanner-sheet').classList.contains('hidden') &&
              !document.activeElement?.matches('#scanner-form input, #scanner-form textarea, #scanner-form select')) {
            requestScannerKeyboard();
          }
          updateScannerKeyboardLayout();
        }, 180);
      }
    });
    // Teclado sempre aberto na conferência: tocar fora dos campos (botões, unidade, +/-,
    // área vazia) NÃO tira o foco do campo, então o teclado não fecha. O clique continua valendo.
    const isScannerField = (el) => !!el?.matches?.('#scanner-form input, #scanner-form textarea, #scanner-form select');
    const scannerSheetPinned = () => scannerKeyboardPinned && !$id('scanner-sheet').classList.contains('hidden');
    const keepScannerFocus = (event) => {
      if (!scannerSheetPinned() || isScannerField(event.target)) return;
      event.preventDefault();
    };
    scannerModal?.addEventListener('pointerdown', keepScannerFocus);
    scannerModal?.addEventListener('mousedown', keepScannerFocus);
    // Se o usuário fechou o teclado (seta do teclado), qualquer toque no painel o reabre.
    scannerModal?.addEventListener('click', (event) => {
      if (!scannerSheetPinned() || isScannerField(event.target) || scannerKeyboardWasVisible) return;
      const input = (isScannerField(document.activeElement) && document.activeElement) ||
        scannerLastFocusedInput || $id('sc-desc');
      if (!input) return;
      input.blur();
      input.focus({ preventScroll: true });
      try { window.navigator.virtualKeyboard?.show(); } catch (error) { /* navegador sem suporte */ }
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', updateScannerKeyboardLayout);
      window.visualViewport.addEventListener('scroll', updateScannerKeyboardLayout);
    }

    buildItemForm($id('cart-item-form'), 'ci', false);
    buildItemForm($id('scanner-form'), 'sc', true);

    // Carrinho
    $id('btn-close-cart').onclick = closeCart;
    $id('cart-list').addEventListener('click', onCartListClick);
    $id('cart-search')?.addEventListener('input', (event) => {
      cartSearchQuery = event.target.value;
      renderCart();
    });
    $id('btn-cart-scan').onclick = () => { click(); openScanner(); };
    $id('btn-cart-manual').onclick = () => { click(); openItemModal(null); };
    $id('btn-cart-clear').onclick = () => { if (cartCount()) confirmClear(); };
    $id('btn-cart-finish').onclick = () => { click(); onCartFinishClick(); };
    $id('btn-cart-budget').onclick = () => { click(); toggleBudgetEditor(); };

    // Produto manual / edição
    $id('cart-item-form').addEventListener('submit', onItemFormSubmit);
    $id('btn-close-cart-item').onclick = () => { C.editingId = null; closeModal('modal-cart-item'); open('modal-cart'); };

    // Finalizar
    $id('cart-finish-form').addEventListener('submit', onFinishSubmit);
    $id('btn-close-cart-finish').onclick = () => { closeModal('modal-cart-finish'); open('modal-cart'); };

    // Conferir compra (nota fiscal)
    if ($id('modal-cart-check')) {
      $id('btn-cart-check').onclick = openCheck;
      $id('btn-close-cart-check').onclick = () => { click(); closeCheck(); };
      $id('cart-check-body').addEventListener('click', onCheckClick);
      ['cart-check-camera', 'cart-check-gallery'].forEach(id => $id(id).addEventListener('change', (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        addCheckPhotos(files);
      }));
    }

    // Scanner
    $id('btn-scanner-close').onclick = () => closeScanner();
    $id('btn-scanner-cart').onclick = () => closeScanner();
    $id('btn-scanner-shoot').onclick = shoot;
    $id('btn-scanner-retry').onclick = () => { click(); startCamera(); };
    $id('scanner-file').addEventListener('change', onFilePicked);
    $id('btn-scanner-manual').onclick = () => { click(); openSheet({}, null, t('shop_manual_note')); setTimeout(() => $id('sc-desc').focus(), 250); };
    $id('scanner-form').addEventListener('submit', onScannerFormSubmit);
    $id('scanner-form').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="retry"]')) { click(); hideSheet(); }
    });
    // Toque no vídeo também captura
    $id('scanner-stage').addEventListener('click', (e) => {
      if (e.target.closest('.scanner-fallback, .scanner-busy, label, button')) return;
      if (stream && !reading) shoot();
    });

    // Fechou o scanner (por qualquer caminho): desliga a câmera
    new MutationObserver(() => {
      if ($id('modal-scanner').classList.contains('hidden')) {
        stopCamera();
        const historySteps = (scannerSheetHistoryEntry ? 1 : 0) + (scannerHistoryEntry ? 1 : 0);
        hideSheet(true);
        scannerSheetHistoryEntry = false;
        scannerHistoryEntry = false;
        if (historySteps) {
          skipNextShoppingPop = true;
          history.go(-historySteps);
        }
      }
    }).observe($id('modal-scanner'), { attributes: true, attributeFilter: ['class'] });

    // O botão Voltar do Android/WebView navega pelas camadas de compra abertas.
    window.addEventListener('popstate', handleShoppingBack);

    // Câmera pausa quando o app vai para segundo plano
    document.addEventListener('visibilitychange', () => {
      if ($id('modal-scanner').classList.contains('hidden')) return;
      if (document.hidden) stopCamera();
      else if ($id('scanner-fallback').classList.contains('hidden')) startCamera(); // estava em modo ao vivo
    });

    // Troca de idioma: refaz textos gerados por JS
    document.addEventListener('langchange', () => {
      const keepCi = getFormValues('ci'), keepSc = getFormValues('sc');
      buildItemForm($id('cart-item-form'), 'ci', false);
      buildItemForm($id('scanner-form'), 'sc', true);
      setFormValues('ci', keepCi); setFormValues('sc', keepSc);
      renderAll();
    });

    renderAll();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // Produtos da compra dentro da transação, com atalho para reabrir no carrinho.
  function renderPurchaseItems(trans) {
    const box = $id('trans-purchase-items');
    if (!box) return;
    const raw = trans && trans.items;
    const items = Array.isArray(raw) ? raw : (raw ? Object.values(raw) : []);
    const editButton = $id('btn-edit-purchase-items');
    box.open = false;
    if (!items.length) {
      box.classList.add('hidden');
      editButton?.classList.add('hidden');
      $id('btn-check-purchase-items')?.classList.add('hidden');
      return;
    }
    $id('trans-purchase-items-title').textContent = t(items.length === 1 ? 'shop_count_one' : 'shop_count_many', { n: items.length });
    $id('trans-purchase-items-list').innerHTML = items.map(i => {
      const unit = i.unit || 'un';
      return `<div class="purchase-item">
          <span class="pi-desc">${esc(i.desc)}</span>
          <span class="pi-meta">${fmtQty(i.qty, unit)} ${unit} × ${money(i.unitPrice)}</span>
          <strong>${money(round2((+i.unitPrice || 0) * (+i.qty || 0)))}</strong>
        </div>`;
    }).join('');
    box.classList.remove('hidden');
    if (editButton) {
      const canEdit = trans.source === 'shopping';
      editButton.classList.toggle('hidden', !canEdit);
      editButton.onclick = () => canEdit && reopenPurchase(trans);
    }
    // Conferir com a nota fiscal uma compra já lançada (as correções são salvas pelo carrinho)
    const checkButton = $id('btn-check-purchase-items');
    if (checkButton) {
      const canCheck = trans.source === 'shopping';
      checkButton.classList.toggle('hidden', !canCheck);
      checkButton.onclick = () => {
        if (!canCheck) return;
        reopenPurchase(trans);
        openCheck();
      };
    }
  }

  // Operações limitadas para o agente: usam a mesma validação e persistência do carrinho.
  async function agentListItems() {
    start();
    const ref = cartRef();
    if (!ref) return [];
    const snapshot = await ref.once('value');
    const data = snapshot.val() || {};
    C.items = data.items || {};
    C.budget = Number(data.budget) || 0;
    renderAll();
    return itemsArr().map(item => ({
      id: item.id,
      desc: String(item.desc || ''),
      unitPrice: round2(item.unitPrice),
      qty: round3(item.qty),
      unit: item.unit || 'un',
      subtotal: lineTotal(item)
    }));
  }

  async function agentAddItem(item) {
    start();
    const ref = cartRef();
    const desc = String(item?.desc || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const unitPrice = Number(item?.unitPrice);
    const qty = Number(item?.qty);
    const unit = item?.unit === 'kg' ? 'kg' : 'un';
    if (!ref || !desc || !Number.isFinite(unitPrice) || unitPrice <= 0 || !Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'description_positive_price_and_quantity_required' };
    }
    const snapshot = await ref.once('value');
    C.items = snapshot.val()?.items || {};
    const normalized = { desc, unitPrice: round2(unitPrice), qty: round3(qty), unit };
    const key = normDesc(desc);
    const duplicate = itemsArr().find(existing => normDesc(existing.desc) === key && round2(existing.unitPrice) === normalized.unitPrice && (existing.unit || 'un') === unit);
    if (duplicate) {
      const updatedQty = round3((Number(duplicate.qty) || 0) + normalized.qty);
      await ref.child(`items/${duplicate.id}/qty`).set(updatedQty);
      C.items[duplicate.id].qty = updatedQty;
    } else {
      const id = newId();
      const data = { ...normalized, createdAt: Date.now() };
      await ref.child(`items/${id}`).set(data);
      C.items[id] = data;
    }
    renderAll();
    remember(normalized);
    const items = await agentListItems();
    return { ok: true, items, total: cartTotal() };
  }

  async function agentRemoveItem(id) {
    start();
    if (!C.ref) return { ok: false, error: 'cart_unavailable' };
    const snapshot = await C.ref.once('value');
    C.items = snapshot.val()?.items || {};
    if (!C.items[id]) return { ok: false, error: 'cart_item_not_found' };
    const removed = { id, desc: C.items[id].desc };
    delete C.items[id];
    await C.ref.child(`items/${id}`).remove();
    renderAll();
    return { ok: true, removed, items: await agentListItems(), total: cartTotal() };
  }

  async function agentClearCart() {
    start();
    if (!C.ref) return { ok: false, error: 'cart_unavailable' };
    await C.ref.child('items').remove();
    C.items = {};
    renderAll();
    return { ok: true, total: 0 };
  }

  async function agentGetBudget() {
    start();
    const ref = cartRef();
    if (!ref) return { ok: false, error: 'cart_unavailable' };
    const snapshot = await ref.once('value');
    const data = snapshot.val() || {};
    C.items = data.items || {};
    C.budget = Number(data.budget) || 0;
    renderAll();
    const total = cartTotal();
    return {
      ok: true,
      budget: C.budget,
      total,
      remaining: C.budget > 0 ? round2(C.budget - total) : null,
      overBudget: C.budget > 0 && total > C.budget,
      overBy: C.budget > 0 && total > C.budget ? round2(total - C.budget) : 0,
      blocksAddingItems: false
    };
  }

  async function agentSetBudget(amount) {
    start();
    const ref = cartRef();
    const value = Number(amount);
    if (!ref || !Number.isFinite(value) || value < 0 || value > 100000000) {
      return { ok: false, error: 'valid_non_negative_budget_required' };
    }
    const snapshot = await ref.once('value');
    C.items = snapshot.val()?.items || {};
    C.budget = round2(value);
    if (C.budget > 0) await ref.child('budget').set(C.budget);
    else await ref.child('budget').remove();
    renderAll();
    return { ...(await agentGetBudget()), cleared: C.budget === 0 };
  }

  // API usada pelo app.js
  window.Shopping = {
    start,
    stop,
    openCart,
    openScanner,
    reopenPurchase,
    renderPurchaseItems,
    agentListItems,
    agentAddItem,
    agentRemoveItem,
    agentClearCart,
    agentGetBudget,
    agentSetBudget,
    handlesSystemBack: () =>
      !$id('modal-scanner').classList.contains('hidden') ||
      !$id('modal-cart').classList.contains('hidden') ||
      (cartCloseConfirmationActive && !$id('modal-confirm').classList.contains('hidden'))
  };
})();
