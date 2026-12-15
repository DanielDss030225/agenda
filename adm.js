'use strict';

const firebaseConfig = {
    apiKey: "AIzaSyASa8uMK4O1U_bQC5Ykl-OflJttFSJFNnM",
    authDomain: "orange-proof.firebaseapp.com",
    databaseURL: "https://orange-proof-default-rtdb.firebaseio.com",
    projectId: "orange-proof",
    storageBucket: "orange-proof.firebasestorage.app",
    messagingSenderId: "619099154724",
    appId: "1:619099154724:web:e61ff7ce22e29be929ebb1"
};

// Initialize Firebase
if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}
const db = firebase.database();

// Dia no horário local, igual ao que a Agenda grava em dailyActions
function localDay() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let allUsers = {};
let currentModalUserId = null;
const USERS_PER_BATCH = 10;
let filteredUsers = [];
let renderedUsersCount = 0;
let userListObserver = null;
let userHasScrolled = false;

const userFilterInput = document.getElementById('user-filter-input');
if (userFilterInput) {
    userFilterInput.addEventListener('input', applyUserFilter);
}

if ('IntersectionObserver' in window) {
    userListObserver = new IntersectionObserver(entries => {
        if (userHasScrolled && entries.some(entry => entry.isIntersecting)) renderNextUsersBatch();
    }, { rootMargin: '250px 0px' });
    const sentinel = document.getElementById('user-list-sentinel');
    if (sentinel) userListObserver.observe(sentinel);
}

window.addEventListener('scroll', () => {
    userHasScrolled = true;
    if (!userListObserver) {
        const sentinel = document.getElementById('user-list-sentinel');
        if (sentinel && sentinel.getBoundingClientRect().top < window.innerHeight + 250) {
            renderNextUsersBatch();
        }
    }
}, { passive: true });

function checkAdminPass() {
    const input = document.getElementById('admin-pass');
    const error = document.getElementById('auth-error');
    if (input.value === '030225') {
        document.getElementById('auth-overlay').classList.add('hidden');
        loadDashboard();
    } else {
        error.classList.remove('hidden');
        input.value = '';
    }
}

// Allow Enter key to submit password
document.getElementById('admin-pass').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') checkAdminPass();
});

async function loadDashboard() {
    try {
        const snap = await db.ref('users').once('value');
        allUsers = snap.val() || {};

        const userList = Object.entries(allUsers).map(([id, data]) => ({ id, ...data }));
        const today = localDay();

        // Update stats
        document.getElementById('total-users-val').textContent = userList.length;

        let totalActionsToday = 0;
        userList.forEach(u => {
            if (u.stats && u.stats.dailyActions && u.stats.dailyActions[today]) {
                Object.values(u.stats.dailyActions[today]).forEach(count => totalActionsToday += count);
            }
        });
        document.getElementById('total-actions-val').textContent = totalActionsToday;

        applyUserFilter();
        if (window.AdminMetrics) window.AdminMetrics.render(allUsers);
    } catch (e) {
        console.error("Erro ao carregar dashboard:", e);
        const errorEl = document.getElementById('auth-error');
        if (errorEl) {
            errorEl.textContent = "Erro de permissão no Firebase. Verifique as regras do banco de dados.";
            errorEl.classList.remove('hidden');
            document.getElementById('auth-overlay').classList.remove('hidden');
        }
    }
}

function applyUserFilter() {
    const query = (userFilterInput?.value || '').trim().toLocaleLowerCase('pt-BR');
    const userList = Object.entries(allUsers).map(([id, data]) => ({ id, ...data }));

    // A busca percorre a lista completa recebida do Firebase, não apenas os cartões renderizados.
    filteredUsers = query
        ? userList.filter(user => {
            const name = String(user.displayName || '').toLocaleLowerCase('pt-BR');
            const email = String(user.email || '').toLocaleLowerCase('pt-BR');
            return name.includes(query) || email.includes(query);
        })
        : userList;

    const grid = document.getElementById('user-grid');
    const status = document.getElementById('user-list-status');
    grid.innerHTML = '';
    renderedUsersCount = 0;
    if (filteredUsers.length === 0 && status) {
        status.textContent = 'Nenhum usuário encontrado.';
        return;
    }
    renderNextUsersBatch();
}

function renderNextUsersBatch() {
    const grid = document.getElementById('user-grid');
    const status = document.getElementById('user-list-status');
    if (!grid || !status || renderedUsersCount >= filteredUsers.length) return;

    const nextBatch = filteredUsers.slice(renderedUsersCount, renderedUsersCount + USERS_PER_BATCH);

    nextBatch.forEach(user => {
        const char = (user.displayName || user.email || '?').charAt(0).toUpperCase();
        const card = document.createElement('div');
        card.className = 'user-card';
        const avatar = document.createElement('div');
        avatar.className = 'user-avatar';
        avatar.textContent = char;
        const info = document.createElement('div');
        info.className = 'user-info';
        const name = document.createElement('div');
        name.textContent = user.displayName || 'Sem Nome';
        const email = document.createElement('p');
        email.textContent = user.email || 'Sem Email';
        info.append(name, email);
        card.append(avatar, info);
        card.onclick = () => openUserModal(user.id);
        grid.appendChild(card);
    });

    renderedUsersCount += nextBatch.length;
    status.textContent = `Exibindo ${renderedUsersCount} de ${filteredUsers.length} usuário${filteredUsers.length === 1 ? '' : 's'}.`;
}

function formatTime(seconds) {
    if (!seconds) return '0s';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    let res = '';
    if (h > 0) res += h + 'h ';
    if (m > 0 || h > 0) res += m + 'm ';
    res += s + 's';
    return res;
}

function formatLastAccess(timestamp, compact = false) {
    if (!timestamp) return 'Sem registro';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return 'Sem registro';
    return date.toLocaleString('pt-BR', compact ? { dateStyle: 'short', timeStyle: 'short' } : undefined);
}

function openUserModal(userId) {
    const user = allUsers[userId];
    if (!user) return;

    const modalBody = document.querySelector('#user-modal .modal-body');
    if (modalBody) modalBody.scrollTop = 0;

    document.getElementById('modal-user-avatar').textContent = (user.displayName || user.email || '?').charAt(0).toUpperCase();
    document.getElementById('modal-user-name-input').value = user.displayName || '';
    document.getElementById('modal-user-email').textContent = user.email || 'Sem Email';
    document.getElementById('modal-user-id').textContent = userId;
    document.getElementById('modal-user-created').textContent = user.createdAt ? new Date(user.createdAt).toLocaleString() : '--';
    const accessCount = Number(user.stats?.accessCount) || 0;
    const lastAccessAt = user.stats?.lastAccessAt;
    document.getElementById('modal-user-access-count').textContent = `${accessCount} ${accessCount === 1 ? 'vez' : 'vezes'}`;
    document.getElementById('modal-user-last-access').textContent = formatLastAccess(lastAccessAt);
    document.getElementById('modal-user-scale').textContent = user.scale ? (user.scale.display || 'Configurada') : 'Não personalizada';

    // Stats
    const timeSpent = user.stats ? user.stats.timeSpent : 0;
    document.getElementById('modal-user-time').textContent = formatTime(timeSpent);

    const actionsContainer = document.getElementById('modal-user-actions');
    actionsContainer.innerHTML = '';

    if (user.stats && user.stats.actions) {
        Object.entries(user.stats.actions).sort((a, b) => b[1] - a[1]).forEach(([action, count]) => {
            const chip = document.createElement('div');
            chip.className = 'action-chip';
            chip.innerHTML = `
                <span>${action.replace(/_/g, ' ')}</span>
                <span class="action-count">${count}</span>
            `;
            actionsContainer.appendChild(chip);
        });
    } else {
        actionsContainer.innerHTML = '<p style="color: var(--text2); font-size: 0.8rem;">Nenhuma ação registrada ainda.</p>';
    }

    currentModalUserId = userId;
    document.getElementById('user-modal').classList.remove('hidden');
}

function showAdmStatus(msg, isError = false) {
    const el = document.getElementById('adm-modal-status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? "#dc2626" : "#16a34a";
    el.classList.remove('hidden');
    setTimeout(() => {
        el.classList.add('hidden');
    }, 4000);
}

async function resetUserPassword() {
    if (!currentModalUserId) return;
    const user = allUsers[currentModalUserId];
    if (!user || !user.email) return;

    if (!confirm(`Deseja enviar um e-mail de redefinição de senha para ${user.email}?`)) return;

    try {
        await firebase.auth().sendPasswordResetEmail(user.email);
        showAdmStatus("E-mail de redefinição enviado com sucesso!");
    } catch (e) {
        console.error("Erro ao enviar reset:", e);
        showAdmStatus("Erro ao enviar e-mail: " + (e.message || "Tente novamente mais tarde."), true);
    }
}

async function saveUserInfo() {
    if (!currentModalUserId) return;
    const newName = document.getElementById('modal-user-name-input').value.trim();

    if (!newName) {
        showAdmStatus("O nome não pode estar vazio.", true);
        return;
    }

    try {
        await db.ref(`users/${currentModalUserId}`).update({ displayName: newName });
        showAdmStatus("Dados atualizados com sucesso!");
        loadDashboard(); // Recarrega a lista
    } catch (e) {
        console.error("Erro ao salvar:", e);
        showAdmStatus("Erro ao salvar alterações.", true);
    }
}

async function deleteUser() {
    if (!currentModalUserId) return;
    const user = allUsers[currentModalUserId];

    const confirmMsg = `ATENÇÃO: Isso apagará todos os dados de ${user.displayName || user.email} da base de dados.\n\nEsta ação NÃO pode ser desfeita. Deseja continuar?`;

    if (!confirm(confirmMsg)) return;

    try {
        await db.ref(`users/${currentModalUserId}`).remove();
        showAdmStatus("Usuário removido da base de dados com sucesso!");
        setTimeout(() => closeUserModal(), 2000);
        loadDashboard();
    } catch (e) {
        console.error("Erro ao deletar:", e);
        showAdmStatus("Erro ao deletar usuário.", true);
    }
}

function openActionsModal() {
    const list = document.getElementById('active-users-list');
    list.innerHTML = '';
    const today = localDay();

    const activeUsers = Object.entries(allUsers).filter(([id, data]) => {
        return data.stats && data.stats.dailyActions && data.stats.dailyActions[today];
    });

    if (activeUsers.length === 0) {
        const emptyState = document.createElement('p');
        emptyState.textContent = 'Nenhuma ação registrada hoje ainda.';
        emptyState.style.cssText = 'grid-column: 1 / -1; text-align: center; color: var(--text3); font-size: 0.85rem;';
        list.appendChild(emptyState);
    } else {
        activeUsers.forEach(([id, data]) => {
            let userActionsToday = 0;
            Object.values(data.stats.dailyActions[today]).forEach(c => userActionsToday += c);

            const div = document.createElement('div');
            div.className = 'user-card active-user-card';
            const avatar = document.createElement('div');
            avatar.className = 'user-avatar';
            avatar.textContent = (data.displayName || data.email || '?').charAt(0).toUpperCase();
            const info = document.createElement('div');
            info.className = 'user-info';
            const name = document.createElement('div');
            name.textContent = data.displayName || 'Sem Nome';
            const actions = document.createElement('p');
            actions.textContent = `${userActionsToday} ${userActionsToday === 1 ? 'ação' : 'ações'} hoje`;
            const accessCount = Number(data.stats?.accessCount) || 0;
            const accessCountInfo = document.createElement('p');
            accessCountInfo.className = 'active-user-meta';
            accessCountInfo.textContent = `Acessos: ${accessCount}`;
            const lastAccessInfo = document.createElement('p');
            lastAccessInfo.className = 'active-user-meta';
            lastAccessInfo.textContent = `Último: ${formatLastAccess(data.stats?.lastAccessAt, true)}`;
            info.append(name, actions, accessCountInfo, lastAccessInfo);
            div.append(avatar, info);
            div.onclick = () => { closeActionsModal(); openUserModal(id); };
            list.appendChild(div);
        });
    }

    document.getElementById('actions-modal').classList.remove('hidden');
}

function closeActionsModal() {
    document.getElementById('actions-modal').classList.add('hidden');
}

function closeUserModal() {
    document.getElementById('user-modal').classList.add('hidden');
}

// Close modal on click outside
window.onclick = function (event) {
    const modal = document.getElementById('user-modal');
    if (event.target === modal) {
        closeUserModal();
    }
}
