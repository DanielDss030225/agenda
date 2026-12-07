/* ============================================================
   LISTA DE COMPRAS — carrinho + leitura de etiquetas por OCR
   ------------------------------------------------------------
   - Carrinho salvo no Firebase: users/{uid}/shoppingCart
       { budget, items/{id}: { desc, unitPrice, qty, unit:'un'|'kg', createdAt } }
   - Histórico p/ sugestões: users/{uid}/shoppingHistory/{chave}
       { desc, price, unit, count, last }
   - "Finalizar compra" cria UMA despesa de hoje com os itens dentro (items[]).
   - OCR: Tesseract.js (carregado sob demanda), rodando no aparelho.
     Câmera ao vivo (getUserMedia) com moldura; se não houver, usa a
     câmera do sistema (<input capture>) e, por fim, digitação manual.
   Depende de app.js: S, userRef, openModal, closeModal, lastModalOpen,
   formatVal, toDateStr, roundAmount, refreshCalendar, play, showToast,
   showLoading, hideLoading, updateFinanceUI.
   ============================================================ */
(function () {
  'use strict';

  const TESSERACT_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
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
    userRef('shoppingHistory').once('value').then((s) => { C.history = s.val() || {}; fillHistoryList(); }).catch(() => { });
  }

  function stop() {
    if (C.ref) C.ref.off();
    C.uid = null; C.ref = null; C.items = {}; C.budget = 0; C.history = {};
    renderAll();
  }

  function cartRef() { start(); return C.ref; }

  const itemsArr = () => Object.entries(C.items)
    .map(([id, it]) => ({ id, ...it }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const lineTotal = (it) => round2((+it.unitPrice || 0) * (+it.qty || 0));
  const cartTotal = () => round2(itemsArr().reduce((s, i) => s + lineTotal(i), 0));
  const cartCount = () => Object.keys(C.items).length;

  // ---------- operações do carrinho ----------
  function newId() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function addItem(item) {
    const ref = cartRef();
    if (!ref) return;
    const key = normDesc(item.desc);
    const dup = itemsArr().find(i => normDesc(i.desc) === key && round2(i.unitPrice) === round2(item.unitPrice) && (i.unit || 'un') === item.unit);
    if (dup) {
      const qty = round3((+dup.qty || 0) + item.qty);
      C.items[dup.id] = { ...C.items[dup.id], qty };
      ref.child(`items/${dup.id}/qty`).set(qty).catch(writeError);
      snack(t('shop_merged', { qty: fmtQty(qty, item.unit), unit: item.unit }));
    } else {
      const id = newId();
      const data = { desc: item.desc, unitPrice: item.unitPrice, qty: item.qty, unit: item.unit, createdAt: Date.now() };
      C.items[id] = data;
      ref.child(`items/${id}`).set(data).catch(writeError);
      snack(t('shop_added', { total: money(cartTotal()) }));
    }
    renderAll();
    remember(item);
  }

  function updateItem(id, patch) {
    const ref = cartRef();
    if (!ref || !C.items[id]) return;
    C.items[id] = { ...C.items[id], ...patch };
    ref.child(`items/${id}`).update(patch).catch(writeError);
    renderAll();
  }

  function removeItem(id) {
    const ref = cartRef();
    const old = C.items[id];
    if (!ref || !old) return;
    delete C.items[id];
    ref.child(`items/${id}`).remove().catch(writeError);
    renderAll();
    snack(t('shop_removed'), t('shop_undo'), () => {
      C.items[id] = old;
      ref.child(`items/${id}`).set(old).catch(writeError);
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
    fillHistoryList();
  }

  function historyMatch(desc) {
    const k = normDesc(desc).replace(/ /g, '_');
    return k ? C.history[k] : null;
  }

  function fillHistoryList() {
    const dl = $id('shop-history-list');
    if (!dl) return;
    const recs = Object.values(C.history)
      .sort((a, b) => (b.count || 0) - (a.count || 0) || (b.last || 0) - (a.last || 0))
      .slice(0, HISTORY_LIMIT);
    dl.innerHTML = recs.map(r => `<option value="${esc(r.desc)}"></option>`).join('');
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
  }

  function renderBadges() {
    const n = cartCount();
    const badge = $id('quick-fab-cart-badge');
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', n === 0);
    }
    if ($id('scanner-cart-count')) $id('scanner-cart-count').textContent = String(n);
    if ($id('scanner-cart-total')) $id('scanner-cart-total').textContent = money(cartTotal());
  }

  function renderCart() {
    const list = $id('cart-list');
    if (!list) return;
    const items = itemsArr();
    const total = cartTotal();

    $id('cart-total').textContent = money(total);
    $id('cart-count').textContent = items.length
      ? t(items.length === 1 ? 'shop_count_one' : 'shop_count_many', { n: items.length })
      : '';

    // orçamento
    const bar = $id('cart-budget-bar');
    const fill = $id('cart-budget-fill');
    const btxt = $id('cart-budget-text');
    if (C.budget > 0) {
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

    list.innerHTML = items.map(it => {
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
        <input type="text" id="${p}-desc" class="field-input" maxlength="60" autocomplete="off" list="shop-history-list" placeholder="${esc(t('shop_desc_ph'))}" />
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
    // Sugestão do histórico: ao escolher uma descrição conhecida, preenche preço/unidade vazios
    $id(`${p}-desc`).addEventListener('change', () => {
      const h = historyMatch($id(`${p}-desc`).value);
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
    open('modal-cart');
    warmOCR(); // deixa o OCR pronto antes do primeiro escaneamento
  }

  function onCartListClick(e) {
    const btn = e.target.closest('[data-act]');
    const row = e.target.closest('.cart-item');
    if (!btn || !row) return;
    const id = row.dataset.id;
    const it = C.items[id];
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
    const it = id ? C.items[id] : null;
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
    if (C.editingId && C.items[C.editingId]) {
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
  // SCANNER: câmera + OCR
  // ============================================================
  let stream = null;
  let workerPromise = null;
  let reading = false;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Falha ao carregar o OCR'));
      document.head.appendChild(s);
    });
  }

  function warmOCR() {
    if (!workerPromise) {
      workerPromise = (window.Tesseract ? Promise.resolve() : loadScript(TESSERACT_SRC))
        .then(() => window.Tesseract.createWorker('por', 1, {
          logger: (m) => {
            if (!reading || !m || typeof m.progress !== 'number') return;
            const pct = Math.round(m.progress * 100);
            const loading = /load|initializ|download/i.test(m.status || '');
            setBusyText(loading ? t('shop_ocr_loading', { pct }) : t('shop_reading_pct', { pct }));
          }
        }))
        .then(async (w) => {
          // SPARSE_TEXT: etiquetas têm textos soltos em vários tamanhos
          await w.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '1' });
          return w;
        })
        .catch((e) => { workerPromise = null; throw e; });
      workerPromise.catch(() => { });
    }
    return workerPromise;
  }

  async function openScanner() {
    start();
    renderBadges();
    hideSheet();
    setBusy(false);
    open('modal-scanner');
    warmOCR();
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
    sx = Math.max(0, sx); sy = Math.max(0, sy);
    sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
    return prepareCanvas(v, sx, sy, sw, sh, 1200);
  }

  // Redimensiona, converte para cinza e estica o contraste (ajuda muito o OCR)
  function prepareCanvas(src, sx, sy, sw, sh, targetW) {
    const k = Math.min(2.5, targetW / sw);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * k));
    c.height = Math.max(1, Math.round(sh * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const img = g.getImageData(0, 0, c.width, c.height);
    const d = img.data;
    const hist = new Uint32Array(256);
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
      d[i] = y;
      hist[y]++;
    }
    // Percentis 1% e 99% para o contraste
    let lo = 0, hi = 255, acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * 0.01) { lo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.01) { hi = i; break; } }
    const range = Math.max(1, hi - lo);
    for (let i = 0; i < d.length; i += 4) {
      let y = ((d[i] - lo) * 255 / range) | 0;
      y = y < 0 ? 0 : y > 255 ? 255 : y;
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  async function shoot() {
    if (reading) return;
    const canvas = captureFrame();
    if (!canvas) return;
    click();
    flash();
    await runOCR(canvas);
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
      const canvas = prepareCanvas(img, 0, 0, img.naturalWidth, img.naturalHeight, 1400);
      await runOCR(canvas);
    } catch (err) {
      console.error('[Lista de compras] erro ao ler a foto:', err);
      openSheet({}, null, t('shop_ocr_failed'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function runOCR(canvas) {
    reading = true;
    setBusy(true, t('shop_reading'));
    let thumb = null;
    try { thumb = canvas.toDataURL('image/jpeg', 0.6); } catch (e) { /* ignore */ }
    try {
      const worker = await warmOCR();
      const { data } = await worker.recognize(canvas);
      const r = parseLabel(data);
      const note = (r.price && r.desc) ? t('shop_ocr_ok')
        : (r.price || r.desc) ? t('shop_ocr_partial') : t('shop_ocr_failed');
      openSheet(r, thumb, note);
    } catch (err) {
      console.error('[Lista de compras] erro no OCR:', err);
      openSheet({}, thumb, navigator.onLine === false ? t('shop_ocr_offline') : t('shop_ocr_failed'));
    } finally {
      reading = false;
      setBusy(false);
    }
  }

  // ---------- interpretação do texto da etiqueta ----------
  const PER_UNIT_RE = /(\/\s*(kg|k9|kq|l|lt|un|und|100\s*g|100\s*ml))|(r\s?\$\s*\/)|(pre[cç]o\s*(por|do|p\/)\s*(kg|quilo|litro|lt|l|100))|(\bpor\s*(kg|quilo|litro)\b)/i;
  const STOP_RE = /\b(oferta|promo[cç][aã]o|pre[cç]o|valor|unit[aá]rio|c[oó]digo|c[oó]d|validade|venc|ean|leve|pague|cada|economize|clube|cart[aã]o|desconto|de\s*:|por\s*:|sku|plu|data|imposto|tributos)\b/i;

  function cleanText(s) {
    return String(s || '').replace(/[|_~`^"“”'´]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function tidyDesc(s) {
    s = s.replace(/[^0-9A-Za-zÀ-ÿ%.,/\-\s]/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/^[\s.,/-]+|[\s.,/-]+$/g, '');
    return s.split(' ').map(w => {
      if (/^\d+([.,]\d+)?(g|kg|mg|ml|l|lt|un|cm|m)$/i.test(w)) return w.toLowerCase();
      if (w.length <= 2 && /^[A-Z]+$/.test(w)) return w; // siglas curtas
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ').slice(0, 60);
  }

  function wordHeight(words, digits) {
    let h = 0;
    (words || []).forEach(w => {
      if (w.text && w.text.replace(/\D/g, '').includes(digits)) h = Math.max(h, w.h);
    });
    return h;
  }

  function parseLabel(data) {
    let lines = (data.lines || []).map(l => ({
      text: cleanText(l.text),
      h: l.bbox ? (l.bbox.y1 - l.bbox.y0) : 10,
      y: l.bbox ? l.bbox.y0 : 0,
      conf: typeof l.confidence === 'number' ? l.confidence : 60,
      words: (l.words || []).map(w => ({ text: w.text, h: w.bbox ? (w.bbox.y1 - w.bbox.y0) : 10 }))
    })).filter(l => l.text);
    if (!lines.length && data.text) {
      lines = data.text.split('\n').map((s, i) => ({ text: cleanText(s), h: 10, y: i * 12, conf: 60, words: [] })).filter(l => l.text);
    }
    const maxY = Math.max(1, ...lines.map(l => l.y + l.h));

    // --- preço ---
    const cands = [];
    lines.forEach(l => {
      // "O" lido no meio de números vira 0
      const txt = l.text.replace(/(\d)[Oo]/g, '$10').replace(/[Oo](\d)/g, '0$1');
      const perUnit = PER_UNIT_RE.test(l.text);
      const push = (intRaw, cents, idx, bonus) => {
        const intPart = intRaw.replace(/\./g, '');
        const val = parseFloat(`${intPart}.${cents}`);
        if (!(val > 0) || val > 99999) return;
        if (idx > 0 && /\d/.test(txt.charAt(idx - 1))) return; // parte de um número maior (código)
        const before = txt.slice(Math.max(0, idx - 6), idx);
        let score = (wordHeight(l.words, intPart) || l.h) * bonus;
        if (/r\s?\$\s*$/i.test(before) || /^r\s?\$/i.test(txt.slice(idx, idx + 3))) score *= 1.15;
        if (perUnit) score *= 0.55;
        cands.push({ val: round2(val), score, line: l, perUnit });
      };
      let m;
      const re = /(?:R\s?\$\s*)?(\d{1,3}(?:\.\d{3})+|\d{1,5})\s*[,.]\s*(\d{2})(?!\d)/g;
      while ((m = re.exec(txt))) push(m[1], m[2], m.index, 1);
      // Centavos separados (ex.: "R$ 12 99" com os centavos pequenos ao lado)
      const re2 = /R\s?\$\s*(\d{1,4})\s+(\d{2})(?!\d)/gi;
      while ((m = re2.exec(txt))) push(m[1], m[2], m.index, 1.05);
    });
    cands.sort((a, b) => b.score - a.score);
    const best = cands[0] || null;
    const allText = lines.map(l => l.text).join(' ');
    let unit = 'un';
    if (best && (/\b(kg|quilo|kilo)\b/i.test(best.line.text) || best.perUnit && /kg|quilo/i.test(best.line.text))) unit = 'kg';
    else if (!best && /\b(kg|quilo)\b/i.test(allText)) unit = 'kg';

    // --- descrição ---
    const letterCount = (s) => (s.match(/[A-Za-zÀ-ÿ]/g) || []).length;
    // Linha de preço: a do preço escolhido, ou qualquer uma com "R$" / valor com centavos e poucas letras
    const isPriceLine = (l) => (best && l === best.line && letterCount(l.text) < 8) ||
      ((/r\s?\$/i.test(l.text) || /\d{1,4}\s*[,.]\s*\d{2}/.test(l.text.replace(/(\d)[Oo]/g, '$10'))) && letterCount(l.text) < 8);
    const medianH = (() => { const hs = lines.map(l => l.h).sort((a, b) => a - b); return hs[Math.floor(hs.length / 2)] || 10; })();
    const descLines = lines.filter(l => {
      if (isPriceLine(l)) return false;
      const letters = letterCount(l.text);
      const compact = l.text.replace(/\s/g, '').length || 1;
      return letters >= 3 && letters / compact >= 0.55;
    }).map(l => {
      const letters = letterCount(l.text);
      let score = Math.min(letters, 40) * (0.6 + l.conf / 250);
      score *= Math.sqrt(Math.max(0.5, l.h / medianH)); // nome do produto costuma ter letra maior
      score *= 1 + (1 - l.y / maxY) * 0.5; // e ficar no alto da etiqueta
      if (STOP_RE.test(l.text)) score *= 0.3;
      if (/\d{1,4}\s*[,.]\s*\d{2}/.test(l.text)) score *= 0.4;
      return { l, score };
    }).sort((a, b) => b.score - a.score);

    let desc = '';
    if (descLines.length) {
      const top = descLines[0].l;
      desc = top.text;
      // Junta a linha logo abaixo quando ela completa o nome (ex.: marca + gramatura)
      const next = lines
        .filter(l => l.y > top.y && l.y - (top.y + top.h) < top.h * 1.2 && !STOP_RE.test(l.text) && !isPriceLine(l) && !/r\s?\$/i.test(l.text) && letterCount(l.text) >= 3)
        .sort((a, b) => a.y - b.y)[0];
      if (next && (desc + ' ' + next.text).length <= 50 && /[A-Za-zÀ-ÿ0-9]/.test(next.text)) desc += ' ' + next.text;
      desc = tidyDesc(desc);
    }
    if (desc.length < 3) desc = '';

    return { desc, price: best ? best.val : null, unit, raw: data.text || '' };
  }

  // ---------- conferência (painel sobre a câmera) ----------
  function openSheet(r, thumb, note) {
    const sheet = $id('scanner-sheet');
    const img = $id('scanner-thumb');
    if (thumb) { img.src = thumb; img.classList.remove('hidden'); } else img.classList.add('hidden');
    $id('scanner-ocr-note').textContent = note || '';
    // Produto já conhecido: completa com o histórico
    const h = r.desc ? historyMatch(r.desc) : null;
    setFormValues('sc', {
      desc: r.desc || '',
      unitPrice: r.price != null ? r.price : (h ? h.price : ''),
      qty: 1,
      unit: r.unit || (h && h.unit) || 'un'
    });
    sheet.classList.remove('hidden');
    document.querySelector('#modal-scanner .scanner').classList.add('sheet-open');
    // Foco no primeiro campo que falta
    setTimeout(() => {
      if (!r.desc && !r.price) $id('sc-desc').focus();
      else if (!r.price) $id('sc-price').focus();
    }, 250);
  }

  function hideSheet() {
    $id('scanner-sheet')?.classList.add('hidden');
    document.querySelector('#modal-scanner .scanner')?.classList.remove('sheet-open');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  function onScannerFormSubmit(e) {
    e.preventDefault();
    const v = validate('sc');
    if (!v) return;
    click();
    addItem(v);
    hideSheet(); // volta direto para a câmera, pronta para o próximo
  }

  function closeScanner() {
    closeModal('modal-scanner');
    open('modal-cart');
  }

  // ============================================================
  // INICIALIZAÇÃO
  // ============================================================
  function init() {
    if (!$id('modal-cart')) return;

    // Sugestões de produtos (datalist compartilhado)
    if (!$id('shop-history-list')) {
      const dl = document.createElement('datalist');
      dl.id = 'shop-history-list';
      document.body.appendChild(dl);
    }

    buildItemForm($id('cart-item-form'), 'ci', false);
    buildItemForm($id('scanner-form'), 'sc', true);

    // Carrinho
    $id('btn-close-cart').onclick = () => closeModal('modal-cart');
    $id('cart-list').addEventListener('click', onCartListClick);
    $id('btn-cart-scan').onclick = () => { click(); openScanner(); };
    $id('btn-cart-manual').onclick = () => { click(); openItemModal(null); };
    $id('btn-cart-clear').onclick = () => { if (cartCount()) confirmClear(); };
    $id('btn-cart-finish').onclick = () => { click(); openFinish(); };
    $id('btn-cart-budget').onclick = () => { click(); toggleBudgetEditor(); };

    // Produto manual / edição
    $id('cart-item-form').addEventListener('submit', onItemFormSubmit);
    $id('btn-close-cart-item').onclick = () => { C.editingId = null; closeModal('modal-cart-item'); open('modal-cart'); };

    // Finalizar
    $id('cart-finish-form').addEventListener('submit', onFinishSubmit);
    $id('btn-close-cart-finish').onclick = () => { closeModal('modal-cart-finish'); open('modal-cart'); };

    // Scanner
    $id('btn-scanner-close').onclick = closeScanner;
    $id('btn-scanner-cart').onclick = closeScanner;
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
      if ($id('modal-scanner').classList.contains('hidden')) { stopCamera(); hideSheet(); }
    }).observe($id('modal-scanner'), { attributes: true, attributeFilter: ['class'] });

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

  // Lista de produtos dentro do formulário de transação (só leitura)
  function renderPurchaseItems(trans) {
    const box = $id('trans-purchase-items');
    if (!box) return;
    const raw = trans && trans.items;
    const items = Array.isArray(raw) ? raw : (raw ? Object.values(raw) : []);
    box.open = false;
    if (!items.length) { box.classList.add('hidden'); return; }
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
  }

  // API usada pelo app.js
  window.Shopping = { start, stop, openCart, openScanner, renderPurchaseItems };
})();
