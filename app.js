/* ============================================================
   AgBizu v2 – Pure HTML/JS/CSS – app.js
   Firebase Realtime Database (Namespace/Legacy Mode - file://)
   ============================================================ */
'use strict';

// ======================== FIREBASE SETUP ========================
const firebaseConfig = {
  apiKey: "AIzaSyASa8uMK4O1U_bQC5Ykl-OflJttFSJFNnM",
  authDomain: "orange-proof.firebaseapp.com",
  databaseURL: "https://orange-proof-default-rtdb.firebaseio.com",
  projectId: "orange-proof",
  storageBucket: "orange-proof.firebasestorage.app",
  messagingSenderId: "619099154724",
  appId: "1:619099154724:web:e61ff7ce22e29be929ebb1"
};

// Inicializa o Firebase
if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}
const db = firebase.database();

// ======================== STATE ========================
const S = {
  currentUser: null,
  userProfile: null,
  userScale: null,
  events: [],
  transactions: [],
  soundsEnabled: true,
  currentDate: new Date(),
  selectedDate: null,
  viewMode: 'month',
  customSeq: [],
  editingEventId: null,
  forceScale: false,
  lastRenderedYear: null,
  lastModalClose: 0,
  financeType: 'expense',
  editingTransactionId: null,
  editingOccurrenceDate: null,
  showGlobalFinance: localStorage.getItem('agbizu_show_global_finance') !== 'false',
  sessionStartTime: Date.now(),
  pendingVerificationCode: null,
  isPhoneVerified: false,
  verifiedPhone: null
};

function renderSideMenuUser(authUser = firebase.auth().currentUser) {
  const profile = S.userProfile || {};
  const email = profile.email || authUser?.email || '';
  const name = profile.displayName || authUser?.displayName || email.split('@')[0] || 'Usuário';
  const nameEl = document.getElementById('menu-user-name');
  const emailEl = document.getElementById('menu-user-email');
  const avatarEl = document.getElementById('menu-user-avatar');
  if (nameEl) nameEl.textContent = name;
  if (emailEl) emailEl.textContent = email;
  if (avatarEl) avatarEl.textContent = Array.from(name.trim())[0]?.toLocaleUpperCase() || 'U';
}

window.showToast = function(message, duration = 2000) {
  const toast = document.createElement('div');
  toast.textContent = message;

  Object.assign(toast.style, {
    position: 'fixed',
    bottom: '20px',
    left: '50%',
    transform: 'translateX(-50%)',
    background: '#4CAF50FF',
    color: '#fff',
    padding: '12px 20px',
    borderRadius: '8px',
    fontSize: '14px',
    zIndex: 9999,
    opacity: '0',
    transition: 'opacity .3s'
  });

  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = '1';
  });

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, duration);
};

// ======================== STATS TRACKING ========================
function toDateStr(d) {
  if (!d) return '';
  const date = new Date(d);
  const Y = date.getFullYear(), M = String(date.getMonth() + 1).padStart(2, '0'), D = String(date.getDate()).padStart(2, '0');
  return `${Y}-${M}-${D}`;
}

// Convert YYYY-MM-DD to DD/MM/YYYY
function fmtDate(s) {
  if (!s || !s.includes('-')) return s || '';
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}

// Convert DD/MM/YYYY to YYYY-MM-DD
function parseDate(s) {
  if (!s || !s.includes('/')) return s || '';
  const [d, m, y] = s.split('/');
  return `${y}-${m}-${d}`;
}

function roundAmount(v) {
  return Math.round((parseFloat(v) || 0) * 100) / 100;
}

// Input mask helper
function applyMask(id, type) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('input', (e) => {
    let v = e.target.value.replace(/\D/g, '');
    if (type === 'date') {
      if (v.length > 8) v = v.slice(0, 8);
      if (v.length > 4) v = v.replace(/^(\d{2})(\d{2})(\d{4}).*/, '$1/$2/$3');
      else if (v.length > 2) v = v.replace(/^(\d{2})(\d{2}).*/, '$1/$2');
    } else if (type === 'time') {
      if (v.length > 4) v = v.slice(0, 4);
      if (v.length > 2) v = v.replace(/^(\d{2})(\d{2}).*/, '$1:$2');
    } else if (type === 'phone') {
      v = v.replace(/\D/g, '');
      // Remove leading zero if they type 031... -> 31...
      if (v.startsWith('0') && v.length > 1) {
        v = v.substring(1);
      }
      // Remove zeros after 55 (index 2) to ensure 2-digit DDD (55031 -> 5531)
      if (v.startsWith('550')) {
        v = '55' + v.substring(3);
      }
      if (v.length > 13) v = v.slice(0, 13);
    }
    e.target.value = v;
    if (type === 'date' && id === 'evt-date') updateWorkBadge(v);
  });
}

function trackAction(actionName) {
  if (!S.currentUser) return;
  try {
    const cleanName = actionName.replace(/[.#$[\]]/g, '_');
    const today = toDateStr(new Date()); // dia no horário do usuário (em UTC, às 21h já era "amanhã")

    // Total global
    db.ref(`users/${S.currentUser}/stats/actions/${cleanName}`).transaction(c => (c || 0) + 1);
    // Diário
    db.ref(`users/${S.currentUser}/stats/dailyActions/${today}/${cleanName}`).transaction(c => (c || 0) + 1);

  } catch (e) { console.error("Track error:", e); }
}

// leaving: a tela está sendo escondida agora; o tempo até aqui ainda conta
function updateTimeSpent(leaving = false) {
  if (!S.currentUser || (document.hidden && !leaving)) return;
  const now = Date.now();
  // No máximo 60s por vez: computador suspenso com a página aberta não conta como uso
  const diff = Math.min(60, Math.floor((now - S.sessionStartTime) / 1000));
  if (diff <= 0) return;
  S.sessionStartTime = now;
  try {
    db.ref(`users/${S.currentUser}/stats/timeSpent`).transaction(c => (c || 0) + diff);
    if (S.accessRef) S.accessRef.child('s').set(firebase.database.ServerValue.increment(diff)).catch(() => { });
  } catch (e) { }
}
setInterval(updateTimeSpent, 30000); // Update every 30s
window.addEventListener('beforeunload', () => updateTimeSpent());

// O aplicativo fica dias aberto em segundo plano: voltar depois de 30 min é um novo acesso
const NEW_ACCESS_AFTER_MS = 30 * 60 * 1000;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    S.sessionStartTime = Date.now();
    if (S.hiddenAt && Date.now() - S.hiddenAt >= NEW_ACCESS_AFTER_MS) recordUserAccess();
    S.hiddenAt = null;
  } else {
    updateTimeSpent(true);
    S.hiddenAt = Date.now();
  }
});

// ======================== AUDIO ========================
const audio = {};
function loadAudio() {
  try {
    audio.click = new Audio('click.mp3');
    audio.modal = audio.click;
    audio.click.preload = 'auto';
  } catch (e) { }
}
function play(key) {
  if (!S.soundsEnabled) return;
  try { const a = audio[key]; if (a) { a.currentTime = 0; a.play().catch(() => { }); } } catch (e) { }
}

// Global click listener for sounds and modal blocking
let mouseDownTarget = null;
document.addEventListener('mousedown', (e) => { mouseDownTarget = e.target; });

document.addEventListener('click', (e) => {
  const activeModal = document.querySelector('.modal-overlay:not(.hidden)');

  // Se houver modal aberto
  if (activeModal) {
    const sheet = activeModal.querySelector('.modal-sheet');
    // Se o clique (tanto o mousedown quanto o mouseup/click target) for fora do "papel" do modal
    if (sheet && !sheet.contains(e.target) && !sheet.contains(mouseDownTarget)) {
      // Ignorar se o clique for dentro do calendário do Flatpickr
      if (e.target.closest('.flatpickr-calendar')) return;

      e.preventDefault();
      e.stopPropagation();
      play('click');
      closeModal(activeModal.id);
      return;
    }
  }

  // Prevenção de cliques duplos/fantasmas (cooldown após fechar modais)
  if (Date.now() - S.lastModalClose < 300) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  // Som de clique global (caso não tenha sido capturado pelo modal acima)
  if (e.target.closest('button, a, .day-cell, .mini-month, .lp-flag-btn, .chip, #fab-wrapper, [role="button"]')) {
    play('click');
  }
}, true);

// ======================== OVERLAY CARREGAMENTO ========================
function showLoading(msgKey = 'loading_wait') {
  const msg = typeof i18n !== 'undefined' ? i18n.t(msgKey) : msgKey;
  let el = document.getElementById('firebase-loading');
  if (!el) {
    el = document.createElement('div');
    el.id = 'firebase-loading';
    el.style.cssText = `position:fixed;inset:0;background:#ffffff;display:flex;flex-direction:column;align-items:center;justify-content:center;z-index:99999;gap:14px;font-family:var(--font);`;
    el.innerHTML = `<img class="imgGif" src="aberturaGif.gif" ><p id="fb-load-msg" style="color:#374151;font-size:.95rem; margin-top:10px;">${msg}</p>`;
    document.body.appendChild(el);
  } else {
    document.getElementById('fb-load-msg').textContent = msg;
    el.style.display = 'flex';
  }
}
function hideLoading() {
  const el = document.getElementById('firebase-loading');
  if (el) el.style.display = 'none';
}

// ======================== FIREBASE STORAGE ========================
function userRef(path = '') {
  return db.ref(`users/${S.currentUser}${path ? '/' + path : ''}`);
}

// Onde a pessoa está usando: aplicativo Android, navegador do celular ou computador
function accessPlatform() {
  const ua = navigator.userAgent;
  if (window.AgendaReminder || window.AgendaFiles || window.AgendaGoogle || /; wv\)/.test(ua)) return 'app';
  return /Mobi|Android|iPhone|iPad/i.test(ua) ? 'mobile' : 'desktop';
}

// Registro de cada acesso (gráficos do painel admin, adm-metrics.js)
async function logAccess() {
  const user = firebase.auth().currentUser;
  if (!user) return;
  const ref = userRef(`stats/accessLog/${toDateStr(new Date())}`).push();
  S.accessRef = ref;
  S.sessionStartTime = Date.now();
  await ref.update({ at: firebase.database.ServerValue.TIMESTAMP, p: accessPlatform() });
  const token = await user.getIdTokenResult();
  if (token.signInProvider) await ref.update({ m: token.signInProvider });
}

async function recordUserAccess() {
  if (!S.currentUser) return;
  logAccess().catch(e => console.warn('Acesso não registrado:', e));
  try {
    const statsRef = userRef('stats');
    await Promise.all([
      statsRef.child('accessCount').transaction(count => (Number(count) || 0) + 1),
      statsRef.child('lastAccessAt').set(firebase.database.ServerValue.TIMESTAMP)
    ]);
  } catch (e) {
    console.warn('Não foi possível registrar o acesso do usuário:', e);
  }
}

async function saveProfile() {
  if (!S.currentUser) return;
  await userRef().update({
    scale: S.userScale || null,
    sounds: S.soundsEnabled
  });
}

function startRealtimeSync() {
  try {
    console.log("[DEBUG] Iniciando startRealtimeSync");
    if (!S.currentUser) return;

    userRef('events').off();
    userRef('events').on('value', (snap) => {
      console.log("[DEBUG] Sincronizando eventos...");
      const raw = snap.exists() ? snap.val() : {};
      S.events = Object.entries(raw).map(([k, v]) => ({ id: k, ...v }));
      if (window.DailyReminder) window.DailyReminder.dataReady('events');
      S.lastRenderedYear = null;
      // Logo após marcar/desmarcar (toggle otimista) o calendário é atualizado
      // em lote, sem travar a interação
      if (Date.now() < (S.statusQuietUntil || 0)) scheduleCalendarRefresh();
      else refreshCalendar();
    });

    userRef('transactions').off();
    userRef('transactions').on('value', (snap) => {
      console.log("[DEBUG] Sincronizando transações...");
      const raw = snap.exists() ? snap.val() : {};
      S.transactions = Object.entries(raw).map(([k, t]) => ({
        ...t,
        id: k,
        amount: roundAmount(t.amount),
        checked: t.checked || false
      }));
      if (window.DailyReminder) window.DailyReminder.dataReady('transactions');
      if (window.FileImport) window.FileImport.ready();
      // Logo após marcar/desmarcar como paga (toggle otimista): só atualiza os
      // totais, sem reconstruir a lista aberta (o card já foi atualizado no lugar)
      const quiet = Date.now() < (S.statusQuietUntil || 0);
      if (!$('modal-finances').classList.contains('hidden')) updateFinanceUI(quiet);
      S.lastRenderedYear = null;
      if (quiet) scheduleCalendarRefresh();
      else refreshCalendar();
    });
  } catch (e) {
    console.error("Error in startRealtimeSync:", e);
  }
}

// Inicia o carregamento logo ao carregar o script (apenas se já tiver idioma definido)
if (localStorage.getItem('agbizu_lang')) {
  showLoading();
}

// ======================== AUTH LOGIC (Unified with ViewGo) ========================
let isLoginMode = true;
let currentAuthStep = 1;

window.resetAuthUI = function () {
  isLoginMode = true;
  currentAuthStep = 1;

  // Resetar inputs
  const inputs = document.querySelectorAll('.login-footer input');
  inputs.forEach(i => i.value = '');

  // Resetar erro
  const errEl = $('login-error');
  if (errEl) errEl.textContent = '';

  // Resetar Hero (Logo/Titulo) e liberar o lock de foco para a próxima sessão
  const screen = $('login-screen');
  if (screen) {
    screen.classList.remove('focused');
    if (typeof screen._resetFocusLock === 'function') screen._resetFocusLock();
  }

  // Aplicar estado visual (Forçar login mode)
  // Como toggleAuthMode inverte, vamos setar isLoginMode false e chamar toggle
  isLoginMode = false;
  toggleAuthMode();
};

window.toggleAuthMode = function () {
  isLoginMode = !isLoginMode;
  currentAuthStep = 1;
  goToAuthStep(1);

  const groupName = $('group-name');
  const groupConfirm = $('group-confirm');
  const emailGroup = $('group-email-step1');
  const passGroup = $('group-password');
  const btnSubmit = $('btn-login-submit');
  const btnNext = $('btn-auth-next');
  const btnToggle = $('txt-toggle');
  const forgotBtn = $('btn-forgot-pass');
  const stepsIndicator = $('auth-steps-indicator');
  const step3 = $('step-3');
  const step4 = $('step-4');
  const titleEl = $('auth-section-title');

  if (isLoginMode) {
    if (titleEl) {
      titleEl.setAttribute('data-i18n', 'login_header_access');
      titleEl.textContent = typeof i18n !== 'undefined' ? i18n.t('login_header_access') : 'Acesso à Conta';
    }

    // Login 2 steps: Email -> Password
    groupName.classList.add('hidden');
    groupConfirm.classList.add('hidden');
    emailGroup.classList.remove('hidden');
    passGroup.classList.remove('hidden');
    stepsIndicator.classList.add('hidden');
    step3.classList.add('hidden');
    if (step4) step4.classList.add('hidden');

    // Move Email to Step 1, Password to Step 2
    $('step-1').appendChild(emailGroup);
    $('step-2').appendChild(passGroup);

    btnSubmit.classList.add('hidden');
    btnNext.classList.remove('hidden');
    btnToggle.innerHTML = i18n.t('login_no_account') || 'Não tem uma conta? <span style="color: var(--primary);">Cadastre-se grátis.</span>';
    if (forgotBtn) forgotBtn.closest('#forgot-pass-wrap')?.classList.remove('hidden');
    $('login-form')?.classList.remove('register-mode');
  } else {
    if (titleEl) {
      titleEl.setAttribute('data-i18n', 'login_header_register');
      titleEl.textContent = typeof i18n !== 'undefined' ? i18n.t('login_header_register') : 'Criar Nova Conta';
    }

    // Register 4 steps: Name -> Email -> Password -> Confirm
    groupName.classList.remove('hidden');
    groupConfirm.classList.remove('hidden');
    emailGroup.classList.remove('hidden');
    passGroup.classList.remove('hidden');
    stepsIndicator.classList.remove('hidden');
    step3.classList.remove('hidden');
    if (step4) step4.classList.remove('hidden');

    // Move Name to Step 1, Email to Step 2, Password to Step 3, Confirm to Step 4
    $('step-1').appendChild(groupName);
    $('step-2').appendChild(emailGroup);
    $('step-3').appendChild(passGroup);
    $('step-4').appendChild(groupConfirm);

    btnSubmit.classList.add('hidden');
    btnNext.classList.remove('hidden');
    btnToggle.innerHTML = i18n.t('login_have_account') || 'Já tem uma conta? <span style="color: var(--primary);">Fazer login</span>';
    if (forgotBtn) forgotBtn.closest('#forgot-pass-wrap')?.classList.add('hidden');
    $('login-form')?.classList.add('register-mode');
  }
  updateStepDots();
  $('login-error').textContent = '';
};

window.nextAuthStep = async function () {
  const maxSteps = isLoginMode ? 2 : 4;
  const errEl = $('login-error');
  errEl.textContent = '';

  // Regex para validação de e-mail real
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  if (currentAuthStep === 1) {
    if (isLoginMode) {
      if (!emailRegex.test($('inp-email').value)) {
        errEl.textContent = i18n.t('err_invalid_email');
        return;
      }
    } else {
      if ($('inp-name').value.trim().length < 3) {
        errEl.textContent = i18n.t('err_short_name');
        return;
      }
    }
  } else if (currentAuthStep === 2) {
    if (!isLoginMode) {
      if (!emailRegex.test($('inp-email').value)) {
        errEl.textContent = i18n.t('err_invalid_email');
        return;
      }
    }
  } else if (currentAuthStep === 3 && !isLoginMode) {
    if ($('inp-pass').value.length < 6) {
      errEl.textContent = i18n.t('login_err_pass');
      return;
    }
  }

  if (currentAuthStep < maxSteps) {
    currentAuthStep++;
    goToAuthStep(currentAuthStep);
  }
};

window.prevAuthStep = function () {
  if (currentAuthStep > 1) {
    currentAuthStep--;
    goToAuthStep(currentAuthStep);
  }
};

function goToAuthStep(step) {
  const wrapper = $('auth-step-wrapper');
  wrapper.style.transform = `translateX(-${(step - 1) * 100}%)`;

  const maxSteps = isLoginMode ? 2 : 4;
  const btnNext = $('btn-auth-next');
  const btnSubmit = $('btn-login-submit');
  const btnBack = $('btn-auth-back');

  btnBack.classList.toggle('hidden', step === 1);

  if (step === maxSteps) {
    btnNext.classList.add('hidden');
    btnSubmit.classList.remove('hidden');
    btnSubmit.querySelector('#txt-login-btn').textContent = isLoginMode ? i18n.t('login_btn') : i18n.t('login_btn_create');
  } else {
    btnNext.classList.remove('hidden');
    btnSubmit.classList.add('hidden');
  }

  updateStepDots();
}

function updateStepDots() {
  const dots = document.querySelectorAll('.step-dot');
  dots.forEach((dot, idx) => {
    dot.classList.toggle('active', idx === currentAuthStep - 1);
    dot.classList.toggle('hidden', isLoginMode); // Hide dots in login mode if simplified
  });
}

let _recoveryCountdownTimer = null;

window.toggleRecovery = function (show) {
  const loginForm = $('login-form');
  const recoveryEl = $('recovery-area');
  const formState = $('recovery-form-state');
  const successState = $('recovery-success-state');

  if (show) {
    if (loginForm) loginForm.classList.add('hidden');
    if (recoveryEl) recoveryEl.classList.remove('hidden');
    // Always start at form state
    if (formState) formState.classList.remove('hidden');
    if (successState) successState.classList.add('hidden');
    const inp = $('inp-recovery-email');
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 120); }
  } else {
    if (loginForm) loginForm.classList.remove('hidden');
    if (recoveryEl) recoveryEl.classList.add('hidden');
    // Clear countdown
    if (_recoveryCountdownTimer) { clearInterval(_recoveryCountdownTimer); _recoveryCountdownTimer = null; }
  }
  const errEl = $('login-error');
  const recErr = $('recovery-error');
  if (errEl) errEl.textContent = '';
  if (recErr) recErr.textContent = '';
};

function _startResendCountdown(seconds = 60) {
  const countdownWrap = $('recovery-countdown-wrap');
  const resendWrap = $('recovery-resend-wrap');
  const countdownNum = $('recovery-countdown');

  if (countdownWrap) countdownWrap.classList.remove('hidden');
  if (resendWrap) resendWrap.classList.add('hidden');
  if (countdownNum) countdownNum.textContent = seconds;

  if (_recoveryCountdownTimer) clearInterval(_recoveryCountdownTimer);
  let remaining = seconds;
  _recoveryCountdownTimer = setInterval(() => {
    remaining--;
    if (countdownNum) countdownNum.textContent = remaining;
    if (remaining <= 0) {
      clearInterval(_recoveryCountdownTimer);
      _recoveryCountdownTimer = null;
      if (countdownWrap) countdownWrap.classList.add('hidden');
      if (resendWrap) resendWrap.classList.remove('hidden');
    }
  }, 1000);
}

async function sendRecoveryEmail() {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const email = ($('inp-recovery-email')?.value || '').trim();
  const errEl = $('recovery-error');
  const btn = $('btn-send-recovery');

  if (errEl) errEl.textContent = '';

  if (!email) {
    if (errEl) errEl.textContent = i18n.t('err_fill_all');
    return;
  }
  if (!emailRegex.test(email)) {
    if (errEl) errEl.textContent = i18n.t('err_invalid_email');
    return;
  }

  // Loading state on button
  if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }
  showLoading('loading_connecting');

  try {
    await firebase.auth().sendPasswordResetEmail(email);
    hideLoading();

    // Show success state
    const formState = $('recovery-form-state');
    const successState = $('recovery-success-state');
    if (formState) formState.classList.add('hidden');
    if (successState) successState.classList.remove('hidden');

    // Show masked email in subtitle
    const sentTo = $('recovery-sent-to');
    if (sentTo) {
      const masked = email.replace(/(.{2}).+(@.+)/, '$1***$2');
      sentTo.textContent = masked;
    }

    // Restart animation by re-cloning the ripple
    const ripple = document.querySelector('.recovery-success-ripple');
    if (ripple) {
      ripple.style.animation = 'none';
      ripple.offsetHeight; // reflow
      ripple.style.animation = '';
    }

    _startResendCountdown(60);
  } catch (error) {
    hideLoading();
    if (btn) { btn.disabled = false; btn.style.opacity = ''; }
    let msg = error.message || i18n.t('login_err_conn');
    if (error.code === 'auth/user-not-found') msg = i18n.t('recovery_err_not_found') || 'Nenhuma conta encontrada com este e-mail.';
    if (error.code === 'auth/invalid-email') msg = i18n.t('err_invalid_email');
    if (error.code === 'auth/too-many-requests') msg = i18n.t('recovery_err_too_many') || 'Muitas tentativas. Aguarde alguns minutos.';
    if (errEl) errEl.textContent = msg;
  }
}

window.resendRecoveryEmail = async function () {
  const btn = $('btn-resend-recovery');
  if (btn) { btn.disabled = true; }
  await sendRecoveryEmail();
  if (btn) { btn.disabled = false; }
};


// Global Auth State Observer
firebase.auth().onAuthStateChanged(async (user) => {
  if (user) {
    console.log("User logged in:", user.uid);
    S.currentUser = user.uid;
    recordUserAccess();

    try {
      const snap = await userRef().once('value');
      const data = snap.val() || {};
      S.userProfile = {
        ...data,
        email: data.email || user.email || '',
        displayName: data.displayName || user.displayName || ''
      };
      S.userScale = data.scale || null;
      S.soundsEnabled = data.sounds !== undefined ? data.sounds : true;
      updateSoundIcon();

      const phoneNumber = data.phoneNumber || '';

      // If new user, initialize basic entry (only if not already written by the register flow)
      // (o registro de acesso acima já pode ter criado o nó: olha o e-mail, não o nó)
      if (!data.email && user.email) {
        await userRef().update({
          email: user.email,
          displayName: data.displayName || user.displayName || '',
          createdAt: data.createdAt || new Date(user.metadata?.creationTime || Date.now()).toISOString()
        });
      } else if (!data.displayName && user.displayName) {
        // Sync auth profile name if Firebase node has an empty one
        await userRef().update({ displayName: user.displayName });
      }

      localStorage.setItem('agbizu_session', user.uid);

      // Check for Admin
      if (user.email === 'maispraticodesenvolvimento@gmail.com') {
        const btn = document.getElementById('btn-admin-panel');
        if (btn) {
          btn.classList.remove('hidden');
          btn.onclick = () => window.location.href = 'adm.html';
        }
      }

      // Phone number is optional — go straight to the app
      S.verifiedPhone = phoneNumber || null;
      S.isPhoneVerified = !!phoneNumber;
      initApp();

    } catch (e) {
      console.error("Error fetching user profile:", e);
      initApp(); // Try to load anyway or show error
    }
  } else {
    console.log("No user session.");
    logout(true); // silent logout
  }
});

window.setFPValue = function (id, val) {
  const el = document.getElementById(id);
  if (!el) return;
  if (id.includes('date')) el.value = fmtDate(val);
  else el.value = val;
};

function initApp() {
  try {
    console.log("[DEBUG] Início do initApp");
    renderSideMenuUser();
    // O cabeçalho deve ser mostrado sempre para que o menu (hambúrguer) esteja visível
    show('scale-bar');

    if (S.userScale) {
      if ($('scale-display')) $('scale-display').textContent = S.userScale.display;
      S.forceScale = false;
    }
    else {
      S.forceScale = true;
    }

    S.currentDate = new Date();
    setView('month');
    startRealtimeSync();

    hide('login-screen');
    show('app-screen');
    if ($('app-screen')) $('app-screen').style.display = 'flex';
    if (typeof window.showAgentFab === 'function') window.showAgentFab();
    initQuickTransactions();
    updateQuickFabVisibility();
    if (window.Shopping) window.Shopping.start();
    if (window.Rewards) window.Rewards.start();

    if (typeof i18n !== 'undefined') i18n.applyToDOM();
    updateSoundIcon();
    runOnboardingFlow();

    // Setup Custom Input Masks (No Popups)
    applyMask('evt-date', 'date');
    applyMask('evt-end-date', 'date');
    applyMask('trans-date', 'date');
    applyMask('evt-time', 'time');
    applyMask('evt-end-time', 'time');
    applyMask('settings-phone', 'phone');
    applyMask('verify-phone', 'phone');

    // Sidebar no desktop: inicia recolhida e expande/recolhe com o mouse
    initSidebarHover();

    // Pequeno delay para não sobrepor outras modais iniciais
    setTimeout(() => {
      showPromotionalToasts();
    }, 1500);

    hideLoading();
    console.log("[DEBUG] initApp finalizado com sucesso");
  } catch (err) {
    console.error("Critical error in initApp:", err);
    hideLoading();
  }
}

// ======================== LOGIN FOCUS BEHAVIOR (Mobile) ========================
// Quando um input da tela de login recebe foco em telas pequenas (<= 640px),
// a classe 'focused' é adicionada ao #login-screen para mover o formulário ao topo,
// ocultando o hero e evitando que o teclado virtual sobreponha os campos.
(function setupLoginFocusBehavior() {
  const loginScreen = document.getElementById('login-screen');
  if (!loginScreen) return;

  // Uma vez que o usuário focar num input pela primeira vez em mobile,
  // o estado "focused" fica permanente até o próximo logout/reset.
  let loginFocusLocked = false;

  function onLoginInputFocus() {
    if (window.innerWidth > 640) return;
    if (!loginFocusLocked) {
      loginFocusLocked = true;
    }
    loginScreen.classList.add('focused');
  }

  // Delega apenas o focusin — o focusout não remove mais a classe após o primeiro foco.
  loginScreen.addEventListener('focusin', (e) => {
    if (e.target.matches('input')) onLoginInputFocus();
  });

  // Expõe reset para ser chamado pelo resetAuthUI ao fazer logout
  loginScreen._resetFocusLock = () => { loginFocusLocked = false; };
})();

// Update the form submission
document.getElementById('login-form').onsubmit = async (e) => {
  e.preventDefault();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const email = $('inp-email').value;
  const pass = $('inp-pass').value;
  const name = $('inp-name').value;
  const confirm = $('inp-confirm').value;
  const errEl = $('login-error');

  errEl.textContent = '';

  const maxSteps = isLoginMode ? 2 : 4;
  if (currentAuthStep < maxSteps) {
    nextAuthStep();
    return;
  }

  if (isLoginMode) {
    if (!email || !pass) {
      errEl.textContent = i18n.t('err_fill_all');
      return;
    }
    if (!emailRegex.test(email)) {
      errEl.textContent = i18n.t('err_invalid_email');
      return;
    }
    showLoading('loading_connecting');
    try {
      await firebase.auth().signInWithEmailAndPassword(email, pass);
    } catch (err) {
      hideLoading();
      errEl.textContent = i18n.t('login_err_wrong') || "E-mail ou senha incorretos.";
      console.error(err);
    }
  } else {
    if (!name || !email || !pass || !confirm) {
      errEl.textContent = i18n.t('err_fill_all');
      return;
    }
    if (!emailRegex.test(email)) {
      errEl.textContent = i18n.t('err_invalid_email');
      return;
    }
    if (pass !== confirm) {
      errEl.textContent = i18n.t('err_pass_mismatch');
      return;
    }
    if (pass.length < 6) {
      errEl.textContent = i18n.t('login_err_pass');
      return;
    }

    showLoading('loading_connecting');
    try {
      // Código de convite digitado: aplicado pelo servidor logo após o primeiro login
      if (window.Rewards) window.Rewards.rememberRegisterCode();
      const result = await firebase.auth().createUserWithEmailAndPassword(email, pass);
      // Update the auth profile first
      await result.user.updateProfile({ displayName: name });
      // Then immediately write to the database so onAuthStateChanged
      // won't race against updateProfile and save an empty displayName
      await firebase.database().ref(`users/${result.user.uid}`).update({
        email: result.user.email,
        displayName: name,
        createdAt: new Date().toISOString()
      });
    } catch (err) {
      hideLoading();
      if (err.code === 'auth/email-already-in-use') {
        errEl.textContent = i18n.t('err_email_exists');
        // Retroceder para a aba de e-mail automaticamente
        currentAuthStep = 2;
        goToAuthStep(2);
      } else {
        errEl.textContent = i18n.t('login_err_conn');
      }
      console.error(err);
    }
  }
};

window.logout = async function (silent = false) {
  if (!silent) {
    closeModal('modal-logout');
    showLoading('loading_wait');
  }

  try {
    await firebase.auth().signOut();
  } catch (e) {
    console.error("Logout error:", e);
  }

  S.currentUser = null; S.userProfile = null; S.userScale = null; S.events = []; S.transactions = []; S.customSeq = [];
  S.accessRef = null;
  if (!silent && window.GoogleLogin) window.GoogleLogin.signOut();
  localStorage.removeItem('agbizu_session');
  if (window.DailyReminder) window.DailyReminder.stop();
  if (window.FileImport) window.FileImport.stop();

  if (!silent) {
    refreshCalendar();
    resetAuthUI();
    show('login-screen');
    hide('app-screen');
    hide('verification-screen');
    if (typeof window.hideAgentFab === 'function') window.hideAgentFab();
    if (window.Shopping) window.Shopping.stop();
    if (window.Rewards) window.Rewards.stop();
    updateQuickFabVisibility();
    hideLoading();
  } else {
    // Mesmo em boot silencioso, precisamos estar no modo login e sem loader
    resetAuthUI();
    show('login-screen');
    hide('app-screen');
    hide('verification-screen');
    hideLoading();
  }
}

// ======================== HOLIDAYS ========================
function isHoliday(date) {
  const holidays = typeof i18n !== 'undefined' ? i18n.t('holidays') : {};
  return holidays[toDateStr(date)] || null;
}

// Cache: o 5º dia útil é consultado para cada dia renderizado (recorrências)
const _fifthBizCache = {};
function getFifthBusinessDay(year, month) {
  const lang = (typeof i18n !== 'undefined' && i18n.lang) ? i18n.lang() : '';
  const key = `${lang}-${year}-${month}`;
  if (!(key in _fifthBizCache)) _fifthBizCache[key] = computeFifthBusinessDay(year, month);
  return _fifthBizCache[key];
}

/** Item marcado como "quinto dia útil": ocorre no 5º dia útil do mês */
function isFifthBizOccurrence(item, targetDate, start) {
  const ds = toDateStr(targetDate);
  if (ds !== getFifthBusinessDay(targetDate.getFullYear(), targetDate.getMonth())) return false;
  if (item.recurrence === 'yearly') return targetDate.getMonth() === start.getMonth();
  return true; // monthly
}

// ---- Formulário: opção "Quinto dia útil" (prefixos 'evt' e 'trans') ----
const FIFTH_BIZ_BLOCKED_REC = ['daily', 'weekly', 'periodo'];

// Data (yyyy-mm-dd) do 5º dia útil do mês digitado no campo (ou do mês em exibição)
function fifthBizDateFromInput(prefix) {
  const raw = parseDate($(prefix + '-date')?.value || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) return getFifthBusinessDay(+m[1], +m[2] - 1);
  const base = S.currentDate || new Date();
  return getFifthBusinessDay(base.getFullYear(), base.getMonth());
}

function snapFifthBizDate(prefix) {
  const cb = $(prefix + '-fifth-biz');
  if (!cb || !cb.checked) return;
  const ds = fifthBizDateFromInput(prefix);
  setFPValue(prefix + '-date', ds);
  if (prefix === 'evt' && typeof updateWorkBadge === 'function') updateWorkBadge(ds);
}

function renderFifthBizHint(prefix) {
  const cb = $(prefix + '-fifth-biz');
  const hint = $(prefix + '-fifth-biz-hint');
  if (!cb || !hint) return;
  if (!cb.checked) { hint.textContent = ''; return; }
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const ds = parseDate($(prefix + '-date')?.value || '');
  const rec = $(prefix + '-recurrence')?.value || 'none';
  const lang = (typeof i18n !== 'undefined' && i18n.lang) ? i18n.lang() : 'pt';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(ds) ? new Date(ds + 'T12:00:00') : null;
  const dateTxt = d ? d.toLocaleDateString(lang === 'en' ? 'en-US' : 'pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  const monthTxt = d ? d.toLocaleDateString(lang === 'en' ? 'en-US' : 'pt-BR', { month: 'long' }) : '';
  const key = rec === 'monthly' ? 'fifth_biz_hint_monthly' : rec === 'yearly' ? 'fifth_biz_hint_yearly' : 'fifth_biz_hint_once';
  hint.textContent = t(key).replace('{date}', dateTxt).replace('{month}', monthTxt);
}

function bindFifthBiz(prefix) {
  const cb = $(prefix + '-fifth-biz');
  if (!cb || cb.dataset.bound) return;
  cb.dataset.bound = '1';
  const dateEl = $(prefix + '-date');
  const rec = $(prefix + '-recurrence');
  cb.addEventListener('change', () => { updateFifthBizUI(prefix); play('click'); });
  if (dateEl) {
    const resnap = () => { if (cb.checked) { snapFifthBizDate(prefix); renderFifthBizHint(prefix); } };
    const clearTransFifthBizOnDateEdit = () => {
      if (prefix === 'trans' && cb.checked) {
        cb.checked = false;
        updateFifthBizUI(prefix, false);
      }
    };
    dateEl.addEventListener('input', () => {
      clearTransFifthBizOnDateEdit();
      if (dateEl.value.length === 10) resnap();
    });
    dateEl.addEventListener('change', () => {
      clearTransFifthBizOnDateEdit();
      resnap();
    });
    dateEl.addEventListener('blur', resnap);
  }
  if (rec) rec.addEventListener('change', () => renderFifthBizHint(prefix));
}

// Aplica o estado do checkbox: ajusta a data, bloqueia recorrências incompatíveis e atualiza a dica
function updateFifthBizUI(prefix, snap = true) {
  bindFifthBiz(prefix);
  const cb = $(prefix + '-fifth-biz');
  if (!cb) return;
  const on = cb.checked;
  const rec = $(prefix + '-recurrence');
  const dateEl = $(prefix + '-date');
  cb.disabled = !!(dateEl && dateEl.disabled);
  cb.closest('.fifth-biz-toggle')?.classList.toggle('disabled', cb.disabled);
  if (on && snap) snapFifthBizDate(prefix);
  if (rec) {
    FIFTH_BIZ_BLOCKED_REC.forEach(v => {
      const o = rec.querySelector(`option[value="${v}"]`);
      if (o) o.disabled = on;
    });
    if (on && FIFTH_BIZ_BLOCKED_REC.includes(rec.value)) {
      rec.value = 'monthly';
      rec.dispatchEvent(new Event('change'));
    }
  }
  renderFifthBizHint(prefix);
}

function computeFifthBusinessDay(year, month) {
  let count = 0;
  for (let day = 1; day <= 31; day++) {
    const d = new Date(year, month, day);
    if (d.getMonth() !== month) break;
    const dow = d.getDay(); // 0 = Sun, 6 = Sat
    if (dow >= 1 && dow <= 5 && !isHoliday(d)) {
      count++;
      if (count === 5) {
        return toDateStr(d);
      }
    }
  }
  return null;
}

/** Returns the daily Bible messages for the current language */
function getMensagensDoDia() {
  if (typeof i18n !== 'undefined') {
    const msgs = i18n.t('daily_messages');
    if (Array.isArray(msgs)) return msgs;
  }
  // Fallback hardcoded PT (shouldn't reach here if i18n loaded)
  return [
    { dia: 1, versiculo: 'João 3:16', mensagem: 'Porque Deus amou o mundo de tal maneira que deu o seu Filho unigênito...', reflexao: 'O amor de Deus é a base do evangelho.' },
    { dia: 2, versiculo: 'Salmos 23:1', mensagem: 'O Senhor é o meu pastor; nada me faltará.', reflexao: 'Deus cuida de nós em todos os momentos.' },
  ];
}

// ======================== SCALE LOGIC ========================
function isDayOff(date, scale) {
  if (!scale) return null;
  if (typeof scale === 'object' && scale.sequence) {
    const ref2 = new Date(scale.referenceDate);
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const start = new Date(ref2.getFullYear(), ref2.getMonth(), ref2.getDate());
    const delta = Math.round((target - start) / 86400000);
    const seq = scale.sequence;
    const idx = ((delta % seq.length) + seq.length) % seq.length;
    return seq[idx] === 0;
  }
  return null;
}
function getWorkStatus(date, scale) {
  if (!scale) return null;
  const off = isDayOff(date, scale);
  return off === null ? null : { isOff: off };
}

// ======================== DATE HELPERS ========================
function toDateStr(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}
function normalizeDate(d) {
  const p = typeof d === 'string' ? new Date(d + 'T12:00:00') : new Date(d);
  return new Date(p.getFullYear(), p.getMonth(), p.getDate());
}
function getDaysInMonth(year, month) {
  const first = new Date(year, month, 1);
  const last = new Date(year, month + 1, 0);
  const days = [];
  // Mês anterior (padding)
  for (let i = first.getDay() - 1; i >= 0; i--) days.push({ date: new Date(year, month, -i), cur: false });
  // Mês atual
  for (let d = 1; d <= last.getDate(); d++) days.push({ date: new Date(year, month, d), cur: true });
  // Mês posterior (padding)
  let nextDay = 1;
  while (days.length < 42) {
    days.push({ date: new Date(year, month + 1, nextDay++), cur: false });
  }
  return days;
}
function fmtMonthYear(date) {
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  return date.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
}

// ======================== EVENTS ========================
function getEventsForDate(d) {
  const targetDate = normalizeDate(d);
  const targetStr = toDateStr(targetDate);
  const result = [];

  S.events.forEach(e => {
    const start = normalizeDate(e.date);
    const end = e.endDate ? normalizeDate(e.endDate) : start;

    // Check if within range for non-recurring events OR 'periodo' span
    if (!e.recurrence || e.recurrence === 'none' || e.recurrence === 'periodo') {
      if (targetDate >= start && targetDate <= end) {
        let finalItem = {
          ...e,
          isIgnored: !!(e.excludedDates && e.excludedDates[targetStr]),
          occurrenceDate: targetStr
        };
        if (e.overrides && e.overrides[targetStr]) {
          finalItem = { ...finalItem, ...e.overrides[targetStr] };
        }
        result.push(finalItem);
      }
      return;
    }

    // Recurring Logic
    if (targetDate < start) {
      if (e.overrides && e.overrides[targetStr]) {
        let finalItem = { ...e, isIgnored: !!(e.excludedDates && e.excludedDates[targetStr]), occurrenceDate: targetStr, ...e.overrides[targetStr] };
        result.push(finalItem);
      }
      return;
    }
    // In recurring events, endDate acts as the series end if it exists. 
    // If the occurrence is on targetDate, we verify if targetDate <= end.
    if (e.endDate && targetDate > end) {
      if (e.overrides && e.overrides[targetStr]) {
        let finalItem = { ...e, isIgnored: !!(e.excludedDates && e.excludedDates[targetStr]), occurrenceDate: targetStr, ...e.overrides[targetStr] };
        result.push(finalItem);
      }
      return;
    }

    let isOccurrence = false;
    if (e.recurrence === 'daily') isOccurrence = true;
    else if (e.recurrence === 'weekly') {
      const diffDays = Math.round((targetDate - start) / 86400000);
      isOccurrence = diffDays % 7 === 0;
    }
    else if (e.recurrence === 'monthly') {
      isOccurrence = e.fifthBizDay
        ? isFifthBizOccurrence(e, targetDate, start)
        : targetDate.getDate() === start.getDate();
    }
    else if (e.recurrence === 'yearly') {
      isOccurrence = e.fifthBizDay
        ? isFifthBizOccurrence(e, targetDate, start)
        : targetDate.getDate() === start.getDate() && targetDate.getMonth() === start.getMonth();
    }

    const hasOverrideOnTarget = !!(e.overrides && e.overrides[targetStr]);

    if (isOccurrence || hasOverrideOnTarget) {
      let finalItem = { ...e, isIgnored: !!(e.excludedDates && e.excludedDates[targetStr]), occurrenceDate: targetStr };
      // Aplicar sobreposição se existir para este dia
      if (e.overrides && e.overrides[targetStr]) {
        finalItem = { ...finalItem, ...e.overrides[targetStr] };
      }
      result.push(finalItem);
    }
  });
  return result;
}

function isVacationDate(date) {
  return getEventsForDate(date).some(e => e.category === 'ferias' && !e.isIgnored);
}

function getTransactionsForDate(d) {
  const targetDate = normalizeDate(d);
  const targetStr = toDateStr(targetDate);
  const result = [];

  S.transactions.forEach(t => {
    const start = normalizeDate(t.date);
    if (targetDate < start) return;

    if (t.date === targetStr) {
      let finalItem = { ...t, isIgnored: !!(t.excludedDates && t.excludedDates[targetStr]), occurrenceDate: targetStr, currentInstallment: 1 };
      if (t.overrides && t.overrides[targetStr]) {
        finalItem = { ...finalItem, ...t.overrides[targetStr] };
      }
      result.push(finalItem);
      return;
    }

    if (!t.recurrence || t.recurrence === 'none') return;

    if (targetDate < start) {
      if (t.overrides && t.overrides[targetStr]) {
        let finalItem = { ...t, isIgnored: !!(t.excludedDates && t.excludedDates[targetStr]), occurrenceDate: targetStr, ...t.overrides[targetStr] };
        result.push(finalItem);
      }
      return;
    }

    let isOccurrence = false;
    let currentInstallment = 0;

    if (t.recurrence === 'daily') {
      isOccurrence = true;
      const diffDays = Math.round((targetDate - start) / 86400000);
      currentInstallment = diffDays + 1;
    }
    else if (t.recurrence === 'weekly') {
      const diffDays = Math.round((targetDate - start) / 86400000);
      isOccurrence = diffDays % 7 === 0;
      currentInstallment = Math.floor(diffDays / 7) + 1;
    }
    else if (t.recurrence === 'monthly') {
      const targetMonth = targetDate.getMonth();
      const targetYear = targetDate.getFullYear();
      // dueDay: vencimento 29, 30 ou 31 cuja 1ª parcela caiu num mês mais curto
      const startDay = t.dueDay || start.getDate();
      const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
      const effectiveDay = Math.min(startDay, daysInTargetMonth);

      isOccurrence = t.fifthBizDay
        ? isFifthBizOccurrence(t, targetDate, start)
        : targetDate.getDate() === effectiveDay;
      if (isOccurrence) {
        currentInstallment = (targetYear - start.getFullYear()) * 12 + (targetMonth - start.getMonth()) + 1;
      }
    }
    else if (t.recurrence === 'yearly') {
      const targetMonth = targetDate.getMonth();
      const targetYear = targetDate.getFullYear();
      const startMonth = start.getMonth();
      const startDay = t.dueDay || start.getDate();

      if (targetMonth === startMonth) {
        const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
        const effectiveDay = Math.min(startDay, daysInTargetMonth);
        isOccurrence = t.fifthBizDay
          ? isFifthBizOccurrence(t, targetDate, start)
          : targetDate.getDate() === effectiveDay;

        if (isOccurrence) {
          currentInstallment = targetYear - start.getFullYear() + 1;
        }
      }
    }

    if (t.installments > 0) {
      if (currentInstallment > t.installments || currentInstallment < 1) {
        isOccurrence = false;
      }
    }

    const hasOverrideOnTarget = !!(t.overrides && t.overrides[targetStr]);

    if (isOccurrence || hasOverrideOnTarget) {
      let finalItem = { ...t, isIgnored: !!(t.excludedDates && t.excludedDates[targetStr]), occurrenceDate: targetStr, currentInstallment };
      if (t.overrides && t.overrides[targetStr]) {
        finalItem = { ...finalItem, ...t.overrides[targetStr] };
      }
      result.push(finalItem);
    }
  });
  return result;
}

async function addEvent(data) {
  const ev = { id: uid(), createdAt: new Date().toISOString(), ...data };
  S.events.push(ev);
  await userRef(`events/${ev.id}`).set(ev);
  showToast(typeof i18n !== 'undefined' ? i18n.t('event_added_toast') : 'Evento adicionado');
}

async function updateEvent(id, data) {
  const existing = S.events.find(e => e.id === id);
  if (!existing) return;
  const updated = { ...existing, ...data, updatedAt: new Date().toISOString() };
  S.events = S.events.map(e => e.id === id ? updated : e);
  await userRef(`events/${id}`).set(updated);
}

async function deleteEvent(id) {
  await userRef(`events/${id}`).remove();
}

// Removido generateRecurring pois agora é virtual.
function uid() { return Date.now() + '-' + Math.random().toString(36).slice(2, 9); }

// ======================== DOM & RENDERING ========================
window.goToViewGo = () => { window.location.href = 'https://www.viewgo.com.br/login'; };
window.closeAnyModal = () => document.querySelectorAll('.modal-overlay:not(.hidden)').forEach(m => closeModal(m.id));

function $(id) { return document.getElementById(id); }
function show(id) {
  const el = $(id);
  if (el) {
    el.classList.remove('hidden');
    if (el.classList.contains('form-error')) el.style.display = 'block';
  }
}
function hide(id) { const el = $(id); if (el) el.classList.add('hidden'); }
const catColor = (cat) => ({ evento: '#3b82f6', aniversario: '#ec4899', trabalho: '#22c55e', pessoal: '#a855f7', saude: '#ef4444', estudo: '#f59e0b', ferias: '#0d9488', reuniao: '#2563eb', audiencia: '#7c3aed' })[cat] || '#3b82f6';

let lastModalOpen = 0;
function openModal(id) {
  const now = Date.now();
  if (now - lastModalOpen < 400) return;
  lastModalOpen = now;

  // Garantir que nenhum outro modal esteja aberto antes de abrir o novo
  window.closeAnyModal();

  // Limpar os toasts (removendo visíveis) para não conflitar com modals de inicialização
  const toastContainer = document.getElementById('toast-container');
  if (toastContainer) toastContainer.innerHTML = '';

  const el = $(id);
  if (el) {
    el.classList.remove('hidden');
    play('modal');
    if (typeof window.hideAgentFab === 'function') window.hideAgentFab();
    updateQuickFabVisibility();
    trackAction('open_modal_' + id);
  }
}

function closeModal(id) {
  console.log("debug: fechou side-menu");
  const el = $(id); if (!el) return;

  if (id === 'modal-confirm') el.classList.remove('cart-close-confirm');

  const sheet = el.querySelector('.modal-sheet');
  if (sheet) {
    sheet.style.transform = 'translateY(0)'; // Reseta para a próxima abertura
    sheet.style.transition = '';
  }
  el.classList.add('hidden');
  S.lastModalClose = Date.now();

  // Show FAB only if NO other modal is open
  setTimeout(() => {
    const anyActiveModal = document.querySelector('.modal-overlay:not(.hidden)');
    const sideMenuOpen = document.getElementById('side-menu')?.classList.contains('active');
    if (!anyActiveModal && !sideMenuOpen && typeof window.showAgentFab === 'function') {
      window.showAgentFab();
    }
    updateQuickFabVisibility();
  }, 100);
}

function toggleSideMenu(open) {
  const menu = $('side-menu');
  const overlay = $('side-menu-overlay');
  const session = localStorage.getItem('agbizu_session');

  if (open) {
    menu.classList.add('active');
    overlay.classList.remove('hidden');
    if (session && typeof window.hideAgentFab === 'function') window.hideAgentFab();
    updateQuickFabVisibility();
    play('modal');
  } else {
    menu.classList.remove('active');
    overlay.classList.add('hidden');
    const content = document.querySelector('.side-menu-content');
    if (content) {
      setTimeout(() => { content.scrollTop = 0; }, 300);
    }
    if (session && typeof window.showAgentFab === 'function') window.showAgentFab();
    updateQuickFabVisibility();
  }
}

window.closeAnyModal = () => {
  toggleSideMenu(false);
  ['modal-day', 'modal-event', 'modal-search', 'modal-scale', 'modal-logout', 'modal-onboarding-sound', 'modal-bible', 'modal-lang', 'modal-finances', 'modal-transaction', 'modal-confirm', 'modal-recurrence-choice', 'modal-quick-trans', 'modal-cart', 'modal-cart-item', 'modal-cart-finish', 'modal-cart-check', 'modal-scanner', 'modal-profile', 'modal-withdraw', 'modal-daily', 'modal-import'].forEach(closeModal);
};

window.showRecurrenceChoiceModal = function (onOnlyThis, onAll, hideOnlyThis = false) {
  play('click');
  if (typeof i18n !== 'undefined') i18n.applyToDOM();

  const btnOnlyThis = $('btn-save-recurring-instance');
  if (btnOnlyThis) {
    if (hideOnlyThis) btnOnlyThis.classList.add('hidden');
    else btnOnlyThis.classList.remove('hidden');
  }

  $('btn-save-recurring-all').onclick = () => {
    closeModal('modal-recurrence-choice');
    onAll();
  };
  $('btn-save-recurring-instance').onclick = () => {
    closeModal('modal-recurrence-choice');
    onOnlyThis();
  };
  $('btn-cancel-recurring-choice').onclick = () => {
    closeModal('modal-recurrence-choice');
  };

  openModal('modal-recurrence-choice');
};

window.showConfirmModal = function (titleKey, descKey, onConfirm, actionLabels = {}) {
  play('click');
  const t = (k) => typeof i18n !== 'undefined' ? (i18n.t(k) || k) : k;
  actionLabels = actionLabels || {};
  if ($('confirm-title')) $('confirm-title').textContent = t(titleKey);
  if ($('confirm-desc')) $('confirm-desc').textContent = t(descKey);

  const cancelLabelKey = actionLabels.cancel || 'btn_cancel';
  const confirmLabelKey = actionLabels.confirm || 'btn_delete';
  if ($('btn-cancel-confirm')) {
    $('btn-cancel-confirm').setAttribute('data-i18n', cancelLabelKey);
    $('btn-cancel-confirm').textContent = t(cancelLabelKey);
  }
  if ($('btn-agree-confirm')) {
    $('btn-agree-confirm').setAttribute('data-i18n', confirmLabelKey);
    $('btn-agree-confirm').textContent = t(confirmLabelKey);
  }

  if ($('btn-agree-confirm')) {
    let confirmed = false;
    $('btn-agree-confirm').onclick = async (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (confirmed) return;
      confirmed = true;
      closeModal('modal-confirm');
      if (onConfirm) await onConfirm();
    };
  }

  if ($('btn-cancel-confirm')) {
    $('btn-cancel-confirm').onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      closeModal('modal-confirm');
    };
  }

  openModal('modal-confirm');
};

/** Atualiza o calendário em lote (vários toggles seguidos = uma renderização) */
let _calRefreshTimer = null;
function scheduleCalendarRefresh(delay = 250) {
  clearTimeout(_calRefreshTimer);
  _calRefreshTimer = setTimeout(() => {
    _calRefreshTimer = null;
    S.lastRenderedYear = null;
    refreshCalendar();
  }, delay);
}

function refreshCalendar() {
  if (S.viewMode === 'month') {
    renderMonthView();
    updateGlobalFinanceSummary();
  } else if (S.viewMode === 'week') {
    renderWeekView();
  } else if (S.viewMode === 'year') {
    renderYearView();
  } else if (S.viewMode === 'ai') {
    // AI view logic if needed, currently just Hello World
  }
}

function updateGlobalFinanceSummary() {
  const m = S.currentDate.getMonth();
  const y = S.currentDate.getFullYear();

  // Para o resumo global, precisamos considerar as recorrentes no mês
  let totalInc = 0, totalExp = 0;
  let totalPaid = 0, totalPending = 0;

  // Opção simplificada: iterar todos os dias do mês
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(y, m, i);
    const trs = getTransactionsForDate(d);
    trs.forEach(t => {
      const isPaid = (t.overrides && t.overrides[t.occurrenceDate || toDateStr(d)] && t.overrides[t.occurrenceDate || toDateStr(d)].checked !== undefined)
        ? t.overrides[t.occurrenceDate || toDateStr(d)].checked
        : !!t.checked;

      if (t.isIgnored) return;
      if (t.type === 'income') {
        totalInc += t.amount;
      } else if (t.type === 'expense') {
        totalExp += t.amount;
        if (isPaid) totalPaid += t.amount;
        else totalPending += t.amount;
      } else if (t.type === 'postponed') {
        // Atua reduzindo o total de despesas que PRECISAM ser pagas NESTE mês
        totalExp -= t.amount;
      }
    });
  }

  const incomeEl = $('glb-total-income');
  const expenseEl = $('glb-total-expenses');
  const balanceEl = $('glb-total-balance');
  const paidEl = $('glb-total-paid');
  const pendingEl = $('glb-total-pending');

  if (incomeEl) incomeEl.textContent = formatVal(totalInc);
  if (expenseEl) expenseEl.textContent = formatVal(totalExp);
  if (balanceEl) balanceEl.textContent = formatVal(totalInc - totalExp);
  if (paidEl) paidEl.textContent = formatVal(totalPaid);
  if (pendingEl) pendingEl.textContent = formatVal(totalPending);

  // Calcula valores p/ espelhos (Somente visual, sem afetar cálculos core)
  let mirrorOut = 0, mirrorIn = 0;
  const trsAll = [];
  for (let i = 1; i <= daysInMonth; i++) {
    getTransactionsForDate(new Date(y, m, i)).forEach(t => {
      if (t.isIgnored) return;
      if (t.type === 'postponed') mirrorOut += t.amount;
      if (t.type === 'expense' && t.desc && t.desc.includes('Déficit')) mirrorIn += t.amount;
    });
  }

  const glbMIn = $('mirror-postponed-in');
  const glbMOut = $('mirror-postponed-out');
  const glbMWrap = $('mirrors-wrapper');
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  if (glbMWrap) {
    if (mirrorIn > 0 || mirrorOut > 0) glbMWrap.classList.remove('hidden');
    else glbMWrap.classList.add('hidden');
  }

  if (glbMIn) {
    if (mirrorIn > 0) {
      glbMIn.classList.remove('hidden');
      $('val-mirror-in').textContent = formatVal(mirrorIn);
      if ($('lbl-mirror-in')) $('lbl-mirror-in').textContent = t('finance_deficit_received');
    } else glbMIn.classList.add('hidden');
  }
  if (glbMOut) {
    if (mirrorOut > 0) {
      glbMOut.classList.remove('hidden');
      $('val-mirror-out').textContent = formatVal(mirrorOut);
      if ($('lbl-mirror-out')) $('lbl-mirror-out').textContent = t('finance_postponed_sent');
    } else glbMOut.classList.add('hidden');
  }

  // Também atualiza o resumo do Agente
  const aiIncEl = $('ai-glb-total-income');
  const aiExpEl = $('ai-glb-total-expenses');
  const aiBalEl = $('ai-glb-total-balance');
  const aiPaidEl = $('ai-glb-total-paid');
  const aiPendingEl = $('ai-glb-total-pending');

  if (aiIncEl) aiIncEl.textContent = formatVal(totalInc);
  if (aiExpEl) aiExpEl.textContent = formatVal(totalExp);
  if (aiBalEl) aiBalEl.textContent = formatVal(totalInc - totalExp);
  if (aiPaidEl) aiPaidEl.textContent = formatVal(totalPaid);
  if (aiPendingEl) aiPendingEl.textContent = formatVal(totalPending);

  // Helper para 5º dia útil
  function getFifthWorkingDay(year, month) {
    let count = 0;
    let day = 1;
    while (count < 5) {
      let d = new Date(year, month, day);
      let dayOfWeek = d.getDay(); // 0: Sun, 6: Sat
      if (dayOfWeek !== 0 && dayOfWeek !== 6) {
        count++;
      }
      if (count < 5) day++;
    }
    return new Date(year, month, day);
  }

  // LOGICA PARA SALDO NEGATIVO (CARRY OVER)
  const balance = totalInc - totalExp;
  const carryOverContainer = $('carry-over-container');
  const carryOverText = $('carry-over-text');

  if (balance < 0) {
    if (carryOverContainer) carryOverContainer.classList.remove('hidden');
    if (carryOverText) {
      const nextMonthDate = new Date(y, m + 1, 1);
      const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
      const nextMonthName = nextMonthDate.toLocaleDateString(locale, { month: 'long' });
      const coFull = (typeof i18n !== 'undefined' ? i18n.t('carry_over_btn_prefix') : '') || 'Postergar saldo negativo para ';
      const coShort = (typeof i18n !== 'undefined' ? i18n.t('carry_over_btn_short') : '') || 'Postergar para';
      // Texto completo em telas maiores e resumido em telas pequenas (ver viewgo-theme.css)
      carryOverText.innerHTML = '';
      const spFull = document.createElement('span');
      spFull.className = 'txt-full';
      spFull.textContent = `${coFull.trim()} ${nextMonthName}`;
      const spShort = document.createElement('span');
      spShort.className = 'txt-short';
      spShort.textContent = `${coShort.trim()} ${nextMonthName}`;
      carryOverText.append(spFull, spShort);

      // Armazena valor absoluto do saldo para o botão
      $('btn-carry-over').onclick = async (e) => {
        if (e) e.stopPropagation();
        const absValue = roundAmount(Math.abs(balance));
        const currentMonthName = new Date(y, m, 1).toLocaleDateString(locale, { month: 'long' });
        const lastDayOfMonth = new Date(y, m + 1, 0); // Último dia do mês atual

        play('click');
        showLoading('Aguarde...');

        // 1. Lança a entrada "Postergado" no dia 30/ultimo do mês atual para zerar o saldo
        const postponedId = 'post-' + Date.now();
        const rollId = 'roll-' + (Date.now() + 1);

        const postponedData = {
          id: postponedId,
          type: 'postponed',
          desc: `Postergação de Déficit para ${nextMonthName}`,
          amount: absValue,
          date: toDateStr(lastDayOfMonth),
          createdAt: new Date().toISOString(),
          linkedId: rollId // Link para desfazer
        };
        await userRef(`transactions/${postponedId}`).set(postponedData);

        // 2. Lança a despesa no 5º dia útil do próximo mês
        const nextMonthYear = nextMonthDate.getFullYear();
        const nextMonthMon = nextMonthDate.getMonth();
        const fifthWorkingDay = getFifthWorkingDay(nextMonthYear, nextMonthMon);

        const rollData = {
          id: rollId,
          type: 'expense',
          desc: `Déficit de ${currentMonthName}`,
          amount: absValue,
          date: toDateStr(fifthWorkingDay),
          createdAt: new Date().toISOString(),
          linkedId: postponedId // Link para desfazer bi-direcional
        };
        await userRef(`transactions/${rollId}`).set(rollData);

        hideLoading();
        notify(`Saldo de ${formatVal(absValue)} postergado para ${nextMonthName}!`);

        // Força atualização total
        setTimeout(() => refreshCalendar(), 500);
      };
    }
  } else {
    if (carryOverContainer) carryOverContainer.classList.add('hidden');
  }

  // Também atualiza o modal (caso esteja aberto)
  const finIncEl = $('fin-total-income');
  const finExpEl = $('fin-total-expenses');
  const finBalEl = $('fin-total-balance');

  if (finIncEl) finIncEl.textContent = formatVal(totalInc);
  if (finExpEl) finExpEl.textContent = formatVal(totalExp);
  if (finBalEl) finBalEl.textContent = formatVal(totalInc - totalExp);
}

function renderMonthView() {
  const y = S.currentDate.getFullYear();
  // Se mudou o ano, regera os 12 slides
  if (S.lastRenderedYear !== y) {
    initMonthSwiper(y);
    S.lastRenderedYear = y;
  }

  const m = S.currentDate.getMonth();
  const wrapper = $('month-slides-wrapper');
  if (wrapper) {
    wrapper.style.transform = `translateX(-${m * 100}%)`;
    $('month-title').textContent = fmtMonthYear(S.currentDate);
  }
}

function initMonthSwiper(year) {
  const wrapper = $('month-slides-wrapper');
  if (!wrapper) return;
  wrapper.innerHTML = '';

  // Render weekday headers with i18n
  const wdEl = $('cal-weekdays');
  if (wdEl) {
    const wd = typeof i18n !== 'undefined' ? i18n.t('weekdays') : ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    wdEl.innerHTML = wd.map(d => `<div>${d}</div>`).join('');
  }

  const dayMore = typeof i18n !== 'undefined' ? i18n.t('day_more') : 'mais';

  for (let m = 0; m < 12; m++) {
    const slide = document.createElement('div');
    slide.className = 'month-slide';
    const date = new Date(year, m, 1);
    const days = getDaysInMonth(year, m);
    const today = toDateStr(new Date());
    const fifthBizDayStr = getFifthBusinessDay(year, m);

    days.forEach(({ date: d, cur }) => {
      const cell = document.createElement('div');
      cell.className = 'day-cell' + (!cur ? ' other-month' : '');

      if (!cur) {
        cell.style.pointerEvents = 'none';
        slide.appendChild(cell);
        return;
      }

      const ds = toDateStr(d);
      const ws = getWorkStatus(d, S.userScale);
      const evs = getEventsForDate(d);
      const trs = getTransactionsForDate(d);
      const isVacation = evs.some(e => e.category === 'ferias' && !e.isIgnored);
      const isFifthBizDay = (ds === fifthBizDayStr);

      const isOffDay = isVacation || !!ws?.isOff;
      cell.className += (ds === today ? ' today' : '') + (isVacation ? ' off-day vacation-day' : (ws ? (ws.isOff ? ' off-day' : ' work-day') : '')) + (isFifthBizDay ? ' fifth-biz-day' : '');

      let pillsHtml = '';
      const allItems = [
        ...evs.filter(e => !e.isIgnored).map(ev => ({
          type: 'event',
          title: ev.title,
          time: ev.time,
          color: catColor(ev.category),
          completed: !!ev.completed
        })),
        ...trs.filter(t => !t.isIgnored).map(t => ({
          type: 'finance',
          title: t.desc,
          amount: t.amount,
          color: (t.type === 'postponed' || (t.desc && t.desc.includes('Déficit'))) ? '#6d28d9' : (t.type === 'income' ? '#16a34a' : '#dc2626'),
          completed: !!t.checked
        }))
      ];

      pillsHtml = allItems.slice(0, 2).map(item => {
        const text = item.type === 'event'
          ? (item.time ? item.time + ' ' : '') + item.title
          : (item.type === 'finance' ? (item.color === '#16a34a' ? '+' : '-') + ' ' + formatVal(item.amount) + ' ' + item.title : '');
        const style = item.completed ? 'text-decoration: line-through; opacity: 0.5;' : '';
        return `<div class="day-event-pill" style="background:${item.color}; ${style}">${text}</div>`;
      }).join('');

      cell.innerHTML = `
        <div class="day-num">
          <span>${d.getDate()}</span>
          <span class="day-badges-right">
            ${(isFifthBizDay ? '<span class="fifth-biz-badge" title="5º Dia Útil - Pagamento"><span class="material-symbols-outlined">attach_money</span></span>' : '')}
            ${(isHoliday(d) ? '<span class="day-holiday-badge">F</span>' : '')}
          </span>
        </div>
        ${(isHoliday(d) ? `<div class="day-holiday-name">${isHoliday(d)}</div>` : '')}
        <div class="day-events-wrap">
          ${pillsHtml}
          ${(allItems.length > 2 ? `<div class="day-more">+${allItems.length - 2} ${dayMore}</div>` : '')}
        </div>
        ${(isVacation || (ws && S.userScale) ? `<div class="day-work-dot ${isOffDay ? 'off' : 'work'}" aria-label="${i18n.t(isOffDay ? 'tutorial_off_dot' : 'tutorial_work_dot')}"></div>` : '')}
      `;
      cell.onclick = (e) => { e.stopPropagation(); play('click'); openDayModal(d); };
      slide.appendChild(cell);
    });
    wrapper.appendChild(slide);
  }
}

// ======================== WEEK VIEW ========================
// Semana de domingo a sábado. Eventos com horário viram cards posicionados
// na grade (intervalos de 30 min); eventos sem horário, feriados e finanças
// (que não têm horário) ficam na faixa "Dia todo" de cada dia.
const WEEK_SLOT_MIN = 30;
const WEEK_DAY_MIN = 24 * 60;
const WEEK_DEFAULT_DURATION = 60; // evento sem hora de término
const WEEK_ALLDAY_MAX = 3;        // itens visíveis por dia na faixa "Dia todo"
let _weekNowTimer = null;
let _weekScrolledKey = null;
let _weekItems = { events: [], finances: [] };

function getWeekStart(d) {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - s.getDay());
  return s;
}

function weekTimeToMin(t) {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

function weekMinToTime(m) {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

function fmtWeekTitle(start) {
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const full = { day: 'numeric', month: 'short', year: 'numeric' };
  if (start.getMonth() === end.getMonth()) {
    return `${start.getDate()} – ${end.toLocaleDateString(locale, full)}`;
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${start.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString(locale, full)}`;
  }
  return `${start.toLocaleDateString(locale, full)} – ${end.toLocaleDateString(locale, full)}`;
}

/** Título resumido (telas menores): "10–16, jan, 2027" — mês sempre com 3 letras.
 *  Semana entre meses: "27–2, dez–jan, 2027"; entre anos: "27–2, dez–jan, 2026–27". */
function fmtWeekTitleShort(start) {
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const mon = (d) => d.toLocaleDateString(locale, { month: 'short' }).replace('.', '').slice(0, 3);
  const days = `${start.getDate()}–${end.getDate()}`;
  const months = start.getMonth() === end.getMonth() ? mon(start) : `${mon(start)}–${mon(end)}`;
  const years = start.getFullYear() === end.getFullYear()
    ? String(end.getFullYear())
    : `${start.getFullYear()}–${String(end.getFullYear()).slice(2)}`;
  return `${days}, ${months}, ${years}`;
}

/** Faixa de minutos {s, e} que o evento ocupa no dia ds, ou null se for "dia todo". */
function getWeekEventRange(ev, ds) {
  const startMin = weekTimeToMin(ev.time);
  if (startMin === null) return null;
  let endMin = weekTimeToMin(ev.endTime);

  // Evento único que atravessa vários dias: 1º dia até 24h, último a partir de 0h,
  // dias intermediários ficam em "Dia todo".
  const isSpan = (!ev.recurrence || ev.recurrence === 'none') && ev.endDate && ev.endDate !== ev.date;
  if (isSpan) {
    const isFirst = ds === ev.date;
    const isLast = ds === ev.endDate;
    if (!isFirst && !isLast) return null;
    const s = isFirst ? startMin : 0;
    let e = isLast ? (endMin ?? WEEK_DAY_MIN) : WEEK_DAY_MIN;
    if (e <= s) e = Math.min(s + WEEK_DEFAULT_DURATION, WEEK_DAY_MIN);
    return { s, e };
  }

  if (endMin === null || endMin <= startMin) endMin = Math.min(startMin + WEEK_DEFAULT_DURATION, WEEK_DAY_MIN);
  return { s: startMin, e: endMin };
}

/** Distribui blocos sobrepostos lado a lado (lane = coluna, lanes = total no grupo). */
function layoutWeekBlocks(blocks) {
  blocks.sort((a, b) => a.s - b.s || b.e - a.e);
  const clusters = [];
  let cluster = [];
  let clusterEnd = -1;
  blocks.forEach(b => {
    const visEnd = Math.max(b.e, b.s + WEEK_SLOT_MIN);
    if (cluster.length && b.s >= clusterEnd) {
      clusters.push(cluster);
      cluster = [];
      clusterEnd = -1;
    }
    cluster.push(b);
    clusterEnd = Math.max(clusterEnd, visEnd);
  });
  if (cluster.length) clusters.push(cluster);

  clusters.forEach(c => {
    const laneEnds = [];
    c.forEach(b => {
      const visEnd = Math.max(b.e, b.s + WEEK_SLOT_MIN);
      let lane = laneEnds.findIndex(end => end <= b.s);
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(visEnd); }
      else laneEnds[lane] = visEnd;
      b.lane = lane;
    });
    c.forEach(b => { b.lanes = laneEnds.length; });
  });
  return blocks;
}

function financeColor(t) {
  if (t.type === 'postponed' || (t.desc && t.desc.includes('Déficit'))) return '#6d28d9';
  return t.type === 'income' ? '#16a34a' : '#dc2626';
}

function renderWeekView() {
  const head = $('week-head');
  const allday = $('week-allday');
  const grid = $('week-grid');
  if (!head || !allday || !grid) return;

  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const wd = typeof i18n !== 'undefined' ? i18n.t('weekdays') : ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const dayMore = t('day_more') || 'mais';
  const start = getWeekStart(S.currentDate);
  const todayStr = toDateStr(new Date());
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));

  $('week-title').innerHTML =
    `<span class="wk-title-full">${escHtml(fmtWeekTitle(start))}</span>` +
    `<span class="wk-title-short">${escHtml(fmtWeekTitleShort(start))}</span>`;
  _weekItems = { events: [], finances: [] };

  // ---- Cabeçalho dos dias ----
  let headHtml = '<div class="week-gutter"></div>';
  days.forEach(d => {
    const ds = toDateStr(d);
    const ws = getWorkStatus(d, S.userScale);
    const isVacation = isVacationDate(d);
    const isOffDay = isVacation || !!ws?.isOff;
    headHtml += `
      <button type="button" class="week-dayhead${ds === todayStr ? ' today' : ''}" data-date="${ds}">
        <span class="week-dow">${escHtml(wd[d.getDay()])}</span>
        <span class="week-dnum">${d.getDate()}</span>
        ${(isVacation || ws) ? `<span class="week-work ${isOffDay ? 'off' : 'work'}">${escHtml(t(isOffDay ? 'badge_off' : 'badge_work'))}</span>` : ''}
      </button>`;
  });
  head.innerHTML = headHtml;

  // ---- Faixa "Dia todo" + blocos com horário ----
  let alldayHtml = `<div class="week-gutter week-allday-label">${escHtml(t('week_all_day'))}</div>`;
  let colsHtml = '';

  days.forEach(d => {
    const ds = toDateStr(d);
    const evs = getEventsForDate(d).filter(e => !e.isIgnored);
    const trs = getTransactionsForDate(d).filter(tr => !tr.isIgnored);
    const holiday = isHoliday(d);

    const alldayItems = [];
    const blocks = [];

    if (holiday) alldayItems.push(`<div class="week-chip week-holiday" title="${escHtml(holiday)}">${escHtml(holiday)}</div>`);

    evs.forEach(ev => {
      const idx = _weekItems.events.push({ ev, date: d }) - 1;
      const range = getWeekEventRange(ev, ds);
      if (!range) {
        alldayItems.push(`
          <button type="button" class="week-chip week-ev-chip${ev.completed ? ' done' : ''}" data-ev="${idx}"
            style="--c:${catColor(ev.category)}" title="${escHtml(ev.title || '')}">${escHtml(ev.title || '')}</button>`);
      } else {
        blocks.push({ ...range, ev, idx });
      }
    });

    trs.forEach(tr => {
      const idx = _weekItems.finances.push({ t: tr, date: d }) - 1;
      const sign = tr.type === 'income' ? '+' : '-';
      const label = `${sign} ${formatVal(tr.amount)} ${tr.desc || ''}`;
      alldayItems.push(`
        <button type="button" class="week-chip week-fin-chip${tr.checked ? ' done' : ''}" data-fin="${idx}"
          style="--c:${financeColor(tr)}" title="${escHtml(label)}">
          <span class="week-fin-amount">${sign}${escHtml(formatVal(tr.amount))}</span>
          <span class="week-fin-desc">${escHtml(tr.desc || '')}</span>
        </button>`);
    });

    const visible = alldayItems.slice(0, WEEK_ALLDAY_MAX).join('');
    const more = alldayItems.length > WEEK_ALLDAY_MAX
      ? `<button type="button" class="week-more" data-date="${ds}">+${alldayItems.length - WEEK_ALLDAY_MAX} ${escHtml(dayMore)}</button>`
      : '';
    alldayHtml += `<div class="week-allday-cell${ds === todayStr ? ' today' : ''}" data-date="${ds}">${visible}${more}</div>`;

    // Cards de eventos com horário
    const cards = layoutWeekBlocks(blocks).map(b => {
      const top = (b.s / WEEK_DAY_MIN) * 100;
      const height = (Math.max(b.e - b.s, WEEK_SLOT_MIN) / WEEK_DAY_MIN) * 100;
      const width = 100 / b.lanes;
      const left = b.lane * width;
      const short = (b.e - b.s) <= WEEK_SLOT_MIN;
      const startLbl = weekMinToTime(b.s);
      const endLbl = b.e >= WEEK_DAY_MIN ? '24:00' : weekMinToTime(b.e);
      return `
        <button type="button" class="week-event${short ? ' short' : ''}${b.ev.completed ? ' done' : ''}" data-ev="${b.idx}"
          style="--c:${catColor(b.ev.category)}; top:${top}%; height:${height}%; left:calc(${left}% + 2px); width:calc(${width}% - 4px);"
          title="${escHtml(`${startLbl} – ${endLbl} ${b.ev.title || ''}`)}">
          <span class="week-event-time">${startLbl}${short ? '' : ` – ${endLbl}`}</span>
          <span class="week-event-title">${escHtml(b.ev.title || '')}</span>
        </button>`;
    }).join('');

    colsHtml += `<div class="week-col${ds === todayStr ? ' today' : ''}" data-date="${ds}">${cards}</div>`;
  });
  allday.innerHTML = alldayHtml;

  // ---- Coluna de horários (30 em 30 min) + colunas dos dias ----
  let timesHtml = '<div class="week-times">';
  for (let m = 0; m < WEEK_DAY_MIN; m += WEEK_SLOT_MIN) {
    timesHtml += `<div class="week-time${m % 60 ? ' half' : ''}" style="top:${(m / WEEK_DAY_MIN) * 100}%">${m === 0 ? '' : weekMinToTime(m)}</div>`;
  }
  timesHtml += '</div>';
  grid.innerHTML = timesHtml + colsHtml;

  updateWeekNowLine();
  startWeekNowTimer();

  // Rola até um horário útil só ao abrir/trocar de semana (não em cada sincronização)
  const weekKey = toDateStr(start);
  if (_weekScrolledKey !== weekKey) {
    _weekScrolledKey = weekKey;
    const body = $('week-body');
    const top = body.querySelector('.week-top');
    const isCurrentWeek = days.some(d => toDateStr(d) === todayStr);
    const now = new Date();
    const targetMin = isCurrentWeek ? Math.max(0, now.getHours() * 60 + now.getMinutes() - 60) : 7 * 60;
    requestAnimationFrame(() => {
      body.scrollTop = grid.offsetTop - (top ? top.offsetHeight : 0) + (targetMin / WEEK_DAY_MIN) * grid.offsetHeight;
    });
  }
}

/** Linha vermelha do horário atual na coluna de hoje. */
function updateWeekNowLine() {
  const grid = $('week-grid');
  if (!grid) return;
  grid.querySelectorAll('.week-now').forEach(n => n.remove());
  const col = grid.querySelector(`.week-col[data-date="${toDateStr(new Date())}"]`);
  if (!col) return;
  const now = new Date();
  const line = document.createElement('div');
  line.className = 'week-now';
  line.style.top = `${((now.getHours() * 60 + now.getMinutes()) / WEEK_DAY_MIN) * 100}%`;
  col.appendChild(line);
}

function startWeekNowTimer() {
  if (_weekNowTimer) return;
  _weekNowTimer = setInterval(() => {
    if (S.viewMode !== 'week') { stopWeekNowTimer(); return; }
    updateWeekNowLine();
  }, 60000);
}

function stopWeekNowTimer() {
  if (_weekNowTimer) clearInterval(_weekNowTimer);
  _weekNowTimer = null;
}

function shiftWeek(delta) {
  S.currentDate = new Date(S.currentDate.getFullYear(), S.currentDate.getMonth(), S.currentDate.getDate() + delta * 7);
  refreshCalendar();
}

function initWeekView() {
  const body = $('week-body');
  if (!body || body.dataset.ready) return;
  body.dataset.ready = '1';

  if ($('btn-prev-week')) $('btn-prev-week').onclick = () => { play('click'); shiftWeek(-1); };
  if ($('btn-next-week')) $('btn-next-week').onclick = () => { play('click'); shiftWeek(1); };
  if ($('btn-week-today')) $('btn-week-today').onclick = () => { play('click'); S.currentDate = new Date(); _weekScrolledKey = null; refreshCalendar(); };

  // Um único listener para cards, chips, cabeçalhos e horários vazios
  body.addEventListener('click', (e) => {
    // Faixa "Dia todo": qualquer clique na célula (chips, "+N mais" ou espaço
    // vazio) abre sempre o modal do dia
    const alldayCell = e.target.closest('.week-allday-cell');
    if (alldayCell) {
      play('click');
      openDayModal(new Date(alldayCell.dataset.date + 'T12:00:00'));
      return;
    }

    const evEl = e.target.closest('[data-ev]');
    if (evEl) {
      const item = _weekItems.events[+evEl.dataset.ev];
      if (item) { play('click'); S.editingEventId = item.ev.id; openEventForm(item.ev, item.date); }
      return;
    }
    const finEl = e.target.closest('[data-fin]');
    if (finEl) {
      const item = _weekItems.finances[+finEl.dataset.fin];
      if (item) { play('click'); window.openTransactionForm(item.date, item.t); }
      return;
    }
    const dayEl = e.target.closest('.week-dayhead, .week-more');
    if (dayEl) {
      play('click');
      openDayModal(new Date(dayEl.dataset.date + 'T12:00:00'));
      return;
    }
    // Clique num horário vazio: novo evento já com data e hora preenchidas
    const col = e.target.closest('.week-col');
    if (col) {
      const rect = col.getBoundingClientRect();
      const y = Math.min(Math.max(e.clientY - rect.top, 0), rect.height - 1);
      const startMin = Math.floor((y / rect.height) * (WEEK_DAY_MIN / WEEK_SLOT_MIN)) * WEEK_SLOT_MIN;
      const d = new Date(col.dataset.date + 'T12:00:00');
      play('click');
      S.selectedDate = d;
      openEventForm(null, d);
      setFPValue('evt-time', weekMinToTime(startMin));
      setFPValue('evt-end-time', weekMinToTime(Math.min(startMin + WEEK_SLOT_MIN, WEEK_DAY_MIN - 1)));
    }
  });

  // Swipe horizontal (mobile) troca de semana
  let sx = 0, sy = 0;
  body.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  body.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftWeek(dx < 0 ? 1 : -1);
  }, { passive: true });
}

function renderYearView() {
  const year = S.currentDate.getFullYear();
  $('year-title').textContent = String(year);
  const grid = $('year-grid');
  const summaryContainer = $('year-summary-container');
  grid.innerHTML = '';

  const today = toDateStr(new Date());
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const wdMini = typeof i18n !== 'undefined' ? i18n.t('weekdays_mini') : ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  let annualIncome = 0;
  let annualExpense = 0;
  const monthlyData = [];

  // 1. Calculate Monthly & Annual Totals
  for (let m = 0; m < 12; m++) {
    let mIncome = 0;
    let mExpense = 0;
    const daysInMonth = new Date(year, m + 1, 0).getDate();

    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(year, m, day);
      const trs = getTransactionsForDate(d);
      trs.forEach(tr => {
        if (tr.isIgnored || tr.type === 'postponed') return;
        // Ignora também o lançamento de déficit no mês seguinte para não duplicar no anual
        if (tr.type === 'expense' && tr.desc && tr.desc.includes('Déficit')) return;

        if (tr.type === 'income') mIncome += tr.amount;
        else if (tr.type === 'expense') mExpense += tr.amount;
      });
    }

    annualIncome += mIncome;
    annualExpense += mExpense;
    monthlyData.push({ m, mIncome, mExpense, mBalance: mIncome - mExpense });
  }

  // 2. Render Year Summary Top Section
  if (summaryContainer) {
    const maxVal = Math.max(...monthlyData.map(d => Math.max(d.mIncome, d.mExpense, 100)));

    let chartHtml = monthlyData.map(d => {
      const incH = (d.mIncome / maxVal) * 100;
      const expH = (d.mExpense / maxVal) * 100;
      const mName = new Date(year, d.m, 1).toLocaleDateString(locale, { month: 'short' }).substring(0, 1);

      return `
        <div class="chart-column">
          <div class="chart-bars">
            <div class="chart-bar income" style="height: ${incH}%"></div>
            <div class="chart-bar expense" style="height: ${expH}%"></div>
          </div>
          <span class="chart-label">${mName}</span>
        </div>
      `;
    }).join('');

    summaryContainer.innerHTML = `
   

      <div class="year-chart-wrapper">
      
        <div class="year-chart-header">
          <div class="year-chart-title">${t('finance_title')} (${year})</div>
          
          <div class="year-chart-legend">
            <div class="legend-item"><div class="legend-dot income"></div><span>${t('finance_type_income')}</span></div>
            <div class="legend-item"><div class="legend-dot expense"></div><span>${t('finance_type_expense')}</span></div>
          </div>
        </div>
        <div class="year-chart-container">
          ${chartHtml}
        </div>
        <div class="year-summary-cards" style="margin-top: 20px;">
        <div class="year-summary-card income">
          <div class="label">${t('finance_income')}</div>
          <div class="value" style="font-size: 1.1rem;  line-height: 1;">${formatVal(annualIncome)}</div>
        </div>
        <div class="year-summary-card expense">
          <div class="label">${t('finance_expenses')}</div>
          <div class="value" style="font-size: 1.1rem;  line-height: 1;">${formatVal(annualExpense)}</div>
        </div>
        <div class="year-summary-card balance">
          <div class="label">${t('finance_balance')}</div>
          <div class="value" style="font-size: 1.1rem;  line-height: 1;">${formatVal(annualIncome - annualExpense)}</div>
        </div>
      </div>
      </div>
    `;
  }

  // 3. Render Month Cards
  for (let m = 0; m < 12; m++) {
    const monthDate = new Date(year, m, 1);
    const mData = monthlyData[m];
    const card = document.createElement('div');
    card.className = 'mini-month';

    let html = `<div class="mini-month-title">${monthDate.toLocaleDateString(locale, { month: 'long' })}</div><div class="mini-grid">`;
    wdMini.forEach(d => html += `<div class="mini-day-hdr">${d}</div>`);

    getDaysInMonth(year, m).forEach(({ date, cur }) => {
      const ds = toDateStr(date);
      const ws = getWorkStatus(date, S.userScale);
      const dayEvents = cur ? getEventsForDate(date).filter(e => !e.isIgnored) : [];
      const isVacation = dayEvents.some(e => e.category === 'ferias');
      let cls = 'mini-day';
      if (!cur) cls += ' other';
      else if (ds === today) cls += ' today';
      else if (isVacation) cls += ' off-day vacation';
      else if (isHoliday(date)) cls += ' holiday';
      else if (ws) cls += ws.isOff ? ' off-day' : ' work-day';
      if (dayEvents.length > 0) cls += ' has-event';
      html += `<div class="${cls}">${cur ? date.getDate() : ''}</div>`;
    });

    html += `</div>`; // Fechar mini-grid

    // Monthly Summary Pills
    html += `
      <div class="mini-month-fin">
        <div class="mini-fin-item inc">
          <span class="material-symbols-outlined" style="font-size: 10px;">arrow_upward</span>
          ${mData.mIncome > 0 ? (mData.mIncome >= 1000 ? (mData.mIncome / 1000).toFixed(1) + 'k' : mData.mIncome.toFixed(0)) : '0'}
        </div>
        <div class="mini-fin-item exp">
          <span class="material-symbols-outlined" style="font-size: 10px;">arrow_downward</span>
          ${mData.mExpense > 0 ? (mData.mExpense >= 1000 ? (mData.mExpense / 1000).toFixed(1) + 'k' : mData.mExpense.toFixed(0)) : '0'}
        </div>
        <div class="mini-fin-item bal" style="color: ${mData.mBalance >= 0 ? 'var(--green)' : 'var(--danger)'}">
          ${mData.mBalance >= 0 ? '+' : ''}${mData.mBalance !== 0 ? (Math.abs(mData.mBalance) >= 1000 ? (Math.abs(mData.mBalance) / 1000).toFixed(1) + 'k' : Math.abs(mData.mBalance).toFixed(0)) : '0'}
        </div>
      </div>
    `;

    card.innerHTML = html;
    card.onclick = () => { play('click'); S.currentDate = monthDate; setView('month'); };
    grid.appendChild(card);
  }
}

function setView(mode) {
  S.viewMode = mode;
  $('quick-fab')?.classList.toggle('agent-view', mode === 'ai');
  // Update view containers visibility
  $('view-month').classList.toggle('active', mode === 'month');
  $('view-week')?.classList.toggle('active', mode === 'week');
  $('view-year').classList.toggle('active', mode === 'year');
  $('viewAI').classList.toggle('active', mode === 'ai');
  if (mode === 'week') { initWeekView(); _weekScrolledKey = null; }
  else stopWeekNowTimer();

  // Update button active state
  $('btn-view-month').classList.toggle('active', mode === 'month');
  $('btn-view-week')?.classList.toggle('active', mode === 'week');
  document.querySelectorAll('#bottom-nav [data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === mode));
  $('btn-view-year').classList.toggle('active', mode === 'year');
  $('btn-view-ai').classList.toggle('active', mode === 'ai');

  const btnHome = $('btn-go-home');
  const btnAgent = $('btn-agent-side');
  if (btnHome) {
    btnHome.classList.toggle('btn-primary', mode === 'month');
    btnHome.classList.toggle('btn-outline', mode !== 'month');
  }
  if (btnAgent) {
    btnAgent.classList.toggle('btn-primary', mode === 'ai');
    btnAgent.classList.toggle('btn-outline', mode !== 'ai');
  }

  refreshCalendar();
}

window.addEventListener('message', (event) => {
  if (event.source !== $('meuIframe')?.contentWindow) return;
  if (event.data?.type === 'viewgo-agent-shopping') {
    const { requestId, action, payload } = event.data;
    const replyToAgent = async () => {
      let result;
      try {
        if (!requestId || !window.Shopping) throw new Error('shopping_unavailable');
        if (action === 'list') result = { ok: true, items: await window.Shopping.agentListItems() };
        else if (action === 'get_budget') result = await window.Shopping.agentGetBudget();
        else if (action === 'set_budget') result = await window.Shopping.agentSetBudget(payload?.amount);
        else if (action === 'add') result = await window.Shopping.agentAddItem(payload || {});
        else if (action === 'remove') result = await window.Shopping.agentRemoveItem(String(payload?.id || ''));
        else if (action === 'clear') result = await window.Shopping.agentClearCart();
        else throw new Error('invalid_shopping_action');
      } catch (error) {
        result = { ok: false, error: error?.message || 'shopping_operation_failed' };
      }
      event.source.postMessage({ type: 'viewgo-agent-shopping-result', requestId, result }, '*');
    };
    replyToAgent();
    return;
  }
  if (event.data?.type === 'viewgo-agent-back-home') {
    S.currentDate = new Date();
    setView('month');
    refreshCalendar();
    toggleSideMenu(false);
    return;
  }
  if (event.data?.type !== 'viewgo-agent-navigate') return;
  toggleSideMenu(false);
  if (['month', 'week', 'year'].includes(event.data.destination)) setView(event.data.destination);
  else if (event.data.destination === 'finances') openFinances();
  else if (event.data.destination === 'shopping_cart') window.Shopping?.openCart();
});

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function truncate(str, len = 20) {
  if (!str) return '';
  return str.length > len ? str.substring(0, len) + '...' : str;
}

// ======================== MODALS & ACTIONS ========================
function buildEventItem(ev, withActions = true, showDate = false, contextDate = null) {
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const isCompleted = !!ev.completed;
  const wrap = document.createElement('div');
  wrap.className = 'event-item' + (isCompleted ? ' completed' : '');
  if (ev.isIgnored) wrap.style.opacity = '0.5';

  let dateHtml = '';
  if (showDate && ev.date) {
    const d = new Date(ev.date + 'T12:00:00');
    const formattedDate = d.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' });
    dateHtml = `
      <div style="display:flex; align-items:center; gap:4px; font-size:0.75rem; color:var(--primary);  background: var(--primary-lt); padding: 2px 8px; border-radius: 12px; flex-shrink: 0;">
        <span class="material-symbols-outlined" style="font-size:14px;">calendar_today</span>
        ${formattedDate}
      </div>`;
  }

  wrap.innerHTML = `
    <div class="event-stripe" style="background:${catColor(ev.category)}"></div>
    ${withActions ? `
    <div style="display:flex; align-items:center; padding-left: 8px;">
      <button class="btn btn-ghost btn-icon-sm status-toggle" onclick="event.stopPropagation(); window.toggleEventStatus('${ev.id}', event, ${contextDate ? `'${contextDate.toISOString().split('T')[0]}'` : 'null'})" style="color: ${isCompleted ? '#16a34a' : 'var(--text3)'}; padding: 0; width: 28px; height: 28px; flex-shrink:0;">
        <span class="material-symbols-outlined" style="font-size:24px; font-variation-settings: 'FILL' ${isCompleted ? 1 : 0}">${isCompleted ? 'check_circle' : 'radio_button_unchecked'}</span>
      </button>
    </div>
    ` : ''}
    <div class="event-body" style="padding-left: ${withActions ? '4px' : '12px'};">
      <div style="display:flex; align-items:center; justify-content: space-between; gap: 8px;">
        <div class="event-title" style="${(ev.isIgnored || isCompleted) ? 'text-decoration: line-through;' : ''}">${escHtml(ev.title)}</div>
        ${dateHtml}
      </div>
      <div class="event-meta">
        ${ev.time ? `
          <span class="material-symbols-outlined" style="font-size:16px;">schedule</span>
          <span>${ev.time}${ev.endTime ? ' - ' + ev.endTime : ''}</span>
        ` : ''}
        ${ev.category ? `<span style="opacity:0.8;">• ${(typeof i18n !== 'undefined' ? i18n.t('cat_' + ev.category.toLowerCase().replace('é', 'e')) : ev.category) || ev.category}</span>` : ''}
        ${ev.recurrence && ev.recurrence !== 'none' ? '<span class="material-symbols-outlined" style="font-size:16px;">sync</span>' : ''}
        ${ev.createdAt ? `<span style="opacity:0.8; margin-left: 4px;">• ${typeof i18n !== 'undefined' ? i18n.t('launched_on') : 'Lançado em'} ${new Date(ev.createdAt).toLocaleDateString(locale)}</span>` : ''}
      </div>
      ${ev.description ? `<div class="event-description">${escHtml(ev.description)}</div>` : ''}
      ${ev.isIgnored ? `
        <div style="display:flex; align-items:center; gap:4px; color:var(--danger); font-size:0.65rem;  margin-top:4px;">
          <span class="material-symbols-outlined" style="font-size:12px;">event_busy</span>
          <span>${t('ignored_instance_badge')}</span>
        </div>` : ''}
    </div>
    ${withActions ? `
    <div class="event-actions">
      <button class="btn btn-ghost btn-icon-sm" onclick="event.stopPropagation(); editEvent('${ev.id}', ${contextDate ? `'${contextDate.toISOString().split('T')[0]}'` : 'null'})">
        <span class="material-symbols-outlined" style="font-size:20px;">edit</span>
      </button>
      <button class="btn btn-ghost btn-icon-sm" onclick="event.stopPropagation(); delEvent('${ev.id}', ${contextDate ? `'${contextDate.toISOString().split('T')[0]}'` : 'null'})">
        <span class="material-symbols-outlined" style="font-size:20px; color:var(--danger);">delete</span>
      </button>
    </div>` : ''}
  `;

  wrap.onclick = (e) => {
    if (e.target.closest('button')) return;
    if (withActions) {
      S.editingEventId = ev.id;
      openEventForm(ev, contextDate);
    } else {
      if (document.getElementById('modal-search')) closeModal('modal-search');
      if (document.getElementById('modal-day')) closeModal('modal-day');
      openEventForm(ev);
    }
  };

  return wrap;
}

function buildFinanceSearchItem(t, showDate = false) {
  const isChecked = !!t.checked;
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const div = document.createElement('div');
  div.className = 'finance-item' + (isChecked ? ' checked' : '');
  div.style = `display:flex; align-items:center; justify-content:space-between; padding:12px; background:var(--surface); border:1px solid var(--border); border-radius:12px; opacity: ${isChecked ? '0.6' : '1'}; transition: all 0.2s; margin-bottom: 8px;`;

  let dateHtml = '';
  if (showDate && t.date) {
    const d = new Date(t.date + 'T12:00:00');
    dateHtml = `<div style="font-size:0.65rem; color:var(--text2); margin-bottom:4px;">${d.toLocaleDateString(locale)}${t.createdAt ? ` • ${(typeof i18n !== 'undefined' ? i18n.t('launched_on') : 'Lançado em')} ${new Date(t.createdAt).toLocaleDateString(locale)}` : ''}</div>`;
  } else {
    dateHtml = `<div style="font-size:0.65rem; color:var(--text2);">${t.date ? new Date(t.date + 'T12:00:00').toLocaleDateString(locale) : ''}${t.createdAt ? ` • ${(typeof i18n !== 'undefined' ? i18n.t('launched_on') : 'Lançado em')} ${new Date(t.createdAt).toLocaleDateString(locale)}` : ''}</div>`;
  }

  div.innerHTML = `
    <div style="display:flex; align-items:center; gap:12px;">
      <div style="background:${t.type === 'income' ? '#dcfce7' : '#fee2e2'}; color:${t.type === 'income' ? '#166534' : '#991b1b'}; width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center;">
        <span class="material-symbols-outlined" style="font-size:18px;">${t.type === 'income' ? 'trending_up' : 'trending_down'}</span>
      </div>
      <div>
        ${dateHtml}
        <div style="${isChecked ? 'text-decoration: line-through; color: var(--text3);' : ''}">${truncate(t.desc)} ${t.installments > 0 ? `<span style="font-size:0.65rem; color:var(--text3);  margin-left:4px;">(${t.currentInstallment}/${t.installments})</span>` : ''}</div>
        ${isChecked ? `<div style="font-size:0.6rem; color:#16a34a;  text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px; font-variation-settings: 'FILL' 1;">check_circle</span> ${typeof i18n !== 'undefined' ? i18n.t('finance_paid') : 'Paga'}</div>` : `<div style="font-size:0.6rem; color:#dc2626;  text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px;">pending</span> ${typeof i18n !== 'undefined' ? i18n.t('finance_pending') : 'Falta Pagar'}</div>`}
      </div>
    </div>
    <div style="display:flex; align-items:center; gap:12px;">
        <div style="font-size:0.85rem;  color:${t.type === 'income' ? '#16a34a' : '#dc2626'}; text-decoration: ${isChecked ? 'line-through' : 'none'};">
        ${t.type === 'income' ? '+' : '-'} ${formatVal(t.amount)}
      </div>
    </div>
  `;

  div.onclick = (e) => {
    if (e.target.closest('button')) return;
    play('click');
    if (document.getElementById('modal-search')) closeModal('modal-search');
    window.openTransactionForm(null, t);
  };
  return div;
}

function openDayModal(d) {
  S.selectedDate = d;
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  $('day-modal-title').textContent = d.toLocaleDateString(locale, { day: 'numeric', month: 'long' });
  $('day-modal-weekday').textContent = d.toLocaleDateString(locale, { weekday: 'long' });

  const ws = getWorkStatus(d, S.userScale);
  const statusEl = $('day-work-status');
  statusEl.innerHTML = '';
  if (ws && S.userScale) {
    statusEl.innerHTML = `
      <div class="work-badge-large ${ws.isOff ? 'off' : 'work'}">
        <span class="material-symbols-outlined">${ws.isOff ? 'home' : 'work'}</span>
        ${ws.isOff ? (typeof i18n !== 'undefined' ? i18n.t('tutorial_off_dot') : 'Folga') : (typeof i18n !== 'undefined' ? i18n.t('tutorial_work_dot') : 'Trabalho')}
      </div>
    `;
  }
  const isFifthBizDayModal = (toDateStr(d) === getFifthBusinessDay(d.getFullYear(), d.getMonth()));
  if (isFifthBizDayModal) {
    statusEl.innerHTML += `
      <div class="fifth-biz-badge-modal">
        <span class="material-symbols-outlined">payments</span>
        5º Dia Útil
      </div>
    `;
  }

  // Eventos
  const evs = getEventsForDate(d);
  const evList = $('day-events-list');
  evList.innerHTML = evs.length ? '' : `<p class="empty-state">${typeof i18n !== 'undefined' ? i18n.t('search_no_results') : 'Sem eventos'}</p>`;
  evs.forEach(ev => {
    evList.appendChild(buildEventItem(ev, true, true, d));
  });

  // Finanças
  const trs = getTransactionsForDate(d);
  const trList = $('day-finance-list');
  trList.innerHTML = trs.length ? '' : `<p class="empty-state">${typeof i18n !== 'undefined' ? i18n.t('finance_empty') : 'Sem finanças'}</p>`;
  trs.forEach(t => {
    const isChecked = (t.overrides && t.overrides[t.occurrenceDate || toDateStr(d)] && t.overrides[t.occurrenceDate || toDateStr(d)].checked !== undefined)
      ? t.overrides[t.occurrenceDate || toDateStr(d)].checked
      : !!t.checked;
    const isIgnored = !!t.isIgnored;
    const isPostponedCredit = t.type === 'postponed';
    const isDeficitExpense = t.type === 'expense' && t.desc && t.desc.includes('Déficit');
    const isPostponed = isPostponedCredit; // só o crédito bloqueia toggle e edição
    const color = (isPostponedCredit || isDeficitExpense) ? '#6d28d9' : (t.type === 'income' ? '#16a34a' : '#dc2626');
    const bgColor = (isPostponedCredit || isDeficitExpense) ? '#f5f3ff' : (t.type === 'income' ? '#dcfce7' : '#fee2e2');

    const div = document.createElement('div');
    div.className = 'finance-item' + (isChecked ? ' checked' : '') + (isIgnored ? ' ignored' : '');
    div.style = `
      display:flex; 
      align-items:center; 
      gap:12px; 
      padding: 12px 16px; 
      background: var(--surface); 
      border: 1px solid var(--border); 
      border-radius: 16px; 
      margin-bottom: 8px; 
      cursor:pointer; 
      opacity: ${isIgnored ? '0.4' : (isChecked ? '0.7' : '1')}; 
      box-shadow: 0 2px 8px rgba(0,0,0,0.02);
      transition: all 0.2s;
    `;

    div.innerHTML = `
      <div style="display:flex; align-items:center; gap:12px;">
        ${(t.type === 'expense' && !isIgnored && !isPostponedCredit) ? `
        <button class="btn btn-ghost btn-icon-sm status-toggle" onclick="event.stopPropagation(); window.toggleTransactionStatus('${t.id}', event, '${t.occurrenceDate || toDateStr(d)}')" style="color: ${isChecked ? '#16a34a' : 'var(--text3)'}; padding: 0; width: 28px; height: 28px; flex-shrink:0;">
          <span class="material-symbols-outlined" style="font-size:24px; font-variation-settings: 'FILL' ${isChecked ? 1 : 0}">${isChecked ? 'check_circle' : 'radio_button_unchecked'}</span>
        </button>
        ` : `
        <div style="width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: var(--text3); opacity: 0.5; flex-shrink:0;">
          <span class="material-symbols-outlined" style="font-size:22px;">${isPostponedCredit ? 'history' : 'do_not_disturb_on'}</span>
        </div>
        `}
        <div style="background:${bgColor}; color:${color}; width:36px; height:36px; border-radius:10px; display:flex; align-items:center; justify-content:center; flex-shrink: 0;">
          <span class="material-symbols-outlined" style="font-size:20px;">${(isPostponedCredit || isDeficitExpense) ? 'event_repeat' : (t.type === 'income' ? 'trending_up' : 'trending_down')}</span>
        </div>
      </div>
      
      <div style="flex:1; overflow: hidden;">
        <div class="fin-title" style="${(isChecked || isIgnored) ? 'text-decoration: line-through; color: var(--text3);' : ''}">
          ${truncate(t.desc)} ${t.installments > 0 ? `<span style="font-size:0.75rem; color:var(--text3); margin-left:4px;">(${t.currentInstallment}/${t.installments})</span>` : ''}
        </div>
        ${(t.type === 'expense' && !isIgnored && !isPostponedCredit) ? (isChecked ? `<div class="fin-status" style="font-size:0.6rem; color:#16a34a; text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px; font-variation-settings: 'FILL' 1;">check_circle</span> ${typeof i18n !== 'undefined' ? i18n.t('finance_paid') : 'Paga'}</div>` : `<div class="fin-status" style="font-size:0.6rem; color:#6d28d9; text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px;">pending</span> ${isDeficitExpense ? (typeof i18n !== 'undefined' ? i18n.t('finance_deficit_received') : 'Déficit Recebido') : (typeof i18n !== 'undefined' ? i18n.t('finance_pending') : 'Falta Pagar')}</div>`) : `<div style="font-size:0.75rem; color:${isPostponedCredit ? '#6d28d9' : 'var(--text3)'};">${isPostponedCredit ? (typeof i18n !== 'undefined' ? i18n.t('finance_type_postponed') : 'Postergado') : (t.type === 'income' ? (typeof i18n !== 'undefined' ? i18n.t('finance_type_income') : 'Receita') : (typeof i18n !== 'undefined' ? i18n.t('finance_type_expense') : 'Despesa'))}</div>`}
      </div>
      
      <div style="text-align:right; flex-shrink: 0;">
        <div style="font-size:1rem; color:${color}; text-decoration: ${(isChecked || isIgnored) ? 'line-through' : 'none'};">
          ${t.type === 'income' ? '+' : '-'} ${formatVal(t.amount)}
        </div>
        ${isIgnored ? `
          <div style="display:flex; align-items:center; gap:4px; color:var(--danger); font-size:0.7rem; margin-top:4px; justify-content: flex-end;">
            <span class="material-symbols-outlined" style="font-size:14px;">event_busy</span>
            <span data-i18n="ignored_instance_badge">${typeof i18n !== 'undefined' ? i18n.t('ignored_instance_badge') : 'DESCONSIDERADO'}</span>
          </div>
        ` : ''}
      </div>
    `;
    div.onclick = (e) => {
      if (e.target.closest('button')) return;
      closeModal('modal-day');
      window.openTransactionForm(d, t);
    };
    trList.appendChild(div);
  });

  if ($('modal-day').classList.contains('hidden')) {
    openModal('modal-day');
  }
  trackAction('view_day_details');
}

window.editEvent = (id) => { closeModal('modal-day'); openEventForm(S.events.find(e => e.id === id)); };
window.delEvent = async (id) => {
  showLoading('loading_deleting');
  await deleteEvent(id);
  S.events = S.events.filter(e => e.id !== id);
  S.lastRenderedYear = null;
  refreshCalendar();
  hideLoading();
};

function openEventForm(evt, clickedDate = null) {
  // Garantir que nenhum outro modal esteja aberto
  window.closeAnyModal();

  const isNew = !evt;
  S.editingEventId = isNew ? null : evt.id;
  S.editingOccurrenceDate = clickedDate ? toDateStr(clickedDate) : (evt ? evt.date : toDateStr(new Date()));
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  $('event-modal-title').textContent = evt ? t('edit_event') : t('new_event');
  $('evt-title').value = evt?.title || '';
  $('evt-desc').value = evt?.description || '';
  const displayDate = clickedDate || (evt?.date ? new Date(evt.date + 'T12:00:00') : (S.selectedDate || new Date()));
  setFPValue('evt-date', toDateStr(displayDate));
  setFPValue('evt-time', evt?.time || '');
  setFPValue('evt-end-date', evt?.endDate || toDateStr(displayDate));
  setFPValue('evt-end-time', evt?.endTime || '');
  $('evt-recurrence').value = evt?.recurrence || 'none';

  document.querySelectorAll('.cat-btn').forEach(b => b.classList.toggle('active', b.dataset.cat === (evt?.category || 'evento')));

  if ($('evt-fifth-biz')) $('evt-fifth-biz').checked = !!evt?.fifthBizDay;
  updateFifthBizUI('evt', false);
  applyCategoryRecurrenceRules(evt?.category || 'evento');

  if (evt) show('btn-delete-event'); else hide('btn-delete-event');
  updateWorkBadge($('evt-date').value);

  const recArea = $('event-recurring-options');
  const btnIgnore = $('btn-ignore-event-instance');

  if (evt && recArea && btnIgnore) {
    recArea.classList.remove('hidden');
    const isIgnored = evt.excludedDates && evt.excludedDates[S.editingOccurrenceDate];
    const recType = (evt.recurrence && evt.recurrence !== 'none') ? evt.recurrence : 'daily';
    const i18nKey = (isIgnored ? 'consider_instance_' : 'ignore_instance_') + recType;

    const span = btnIgnore.querySelector('[data-i18n]');
    if (span) {
      span.setAttribute('data-i18n', i18nKey);
      if (typeof i18n !== 'undefined') span.innerHTML = i18n.t(i18nKey);
    }
    if (typeof i18n !== 'undefined') i18n.applyToDOM();

    btnIgnore.style.color = isIgnored ? 'var(--primary)' : 'var(--danger)';
    btnIgnore.style.borderColor = isIgnored ? 'var(--primary-lt)' : 'var(--danger-lt)';
    const icon = btnIgnore.querySelector('.material-symbols-outlined');
    if (icon) icon.textContent = isIgnored ? 'event_available' : 'event_busy';
  } else {
    // Modo Novo ou elementos não encontrados
    if (recArea) recArea.classList.add('hidden');
  }

  openModal('modal-event');
}

function openVacationForm(date = S.selectedDate || new Date()) {
  const vacationDate = normalizeDate(date);
  openEventForm(null, vacationDate);
  $('evt-title').value = typeof i18n !== 'undefined' ? i18n.t('cat_ferias') : 'Férias';
  $('evt-recurrence').value = 'periodo';
  setFPValue('evt-end-date', toDateStr(vacationDate));
  $('evt-time').value = '';
  $('evt-end-time').value = '';
  $('evt-end-row').classList.remove('hidden');
  document.querySelectorAll('.cat-btn').forEach(b => b.classList.toggle('active', b.dataset.cat === 'ferias'));
  applyCategoryRecurrenceRules('ferias');
  updateWorkBadge($('evt-date').value);
}

function applyCategoryRecurrenceRules(category, resetWhenUnlocked = false) {
  const recurrence = $('evt-recurrence');
  if (!recurrence) return;

  const requiredValue = category === 'ferias' ? 'periodo' : (category === 'aniversario' ? 'monthly' : null);
  const fifthBizToggle = document.querySelector('.fifth-biz-toggle');
  const fifthBizInput = $('evt-fifth-biz');
  if (fifthBizToggle) fifthBizToggle.classList.toggle('hidden', !!requiredValue);
  if (requiredValue && fifthBizInput) fifthBizInput.checked = false;

  Array.from(recurrence.options).forEach(option => {
    option.disabled = !!requiredValue && option.value !== requiredValue;
  });

  if (requiredValue) recurrence.value = requiredValue;
  else if (resetWhenUnlocked) recurrence.value = 'none';

  const endRow = $('evt-end-row');
  if (endRow) endRow.classList.toggle('hidden', recurrence.value !== 'periodo');
}

function updateWorkBadge(ds) {
  if (ds && ds.includes('/')) ds = parseDate(ds);
  const targetDate = normalizeDate(ds || new Date());
  const targetStr = toDateStr(targetDate);
  const ws = getWorkStatus(targetDate, S.userScale);
  const b = $('event-work-badge');
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const activeCategory = document.querySelector('.cat-btn.active')?.dataset.cat;
  const formStart = parseDate($('evt-date')?.value || '');
  const formEnd = parseDate($('evt-end-date')?.value || '');
  const formVacation = activeCategory === 'ferias' && $('evt-recurrence')?.value === 'periodo' && formStart && formEnd && targetStr >= formStart && targetStr <= formEnd;
  const isVacation = isVacationDate(targetDate) || formVacation;
  if (isVacation) {
    b.className = 'work-badge off';
    b.innerHTML = `<span class="material-symbols-outlined" style="font-size:16px;">beach_access</span> ${t('badge_vacation')}`;
    b.classList.remove('hidden');
  } else if (ws && S.userScale) {
    b.className = 'work-badge ' + (ws.isOff ? 'off' : 'work');
    b.innerHTML = `<span class="material-symbols-outlined" style="font-size:16px;">${ws.isOff ? 'home' : 'work'}</span> ${ws.isOff ? t('badge_off') : t('badge_work')}`;
    b.classList.remove('hidden');
  } else b.classList.add('hidden');
}

let isSavingEvent = false;
async function saveEventForm(e) {
  e.preventDefault();
  if (isSavingEvent) return;
  const tEl = $('evt-title'), dEl = $('evt-date'), errT = $('err-title');
  const title = tEl.value.trim(), date = parseDate(dEl.value);

  // Resetar erros
  errT.classList.add('hidden');
  tEl.classList.remove('field-error');
  $('evt-end-date').classList.remove('field-error');

  if (!title) {
    errT.classList.remove('hidden');
    tEl.classList.add('field-error');
    tEl.focus();
    return;
  }
  if (!date) return;

  const recValue = $('evt-recurrence').value;
  const endDate = recValue === 'periodo' ? parseDate($('evt-end-date').value) : null;
  if (recValue === 'periodo' && (!endDate || endDate < date)) {
    const endInput = $('evt-end-date');
    endInput.classList.add('field-error');
    endInput.focus();
    return;
  }

  isSavingEvent = true;
  const evtFifthBiz = !!$('evt-fifth-biz')?.checked;
  const data = {
    title,
    date: evtFifthBiz ? fifthBizDateFromInput('evt') : date,
    endDate: (recValue === 'periodo') ? (parseDate($('evt-end-date').value) || date) : (recValue === 'none' ? date : null),
    description: $('evt-desc').value.trim(),
    time: $('evt-time').value,
    endTime: $('evt-end-time').value,
    category: document.querySelector('.cat-btn.active')?.dataset.cat || 'evento',
    recurrence: recValue,
    fifthBizDay: evtFifthBiz
  };
  if (evtFifthBiz && recValue === 'none') data.endDate = data.date;

  const original = S.editingEventId ? S.events.find(e => e.id === S.editingEventId) : null;
  const isRecurring = original && original.recurrence && original.recurrence !== 'none';
  let shouldAsk = isRecurring;
  let hideOnlyThis = false;

  if (original) {
    const recurrenceChanged = (data.recurrence !== original.recurrence || data.endDate !== (original.endDate || null) || data.fifthBizDay !== !!original.fifthBizDay);
    const mainPropsSame = (data.title === original.title && data.description === original.description && data.time === original.time && data.category === original.category && data.date === original.date);

    if (recurrenceChanged) {
      hideOnlyThis = true;
      if (mainPropsSame) {
        shouldAsk = false;
      }
    }
  }

  const isEditingVirtual = isRecurring && S.editingOccurrenceDate !== original.date;

  const performAllSave = async () => {
    showLoading('loading_saving');
    const saveData = { ...data };
    if (isEditingVirtual && original && data.fifthBizDay) {
      // Série no 5º dia útil: o início continua no mês original da série
      const origStart = new Date(original.date + 'T12:00:00');
      saveData.date = getFifthBusinessDay(origStart.getFullYear(), origStart.getMonth());
    } else if (isEditingVirtual && original) {
      if (data.date !== S.editingOccurrenceDate) {
        const dOld = new Date(S.editingOccurrenceDate + 'T12:00:00');
        const dNew = new Date(data.date + 'T12:00:00');
        const diffMs = dNew.getTime() - dOld.getTime();
        const origStart = new Date(original.date + 'T12:00:00');
        const newStart = new Date(origStart.getTime() + diffMs);
        saveData.date = toDateStr(newStart);
      } else {
        saveData.date = original.date;
      }
    }
    if (S.editingEventId) await updateEvent(S.editingEventId, saveData); else await addEvent(saveData);
    finishSave();
  };

  const performInstanceSave = async () => {
    try {
      showLoading('loading_saving');
      if (original) {
        const oldOccDate = S.editingOccurrenceDate;
        const newOccDate = data.date;

        const overrideData = {
          title: data.title,
          description: data.description,
          time: data.time,
          endTime: data.endTime,
          category: data.category,
          date: newOccDate,
          endDate: data.endDate
        };

        if (!original.overrides) original.overrides = {};
        if (!original.excludedDates) original.excludedDates = {};

        if (oldOccDate !== newOccDate) {
          original.excludedDates[oldOccDate] = true;
          await userRef(`events/${original.id}/excludedDates/${oldOccDate}`).set(true);

          if (original.overrides[oldOccDate]) {
            delete original.overrides[oldOccDate];
            await userRef(`events/${original.id}/overrides/${oldOccDate}`).remove();
          }

          original.overrides[newOccDate] = overrideData;
          await userRef(`events/${original.id}/overrides/${newOccDate}`).set(overrideData);
        } else {
          original.overrides[oldOccDate] = overrideData;
          await userRef(`events/${original.id}/overrides/${oldOccDate}`).set(overrideData);
        }
      }
      finishSave();
    } catch (err) {
      console.error("Erro ao salvar sobreposição:", err);
      createToast({ title: "Erro", message: (typeof i18n !== 'undefined' ? i18n.t('err_apply_override') : "Erro ao aplicar edição específica."), type: "error", icon: "error" });
      hideLoading();
      isSavingEvent = false;
    }
  };

  const finishSave = () => {
    S.lastRenderedYear = null;
    refreshCalendar();
    hideLoading();
    closeModal('modal-event');
    play('click');
    setTimeout(() => isSavingEvent = false, 500);
  };

  if (shouldAsk) {
    window.showRecurrenceChoiceModal(performInstanceSave, performAllSave, hideOnlyThis);
    isSavingEvent = false;
    return;
  }

  showLoading('loading_saving');
  if (S.editingEventId) await updateEvent(S.editingEventId, data); else await addEvent(data);
  finishSave();
}

// Limpar erro ao digitar
document.addEventListener('DOMContentLoaded', () => {
  if ($('evt-title')) {
    $('evt-title').oninput = () => {
      $('err-title').classList.add('hidden');
      $('evt-title').classList.remove('field-error');
    };
  }
});

// ======================== SCALE SETUP ========================
function openScaleModal() {
  const now = new Date();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  // Se já tem escala, projetamos ela para os 30-31 dias do mês
  if (S.userScale && S.userScale.sequence) {
    S.customSeq = [];
    for (let i = 0; i < daysInMonth; i++) {
      const d = new Date(startOfMonth);
      d.setDate(1 + i);
      const ws = getWorkStatus(d, S.userScale);
      S.customSeq.push(ws.isOff ? 'F' : 'T');
    }
  } else {
    S.customSeq = new Array(daysInMonth).fill(null);
  }

  const errEl = $('scale-error');
  if (errEl) { errEl.textContent = ''; hide('scale-error'); }

  renderScalePreview();
  openModal('modal-scale');
}

function renderScalePreview() {
  const wrap = $('scale-weekday-grid');
  wrap.innerHTML = '';
  const dayNames = typeof i18n !== 'undefined' ? i18n.t('weekdays') : ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';

  const now = new Date();
  const currentMonthName = now.toLocaleDateString(locale, { month: 'long' });
  const todayStr = toDateStr(now);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const offset = startOfMonth.getDay();

  let html = `
    <div class="scale-month-block">
      <div class="scale-month-name" style="text-transform: capitalize;">${currentMonthName}</div>
      <div class="scale-mini-grid">
  `;

  // Headers
  dayNames.forEach(d => html += `<div class="scale-hdr">${d}</div>`);

  // Offset days
  for (let i = 0; i < offset; i++) {
    html += `<div class="scale-day" style="opacity: 0; pointer-events: none;"></div>`;
  }

  // Actual days
  for (let idx = 0; idx < S.customSeq.length; idx++) {
    const st = S.customSeq[idx];
    const date = new Date(startOfMonth);
    date.setDate(1 + idx);
    const isToday = toDateStr(date) === todayStr;

    html += `
      <div class="scale-day ${st === 'T' ? 'work-explicit' : (st === 'F' ? 'off-explicit' : '')} ${isToday ? 'scale-today-marker' : ''}" 
           onclick="toggleScaleDay(${idx})">
        ${date.getDate()}
      </div>`;
  }

  html += `</div></div>`;
  wrap.innerHTML = html;

  // Habilita o botão sempre para podermos clicar e mostrar erro
  $('btn-save-scale').disabled = false;
  // Limpa o erro se o usuário começar a interagir
  hide('scale-error');
}

window.toggleScaleDay = (idx) => { play('click'); const s = S.customSeq[idx]; S.customSeq[idx] = s === 'T' ? 'F' : (s === 'F' ? 'T' : 'T'); renderScalePreview(); };

window.modifyWeeks = (delta) => {
  play('click');
  if (delta > 0) {
    for (let i = 0; i < 7; i++) S.customSeq.push(null);
  } else {
    if (S.customSeq.length > 7) S.customSeq.splice(-7);
  }
  renderScalePreview();
};

window.applyPreset = (type) => {
  play('click');
  const presets = {
    '4_serv': 'FTFTFTFTFFF FTFTFTFTFFF'.replace(/ /g, '').split(''), // Exemplo aproximado
    '5_serv': 'FTFTFTFTFTFFF FTFTFTFTFTFFF'.replace(/ /g, '').split(''),
    'dobradinha': 'FTFTFFTTFTFTTF'.split(''),
    'admin': 'FTTTTTF'.split(''),
    '12x36': 'TF'.split(''),
    '24x72': 'TFFF'.split('')
  };

  const base = presets[type];
  if (!base) return;

  const now = new Date();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  // Preenche o mês inteiro repetindo o padrão
  S.customSeq = [];
  for (let i = 0; i < daysInMonth; i++) {
    S.customSeq.push(base[i % base.length]);
  }

  renderScalePreview();
};

async function saveScale() {
  const errEl = $('scale-error');
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  errEl.textContent = '';
  hide('scale-error');

  const seqFull = S.customSeq.map(s => s === 'T' ? 1 : 0);
  const incomplete = S.customSeq.some(x => x === null);
  if (incomplete) {
    errEl.textContent = t('scale_err_incomplete');
    show('scale-error');
    return;
  }

  if (seqFull.every(v => v === 0)) {
    errEl.textContent = t('scale_err_seq');
    show('scale-error');
    return;
  }

  const seq = getShortestPattern(seqFull);

  // A referência agora é o dia 1 do mês atual
  const now = new Date();
  const ref = new Date(now.getFullYear(), now.getMonth(), 1);
  ref.setHours(0, 0, 0, 0);

  const display = seq.length <= 7 ? (seq.filter(v => v === 1).length + 'x' + seq.filter(v => v === 0).length) : (typeof i18n !== 'undefined' ? i18n.t('custom_scale') : 'Escala Custom');
  S.userScale = { sequence: seq, referenceDate: ref.getTime(), display };
  S.forceScale = false;

  showLoading('loading_saving');
  await saveProfile();
  hideLoading();
  showToast(typeof i18n !== 'undefined' ? i18n.t('scale_saved_toast') : 'Escala salva com sucesso');

  $('scale-display').textContent = S.userScale.display;
  show('scale-bar');
  closeModal('modal-scale');
  S.lastRenderedYear = null;
  refreshCalendar();
  runOnboardingFlow();
}

window.setOnboardingSound = (enabled) => {
  S.soundsEnabled = enabled;
  updateSoundIcon();
  localStorage.setItem('agbizu_onboarding_sound', 'done');
  saveProfile();
  closeModal('modal-onboarding-sound');
  play('click');
};

// ======================== SEARCH & PAGINATION ========================
S.searchState = {
  results: [],
  page: 0,
  pageSize: 10
};

function renderSearch(query) {
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const q = query.trim().toLowerCase();

  const countEl = $('events-count');
  const resultsEl = $('search-results');
  resultsEl.innerHTML = '';

  let dedupedFull = [];

  if (!q) {
    if (countEl) countEl.style.display = "none";

    // Pegar todos os itens e ordenar por createdAt para mostrar os 10 mais recentes
    const allEvents = S.events.map(ev => ({ ...ev, itemType: 'event' }));
    const allTrans = S.transactions.map(tr => ({ ...tr, itemType: 'transaction' }));
    const combined = [...allEvents, ...allTrans];

    // Ordenar por data de criação decrescente
    combined.sort((a, b) => {
      const dateA = a.createdAt ? new Date(a.createdAt) : new Date(0);
      const dateB = b.createdAt ? new Date(b.createdAt) : new Date(0);
      return dateB - dateA;
    });

    // Deduplicar para não repetir séries na lista inicial
    const seenEvent = new Set();
    const seenTrans = new Set();
    combined.forEach(item => {
      if (item.itemType === 'transaction') {
        if (!seenTrans.has(item.id)) {
          seenTrans.add(item.id);
          dedupedFull.push(item);
        }
      } else {
        const rootId = item.parentEventId || item.id;
        if (!seenEvent.has(rootId)) {
          seenEvent.add(rootId);
          dedupedFull.push(item);
        }
      }
    });

    // Limitar aos 10 últimos lançamentos
    dedupedFull = dedupedFull.slice(0, 10);
  } else {
    if (countEl) {
      countEl.style.display = "flex";
      countEl.style.gap = "5px";
    }

    const filteredEvents = S.events.filter(ev => {
      const d = new Date(ev.date + 'T12:00:00');
      return (
        ev.title.toLowerCase().includes(q) ||
        (ev.description || '').toLowerCase().includes(q) ||
        (ev.category || '').toLowerCase().includes(q) ||
        d.toLocaleDateString(locale).includes(q)
      );
    }).map(ev => ({ ...ev, itemType: 'event' }));

    const filteredTrans = S.transactions.filter(t => {
      const d = new Date(t.date + 'T12:00:00');
      return (
        (t.desc || '').toLowerCase().includes(q) ||
        (t.type || '').toLowerCase().includes(q) ||
        d.toLocaleDateString(locale).includes(q)
      );
    }).map(t => ({ ...t, itemType: 'transaction' }));

    // Ordenar por data decrescente na busca para ver ocorrências recentes primeiro
    const filtered = [...filteredEvents, ...filteredTrans].sort((a, b) => b.date.localeCompare(a.date));

    // Deduplicar
    const seenEvent = new Set();
    const seenTrans = new Set();
    filtered.forEach(item => {
      if (item.itemType === 'transaction') {
        const rootId = item.id;
        if (!seenTrans.has(rootId)) {
          seenTrans.add(rootId);
          dedupedFull.push(item);
        }
      } else {
        const rootId = item.parentEventId || item.id;
        if (!seenEvent.has(rootId)) {
          seenEvent.add(rootId);
          dedupedFull.push(item);
        }
      }
    });

    if (!dedupedFull.length) {
      if (countEl) countEl.innerHTML = `0 <span data-i18n="events_count_zero">${t('events_count_zero')}</span>`;
      resultsEl.innerHTML = `<div class="no-events">${t('search_no_results')}</div>`;
      return;
    }

    if (countEl) {
      countEl.innerHTML = `${dedupedFull.length} <span data-i18n="events_count_zero">${t('events_count_zero')}</span>`;
      if (typeof i18n !== 'undefined') i18n.applyToDOM();
    }
  }

  S.searchState.results = dedupedFull;
  S.searchState.page = 0;
  renderSearchPage();
}

function renderSearchPage() {
  const resultsEl = $('search-results');
  const btnMore = $('btn-load-more-search');
  if (btnMore) btnMore.remove();

  const start = S.searchState.page * S.searchState.pageSize;
  const end = start + S.searchState.pageSize;
  const items = S.searchState.results.slice(start, end);

  items.forEach(item => {
    if (item.itemType === 'transaction') {
      resultsEl.appendChild(buildFinanceSearchItem(item, true));
    } else {
      resultsEl.appendChild(buildEventItem(item, false, true));
    }
  });

  if (end < S.searchState.results.length) {
    const loadMoreBtn = document.createElement('button');
    loadMoreBtn.id = 'btn-load-more-search';
    loadMoreBtn.className = 'btn btn-outline btn-full';
    loadMoreBtn.style.marginTop = '16px';
    loadMoreBtn.style.marginBottom = '24px';
    loadMoreBtn.innerHTML = `
      <span class="material-symbols-outlined" style="font-size:18px;">expand_more</span>
      <span>${typeof i18n !== 'undefined' ? i18n.t('btn_load_more') : 'Carregar Mais'}</span>
    `;
    loadMoreBtn.onclick = () => {
      S.searchState.page++;
      renderSearchPage();
    };
    resultsEl.appendChild(loadMoreBtn);
  }
}

// Mensagem Diária e Onboarding Sequencial
function runOnboardingFlow() {
  // 1. Escala Obrigatória
  if (S.forceScale) {
    setTimeout(() => { openScaleModal(); }, 400);
    return;
  }

  // 2. Mensagem Bíblica Diária
  const showedBible = checkDailyMessage();
  if (showedBible) return;

  // 3. Onboarding de Som
  checkOnboardingSound();
}

window.checkOnboardingSound = () => {
  if (!localStorage.getItem('agbizu_onboarding_sound')) {
    openModal('modal-onboarding-sound');
  }
};

function checkDailyMessage() {
  if (localStorage.getItem('agbizu_dismiss_bible') === 'true') return false;
  const today = toDateStr(new Date());
  const lastDate = localStorage.getItem('agbizu_last_msg_date');
  if (lastDate === today) return false;

  const dayOfMonth = new Date().getDate();
  const msgs = getMensagensDoDia();
  const msg = msgs.find(m => m.dia === dayOfMonth) || msgs[0];

  $('bible-verse-ref').textContent = msg.versiculo;
  $('bible-message').textContent = `“${msg.mensagem}”`;
  $('bible-reflection').textContent = msg.reflexao;
  if ($('bible-dont-show-again')) $('bible-dont-show-again').checked = false;

  openModal('modal-bible');
  localStorage.setItem('agbizu_last_msg_date', today);
  return true;
}

function updateSoundIcon() {
  const on = S.soundsEnabled;
  if ($('icon-sound-on')) $('icon-sound-on').classList.toggle('hidden', !on);
  if ($('icon-sound-off')) $('icon-sound-off').classList.toggle('hidden', on);

  if ($('shortcut-icon-sound-on')) $('shortcut-icon-sound-on').classList.toggle('hidden', !on);
  if ($('shortcut-icon-sound-off')) $('shortcut-icon-sound-off').classList.toggle('hidden', on);

  localStorage.setItem('agbizu_sounds_enabled', on);
}

document.addEventListener('DOMContentLoaded', () => {
  // Apply i18n on first load
  if (typeof i18n !== 'undefined') {
    i18n.applyToDOM();
    // Re-render calendar on lang change
    document.addEventListener('langchange', () => {
      S.lastRenderedYear = null;
      if (S.currentUser) {
        refreshCalendar();
        // FIX: Only reopen the day modal if it was already open
        const dayModal = $('modal-day');
        if (dayModal && !dayModal.classList.contains('hidden') && S.selectedDate) {
          openDayModal(S.selectedDate);
        }
      }
    });
  }

  loadAudio();

  // ---- Listeners de Teclado/Foco no Login ----
  const loginScr = $('login-screen');
  const loginInputs = [$('inp-email'), $('inp-pass'), $('inp-name'), $('inp-confirm')];
  loginInputs.forEach(inp => {
    if (inp) {
      inp.onfocus = () => loginScr.classList.add('focused');
      // Removido o loginScr.classList.remove('focused') no onblur para manter o topo oculto
      // Desabilita navegação por TAB entre inputs
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
        }
      });
    }
  });

  $('btn-new-event').onclick = () => { window.closeAnyModal(); S.selectedDate = new Date(); openEventForm(); };
  // "Nova Transação" (menu lateral e modal de finanças): sempre abre com a data vazia
  $('btn-new-transaction-side').onclick = () => { window.closeAnyModal(); window.openTransactionForm(); };
  if ($('btn-new-transaction-modal')) {
    $('btn-new-transaction-modal').onclick = () => {
      window.closeAnyModal();
      window.openTransactionForm();
    };
  }

  $('btn-add-from-day').onclick = () => { closeModal('modal-day'); openEventForm(); };
  if ($('btn-add-vacation-from-day')) {
    $('btn-add-vacation-from-day').onclick = () => {
      const date = S.selectedDate || new Date();
      closeModal('modal-day');
      openVacationForm(date);
    };
  }
  $('btn-toggle-sound').onclick = () => { S.soundsEnabled = !S.soundsEnabled; updateSoundIcon(); saveProfile(); };
  if ($('btn-shortcut-sound')) {
    $('btn-shortcut-sound').onclick = () => { S.soundsEnabled = !S.soundsEnabled; updateSoundIcon(); saveProfile(); };
  }
  if ($('btn-logout')) $('btn-logout').onclick = () => { window.closeAnyModal(); openModal('modal-logout'); };
  if ($('btn-confirm-logout')) $('btn-confirm-logout').onclick = () => logout();
  if ($('btn-cancel-logout')) $('btn-cancel-logout').onclick = () => closeModal('modal-logout');
  if ($('btn-close-bible')) {
    $('btn-close-bible').onclick = () => {
      if ($('bible-dont-show-again')?.checked) {
        localStorage.setItem('agbizu_dismiss_bible', 'true');
      }
      closeModal('modal-bible');
      runOnboardingFlow();
    };
  }

  $('btn-open-menu').onclick = () => toggleSideMenu(true);
  $('btn-close-menu').onclick = () => toggleSideMenu(false);
  $('side-menu-overlay').onclick = () => toggleSideMenu(false);
  $('btn-lang-picker').onclick = () => { window.closeAnyModal(); window.openLangPicker(); };

  $('btn-scale-settings').onclick = () => openScaleModal();
  $('btn-view-month').onclick = () => setView('month');
  if ($('btn-view-week')) $('btn-view-week').onclick = () => setView('week');

  // Barra de navegação inferior (mobile)
  document.querySelectorAll('#bottom-nav [data-view]').forEach(b => {
    b.onclick = () => { play('click'); setView(b.dataset.view); };
  });
  if ($('bottom-nav-menu')) $('bottom-nav-menu').onclick = () => { play('click'); toggleSideMenu(true); };
  // Atalhos "Finanças": barra inferior (mobile) e ao lado do "Hoje" (telas maiores)
  ['bottom-nav-finances', 'btn-month-finances', 'btn-week-finances'].forEach(id => {
    const el = $(id);
    if (el) el.onclick = () => { play('click'); toggleSideMenu(false); openFinances(); };
  });
  $('btn-view-year').onclick = () => setView('year');
  $('btn-view-ai').onclick = () => setView('ai');
  $('btn-agent-side').onclick = () => { toggleSideMenu(false); setView('ai'); };

  if ($('month-title')) {
    $('month-title').style.cursor = 'pointer';
    $('month-title').onclick = () => setView('year');
  }
  if ($('btn-prev-month')) $('btn-prev-month').onclick = () => { S.currentDate.setDate(1); S.currentDate.setMonth(S.currentDate.getMonth() - 1); refreshCalendar(); };
  if ($('btn-next-month')) $('btn-next-month').onclick = () => { S.currentDate.setDate(1); S.currentDate.setMonth(S.currentDate.getMonth() + 1); refreshCalendar(); };
  if ($('btn-prev-month-abs')) $('btn-prev-month-abs').onclick = () => { S.currentDate.setDate(1); S.currentDate.setMonth(S.currentDate.getMonth() - 1); refreshCalendar(); };
  if ($('btn-next-month-abs')) $('btn-next-month-abs').onclick = () => { S.currentDate.setDate(1); S.currentDate.setMonth(S.currentDate.getMonth() + 1); refreshCalendar(); };
  window.goToToday = () => {
    S.currentDate = new Date();
    setView('month');
    refreshCalendar();
    toggleSideMenu(false);
  };
  if ($('btn-today')) $('btn-today').onclick = goToToday;
  if ($('btn-go-home')) $('btn-go-home').onclick = goToToday;

  const swiper = $('month-swiper');
  const wrapper = $('month-slides-wrapper');

  if (swiper && wrapper) {
    let startX = 0, currentTranslate = 0, isDragging = false;

    swiper.addEventListener('touchstart', e => {
      startX = e.touches[0].clientX;
      isDragging = true;
      wrapper.style.transition = 'none';
    }, { passive: true });

    swiper.addEventListener('touchmove', e => {
      if (!isDragging) return;
      const diff = e.touches[0].clientX - startX;
      const m = S.currentDate.getMonth();
      const translate = -(m * wrapper.offsetWidth) + diff;
      wrapper.style.transform = `translateX(${translate}px)`;
    }, { passive: true });

    swiper.addEventListener('touchend', e => {
      if (!isDragging) return;
      isDragging = false;
      const diff = e.changedTouches[0].clientX - startX;
      wrapper.style.transition = '';

      if (Math.abs(diff) > swiper.offsetWidth / 5) {
        S.currentDate.setDate(1);
        if (diff > 0) S.currentDate.setMonth(S.currentDate.getMonth() - 1);
        else S.currentDate.setMonth(S.currentDate.getMonth() + 1);
      }
      refreshCalendar();
    }, { passive: true });
  }
  if ($('btn-prev-year')) $('btn-prev-year').onclick = () => { S.currentDate.setFullYear(S.currentDate.getFullYear() - 1); renderYearView(); };
  if ($('btn-next-year')) $('btn-next-year').onclick = () => { S.currentDate.setFullYear(S.currentDate.getFullYear() + 1); renderYearView(); };
  if ($('btn-back-to-month')) $('btn-back-to-month').onclick = () => setView('month');
  if ($('evt-recurrence')) {
    $('evt-recurrence').onchange = (e) => {
      const endRow = $('evt-end-row');
      if (endRow) endRow.classList.toggle('hidden', e.target.value !== 'periodo');
    };
  }
  if ($('event-form')) $('event-form').onsubmit = saveEventForm;
  if ($('btn-close-day')) $('btn-close-day').onclick = () => closeModal('modal-day');
  if ($('btn-close-event')) $('btn-close-event').onclick = () => closeModal('modal-event');
  if ($('btn-cancel-event')) $('btn-cancel-event').onclick = () => closeModal('modal-event');
  if ($('btn-delete-event')) {
    let clickedDel = false;
    $('btn-delete-event').onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (clickedDel) return;
      clickedDel = true;
      if (S.editingEventId) {
        closeModal('modal-event');
        window.showConfirmModal('confirm_delete_title', 'confirm_delete_desc', async () => {
          await window.delEvent(S.editingEventId);
        });
      }
      setTimeout(() => clickedDel = false, 500); // Libera após 500ms
    };
  }
  if ($('btn-open-scale')) $('btn-open-scale').onclick = () => { toggleSideMenu(false); openScaleModal(); };
  if ($('btn-close-scale')) $('btn-close-scale').onclick = () => closeModal('modal-scale');
  if ($('btn-save-scale')) $('btn-save-scale').onclick = () => { saveScale(); trackAction('save_scale'); };
  if ($('btn-clear-seq')) $('btn-clear-seq').onclick = () => {
    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    S.customSeq = new Array(daysInMonth).fill(null);
    renderScalePreview();
  };

  document.querySelectorAll('.cat-btn').forEach(b => b.onclick = () => {
    const previousCategory = document.querySelector('.cat-btn.active')?.dataset.cat;
    document.querySelectorAll('.cat-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    const wasRestricted = previousCategory === 'ferias' || previousCategory === 'aniversario';
    applyCategoryRecurrenceRules(b.dataset.cat, wasRestricted);
    updateWorkBadge($('evt-date').value);
  });

  // ---- Pesquisa ----
  if ($('btn-search')) {
    $('btn-search').onclick = () => {
      window.closeAnyModal();
      if ($('btn-clear-search')) $('btn-clear-search').onclick = () => { if ($('search-input')) $('search-input').value = ''; renderSearch(''); };
      play('click'); $('search-input').value = ''; renderSearch('');
      openModal('modal-search');
      setTimeout(() => $('search-input').focus(), 400);
    };
  }
  if ($('search-input')) $('search-input').oninput = e => renderSearch(e.target.value);
  if ($('btn-close-search')) $('btn-close-search').onclick = () => closeModal('modal-search');

  // ---- Financeira ----
  if ($('btn-open-finances')) $('btn-open-finances').onclick = () => { toggleSideMenu(false); play('click'); openFinances(); };
  if ($('btn-close-finances')) $('btn-close-finances').onclick = () => closeModal('modal-finances');
  if ($('btn-add-transaction')) $('btn-add-transaction').onclick = () => { closeModal('modal-finances'); window.openTransactionForm(); };
  if ($('btn-close-transaction')) $('btn-close-transaction').onclick = () => closeModal('modal-transaction');
  if ($('btn-delete-transaction')) {
    let clickedDelTrans = false;
    $('btn-delete-transaction').onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (clickedDelTrans) return;
      clickedDelTrans = true;
      if (S.editingTransactionId) {
        // Modal de confirmação já é chamado em window.deleteTransaction
        window.deleteTransaction(S.editingTransactionId);
        closeModal('modal-transaction');
      }
      setTimeout(() => clickedDelTrans = false, 500);
    };
  }

  window.updateGlobalFinanceVisibility = function () {
    const container = $('finance-global-summary-container');
    const aiContainer = $('agent-finance-global-summary');
    const iconVisible = $('icon-finance-visible');
    const iconHidden = $('icon-finance-hidden');
    const shortVisible = $('shortcut-icon-finance-on');
    const shortHidden = $('shortcut-icon-finance-off');

    if (S.showGlobalFinance) {
      if (container) container.style.display = 'block';
      if (aiContainer) aiContainer.style.display = 'grid';
      if (iconVisible) iconVisible.classList.remove('hidden');
      if (iconHidden) iconHidden.classList.add('hidden');
      if (shortVisible) shortVisible.classList.remove('hidden');
      if (shortHidden) shortHidden.classList.add('hidden');
      showToast('Show Finance Bar');
    } else {
      if (container) container.style.display = 'none';
      if (aiContainer) aiContainer.style.display = 'none';
      if (iconVisible) iconVisible.classList.add('hidden');
      if (iconHidden) iconHidden.classList.remove('hidden');
      if (shortVisible) shortVisible.classList.add('hidden');
      if (shortHidden) shortHidden.classList.remove('hidden');
      showToast('Close Finance Bar');

    }
    localStorage.setItem('agbizu_show_global_finance', S.showGlobalFinance);
    syncFinanceBarSwitch();
  };

  // Interruptor no modal de finanças: reflete e alterna a barra da tela inicial
  function syncFinanceBarSwitch() {
    const sw = $('btn-toggle-finance-bar-modal');
    if (!sw) return;
    const on = !!S.showGlobalFinance;
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
    sw.classList.toggle('on', on);
    const icon = sw.querySelector('.finance-bar-switch-icon');
    if (icon) icon.textContent = on ? 'visibility' : 'visibility_off';
    const st = $('finance-bar-switch-state');
    if (st) {
      const key = on ? 'finance_bar_toggle_on' : 'finance_bar_toggle_off';
      st.setAttribute('data-i18n', key);
      st.textContent = typeof i18n !== 'undefined' ? i18n.t(key) : (on ? 'Visível' : 'Oculta');
    }
  }
  if ($('btn-toggle-finance-bar-modal')) {
    $('btn-toggle-finance-bar-modal').onclick = () => {
      S.showGlobalFinance = !S.showGlobalFinance;
      window.updateGlobalFinanceVisibility();
      play('click');
    };
  }

  window.updateGlobalFinanceVisibility();

  if ($('btn-toggle-global-finance')) {
    $('btn-toggle-global-finance').onclick = () => {

      S.showGlobalFinance = !S.showGlobalFinance;
      window.updateGlobalFinanceVisibility();
      play('click');
      toggleSideMenu(false);


    };
  }

  if ($('btn-shortcut-finance')) {
    $('btn-shortcut-finance').onclick = () => {
      S.showGlobalFinance = !S.showGlobalFinance;
      window.updateGlobalFinanceVisibility();
      play('click');
    };
  }

  if ($('btn-close-global-finance')) {
    $('btn-close-global-finance').onclick = () => {
      S.showGlobalFinance = false;
      window.updateGlobalFinanceVisibility();
      play('click');
    };
  }

  if ($('finance-global-summary')) {
    $('finance-global-summary').style.cursor = 'pointer';
    $('finance-global-summary').onclick = () => {
      play('click');
      openFinances();
    };
  }

  window.setTransType = (type) => {
    S.financeType = type;
    const incBtn = $('trans-type-income');
    const expBtn = $('trans-type-expense');
    if (type === 'income') {
      if (incBtn) incBtn.classList.add('active');
      if (expBtn) expBtn.classList.remove('active');
    } else {
      if (expBtn) expBtn.classList.add('active');
      if (incBtn) incBtn.classList.remove('active');
    }
  };

  if ($('trans-type-income')) $('trans-type-income').onclick = () => { window.setTransType('income'); play('click'); };
  if ($('trans-type-expense')) $('trans-type-expense').onclick = () => { window.setTransType('expense'); play('click'); };

  if ($('trans-recurrence')) {
    $('trans-recurrence').addEventListener('change', (e) => {
      const gInsts = $('group-installments');
      if (gInsts) {
        if (e.target.value === 'none') {
          gInsts.classList.add('hidden');
          $('trans-installments').value = '';
        } else {
          gInsts.classList.remove('hidden');
        }
      }
    });
  }

  if ($('transaction-form')) {
    let isSavingTrans = false;
    $('transaction-form').onsubmit = async (e) => {
      e.preventDefault();
      if (isSavingTrans) return;
      play('click');
      const transId = S.editingTransactionId || Date.now().toString();
      const transAmount = roundAmount($('trans-amount').value);
      const transFifthBiz = !!$('trans-fifth-biz')?.checked;
      const transDateValue = transFifthBiz ? fifthBizDateFromInput('trans') : parseDate($('trans-date').value);
      const transDescValue = $('trans-desc').value || (typeof i18n !== 'undefined' ? i18n.t('default_transaction') : 'Transação');

      const original = S.editingTransactionId ? S.transactions.find(t => t.id === S.editingTransactionId) : null;

      const saveDataLocal = {
        id: transId,
        type: S.financeType,
        desc: transDescValue,
        amount: transAmount,
        date: transDateValue,
        recurrence: $('trans-recurrence')?.value || 'none',
        installments: parseInt($('trans-installments')?.value) || 0,
        fifthBizDay: transFifthBiz,
        createdAt: original && original.createdAt ? original.createdAt : new Date().toISOString()
      };
      // Compras da Lista de Compras: mantém os produtos guardados na despesa
      if (original && original.items) {
        saveDataLocal.items = original.items;
        if (original.source) saveDataLocal.source = original.source;
      }
      const isRecurring = original && original.recurrence && original.recurrence !== 'none';
      let shouldAsk = isRecurring;
      let hideOnlyThis = false;

      if (original) {
        const recurrenceChanged = (saveDataLocal.recurrence !== original.recurrence || saveDataLocal.installments !== (original.installments || 0) || saveDataLocal.fifthBizDay !== !!original.fifthBizDay);
        const mainPropsSame = (saveDataLocal.desc === original.desc && saveDataLocal.amount === original.amount && saveDataLocal.type === original.type && saveDataLocal.date === original.date);

        if (recurrenceChanged) {
          hideOnlyThis = true;
          if (mainPropsSame) {
            shouldAsk = false;
          }
        }
      }

      const isEditingVirtual = isRecurring && S.editingOccurrenceDate !== original?.date;

      const finishTransSave = () => {
        S.lastRenderedYear = null;
        refreshCalendar();
        if (!$('modal-finances').classList.contains('hidden')) updateFinanceUI();
        hideLoading();
        closeModal('modal-transaction');
        setTimeout(() => isSavingTrans = false, 500);
      };

      const performAllSave = async () => {
        showLoading('loading_saving');
        const finalData = { ...saveDataLocal };
        if (isEditingVirtual && original && saveDataLocal.fifthBizDay) {
          // Série no 5º dia útil: o início continua no mês original da série
          const origStart = new Date(original.date + 'T12:00:00');
          finalData.date = getFifthBusinessDay(origStart.getFullYear(), origStart.getMonth());
        } else if (isEditingVirtual && original) {
          if (saveDataLocal.date !== S.editingOccurrenceDate) {
            const dOld = new Date(S.editingOccurrenceDate + 'T12:00:00');
            const dNew = new Date(saveDataLocal.date + 'T12:00:00');
            const diffMs = dNew.getTime() - dOld.getTime();
            const origStart = new Date(original.date + 'T12:00:00');
            const newStart = new Date(origStart.getTime() + diffMs);
            finalData.date = toDateStr(newStart);
          } else {
            finalData.date = original.date;
          }
        }
        if (original && original.dueDay && finalData.date === original.date && finalData.recurrence === original.recurrence) {
          finalData.dueDay = original.dueDay;
        }
        const idx = S.transactions.findIndex(t => t.id === transId);
        if (idx !== -1) S.transactions[idx] = finalData; else {
          S.transactions.push(finalData);
          showToast(typeof i18n !== 'undefined' ? i18n.t('finance_added_toast') : 'Nova finança adicionada');
        }
        await userRef(`transactions/${transId}`).set(finalData);
        finishTransSave();
      };

      const performInstanceSave = async () => {
        try {
          showLoading('loading_saving');
          if (original) {
            const oldOccDate = S.editingOccurrenceDate;
            const newOccDate = saveDataLocal.date;

            const overrideData = {
              desc: saveDataLocal.desc,
              amount: saveDataLocal.amount,
              type: saveDataLocal.type,
              date: newOccDate
            };

            if (!original.overrides) original.overrides = {};
            if (!original.excludedDates) original.excludedDates = {};

            if (oldOccDate !== newOccDate) {
              original.excludedDates[oldOccDate] = true;
              await userRef(`transactions/${original.id}/excludedDates/${oldOccDate}`).set(true);

              if (original.overrides[oldOccDate]) {
                delete original.overrides[oldOccDate];
                await userRef(`transactions/${original.id}/overrides/${oldOccDate}`).remove();
              }

              original.overrides[newOccDate] = overrideData;
              await userRef(`transactions/${original.id}/overrides/${newOccDate}`).set(overrideData);
            } else {
              original.overrides[oldOccDate] = overrideData;
              await userRef(`transactions/${original.id}/overrides/${oldOccDate}`).set(overrideData);
            }
          }
          finishTransSave();
        } catch (err) {
          console.error("Erro ao salvar sobreposição de transação:", err);
          const msg = typeof i18n !== 'undefined' ? i18n.t('err_process_transaction') : "Erro ao processar transação.";
          const statusEl = $('transaction-form-status');
          if (statusEl) {
            statusEl.textContent = msg;
            statusEl.classList.remove('hidden');
          } else {
            createToast({ title: "Erro", message: msg, type: "error", icon: "error" });
          }
          hideLoading();
        }
      };

      try {
        if (shouldAsk) {
          window.showRecurrenceChoiceModal(performInstanceSave, performAllSave, hideOnlyThis);
          isSavingTrans = false;
        } else {
          isSavingTrans = true;
          await performAllSave();
        }
      } catch (err) {
        hideLoading();
        console.error("Error saving transaction:", err);
        const msg = typeof i18n !== 'undefined' ? i18n.t('err_save_transaction') : "Erro ao salvar transação. Verifique sua conexão.";
        const statusEl = $('transaction-form-status');
        if (statusEl) {
          statusEl.textContent = msg;
          statusEl.classList.remove('hidden');
        } else {
          createToast({ title: "Erro", message: msg, type: "error", icon: "error" });
        }
        isSavingTrans = false;
      }
    };
  }

  // ======================== VERIFICATION SCREEN LOGIC ========================
  window.showVerificationScreen = function () {
    hide('login-screen');
    hide('app-screen');
    show('verification-screen');
    if ($('verification-screen')) $('verification-screen').style.display = 'flex';

    if ($('verify-phone')) {
      $('verify-phone').value = '';
      applyMask('verify-phone', 'phone');
    }
    if ($('group-verify-code-v2')) $('group-verify-code-v2').classList.add('hidden');
    if ($('verification-actions')) $('verification-actions').classList.add('hidden');
    if ($('verify-status')) $('verify-status').classList.add('hidden');

    hideLoading();
  };

  window.requestVerificationV2 = async function () {
    const phone = $('verify-phone').value.trim();
    const statusEl = $('verify-status');
    if (!phone || phone.length < 10) {
      if (statusEl) {
        statusEl.textContent = "Digite um número com DDD (Ex: 5511999999999)";
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
      return;
    }

    showLoading('loading_wait');
    play('click');

    const code = Math.floor(1000 + Math.random() * 9000).toString();
    S.pendingVerificationCode = code;

    try {
      // DUPLICATE CHECK
      const existingSnap = await db.ref('users').orderByChild('phoneNumber').equalTo(phone).once('value');
      if (existingSnap.exists()) {
        const owners = existingSnap.val();
        const otherOwner = Object.keys(owners).find(uid => uid !== S.currentUser);
        if (otherOwner) {
          hideLoading();
          if (statusEl) {
            statusEl.textContent = "Este número já está em uso em outra conta.";
            statusEl.style.color = "#dc2626";
            statusEl.classList.remove('hidden');
          }
          return;
        }
      }

      await db.ref('verification_queue').push({
        userId: S.currentUser,
        phoneNumber: phone,
        code: code,
        timestamp: Date.now()
      });

      hideLoading();
      if ($('group-verify-code-v2')) $('group-verify-code-v2').classList.remove('hidden');

      if (statusEl) {
        statusEl.textContent = "Código enviado ao WhatsApp!";
        statusEl.style.color = "#16a34a";
        statusEl.classList.remove('hidden');
      }
    } catch (err) {
      hideLoading();
      if (statusEl) {
        statusEl.textContent = "Erro: " + err.message;
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
    }
  };

  window.confirmVerificationV2 = function () {
    const inputCode = $('verify-code-v2').value.trim();
    const statusEl = $('verify-status');
    if (inputCode === S.pendingVerificationCode) {
      S.isPhoneVerified = true;
      S.verifiedPhone = $('verify-phone').value.trim();
      if ($('verification-actions')) $('verification-actions').classList.remove('hidden');
      if ($('group-verify-code-v2')) $('group-verify-code-v2').classList.add('hidden');
      if (statusEl) {
        statusEl.textContent = "WhatsApp validado com sucesso!";
        statusEl.style.color = "#16a34a";
        statusEl.classList.remove('hidden');
      }
    } else {
      if (statusEl) {
        statusEl.textContent = "Código incorreto.";
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
    }
  };

  window.saveVerificationV2 = async function () {
    if (!S.currentUser) return;
    const phone = S.verifiedPhone;

    if (!phone) {
      alert("Por favor, valide seu WhatsApp primeiro.");
      return;
    }

    showLoading('loading_saving');
    play('click');
    try {
      await userRef().update({
        phoneNumber: phone
      });

      hide('verification-screen');
      createToast({ title: "Bem-vindo!", message: "Conta verificada com sucesso.", type: "success" });

      // Reload page to start app cleanly or call initApp
      window.location.reload();
    } catch (err) {
      hideLoading();
      alert("Erro ao salvar: " + err.message);
    }
  };

  // Keep old settings logic but update it to use the new redirection if they clear the number
  window.openSettings = function () {
    if (!S.currentUser) return;
    showLoading();
    play('click');
    userRef().once('value', (snap) => {
      hideLoading();
      const data = snap.val() || {};
      const phoneVal = data.phoneNumber || '';

      if ($('settings-name')) $('settings-name').value = data.displayName || '';
      if ($('settings-phone')) {
        $('settings-phone').value = phoneVal;
        S.verifiedPhone = phoneVal || null;
        S.isPhoneVerified = !!phoneVal;
      }

      // Resetar UI de verificação
      if ($('group-settings-verify-code')) $('group-settings-verify-code').classList.add('hidden');
      if ($('settings-verify-code')) $('settings-verify-code').value = '';
      if ($('settings-verify-status')) {
        $('settings-verify-status').textContent = '';
        $('settings-verify-status').classList.add('hidden');
      }

      if ($('settings-form-actions')) $('settings-form-actions').classList.remove('hidden');
      if ($('btn-save-settings')) $('btn-save-settings').disabled = false;

      openModal('modal-settings');
    });
  };

  // ======================== MODAL SETTINGS LOGIC (Original) ========================
  window.requestVerification = async function () {
    const phone = $('settings-phone').value.trim();
    const statusEl = $('settings-verify-status');
    if (!phone || phone.length < 10) {
      if (statusEl) {
        statusEl.textContent = "Por favor, digite um número válido com DDD (Ex: 5511999999999)";
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
      return;
    }

    showLoading('loading_wait');
    play('click');

    const code = Math.floor(1000 + Math.random() * 9000).toString();
    S.pendingVerificationCode = code;

    try {
      // DUPLICATE CHECK
      const existingSnap = await db.ref('users').orderByChild('phoneNumber').equalTo(phone).once('value');
      if (existingSnap.exists()) {
        const owners = existingSnap.val();
        const otherOwner = Object.keys(owners).find(uid => uid !== S.currentUser);
        if (otherOwner) {
          hideLoading();
          if (statusEl) {
            statusEl.textContent = "Este número já está sendo usado por outro usuário.";
            statusEl.style.color = "#dc2626";
            statusEl.classList.remove('hidden');
          }
          return;
        }
      }

      await db.ref('verification_queue').push({
        userId: S.currentUser,
        phoneNumber: phone,
        code: code,
        timestamp: Date.now()
      });

      hideLoading();
      if ($('group-settings-verify-code')) $('group-settings-verify-code').classList.remove('hidden');
      if ($('settings-form-actions')) $('settings-form-actions').classList.add('hidden');

      if (statusEl) {
        statusEl.textContent = "Código enviado com sucesso!";
        statusEl.style.color = "#16a34a";
        statusEl.classList.remove('hidden');
      }
    } catch (err) {
      hideLoading();
      if (statusEl) {
        statusEl.textContent = "Erro: " + err.message;
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
    }
  };

  window.confirmVerification = function () {
    const inputCode = $('settings-verify-code').value.trim();
    const statusEl = $('settings-verify-status');
    if (inputCode === S.pendingVerificationCode) {
      S.isPhoneVerified = true;
      S.verifiedPhone = $('settings-phone').value.trim();
      if ($('settings-form-actions')) $('settings-form-actions').classList.remove('hidden');
      if ($('btn-save-settings')) $('btn-save-settings').disabled = false;
      if ($('group-settings-verify-code')) $('group-settings-verify-code').classList.add('hidden');
      if (statusEl) {
        statusEl.textContent = "WhatsApp validado com sucesso!";
        statusEl.style.color = "#16a34a";
        statusEl.classList.remove('hidden');
      }
    } else {
      if (statusEl) {
        statusEl.textContent = "Código incorreto. Tente novamente.";
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
    }
  };

  window.saveSettings = async function () {
    if (!S.currentUser) return;
    const name = $('settings-name').value.trim();
    const statusEl = $('settings-verify-status');

    if (!name) {
      if (statusEl) {
        statusEl.textContent = "O nome não pode estar vazio.";
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
      return;
    }

    showLoading('loading_saving');
    play('click');
    try {
      await userRef().update({
        displayName: name
      });
      S.userProfile = { ...(S.userProfile || {}), displayName: name };
      renderSideMenuUser();
      closeModal('modal-settings');
      hideLoading();
      createToast({ title: "Sucesso", message: "Configurações salvas!", type: "success" });
    } catch (err) {
      hideLoading();
      if (statusEl) {
        statusEl.textContent = "Erro ao salvar: " + err.message;
        statusEl.style.color = "#dc2626";
        statusEl.classList.remove('hidden');
      }
    }
  };

  if ($('btn-open-settings')) $('btn-open-settings').onclick = window.openSettings;
  if ($('btn-close-settings')) $('btn-close-settings').onclick = () => closeModal('modal-settings');
  if ($('btn-save-settings')) $('btn-save-settings').onclick = window.saveSettings;
  if ($('btn-request-verify')) $('btn-request-verify').onclick = window.requestVerification;
  if ($('btn-confirm-verify')) $('btn-confirm-verify').onclick = window.confirmVerification;

  // Phone field no longer controls save-button visibility

  if ($('btn-add-fin-from-day')) {
    $('btn-add-fin-from-day').onclick = () => {
      play('click');
      const d = S.selectedDate || new Date();
      closeModal('modal-day');
      window.openTransactionForm(d);
    };
  }

  if ($('btn-ignore-event-instance')) {
    $('btn-ignore-event-instance').onclick = () => {
      const dateStr = parseDate($('evt-date').value);
      const eventId = S.editingEventId;
      if (eventId && dateStr) window.ignoreEventInstance(eventId, dateStr);
    };
  }

  if ($('btn-ignore-trans-instance')) {
    $('btn-ignore-trans-instance').onclick = () => {
      const dateStr = parseDate($('trans-date').value);
      const transId = S.editingTransactionId;
      if (transId && dateStr) window.ignoreTransactionInstance(transId, dateStr);
    };
  }
  document.querySelectorAll('.modal-sheet').forEach(sheet => {
    const overlay = sheet.parentElement;
    const overlayId = overlay.id;
    let startY = 0, currentY = 0, isDragging = false;

    const startDrag = (e) => {
      if (e.target.closest('button, input, select')) return;

      // Se clicou no overlay, só inicia se for NO FUNDO (área escura)
      if (e.currentTarget === overlay && e.target !== overlay) return;

      startY = e.clientY; currentY = 0;
      isDragging = true;
      sheet.style.transition = 'none';
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    const onMove = (e) => {
      if (!isDragging) return;
      currentY = e.clientY - startY;
      if (currentY > 0) {
        e.preventDefault();
        sheet.style.transform = `translateY(${currentY}px)`;
      }
    };

    const onUp = (e) => {
      if (!isDragging) return;
      isDragging = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);

      if (currentY < 10 && e.target === overlay) {
        // Tratado pelo document.click global para evitar ghost clicks
      } else if (currentY > 60) { // Arraste profundo
        sheet.style.transition = 'transform 0.2s cubic-bezier(0.4, 0, 1, 1)';
        sheet.style.transform = 'translateY(100%)';
        setTimeout(() => closeModal(overlayId), 180);
      } else { // Arraste curto (volta)
        sheet.style.transition = 'transform 0.4s cubic-bezier(0.18, 0.89, 0.32, 1.28)';
        sheet.style.transform = 'translateY(0)';
      }
      currentY = 0;
    };

    // Registrar alças: Barra cinza, Cabeçalho e o próprio Fundo (Overlay)
    const handle = sheet.querySelector('.modal-handle');
    const header = sheet.querySelector('.modal-header');

    if (handle) handle.addEventListener('pointerdown', startDrag);
    if (header) header.addEventListener('pointerdown', startDrag);
    overlay.addEventListener('pointerdown', startDrag);

    // Impedir que o toque dentro do conteúdo do modal cause conflito de scroll/drag no fundo
    sheet.addEventListener('pointerdown', (e) => {
      if (e.target !== handle && !header.contains(e.target)) e.stopPropagation();
    }, { passive: true });
  });

  // ---- Inteligência de Teclado (Mobile) ----
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const updateKeyboard = () => {
      // Diferença entre a tela total e a área visível (teclado)
      const h = window.innerHeight - vv.height;
      document.documentElement.style.setProperty('--keyboard-h', (h > 60 ? h : 0) + 'px');

      // Auto-scroll para o campo focado
      const active = document.activeElement;
      if (h > 60 && active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
        setTimeout(() => active.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
      }
    };
    vv.addEventListener('resize', updateKeyboard);
    vv.addEventListener('scroll', updateKeyboard);
  }
});
// ======================== FINANCE LOGIC ========================
function updateFinanceUI(skipList = false) {
  const m = S.currentDate.getMonth();
  const y = S.currentDate.getFullYear();
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const monthName = new Date(y, m, 1).toLocaleDateString(locale, { month: 'long' });

  if ($('finance-month-label')) {
    $('finance-month-label').textContent = (typeof i18n !== 'undefined' ? i18n.t('finance_month_summary') : 'Resumo de') + ' ' + monthName;
  }

  let totalInc = 0, totalExp = 0;
  let totalPaid = 0, totalPending = 0;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const allForMonth = [];

  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(y, m, i);
    const trs = getTransactionsForDate(d);
    trs.forEach(t => {
      const isPaid = (t.overrides && t.overrides[t.occurrenceDate || toDateStr(d)] && t.overrides[t.occurrenceDate || toDateStr(d)].checked !== undefined)
        ? t.overrides[t.occurrenceDate || toDateStr(d)].checked
        : !!t.checked;

      if (!t.isIgnored) {
        if (t.type === 'income') {
          totalInc += t.amount;
        } else if (t.type === 'expense') {
          totalExp += t.amount;
          if (isPaid) totalPaid += t.amount;
          else totalPending += t.amount;
        } else if (t.type === 'postponed') {
          totalExp -= t.amount; // Reduz o total de despesas a considerar
        }
      }
      if (!allForMonth.some(x => x.id === t.id && x.occurrenceDate === t.occurrenceDate)) {
        allForMonth.push(t);
      }
    });
  }

  const finIncEl = $('fin-total-income');
  const finExpEl = $('fin-total-expenses');
  const finBalEl = $('fin-total-balance');
  const finPaidEl = $('fin-total-paid');
  const finPendingEl = $('fin-total-pending');

  if (finIncEl) finIncEl.textContent = formatVal(roundAmount(totalInc));
  if (finExpEl) finExpEl.textContent = formatVal(roundAmount(totalExp));
  if (finBalEl) finBalEl.textContent = formatVal(roundAmount(totalInc - totalExp));
  if (finPaidEl) finPaidEl.textContent = formatVal(roundAmount(totalPaid));
  if (finPendingEl) finPendingEl.textContent = formatVal(roundAmount(totalPending));

  // Espelhos no Modal
  let mOut = 0, mIn = 0;
  allForMonth.forEach(t => {
    if (t.isIgnored) return;
    if (t.type === 'postponed') mOut += t.amount;
    if (t.type === 'expense' && t.desc && t.desc.includes('Déficit')) mIn += t.amount;
  });

  const fMOut = $('fin-mirror-out');
  const fMIn = $('fin-mirror-in');
  const tFin = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  if (fMOut) {
    if (mOut > 0) {
      fMOut.classList.remove('hidden');
      $('fin-val-mirror-out').textContent = formatVal(roundAmount(mOut));
      if ($('lbl-fin-mirror-out')) $('lbl-fin-mirror-out').textContent = tFin('finance_postponed_sent');
    } else fMOut.classList.add('hidden');
  }
  if (fMIn) {
    if (mIn > 0) {
      fMIn.classList.remove('hidden');
      $('fin-val-mirror-in').textContent = formatVal(roundAmount(mIn));
      if ($('lbl-fin-mirror-in')) $('lbl-fin-mirror-in').textContent = tFin('finance_deficit_received');
    } else fMIn.classList.add('hidden');
  }

  // skipList: só totais (usado após o toggle otimista, para o card não "pular")
  if (!skipList) renderFinanceList(allForMonth);
}

function openFinances() {
  // Resetar filtro ao abrir o modal
  _financeFilter = 'all';
  Object.values(FILTER_CARD_IDS).forEach(id => { const el = $(id); if (el) el.style.boxShadow = 'none'; });
  updateFinanceUI();
  initQuickTransactions();
  setQuickFab(false);
  openModal('modal-finances');
  trackAction('view_finances');
}

// ── Lançamento rápido (botão flutuante do modal de finanças) ────────────────
let _quickType = 'expense';
let _quickFromFinances = false;

// Visível com o app aberto, menu lateral fechado e nenhum modal aberto
// (exceto o de finanças, sobre o qual o botão continua disponível).
function updateQuickFabVisibility() {
  const fab = $('quick-fab');
  if (!fab) return;
  const logged = !!localStorage.getItem('agbizu_session') && !$('app-screen')?.classList.contains('hidden');
  const openModals = [...document.querySelectorAll('.modal-overlay:not(.hidden)')].map(m => m.id);
  const onlyFinances = openModals.length === 1 && openModals[0] === 'modal-finances';
  const menuOpen = $('side-menu')?.classList.contains('active');
  const visible = logged && !menuOpen && (openModals.length === 0 || onlyFinances);
  fab.classList.toggle('hide', !visible);
  fab.classList.toggle('over-modal', onlyFinances);
  if (!visible) setQuickFab(false);
}

function setQuickFab(open) {
  const fab = $('quick-fab');
  if (!fab) return;
  fab.classList.toggle('open', open);
  $('btn-quick-fab')?.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function returnToFinances() {
  if (!_quickFromFinances) { updateQuickFabVisibility(); return; }
  lastModalOpen = 0; // permite reabrir na sequência
  openFinances();
}

function openQuickTransaction(type) {
  _quickType = type === 'income' ? 'income' : 'expense';
  _quickFromFinances = !$('modal-finances')?.classList.contains('hidden');
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const key = _quickType === 'income' ? 'quick_income' : 'quick_expense';
  const title = $('quick-trans-title');
  if (title) { title.setAttribute('data-i18n', key); title.textContent = t(key); }
  const modal = $('modal-quick-trans');
  if (modal) modal.dataset.type = _quickType;
  $('quick-trans-desc').value = '';
  $('quick-trans-desc').placeholder = t(_quickType === 'income' ? 'quick_desc_ph_income' : 'quick_desc_ph_expense');
  $('quick-trans-amount').value = '';
  $('quick-trans-error')?.classList.add('hidden');
  const lang = (typeof i18n !== 'undefined' && i18n.lang) ? i18n.lang() : 'pt';
  const today = new Date();
  $('quick-trans-date-text').textContent = `${t('quick_today')} · ${today.toLocaleDateString(lang === 'en' ? 'en-US' : 'pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}`;
  setQuickFab(false);
  lastModalOpen = 0;
  openModal('modal-quick-trans');
  setTimeout(() => $('quick-trans-desc')?.focus(), 350);
}

let _savingQuick = false;
async function saveQuickTransaction(e) {
  if (e) e.preventDefault();
  if (_savingQuick) return;
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const amount = roundAmount($('quick-trans-amount').value);
  if (!(amount > 0)) {
    $('quick-trans-error')?.classList.remove('hidden');
    $('quick-trans-amount').focus();
    return;
  }
  _savingQuick = true;
  const id = Date.now().toString();
  const desc = $('quick-trans-desc').value.trim() || t(_quickType === 'income' ? 'quick_income' : 'quick_expense');
  const data = {
    id,
    type: _quickType,
    desc,
    amount,
    date: toDateStr(new Date()),
    recurrence: 'none',
    installments: 0,
    createdAt: new Date().toISOString()
  };
  play('click');
  showLoading('loading_saving');
  try {
    await userRef(`transactions/${id}`).set(data);
    if (!S.transactions.some(x => x.id === id)) S.transactions.push(data);
    S.lastRenderedYear = null;
    refreshCalendar();
    hideLoading();
    closeModal('modal-quick-trans');
    returnToFinances();
    showToast(t('finance_added_toast')); // depois de abrir (openModal limpa os toasts)
  } catch (err) {
    console.error('Erro ao lançar transação rápida:', err);
    hideLoading();
    createToast({ title: 'Erro', message: t('err_process_transaction'), type: 'error', icon: 'error' });
  } finally {
    setTimeout(() => _savingQuick = false, 400);
  }
}

function openFullTransactionFromQuick() {
  const type = _quickType;
  const desc = $('quick-trans-desc')?.value.trim() || '';
  const amount = $('quick-trans-amount')?.value || '';
  lastModalOpen = 0;
  window.openTransactionForm(new Date());
  window.setTransType(type);
  if (desc && $('trans-desc')) $('trans-desc').value = desc;
  if (amount && $('trans-amount')) $('trans-amount').value = amount;
  setTimeout(() => $('trans-desc')?.focus(), 350);
}

function initQuickTransactions() {
  const main = $('btn-quick-fab');
  if (!main || main.dataset.bound) return;
  main.dataset.bound = '1';
  main.onclick = (e) => {
    e.stopPropagation();
    play('click');
    setQuickFab(!$('quick-fab').classList.contains('open'));
  };
  document.querySelectorAll('#quick-fab [data-quick]').forEach(b => {
    b.onclick = (e) => {
      e.stopPropagation();
      if (b.dataset.quick === 'cart') {
        // Lista de Compras (shopping.js)
        play('click');
        setQuickFab(false);
        if (window.Shopping) window.Shopping.openCart();
        return;
      }
      if (b.dataset.quick === 'file') {
        // Enviar Arquivo (file-import.js)
        play('click');
        setQuickFab(false);
        if (window.FileImport) window.FileImport.open();
        return;
      }
      openQuickTransaction(b.dataset.quick);
    };
  });
  // Toque fora do FAB fecha as opções
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#quick-fab')) setQuickFab(false);
  });
  $('quick-trans-form').onsubmit = saveQuickTransaction;
  $('quick-trans-amount').addEventListener('input', () => $('quick-trans-error')?.classList.add('hidden'));
  $('btn-open-full-trans').onclick = openFullTransactionFromQuick;
  $('btn-close-quick-trans').onclick = () => { closeModal('modal-quick-trans'); returnToFinances(); };
}

function formatVal(v) {
  const locale = typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR';
  const cur = locale === 'pt-BR' ? 'BRL' : 'USD';
  return v.toLocaleString(locale, { style: 'currency', currency: cur });
}

// ── Finance List Filter ─────────────────────────────────────────────────────
let _financeFilter = 'all';
let _financeListAll = [];

const FILTER_RING = {
  income: '0 0 0 3px #818cf8',
  expense: '0 0 0 3px #fb7185',
  paid: '0 0 0 3px #4ade80',
  pending: '0 0 0 3px #fcd34d',
  postponed: '0 0 0 3px #a78bfa',
  deficit: '0 0 0 3px #e879f9',
  all: 'none',
};

const FILTER_CARD_IDS = {
  income: 'fin-filter-income', expense: 'fin-filter-expense',
  paid: 'fin-filter-paid', pending: 'fin-filter-pending',
  postponed: 'fin-mirror-out', deficit: 'fin-mirror-in',
  all: 'fin-filter-all',
};

window.setFinanceFilter = function (f) {
  // toggle off if same
  if (_financeFilter === f) f = 'all';
  _financeFilter = f;

  // update ring on all cards
  Object.entries(FILTER_CARD_IDS).forEach(([key, id]) => {
    const el = $(id);
    if (el) el.style.boxShadow = (key === f) ? FILTER_RING[key] : 'none';
  });

  renderFinanceList(_financeListAll);
};

function renderFinanceList(list) {
  _financeListAll = list; // guardar para re-filtragem

  // Aplicar filtro ativo
  let filtered = list;
  if (_financeFilter === 'income') filtered = list.filter(t => t.type === 'income');
  else if (_financeFilter === 'expense') filtered = list.filter(t => t.type === 'expense' && !(t.desc && t.desc.includes('Déficit')));
  else if (_financeFilter === 'paid') filtered = list.filter(t => t.type === 'expense' && !!t.checked);
  else if (_financeFilter === 'pending') filtered = list.filter(t => t.type === 'expense' && !t.checked);
  else if (_financeFilter === 'postponed') filtered = list.filter(t => t.type === 'postponed');
  else if (_financeFilter === 'deficit') filtered = list.filter(t => t.type === 'expense' && t.desc && t.desc.includes('Déficit'));

  const container = $('finance-list');
  container.innerHTML = '';
  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; opacity:0.5; margin-top:20px;" data-i18n="finance_empty">${typeof i18n !== 'undefined' ? i18n.t('finance_empty') : 'Sem transações'}</p>`;
    return;
  }

  filtered.sort((a, b) => new Date(a.occurrenceDate || a.date) - new Date(b.occurrenceDate || b.date)).forEach(t => {
    const isChecked = !!t.checked;
    const isIgnored = !!t.isIgnored;
    // Apenas o crédito de postergação (type=postponed) é não-interativo visualmente como roxo
    // O débito de déficit (type=expense, desc='Déficit...') é tratado como despesa normal
    const isPostponedCredit = t.type === 'postponed';
    const isDeficitExpense = t.type === 'expense' && t.desc && t.desc.includes('Déficit');
    const isPostponed = isPostponedCredit; // só o crédito bloqueia toggle
    const color = (isPostponedCredit || isDeficitExpense) ? '#6d28d9' : (t.type === 'income' ? '#16a34a' : '#dc2626');

    const div = document.createElement('div');
    div.className = 'finance-item' + (isChecked ? ' checked' : '') + (isIgnored ? ' ignored' : '');
    div.style = `display:flex; align-items:center; justify-content:space-between; padding:12px; background:var(--surface); border:1px solid var(--border); border-radius:12px; opacity: ${(isChecked || isIgnored) ? '0.6' : '1'}; transition: all 0.2s;`;
    div.innerHTML = `
      <div style="display:flex; align-items:center; gap:12px;">
        ${(t.type === 'expense' && !isIgnored && !isPostponedCredit) ? `
        <button class="btn btn-ghost btn-icon-sm status-toggle" onclick="event.stopPropagation(); window.toggleTransactionStatus('${t.id}', event, '${t.occurrenceDate}')" style="color: ${isChecked ? '#16a34a' : 'var(--text3)'}; padding: 0; width: 28px; height: 28px;">
          <span class="material-symbols-outlined" style="font-size:24px; font-variation-settings: 'FILL' ${isChecked ? 1 : 0}">${isChecked ? 'check_circle' : 'radio_button_unchecked'}</span>
        </button>
        ` : `
        <div style="width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: var(--text3); opacity: 0.5;">
          <span class="material-symbols-outlined" style="font-size:22px;">${isPostponedCredit ? 'history' : 'do_not_disturb_on'}</span>
        </div>
        `}
        <div style="background:${(isPostponedCredit || isDeficitExpense) ? '#f5f3ff' : (t.type === 'income' ? '#dcfce7' : '#fee2e2')}; color:${(isPostponedCredit || isDeficitExpense) ? '#6d28d9' : (t.type === 'income' ? '#166534' : '#991b1b')}; width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center;">
          <span class="material-symbols-outlined" style="font-size:18px;">${(isPostponedCredit || isDeficitExpense) ? 'event_repeat' : (t.type === 'income' ? 'trending_up' : 'trending_down')}</span>
        </div>
        <div>
          <div class="fin-title" style="${(isChecked || isIgnored) ? 'text-decoration: line-through; color: var(--text3);' : ''}">${truncate(t.desc)} ${t.installments > 0 ? `<span style="font-size:0.65rem; color:var(--text3); margin-left:4px;">(${t.currentInstallment}/${t.installments})</span>` : ''}</div>
          <div style="font-size:0.65rem; color:var(--text2);">${new Date((t.occurrenceDate || t.date) + 'T12:00:00').toLocaleDateString(typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR')}${t.createdAt ? ` • ${typeof i18n !== 'undefined' ? i18n.t('launched_on') : 'Lançado em'} ${new Date(t.createdAt).toLocaleDateString(typeof i18n !== 'undefined' ? i18n.t('locale') : 'pt-BR')}` : ''}</div>
          ${(t.type === 'expense' && !isIgnored && !isPostponedCredit) ? (isChecked ? `<div class="fin-status" style="font-size:0.6rem; color:#16a34a; text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px; font-variation-settings: 'FILL' 1;">check_circle</span> ${typeof i18n !== 'undefined' ? i18n.t('finance_paid') : 'Paga'}</div>` : `<div class="fin-status" style="font-size:0.6rem; color:#6d28d9; text-transform: uppercase; margin-top: 2px; display: flex; align-items: center; gap: 4px;"><span class="material-symbols-outlined" style="font-size: 10px;">pending</span> ${isDeficitExpense ? (typeof i18n !== 'undefined' ? i18n.t('finance_deficit_received') : 'Déficit Recebido') : (typeof i18n !== 'undefined' ? i18n.t('finance_pending') : 'Falta Pagar')}</div>`) : `<div style="font-size:0.6rem; color:${isPostponedCredit ? '#6d28d9' : 'var(--text3)'}; text-transform: uppercase; margin-top: 2px;">${isPostponedCredit ? (typeof i18n !== 'undefined' ? i18n.t('finance_type_postponed') : 'Postergado') : ''}</div>`}
          ${isIgnored ? `<div style="font-size:0.6rem; color:var(--danger); text-transform: uppercase; margin-top: 2px;">${typeof i18n !== 'undefined' ? i18n.t('ignored_instance_badge') : 'Desconsiderado'}</div>` : ''}
        </div>
      </div>
      <div style="display:flex; align-items:center; gap:12px;">
        <div style="font-size:0.85rem; color:${color}; text-decoration: ${(isChecked || isIgnored) ? 'line-through' : 'none'};">
          ${t.type === 'income' ? '+' : '-'} ${formatVal(t.amount)}
        </div>
        <button class="btn btn-ghost btn-icon-sm" onclick="window.deleteTransaction('${t.id}')" style="display:none;">
          <span class="material-symbols-outlined" style="font-size:18px; color:var(--text3);">delete</span>
        </button>
      </div>
    `;
    div.onclick = (e) => {
      if (e.target.closest('button')) return;
      play('click');
      closeModal('modal-finances');
      const occurrenceDate = t.occurrenceDate || t.date;
      window.openTransactionForm(new Date(occurrenceDate + 'T12:00:00'), t);
    };
    container.appendChild(div);
  });
}

function isPostponedTransaction(t) {
  return !!t && (t.type === 'postponed' || (typeof t.desc === 'string' && t.desc.includes('Déficit')));
}

window.openTransactionForm = function (d = null, trans = null) {
  window.closeAnyModal();
  console.log("[DEBUG] openTransactionForm executada", { d, trans });
  const form = $('transaction-form');
  if (!form) return;

  form.reset();
  S.editingTransactionId = trans ? trans.id : null;
  S.editingOccurrenceDate = d ? toDateStr(d) : (trans ? trans.date : toDateStr(new Date()));
  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;
  const titleEl = document.querySelector('#modal-transaction .modal-title');
  const btnDel = $('btn-delete-transaction');

  if (trans) {
    // Modo Edição
    if (titleEl) titleEl.textContent = t('finance_edit') || 'Editar Transação';
    if (btnDel) btnDel.classList.remove('hidden');
    if ($('trans-desc')) $('trans-desc').value = trans.desc || '';
    if ($('trans-amount')) $('trans-amount').value = trans.amount || 0;
    // Se for ocorrência recorrente, d terá a data clicada
    const displayDate = d || (trans.date ? new Date(trans.date + 'T12:00:00') : new Date());
    if ($('trans-date')) setFPValue('trans-date', toDateStr(displayDate));
    if ($('trans-recurrence')) {
      $('trans-recurrence').value = trans.recurrence || 'none';
      if (trans.recurrence && trans.recurrence !== 'none') {
        $('group-installments')?.classList.remove('hidden');
        if ($('trans-installments')) $('trans-installments').value = trans.installments || '';
      } else {
        $('group-installments')?.classList.add('hidden');
        if ($('trans-installments')) $('trans-installments').value = '';
      }
    }
    window.setTransType(trans.type || 'expense');

    const isPostponed = trans.type === 'postponed' || (trans.desc && trans.desc.includes('Déficit'));

    // Bloquear campos para transações de postergação/déficit
    ['trans-amount', 'trans-recurrence', 'trans-desc', 'trans-date'].forEach(id => {
      const el = $(id);
      if (el) {
        el.disabled = isPostponed;
        el.style.opacity = isPostponed ? '0.6' : '1';
      }
    });
    ['trans-type-income', 'trans-type-expense'].forEach(id => {
      const el = $(id);
      if (el) {
        el.style.pointerEvents = isPostponed ? 'none' : 'auto';
        el.style.opacity = isPostponed ? '0.6' : '1';
      }
    });

    if ($('trans-fifth-biz')) $('trans-fifth-biz').checked = !!trans.fifthBizDay;
    updateFifthBizUI('trans', false);

    // Mostrar botão de "Desconsiderar" para qualquer transação recorrente
    const recArea = $('trans-recurring-options');
    const btnIgnore = $('btn-ignore-trans-instance');
    const transIgnoredNow = !!(trans.excludedDates && trans.excludedDates[S.editingOccurrenceDate]);
    // Valores postergados (crédito de postergação e débito do déficit) não podem ser desconsiderados
    if (recArea && isPostponed && !transIgnoredNow) {
      recArea.classList.add('hidden');
    } else if (recArea && btnIgnore) {
      recArea.classList.remove('hidden');
      // Toggle texto conforme estado e recorrência
      const isIgnored = transIgnoredNow;
      const recType = (trans.recurrence && trans.recurrence !== 'none') ? trans.recurrence : 'daily';
      const i18nKey = (isIgnored ? 'consider_instance_' : 'ignore_instance_') + recType;

      const span = btnIgnore.querySelector('[data-i18n]');
      if (span) {
        span.setAttribute('data-i18n', i18nKey);
        if (typeof i18n !== 'undefined') span.innerHTML = i18n.t(i18nKey);
      }
      if (typeof i18n !== 'undefined') i18n.applyToDOM();

      btnIgnore.style.color = isIgnored ? 'var(--primary)' : 'var(--danger)';
      btnIgnore.style.borderColor = isIgnored ? 'var(--primary-lt)' : 'var(--danger-lt)';
      const icon = btnIgnore.querySelector('.material-symbols-outlined');
      if (icon) icon.textContent = isIgnored ? 'event_available' : 'event_busy';
    }
  } else {
    // Modo Novo
    if (titleEl) titleEl.textContent = t('finance_add') || 'Nova Transação';
    if (btnDel) btnDel.classList.add('hidden');
    // Só preenche a data quando uma foi informada (ex.: clique num dia do calendário).
    // Sem data (ex.: botão "Nova" do modal de finanças) o campo abre vazio.
    if ($('trans-date')) {
      if (d) setFPValue('trans-date', toDateStr(d));
      else $('trans-date').value = '';
    }

    // Garantir que campos estão liberados
    ['trans-amount', 'trans-recurrence', 'trans-desc', 'trans-date'].forEach(id => {
      const el = $(id);
      if (el) {
        el.disabled = false;
        el.style.opacity = '1';
      }
    });
    ['trans-type-income', 'trans-type-expense'].forEach(id => {
      const el = $(id);
      if (el) {
        el.style.pointerEvents = 'auto';
        el.style.opacity = '1';
      }
    });

    if ($('trans-recurrence')) $('trans-recurrence').value = 'none';
    $('group-installments')?.classList.add('hidden');
    if ($('trans-installments')) $('trans-installments').value = '';
    if ($('trans-recurring-options')) $('trans-recurring-options').classList.add('hidden');
    window.setTransType('expense');
    if ($('trans-fifth-biz')) $('trans-fifth-biz').checked = false;
    updateFifthBizUI('trans', false);
  }

  if (window.Shopping && window.Shopping.renderPurchaseItems) window.Shopping.renderPurchaseItems(trans);
  openModal('modal-transaction');
};

window.deleteTransaction = function (id) {
  const t = S.transactions.find(x => x.id === id);
  const linkedId = t ? t.linkedId : null;

  window.showConfirmModal('confirm_delete_title', 'confirm_delete_trans_desc', async () => {
    play('click');
    showLoading('loading_deleting');

    // 1. Deleta a transação principal
    await userRef(`transactions/${id}`).remove();
    S.transactions = S.transactions.filter(x => x.id !== id);

    // 2. Se houver link (ex: Postergação), deleta a transação vinculada automaticamente
    if (linkedId) {
      await userRef(`transactions/${linkedId}`).remove();
      S.transactions = S.transactions.filter(x => x.id !== linkedId);
    }

    S.lastRenderedYear = null;
    refreshCalendar();
    hideLoading();
    // Atualiza a UI financeira silenciosamente se o modal estiver aberto
    if (!$('modal-finances').classList.contains('hidden')) updateFinanceUI();
  });
};

// ======================== TOGGLE PAGA / CONCLUÍDO (OTIMISTA) ========================
// A marcação acontece na hora no frontend: o card clicado é atualizado no lugar
// (sem reconstruir a lista, sem reordenar, sem animação de movimento) e a gravação
// no Firebase roda em segundo plano. Se falhar, o estado e o card são revertidos.
const STATUS_QUIET_MS = 1500; // janela em que os listeners não reconstroem listas abertas

function paintStatusButton(btn, on) {
  if (!btn) return;
  btn.style.color = on ? '#16a34a' : 'var(--text3)';
  const icon = btn.querySelector('.material-symbols-outlined');
  if (icon) {
    icon.textContent = on ? 'check_circle' : 'radio_button_unchecked';
    icon.style.fontVariationSettings = `'FILL' ${on ? 1 : 0}`;
  }
}

function paintTransactionCard(btn, t, checked) {
  paintStatusButton(btn, checked);
  const card = btn?.closest('.finance-item');
  if (!card) return;
  const ignored = card.classList.contains('ignored');
  card.classList.toggle('checked', checked);
  card.style.opacity = ignored ? '0.4' : (checked ? '0.7' : '1');

  const title = card.querySelector('.fin-title');
  if (title) {
    title.style.textDecoration = (checked || ignored) ? 'line-through' : '';
    title.style.color = (checked || ignored) ? 'var(--text3)' : '';
  }

  const status = card.querySelector('.fin-status');
  if (status) {
    const tr = (k, fb) => (typeof i18n !== 'undefined' ? i18n.t(k) : fb);
    const isDeficit = t.type === 'expense' && t.desc && t.desc.includes('Déficit');
    status.style.color = checked ? '#16a34a' : '#6d28d9';
    status.innerHTML = checked
      ? `<span class="material-symbols-outlined" style="font-size: 10px; font-variation-settings: 'FILL' 1;">check_circle</span> ${tr('finance_paid', 'Paga')}`
      : `<span class="material-symbols-outlined" style="font-size: 10px;">pending</span> ${isDeficit ? tr('finance_deficit_received', 'Déficit Recebido') : tr('finance_pending', 'Falta Pagar')}`;
  }
}

function paintEventCard(btn, ev, completed) {
  paintStatusButton(btn, completed);
  const card = btn?.closest('.event-item');
  if (!card) return;
  card.classList.toggle('completed', completed);
  const title = card.querySelector('.event-title');
  if (title) title.style.textDecoration = (completed || ev.isIgnored) ? 'line-through' : '';
}

/** Lê o estado atual (override da ocorrência tem prioridade) */
function getItemFlag(item, dateStr, key) {
  const ov = item.overrides && item.overrides[dateStr];
  return (ov && ov[key] !== undefined) ? !!ov[key] : !!item[key];
}

/** Grava o flag localmente e devolve a função que grava no Firebase */
function setItemFlag(collection, item, dateStr, key, value) {
  const isRecurring = item.recurrence && item.recurrence !== 'none';
  if (isRecurring) {
    if (!item.overrides) item.overrides = {};
    if (!item.overrides[dateStr]) item.overrides[dateStr] = {};
    item.overrides[dateStr][key] = value;
    return () => userRef(`${collection}/${item.id}/overrides/${dateStr}`).update({ [key]: value });
  }
  item[key] = value;
  return () => userRef(`${collection}/${item.id}`).update({ [key]: value });
}

/** Grava depois do próximo frame, para a tela atualizar antes de qualquer trabalho pesado */
function persistInBackground(write, onError) {
  S.statusQuietUntil = Date.now() + STATUS_QUIET_MS;
  requestAnimationFrame(() => setTimeout(() => {
    Promise.resolve().then(write).catch(onError);
  }, 0));
}

window.toggleTransactionStatus = function (id, event, dateStr = null) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  const t = S.transactions.find(x => x.id === id);
  if (!t) return;

  const targetDate = dateStr || t.date;
  const btn = event?.target?.closest('button') || null;
  const prev = getItemFlag(t, targetDate, 'checked');
  const next = !prev;

  const write = setItemFlag('transactions', t, targetDate, 'checked', next);
  paintTransactionCard(btn, t, next);

  persistInBackground(write, (err) => {
    console.error('Error toggling transaction status:', err);
    setItemFlag('transactions', t, targetDate, 'checked', prev);
    paintTransactionCard(btn, t, prev);
    showToast(typeof i18n !== 'undefined' && i18n.t('save_error') !== 'save_error' ? i18n.t('save_error') : 'Não foi possível salvar. Tente novamente.', 3000);
  });
};

window.toggleEventStatus = function (id, event, dateStr = null) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  const ev = S.events.find(x => x.id === id);
  if (!ev) return;

  const targetDate = dateStr || ev.date;
  const btn = event?.target?.closest('button') || null;
  const prev = getItemFlag(ev, targetDate, 'completed');
  const next = !prev;

  const write = setItemFlag('events', ev, targetDate, 'completed', next);
  paintEventCard(btn, ev, next);

  persistInBackground(write, (err) => {
    console.error('Error toggling event status:', err);
    setItemFlag('events', ev, targetDate, 'completed', prev);
    paintEventCard(btn, ev, prev);
    showToast(typeof i18n !== 'undefined' && i18n.t('save_error') !== 'save_error' ? i18n.t('save_error') : 'Não foi possível salvar. Tente novamente.', 3000);
  });
};

function getShortestPattern(arr) {
  const n = arr.length;
  // Patterns like 2, 3, 4, 12/36, etc.
  for (let len = 1; len <= Math.floor(n / 2); len++) {
    let match = true;
    for (let i = len; i < n; i++) {
      if (arr[i] !== arr[i % len]) { match = false; break; }
    }
    if (match) return arr.slice(0, len);
  }

  // Weekly patterns (7 or 14 days) even if n is 30/31
  for (let len of [7, 14]) {
    if (n >= len * 2) {
      let match = true;
      for (let i = len; i < n; i++) {
        if (arr[i] !== arr[i % len]) { match = false; break; }
      }
      if (match) return arr.slice(0, len);
    }
  }
  return arr;
}
window.ignoreEventInstance = async function (id, dateStr) {
  const event = S.events.find(e => e.id === id);
  if (!event) return;
  const isCurrentlyIgnored = !!(event.excludedDates && event.excludedDates[dateStr]);

  try {
    showLoading('loading_saving');
    if (!event.excludedDates) event.excludedDates = {};

    if (isCurrentlyIgnored) {
      delete event.excludedDates[dateStr];
      await userRef(`events/${id}/excludedDates/${dateStr}`).remove();
    } else {
      event.excludedDates[dateStr] = true;
      await userRef(`events/${id}/excludedDates/${dateStr}`).set(true);
    }

    refreshCalendar();
    hideLoading();
    closeModal('modal-event');
  } catch (err) {
    hideLoading();
    console.error("Error toggling ignore status for event:", err);
  }
};

window.ignoreTransactionInstance = async function (id, dateStr) {
  const t = S.transactions.find(x => x.id === id);
  if (!t) return;
  const isCurrentlyIgnored = !!(t.excludedDates && t.excludedDates[dateStr]);
  // Valores postergados não podem ser desconsiderados (só restaurados, se já estiverem)
  if (isPostponedTransaction(t) && !isCurrentlyIgnored) return;

  try {
    showLoading('loading_saving');
    if (!t.excludedDates) t.excludedDates = {};

    if (isCurrentlyIgnored) {
      delete t.excludedDates[dateStr];
      await userRef(`transactions/${id}/excludedDates/${dateStr}`).remove();
    } else {
      t.excludedDates[dateStr] = true;
      await userRef(`transactions/${id}/excludedDates/${dateStr}`).set(true);
    }

    S.lastRenderedYear = null;
    refreshCalendar();
    if (!$('modal-finances').classList.contains('hidden')) updateFinanceUI();
    hideLoading();
    closeModal('modal-transaction');
  } catch (err) {
    hideLoading();
    console.error("Error toggling ignore status for transaction:", err);
  }
};
window.goToAgent = () => {
  toggleSideMenu(false);
  trackAction('open_ai_agent');
  { toggleSideMenu(false); setView('ai'); };
};

// ======================== TOAST NOTIFICATIONS ========================
function createToast(options = {}) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.toastId = options.id;

  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  toast.innerHTML = `
    <div class="toast-header">
      <div class="toast-icon ${options.type || ''}">
        <span class="material-symbols-outlined">${options.icon || 'info'}</span>
      </div>
      <div class="toast-content">
        <div class="toast-title">${options.title || ''}</div>
        <div class="toast-msg">${options.message || ''}</div>
      </div>
    </div>
    <div class="toast-footer">
      ${options.allowDontShowAgain ? `
      <label class="toast-checkbox-wrapper" for="toast-dont-show-${options.id}">
        <input type="checkbox" id="toast-dont-show-${options.id}" />
        <span class="toast-checkbox-label">${t('toast_dont_show_again')}</span>
      </label>` : ''}
      <div class="toast-buttons">
        ${options.secondaryBtn ? `<button class="toast-btn ghost" id="toast-btn-sec-${options.id}">${options.secondaryBtn}</button>` : ''}
        <button class="toast-btn primary" id="toast-btn-main-${options.id}">${options.primaryBtn || 'OK'}</button>
      </div>
    </div>
  `;

  container.appendChild(toast);

  // Event Listeners
  const mainBtn = toast.querySelector(`#toast-btn-main-${options.id}`);
  const secBtn = toast.querySelector(`#toast-btn-sec-${options.id}`);
  const checkbox = toast.querySelector(`#toast-dont-show-${options.id}`);

  const dismiss = () => {
    // Dispensar todos os toasts do container simultaneamente
    const allToasts = container.querySelectorAll('.toast');
    allToasts.forEach(t => {
      // Verifica o checkbox de cada toast individualmente antes de remover
      const cb = t.querySelector('input[type="checkbox"]');
      const tid = t.dataset.toastId;
      if (cb && cb.checked && tid) {
        localStorage.setItem(`agbizu_dismiss_toast_${tid}`, 'true');
      }

      t.classList.add('hiding');
      setTimeout(() => t.remove(), 250);
    });
  };

  mainBtn.onclick = () => {
    if (options.onPrimary) options.onPrimary();
    dismiss();
  };

  if (secBtn) {
    secBtn.onclick = () => {
      if (options.onSecondary) options.onSecondary();
      dismiss();
    };
  }

  // Auto-dismiss opcional? Não por enquanto, melhor deixar o usuário ver.
  return toast;
}

function showPromotionalToasts() {
  // Evitar sobreposição: não exibir toasts promocionais se algum modal estiver aberto
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  const lp = document.getElementById('lang-picker-overlay');
  if (lp && lp.style.display !== 'none' && !lp.classList.contains('hide')) return;

  // 0. Prompt de Instalação (Mobile)
  /*if (window.innerWidth < 900) {
    setTimeout(() => openModal('modal-install-app'), 1000);
    return; // Não mostra outros toasts se este modal abrir para evitar poluição
  }*/

  const t = (k) => typeof i18n !== 'undefined' ? i18n.t(k) : k;

  // 1. Toast da IA
  if (!localStorage.getItem('agbizu_dismiss_toast_ia')) {
    createToast({
      id: 'ia',
      type: 'ia',
      icon: 'smart_toy',
      title: t('toast_ia_title'),
      message: t('toast_ia_desc'),
      primaryBtn: t('toast_btn_open'),
      secondaryBtn: t('btn_cancel'),
      allowDontShowAgain: true,
      onPrimary: () => {
        setView('ai');
      }
    });
  }

  // 2. Toast da Escala (após um pequeno delay se o da IA estiver visível)
  setTimeout(() => {
    if (!localStorage.getItem('agbizu_dismiss_toast_scale')) {
      createToast({
        id: 'scale',
        type: 'tutorial',
        icon: 'calendar_month',
        title: t('toast_scale_title'),
        message: t('toast_scale_desc'),
        primaryBtn: t('toast_btn_scale'),
        secondaryBtn: t('toast_btn_ok'),
        allowDontShowAgain: true,
        onPrimary: () => {
          openScaleModal();
        }
      });
    }
  }, 1000);
}

// ======================== SIDEBAR COLLAPSE ========================
window.toggleSidebar = (collapsed = null) => {
  const menu = document.getElementById('side-menu');
  if (!menu) return;
  // No modo hover (desktop com mouse) quem expande/recolhe é o mouse
  if (menu.classList.contains('hover-mode')) return;

  if (collapsed === null) {
    collapsed = !menu.classList.contains('collapsed');
  }

  menu.classList.toggle('collapsed', collapsed);

  localStorage.setItem('agbizu_sidebar_collapsed', collapsed);

  // Forçar redimensionamento para alinhar componentes (ex: swiper)
  setTimeout(() => window.dispatchEvent(new Event('resize')), 300);
};

// ======================== SIDEBAR HOVER (DESKTOP) ========================
// Em telas >= 900px com mouse: a sidebar inicia recolhida (só ícones) e
// expande ao passar o mouse, recolhendo ao afastá-lo. Ela expande POR CIMA do
// conteúdo (ver .hover-mode no viewgo-theme.css), sem redimensionar o calendário.
// Navegação por teclado (Tab) também expande enquanto o foco estiver nela.
function initSidebarHover() {
  const menu = document.getElementById('side-menu');
  if (!menu || menu.dataset.hoverReady) return;
  menu.dataset.hoverReady = '1';

  const mq = window.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)');
  const OPEN_DELAY = 80;    // evita abrir ao cruzar a sidebar sem querer
  const CLOSE_DELAY = 220;  // evita fechar ao escorregar o mouse para fora por um instante
  let timer = null;

  const setCollapsed = (collapsed, delay) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (menu.classList.contains('hover-mode')) menu.classList.toggle('collapsed', collapsed);
    }, delay);
  };

  const apply = () => {
    clearTimeout(timer);
    if (mq.matches) {
      menu.classList.add('hover-mode', 'collapsed');
    } else {
      menu.classList.remove('hover-mode', 'collapsed');
    }
  };

  menu.addEventListener('mouseenter', () => setCollapsed(false, OPEN_DELAY));
  menu.addEventListener('mouseleave', () => setCollapsed(true, CLOSE_DELAY));
  menu.addEventListener('focusin', () => setCollapsed(false, 0));
  menu.addEventListener('focusout', (e) => {
    if (!menu.contains(e.relatedTarget) && !menu.matches(':hover')) setCollapsed(true, CLOSE_DELAY);
  });

  if (mq.addEventListener) mq.addEventListener('change', apply);
  else if (mq.addListener) mq.addListener(apply);
  apply();
}
