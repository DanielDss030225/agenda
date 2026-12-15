/* ============================================================
   Agenda ViewGo — Entrar com o Google
   ------------------------------------------------------------
   - Navegador: janela do Google (signInWithPopup).
   - Aplicativo Android: o Google não permite login dentro de WebView.
     O próprio aplicativo abre a escolha de conta (canal AgendaGoogle,
     agenda_flutter/lib/google_login.dart) e devolve o token.
   Depois disso o fluxo é o de sempre: onAuthStateChanged em app.js.
   ============================================================ */
(function () {
  'use strict';

  const btn = document.getElementById('btn-google-login');
  const area = document.getElementById('google-login-area');
  if (!btn || !area) return;

  const native = () => window.AgendaGoogle && typeof window.AgendaGoogle.postMessage === 'function';
  const inWebView = /; wv\)/.test(navigator.userAgent);
  let busy = false;

  function showError(key) {
    const el = document.getElementById('login-error');
    if (el) el.textContent = key ? i18n.t(key) : '';
  }

  function done(key) {
    busy = false;
    btn.disabled = false;
    hideLoading();
    showError(key);
  }

  function errorKey(code) {
    switch (code) {
      // A pessoa desistiu: não é erro
      case 'canceled':
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request':
      case 'auth/user-cancelled': return '';
      case 'auth/popup-blocked': return 'google_err_popup';
      case 'auth/network-request-failed':
      case 'network': return 'login_err_conn';
      case 'auth/user-disabled': return 'google_err_disabled';
      case 'auth/unauthorized-domain':
      case 'auth/operation-not-allowed':
      case 'config': return 'google_err_config';
      default: return 'google_err_generic';
    }
  }

  async function start() {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    showError('');
    if (native()) {
      window.AgendaGoogle.postMessage(JSON.stringify({ type: 'signIn' }));
      return; // a resposta chega em onNative
    }
    try {
      const provider = new firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await firebase.auth().signInWithPopup(provider);
      busy = false;
      btn.disabled = false;
    } catch (err) {
      console.error('[Google]', err && err.code);
      done(errorKey(err && err.code));
    }
  }

  // Resposta do aplicativo: { idToken } ou { error }
  async function onNative(result) {
    if (!busy) return;
    if (!result || !result.idToken) {
      done(errorKey(result && result.error));
      return;
    }
    showLoading('loading_connecting');
    try {
      await firebase.auth().signInWithCredential(firebase.auth.GoogleAuthProvider.credential(result.idToken));
      busy = false;
      btn.disabled = false;
    } catch (err) {
      console.error('[Google]', err && err.code);
      done(errorKey(err && err.code));
    }
  }

  // Saiu da conta: na próxima vez o aplicativo pergunta de novo qual conta usar
  function signOut() {
    if (native()) window.AgendaGoogle.postMessage(JSON.stringify({ type: 'signOut' }));
  }

  // Versão antiga do aplicativo: sem o canal, o botão só daria erro
  if (native() || !inWebView) area.classList.remove('hidden');
  btn.onclick = start;

  window.GoogleLogin = { onNative, signOut };
})();
